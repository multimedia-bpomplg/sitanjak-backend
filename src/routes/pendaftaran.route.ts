import { Router } from "express";
import {
  uploadSuratPengantar,
  uploadSuratBalasan,
} from "../middlewares/upload.middleware";
import {
  createPendaftaran,
  getAllPendaftaran,
  cekPendaftaran,
  updateStatus,
  resendAcceptedWhatsapp,
  resendBulkAcceptedWhatsapp,
  setMentorPeserta,
  deletePendaftaran,
  updatePendaftaranData,
  recreatePesertaAccounts,
} from "../controllers/pendaftaran.controller";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import { updateStatusMagang } from "../controllers/superadminController";

const router = Router();

/* CREATE - Publik (untuk form pendaftaran) */
router.post(
  "/",
  uploadSuratPengantar.single("suratPengantar"),
  createPendaftaran,
);

/* READ - Hanya admin/superadmin */
router.get("/cek", cekPendaftaran);
router.get(
  "/",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAllPendaftaran,
);

router.post(
  "/resend-whatsapp-bulk",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  resendBulkAcceptedWhatsapp,
);

router.post(
  "/:id/resend-whatsapp",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  resendAcceptedWhatsapp,
);

/* UPDATE STATUS - Hanya admin/superadmin */
router.put(
  "/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  uploadSuratBalasan.single("suratBalasan"),
  updateStatus,
);

/* SET MENTOR PER PESERTA - Hanya admin/superadmin */
router.put(
  "/:id/mentor-peserta",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  setMentorPeserta,
);

router.put(
  "/pendaftaran/:id/status-magang",
  authMiddleware,
  roleMiddleware(["superadmin"]), // HANYA SUPERADMIN
  updateStatusMagang,
);

router.delete(
  "/delete",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  deletePendaftaran,
);

router.put(
  "/:id/edit",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  updatePendaftaranData,
);

router.post(
  "/:id/recreate-accounts",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  recreatePesertaAccounts,
);

export default router;
