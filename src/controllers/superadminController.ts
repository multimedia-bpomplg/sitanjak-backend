import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import User from "../models/User";
import Role from "../models/Role";
import Pendaftaran from "../models/pendaftaran"; // ✅ INI YANG KURANG
import { isStrongPassword } from "../utils/generatePassword";
import { sendEmail } from "../utils/sendEmail";
import {
  getPanduanPesertaAttachments,
  pesertaEmailTemplate,
} from "../utils/emailTemplate";
import { isPkpaJurusan, resolveKategoriMagang } from "../utils/pesertaKategori";
import {
  cleanupAbsensiPhotosForUser,
  cleanupPendaftaranFilesForUser,
} from "../services/absensiCleanupService";
import {
  cleanupDeletedPesertaData,
  normalizeEmail,
  resolveNormalizedFormasiPosisi,
  unlinkLocalUploadFile,
} from "../utils/pesertaSync";
import {
  captureManualInstansiSubmissions,
  getJenisInstansiLookup,
  normalizeNameKey,
} from "../services/instansiService";
import {
  canMentorGuidePeserta,
  isMatchingMentorFormasi,
} from "../utils/formasiMentor";
import { toIsoDateOnly } from "./formasiController";
import jwt from "jsonwebtoken";

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function computeInitialStatusMagang(
  startIso: string,
  endIso: string,
): "Belum Waktu Magang" | "Sedang Magang" | "Selesai Magang" {
  const nowIso = new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Jakarta",
  });
  if (nowIso < startIso) return "Belum Waktu Magang";
  if (nowIso > endIso) return "Selesai Magang";
  return "Sedang Magang";
}

