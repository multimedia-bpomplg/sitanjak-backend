import { Response } from "express";
import fs from "fs";
import path from "path";
import Absensi from "../models/Absensi";
import AttendanceTolerance from "../models/AttendanceTolerance";
import Pendaftaran from "../models/pendaftaran";
import User from "../models/User";
import Logbook from "../models/Logbook";
import IzinUnlock from "../models/IzinUnlock";
import {
  getAbsensiEffectiveDate,
  getFirstInternshipWorkdayIso,
  getHMinus3CutoffIso,
  getFullInternshipWorkdaysUntilHMinus3,
} from "../utils/absensiScoring";
import {
  ensureDefaultHolidaysSeeded,
  getHolidayConfigSets,
  isHolidayWib,
} from "../services/holidayService";
import { resolveManageScope } from "../utils/roleScope";
import { isMatchingMentorFormasi } from "../utils/formasiMentor";
import { normalizePengujianSubBagian } from "../utils/unitScope";

/* ================= CONSTANTS ================= */

// Koordinat Kantor Balai Besar POM di Palembang (Jl. Pangeran Ratu, 5 Ulu, Seberang Ulu I, Palembang)
const BBPOM_PALEMBANG_COORD = {
  lat: -3.0220638,
  lng: 104.7736571,
  radiusMeters: 200,
};

/* ================= HELPERS ================= */

function getNowWIB(): Date {
  return new Date(
    new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" }),
  );
}

function toWibDate(d: Date | string): Date {
  const base = d instanceof Date ? d : new Date(d);
  return new Date(base.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatTimeWIB(d: Date): string {
  return (
    d
      .toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      })
      .replace(/:/g, ".") + " WIB"
  );
}

function parseDateIso(raw?: string): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return null;
  return toIsoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate()));
}

function isPastAttendanceCutoffWib(nowWib: Date): boolean {
  const currentSec =
    nowWib.getHours() * 3600 + nowWib.getMinutes() * 60 + nowWib.getSeconds();
  return currentSec > 23 * 3600; // lewat 23.00.00 WIB
}

function shiftIsoDate(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  return toIsoDate(new Date(y, m - 1, d + deltaDays));
}

function getExpectedWorkdays(
  startIso: string | null,
  endIso: string | null,
  cutoffEndIso: string,
  holidayDates?: Set<string>,
  overrideWorkdays?: Set<string>,
): Set<string> {
  const result = new Set<string>();
  if (!startIso) return result;

  const effectiveEnd = endIso && endIso < cutoffEndIso ? endIso : cutoffEndIso;
  if (effectiveEnd < startIso) return result;

  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = effectiveEnd.split("-").map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const last = new Date(ey, em - 1, ed);

  let guard = 0;
  while (cur <= last && guard < 400) {
    const day = cur.getDay();
    const iso = toIsoDate(cur);
    const isRegularWorkday = day !== 0 && day !== 6 && !holidayDates?.has(iso);
    if (isRegularWorkday || overrideWorkdays?.has(iso)) {
      result.add(iso);
    }
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return result;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function removeUploadedFile(relativePath?: string) {
  if (!relativePath) return;
  try {
    const fullPath = path.join(process.cwd(), relativePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn("Gagal menghapus file absensi lama:", err);
  }
}

function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

function scoreByDiffMinutes(minutes: number): number {
  if (minutes <= 0) return 100;
  if (minutes <= 30) return 90;
  if (minutes <= 60) return 80;
  if (minutes <= 120) return 65;
  if (minutes <= 180) return 50;
  return 25;
}

function parseLimitTimeSeconds(
  limitTime = "08:00",
  defaultSeconds = 8 * 3600,
): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(limitTime || "").trim());
  if (!m) return defaultSeconds;
  return Number(m[1]) * 3600 + Number(m[2]) * 60;
}

function evaluateCheckInTime(nowWib: Date, checkInLimitTime = "08:00") {
  const currentSec =
    nowWib.getHours() * 3600 + nowWib.getMinutes() * 60 + nowWib.getSeconds();
  const limitSec = parseLimitTimeSeconds(checkInLimitTime, 8 * 3600);
  const diffSec = currentSec - limitSec;
  const formattedLimit = checkInLimitTime.replace(":", ".");
  const hasTolerance = checkInLimitTime !== "08:00";

  if (diffSec <= 0) {
    return {
      timeStatus: "on_time" as const,
      timeStatusLabel: hasTolerance
        ? `Tepat Waktu (Toleransi ${formattedLimit} WIB)`
        : "Tepat Waktu",
      diffMinutes: 0,
      score: 100,
    };
  }

  const lateMinutes = Math.ceil(diffSec / 60);
  const score = scoreByDiffMinutes(lateMinutes);
  return {
    timeStatus: "late" as const,
    timeStatusLabel: hasTolerance
      ? `Terlambat (> ${formattedLimit})`
      : "Terlambat (> 08.00)",
    diffMinutes: lateMinutes,
    score,
  };
}

async function recalculateAbsensiDateWithTolerance(
  dateIso: string,
  checkInLimitTime = "08:00",
): Promise<number> {
  const records = await Absensi.find({
    date: dateIso,
    attendanceMode: { $ne: "izin" },
    checkIn: { $exists: true },
  });

  let updatedCount = 0;
  for (const rec of records) {
    // Jangan timpa catatan yang sudah dikoreksi manual oleh Mentor
    if (rec.koreksiNote || !rec.checkIn?.time) continue;

    const entryWib = toWibDate(rec.checkIn.time);
    const evaluated = evaluateCheckInTime(entryWib, checkInLimitTime);

    rec.checkIn.timeStatus = evaluated.timeStatus;
    rec.checkIn.timeStatusLabel = evaluated.timeStatusLabel;
    rec.checkIn.diffMinutes = evaluated.diffMinutes;
    rec.checkIn.score = evaluated.score;

    const outScore = rec.checkOut?.score ?? 0;
    rec.dailyScore = rec.checkOut
      ? Math.round((evaluated.score + outScore) / 2)
      : Math.round(evaluated.score / 2);

    await rec.save();
    updatedCount += 1;
  }

  return updatedCount;
}

function evaluateCheckOutTime(nowWib: Date, hasNote: boolean) {
  const currentSec =
    nowWib.getHours() * 3600 + nowWib.getMinutes() * 60 + nowWib.getSeconds();
  const limitSec = 16 * 3600; // 16.00.00 WIB
  const diffSec = limitSec - currentSec;

  if (diffSec <= 0) {
    return {
      timeStatus: "on_time" as const,
      timeStatusLabel: "Pulang Tepat Waktu",
      diffMinutes: 0,
      score: 100,
    };
  }

  if (hasNote) {
    return {
      timeStatus: "on_time_note" as const,
      timeStatusLabel: "Tepat Waktu (Dengan Keterangan)",
      diffMinutes: 0,
      score: 100,
    };
  }

  const earlyMinutes = Math.ceil(diffSec / 60);
  const score = scoreByDiffMinutes(earlyMinutes);
  return {
    timeStatus: "early_no_note" as const,
    timeStatusLabel: "Pulang Tidak Tepat Waktu",
    diffMinutes: earlyMinutes,
    score,
  };
}

function normalizeLegacyEntry(
  type: "checkIn" | "checkOut",
  rawEntry: any,
  hasKoreksi: boolean,
) {
  if (!rawEntry) return null;
  const entry =
    typeof rawEntry.toObject === "function" ? rawEntry.toObject() : { ...rawEntry };

  // Data absen yang dibuat sebelum fitur skoring tidak menyimpan diffMinutes/score di DB,
  // sehingga Mongoose memberi default (diffMinutes=0, score=100) meski timeStatus terlambat/pulang awal.
  const needsBackfill =
    !hasKoreksi &&
    entry.time &&
    ((type === "checkIn" &&
      entry.timeStatus === "late" &&
      (entry.diffMinutes === 0 || entry.score === 100)) ||
      (type === "checkOut" &&
        entry.timeStatus === "early_no_note" &&
        (entry.diffMinutes === 0 || entry.score === 100)));

  if (needsBackfill) {
    const entryWib = toWibDate(entry.time);
    const evaluated =
      type === "checkIn"
        ? evaluateCheckInTime(entryWib)
        : evaluateCheckOutTime(entryWib, Boolean(entry.keterangan));

    entry.timeStatus = evaluated.timeStatus;
    entry.timeStatusLabel = evaluated.timeStatusLabel;
    entry.diffMinutes = evaluated.diffMinutes;
    entry.score = evaluated.score;
  }

  return entry;
}

async function validateActiveInternship(
  userId: string,
  email: string,
  todayIso: string,
): Promise<
  | {
      valid: true;
      peserta: any;
    }
  | {
      valid: false;
      statusCode: number;
      message: string;
    }
> {
  const emailRegex = new RegExp(`^${escapeRegex(email)}$`, "i");

  const pendaftaran = await Pendaftaran.findOne({
    status: "Disetujui",
    $or: [{ "peserta.user": userId }, { "peserta.email": emailRegex }],
  }).sort({ createdAt: -1 });

  if (!pendaftaran) {
    return {
      valid: false,
      statusCode: 403,
      message:
        "Anda belum terdaftar sebagai peserta magang aktif yang disetujui.",
    };
  }

  const peserta = pendaftaran.peserta.find(
    (p: any) =>
      p.user?.toString() === userId ||
      p.email?.toLowerCase() === email.toLowerCase(),
  );

  if (!peserta) {
    return {
      valid: false,
      statusCode: 403,
      message: "Data peserta magang untuk akun ini tidak ditemukan.",
    };
  }

  if (
    peserta.statusMagang === "Selesai Magang" ||
    peserta.statusMagang === "Tidak Magang"
  ) {
    return {
      valid: false,
      statusCode: 403,
      message:
        "Masa magang Anda sudah selesai atau tidak aktif. Fitur absensi ditutup.",
    };
  }

  const startIso = parseDateIso(peserta.tanggalMulaiMagang);
  const endIso = parseDateIso(peserta.tanggalSelesaiMagang);

  if (startIso && todayIso < startIso) {
    return {
      valid: false,
      statusCode: 403,
      message:
        "Periode magang Anda belum dimulai. Absensi hanya tersedia selama masa magang aktif.",
    };
  }

  if (endIso && todayIso > endIso) {
    return {
      valid: false,
      statusCode: 403,
      message:
        "Masa magang Anda telah berakhir. Absensi baru sudah tidak tersedia.",
    };
  }

  return { valid: true, peserta };
}

/* ================= CONTROLLERS ================= */

// GET /api/absensi/today
export const getTodayAbsensi = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const email = String(req.user.email || "").trim().toLowerCase();
    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);

    await ensureDefaultHolidaysSeeded();

    const emailRegex = email
      ? new RegExp(`^${escapeRegex(email)}$`, "i")
      : null;

    const [
      record,
      logbookExists,
      holidayStatus,
      activeTolerance,
      holidayConfig,
      pendaftaran,
    ] = await Promise.all([
      Absensi.findOne({
        user: userId,
        date: todayIso,
      }),
      Logbook.exists({ user: userId, date: todayIso }),
      isHolidayWib(todayIso),
      AttendanceTolerance.findOne({ date: todayIso }).lean(),
      getHolidayConfigSets(),
      Pendaftaran.findOne({
        status: "Disetujui",
        $or: [
          { "peserta.user": userId },
          ...(emailRegex ? [{ "peserta.email": emailRegex }] : []),
        ],
      })
        .sort({ createdAt: -1 })
        .select("peserta.user peserta.email peserta.tanggalMulaiMagang peserta.tanggalSelesaiMagang peserta.statusMagang")
        .lean(),
    ]);

    const peserta = (pendaftaran as any)?.peserta?.find(
      (p: any) =>
        p.user?.toString() === userId ||
        (email && p.email?.toLowerCase() === email),
    );
    const firstWorkdayIso =
      peserta && peserta.statusMagang !== "Tidak Magang"
        ? getFirstInternshipWorkdayIso(
            peserta.tanggalMulaiMagang,
            peserta.tanggalSelesaiMagang,
            holidayConfig.holidayDates,
            holidayConfig.overrideWorkdays,
          )
        : null;
    const isFirstWorkday = Boolean(firstWorkdayIso && todayIso === firstWorkdayIso);

    return res.json({
      date: todayIso,
      absensi: record || null,
      hasLogbookToday: Boolean(logbookExists),
      isHoliday: holidayStatus.isHoliday,
      isWorkdayOverride: Boolean(holidayStatus.isWorkdayOverride),
      isWfhDay: Boolean(holidayStatus.isWfhDay),
      holidayReason: holidayStatus.reason || null,
      wfhReason: holidayStatus.isWfhDay
        ? holidayStatus.reason || "Hari Kerja WFH"
        : null,
      isFirstWorkday,
      firstWorkdayIso,
      tolerance: activeTolerance
        ? {
            date: (activeTolerance as any).date,
            checkInLimitTime: (activeTolerance as any).checkInLimitTime,
            reason: (activeTolerance as any).reason,
          }
        : null,
    });
  } catch (err) {
    console.error("[GET TODAY ABSENSI ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat data absensi hari ini" });
  }
};

