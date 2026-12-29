export interface DiterimaWhatsappParams {
  nama: string;
  email: string;
  posisi: string;
  subPosisi?: string;
  tanggalMulaiMagang?: string;
  tanggalSelesaiMagang?: string;
  portalUrl?: string;
}

function formatTanggalId(isoOrText?: string): string {
  if (!isoOrText) return "-";
  const trimmed = String(isoOrText).trim();
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return parsed.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  });
}

/**
 * Builds the WhatsApp acceptance message directing approved interns to check Inbox/Spam
 * for their SI TANJAK login credentials and attached guide PDF.
 */
export function buildDiterimaWhatsappMessage({
  nama,
  email,
  posisi,
  subPosisi,
  tanggalMulaiMagang,
  tanggalSelesaiMagang,
  portalUrl,
}: DiterimaWhatsappParams): string {
  const baseUrl = (
    portalUrl ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://sitanjak.bpomplg.com"
  ).replace(/\/+$/, "");

  const penempatan = subPosisi ? `${posisi} (${subPosisi})` : posisi;
  const mulai = formatTanggalId(tanggalMulaiMagang);
  const selesai = formatTanggalId(tanggalSelesaiMagang);

  return [
    `🎉 *SELAMAT! PENDAFTARAN MAGANG DITERIMA*`,
    ``,
    `Halo, *${nama}* 👋`,
    `Permohonan magang Anda di *Balai Besar POM di Palembang* telah *DISETUJUI*.`,
    ``,
    `📌 *Ringkasan Penempatan*`,
    `• Formasi/Unit : ${penempatan || "-"}`,
    `• Periode      : ${mulai} s/d ${selesai}`,
    ``,
    `📧 *PENTING: CEK EMAIL ANDA SEKARANG (INBOX & SPAM)*`,
    `Detail *Akun & Password Login SI TANJAK* serta *petunjuk pemakaian aplikasi* telah dikirim ke email terdaftar:`,
    `👉 *${email}*`,
    ``,
    `⚠️ Apabila email belum terlihat di Kotak Masuk (Inbox), *harap periksa folder Spam / Junk / Promosi* agar tidak terlewat.`,
    ``,
    `📘 File *panduan-peserta-magang.pdf* juga kami lampirkan langsung pada chat WhatsApp ini untuk memudahkan Anda mempelajari alur penggunaan SI TANJAK.`,
    ``,
    `🌐 Login SI TANJAK:`,
    `${baseUrl}/auth/login`,
    ``,
    `_Pesan ini dikirim otomatis oleh Sistem SI TANJAK BBPOM di Palembang._`,
  ].join("\n");
}
