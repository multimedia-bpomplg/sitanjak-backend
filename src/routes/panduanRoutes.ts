import { Router, Request, Response, NextFunction } from "express";
import {
  getAllPanduan,
  getPublicPanduan,
  uploadPanduanByTarget,
  deletePanduanByTarget,
  upsertPanduanVideoByTarget,
  deletePanduanVideoByTarget,
} from "../controllers/panduanController";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import {
  uploadPanduan,
  uploadPanduanVideo,
} from "../middlewares/upload.middleware";

const router = Router();

const handlePanduanUpload = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  uploadPanduan.single("file")(req, res, (err: any) => {
    if (err) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? "Ukuran file PDF maksimal 10MB"
          : err.message || "File tidak valid";
      return res.status(400).json({ success: false, message });
    }
    next();
  });
};

const handlePanduanVideoUpload = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const contentType = String(req.headers["content-type"] || "");
  if (!contentType.includes("multipart/form-data")) {
    next();
    return;
  }
  uploadPanduanVideo.single("video")(req, res, (err: any) => {
    if (err) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? "Ukuran file video maksimal 100MB"
          : err.message || "File video tidak valid";
      return res.status(400).json({ success: false, message });
    }
    next();
  });
};

// Publik: baca link panduan pendaftaran untuk landing page
router.get("/public", getPublicPanduan);

// Semua user login dapat membaca metadata panduan aktif
router.get("/", authMiddleware, getAllPanduan);

// Hanya admin & superadmin yang dapat mengunggah atau menghapus file panduan PDF maupun video
router.post(
  "/:target",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  handlePanduanUpload,
  uploadPanduanByTarget,
);

router.delete(
  "/:target",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  deletePanduanByTarget,
);

router.put(
  "/:target/video",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  handlePanduanVideoUpload,
  upsertPanduanVideoByTarget,
);

router.delete(
  "/:target/video",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  deletePanduanVideoByTarget,
);

export default router;
