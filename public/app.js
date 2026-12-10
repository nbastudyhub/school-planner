// School Planner: the part that runs on your phone.
//
// How it fits together:
//   1. On start it loads everything from the server (/api/state) into `state`.
//   2. Each tab (Today, Timetable, Work, Settings) is a function that turns
//      `state` into HTML. Switching tabs or changing data just re-draws.
//   3. Buttons have a data-action="..." attribute. One click handler (near the
//      bottom) looks up that action in `actions` and runs it.

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TABS = ['today', 'timetable', 'terms', 'work', 'emails', 'settings'];

let state = null; // everything from the server
const ui = { day: null, workFilter: 'active', pushSubscribed: false, googleError: null, showSteps: false, scriptFallback: null };

const view = document.getElementById('view');
const sheet = document.getElementById('sheet');
const sheetForm = document.getElementById('sheet-form');

// =====================================================================
// Talking to the server
// =====================================================================

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    location.href = '/login.html';
    throw new Error('Please log in');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status})`);
  return data;
}

async function refresh() {
  state = await api('GET', '/api/state');
  render();
}

// =====================================================================
// Small helpers
// =====================================================================

// Makes text safe to put inside HTML (so a task called "<b>" shows as text).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const minutesOf = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const isoDay = (d) => ((d.getDay() + 6) % 7) + 1; // Monday = 1 ... Sunday = 7
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayDiff = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 864e5);

function addMinutes(time, mins) {
  const total = Math.min(minutesOf(time) + mins, 23 * 60 + 59);
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

// ISO date -> the "2026-12-09T15:30" format a datetime-local input wants.
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${hhmm(d)}`;
}

// "08:50" today, "Wed 08:50" this week, otherwise "9 Dec 08:50".
function sentTime(iso) {
  const d = new Date(iso);
  const days = dayDiff(d, new Date());
  if (days === 0) return hhmm(d);
  if (days < 7) return `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${hhmm(d)}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${hhmm(d)}`;
}

function ago(iso) {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

// A subject's colour: the one you picked in Settings, or else one chosen
// automatically from its name (so it stays the same every time).
// All of them are dark enough for white text on top (contrast 4.5:1 or more).
const PALETTE = ['#2b7a62', '#3b62b5', '#b0456f', '#b4541a', '#7350ad', '#1a7a8c', '#8a6a10', '#5f7a25'];
function colorFor(name) {
  if (!name) return 'var(--muted)';
  return state?.colors?.[name] || autoColorFor(name);
}
function autoColorFor(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// "2026-12-09" for a date (local time), the format holidays are stored in.
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };

// The holiday or day off that includes `date`, if any.
const holidayOn = (date) => state.holidays.find((h) => h.start <= dateKey(date) && dateKey(date) <= h.end) || null;

// "Sat 19 Dec – Mon 4 Jan", or "Fri 5 Feb" for a single day.
function rangeText(h) {
  const f = (key) => fromKey(key).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return h.start === h.end ? f(h.start) : `${f(h.start)} – ${f(h.end)}`;
}

const lessonsOn = (day) => state.lessons
  .filter((l) => l.day === day)
  .sort((a, b) => a.start.localeCompare(b.start));

// Every section name in use: ones you made, task sections and lesson subjects.
function allSections() {
  const names = new Set([
    ...state.sections,
    ...state.tasks.map((t) => t.section),
    ...state.lessons.map((l) => l.subject),
  ].filter(Boolean));
  return [...names].sort((a, b) => a.localeCompare(b));
}

// "Today 17:00", "Tomorrow 09:00", "Fri 15:30", "12 Dec", "Overdue"
function dueLabel(iso) {
  const due = new Date(iso);
  const now = new Date();
  const days = dayDiff(now, due);
  if (due < now) return { cls: 'late', text: days === 0 ? `Overdue · ${hhmm(due)}` : `Overdue · ${-days}d` };
  if (days === 0) return { cls: 'soon', text: `Today ${hhmm(due)}` };
  if (days === 1) return { cls: 'soon', text: `Tomorrow ${hhmm(due)}` };
  if (days < 7) return { cls: '', text: `${due.toLocaleDateString('en-GB', { weekday: 'short' })} ${hhmm(due)}` };
  return { cls: '', text: due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) };
}

const byDue = (a, b) => (a.due ? new Date(a.due) : Infinity) - (b.due ? new Date(b.due) : Infinity)
  || a.title.localeCompare(b.title);

// "Ms Smith <smith@school.org>" -> "Ms Smith"
const senderName = (from) => from.match(/^"?([^"<]+?)"?\s*</)?.[1] || from;

let toastTimer;
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// =====================================================================
// Pieces of HTML used on more than one screen
// =====================================================================

function lessonRow(lesson, { past = false } = {}) {
  const meta = [lesson.room, lesson.teacher].filter(Boolean).join(' · ');
  return `
    <button class="row ${past ? 'past' : ''}" data-action="edit-lesson" data-id="${lesson.id}">
      <span class="bar" style="background:${colorFor(lesson.subject)}"></span>
      <span class="grow">
        <span class="title">${esc(lesson.subject)}</span>
        ${meta ? `<span class="meta">${esc(meta)}</span>` : ''}
      </span>
      <span class="time">${lesson.start}<br>${lesson.end}</span>
    </button>`;
}

function taskRow(task, { showSection = false } = {}) {
  const due = task.due ? dueLabel(task.due) : null;
  const meta = [
    showSection && task.section ? `<span class="dot" style="background:${colorFor(task.section)}"></span> ${esc(task.section)}` : '',
    task.status === 'doing' ? 'In progress' : '',
    task.source === 'classroom' ? '<span class="badge">Classroom</span>' : '',
  ].filter(Boolean).map((part) => `<span>${part}</span>`).join('<span aria-hidden="true">·</span>');
  return `
    <div class="row ${task.status === 'done' ? 'is-done' : ''}">
      <button class="check ${task.status}" data-action="toggle-task" data-id="${task.id}"
        aria-label="${task.status === 'done' ? 'Mark as not done' : 'Mark as done'}">
        <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
      </button>
      <button class="row-main" data-action="edit-task" data-id="${task.id}">
        <span class="grow">
          <span class="title">${esc(task.title)}</span>
          ${meta ? `<span class="meta">${meta}</span>` : ''}
        </span>
        ${due && task.status !== 'done' ? `<span class="due ${due.cls}">${due.text}</span>` : ''}
      </button>
    </div>`;
}

