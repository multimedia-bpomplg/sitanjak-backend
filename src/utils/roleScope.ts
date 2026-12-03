/**
 * Resolves effective data visibility scope for endpoints shared between
 * mentor, admin, and superadmin views without leaking cross-role data
 * when a single account holds multiple roles (e.g. superadmin + mentor).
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
  isMentorOnly: boolean;
  unauthorizedMentorScope: boolean;
} {
  const roles = getNormalizedRoles(user);
  const requestedScope = String(requestedScopeRaw || "")
    .trim()
    .toLowerCase();
  const hasAdmin = roles.includes("admin") || roles.includes("superadmin");
  const hasMentor = roles.includes("mentor");

  if (requestedScope === "mentor") {
    return {
      roles,
      isAdminOrSuperadmin: false,
      isMentorOnly: hasMentor,
      unauthorizedMentorScope: !hasMentor,
    };
  }

  return {
    roles,
    isAdminOrSuperadmin: hasAdmin,
    isMentorOnly: !hasAdmin && hasMentor,
    unauthorizedMentorScope: false,
  };
}
