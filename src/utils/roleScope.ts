/**
 * Resolves effective data visibility scope for endpoints shared between
 * mentor, admin_pengujian, admin, and superadmin views without leaking cross-role data
 * when a single account holds multiple roles (e.g. superadmin + mentor or admin + admin_pengujian).
 */
export function getNormalizedRoles(
  user: { roles?: unknown[] } | undefined,
): string[] {
  if (!Array.isArray(user?.roles)) return [];
  return user.roles
    .map((r: unknown) =>
      typeof r === "string"
        ? r
        : r && typeof r === "object" && "name" in r
          ? String((r as { name?: unknown }).name || "")
          : "",
    )
    .filter(Boolean);
}

export function resolveManageScope(
  user: { roles?: unknown[] } | undefined,
  requestedScopeRaw?: unknown,
): {
  roles: string[];
  isAdminOrSuperadmin: boolean;
  isAdminPengujianOnly: boolean;
  isMentorOnly: boolean;
  unauthorizedMentorScope: boolean;
  unauthorizedPengujianScope: boolean;
} {
  const roles = getNormalizedRoles(user);
  const requestedScope = String(requestedScopeRaw || "")
    .trim()
    .toLowerCase();
  const hasAdmin = roles.includes("admin") || roles.includes("superadmin");
  const hasAdminPengujian = roles.includes("admin_pengujian");
  const hasMentor = roles.includes("mentor");

  if (requestedScope === "mentor") {
    return {
      roles,
      isAdminOrSuperadmin: false,
      isAdminPengujianOnly: false,
      isMentorOnly: hasMentor,
      unauthorizedMentorScope: !hasMentor,
      unauthorizedPengujianScope: false,
    };
  }

  if (requestedScope === "admin_pengujian") {
    return {
      roles,
      isAdminOrSuperadmin: false,
      isAdminPengujianOnly: hasAdminPengujian,
      isMentorOnly: false,
      unauthorizedMentorScope: false,
      unauthorizedPengujianScope: !hasAdminPengujian,
    };
  }

  return {
    roles,
    isAdminOrSuperadmin: hasAdmin,
    isAdminPengujianOnly: !hasAdmin && hasAdminPengujian,
    isMentorOnly: !hasAdmin && !hasAdminPengujian && hasMentor,
    unauthorizedMentorScope: false,
    unauthorizedPengujianScope: false,
  };
}
