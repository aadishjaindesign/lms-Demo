import mongoose from "mongoose";

// Singleton (key: "default"): the VAPID key pair that identifies this server to browser push services.
// Created automatically on first use, unless VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are set in .env.
const PushKeysSchema = new mongoose.Schema(
  {
    key: { type: String, default: "default", unique: true },
    publicKey: { type: String, required: true },
    privateKey: { type: String, required: true },
  },
  { timestamps: true }
);

export default mongoose.models.PushKeys || mongoose.model("PushKeys", PushKeysSchema);
