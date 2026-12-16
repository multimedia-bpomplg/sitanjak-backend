import { Response } from "express";
import bcrypt from "bcryptjs";
import User from "../models/User";
import { sendEmail } from "../utils/sendEmail";
import { passwordChangedEmail } from "../utils/ALERTEmail";
import Pendaftaran from "../models/pendaftaran";
import { resolveKategoriMagang } from "../utils/pesertaKategori";
import {
  getJenisInstansiLookup,
  normalizeNameKey,
} from "../services/instansiService";

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ======================================================
   GET DATA PESERTA LOGIN (PROFILE PESERTA)
   - Digunakan di dashboard peserta
   - Mengambil data user + data pendaftaran
====================================================== */
export const getPesertaMe = async (req: any, res: Response) => {
  try {
    // ID user diambil dari token JWT (authMiddleware)
    const userId = req.user.id;

    // Ambil data user (tanpa password)
    const user = await User.findById(userId).select(
      "name email roles posisiMagang jurusan kategoriMagang nim nisn jenjangPendidikan",
    );

    // Ambil data pendaftaran + mentor (prioritaskan berdasarkan user, fallback email)
    let pendaftaran = await Pendaftaran.findOne({ user: userId })
      .sort({ createdAt: -1 })
      .populate("peserta.mentor", "name email posisiMentor");

    if (!pendaftaran && user?.email) {
      const emailRegex = new RegExp(
        `^${escapeRegex(user.email.trim())}$`,
        "i",
      );
      pendaftaran =
        (await Pendaftaran.findOne({
          status: "Disetujui",
          "peserta.email": emailRegex,
        })
          .sort({ createdAt: -1 })
          .populate("peserta.mentor", "name email posisiMentor")) ||
        (await Pendaftaran.findOne({
          "peserta.email": emailRegex,
        })
          .sort({ createdAt: -1 })
          .populate("peserta.mentor", "name email posisiMentor"));
    }

    const kategoriMagang = resolveKategoriMagang(
      user?.jurusan,
      user?.kategoriMagang,
    );

    // Kirim response ke frontend
    res.json({
      user: user
        ? {
            ...user.toObject(),
            kategoriMagang,
          }
        : null,
      pendaftaran,
    });
  } catch (err) {
    // Error server
    res.status(500).json({ message: "Gagal mengambil data peserta" });
  }
};

/* ======================================================
   LENGKAPI PROFIL PESERTA (NIM UNTUK MAHASISWA / NISN UNTUK SMA/SMK)
====================================================== */
export const lengkapiProfilPeserta = async (req: any, res: Response) => {
  try {
    const reqRoles = Array.isArray(req.user?.roles) ? req.user.roles : [];
    if (!reqRoles.includes("peserta")) {
      return res.status(403).json({
        message: "Hanya akun peserta yang dapat melengkapi profil peserta.",
      });
    }

    const userId = req.user.id;
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    const emailTrimmed = String(user.email || "").trim();
    const emailRegex = emailTrimmed
      ? new RegExp(`^${escapeRegex(emailTrimmed)}$`, "i")
      : null;

    // Cari pendaftaran milik peserta untuk mengetahui asal jenis (Universitas / SMK)
    let pendaftaranList: any[] = [];
    if (emailRegex) {
      pendaftaranList = await Pendaftaran.find({
        "peserta.email": emailRegex,
      }).sort({ createdAt: -1 });
    }

    let matchedAsalJenis = "";
    for (const pend of pendaftaranList) {
      const found = (pend.peserta || []).find(
        (ps: any) =>
          String(ps.email || "").trim().toLowerCase() ===
          emailTrimmed.toLowerCase(),
      );
      if (found?.asal?.jenis) {
        matchedAsalJenis = String(found.asal.jenis).trim();
        break;
      }
    }

    const jenisMap = await getJenisInstansiLookup();
    const matchedJenisCfg = jenisMap.get(normalizeNameKey(matchedAsalJenis));

    let jenjang: "Mahasiswa" | "SMA/SMK" | "" = "";
    if (matchedJenisCfg?.jenjangDefault) {
      jenjang = matchedJenisCfg.jenjangDefault;
    } else if (matchedAsalJenis === "Universitas") {
      jenjang = "Mahasiswa";
    } else if (
      matchedAsalJenis === "SMK" ||
      matchedAsalJenis.toUpperCase() === "SMA"
    ) {
      jenjang = "SMA/SMK";
    } else {
      const rawJenjang = String(req.body?.jenjangPendidikan || "").trim();
      if (rawJenjang === "Mahasiswa" || rawJenjang === "SMA/SMK") {
        jenjang = rawJenjang;
      }
    }

    if (!jenjang) {
      return res.status(400).json({
        message: "Pilih jenjang pendidikan (Mahasiswa atau SMA/SMK)",
      });
    }

    let cleanNim = "";
    let cleanNisn = "";

    if (jenjang === "Mahasiswa") {
      cleanNim = String(req.body?.nim || "").trim();
      if (!/^[A-Za-z0-9._/-]{5,30}$/.test(cleanNim)) {
        return res.status(400).json({
          message:
            "NIM wajib diisi (5–30 karakter huruf/angka, tanpa spasi)",
        });
      }
    } else {
      cleanNisn = String(req.body?.nisn || "").trim();
      if (!/^\d{10}$/.test(cleanNisn)) {
        return res.status(400).json({
          message: "NISN wajib diisi berupa 10 digit angka",
        });
      }
    }

    user.jenjangPendidikan = jenjang;
    user.nim = cleanNim;
    user.nisn = cleanNisn;
    await user.save();

    // Sinkronkan ke seluruh record Pendaftaran yang memuat email peserta ini
    if (pendaftaranList.length > 0) {
      await Promise.all(
        pendaftaranList.map(async (pend) => {
          let modified = false;
          for (const ps of pend.peserta || []) {
            if (
              String(ps.email || "").trim().toLowerCase() ===
              emailTrimmed.toLowerCase()
            ) {
              ps.nim = cleanNim;
              ps.nisn = cleanNisn;
              modified = true;
            }
          }
          if (modified) {
            await pend.save();
          }
        }),
      );
    }

    return res.json({
      message: "Profil berhasil dilengkapi",
      nim: cleanNim,
      nisn: cleanNisn,
      jenjangPendidikan: jenjang,
    });
  } catch (error) {
    console.error("Lengkapi profil peserta error:", error);
    return res.status(500).json({
      message: "Gagal menyimpan kelengkapan profil",
    });
  }
};

