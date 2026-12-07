import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

/**
 * Canonical PostgreSQL 16 + PostGIS 3.4 Connection Pool & Transactional Runner (FS3-001).
 * - Uses strictly parameterized SQL queries ($1, $2, ...).
 * - Enforces `SET LOCAL search_path TO faixasegura, public` inside every transaction.
 */

let sharedPool: Pool | null = null;
let poolHealthy = false;

export function isDatabaseUrlConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.DATABASE_URL?.trim());
}

export function getOrCreatePgPool(env: NodeJS.ProcessEnv = process.env): Pool | null {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return null;
  }
  if (sharedPool) {
    return sharedPool;
  }

  const maxConnections = Math.max(2, Math.min(30, Number(env.PG_POOL_MAX) || 10));
  sharedPool = new Pool({
    connectionString: databaseUrl,
    max: maxConnections,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 4_500,
    ssl:
      env.PGSSLMODE === 'require' || databaseUrl.includes('sslmode=require')
        ? { rejectUnauthorized: env.PGSSL_REJECT_UNAUTHORIZED !== 'false' }
        : undefined,
  });

  sharedPool.on('error', () => {
    poolHealthy = false;
  });

  return sharedPool;
}

export function markPgPoolSchemaReady(ready: boolean): void {
  poolHealthy = ready;
}

export async function verifyPgPostgisConnectivity(
  pool?: Pool | null,
  options?: { deferReadyMark?: boolean }
): Promise<boolean> {
  const targetPool = pool ?? getOrCreatePgPool();
  if (!targetPool) {
    poolHealthy = false;
    return false;
  }
  try {
    await targetPool.query('SELECT 1 AS ok');
    if (!options?.deferReadyMark) {
      poolHealthy = true;
    }
    return true;
  } catch {
    poolHealthy = false;
    return false;
  }
}

export function isPgPoolConnected(): boolean {
  return poolHealthy;
}

export function getConnectedPgPool(env: NodeJS.ProcessEnv = process.env): Pool | null {
  if (env.PG_STRICT_REQUIRED === 'true') {
    return getOrCreatePgPool(env);
  }
  return poolHealthy ? sharedPool : null;
}

export async function withPgTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  explicitPool?: Pool | null
): Promise<T> {
  const pool = explicitPool ?? getOrCreatePgPool();
  if (!pool) {
    throw new Error('DATABASE_URL não configurada para transação PostgreSQL/PostGIS.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO faixasegura, public');
    const result = await fn(client);
    await client.query('COMMIT');
    poolHealthy = true;
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback secondary error
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function queryPgParameterized<R extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: readonly unknown[] = [],
  explicitPool?: Pool | null
): Promise<QueryResult<R> | null> {
  const pool = explicitPool ?? getOrCreatePgPool();
  if (!pool) return null;
  const res = await pool.query<R>(sql, [...params]);
  poolHealthy = true;
  return res;
}

export async function closePgPool(): Promise<void> {
  if (sharedPool) {
    const p = sharedPool;
    sharedPool = null;
    poolHealthy = false;
    await p.end().catch(() => {});
  }
}
