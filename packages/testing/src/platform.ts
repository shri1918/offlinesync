import type { Platform, Timers, Unsubscribe } from '@offline-sync/core';

export interface ManualClock {
  now(): number;
  /** Moves time forward and runs every timer that becomes due, in order. */
  advance(ms: number): Promise<void>;
  readonly timers: Timers;
  /** Number of timers waiting to fire. */
  pendingTimers(): number;
}

/** A clock whose time only moves when the test says so; timers fire on `advance`. */
export function manualClock(start = Date.UTC(2026, 0, 1)): ManualClock {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    now: () => now,
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
        await flush();
      }
      now = target;
      await flush();
    },
    timers: {
      setTimeout(fn, ms) {
        const id = nextId++;
        timers.set(id, { at: now + Math.max(0, ms), fn });
        return id;
      },
      clearTimeout(handle) {
        timers.delete(handle as number);
      },
    },
    pendingTimers: () => timers.size,
  };
}

/** Deterministic random bytes (xorshift32) for reproducible tests. */
function seededBytes(seed: number): (n: number) => Uint8Array {
  let x = seed >>> 0 || 0x9e3779b9;
  return (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      x ^= x << 13;
      x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      out[i] = x & 0xff;
    }
    return out;
  };
}

export interface TestPlatform extends Platform {
  setOnline(online: boolean): void;
  foreground(): void;
  background(): void;
}

export function testPlatform(
  options: { clock?: ManualClock; seed?: number; exclusive?: boolean; online?: boolean | 'unknown' } = {},
): TestPlatform {
  const clock = options.clock ?? manualClock();
  let online: boolean | 'unknown' = options.online ?? 'unknown';
  const connectivity = new Set<(o: boolean | 'unknown') => void>();
  const fg = new Set<() => void>();
  const bg = new Set<() => void>();
  const sub = <T>(set: Set<T>, cb: T): Unsubscribe => {
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  };
  return {
    randomBytes: seededBytes(options.seed ?? 1),
    now: () => clock.now(),
    timers: clock.timers,
    exclusive: options.exclusive ?? true,
    isOnline: () => online,
    onConnectivityChange: (cb) => sub(connectivity, cb),
    onForeground: (cb) => sub(fg, cb),
    onBackground: (cb) => sub(bg, cb),
    setOnline(v) {
      online = v;
      for (const cb of [...connectivity]) cb(v);
    },
    foreground() {
      for (const cb of [...fg]) cb();
    },
    background() {
      for (const cb of [...bg]) cb();
    },
  };
}
