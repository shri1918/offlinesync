/** Base class of every error thrown by the OfflineSync SDK. `code` is stable and safe to switch on. */
export class OfflineSyncError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: string, message: string, details?: Record<string, unknown>, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
}

export interface FieldIssue {
  path: string;
  message: string;
}

export class ValidationError extends OfflineSyncError {
  readonly issues: FieldIssue[];
  constructor(message: string, issues: FieldIssue[] = []) {
    super('VALIDATION_FAILED', message, { issues });
    this.issues = issues;
  }
}

export class ReadOnlyFieldError extends OfflineSyncError {
  constructor(entity: string, fields: string[]) {
    super('FIELD_READ_ONLY', `Fields are read-only on "${entity}": ${fields.join(', ')}`, { entity, fields });
  }
}

export class RecordNotFoundError extends OfflineSyncError {
  constructor(entity: string, id: string) {
    super('RECORD_NOT_FOUND', `No ${entity} record with id "${id}"`, { entity, id });
  }
}

export class RecordExistsError extends OfflineSyncError {
  constructor(entity: string, id: string) {
    super('ALREADY_EXISTS', `A ${entity} record with id "${id}" already exists`, { entity, id });
  }
}

export class ScopeError extends OfflineSyncError {}

export class StorageError extends OfflineSyncError {}

export class NotStartedError extends OfflineSyncError {
  constructor() {
    super('NOT_STARTED', 'Call sync.start() before using collections');
  }
}

export class PendingChangesError extends OfflineSyncError {
  constructor(count: number) {
    super(
      'PENDING_CHANGES_EXIST',
      `${count} local changes have not been synchronized; pass { discardPending: true } to delete them`,
      { count },
    );
  }
}

export class UnknownEntityError extends OfflineSyncError {
  constructor(entity: string) {
    super('UNKNOWN_ENTITY', `Entity "${entity}" is not defined in the schema`, { entity });
  }
}

export class InvalidStateError extends OfflineSyncError {}
