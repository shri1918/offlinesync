function required(name: string): string {
  const value = process.env[name];
  if (!value || value.length < 32)
    throw new Error(`${name} must be set to a random value of at least 32 characters`);
  return value;
}

/** Signs the app's session cookie. */
export const sessionSecret = (): string => required('APP_SESSION_SECRET');
/** Shared with the OfflineSync server (`secret_env` in offlinesync.toml); signs sync tokens. */
export const syncJwtSecret = (): string => required('INVENTORY_SYNC_JWT_SECRET');
