-- =============================================================================
-- MIGRATION 007 — RECONCILIAÇÃO INTEGRAL DE VOLUMES LEGADOS & REPOSITÓRIOS POSTGIS
-- Garante compatibilidade idempotente 100% em volumes PostgreSQL 16 + PostGIS 3.4
-- pré-inicializados (Alpine/Dokploy) entre todos os 5 repositórios transacionais,
-- cache espacial OrthoSeg 200x200m, MVT ST_AsMVT e corpus RAG Diário da República.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS faixasegura;
CREATE SCHEMA IF NOT EXISTS orthoseg;
SET search_path TO faixasegura, public;

-- 1. Reconciliação completa de faixasegura.user_parcels (todas as colunas de parcelsRepository + serverInfra)
CREATE TABLE IF NOT EXISTS faixasegura.user_parcels (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    external_id VARCHAR(128) UNIQUE,
    user_id VARCHAR(128),
    owner_firebase_uid VARCHAR(128),
    label VARCHAR(120) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    dicofre VARCHAR(6) NOT NULL,
    parish VARCHAR(120),
    municipality VARCHAR(80) NOT NULL,
    district VARCHAR(60) NOT NULL,
    matrix_article VARCHAR(64),
    bupi_rgg_id VARCHAR(64),
    land_class VARCHAR(32) DEFAULT 'FOREST_SCRUB',
    total_area_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
    avg_slope_pct NUMERIC(5,2) DEFAULT 0,
    has_eredes_line BOOLEAN DEFAULT FALSE,
    eredes_type VARCHAR(24) DEFAULT 'NONE',
    has_protected_oaks BOOLEAN DEFAULT FALSE,
    user_notes TEXT DEFAULT '',
    geom_3763 GEOMETRY(MultiPolygon, 3763) NOT NULL,
    zone1_immediate_m2 NUMERIC(12,2) DEFAULT 0,
    zone2_near_m2 NUMERIC(12,2) DEFAULT 0,
    zone3_extended_m2 NUMERIC(12,2) DEFAULT 0,
    mandatory_clean_area_m2 NUMERIC(12,2) DEFAULT 0,
    third_party_clean_area_m2 NUMERIC(12,2) DEFAULT 0,
    exempt_area_m2 NUMERIC(12,2) DEFAULT 0,
    zone1_geom GEOMETRY(MultiPolygon, 3763),
    zone2_geom GEOMETRY(MultiPolygon, 3763),
    zone3_geom GEOMETRY(MultiPolygon, 3763),
    zone_immediate_0_2m_geom GEOMETRY(MultiPolygon, 3763),
    zone_near_2_10m_geom GEOMETRY(MultiPolygon, 3763),
    zone_extended_10_50m_geom GEOMETRY(MultiPolygon, 3763),
    clean_zone_geom GEOMETRY(MultiPolygon, 3763),
    third_party_zone_geom GEOMETRY(MultiPolygon, 3763),
    max_hazard_level SMALLINT DEFAULT 1,
    is_priority_parish BOOLEAN DEFAULT FALSE,
    casa_segura_score SMALLINT DEFAULT 0,
    client_revision INTEGER NOT NULL DEFAULT 1,
    shared_viewer_uids TEXT[] NOT NULL DEFAULT '{}',
    shared_viewer_emails TEXT[] NOT NULL DEFAULT '{}',
    payload_json JSONB,
    owner_pii_redacted BOOLEAN NOT NULL DEFAULT FALSE,
    photo_blobs_purged_at TIMESTAMPTZ,
    latest_ndvi NUMERIC(4,3),
    latest_ndmi NUMERIC(4,3),
    bare_soil_index NUMERIC(4,3),
    latest_nbr NUMERIC(4,3),
    satellite_provenance VARCHAR(40) DEFAULT 'SERIE_REFERENCIA_CONTINGENCIA',
    last_satellite_date DATE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE faixasegura.user_parcels
    ADD COLUMN IF NOT EXISTS external_id VARCHAR(128) UNIQUE,
    ADD COLUMN IF NOT EXISTS user_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS owner_firebase_uid VARCHAR(128),
    ADD COLUMN IF NOT EXISTS parish VARCHAR(120),
    ADD COLUMN IF NOT EXISTS land_class VARCHAR(32) DEFAULT 'FOREST_SCRUB',
    ADD COLUMN IF NOT EXISTS total_area_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS avg_slope_pct NUMERIC(5,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS has_eredes_line BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS eredes_type VARCHAR(24) DEFAULT 'NONE',
    ADD COLUMN IF NOT EXISTS has_protected_oaks BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS user_notes TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS zone1_immediate_m2 NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS zone2_near_m2 NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS zone3_extended_m2 NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS mandatory_clean_area_m2 NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS third_party_clean_area_m2 NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS exempt_area_m2 NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS zone1_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS zone2_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS zone3_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS zone_immediate_0_2m_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS zone_near_2_10m_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS zone_extended_10_50m_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS clean_zone_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS third_party_zone_geom GEOMETRY(MultiPolygon, 3763),
    ADD COLUMN IF NOT EXISTS max_hazard_level SMALLINT DEFAULT 1,
    ADD COLUMN IF NOT EXISTS is_priority_parish BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS casa_segura_score SMALLINT DEFAULT 0,
    ADD COLUMN IF NOT EXISTS client_revision INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS shared_viewer_uids TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS shared_viewer_emails TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS payload_json JSONB,
    ADD COLUMN IF NOT EXISTS owner_pii_redacted BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS photo_blobs_purged_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS latest_ndvi NUMERIC(4,3),
    ADD COLUMN IF NOT EXISTS latest_ndmi NUMERIC(4,3),
    ADD COLUMN IF NOT EXISTS bare_soil_index NUMERIC(4,3),
    ADD COLUMN IF NOT EXISTS latest_nbr NUMERIC(4,3),
    ADD COLUMN IF NOT EXISTS satellite_provenance VARCHAR(40) DEFAULT 'SERIE_REFERENCIA_CONTINGENCIA',
    ADD COLUMN IF NOT EXISTS last_satellite_date DATE,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE faixasegura.user_parcels
    ALTER COLUMN total_area_m2 SET DEFAULT 0,
    ALTER COLUMN updated_at SET DEFAULT NOW(),
    ALTER COLUMN created_at SET DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_parcels_geom ON faixasegura.user_parcels USING GIST (geom_3763);
CREATE INDEX IF NOT EXISTS idx_parcels_dico ON faixasegura.user_parcels (dico);
CREATE INDEX IF NOT EXISTS idx_user_parcels_external_id ON faixasegura.user_parcels (external_id);
CREATE INDEX IF NOT EXISTS idx_user_parcels_updated_at ON faixasegura.user_parcels (updated_at DESC);

-- 2. Reconciliação de orthoseg.processed_tiles & orthoseg.detected_features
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
);

ALTER TABLE orthoseg.processed_tiles
    ADD COLUMN IF NOT EXISTS crowns_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS buildings_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS propagation_bridges_geojson JSONB,
    ADD COLUMN IF NOT EXISTS ortho_flight_date DATE,
    ADD COLUMN IF NOT EXISTS ortho_source_collection VARCHAR(64) NOT NULL DEFAULT 'DGT_ORTOS_25CM',
    ADD COLUMN IF NOT EXISTS anexo1_zone2_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS anexo1_zone3_json JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE orthoseg.processed_tiles
    ALTER COLUMN crowns_geojson SET DEFAULT '[]'::jsonb,
    ALTER COLUMN buildings_geojson SET DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_geom
    ON orthoseg.processed_tiles USING GIST (tile_geom);
CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_profile_grid
    ON orthoseg.processed_tiles (profile, grid_x, grid_y);

-- 3. Reconciliação de faixasegura.parcel_collaborators
CREATE TABLE IF NOT EXISTS faixasegura.parcel_collaborators (
    id VARCHAR(128) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    parcel_id VARCHAR(128) NOT NULL,
    owner_uid VARCHAR(128) NOT NULL,
    user_uid VARCHAR(128),
    collaborator_uid VARCHAR(128),
    collaborator_email VARCHAR(160) NOT NULL,
    collaborator_name VARCHAR(120) NOT NULL DEFAULT '',
    role VARCHAR(32) NOT NULL CHECK (role IN ('HEAD_OF_ESTATE', 'CO_HEIR', 'FAMILY_GUARDIAN')),
    telegram_chat_id VARCHAR(64),
    invite_token_hash VARCHAR(128),
    invite_token_sha256 VARCHAR(128),
    approved_quote_ids TEXT[] NOT NULL DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'REVOKED')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    invited_at TIMESTAMPTZ DEFAULT NOW(),
    accepted_at TIMESTAMPTZ
);

