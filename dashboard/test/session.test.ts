import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../lib/config';
import {
  AttemptLimiter,
  SESSION_TTL_MS,
  checkPassword,
  signSession,
  verifySession,
} from '../lib/session-core';

const SECRET = 'k'.repeat(40);

describe('dashboard sessions', () => {
  it('accepts its own tokens until they expire', () => {
    const t = signSession(SECRET, 1_000);
    expect(verifySession(t, SECRET, 1_000 + SESSION_TTL_MS - 1)).toBe(true);
    expect(verifySession(t, SECRET, 1_000 + SESSION_TTL_MS)).toBe(false);
  });

  it('rejects tampered, foreign, malformed and missing tokens', () => {
    const t = signSession(SECRET, 0);
    const [body, sig] = t.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ exp: 9e15 })).toString('base64url');
    expect(verifySession(`${forged}.${sig}`, SECRET, 1)).toBe(false);
    expect(verifySession(`${body}.${sig.slice(0, -2)}xx`, SECRET, 1)).toBe(false);
    expect(verifySession(t, 'other'.repeat(10), 1)).toBe(false);
    for (const bad of [undefined, '', '.', 'abc', `${body}.`, `.${sig}`])
      expect(verifySession(bad, SECRET, 1)).toBe(false);
  });

  it('checks the password against a SHA-256 digest or the plain value', () => {
    const sha = createHash('sha256').update('correct horse').digest('hex');
    expect(checkPassword('correct horse', { passwordSha256: sha.toUpperCase() })).toBe(true);
    expect(checkPassword('wrong', { passwordSha256: sha })).toBe(false);
    expect(checkPassword('correct horse', { password: 'correct horse' })).toBe(true);
    expect(checkPassword('', {})).toBe(false);
  });

  it('limits attempts per key within the window', () => {
    const l = new AttemptLimiter(3, 1_000);
    expect([1, 2, 3, 4].map(() => l.allow('ip', 0))).toEqual([true, true, true, false]);
    expect(l.allow('other', 0)).toBe(true);
    expect(l.allow('ip', 1_000)).toBe(true);
  });
});

describe('dashboard configuration', () => {
  const good = {
    OFFLINESYNC_SERVER_URL: 'https://sync.example.com/sync/',
    OFFLINESYNC_ADMIN_TOKEN: 'admin',
    DASHBOARD_SESSION_SECRET: SECRET,
    DASHBOARD_PASSWORD_SHA256: 'a'.repeat(64),
    NODE_ENV: 'production',
  };

  it('normalises the server URL and uses secure cookies in production', () => {
    const c = loadConfig(good);
    expect(c.serverUrl).toBe('https://sync.example.com');
    expect(c.secureCookies).toBe(true);
    expect(loadConfig({ ...good, DASHBOARD_INSECURE_COOKIES: '1' }).secureCookies).toBe(false);
  });

  it('refuses to run half-configured, naming every problem', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ ...good, DASHBOARD_SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...good, DASHBOARD_PASSWORD_SHA256: undefined })).toThrow(/PASSWORD/);
    expect(() =>
      loadConfig({ ...good, DASHBOARD_PASSWORD_SHA256: undefined, DASHBOARD_PASSWORD: 'short' }),
    ).toThrow(/12/);
    expect(() => loadConfig({ ...good, OFFLINESYNC_SERVER_URL: 'ftp://x' })).toThrow(/SERVER_URL/);
  });
});
