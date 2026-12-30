import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import Pendaftaran from "../models/pendaftaran";
import User from "../models/User";
import Role from "../models/Role";
import { Multer } from "multer";
import { sendEmail } from "../utils/sendEmail";
import { generateStrongPassword } from "../utils/generatePassword";
import {
  getPanduanPesertaAttachments,
  pesertaEmailTemplate,
  resolvePanduanPesertaPath,
} from "../utils/emailTemplate";
import {
  diterimaMagangEmail,
  ditolakMagangEmail,
} from "../utils/statusMagangEmail";
import Whatsapp from "../models/Whatsapp";
import Formasi from "../models/Formasi";
import {
  getEffectiveKuotaForMonth,
  overlapsMonth,
  toIsoDateOnly,
} from "./formasiController";
import { sendWhatsappWithPdf } from "../utils/sendWhatsapp";
import {
  getStatus as getWhatsappStatus,
  sendWhatsappGroup,
} from "../utils/whatsappClient";
import { buildDiterimaWhatsappMessage } from "../utils/whatsappTemplates";
import { createNotification } from "../services/notificationService";
import { isPkpaJurusan, resolveKategoriMagang } from "../utils/pesertaKategori";
import {
  captureManualInstansiSubmissions,
  getJenisInstansiLookup,
  normalizeNameKey,
} from "../services/instansiService";
import {
  canMentorGuidePeserta,
  isMatchingMentorFormasi,
} from "../utils/formasiMentor";
import {
  collectDuplicatePesertaUserIds,
  findLinkedPesertaUser,
  normalizeEmail,
  syncPesertaUserAndEmailReferences,
  validatePesertaEmailChange,
} from "../utils/pesertaSync";

/* ================= TYPE UNTUK MULTER ================= */
interface MulterRequest extends Request {
  file?: Express.Multer.File;
}

const getOverlappingMonths = (mulai?: string, selesai?: string): string[] => {
  const startIso = toIsoDateOnly(mulai);
  const endIso = toIsoDateOnly(selesai) || startIso;
  if (!startIso || !endIso || endIso < startIso) return [];

  const [sy, sm] = startIso.split("-").map(Number);
  const [ey, em] = endIso.split("-").map(Number);
  const months: string[] = [];
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
};

async function validateAndNormalizePesertaQuota(
  pesertaList: Array<{
    posisi?: string;
    subPosisi?: string;
    tanggalMulaiMagang?: string;
    tanggalSelesaiMagang?: string;
  }>,
  options: { requireSubBagian: boolean; excludePendaftaranId?: string },
): Promise<{
  errorMessage: string | null;
  normalizedSubPosisi: string[];
}> {
  const [formasiDocs, approvedDocs] = await Promise.all([
    Formasi.find().lean<any[]>(),
    Pendaftaran.find({ status: "Disetujui" }).lean<any[]>(),
  ]);

  const norm = (v?: string | null) => String(v || "").trim().toLowerCase();
  const normalizedSubPosisi: string[] = [];

  // Map kebutuhan per (formasiId, subTitleOrEmpty, monthKey)
  const neededSubMonth = new Map<string, number>();
  const neededParentMonth = new Map<string, number>();
  const formasiById = new Map<string, any>();

  for (let i = 0; i < pesertaList.length; i++) {
    const p = pesertaList[i];
    const posisiNorm = norm(p.posisi);
    const formasi = formasiDocs.find(
      (f) => norm(f.title) === posisiNorm || norm(f.kode) === posisiNorm,
    );

    if (!formasi) {
      normalizedSubPosisi.push("");
      continue;
    }

    const formasiId = String(formasi._id);
    formasiById.set(formasiId, formasi);
    const subList: any[] = Array.isArray(formasi.subBagian)
      ? formasi.subBagian
      : [];

    let resolvedSubTitle = "";
    if (subList.length > 0) {
      const rawSub = norm(p.subPosisi);
      if (!rawSub) {
        if (options.requireSubBagian) {
          return {
            errorMessage: `Bagian / laboratorium untuk "${formasi.title}" wajib dipilih (Peserta ke-${i + 1})`,
            normalizedSubPosisi: [],
          };
        }
      } else {
        const matchedSub = subList.find(
          (s) => norm(s.title) === rawSub || norm(s.kode) === rawSub,
        );
        if (!matchedSub) {
          return {
            errorMessage: `Bagian "${p.subPosisi}" tidak valid untuk formasi "${formasi.title}" (Peserta ke-${i + 1})`,
            normalizedSubPosisi: [],
          };
        }
        resolvedSubTitle = matchedSub.title;
      }
    }

    normalizedSubPosisi.push(resolvedSubTitle);

    const monthKeys = getOverlappingMonths(
      p.tanggalMulaiMagang,
      p.tanggalSelesaiMagang,
    );
    for (const mk of monthKeys) {
      const parentKey = `${formasiId}::${mk}`;
      neededParentMonth.set(
        parentKey,
        (neededParentMonth.get(parentKey) || 0) + 1,
      );
      if (resolvedSubTitle) {
        const subKey = `${formasiId}::${norm(resolvedSubTitle)}::${mk}`;
        neededSubMonth.set(subKey, (neededSubMonth.get(subKey) || 0) + 1);
      }
    }
  }

  // Hitung kuota terisi dari pendaftaran disetujui yang sudah ada
  const existingSubCount = (
    formasiTitle: string,
    subTitle: string,
    monthKey: string,
  ): number => {
    let count = 0;
    for (const doc of approvedDocs) {
      if (
        options.excludePendaftaranId &&
        String(doc._id) === options.excludePendaftaranId
      ) {
        continue;
      }
      for (const ps of doc.peserta || []) {
        if (ps.statusMagang === "Tidak Magang") continue;
        if (norm(ps.posisi) !== norm(formasiTitle)) continue;
        if (norm(ps.subPosisi) !== norm(subTitle)) continue;
        if (
          overlapsMonth(ps.tanggalMulaiMagang, ps.tanggalSelesaiMagang, monthKey)
        ) {
          count += 1;
        }
      }
    }
    return count;
  };

  const existingParentCount = (
    formasiTitle: string,
    monthKey: string,
  ): number => {
    let count = 0;
    for (const doc of approvedDocs) {
      if (
        options.excludePendaftaranId &&
        String(doc._id) === options.excludePendaftaranId
      ) {
        continue;
      }
      for (const ps of doc.peserta || []) {
        if (ps.statusMagang === "Tidak Magang") continue;
        if (norm(ps.posisi) !== norm(formasiTitle)) continue;
        if (
          overlapsMonth(ps.tanggalMulaiMagang, ps.tanggalSelesaiMagang, monthKey)
        ) {
          count += 1;
        }
      }
    }
    return count;
  };

  // Cek per sub-bagian terlebih dahulu
  for (const [key, needed] of neededSubMonth.entries()) {
    const [formasiId, subNorm, monthKey] = key.split("::");
    const formasi = formasiById.get(formasiId);
    if (!formasi) continue;
    const sub = (formasi.subBagian || []).find(
      (s: any) => norm(s.title) === subNorm,
    );
    if (!sub) continue;

    const kuotaBulan = getEffectiveKuotaForMonth(
      sub.kuota ?? 3,
      sub.kuotaBulanan,
      monthKey,
    );
    const terisi = existingSubCount(formasi.title, sub.title, monthKey);
    const sisa = Math.max(0, kuotaBulan - terisi);

    if (sisa < needed) {
      return {
        errorMessage: `Kuota bagian "${sub.title}" (${formasi.title}) pada bulan ${monthKey} tidak mencukupi (tersisa ${sisa} dari ${kuotaBulan}, dibutuhkan ${needed}).`,
        normalizedSubPosisi: [],
      };
    }
  }

  // Cek total kuota formasi induk (termasuk peserta lama yang belum memiliki subPosisi)
  for (const [key, needed] of neededParentMonth.entries()) {
    const [formasiId, monthKey] = key.split("::");
    const formasi = formasiById.get(formasiId);
    if (!formasi) continue;

    const subList: any[] = Array.isArray(formasi.subBagian)
      ? formasi.subBagian
      : [];
    const kuotaBulan =
      subList.length > 0
        ? subList.reduce(
            (sum, s) =>
              sum +
              getEffectiveKuotaForMonth(
                s.kuota ?? 3,
                s.kuotaBulanan,
                monthKey,
              ),
            0,
          )
        : getEffectiveKuotaForMonth(
            formasi.kuota ?? 0,
            formasi.kuotaBulanan,
            monthKey,
          );

    const terisi = existingParentCount(formasi.title, monthKey);
    const sisa = Math.max(0, kuotaBulan - terisi);

    if (sisa < needed) {
      return {
        errorMessage: `Kuota formasi "${formasi.title}" pada bulan ${monthKey} tidak mencukupi (tersisa ${sisa} dari ${kuotaBulan}, dibutuhkan ${needed}).`,
        normalizedSubPosisi: [],
      };
    }
  }

  return { errorMessage: null, normalizedSubPosisi };
}

