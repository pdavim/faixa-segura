-- =============================================================================
-- Migration 005 — Sprint 5: Operação no Mato, Selo IBHS 2026, InsurTech & VRP GTF
-- Tickets: FS3-033, FS3-036, FS3-040, FS3-050, FS3-051, FS3-055, FS3-056
-- =============================================================================

BEGIN;

-- 1. FS3-033: Certificação em 2 Escalões (Essencial DL 82/2021 vs. Reforçado IBHS 2026) + Renovação Trienal
ALTER TABLE faixasegura.compliance_certificates
    ADD COLUMN IF NOT EXISTS certification_tier VARCHAR(40) NOT NULL DEFAULT 'ESSENTIAL_DL82'
        CHECK (certification_tier IN ('ESSENTIAL_DL82', 'ENHANCED_HOME_HARDENED')),
    ADD COLUMN IF NOT EXISTS renewal_cycle_year SMALLINT NOT NULL DEFAULT 1
        CHECK (renewal_cycle_year BETWEEN 1 AND 3),
    ADD COLUMN IF NOT EXISTS parent_year1_short_code VARCHAR(40),
    ADD COLUMN IF NOT EXISTS year1_waypoints_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. FS3-036: Manifesto de Corte de Resinosas (SiNMP Nemátodo) & Requerimento Prévio ICNF (Sobro/Azinho)
