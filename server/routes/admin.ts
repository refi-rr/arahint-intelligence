import { Router } from 'express';
import { z } from 'zod';
import {
  createPersonalAccessTokenRecord,
  createTenant,
  createUser,
  deleteTenant,
  findTenantById,
  findTenantBySlug,
  findUserByEmail,
  findUserById,
  getDefaultNonAdminMenus,
  listAllTokensWithUsers,
  listTenants,
  listTokensByUser,
  listUsers,
  revokePersonalAccessToken,
  setDefaultNonAdminMenus,
  updateUserAllowedMenus,
  updateUserAllowedModels,
  updateUserRole,
} from '../db/database.ts';
import {
  CONFIGURABLE_NON_ADMIN_MENUS,
  DEFAULT_NON_ADMIN_MENUS,
  resolveEffectiveMenus,
  sanitizeNonAdminMenus,
} from '../lib/accessControl.ts';
import { generatePersonalAccessToken, hashPassword } from '../lib/authCrypto.ts';
import { requireAdmin, requireAuth, toPublicUser } from '../middleware/auth.ts';
import type { NonAdminMenuId, TokenScope } from '../types.ts';

export const adminRouter = Router();

const VALID_SCOPES = [
  'chat:write',
  'knowledge:read',
  'knowledge:write',
  'tools:execute',
  'models:read',
  'admin:provision',
] as const;

const createTenantSchema = z.object({
  name: z.string().trim().min(2, 'Tenant name must be at least 2 characters').max(80),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{1,48}$/, 'Slug must use lowercase letters, numbers, and hyphens')
    .optional(),
  plan: z.enum(['starter', 'pro', 'enterprise']).optional().default('starter'),
  initialUser: z
    .object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().email().max(160),
      password: z.string().min(8).max(128),
      role: z.enum(['admin', 'user']).optional().default('user'),
      allowedModelIds: z.array(z.string().trim().min(1)).optional().default([]),
      allowedMenus: z.array(z.string().trim().min(1)).nullable().optional(),
      generateApiKey: z.boolean().optional().default(false),
      apiKeyName: z.string().trim().min(2).max(64).optional(),
      scopes: z.array(z.enum(VALID_SCOPES)).optional(),
      expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
    })
    .optional(),
});

