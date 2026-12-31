import mongoose from 'mongoose';
import Attendance from '../models/Attendance.js';
import AttendanceGeofence from '../models/AttendanceGeofence.js';
import Course from '../models/Course.js';
import CourseAccess from '../models/CourseAccess.js';
import FeeRecord from '../models/FeeRecord.js';
import Notification from '../models/Notification.js';
import Student from '../models/Student.js';
import Video from '../models/Video.js';
import { invalidateUserSessionCache } from '../middleware/authMiddleware.js';
import { invalidateCourseAccessCache } from './courseAccessService.js';
import { clearGeofenceCache } from './geofenceService.js';
import { deleteUserCache } from './redisCacheService.js';

/**
 * Live updates: MongoDB tells us about every change (change stream), and we tell the open
 * pages which kind of data changed. Pages then refetch it through the normal, authorized APIs.
 *
 * Because the database is the source, controllers don't have to announce anything: changes made
 * by the video worker, the ERP sync or another server instance are picked up the same way.
 */

// Collection -> the topic pages subscribe to (frontend/lib/live.js)
const TOPICS = new Map([
  [Attendance, 'attendance'],
  [AttendanceGeofence, 'geofence'],
  [Course, 'courses'],
  [CourseAccess, 'access'],
  [FeeRecord, 'fees'],
  [Notification, 'notifications'],
  [Student, 'students'],
  [Video, 'videos'],
].map(([model, topic]) => [model.collection.name, topic]));

const ALL_TOPICS = '*';
const HEARTBEAT_MS = 25000; // keeps proxies from closing idle connections
const RESTART_MS = 5000;

const clients = new Set(); // { res, role, userId, sessionId }
let stream = null;
let stopped = true;
let restartTimer = null;
let heartbeatTimer = null;

const send = (client, topic) => client.res.write(`data: ${topic}\n\n`);

/** Express handler (after verifyAdmin / verifyStudent): keeps the response open and streams topics. */
export const openLiveStream = (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no', // nginx: don't hold events back
  });
  res.flushHeaders();
  res.write(': connected\n\n');

  const client = { res, role: req.user.role, userId: String(req.user.userId), sessionId: req.user.sessionId };
  clients.add(client);
  res.on('close', () => clients.delete(client));
};

const connectedStudentIds = () =>
  [...new Set([...clients].filter((c) => c.role === 'student').map((c) => c.userId))];

const handleChange = async (change) => {
  const topic = TOPICS.get(change.ns?.coll);
  if (!topic) return;
  if (topic === 'notifications' && change.operationType === 'delete') return; // automatic cleanup of old ones

  const doc = change.fullDocument || {};
  const updated = change.updateDescription?.updatedFields || {};
  const docId = String(change.documentKey._id);
  // Encoding percentage of a video: only the admin's progress label needs it
  const videoTouched = updated.processingProgress !== undefined || updated.processingStatus;
  if (topic === 'videos' && updated.processingBeatAt && !videoTouched) return; // "still working" mark, nothing to show
  const progressOnly = topic === 'videos' && updated.processingProgress !== undefined && !updated.processingStatus;

  // Which students does this concern? null = unknown (deleted documents carry no owner): all of them.
  let studentIds = null;
  if (progressOnly) studentIds = [];
  else if (topic === 'students') studentIds = [docId];
  else if (doc.studentId) studentIds = [String(doc.studentId)];

  // Drop server caches first, otherwise pages would refetch the old data
  if (topic === 'students') invalidateUserSessionCache(docId);
  if (topic === 'geofence') clearGeofenceCache();
  if (['students', 'courses', 'access'].includes(topic)) {
    if (studentIds) studentIds.forEach((id) => invalidateCourseAccessCache(id));
    else invalidateCourseAccessCache();
  }
  if (topic !== 'notifications' && topic !== 'geofence') {
    await Promise.all((studentIds || connectedStudentIds()).map(deleteUserCache));
  }

  for (const client of clients) {
    if (client.role === 'admin') {
      if (topic !== 'notifications') send(client, topic);
      continue;
    }
    if (studentIds && !studentIds.includes(client.userId)) continue;
    send(client, topic);
    // Blocked, deleted or logged in elsewhere: the page refetches, gets signed out, and this stream ends
    const signedOut =
      topic === 'students' &&
      (change.operationType === 'delete' ||
        doc.status === 'blocked' ||
        (doc.currentSessionId && client.sessionId && doc.currentSessionId !== client.sessionId));
    if (signedOut) client.res.end();
  }
};

const watch = () => {
  if (stopped) return;
  // Only the fields needed for routing leave the database (no passwords, no thumbnails)
  // connection.watch (not connection.db.watch) also works while the connection is still opening
  const current = mongoose.connection.watch(
    [
      { $match: { 'ns.coll': { $in: [...TOPICS.keys()] } } },
      {
        $project: {
          operationType: 1,
          ns: 1,
          documentKey: 1,
          'fullDocument.studentId': 1,
          'fullDocument.status': 1,
          'fullDocument.currentSessionId': 1,
          'updateDescription.updatedFields.processingProgress': 1,
          'updateDescription.updatedFields.processingStatus': 1,
          'updateDescription.updatedFields.processingBeatAt': 1,
        },
      },
    ],
    { fullDocument: 'updateLookup' }
  );
  stream = current;

  current.on('ready', () => console.log('[LIVE] ✓ Watching the database for live updates'));

  // One change at a time, so events keep their order
  let queue = Promise.resolve();
  current.on('change', (change) => {
    queue = queue.then(() => handleChange(change)).catch((err) => console.error('[LIVE] Change failed:', err.message));
  });
  const restart = (reason) => {
    if (stream !== current) return;
    stream = null;
    current.close().catch(() => {});
    if (stopped) return;
    console.warn(`[LIVE] Database watch stopped (${reason}). Pages refresh every ${HEARTBEAT_MS / 1000}s until it is back.`);
    restartTimer = setTimeout(watch, RESTART_MS);
  };
  current.on('error', (err) => restart(err.message));
  current.on('close', () => restart('closed'));
};

export const startLiveUpdates = () => {
  if (!stopped) return;
  stopped = false;
  watch();
  heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      // Without the database watch, fall back to a periodic refresh so pages never go stale
      if (stream) client.res.write(': ping\n\n');
      else send(client, ALL_TOPICS);
    }
  }, HEARTBEAT_MS);
};

export const stopLiveUpdates = async () => {
  stopped = true;
  clearTimeout(restartTimer);
  clearInterval(heartbeatTimer);
  for (const client of clients) client.res.end();
  const current = stream;
  stream = null;
  await current?.close().catch(() => {});
};
