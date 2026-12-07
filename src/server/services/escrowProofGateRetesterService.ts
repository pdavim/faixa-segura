import crypto from 'node:crypto';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  ParcelRecord,
  PirLevel,
} from '../../types/domain.ts';
import {
  auditBeforeAfterCleaningPair,
  type BeforeAfterAuditInput,
  type BeforeAfterAuditVerdict,
} from './beforeAfterAuditService.ts';
import { signCertificateWithEd25519AndTsa } from './cryptoSigningService.ts';
import { recordSeasonalExplorationEvent } from './dualGraphComplianceService.ts';
import { getConnectedPgPool } from '../db/pgPool.ts';

/**
 * ARTEX-Inspired `[FS-056]` Proof-Gate + Retester Agent Cycle for Marketplace Escrow Release.
 *
 * Cross-checks 3 independent forensic signals before unlocking Stripe Connect payouts or
 * signing the Ed25519 QR Compliance Certificate:
 *   1) Deterministic EXIF / GPS (`<= 25 m`) / Azimuth (`<= 35°`) / Chronological Proof-Gate;
 *   2) `gemma3:4b` Before/After Visual Audit (`surfaceFuelCleared`, `debrisPilesRemaining`, `confidence`);
 *   3) Copernicus Sentinel-2 L2A $\Delta\text{NDVI}$ drop (`ndviBefore - ndviAfter`), calibrated for
 *      cloud cover (`cloudCoverPct`) and conserved tree-canopy occlusion (`canopyCoverPct`).
 *
 * Emits a strict tri-state verdict:
 *   - `'CONFORME'`
 *   - `'AINDA_EM_INCUMPRIMENTO'`
 *   - `'INCONCLUSIVO'`
 */

export type RetesterStrictVerdict =
  | 'CONFORME'
  | 'AINDA_EM_INCUMPRIMENTO'
  | 'INCONCLUSIVO';

export type RetesterWorkflowState =
  | 'VERIFIED_READY_FOR_PAYOUT'
  | 'REOPENED_REMEDIATION_REQUIRED'
  | 'PENDING_HITL_ARBITRATION';

export interface Sentinel2DeltaNdviEvidence {
  ndviBefore: number;
  ndviAfter: number;
  cloudCoverPct?: number;
  canopyCoverPct?: number;
  acquisitionAfterIso?: string;
}

export interface EscrowRetesterProofGateInput {
  escrowId: string;
  parcelId: string;
  beforeAfterInput: BeforeAfterAuditInput;
  sentinel2Evidence?: Sentinel2DeltaNdviEvidence;
  parcel?: ParcelRecord;
  escrowRecord?: EscrowPaymentRecord;
  ownerNif?: string;
  pirLevelAtWork?: PirLevel;
}

export interface EscrowRetesterProofGateResult {
  escrowId: string;
  parcelId: string;
  verdict: RetesterStrictVerdict;
  workflowState: RetesterWorkflowState;
  escrowReleaseAuthorized: boolean;
  ed25519SigningAuthorized: boolean;
  visionAudit: BeforeAfterAuditVerdict;
  orbitalSignal: {
    evaluated: boolean;
    ndviBefore: number | null;
    ndviAfter: number | null;
    ndviDrop: number | null;
    cloudCoverPct: number;
    canopyCoverPct: number;
    orbitalAssessment:
      | 'CONFIRMED_BIOMASS_DROP'
      | 'CANOPY_OR_CLOUD_OCCLUDED_CONSISTENT'
      | 'AMBIGUOUS_NO_DROP_OPEN_SKY'
      | 'CONTRADICTED_BIOMASS_INCREASE'
      | 'NOT_AVAILABLE';
  };
  reasonsPt: string[];
  remediationChecklistPt: string[];
  proofBundleSha256: string;
  mintedCertificate?: ComplianceCertificate;
  evaluatedAtIso: string;
}

