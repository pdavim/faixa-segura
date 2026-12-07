import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import {
  listSqlMigrationFiles,
  runPendingSqlMigrations,
  stripTopLevelTransactionStatements,
} from '../server/db/migrator.ts';
import { ParcelsPostgisRepository } from '../server/db/repositories/parcelsRepository.ts';
import { queryPostgisLegalCorpusHybrid } from '../server/services/ai/legalRagService.ts';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';

const ROOT = process.cwd();

test('Postgres Log Fix 1: Migration 003 defines orthoseg.processed_tiles before detected_features, reconciles user_parcels.updated_at, and uses canonical MVT tables', () => {
  const mig003 = fs.readFileSync(
    path.join(ROOT, 'db/migrations/003_sprint3_orthoseg_mvt_icnf_effis.sql'),
    'utf8'
  );

  const createProcessedIdx = mig003.indexOf('CREATE TABLE IF NOT EXISTS orthoseg.processed_tiles');
  const createDetectedIdx = mig003.indexOf('CREATE TABLE IF NOT EXISTS orthoseg.detected_features');
  assert.ok(createProcessedIdx > -1, 'Expected CREATE TABLE IF NOT EXISTS orthoseg.processed_tiles');
  assert.ok(createDetectedIdx > createProcessedIdx, 'processed_tiles must precede detected_features FK');
  assert.match(mig003, /ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ/i);

  // MVT generator must target canonical tables created in 001/002
  assert.match(mig003, /FROM faixasegura\.public_cadastre_dgt\s+c/i);
  assert.match(mig003, /FROM faixasegura\.user_parcels\s+p/i);
  assert.doesNotMatch(mig003, /public_dgt_cadastre/i);
  assert.doesNotMatch(mig003, /FROM faixasegura\.parcels\s+p/i);
});

test('Postgres Log Fix 2: All SQL migrations have zero nested BEGIN/COMMIT and guard pgvector for Alpine PostGIS 16', () => {
  const migrations = listSqlMigrationFiles();
  assert.ok(migrations.length >= 7, `Expected >= 7 SQL migrations, got ${migrations.length}`);

  for (const mig of migrations) {
    assert.doesNotMatch(
      mig.sql,
      /^\s*BEGIN\s*;\s*$/im,
      `Migration ${mig.version} must not contain nested BEGIN;`
    );
    assert.doesNotMatch(
      mig.sql,
      /^\s*COMMIT\s*;\s*$/im,
      `Migration ${mig.version} must not contain nested COMMIT;`
    );
  }

  assert.equal(
    stripTopLevelTransactionStatements('BEGIN;\nSELECT 1;\nCOMMIT;\n').trim(),
    'SELECT 1;'
  );

  const mig004 = fs.readFileSync(
    path.join(ROOT, 'db/migrations/004_sprint4_escrow_at_rag_deadlines.sql'),
    'utf8'
  );
  assert.match(mig004, /pg_available_extensions\s+WHERE\s+name\s*=\s*'vector'/i);
  assert.match(mig004, /pg_type\s+WHERE\s+typname\s*=\s*'vector'/i);

  const schemaSql = fs.readFileSync(path.join(ROOT, 'db/schema_postgis.sql'), 'utf8');
  assert.match(schemaSql, /pg_available_extensions\s+WHERE\s+name\s*=\s*'vector'/i);
  assert.doesNotMatch(schemaSql, /public_dgt_cadastre/i);
  assert.doesNotMatch(schemaSql, /FROM faixasegura\.parcels\s+p/i);
});

