import mongoose from "mongoose";

const KEEP_DAYS = 60;

// One document per student per notification, so read/unread is tracked for each student.
const NotificationSchema = new mongoose.Schema(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
    type: { type: String, enum: ["video", "course", "attendance", "fees"], required: true },
    title: { type: String, required: true },
    body: { type: String, default: "" },
    url: { type: String, default: "/student/courses/" },
    // Set when the same event must never notify twice (e.g. a retried video job)
    dedupeKey: { type: String },
    readAt: { type: Date, default: null },
  },
  { timestamps: true }
);

NotificationSchema.index({ studentId: 1, createdAt: -1 });
NotificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60 });
NotificationSchema.index(
  { studentId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } }
);

export default mongoose.models.Notification || mongoose.model("Notification", NotificationSchema);
