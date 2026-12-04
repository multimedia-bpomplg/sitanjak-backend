import { Request, Response } from "express";
import WhatsappFloatSetting from "../models/WhatsappFloatSetting";
import Whatsapp from "../models/Whatsapp";
import { AuthRequest } from "../middlewares/auth.middleware";

const FLOATING_SETTING_KEY = "landing-whatsapp-float";
const FALLBACK_DEFAULT_PHONE = "6288274133623";

export const DEFAULT_WHATSAPP_FLOAT = {
  displayName: "Admin Magang",
  defaultMessage: "Halo, saya ingin bertanya tentang pendaftaran magang.",
};

/**
 * Normalisasi input nomor telepon Indonesia (08..., +628..., 628...) menjadi format 628...
 */
function normalizeWhatsappPhone(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return null;

  let normalized = digits;
  if (normalized.startsWith("0")) {
    normalized = `62${normalized.slice(1)}`;
  }

  if (!/^628\d{7,12}$/.test(normalized)) {
    return null;
  }

  return normalized;
}

/**
 * Resolve state konfigurasi floating WhatsApp saat ini.
 * Jika belum pernah dikonfigurasi secara khusus, fallback sekali ke nomor aktif gateway (atau default awal)
 * agar tidak memutus tampilan lama sebelum admin mengelola/menghapusnya.
 */
async function resolveFloatingWhatsappData() {
  const doc = (await WhatsappFloatSetting.findOne({ key: FLOATING_SETTING_KEY })
    .populate("updatedBy", "name email")
    .lean()) as Record<string, any> | null;

  if (!doc) {
    const activeGateway = (await Whatsapp.findOne({ isActive: true })
      .select("phoneNumber")
      .lean()) as { phoneNumber?: string } | null;

    const initialPhone = activeGateway?.phoneNumber || FALLBACK_DEFAULT_PHONE;

    return {
      isConfigured: false,
      isEnabled: true,
      phoneNumber: initialPhone,
      displayName: DEFAULT_WHATSAPP_FLOAT.displayName,
      defaultMessage: DEFAULT_WHATSAPP_FLOAT.defaultMessage,
      updatedBy: null,
      updatedAt: null,
    };
  }

  const hasPhone = Boolean(doc.phoneNumber && String(doc.phoneNumber).trim());
  const isEnabled = Boolean(doc.isEnabled) && hasPhone;

  return {
    isConfigured: true,
    isEnabled,
    phoneNumber: hasPhone ? String(doc.phoneNumber) : null,
    displayName:
      String(doc.displayName || "").trim() ||
      DEFAULT_WHATSAPP_FLOAT.displayName,
    defaultMessage:
      String(doc.defaultMessage || "").trim() ||
      DEFAULT_WHATSAPP_FLOAT.defaultMessage,
    updatedBy: doc.updatedBy || null,
    updatedAt: doc.updatedAt || null,
  };
}

/**
 * GET /api/whatsapp/floating (Publik & Dashboard)
 */
export const getFloatingWhatsapp = async (_req: Request, res: Response) => {
  try {
    const data = await resolveFloatingWhatsappData();
    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    console.error("❌ ERROR getFloatingWhatsapp:", error);
    return res.status(500).json({
      success: false,
      message: "Gagal mengambil pengaturan WhatsApp bantuan",
    });
  }
};

/**
 * PUT /api/whatsapp/floating (Admin & Superadmin)
 * Menyimpan / mengganti nomor, label popup, dan pesan awal tanpa me-reset sesi QR Gateway.
 */
