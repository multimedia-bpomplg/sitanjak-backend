import { Request, Response } from "express";
import fs from "fs";
import path from "path";
import Panduan, { PanduanTarget } from "../models/Panduan";
import { AuthRequest } from "../middlewares/auth.middleware";

const VALID_TARGETS: PanduanTarget[] = [
  "peserta",
  "mentor",
  "admin",
  "pendaftaran",
  "format-laporan-reguler",
  "format-laporan-pkpa",
];

const DEFAULT_TITLES: Record<PanduanTarget, string> = {
  peserta: "Buku Panduan Peserta Magang",
  mentor: "Buku Panduan Mentor Pembimbing",
  admin: "Buku Panduan Administrator",
  pendaftaran: "Buku Panduan Pendaftaran Magang",
  "format-laporan-reguler": "Format Laporan Akhir Magang (Reguler)",
  "format-laporan-pkpa": "Format Laporan Akhir Magang (PKPA)",
};

function isValidTarget(value: string): value is PanduanTarget {
  return VALID_TARGETS.includes(value as PanduanTarget);
}

function removeDiskFile(fileName?: string | null) {
  if (!fileName) return;
  const fullPath = path.join(process.cwd(), "uploads", "panduan", fileName);
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn("[PANDUAN CLEANUP WARN]", err);
  }
}

function removeDiskVideoFile(fileName?: string | null) {
  if (!fileName) return;
  const fullPath = path.join(process.cwd(), "uploads", "panduan-video", fileName);
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn("[PANDUAN VIDEO CLEANUP WARN]", err);
  }
}

function serializePanduanDoc(doc: any) {
  if (!doc) return null;
  const hasPdf = Boolean(doc.fileName);
  const resolvedVideoUrl =
    doc.videoType === "upload" && doc.videoFileName
      ? `/uploads/panduan-video/${doc.videoFileName}`
      : doc.videoUrl || "";
  const hasVideo = Boolean(resolvedVideoUrl);

  if (!hasPdf && !hasVideo) return null;

  return {
    target: doc.target,
    title: doc.title,
    fileName: doc.fileName || "",
    originalName: doc.originalName || "",
    fileSize: doc.fileSize || 0,
    fileUrl: hasPdf ? `/uploads/panduan/${doc.fileName}` : "",
    videoType: hasVideo ? doc.videoType || (doc.videoFileName ? "upload" : "url") : null,
    videoUrl: resolvedVideoUrl,
    videoTitle: doc.videoTitle || "",
    videoFileName: doc.videoFileName || "",
    videoOriginalName: doc.videoOriginalName || "",
    videoFileSize: doc.videoFileSize || 0,
    uploadedBy: doc.uploadedBy || null,
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
  };
}

/* ================= GET ALL PANDUAN ================= */
export const getAllPanduan = async (_req: Request, res: Response) => {
  try {
    const docs = await Panduan.find()
      .populate("uploadedBy", "name email")
      .lean();

    const byTarget: Record<PanduanTarget, any> = {
      peserta: null,
      mentor: null,
      admin: null,
      pendaftaran: null,
      "format-laporan-reguler": null,
      "format-laporan-pkpa": null,
    };

    for (const doc of docs as any[]) {
      const targetKey = String(doc.target || "");
      if (isValidTarget(targetKey)) {
        const serialized = serializePanduanDoc(doc);
        if (serialized) {
          byTarget[targetKey] = serialized;
        }
      }
    }

    return res.json({
      success: true,
      data: byTarget,
    });
  } catch (error) {
    console.error("[GET PANDUAN ERROR]", error);
    return res.status(500).json({
      success: false,
      message: "Gagal mengambil data panduan",
    });
  }
};

/* ================= GET PUBLIC PANDUAN (LANDING PAGE) ================= */
export const getPublicPanduan = async (_req: Request, res: Response) => {
  try {
    const doc = await Panduan.findOne({ target: "pendaftaran" }).lean();

    return res.json({
      success: true,
      data: {
        pendaftaran: serializePanduanDoc(doc),
      },
    });
  } catch (error) {
    console.error("[GET PUBLIC PANDUAN ERROR]", error);
    return res.status(500).json({
      success: false,
      message: "Gagal mengambil data panduan pendaftaran",
    });
  }
};

