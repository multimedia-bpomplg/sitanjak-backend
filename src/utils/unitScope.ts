import Pendaftaran from "../models/pendaftaran";
import Role from "../models/Role";
import { isMatchingMentorFormasi, normalizeFormasiKey } from "./formasiMentor";
import { buildPesertaAccountLookup } from "./pesertaAccountLookup";
import { resolveKategoriMagang } from "./pesertaKategori";

export const FUNGSI_PENGUJIAN_KEY = "Fungsi Pengujian";

export const ADMIN_UNIT_DEFAULT_FORMASI = [
  "Fungsi Pengujian",
  "Fungsi Penindakan",
  "Fungsi Pemeriksaan (Inspeksi dan sertifikasi)",
  "Fungsi Informasi dan Komunikasi",
] as const;

export const PENGUJIAN_SUB_BAGIAN = [
  "Mikrobiologi",
  "Pangan dan Air",
  "Obat Tradisional dan Suplemen Kesehatan",
  "Kosmetika",
  "Obat",
] as const;

export function isFungsiPengujianPosisi(posisi?: string | null): boolean {
  return normalizeFormasiKey(posisi) === "pengujian";
}

export function isExcludedAdminUnitFormasi(formasi?: string | null): boolean {
  return normalizeFormasiKey(formasi) === "tata_usaha";
}

export function normalizePengujianSubBagian(subPosisi?: string | null): string {
  const raw = String(subPosisi || "").trim();
  if (!raw) return "";
  const slug = raw
    .toLowerCase()
    .replace(/&/g, " dan ")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (slug === "mikrobiologi") return "Mikrobiologi";
  if (slug === "pangan dan air") return "Pangan dan Air";
  if (
    slug === "obat tradisional dan suplemen kesehatan" ||
    slug === "obat tradisional suplemen kesehatan"
  ) {
    return "Obat Tradisional dan Suplemen Kesehatan";
  }
  if (slug === "kosmetika" || slug === "kosmetik") return "Kosmetika";
  if (slug === "obat") return "Obat";
  return raw;
}

export interface UnitPesertaItem {
  pendaftaranId: string;
  pesertaId: string;
  userId: string | null;
  nama: string;
  email: string;
  wa: string;
  nim: string;
  nisn: string;
  posisi: string;
  subPosisi: string;
  jurusan: string;
  asal: { jenis: string; nama: string } | null;
  jenisKelamin: string;
  tempatLahir: string;
  tanggalLahir: string;
  provinsi: string;
  kota: string;
  kecamatan: string;
  kelurahan: string;
  alamatLengkap: string;
  kategoriMagang: "PKPA" | "Reguler";
  kategori: string;
  mentor: {
    _id?: string;
    name: string;
    email?: string;
    posisiMentor?: string;
    isMentorPkpa?: boolean;
  } | null;
  statusMagang: string;
  isTerdaftar: boolean;
  statusAkun: string;
  tanggalMulaiMagang: string;
  tanggalSelesaiMagang: string;
  createdAt?: Date;
}

/**
 * Mengambil seluruh peserta magang disetujui milik satu unit/formasi tertentu
 * (selain Bagian Tata Usaha).
 */