/* ================= DAFTAR & BUAT AKUN PESERTA LANGSUNG + EMAIL ================= */
export const buatAkunPeserta = async (req: Request, res: Response) => {
  try {
    const {
      name,
      email,
      password,
      periode,
      wa,
      jenisKelamin,
      asalJenis,
      asalNama,
      jurusan,
      nim: rawNim,
      nisn: rawNisn,
      posisi: rawPosisi,
      subPosisi: rawSubPosisi,
      mentorId,
      tanggalMulaiMagang,
      tanggalSelesaiMagang,
    } = req.body || {};

    const cleanName = String(name || "").trim();
    const cleanEmail = normalizeEmail(email);
    const cleanPassword = String(password || "").trim();
    const cleanWa = String(wa || "").trim();
    const cleanJenisKelamin = String(jenisKelamin || "").trim();
    const cleanAsalJenis = String(asalJenis || "").trim();
    const cleanAsalNama = String(asalNama || "").trim().replace(/\s+/g, " ");
    const cleanJurusan = String(jurusan || "").trim().replace(/\s+/g, " ");
    const cleanNim = String(rawNim || "").trim();
    const cleanNisn = String(rawNisn || "").trim();
    const cleanPosisi = String(rawPosisi || "").trim();
    const cleanSubPosisi = String(rawSubPosisi || "").trim();
    const cleanMentorId = String(mentorId || "").trim();

    /* VALIDASI AKUN DASAR */
    if (!cleanName || !cleanEmail || !cleanPassword) {
      return res.status(400).json({
        message: "Nama, email, dan password wajib diisi",
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        message: "Format email peserta tidak valid",
      });
    }

    if (!isStrongPassword(cleanPassword)) {
      return res.status(400).json({
        message: "Password minimal 8 karakter (kombinasi huruf & angka)",
      });
    }

    const emailRegex = new RegExp(`^${escapeRegex(cleanEmail)}$`, "i");

    /* CEK EMAIL USER & PENDAFTARAN */
    const [existingUser, existingPendaftaranList, rolePeserta, jenisLookup] =
      await Promise.all([
        User.findOne({ email: emailRegex }).select("_id").lean(),
        Pendaftaran.find({
          status: { $ne: "Ditolak" },
          "peserta.email": emailRegex,
        }).sort({ createdAt: -1 }),
        Role.findOne({ name: "peserta" }),
        getJenisInstansiLookup(),
      ]);

    if (existingUser) {
      return res.status(409).json({
        message: "Email sudah terdaftar pada akun pengguna",
      });
    }

    if (!rolePeserta) {
      return res.status(500).json({
        message: "Role peserta belum tersedia",
      });
    }

    const existingApprovedDoc =
      existingPendaftaranList.find((d) => d.status === "Disetujui") ||
      existingPendaftaranList[0] ||
      null;

    const isDirectCreateRequest = Boolean(
      cleanPosisi ||
        cleanAsalJenis ||
        cleanAsalNama ||
        tanggalMulaiMagang ||
        tanggalSelesaiMagang,
    );

    /* JALUR 1: BUATKAN AKUN UNTUK PESERTA YANG SUDAH ADA DI DATA PENDAFTARAN (mis. dari ViewPendaftaran) */
    if (existingApprovedDoc && !isDirectCreateRequest) {
      const matchedSubdoc: any = (existingApprovedDoc.peserta || []).find(
        (p: any) => normalizeEmail(p?.email) === cleanEmail,
      );

      const psAsalJenis = String(matchedSubdoc?.asal?.jenis || "").trim();
      const psJenisCfg = psAsalJenis
        ? jenisLookup.get(normalizeNameKey(psAsalJenis))
        : undefined;
      const psIsSiswa =
        psJenisCfg?.jenjangDefault === "SMA/SMK" ||
        psAsalJenis.toUpperCase() === "SMK" ||
        psAsalJenis.toUpperCase() === "SMA";
      const psJenjang: "Mahasiswa" | "SMA/SMK" | "" = psIsSiswa
        ? "SMA/SMK"
        : psJenisCfg?.jenjangDefault === "Mahasiswa" ||
            psAsalJenis.toLowerCase() === "universitas"
          ? "Mahasiswa"
          : "";

      const psJurusan = String(matchedSubdoc?.jurusan || "").trim();
      const psNim = psIsSiswa ? "" : String(matchedSubdoc?.nim || "").trim();
      const psNisn = psIsSiswa
        ? String(matchedSubdoc?.nisn || matchedSubdoc?.nim || "").trim()
        : "";
      const psKategori = resolveKategoriMagang(
        psJurusan,
        matchedSubdoc?.kategoriMagang,
      );

      const hashedPassword = await bcrypt.hash(cleanPassword, 10);
      const user = await User.create({
        name: cleanName,
        email: cleanEmail,
        password: hashedPassword,
        roles: [rolePeserta._id],
        status: "Aktif",
        jurusan: psJurusan,
        kategoriMagang: psKategori,
        nim: psNim,
        nisn: psNisn,
        jenjangPendidikan: psJenjang,
        wa: String(matchedSubdoc?.wa || cleanWa || "").trim(),
        periode:
          periode ||
          (matchedSubdoc?.tanggalMulaiMagang
            ? String(matchedSubdoc.tanggalMulaiMagang).slice(0, 4)
            : new Date().getFullYear().toString()),
      });

      // Tautkan user._id ke subdokumen peserta di pendaftaran terkait
      for (const daftar of existingPendaftaranList) {
        let changed = false;
        for (const ps of daftar.peserta as any[]) {
          if (normalizeEmail(ps?.email) === cleanEmail && !ps.user) {
            ps.user = user._id;
            changed = true;
          }
        }
        if (changed) {
          daftar.markModified("peserta");
          await daftar.save().catch((err) => {
            console.error("[LINK USER TO PENDAFTARAN]", err);
          });
        }
      }

      const emailSent = await sendEmail({
        to: cleanEmail,
        subject: "Akun Magang Anda Telah Dibuat",
        html: pesertaEmailTemplate({
          name: cleanName,
          email: cleanEmail,
          password: cleanPassword,
        }),
        attachments: getPanduanPesertaAttachments(),
      });

      return res.status(201).json({
        message: emailSent
          ? "Akun peserta berhasil dibuat & email terkirim"
          : "Akun peserta berhasil dibuat, namun pengiriman email gagal.",
        emailSent,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          status: user.status,
          posisi: matchedSubdoc?.posisi || "",
          subPosisi: matchedSubdoc?.subPosisi || "",
          tanggalMulaiMagang: matchedSubdoc?.tanggalMulaiMagang || "",
          tanggalSelesaiMagang: matchedSubdoc?.tanggalSelesaiMagang || "",
        },
      });
    }

    if (existingApprovedDoc) {
      return res.status(409).json({
        message:
          "Email ini sudah tercatat pada Data Pendaftaran aktif/disetujui. Silakan kelola atau buatkan akun melalui halaman Data Pendaftaran.",
      });
    }

    /* JALUR 2: VALIDASI PENDAFTARAN LANGSUNG DARI MENU MANAJEMEN AKUN */
    if (!cleanPosisi) {
      return res.status(400).json({
        message: "Formasi / Unit Kerja magang wajib dipilih",
      });
    }

    if (!cleanAsalJenis || !cleanAsalNama) {
      return res.status(400).json({
        message: "Jenis instansi dan nama instansi asal wajib diisi",
      });
    }

    const startIso = toIsoDateOnly(tanggalMulaiMagang);
    const endIso = toIsoDateOnly(tanggalSelesaiMagang);
    if (!startIso || !endIso) {
      return res.status(400).json({
        message: "Tanggal mulai dan tanggal selesai magang wajib diisi",
      });
    }

    if (endIso < startIso) {
      return res.status(400).json({
        message: "Tanggal selesai magang tidak boleh lebih awal dari tanggal mulai",
      });
    }

    /* VALIDASI FORMASI & SUB-BAGIAN */
    const posisiResult = await resolveNormalizedFormasiPosisi(
      cleanPosisi,
      cleanSubPosisi,
      { requireSubBagian: true },
    );
    if (!posisiResult.ok) {
      return res.status(400).json({ message: posisiResult.message });
    }

    /* VALIDASI JENIS INSTANSI & JURUSAN */
    const matchedJenisCfg = jenisLookup.get(normalizeNameKey(cleanAsalJenis));
    const resolvedAsalJenis = matchedJenisCfg?.kode || cleanAsalJenis;
    const requireJurusan = matchedJenisCfg
      ? matchedJenisCfg.requireJurusan
      : resolvedAsalJenis.toLowerCase() !== "instansi";

    if (requireJurusan && !cleanJurusan) {
      return res.status(400).json({
        message: `Jurusan wajib diisi untuk jenis instansi "${resolvedAsalJenis}"`,
      });
    }

    const finalJurusan = requireJurusan ? cleanJurusan : cleanJurusan || "";

    const isSiswaGroup =
      matchedJenisCfg?.jenjangDefault === "SMA/SMK" ||
      resolvedAsalJenis.trim().toUpperCase() === "SMK" ||
      resolvedAsalJenis.trim().toUpperCase() === "SMA";

    const nim = isSiswaGroup ? "" : cleanNim;
    const nisn = isSiswaGroup ? cleanNisn || cleanNim : "";
    const jenjangPendidikan: "Mahasiswa" | "SMA/SMK" | "" = isSiswaGroup
      ? "SMA/SMK"
      : matchedJenisCfg?.jenjangDefault === "Mahasiswa" ||
          resolvedAsalJenis.trim().toLowerCase() === "universitas"
        ? "Mahasiswa"
        : "";

    const kategoriMagang = isPkpaJurusan(finalJurusan) ? "PKPA" : "Reguler";

    /* VALIDASI MENTOR OPSIONAL */
    let resolvedMentorId: mongoose.Types.ObjectId | null = null;
    if (cleanMentorId) {
      if (!mongoose.Types.ObjectId.isValid(cleanMentorId)) {
        return res.status(400).json({ message: "Mentor yang dipilih tidak valid" });
      }
      const mentorUser = await User.findById(cleanMentorId)
        .select("posisiMentor isMentorPkpa status")
        .lean();
      if (!mentorUser) {
        return res.status(404).json({ message: "Akun mentor tidak ditemukan" });
      }
      if (
        !canMentorGuidePeserta(
          {
            posisi: posisiResult.posisi,
            jurusan: finalJurusan,
            kategoriMagang,
          },
          mentorUser,
        )
      ) {
        return res.status(400).json({
          message:
            kategoriMagang === "PKPA"
              ? "Peserta PKPA hanya dapat dibimbing oleh mentor yang memiliki akses Mentor PKPA"
              : "Mentor yang dipilih tidak sesuai dengan formasi peserta",
        });
      }
      resolvedMentorId = new mongoose.Types.ObjectId(cleanMentorId);
    }
    const statusMagang = computeInitialStatusMagang(startIso, endIso);

    /* HASH PASSWORD & CREATE USER + PENDAFTARAN */
    const hashedPassword = await bcrypt.hash(cleanPassword, 10);

    const user = await User.create({
      name: cleanName,
      email: cleanEmail,
      password: hashedPassword,
      roles: [rolePeserta._id],
      status: "Aktif",
      jurusan: finalJurusan,
      kategoriMagang,
      nim,
      nisn,
      jenjangPendidikan,
      wa: cleanWa,
      periode: periode || startIso.slice(0, 4),
    });

    try {
      await Pendaftaran.create({
        kategori: "sendiri",
        jumlahPeserta: 1,
        status: "Disetujui",
        jawabanAdmin: "Didaftarkan langsung oleh Admin/Superadmin",
        suratPengantar: "",
        peserta: [
          {
            user: user._id,
            nama: cleanName,
            posisi: posisiResult.posisi,
            subPosisi: posisiResult.subPosisi,
            jurusan: finalJurusan,
            kategoriMagang,
            asal: {
              jenis: resolvedAsalJenis as any,
              nama: cleanAsalNama,
            },
            mentor: resolvedMentorId || undefined,
            tanggalMulaiMagang: startIso,
            tanggalSelesaiMagang: endIso,
            tempatLahir: "",
            tanggalLahir: "",
            jenisKelamin: cleanJenisKelamin,
            provinsi: "",
            kota: "",
            kecamatan: "",
            kelurahan: "",
            alamatLengkap: "",
            email: cleanEmail,
            wa: cleanWa,
            nim,
            nisn,
            statusMagang,
          },
        ],
      } as any);
    } catch (pendaftaranErr) {
      await User.deleteOne({ _id: user._id }).catch(() => {});
      throw pendaftaranErr;
    }

    await captureManualInstansiSubmissions([
      {
        asal: { jenis: resolvedAsalJenis, nama: cleanAsalNama },
        jurusan: finalJurusan,
      },
    ]).catch((err) => {
      console.error("[CAPTURE INSTANSI DIRECT CREATE]", err);
    });

    /* KIRIM EMAIL */
    const emailSent = await sendEmail({
      to: cleanEmail,
      subject: "Akun & Penempatan Magang Anda Telah Dibuat",
      html: pesertaEmailTemplate({
        name: cleanName,
        email: cleanEmail,
        password: cleanPassword,
      }),
      attachments: getPanduanPesertaAttachments(),
    });

    return res.status(201).json({
      message: emailSent
        ? "Peserta berhasil didaftarkan & kredensial akun dikirim ke email"
        : "Peserta berhasil didaftarkan & akun dibuat, namun pengiriman email gagal. Catat kredensial untuk diberikan secara manual.",
      emailSent,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        status: user.status,
        posisi: posisiResult.posisi,
        subPosisi: posisiResult.subPosisi,
        tanggalMulaiMagang: startIso,
        tanggalSelesaiMagang: endIso,
      },
    });
  } catch (error: any) {
    console.error("[CREATE PESERTA + PENDAFTARAN]", error);
    return res.status(500).json({
      message: "Gagal mendaftarkan dan membuat akun peserta",
    });
  }
};

