import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  createRequireSuperAdmin,
  type SuperAdminAuthDeps,
  type SuperAdminRequest,
} from '../middleware/requireSuperAdmin.ts';

export const VPS_SESSION_COOKIE_NAME = 'anova_vps_session';
const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_ACTIVE_SESSIONS = 500;

export interface VpsAdminSession {
  id: string;
  uid: string;
  email: string;
  role: 'super_admin';
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
}

export interface VpsSessionRequest extends SuperAdminRequest {
  vpsSession?: VpsAdminSession;
}

const activeSessions = new Map<string, VpsAdminSession>();

function pruneExpiredSessions(now = Date.now()) {
  for (const [id, sess] of activeSessions.entries()) {
    if (sess.expiresAt <= now) {
      activeSessions.delete(id);
    }
  }
}

export function createVpsAdminSession(
  admin: { uid: string; email?: string | null },
  ttlMs = DEFAULT_SESSION_TTL_MS
): VpsAdminSession {
  pruneExpiredSessions();
  if (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    const oldestKey = activeSessions.keys().next().value;
    if (oldestKey) activeSessions.delete(oldestKey);
  }

  const now = Date.now();
  const session: VpsAdminSession = {
    id: crypto.randomBytes(32).toString('base64url'),
    uid: admin.uid,
    email: admin.email || 'verified-super-admin',
    role: 'super_admin',
    csrfToken: crypto.randomBytes(32).toString('base64url'),
    createdAt: now,
    expiresAt: now + ttlMs,
  };
  activeSessions.set(session.id, session);
  return session;
}

export function getVpsAdminSessionById(sessionId?: string | null): VpsAdminSession | null {
  if (!sessionId || typeof sessionId !== 'string') return null;
  const trimmed = sessionId.trim();
  if (!trimmed) return null;
  const session = activeSessions.get(trimmed);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    activeSessions.delete(trimmed);
    return null;
  }
  return session;
}

export function destroyVpsAdminSession(sessionId?: string | null): boolean {
  if (!sessionId || typeof sessionId !== 'string') return false;
  return activeSessions.delete(sessionId.trim());
}

export function clearAllVpsAdminSessions(): void {
  activeSessions.clear();
}

export function parseCookiesHeader(cookieHeader?: string | string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader || '';
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function extractVpsSessionIdFromRequest(req: Request): string | null {
  const cookies = parseCookiesHeader(req.headers.cookie);
  const raw = cookies[VPS_SESSION_COOKIE_NAME];
  return raw && raw.length >= 16 ? raw : null;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (proto.split(',')[0].trim() === 'https') return true;
  const origin = String(req.headers.origin || '').toLowerCase();
  if (origin.startsWith('https://')) return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if (host && !host.startsWith('localhost') && !host.startsWith('127.0.0.1')) {
    return true;
  }
  return false;
}

export function setVpsSessionCookie(res: Response, sessionId: string, req: Request, maxAgeSec = 3600): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${VPS_SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    'Path=/api/vps',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearVpsSessionCookie(res: Response, req: Request): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${VPS_SESSION_COOKIE_NAME}=`,
    'Path=/api/vps',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifySameOriginHeader(req: Request): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    const originHost = parsedOrigin.host.toLowerCase();
    const expectedHosts = new Set<string>();

    const forwardedHost = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (forwardedHost) expectedHosts.add(forwardedHost);

    const directHost = String(req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (directHost) expectedHosts.add(directHost);

    const configuredAppUrl = (process.env.APP_URL || '').trim();
    if (configuredAppUrl) {
      try {
        expectedHosts.add(new URL(configuredAppUrl).host.toLowerCase());
      } catch {
        // ignore invalid APP_URL
      }
    }

    if (expectedHosts.size === 0) return false;
    return expectedHosts.has(originHost);
  } catch {
    return false;
  }
}

export function verifyCsrfProtection(
  req: Request,
  session?: VpsAdminSession | null,
  options: { requireSessionToken?: boolean } = {}
): { ok: boolean; error?: string } {
  if (!verifySameOriginHeader(req)) {
    return {
      ok: false,
      error: 'CSRF check failed: request Origin does not match application host.',
    };
  }

  const xrw = String(req.headers['x-requested-with'] || '').trim();
  if (!xrw) {
    return {
      ok: false,
      error: 'CSRF check failed: missing X-Requested-With header.',
    };
  }

  const requireToken = options.requireSessionToken ?? Boolean(session);
  if (requireToken) {
    const headerToken = String(req.headers['x-csrf-token'] || '').trim();
    if (!session || !headerToken || !constantTimeStringEqual(headerToken, session.csrfToken)) {
      return {
        ok: false,
        error: 'CSRF check failed: invalid or missing X-CSRF-Token.',
      };
    }
  }

  return { ok: true };
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Authenticates `/api/vps/*` requests via either:
 * 1. An active server-side HttpOnly session cookie (`anova_vps_session`), OR
 * 2. A verified Firebase Super Admin Bearer token (via `requireSuperAdmin`).
 *
 * Enforces CSRF verification on all state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`).
 */
export function createRequireVpsAdminSession(authDeps?: SuperAdminAuthDeps) {
  const bearerGate = createRequireSuperAdmin(authDeps);

  return async function requireVpsAdminSessionMiddleware(
    req: VpsSessionRequest,
    res: Response,
    next: NextFunction
  ) {
    res.setHeader('Cache-Control', 'no-store');

    const cookieSessionId = extractVpsSessionIdFromRequest(req);
    const cookieSession = getVpsAdminSessionById(cookieSessionId);

    const isMutation = MUTATION_METHODS.has(req.method.toUpperCase());

    if (cookieSession) {
      if (isMutation) {
        const csrf = verifyCsrfProtection(req, cookieSession, { requireSessionToken: true });
        if (!csrf.ok) {
          return res.status(403).json({
            success: false,
            error: csrf.error || 'CSRF validation failed.',
            code: 'CSRF_VALIDATION_FAILED',
          });
        }
      }

      req.vpsSession = cookieSession;
      req.superAdmin = {
        uid: cookieSession.uid,
        email: cookieSession.email,
        emailVerified: true,
      };
      return next();
    }

    // If a cookie was sent but expired/invalid (e.g., after logout) and no Bearer token is provided, return 401 cleanly
    const hasBearer =
      typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ');
    if (!hasBearer) {
      if (cookieSessionId) {
        clearVpsSessionCookie(res, req);
      }
      return res.status(401).json({
        success: false,
        error: cookieSessionId
          ? 'Admin VPS session expired or terminated. Please sign in again.'
          : 'Authentication required. Establish a verified Super Admin session.',
        code: cookieSessionId ? 'SESSION_TERMINATED' : 'AUTH_REQUIRED',
      });
    }

    // Fallback to verified Firebase Super Admin Bearer token
    return bearerGate(req, res, (err?: unknown) => {
      if (err) return next(err);
      if (isMutation) {
        const csrf = verifyCsrfProtection(req, null, { requireSessionToken: false });
        if (!csrf.ok) {
          return res.status(403).json({
            success: false,
            error: csrf.error || 'CSRF validation failed.',
            code: 'CSRF_VALIDATION_FAILED',
          });
        }
      }
      return next();
    });
  };
}