function pageHead(title, sub, button = '') {
  return `<header class="page-head"><div><h1>${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>${button}</header>`;
}

// =====================================================================
// Tab: Today
// =====================================================================

function viewToday() {
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const holiday = holidayOn(now);
  const today = holiday ? [] : lessonsOn(isoDay(now)); // no lessons on a day off
  const current = today.find((l) => minutesOf(l.start) <= nowMin && nowMin < minutesOf(l.end));
  const next = today.find((l) => minutesOf(l.start) > nowMin);

  // --- The big card at the top ---
  let hero;
  if (!state.lessons.length) {
    hero = `
      <div class="hero">
        <div class="label">Get started</div>
        <div class="subject">Add your timetable</div>
        <div class="detail">Then you'll get an alert before every lesson.</div>
        <div class="btn-row"><button class="btn" data-action="go" data-to="#timetable">Open timetable</button></div>
      </div>`;
  } else if (current) {
    const done = (nowMin - minutesOf(current.start)) / (minutesOf(current.end) - minutesOf(current.start));
    hero = `
      <div class="hero colored" style="background:${colorFor(current.subject)}">
        <div class="label">Now · until ${current.end}</div>
        <div class="subject">${esc(current.subject)}</div>
        <div class="detail">${esc([current.room, current.teacher].filter(Boolean).join(' · ')) || '&nbsp;'}</div>
        ${next ? `<div class="detail">Next: ${esc(next.subject)} at ${next.start}</div>` : ''}
        <div class="progress"><div style="width:${Math.round(done * 100)}%"></div></div>
      </div>`;
  } else if (next) {
    const mins = minutesOf(next.start) - nowMin;
    const when = mins < 60 ? `in ${mins} min` : `at ${next.start}`;
    hero = `
      <div class="hero colored" style="background:${colorFor(next.subject)}">
        <div class="label">Next · ${when}</div>
        <div class="subject">${esc(next.subject)}</div>
        <div class="detail">${next.start}–${next.end}${next.room ? ` · ${esc(next.room)}` : ''}</div>
      </div>`;
  } else {
    // Nothing left today: find the next school day that has lessons
    // (skipping holidays, so this can be weeks away).
    let nextDay = null;
    for (let i = 1; i <= 120 && !nextDay; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const first = holidayOn(d) ? null : lessonsOn(isoDay(d))[0];
      const label = i === 1 ? 'Tomorrow' : i < 7 ? DAYS[isoDay(d) - 1]
        : d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
      if (first) nextDay = { lesson: first, label };
    }
    const label = holiday ? `${esc(holiday.name)} · no lessons` : today.length ? 'Lessons finished' : 'No lessons today';
    hero = `
      <div class="hero">
        <div class="label">${label}</div>
        <div class="subject">${nextDay ? esc(nextDay.lesson.subject) : 'Free'}</div>
        <div class="detail">${nextDay ? `${holiday ? 'Back ' : ''}${nextDay.label} at ${nextDay.lesson.start}` : ''}</div>
      </div>`;
  }

  // --- Work due in the next week (and anything overdue) ---
  const weekAhead = now.getTime() + 7 * 864e5;
  const dueSoon = state.tasks
    .filter((t) => t.status !== 'done' && t.due && new Date(t.due) < weekAhead)
    .sort(byDue);

  // --- The next school break (hidden while you're on one: the big card shows it) ---
  const todayKey = dateKey(now);
  const nextBreak = holiday ? null : state.holidays.find((h) => h.start > todayKey);
  let breakCard = '';
  if (nextBreak) {
    const until = daysBetween(todayKey, nextBreak.start);
    breakCard = `
      <h2>Next break</h2>
      <div class="list">
        <button class="row" data-action="go" data-to="#terms">
          <span class="grow"><span class="title">${esc(nextBreak.name)}</span><span class="meta">${rangeText(nextBreak)}</span></span>
          <span class="due ${until <= 7 ? 'soon' : ''}">${until === 1 ? 'Tomorrow' : `In ${until} days`}</span>
        </button>
      </div>`;
  }

  const dateText = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  return `
    ${pageHead(greeting(now) + (state.settings.name ? `, ${esc(state.settings.name)}` : ''), dateText)}
    ${notificationNudge()}
    ${hero}

    ${today.length ? `
      <h2>Today's lessons</h2>
      <div class="list">${today.map((l) => lessonRow(l, { past: minutesOf(l.end) <= nowMin })).join('')}</div>` : ''}

    <h2>Due this week</h2>
    <div class="list">
      ${dueSoon.length ? dueSoon.map((t) => taskRow(t, { showSection: true })).join('')
        : '<p class="empty">Nothing due in the next 7 days 🎉</p>'}
    </div>

    ${breakCard}
  `;
}

// =====================================================================
// Tab: Emails
// =====================================================================

function emailRow(e) {
  const inner = `
    <span class="grow">
      <span class="title">${esc(senderName(e.from))}</span>
      <span class="meta">${esc(e.subject)}</span>
    </span>
    <span class="time">${ago(e.date)}</span>`;
  return e.link
    ? `<a class="row" href="${esc(e.link)}" target="_blank" rel="noopener">${inner}</a>`
    : `<div class="row">${inner}</div>`;
}

