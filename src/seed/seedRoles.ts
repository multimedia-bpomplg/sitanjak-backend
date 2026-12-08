import dotenv from "dotenv";
dotenv.config();
import { connectDB } from "../config/database";
import Role from "../models/Role";
import User from "../models/User";
import { FUNGSI_PENGUJIAN_KEY } from "../utils/unitScope";

const run = async () => {
  await connectDB();

  const roles = ["superadmin", "admin", "admin_unit", "mentor", "peserta"];

  for (const name of roles) {
    const exists = await Role.findOne({ name });
    if (!exists) {
      await Role.create({ name, description: `${name} role` });
      console.log(`Role ${name} dibuat`);
    }
  }

  // Migrasi akun lama admin_pengujian -> admin_unit (Fungsi Pengujian)
  const legacyRole = await Role.findOne({ name: "admin_pengujian" });
  const unitRole = await Role.findOne({ name: "admin_unit" });

  if (legacyRole && unitRole) {
    const legacyUsers = await User.find({ roles: legacyRole._id });
    for (const u of legacyUsers) {
      const roleIds = Array.isArray(u.roles) ? u.roles.map(String) : [];
      const nextIds = Array.from(
        new Set(
          roleIds
            .filter((id: string) => id !== String(legacyRole._id))
            .concat(String(unitRole._id)),
        ),
      );
      u.roles = nextIds as any;
      if (!u.unitFormasi) {
        u.unitFormasi = FUNGSI_PENGUJIAN_KEY;
      }
      await u.save();
      console.log(
        `Migrasi akun ${u.email}: admin_pengujian -> admin_unit (${u.unitFormasi})`,
      );
    }
  }

  process.exit(0);
};

run();
