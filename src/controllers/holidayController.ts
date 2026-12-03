import { Response } from "express";
import Holiday, { HolidayType } from "../models/Holiday";
import { AuthRequest } from "../middlewares/auth.middleware";
import {
  ensureDefaultHolidaysSeeded,
  isHolidayWib,
  syncHolidaysForYear,
} from "../services/holidayService";

const VALID_TYPES: HolidayType[] = [
  "libur_nasional",
  "cuti_bersama",
  "khusus",
  "hari_masuk",
  "wfh",
];

function expandIsoDateRange(startIso: string, endIso: string): string[] {
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  const dayMs = 24 * 60 * 60 * 1000;
  const result: string[] = [];
  for (let t = startMs; t <= endMs && result.length <= 95; t += dayMs) {
    const d = new Date(t);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    result.push(`${yyyy}-${mm}-${dd}`);
  }
  return result;
}

function getTodayIsoWib(): string {
  return new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Jakarta",
  });
}

export const getHolidays = async (req: AuthRequest, res: Response) => {
  try {
    const yearStr = String(req.query.year || "").trim();
    const targetYear = /^\d{4}$/.test(yearStr) ? Number(yearStr) : undefined;
    await ensureDefaultHolidaysSeeded(targetYear);

    const filter = targetYear
      ? { date: { $regex: `^${targetYear}-` } }
      : {};

    const holidays = await Holiday.find(filter).sort({ date: 1 }).lean();
    return res.json({
      success: true,
      data: holidays,
    });
  } catch (err) {
    console.error("[GET HOLIDAYS ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal memuat daftar hari libur",
    });
  }
};

export const checkTodayHoliday = async (req: AuthRequest, res: Response) => {
  try {
    await ensureDefaultHolidaysSeeded();
    const dateIso = String(req.query.date || "").trim() || getTodayIsoWib();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
      return res.status(400).json({ message: "Format tanggal harus YYYY-MM-DD" });
    }
    const status = await isHolidayWib(dateIso);
    return res.json({
      date: dateIso,
      ...status,
    });
  } catch (err) {
    console.error("[CHECK HOLIDAY ERROR]", err);
    return res.status(500).json({ message: "Gagal mengecek status hari libur" });
  }
};

export const upsertHoliday = async (req: AuthRequest, res: Response) => {
  try {
    const date = String(req.body?.date || req.body?.startDate || "").trim();
    const rawEndDate = String(req.body?.endDate || "").trim();
    const endDate = rawEndDate || date;
    const name = String(req.body?.name || "").trim();
    const rawType = String(req.body?.type || "khusus").trim() as HolidayType;
    const skipWeekendsAndHolidays = Boolean(req.body?.skipWeekendsAndHolidays);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        message: "Format tanggal wajib YYYY-MM-DD",
      });
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return res.status(400).json({
        message: "Format tanggal selesai wajib YYYY-MM-DD",
      });
    }

    if (endDate < date) {
      return res.status(400).json({
        message: "Tanggal selesai harus sama atau setelah tanggal mulai",
      });
    }

    if (!name) {
      return res.status(400).json({
        message: "Keterangan pengaturan tanggal wajib diisi",
      });
    }

    const type: HolidayType = VALID_TYPES.includes(rawType)
      ? rawType
      : "khusus";

    const allDates = expandIsoDateRange(date, endDate);
    if (allDates.length > 90) {
      return res.status(400).json({
        message: "Rentang tanggal maksimal 90 hari dalam satu kali simpan",
      });
    }

    const isRange = allDates.length > 1;
    const existingDocs = await Holiday.find({ date: { $in: allDates } }).lean<any[]>();
    const existingByDate = new Map<string, any>(
      existingDocs.map((doc) => [String(doc.date), doc]),
    );

    const targetDates: string[] = [];
    let skippedCount = 0;

    for (const d of allDates) {
      if (isRange && skipWeekendsAndHolidays) {
        const [yy, mm, dd] = d.split("-").map(Number);
        const dow = new Date(Date.UTC(yy, mm - 1, dd)).getUTCDay();
        const existingDoc = existingByDate.get(d);
        const isNationalOrCuti =
          existingDoc &&
          (existingDoc.type === "libur_nasional" ||
            existingDoc.type === "cuti_bersama");
        if (dow === 0 || dow === 6 || isNationalOrCuti) {
          skippedCount += 1;
          continue;
        }
      }
      targetDates.push(d);
    }

    if (targetDates.length === 0) {
      return res.status(400).json({
        message:
          "Semua tanggal pada rentang yang dipilih merupakan akhir pekan atau hari libur nasional.",
      });
    }

    const savedList = [];
    for (const d of targetDates) {
      const existing = existingByDate.get(d);
      const preservedOriginalType =
        type === "hari_masuk" || type === "wfh"
          ? existing?.originalType ||
            (existing?.type === "libur_nasional" ||
            existing?.type === "cuti_bersama"
              ? existing.type
              : null)
          : null;

      const saved = await Holiday.findOneAndUpdate(
        { date: d },
        {
          $set: {
            date: d,
            name,
            type,
            originalType: preservedOriginalType,
            source: "manual",
            createdBy: req.user?.id || null,
          },
        },
        { upsert: true, new: true },
      );
      savedList.push(saved);
    }

    const categoryLabel =
      type === "wfh"
        ? "Hari Kerja WFH"
        : type === "hari_masuk"
          ? "Hari Kerja (Tetap Masuk)"
          : type === "cuti_bersama"
            ? "Cuti Bersama"
            : "Libur Khusus";

    const message = isRange
      ? `${savedList.length} tanggal berhasil disimpan sebagai ${categoryLabel}${skippedCount > 0 ? ` (${skippedCount} akhir pekan/libur nasional dilewati)` : ""}`
      : type === "wfh"
        ? "Tanggal berhasil dijadwalkan sebagai Hari Kerja WFH"
        : type === "hari_masuk"
          ? "Tanggal berhasil dibuka sebagai hari kerja (tetap masuk)"
          : "Hari libur khusus berhasil disimpan";

    return res.status(200).json({
      success: true,
      count: savedList.length,
      skippedCount,
      message,
      data: isRange ? savedList : savedList[0],
    });
  } catch (err) {
    console.error("[UPSERT HOLIDAY ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal menyimpan pengaturan tanggal",
    });
  }
};

