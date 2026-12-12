import { describe, expect, it } from 'vitest';
import {
  TransportError,
  UUID_V7_RE,
  backoffDelay,
  classifyError,
  compareKeys,
  createUuidV7Generator,
  webCryptoRandomBytes,
} from '@offline-sync/core';

describe('UUIDv7', () => {
  it('produces RFC 9562 v7 strings', () => {
    const gen = createUuidV7Generator(webCryptoRandomBytes, () => Date.now());
    for (let i = 0; i < 100; i++) expect(gen()).toMatch(UUID_V7_RE);
  });

  it('is strictly increasing within one millisecond and when the clock goes backwards', () => {
    let t = 1_700_000_000_000;
    const gen = createUuidV7Generator(webCryptoRandomBytes, () => t);
    const ids: string[] = [];
    for (let i = 0; i < 5000; i++) {
      if (i === 2000) t -= 10_000; // clock jumps back
      if (i === 4000) t += 50_000;
      ids.push(gen());
    }
    for (let i = 1; i < ids.length; i++) expect(ids[i]! > ids[i - 1]!).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('encodes the timestamp in the first 48 bits', () => {
    const t = Date.UTC(2026, 11, 11);
    const id = createUuidV7Generator(webCryptoRandomBytes, () => t)();
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(t);
  });
});

describe('backoff', () => {
  const opts = { baseDelayMs: 1000, maxDelayMs: 60_000 };
  it('uses full jitter within the exponential ceiling', () => {
    expect(backoffDelay(0, opts, () => 0.999)).toBeLessThan(1000);
    expect(backoffDelay(3, opts, () => 0.999)).toBeLessThan(8000);
    expect(backoffDelay(3, opts, () => 0.5)).toBe(4000);
    expect(backoffDelay(30, opts, () => 0.999)).toBeLessThan(60_000);
    expect(backoffDelay(5, opts, () => 0)).toBe(0);
  });
  it('treats Retry-After as a lower bound', () => {
    expect(backoffDelay(0, opts, () => 0, 30_000)).toBe(30_000);
  });
});

describe('classifyError', () => {
  const http = (status: number, retryable = false) =>
    new TransportError('http', 'x', { status, info: { code: 'X', message: 'x', retryable } });
  it.each([
    [new TransportError('network', 'x'), 'transient'],
    [new TransportError('timeout', 'x'), 'transient'],
    [new TransportError('protocol', 'x'), 'transient'],
    [new TransportError('aborted', 'x'), 'aborted'],
    [http(401), 'auth'],
    [http(403), 'forbidden'],
    [http(410), 'cursorExpired'],
    [http(413), 'tooLarge'],
    [http(426), 'upgrade'],
    [http(429), 'transient'],
    [http(503), 'transient'],
    [http(400), 'permanent'],
    [http(404), 'permanent'],
    [http(409, true), 'transient'],
    [new Error('bug'), 'transient'],
  ])('%s → %s', (error, cls) => {
    expect(classifyError(error)).toBe(cls);
  });
});

describe('key ordering (IndexedDB-compatible)', () => {
  it('orders numbers < strings < arrays and compares arrays element-wise', () => {
    const keys = [['a', 2], 'b', 10, ['a', 1, 'x'], 2, 'a', ['a', 1], []];
    const sorted = [...keys].sort(compareKeys);
    expect(sorted).toEqual([2, 10, 'a', 'b', [], ['a', 1], ['a', 1, 'x'], ['a', 2]]);
  });
});
