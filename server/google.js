// Everything that talks to Google: signing in, Google Classroom and Gmail.
//
// How the sign-in works (OAuth):
//   1. You tap "Connect Google". We send you to Google's own sign-in page.
//   2. You agree to let this app read your Classroom work and your email.
//   3. Google sends you back to /auth/google/callback with a one-time code.
//   4. We swap that code for a "refresh token" and keep it in the database.
//      From then on the server can fetch fresh access without you signing in again.
//
// The app only ever *reads*: it can't send email or change anything in Classroom.
// For Gmail it uses the narrow "metadata" permission: it sees who each email is
// from and its subject, but can't open the email itself.

import { db, save } from './db.js';

const SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
];

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const redirectUri = () => `${process.env.BASE_URL || 'http://localhost:3000'}/auth/google/callback`;

export function isConfigured() {
  return Boolean(CLIENT_ID && CLIENT_SECRET);
}

// What the app shows on the Settings screen.
export function status() {
  const g = db.google;
  return {
    configured: isConfigured(),
    connected: Boolean(g?.refreshToken),
    email: g?.email || null,
    needsReconnect: Boolean(g?.needsReconnect),
    lastError: g?.lastError || null,
    lastGmailCheck: g?.lastGmailCheck || null,
    lastClassroomSync: g?.lastClassroomSync || null,
  };
}

// ---------- Signing in ----------

export function authUrl(state) {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline', // ask for a refresh token
    prompt: 'consent',      // always return a refresh token, even on reconnect
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export async function handleCallback(code) {
  const tokens = await tokenRequest({
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri(),
  });
  if (!tokens.refresh_token) throw new Error('Google did not return a refresh token. Try connecting again.');

  // The id_token carries your email address. We received it straight from
  // Google over HTTPS, so reading it without checking the signature is fine.
  const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString());

  db.google = {
    refreshToken: tokens.refresh_token,
    email: claims.email,
    connectedAt: new Date().toISOString(),
  };
  accessCache = { token: tokens.access_token, expires: Date.now() + (tokens.expires_in - 60) * 1000 };
  save();
}

export function disconnect() {
  db.google = null;
  accessCache = null;
  save();
}

async function tokenRequest(fields) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...fields }),
  });
  const body = await res.json();
  if (!res.ok) {
    const err = new Error(`Google sign-in error: ${body.error_description || body.error}`);
    err.code = body.error;
    throw err;
  }
  return body;
}

// Access tokens last about an hour. We keep one in memory and refresh it when needed.
let accessCache = null;

async function accessToken() {
  if (accessCache && Date.now() < accessCache.expires) return accessCache.token;
  try {
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: db.google.refreshToken });
    accessCache = { token: t.access_token, expires: Date.now() + (t.expires_in - 60) * 1000 };
    return accessCache.token;
  } catch (err) {
    // invalid_grant = the sign-in expired or was removed. You need to tap "Connect Google" again.
    if (err.code === 'invalid_grant') db.google.needsReconnect = true;
    throw err;
  }
}