function viewEmails() {
  if (!syncing()) {
    return `
      ${pageHead('Emails')}
      <div class="card">
        <p><strong>Not syncing yet</strong></p>
        <p class="small-print">Set up the sync script in Settings → Google Classroom &amp; Gmail, and your school emails will show here.</p>
        <div class="btn-row"><button class="btn primary" data-action="go" data-to="#settings">Open Settings</button></div>
      </div>`;
  }
  const unread = state.inbox;
  const unreadIds = new Set(unread.map((e) => e.id));
  const earlier = state.emails.filter((e) => !unreadIds.has(e.id)); // alerted before, read since
  return `
    ${pageHead('Emails', `${unread.length} unread · updated ${ago(state.importer.lastImport || state.google.lastGmailCheck)}`,
      '<a class="btn small" href="https://mail.google.com/" target="_blank" rel="noopener">Open Gmail</a>')}
    <h2>Unread</h2>
    <div class="list">${unread.length ? unread.map(emailRow).join('') : '<p class="empty">Inbox zero 🎉 Nothing unread.</p>'}</div>
    ${earlier.length ? `<h2>Earlier alerts</h2><div class="list">${earlier.slice(0, 15).map(emailRow).join('')}</div>` : ''}
    <p class="small-print" style="margin:12px 4px 0">Shows who each email is from and its subject. Tap one to open it in Gmail.
    Updates every 10 minutes.</p>
  `;
}

function greeting(now) {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

// A reminder on Today if notifications aren't on yet.
function notificationNudge() {
  const s = pushSupport();
  if (s === 'on' || s === 'unsupported') return '';
  return `
    <button class="notice nudge" data-action="go" data-to="#settings">
      <p><strong>Turn on notifications</strong></p>
      <small>${s === 'install' ? 'First add this app to your Home Screen. Tap to see how.' : 'Tap to set up lesson and deadline alerts.'}</small>
    </button>`;
}

// =====================================================================
// Tab: Timetable
// =====================================================================

function viewTimetable() {
  if (!ui.day) {
    const today = isoDay(new Date());
    ui.day = today > 5 && !lessonsOn(today).length ? 1 : today;
  }
  const lessons = lessonsOn(ui.day);
  const count = state.lessons.length;

  return `
    ${pageHead('Timetable', `${count} lesson${count === 1 ? '' : 's'} a week`,
      '<button class="btn small primary" data-action="add-lesson">+ Lesson</button>')}
    <div class="chips" role="tablist">
      ${DAYS.map((name, i) => `
        <button class="chip ${ui.day === i + 1 ? 'on' : ''}" role="tab" aria-selected="${ui.day === i + 1}"
          data-action="pick-day" data-day="${i + 1}">${name.slice(0, 3)}</button>`).join('')}
    </div>
    <h2>${DAYS[ui.day - 1]}</h2>
    <div class="list">
      ${lessons.length ? lessons.map((l) => lessonRow(l)).join('')
        : `<p class="empty">No lessons on ${DAYS[ui.day - 1]}.</p>`}
    </div>
    <div class="btn-row"><button class="btn" data-action="add-lesson">Add a lesson on ${DAYS[ui.day - 1]}</button></div>
  `;
}

// =====================================================================
// Tab: Term dates
// =====================================================================

// "2026–27": school years run September to August.
function schoolYear(key) {
  const [y, m] = key.split('-').map(Number);
  const first = m >= 9 ? y : y - 1;
  return `${first}–${String(first + 1).slice(2)}`;
}

const daysBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 864e5);

function viewTerms() {
  const todayKey = dateKey(new Date());
  const upcoming = state.holidays.filter((h) => h.end >= todayKey); // finished ones are hidden
  const current = upcoming.find((h) => h.start <= todayKey);
  const next = upcoming.find((h) => h.start > todayKey);

  // --- Countdown card ---
  let hero = '';
  if (current) {
    const left = daysBetween(todayKey, current.end);
    hero = `
      <div class="hero">
        <div class="label">Now</div>
        <div class="subject">${esc(current.name)}</div>
        <div class="detail">${left === 0 ? 'Last day off today' : `Until ${rangeText({ start: current.end, end: current.end })} · ${left} more day${left === 1 ? '' : 's'}`}</div>
      </div>`;
  } else if (next) {
    const until = daysBetween(todayKey, next.start);
    hero = `
      <div class="hero">
        <div class="label">Next break · ${until === 1 ? 'tomorrow' : `in ${until} days`}</div>
        <div class="subject">${esc(next.name)}</div>
        <div class="detail">${rangeText(next)}</div>
      </div>`;
  }

  // --- Every upcoming day off, grouped by school year ---
  const years = [...new Set(upcoming.map((h) => schoolYear(h.start)))];
  const row = (h) => {
    const days = daysBetween(h.start, h.end) + 1;
    return `
      <button class="row" data-action="remove-holiday" data-id="${h.id}">
        <span class="grow"><span class="title">${esc(h.name)}</span><span class="meta">${rangeText(h)}</span></span>
        ${h === current ? '<span class="badge">Now</span>' : `<span class="time">${days} day${days === 1 ? '' : 's'}</span>`}
      </button>`;
  };

  return `
    ${pageHead('Term dates', 'Holidays and days off', '<button class="btn small primary" data-action="add-holiday">+ Add</button>')}
    ${hero}
    ${years.length ? years.map((y) => `
      <h2>${y}</h2>
      <div class="list">${upcoming.filter((h) => schoolYear(h.start) === y).map(row).join('')}</div>`).join('')
      : '<p class="empty">No holidays added yet. Tap + Add.</p>'}
    <p class="small-print" style="margin:12px 4px 0">No lesson alerts on these days. Deadline reminders still come.
    Tap a holiday to remove it.</p>
  `;
}

// =====================================================================
// Tab: Work
// =====================================================================

