import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { hasAccountSchema } from './readiness.js';

/**
 * Without a listener, a connection PostgreSQL drops ends the whole process. A running query already
 * rejects, so the loss only has to be recorded and the connection taken out of the pool.
 */
function createPool(connectionString: string): Pool {
  const pool = new Pool({ connectionString, max: 5, connectionTimeoutMillis: 1000 });
  const inUse = new WeakSet<PoolClient>();
  pool.on('acquire', (client) => { inUse.add(client); });
  pool.on('release', (_error, client) => { inUse.delete(client); });
  // Every connection reports its own loss below; the pool repeats it for idle ones and discards them.
  pool.on('error', () => {});
  pool.on('connect', (client) => client.on('error', (error: Error & { code?: string }) => {
    console.error(`Database connection lost${error.code ? ` (${error.code})` : ''}`);
    if (!inUse.has(client)) return;
    // Give the slot back now: Drizzle never releases a connection that is lost during BEGIN.
    client.release(error);
    client.release = () => {};
  }));
  return pool;
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool = process.env.DATABASE_URL
    ? createPool(process.env.DATABASE_URL)
    : undefined;

  async isReady(): Promise<boolean> {
    if (!this.pool) return false;
    return hasAccountSchema(() => this.pool!.query<{ ready: boolean }>(
      "SELECT to_regclass('public.accounts') IS NOT NULL AS ready",
    ));
  }

  getPool(): Pool | undefined {
    return this.pool;
  }

  async onModuleDestroy() {
    await this.pool?.end();
  }
}