/* ================= GET DATA PESERTA ================= */
export const getPeserta = async (req: Request, res: Response) => {
  try {
    const rolePeserta = await Role.findOne({ name: "peserta" });

    if (!rolePeserta) {
      return res.status(500).json({
        message: "Role peserta belum tersedia",
      });
    }

    /* ================= USER PESERTA ================= */

    const users = await User.find({
      roles: rolePeserta._id,
    })
      .select(
        "name email status periode jurusan kategoriMagang nim nisn jenjangPendidikan wa createdAt",
      )
      .sort({ createdAt: -1 });

    /* ================= PENDAFTARAN ================= */

    const pendaftaran = await Pendaftaran.find()
      .populate("peserta.mentor", "name email")
      .sort({ createdAt: -1 });

    /* ================= GABUNGKAN DATA ================= */

    const result = users.map((user) => {
      let statusMagang = "Menunggu";
      let jurusan = user.jurusan || "";
      let kategoriMagang = user.kategoriMagang;
      let nim = (user as any).nim || "";
      let nisn = (user as any).nisn || "";
      let jenjangPendidikan = (user as any).jenjangPendidikan || "";
      let wa = (user as any).wa || "";
      let posisi = "";
      let subPosisi = "";
      let tanggalMulaiMagang = "";
      let tanggalSelesaiMagang = "";
      let asal: { jenis?: string; nama?: string } | null = null;
      let mentorName = "";
      let pendaftaranStatus = "";

      const userIdStr = String(user._id);
      const userEmailLower = user.email?.trim().toLowerCase() || "";
      let matchedPeserta: any = null;
      let matchedDaftar: any = null;
      let fallbackPeserta: any = null;
      let fallbackDaftar: any = null;

      for (const daftar of pendaftaran) {
        const peserta = daftar.peserta.find(
          (p: any) =>
            (p.user && String(p.user) === userIdStr) ||
            (p.email && p.email.trim().toLowerCase() === userEmailLower),
        );
        if (!peserta) continue;
        if (!fallbackPeserta) {
          fallbackPeserta = peserta;
          fallbackDaftar = daftar;
        }
        if (daftar.status === "Disetujui") {
          matchedPeserta = peserta;
          matchedDaftar = daftar;
          break;
        }
      }

      const selectedPeserta = matchedPeserta || fallbackPeserta;
      const selectedDaftar = matchedDaftar || fallbackDaftar;
      if (selectedPeserta) {
        statusMagang = selectedPeserta.statusMagang || "Menunggu";
        posisi = selectedPeserta.posisi || "";
        subPosisi = selectedPeserta.subPosisi || "";
        tanggalMulaiMagang = selectedPeserta.tanggalMulaiMagang || "";
        tanggalSelesaiMagang = selectedPeserta.tanggalSelesaiMagang || "";
        asal = selectedPeserta.asal
          ? {
              jenis: selectedPeserta.asal.jenis || "",
              nama: selectedPeserta.asal.nama || "",
            }
          : null;
        if (selectedPeserta.mentor?.name) {
          mentorName = selectedPeserta.mentor.name;
        }
        pendaftaranStatus = selectedDaftar?.status || "";
        if (!wa && selectedPeserta.wa) wa = selectedPeserta.wa;
        if (!jurusan && selectedPeserta.jurusan) {
          jurusan = selectedPeserta.jurusan;
        }
        if (!kategoriMagang && selectedPeserta.kategoriMagang) {
          kategoriMagang = selectedPeserta.kategoriMagang;
        }
        if (!nim && selectedPeserta.nim) {
          nim = selectedPeserta.nim;
        }
        if (!nisn && selectedPeserta.nisn) {
          nisn = selectedPeserta.nisn;
        }
      }

      return {
        ...user.toObject(),
        nim,
        nisn,
        jenjangPendidikan,
        wa,
        jurusan,
        posisi,
        subPosisi,
        tanggalMulaiMagang,
        tanggalSelesaiMagang,
        asal,
        mentorName,
        pendaftaranStatus,
        kategoriMagang: resolveKategoriMagang(jurusan, kategoriMagang),
        statusMagang,
      };
    });

    res.status(200).json(result);
  } catch (error) {
    console.error("[GET PESERTA]", error);
    res.status(500).json({
      message: "Gagal mengambil data peserta",
    });
  }
};