// Tracks latest Retester Proof-Gate verdict per escrowId so `/payments/escrow/:escrowId/release` enforces it
const escrowRetesterVerdictsMemory = new Map<string, EscrowRetesterProofGateResult>();

export function getLatestEscrowRetesterVerdict(
  escrowId: string
): EscrowRetesterProofGateResult | undefined {
  return escrowRetesterVerdictsMemory.get(escrowId);
}

export function clearEscrowRetesterVerdictsForTesting(): void {
  escrowRetesterVerdictsMemory.clear();
}

function resolveSentinel2EvidenceFromParcel(
  explicit: Sentinel2DeltaNdviEvidence | undefined,
  parcel?: ParcelRecord
): Sentinel2DeltaNdviEvidence | null {
  if (explicit) return explicit;
  const hist = parcel?.ndviHistory;
  if (!hist || hist.length < 2) return null;
  const prev = hist[hist.length - 2];
  const latest = hist[hist.length - 1];
  const canopyCoverPct =
    parcel?.cvAnalysis?.zoneCompliance?.zone3CanopyPct ??
    (parcel?.hasProtectedOaks ? 48 : 22);
  return {
    ndviBefore: prev.ndvi,
    ndviAfter: latest.ndvi,
    cloudCoverPct: latest.cloudCoverPct,
    canopyCoverPct,
    acquisitionAfterIso: latest.date,
  };
}

export function evaluateOrbitalDeltaNdviSignal(
  s2: Sentinel2DeltaNdviEvidence | null
): EscrowRetesterProofGateResult['orbitalSignal'] {
  if (!s2 || !Number.isFinite(s2.ndviBefore) || !Number.isFinite(s2.ndviAfter)) {
    return {
      evaluated: false,
      ndviBefore: null,
      ndviAfter: null,
      ndviDrop: null,
      cloudCoverPct: 0,
      canopyCoverPct: 0,
      orbitalAssessment: 'NOT_AVAILABLE',
    };
  }

  const ndviDrop = Number((s2.ndviBefore - s2.ndviAfter).toFixed(3));
  const cloudCoverPct = Math.max(0, Math.min(100, Number(s2.cloudCoverPct ?? 10)));
  const canopyCoverPct = Math.max(0, Math.min(100, Number(s2.canopyCoverPct ?? 20)));

  if (ndviDrop >= 0.08 && cloudCoverPct <= 35) {
    return {
      evaluated: true,
      ndviBefore: s2.ndviBefore,
      ndviAfter: s2.ndviAfter,
      ndviDrop,
      cloudCoverPct,
      canopyCoverPct,
      orbitalAssessment: 'CONFIRMED_BIOMASS_DROP',
    };
  }

  if (ndviDrop <= -0.08 && cloudCoverPct <= 20 && canopyCoverPct < 45) {
    return {
      evaluated: true,
      ndviBefore: s2.ndviBefore,
      ndviAfter: s2.ndviAfter,
      ndviDrop,
      cloudCoverPct,
      canopyCoverPct,
      orbitalAssessment: 'CONTRADICTED_BIOMASS_INCREASE',
    };
  }

  if (cloudCoverPct > 20 || canopyCoverPct >= 40) {
    return {
      evaluated: true,
      ndviBefore: s2.ndviBefore,
      ndviAfter: s2.ndviAfter,
      ndviDrop,
      cloudCoverPct,
      canopyCoverPct,
      orbitalAssessment: 'CANOPY_OR_CLOUD_OCCLUDED_CONSISTENT',
    };
  }

  return {
    evaluated: true,
    ndviBefore: s2.ndviBefore,
    ndviAfter: s2.ndviAfter,
    ndviDrop,
    cloudCoverPct,
    canopyCoverPct,
    orbitalAssessment: 'AMBIGUOUS_NO_DROP_OPEN_SKY',
  };
}

