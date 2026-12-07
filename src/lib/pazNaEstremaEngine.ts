import type {
  ComplianceCertificate,
  LatLon,
  NeighborPeaceCrossCheckResult,
} from '../types/domain';
import { sha256HexIsomorphic } from './atInvoiceQrParser';
import { computePolygonMetrics3763, wgs84ToPtTm06 } from './spatialEngine';

export interface AnonymousQuoteScheduleCandidate {
  quoteId: string;
  parcelId: string;
  bupiRggId?: string;
  dico?: string;
  polygonWgs84?: LatLon[];
  centroidWgs84?: LatLon;
  escrowOrQuoteStatus:
    | 'ADJUDICATED_30_HELD'
    | 'COMPLETED_100_RELEASED'
    | 'AWARDED'
    | 'QUOTED'
    | 'OPEN';
  scheduledStartDateIso?: string;
  updatedAtIso?: string;
}

function pointInRingLatLon(pt: LatLon, ring: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].lon;
    const yi = ring[i].lat;
    const xj = ring[j].lon;
    const yj = ring[j].lat;
    const intersect =
      yi > pt.lat !== yj > pt.lat &&
      pt.lon < ((xj - xi) * (pt.lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonsAdjacentOrIntersecting3763(
  polyA: LatLon[],
  polyB: LatLon[],
  adjacencyToleranceM = 35
): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  for (const v of polyA) {
    if (pointInRingLatLon(v, polyB)) return true;
  }
  for (const v of polyB) {
    if (pointInRingLatLon(v, polyA)) return true;
  }

  const ptsA = polyA.map(wgs84ToPtTm06);
  const ptsB = polyB.map(wgs84ToPtTm06);
  for (const a of ptsA) {
    for (const b of ptsB) {
      if (Math.hypot(a.x - b.x, a.y - b.y) <= adjacencyToleranceM) {
        return true;
      }
    }
  }
  return false;
}

/**
 * FS3-059 — Protocolo Anónimo de Verificação Cruzada *"Paz na Estrema"* (100% Zero-PII):
 * Checks whether an adjoining at-risk parcel polygon (or BUPi reference) already has:
 *  1. A valid Digital Compliance Certificate (`<= 365` days old, not revoked); OR
 *  2. An Escrow-adjudicated / scheduled clearing intervention within the next 15 days.
 *
 * Strictly strips all personal & financial data (owner name, NIF, email, phone, address, contractor price).
 */
export function evaluateAnonymousNeighborPeaceCheck(params: {
  targetNeighborPolygonWgs84: LatLon[];
  targetNeighborBupiRef?: string;
  requesterParcelId?: string;
  certificates: ComplianceCertificate[];
  scheduledQuotes: AnonymousQuoteScheduleCandidate[];
  referenceDate?: Date;
}): NeighborPeaceCrossCheckResult {
  const refNow = params.referenceDate ?? new Date();
  const refMs = refNow.getTime();
  const targetBupiNorm = (params.targetNeighborBupiRef ?? '').trim().toUpperCase();
  const targetPoly = params.targetNeighborPolygonWgs84;
  const targetCentroid =
    targetPoly.length >= 3
      ? computePolygonMetrics3763(targetPoly).centroidPtTm06
      : null;

  const privacyGuaranteePt =
    'Verificação anónima "Paz na Estrema" (RGPD Privacy-by-Design): zero exposição de nome, NIF, contactos do proprietário vizinho ou valores financeiros de adjudicação.';

  // 1. Check active Compliance Certificates (excluding the requester's own parcel!)
  for (const cert of params.certificates) {
    if (params.requesterParcelId && cert.parcelId === params.requesterParcelId) {
      continue;
    }
    if (
      cert.certificateStatus === 'REVOKED_BY_OWNER' ||
      cert.certificateStatus === 'REDACTED_GDPR_ART17'
    ) {
      continue;
    }

    const issuedMs = Date.parse(cert.issuedAt);
    const ageDays = Number.isFinite(issuedMs) ? (refMs - issuedMs) / 86_400_000 : 0;
    if (ageDays > 365) continue;

    const bupiMatches =
      Boolean(targetBupiNorm) &&
      cert.bupiRggId.trim().toUpperCase() === targetBupiNorm;

    const certPoly = cert.spatialSnapshot?.polygons?.parcel ?? [];
    const geomMatches =
      targetPoly.length >= 3 &&
      certPoly.length >= 3 &&
      polygonsAdjacentOrIntersecting3763(targetPoly, certPoly, 28);

    if (bupiMatches || geomMatches) {
      const issuedYear = Number.isFinite(issuedMs)
        ? new Date(issuedMs).getUTCFullYear()
        : refNow.getUTCFullYear();
      const anonHash = sha256HexIsomorphic(`PEACE-CERT:${cert.shortCode}:${issuedYear}`).slice(
        0,
        12
      ).toUpperCase();

      return {
        checkedAtIso: refNow.toISOString(),
        peaceConfirmed: true,
        peaceStatus: 'CERTIFIED_VALID',
        anonymousAttestationRef: `PAZ-${anonHash}`,
        validUntilYear: issuedYear + 1,
        reassuranceSealPt:
          'Boa notícia: este terreno confinante já tem limpeza certificada e válida na campanha anual.',
        privacyGuaranteePt,
      };
    }
  }

  // 2. Check Escrow-adjudicated or scheduled clearing interventions within the next 15 days
  for (const q of params.scheduledQuotes) {
    if (params.requesterParcelId && q.parcelId === params.requesterParcelId) {
      continue;
    }
    const isAdjudicatedOrAwarded =
      q.escrowOrQuoteStatus === 'ADJUDICATED_30_HELD' ||
      q.escrowOrQuoteStatus === 'COMPLETED_100_RELEASED' ||
      q.escrowOrQuoteStatus === 'AWARDED';
    if (!isAdjudicatedOrAwarded) continue;

    let scheduledWithinDays = 7;
    if (q.scheduledStartDateIso) {
      const startMs = Date.parse(q.scheduledStartDateIso);
      if (Number.isFinite(startMs)) {
        const diffDays = Math.ceil((startMs - refMs) / 86_400_000);
        if (diffDays > 15 || diffDays < -30) {
          continue;
        }
        scheduledWithinDays = Math.max(1, diffDays);
      }
    }

    const bupiMatches =
      Boolean(targetBupiNorm) &&
      Boolean(q.bupiRggId) &&
      q.bupiRggId!.trim().toUpperCase() === targetBupiNorm;

    let geomMatches = false;
    if (targetPoly.length >= 3 && q.polygonWgs84 && q.polygonWgs84.length >= 3) {
      geomMatches = polygonsAdjacentOrIntersecting3763(targetPoly, q.polygonWgs84, 28);
    } else if (targetCentroid && q.centroidWgs84) {
      const qc = wgs84ToPtTm06(q.centroidWgs84);
      geomMatches = Math.hypot(targetCentroid.x - qc.x, targetCentroid.y - qc.y) <= 75;
    }

    if (bupiMatches || geomMatches) {
      const anonHash = sha256HexIsomorphic(`PEACE-ESCROW:${q.quoteId}`).slice(0, 12).toUpperCase();
      return {
        checkedAtIso: refNow.toISOString(),
        peaceConfirmed: true,
        peaceStatus: 'ESCROW_SCHEDULED_15D',
        anonymousAttestationRef: `PAZ-${anonHash}`,
        scheduledWithinDays,
        reassuranceSealPt:
          'Boa notícia: este terreno confinante já tem limpeza adjudicada e agendada',
        privacyGuaranteePt,
      };
    }
  }

  return {
    checkedAtIso: refNow.toISOString(),
    peaceConfirmed: false,
    peaceStatus: 'NO_VERIFIED_RECORD',
    privacyGuaranteePt,
  };
}
