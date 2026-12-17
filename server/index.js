// The web server. It serves the app (the files in /public) and a small JSON API
// that the app uses to read and change your data.
//
// Start it with:  npm start   (or  npm run dev  to restart on every code change)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { db, save, newId } from './db.js';
import * as auth from './auth.js';
import * as google from './google.js';
import { initPush, publicKey, addSubscription, notifyAll } from './push.js';
import { startScheduler, checkEmail, syncClassroom, notifyNewEmails, notifyNewWork } from './scheduler.js';
import { applyClassroom, applyEmails } from './importer.js';

const PORT = Number(process.env.PORT) || 3000;
const SERVER_STARTED = new Date().toISOString(); // shown in Settings: a recent time means it restarted or woke up
const PUBLIC = path.resolve('public');

const app = express();
app.set('trust proxy', 1); // hosting services put a proxy in front; this lets us see https

// ---------- Import from the Apps Script in your school Google account ----------
//
// For schools that block "Connect Google": a script inside your school account
// (server/apps-script.gs) sends your Classroom work and new emails here every
// 10 minutes. It can't log in with your password, so it proves who it is with
// a secret import key instead. Copy the script from Settings to get your key.

function importKey() {
  if (!db.secrets.importKey) {
    db.secrets.importKey = crypto.randomBytes(24).toString('base64url');
    save();
  }
  return db.secrets.importKey;
}

const cleanText = (v, max) => String(v ?? '').trim().slice(0, max);

app.post('/api/import', express.json({ limit: '5mb' }), async (req, res) => {
  const key = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!auth.safeEqual(key, importKey())) {
    await new Promise((r) => setTimeout(r, 1000)); // slow down key guessing
    return res.status(401).json({ error: 'Wrong import key. Copy the script again from Settings.' });
  }
  try {
    const { courses, emails } = req.body || {};
    let newWork = [];
    let newEmails = [];
    if (Array.isArray(courses)) {
      newWork = applyClassroom(courses.filter((c) => c && typeof c === 'object'));
    }
    if (Array.isArray(emails)) {
      const byId = new Map();
      for (const e of emails.slice(0, 100)) {
        if (!e?.id) continue;
        const date = new Date(e.date);
        byId.set(cleanText(e.id, 100), {
          id: cleanText(e.id, 100),
          from: cleanText(e.from, 200),
          subject: cleanText(e.subject, 300) || '(no subject)',
          snippet: '',
          date: (isNaN(date) ? new Date() : date).toISOString(),
          link: typeof e.link === 'string' && e.link.startsWith('https://mail.google.com/') ? e.link : '',
        });
      }
      newEmails = await applyEmails([...byId.keys()], (id) => byId.get(id));
      // What's unread in your inbox right now, for the Emails tab.
      db.inbox = [...byId.values()].sort((a, b) => new Date(b.date) - new Date(a.date));
    }
    db.sync.lastImport = new Date().toISOString();
    save();
    await notifyNewWork(newWork);
    await notifyNewEmails(newEmails);
    res.json({ ok: true, newWork: newWork.length, newEmails: newEmails.length });
  } catch (err) {
    console.error('[import]', err);
    res.status(500).json({ error: 'Could not import that data' });
  }
});

app.use(express.json());

// ---------- Pages anyone can load (needed before logging in) ----------

const openFiles = ['/login.html', '/styles.css', '/manifest.json', '/sw.js'];
app.use((req, res, next) => {
  if (openFiles.includes(req.path)) return res.sendFile(path.join(PUBLIC, req.path));
  next();
});
app.use('/icons', express.static(path.join(PUBLIC, 'icons')));
// ---------- Numbers for the Home Screen widget (no login) ----------
//
// The widget can't log in, so this answers without a password. It shares only
// counts and the next school break (already public on the school's website):
// no work titles, email senders, lessons, rooms or names.
app.get('/api/widget', (req, res) => {
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  const weekAhead = new Date(endOfToday.getTime() + 6 * 864e5);
  const open = db.tasks.filter((t) => t.status !== 'done' && t.due);
  const coming = db.holidays.filter((h) => h.end >= todayKey).slice(0, 5);
  const brk = coming[0];
  res.set('Cache-Control', 'no-store').json({
    today: todayKey,
    dueToday: open.filter((t) => new Date(t.due) <= endOfToday).length, // includes overdue
    overdue: open.filter((t) => new Date(t.due) < now).length,
    dueWeek: open.filter((t) => new Date(t.due) <= weekAhead).length,
    unread: db.inbox.length,
    nextBreak: brk ? { name: brk.name, start: brk.start, end: brk.end } : null,
    breaks: coming.map((h) => ({ name: h.name, start: h.start, end: h.end })), // the next 5, for the largest widget
  });
});