// GET /api/absensi/riwayat
export const getRiwayatAbsensi = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const records = await Absensi.find({ user: userId })
      .sort({ date: -1 })
      .limit(365);

    return res.json(records);
  } catch (err) {
    console.error("[GET RIWAYAT ABSENSI ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat riwayat absensi peserta" });
  }
};

// GET /api/absensi/summary
export const getAbsensiSummary = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const email = (req.user.email || "").toLowerCase();
    const records = await Absensi.find({ user: userId });

    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);
    const cutoffEndIso = isPastAttendanceCutoffWib(nowWib)
      ? todayIso
      : shiftIsoDate(todayIso, -1);

    const emailRegex = email ? new RegExp(`^${escapeRegex(email)}$`, "i") : null;
    const pendaftaran = await Pendaftaran.findOne({
      status: "Disetujui",
      $or: [
        { "peserta.user": userId },
        ...(emailRegex ? [{ "peserta.email": emailRegex }] : []),
      ],
    }).sort({ createdAt: -1 });

    const peserta = pendaftaran?.peserta.find(
      (p: any) =>
        p.user?.toString() === userId ||
        (email && p.email?.toLowerCase() === email),
    );

    const { holidayDates, overrideWorkdays } = await getHolidayConfigSets();
    const effectiveDate = getAbsensiEffectiveDate();

    const { startIso: magangStartIso, cutoffEndIso: hMinus3Iso } =
      getHMinus3CutoffIso(
        peserta?.tanggalMulaiMagang,
        peserta?.tanggalSelesaiMagang,
      );
    const expectedDates =
      peserta && peserta.statusMagang !== "Tidak Magang"
        ? getFullInternshipWorkdaysUntilHMinus3(
            peserta.tanggalMulaiMagang,
            peserta.tanggalSelesaiMagang,
            holidayDates,
            overrideWorkdays,
          )
        : new Set<string>();
    const firstWorkdayIso =
      peserta && peserta.statusMagang !== "Tidak Magang"
        ? getFirstInternshipWorkdayIso(
            peserta.tanggalMulaiMagang,
            peserta.tanggalSelesaiMagang,
            holidayDates,
            overrideWorkdays,
          )
        : null;

    const attendedDates = new Set<string>();
    let sumDaily = 0;
    let sumIn = 0;
    let countIn = 0;
    let sumOut = 0;
    let countOut = 0;

    for (const r of records) {
      if (!r.date) continue;
      if (magangStartIso && r.date < magangStartIso) continue;
      if (hMinus3Iso && r.date > hMinus3Iso) continue;
      if (expectedDates.size > 0 && !expectedDates.has(r.date)) continue;
      if (effectiveDate && expectedDates.size > 0 && r.date < effectiveDate) {
        continue;
      }
      if (firstWorkdayIso && expectedDates.size > 0 && r.date === firstWorkdayIso) {
        continue;
      }

      attendedDates.add(r.date);
      if (r.attendanceMode === "izin") {
        sumDaily += 100;
        continue;
      }

      const hasKoreksi = Boolean(r.koreksiNote);
      const normIn = normalizeLegacyEntry("checkIn", r.checkIn, hasKoreksi);
      const normOut = normalizeLegacyEntry("checkOut", r.checkOut, hasKoreksi);
      const inScore = normIn?.score ?? 0;
      const outScore = normOut?.score ?? 0;
      const daily =
        hasKoreksi && typeof r.dailyScore === "number" && r.dailyScore > 0
          ? r.dailyScore
          : normOut
            ? Math.round((inScore + outScore) / 2)
            : Math.round(inScore / 2);

      sumDaily += daily;
      if (normIn) {
        sumIn += inScore;
        countIn++;
      }
      if (normOut) {
        sumOut += outScore;
        countOut++;
      }
    }

    let missedDays = 0;
    let preFeatureDays = 0;
    let firstDayAmnestyDays = 0;
    for (const d of expectedDates) {
      if (effectiveDate && d < effectiveDate) {
        preFeatureDays++;
        sumDaily += 100;
        sumIn += 100;
        countIn++;
        sumOut += 100;
        countOut++;
        continue;
      }
      if (firstWorkdayIso && d === firstWorkdayIso) {
        firstDayAmnestyDays++;
        sumDaily += 100;
        sumIn += 100;
        countIn++;
        sumOut += 100;
        countOut++;
        continue;
      }
      if (!attendedDates.has(d)) {
        missedDays++;
      }
    }

    const totalDays =
      attendedDates.size + preFeatureDays + firstDayAmnestyDays;
    const effectiveTotalDays = totalDays + missedDays;

    return res.json({
      totalDays,
      preFeatureDays,
      firstDayAmnestyDays,
      firstWorkdayIso,
      missedDays,
      effectiveTotalDays,
      averageScore:
        effectiveTotalDays > 0 ? Math.round(sumDaily / effectiveTotalDays) : 0,
      averageCheckInScore:
        countIn + missedDays > 0
          ? Math.round(sumIn / (countIn + missedDays))
          : 0,
      averageCheckOutScore:
        countOut + missedDays > 0
          ? Math.round(sumOut / (countOut + missedDays))
          : 0,
    });
  } catch (err) {
    console.error("[GET SUMMARY ABSENSI ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat ringkasan nilai absensi" });
  }
};

