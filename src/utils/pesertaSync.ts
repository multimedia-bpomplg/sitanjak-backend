import fs from "fs";
import path from "path";
import Absensi from "../models/Absensi";
import EvaluasiMagang from "../models/EvaluasiMagang";
import Feedback from "../models/Feedback";
import Formasi from "../models/Formasi";
import IzinUnlock from "../models/IzinUnlock";
import LaporanAkhir from "../models/LaporanAkhir";
import Logbook from "../models/Logbook";
import Notification from "../models/Notification";
import Pendaftaran from "../models/pendaftaran";
import PenilaianAkhir from "../models/PenilaianAkhir";
import PushReminderLog from "../models/PushReminderLog";
import PushSubscription from "../models/PushSubscription";
import ResetPassword from "../models/ResetPassword";
import Role from "../models/Role";
import SertifikatMagang from "../models/SertifikatMagang";
import SuratSelesaiMagang from "../models/SuratSelesaiMagang";
import User from "../models/User";
import { cleanupAbsensiPhotosForUser } from "../services/absensiCleanupService";
import { KategoriMagang } from "./pesertaKategori";

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeEmail(value?: string | null): string {
  return String(value || "").trim().toLowerCase();
}

export async function findLinkedPesertaUser(
  linkedUserId?: unknown,
  email?: string | null,
  options?: {
    siblingEmails?: string[];
    excludeUserIds?: Set<string> | string[];
    duplicateUserIds?: Set<string>;
  },
) {
  const normalizedEmail = normalizeEmail(email);
  const excludedSet = new Set(
    Array.isArray(options?.excludeUserIds)
      ? options!.excludeUserIds
      : options?.excludeUserIds
        ? Array.from(options.excludeUserIds)
        : [],
  );

  if (normalizedEmail) {
    const byEmail = await User.findOne({
      email: { $regex: new RegExp(`^${escapeRegex(normalizedEmail)}$`, "i") },
    });
    if (byEmail && !excludedSet.has(String(byEmail._id))) {
      return byEmail;
    }
  }

  const uid = linkedUserId ? String(linkedUserId).trim() : "";
  if (uid && !excludedSet.has(uid)) {
    const byId = await User.findById(uid);
    if (byId) {
      const byIdEmail = normalizeEmail(byId.email);
      const siblingSet = new Set(
        (options?.siblingEmails || []).map((s) => normalizeEmail(s)).filter(Boolean),
      );
      const isSharedId = Boolean(options?.duplicateUserIds?.has(uid));
      const belongsToSibling = Boolean(byIdEmail && siblingSet.has(byIdEmail));

      if (!belongsToSibling && (!isSharedId || (normalizedEmail && byIdEmail === normalizedEmail))) {
        return byId;
      }
    }
  }

  return null;
}

export function collectDuplicatePesertaUserIds(pesertaList: Array<{ user?: unknown }>): Set<string> {
  const counts = new Map<string, number>();
  for (const p of pesertaList || []) {
    const uid = p?.user ? String(p.user).trim() : "";
    if (!uid) continue;
    counts.set(uid, (counts.get(uid) || 0) + 1);
  }
  const dups = new Set<string>();
  for (const [uid, count] of counts.entries()) {
    if (count > 1) dups.add(uid);
  }
  return dups;
}

export async function validatePesertaEmailChange(params: {
  newEmail: string;
  oldEmail: string;
  linkedUserId?: string;
  siblingEmails?: string[];
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const cleanNew = normalizeEmail(params.newEmail);
  const cleanOld = normalizeEmail(params.oldEmail);

  if (!cleanNew || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanNew)) {
    return { ok: false, message: "Format email peserta tidak valid." };
  }

  const hasSiblingDuplicate = (params.siblingEmails || []).some(
    (s) => normalizeEmail(s) === cleanNew,
  );
  if (hasSiblingDuplicate) {
    return {
      ok: false,
      message: `Email "${cleanNew}" sudah digunakan oleh peserta lain pada pendaftaran yang sama.`,
    };
  }

  if (cleanNew !== cleanOld) {
    const conflictQuery: Record<string, any> = {
      email: { $regex: new RegExp(`^${escapeRegex(cleanNew)}$`, "i") },
    };
    if (params.linkedUserId) {
      conflictQuery._id = { $ne: params.linkedUserId };
    }
    const existingUser = await User.findOne(conflictQuery).select("_id email");
    if (existingUser) {
      return {
        ok: false,
        message: `Email "${cleanNew}" sudah terdaftar pada akun pengguna lain.`,
      };
    }
  }

  return { ok: true };
}

export async function resolveNormalizedFormasiPosisi(
  posisiInput: string,
  subPosisiInput?: string | null,
  options?: { requireSubBagian?: boolean },
): Promise<
  | { ok: true; posisi: string; subPosisi: string }
  | { ok: false; message: string }
