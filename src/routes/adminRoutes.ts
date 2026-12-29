// routes/adminRoutes.ts
import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";

// Import controllers
import {
  buatAkunPeserta,
  getPeserta,
  updatePosisiPeserta,
  nonaktifkanPeserta,
  aktifkanPeserta,
} from "../controllers/superadminController";
import { getAdminDashboardSummary } from "../controllers/adminController";

import {
  getMentor,
  buatMentor,
  updateMentor,
  nonaktifkanMentor,
  aktifkanMentor,
} from "../controllers/mentorController";

import {
  getAllPendaftaran,
  updateStatus,
  resendAcceptedWhatsapp,
  resendBulkAcceptedWhatsapp,
  setMentorPeserta,
} from "../controllers/pendaftaran.controller";

import {
  getAllLogbook,
  getLogbookMonitoringOverview,
  superadminApproveLogbook,
} from "../controllers/superadminLogbookController";

import { getPesertaDisetujui } from "../controllers/superadminPesertaController";

import { getAllLaporanAkhir } from "../controllers/superadminLaporanAkhirController";

// import { getAllLaporanBulanan } from "../controllers/superadminLaporanBulananController";

import { uploadSuratBalasan } from "../middlewares/upload.middleware";

const router = Router();

/* ================= DASHBOARD ================= */
router.get(
  "/dashboard-summary",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAdminDashboardSummary,
);

/* ================= PENDAFTARAN ================= */
router.get(
  "/pendaftaran",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAllPendaftaran,
);

router.post(
  "/pendaftaran/resend-whatsapp-bulk",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  resendBulkAcceptedWhatsapp,
);

router.post(
  "/pendaftaran/:id/resend-whatsapp",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  resendAcceptedWhatsapp,
);

router.put(
  "/pendaftaran/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  uploadSuratBalasan.single("suratBalasan"),
  updateStatus,
);

router.put(
  "/pendaftaran/:id/mentor-peserta",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  setMentorPeserta,
);

router.put(
  "/pendaftaran/:id/posisi",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  updatePosisiPeserta,
);

/* ================= MENTOR ================= */
router.get(
  "/mentor",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getMentor,
);

router.post(
  "/buat-mentor",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  buatMentor,
);

router.put(
  "/mentor/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  updateMentor,
);

router.patch(
  "/mentor/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  nonaktifkanMentor,
);

router.patch(
  "/mentor/:id/aktif",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  aktifkanMentor,
);

/* ================= AKUN PESERTA ================= */
router.post(
  "/buat-peserta",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  buatAkunPeserta,
);

router.get(
  "/peserta",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getPeserta,
);

router.patch(
  "/peserta/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  nonaktifkanPeserta,
);

router.patch(
  "/peserta/:id/aktif",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  aktifkanPeserta,
);

/* ================= LOGBOOK ================= */
router.get(
  "/logbook",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAllLogbook,
);

router.get(
  "/logbook/monitoring",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getLogbookMonitoringOverview,
);

router.put(
  "/logbook/:id/approve",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  superadminApproveLogbook,
);

/* ================= PESERTA DISETUJUI ================= */
router.get(
  "/peserta/disetujui",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getPesertaDisetujui,
);

/* ================= LAPORAN ================= */
router.get(
  "/laporan-akhir",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAllLaporanAkhir,
);

// router.get(
//   "/laporan-bulanan",
//   authMiddleware,
//   roleMiddleware(["admin", "superadmin"]),
//   getAllLaporanBulanan,
// );

export default router;
