-- =============================================================================
-- MIGRATION 006 — SPRINT 6: IA AVANÇADA (WALKAROUND VÍDEO 360°, FENOLOGIA DE
-- REBENTAÇÃO, COLOS TOPOGRÁFICOS MDT-50CM, PAZ NA ESTREMA, PME AUTÁRQUICO & QR AT)
-- Tickets: FS3-052, FS3-053, FS3-054, FS3-058, FS3-059, FS3-060, FS3-061,
--          FS3-062, FS3-063, FS3-064, FS3-065, FS3-066
-- =============================================================================

BEGIN;

-- FS3-052: Corredor Visual de Acesso de Meios de Socorro (>= 3,5 m x 4,0 m + baía de inversão 12 m + motobomba <= 150 m)
CREATE TABLE IF NOT EXISTS faixasegura.firefighter_access_corridors (
    corridor_id                 VARCHAR(96) PRIMARY KEY,
    parcel_id                   VARCHAR(128) NOT NULL,
    min_width_m                 NUMERIC(6,2) NOT NULL CHECK (min_width_m >= 0),
    min_vertical_clearance_m    NUMERIC(6,2) NOT NULL CHECK (min_vertical_clearance_m >= 0),
    turning_bay_diameter_m      NUMERIC(6,2) NOT NULL DEFAULT 12.00,
    turning_bay_compliant       BOOLEAN NOT NULL DEFAULT TRUE,
    corridor_compliant          BOOLEAN NOT NULL DEFAULT TRUE,
    nearest_water_point_id      VARCHAR(96),
    nearest_water_distance_m    NUMERIC(8,2),
    motobomba_reachable_150m    BOOLEAN NOT NULL DEFAULT FALSE,
    corridor_geom_3763          GEOMETRY(LineString, 3763),
    turning_bay_geom_3763       GEOMETRY(Point, 3763),
    diagnostics_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
    evaluated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_firefighter_access_parcel
    ON faixasegura.firefighter_access_corridors (parcel_id, evaluated_at DESC);
CREATE INDEX IF NOT EXISTS idx_firefighter_access_geom
    ON faixasegura.firefighter_access_corridors USING GIST (corridor_geom_3763);

-- FS3-059: Protocolo Anónimo de Verificação Cruzada "Paz na Estrema" (Zero PII)
CREATE TABLE IF NOT EXISTS faixasegura.neighbor_peace_attestations (
    attestation_hash            CHAR(64) PRIMARY KEY,
    dico                        CHAR(4) NOT NULL,
    peace_status                VARCHAR(40) NOT NULL
        CHECK (peace_status IN ('CERTIFIED_VALID', 'ESCROW_SCHEDULED_15D')),
    valid_until_iso             DATE NOT NULL,
    scheduled_window_days       SMALLINT,
    boundary_geom_3763          GEOMETRY(MultiPolygon, 3763) NOT NULL,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_neighbor_peace_geom_3763
    ON faixasegura.neighbor_peace_attestations USING GIST (boundary_geom_3763);
CREATE INDEX IF NOT EXISTS idx_neighbor_peace_dico_valid
    ON faixasegura.neighbor_peace_attestations (dico, valid_until_iso DESC);

-- FS3-060: Exportador de Relatório Anual PME (Programa Municipal de Execução SGIFR — AGIF / ICNF)
CREATE TABLE IF NOT EXISTS faixasegura.municipal_pme_annual_exports (
    export_id                   VARCHAR(96) PRIMARY KEY,
    dico                        CHAR(4) NOT NULL,
    municipality                VARCHAR(120) NOT NULL,
    reporting_year              INTEGER NOT NULL CHECK (reporting_year BETWEEN 2024 AND 2100),
    citizen_certified_ha        NUMERIC(12,4) NOT NULL DEFAULT 0,
    operator_escrow_ha          NUMERIC(12,4) NOT NULL DEFAULT 0,
    municipal_coercive_ha       NUMERIC(12,4) NOT NULL DEFAULT 0,
    total_executed_ha           NUMERIC(12,4) NOT NULL DEFAULT 0,
    annual_target_ha            NUMERIC(12,4) NOT NULL DEFAULT 0,
    execution_rate_pct          NUMERIC(6,2) NOT NULL DEFAULT 0,
    agif_icnf_schema_version    VARCHAR(32) NOT NULL DEFAULT 'PME-SGIFR-2026.1',
    report_summary_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
    generated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_municipal_pme_dico_year
    ON faixasegura.municipal_pme_annual_exports (dico, reporting_year DESC);

-- FS3-066: Reconhecimento Ótico Determinístico de Faturas Florestais via QR Code Fiscal AT (Portaria n.º 195/2020)
CREATE TABLE IF NOT EXISTS faixasegura.verified_at_forestry_invoices (
    verification_id             VARCHAR(96) PRIMARY KEY,
    parcel_id                   VARCHAR(128),
    issuer_nif                  CHAR(9) NOT NULL,
    buyer_nif                   VARCHAR(20),
    invoice_date_iso            DATE NOT NULL,
    document_type               VARCHAR(16) NOT NULL,
    document_number             VARCHAR(64) NOT NULL,
    atcud                       VARCHAR(64) NOT NULL,
    gross_total_eur             NUMERIC(12,2) NOT NULL CHECK (gross_total_eur >= 0),
    vat_total_eur               NUMERIC(12,2) NOT NULL DEFAULT 0,
    reduced_vat_6pct_base_eur   NUMERIC(12,2) NOT NULL DEFAULT 0,
    verified_forestry_cae       VARCHAR(16) NOT NULL,
    at_cert_number              VARCHAR(16),
    qr_payload_sha256           CHAR(64) NOT NULL UNIQUE,
    awarded_seal_pt             VARCHAR(120) NOT NULL DEFAULT 'Intervenção Comprovada por Fatura Certificada AT',
    verified_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_verified_at_forestry_invoices_parcel
    ON faixasegura.verified_at_forestry_invoices (parcel_id, invoice_date_iso DESC);

COMMIT;