// POST /api/absensi/check-in
export const submitCheckIn = async (req: any, res: Response) => {
  const uploadedFile = req.file as Express.Multer.File | undefined;
  const newPhotoPath = uploadedFile
    ? `uploads/absensi/${uploadedFile.filename}`
    : undefined;

  try {
    const userId = req.user.id;
    const email = req.user.email;
    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);

    // 1. Wajib peserta magang aktif
    const activeCheck = await validateActiveInternship(userId, email, todayIso);
    if (!activeCheck.valid) {
      removeUploadedFile(newPhotoPath);
      return res
        .status(activeCheck.statusCode)
        .json({ message: activeCheck.message });
    }

    // 1a. Hari libur (akhir pekan / libur nasional) tidak perlu absensi
    await ensureDefaultHolidaysSeeded();
    const holidayStatus = await isHolidayWib(todayIso);
    if (holidayStatus.isHoliday) {
      removeUploadedFile(newPhotoPath);
      return res.status(403).json({
        message: `Hari ini (${holidayStatus.reason || "Hari Libur"}) merupakan jadwal libur. Anda tidak perlu melakukan absensi.`,
      });
    }

    // 1b. Kunci setelah pukul 23.00 WIB
    if (isPastAttendanceCutoffWib(nowWib)) {
      removeUploadedFile(newPhotoPath);
      return res.status(403).json({
        message:
          "Batas waktu pengisian absensi hari ini hingga pukul 23.00 WIB telah berakhir. Hari ini dihitung tidak hadir (0%).",
      });
    }

    // 2. Validasi foto wajah wajib ada
    if (!newPhotoPath) {
      return res.status(400).json({
        message: "Foto wajah wajib diambil terlebih dahulu.",
      });
    }

    // 2b. Validasi mode absensi (masuk / wfh)
    const rawMode = String(req.body.attendanceMode || "masuk")
      .trim()
      .toLowerCase();
    if (rawMode !== "masuk" && rawMode !== "wfh") {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Mode absensi Check-In harus berupa 'masuk' atau 'wfh'.",
      });
    }
    const attendanceMode: "masuk" | "wfh" = rawMode;

    // 3. Validasi koordinat lokasi
    const lat = Number(req.body.lat);
    const lng = Number(req.body.lng);
    const accuracy = Math.round(Number(req.body.accuracy) || 15);
    const address = String(req.body.address || `Koordinat ${lat}, ${lng}`).trim();

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Koordinat lokasi GPS tidak valid atau belum terkunci.",
      });
    }

    // 4. Cek apakah sudah Izin atau Check-In hari ini
    const existing = await Absensi.findOne({ user: userId, date: todayIso });
    if (existing?.attendanceMode === "izin") {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Hari ini Anda sudah tercatat Izin sehingga tidak perlu Check-In.",
      });
    }
    if (existing?.checkIn) {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Anda sudah melakukan Absen Pagi (Check-In) hari ini.",
      });
    }

    // 5. Hitung jarak ke kantor BBPOM Palembang & evaluasi jam server WIB
    const distanceMeters = calculateDistanceMeters(
      lat,
      lng,
      BBPOM_PALEMBANG_COORD.lat,
      BBPOM_PALEMBANG_COORD.lng,
    );
    const isInsideBpom =
      distanceMeters <= BBPOM_PALEMBANG_COORD.radiusMeters;

    if (attendanceMode === "masuk" && !isInsideBpom) {
      removeUploadedFile(newPhotoPath);
      return res.status(403).json({
        message: `Lokasi Anda berada di luar area kantor BBPOM Palembang (${distanceMeters} m dari titik kantor, batas ${BBPOM_PALEMBANG_COORD.radiusMeters} m). Absen Masuk hanya dapat dilakukan di dalam area kantor BBPOM.`,
      });
    }

    const [activeTolerance, holidayConfig] = await Promise.all([
      AttendanceTolerance.findOne({ date: todayIso }).lean(),
      getHolidayConfigSets(),
    ]);
    const firstWorkdayIso = getFirstInternshipWorkdayIso(
      activeCheck.peserta?.tanggalMulaiMagang,
      activeCheck.peserta?.tanggalSelesaiMagang,
      holidayConfig.holidayDates,
      holidayConfig.overrideWorkdays,
    );
    const isFirstWorkday = Boolean(
      firstWorkdayIso && todayIso === firstWorkdayIso,
    );

    const rawEval = evaluateCheckInTime(
      nowWib,
      (activeTolerance as any)?.checkInLimitTime || "08:00",
    );
    const timeStatus = isFirstWorkday ? "on_time" : rawEval.timeStatus;
    const timeStatusLabel = isFirstWorkday
      ? "Hari Pertama Magang (Pemutihan 100%)"
      : rawEval.timeStatusLabel;
    const diffMinutes = rawEval.diffMinutes;
    const score = isFirstWorkday ? 100 : rawEval.score;

    const checkInEntry = {
      time: new Date(),
      timeWIB: formatTimeWIB(nowWib),
      photoPath: newPhotoPath,
      location: {
        lat,
        lng,
        accuracy,
        address,
        distanceMeters,
        isInsideBpom,
      },
      timeStatus,
      timeStatusLabel,
      diffMinutes,
      score,
      attemptCount: 1,
    };

    const dailyScore = isFirstWorkday ? 100 : Math.round(score / 2);

    const saved = await Absensi.findOneAndUpdate(
      { user: userId, date: todayIso },
      {
        $set: {
          user: userId,
          email: email.toLowerCase(),
          date: todayIso,
          attendanceMode,
          checkIn: checkInEntry,
          dailyScore,
        },
      },
      { upsert: true, new: true },
    );

    return res.status(201).json({
      success: true,
      message: `Absen Pagi${attendanceMode === "wfh" ? " (WFH)" : ""} berhasil dicatat (${timeStatusLabel})`,
      absensi: saved,
    });
  } catch (err) {
    removeUploadedFile(newPhotoPath);
    console.error("[CHECK-IN ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal menyimpan Absen Pagi (Check-In)" });
  }
};

// POST /api/absensi/check-out
export const submitCheckOut = async (req: any, res: Response) => {
  const uploadedFile = req.file as Express.Multer.File | undefined;
  const newPhotoPath = uploadedFile
    ? `uploads/absensi/${uploadedFile.filename}`
    : undefined;

  try {
    const userId = req.user.id;
    const email = req.user.email;
    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);

    // 1. Wajib peserta magang aktif
    const activeCheck = await validateActiveInternship(userId, email, todayIso);
    if (!activeCheck.valid) {
      removeUploadedFile(newPhotoPath);
      return res
        .status(activeCheck.statusCode)
        .json({ message: activeCheck.message });
    }

    // 1a. Hari libur (akhir pekan / libur nasional) tidak perlu absensi
    await ensureDefaultHolidaysSeeded();
    const holidayStatus = await isHolidayWib(todayIso);
    if (holidayStatus.isHoliday) {
      removeUploadedFile(newPhotoPath);
      return res.status(403).json({
        message: `Hari ini (${holidayStatus.reason || "Hari Libur"}) merupakan jadwal libur. Anda tidak perlu melakukan absensi.`,
      });
    }

    // 1b. Kunci setelah pukul 23.00 WIB
    if (isPastAttendanceCutoffWib(nowWib)) {
      removeUploadedFile(newPhotoPath);
      return res.status(403).json({
        message:
          "Batas waktu pengisian absensi hari ini hingga pukul 23.00 WIB telah berakhir.",
      });
    }

    // 2. Validasi foto wajah
    if (!newPhotoPath) {
      return res.status(400).json({
        message: "Foto wajah wajib diambil terlebih dahulu.",
      });
    }

    // 3. Wajib sudah Check-In hari ini dan bukan status Izin
    const existing = await Absensi.findOne({ user: userId, date: todayIso });
    if (existing?.attendanceMode === "izin") {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Hari ini Anda tercatat Izin sehingga tidak perlu Check-Out.",
      });
    }
    if (!existing || !existing.checkIn) {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message:
          "Anda belum melakukan Absen Pagi (Check-In) hari ini. Silakan Check-In terlebih dahulu.",
      });
    }

    // 3b. Wajib sudah mengisi Logbook harian hari ini sebelum Check-Out
    const hasLogbookToday = Boolean(
      await Logbook.exists({ user: userId, date: todayIso }),
    );
    if (!hasLogbookToday) {
      removeUploadedFile(newPhotoPath);
      return res.status(403).json({
        message:
          "Anda wajib mengisi laporan kegiatan harian (logbook) hari ini terlebih dahulu sebelum melakukan Absen Pulang (Check-Out).",
      });
    }

    // 4. Validasi koordinat lokasi
    const lat = Number(req.body.lat);
    const lng = Number(req.body.lng);
    const accuracy = Math.round(Number(req.body.accuracy) || 15);
    const address = String(req.body.address || `Koordinat ${lat}, ${lng}`).trim();
    const keteranganRaw = String(req.body.keterangan || "").trim();

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Koordinat lokasi GPS tidak valid atau belum terkunci.",
      });
    }

    const hasNote = keteranganRaw.length >= 5;
    if (keteranganRaw.length > 0 && !hasNote) {
      removeUploadedFile(newPhotoPath);
      return res.status(400).json({
        message: "Keterangan pulang minimal 5 karakter.",
      });
    }

    // 5. Hitung jarak & evaluasi waktu pulang
    const distanceMeters = calculateDistanceMeters(
      lat,
      lng,
      BBPOM_PALEMBANG_COORD.lat,
      BBPOM_PALEMBANG_COORD.lng,
    );
    const isInsideBpom =
      distanceMeters <= BBPOM_PALEMBANG_COORD.radiusMeters;
    const holidayConfig = await getHolidayConfigSets();
    const firstWorkdayIso = getFirstInternshipWorkdayIso(
      activeCheck.peserta?.tanggalMulaiMagang,
      activeCheck.peserta?.tanggalSelesaiMagang,
      holidayConfig.holidayDates,
      holidayConfig.overrideWorkdays,
    );
    const isFirstWorkday = Boolean(
      firstWorkdayIso && todayIso === firstWorkdayIso,
    );

    const rawEval = evaluateCheckOutTime(nowWib, hasNote);
    const timeStatus = isFirstWorkday ? "on_time" : rawEval.timeStatus;
    const timeStatusLabel = isFirstWorkday
      ? "Hari Pertama Magang (Pemutihan 100%)"
      : rawEval.timeStatusLabel;
    const diffMinutes = rawEval.diffMinutes;
    const score = isFirstWorkday ? 100 : rawEval.score;

    const prevPhotoPath = existing.checkOut?.photoPath;
    const prevAttempts = existing.checkOut?.attemptCount || 0;
    const checkInScore = isFirstWorkday ? 100 : existing.checkIn?.score ?? 0;

    existing.checkOut = {
      time: new Date(),
      timeWIB: formatTimeWIB(nowWib),
      photoPath: newPhotoPath,
      location: {
        lat,
        lng,
        accuracy,
        address,
        distanceMeters,
        isInsideBpom,
      },
      timeStatus,
      timeStatusLabel,
      diffMinutes,
      score,
      keterangan: hasNote ? keteranganRaw : "",
      attemptCount: prevAttempts + 1,
    };
    existing.dailyScore = isFirstWorkday
      ? 100
      : Math.round((checkInScore + score) / 2);

    await existing.save();

    // Hapus foto Check-Out sebelumnya agar tidak menumpuk di disk
    if (prevPhotoPath && prevPhotoPath !== newPhotoPath) {
      removeUploadedFile(prevPhotoPath);
    }

    return res.json({
      success: true,
      message: `Absen Pulang${existing.attendanceMode === "wfh" ? " (WFH)" : ""} berhasil disimpan (${timeStatusLabel})`,
      absensi: existing,
    });
  } catch (err) {
    removeUploadedFile(newPhotoPath);
    console.error("[CHECK-OUT ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal menyimpan Absen Pulang (Check-Out)" });
  }
};