ALTER TABLE faixasegura.parcel_collaborators
    ALTER COLUMN id TYPE VARCHAR(128) USING id::text,
    ALTER COLUMN id SET DEFAULT gen_random_uuid()::text,
    ALTER COLUMN collaborator_name SET DEFAULT '',
    ALTER COLUMN collaborator_name DROP NOT NULL;

ALTER TABLE faixasegura.parcel_collaborators
    ADD COLUMN IF NOT EXISTS collaborator_uid VARCHAR(128),
    ADD COLUMN IF NOT EXISTS invite_token_sha256 VARCHAR(128),
    ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ DEFAULT NOW();

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'faixasegura'
          AND table_name = 'parcel_collaborators'
          AND column_name = 'invite_token_hash'
    ) THEN
        EXECUTE 'ALTER TABLE faixasegura.parcel_collaborators ALTER COLUMN invite_token_hash DROP NOT NULL';
    END IF;
END $$;

-- 4. Reconciliação de faixasegura.compliance_certificates, neighbor_complaints, forestry_providers & quote_leads
CREATE TABLE IF NOT EXISTS faixasegura.compliance_certificates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    short_code VARCHAR(48) UNIQUE NOT NULL,
    parcel_id UUID REFERENCES faixasegura.user_parcels(id) ON DELETE CASCADE,
    owner_name VARCHAR(120) NOT NULL,
    owner_nif VARCHAR(16) NOT NULL,
    dico VARCHAR(4),
    dicofre VARCHAR(12),
    matrix_article VARCHAR(64),
    bupi_rgg_id VARCHAR(64),
    cleaned_area_m2 NUMERIC(12,2) NOT NULL,
    pir_level_at_work SMALLINT NOT NULL,
    execution_mode VARCHAR(32),
    photos_metadata JSONB NOT NULL DEFAULT '[]'::jsonb,
    photos_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    spatial_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    contractor_name VARCHAR(120),
    contractor_nif VARCHAR(16),
    invoice_ref VARCHAR(40),
    sha256_hash CHAR(64) NOT NULL,
    ed25519_signature TEXT,
    ed25519_public_key_pem TEXT,
    ed25519_key_id VARCHAR(64),
    rfc3161_tsr_base64 TEXT,
    rfc3161_timestamp_iso TIMESTAMPTZ,
    casa_segura_score SMALLINT,
    certificate_status VARCHAR(32) NOT NULL DEFAULT 'VALID',
    owner_pii_redacted BOOLEAN NOT NULL DEFAULT FALSE,
    photo_blobs_purged_at TIMESTAMPTZ,
    certification_tier VARCHAR(40) NOT NULL DEFAULT 'ESSENTIAL_DL82',
    renewal_cycle_year SMALLINT NOT NULL DEFAULT 1,
    parent_year1_short_code VARCHAR(48),
    year1_waypoints_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    issued_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE faixasegura.compliance_certificates
    ALTER COLUMN short_code TYPE VARCHAR(48),
    ALTER COLUMN photos_metadata SET DEFAULT '[]'::jsonb;