export const upsertFloatingWhatsapp = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized",
      });
    }

    const body = req.body || {};
    const normalizedPhone = normalizeWhatsappPhone(body.phoneNumber);

    if (!normalizedPhone) {
      return res.status(400).json({
        success: false,
        message:
          "Format nomor WhatsApp tidak valid. Gunakan nomor Indonesia diawali 08 atau 628 (10–14 digit).",
      });
    }

    const displayName =
      String(body.displayName ?? "").trim() ||
      DEFAULT_WHATSAPP_FLOAT.displayName;
    const defaultMessage =
      String(body.defaultMessage ?? "").trim() ||
      DEFAULT_WHATSAPP_FLOAT.defaultMessage;

    if (displayName.length > 60) {
      return res.status(400).json({
        success: false,
        message: "Judul popup maksimal 60 karakter",
      });
    }

    if (defaultMessage.length > 500) {
      return res.status(400).json({
        success: false,
        message: "Pesan awal default maksimal 500 karakter",
      });
    }

    const isEnabled =
      typeof body.isEnabled === "boolean" ? body.isEnabled : true;

    const updated = await WhatsappFloatSetting.findOneAndUpdate(
      { key: FLOATING_SETTING_KEY },
      {
        key: FLOATING_SETTING_KEY,
        phoneNumber: normalizedPhone,
        isEnabled,
        displayName,
        defaultMessage,
        updatedBy: userId,
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).populate("updatedBy", "name email");

    return res.status(200).json({
      success: true,
      message: "Nomor WhatsApp bantuan berhasil disimpan",
      data: {
        isConfigured: true,
        isEnabled: Boolean(updated.isEnabled) && Boolean(updated.phoneNumber),
        phoneNumber: updated.phoneNumber,
        displayName: updated.displayName,
        defaultMessage: updated.defaultMessage,
        updatedBy: updated.updatedBy || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("❌ ERROR upsertFloatingWhatsapp:", error);
    return res.status(500).json({
      success: false,
      message: "Gagal menyimpan pengaturan WhatsApp bantuan",
    });
  }
};

/**
 * PATCH /api/whatsapp/floating/toggle (Admin & Superadmin)
 * Menampilkan atau menyembunyikan tombol WhatsApp pojok kanan bawah tanpa menghapus nomor.
 */
export const toggleFloatingWhatsapp = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized",
      });
    }

    const current = await resolveFloatingWhatsappData();
    if (!current.phoneNumber) {
      return res.status(400).json({
        success: false,
        message:
          "Nomor WhatsApp belum diatur. Silakan isi nomor terlebih dahulu.",
      });
    }

    const nextEnabled =
      typeof req.body?.isEnabled === "boolean"
        ? req.body.isEnabled
        : !current.isEnabled;

    const updated = await WhatsappFloatSetting.findOneAndUpdate(
      { key: FLOATING_SETTING_KEY },
      {
        key: FLOATING_SETTING_KEY,
        phoneNumber: current.phoneNumber,
        isEnabled: nextEnabled,
        displayName: current.displayName,
        defaultMessage: current.defaultMessage,
        updatedBy: userId,
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).populate("updatedBy", "name email");

    return res.status(200).json({
      success: true,
      message: nextEnabled
        ? "Tombol WhatsApp bantuan diaktifkan di halaman utama"
        : "Tombol WhatsApp bantuan disembunyikan dari halaman utama",
      data: {
        isConfigured: true,
        isEnabled: Boolean(updated.isEnabled) && Boolean(updated.phoneNumber),
        phoneNumber: updated.phoneNumber,
        displayName: updated.displayName,
        defaultMessage: updated.defaultMessage,
        updatedBy: updated.updatedBy || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("❌ ERROR toggleFloatingWhatsapp:", error);
    return res.status(500).json({
      success: false,
      message: "Gagal mengubah status tampilan WhatsApp bantuan",
    });
  }
};

/**
 * DELETE /api/whatsapp/floating (Admin & Superadmin)
 * Menghapus nomor & menonaktifkan tombol WhatsApp floating tanpa mengganggu QR Gateway Bot.
 */
export const deleteFloatingWhatsapp = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized",
      });
    }

    const existing = (await WhatsappFloatSetting.findOne({
      key: FLOATING_SETTING_KEY,
    }).lean()) as Record<string, any> | null;

    const updated = await WhatsappFloatSetting.findOneAndUpdate(
      { key: FLOATING_SETTING_KEY },
      {
        key: FLOATING_SETTING_KEY,
        phoneNumber: null,
        isEnabled: false,
        displayName:
          String(existing?.displayName || "").trim() ||
          DEFAULT_WHATSAPP_FLOAT.displayName,
        defaultMessage:
          String(existing?.defaultMessage || "").trim() ||
          DEFAULT_WHATSAPP_FLOAT.defaultMessage,
        updatedBy: userId,
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).populate("updatedBy", "name email");

    return res.status(200).json({
      success: true,
      message:
        "Nomor WhatsApp bantuan dihapus. Tombol tidak lagi ditampilkan di halaman utama.",
      data: {
        isConfigured: true,
        isEnabled: false,
        phoneNumber: null,
        displayName: updated.displayName,
        defaultMessage: updated.defaultMessage,
        updatedBy: updated.updatedBy || null,
        updatedAt: updated.updatedAt || null,
      },
    });
  } catch (error) {
    console.error("❌ ERROR deleteFloatingWhatsapp:", error);
    return res.status(500).json({
      success: false,
      message: "Gagal menghapus nomor WhatsApp bantuan",
    });
  }
};
