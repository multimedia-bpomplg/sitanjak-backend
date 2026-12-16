import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import {
  approveInstansi,
  approvePendingJurusan,
  createInstansi,
  createJenisInstansi,
  deleteInstansi,
  deleteJenisInstansi,
  getManageInstansi,
  getPublicInstansi,
  rejectPendingJurusan,
  updateInstansi,
  updateJenisInstansi,
} from "../controllers/instansiController";

const router = Router();

/* PUBLIC — untuk dropdown pendaftaran & filter */
router.get("/", getPublicInstansi);

/* SUPERADMIN ONLY — kelola jenis instansi */
router.post(
  "/jenis",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  createJenisInstansi,
);
router.put(
  "/jenis/:id",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  updateJenisInstansi,
);
router.delete(
  "/jenis/:id",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  deleteJenisInstansi,
);

/* SUPERADMIN ONLY — kelola instansi & jurusan + moderasi input peserta */
router.get(
  "/manage",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  getManageInstansi,
);
router.post(
  "/manage",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  createInstansi,
);
router.put(
  "/manage/:id",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  updateInstansi,
);
router.patch(
  "/manage/:id/approve",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  approveInstansi,
);
router.patch(
  "/manage/:id/jurusan/approve",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  approvePendingJurusan,
);
router.patch(
  "/manage/:id/jurusan/reject",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  rejectPendingJurusan,
);
router.delete(
  "/manage/:id",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  deleteInstansi,
);

export default router;
