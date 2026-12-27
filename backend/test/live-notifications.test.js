import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { sendNotification } from 'web-push';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/server.js';
import Admin from '../src/models/Admin.js';
import Course from '../src/models/Course.js';
import CourseAccess from '../src/models/CourseAccess.js';
import Notification from '../src/models/Notification.js';
import PushSubscription from '../src/models/PushSubscription.js';
import Student from '../src/models/Student.js';
import Video from '../src/models/Video.js';
import { notifyVideoReady } from '../src/services/notificationService.js';
import { startLiveUpdates, stopLiveUpdates } from '../src/services/liveService.js';

// Never contact real push services from tests
vi.mock('web-push', async (original) => ({ ...(await original()), sendNotification: vi.fn() }));

const DAY = 24 * 60 * 60 * 1000;
const tokenFor = (role, user, sessionId) => jwt.sign({ role, userId: user._id, sessionId }, process.env.JWT_SECRET);
const as = (token) => ({ Authorization: `Bearer ${token}` });
const subscription = (id) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: 'p', auth: 'a' } });

let replSet, server, admin, adminToken, enrolled, other, expired, course;

// Collects the topics a page would receive
const connect = (path, token) =>
  new Promise((resolve, reject) => {
    const topics = [];
    const req = http.get({ port: server.address().port, path, headers: as(token) }, (res) => {
      const client = { status: res.statusCode, topics, ended: false, close: () => req.destroy() };
      res.on('data', (chunk) => {
        for (const m of String(chunk).matchAll(/^data: (.+)$/gm)) topics.push(m[1]);
      });
      res.on('end', () => { client.ended = true; });
      res.on('error', () => {});
      resolve(client);
    });
    req.on('error', reject);
  });

beforeAll(async () => {
  // Change streams need a replica set (like Atlas)
  await mongoose.disconnect();
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
  await Promise.all([Notification.init(), PushSubscription.init()]);
  server = app.listen(0);
  startLiveUpdates();
}, 60000);

afterAll(async () => {
  await stopLiveUpdates();
  server.close();
  await mongoose.disconnect();
  await replSet.stop();
});

beforeEach(async () => {
  const student = (n) => Student.create({ studentId: `STU-${n}`, name: n, phone: n, password: 'x', currentSessionId: `s-${n}` });
  [enrolled, other, expired] = await Promise.all(['A', 'B', 'C'].map(student));
  course = await Course.create({ name: 'Tally' });
  admin = await Admin.create({ email: 'a@b.com', password: 'x', currentSessionId: 'adm' });
  adminToken = tokenFor('admin', admin, 'adm');
  const access = (s, expiryDate) => CourseAccess.create({ studentId: s._id, courseId: course._id, startDate: new Date(Date.now() - 9 * DAY), expiryDate });
  await access(enrolled, new Date(Date.now() + DAY));
  await access(expired, new Date(Date.now() - 2 * DAY));
  await new Promise((r) => setTimeout(r, 300)); // let the events of this setup drain
});

