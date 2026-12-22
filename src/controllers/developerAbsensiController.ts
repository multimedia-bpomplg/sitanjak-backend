import crypto from "crypto";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import Absensi from "../models/Absensi";
import IzinUnlock from "../models/IzinUnlock";
import Pendaftaran from "../models/pendaftaran";
import PenilaianAkhir from "../models/PenilaianAkhir";
import Role from "../models/Role";
import {
  DEVELOPER_TOKEN_AUDIENCE,
  DEVELOPER_TOKEN_ISSUER,
  DEVELOPER_TOKEN_SCOPE,
  DeveloperRequest,
  getDeveloperJwtSecret,
} from "../middlewares/developer.guard";
import {
  ensureDefaultHolidaysSeeded,
  getHolidayConfigSets,
} from "../services/holidayService";
import {
  calculateFinalAttendanceScore,
  computeRecordDailyScore,
  getAbsensiEffectiveDate,
  getFirstInternshipWorkdayIso,
  getHMinus3CutoffIso,
  getMissedCutoffDateWib,
  getWorkdaysInRange,
  parseDateIso,
} from "../utils/absensiScoring";
import { buildPesertaAccountLookup } from "../utils/pesertaAccountLookup";

function getTodayIsoWib(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
}

function timingSafeMatch(input: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(input, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

interface ResolvedDeveloperPeserta {
  pendaftaranId: string;
  userId: string | null;
  nama: string;
  email: string;
  nim: string;
  nisn: string;
  posisi: string;
  subPosisi: string;
  institusi: string;
  mentorName: string;
  statusMagang: string;
  tanggalMulaiMagang: string;
  tanggalSelesaiMagang: string;
}

async function resolveApprovedPesertaContext(filterEmail?: string) {
  const [pendaftaranList, rolePeserta] = await Promise.all([
    Pendaftaran.find({ status: "Disetujui" })
      .populate("peserta.mentor", "name email")
      .sort({ createdAt: -1 })
      .lean<any[]>(),
    Role.findOne({ name: "peserta" }).lean<any>(),
  ]);

  const accountLookup = await buildPesertaAccountLookup(
    pendaftaranList,
    rolePeserta?._id,
  );

  const targetEmail = filterEmail ? filterEmail.trim().toLowerCase() : null;
  const list: ResolvedDeveloperPeserta[] = [];
  const seenEmails = new Set<string>();

  for (const pen of pendaftaranList) {
    for (const p of pen.peserta || []) {
      if (p.statusMagang === "Tidak Magang") continue;
      const emailLower = String(p.email || "")
        .trim()
        .toLowerCase();
      if (!emailLower) continue;
      if (targetEmail && emailLower !== targetEmail) continue;
      if (seenEmails.has(emailLower)) continue;
      seenEmails.add(emailLower);

      const acc = accountLookup.resolveAccount(p);
      const userId = p.user
        ? String(p.user)
        : acc.userMeta?._id
          ? String(acc.userMeta._id)
          : null;

      const mentorObj =
        p.mentor && typeof p.mentor === "object" ? p.mentor : null;

      list.push({
        pendaftaranId: String(pen._id),
        userId,
        nama: p.nama || "Peserta Magang",
        email: emailLower,
        nim: p.nim || acc.userMeta?.nim || "",
        nisn: p.nisn || acc.userMeta?.nisn || "",
        posisi: p.posisi || "-",
        subPosisi: p.subPosisi || "",
        institusi: p.asal?.nama || "-",
        mentorName: mentorObj?.name || "-",
        statusMagang: p.statusMagang || "Menunggu",
        tanggalMulaiMagang: p.tanggalMulaiMagang || "",
        tanggalSelesaiMagang: p.tanggalSelesaiMagang || "",
      });
    }
  }

  return list;
}

function buildRecordLookup(records: any[]) {
  const byDate = new Map<string, any>();
  for (const r of records) {
    const d = String(r?.date || "").trim();
    if (!d) continue;
    if (!byDate.has(d)) byDate.set(d, r);
  }
  return byDate;
}

function isLegacyDevAdjustedRecord(rec: any): boolean {
  return Boolean(
    rec &&
      (rec?.koreksiBy?.role === "developer" ||
        rec?.izinSubmittedWIB === "Penyesuaian Developer"),
  );
}

/* ================= POST /api/dev-panel/login ================= */
export const developerLogin = async (req: Request, res: Response) => {
  try {
    const configuredKey = (process.env.DEVELOPER_ACCESS_KEY || "").trim();
    if (!configuredKey) {
      return res.status(503).json({
        message:
          "Kunci Developer belum diatur di server (.env DEVELOPER_ACCESS_KEY).",
      });
    }

    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const accessKey = String(req.body?.accessKey || "");

    if (!email || !accessKey) {
      return res.status(400).json({
        message: "Email Developer dan Access Key wajib diisi.",
      });
    }

    const configuredEmail = (process.env.DEVELOPER_EMAIL || "")
      .trim()
      .toLowerCase();
    if (configuredEmail && !timingSafeMatch(email, configuredEmail)) {
      return res.status(401).json({
        message: "Kredensial Developer tidak valid.",
      });
    }

    if (!timingSafeMatch(accessKey, configuredKey)) {
      return res.status(401).json({
        message: "Kredensial Developer tidak valid.",
      });
    }

    const token = jwt.sign(
      {
        email,
        isDeveloper: true,
        scope: DEVELOPER_TOKEN_SCOPE,
      },
      getDeveloperJwtSecret(),
      {
        expiresIn: "12h",
        audience: DEVELOPER_TOKEN_AUDIENCE,
        issuer: DEVELOPER_TOKEN_ISSUER,
      },
    );

    console.info(
      `[DEV PANEL LOGIN] ${email} at ${new Date().toISOString()}`,
    );

    return res.json({
      success: true,
      token,
      developer: { email },
    });
  } catch (err) {
    console.error("[DEVELOPER LOGIN ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memverifikasi akses Developer" });
  }
};

/* ================= GET /api/dev-panel/session ================= */
export const getDeveloperSession = async (
  req: DeveloperRequest,
  res: Response,
) => {
  return res.json({
    authenticated: true,
    developer: req.developer,
  });
};

/* ================= GET /api/dev-panel/peserta ================= */
export const getDeveloperPesertaList = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    await ensureDefaultHolidaysSeeded();

    const search = String(req.query.search || "")
      .trim()
      .toLowerCase();
    const onlyWithMissed =
      String(req.query.onlyMissed || "").trim().toLowerCase() === "true";

    const [pesertaList, allAbsensi, allPenilaian, pendingUnlocks, holidayConfig] =
      await Promise.all([
        resolveApprovedPesertaContext(),
        Absensi.find()
          .select("user email date attendanceMode checkIn checkOut dailyScore koreksiNote")
          .lean<any[]>(),
        PenilaianAkhir.find()
          .select("user pesertaEmail penilaiNama nilaiRataRata tanggalPenilaian")
          .lean<any[]>(),
        IzinUnlock.find({ status: "pending" })
          .select("user email date")
          .lean<any[]>(),
        getHolidayConfigSets(),
      ]);

    const absensiByUserId = new Map<string, any[]>();
    const absensiByEmail = new Map<string, any[]>();

    for (const rec of allAbsensi) {
      const uid = rec.user ? String(rec.user) : "";
      const em = String(rec.email || "")
        .trim()
        .toLowerCase();
      if (uid) {
        if (!absensiByUserId.has(uid)) absensiByUserId.set(uid, []);
        absensiByUserId.get(uid)!.push(rec);
      }
      if (em) {
        if (!absensiByEmail.has(em)) absensiByEmail.set(em, []);
        absensiByEmail.get(em)!.push(rec);
      }
    }

    const pendingCountByUserId = new Map<string, number>();
    const pendingCountByEmail = new Map<string, number>();
    for (const u of pendingUnlocks) {
      const uid = u.user ? String(u.user) : "";
      const em = String(u.email || "")
        .trim()
        .toLowerCase();
      if (uid) {
        pendingCountByUserId.set(uid, (pendingCountByUserId.get(uid) || 0) + 1);
      }
      if (em) {
        pendingCountByEmail.set(em, (pendingCountByEmail.get(em) || 0) + 1);
      }
    }

    const penilaianByUserId = new Map<string, any>();
    const penilaianByEmail = new Map<string, any>();
    for (const pa of allPenilaian) {
      const uid = pa.user ? String(pa.user) : "";
      const em = String(pa.pesertaEmail || "")
        .trim()
        .toLowerCase();
      if (uid) penilaianByUserId.set(uid, pa);
      if (em) penilaianByEmail.set(em, pa);
    }

    const todayIso = getTodayIsoWib();
    const missedCutoffIso = getMissedCutoffDateWib();
    const effectiveDate = getAbsensiEffectiveDate();

    const rows = pesertaList
      .filter((ps) => {
        if (!search) return true;
        const hay = `${ps.nama} ${ps.email} ${ps.nim} ${ps.nisn} ${ps.posisi} ${ps.subPosisi} ${ps.institusi}`.toLowerCase();
        return hay.includes(search);
      })
      .map((ps) => {
        const recSet = new Map<string, any>();
        for (const r of [
          ...(ps.userId ? absensiByUserId.get(ps.userId) || [] : []),
          ...(absensiByEmail.get(ps.email) || []),
        ]) {
          recSet.set(String(r._id), r);
        }
        const records = Array.from(recSet.values());

        const finalScore = calculateFinalAttendanceScore(
          records,
          ps.tanggalMulaiMagang,
          ps.tanggalSelesaiMagang,
          holidayConfig.holidayDates,
          holidayConfig.overrideWorkdays,
        );

        const { startIso, cutoffEndIso } = getHMinus3CutoffIso(
          ps.tanggalMulaiMagang,
          ps.tanggalSelesaiMagang,
        );
        const upperBound =
          cutoffEndIso && cutoffEndIso < missedCutoffIso
            ? cutoffEndIso
            : missedCutoffIso;
        const pastWorkdays =
          startIso && upperBound && upperBound >= startIso
            ? getWorkdaysInRange(
                startIso,
                upperBound,
                holidayConfig.holidayDates,
                holidayConfig.overrideWorkdays,
              )
            : [];
        const byDate = buildRecordLookup(records);
        const lupaAbsenCount = pastWorkdays.filter((d) => {
          if (effectiveDate && d < effectiveDate) return false;
          if (d > todayIso) return false;
          return !byDate.has(d);
        }).length;

        const pendingIzinCount =
          (ps.userId ? pendingCountByUserId.get(ps.userId) : undefined) ??
          pendingCountByEmail.get(ps.email) ??
          0;

        const pa =
          (ps.userId ? penilaianByUserId.get(ps.userId) : undefined) ||
          penilaianByEmail.get(ps.email);

        return {
          ...ps,
          lupaAbsenCount,
          pendingIzinCount,
          attendanceAverage: finalScore.averageScore,
          totalHariKerja: finalScore.totalHariKerja,
          totalHariHadir: finalScore.totalHariHadir,
          hasPenilaianAkhir: Boolean(pa),
          penilaianAkhir: pa
            ? {
                penilaiNama: pa.penilaiNama || "",
                nilaiRataRata: pa.nilaiRataRata,
                tanggalPenilaian: pa.tanggalPenilaian,
              }
            : null,
        };
      })
      .filter((row) => (onlyWithMissed ? row.lupaAbsenCount > 0 : true))
      .sort(
        (a, b) =>
          b.lupaAbsenCount - a.lupaAbsenCount ||
          b.pendingIzinCount - a.pendingIzinCount ||
          a.nama.localeCompare(b.nama, "id-ID"),
      );

    return res.json({ data: rows });
  } catch (err) {
    console.error("[DEV PANEL LIST PESERTA ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat daftar peserta magang" });
  }
};