/* ================= UPLOAD / REPLACE PANDUAN ================= */
export const uploadPanduanByTarget = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const rawTarget = String(req.params.target || "").toLowerCase();
    if (!isValidTarget(rawTarget)) {
      if (req.file?.filename) removeDiskFile(req.file.filename);
      return res.status(400).json({
        success: false,
        message:
          "Target panduan harus 'peserta', 'mentor', 'admin', 'pendaftaran', 'format-laporan-reguler', atau 'format-laporan-pkpa'",
      });
    }

    if (
      rawTarget === "admin" &&
      !(Array.isArray(req.user?.roles) && req.user.roles.includes("superadmin"))
    ) {
      if (req.file?.filename) removeDiskFile(req.file.filename);
      return res.status(403).json({
        success: false,
        message: "Hanya Superadmin yang dapat mengelola panduan Admin",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "File PDF panduan wajib diunggah",
      });
    }

    const customTitle = String(req.body?.title || "").trim();
    const title = customTitle || DEFAULT_TITLES[rawTarget];

    const existing = await Panduan.findOne({ target: rawTarget });
    const oldFileName = existing?.fileName;

    const updated = await Panduan.findOneAndUpdate(
      { target: rawTarget },
      {
        $set: {
          target: rawTarget,
          title,
          fileName: req.file.filename,
          originalName: req.file.originalname,
          fileSize: req.file.size,
          uploadedBy: req.user?.id || null,
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).populate("uploadedBy", "name email");

    if (oldFileName && oldFileName !== req.file.filename) {
      removeDiskFile(oldFileName);
    }

    return res.json({
      success: true,
      message: `Panduan ${rawTarget} berhasil diperbarui`,
      data: serializePanduanDoc(updated),
    });
  } catch (error) {
    if (req.file?.filename) removeDiskFile(req.file.filename);
    console.error("[UPLOAD PANDUAN ERROR]", error);
    return res.status(500).json({
      success: false,
      message: "Gagal mengunggah file panduan",
    });
  }
};

/* ================= DELETE / RESET PANDUAN ================= */
export const deletePanduanByTarget = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const rawTarget = String(req.params.target || "").toLowerCase();
    if (!isValidTarget(rawTarget)) {
      return res.status(400).json({
        success: false,
        message:
          "Target panduan harus 'peserta', 'mentor', 'admin', 'pendaftaran', 'format-laporan-reguler', atau 'format-laporan-pkpa'",
      });
    }

    if (
      rawTarget === "admin" &&
      !(Array.isArray(req.user?.roles) && req.user.roles.includes("superadmin"))
    ) {
      return res.status(403).json({
        success: false,
        message: "Hanya Superadmin yang dapat menghapus panduan Admin",
      });
    }

    const existing = await Panduan.findOne({ target: rawTarget });
    if (!existing || !existing.fileName) {
      return res.status(404).json({
        success: false,
        message: `File panduan ${rawTarget} belum diunggah`,
      });
    }

    const fileNameToDelete = existing.fileName;
    const hasVideo = Boolean(existing.videoUrl || existing.videoFileName);

    if (hasVideo) {
      await Panduan.updateOne(
        { _id: existing._id },
        {
          $set: {
            fileName: "",
            originalName: "",
            fileSize: 0,
            uploadedBy: req.user?.id || null,
          },
        },
      );
    } else {
      await Panduan.deleteOne({ _id: existing._id });
    }
    removeDiskFile(fileNameToDelete);

    return res.json({
      success: true,
      message: `File PDF panduan ${rawTarget} berhasil dihapus`,
    });
  } catch (error) {
    console.error("[DELETE PANDUAN ERROR]", error);
    return res.status(500).json({
      success: false,
      message: "Gagal menghapus file panduan",
    });
  }
};