export const deleteHoliday = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const deleted = await Holiday.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ message: "Data hari libur tidak ditemukan" });
    }

    return res.json({
      success: true,
      message: "Hari libur berhasil dihapus",
    });
  } catch (err) {
    console.error("[DELETE HOLIDAY ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal menghapus hari libur",
    });
  }
};

export const toggleHolidayWorkday = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const { id } = req.params;
    const doc = await Holiday.findById(id);
    if (!doc) {
      return res
        .status(404)
        .json({ message: "Data hari libur tidak ditemukan" });
    }

    if (doc.type === "hari_masuk") {
      if (doc.originalType === "libur_nasional" || doc.originalType === "cuti_bersama") {
        doc.type = doc.originalType;
        doc.source = "auto";
        doc.originalType = null;
        await doc.save();
        return res.json({
          success: true,
          message: "Tanggal berhasil dikembalikan menjadi hari libur",
          data: doc,
        });
      }

      await Holiday.findByIdAndDelete(id);
      return res.json({
        success: true,
        message: "Pengaturan hari kerja khusus berhasil dihapus",
      });
    }

    if (doc.type === "libur_nasional" || doc.type === "cuti_bersama") {
      doc.originalType = doc.type;
    }
    doc.type = "hari_masuk";
    doc.source = "manual";
    doc.createdBy = (req.user?.id as any) || null;
    await doc.save();

    return res.json({
      success: true,
      message: `${doc.name || doc.date} dibuka sebagai hari kerja (tetap masuk)`,
      data: doc,
    });
  } catch (err) {
    console.error("[TOGGLE HOLIDAY WORKDAY ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal mengubah status hari masuk",
    });
  }
};

export const restoreDefaultHolidays2026 = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const rawYear = String(req.query?.year || req.body?.year || "").trim();
    const fallbackYear = Number(getTodayIsoWib().slice(0, 4));
    const targetYear = /^\d{4}$/.test(rawYear) ? Number(rawYear) : fallbackYear;

    const result = await syncHolidaysForYear(targetYear, true);
    return res.json({
      success: true,
      message:
        result.source === "google_calendar"
          ? `${result.synced} hari libur kalender Indonesia tahun ${targetYear} berhasil disinkronkan.`
          : `Kalender lokal tahun ${targetYear} diperbarui (${result.synced} entri baru).`,
      ...result,
    });
  } catch (err) {
    console.error("[SYNC HOLIDAYS ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal menyinkronkan libur nasional dari kalender",
    });
  }
};