/* ================= NONAKTIFKAN PESERTA ================= */
export const nonaktifkanPeserta = async (req: Request, res: Response) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status: "Nonaktif" },
      { new: true },
    )
      .select("_id email")
      .lean();

    if (!user) {
      return res.status(404).json({ message: "Akun peserta tidak ditemukan" });
    }

    await Promise.all([
      cleanupAbsensiPhotosForUser({
        userId: user._id,
        email: user.email,
      }),
      cleanupPendaftaranFilesForUser({
        userId: user._id,
        email: user.email,
      }),
    ]);

    res.json({ message: "Akun berhasil dinonaktifkan" });
  } catch (error) {
    console.error("[NONAKTIFKAN PESERTA]", error);
    res.status(500).json({ message: "Gagal menonaktifkan akun" });
  }
};

/* ================= AKTIFKAN PESERTA ================= */
export const aktifkanPeserta = async (req: Request, res: Response) => {
  try {
    await User.findByIdAndUpdate(req.params.id, {
      status: "Aktif",
    });

    res.json({ message: "Akun berhasil diaktifkan" });
  } catch (error) {
    res.status(500).json({ message: "Gagal mengaktifkan akun" });
  }
};

/* ================= HAPUS AKUN PESERTA + DATA TERKAIT (SUPERADMIN ONLY) ================= */
export const deleteAkunPeserta = async (req: Request, res: Response) => {
  try {
    const userId = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ message: "ID akun peserta tidak valid" });
    }

    const userDoc = await User.findById(userId)
      .select("_id name email roles")
      .lean<any>();
    if (!userDoc) {
      return res.status(404).json({ message: "Akun peserta tidak ditemukan" });
    }

    const roleDocs = await Role.find({ _id: { $in: userDoc.roles || [] } })
      .select("name")
      .lean<any[]>();
    const hasElevatedRole = roleDocs.some(
      (r) => String(r.name || "").trim().toLowerCase() !== "peserta",
    );
    if (hasElevatedRole) {
      return res.status(400).json({
        message: "Akun ini memiliki role non-peserta dan tidak dapat dihapus dari sini.",
      });
    }

    const targetName = String(userDoc.name || "").trim();
    const targetEmail = normalizeEmail(userDoc.email);
    const emailRegex = targetEmail
      ? new RegExp(`^${escapeRegex(targetEmail)}$`, "i")
      : null;

    // Bersihkan subdokumen peserta dari seluruh pendaftaran yang tertaut
    const pendaftaranFilter: any = emailRegex
      ? { $or: [{ "peserta.user": userDoc._id }, { "peserta.email": emailRegex }] }
      : { "peserta.user": userDoc._id };

    const matchingPendaftaran = await Pendaftaran.find(pendaftaranFilter);
    let removedFromPendaftaran = 0;

    for (const daftar of matchingPendaftaran) {
      const beforeCount = daftar.peserta.length;
      const remaining = (daftar.peserta as any[]).filter((ps) => {
        const psUserMatch = ps?.user && String(ps.user) === userId;
        const psEmailMatch =
          targetEmail && normalizeEmail(ps?.email) === targetEmail;
        return !psUserMatch && !psEmailMatch;
      });

      if (remaining.length === beforeCount) continue;
      removedFromPendaftaran += beforeCount - remaining.length;

      if (remaining.length === 0) {
        unlinkLocalUploadFile(daftar.suratPengantar);
        unlinkLocalUploadFile(daftar.suratBalasan);
        await Pendaftaran.deleteOne({ _id: daftar._id });
      } else {
        daftar.peserta = remaining as any;
        daftar.jumlahPeserta = remaining.length;
        daftar.kategori = remaining.length <= 1 ? "sendiri" : "bersama";
        daftar.markModified("peserta");
        await daftar.save();
      }
    }

    await cleanupDeletedPesertaData({
      email: targetEmail,
      linkedUserId: userId,
    });

    return res.json({
      message:
        removedFromPendaftaran > 0
          ? `Akun peserta "${targetName || targetEmail}" beserta data pendaftaran & riwayatnya berhasil dihapus.`
          : `Akun peserta "${targetName || targetEmail}" berhasil dihapus.`,
    });
  } catch (error) {
    console.error("[DELETE AKUN PESERTA]", error);
    return res.status(500).json({ message: "Gagal menghapus akun peserta" });
  }
};

