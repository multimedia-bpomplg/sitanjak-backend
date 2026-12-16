import mongoose, { Document, Schema } from "mongoose";

export type InstansiJenis = string;
export type InstansiSource = "seed" | "superadmin" | "peserta";

export interface IInstansiPendidikan extends Document {
  jenis: InstansiJenis;
  nama: string;
  namaKey: string;
  jurusan: string[];
  pendingJurusan: string[];
  source: InstansiSource;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const InstansiPendidikanSchema = new Schema<IInstansiPendidikan>(
  {
    jenis: {
      type: String,
      required: true,
      trim: true,
    },
    nama: {
      type: String,
      required: true,
      trim: true,
    },
    namaKey: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    jurusan: {
      type: [String],
      default: [],
    },
    pendingJurusan: {
      type: [String],
      default: [],
    },
    source: {
      type: String,
      enum: ["seed", "superadmin", "peserta"],
      default: "superadmin",
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true },
);

InstansiPendidikanSchema.index({ jenis: 1, namaKey: 1 }, { unique: true });

export default mongoose.models.InstansiPendidikan ||
  mongoose.model<IInstansiPendidikan>(
    "InstansiPendidikan",
    InstansiPendidikanSchema,
  );
