import mongoose from "mongoose";

const VideoSchema = new mongoose.Schema(
  {
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Course",
      required: true,
    },
    title: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      default: "",
    },
    publicId: {
      type: String,
      required: false, // Changed for R2 support
    },
    secureUrl: {
      type: String,
      required: false, // Changed for R2 support
    },
    storageProvider: {
      type: String,
      enum: ["cloudinary", "r2"],
      default: "cloudinary",
    },
    objectKey: {
      type: String,
    },
    originalName: {
      type: String,
    },
    mimeType: {
      type: String,
    },
    size: {
      type: Number,
    },
    expiresAt: {
      type: Date,
    },
    duration: {
      type: Number,
      default: 0,
    },
    order: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },
    processingStatus: {
      type: String,
      enum: ["none", "pending", "processing", "ready", "failed"],
      default: "none",
    },
    processingProgress: {
      type: Number,
      default: 0,
    },
    // Touched regularly by the server that is encoding, so another server never takes over its video
    processingBeatAt: {
      type: Date,
    },
    processingAttempts: {
      type: Number,
      default: 0,
    },
    hlsReady: {
      type: Boolean,
      default: false,
    },
    hlsMasterPlaylist: {
      type: String,
    },
    uploadedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

VideoSchema.index({ expiresAt: 1 });
VideoSchema.index({ courseId: 1, createdAt: -1 });
VideoSchema.index({ courseId: 1, order: 1 });
VideoSchema.index({ status: 1 });

// "pending" = the browser has not finished sending the file: not a video anyone can play yet
export const UPLOADED = { processingStatus: { $ne: "pending" } };

export default mongoose.models.Video || mongoose.model("Video", VideoSchema);
