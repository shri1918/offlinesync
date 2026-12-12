import type {
  ErrorInfo,
  PullRequest,
  PullResponse,
  PushRequest,
  PushResponse,
  StatusResponse,
} from '@offline-sync/protocol';
import { RETRYABLE_HTTP_STATUSES } from '@offline-sync/protocol';
import { OfflineSyncError } from '../errors.js';

export interface TransportContext {
  deviceId: string;
  signal: AbortSignal;
}

/** Moves protocol messages between client and server. Throws TransportError on failure. */
export interface Transport {
  push(request: PushRequest, ctx: TransportContext): Promise<PushResponse>;
  pull(request: PullRequest, ctx: TransportContext): Promise<PullResponse>;
  status(ctx: TransportContext): Promise<StatusResponse>;
}

export type TransportErrorKind = 'network' | 'timeout' | 'http' | 'protocol' | 'aborted';

export class TransportError extends OfflineSyncError {
  readonly kind: TransportErrorKind;
  readonly status: number | undefined;
  readonly info: ErrorInfo | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: TransportErrorKind,
    message: string,
    init: { status?: number; info?: ErrorInfo; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(init.info?.code ?? kind.toUpperCase(), message, undefined, { cause: init.cause });
    this.kind = kind;
    this.status = init.status;
    this.info = init.info;
    this.retryAfterMs = init.retryAfterMs;
  }
}

export type ErrorClass =
  'transient' | 'auth' | 'forbidden' | 'tooLarge' | 'upgrade' | 'cursorExpired' | 'aborted' | 'permanent';

/** Maps any failure of a transport call to what the sync engine should do about it. */
export function classifyError(error: unknown): ErrorClass {
  if (!(error instanceof TransportError)) return 'transient';
  switch (error.kind) {
    case 'network':
    case 'timeout':
    case 'protocol':
      return 'transient';
    case 'aborted':
      return 'aborted';
    case 'http':
      break;
  }
  const status = error.status ?? 0;
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 413) return 'tooLarge';
  if (status === 426) return 'upgrade';
  if (status === 410) return 'cursorExpired';
  if (RETRYABLE_HTTP_STATUSES.has(status) || error.info?.retryable === true) return 'transient';
  if (status >= 500) return 'transient';
  return 'permanent';
}
