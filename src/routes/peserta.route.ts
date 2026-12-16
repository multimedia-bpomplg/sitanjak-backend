import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { roleMiddleware } from "../middlewares/role.middleware";
import {
  getPesertaMe,
  gantiPasswordPeserta,
  lengkapiProfilPeserta,
} from "../controllers/pesertaController";

const router = Router();

router.get("/me", authMiddleware, roleMiddleware(["peserta"]), getPesertaMe);
router.put(
  "/lengkapi-profil",
  authMiddleware,
  roleMiddleware(["peserta"]),
  lengkapiProfilPeserta,
);
router.put("/ganti-password", authMiddleware, gantiPasswordPeserta);

export default router;
