// middlewares/upload.middleware.ts
import multer from "multer";
import fs from "fs";
import path from "path";

/* ================== HELPER ================== */
const ensureDir = (dir: string) => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
};

/* ================== STORAGE LAPORAN AKHIR ================== */
const storageLaporanAkhir = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/laporan-akhir";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const filename = `laporan-akhir-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, filename);
  },
});

/* ================== FILTER PDF ================== */
const pdfFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  if (file.mimetype !== "application/pdf") {
    cb(new Error("Hanya file PDF yang diperbolehkan"));
  } else {
    cb(null, true);
  }
};

/* ================== FILTER IMAGE/PDF ================== */
const imagePdfFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  if (
    file.mimetype.startsWith("image/") ||
    file.mimetype === "application/pdf"
  ) {
    cb(null, true);
  } else {
    cb(new Error("Hanya gambar atau PDF yang diperbolehkan"));
  }
};

/* ================== STORAGE SURAT ================== */
const storagePengantar = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/surat-pengantar";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`);
  },
});

const storageBalasan = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/surat-balasan";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`);
  },
});

/* ================== STORAGE LOGBOOK ================== */
const storageLogbook = multer.diskStorage({
  destination: (_req, file, cb) => {
    const dir =
      file.mimetype === "application/pdf"
        ? "uploads/logbook/pdf"
        : "uploads/logbook/image";

    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname || "");
    const safeExt = rawExt.replace(/[^a-zA-Z0-9.]/g, "").toLowerCase();
    const rawBase = path.basename(file.originalname || "file", rawExt);
    const safeBase =
      rawBase
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "file";
    cb(
      null,
      `${Date.now()}-${Math.round(Math.random() * 1e6)}-${safeBase}${safeExt}`,
    );
  },
});

const storageLogbookAlt = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/logbook";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const filename = `logbook-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, filename);
  },
});

/* ================= STORAGE SURAT SELESAI MAGANG ================= */
const storageSuratSelesai = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/surat-selesai";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const filename = `surat-selesai-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, filename);
  },
});

export const uploadSuratSelesaiMagang = multer({
  storage: storageSuratSelesai,
  fileFilter: pdfFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});

/* ================= STORAGE SERTIFIKAT MAGANG ================= */
const storageSertifikat = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/sertifikat";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const filename = `sertifikat-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, filename);
  },
});

export const uploadSertifikatMagang = multer({
  storage: storageSertifikat,
  fileFilter: pdfFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});

/* ================== EXPORT ================== */
export const uploadSuratPengantar = multer({
  storage: storagePengantar,
  fileFilter: pdfFilter,
  limits: { fileSize: 5 * 1024 * 1024 },
});

export const uploadSuratBalasan = multer({
  storage: storageBalasan,
  fileFilter: pdfFilter,
  limits: { fileSize: 5 * 1024 * 1024 },
});

export const uploadLogbook = multer({
  storage: storageLogbook,
  fileFilter: imagePdfFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB (untuk PDF maks 5 MB; foto dicek <= 2 MB di controller)
  },
});

export const uploadLogbookAlt = multer({
  storage: storageLogbookAlt,
  fileFilter: imagePdfFilter,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 5,
  },
});

// 🔥 BARU: Upload Laporan Akhir
export const uploadLaporanAkhir = multer({
  storage: storageLaporanAkhir,
  fileFilter: pdfFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
  },
});

// STORAGE BANNER
const storageBanner = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/announcements";
    ensureDir(dir);
    cb(null, dir);
  },

  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `banner-${Date.now()}${ext}`);
  },
});

export const uploadBanner = multer({
  storage: storageBanner,
  fileFilter: imagePdfFilter,
  limits: { fileSize: 3 * 1024 * 1024 },
});

/* ================= STORAGE ABSENSI (FOTO WAJAH) ================= */
const storageAbsensi = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/absensi";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || ".jpg";
    const filename = `absen-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, filename);
  },
});

const imageOnlyFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  if (file.mimetype.startsWith("image/")) {
    cb(null, true);
  } else {
    cb(new Error("Hanya file gambar yang diperbolehkan untuk foto absensi"));
  }
};

export const uploadAbsensi = multer({
  storage: storageAbsensi,
  fileFilter: imageOnlyFilter,
  limits: { fileSize: 150 * 1024 }, // Maksimal ~100KB (+ toleransi header/encoding)
});

/* ================= STORAGE PANDUAN (PESERTA & MENTOR) ================= */
const storagePanduan = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/panduan";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || ".pdf";
    const rawTarget = String(req.params?.target || "").toLowerCase();
    const safeTarget = [
      "peserta",
      "mentor",
      "admin",
      "pendaftaran",
      "format-laporan-reguler",
      "format-laporan-pkpa",
    ].includes(rawTarget)
      ? rawTarget
      : "peserta";
    const filename = `panduan-${safeTarget}-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
    cb(null, filename);
  },
});

export const uploadPanduan = multer({
  storage: storagePanduan,
  fileFilter: pdfFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // Maksimal 10MB
});

/* ================= STORAGE VIDEO PANDUAN ================= */
const storagePanduanVideo = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/panduan-video";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".mp4";
    const rawTarget = String(req.params?.target || "").toLowerCase();
    const safeTarget = [
      "peserta",
      "mentor",
      "admin",
      "pendaftaran",
    ].includes(rawTarget)
      ? rawTarget
      : "pendaftaran";
    const filename = `panduan-video-${safeTarget}-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
    cb(null, filename);
  },
});

const panduanVideoFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  const allowedMimes = ["video/mp4", "video/webm", "video/quicktime"];
  const ext = path.extname(file.originalname).toLowerCase();
  const allowedExts = [".mp4", ".webm", ".mov"];
  if (allowedMimes.includes(file.mimetype) || allowedExts.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error("Format video harus MP4, WebM, atau MOV"));
  }
};

export const uploadPanduanVideo = multer({
  storage: storagePanduanVideo,
  fileFilter: panduanVideoFilter,
  limits: { fileSize: 100 * 1024 * 1024 }, // Maksimal 100MB
});

/* ================= STORAGE HERO LANDING IMAGE ================= */
const storageHeroImage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/hero";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || ".png";
    const filename = `hero-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
    cb(null, filename);
  },
});

const heroImageFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  const allowed = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
  if (allowed.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      new Error(
        "Hanya file gambar berformat PNG, JPG, atau WebP yang diperbolehkan",
      ),
    );
  }
};

export const uploadHeroImage = multer({
  storage: storageHeroImage,
  fileFilter: heroImageFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // Maksimal 5MB
});

/* ================= STORAGE GALLERY LANDING IMAGE ================= */
const storageGalleryImage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = "uploads/gallery";
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || ".webp";
    const filename = `gallery-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
    cb(null, filename);
  },
});

const galleryImageFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  const allowed = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
  if (allowed.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      new Error(
        "Hanya file gambar berformat PNG, JPG, atau WebP yang diperbolehkan",
      ),
    );
  }
};

export const uploadGalleryImage = multer({
  storage: storageGalleryImage,
  fileFilter: galleryImageFilter,
  limits: { fileSize: 350 * 1024 }, // Maksimal 350KB (wajib sudah terkompresi)
});
