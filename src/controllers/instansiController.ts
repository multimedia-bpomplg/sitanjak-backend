import { Request, Response } from "express";
import InstansiPendidikan from "../models/InstansiPendidikan";
import JenisInstansi, { JenjangDefault } from "../models/JenisInstansi";
import {
  cleanStringList,
  ensureDefaultInstansiSeeded,
  normalizeNameKey,
} from "../services/instansiService";

async function resolveValidJenis(raw: unknown): Promise<string | null> {
  const key = normalizeNameKey(String(raw || ""));
  if (!key) return null;
  await ensureDefaultInstansiSeeded();
  const found = await JenisInstansi.findOne({ kodeKey: key })
    .select("kode")
    .lean<{ kode: string } | null>();
  return found ? found.kode : null;
}

function parseJenjangDefault(raw: unknown): JenjangDefault {
  const v = String(raw || "").trim();
  if (v === "Mahasiswa" || v === "SMA/SMK") return v;
  return "";
}

/* ================= PUBLIC LIST FOR PENDAFTARAN DROPDOWN ================= */
export const getPublicInstansi = async (_req: Request, res: Response) => {
  try {
    await ensureDefaultInstansiSeeded();

    const [jenisDocs, activeDocs] = await Promise.all([
      JenisInstansi.find({ isActive: true })
        .sort({ urutan: 1, kode: 1 })
        .select("_id kode label requireJurusan jenjangDefault urutan")
        .lean<any[]>(),
      InstansiPendidikan.find({ isActive: true })
        .sort({ nama: 1 })
        .select("_id jenis nama jurusan")
        .lean<any[]>(),
    ]);

    const itemsByJenis: Record<
      string,
      Array<{ _id: string; nama: string; jurusan: string[] }>
    > = {};

    for (const j of jenisDocs) {
      itemsByJenis[j.kode] = [];
    }

    for (const d of activeDocs) {
      const bucket = itemsByJenis[d.jenis];
      if (!bucket) continue;
      bucket.push({
        _id: String(d._id),
        nama: d.nama,
        jurusan: Array.isArray(d.jurusan) ? d.jurusan : [],
      });
    }

    return res.json({
      jenisList: jenisDocs.map((j) => ({
        _id: String(j._id),
        kode: j.kode,
        label: j.label,
        requireJurusan: Boolean(j.requireJurusan),
        jenjangDefault: (j.jenjangDefault || "") as JenjangDefault,
        urutan: j.urutan ?? 99,
      })),
      itemsByJenis,
      // Backward compatibility fields
      universitas: itemsByJenis.Universitas || [],
      smk: itemsByJenis.SMK || [],
      instansi: itemsByJenis.Instansi || [],
    });
  } catch (err) {
    console.error("[GET PUBLIC INSTANSI]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil daftar instansi pendaftaran" });
  }
};

/* ================= SUPERADMIN LIST & STATS ================= */
export const getManageInstansi = async (_req: Request, res: Response) => {
  try {
    await ensureDefaultInstansiSeeded();

    const [jenisDocs, docs] = await Promise.all([
      JenisInstansi.find().sort({ urutan: 1, kode: 1 }).lean<any[]>(),
      InstansiPendidikan.find().sort({ isActive: 1, nama: 1 }).lean<any[]>(),
    ]);

    let active = 0;
    let pendingInstansi = 0;
    let pendingJurusanCount = 0;
    const countByJenis: Record<string, number> = {};

    for (const j of jenisDocs) {
      countByJenis[j.kode] = 0;
    }

    for (const d of docs) {
      if (d.isActive) active += 1;
      else pendingInstansi += 1;
      pendingJurusanCount += Array.isArray(d.pendingJurusan)
        ? d.pendingJurusan.length
        : 0;
      countByJenis[d.jenis] = (countByJenis[d.jenis] || 0) + 1;
    }

    return res.json({
      data: docs,
      jenisList: jenisDocs,
      stats: {
        total: docs.length,
        active,
        pendingInstansi,
        pendingJurusanCount,
        pendingTotal: pendingInstansi + pendingJurusanCount,
        universitas: countByJenis.Universitas || 0,
        smk: countByJenis.SMK || 0,
        instansi: countByJenis.Instansi || 0,
        countByJenis,
      },
    });
  } catch (err) {
    console.error("[GET MANAGE INSTANSI]", err);
    return res
      .status(500)
      .json({ message: "Gagal mengambil data instansi & jurusan" });
  }
};

