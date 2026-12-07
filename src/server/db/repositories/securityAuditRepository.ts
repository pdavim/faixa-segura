import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { GdprAuditEvent } from '../../../types/domain.ts';
import { appendGdprAuditEvent } from '../../services/gdprComplianceService.ts';
import { getConnectedPgPool, withPgTransaction } from '../pgPool.ts';

export interface ScopedApiKeyRecord {
  keyId: string;
  keySha256: string;
  ownerEntity: string;
  scopes: string[];
  dicoScope?: string;
  rateLimitPerMin: number;
  active: boolean;
}

export interface ApiKeyVerificationResult {
  valid: boolean;
  keyId?: string;
  ownerEntity?: string;
  scopes?: string[];
  dicoScope?: string;
  rateLimitPerMin?: number;
  reason?:
    | 'API_KEY_MISSING'
    | 'API_KEY_UNCONFIGURED'
    | 'API_KEY_INVALID'
    | 'API_KEY_SCOPE_FORBIDDEN'
    | 'API_KEY_DICO_FORBIDDEN';
}

export function computeApiKeySha256Hex(rawApiKey: string): string {
  return crypto.createHash('sha256').update(rawApiKey.trim(), 'utf8').digest('hex');
}

function constantTimeHexEquals(hexA: string, hexB: string): boolean {
  if (hexA.length !== 64 || hexB.length !== 64) return false;
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class SecurityAuditRepository {
  private readonly auditLogRef: GdprAuditEvent[];
  private readonly registeredApiKeys = new Map<string, ScopedApiKeyRecord>();
  private readonly poolGetter: () => Pool | null;

  constructor(deps: {
    auditLogStore: GdprAuditEvent[];
    poolGetter?: () => Pool | null;
  }) {
    this.auditLogRef = deps.auditLogStore;
    this.poolGetter = deps.poolGetter ?? (() => getConnectedPgPool());
  }

  async registerScopedApiKey(params: {
    keyId: string;
    rawApiKey?: string;
    keySha256?: string;
    ownerEntity: string;
    scopes: string[];
    dicoScope?: string;
    rateLimitPerMin?: number;
  }): Promise<ScopedApiKeyRecord> {
    const resolvedHash = params.keySha256
      ? params.keySha256.trim().toLowerCase()
      : computeApiKeySha256Hex(params.rawApiKey ?? '');
    if (resolvedHash.length !== 64) {
      throw new Error('Hash SHA-256 inválido para chave API B2B/B2G.');
    }

    const record: ScopedApiKeyRecord = {
      keyId: params.keyId,
      keySha256: resolvedHash,
      ownerEntity: params.ownerEntity,
      scopes: [...params.scopes],
      dicoScope: params.dicoScope,
      rateLimitPerMin: params.rateLimitPerMin ?? 60,
      active: true,
    };
    this.registeredApiKeys.set(record.keyId, record);

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.b2b_b2g_api_keys (
             key_id, key_sha256, owner_entity, scopes, dico_scope, rate_limit_per_min, active
           ) VALUES ($1, $2, $3, $4::text[], $5, $6, TRUE)
           ON CONFLICT (key_id) DO UPDATE SET
             key_sha256 = EXCLUDED.key_sha256,
             scopes = EXCLUDED.scopes,
             dico_scope = EXCLUDED.dico_scope,
             rate_limit_per_min = EXCLUDED.rate_limit_per_min,
             active = TRUE`,
          [
            record.keyId,
            record.keySha256,
            record.ownerEntity,
            record.scopes,
            record.dicoScope ?? null,
            record.rateLimitPerMin,
          ]
        );
      }, pool).catch(() => {});
    }

    return record;
  }

  private hydrateEnvScopedKeys(): ScopedApiKeyRecord[] {
    const envKeys: ScopedApiKeyRecord[] = [];

    // 1. InsurTech B2B keys: INSURTECH_B2B_API_KEYS (raw or sha256:<hex>)
    const rawInsurtech = (process.env.INSURTECH_B2B_API_KEYS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length >= 12);
    rawInsurtech.forEach((entry, idx) => {
      const keySha256 = entry.startsWith('sha256:')
        ? entry.slice('sha256:'.length).toLowerCase()
        : computeApiKeySha256Hex(entry);
      if (keySha256.length === 64) {
        envKeys.push({
          keyId: `env-insurtech-${idx + 1}`,
          keySha256,
          ownerEntity: 'Seguradora Parceira B2B',
          scopes: ['insurtech:underwrite'],
          rateLimitPerMin: 60,
          active: true,
        });
      }
    });

    // 2. Municipal B2G GTF keys: GTF_B2G_API_KEYS format `<dico|*>:key` or plain key
    const rawGtf = (process.env.GTF_B2G_API_KEYS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length >= 12);
    rawGtf.forEach((entry, idx) => {
      const colonIdx = entry.indexOf(':');
      const hasDicoPrefix =
        colonIdx > 0 && (/^\d{4}$/.test(entry.slice(0, colonIdx)) || entry.slice(0, colonIdx) === '*');
      const dicoPrefix = hasDicoPrefix ? entry.slice(0, colonIdx) : '*';
      const secretPart = hasDicoPrefix ? entry.slice(colonIdx + 1) : entry;
      const keySha256 = secretPart.startsWith('sha256:')
        ? secretPart.slice('sha256:'.length).toLowerCase()
        : computeApiKeySha256Hex(secretPart);
      if (keySha256.length === 64) {
        envKeys.push({
          keyId: `env-gtf-${dicoPrefix}-${idx + 1}`,
          keySha256,
          ownerEntity: dicoPrefix === '*' ? 'GTF Nacional / ANEPC' : `GTF Câmara Municipal DICO ${dicoPrefix}`,
          scopes: [`b2g:dico:${dicoPrefix}`],
          dicoScope: dicoPrefix === '*' ? undefined : dicoPrefix,
          rateLimitPerMin: 60,
          active: true,
        });
      }
    });

    return envKeys;
  }

  /**
   * Verifies a B2B/B2G API key by SHA-256 hash against PostgreSQL `b2b_b2g_api_keys`
   * and configured environment keys, enforcing required scope and municipal DICO boundary (`FS3-004`).
   */
  async verifyScopedApiKey(params: {
    providedKey: string | undefined;
    requiredScope: 'insurtech:underwrite' | `b2g:dico:${string}`;
    targetDico?: string;
  }): Promise<ApiKeyVerificationResult> {
    const raw = params.providedKey?.trim() ?? '';
    if (!raw) {
      return { valid: false, reason: 'API_KEY_MISSING' };
    }

    const candidateHash = computeApiKeySha256Hex(raw);
    let candidates: ScopedApiKeyRecord[] = [
      ...this.registeredApiKeys.values(),
      ...this.hydrateEnvScopedKeys(),
    ];

    const pool = this.poolGetter();
    if (pool) {
      const dbRes = await pool
        .query<{
          key_id: string;
          key_sha256: string;
          owner_entity: string;
          scopes: string[];
          dico_scope: string | null;
          rate_limit_per_min: number;
          active: boolean;
        }>(
          `SELECT key_id, key_sha256, owner_entity, scopes, dico_scope, rate_limit_per_min, active
           FROM faixasegura.b2b_b2g_api_keys
           WHERE active = TRUE`
        )
        .catch(() => null);
      if (dbRes && dbRes.rows.length > 0) {
        const dbMapped: ScopedApiKeyRecord[] = dbRes.rows.map((r) => ({
          keyId: r.key_id,
          keySha256: r.key_sha256.trim().toLowerCase(),
          ownerEntity: r.owner_entity,
          scopes: Array.isArray(r.scopes) ? r.scopes : [],
          dicoScope: r.dico_scope ?? undefined,
          rateLimitPerMin: Number(r.rate_limit_per_min) || 60,
          active: Boolean(r.active),
        }));
        candidates = [...dbMapped, ...candidates];
      }
    }

    if (candidates.length === 0) {
      return { valid: false, reason: 'API_KEY_UNCONFIGURED' };
    }

    let matchedRecord: ScopedApiKeyRecord | null = null;
    for (const item of candidates) {
      if (item.active && constantTimeHexEquals(candidateHash, item.keySha256)) {
        matchedRecord = item;
      }
    }

    if (!matchedRecord) {
      return { valid: false, reason: 'API_KEY_INVALID' };
    }

    // Scope verification
    const scopes = matchedRecord.scopes;
    if (params.requiredScope === 'insurtech:underwrite') {
      if (!scopes.includes('insurtech:underwrite') && !scopes.includes('*')) {
        return { valid: false, reason: 'API_KEY_SCOPE_FORBIDDEN' };
      }
    } else if (params.requiredScope.startsWith('b2g:dico:')) {
      const requestedDico = params.targetDico || params.requiredScope.slice('b2g:dico:'.length);
      const hasWildcardB2g = scopes.includes('b2g:dico:*') || scopes.includes('*');
      const hasExactDicoScope = scopes.includes(`b2g:dico:${requestedDico}`);
      const dicoColumnMatches =
        !matchedRecord.dicoScope || matchedRecord.dicoScope === requestedDico;
      if ((!hasWildcardB2g && !hasExactDicoScope) || !dicoColumnMatches) {
        return { valid: false, reason: 'API_KEY_DICO_FORBIDDEN' };
      }
    }

    if (pool && !matchedRecord.keyId.startsWith('env-')) {
      void pool
        .query('UPDATE faixasegura.b2b_b2g_api_keys SET last_used_at = NOW() WHERE key_id = $1', [
          matchedRecord.keyId,
        ])
        .catch(() => {});
    }

    return {
      valid: true,
      keyId: matchedRecord.keyId,
      ownerEntity: matchedRecord.ownerEntity,
      scopes: matchedRecord.scopes,
      dicoScope: matchedRecord.dicoScope,
      rateLimitPerMin: matchedRecord.rateLimitPerMin,
    };
  }

  async recordAuditEventTransactional(
    params:
      | GdprAuditEvent
      | {
          actorUid: string;
          actorEmail?: string;
          eventType: GdprAuditEvent['eventType'];
          resourceId: string;
          summaryPt: string;
          ipHash?: string;
        }
  ): Promise<GdprAuditEvent> {
    const evt =
      'entrySha256Hash' in params ? params : appendGdprAuditEvent(this.auditLogRef, params);
    const ipHash = 'ipHash' in params ? params.ipHash : undefined;

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.gdpr_audit_log (
             id, actor_uid, actor_email, event_type, resource_id, summary_pt,
             ip_sha256, prev_chain_hash, prev_hash_sha256, entry_sha256_hash, entry_hash_sha256, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $9, $10::timestamptz)
           ON CONFLICT (id) DO NOTHING`,
          [
            evt.id,
            evt.actorUid,
            evt.actorEmail ?? null,
            evt.eventType,
            evt.resourceId,
            evt.summaryPt,
            ipHash ?? null,
            evt.prevChainHash,
            evt.entrySha256Hash,
            evt.createdAtIso,
          ]
        );
      }, pool).catch(() => {});
    }

    return evt;
  }
}
