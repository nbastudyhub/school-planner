// Tests for server/reminders.js. Run them with:  npm test
//
// Each test sets up some lessons or tasks, pretends it is a certain time, and
// checks that exactly the right alerts come out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lessonAlerts, deadlineAlerts, isoDay, holidayOn, badgeCount } from '../server/reminders.js';

const settings = {
  lessonReminderMinutes: 5,
  lessonAlertsPaused: false,
  deadlineHoursBefore: [72, 24],
  deadlineMorningOf: true,
  morningTime: '07:30',
};

// Wednesday 9 December 2026, local time.
const wed = (h, m = 0) => new Date(2026, 11, 9, h, m);
const maths = { id: 'm1', subject: 'Maths', day: 3, start: '09:00', end: '10:00', room: 'B12', teacher: 'Ms Patel' };

test('Wednesday is day 3', () => {
  assert.equal(isoDay(wed(12)), 3);
});

test('lesson alert fires 5 minutes before', () => {
  const alerts = lessonAlerts([maths], settings, wed(8, 55), {});
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].title, 'Maths starts in 5 min');
  assert.equal(alerts[0].body, '09:00–10:00 in B12 · Ms Patel');
});

test('no lesson alert too early, after the start, or on another day', () => {
  assert.equal(lessonAlerts([maths], settings, wed(8, 54), {}).length, 0);
  assert.equal(lessonAlerts([maths], settings, wed(9, 0), {}).length, 0);
  assert.equal(lessonAlerts([{ ...maths, day: 4 }], settings, wed(8, 56), {}).length, 0);
});

test('lesson alert is only sent once', () => {
  const [alert] = lessonAlerts([maths], settings, wed(8, 55), {});
  const sent = { [alert.key]: 'yes' };
  assert.equal(lessonAlerts([maths], settings, wed(8, 57), sent).length, 0);
});

test('lesson alerts can be paused', () => {
  assert.equal(lessonAlerts([maths], { ...settings, lessonAlertsPaused: true }, wed(8, 55), {}).length, 0);
});

test('"when it starts" setting (0 minutes) alerts at the start of the lesson', () => {
  const s = { ...settings, lessonReminderMinutes: 0 };
  assert.equal(lessonAlerts([maths], s, wed(8, 59), {}).length, 0);
  assert.equal(lessonAlerts([maths], s, wed(9, 0), {})[0].title, 'Maths starts now');
  assert.equal(lessonAlerts([maths], s, wed(9, 2), {}).length, 0);
});

// A task due Friday 11 December at 17:00, created a week before.
const essay = {
  id: 't1', title: 'History essay', section: 'History', status: 'todo',
  due: new Date(2026, 11, 11, 17, 0).toISOString(),
  createdAt: new Date(2026, 11, 1).toISOString(),
};

test('deadline reminders at 3 days, 1 day and the morning of', () => {
  const threeDays = deadlineAlerts([essay], settings, new Date(2026, 11, 8, 17, 0), {});
  assert.deepEqual(threeDays.map((a) => a.title), ['Due in 3 days: History essay']);

  const oneDay = deadlineAlerts([essay], settings, new Date(2026, 11, 10, 17, 1), {});
  assert.deepEqual(oneDay.map((a) => a.title), ['Due tomorrow: History essay']);

  const morning = deadlineAlerts([essay], settings, new Date(2026, 11, 11, 7, 30), {});
  assert.deepEqual(morning.map((a) => a.title), ['Due today at 17:00: History essay']);
});

test('no reminders for finished work or work that is past due', () => {
  assert.equal(deadlineAlerts([{ ...essay, status: 'done' }], settings, new Date(2026, 11, 11, 7, 30), {}).length, 0);
  assert.equal(deadlineAlerts([essay], settings, new Date(2026, 11, 11, 17, 30), {}).length, 0);
});

test('no "due in 3 days" for a task added the day before it is due', () => {
  const late = { ...essay, createdAt: new Date(2026, 11, 10, 12, 0).toISOString() };
  // Thursday 17:01: the 1-day reminder is due, and the 3-day one never made sense.
  const alerts = deadlineAlerts([late], settings, new Date(2026, 11, 10, 17, 1), {});
  assert.deepEqual(alerts.map((a) => a.title), ['Due tomorrow: History essay']);
});

test('a reminder missed while the server was off is skipped after 6 hours', () => {
  // The 3-day reminder was due Tuesday 17:00; at Wednesday 08:00 it's too late.
  assert.equal(deadlineAlerts([essay], settings, new Date(2026, 11, 9, 8, 0), {}).length, 0);
  // But at Tuesday 20:00 (3 hours late) it is still sent.
  assert.equal(deadlineAlerts([essay], settings, new Date(2026, 11, 8, 20, 0), {}).length, 1);
});

test('no morning reminder when the work is due before the morning reminder time', () => {
  const early = { ...essay, due: new Date(2026, 11, 11, 7, 0).toISOString() };
  const alerts = deadlineAlerts([early], settings, new Date(2026, 11, 11, 6, 59), {});
  assert.equal(alerts.filter((a) => a.key.endsWith(':morning')).length, 0);
});

const christmas = [{ id: 'h1', name: 'Christmas holidays', start: '2026-12-19', end: '2027-01-04' }];
const inset = [{ id: 'h2', name: 'Training day', start: '2026-12-09', end: '2026-12-09' }];

test('holidays: both end days count, the days either side do not', () => {
  assert.equal(holidayOn(new Date(2026, 11, 18, 23, 59), christmas), null);
  assert.equal(holidayOn(new Date(2026, 11, 19, 0, 1), christmas).name, 'Christmas holidays');
  assert.equal(holidayOn(new Date(2027, 0, 4, 12), christmas).name, 'Christmas holidays');
  assert.equal(holidayOn(new Date(2027, 0, 5, 8), christmas), null);
});

test('no lesson alerts on a day off, but deadline reminders still come', () => {
  assert.equal(lessonAlerts([maths], settings, wed(8, 55), {}, inset).length, 0);
  assert.equal(lessonAlerts([maths], settings, wed(8, 55), {}, christmas).length, 1, 'other dates unaffected');
  const morning = deadlineAlerts([essay], settings, new Date(2026, 11, 11, 7, 30), {});
  assert.equal(morning.length, 1);
});

test('app icon number: work due today or overdue, unread emails, both, or off', () => {
  const now = new Date(2026, 11, 9, 12, 0);
  const tasks = [
    { status: 'todo', due: new Date(2026, 11, 9, 17, 0).toISOString() },  // due later today: counts
    { status: 'doing', due: new Date(2026, 11, 7, 9, 0).toISOString() },  // overdue: counts
    { status: 'done', due: new Date(2026, 11, 9, 9, 0).toISOString() },   // finished: doesn't
    { status: 'todo', due: new Date(2026, 11, 10, 9, 0).toISOString() },  // tomorrow: doesn't
    { status: 'todo', due: null },                                         // no date: doesn't
  ];
  const inbox = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(badgeCount(tasks, inbox, 'work', now), 2);
  assert.equal(badgeCount(tasks, inbox, 'emails', now), 3);
  assert.equal(badgeCount(tasks, inbox, 'both', now), 5);
  assert.equal(badgeCount(tasks, inbox, 'off', now), 0);
});