function viewWork() {
  const filters = { active: 'To do', done: 'Done', all: 'All' };
  const keep = {
    active: (t) => t.status !== 'done',
    done: (t) => t.status === 'done',
    all: () => true,
  }[ui.workFilter];
  const tasks = state.tasks.filter(keep);
  const sort = ui.workFilter === 'done' ? (a, b) => -byDue(a, b) : byDue;

  // One group per section, plus "No section" at the end.
  const groups = [...allSections(), ''].map((name) => ({
    name,
    tasks: tasks.filter((t) => (t.section || '') === name).sort(sort),
    removable: state.sections.includes(name),
  }))
    // Hide empty groups, except sections you made yourself on the "To do" view.
    .filter((g) => g.tasks.length || (ui.workFilter === 'active' && g.removable));

  const open = state.tasks.filter((t) => t.status !== 'done').length;

  return `
    ${pageHead('Work', `${open} to do`, '<button class="btn small primary" data-action="add-task">+ Task</button>')}
    <div class="chips">
      ${Object.entries(filters).map(([key, label]) => `
        <button class="chip ${ui.workFilter === key ? 'on' : ''}" data-action="work-filter" data-filter="${key}">${label}</button>`).join('')}
      <button class="chip" data-action="add-section">+ Section</button>
    </div>
    ${groups.length ? groups.map((g) => `
      <h2 class="group-head">
        <span class="dot" style="background:${colorFor(g.name)}"></span>
        <span class="grow">${esc(g.name || 'No section')}</span>
        <button class="link" data-action="add-task" data-section="${esc(g.name)}" aria-label="Add a task to ${esc(g.name || 'No section')}">+ Add</button>
      </h2>
      <div class="list">
        ${g.tasks.length ? g.tasks.map((t) => taskRow(t)).join('') : `
          <div class="row"><span class="grow meta">Nothing here yet.</span>
            <button class="btn small danger" data-action="remove-section" data-name="${esc(g.name)}">Remove section</button></div>`}
      </div>`).join('') : `
      <p class="empty">${ui.workFilter === 'done' ? 'Nothing finished yet.' : 'No work here yet. Add a task, or connect Google Classroom in Settings.'}</p>`}
  `;
}

// =====================================================================
// Tab: Settings
// =====================================================================

