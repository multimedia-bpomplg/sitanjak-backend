import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import fs from "fs";
import Pendaftaran from "../models/pendaftaran";
import User from "../models/User";
import Role from "../models/Role";
import Logbook from "../models/Logbook";
import LaporanAkhir from "../models/LaporanAkhir";
import Feedback from "../models/Feedback";
import SuratSelesaiMagang from "../models/SuratSelesaiMagang";
import SertifikatMagang from "../models/SertifikatMagang";
import { sendEmail } from "../utils/sendEmail";
import { mentorEmailTemplate } from "../utils/mentorEmailTemplate";
import { getHolidayConfigSets } from "../services/holidayService";
import {
  getMissedCutoffDateWib,
  getWorkdaysInRange,
  parseDateIso,
} from "../utils/absensiScoring";
import {
  canMentorGuidePeserta,
  isMatchingMentorFormasi,
} from "../utils/formasiMentor";
import {
  FUNGSI_PENGUJIAN_KEY,
  PENGUJIAN_SUB_BAGIAN,
  getFungsiPengujianPesertaContext,
  isFungsiPengujianPosisi,
  normalizePengujianSubBagian,
} from "../utils/pengujianScope";
import { downloadLogbookByUserPDF } from "./pdfdownload";

const toWibIsoDate = (value?: unknown): string | null => {
  if (!value) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  }
  const date = new Date(value as string | Date);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
};

const diffCalendarDaysIso = (targetIso: string, baseIso: string): number | null => {
  const [ty, tm, td] = targetIso.split("-").map(Number);
  const [by, bm, bd] = baseIso.split("-").map(Number);
  if (!ty || !tm || !td || !by || !bm || !bd) return null;
  const targetUtc = Date.UTC(ty, tm - 1, td);
  const baseUtc = Date.UTC(by, bm - 1, bd);
  return Math.round((targetUtc - baseUtc) / (1000 * 60 * 60 * 24));
};

