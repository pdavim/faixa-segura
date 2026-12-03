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
    user_id VARCHAR(128),
    label VARCHAR(120) NOT NULL,
    dico VARCHAR(4) NOT NULL,
    dicofre VARCHAR(6) NOT NULL,
    municipality VARCHAR(80) NOT NULL,
    district VARCHAR(60) NOT NULL,
    matrix_article VARCHAR(64),
    bupi_rgg_id VARCHAR(64),
    total_area_m2 NUMERIC(12,2) NOT NULL,
    avg_slope_pct NUMERIC(5,2) DEFAULT 0,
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
    clean_zone_geom GEOMETRY(MultiPolygon, 3763),
    third_party_zone_geom GEOMETRY(MultiPolygon, 3763),
    max_hazard_level SMALLINT DEFAULT 1,
    is_priority_parish BOOLEAN DEFAULT FALSE,
    casa_segura_score SMALLINT DEFAULT 0,
    client_revision INTEGER DEFAULT 1,

    -- Monitorização Satélite Copernicus Sentinel-2 L2A
    latest_ndvi NUMERIC(4,3),
    latest_ndmi NUMERIC(4,3),
    last_satellite_date DATE,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_parcels_geom ON user_parcels USING GIST (geom_3763);
CREATE INDEX IF NOT EXISTS idx_parcels_dico ON user_parcels (dico);

-- FS-018 + FS2-017: Trigger topológico automático ST_Force2D + ST_MakeValid + ST_Multi em EPSG:3763
CREATE OR REPLACE FUNCTION faixasegura.trg_sanitize_parcel_geometry()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.geom_3763 IS NOT NULL THEN
        NEW.geom_3763 := ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(NEW.geom_3763)), 3));
    END IF;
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
    semantic_summary_json JSONB NOT NULL,
    crowns_geojson JSONB NOT NULL,
    buildings_geojson JSONB NOT NULL,
    propagation_bridges_geojson JSONB,
    tile_geom GEOMETRY(Polygon, 3763) NOT NULL,
    processed_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_geom
    ON orthoseg.processed_tiles USING GIST (tile_geom);
CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_profile_grid
    ON orthoseg.processed_tiles (profile, grid_x, grid_y);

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