function isIOS() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isInstalled() {
  return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// Can this device get notifications, and are they on?
function pushSupport() {
  if (isIOS() && !isInstalled()) return 'install'; // iPhone only allows push for Home Screen apps
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted' && ui.pushSubscribed) return 'on';
  return 'off';
}

function notificationsBlock() {
  const devices = state.push.devices;
  const deviceText = `${devices} device${devices === 1 ? '' : 's'} getting notifications`;
  switch (pushSupport()) {
    case 'install':
      return `
        <div class="card">
          <p><strong>Add this app to your Home Screen first</strong></p>
          <ol class="steps">
            <li>Tap the <strong>Share</strong> button in Safari (the square with an arrow).</li>
            <li>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
            <li>Open <strong>Planner</strong> from your Home Screen and come back here.</li>
          </ol>
          <p class="small-print">iPhones only allow notifications from apps on the Home Screen (iOS 16.4 or newer).</p>
        </div>`;
    case 'unsupported':
      return '<div class="card"><p>This browser can\'t show notifications.</p></div>';
    case 'denied':
      return `
        <div class="card">
          <p><strong>Notifications are blocked</strong></p>
          <p class="small-print">Open the iPhone <strong>Settings</strong> app → <strong>Notifications</strong> → <strong>Planner</strong> and turn on Allow Notifications.</p>
        </div>`;
    case 'on':
      return `
        <div class="card">
          <p><strong>✅ Notifications are on</strong> for this device</p>
          <p class="small-print">${deviceText}</p>
          <div class="btn-row"><button class="btn" data-action="test-push">Send a test notification</button></div>
        </div>`;
    default:
      return `
        <div class="card">
          <p>Get alerts for lessons, deadlines, new Classroom work and emails.</p>
          <div class="btn-row"><button class="btn primary" data-action="enable-push">Turn on notifications</button></div>
          ${devices ? `<p class="small-print">${deviceText}</p>` : ''}
        </div>`;
  }
}

function toggle(setting, checked, label, meta = '') {
  return `
    <label class="setting">
      <span class="grow">${label}${meta ? `<br><span class="meta">${meta}</span>` : ''}</span>
      <input type="checkbox" class="toggle" data-setting="${setting}" ${checked ? 'checked' : ''}>
    </label>`;
}

// Is Classroom/Gmail data arriving by either route?
const syncing = () => state.google.connected || Boolean(state.importer.lastImport);

// The alert switches for Classroom and email, shown once data is arriving.
function syncAlerts() {
  const s = state.settings;
  const last = [state.importer.lastImport, state.google.lastClassroomSync].filter(Boolean).sort().at(-1);
  return `
    <div class="list">
      ${toggle('classroomAlerts', s.classroomAlerts, 'New Classroom work', `Last synced ${ago(last)}`)}
      ${toggle('emailAlerts', s.emailAlerts, 'New emails')}
      <label class="setting">
        <span class="grow">Only emails from<br><span class="meta">Leave empty for all. E.g. <em>@myschool.org</em></span></span>
        <input type="text" data-setting="emailFromFilter" value="${esc(s.emailFromFilter)}" placeholder="Anyone" style="max-width:45%">
      </label>
    </div>`;
}

// Route 1: the Apps Script that runs inside your school Google account.
function importBlock() {
  const last = state.importer.lastImport;
  const stale = last && Date.now() - new Date(last) > 30 * 60 * 1000; // should arrive every 10 min
  const steps = `
    <ol class="steps">
      <li>Do this on a <strong>computer</strong>: open this Planner there, log in, and come to Settings.</li>
      <li>Click <strong>Copy script</strong> below. It has your Planner's address and a secret key filled in.</li>
      <li>Go to <strong>script.google.com</strong> with your <strong>school</strong> account and open your test project (or make a new one).</li>
      <li>Select all the code, delete it, and paste.</li>
      <li>If it's a new project: next to <strong>Services</strong> click <strong>+</strong> and add <strong>Google Classroom API</strong>.</li>
      <li>Click <strong>Save</strong>, pick <strong>setup</strong> in the function menu, click <strong>Run</strong> and allow access.</li>
    </ol>`;
  return `
    ${stale ? `<div class="notice warn"><p><strong>The script hasn't synced for a while</strong></p>
      <small>Last sync ${ago(last)}. Open it at script.google.com and check <strong>Executions</strong> on the left for errors.</small></div>` : ''}
    <div class="card">
      ${last
        ? `<p><strong>✅ Syncing from your school account</strong></p><p class="small-print">Last sync ${ago(last)}. It runs every 10 minutes.</p>`
        : `<p><strong>Sync with a script in your school account</strong></p>
           <p class="small-print">Works even when your school blocks "Connect Google". The script reads your Classroom work and
           the sender and subject of new emails, and sends them only to this Planner.</p>${steps}`}
      <div class="btn-row">
        <button class="btn ${last ? '' : 'primary'}" data-action="copy-script">Copy script</button>
        ${last ? '<button class="btn" data-action="show-steps">Setup steps</button>' : ''}
        <button class="btn danger" data-action="new-import-key">New key</button>
      </div>
      ${ui.showSteps && last ? steps : ''}
      ${ui.scriptFallback ? `<label style="margin-top:12px"><span>Select all of this and copy it</span>
        <textarea rows="8" readonly>${esc(ui.scriptFallback)}</textarea></label>` : ''}
    </div>`;
}

// Route 2: "Connect Google" (only works if your school allows it).
function googleBlock() {
  const g = state.google;
  if (!g.configured) return '';
  const error = ui.googleError || g.lastError;
  if (!g.connected || g.needsReconnect) {
    return `
      <h2>Connect Google directly</h2>
      ${error ? `<div class="notice warn"><p><strong>Google problem</strong></p><small>${esc(error)}</small></div>` : ''}
      <div class="card">
        <p>${g.needsReconnect ? 'Your Google sign-in has expired.' : 'Only works if your school allows this app. If it says "Access blocked", use the script above instead.'}</p>
        <div class="btn-row"><a class="btn" href="/auth/google">${g.needsReconnect ? 'Reconnect Google' : 'Connect Google'}</a></div>
      </div>`;
  }
  return `
    <h2>Connect Google directly</h2>
    ${error ? `<div class="notice warn"><p><strong>Last sync had a problem</strong></p><small>${esc(error)}</small></div>` : ''}
    <div class="list">
      <div class="setting"><span class="grow">Connected as<br><span class="meta">${esc(g.email)}</span></span></div>
    </div>
    <div class="btn-row">
      <button class="btn" data-action="google-sync">Sync now</button>
      <button class="btn danger" data-action="google-disconnect">Disconnect</button>
    </div>`;
}

function colorsBlock() {
  const subjects = allSections();
  if (!subjects.length) return '<div class="card"><p class="small-print">Add lessons or work first.</p></div>';
  const nameOf = (hex) => state.palette.find((p) => p.hex === hex)?.name || 'Custom';
  return `
    <div class="list">
      ${subjects.map((s) => `
        <button class="row" data-action="pick-color" data-subject="${esc(s)}">
          <span class="dot big" style="background:${colorFor(s)}"></span>
          <span class="grow"><span class="title">${esc(s)}</span></span>
          <span class="meta">${state.colors[s] ? nameOf(state.colors[s]) : 'Automatic'}</span>
        </button>`).join('')}
    </div>`;
}

function viewSettings() {
  const s = state.settings;
  const minuteOptions = [0, 2, 5, 10, 15, 20, 30];
  const deadlineOptions = [[168, '1 week before'], [72, '3 days before'], [24, '1 day before'], [2, '2 hours before']];

  return `
    ${pageHead('Settings')}

    <h2>You</h2>
    <div class="list">
      <label class="setting">
        <span class="grow">Your name<br><span class="meta">For the greeting on Today</span></span>
        <input type="text" data-setting="name" value="${esc(state.settings.name)}" placeholder="First name"
          autocapitalize="words" autocomplete="given-name" style="max-width:45%">
      </label>
    </div>

    <h2>Notifications</h2>
    ${notificationsBlock()}

    <h2>Lesson alerts</h2>
    <div class="list">
      ${toggle('lessonAlertsOn', !s.lessonAlertsPaused, 'Alert before lessons', 'Switch off to pause them all')}
      <label class="setting">
        <span class="grow">When</span>
        <select data-setting="lessonReminderMinutes">
          ${minuteOptions.map((m) => `<option value="${m}" ${s.lessonReminderMinutes === m ? 'selected' : ''}>
            ${m === 0 ? 'When it starts' : `${m} min before`}</option>`).join('')}
        </select>
      </label>
    </div>

    <h2>App icon number</h2>
    <div class="list">
      <label class="setting">
        <span class="grow">Count</span>
        <select data-setting="badge">
          ${[['work', 'Work due today'], ['emails', 'Unread emails'], ['both', 'Both'], ['off', 'Nothing']].map(([v, l]) =>
            `<option value="${v}" ${s.badge === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </label>
    </div>
    <p class="small-print" style="margin:8px 4px 0">The red number on the Planner icon. It updates when you open the app or get a notification.</p>

    <h2>Deadline reminders</h2>
    <div class="list">
      ${deadlineOptions.map(([hours, label]) => `
        <label class="setting">
          <span class="grow">${label}</span>
          <input type="checkbox" class="toggle" data-deadline-hours="${hours}" ${s.deadlineHoursBefore.includes(hours) ? 'checked' : ''}>
        </label>`).join('')}
      ${toggle('deadlineMorningOf', s.deadlineMorningOf, 'On the morning it\'s due')}
      <label class="setting">
        <span class="grow">Morning reminder time</span>
        <input type="time" data-setting="morningTime" value="${s.morningTime}">
      </label>
    </div>

    <h2>Subject colours</h2>
    ${colorsBlock()}

    <h2>Google Classroom &amp; Gmail</h2>
    ${importBlock()}
    ${syncing() ? syncAlerts() : ''}
    ${googleBlock()}

    <h2>Recent notifications</h2>
    <div class="list">
      ${state.pushLog.length ? state.pushLog.slice(0, 8).map((n) => `
        <div class="row">
          <span class="grow"><span class="title">${esc(n.title)}</span>
            <span class="meta">${n.delivered === n.total ? `Sent to ${n.total} device${n.total === 1 ? '' : 's'}` : `Only reached ${n.delivered} of ${n.total} devices`}</span></span>
          <span class="time">${sentTime(n.sentAt)}</span>
        </div>`).join('') : '<p class="empty">None sent yet.</p>'}
    </div>
    <p class="small-print" style="margin:8px 4px 0">When the server sent each one. If a notification reached your phone much later,
    the delay was on the phone's side. Server running since ${sentTime(state.serverStarted)}.</p>

    ${state.passwordSet ? `
      <h2>Account</h2>
      <div class="btn-row"><button class="btn danger" data-action="logout">Log out</button></div>` : ''}
  `;
}

// =====================================================================
// Pop-up forms (add / edit)
// =====================================================================

// Shows the sheet with `html` inside. `onSubmit` gets the form data and which
// button was pressed. If it throws, the error shows in the form.
function openSheet(html, onSubmit) {
  sheetForm.innerHTML = html;
  sheetForm.onsubmit = async (e) => {
    e.preventDefault();
    const errorEl = sheetForm.querySelector('.form-error');
    errorEl.textContent = '';
    try {
      const closeSheet = await onSubmit(new FormData(sheetForm), e.submitter?.value);
      if (closeSheet === false) return;
      sheet.close();
      await refresh();
    } catch (err) {
      errorEl.textContent = err.message;
    }
  };
  sheet.showModal();
  // Don't pop the iPhone keyboard up straight away when editing.
  sheetForm.querySelector('[autofocus]')?.focus();
}

function sheetHead(title) {
  return `
    <div class="sheet-head">
      <button type="button" class="btn small" data-action="close-sheet">Cancel</button>
      <h3>${title}</h3>
      <button type="submit" class="btn small primary" value="save">Save</button>
    </div>`;
}

function sectionOptions() {
  return `<datalist id="section-list">${allSections().map((s) => `<option value="${esc(s)}">`).join('')}</datalist>`;
}

function lessonSheet(lesson) {
  const isNew = !lesson;
  const day = lesson?.day ?? ui.day ?? 1;
  const start = lesson?.start ?? lessonsOn(day).at(-1)?.end ?? '09:00';
  const end = lesson?.end ?? addMinutes(start, 60);

  openSheet(`
    ${sheetHead(isNew ? 'New lesson' : 'Edit lesson')}
    <label><span>Subject</span>
      <input name="subject" list="section-list" value="${esc(lesson?.subject)}" required ${isNew ? 'autofocus' : ''}
        placeholder="e.g. Maths" autocapitalize="words">
    </label>
    ${sectionOptions()}
    <p class="field-label">${isNew ? 'Days (pick every day this lesson happens)' : 'Day'}</p>
    <div class="days">
      ${DAYS.map((name, i) => `
        <label><input type="${isNew ? 'checkbox' : 'radio'}" name="day" value="${i + 1}" ${day === i + 1 ? 'checked' : ''}>
        <span>${name.slice(0, 2)}</span></label>`).join('')}
    </div>
    <div class="two">
      <label><span>Starts</span><input type="time" name="start" value="${start}" required></label>
      <label><span>Ends</span><input type="time" name="end" value="${end}" required></label>
    </div>
    <div class="two">
      <label><span>Room</span><input name="room" value="${esc(lesson?.room)}" placeholder="Optional"></label>
      <label><span>Teacher</span><input name="teacher" value="${esc(lesson?.teacher)}" placeholder="Optional"></label>
    </div>
    <p class="form-error" role="alert"></p>
    ${isNew ? '' : '<button type="submit" class="btn danger" value="delete" formnovalidate>Delete lesson</button>'}
  `, async (form, button) => {
    if (button === 'delete') {
      if (!confirm(`Delete ${lesson.subject} on ${DAYS[lesson.day - 1]}?`)) return false;
      await api('DELETE', `/api/lessons/${lesson.id}`);
      return toast('Lesson deleted');
    }
    const body = {
      subject: form.get('subject'),
      start: form.get('start'),
      end: form.get('end'),
      room: form.get('room'),
      teacher: form.get('teacher'),
    };
    if (isNew) {
      const days = form.getAll('day').map(Number);
      if (!days.length) throw new Error('Pick at least one day');
      await api('POST', '/api/lessons', { ...body, days });
      toast(days.length > 1 ? `Added on ${days.length} days` : 'Lesson added');
    } else {
      await api('PUT', `/api/lessons/${lesson.id}`, { ...body, day: Number(form.get('day')) });
      toast('Saved');
    }
  });
}

function taskSheet(task, presetSection = '') {
  const isNew = !task;
  const fromClassroom = task?.source === 'classroom';
  const lock = fromClassroom ? 'readonly' : ''; // Classroom fills these in itself

  openSheet(`
    ${sheetHead(isNew ? 'New task' : 'Edit task')}
    ${fromClassroom ? '<p class="small-print" style="margin-top:-4px">From Google Classroom: title, class and due date update automatically.</p>' : ''}
    <label><span>What needs doing</span>
      <input name="title" value="${esc(task?.title)}" required ${lock} ${isNew ? 'autofocus' : ''} placeholder="e.g. History essay">
    </label>
    <label><span>Section</span>
      <input name="section" list="section-list" value="${esc(task?.section ?? presetSection)}" ${lock}
        placeholder="e.g. Maths, Revision, Clubs" autocapitalize="words">
    </label>
    ${sectionOptions()}
    <div class="two">
      <label><span>Due</span><input type="datetime-local" name="due" value="${toLocalInput(task?.due)}" ${lock}></label>
      <label><span>Status</span>
        <select name="status">
          ${[['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done']].map(([v, l]) => `
            <option value="${v}" ${(task?.status ?? 'todo') === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </label>
    </div>
    ${fromClassroom
      ? `${task.notes ? `<label><span>Instructions</span><p class="notes">${esc(task.notes)}</p></label>` : ''}
         <a class="btn" href="${esc(task.link)}" target="_blank" rel="noopener" style="width:100%">Open in Google Classroom</a>`
      : `<label><span>Notes</span><textarea name="notes" rows="3" placeholder="Optional">${esc(task?.notes)}</textarea></label>`}
    <p class="form-error" role="alert"></p>
    ${isNew || fromClassroom ? '' : '<button type="submit" class="btn danger" value="delete" formnovalidate>Delete task</button>'}
  `, async (form, button) => {
    if (button === 'delete') {
      if (!confirm(`Delete "${task.title}"?`)) return false;
      await api('DELETE', `/api/tasks/${task.id}`);
      return toast('Task deleted');
    }
    const due = form.get('due');
    const body = fromClassroom
      ? { status: form.get('status') }
      : {
        title: form.get('title'),
        section: form.get('section'),
        due: due ? new Date(due).toISOString() : null,
        notes: form.get('notes'),
        status: form.get('status'),
      };
    await api(isNew ? 'POST' : 'PUT', isNew ? '/api/tasks' : `/api/tasks/${task.id}`, body);
    toast(isNew ? 'Task added' : 'Saved');
  });
}

function holidaySheet() {
  const today = dateKey(new Date());
  openSheet(`
    ${sheetHead('Holiday or day off')}
    <label><span>Name</span>
      <input name="name" required autofocus placeholder="e.g. Christmas holidays, Half term, Training day" autocapitalize="sentences">
    </label>
    <div class="two">
      <label><span>First day</span><input type="date" name="start" value="${today}" required></label>
      <label><span>Last day</span><input type="date" name="end" placeholder="Same day"></label>
    </div>
    <p class="small-print">Leave the last day empty for a single day off.</p>
    <p class="form-error" role="alert"></p>
  `, async (form) => {
    await api('POST', '/api/holidays', { name: form.get('name'), start: form.get('start'), end: form.get('end') || form.get('start') });
    toast('Holiday added');
  });
}

function colorSheet(subject) {
  const current = state.colors[subject] || '';
  const swatch = (value, hex, name) => `
    <label class="swatch">
      <input type="radio" name="color" value="${value}" ${current === value ? 'checked' : ''}>
      <span style="background:${hex}"></span><small>${name}</small>
    </label>`;
  openSheet(`
    ${sheetHead(esc(subject))}
    <p class="field-label">Pick a colour</p>
    <div class="swatches">
      ${swatch('', autoColorFor(subject), 'Auto')}
      ${state.palette.map((p) => swatch(p.hex, p.hex, p.name)).join('')}
    </div>
    <p class="form-error" role="alert"></p>
  `, async (form) => {
    await api('PUT', '/api/colors', { subject, color: form.get('color') || null });
    toast('Colour saved');
  });
}

function sectionSheet() {
  openSheet(`
    ${sheetHead('New section')}
    <label><span>Name</span>
      <input name="name" required autofocus placeholder="e.g. Revision, Coursework, Clubs" autocapitalize="words">
    </label>
    <p class="small-print">Sections group your work. Lesson subjects and Classroom classes become sections automatically.</p>
    <p class="form-error" role="alert"></p>
  `, async (form) => {
    await api('POST', '/api/sections', { name: form.get('name') });
    ui.workFilter = 'active';
    toast('Section added');
  });
}

// =====================================================================
// Notifications
// =====================================================================

// The server's public key arrives as text; the browser wants raw bytes.
function keyToBytes(base64url) {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

// Was this subscription made with the server's current key?
function sameKey(sub) {
  const key = sub.options?.applicationServerKey;
  if (!key) return true; // the browser doesn't say; assume it's fine
  const bytes = new Uint8Array(key);
  const wanted = keyToBytes(state.push.publicKey);
  return bytes.length === wanted.length && bytes.every((b, i) => b === wanted[i]);
}

async function enableNotifications() {
  // On iPhone this must run straight from a tap, which it does (the button).
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    render();
    return toast('Notifications were not allowed');
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(state.push.publicKey) });
  const result = await api('POST', '/api/push/subscribe', sub.toJSON());
  state.push.devices = result.devices;
  ui.pushSubscribed = true;
  render();
  toast('Notifications are on');
}

// On start: find out whether this device is already subscribed, and remind the
// server about it (in case the server's data was reset).
async function checkPushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  ui.pushSubscribed = Boolean(sub) && Notification.permission === 'granted' && sameKey(sub);
  if (ui.pushSubscribed) {
    const result = await api('POST', '/api/push/subscribe', sub.toJSON()).catch(() => null);
    if (result) state.push.devices = result.devices;
  }
  render();
}

// =====================================================================
// Buttons
// =====================================================================

const findTask = (id) => state.tasks.find((t) => t.id === id);

const actions = {
  go: (el) => { location.hash = el.dataset.to; },
  'close-sheet': () => sheet.close(),

  'pick-day': (el) => { ui.day = Number(el.dataset.day); render(); },
  'add-lesson': () => lessonSheet(),
  'edit-lesson': (el) => lessonSheet(state.lessons.find((l) => l.id === el.dataset.id)),

  'work-filter': (el) => { ui.workFilter = el.dataset.filter; render(); },
  'add-task': (el) => taskSheet(null, el.dataset.section || ''),
  'edit-task': (el) => taskSheet(findTask(el.dataset.id)),
  'toggle-task': async (el) => {
    const task = findTask(el.dataset.id);
    const status = task.status === 'done' ? 'todo' : 'done';
    task.status = status; // update the screen straight away...
    render();
    try {
      await api('PUT', `/api/tasks/${task.id}`, { status }); // ...then tell the server
    } catch (err) {
      await refresh(); // it didn't save: show what the server really has
      throw err;
    }
    if (status === 'done') toast('Nice, done ✓');
  },
  'add-section': () => sectionSheet(),
  'remove-section': async (el) => {
    await api('DELETE', `/api/sections/${encodeURIComponent(el.dataset.name)}`);
    await refresh();
  },

  'add-holiday': () => holidaySheet(),
  'remove-holiday': async (el) => {
    const h = state.holidays.find((x) => x.id === el.dataset.id);
    if (!confirm(`Remove ${h.name} (${rangeText(h)})?`)) return;
    await api('DELETE', `/api/holidays/${h.id}`);
    await refresh();
    toast('Removed');
  },
  'pick-color': (el) => colorSheet(el.dataset.subject),

  'enable-push': enableNotifications,
  'test-push': async () => {
    const { delivered } = await api('POST', '/api/push/test');
    toast(delivered ? 'Sent. Check your notifications.' : 'No device received it. Try turning notifications on again.');
  },

  'google-sync': async (el) => {
    el.disabled = true;
    el.textContent = 'Syncing…';
    ui.googleError = null;
    await api('POST', '/api/google/sync');
    await refresh();
    toast(state.google.lastError ? 'Sync had a problem' : 'Synced');
  },
  'copy-script': async () => {
    const script = await (await fetch('/api/apps-script')).text();
    try {
      await navigator.clipboard.writeText(script);
      ui.scriptFallback = null;
      toast('Script copied. Paste it at script.google.com');
    } catch {
      ui.scriptFallback = script; // the browser wouldn't let us copy: show it instead
      render();
    }
  },
  'show-steps': () => { ui.showSteps = !ui.showSteps; render(); },
  'new-import-key': async () => {
    if (!confirm('Make a new key? The script in your Google account stops working until you copy and paste it again.')) return;
    await api('POST', '/api/import/new-key');
    ui.scriptFallback = null;
    toast('New key made. Copy the script again.');
  },
  'google-disconnect': async () => {
    if (!confirm('Disconnect Google? Classroom work already in your list stays.')) return;
    await api('POST', '/api/google/disconnect');
    await refresh();
  },
  logout: async () => {
    await fetch('/logout', { method: 'POST' });
    location.href = '/login.html';
  },
};

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  e.preventDefault();
  try {
    await actions[el.dataset.action](el);
  } catch (err) {
    toast(err.message);
  }
});

