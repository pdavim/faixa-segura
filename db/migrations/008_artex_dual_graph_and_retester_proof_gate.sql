-- =============================================================================
-- MIGRATION 008: ARTEX DUAL-GRAPH ARCHITECTURE & ESCROW RETESTER PROOF-GATE
-- Separates Multi-Year Shared Asset Graph (Parcels, Buildings, Water, E-REDES,
-- OrthoSeg Tree Crowns) from Seasonal Exploration/Compliance Graph & [FS-056]
-- Proof-Gate Retester Verdicts (EXIF + gemma3:4b + Sentinel-2 Delta-NDVI).
-- Note: Executed inside migrationRunner transaction (no nested BEGIN/COMMIT).
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS faixasegura;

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
