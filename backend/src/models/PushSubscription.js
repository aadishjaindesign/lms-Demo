import mongoose from "mongoose";

// One browser/phone that allowed notifications. The endpoint is unique per device, so when
// another student logs in on the same device the subscription moves to them.
const PushSubscriptionSchema = new mongoose.Schema(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true, index: true },
    endpoint: { type: String, required: true, unique: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
  },
  { timestamps: true }
);

export default mongoose.models.PushSubscription || mongoose.model("PushSubscription", PushSubscriptionSchema);