// POST /api/absensi/izin
export const submitIzin = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const email = req.user.email;
    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);

    const activeCheck = await validateActiveInternship(userId, email, todayIso);
    if (!activeCheck.valid) {
      return res
        .status(activeCheck.statusCode)
        .json({ message: activeCheck.message });
    }

    await ensureDefaultHolidaysSeeded();
    const holidayStatus = await isHolidayWib(todayIso);
    if (holidayStatus.isHoliday) {
      return res.status(403).json({
        message: `Hari ini (${holidayStatus.reason || "Hari Libur"}) merupakan jadwal libur. Anda tidak perlu mengajukan izin atau absensi.`,
      });
    }

    if (isPastAttendanceCutoffWib(nowWib)) {
      return res.status(403).json({
        message:
          "Batas waktu pengisian absensi hari ini hingga pukul 23.00 WIB telah berakhir.",
      });
    }

    const keteranganRaw = String(req.body?.keterangan || "").trim();
    if (keteranganRaw.length < 5) {
      return res.status(400).json({
        message: "Keterangan / alasan izin wajib diisi minimal 5 karakter.",
      });
    }

    const existing = await Absensi.findOne({ user: userId, date: todayIso });
    if (existing?.checkIn) {
      return res.status(400).json({
        message:
          "Anda sudah melakukan Absen Pagi (Check-In) hari ini sehingga tidak dapat mengajukan Izin.",
      });
    }
    if (existing?.attendanceMode === "izin") {
      return res.status(400).json({
        message: "Anda sudah mencatat keterangan Izin untuk hari ini.",
      });
    }

    const saved = await Absensi.findOneAndUpdate(
      { user: userId, date: todayIso },
      {
        $set: {
          user: userId,
          email: email.toLowerCase(),
          date: todayIso,
          attendanceMode: "izin",
          izinNote: keteranganRaw,
          izinSubmittedAt: new Date(),
          izinSubmittedWIB: formatTimeWIB(nowWib),
          dailyScore: 100,
        },
      },
      { upsert: true, new: true },
    );

    return res.status(201).json({
      success: true,
      message: "Keterangan Izin hari ini berhasil disimpan.",
      absensi: saved,
    });
  } catch (err) {
    console.error("[SUBMIT IZIN ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal menyimpan keterangan Izin" });
  }
};

// GET /api/absensi/izin-susulan/pending
export const getPendingIzinSusulan = async (req: any, res: Response) => {
  try {
    const userId = req.user.id;
    const emailLower = String(req.user.email || "")
      .trim()
      .toLowerCase();

    const orIdentity: any[] = [{ user: userId }];
    if (emailLower) orIdentity.push({ email: emailLower });

    const pendingList = await IzinUnlock.find({
      $or: orIdentity,
      status: "pending",
    })
      .sort({ date: 1 })
      .lean<any[]>();

    if (pendingList.length === 0) {
      return res.json({ data: [] });
    }

    const dates = pendingList.map((p) => p.date);
    const [existingLogbooks, existingAbsensi] = await Promise.all([
      Logbook.find({ user: userId, date: { $in: dates } })
        .select("date")
        .lean<any[]>(),
      Absensi.find({ user: userId, date: { $in: dates } })
        .select("date attendanceMode")
        .lean<any[]>(),
    ]);

    const logbookDateSet = new Set(existingLogbooks.map((l) => l.date));
    const absensiDateMap = new Map(
      existingAbsensi.map((a) => [a.date, a.attendanceMode]),
    );

    const items = pendingList.map((item) => ({
      _id: String(item._id),
      date: item.date,
      hasLogbook: logbookDateSet.has(item.date),
      hasAbsensiIzin: absensiDateMap.get(item.date) === "izin",
      createdAt: item.createdAt,
    }));

    return res.json({ data: items });
  } catch (err) {
    console.error("[GET PENDING IZIN SUSULAN ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memeriksa daftar izin susulan" });
  }
};

// POST /api/absensi/izin-susulan
export const submitIzinSusulan = async (req: any, res: Response) => {
  const uploaded = (req.files || {}) as {
    files?: Express.Multer.File[];
    pdfFile?: Express.Multer.File[];
  };
  const images = (uploaded.files || []).map(
    (f) => `uploads/logbook/image/${f.filename}`,
  );
  const pdfFilePath = uploaded.pdfFile?.[0]
    ? `uploads/logbook/pdf/${uploaded.pdfFile[0].filename}`
    : undefined;

  const cleanupFiles = () => {
    images.forEach((imgPath) => removeUploadedFile(imgPath));
    if (pdfFilePath) removeUploadedFile(pdfFilePath);
  };

  try {
    const userId = req.user.id;
    const emailLower = String(req.user.email || "")
      .trim()
      .toLowerCase();
    const rawDate = String(req.body?.date || "").trim();
    const dateIso = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : parseDateIso(rawDate);
    const izinNote = String(req.body?.izinNote || "").trim();
    const logbookKeterangan = String(req.body?.logbookKeterangan || "").trim();

    if (!dateIso) {
      cleanupFiles();
      return res.status(400).json({ message: "Tanggal tidak valid." });
    }
    if (izinNote.length < 5) {
      cleanupFiles();
      return res.status(400).json({
        message: "Keterangan izin absensi wajib diisi minimal 5 karakter.",
      });
    }

    const orIdentity: any[] = [{ user: userId }];
    if (emailLower) orIdentity.push({ email: emailLower });

    const unlock = await IzinUnlock.findOne({
      $or: orIdentity,
      date: dateIso,
      status: "pending",
    });

    if (!unlock) {
      cleanupFiles();
      return res.status(403).json({
        message:
          "Tanggal ini tidak memiliki akses pengisian Izin susulan yang aktif.",
      });
    }

    const existingLogbook = await Logbook.findOne({
      user: userId,
      date: dateIso,
    });
    if (!existingLogbook && logbookKeterangan.length < 50) {
      cleanupFiles();
      return res.status(400).json({
        message:
          "Keterangan logbook ketidakhadiran / izin wajib diisi minimal 50 karakter.",
      });
    }

    const nowWib = getNowWIB();
    const existingAbsen = await Absensi.findOne({
      user: userId,
      date: dateIso,
    });
    if (existingAbsen?.checkIn) {
      cleanupFiles();
      return res.status(409).json({
        message: "Tanggal ini sudah memiliki catatan Check-In.",
      });
    }

    // Simpan Absensi Izin secara alami tanpa label koreksi developer
    const savedAbsensi = await Absensi.findOneAndUpdate(
      { user: userId, date: dateIso },
      {
        $set: {
          user: userId,
          email: emailLower,
          date: dateIso,
          attendanceMode: "izin",
          izinNote,
          izinSubmittedAt: new Date(),
          izinSubmittedWIB: formatTimeWIB(nowWib),
          dailyScore: 100,
        },
        $unset: {
          koreksiNote: "",
          koreksiBy: "",
          koreksiAt: "",
        },
      },
      { upsert: true, new: true },
    );

    let savedLogbook = existingLogbook;
    if (!savedLogbook) {
      savedLogbook = await Logbook.create({
        user: userId,
        date: dateIso,
        status: "tidak_hadir_keterangan",
        keterangan: logbookKeterangan,
        files: images,
        ...(pdfFilePath ? { pdfFile: pdfFilePath } : {}),
        approvalStatus: "menunggu",
      });
    }

    unlock.status = "completed";
    unlock.completedAt = new Date();
    if (savedAbsensi?._id) unlock.absensiId = savedAbsensi._id;
    if (savedLogbook?._id) unlock.logbookId = savedLogbook._id;
    await unlock.save();

    return res.status(201).json({
      success: true,
      message: `Absensi Izin dan Logbook tanggal ${dateIso} berhasil disimpan.`,
      absensi: savedAbsensi,
      logbook: savedLogbook,
    });
  } catch (err) {
    cleanupFiles();
    console.error("[SUBMIT IZIN SUSULAN ERROR]", err);
    return res.status(500).json({
      message: "Gagal menyimpan pengisian izin & logbook susulan.",
    });
  }
};

