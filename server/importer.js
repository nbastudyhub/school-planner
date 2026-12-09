// Turns Classroom work and emails into tasks and alerts.
//
// The data can arrive two ways, and both end up here:
//   1. server/google.js fetches it itself (when "Connect Google" is allowed), or
//   2. the Apps Script in your school Google account sends it to /api/import
//      (public/apps-script.js), for schools that block "Connect Google".
//
// Progress is remembered in db.sync, so the first run never floods you with
// alerts for work and emails that were already there.

import { db, save } from './db.js';

const DAY = 864e5;

// `courses` is a list of { name, work: [...], submissions: [...] } in the shape
// Google's Classroom API uses. Returns the tasks that are new since last time.
export function applyClassroom(courses) {
  const sync = db.sync;
  const firstRun = !sync.classroomSyncedOnce;
  const now = Date.now();
  const added = [];

  for (const course of courses) {
    const submissions = Array.isArray(course.submissions) ? course.submissions : [];
    const stateByWork = Object.fromEntries(submissions.filter(Boolean).map((s) => [s.courseWorkId, s.state]));

    for (const cw of Array.isArray(course.work) ? course.work : []) {
      if (!cw?.id || !cw.title) continue;
      const due = classroomDue(cw);
      const id = `gc_${cw.id}`;
      const existing = db.tasks.find((t) => t.id === id);

      // Skip old assignments we've never seen (anything due over a week ago,
      // or with no due date and created over 60 days ago).
      const created = new Date(cw.creationTime || 0).getTime();
      const tooOld = due ? new Date(due).getTime() < now - 7 * DAY : created < now - 60 * DAY;
      if (!existing && tooOld) continue;

      const handedIn = ['TURNED_IN', 'RETURNED'].includes(stateByWork[cw.id]);
      const fields = {
        title: String(cw.title).slice(0, 200),
        section: String(course.name || 'Classroom').slice(0, 60),
        due,
        notes: String(cw.description || '').slice(0, 2000),
        link: typeof cw.alternateLink === 'string' && cw.alternateLink.startsWith('https://') ? cw.alternateLink : '',
        source: 'classroom',
      };

      if (existing) {
        Object.assign(existing, fields);
        if (handedIn) existing.status = 'done';
      } else {
        const task = { id, ...fields, status: handedIn ? 'done' : 'todo', createdAt: new Date().toISOString() };
        db.tasks.push(task);
        if (!firstRun && !handedIn) added.push(task);
      }
    }
  }

  sync.classroomSyncedOnce = true;
  sync.lastClassroomSync = new Date().toISOString();
  save();
  return added;
}

// Classroom gives due dates in UTC as {year, month, day} + {hours, minutes}.
export function classroomDue(cw) {
  if (!cw.dueDate?.year) return null;
  const { year, month, day } = cw.dueDate;
  // Google leaves out zero values, so 15:00 arrives as { hours: 15 }. If there
  // is no due time at all, treat it as the end of that day.
  const { hours = 0, minutes = 0 } = cw.dueTime || { hours: 23, minutes: 59 };
  return new Date(Date.UTC(year, month - 1, day, hours, minutes)).toISOString();
}

// `ids` are the unread emails in your inbox right now. `getEmail(id)` returns
// { id, from, subject, snippet, date, link } for one of them; it is only
// called for emails we haven't seen before. Returns the new emails.
export async function applyEmails(ids, getEmail) {
  const sync = db.sync;
  const firstRun = !sync.seenEmailIds;
  const seen = new Set(sync.seenEmailIds || []);
  const fresh = firstRun ? [] : ids.filter((id) => !seen.has(id));

  const newEmails = [];
  for (const id of fresh) {
    const email = await getEmail(id);
    if (email) newEmails.push(email);
  }
  newEmails.sort((a, b) => new Date(b.date) - new Date(a.date)); // newest first

  // Remember what we've seen (the most recent 500 is plenty).
  sync.seenEmailIds = [...ids, ...[...seen].filter((id) => !ids.includes(id))].slice(0, 500);
  sync.lastGmailCheck = new Date().toISOString();
  db.emails = [...newEmails, ...db.emails].slice(0, 30);
  save();
  return newEmails;
}

// "Ms Smith <smith@school.org>" -> "Ms Smith"
export function senderName(from) {
  const m = String(from).match(/^"?([^"<]+?)"?\s*</);
  return m ? m[1] : String(from);
}
