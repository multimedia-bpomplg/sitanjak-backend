import { Request, Response } from "express";
import Role from "../models/Role";
import {
  getJenisInstansiLookup,
  normalizeNameKey,
} from "../services/instansiService";
import User from "../models/User";
import Pendaftaran from "../models/pendaftaran";
import {
  canMentorGuidePeserta,
  isMatchingMentorFormasi,
} from "../utils/formasiMentor";
import { buildPesertaAccountLookup } from "../utils/pesertaAccountLookup";
import { isPkpaJurusan, resolveKategoriMagang } from "../utils/pesertaKategori";
import {
  cleanupDeletedPesertaData,
  collectDuplicatePesertaUserIds,
  findLinkedPesertaUser,
  normalizeEmail,
  resolveNormalizedFormasiPosisi,
  syncPesertaUserAndEmailReferences,
  unlinkLocalUploadFile,
  validatePesertaEmailChange,
} from "../utils/pesertaSync";

function formatPesertaDisetujuiItem(
  pendaftaran: any,
  p: any,
  indexPeserta: number,
  accountLookup: Awaited<ReturnType<typeof buildPesertaAccountLookup>>,
) {
  const accountInfo = accountLookup.resolveAccount(p);
  const userMeta = accountInfo.userMeta;
  return {
    pendaftaranId: pendaftaran._id,
    pesertaId: p._id ? String(p._id) : "",
    indexPeserta,
    nama: p.nama,
    email: p.email,
    wa: p.wa,
    nim: p.nim || userMeta?.nim || "",
    nisn: p.nisn || userMeta?.nisn || "",
    posisi: p.posisi,
    subPosisi: p.subPosisi || "",
    jurusan: p.jurusan,
    asal: p.asal
      ? {
          jenis: p.asal.jenis || "",
          nama: p.asal.nama || "",
        }
      : null,
    jenisKelamin: p.jenisKelamin,
    tempatLahir: p.tempatLahir,
    tanggalLahir: p.tanggalLahir,
    provinsi: p.provinsi,
    kota: p.kota,
    kecamatan: p.kecamatan,
    kelurahan: p.kelurahan,
    alamatLengkap: p.alamatLengkap,
    kategoriMagang: resolveKategoriMagang(p.jurusan, p.kategoriMagang),
    kategori: pendaftaran.kategori,
    mentor: p.mentor,
    statusMagang: p.statusMagang || "Menunggu",
    isTerdaftar: accountInfo.isTerdaftar,
    statusAkun: accountInfo.statusAkun,
    tanggalMulaiMagang: p.tanggalMulaiMagang,
    tanggalSelesaiMagang: p.tanggalSelesaiMagang,
    createdAt: pendaftaran.createdAt,
  };
}

/* ================= GET PESERTA DISETUJUI (SUPERADMIN) ================= */
export const getPesertaDisetujui = async (req: any, res: Response) => {
  try {
    // Ambil semua pendaftaran yang disetujui + data nim/nisn dari User sebagai fallback
    const [pendaftaranList, rolePeserta] = await Promise.all([
      Pendaftaran.find({ status: "Disetujui" }).populate(
        "peserta.mentor",
        "name email posisiMentor isMentorPkpa",
      ),
      Role.findOne({ name: "peserta" }),
    ]);

    const accountLookup = await buildPesertaAccountLookup(
      pendaftaranList,
      rolePeserta?._id,
    );

    // Flatten data peserta
    const allPeserta = pendaftaranList.flatMap((pendaftaran) =>
      pendaftaran.peserta.map((p: any, idx: number) =>
        formatPesertaDisetujuiItem(pendaftaran, p, idx, accountLookup),
      ),
    );

    res.json(allPeserta);
  } catch (err) {
    console.error("[GET PESERTA DISETUJUI]", err);
    res.status(500).json({ message: "Gagal mengambil data peserta" });
  }
};

function resolveTargetPesertaIndex(
  pesertaList: any[],
  pesertaIdParam: string,
  indexHintRaw: unknown,
  emailHintRaw: unknown,
): number {
  const rawParam = decodeURIComponent(String(pesertaIdParam || "")).trim();
  const bySubdocId = pesertaList.findIndex(
    (p: any) => p._id && String(p._id) === rawParam,
  );
  if (bySubdocId !== -1) return bySubdocId;

  const emailHint = normalizeEmail(
    String(emailHintRaw || (rawParam.includes("@") ? rawParam : "")),
  );
  const parsedIdx =
    indexHintRaw !== undefined && indexHintRaw !== "" && !Number.isNaN(Number(indexHintRaw))
      ? Number(indexHintRaw)
      : rawParam && /^\d+$/.test(rawParam)
        ? Number(rawParam)
        : -1;

  if (emailHint) {
    if (
      parsedIdx >= 0 &&
      parsedIdx < pesertaList.length &&
      normalizeEmail(pesertaList[parsedIdx]?.email) === emailHint
    ) {
      return parsedIdx;
    }
    const byEmail = pesertaList.findIndex(
      (p: any) => normalizeEmail(p.email) === emailHint,
    );
    if (byEmail !== -1) return byEmail;
  }

  if (parsedIdx >= 0 && parsedIdx < pesertaList.length) {
    return parsedIdx;
  }

  return -1;
}

