import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import {
  getAdminUnitDashboardSummary,
  getUnitPesertaDisetujui,
  getUnitMentors,
  createUnitMentor,
  updateUnitMentor,
  nonaktifkanUnitMentor,
  aktifkanUnitMentor,
  updateUnitPesertaMentor,
  updateUnitPesertaSubBagian,
  getUnitLogbookMonitoring,
  downloadUnitLogbookPdf,
  getUnitLaporanAkhir,
  viewUnitLaporanAkhirPdf,
  downloadUnitLaporanAkhirPdf,
  getUnitFeedback,
  getUnitFeedbackStatistics,
  getUnitPesertaFeedbackSummary,
  getUnitSuratSelesai,
  getUnitSertifikat,
} from "../controllers/adminUnitController";

const router = Router();
const guard = [
  authMiddleware,
  roleMiddleware(["admin_unit", "admin", "superadmin"]),
];

/* ================= DASHBOARD ================= */
router.get("/dashboard-summary", ...guard, getAdminUnitDashboardSummary);

/* ================= PESERTA & MENTOR UNIT ================= */
router.get("/peserta/disetujui", ...guard, getUnitPesertaDisetujui);
router.get("/mentor", ...guard, getUnitMentors);
router.post("/buat-mentor", ...guard, createUnitMentor);
router.put("/mentor/:id", ...guard, updateUnitMentor);
router.patch("/mentor/:id/nonaktif", ...guard, nonaktifkanUnitMentor);
router.patch("/mentor/:id/aktif", ...guard, aktifkanUnitMentor);
router.put(
  "/pendaftaran/:id/mentor-peserta",
  ...guard,
  updateUnitPesertaMentor,
);
router.put(
  "/pendaftaran/:id/sub-posisi",
  ...guard,
  updateUnitPesertaSubBagian,
);

/* ================= DOKUMEN READ-ONLY STATUS ================= */
router.get("/surat-selesai/all", ...guard, getUnitSuratSelesai);
router.get("/sertifikat/all", ...guard, getUnitSertifikat);

/* ================= LOGBOOK MONITORING UNIT ================= */
router.get("/logbook/monitoring", ...guard, getUnitLogbookMonitoring);
router.get(
  "/logbook/:userId/download/pdf",
  ...guard,
  downloadUnitLogbookPdf,
);

/* ================= LAPORAN AKHIR UNIT ================= */
router.get("/laporan-akhir", ...guard, getUnitLaporanAkhir);
router.get("/laporan-akhir/view/:id", ...guard, viewUnitLaporanAkhirPdf);
router.get(
  "/laporan-akhir/download/:id",
  ...guard,
  downloadUnitLaporanAkhirPdf,
);

/* ================= FEEDBACK UNIT ================= */
router.get("/feedback", ...guard, getUnitFeedback);
router.get("/feedback/statistics", ...guard, getUnitFeedbackStatistics);
router.get(
  "/feedback/peserta-summary",
  ...guard,
  getUnitPesertaFeedbackSummary,
);

export default router;
