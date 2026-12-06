-- =============================================================================
-- FAIXASEGURA · MIGRATION 004: SPRINT 4 (PAGAMENTOS REAIS STRIPE ESCROW + AT,
-- ANONIMIZAÇÃO RGPD ART.º 17.º, RAG DIÁRIO DA REPÚBLICA PGVECTOR + TSVECTOR,
-- ANTI-FRAUDE FOTOGRAMÉTRICA & PRAZOS LEGAIS ANUAIS VERSIONADOS)
-- Tickets: FS3-018, FS3-021, FS3-027, FS3-029, FS3-034, FS3-047, FS3-057
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE SCHEMA IF NOT EXISTS faixasegura;
SET search_path TO faixasegura, public;

-- 1. FS3-018: RGPD Art.º 17.º Cascade Anonymization without Foreign-Key Breakage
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

-- 2. FS3-021 & FS3-027: Stripe Connect KYC Gate + Embedded PaymentIntent Session State
CREATE TABLE IF NOT EXISTS faixasegura.provider_stripe_kyc_accounts (
    provider_id             VARCHAR(96) PRIMARY KEY,
    connected_account_id    VARCHAR(96) UNIQUE NOT NULL,
    charges_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    payouts_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    details_submitted       BOOLEAN NOT NULL DEFAULT FALSE,
    kyc_verified_at         TIMESTAMPTZ,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS faixasegura.escrow_payment_sessions (
    escrow_id                   VARCHAR(96) PRIMARY KEY,
    payment_intent_id           VARCHAR(128) UNIQUE,
    actor_uid                   VARCHAR(128),
    owner_pii_redacted          BOOLEAN NOT NULL DEFAULT FALSE,
    parcel_id                   VARCHAR(128),
    quote_id                    VARCHAR(96),
    bid_id                      VARCHAR(96),
    provider_id                 VARCHAR(96),
    connected_account_id        VARCHAR(96),
    amount_eur                  NUMERIC(12,2) NOT NULL,
    platform_fee_eur            NUMERIC(12,2) NOT NULL DEFAULT 0,
    net_contractor_payout_eur   NUMERIC(12,2) NOT NULL DEFAULT 0,
    preferred_method            VARCHAR(24) NOT NULL DEFAULT 'mb_way'
        CHECK (preferred_method IN ('mb_way', 'multibanco', 'card')),
    status                      VARCHAR(40) NOT NULL
        CHECK (status IN (
            'DIRECT_QUOTE_ONLY_NO_ESCROW',
            'UNCONFIGURED_REQUIRED_KEY',
            'PAYMENT_INTENT_CREATED',
            'CHECKOUT_CREATED',
            'HELD_IN_ESCROW',
            'RELEASED_TO_CONTRACTOR',
            'SUBSCRIPTION_ACTIVE'
        )),
    photogrammetric_homography_valid BOOLEAN,
    photogrammetric_inlier_ratio     NUMERIC(5,3),
    photogrammetric_structural_ssim  NUMERIC(5,3),
    at_invoice_id               VARCHAR(96),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_escrow_sessions_parcel
    ON faixasegura.escrow_payment_sessions (parcel_id);

-- 3. FS3-034: Faturação Certificada Autoridade Tributária (ATCUD + QR Portaria n.º 195/2020 + IVA 6% CIVA)
CREATE TABLE IF NOT EXISTS faixasegura.at_certified_invoices (
    invoice_id              VARCHAR(96) PRIMARY KEY,
    escrow_id               VARCHAR(96) REFERENCES faixasegura.escrow_payment_sessions(escrow_id) ON DELETE SET NULL,
    parcel_id               VARCHAR(128),
    invoicing_provider      VARCHAR(32) NOT NULL
        CHECK (invoicing_provider IN ('MOLONI', 'VENDUS', 'INVOICEXPRESS', 'PENDING_AT_CREDENTIALS')),
    invoice_number          VARCHAR(64),
    atcud_code              VARCHAR(64),
    at_qr_payload           TEXT,
    forestry_service_net_eur NUMERIC(12,2) NOT NULL DEFAULT 0,
    forestry_vat_rate_pct   NUMERIC(5,2) NOT NULL DEFAULT 6.00,
    forestry_vat_legal_ref  VARCHAR(120) NOT NULL DEFAULT 'Verba 4.1 / 5.4 da Lista I anexa ao CIVA (6%)',
    platform_fee_net_eur    NUMERIC(12,2) NOT NULL DEFAULT 0,
    platform_vat_rate_pct   NUMERIC(5,2) NOT NULL DEFAULT 23.00,
    total_gross_eur         NUMERIC(12,2) NOT NULL DEFAULT 0,
    status                  VARCHAR(32) NOT NULL
        CHECK (status IN ('ISSUED_AT_CERTIFIED', 'PENDING_AT_CREDENTIALS', 'PROVIDER_RECEIPT_VERIFIED')),
    issued_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. FS3-029: Corpus Integral Diário da República (pgvector + FTS Português BM25/tsvector)
CREATE TABLE IF NOT EXISTS faixasegura.legal_corpus_chunks (
    chunk_id            VARCHAR(96) PRIMARY KEY,
    diploma_pt          VARCHAR(180) NOT NULL,
    article_ref_pt      VARCHAR(160) NOT NULL,
    paragraph_ref_pt    VARCHAR(120),
    official_dre_url    VARCHAR(320) NOT NULL,
    verbatim_text_pt    TEXT NOT NULL,
    embedding           vector(768),
    fts_pt              tsvector GENERATED ALWAYS AS (
        to_tsvector(
            'portuguese',
            coalesce(diploma_pt, '') || ' ' ||
            coalesce(article_ref_pt, '') || ' ' ||
            coalesce(paragraph_ref_pt, '') || ' ' ||
            coalesce(verbatim_text_pt, '')
        )
    ) STORED,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_legal_corpus_fts_pt
    ON faixasegura.legal_corpus_chunks USING GIN (fts_pt);

CREATE INDEX IF NOT EXISTS idx_legal_corpus_embedding_hnsw
    ON faixasegura.legal_corpus_chunks USING hnsw (embedding vector_cosine_ops);

-- 5. FS3-057: Tabela de Prazos Regulamentares Anuais Versionados + Monitor RSS Diário da República
CREATE TABLE IF NOT EXISTS faixasegura.regulatory_deadlines_by_year (
    calendar_year           INTEGER PRIMARY KEY CHECK (calendar_year BETWEEN 2024 AND 2100),
    statutory_deadline_iso  DATE NOT NULL,
    dispatch_label_pt       VARCHAR(180) NOT NULL,
    official_dre_url        VARCHAR(320) NOT NULL,
    is_exceptional_extension BOOLEAN NOT NULL DEFAULT FALSE,
    source_rss_guid         VARCHAR(240),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO faixasegura.regulatory_deadlines_by_year (
    calendar_year,
    statutory_deadline_iso,
    dispatch_label_pt,
    official_dre_url,
    is_exceptional_extension
) VALUES
    (
        2025,
        '2025-05-31',
        'Decreto-Lei n.º 82/2021, Art.º 49.º (Prazo regra 31 de maio)',
        'https://diariodarepublica.pt/dr/detalhe/decreto-lei/82-2021-172745143',
        FALSE
    ),
    (
        2026,
        '2026-06-30',
        'Despacho n.º 3440/2026 (Prorrogação excecional SGIFR até 30 de junho de 2026)',
        'https://diariodarepublica.pt/dr/pesquisa?q=faixas+de+gest%C3%A3o+de+combust%C3%ADvel+2026',
        TRUE
    )
ON CONFLICT (calendar_year) DO NOTHING;
