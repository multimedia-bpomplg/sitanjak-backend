import fs from "fs";
import type { WASocket } from "@whiskeysockets/baileys";
import { getStatus, getWhatsapp } from "./whatsappClient";

export interface WhatsappSendResult {
  sent: boolean;
  reason?: string;
  jid?: string;
}

/**
 * Normalizes Indonesian WhatsApp numbers (08xxx / +628xxx / 628xxx) into 628xxx digits.
 */
export function normalizeWhatsappDigits(phone?: string | null): string | null {
  if (!phone) return null;
  let digits = String(phone).replace(/\D/g, "");
  if (!digits) return null;

  if (digits.startsWith("0")) {
    digits = "62" + digits.slice(1);
  } else if (digits.startsWith("8")) {
    digits = "62" + digits;
  }

  if (!digits.startsWith("62") || digits.length < 10 || digits.length > 16) {
    return null;
  }

  return digits;
}

async function resolveConnectedWhatsappTarget(
  phone: string,
): Promise<
  | { ok: true; sock: WASocket; jid: string }
  | { ok: false; result: WhatsappSendResult }
> {
  const sock = getWhatsapp();
  if (!sock || getStatus() !== "connected") {
    return {
      ok: false,
      result: {
        sent: false,
        reason: "WhatsApp Gateway belum terkoneksi",
      },
    };
  }

  const digits = normalizeWhatsappDigits(phone);
  if (!digits) {
    return {
      ok: false,
      result: {
        sent: false,
        reason: "Format nomor WhatsApp peserta tidak valid",
      },
    };
  }

  const defaultJid = `${digits}@s.whatsapp.net`;

  try {
    if (typeof sock.onWhatsApp === "function") {
      const checks = await sock.onWhatsApp(defaultJid);
      const match = Array.isArray(checks) ? checks[0] : null;
      if (match && match.exists === false) {
        return {
          ok: false,
          result: {
            sent: false,
            reason: "Nomor tidak terdaftar di WhatsApp",
          },
        };
      }
      return {
        ok: true,
        sock,
        jid: match?.jid || defaultJid,
      };
    }
  } catch (err) {
    console.warn("⚠️ Pengecekan onWhatsApp dilewati:", err);
  }

  return { ok: true, sock, jid: defaultJid };
}

export const sendWhatsapp = async (
  phone: string,
  message: string,
): Promise<WhatsappSendResult> => {
  try {
    const resolved = await resolveConnectedWhatsappTarget(phone);
    if (!resolved.ok) {
      return resolved.result;
    }

    await resolved.sock.sendMessage(resolved.jid, {
      text: message,
    });

    console.log("✅ Pesan WhatsApp terkirim ke:", resolved.jid);
    return { sent: true, jid: resolved.jid };
  } catch (error: any) {
    console.error("❌ Gagal kirim WhatsApp:", error);
    return {
      sent: false,
      reason: error?.message || "Gagal mengirim pesan WhatsApp",
    };
  }
};

export const sendWhatsappWithPdf = async (
  phone: string,
  message: string,
  pdfPath?: string | null,
  fileName = "panduan-peserta-magang.pdf",
  pdfCaption = "📘 Panduan Pemakaian Aplikasi SI TANJAK untuk Peserta Magang (BBPOM di Palembang)",
): Promise<WhatsappSendResult> => {
  try {
    const resolved = await resolveConnectedWhatsappTarget(phone);
    if (!resolved.ok) {
      return resolved.result;
    }

    await resolved.sock.sendMessage(resolved.jid, {
      text: message,
    });

    if (pdfPath && fs.existsSync(pdfPath)) {
      const pdfBuffer = fs.readFileSync(pdfPath);
      await resolved.sock.sendMessage(resolved.jid, {
        document: pdfBuffer,
        mimetype: "application/pdf",
        fileName,
        caption: pdfCaption,
      });
    } else {
      console.warn(
        "⚠️ File PDF panduan tidak ditemukan saat mengirim WA ke:",
        resolved.jid,
      );
    }

    console.log("✅ Pesan + PDF WhatsApp terkirim ke:", resolved.jid);
    return { sent: true, jid: resolved.jid };
  } catch (error: any) {
    console.error("❌ Gagal kirim WhatsApp + PDF:", error);
    return {
      sent: false,
      reason: error?.message || "Gagal mengirim pesan WhatsApp",
    };
  }
};
