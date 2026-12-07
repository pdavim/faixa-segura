-- =============================================================================
-- FAIXASEGURA · ESQUEMA ESPACIAL POSTGRESQL 16 + POSTGIS 3.4 (EDIÇÃO AUDITORIA 2026)
-- Sistema de Referência Oficial: ETRS89 / PT-TM06 (EPSG:3763 — Metros Exatos)
-- Quadro Legal: DL n.º 82/2021 (SGIFR) + Despacho n.º 675/2026 + Despacho n.º 3440/2026
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS faixasegura;
SET search_path TO faixasegura, public;

-- 1. Camadas Oficiais Pré-carregadas (COS Uso do Solo DGT + Perigosidade ICNF)
CREATE TABLE IF NOT EXISTS land_cover_zones (
    id BIGSERIAL PRIMARY KEY,
    cos_code VARCHAR(16) NOT NULL,
    land_class VARCHAR(24) NOT NULL CHECK (
        land_class IN ('FOREST_SCRUB', 'AGRICULTURE', 'URBAN_BUILT', 'WATER_ROCK')
    ),
    geom GEOMETRY(MultiPolygon, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cos_geom ON land_cover_zones USING GIST (geom);

CREATE TABLE IF NOT EXISTS fire_hazard_zones (
    id BIGSERIAL PRIMARY KEY,
    hazard_level SMALLINT NOT NULL CHECK (hazard_level BETWEEN 1 AND 5),
    is_priority_parish BOOLEAN DEFAULT FALSE,
    is_apps_zone BOOLEAN DEFAULT FALSE,
    geom GEOMETRY(MultiPolygon, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hazard_geom ON fire_hazard_zones USING GIST (geom);

-- FS-016 + FS2-010: Subdivisão espacial ST_Subdivide(..., 256), CLUSTER físico GIST e Índices Parciais para consultas < 5 ms
CREATE TABLE IF NOT EXISTS subdivided_hazard_zones (
    sub_id BIGSERIAL PRIMARY KEY,
    parent_zone_id BIGINT REFERENCES fire_hazard_zones(id) ON DELETE CASCADE,
    hazard_level SMALLINT NOT NULL,
    is_priority_parish BOOLEAN DEFAULT FALSE,
    geom_sub GEOMETRY(Polygon, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subdivided_hazard_geom ON subdivided_hazard_zones USING GIST (geom_sub);
CREATE INDEX IF NOT EXISTS idx_subdivided_hazard_critical_partial
    ON subdivided_hazard_zones USING GIST (geom_sub)
    WHERE hazard_level >= 4;
CLUSTER faixasegura.subdivided_hazard_zones USING idx_subdivided_hazard_geom;

CREATE TABLE IF NOT EXISTS subdivided_land_cover_zones (
    sub_id BIGSERIAL PRIMARY KEY,
    parent_cos_id BIGINT REFERENCES land_cover_zones(id) ON DELETE CASCADE,
    cos_code VARCHAR(16) NOT NULL,
    land_class VARCHAR(24) NOT NULL CHECK (
        land_class IN ('FOREST_SCRUB', 'AGRICULTURE', 'URBAN_BUILT', 'WATER_ROCK')
    ),
    geom_sub GEOMETRY(Polygon, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subdivided_cos_geom ON subdivided_land_cover_zones USING GIST (geom_sub);
CREATE INDEX IF NOT EXISTS idx_subdivided_cos_forest_partial
    ON subdivided_land_cover_zones USING GIST (geom_sub)
    WHERE land_class = 'FOREST_SCRUB';
CLUSTER faixasegura.subdivided_land_cover_zones USING idx_subdivided_cos_geom;

CREATE OR REPLACE FUNCTION faixasegura.trg_populate_subdivided_cos()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM faixasegura.subdivided_land_cover_zones WHERE parent_cos_id = NEW.id;
    INSERT INTO faixasegura.subdivided_land_cover_zones (parent_cos_id, cos_code, land_class, geom_sub)
    SELECT
        NEW.id,
        NEW.cos_code,
        NEW.land_class,
        (ST_Dump(ST_Subdivide(ST_MakeValid(ST_Force2D(NEW.geom)), 256))).geom::GEOMETRY(Polygon, 3763);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS populate_subdivided_cos_after_write ON land_cover_zones;
CREATE TRIGGER populate_subdivided_cos_after_write
AFTER INSERT OR UPDATE ON land_cover_zones
FOR EACH ROW EXECUTE FUNCTION faixasegura.trg_populate_subdivided_cos();

-- 2. Edifícios, Aglomerados, Carregadouros Florestais (10 m) e Servidões E-REDES Open Data (FS2-015, FS2-040)
CREATE TABLE IF NOT EXISTS external_receptors (
    id BIGSERIAL PRIMARY KEY,
    external_source_id VARCHAR(96) UNIQUE,
    receptor_type VARCHAR(32) NOT NULL CHECK (
        receptor_type IN (
            'ISOLATED_BUILDING',
            'POPULATION_CLUSTER',
            'TIMBER_DEPOT',
            'ROAD_RAIL',
            'EREDES_MV_LINE',
            'EREDES_HV_LINE'
        )
    ),
    voltage_kv NUMERIC(6,2),
    required_buffer_m SMALLINT NOT NULL,
    responsibility VARCHAR(24) NOT NULL CHECK (
        responsibility IN ('LANDOWNER', 'UTILITY_OR_MUNICIPALITY')
    ),
    synced_at TIMESTAMPTZ DEFAULT NOW(),
    geom GEOMETRY(Geometry, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_receptors_geom ON external_receptors USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_external_receptors_utility_partial
    ON external_receptors USING GIST (geom)
    WHERE responsibility = 'UTILITY_OR_MUNICIPALITY';

-- 3. Propriedades / Terrenos Registados pelos Utilizadores
CREATE TABLE IF NOT EXISTS user_parcels (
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

    -- Subdivisão técnica Despacho n.º 675/2026 (3 Coroas Concêntricas Exatas)
    zone1_immediate_m2 NUMERIC(12,2) DEFAULT 0,   -- 0 a 2 m (Faixa Inerte)
    zone2_near_m2 NUMERIC(12,2) DEFAULT 0,        -- 2 a 10 m (Interface Próxima)
    zone3_extended_m2 NUMERIC(12,2) DEFAULT 0,    -- 10 a 50 m / 100 m (Interface Alargada)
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
    client_revision INTEGER DEFAULT 1,

    -- Monitorização Satélite Copernicus Sentinel-2 L2A (CDSE Statistical API — FS2-041)
    latest_ndvi NUMERIC(4,3),
    latest_ndmi NUMERIC(4,3),
    bare_soil_index NUMERIC(4,3),
    latest_nbr NUMERIC(4,3),
    satellite_provenance VARCHAR(40) DEFAULT 'SERIE_REFERENCIA_CONTINGENCIA',
    last_satellite_date DATE,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_parcels_geom ON user_parcels USING GIST (geom_3763);
CREATE INDEX IF NOT EXISTS idx_parcels_dico ON user_parcels (dico);

-- FS-015 + FS-017 + FS2-017: Trigger topológico automático ST_Force2D + ST_MakeValid + ST_Multi em EPSG:3763 e sincronia das 3 coroas
CREATE OR REPLACE FUNCTION faixasegura.trg_sanitize_parcel_geometry()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.geom_3763 IS NOT NULL THEN
        NEW.geom_3763 := ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(NEW.geom_3763)), 3));
    END IF;
    NEW.zone_immediate_0_2m_geom := COALESCE(NEW.zone_immediate_0_2m_geom, NEW.zone1_geom);
    NEW.zone_near_2_10m_geom := COALESCE(NEW.zone_near_2_10m_geom, NEW.zone2_geom);
    NEW.zone_extended_10_50m_geom := COALESCE(NEW.zone_extended_10_50m_geom, NEW.zone3_geom);
    NEW.zone1_geom := COALESCE(NEW.zone1_geom, NEW.zone_immediate_0_2m_geom);
    NEW.zone2_geom := COALESCE(NEW.zone2_geom, NEW.zone_near_2_10m_geom);
    NEW.zone3_geom := COALESCE(NEW.zone3_geom, NEW.zone_extended_10_50m_geom);
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sanitize_parcel_geometry_before_write ON user_parcels;
CREATE TRIGGER sanitize_parcel_geometry_before_write
BEFORE INSERT OR UPDATE ON user_parcels
FOR EACH ROW EXECUTE FUNCTION faixasegura.trg_sanitize_parcel_geometry();

-- FS-036: Partilha Familiar Read-Only de Terrenos (Guardião Remoto / Emigrante)
CREATE TABLE IF NOT EXISTS family_parcel_shares (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parcel_id UUID REFERENCES user_parcels(id) ON DELETE CASCADE,
    owner_uid VARCHAR(128) NOT NULL,
    viewer_uid VARCHAR(128),
    viewer_email VARCHAR(160) NOT NULL,
    access_role VARCHAR(16) NOT NULL DEFAULT 'READ_ONLY' CHECK (access_role IN ('READ_ONLY')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (parcel_id, viewer_email)
);

-- 4. Autos Digitais de Conformidade Preventiva (SHA-256 + Assinatura Ed25519 + RFC 3161 TSA, FS-004, FS-057)
CREATE TABLE IF NOT EXISTS compliance_certificates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    short_code VARCHAR(24) UNIQUE NOT NULL,
    parcel_id UUID REFERENCES user_parcels(id) ON DELETE CASCADE,
    owner_name VARCHAR(120) NOT NULL,
    owner_nif VARCHAR(16) NOT NULL,
    cleaned_area_m2 NUMERIC(12,2) NOT NULL,
    pir_level_at_work SMALLINT NOT NULL,
    photos_metadata JSONB NOT NULL,
    contractor_name VARCHAR(120),
    contractor_nif VARCHAR(16),
    invoice_ref VARCHAR(40),
    sha256_hash CHAR(64) NOT NULL,
    ed25519_signature TEXT,
    ed25519_key_id VARCHAR(64),
    rfc3161_tsr_base64 TEXT,
    rfc3161_timestamp_iso TIMESTAMPTZ,
    casa_segura_score SMALLINT,
    issued_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Participações Técnicas de Prédios Confinantes ("Vizinho Incumpridor")
CREATE TABLE IF NOT EXISTS neighbor_complaints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    req_code VARCHAR(24) UNIQUE NOT NULL,
    parcel_id UUID REFERENCES user_parcels(id) ON DELETE SET NULL,
    complainant_name VARCHAR(120) NOT NULL,
    complainant_nif VARCHAR(16) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    dicofre VARCHAR(6) NOT NULL,
    min_distance_facade_m NUMERIC(6,2) NOT NULL,
    neighbor_ndvi NUMERIC(4,3),
    neighbor_geom_3763 GEOMETRY(MultiPolygon, 3763) NOT NULL,
    gtf_hmac_token VARCHAR(128),
    issued_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_neighbor_complaints_geom ON neighbor_complaints USING GIST (neighbor_geom_3763);

-- 6. Prestadores Florestais Certificados (/prestadores), Propostas & Escrow 30/70 (FS-026, FS-056, FS-059)
CREATE TABLE IF NOT EXISTS forestry_providers (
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
    machinery_tags TEXT[] NOT NULL,
    covered_dicos VARCHAR(4)[] NOT NULL,
    min_area_m2 INTEGER DEFAULT 500,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quote_bids (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    quote_id VARCHAR(64) NOT NULL,
    provider_id UUID REFERENCES forestry_providers(id) ON DELETE CASCADE,
    amount_eur NUMERIC(10,2) NOT NULL,
    collective_discount_pct NUMERIC(4,1) DEFAULT 0,
    proposed_start_date DATE NOT NULL,
    estimated_duration_hours NUMERIC(6,1) NOT NULL,
    machinery_committed VARCHAR(160) NOT NULL,
    notes_pt TEXT,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED')),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS escrow_milestones (
    escrow_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    quote_id VARCHAR(64) UNIQUE NOT NULL,
    bid_id UUID REFERENCES quote_bids(id) ON DELETE RESTRICT,
    total_amount_eur NUMERIC(10,2) NOT NULL,
    deposit_30_eur NUMERIC(10,2) NOT NULL,
    final_70_eur NUMERIC(10,2) NOT NULL,
    payment_rail VARCHAR(32) NOT NULL DEFAULT 'MBWAY_MULTIBANCO_ESCROW',
    status VARCHAR(32) NOT NULL DEFAULT 'AWAITING_DEPOSIT_30' CHECK (
        status IN ('AWAITING_DEPOSIT_30', 'FUNDED_IN_WORK', 'AWAITING_AFTER_AUDIT', 'RELEASED_100')
    ),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- FS-048: Active Learning HITL Feedback Loop (SegFormer / YOLO11 Fine-Tuning)
CREATE TABLE IF NOT EXISTS hitl_training_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parcel_id VARCHAR(128) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    payload_json JSONB NOT NULL,
    submitted_by_uid VARCHAR(128),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- FS-060: Áreas Integradas de Gestão da Paisagem (AIGP / Condomínio de Aldeia — Apoios Públicos)
CREATE TABLE IF NOT EXISTS aigp_grant_zones (
    id BIGSERIAL PRIMARY KEY,
    aigp_code VARCHAR(32) UNIQUE NOT NULL,
    program_name_pt VARCHAR(160) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    annual_support_eur_ha NUMERIC(8,2) NOT NULL DEFAULT 185.00,
    condominio_aldeia_active BOOLEAN DEFAULT TRUE,
    geom_3763 GEOMETRY(MultiPolygon, 3763)
);

-- FS-058: Agrupamento Coletivo de Vizinhos (ST_ClusterDBSCAN com raio de 500 m em EPSG:3763)
CREATE OR REPLACE VIEW faixasegura.v_collective_village_clusters AS
SELECT
    dico,
    municipality,
    ST_ClusterDBSCAN(geom_3763, eps := 500.0, minpoints := 2) OVER (PARTITION BY dico) AS cluster_num,
    id AS parcel_id,
    mandatory_clean_area_m2
FROM faixasegura.user_parcels;

-- FS2-038: Cache Espacial de Grelhas LiDAR DGT 50 cm (MDT-50cm / MDS-50cm -> CHM = MDS - MDT em EPSG:3763)
CREATE TABLE IF NOT EXISTS faixasegura.lidar_chm_tiles_cache (
    tile_key VARCHAR(96) PRIMARY KEY,
    stac_item_id VARCHAR(128) NOT NULL,
    revision_tag VARCHAR(16) NOT NULL DEFAULT 'v02',
    mdt_cog_url TEXT NOT NULL,
    mds_cog_url TEXT NOT NULL,
    gsd_cm SMALLINT NOT NULL DEFAULT 50,
    mean_chm_m NUMERIC(6,2) NOT NULL,
    p90_chm_m NUMERIC(6,2) NOT NULL,
    avg_slope_pct NUMERIC(5,2) NOT NULL,
    max_slope_pct NUMERIC(5,2) NOT NULL,
    chm_stats_json JSONB NOT NULL,
    tile_geom GEOMETRY(Polygon, 3763) NOT NULL,
    fetched_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_lidar_chm_tiles_geom
    ON faixasegura.lidar_chm_tiles_cache USING GIST (tile_geom);

-- FS2-043: Cache Partilhada OrthoSeg v2 (Mosaicos 200x200 m em EPSG:3763 para resposta < 25 ms em vizinhos)
CREATE SCHEMA IF NOT EXISTS orthoseg;

CREATE TABLE IF NOT EXISTS orthoseg.processed_tiles (
    tile_key VARCHAR(96) PRIMARY KEY,
    profile VARCHAR(32) NOT NULL DEFAULT 'FAIXA_SEGURA',
    grid_x INTEGER NOT NULL,
    grid_y INTEGER NOT NULL,
    gsd_cm SMALLINT NOT NULL DEFAULT 25,
    nir_band_used BOOLEAN NOT NULL DEFAULT TRUE,
    lidar_chm_used BOOLEAN NOT NULL DEFAULT TRUE,
    semantic_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    crowns_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
    buildings_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
    propagation_bridges_geojson JSONB,
    tile_geom GEOMETRY(Polygon, 3763) NOT NULL,
    processed_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_geom
    ON orthoseg.processed_tiles USING GIST (tile_geom);
CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_profile_grid
    ON orthoseg.processed_tiles (profile, grid_x, grid_y);

-- FS2-030: Histórico Oficial Plurianual ICNF / SGIF de Ocorrências e Área Ardida Municipal (Separado do Feed ANEPC SADO)
CREATE TABLE IF NOT EXISTS faixasegura.icnf_sgif_municipal_history (
    id BIGSERIAL PRIMARY KEY,
    dico VARCHAR(4) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    district VARCHAR(60) NOT NULL,
    report_year SMALLINT NOT NULL CHECK (report_year BETWEEN 2015 AND 2035),
    occurrences_total INTEGER NOT NULL CHECK (occurrences_total >= 0),
    forest_scrub_occurrences INTEGER NOT NULL CHECK (forest_scrub_occurrences >= 0),
    agricultural_occurrences INTEGER NOT NULL CHECK (agricultural_occurrences >= 0),
    burnt_area_ha NUMERIC(10,2) NOT NULL CHECK (burnt_area_ha >= 0),
    burnt_stand_ha NUMERIC(10,2) NOT NULL DEFAULT 0,
    burnt_shrub_ha NUMERIC(10,2) NOT NULL DEFAULT 0,
    source_code VARCHAR(32) NOT NULL DEFAULT 'ICNF_SGIF_OFICIAL',
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (dico, report_year)
);
CREATE INDEX IF NOT EXISTS idx_icnf_sgif_history_dico_year
    ON faixasegura.icnf_sgif_municipal_history (dico, report_year DESC);

-- 7. Função Determinística do Motor Espacial (< 25 ms em EPSG:3763)
CREATE OR REPLACE FUNCTION faixasegura.compute_parcel_fgc(p_parcel_wgs84 GEOMETRY)
RETURNS TABLE (
    total_area_m2 NUMERIC,
    zone1_immediate_m2 NUMERIC,
    zone2_near_m2 NUMERIC,
    zone3_extended_m2 NUMERIC,
    third_party_m2 NUMERIC,
    exempt_m2 NUMERIC,
    zones_geojson JSONB
) LANGUAGE plpgsql AS $$
DECLARE
    v_parcel GEOMETRY := ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_Transform(ST_SetSRID(p_parcel_wgs84, 4326), 3763))), 3));
    v_buildings GEOMETRY;
    v_timber_depots GEOMETRY;
    v_third_party GEOMETRY;
    v_outer_radius_m NUMERIC := 50.0;
    v_has_forest_cos BOOLEAN := TRUE;
    v_z1 GEOMETRY;
    v_z2 GEOMETRY;
    v_z3 GEOMETRY;
    v_exempt GEOMETRY;
BEGIN
    SELECT EXISTS (
        SELECT 1
          FROM subdivided_land_cover_zones c
         WHERE c.land_class = 'FOREST_SCRUB'
           AND ST_Intersects(c.geom_sub, v_parcel)
    ) INTO v_has_forest_cos;

    IF NOT v_has_forest_cos THEN
        v_outer_radius_m := 10.0; -- Art.º 49.º n.º 7 al. b) DL n.º 82/2021 (matriz exclusivamente agrícola)
    END IF;

    SELECT COALESCE(ST_Union(geom), ST_GeomFromText('POLYGON EMPTY', 3763))
      INTO v_buildings
      FROM external_receptors
     WHERE responsibility = 'LANDOWNER'
       AND receptor_type IN ('ISOLATED_BUILDING', 'POPULATION_CLUSTER')
       AND ST_DWithin(geom, v_parcel, 100.0);

    SELECT COALESCE(ST_Union(ST_Buffer(geom, 10.0)), ST_GeomFromText('POLYGON EMPTY', 3763))
      INTO v_timber_depots
      FROM external_receptors
     WHERE responsibility = 'LANDOWNER'
       AND receptor_type = 'TIMBER_DEPOT'
       AND ST_DWithin(geom, v_parcel, 15.0);

    SELECT COALESCE(ST_Intersection(v_parcel, ST_Union(ST_Buffer(geom, required_buffer_m))), ST_GeomFromText('POLYGON EMPTY', 3763))
      INTO v_third_party
      FROM external_receptors
     WHERE responsibility = 'UTILITY_OR_MUNICIPALITY'
       AND ST_DWithin(geom, v_parcel, 15.0);

    v_z1 := ST_Difference(ST_Intersection(v_parcel, ST_Buffer(v_buildings, 2.0)), v_third_party);
    v_z2 := ST_Difference(
        ST_Union(
            ST_Intersection(v_parcel, ST_Difference(ST_Buffer(v_buildings, 10.0), ST_Buffer(v_buildings, 2.0))),
            ST_Intersection(v_parcel, v_timber_depots)
        ),
        ST_Union(v_third_party, v_z1)
    );
    v_z3 := ST_Difference(
        ST_Intersection(v_parcel, ST_Difference(ST_Buffer(v_buildings, v_outer_radius_m), ST_Buffer(v_buildings, 10.0))),
        ST_Union(ARRAY[v_third_party, v_z1, v_z2])
    );
    v_exempt := ST_Difference(v_parcel, ST_Union(ARRAY[v_z1, v_z2, v_z3, v_third_party]));

    RETURN QUERY SELECT
        ROUND(ST_Area(v_parcel)::NUMERIC, 2),
        ROUND(ST_Area(v_z1)::NUMERIC, 2),
        ROUND(ST_Area(v_z2)::NUMERIC, 2),
        ROUND(ST_Area(v_z3)::NUMERIC, 2),
        ROUND(ST_Area(v_third_party)::NUMERIC, 2),
        ROUND(ST_Area(v_exempt)::NUMERIC, 2),
        jsonb_build_object(
            'zone1', ST_AsGeoJSON(ST_Transform(v_z1, 4326))::JSONB,
            'zone2', ST_AsGeoJSON(ST_Transform(v_z2, 4326))::JSONB,
            'zone3', ST_AsGeoJSON(ST_Transform(v_z3, 4326))::JSONB,
            'thirdParty', ST_AsGeoJSON(ST_Transform(v_third_party, 4326))::JSONB,
            'exempt', ST_AsGeoJSON(ST_Transform(v_exempt, 4326))::JSONB
        );
END;
$$;

-- ==============================================================================
-- SPRINT 5 — HERANÇAS INDIVISAS, STRIPE CONNECT ESCROW, ST_CLUSTERDBSCAN (1000 m),
-- PORTAL BASE (CPV 77200000-2 / 77312000-0) & AUDITORIA IMUTÁVEL RGPD
-- ==============================================================================

-- FS2-032: Partilha Multi-Titular ("Heranças Indivisas" & Guardião Familiar)
CREATE TABLE IF NOT EXISTS faixasegura.parcel_collaborators (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parcel_id VARCHAR(128) NOT NULL,
    owner_uid VARCHAR(128) NOT NULL,
    user_uid VARCHAR(128),
    collaborator_email VARCHAR(160) NOT NULL,
    collaborator_name VARCHAR(120) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('HEAD_OF_ESTATE', 'CO_HEIR', 'FAMILY_GUARDIAN')),
    telegram_chat_id VARCHAR(64),
    invite_token_hash CHAR(64) UNIQUE NOT NULL,
    approved_quote_ids TEXT[] NOT NULL DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'REVOKED')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    accepted_at TIMESTAMPTZ,
    UNIQUE (parcel_id, collaborator_email)
);
CREATE INDEX IF NOT EXISTS idx_parcel_collaborators_parcel
    ON faixasegura.parcel_collaborators (parcel_id, status);

-- FS2-033: Pagamentos Reais Stripe Checkout & Stripe Connect Escrow (MB WAY / Multibanco / Cartão)
CREATE TABLE IF NOT EXISTS faixasegura.stripe_escrow_charges (
    escrow_id VARCHAR(64) PRIMARY KEY,
    purpose VARCHAR(32) NOT NULL CHECK (
        purpose IN ('GUARDIAN_SUBSCRIPTION', 'B2B_LEAD_UNLOCK', 'ESCROW_CLEANING')
    ),
    actor_uid VARCHAR(128) NOT NULL,
    parcel_id VARCHAR(128),
    quote_id VARCHAR(64),
    bid_id VARCHAR(64),
    provider_id VARCHAR(64),
    connected_account_id VARCHAR(80),
    transfer_group VARCHAR(128) NOT NULL,
    amount_eur NUMERIC(10,2) NOT NULL,
    platform_fee_eur NUMERIC(10,2) NOT NULL DEFAULT 0,
    net_contractor_payout_eur NUMERIC(10,2) NOT NULL DEFAULT 0,
    checkout_session_id VARCHAR(128),
    payment_intent_id VARCHAR(128),
    released_transfer_id VARCHAR(128),
    released_certificate_short_code VARCHAR(32),
    status VARCHAR(32) NOT NULL CHECK (
        status IN (
            'UNCONFIGURED_REQUIRED_KEY',
            'CHECKOUT_CREATED',
            'HELD_IN_ESCROW',
            'RELEASED_TO_CONTRACTOR',
            'SUBSCRIPTION_ACTIVE'
        )
    ),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stripe_escrow_actor_parcel
    ON faixasegura.stripe_escrow_charges (actor_uid, parcel_id);

-- FS2-051: Radar Público de Desconto de Vizinhança Anonimizado (geohash6 ~1.2 km x 0.6 km)
CREATE TABLE IF NOT EXISTS faixasegura.geohash6_group_buy_leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    geohash6 VARCHAR(6) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    parish VARCHAR(80) NOT NULL,
    parcel_id VARCHAR(128) NOT NULL,
    actor_uid VARCHAR(128) NOT NULL,
    mandatory_clean_area_m2 NUMERIC(12,2) NOT NULL,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (geohash6, parcel_id)
);
CREATE INDEX IF NOT EXISTS idx_geohash6_group_buy
    ON faixasegura.geohash6_group_buy_leads (geohash6, dico);

-- FS2-055: Lotes Agregados de Leilão Reverso de Aldeia (ST_ClusterDBSCAN eps=1000m, minpoints=3 em EPSG:3763)
CREATE TABLE IF NOT EXISTS faixasegura.cluster_quote_bundles (
    bundle_id VARCHAR(64) PRIMARY KEY,
    cluster_index INTEGER NOT NULL,
    dico VARCHAR(4) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    parish VARCHAR(80) NOT NULL,
    eps_meters NUMERIC(8,2) NOT NULL DEFAULT 1000.0,
    min_points INTEGER NOT NULL DEFAULT 3,
    parcel_ids TEXT[] NOT NULL,
    quote_ids TEXT[] NOT NULL DEFAULT '{}',
    parcel_count INTEGER NOT NULL CHECK (parcel_count >= 3),
    total_clean_area_m2 NUMERIC(12,2) NOT NULL,
    total_clean_area_ha NUMERIC(10,4) NOT NULL,
    weighted_avg_slope_pct NUMERIC(5,2) NOT NULL,
    max_inter_parcel_distance_m NUMERIC(8,2) NOT NULL,
    mobilization_discount_pct NUMERIC(4,1) NOT NULL,
    estimated_bundle_value_eur NUMERIC(12,2) NOT NULL,
    centroid_3763 GEOMETRY(Point, 3763) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cluster_quote_bundles_geom
    ON faixasegura.cluster_quote_bundles USING GIST (centroid_3763);

CREATE OR REPLACE FUNCTION faixasegura.recompute_dbscan_quote_clusters(
    p_eps_m NUMERIC DEFAULT 1000.0,
    p_min_pts INTEGER DEFAULT 3
)
RETURNS TABLE (
    dico VARCHAR(4),
    cluster_cid INTEGER,
    parcel_count BIGINT,
    total_clean_area_m2 NUMERIC,
    total_clean_area_ha NUMERIC,
    max_inter_distance_m NUMERIC
) LANGUAGE sql AS $$
    WITH clustered AS (
        SELECT
            p.id,
            p.dico,
            p.mandatory_clean_area_m2,
            ST_Centroid(p.geom_3763) AS centroid_3763,
            ST_ClusterDBSCAN(ST_Centroid(p.geom_3763), eps := p_eps_m, minpoints := p_min_pts)
                OVER (PARTITION BY p.dico) AS cid
        FROM faixasegura.user_parcels p
    )
    SELECT
        c.dico,
        c.cid AS cluster_cid,
        COUNT(*) AS parcel_count,
        ROUND(SUM(c.mandatory_clean_area_m2)::NUMERIC, 2) AS total_clean_area_m2,
        ROUND((SUM(c.mandatory_clean_area_m2) / 10000.0)::NUMERIC, 4) AS total_clean_area_ha,
        ROUND(COALESCE(ST_MaxDistance(ST_Collect(c.centroid_3763), ST_Collect(c.centroid_3763)), 0)::NUMERIC, 2) AS max_inter_distance_m
    FROM clustered c
    WHERE c.cid IS NOT NULL
    GROUP BY c.dico, c.cid;
$$;

-- FS2-058: Contratos Públicos Portal BASE (CPV 77200000-2 Serviços Florestais & 77312000-0 Desmatação)
CREATE TABLE IF NOT EXISTS faixasegura.portal_base_forestry_contracts (
    contract_id VARCHAR(64) PRIMARY KEY,
    cpv_code VARCHAR(16) NOT NULL CHECK (cpv_code IN ('77200000-2', '77312000-0')),
    contracting_entity VARCHAR(160) NOT NULL,
    adjudicatario_name VARCHAR(160) NOT NULL,
    adjudicatario_nif VARCHAR(16) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    district VARCHAR(60) NOT NULL,
    signing_date DATE NOT NULL,
    contract_price_eur NUMERIC(12,2) NOT NULL CHECK (contract_price_eur > 0),
    estimated_area_ha NUMERIC(10,3) NOT NULL CHECK (estimated_area_ha > 0),
    unit_price_eur_ha NUMERIC(10,2) NOT NULL,
    ingested_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_portal_base_dico_date
    ON faixasegura.portal_base_forestry_contracts (dico, signing_date DESC);
CREATE INDEX IF NOT EXISTS idx_portal_base_adjudicatario_nif
    ON faixasegura.portal_base_forestry_contracts (adjudicatario_nif);

-- FS2-060: Registo Imutável de Auditoria (Append-Only) & Hashes Anonimizados de Certificados Revogados (RGPD Art.º 17.º)
CREATE TABLE IF NOT EXISTS faixasegura.gdpr_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_uid VARCHAR(128) NOT NULL,
    actor_email VARCHAR(160),
    event_type VARCHAR(48) NOT NULL,
    resource_id VARCHAR(128) NOT NULL,
    summary_pt TEXT NOT NULL,
    prev_chain_hash CHAR(64) NOT NULL,
    entry_sha256_hash CHAR(64) UNIQUE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gdpr_audit_actor_created
    ON faixasegura.gdpr_audit_log (actor_uid, created_at DESC);

CREATE OR REPLACE FUNCTION faixasegura.trg_prevent_audit_log_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'gdpr_audit_log is strictly append-only (UPDATE and DELETE are prohibited)';
END;
$$;

DROP TRIGGER IF EXISTS enforce_append_only_gdpr_audit_log ON faixasegura.gdpr_audit_log;
CREATE TRIGGER enforce_append_only_gdpr_audit_log
BEFORE UPDATE OR DELETE ON faixasegura.gdpr_audit_log
FOR EACH ROW EXECUTE FUNCTION faixasegura.trg_prevent_audit_log_mutation();

CREATE TABLE IF NOT EXISTS faixasegura.revoked_certificate_hashes (
    short_code VARCHAR(24) PRIMARY KEY,
    sha256_hash CHAR(64) NOT NULL,
    ed25519_key_id VARCHAR(64),
    status VARCHAR(32) NOT NULL DEFAULT 'REDACTED_GDPR_ART17',
    revoked_at TIMESTAMPTZ DEFAULT NOW()
);

-- ==============================================================================
-- SPRINT 6 — RFC 3161 TSA, ACTIVE LEARNING (cv_hitl_feedback), CHIPPER-DAY,
-- SUBSÍDIOS AIGP/OIGP, PÓS-INCÊNDIO dNBR & ASSISTENTE JURÍDICO RAG (pgvector)
-- ==============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pgvector extension unavailable on host; falling back to DOUBLE PRECISION[] embeddings';
END $$;

-- FS2-048: Pipeline de Active Learning Anonimizado (Opt-In RGPD Explícito -> COCO / GeoPackage)
CREATE TABLE IF NOT EXISTS faixasegura.cv_hitl_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ortho_tile_id VARCHAR(96) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    explicit_gdpr_opt_in BOOLEAN NOT NULL DEFAULT TRUE CHECK (explicit_gdpr_opt_in = TRUE),
    raw_ai_mask JSONB NOT NULL,
    hitl_corrected_geojson JSONB NOT NULL,
    tile_footprint_3763 GEOMETRY(Polygon, 3763),
    submitted_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cv_hitl_feedback_tile
    ON faixasegura.cv_hitl_feedback (ortho_tile_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_cv_hitl_feedback_geom
    ON faixasegura.cv_hitl_feedback USING GIST (tile_footprint_3763);

-- FS2-049: Coordenador Comunitário "Dia do Destroçador na Aldeia" (ChipperDay — Biotriturador Partilhado)
CREATE TABLE IF NOT EXISTS faixasegura.chipper_pickup_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parcel_id VARCHAR(128) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    dicofre VARCHAR(6) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    parish VARCHAR(80) NOT NULL,
    estimated_slash_m3 NUMERIC(8,2) NOT NULL CHECK (estimated_slash_m3 > 0),
    biomass_destination VARCHAR(40) NOT NULL CHECK (
        biomass_destination IN ('ESTILHA_COMPOSTAGEM_LOCAL', 'CENTRAL_BIOMASSA_MUNICIPAL')
    ),
    status VARCHAR(32) NOT NULL DEFAULT 'AGUARDA_VIZINHOS' CHECK (
        status IN ('AGUARDA_VIZINHOS', 'ROTA_ACIONADA_JUNTA')
    ),
    gate_pin_3763 GEOMETRY(Point, 3763) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chipper_pickup_dicofre
    ON faixasegura.chipper_pickup_requests (dicofre, status);
CREATE INDEX IF NOT EXISTS idx_chipper_pickup_geom
    ON faixasegura.chipper_pickup_requests USING GIST (gate_pin_3763);

-- FS2-056: Perímetros Oficiais DGT / Fundo Ambiental (AIGP, OIGP & Condomínio de Aldeia)
CREATE TABLE IF NOT EXISTS faixasegura.aigp_official_perimeters (
    perimeter_code VARCHAR(32) PRIMARY KEY,
    program_type VARCHAR(32) NOT NULL CHECK (
        program_type IN ('AIGP', 'OIGP', 'CONDOMINIO_ALDEIA', 'FUNDO_AMBIENTAL_SGIFR')
    ),
    title_pt VARCHAR(160) NOT NULL,
    managing_entity_pt VARCHAR(160) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    dicofre VARCHAR(6),
    funding_rate_pct NUMERIC(5,2) NOT NULL DEFAULT 80.0,
    annual_support_eur_ha NUMERIC(10,2) NOT NULL DEFAULT 195.00,
    application_deadline DATE NOT NULL,
    official_portal_url TEXT NOT NULL,
    geom_3763 GEOMETRY(MultiPolygon, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aigp_official_perimeters_geom
    ON faixasegura.aigp_official_perimeters USING GIST (geom_3763);

-- FS2-059: Perímetros Oficiais de Área Ardida ICNF / EFFIS & Avaliação Pós-Incêndio Sentinel-2 dNBR
CREATE TABLE IF NOT EXISTS faixasegura.icnf_burnt_perimeters (
    fire_id VARCHAR(48) PRIMARY KEY,
    fire_year SMALLINT NOT NULL CHECK (fire_year BETWEEN 2015 AND 2035),
    dico VARCHAR(4) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    ig_date DATE NOT NULL,
    ext_date DATE,
    burnt_area_ha NUMERIC(12,2) NOT NULL,
    mean_dnbr NUMERIC(5,3),
    geom_3763 GEOMETRY(MultiPolygon, 3763) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_icnf_burnt_perimeters_geom
    ON faixasegura.icnf_burnt_perimeters USING GIST (geom_3763);

-- FS2-066: Corpus Jurídico-Florestal Indexado em pgvector (DL 82/2021, Despacho 675/2026, DL 169/2001, PMDFCI)
CREATE TABLE IF NOT EXISTS faixasegura.sgifr_legal_rag_chunks (
    chunk_id VARCHAR(64) PRIMARY KEY,
    diploma_pt VARCHAR(120) NOT NULL,
    article_ref_pt VARCHAR(120) NOT NULL,
    municipality_dico VARCHAR(4),
    verbatim_text_pt TEXT NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
        EXECUTE 'ALTER TABLE faixasegura.sgifr_legal_rag_chunks ADD COLUMN IF NOT EXISTS embedding vector(768)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_sgifr_legal_rag_embedding_hnsw ON faixasegura.sgifr_legal_rag_chunks USING hnsw (embedding vector_cosine_ops)';
    ELSE
        EXECUTE 'ALTER TABLE faixasegura.sgifr_legal_rag_chunks ADD COLUMN IF NOT EXISTS embedding DOUBLE PRECISION[]';
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_sgifr_legal_rag_fts
    ON faixasegura.sgifr_legal_rag_chunks USING GIN (to_tsvector('portuguese', verbatim_text_pt));

-- =============================================================================
-- FS3-001, FS3-004, FS3-025 & FS3-026: Sprint 1 Canonical PostGIS & Security Tables
-- =============================================================================

CREATE TABLE IF NOT EXISTS faixasegura.schema_migrations (
    version          VARCHAR(96) PRIMARY KEY,
    checksum_sha256  CHAR(64) NOT NULL,
    applied_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE faixasegura.user_parcels
    ADD COLUMN IF NOT EXISTS external_id VARCHAR(128) UNIQUE,
    ADD COLUMN IF NOT EXISTS client_revision INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS shared_viewer_uids TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS shared_viewer_emails TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS payload_json JSONB;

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
                             CHECK (status IN ('OPEN', 'QUOTED', 'AWARDED', 'COMPLETED', 'CLOSED')),
    payload_json             JSONB NOT NULL,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.stripe_webhook_events (
    event_id         VARCHAR(128) PRIMARY KEY,
    event_type       VARCHAR(96) NOT NULL,
    payload_sha256   CHAR(64) NOT NULL,
    livemode         BOOLEAN NOT NULL DEFAULT FALSE,
    escrow_id        VARCHAR(96),
    processed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- =============================================================================
-- SPRINT 2 — CASCATA PREDIAL EM 3 NÍVEIS (1A DGT -> 1B BUPI RGG DEDUPLICADO -> 1C IFAP iSIP),
-- DEDUPLICAÇÃO MD5(ST_Normalize) & SOBREPOSIÇÕES RGG > 2% (FS3-013, FS3-016, FS3-031, FS3-037)
-- =============================================================================

ALTER TABLE faixasegura.external_receptors
    ADD COLUMN IF NOT EXISTS installation_type VARCHAR(16) NOT NULL DEFAULT 'AEREO'
        CHECK (installation_type IN ('AEREO', 'SUBTERRANEO')),
    ADD COLUMN IF NOT EXISTS positional_disclaimer_pt TEXT;

CREATE TABLE IF NOT EXISTS faixasegura.public_cadastre_dgt (
    id                  BIGSERIAL PRIMARY KEY,
    nip                 VARCHAR(64) NOT NULL UNIQUE,
    inspire_id          VARCHAR(96),
    dico                CHAR(4) NOT NULL,
    dicofre             VARCHAR(6),
    municipality        VARCHAR(80),
    parish              VARCHAR(120),
    matrix_article      VARCHAR(64),
    area_m2             NUMERIC(14, 2) NOT NULL CHECK (area_m2 > 0),
    geom_3763           GEOMETRY(MultiPolygon, 3763) NOT NULL,
    geom_norm_md5       CHAR(32) GENERATED ALWAYS AS (MD5(ST_AsBinary(ST_Normalize(geom_3763)))) STORED,
    synced_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_public_cadastre_dgt_geom
    ON faixasegura.public_cadastre_dgt USING GIST (geom_3763);
CREATE INDEX IF NOT EXISTS idx_public_cadastre_dgt_dico
    ON faixasegura.public_cadastre_dgt (dico);

CREATE TABLE IF NOT EXISTS faixasegura.public_bupi_rgg (
    id                          BIGSERIAL PRIMARY KEY,
    processo_rgg_id             VARCHAR(64) NOT NULL,
    dico                        CHAR(4) NOT NULL,
    dicofre                     VARCHAR(6),
    municipality                VARCHAR(80),
    parish                      VARCHAR(120),
    matrix_article              VARCHAR(64),
    area_m2                     NUMERIC(14, 2) NOT NULL CHECK (area_m2 > 0),
    geom_3763                   GEOMETRY(MultiPolygon, 3763) NOT NULL,
    geom_norm_md5               CHAR(32) GENERATED ALWAYS AS (MD5(ST_AsBinary(ST_Normalize(geom_3763)))) STORED UNIQUE,
    duplicate_process_ids       TEXT[] NOT NULL DEFAULT '{}',
    max_neighbor_overlap_m2     NUMERIC(14, 2) NOT NULL DEFAULT 0,
    max_neighbor_overlap_pct    NUMERIC(6, 2) NOT NULL DEFAULT 0,
    has_rgg_boundary_conflict   BOOLEAN NOT NULL DEFAULT FALSE,
    synced_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_public_bupi_rgg_geom
    ON faixasegura.public_bupi_rgg USING GIST (geom_3763);
CREATE INDEX IF NOT EXISTS idx_public_bupi_rgg_dico
    ON faixasegura.public_bupi_rgg (dico);
CREATE INDEX IF NOT EXISTS idx_public_bupi_rgg_conflict_partial
    ON faixasegura.public_bupi_rgg (dico)
    WHERE has_rgg_boundary_conflict = TRUE;

CREATE TABLE IF NOT EXISTS faixasegura.public_ifap_isip (
    id                      BIGSERIAL PRIMARY KEY,
    parcelario_id           VARCHAR(64) NOT NULL UNIQUE,
    occupation_code         VARCHAR(24) NOT NULL,
    occupation_label_pt     VARCHAR(160) NOT NULL,
    is_active_agriculture   BOOLEAN NOT NULL DEFAULT TRUE,
    dico                    CHAR(4) NOT NULL,
    dicofre                 VARCHAR(6),
    municipality            VARCHAR(80),
    area_m2                 NUMERIC(14, 2) NOT NULL CHECK (area_m2 > 0),
    geom_3763               GEOMETRY(MultiPolygon, 3763) NOT NULL,
    geom_norm_md5           CHAR(32) GENERATED ALWAYS AS (MD5(ST_AsBinary(ST_Normalize(geom_3763)))) STORED,
    synced_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_public_ifap_isip_geom
    ON faixasegura.public_ifap_isip USING GIST (geom_3763);
CREATE INDEX IF NOT EXISTS idx_public_ifap_isip_dico
    ON faixasegura.public_ifap_isip (dico);

CREATE OR REPLACE FUNCTION faixasegura.resolve_parcel_cascade_at_point(
    p_lon DOUBLE PRECISION,
    p_lat DOUBLE PRECISION
)
RETURNS TABLE (
    cascade_tier              VARCHAR(24),
    candidate_id              VARCHAR(96),
    reference_code            VARCHAR(96),
    dico                      CHAR(4),
    dicofre                   VARCHAR(6),
    municipality              VARCHAR(80),
    parish                    VARCHAR(120),
    area_m2                   NUMERIC,
    land_class_recommendation VARCHAR(24),
    ifap_crop_group_pt        VARCHAR(160),
    geom_norm_md5             CHAR(32),
    has_rgg_boundary_conflict BOOLEAN,
    overlap_area_m2           NUMERIC,
    overlap_pct               NUMERIC,
    geojson_wgs84             JSONB
) LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_pt_3763 GEOMETRY := ST_Transform(ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326), 3763);
    v_has_1a  BOOLEAN := FALSE;
    v_has_1b  BOOLEAN := FALSE;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM faixasegura.public_cadastre_dgt c WHERE ST_Contains(c.geom_3763, v_pt_3763)
    ) INTO v_has_1a;

    IF v_has_1a THEN
        RETURN QUERY
        SELECT
            '1A_DGT_CADASTRE'::VARCHAR(24),
            ('dgt-' || c.id)::VARCHAR(96),
            c.nip::VARCHAR(96),
            c.dico,
            c.dicofre,
            c.municipality,
            c.parish,
            ROUND(c.area_m2, 2),
            'FOREST_SCRUB'::VARCHAR(24),
            NULL::VARCHAR(160),
            c.geom_norm_md5,
            FALSE,
            0::NUMERIC,
            0::NUMERIC,
            ST_AsGeoJSON(ST_Transform(c.geom_3763, 4326))::JSONB
        FROM faixasegura.public_cadastre_dgt c
        WHERE ST_Contains(c.geom_3763, v_pt_3763)
        ORDER BY c.area_m2 ASC
        LIMIT 3;
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM faixasegura.public_bupi_rgg r WHERE ST_Contains(r.geom_3763, v_pt_3763)
    ) INTO v_has_1b;

    IF v_has_1b THEN
        RETURN QUERY
        SELECT
            '1B_BUPI_RGG'::VARCHAR(24),
            ('rgg-' || r.id)::VARCHAR(96),
            r.processo_rgg_id::VARCHAR(96),
            r.dico,
            r.dicofre,
            r.municipality,
            r.parish,
            ROUND(r.area_m2, 2),
            'FOREST_SCRUB'::VARCHAR(24),
            NULL::VARCHAR(160),
            r.geom_norm_md5,
            r.has_rgg_boundary_conflict,
            ROUND(r.max_neighbor_overlap_m2, 2),
            ROUND(r.max_neighbor_overlap_pct, 2),
            ST_AsGeoJSON(ST_Transform(r.geom_3763, 4326))::JSONB
        FROM faixasegura.public_bupi_rgg r
        WHERE ST_Contains(r.geom_3763, v_pt_3763)
        ORDER BY r.has_rgg_boundary_conflict DESC, r.area_m2 ASC
        LIMIT 5;
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        '1C_IFAP_ISIP'::VARCHAR(24),
        ('isip-' || i.id)::VARCHAR(96),
        i.parcelario_id::VARCHAR(96),
        i.dico,
        i.dicofre,
        i.municipality,
        NULL::VARCHAR(120),
        ROUND(i.area_m2, 2),
        (CASE WHEN i.is_active_agriculture THEN 'AGRICULTURE' ELSE 'FOREST_SCRUB' END)::VARCHAR(24),
        i.occupation_label_pt,
        i.geom_norm_md5,
        FALSE,
        0::NUMERIC,
        0::NUMERIC,
        ST_AsGeoJSON(ST_Transform(i.geom_3763, 4326))::JSONB
    FROM faixasegura.public_ifap_isip i
    WHERE ST_Contains(i.geom_3763, v_pt_3763)
    ORDER BY i.area_m2 ASC
    LIMIT 3;
END;
$$;

-- =============================================================================
-- 17. SPRINT 3: ORTHOSEG DETECTED FEATURES, ICNF SGIFR, EFFIS VIIRS & ST_AsMVT
-- =============================================================================

ALTER TABLE IF EXISTS orthoseg.processed_tiles
    ADD COLUMN IF NOT EXISTS ortho_flight_date DATE,
    ADD COLUMN IF NOT EXISTS ortho_source_collection VARCHAR(64) NOT NULL DEFAULT 'DGT_ORTOS_25CM',
    ADD COLUMN IF NOT EXISTS anexo1_zone2_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS anexo1_zone3_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS orthoseg.detected_features (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tile_key                VARCHAR(96) NOT NULL REFERENCES orthoseg.processed_tiles(tile_key) ON DELETE CASCADE,
    feature_kind            VARCHAR(32) NOT NULL
        CHECK (feature_kind IN (
            'TREE_CROWN',
            'ROOF_STRUCTURE',
            'ROOF_OCCLUDED_RECONSTRUCTED',
            'SHRUB_PATCH_ANEXO_I',
            'PROPAGATION_BRIDGE',
            'BARE_MINERAL_STRIP'
        )),
    external_feature_id     VARCHAR(96),
    confidence              NUMERIC(5,4) NOT NULL DEFAULT 0.85,
    height_p90_m            NUMERIC(6,2),
    ndvi_mean               NUMERIC(5,4),
    roof_overhang_m2        NUMERIC(10,2) NOT NULL DEFAULT 0,
    occluded_reconstructed  BOOLEAN NOT NULL DEFAULT FALSE,
    properties              JSONB NOT NULL DEFAULT '{}'::jsonb,
    geom_3763               GEOMETRY(Geometry, 3763) NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orthoseg_detected_features_tile_key
    ON orthoseg.detected_features (tile_key, feature_kind);
CREATE INDEX IF NOT EXISTS idx_orthoseg_detected_features_geom_gist
    ON orthoseg.detected_features USING GIST (geom_3763);

CREATE TABLE IF NOT EXISTS faixasegura.icnf_water_points (
    id                      VARCHAR(96) PRIMARY KEY,
    cod_ponto_agua          VARCHAR(64) NOT NULL,
    tipologia               VARCHAR(32) NOT NULL
        CHECK (tipologia IN ('HIDRANTE', 'CHARCA', 'TANQUE', 'RESERVATORIO_DFCI', 'CAPTACAO_FLUVIAL')),
    ordem_operacional       SMALLINT NOT NULL DEFAULT 1,
    capacidade_m3           NUMERIC(10,2),
    acesso_autotanque       BOOLEAN NOT NULL DEFAULT TRUE,
    dico                    CHAR(4),
    municipality            VARCHAR(120),
    geom_3763               GEOMETRY(Point, 3763) NOT NULL,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_icnf_water_points_geom_gist
    ON faixasegura.icnf_water_points USING GIST (geom_3763);

CREATE TABLE IF NOT EXISTS faixasegura.icnf_forest_road_network (
    id                      VARCHAR(96) PRIMARY KEY,
    rede_nivel              VARCHAR(32) NOT NULL
        CHECK (rede_nivel IN ('REDE_PRIMARIA_FGC', 'REDE_SECUNDARIA_VIARIA_10M', 'COLO_CUMEADA_CONTIGUO')),
    largura_faixa_m         NUMERIC(6,2) NOT NULL DEFAULT 10.0,
    designacao              VARCHAR(160),
    dico                    CHAR(4),
    geom_3763               GEOMETRY(MultiLineString, 3763) NOT NULL,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_icnf_forest_road_geom_gist
    ON faixasegura.icnf_forest_road_network USING GIST (geom_3763);

CREATE TABLE IF NOT EXISTS faixasegura.effis_thermal_anomalies (
    hotspot_id              VARCHAR(96) PRIMARY KEY,
    sensor                  VARCHAR(24) NOT NULL DEFAULT 'VIIRS_375M',
    frp_mw                  NUMERIC(10,2) NOT NULL DEFAULT 0,
    brightness_k            NUMERIC(8,2),
    confidence_label        VARCHAR(24) NOT NULL DEFAULT 'nominal',
    acquired_at             TIMESTAMPTZ NOT NULL,
    geom_3763               GEOMETRY(Point, 3763) NOT NULL,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_effis_thermal_geom_gist
    ON faixasegura.effis_thermal_anomalies USING GIST (geom_3763);

CREATE TABLE IF NOT EXISTS faixasegura.effis_burnt_perimeters (
    effis_fire_id           VARCHAR(96) PRIMARY KEY,
    municipality            VARCHAR(120),
    area_ha                 NUMERIC(12,2) NOT NULL DEFAULT 0,
    fire_date               TIMESTAMPTZ NOT NULL,
    last_update             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    geom_3763               GEOMETRY(MultiPolygon, 3763) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_effis_burnt_geom_gist
    ON faixasegura.effis_burnt_perimeters USING GIST (geom_3763);

CREATE OR REPLACE FUNCTION faixasegura.generate_layer_mvt_pbf(
    p_layer TEXT,
    p_z INTEGER,
    p_x INTEGER,
    p_y INTEGER,
    p_dico TEXT DEFAULT NULL
)
RETURNS BYTEA
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_bounds_3857 GEOMETRY;
    v_bounds_3763 GEOMETRY;
    v_simplify_tol_3857 DOUBLE PRECISION;
    v_mvt BYTEA;
BEGIN
    v_bounds_3857 := ST_TileEnvelope(p_z, p_x, p_y);
    v_bounds_3763 := ST_Transform(v_bounds_3857, 3763);
    v_simplify_tol_3857 := CASE
        WHEN p_z >= 17 THEN 0.0
        WHEN p_z >= 15 THEN 1.0
        WHEN p_z >= 13 THEN 4.0
        ELSE 12.0
    END;

    IF p_layer = 'cadastre_dgt' THEN
        SELECT ST_AsMVT(mvt_q, 'cadastre_dgt', 4096, 'geom') INTO v_mvt
        FROM (
            SELECT
                c.id,
                c.nip,
                c.dico,
                c.municipality,
                ROUND(c.area_m2, 1) AS area_m2,
                ST_AsMVTGeom(
                    CASE
                        WHEN v_simplify_tol_3857 > 0 THEN ST_SimplifyPreserveTopology(ST_Transform(c.geom_3763, 3857), v_simplify_tol_3857)
                        ELSE ST_Transform(c.geom_3763, 3857)
                    END,
                    v_bounds_3857,
                    4096,
                    64,
                    true
                ) AS geom
            FROM faixasegura.public_cadastre_dgt c
            WHERE c.geom_3763 && v_bounds_3763
              AND (p_dico IS NULL OR c.dico = p_dico)
            LIMIT 2500
        ) AS mvt_q
        WHERE mvt_q.geom IS NOT NULL;

    ELSIF p_layer = 'bupi_rgg' THEN
        SELECT ST_AsMVT(mvt_q, 'bupi_rgg', 4096, 'geom') INTO v_mvt
        FROM (
            SELECT
                r.id,
                r.processo_rgg_id,
                r.dico,
                r.municipality,
                r.has_rgg_boundary_conflict AS conflict,
                ROUND(r.area_m2, 1) AS area_m2,
                ST_AsMVTGeom(
                    CASE
                        WHEN v_simplify_tol_3857 > 0 THEN ST_SimplifyPreserveTopology(ST_Transform(r.geom_3763, 3857), v_simplify_tol_3857)
                        ELSE ST_Transform(r.geom_3763, 3857)
                    END,
                    v_bounds_3857,
                    4096,
                    64,
                    true
                ) AS geom
            FROM faixasegura.public_bupi_rgg r
            WHERE r.geom_3763 && v_bounds_3763
              AND (p_dico IS NULL OR r.dico = p_dico)
            LIMIT 2500
        ) AS mvt_q
        WHERE mvt_q.geom IS NOT NULL;

    ELSIF p_layer = 'municipal_parcels' THEN
        SELECT ST_AsMVT(mvt_q, 'municipal_parcels', 4096, 'geom') INTO v_mvt
        FROM (
            SELECT
                p.id::text AS parcel_id,
                p.label,
                p.bupi_rgg_id,
                p.dico,
                p.municipality,
                'MONITORED'::text AS compliance_status,
                ROUND(COALESCE(p.mandatory_clean_area_m2, 0), 1) AS clean_m2,
                ST_AsMVTGeom(
                    ST_Transform(p.geom_3763, 3857),
                    v_bounds_3857,
                    4096,
                    64,
                    true
                ) AS geom
            FROM faixasegura.user_parcels p
            WHERE p.geom_3763 && v_bounds_3763
              AND (p_dico IS NULL OR p.dico = p_dico)
            LIMIT 2500
        ) AS mvt_q
        WHERE mvt_q.geom IS NOT NULL;

    ELSIF p_layer = 'eredes_aerial' THEN
        SELECT ST_AsMVT(mvt_q, 'eredes_aerial', 4096, 'geom') INTO v_mvt
        FROM (
            SELECT
                er.id,
                er.receptor_type,
                er.required_buffer_m,
                ST_AsMVTGeom(
                    ST_Transform(er.geom, 3857),
                    v_bounds_3857,
                    4096,
                    64,
                    true
                ) AS geom
            FROM faixasegura.external_receptors er
            WHERE er.geom && v_bounds_3763
              AND er.receptor_type IN ('EREDES_MV_LINE', 'EREDES_HV_LINE')
              AND COALESCE(er.installation_type, 'AEREO') = 'AEREO'
            LIMIT 1500
        ) AS mvt_q
        WHERE mvt_q.geom IS NOT NULL;

    ELSIF p_layer = 'icnf_hazard' THEN
        SELECT ST_AsMVT(mvt_q, 'icnf_hazard', 4096, 'geom') INTO v_mvt
        FROM (
            SELECT
                rn.id,
                rn.rede_nivel,
                rn.largura_faixa_m,
                rn.designacao,
                ST_AsMVTGeom(
                    ST_Transform(rn.geom_3763, 3857),
                    v_bounds_3857,
                    4096,
                    64,
                    true
                ) AS geom
            FROM faixasegura.icnf_forest_road_network rn
            WHERE rn.geom_3763 && v_bounds_3763
              AND (p_dico IS NULL OR rn.dico = p_dico)
            LIMIT 1500
        ) AS mvt_q
        WHERE mvt_q.geom IS NOT NULL;

    ELSE
        v_mvt := ''::BYTEA;
    END IF;

    RETURN COALESCE(v_mvt, ''::BYTEA);
END;
$$;

-- =============================================================================
-- SPRINT 4: PAGAMENTOS STRIPE ESCROW + AT (ATCUD / IVA 6%), RGPD ART.º 17.º,
-- CORPUS DIÁRIO DA REPÚBLICA (PGVECTOR + TSVECTOR) & PRAZOS ANUAIS VERSIONADOS
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;
    END IF;
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

ALTER TABLE IF EXISTS faixasegura.user_parcels
    ADD COLUMN IF NOT EXISTS owner_pii_redacted BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS photo_blobs_purged_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS faixasegura.compliance_certificates
    ADD COLUMN IF NOT EXISTS certificate_status VARCHAR(32) NOT NULL DEFAULT 'VALID',
    ADD COLUMN IF NOT EXISTS owner_pii_redacted BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS photo_blobs_purged_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS faixasegura.revoked_certificate_hashes (
    short_code          VARCHAR(32) PRIMARY KEY,
    sha256_hash         CHAR(64) NOT NULL,
    ed25519_key_id      VARCHAR(64),
    status              VARCHAR(32) NOT NULL DEFAULT 'REVOKED_BY_OWNER'
        CHECK (status IN ('REVOKED_BY_OWNER', 'REDACTED_GDPR_ART17')),
    revoked_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.provider_stripe_kyc_accounts (
    provider_id             VARCHAR(96) PRIMARY KEY,
    connected_account_id    VARCHAR(96) UNIQUE NOT NULL,
    charges_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    payouts_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    details_submitted       BOOLEAN NOT NULL DEFAULT FALSE,
    kyc_verified_at         TIMESTAMPTZ,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.at_certified_invoices (
    invoice_id              VARCHAR(96) PRIMARY KEY,
    escrow_id               VARCHAR(96),
    parcel_id               VARCHAR(128),
    invoicing_provider      VARCHAR(32) NOT NULL,
    invoice_number          VARCHAR(64),
    atcud_code              VARCHAR(64),
    at_qr_payload           TEXT,
    forestry_service_net_eur NUMERIC(12,2) NOT NULL DEFAULT 0,
    forestry_vat_rate_pct   NUMERIC(5,2) NOT NULL DEFAULT 6.00,
    forestry_vat_legal_ref  VARCHAR(120) NOT NULL DEFAULT 'Verba 4.1 / 5.4 da Lista I anexa ao CIVA (6%)',
    platform_fee_net_eur    NUMERIC(12,2) NOT NULL DEFAULT 0,
    platform_vat_rate_pct   NUMERIC(5,2) NOT NULL DEFAULT 23.00,
    total_gross_eur         NUMERIC(12,2) NOT NULL DEFAULT 0,
    status                  VARCHAR(32) NOT NULL,
    issued_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.legal_corpus_chunks (
    chunk_id            VARCHAR(96) PRIMARY KEY,
    diploma_code        VARCHAR(64),
    diploma_pt          VARCHAR(180) NOT NULL,
    article_ref_pt      VARCHAR(160) NOT NULL,
    paragraph_ref_pt    VARCHAR(120),
    official_dre_url    VARCHAR(320) NOT NULL,
    keywords            TEXT[] NOT NULL DEFAULT '{}',
    verbatim_text_pt    TEXT NOT NULL DEFAULT '',
    verbatim_excerpt_pt TEXT NOT NULL DEFAULT '',
    fts_pt              tsvector GENERATED ALWAYS AS (
        to_tsvector(
            'portuguese',
            coalesce(diploma_pt, '') || ' ' ||
            coalesce(article_ref_pt, '') || ' ' ||
            coalesce(paragraph_ref_pt, '') || ' ' ||
            coalesce(verbatim_text_pt, '') || ' ' ||
            coalesce(verbatim_excerpt_pt, '')
        )
    ) STORED,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_legal_corpus_fts_pt
    ON faixasegura.legal_corpus_chunks USING GIN (fts_pt);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
        EXECUTE 'ALTER TABLE faixasegura.legal_corpus_chunks ADD COLUMN IF NOT EXISTS embedding vector(768)';
        EXECUTE 'ALTER TABLE faixasegura.legal_corpus_chunks ADD COLUMN IF NOT EXISTS embedding_768 vector(768)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_legal_corpus_embedding_hnsw ON faixasegura.legal_corpus_chunks USING hnsw (embedding vector_cosine_ops)';
    ELSE
        EXECUTE 'ALTER TABLE faixasegura.legal_corpus_chunks ADD COLUMN IF NOT EXISTS embedding DOUBLE PRECISION[]';
        EXECUTE 'ALTER TABLE faixasegura.legal_corpus_chunks ADD COLUMN IF NOT EXISTS embedding_768 DOUBLE PRECISION[]';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS faixasegura.regulatory_deadlines_by_year (
    calendar_year           INTEGER PRIMARY KEY CHECK (calendar_year BETWEEN 2024 AND 2100),
    statutory_deadline_iso  DATE NOT NULL,
    dispatch_label_pt       VARCHAR(180) NOT NULL,
    official_dre_url        VARCHAR(320) NOT NULL,
    is_exceptional_extension BOOLEAN NOT NULL DEFAULT FALSE,
    source_rss_guid         VARCHAR(240),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================================================
-- SPRINT 5: IBHS 2026 2-TIER, MANIFESTOS ICNF, AIGP ST_INTERSECTS, LINK TRATORISTA,
--           NOTIFICAÇÃO GNR/CÂMARA, WEBHOOK RECURSO INSURTECH & VRP DESTROÇADOR GTF
-- =============================================================================

ALTER TABLE faixasegura.compliance_certificates
    ADD COLUMN IF NOT EXISTS certification_tier VARCHAR(40) NOT NULL DEFAULT 'ESSENTIAL_DL82',
    ADD COLUMN IF NOT EXISTS renewal_cycle_year SMALLINT NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS parent_year1_short_code VARCHAR(40),
    ADD COLUMN IF NOT EXISTS year1_waypoints_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS faixasegura.icnf_forestry_manifests (
    manifest_id             VARCHAR(64) PRIMARY KEY,
    parcel_id               VARCHAR(96) NOT NULL,
    owner_uid               VARCHAR(128) NOT NULL,
    dicofre                 VARCHAR(12) NOT NULL,
    manifest_kind           VARCHAR(40) NOT NULL,
    centroid_3763           GEOMETRY(Point, 3763) NOT NULL,
    estimated_resinous_trees INTEGER NOT NULL DEFAULT 0,
    estimated_timber_m3     NUMERIC(10,2) NOT NULL DEFAULT 0,
    protected_quercus_count INTEGER NOT NULL DEFAULT 0,
    quercus_action          VARCHAR(40) NOT NULL DEFAULT 'NONE',
    payload_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.public_aigp_condominio_perimeters (
    perimeter_code          VARCHAR(64) PRIMARY KEY,
    program_type            VARCHAR(32) NOT NULL,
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

CREATE TABLE IF NOT EXISTS faixasegura.tractor_operator_work_tokens (
    token_id                VARCHAR(64) PRIMARY KEY,
    token_signature_hmac    VARCHAR(128) NOT NULL,
    parcel_id               VARCHAR(96) NOT NULL,
    quote_id                VARCHAR(96),
    created_by_uid          VARCHAR(128) NOT NULL,
    operator_label_pt       VARCHAR(160) NOT NULL DEFAULT 'Equipa de Sapadores / Tratorista',
    expires_at              TIMESTAMPTZ NOT NULL,
    status                  VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    sanitized_briefing_json JSONB NOT NULL,
    completion_photos_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
    completed_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.municipal_enforcement_notices (
    notice_id               VARCHAR(64) PRIMARY KEY,
    parcel_id               VARCHAR(96),
    actor_uid               VARCHAR(128),
    issuing_authority       VARCHAR(64) NOT NULL,
    notice_date_iso         DATE NOT NULL,
    voluntary_days          INTEGER NOT NULL,
    voluntary_deadline_iso  DATE NOT NULL,
    entity_type             VARCHAR(32) NOT NULL,
    fine_min_eur            NUMERIC(12,2) NOT NULL,
    fine_max_eur            NUMERIC(12,2) NOT NULL,
    coercive_surcharge_est_eur NUMERIC(12,2) NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.insurtech_mitigation_appeal_webhooks (
    subscription_id         VARCHAR(64) PRIMARY KEY,
    insurer_key_id          VARCHAR(96) NOT NULL,
    policy_ref              VARCHAR(96) NOT NULL,
    parcel_id               VARCHAR(96) NOT NULL,
    callback_url            VARCHAR(512) NOT NULL,
    policyholder_consent    BOOLEAN NOT NULL DEFAULT TRUE,
    active                  BOOLEAN NOT NULL DEFAULT TRUE,
    last_dispatched_at      TIMESTAMPTZ,
    last_http_status        INTEGER,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- =============================================================================
-- SPRINT 6: CORREDOR DE SOCORRO VFCI/VTTR, PAZ NA ESTREMA (ZERO PII),
--           RELATÓRIO ANUAL PME SGIFR (AGIF/ICNF) & QR FISCAL AT (PORTARIA 195/2020)
-- =============================================================================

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

-- =============================================================================
-- 21. ARTEX DUAL-GRAPH ARCHITECTURE & ESCROW RETESTER PROOF-GATE ([FS-056])
-- =============================================================================

CREATE TABLE IF NOT EXISTS faixasegura.asset_graph_nodes (
    asset_node_id               VARCHAR(160) PRIMARY KEY,
    node_kind                   VARCHAR(40) NOT NULL
        CHECK (node_kind IN (
            'CADASTRAL_PARCEL',
            'BUILDING_STRUCTURE',
            'WATER_COURSE_APA',
            'EREDES_AERIAL_CORRIDOR',
            'ORTHOSEG_TREE_CROWN',
            'PROPAGATION_BRIDGE'
        )),
    label_pt                    VARCHAR(240) NOT NULL,
    dico                        CHAR(4) NOT NULL,
    centroid_lat                NUMERIC(9,6) NOT NULL,
    centroid_lon                NUMERIC(9,6) NOT NULL,
    shared_parcel_ids           JSONB NOT NULL DEFAULT '[]'::jsonb,
    attributes_json             JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_asset_graph_nodes_dico_kind
    ON faixasegura.asset_graph_nodes (dico, node_kind);

CREATE TABLE IF NOT EXISTS faixasegura.asset_graph_edges (
    edge_id                     VARCHAR(240) PRIMARY KEY,
    from_asset_node_id          VARCHAR(160) NOT NULL
        REFERENCES faixasegura.asset_graph_nodes(asset_node_id) ON DELETE CASCADE,
    to_asset_node_id            VARCHAR(160) NOT NULL
        REFERENCES faixasegura.asset_graph_nodes(asset_node_id) ON DELETE CASCADE,
    relation                    VARCHAR(48) NOT NULL
        CHECK (relation IN (
            'CONTAINS_STRUCTURE',
            'INTERSECTS_50M_FGC_BUFFER',
            'BORDERS_NEIGHBOR_PARCEL',
            'CROSSED_BY_EREDES_CORRIDOR',
            'BORDERS_WATER_COURSE',
            'HAS_ORTHOSEG_CROWN',
            'CROWN_BRIDGE_TO_STRUCTURE'
        )),
    distance_m                  NUMERIC(10,2),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_asset_graph_edges_from_to
    ON faixasegura.asset_graph_edges (from_asset_node_id, to_asset_node_id);

CREATE TABLE IF NOT EXISTS faixasegura.compliance_exploration_events (
    event_node_id               VARCHAR(160) PRIMARY KEY,
    target_asset_node_id        VARCHAR(160) NOT NULL
        REFERENCES faixasegura.asset_graph_nodes(asset_node_id) ON DELETE CASCADE,
    parcel_id                   VARCHAR(128) NOT NULL,
    fire_season_year            SMALLINT NOT NULL CHECK (fire_season_year BETWEEN 2020 AND 2100),
    event_kind                  VARCHAR(40) NOT NULL
        CHECK (event_kind IN (
            'SEASONAL_FGC_INSPECTION',
            'GNR_GTF_NOTICE',
            'MARKETPLACE_QUOTE',
            'RETESTER_PROOF_VERDICT',
            'ED25519_CERTIFICATE'
        )),
    compliance_status           VARCHAR(32) NOT NULL
        CHECK (compliance_status IN (
            'OPEN_NON_COMPLIANT',
            'IN_REMEDIATION',
            'INCONCLUSIVE_REVIEW',
            'VERIFIED_COMPLIANT'
        )),
    actor_or_authority          VARCHAR(160) NOT NULL,
    proof_hash_sha256           CHAR(64),
    summary_pt                  TEXT NOT NULL,
    metadata_json               JSONB NOT NULL DEFAULT '{}'::jsonb,
    recorded_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_compliance_exploration_parcel_season
    ON faixasegura.compliance_exploration_events (parcel_id, fire_season_year, recorded_at DESC);

CREATE TABLE IF NOT EXISTS faixasegura.escrow_retester_verdicts (
    verdict_id                  VARCHAR(128) PRIMARY KEY,
    escrow_id                   VARCHAR(128) NOT NULL,
    parcel_id                   VARCHAR(128) NOT NULL,
    strict_verdict              VARCHAR(32) NOT NULL
        CHECK (strict_verdict IN ('CONFORME', 'AINDA_EM_INCUMPRIMENTO', 'INCONCLUSIVO')),
    workflow_state              VARCHAR(40) NOT NULL
        CHECK (workflow_state IN (
            'VERIFIED_READY_FOR_PAYOUT',
            'REOPENED_REMEDIATION_REQUIRED',
            'PENDING_HITL_ARBITRATION'
        )),
    escrow_release_authorized   BOOLEAN NOT NULL DEFAULT FALSE,
    ed25519_signing_authorized  BOOLEAN NOT NULL DEFAULT FALSE,
    gps_distance_m              NUMERIC(10,2) NOT NULL DEFAULT 0,
    azimuth_delta_deg           NUMERIC(6,2) NOT NULL DEFAULT 0,
    vlm_confidence              NUMERIC(5,4) NOT NULL DEFAULT 0,
    ndvi_drop                   NUMERIC(6,3),
    proof_bundle_sha256         CHAR(64) NOT NULL,
    reasons_json                JSONB NOT NULL DEFAULT '[]'::jsonb,
    certificate_short_code      VARCHAR(48),
    evaluated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_escrow_retester_verdicts_escrow
    ON faixasegura.escrow_retester_verdicts (escrow_id, evaluated_at DESC);