> {
  const norm = (v?: string | null) => String(v || "").trim().toLowerCase();
  const targetPosisi = norm(posisiInput);
  if (!targetPosisi) {
    return { ok: false, message: "Posisi / formasi wajib dipilih." };
  }

  const formasiDocs = await Formasi.find().lean<any[]>();
  const matched = formasiDocs.find(
    (f) => norm(f.title) === targetPosisi || norm(f.kode) === targetPosisi,
  );

  if (!matched) {
    return { ok: true, posisi: String(posisiInput).trim(), subPosisi: "" };
  }

  const subList: any[] = Array.isArray(matched.subBagian)
    ? matched.subBagian
    : [];
  if (subList.length === 0) {
    return { ok: true, posisi: matched.title, subPosisi: "" };
  }

  const targetSub = norm(subPosisiInput);
  if (!targetSub) {
    if (options?.requireSubBagian !== false) {
      return {
        ok: false,
        message: `Bagian / sub-posisi untuk "${matched.title}" wajib dipilih.`,
      };
    }
    return { ok: true, posisi: matched.title, subPosisi: "" };
  }

  const matchedSub = subList.find(
    (s) => norm(s.title) === targetSub || norm(s.kode) === targetSub,
  );
  if (!matchedSub) {
    return {
      ok: false,
      message: `Bagian "${subPosisiInput}" tidak valid untuk formasi "${matched.title}".`,
    };
  }

  return {
    ok: true,
    posisi: matched.title,
    subPosisi: matchedSub.title,
  };
}

export async function syncPesertaUserAndEmailReferences(params: {
  oldEmail: string;
  newEmail: string;
  linkedUserId?: unknown;
  siblingEmails?: string[];
  excludeUserIds?: Set<string> | string[];
  duplicateUserIds?: Set<string>;
  nama: string;
  wa: string;
  nim: string;
  nisn: string;
  jurusan: string;
  kategoriMagang: KategoriMagang;
  asalJenis: string;
}): Promise<{ syncedUserId?: string }> {
  const oldEmail = normalizeEmail(params.oldEmail);
  const newEmail = normalizeEmail(params.newEmail);
  const userDoc = await findLinkedPesertaUser(
    params.linkedUserId,
    oldEmail || newEmail,
    {
      siblingEmails: params.siblingEmails,
      excludeUserIds: params.excludeUserIds,
      duplicateUserIds: params.duplicateUserIds,
    },
  );

  if (userDoc) {
    userDoc.name = params.nama;
    userDoc.wa = params.wa;
    userDoc.nim = params.nim;
    userDoc.nisn = params.nisn;
    userDoc.jurusan = params.jurusan;
    userDoc.kategoriMagang = params.kategoriMagang;
    const upperAsal = String(params.asalJenis || "").trim().toUpperCase();
    userDoc.jenjangPendidikan =
      upperAsal === "SMK" || upperAsal === "SMA" || upperAsal === "SMA/SMK"
        ? "SMA/SMK"
        : "Mahasiswa";
    if (newEmail && newEmail !== normalizeEmail(userDoc.email)) {
      userDoc.email = newEmail;
    }
    await userDoc.save();
  }

  if (oldEmail && newEmail && oldEmail !== newEmail) {
    const emailFilter = {
      email: { $regex: new RegExp(`^${escapeRegex(oldEmail)}$`, "i") },
    };
    await Promise.all([
      Absensi.updateMany(emailFilter, { $set: { email: newEmail } }),
      EvaluasiMagang.updateMany(emailFilter, { $set: { email: newEmail } }),
      IzinUnlock.updateMany(emailFilter, { $set: { email: newEmail } }),
      PenilaianAkhir.updateMany(
        {
          pesertaEmail: {
            $regex: new RegExp(`^${escapeRegex(oldEmail)}$`, "i"),
          },
        },
        { $set: { pesertaEmail: newEmail } },
      ),
      SertifikatMagang.updateMany(emailFilter, { $set: { email: newEmail } }),
      SuratSelesaiMagang.updateMany(emailFilter, { $set: { email: newEmail } }),
      PushSubscription.updateMany(emailFilter, { $set: { email: newEmail } }),
    ]);
  }

  return { syncedUserId: userDoc ? String(userDoc._id) : undefined };
}

export function unlinkLocalUploadFile(storedPath?: string | null): void {
  if (!storedPath) return;
  const normalized = String(storedPath).trim().replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.startsWith("http://") ||
    normalized.startsWith("https://")
  ) {
    return;
  }

  const uploadsRoot = path.resolve(process.cwd(), "uploads");
  const stripped = normalized
    .replace(/^\/?uploads\//i, "")
    .replace(/^\/+/, "");
  if (!stripped) return;

  const fullPath = path.resolve(uploadsRoot, stripped);
  if (!fullPath.startsWith(uploadsRoot + path.sep)) return;

  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn("[UPLOAD CLEANUP WARN]", fullPath, err);
  }
}