export async function getUnitPesertaContext(
  unitFormasi: string,
  options?: {
    includeAcademicFallback?: boolean;
  },
) {
  const cleanUnit = String(unitFormasi || "").trim();
  if (!cleanUnit || isExcludedAdminUnitFormasi(cleanUnit)) {
    return {
      pesertaList: [] as UnitPesertaItem[],
      byUserId: new Map<string, UnitPesertaItem>(),
      byEmail: new Map<string, UnitPesertaItem>(),
      userIdSet: new Set<string>(),
      emailSet: new Set<string>(),
      matchesIdentity: () => false,
    };
  }

  const [pendaftaranList, rolePeserta] = await Promise.all([
    Pendaftaran.find({ status: "Disetujui" })
      .populate("peserta.mentor", "name email posisiMentor isMentorPkpa")
      .sort({ createdAt: -1 })
      .lean(),
    options?.includeAcademicFallback
      ? Role.findOne({ name: "peserta" }).lean()
      : Promise.resolve(null),
  ]);

  const accountLookup = options?.includeAcademicFallback
    ? await buildPesertaAccountLookup(
        pendaftaranList,
        rolePeserta ? (rolePeserta as any)._id : undefined,
      )
    : null;

  const isPengujianUnit = isFungsiPengujianPosisi(cleanUnit);
  const pesertaList: UnitPesertaItem[] = [];
  const byUserId = new Map<string, UnitPesertaItem>();
  const byEmail = new Map<string, UnitPesertaItem>();
  const userIdSet = new Set<string>();
  const emailSet = new Set<string>();

  for (const pendaftaran of pendaftaranList as any[]) {
    for (const p of pendaftaran.peserta || []) {
      if (!isMatchingMentorFormasi(cleanUnit, p.posisi)) continue;

      const emailLower = String(p.email || "")
        .trim()
        .toLowerCase();
      const accountInfo = accountLookup?.resolveAccount(p);
      const userIdStr = p.user
        ? String(p.user)
        : accountInfo?.userMeta?._id || null;
      const userMeta = accountInfo?.userMeta;
      const mentorObj =
        p.mentor && typeof p.mentor === "object" && p.mentor.name
          ? {
              _id: p.mentor._id ? String(p.mentor._id) : undefined,
              name: String(p.mentor.name),
              email: p.mentor.email ? String(p.mentor.email) : undefined,
              posisiMentor: p.mentor.posisiMentor
                ? String(p.mentor.posisiMentor)
                : undefined,
              isMentorPkpa: Boolean(p.mentor.isMentorPkpa),
            }
          : null;

      const item: UnitPesertaItem = {
        pendaftaranId: String(pendaftaran._id),
        pesertaId: p._id ? String(p._id) : "",
        userId: userIdStr,
        nama: p.nama || "Peserta Magang",
        email: emailLower || p.email || "",
        wa: p.wa || "",
        nim: p.nim || userMeta?.nim || "",
        nisn: p.nisn || userMeta?.nisn || "",
        posisi: p.posisi || cleanUnit,
        subPosisi: isPengujianUnit
          ? normalizePengujianSubBagian(p.subPosisi)
          : String(p.subPosisi || "").trim(),
        jurusan: p.jurusan || "",
        asal: p.asal
          ? {
              jenis: p.asal.jenis || "",
              nama: p.asal.nama || "",
            }
          : null,
        jenisKelamin: p.jenisKelamin || "",
        tempatLahir: p.tempatLahir || "",
        tanggalLahir: p.tanggalLahir || "",
        provinsi: p.provinsi || "",
        kota: p.kota || "",
        kecamatan: p.kecamatan || "",
        kelurahan: p.kelurahan || "",
        alamatLengkap: p.alamatLengkap || "",
        kategoriMagang: resolveKategoriMagang(p.jurusan, p.kategoriMagang),
        kategori: pendaftaran.kategori || "",
        mentor: mentorObj,
        statusMagang: p.statusMagang || "Menunggu",
        isTerdaftar: accountInfo
          ? accountInfo.isTerdaftar
          : Boolean(userIdStr || p.isTerdaftar),
        statusAkun: accountInfo
          ? accountInfo.statusAkun
          : userIdStr || p.isTerdaftar
            ? "Aktif"
            : "Belum Ada Akun",
        tanggalMulaiMagang: p.tanggalMulaiMagang || "",
        tanggalSelesaiMagang: p.tanggalSelesaiMagang || "",
        createdAt: pendaftaran.createdAt,
      };

      pesertaList.push(item);
      if (userIdStr) {
        userIdSet.add(userIdStr);
        if (!byUserId.has(userIdStr)) byUserId.set(userIdStr, item);
      }
      if (emailLower) {
        emailSet.add(emailLower);
        if (!byEmail.has(emailLower)) byEmail.set(emailLower, item);
      }
    }
  }

  const matchesIdentity = (userId?: unknown, email?: unknown): boolean => {
    const uid = userId ? String(userId).trim() : "";
    if (uid && userIdSet.has(uid)) return true;
    const em = String(email || "")
      .trim()
      .toLowerCase();
    return Boolean(em && emailSet.has(em));
  };

  return {
    pesertaList,
    byUserId,
    byEmail,
    userIdSet,
    emailSet,
    matchesIdentity,
  };
}

export async function getFungsiPengujianPesertaContext(options?: {
  includeAcademicFallback?: boolean;
}) {
  return getUnitPesertaContext(FUNGSI_PENGUJIAN_KEY, options);
}
