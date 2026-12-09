// Works out which alerts are due *right now*.
//
// Everything in this file is a "pure function": it is given the lessons, tasks,
// settings, the current time and the list of alerts already sent, and returns a
// list of alerts to send. It never sends anything or touches the database
// itself, which makes it easy to test (see test/reminders.test.js).
//
// Every alert has a unique `key`. The scheduler records sent keys, so if this
// runs every 30 seconds you still get each alert only once.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// If the server was off when an alert was due, still send it if we are at most
// this late. Any later and it is no longer useful, so it is skipped.
const DEADLINE_CATCH_UP = 6 * HOUR;

// Day number used for lessons: Monday = 1 ... Sunday = 7.
export function isoDay(date) {
  return ((date.getDay() + 6) % 7) + 1;
}

// A copy of `date` with the clock set to "HH:MM" (local time).
export function atTime(date, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(date);
  d.setHours(h, m, 0, 0);
  return d;
}

// "2026-12-09" for the local date (used in alert keys).
export function dateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Is `date` inside one of your holidays / days off? Each holiday is
// { name, start: "2026-12-19", end: "2027-01-04" } and includes both end days.
export function holidayOn(date, holidays = []) {
  const day = dateKey(date);
  return holidays.find((h) => h.start <= day && day <= h.end) || null;
}

export function lessonAlerts(lessons, settings, now, sent, holidays = []) {
  if (settings.lessonAlertsPaused || holidayOn(now, holidays)) return [];
  const minutes = Number(settings.lessonReminderMinutes) || 0;
  const alerts = [];

  for (const lesson of lessons) {
    if (lesson.day !== isoDay(now)) continue;
    const start = atTime(now, lesson.start);
    const alertAt = new Date(start - minutes * MINUTE);
    const key = `lesson:${lesson.id}:${dateKey(now)}`;

    // Send between the alert time and the moment the lesson starts. With the
    // "when it starts" setting (0 minutes) there's no "before", so allow the
    // first 2 minutes of the lesson instead.
    const sendUntil = minutes > 0 ? start : new Date(start.getTime() + 2 * MINUTE);
    if (now >= alertAt && now < sendUntil && !sent[key]) {
      const where = lesson.room ? ` in ${lesson.room}` : '';
      const minsLeft = Math.round((start - now) / MINUTE);
      alerts.push({
        key,
        title: `${lesson.subject} starts ${minsLeft <= 0 ? 'now' : `in ${minsLeft} min`}`,
        body: `${lesson.start}–${lesson.end}${where}${lesson.teacher ? ` · ${lesson.teacher}` : ''}`,
        url: '/#today',
        tag: key,
      });
    }
  }
  return alerts;
}

function describeHours(hours) {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? 'tomorrow' : `in ${days} days`;
  }
  return hours === 1 ? 'in 1 hour' : `in ${hours} hours`;
}

export function deadlineAlerts(tasks, settings, now, sent) {
  const alerts = [];

  for (const task of tasks) {
    if (task.status === 'done' || !task.due) continue;
    const due = new Date(task.due);
    if (now >= due) continue; // already past the deadline

    // Every moment this task should remind you, with its wording.
    const reminders = (settings.deadlineHoursBefore || []).map((hours) => ({
      at: new Date(due - hours * HOUR),
      id: `${hours}h`,
      when: describeHours(hours),
    }));
    if (settings.deadlineMorningOf) {
      const morning = atTime(due, settings.morningTime || '07:30');
      if (morning < due) reminders.push({ at: morning, id: 'morning', when: `today at ${timeOf(due)}` });
    }

    const createdAt = task.createdAt ? new Date(task.createdAt) : new Date(0);

    for (const r of reminders) {
      const key = `task:${task.id}:${r.id}`;
      const isDue = now >= r.at && now - r.at < DEADLINE_CATCH_UP;
      // Don't send "due in 3 days" for a task you only added yesterday.
      const madeSenseWhenCreated = r.at >= createdAt;
      if (isDue && madeSenseWhenCreated && !sent[key]) {
        alerts.push({
          key,
          title: `Due ${r.when}: ${task.title}`,
          body: task.section ? `${task.section} · ${formatDue(due)}` : formatDue(due),
          url: '/#work',
          tag: `task:${task.id}`, // a newer reminder for the same task replaces the older one
        });
      }
    }
  }
  return alerts;
}

function timeOf(date) {
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function formatDue(date) {
  return 'Due ' + date.toLocaleString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

// The number on the app's Home Screen icon. `mode` is your choice in Settings:
//   'work'   = work not done that is due today or overdue
//   'emails' = unread emails in your inbox
//   'both'   = the two added together
//   'off'    = no number
export function badgeCount(tasks, inbox, mode, now) {
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  const work = tasks.filter((t) => t.status !== 'done' && t.due && new Date(t.due) <= endOfToday).length;
  const emails = inbox.length;
  return { work, emails, both: work + emails, off: 0 }[mode] ?? 0;
}