/* =========================
    CREATE PENDAFTARAN
  ========================= */
export const createPendaftaran = async (req: Request, res: Response) => {
  try {
    let { kategori, jumlahPeserta, peserta } = req.body;

    /* ===== VALIDASI DASAR ===== */
    if (!kategori || !jumlahPeserta || !peserta) {
      return res.status(400).json({ message: "Data tidak lengkap" });
    }

    if (!req.file) {
      return res.status(400).json({
        message: "Surat pengantar wajib diupload",
      });
    }

    /* ===== SAFE PARSE PESERTA ===== */
    let pesertaRaw: any[];
    try {
      pesertaRaw = typeof peserta === "string" ? JSON.parse(peserta) : peserta;
    } catch {
      return res.status(400).json({
        message: "Format data peserta tidak valid",
      });
    }

    if (!Array.isArray(pesertaRaw) || pesertaRaw.length === 0) {
      return res.status(400).json({
        message: "Peserta wajib diisi",
      });
    }

    /* ===== NORMALISASI + VALIDASI PESERTA ===== */
    const quotaCheck = await validateAndNormalizePesertaQuota(pesertaRaw, {
      requireSubBagian: true,
    });
    if (quotaCheck.errorMessage) {
      return res.status(400).json({
        message: quotaCheck.errorMessage,
      });
    }

    const jenisMap = await getJenisInstansiLookup();

    const pesertaFix = pesertaRaw.map((p, i) => {
      const jenisKey = normalizeNameKey(p.asalJenis);
      const jenisCfg = jenisKey ? jenisMap.get(jenisKey) : undefined;
      const mustRequireJurusan = jenisCfg
        ? jenisCfg.requireJurusan
        : p.asalJenis !== "Instansi";

      if (
        !p.nama ||
        !p.posisi ||
        !p.asalJenis ||
        !p.asalNama ||
        (mustRequireJurusan && !p.jurusan) ||
        !p.tanggalMulaiMagang ||
        !p.tanggalSelesaiMagang ||
        !p.tempatLahir ||
        !p.tanggalLahir ||
        !p.jenisKelamin ||
        !p.provinsi ||
        !p.kota ||
        !p.kecamatan ||
        !p.kelurahan ||
        !p.alamatLengkap ||
        !p.email ||
        !p.wa
      ) {
        throw new Error(`Data peserta ke-${i + 1} tidak lengkap`);
      }

      if (p.tanggalSelesaiMagang < p.tanggalMulaiMagang) {
        throw new Error(
          `Tanggal selesai harus setelah tanggal mulai (Peserta ${i + 1})`,
        );
      }

      return {
        nama: p.nama,
        posisi: p.posisi,
        subPosisi: quotaCheck.normalizedSubPosisi[i] || "",

        jurusan: p.jurusan, // ✅ PINDAHKAN KE SINI
        kategoriMagang: resolveKategoriMagang(p.jurusan, p.kategoriMagang),

        asal: {
          jenis: p.asalJenis,
          nama: p.asalNama,
        },

        tanggalMulaiMagang: p.tanggalMulaiMagang,
        tanggalSelesaiMagang: p.tanggalSelesaiMagang,

        tempatLahir: p.tempatLahir,
        tanggalLahir: p.tanggalLahir,
        jenisKelamin: p.jenisKelamin,

        provinsi: p.provinsi,
        kota: p.kota,
        kecamatan: p.kecamatan,
        kelurahan: p.kelurahan,
        alamatLengkap: p.alamatLengkap,

        email: p.email,
        wa: p.wa,

        mentor: undefined,
      };
    });

    /* ===== FIX JUMLAH PESERTA ===== */
    const jumlahFix = Number(jumlahPeserta);
    if (isNaN(jumlahFix) || jumlahFix < 1 || jumlahFix > 5) {
      return res.status(400).json({
        message: "Jumlah peserta harus antara 1 sampai 5",
      });
    }

    if (jumlahFix !== pesertaFix.length) {
      return res.status(400).json({
        message: "Jumlah peserta tidak sesuai dengan data peserta",
      });
    }

    /* ===== SIMPAN KE DATABASE ===== */
    const data = await Pendaftaran.create({
      kategori,
      jumlahPeserta: jumlahFix,
      peserta: pesertaFix,
      suratPengantar: `surat-pengantar/${req.file.filename}`,
    });

    /* ===== CATAT USULAN INSTANSI / JURUSAN BARU DARI PESERTA ===== */
    captureManualInstansiSubmissions(pesertaFix).catch((err) => {
      console.error("[CAPTURE INSTANSI PESERTA WARN]", err);
    });

    /* ================= NOTIFIKASI IN-APP SYSTEM ================= */
    createNotification({
      recipientRoles: ["admin", "superadmin"],
      title: "Pendaftaran Magang Baru",
      message: `${pesertaFix[0]?.nama || "Pendaftar"} (${pesertaFix[0]?.posisi || "Magang"}) telah mengirim berkas pendaftaran.`,
      type: "info",
      linkUrl: "/dashboard/admin/ViewPendaftaran",
    });

    /* ================= KIRIM NOTIFIKASI WHATSAPP ================= */

    setImmediate(async () => {
      try {
        const whatsapp = await Whatsapp.findOne({ isActive: true });

        if (!whatsapp) {
          console.log("❌ Tidak ada nomor WhatsApp aktif");
          return;
        }

        const pesertaPertama = pesertaFix[0];

        const appUrl = (
          process.env.NEXT_PUBLIC_APP_URL || "https://sitanjak.bpomplg.com"
        ).replace(/\/+$/, "");

        const pesan = `
📢 *PENDAFTARAN MAGANG BARU*

👤 Nama : ${pesertaPertama.nama}
📧 Email : ${pesertaPertama.email}
📱 WA : ${pesertaPertama.wa}

💼 Posisi : ${pesertaPertama.posisi}${pesertaPertama.subPosisi ? ` (${pesertaPertama.subPosisi})` : ""}
👥 Jumlah Peserta : ${jumlahFix}
📂 Kategori : ${kategori}

🕒 ${new Date().toLocaleString("id-ID")}

Dashboard:
${appUrl}/
`;

        // ================================
        // KIRIM KE GROUP YANG DIPILIH
        // ================================
        if (whatsapp?.groupId) {
          await sendWhatsappGroup(whatsapp.groupId, pesan);

          console.log(
            "✅ Notifikasi terkirim ke grup:",
            whatsapp.groupName || whatsapp.groupId,
          );
        } else {
          console.log("⚠️ Belum ada grup WhatsApp yang dipilih di dashboard");
        }
      } catch (error) {
        console.error("❌ Error kirim WhatsApp:", error);
      }
    });

    /* ===== RESPONSE KE USER ===== */
    return res.status(201).json({
      message: "Pendaftaran berhasil",
      data,
    });
  } catch (err: any) {
    console.error("❌ CREATE PENDAFTARAN ERROR:", err);

    return res.status(500).json({
      message: err.message || "Gagal menyimpan pendaftaran",
    });
  }
};