/* ================= DASHBOARD SUMMARY (KHUSUS FUNGSI PENGUJIAN) ================= */
export const getAdminPengujianDashboardSummary = async (
  req: any,
  res: Response,
) => {
  try {
    const currentUserId = req.user?.id;
    const [currentUser, roleMentor, rolePeserta, ctx] = await Promise.all([
      User.findById(currentUserId).select("name email").lean(),
      Role.findOne({ name: "mentor" }).lean(),
      Role.findOne({ name: "peserta" }).lean(),
      getFungsiPengujianPesertaContext(),
    ]);

    const todayIso = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Jakarta",
    });

    const userIdArray = Array.from(ctx.userIdSet);
    const emailArray = Array.from(ctx.emailSet);

    const [
      mentorUsers,
      pesertaUsers,
      logbooks,
      laporanList,
      feedbackList,
      suratDocs,
      sertifikatDocs,
    ] = await Promise.all([
      roleMentor && (roleMentor as any)._id
        ? User.find({ roles: (roleMentor as any)._id })
            .select("name email status posisiMentor")
            .lean()
        : Promise.resolve([]),
      rolePeserta && (rolePeserta as any)._id && emailArray.length > 0
        ? User.find({
            roles: (rolePeserta as any)._id,
            email: { $in: emailArray },
          })
            .select("status email")
            .lean()
        : Promise.resolve([]),
      userIdArray.length > 0
        ? Logbook.find({ user: { $in: userIdArray } })
            .select("user approvalStatus")
            .lean()
        : Promise.resolve([]),
      userIdArray.length > 0
        ? LaporanAkhir.find({ user: { $in: userIdArray } })
            .select("user status")
            .lean()
        : Promise.resolve([]),
      userIdArray.length > 0
        ? Feedback.find({ user: { $in: userIdArray } })
            .select("user mentorResponse")
            .lean()
        : Promise.resolve([]),
      emailArray.length > 0
        ? SuratSelesaiMagang.find({ email: { $in: emailArray } })
            .select("email")
            .lean()
        : Promise.resolve([]),
      emailArray.length > 0
        ? SertifikatMagang.find({ email: { $in: emailArray } })
            .select("email")
            .lean()
        : Promise.resolve([]),
    ]);

    const suratEmailSet = new Set(
      suratDocs
        .map((s: any) => String(s.email || "").trim().toLowerCase())
        .filter(Boolean),
    );
    const sertifikatEmailSet = new Set(
      sertifikatDocs
        .map((s: any) => String(s.email || "").trim().toLowerCase())
        .filter(Boolean),
    );

    const subBagianMap = new Map<
      string,
      {
        title: string;
        total: number;
        aktif: number;
        belumMulai: number;
        selesai: number;
        tanpaMentor: number;
      }
    >();

    for (const sub of PENGUJIAN_SUB_BAGIAN) {
      subBagianMap.set(sub, {
        title: sub,
        total: 0,
        aktif: 0,
        belumMulai: 0,
        selesai: 0,
        tanpaMentor: 0,
      });
    }

    const pengujianMentors = (mentorUsers as any[]).filter((m) =>
      isMatchingMentorFormasi(FUNGSI_PENGUJIAN_KEY, m.posisiMentor),
    );
    const mentorAktif = pengujianMentors.filter(
      (m) => m.status === "Aktif",
    ).length;

    const mentorStatsMap = new Map<
      string,
      {
        _id: string;
        name: string;
        email: string;
        status: string;
        total: number;
        aktif: number;
        belumMulai: number;
        selesai: number;
      }
    >();

    for (const m of pengujianMentors) {
      const mId = String(m._id);
      mentorStatsMap.set(mId, {
        _id: mId,
        name: m.name || "Mentor",
        email: m.email || "",
        status: m.status || "Aktif",
        total: 0,
        aktif: 0,
        belumMulai: 0,
        selesai: 0,
      });
    }

    let totalPesertaDisetujui = 0;
    let pesertaSedangMagang = 0;
    let pesertaBelumMulai = 0;
    let pesertaSelesai = 0;
    let pesertaTanpaMentor = 0;

    const chartPeserta: Array<{
      subPosisi: string;
      effectiveStatus: "Sedang Magang" | "Belum Mulai" | "Selesai Magang";
      tanggalMulaiMagang: string;
      tanggalSelesaiMagang: string;
      hasMentor: boolean;
    }> = [];

    const pesertaAkanSelesai: Array<{
      pendaftaranId: string;
      nama: string;
      email: string;
      posisi: string;
      subPosisi: string;
      asal: { jenis?: string; nama?: string } | null;
      tanggalMulaiMagang: string;
      tanggalSelesaiMagang: string;
      sisaHari: number;
      mentor: { name?: string; email?: string; posisiMentor?: string } | null;
      hasSuratSelesai: boolean;
      hasSertifikat: boolean;
    }> = [];

    for (const ps of ctx.pesertaList) {
      if (ps.statusMagang === "Tidak Magang") continue;
      totalPesertaDisetujui += 1;

      const subKey = ps.subPosisi || "Belum Ditentukan";
      if (!subBagianMap.has(subKey)) {
        subBagianMap.set(subKey, {
          title: subKey,
          total: 0,
          aktif: 0,
          belumMulai: 0,
          selesai: 0,
          tanpaMentor: 0,
        });
      }
      const subStat = subBagianMap.get(subKey)!;
      subStat.total += 1;

      const mentorKey = ps.mentor?._id
        ? String(ps.mentor._id)
        : ps.mentor?.email
          ? ps.mentor.email.trim().toLowerCase()
          : "";
      let mentorStat = mentorKey ? mentorStatsMap.get(mentorKey) : undefined;
      if (ps.mentor && !mentorStat && mentorKey) {
        mentorStat = {
          _id: mentorKey,
          name: ps.mentor.name || "Mentor",
          email: ps.mentor.email || "",
          status: "Aktif",
          total: 0,
          aktif: 0,
          belumMulai: 0,
          selesai: 0,
        };
        mentorStatsMap.set(mentorKey, mentorStat);
      }

      if (!ps.mentor) {
        pesertaTanpaMentor += 1;
        subStat.tanpaMentor += 1;
      } else if (mentorStat) {
        mentorStat.total += 1;
      }

      const startIso = toWibIsoDate(ps.tanggalMulaiMagang);
      const endIso = toWibIsoDate(ps.tanggalSelesaiMagang);

      let effectiveStatus: "Sedang Magang" | "Belum Mulai" | "Selesai Magang" =
        "Sedang Magang";

      if (ps.statusMagang === "Selesai Magang") {
        effectiveStatus = "Selesai Magang";
        pesertaSelesai += 1;
        subStat.selesai += 1;
        if (mentorStat) mentorStat.selesai += 1;
      } else if (startIso && todayIso < startIso) {
        effectiveStatus = "Belum Mulai";
        pesertaBelumMulai += 1;
        subStat.belumMulai += 1;
        if (mentorStat) mentorStat.belumMulai += 1;
      } else if (endIso && todayIso > endIso) {
        effectiveStatus = "Selesai Magang";
        pesertaSelesai += 1;
        subStat.selesai += 1;
        if (mentorStat) mentorStat.selesai += 1;
      } else {
        effectiveStatus = "Sedang Magang";
        pesertaSedangMagang += 1;
        subStat.aktif += 1;
        if (mentorStat) mentorStat.aktif += 1;
        if (endIso) {
          const sisaHari = diffCalendarDaysIso(endIso, todayIso);
          if (sisaHari !== null && sisaHari >= 0 && sisaHari <= 10) {
            const emailKey = ps.email.trim().toLowerCase();
            pesertaAkanSelesai.push({
              pendaftaranId: ps.pendaftaranId,
              nama: ps.nama,
              email: ps.email,
              posisi: ps.posisi,
              subPosisi: ps.subPosisi || "",
              asal: ps.asal,
              tanggalMulaiMagang: ps.tanggalMulaiMagang,
              tanggalSelesaiMagang: endIso,
              sisaHari,
              mentor: ps.mentor,
              hasSuratSelesai: Boolean(emailKey && suratEmailSet.has(emailKey)),
              hasSertifikat: Boolean(
                emailKey && sertifikatEmailSet.has(emailKey),
              ),
            });
          }
        }
      }

      chartPeserta.push({
        subPosisi: subKey,
        effectiveStatus,
        tanggalMulaiMagang: startIso || ps.tanggalMulaiMagang || "",
        tanggalSelesaiMagang: endIso || ps.tanggalSelesaiMagang || "",
        hasMentor: Boolean(ps.mentor),
      });
    }

    pesertaAkanSelesai.sort(
      (a, b) => a.sisaHari - b.sisaHari || a.nama.localeCompare(b.nama, "id-ID"),
    );

    const mentorStats = Array.from(mentorStatsMap.values()).sort(
      (a, b) => b.total - a.total || a.name.localeCompare(b.name, "id-ID"),
    );

    const logbookMenunggu = (logbooks as any[]).filter(
      (l) => !l.approvalStatus || l.approvalStatus === "menunggu",
    ).length;
    const laporanAkhirMenunggu = (laporanList as any[]).filter(
      (l) => !l.status || l.status === "Menunggu",
    ).length;
    const feedbackBelumDirespon = (feedbackList as any[]).filter(
      (f) => !f.mentorResponse || String(f.mentorResponse).trim() === "",
    ).length;

    return res.json({
      admin: currentUser
        ? {
            name: (currentUser as any).name,
            email: (currentUser as any).email,
          }
        : null,
      summary: {
        totalPesertaDisetujui,
        pesertaSedangMagang,
        pesertaBelumMulai,
        pesertaSelesai,
        pesertaTanpaMentor,
        pesertaAkanSelesaiH10: pesertaAkanSelesai.length,
        totalAkunPeserta: pesertaUsers.length,
        akunPesertaAktif: (pesertaUsers as any[]).filter(
          (u) => u.status === "Aktif",
        ).length,
        totalMentor: pengujianMentors.length,
        mentorAktif,
        totalLogbook: logbooks.length,
        logbookMenunggu,
        totalLaporanAkhir: laporanList.length,
        laporanAkhirMenunggu,
        totalFeedback: feedbackList.length,
        feedbackBelumDirespon,
      },
      subBagianStats: Array.from(subBagianMap.values()),
      chartPeserta,
      mentorStats,
      pesertaAkanSelesai,
    });
  } catch (error) {
    console.error("[GET ADMIN PENGUJIAN DASHBOARD SUMMARY]", error);
    return res.status(500).json({
      message: "Gagal memuat ringkasan dashboard admin pengujian",
    });
  }
};

