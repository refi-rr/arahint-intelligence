import type { NonAdminMenuId, UserRole, WorkspaceSection } from '../types.ts';

export const ALL_WORKSPACE_SECTIONS: readonly WorkspaceSection[] = [
  'chat',
  'workflows',
  'datasources',
  'models',
  'knowledge',
  'tools',
  'extensions',
  'governance',
  'observability',
  'connections',
  'tokens',
  'deployment',
] as const;

export const CONFIGURABLE_NON_ADMIN_MENUS: readonly NonAdminMenuId[] = [
  'chat',
  'workflows',
  'models',
  'extensions',
  'governance',
  'tokens',
  'datasources',
  'knowledge',
  'tools',
] as const;

export const DEFAULT_NON_ADMIN_MENUS: readonly NonAdminMenuId[] = [
  'chat',
  'workflows',
  'models',
  'extensions',
  'governance',
  'tokens',
] as const;

const CONFIGURABLE_SET = new Set<string>(CONFIGURABLE_NON_ADMIN_MENUS);

/**
 * Keeps only valid configurable non-admin menu IDs in canonical order,
 * stripping admin-only sections and unknown values.
 */
export function sanitizeNonAdminMenus(input: unknown): NonAdminMenuId[] {
  if (!Array.isArray(input)) return [...DEFAULT_NON_ADMIN_MENUS];
  const allowed = new Set<NonAdminMenuId>();
  for (const raw of input) {
    if (typeof raw === 'string' && CONFIGURABLE_SET.has(raw)) {
      allowed.add(raw as NonAdminMenuId);
    }
  }
  return CONFIGURABLE_NON_ADMIN_MENUS.filter((id) => allowed.has(id));
}

/**
 * Resolves the effective workspace menus for a user.
 * - Admins always have access to all workspace sections.
 * - Non-admins use their per-user override when set (non-null), otherwise the workspace default.
 */
export function resolveEffectiveMenus(params: {
  role: UserRole;
  customAllowedMenus: NonAdminMenuId[] | null | undefined;
  defaultNonAdminMenus: NonAdminMenuId[] | null | undefined;
}): WorkspaceSection[] {
  if (params.role === 'admin') {
    return [...ALL_WORKSPACE_SECTIONS];
  }
  if (Array.isArray(params.customAllowedMenus)) {
    return sanitizeNonAdminMenus(params.customAllowedMenus);
  }
  if (Array.isArray(params.defaultNonAdminMenus)) {
    return sanitizeNonAdminMenus(params.defaultNonAdminMenus);
  }
  return [...DEFAULT_NON_ADMIN_MENUS];
}

export function hasMenuAccess(
  user: { role: UserRole; allowedMenus?: WorkspaceSection[] },
  menuId: NonAdminMenuId
): boolean {
  if (user.role === 'admin') return true;
  if (!Array.isArray(user.allowedMenus)) {
    return (DEFAULT_NON_ADMIN_MENUS as readonly string[]).includes(menuId);
  }
  return user.allowedMenus.includes(menuId);
}

/**
 * Strict per-user automation ownership rule:
 * Only the user who created/owns the automation can see, run, edit, delete, or view its logs.
 * Neither admins nor other users in the same tenant may access another user's automations.
 */
export function canOwnerAccessWorkflow(
  userId: string | null | undefined,
  workflow: { ownerId: string } | null | undefined
): boolean {
  if (!userId || !workflow || !workflow.ownerId) return false;
  return workflow.ownerId === userId;
}
