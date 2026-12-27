/**
 * One-time cleanup: removes ids of deleted courses from every student's `assignedCourses`.
 * Before the fix in deleteCourse, deleting a course left its id behind, so the admin
 * student list showed more "courses assigned" than the student really has.
 *
 * Usage (from backend/, with the production .env):
 *   node scripts/cleanup-stale-assigned-courses.js           # dry run, only counts
 *   node scripts/cleanup-stale-assigned-courses.js --apply   # removes the stale ids
 */
import '../src/config/env.js';
import mongoose from 'mongoose';

const apply = process.argv.includes('--apply');

const run = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;

  const liveCourses = new Set(
    (await db.collection('courses').find({}).project({ _id: 1 }).toArray()).map((c) => String(c._id))
  );
  const students = await db.collection('students')
    .find({ 'assignedCourses.0': { $exists: true } })
    .project({ studentId: 1, name: 1, assignedCourses: 1 })
    .toArray();

  let staleTotal = 0;
  let affected = 0;
  for (const s of students) {
    const stale = s.assignedCourses.filter((cid) => !liveCourses.has(String(cid)));
    if (!stale.length) continue;
    affected += 1;
    staleTotal += stale.length;
    console.log(`${s.studentId} ${s.name}: ${s.assignedCourses.length} -> ${s.assignedCourses.length - stale.length}`);
    if (apply) {
      await db.collection('students').updateOne({ _id: s._id }, { $pull: { assignedCourses: { $in: stale } } });
    }
  }

  console.log(`\n${staleTotal} stale course id(s) across ${affected} student(s)${apply ? ' removed.' : '. Dry run: re-run with --apply to remove.'}`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
