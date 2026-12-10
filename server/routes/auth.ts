import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config.ts';
import {
  countUsers,
  createUser,
  findUserByEmail,
  listUsers,
  updateUserRole,
} from '../db/database.ts';
import { hashPassword, signSessionToken, verifyPassword } from '../lib/authCrypto.ts';
import {
  requireAdmin,
  requireAuth,
  SESSION_COOKIE_NAME,
  toPublicUser,
} from '../middleware/auth.ts';
import { hasGeminiServerKey } from '../services/gemini.ts';

export const authRouter = Router();

const setupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().email('Valid email address is required').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  bootstrapPasscode: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email address is required'),
  password: z.string().min(1, 'Password is required'),
});

function timingSafeCompareString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || proto.split(',')[0]?.trim() === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(req),
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 7,
  });
}

function clearSessionCookie(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(req),
    path: '/',
  });
}

function handleSignIn(req: Request, res: Response): void {
  if (countUsers() === 0) {
    res.status(409).json({
      error: 'Workspace has no admin account yet. Please complete Initial Admin Account setup first.',
      needsSetup: true,
    });
    return;
  }

  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid login credentials.' });
    return;
  }

  const user = findUserByEmail(parsed.data.email);
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    res.status(401).json({ error: 'Incorrect email or password.' });
    return;
  }

  const token = signSessionToken(
    { sub: user.id, email: user.email, role: user.role },
    config.authSecret
  );
  setSessionCookie(req, res, token);

  const publicUser = toPublicUser(user);
  res.json({
    token,
    token_type: 'Bearer',
    id: publicUser.id,
    email: publicUser.email,
    name: publicUser.name,
    role: publicUser.role,
    user: publicUser,
  });
}

authRouter.get('/status', (_req, res) => {
  res.json({
    needsSetup: countUsers() === 0,
    requiresBootstrapPasscode: Boolean(config.adminBootstrapPasscode),
    geminiConfigured: hasGeminiServerKey(),
    publicRegistrationEnabled: false,
  });
});

authRouter.post('/setup', (req, res) => {
  if (countUsers() > 0) {
    res.status(403).json({ error: 'Host workspace is already initialized. Please sign in.' });
    return;
  }

  const parsed = setupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup input.' });
    return;
  }

  if (config.adminBootstrapPasscode) {
    const provided = parsed.data.bootstrapPasscode?.trim() || '';
    if (!timingSafeCompareString(provided, config.adminBootstrapPasscode)) {
      res.status(403).json({ error: 'Invalid host admin bootstrap passcode.' });
      return;
    }
  }

  const passwordHash = hashPassword(parsed.data.password);
  const user = createUser({
    name: parsed.data.name,
    email: parsed.data.email,
    role: 'admin',
    passwordHash,
    bootstrapWorkspace: true,
  });

  const token = signSessionToken(
    { sub: user.id, email: user.email, role: user.role },
    config.authSecret
  );
  setSessionCookie(req, res, token);

  res.status(201).json({
    token,
    user: toPublicUser(user),
  });
});

// Public self-registration is disabled: Admins provision all tenants and users
authRouter.post('/register', (_req, res) => {
  res.status(403).json({
    error: 'Self-registration is disabled. Contact your Host Administrator to provision your account.',
  });
});

authRouter.post('/login', handleSignIn);
// OpenWebUI-compatible sign-in alias (/api/v1/auths/signin)
authRouter.post('/signin', handleSignIn);

authRouter.post('/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

authRouter.post('/signout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth(), (req, res) => {
  res.json({
    user: req.auth!.user,
    authType: req.auth!.authType,
    scopes: req.auth!.scopes,
  });
});

authRouter.get('/users', requireAuth(), requireAdmin, (_req, res) => {
  const users = listUsers().map((u) => ({
    id: u.id,
    tenantId: u.tenantId,
    tenantName: u.tenantName,
    name: u.name,
    email: u.email,
    role: u.role,
    allowedModelIds: u.allowedModelIds,
    createdAt: u.createdAt,
  }));
  res.json({ users });
});

authRouter.patch('/users/:id/role', requireAuth(), requireAdmin, (req, res) => {
  const roleSchema = z.object({ role: z.enum(['admin', 'user']) });
  const parsed = roleSchema.safeParse(req.body);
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
