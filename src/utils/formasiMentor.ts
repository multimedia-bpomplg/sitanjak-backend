import mongoose from "mongoose";
import Pendaftaran from "../models/pendaftaran";
import { resolveKategoriMagang } from "./pesertaKategori";

export function normalizeFormasiKey(value?: string | null): string {
  if (!value) return "";
  const lower = value.trim().toLowerCase();
  if (!lower) return "";
  if (lower.includes("tata usaha")) return "tata_usaha";
  if (lower.includes("penindakan")) return "penindakan";
  if (lower.includes("pengujian")) return "pengujian";
  if (lower.includes("pemeriksaan") || lower.includes("inspeksi")) {
    return "pemeriksaan";
  }
  if (
    lower.includes("informasi") ||
    lower.includes("komunikasi") ||
    lower.includes("infokom")
  ) {
    return "infokom";
  }
  return lower;
}

export function isMatchingMentorFormasi(
  pesertaPosisi?: string | null,
  mentorPosisi?: string | null,
): boolean {
  const pesertaKey = normalizeFormasiKey(pesertaPosisi);
  const mentorKey = normalizeFormasiKey(mentorPosisi);
  if (!pesertaKey || !mentorKey) return false;
  return pesertaKey === mentorKey;
}

export function canMentorGuidePeserta(
  peserta: {
    posisi?: string | null;
    jurusan?: string | null;
    kategoriMagang?: string | null;
  },
  mentor: {
    posisiMentor?: string | null;
    isMentorPkpa?: boolean | null;
  },
): boolean {
  const kategori = resolveKategoriMagang(
    peserta.jurusan,
    peserta.kategoriMagang,
  );
  if (kategori === "PKPA") {
    return Boolean(mentor.isMentorPkpa);
  }
  return isMatchingMentorFormasi(peserta.posisi, mentor.posisiMentor);
}

/**
 * Detaches a mentor from all unfinished PKPA participants across all formations
 * when their PKPA mentor access is revoked by Superadmin.
 * Reguler participants and completed alumni remain untouched.
 */
export async function detachMentorFromUnfinishedPkpaPeserta(
  mentorId: string | mongoose.Types.ObjectId,
): Promise<number> {
  const targetId = String(mentorId || "").trim();
  if (!targetId) return 0;

  const todayIso = new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Jakarta",
  });

  const docs = await Pendaftaran.find({
    status: { $ne: "Ditolak" },
    "peserta.mentor": targetId,
  });

  let detachedCount = 0;

  for (const doc of docs) {
    let changed = false;
    for (const ps of doc.peserta as any[]) {
      if (String(ps?.mentor || "") !== targetId) continue;

      const kategori = resolveKategoriMagang(ps.jurusan, ps.kategoriMagang);
      if (kategori !== "PKPA") continue;

      const endIso = ps.tanggalSelesaiMagang
        ? String(ps.tanggalSelesaiMagang).trim().slice(0, 10)
        : "";
      const isFinished =
        ps.statusMagang === "Selesai Magang" ||
        ps.statusMagang === "Tidak Magang" ||
        Boolean(endIso && todayIso > endIso);

      if (isFinished) continue;

      ps.mentor = undefined;
      changed = true;
      detachedCount += 1;
    }

    if (changed) {
      doc.markModified("peserta");
      await doc.save();
    }
  }

  return detachedCount;
}
