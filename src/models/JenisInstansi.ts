import mongoose, { Document, Schema } from "mongoose";

export type JenjangDefault = "Mahasiswa" | "SMA/SMK" | "";

export interface IJenisInstansi extends Document {
  kode: string;
  kodeKey: string;
  label: string;
  requireJurusan: boolean;
  jenjangDefault: JenjangDefault;
  urutan: number;
  isActive: boolean;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const JenisInstansiSchema = new Schema<IJenisInstansi>(
  {
    kode: {
      type: String,
      required: true,
      trim: true,
    },
    kodeKey: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    label: {
      type: String,
      required: true,
      trim: true,
    },
    requireJurusan: {
      type: Boolean,
      default: true,
    },
    jenjangDefault: {
      type: String,
      enum: ["Mahasiswa", "SMA/SMK", ""],
      default: "",
    },
    urutan: {
      type: Number,
      default: 99,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isSystem: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true },
);

export default mongoose.models.JenisInstansi ||
  mongoose.model<IJenisInstansi>("JenisInstansi", JenisInstansiSchema);
