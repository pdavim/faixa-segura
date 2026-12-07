import type { Pool } from 'pg';
import type {
  ComplianceCertificate,
  ForestryProvider,
  NeighborComplaintRecord,
  QuoteLead,
  RevokedCertificateHashRecord,
} from '../../../types/domain.ts';
import { getConnectedPgPool, withPgTransaction } from '../pgPool.ts';

export class CertificatesMarketplaceRepository {
  private readonly certificatesRef: ComplianceCertificate[];
  private readonly complaintsRef: NeighborComplaintRecord[];
  private readonly providersRef: ForestryProvider[];
  private readonly quotesRef: QuoteLead[];
  private readonly revokedHashesRef: RevokedCertificateHashRecord[];
  private readonly poolGetter: () => Pool | null;

  constructor(deps: {
    certificatesStore: ComplianceCertificate[];
    neighborComplaintsStore: NeighborComplaintRecord[];
    providersStore: ForestryProvider[];
    quotesStore: QuoteLead[];
    revokedCertificateHashesStore: RevokedCertificateHashRecord[];
    poolGetter?: () => Pool | null;
  }) {
    this.certificatesRef = deps.certificatesStore;
    this.complaintsRef = deps.neighborComplaintsStore;
    this.providersRef = deps.providersStore;
    this.quotesRef = deps.quotesStore;
    this.revokedHashesRef = deps.revokedCertificateHashesStore;
    this.poolGetter = deps.poolGetter ?? (() => getConnectedPgPool());
  }

  async hydrateFromPostgis(): Promise<void> {
    const pool = this.poolGetter();
    if (!pool) return;

    const quotesRes = await pool
      .query<{ payload_json: QuoteLead }>(
        'SELECT payload_json FROM faixasegura.quote_leads ORDER BY created_at DESC LIMIT 300'
      )
      .catch(() => null);
    if (quotesRes) {
      for (const row of quotesRes.rows) {
        if (row.payload_json?.id && !this.quotesRef.some((q) => q.id === row.payload_json.id)) {
          this.quotesRef.push(row.payload_json);
        }
      }
    }

    const revokedRes = await pool
      .query<{
        short_code: string;
        sha256_hash: string;
        ed25519_key_id: string | null;
        revoked_at: Date;
      }>('SELECT short_code, sha256_hash, ed25519_key_id, revoked_at FROM faixasegura.revoked_certificate_hashes')
      .catch(() => null);
    if (revokedRes) {
      for (const r of revokedRes.rows) {
        if (!this.revokedHashesRef.some((h) => h.shortCode === r.short_code)) {
          this.revokedHashesRef.push({
            shortCode: r.short_code,
            sha256Hash: r.sha256_hash,
            ed25519KeyId: r.ed25519_key_id ?? undefined,
            revokedAtIso: new Date(r.revoked_at).toISOString(),
            status: 'REDACTED_GDPR_ART17',
          });
        }
      }
    }
  }

