import { Request, Response } from "express";
import fs from "fs";
import path from "path";
import Logbook from "../models/Logbook";
import Absensi from "../models/Absensi";
import Pendaftaran from "../models/pendaftaran";
import User from "../models/User"; // ✅ TAMBAH IMPORT INI
import mongoose from "mongoose"; // ✅ TAMBAHKAN IMPORT INI
import PDFDocument from "pdfkit";
import { createNotification } from "../services/notificationService";
import { isHolidayWib } from "../services/holidayService";

function buildCaseInsensitiveEmailRegex(email: string): RegExp {
  const escaped = email.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}$`, "i");
}

function removeLogbookDiskFile(relPath?: string | null): void {
  if (!relPath) return;
  const normalized = String(relPath).replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized.startsWith("uploads/")) return;

  const uploadsRoot = path.resolve(process.cwd(), "uploads");
  const fullPath = path.resolve(process.cwd(), normalized);
  if (!fullPath.startsWith(uploadsRoot + path.sep)) return;

  if (fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch (err) {
      console.error("[LOGBOOK UNLINK FILE ERROR]", fullPath, err);
    }
  }
}

function resolveRevisionFilesUpdate(
  currentFiles: string[] = [],
  rawExistingFiles: unknown,
  newImages: string[],
): {
  ok: true;
  hasChange: boolean;
  nextFiles: string[];
  removedFiles: string[];
} | { ok: false; message: string } {
  const existingProvided = rawExistingFiles !== undefined;
  let keptFiles: string[] = [...currentFiles];

  if (existingProvided) {
    let parsed: unknown = rawExistingFiles;
    if (typeof rawExistingFiles === "string") {
      try {
        parsed = JSON.parse(rawExistingFiles);
      } catch {
        parsed = [];
      }
    }

    const allowedSet = new Set(
      (Array.isArray(parsed) ? parsed : []).map((p) =>
        String(p || "").replace(/\\/g, "/").replace(/^\/+/, ""),
      ),
    );
    keptFiles = currentFiles.filter((f) =>
      allowedSet.has(String(f || "").replace(/\\/g, "/").replace(/^\/+/, "")),
    );
  }

  const nextFiles = [...keptFiles, ...newImages];
  if (newImages.length > 0 && nextFiles.length > 3) {
    return {
      ok: false,
      message: "Maksimal 3 foto dokumentasi logbook",
    };
  }

  const nextSet = new Set(nextFiles);
  const removedFiles = currentFiles.filter((f) => !nextSet.has(f));
  const hasChange = existingProvided || newImages.length > 0;

  return {
    ok: true,
    hasChange,
    nextFiles,
    removedFiles,
  };
}

async function verifyMentorOwnsPeserta(
  mentorId: string,
  opts: { userId?: string; email?: string | null },
): Promise<boolean> {
  const mentorValue = mongoose.Types.ObjectId.isValid(mentorId)
    ? new mongoose.Types.ObjectId(mentorId)
    : mentorId;
  const orConditions: any[] = [];
  if (opts.userId && mongoose.Types.ObjectId.isValid(opts.userId)) {
    orConditions.push({
      peserta: {
        $elemMatch: {
          user: new mongoose.Types.ObjectId(opts.userId),
          mentor: mentorValue,
        },
      },
    });
  }
  if (opts.email && opts.email.trim()) {
    orConditions.push({
      peserta: {
        $elemMatch: {
          email: buildCaseInsensitiveEmailRegex(opts.email),
          mentor: mentorValue,
        },
      },
    });
  }
  if (orConditions.length === 0) return false;
  const doc = await Pendaftaran.findOne({ $or: orConditions })
    .select("_id")
    .lean();
  return Boolean(doc);
}

/* ================= CREATE LOGBOOK ================= */
export const createLogbook = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;

    const exists = await Logbook.findOne({
      user: userId,
      date: req.body.date,
    });

    const uploaded = req.files as {
      files?: Express.Multer.File[];
      pdfFile?: Express.Multer.File[];
    };

    // Proses file upload
    const images: string[] = [];
    let pdfFilePath: string | undefined = undefined;

    uploaded?.files?.forEach((f) => {
      images.push(`uploads/logbook/image/${f.filename}`);
    });

    if (uploaded?.pdfFile?.[0]) {
      pdfFilePath = `uploads/logbook/pdf/${uploaded.pdfFile[0].filename}`;
    }

    const oversizedImage = (uploaded?.files || []).find(
      (f) => f.size > 2 * 1024 * 1024,
    );
    if (oversizedImage) {
      images.forEach((p) => removeLogbookDiskFile(p));
      if (pdfFilePath) removeLogbookDiskFile(pdfFilePath);
      return res.status(400).json({
        message: "Ukuran masing-masing foto dokumentasi maksimal 2 MB",
      });
    }

    // 🔥 CEK STATUS LOGBOOK YANG SUDAH ADA
    if (exists) {
      // Jika sudah disetujui - tidak bisa diubah
      if (exists.approvalStatus === "disetujui") {
        return res.status(400).json({
          message: "Logbook sudah disetujui dan tidak bisa diubah",
        });
      }

      // Jika ditolak - tidak bisa diubah
      if (exists.approvalStatus === "ditolak") {
        return res.status(400).json({
          message: "Logbook ditolak dan tidak bisa diubah",
        });
      }

      // 🔥 Jika dalam status REVISI - update data
      if (exists.approvalStatus === "revisi") {
        const fileResolution = resolveRevisionFilesUpdate(
          exists.files || [],
          req.body.existingFiles,
          images,
        );
        if (!fileResolution.ok) {
          images.forEach((p) => removeLogbookDiskFile(p));
          if (pdfFilePath) removeLogbookDiskFile(pdfFilePath);
          return res.status(400).json({ message: fileResolution.message });
        }

        const oldPdfFile = exists.pdfFile;
        await Logbook.findByIdAndUpdate(exists._id, {
          status: req.body.status,
          judul: req.body.judul,
          pengalaman: req.body.pengalaman,
          kendala: req.body.kendala,
          keterangan: req.body.keterangan,
          files: fileResolution.nextFiles,
          pdfFile: pdfFilePath || exists.pdfFile,
          // Reset approval status
          approvalStatus: "menunggu",
          mentorNote: "",
          approvedAt: null,
          isFinalized: false,
        });

        fileResolution.removedFiles.forEach((p) => removeLogbookDiskFile(p));
        if (pdfFilePath && oldPdfFile && oldPdfFile !== pdfFilePath) {
          removeLogbookDiskFile(oldPdfFile);
        }

        return res.json({
          success: true,
          message: "Revisi logbook berhasil dikirim",
        });
      }

      // Jika sudah ada dan bukan revisi
      return res.status(400).json({
        message: "Logbook untuk tanggal ini sudah diisi",
      });
    }

    const cleanupUploadedFiles = () => {
      const removeTempFile = (relPath?: string) => {
        if (!relPath) return;
        try {
          const fullPath = path.join(process.cwd(), relPath);
          if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        } catch {
          // ignore cleanup error
        }
      };
      images.forEach((imgPath) => removeTempFile(imgPath));
      removeTempFile(pdfFilePath);
    };

    // Blokir pengisian logbook baru pada akhir pekan / hari libur nasional / cuti bersama
    const dateStr = String(req.body.date || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      const holidayStatus = await isHolidayWib(dateStr);
      if (holidayStatus.isHoliday) {
        cleanupUploadedFiles();
        return res.status(403).json({
          message: `Tanggal ${dateStr} (${holidayStatus.reason || "Hari Libur"}) merupakan jadwal libur. Anda tidak perlu mengisi logbook.`,
        });
      }
    }

    // 🔒 WAJIB SUDAH CHECK-IN ABSENSI (ATAU IZIN KHUSUS STATUS TIDAK HADIR KETERANGAN)
    const absenOnDate = await Absensi.findOne({
      user: userId,
      date: req.body.date,
    });

    const isCheckedIn = Boolean(absenOnDate?.checkIn);
    const isIzinAllowance =
      absenOnDate?.attendanceMode === "izin" &&
      req.body.status === "tidak_hadir_keterangan";

    if (!isCheckedIn && !isIzinAllowance) {
      cleanupUploadedFiles();

      return res.status(403).json({
        message:
          absenOnDate?.attendanceMode === "izin"
            ? "Anda tercatat Izin pada absensi tanggal ini. Hanya status Izin / Sakit (Dengan Keterangan) yang dapat diisi."
            : "Anda harus melakukan Absen Pagi (Check-In) terlebih dahulu sebelum mengisi logbook hari ini.",
      });
    }

    // Validasi minimal 150 karakter untuk Uraian Aktivitas, Pembelajaran, dan Kendala
    if (req.body.status === "hadir") {
      const judulLen = String(req.body.judul || "").trim().length;
      const pengalamanLen = String(req.body.pengalaman || "").trim().length;
      const kendalaLen = String(req.body.kendala || "").trim().length;

      if (judulLen < 150 || pengalamanLen < 150 || kendalaLen < 150) {
        cleanupUploadedFiles();

        return res.status(400).json({
          message:
            "Uraian Aktivitas, Pembelajaran yang Diperoleh, dan Kendala masing-masing wajib minimal 150 karakter.",
        });
      }
    }

    // 🔥 CREATE BARU
    const logbook = await Logbook.create({
      user: userId,
      date: req.body.date,
      status: req.body.status,
      judul: req.body.judul,
      pengalaman: req.body.pengalaman,
      kendala: req.body.kendala,
      keterangan: req.body.keterangan,
      files: images,
      pdfFile: pdfFilePath,
      approvalStatus: "menunggu",
      approvedByMentor: false,
      isFinalized: false,
    });

    // Notifikasi hanya ke Mentor pembimbing peserta terkait (jika sudah ditetapkan)
    setImmediate(async () => {
      try {
        const sender = await User.findById(userId).select("name email").lean();
        if (!sender?.email) return;

        const escapedEmail = sender.email
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pendaftaran = await Pendaftaran.findOne({
          "peserta.email": { $regex: new RegExp(`^${escapedEmail}$`, "i") },
        })
          .sort({ createdAt: -1 })
          .select("peserta.email peserta.mentor")
          .lean();

        const matchedPeserta = pendaftaran?.peserta?.find(
          (p: any) =>
            p.email?.trim().toLowerCase() ===
            sender.email.trim().toLowerCase(),
        );

        if (matchedPeserta?.mentor) {
          await createNotification({
            recipientId: matchedPeserta.mentor,
            title: "Logbook Baru Dikirim",
            message: `${sender.name || "Peserta"} telah mengisi logbook tanggal ${req.body.date}.`,
            type: "info",
            linkUrl: "/dashboard/mentor/ViewLogbook",
          });
        }
      } catch (e) {
        console.error("Gagal buat notifikasi logbook:", e);
      }
    });

    res.status(201).json({
      success: true,
      message: "Logbook berhasil dibuat",
      data: logbook,
    });
  } catch (err) {
    console.error("[CREATE LOGBOOK]", err);
    res.status(500).json({ message: "Gagal menyimpan logbook" });
  }
};
/* ================= GET FILLED DATES ================= */
export const getFilledDates = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;

    const logs = await Logbook.find({ user: userId }).select(
      "date status approvalStatus _id",
    );

    const result: Record<
      string,
      {
        status: string;
        approvalStatus: string;
        _id: string;
      }
    > = {};

    logs.forEach((l) => {
      result[l.date] = {
        status: l.status,
        approvalStatus: l.approvalStatus || "menunggu",
        _id: l._id.toString(),
      };
    });

    res.json(result);
  } catch (err) {
    console.error("[GET FILLED DATES]", err);
    res.status(500).json({
      message: "Gagal mengambil tanggal logbook",
    });
  }
};

/* ================= SUMMARY ================= */
export const getSummary = async (req: any, res: Response) => {
  const userId = req.user.id;

  const total = await Logbook.countDocuments({ user: userId });

  // ✅ HADIR VALID (DISSETUJUI)
  const hadir = await Logbook.countDocuments({
    user: userId,
    status: "hadir",
    approvalStatus: "disetujui",
  });

  // ❌ TIDAK HADIR (KETERANGAN)
  const tidakHadirDenganKeterangan = await Logbook.countDocuments({
    user: userId,
    status: "tidak_hadir_keterangan",
    approvalStatus: "disetujui",
  });

  // ❌ TIDAK HADIR (TANPA KETERANGAN)
  const tidakHadirTanpaKeterangan = await Logbook.countDocuments({
    user: userId,
    status: "tidak_hadir_tanpa_keterangan",
    approvalStatus: "disetujui",
  });

  // ⛔ DITOLAK MENTOR (SEMUA STATUS)
  const ditolak = await Logbook.countDocuments({
    user: userId,
    approvalStatus: "ditolak",
  });

  res.json({
    total,
    hadir,
    tidakHadirDenganKeterangan,
    tidakHadirTanpaKeterangan,
    ditolak,
  });
};

/* ================= GET LOGBOOK BY DATE ================= */
export const getLogbookByDate = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const { date } = req.params;

    const logbook = await Logbook.findOne({
      user: userId,
      date,
    });

    if (!logbook) {
      return res.status(404).json({
        message: "Logbook tidak ditemukan",
      });
    }

    res.json({
      _id: logbook._id,
      status: logbook.status,
      judul: logbook.judul,
      pengalaman: logbook.pengalaman,
      kendala: logbook.kendala,
      keterangan: logbook.keterangan,
      files: logbook.files,
      pdfFile: logbook.pdfFile,
      approvedByMentor: logbook.approvedByMentor,
      mentorNote: logbook.mentorNote,
      revisionNote: logbook.revisionNote,
      approvalStatus: logbook.approvalStatus || "menunggu",
      approvedAt: logbook.approvedAt,
      revisionRequestedAt: logbook.revisionRequestedAt,
      isFinalized: logbook.isFinalized,
    });
  } catch (err) {
    console.error("[GET LOGBOOK BY DATE]", err);
    res.status(500).json({
      message: "Gagal mengambil detail logbook",
    });
  }
};

/* ===== GET LOGBOOK PESERTA (MENTOR) ===== */
export const getLogbookByPeserta = async (req: any, res: Response) => {
  try {
    const mentorId = req.user.id;
    const { userId } = req.params;

    // 🔥 VALIDASI: Pastikan userId valid
    if (
      !userId ||
      userId === "undefined" ||
      !mongoose.Types.ObjectId.isValid(userId)
    ) {
      return res.status(400).json({
        message: "User ID tidak valid",
      });
    }

    // Cari peserta untuk validasi
    const peserta = await User.findById(userId);
    if (!peserta) {
      return res.status(404).json({
        message: "Peserta tidak ditemukan",
      });
    }

    // 🔒 Pastikan peserta ini milik mentor (cocokkan userId maupun email case-insensitive)
    const valid = await verifyMentorOwnsPeserta(mentorId, {
      userId,
      email: peserta.email,
    });

    if (!valid) {
      return res.status(403).json({
        message: "Anda bukan mentor peserta ini",
      });
    }

    const logs = await Logbook.find({ user: userId }).sort({ date: -1 });

    res.json(logs);
  } catch (err) {
    res.status(500).json({ message: "Gagal mengambil logbook peserta" });
  }
};

/* ===== GET LOGBOOK PESERTA BY DATE - KASIH INFO FINAL ===== */
export const getLogbookPesertaByDate = async (req: any, res: Response) => {
  try {
    const mentorId = req.user.id;
    const { userId, date } = req.params;

    // Validasi
    if (!userId || userId === "undefined") {
      return res.status(400).json({
        message: "User ID tidak valid",
      });
    }

    // Cari peserta
    const peserta = await User.findById(userId);
    if (!peserta) {
      return res.status(404).json({
        message: "Peserta tidak ditemukan",
      });
    }

    // Validasi mentor (cocokkan userId maupun email case-insensitive)
    const valid = await verifyMentorOwnsPeserta(mentorId, {
      userId,
      email: peserta.email,
    });

    if (!valid) {
      return res.status(403).json({
        message: "Anda tidak berhak mengakses logbook peserta ini",
      });
    }

    // Cari logbook
    const logbook = await Logbook.findOne({
      user: userId,
      date,
    }).populate("approvedBy", "name email");

    if (!logbook) {
      return res.status(404).json({
        message: "Logbook tidak ditemukan",
      });
    }

    res.json({
      ...logbook.toObject(),
      canBeEdited:
        !logbook.isFinalized && logbook.approvalStatus === "menunggu",
    });
  } catch (err) {
    console.error("[GET LOGBOOK PESERTA BY DATE]", err);
    res.status(500).json({
      message: "Gagal mengambil logbook peserta",
    });
  }
};

/* ===== APPROVE LOGBOOK (MENTOR) - HANYA SEKALI ===== */
export const approveLogbook = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { approvalStatus, mentorNote } = req.body;
    const mentorId = (req as any).user.id;

    // Cari logbook
    const logbook = await Logbook.findById(id).populate("user", "name email");

    if (!logbook) {
      return res.status(404).json({ message: "Logbook tidak ditemukan" });
    }

    // 🔥 CEK 1: Apakah sudah difinalisasi (hanya sekali)
    if (logbook.isFinalized) {
      return res.status(400).json({
        message: "Logbook sudah diproses dan tidak dapat diubah lagi",
        currentStatus: logbook.approvalStatus,
        finalizedAt: logbook.finalizedAt,
      });
    }

    // 🔥 CEK 2: Apakah sudah ada status (selain menunggu)
    if (logbook.approvalStatus !== "menunggu") {
      return res.status(400).json({
        message: `Logbook sudah ${logbook.approvalStatus === "disetujui" ? "disetujui" : "ditolak"} sebelumnya`,
        currentStatus: logbook.approvalStatus,
        approvedAt: logbook.approvedAt,
      });
    }

    // 🔥 VALIDASI: Hanya mentor yang bisa approve logbook peserta bimbingannya
    const isMentorOfPeserta = await verifyMentorOwnsPeserta(mentorId, {
      userId: (logbook.user as any)?._id?.toString(),
      email: (logbook.user as any)?.email,
    });

    if (!isMentorOfPeserta) {
      return res.status(403).json({
        message: "Anda tidak berhak mengubah status logbook peserta ini",
      });
    }

    // 🔥 UPDATE STATUS DENGAN FINALIZATION
    logbook.approvalStatus = approvalStatus;
    logbook.mentorNote = mentorNote || "";
    logbook.approvedByMentor = approvalStatus === "disetujui";
    logbook.approvedAt = new Date();
    logbook.approvedBy = mentorId;

    // 🔥 TANDAI SUDAH FINAL (HANYA SEKALI)
    logbook.isFinalized = true;
    logbook.finalizedAt = new Date();

    await logbook.save();

    // Notifikasi ke Peserta
    createNotification({
      recipientId: (logbook.user as any)._id,
      title:
        approvalStatus === "disetujui"
          ? "Laporan Harian Disetujui"
          : "Laporan Harian Ditolak",
      message:
        approvalStatus === "disetujui"
          ? `Laporan harian Anda untuk tanggal ${logbook.date} telah disetujui oleh Mentor.`
          : `Laporan harian Anda untuk tanggal ${logbook.date} ditolak oleh Mentor${mentorNote ? `: "${mentorNote}"` : "."}`,
      type: approvalStatus === "disetujui" ? "success" : "alert",
      linkUrl: "/dashboard/peserta/isi-logbook",
    });

    // 🔥 RESPONSE
    const message =
      approvalStatus === "disetujui"
        ? "Logbook berhasil disetujui"
        : approvalStatus === "ditolak"
          ? "Logbook berhasil ditolak"
          : "Status logbook diubah";

    res.json({
      success: true,
      message,
      logbook: {
        ...logbook.toObject(),
        approvalStatus,
        approvedByMentor: logbook.approvedByMentor,
        mentorNote: logbook.mentorNote,
        isFinalized: true,
        finalizedAt: logbook.finalizedAt,
      },
    });
  } catch (err) {
    console.error("[APPROVE LOGBOOK]", err);
    res.status(500).json({
      success: false,
      message: "Gagal memproses logbook",
    });
  }
};

/* ===== GET LOGBOOK BY PESERTA EMAIL ===== */
export const getLogbookByPesertaByEmail = async (req: any, res: Response) => {
  try {
    const mentorId = req.user.id;
    const rawEmail = String(req.params.email || "").trim();

    if (!rawEmail) {
      return res.status(400).json({ message: "Email peserta diperlukan" });
    }

    const emailRegex = buildCaseInsensitiveEmailRegex(rawEmail);

    // Cari user dengan email case-insensitive terlebih dahulu
    const user = await User.findOne({ email: emailRegex }).select("_id email");

    // Validasi apakah mentor berhak melihat logbook peserta ini
    const ownsPeserta = await verifyMentorOwnsPeserta(mentorId, {
      userId: user?._id?.toString(),
      email: rawEmail,
    });

    if (!ownsPeserta) {
      return res.status(403).json({
        message: "Peserta bukan bimbingan Anda",
      });
    }

    if (!user) {
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    // ambil logbook berdasarkan user ID
    const logs = await Logbook.find({ user: user._id }).sort({ date: -1 });

    res.json(logs);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      message: "Gagal mengambil logbook peserta",
    });
  }
};

/* ===== GET FILLED DATES BY PESERTA (MENTOR) ===== */
export const getFilledDatesByPeserta = async (req: any, res: Response) => {
  try {
    const mentorId = req.user.id;
    const { userId } = req.params;

    // Cari user berdasarkan ID
    const peserta = await User.findById(userId);
    if (!peserta) {
      return res.status(404).json({
        message: "Peserta tidak ditemukan",
      });
    }

    // Validasi apakah mentor berhak melihat logbook peserta ini
    const valid = await verifyMentorOwnsPeserta(mentorId, {
      userId,
      email: peserta.email,
    });

    if (!valid) {
      return res.status(403).json({
        message: "Anda tidak berhak mengakses logbook peserta ini",
      });
    }

    // Ambil semua logbook peserta
    const logs = await Logbook.find({ user: userId }).select(
      "date status approvalStatus",
    );

    // Format data seperti yang diharapkan oleh Calendar component
    const result: Record<
      string,
      {
        status:
          | "hadir"
          | "tidak_hadir_keterangan"
          | "tidak_hadir_tanpa_keterangan";
        approvalStatus: "menunggu" | "disetujui" | "ditolak" | "revisi";
      }
    > = {};

    logs.forEach((l) => {
      result[l.date] = {
        status: l.status as
          | "hadir"
          | "tidak_hadir_keterangan"
          | "tidak_hadir_tanpa_keterangan",
        approvalStatus: l.approvalStatus as
          | "menunggu"
          | "disetujui"
          | "ditolak"
          | "revisi",
      };
    });

    res.json(result);
  } catch (err) {
    console.error("[GET FILLED DATES BY PESERTA]", err);
    res.status(500).json({
      message: "Gagal mengambil data kalender peserta",
    });
  }
};

/* ================= GET LOGBOOK DETAIL BY ID ================= */
export const getLogbookDetail = async (req: any, res: Response) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "ID logbook tidak valid" });
    }

    const logbook = await Logbook.findById(id);

    if (!logbook) {
      return res.status(404).json({ message: "Logbook tidak ditemukan" });
    }

    // Validasi akses
    if (
      req.user.role === "peserta" &&
      logbook.user.toString() !== req.user.id
    ) {
      return res.status(403).json({ message: "Akses ditolak" });
    }

    res.json({
      _id: logbook._id,
      status: logbook.status,
      judul: logbook.judul,
      pengalaman: logbook.pengalaman,
      kendala: logbook.kendala,
      keterangan: logbook.keterangan,
      files: logbook.files,
      pdfFile: logbook.pdfFile,
      approvedByMentor: logbook.approvedByMentor,
      mentorNote: logbook.mentorNote,
      revisionNote: logbook.revisionNote,
      approvalStatus: logbook.approvalStatus,
      approvedAt: logbook.approvedAt,
      revisionRequestedAt: logbook.revisionRequestedAt,
      isFinalized: logbook.isFinalized,
    });
  } catch (err) {
    console.error("[GET LOGBOOK DETAIL]", err);
    res.status(500).json({ message: "Gagal mengambil detail logbook" });
  }
};

/* ================= REQUEST REVISION (MENTOR) ================= */
export const requestRevision = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { revisionNote } = req.body;
    const mentorId = (req as any).user.id;

    if (!revisionNote?.trim()) {
      return res.status(400).json({
        message: "Catatan revisi wajib diisi",
      });
    }

    const logbook = await Logbook.findById(id).populate("user", "email");

    if (!logbook) {
      return res.status(404).json({ message: "Logbook tidak ditemukan" });
    }

    // Cek apakah sudah final
    if (logbook.isFinalized) {
      return res.status(400).json({
        message: "Logbook sudah final, tidak bisa direvisi",
      });
    }

    // Validasi mentor (cocokkan userId maupun email case-insensitive)
    const valid = await verifyMentorOwnsPeserta(mentorId, {
      userId: (logbook.user as any)?._id?.toString(),
      email: (logbook.user as any)?.email,
    });

    if (!valid) {
      return res.status(403).json({
        message: "Anda bukan mentor peserta ini",
      });
    }

    // 🔥 UPDATE STATUS REVISI
    logbook.approvalStatus = "revisi";
    logbook.revisionNote = revisionNote.trim();
    logbook.revisionRequestedAt = new Date();
    logbook.mentorNote = revisionNote.trim(); // Simpan juga di mentorNote untuk kompatibilitas
    logbook.isFinalized = false;
    logbook.approvedAt = null;

    await logbook.save();

    // Notifikasi ke Peserta
    createNotification({
      recipientId: (logbook.user as any)._id,
      title: "Revisi Logbook Diminta",
      message: `Mentor meminta revisi logbook tanggal ${logbook.date}: "${revisionNote.trim()}"`,
      type: "warning",
      linkUrl: "/dashboard/peserta/isi-logbook",
    });

    res.json({
      success: true,
      message: "Permintaan revisi berhasil dikirim ke peserta",
    });
  } catch (err) {
    console.error("[REQUEST REVISION]", err);
    res.status(500).json({
      message: "Gagal meminta revisi logbook",
    });
  }
};

/* ================= SUBMIT REVISION (PESERTA) ================= */
export const submitRevision = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;

    console.log("📥 Submit Revision - ID:", id);
    console.log("📥 User ID:", userId);
    console.log("📥 Request body:", req.body);
    console.log("📥 Files:", req.files);

    const logbook = await Logbook.findById(id);

    if (!logbook) {
      return res.status(404).json({
        message: "Logbook tidak ditemukan",
      });
    }

    // Validasi kepemilikan
    if (logbook.user.toString() !== userId) {
      return res.status(403).json({
        message: "Akses ditolak",
      });
    }

    // Validasi status
    if (logbook.approvalStatus !== "revisi") {
      return res.status(400).json({
        message: "Logbook bukan dalam status revisi",
        currentStatus: logbook.approvalStatus,
      });
    }

    // Proses file upload
    const uploaded = req.files as {
      files?: Express.Multer.File[];
      pdfFile?: Express.Multer.File[];
    };

    const newImages: string[] = [];
    let newPdfFile: string | undefined = undefined;

    uploaded?.files?.forEach((f) => {
      newImages.push(`uploads/logbook/image/${f.filename}`);
    });

    if (uploaded?.pdfFile?.[0]) {
      newPdfFile = `uploads/logbook/pdf/${uploaded.pdfFile[0].filename}`;
    }

    const oversizedImage = (uploaded?.files || []).find(
      (f) => f.size > 2 * 1024 * 1024,
    );
    if (oversizedImage) {
      newImages.forEach((p) => removeLogbookDiskFile(p));
      if (newPdfFile) removeLogbookDiskFile(newPdfFile);
      return res.status(400).json({
        message: "Ukuran masing-masing foto dokumentasi maksimal 2 MB",
      });
    }

    // 🔥 UPDATE SEMUA FIELD
    const updateData: any = {
      status: req.body.status || logbook.status,
      judul: req.body.judul || logbook.judul,
      pengalaman: req.body.pengalaman || logbook.pengalaman,
      kendala: req.body.kendala || logbook.kendala,
      keterangan: req.body.keterangan || logbook.keterangan,
      approvalStatus: "menunggu",
      mentorNote: "",
      revisionNote: "",
      revisionRequestedAt: null,
      isFinalized: false,
      approvedAt: null,
    };

    // Resolve files: dipertahankan + baru (hapus yang dibuang)
    const fileResolution = resolveRevisionFilesUpdate(
      logbook.files || [],
      req.body.existingFiles,
      newImages,
    );
    if (!fileResolution.ok) {
      newImages.forEach((p) => removeLogbookDiskFile(p));
      if (newPdfFile) removeLogbookDiskFile(newPdfFile);
      return res.status(400).json({ message: fileResolution.message });
    }

    if (fileResolution.hasChange) {
      updateData.files = fileResolution.nextFiles;
    }

    const oldPdfFile = logbook.pdfFile;
    if (newPdfFile) {
      updateData.pdfFile = newPdfFile;
    }

    await Logbook.findByIdAndUpdate(id, updateData, { new: true });

    fileResolution.removedFiles.forEach((p) => removeLogbookDiskFile(p));
    if (newPdfFile && oldPdfFile && oldPdfFile !== newPdfFile) {
      removeLogbookDiskFile(oldPdfFile);
    }

    res.json({
      success: true,
      message: "Revisi berhasil dikirim ke mentor",
    });
  } catch (err) {
    console.error("[SUBMIT REVISION]", err);
    res.status(500).json({
      message: "Gagal mengirim revisi",
    });
  }
};