/* ================= MANAGE HELPERS (MENTOR / ADMIN / SUPERADMIN) ================= */

type PesertaMeta = {
  userId?: string;
  nama: string;
  email: string;
  posisi: string;
  subPosisi: string;
  institusi: string;
  mentorId?: string;
  mentorName: string;
  tanggalMulaiMagang?: string;
  tanggalSelesaiMagang?: string;
  statusMagang?: string;
};

async function getAuthorizedPesertaScope(
  reqUser: {
    id: string;
    roles: string[];
    unitFormasi?: string;
  },
  requestedScope?: unknown,
) {
  const { isAdminOrSuperadmin, isAdminUnitOnly, isMentorOnly, unitFormasi } =
    resolveManageScope(reqUser, requestedScope);

  const query: any = { status: "Disetujui" };
  if (!isAdminOrSuperadmin && !isAdminUnitOnly) {
    query["peserta.mentor"] = reqUser.id;
  }

  const pendaftaranList = await Pendaftaran.find(query).populate(
    "peserta.mentor",
    "name email",
  );

  const pesertaList: PesertaMeta[] = [];
  const byUserId = new Map<string, PesertaMeta>();
  const byEmail = new Map<string, PesertaMeta>();

  for (const pend of pendaftaranList) {
    for (const ps of pend.peserta as any[]) {
      const mentorId = ps.mentor?._id
        ? ps.mentor._id.toString()
        : ps.mentor
          ? ps.mentor.toString()
          : undefined;

      if (isAdminUnitOnly) {
        if (!unitFormasi || !isMatchingMentorFormasi(unitFormasi, ps.posisi)) {
          continue;
        }
      } else if (isMentorOnly && mentorId !== reqUser.id) {
        continue;
      }

      const emailLower = (ps.email || "").trim().toLowerCase();
      const userIdStr = ps.user ? ps.user.toString() : undefined;

      const meta: PesertaMeta = {
        userId: userIdStr,
        nama: ps.nama || "Peserta Magang",
        email: emailLower,
        posisi: ps.posisi || "-",
        subPosisi: normalizePengujianSubBagian(ps.subPosisi),
        institusi: ps.asal?.nama || "-",
        mentorId,
        mentorName: ps.mentor?.name || "Belum Ditentukan",
        tanggalMulaiMagang: ps.tanggalMulaiMagang,
        tanggalSelesaiMagang: ps.tanggalSelesaiMagang,
        statusMagang: ps.statusMagang,
      };

      pesertaList.push(meta);
      if (userIdStr) byUserId.set(userIdStr, meta);
      if (emailLower) byEmail.set(emailLower, meta);
    }
  }

  return {
    isAdminUnitOnly,
    isMentorOnly,
    pesertaList,
    byUserId,
    byEmail,
  };
}

function buildAbsensiFilterQuery(
  scope: Awaited<ReturnType<typeof getAuthorizedPesertaScope>>,
  queryParams: any,
) {
  const mongoQuery: any = {};

  if (scope.isMentorOnly || scope.isAdminUnitOnly) {
    const allowedUserIds = scope.pesertaList
      .map((p) => p.userId)
      .filter((id): id is string => Boolean(id));
    const allowedEmails = scope.pesertaList
      .map((p) => p.email)
      .filter(Boolean);

    mongoQuery.$or = [
      ...(allowedUserIds.length > 0 ? [{ user: { $in: allowedUserIds } }] : []),
      ...(allowedEmails.length > 0 ? [{ email: { $in: allowedEmails } }] : []),
    ];

    if (mongoQuery.$or.length === 0) {
      return null; // no students in authorized scope
    }
  }

  const { date, startDate, endDate } = queryParams;
  if (date && typeof date === "string" && date !== "all") {
    mongoQuery.date = date;
  } else if (startDate || endDate) {
    mongoQuery.date = {};
    if (startDate) mongoQuery.date.$gte = String(startDate);
    if (endDate) mongoQuery.date.$lte = String(endDate);
  }

  return mongoQuery;
}

/* ================= MANAGE CONTROLLERS (MENTOR / ADMIN / SUPERADMIN) ================= */