/* ================= SUPERADMIN JENIS INSTANSI CRUD ================= */
export const createJenisInstansi = async (req: Request, res: Response) => {
  try {
    await ensureDefaultInstansiSeeded();

    const kode = String(req.body?.kode || "")
      .trim()
      .replace(/\s+/g, " ");
    const label = String(req.body?.label || kode)
      .trim()
      .replace(/\s+/g, " ");
    const requireJurusan =
      typeof req.body?.requireJurusan === "boolean"
        ? req.body.requireJurusan
        : true;
    const jenjangDefault = parseJenjangDefault(req.body?.jenjangDefault);
    const isActive =
      typeof req.body?.isActive === "boolean" ? req.body.isActive : true;

    if (!kode) {
      return res
        .status(400)
        .json({ message: "Nama / kode jenis instansi wajib diisi." });
    }
    if (!label) {
      return res
        .status(400)
        .json({ message: "Label tampilan jenis instansi wajib diisi." });
    }

    const kodeKey = normalizeNameKey(kode);
    const existing = await JenisInstansi.findOne({ kodeKey });
    if (existing) {
      return res.status(409).json({
        message: `Jenis instansi "${existing.kode}" sudah terdaftar.`,
      });
    }

    const last = await JenisInstansi.findOne()
      .sort({ urutan: -1 })
      .select("urutan")
      .lean<{ urutan?: number } | null>();
    const nextUrutan = (last?.urutan ?? 3) + 1;

    const created = await JenisInstansi.create({
      kode,
      kodeKey,
      label,
      requireJurusan,
      jenjangDefault,
      urutan: nextUrutan,
      isActive,
      isSystem: false,
    });

    return res.status(201).json({
      message: `Jenis instansi "${created.kode}" berhasil ditambahkan.`,
      data: created,
    });
  } catch (err) {
    console.error("[CREATE JENIS INSTANSI]", err);
    return res
      .status(500)
      .json({ message: "Gagal menambahkan jenis instansi" });
  }
};

export const updateJenisInstansi = async (req: Request, res: Response) => {
  try {
    const doc = await JenisInstansi.findById(req.params.id);
    if (!doc) {
      return res
        .status(404)
        .json({ message: "Jenis instansi tidak ditemukan." });
    }

    const oldKode = doc.kode;
    const nextKode = doc.isSystem
      ? doc.kode
      : String(req.body?.kode ?? doc.kode)
          .trim()
          .replace(/\s+/g, " ");
    const nextLabel = String(req.body?.label ?? doc.label)
      .trim()
      .replace(/\s+/g, " ");

    if (!nextKode || !nextLabel) {
      return res
        .status(400)
        .json({ message: "Nama jenis dan label wajib diisi." });
    }

    const nextKodeKey = normalizeNameKey(nextKode);
    if (nextKodeKey !== doc.kodeKey) {
      const conflict = await JenisInstansi.findOne({
        _id: { $ne: doc._id },
        kodeKey: nextKodeKey,
      });
      if (conflict) {
        return res.status(409).json({
          message: `Jenis instansi "${conflict.kode}" sudah digunakan.`,
        });
      }
    }

    doc.kode = nextKode;
    doc.kodeKey = nextKodeKey;
    doc.label = nextLabel;
    if (typeof req.body?.requireJurusan === "boolean") {
      doc.requireJurusan = req.body.requireJurusan;
    }
    if (req.body?.jenjangDefault !== undefined) {
      doc.jenjangDefault = parseJenjangDefault(req.body.jenjangDefault);
    }
    if (typeof req.body?.isActive === "boolean") {
      doc.isActive = req.body.isActive;
    }

    await doc.save();

    if (oldKode !== nextKode) {
      await InstansiPendidikan.updateMany(
        { jenis: oldKode },
        { $set: { jenis: nextKode } },
      );
    }

    return res.json({
      message: `Jenis instansi "${doc.kode}" berhasil diperbarui.`,
      data: doc,
    });
  } catch (err) {
    console.error("[UPDATE JENIS INSTANSI]", err);
    return res
      .status(500)
      .json({ message: "Gagal memperbarui jenis instansi" });
  }
};