/* ================= GET PESERTA DISETUJUI (KHUSUS PENGUJIAN) ================= */
export const getPengujianPesertaDisetujui = async (
  _req: Request,
  res: Response,
) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext({
      includeAcademicFallback: true,
    });
    return res.json(ctx.pesertaList);
  } catch (err) {
    console.error("[GET PENGUJIAN PESERTA DISETUJUI]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil data peserta fungsi pengujian" });
  }
};

/* ================= GET MENTOR (KHUSUS PENGUJIAN) ================= */
export const getPengujianMentors = async (_req: Request, res: Response) => {
  try {
    const roleMentor = await Role.findOne({ name: "mentor" }).lean();
    if (!roleMentor) return res.json([]);

    const mentors = await User.find({ roles: (roleMentor as any)._id })
      .select(
        "_id name email status posisiMentor isMentorPkpa nip wa roles createdAt",
      )
      .populate("roles", "name")
      .sort({ createdAt: -1 })
      .lean();

    const filtered = (mentors as any[])
      .filter(
        (m) =>
          isMatchingMentorFormasi(FUNGSI_PENGUJIAN_KEY, m.posisiMentor) ||
          Boolean(m.isMentorPkpa),
      )
      .map((u) => ({
        ...u,
        isMentorPkpa: Boolean(u.isMentorPkpa),
        roles: Array.isArray(u.roles)
          ? u.roles.map((r: any) => r?.name).filter(Boolean)
          : ["mentor"],
      }));

    return res.json(filtered);
  } catch (err) {
    console.error("[GET PENGUJIAN MENTORS]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil data mentor fungsi pengujian" });
  }
};

/* ================= BUAT MENTOR (KHUSUS PENGUJIAN) ================= */
export const createPengujianMentor = async (req: Request, res: Response) => {
  try {
    const rawName = String(req.body?.name || "").trim();
    const rawEmail = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const nip = String(req.body?.nip || "").trim();
    const wa = String(req.body?.wa || "").trim();

    if (!rawName || !rawEmail || !password || !nip || !wa) {
      return res.status(400).json({
        message: "Nama, email, NIP, nomor WhatsApp, dan password wajib diisi",
      });
    }

    const escapedEmail = rawEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exists = await User.findOne({
      email: { $regex: new RegExp(`^${escapedEmail}$`, "i") },
    });
    if (exists) {
      return res.status(409).json({ message: "Email sudah terdaftar" });
    }

    let mentorRole = await Role.findOne({ name: "mentor" });
    if (!mentorRole) {
      mentorRole = await Role.create({ name: "mentor", description: "mentor role" });
    }

    const hashed = await bcrypt.hash(password, 10);

    // Paksa posisiMentor tetap "Fungsi Pengujian" agar tidak bisa membuat mentor formasi lain
    const mentor = await User.create({
      name: rawName,
      email: rawEmail,
      password: hashed,
      roles: [mentorRole._id],
      status: "Aktif",
      posisiMentor: FUNGSI_PENGUJIAN_KEY,
      nip,
      wa,
    });

    let emailSent = true;
    try {
      await sendEmail({
        to: rawEmail,
        subject: "Akun Mentor Magang",
        html: mentorEmailTemplate({
          name: rawName,
          email: rawEmail,
          password,
          role: "Mentor",
          pesertaBimbingan: [],
        }),
      });
    } catch (mailError) {
      emailSent = false;
      console.error("[CREATE PENGUJIAN MENTOR EMAIL ERROR]", mailError);
    }

    return res.status(201).json({
      message: emailSent
        ? "Akun mentor Fungsi Pengujian berhasil dibuat & email terkirim"
        : "Akun mentor Fungsi Pengujian berhasil dibuat (pengiriman email gagal)",
      emailSent,
      mentor: {
        _id: mentor._id,
        name: mentor.name,
        email: mentor.email,
        nip: mentor.nip,
        wa: mentor.wa,
        posisiMentor: mentor.posisiMentor,
        status: mentor.status,
      },
    });
  } catch (err) {
    console.error("[CREATE PENGUJIAN MENTOR]", err);
    return res
      .status(500)
      .json({ message: "Gagal membuat akun mentor fungsi pengujian" });
  }
};

