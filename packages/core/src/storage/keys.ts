/** IndexedDB-compatible keys. Booleans, null and undefined are NOT valid keys (as in IndexedDB). */
export type Key = number | string | Key[];

export function isValidKey(value: unknown): value is Key {
  if (typeof value === 'number') return !Number.isNaN(value);
  if (typeof value === 'string') return true;
  if (Array.isArray(value)) return value.every(isValidKey);
  return false;
}

const typeRank = (k: Key): number => (typeof k === 'number' ? 1 : typeof k === 'string' ? 2 : 3);

/** Total order matching IndexedDB: numbers < strings < arrays; arrays compare element-wise. */
export function compareKeys(a: Key, b: Key): number {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'number') return a === b ? 0 : a < (b as number) ? -1 : 1;
  if (typeof a === 'string') return a === b ? 0 : a < (b as string) ? -1 : 1;
  const bArr = b as Key[];
  const n = Math.min(a.length, bArr.length);
  for (let i = 0; i < n; i++) {
    const c = compareKeys(a[i] as Key, bArr[i] as Key);
    if (c !== 0) return c;
  }
  return a.length - bArr.length;
}

/** Extracts a key from a row using a key path (one top-level field, or several for a compound key). */
export function extractKey(
  row: Record<string, unknown>,
  keyPath: string | readonly string[],
): Key | undefined {
  if (typeof keyPath === 'string') {
    const v = row[keyPath];
    return isValidKey(v) ? v : undefined;
  }
  const parts: Key[] = [];
  for (const p of keyPath) {
    const v = row[p];
    if (!isValidKey(v)) return undefined;
    parts.push(v);
  }
  return parts;
}

/** True if compound key `key` starts with every element of `prefix`. */
export function hasPrefix(key: Key, prefix: readonly Key[]): boolean {
  if (!Array.isArray(key) || key.length < prefix.length) return false;
  return prefix.every((p, i) => compareKeys(key[i] as Key, p) === 0);
}

export interface KeyRange {
  lower?: Key;
  upper?: Key;
  lowerOpen?: boolean;
  upperOpen?: boolean;
}

export function inRange(key: Key, range: KeyRange): boolean {
  if (range.lower !== undefined) {
    const c = compareKeys(key, range.lower);
    if (c < 0 || (c === 0 && range.lowerOpen)) return false;
  }
  if (range.upper !== undefined) {
    const c = compareKeys(key, range.upper);
    if (c > 0 || (c === 0 && range.upperOpen)) return false;
  }
  return true;
}