export async function cleanupDeletedPesertaData(params: {
  email: string;
  linkedUserId?: unknown;
  siblingEmails?: string[];
  duplicateUserIds?: Set<string>;
  excludePendaftaranId?: string;
}): Promise<{ userDeleted: boolean }> {
  const cleanEmail = normalizeEmail(params.email);
  const userDoc = await findLinkedPesertaUser(
    params.linkedUserId,
    cleanEmail,
    {
      siblingEmails: params.siblingEmails,
      duplicateUserIds: params.duplicateUserIds,
    },
  );

  // Pastikan email/user ini tidak dipakai di pendaftaran lain
  const otherConditions: Record<string, any>[] = [];
  if (cleanEmail) {
    otherConditions.push({
      "peserta.email": {
        $regex: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i"),
      },
    });
  }
  if (userDoc) {
    otherConditions.push({ "peserta.user": userDoc._id });
  }

  const otherQuery: Record<string, any> =
    otherConditions.length > 0
      ? {
          $or: otherConditions,
          status: { $ne: "Ditolak" },
        }
      : {};
  if (params.excludePendaftaranId && otherConditions.length > 0) {
    otherQuery._id = { $ne: params.excludePendaftaranId };
  }

  const stillReferencedElsewhere =
    otherConditions.length > 0
      ? await Pendaftaran.exists(otherQuery)
      : null;

  if (stillReferencedElsewhere) {
    return { userDeleted: false };
  }

  let userDeleted = false;

  if (userDoc) {
    const roles = await Role.find({ _id: { $in: userDoc.roles || [] } })
      .select("name")
      .lean();
    const roleNames = roles.map((r: any) =>
      String(r.name || "").trim().toLowerCase(),
    );
    const hasElevatedRole = roleNames.some((r) => r !== "peserta");

    if (!hasElevatedRole) {
      await cleanupAbsensiPhotosForUser({
        userId: userDoc._id,
        email: cleanEmail || userDoc.email,
      });

      const [logbooks, laporan] = await Promise.all([
        Logbook.find({ user: userDoc._id }).select("files pdfFile").lean(),
        LaporanAkhir.find({ user: userDoc._id }).select("filePdf").lean(),
      ]);

      for (const lb of logbooks as any[]) {
        for (const f of lb.files || []) unlinkLocalUploadFile(f);
        unlinkLocalUploadFile(lb.pdfFile);
      }
      for (const lap of laporan as any[]) {
        unlinkLocalUploadFile(lap.filePdf);
      }

      await Promise.all([
        Absensi.deleteMany({ user: userDoc._id }),
        Logbook.deleteMany({ user: userDoc._id }),
        LaporanAkhir.deleteMany({ user: userDoc._id }),
        EvaluasiMagang.deleteMany({ user: userDoc._id }),
        Feedback.deleteMany({ user: userDoc._id }),
        IzinUnlock.deleteMany({ user: userDoc._id }),
        Notification.deleteMany({ user: userDoc._id }),
        PenilaianAkhir.deleteMany({ user: userDoc._id }),
        PushSubscription.deleteMany({ user: userDoc._id }),
        PushReminderLog.deleteMany({ user: userDoc._id }),
        ResetPassword.deleteMany({ user: userDoc._id }),
        User.deleteOne({ _id: userDoc._id }),
      ]);
      userDeleted = true;
    }
  }

  if (cleanEmail) {
    await cleanupAbsensiPhotosForUser({ email: cleanEmail });
    const emailRegex = new RegExp(`^${escapeRegex(cleanEmail)}$`, "i");
    const [surats, certs] = await Promise.all([
      SuratSelesaiMagang.find({ email: emailRegex }).select("file").lean(),
      SertifikatMagang.find({ email: emailRegex }).select("file").lean(),
    ]);
    for (const s of surats as any[]) unlinkLocalUploadFile(s.file);
    for (const c of certs as any[]) unlinkLocalUploadFile(c.file);

    await Promise.all([
      Absensi.deleteMany({ email: emailRegex }),
      EvaluasiMagang.deleteMany({ email: emailRegex }),
      IzinUnlock.deleteMany({ email: emailRegex }),
      PenilaianAkhir.deleteMany({ pesertaEmail: emailRegex }),
      SuratSelesaiMagang.deleteMany({ email: emailRegex }),
      SertifikatMagang.deleteMany({ email: emailRegex }),
      PushSubscription.deleteMany({ email: emailRegex }),
    ]);
  }

  return { userDeleted };
}