  async saveCertificateTransactional(cert: ComplianceCertificate): Promise<ComplianceCertificate> {
    const idx = this.certificatesRef.findIndex((c) => c.shortCode === cert.shortCode);
    if (idx !== -1) {
      this.certificatesRef[idx] = cert;
    } else {
      this.certificatesRef.unshift(cert);
    }

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.compliance_certificates (
             short_code, owner_name, owner_nif, dico, dicofre, matrix_article, bupi_rgg_id,
             cleaned_area_m2, pir_level_at_work, execution_mode, contractor_name, contractor_nif,
             invoice_ref, sha256_hash, ed25519_signature, ed25519_public_key_pem,
             spatial_snapshot, photos_metadata, photos_json, issued_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12,
             $13, $14, $15, $16,
             $17::jsonb, $18::jsonb, $18::jsonb, $19::timestamptz
           )
           ON CONFLICT (short_code) DO NOTHING`,
          [
            cert.shortCode,
            cert.ownerName,
            cert.ownerNif,
            cert.dico,
            cert.dicofre,
            cert.matrixArticle,
            cert.bupiRggId,
            cert.cleanedAreaM2,
            cert.pirLevelAtWork,
            cert.executionMode,
            cert.contractorName ?? null,
            cert.contractorNif ?? null,
            cert.invoiceRef ?? null,
            cert.sha256Hash,
            cert.ed25519Signature ?? null,
            cert.ed25519PublicKeyPem ?? null,
            JSON.stringify(cert.spatialSnapshot),
            JSON.stringify(cert.photos),
            cert.issuedAt,
          ]
        );
      }, pool).catch(() => {});
    }

    return cert;
  }

  async saveNeighborComplaintTransactional(
    complaint: NeighborComplaintRecord
  ): Promise<NeighborComplaintRecord> {
    const idx = this.complaintsRef.findIndex((c) => c.reqCode === complaint.reqCode);
    if (idx !== -1) {
      this.complaintsRef[idx] = complaint;
    } else {
      this.complaintsRef.unshift(complaint);
    }

    const pool = this.poolGetter();
    if (pool && complaint.neighborPolygon.length >= 3) {
      const closed = [...complaint.neighborPolygon, complaint.neighborPolygon[0]].map((p) => [
        p.lon,
        p.lat,
      ]);
      const multiGeoJson = JSON.stringify({
        type: 'MultiPolygon',
        coordinates: [[closed]],
      });

      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.neighbor_complaints (
             req_code, municipality, parish, dicofre, complainant_name, complainant_nif,
             own_cert_ref, min_distance_facade_m, shrub_height_m, dominant_species,
             neighbor_ndvi, formal_petition_text, neighbor_geom_3763, issued_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10,
             $11, $12, ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($13), 4326), 3763)), $14::timestamptz
           )
           ON CONFLICT (req_code) DO NOTHING`,
          [
            complaint.reqCode,
            complaint.municipality,
            complaint.parish,
            complaint.dicofre,
            complaint.complainantName,
            complaint.complainantNif,
            complaint.ownCertRef ?? null,
            complaint.minDistanceFacadeM,
            complaint.shrubHeightM,
            complaint.dominantSpecies,
            complaint.neighborNdvi,
            complaint.formalPetitionText,
            multiGeoJson,
            complaint.issuedAt,
          ]
        );
      }, pool).catch(() => {});
    }

    return complaint;
  }

  async upsertQuoteLeadTransactional(lead: QuoteLead): Promise<QuoteLead> {
    const idx = this.quotesRef.findIndex((q) => q.id === lead.id);
    if (idx !== -1) {
      this.quotesRef[idx] = lead;
    } else {
      this.quotesRef.unshift(lead);
    }

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.quote_leads (
             id, parcel_external_id, parcel_label, municipality, dico,
             mandatory_clean_area_m2, total_area_m2, avg_slope_pct,
             owner_name, owner_phone, preferred_window, include_debris_removal,
             estimated_budget_range, matched_providers_count, onboarding_status,
             geohash6, status, payload_json, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8,
             $9, $10, $11, $12,
             $13, $14, $15,
             $16, $17, $18::jsonb, $19::timestamptz, NOW()
           )
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             payload_json = EXCLUDED.payload_json,
             updated_at = NOW()`,
          [
            lead.id,
            lead.parcelId,
            lead.parcelLabel,
            lead.municipality,
            lead.dico,
            lead.mandatoryCleanAreaM2,
            lead.totalAreaM2,
            lead.avgSlopePct,
            lead.ownerName,
            lead.ownerPhone,
            lead.preferredWindow,
            lead.includeDebrisRemoval,
            lead.estimatedBudgetRange,
            lead.matchedProvidersCount,
            lead.onboardingStatus ?? 'RECRUITING_PARTNERS_24_48H',
            lead.geohash6 ?? null,
            lead.status,
            JSON.stringify(lead),
            lead.createdAt,
          ]
        );
      }, pool).catch(() => {});
    }
    return lead;
  }

  async saveProviderTransactional(provider: ForestryProvider): Promise<ForestryProvider> {
    const idx = this.providersRef.findIndex((p) => p.nif === provider.nif || p.id === provider.id);
    if (idx !== -1) {
      this.providersRef[idx] = provider;
    } else {
      this.providersRef.unshift(provider);
    }

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.forestry_providers (
             nif, company_name, cae_code, phone_whatsapp, email,
             has_rc_insurance, has_spark_arrestor, has_icnf_oak_credential,
             machinery_tags, machinery, covered_dicos, min_area_m2, rating, completed_certificates, verified
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8,
             $9::text[], $9::text[], $10::text[], $11, $12, $13, $14
           )
           ON CONFLICT (nif) DO UPDATE SET
             company_name = EXCLUDED.company_name,
             phone_whatsapp = EXCLUDED.phone_whatsapp,
             email = EXCLUDED.email,
             machinery_tags = EXCLUDED.machinery_tags,
             machinery = EXCLUDED.machinery,
             covered_dicos = EXCLUDED.covered_dicos,
             verified = EXCLUDED.verified`,
          [
            provider.nif,
            provider.companyName,
            provider.caeCode,
            provider.phoneWhatsapp,
            provider.email,
            provider.hasRcInsurance,
            provider.hasSparkArrestor,
            provider.hasIcnfOakCredential,
            provider.machinery,
            provider.coveredDicos,
            provider.minAreaM2,
            provider.rating,
            provider.completedCertificates,
            provider.verified,
          ]
        );
      }, pool).catch(() => {});
    }
    return provider;
  }
}