/* ================= UPDATE MENTOR (KHUSUS PENGUJIAN) ================= */
export const updatePengujianMentor = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const rawName = String(req.body?.name || "").trim();
    const rawEmail = String(req.body?.email || "").trim().toLowerCase();
    const nip = String(req.body?.nip || "").trim();
    const wa = String(req.body?.wa || "").trim();
    const password = req.body?.password;

    if (!rawName || !rawEmail || !nip || !wa) {
      return res.status(400).json({
        message: "Nama, email, NIP, dan nomor WhatsApp wajib diisi",
      });
    }

    const mentor: any = await User.findById(id).populate("roles", "name");
    if (!mentor) {
      return res.status(404).json({ message: "Akun mentor tidak ditemukan" });
    }

    const roleNames: string[] = Array.isArray(mentor.roles)
      ? mentor.roles.map((r: any) => r?.name).filter(Boolean)
      : [];
    if (
      !roleNames.includes("mentor") ||
      !isMatchingMentorFormasi(FUNGSI_PENGUJIAN_KEY, mentor.posisiMentor)
    ) {
      return res.status(403).json({
        message:
          "Admin Pengujian hanya dapat mengelola mentor pada formasi Fungsi Pengujian",
      });
    }

    const escapedEmail = rawEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const emailConflict = await User.findOne({
      _id: { $ne: id },
      email: { $regex: new RegExp(`^${escapedEmail}$`, "i") },
    });
    if (emailConflict) {
      return res
        .status(409)
        .json({ message: "Email sudah digunakan oleh akun lain" });
    }

    mentor.name = rawName;
    mentor.email = rawEmail;
    mentor.nip = nip;
    mentor.wa = wa;
    mentor.posisiMentor = FUNGSI_PENGUJIAN_KEY;

    if (typeof password === "string" && password.trim().length > 0) {
      if (password.trim().length < 8) {
        return res
          .status(400)
          .json({ message: "Password baru minimal 8 karakter" });
      }
      mentor.password = await bcrypt.hash(password.trim(), 10);
      mentor.passwordChangedAt = new Date();
    }

    await mentor.save();

    return res.json({
      message: "Akun mentor Fungsi Pengujian berhasil diperbarui",
      mentor: {
        _id: mentor._id,
        name: mentor.name,
        email: mentor.email,
        nip: mentor.nip,
        wa: mentor.wa,
        posisiMentor: mentor.posisiMentor,
        status: mentor.status,
      },
    });
  } catch (err) {
    console.error("[UPDATE PENGUJIAN MENTOR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memperbarui akun mentor fungsi pengujian" });
  }
};

/* ================= AKTIF / NONAKTIF MENTOR (KHUSUS PENGUJIAN) ================= */
async function setPengujianMentorStatus(
  req: Request,
  res: Response,
  nextStatus: "Aktif" | "Nonaktif",
) {
  try {
    const mentor: any = await User.findById(req.params.id).populate(
      "roles",
      "name",
    );
    if (!mentor) {
      return res.status(404).json({ message: "Akun mentor tidak ditemukan" });
    }

    const roleNames: string[] = Array.isArray(mentor.roles)
      ? mentor.roles.map((r: any) => r?.name).filter(Boolean)
      : [];
    if (
      !roleNames.includes("mentor") ||
      !isMatchingMentorFormasi(FUNGSI_PENGUJIAN_KEY, mentor.posisiMentor)
    ) {
      return res.status(403).json({
        message:
          "Admin Pengujian hanya dapat mengubah status mentor formasi Fungsi Pengujian",
      });
    }

    mentor.status = nextStatus;
    await mentor.save();

    return res.json({
      message: `Akun mentor berhasil ${nextStatus === "Aktif" ? "diaktifkan" : "dinonaktifkan"}`,
    });
  } catch (err) {
    console.error("[SET PENGUJIAN MENTOR STATUS]", err);
    return res.status(500).json({
      message: `Gagal ${nextStatus === "Aktif" ? "mengaktifkan" : "menonaktifkan"} akun mentor`,
    });
  }
}

export const nonaktifkanPengujianMentor = async (
  req: Request,
  res: Response,
) => setPengujianMentorStatus(req, res, "Nonaktif");

export const aktifkanPengujianMentor = async (req: Request, res: Response) =>
  setPengujianMentorStatus(req, res, "Aktif");