/* ================= GET /api/dev-panel/peserta/:email/absensi ================= */
export const getDeveloperPesertaAbsensiDetail = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    await ensureDefaultHolidaysSeeded();

    const emailParam = decodeURIComponent(String(req.params.email || ""))
      .trim()
      .toLowerCase();
    if (!emailParam) {
      return res.status(400).json({ message: "Email peserta wajib diisi." });
    }

    const matches = await resolveApprovedPesertaContext(emailParam);
    const peserta = matches[0];
    if (!peserta) {
      return res
        .status(404)
        .json({ message: "Peserta magang disetujui tidak ditemukan." });
    }

    const identityFilter: any[] = [{ email: peserta.email }];
    if (peserta.userId) identityFilter.push({ user: peserta.userId });

    const [records, unlockDocs, penilaianAkhirDoc, holidayConfig] =
      await Promise.all([
        Absensi.find({ $or: identityFilter }).sort({ date: -1 }).lean<any[]>(),
        IzinUnlock.find({ $or: identityFilter }).lean<any[]>(),
        PenilaianAkhir.findOne({
          $or: [
            ...(peserta.userId ? [{ user: peserta.userId }] : []),
            { pesertaEmail: peserta.email },
          ],
        }).lean<any>(),
        getHolidayConfigSets(),
      ]);

    const unlockByDate = new Map<string, any>();
    for (const u of unlockDocs) {
      if (u?.date) unlockByDate.set(u.date, u);
    }

    const todayIso = getTodayIsoWib();
    const missedCutoffIso = getMissedCutoffDateWib();
    const effectiveDate = getAbsensiEffectiveDate();

    const { startIso, cutoffEndIso } = getHMinus3CutoffIso(
      peserta.tanggalMulaiMagang,
      peserta.tanggalSelesaiMagang,
    );

    const visibleEndIso =
      cutoffEndIso && cutoffEndIso < todayIso ? cutoffEndIso : todayIso;

    const expectedDates =
      startIso && visibleEndIso && visibleEndIso >= startIso
        ? getWorkdaysInRange(
            startIso,
            visibleEndIso,
            holidayConfig.holidayDates,
            holidayConfig.overrideWorkdays,
          )
        : [];

    const byDate = buildRecordLookup(records);

    const firstWorkdayIso = getFirstInternshipWorkdayIso(
      peserta.tanggalMulaiMagang,
      peserta.tanggalSelesaiMagang,
      holidayConfig.holidayDates,
      holidayConfig.overrideWorkdays,
    );

    const workdays = expectedDates
      .slice()
      .sort((a, b) => b.localeCompare(a))
      .map((dateIso) => {
        const rec = byDate.get(dateIso);
        const unlock = unlockByDate.get(dateIso);
        const isPreFeature = Boolean(effectiveDate && dateIso < effectiveDate);
        const isFirstDayAmnesty = Boolean(
          firstWorkdayIso && dateIso === firstWorkdayIso,
        );

        if (rec) {
          const scored = computeRecordDailyScore(rec, {
            isFirstDay: isFirstDayAmnesty,
          });
          const isLegacyDevRecord = isLegacyDevAdjustedRecord(rec);
          return {
            date: dateIso,
            recordId: String(rec._id),
            isPreFeature,
            isFirstDayAmnesty,
            isVirtualMissed: false,
            canSetIzin: false,
            isLegacyDevRecord,
            unlockStatus: unlock?.status || null,
            attendanceMode: rec.attendanceMode || "masuk",
            statusLabel: isFirstDayAmnesty
              ? "Hari Pertama (Otomatis 100%)"
              : rec.attendanceMode === "izin"
                ? "Izin"
                : rec.attendanceMode === "wfh"
                  ? "WFH"
                  : "Hadir",
            dailyScore:
              isPreFeature || isFirstDayAmnesty ? 100 : scored.dailyScore,
            checkInWIB: scored.normIn?.timeWIB || "",
            checkOutWIB: scored.normOut?.timeWIB || "",
            izinNote: rec.izinNote || "",
            izinSubmittedWIB: rec.izinSubmittedWIB || "",
            koreksiNote: rec.koreksiNote || "",
            koreksiBy: rec.koreksiBy?.name ? rec.koreksiBy : null,
            koreksiAt: rec.koreksiAt || null,
          };
        }

        const isOpenToday =
          dateIso === todayIso && missedCutoffIso < todayIso;
        const isPendingUnlock = unlock?.status === "pending";
        const isAuto100 = isPreFeature || isFirstDayAmnesty;

        return {
          date: dateIso,
          recordId: null,
          isPreFeature,
          isFirstDayAmnesty,
          isVirtualMissed: !isAuto100 && !isOpenToday,
          canSetIzin: !isAuto100 && !isPendingUnlock && Boolean(peserta.userId),
          isLegacyDevRecord: false,
          unlockStatus: unlock?.status || null,
          unlockInternalNote: unlock?.internalNote || "",
          attendanceMode: isPreFeature
            ? "pra_fitur"
            : isFirstDayAmnesty
              ? "pemutihan_hari_pertama"
              : isPendingUnlock
                ? "menunggu_izin_peserta"
                : isOpenToday
                  ? "belum_absen_hari_ini"
                  : "tidak_absen",
          statusLabel: isPreFeature
            ? "Otomatis 100% (Pra-Fitur)"
            : isFirstDayAmnesty
              ? "Otomatis 100% (Pemutihan Hari Pertama)"
              : isPendingUnlock
                ? "Menunggu Pengisian Peserta"
                : isOpenToday
                  ? "Belum Absen (Hari Ini Masih Dibuka)"
                  : "Lupa Absen / Tidak Absen (0%)",
          dailyScore: isAuto100 ? 100 : 0,
          checkInWIB: "",
          checkOutWIB: "",
          izinNote: "",
          izinSubmittedWIB: "",
          koreksiNote: unlock?.internalNote || "",
          koreksiBy: null,
          koreksiAt: unlock?.createdAt || null,
        };
      });

    const attendanceSummary = calculateFinalAttendanceScore(
      records,
      peserta.tanggalMulaiMagang,
      peserta.tanggalSelesaiMagang,
      holidayConfig.holidayDates,
      holidayConfig.overrideWorkdays,
    );

    return res.json({
      peserta,
      penilaianAkhir: penilaianAkhirDoc
        ? {
            penilaiNama: penilaianAkhirDoc.penilaiNama || "",
            nilaiKehadiran: penilaianAkhirDoc.kehadiranTaatJadwal?.nilai ?? null,
            nilaiRataRata: penilaianAkhirDoc.nilaiRataRata,
            tanggalPenilaian: penilaianAkhirDoc.tanggalPenilaian,
          }
        : null,
      attendanceSummary,
      workdays,
    });
  } catch (err) {
    console.error("[DEV PANEL DETAIL ABSENSI ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat detail absensi peserta" });
  }
};