const createUserSchema = z.object({
  tenantId: z.string().trim().nullable().optional(),
  name: z.string().trim().min(2, 'User name must be at least 2 characters').max(80),
  email: z.string().trim().email('Valid email is required').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: z.enum(['admin', 'user']).optional().default('user'),
  allowedModelIds: z.array(z.string().trim().min(1)).optional().default([]),
  allowedMenus: z.array(z.string().trim().min(1)).nullable().optional(),
  generateApiKey: z.boolean().optional().default(false),
  apiKeyName: z.string().trim().min(2).max(64).optional(),
  scopes: z.array(z.enum(VALID_SCOPES)).optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

const updateModelsSchema = z.object({
  allowedModelIds: z.array(z.string().trim().min(1).max(120)),
});

const updateNonAdminDefaultMenusSchema = z.object({
  menus: z.array(z.string().trim().min(1).max(40)),
});

const updateUserMenusSchema = z.object({
  allowedMenus: z.array(z.string().trim().min(1).max(40)).nullable(),
});

const generateUserKeySchema = z.object({
  name: z.string().trim().min(2, 'Key label is required').max(64),
  scopes: z.array(z.enum(VALID_SCOPES)).min(1, 'Select at least one scope'),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

function sanitizeScopesForRole(scopes: TokenScope[], targetRole: 'admin' | 'user'): TokenScope[] {
  const filtered =
    targetRole === 'admin' ? scopes : scopes.filter((s) => s !== 'admin:provision');
  return filtered.length > 0 ? filtered : ['chat:write', 'models:read'];
}

function slugifyTenant(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return base.length >= 2 ? base : `tenant-${Date.now().toString(36)}`;
}

// Protect ALL admin provisioning routes with Admin role + admin:provision PAT scope
adminRouter.use(requireAuth('admin:provision'), requireAdmin);

// --- Tenants ---
adminRouter.get('/tenants', (_req, res) => {
  res.json({ tenants: listTenants() });
});

adminRouter.post('/tenants', (req, res) => {
  const parsed = createTenantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant payload.' });
    return;
  }

  const slug = parsed.data.slug || slugifyTenant(parsed.data.name);
  if (findTenantBySlug(slug)) {
    res.status(409).json({ error: `Tenant slug "${slug}" is already registered.` });
    return;
  }

  if (parsed.data.initialUser && findUserByEmail(parsed.data.initialUser.email)) {
    res.status(409).json({ error: 'Initial user email is already registered.' });
    return;
  }

  const tenant = createTenant({
    name: parsed.data.name,
    slug,
    plan: parsed.data.plan,
  });

  let createdUser = null;
  let generatedKey: {
    token: Record<string, unknown>;
    plaintext: string;
  } | null = null;

  if (parsed.data.initialUser) {
    const iu = parsed.data.initialUser;
    const userRec = createUser({
      tenantId: tenant.id,
      name: iu.name,
      email: iu.email,
      role: iu.role,
      passwordHash: hashPassword(iu.password),
      allowedModelIds: iu.allowedModelIds,
      allowedMenus:
        iu.allowedMenus === undefined || iu.allowedMenus === null
          ? null
          : sanitizeNonAdminMenus(iu.allowedMenus),
    });
    createdUser = toPublicUser(userRec);

    if (iu.generateApiKey) {
      const requestedScopes = (iu.scopes || [
        'chat:write',
        'models:read',
        'knowledge:read',
        'tools:execute',
      ]) as TokenScope[];
      const finalScopes = sanitizeScopesForRole(requestedScopes, userRec.role);
      const { plaintext, prefix, tokenHash } = generatePersonalAccessToken();
      const expiresAt =
        iu.expiresInDays != null
          ? new Date(Date.now() + iu.expiresInDays * 86400 * 1000).toISOString()
          : null;
      const tokenRec = createPersonalAccessTokenRecord({
        userId: userRec.id,
        name: iu.apiKeyName || `${tenant.name} Initial Key`,
        prefix,
        tokenHash,
        scopes: finalScopes,
        expiresAt,
      });
      generatedKey = {
        token: {
          id: tokenRec.id,
          userId: tokenRec.userId,
          name: tokenRec.name,
          prefix: tokenRec.prefix,
          scopes: tokenRec.scopes,
          expiresAt: tokenRec.expiresAt,
          lastUsedAt: tokenRec.lastUsedAt,
          createdAt: tokenRec.createdAt,
        },
        plaintext,
      };
    }
  }

  res.status(201).json({
    tenant,
    user: createdUser,
    apiKey: generatedKey,
  });
});

adminRouter.delete('/tenants/:id', (req, res) => {
  const tenant = findTenantById(String(req.params.id));
  if (!tenant) {
    res.status(404).json({ error: 'Tenant not found.' });
    return;
  }
  if (tenant.slug === 'default-org') {
    res.status(400).json({ error: 'Default host organization cannot be deleted.' });
    return;
  }
  deleteTenant(tenant.id);
  res.json({ ok: true });
});

// --- Workspace Default Non-Admin Menus ---
adminRouter.get('/settings/non-admin-menus', (_req, res) => {
  res.json({
    menus: getDefaultNonAdminMenus(),
    defaults: [...DEFAULT_NON_ADMIN_MENUS],
    configurable: [...CONFIGURABLE_NON_ADMIN_MENUS],
  });
});

adminRouter.put('/settings/non-admin-menus', (req, res) => {
  const parsed = updateNonAdminDefaultMenusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid menus list.' });
    return;
  }
  const menus = setDefaultNonAdminMenus(parsed.data.menus);
  res.json({ menus });
});

// --- Users & Per-User Model/Menu ACL ---
adminRouter.get('/users', (_req, res) => {
  const allTokens = listAllTokensWithUsers();
  const tokensByUser = new Map<string, number>();
  for (const t of allTokens) {
    tokensByUser.set(t.userId, (tokensByUser.get(t.userId) || 0) + 1);
  }
  const defaultNonAdminMenus = getDefaultNonAdminMenus();

  const users = listUsers().map((u) => ({
    id: u.id,
    tenantId: u.tenantId,
    tenantName: u.tenantName,
    name: u.name,
    email: u.email,
    role: u.role,
    allowedModelIds: u.allowedModelIds,
    allowedMenus: resolveEffectiveMenus({
      role: u.role,
      customAllowedMenus: u.allowedMenus,
      defaultNonAdminMenus,
    }),
    customAllowedMenus: u.role === 'admin' ? null : (u.allowedMenus ?? null),
    apiKeyCount: tokensByUser.get(u.id) || 0,
    createdAt: u.createdAt,
  }));

  res.json({ users });
});

adminRouter.post('/users', (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid user payload.' });
    return;
  }

  if (findUserByEmail(parsed.data.email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  let tenantId = parsed.data.tenantId ?? null;
  if (tenantId) {
    const tenant = findTenantById(tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Specified tenant does not exist.' });
      return;
    }
  } else {
    const defaultTenant = findTenantBySlug('default-org');
    tenantId = defaultTenant?.id ?? null;
  }

  const userRec = createUser({
    tenantId,
    name: parsed.data.name,
    email: parsed.data.email,
    role: parsed.data.role,
    passwordHash: hashPassword(parsed.data.password),
    allowedModelIds: parsed.data.allowedModelIds,
    allowedMenus:
      parsed.data.allowedMenus === undefined || parsed.data.allowedMenus === null
        ? null
        : sanitizeNonAdminMenus(parsed.data.allowedMenus),
  });

  let generatedKey: { token: Record<string, unknown>; plaintext: string } | null = null;
  if (parsed.data.generateApiKey) {
    const requestedScopes = (parsed.data.scopes || [
      'chat:write',
      'models:read',
      'knowledge:read',
      'tools:execute',
    ]) as TokenScope[];
    const finalScopes = sanitizeScopesForRole(requestedScopes, userRec.role);
    const { plaintext, prefix, tokenHash } = generatePersonalAccessToken();
    const expiresAt =
      parsed.data.expiresInDays != null
        ? new Date(Date.now() + parsed.data.expiresInDays * 86400 * 1000).toISOString()
        : null;
    const tokenRec = createPersonalAccessTokenRecord({
      userId: userRec.id,
      name: parsed.data.apiKeyName || `${userRec.name} API Key`,
      prefix,
      tokenHash,
      scopes: finalScopes,
      expiresAt,
    });
    generatedKey = {
      token: {
        id: tokenRec.id,
        userId: tokenRec.userId,
        name: tokenRec.name,
        prefix: tokenRec.prefix,
        scopes: tokenRec.scopes,
        expiresAt: tokenRec.expiresAt,
        lastUsedAt: tokenRec.lastUsedAt,
        createdAt: tokenRec.createdAt,
      },
      plaintext,
    };
  }

  res.status(201).json({
    user: toPublicUser(userRec),
    apiKey: generatedKey,
  });
});

adminRouter.patch('/users/:id/models', (req, res) => {
  const parsed = updateModelsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid allowed models list.' });
    return;
  }
  const updated = updateUserAllowedModels(String(req.params.id), parsed.data.allowedModelIds);
  if (!updated) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  res.json({ user: toPublicUser(updated) });
});

adminRouter.patch('/users/:id/menus', (req, res) => {
  const parsed = updateUserMenusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid allowed menus list.' });
    return;
  }
  const normalized: NonAdminMenuId[] | null =
    parsed.data.allowedMenus === null ? null : sanitizeNonAdminMenus(parsed.data.allowedMenus);
  const updated = updateUserAllowedMenus(String(req.params.id), normalized);
  if (!updated) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  res.json({ user: toPublicUser(updated) });
});

adminRouter.patch('/users/:id/role', (req, res) => {
  const parsed = z.object({ role: z.enum(['admin', 'user']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Role must be admin or user.' });
    return;
  }
  const targetId = String(req.params.id);
  if (targetId === req.auth!.user.id && parsed.data.role !== 'admin') {
    res.status(400).json({ error: 'You cannot demote your own admin account.' });
    return;
  }
  const ok = updateUserRole(targetId, parsed.data.role);
  if (!ok) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  res.json({ ok: true });
});

// --- Admin-only User API Key Management ---
adminRouter.get('/users/:id/api-keys', (req, res) => {
  const user = findUserById(String(req.params.id));
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const tokens = listTokensByUser(user.id).map((t) => ({
    id: t.id,
    userId: t.userId,
    name: t.name,
    prefix: t.prefix,
    scopes: t.scopes,
    expiresAt: t.expiresAt,
    lastUsedAt: t.lastUsedAt,
    createdAt: t.createdAt,
  }));
  res.json({ tokens });
});

adminRouter.post('/users/:id/api-key', (req, res) => {
  const user = findUserById(String(req.params.id));
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const parsed = generateUserKeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid API key payload.' });
    return;
  }

  const finalScopes = sanitizeScopesForRole(parsed.data.scopes as TokenScope[], user.role);
  const { plaintext, prefix, tokenHash } = generatePersonalAccessToken();
  const expiresAt =
    parsed.data.expiresInDays != null
      ? new Date(Date.now() + parsed.data.expiresInDays * 86400 * 1000).toISOString()
      : null;

  const rec = createPersonalAccessTokenRecord({
    userId: user.id,
    name: parsed.data.name,
    prefix,
    tokenHash,
    scopes: finalScopes,
    expiresAt,
  });

  res.status(201).json({
    token: {
      id: rec.id,
      userId: rec.userId,
      userName: user.name,
      userEmail: user.email,
      name: rec.name,
      prefix: rec.prefix,
      scopes: rec.scopes,
      expiresAt: rec.expiresAt,
      lastUsedAt: rec.lastUsedAt,
      createdAt: rec.createdAt,
    },
    plaintext,
  });
});

adminRouter.delete('/users/:id/api-key/:tokenId', (req, res) => {
  const ok = revokePersonalAccessToken(String(req.params.tokenId), String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'API key not found for this user.' });
    return;
  }
  res.json({ ok: true });
});
