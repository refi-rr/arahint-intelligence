import { Router } from 'express';
import { z } from 'zod';
import {
  createPersonalAccessTokenRecord,
  findUserById,
  listAllTokensWithUsers,
  listTokensByUser,
  revokePersonalAccessToken,
} from '../db/database.ts';
import { generatePersonalAccessToken } from '../lib/authCrypto.ts';
import { requireAdmin, requireAuth, requireMenuAccess } from '../middleware/auth.ts';
import type { TokenScope } from '../types.ts';

export const tokensRouter = Router();
tokensRouter.use(requireAuth(), requireMenuAccess('tokens'));

const VALID_SCOPES = [
  'chat:write',
  'knowledge:read',
  'knowledge:write',
  'tools:execute',
  'models:read',
  'admin:provision',
] as const;

const createTokenSchema = z.object({
  userId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(2, 'Token label is required').max(64),
  scopes: z.array(z.enum(VALID_SCOPES)).min(1, 'Select at least one permission scope'),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

// Non-admin users can view their own admin-issued tokens (read-only); admins can view all workspace tokens
tokensRouter.get('/', requireAuth(), (req, res) => {
  const showAll = req.auth!.user.role === 'admin' && req.query.all !== '0';
  if (showAll) {
    const tokens = listAllTokensWithUsers().map((t) => ({
      id: t.id,
      userId: t.userId,
      userName: t.userName,
      userEmail: t.userEmail,
      userRole: t.userRole,
      name: t.name,
      prefix: t.prefix,
      scopes: t.scopes,
      expiresAt: t.expiresAt,
      lastUsedAt: t.lastUsedAt,
      createdAt: t.createdAt,
    }));
    res.json({ tokens });
    return;
  }

  const tokens = listTokensByUser(req.auth!.user.id).map((t) => ({
    id: t.id,
    userId: t.userId,
    userName: req.auth!.user.name,
    userEmail: req.auth!.user.email,
    userRole: req.auth!.user.role,
    name: t.name,
    prefix: t.prefix,
    scopes: t.scopes,
    expiresAt: t.expiresAt,
    lastUsedAt: t.lastUsedAt,
    createdAt: t.createdAt,
  }));
  res.json({ tokens });
});

// Admin-only: Generate API key for self or any target user (non-admin receives 403)
tokensRouter.post('/', requireAuth('admin:provision'), requireAdmin, (req, res) => {
  const parsed = createTokenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid token payload.' });
    return;
  }

  const targetUserId = parsed.data.userId || req.auth!.user.id;
  const targetUser = findUserById(targetUserId);
  if (!targetUser) {
    res.status(404).json({ error: 'Target user not found.' });
    return;
  }

  const requestedScopes = parsed.data.scopes as TokenScope[];
  const finalScopes =
    targetUser.role === 'admin'
      ? requestedScopes
      : requestedScopes.filter((s) => s !== 'admin:provision');

  if (finalScopes.length === 0) {
    res.status(400).json({ error: 'Non-admin users cannot be assigned admin:provision scope.' });
    return;
  }

  const { plaintext, prefix, tokenHash } = generatePersonalAccessToken();
  const expiresAt =
    parsed.data.expiresInDays != null
      ? new Date(Date.now() + parsed.data.expiresInDays * 86400 * 1000).toISOString()
      : null;

  const rec = createPersonalAccessTokenRecord({
    userId: targetUser.id,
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
      userName: targetUser.name,
      userEmail: targetUser.email,
      userRole: targetUser.role,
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

// Admin-only: Revoke any API key (non-admin receives 403)
tokensRouter.delete('/:id', requireAuth('admin:provision'), requireAdmin, (req, res) => {
  const ok = revokePersonalAccessToken(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Token not found.' });
    return;
  }
  res.json({ ok: true });
});
