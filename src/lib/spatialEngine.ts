import * as polygonClippingNs from 'polygon-clipping';
import type {
  AnexoIDespacho675ZoneEvaluation,
  BiomassMachineryWorkBulletin3D,
  CanopyFireBridge,
  ForestryMachineryClass,
  LandClass,
  LatLon,
  LatLonMultiPolygon,
  ParcelRecord,
  ParcelVectorContext,
  PtTm06Coord,
  SpatialZoneBreakdown,
} from '../types/domain.ts';
import {
  computeBooleanParcelDecomposition,
  computeMultiPolygonArea3763,
  latLonRingToMultiPolygon3763,
  ptTm06ToWgs84,
} from './booleanSpatialEngine.ts';

const pc: typeof polygonClippingNs =
  (polygonClippingNs as unknown as { default?: typeof polygonClippingNs }).default ??
  polygonClippingNs;

export { ptTm06ToWgs84 };

/**
 * ETRS89 / PT-TM06 (EPSG:3763) Official Portuguese Projection Constants (DGT)
 * Central Meridian: -8° 07' 59.19" W (-8.1331083333°)
 * Latitude of Origin: 39° 40' 05.73" N (39.6682583333°)
 * Scale factor k0 = 1.0, False Easting = 0.0, False Northing = 0.0
 */
const PT_TM06_LON0 = -8.133108333333334;
const PT_TM06_LAT0 = 39.668258333333334;
const GRS80_A = 6378137.0;
const GRS80_F = 1 / 298.257222101;
const GRS80_E2 = 2 * GRS80_F - GRS80_F * GRS80_F;

function meridionalArc(latRad: number): number {
  const e2 = GRS80_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const A0 = 1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256;
  const A2 = (3 / 8) * (e2 + e4 / 4 + (15 * e6) / 128);
  const A4 = (15 / 256) * (e4 + (3 * e6) / 4);
  const A6 = (35 * e6) / 3072;
  return (
    GRS80_A *
    (A0 * latRad -
      A2 * Math.sin(2 * latRad) +
      A4 * Math.sin(4 * latRad) -
      A6 * Math.sin(6 * latRad))
  );
}

const M0 = meridionalArc((PT_TM06_LAT0 * Math.PI) / 180);

/**
 * Projects WGS84 (EPSG:4326) to official Portuguese ETRS89 / PT-TM06 (EPSG:3763) in meters.
 */
export function wgs84ToPtTm06(coord: LatLon): PtTm06Coord {
  const phi = (coord.lat * Math.PI) / 180;
  const lam = (coord.lon * Math.PI) / 180;
  const lam0 = (PT_TM06_LON0 * Math.PI) / 180;
  const dLam = lam - lam0;

  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const tanPhi = Math.tan(phi);
  const ep2 = GRS80_E2 / (1 - GRS80_E2);
  const N = GRS80_A / Math.sqrt(1 - GRS80_E2 * sinPhi * sinPhi);
  const T = tanPhi * tanPhi;
  const C = ep2 * cosPhi * cosPhi;
  const A = cosPhi * dLam;
  const M = meridionalArc(phi);

  const x =
    N *
    (A +
      ((1 - T + C) * Math.pow(A, 3)) / 6 +
      ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5)) / 120);

  const y =
    M -
    M0 +
    N *
      tanPhi *
      ((A * A) / 2 +
        ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
        ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6)) / 720);

  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
  };
}

/**
 * Inverse projection from PT-TM06 (EPSG:3763) metric offsets near a reference WGS84 origin.
 */
export function offsetMetersFromWgs84(origin: LatLon, dxMeters: number, dyMeters: number): LatLon {
  const latRad = (origin.lat * Math.PI) / 180;
  const metersPerDegLat = 111132.92 - 559.82 * Math.cos(2 * latRad) + 1.175 * Math.cos(4 * latRad);
  const metersPerDegLon = 111412.84 * Math.cos(latRad) - 93.5 * Math.cos(3 * latRad);
  return {
    lat: Number((origin.lat + dyMeters / metersPerDegLat).toFixed(6)),
    lon: Number((origin.lon + dxMeters / metersPerDegLon).toFixed(6)),
  };
}

/**
 * Computes exact metric area (m²) and perimeter (m) in EPSG:3763 via Shoelace theorem.
 */
export function computePolygonMetrics3763(vertices: LatLon[]): {
  areaM2: number;
  perimeterM: number;
  centroidWgs84: LatLon;
  centroidPtTm06: PtTm06Coord;
} {
  if (vertices.length < 3) {
    const fallback = vertices[0] ?? { lat: 38.7984, lon: -9.4621 };
    return {
      areaM2: 0,
      perimeterM: 0,
      centroidWgs84: fallback,
      centroidPtTm06: wgs84ToPtTm06(fallback),
    };
  }

  const pts = vertices.map(wgs84ToPtTm06);
  let doubleArea = 0;
  let perimeter = 0;
  let sumLat = 0;
  let sumLon = 0;

  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    doubleArea += curr.x * next.y - next.x * curr.y;
    perimeter += Math.hypot(next.x - curr.x, next.y - curr.y);
    sumLat += vertices[i].lat;
    sumLon += vertices[i].lon;
  }

  const centroidWgs84: LatLon = {
    lat: Number((sumLat / vertices.length).toFixed(6)),
    lon: Number((sumLon / vertices.length).toFixed(6)),
  };

  return {
    areaM2: Number((Math.abs(doubleArea) / 2).toFixed(2)),
    perimeterM: Number(perimeter.toFixed(2)),
    centroidWgs84,
    centroidPtTm06: wgs84ToPtTm06(centroidWgs84),
  };
}

export function haversineDistanceKm(a: LatLon, b: LatLon): number {
  const R = 6371.0;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  return Number((R * c).toFixed(2));
}

/**
 * Ray-casting point-in-polygon check in official Portuguese ETRS89 / PT-TM06 (EPSG:3763) coordinates.
 */