app.post('/login', auth.login);
app.post('/logout', auth.logout);

// ---------- Everything below needs you to be logged in ----------

app.use(auth.requireLogin);
app.use(express.static(PUBLIC));

// The app loads everything it needs in one go.
app.get('/api/state', (req, res) => {
  res.json({
    lessons: db.lessons,
    tasks: db.tasks,
    sections: db.sections,
    emails: db.emails,
    settings: db.settings,
    google: google.status(),
    push: { publicKey: publicKey(), devices: db.subscriptions.length },
    passwordSet: auth.passwordIsSet(),
    importer: { lastImport: db.sync.lastImport || null },
    inbox: db.inbox,
    pushLog: db.pushLog,
    serverStarted: SERVER_STARTED,
    holidays: db.holidays,
    colors: db.colors,
    palette: PALETTE,
  });
});

// --- Small helpers to check what the app sends us ---

class BadInput extends Error {}
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
function time(v) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new BadInput('Times must look like 09:05');
  return v;
}
function required(v, name) {
  if (!v) throw new BadInput(`${name} is required`);
  return v;
}

// Wraps a route so bad input becomes a clear 400 error instead of a crash.
const route = (fn) => (req, res) => {
  try {
    fn(req, res);
  } catch (err) {
    if (err instanceof BadInput) return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
};

// ---------- Timetable ----------

function lessonFrom(body) {
  const lesson = {
    subject: required(text(body.subject, 60), 'Subject'),
    day: Number(body.day),
    start: time(body.start),
    end: time(body.end),
    room: text(body.room, 40),
    teacher: text(body.teacher, 60),
  };
  if (!(lesson.day >= 1 && lesson.day <= 7)) throw new BadInput('Pick a day');
  if (lesson.end <= lesson.start) throw new BadInput('The lesson must end after it starts');
  return lesson;
}

// You can add the same lesson to several days at once: send `days: [1, 3]`.
app.post('/api/lessons', route((req, res) => {
  const days = [...new Set(Array.isArray(req.body.days) ? req.body.days : [req.body.day])];
  if (!days.length) throw new BadInput('Pick at least one day');
  const created = days.map((day) => ({ id: newId(), ...lessonFrom({ ...req.body, day }) }));
  db.lessons.push(...created);
  save();
  res.json(created);
}));

app.put('/api/lessons/:id', route((req, res) => {
  const lesson = db.lessons.find((l) => l.id === req.params.id);
  if (!lesson) return res.status(404).json({ error: 'Lesson not found' });
  Object.assign(lesson, lessonFrom(req.body));
  save();
  res.json(lesson);
}));

app.delete('/api/lessons/:id', route((req, res) => {
  db.lessons = db.lessons.filter((l) => l.id !== req.params.id);
  save();
  res.json({ ok: true });
}));

// ---------- Work (tasks) ----------

const STATUSES = ['todo', 'doing', 'done'];

function taskFrom(body, existing = {}) {
  const due = body.due ? new Date(body.due) : null;
  if (due && isNaN(due)) throw new BadInput('That due date is not valid');
  const status = body.status ?? existing.status ?? 'todo';
  if (!STATUSES.includes(status)) throw new BadInput('Unknown status');
  return {
    title: required(text(body.title ?? existing.title, 200), 'Title'),
    section: text(body.section ?? existing.section, 60),
    due: body.due === undefined ? existing.due ?? null : due?.toISOString() ?? null,
    notes: text(body.notes ?? existing.notes, 2000),
    status,
  };
}

app.post('/api/tasks', route((req, res) => {
  const task = { id: newId(), ...taskFrom(req.body), source: 'manual', createdAt: new Date().toISOString() };
  db.tasks.push(task);
  save();
  res.json(task);
}));

// Send only the fields you want to change, e.g. { "status": "done" }.
app.put('/api/tasks/:id', route((req, res) => {
  const task = db.tasks.find((t) => t.id === req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  Object.assign(task, taskFrom(req.body, task));
  save();
  res.json(task);
}));

app.delete('/api/tasks/:id', route((req, res) => {
  db.tasks = db.tasks.filter((t) => t.id !== req.params.id);
  save();
  res.json({ ok: true });
}));

// ---------- Sections ----------

app.post('/api/sections', route((req, res) => {
  const name = required(text(req.body.name, 60), 'Name');
  if (!db.sections.includes(name)) db.sections.push(name);
  save();
  res.json(db.sections);
}));

app.delete('/api/sections/:name', route((req, res) => {
  db.sections = db.sections.filter((s) => s !== req.params.name);
  save();
  res.json(db.sections);
}));

// ---------- Holidays and days off ----------

function dateOnly(v, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v))) throw new BadInput(`${name} must be a date`);
  return v;
}

