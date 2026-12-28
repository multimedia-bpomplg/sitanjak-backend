import { Request, Response } from "express";
import Pendaftaran from "../models/pendaftaran";
import Formasi, { IKuotaBulanan, ISubBagianFormasi } from "../models/Formasi";

// Default Formasi
const DEFAULT_FORMASI = [
  "Fungsi Tata Usaha",
  "Fungsi Penindakan",
  "Fungsi Pengujian",
  "Fungsi Pemeriksaan",
  "Fungsi Infokom",
];

export const DEFAULT_PENGUJIAN_SUB_BAGIAN: Array<{
  kode: string;
  title: string;
  kuota: number;
}> = [
  { kode: "mikrobiologi", title: "Mikrobiologi", kuota: 3 },
  { kode: "pangan-dan-air", title: "Pangan dan Air", kuota: 3 },
  {
    kode: "obat-tradisional-dan-suplemen-kesehatan",
    title: "Obat Tradisional dan Suplemen Kesehatan",
    kuota: 3,
  },
  { kode: "kosmetika", title: "Kosmetika", kuota: 3 },
  { kode: "obat", title: "Obat", kuota: 3 },
];

export const isFungsiPengujianTitle = (title?: string | null): boolean =>
  String(title || "").trim().toLowerCase() === "fungsi pengujian";

const MONTH_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

const getCurrentMonthKeyWib = (): string => {
  return new Date()
    .toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" })
    .slice(0, 7);
};

const getCurrentDateIsoWib = (): string => {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
};

const countAktifBreakdownByWibDate = (
  statusList: string[],
  mulaiList: string[],
  selesaiList: string[],
  todayIso: string,
): { sedangMagang: number; belumWaktuMagang: number } => {
  let sedangMagang = 0;
  let belumWaktuMagang = 0;

  statusList.forEach((statusRaw, idx) => {
    if (statusRaw === "Selesai Magang" || statusRaw === "Tidak Magang") return;

    const startIso = toIsoDateOnly(mulaiList[idx]);
    const endIso = toIsoDateOnly(selesaiList[idx]);

    if (endIso && todayIso > endIso) return;
    if (
      (startIso && todayIso < startIso) ||
      (!startIso && statusRaw === "Belum Waktu Magang")
    ) {
      belumWaktuMagang += 1;
    } else {
      sedangMagang += 1;
    }
  });

  return { sedangMagang, belumWaktuMagang };
};

export const toIsoDateOnly = (value?: string): string | null => {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
};

export const getMonthBounds = (
  monthKey: string,
): { start: string; end: string } => {
  const [year, month] = monthKey.split("-").map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  const mm = String(month).padStart(2, "0");
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
};

export const overlapsMonth = (
  mulai: string | undefined,
  selesai: string | undefined,
  monthKey: string,
): boolean => {
  const startIso = toIsoDateOnly(mulai);
  const endIso = toIsoDateOnly(selesai) || startIso;
  if (!startIso || !endIso) return false;
  const { start, end } = getMonthBounds(monthKey);
  return startIso <= end && endIso >= start;
};

export const getEffectiveKuotaForMonth = (
  kuotaDefault: number,
  kuotaBulanan: IKuotaBulanan[] | undefined,
  monthKey: string,
): number => {
  const override = kuotaBulanan?.find((k) => k.bulan === monthKey);
  return override ? override.kuota : kuotaDefault;
};

const normalizeBulananSorted = (
  list?: IKuotaBulanan[] | any[],
): IKuotaBulanan[] => {
  if (!Array.isArray(list)) return [];
  return [...list]
    .map((k: any) => ({ bulan: String(k.bulan), kuota: Number(k.kuota) }))
    .sort((a, b) => a.bulan.localeCompare(b.bulan));
};

const buildAggregatedParentKuotaBulanan = (
  subs: Array<{ kuotaDefault: number; kuotaBulanan: IKuotaBulanan[] }>,
): IKuotaBulanan[] => {
  const allMonths = new Set<string>();
  subs.forEach((s) => {
    s.kuotaBulanan.forEach((k) => allMonths.add(k.bulan));
  });
  return Array.from(allMonths)
    .sort()
    .map((bulan) => ({
      bulan,
      kuota: subs.reduce(
        (sum, s) =>
          sum + getEffectiveKuotaForMonth(s.kuotaDefault, s.kuotaBulanan, bulan),
        0,
      ),
    }));
};

