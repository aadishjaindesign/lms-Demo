import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const { r2, queued } = vi.hoisted(() => ({ r2: { files: new Map(), badKeys: false }, queued: [] }));

vi.mock('../src/config/r2.js', () => ({
  r2Client: {
    send: async (command) => {
      const { Key } = command.input;
      if (r2.badKeys) throw Object.assign(new Error('bad'), { name: '400', $metadata: { httpStatusCode: 400 } });
      if (command.constructor.name === 'DeleteObjectCommand') { r2.files.delete(Key); return {}; }
      if (!r2.files.has(Key)) throw Object.assign(new Error('no'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      return { ContentLength: r2.files.get(Key) };
    },
  },
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://upload.test/put' }));
vi.mock('../src/config/queue.js', () => ({
  hasRedis: false, connection: null, localVideoIds: new Set(), setLocalProcessor: () => {},
  videoQueue: { add: async (_name, data) => { queued.push(data.videoId); } },
}));

const { app } = await import('../src/server.js');
const { default: Video } = await import('../src/models/Video.js');
const { default: Course } = await import('../src/models/Course.js');
const { default: Admin } = await import('../src/models/Admin.js');
const { resumeUnfinishedVideos } = await import('../src/workers/videoWorker.js');
const { cleanExpiredVideos } = await import('../src/services/videoCleanupService.js');
const { cleanEnvValue } = await import('../src/config/env.js');

describe('Video upload', () => {
  let course, auth;
  const post = (url, body) => request(app).post(url).set('Cookie', auth).send(body);
  const start = () => post('/api/videos/presigned-url', { courseId: course._id, fileName: 'a.mp4', fileType: 'video/mp4', title: 'A', size: 10 });
  const list = async () => (await request(app).get(`/api/courses/${course._id}/videos`).set('Cookie', auth)).body;

  beforeEach(async () => {
    r2.files.clear(); r2.badKeys = false; queued.length = 0;
    const admin = await Admin.create({ email: 'a@test.com', password: 'x' });
    auth = [`admin_token=${jwt.sign({ role: 'admin', userId: admin._id }, process.env.JWT_SECRET)}`];
    course = await Course.create({ name: 'C', status: 'active' });
  });

  it('shows a video only after its file has arrived, and processes it once', async () => {
    const { body } = await start();
    expect(await list()).toHaveLength(0);

    const early = await post('/api/videos/upload-complete', body);
    expect(early.status).toBe(409);
    expect(queued).toHaveLength(0);

    r2.files.set(body.objectKey, 1234);
    expect((await post('/api/videos/upload-complete', { ...body, duration: 5 })).status).toBe(200);
    expect((await post('/api/videos/upload-complete', { ...body, duration: 5 })).status).toBe(200);
    expect(queued).toEqual([body.videoId]);
    const videos = await list();
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ processingStatus: 'processing', size: 1234, duration: 5 });
  });

  it('refuses before the upload when the storage keys are wrong', async () => {
    r2.badKeys = true;
    const res = await start();
    expect(res.status).toBe(503);
    expect(await Video.countDocuments()).toBe(0);
  });

  it('does not accept the file of another video', async () => {
    const { body } = await start();
    r2.files.set('other.mp4', 5);
    expect((await post('/api/videos/upload-complete', { videoId: body.videoId, objectKey: 'other.mp4' })).status).toBe(400);
  });

  it('removes a cancelled upload even when the storage does not answer', async () => {
    const { body } = await start();
    r2.badKeys = true;
    expect((await request(app).delete(`/api/videos/${body.videoId}`).set('Cookie', auth)).status).toBe(200);
    expect(await Video.countDocuments()).toBe(0);
  });

  it('cleans up uploads abandoned for a day, not running ones', async () => {
    const old = (await start()).body.videoId;
    const running = (await start()).body.videoId;
    await Video.collection.updateOne({ _id: new mongoose.Types.ObjectId(old) }, { $set: { createdAt: new Date(Date.now() - 25 * 3600e3) } });
    await cleanExpiredVideos();
    expect((await Video.find()).map((v) => String(v._id))).toEqual([running]);
  });

  it('resumes only videos no server is working on, and gives up after 3 attempts', async () => {
    const ago = (min) => new Date(Date.now() - min * 60e3);
    const make = (extra) => Video.create({ courseId: course._id, title: 'v', storageProvider: 'r2', objectKey: 'k', processingStatus: 'processing', ...extra });
    await make({ processingBeatAt: ago(0.5) });
    const dead = await make({ processingBeatAt: ago(5), processingAttempts: 1 });
    const hopeless = await make({ processingBeatAt: ago(5), processingAttempts: 3 });
    process.env.NODE_ENV = 'production';
    try { await resumeUnfinishedVideos(); } finally { process.env.NODE_ENV = 'test'; }
    expect(queued).toEqual([String(dead._id)]);
    expect((await Video.findById(hopeless._id)).processingStatus).toBe('failed');
  });

  it('cleans values pasted as NAME=value', () => {
    expect(cleanEnvValue('R2_ACCESS_KEY_ID', 'R2_ACCESS_KEY_ID=abc')).toBe('abc');
    expect(cleanEnvValue('R2_ACCESS_KEY_ID', ' "abc" ')).toBe('abc');
    expect(cleanEnvValue('R2_ACCESS_KEY_ID', 'a=b')).toBe('a=b');
  });
});
