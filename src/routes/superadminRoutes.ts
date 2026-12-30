// D:\Projek BPOM\backend-bpom\src\routes\superadminRoutes.ts
import { Router } from "express";
import {
  buatAkunPeserta,
  getPeserta,
  nonaktifkanPeserta,
  aktifkanPeserta,
  deleteAkunPeserta,
} from "../controllers/superadminController";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import { uploadSuratBalasan } from "../middlewares/upload.middleware";
import {
  getMentor,
  updateMentor,
  setMentorPkpaAccess,
  nonaktifkanMentor,
  aktifkanMentor,
} from "../controllers/mentorController";
import {
  buatAdmin,
  getAdmin,
  nonaktifkanAdmin,
  aktifkanAdmin,
  buatAdminPengujian,
  getAdminPengujian,
  nonaktifkanAdminPengujian,
  aktifkanAdminPengujian,
  buatAdminUnit,
  getAdminUnit,
  updateAdminUnit,
  nonaktifkanAdminUnit,
  aktifkanAdminUnit,
  setSuperAccess,
  buatSuperadmin,
  getSuperadmin,
  nonaktifkanSuperadmin,
  aktifkanSuperadmin,
  updateUserInternalRoles,
} from "../controllers/adminController";
import { updatePosisiPeserta } from "../controllers/superadminController";
import {
  getAllLogbook,
  getLogbookMonitoringOverview,
  superadminApproveLogbook,
  enableMissedDay,
} from "../controllers/superadminLogbookController";
import {
  deletePesertaDisetujui,
  getPesertaDisetujui,
  updatePesertaDisetujui,
} from "../controllers/superadminPesertaController";
import {
  getAllLaporanAkhir,
  getLaporanAkhirById,
  downloadLaporanAkhirPdf,
  viewLaporanAkhirPdf,
} from "../controllers/superadminLaporanAkhirController";

// ✅ IMPORT CONTROLLER BARU
import { downloadAllLaporanAkhirPDF } from "../controllers/superadminLaporanAkhirPDFController";
import { downloadAllLaporanAkhirExcel } from "../controllers/superadminLaporanAkhirExcelController";

import { updateStatusMagang } from "../controllers/superadminController";
import { updateStatus } from "../controllers/pendaftaran.controller";

// ✅ IMPORT FEEDBACK CONTROLLERS
import {
  getAllFeedback,
  getFeedbackStatistics,
  getFeedbackByUser,
  getFeedbackDetail,
  getPesertaFeedbackSummary,
  updateFeedbackLandingVisibility,
} from "../controllers/superadminFeedbackController";
import { downloadAllFeedbackPDF } from "../controllers/superadminFeedbackPDFController";
import { coreGatewayGuard } from "../middlewares/coreGateway.guard";
import { coreController } from "../controllers/core.controller";

const router = Router();

/* ================= ROUTES UNTUK SUPERADMIN & ADMIN DENGAN SUPER ACCESS ================= */

// ✅ Routes yang bisa diakses admin dengan super access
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

// ✅ Tetap hanya superadmin yang bisa nonaktifkan/aktifkan
router.patch(
  "/peserta/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  nonaktifkanPeserta,
);

router.patch(
  "/peserta/:id/aktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  aktifkanPeserta,
);

router.delete(
  "/peserta/:id",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  deleteAkunPeserta,
);

router.get(
  "/mentor",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getMentor,
);

// ✅ IMPORT CONTROLLER MENTOR
import { buatMentor } from "../controllers/mentorController";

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
  "/mentor/:id/pkpa-access",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  setMentorPkpaAccess,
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

// ✅ Routes hanya untuk superadmin
router.post(
  "/buat-admin",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  buatAdmin,
);

router.get("/admin", authMiddleware, roleMiddleware(["superadmin"]), getAdmin);

router.patch(
  "/admin/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  nonaktifkanAdmin,
);

router.patch(
  "/admin/:id/aktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  aktifkanAdmin,
);