/* ================= POST /api/dev-panel/absensi/set-izin ================= */
export const setDeveloperAbsensiIzin = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    await ensureDefaultHolidaysSeeded();

    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const rawDate = String(req.body?.date || "").trim();
    const dateIso = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : parseDateIso(rawDate);
    const internalNote = String(
      req.body?.internalNote || req.body?.koreksiNote || req.body?.izinNote || "",
    ).trim();

    if (!email || !dateIso) {
      return res.status(400).json({
        message: "Email peserta dan tanggal (YYYY-MM-DD) wajib diisi.",
      });
    }

    const matches = await resolveApprovedPesertaContext(email);
    const peserta = matches[0];
    if (!peserta) {
      return res
        .status(404)
        .json({ message: "Peserta magang disetujui tidak ditemukan." });
    }
    if (!peserta.userId) {
      return res.status(400).json({
        message:
          "Peserta ini belum memiliki akun User aktif sehingga akses izin belum bisa dibuka.",
      });
    }

    const todayIso = getTodayIsoWib();
    if (dateIso > todayIso) {
      return res.status(400).json({
        message: "Tidak dapat membuka akses izin untuk tanggal di masa depan.",
      });
    }

    const effectiveDate = getAbsensiEffectiveDate();
    if (effectiveDate && dateIso < effectiveDate) {
      return res.status(400).json({
        message: `Tanggal ${dateIso} berada sebelum tanggal efektif fitur absensi (${effectiveDate}) dan sudah otomatis bernilai 100%.`,
      });
    }

    const holidayConfig = await getHolidayConfigSets();
    const { startIso, cutoffEndIso } = getHMinus3CutoffIso(
      peserta.tanggalMulaiMagang,
      peserta.tanggalSelesaiMagang,
    );

    const upperBound =
      cutoffEndIso && cutoffEndIso < todayIso ? cutoffEndIso : todayIso;
    const validWorkdays =
      startIso && upperBound && upperBound >= startIso
        ? getWorkdaysInRange(
            startIso,
            upperBound,
            holidayConfig.holidayDates,
            holidayConfig.overrideWorkdays,
          )
        : [];

    if (
      (startIso && dateIso < startIso) ||
      (upperBound && dateIso > upperBound) ||
      (validWorkdays.length > 0 && !validWorkdays.includes(dateIso))
    ) {
      return res.status(400).json({
        message: `Tanggal ${dateIso} bukan hari kerja aktif dalam rentang perhitungan absensi peserta (${startIso || "-"} s/d ${upperBound || "-"}).`,
      });
    }

    const existingRecords = await Absensi.find({
      $or: [{ user: peserta.userId }, { email: peserta.email }],
    }).lean<any[]>();

    const existingOnDate = existingRecords.find((r) => r.date === dateIso);
    if (existingOnDate) {
      return res.status(409).json({
        message:
          existingOnDate.attendanceMode === "izin"
            ? `Tanggal ${dateIso} sudah berstatus Izin.`
            : `Tanggal ${dateIso} sudah memiliki data absensi (${existingOnDate.attendanceMode}), bukan status lupa absen.`,
      });
    }

    const unlock = await IzinUnlock.findOneAndUpdate(
      { user: peserta.userId, date: dateIso },
      {
        $set: {
          user: peserta.userId,
          email: peserta.email,
          date: dateIso,
          status: "pending",
          internalNote,
          openedByEmail: req.developer?.email || "",
        },
        $unset: {
          completedAt: "",
          absensiId: "",
          logbookId: "",
        },
      },
      { upsert: true, new: true },
    );

    const penilaianAkhirDoc = await PenilaianAkhir.findOne({
      $or: [{ user: peserta.userId }, { pesertaEmail: peserta.email }],
    }).lean<any>();

    return res.status(201).json({
      success: true,
      message: `Akses wajib isi Izin & Logbook tanggal ${dateIso} untuk ${peserta.nama} telah dibuka. Popup akan muncul saat peserta membuka dashboard.`,
      unlock,
      penilaianAkhirWarning: penilaianAkhirDoc
        ? {
            penilaiNama: penilaianAkhirDoc.penilaiNama || "",
            nilaiKehadiran:
              penilaianAkhirDoc.kehadiranTaatJadwal?.nilai ?? null,
            nilaiRataRata: penilaianAkhirDoc.nilaiRataRata,
            tanggalPenilaian: penilaianAkhirDoc.tanggalPenilaian,
          }
        : null,
    });
  } catch (err) {
    console.error("[DEV PANEL OPEN IZIN UNLOCK ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal membuka akses pengisian izin peserta" });
  }
};

