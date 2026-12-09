// Tests for server/importer.js: what happens when Classroom work and emails
// arrive (from the Apps Script or the Google connection). Run with:  npm test

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
const { db } = await import('../server/db.js');
const { applyClassroom, applyEmails, classroomDue } = await import('../server/importer.js');

after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const inDays = (n) => {
  const d = new Date(Date.now() + n * 864e5);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};
const course = (work, submissions = []) => [{ id: 'c1', name: 'English 9B', work, submissions }];

test('due dates: missing minutes mean :00, missing time means end of day', () => {
  assert.equal(classroomDue({ dueDate: { year: 2026, month: 12, day: 11 }, dueTime: { hours: 15 } }), '2026-12-11T15:00:00.000Z');
  assert.equal(classroomDue({ dueDate: { year: 2026, month: 12, day: 11 } }), '2026-12-11T23:59:00.000Z');
  assert.equal(classroomDue({}), null);
});

test('first import adds work quietly; later imports report only new work', () => {
  const essay = { id: 'e1', title: 'Poetry essay', dueDate: inDays(3), creationTime: new Date().toISOString() };
  assert.deepEqual(applyClassroom(course([essay])), []);
  assert.equal(db.tasks.find((t) => t.id === 'gc_e1').section, 'English 9B');

  const quiz = { id: 'q1', title: 'Vocab quiz', creationTime: new Date().toISOString() };
  assert.deepEqual(applyClassroom(course([essay, quiz])).map((t) => t.title), ['Vocab quiz']);
  assert.deepEqual(applyClassroom(course([essay, quiz])), [], 'nothing new the third time');
});

test('handed-in work is ticked off, and junk in the data is ignored', () => {
  applyClassroom([...course([{ id: 'e1', title: 'Poetry essay', dueDate: inDays(3) }], [{ courseWorkId: 'e1', state: 'TURNED_IN' }]),
    { name: 'Broken', work: 'not a list', submissions: null }]);
  assert.equal(db.tasks.find((t) => t.id === 'gc_e1').status, 'done');
});

test('links that are not https are dropped', () => {
  applyClassroom(course([{ id: 'x1', title: 'Link test', dueDate: inDays(2), alternateLink: 'javascript:alert(1)' }]));
  assert.equal(db.tasks.find((t) => t.id === 'gc_x1').link, '');
});

test('emails: first import stays quiet, then only new ones are reported, newest first', async () => {
  const mail = (id, minsAgo) => ({ id, from: 'Mr Jones <jones@school.org>', subject: `Email ${id}`, date: new Date(Date.now() - minsAgo * 60e3).toISOString() });
  const all = { a: mail('a', 50), b: mail('b', 40), c: mail('c', 5), d: mail('d', 1) };
  const get = (id) => all[id];

  assert.deepEqual(await applyEmails(['a', 'b'], get), []);
  assert.deepEqual((await applyEmails(['c', 'd', 'a', 'b'], get)).map((e) => e.id), ['d', 'c']);
  assert.deepEqual(await applyEmails(['d', 'c', 'a'], get), []);
  assert.equal(db.emails[0].id, 'd');
});