CREATE TABLE IF NOT EXISTS faixasegura.icnf_forestry_manifests (
    manifest_id             VARCHAR(64) PRIMARY KEY,
    parcel_id               VARCHAR(96) NOT NULL,
    owner_uid               VARCHAR(128) NOT NULL,
    dicofre                 VARCHAR(12) NOT NULL,
    manifest_kind           VARCHAR(40) NOT NULL
        CHECK (manifest_kind IN ('SINMP_RESINOUS_FELLING', 'QUERCUS_PRIOR_PERMIT', 'COMBINED_SINMP_AND_QUERCUS')),
    centroid_3763           GEOMETRY(Point, 3763) NOT NULL,
    estimated_resinous_trees INTEGER NOT NULL DEFAULT 0,
    estimated_timber_m3     NUMERIC(10,2) NOT NULL DEFAULT 0,
    protected_quercus_count INTEGER NOT NULL DEFAULT 0,
    quercus_action          VARCHAR(40) NOT NULL DEFAULT 'NONE',
    payload_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_icnf_manifests_parcel
    ON faixasegura.icnf_forestry_manifests (parcel_id, created_at DESC);

-- 3. FS3-040: Perímetros Oficiais AIGP / OIGP & Condomínio de Aldeia (ST_Intersects em EPSG:3763)
CREATE TABLE IF NOT EXISTS faixasegura.public_aigp_condominio_perimeters (
    perimeter_code          VARCHAR(64) PRIMARY KEY,
    program_type            VARCHAR(32) NOT NULL
        CHECK (program_type IN ('AIGP', 'OIGP', 'CONDOMINIO_ALDEIA')),
    designation_pt          VARCHAR(200) NOT NULL,
    dico                    VARCHAR(4) NOT NULL,
    dicofre                 VARCHAR(12),
    managing_entity_pt      VARCHAR(200) NOT NULL,
    funding_rate_pct        NUMERIC(5,2) NOT NULL DEFAULT 85.00,
    official_notice_ref     VARCHAR(160) NOT NULL,
    geom_3763               GEOMETRY(MultiPolygon, 3763) NOT NULL,
    synced_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aigp_condominio_geom_3763
    ON faixasegura.public_aigp_condominio_perimeters USING GIST (geom_3763);

CREATE OR REPLACE FUNCTION faixasegura.check_parcel_aigp_condominio_intersection(
    p_parcel_geom_3763 GEOMETRY
)
RETURNS TABLE (
    perimeter_code VARCHAR(64),
    program_type VARCHAR(32),
    designation_pt VARCHAR(200),
    managing_entity_pt VARCHAR(200),
    funding_rate_pct NUMERIC(5,2),
    intersected_area_m2 DOUBLE PRECISION
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        ap.perimeter_code,
        ap.program_type,
        ap.designation_pt,
        ap.managing_entity_pt,
        ap.funding_rate_pct,
        ST_Area(ST_Intersection(ap.geom_3763, p_parcel_geom_3763)) AS intersected_area_m2
    FROM faixasegura.public_aigp_condominio_perimeters ap
    WHERE ST_Intersects(ap.geom_3763, p_parcel_geom_3763)
    ORDER BY intersected_area_m2 DESC;
$$;

-- 4. FS3-050: Link Offline Sem Conta (48h) para Equipa de Sapadores / Operador de Trator (/obra/:token)
CREATE TABLE IF NOT EXISTS faixasegura.tractor_operator_work_tokens (
    token_id                VARCHAR(64) PRIMARY KEY,
    token_signature_hmac    VARCHAR(128) NOT NULL,
    parcel_id               VARCHAR(96) NOT NULL,
    quote_id                VARCHAR(96),
    created_by_uid          VARCHAR(128) NOT NULL,
    operator_label_pt       VARCHAR(160) NOT NULL DEFAULT 'Equipa de Sapadores / Tratorista',
    expires_at              TIMESTAMPTZ NOT NULL,
    status                  VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'COMPLETED', 'EXPIRED', 'REVOKED')),
    sanitized_briefing_json JSONB NOT NULL,
    completion_photos_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
    completed_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tractor_work_tokens_parcel
    ON faixasegura.tractor_operator_work_tokens (parcel_id, status, expires_at DESC);

-- 5. FS3-051: Registo Efêmero/Auditável de Simulações de Notificação Camarária / GNR SEPNA
CREATE TABLE IF NOT EXISTS faixasegura.municipal_enforcement_notices (
    notice_id               VARCHAR(64) PRIMARY KEY,
    parcel_id               VARCHAR(96),
    actor_uid               VARCHAR(128),
    issuing_authority       VARCHAR(64) NOT NULL,
    notice_date_iso         DATE NOT NULL,
    voluntary_days          INTEGER NOT NULL CHECK (voluntary_days BETWEEN 5 AND 90),
    voluntary_deadline_iso  DATE NOT NULL,
    entity_type             VARCHAR(32) NOT NULL CHECK (entity_type IN ('PESSOA_SINGULAR', 'PESSOA_COLETIVA')),
    fine_min_eur            NUMERIC(12,2) NOT NULL,
    fine_max_eur            NUMERIC(12,2) NOT NULL,
    coercive_surcharge_est_eur NUMERIC(12,2) NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. FS3-055: Webhooks InsurTech de Direito de Contraditório e Recurso Automático de Score
CREATE TABLE IF NOT EXISTS faixasegura.insurtech_mitigation_appeal_webhooks (
    subscription_id         VARCHAR(64) PRIMARY KEY,
    insurer_key_id          VARCHAR(96) NOT NULL,
    policy_ref              VARCHAR(96) NOT NULL,
    parcel_id               VARCHAR(96) NOT NULL,
    callback_url            VARCHAR(512) NOT NULL,
    policyholder_consent    BOOLEAN NOT NULL DEFAULT TRUE CHECK (policyholder_consent = TRUE),
    active                  BOOLEAN NOT NULL DEFAULT TRUE,
    last_dispatched_at      TIMESTAMPTZ,
    last_http_status        INTEGER,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_insurtech_appeal_webhooks_parcel
    ON faixasegura.insurtech_mitigation_appeal_webhooks (parcel_id, active);

-- 7. FS3-056: Planos VRP/TSP Diários Otimizados do Camião Destroçador Municipal / Junta
CREATE TABLE IF NOT EXISTS faixasegura.gtf_chipper_vrp_routes (
    route_id                VARCHAR(64) PRIMARY KEY,
    dico                    VARCHAR(4) NOT NULL,
    dicofre                 VARCHAR(12),
    truck_capacity_m3       NUMERIC(8,2) NOT NULL DEFAULT 18.00,
    total_stops             INTEGER NOT NULL DEFAULT 0,
    total_slash_m3          NUMERIC(10,2) NOT NULL DEFAULT 0,
    optimized_distance_km   NUMERIC(10,2) NOT NULL DEFAULT 0,
    distance_saved_pct      NUMERIC(5,2) NOT NULL DEFAULT 0,
    matrix_source           VARCHAR(40) NOT NULL DEFAULT 'OSRM_ROAD_NETWORK',
    trips_json              JSONB NOT NULL DEFAULT '[]'::jsonb,
    generated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
