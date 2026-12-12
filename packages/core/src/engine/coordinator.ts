import { INDEX } from '../layout.js';
import type { SyncErrorInfo } from '../events.js';
import type { Unsubscribe } from '../platform.js';
import { backoffDelay } from '../retry.js';
import type { ErrorClass } from '../transport/types.js';
import { TransportError } from '../transport/types.js';
import type { EngineContext } from './context.js';
import { META } from './context.js';
import { pullScope } from './pull.js';
import { claimBatch, pushBatch } from './push.js';
import { isAwaitingPull } from '../overlay.js';
import { countOps, recordKey, setMeta } from './records.js';

export type SyncTrigger =
  'startup' | 'write' | 'online' | 'foreground' | 'interval' | 'retry' | 'manual' | 'remote';

export interface SyncResult {
  ok: boolean;
  skipped?: 'notRunning' | 'paused' | 'notLeader' | 'offline';
  pushed: number;
  pulled: number;
  conflicts: number;
  failed: number;
  error?: SyncErrorInfo;
}

export type BroadcastMessage =
  { t: 'change'; entity: string; ids: string[] } | { t: 'sync' } | { t: 'status' };

function toErrorInfo(error: unknown, during: SyncErrorInfo['during'], now: number): SyncErrorInfo {
  if (error instanceof TransportError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.info?.retryable ?? (error.kind !== 'http' || (error.status ?? 0) >= 500),
      during,
      ...(error.status !== undefined ? { status: error.status } : {}),
      at: now,
    };
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'CLIENT_ERROR';
  return {
    code,
    message: error instanceof Error ? error.message : String(error),
    retryable: true,
    during,
    at: now,
  };
}

/**
 * Decides when to sync and runs sync cycles (push, then pull), one at a time. Correctness never depends
 * on timing: every trigger only asks for a cycle; leases, idempotency and cursor CAS make overlapping or
 * repeated work harmless.
 */
export class SyncCoordinator {
  private running = false;
  private paused = false;
  private leader = false;
  private foreground = true;
  private chain: Promise<unknown> = Promise.resolve();
  private queued: Promise<SyncResult> | null = null;
  private queuedIgnoreBackoff = false;
  private consecutiveFailures = 0;
  private batchSize: number;
  private abort = new AbortController();
  private debounceTimer: unknown = null;
  private retryTimer: unknown = null;
  private intervalTimer: unknown = null;
  private readonly unsubscribers: Unsubscribe[] = [];
  private port: ReturnType<NonNullable<EngineContext['platform']['broadcast']>> | null = null;

  constructor(
    private readonly ctx: EngineContext,
    private readonly name: string,
    private readonly onRemoteTabChange: (entity: string, ids: string[]) => void,
  ) {
    this.batchSize = ctx.options.pushBatchSize;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Resolves once this context knows whether it leads (or a platform without that signal is assumed). */
  leadershipSettled: Promise<void> = Promise.resolve();

  start(): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    const { platform } = this.ctx;

    const online = platform.isOnline?.();
    if (online !== undefined) this.setConnection(online);

    if (platform.broadcast) {
      this.port = platform.broadcast(`offlinesync:${this.name}`);
      this.unsubscribers.push(this.port.onMessage((m) => this.onBroadcast(m as BroadcastMessage)));
    }
    if (platform.onConnectivityChange) {
      this.unsubscribers.push(
        platform.onConnectivityChange((isOnline) => {
          this.setConnection(isOnline);
          if (isOnline === true) {
            this.consecutiveFailures = 0;
            void this.request('online');
          }
        }),
      );
    }
    if (platform.onForeground) {
      this.unsubscribers.push(
        platform.onForeground(() => {
          this.foreground = true;
          this.scheduleInterval();
          void this.request('foreground');
        }),
      );
    }
    if (platform.onBackground) {
      this.unsubscribers.push(
        platform.onBackground(() => {
          this.foreground = false;
          this.clearTimer('intervalTimer');
        }),
      );
    }

    if (platform.acquireLeadership) {
      this.setLeader(false);
      let settle: () => void = () => undefined;
      this.leadershipSettled = new Promise<void>((resolve) => (settle = resolve));
      this.unsubscribers.push(
        platform.acquireLeadership(
          `offlinesync:${this.name}`,
          () => {
            settle();
            if (!this.running) return;
            this.setLeader(true);
            // The previous leader is gone, so its leases can be taken over at once.
            void this.reclaimForeignLeases().then(() => this.request('startup'));
          },
          settle,
        ),
      );
    } else {
      this.setLeader(true);
      this.leadershipSettled = Promise.resolve();
      void this.request('startup');
    }
    this.scheduleInterval();
    void this.checkStorage();
  }

