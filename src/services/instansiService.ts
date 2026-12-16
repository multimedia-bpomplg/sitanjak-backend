import InstansiPendidikan, {
  InstansiJenis,
} from "../models/InstansiPendidikan";
import JenisInstansi, { JenjangDefault } from "../models/JenisInstansi";

const DEFAULT_JENIS_INSTANSI_SEED: Array<{
  kode: string;
  label: string;
  requireJurusan: boolean;
  jenjangDefault: JenjangDefault;
  urutan: number;
  isSystem: boolean;
}> = [
  {
    kode: "Universitas",
    label: "Universitas / Perguruan Tinggi",
    requireJurusan: true,
    jenjangDefault: "Mahasiswa",
    urutan: 1,
    isSystem: true,
  },
  {
    kode: "SMK",
    label: "Sekolah Menengah Kejuruan (SMK)",
    requireJurusan: true,
    jenjangDefault: "SMA/SMK",
    urutan: 2,
    isSystem: true,
  },
  {
    kode: "Instansi",
    label: "Instansi Pemerintah / Lembaga Lainnya",
    requireJurusan: false,
    jenjangDefault: "",
    urutan: 3,
    isSystem: true,
  },
];

const DEFAULT_UNIVERSITAS_SEED: Array<{ nama: string; jurusan: string[] }> = [
  {
    nama: "UNSRI/Universitas Sriwijaya",
    jurusan: [
      "Kimia (S1)",
      "Biologi (S1)",
      "Farmasi (S1)",
      "Profesi Apoteker / PKPA",
      "Ilmu Hukum (S1)",
      "Kesehatan Masyarakat (S1)",
      "Sistem Informasi (S1)",
      "Teknik Informatika (S1)",
    ],
  },
  {
    nama: "UIN Raden Fatah Palembang",
    jurusan: [
      "Kimia (S1)",
      "Biologi (S1)",
      "Pendidikan Kimia (S1)",
      "Pendidikan Biologi (S1)",
      "Sistem Informasi (S1)",
      "Psikologi Islam (S1)",
      "Ilmu Komunikasi (S1)",
      "Profesi Apoteker / PKPA",
    ],
  },
  {
    nama: "Universitas Bina Darma",
    jurusan: [
      "Sistem Informasi (S1)",
      "Teknik Informatika (S1)",
      "Teknik Elektro (S1)",
      "Teknik Industri (S1)",
      "Manajemen (S1)",
      "Akuntansi (S1)",
      "Ilmu Komunikasi (S1)",
      "Psikologi (S1)",
      "Manajemen Informatika (D3)",
      "Teknik Komputer (D3)",
      "Administrasi Bisnis (D3)",
      "Profesi Apoteker / PKPA",
    ],
  },
  {
    nama: "MDP/Universitas Multi Data Palembang",
    jurusan: [
      "Sistem Informasi (S1)",
      "Informatika (S1)",
      "Manajemen Informatika (D3)",
      "Teknik Elektro (S1)",
      "Desain Komunikasi Visual (S1)",
      "Manajemen (S1)",
      "Akuntansi (S1)",
      "Profesi Apoteker / PKPA",
    ],
  },
  {
    nama: "UIGM/Universitas Indo Global Mandiri",
    jurusan: [
      "Kimia (S1)",
      "Biologi (S1)",
      "Kedokteran (S1)",
      "Keselamatan dan Kesehatan Kerja / K3 (D4)",
      "Teknik Informatika (S1)",
      "Sistem Informasi (S1)",
      "Sistem Komputer (S1)",
      "Manajemen (S1)",
      "Akuntansi (S1)",
      "Manajemen Bisnis (S1)",
      "Hukum Bisnis (S1)",
      "Ekonomi Bisnis (S1)",
      "Profesi Apoteker / PKPA",
    ],
  },
  {
    nama: "Polsri/Politeknik Negeri Sriwijaya",
    jurusan: [
      "Teknik Kimia (D3)",
      "Teknologi Kimia Industri (D4 / Sarjana Terapan)",
      "Teknologi Pangan (D3)",
      "Teknologi Rekayasa Pangan (D4 / Sarjana Terapan)",
      "Teknologi Akuakultur (D4 / Sarjana Terapan)",
      "Teknik Komputer (D3)",
      "Manajemen Informatika (D3)",
      "Manajemen Informatika (D4 / Sarjana Terapan)",
      "Teknologi Informatika Multimedia Digital (D4 / Sarjana Terapan)",
      "Akuntansi (D3)",
      "Akuntansi Sektor Publik (D4 / Sarjana Terapan)",
      "Administrasi Bisnis (D3)",
      "Manajemen Bisnis (D4 / Sarjana Terapan)",
      "Bisnis Digital (D4 / Sarjana Terapan)",
      "Profesi Apoteker / PKPA",
    ],
  },
  {
    nama: "ITERA/INSTITUT TEKNOLOGI SUMATERA",
    jurusan: [
      "Kimia (S1)",
      "Biologi (S1)",
      "Farmasi (S1)",
      "Profesi Apoteker / PKPA",
      "Teknologi Pangan (S1)",
      "Teknologi Industri Pertanian (S1)",
      "Teknik Kimia (S1)",
      "Rekayasa Kosmetik (S1)",
      "Teknik Biomedik (S1)",
      "Teknik Informatika (S1)",
      "Sains Data (S1)",
      "Teknik Lingkungan (S1)",
      "Teknik Biosistem (S1)",
      "Sains Lingkungan Kelautan (S1)",
      "Teknik Fisika (S1)",
      "Teknik Material (S1)",
      "Rekayasa Instrumentasi dan Automasi (S1)",
    ],
  },
];

