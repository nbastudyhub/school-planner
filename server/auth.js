// Keeps the app private. Your server will be on the internet, so without this
// anyone who found the address could read your timetable and email alerts.
//
// You set APP_PASSWORD in the .env file. After you log in once, the browser
// keeps a cookie for a year so you don't need to type it again.

import crypto from 'node:crypto';
import { db, save } from './db.js';

const COOKIE = 'planner_session';
const PASSWORD = process.env.APP_PASSWORD || '';

function sessionToken() {
  // A secret the server makes for itself on first run. The cookie value is
  // derived from it *and* the password, so changing the password logs out
  // every device.
  if (!db.secrets.session) {
    db.secrets.session = crypto.randomBytes(32).toString('hex');
    save();
  }
  return crypto.createHmac('sha256', db.secrets.session).update(`session:${PASSWORD}`).digest('hex');
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function readCookie(req, name) {
  const match = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

export function isLoggedIn(req) {
  if (!PASSWORD) return true; // no password set: open (fine on your own computer only)
  return safeEqual(readCookie(req, COOKIE) || '', sessionToken());
}

export function requireLogin(req, res, next) {
  if (isLoggedIn(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Not logged in' });
  res.redirect('/login.html');
}

export async function login(req, res) {
  if (!safeEqual(req.body?.password || '', PASSWORD)) {
    await new Promise((r) => setTimeout(r, 1000)); // slow down password guessing
    return res.status(401).json({ error: 'Wrong password' });
  }
  res.cookie(COOKIE, sessionToken(), {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: 365 * 864e5,
  });
  res.json({ ok: true });
}

export function logout(req, res) {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}

export function passwordIsSet() {
  return Boolean(PASSWORD);
}