/* ================= UPSERT VIDEO PANDUAN ================= */
export const upsertPanduanVideoByTarget = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const rawTarget = String(req.params.target || "").toLowerCase();
    if (!isValidTarget(rawTarget)) {
      if (req.file?.filename) removeDiskVideoFile(req.file.filename);
      return res.status(400).json({
        success: false,
        message: "Target panduan tidak valid",
      });
    }

    if (
      rawTarget === "admin" &&
      !(Array.isArray(req.user?.roles) && req.user.roles.includes("superadmin"))
    ) {
      if (req.file?.filename) removeDiskVideoFile(req.file.filename);
      return res.status(403).json({
        success: false,
        message: "Hanya Superadmin yang dapat mengelola panduan Admin",
      });
    }

    const existing = await Panduan.findOne({ target: rawTarget });
    const oldVideoFile = existing?.videoFileName;
    const videoTitle = String(req.body?.videoTitle || "").trim();

    if (req.file) {
      const updated = await Panduan.findOneAndUpdate(
        { target: rawTarget },
        {
          $set: {
            target: rawTarget,
            title: existing?.title || DEFAULT_TITLES[rawTarget],
            videoType: "upload",
            videoUrl: "",
            videoTitle: videoTitle || req.file.originalname,
            videoFileName: req.file.filename,
            videoOriginalName: req.file.originalname,
            videoFileSize: req.file.size,
            uploadedBy: req.user?.id || null,
          },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      ).populate("uploadedBy", "name email");

      if (oldVideoFile && oldVideoFile !== req.file.filename) {
        removeDiskVideoFile(oldVideoFile);
      }

      return res.json({
        success: true,
        message: "Video panduan berhasil diunggah",
        data: serializePanduanDoc(updated),
      });
    }

    const rawUrl = String(req.body?.videoUrl || "").trim();
    if (!rawUrl || !/^https?:\/\/.+/i.test(rawUrl)) {
      return res.status(400).json({
        success: false,
        message:
          "Masukkan URL video yang valid (diawali http:// atau https://) atau unggah file video",
      });
    }

    const updated = await Panduan.findOneAndUpdate(
      { target: rawTarget },
      {
        $set: {
          target: rawTarget,
          title: existing?.title || DEFAULT_TITLES[rawTarget],
          videoType: "url",
          videoUrl: rawUrl,
          videoTitle: videoTitle || "Video Tutorial Pendaftaran Magang",
          videoFileName: "",
          videoOriginalName: "",
          videoFileSize: 0,
          uploadedBy: req.user?.id || null,
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).populate("uploadedBy", "name email");

    if (oldVideoFile) {
      removeDiskVideoFile(oldVideoFile);
    }

    return res.json({
      success: true,
      message: "Tautan video panduan berhasil disimpan",
      data: serializePanduanDoc(updated),
    });
  } catch (error) {
    if (req.file?.filename) removeDiskVideoFile(req.file.filename);
    console.error("[UPSERT PANDUAN VIDEO ERROR]", error);
    return res.status(500).json({
      success: false,
      message: "Gagal menyimpan video panduan",
    });
  }
};

/* ================= DELETE VIDEO PANDUAN ================= */
export const deletePanduanVideoByTarget = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const rawTarget = String(req.params.target || "").toLowerCase();
    if (!isValidTarget(rawTarget)) {
      return res.status(400).json({
        success: false,
        message: "Target panduan tidak valid",
      });
    }

    if (
      rawTarget === "admin" &&
      !(Array.isArray(req.user?.roles) && req.user.roles.includes("superadmin"))
    ) {
      return res.status(403).json({
        success: false,
        message: "Hanya Superadmin yang dapat menghapus panduan Admin",
      });
    }

    const existing = await Panduan.findOne({ target: rawTarget });
    if (!existing || (!existing.videoUrl && !existing.videoFileName)) {
      return res.status(404).json({
        success: false,
        message: "Video panduan belum diatur",
      });
    }

    const oldVideoFile = existing.videoFileName;
    if (existing.fileName) {
      await Panduan.updateOne(
        { _id: existing._id },
        {
          $set: {
            videoType: null,
            videoUrl: "",
            videoTitle: "",
            videoFileName: "",
            videoOriginalName: "",
            videoFileSize: 0,
            uploadedBy: req.user?.id || null,
          },
        },
      );
    } else {
      await Panduan.deleteOne({ _id: existing._id });
    }
    removeDiskVideoFile(oldVideoFile);

    return res.json({
      success: true,
      message: "Video panduan berhasil dihapus",
    });
  } catch (error) {
    console.error("[DELETE PANDUAN VIDEO ERROR]", error);
    return res.status(500).json({
      success: false,
      message: "Gagal menghapus video panduan",
    });
  }
};