/* =========================
    HELPER TANGGAL WIB
  ========================= */
const toWibIsoDate = (value?: string | Date | null): string | null => {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
};

const computeStatusMagangByDate = (
  mulai?: string,
  selesai?: string,
  todayIso?: string,
): "Belum Waktu Magang" | "Sedang Magang" | "Selesai Magang" | "Menunggu" => {
  const startIso = toWibIsoDate(mulai);
  const endIso = toWibIsoDate(selesai);
  if (!startIso || !endIso) return "Menunggu";

  const nowIso =
    todayIso ||
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });

  if (nowIso < startIso) return "Belum Waktu Magang";
  if (nowIso > endIso) return "Selesai Magang";
  return "Sedang Magang";
};

/* =========================
    GET ALL PENDAFTARAN
  ========================= */
export const getAllPendaftaran = async (_req: Request, res: Response) => {
  try {
    const data = await Pendaftaran.find()
      .populate("peserta.mentor", "name email posisiMentor isMentorPkpa")
      .sort({ createdAt: -1 });

    const todayIso = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Jakarta",
    });

    const changedDocs: typeof data = [];

    data.forEach((d) => {
      if (d.status !== "Disetujui") return;

      let docChanged = false;
      d.peserta.forEach((p) => {
        if (p.statusMagang === "Tidak Magang") return;

        const newStatus = computeStatusMagangByDate(
          p.tanggalMulaiMagang,
          p.tanggalSelesaiMagang,
          todayIso,
        );

        if (newStatus !== "Menunggu" && newStatus !== p.statusMagang) {
          p.statusMagang = newStatus;
          docChanged = true;
        }
      });

      if (docChanged) {
        changedDocs.push(d);
      }
    });

    if (changedDocs.length > 0) {
      await Promise.all(changedDocs.map((d) => d.save()));
    }

    return res.json(data);
  } catch (err: any) {
    return res.status(500).json({
      message: "Gagal mengambil data pendaftaran",
      error: err.message,
    });
  }
};

/* =========================
    CEK PENDAFTARAN BY EMAIL
  ========================= */
export const cekPendaftaran = async (req: Request, res: Response) => {
  try {
    const emailParam = req.query.email;
    const email = typeof emailParam === "string" ? emailParam.trim() : "";

    if (!email) {
      return res.status(400).json({
        message: "Email wajib diisi",
      });
    }

    const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const emailRegex = new RegExp(`^${escaped}$`, "i");

    const data = await Pendaftaran.findOne({
      "peserta.email": emailRegex,
    })
      .sort({ createdAt: -1 })
      .populate("peserta.mentor", "name email posisiMentor nip");

    if (!data) {
      return res.status(404).json({
        message: "Data tidak ditemukan",
      });
    }

    const plain = data.toObject();
    plain.peserta = (plain.peserta || []).map((p: any) => ({
      ...p,
      kategoriMagang: resolveKategoriMagang(p.jurusan, p.kategoriMagang),
    }));

    return res.json(plain);
  } catch (err: any) {
    console.error("[CEK PENDAFTARAN ERROR]", err);
    return res.status(500).json({
      message: "Gagal mengecek pendaftaran",
      error: err.message,
    });
  }
};