export const getFormasi = async (req: Request, res: Response) => {
  try {
    const count = await Formasi.countDocuments();

    if (count === 0) {
      const data = DEFAULT_FORMASI.map((item) => {
        const isPengujian = isFungsiPengujianTitle(item);
        const subBagian = isPengujian
          ? DEFAULT_PENGUJIAN_SUB_BAGIAN.map((s) => ({
              kode: s.kode,
              title: s.title,
              kuota: s.kuota,
              kuotaBulanan: [],
            }))
          : [];
        return {
          title: item,
          kode: buildKodeSlug(item),
          kuota: isPengujian ? 15 : 5,
          kuotaBulanan: [],
          subBagian,
          jurusan: [],
          isActive: true,
        };
      });
      await Formasi.insertMany(data);
    }

    const formasi = await Formasi.find();

    // Auto-sinkronisasi sub-bagian default pada dokumen Fungsi Pengujian lama bila belum ada
    for (const item of formasi) {
      if (
        isFungsiPengujianTitle(item.title) &&
        (!Array.isArray(item.subBagian) || item.subBagian.length === 0)
      ) {
        const defaultSubs: ISubBagianFormasi[] =
          DEFAULT_PENGUJIAN_SUB_BAGIAN.map((s) => ({
            kode: s.kode,
            title: s.title,
            kuota: s.kuota,
            kuotaBulanan: [],
          }));
        const totalDefaultKuota = defaultSubs.reduce(
          (sum, s) => sum + s.kuota,
          0,
        );
        await Formasi.findByIdAndUpdate(item._id, {
          $set: {
            subBagian: defaultSubs,
            kuota: totalDefaultKuota,
          },
        });
        item.subBagian = defaultSubs;
        item.kuota = totalDefaultKuota;
      }
    }

    // Ambil data statistik pendaftar aktif dan selesai per posisi & subPosisi
    const statistik = await Pendaftaran.aggregate([
      {
        $match: {
          status: "Disetujui",
        },
      },
      {
        $unwind: "$peserta",
      },
      {
        $match: {
          "peserta.posisi": { $ne: "" },
          "peserta.statusMagang": { $ne: "Tidak Magang" },
        },
      },
      {
        $group: {
          _id: {
            posisi: "$peserta.posisi",
            subPosisi: { $ifNull: ["$peserta.subPosisi", ""] },
          },

          aktif: {
            $sum: {
              $cond: [
                {
                  $in: [
                    "$peserta.statusMagang",
                    ["Belum Waktu Magang", "Sedang Magang"],
                  ],
                },
                1,
                0,
              ],
            },
          },

          selesai: {
            $sum: {
              $cond: [
                { $eq: ["$peserta.statusMagang", "Selesai Magang"] },
                1,
                0,
              ],
            },
          },

          statusMagangList: {
            $push: "$peserta.statusMagang",
          },

          tanggalMulaiMagangList: {
            $push: "$peserta.tanggalMulaiMagang",
          },

          tanggalSelesaiMagangList: {
            $push: "$peserta.tanggalSelesaiMagang",
          },
        },
      },
    ]);

    const currentMonthKey = getCurrentMonthKeyWib();
    const todayIsoWib = getCurrentDateIsoWib();

    // Gabungkan data
    const result = formasi.map((item) => {
      const normalizedItemTitle = String(item.title || "")
        .trim()
        .toLowerCase();
      const matchingStats = statistik.filter(
        (s) =>
          String(s._id?.posisi || "")
            .trim()
            .toLowerCase() === normalizedItemTitle,
      );

      let jumlahPendaftar = 0;
      let jumlahSelesaiMagang = 0;
      const mulaiList: string[] = [];
      const selesaiList: string[] = [];
      const statusMagangList: string[] = [];

      matchingStats.forEach((s) => {
        jumlahPendaftar += s.aktif || 0;
        jumlahSelesaiMagang += s.selesai || 0;
        if (Array.isArray(s.tanggalMulaiMagangList)) {
          mulaiList.push(...s.tanggalMulaiMagangList);
        }
        if (Array.isArray(s.tanggalSelesaiMagangList)) {
          selesaiList.push(...s.tanggalSelesaiMagangList);
        }
        if (Array.isArray(s.statusMagangList)) {
          statusMagangList.push(...s.statusMagangList);
        }
      });

      const rawSubs: any[] = Array.isArray(item.subBagian)
        ? item.subBagian
        : [];

      const subBagian = rawSubs.map((sub) => {
        const subTitleNorm = String(sub.title || "")
          .trim()
          .toLowerCase();
        const subKodeNorm = String(sub.kode || "")
          .trim()
          .toLowerCase();

        const subMatched = matchingStats.filter((s) => {
          const sp = String(s._id?.subPosisi || "")
            .trim()
            .toLowerCase();
          return sp !== "" && (sp === subTitleNorm || sp === subKodeNorm);
        });

        let subAktif = 0;
        let subSelesai = 0;
        const subMulai: string[] = [];
        const subSelesaiList: string[] = [];
        const subStatusList: string[] = [];

        subMatched.forEach((s) => {
          subAktif += s.aktif || 0;
          subSelesai += s.selesai || 0;
          if (Array.isArray(s.tanggalMulaiMagangList)) {
            subMulai.push(...s.tanggalMulaiMagangList);
          }
          if (Array.isArray(s.tanggalSelesaiMagangList)) {
            subSelesaiList.push(...s.tanggalSelesaiMagangList);
          }
          if (Array.isArray(s.statusMagangList)) {
            subStatusList.push(...s.statusMagangList);
          }
        });

        const subKuotaDefault = sub.kuota ?? 3;
        const subKuotaBulanan = normalizeBulananSorted(sub.kuotaBulanan);
        const subKuotaBulanIni = getEffectiveKuotaForMonth(
          subKuotaDefault,
          subKuotaBulanan,
          currentMonthKey,
        );
        const subTerisiBulanIni = subMulai.reduce((acc, mulai, idx) => {
          return overlapsMonth(mulai, subSelesaiList[idx], currentMonthKey)
            ? acc + 1
            : acc;
        }, 0);

        const subBreakdown = countAktifBreakdownByWibDate(
          subStatusList,
          subMulai,
          subSelesaiList,
          todayIsoWib,
        );

        return {
          kode: sub.kode,
          title: sub.title,
          kuota: subKuotaBulanIni,
          kuotaDefault: subKuotaDefault,
          kuotaBulanan: subKuotaBulanan,
          jumlahPendaftar: subAktif,
          jumlahSedangMagang: subBreakdown.sedangMagang,
          jumlahBelumWaktuMagang: subBreakdown.belumWaktuMagang,
          jumlahSelesaiMagang: subSelesai,
          sisaKuota: Math.max(0, subKuotaBulanIni - subTerisiBulanIni),
          statusMagang: subStatusList,
          tanggalMulaiMagang: subMulai,
          tanggalSelesaiMagang: subSelesaiList,
        };
      });

      const hasSubBagian = subBagian.length > 0;
      const kuotaDefault = hasSubBagian
        ? subBagian.reduce((sum, s) => sum + s.kuotaDefault, 0)
        : (item.kuota ?? 0);

      const kuotaBulanan = hasSubBagian
        ? buildAggregatedParentKuotaBulanan(subBagian)
        : normalizeBulananSorted(item.kuotaBulanan);

      const kuotaBulanIni = hasSubBagian
        ? subBagian.reduce((sum, s) => sum + s.kuota, 0)
        : getEffectiveKuotaForMonth(kuotaDefault, kuotaBulanan, currentMonthKey);

      const terisiBulanIni = mulaiList.reduce((acc, mulai, idx) => {
        return overlapsMonth(mulai, selesaiList[idx], currentMonthKey)
          ? acc + 1
          : acc;
      }, 0);

      const sisaKuota = Math.max(0, kuotaBulanIni - terisiBulanIni);
      const itemBreakdown = countAktifBreakdownByWibDate(
        statusMagangList,
        mulaiList,
        selesaiList,
        todayIsoWib,
      );

      return {
        _id: item._id,
        title: item.title,
        divisi: item.title,
        kuota: kuotaBulanIni,
        kuotaDefault,
        kuotaBulanan,
        subBagian,
        jurusan: Array.isArray(item.jurusan) ? item.jurusan : [],
        kode: item.kode || item.title.toUpperCase().replace(/\s/g, "-"),

        jumlahPendaftar,
        jumlahSedangMagang: itemBreakdown.sedangMagang,
        jumlahBelumWaktuMagang: itemBreakdown.belumWaktuMagang,
        jumlahSelesaiMagang,
        sisaKuota,

        statusMagang: statusMagangList,
        tanggalMulaiMagang: mulaiList,
        tanggalSelesaiMagang: selesaiList,
      };
    });

    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Gagal mengambil data formasi",
    });
  }
};