router.post(
  "/buat-admin-unit",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  buatAdminUnit,
);

router.get(
  "/admin-unit",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  getAdminUnit,
);

router.put(
  "/admin-unit/:id",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  updateAdminUnit,
);

router.patch(
  "/admin-unit/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  nonaktifkanAdminUnit,
);

router.patch(
  "/admin-unit/:id/aktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  aktifkanAdminUnit,
);

router.post(
  "/buat-admin-pengujian",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  buatAdminPengujian,
);

router.get(
  "/admin-pengujian",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  getAdminPengujian,
);

router.patch(
  "/admin-pengujian/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  nonaktifkanAdminPengujian,
);

router.patch(
  "/admin-pengujian/:id/aktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  aktifkanAdminPengujian,
);

router.post(
  "/buat-superadmin",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  buatSuperadmin,
);

router.get(
  "/superadmin",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  getSuperadmin,
);

router.patch(
  "/superadmin/:id/nonaktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  nonaktifkanSuperadmin,
);

router.patch(
  "/superadmin/:id/aktif",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  aktifkanSuperadmin,
);

router.patch(
  "/users/:id/roles",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  updateUserInternalRoles,
);

/* ================= UPDATE SUPER ACCESS ================= */
router.patch(
  "/admin/:id/super-access",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  setSuperAccess,
);

/* ================= UPDATE POSISI PESERTA ================= */
router.put(
  "/pendaftaran/:id/posisi",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  updatePosisiPeserta,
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

router.post(
  "/logbook/enable-missed-day",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  enableMissedDay,
);

/* ================= PESERTA ================= */
router.get(
  "/peserta/disetujui",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getPesertaDisetujui,
);

router.put(
  "/pendaftaran/:pendaftaranId/peserta/:pesertaId",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  updatePesertaDisetujui,
);

router.delete(
  "/pendaftaran/:pendaftaranId/peserta/:pesertaId",
  authMiddleware,
  roleMiddleware(["superadmin"]),
  deletePesertaDisetujui,
);

/* ================= LAPORAN AKHIR ================= */
router.get(
  "/laporan-akhir",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAllLaporanAkhir,
);

router.get(
  "/laporan-akhir/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getLaporanAkhirById,
);

router.get(
  "/laporan-akhir/download/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  downloadLaporanAkhirPdf,
);

router.get(
  "/laporan-akhir/view/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  viewLaporanAkhirPdf,
);

// ✅ ROUTE DOWNLOAD ALL PDF
router.post(
  "/laporan-akhir/download-all-pdf",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  downloadAllLaporanAkhirPDF,
);

// ✅ ROUTE DOWNLOAD ALL EXCEL
router.post(
  "/laporan-akhir/download-all-excel",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  downloadAllLaporanAkhirExcel,
);

/* ================= FEEDBACK ================= */
router.get(
  "/feedback",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getAllFeedback,
);

router.get(
  "/feedback/statistics",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getFeedbackStatistics,
);

router.get(
  "/feedback/peserta-summary",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getPesertaFeedbackSummary,
);

router.get(
  "/feedback/user/:userId",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getFeedbackByUser,
);

router.get(
  "/feedback/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  getFeedbackDetail,
);

router.post(
  "/feedback/download-pdf",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  downloadAllFeedbackPDF,
);

router.patch(
  "/feedback/:id/landing-visibility",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  updateFeedbackLandingVisibility,
);

/* ================= UPDATE STATUS MAGANG ================= */
router.put(
  "/pendaftaran/:id/status-magang",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  updateStatusMagang,
);

/* ================= UPDATE STATUS PENDAFTARAN ================= */
router.put(
  "/pendaftaran/:id",
  authMiddleware,
  roleMiddleware(["admin", "superadmin"]),
  uploadSuratBalasan.single("suratBalasan"),
  updateStatus,
);

router.post("/core-gateway", authMiddleware, coreGatewayGuard, coreController);

export default router;
