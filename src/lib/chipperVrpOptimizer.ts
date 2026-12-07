import type {
  ChipperPickupRequest,
  ChipperVrpDailyTrip,
  ChipperVrpRoutePlan,
  ChipperVrpStop,
  LatLon,
  PtTm06Coord,
} from '../types/domain.ts';
import { wgs84ToPtTm06 } from './spatialEngine.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from './urlSafety.ts';

/**
 * Sprint 5 — FS3-056: Capacitated VRP / TSP Optimizer with 2-opt Local Search for Municipal / Parish
 * Slash Chipper Collection ("Dia do Destroçador na Aldeia").
 *
 * Architecture:
 * - Queries OSRM Table API (`/table/v1/driving/...`) via anti-SSRF `safeOutboundFetch` when available,
 *   or falls back deterministically to `EPSG:3763` metric distance with a `1.32x` rural road sinuosity factor.
 * - Splits stops into daily trips respecting `truckCapacityM3` (default `18 m³` per truck/trailer load).
 * - Optimizes each trip sequence via Nearest-Neighbor construction + **2-opt** local search edge-swap refinement.
 * - Exports ready-to-open Google Maps multi-stop URLs, Waze navigation links, and a printable driver sheet.
 */

const RURAL_ROAD_SINUOSITY_FACTOR = 1.32;
const AVG_CHIPPER_TRUCK_SPEED_KMH = 34;
const SERVICE_MINUTES_PER_M3 = 4.5;
const FIXED_STOP_SETUP_MINUTES = 8;

export interface DistanceDurationMatrix {
  source: 'OSRM_LIVE_ROAD_MATRIX' | 'PT_TM06_SINUOSITY_FALLBACK';
  /** `distancesKm[i][j]` for node 0 = depot, nodes 1..N = requests */
  distancesKm: number[][];
  durationsMin: number[][];
}

export function buildPtTm06FallbackMatrix(nodesWgs84: LatLon[]): DistanceDurationMatrix {
  const n = nodesWgs84.length;
  const pts: PtTm06Coord[] = nodesWgs84.map((pt) => wgs84ToPtTm06(pt));
  const distancesKm: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const durationsMin: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const euclidKm = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) / 1000;
      const roadKm = Number((euclidKm * RURAL_ROAD_SINUOSITY_FACTOR).toFixed(3));
      distancesKm[i][j] = roadKm;
      durationsMin[i][j] = Number(((roadKm / AVG_CHIPPER_TRUCK_SPEED_KMH) * 60).toFixed(1));
    }
  }

  return {
    source: 'PT_TM06_SINUOSITY_FALLBACK',
    distancesKm,
    durationsMin,
  };
}

export async function fetchOsrmOrFallbackRoadMatrix(params: {
  nodesWgs84: LatLon[];
  osrmBaseUrl?: string;
  skipLiveNetwork?: boolean;
}): Promise<DistanceDurationMatrix> {
  const { nodesWgs84 } = params;
  if (nodesWgs84.length <= 1 || params.skipLiveNetwork || nodesWgs84.length > 35) {
    return buildPtTm06FallbackMatrix(nodesWgs84);
  }

  const base = (
    params.osrmBaseUrl ||
    process.env.OSRM_TABLE_BASE_URL ||
    'https://router.project-osrm.org'
  ).replace(/\/$/, '');
  const coordStr = nodesWgs84
    .map((c) => `${c.lon.toFixed(5)},${c.lat.toFixed(5)}`)
    .join(';');
  const targetUrl = `${base}/table/v1/driving/${coordStr}?annotations=distance,duration`;

  const safeCheck = validateSafeExternalUrl(targetUrl, { allowHttp: false });
  if (!safeCheck.valid || !safeCheck.normalizedUrl) {
    return buildPtTm06FallbackMatrix(nodesWgs84);
  }

  try {
    const resp = await safeOutboundFetch(safeCheck.normalizedUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-GTF-VRP/2026' },
      timeoutMs: 2800,
    });
    if (!resp.ok) {
      return buildPtTm06FallbackMatrix(nodesWgs84);
    }
    const json = (await resp.json()) as {
      code?: string;
      distances?: Array<Array<number | null>>;
      durations?: Array<Array<number | null>>;
    };
    if (
      json.code !== 'Ok' ||
      !Array.isArray(json.distances) ||
      json.distances.length !== nodesWgs84.length
    ) {
      return buildPtTm06FallbackMatrix(nodesWgs84);
    }

    const fallback = buildPtTm06FallbackMatrix(nodesWgs84);
    const n = nodesWgs84.length;
    const distancesKm: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const durationsMin: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const rawDistM = json.distances[i]?.[j];
        const rawDurS = json.durations?.[i]?.[j];
        if (typeof rawDistM === 'number' && Number.isFinite(rawDistM)) {
          distancesKm[i][j] = Number((rawDistM / 1000).toFixed(3));
        } else {
          distancesKm[i][j] = fallback.distancesKm[i][j];
        }
        if (typeof rawDurS === 'number' && Number.isFinite(rawDurS)) {
          durationsMin[i][j] = Number((rawDurS / 60).toFixed(1));
        } else {
          durationsMin[i][j] = fallback.durationsMin[i][j];
        }
      }
    }

    return {
      source: 'OSRM_LIVE_ROAD_MATRIX',
      distancesKm,
      durationsMin,
    };
  } catch {
    return buildPtTm06FallbackMatrix(nodesWgs84);
  }
}

