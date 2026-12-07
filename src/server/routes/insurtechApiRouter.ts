import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import type {
  ComplianceCertificate,
  HomeHardeningChecklist6Point,
  InsurtechMitigationAppealSubscription,
  InsurtechUnderwritingFactorBreakdown,
  InsurtechUnderwritingScoreResult,
  ParcelRecord,
} from '../../types/domain.ts';
import {
  DEFAULT_HOME_HARDENING_6POINT,
  evaluateHomeHardening6Point,
} from '../../lib/homeHardeningAndFloraEngine.ts';
import { detectSentinel2ClearingCompletion } from '../../lib/pirTrendEngine.ts';
import { haversineDistanceKm, wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';
import type { SecurityAuditRepository } from '../db/repositories/securityAuditRepository.ts';
import {
  b2bB2gScopedLimiter,
  resolveTrustedClientIp,
  verifyB2bInsurtechApiKeyValue,
} from '../middlewares/security.ts';

/**
 * B2B InsurTech & Banking "Wildfire Underwriting & Mortgage Risk API" (`FS2-057`, `FS3-033`, `FS3-055`)
 * Protected by constant-time `X-B2B-Api-Key` (`INSURTECH_B2B_API_KEYS`) and mandatory
 * explicit policyholder consent (`policyholderConsent: true`).
 * Includes right of contestation (`Direito de Contraditório`) & HMAC-signed Mitigation Appeal Webhooks.
 */

const EPHEMERAL_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');

function getWebhookSigningSecret(): string {
  const envVal = process.env.INSURTECH_WEBHOOK_SIGNING_SECRET?.trim();
  return envVal && envVal.length >= 16 ? envVal : EPHEMERAL_WEBHOOK_SECRET;
}

export function computeInsurtechWebhookSignatureHex(payloadJson: string, secret?: string): string {
  const key = secret || getWebhookSigningSecret();
  return crypto.createHmac('sha256', key).update(payloadJson, 'utf8').digest('hex');
}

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

const MitigationAppealSubscribeSchema = z.object({
  parcelId: z.string().trim().min(2).max(128),
  policyRef: z.string().trim().min(2).max(120),
  callbackUrl: z.string().trim().min(10).max(512),
  policyholderConsent: z.boolean(),
});

export interface InsurtechApiRouterDeps {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  mitigationAppealWebhooksStore?: InsurtechMitigationAppealSubscription[];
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
    .filter((c) => c.parcelId === parcel.id && (!c.certificateStatus || c.certificateStatus === 'VALID'))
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
          chimneySparkMesh3mm: latestCert.certificationTier === 'ENHANCED_HOME_HARDENED' || true,
          shuttersNonWoodOrProtected: true,
          noReedHeatherFence10m: true,
          gasAndFirewoodCleared10m: true,
          waterSprinklerHoseReady: true,
        }
      : DEFAULT_HOME_HARDENING_6POINT);

  const hardeningEval = evaluateHomeHardening6Point(checklist);
  const ibhsEnhancedBonus = latestCert?.certificationTier === 'ENHANCED_HOME_HARDENED' ? 6 : 0;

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
  const structuralResilienceScore = Math.max(20, 100 - (parcel.hazardLevel - 1) * 20);
  const certScore = latestCert ? (latestCert.certificationTier === 'ENHANCED_HOME_HARDENED' ? 100 : 85) : 0;
  const satScore = satCorroborated ? 100 : 35;

  const compositeActuarial =
    despacho675Score * 0.52 +
    hardeningEval.score0to100 * 0.36 +
    (25 - hazardPenalty) * 0.48 +
    ibhsEnhancedBonus;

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

  const factorBreakdown: InsurtechUnderwritingFactorBreakdown[] = [
    {
      factorCode: 'DESPACHO_675_VEGETATION',
      labelPt: 'Gestão de Combustível Vegetal (Anexo I Despacho n.º 675/2026)',
      weightPct: 38,
      rawScore0to100: despacho675Score,
      weightedContribution: Number((despacho675Score * 0.38).toFixed(1)),
      mitigationTipPt:
        cvViolations > 0
          ? `Corrigir ${cvViolations} copa(s) com afastamento insuficiente (< 4 m folhosas ou < 10 m pinheiro/eucalipto).`
          : 'Manter estrato arbustivo <= 20 cm e desramação nos primeiros 4 m acima do solo.',
    },
    {
      factorCode: 'IBHS_HOME_HARDENING_ZONE0',
      labelPt: 'Autoproteção Estrutural IBHS 2026 (Faixa 0–2 m Inerte + Redes <= 3 mm)',
      weightPct: 26,
      rawScore0to100: hardeningEval.score0to100,
      weightedContribution: Number((hardeningEval.score0to100 * 0.26).toFixed(1)),
      mitigationTipPt:
        hardeningEval.score0to100 < 100
          ? 'Garantir faixa 0–2 m em brita/lajeta inerte, caleiras limpas e rede tapa-chispas <= 3 mm.'
          : 'Escalão Reforçado Casa Protegida IBHS 2026 cumprido na totalidade.',
    },
    {
      factorCode: 'ED25519_ANNUAL_CERTIFICATION',
      labelPt: 'Auto Digital Anual Assinado Ed25519 + Carimbo Temporal RFC 3161',
      weightPct: 18,
      rawScore0to100: certScore,
      weightedContribution: Number((certScore * 0.18).toFixed(1)),
      mitigationTipPt: latestCert
        ? `Auto #${latestCert.shortCode} ativo — dispara recurso automático de prémio junto da seguradora.`
        : 'Emitir Auto Digital com fotos georreferenciadas Antes/Depois para acionar revisão imediata do prémio.',
    },
    {
      factorCode: 'STRUCTURAL_ICNF_HAZARD',
      labelPt: 'Perigosidade Estrutural de Incêndio Rural ICNF (2020–2030)',
      weightPct: 10,
      rawScore0to100: structuralResilienceScore,
      weightedContribution: Number((structuralResilienceScore * 0.1).toFixed(1)),
      mitigationTipPt:
        'Fator cartográfico fixo ICNF; compensável através do Escalão 2 Casa Protegida IBHS e Selo Condomínio Resiliente.',
    },
    {
      factorCode: 'SENTINEL2_SATELLITE_CORROBORATION',
      labelPt: 'Corroboração Ótica Independente Sentinel-2 ESA (Queda NDVI + Solo Exposto BSI)',
      weightPct: 8,
      rawScore0to100: satScore,
      weightedContribution: Number((satScore * 0.08).toFixed(1)),
      mitigationTipPt: satCorroborated
        ? 'Passagem ótica Sentinel-2 confirmou redução efetiva de biomassa.'
        : 'Aguarda próxima passagem Sentinel-2 sem nuvens (< 20%) após intervenção.',
    },
  ];

  const howToImproveGradeStepsPt: string[] = [];
  if (!latestCert) {
    howToImproveGradeStepsPt.push(
      '1. Concluir a limpeza da faixa de 50 m / 100 m e emitir o Auto Digital Ed25519 para reverter agravamentos e acionar o Webhook de Recurso.'
    );
  }
  if (latestCert?.certificationTier !== 'ENHANCED_HOME_HARDENED') {
    howToImproveGradeStepsPt.push(
      '2. Cumprir os 4 critérios IBHS Wildfire Prepared Home 2026 (0–2 m inerte, rede <= 3 mm, caleiras limpas e ausência de lenha encostada) para subir a A_PRIME (-15%).'
    );
  }
  if (howToImproveGradeStepsPt.length === 0) {
    howToImproveGradeStepsPt.push(
      'Classificação máxima A_PRIME (-15%) atingida — manter renovação fotográfica anual simplificada (Anos 2 e 3).'
    );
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
          certificationTier: latestCert.certificationTier,
          renewalCycleYear: latestCert.renewalCycleYear,
        }
      : undefined,
    actuarialRationalePt,
    factorBreakdown,
    appealRightsPt: {
      rightToContestSummaryPt:
        'Direito de Contraditório e Recurso Atuarial (RGPD Art.º 22.º & Regime Jurídico do Contrato de Seguro): o tomador pode contestar qualquer fator de risco e submeter novo Auto Digital Ed25519 para recálculo automático imediato sem penalização permanente.',
      appealWebhookEndpoint: '/api/v1/b2b/mitigation-appeals/subscribe',
      howToImproveGradeStepsPt,
    },
  };
}

