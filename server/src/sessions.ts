import { randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.ts';

/**
 * Server-side sessions hold user-supplied credentials (a GitHub token) in memory only. The browser receives an
 * opaque httpOnly, SameSite=Strict cookie; the token itself is never sent back, logged, or persisted.
 */
interface Session {
  githubToken?: string;
  expires: number;
}

const sessions = new Map<string, Session>();
const COOKIE = 'ra_sid';

function sweep() {
  const now = Date.now();
  for (const [k, s] of sessions) if (s.expires < now) sessions.delete(k);
}

export function getSession(req: FastifyRequest): Session | null {
  const id = req.cookies?.[COOKIE];
  if (!id) return null;
  const s = sessions.get(id);
  if (!s || s.expires < Date.now()) return null;
  return s;
}

export function ensureSession(req: FastifyRequest, reply: FastifyReply): Session {
  sweep();
  const existing = getSession(req);
  if (existing) {
    existing.expires = Date.now() + config.sessionTtlMs;
    return existing;
  }
  const id = randomBytes(32).toString('hex');
  const s: Session = { expires: Date.now() + config.sessionTtlMs };
  sessions.set(id, s);
  reply.setCookie(COOKIE, id, { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, path: '/api', maxAge: Math.floor(config.sessionTtlMs / 1000) });
  return s;
}

export function clearGithubToken(req: FastifyRequest) {
  const s = getSession(req);
  if (s) delete s.githubToken;
}

/** Token for cloning: the user's session token, else the server-configured token. */
export function githubTokenFor(req: FastifyRequest): { token?: string; source: 'session' | 'server' | 'none' } {
  const s = getSession(req);
  if (s?.githubToken) return { token: s.githubToken, source: 'session' };
  if (config.githubToken) return { token: config.githubToken, source: 'server' };
  return { source: 'none' };
}
