import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { getOrCreatePgPool, withPgTransaction } from './pgPool.ts';

export interface MigrationExecutionReport {
  executed: boolean;
  appliedVersions: string[];
  skippedVersions: string[];
  errorMessage?: string;
}

export function listSqlMigrationFiles(migrationsDir?: string): Array<{
  version: string;
  filePath: string;
  sql: string;
  checksumSha256: string;
}> {
  const dir = migrationsDir ?? path.resolve(process.cwd(), 'db', 'migrations');
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  return files.map((fileName) => {
    const filePath = path.join(dir, fileName);
    const sql = fs.readFileSync(filePath, 'utf8');
    const checksumSha256 = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
    return {
      version: fileName.replace(/\.sql$/i, ''),
      filePath,
      sql,
      checksumSha256,
    };
  });
}

/**
 * Idempotent SQL migrator for PostgreSQL 16 + PostGIS (`FS3-001`).
 * Applies base `db/schema_postgis.sql` bootstrap when `faixasegura.user_parcels` is absent,
 * then executes each versioned migration in `db/migrations/*.sql` inside an ACID transaction.
 */
export async function runPendingSqlMigrations(options?: {
  pool?: Pool | null;
  migrationsDir?: string;
  schemaBootstrapPath?: string;
}): Promise<MigrationExecutionReport> {
  const pool = options?.pool ?? getOrCreatePgPool();
  if (!pool) {
    return {
      executed: false,
      appliedVersions: [],
      skippedVersions: [],
    };
  }

  const appliedVersions: string[] = [];
  const skippedVersions: string[] = [];

  try {
    await pool.query('CREATE SCHEMA IF NOT EXISTS faixasegura');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS faixasegura.schema_migrations (
        version          VARCHAR(96) PRIMARY KEY,
        checksum_sha256  CHAR(64) NOT NULL,
        applied_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const baseTableCheck = await pool.query<{ exists: boolean }>(`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'faixasegura' AND table_name = 'user_parcels'
      ) AS exists
    `);

    if (!baseTableCheck.rows[0]?.exists) {
      const schemaPath =
        options?.schemaBootstrapPath ?? path.resolve(process.cwd(), 'db', 'schema_postgis.sql');
      if (fs.existsSync(schemaPath)) {
        const bootstrapSql = fs.readFileSync(schemaPath, 'utf8');
        await pool.query(bootstrapSql);
      }
    }

    const existingRows = await pool.query<{ version: string; checksum_sha256: string }>(
      'SELECT version, checksum_sha256 FROM faixasegura.schema_migrations ORDER BY version ASC'
    );
    const appliedMap = new Map<string, string>(
      existingRows.rows.map((r) => [r.version, r.checksum_sha256])
    );

    const migrations = listSqlMigrationFiles(options?.migrationsDir);
    for (const mig of migrations) {
      if (appliedMap.has(mig.version)) {
        skippedVersions.push(mig.version);
        continue;
      }

      await withPgTransaction(async (client) => {
        await client.query(mig.sql);
        await client.query(
          `INSERT INTO faixasegura.schema_migrations (version, checksum_sha256)
           VALUES ($1, $2)
           ON CONFLICT (version) DO NOTHING`,
          [mig.version, mig.checksumSha256]
        );
      }, pool);

      appliedVersions.push(mig.version);
    }

    return {
      executed: true,
      appliedVersions,
      skippedVersions,
    };
  } catch (err) {
    return {
      executed: false,
      appliedVersions,
      skippedVersions,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}