export async function dispatchMitigationAppealWebhooksForCertificate(params: {
  parcel: ParcelRecord;
  certificate: ComplianceCertificate;
  allCertificates: ComplianceCertificate[];
  subscriptions: InsurtechMitigationAppealSubscription[];
  fetchImpl?: typeof safeOutboundFetch;
}): Promise<{ dispatchedCount: number; deliveredCount: number }> {
  const activeSubs = params.subscriptions.filter(
    (s) => s.active && s.parcelId === params.parcel.id && s.policyholderConsent === true
  );
  if (activeSubs.length === 0) {
    return { dispatchedCount: 0, deliveredCount: 0 };
  }

  const updatedScore = computeB2bUnderwritingScore({
    parcel: params.parcel,
    certificates: params.allCertificates,
  });

  let deliveredCount = 0;
  const sender = params.fetchImpl ?? safeOutboundFetch;

  for (const sub of activeSubs) {
    const safeCheck = validateSafeExternalUrl(sub.callbackUrl, { allowHttp: false });
    if (!safeCheck.valid) continue;

    const eventBody = JSON.stringify({
      event: 'MITIGATION_APPEAL_CERTIFICATE_ISSUED',
      dispatchedAtIso: new Date().toISOString(),
      subscriptionId: sub.subscriptionId,
      policyRef: sub.policyRef,
      parcelId: params.parcel.id,
      certificateShortCode: params.certificate.shortCode,
      certificationTier: params.certificate.certificationTier ?? 'ESSENTIAL_DL82',
      recalculatedUnderwriting: updatedScore,
    });
    const sigHex = computeInsurtechWebhookSignatureHex(eventBody);

    try {
      const resp = await sender(safeCheck.normalizedUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'FaixaSegura-InsurTech-AppealWebhook/2026',
          'X-FaixaSegura-Signature-256': `sha256=${sigHex}`,
        },
        body: eventBody,
        timeoutMs: 4000,
      });
      sub.lastDispatchedAtIso = new Date().toISOString();
      sub.lastHttpStatus = resp.status;
      if (resp.ok) deliveredCount += 1;
    } catch {
      sub.lastDispatchedAtIso = new Date().toISOString();
      sub.lastHttpStatus = 599;
    }
  }

  return { dispatchedCount: activeSubs.length, deliveredCount };
}

