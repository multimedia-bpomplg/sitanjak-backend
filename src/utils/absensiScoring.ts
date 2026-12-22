function toWibDate(d: Date | string): Date {
  const base = d instanceof Date ? d : new Date(d);
  return new Date(base.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
}

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseDateIso(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const d = new Date(trimmed);
  if (isNaN(d.getTime())) return null;
  return toIsoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate()));
}

export function shiftIsoDate(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  return toIsoDate(new Date(y, m - 1, d + deltaDays));
}

/**
 * Mengembalikan tanggal mulai berlakunya fitur absensi baru (YYYY-MM-DD, WIB)
 * dari environment variable `ABSENSI_EFFECTIVE_DATE`.
 * Hari kerja sebelum tanggal ini untuk peserta yang sudah berjalan dinilai 100%
 * dan tidak dianggap alpa. Jika tidak diset/invalid, mengembalikan null.
 */
export function getAbsensiEffectiveDate(): string | null {
  const raw = (process.env.ABSENSI_EFFECTIVE_DATE || "").trim();
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return parseDateIso(raw);
}

/**
 * Mengembalikan tanggal rilis/cutoff berlakunya fitur Sitanjak v2
 * (Penilaian Akhir & Evaluasi) dalam format YYYY-MM-DD (WIB).
 * Memprioritaskan `PENILAIAN_EFFECTIVE_DATE` / `SITANJAK_V2_EFFECTIVE_DATE`,
 * dan fallback ke `ABSENSI_EFFECTIVE_DATE` bila tersedia.
 */
export function getSitanjakV2EffectiveDate(): string | null {
  const candidates = [
    process.env.PENILAIAN_EFFECTIVE_DATE,
    process.env.SITANJAK_V2_EFFECTIVE_DATE,
    process.env.ABSENSI_EFFECTIVE_DATE,
  ];
  for (const candidate of candidates) {
    const raw = (candidate || "").trim();
    if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const parsed = parseDateIso(raw);
      if (parsed) return parsed;
    }
  }
  return null;
}

/**
 * Menentukan apakah periode magang peserta sudah selesai sebelum tanggal rilis Sitanjak v2.
 */
export function isPesertaPreV2Period(
  tanggalSelesaiMagang?: string | null,
  v2EffectiveDate: string | null = getSitanjakV2EffectiveDate(),
): boolean {
  if (!v2EffectiveDate) return false;
  const endIso = parseDateIso(tanggalSelesaiMagang);
  if (!endIso) return false;
  return endIso < v2EffectiveDate;
}

/**
 * Mengembalikan tanggal batas akhir hari yang sudah selesai / melewati cutoff 23.00 WIB.
 * Jika saat ini <= 23.00 WIB, batasnya adalah kemarin; jika > 23.00 WIB, batasnya adalah hari ini.
 */
export function getMissedCutoffDateWib(now: Date = new Date()): string {
  const nowWib = toWibDate(now);
  const todayIso = toIsoDate(nowWib);
  const currentSec =
    nowWib.getHours() * 3600 + nowWib.getMinutes() * 60 + nowWib.getSeconds();
  return currentSec > 23 * 3600 ? todayIso : shiftIsoDate(todayIso, -1);
}

/**
 * Menghasilkan daftar seluruh hari kerja (Senin-Jumat di luar hari libur nasional)
 * pada rentang tanggal [startRaw .. endRaw].
 */