const escapeRegex = (str: string): string =>
  str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const buildKodeSlug = (title: string): string => {
  const cleaned = title
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `FORMASI-${Date.now()}`;
};

export const createFormasi = async (req: Request, res: Response) => {
  try {
    const rawTitle = String(req.body?.title || "").trim();
    const rawKuota = req.body?.kuota;
    const rawJurusan = req.body?.jurusan;

    if (!rawTitle) {
      return res.status(400).json({
        message: "Nama formasi wajib diisi",
      });
    }

    const parsedKuota = rawKuota === undefined ? 5 : Number(rawKuota);
    if (!Number.isInteger(parsedKuota) || parsedKuota < 0) {
      return res.status(400).json({
        message: "Kuota standar harus berupa bilangan bulat >= 0",
      });
    }

    const existingTitle = await Formasi.findOne({
      title: new RegExp(`^${escapeRegex(rawTitle)}$`, "i"),
    }).lean();

    if (existingTitle) {
      return res.status(409).json({
        message: `Formasi "${rawTitle}" sudah terdaftar`,
      });
    }

    const parsedJurusan: string[] = Array.isArray(rawJurusan)
      ? Array.from(
          new Set(
            rawJurusan
              .map((j: unknown) => String(j || "").trim())
              .filter(Boolean),
          ),
        )
      : typeof rawJurusan === "string"
        ? Array.from(
            new Set(
              rawJurusan
                .split(",")
                .map((j) => j.trim())
                .filter(Boolean),
            ),
          )
        : [];

    const baseKode = buildKodeSlug(rawTitle);
    let candidateKode = baseKode;
    let suffix = 2;
    while (await Formasi.exists({ kode: candidateKode })) {
      candidateKode = `${baseKode}-${suffix}`;
      suffix += 1;
    }

    const created = await Formasi.create({
      title: rawTitle,
      kuota: parsedKuota,
      kuotaBulanan: [],
      jurusan: parsedJurusan,
      kode: candidateKode,
      isActive: true,
    });

    return res.status(201).json({
      message: `Formasi "${rawTitle}" berhasil ditambahkan`,
      data: created,
    });
  } catch (error) {
    console.error("[CREATE FORMASI ERROR]", error);
    return res.status(500).json({
      message: "Gagal menambahkan formasi baru",
    });
  }
};