/* =========================
    UPDATE STATUS + SURAT BALASAN
  ========================= */
export const updateStatus = async (req: MulterRequest, res: Response) => {
  try {
    const { status, jawabanAdmin } = req.body;

    if (!status) {
      return res.status(400).json({
        message: "Status wajib diisi",
      });
    }

    // Cari data
    const pendaftaran = await Pendaftaran.findById(req.params.id);

    if (!pendaftaran) {
      return res.status(404).json({
        message: "Data pendaftaran tidak ditemukan",
      });
    }

    if (
      pendaftaran.status === "Disetujui" ||
      pendaftaran.status === "Ditolak"
    ) {
      return res.status(400).json({
        message: `Pendaftaran sudah berstatus ${pendaftaran.status} dan tidak dapat diubah lagi`,
      });
    }

    /* ================= UPDATE DATA ================= */

    pendaftaran.status = status;
    pendaftaran.jawabanAdmin = jawabanAdmin;

    if (req.file) {
      pendaftaran.suratBalasan = `surat-balasan/${req.file.filename}`;
    }

    /* ================= UPDATE STATUS MAGANG ================= */

    const todayIso = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Jakarta",
    });

    if (status === "Disetujui") {
      const approvalQuotaCheck = await validateAndNormalizePesertaQuota(
        pendaftaran.peserta.map((p: any) => ({
          posisi: p.posisi,
          subPosisi: p.subPosisi,
          tanggalMulaiMagang: p.tanggalMulaiMagang,
          tanggalSelesaiMagang: p.tanggalSelesaiMagang,
        })),
        {
          requireSubBagian: false,
          excludePendaftaranId: String(pendaftaran._id),
        },
      );
      if (approvalQuotaCheck.errorMessage) {
        return res.status(400).json({
          message: approvalQuotaCheck.errorMessage,
        });
      }

      pendaftaran.peserta.forEach((p) => {
        const computed = computeStatusMagangByDate(
          p.tanggalMulaiMagang,
          p.tanggalSelesaiMagang,
          todayIso,
        );
        if (computed !== "Menunggu") {
          p.statusMagang = computed;
        }
      });
    }

    const waGatewayConnected =
      status === "Disetujui" ? getWhatsappStatus() === "connected" : false;

    if (status === "Disetujui") {
      pendaftaran.peserta.forEach((p: any) => {
        if (p.statusMagang === "Tidak Magang") return;
        p.waNotifStatus = waGatewayConnected ? "pending" : "failed";
        p.waNotifError = waGatewayConnected
          ? ""
          : "WhatsApp Gateway belum terkoneksi saat persetujuan diproses";
        p.waNotifSentAt = null;
      });
      pendaftaran.markModified("peserta");
    }

    if (status === "Ditolak") {
      pendaftaran.peserta.forEach((p) => {
        p.statusMagang = "Tidak Magang";
      });
    }

    /* ================= SIMPAN ================= */

    await pendaftaran.save();

    /* ================= AUTO BUAT AKUN + KIRIM EMAIL ================= */

    let accountsCreated = 0;
    const rolePeserta =
      status === "Disetujui" ? await Role.findOne({ name: "peserta" }) : null;

    await Promise.all(
      pendaftaran.peserta.map(async (peserta) => {
        const normalizedEmail = (peserta.email || "").trim().toLowerCase();

        if (status === "Disetujui") {
          // 1. Kirim email pemberitahuan diterima magang
          try {
            const emailData = diterimaMagangEmail({
              name: peserta.nama,
              email: peserta.email,
              posisi: peserta.posisi,
              tanggalMulai: peserta.tanggalMulaiMagang,
              tanggalSelesai: peserta.tanggalSelesaiMagang,
            });

            await sendEmail({
              to: peserta.email,
              subject: emailData.subject,
              html: emailData.html,
            });
          } catch (mailError) {
            console.error(
              `❌ Gagal kirim email persetujuan ke ${peserta.email}`,
              mailError,
            );
          }

          // 2. Auto-buat akun peserta jika email belum terdaftar
          if (normalizedEmail && rolePeserta) {
            try {
              const escaped = normalizedEmail.replace(
                /[.*+?^${}()|[\]\\]/g,
                "\\$&",
              );
              const existingUser = await User.findOne({
                email: { $regex: new RegExp(`^${escaped}$`, "i") },
              });

              if (!existingUser) {
                const plainPassword = generateStrongPassword(10);
                const hashedPassword = await bcrypt.hash(plainPassword, 10);

                await User.create({
                  name: peserta.nama,
                  email: normalizedEmail,
                  password: hashedPassword,
                  roles: [rolePeserta._id],
                  status: "Aktif",
                  jurusan: peserta.jurusan || "",
                  kategoriMagang: resolveKategoriMagang(
                    peserta.jurusan,
                    (peserta as any).kategoriMagang,
                  ),
                });

                accountsCreated += 1;

                try {
                  await sendEmail({
                    to: normalizedEmail,
                    subject: "Akun Magang Anda Telah Dibuat",
                    html: pesertaEmailTemplate({
                      name: peserta.nama,
                      email: normalizedEmail,
                      password: plainPassword,
                    }),
                    attachments: getPanduanPesertaAttachments(),
                  });
                } catch (credMailError) {
                  console.error(
                    `❌ Akun dibuat, tetapi gagal kirim email kredensial ke ${normalizedEmail}`,
                    credMailError,
                  );
                }
              }
            } catch (accountError) {
              console.error(
                `❌ Gagal auto-buat akun untuk ${normalizedEmail}`,
                accountError,
              );
            }
          }
        }

        if (status === "Ditolak") {
          try {
            const emailData = ditolakMagangEmail({
              name: peserta.nama,
              email: peserta.email,
              alasan: jawabanAdmin,
            });

            await sendEmail({
              to: peserta.email,
              subject: emailData.subject,
              html: emailData.html,
            });
          } catch (mailError) {
            console.error(
              `❌ Gagal kirim email penolakan ke ${peserta.email}`,
              mailError,
            );
          }
        }
      }),
    );

    /* ================= NOTIFIKASI WHATSAPP PESERTA DITERIMA ================= */

    if (status === "Disetujui" && waGatewayConnected) {
      const targetId = String(pendaftaran._id);
      setImmediate(() => {
        void dispatchAcceptedWhatsappNotifications(targetId).catch((err) => {
          console.error("❌ [WA DISPATCH DISETUJUI] Error:", err);
        });
      });
    }

    /* ================= RESPONSE ================= */

    return res.json({
      message:
        status === "Disetujui" && accountsCreated > 0
          ? `Status berhasil diperbarui, email terkirim, dan ${accountsCreated} akun peserta otomatis dibuat`
          : "Status berhasil diperbarui & email terkirim",
      accountsCreated,
      waGatewayConnected: status === "Disetujui" ? waGatewayConnected : undefined,
      data: pendaftaran,
    });
  } catch (err: any) {
    console.error("❌ UPDATE STATUS ERROR:", err);

    return res.status(500).json({
      message: "Gagal memperbarui status",
      error: err.message,
    });
  }
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sequentially dispatches acceptance WhatsApp notifications + guide PDF
 * to approved participants in a registration and persists per-participant status.
 */