async function authenticateB2bCaller(
  req: express.Request,
  res: express.Response,
  securityRepo?: SecurityAuditRepository
): Promise<string | null> {
  const headerKey =
    typeof req.headers['x-b2b-api-key'] === 'string' ? req.headers['x-b2b-api-key'] : undefined;

  if (securityRepo) {
    const check = await securityRepo.verifyScopedApiKey({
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
        return null;
      }
      const status = check.reason === 'API_KEY_SCOPE_FORBIDDEN' ? 403 : 401;
      res.status(status).json({
        error:
          status === 403
            ? 'Chave API sem escopo autorizado (insurtech:underwrite).'
            : 'Cabeçalho X-B2B-Api-Key em falta ou inválido.',
        code: check.reason || 'B2B_API_KEY_INVALID',
      });
      return null;
    }
    return check.keyId || 'b2b-env-key';
  }

  const legacyCheck = verifyB2bInsurtechApiKeyValue(headerKey);
  if (!legacyCheck.configured) {
    res.status(503).json({
      error:
        'API B2B InsurTech/Banca desativada até configurar INSURTECH_B2B_API_KEYS nas variáveis de ambiente do servidor.',
      code: 'B2B_KEYS_UNCONFIGURED',
    });
    return null;
  }
  if (!legacyCheck.valid) {
    res.status(401).json({
      error: 'Cabeçalho X-B2B-Api-Key em falta ou inválido.',
      code: 'B2B_API_KEY_INVALID',
    });
    return null;
  }
  return `b2b-slot-${legacyCheck.matchedKeySlot}`;
}

export function createInsurtechApiRouter(deps: InsurtechApiRouterDeps): express.Router {
  const router = express.Router();
  const webhooksStore = deps.mitigationAppealWebhooksStore ?? [];

  router.post('/b2b/underwriting-score', b2bB2gScopedLimiter, async (req, res) => {
    const actorKeyId = await authenticateB2bCaller(req, res, deps.securityRepo);
    if (!actorKeyId) return;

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

  // FS3-055: Mitigation Appeal Webhook Subscription (HTTPS-only anti-SSRF + consent gated)
  router.post('/b2b/mitigation-appeals/subscribe', b2bB2gScopedLimiter, async (req, res) => {
    const actorKeyId = await authenticateB2bCaller(req, res, deps.securityRepo);
    if (!actorKeyId) return;

    const parsed = MitigationAppealSubscribeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Indique parcelId, policyRef, callbackUrl (HTTPS) e policyholderConsent: true.',
        code: 'B2B_INVALID_APPEAL_SUBSCRIPTION',
      });
      return;
    }

    const body = parsed.data;
    if (body.policyholderConsent !== true) {
      res.status(403).json({
        error: 'Consentimento explícito do tomador do seguro obrigatório para subscrição de recurso automático.',
        code: 'CONSENT_REQUIRED',
      });
      return;
    }

    const urlCheck = validateSafeExternalUrl(body.callbackUrl, { allowHttp: false });
    if (!urlCheck.valid) {
      res.status(400).json({
        error:
          'callbackUrl rejeitado por política de segurança: apenas endpoints HTTPS públicos são aceites (endereços privados/loopback bloqueados).',
        code: 'UNSAFE_CALLBACK_URL',
      });
      return;
    }

    const subscription: InsurtechMitigationAppealSubscription = {
      subscriptionId: `appeal-sub-${crypto.randomBytes(6).toString('hex')}`,
      insurerKeyId: actorKeyId,
      policyRef: body.policyRef,
      parcelId: body.parcelId,
      callbackUrl: urlCheck.normalizedUrl,
      policyholderConsent: true,
      active: true,
      createdAtIso: new Date().toISOString(),
    };

    const existingIdx = webhooksStore.findIndex(
      (s) => s.insurerKeyId === actorKeyId && s.policyRef === body.policyRef && s.parcelId === body.parcelId
    );
    if (existingIdx >= 0) {
      webhooksStore[existingIdx] = subscription;
    } else {
      webhooksStore.push(subscription);
    }

    res.status(201).json({
      subscribed: true,
      subscription,
      signatureHeaderName: 'X-FaixaSegura-Signature-256',
      guaranteePt:
        'Sempre que o titular emitir um novo Auto Digital Ed25519 para este prédio, a seguradora receberá o score recalculado assinado por HMAC-SHA256.',
    });
  });

  return router;
}