export function computeClosedTourDistanceKm(
  stopNodeIndices: number[],
  distancesKm: number[][]
): number {
  if (stopNodeIndices.length === 0) return 0;
  let total = distancesKm[0][stopNodeIndices[0]] ?? 0;
  for (let i = 0; i < stopNodeIndices.length - 1; i++) {
    total += distancesKm[stopNodeIndices[i]][stopNodeIndices[i + 1]] ?? 0;
  }
  total += distancesKm[stopNodeIndices[stopNodeIndices.length - 1]][0] ?? 0;
  return Number(total.toFixed(3));
}

/**
 * Nearest-Neighbor initial tour + deterministic 2-opt local search edge swap optimization.
 * Node `0` in `distancesKm` is the Municipal / Parish Depot (Estaleiro Municipal).
 */
export function optimizeSingleTripTsp2Opt(
  nodeIndices: number[],
  distancesKm: number[][]
): number[] {
  if (nodeIndices.length <= 1) return [...nodeIndices];

  // 1. Nearest-Neighbor construction from depot (node 0)
  const remaining = new Set<number>(nodeIndices);
  const route: number[] = [];
  let current = 0;

  while (remaining.size > 0) {
    let bestNext = -1;
    let bestDist = Infinity;
    for (const candidate of remaining) {
      const d = distancesKm[current][candidate] ?? Infinity;
      if (d < bestDist) {
        bestDist = d;
        bestNext = candidate;
      }
    }
    if (bestNext === -1) break;
    route.push(bestNext);
    remaining.delete(bestNext);
    current = bestNext;
  }

  // 2. 2-opt edge-reversal local search until local optimum
  if (route.length >= 3) {
    let improved = true;
    let guardIterations = 0;
    while (improved && guardIterations < 80) {
      improved = false;
      guardIterations++;
      for (let i = 0; i < route.length - 1; i++) {
        for (let k = i + 1; k < route.length; k++) {
          const prevNode = i === 0 ? 0 : route[i - 1];
          const nextNode = k === route.length - 1 ? 0 : route[k + 1];
          const a = route[i];
          const b = route[k];

          // Compare symmetric segment reversal delta on full tour
          const candidateRoute = [
            ...route.slice(0, i),
            ...route.slice(i, k + 1).reverse(),
            ...route.slice(k + 1),
          ];
          const beforeCost = computeClosedTourDistanceKm(route, distancesKm);
          const afterCost = computeClosedTourDistanceKm(candidateRoute, distancesKm);
          void prevNode;
          void nextNode;
          void a;
          void b;

          if (afterCost + 1e-4 < beforeCost) {
            route.splice(0, route.length, ...candidateRoute);
            improved = true;
          }
        }
      }
    }
  }

  return route;
}

export function buildGoogleMapsMultiStopUrl(depot: LatLon, stops: LatLon[]): string {
  if (stops.length === 0) {
    return `https://www.google.com/maps/search/?api=1&query=${depot.lat.toFixed(6)},${depot.lon.toFixed(6)}`;
  }
  const origin = `${depot.lat.toFixed(6)},${depot.lon.toFixed(6)}`;
  const destination = origin;
  const waypoints = stops
    .slice(0, 9)
    .map((s) => `${s.lat.toFixed(6)},${s.lon.toFixed(6)}`)
    .join('|');
  return (
    `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}` +
    `&destination=${encodeURIComponent(destination)}` +
    `&waypoints=${encodeURIComponent(waypoints)}&travelmode=driving`
  );
}

export function buildWazeStopUrl(target: LatLon): string {
  return `https://waze.com/ul?ll=${target.lat.toFixed(6)},${target.lon.toFixed(6)}&navigate=yes`;
}

/**
 * Solves the Capacitated Vehicle Routing Problem (CVRP) for municipal/parish slash chipper trucks:
 * 1. Sweeps requests by polar angle around the municipal depot so geographically coherent clusters share a truck load.
 * 2. Splits loads whenever cumulative slash exceeds `truckCapacityM3` (default `18 m³`).
 * 3. Runs Nearest-Neighbor + 2-opt TSP optimization per daily trip.
 */