// Tapping the dark area behind a pop-up closes it.
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

// Settings: save as soon as you change something.
view.addEventListener('change', async (e) => {
  const el = e.target;
  let change;
  if (el.dataset.deadlineHours) {
    const hours = [...view.querySelectorAll('[data-deadline-hours]')].filter((c) => c.checked).map((c) => Number(c.dataset.deadlineHours));
    change = { deadlineHoursBefore: hours };
  } else if (el.dataset.setting === 'lessonAlertsOn') {
    change = { lessonAlertsPaused: !el.checked };
  } else if (el.dataset.setting) {
    const value = el.type === 'checkbox' ? el.checked : el.dataset.setting === 'lessonReminderMinutes' ? Number(el.value) : el.value;
    change = { [el.dataset.setting]: value };
  } else {
    return;
  }
  try {
    state.settings = await api('PUT', '/api/settings', change);
    toast('Saved');
  } catch (err) {
    toast(err.message);
    render(); // put the control back how it was
  }
});

// =====================================================================
// Drawing the screen and moving between tabs
// =====================================================================

const views = { today: viewToday, timetable: viewTimetable, terms: viewTerms, work: viewWork, emails: viewEmails, settings: viewSettings };

function currentTab() {
  const name = location.hash.slice(1).split('?')[0];
  return TABS.includes(name) ? name : 'today';
}

