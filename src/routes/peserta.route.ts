import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import {
  getPesertaMe,
  gantiPasswordPeserta,
  lengkapiProfilPeserta,
} from "../controllers/pesertaController";
import {
  confirmPesertaNotice,
  getPesertaPendingNotices,
} from "../controllers/pesertaNoticeController";

const router = Router();

router.get("/me", authMiddleware, roleMiddleware(["peserta"]), getPesertaMe);
router.get(
  "/notices/pending",
  authMiddleware,
  roleMiddleware(["peserta"]),
  getPesertaPendingNotices,
);
router.post(
  "/notices/:id/confirm",
  authMiddleware,
  roleMiddleware(["peserta"]),
  confirmPesertaNotice,
);
router.put(
  "/lengkapi-profil",
  authMiddleware,
  roleMiddleware(["peserta"]),
  lengkapiProfilPeserta,
);
router.put("/ganti-password", authMiddleware, gantiPasswordPeserta);

export default router;
