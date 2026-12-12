// Session tokens and password checks, free of Next.js imports so they can be unit-tested.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const mac = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url');

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `<payload>.<hmac>`; the payload carries only an expiry (there is one operator role). */
export function signSession(secret: string, now: number, ttlMs = SESSION_TTL_MS): string {
  const body = b64(JSON.stringify({ exp: now + ttlMs }));
  return `${body}.${mac(body, secret)}`;
}

export function verifySession(token: string | undefined, secret: string, now: number): boolean {
  if (!token) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const body = token.slice(0, dot);
  if (!safeEqual(token.slice(dot + 1), mac(body, secret))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(body, 'base64url').toString()) as { exp?: unknown };
    return typeof exp === 'number' && exp > now;
  } catch {
    return false;
  }
}

/** Compares against DASHBOARD_PASSWORD_SHA256 (hex) when set, else DASHBOARD_PASSWORD; constant time. */
export function checkPassword(given: string, cfg: { passwordSha256?: string; password?: string }): boolean {
  const digest = createHash('sha256').update(given).digest('hex');
  if (cfg.passwordSha256) return safeEqual(digest, cfg.passwordSha256.toLowerCase());
  if (cfg.password) return safeEqual(digest, createHash('sha256').update(cfg.password).digest('hex'));
  return false;
}

/** Fixed-window limiter for login attempts, per client address. */
export class AttemptLimiter {
  private readonly hits = new Map<string, { n: number; until: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Records an attempt; false when the client is over the limit. */
  allow(key: string, now: number): boolean {
    const h = this.hits.get(key);
    if (!h || h.until <= now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      if (this.hits.size > 10_000) this.prune(now);
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }

  private prune(now: number): void {
    for (const [k, v] of this.hits) if (v.until <= now) this.hits.delete(k);
  }
}