export const deleteJenisInstansi = async (req: Request, res: Response) => {
  try {
    const doc = await JenisInstansi.findById(req.params.id);
    if (!doc) {
      return res
        .status(404)
        .json({ message: "Jenis instansi tidak ditemukan." });
    }

    if (doc.isSystem) {
      return res.status(400).json({
        message: `Jenis instansi bawaan "${doc.kode}" tidak dapat dihapus.`,
      });
    }

    const usedCount = await InstansiPendidikan.countDocuments({
      jenis: doc.kode,
    });
    if (usedCount > 0) {
      return res.status(400).json({
        message: `Jenis "${doc.kode}" masih digunakan oleh ${usedCount} instansi. Pindahkan atau hapus instansi tersebut terlebih dahulu.`,
      });
    }

    await JenisInstansi.deleteOne({ _id: doc._id });

    return res.json({
      message: `Jenis instansi "${doc.kode}" berhasil dihapus.`,
    });
  } catch (err) {
    console.error("[DELETE JENIS INSTANSI]", err);
    return res.status(500).json({ message: "Gagal menghapus jenis instansi" });
  }
};

/* ================= SUPERADMIN CREATE INSTANSI ================= */
export const createInstansi = async (req: Request, res: Response) => {
  try {
    const jenis = await resolveValidJenis(req.body?.jenis);
    const nama = String(req.body?.nama || "")
      .trim()
      .replace(/\s+/g, " ");
    const jurusan = cleanStringList(req.body?.jurusan);
    const isActive =
      typeof req.body?.isActive === "boolean" ? req.body.isActive : true;

    if (!jenis) {
      return res
        .status(400)
        .json({ message: "Jenis instansi tidak valid atau belum terdaftar." });
    }
    if (!nama || nama.toUpperCase() === "LAINNYA") {
      return res.status(400).json({ message: "Nama instansi wajib diisi." });
    }

    const namaKey = normalizeNameKey(nama);
    const duplicate = await InstansiPendidikan.findOne({ jenis, namaKey });
    if (duplicate) {
      return res.status(409).json({
        message: `${jenis} "${duplicate.nama}" sudah terdaftar.`,
      });
    }

    const created = await InstansiPendidikan.create({
      jenis,
      nama,
      namaKey,
      jurusan,
      pendingJurusan: [],
      source: "superadmin",
      isActive,
    });

    return res.status(201).json({
      message: `${jenis} "${created.nama}" berhasil ditambahkan.`,
      data: created,
    });
  } catch (err) {
    console.error("[CREATE INSTANSI]", err);
    return res.status(500).json({ message: "Gagal menambahkan instansi" });
  }
};

/* ================= SUPERADMIN UPDATE INSTANSI & JURUSAN ================= */
export const updateInstansi = async (req: Request, res: Response) => {
  try {
    const doc = await InstansiPendidikan.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ message: "Data instansi tidak ditemukan." });
    }

    const nextJenis = await resolveValidJenis(req.body?.jenis ?? doc.jenis);
    const nextNama = String(req.body?.nama ?? doc.nama)
      .trim()
      .replace(/\s+/g, " ");

    if (!nextJenis) {
      return res
        .status(400)
        .json({ message: "Jenis instansi tidak valid atau belum terdaftar." });
    }
    if (!nextNama || nextNama.toUpperCase() === "LAINNYA") {
      return res.status(400).json({ message: "Nama instansi wajib diisi." });
    }

    const nextNamaKey = normalizeNameKey(nextNama);
    const conflict = await InstansiPendidikan.findOne({
      _id: { $ne: doc._id },
      jenis: nextJenis,
      namaKey: nextNamaKey,
    });
    if (conflict) {
      return res.status(409).json({
        message: `${nextJenis} "${conflict.nama}" sudah terdaftar.`,
      });
    }

    const nextJurusan: string[] =
      req.body?.jurusan !== undefined
        ? cleanStringList(req.body.jurusan)
        : Array.isArray(doc.jurusan)
          ? doc.jurusan
          : [];
    const activeSet = new Set(nextJurusan.map((j: string) => j.toLowerCase()));

    const rawPending: string[] =
      req.body?.pendingJurusan !== undefined
        ? cleanStringList(req.body.pendingJurusan)
        : Array.isArray(doc.pendingJurusan)
          ? doc.pendingJurusan
          : [];
    const nextPending = rawPending.filter(
      (j: string) => !activeSet.has(j.toLowerCase()),
    );

    doc.jenis = nextJenis;
    doc.nama = nextNama;
    doc.namaKey = nextNamaKey;
    doc.jurusan = nextJurusan;
    doc.pendingJurusan = nextPending;
    if (typeof req.body?.isActive === "boolean") {
      doc.isActive = req.body.isActive;
    }

    await doc.save();

    return res.json({
      message: `Data "${doc.nama}" berhasil diperbarui.`,
      data: doc,
    });
  } catch (err) {
    console.error("[UPDATE INSTANSI]", err);
    return res.status(500).json({ message: "Gagal memperbarui data instansi" });
  }
};