/* ================= UPDATE DATA UTAMA PESERTA DISETUJUI (SUPERADMIN ONLY) ================= */
export const updatePesertaDisetujui = async (req: Request, res: Response) => {
  try {
    const { pendaftaranId, pesertaId } = req.params;
    const pendaftaran = await Pendaftaran.findOne({
      _id: pendaftaranId,
      status: "Disetujui",
    });

    if (!pendaftaran) {
      return res.status(404).json({
        message: "Data pendaftaran yang disetujui tidak ditemukan.",
      });
    }

    const targetIndex = resolveTargetPesertaIndex(
      pendaftaran.peserta as any[],
      pesertaId,
      req.query?.indexPeserta ?? req.body?.indexPeserta,
      req.query?.targetEmail ?? req.body?.targetEmail,
    );
    if (targetIndex === -1) {
      return res.status(404).json({
        message: "Data peserta tidak ditemukan pada pendaftaran ini.",
      });
    }

    const existing = pendaftaran.peserta[targetIndex] as any;
    const oldEmail = normalizeEmail(existing.email);

    const nama = String(req.body?.nama ?? "").trim();
    const newEmail = normalizeEmail(req.body?.email ?? "");
    const wa = String(req.body?.wa ?? "").trim();
    const jurusan = String(req.body?.jurusan ?? "").trim();
    const jenisMap = await getJenisInstansiLookup();
    const asalJenisRaw = String(
      req.body?.asal?.jenis ?? existing.asal?.jenis ?? "Universitas",
    ).trim();
    const matchedJenisCfg = jenisMap.get(normalizeNameKey(asalJenisRaw));
    const asalJenis = matchedJenisCfg?.kode || asalJenisRaw || "Universitas";
    const asalNama = String(req.body?.asal?.nama ?? "").trim();
    const rawNim = String(req.body?.nim ?? "").trim();
    const rawNisn = String(req.body?.nisn ?? "").trim();
    const posisiInput = String(req.body?.posisi ?? existing.posisi ?? "").trim();
    const subPosisiInput = String(req.body?.subPosisi ?? "").trim();

    const mustRequireJurusan = matchedJenisCfg
      ? matchedJenisCfg.requireJurusan
      : asalJenis !== "Instansi";

    if (!nama || !newEmail || !wa || !asalNama || (mustRequireJurusan && !jurusan)) {
      return res.status(400).json({
        message: mustRequireJurusan
          ? "Nama lengkap, email, WhatsApp, asal instansi/sekolah, dan jurusan wajib diisi."
          : "Nama lengkap, email, WhatsApp, dan asal instansi wajib diisi.",
      });
    }

    const siblingEmails = pendaftaran.peserta
      .filter((_: any, i: number) => i !== targetIndex)
      .map((s: any) => String(s.email || ""));
    const duplicateUserIds = collectDuplicatePesertaUserIds(
      pendaftaran.peserta as any[],
    );
    const linkedUser = await findLinkedPesertaUser(existing.user, oldEmail, {
      siblingEmails,
      duplicateUserIds,
    });

    const emailCheck = await validatePesertaEmailChange({
      newEmail,
      oldEmail,
      linkedUserId: linkedUser ? String(linkedUser._id) : undefined,
      siblingEmails,
    });
    if (!emailCheck.ok) {
      return res.status(400).json({ message: emailCheck.message });
    }

    const isPosisiChanged =
      posisiInput.toLowerCase() !== String(existing.posisi || "").trim().toLowerCase();
    const posisiResult = await resolveNormalizedFormasiPosisi(
      posisiInput,
      subPosisiInput,
      {
        requireSubBagian: isPosisiChanged || Boolean(existing.subPosisi),
      },
    );
    if (!posisiResult.ok) {
      return res.status(400).json({ message: posisiResult.message });
    }

    const isSiswaGroup =
      matchedJenisCfg?.jenjangDefault === "SMA/SMK" ||
      asalJenis.trim().toUpperCase() === "SMK" ||
      asalJenis.trim().toUpperCase() === "SMA";
    const nim = isSiswaGroup ? "" : rawNim;
    const nisn = isSiswaGroup ? rawNisn : "";
    const explicitKategori =
      req.body?.kategoriMagang === "PKPA" ||
      req.body?.kategoriMagang === "Reguler"
        ? (req.body.kategoriMagang as "PKPA" | "Reguler")
        : undefined;
    const kategoriMagang =
      explicitKategori ?? (isPkpaJurusan(jurusan) ? "PKPA" : "Reguler");

    let mentorCleared = false;
    if (existing.mentor) {
      const mentorUser = await User.findById(existing.mentor).select(
        "posisiMentor isMentorPkpa",
      );
      if (
        !mentorUser ||
        !canMentorGuidePeserta(
          {
            posisi: posisiResult.posisi,
            jurusan,
            kategoriMagang,
          },
          mentorUser,
        )
      ) {
        existing.mentor = undefined;
        mentorCleared = true;
      }
    }

    const { syncedUserId } = await syncPesertaUserAndEmailReferences({
      oldEmail,
      newEmail,
      linkedUserId: linkedUser ? String(linkedUser._id) : undefined,
      siblingEmails,
      duplicateUserIds,
      nama,
      wa,
      nim,
      nisn,
      jurusan,
      kategoriMagang,
      asalJenis,
    });

    existing.nama = nama;
    existing.email = newEmail;
    existing.wa = wa;
    existing.asal = { jenis: asalJenis as any, nama: asalNama };
    existing.jurusan = jurusan;
    existing.kategoriMagang = kategoriMagang;
    existing.nim = nim;
    existing.nisn = nisn;
    existing.posisi = posisiResult.posisi;
    existing.subPosisi = posisiResult.subPosisi;
    existing.user = syncedUserId || undefined;

    await pendaftaran.save();
    await pendaftaran.populate("peserta.mentor", "name email posisiMentor isMentorPkpa");

    const rolePeserta = await Role.findOne({ name: "peserta" });
    const accountLookup = await buildPesertaAccountLookup(
      [pendaftaran],
      rolePeserta?._id,
    );
    const updatedSubdoc = pendaftaran.peserta[targetIndex];

    return res.json({
      message: mentorCleared
        ? "Data peserta diperbarui. Mentor direset karena formasi berubah."
        : "Data peserta berhasil diperbarui.",
      mentorCleared,
      data: formatPesertaDisetujuiItem(
        pendaftaran,
        updatedSubdoc,
        targetIndex,
        accountLookup,
      ),
    });
  } catch (err) {
    console.error("[UPDATE PESERTA DISETUJUI]", err);
    return res.status(500).json({ message: "Gagal memperbarui data peserta" });
  }
};