export function getWorkdaysInRange(
  startRaw?: string | null,
  endRaw?: string | null,
  holidayDates?: Set<string>,
  overrideWorkdays?: Set<string>,
): string[] {
  const startIso = parseDateIso(startRaw);
  const endIso = parseDateIso(endRaw);
  if (!startIso || !endIso || endIso < startIso) {
    return [];
  }

  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const last = new Date(ey, em - 1, ed);
  const result: string[] = [];

  let guard = 0;
  while (cur <= last && guard < 500) {
    const day = cur.getDay();
    const iso = toIsoDate(cur);
    const isRegularWorkday = day !== 0 && day !== 6 && !holidayDates?.has(iso);
    if (isRegularWorkday || overrideWorkdays?.has(iso)) {
      result.push(iso);
    }
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return result;
}

function scoreByDiffMinutes(minutes: number): number {
  if (minutes <= 0) return 100;
  if (minutes <= 30) return 90;
  if (minutes <= 60) return 80;
  if (minutes <= 120) return 65;
  if (minutes <= 180) return 50;
  return 25;
}

function evaluateCheckInTime(nowWib: Date) {
  const currentSec =
    nowWib.getHours() * 3600 + nowWib.getMinutes() * 60 + nowWib.getSeconds();
  const limitSec = 8 * 3600;
  const diffSec = currentSec - limitSec;

  if (diffSec <= 0) {
    return {
      timeStatus: "on_time" as const,
      timeStatusLabel: "Tepat Waktu",
      diffMinutes: 0,
      score: 100,
    };
  }

  const lateMinutes = Math.ceil(diffSec / 60);
  const score = scoreByDiffMinutes(lateMinutes);
  return {
    timeStatus: "late" as const,
    timeStatusLabel: "Terlambat (> 08.00)",
    diffMinutes: lateMinutes,
    score,
  };
}

function evaluateCheckOutTime(nowWib: Date, hasNote: boolean) {
  const currentSec =
    nowWib.getHours() * 3600 + nowWib.getMinutes() * 60 + nowWib.getSeconds();
  const limitSec = 16 * 3600;
  const diffSec = limitSec - currentSec;

  if (diffSec <= 0) {
    return {
      timeStatus: "on_time" as const,
      timeStatusLabel: "Pulang Tepat Waktu",
      diffMinutes: 0,
      score: 100,
    };
  }

  if (hasNote) {
    return {
      timeStatus: "on_time_note" as const,
      timeStatusLabel: "Tepat Waktu (Dengan Keterangan)",
      diffMinutes: 0,
      score: 100,
    };
  }

  const earlyMinutes = Math.ceil(diffSec / 60);
  const score = scoreByDiffMinutes(earlyMinutes);
  return {
    timeStatus: "early_no_note" as const,
    timeStatusLabel: "Pulang Tidak Tepat Waktu",
    diffMinutes: earlyMinutes,
    score,
  };
}

export function normalizeLegacyEntry(
  type: "checkIn" | "checkOut",
  rawEntry: any,
  hasKoreksi: boolean,
) {
  if (!rawEntry) return null;
  const entry =
    typeof rawEntry.toObject === "function"
      ? rawEntry.toObject()
      : { ...rawEntry };

  const needsBackfill =
    !hasKoreksi &&
    entry.time &&
    ((type === "checkIn" &&
      entry.timeStatus === "late" &&
      (entry.diffMinutes === 0 || entry.score === 100)) ||
      (type === "checkOut" &&
        entry.timeStatus === "early_no_note" &&
        (entry.diffMinutes === 0 || entry.score === 100)));

  if (needsBackfill) {
    const entryWib = toWibDate(entry.time);
    const evaluated =
      type === "checkIn"
        ? evaluateCheckInTime(entryWib)
        : evaluateCheckOutTime(entryWib, Boolean(entry.keterangan));

    entry.timeStatus = evaluated.timeStatus;
    entry.timeStatusLabel = evaluated.timeStatusLabel;
    entry.diffMinutes = evaluated.diffMinutes;
    entry.score = evaluated.score;
  }

  return entry;
}

export function computeRecordDailyScore(
  rec: any,
  options?: { isFirstDay?: boolean },
): {
  dailyScore: number;
  inScore: number;
  outScore: number;
  hasIn: boolean;
  hasOut: boolean;
  normIn: any;
  normOut: any;
} {
  if (rec?.attendanceMode === "izin") {
    return {
      dailyScore: 100,
      inScore: 100,
      outScore: 100,
      hasIn: false,
      hasOut: false,
      normIn: null,
      normOut: null,
    };
  }

  const hasKoreksi = Boolean(rec?.koreksiNote);
  const normIn = normalizeLegacyEntry("checkIn", rec?.checkIn, hasKoreksi);
  const normOut = normalizeLegacyEntry("checkOut", rec?.checkOut, hasKoreksi);

  if (options?.isFirstDay) {
    return {
      dailyScore: 100,
      inScore: 100,
      outScore: 100,
      hasIn: Boolean(normIn),
      hasOut: Boolean(normOut),
      normIn,
      normOut,
    };
  }
  const inScore = normIn?.score ?? 0;
  const outScore = normOut?.score ?? 0;

  const dailyScore =
    hasKoreksi && typeof rec?.dailyScore === "number" && rec.dailyScore > 0
      ? rec.dailyScore
      : normOut
        ? Math.round((inScore + outScore) / 2)
        : Math.round(inScore / 2);

  return {
    dailyScore,
    inScore,
    outScore,
    hasIn: Boolean(normIn),
    hasOut: Boolean(normOut),
    normIn,
    normOut,
  };
}

/**
 * Mengembalikan batas akhir perhitungan absensi magang yaitu H-3 sebelum tanggal selesai magang.
 * Hari setelah H-3 (H-2, H-1, dan hari H selesai magang) tidak dihitung.
 */
export function getHMinus3CutoffIso(
  tanggalMulaiMagang?: string | null,
  tanggalSelesaiMagang?: string | null,
): { startIso: string | null; cutoffEndIso: string | null } {
  const startIso = parseDateIso(tanggalMulaiMagang);
  const endIso = parseDateIso(tanggalSelesaiMagang);
  if (!endIso) {
    return { startIso, cutoffEndIso: null };
  }

  const hMinus3 = shiftIsoDate(endIso, -3);
  // Jika rentang magang sangat pendek (< 3 hari) sehingga H-3 < tanggalMulai, gunakan tanggalMulai
  const cutoffEndIso = startIso && hMinus3 < startIso ? startIso : hMinus3;
  return { startIso, cutoffEndIso };
}

export type PenilaianScheduleStatus = {
  canRate: boolean;
  reason: "ok" | "too_early" | "inactive";
  openDateIso: string | null;
  todayIso: string;
  daysUntilOpen: number;
};

/**
 * Menentukan apakah mentor sudah boleh mengisi Penilaian Akhir Magang untuk peserta:
 * hanya dibuka mulai H-3 sebelum tanggal selesai magang (WIB).
 */
export function getPenilaianAkhirSchedule(
  tanggalMulaiMagang?: string | null,
  tanggalSelesaiMagang?: string | null,
  statusMagang?: string | null,
  now: Date = new Date(),
): PenilaianScheduleStatus {
  const todayIso = toIsoDate(toWibDate(now));

  if (statusMagang === "Tidak Magang") {
    return {
      canRate: false,
      reason: "inactive",
      openDateIso: null,
      todayIso,
      daysUntilOpen: 0,
    };
  }

  const { cutoffEndIso } = getHMinus3CutoffIso(
    tanggalMulaiMagang,
    tanggalSelesaiMagang,
  );

  if (!cutoffEndIso) {
    return {
      canRate: true,
      reason: "ok",
      openDateIso: null,
      todayIso,
      daysUntilOpen: 0,
    };
  }

  if (todayIso < cutoffEndIso) {
    const [fy, fm, fd] = todayIso.split("-").map(Number);
    const [ty, tm, td] = cutoffEndIso.split("-").map(Number);
    const daysUntilOpen = Math.max(
      0,
      Math.round(
        (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) /
          (24 * 60 * 60 * 1000),
      ),
    );
    return {
      canRate: false,
      reason: "too_early",
      openDateIso: cutoffEndIso,
      todayIso,
      daysUntilOpen,
    };
  }

  return {
    canRate: true,
    reason: "ok",
    openDateIso: cutoffEndIso,
    todayIso,
    daysUntilOpen: 0,
  };
}

/**
 * Menghasilkan daftar seluruh hari kerja (Senin-Jumat di luar hari libur nasional) dari tanggalMulaiMagang
 * sampai dengan H-3 sebelum tanggalSelesaiMagang.
 */
export function getFullInternshipWorkdaysUntilHMinus3(
  tanggalMulaiMagang?: string | null,
  tanggalSelesaiMagang?: string | null,
  holidayDates?: Set<string>,
  overrideWorkdays?: Set<string>,
): Set<string> {
  const { startIso, cutoffEndIso } = getHMinus3CutoffIso(
    tanggalMulaiMagang,
    tanggalSelesaiMagang,
  );
  return new Set(
    getWorkdaysInRange(startIso, cutoffEndIso, holidayDates, overrideWorkdays),
  );
}

/**
 * Mengembalikan tanggal hari kerja pertama peserta magang (YYYY-MM-DD, WIB).
 * Jika tanggalMulaiMagang jatuh pada akhir pekan atau hari libur nasional,
 * maka hari kerja efektif pertama berikutnya yang dikembalikan untuk pemutihan hari pertama.
 */
export function getFirstInternshipWorkdayIso(
  tanggalMulaiMagang?: string | null,
  tanggalSelesaiMagang?: string | null,
  holidayDates?: Set<string>,
  overrideWorkdays?: Set<string>,
): string | null {
  const { startIso, cutoffEndIso } = getHMinus3CutoffIso(
    tanggalMulaiMagang,
    tanggalSelesaiMagang,
  );
  if (!startIso) return null;

  const endCap =
    cutoffEndIso && cutoffEndIso >= startIso
      ? cutoffEndIso
      : shiftIsoDate(startIso, 14);
  const workdays = getWorkdaysInRange(
    startIso,
    endCap,
    holidayDates,
    overrideWorkdays,
  );
  return workdays.length > 0 ? workdays[0] : startIso;
}

/**
 * Menghitung skor kehadiran akhir peserta berdasarkan:
 * - Seluruh hari kerja selama periode magang sampai H-3 sebelum selesai magang (pembagi tetap sampai akhir magang H-3, bukan hanya sampai hari ini).
 * - Hari kerja pertama magang otomatis diputihkan bernilai 100% meski terlambat, pulang cepat, lupa check-out, atau belum absen.
 * - Total nilai harian dari seluruh absensi peserta sampai H-3 (absensi setelah H-3 tidak dihitung).
 */
export function calculateFinalAttendanceScore(
  records: any[],
  tanggalMulaiMagang?: string | null,
  tanggalSelesaiMagang?: string | null,
  holidayDates?: Set<string>,
  overrideWorkdays?: Set<string>,
): {
  totalHariHadir: number;
  praFiturCount: number;
  firstDayAmnestyCount: number;
  firstWorkdayIso: string | null;
  tidakAbsen: number;
  totalHariKerja: number;
  sumDailyScore: number;
  averageScore: number;
  cutoffEndIso: string | null;
  effectiveDate: string | null;
} {
  const effectiveDate = getAbsensiEffectiveDate();
  const { startIso, cutoffEndIso } = getHMinus3CutoffIso(
    tanggalMulaiMagang,
    tanggalSelesaiMagang,
  );
  const expectedWorkdays = getFullInternshipWorkdaysUntilHMinus3(
    tanggalMulaiMagang,
    tanggalSelesaiMagang,
    holidayDates,
    overrideWorkdays,
  );
  const firstWorkdayIso = getFirstInternshipWorkdayIso(
    tanggalMulaiMagang,
    tanggalSelesaiMagang,
    holidayDates,
    overrideWorkdays,
  );

  // Filter record absensi hanya sampai H-3 (dan mulai dari startIso jika ada)
  const validRecordsByDate = new Map<string, any>();
  for (const rec of records || []) {
    const d = rec?.date ? String(rec.date).trim() : "";
    if (!d) continue;
    if (startIso && d < startIso) continue;
    if (cutoffEndIso && d > cutoffEndIso) continue;
    // Jika expectedWorkdays ada, hanya hitung hari kerja yang masuk cakupan magang s/d H-3
    if (expectedWorkdays.size > 0 && !expectedWorkdays.has(d)) continue;
    validRecordsByDate.set(d, rec);
  }

  let sumDailyScore = 0;
  let praFiturCount = 0;
  let firstDayAmnestyCount = 0;
  let postFeatureRecordedDays = 0;

  if (expectedWorkdays.size > 0) {
    for (const d of expectedWorkdays) {
      // Hari kerja sebelum fitur absensi baru berlaku otomatis dinilai 100%
      if (effectiveDate && d < effectiveDate) {
        praFiturCount += 1;
        sumDailyScore += 100;
        continue;
      }
      // Hari kerja pertama magang otomatis diputihkan menjadi 100% meski telat / 0 record
      if (firstWorkdayIso && d === firstWorkdayIso) {
        firstDayAmnestyCount += 1;
        sumDailyScore += 100;
        continue;
      }
      const rec = validRecordsByDate.get(d);
      if (rec) {
        postFeatureRecordedDays += 1;
        const { dailyScore } = computeRecordDailyScore(rec);
        sumDailyScore += dailyScore;
      }
    }
  } else {
    for (const [d, rec] of validRecordsByDate.entries()) {
      if (effectiveDate && d < effectiveDate) {
        praFiturCount += 1;
        sumDailyScore += 100;
      } else if (firstWorkdayIso && d === firstWorkdayIso) {
        firstDayAmnestyCount += 1;
        sumDailyScore += 100;
      } else {
        postFeatureRecordedDays += 1;
        const { dailyScore } = computeRecordDailyScore(rec);
        sumDailyScore += dailyScore;
      }
    }
  }

  const totalHariHadir =
    praFiturCount + firstDayAmnestyCount + postFeatureRecordedDays;
  const totalHariKerja =
    expectedWorkdays.size > 0
      ? Math.max(expectedWorkdays.size, totalHariHadir)
      : totalHariHadir;
  const tidakAbsen = Math.max(0, totalHariKerja - totalHariHadir);

  const averageScore =
    totalHariKerja > 0 ? Math.round(sumDailyScore / totalHariKerja) : 0;

  return {
    totalHariHadir,
    praFiturCount,
    firstDayAmnestyCount,
    firstWorkdayIso,
    tidakAbsen,
    totalHariKerja,
    sumDailyScore,
    averageScore,
    cutoffEndIso,
    effectiveDate,
  };
}
