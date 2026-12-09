// The "clock" of the app. While the server runs it:
//   - every 30 seconds: checks whether a lesson alert or deadline reminder is due
//   - every 2 minutes:  checks Gmail for new email
//   - every 15 minutes: syncs your Google Classroom assignments

import { db, save } from './db.js';
import { lessonAlerts, deadlineAlerts } from './reminders.js';
import { notifyAll } from './push.js';
import * as google from './google.js';
import { senderName } from './importer.js';

const SECOND = 1000;

export function startScheduler() {
  every(30 * SECOND, checkReminders);
  every(120 * SECOND, checkEmail);
  every(15 * 60 * SECOND, syncClassroom);
}

// Run `fn` now and then again every `ms`, and never let one failure stop the loop.
function every(ms, fn) {
  const run = () => fn().catch((err) => console.error(`[${fn.name}]`, err.message));
  run();
  setInterval(run, ms);
}

async function checkReminders() {
  const now = new Date();
  const alerts = [
    ...lessonAlerts(db.lessons, db.settings, now, db.sent, db.holidays),
    ...deadlineAlerts(db.tasks, db.settings, now, db.sent),
  ];
  if (!alerts.length) return;

  // Record them as sent *before* sending, so a slow send can't cause a duplicate.
  for (const a of alerts) db.sent[a.key] = now.toISOString();
  pruneSent(now);
  save();
  for (const { key, ...notification } of alerts) await notifyAll(notification);
}

// Forget sent-alert records older than 30 days so the file doesn't grow forever.
function pruneSent(now) {
  const cutoff = now - 30 * 864e5;
  for (const [key, when] of Object.entries(db.sent)) {
    if (new Date(when) < cutoff) delete db.sent[key];
  }
}

function googleReady() {
  return google.isConfigured() && db.google?.refreshToken && !db.google.needsReconnect;
}

// Wraps a Google job: records errors for the Settings screen and sends one
// alert if the Google sign-in has expired.
async function withGoogle(job) {
  if (!googleReady()) return;
  try {
    await job();
    if (db.google) db.google.lastError = null;
  } catch (err) {
    if (!db.google) return; // disconnected while the job was running
    db.google.lastError = err.message;
    if (db.google.needsReconnect) {
      await notifyAll({
        title: 'Reconnect Google',
        body: 'Your Google sign-in expired. Open Settings and tap "Connect Google".',
        url: '/#settings',
        tag: 'google-reconnect',
      });
    }
    throw err;
  } finally {
    save();
  }
}

export async function checkEmail() {
  await withGoogle(async () => notifyNewEmails(await google.checkGmail()));
}

export async function syncClassroom() {
  await withGoogle(async () => notifyNewWork(await google.syncClassroom()));
}

// Alerts for new emails (used by the Google connection and by /api/import).
export async function notifyNewEmails(emails) {
  if (!db.settings.emailAlerts) return;
  const filter = db.settings.emailFromFilter.trim().toLowerCase();
  for (const email of emails) {
    if (filter && !email.from.toLowerCase().includes(filter)) continue;
    await notifyAll({
      title: `✉️ ${senderName(email.from)}`,
      body: email.subject + (email.snippet ? ` — ${email.snippet}` : ''),
      url: '/#today',
      tag: `email:${email.id}`,
    });
  }
}

// Alerts for new Classroom work (used by the Google connection and by /api/import).
export async function notifyNewWork(tasks) {
  if (!db.settings.classroomAlerts) return;
  for (const task of tasks) {
    const due = task.due
      ? ` · due ${new Date(task.due).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`
      : '';
    await notifyAll({
      title: `New work in ${task.section}`,
      body: task.title + due,
      url: '/#work',
      tag: `task:${task.id}`,
    });
  }
}
