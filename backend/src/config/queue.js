import { Queue } from 'bullmq';
import Redis from 'ioredis';
import fastq from 'fastq';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

// Load environment variables if not already loaded
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

// Redis is optional. Without REDIS_HOST (e.g. on Hostinger) videos are processed one by one inside
// this server, and caching uses memory only.
export const hasRedis = Boolean(process.env.REDIS_HOST);

export const connection = hasRedis
  ? new Redis({
      host: process.env.REDIS_HOST,
      port: parseInt(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD,
      maxRetriesPerRequest: null, // Required by bullmq
    })
  : null;

connection?.on('error', (err) => {
  console.error('[REDIS ERROR] Failed to connect to Redis:', err.message);
});

connection?.on('connect', () => {
  console.log('[REDIS] Connected to Redis successfully');
});

let processJob = null; // set by workers/videoWorker.js
export const localVideoIds = new Set(); // waiting or being processed in this server
const localQueue = fastq.promise(async (job) => {
  try {
    await processJob(job);
  } catch (err) {
    console.error(`[QUEUE] ${job.name} failed: ${err.message}`);
  } finally {
    localVideoIds.delete(job.data.videoId);
  }
}, 1);

export const setLocalProcessor = (fn) => {
  processJob = fn;
};

export const videoQueue = hasRedis
  ? new Queue('video-processing', { connection })
  : {
      // Returns at once, like BullMQ: the upload request must not wait for the encoding
      add: async (name, data) => {
        if (localVideoIds.has(data.videoId)) return; // already on it
        localVideoIds.add(data.videoId);
        localQueue.push({ name, data });
      },
    };