/* ================= HAPUS PESERTA DISETUJUI (SUPERADMIN ONLY) ================= */
export const deletePesertaDisetujui = async (req: Request, res: Response) => {
  try {
    const { pendaftaranId, pesertaId } = req.params;
    const pendaftaran = await Pendaftaran.findOne({
      _id: pendaftaranId,
      status: "Disetujui",
    });

    if (!pendaftaran) {
      return res.status(404).json({
        message: "Data pendaftaran yang disetujui tidak ditemukan.",
      });
    }

    const targetIndex = resolveTargetPesertaIndex(
      pendaftaran.peserta as any[],
      pesertaId,
      req.query?.indexPeserta ?? req.body?.indexPeserta,
      req.query?.targetEmail ?? req.body?.targetEmail,
    );
    if (targetIndex === -1) {
      return res.status(404).json({
        message: "Data peserta tidak ditemukan pada pendaftaran ini.",
      });
    }

    const target = pendaftaran.peserta[targetIndex] as any;
    const targetNama = String(target.nama || "").trim();
    const targetEmail = normalizeEmail(target.email);
    const targetUserId = target.user;
    const siblingEmails = pendaftaran.peserta
      .filter((_: any, i: number) => i !== targetIndex)
      .map((s: any) => String(s.email || ""));
    const duplicateUserIds = collectDuplicatePesertaUserIds(
      pendaftaran.peserta as any[],
    );

    pendaftaran.peserta.splice(targetIndex, 1);
    const remainingCount = pendaftaran.peserta.length;
    let pendaftaranDeleted = false;

    if (remainingCount === 0) {
      unlinkLocalUploadFile(pendaftaran.suratPengantar);
      unlinkLocalUploadFile(pendaftaran.suratBalasan);
      await Pendaftaran.deleteOne({ _id: pendaftaran._id });
      pendaftaranDeleted = true;
    } else {
      pendaftaran.jumlahPeserta = remainingCount;
      pendaftaran.kategori = remainingCount <= 1 ? "sendiri" : "bersama";
      pendaftaran.markModified("peserta");
      await pendaftaran.save();
    }

    const { userDeleted } = await cleanupDeletedPesertaData({
      email: targetEmail,
      linkedUserId: targetUserId,
      siblingEmails,
      duplicateUserIds,
      excludePendaftaranId: String(pendaftaran._id),
    });

    return res.json({
      message: pendaftaranDeleted
        ? `Peserta "${targetNama || targetEmail}" dan data pendaftarannya berhasil dihapus.`
        : `Peserta "${targetNama || targetEmail}" berhasil dihapus dari Data Peserta & Pendaftaran (tersisa ${remainingCount} peserta).`,
      pendaftaranDeleted,
      remainingCount,
      userDeleted,
    });
  } catch (err) {
    console.error("[DELETE PESERTA DISETUJUI]", err);
    return res.status(500).json({ message: "Gagal menghapus peserta" });
  }
};