describe('Notifications', () => {
  it('notifies only students who can open the course, once per video', async () => {
    const video = await Video.create({ courseId: course._id, title: 'Lesson 1' });
    await notifyVideoReady(video);
    await notifyVideoReady(video);

    const all = await Notification.find().lean();
    expect(all).toHaveLength(1);
    expect(String(all[0].studentId)).toBe(String(enrolled._id));
    expect(all[0]).toMatchObject({ title: 'New video in Tally', body: 'Lesson 1' });
  });

  it('lists a student their own notifications and marks them read', async () => {
    await notifyVideoReady(await Video.create({ courseId: course._id, title: 'Lesson 1' }));
    const mine = as(tokenFor('student', enrolled, 's-A'));

    expect((await request(app).get('/api/student/notifications').set(mine)).body.unread).toBe(1);
    expect((await request(app).get('/api/student/notifications').set(as(tokenFor('student', other, 's-B')))).body.items).toEqual([]);
    await request(app).post('/api/student/notifications/read').set(mine);
    expect((await request(app).get('/api/student/notifications').set(mine)).body.unread).toBe(0);
  });

  it('pushes to subscribed devices and forgets expired ones', async () => {
    sendNotification.mockImplementation(async (sub) => {
      if (sub.endpoint.endsWith('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    });
    const mine = as(tokenFor('student', enrolled, 's-A'));
    for (const id of ['phone', 'gone']) {
      expect((await request(app).post('/api/student/push/subscribe').set(mine).send(subscription(id))).status).toBe(200);
    }
    const bad = { ...subscription('x'), endpoint: 'https://127.0.0.1/admin' };
    expect((await request(app).post('/api/student/push/subscribe').set(mine).send(bad)).status).toBe(400);

    await notifyVideoReady(await Video.create({ courseId: course._id, title: 'Lesson 1' }));
    await vi.waitFor(async () => expect(await PushSubscription.countDocuments()).toBe(1));
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sendNotification.mock.calls[0][1])).toMatchObject({ title: 'New video in Tally', url: `/student/course/?id=${course._id}` });
  });

  it('notifies on admin attendance only when the status changes', async () => {
    const mark = () => request(app).post('/api/admin/attendance/mark').set(as(adminToken))
      .send({ studentId: other._id, date: '2026-12-26', status: 'present' });
    expect((await mark()).status).toBe(200);
    await mark();
    expect(await Notification.countDocuments({ studentId: other._id, type: 'attendance' })).toBe(1);
  });
});

describe('Live stream', () => {
  it('requires a login of the right role', async () => {
    expect((await request(app).get('/api/student/live')).status).toBe(401);
    expect((await request(app).get('/api/admin/live').set(as(tokenFor('student', enrolled, 's-A')))).status).toBe(403);
  });

  it('sends changes to admins and to the concerned student only, with fresh data', async () => {
    const mine = as(tokenFor('student', enrolled, 's-A'));
    // Fill the server-side cache, which must not be served after the change
    expect((await request(app).get('/api/student/attendance').set(mine)).body.summary.present).toBe(0);
    const [a, s, o] = await Promise.all([
      connect('/api/admin/live', adminToken),
      connect('/api/student/live', tokenFor('student', enrolled, 's-A')),
      connect('/api/student/live', tokenFor('student', other, 's-B')),
    ]);
    // Written straight to the database, like another server or the ERP would
    await mongoose.connection.collection('attendances').insertOne({ studentId: enrolled._id, date: new Date(), status: 'present' });

    await vi.waitFor(() => {
      expect(a.topics).toContain('attendance');
      expect(s.topics).toContain('attendance');
    }, { timeout: 5000 });
    expect(o.topics).not.toContain('attendance');
    expect((await request(app).get('/api/student/attendance').set(mine)).body.summary.present).toBe(1);
    [a, s, o].forEach((c) => c.close());
  });

  it('sends encoding progress to admins only', async () => {
    const video = await Video.create({ courseId: course._id, title: 'Lesson 1', processingStatus: 'processing' });
    await new Promise((r) => setTimeout(r, 300));
    const [a, s] = await Promise.all([
      connect('/api/admin/live', adminToken),
      connect('/api/student/live', tokenFor('student', enrolled, 's-A')),
    ]);
    await Video.findByIdAndUpdate(video._id, { processingProgress: 40 });
    await vi.waitFor(() => expect(a.topics).toEqual(['videos']), { timeout: 5000 });
    expect(s.topics).toEqual([]);
    await Video.findByIdAndUpdate(video._id, { processingProgress: 100, processingStatus: 'ready' });
    await vi.waitFor(() => expect(s.topics).toEqual(['videos']), { timeout: 5000 });
    [a, s].forEach((c) => c.close());
  });

  it('ends the stream of a blocked student', async () => {
    const s = await connect('/api/student/live', tokenFor('student', enrolled, 's-A'));
    await request(app).put(`/api/students/${enrolled._id}`).set(as(adminToken)).send({ status: 'blocked' });
    await vi.waitFor(() => expect(s.ended).toBe(true), { timeout: 5000 });
    expect(s.topics).toContain('students');
  });
});