async function dispatchAcceptedWhatsappNotifications(
  pendaftaranId: string,
  options: { onlyUnsent?: boolean } = {},
): Promise<{
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  data: any | null;
}> {
  const doc = await Pendaftaran.findById(pendaftaranId);
  if (!doc || doc.status !== "Disetujui") {
    return { sentCount: 0, failedCount: 0, skippedCount: 0, data: doc };
  }

  const pdfPath = resolvePanduanPesertaPath();
  let sentCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let hasAttempted = false;

  for (let i = 0; i < doc.peserta.length; i++) {
    const peserta = doc.peserta[i] as any;
    if (peserta.statusMagang === "Tidak Magang") {
      skippedCount += 1;
      continue;
    }
    if (options.onlyUnsent && peserta.waNotifStatus === "sent") {
      skippedCount += 1;
      continue;
    }

    if (hasAttempted) {
      await sleep(1500);
    }
    hasAttempted = true;

    const message = buildDiterimaWhatsappMessage({
      nama: peserta.nama || "Peserta Magang",
      email: peserta.email || "-",
      posisi: peserta.posisi || "-",
      subPosisi: peserta.subPosisi || "",
      tanggalMulaiMagang: peserta.tanggalMulaiMagang,
      tanggalSelesaiMagang: peserta.tanggalSelesaiMagang,
    });

    const result = await sendWhatsappWithPdf(
      peserta.wa || "",
      message,
      pdfPath,
    );

    if (result.sent) {
      peserta.waNotifStatus = "sent";
      peserta.waNotifError = "";
      peserta.waNotifSentAt = new Date();
      sentCount += 1;
    } else {
      peserta.waNotifStatus = "failed";
      peserta.waNotifError =
        result.reason || "Gagal mengirim notifikasi WhatsApp";
      peserta.waNotifSentAt = null;
      failedCount += 1;
    }
  }

  doc.markModified("peserta");
  await doc.save();
  await doc.populate("peserta.mentor", "name email posisiMentor isMentorPkpa");

  return { sentCount, failedCount, skippedCount, data: doc };
}

/* =========================
   KIRIM ULANG WA PER PENDAFTARAN
========================= */
export const resendAcceptedWhatsapp = async (req: Request, res: Response) => {
  try {
    if (getWhatsappStatus() !== "connected") {
      return res.status(400).json({
        message:
          "WhatsApp Gateway belum tersambung. Silakan hubungkan WhatsApp terlebih dahulu.",
      });
    }

    const doc = await Pendaftaran.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({
        message: "Data pendaftaran tidak ditemukan",
      });
    }

    if (doc.status !== "Disetujui") {
      return res.status(400).json({
        message:
          "Notifikasi penerimaan WhatsApp hanya dapat dikirim untuk pendaftaran berstatus Disetujui",
      });
    }

    const result = await dispatchAcceptedWhatsappNotifications(
      String(doc._id),
      { onlyUnsent: true },
    );

    if (result.sentCount === 0 && result.failedCount === 0) {
      return res.json({
        message:
          "Semua peserta pada pendaftaran ini sudah menerima notifikasi WhatsApp.",
        sentCount: 0,
        failedCount: 0,
        data: result.data,
      });
    }

    const msg =
      result.failedCount === 0
        ? `Notifikasi WhatsApp berhasil dikirim ke ${result.sentCount} peserta.`
        : `Terkirim ke ${result.sentCount} peserta, gagal ke ${result.failedCount} peserta.`;

    return res.json({
      message: msg,
      sentCount: result.sentCount,
      failedCount: result.failedCount,
      data: result.data,
    });
  } catch (err: any) {
    console.error("❌ RESEND WA ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengirim ulang notifikasi WhatsApp",
      error: err.message,
    });
  }
};

/* =========================
   KIRIM ULANG SEMUA WA TERTUNDA
========================= */
export const resendBulkAcceptedWhatsapp = async (
  _req: Request,
  res: Response,
) => {
  try {
    if (getWhatsappStatus() !== "connected") {
      return res.status(400).json({
        message:
          "WhatsApp Gateway belum tersambung. Silakan hubungkan WhatsApp terlebih dahulu.",
      });
    }

    const pendingDocs = await Pendaftaran.find({
      status: "Disetujui",
      "peserta.waNotifStatus": { $in: ["failed", "pending"] },
    }).select("_id");

    if (pendingDocs.length === 0) {
      return res.json({
        message: "Tidak ada notifikasi WhatsApp yang perlu dikirim ulang.",
        sentCount: 0,
        failedCount: 0,
        processedCount: 0,
      });
    }

    let sentCount = 0;
    let failedCount = 0;

    for (let i = 0; i < pendingDocs.length; i++) {
      if (i > 0) {
        await sleep(1500);
      }
      const resItem = await dispatchAcceptedWhatsappNotifications(
        String(pendingDocs[i]._id),
        { onlyUnsent: true },
      );
      sentCount += resItem.sentCount;
      failedCount += resItem.failedCount;
    }

    return res.json({
      message:
        failedCount === 0
          ? `Berhasil mengirim ulang WhatsApp ke ${sentCount} peserta.`
          : `Terkirim ke ${sentCount} peserta, ${failedCount} peserta masih gagal.`,
      sentCount,
      failedCount,
      processedCount: pendingDocs.length,
    });
  } catch (err: any) {
    console.error("❌ RESEND BULK WA ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengirim ulang notifikasi WhatsApp tertunda",
      error: err.message,
    });
  }
};

