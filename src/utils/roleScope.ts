import {
  FUNGSI_PENGUJIAN_KEY,
  isExcludedAdminUnitFormasi,
} from "./unitScope";

/**
 * Resolves effective data visibility scope for endpoints shared between
 * mentor, admin_unit, admin, and superadmin views without leaking cross-role data
 * when a single account holds multiple roles (e.g. superadmin + mentor or admin + admin_unit).
 */
export function getNormalizedRoles(
  user: { roles?: unknown[] } | undefined,
): string[] {
  if (!Array.isArray(user?.roles)) return [];
  const raw = user.roles
    .map((r: unknown) =>
      typeof r === "string"
        ? r
        : r && typeof r === "object" && "name" in r
          ? String((r as { name?: unknown }).name || "")
          : "",
    )
    .filter(Boolean);

  // Kompatibilitas mundur: role lama "admin_pengujian" dipetakan menjadi "admin_unit"
  const mapped = raw.map((name) =>
    name === "admin_pengujian" ? "admin_unit" : name,
  );
  return Array.from(new Set(mapped));
}

export function resolveUserUnitFormasi(
  user: { roles?: unknown[]; unitFormasi?: unknown } | undefined,
): string {
  const unit = String(user?.unitFormasi || "").trim();
  if (unit && !isExcludedAdminUnitFormasi(unit)) {
    return unit;
  }

  // Fallback kompatibilitas mundur jika user masih memegang role lama admin_pengujian tanpa field unitFormasi
  const rawRoles = Array.isArray(user?.roles)
    ? user.roles.map((r: unknown) =>
        typeof r === "string"
          ? r
          : r && typeof r === "object" && "name" in r
            ? String((r as { name?: unknown }).name || "")
            : "",
      )
    : [];
  if (rawRoles.includes("admin_pengujian") && !unit) {
    return FUNGSI_PENGUJIAN_KEY;
  }

  return "";
}

export function resolveManageScope(
  user: { roles?: unknown[]; unitFormasi?: unknown } | undefined,
  requestedScopeRaw?: unknown,
): {
  roles: string[];
  unitFormasi: string;
  isAdminOrSuperadmin: boolean;
  isAdminUnitOnly: boolean;
  isMentorOnly: boolean;
  unauthorizedMentorScope: boolean;
  unauthorizedUnitScope: boolean;
} {
  const roles = getNormalizedRoles(user);
  const unitFormasi = resolveUserUnitFormasi(user);
  const requestedScope = String(requestedScopeRaw || "")
    .trim()
    .toLowerCase();
  const hasAdmin = roles.includes("admin") || roles.includes("superadmin");
  const hasAdminUnit = roles.includes("admin_unit") && Boolean(unitFormasi);
  const hasMentor = roles.includes("mentor");

  if (requestedScope === "mentor") {
    return {
      roles,
      unitFormasi,
      isAdminOrSuperadmin: false,
      isAdminUnitOnly: false,
      isMentorOnly: hasMentor,
      unauthorizedMentorScope: !hasMentor,
      unauthorizedUnitScope: false,
    };
  }

  if (
    requestedScope === "admin_unit" ||
    requestedScope === "admin_pengujian"
  ) {
    return {
      roles,
      unitFormasi,
      isAdminOrSuperadmin: false,
      isAdminUnitOnly: hasAdminUnit,
      isMentorOnly: false,
      unauthorizedMentorScope: false,
      unauthorizedUnitScope: !hasAdminUnit,
    };
  }

  return {
    roles,
    unitFormasi,
    isAdminOrSuperadmin: hasAdmin,
    isAdminUnitOnly: !hasAdmin && hasAdminUnit,
    isMentorOnly: !hasAdmin && !hasAdminUnit && hasMentor,
    unauthorizedMentorScope: false,
    unauthorizedUnitScope: false,
  };
}
