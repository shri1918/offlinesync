import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Key } from '@offline-sync/core';
import { compareKeys, hasPrefix } from '../../core/src/storage/keys.js';
import { encodeKey } from '@offline-sync/sqlite';
import { prefixBounds } from '../src/keys.js';

const num = fc.oneof(
  fc.double({ noNaN: true }),
  fc.integer(),
  fc.constantFrom(0, -0, Infinity, -Infinity, Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, 2 ** 53),
);
const str = fc.oneof(
  fc.string(),
  fc.string({ unit: 'binary' }),
  fc.constantFrom('', '\u0000', '￿', '\ud800', 'a', 'ab'),
);
const key: fc.Arbitrary<Key> = fc.letrec<{ key: Key }>((tie) => ({
  key: fc.oneof({ depthSize: 'small' }, num, str, fc.array(tie('key'), { maxLength: 4 })),
})).key;
const sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

describe('order-preserving key encoding', () => {
  it('orders encoded keys exactly like compareKeys (byte order = SQLite BINARY collation)', () => {
    fc.assert(
      fc.property(key, key, (a, b) => {
        expect(cmp(encodeKey(a), encodeKey(b))).toBe(sign(compareKeys(a, b)));
      }),
      { numRuns: 5000 },
    );
  });

  it('prefix bounds select exactly the keys hasPrefix selects', () => {
    fc.assert(
      fc.property(
        fc.array(key, { maxLength: 3 }),
        key,
        fc.array(key, { maxLength: 2 }),
        fc.boolean(),
        (prefix, other, tail, extend) => {
          const candidate: Key = extend ? [...prefix, ...tail] : other;
          const [lo, hi] = prefixBounds(prefix);
          const e = encodeKey(candidate);
          expect(e >= lo && e < hi).toBe(hasPrefix(candidate, prefix));
        },
      ),
      { numRuns: 5000 },
    );
  });

  it('uses only ASCII, so every SQLite text encoding and collation agrees', () => {
    fc.assert(
      fc.property(key, (k) => {
        expect(/^[!0-9a-f]*$/.test(encodeKey(k))).toBe(true);
      }),
    );
  });
});
