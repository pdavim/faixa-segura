-- =============================================================================
-- FaixaSegura Sprint 1 Migration (FS3-001, FS3-004, FS3-025, FS3-026)
-- Canonical PostgreSQL 16 + PostGIS 3.4 (EPSG:3763 ETRS89 / PT-TM06) Persistence,
-- Idempotent Stripe Webhook Ledger, Scoped SHA-256 B2B/B2G API Keys & B2G Chipper Protocols
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS faixasegura;
SET search_path TO faixasegura, public;

CREATE TABLE IF NOT EXISTS faixasegura.schema_migrations (
  version          VARCHAR(96) PRIMARY KEY,
  checksum_sha256  CHAR(64) NOT NULL,
  applied_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Allow deterministic string external IDs (e.g., parcel-*, BUPi RGG keys) alongside UUID PKs
-- and retain full JSONB snapshot for zero-loss transactional hydration
ALTER TABLE faixasegura.user_parcels
  ADD COLUMN IF NOT EXISTS external_id VARCHAR(128) UNIQUE,
  ADD COLUMN IF NOT EXISTS client_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS shared_viewer_uids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS shared_viewer_emails TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS payload_json JSONB;

CREATE INDEX IF NOT EXISTS idx_user_parcels_external_id
  ON faixasegura.user_parcels (external_id);

-- Transactional Marketplace Quote Leads (FS3-001)
CREATE TABLE IF NOT EXISTS faixasegura.quote_leads (
  id                       VARCHAR(96) PRIMARY KEY,
  parcel_external_id       VARCHAR(128) NOT NULL,
  parcel_label             VARCHAR(160) NOT NULL,
  municipality             VARCHAR(80) NOT NULL,
  dico                     CHAR(4) NOT NULL,
  mandatory_clean_area_m2  NUMERIC(12, 2) NOT NULL CHECK (mandatory_clean_area_m2 >= 0),
  total_area_m2            NUMERIC(12, 2) NOT NULL CHECK (total_area_m2 >= 0),
  avg_slope_pct            NUMERIC(5, 2) NOT NULL DEFAULT 0,
  owner_name               VARCHAR(140) NOT NULL,
  owner_phone              VARCHAR(40) NOT NULL,
  preferred_window         VARCHAR(80) NOT NULL,
  include_debris_removal   BOOLEAN NOT NULL DEFAULT FALSE,
  estimated_budget_range   VARCHAR(80) NOT NULL,
  matched_providers_count  INTEGER NOT NULL DEFAULT 0,
  onboarding_status        VARCHAR(40) NOT NULL DEFAULT 'RECRUITING_PARTNERS_24_48H',
  geohash6                 VARCHAR(12),
  status                   VARCHAR(24) NOT NULL DEFAULT 'OPEN'
                           CHECK (status IN ('OPEN', 'QUOTED', 'AWARDED', 'CLOSED')),
  payload_json             JSONB NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quote_leads_dico_status
  ON faixasegura.quote_leads (dico, status, created_at DESC);

-- Idempotent Stripe Webhook Event Ledger (FS3-004)
CREATE TABLE IF NOT EXISTS faixasegura.stripe_webhook_events (
  event_id         VARCHAR(128) PRIMARY KEY,
  event_type       VARCHAR(96) NOT NULL,
  payload_sha256   CHAR(64) NOT NULL,
  livemode         BOOLEAN NOT NULL DEFAULT FALSE,
  escrow_id        VARCHAR(96),
  processed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_processed
  ON faixasegura.stripe_webhook_events (processed_at DESC);

-- Scoped SHA-256 B2B InsurTech & B2G Municipal GTF API Keys (FS3-004)
CREATE TABLE IF NOT EXISTS faixasegura.b2b_b2g_api_keys (
  key_id              VARCHAR(64) PRIMARY KEY,
  key_sha256          CHAR(64) NOT NULL UNIQUE,
  owner_entity        VARCHAR(160) NOT NULL,
  scopes              TEXT[] NOT NULL DEFAULT '{}',
  dico_scope          CHAR(4),
  rate_limit_per_min  INTEGER NOT NULL DEFAULT 60 CHECK (rate_limit_per_min BETWEEN 1 AND 6000),
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_b2b_b2g_api_keys_active_hash
  ON faixasegura.b2b_b2g_api_keys (key_sha256)
  WHERE active = TRUE;

-- Official B2G Parish Chipper Protocols (FS3-026: distinguishes Juntas Aderentes vs Sem Protocolo)
CREATE TABLE IF NOT EXISTS faixasegura.b2g_parish_chipper_protocols (
  dicofre                VARCHAR(6) PRIMARY KEY,
  dico                   CHAR(4) NOT NULL,
  municipality           VARCHAR(80) NOT NULL,
  parish                 VARCHAR(180) NOT NULL,
  protocol_active        BOOLEAN NOT NULL DEFAULT FALSE,
  confirmed_next_date    DATE,
  schedule_window_pt     VARCHAR(180),
  gtf_contact_notice_pt  TEXT,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_b2g_parish_chipper_dico
  ON faixasegura.b2g_parish_chipper_protocols (dico, protocol_active);