/* ================= UBAH MENTOR PESERTA (KHUSUS PENGUJIAN) ================= */
export const updatePengujianPesertaMentor = async (
  req: Request,
  res: Response,
) => {
  try {
    const { email, mentorId } = req.body || {};

    if (!email || !mentorId) {
      return res.status(400).json({ message: "Email & mentorId wajib diisi" });
    }

    const mentor = await User.findById(mentorId);
    if (!mentor) {
      return res.status(404).json({ message: "Mentor tidak ditemukan" });
    }

    if (mentor.status === "Nonaktif") {
      return res
        .status(400)
        .json({ message: "Mentor berstatus nonaktif tidak dapat dipilih" });
    }

    const pendaftaran = await Pendaftaran.findById(req.params.id);
    if (!pendaftaran) {
      return res.status(404).json({ message: "Pendaftaran tidak ditemukan" });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const peserta = (pendaftaran.peserta || []).find(
      (p: any) => p.email?.trim().toLowerCase() === normalizedEmail,
    );

    if (!peserta) {
      return res.status(404).json({ message: "Peserta tidak ditemukan" });
    }

    // Proteksi keras: Admin Pengujian hanya boleh mengubah mentor peserta di formasi Fungsi Pengujian
    if (!isFungsiPengujianPosisi(peserta.posisi)) {
      return res.status(403).json({
        message:
          "Admin Pengujian hanya dapat mengubah mentor peserta pada formasi Fungsi Pengujian",
      });
    }

    if (!canMentorGuidePeserta(peserta, mentor)) {
      return res.status(400).json({
        message: `Mentor yang dipilih tidak memiliki akses untuk membimbing peserta ini (${peserta.posisi})`,
      });
    }

    peserta.mentor = mentorId;
    await pendaftaran.save();

    const populated = await Pendaftaran.findById(req.params.id).populate(
      "peserta.mentor",
      "name email posisiMentor isMentorPkpa",
    );

    return res.json({
      message: "Mentor peserta Fungsi Pengujian berhasil diperbarui",
      data: populated,
    });
  } catch (err) {
    console.error("[UPDATE PENGUJIAN PESERTA MENTOR]", err);
    return res
      .status(500)
      .json({ message: "Gagal memperbarui mentor peserta" });
  }
};

/* ================= TENTUKAN / UBAH SUB-BAGIAN PESERTA PENGUJIAN ================= */
export const updatePengujianPesertaSubBagian = async (
  req: Request,
  res: Response,
) => {
  try {
    const { email, subPosisi } = req.body || {};

    if (!email || !subPosisi) {
      return res.status(400).json({
        message: "Email dan sub-bagian pengujian wajib diisi",
      });
    }

    const canonicalSubBagian = normalizePengujianSubBagian(subPosisi);
    if (
      !(PENGUJIAN_SUB_BAGIAN as readonly string[]).includes(canonicalSubBagian)
    ) {
      return res.status(400).json({
        message:
          "Sub-bagian pengujian tidak valid. Pilih salah satu dari 5 sub-bagian Fungsi Pengujian.",
      });
    }

    const pendaftaran = await Pendaftaran.findById(req.params.id);
    if (!pendaftaran) {
      return res.status(404).json({ message: "Pendaftaran tidak ditemukan" });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const peserta = (pendaftaran.peserta || []).find(
      (p: any) => p.email?.trim().toLowerCase() === normalizedEmail,
    );

    if (!peserta) {
      return res.status(404).json({ message: "Peserta tidak ditemukan" });
    }

    if (!isFungsiPengujianPosisi(peserta.posisi)) {
      return res.status(403).json({
        message:
          "Admin Pengujian hanya dapat menentukan bagian peserta pada formasi Fungsi Pengujian",
      });
    }

    peserta.posisi = FUNGSI_PENGUJIAN_KEY;
    peserta.subPosisi = canonicalSubBagian;
    await pendaftaran.save();

    return res.json({
      message: `Sub-bagian peserta berhasil ditetapkan ke ${canonicalSubBagian}`,
      data: {
        pendaftaranId: String(pendaftaran._id),
        email: normalizedEmail,
        posisi: peserta.posisi,
        subPosisi: peserta.subPosisi,
      },
    });
  } catch (err) {
    console.error("[UPDATE PENGUJIAN PESERTA SUB-BAGIAN]", err);
    return res
      .status(500)
      .json({ message: "Gagal memperbarui sub-bagian peserta" });
  }
};

/* ================= DOKUMEN STATUS READ-ONLY (SURAT SELESAI & SERTIFIKAT) ================= */
export const getPengujianSuratSelesai = async (_req: Request, res: Response) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext();
    const emails = Array.from(ctx.emailSet);
    if (emails.length === 0) return res.json([]);
    const list = await SuratSelesaiMagang.find({ email: { $in: emails } })
      .sort({ createdAt: -1 })
      .lean();
    return res.json(list);
  } catch (err) {
    console.error("[GET PENGUJIAN SURAT SELESAI]", err);
    return res.status(500).json({ message: "Gagal mengambil data surat selesai" });
  }
};

export const getPengujianSertifikat = async (_req: Request, res: Response) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext();
    const emails = Array.from(ctx.emailSet);
    if (emails.length === 0) return res.json([]);
    const list = await SertifikatMagang.find({ email: { $in: emails } })
      .sort({ createdAt: -1 })
      .lean();
    return res.json(list);
  } catch (err) {
    console.error("[GET PENGUJIAN SERTIFIKAT]", err);
    return res.status(500).json({ message: "Gagal mengambil data sertifikat" });
  }
};

