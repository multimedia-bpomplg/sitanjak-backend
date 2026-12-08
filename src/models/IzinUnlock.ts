import mongoose, { Document, Schema } from "mongoose";

export interface IIzinUnlock extends Document {
  user: mongoose.Types.ObjectId;
  email: string;
  date: string; // YYYY-MM-DD (WIB)
  status: "pending" | "completed";
  internalNote: string;
  openedByEmail: string;
  completedAt?: Date;
  absensiId?: mongoose.Types.ObjectId;
  logbookId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const IzinUnlockSchema = new Schema<IIzinUnlock>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    date: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ["pending", "completed"],
      default: "pending",
      index: true,
    },
    internalNote: {
      type: String,
      default: "",
      trim: true,
    },
    openedByEmail: {
      type: String,
      default: "",
      lowercase: true,
      trim: true,
    },
    completedAt: {
      type: Date,
    },
    absensiId: {
      type: Schema.Types.ObjectId,
      ref: "Absensi",
    },
    logbookId: {
      type: Schema.Types.ObjectId,
      ref: "Logbook",
    },
  },
  { timestamps: true },
);

IzinUnlockSchema.index({ user: 1, date: 1 }, { unique: true });

export default mongoose.model<IIzinUnlock>("IzinUnlock", IzinUnlockSchema);
