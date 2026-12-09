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
import { applyClassroom, applyEmails } from './importer.js';

export { senderName } from './importer.js';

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
    lastGmailCheck: db.sync.lastGmailCheck || null,
    lastClassroomSync: db.sync.lastClassroomSync || null,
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

// Returns the emails that arrived since the last check (see applyEmails in
// importer.js for how "new" is decided).
export async function checkGmail() {
  // The newest 25 unread emails in your inbox. (The metadata permission doesn't
  // allow Gmail search, so we filter by Gmail's INBOX and UNREAD labels instead.)
  const list = await gapi('https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=INBOX&labelIds=UNREAD&maxResults=25');
  const ids = (list.messages || []).map((m) => m.id);

  return applyEmails(ids, async (id) => {
    const msg = await gapi(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`,
    );
    const header = (name) => msg.payload?.headers?.find((h) => h.name === name)?.value || '';
    return {
      id,
      from: header('From'),
      subject: header('Subject') || '(no subject)',
      snippet: decodeEntities(msg.snippet || ''),
      date: new Date(Number(msg.internalDate)).toISOString(),
      link: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(db.google.email)}#inbox/${id}`,
    };
  });
}

function decodeEntities(s) {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// ---------- Google Classroom ----------

// Fetches your Classroom assignments and hands them to applyClassroom in
// importer.js. Returns the assignments that are new since the last sync.
export async function syncClassroom() {
  const courses = await getAllPages(
    'https://classroom.googleapis.com/v1/courses?studentId=me&courseStates=ACTIVE', 'courses');

  for (const course of courses) {
    const base = `https://classroom.googleapis.com/v1/courses/${course.id}`;
    course.work = await getAllPages(`${base}/courseWork?courseWorkStates=PUBLISHED`, 'courseWork');
    // "-" means "every assignment in this class": one request instead of one per assignment.
    course.submissions = await getAllPages(`${base}/courseWork/-/studentSubmissions?userId=me`, 'studentSubmissions');
  }
  return applyClassroom(courses);
}
