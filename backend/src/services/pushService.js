import { generateVAPIDKeys, sendNotification } from 'web-push';
import PushKeys from '../models/PushKeys.js';
import PushSubscription from '../models/PushSubscription.js';

const SEND_BATCH = 50;

// The server POSTs to the endpoint a browser gives us, so only real browser push services are accepted.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /\.push\.services\.mozilla\.com$/,
  /\.push\.apple\.com$/,
  /\.notify\.windows\.com$/,
];

export const isValidSubscription = (sub) => {
  try {
    const url = new URL(sub.endpoint);
    return (
      url.protocol === 'https:' &&
      !url.port &&
      PUSH_HOSTS.some((host) => host.test(url.hostname)) &&
      typeof sub.keys.p256dh === 'string' &&
      typeof sub.keys.auth === 'string'
    );
  } catch (e) {
    return false;
  }
};

let keysPromise = null;

const loadKeys = async () => {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
    return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY };
  }
  const find = () => PushKeys.findOne({ key: 'default' }).lean();
  const existing = await find();
  if (existing) return existing;
  try {
    return (await PushKeys.create(generateVAPIDKeys())).toObject();
  } catch (err) {
    if (err.code === 11000) return find(); // another server instance created them first
    throw err;
  }
};

const getKeys = () => {
  keysPromise ??= loadKeys().catch((err) => {
    keysPromise = null; // try again next time
    throw err;
  });
  return keysPromise;
};

export const getPushPublicKey = async () => (await getKeys()).publicKey;

// Push services want a contact address for the sender: an https site or a mailto:
const getSubject = () => {
  if (process.env.VAPID_SUBJECT) return process.env.VAPID_SUBJECT;
  const site = process.env.FRONTEND_URL || '';
  return site.startsWith('https://') ? site : 'mailto:admin@example.com';
};

/** Send a system notification to every device of the given students. Never throws. */
export const pushToStudents = async (studentIds, payload) => {
  try {
    const subs = await PushSubscription.find({ studentId: { $in: studentIds } }).lean();
    if (subs.length === 0) return;

    const { publicKey, privateKey } = await getKeys();
    const options = {
      vapidDetails: { subject: getSubject(), publicKey, privateKey },
      TTL: 24 * 60 * 60, // phone offline: deliver within a day
      urgency: 'high',
      timeout: 15000,
    };
    const message = JSON.stringify(payload);
    const expired = [];

    for (let i = 0; i < subs.length; i += SEND_BATCH) {
      await Promise.all(
        subs.slice(i, i + SEND_BATCH).map((sub) =>
          sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, message, options).catch((err) => {
            // 404/410: the app was uninstalled or permission was removed
            if (err.statusCode === 404 || err.statusCode === 410) expired.push(sub._id);
            else console.warn(`[PUSH] Send failed (${err.statusCode || err.code || 'error'}): ${err.body || err.message}`);
          })
        )
      );
    }
    if (expired.length > 0) await PushSubscription.deleteMany({ _id: { $in: expired } });
  } catch (err) {
    console.error('[PUSH] Error:', err.message);
  }
};