// GET a Google API URL and return the JSON.
async function gapi(url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body.error?.message || res.statusText} (${new URL(url).pathname})`);
  return body;
}

// Google splits long lists into pages; this fetches every page.
async function getAllPages(url, listField) {
  const items = [];
  let pageToken = '';
  do {
    const sep = url.includes('?') ? '&' : '?';
    const page = await gapi(`${url}${sep}pageSize=100${pageToken ? `&pageToken=${pageToken}` : ''}`);
    items.push(...(page[listField] || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}

// ---------- Gmail ----------

// Returns the emails that arrived since the last check (and keeps a list of
// recent ones for the Today screen). On the very first check it only takes note
// of what's already in your inbox, so you don't get a burst of old emails.
export async function checkGmail() {
  const g = db.google;
  // The newest 25 unread emails in your inbox. (The metadata permission doesn't
  // allow Gmail search, so we filter by Gmail's INBOX and UNREAD labels instead.)
  const list = await gapi('https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=INBOX&labelIds=UNREAD&maxResults=25');
  const ids = (list.messages || []).map((m) => m.id);

  const firstRun = !g.seenEmailIds;
  const seen = new Set(g.seenEmailIds || []);
  const fresh = firstRun ? [] : ids.filter((id) => !seen.has(id));

  const newEmails = [];
  for (const id of fresh.reverse()) { // oldest first
    const msg = await gapi(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`,
    );
    const header = (name) => msg.payload?.headers?.find((h) => h.name === name)?.value || '';
    newEmails.push({
      id,
      from: header('From'),
      subject: header('Subject') || '(no subject)',
      snippet: decodeEntities(msg.snippet || ''),
      date: new Date(Number(msg.internalDate)).toISOString(),
      link: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(g.email)}#inbox/${id}`,
    });
  }

  // Remember what we've seen (the most recent 500 is plenty).
  g.seenEmailIds = [...ids, ...[...seen].filter((id) => !ids.includes(id))].slice(0, 500);
  g.lastGmailCheck = new Date().toISOString();
  db.emails = [...newEmails.reverse(), ...db.emails].slice(0, 30);
  save();
  return newEmails;
}

function decodeEntities(s) {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// "Ms Smith <smith@school.org>" -> "Ms Smith"
export function senderName(from) {
  const m = from.match(/^"?([^"<]+?)"?\s*</);
  return m ? m[1] : from;
}

// ---------- Google Classroom ----------

// Copies your Classroom assignments into your work list, one section per class.
// Returns the assignments that are new since the last sync.
export async function syncClassroom() {
  const g = db.google;
  const firstRun = !g.classroomSyncedOnce;
  const now = Date.now();
  const added = [];

  const courses = await getAllPages(
    'https://classroom.googleapis.com/v1/courses?studentId=me&courseStates=ACTIVE', 'courses');

  for (const course of courses) {
    const base = `https://classroom.googleapis.com/v1/courses/${course.id}`;
    const work = await getAllPages(`${base}/courseWork?courseWorkStates=PUBLISHED`, 'courseWork');
    // "-" means "every assignment in this class": one request instead of one per assignment.
    const submissions = await getAllPages(`${base}/courseWork/-/studentSubmissions?userId=me`, 'studentSubmissions');
    const stateByWork = Object.fromEntries(submissions.map((s) => [s.courseWorkId, s.state]));

    for (const cw of work) {
      const due = classroomDue(cw);
      const id = `gc_${cw.id}`;
      const existing = db.tasks.find((t) => t.id === id);

      // Skip old assignments we've never seen (anything due over a week ago,
      // or with no due date and created over 60 days ago).
      const created = new Date(cw.creationTime).getTime();
      const tooOld = due ? new Date(due).getTime() < now - 7 * 864e5 : created < now - 60 * 864e5;
      if (!existing && tooOld) continue;

      const handedIn = ['TURNED_IN', 'RETURNED'].includes(stateByWork[cw.id]);
      const fields = {
        title: cw.title,
        section: course.name,
        due,
        notes: cw.description || '',
        link: cw.alternateLink,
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

  g.classroomSyncedOnce = true;
  g.lastClassroomSync = new Date().toISOString();
  save();
  return added;
}

// Classroom gives due dates in UTC as {year, month, day} + {hours, minutes}.
function classroomDue(cw) {
  if (!cw.dueDate) return null;
  const { year, month, day } = cw.dueDate;
  // Google leaves out zero values, so 15:00 arrives as { hours: 15 }. If there
  // is no due time at all, treat it as the end of that day.
  const { hours = 0, minutes = 0 } = cw.dueTime || { hours: 23, minutes: 59 };
  return new Date(Date.UTC(year, month - 1, day, hours, minutes)).toISOString();
}
