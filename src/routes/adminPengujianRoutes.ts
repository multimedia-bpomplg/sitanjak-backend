import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import {
  getAdminPengujianDashboardSummary,
  getPengujianPesertaDisetujui,
  getPengujianMentors,
  createPengujianMentor,
  updatePengujianMentor,
  nonaktifkanPengujianMentor,
  aktifkanPengujianMentor,
  updatePengujianPesertaMentor,
  updatePengujianPesertaSubBagian,
  getPengujianLogbookMonitoring,
  downloadPengujianLogbookPdf,
  getPengujianLaporanAkhir,
  viewPengujianLaporanAkhirPdf,
  downloadPengujianLaporanAkhirPdf,
  getPengujianFeedback,
  getPengujianFeedbackStatistics,
  getPengujianPesertaFeedbackSummary,
  getPengujianSuratSelesai,
  getPengujianSertifikat,
} from "../controllers/adminPengujianController";

const router = Router();
const guard = [
  authMiddleware,
  roleMiddleware(["admin_pengujian", "admin", "superadmin"]),
];

/* ================= DASHBOARD ================= */
router.get("/dashboard-summary", ...guard, getAdminPengujianDashboardSummary);

/* ================= PESERTA & MENTOR PENGUJIAN ================= */
router.get("/peserta/disetujui", ...guard, getPengujianPesertaDisetujui);
router.get("/mentor", ...guard, getPengujianMentors);
router.post("/buat-mentor", ...guard, createPengujianMentor);
router.put("/mentor/:id", ...guard, updatePengujianMentor);
router.patch("/mentor/:id/nonaktif", ...guard, nonaktifkanPengujianMentor);
router.patch("/mentor/:id/aktif", ...guard, aktifkanPengujianMentor);
router.put(
  "/pendaftaran/:id/mentor-peserta",
  ...guard,
  updatePengujianPesertaMentor,
);
router.put(
  "/pendaftaran/:id/sub-posisi",
  ...guard,
  updatePengujianPesertaSubBagian,
);

/* ================= DOKUMEN READ-ONLY STATUS ================= */
router.get("/surat-selesai/all", ...guard, getPengujianSuratSelesai);
router.get("/sertifikat/all", ...guard, getPengujianSertifikat);

/* ================= LOGBOOK MONITORING PENGUJIAN ================= */
router.get("/logbook/monitoring", ...guard, getPengujianLogbookMonitoring);
router.get(
  "/logbook/:userId/download/pdf",
  ...guard,
  downloadPengujianLogbookPdf,
);

/* ================= LAPORAN AKHIR PENGUJIAN ================= */
router.get("/laporan-akhir", ...guard, getPengujianLaporanAkhir);
router.get("/laporan-akhir/view/:id", ...guard, viewPengujianLaporanAkhirPdf);
router.get(
  "/laporan-akhir/download/:id",
  ...guard,
  downloadPengujianLaporanAkhirPdf,
);

/* ================= FEEDBACK PENGUJIAN ================= */
router.get("/feedback", ...guard, getPengujianFeedback);
router.get("/feedback/statistics", ...guard, getPengujianFeedbackStatistics);
router.get(
  "/feedback/peserta-summary",
  ...guard,
  getPengujianPesertaFeedbackSummary,
);

export default router;