  private async checkStorage(): Promise<void> {
    if (!this.ctx.platform.checkStorage) return;
    try {
      const info = await this.ctx.platform.checkStorage();
      const details = { persisted: info.persisted, usage: info.usage, quota: info.quota };
      if (info.persisted === false)
        this.ctx.emitter.emit('storageWarning', { kind: 'notPersistent', details });
      if (info.usage !== null && info.quota !== null && info.quota > 0 && info.usage / info.quota > 0.8) {
        this.ctx.emitter.emit('storageWarning', { kind: 'quotaLow', details });
      }
    } catch (error) {
      this.reportError(error, 'local');
    }
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.abort.abort();
    for (const t of ['debounceTimer', 'retryTimer', 'intervalTimer'] as const) this.clearTimer(t);
    for (const u of this.unsubscribers.splice(0)) u();
    this.port?.close();
    this.port = null;
    await this.chain;
    this.setLeader(false);
    this.ctx.status.update({ phase: 'stopped' });
  }

  pause(): void {
    this.paused = true;
    this.ctx.status.update({ phase: 'paused' });
  }

  resume(): void {
    this.paused = false;
    this.ctx.status.update({ phase: 'idle' });
    void this.request('manual');
  }

  /** Called after every committed local write. */
  async notifyLocalWrite(entity: string, ids: string[]): Promise<void> {
    this.port?.post({ t: 'change', entity, ids } satisfies BroadcastMessage);
    if (this.running && !this.paused) {
      this.clearTimer('debounceTimer');
      this.debounceTimer = this.ctx.platform.timers.setTimeout(() => {
        this.debounceTimer = null;
        void this.request('write');
      }, this.ctx.options.debounceMs);
    }
    await this.refreshCounts();
  }

