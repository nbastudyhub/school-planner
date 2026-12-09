// Tests for server/google.js, run against a *pretend* Google, so they need no
// account or internet. `fetch` is swapped for a function that answers the way
// Google's servers do. Run with:  npm test

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Point the app at a throwaway data folder and fake Google keys *before* loading it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
const { db } = await import('../server/db.js');
const google = await import('../server/google.js');

after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

// ---------- The pretend Google ----------

const soon = new Date(Date.now() + 3 * 864e5); // 3 days from now
const fake = {
  revoked: false, // set to true to act as if the sign-in was removed
  work: [
    { id: 'w1', title: 'Algebra homework', creationTime: new Date().toISOString(), alternateLink: 'https://classroom.google.com/w1',
      dueDate: { year: soon.getUTCFullYear(), month: soon.getUTCMonth() + 1, day: soon.getUTCDate() }, dueTime: { hours: 15 } },
    { id: 'w2', title: 'Reading log', creationTime: new Date().toISOString(), alternateLink: 'https://classroom.google.com/w2',
      dueDate: { year: soon.getUTCFullYear(), month: soon.getUTCMonth() + 1, day: soon.getUTCDate() } },
    { id: 'old', title: 'Last term project', creationTime: '2026-01-01T00:00:00Z', alternateLink: 'x',
      dueDate: { year: 2026, month: 1, day: 10 }, dueTime: { hours: 9 } },
  ],
  submissions: [{ courseWorkId: 'w1', state: 'CREATED' }],
  inbox: ['m1', 'm2'],
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const idToken = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

globalThis.fetch = async (url, options = {}) => {
  url = String(url);
  if (url === 'https://oauth2.googleapis.com/token') {
    const form = new URLSearchParams(options.body);
    if (form.get('grant_type') === 'authorization_code') {
      // expires_in: 0 means every later request has to refresh, which exercises that code too.
      return json({ access_token: 'a1', refresh_token: 'r1', expires_in: 0, id_token: idToken({ email: 'student@school.org' }) });
    }
    if (fake.revoked) return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
    return json({ access_token: 'a2', expires_in: 0 });
  }
  assert.match(options.headers?.Authorization || '', /^Bearer a[12]$/, 'Google calls must send the access token');
  if (url.includes('/v1/courses?')) return json({ courses: [{ id: 'c1', name: 'Maths 10X' }] });
  if (url.includes('/courseWork/-/studentSubmissions')) return json({ studentSubmissions: fake.submissions });
  if (url.includes('/courseWork?')) return json({ courseWork: fake.work });
  if (url.includes('/messages?')) {
    assert.ok(!url.includes('q='), 'the Gmail metadata permission does not allow search queries');
    return json({ messages: fake.inbox.map((id) => ({ id })) });
  }
  const msg = url.match(/\/messages\/(\w+)\?/);
  if (msg) {
    return json({
      id: msg[1], snippet: 'Don&#39;t forget your PE kit', internalDate: String(Date.now()),
      payload: { headers: [{ name: 'From', value: '"Ms Patel" <patel@school.org>' }, { name: 'Subject', value: 'Tomorrow' }] },
    });
  }
  throw new Error(`The test didn't expect a request to ${url}`);
};

// ---------- Tests (they run in order and build on each other) ----------

test('connecting stores the refresh token and your email', async () => {
  await google.handleCallback('one-time-code');
  assert.equal(db.google.refreshToken, 'r1');
  assert.equal(db.google.email, 'student@school.org');
  assert.equal(google.status().connected, true);
});

test('first Classroom sync copies work in without a flood of alerts', async () => {
  const added = await google.syncClassroom();
  assert.equal(added.length, 0, 'no alerts for work that was already there');

  const algebra = db.tasks.find((t) => t.id === 'gc_w1');
  assert.equal(algebra.section, 'Maths 10X');
  assert.equal(algebra.status, 'todo');
  assert.equal(new Date(algebra.due).getUTCHours(), 15, 'due time {hours: 15} means 15:00');
  assert.equal(new Date(algebra.due).getUTCMinutes(), 0);

  const reading = db.tasks.find((t) => t.id === 'gc_w2');
  assert.equal(new Date(reading.due).getUTCHours(), 23, 'no due time means end of the day');

  assert.equal(db.tasks.find((t) => t.id === 'gc_old'), undefined, 'old work from last term is skipped');
});

test('later syncs report new work, and handed-in work is ticked off', async () => {
  fake.work.push({ id: 'w3', title: 'Graphs worksheet', creationTime: new Date().toISOString(), alternateLink: 'y' });
  fake.submissions = [{ courseWorkId: 'w1', state: 'TURNED_IN' }];

  const added = await google.syncClassroom();
  assert.deepEqual(added.map((t) => t.title), ['Graphs worksheet']);
  assert.equal(db.tasks.find((t) => t.id === 'gc_w1').status, 'done');
});

test('Gmail: first check stays quiet, then new emails are reported', async () => {
  assert.deepEqual(await google.checkGmail(), [], 'emails already in the inbox are not alerted');

  fake.inbox = ['m3', 'm1', 'm2'];
  const emails = await google.checkGmail();
  assert.equal(emails.length, 1);
  assert.equal(emails[0].id, 'm3');
  assert.equal(emails[0].subject, 'Tomorrow');
  assert.equal(emails[0].snippet, "Don't forget your PE kit");
  assert.equal(google.senderName(emails[0].from), 'Ms Patel');
  assert.equal(db.emails[0].id, 'm3', 'kept for the Today screen');

  assert.deepEqual(await google.checkGmail(), [], 'the same email is never reported twice');
});

test('an expired Google sign-in is noticed so the app can ask you to reconnect', async () => {
  fake.revoked = true;
  await assert.rejects(google.checkGmail(), /expired or revoked/);
  assert.equal(google.status().needsReconnect, true);
});