ALTER TABLE faixasegura.compliance_certificates
    ADD COLUMN IF NOT EXISTS dico VARCHAR(4),
    ADD COLUMN IF NOT EXISTS dicofre VARCHAR(12),
    ADD COLUMN IF NOT EXISTS matrix_article VARCHAR(64),
    ADD COLUMN IF NOT EXISTS bupi_rgg_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS execution_mode VARCHAR(32),
    ADD COLUMN IF NOT EXISTS ed25519_public_key_pem TEXT,
    ADD COLUMN IF NOT EXISTS spatial_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS photos_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS faixasegura.neighbor_complaints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    req_code VARCHAR(48) UNIQUE NOT NULL,
    parcel_id UUID REFERENCES faixasegura.user_parcels(id) ON DELETE SET NULL,
    complainant_name VARCHAR(120) NOT NULL,
    complainant_nif VARCHAR(16) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    parish VARCHAR(120),
    dicofre VARCHAR(12) NOT NULL,
    own_cert_ref VARCHAR(48),
    min_distance_facade_m NUMERIC(6,2) NOT NULL,
    shrub_height_m NUMERIC(5,2),
    dominant_species VARCHAR(120),
    neighbor_ndvi NUMERIC(4,3),
    formal_petition_text TEXT,
    neighbor_geom_3763 GEOMETRY(MultiPolygon, 3763) NOT NULL,
    gtf_hmac_token VARCHAR(128),
    issued_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE faixasegura.neighbor_complaints
    ALTER COLUMN req_code TYPE VARCHAR(48),
    ALTER COLUMN dicofre TYPE VARCHAR(12);