/* ================= UPDATE POSISI PESERTA ================= */
export const updatePosisiPeserta = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { indexPeserta, posisi, subPosisi } = req.body;

    console.log("UPDATE POSISI MASUK:", { id, indexPeserta, posisi, subPosisi });

    if (indexPeserta === undefined || !posisi) {
      return res.status(400).json({
        message: "indexPeserta dan posisi wajib diisi",
      });
    }

    const index = Number(indexPeserta);
    if (Number.isNaN(index)) {
      return res.status(400).json({
        message: "indexPeserta harus number",
      });
    }

    const pendaftaran = await Pendaftaran.findById(id);
    if (!pendaftaran) {
      return res.status(404).json({
        message: "Pendaftaran tidak ditemukan",
      });
    }

    if (!pendaftaran.peserta[index]) {
      return res.status(400).json({
        message: "Index peserta tidak valid",
      });
    }

    const cleanPosisi = String(posisi).trim();
    const isPengujian = cleanPosisi.toLowerCase() === "fungsi pengujian";

    // ✅ UPDATE POSISI & SUB-POSISI
    pendaftaran.peserta[index].posisi = cleanPosisi;
    pendaftaran.peserta[index].subPosisi = isPengujian
      ? String(subPosisi || "").trim()
      : "";
    await pendaftaran.save();

    const populated = await Pendaftaran.findById(id).populate(
      "peserta.mentor",
      "name email posisiMentor isMentorPkpa",
    );

    return res.status(200).json({
      message: "Posisi magang berhasil diperbarui",
      data: populated || pendaftaran,
    });
  } catch (error: any) {
    console.error("[UPDATE POSISI ERROR]", error);
    return res.status(500).json({
      message: "Internal server error",
    });
  }
};

