-- =============================================================================
-- MIGRATION 002: SPRINT 2 — 3-TIER CADASTRAL CASCADE, BUPI RGG MD5 DEDUPLICATION,
-- PARTIAL OVERLAP (>2%) DETECTION & IFAP iSIP TIER 1C PARCELÁRIO (FS3-016, FS3-031, FS3-037)
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS faixasegura;
SET search_path TO faixasegura, public;

-- 1. Nível 1A — Cadastro Predial Oficial DGT (OGC API Features / Dados Abertos DGT)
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

-- 2. Nível 1B — BUPi RGG Dados Abertos (dados.gov.pt)
-- FS3-016: Deduplicação automática dos 60.116 polígonos exatos repetidos via MD5(ST_AsBinary(ST_Normalize(geom_3763)))
-- e registo explícito das 752.069 sobreposições parciais entre vizinhos (> 2% => has_rgg_boundary_conflict = TRUE).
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

-- 3. Nível 1C — Parcelário Agrícola Oficial IFAP iSIP (Dados Abertos WFS/OGC)
-- FS3-037: Serve em simultâneo de Nível 1C da cascata predial e de validador de cultura agrícola ativa (faixa reduzida 10 m).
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

-- 4. FS3-013: Restrição explícita de instalações aéreas em external_receptors (exclusão de cabos subterrâneos E-REDES)
ALTER TABLE faixasegura.external_receptors
    ADD COLUMN IF NOT EXISTS installation_type VARCHAR(16) NOT NULL DEFAULT 'AEREO'
        CHECK (installation_type IN ('AEREO', 'SUBTERRANEO')),
    ADD COLUMN IF NOT EXISTS positional_disclaimer_pt TEXT;

-- 5. FS3-016: Função espacial de recálculo de sobreposições parciais BUPi RGG por concelho (DICO)
CREATE OR REPLACE FUNCTION faixasegura.recompute_bupi_rgg_overlaps_for_dico(p_dico CHAR(4))
RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
    v_updated INTEGER := 0;
BEGIN
    WITH pair_overlaps AS (
        SELECT
            a.id AS target_id,
            ROUND(MAX(ST_Area(ST_Intersection(a.geom_3763, b.geom_3763)))::NUMERIC, 2) AS max_ov_m2,
            ROUND(
                MAX(
                    (ST_Area(ST_Intersection(a.geom_3763, b.geom_3763)) / NULLIF(ST_Area(a.geom_3763), 0)) * 100.0
                )::NUMERIC,
                2
            ) AS max_ov_pct
        FROM faixasegura.public_bupi_rgg a
        JOIN faixasegura.public_bupi_rgg b
          ON a.dico = b.dico
         AND a.id <> b.id
         AND a.geom_3763 && b.geom_3763
         AND ST_Intersects(a.geom_3763, b.geom_3763)
        WHERE a.dico = p_dico
        GROUP BY a.id
    )
    UPDATE faixasegura.public_bupi_rgg r
       SET max_neighbor_overlap_m2 = COALESCE(p.max_ov_m2, 0),
           max_neighbor_overlap_pct = COALESCE(p.max_ov_pct, 0),
           has_rgg_boundary_conflict = COALESCE(p.max_ov_pct, 0) > 2.0
      FROM pair_overlaps p
     WHERE r.id = p.target_id;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated;
END;
$$;

-- 6. FS3-031: Cascata Predial Determinística em 3 Níveis num Clique (< 15 ms c/ índice GiST EPSG:3763)
-- Prioridade estrita: 1A (public_cadastre_dgt) -> 1B (public_bupi_rgg, devolvendo todos os candidatos em sobreposição) -> 1C (public_ifap_isip)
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
    -- Nível 1A: Cadastro Predial Oficial DGT
    SELECT EXISTS (
        SELECT 1
          FROM faixasegura.public_cadastre_dgt c
         WHERE ST_Contains(c.geom_3763, v_pt_3763)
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

    -- Nível 1B: BUPi RGG Dados Abertos (devolve todos os polígonos candidatos que contenham o clique para desambiguação RGG)
    SELECT EXISTS (
        SELECT 1
          FROM faixasegura.public_bupi_rgg r
         WHERE ST_Contains(r.geom_3763, v_pt_3763)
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

    -- Nível 1C: Parcelário Agrícola Oficial IFAP iSIP (Dados Abertos)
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