ALTER TABLE faixasegura.neighbor_complaints
    ADD COLUMN IF NOT EXISTS parish VARCHAR(120),
    ADD COLUMN IF NOT EXISTS own_cert_ref VARCHAR(48),
    ADD COLUMN IF NOT EXISTS shrub_height_m NUMERIC(5,2),
    ADD COLUMN IF NOT EXISTS dominant_species VARCHAR(120),
    ADD COLUMN IF NOT EXISTS formal_petition_text TEXT;

CREATE TABLE IF NOT EXISTS faixasegura.forestry_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nif VARCHAR(16) UNIQUE NOT NULL,
    company_name VARCHAR(120) NOT NULL,
    cae_code VARCHAR(8) NOT NULL,
    phone_whatsapp VARCHAR(24) NOT NULL,
    email VARCHAR(120) NOT NULL,
    has_rc_insurance BOOLEAN NOT NULL DEFAULT TRUE,
    rc_policy_number VARCHAR(64),
    has_spark_arrestor BOOLEAN NOT NULL DEFAULT FALSE,
    has_icnf_oak_credential BOOLEAN NOT NULL DEFAULT FALSE,
    icnf_credential_code VARCHAR(64),
    machinery_tags TEXT[] NOT NULL DEFAULT '{}',
    machinery TEXT[] NOT NULL DEFAULT '{}',
    covered_dicos VARCHAR(4)[] NOT NULL DEFAULT '{}',
    min_area_m2 INTEGER DEFAULT 500,
    rating NUMERIC(3,2) DEFAULT 5.0,
    completed_certificates INTEGER DEFAULT 0,
    verified BOOLEAN NOT NULL DEFAULT FALSE,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE faixasegura.forestry_providers
    ALTER COLUMN machinery_tags SET DEFAULT '{}';

ALTER TABLE faixasegura.forestry_providers
    ADD COLUMN IF NOT EXISTS machinery TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS rating NUMERIC(3,2) DEFAULT 5.0,
    ADD COLUMN IF NOT EXISTS completed_certificates INTEGER DEFAULT 0,
    ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;

-- Widen quote_leads status check constraint to allow COMPLETED alongside OPEN, QUOTED, AWARDED, CLOSED
DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'faixasegura.quote_leads'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE faixasegura.quote_leads DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
EXCEPTION WHEN undefined_table THEN
    NULL;
END $$;

ALTER TABLE IF EXISTS faixasegura.quote_leads
    ADD CONSTRAINT quote_leads_status_check
    CHECK (status IN ('OPEN', 'QUOTED', 'AWARDED', 'COMPLETED', 'CLOSED'));