/* ================= UPDATE STATUS MAGANG ================= */
export const updateStatusMagang = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { indexPeserta, statusMagang } = req.body;

    if (indexPeserta === undefined || !statusMagang) {
      return res.status(400).json({
        message: "indexPeserta dan statusMagang wajib diisi",
      });
    }

    const index = Number(indexPeserta);

    const pendaftaran = await Pendaftaran.findById(id);

    if (!pendaftaran) {
      return res.status(404).json({
        message: "Pendaftaran tidak ditemukan",
      });
    }

    if (!pendaftaran.peserta[index]) {
      return res.status(400).json({
        message: "Index peserta tidak valid",
      });
    }

    // ✅ UPDATE STATUS MAGANG
    pendaftaran.peserta[index].statusMagang = statusMagang;

    await pendaftaran.save();

    res.status(200).json({
      message: "Status magang berhasil diperbarui",
      data: pendaftaran,
    });
  } catch (err) {
    console.error("[UPDATE STATUS MAGANG]", err);
    res.status(500).json({
      message: "Gagal update status magang",
    });
  }
};

/* ================= CORE SUPERADMIN LOGIN ================= */
export const superadminCoreLogin = async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message: "Email dan password wajib diisi",
      });
    }

    const user = await User.findOne({ email }).populate("roles");

    if (!user) {
      return res.status(404).json({
        message: "User tidak ditemukan",
      });
    }

    const roleNames = user.roles.map((r: any) => r.name);

    /* 🚨 HARD VALIDATION */
    if (!roleNames.includes("superadmin")) {
      return res.status(403).json({
        message: "Akses hanya untuk Superadmin",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        message: "Password salah",
      });
    }

    const token = jwt.sign(
      {
        id: user._id,
        name: user.name,
        email: user.email,
        roles: roleNames,
        coreAccess: true,
      },
      process.env.JWT_SECRET as string,
      { expiresIn: "1d" },
    );

    return res.status(200).json({
      message: "Login core berhasil",
      token,
      roles: roleNames,
    });
  } catch (error) {
    console.error("[CORE LOGIN ERROR]", error);
    return res.status(500).json({
      message: "Gagal login core",
    });
  }
};
