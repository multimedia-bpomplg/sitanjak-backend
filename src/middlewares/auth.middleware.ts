import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import User from "../models/User";
import { getNormalizedRoles, resolveUserUnitFormasi } from "../utils/roleScope";

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    roles: string[];
    isSuperAccess: boolean;
    unitFormasi: string;
    tokenExp?: number;
  };
}

export const authMiddleware = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({ message: "Token tidak ditemukan" });
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded: any = jwt.verify(token, process.env.JWT_SECRET as string);

    const user = await User.findById(decoded.id).populate("roles");

    if (!user) {
      return res.status(401).json({ message: "User tidak ditemukan" });
    }

    // 🔒 AUTO LOGOUT JIKA PASSWORD BERUBAH
    if (user.passwordChangedAt) {
      const pwdChangedTime = Math.floor(
        new Date(user.passwordChangedAt).getTime() / 1000,
      );

      if (decoded.iat < pwdChangedTime) {
        return res.status(401).json({
          message: "Password telah diganti, silakan login ulang",
        });
      }
    }

    // ✅ AMBIL isSuperAccess & unitFormasi DARI DATABASE
    const rawRoles = Array.isArray(user.roles) ? user.roles : [];
    const normalizedRoles = getNormalizedRoles({ roles: rawRoles });
    const unitFormasi = resolveUserUnitFormasi({
      roles: rawRoles,
      unitFormasi: (user as any).unitFormasi,
    });

    req.user = {
      id: user._id.toString(),
      email: user.email,
      roles: normalizedRoles,
      isSuperAccess: user.isSuperAccess || false,
      unitFormasi,
      tokenExp: typeof decoded.exp === "number" ? decoded.exp : undefined,
    };

    next();
  } catch {
    return res.status(401).json({ message: "Token tidak valid" });
  }
};