/* ======================================================
   GANTI PASSWORD PESERTA
   - Memvalidasi password lama
   - Menyimpan password baru (hash bcrypt)
   - Mengirim email notifikasi (opsional & aman)
====================================================== */
export const gantiPasswordPeserta = async (req: any, res: Response) => {
  try {
    // Ambil ID user dari token JWT
    const userId = req.user.id;

    // Ambil data dari body request
    const { passwordLama, passwordBaru, konfirmasiPassword } = req.body;

    /* ================= VALIDASI INPUT ================= */

    // Semua field wajib diisi
    if (!passwordLama || !passwordBaru || !konfirmasiPassword) {
      return res.status(400).json({ message: "Semua field wajib diisi" });
    }

    // Password baru & konfirmasi harus sama
    if (passwordBaru !== konfirmasiPassword) {
      return res
        .status(400)
        .json({ message: "Konfirmasi password tidak cocok" });
    }

    // Minimal panjang password
    if (passwordBaru.length < 8) {
      return res.status(400).json({ message: "Password minimal 8 karakter" });
    }

    /* ================= AMBIL USER ================= */

    // Cari user berdasarkan ID
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    /* ================= CEK PASSWORD LAMA ================= */

    // Cocokkan password lama dengan hash di database
    const isMatch = await bcrypt.compare(passwordLama, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Password lama salah" });
    }

    /* ================= SIMPAN PASSWORD BARU ================= */

    // Hash password baru
    user.password = await bcrypt.hash(passwordBaru, 10);

    // Catat waktu perubahan password (opsional untuk security)
    user.passwordChangedAt = new Date();

    // Simpan ke database
    await user.save();

    /* ================= KIRIM EMAIL NOTIFIKASI =================
       - Email bersifat opsional
       - Jika gagal, TIDAK membatalkan proses utama
    =========================================================== */
    if (user.email && user.email.includes("@")) {
      try {
        // Generate konten email
        const emailContent = passwordChangedEmail(user.name, user.email);

        // Kirim email
        await sendEmail({
          to: user.email,
          subject: emailContent.subject,
          html: emailContent.html,
        });
      } catch (emailError) {
        // Error email hanya di-log
        console.error("Gagal kirim email notifikasi:", emailError);
        // ❗ Sengaja tidak throw error
      }
    }

    /* ================= RESPONSE SUKSES ================= */

    return res.json({
      message: "Password berhasil diganti",
    });
  } catch (error) {
    // Error tak terduga
    console.error("Ganti password error:", error);
    return res.status(500).json({
      message: "Terjadi kesalahan server",
    });
  }
};