// GET /api/absensi/manage/list
export const getManageAbsensiList = async (req: any, res: Response) => {
  try {
    const scopeCheck = resolveManageScope(req.user, req.query?.scope);
    if (scopeCheck.unauthorizedMentorScope) {
      return res.status(403).json({ message: "Akses mentor diperlukan." });
    }
    if (scopeCheck.unauthorizedUnitScope) {
      return res
        .status(403)
        .json({ message: "Akses Admin Unit dengan formasi valid diperlukan." });
    }

    const scope = await getAuthorizedPesertaScope(req.user, req.query?.scope);
    const mongoQuery = buildAbsensiFilterQuery(scope, req.query);

    if (!mongoQuery) {
      return res.json({
        summary: {
          totalRecords: 0,
          tepatWaktuCount: 0,
          terlambatCount: 0,
          outsideBpomCount: 0,
          averageDailyScore: 0,
        },
        items: [],
      });
    }

    const [rawRecords, holidayConfig] = await Promise.all([
      Absensi.find(mongoQuery)
        .populate("user", "name email")
        .sort({ date: -1, updatedAt: -1 })
        .limit(500),
      getHolidayConfigSets(),
    ]);
    const { holidayDates, overrideWorkdays } = holidayConfig;
    const effectiveDate = getAbsensiEffectiveDate();

    const areaFilter = String(req.query.area || "all");
    const searchQ = String(req.query.search || "")
      .trim()
      .toLowerCase();

    const recordedByUserKey = new Set<string>();
    rawRecords.forEach((rec: any) => {
      const d = rec.date ? String(rec.date).trim() : "";
      if (!d) return;
      const uId = rec.user?._id ? rec.user._id.toString() : rec.user?.toString();
      const emailLower = (rec.email || rec.user?.email || "").toLowerCase();
      if (uId) recordedByUserKey.add(`uid:${uId}__${d}`);
      if (emailLower) recordedByUserKey.add(`email:${emailLower}__${d}`);
    });

    const realItems = rawRecords
      .map((rec: any) => {
        const uId = rec.user?._id ? rec.user._id.toString() : rec.user?.toString();
        const emailLower = (rec.email || rec.user?.email || "").toLowerCase();
        const meta =
          (uId && scope.byUserId.get(uId)) || scope.byEmail.get(emailLower);

        const namaPeserta = meta?.nama || rec.user?.name || "Peserta";
        const posisi = meta?.posisi || "-";
        const subPosisi = meta?.subPosisi || "";
        const institusi = meta?.institusi || "-";
        const mentorName = meta?.mentorName || "Belum Ditentukan";

        const attendanceMode: "masuk" | "wfh" | "izin" =
          rec.attendanceMode === "izin"
            ? "izin"
            : rec.attendanceMode === "wfh"
              ? "wfh"
              : "masuk";

        const firstWorkdayIso =
          meta && meta.statusMagang !== "Tidak Magang"
            ? getFirstInternshipWorkdayIso(
                meta.tanggalMulaiMagang,
                meta.tanggalSelesaiMagang,
                holidayDates,
                overrideWorkdays,
              )
            : null;
        const isFirstDayRecord = Boolean(
          firstWorkdayIso && rec.date && rec.date === firstWorkdayIso,
        );

        const isPreFeatureRecord = Boolean(
          effectiveDate &&
            rec.date &&
            rec.date < effectiveDate &&
            meta?.statusMagang !== "Tidak Magang",
        );

        const hasKoreksi = Boolean(rec.koreksiNote);
        let normIn =
          attendanceMode === "izin"
            ? null
            : normalizeLegacyEntry("checkIn", rec.checkIn, hasKoreksi);
        let normOut =
          attendanceMode === "izin"
            ? null
            : normalizeLegacyEntry("checkOut", rec.checkOut, hasKoreksi);

        if (isPreFeatureRecord || isFirstDayRecord) {
          const overrideLabel = isPreFeatureRecord
            ? "Pra-Fitur (100%)"
            : "Hari Pertama (Pemutihan 100%)";
          if (normIn) {
            normIn = {
              ...normIn,
              timeStatus: "on_time",
              timeStatusLabel: overrideLabel,
              diffMinutes: 0,
              score: 100,
            };
          }
          if (normOut) {
            normOut = {
              ...normOut,
              timeStatus: "on_time",
              timeStatusLabel: overrideLabel,
              diffMinutes: 0,
              score: 100,
            };
          }
        }

        const isCheckInOutside = Boolean(
          normIn?.location && !normIn.location.isInsideBpom,
        );
        const isCheckOutOutside = Boolean(
          normOut?.location && !normOut.location.isInsideBpom,
        );
        const isAnyOutside =
          isPreFeatureRecord || isFirstDayRecord
            ? false
            : attendanceMode === "izin"
              ? false
              : isCheckInOutside || isCheckOutOutside;

        const inScore = normIn?.score ?? 0;
        const outScore = normOut?.score ?? 0;
        const dailyScore =
          isPreFeatureRecord || isFirstDayRecord
            ? 100
            : attendanceMode === "izin"
              ? 100
              : hasKoreksi && typeof rec.dailyScore === "number" && rec.dailyScore > 0
                ? rec.dailyScore
                : normOut
                  ? Math.round((inScore + outScore) / 2)
                  : Math.round(inScore / 2);

        return {
          _id: rec._id,
          date: rec.date,
          userId: uId,
          email: emailLower,
          namaPeserta,
          posisi,
          subPosisi,
          institusi,
          mentorName,
          attendanceMode: attendanceMode as
            | "masuk"
            | "wfh"
            | "izin"
            | "tidak_absen"
            | "pemutihan_hari_pertama",
          isVirtualMissed: false,
          isFirstDayAmnesty: isFirstDayRecord,
          izinNote: rec.izinNote || "",
          izinSubmittedWIB: rec.izinSubmittedWIB || "",
          checkIn: normIn,
          checkOut: normOut,
          dailyScore,
          isAnyOutside,
          koreksiNote: rec.koreksiNote || "",
          koreksiBy: rec.koreksiBy?.name ? rec.koreksiBy : null,
          koreksiAt: rec.koreksiAt || null,
        };
      })
      .filter((item) => {
        if (areaFilter === "missed") return false;
        if (areaFilter === "inside") {
          if (item.attendanceMode === "izin" || item.isAnyOutside) return false;
        }
        if (areaFilter === "outside") {
          if (item.attendanceMode !== "masuk" || !item.isAnyOutside) return false;
        }
        if (areaFilter === "wfh" && item.attendanceMode !== "wfh") return false;
        if (areaFilter === "izin" && item.attendanceMode !== "izin") return false;
        if (searchQ) {
          const hay = `${item.namaPeserta} ${item.email} ${item.posisi} ${item.institusi} ${item.mentorName}`.toLowerCase();
          if (!hay.includes(searchQ)) return false;
        }
        return true;
      });

    // Sertakan tanggal hari kerja yang sudah terlewat tanpa Check-In / Izin ("tidak_absen")
    const virtualMissedItems: typeof realItems = [];
    const shouldIncludeMissed =
      areaFilter === "" || areaFilter === "all" || areaFilter === "missed";

    if (shouldIncludeMissed) {
      const nowWib = getNowWIB();
      const todayIso = toIsoDate(nowWib);
      const defaultCutoffEndIso = isPastAttendanceCutoffWib(nowWib)
        ? todayIso
        : shiftIsoDate(todayIso, -1);

      const qDate =
        req.query.date &&
        typeof req.query.date === "string" &&
        req.query.date !== "all"
          ? String(req.query.date).trim()
          : null;
      const qStart = req.query.startDate ? String(req.query.startDate).trim() : null;
      const qEnd = req.query.endDate ? String(req.query.endDate).trim() : null;

      for (const ps of scope.pesertaList) {
        if (!ps.email || ps.statusMagang === "Tidak Magang") continue;
        if (searchQ) {
          const hay = `${ps.nama} ${ps.email} ${ps.posisi} ${ps.institusi} ${ps.mentorName}`.toLowerCase();
          if (!hay.includes(searchQ)) continue;
        }

        const { startIso: rawStartIso, cutoffEndIso: hMinus3Iso } =
          getHMinus3CutoffIso(ps.tanggalMulaiMagang, ps.tanggalSelesaiMagang);
        let startIso = rawStartIso;
        let endIso = hMinus3Iso;
        let cutoffEndIso =
          hMinus3Iso && hMinus3Iso < defaultCutoffEndIso
            ? hMinus3Iso
            : defaultCutoffEndIso;

        if (qDate) {
          if (!startIso || qDate > startIso) startIso = qDate;
          if (!endIso || qDate < endIso) endIso = qDate;
          if (qDate < cutoffEndIso) cutoffEndIso = qDate;
        } else {
          if (qStart && (!startIso || qStart > startIso)) startIso = qStart;
          if (qEnd && qEnd < cutoffEndIso) cutoffEndIso = qEnd;
        }

        const expectedDates = getExpectedWorkdays(
          startIso,
          endIso,
          cutoffEndIso,
          holidayDates,
          overrideWorkdays,
        );

        const firstWorkdayIso = getFirstInternshipWorkdayIso(
          ps.tanggalMulaiMagang,
          ps.tanggalSelesaiMagang,
          holidayDates,
          overrideWorkdays,
        );

        for (const d of expectedDates) {
          // Jangan tampilkan hari kerja sebelum fitur absensi baru berlaku sebagai tidak_absen (0%)
          if (effectiveDate && d < effectiveDate) continue;
          const hasByUid =
            ps.userId && recordedByUserKey.has(`uid:${ps.userId}__${d}`);
          const hasByEmail = recordedByUserKey.has(`email:${ps.email}__${d}`);
          if (hasByUid || hasByEmail) continue;

          if (firstWorkdayIso && d === firstWorkdayIso) {
            if (areaFilter === "" || areaFilter === "all") {
              virtualMissedItems.push({
                _id: `firstday_${ps.email}_${d}`,
                date: d,
                userId: ps.userId || "",
                email: ps.email,
                namaPeserta: ps.nama,
                posisi: ps.posisi,
                subPosisi: ps.subPosisi || "",
                institusi: ps.institusi,
                mentorName: ps.mentorName,
                attendanceMode: "pemutihan_hari_pertama",
                isVirtualMissed: false,
                isFirstDayAmnesty: true,
                izinNote: "",
                izinSubmittedWIB: "",
                checkIn: null,
                checkOut: null,
                dailyScore: 100,
                isAnyOutside: false,
                koreksiNote: "",
                koreksiBy: null,
                koreksiAt: null,
              });
            }
            continue;
          }

          virtualMissedItems.push({
            _id: `missed_${ps.email}_${d}`,
            date: d,
            userId: ps.userId || "",
            email: ps.email,
            namaPeserta: ps.nama,
            posisi: ps.posisi,
            subPosisi: ps.subPosisi || "",
            institusi: ps.institusi,
            mentorName: ps.mentorName,
            attendanceMode: "tidak_absen",
            isVirtualMissed: true,
            isFirstDayAmnesty: false,
            izinNote: "",
            izinSubmittedWIB: "",
            checkIn: null,
            checkOut: null,
            dailyScore: 0,
            isAnyOutside: false,
            koreksiNote: "",
            koreksiBy: null,
            koreksiAt: null,
          });
        }
      }
    }

    const enriched = [...realItems, ...virtualMissedItems].sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        a.namaPeserta.localeCompare(b.namaPeserta),
    );

    const totalRecords = enriched.length;
    const tepatWaktuCount = enriched.filter(
      (i) => i.checkIn?.timeStatus === "on_time",
    ).length;
    const terlambatCount = enriched.filter(
      (i) =>
        i.checkIn?.timeStatus === "late" ||
        i.checkOut?.timeStatus === "early_no_note",
    ).length;
    const outsideBpomCount = enriched.filter(
      (i) => i.attendanceMode === "masuk" && i.isAnyOutside,
    ).length;
    const averageDailyScore =
      totalRecords > 0
        ? Math.round(
            enriched.reduce((sum, i) => sum + i.dailyScore, 0) / totalRecords,
          )
        : 0;

    return res.json({
      summary: {
        totalRecords,
        tepatWaktuCount,
        terlambatCount,
        outsideBpomCount,
        averageDailyScore,
      },
      items: enriched,
    });
  } catch (err) {
    console.error("[GET MANAGE ABSENSI LIST ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat daftar absensi peserta" });
  }
};