-- 5. Reconciliação de chipper_pickup_requests, geohash6_group_buy_leads, stripe_escrow_charges & gdpr_audit_log
CREATE TABLE IF NOT EXISTS faixasegura.chipper_pickup_requests (
    id VARCHAR(128) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    parcel_id VARCHAR(128) NOT NULL,
    owner_name VARCHAR(140),
    contact_phone VARCHAR(40),
    dico VARCHAR(4) NOT NULL,
    dicofre VARCHAR(12) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    parish VARCHAR(120) NOT NULL DEFAULT '',
    estimated_slash_m3 NUMERIC(8,2) NOT NULL CHECK (estimated_slash_m3 > 0),
    biomass_destination VARCHAR(40) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'AGUARDA_VIZINHOS',
    gate_pin_3763 GEOMETRY(Point, 3763) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE faixasegura.chipper_pickup_requests
    ALTER COLUMN id TYPE VARCHAR(128) USING id::text,
    ALTER COLUMN id SET DEFAULT gen_random_uuid()::text,
    ALTER COLUMN dicofre TYPE VARCHAR(12),
    ALTER COLUMN parish TYPE VARCHAR(120),
    ALTER COLUMN parish SET DEFAULT '';

ALTER TABLE faixasegura.chipper_pickup_requests
    ADD COLUMN IF NOT EXISTS owner_name VARCHAR(140),
    ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(40);

CREATE TABLE IF NOT EXISTS faixasegura.geohash6_group_buy_leads (
    id VARCHAR(128) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    geohash6 VARCHAR(12) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    parish VARCHAR(120) NOT NULL DEFAULT '',
    parcel_id VARCHAR(128) NOT NULL,
    actor_uid VARCHAR(128) NOT NULL,
    mandatory_clean_area_m2 NUMERIC(12,2) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
    centroid_3763 GEOMETRY(Point, 3763),
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (geohash6, parcel_id)
);

ALTER TABLE faixasegura.geohash6_group_buy_leads
    ALTER COLUMN id TYPE VARCHAR(128) USING id::text,
    ALTER COLUMN id SET DEFAULT gen_random_uuid()::text,
    ALTER COLUMN geohash6 TYPE VARCHAR(12),
    ALTER COLUMN parish TYPE VARCHAR(120),
    ALTER COLUMN parish SET DEFAULT '';

ALTER TABLE faixasegura.geohash6_group_buy_leads
    ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
    ADD COLUMN IF NOT EXISTS centroid_3763 GEOMETRY(Point, 3763);

CREATE INDEX IF NOT EXISTS idx_geohash6_group_buy_centroid_gist
    ON faixasegura.geohash6_group_buy_leads USING GIST (centroid_3763);

CREATE TABLE IF NOT EXISTS faixasegura.stripe_escrow_charges (
    escrow_id VARCHAR(96) PRIMARY KEY,
    id VARCHAR(96) UNIQUE,
    purpose VARCHAR(32) NOT NULL,
    actor_uid VARCHAR(128) NOT NULL,
    parcel_id VARCHAR(128),
    quote_id VARCHAR(96),
    bid_id VARCHAR(96),
    provider_id VARCHAR(96),
    connected_account_id VARCHAR(96),
    stripe_connected_account_id VARCHAR(96),
    transfer_group VARCHAR(128) NOT NULL DEFAULT '',
    stripe_transfer_group VARCHAR(128),
    amount_eur NUMERIC(10,2) NOT NULL DEFAULT 0,
    amount_cents BIGINT NOT NULL DEFAULT 0,
    platform_fee_eur NUMERIC(10,2) NOT NULL DEFAULT 0,
    platform_fee_cents BIGINT NOT NULL DEFAULT 0,
    net_contractor_payout_eur NUMERIC(10,2) NOT NULL DEFAULT 0,
    currency VARCHAR(8) NOT NULL DEFAULT 'EUR',
    payment_methods TEXT[] NOT NULL DEFAULT '{}',
    checkout_session_id VARCHAR(128),
    stripe_checkout_session_id VARCHAR(128),
    payment_intent_id VARCHAR(128),
    stripe_payment_intent_id VARCHAR(128),
    released_transfer_id VARCHAR(128),
    released_certificate_short_code VARCHAR(48),
    status VARCHAR(48) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'faixasegura.stripe_escrow_charges'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE faixasegura.stripe_escrow_charges DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
EXCEPTION WHEN undefined_table THEN
    NULL;
END $$;

ALTER TABLE faixasegura.stripe_escrow_charges
    ALTER COLUMN escrow_id TYPE VARCHAR(96),
    ALTER COLUMN status TYPE VARCHAR(48),
    ALTER COLUMN transfer_group SET DEFAULT '',
    ALTER COLUMN amount_eur SET DEFAULT 0;

ALTER TABLE faixasegura.stripe_escrow_charges
    ADD COLUMN IF NOT EXISTS id VARCHAR(96) UNIQUE,
    ADD COLUMN IF NOT EXISTS amount_cents BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS platform_fee_cents BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS currency VARCHAR(8) NOT NULL DEFAULT 'EUR',
    ADD COLUMN IF NOT EXISTS payment_methods TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS stripe_checkout_session_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS stripe_payment_intent_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS stripe_transfer_group VARCHAR(128),
    ADD COLUMN IF NOT EXISTS stripe_connected_account_id VARCHAR(96);

CREATE TABLE IF NOT EXISTS faixasegura.gdpr_audit_log (
    id VARCHAR(128) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    actor_uid VARCHAR(128) NOT NULL,
    actor_email VARCHAR(160),
    event_type VARCHAR(48) NOT NULL,
    resource_id VARCHAR(128) NOT NULL,
    summary_pt TEXT NOT NULL,
    ip_sha256 VARCHAR(128),
    prev_chain_hash CHAR(64) NOT NULL DEFAULT '0000000000000000000000000000000000000000000000000000000000000000',
    prev_hash_sha256 VARCHAR(64),
    entry_sha256_hash CHAR(64) UNIQUE NOT NULL,
    entry_hash_sha256 VARCHAR(64),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE faixasegura.gdpr_audit_log
    ALTER COLUMN id TYPE VARCHAR(128) USING id::text,
    ALTER COLUMN id SET DEFAULT gen_random_uuid()::text;

ALTER TABLE faixasegura.gdpr_audit_log
    ADD COLUMN IF NOT EXISTS ip_sha256 VARCHAR(128),
    ADD COLUMN IF NOT EXISTS prev_hash_sha256 VARCHAR(64),
    ADD COLUMN IF NOT EXISTS entry_hash_sha256 VARCHAR(64);