app.post('/api/holidays', route((req, res) => {
  const start = dateOnly(req.body.start, 'First day');
  const end = dateOnly(req.body.end || start, 'Last day');
  if (end < start) throw new BadInput('The last day must be on or after the first day');
  const holiday = { id: newId(), name: text(req.body.name, 60) || 'Day off', start, end };
  db.holidays.push(holiday);
  db.holidays.sort((a, b) => a.start.localeCompare(b.start));
  save();
  res.json(holiday);
}));

app.delete('/api/holidays/:id', route((req, res) => {
  db.holidays = db.holidays.filter((h) => h.id !== req.params.id);
  save();
  res.json({ ok: true });
}));

// ---------- Subject colours ----------

// Every colour is dark enough for white text on top (contrast 4.5:1 or more).
const PALETTE = [
  ['Green', '#2b7a62'], ['Teal', '#1a7a8c'], ['Blue', '#3b62b5'], ['Navy', '#2c4a7a'], ['Indigo', '#4f46b8'],
  ['Purple', '#7350ad'], ['Magenta', '#9c3d9c'], ['Pink', '#b0456f'], ['Red', '#b42e2e'], ['Orange', '#b4541a'],
  ['Mustard', '#8a6a10'], ['Olive', '#5f7a25'], ['Brown', '#7a5230'], ['Grey', '#4a5568'],
].map(([name, hex]) => ({ name, hex }));

// { subject: "Maths", color: "#3b62b5" } sets a colour; color: null goes back to automatic.
app.put('/api/colors', route((req, res) => {
  const subject = required(text(req.body.subject, 60), 'Subject');
  if (req.body.color == null) delete db.colors[subject];
  else if (PALETTE.some((p) => p.hex === req.body.color)) db.colors[subject] = req.body.color;
  else throw new BadInput('Pick one of the colours shown');
  save();
  res.json(db.colors);
}));

// ---------- Settings ----------

app.put('/api/settings', route((req, res) => {
  const b = req.body;
  const s = db.settings;
  if (b.lessonReminderMinutes !== undefined) {
    const n = Number(b.lessonReminderMinutes);
    if (!(n >= 0 && n <= 120)) throw new BadInput('Lesson alert must be 0–120 minutes before');
    s.lessonReminderMinutes = n;
  }
  if (b.deadlineHoursBefore !== undefined) {
    if (!Array.isArray(b.deadlineHoursBefore)) throw new BadInput('deadlineHoursBefore must be a list');
    s.deadlineHoursBefore = b.deadlineHoursBefore.map(Number).filter((h) => h > 0 && h <= 24 * 14);
  }
  if (b.morningTime !== undefined) s.morningTime = time(b.morningTime);
  if (b.emailFromFilter !== undefined) s.emailFromFilter = text(b.emailFromFilter, 100);
  if (b.name !== undefined) s.name = text(b.name, 40);
  if (b.badge !== undefined) {
    if (!['work', 'emails', 'both', 'off'].includes(b.badge)) throw new BadInput('Unknown badge option');
    s.badge = b.badge;
  }
  for (const key of ['lessonAlertsPaused', 'deadlineMorningOf', 'emailAlerts', 'classroomAlerts']) {
    if (b[key] !== undefined) s[key] = Boolean(b[key]);
  }
  save();
  res.json(s);
}));