export const updateKuotaFormasi = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { kuota, kuotaBulanan, subBagianKode } = req.body;

    if (subBagianKode) {
      const existing: any = await Formasi.findById(id);
      if (!existing) {
        return res.status(404).json({ message: "Formasi tidak ditemukan" });
      }
      const subIdx = (existing.subBagian || []).findIndex(
        (s: any) =>
          String(s.kode || "").toLowerCase() ===
          String(subBagianKode).trim().toLowerCase(),
      );
      if (subIdx === -1) {
        return res
          .status(404)
          .json({ message: "Sub-bagian formasi tidak ditemukan" });
      }

      if (kuota !== undefined) {
        const parsedKuota = Number(kuota);
        if (!Number.isInteger(parsedKuota) || parsedKuota < 0) {
          return res.status(400).json({
            message: "Kuota standar harus berupa bilangan bulat >= 0",
          });
        }
        existing.subBagian[subIdx].kuota = parsedKuota;
      }

      if (kuotaBulanan !== undefined) {
        if (!Array.isArray(kuotaBulanan)) {
          return res.status(400).json({
            message: "kuotaBulanan harus berupa array",
          });
        }
        const normalizedMap = new Map<string, number>();
        for (const entry of kuotaBulanan) {
          const bulan = String(entry?.bulan || "").trim();
          const nilai = Number(entry?.kuota);
          if (!MONTH_KEY_REGEX.test(bulan)) {
            return res.status(400).json({
              message: `Format bulan "${bulan}" tidak valid (gunakan YYYY-MM)`,
            });
          }
          if (!Number.isInteger(nilai) || nilai < 0) {
            return res.status(400).json({
              message: `Kuota untuk bulan ${bulan} harus berupa bilangan bulat >= 0`,
            });
          }
          normalizedMap.set(bulan, nilai);
        }
        existing.subBagian[subIdx].kuotaBulanan = Array.from(
          normalizedMap.entries(),
        )
          .map(([bulan, nilai]) => ({ bulan, kuota: nilai }))
          .sort((a, b) => a.bulan.localeCompare(b.bulan));
      }

      existing.kuota = (existing.subBagian || []).reduce(
        (sum: number, s: any) => sum + Number(s.kuota ?? 0),
        0,
      );
      await existing.save();

      return res.json({
        message: "Kuota sub-bagian formasi berhasil diperbarui",
        data: existing,
      });
    }

    const updateFields: Record<string, any> = {};

    if (kuota !== undefined) {
      const parsedKuota = Number(kuota);
      if (!Number.isInteger(parsedKuota) || parsedKuota < 0) {
        return res.status(400).json({
          message: "Kuota standar harus berupa bilangan bulat >= 0",
        });
      }
      updateFields.kuota = parsedKuota;
    }

    if (kuotaBulanan !== undefined) {
      if (!Array.isArray(kuotaBulanan)) {
        return res.status(400).json({
          message: "kuotaBulanan harus berupa array",
        });
      }

      const normalizedMap = new Map<string, number>();
      for (const entry of kuotaBulanan) {
        const bulan = String(entry?.bulan || "").trim();
        const nilai = Number(entry?.kuota);
        if (!MONTH_KEY_REGEX.test(bulan)) {
          return res.status(400).json({
            message: `Format bulan "${bulan}" tidak valid (gunakan YYYY-MM)`,
          });
        }
        if (!Number.isInteger(nilai) || nilai < 0) {
          return res.status(400).json({
            message: `Kuota untuk bulan ${bulan} harus berupa bilangan bulat >= 0`,
          });
        }
        normalizedMap.set(bulan, nilai);
      }

      updateFields.kuotaBulanan = Array.from(normalizedMap.entries())
        .map(([bulan, nilai]) => ({ bulan, kuota: nilai }))
        .sort((a, b) => a.bulan.localeCompare(b.bulan));
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        message: "Tidak ada data kuota yang diperbarui",
      });
    }

    // Gunakan findByIdAndUpdate pada field kuota saja agar aman untuk dokumen lama tanpa field kode
    const updated = await Formasi.findByIdAndUpdate(
      id,
      { $set: updateFields },
      { new: true },
    );

    if (!updated) {
      return res.status(404).json({
        message: "Formasi tidak ditemukan",
      });
    }

    res.json({
      message: "Kuota formasi berhasil diperbarui",
      data: updated,
    });
  } catch (error) {
    console.error("[UPDATE KUOTA FORMASI ERROR]", error);
    res.status(500).json({
      message: "Gagal memperbarui kuota formasi",
    });
  }
};