const DEFAULT_SMK_SEED: Array<{ nama: string; jurusan: string[] }> = [
  {
    nama: "SMK 1 Pemulutan",
    jurusan: ["Administrasi", "Perkantoran", "Akuntansi"],
  },
  {
    nama: "SMK 1 Palembang",
    jurusan: ["Administrasi", "Perkantoran", "Akuntansi"],
  },
  {
    nama: "SMK 8 Kota Palembang",
    jurusan: ["Administrasi", "Perkantoran", "Akuntansi"],
  },
];

export function normalizeNameKey(value?: string | null): string {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function cleanStringList(items?: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const trimmed = String(raw || "").trim().replace(/\s+/g, " ");
    if (!trimmed || trimmed.toUpperCase() === "LAINNYA") continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

export async function ensureDefaultInstansiSeeded(): Promise<void> {
  const jenisCount = await JenisInstansi.countDocuments();
  if (jenisCount === 0) {
    await JenisInstansi.insertMany(
      DEFAULT_JENIS_INSTANSI_SEED.map((item) => ({
        ...item,
        kodeKey: normalizeNameKey(item.kode),
        isActive: true,
      })),
      { ordered: false },
    ).catch(() => {});
  }

  const instansiCount = await InstansiPendidikan.countDocuments();
  if (instansiCount === 0) {
    const seedDocs = [
      ...DEFAULT_UNIVERSITAS_SEED.map((item) => ({
        jenis: "Universitas" as InstansiJenis,
        nama: item.nama,
        namaKey: normalizeNameKey(item.nama),
        jurusan: cleanStringList(item.jurusan),
        pendingJurusan: [],
        source: "seed" as const,
        isActive: true,
      })),
      ...DEFAULT_SMK_SEED.map((item) => ({
        jenis: "SMK" as InstansiJenis,
        nama: item.nama,
        namaKey: normalizeNameKey(item.nama),
        jurusan: cleanStringList(item.jurusan),
        pendingJurusan: [],
        source: "seed" as const,
        isActive: true,
      })),
    ];

    await InstansiPendidikan.insertMany(seedDocs, { ordered: false }).catch(
      () => {},
    );
  }
}

export async function getJenisInstansiLookup(): Promise<
  Map<
    string,
    {
      kode: string;
      label: string;
      requireJurusan: boolean;
      jenjangDefault: JenjangDefault;
      isActive: boolean;
    }
  >
> {
  await ensureDefaultInstansiSeeded();
  const list = await JenisInstansi.find().lean<any[]>();
  const map = new Map<
    string,
    {
      kode: string;
      label: string;
      requireJurusan: boolean;
      jenjangDefault: JenjangDefault;
      isActive: boolean;
    }
  >();
  for (const item of list) {
    const key = normalizeNameKey(item.kode);
    map.set(key, {
      kode: item.kode,
      label: item.label,
      requireJurusan: Boolean(item.requireJurusan),
      jenjangDefault: (item.jenjangDefault || "") as JenjangDefault,
      isActive: Boolean(item.isActive),
    });
  }
  return map;
}

/**
 * Mencatat instansi atau jurusan baru yang ditulis manual oleh pendaftar
 * sebagai usulan menunggu persetujuan Superadmin (`isActive: false` / `pendingJurusan`),
 * sehingga tidak muncul di dropdown publik sebelum disetujui.
 */
export async function captureManualInstansiSubmissions(
  pesertaList: Array<{
    asal?: { jenis?: string; nama?: string };
    jurusan?: string;
  }>,
): Promise<void> {
  if (!Array.isArray(pesertaList) || pesertaList.length === 0) return;

  const jenisMap = await getJenisInstansiLookup();

  for (const ps of pesertaList) {
    const jenisKey = normalizeNameKey(ps?.asal?.jenis);
    const jenisCfg = jenisKey ? jenisMap.get(jenisKey) : undefined;
    if (!jenisCfg) continue;

    const jenis = jenisCfg.kode;
    const cleanNama = String(ps?.asal?.nama || "")
      .trim()
      .replace(/\s+/g, " ");
    if (!cleanNama || cleanNama.toUpperCase() === "LAINNYA") continue;

    const namaKey = normalizeNameKey(cleanNama);
    const cleanJurusan = !jenisCfg.requireJurusan
      ? ""
      : String(ps?.jurusan || "")
          .trim()
          .replace(/\s+/g, " ");
    const hasValidJurusan =
      Boolean(cleanJurusan) && cleanJurusan.toUpperCase() !== "LAINNYA";

    const existing = await InstansiPendidikan.findOne({ jenis, namaKey });

    if (!existing) {
      try {
        await InstansiPendidikan.create({
          jenis,
          nama: cleanNama,
          namaKey,
          jurusan: [],
          pendingJurusan: hasValidJurusan ? [cleanJurusan] : [],
          source: "peserta",
          isActive: false,
        });
      } catch (err: any) {
        if (err?.code === 11000 && hasValidJurusan) {
          const retryDoc = await InstansiPendidikan.findOne({ jenis, namaKey });
          if (retryDoc) {
            const existsInActive = (retryDoc.jurusan || []).some(
              (j: string) => j.toLowerCase() === cleanJurusan.toLowerCase(),
            );
            const existsInPending = (retryDoc.pendingJurusan || []).some(
              (j: string) => j.toLowerCase() === cleanJurusan.toLowerCase(),
            );
            if (!existsInActive && !existsInPending) {
              retryDoc.pendingJurusan.push(cleanJurusan);
              await retryDoc.save();
            }
          }
        }
      }
      continue;
    }

    if (hasValidJurusan) {
      const jurusanKey = cleanJurusan.toLowerCase();
      const alreadyActive = (existing.jurusan || []).some(
        (j: string) => j.trim().toLowerCase() === jurusanKey,
      );
      const alreadyPending = (existing.pendingJurusan || []).some(
        (j: string) => j.trim().toLowerCase() === jurusanKey,
      );

      if (!alreadyActive && !alreadyPending) {
        existing.pendingJurusan = [
          ...(existing.pendingJurusan || []),
          cleanJurusan,
        ];
        await existing.save();
      }
    }
  }
}
