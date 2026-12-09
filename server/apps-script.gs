/**
 * School Planner sync: runs inside your school Google account (Google Apps Script).
 *
 * Every 10 minutes it:
 *   1. reads your Google Classroom classes, assignments and whether you've handed them in
 *   2. reads the sender, subject and date of your unread inbox emails (not the email text)
 *   3. sends that to YOUR Planner, and nowhere else.
 *
 * Setup (one time):
 *   - In the editor's left bar, next to "Services", click + and add "Google Classroom API".
 *   - Choose "setup" in the function menu at the top, then click Run and allow access.
 *
 * To stop it: choose "stop" in the function menu and click Run.
 */

// Filled in by your Planner when you copy this script. Keep the key secret:
// anyone who has it can add work to your Planner.
const PLANNER_URL = '{{PLANNER_URL}}';
const IMPORT_KEY = '{{IMPORT_KEY}}';

/** Run once: starts the 10-minute timer and does a first sync straight away. */
function setup() {
  stop();
  ScriptApp.newTrigger('syncToPlanner').timeBased().everyMinutes(10).create();
  syncToPlanner();
}

/** Run to switch the automatic sync off. */
function stop() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncToPlanner'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

/** Collects your Classroom work and new emails and sends them to the Planner. */
function syncToPlanner() {
  var courses = allPages_(function (token) {
    return Classroom.Courses.list(withToken_({ studentId: 'me', courseStates: ['ACTIVE'] }, token));
  }, 'courses').map(function (course) {
    return {
      id: course.id,
      name: course.name,
      work: allPages_(function (token) {
        return Classroom.Courses.CourseWork.list(course.id, withToken_({}, token));
      }, 'courseWork').map(function (cw) {
        return {
          id: cw.id, title: cw.title, description: cw.description, alternateLink: cw.alternateLink,
          dueDate: cw.dueDate, dueTime: cw.dueTime, creationTime: cw.creationTime,
        };
      }),
      // "-" means every assignment in the class: one request instead of one each.
      submissions: allPages_(function (token) {
        return Classroom.Courses.CourseWork.StudentSubmissions.list(course.id, '-', withToken_({ userId: 'me' }, token));
      }, 'studentSubmissions').map(function (s) {
        return { courseWorkId: s.courseWorkId, state: s.state };
      }),
    };
  });

  var emails = [];
  GmailApp.search('in:inbox is:unread', 0, 25).forEach(function (thread) {
    thread.getMessages().forEach(function (m) {
      if (!m.isUnread() || !m.isInInbox()) return;
      emails.push({
        id: m.getId(),
        from: m.getFrom(),
        subject: m.getSubject(),
        date: m.getDate().toISOString(),
        link: 'https://mail.google.com/mail/u/0/#inbox/' + m.getId(),
      });
    });
  });

  var response = UrlFetchApp.fetch(PLANNER_URL + '/api/import', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + IMPORT_KEY },
    payload: JSON.stringify({ courses: courses, emails: emails }),
    muteHttpExceptions: true,
  });
  Logger.log('Planner replied (' + response.getResponseCode() + '): ' + response.getContentText());
  if (response.getResponseCode() !== 200) {
    throw new Error('The Planner did not accept the sync. Check PLANNER_URL and IMPORT_KEY.');
  }
}

// Google splits long lists into pages; this fetches every page.
function allPages_(fetchPage, field) {
  var items = [];
  var token;
  do {
    var page = fetchPage(token);
    items = items.concat(page[field] || []);
    token = page.nextPageToken;
  } while (token);
  return items;
}

function withToken_(params, token) {
  if (token) params.pageToken = token;
  return params;
}
