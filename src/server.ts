import "dotenv/config";

import express from "express";
import cors from "cors";
import multer from "multer";
import path from "path";

import router from "./routes";
import overviewRoutes from "./routes/overview.routes";
import { connectDB } from "./config/database";
import { maintenanceMiddleware } from "./middlewares/maintenance.middleware";
import { startWhatsapp } from "./utils/whatsappClient";
import { autoNonaktifPeserta } from "./jobs/autoNonaktifPeserta";
import { reminderAbsenPulangJob } from "./jobs/reminderAbsenPulang";
import { autoApproveLogbookJob } from "./jobs/autoApproveLogbook";
import { ensureDefaultHolidaysSeeded } from "./services/holidayService";
import { ensureDefaultInstansiSeeded } from "./services/instansiService";

const app = express();
const PORT = process.env.PORT || 5000;

/* =======================
    MIDDLEWARE
======================= */
app.use(cors());
app.use(express.json({ limit: "5mb" }));

/* =======================
    STATIC FILE
======================= */
app.use("/api/uploads", express.static(path.join(process.cwd(), "uploads")));

/* =======================
    maintenance mode middleware - global
======================= */
app.use(maintenanceMiddleware);

/* =======================
    API ROUTES
======================= */
app.use("/api", router);
app.use("/api/oversistem", overviewRoutes);

/* =======================
    GLOBAL ERROR HANDLER (JSON)
======================= */
app.use((err: any, _req: any, res: any, next: any) => {
  if (!err) return next();
  if (res.headersSent) return next(err);

  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        message: "Ukuran file melebihi batas maksimal yang diizinkan server.",
      });
    }
    if (
      err.code === "LIMIT_FILE_COUNT" ||
      err.code === "LIMIT_UNEXPECTED_FILE"
    ) {
      return res.status(400).json({
        message: "Jumlah atau jenis file unggahan melebihi batas yang diizinkan.",
      });
    }
    return res.status(400).json({
      message: err.message || "Gagal memproses file unggahan.",
    });
  }

  const status =
    typeof err.status === "number" && err.status >= 400
      ? err.status
      : typeof err.statusCode === "number" && err.statusCode >= 400
        ? err.statusCode
        : err.message
          ? 400
          : 500;

  console.error("[EXPRESS ERROR]", err);
  return res.status(status).json({
    message: err.message || "Terjadi kesalahan pada server",
  });
});

/* =======================
    HEALTH CHECK
======================= */
app.get("/api/health", (req, res) => {
  res.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    service: "oversistem-api",
    version: "1.0.0",
  });
});

/* =======================
    START SERVER
======================= */
app.listen(PORT, async () => {
  try {
    await connectDB();

    /* START WHATSAPP */
    await startWhatsapp();

    /* SEED DEFAULT HOLIDAYS (JIKA KOSONG) */
    await ensureDefaultHolidaysSeeded();

    /* SEED DEFAULT INSTANSI & JURUSAN (JIKA KOSONG) */
    await ensureDefaultInstansiSeeded();

    /* START CRON JOB */
    autoNonaktifPeserta();
    reminderAbsenPulangJob();
    autoApproveLogbookJob();

    console.log("===========================================");
    console.log("🚀 BPOM Internship API Server");
    console.log("Status     : RUNNING");
    console.log("Database   : MongoDB Connected");
    console.log("WhatsApp   : INITIALIZING");
    console.log(
      `Mode       : ${
        process.env.NODE_ENV === "production" ? "PRODUCTION" : "DEVELOPMENT"
      }`,
    );
    console.log(`Port       : ${PORT}`);
    console.log(`Started At : ${new Date().toLocaleTimeString()}`);
    console.log("========================================");
  } catch (error) {
    console.error("❌ Server gagal start:", error);
  }
});
