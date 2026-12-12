import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.ts';
import {
  findTenantById,
  findTokenByHash,
  findUserById,
  getDefaultNonAdminMenus,
  touchTokenLastUsed,
} from '../db/database.ts';
import { hasMenuAccess, resolveEffectiveMenus } from '../lib/accessControl.ts';
import { hashPersonalAccessToken, verifySessionToken } from '../lib/authCrypto.ts';
import type { NonAdminMenuId, PublicUser, TokenScope, UserRecord } from '../types.ts';

export interface AuthContext {
  user: PublicUser;
  authType: 'session' | 'pat';
  scopes: TokenScope[] | ['*'];
  tokenId?: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function toPublicUser(user: UserRecord): PublicUser {
  const tenant = user.tenantId ? findTenantById(user.tenantId) : null;
  const defaultNonAdminMenus = user.role === 'admin' ? null : getDefaultNonAdminMenus();
  const allowedMenus = resolveEffectiveMenus({
    role: user.role,
    customAllowedMenus: user.allowedMenus,
    defaultNonAdminMenus,
  });
  return {
    id: user.id,
    tenantId: user.tenantId,
    tenantName: tenant?.name,
    name: user.name,
    email: user.email,
    role: user.role,
    allowedModelIds: user.allowedModelIds,
    allowedMenus,
    customAllowedMenus: user.role === 'admin' ? null : (user.allowedMenus ?? null),
    createdAt: user.createdAt,
  };
}

export const SESSION_COOKIE_NAME = 'arahint_session';

function extractCookieValue(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return '';
}

export function requireAuth(requiredScope?: TokenScope) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';
    const cookieToken = extractCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
    const token = bearerToken || cookieToken;

    if (!token) {
      res.status(401).json({ error: 'Authentication required. Provide a Bearer token.' });
      return;
    }

    // 1. Personal Access Token (odk_...)
    if (token.startsWith('odk_')) {
      const tokenHash = hashPersonalAccessToken(token);
      const record = findTokenByHash(tokenHash);
      if (!record) {
        res.status(401).json({ error: 'Invalid or revoked API key.' });
        return;
      }
      if (record.expiresAt && new Date(record.expiresAt).getTime() < Date.now()) {
        res.status(401).json({ error: 'API key has expired.' });
        return;
      }
      if (requiredScope && !record.scopes.includes(requiredScope)) {
        res.status(403).json({
          error: `API key is missing required scope: ${requiredScope}`,
        });
        return;
      }
      const user = findUserById(record.userId);
      if (!user) {
        res.status(401).json({ error: 'API key owner no longer exists.' });
        return;
      }
      touchTokenLastUsed(record.id);
      req.auth = {
        user: toPublicUser(user),
        authType: 'pat',
        scopes: record.scopes,
        tokenId: record.id,
      };
      next();
      return;
    }

    // 2. Signed Session Token
    const payload = verifySessionToken(token, config.authSecret);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return;
    }

    const user = findUserById(payload.sub);
    if (!user) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }

    req.auth = {
      user: toPublicUser(user),
      authType: 'session',
      scopes: ['*'],
    };
    next();
  };
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}

export function requireMenuAccess(menuId: NonAdminMenuId) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!hasMenuAccess(req.auth.user, menuId)) {
      res.status(403).json({
        error: `Menu "${menuId}" is disabled for your account by your workspace administrator.`,
      });
      return;
    }
    next();
  };
}
