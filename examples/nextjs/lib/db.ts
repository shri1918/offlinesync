import { Pool } from 'pg';

// The app's own database connection (the same PostgreSQL database the OfflineSync server uses, because
// the server syncs the app's `items` table in place).
const globalForPool = globalThis as unknown as { inventoryPool?: Pool };

export function db(): Pool {
  const url = process.env['APP_DATABASE_URL'];
  if (!url) throw new Error('APP_DATABASE_URL is not set');
  globalForPool.inventoryPool ??= new Pool({ connectionString: url, max: 5 });
  return globalForPool.inventoryPool;
}