export const upsertKuotaBulanan = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { bulan, kuota, subBagianKode } = req.body;

    const bulanStr = String(bulan || "").trim();
    const parsedKuota = Number(kuota);

    if (!MONTH_KEY_REGEX.test(bulanStr)) {
      return res.status(400).json({
        message: "Format bulan tidak valid (gunakan YYYY-MM, contoh: 2026-11)",
      });
    }

    if (!Number.isInteger(parsedKuota) || parsedKuota < 0) {
      return res.status(400).json({
        message: "Kuota bulanan harus berupa bilangan bulat >= 0",
      });
    }

    if (subBagianKode) {
      const existing: any = await Formasi.findById(id);
      if (!existing) {
        return res.status(404).json({
          message: "Formasi tidak ditemukan",
        });
      }
      const subIdx = (existing.subBagian || []).findIndex(
        (s: any) =>
          String(s.kode || "").toLowerCase() ===
          String(subBagianKode).trim().toLowerCase(),
      );
      if (subIdx === -1) {
        return res.status(404).json({
          message: "Sub-bagian formasi tidak ditemukan",
        });
      }

      const currentOverrides: IKuotaBulanan[] = Array.isArray(
        existing.subBagian[subIdx].kuotaBulanan,
      )
        ? existing.subBagian[subIdx].kuotaBulanan
        : [];
      const filtered = currentOverrides.filter((k) => k.bulan !== bulanStr);
      filtered.push({ bulan: bulanStr, kuota: parsedKuota });
      filtered.sort((a, b) => a.bulan.localeCompare(b.bulan));
      existing.subBagian[subIdx].kuotaBulanan = filtered;
      await existing.save();

      return res.json({
        message: `Kuota khusus bulan ${bulanStr} berhasil disimpan`,
        data: existing,
      });
    }

    const existing = await Formasi.findById(id).lean<any>();
    if (!existing) {
      return res.status(404).json({
        message: "Formasi tidak ditemukan",
      });
    }

    const currentOverrides: IKuotaBulanan[] = Array.isArray(
      existing.kuotaBulanan,
    )
      ? existing.kuotaBulanan
      : [];

    const filtered = currentOverrides.filter((k) => k.bulan !== bulanStr);
    filtered.push({ bulan: bulanStr, kuota: parsedKuota });
    filtered.sort((a, b) => a.bulan.localeCompare(b.bulan));

    const updated = await Formasi.findByIdAndUpdate(
      id,
      { $set: { kuotaBulanan: filtered } },
      { new: true },
    );

    res.json({
      message: `Kuota khusus bulan ${bulanStr} berhasil disimpan`,
      data: updated,
    });
  } catch (error) {
    console.error("[UPSERT KUOTA BULANAN ERROR]", error);
    res.status(500).json({
      message: "Gagal menyimpan kuota bulanan",
    });
  }
};

