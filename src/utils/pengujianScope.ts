import Pendaftaran from "../models/pendaftaran";
import Role from "../models/Role";
import { buildPesertaAccountLookup } from "./pesertaAccountLookup";
import { resolveKategoriMagang } from "./pesertaKategori";

export const FUNGSI_PENGUJIAN_KEY = "Fungsi Pengujian";

export const PENGUJIAN_SUB_BAGIAN = [
  "Mikrobiologi",
  "Pangan dan Air",
  "Obat Tradisional dan Suplemen Kesehatan",
  "Kosmetika",
  "Obat",
] as const;

export function isFungsiPengujianPosisi(posisi?: string | null): boolean {
  const norm = String(posisi || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  return norm === "fungsi pengujian" || norm.startsWith("fungsi pengujian ");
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

export interface PengujianPesertaItem {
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
  } | null;
  statusMagang: string;
  isTerdaftar: boolean;
  statusAkun: string;
  tanggalMulaiMagang: string;
  tanggalSelesaiMagang: string;
  createdAt?: Date;
}

export async function getFungsiPengujianPesertaContext(options?: {
  includeAcademicFallback?: boolean;
}) {
  const [pendaftaranList, rolePeserta] = await Promise.all([
    Pendaftaran.find({ status: "Disetujui" })
      .populate("peserta.mentor", "name email posisiMentor")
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

  const pesertaList: PengujianPesertaItem[] = [];
  const byUserId = new Map<string, PengujianPesertaItem>();
  const byEmail = new Map<string, PengujianPesertaItem>();
  const userIdSet = new Set<string>();
  const emailSet = new Set<string>();

  for (const pendaftaran of pendaftaranList as any[]) {
    for (const p of pendaftaran.peserta || []) {
      if (!isFungsiPengujianPosisi(p.posisi)) continue;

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
            }
          : null;

      const item: PengujianPesertaItem = {
        pendaftaranId: String(pendaftaran._id),
        pesertaId: p._id ? String(p._id) : "",
        userId: userIdStr,
        nama: p.nama || "Peserta Magang",
        email: emailLower || p.email || "",
        wa: p.wa || "",
        nim: p.nim || userMeta?.nim || "",
        nisn: p.nisn || userMeta?.nisn || "",
        posisi: p.posisi || FUNGSI_PENGUJIAN_KEY,
        subPosisi: normalizePengujianSubBagian(p.subPosisi),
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
