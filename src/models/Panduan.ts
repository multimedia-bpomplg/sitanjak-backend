import mongoose, { Schema, Document, Types } from "mongoose";

export type PanduanTarget =
  | "peserta"
  | "mentor"
  | "admin"
  | "pendaftaran"
  | "format-laporan-reguler"
  | "format-laporan-pkpa";

export type PanduanVideoType = "url" | "upload";

export interface IPanduan extends Document {
  target: PanduanTarget;
  title: string;
  fileName: string;
  originalName: string;
  fileSize: number;
  videoType?: PanduanVideoType | null;
  videoUrl?: string;
  videoTitle?: string;
  videoFileName?: string;
  videoOriginalName?: string;
  videoFileSize?: number;
  uploadedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const PanduanSchema = new Schema<IPanduan>(
  {
    target: {
      type: String,
      enum: [
        "peserta",
        "mentor",
        "admin",
        "pendaftaran",
        "format-laporan-reguler",
        "format-laporan-pkpa",
      ],
      required: true,
      unique: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    fileName: {
      type: String,
      default: "",
    },
    originalName: {
      type: String,
      default: "",
    },
    fileSize: {
      type: Number,
      default: 0,
    },
    videoType: {
      type: String,
      enum: ["url", "upload"],
      default: null,
    },
    videoUrl: {
      type: String,
      default: "",
      trim: true,
    },
    videoTitle: {
      type: String,
      default: "",
      trim: true,
    },
    videoFileName: {
      type: String,
      default: "",
    },
    videoOriginalName: {
      type: String,
      default: "",
    },
    videoFileSize: {
      type: Number,
      default: 0,
    },
    uploadedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

export default mongoose.models.Panduan ||
  mongoose.model<IPanduan>("Panduan", PanduanSchema);