  /** Requests a cycle. Manual, online and foreground triggers also skip per-op backoff. */
  request(trigger: SyncTrigger): Promise<SyncResult> {
    if (!this.running) return Promise.resolve(this.skipped('notRunning'));
    if (!this.leader) {
      this.port?.post({ t: 'sync' } satisfies BroadcastMessage);
      return Promise.resolve(this.skipped('notLeader'));
    }
    const ignoreBackoff = trigger === 'manual' || trigger === 'online' || trigger === 'foreground';
    this.queuedIgnoreBackoff ||= ignoreBackoff;
    if (this.queued) return this.queued;
    const run = this.chain.then(() => {
      this.queued = null;
      const ib = this.queuedIgnoreBackoff;
      this.queuedIgnoreBackoff = false;
      return this.runCycle(ib);
    });
    this.queued = run;
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async refreshCounts(): Promise<void> {
    try {
      const counts = await this.ctx.storage.transaction('readonly', ['operations', 'conflicts'], (tx) =>
        countOps(tx),
      );
      this.ctx.status.update(counts);
    } catch (error) {
      this.reportError(error, 'local');
    }
  }

  private skipped(reason: NonNullable<SyncResult['skipped']>): SyncResult {
    return { ok: false, skipped: reason, pushed: 0, pulled: 0, conflicts: 0, failed: 0 };
  }

  private setLeader(leader: boolean): void {
    this.leader = leader;
    this.ctx.status.update({ isLeader: leader });
  }

  private setConnection(online: boolean | 'unknown'): void {
    this.ctx.status.update({ connection: online === 'unknown' ? 'unknown' : online ? 'online' : 'offline' });
  }

  private clearTimer(name: 'debounceTimer' | 'retryTimer' | 'intervalTimer'): void {
    if (this[name] !== null) {
      this.ctx.platform.timers.clearTimeout(this[name]);
      this[name] = null;
    }
  }

  private scheduleInterval(): void {
    this.clearTimer('intervalTimer');
    const ms = this.ctx.options.intervalMs;
    if (!this.running || ms <= 0 || !this.foreground) return;
    this.intervalTimer = this.ctx.platform.timers.setTimeout(() => {
      this.intervalTimer = null;
      void this.request('interval').finally(() => this.scheduleInterval());
    }, ms);
  }

  private onBroadcast(m: BroadcastMessage): void {
    switch (m.t) {
      case 'change':
        this.onRemoteTabChange(m.entity, m.ids);
        void this.refreshCounts();
        if (this.leader) this.notifyLocalWriteFromOtherTab();
        break;
      case 'sync':
        if (this.leader) void this.request('manual');
        break;
      case 'status':
        void this.refreshCounts();
        break;
    }
  }

  private notifyLocalWriteFromOtherTab(): void {
    this.clearTimer('debounceTimer');
    this.debounceTimer = this.ctx.platform.timers.setTimeout(() => {
      this.debounceTimer = null;
      void this.request('write');
    }, this.ctx.options.debounceMs);
  }

  private async reclaimForeignLeases(): Promise<void> {
    try {
      await this.ctx.storage.transaction('readwrite', ['operations'], async (tx) => {
        const ops = await tx.query('operations', { index: INDEX.opsByState, prefix: ['in_flight'] });
        for (const op of ops) {
          if (op.leaseOwner !== this.ctx.instanceId) {
            await tx.put('operations', { ...op, state: 'pending', leaseOwner: null, leaseExpiresAt: null });
          }
        }
      });
    } catch (error) {
      this.reportError(error, 'local');
    }
  }

  private reportError(error: unknown, during: SyncErrorInfo['during']): SyncErrorInfo {
    const info = toErrorInfo(error, during, this.ctx.now());
    this.ctx.status.update({ lastError: info });
    this.ctx.emitter.emit('syncError', info);
    return info;
  }

  private async runCycle(ignoreBackoff: boolean): Promise<SyncResult> {
    if (!this.running) return this.skipped('notRunning');
    if (this.paused) {
      this.ctx.status.update({ phase: 'paused' });
      return this.skipped('paused');
    }
    if (!this.leader) return this.skipped('notLeader');
    if (this.ctx.platform.isOnline?.() === false) {
      this.setConnection(false);
      await this.refreshCounts();
      return this.skipped('offline');
    }
    this.clearTimer('retryTimer');
    const result: SyncResult = { ok: false, pushed: 0, pulled: 0, conflicts: 0, failed: 0 };
    let failure: { cls: ErrorClass; error: unknown; during: 'push' | 'pull' } | null = null;
    const signal = this.abort.signal;
    const attempted = new Set<string>();

    try {
      // Push until nothing is sendable or a request fails.
      this.ctx.status.update({ phase: 'pushing' });
      for (let rounds = 0; rounds < 10_000; rounds++) {
        const claimed = await claimBatch(this.ctx, this.batchSize, ignoreBackoff, attempted);
        if (claimed.length === 0) break;
        for (const op of claimed) attempted.add(op.opId);
        const out = await pushBatch(this.ctx, claimed, signal);
        result.pushed += out.acknowledged;
        result.conflicts += out.conflicts.length;
        result.failed += out.failed.length;
        for (const c of out.conflicts) this.ctx.emitter.emit('conflict', c);
        for (const f of out.failed) {
          this.ctx.emitter.emit('operationFailed', {
            opId: f.op.opId,
            entity: f.op.entity,
            recordId: f.op.recordId,
            error: f.error,
          });
        }
        const touched = new Map<string, string[]>();
        for (const op of claimed) touched.set(op.entity, [...(touched.get(op.entity) ?? []), op.recordId]);
        for (const [entity, ids] of touched)
          this.ctx.emitter.emit('change', { entity, ids, origin: 'remote' });

        if (out.error) {
          if (out.error.cls === 'tooLarge' && claimed.length > 1) {
            // Released to pending, not sent: allow them again in this cycle, in smaller batches.
            for (const op of claimed) attempted.delete(op.opId);
            this.batchSize = Math.max(1, Math.floor(claimed.length / 2));
            continue;
          }
          failure = { ...out.error, during: 'push' };
          break;
        }
        this.batchSize = this.ctx.options.pushBatchSize;
      }

      // Pull, unless the push failure means the server is unreachable or the user must act first.
      const skipPull = failure !== null && ['transient', 'auth', 'upgrade', 'aborted'].includes(failure.cls);
      if (!skipPull) {
        this.ctx.status.update({ phase: 'pulling' });
        for (const scope of [...this.ctx.scopes]) {
          if (signal.aborted) break;
          const out = await pullScope(this.ctx, scope, signal);
          result.pulled += out.changes;
          for (const [entity, ids] of out.changed) {
            this.ctx.emitter.emit('change', { entity, ids: [...ids], origin: 'remote' });
          }
          if (out.resyncStarted) this.ctx.emitter.emit('resyncRequired', { scope });
          if (out.scopeLost) {
            this.ctx.emitter.emit('scopeAccessLost', { scope, removedRecords: out.scopeLost.removedRecords });
          }
          if (out.error && !failure) failure = { ...out.error, during: 'pull' };
          if (out.error && ['transient', 'auth', 'upgrade', 'aborted'].includes(out.error.cls)) break;
        }
      }
    } catch (error) {
      // Storage failures (quota, unavailable database). Ops stay safe in whatever state was committed.
      result.error = this.reportError(error, 'local');
      this.ctx.status.update({ blockedReason: 'storageUnavailable', phase: 'idle' });
      await this.afterCycle(true);
      return result;
    }

    if (failure && failure.cls !== 'aborted') {
      result.error = this.reportError(failure.error, failure.during);
      const blocked =
        failure.cls === 'auth'
          ? 'authRequired'
          : failure.cls === 'forbidden'
            ? 'forbidden'
            : failure.cls === 'upgrade'
              ? 'upgradeRequired'
              : null;
      const unreachable =
        failure.error instanceof TransportError &&
        (failure.error.kind === 'network' || failure.error.kind === 'timeout');
      this.setConnection(!unreachable);
      this.ctx.status.update({ blockedReason: blocked });
      if (failure.cls === 'auth') this.ctx.emitter.emit('authRequired', {});
      if (failure.cls === 'upgrade') {
        const code = failure.error instanceof TransportError ? failure.error.code : '';
        this.ctx.emitter.emit('upgradeRequired', {
          reason: code === 'SCHEMA_UPGRADE_REQUIRED' ? 'schema' : 'protocol',
          message: failure.error instanceof Error ? failure.error.message : 'Upgrade required',
        });
      }
      this.consecutiveFailures++;
      await this.afterCycle(failure.cls === 'transient' || failure.cls === 'permanent', failure.error);
      return result;
    }
    if (failure?.cls === 'aborted') {
      await this.afterCycle(false);
      return result;
    }

    const now = this.ctx.now();
    this.consecutiveFailures = 0;
    result.ok = true;
    this.setConnection(true);
    this.ctx.status.update({ lastSyncedAt: now, lastError: null, blockedReason: null });
    try {
      await this.ctx.storage.transaction('readwrite', ['meta'], (tx) => setMeta(tx, META.lastSyncedAt, now));
    } catch (error) {
      this.reportError(error, 'local');
    }
    await this.afterCycle(false);
    return result;
  }

  /** Updates counts, prunes old acknowledged ops, emits stall warnings and schedules the next retry. */
  private async afterCycle(failedTransiently: boolean, error?: unknown): Promise<void> {
    this.port?.post({ t: 'status' } satisfies BroadcastMessage);
    await this.refreshCounts();
    let nextRetryAt: number | null = null;
    try {
      const summary = await this.ctx.storage.transaction(
        'readwrite',
        ['operations', 'records'],
        async (tx) => {
          const now = this.ctx.now();
          // Prune acknowledged ops beyond the retention window / count, except ops the local view still
          // replays because the shadow has not caught up with them (OperationRow.awaitingPull).
          const acked = await tx.query('operations', { index: INDEX.opsByState, prefix: ['acknowledged'] });
          const excess = acked.length - this.ctx.options.acknowledgedRetentionMax;
          for (let i = 0; i < acked.length; i++) {
            const op = acked[i];
            if (!op) continue;
            if (i < excess || (op.ackedAt ?? 0) < now - this.ctx.options.acknowledgedRetentionMs) {
              if (op.awaitingPull) {
                const rec = await tx.get(
                  'records',
                  recordKey({ scope: op.scope, entity: op.entity, id: op.recordId }),
                );
                if (isAwaitingPull(op, rec?.server ?? null)) continue;
              }
              await tx.delete('operations', op.opId);
            }
          }
          const retry = await tx.query('operations', { index: INDEX.opsByState, prefix: ['retry'] });
          let earliest: number | null = null;
          let maxAttempts = 0;
          let oldest = Infinity;
          for (const op of retry) {
            if (op.nextAttemptAt !== null) earliest = Math.min(earliest ?? Infinity, op.nextAttemptAt);
            maxAttempts = Math.max(maxAttempts, op.attempts);
            oldest = Math.min(oldest, op.createdAt);
          }
          return { earliest, maxAttempts, oldestAge: now - oldest };
        },
      );
      nextRetryAt = summary.earliest;
      if (summary.maxAttempts >= this.ctx.options.stallWarningAttempts) {
        this.ctx.emitter.emit('syncStalled', {
          oldestPendingAgeMs: summary.oldestAge,
          attempts: summary.maxAttempts,
        });
      }
    } catch (e) {
      this.reportError(e, 'local');
    }

    if (!this.running) return;
    if (this.paused) {
      // A cycle that was already running when pause() was called has finished.
      this.ctx.status.update({ phase: 'paused' });
      return;
    }
    const now = this.ctx.now();
    const candidates: number[] = [];
    if (nextRetryAt !== null) candidates.push(nextRetryAt - now);
    if (failedTransiently) {
      const retryAfter = error instanceof TransportError ? error.retryAfterMs : undefined;
      candidates.push(
        backoffDelay(this.consecutiveFailures - 1, this.ctx.options.retry, this.ctx.random, retryAfter),
      );
    }
    if (candidates.length > 0) {
      const delay = Math.max(0, Math.min(...candidates));
      this.ctx.status.update({ phase: 'backoff' });
      this.clearTimer('retryTimer');
      this.retryTimer = this.ctx.platform.timers.setTimeout(() => {
        this.retryTimer = null;
        void this.request('retry');
      }, delay);
    } else {
      this.ctx.status.update({ phase: 'idle' });
    }
  }
}
