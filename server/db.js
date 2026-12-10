// A tiny "database" that is just one JSON file (data/db.json).
//
// For a single-person app this is all we need, and you can open the file and
// read everything the app knows. Every change goes through save(), which writes
// to a temporary file first and then renames it, so a crash halfway through a
// write can never leave you with a half-written (corrupt) file.

import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
const FILE = path.join(DATA_DIR, 'db.json');

export const DEFAULT_SETTINGS = {
  lessonReminderMinutes: 5,     // alert this many minutes before a lesson starts
  lessonAlertsPaused: false,    // e.g. switch on during the holidays
  deadlineHoursBefore: [72, 24], // "due in 3 days", "due in 1 day"
  deadlineMorningOf: true,      // also remind on the morning a task is due...
  morningTime: '07:30',         // ...at this time
  emailAlerts: true,
  emailFromFilter: '',          // only alert for senders containing this, e.g. "@myschool.org" (empty = all)
  classroomAlerts: true,        // alert when a new Classroom assignment appears
  name: '',                     // your first name, for the greeting on Today
  badge: 'work',                // number on the app icon: 'work', 'emails', 'both' or 'off'
};

function emptyDb() {
  return {
    lessons: [],        // your timetable
    tasks: [],          // your work (typed in yourself or synced from Classroom)
    sections: [],       // extra section names you created yourself
    emails: [],         // the most recent emails we alerted you about
    pushLog: [],        // the last 20 notifications sent, with the time (Settings → Recent notifications)
    inbox: [],          // your unread inbox emails at the last sync (sender, subject, date)
    subscriptions: [],  // one per device that has notifications turned on
    sent: {},           // which alerts have already gone out, so nothing is sent twice
    settings: { ...DEFAULT_SETTINGS },
    google: null,       // Google connection (refresh token etc.) once you sign in
    sync: {},           // Classroom/Gmail progress: what's already been seen
    holidays: [],       // holidays and days off: no lesson alerts on these dates
    colors: {},         // colours you picked for subjects, e.g. { "Maths": "#3b62b5" }
    secrets: {},        // keys the server generates for itself on first run
  };
}

function load() {
  if (!fs.existsSync(FILE)) return emptyDb();
  const stored = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  // Merge with the defaults so new settings added in later versions appear automatically.
  const merged = { ...emptyDb(), ...stored };
  merged.settings = { ...DEFAULT_SETTINGS, ...stored.settings };
  return merged;
}

// The whole database, kept in memory. Change it, then call save().
export const db = load();

export function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
