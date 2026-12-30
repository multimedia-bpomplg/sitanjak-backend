import mongoose, { Document, Schema } from "mongoose";

export type NoticePriority = "info" | "warning" | "urgent";
export type NoticeStatus = "unread" | "confirmed";

export interface IPesertaNotice extends Document {
  targetEmail: string;
  targetNama: string;
  targetPosisi: string;
  title: string;
  message: string;
  priority: NoticePriority;
  status: NoticeStatus;
  replyText: string;
  confirmedAt: Date | null;
  sentByEmail: string;
  createdAt: Date;
  updatedAt: Date;
}

const PesertaNoticeSchema = new Schema<IPesertaNotice>(
  {
    targetEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    targetNama: {
      type: String,
      default: "",
      trim: true,
    },
    targetPosisi: {
      type: String,
      default: "",
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
    },
    priority: {
      type: String,
      enum: ["info", "warning", "urgent"],
      default: "warning",
    },
    status: {
      type: String,
      enum: ["unread", "confirmed"],
      default: "unread",
      index: true,
    },
    replyText: {
      type: String,
      default: "",
      trim: true,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
    sentByEmail: {
      type: String,
      default: "",
      trim: true,
      lowercase: true,
    },
  },
  { timestamps: true },
);

PesertaNoticeSchema.index({ targetEmail: 1, status: 1, createdAt: 1 });

export default mongoose.model<IPesertaNotice>(
  "PesertaNotice",
  PesertaNoticeSchema,
);