// GET /api/absensi/manage/rekap-peserta
export const getManageRekapPeserta = async (req: any, res: Response) => {
  try {
    const scopeCheck = resolveManageScope(req.user, req.query?.scope);
    if (scopeCheck.unauthorizedMentorScope) {
      return res.status(403).json({ message: "Akses mentor diperlukan." });
    }
    if (scopeCheck.unauthorizedUnitScope) {
      return res
        .status(403)
        .json({ message: "Akses Admin Unit dengan formasi valid diperlukan." });
    }

    const scope = await getAuthorizedPesertaScope(req.user, req.query?.scope);
    const mongoQuery = buildAbsensiFilterQuery(scope, req.query);

    const searchQ = String(req.query.search || "")
      .trim()
      .toLowerCase();

    const [records, holidayConfig] = await Promise.all([
      mongoQuery
        ? Absensi.find(mongoQuery).populate("user", "name email")
        : Promise.resolve([]),
      getHolidayConfigSets(),
    ]);
    const { holidayDates, overrideWorkdays } = holidayConfig;
    const effectiveDate = getAbsensiEffectiveDate();

    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);
    const defaultCutoffEndIso = isPastAttendanceCutoffWib(nowWib)
      ? todayIso
      : shiftIsoDate(todayIso, -1);

    const filterDate =
      req.query.date && typeof req.query.date === "string" && req.query.date !== "all"
        ? req.query.date
        : null;
    const filterStart = req.query.startDate ? String(req.query.startDate) : null;
    const filterEnd = req.query.endDate ? String(req.query.endDate) : null;

    type RekapAcc = {
      key: string;
      namaPeserta: string;
      email: string;
      posisi: string;
      subPosisi: string;
      institusi: string;
      mentorName: string;
      statusMagang: string;
      tanggalMulaiMagang?: string;
      tanggalSelesaiMagang?: string;
      attendedDates: Set<string>;
      totalHari: number;
      wfhCount: number;
      izinCount: number;
      tepatWaktuMasuk: number;
      telatMasuk: number;
      pulangAwalTanpaKet: number;
      luarAreaBpom: number;
      sumInScore: number;
      countIn: number;
      sumOutScore: number;
      countOut: number;
      sumDailyScore: number;
    };

    const map = new Map<string, RekapAcc>();

    // Seed with all peserta in authorized scope
    for (const ps of scope.pesertaList) {
      if (!ps.email) continue;
      map.set(ps.email, {
        key: ps.email,
        namaPeserta: ps.nama,
        email: ps.email,
        posisi: ps.posisi,
        subPosisi: ps.subPosisi || "",
        institusi: ps.institusi,
        mentorName: ps.mentorName,
        statusMagang: ps.statusMagang || "Sedang Magang",
        tanggalMulaiMagang: ps.tanggalMulaiMagang,
        tanggalSelesaiMagang: ps.tanggalSelesaiMagang,
        attendedDates: new Set<string>(),
        totalHari: 0,
        wfhCount: 0,
        izinCount: 0,
        tepatWaktuMasuk: 0,
        telatMasuk: 0,
        pulangAwalTanpaKet: 0,
        luarAreaBpom: 0,
        sumInScore: 0,
        countIn: 0,
        sumOutScore: 0,
        countOut: 0,
        sumDailyScore: 0,
      });
    }

    for (const rec of records as any[]) {
      const emailLower = (rec.email || rec.user?.email || "").toLowerCase();
      const uId = rec.user?._id ? rec.user._id.toString() : rec.user?.toString();
      const meta =
        (uId && scope.byUserId.get(uId)) || scope.byEmail.get(emailLower);

      const key = meta?.email || emailLower;
      if (!key) continue;

      if (!map.has(key)) {
        map.set(key, {
          key,
          namaPeserta: meta?.nama || rec.user?.name || "Peserta",
          email: key,
          posisi: meta?.posisi || "-",
          subPosisi: meta?.subPosisi || "",
          institusi: meta?.institusi || "-",
          mentorName: meta?.mentorName || "Belum Ditentukan",
          statusMagang: meta?.statusMagang || "Sedang Magang",
          tanggalMulaiMagang: meta?.tanggalMulaiMagang,
          tanggalSelesaiMagang: meta?.tanggalSelesaiMagang,
          attendedDates: new Set<string>(),
          totalHari: 0,
          wfhCount: 0,
          izinCount: 0,
          tepatWaktuMasuk: 0,
          telatMasuk: 0,
          pulangAwalTanpaKet: 0,
          luarAreaBpom: 0,
          sumInScore: 0,
          countIn: 0,
          sumOutScore: 0,
          countOut: 0,
          sumDailyScore: 0,
        });
      }

      const acc = map.get(key)!;
      const { startIso: psStartIso, cutoffEndIso: psHMinus3Iso } =
        getHMinus3CutoffIso(acc.tanggalMulaiMagang, acc.tanggalSelesaiMagang);
      const psExpectedWorkdays = getFullInternshipWorkdaysUntilHMinus3(
        acc.tanggalMulaiMagang,
        acc.tanggalSelesaiMagang,
        holidayDates,
        overrideWorkdays,
      );
      const psFirstWorkdayIso =
        acc.statusMagang !== "Tidak Magang"
          ? getFirstInternshipWorkdayIso(
              acc.tanggalMulaiMagang,
              acc.tanggalSelesaiMagang,
              holidayDates,
              overrideWorkdays,
            )
          : null;

      // Abaikan absensi di luar periode magang atau setelah H-3 selesai magang
      if (rec.date) {
        if (psStartIso && rec.date < psStartIso) continue;
        if (psHMinus3Iso && rec.date > psHMinus3Iso) continue;
        if (psExpectedWorkdays.size > 0 && !psExpectedWorkdays.has(rec.date)) {
          continue;
        }
        // Hari kerja sebelum ABSENSI_EFFECTIVE_DATE dihitung otomatis sebagai pra-fitur 100%
        if (
          effectiveDate &&
          acc.statusMagang !== "Tidak Magang" &&
          psStartIso &&
          rec.date < effectiveDate
        ) {
          continue;
        }
        // Hari pertama magang otomatis diputihkan 100%
        if (psFirstWorkdayIso && rec.date === psFirstWorkdayIso) {
          continue;
        }
        acc.attendedDates.add(rec.date);
      }
      acc.totalHari += 1;

      if (rec.attendanceMode === "izin") {
        acc.izinCount += 1;
        acc.sumDailyScore += 100;
        continue;
      }

      if (rec.attendanceMode === "wfh") {
        acc.wfhCount += 1;
      }

      const hasKoreksi = Boolean(rec.koreksiNote);
      const normIn = normalizeLegacyEntry("checkIn", rec.checkIn, hasKoreksi);
      const normOut = normalizeLegacyEntry("checkOut", rec.checkOut, hasKoreksi);

      if (normIn) {
        acc.countIn += 1;
        acc.sumInScore += normIn.score ?? 0;
        if (normIn.timeStatus === "on_time") acc.tepatWaktuMasuk += 1;
        if (normIn.timeStatus === "late") acc.telatMasuk += 1;
      }

      if (normOut) {
        acc.countOut += 1;
        acc.sumOutScore += normOut.score ?? 0;
        if (normOut.timeStatus === "early_no_note") {
          acc.pulangAwalTanpaKet += 1;
        }
      }

      const anyOut =
        rec.attendanceMode !== "wfh" &&
        ((normIn?.location && !normIn.location.isInsideBpom) ||
          (normOut?.location && !normOut.location.isInsideBpom));
      if (anyOut) acc.luarAreaBpom += 1;

      const inS = normIn?.score ?? 0;
      const outS = normOut?.score ?? 0;
      const daily =
        hasKoreksi && typeof rec.dailyScore === "number" && rec.dailyScore > 0
          ? rec.dailyScore
          : normOut
            ? Math.round((inS + outS) / 2)
            : Math.round(inS / 2);
      acc.sumDailyScore += daily;
    }

    const result = Array.from(map.values())
      .map((acc) => {
        let tidakAbsen = 0;
        let praFiturCount = 0;
        let firstDayAmnestyCount = 0;
        const missedDates: string[] = [];
        if (acc.statusMagang !== "Tidak Magang") {
          const { startIso: rawStartIso, cutoffEndIso: hMinus3Iso } =
            getHMinus3CutoffIso(
              acc.tanggalMulaiMagang,
              acc.tanggalSelesaiMagang,
            );
          const firstWorkdayIso = getFirstInternshipWorkdayIso(
            acc.tanggalMulaiMagang,
            acc.tanggalSelesaiMagang,
            holidayDates,
            overrideWorkdays,
          );
          let startIso = rawStartIso;
          let endIso = hMinus3Iso;
          let cutoffEndIso =
            hMinus3Iso && hMinus3Iso < defaultCutoffEndIso
              ? hMinus3Iso
              : defaultCutoffEndIso;

          if (filterDate) {
            if (!startIso || filterDate > startIso) startIso = filterDate;
            if (!endIso || filterDate < endIso) endIso = filterDate;
            if (filterDate < cutoffEndIso) cutoffEndIso = filterDate;
          } else {
            if (filterStart && (!startIso || filterStart > startIso)) {
              startIso = filterStart;
            }
            if (filterEnd && filterEnd < cutoffEndIso) {
              cutoffEndIso = filterEnd;
            }
          }

          const expectedDates = getExpectedWorkdays(
            startIso,
            endIso,
            cutoffEndIso,
            holidayDates,
            overrideWorkdays,
          );
          for (const d of expectedDates) {
            if (effectiveDate && d < effectiveDate) {
              praFiturCount += 1;
              continue;
            }
            if (firstWorkdayIso && d === firstWorkdayIso) {
              firstDayAmnestyCount += 1;
              continue;
            }
            if (!acc.attendedDates.has(d)) {
              tidakAbsen += 1;
              missedDates.push(d);
            }
          }
          missedDates.sort((a, b) => b.localeCompare(a));
        }

        const totalHari = acc.totalHari + praFiturCount + firstDayAmnestyCount;
        const totalHariKerja = totalHari + tidakAbsen;
        const sumInScore =
          acc.sumInScore + (praFiturCount + firstDayAmnestyCount) * 100;
        const sumOutScore =
          acc.sumOutScore + (praFiturCount + firstDayAmnestyCount) * 100;
        const sumDailyScore =
          acc.sumDailyScore + (praFiturCount + firstDayAmnestyCount) * 100;
        const effectiveInCount =
          acc.countIn + praFiturCount + firstDayAmnestyCount + tidakAbsen;
        const effectiveOutCount =
          acc.countOut + praFiturCount + firstDayAmnestyCount + tidakAbsen;

        return {
          email: acc.email,
          namaPeserta: acc.namaPeserta,
          posisi: acc.posisi,
          subPosisi: acc.subPosisi || "",
          institusi: acc.institusi,
          mentorName: acc.mentorName,
          statusMagang: acc.statusMagang,
          totalHari,
          praFiturCount,
          firstDayAmnestyCount,
          wfhCount: acc.wfhCount,
          izinCount: acc.izinCount,
          tidakAbsen,
          missedDates,
          totalHariKerja,
          tepatWaktuMasuk: acc.tepatWaktuMasuk,
          telatMasuk: acc.telatMasuk,
          pulangAwalTanpaKet: acc.pulangAwalTanpaKet,
          luarAreaBpom: acc.luarAreaBpom,
          avgCheckInScore:
            effectiveInCount > 0
              ? Math.round(sumInScore / effectiveInCount)
              : 0,
          avgCheckOutScore:
            effectiveOutCount > 0
              ? Math.round(sumOutScore / effectiveOutCount)
              : 0,
          avgDailyScore:
            totalHariKerja > 0
              ? Math.round(sumDailyScore / totalHariKerja)
              : 0,
        };
      })
      .filter((row) => {
        if (!searchQ) return true;
        const hay = `${row.namaPeserta} ${row.email} ${row.posisi} ${row.institusi} ${row.mentorName}`.toLowerCase();
        return hay.includes(searchQ);
      })
      .sort((a, b) => b.totalHari - a.totalHari || a.namaPeserta.localeCompare(b.namaPeserta));

    return res.json(result);
  } catch (err) {
    console.error("[GET MANAGE REKAP PESERTA ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat rekap nilai absensi peserta" });
  }
};