/* ================= APPROVE PENDING INSTANSI ================= */
export const approveInstansi = async (req: Request, res: Response) => {
  try {
    const doc = await InstansiPendidikan.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ message: "Data instansi tidak ditemukan." });
    }

    const nextJenis =
      (await resolveValidJenis(req.body?.jenis ?? doc.jenis)) || doc.jenis;
    const nextNama = String(req.body?.nama ?? doc.nama)
      .trim()
      .replace(/\s+/g, " ");
    if (!nextNama) {
      return res.status(400).json({ message: "Nama instansi wajib diisi." });
    }

    const nextNamaKey = normalizeNameKey(nextNama);
    const conflict = await InstansiPendidikan.findOne({
      _id: { $ne: doc._id },
      jenis: nextJenis,
      namaKey: nextNamaKey,
    });
    if (conflict) {
      return res.status(409).json({
        message: `${nextJenis} "${conflict.nama}" sudah ada di daftar resmi.`,
      });
    }

    const approvePending = req.body?.approvePendingJurusan !== false;
    const incomingJurusan = Array.isArray(req.body?.jurusan)
      ? req.body.jurusan
      : doc.jurusan;

    const mergedJurusan = cleanStringList(
      approvePending
        ? [...incomingJurusan, ...(doc.pendingJurusan || [])]
        : incomingJurusan,
    );

    doc.jenis = nextJenis;
    doc.nama = nextNama;
    doc.namaKey = nextNamaKey;
    doc.jurusan = mergedJurusan;
    if (approvePending) {
      doc.pendingJurusan = [];
    }
    doc.isActive = true;

    await doc.save();

    return res.json({
      message: `${doc.jenis} "${doc.nama}" disetujui dan kini muncul di dropdown pendaftaran.`,
      data: doc,
    });
  } catch (err) {
    console.error("[APPROVE INSTANSI]", err);
    return res.status(500).json({ message: "Gagal menyetujui instansi" });
  }
};

/* ================= APPROVE / REJECT PENDING JURUSAN ================= */
export const approvePendingJurusan = async (req: Request, res: Response) => {
  try {
    const doc = await InstansiPendidikan.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ message: "Data instansi tidak ditemukan." });
    }

    const originalName = String(req.body?.originalName || "").trim();
    const finalName = String(req.body?.finalName || originalName)
      .trim()
      .replace(/\s+/g, " ");

    if (!originalName || !finalName || finalName.toUpperCase() === "LAINNYA") {
      return res.status(400).json({ message: "Nama jurusan tidak valid." });
    }

    doc.pendingJurusan = (doc.pendingJurusan || []).filter(
      (j: string) => j.trim().toLowerCase() !== originalName.toLowerCase(),
    );
    doc.jurusan = cleanStringList([...(doc.jurusan || []), finalName]);

    await doc.save();

    return res.json({
      message: `Jurusan "${finalName}" disetujui untuk ${doc.nama}.`,
      data: doc,
    });
  } catch (err) {
    console.error("[APPROVE PENDING JURUSAN]", err);
    return res.status(500).json({ message: "Gagal menyetujui jurusan" });
  }
};

export const rejectPendingJurusan = async (req: Request, res: Response) => {
  try {
    const doc = await InstansiPendidikan.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ message: "Data instansi tidak ditemukan." });
    }

    const originalName = String(req.body?.originalName || "").trim();
    if (!originalName) {
      return res.status(400).json({ message: "Nama jurusan wajib diisi." });
    }

    doc.pendingJurusan = (doc.pendingJurusan || []).filter(
      (j: string) => j.trim().toLowerCase() !== originalName.toLowerCase(),
    );
    await doc.save();

    return res.json({
      message: `Usulan jurusan "${originalName}" ditolak/dihapus.`,
      data: doc,
    });
  } catch (err) {
    console.error("[REJECT PENDING JURUSAN]", err);
    return res.status(500).json({ message: "Gagal menolak jurusan" });
  }
};

/* ================= DELETE INSTANSI ================= */
export const deleteInstansi = async (req: Request, res: Response) => {
  try {
    const deleted = await InstansiPendidikan.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ message: "Data instansi tidak ditemukan." });
    }

    return res.json({
      message: `${deleted.jenis} "${deleted.nama}" berhasil dihapus.`,
    });
  } catch (err) {
    console.error("[DELETE INSTANSI]", err);
    return res.status(500).json({ message: "Gagal menghapus instansi" });
  }
};