/* ================= MONITORING LOGBOOK (KHUSUS PENGUJIAN) ================= */
export const getPengujianLogbookMonitoring = async (
  _req: Request,
  res: Response,
) => {
  try {
    const [ctx, activeUsers, holidayConfig] = await Promise.all([
      getFungsiPengujianPesertaContext(),
      User.find().select("_id name email").lean(),
      getHolidayConfigSets(),
    ]);

    const userIds = Array.from(ctx.userIdSet);
    const logbooks =
      userIds.length > 0
        ? await Logbook.find({ user: { $in: userIds } })
            .populate("user", "name email")
            .populate("approvedBy", "name email")
            .sort({ date: -1 })
            .lean()
        : [];

    const { holidayDates, overrideWorkdays } = holidayConfig;
    const cutoffDate = getMissedCutoffDateWib();

    const userByEmail = new Map<
      string,
      { _id: string; name: string; email: string }
    >();
    const userById = new Map<
      string,
      { _id: string; name: string; email: string }
    >();
    for (const u of activeUsers as any[]) {
      const uid = u._id?.toString();
      if (!uid) continue;
      const emailLower = String(u.email || "").trim().toLowerCase();
      const entry = { _id: uid, name: u.name || "Peserta", email: emailLower };
      userById.set(uid, entry);
      if (emailLower) userByEmail.set(emailLower, entry);
    }

    const logbooksByUserId = new Map<string, any[]>();
    for (const lb of logbooks as any[]) {
      const uid = lb.user?._id ? lb.user._id.toString() : lb.user?.toString();
      if (!uid) continue;
      const arr = logbooksByUserId.get(uid) || [];
      arr.push(lb);
      logbooksByUserId.set(uid, arr);
    }

    const monitoringMap = new Map<string, any>();

    for (const ps of ctx.pesertaList) {
      if (ps.statusMagang === "Tidak Magang") continue;
      const emailLower = ps.email.trim().toLowerCase();
      const resolvedUser =
        (ps.userId && userById.get(ps.userId)) ||
        (emailLower && userByEmail.get(emailLower)) ||
        null;

      const keyId = resolvedUser?._id || emailLower;
      if (!keyId || monitoringMap.has(keyId)) continue;

      const userLogbooks = resolvedUser
        ? logbooksByUserId.get(resolvedUser._id) || []
        : [];

      let approvedLogbooks = 0;
      let pendingLogbooks = 0;
      let rejectedLogbooks = 0;
      let revisiLogbooks = 0;
      const filledDateSet = new Set<string>();

      for (const lb of userLogbooks) {
        if (lb.date) filledDateSet.add(String(lb.date).trim());
        if (lb.approvalStatus === "disetujui") approvedLogbooks += 1;
        else if (lb.approvalStatus === "ditolak") rejectedLogbooks += 1;
        else if (lb.approvalStatus === "revisi") revisiLogbooks += 1;
        else pendingLogbooks += 1;
      }

      const startIso = parseDateIso(ps.tanggalMulaiMagang);
      const endIso = parseDateIso(ps.tanggalSelesaiMagang);
      const capEndIso = endIso && endIso < cutoffDate ? endIso : cutoffDate;

      const expectedWorkdays =
        startIso && capEndIso >= startIso
          ? getWorkdaysInRange(
              startIso,
              capEndIso,
              holidayDates,
              overrideWorkdays,
            )
          : [];
      const missedDates = expectedWorkdays
        .filter((d) => !filledDateSet.has(d))
        .sort((a, b) => b.localeCompare(a));

      monitoringMap.set(keyId, {
        _id: resolvedUser?._id || `peserta_${emailLower}`,
        name: ps.nama || resolvedUser?.name || "Peserta Magang",
        email: emailLower || resolvedUser?.email || "-",
        posisi: ps.posisi || FUNGSI_PENGUJIAN_KEY,
        subPosisi: normalizePengujianSubBagian(ps.subPosisi),
        mentorName: ps.mentor?.name || "Belum Ditentukan",
        tanggalMulaiMagang: ps.tanggalMulaiMagang || "",
        tanggalSelesaiMagang: ps.tanggalSelesaiMagang || "",
        statusMagang: ps.statusMagang || "Menunggu",
        totalLogbooks: userLogbooks.length,
        approvedLogbooks,
        pendingLogbooks,
        rejectedLogbooks,
        revisiLogbooks,
        missedCount: missedDates.length,
        missedDates,
        expectedWorkdaysCount: expectedWorkdays.length,
      });
    }

    const pesertaMonitoring = Array.from(monitoringMap.values());
    const calendarCounts: Record<
      string,
      { total: number; approved: number; pending: number; rejected: number; revisi: number }
    > = {};

    for (const lb of logbooks as any[]) {
      const dateStr = lb.date ? String(lb.date).trim() : "";
      if (!dateStr) continue;
      if (!calendarCounts[dateStr]) {
        calendarCounts[dateStr] = {
          total: 0,
          approved: 0,
          pending: 0,
          rejected: 0,
          revisi: 0,
        };
      }
      calendarCounts[dateStr].total += 1;
      if (lb.approvalStatus === "disetujui") calendarCounts[dateStr].approved += 1;
      else if (lb.approvalStatus === "ditolak") calendarCounts[dateStr].rejected += 1;
      else if (lb.approvalStatus === "revisi") calendarCounts[dateStr].revisi += 1;
      else calendarCounts[dateStr].pending += 1;
    }

    const pesertaMetaByUser = new Map<string, any>();
    for (const row of pesertaMonitoring) {
      pesertaMetaByUser.set(row._id, row);
    }

    const enrichedLogbooks = (logbooks as any[]).map((lb) => {
      const uid = lb.user?._id ? lb.user._id.toString() : lb.user?.toString();
      const meta = uid ? pesertaMetaByUser.get(uid) : null;
      return {
        ...lb,
        posisi: meta?.posisi || FUNGSI_PENGUJIAN_KEY,
        subPosisi: meta?.subPosisi || "",
        mentorName: meta?.mentorName || "Belum Ditentukan",
      };
    });

    const summary = {
      totalPeserta: pesertaMonitoring.length,
      pesertaMissed: pesertaMonitoring.filter((p) => p.missedCount > 0).length,
      totalLogbooks: enrichedLogbooks.length,
      approvedLogbooks: enrichedLogbooks.filter(
        (l) => l.approvalStatus === "disetujui",
      ).length,
      pendingLogbooks: enrichedLogbooks.filter(
        (l) => !l.approvalStatus || l.approvalStatus === "menunggu",
      ).length,
      revisiLogbooks: enrichedLogbooks.filter(
        (l) => l.approvalStatus === "revisi",
      ).length,
      rejectedLogbooks: enrichedLogbooks.filter(
        (l) => l.approvalStatus === "ditolak",
      ).length,
    };

    return res.json({
      summary,
      pesertaMonitoring,
      calendarCounts,
      logbooks: enrichedLogbooks,
    });
  } catch (err) {
    console.error("[GET PENGUJIAN LOGBOOK MONITORING]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil monitoring logbook fungsi pengujian" });
  }
};