export async function runEscrowProofGateRetester(
  input: EscrowRetesterProofGateInput
): Promise<EscrowRetesterProofGateResult> {
  const evaluatedAtIso = new Date().toISOString();

  // 1. Run Deterministic EXIF/GPS/Azimuth/Timestamp Gate + gemma3:4b Vision Audit
  const visionAudit = await auditBeforeAfterCleaningPair(input.beforeAfterInput);

  // 2. Evaluate Copernicus Sentinel-2 L2A Delta-NDVI Drop
  const resolvedS2 = resolveSentinel2EvidenceFromParcel(
    input.sentinel2Evidence,
    input.parcel
  );
  const orbitalSignal = evaluateOrbitalDeltaNdviSignal(resolvedS2);

  const reasonsPt: string[] = [];
  const remediationChecklistPt: string[] = [];
  let verdict: RetesterStrictVerdict;
  let workflowState: RetesterWorkflowState;

  // 3. Strict Tri-State Finding Workflow Decision Matrix
  if (!visionAudit.passedDeterministicGate) {
    verdict = 'AINDA_EM_INCUMPRIMENTO';
    workflowState = 'REOPENED_REMEDIATION_REQUIRED';
    reasonsPt.push(visionAudit.summaryPt);
    remediationChecklistPt.push(
      'Recapturar fotografia "Depois" no mesmo ponto GPS (<= 25 m) e mesma orientação de bússola (<= 35°) que a fotografia "Antes".'
    );
  } else if (
    visionAudit.vlmEvaluated &&
    visionAudit.confidence >= 0.65 &&
    (!visionAudit.surfaceFuelCleared || visionAudit.debrisPilesRemaining)
  ) {
    verdict = 'AINDA_EM_INCUMPRIMENTO';
    workflowState = 'REOPENED_REMEDIATION_REQUIRED';
    reasonsPt.push(visionAudit.summaryPt);
    if (!visionAudit.surfaceFuelCleared) {
      remediationChecklistPt.push(
        'Concluir o corte rente ao solo do estrato arbustivo/herbáceo contínuo (mato, silvas e fetos) na faixa de gestão.'
      );
    }
    if (visionAudit.debrisPilesRemaining) {
      remediationChecklistPt.push(
        'Triturar ou remover imediatamente os sobrantes florestais amontoados em pilhas secas na faixa.'
      );
    }
  } else if (orbitalSignal.orbitalAssessment === 'CONTRADICTED_BIOMASS_INCREASE') {
    verdict = 'AINDA_EM_INCUMPRIMENTO';
    workflowState = 'REOPENED_REMEDIATION_REQUIRED';
    reasonsPt.push(
      `Contradição orbital Sentinel-2 L2A: o NDVI subiu de ${orbitalSignal.ndviBefore?.toFixed(2)} para ${orbitalSignal.ndviAfter?.toFixed(2)} sob céu limpo sem coberto arbóreo denso.`
    );
    remediationChecklistPt.push(
      'Verificar polígono intervencionado: o satélite Sentinel-2 não regista redução de biomassa na parcela cadastrada.'
    );
  } else if (
    !visionAudit.vlmEvaluated ||
    visionAudit.confidence < 0.72 ||
    !visionAudit.escrowReleaseEligible ||
    (orbitalSignal.orbitalAssessment === 'AMBIGUOUS_NO_DROP_OPEN_SKY' &&
      (orbitalSignal.ndviDrop ?? 0) < 0.03 &&
      visionAudit.confidence < 0.85)
  ) {
    verdict = 'INCONCLUSIVO';
    workflowState = 'PENDING_HITL_ARBITRATION';
    reasonsPt.push(
      !visionAudit.vlmEvaluated
        ? 'Motor visual gemma3:4b indisponível no momento — retido em Proof-Gate para validação pericial humana.'
        : orbitalSignal.orbitalAssessment === 'AMBIGUOUS_NO_DROP_OPEN_SKY'
          ? `Queda ΔNDVI residual (${orbitalSignal.ndviDrop?.toFixed(3)}) em céu aberto com confiança visual moderada (${(visionAudit.confidence * 100).toFixed(0)}%) — aguarda passagem Sentinel-2 seguinte ou validação pericial.`
          : `Confiança visual insuficiente (${(visionAudit.confidence * 100).toFixed(0)}% < 72%) para libertação automática de caução.`
    );
  } else {
    verdict = 'CONFORME';
    workflowState = 'VERIFIED_READY_FOR_PAYOUT';
    reasonsPt.push(
      `Proof-Gate aprovado: EXIF/GPS (${visionAudit.gpsDistanceMeters} m, ΔAzimute ${visionAudit.azimuthDeltaDeg}°), visão gemma3:4b (${(visionAudit.confidence * 100).toFixed(0)}%) e sinal Sentinel-2 (${orbitalSignal.orbitalAssessment}${orbitalSignal.ndviDrop !== null ? `, ΔNDVI -${orbitalSignal.ndviDrop.toFixed(2)}` : ''}) convergentes.`
    );
  }

  const escrowReleaseAuthorized = verdict === 'CONFORME';
  const ed25519SigningAuthorized = verdict === 'CONFORME';

  const canonicalProofPayload = JSON.stringify({
    escrowId: input.escrowId,
    parcelId: input.parcelId,
    verdict,
    gpsDistanceMeters: visionAudit.gpsDistanceMeters,
    azimuthDeltaDeg: visionAudit.azimuthDeltaDeg,
    surfaceFuelCleared: visionAudit.surfaceFuelCleared,
    debrisPilesRemaining: visionAudit.debrisPilesRemaining,
    confidence: visionAudit.confidence,
    ndviDrop: orbitalSignal.ndviDrop,
    evaluatedAtIso,
  });
  const proofBundleSha256 = crypto
    .createHash('sha256')
    .update(canonicalProofPayload, 'utf8')
    .digest('hex');

  let mintedCertificate: ComplianceCertificate | undefined;
  if (ed25519SigningAuthorized && input.parcel) {
    const shortSuffix = proofBundleSha256.slice(0, 6).toUpperCase();
    const draftCert: ComplianceCertificate = {
      id: `cert-retester-${input.escrowId}-${shortSuffix}`,
      shortCode: `FS-${new Date().getUTCFullYear()}-${shortSuffix}`,
      parcelId: input.parcel.id,
      parcelLabel: input.parcel.label,
      municipality: input.parcel.municipality,
      parish: input.parcel.parish,
      dico: input.parcel.dico,
      dicofre: input.parcel.dicofre,
      bupiRggId: input.parcel.bupiRggId,
      matrixArticle: input.parcel.matrixArticle,
      ownerName: 'Proprietário Registado (Escrow Verificado)',
      ownerNif: input.ownerNif?.trim() || '999999990',
      cleanedAreaM2: Math.round(input.parcel.spatial.mandatoryCleanAreaM2),
      pirLevelAtWork: input.pirLevelAtWork ?? 2,
      executionMode: 'CONTRACTOR',
      protectedSpeciesCheck: input.parcel.protectedOakNotes,
      photos: [
        {
          id: `ph-before-${shortSuffix}`,
          stage: 'BEFORE',
          zoneLabel: 'Faixa 10-50 m',
          takenAt: new Date(
            input.beforeAfterInput.before.capturedAtUnix * 1000
          ).toISOString(),
          lat: input.beforeAfterInput.before.lat,
          lon: input.beforeAfterInput.before.lon,
          azimuthDeg: input.beforeAfterInput.before.azimuthDeg,
          azimuthCardinal: 'S',
          aiAuditPassed: true,
          aiNotes: 'Registo ANTES validado pelo Agente Retester.',
          exifVerified: true,
        },
        {
          id: `ph-after-${shortSuffix}`,
          stage: 'AFTER',
          zoneLabel: 'Faixa 10-50 m',
          takenAt: new Date(
            input.beforeAfterInput.after.capturedAtUnix * 1000
          ).toISOString(),
          lat: input.beforeAfterInput.after.lat,
          lon: input.beforeAfterInput.after.lon,
          azimuthDeg: input.beforeAfterInput.after.azimuthDeg,
          azimuthCardinal: 'S',
          aiAuditPassed: true,
          aiNotes: `Registo DEPOIS aprovado (ΔGPS ${visionAudit.gpsDistanceMeters} m | ΔAzimute ${visionAudit.azimuthDeltaDeg}°).`,
          exifVerified: true,
        },
      ],
      issuedAt: evaluatedAtIso,
      sha256Hash: proofBundleSha256,
      certificateStatus: 'VALID',
      spatialSnapshot: input.parcel.spatial,
    };
    mintedCertificate = await signCertificateWithEd25519AndTsa(draftCert);
  }

  // Record verdict into the seasonal Exploration / Compliance Graph when parcel is present
  if (input.parcel) {
    await recordSeasonalExplorationEvent({
      parcel: input.parcel,
      fireSeasonYear: new Date(evaluatedAtIso).getUTCFullYear(),
      kind: 'RETESTER_PROOF_VERDICT',
      status:
        verdict === 'CONFORME'
          ? 'VERIFIED_COMPLIANT'
          : verdict === 'INCONCLUSIVO'
            ? 'INCONCLUSIVE_REVIEW'
            : 'OPEN_NON_COMPLIANT',
      actorOrAuthority: 'Agente Retester Proof-Gate (EXIF + gemma3:4b + Sentinel-2)',
      proofHashSha256: proofBundleSha256,
      summaryPt: reasonsPt[0] || `Veredito Retester: ${verdict}`,
      metadata: {
        escrowId: input.escrowId,
        verdict,
        ndviDrop: orbitalSignal.ndviDrop,
        gpsDistanceMeters: visionAudit.gpsDistanceMeters,
        confidence: visionAudit.confidence,
      },
    });
  }

  const result: EscrowRetesterProofGateResult = {
    escrowId: input.escrowId,
    parcelId: input.parcelId,
    verdict,
    workflowState,
    escrowReleaseAuthorized,
    ed25519SigningAuthorized,
    visionAudit,
    orbitalSignal,
    reasonsPt,
    remediationChecklistPt,
    proofBundleSha256,
    ...(mintedCertificate ? { mintedCertificate } : {}),
    evaluatedAtIso,
  };

  escrowRetesterVerdictsMemory.set(input.escrowId, result);

  const pool = await getConnectedPgPool();
  if (pool) {
    try {
      await pool.query(
        `INSERT INTO faixasegura.escrow_retester_verdicts (
           verdict_id, escrow_id, parcel_id, strict_verdict, workflow_state,
           escrow_release_authorized, ed25519_signing_authorized,
           gps_distance_m, azimuth_delta_deg, vlm_confidence, ndvi_drop,
           proof_bundle_sha256, reasons_json, certificate_short_code, evaluated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7,
           $8, $9, $10, $11,
           $12, $13::jsonb, $14, $15::timestamptz
         )`,
        [
          `retester-${input.escrowId}-${proofBundleSha256.slice(0, 8)}`,
          input.escrowId,
          input.parcelId,
          verdict,
          workflowState,
          escrowReleaseAuthorized,
          ed25519SigningAuthorized,
          visionAudit.gpsDistanceMeters,
          visionAudit.azimuthDeltaDeg,
          visionAudit.confidence,
          orbitalSignal.ndviDrop,
          proofBundleSha256,
          JSON.stringify(reasonsPt),
          mintedCertificate?.shortCode ?? null,
          evaluatedAtIso,
        ]
      );
    } catch {
      // Keep in-memory state active when running without live Postgres
    }
  }

  return result;
}
