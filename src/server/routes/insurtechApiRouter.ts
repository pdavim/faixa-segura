import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import type {
  ComplianceCertificate,
  HomeHardeningChecklist6Point,
  InsurtechUnderwritingScoreResult,
  ParcelRecord,
} from '../../types/domain.ts';
import {
  DEFAULT_HOME_HARDENING_6POINT,
  evaluateHomeHardening6Point,
} from '../../lib/homeHardeningAndFloraEngine.ts';
import { detectSentinel2ClearingCompletion } from '../../lib/pirTrendEngine.ts';
import { haversineDistanceKm, wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';
import type { SecurityAuditRepository } from '../db/repositories/securityAuditRepository.ts';
import {
  b2bB2gScopedLimiter,
  resolveTrustedClientIp,
  verifyB2bInsurtechApiKeyValue,
} from '../middlewares/security.ts';

/**
 * B2B InsurTech & Banking "Wildfire Underwriting & Mortgage Risk API" (`FS2-057`)
 * Protected by constant-time `X-B2B-Api-Key` (`INSURTECH_B2B_API_KEYS`) and mandatory
 * explicit policyholder consent (`policyholderConsent: true`).
 */

const UnderwritingRequestSchema = z.object({
  parcelId: z.string().trim().max(128).optional(),
  bupiRggId: z.string().trim().max(80).optional(),
  lat: z.number().min(32).max(43.5).optional(),
  lon: z.number().min(-32).max(-5.5).optional(),
  policyholderConsent: z.boolean().optional(),
  homeHardeningChecklist: z
    .object({
      guttersCleanNoNeedles: z.boolean(),
      chimneySparkMesh3mm: z.boolean(),
      shuttersNonWoodOrProtected: z.boolean(),
      noReedHeatherFence10m: z.boolean(),
      gasAndFirewoodCleared10m: z.boolean(),
      waterSprinklerHoseReady: z.boolean(),
    })
    .optional(),
});

export interface InsurtechApiRouterDeps {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  securityRepo?: SecurityAuditRepository;
}

export function computeB2bUnderwritingScore(params: {
  parcel: ParcelRecord;
  certificates: ComplianceCertificate[];
  homeHardeningChecklist?: HomeHardeningChecklist6Point;
  overrideLatLon?: { lat: number; lon: number };
}): InsurtechUnderwritingScoreResult {
  const { parcel, certificates } = params;
  const ptTm06 = params.overrideLatLon
    ? wgs84ToPtTm06(params.overrideLatLon)
    : parcel.spatial.centroidPtTm06;

  const parcelCerts = certificates
    .filter((c) => c.parcelId === parcel.id)
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  const latestCert = parcelCerts[0];

  const satCheck = detectSentinel2ClearingCompletion(parcel.ndviHistory);
  const satCorroborated = Boolean(
    latestCert?.satelliteCorroboration?.corroborated || satCheck.corroborated
  );

  const checklist: HomeHardeningChecklist6Point =
    params.homeHardeningChecklist ??
    (latestCert
      ? {
          guttersCleanNoNeedles: true,
          chimneySparkMesh3mm: true,
          shuttersNonWoodOrProtected: true,
          noReedHeatherFence10m: true,
          gasAndFirewoodCleared10m: true,
          waterSprinklerHoseReady: true,
        }
      : DEFAULT_HOME_HARDENING_6POINT);

  const hardeningEval = evaluateHomeHardening6Point(checklist);

  // Compliance score 0..100 based on verified annual certificate, CV tree spacing, NDVI fuel load, and satellite corroboration
  const latestNdvi = parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? 0.58;
  const cvViolations =
    (parcel.cvAnalysis?.crowns ?? []).filter((c) => c.violationRulePt !== null).length;

  let despacho675Score = latestCert ? 84 : 46;
  if (satCorroborated) despacho675Score += 8;
  if (latestNdvi <= 0.42) despacho675Score += 6;
  else if (latestNdvi >= 0.68 && !latestCert) despacho675Score -= 14;
  despacho675Score -= Math.min(18, cvViolations * 5);
  despacho675Score = Math.max(5, Math.min(100, Math.round(despacho675Score)));

  const hazardPenalty = (parcel.hazardLevel - 1) * 5;
  const compositeActuarial =
    despacho675Score * 0.52 + hardeningEval.score0to100 * 0.36 + (25 - hazardPenalty) * 0.48;

  let underwritingGrade: InsurtechUnderwritingScoreResult['underwritingGrade'];
  let recommendedPremiumAdjustmentPct: number;

  if (compositeActuarial >= 82 && latestCert) {
    underwritingGrade = 'A_PRIME';
    recommendedPremiumAdjustmentPct = -15;
  } else if (compositeActuarial >= 68) {
    underwritingGrade = 'B_STANDARD_PLUS';
    recommendedPremiumAdjustmentPct = -8;
  } else if (compositeActuarial >= 48) {
    underwritingGrade = 'C_CONDITIONAL';
    recommendedPremiumAdjustmentPct = 0;
  } else {
    underwritingGrade = 'D_AGGRAVATED';
    recommendedPremiumAdjustmentPct = 18;
  }

  const actuarialRationalePt =
    `Classificação atuarial ${underwritingGrade} (Conformidade Despacho 675/2026: ${despacho675Score}/100 · ` +
    `Casa Resiliente: ${hardeningEval.score0to100}/100 · Perigosidade ICNF: ${parcel.hazardLevel}/5 · ` +
    `Certificados anuais Ed25519 válidos: ${parcelCerts.length}${satCorroborated ? ' · Corroborado por Sentinel-2 ESA' : ''}).`;

  return {
    requestId: `uw-${crypto.randomBytes(6).toString('hex')}`,
    evaluatedAtIso: new Date().toISOString(),
    parcelRef: parcel.bupiRggId || parcel.id,
    coordinatePtTm06: ptTm06,
    policyholderConsentVerified: true,
    despacho675ComplianceScore0to100: despacho675Score,
    structuralHazardLevel1to5: parcel.hazardLevel,
    homeHardeningScore0to100: hardeningEval.score0to100,
    underwritingGrade,
    recommendedPremiumAdjustmentPct,
    validAnnualCertificatesCount: parcelCerts.length,
    latestCertificate: latestCert
      ? {
          shortCode: latestCert.shortCode,
          issuedAtIso: latestCert.issuedAt,
          sha256Hash: latestCert.sha256Hash,
          ed25519Signed: Boolean(latestCert.ed25519Signature),
          rfc3161Timestamped: Boolean(latestCert.rfc3161TsrBase64 || latestCert.rfc3161TimestampIso),
          satelliteCorroborated: satCorroborated,
        }
      : undefined,
    actuarialRationalePt,
  };
}

export function createInsurtechApiRouter(deps: InsurtechApiRouterDeps): express.Router {
  const router = express.Router();

  router.post('/b2b/underwriting-score', b2bB2gScopedLimiter, async (req, res) => {
    const headerKey =
      typeof req.headers['x-b2b-api-key'] === 'string' ? req.headers['x-b2b-api-key'] : undefined;

    let actorKeyId = 'b2b-env-key';
    if (deps.securityRepo) {
      const check = await deps.securityRepo.verifyScopedApiKey({
        providedKey: headerKey,
        requiredScope: 'insurtech:underwrite',
      });
      if (!check.valid) {
        if (check.reason === 'API_KEY_UNCONFIGURED') {
          res.status(503).json({
            error:
              'API B2B InsurTech/Banca desativada até configurar INSURTECH_B2B_API_KEYS ou chaves SHA-256 na base de dados.',
            code: 'B2B_KEYS_UNCONFIGURED',
          });
          return;
        }
        const status = check.reason === 'API_KEY_SCOPE_FORBIDDEN' ? 403 : 401;
        res.status(status).json({
          error:
            status === 403
              ? 'Chave API sem escopo autorizado (insurtech:underwrite).'
              : 'Cabeçalho X-B2B-Api-Key em falta ou inválido.',
          code: check.reason || 'B2B_API_KEY_INVALID',
        });
        return;
      }
      actorKeyId = check.keyId || actorKeyId;
    } else {
      const legacyCheck = verifyB2bInsurtechApiKeyValue(headerKey);
      if (!legacyCheck.configured) {
        res.status(503).json({
          error:
            'API B2B InsurTech/Banca desativada até configurar INSURTECH_B2B_API_KEYS nas variáveis de ambiente do servidor.',
          code: 'B2B_KEYS_UNCONFIGURED',
        });
        return;
      }
      if (!legacyCheck.valid) {
        res.status(401).json({
          error: 'Cabeçalho X-B2B-Api-Key em falta ou inválido.',
          code: 'B2B_API_KEY_INVALID',
        });
        return;
      }
      actorKeyId = `b2b-slot-${legacyCheck.matchedKeySlot}`;
    }

    const parsed = UnderwritingRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error:
          'Payload B2B inválido. Forneça parcelId, bupiRggId ou coordenadas (lat, lon) válidas em Portugal.',
        code: 'B2B_INVALID_PAYLOAD',
      });
      return;
    }

    const body = parsed.data;
    if (body.policyholderConsent !== true) {
      res.status(403).json({
        error:
          'Consentimento explícito do tomador do seguro/mutuário obrigatório (policyholderConsent: true) ao abrigo do RGPD.',
        code: 'CONSENT_REQUIRED',
      });
      return;
    }

    if (!body.parcelId && !body.bupiRggId && (body.lat === undefined || body.lon === undefined)) {
      res.status(400).json({
        error: 'Indique parcelId, bupiRggId ou par de coordenadas WGS84 (lat, lon).',
        code: 'TARGET_PARCEL_MISSING',
      });
      return;
    }

    let matchedParcel: ParcelRecord | undefined;
    if (body.parcelId) {
      matchedParcel = deps.parcelsStore.find((p) => p.id === body.parcelId);
    }
    if (!matchedParcel && body.bupiRggId) {
      const refUpper = body.bupiRggId.toUpperCase();
      matchedParcel = deps.parcelsStore.find((p) => p.bupiRggId.toUpperCase() === refUpper);
    }
    if (!matchedParcel && body.lat !== undefined && body.lon !== undefined) {
      const pt = { lat: body.lat, lon: body.lon };
      matchedParcel = [...deps.parcelsStore].sort(
        (a, b) =>
          haversineDistanceKm(pt, a.spatial.centroidWgs84) -
          haversineDistanceKm(pt, b.spatial.centroidWgs84)
      )[0];
    }

    if (!matchedParcel) {
      res.status(404).json({
        error: 'Prédio rústico/urbano não encontrado para avaliação de subscrição.',
        code: 'PARCEL_NOT_FOUND',
      });
      return;
    }

    const score = computeB2bUnderwritingScore({
      parcel: matchedParcel,
      certificates: deps.certificatesStore,
      homeHardeningChecklist: body.homeHardeningChecklist,
      overrideLatLon:
        body.lat !== undefined && body.lon !== undefined
          ? { lat: body.lat, lon: body.lon }
          : undefined,
    });

    if (deps.securityRepo) {
      const ipHash = crypto
        .createHash('sha256')
        .update(resolveTrustedClientIp(req), 'utf8')
        .digest('hex');
      await deps.securityRepo.recordAuditEventTransactional({
        actorUid: `b2b:${actorKeyId}`,
        eventType: 'B2B_UNDERWRITING_QUERIED',
        resourceId: matchedParcel.id,
        summaryPt: `Consulta atuarial B2B autorizada (${actorKeyId} · escopo insurtech:underwrite · grau ${score.underwritingGrade}) sobre ${matchedParcel.bupiRggId || matchedParcel.id}.`,
        ipHash,
      });
    }

    res.json(score);
  });

  return router;
}
