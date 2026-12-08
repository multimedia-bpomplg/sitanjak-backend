import User from "../models/User";

export interface PesertaAccountMeta {
  _id: string;
  nim: string;
  nisn: string;
  status: string;
}

export interface PesertaAccountLookup {
  resolveAccount: (p: { user?: unknown; email?: unknown; isTerdaftar?: unknown }) => {
    userMeta: PesertaAccountMeta | undefined;
    isTerdaftar: boolean;
    statusAkun: string;
  };
}

/**
 * Membangun map akun User peserta berdasarkan ID relasi `p.user` dan email
 * agar deteksi kepemilikan & status akun peserta selalu akurat meskipun
 * subdokumen pendaftaran tidak menyimpan field `isTerdaftar`.
 */
export async function buildPesertaAccountLookup(
  pendaftaranList: any[],
  rolePesertaId?: unknown,
): Promise<PesertaAccountLookup> {
  const linkedUserIds = new Set<string>();

  for (const pendaftaran of pendaftaranList || []) {
    for (const p of pendaftaran?.peserta || []) {
      const uid = p?.user ? String(p.user).trim() : "";
      if (uid) linkedUserIds.add(uid);
    }
  }

  const orConditions: any[] = [];
  if (rolePesertaId) {
    orConditions.push({ roles: rolePesertaId });
  }
  if (linkedUserIds.size > 0) {
    orConditions.push({ _id: { $in: Array.from(linkedUserIds) } });
  }

  const byId = new Map<string, PesertaAccountMeta>();
  const byEmail = new Map<string, PesertaAccountMeta>();

  if (orConditions.length > 0) {
    const users = await User.find({ $or: orConditions })
      .select("_id email nim nisn status")
      .lean<any[]>();

    for (const u of users) {
      const meta: PesertaAccountMeta = {
        _id: String(u._id),
        nim: u.nim || "",
        nisn: u.nisn || "",
        status: u.status || "Aktif",
      };
      byId.set(meta._id, meta);

      const emailKey = String(u.email || "")
        .trim()
        .toLowerCase();
      if (emailKey && !byEmail.has(emailKey)) {
        byEmail.set(emailKey, meta);
      }
    }
  }

  return {
    resolveAccount(p) {
      const uid = p?.user ? String(p.user).trim() : "";
      const emailKey = String(p?.email || "")
        .trim()
        .toLowerCase();

      const userMeta =
        (uid ? byId.get(uid) : undefined) ||
        (emailKey ? byEmail.get(emailKey) : undefined);

      const hasAccount = Boolean(userMeta || uid || p?.isTerdaftar);
      return {
        userMeta,
        isTerdaftar: hasAccount,
        statusAkun: userMeta?.status || (hasAccount ? "Aktif" : "Belum Ada Akun"),
      };
    },
  };
}