export async function optimizeMunicipalChipperVrp(params: {
  requests: ChipperPickupRequest[];
  municipality: string;
  dico: string;
  dicofre?: string;
  depotWgs84: LatLon;
  depotLabelPt?: string;
  truckCapacityM3?: number;
  skipLiveOsrm?: boolean;
}): Promise<ChipperVrpRoutePlan> {
  const truckCapacityM3 = Math.max(4, Math.min(80, Number(params.truckCapacityM3) || 18));
  const depotLabelPt =
    params.depotLabelPt || `Estaleiro Municipal / Junta (${params.municipality})`;

  const activeRequests = params.requests.filter((r) => {
    if (params.dicofre && r.dicofre !== params.dicofre) return false;
    if (params.dico && r.dico !== params.dico) return false;
    return Number(r.estimatedSlashM3) > 0;
  });

  if (activeRequests.length === 0) {
    return {
      routeId: `vrp-${params.dico}-empty`,
      generatedAtIso: new Date().toISOString(),
      municipality: params.municipality,
      dico: params.dico,
      dicofre: params.dicofre,
      depotLabelPt,
      depotWgs84: params.depotWgs84,
      truckCapacityM3,
      matrixSource: 'PT_TM06_SINUOSITY_FALLBACK',
      totalStops: 0,
      totalSlashVolumeM3: 0,
      naiveDistanceKm: 0,
      optimizedDistanceKm: 0,
      distanceSavedKm: 0,
      distanceSavedPct: 0,
      trips: [],
      printableDriverSheetTextPt: `Sem pedidos pendentes de recolha/biotrituração em ${params.municipality}.`,
    };
  }

  const nodesWgs84: LatLon[] = [
    params.depotWgs84,
    ...activeRequests.map((r) => r.gatePinWgs84),
  ];
  const matrix = await fetchOsrmOrFallbackRoadMatrix({
    nodesWgs84,
    skipLiveNetwork: params.skipLiveOsrm,
  });

  // Naive baseline: chronological FIFO order split by truck capacity
  const chronologicalIndices = activeRequests.map((_, i) => i + 1);
  let naiveDistanceKm = 0;
  {
    let bucket: number[] = [];
    let bucketLoad = 0;
    for (const nodeIdx of chronologicalIndices) {
      const vol = Math.min(truckCapacityM3, activeRequests[nodeIdx - 1].estimatedSlashM3);
      if (bucket.length > 0 && bucketLoad + vol > truckCapacityM3) {
        naiveDistanceKm += computeClosedTourDistanceKm(bucket, matrix.distancesKm);
        bucket = [];
        bucketLoad = 0;
      }
      bucket.push(nodeIdx);
      bucketLoad += vol;
    }
    if (bucket.length > 0) {
      naiveDistanceKm += computeClosedTourDistanceKm(bucket, matrix.distancesKm);
    }
  }

  // Polar sweep around depot in EPSG:3763 for coherent spatial clustering before capacity split
  const depot3763 = wgs84ToPtTm06(params.depotWgs84);
  const sortedByPolarSweep = activeRequests
    .map((req, idx) => {
      const pt = req.gatePinPtTm06 ?? wgs84ToPtTm06(req.gatePinWgs84);
      const angle = Math.atan2(pt.y - depot3763.y, pt.x - depot3763.x);
      return { nodeIdx: idx + 1, req, angle };
    })
    .sort((a, b) => a.angle - b.angle);

  const rawTripsNodeGroups: number[][] = [];
  let currentGroup: number[] = [];
  let currentLoadM3 = 0;

  for (const item of sortedByPolarSweep) {
    const clampedVol = Math.min(truckCapacityM3, Math.max(0.5, item.req.estimatedSlashM3));
    if (currentGroup.length > 0 && currentLoadM3 + clampedVol > truckCapacityM3) {
      rawTripsNodeGroups.push(currentGroup);
      currentGroup = [];
      currentLoadM3 = 0;
    }
    currentGroup.push(item.nodeIdx);
    currentLoadM3 += clampedVol;
  }
  if (currentGroup.length > 0) {
    rawTripsNodeGroups.push(currentGroup);
  }

  const trips: ChipperVrpDailyTrip[] = [];
  let optimizedDistanceKm = 0;
  let totalSlashVolumeM3 = 0;

  rawTripsNodeGroups.forEach((group, tIdx) => {
    const orderedNodes = optimizeSingleTripTsp2Opt(group, matrix.distancesKm);
    const stops: ChipperVrpStop[] = [];
    let cumLoad = 0;
    let prevNode = 0;
    let tripDriveMin = 0;
    let tripServiceMin = 0;

    orderedNodes.forEach((nodeIdx, sIdx) => {
      const req = activeRequests[nodeIdx - 1];
      const legKm = matrix.distancesKm[prevNode][nodeIdx] ?? 0;
      const legMin = matrix.durationsMin[prevNode][nodeIdx] ?? 0;
      cumLoad = Number((cumLoad + req.estimatedSlashM3).toFixed(1));
      totalSlashVolumeM3 = Number((totalSlashVolumeM3 + req.estimatedSlashM3).toFixed(1));
      tripDriveMin += legMin;
      tripServiceMin += FIXED_STOP_SETUP_MINUTES + req.estimatedSlashM3 * SERVICE_MINUTES_PER_M3;

      stops.push({
        stopOrder: sIdx + 1,
        requestId: req.id,
        parcelId: req.parcelId,
        parcelLabel: req.parcelLabel,
        parish: req.parish,
        gatePinWgs84: req.gatePinWgs84,
        gatePinPtTm06: req.gatePinPtTm06 ?? wgs84ToPtTm06(req.gatePinWgs84),
        estimatedSlashM3: req.estimatedSlashM3,
        cumulativeLoadM3: cumLoad,
        legDistanceKm: Number(legKm.toFixed(2)),
        legDurationMinutes: Math.max(1, Math.round(legMin)),
      });
      prevNode = nodeIdx;
    });

    // Return leg to depot/biomass plant
    const returnMin = matrix.durationsMin[prevNode][0] ?? 0;
    tripDriveMin += returnMin;
    const tripDistanceKm = Number(
      computeClosedTourDistanceKm(orderedNodes, matrix.distancesKm).toFixed(2)
    );
    optimizedDistanceKm = Number((optimizedDistanceKm + tripDistanceKm).toFixed(2));

    trips.push({
      tripIndex: tIdx + 1,
      tripLabelPt: `Volta #${tIdx + 1} · Camião Biotriturador (${stops.length} portões · ${cumLoad.toFixed(1)}/${truckCapacityM3} m³)`,
      stops,
      tripSlashVolumeM3: cumLoad,
      capacityUtilizationPct: Math.min(100, Math.round((cumLoad / truckCapacityM3) * 100)),
      tripDistanceKm,
      estimatedDurationMinutes: Math.round(tripDriveMin + tripServiceMin),
      googleMapsMultiStopUrl: buildGoogleMapsMultiStopUrl(
        params.depotWgs84,
        stops.map((s) => s.gatePinWgs84)
      ),
      wazeFirstStopUrl: buildWazeStopUrl(stops[0].gatePinWgs84),
    });
  });

  naiveDistanceKm = Number(Math.max(optimizedDistanceKm, naiveDistanceKm).toFixed(2));
  const distanceSavedKm = Number(Math.max(0, naiveDistanceKm - optimizedDistanceKm).toFixed(2));
  const distanceSavedPct =
    naiveDistanceKm > 0
      ? Number(((distanceSavedKm / naiveDistanceKm) * 100).toFixed(1))
      : 0;

  const sheetLines: string[] = [
    `FOLHA DE OBRA DIÁRIA — ROTA DO BIOTRITURADOR (${params.municipality.toUpperCase()})`,
    `Partida/Descarga: ${depotLabelPt} | Capacidade Camião: ${truckCapacityM3} m³`,
    `Total: ${activeRequests.length} portões | Volume: ${totalSlashVolumeM3.toFixed(1)} m³ | Distância Otimizada 2-opt: ${optimizedDistanceKm.toFixed(1)} km (-${distanceSavedPct}%)`,
    '--------------------------------------------------------------------------------',
  ];
  for (const trip of trips) {
    sheetLines.push(
      `\n[${trip.tripLabelPt} — ${trip.tripDistanceKm} km · ~${trip.estimatedDurationMinutes} min]`
    );
    for (const s of trip.stops) {
      sheetLines.push(
        `  ${s.stopOrder}. ${s.parcelLabel} (${s.parish}) — ${s.estimatedSlashM3} m³ (Acum.: ${s.cumulativeLoadM3} m³) | GPS: ${s.gatePinWgs84.lat.toFixed(5)}, ${s.gatePinWgs84.lon.toFixed(5)}`
      );
    }
  }

  return {
    routeId: `vrp-${params.dico}-${Date.now().toString(36)}`,
    generatedAtIso: new Date().toISOString(),
    municipality: params.municipality,
    dico: params.dico,
    dicofre: params.dicofre,
    depotLabelPt,
    depotWgs84: params.depotWgs84,
    truckCapacityM3,
    matrixSource: matrix.source,
    totalStops: activeRequests.length,
    totalSlashVolumeM3,
    naiveDistanceKm,
    optimizedDistanceKm,
    distanceSavedKm,
    distanceSavedPct,
    trips,
    printableDriverSheetTextPt: sheetLines.join('\n'),
  };
}
