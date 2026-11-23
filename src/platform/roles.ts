import { ROLES, type Role } from "../db/schema";

export { ROLES, type Role };

const rank: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export function hasRole(actual: Role, required: Role): boolean {
  return rank[actual] >= rank[required];
}

/** Roles an inviter may hand out: never owner, never above their own role. */
export function canGrantRole(granter: Role, role: Role): boolean {
  return role !== "owner" && hasRole(granter, "admin") && hasRole(granter, role);
}

/**
 * Whether `actor` may change or remove `target`. Owners manage everyone else;
 * admins manage members and viewers only.
 */
export function canManageMember(actor: Role, target: Role): boolean {
  if (actor === "owner") return target !== "owner";
  if (actor === "admin") return target === "member" || target === "viewer";
  return false;
}
