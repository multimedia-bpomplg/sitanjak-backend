import { Request, Response } from "express";
import Role from "../models/Role";
import User from "../models/User";
import Pendaftaran from "../models/pendaftaran";
import { isMatchingMentorFormasi } from "../utils/formasiMentor";
import { buildPesertaAccountLookup } from "../utils/pesertaAccountLookup";
import { isPkpaJurusan, resolveKategoriMagang } from "../utils/pesertaKategori";
import {
  findLinkedPesertaUser,
  normalizeEmail,
  resolveNormalizedFormasiPosisi,
  syncPesertaUserAndEmailReferences,
  validatePesertaEmailChange,
} from "../utils/pesertaSync";

function formatPesertaDisetujuiItem(
  pendaftaran: any,
  p: any,
  accountLookup: Awaited<ReturnType<typeof buildPesertaAccountLookup>>,
) {
  const accountInfo = accountLookup.resolveAccount(p);
  const userMeta = accountInfo.userMeta;
  return {
    pendaftaranId: pendaftaran._id,
    pesertaId: p._id,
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
        "name email posisiMentor",
      ),
      Role.findOne({ name: "peserta" }),
    ]);

    const accountLookup = await buildPesertaAccountLookup(
      pendaftaranList,
      rolePeserta?._id,
    );

    // Flatten data peserta
    const allPeserta = pendaftaranList.flatMap((pendaftaran) =>
      pendaftaran.peserta.map((p: any) =>
        formatPesertaDisetujuiItem(pendaftaran, p, accountLookup),
      ),
    );

    res.json(allPeserta);
  } catch (err) {
    console.error("[GET PESERTA DISETUJUI]", err);
    res.status(500).json({ message: "Gagal mengambil data peserta" });
  }
};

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

    const targetIndex = pendaftaran.peserta.findIndex(
      (p: any) => String(p._id) === String(pesertaId),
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
    const asalJenisRaw = String(
      req.body?.asal?.jenis ?? existing.asal?.jenis ?? "Universitas",
    ).trim();
    const asalJenis = ["Universitas", "SMK", "Instansi"].includes(asalJenisRaw)
      ? asalJenisRaw
      : "Universitas";
    const asalNama = String(req.body?.asal?.nama ?? "").trim();
    const rawNim = String(req.body?.nim ?? "").trim();
    const rawNisn = String(req.body?.nisn ?? "").trim();
    const posisiInput = String(req.body?.posisi ?? existing.posisi ?? "").trim();
    const subPosisiInput = String(req.body?.subPosisi ?? "").trim();

    if (!nama || !newEmail || !wa || !asalNama || !jurusan) {
      return res.status(400).json({
        message:
          "Nama lengkap, email, WhatsApp, asal instansi/sekolah, dan jurusan wajib diisi.",
      });
    }

    const linkedUser = await findLinkedPesertaUser(existing.user, oldEmail);
    const siblingEmails = pendaftaran.peserta
      .filter((_: any, i: number) => i !== targetIndex)
      .map((s: any) => String(s.email || ""));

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

    const nim = asalJenis === "SMK" ? "" : rawNim;
    const nisn = asalJenis === "SMK" ? rawNisn : "";
    const kategoriMagang = isPkpaJurusan(jurusan) ? "PKPA" : "Reguler";

    let mentorCleared = false;
    if (existing.mentor && isPosisiChanged) {
      const mentorUser = await User.findById(existing.mentor).select("posisiMentor");
      if (
        !mentorUser ||
        !isMatchingMentorFormasi(posisiResult.posisi, mentorUser.posisiMentor)
      ) {
        existing.mentor = undefined;
        mentorCleared = true;
      }
    }

    const { syncedUserId } = await syncPesertaUserAndEmailReferences({
      oldEmail,
      newEmail,
      linkedUserId: existing.user,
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
    if (syncedUserId && !existing.user) {
      existing.user = syncedUserId;
    }

    await pendaftaran.save();
    await pendaftaran.populate("peserta.mentor", "name email posisiMentor");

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
      data: formatPesertaDisetujuiItem(pendaftaran, updatedSubdoc, accountLookup),
    });
  } catch (err) {
    console.error("[UPDATE PESERTA DISETUJUI]", err);
    return res.status(500).json({ message: "Gagal memperbarui data peserta" });
  }
};
