import mongoose, { Schema, Document, Types } from "mongoose";

export interface IWhatsappFloatSetting extends Document {
  key: string;
  phoneNumber: string | null;
  isEnabled: boolean;
  displayName: string;
  defaultMessage: string;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const WhatsappFloatSettingSchema = new Schema<IWhatsappFloatSetting>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "landing-whatsapp-float",
    },
    phoneNumber: {
      type: String,
      default: null,
      trim: true,
    },
    isEnabled: {
      type: Boolean,
      default: true,
    },
    displayName: {
      type: String,
      default: "Admin Magang",
      trim: true,
    },
    defaultMessage: {
      type: String,
      default: "Halo, saya ingin bertanya tentang pendaftaran magang.",
      trim: true,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

export default mongoose.models.WhatsappFloatSetting ||
  mongoose.model<IWhatsappFloatSetting>(
    "WhatsappFloatSetting",
    WhatsappFloatSettingSchema,
  );