export const downloadPengujianLogbookPdf = async (req: any, res: Response) => {
  try {
    const { userId } = req.params;
    const ctx = await getFungsiPengujianPesertaContext();
    if (!ctx.userIdSet.has(String(userId))) {
      return res.status(403).json({
        message: "Peserta bukan bagian dari formasi Fungsi Pengujian",
      });
    }
    return downloadLogbookByUserPDF(req, res);
  } catch (err) {
    console.error("[DOWNLOAD PENGUJIAN LOGBOOK PDF]", err);
    return res.status(500).json({ message: "Gagal mengunduh PDF logbook" });
  }
};

/* ================= LAPORAN AKHIR (KHUSUS PENGUJIAN) ================= */
export const getPengujianLaporanAkhir = async (
  _req: Request,
  res: Response,
) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext();
    const userIds = Array.from(ctx.userIdSet);
    if (userIds.length === 0) return res.json([]);

    const laporanList = await LaporanAkhir.find({ user: { $in: userIds } })
      .populate("user", "name email")
      .populate("approvedByMentor", "name email")
      .sort({ createdAt: -1 });

    const result = laporanList
      .map((laporan) => {
        const obj: any = laporan.toObject();
        const uid = obj.user?._id?.toString() || "";
        const email = String(obj.user?.email || "").trim().toLowerCase();
        const meta =
          (uid && ctx.byUserId.get(uid)) ||
          (email && ctx.byEmail.get(email)) ||
          null;
        if (!meta) return null;

        return {
          ...obj,
          fileUrl: laporan.filePdf,
          mentor: meta.mentor || obj.approvedByMentor || null,
          posisi: meta.posisi,
          subPosisi: meta.subPosisi || "",
          jurusan: meta.jurusan,
          asal: meta.asal,
        };
      })
      .filter(Boolean);

    return res.json(result);
  } catch (err) {
    console.error("[GET PENGUJIAN LAPORAN AKHIR]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil laporan akhir fungsi pengujian" });
  }
};

async function servePengujianLaporanPdf(
  req: Request,
  res: Response,
  mode: "inline" | "attachment",
) {
  try {
    const { id } = req.params;
    const [laporan, ctx] = await Promise.all([
      LaporanAkhir.findById(id).populate("user", "email"),
      getFungsiPengujianPesertaContext(),
    ]);

    if (!laporan) {
      return res.status(404).json({ message: "Laporan tidak ditemukan" });
    }

    const uid = (laporan as any).user?._id
      ? String((laporan as any).user._id)
      : String((laporan as any).user || "");
    const email = (laporan as any).user?.email || "";
    if (!ctx.matchesIdentity(uid, email)) {
      return res.status(403).json({
        message: "Laporan ini bukan milik peserta Fungsi Pengujian",
      });
    }

    if (!fs.existsSync(laporan.filePdf)) {
      return res.status(404).json({ message: "File PDF tidak ditemukan" });
    }

    res.setHeader("Content-Type", "application/pdf");
    const prefix = mode === "attachment" ? "Laporan_Akhir_" : "";
    res.setHeader(
      "Content-Disposition",
      `${mode}; filename="${prefix}${laporan.fileName}"`,
    );

    const fileStream = fs.createReadStream(laporan.filePdf);
    fileStream.pipe(res);
  } catch (err) {
    console.error("[SERVE PENGUJIAN LAPORAN PDF]", err);
    return res.status(500).json({ message: "Gagal memproses PDF laporan akhir" });
  }
}

export const viewPengujianLaporanAkhirPdf = async (
  req: Request,
  res: Response,
) => servePengujianLaporanPdf(req, res, "inline");

export const downloadPengujianLaporanAkhirPdf = async (
  req: Request,
  res: Response,
) => servePengujianLaporanPdf(req, res, "attachment");

/* ================= FEEDBACK (KHUSUS PENGUJIAN) ================= */
export const getPengujianFeedback = async (_req: Request, res: Response) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext();
    const userIds = Array.from(ctx.userIdSet);
    if (userIds.length === 0) return res.json([]);

    const feedbackList = await Feedback.find({ user: { $in: userIds } })
      .populate("user", "name email")
      .populate("mentorRespondedBy", "name email")
      .sort({ createdAt: -1 });

    const enriched = feedbackList
      .map((fb) => {
        const fbObj: any = fb.toObject();
        const uid = fbObj.user?._id?.toString() || "";
        const email = String(fbObj.user?.email || "").trim().toLowerCase();
        const meta =
          (uid && ctx.byUserId.get(uid)) ||
          (email && ctx.byEmail.get(email)) ||
          null;
        if (!meta) return null;

        return {
          ...fbObj,
          mentor: meta.mentor || fbObj.mentorRespondedBy || null,
          posisi: meta.posisi,
          subPosisi: meta.subPosisi || "",
        };
      })
      .filter(Boolean);

    return res.json(enriched);
  } catch (err) {
    console.error("[GET PENGUJIAN FEEDBACK]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil feedback fungsi pengujian" });
  }
};

