import { Request, Response } from "express";
import Role from "../models/Role";
import Pendaftaran from "../models/pendaftaran";
import { buildPesertaAccountLookup } from "../utils/pesertaAccountLookup";
import { resolveKategoriMagang } from "../utils/pesertaKategori";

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
      pendaftaran.peserta.map((p: any) => {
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
        // ✅ INI YANG KURANG (PENTING)
        statusMagang: p.statusMagang || "Menunggu",
        isTerdaftar: accountInfo.isTerdaftar,
        statusAkun: accountInfo.statusAkun,
        tanggalMulaiMagang: p.tanggalMulaiMagang,
        tanggalSelesaiMagang: p.tanggalSelesaiMagang,
        createdAt: pendaftaran.createdAt,
        };
      }),
    );

    res.json(allPeserta);
  } catch (err) {
    console.error("[GET PESERTA DISETUJUI]", err);
    res.status(500).json({ message: "Gagal mengambil data peserta" });
  }
};