test('Postgres Log Fix 3: Simulated pre-initialized volume (user_parcels exists, 001..002 applied) reconciles baseline and applies 003..007 cleanly', async () => {
  const executedQueries: string[] = [];

  const mockClient = {
    async query(sql: string) {
      executedQueries.push(sql);
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };

  const mockPool = {
    async query(sql: string) {
      executedQueries.push(sql);
      if (sql.includes("table_name = 'user_parcels'")) {
        return { rows: [{ exists: true }], rowCount: 1 };
      }
      if (sql.includes('SELECT version, checksum_sha256 FROM faixasegura.schema_migrations')) {
        return {
          rows: [
            { version: '001_sprint1_postgis_canonical_and_security', checksum_sha256: 'a'.repeat(64) },
            { version: '002_sprint2_cadastral_cascade_3tier', checksum_sha256: 'b'.repeat(64) },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return mockClient;
    },
  } as unknown as Pool;

  const report = await runPendingSqlMigrations({ pool: mockPool });
  assert.equal(report.executed, true, report.errorMessage);
  assert.deepEqual(report.skippedVersions, [
    '001_sprint1_postgis_canonical_and_security',
    '002_sprint2_cadastral_cascade_3tier',
  ]);
  assert.ok(report.appliedVersions.includes('003_sprint3_orthoseg_mvt_icnf_effis'));
  assert.ok(report.appliedVersions.includes('004_sprint4_escrow_at_rag_deadlines'));
  assert.ok(report.appliedVersions.includes('005_sprint5_field_ibhs_insurtech_vrp'));
  assert.ok(report.appliedVersions.includes('006_sprint6_ai_walkaround_phenology_pme_atqr'));
  assert.ok(report.appliedVersions.includes('007_reconcile_legacy_schemas_and_repositories'));

  // Baseline reconciliation must execute before 003 runs
  const baselineAlterIdx = executedQueries.findIndex((q) =>
    q.includes('ALTER TABLE IF EXISTS faixasegura.user_parcels') && q.includes('updated_at')
  );
  const baselineOrthoIdx = executedQueries.findIndex((q) =>
    q.includes('CREATE TABLE IF NOT EXISTS orthoseg.processed_tiles')
  );
  const mig003Idx = executedQueries.findIndex((q) =>
    q.includes('CREATE TABLE IF NOT EXISTS orthoseg.detected_features')
  );
  assert.ok(baselineAlterIdx > -1 && baselineAlterIdx < mig003Idx);
  assert.ok(baselineOrthoIdx > -1 && baselineOrthoIdx < mig003Idx);
});

test('Postgres Log Fix 4: ParcelsPostgisRepository.hydrateFromPostgis falls back gracefully if updated_at is absent and legalRagService works without pgvector', async () => {
  const store = [] as typeof INITIAL_PARCELS;
  let hydrationCalls = 0;
  const legacyPool = {
    async query(sql: string) {
      hydrationCalls += 1;
      if (sql.includes('updated_at')) {
        throw new Error('column "updated_at" does not exist');
      }
      return { rows: [{ payload_json: INITIAL_PARCELS[0] }], rowCount: 1 };
    },
  } as unknown as Pool;

  const repo = new ParcelsPostgisRepository({
    parcelsStore: store,
    collaboratorsStore: [],
    poolGetter: () => legacyPool,
  });

  const hydratedCount = await repo.hydrateFromPostgis();
  assert.equal(hydratedCount, 1);
  assert.equal(hydrationCalls, 2);
  assert.equal(store[0].id, INITIAL_PARCELS[0].id);

  // Verify Alpine PostGIS fallback in queryPostgisLegalCorpusHybrid when pgvector is unavailable
  const seededChunks: Array<{
    chunk_id: string;
    diploma_pt: string;
    article_ref_pt: string;
    official_dre_url: string;
    verbatim_excerpt_pt: string;
    embedding_768: number[];
    fts_rank: number;
  }> = [];

  const alpinePool = {
    async query(sql: string, params?: unknown[]) {
      if (sql.includes("typname = 'vector'")) {
        return { rows: [{ has_vector: false }], rowCount: 1 };
      }
      if (sql.includes('SELECT COUNT(*)::text AS cnt FROM faixasegura.legal_corpus_chunks')) {
        return { rows: [{ cnt: '0' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO faixasegura.legal_corpus_chunks')) {
        assert.doesNotMatch(sql, /::vector/i, 'Must not cast ::vector when pgvector is absent');
        const p = params as [string, string, string, string, string, string[], string, number[]];
        seededChunks.push({
          chunk_id: p[0],
          diploma_pt: p[2],
          article_ref_pt: p[3],
          official_dre_url: p[4],
          verbatim_excerpt_pt: p[6],
          embedding_768: p[7],
          fts_rank: 0.45,
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM faixasegura.legal_corpus_chunks')) {
        assert.doesNotMatch(sql, /<=>/, 'Must not use <=> operator when pgvector is absent');
        return { rows: seededChunks, rowCount: seededChunks.length };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const citations = await queryPostgisLegalCorpusHybrid({
    pool: alpinePool,
    question: 'Qual a largura da faixa de gestão de combustível junto a edifícios?',
    topK: 2,
  });
  assert.ok(citations && citations.length === 2);
  assert.ok(seededChunks.length >= 5);
});
