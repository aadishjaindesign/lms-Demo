import Notification from '../models/Notification.js';
import CourseAccess from '../models/CourseAccess.js';
import Course from '../models/Course.js';
import Student from '../models/Student.js';
import { pushToStudents } from './pushService.js';
import { istDayRange } from '../utils/istDate.js';

const courseUrl = (courseId) => `/student/course/?id=${courseId}`;
const formatDay = (date) =>
  new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Save a notification for each student and push it to their phones.
 * Never throws: a failed notification must not fail the action that caused it.
 */
export const notifyStudents = async (studentIds, { type, title, body, url, dedupeKey }) => {
  try {
    const active = await Student.find({ _id: { $in: studentIds }, status: 'active' }).select('_id').lean();
    if (active.length === 0) return;

    let recipients = active.map((s) => s._id);
    const docs = recipients.map((studentId) => ({ studentId, type, title, body, url, ...(dedupeKey && { dedupeKey }) }));
    try {
      await Notification.insertMany(docs, { ordered: false });
    } catch (err) {
      if (err.code !== 11000) throw err;
      // Some students already have this one: only push to those who got it now
      const already = new Set((err.writeErrors || []).map((e) => e.index ?? e.err?.index));
      recipients = recipients.filter((_, i) => !already.has(i));
    }
    // Not awaited: contacting push services must not slow down the admin's request
    pushToStudents(recipients, { type, title, body, url });
  } catch (err) {
    console.error('[NOTIFY] Failed to notify students:', err.message);
  }
};

/** A lecture became watchable: tell every student who can open the course right now. */
export const notifyVideoReady = async (video) => {
  try {
    const now = new Date();
    const [course, access] = await Promise.all([
      Course.findById(video.courseId).select('name status').lean(),
      CourseAccess.find({
        courseId: video.courseId,
        status: 'active',
        startDate: { $lte: now },
        expiryDate: { $gte: istDayRange(now).start }, // access lasts until the end of the expiry day
      }).select('studentId').lean(),
    ]);
    if (!course || course.status !== 'active') return;
    await notifyStudents(access.map((a) => a.studentId), {
      type: 'video',
      title: `New video in ${course.name}`,
      body: video.title,
      url: courseUrl(video.courseId),
      dedupeKey: `video:${video._id}`,
    });
  } catch (err) {
    console.error('[NOTIFY] Failed to notify about video:', err.message);
  }
};

const COURSE_MESSAGES = {
  assigned: (name, { startDate, expiryDate }) => ({
    title: 'New course assigned',
    body: `${name} is available ${new Date(startDate) > new Date() ? `from ${formatDay(startDate)} ` : ''}until ${formatDay(expiryDate)}.`,
  }),
  updated: (name, access) => ({ title: 'Course access updated', body: `${name} is now available until ${formatDay(access.expiryDate)}.` }),
  restored: (name) => ({ title: 'Course access restored', body: `You can watch ${name} again.` }),
  removed: (name) => ({ title: 'Course access ended', body: `You no longer have access to ${name}.` }),
};

/** change: 'assigned' | 'updated' | 'restored' | 'removed' */
export const notifyCourseAccess = async (change, studentIds, courseId, access = {}) => {
  try {
    const course = await Course.findById(courseId).select('name').lean();
    if (!course) return;
    await notifyStudents([studentIds].flat(), {
      type: 'course',
      ...COURSE_MESSAGES[change](course.name, access),
      url: change === 'removed' ? '/student/courses/' : courseUrl(courseId),
    });
  } catch (err) {
    console.error('[NOTIFY] Failed to notify about course access:', err.message);
  }
};

export const notifyAttendanceMarked = (studentId, date, status) =>
  notifyStudents([studentId], {
    type: 'attendance',
    title: `Attendance marked: ${status.charAt(0).toUpperCase()}${status.slice(1)}`,
    body: `Your attendance for ${formatDay(date)} was marked by the institute.`,
    url: '/student/attendance/',
  });

export const notifyFeePayment = (studentId, amount, dueAmount) =>
  notifyStudents([studentId], {
    type: 'fees',
    title: `Fee payment received: ₹${amount.toLocaleString('en-IN')}`,
    body: dueAmount > 0 ? `Remaining balance: ₹${dueAmount.toLocaleString('en-IN')}` : 'All your fees are paid.',
    url: '/student/fees/',
  });