/* ================= POST /api/dev-panel/absensi/cancel-unlock ================= */
export const cancelDeveloperIzinUnlock = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const dateIso = String(req.body?.date || "").trim();
    if (!email || !dateIso) {
      return res.status(400).json({ message: "Email dan tanggal wajib diisi." });
    }

    const deleted = await IzinUnlock.findOneAndDelete({
      email,
      date: dateIso,
      status: "pending",
    });

    if (!deleted) {
      return res.status(404).json({
        message: "Akses izin susulan yang masih pending tidak ditemukan.",
      });
    }

    return res.json({
      success: true,
      message: `Akses pengisian izin tanggal ${dateIso} dibatalkan.`,
    });
  } catch (err) {
    console.error("[DEV PANEL CANCEL UNLOCK ERROR]", err);
    return res.status(500).json({ message: "Gagal membatalkan akses izin" });
  }
};

/* ================= POST /api/dev-panel/absensi/reset-legacy ================= */
export const resetLegacyDevAbsensiToUnlock = async (
  req: DeveloperRequest,
  res: Response,
) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const dateIso = String(req.body?.date || "").trim();
    if (!email || !dateIso) {
      return res.status(400).json({ message: "Email dan tanggal wajib diisi." });
    }

    const matches = await resolveApprovedPesertaContext(email);
    const peserta = matches[0];
    if (!peserta?.userId) {
      return res
        .status(404)
        .json({ message: "Peserta atau akun user tidak ditemukan." });
    }

    const legacyRec = await Absensi.findOne({
      $or: [{ user: peserta.userId }, { email: peserta.email }],
      date: dateIso,
    });

    if (!legacyRec || !isLegacyDevAdjustedRecord(legacyRec)) {
      return res.status(404).json({
        message:
          "Catatan absensi penyesuaian lama pada tanggal ini tidak ditemukan.",
      });
    }

    await Absensi.deleteOne({ _id: legacyRec._id });

    const unlock = await IzinUnlock.findOneAndUpdate(
      { user: peserta.userId, date: dateIso },
      {
        $set: {
          user: peserta.userId,
          email: peserta.email,
          date: dateIso,
          status: "pending",
          internalNote: "Dialihkan ke pengisian mandiri peserta",
          openedByEmail: req.developer?.email || "",
        },
        $unset: {
          completedAt: "",
          absensiId: "",
          logbookId: "",
        },
      },
      { upsert: true, new: true },
    );

    return res.json({
      success: true,
      message: `Catatan lama tanggal ${dateIso} dibersihkan dan popup pengisian Izin + Logbook kini aktif untuk peserta.`,
      unlock,
    });
  } catch (err) {
    console.error("[DEV PANEL RESET LEGACY ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengalihkan catatan absensi ke peserta" });
  }
};

