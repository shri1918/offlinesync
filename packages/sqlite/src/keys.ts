// Order-preserving encoding of storage keys (numbers < strings < arrays, as in IndexedDB and the memory
// adapter's compareKeys) into ASCII text, so SQLite's default BINARY collation sorts encoded keys exactly
// like the keys themselves. Encoded forms only use '!', '0'-'9', 'a'-'f' and '~' (range end).
//
//   number   "1" + 16 hex digits of the IEEE-754 bits, transformed so unsigned order = numeric order
//   string   "2" + 4 hex digits per UTF-16 code unit + "!"   ("!" sorts below every digit: "a" < "ab")
//   array    "3" + encoded elements + "0"                      ("0" sorts below every element tag: [a] < [a, b])
import type { Key } from '@offline-sync/core';

const buf = new DataView(new ArrayBuffer(8));
const hex8 = (n: number) => n.toString(16).padStart(8, '0');

function encodeNumber(n: number): string {
  buf.setFloat64(0, n === 0 ? 0 : n); // -0 and 0 are the same key
  let hi = buf.getUint32(0);
  let lo = buf.getUint32(4);
  if (hi & 0x80000000) {
    hi = ~hi >>> 0;
    lo = ~lo >>> 0;
  } else {
    hi = (hi | 0x80000000) >>> 0;
  }
  return hex8(hi) + hex8(lo);
}

export function encodeKey(key: Key): string {
  if (typeof key === 'number') return '1' + encodeNumber(key);
  if (typeof key === 'string') {
    let s = '2';
    for (let i = 0; i < key.length; i++) s += key.charCodeAt(i).toString(16).padStart(4, '0');
    return s + '!';
  }
  let s = '3';
  for (const k of key) s += encodeKey(k);
  return s + '0';
}

/** Bounds [lower, upper) covering every array key that starts with `prefix`. */
export function prefixBounds(prefix: readonly Key[]): [string, string] {
  let s = '3';
  for (const k of prefix) s += encodeKey(k);
  return [s, s + '~'];
}