/* =========================
   SET MENTOR PENDAFTARAN
========================= */
export const setMentorPendaftaran = async (req: Request, res: Response) => {
  try {
    const { mentorId } = req.body;

    if (!mentorId) {
      return res.status(400).json({
        message: "mentorId wajib dikirim",
      });
    }

    // validasi mentor
    const mentor = await User.findById(mentorId);
    if (!mentor) {
      return res.status(404).json({
        message: "Mentor tidak ditemukan",
      });
    }

    const updated = await Pendaftaran.findByIdAndUpdate(
      req.params.id,
      { mentor: mentorId },
      { new: true },
    ).populate("mentor", "name email posisiMentor isMentorPkpa");

    if (!updated) {
      return res.status(404).json({
        message: "Pendaftaran tidak ditemukan",
      });
    }

    return res.json({
      message: "Mentor berhasil ditambahkan",
      data: updated,
    });
  } catch (error: any) {
    console.error("[SET MENTOR ERROR]", error);
    return res.status(500).json({
      message: "Gagal menambahkan mentor",
    });
  }
};

/* =========================
    SET MENTOR 1 PER PESERTA
  ========================= */
export const setMentorPeserta = async (req: Request, res: Response) => {
  try {
    const { email, mentorId } = req.body;

    if (!email || !mentorId) {
      return res.status(400).json({ message: "Email & mentorId wajib" });
    }

    const mentor = await User.findById(mentorId);
    if (!mentor) {
      return res.status(404).json({ message: "Mentor tidak ditemukan" });
    }

    const pendaftaran = await Pendaftaran.findById(req.params.id);

    if (!pendaftaran) {
      return res.status(404).json({ message: "Pendaftaran tidak ditemukan" });
    }

    if (!pendaftaran.peserta || pendaftaran.peserta.length === 0) {
      return res.status(400).json({
        message: "Data peserta tidak tersedia",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const peserta = pendaftaran.peserta.find(
      (p: any) => p.email?.toLowerCase() === normalizedEmail,
    );

    if (!peserta) {
      return res.status(404).json({
        message: "Peserta tidak ditemukan",
      });
    }

    if (!canMentorGuidePeserta(peserta, mentor)) {
      const isPkpa =
        resolveKategoriMagang(peserta.jurusan, (peserta as any).kategoriMagang) ===
        "PKPA";
      return res.status(400).json({
        message: isPkpa
          ? "Peserta PKPA hanya dapat dibimbing oleh mentor yang memiliki akses Mentor PKPA"
          : `Mentor yang dipilih harus sesuai dengan formasi peserta (${peserta.posisi})`,
      });
    }

    peserta.mentor = mentorId;

    await pendaftaran.save();

    const populated = await Pendaftaran.findById(req.params.id).populate(
      "peserta.mentor",
      "name email posisiMentor isMentorPkpa",
    );

    return res.json({
      message: "Mentor peserta berhasil disimpan",
      data: populated,
    });
  } catch (err) {
    return res.status(500).json({ message: "Gagal set mentor peserta" });
  }
};

/* =========================
   DELETE PENDAFTARAN
========================= */
export const deletePendaftaran = async (req: Request, res: Response) => {
  try {
    const { ids } = req.body;

    if (!ids || ids.length === 0) {
      return res.status(400).json({
        message: "Tidak ada data yang dipilih",
      });
    }

    await Pendaftaran.deleteMany({
      _id: { $in: ids },
    });

    return res.json({
      message: "Pendaftaran berhasil dihapus",
    });
  } catch (err: any) {
    return res.status(500).json({
      message: "Gagal menghapus pendaftaran",
      error: err.message,
    });
  }
};

export const updatePendaftaranData = async (req: Request, res: Response) => {
  try {
    const { peserta } = req.body;

    if (!Array.isArray(peserta) || peserta.length === 0) {
      return res.status(400).json({
        message: "Data peserta tidak valid atau kosong",
      });
    }

    const data = await Pendaftaran.findById(req.params.id);

    if (!data) {
      return res.status(404).json({ message: "Pendaftaran tidak ditemukan" });
    }

    if (peserta.length !== data.peserta.length) {
      return res.status(400).json({
        message: "Jumlah peserta tidak sesuai dengan data pendaftaran",
      });
    }

    const todayIso = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Jakarta",
    });

    const isIsoDate = (val?: string) => /^\d{4}-\d{2}-\d{2}$/.test(String(val || "").trim());

    const duplicateUserIds = collectDuplicatePesertaUserIds(data.peserta as any[]);
    const claimedUserIds = new Set<string>();

    // Validasi seluruh peserta terlebih dahulu sebelum menyimpan & sinkronisasi
    const syncQueue: Array<{
      oldEmail: string;
      newEmail: string;
      linkedUserId?: unknown;
      siblingEmails: string[];
      excludeUserIds: string[];
      duplicateUserIds: Set<string>;
      resolvedUserId?: string;
      nama: string;
      wa: string;
      nim: string;
      nisn: string;
      jurusan: string;
      kategoriMagang: "PKPA" | "Reguler";
      asalJenis: string;
    }> = [];

    for (let idx = 0; idx < peserta.length; idx++) {
      const p = peserta[idx];
      const existing = data.peserta[idx] as any;
      const label = p?.nama || existing?.nama || `Peserta ke-${idx + 1}`;

      const oldMulai = String(existing?.tanggalMulaiMagang || "").trim();
      const oldSelesai = String(existing?.tanggalSelesaiMagang || "").trim();
      const newMulai = String(p?.tanggalMulaiMagang ?? oldMulai).trim();
      const newSelesai = String(p?.tanggalSelesaiMagang ?? oldSelesai).trim();

      if (!isIsoDate(newMulai)) {
        return res.status(400).json({
          message: `Format tanggal mulai magang ${label} tidak valid (wajib YYYY-MM-DD).`,
        });
      }

      if (oldSelesai && newSelesai !== oldSelesai) {
        return res.status(400).json({
          message: `Tanggal selesai magang (${label}) tidak dapat diubah. Perubahan periode hanya untuk tanggal awal mulai magang.`,
        });
      }

      if (oldMulai && newMulai !== oldMulai) {
        const isAlreadyFinished =
          (oldSelesai && todayIso > oldSelesai) ||
          existing?.statusMagang === "Selesai Magang" ||
          existing?.statusMagang === "Selesai";
        if (isAlreadyFinished) {
          return res.status(400).json({
            message: `Tanggal mulai magang ${label} tidak dapat diubah karena masa magang sudah selesai.`,
          });
        }
        if (newMulai < oldMulai) {
          return res.status(400).json({
            message: `Tanggal mulai magang ${label} hanya dapat digeser maju dari tanggal awal (${oldMulai}), tidak bisa dimundurkan.`,
          });
        }
        if (oldSelesai && newMulai > oldSelesai) {
          return res.status(400).json({
            message: `Tanggal mulai magang ${label} (${newMulai}) tidak boleh melewati tanggal selesai (${oldSelesai}).`,
          });
        }
      }

      const oldEmail = normalizeEmail(existing?.email);
      const newEmail = normalizeEmail(p?.email ?? existing?.email);
      const siblingOldAndNewEmails = data.peserta
        .filter((_: any, j: number) => j !== idx)
        .flatMap((s: any, j: number) => [
          String(s?.email || ""),
          String(peserta[j]?.email || ""),
        ]);

      const excludeSnapshot = Array.from(claimedUserIds);
      const linkedUser = await findLinkedPesertaUser(existing?.user, oldEmail, {
        siblingEmails: siblingOldAndNewEmails,
        excludeUserIds: excludeSnapshot,
        duplicateUserIds,
      });
      if (linkedUser) {
        claimedUserIds.add(String(linkedUser._id));
      }

      const siblingEmails = peserta
        .filter((_: any, j: number) => j !== idx)
        .map((s: any) => String(s?.email || ""));

      const emailCheck = await validatePesertaEmailChange({
        newEmail,
        oldEmail,
        linkedUserId: linkedUser ? String(linkedUser._id) : undefined,
        siblingEmails,
      });
      if (!emailCheck.ok) {
        return res.status(400).json({ message: emailCheck.message });
      }

      const jurusanVal = String(p?.jurusan ?? existing?.jurusan ?? "").trim();
      const asalJenisVal = String(
        p?.asal?.jenis ?? existing?.asal?.jenis ?? "Universitas",
      ).trim();
      const explicitKategori =
        p?.kategoriMagang === "PKPA" || p?.kategoriMagang === "Reguler"
          ? (p.kategoriMagang as "PKPA" | "Reguler")
          : undefined;
      const resolvedKategoriMagang: "PKPA" | "Reguler" =
        explicitKategori ?? (isPkpaJurusan(jurusanVal) ? "PKPA" : "Reguler");

      syncQueue.push({
        oldEmail,
        newEmail,
        linkedUserId: linkedUser ? String(linkedUser._id) : undefined,
        siblingEmails: siblingOldAndNewEmails,
        excludeUserIds: excludeSnapshot,
        duplicateUserIds,
        resolvedUserId: linkedUser ? String(linkedUser._id) : undefined,
        nama: String(p?.nama ?? existing?.nama ?? "").trim(),
        wa: String(p?.wa ?? existing?.wa ?? "").trim(),
        nim: String(p?.nim ?? existing?.nim ?? "").trim(),
        nisn: String(p?.nisn ?? existing?.nisn ?? "").trim(),
        jurusan: jurusanVal,
        kategoriMagang: resolvedKategoriMagang,
        asalJenis: asalJenisVal,
      });
    }

    const syncedIds = await Promise.all(
      syncQueue.map((item) => syncPesertaUserAndEmailReferences(item)),
    );

    const normalizedPeserta = peserta.map((p: any, idx: number) => {
      const existing = data.peserta[idx] as any;
      const baseObj =
        typeof existing?.toObject === "function"
          ? existing.toObject()
          : { ...existing };

      const rawMentor = p?.mentor;
      const mentorId =
        rawMentor && typeof rawMentor === "object"
          ? rawMentor._id
          : rawMentor || existing?.mentor;

      const fixedMulai = String(
        p?.tanggalMulaiMagang ?? existing?.tanggalMulaiMagang ?? "",
      ).trim();
      const fixedSelesai = String(existing?.tanggalSelesaiMagang || "").trim();

      let statusMagang = p?.statusMagang || existing?.statusMagang || "Menunggu";
      if (data.status === "Disetujui" && existing?.statusMagang !== "Tidak Magang") {
        const computed = computeStatusMagangByDate(
          fixedMulai || undefined,
          fixedSelesai || undefined,
          todayIso,
        );
        if (computed !== "Menunggu") statusMagang = computed;
      }

      const syncMeta = syncQueue[idx];
      const syncedUserId = syncedIds[idx]?.syncedUserId || syncMeta.resolvedUserId;

      return {
        ...baseObj,
        ...p,
        user: syncedUserId || undefined,
        nama: syncMeta.nama || baseObj.nama,
        email: syncMeta.newEmail || baseObj.email,
        wa: syncMeta.wa || baseObj.wa,
        jurusan: syncMeta.jurusan,
        nim: syncMeta.nim,
        nisn: syncMeta.nisn,
        tanggalMulaiMagang: fixedMulai,
        tanggalSelesaiMagang: fixedSelesai,
        kategoriMagang: syncMeta.kategoriMagang,
        mentor: mentorId || undefined,
        statusMagang,
      };
    });

    data.peserta = normalizedPeserta as any;

    data.markModified("peserta");
    await data.save();
    await data.populate("peserta.mentor", "name email posisiMentor isMentorPkpa");

    res.json({
      message: "Data pendaftaran berhasil diperbarui",
      data,
    });
  } catch (err: any) {
    res.status(500).json({
      message: "Gagal mengupdate data",
      error: err.message,
    });
  }
};

export const recreatePesertaAccounts = async (req: Request, res: Response) => {
  try {
    const rawEmails: unknown = req.body?.emails;
    const targetEmailSet = new Set(
      Array.isArray(rawEmails)
        ? rawEmails
            .map((item) => normalizeEmail(String(item || "")))
            .filter(Boolean)
        : [],
    );

    if (targetEmailSet.size === 0) {
      return res.status(400).json({
        message: "Minimal satu email peserta wajib dipilih.",
      });
    }

    const data = await Pendaftaran.findById(req.params.id);
    if (!data) {
      return res.status(404).json({ message: "Pendaftaran tidak ditemukan" });
    }

    if (data.status === "Ditolak") {
      return res.status(400).json({
        message: "Tidak dapat membuat akun ulang untuk pendaftaran yang ditolak.",
      });
    }

    const rolePeserta = await Role.findOne({ name: "peserta" });
    if (!rolePeserta) {
      return res.status(500).json({
        message: "Role peserta belum tersedia",
      });
    }

    const targets = data.peserta.filter((p: any) =>
      targetEmailSet.has(normalizeEmail(p.email)),
    );

    if (targets.length === 0) {
      return res.status(404).json({
        message: "Tidak ada peserta yang cocok dengan email yang dipilih.",
      });
    }

    const results: Array<{
      nama: string;
      email: string;
      action: "created" | "recreated" | "failed";
      emailSent: boolean;
      message?: string;
      user?: { _id: string; name: string; email: string; status: string };
    }> = [];

    const duplicateUserIds = collectDuplicatePesertaUserIds(data.peserta as any[]);
    const claimedUserIds = new Set<string>();

    for (let idx = 0; idx < data.peserta.length; idx++) {
      const peserta = data.peserta[idx] as any;
      const targetEmail = normalizeEmail(peserta.email);
      if (!targetEmail || !targetEmailSet.has(targetEmail)) {
        // Reserve non-target siblings' valid user IDs so targets cannot hijack them
        const siblingEmails = data.peserta
          .filter((_: any, j: number) => j !== idx)
          .map((s: any) => String(s.email || ""));
        const existingSiblingUser = await findLinkedPesertaUser(
          peserta.user,
          targetEmail,
          { siblingEmails, duplicateUserIds },
        );
        if (existingSiblingUser) {
          claimedUserIds.add(String(existingSiblingUser._id));
        }
        continue;
      }

      try {
        const siblingEmails = data.peserta
          .filter((_: any, j: number) => j !== idx)
          .map((s: any) => String(s.email || ""));
        const linkedUser = await findLinkedPesertaUser(
          peserta.user,
          targetEmail,
          {
            siblingEmails,
            excludeUserIds: claimedUserIds,
            duplicateUserIds,
          },
        );
        const plainPassword = generateStrongPassword(10);
        const hashedPassword = await bcrypt.hash(plainPassword, 10);
        const jenjangPendidikan =
          peserta.asal?.jenis === "SMK" ? "SMA/SMK" : "Mahasiswa";
        const kategoriMagang = isPkpaJurusan(peserta.jurusan)
          ? "PKPA"
          : "Reguler";

        let savedUser: any;
        let action: "created" | "recreated";

        if (linkedUser) {
          linkedUser.name = String(peserta.nama || linkedUser.name || "").trim();
          linkedUser.email = targetEmail;
          linkedUser.password = hashedPassword;
          linkedUser.status = "Aktif";
          linkedUser.jurusan = String(peserta.jurusan || "").trim();
          linkedUser.kategoriMagang = kategoriMagang;
          linkedUser.nim = String(peserta.nim || "").trim();
          linkedUser.nisn = String(peserta.nisn || "").trim();
          linkedUser.jenjangPendidikan = jenjangPendidikan;
          linkedUser.wa = String(peserta.wa || "").trim();
          linkedUser.passwordChangedAt = undefined;

          const hasPesertaRole = (linkedUser.roles || []).some(
            (r: any) => String(r) === String(rolePeserta._id),
          );
          if (!hasPesertaRole) {
            linkedUser.roles = [...(linkedUser.roles || []), rolePeserta._id];
          }

          savedUser = await linkedUser.save();
          action = "recreated";
        } else {
          savedUser = await User.create({
            name: String(peserta.nama || "").trim(),
            email: targetEmail,
            password: hashedPassword,
            roles: [rolePeserta._id],
            status: "Aktif",
            jurusan: String(peserta.jurusan || "").trim(),
            kategoriMagang,
            nim: String(peserta.nim || "").trim(),
            nisn: String(peserta.nisn || "").trim(),
            jenjangPendidikan,
            wa: String(peserta.wa || "").trim(),
          });
          action = "created";
        }

        peserta.user = savedUser._id;
        claimedUserIds.add(String(savedUser._id));

        const emailSent = await sendEmail({
          to: targetEmail,
          subject: "Akun Magang Anda Telah Dibuat",
          html: pesertaEmailTemplate({
            name: savedUser.name,
            email: targetEmail,
            password: plainPassword,
          }),
          attachments: getPanduanPesertaAttachments(),
        });

        results.push({
          nama: savedUser.name,
          email: targetEmail,
          action,
          emailSent,
          user: {
            _id: String(savedUser._id),
            name: savedUser.name,
            email: savedUser.email,
            status: savedUser.status,
          },
        });
      } catch (err: any) {
        console.error(`[RECREATE AKUN PESERTA] ${targetEmail}:`, err);
        results.push({
          nama: peserta.nama || targetEmail,
          email: targetEmail,
          action: "failed",
          emailSent: false,
          message: err?.message || "Gagal membuat akun ulang",
        });
      }
    }

    data.markModified("peserta");
    await data.save();
    await data.populate("peserta.mentor", "name email posisiMentor isMentorPkpa");

    const successCount = results.filter((r) => r.action !== "failed").length;
    const emailSentCount = results.filter((r) => r.emailSent).length;
    const failedCount = results.filter((r) => r.action === "failed").length;

    if (successCount === 0) {
      return res.status(500).json({
        message: "Gagal membuat akun ulang untuk seluruh peserta yang dipilih.",
        results,
      });
    }

    return res.json({
      message: `${successCount} akun peserta berhasil dibuat ulang (${emailSentCount} email kredensial terkirim${failedCount > 0 ? `, ${failedCount} gagal` : ""}).`,
      data,
      results,
      successCount,
      emailSentCount,
      failedCount,
    });
  } catch (err: any) {
    console.error("[RECREATE PESERTA ACCOUNTS]", err);
    return res.status(500).json({
      message: "Gagal membuat akun ulang peserta",
      error: err.message,
    });
  }
};