export const getPengujianFeedbackStatistics = async (
  _req: Request,
  res: Response,
) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext();
    const userIds = Array.from(ctx.userIdSet);
    const feedbackList =
      userIds.length > 0
        ? await Feedback.find({ user: { $in: userIds } })
        : [];

    const statistics = {
      total: feedbackList.length,
      sentToMentor: feedbackList.filter((f) => f.isFeedbackMentorSent).length,
      notSentToMentor: feedbackList.filter((f) => !f.isFeedbackMentorSent)
        .length,
      responded: feedbackList.filter((f) => f.mentorResponse).length,
      unresponded: feedbackList.filter(
        (f) => !f.mentorResponse && f.isFeedbackMentorSent,
      ).length,
      byMonth: {} as Record<string, number>,
      byStatus: {
        Dikirim: feedbackList.filter((f) => f.status === "Dikirim").length,
        Dibaca: feedbackList.filter((f) => f.status === "Dibaca").length,
        Direspon: feedbackList.filter((f) => f.status === "Direspon").length,
      },
    };

    for (const f of feedbackList) {
      if (f.month) {
        statistics.byMonth[f.month] = (statistics.byMonth[f.month] || 0) + 1;
      }
    }

    return res.json(statistics);
  } catch (err) {
    console.error("[GET PENGUJIAN FEEDBACK STATISTICS]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil statistik feedback fungsi pengujian" });
  }
};

export const getPengujianPesertaFeedbackSummary = async (
  _req: Request,
  res: Response,
) => {
  try {
    const ctx = await getFungsiPengujianPesertaContext();
    const userIds = Array.from(ctx.userIdSet);
    if (userIds.length === 0) return res.json([]);

    const feedbackList = await Feedback.find({ user: { $in: userIds } })
      .populate("user", "name email")
      .populate("mentorRespondedBy", "name email");

    const pesertaMap = new Map<string, any>();

    for (const feedback of feedbackList) {
      if (!feedback.user) continue;
      const user =
        typeof feedback.user === "object" && "name" in feedback.user
          ? (feedback.user as any)
          : null;
      if (!user) continue;

      const userId = user._id.toString();
      const userEmail = String(user.email || "").trim().toLowerCase();
      const meta =
        ctx.byUserId.get(userId) ||
        (userEmail ? ctx.byEmail.get(userEmail) : undefined);
      if (!meta) continue;

      const respondedBy =
        feedback.mentorRespondedBy &&
        typeof feedback.mentorRespondedBy === "object" &&
        "name" in feedback.mentorRespondedBy
          ? (feedback.mentorRespondedBy as any)
          : null;

      const assignedMentor =
        meta.mentor ||
        (respondedBy
          ? {
              _id: respondedBy._id?.toString() || "",
              name: respondedBy.name,
              email: respondedBy.email || "",
            }
          : null);

      if (!pesertaMap.has(userId)) {
        pesertaMap.set(userId, {
          _id: userId,
          name: user.name,
          email: user.email,
          posisi: meta.posisi,
          subPosisi: meta.subPosisi || "",
          mentor: assignedMentor,
          totalFeedback: 0,
          sentToMentor: 0,
          notSentToMentor: 0,
          responded: 0,
          unresponded: 0,
          feedbackMonths: [] as string[],
          lastFeedbackDate: null as Date | null,
        });
      }

      const peserta = pesertaMap.get(userId);
      peserta.totalFeedback += 1;

      if (feedback.isFeedbackMentorSent) {
        peserta.sentToMentor += 1;
        if (feedback.mentorResponse) peserta.responded += 1;
        else peserta.unresponded += 1;
      } else {
        peserta.notSentToMentor += 1;
      }

      if (feedback.month && !peserta.feedbackMonths.includes(feedback.month)) {
        peserta.feedbackMonths.push(feedback.month);
      }

      if (
        !peserta.lastFeedbackDate ||
        new Date((feedback as any).createdAt) >
          new Date(peserta.lastFeedbackDate)
      ) {
        peserta.lastFeedbackDate = (feedback as any).createdAt;
      }
    }

    pesertaMap.forEach((peserta) => {
      peserta.feedbackMonths.sort((a: string, b: string) => {
        const [yearA, monthA] = a.split("-").map(Number);
        const [yearB, monthB] = b.split("-").map(Number);
        if (yearA !== yearB) return yearB - yearA;
        return monthB - monthA;
      });
    });

    const pesertaArray = Array.from(pesertaMap.values()).sort((a, b) => {
      if (!a.lastFeedbackDate) return 1;
      if (!b.lastFeedbackDate) return -1;
      return (
        new Date(b.lastFeedbackDate).getTime() -
        new Date(a.lastFeedbackDate).getTime()
      );
    });

    return res.json(pesertaArray);
  } catch (err) {
    console.error("[GET PENGUJIAN PESERTA FEEDBACK SUMMARY]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil summary feedback fungsi pengujian" });
  }
};
