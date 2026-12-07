import type {
  ComplianceCertificate,
  GeohashGroupBuyCircle,
  IbhsResilientNeighborhoodProgress,
  LatLon,
  ParcelRecord,
  PtTm06Coord,
  QuoteLead,
  VillageDbscanClusterBundle,
} from '../types/domain.ts';
import { ptTm06ToWgs84, wgs84ToPtTm06 } from './spatialEngine.ts';

const GEOHASH_BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/**
 * Pure Base32 Geohash encoder (FS2-051).
 * Precision 6 yields a ~1.2 km x 0.6 km cell, protecting exact rural parcel boundaries and owner PII.
 */
export function encodeGeohash(lat: number, lon: number, precision = 6): string {
  const safeLat = Math.max(-89.999999, Math.min(89.999999, lat));
  const safeLon = Math.max(-179.999999, Math.min(179.999999, lon));
  const targetLen = Math.max(4, Math.min(9, Math.floor(precision)));

  let minLat = -90;
  let maxLat = 90;
  let minLon = -180;
  let maxLon = 180;
  let isEvenBit = true;
  let bit = 0;
  let ch = 0;
  let geohash = '';

  while (geohash.length < targetLen) {
    if (isEvenBit) {
      const midLon = (minLon + maxLon) / 2;
      if (safeLon >= midLon) {
        ch = (ch << 1) | 1;
        minLon = midLon;
      } else {
        ch = ch << 1;
        maxLon = midLon;
      }
    } else {
      const midLat = (minLat + maxLat) / 2;
      if (safeLat >= midLat) {
        ch = (ch << 1) | 1;
        minLat = midLat;
      } else {
        ch = ch << 1;
        maxLat = midLat;
      }
    }
    isEvenBit = !isEvenBit;
    bit++;
    if (bit === 5) {
      geohash += GEOHASH_BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }

  return geohash;
}

export function decodeGeohashBounds(geohash: string): {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  center: LatLon;
  diffuseRadiusM: number;
} {
  const clean = (geohash || '').trim().toLowerCase();
  let minLat = -90;
  let maxLat = 90;
  let minLon = -180;
  let maxLon = 180;
  let isEvenBit = true;

  for (let i = 0; i < clean.length; i++) {
    const idx = GEOHASH_BASE32.indexOf(clean[i]);
    if (idx === -1) break;
    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (isEvenBit) {
        const midLon = (minLon + maxLon) / 2;
        if ((idx & mask) !== 0) minLon = midLon;
        else maxLon = midLon;
      } else {
        const midLat = (minLat + maxLat) / 2;
        if ((idx & mask) !== 0) minLat = midLat;
        else maxLat = midLat;
      }
      isEvenBit = !isEvenBit;
    }
  }

  const center: LatLon = {
    lat: Number(((minLat + maxLat) / 2).toFixed(5)),
    lon: Number(((minLon + maxLon) / 2).toFixed(5)),
  };

  // Precision 6 (~1.2 km x 0.6 km) -> diffuse 650 m privacy circle
  const diffuseRadiusM = clean.length <= 5 ? 2400 : clean.length === 6 ? 650 : 250;
  return { minLat, maxLat, minLon, maxLon, center, diffuseRadiusM };
}

export function computeGroupBuyDiscountPct(participantCount: number): number {
  if (participantCount >= 5) return 25;
  if (participantCount === 4) return 20;
  if (participantCount >= 2) return 15;
  return 0;
}

export interface GroupBuyParticipantEntry {
  geohash6: string;
  parcelId: string;
  dico: string;
  municipality: string;
  parish: string;
  mandatoryCleanAreaM2: number;
  actorUid: string;
  joinedAtIso: string;
}

export const OMNIBUS_ZERO_NEIGHBORS_CTA_PT =
  'Sê o 1.º proprietário desta zona a abrir um Grupo de Aldeia e partilha o link no WhatsApp dos vizinhos para destravar -25% na deslocação de máquinas';

/**
 * Builds an anonymized `geohash6` neighborhood group-buy circle (FS2-051 & FS3-025).
 * Never exposes neighbor names, exact parcel vertices, or tax articles, and never fabricates
 * synthetic neighbor counts or hypothetical € savings when `participantCount < 2` (EU Omnibus Directive 2019/2161).
 */