export const deleteKuotaBulanan = async (req: Request, res: Response) => {
  try {
    const { id, bulan } = req.params;
    const bulanStr = String(bulan || "").trim();
    const subBagianKode = String(
      req.query?.subBagianKode || req.body?.subBagianKode || "",
    ).trim();

    if (!MONTH_KEY_REGEX.test(bulanStr)) {
      return res.status(400).json({
        message: "Format bulan tidak valid",
      });
    }

    if (subBagianKode) {
      const existing: any = await Formasi.findById(id);
      if (!existing) {
        return res.status(404).json({ message: "Formasi tidak ditemukan" });
      }
      const subIdx = (existing.subBagian || []).findIndex(
        (s: any) =>
          String(s.kode || "").toLowerCase() === subBagianKode.toLowerCase(),
      );
      if (subIdx === -1) {
        return res
          .status(404)
          .json({ message: "Sub-bagian formasi tidak ditemukan" });
      }
      existing.subBagian[subIdx].kuotaBulanan = (
        existing.subBagian[subIdx].kuotaBulanan || []
      ).filter((k: any) => k.bulan !== bulanStr);
      await existing.save();

      return res.json({
        message: `Penyesuaian kuota bulan ${bulanStr} berhasil dihapus (kembali ke kuota standar)`,
        data: existing,
      });
    }

    const updated = await Formasi.findByIdAndUpdate(
      id,
      { $pull: { kuotaBulanan: { bulan: bulanStr } } },
      { new: true },
    );

    if (!updated) {
      return res.status(404).json({
        message: "Formasi tidak ditemukan",
      });
    }

    res.json({
      message: `Penyesuaian kuota bulan ${bulanStr} berhasil dihapus (kembali ke kuota standar)`,
      data: updated,
    });
  } catch (error) {
    console.error("[DELETE KUOTA BULANAN ERROR]", error);
    res.status(500).json({
      message: "Gagal menghapus kuota bulanan",
    });
  }
};

// Controller lainnya tetap sama...
export const getPrediksiFormasi = async (req: Request, res: Response) => {
  try {
    const data = await Pendaftaran.find({
      status: "Disetujui",
      "peserta.statusMagang": {
        $in: ["Sedang Magang", "Belum Waktu Magang"],
      },
    });

    const map: any = {};

    data.forEach((d) => {
      d.peserta.forEach((p) => {
        if (
          ["Sedang Magang", "Belum Waktu Magang"].includes(p.statusMagang || "")
        ) {
          const posisi = p.posisi;
          const selesai = new Date(p.tanggalSelesaiMagang);

          if (!map[posisi]) {
            map[posisi] = [];
          }

          map[posisi].push(selesai);
        }
      });
    });

    const result: any = {};

    Object.keys(map).forEach((posisi) => {
      const dates = map[posisi].sort(
        (a: Date, b: Date) => a.getTime() - b.getTime(),
      );

      const first = dates[0];

      const count = dates.filter(
        (d: Date) => d.getTime() === first.getTime(),
      ).length;

      const availableDate = new Date(first);
      availableDate.setDate(availableDate.getDate() + 1);

      result[posisi] = {
        slotAkanKosong: count,
        tersediaMulai: availableDate,
      };
    });

    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Gagal ambil prediksi" });
  }
};

export const getSelesaiMagang = async (req: Request, res: Response) => {
  try {
    const data = await Pendaftaran.aggregate([
      {
        $match: {
          status: "Disetujui",
        },
      },
      {
        $unwind: "$peserta",
      },
      {
        $match: {
          "peserta.statusMagang": "Selesai Magang",
        },
      },
      {
        $group: {
          _id: null,
          totalSelesaiMagang: { $sum: 1 },
        },
      },
    ]);

    const total = data.length > 0 ? data[0].totalSelesaiMagang : 0;

    res.json({
      totalSelesaiMagang: total,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Gagal mengambil data selesai magang",
    });
  }
};