export function pointInPolygonLatLon(point: LatLon, ring: LatLon[]): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  const ptTm = wgs84ToPtTm06(point);
  const ringTm = ring.map(wgs84ToPtTm06);
  let inside = false;
  for (let i = 0, j = ringTm.length - 1; i < ringTm.length; j = i++) {
    const xi = ringTm[i].x;
    const yi = ringTm[i].y;
    const xj = ringTm[j].x;
    const yj = ringTm[j].y;
    const intersect =
      yi > ptTm.y !== yj > ptTm.y &&
      ptTm.x < ((xj - xi) * (ptTm.y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function azimuthCardinalLabel(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const dirs = [
    'Norte',
    'Nordeste',
    'Este',
    'Sudeste',
    'Sul',
    'Sudoeste',
    'Oeste',
    'Noroeste',
  ];
  return dirs[Math.round(normalized / 45) % 8];
}

/**
 * Exact Boolean Spatial Fuel-Break Engine (DL n.º 82/2021 + Despacho n.º 675/2026)
 * Performs true Minkowski capsule buffering and Martinez-Rueda boolean polygon algebra
 * in official Portuguese ETRS89 / PT-TM06 (EPSG:3763) metric coordinates.
 */
export function evaluateStructureImmediateInterfaceRadiusM(
  structureType?: import('../types/domain.ts').StructureRuleType
): 2 | 10 {
  return structureType === 'TIMBER_DEPOT_10M_BARE' ? 10 : 2;
}

export function computeParcelFgc(params: {
  vertices: LatLon[];
  buildingCenter?: LatLon;
  landClass: LandClass;
  hasEredesLine: boolean;
  eredesType?: ParcelRecord['eredesType'];
  isClusterInterface?: boolean;
  neighborDistanceOverrideM?: number;
  vectorContext?: ParcelVectorContext;
}): SpatialZoneBreakdown {
  return computeBooleanParcelDecomposition(params);
}

/**
 * Estimates dry biomass fuel load (tons), brushcutter vs. forestry mulcher hours,
 * and fair intervention cost range from metric area, MDT slope, NDVI, and LiDAR/CV classes (FS-064).
 */
export function estimateBiomassAndMachinery(
  parcel: Pick<
    ParcelRecord,
    'spatial' | 'avgSlopePct' | 'landClass' | 'ndviHistory' | 'cvAnalysis'
  >
): import('../types/domain.ts').BiomassAndMachineryEstimate {
  const cleanHa = Math.max(0.01, parcel.spatial.mandatoryCleanAreaM2 / 10_000);
  const latestNdvi = parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? 0.58;
  const meanChm = parcel.cvAnalysis?.meanCanopyHeightM ?? (parcel.landClass === 'FOREST_SCRUB' ? 1.4 : 0.45);

  // Portuguese ICNF structural fuel models (Mato alto ~14-24 t/ha, Mato baixo ~6-11 t/ha, Herbáceo ~2.5-4.5 t/ha)
  const baseTonsPerHa =
    parcel.landClass === 'FOREST_SCRUB'
      ? 8.5 + Math.max(0, latestNdvi - 0.3) * 18 + Math.min(6, meanChm * 1.4)
      : parcel.landClass === 'AGRICULTURE'
        ? 3.2 + Math.max(0, latestNdvi - 0.25) * 6.5
        : 4.5 + Math.max(0, latestNdvi - 0.25) * 8;

  const estimatedDryBiomassTons = Number(Math.max(0.08, cleanHa * baseTonsPerHa).toFixed(2));
  const slopePct = Math.max(0, parcel.avgSlopePct || 0);
  const slopeFactor = Number((1 + Math.min(0.85, slopePct / 45)).toFixed(2));

  // Manual brushcutter productivity: ~320 m²/h on flat scrub, penalized by slope & fuel density
  const manualRateM2PerHour = Math.max(140, 340 / slopeFactor);
  const brushcutterHours = Number(
    Math.max(1.0, parcel.spatial.mandatoryCleanAreaM2 / manualRateM2PerHour).toFixed(1)
  );

  // Tracked/tractor forestry mulcher productivity: ~1,850 m²/h when slope <= 30%, slower/winch above 30%
  const mulcherRateM2PerHour = slopePct > 35 ? 650 : Math.max(950, 1950 / slopeFactor);
  const forestryMulcherHours = Number(
    Math.max(0.5, parcel.spatial.mandatoryCleanAreaM2 / mulcherRateM2PerHour).toFixed(1)
  );

  const recommendedMachineryPt =
    slopePct > 30
      ? 'Equipa apeada com motorroçadoras florestais ou triturador de rastos telecomandado (declive > 30%)'
      : parcel.spatial.mandatoryCleanAreaM2 >= 2500
        ? 'Trator florestal com capinadeira/triturador de martelos + acabamento manual na Zona 1–2 (0–10 m)'
        : 'Equipa apeada de 2 operadores com motorroçadora e podadora de altura';

  const baseEurPerM2 = parcel.landClass === 'FOREST_SCRUB' ? 0.34 : 0.22;
  const estimatedFairCostMinEur = Math.max(
    120,
    Math.round(parcel.spatial.mandatoryCleanAreaM2 * baseEurPerM2 * slopeFactor)
  );
  const estimatedFairCostMaxEur = Math.round(estimatedFairCostMinEur * 1.35);

  return {
    estimatedDryBiomassTons,
    brushcutterHours,
    forestryMulcherHours,
    recommendedMachineryPt,
    slopeFactor,
    estimatedFairCostMinEur,
    estimatedFairCostMaxEur,
  };
}

export interface SpatialRTreeBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface RTreeNode<T> {
  bbox: SpatialRTreeBBox;
  leaf: boolean;
  items?: Array<{ bbox: SpatialRTreeBBox; value: T }>;
  children?: Array<RTreeNode<T>>;
}

function unionBBox(boxes: SpatialRTreeBBox[]): SpatialRTreeBBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

function intersectsBBox(a: SpatialRTreeBBox, b: SpatialRTreeBBox): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
}

/**
 * Sort-Tile-Recursive (STRtree) 2D Spatial R-Tree in ETRS89 / PT-TM06 (`EPSG:3763`) meters (`FS2-045`).
 * Accelerates crown-to-crown continuity (`< 4 m` / `< 10 m`) and crown-to-roof intersection queries in `O(N log N)`.
 */
export class CrownSpatialRTree<T> {
  private entries: Array<{ bbox: SpatialRTreeBBox; value: T }> = [];
  private root: RTreeNode<T> | null = null;
  private dirty = false;
  private readonly nodeCapacity: number;

  constructor(nodeCapacity = 8) {
    this.nodeCapacity = Math.max(4, nodeCapacity);
  }

  insert(bbox: SpatialRTreeBBox, value: T): void {
    this.entries.push({ bbox, value });
    this.dirty = true;
  }

  size(): number {
    return this.entries.length;
  }

  private buildIfDirty(): void {
    if (!this.dirty) return;
    this.dirty = false;
    if (this.entries.length === 0) {
      this.root = null;
      return;
    }

    const cap = this.nodeCapacity;
    const sortedX = [...this.entries].sort(
      (a, b) => (a.bbox.minX + a.bbox.maxX) * 0.5 - (b.bbox.minX + b.bbox.maxX) * 0.5
    );
    const leafCount = Math.ceil(sortedX.length / cap);
    const sliceCapacity = Math.max(cap, Math.ceil(Math.sqrt(leafCount)) * cap);

    const leaves: Array<RTreeNode<T>> = [];
    for (let i = 0; i < sortedX.length; i += sliceCapacity) {
      const slice = sortedX
        .slice(i, i + sliceCapacity)
        .sort((a, b) => (a.bbox.minY + a.bbox.maxY) * 0.5 - (b.bbox.minY + b.bbox.maxY) * 0.5);
      for (let j = 0; j < slice.length; j += cap) {
        const group = slice.slice(j, j + cap);
        leaves.push({
          bbox: unionBBox(group.map((g) => g.bbox)),
          leaf: true,
          items: group,
        });
      }
    }

    let levelNodes = leaves;
    while (levelNodes.length > 1) {
      const nextLevel: Array<RTreeNode<T>> = [];
      for (let i = 0; i < levelNodes.length; i += cap) {
        const children = levelNodes.slice(i, i + cap);
        nextLevel.push({
          bbox: unionBBox(children.map((c) => c.bbox)),
          leaf: false,
          children,
        });
      }
      levelNodes = nextLevel;
    }
    this.root = levelNodes[0] ?? null;
  }

  searchBBox(query: SpatialRTreeBBox): T[] {
    this.buildIfDirty();
    if (!this.root) return [];
    const results: T[] = [];
    const stack: Array<RTreeNode<T>> = [this.root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (!intersectsBBox(node.bbox, query)) continue;
      if (node.leaf && node.items) {
        for (const item of node.items) {
          if (intersectsBBox(item.bbox, query)) {
            results.push(item.value);
          }
        }
      } else if (node.children) {
        for (const child of node.children) {
          if (intersectsBBox(child.bbox, query)) {
            stack.push(child);
          }
        }
      }
    }
    return results;
  }
}

function build24GonFromCenterRadiusWgs84(centerPtTm06: PtTm06Coord, radiusM: number): LatLon[] {
  const pts: LatLon[] = [];
  for (let s = 0; s < 24; s++) {
    const ang = (2 * Math.PI * s) / 24;
    pts.push(
      ptTm06ToWgs84([
        centerPtTm06.x + Math.cos(ang) * radiusM,
        centerPtTm06.y + Math.sin(ang) * radiusM,
      ])
    );
  }
  return pts;
}

/**
 * Spatial R-Tree (`STRtree`) index over tree crowns and building footprints in `EPSG:3763` (`FS-046` & `FS2-045`):
 *  - Computes exact boolean polygon intersection (`roofOverhangM2`) between tree crowns and building/porch roofs
 *  - Detects critical horizontal fire-propagation bridges (`< 4.0 m` general, `< 10.0 m` pine/eucalypt)
 */
export function computeCanopyOverhangAndPropagationGraph(
  crowns: import('../types/domain.ts').DetectedTreeCrown[],
  buildingFootprintsWgs84: LatLon[][],
  landClass: LandClass = 'FOREST_SCRUB'
): {
  updatedCrowns: import('../types/domain.ts').DetectedTreeCrown[];
  roofOverhangCount: number;
  totalRoofOverhangM2: number;
  ladderFuelContinuityCount: number;
  propagationBridges: CanopyFireBridge[];
} {
  if (crowns.length === 0) {
    return {
      updatedCrowns: [],
      roofOverhangCount: 0,
      totalRoofOverhangM2: 0,
      ladderFuelContinuityCount: 0,
      propagationBridges: [],
    };
  }

  interface IndexedRoof {
    idx: number;
    bbox: SpatialRTreeBBox;
    mp3763: ReturnType<typeof latLonRingToMultiPolygon3763>;
    centerWgs84: LatLon;
  }

  const roofRTree = new CrownSpatialRTree<IndexedRoof>(6);
  buildingFootprintsWgs84
    .filter((fp) => fp.length >= 3)
    .forEach((fp, idx) => {
      const pts = fp.map(wgs84ToPtTm06);
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const bbox: SpatialRTreeBBox = {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
      };
      const centerWgs84: LatLon = {
        lat: Number((fp.reduce((s, p) => s + p.lat, 0) / fp.length).toFixed(6)),
        lon: Number((fp.reduce((s, p) => s + p.lon, 0) / fp.length).toFixed(6)),
      };
      roofRTree.insert(bbox, {
        idx,
        bbox,
        mp3763: latLonRingToMultiPolygon3763(fp),
        centerWgs84,
      });
    });

  const crownRTree = new CrownSpatialRTree<number>(8);
  crowns.forEach((c, idx) => {
    const r = Math.max(0.5, c.diameterM / 2);
    crownRTree.insert(
      {
        minX: c.centerPtTm06.x - r,
        minY: c.centerPtTm06.y - r,
        maxX: c.centerPtTm06.x + r,
        maxY: c.centerPtTm06.y + r,
      },
      idx
    );
  });

  const parent = crowns.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const propagationBridges: CanopyFireBridge[] = [];

  for (let i = 0; i < crowns.length; i++) {
    const ci = crowns[i];
    const ri = Math.max(0.5, ci.diameterM / 2);
    const maxSearchGapM =
      ci.speciesGroup === 'RESINOUS_EUCALYPT' && landClass === 'FOREST_SCRUB' ? 10.0 : 4.0;
    const candidates = crownRTree.searchBBox({
      minX: ci.centerPtTm06.x - ri - maxSearchGapM,
      minY: ci.centerPtTm06.y - ri - maxSearchGapM,
      maxX: ci.centerPtTm06.x + ri + maxSearchGapM,
      maxY: ci.centerPtTm06.y + ri + maxSearchGapM,
    });

    for (const j of candidates) {
      if (j <= i) continue;
      const cj = crowns[j];
      const rj = Math.max(0.5, cj.diameterM / 2);
      const bothResinousInForest =
        landClass === 'FOREST_SCRUB' &&
        (ci.speciesGroup === 'RESINOUS_EUCALYPT' || cj.speciesGroup === 'RESINOUS_EUCALYPT');
      const thresholdM = bothResinousInForest ? 10.0 : 4.0;

      const rawEdgeDist =
        Math.hypot(
          ci.centerPtTm06.x - cj.centerPtTm06.x,
          ci.centerPtTm06.y - cj.centerPtTm06.y
        ) -
        ri -
        rj;
      const gapMeters = Number(Math.max(0, rawEdgeDist).toFixed(2));

      if (rawEdgeDist < thresholdM) {
        union(i, j);
        if (propagationBridges.length < 48) {
          propagationBridges.push({
            id: `bridge-crown-${ci.id}-${cj.id}`,
            fromCrownId: ci.id,
            toTargetId: cj.id,
            kind: 'CROWN_CONTINUITY',
            fromWgs84: ci.centerWgs84,
            toWgs84: cj.centerWgs84,
            gapMeters,
            thresholdMeters: thresholdM,
            severity: gapMeters < 2.0 ? 'CRITICAL' : 'HIGH',
            rulePt: bothResinousInForest
              ? `Ponte de copas pinheiro/eucalipto a ${gapMeters.toFixed(1)} m (< 10,0 m exigidos pelo Despacho n.º 675/2026).`
              : `Continuidade horizontal de copas a ${gapMeters.toFixed(1)} m (< 4,0 m exigidos pelo Despacho n.º 675/2026).`,
          });
        }
      }
    }
  }

  const clusterSizes = new Map<number, number>();
  for (let i = 0; i < crowns.length; i++) {
    const root = find(i);
    clusterSizes.set(root, (clusterSizes.get(root) ?? 0) + 1);
  }

  let roofOverhangCount = 0;
  let totalRoofOverhangM2 = 0;
  let ladderFuelContinuityCount = 0;

  const updatedCrowns = crowns.map((c, i) => {
    const r = Math.max(0.5, c.diameterM / 2);
    const crownRing =
      c.polygonWgs84 && c.polygonWgs84.length >= 3
        ? c.polygonWgs84
        : build24GonFromCenterRadiusWgs84(c.centerPtTm06, r);
    const candidateRoofs = roofRTree.searchBBox({
      minX: c.centerPtTm06.x - r,
      minY: c.centerPtTm06.y - r,
      maxX: c.centerPtTm06.x + r,
      maxY: c.centerPtTm06.y + r,
    });

    let exactOverhangM2 = 0;
    let overhangingRoofTarget: IndexedRoof | null = null;
    if (candidateRoofs.length > 0 && crownRing.length >= 3) {
      const crownMp = latLonRingToMultiPolygon3763(crownRing);
      for (const rb of candidateRoofs) {
        if (crownMp.length === 0 || rb.mp3763.length === 0) continue;
        try {
          const clipped = pc.intersection(crownMp, rb.mp3763);
          const interArea = computeMultiPolygonArea3763(clipped);
          if (interArea > 0.05) {
            exactOverhangM2 += interArea;
            if (!overhangingRoofTarget) overhangingRoofTarget = rb;
          }
        } catch {
          if (c.distanceToBuildingWallM <= 0.25) {
            exactOverhangM2 = Math.max(exactOverhangM2, Math.min(c.areaM2, r * 1.6));
            if (!overhangingRoofTarget) overhangingRoofTarget = rb;
          }
        }
      }
    }

    const overhangsRoofM2 = Number(exactOverhangM2.toFixed(2));
    if (overhangsRoofM2 > 0) {
      roofOverhangCount++;
      totalRoofOverhangM2 += overhangsRoofM2;
      if (overhangingRoofTarget && propagationBridges.length < 64) {
        propagationBridges.unshift({
          id: `bridge-roof-${c.id}-${overhangingRoofTarget.idx + 1}`,
          fromCrownId: c.id,
          toTargetId: `roof-${overhangingRoofTarget.idx + 1}`,
          kind: 'ROOF_OVERHANG',
          fromWgs84: c.centerWgs84,
          toWgs84: overhangingRoofTarget.centerWgs84,
          gapMeters: 0,
          thresholdMeters: 5.0,
          overhangAreaM2: overhangsRoofM2,
          severity: 'CRITICAL',
          rulePt: `Projeção direta de copa sobre telhado/alpendre (${overhangsRoofM2.toFixed(1)} m²) — poda obrigatória a >= 5 m da cobertura.`,
        });
      }
    }
    if (
      c.stratumClass === 'CROWN_LOW_LADDER' ||
      (typeof c.baseCrownHeightM === 'number' &&
        typeof c.heightP90M === 'number' &&
        c.baseCrownHeightM < (c.heightP90M <= 8 ? c.heightP90M * 0.5 : 4.0))
    ) {
      ladderFuelContinuityCount++;
    }

    const root = find(i);
    const clusterCount = clusterSizes.get(root) ?? 1;
    return {
      ...c,
      overhangsRoofM2,
      roofOverhangM2: overhangsRoofM2,
      connectedCanopyClusterId: clusterCount >= 2 ? `canopy-cluster-${root + 1}` : undefined,
    };
  });

  return {
    updatedCrowns,
    roofOverhangCount,
    totalRoofOverhangM2: Number(totalRoofOverhangM2.toFixed(2)),
    ladderFuelContinuityCount,
    propagationBridges,
  };
}

/**
 * FS3-045 — Building + Canopy Occlusion Recovery in EPSG:3763:
 * When tree crowns overhang and partially occlude a roof in vertical orthophotos, pure aerial
 * segmentation clips the visible roof polygon right at the crown edge, yielding `roof_overhang_m2 = 0`.
 * This function reconstructs the true orthogonal roof footprint by computing the Minimum-Area Rotated
 * Rectangle (`minimum_rotated_rectangle`) of the visible roof vertices AND uniting (`ST_Union` / `pc.union`)
 * with any overlapping/adjacent DGT/OSM cadastral building footprint (`<= 2.5 m`) whenever tree canopy
 * borders or overlaps the roof edge, BEFORE computing `crown_geom ∩ building_geom`.
 */
export function recoverOccludedBuildingFootprint3763(params: {
  visibleRoofRingWgs84: LatLon[];
  cadastralBuildingFootprintsWgs84?: LatLon[][];
  crownPolygonsWgs84?: LatLon[][];
}): {
  reconstructedFootprintWgs84: LatLon[];
  rawAerialAreaM2: number;
  reconstructedAreaM2: number;
  occludedReconstructed: boolean;
} {
  const { visibleRoofRingWgs84, cadastralBuildingFootprintsWgs84 = [], crownPolygonsWgs84 = [] } =
    params;
  if (visibleRoofRingWgs84.length < 3) {
    return {
      reconstructedFootprintWgs84: visibleRoofRingWgs84,
      rawAerialAreaM2: 0,
      reconstructedAreaM2: 0,
      occludedReconstructed: false,
    };
  }

  const visibleMp = latLonRingToMultiPolygon3763(visibleRoofRingWgs84);
  const rawAerialAreaM2 = Number(computeMultiPolygonArea3763(visibleMp).toFixed(2));
  const pts3763 = visibleRoofRingWgs84.map(wgs84ToPtTm06);
  const cx = pts3763.reduce((s, p) => s + p.x, 0) / pts3763.length;
  const cy = pts3763.reduce((s, p) => s + p.y, 0) / pts3763.length;

  // Check whether any tree crown touches or lies within 1.5 m of the visible roof bbox
  const minRx = Math.min(...pts3763.map((p) => p.x));
  const maxRx = Math.max(...pts3763.map((p) => p.x));
  const minRy = Math.min(...pts3763.map((p) => p.y));
  const maxRy = Math.max(...pts3763.map((p) => p.y));

  let borderedByCrown = crownPolygonsWgs84.length === 0;
  for (const crownRing of crownPolygonsWgs84) {
    if (crownRing.length < 3) continue;
    const cPts = crownRing.map(wgs84ToPtTm06);
    const cMinX = Math.min(...cPts.map((p) => p.x));
    const cMaxX = Math.max(...cPts.map((p) => p.x));
    const cMinY = Math.min(...cPts.map((p) => p.y));
    const cMaxY = Math.max(...cPts.map((p) => p.y));
    if (
      cMaxX >= minRx - 1.5 &&
      cMinX <= maxRx + 1.5 &&
      cMaxY >= minRy - 1.5 &&
      cMinY <= maxRy + 1.5
    ) {
      borderedByCrown = true;
      break;
    }
  }

  // Minimum-Area Rotated Rectangle (analytic angle sweep every 5 degrees in [0, 90))
  let bestAngle = 0;
  let bestArea = Infinity;
  let bestBounds = { minU: 0, maxU: 0, minV: 0, maxV: 0 };
  for (let deg = 0; deg < 90; deg += 5) {
    const rad = (deg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of pts3763) {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const u = dx * cosA + dy * sinA;
      const v = -dx * sinA + dy * cosA;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = Math.max(0.1, maxU - minU) * Math.max(0.1, maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      bestAngle = rad;
      bestBounds = { minU, maxU, minV, maxV };
    }
  }

  const cosB = Math.cos(bestAngle);
  const sinB = Math.sin(bestAngle);
  const mrrCorners3763: Array<[number, number]> = [
    [bestBounds.minU, bestBounds.minV],
    [bestBounds.maxU, bestBounds.minV],
    [bestBounds.maxU, bestBounds.maxV],
    [bestBounds.minU, bestBounds.maxV],
  ].map(([u, v]) => [cx + u * cosB - v * sinB, cy + u * sinB + v * cosB]);

  const mrrWgs84 = mrrCorners3763.map((pt) => ptTm06ToWgs84(pt));
  let fusedMp = visibleMp;
  let occludedReconstructed = false;

  if (borderedByCrown && bestArea > rawAerialAreaM2 * 1.06 && bestArea <= rawAerialAreaM2 * 2.4) {
    try {
      fusedMp = pc.union(fusedMp, latLonRingToMultiPolygon3763(mrrWgs84));
      occludedReconstructed = true;
    } catch {
      // Keep visibleMp if degenerate
    }
  }

  // Union with overlapping or immediately adjacent DGT/OSM cadastral footprint (<= 2.5 m)
  for (const cadRing of cadastralBuildingFootprintsWgs84) {
    if (cadRing.length < 3) continue;
    const cadPts = cadRing.map(wgs84ToPtTm06);
    const cadCx = cadPts.reduce((s, p) => s + p.x, 0) / cadPts.length;
    const cadCy = cadPts.reduce((s, p) => s + p.y, 0) / cadPts.length;
    const cadMp = latLonRingToMultiPolygon3763(cadRing);
    if (cadMp.length === 0) continue;

    let overlapsOrTouches = Math.hypot(cadCx - cx, cadCy - cy) <= 4.5;
    if (!overlapsOrTouches) {
      try {
        const inter = pc.intersection(fusedMp, cadMp);
        overlapsOrTouches = computeMultiPolygonArea3763(inter) > 0.25;
      } catch {
        overlapsOrTouches = false;
      }
    }

    if (overlapsOrTouches && borderedByCrown) {
      try {
        const united = pc.union(fusedMp, cadMp);
        const unitedArea = computeMultiPolygonArea3763(united);
        if (unitedArea > rawAerialAreaM2 + 0.5) {
          fusedMp = united;
          occludedReconstructed = true;
        }
      } catch {
        // Ignore degenerate union
      }
    }
  }

  const reconstructedAreaM2 = Number(computeMultiPolygonArea3763(fusedMp).toFixed(2));
  if (!occludedReconstructed || fusedMp.length === 0 || fusedMp[0].length === 0) {
    return {
      reconstructedFootprintWgs84: visibleRoofRingWgs84,
      rawAerialAreaM2,
      reconstructedAreaM2: rawAerialAreaM2,
      occludedReconstructed: false,
    };
  }

  // Extract largest exterior ring from fused MultiPolygon
  let bestExterior = fusedMp[0][0];
  let bestPolyArea = -1;
  for (const poly of fusedMp) {
    const polyArea = computeMultiPolygonArea3763([poly]);
    if (polyArea > bestPolyArea && poly[0] && poly[0].length >= 4) {
      bestPolyArea = polyArea;
      bestExterior = poly[0];
    }
  }
  const openExterior = bestExterior.slice(0, -1);
  const reconstructedFootprintWgs84 = openExterior.map((pair) =>
    ptTm06ToWgs84([pair[0], pair[1]])
  );

  return {
    reconstructedFootprintWgs84:
      reconstructedFootprintWgs84.length >= 3 ? reconstructedFootprintWgs84 : mrrWgs84,
    rawAerialAreaM2,
    reconstructedAreaM2: Math.max(rawAerialAreaM2, reconstructedAreaM2),
    occludedReconstructed: true,
  };
}

/**
 * FS3-046 — Continuous Anexo I Despacho n.º 675/2026 Shrub Cover (%) vs. Max Height (m) Matrix:
 * Evaluates sub-canopy shrub fuel compliance combining NIR vegetation density (`NDVI > 0.35`)
 * and LiDAR 50 cm CHM vertical height (`0.20 m <= CHM <= 2.00 m`) inside Zone 2 and Zone 3:
 *  - Cobertura <= 10%: altura máxima permitida <= 1,50 m (estrato ultra-esparso)
 *  - Cobertura 10%–20%: altura máxima permitida <= 1,25 m (estrato descontínuo)
 *  - Cobertura 20%–30%: altura máxima permitida <= 0,80 m (transição mosaico)
 *  - Cobertura 30%–50%: altura máxima permitida <= 0,50 m (estrato sub-arbustivo moderado)
 *  - Cobertura > 50%: altura máxima permitida <= 0,20 m (tapete contínuo — roça rasteira obrigatória)
 */
export function evaluateAnexoIShrubMatrix675_2026(params: {
  zone: 'ZONE_2' | 'ZONE_3';
  shrubCoverPct: number;
  meanShrubHeightM: number;
  ndviAbove035Pct?: number;
  lidarShrubPixelsCount?: number;
}): AnexoIDespacho675ZoneEvaluation {
  const cover = Number(Math.max(0, Math.min(100, params.shrubCoverPct)).toFixed(1));
  const heightM = Number(Math.max(0, params.meanShrubHeightM).toFixed(2));
  const ndviPct = Number(
    Math.max(0, Math.min(100, params.ndviAbove035Pct ?? cover)).toFixed(1)
  );
  const pxCount = Math.max(0, Math.round(params.lidarShrubPixelsCount ?? 0));

  let maxAllowedHeightM: AnexoIDespacho675ZoneEvaluation['maxAllowedHeightM'];
  let matrixTierPt: string;

  if (cover <= 10) {
    maxAllowedHeightM = 1.5;
    matrixTierPt = 'Cobertura <= 10% (Ultra-Esparsa · máx. 1,50 m)';
  } else if (cover <= 20) {
    maxAllowedHeightM = 1.25;
    matrixTierPt = 'Cobertura 10–20% (Descontínua · máx. 1,25 m)';
  } else if (cover <= 30) {
    maxAllowedHeightM = 0.8;
    matrixTierPt = 'Cobertura 20–30% (Mosaico · máx. 0,80 m)';
  } else if (cover <= 50) {
    maxAllowedHeightM = 0.5;
    matrixTierPt = 'Cobertura 30–50% (Moderada · máx. 0,50 m)';
  } else {
    maxAllowedHeightM = 0.2;
    matrixTierPt = 'Cobertura > 50% (Contínua · máx. 0,20 m)';
  }

  const compliant = cover === 0 || heightM <= maxAllowedHeightM;
  const zoneNamePt = params.zone === 'ZONE_2' ? 'Zona 2 (2–10 m)' : 'Zona 3 (10–50/100 m)';
  const ruleSummaryPt = compliant
    ? `${zoneNamePt} conforme Anexo I Despacho n.º 675/2026: cobertura arbustiva ${cover.toFixed(1)}% com altura média CHM ${heightM.toFixed(2)} m (limite ${maxAllowedHeightM.toFixed(2)} m).`
    : `Infração Anexo I (${zoneNamePt}): cobertura arbustiva ${cover.toFixed(1)}% com altura média CHM ${heightM.toFixed(2)} m excede o máximo legal de ${maxAllowedHeightM.toFixed(2)} m.`;

  return {
    zone: params.zone,
    shrubCoverPct: cover,
    meanShrubHeightM: heightM,
    maxAllowedHeightM,
    ndviAbove035Pct: ndviPct,
    lidarShrubPixelsCount: pxCount,
    compliant,
    matrixTierPt,
    ruleSummaryPt,
  };
}

/**
 * Generates municipal SIG-ready GeoJSON FeatureCollection for GTF engineers (/gtf/[code]).
 */
export function buildMunicipalGtfGeoJson(params: {
  reqCode: string;
  municipality: string;
  dicofre: string;
  minDistanceFacadeM: number;
  neighborNdvi: number;
  neighborPolygon: LatLon[];
  buildingPolygon: LatLon[];
}): string {
  const toRing = (pts: LatLon[]) => {
    const ring = pts.map((p) => [p.lon, p.lat]);
    if (ring.length > 0) ring.push([pts[0].lon, pts[0].lat]);
    return [ring];
  };

  const fc = {
    type: 'FeatureCollection',
    name: `FaixaSegura_GTF_${params.reqCode}`,
    crs: {
      type: 'name',
      properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' },
    },
    features: [
      {
        type: 'Feature',
        properties: {
          dossier_ref: params.reqCode,
          layer: 'PREDIO_CONFINANTE_EM_INFRACAO',
          municipio: params.municipality,
          dicofre: params.dicofre,
          distancia_minima_fachada_m: params.minDistanceFacadeM,
          sentinel2_ndvi: params.neighborNdvi,
          base_legal: 'Art. 49, 57 e 58 DL 82/2021 + Despacho 675/2026',
        },
        geometry: {
          type: 'Polygon',
          coordinates: toRing(params.neighborPolygon),
        },
      },
      {
        type: 'Feature',
        properties: {
          dossier_ref: params.reqCode,
          layer: 'EDIFICACAO_HABITACIONAL_EM_RISCO',
          municipio: params.municipality,
        },
        geometry: {
          type: 'Polygon',
          coordinates: toRing(params.buildingPolygon),
        },
      },
    ],
  };

  return JSON.stringify(fc, null, 2);
}

/**
 * Generates OGC KML 2.2 XML for 1-click import into Google Earth / ArcGIS / QGIS Municipal.
 */
export function buildMunicipalGtfKml(params: {
  reqCode: string;
  municipality: string;
  minDistanceFacadeM: number;
  neighborPolygon: LatLon[];
}): string {
  const coords = [...params.neighborPolygon, params.neighborPolygon[0]]
    .filter(Boolean)
    .map((p) => `${p.lon},${p.lat},0`)
    .join(' ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>FaixaSegura Dossie GTF ${params.reqCode}</name>
    <Placemark>
      <name>Terreno Confinante em Infracao (${params.municipality})</name>
      <description>Distancia minima a fachada habitacional: ${params.minDistanceFacadeM.toFixed(2)} m (DL 82/2021 + Despacho 675/2026)</description>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${coords}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;
}

function slugifyAscii(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function deduplicateClosingVertex(vertices: LatLon[]): LatLon[] {
  if (vertices.length < 2) return vertices;
  const first = vertices[0];
  const last = vertices[vertices.length - 1];
  if (Math.abs(first.lat - last.lat) < 1e-8 && Math.abs(first.lon - last.lon) < 1e-8) {
    return vertices.slice(0, -1);
  }
  return vertices;
}

function toCounterClockwiseClosedRing(vertices: LatLon[]): Array<[number, number]> {
  const unique = deduplicateClosingVertex(vertices);
  if (unique.length === 0) return [];

  const coords: Array<[number, number]> = unique.map((v) => [
    Number(v.lon.toFixed(6)),
    Number(v.lat.toFixed(6)),
  ]);

  let signedDoubleArea = 0;
  for (let i = 0; i < coords.length; i++) {
    const [x1, y1] = coords[i];
    const [x2, y2] = coords[(i + 1) % coords.length];
    signedDoubleArea += x1 * y2 - x2 * y1;
  }

  // RFC 7946 §3.1.6: exterior rings follow the right-hand rule (counterclockwise -> signedDoubleArea > 0)
  const oriented =
    signedDoubleArea < 0 && coords.length >= 3
      ? [coords[0], ...coords.slice(1).reverse()]
      : coords;

  return [...oriented, [oriented[0][0], oriented[0][1]]];
}

export function buildParcelGeoJsonFilename(
  parcel: Pick<ParcelRecord, 'id' | 'bupiRggId' | 'municipality' | 'label'>
): string {
  const refSlug = slugifyAscii(parcel.bupiRggId || parcel.id || 'parcela');
  const munSlug = slugifyAscii(parcel.municipality || 'portugal');
  const base = ['faixasegura', refSlug, munSlug].filter(Boolean).join('-');
  return `${base || 'faixasegura-parcela'}.geojson`;
}

/**
 * Exports the selected parcel's boundary polygon and individual corner vertices
 * as an RFC 7946 GeoJSON FeatureCollection (CRS84 / WGS84 + ETRS89 / PT-TM06 EPSG:3763 attributes)
 * for direct import into QGIS, ArcGIS Pro, Google Earth, BUPi, and PostGIS.
 */
export function buildParcelVerticesGeoJson(
  parcel: ParcelRecord,
  exportedAtIso: string = new Date().toISOString()
): string {
  const rawVertices =
    parcel.vertices.length >= 3 ? parcel.vertices : parcel.spatial.polygons.parcel;
  const uniqueVertices = deduplicateClosingVertex(rawVertices);
  const closedRing = toCounterClockwiseClosedRing(uniqueVertices);

  const lons = uniqueVertices.map((v) => Number(v.lon.toFixed(6)));
  const lats = uniqueVertices.map((v) => Number(v.lat.toFixed(6)));
  const bbox: [number, number, number, number] =
    uniqueVertices.length > 0
      ? [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]
      : [0, 0, 0, 0];

  const boundaryFeature = {
    type: 'Feature' as const,
    id: parcel.id,
    properties: {
      feature_role: 'PARCEL_BOUNDARY',
      parcel_id: parcel.id,
      label: parcel.label,
      bupi_rgg_id: parcel.bupiRggId,
      matrix_article: parcel.matrixArticle,
      municipality: parcel.municipality,
      parish: parcel.parish,
      district: parcel.district,
      dico: parcel.dico,
      dicofre: parcel.dicofre,
      land_class: parcel.landClass,
      vertex_count: uniqueVertices.length,
      total_area_m2: parcel.spatial.totalAreaM2,
      perimeter_m: parcel.spatial.perimeterM,
      mandatory_clean_area_m2: parcel.spatial.mandatoryCleanAreaM2,
      zone1_immediate_0_2m_m2: parcel.spatial.zone1ImmediateM2,
      zone2_near_2_10m_m2: parcel.spatial.zone2NearM2,
      zone3_extended_10_50m_m2: parcel.spatial.zone3ExtendedM2,
      eredes_easement_m2: parcel.spatial.thirdPartyEasementM2,
      exempt_area_m2: parcel.spatial.exemptAreaM2,
      avg_slope_pct: parcel.avgSlopePct,
      has_protected_oaks: parcel.hasProtectedOaks,
      has_eredes_line: parcel.hasEredesLine,
      centroid_wgs84_lat: parcel.spatial.centroidWgs84.lat,
      centroid_wgs84_lon: parcel.spatial.centroidWgs84.lon,
      centroid_pt_tm06_x_m: parcel.spatial.centroidPtTm06.x,
      centroid_pt_tm06_y_m: parcel.spatial.centroidPtTm06.y,
      metric_projection: 'ETRS89 / PT-TM06 (EPSG:3763)',
      legal_basis: 'DL 82/2021 (SGIFR) + Despacho 675/2026',
      exported_at: exportedAtIso,
    },
    geometry: {
      type: 'Polygon' as const,
      coordinates: [closedRing],
    },
  };

  const vertexFeatures = uniqueVertices.map((vertex, idx) => {
    const lon = Number(vertex.lon.toFixed(6));
    const lat = Number(vertex.lat.toFixed(6));
    const ptTm06 = wgs84ToPtTm06(vertex);
    return {
      type: 'Feature' as const,
      id: `${parcel.id}-v${idx + 1}`,
      properties: {
        feature_role: 'PARCEL_VERTEX',
        parcel_id: parcel.id,
        bupi_rgg_id: parcel.bupiRggId,
        vertex_index: idx + 1,
        vertex_label: `V${idx + 1}`,
        lon_wgs84: lon,
        lat_wgs84: lat,
        pt_tm06_x_m: ptTm06.x,
        pt_tm06_y_m: ptTm06.y,
      },
      geometry: {
        type: 'Point' as const,
        coordinates: [lon, lat],
      },
    };
  });

  const featureCollection = {
    type: 'FeatureCollection' as const,
    name: `FaixaSegura_${parcel.bupiRggId || parcel.id}`,
    bbox,
    crs: {
      type: 'name',
      properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' },
    },
    features: [boundaryFeature, ...vertexFeatures],
  };

  return JSON.stringify(featureCollection, null, 2);
}

export interface ParcelLeafletBounds {
  southWest: LatLon;
  northEast: LatLon;
  center: LatLon;
  leafletBounds: [[number, number], [number, number]];
}

/**
 * Computes WGS84 bounding box coordinates for centering and fitting a Leaflet map
 * onto the active parcel's boundary vertices with safe fallback padding.
 */
export function computeParcelLeafletBounds(parcel: ParcelRecord): ParcelLeafletBounds {
  const sourceVertices =
    parcel.vertices.length >= 3
      ? parcel.vertices
      : parcel.spatial.polygons.parcel.length >= 3
        ? parcel.spatial.polygons.parcel
        : [];

  if (sourceVertices.length === 0) {
    const c = parcel.spatial.centroidWgs84;
    const sw = offsetMetersFromWgs84(c, -40, -40);
    const ne = offsetMetersFromWgs84(c, 40, 40);
    return {
      southWest: sw,
      northEast: ne,
      center: c,
      leafletBounds: [
        [sw.lat, sw.lon],
        [ne.lat, ne.lon],
      ],
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const pt of sourceVertices) {
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.lon < minLon) minLon = pt.lon;
    if (pt.lon > maxLon) maxLon = pt.lon;
  }

  // Ensure non-zero span even on collinear / ultra-tight vertices
  if (maxLat - minLat < 0.00015) {
    minLat -= 0.00015;
    maxLat += 0.00015;
  }
  if (maxLon - minLon < 0.00015) {
    minLon -= 0.00015;
    maxLon += 0.00015;
  }

  const southWest: LatLon = {
    lat: Number(minLat.toFixed(6)),
    lon: Number(minLon.toFixed(6)),
  };
  const northEast: LatLon = {
    lat: Number(maxLat.toFixed(6)),
    lon: Number(maxLon.toFixed(6)),
  };
  const center: LatLon = {
    lat: Number(((minLat + maxLat) / 2).toFixed(6)),
    lon: Number(((minLon + maxLon) / 2).toFixed(6)),
  };

  return {
    southWest,
    northEast,
    center,
    leafletBounds: [
      [southWest.lat, southWest.lon],
      [northEast.lat, northEast.lon],
    ],
  };
}

function toOrientedClosedRing(
  vertices: LatLon[],
  counterClockwise: boolean
): Array<[number, number]> {
  const ccw = toCounterClockwiseClosedRing(vertices);
  if (ccw.length < 4) return ccw;
  if (counterClockwise) return ccw;
  // Interior hole rings in RFC 7946 §3.1.6 must be clockwise
  return [...ccw].reverse();
}

function latLonMultiPolygonToGeoJsonCoords(
  mp: LatLonMultiPolygon | undefined
): Array<Array<Array<[number, number]>>> {
  if (!mp || mp.length === 0) return [];
  const out: Array<Array<Array<[number, number]>>> = [];
  for (const poly of mp) {
    if (!poly || poly.length === 0) continue;
    const rings: Array<Array<[number, number]>> = [];
    for (let r = 0; r < poly.length; r++) {
      const closed = toOrientedClosedRing(poly[r], r === 0);
      if (closed.length >= 4) {
        rings.push(closed);
      }
    }
    if (rings.length > 0) {
      out.push(rings);
    }
  }
  return out;
}

export function buildParcelLegalGeoJsonFilename(
  parcel: Pick<ParcelRecord, 'id' | 'bupiRggId' | 'municipality' | 'label'>
): string {
  const refSlug = slugifyAscii(parcel.bupiRggId || parcel.id || 'parcela');
  const munSlug = slugifyAscii(parcel.municipality || 'portugal');
  const base = ['faixasegura-camadas-legais', refSlug, munSlug].filter(Boolean).join('-');
  return `${base}.geojson`;
}

/**
 * Exports all boolean legal decomposition layers (MultiPolygons with true interior holes + detected easements/waterways)
 * as an RFC 7946 GeoJSON FeatureCollection ready for QGIS, ArcGIS Pro, BUPi, and Municipal GTF audit.
 */
export function buildParcelLegalDecompositionGeoJson(
  parcel: ParcelRecord,
  exportedAtIso: string = new Date().toISOString()
): string {
  const sp = parcel.spatial;
  const mp = sp.multiPolygons;
  const meta = sp.decompositionMeta;

  const rawVertices =
    parcel.vertices.length >= 3 ? parcel.vertices : sp.polygons.parcel;
  const uniqueVertices = deduplicateClosingVertex(rawVertices);
  const parcelClosedRing = toCounterClockwiseClosedRing(uniqueVertices);

  const features: Array<Record<string, unknown>> = [
    {
      type: 'Feature',
      id: `${parcel.id}-boundary`,
      properties: {
        layer_code: 'PARCEL_BOUNDARY',
        layer_label_pt: 'Limite Cadastral da Parcela (RGG)',
        parcel_id: parcel.id,
        bupi_rgg_id: parcel.bupiRggId,
        municipality: parcel.municipality,
        parish: parcel.parish,
        area_m2: sp.totalAreaM2,
        perimeter_m: sp.perimeterM,
        human_verified_count: parcel.vectorContext?.humanVerifiedCount ?? 0,
        engine_version: meta?.engineVersion ?? 'BOOLEAN_EPSG3763_V2',
        metric_crs: 'ETRS89 / PT-TM06 (EPSG:3763)',
        exported_at: exportedAtIso,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [parcelClosedRing],
      },
    },
  ];

  const pushMultiPolygonLayer = (params: {
    code: string;
    labelPt: string;
    legalRulePt: string;
    areaM2: number;
    colorHex: string;
    multiPoly?: LatLonMultiPolygon;
    fallbackSingleRing?: LatLon[];
  }) => {
    const coords =
      params.multiPoly && params.multiPoly.length > 0
        ? latLonMultiPolygonToGeoJsonCoords(params.multiPoly)
        : params.fallbackSingleRing && params.fallbackSingleRing.length >= 3
          ? [[toCounterClockwiseClosedRing(params.fallbackSingleRing)]]
          : [];

    if (coords.length === 0) return;

    features.push({
      type: 'Feature',
      id: `${parcel.id}-${params.code.toLowerCase()}`,
      properties: {
        layer_code: params.code,
        layer_label_pt: params.labelPt,
        legal_rule: params.legalRulePt,
        area_m2: params.areaM2,
        stroke_hex: params.colorHex,
        parcel_id: parcel.id,
        bupi_rgg_id: parcel.bupiRggId,
      },
      geometry: {
        type: 'MultiPolygon',
        coordinates: coords,
      },
    });
  };

  pushMultiPolygonLayer({
    code: 'OWN_BUILDINGS',
    labelPt: 'Edificações Próprias na Parcela',
    legalRulePt: 'Alvenaria base para medição das faixas concêntricas (Despacho n.º 675/2026)',
    areaM2: meta?.ownBuildingsAreaM2 ?? 0,
    colorHex: '#FFFFFF',
    multiPoly: mp?.ownBuildings,
    fallbackSingleRing: sp.polygons.buildingFootprint,
  });

  pushMultiPolygonLayer({
    code: 'NEIGHBOR_BUILDINGS',
    labelPt: 'Edificações Vizinhas Confinantes (<= 50m/100m)',
    legalRulePt: 'Edifícios externos que projetam obrigação legal de limpeza sobre esta parcela',
    areaM2:
      parcel.vectorContext?.buildings
        .filter((b) => b.role === 'NEIGHBOR')
        .reduce((acc, b) => acc + b.areaM2, 0) ?? 0,
    colorHex: '#C084FC',
    multiPoly: mp?.neighborBuildings,
  });

  pushMultiPolygonLayer({
    code: 'ZONE_1_IMMEDIATE_0_2M',
    labelPt: 'Zona 1 · Interface Imediata (0–2 m)',
    legalRulePt: 'Faixa inerte obrigatória (brita, lajeado ou solo mineral nu) — Despacho n.º 675/2026',
    areaM2: sp.zone1ImmediateM2,
    colorHex: '#E11D48',
    multiPoly: mp?.zone1Immediate,
    fallbackSingleRing: sp.polygons.zone1Immediate,
  });

  pushMultiPolygonLayer({
    code: 'ZONE_2_NEAR_2_10M',
    labelPt: 'Zona 2 · Interface Próxima (2–10 m)',
    legalRulePt: 'Desramação a 50% / mín. 4 m e zero copas a < 5 m da alvenaria — Despacho n.º 675/2026',
    areaM2: sp.zone2NearM2,
    colorHex: '#EA580C',
    multiPoly: mp?.zone2Near,
    fallbackSingleRing: sp.polygons.zone2Near,
  });

  pushMultiPolygonLayer({
    code: 'ZONE_3_EXTENDED_10_50M',
    labelPt: `Zona 3 · Interface Alargada (10–${meta?.outerBufferRadiusM ?? 50} m)`,
    legalRulePt: 'Corte de mato (< 20 cm) e afastamento de copas 4 m / 10 m (pinheiro/eucalipto)',
    areaM2: sp.zone3ExtendedM2,
    colorHex: '#F59E0B',
    multiPoly: mp?.zone3Extended,
    fallbackSingleRing: sp.polygons.zone3Extended,
  });

  pushMultiPolygonLayer({
    code: 'NEIGHBOR_INDUCED_OBLIGATION',
    labelPt: 'Sub-camada · Obrigação Induzida por Edifício Vizinho',
    legalRulePt: 'Área dentro da nossa parcela cuja limpeza é exigida exclusivamente por habitação confinante',
    areaM2: meta?.neighborInducedCleanAreaM2 ?? 0,
    colorHex: '#FB7185',
    multiPoly: mp?.neighborInducedObligation,
  });

  pushMultiPolygonLayer({
    code: 'THIRD_PARTY_EASEMENT',
    labelPt: 'Servidões de Terceiros (E-REDES / REN / Rede Viária)',
    legalRulePt: 'Gestão de combustível da responsabilidade da entidade gestora (Art.º 49.º DL 82/2021)',
    areaM2: sp.thirdPartyEasementM2,
    colorHex: '#06B6D4',
    multiPoly: mp?.thirdPartyCorridor,
    fallbackSingleRing: sp.polygons.thirdPartyCorridor,
  });

  pushMultiPolygonLayer({
    code: 'RIPARIAN_AGRI_EXEMPT',
    labelPt: 'Galeria Ripícola & Solo Agrícola Protegido',
    legalRulePt: 'Isenção ambiental de vegetação ripícola e culturas agrícolas regadas (DL 82/2021)',
    areaM2: meta?.riparianProtectedM2 ?? 0,
    colorHex: '#10B981',
    multiPoly: mp?.riparianAndAgriExempt,
  });

  pushMultiPolygonLayer({
    code: 'EXEMPT_ZONE',
    labelPt: 'Zona Total Isenta de Gestão Florestal',
    legalRulePt: 'Fora dos buffers legais ou protegida por regime hídrico/agrícola',
    areaM2: sp.exemptAreaM2,
    colorHex: '#4ADE80',
    multiPoly: mp?.exemptCore,
    fallbackSingleRing: sp.polygons.exemptCore,
  });

  pushMultiPolygonLayer({
    code: 'NEIGHBOR_OVERFLOW_RISK',
    labelPt: 'Transbordo da Faixa de 50 m sobre Terreno Vizinho',
    legalRulePt: 'Coroa exterior de proteção da nossa habitação incidente sobre prédio confinante (Art.º 57.º/58.º DL 82/2021)',
    areaM2: meta?.neighborOverflowRiskM2 ?? 0,
    colorHex: '#A855F7',
    multiPoly: mp?.neighborRiskOverflow,
    fallbackSingleRing: sp.polygons.neighborRiskParcel,
  });

  // Include individual human-verified building footprints & linear/polygonal context features for CAD/GIS audit
  for (const bldg of parcel.vectorContext?.buildings ?? []) {
    if (bldg.source === 'USER_DEFINED' && bldg.footprint.length >= 3) {
      features.push({
        type: 'Feature',
        id: `${parcel.id}-hitl-bldg-${bldg.id}`,
        properties: {
          layer_code: 'USER_VERIFIED_BUILDING',
          building_id: bldg.id,
          role: bldg.role,
          label_pt: bldg.label,
          area_m2: bldg.areaM2,
          dist_parcel_edge_m: bldg.distanceToParcelEdgeM,
          source: bldg.source,
          human_verified: true,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [toCounterClockwiseClosedRing(bldg.footprint)],
        },
      });
    }
  }

  for (const eas of parcel.vectorContext?.easements ?? []) {
    if (eas.centerline.length >= 2) {
      features.push({
        type: 'Feature',
        id: `${parcel.id}-line-${eas.id}`,
        properties: {
          layer_code: 'DETECTED_EASEMENT_AXIS',
          easement_category: eas.category,
          label_pt: eas.label,
          operator: eas.operatorLabel,
          half_width_m: eas.bufferHalfWidthM,
          source: eas.source,
          human_verified: eas.source === 'USER_DEFINED',
        },
        geometry: {
          type: 'LineString',
          coordinates: eas.centerline.map((pt) => [
            Number(pt.lon.toFixed(6)),
            Number(pt.lat.toFixed(6)),
          ]),
        },
      });
    }
  }

  for (const ex of parcel.vectorContext?.exemptFeatures ?? []) {
    if (ex.centerline && ex.centerline.length >= 2) {
      features.push({
        type: 'Feature',
        id: `${parcel.id}-water-${ex.id}`,
        properties: {
          layer_code: 'DETECTED_WATERWAY_AXIS',
          exempt_category: ex.category,
          label_pt: ex.label,
          legal_basis: ex.legalBasis,
          half_width_m: ex.bufferHalfWidthM ?? 5,
          source: ex.source,
          human_verified: ex.source === 'USER_DEFINED',
        },
        geometry: {
          type: 'LineString',
          coordinates: ex.centerline.map((pt) => [
            Number(pt.lon.toFixed(6)),
            Number(pt.lat.toFixed(6)),
          ]),
        },
      });
    } else if (ex.polygon && ex.polygon.length >= 3) {
      features.push({
        type: 'Feature',
        id: `${parcel.id}-exempt-poly-${ex.id}`,
        properties: {
          layer_code: 'DETECTED_EXEMPT_POLYGON',
          exempt_category: ex.category,
          label_pt: ex.label,
          legal_basis: ex.legalBasis,
          source: ex.source,
          human_verified: ex.source === 'USER_DEFINED',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [toCounterClockwiseClosedRing(ex.polygon)],
        },
      });
    }
  }

  // Phase 2 & Phase 3 CV Layers: Individual Tree Crowns & Unmapped Roof Structures from 25 cm Orthophoto
  if (parcel.cvAnalysis) {
    for (const crown of parcel.cvAnalysis.crowns) {
      if (crown.polygonWgs84.length >= 3) {
        features.push({
          type: 'Feature',
          id: `${parcel.id}-cv-${crown.id}`,
          properties: {
            layer_code: 'DETECTED_TREE_CROWN',
            crown_id: crown.id,
            species_group: crown.speciesGroup,
            diameter_m: crown.diameterM,
            area_m2: crown.areaM2,
            dist_building_wall_m: crown.distanceToBuildingWallM,
            nearest_crown_dist_m: crown.nearestCrownDistanceM,
            zone_code: crown.zoneCode,
            compliant: crown.violationRulePt === null,
            violation_rule_pt: crown.violationRulePt,
            human_override: crown.humanOverride ?? null,
            gsd_m_px: parcel.cvAnalysis.gsdMetersPerPx,
          },
          geometry: {
            type: 'Polygon',
            coordinates: [toCounterClockwiseClosedRing(crown.polygonWgs84)],
          },
        });
      }
    }

    for (const roof of parcel.cvAnalysis.detectedRoofs) {
      if (roof.isUnmappedInOsm && roof.footprintWgs84.length >= 3) {
        features.push({
          type: 'Feature',
          id: `${parcel.id}-cv-${roof.id}`,
          properties: {
            layer_code: 'CV_UNMAPPED_STRUCTURE',
            structure_id: roof.id,
            label_pt: roof.label,
            role: roof.role,
            area_m2: roof.areaM2,
            confidence: roof.confidence,
            dist_parcel_edge_m: roof.distanceToParcelEdgeM,
            review_status: roof.reviewStatus ?? 'UNREVIEWED',
          },
          geometry: {
            type: 'Polygon',
            coordinates: [toCounterClockwiseClosedRing(roof.footprintWgs84)],
          },
        });
      }
    }
  }

  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name: `FaixaSegura_Decomposicao_Legal_${parcel.bupiRggId || parcel.id}`,
      crs: {
        type: 'name',
        properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' },
      },
      features,
    },
    null,
    2
  );
}

/**
 * 3D AI/LiDAR Biomass Volume (`m³`/tons), Machinery Accessibility & Calibrated Fair Cost Engine (`FS2-063`):
 * Crosses mandatory fuel-break area (`EPSG:3763`), 50cm LiDAR Canopy Height Model (`CHM = MDS - MDT`),
 * slope distribution (`avgSlopePct` / `maxSlopePct`), and gate/road width (`m`) to prescribe safe machinery
 * and generate a contractor-ready "Boletim Técnico de Obra 3D" calibrated to Portal BASE benchmarks.
 */
export function compute3dBiomassAndMachineryBulletin(
  parcel: ParcelRecord,
  options?: {
    gateWidthM?: number;
    lidarMeanChmM?: number;
    maxSlopePct?: number;
    portalBaseMedianEurHa?: number;
  }
): BiomassMachineryWorkBulletin3D {
  const mandatoryCleanAreaM2 = Math.max(50, Number(parcel.spatial.mandatoryCleanAreaM2.toFixed(1)));
  const mandatoryCleanAreaHa = Number((mandatoryCleanAreaM2 / 10_000).toFixed(4));

  const latestNdvi = parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? 0.58;
  const meanLidarChmM = Number(
    Math.max(
      0.25,
      options?.lidarMeanChmM ??
        parcel.cvAnalysis?.meanCanopyHeightM ??
        (parcel.landClass === 'FOREST_SCRUB' ? 1.85 : parcel.landClass === 'AGRICULTURE' ? 0.55 : 0.75)
    ).toFixed(2)
  );

  const avgSlopePct = Number(Math.max(0, parcel.avgSlopePct || 0).toFixed(1));
  const maxSlopePct = Number(
    Math.max(avgSlopePct, options?.maxSlopePct ?? avgSlopePct * 1.35).toFixed(1)
  );

  const hasRoadEasement = (parcel.vectorContext?.easements ?? []).some(
    (e) => e.category === 'PUBLIC_ROAD'
  );
  const gateAndRoadWidthM = Number(
    Math.max(
      0.9,
      options?.gateWidthM ?? (hasRoadEasement ? 3.2 : avgSlopePct > 28 ? 1.9 : 2.8)
    ).toFixed(2)
  );

  // Fractional vegetation volume occupancy factor derived from NDVI + land class
  const coverOccupancyFactor =
    parcel.landClass === 'FOREST_SCRUB'
      ? Math.min(0.72, 0.34 + Math.max(0, latestNdvi - 0.25) * 0.62)
      : parcel.landClass === 'AGRICULTURE'
        ? 0.22
        : 0.28;

  // Effective understorey + lower-crown volume to clear/prune (capped at first 4.0 m height stratum)
  const effectiveStratumHeightM = Math.min(4.0, meanLidarChmM);
  const estimatedCanopyVolumeM3 = Number(
    Math.max(4, mandatoryCleanAreaM2 * effectiveStratumHeightM * coverOccupancyFactor * 0.28).toFixed(1)
  );

  // Bulk density of standing Mediterranean shrub/slash (~0.085 t/m³ green, ~52% dry matter)
  const estimatedGreenBiomassTons = Number(Math.max(0.25, estimatedCanopyVolumeM3 * 0.085).toFixed(2));
  const estimatedDryBiomassTons = Number(Math.max(0.14, estimatedGreenBiomassTons * 0.54).toFixed(2));

  let recommendedMachineryClass: ForestryMachineryClass;
  let recommendedMachineryLabelPt: string;
  let accessibilityConstraintReasonPt: string;
  let heavyTractorAccessible = false;
  let productivityM2PerHour: number;

  if (gateAndRoadWidthM >= 2.6 && maxSlopePct < 25) {
    heavyTractorAccessible = true;
    recommendedMachineryClass = 'TRATOR_DESTROCADOR_FLORESTAL';
    recommendedMachineryLabelPt =
      'Trator Florestal 90–130 cv c/ Capinadeira/Destroçador de Martelos + Acabamento Manual (0–2 m)';
    accessibilityConstraintReasonPt = `Portão/acesso largo (${gateAndRoadWidthM.toFixed(1)} m >= 2,6 m) e declive máximo seguro (${maxSlopePct.toFixed(1)}% < 25%).`;
    productivityM2PerHour = 1750;
  } else if (gateAndRoadWidthM >= 1.6 && maxSlopePct < 40) {
    heavyTractorAccessible = false;
    recommendedMachineryClass = 'TRITURADOR_RASTOS_FLORESTAL';
    recommendedMachineryLabelPt =
      'Triturador Florestal de Rastos Telecomandado ( Baixo Centro de Gravidade ) + Equipa de Apoio';
    accessibilityConstraintReasonPt =
      gateAndRoadWidthM < 2.6
        ? `Acesso estreito (${gateAndRoadWidthM.toFixed(1)} m < 2,6 m) impede trator agrícola/florestal largo; exige lagartas compactas.`
        : `Declive acentuado (${maxSlopePct.toFixed(1)}% >= 25%) com risco de capotamento para trator de rodas; exige rastos florestais.`;
    productivityM2PerHour = 920;
  } else {
    heavyTractorAccessible = false;
    recommendedMachineryClass = 'SAPADORES_APEADOS_TALUDE';
    recommendedMachineryLabelPt =
      'Equipa de Sapadores Florestais Apeados (Motorroçadoras + Motosserra de Poda em Talude)';
    accessibilityConstraintReasonPt =
      maxSlopePct >= 40
        ? `Talude severo (${maxSlopePct.toFixed(1)}% >= 40%): interdição técnica de maquinaria pesada por risco crítico de capotamento.`
        : `Passagem pedonal estreita (${gateAndRoadWidthM.toFixed(1)} m < 1,6 m): entrada exclusiva para equipa apeada.`;
    productivityM2PerHour = 260;
  }

  const chmDensityPenalty = 1 + Math.min(0.45, Math.max(0, meanLidarChmM - 1.0) * 0.14);
  const estimatedTeamHours = Number(
    Math.max(1.5, (mandatoryCleanAreaM2 / productivityM2PerHour) * chmDensityPenalty).toFixed(1)
  );

  const portalBaseReferenceMedianEurHa = Math.round(
    options?.portalBaseMedianEurHa ?? (parcel.landClass === 'FOREST_SCRUB' ? 2150 : 1480)
  );
  const slopeMultiplier = maxSlopePct >= 40 ? 1.55 : maxSlopePct >= 25 ? 1.28 : 1.0;
  const accessMultiplier = gateAndRoadWidthM < 2.0 ? 1.18 : 1.0;
  const volumeMultiplier = 1 + Math.min(0.35, estimatedDryBiomassTons / Math.max(1, mandatoryCleanAreaHa * 28) * 0.18);

  const rawMidEur =
    mandatoryCleanAreaHa *
    portalBaseReferenceMedianEurHa *
    slopeMultiplier *
    accessMultiplier *
    volumeMultiplier;
  // Minimum mobilization floor in Portugal (150€ apeado / 210€ rastos)
  const floorEur = recommendedMachineryClass === 'TRITURADOR_RASTOS_FLORESTAL' ? 210 : 155;
  const calibratedFairMinEur = Math.max(floorEur, Math.round(rawMidEur * 0.88));
  const calibratedFairMaxEur = Math.round(calibratedFairMinEur * 1.28);

  const technicalBulletinSummaryPt =
    `Boletim 3D (${mandatoryCleanAreaM2.toFixed(0)} m² · CHM LiDAR ${meanLidarChmM.toFixed(2)} m): ` +
    `${estimatedCanopyVolumeM3.toFixed(1)} m³ de estrato combustível (${estimatedDryBiomassTons.toFixed(2)} t secas) · ` +
    `${recommendedMachineryLabelPt} · Faixa justa Portal BASE: ${calibratedFairMinEur} € – ${calibratedFairMaxEur} €.`;

  return {
    parcelId: parcel.id,
    mandatoryCleanAreaM2,
    mandatoryCleanAreaHa,
    meanLidarChmM,
    estimatedCanopyVolumeM3,
    estimatedGreenBiomassTons,
    estimatedDryBiomassTons,
    avgSlopePct,
    maxSlopePct,
    gateAndRoadWidthM,
    heavyTractorAccessible,
    recommendedMachineryClass,
    recommendedMachineryLabelPt,
    accessibilityConstraintReasonPt,
    estimatedTeamHours,
    portalBaseReferenceMedianEurHa,
    calibratedFairMinEur,
    calibratedFairMaxEur,
    technicalBulletinSummaryPt,
  };
}

export { classifyNaturalFirebreakExemptionsDespacho675 } from './orthophotoCvPipeline.ts';