/* ================= GET /api/dev-panel/audit-izin ================= */
export const getDeveloperIzinAuditLog = async (
  _req: DeveloperRequest,
  res: Response,
) => {
  try {
    const [unlocks, pesertaList] = await Promise.all([
      IzinUnlock.find()
        .sort({ updatedAt: -1, createdAt: -1 })
        .limit(100)
        .lean<any[]>(),
      resolveApprovedPesertaContext(),
    ]);

    const pesertaByEmail = new Map<string, ResolvedDeveloperPeserta>();
    for (const ps of pesertaList) {
      pesertaByEmail.set(ps.email, ps);
    }

    const absensiIds = unlocks
      .map((u) => u.absensiId)
      .filter(Boolean);
    const absensiDocs =
      absensiIds.length > 0
        ? await Absensi.find({ _id: { $in: absensiIds } })
            .select("izinNote dailyScore")
            .lean<any[]>()
        : [];
    const absensiMap = new Map(
      absensiDocs.map((a) => [String(a._id), a]),
    );

    const items = unlocks.map((u) => {
      const em = String(u.email || "")
        .trim()
        .toLowerCase();
      const ps = pesertaByEmail.get(em);
      const absDoc = u.absensiId ? absensiMap.get(String(u.absensiId)) : null;

      return {
        _id: String(u._id),
        date: u.date,
        email: em,
        namaPeserta: ps?.nama || em,
        posisi: ps?.posisi || "-",
        subPosisi: ps?.subPosisi || "",
        status: u.status,
        internalNote: u.internalNote || "",
        izinNote: absDoc?.izinNote || "",
        completedAt: u.completedAt || null,
        createdAt: u.createdAt,
        dailyScore: absDoc?.dailyScore ?? (u.status === "completed" ? 100 : 0),
      };
    });

    return res.json({ data: items });
  } catch (err) {
    console.error("[DEV PANEL AUDIT LOG ERROR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memuat riwayat pembukaan izin" });
  }
};
