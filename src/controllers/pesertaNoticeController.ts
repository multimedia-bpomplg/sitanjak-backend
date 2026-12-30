import { Request, Response } from "express";
import mongoose from "mongoose";
import PesertaNotice, { NoticePriority } from "../models/PesertaNotice";
import Pendaftaran from "../models/pendaftaran";
import User from "../models/User";
import { DeveloperRequest } from "../middlewares/developer.guard";

const VALID_PRIORITIES: NoticePriority[] = ["info", "warning", "urgent"];

function normalizeEmail(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toLowerCase();
}

/* ================= POST /api/dev-panel/notices ================= */
export const createDeveloperNotices = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    const rawEmails: unknown[] = Array.isArray(req.body?.targetEmails)
      ? req.body.targetEmails
      : req.body?.targetEmail
        ? [req.body.targetEmail]
        : [];

    const targetEmails = Array.from(
      new Set(rawEmails.map((e) => normalizeEmail(e)).filter(Boolean)),
    );

    const title = String(req.body?.title || "").trim();
    const message = String(req.body?.message || "").trim();
    const rawPriority = String(req.body?.priority || "warning")
      .trim()
      .toLowerCase();
    const priority: NoticePriority = VALID_PRIORITIES.includes(
      rawPriority as NoticePriority,
    )
      ? (rawPriority as NoticePriority)
      : "warning";

    if (targetEmails.length === 0) {
      return res.status(400).json({
        message: "Pilih minimal 1 peserta magang penerima informasi.",
      });
    }

    if (title.length < 3 || title.length > 150) {
      return res.status(400).json({
        message: "Judul informasi harus antara 3 sampai 150 karakter.",
      });
    }

    if (message.length < 5 || message.length > 2000) {
      return res.status(400).json({
        message: "Isi pesan informasi harus antara 5 sampai 2000 karakter.",
      });
    }

    // Lookup participant metadata so notice records include accurate name & unit
    const [pendaftaranDocs, userDocs] = await Promise.all([
      Pendaftaran.find({ status: "Disetujui" })
        .select("peserta.nama peserta.email peserta.posisi peserta.subPosisi")
        .sort({ createdAt: -1 })
        .lean<any[]>(),
      User.find({ email: { $in: targetEmails } })
        .select("name email")
        .lean<any[]>(),
    ]);

    const metaMap = new Map<string, { nama: string; posisi: string }>();
    for (const pen of pendaftaranDocs) {
      for (const ps of pen.peserta || []) {
        const em = normalizeEmail(ps?.email);
        if (!em || metaMap.has(em)) continue;
        const pos = ps.subPosisi ? `${ps.posisi} (${ps.subPosisi})` : ps.posisi;
        metaMap.set(em, {
          nama: String(ps.nama || "Peserta Magang").trim(),
          posisi: String(pos || "-").trim(),
        });
      }
    }

    for (const u of userDocs) {
      const em = normalizeEmail(u?.email);
      if (em && !metaMap.has(em)) {
        metaMap.set(em, {
          nama: String(u.name || "Peserta Magang").trim(),
          posisi: "-",
        });
      }
    }

    const sentByEmail = normalizeEmail(req.developer?.email);
    const docsToInsert = targetEmails.map((em) => {
      const meta = metaMap.get(em);
      return {
        targetEmail: em,
        targetNama: meta?.nama || em,
        targetPosisi: meta?.posisi || "-",
        title,
        message,
        priority,
        status: "unread" as const,
        replyText: "",
        confirmedAt: null,
        sentByEmail,
      };
    });

    const created = await PesertaNotice.insertMany(docsToInsert);

    return res.status(201).json({
      message: `Informasi/peringatan berhasil dikirim ke ${created.length} peserta.`,
      createdCount: created.length,
      data: created,
    });
  } catch (err: any) {
    console.error("[DEV CREATE NOTICES]", err);
    return res.status(500).json({
      message: err?.message || "Gagal mengirim informasi ke peserta",
    });
  }
};

/* ================= GET /api/dev-panel/notices ================= */
export const getDeveloperNotices = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    const statusFilter = String(req.query?.status || "").trim();
    const emailFilter = normalizeEmail(req.query?.email);

    const query: Record<string, unknown> = {};
    if (statusFilter === "unread" || statusFilter === "confirmed") {
      query.status = statusFilter;
    }
    if (emailFilter) {
      query.targetEmail = emailFilter;
    }

    const notices = await PesertaNotice.find(query)
      .sort({ createdAt: -1 })
      .lean();

    return res.json({ data: notices });
  } catch (err: any) {
    console.error("[DEV GET NOTICES]", err);
    return res.status(500).json({
      message: "Gagal memuat daftar informasi & balasan peserta",
    });
  }
};

/* ================= DELETE /api/dev-panel/notices/:id ================= */
export const deleteDeveloperNotice = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "ID informasi tidak valid." });
    }

    const deleted = await PesertaNotice.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ message: "Informasi tidak ditemukan." });
    }

    return res.json({
      message: "Informasi berhasil dihapus.",
    });
  } catch (err: any) {
    console.error("[DEV DELETE NOTICE]", err);
    return res.status(500).json({
      message: "Gagal menghapus informasi",
    });
  }
};

/* ================= GET /api/peserta/notices/pending ================= */
export const getPesertaPendingNotices = async (req: any, res: Response) => {
  try {
    const emailLower = normalizeEmail(req.user?.email);
    if (!emailLower) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const notices = await PesertaNotice.find({
      targetEmail: emailLower,
      status: "unread",
    })
      .select("_id title message priority status createdAt")
      .sort({ createdAt: 1 })
      .lean();

    return res.json({ data: notices });
  } catch (err: any) {
    console.error("[PESERTA PENDING NOTICES]", err);
    return res.status(500).json({
      message: "Gagal memeriksa informasi pemberitahuan",
    });
  }
};

/* ================= POST /api/peserta/notices/:id/confirm ================= */
export const confirmPesertaNotice = async (req: any, res: Response) => {
  try {
    const emailLower = normalizeEmail(req.user?.email);
    if (!emailLower) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "ID pemberitahuan tidak valid." });
    }

    const replyText = String(req.body?.replyText || "").trim();
    if (replyText.length < 3 || replyText.length > 1000) {
      return res.status(400).json({
        message: "Tuliskan keterangan balasan Anda terlebih dahulu (minimal 3 karakter).",
      });
    }

    const notice = await PesertaNotice.findById(id);
    if (!notice) {
      return res.status(404).json({ message: "Pemberitahuan tidak ditemukan." });
    }

    if (normalizeEmail(notice.targetEmail) !== emailLower) {
      return res.status(403).json({
        message: "Anda tidak memiliki akses ke pemberitahuan ini.",
      });
    }

    if (notice.status !== "confirmed") {
      notice.status = "confirmed";
      notice.replyText = replyText;
      notice.confirmedAt = new Date();
      await notice.save();
    }

    return res.json({
      message: "Konfirmasi & balasan berhasil dikirim.",
      data: {
        _id: notice._id,
        status: notice.status,
        replyText: notice.replyText,
        confirmedAt: notice.confirmedAt,
      },
    });
  } catch (err: any) {
    console.error("[PESERTA CONFIRM NOTICE]", err);
    return res.status(500).json({
      message: err?.message || "Gagal mengirim konfirmasi pemberitahuan",
    });
  }
};