// PATCH /api/absensi/manage/:id/koreksi
export const koreksiAbsensi = async (req: any, res: Response) => {
  try {
    const roles: string[] = Array.isArray(req.user?.roles) ? req.user.roles : [];
    if (!roles.includes("mentor")) {
      return res.status(403).json({
        message: "Hanya mentor pembimbing yang dapat melakukan koreksi nilai absensi.",
      });
    }

    const { id } = req.params;
    const { target, koreksiNote } = req.body;

    if (!["checkIn", "checkOut", "both"].includes(target)) {
      return res.status(400).json({ message: "Target koreksi tidak valid" });
    }
    if (!koreksiNote || String(koreksiNote).trim().length < 3) {
      return res.status(400).json({
        message: "Catatan alasan koreksi / persetujuan wajib diisi.",
      });
    }

    const record = await Absensi.findById(id);
    if (!record) {
      return res.status(404).json({ message: "Data absensi tidak ditemukan" });
    }

    const scope = await getAuthorizedPesertaScope(req.user, "mentor");
    if (scope.isMentorOnly) {
      const uId = record.user?.toString();
      const emailLower = (record.email || "").toLowerCase();
      const isAllowed =
        (uId && scope.byUserId.has(uId)) || scope.byEmail.has(emailLower);
      if (!isAllowed) {
        return res.status(403).json({
          message:
            "Anda hanya dapat mengoreksi absensi peserta bimbingan Anda.",
        });
      }
    }

    if ((target === "checkIn" || target === "both") && record.checkIn) {
      record.checkIn.timeStatus = "on_time";
      record.checkIn.timeStatusLabel = "Disetujui Tepat Waktu (Koreksi)";
      record.checkIn.diffMinutes = 0;
      record.checkIn.score = 100;
    }

    if ((target === "checkOut" || target === "both") && record.checkOut) {
      record.checkOut.timeStatus = "on_time_note";
      record.checkOut.timeStatusLabel = "Disetujui Tepat Waktu (Koreksi)";
      record.checkOut.diffMinutes = 0;
      record.checkOut.score = 100;
    }

    const inScore = record.checkIn?.score ?? 0;
    const outScore = record.checkOut?.score ?? 0;
    record.dailyScore = record.checkOut
      ? Math.round((inScore + outScore) / 2)
      : Math.round(inScore / 2);

    const actorUser = await User.findById(req.user.id).select("name");
    const roleLabel = req.user.roles.includes("superadmin")
      ? "superadmin"
      : req.user.roles.includes("admin")
        ? "admin"
        : "mentor";

    record.koreksiNote = String(koreksiNote).trim();
    record.koreksiBy = {
      id: req.user.id,
      name: actorUser?.name || roleLabel.toUpperCase(),
      role: roleLabel,
    };
    record.koreksiAt = new Date();

    await record.save();

    return res.json({
      success: true,
      message: "Koreksi nilai absensi (100%) berhasil disimpan.",
      absensi: record,
    });
  } catch (err) {
    console.error("[KOREKSI ABSENSI ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal menyimpan koreksi absensi" });
  }
};

// GET /api/absensi/toleransi
export const getAttendanceTolerances = async (_req: any, res: Response) => {
  try {
    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);
    const items = await AttendanceTolerance.find()
      .sort({ date: -1 })
      .limit(60)
      .lean();

    return res.json({
      success: true,
      todayIso,
      data: items,
    });
  } catch (err) {
    console.error("[GET ATTENDANCE TOLERANCES ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal memuat daftar toleransi jam masuk",
    });
  }
};

// POST /api/absensi/toleransi
export const upsertAttendanceTolerance = async (req: any, res: Response) => {
  try {
    const nowWib = getNowWIB();
    const todayIso = toIsoDate(nowWib);
    const date = String(req.body?.date || todayIso).trim();
    const checkInLimitTime = String(req.body?.checkInLimitTime || "").trim();
    const reason =
      String(req.body?.reason || "").trim() || "Dispensasi Cuaca / Hujan";

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        message: "Format tanggal toleransi wajib YYYY-MM-DD.",
      });
    }

    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkInLimitTime)) {
      return res.status(400).json({
        message: "Format batas jam masuk wajib HH:mm (misal 09:00).",
      });
    }

    const limitSec = parseLimitTimeSeconds(checkInLimitTime, 8 * 3600);
    if (limitSec <= 8 * 3600 || limitSec >= 23 * 3600) {
      return res.status(400).json({
        message:
          "Batas jam toleransi masuk harus lebih dari 08:00 dan sebelum 23:00 WIB.",
      });
    }

    const actorUser = await User.findById(req.user.id).select("name").lean();
    const roles: string[] = Array.isArray(req.user?.roles) ? req.user.roles : [];
    const roleLabel = roles.includes("superadmin") ? "superadmin" : "admin";

    const saved = await AttendanceTolerance.findOneAndUpdate(
      { date },
      {
        $set: {
          date,
          checkInLimitTime,
          reason,
          createdBy: req.user.id,
          createdByName: (actorUser as any)?.name || roleLabel.toUpperCase(),
          createdByRole: roleLabel,
        },
      },
      { upsert: true, new: true },
    );

    const updatedRecordsCount = await recalculateAbsensiDateWithTolerance(
      date,
      checkInLimitTime,
    );

    return res.status(200).json({
      success: true,
      message: `Toleransi jam masuk tanggal ${date} hingga ${checkInLimitTime.replace(":", ".")} WIB berhasil disimpan (${updatedRecordsCount} absensi diperbarui).`,
      data: saved,
      updatedRecordsCount,
    });
  } catch (err) {
    console.error("[UPSERT ATTENDANCE TOLERANCE ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal menyimpan toleransi jam masuk",
    });
  }
};

// DELETE /api/absensi/toleransi/:id
export const deleteAttendanceTolerance = async (req: any, res: Response) => {
  try {
    const { id } = req.params;
    const deleted: any = await AttendanceTolerance.findByIdAndDelete(id).lean();
    if (!deleted) {
      return res.status(404).json({
        message: "Data toleransi jam masuk tidak ditemukan.",
      });
    }

    const updatedRecordsCount = await recalculateAbsensiDateWithTolerance(
      deleted.date,
      "08:00",
    );

    return res.json({
      success: true,
      message: `Toleransi tanggal ${deleted.date} dihapus (${updatedRecordsCount} absensi dihitung ulang ke 08.00 WIB).`,
      updatedRecordsCount,
    });
  } catch (err) {
    console.error("[DELETE ATTENDANCE TOLERANCE ERROR]", err);
    return res.status(500).json({
      success: false,
      message: "Gagal menghapus toleransi jam masuk",
    });
  }
};