export function buildGeohashGroupBuyCircle(params: {
  anchorParcel: ParcelRecord;
  allParcels: ParcelRecord[];
  explicitEntries: GroupBuyParticipantEntry[];
  certificates?: ComplianceCertificate[];
  appBaseUrl?: string;
}): GeohashGroupBuyCircle {
  const { anchorParcel, allParcels, explicitEntries } = params;
  const geohash6 = encodeGeohash(
    anchorParcel.spatial.centroidWgs84.lat,
    anchorParcel.spatial.centroidWgs84.lon,
    6
  );
  const bounds = decodeGeohashBounds(geohash6);

  const parcelMap = new Map<string, number>();
  for (const p of allParcels) {
    if (p.isDemoSeed) continue;
    const gh = encodeGeohash(p.spatial.centroidWgs84.lat, p.spatial.centroidWgs84.lon, 6);
    if (gh === geohash6) {
      parcelMap.set(p.id, p.spatial.mandatoryCleanAreaM2);
    }
  }
  for (const entry of explicitEntries) {
    if (entry.geohash6 === geohash6) {
      parcelMap.set(entry.parcelId, entry.mandatoryCleanAreaM2);
    }
  }

  // Only count real opted-in or real non-demo parcels in the cell
  const joinedParcelIds = Array.from(parcelMap.keys());
  const participantCount = joinedParcelIds.length;
  const totalCleanAreaM2 = Math.round(
    Array.from(parcelMap.values()).reduce((sum, v) => sum + v, 0)
  );
  const discountPct = computeGroupBuyDiscountPct(participantCount);

  const baseSoloCostEur = Math.max(220, Math.round(anchorParcel.spatial.mandatoryCleanAreaM2 * 0.36));
  const estimatedSavingsPerParcelEur =
    discountPct > 0 ? Math.round((baseSoloCostEur * discountPct) / 100) : 0;

  const baseUrl = (params.appBaseUrl || 'https://faixasegura.pt').replace(/\/$/, '');
  const shareDeepLink = `${baseUrl}/?autostart=1&groupbuy=${encodeURIComponent(geohash6)}&concelho=${encodeURIComponent(anchorParcel.dico)}`;

  const whatsappMessagePt =
    participantCount >= 2
      ? `Tenho um terreno em ${anchorParcel.parish} (${anchorParcel.municipality}) e somos já ${participantCount} vizinhos a agrupar limpeza florestal na quadrícula ${geohash6.toUpperCase()} para poupar ${discountPct}% na deslocação de máquinas. Junta o teu terreno aqui: ${shareDeepLink}`
      : `Tenho um terreno em ${anchorParcel.parish} (${anchorParcel.municipality}) e estou a abrir um Grupo de Aldeia (quadrícula ${geohash6.toUpperCase()}) para destravarmos até -25% na deslocação de máquinas florestais: ${shareDeepLink}`;

  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(whatsappMessagePt)}`;

  const resilientNeighborhoodSeal = computeIbhsResilientNeighborhoodProgress({
    cellId: geohash6,
    municipality: anchorParcel.municipality,
    parish: anchorParcel.parish,
    parcelsInScope: allParcels.filter(
      (p) =>
        !p.isDemoSeed &&
        encodeGeohash(p.spatial.centroidWgs84.lat, p.spatial.centroidWgs84.lon, 6) === geohash6
    ),
    certificates: params.certificates ?? [],
  });

  return {
    geohash6,
    municipality: anchorParcel.municipality,
    parish: anchorParcel.parish,
    dico: anchorParcel.dico,
    centerWgs84: bounds.center,
    diffuseRadiusM: bounds.diffuseRadiusM,
    participantCount,
    totalCleanAreaM2,
    discountPct,
    estimatedSavingsPerParcelEur,
    joinedParcelIds,
    whatsappShareUrl,
    whatsappMessagePt,
    resilientNeighborhoodSeal,
  };
}

/**
 * Sprint 5 — FS3-049: "Selo Aldeia / Condomínio Resiliente" (IBHS Wildfire Prepared Neighborhood 2026)
 *
 * Strictly computed from real non-demo parcels & valid annual certificates (ZERO fabricated percentages):
 * - When `monitoredParcelsCount === 0`, returns `compliancePct = 0` and an honest onboarding notice.
 * - Unlocks the IBHS Resilient Neighborhood Seal when `>= 75%` of monitored parcels in the cell/parish
 *   hold a valid annual certificate (minimum 3 parcels to form a neighborhood unit).
 */
export function computeIbhsResilientNeighborhoodProgress(params: {
  cellId: string;
  municipality: string;
  parish: string;
  parcelsInScope: ParcelRecord[];
  certificates: ComplianceCertificate[];
}): IbhsResilientNeighborhoodProgress {
  const realParcels = params.parcelsInScope.filter((p) => !p.isDemoSeed);
  const monitoredParcelsCount = realParcels.length;

  if (monitoredParcelsCount === 0) {
    return {
      cellId: params.cellId.toUpperCase(),
      settlementLabelPt: `Aglomerado / Quadrícula ${params.cellId.toUpperCase()} (${params.parish})`,
      municipality: params.municipality,
      parish: params.parish,
      targetThresholdPct: 75,
      monitoredParcelsCount: 0,
      compliantParcelsCount: 0,
      enhancedHardenedCount: 0,
      compliancePct: 0,
      remainingLotsForSeal: 3,
      sealUnlocked: false,
      statusHeadlinePt: `0 lotes registados nesta quadrícula de ${params.parish}: registe e certifique pelo menos 3 lotes vizinhos (>= 75% conformes) para ativar o Selo Aldeia / Condomínio Resiliente IBHS 2026.`,
    };
  }

  const validCertsByParcel = new Map<string, ComplianceCertificate>();
  for (const cert of params.certificates) {
    if (cert.certificateStatus && cert.certificateStatus !== 'VALID') continue;
    validCertsByParcel.set(cert.parcelId, cert);
  }

  let compliantParcelsCount = 0;
  let enhancedHardenedCount = 0;
  for (const p of realParcels) {
    const c = validCertsByParcel.get(p.id);
    if (c) {
      compliantParcelsCount += 1;
      if (c.certificationTier === 'ENHANCED_HOME_HARDENED' || (c.casaSeguraScore ?? 0) >= 85) {
        enhancedHardenedCount += 1;
      }
    }
  }

  const compliancePct = Math.min(
    100,
    Math.round((compliantParcelsCount / monitoredParcelsCount) * 100)
  );
  const minRequiredFor75 = Math.max(3, Math.ceil(monitoredParcelsCount * 0.75));
  const remainingLotsForSeal = Math.max(0, minRequiredFor75 - compliantParcelsCount);
  const sealUnlocked = monitoredParcelsCount >= 3 && compliancePct >= 75;

  const statusHeadlinePt = sealUnlocked
    ? `Selo Aldeia / Condomínio Resiliente IBHS 2026 ATIVO em ${params.parish} (${compliancePct}% · ${compliantParcelsCount}/${monitoredParcelsCount} lotes certificados).`
    : `${compliancePct}% conforme (${compliantParcelsCount}/${monitoredParcelsCount} lotes certificados em ${params.parish}) — faltam ${remainingLotsForSeal} lote(s) vizinho(s) para atingir >= 75% e desbloquear o Selo Condomínio Resiliente IBHS 2026.`;

  return {
    cellId: params.cellId.toUpperCase(),
    settlementLabelPt: `Aglomerado / Quadrícula ${params.cellId.toUpperCase()} (${params.parish})`,
    municipality: params.municipality,
    parish: params.parish,
    targetThresholdPct: 75,
    monitoredParcelsCount,
    compliantParcelsCount,
    enhancedHardenedCount,
    compliancePct,
    remainingLotsForSeal,
    sealUnlocked,
    statusHeadlinePt,
  };
}

function euclideanDistancePtTm06(a: PtTm06Coord, b: PtTm06Coord): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Deterministic Euclidean DBSCAN clustering in official Portuguese metric projection EPSG:3763 (PT-TM06),
 * mirroring `ST_ClusterDBSCAN(ST_Centroid(geom_3763), eps := 1000, minpoints := 3) OVER (PARTITION BY dico)` (FS2-055).
 */
export function runDbscanParcelClusteringEpsg3763(params: {
  parcels: ParcelRecord[];
  quotes?: QuoteLead[];
  epsMeters?: number;
  minPoints?: number;
  dicoFilter?: string;
}): VillageDbscanClusterBundle[] {
  const epsMeters = Math.max(100, Math.min(5000, params.epsMeters ?? 1000));
  const minPoints = Math.max(2, Math.min(20, Math.floor(params.minPoints ?? 3)));
  const quotes = params.quotes ?? [];

  const filteredParcels = params.dicoFilter
    ? params.parcels.filter((p) => p.dico === params.dicoFilter)
    : params.parcels;

  // Partition by municipality DICO just like `OVER (PARTITION BY p.dico)` in PostGIS
  const byDico = new Map<string, ParcelRecord[]>();
  for (const parcel of filteredParcels) {
    const bucket = byDico.get(parcel.dico) ?? [];
    bucket.push(parcel);
    byDico.set(parcel.dico, bucket);
  }

  const bundles: VillageDbscanClusterBundle[] = [];

  for (const [dico, muniParcels] of byDico.entries()) {
    if (muniParcels.length < minPoints) continue;

    const coords: PtTm06Coord[] = muniParcels.map((p) =>
      p.spatial?.centroidPtTm06
        ? p.spatial.centroidPtTm06
        : wgs84ToPtTm06(p.spatial.centroidWgs84)
    );

    const n = muniParcels.length;
    const labels = new Array<number>(n).fill(-1); // -1 = unvisited, -2 = noise, >= 0 = clusterId
    let nextClusterId = 0;

    const regionQuery = (idx: number): number[] => {
      const neighbors: number[] = [];
      for (let j = 0; j < n; j++) {
        if (euclideanDistancePtTm06(coords[idx], coords[j]) <= epsMeters) {
          neighbors.push(j);
        }
      }
      return neighbors;
    };

    for (let i = 0; i < n; i++) {
      if (labels[i] !== -1) continue;
      const neighbors = regionQuery(i);
      if (neighbors.length < minPoints) {
        labels[i] = -2;
        continue;
      }

      const cid = nextClusterId++;
      labels[i] = cid;
      const seedQueue = neighbors.filter((idx) => idx !== i);
      const inQueue = new Set<number>(seedQueue);

      let head = 0;
      while (head < seedQueue.length) {
        const q = seedQueue[head++];
        if (labels[q] === -2) {
          labels[q] = cid;
        }
        if (labels[q] !== -1) continue;
        labels[q] = cid;

        const qNeighbors = regionQuery(q);
        if (qNeighbors.length >= minPoints) {
          for (const nb of qNeighbors) {
            if (!inQueue.has(nb)) {
              inQueue.add(nb);
              seedQueue.push(nb);
            }
          }
        }
      }
    }

    for (let cid = 0; cid < nextClusterId; cid++) {
      const memberIndices: number[] = [];
      for (let i = 0; i < n; i++) {
        if (labels[i] === cid) memberIndices.push(i);
      }
      if (memberIndices.length < minPoints) continue;

      const memberParcels = memberIndices.map((idx) => muniParcels[idx]);
      const memberCoords = memberIndices.map((idx) => coords[idx]);
      const parcelIds = memberParcels.map((p) => p.id);
      const parcelIdSet = new Set(parcelIds);
      const matchedQuotes = quotes.filter((q) => parcelIdSet.has(q.parcelId));

      const totalCleanAreaM2 = Math.round(
        memberParcels.reduce((sum, p) => sum + p.spatial.mandatoryCleanAreaM2, 0)
      );
      const totalCleanAreaHa = Number((totalCleanAreaM2 / 10_000).toFixed(4));

      const weightedSlopeSum = memberParcels.reduce(
        (sum, p) => sum + p.avgSlopePct * Math.max(1, p.spatial.mandatoryCleanAreaM2),
        0
      );
      const weightedAvgSlopePct = Number(
        (weightedSlopeSum / Math.max(1, totalCleanAreaM2)).toFixed(1)
      );

      let maxInterParcelDistanceM = 0;
      for (let a = 0; a < memberCoords.length; a++) {
        for (let b = a + 1; b < memberCoords.length; b++) {
          const d = euclideanDistancePtTm06(memberCoords[a], memberCoords[b]);
          if (d > maxInterParcelDistanceM) maxInterParcelDistanceM = d;
        }
      }

      const meanX =
        memberCoords.reduce((sum, c) => sum + c.x, 0) / Math.max(1, memberCoords.length);
      const meanY =
        memberCoords.reduce((sum, c) => sum + c.y, 0) / Math.max(1, memberCoords.length);
      const centroidPtTm06: PtTm06Coord = {
        x: Number(meanX.toFixed(2)),
        y: Number(meanY.toFixed(2)),
      };
      const centroidWgs84 = ptTm06ToWgs84(centroidPtTm06);

      const mobilizationDiscountPct = memberParcels.length >= 5 ? 25 : 18;
      const unitRateEurM2 = weightedAvgSlopePct > 20 ? 0.42 : 0.31;
      const estimatedBundleValueEur = Math.round(
        totalCleanAreaM2 * unitRateEurM2 * (1 - mobilizationDiscountPct / 100)
      );

      const anchor = memberParcels[0];
      bundles.push({
        bundleId: `bundle-${dico}-c${cid + 1}`,
        clusterIndex: cid,
        dico,
        municipality: anchor.municipality,
        parish: anchor.parish,
        epsMeters,
        minPoints,
        parcelIds,
        quoteIds: matchedQuotes.map((q) => q.id),
        parcelCount: memberParcels.length,
        totalCleanAreaM2,
        totalCleanAreaHa,
        weightedAvgSlopePct,
        maxInterParcelDistanceM: Number(maxInterParcelDistanceM.toFixed(1)),
        mobilizationDiscountPct,
        estimatedBundleValueEur,
        centroidWgs84,
        centroidPtTm06,
        createdAtIso: new Date().toISOString(),
      });
    }
  }

  return bundles.sort((a, b) => b.totalCleanAreaM2 - a.totalCleanAreaM2);
}
