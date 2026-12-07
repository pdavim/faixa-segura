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

/**
 * Strips standalone top-level `BEGIN;` and `COMMIT;` statements from migration SQL
 * because `runPendingSqlMigrations` already wraps each migration inside `withPgTransaction`.
 */
export function stripTopLevelTransactionStatements(sql: string): string {
  return sql
    .replace(/^\s*BEGIN\s*;\s*$/gim, '')
    .replace(/^\s*COMMIT\s*;\s*$/gim, '');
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
    const rawSql = fs.readFileSync(filePath, 'utf8');
    const sql = stripTopLevelTransactionStatements(rawSql);
    const checksumSha256 = crypto.createHash('sha256').update(rawSql, 'utf8').digest('hex');
    return {
      version: fileName.replace(/\.sql$/i, ''),
      filePath,
      sql,
      checksumSha256,
    };
  });
}

/**
 * Reconciles baseline tables and mandatory columns on pre-existing PostgreSQL volumes
 * where `/docker-entrypoint-initdb.d/01_schema_postgis.sql` ran in an older release
 * and `db/schema_postgis.sql` bootstrap is skipped because `user_parcels` already exists.
 */
async function reconcilePreExistingVolumeBaseline(pool: Pool): Promise<void> {
  await pool.query('CREATE SCHEMA IF NOT EXISTS faixasegura');
  await pool.query('CREATE SCHEMA IF NOT EXISTS orthoseg');

  await pool.query(`
    ALTER TABLE IF EXISTS faixasegura.user_parcels
      ADD COLUMN IF NOT EXISTS external_id VARCHAR(128) UNIQUE,
      ADD COLUMN IF NOT EXISTS owner_firebase_uid VARCHAR(128),
      ADD COLUMN IF NOT EXISTS parish VARCHAR(120),
      ADD COLUMN IF NOT EXISTS land_class VARCHAR(32) DEFAULT 'FOREST_SCRUB',
      ADD COLUMN IF NOT EXISTS total_area_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS has_eredes_line BOOLEAN DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS eredes_type VARCHAR(24) DEFAULT 'NONE',
      ADD COLUMN IF NOT EXISTS has_protected_oaks BOOLEAN DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS user_notes TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS zone_immediate_0_2m_geom GEOMETRY(MultiPolygon, 3763),
      ADD COLUMN IF NOT EXISTS zone_near_2_10m_geom GEOMETRY(MultiPolygon, 3763),
      ADD COLUMN IF NOT EXISTS zone_extended_10_50m_geom GEOMETRY(MultiPolygon, 3763),
      ADD COLUMN IF NOT EXISTS mandatory_clean_area_m2 NUMERIC(12,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS client_revision INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS shared_viewer_uids TEXT[] NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS shared_viewer_emails TEXT[] NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS payload_json JSONB,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_user_parcels_external_id
    ON faixasegura.user_parcels (external_id)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS orthoseg.processed_tiles (
      tile_key                     VARCHAR(96) PRIMARY KEY,
      profile                      VARCHAR(32) NOT NULL DEFAULT 'FAIXA_SEGURA',
      grid_x                       INTEGER NOT NULL,
      grid_y                       INTEGER NOT NULL,
      gsd_cm                       SMALLINT NOT NULL DEFAULT 25,
      nir_band_used                BOOLEAN NOT NULL DEFAULT TRUE,
      lidar_chm_used               BOOLEAN NOT NULL DEFAULT TRUE,
      semantic_summary_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
      crowns_geojson               JSONB NOT NULL DEFAULT '[]'::jsonb,
      buildings_geojson            JSONB NOT NULL DEFAULT '[]'::jsonb,
      propagation_bridges_geojson  JSONB,
      ortho_flight_date            DATE,
      ortho_source_collection      VARCHAR(64) NOT NULL DEFAULT 'DGT_ORTOS_25CM',
      anexo1_zone2_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
      anexo1_zone3_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
      tile_geom                    GEOMETRY(Polygon, 3763) NOT NULL,
      processed_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE IF EXISTS orthoseg.processed_tiles
      ADD COLUMN IF NOT EXISTS crowns_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS buildings_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS propagation_bridges_geojson JSONB,
      ADD COLUMN IF NOT EXISTS ortho_flight_date DATE,
      ADD COLUMN IF NOT EXISTS ortho_source_collection VARCHAR(64) NOT NULL DEFAULT 'DGT_ORTOS_25CM',
      ADD COLUMN IF NOT EXISTS anexo1_zone2_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS anexo1_zone3_json JSONB NOT NULL DEFAULT '{}'::jsonb
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS faixasegura.external_receptors (
      id BIGSERIAL PRIMARY KEY,
      external_source_id VARCHAR(96) UNIQUE,
      receptor_type VARCHAR(32) NOT NULL,
      voltage_kv NUMERIC(6,2),
      required_buffer_m SMALLINT NOT NULL,
      responsibility VARCHAR(24) NOT NULL,
      installation_type VARCHAR(16) NOT NULL DEFAULT 'AEREO',
      positional_disclaimer_pt TEXT,
      synced_at TIMESTAMPTZ DEFAULT NOW(),
      geom GEOMETRY(Geometry, 3763) NOT NULL
    )
  `);
}

/**
 * Idempotent SQL migrator for PostgreSQL 16 + PostGIS (`FS3-001`).
 * Applies base `db/schema_postgis.sql` bootstrap when `faixasegura.user_parcels` is absent
 * (or reconciles missing baseline tables/columns when upgrading an existing volume),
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
    } else {
      await reconcilePreExistingVolumeBaseline(pool);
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
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.error('[FaixaSegura PostGIS Migrator] Erro ao aplicar migrações SQL:', errorMessage);
    return {
      executed: false,
      appliedVersions,
      skippedVersions,
      errorMessage,
    };
  }
}
