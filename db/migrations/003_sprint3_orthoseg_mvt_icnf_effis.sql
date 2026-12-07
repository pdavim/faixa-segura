-- =============================================================================
-- Migration 003: Sprint 3 — Motor 3D OrthoSeg KVM + Cache PostGIS < 25 ms,
-- Vector Tiles MVT Nativo (ST_AsMVT), ICNF SGIFR Rede DFCI/Água & EFFIS VIIRS
-- Tickets: FS3-011, FS3-038, FS3-041, FS3-042, FS3-043, FS3-045, FS3-046
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS orthoseg;
CREATE SCHEMA IF NOT EXISTS faixasegura;

-- Ensure legacy pre-initialized volumes have updated_at / created_at on user_parcels
ALTER TABLE IF EXISTS faixasegura.user_parcels
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Ensure parent table orthoseg.processed_tiles exists even when db/schema_postgis.sql
-- was skipped on pre-existing PostgreSQL volumes before Migration 003 runs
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

CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_geom
    ON orthoseg.processed_tiles USING GIST (tile_geom);
CREATE INDEX IF NOT EXISTS idx_orthoseg_processed_tiles_profile_grid
    ON orthoseg.processed_tiles (profile, grid_x, grid_y);

ALTER TABLE IF EXISTS orthoseg.processed_tiles
    ADD COLUMN IF NOT EXISTS crowns_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS buildings_geojson JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS propagation_bridges_geojson JSONB,
    ADD COLUMN IF NOT EXISTS ortho_flight_date DATE,
    ADD COLUMN IF NOT EXISTS ortho_source_collection VARCHAR(64) NOT NULL DEFAULT 'DGT_ORTOS_25CM',
    ADD COLUMN IF NOT EXISTS anexo1_zone2_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS anexo1_zone3_json JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE IF EXISTS orthoseg.processed_tiles
    ALTER COLUMN crowns_geojson SET DEFAULT '[]'::jsonb,
    ALTER COLUMN buildings_geojson SET DEFAULT '[]'::jsonb;

-- FS3-043 / FS3-045: Individual segmented polygons per 200x200m EPSG:3763 tile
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

-- FS3-041: ICNF SGIFR Operational Water Points (1st Order) & Forest DFCI Road Network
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

-- FS3-038: EFFIS / Copernicus GWIS VIIRS 375m Thermal Anomalies & Active Burnt Perimeters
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

-- FS3-011: Native PostGIS Mapbox Vector Tile (.pbf) Generator (ST_AsMVT + ST_AsMVTGeom)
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
    -- Zoom-adaptive Douglas-Peucker simplification tolerance in WebMercator meters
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
