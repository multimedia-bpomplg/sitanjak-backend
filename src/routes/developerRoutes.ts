import { Router } from "express";
import {
  cancelDeveloperIzinUnlock,
  developerLogin,
  getDeveloperIzinAuditLog,
  getDeveloperPesertaAbsensiDetail,
  getDeveloperPesertaList,
  getDeveloperSession,
  resetLegacyDevAbsensiToUnlock,
  setDeveloperAbsensiIzin,
} from "../controllers/developerAbsensiController";
import { developerGuard } from "../middlewares/developer.guard";
import {
  globalIpLimiter,
  otpVerifyLimiter,
} from "../middlewares/rateLimiter.middleware";

const router = Router();

// Gerbang login khusus Developer (rate-limited, kredensial via .env server)
router.post("/login", globalIpLimiter, otpVerifyLimiter, developerLogin);

// Semua endpoint di bawah wajib JWT Developer yang valid
router.get("/session", developerGuard, getDeveloperSession);
router.get("/peserta", developerGuard, getDeveloperPesertaList);
router.get(
  "/peserta/:email/absensi",
  developerGuard,
  getDeveloperPesertaAbsensiDetail,
);
router.post("/absensi/set-izin", developerGuard, setDeveloperAbsensiIzin);
router.post(
  "/absensi/cancel-unlock",
  developerGuard,
  cancelDeveloperIzinUnlock,
);
router.post(
  "/absensi/reset-legacy",
  developerGuard,
  resetLegacyDevAbsensiToUnlock,
);
router.get("/audit-izin", developerGuard, getDeveloperIzinAuditLog);

export default router;