// The number on the Home Screen icon. Same rules as badgeCount() in
// server/reminders.js, which sets it when a notification arrives.
function updateAppBadge() {
  if (!('setAppBadge' in navigator)) return;
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);
  const work = state.tasks.filter((t) => t.status !== 'done' && t.due && new Date(t.due) <= endOfToday).length;
  const emails = state.inbox.length;
  const n = { work, emails, both: work + emails, off: 0 }[state.settings.badge] ?? 0;
  (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

function render() {
  if (!state) return;
  const tab = currentTab();
  view.innerHTML = views[tab]();
  updateAppBadge();
  const count = document.getElementById('email-count');
  count.hidden = !state.inbox.length;
  count.textContent = state.inbox.length > 9 ? '9+' : state.inbox.length;
  document.querySelectorAll('.tabs a').forEach((a) => {
    a.classList.toggle('active', a.dataset.tab === tab);
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

// After Google sign-in fails, the server sends us to #settings?googleError=...
function readHashMessages() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  if (params.has('googleError')) {
    ui.googleError = params.get('googleError');
    history.replaceState(null, '', '#settings');
  }
}

window.addEventListener('hashchange', () => {
  readHashMessages();
  render();
  window.scrollTo(0, 0);
});

// Keep "Now / Next" up to date while the app is open.
setInterval(() => {
  if (currentTab() === 'today' && !sheet.open) render();
}, 30_000);

// Coming back to the app: fetch anything new (e.g. Classroom work synced meanwhile).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !sheet.open) refresh().catch(() => {});
});

// Tapping a notification while the app is open: go to the right tab.
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'navigate') location.hash = new URL(e.data.url, location.origin).hash;
});

async function start() {
  readHashMessages();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error);
  try {
    await refresh();
  } catch (err) {
    view.innerHTML = `<p class="empty">Couldn't reach the server. ${esc(err.message)}</p>`;
    return;
  }
  checkPushSubscription().catch(console.error);
}

start();
