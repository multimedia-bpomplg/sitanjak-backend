import Absensi from "../models/Absensi";
import EvaluasiMagang from "../models/EvaluasiMagang";
import Formasi from "../models/Formasi";
import IzinUnlock from "../models/IzinUnlock";
import PenilaianAkhir from "../models/PenilaianAkhir";
import PushSubscription from "../models/PushSubscription";
import SertifikatMagang from "../models/SertifikatMagang";
import SuratSelesaiMagang from "../models/SuratSelesaiMagang";
import User from "../models/User";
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
) {
  const uid = linkedUserId ? String(linkedUserId).trim() : "";
  if (uid) {
    const byId = await User.findById(uid);
    if (byId) return byId;
  }

  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return null;

  return User.findOne({
    email: { $regex: new RegExp(`^${escapeRegex(normalizedEmail)}$`, "i") },
  });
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
  );

  if (userDoc) {
    userDoc.name = params.nama;
    userDoc.wa = params.wa;
    userDoc.nim = params.nim;
    userDoc.nisn = params.nisn;
    userDoc.jurusan = params.jurusan;
    userDoc.kategoriMagang = params.kategoriMagang;
    userDoc.jenjangPendidikan =
      params.asalJenis === "SMK" ? "SMA/SMK" : "Mahasiswa";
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
