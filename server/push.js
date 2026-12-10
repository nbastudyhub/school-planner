// Sends push notifications to your devices (your iPhone, and any others).
//
// Web Push uses a pair of "VAPID" keys to prove that notifications really come
// from your server. They are created automatically on first run and kept in the
// database. If you ever change them, every device has to turn notifications on
// again, so leave them alone.

import * as webpush from 'web-push';
import { db, save } from './db.js';
import { badgeCount } from './reminders.js';

export function initPush() {
  if (!db.secrets.vapid) {
    db.secrets.vapid = webpush.generateVAPIDKeys();
    save();
  }
  // Apple needs a real contact: an email address ("mailto:...") or your site's https URL.
  const baseUrl = process.env.BASE_URL || '';
  const subject = process.env.VAPID_SUBJECT
    || (baseUrl.startsWith('https://') ? baseUrl : 'mailto:planner@example.com');
  webpush.setVapidDetails(subject, db.secrets.vapid.publicKey, db.secrets.vapid.privateKey);
}

export function publicKey() {
  return db.secrets.vapid.publicKey;
}

export function addSubscription(sub) {
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) throw new Error('Invalid subscription');
  db.subscriptions = db.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
  db.subscriptions.push({ endpoint: sub.endpoint, keys: sub.keys, addedAt: new Date().toISOString() });
  save();
}

// Send one notification to every device. Returns how many devices got it.
// `notification` is { title, body, url, tag }.
export async function notifyAll(notification) {
  // Every notification also carries the latest number for the app icon, because
  // iPhones only let a web app change its badge when a notification arrives.
  const badge = badgeCount(db.tasks, db.inbox, db.settings.badge, new Date());
  const payload = JSON.stringify({ ...notification, badge });
  const total = db.subscriptions.length;
  let delivered = 0;
  const gone = [];

  await Promise.all(db.subscriptions.map(async (sub) => {
    try {
      // urgency 'high' tells Apple to deliver straight away. With the default
      // ('normal') a locked iPhone may hold notifications back to save battery.
      await webpush.sendNotification(sub, payload, { TTL: 60 * 60, urgency: 'high' });
      delivered++;
    } catch (err) {
      // 404/410 = that device turned notifications off or the app was deleted.
      if (err.statusCode === 404 || err.statusCode === 410) gone.push(sub.endpoint);
      else console.error('Push failed:', err.statusCode || '', err.body || err.message);
    }
  }));

  if (gone.length) {
    db.subscriptions = db.subscriptions.filter((s) => !gone.includes(s.endpoint));
    save();
  }
  console.log(`[push] "${notification.title}" → ${delivered}/${total} device(s)`);
  // Keep the last 20 for Settings → Recent notifications, to check for delays.
  db.pushLog = [{ title: notification.title, sentAt: new Date().toISOString(), delivered, total }, ...(db.pushLog || [])].slice(0, 20);
  save();
  return delivered;
}