// ---------- Notifications ----------

app.post('/api/push/subscribe', route((req, res) => {
  try {
    addSubscription(req.body);
  } catch (err) {
    throw new BadInput(err.message);
  }
  res.json({ ok: true, devices: db.subscriptions.length });
}));

app.post('/api/push/test', async (req, res) => {
  const delivered = await notifyAll({
    title: 'Test notification ✅',
    body: 'Notifications are working.',
    url: '/#settings',
    tag: 'test',
  });
  res.json({ delivered });
});

// The Apps Script, with your Planner's address and import key filled in.
app.get('/api/apps-script', (req, res) => {
  const base = (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const template = fs.readFileSync(path.resolve('server/apps-script.gs'), 'utf8');
  res.type('text/plain').send(template.replace('{{PLANNER_URL}}', base).replace('{{IMPORT_KEY}}', importKey()));
});

// Makes a new import key (the old script stops working until you copy the new one).
app.post('/api/import/new-key', (req, res) => {
  delete db.secrets.importKey;
  importKey();
  res.json({ ok: true });
});

// ---------- Google ----------

app.get('/auth/google', (req, res) => {
  if (!google.isConfigured()) return res.status(400).send('Google is not set up yet: see README.md, step 4.');
  // A random value we check when Google sends you back, so nobody else can
  // trick your browser into connecting *their* Google account.
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('oauth_state', state, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 10 * 60 * 1000 });
  res.redirect(google.authUrl(state));
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(`Google said: ${req.query.error}`);
    if (!req.query.state || req.query.state !== auth.readCookie(req, 'oauth_state')) {
      throw new Error('Sign-in link expired or was not started here. Try again.');
    }
    await google.handleCallback(String(req.query.code));
    res.clearCookie('oauth_state');
    res.redirect('/#settings');
    // Fetch Classroom and email straight away rather than waiting for the timer.
    syncClassroom().catch((e) => console.error('[syncClassroom]', e.message));
    checkEmail().catch((e) => console.error('[checkEmail]', e.message));
  } catch (err) {
    console.error('[google callback]', err.message);
    res.redirect(`/#settings?googleError=${encodeURIComponent(err.message)}`);
  }
});

app.post('/api/google/sync', async (req, res) => {
  try {
    await syncClassroom();
    await checkEmail();
  } catch {
    // The error is stored and shown in Settings.
  }
  res.json(google.status());
});

app.post('/api/google/disconnect', (req, res) => {
  google.disconnect();
  res.json(google.status());
});

// ---------- Start ----------

// Adds your school's holidays from server/term-dates.json. Each one is added
// only once, so one you remove in the app stays removed.
function addTermDates() {
  const file = path.resolve('server/term-dates.json');
  if (!fs.existsSync(file)) return;
  const done = new Set(db.sync.termDatesAdded || []);
  let added = 0;
  for (const h of JSON.parse(fs.readFileSync(file, 'utf8')).holidays || []) {
    const key = `${h.start}/${h.end}/${h.name}`;
    if (done.has(key) || !/^\d{4}-\d{2}-\d{2}$/.test(h.start) || !/^\d{4}-\d{2}-\d{2}$/.test(h.end)) continue;
    if (!db.holidays.some((x) => x.start === h.start && x.end === h.end)) {
      db.holidays.push({ id: newId(), name: text(h.name, 60) || 'Day off', start: h.start, end: h.end });
      added++;
    }
    done.add(key);
  }
  db.holidays.sort((a, b) => a.start.localeCompare(b.start));
  db.sync.termDatesAdded = [...done];
  save();
  if (added) console.log(`Added ${added} holidays from term-dates.json`);
}

addTermDates();
initPush();
app.listen(PORT, () => {
  console.log(`School Planner running at http://localhost:${PORT}  (timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  if (!auth.passwordIsSet()) console.warn('⚠️  APP_PASSWORD is not set: anyone who can reach this server can open it.');
  if (!google.isConfigured()) console.log('ℹ️  Google is not set up yet (no GOOGLE_CLIENT_ID): Classroom and Gmail are off.');
  startScheduler();
});
