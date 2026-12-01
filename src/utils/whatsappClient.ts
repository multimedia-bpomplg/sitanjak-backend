import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestWaWebVersion,
  WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import fs from "fs";
import path from "path";

let sock: WASocket | null = null;
let currentQR: string | null = null;
let connectionStatus = "disconnected";
let isStarting = false;
let reconnectTimer: NodeJS.Timeout | null = null;

const scheduleReconnect = (delayMs = 2000) => {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startWhatsapp();
  }, delayMs);
};

export const startWhatsapp = async () => {
  try {
    // Jangan start ulang jika sudah connect
    if (connectionStatus === "connected" || isStarting) {
      return;
    }

    isStarting = true;

    const { state, saveCreds } = await useMultiFileAuthState("session");
    const { version } = await fetchLatestWaWebVersion();

    sock = makeWASocket({
      version,
      logger: pino({ level: "silent" }),
      auth: state,
      printQRInTerminal: false,
    });

    sock.ev.on("connection.update", async (update: any) => {
      const { connection, qr, lastDisconnect } = update;

      // ✅ QR muncul (belum login)
      if (qr && connectionStatus !== "connected") {
        currentQR = qr;
        connectionStatus = "qr";
        console.log("📲 QR Generated");
      }

      // ✅ Connected
      if (connection === "open") {
        connectionStatus = "connected";
        currentQR = null;

        console.log("✅ WhatsApp Connected");

        // DEBUG untuk melihat semua grup (hanya saat koneksi benar-benar terbuka)
        try {
          if (!sock) return;
          const groups = await sock.groupFetchAllParticipating();

          console.log("===== DAFTAR GROUP =====");

          Object.values(groups).forEach((group: any) => {
            console.log("Nama Group:", group.subject);
            console.log("ID Group:", group.id);
            console.log("--------------------");
          });
        } catch (err) {
          console.error("❌ Gagal mengambil daftar group saat connect:", err);
        }
      }

      // ❌ Jika koneksi tertutup
      if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;

        console.log("❌ Connection Closed:", statusCode);

        connectionStatus = "disconnected";

        // ❗ Jika logout / session rusak → RESET TOTAL
        if (
          statusCode === DisconnectReason.loggedOut ||
          statusCode === 401 ||
          statusCode === 403
        ) {
          console.log("🗑 Session invalid, reset ke QR ulang...");

          const sessionPath = path.join(process.cwd(), "session");

          if (fs.existsSync(sessionPath)) {
            fs.rmSync(sessionPath, { recursive: true, force: true });
          }

          sock = null;
          currentQR = null;

          // ⏳ delay biar tidak bentrok
          scheduleReconnect(2000);

          return;
        }

        // 🔄 reconnect normal (tanpa reset)
        console.log("🔄 Reconnecting...");
        scheduleReconnect(2000);
      }
    });

    sock.ev.on("creds.update", saveCreds);

    isStarting = false;
  } catch (error) {
    console.error("❌ Error startWhatsapp:", error);
    isStarting = false;
  }
};

export const getWhatsapp = () => sock;
export const getQR = () => currentQR;
export const getStatus = () => connectionStatus;

export const sendWhatsappGroup = async (groupId: string, message: string) => {
  try {
    if (!sock || connectionStatus !== "connected") {
      console.log("❌ WhatsApp belum connect");
      return;
    }

    await sock.sendMessage(groupId, {
      text: message,
    });

    console.log("✅ Pesan berhasil dikirim ke grup:", groupId);
  } catch (error) {
    console.error("❌ Gagal kirim pesan grup:", error);
  }
};

// Cek Grub
export const getWhatsappGroups = async () => {
  try {
    if (!sock || connectionStatus !== "connected") {
      return [];
    }

    const groups = await sock.groupFetchAllParticipating();

    const result = Object.values(groups).map((group: any) => ({
      id: group.id,
      name: group.subject,
      participants: group.participants?.length || 0,
    }));

    return result;
  } catch (error) {
    console.error("❌ Error mengambil group:", error);
    return [];
  }
};

// reset Data
export const resetWhatsappSession = async () => {
  try {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const sessionPath = path.join(process.cwd(), "session");

    if (fs.existsSync(sessionPath)) {
      fs.rmSync(sessionPath, { recursive: true, force: true });
      console.log("🗑 Session WhatsApp berhasil dihapus");
    }

    sock = null;
    currentQR = null;
    connectionStatus = "disconnected";

    console.log("🔄 Restart WhatsApp socket...");

    await startWhatsapp();

    console.log("✅ WhatsApp berhasil dimulai ulang");
  } catch (error) {
    console.error("❌ Gagal reset session:", error);
  }
};
