import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export interface DeveloperRequest extends Request {
  developer?: {
    email: string;
    scope: string;
    isDeveloper: boolean;
  };
}

export const DEVELOPER_TOKEN_AUDIENCE = "sitanjak-dev-panel";
export const DEVELOPER_TOKEN_ISSUER = "sitanjak-dev-auth";
export const DEVELOPER_TOKEN_SCOPE = "sitanjak_developer";

export function getDeveloperJwtSecret(): string {
  return (
    process.env.DEVELOPER_JWT_SECRET?.trim() ||
    `${process.env.JWT_SECRET || ""}::dev-panel`
  );
}

/**
 * Guard ketat khusus halaman/API Developer (`/api/dev-panel/*`).
 * Hanya menerima JWT yang ditandatangani oleh endpoint login Developer,
 * memiliki klaim `isDeveloper: true` + `scope === DEVELOPER_TOKEN_SCOPE`,
 * serta (jika `DEVELOPER_EMAIL` diset di `.env`) cocok dengan email developer.
 */
export const developerGuard = (
  req: DeveloperRequest,
  res: Response,
  next: NextFunction,
) => {
  const configuredKey = (process.env.DEVELOPER_ACCESS_KEY || "").trim();
  if (!configuredKey) {
    return res.status(503).json({
      message:
        "Akses Developer belum dikonfigurasi di server (.env DEVELOPER_ACCESS_KEY).",
    });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      message: "Unauthorized - Token developer tidak ditemukan",
    });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({
      message: "Unauthorized - Token developer kosong",
    });
  }

  try {
    const decoded: any = jwt.verify(token, getDeveloperJwtSecret(), {
      audience: DEVELOPER_TOKEN_AUDIENCE,
      issuer: DEVELOPER_TOKEN_ISSUER,
    });

    if (
      !decoded?.isDeveloper ||
      decoded?.scope !== DEVELOPER_TOKEN_SCOPE ||
      !decoded?.email
    ) {
      return res.status(403).json({
        message: "Forbidden - Sesi bukan merupakan akses Developer",
      });
    }

    const configuredEmail = (process.env.DEVELOPER_EMAIL || "")
      .trim()
      .toLowerCase();
    const tokenEmail = String(decoded.email).trim().toLowerCase();
    if (configuredEmail && tokenEmail !== configuredEmail) {
      return res.status(403).json({
        message: "Forbidden - Email tidak terdaftar sebagai Developer",
      });
    }

    req.developer = {
      email: tokenEmail,
      scope: decoded.scope,
      isDeveloper: true,
    };

    return next();
  } catch {
    return res.status(401).json({
      message: "Sesi Developer tidak valid atau telah berakhir",
    });
  }
};
