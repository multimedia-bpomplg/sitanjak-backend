import dns from "dns";
import net from "net";
import nodemailer from "nodemailer";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Ignore on older Node runtimes
}

async function resolveSmtpIpv4Host(hostname: string): Promise<{
  connectHost: string;
  servername?: string;
}> {
  const cleanHost = hostname.trim();
  if (!cleanHost || net.isIP(cleanHost)) {
    return { connectHost: cleanHost };
  }

  try {
    const resolved = await dns.promises.lookup(cleanHost, { family: 4 });
    if (resolved?.address) {
      return { connectHost: resolved.address, servername: cleanHost };
    }
  } catch {
    // Fallback ke resolve4 di bawah
  }

  try {
    const v4List = await dns.promises.resolve4(cleanHost);
    if (Array.isArray(v4List) && v4List.length > 0) {
      return { connectHost: v4List[0], servername: cleanHost };
    }
  } catch {
    // Fallback ke hostname asli jika DNS IPv4 tidak tersedia
  }

  return { connectHost: cleanHost, servername: cleanHost };
}

export type EmailAttachment = {
  filename: string;
  path: string;
  contentType?: string;
};

export const sendEmail = async ({
  to,
  subject,
  html,
  attachments,
}: {
  to: string;
  subject: string;
  html: string;
  attachments?: EmailAttachment[];
}): Promise<boolean> => {
  try {
    if (!to) {
      console.warn("⚠️ Email tidak memiliki penerima");
      return false;
    }

    const rawHost = String(process.env.EMAIL_HOST || "").trim();
    const port = Number(process.env.EMAIL_PORT) || 587;
    const { connectHost, servername } = await resolveSmtpIpv4Host(rawHost);

    const transporter = nodemailer.createTransport({
      host: connectHost || rawHost,
      port,
      secure: port === 465,
      family: 4,
      ...(servername ? { servername, tls: { servername } } : {}),
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    } as any);

    await transporter.sendMail({
      from: `"Sitanjak ADMIN!" <${process.env.EMAIL_USER}>`,
      to,
      subject,
      html,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    });

    console.log("✅ Email berhasil dikirim ke:", to);
    return true;
  } catch (error) {
    console.error("❌ Gagal mengirim email:", error);
    return false;
  }
};
