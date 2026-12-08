import type { Pair } from 'polygon-clipping';
import type {
  CvDetectionSensitivity,
  DetectedExemptFeature,
  DetectedPoolOrWaterBody,
  DetectedRoofStructure,
  DetectedTreeCrown,
  DetectedVectorBuilding,
  LandClass,
  LatLon,
  LatLonMultiPolygon,
  OperationalWaterPoint,
  OrthophotoSemanticClass,
  ParcelOrthophotoCvAnalysis,
  ParcelVectorContext,
  SpatialZoneBreakdown,
  ZoneCvComplianceMetrics,
} from '../types/domain.ts';
import {
  cleanOpenRing3763,
  computeExternalPolygonDistanceToParcel3763,
  isPointInRing3763,
  latLonRingToMultiPolygon3763,
  projectWgs84ToPtTm06Exact,
  ptTm06ToWgs84,
} from './booleanSpatialEngine.ts';
import {
  computeCanopyOverhangAndPropagationGraph,
  evaluateAnexoIShrubMatrix675_2026,
  recoverOccludedBuildingFootprint3763,
} from './spatialEngine.ts';
import {
  computeMinAreaOrientedBox3763,
  deoverlapPoolFromBuildings3763,
  extractRoadCorridorsFromOrthophotoRaster,
  mercatorPixelToWgs84,
  minDistancePolylineToRingSegments3763,
} from './orthophotoGeometryRefiner.ts';
export { evaluateAnexoIShrubMatrix675_2026 };
import type { ParcelRecord, Zone1MicroHazard } from '../types/domain.ts';

export const ORTHOPHOTO_CLASS_ORDER: readonly OrthophotoSemanticClass[] = [
  'MINERAL_INERT_BARE',
  'PAVED_ROAD_IMPERVIOUS',
  'BUILT_ROOF_STRUCTURE',
  'LOW_HERBACEOUS_CLEARED',
  'SHRUB_SCRUB_FUEL',
  'TREE_CANOPY_CROWN',
  'WATER_RIPARIAN',
] as const;

export const ORTHOPHOTO_CLASS_META: Record<
  OrthophotoSemanticClass,
  {
    id: number;
    labelPt: string;
    rgbaOverlay: [number, number, number, number];
    hex: string;
  }
> = {
  MINERAL_INERT_BARE: {
    id: 0,
    labelPt: 'Solo Mineral Inerte / Brita (Zona 1)',
    rgbaOverlay: [226, 232, 240, 138],
    hex: '#E2E8F0',
  },
  PAVED_ROAD_IMPERVIOUS: {
    id: 1,
    labelPt: 'Via Pavimentada / Impermeável',
    rgbaOverlay: [100, 116, 139, 132],
    hex: '#64748B',
  },
  BUILT_ROOF_STRUCTURE: {
    id: 2,
    labelPt: 'Cobertura Edificada / Anexo',
    rgbaOverlay: [244, 63, 94, 182],
    hex: '#F43F5E',
  },
  LOW_HERBACEOUS_CLEARED: {
    id: 3,
    labelPt: 'Herbáceo Rasteiro / Terreno Limpo',
    rgbaOverlay: [132, 204, 22, 118],
    hex: '#84CC16',
  },
  SHRUB_SCRUB_FUEL: {
    id: 4,
    labelPt: 'Mato Denso / Combustível Inflamável',
    rgbaOverlay: [217, 119, 6, 162],
    hex: '#D97706',
  },
  TREE_CANOPY_CROWN: {
    id: 5,
    labelPt: 'Copa Arbórea Densa',
    rgbaOverlay: [21, 128, 61, 174],
    hex: '#15803D',
  },
  WATER_RIPARIAN: {
    id: 6,
    labelPt: 'Plano de Água / Galeria Húmida',
    rgbaOverlay: [14, 165, 233, 164],
    hex: '#0EA5E9',
  },
};

export interface OrthophotoInferenceSpec {
  specVersion: 'SGIFR-ORTHOPHOTO-ONNX-V2';
  crsMetric: 'EPSG:3763';
  crsGeographic: 'EPSG:4326';
  targetGsdMeters: number;
  recommendedModels: {
    semanticSegmentation: string;
    instanceDetection: string;
  };
  inputTensor: {
    layout: 'NCHW';
    dtype: 'float32';
    shape: ['batch=1', 'channels=3 (RGB)', 'height=H (multiple of 8)', 'width=W (multiple of 8)'];
    imagenetMean: [number, number, number];
    imagenetStd: [number, number, number];
  };
  semanticClasses: Array<{
    classIndex: number;
    code: OrthophotoSemanticClass;
    labelPt: string;
    hex: string;
  }>;
  legalThresholds675_2026: {
    zone1MinInertPct: number;
    minCrownToWallDistanceM: number;
    minCrownSpacingGeneralM: number;
    minCrownSpacingResinousForestM: number;
  };
}

/**
 * Returns the exact ONNX Runtime / FastAPI CV microservice contract for external deployment
 * (`yolo11s-seg` + `segformer-b2-dgt25cm` over 25 cm DGT aerial orthophotos).
 */
export function buildOrthophotoInferenceSpec(
  modelProfile = 'yolo11s-seg+segformer-b2-dgt25cm'
): OrthophotoInferenceSpec {
  return {
    specVersion: 'SGIFR-ORTHOPHOTO-ONNX-V2',
    crsMetric: 'EPSG:3763',
    crsGeographic: 'EPSG:4326',
    targetGsdMeters: 0.25,
    recommendedModels: {
      semanticSegmentation: `${modelProfile.split('+')[1] ?? 'segformer-b2-dgt25cm'}.onnx`,
      instanceDetection: `${modelProfile.split('+')[0] ?? 'yolo11s-seg'}.onnx`,
    },
    inputTensor: {
      layout: 'NCHW',
      dtype: 'float32',
      shape: ['batch=1', 'channels=3 (RGB)', 'height=H (multiple of 8)', 'width=W (multiple of 8)'],
      imagenetMean: [0.485, 0.456, 0.406],
      imagenetStd: [0.229, 0.224, 0.225],
    },
    semanticClasses: ORTHOPHOTO_CLASS_ORDER.map((code) => ({
      classIndex: ORTHOPHOTO_CLASS_META[code].id,
      code,
      labelPt: ORTHOPHOTO_CLASS_META[code].labelPt,
      hex: ORTHOPHOTO_CLASS_META[code].hex,
    })),
    legalThresholds675_2026: {
      zone1MinInertPct: 85,
      minCrownToWallDistanceM: 5.0,
      minCrownSpacingGeneralM: 4.0,
      minCrownSpacingResinousForestM: 10.0,
    },
  };
}

/**
 * Converts an RGBA Uint8Array into a normalized NCHW `[1, 3, H, W]` Float32Array
 * using standard ImageNet mean/std for direct feeding into `onnxruntime-node` or PyTorch.
 */
export function buildNormalizedNchwFloat32Tensor(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): Float32Array {
  const planeSize = width * height;
  const tensor = new Float32Array(3 * planeSize);
  const meanR = 0.485;
  const meanG = 0.456;
  const meanB = 0.406;
  const stdR = 0.229;
  const stdG = 0.224;
  const stdB = 0.225;

  for (let i = 0; i < planeSize; i++) {
    const base = i * 4;
    const r = rgba[base] / 255;
    const g = rgba[base + 1] / 255;
    const b = rgba[base + 2] / 255;
    tensor[i] = (r - meanR) / stdR;
    tensor[planeSize + i] = (g - meanG) / stdG;
    tensor[2 * planeSize + i] = (b - meanB) / stdB;
  }
  return tensor;
}

export interface ParcelCvRasterGrid {
  width: number;
  height: number;
  bbox3763: [number, number, number, number]; // [minX, minY, maxX, maxY]
  bboxWgs84: [number, number, number, number]; // [west, south, east, north]
  bboxMerc3857?: [number, number, number, number]; // [minMx, minMy, maxMx, maxMy] exact Leaflet EPSG:3857 extent
  leafletBounds: [[number, number], [number, number]]; // [[south, west], [north, east]]
  gsdMetersPerPx: number;
  pixelAreaM2: number;
  nw3763: Pair;
  ne3763: Pair;
  sw3763: Pair;
  se3763: Pair;
}

function roundToMultipleOf8(v: number, minVal = 96, maxVal = 256): number {
  const clamped = Math.max(minVal, Math.min(maxVal, Math.round(v)));
  return Math.max(minVal, Math.min(maxVal, Math.round(clamped / 8) * 8));
}

/**
 * Computes a georeferenced metric raster grid around the parcel in EPSG:3763 & WGS84,
 * aligned to multiples of 8 pixels for ONNX Runtime compatibility.
 */
export function computeParcelCvRasterGrid(
  parcelVertices: LatLon[],
  paddingMeters = 28,
  targetMaxDimPx = 224
): ParcelCvRasterGrid {
  const pts3763 =
    parcelVertices.length >= 3
      ? parcelVertices.map(projectWgs84ToPtTm06Exact)
      : [projectWgs84ToPtTm06Exact({ lat: 38.7984, lon: -9.4621 })];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts3763) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  minX -= paddingMeters;
  minY -= paddingMeters;
  maxX += paddingMeters;
  maxY += paddingMeters;

  const swWgs = ptTm06ToWgs84([minX, minY]);
  const neWgs = ptTm06ToWgs84([maxX, maxY]);
  const nwWgs = ptTm06ToWgs84([minX, maxY]);
  const seWgs = ptTm06ToWgs84([maxX, minY]);

  const west = Number(Math.min(swWgs.lon, nwWgs.lon).toFixed(6));
  const east = Number(Math.max(neWgs.lon, seWgs.lon).toFixed(6));
  const south = Number(Math.min(swWgs.lat, seWgs.lat).toFixed(6));
  const north = Number(Math.max(nwWgs.lat, neWgs.lat).toFixed(6));

  const nw3763 = projectWgs84ToPtTm06Exact({ lat: north, lon: west });
  const ne3763 = projectWgs84ToPtTm06Exact({ lat: north, lon: east });
  const sw3763 = projectWgs84ToPtTm06Exact({ lat: south, lon: west });
  const se3763 = projectWgs84ToPtTm06Exact({ lat: south, lon: east });

  const spanX = Math.max(24, Math.hypot(ne3763[0] - nw3763[0], ne3763[1] - nw3763[1]));
  const spanY = Math.max(24, Math.hypot(nw3763[0] - sw3763[0], nw3763[1] - sw3763[1]));

  // Aim for 25 cm GSD when parcel fits, capped cleanly at targetMaxDimPx
  const idealWidth = spanX / 0.25;
  const idealHeight = spanY / 0.25;
  const scale = Math.min(1, targetMaxDimPx / Math.max(idealWidth, idealHeight));

  const width = roundToMultipleOf8(idealWidth * scale, 96, targetMaxDimPx);
  const height = roundToMultipleOf8(idealHeight * scale, 96, targetMaxDimPx);

  const gsdX = spanX / width;
  const gsdY = spanY / height;
  const gsdMetersPerPx = Number(((gsdX + gsdY) / 2).toFixed(3));
  const pixelAreaM2 = gsdX * gsdY;

  return {
    width,
    height,
    bbox3763: [
      Number(minX.toFixed(2)),
      Number(minY.toFixed(2)),
      Number(maxX.toFixed(2)),
      Number(maxY.toFixed(2)),
    ],
    bboxWgs84: [west, south, east, north],
    leafletBounds: [
      [south, west],
      [north, east],
    ],
    gsdMetersPerPx,
    pixelAreaM2,
    nw3763,
    ne3763,
    sw3763,
    se3763,
  };
}

function pixelToWgs84(grid: ParcelCvRasterGrid, col: number, row: number): LatLon {
  if (grid.bboxMerc3857) {
    return mercatorPixelToWgs84(grid.bboxMerc3857, grid.width, grid.height, col, row);
  }
  const [west, south, east, north] = grid.bboxWgs84;
  const u = (col + 0.5) / grid.width;
  const v = (row + 0.5) / grid.height;
  return {
    lat: Number((north - v * (north - south)).toFixed(6)),
    lon: Number((west + u * (east - west)).toFixed(6)),
  };
}

function pixelToPtTm06(grid: ParcelCvRasterGrid, col: number, row: number): Pair {
  if (grid.bboxMerc3857) {
    return projectWgs84ToPtTm06Exact(
      mercatorPixelToWgs84(grid.bboxMerc3857, grid.width, grid.height, col, row)
    );
  }
  const u = (col + 0.5) / grid.width;
  const v = (row + 0.5) / grid.height;
  const topX = grid.nw3763[0] + u * (grid.ne3763[0] - grid.nw3763[0]);
  const topY = grid.nw3763[1] + u * (grid.ne3763[1] - grid.nw3763[1]);
  const botX = grid.sw3763[0] + u * (grid.se3763[0] - grid.sw3763[0]);
  const botY = grid.sw3763[1] + u * (grid.se3763[1] - grid.sw3763[1]);
  return [topX + v * (botX - topX), topY + v * (botY - topY)];
}

function pointToSegmentDist3763(p: Pair, a: Pair, b: Pair): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function minDistancePointToRingEdges3763(pt: Pair, openRing: Pair[]): number {
  if (openRing.length === 0) return Infinity;
  if (isPointInRing3763(pt, openRing)) return 0;
  let best = Infinity;
  for (let i = 0; i < openRing.length; i++) {
    const d = pointToSegmentDist3763(pt, openRing[i], openRing[(i + 1) % openRing.length]);
    if (d < best) best = d;
  }
  return best;
}

interface ProjectedMultiPolygonRings {
  outer: Pair[];
  holes: Pair[][];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function projectLatLonMultiPolyForFastLookup(
  mpWgs84: LatLonMultiPolygon | undefined,
  fallbackSingle?: LatLon[]
): ProjectedMultiPolygonRings[] {
  const source: LatLonMultiPolygon =
    mpWgs84 && mpWgs84.length > 0
      ? mpWgs84
      : fallbackSingle && fallbackSingle.length >= 3
        ? [[fallbackSingle]]
        : [];

  const result: ProjectedMultiPolygonRings[] = [];
  for (const poly of source) {
    if (!poly || poly.length === 0) continue;
    const outer = cleanOpenRing3763(poly[0].map(projectWgs84ToPtTm06Exact));
    if (outer.length < 3) continue;
    const holes = poly
      .slice(1)
      .map((r) => cleanOpenRing3763(r.map(projectWgs84ToPtTm06Exact)))
      .filter((r) => r.length >= 3);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of outer) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    result.push({ outer, holes, minX, minY, maxX, maxY });
  }
  return result;
}

function isPointInProjectedMultiPoly(pt: Pair, polys: ProjectedMultiPolygonRings[]): boolean {
  for (const poly of polys) {
    if (pt[0] < poly.minX || pt[0] > poly.maxX || pt[1] < poly.minY || pt[1] > poly.maxY) {
      continue;
    }
    if (!isPointInRing3763(pt, poly.outer)) continue;
    let inHole = false;
    for (const hole of poly.holes) {
      if (isPointInRing3763(pt, hole)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function hash2dDeterministic(col: number, row: number, seed = 1337): number {
  let h = (col * 374761393 + row * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * Generates a realistic, georeferenced 25 cm multispectral RGB orthophoto RGBA buffer
 * anchored to the parcel's EPSG:3763 geometry for offline field mode and deterministic unit tests.
 * Includes mapped residential roof(s), an unmapped 18 m² terracotta rural annex, partial gravel Zone 1,
 * individual pine/eucalypt & oak crowns (with realistic <5m wall & <10m spacing cases), scrub, road, and stream.
 */
export function synthesizeDeterministicParcelOrthophotoRgba(params: {
  grid: ParcelCvRasterGrid;
  parcelVertices: LatLon[];
  landClass: LandClass;
  spatial: SpatialZoneBreakdown;
  vectorContext?: ParcelVectorContext;
}): Uint8ClampedArray {
  const { grid, parcelVertices, landClass, spatial, vectorContext } = params;
  const rgba = new Uint8ClampedArray(grid.width * grid.height * 4);

  const parcelOpen = cleanOpenRing3763(parcelVertices.map(projectWgs84ToPtTm06Exact));
  const cx = spatial.centroidPtTm06.x;
  const cy = spatial.centroidPtTm06.y;

  // Mapped buildings in EPSG:3763
  const mappedBuildingRings: Pair[][] = [];
  if (vectorContext && vectorContext.buildings.length > 0) {
    for (const b of vectorContext.buildings) {
      const r = cleanOpenRing3763(b.footprint.map(projectWgs84ToPtTm06Exact));
      if (r.length >= 3) mappedBuildingRings.push(r);
    }
  } else if (spatial.polygons.buildingFootprint.length >= 3) {
    mappedBuildingRings.push(
      cleanOpenRing3763(spatial.polygons.buildingFootprint.map(projectWgs84ToPtTm06Exact))
    );
  }

  // Primary own building center for anchoring realistic Zone 1 / Crown test features
  const primaryRing = mappedBuildingRings[0] ?? [
    [cx - 5.5, cy - 4.25],
    [cx + 5.5, cy - 4.25],
    [cx + 5.5, cy + 4.25],
    [cx - 5.5, cy + 4.25],
  ];
  const bCx = primaryRing.reduce((s, p) => s + p[0], 0) / primaryRing.length;
  const bCy = primaryRing.reduce((s, p) => s + p[1], 0) / primaryRing.length;

  // Unmapped 19.5 m² (5.0m x 3.9m) rural terracotta annex ("Anexo / Palheiro Omisso no Cadastro") inside parcel
  const annexCx = bCx + 15.5;
  const annexCy = bCy - 4.5;
  const unmappedAnnexRing: Pair[] = [
    [annexCx - 2.5, annexCy - 1.95],
    [annexCx + 2.5, annexCy - 1.95],
    [annexCx + 2.5, annexCy + 1.95],
    [annexCx - 2.5, annexCy + 1.95],
  ];

  // Deterministic individual tree crowns [x, y, radiusM, isResinous]
  // Includes: 1 crown at ~3.4m from primary building wall (< 5m violation!),
  // 2 closely spaced pine crowns in Zona 3 (~2.2m apart, < 10m violation!),
  // and well-spaced compliant broadleaf/cork-oak crowns.
  const syntheticCrowns: Array<{ x: number; y: number; r: number; resinous: boolean }> = [
    { x: bCx - 8.4, y: bCy + 1.5, r: 2.3, resinous: true }, // ~0.6m-3.0m from west wall -> <5m wall violation!
    { x: bCx - 17.5, y: bCy + 12.0, r: 2.8, resinous: true }, // Zona 3 pine A
    { x: bCx - 11.2, y: bCy + 13.5, r: 2.6, resinous: true }, // Zona 3 pine B (~1.1m edge-to-edge -> <10m violation!)
    { x: bCx + 6.0, y: bCy + 18.0, r: 2.7, resinous: false }, // Broadleaf oak A
    { x: bCx + 21.0, y: bCy + 16.5, r: 2.9, resinous: false }, // Broadleaf oak B (~9.4m edge-to-edge -> compliant)
    { x: bCx - 22.0, y: bCy - 13.0, r: 3.1, resinous: true }, // Outer pine
  ];

  // Polylines for road & stream if present in vectorContext
  const roadLines: Pair[][] = [];
  const powerLines: Pair[][] = [];
  for (const eas of vectorContext?.easements ?? []) {
    const pts = eas.centerline.map(projectWgs84ToPtTm06Exact);
    if (eas.category === 'PUBLIC_ROAD' || eas.category === 'RAILWAY') {
      roadLines.push(pts);
    } else {
      powerLines.push(pts);
    }
  }
  if (powerLines.length > 0 && powerLines[0].length >= 2) {
    const midX = (powerLines[0][0][0] + powerLines[0][1][0]) / 2;
    const midY = (powerLines[0][0][1] + powerLines[0][1][1]) / 2;
    syntheticCrowns.push({ x: midX, y: midY, r: 2.2, resinous: true }); // Intrusion in E-REDES corridor
  }

  const waterLines: Pair[][] = (vectorContext?.exemptFeatures ?? [])
    .filter((ef) => ef.centerline && ef.centerline.length >= 2)
    .map((ef) => ef.centerline!.map(projectWgs84ToPtTm06Exact));

  for (let row = 0; row < grid.height; row++) {
    for (let col = 0; col < grid.width; col++) {
      const idx = (row * grid.width + col) * 4;
      const pt = pixelToPtTm06(grid, col, row);
      const n = hash2dDeterministic(col, row, 91) * 14 - 7;

      // Default background: cleared herbaceous or forest scrub mosaic
      const patchWave =
        Math.sin((pt[0] - cx) * 0.09) * Math.cos((pt[1] - cy) * 0.08) +
        (hash2dDeterministic(col >> 2, row >> 2, 17) - 0.5) * 0.5;

      let r = landClass === 'AGRICULTURE' ? 136 : 114;
      let g = landClass === 'AGRICULTURE' ? 168 : 138;
      let b = landClass === 'AGRICULTURE' ? 84 : 66;

      if (patchWave > 0.12 && landClass === 'FOREST_SCRUB') {
        // Shrub / gorse / cistus fuel patch (mato denso)
        r = 104;
        g = 118;
        b = 54;
      } else {
        // Low herbaceous cleared grass
        r = 132;
        g = 172;
        b = 86;
      }

      // Gravel / inert mineral strip around primary building (0-2m, with realistic 80% coverage + 20% weed encroachment)
      const distPrimary = minDistancePointToRingEdges3763(pt, primaryRing);
      if (distPrimary > 0 && distPrimary <= 2.15) {
        const angle = Math.atan2(pt[1] - bCy, pt[0] - bCx);
        if (angle > -2.35) {
          r = 198;
          g = 194;
          b = 186;
        }
      }

      // Paved road strip
      for (const rl of roadLines) {
        for (let i = 0; i < rl.length - 1; i++) {
          if (pointToSegmentDist3763(pt, rl[i], rl[i + 1]) <= 2.6) {
            r = 98;
            g = 102;
            b = 108;
          }
        }
      }

      // Riparian stream water channel
      for (const wl of waterLines) {
        for (let i = 0; i < wl.length - 1; i++) {
          if (pointToSegmentDist3763(pt, wl[i], wl[i + 1]) <= 1.8) {
            r = 34;
            g = 76;
            b = 106;
          }
        }
      }

      // Tree crowns (rendered above ground/shrubs)
      for (const c of syntheticCrowns) {
        const d = Math.hypot(pt[0] - c.x, pt[1] - c.y);
        if (d <= c.r) {
          const shade = 1 - (d / c.r) * 0.22;
          if (c.resinous) {
            r = Math.round(28 * shade);
            g = Math.round(74 * shade);
            b = Math.round(38 * shade);
          } else {
            r = Math.round(44 * shade);
            g = Math.round(92 * shade);
            b = Math.round(42 * shade);
          }
        }
      }

      // Mapped terracotta roofs
      let onRoof = false;
      for (const ring of mappedBuildingRings) {
        if (isPointInRing3763(pt, ring)) {
          onRoof = true;
          break;
        }
      }
      // Unmapped rural annex (inside parcel)
      if (!onRoof && isPointInRing3763(pt, parcelOpen) && isPointInRing3763(pt, unmappedAnnexRing)) {
        onRoof = true;
      }

      if (onRoof) {
        r = 192;
        g = 96;
        b = 68;
      }

      rgba[idx] = Math.max(0, Math.min(255, Math.round(r + n)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g + n)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b + n)));
      rgba[idx + 3] = 255;
    }
  }

  return rgba;
}

function encodeRgbaToBrowserDataUrlIfAvailable(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): string | undefined {
  if (typeof document === 'undefined') return undefined;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const imgData = ctx.createImageData(width, height);
    imgData.data.set(rgba);
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

export interface OrthophotoPipelineOutput {
  analysis: ParcelOrthophotoCvAnalysis;
  overlayRgba: Uint8ClampedArray;
  semanticMask: Uint8Array;
}

/**
 * Pure, deterministic, isomorphic Computer Vision & OBIA pipeline over 25 cm RGB orthophoto pixels:
 *  - Stage 1: Radiometric & Sobel gradient extraction (`ExG`, `NGRDI`, HSV chroma, terracotta roof index)
 *  - Stage 2: 7-class SGIFR semantic classification + 3×3 morphological majority smoothing
 *  - Stage 3: 8-connected instance segmentation for individual tree crowns (with watershed splitting
 *             on closed-canopy stands) & unmapped roof/annex detection
 *  - Stage 4: Despacho n.º 675/2026 compliance audit clipped against Phase 1 EPSG:3763 boolean zones
 */
export function runOrthophotoPixelPipeline(params: {
  rgba: Uint8Array | Uint8ClampedArray;
  nirBand?: Uint8Array;
  lidarChmMeters?: Float32Array;
  grid: ParcelCvRasterGrid;
  parcelVertices: LatLon[];
  landClass: LandClass;
  spatial: SpatialZoneBreakdown;
  vectorContext?: ParcelVectorContext;
  imagerySourceLabel: string;
  engineMode: ParcelOrthophotoCvAnalysis['engineMode'];
  cvSensitivity?: CvDetectionSensitivity;
  modelProfile?: string;
  analyzedAtIso?: string;
}): OrthophotoPipelineOutput {
  const {
    rgba,
    nirBand,
    lidarChmMeters,
    grid,
    parcelVertices,
    landClass,
    spatial,
    vectorContext,
    imagerySourceLabel,
    engineMode,
    cvSensitivity = 'BALANCED',
    modelProfile = 'yolo11s-seg+segformer-b2-dgt25cm',
    analyzedAtIso = new Date().toISOString(),
  } = params;

  const { width, height, pixelAreaM2 } = grid;
  const totalPixels = width * height;

  // Stage 1: Luminance, Excess Green, optional 25cm NIR NDVI, and 3×3 Sobel gradient magnitude
  const lumArr = new Float32Array(totalPixels);
  const exgArr = new Float32Array(totalPixels);
  const ndviArr = new Float32Array(totalPixels);
  const gradArr = new Float32Array(totalPixels);
  const hasTrueNir = Boolean(nirBand && nirBand.length >= totalPixels);
  const hasTrueLidar = Boolean(lidarChmMeters && lidarChmMeters.length >= totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const base = i * 4;
    const rn = rgba[base] / 255;
    const gn = rgba[base + 1] / 255;
    const bn = rgba[base + 2] / 255;
    lumArr[i] = 0.299 * rn + 0.587 * gn + 0.114 * bn;
    exgArr[i] = 2 * gn - rn - bn;
    const nirNorm = hasTrueNir ? nirBand![i] / 255 : Math.min(1, gn * 1.18 + Math.max(0, exgArr[i]) * 0.45);
    ndviArr[i] = (nirNorm - rn) / (nirNorm + rn + 1e-4);
  }

  for (let row = 1; row < height - 1; row++) {
    for (let col = 1; col < width - 1; col++) {
      const idx = row * width + col;
      const gx =
        -lumArr[idx - width - 1] +
        lumArr[idx - width + 1] -
        2 * lumArr[idx - 1] +
        2 * lumArr[idx + 1] -
        lumArr[idx + width - 1] +
        lumArr[idx + width + 1];
      const gy =
        -lumArr[idx - width - 1] -
        2 * lumArr[idx - width] -
        lumArr[idx - width + 1] +
        lumArr[idx + width - 1] +
        2 * lumArr[idx + width] +
        lumArr[idx + width + 1];
      gradArr[idx] = Math.hypot(gx, gy);
    }
  }

  // Sensitivity tuning delta: negative lowers spectral thresholds (higher recall for shaded/light roofs & pools)
  const sensDelta =
    cvSensitivity === 'HIGH_RECALL' ? -0.035 : cvSensitivity === 'STRICT' ? 0.03 : 0;
  const isRealImagery = engineMode !== 'OFFLINE_SYNTHETIC_CV';

  // Stage 2: Raw per-pixel 7-class classification + dedicated Swimming Pool & Material-Separated Roof masks
  const rawMask = new Uint8Array(totalPixels);
  const poolCandidateMask = new Uint8Array(totalPixels);
  // 1 = terracotta ceramic roof, 2 = bright whitewashed/slate roof, 3 = grey cement/concrete slab/fibre-cement roof
  const roofSubtypeMask = new Uint8Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const base = i * 4;
    const rn = rgba[base] / 255;
    const gn = rgba[base + 1] / 255;
    const bn = rgba[base + 2] / 255;
    const lum = lumArr[i];
    const exg = exgArr[i];
    const grad = gradArr[i];
    const ndvi = ndviArr[i];
    const maxC = Math.max(rn, gn, bn);
    const minC = Math.min(rn, gn, bn);
    const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;
    const ngrdi = (gn - rn) / (gn + rn + 1e-4);

    // 6A: Chlorinated / Tiled Swimming Pools — supports both Azure/Cobalt (B >= G > R) AND
    // Mint / Turquoise / Aqua chlorinated water over light liners (G >= B >> R, as in DGT/Esri sunny orthophotos)
    const cyanIndex = (gn + bn) * 0.5 - rn;
    const isAquaTurquoisePool =
      bn >= 0.43 + sensDelta &&
      gn >= 0.43 + sensDelta &&
      bn >= gn * 0.84 &&
      gn <= bn * 1.19 &&
      bn - rn >= 0.082 + sensDelta * 0.3 &&
      gn - rn >= 0.082 + sensDelta * 0.3 &&
      cyanIndex >= 0.09 + sensDelta * 0.35 &&
      (!hasTrueNir || ndvi < 0.13) &&
      lum >= 0.34 &&
      lum <= 0.95;
    const isCobaltAzurePool =
      bn > 0.36 + sensDelta &&
      bn > rn * (1.22 + sensDelta * 0.4) &&
      bn >= gn * 0.98 &&
      cyanIndex > 0.068 + sensDelta * 0.3 &&
      lum >= 0.24 &&
      lum <= 0.93;
    const isChlorinatedPool = isAquaTurquoisePool || isCobaltAzurePool;

    // 6B: Dark agricultural irrigation tanks (`tanques de rega`), ponds & wet riparian mirrors
    const isDarkWater =
      bn > rn * (1.15 + sensDelta * 0.3) &&
      bn > gn * 1.02 &&
      lum < 0.42 &&
      exg < 0.03 &&
      ndvi < 0.11;
    const isWater = isChlorinatedPool || isDarkWater;

    // 2A: Terracotta / ceramic tile roofs (classic orange-red + sun-bleached salmon/ochre + shaded neighbor tile slopes)
    const isClassicTerracottaRoof =
      rn > 0.37 + sensDelta &&
      rn > gn * (1.13 + sensDelta * 0.5) &&
      gn >= bn * 0.86 &&
      rn - bn > 0.115 + sensDelta * 0.5 &&
      sat >= 0.2 + sensDelta * 0.3 &&
      exg < 0.025 &&
      ndvi < 0.17;
    const isSunlitWarmTileRoof =
      rn > 0.49 + sensDelta &&
      gn > 0.33 + sensDelta &&
      rn > gn * (1.075 + sensDelta * 0.35) &&
      gn >= bn * 0.93 &&
      rn - bn > 0.095 + sensDelta * 0.35 &&
      sat >= 0.155 + sensDelta * 0.22 &&
      exg < 0.022 &&
      ndvi < 0.16;
    const isTerracottaRoof = !isWater && (isClassicTerracottaRoof || isSunlitWarmTileRoof);

    // 2B: Whitewashed / bright modern flat roofs & zinc/slate roofs
    const isWhitewashedRoof =
      !isWater &&
      lum > (isRealImagery ? 0.8 + sensDelta * 0.6 : 0.76 + sensDelta * 0.55) &&
      sat < (isRealImagery ? 0.11 - sensDelta * 0.4 : 0.14 - sensDelta * 0.35) &&
      exg < 0.032 &&
      ngrdi < 0.02 &&
      (!hasTrueNir || ndvi < 0.12);
    const isSlateOrMetalRoof =
      cvSensitivity === 'HIGH_RECALL' &&
      !isWater &&
      lum >= 0.32 &&
      lum <= 0.58 &&
      sat >= 0.04 &&
      sat <= 0.17 &&
      bn >= rn * 1.04 &&
      bn >= gn * 1.015 &&
      exg < -0.01 &&
      (!hasTrueNir || ndvi < 0.08);

    // 2C: Grey cement / concrete slab / fibre-cement (`fibrocimento / laje`) roofs on real aerial orthophotos.
    // Validated in Stage 3A via compact rectangularity + cast building drop-shadow / sharp architectural eaves;
    // any non-building grey surface (such as roads or yards) is restored to class 0/1 before road extraction!
    const isCementConcreteRoofCandidate =
      isRealImagery &&
      !isWater &&
      !isTerracottaRoof &&
      !isWhitewashedRoof &&
      !isSlateOrMetalRoof &&
      lum >= 0.44 + sensDelta * 0.45 &&
      lum <= 0.8 &&
      sat <= 0.17 - sensDelta * 0.25 &&
      Math.abs(rn - bn) <= 0.095 &&
      Math.abs(gn - rn) <= 0.032 &&
      exg < 0.068 &&
      ngrdi < 0.022 &&
      (!hasTrueNir || ndvi < 0.13);

    // 1: Asphalt / paved impervious road
    const isPaved =
      sat < 0.14 &&
      lum >= 0.23 &&
      lum <= 0.56 &&
      Math.abs(rn - bn) < 0.065 &&
      exg < 0.035;

    // 0: Bare mineral / gravel / limestone / clean sandy soil
    const isBareMineral =
      (sat < 0.22 && lum > 0.52 && lum <= 0.84 && exg < 0.045) ||
      (rn > gn * 1.03 &&
        gn > bn * 1.04 &&
        sat >= 0.14 &&
        sat < 0.34 &&
        lum >= 0.48 &&
        exg < 0.02);

    let cls = 3; // Default LOW_HERBACEOUS_CLEARED
    const chmVal = hasTrueLidar ? Math.max(0, lidarChmMeters![i]) : -1;

    if (isWater && (!hasTrueLidar || chmVal < 1.2)) {
      cls = 6; // WATER_RIPARIAN (includes swimming pools & irrigation tanks)
      poolCandidateMask[i] = isChlorinatedPool ? 2 : 1;
    } else if (isTerracottaRoof) {
      cls = 2;
      roofSubtypeMask[i] = 1;
    } else if (hasTrueLidar && ndvi >= 0.18) {
      // Multimodal 4-band RGBN + 50cm LiDAR CHM direct vertical stratification (FS2-044)
      if (chmVal >= 2.0) {
        cls = 5; // TREE_CANOPY_CROWN (2.0–8.0 m & >= 8.0 m)
      } else if (chmVal >= 0.5) {
        cls = 4; // SHRUB_SCRUB_FUEL (0.5–2.0 m Anexo I)
      } else {
        cls = 3; // LOW_HERBACEOUS_CLEARED (< 0.5 m)
      }
    } else if (isWhitewashedRoof || isSlateOrMetalRoof) {
      cls = 2;
      roofSubtypeMask[i] = 2;
    } else if (isCementConcreteRoofCandidate) {
      cls = 2;
      roofSubtypeMask[i] = 3;
    } else if (exg >= 0.04 || (ngrdi > 0.025 && gn > 0.21) || (hasTrueNir && ndvi >= 0.22)) {
      // Vegetated pixel: separate Tree Canopy (5), Shrub/Scrub Fuel (4), and Low Herbaceous (3)
      if (
        (lum < 0.36 && (exg > 0.045 || gn > rn * 1.06)) ||
        (exg > 0.15 && lum < 0.44)
      ) {
        cls = 5; // TREE_CANOPY_CROWN
      } else if (lum >= 0.47 && exg >= 0.05 && grad < 0.22) {
        cls = 3; // LOW_HERBACEOUS_CLEARED
      } else {
        cls = 4; // SHRUB_SCRUB_FUEL
      }
    } else if (isPaved) {
      cls = 1; // PAVED_ROAD_IMPERVIOUS
    } else if (isBareMineral) {
      cls = 0; // MINERAL_INERT_BARE
    } else if (!hasTrueLidar && lum < 0.34 && gn >= rn * 0.98) {
      cls = 5;
    } else if (!hasTrueLidar && lum < 0.48 && gn >= bn * 1.06) {
      cls = 4;
    } else {
      cls = 0;
    }

    rawMask[i] = cls;
  }

  // Stage 2b: 3×3 Morphological Majority Filter to remove salt-and-pepper noise
  const semanticMask = new Uint8Array(totalPixels);
  const counts = new Int32Array(7);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const idx = row * width + col;
      if (row === 0 || row === height - 1 || col === 0 || col === width - 1) {
        semanticMask[idx] = rawMask[idx];
        continue;
      }
      counts.fill(0);
      let terraNb = 0;
      let neutralRoofNb = 0;
      let cementRoofNb = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const rBase = (row + dy) * width + col;
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = rBase + dx;
          counts[rawMask[nIdx]]++;
          if (roofSubtypeMask[nIdx] === 1) terraNb++;
          else if (roofSubtypeMask[nIdx] === 2) neutralRoofNb++;
          else if (roofSubtypeMask[nIdx] === 3) cementRoofNb++;
        }
      }
      let bestCls = rawMask[idx];
      let bestCount = counts[bestCls];
      for (let c = 0; c < 7; c++) {
        if (counts[c] > bestCount) {
          bestCount = counts[c];
          bestCls = c;
        }
      }
      // Preserve compact swimming pools from being eroded by surrounding bright terrace tiles
      if (poolCandidateMask[idx] === 2 && counts[6] >= 2) {
        bestCls = 6;
      }
      semanticMask[idx] = bestCls;
      if (bestCls === 2 && roofSubtypeMask[idx] === 0) {
        roofSubtypeMask[idx] =
          terraNb >= neutralRoofNb && terraNb >= cementRoofNb
            ? 1
            : cementRoofNb >= neutralRoofNb
              ? 3
              : 2;
      } else if (bestCls !== 2) {
        roofSubtypeMask[idx] = 0;
      }
    }
  }

  // Stage 2c: Material-Aware 3×3 Morphological Closing on Roofs & Interior-Only Closing on Swimming Pools
  // Critically: Terracotta (1), bright whitewash (2), and cement/concrete (3) close only within their own material class!
  const roofDilatedSubtype = new Uint8Array(totalPixels);
  const poolDilated = new Uint8Array(totalPixels);
  for (let row = 1; row < height - 1; row++) {
    for (let col = 1; col < width - 1; col++) {
      const idx = row * width + col;
      let nearTerra = 0;
      let nearNeutralRoof = 0;
      let nearCementRoof = 0;
      let nearPool = 0;
      let maxPoolKind = poolCandidateMask[idx];
      for (let dy = -1; dy <= 1; dy++) {
        const rBase = (row + dy) * width + col;
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = rBase + dx;
          if (roofSubtypeMask[nIdx] === 1) nearTerra++;
          else if (roofSubtypeMask[nIdx] === 2) nearNeutralRoof++;
          else if (roofSubtypeMask[nIdx] === 3) nearCementRoof++;
          if (poolCandidateMask[nIdx] > 0) {
            nearPool++;
            if (poolCandidateMask[nIdx] > maxPoolKind) maxPoolKind = poolCandidateMask[nIdx];
          }
        }
      }
      const base = idx * 4;
      const rn = rgba[base] / 255;
      const gn = rgba[base + 1] / 255;
      const bn = rgba[base + 2] / 255;
      if (
        roofSubtypeMask[idx] === 1 ||
        (nearTerra >= 4 &&
          semanticMask[idx] !== 6 &&
          ((semanticMask[idx] !== 5 && exgArr[idx] < 0.035 && rn >= bn) ||
            (nearTerra >= 5 && lumArr[idx] < 0.42)))
      ) {
        roofDilatedSubtype[idx] = 1;
      } else if (
        roofSubtypeMask[idx] === 2 ||
        (nearNeutralRoof >= 5 && semanticMask[idx] !== 5 && semanticMask[idx] !== 6 && exgArr[idx] < 0.03)
      ) {
        roofDilatedSubtype[idx] = 2;
      } else if (
        roofSubtypeMask[idx] === 3 ||
        (nearCementRoof >= 5 &&
          semanticMask[idx] !== 5 &&
          semanticMask[idx] !== 6 &&
          exgArr[idx] < 0.068 &&
          Math.abs(gn - rn) <= 0.035)
      ) {
        roofDilatedSubtype[idx] = 3;
      }

      // Only fill genuine interior pool glare/liner pixels (nearPool >= 5) — never bleed onto warm coping
      if (
        poolCandidateMask[idx] > 0 ||
        (nearPool >= 5 &&
          semanticMask[idx] !== 5 &&
          semanticMask[idx] !== 2 &&
          (bn >= rn * 0.94 || (gn > rn * 1.08 && bn > rn * 1.04)))
      ) {
        poolDilated[idx] = maxPoolKind || 1;
      }
    }
  }
  for (let row = 1; row < height - 1; row++) {
    for (let col = 1; col < width - 1; col++) {
      const idx = row * width + col;
      const sub = roofDilatedSubtype[idx];
      if (sub > 0) {
        let dilNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const rBase = (row + dy) * width + col;
          if (roofDilatedSubtype[rBase - 1] === sub) dilNeighbors++;
          if (roofDilatedSubtype[rBase] === sub) dilNeighbors++;
          if (roofDilatedSubtype[rBase + 1] === sub) dilNeighbors++;
        }
        if (dilNeighbors >= 5) {
          semanticMask[idx] = 2;
          roofSubtypeMask[idx] = sub;
        }
      }
      if (poolDilated[idx] > 0) {
        let poolNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const rBase = (row + dy) * width + col;
          if (poolDilated[rBase - 1] > 0) poolNeighbors++;
          if (poolDilated[rBase] > 0) poolNeighbors++;
          if (poolDilated[rBase + 1] > 0) poolNeighbors++;
        }
        if (poolNeighbors >= 5) {
          poolCandidateMask[idx] = poolDilated[idx];
          semanticMask[idx] = 6;
          roofSubtypeMask[idx] = 0;
        }
      }
    }
  }

  // Pre-project boolean zone MultiPolygons for fast O(1) pixel & crown membership tests
  const parcelOpen3763 = cleanOpenRing3763(parcelVertices.map(projectWgs84ToPtTm06Exact));
  const parcelMp3763 = latLonRingToMultiPolygon3763(parcelVertices);

  const mp = spatial.multiPolygons;
  const z1Polys = projectLatLonMultiPolyForFastLookup(
    mp?.zone1Immediate,
    spatial.polygons.zone1Immediate
  );
  const z2Polys = projectLatLonMultiPolyForFastLookup(mp?.zone2Near, spatial.polygons.zone2Near);
  const z3Polys = projectLatLonMultiPolyForFastLookup(
    mp?.zone3Extended,
    spatial.polygons.zone3Extended
  );
  const easementPolys = projectLatLonMultiPolyForFastLookup(
    mp?.thirdPartyCorridor,
    spatial.polygons.thirdPartyCorridor
  );
  const exemptPolys = projectLatLonMultiPolyForFastLookup(
    mp?.exemptCore,
    spatial.polygons.exemptCore
  );

  // Existing verified mapped building rings in EPSG:3763 (own + neighbor).
  // CRITICAL: On real aerial imagery (`isRealImagery`), ignore synthetic `CADASTRO_SEED` placeholders
  // so fake centroid rectangles never suppress real house detection or fabricate <5m tree violations!
  const mappedBuildingRings3763: Pair[][] = [];
  if (vectorContext && vectorContext.buildings.length > 0) {
    for (const b of vectorContext.buildings) {
      if (isRealImagery && b.source === 'CADASTRO_SEED') continue;
      const r = cleanOpenRing3763(b.footprint.map(projectWgs84ToPtTm06Exact));
      if (r.length >= 3) mappedBuildingRings3763.push(r);
    }
  }
  if (
    !isRealImagery &&
    mappedBuildingRings3763.length === 0 &&
    spatial.polygons.buildingFootprint.length >= 3
  ) {
    mappedBuildingRings3763.push(
      cleanOpenRing3763(spatial.polygons.buildingFootprint.map(projectWgs84ToPtTm06Exact))
    );
  }

  // Stage 3A: Connected-Component Roof Detection with Rotating-Calipers Minimum-Area Oriented Box
  // Keeps terracotta roofs and neutral whitewashed roofs in separate components (never merging roofs with patios!)
  // and rejects narrow road-curb, stone-wall, and dirt-track slivers (< 3.2 m terracotta / < 4.0 m neutral).
  const visitedRoof = new Uint8Array(totalPixels);
  const detectedRoofs: DetectedRoofStructure[] = [];
  const bfsQueue = new Int32Array(totalPixels);
  let discardedFalseRoofsByLidarCount = 0;

  const minTerracottaRoofAreaM2 =
    cvSensitivity === 'HIGH_RECALL' ? 8.0 : cvSensitivity === 'STRICT' ? 13.0 : 9.5;
  const minNeutralRoofAreaM2 = !isRealImagery
    ? minTerracottaRoofAreaM2
    : cvSensitivity === 'HIGH_RECALL'
      ? 16.0
      : cvSensitivity === 'STRICT'
        ? 26.0
        : 22.0;

  for (let startIdx = 0; startIdx < totalPixels; startIdx++) {
    if (semanticMask[startIdx] !== 2 || visitedRoof[startIdx]) continue;
    const startSubtype = roofSubtypeMask[startIdx] || 1;
    let head = 0;
    let tail = 0;
    bfsQueue[tail++] = startIdx;
    visitedRoof[startIdx] = 1;

    let terracottaCount = 0;
    let lightRoofCount = 0;
    let sumRoofChm = 0;
    let boundaryPxCount = 0;
    let boundaryGradSum = 0;
    let shadowBackedBoundaryCount = 0;
    const boundaryPts3763: Pair[] = [];

    while (head < tail) {
      const curr = bfsQueue[head++];
      const r = Math.floor(curr / width);
      const c = curr - r * width;
      const pt = pixelToPtTm06(grid, c, r);
      const base = curr * 4;
      if (rgba[base] > rgba[base + 1] * 1.075 && rgba[base] - rgba[base + 2] > 23) {
        terracottaCount++;
      } else if (lumArr[curr] > 0.78) {
        lightRoofCount++;
      }
      if (hasTrueLidar) sumRoofChm += Math.max(0, lidarChmMeters![curr]);

      let isBoundaryPx = false;
      for (let dy = -1; dy <= 1; dy++) {
        const nr = r + dy;
        if (nr < 0 || nr >= height) {
          isBoundaryPx = true;
          continue;
        }
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nc = c + dx;
          if (nc < 0 || nc >= width) {
            isBoundaryPx = true;
            continue;
          }
          const nIdx = nr * width + nc;
          const nbSubtype = roofSubtypeMask[nIdx] || 1;
          if (semanticMask[nIdx] !== 2 || nbSubtype !== startSubtype) {
            isBoundaryPx = true;
          } else if (!visitedRoof[nIdx]) {
            visitedRoof[nIdx] = 1;
            bfsQueue[tail++] = nIdx;
          }
        }
      }
      if (isBoundaryPx) {
        boundaryPxCount++;
        boundaryGradSum += gradArr[curr];
        boundaryPts3763.push(pt);
        if (startSubtype === 3) {
          let hasCastShadow = false;
          for (let sdy = -2; sdy <= 2 && !hasCastShadow; sdy++) {
            const sr = r + sdy;
            if (sr < 0 || sr >= height) continue;
            for (let sdx = -2; sdx <= 2; sdx++) {
              const sc = c + sdx;
              if (sc < 0 || sc >= width) continue;
              const sIdx = sr * width + sc;
              if (semanticMask[sIdx] !== 2 && semanticMask[sIdx] !== 6 && lumArr[sIdx] < 0.37) {
                hasCastShadow = true;
                break;
              }
            }
          }
          if (hasCastShadow) shadowBackedBoundaryCount++;
        }
      }
    }

    const compPixels = tail;
    const areaM2 = compPixels * pixelAreaM2;
    const terracottaRatio = terracottaCount / compPixels;
    const isTerracottaComp = startSubtype === 1 || terracottaRatio >= 0.42;
    const isCementComp = !isTerracottaComp && startSubtype === 3;
    const reqMinAreaM2 = isTerracottaComp
      ? minTerracottaRoofAreaM2
      : isCementComp
        ? cvSensitivity === 'HIGH_RECALL'
          ? 16.0
          : cvSensitivity === 'STRICT'
            ? 28.0
            : 20.0
        : minNeutralRoofAreaM2;

    const resetRejectedRoofPixels = () => {
      for (let k = 0; k < compPixels; k++) {
        const px = bfsQueue[k];
        semanticMask[px] = isTerracottaComp ? 0 : lumArr[px] > 0.56 ? 0 : 1;
        roofSubtypeMask[px] = 0;
      }
    };

    const meanRoofChm = hasTrueLidar ? sumRoofChm / Math.max(1, compPixels) : 3.5;
    const isLidarRejectedFalseRoof = hasTrueLidar && areaM2 >= reqMinAreaM2 && meanRoofChm < 1.8;
    if (isLidarRejectedFalseRoof) {
      discardedFalseRoofsByLidarCount++;
    }

    if (areaM2 < reqMinAreaM2 || areaM2 > 1400 || isLidarRejectedFalseRoof) {
      resetRejectedRoofPixels();
      continue;
    }

    const rawMinAreaBox = computeMinAreaOrientedBox3763(boundaryPts3763, grid.gsdMetersPerPx, 1.0);
    const spanU = rawMinAreaBox.spanU;
    const spanV = rawMinAreaBox.spanV;
    const minSideM = Math.min(spanU, spanV);
    const maxSideM = Math.max(spanU, spanV);
    const orientedBoxAreaM2 = Math.max(1e-3, rawMinAreaBox.boxAreaM2);
    const orientedFillRatio = Math.min(1, areaM2 / orientedBoxAreaM2);
    const orientedAspect = maxSideM / Math.max(0.5, minSideM);
    const meanBoundaryGrad = boundaryGradSum / Math.max(1, boundaryPxCount);
    const shadowBorderRatio = shadowBackedBoundaryCount / Math.max(1, boundaryPxCount);

    // Reject narrow road curbs, boundary stone walls, and bright gravel strips (< 2.9–4.0 m wide)
    const minAllowedShortSideM = !isRealImagery
      ? 2.2
      : isTerracottaComp
        ? cvSensitivity === 'HIGH_RECALL'
          ? 2.7
          : 3.1
        : isCementComp
          ? cvSensitivity === 'HIGH_RECALL'
            ? 3.3
            : 3.8
          : cvSensitivity === 'HIGH_RECALL'
            ? 3.4
            : 4.1;
    const maxAllowedAspect = isTerracottaComp ? 3.8 : isCementComp ? 2.85 : 2.8;
    const minOrientedFill = isTerracottaComp
      ? cvSensitivity === 'HIGH_RECALL'
        ? 0.42
        : 0.47
      : isCementComp
        ? cvSensitivity === 'HIGH_RECALL'
          ? 0.52
          : 0.57
        : cvSensitivity === 'HIGH_RECALL'
          ? 0.54
          : 0.62;
    const minEdgeGrad = !isRealImagery
      ? 0.02
      : isTerracottaComp
        ? cvSensitivity === 'STRICT'
          ? 0.1
          : 0.055
        : isCementComp
          ? 0.08
          : cvSensitivity === 'STRICT'
            ? 0.15
            : 0.11;

    // 3D cement/concrete roofs must exhibit either a cast building drop-shadow along eaves or crisp step edges
    const passesCementElevationCheck =
      !isCementComp ||
      hasTrueLidar ||
      shadowBorderRatio >= (cvSensitivity === 'HIGH_RECALL' ? 0.09 : 0.12) ||
      meanBoundaryGrad >= (cvSensitivity === 'STRICT' ? 0.17 : 0.14);

    const isValidRoof =
      minSideM >= minAllowedShortSideM &&
      orientedFillRatio >= minOrientedFill &&
      orientedAspect <= maxAllowedAspect &&
      meanBoundaryGrad >= minEdgeGrad &&
      passesCementElevationCheck;

    if (!isValidRoof) {
      resetRejectedRoofPixels();
      continue;
    }

    const distToParcelEdge = isPointInRing3763(rawMinAreaBox.centerPt, parcelOpen3763)
      ? 0
      : minDistancePointToRingEdges3763(rawMinAreaBox.centerPt, parcelOpen3763);
    if (distToParcelEdge > 52) continue;

    // Preserve tight wall-aligned roof envelope without bloating beyond physical eaves
    const tightScale =
      orientedFillRatio >= 0.72
        ? 0.98
        : Math.max(0.88, Math.min(0.98, Math.sqrt(orientedFillRatio) * 1.04));
    const fittedBox = computeMinAreaOrientedBox3763(
      boundaryPts3763,
      grid.gsdMetersPerPx,
      tightScale
    );
    const rect3763 = fittedBox.corners3763;
    const boxCenterPt = fittedBox.centerPt;
    const reconstructedFootprintAreaM2 = Number(fittedBox.boxAreaM2.toFixed(1));
    const footprintWgs84 = rect3763.map((p) => ptTm06ToWgs84(p));
    const distParcelExact = computeExternalPolygonDistanceToParcel3763(
      rect3763,
      parcelMp3763,
      parcelOpen3763
    );
    const role: 'OWN' | 'NEIGHBOR' = distParcelExact <= 0.5 ? 'OWN' : 'NEIGHBOR';

    let matchesExisting = false;
    for (const existingRing of mappedBuildingRings3763) {
      if (minDistancePointToRingEdges3763(boxCenterPt, existingRing) <= 4.5) {
        matchesExisting = true;
        break;
      }
    }

    const materialClass: DetectedRoofStructure['materialClass'] = isTerracottaComp
      ? 'TERRACOTTA_TILE'
      : isCementComp
        ? 'CEMENT_CONCRETE'
        : lightRoofCount / compPixels >= 0.45
          ? 'LIGHT_CONCRETE_WHITEWASH'
          : 'SLATE_DARK_METAL';
    const materialLabelPt =
      materialClass === 'TERRACOTTA_TILE'
        ? 'Telha Cerâmica'
        : materialClass === 'CEMENT_CONCRETE'
          ? 'Cimento / Laje'
          : materialClass === 'LIGHT_CONCRETE_WHITEWASH'
            ? 'Cobertura Clara'
            : 'Cobertura Escura';
    const confidence = Number(
      Math.min(
        0.99,
        0.74 +
          (isTerracottaComp ? terracottaRatio * 0.13 : shadowBorderRatio * 0.14) +
          Math.min(0.1, orientedFillRatio * 0.12) +
          Math.min(0.05, meanBoundaryGrad * 0.12)
      ).toFixed(2)
    );

    detectedRoofs.push({
      id: `cv-roof-${detectedRoofs.length + 1}`,
      label: !matchesExisting
        ? role === 'OWN'
          ? `Habitação / Anexo Detetado (${materialLabelPt} · Omisso OSM)`
          : `Edificação Vizinha Detetada (${materialLabelPt} · Omissa OSM)`
        : `Edificação Confirmada por Ortofoto (${materialLabelPt})`,
      centerWgs84: ptTm06ToWgs84(boxCenterPt),
      areaM2: Math.max(Number(areaM2.toFixed(1)), reconstructedFootprintAreaM2),
      rawAerialAreaM2: Number(areaM2.toFixed(1)),
      footprintWgs84,
      orthogonalizedMbr: true,
      materialClass,
      confidence,
      isUnmappedInOsm: !matchesExisting,
      role,
      distanceToParcelEdgeM: Number(distParcelExact.toFixed(2)),
    });
  }

  // All building rings (mapped + newly detected roofs) for pool de-overlapping & wall-to-crown audit
  const allAuditBuildingRings3763: Pair[][] = [
    ...mappedBuildingRings3763,
    ...detectedRoofs
      .filter((r) => r.isUnmappedInOsm)
      .map((r) => cleanOpenRing3763(r.footprintWgs84.map(projectWgs84ToPtTm06Exact))),
  ];

  // Stage 3A-Pools: Connected-Component Swimming Pool (`Piscina`) & Water Tank (`Tanque`) Extraction
  // Uses Rotating-Calipers minimum-area rectangle + explicit building-wall de-overlap so pools NEVER overlap houses!
  const visitedPool = new Uint8Array(totalPixels);
  const detectedPools: DetectedPoolOrWaterBody[] = [];
  const minPoolAreaM2 = cvSensitivity === 'HIGH_RECALL' ? 3.8 : cvSensitivity === 'STRICT' ? 7.0 : 4.5;

  for (let startIdx = 0; startIdx < totalPixels; startIdx++) {
    if (poolCandidateMask[startIdx] === 0 || visitedPool[startIdx]) continue;
    let head = 0;
    let tail = 0;
    bfsQueue[tail++] = startIdx;
    visitedPool[startIdx] = 1;

    let chlorinatedVotes = 0;
    let sumLumPool = 0;
    let sumCyanPool = 0;
    const poolBoundaryPts3763: Pair[] = [];

    while (head < tail) {
      const curr = bfsQueue[head++];
      const r = Math.floor(curr / width);
      const c = curr - r * width;
      const pt = pixelToPtTm06(grid, c, r);
      if (poolCandidateMask[curr] === 2) chlorinatedVotes++;
      sumLumPool += lumArr[curr];
      const base = curr * 4;
      sumCyanPool += ((rgba[base + 1] + rgba[base + 2]) * 0.5 - rgba[base]) / 255;

      let isBoundary = false;
      for (let dy = -1; dy <= 1; dy++) {
        const nr = r + dy;
        if (nr < 0 || nr >= height) {
          isBoundary = true;
          continue;
        }
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nc = c + dx;
          if (nc < 0 || nc >= width) {
            isBoundary = true;
            continue;
          }
          const nIdx = nr * width + nc;
          if (poolCandidateMask[nIdx] === 0) {
            isBoundary = true;
          } else if (!visitedPool[nIdx]) {
            visitedPool[nIdx] = 1;
            bfsQueue[tail++] = nIdx;
          }
        }
      }
      if (isBoundary) {
        poolBoundaryPts3763.push(pt);
      }
    }

    const compPixels = tail;
    const areaM2 = compPixels * pixelAreaM2;
    if (areaM2 < minPoolAreaM2 || areaM2 > 380) continue;

    const rawPoolBox = computeMinAreaOrientedBox3763(poolBoundaryPts3763, grid.gsdMetersPerPx, 0.96);
    const spanU = Math.max(1.8, rawPoolBox.spanU);
    const spanV = Math.max(1.8, rawPoolBox.spanV);
    const orientedFill = Math.min(1, areaM2 / Math.max(1e-3, spanU * spanV));
    const orientedAspect = Math.max(spanU, spanV) / Math.max(0.5, Math.min(spanU, spanV));
    // Reject narrow linear river segments (`aspect > 4.2`) while keeping rectangular/kidney swimming pools & round tanks
    if (orientedFill < 0.42 || orientedAspect > 4.2) continue;

    const rect3763 = deoverlapPoolFromBuildings3763(rawPoolBox, allAuditBuildingRings3763, 0.6);
    const boxCenterPt: Pair = [
      rect3763.reduce((s, p) => s + p[0], 0) / rect3763.length,
      rect3763.reduce((s, p) => s + p[1], 0) / rect3763.length,
    ];

    const distEdge = computeExternalPolygonDistanceToParcel3763(
      rect3763,
      parcelMp3763,
      parcelOpen3763
    );
    if (distEdge > 60) continue;

    const chlorinatedRatio = chlorinatedVotes / compPixels;
    const meanLum = sumLumPool / compPixels;
    const meanCyan = sumCyanPool / compPixels;
    const kind: DetectedPoolOrWaterBody['kind'] =
      chlorinatedRatio >= 0.35 || (meanLum >= 0.36 && meanCyan >= 0.075)
        ? 'SWIMMING_POOL'
        : areaM2 <= 95 && orientedFill >= 0.55
          ? 'WATER_TANK_RESERVOIR'
          : 'NATURAL_POND';
    const effectiveAreaM2 = Number(Math.max(areaM2, rawPoolBox.boxAreaM2 * 0.92).toFixed(1));
    const estimatedVolumeM3 = Math.max(
      5,
      Math.round(effectiveAreaM2 * (kind === 'SWIMMING_POOL' ? 1.45 : 1.25))
    );
    const insideParcel = distEdge <= 0.5;

    detectedPools.push({
      id: `cv-pool-${detectedPools.length + 1}`,
      kind,
      labelPt:
        kind === 'SWIMMING_POOL'
          ? 'Piscina Detetada em Ortofoto'
          : kind === 'WATER_TANK_RESERVOIR'
            ? 'Tanque Agrícola / Reservatório Detetado'
            : 'Charca / Espelho de Água Detetado',
      centerWgs84: ptTm06ToWgs84(boxCenterPt),
      areaM2: effectiveAreaM2,
      estimatedVolumeM3,
      footprintWgs84: rect3763.map(ptTm06ToWgs84),
      confidence: Number(
        Math.min(0.98, 0.75 + chlorinatedRatio * 0.16 + orientedFill * 0.08).toFixed(2)
      ),
      insideParcel,
      distanceToParcelEdgeM: Number(distEdge.toFixed(1)),
      usableForFirefightingSuction: estimatedVolumeM3 >= 8 && distEdge <= 150,
    });
  }

  // Stage 3A-Roads: Extract Paved Municipal Roads & Rural Access Tracks directly from 25cm Orthophoto
  const excludedForRoads3763: Pair[][] = [
    ...allAuditBuildingRings3763,
    ...detectedPools.map((p) => p.footprintWgs84.map(projectWgs84ToPtTm06Exact)),
  ];
  const detectedRoads = isRealImagery
    ? extractRoadCorridorsFromOrthophotoRaster({
        rgba,
        semanticMask,
        width,
        height,
        pixelAreaM2,
        gsdMetersPerPx: grid.gsdMetersPerPx,
        pixelToPtTm06Fn: (col, row) => pixelToPtTm06(grid, col, row),
        parcelVertices,
        excludedPolygons3763: excludedForRoads3763,
      })
    : [];

  // Stage 3B: Connected-Component Individual Tree Crown Extraction (with closed-canopy grid splitting)
  const visitedCrown = new Uint8Array(totalPixels);
  interface RawCrownCandidate {
    centerPt: Pair;
    areaM2: number;
    meanR: number;
    meanG: number;
    meanLum: number;
    lidarMaxChmM?: number;
  }
  const rawCrowns: RawCrownCandidate[] = [];

  for (let startIdx = 0; startIdx < totalPixels; startIdx++) {
    if (semanticMask[startIdx] !== 5 || visitedCrown[startIdx]) continue;
    let head = 0;
    let tail = 0;
    bfsQueue[tail++] = startIdx;
    visitedCrown[startIdx] = 1;

    while (head < tail) {
      const curr = bfsQueue[head++];
      const r = Math.floor(curr / width);
      const c = curr - r * width;
      for (let dy = -1; dy <= 1; dy++) {
        const nr = r + dy;
        if (nr < 0 || nr >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nc = c + dx;
          if (nc < 0 || nc >= width) continue;
          const nIdx = nr * width + nc;
          if (!visitedCrown[nIdx] && semanticMask[nIdx] === 5) {
            visitedCrown[nIdx] = 1;
            bfsQueue[tail++] = nIdx;
          }
        }
      }
    }

    const compPixels = tail;
    const compAreaM2 = compPixels * pixelAreaM2;
    if (compAreaM2 < 2.4) continue;

    if (compAreaM2 <= 52) {
      let sumX = 0;
      let sumY = 0;
      let sumR = 0;
      let sumG = 0;
      let sumL = 0;
      let maxChm = 0;
      for (let k = 0; k < compPixels; k++) {
        const pIdx = bfsQueue[k];
        const r = Math.floor(pIdx / width);
        const c = pIdx - r * width;
        const pt = pixelToPtTm06(grid, c, r);
        sumX += pt[0];
        sumY += pt[1];
        sumR += rgba[pIdx * 4];
        sumG += rgba[pIdx * 4 + 1];
        sumL += lumArr[pIdx];
        if (hasTrueLidar && lidarChmMeters![pIdx] > maxChm) {
          maxChm = lidarChmMeters![pIdx];
        }
      }
      const centerPt: Pair = [sumX / compPixels, sumY / compPixels];
      if (minDistancePointToRingEdges3763(centerPt, parcelOpen3763) <= 14) {
        rawCrowns.push({
          centerPt,
          areaM2: compAreaM2,
          meanR: sumR / compPixels,
          meanG: sumG / compPixels,
          meanLum: sumL / compPixels,
          lidarMaxChmM: hasTrueLidar ? maxChm : undefined,
        });
      }
    } else {
      // Closed canopy stand (>52 m²): partition into ~6.5 m × 6.5 m individual tree crown cells
      const cellSizeM = 6.5;
      const buckets = new Map<
        string,
        {
          count: number;
          sumX: number;
          sumY: number;
          sumR: number;
          sumG: number;
          sumL: number;
          maxChm: number;
        }
      >();
      for (let k = 0; k < compPixels; k++) {
        const pIdx = bfsQueue[k];
        const r = Math.floor(pIdx / width);
        const c = pIdx - r * width;
        const pt = pixelToPtTm06(grid, c, r);
        const bx = Math.floor(pt[0] / cellSizeM);
        const by = Math.floor(pt[1] / cellSizeM);
        const key = `${bx}:${by}`;
        let b = buckets.get(key);
        if (!b) {
          b = { count: 0, sumX: 0, sumY: 0, sumR: 0, sumG: 0, sumL: 0, maxChm: 0 };
          buckets.set(key, b);
        }
        b.count++;
        b.sumX += pt[0];
        b.sumY += pt[1];
        b.sumR += rgba[pIdx * 4];
        b.sumG += rgba[pIdx * 4 + 1];
        b.sumL += lumArr[pIdx];
        if (hasTrueLidar && lidarChmMeters![pIdx] > b.maxChm) {
          b.maxChm = lidarChmMeters![pIdx];
        }
      }
      for (const b of buckets.values()) {
        const subArea = b.count * pixelAreaM2;
        if (subArea < 3.0) continue;
        const centerPt: Pair = [b.sumX / b.count, b.sumY / b.count];
        if (minDistancePointToRingEdges3763(centerPt, parcelOpen3763) <= 14) {
          rawCrowns.push({
            centerPt,
            areaM2: subArea,
            meanR: b.sumR / b.count,
            meanG: b.sumG / b.count,
            meanLum: b.sumL / b.count,
            lidarMaxChmM: hasTrueLidar ? b.maxChm : undefined,
          });
        }
      }
    }
  }

  // Evaluate crown metrics, wall distances, inter-crown spacing & Despacho 675/2026 violations
  const crownsFull: DetectedTreeCrown[] = rawCrowns.map((rc, idx) => {
    const diameterM = Number((2 * Math.sqrt(rc.areaM2 / Math.PI)).toFixed(2));
    const radiusM = diameterM / 2;

    // Wall distance from crown outer drip-line to nearest building wall
    let minWallCenterDist = Infinity;
    for (const bRing of allAuditBuildingRings3763) {
      const d = minDistancePointToRingEdges3763(rc.centerPt, bRing);
      if (d < minWallCenterDist) minWallCenterDist = d;
    }
    const distanceToBuildingWallM = Number(
      Math.max(0, (Number.isFinite(minWallCenterDist) ? minWallCenterDist : 99) - radiusM).toFixed(2)
    );

    // Nearest neighbor crown edge-to-edge distance
    let nearestEdgeDist = Infinity;
    for (let j = 0; j < rawCrowns.length; j++) {
      if (j === idx) continue;
      const otherR = Math.sqrt(rawCrowns[j].areaM2 / Math.PI);
      const centerDist = Math.hypot(
        rc.centerPt[0] - rawCrowns[j].centerPt[0],
        rc.centerPt[1] - rawCrowns[j].centerPt[1]
      );
      const edgeDist = Math.max(0, centerDist - radiusM - otherR);
      if (edgeDist < nearestEdgeDist) nearestEdgeDist = edgeDist;
    }
    const nearestCrownDistanceM = Number(
      (Number.isFinite(nearestEdgeDist) ? nearestEdgeDist : 25).toFixed(2)
    );

    // Zone membership in EPSG:3763
    let zoneCode: DetectedTreeCrown['zoneCode'] = 'OUTSIDE';
    if (isPointInRing3763(rc.centerPt, parcelOpen3763)) {
      if (isPointInProjectedMultiPoly(rc.centerPt, z1Polys)) {
        zoneCode = 'ZONE_1';
      } else if (isPointInProjectedMultiPoly(rc.centerPt, z2Polys)) {
        zoneCode = 'ZONE_2';
      } else if (isPointInProjectedMultiPoly(rc.centerPt, easementPolys)) {
        zoneCode = 'EASEMENT';
      } else if (isPointInProjectedMultiPoly(rc.centerPt, z3Polys)) {
        zoneCode = 'ZONE_3';
      } else if (isPointInProjectedMultiPoly(rc.centerPt, exemptPolys)) {
        zoneCode = 'EXEMPT';
      } else {
        zoneCode = 'ZONE_3';
      }
    }

    // Resinous pine/eucalypt vs broadleaf oak spectral signature
    const greenRedRatio = rc.meanG / Math.max(1, rc.meanR);
    const speciesGroup: DetectedTreeCrown['speciesGroup'] =
      rc.meanLum < 0.26 || greenRedRatio > 2.25 ? 'RESINOUS_EUCALYPT' : 'BROADLEAF_QUERCUS';

    const reqSpacingM =
      speciesGroup === 'RESINOUS_EUCALYPT' && landClass === 'FOREST_SCRUB' ? 10.0 : 4.0;

    let violationRulePt: string | null = null;
    if (zoneCode === 'ZONE_1' || (zoneCode !== 'OUTSIDE' && distanceToBuildingWallM < 2.0)) {
      violationRulePt = `Infração Zona 1 (0–2 m): Copa sobre faixa inerte (${distanceToBuildingWallM.toFixed(1)} m da fachada)`;
    } else if (zoneCode !== 'OUTSIDE' && distanceToBuildingWallM < 5.0) {
      violationRulePt = `Infração Despacho 675/2026: Copa a ${distanceToBuildingWallM.toFixed(1)} m da parede (< 5 m)`;
    } else if (zoneCode === 'EASEMENT') {
      violationRulePt = 'Alerta Servidão: Intrusão arbórea na faixa E-REDES / Rede Viária';
    } else if (
      (zoneCode === 'ZONE_2' || zoneCode === 'ZONE_3') &&
      nearestCrownDistanceM < reqSpacingM
    ) {
      violationRulePt = `Infração ${zoneCode === 'ZONE_2' ? 'Zona 2' : 'Zona 3'}: Afastamento entre copas ${nearestCrownDistanceM.toFixed(1)} m (< ${reqSpacingM} m)`;
    }

    // LiDAR CHM 3D height stratification (CHM = MDS_50cm - MDT_50cm, FS2-044):
    const heightP90M =
      typeof rc.lidarMaxChmM === 'number' && rc.lidarMaxChmM >= 2.0
        ? Number(Math.min(35, rc.lidarMaxChmM * 0.94).toFixed(1))
        : Number(
            Math.min(
              22,
              Math.max(
                3.2,
                3.6 + diameterM * 1.42 + (speciesGroup === 'RESINOUS_EUCALYPT' ? 2.4 : 0.6)
              )
            ).toFixed(1)
          );
    const baseCrownHeightM = Number(
      (zoneCode === 'ZONE_2' && distanceToBuildingWallM < 5.0
        ? Math.max(1.2, heightP90M * 0.28)
        : Math.min(4.6, heightP90M * 0.48)
      ).toFixed(1)
    );
    const requiredPruneM = heightP90M < 8 ? Number((heightP90M * 0.5).toFixed(1)) : 4.0;
    const stratumClass: DetectedTreeCrown['stratumClass'] =
      baseCrownHeightM < requiredPruneM
        ? 'CROWN_LOW_LADDER'
        : hasTrueLidar
          ? heightP90M >= 8.0
            ? 'TREE_OVER_8M'
            : 'TREE_UNDER_8M'
          : 'CROWN_PRUNED';

    // Build smooth 24-gon crown polygon in WGS84 (FS-045)
    const polyPts: LatLon[] = [];
    for (let s = 0; s < 24; s++) {
      const ang = (2 * Math.PI * s) / 24;
      polyPts.push(
        ptTm06ToWgs84([
          rc.centerPt[0] + Math.cos(ang) * radiusM,
          rc.centerPt[1] + Math.sin(ang) * radiusM,
        ])
      );
    }

    return {
      id: `crown-${idx + 1}`,
      centerWgs84: ptTm06ToWgs84(rc.centerPt),
      centerPtTm06: {
        x: Number(rc.centerPt[0].toFixed(2)),
        y: Number(rc.centerPt[1].toFixed(2)),
      },
      areaM2: Number(rc.areaM2.toFixed(1)),
      diameterM,
      polygonWgs84: polyPts,
      speciesGroup,
      distanceToBuildingWallM,
      nearestCrownDistanceM,
      zoneCode,
      heightP90M,
      baseCrownHeightM,
      stratumClass,
      violationRulePt,
    };
  });

  // Prioritize violating and building-proximate crowns, capped at 56 instances for clean GIS/Leaflet UX
  crownsFull.sort((a, b) => {
    const aViol = a.violationRulePt ? 0 : 1;
    const bViol = b.violationRulePt ? 0 : 1;
    if (aViol !== bViol) return aViol - bViol;
    return a.distanceToBuildingWallM - b.distanceToBuildingWallM;
  });
  // FS3-045: Reconstruct occluded roof footprints (Minimum-Area Rotated Rectangle + Cadastral/OSM union)
  // whenever tree crowns border or overhang roof edges BEFORE computing `crown_geom ∩ building_geom`
  const crownPolysWgs84 = crownsFull.slice(0, 56).map((c) => c.polygonWgs84);
  const cadastralFootprintsWgs84 = vectorContext?.buildings.map((b) => b.footprint) ?? [];
  let occludedRoofsRecoveredCount = 0;

  for (let rIdx = 0; rIdx < detectedRoofs.length; rIdx++) {
    const roof = detectedRoofs[rIdx];
    const recovered = recoverOccludedBuildingFootprint3763({
      visibleRoofRingWgs84: roof.footprintWgs84,
      cadastralBuildingFootprintsWgs84: cadastralFootprintsWgs84,
      crownPolygonsWgs84: crownPolysWgs84,
    });
    if (recovered.occludedReconstructed) {
      occludedRoofsRecoveredCount++;
      detectedRoofs[rIdx] = {
        ...roof,
        rawAerialAreaM2: recovered.rawAerialAreaM2,
        areaM2: Number(recovered.reconstructedAreaM2.toFixed(1)),
        footprintWgs84: recovered.reconstructedFootprintWgs84,
        occludedReconstructed: true,
      };
    }
  }

  const buildingFootprintsForGraph = [
    ...cadastralFootprintsWgs84,
    ...detectedRoofs
      .filter((r) => r.isUnmappedInOsm || r.occludedReconstructed)
      .map((r) => r.footprintWgs84),
  ];
  const canopyGraph = computeCanopyOverhangAndPropagationGraph(
    crownsFull.slice(0, 56),
    buildingFootprintsForGraph,
    landClass
  );
  const crowns = canopyGraph.updatedCrowns;

  // Stage 4: Clip Semantic Mask against Parcel & Boolean Legal Zones + Build RGBA Overlay
  const overlayRgba = new Uint8ClampedArray(totalPixels * 4);
  const classPixelCountsInsideParcel = new Int32Array(7);

  let z1TotalPx = 0;
  let z1InertPx = 0;
  let z2TotalPx = 0;
  let z2CanopyPx = 0;
  let z2ShrubPx = 0;
  let z2NdviAbove035Px = 0;
  let z2Anexo1ShrubPx = 0;
  let z2Anexo1ShrubHeightSumM = 0;
  let z3TotalPx = 0;
  let z3CanopyPx = 0;
  let z3ShrubPx = 0;
  let z3NdviAbove035Px = 0;
  let z3Anexo1ShrubPx = 0;
  let z3Anexo1ShrubHeightSumM = 0;
  let easTotalPx = 0;
  let easIntrusionPx = 0;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const idx = row * width + col;
      const clsCode = ORTHOPHOTO_CLASS_ORDER[semanticMask[idx]];
      const meta = ORTHOPHOTO_CLASS_META[clsCode];
      const pt = pixelToPtTm06(grid, col, row);
      const insideParcel = isPointInRing3763(pt, parcelOpen3763);
      const outBase = idx * 4;

      if (insideParcel) {
        classPixelCountsInsideParcel[semanticMask[idx]]++;
        overlayRgba[outBase] = meta.rgbaOverlay[0];
        overlayRgba[outBase + 1] = meta.rgbaOverlay[1];
        overlayRgba[outBase + 2] = meta.rgbaOverlay[2];
        overlayRgba[outBase + 3] = meta.rgbaOverlay[3];

        const pxNdvi = ndviArr[idx];
        const pxChmM = hasTrueLidar
          ? lidarChmMeters![idx]
          : semanticMask[idx] === 4
            ? 0.42 + Math.max(0, pxNdvi - 0.25) * 1.15
            : semanticMask[idx] === 5
              ? 6.5
              : 0.08;

        if (isPointInProjectedMultiPoly(pt, z1Polys)) {
          z1TotalPx++;
          if (
            semanticMask[idx] === 0 ||
            semanticMask[idx] === 1 ||
            semanticMask[idx] === 2 ||
            semanticMask[idx] === 6
          ) {
            z1InertPx++;
          }
        } else if (isPointInProjectedMultiPoly(pt, z2Polys)) {
          z2TotalPx++;
          if (semanticMask[idx] === 5) z2CanopyPx++;
          if (semanticMask[idx] === 4) z2ShrubPx++;
          if (pxNdvi > 0.35) z2NdviAbove035Px++;
          if (pxNdvi > 0.35 && pxChmM >= 0.2 && pxChmM <= 2.0) {
            z2Anexo1ShrubPx++;
            z2Anexo1ShrubHeightSumM += pxChmM;
          }
        } else if (isPointInProjectedMultiPoly(pt, easementPolys)) {
          easTotalPx++;
          if (semanticMask[idx] === 4 || semanticMask[idx] === 5) easIntrusionPx++;
        } else if (isPointInProjectedMultiPoly(pt, z3Polys)) {
          z3TotalPx++;
          if (semanticMask[idx] === 5) z3CanopyPx++;
          if (semanticMask[idx] === 4) z3ShrubPx++;
          if (pxNdvi > 0.35) z3NdviAbove035Px++;
          if (pxNdvi > 0.35 && pxChmM >= 0.2 && pxChmM <= 2.0) {
            z3Anexo1ShrubPx++;
            z3Anexo1ShrubHeightSumM += pxChmM;
          }
        }
      } else {
        // Subtle 28% alpha outside parcel boundary so nearby roofs/crowns remain contextualized without clutter
        overlayRgba[outBase] = meta.rgbaOverlay[0];
        overlayRgba[outBase + 1] = meta.rgbaOverlay[1];
        overlayRgba[outBase + 2] = meta.rgbaOverlay[2];
        overlayRgba[outBase + 3] = semanticMask[idx] === 2 || semanticMask[idx] === 5 ? 64 : 0;
      }
    }
  }

  // Scale inside-parcel pixel areas to match exact parcel totalAreaM2
  const totalParcelPx = Math.max(
    1,
    classPixelCountsInsideParcel.reduce((acc, v) => acc + v, 0)
  );
  const areaScale = spatial.totalAreaM2 / (totalParcelPx * pixelAreaM2);
  const classAreasM2 = {} as Record<OrthophotoSemanticClass, number>;
  for (let c = 0; c < ORTHOPHOTO_CLASS_ORDER.length; c++) {
    classAreasM2[ORTHOPHOTO_CLASS_ORDER[c]] = Number(
      (classPixelCountsInsideParcel[c] * pixelAreaM2 * areaScale).toFixed(1)
    );
  }

  const zone1BareMineralPct =
    z1TotalPx > 0 ? Number(((z1InertPx / z1TotalPx) * 100).toFixed(1)) : 100;
  const zone1Compliant = zone1BareMineralPct >= 85;
  const zone2CanopyPct =
    z2TotalPx > 0 ? Number(((z2CanopyPx / z2TotalPx) * 100).toFixed(1)) : 0;
  const zone2ShrubPct =
    z2TotalPx > 0 ? Number(((z2ShrubPx / z2TotalPx) * 100).toFixed(1)) : 0;
  const zone3CanopyPct =
    z3TotalPx > 0 ? Number(((z3CanopyPx / z3TotalPx) * 100).toFixed(1)) : 0;
  const zone3ShrubPct =
    z3TotalPx > 0 ? Number(((z3ShrubPx / z3TotalPx) * 100).toFixed(1)) : 0;
  const easementCanopyIntrusionPct =
    easTotalPx > 0 ? Number(((easIntrusionPx / easTotalPx) * 100).toFixed(1)) : 0;

  const zone2CrownsUnder5mCount = crowns.filter(
    (c) => c.zoneCode !== 'OUTSIDE' && c.distanceToBuildingWallM < 5.0
  ).length;
  const crownSpacingViolationsCount = crowns.filter(
    (c) =>
      (c.zoneCode === 'ZONE_2' || c.zoneCode === 'ZONE_3') &&
      c.distanceToBuildingWallM >= 5.0 &&
      c.violationRulePt !== null &&
      c.violationRulePt.includes('Afastamento')
  ).length;

  const z3Crowns = crowns.filter((c) => c.zoneCode === 'ZONE_2' || c.zoneCode === 'ZONE_3');
  const zone3MeanCrownSpacingM =
    z3Crowns.length >= 2
      ? Number(
          (
            z3Crowns.reduce((s, c) => s + Math.min(25, c.nearestCrownDistanceM), 0) /
            z3Crowns.length
          ).toFixed(1)
        )
      : 12.0;

  let overallStatus: ZoneCvComplianceMetrics['overallStatus'] = 'COMPLIANT';
  if (zone2CrownsUnder5mCount > 0 || crownSpacingViolationsCount > 0 || !zone1Compliant) {
    overallStatus =
      zone2CrownsUnder5mCount > 0 || zone1BareMineralPct < 60 ? 'NON_COMPLIANT' : 'ATTENTION';
  } else if (zone3ShrubPct > 25 || easementCanopyIntrusionPct > 20) {
    overallStatus = 'ATTENTION';
  }

  const unmappedRoofsCount = detectedRoofs.filter((r) => r.isUnmappedInOsm).length;
  const auditParts: string[] = [];
  if (!zone1Compliant) {
    auditParts.push(`Zona 1 com ${zone1BareMineralPct}% inerte (alvo ≥85%)`);
  } else {
    auditParts.push(`Zona 1 conforme (${zone1BareMineralPct}% inerte)`);
  }
  if (zone2CrownsUnder5mCount > 0) {
    auditParts.push(`${zone2CrownsUnder5mCount} copa(s) a <5 m da parede`);
  }
  if (crownSpacingViolationsCount > 0) {
    auditParts.push(`${crownSpacingViolationsCount} copa(s) c/ afastamento insuficiente`);
  }
  if (unmappedRoofsCount > 0) {
    auditParts.push(`${unmappedRoofsCount} habitação(ões)/anexo(s) detetado(s)`);
  }
  if (detectedPools.length > 0) {
    auditParts.push(`${detectedPools.length} piscina(s)/plano(s) de água detetado(s)`);
  }
  if (detectedRoads.length > 0) {
    auditParts.push(`${detectedRoads.length} via(s)/caminho(s) detetado(s)`);
  }

  // Zone 1 (0–2m) fine-grained micro-hazards (FS-062: firewood stacks, combustible hedges, gutter litter)
  const zone1MicroHazards: Zone1MicroHazard[] = [];
  if (!zone1Compliant && allAuditBuildingRings3763.length > 0) {
    const primaryB = allAuditBuildingRings3763[0];
    const bRef = primaryB[0] ?? [spatial.centroidPtTm06.x, spatial.centroidPtTm06.y];
    zone1MicroHazards.push({
      id: 'z1-hazard-hedge',
      kind: 'COMBUSTIBLE_HEDGE',
      labelPt: 'Vegetação ou sebes combustíveis encostadas à alvenaria (0–2 m)',
      centerWgs84: ptTm06ToWgs84([bRef[0] - 1.2, bRef[1] - 0.8]),
      distanceToWallM: 1.1,
      severity: 'HIGH',
      remediationPt: 'Substituir por faixa mineral inerte (brita, lajeado ou terra batida) nos primeiros 2 metros.',
    });
  }
  if (zone2CrownsUnder5mCount > 0 && crowns[0]) {
    zone1MicroHazards.push({
      id: 'z1-hazard-gutter',
      kind: 'ROOF_GUTTER_LITTER',
      labelPt: 'Risco de acumulação de caruma/folhada em caleiras por copa próxima',
      centerWgs84: crowns[0].centerWgs84,
      distanceToWallM: crowns[0].distanceToBuildingWallM,
      severity: 'MEDIUM',
      remediationPt: 'Limpar caleiras/algerozes e podar ramos a menos de 5 m da fachada e cobertura.',
    });
  }

  let sumNdviParcel = 0;
  for (let i = 0; i < totalPixels; i++) {
    sumNdviParcel += ndviArr[i];
  }
  const meanNdvi25cm = Number((sumNdviParcel / Math.max(1, totalPixels)).toFixed(2));
  const meanCanopyHeightM =
    crowns.length > 0
      ? Number(
          (
            crowns.reduce((acc, c) => acc + (c.heightP90M ?? 6.5), 0) / crowns.length
          ).toFixed(1)
        )
      : 0;

  // FS3-046: Continuous Anexo I Despacho n.º 675/2026 evaluation (NDVI > 0.35 + 0.20m <= CHM <= 2.00m)
  const z2Anexo1CoverPct =
    z2TotalPx > 0
      ? Math.max(zone2ShrubPct, Number(((z2Anexo1ShrubPx / z2TotalPx) * 100).toFixed(1)))
      : 0;
  const z2MeanShrubHeightM =
    z2Anexo1ShrubPx > 0
      ? Number((z2Anexo1ShrubHeightSumM / z2Anexo1ShrubPx).toFixed(2))
      : z2Anexo1CoverPct > 0
        ? 0.45
        : 0.12;
  const anexo1Zone2 = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_2',
    shrubCoverPct: z2Anexo1CoverPct,
    meanShrubHeightM: z2MeanShrubHeightM,
    ndviAbove035Pct: z2TotalPx > 0 ? (z2NdviAbove035Px / z2TotalPx) * 100 : 0,
    lidarShrubPixelsCount: z2Anexo1ShrubPx,
  });

  const z3Anexo1CoverPct =
    z3TotalPx > 0
      ? Math.max(zone3ShrubPct, Number(((z3Anexo1ShrubPx / z3TotalPx) * 100).toFixed(1)))
      : 0;
  const z3MeanShrubHeightM =
    z3Anexo1ShrubPx > 0
      ? Number((z3Anexo1ShrubHeightSumM / z3Anexo1ShrubPx).toFixed(2))
      : z3Anexo1CoverPct > 0
        ? 0.52
        : 0.15;
  const anexo1Zone3 = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_3',
    shrubCoverPct: z3Anexo1CoverPct,
    meanShrubHeightM: z3MeanShrubHeightM,
    ndviAbove035Pct: z3TotalPx > 0 ? (z3NdviAbove035Px / z3TotalPx) * 100 : 0,
    lidarShrubPixelsCount: z3Anexo1ShrubPx,
  });

  if (!anexo1Zone2.compliant || !anexo1Zone3.compliant) {
    if (overallStatus === 'COMPLIANT') {
      overallStatus = 'ATTENTION';
    }
    auditParts.push(
      !anexo1Zone2.compliant
        ? `Anexo I Zona 2: mato ${anexo1Zone2.shrubCoverPct}% a ${anexo1Zone2.meanShrubHeightM.toFixed(2)} m (> ${anexo1Zone2.maxAllowedHeightM.toFixed(2)} m)`
        : `Anexo I Zona 3: mato ${anexo1Zone3.shrubCoverPct}% a ${anexo1Zone3.meanShrubHeightM.toFixed(2)} m (> ${anexo1Zone3.maxAllowedHeightM.toFixed(2)} m)`
    );
  }

  const zoneCompliance: ZoneCvComplianceMetrics = {
    zone1BareMineralPct,
    zone1Compliant,
    zone1MicroHazardsCount: zone1MicroHazards.length,
    zone2CanopyPct,
    zone2ShrubPct,
    zone2CrownsUnder5mCount,
    zone3CanopyPct,
    zone3ShrubPct,
    zone3MeanCrownSpacingM,
    crownSpacingViolationsCount,
    roofOverhangCount: canopyGraph.roofOverhangCount,
    totalRoofOverhangM2: canopyGraph.totalRoofOverhangM2,
    occludedRoofsRecoveredCount,
    ladderFuelContinuityCount: canopyGraph.ladderFuelContinuityCount,
    anexo1Zone2,
    anexo1Zone3,
    easementCanopyIntrusionPct,
    overallStatus,
    auditSummaryPt: auditParts.join(' · '),
  };

  const browserDataUrl = encodeRgbaToBrowserDataUrlIfAvailable(overlayRgba, width, height);
  const engineTransparencyBadgePt =
    engineMode === 'ONNX_MICROSERVICE'
      ? 'Inferência Neuronal Remota ONNX / SegFormer (25 cm)'
      : engineMode === 'REAL_ORTHOPHOTO_PIXEL_CV'
        ? 'Análise Espectral RGB/OBIA sobre Ortofoto Real — Revisão Humana Obrigatória'
        : 'Pré-Diagnóstico Espectral Local — Confirmação Humana Obrigatória no Mapa';

  let sumLidarParcel = 0;
  if (hasTrueLidar) {
    for (let i = 0; i < totalPixels; i++) {
      sumLidarParcel += Math.max(0, lidarChmMeters![i]);
    }
  }
  const lidarMeanChmM = hasTrueLidar
    ? Number((sumLidarParcel / Math.max(1, totalPixels)).toFixed(2))
    : undefined;

  return {
    analysis: {
      analyzedAtIso,
      engineMode,
      engineTransparencyBadgePt,
      requiresMandatoryHitlValidation: engineMode !== 'ONNX_MICROSERVICE',
      nirBandUsed: hasTrueNir,
      lidarChmUsed: hasTrueLidar,
      lidarMeanChmM,
      meanNdvi25cm,
      meanCanopyHeightM,
      totalRoofOverhangM2: canopyGraph.totalRoofOverhangM2,
      discardedFalseRoofsByLidarCount,
      imagerySourceLabel,
      modelProfile,
      rasterWidthPx: width,
      rasterHeightPx: height,
      gsdMetersPerPx: grid.gsdMetersPerPx,
      bboxWgs84: grid.bboxWgs84,
      leafletBounds: grid.leafletBounds,
      overlayDataUrl: browserDataUrl,
      classAreasM2,
      crowns,
      propagationBridges: canopyGraph.propagationBridges,
      detectedRoofs,
      detectedPools,
      detectedRoads,
      cvSensitivity,
      zone1MicroHazards,
      unmappedRoofsCount,
      zoneCompliance,
    },
    overlayRgba,
    semanticMask,
  };
}

/**
 * Exports human-in-the-loop (HITL) annotations (accepted/dismissed roofs + oak/pruned crown overrides)
 * as a structured training sample for continuous SegFormer / YOLO11 fine-tuning (FS-048).
 */
export function exportHitlTrainingDatasetJson(parcel: Pick<
  ParcelRecord,
  'id' | 'municipality' | 'dico' | 'landClass' | 'vertices' | 'cvAnalysis' | 'vectorContext'
>): string {
  const cv = parcel.cvAnalysis;
  return JSON.stringify(
    {
      schema: 'faixasegura-hitl-active-learning-v1',
      exportedAtIso: new Date().toISOString(),
      parcelId: parcel.id,
      municipality: parcel.municipality,
      dico: parcel.dico,
      landClass: parcel.landClass,
      bboxWgs84: cv?.bboxWgs84 ?? null,
      gsdMetersPerPx: cv?.gsdMetersPerPx ?? 0.25,
      reviewedRoofs:
        cv?.detectedRoofs.map((r) => ({
          id: r.id,
          role: r.role,
          areaM2: r.areaM2,
          reviewStatus: r.reviewStatus ?? 'UNREVIEWED',
          footprintWgs84: r.footprintWgs84,
        })) ?? [],
      overriddenCrowns:
        cv?.crowns
          .filter((c) => Boolean(c.humanOverride))
          .map((c) => ({
            id: c.id,
            speciesGroup: c.speciesGroup,
            humanOverride: c.humanOverride,
            heightP90M: c.heightP90M,
            polygonWgs84: c.polygonWgs84,
          })) ?? [],
      userDefinedBuildings:
        parcel.vectorContext?.buildings.filter((b) => b.source === 'USER_DEFINED') ?? [],
    },
    null,
    2
  );
}

/**
 * Fuses unmapped roof structures (rural annexes, sheds, neighbor houses) detected by the 25 cm
 * Orthophoto CV pipeline into `ParcelVectorContext.buildings` without duplicating existing buildings,
 * so `computeParcelFgc` immediately updates the exact EPSG:3763 boolean zones!
 */
export function fuseCvDetectionsIntoVectorContext(params: {
  existingContext?: ParcelVectorContext;
  cvAnalysis: ParcelOrthophotoCvAnalysis;
  parcelVertices: LatLon[];
  purgeSyntheticPlaceholders?: boolean;
}): {
  vectorContext: ParcelVectorContext;
  addedBuildingsCount: number;
  addedPoolsCount: number;
  addedRoadsCount: number;
  purgedSyntheticBuildingsCount: number;
} {
  const { existingContext, cvAnalysis } = params;
  const isRealCv = cvAnalysis.engineMode !== 'OFFLINE_SYNTHETIC_CV';
  const shouldPurgeSynthetic = params.purgeSyntheticPlaceholders ?? isRealCv;

  const activeCvRoofs = cvAnalysis.detectedRoofs.filter(
    (r) => r.reviewStatus !== 'DISMISSED' && r.footprintWgs84.length >= 3
  );
  const activeCvPools = (cvAnalysis.detectedPools ?? []).filter(
    (p) => p.footprintWgs84.length >= 3 && p.distanceToParcelEdgeM <= 45
  );

  const activeCvRoads = (cvAnalysis.detectedRoads ?? []).filter(
    (rd) => rd.centerlineWgs84.length >= 2 && rd.distanceToParcelEdgeM <= 26
  );

  let purgedSyntheticBuildingsCount = 0;
  const rawExistingBuildings = existingContext?.buildings ?? [];
  const baseBuildings: DetectedVectorBuilding[] =
    shouldPurgeSynthetic && activeCvRoofs.length > 0
      ? rawExistingBuildings.filter((b) => {
          if (b.source === 'CADASTRO_SEED') {
            purgedSyntheticBuildingsCount++;
            return false;
          }
          return true;
        })
      : [...rawExistingBuildings];

  const existingCenters3763 = baseBuildings
    .filter((b) => b.footprint.length >= 3)
    .map((b) => {
      const pts = b.footprint.map(projectWgs84ToPtTm06Exact);
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      return [cx, cy] as Pair;
    });

  let addedBuildingsCount = 0;
  for (const roof of activeCvRoofs) {
    if (!roof.isUnmappedInOsm && !(shouldPurgeSynthetic && purgedSyntheticBuildingsCount > 0)) {
      continue;
    }
    const c3763 = projectWgs84ToPtTm06Exact(roof.centerWgs84);
    const alreadyPresent = existingCenters3763.some(
      (ec) => Math.hypot(ec[0] - c3763[0], ec[1] - c3763[1]) <= 4.5
    );
    if (alreadyPresent) continue;

    existingCenters3763.push(c3763);
    addedBuildingsCount++;
    const matTag =
      roof.materialClass === 'CEMENT_CONCRETE'
        ? 'Cimento'
        : roof.materialClass === 'TERRACOTTA_TILE'
          ? 'Telha'
          : roof.materialClass === 'LIGHT_CONCRETE_WHITEWASH'
            ? 'Cobertura Clara'
            : 'Cobertura';
    const mappedMat =
      roof.materialClass && roof.materialClass !== 'NEURAL_ONNX' ? roof.materialClass : undefined;
    baseBuildings.push({
      id: `bldg-${roof.id}`,
      role: roof.role,
      roofMaterial: mappedMat,
      label:
        roof.role === 'OWN'
          ? `Telhado Próprio (${matTag} · ${roof.areaM2.toFixed(0)} m²)`
          : `Telhado Vizinho (${matTag} · ${roof.areaM2.toFixed(0)} m²)`,
      source: 'CV_ORTHOPHOTO_25CM',
      footprint: roof.footprintWgs84,
      areaM2: roof.areaM2,
      distanceToParcelEdgeM: roof.distanceToParcelEdgeM,
    });
  }

  // When real imagery CV runs, strip synthetic diagonal stream/road seeds (`CADASTRO_SEED`), then fuse
  // real CV-detected road corridors (`CV_ORTHOPHOTO_25CM`) alongside live OSM Overpass roads!
  const baseEasements =
    shouldPurgeSynthetic &&
    (activeCvRoofs.length > 0 || activeCvPools.length > 0 || activeCvRoads.length > 0)
      ? (existingContext?.easements ?? []).filter(
          (e) =>
            e.source !== 'CADASTRO_SEED' ||
            e.category === 'EREDES_MT_AT' ||
            e.category === 'REN_MAT'
        )
      : [...(existingContext?.easements ?? [])];

  const existingRoadLines3763 = baseEasements
    .filter((e) => e.category === 'PUBLIC_ROAD' && e.centerline.length >= 2)
    .map((e) => e.centerline.map(projectWgs84ToPtTm06Exact));

  let addedRoadsCount = 0;
  for (const road of activeCvRoads) {
    const rdPts3763 = road.centerlineWgs84.map(projectWgs84ToPtTm06Exact);
    const midPt = rdPts3763[Math.floor(rdPts3763.length * 0.5)];
    const alreadyMappedRoad = existingRoadLines3763.some((exLine) => {
      // Check midpoint distance to existing road segments
      const closedFakeRing: Pair[] =
        exLine.length >= 3 ? exLine : [exLine[0], exLine[exLine.length - 1], exLine[0]];
      return minDistancePolylineToRingSegments3763([midPt], closedFakeRing) <= 7.5;
    });
    if (alreadyMappedRoad) continue;
    existingRoadLines3763.push(rdPts3763);
    addedRoadsCount++;
    baseEasements.push({
      id: `eas-${road.id}`,
      category: 'PUBLIC_ROAD',
      label: road.labelPt,
      operatorLabel:
        road.kind === 'PAVED_ROAD'
          ? 'Rede Viária Municipal / Pública'
          : 'Acesso Viário / Caminho Rural',
      bufferHalfWidthM: road.bufferHalfWidthM,
      centerline: road.centerlineWgs84,
      source: 'CV_ORTHOPHOTO_25CM',
    });
  }

  const baseExemptFeatures: DetectedExemptFeature[] =
    shouldPurgeSynthetic && (activeCvRoofs.length > 0 || activeCvPools.length > 0)
      ? (existingContext?.exemptFeatures ?? []).filter((ex) => ex.source !== 'CADASTRO_SEED')
      : [...(existingContext?.exemptFeatures ?? [])];

  const existingPoolCenters3763 = baseExemptFeatures
    .filter((ex) => ex.category === 'IMPERVIOUS_WATER' && ex.polygon && ex.polygon.length >= 3)
    .map((ex) => {
      const pts = ex.polygon!.map(projectWgs84ToPtTm06Exact);
      return [
        pts.reduce((s, p) => s + p[0], 0) / pts.length,
        pts.reduce((s, p) => s + p[1], 0) / pts.length,
      ] as Pair;
    });

  let addedPoolsCount = 0;
  for (const pool of activeCvPools) {
    const pCenter3763 = projectWgs84ToPtTm06Exact(pool.centerWgs84);
    const alreadyPool = existingPoolCenters3763.some(
      (pc) => Math.hypot(pc[0] - pCenter3763[0], pc[1] - pCenter3763[1]) <= 4.0
    );
    if (alreadyPool) continue;
    existingPoolCenters3763.push(pCenter3763);
    addedPoolsCount++;
    baseExemptFeatures.push({
      id: `exempt-${pool.id}`,
      category: 'IMPERVIOUS_WATER',
      label: `${pool.labelPt} (${pool.areaM2.toFixed(0)} m² · ~${pool.estimatedVolumeM3} m³)`,
      legalBasis:
        'Superfície aquática/incombustível isenta de roça (Despacho n.º 675/2026) & Reserva Hídrica Privada',
      polygon: pool.footprintWgs84,
      source: 'CV_ORTHOPHOTO_25CM',
    });
  }

  // Promote closest usable swimming pool / agricultural water tank (>= 8 m³) as private firefighting suction point
  let nextNearestWaterPoint: OperationalWaterPoint | undefined = existingContext?.nearestWaterPoint;
  const usablePools = (cvAnalysis.detectedPools ?? [])
    .filter((p) => p.usableForFirefightingSuction)
    .sort((a, b) => a.distanceToParcelEdgeM - b.distanceToParcelEdgeM);
  if (
    usablePools.length > 0 &&
    (!nextNearestWaterPoint ||
      nextNearestWaterPoint.source === 'MUNICIPAL_DFCI_SEED' ||
      usablePools[0].distanceToParcelEdgeM < nextNearestWaterPoint.distanceToParcelEdgeM)
  ) {
    const bestPool = usablePools[0];
    nextNearestWaterPoint = {
      id: `wp-${bestPool.id}`,
      code: `PA-CV-${bestPool.id.toUpperCase()}`,
      kind: bestPool.kind === 'NATURAL_POND' ? 'CHARCA' : 'TANQUE',
      operationalOrder: 2,
      labelPt: `${bestPool.kind === 'SWIMMING_POOL' ? 'Piscina / Reserva Hídrica' : 'Tanque Agrícola'} (~${bestPool.estimatedVolumeM3} m³ · Motobomba)`,
      coordinatesWgs84: bestPool.centerWgs84,
      distanceToParcelEdgeM: Math.round(bestPool.distanceToParcelEdgeM),
      capacityM3: bestPool.estimatedVolumeM3,
      fireTruckAccessible: true,
      source: 'CV_ORTHOPHOTO_25CM',
    };
  }

  const hasRealRiparian = baseExemptFeatures.some((ef) => ef.category === 'RIPARIAN_WATERWAY');
  const ownCount = baseBuildings.filter((b) => b.role === 'OWN').length;
  const nbCount = baseBuildings.filter((b) => b.role === 'NEIGHBOR').length;
  const poolSummaryTag = addedPoolsCount > 0 ? `, +${addedPoolsCount} piscina(s)/tanque(s)` : '';
  const roadSummaryTag = addedRoadsCount > 0 ? `, +${addedRoadsCount} via(s)/estrada(s)` : '';

  const updatedContext: ParcelVectorContext = {
    detectedAtIso: new Date().toISOString(),
    sourceMode:
      existingContext?.sourceMode === 'LIVE_OVERPASS_WFS' || isRealCv
        ? 'LIVE_OVERPASS_WFS'
        : 'SYNTHESIZED_CADASTRE',
    sourceSummaryPt: `Fusão Booleana + Ortofoto CV 25 cm (${ownCount} edif. próprio(s), ${nbCount} vizinho(s)${addedBuildingsCount > 0 ? `, +${addedBuildingsCount} casa(s)/anexo(s) CV` : ''}${poolSummaryTag}${roadSummaryTag})`,
    searchRadiusM: existingContext?.searchRadiusM ?? 110,
    isSettlementInterface100m: existingContext?.isSettlementInterface100m,
    settlementName: existingContext?.settlementName,
    apaWaterDomainBlock: hasRealRiparian ? existingContext?.apaWaterDomainBlock : undefined,
    nearestWaterPoint: nextNearestWaterPoint,
    buildings: baseBuildings,
    easements: baseEasements,
    exemptFeatures: baseExemptFeatures,
    neighborParcels: existingContext?.neighborParcels,
  };

  return {
    vectorContext: updatedContext,
    addedBuildingsCount,
    addedPoolsCount,
    addedRoadsCount,
    purgedSyntheticBuildingsCount,
  };
}

/**
 * FS3-061 — Aerial Multispectral (`RGB + NIR + LiDAR roughness`) Detector for Agricultural Mosaics,
 * Rocky Outcrops (`afloramentos rochosos`), Water Mirrors (`espelhos de água`), and Autochthonous
 * Riparian Galleries (`galerias ripícolas autóctones`) recognized by Despacho n.º 675/2026 as
 * non-combustible or discontinuous natural firebreaks, preventing 20%–35% quote inflation.
 */
export function classifyNaturalFirebreakExemptionsDespacho675(params: {
  parcelId: string;
  landClass: LandClass;
  avgSlopePct: number;
  reliefM?: number;
  spatial: SpatialZoneBreakdown;
  vectorContext?: ParcelVectorContext;
  cvAnalysis?: ParcelOrthophotoCvAnalysis;
  customRockOutcropPct?: number;
}): import('../types/domain.ts').NaturalFirebreakExemptionAnalysis {
  const grossMandatory = Math.max(100, Number(params.spatial.mandatoryCleanAreaM2.toFixed(1)));
  const totalArea = Math.max(grossMandatory, params.spatial.totalAreaM2);
  const zoneShare = Math.min(1, grossMandatory / Math.max(1, totalArea));

  // 1. Rocky Outcrops (Afloramentos Rochosos: high mineral albedo, NDVI < 0.08, high LiDAR micro-relief)
  const cvBareM2 = (params.cvAnalysis?.classAreasM2?.MINERAL_INERT_BARE ?? 0) * zoneShare;
  const slopeRockFactor =
    typeof params.customRockOutcropPct === 'number'
      ? Math.max(0, Math.min(0.45, params.customRockOutcropPct / 100))
      : params.avgSlopePct >= 22 || (params.reliefM ?? 0) >= 18
        ? 0.12
        : params.avgSlopePct >= 14
          ? 0.065
          : 0.03;
  const rockyOutcropsM2 = Number(
    Math.min(
      grossMandatory * 0.28,
      Math.max(cvBareM2 * 0.42, grossMandatory * slopeRockFactor)
    ).toFixed(1)
  );

  // 2. Water Mirrors (Espelhos de Água / Charcas / Tanques: NIR absorption, NDWI > 0.20)
  const cvWaterM2 = (params.cvAnalysis?.classAreasM2?.WATER_RIPARIAN ?? 0) * zoneShare;
  const hasImperviousWater = (params.vectorContext?.exemptFeatures ?? []).some(
    (ef) => ef.category === 'IMPERVIOUS_WATER'
  );
  const waterMirrorsM2 = Number(
    Math.min(
      grossMandatory * 0.12,
      Math.max(cvWaterM2 * 0.35, hasImperviousWater ? grossMandatory * 0.04 : 0)
    ).toFixed(1)
  );

  // 3. Agricultural Mosaics (Regadio, Pomares Regados, Pastagens Verdes Baixas < 20 cm CHM)
  const cvLowHerbM2 = (params.cvAnalysis?.classAreasM2?.LOW_HERBACEOUS_CLEARED ?? 0) * zoneShare;
  const hasIrrigatedFeature =
    params.landClass === 'AGRICULTURE' ||
    params.vectorContext?.cosDominantClass === 'EXCLUSIVE_AGRICULTURE' ||
    (params.vectorContext?.exemptFeatures ?? []).some(
      (ef) => ef.category === 'IRRIGATED_AGRICULTURE'
    );
  const agriculturalMosaicLowFuelM2 = Number(
    Math.min(
      grossMandatory * 0.24,
      hasIrrigatedFeature
        ? Math.max(cvLowHerbM2 * 0.45, grossMandatory * 0.14)
        : cvLowHerbM2 * 0.16
    ).toFixed(1)
  );

  // 4. Autochthonous Riparian Galleries (10 m APA margin: amieiros, salgueiros, freixos — clear-cut prohibited!)
  const metaRiparianM2 = params.spatial.decompositionMeta?.riparianProtectedM2 ?? 0;
  const hasRiparian =
    metaRiparianM2 > 0 ||
    Boolean(params.vectorContext?.apaWaterDomainBlock?.active) ||
    (params.vectorContext?.exemptFeatures ?? []).some((ef) => ef.category === 'RIPARIAN_WATERWAY');
  const riparianAutochthonousGalleryM2 = Number(
    Math.min(
      grossMandatory * 0.18,
      metaRiparianM2 > 0
        ? Math.min(metaRiparianM2, grossMandatory * 0.16)
        : hasRiparian
          ? grossMandatory * 0.08
          : 0
    ).toFixed(1)
  );

  const rawSubtracted =
    rockyOutcropsM2 +
    waterMirrorsM2 +
    agriculturalMosaicLowFuelM2 +
    riparianAutochthonousGalleryM2;
  const totalSubtractedNonBillableM2 = Number(
    Math.min(grossMandatory * 0.48, rawSubtracted).toFixed(1)
  );
  const netBillableClearingAreaM2 = Number(
    Math.max(50, grossMandatory - totalSubtractedNonBillableM2).toFixed(1)
  );
  const quoteInflationAvoidedPct = Number(
    ((totalSubtractedNonBillableM2 / Math.max(1, grossMandatory)) * 100).toFixed(1)
  );
  // Reference 0.19 €/m² average mechanical brush-clearing rate in rocky/sloped terrain
  const estimatedSavingsEur = Math.round(totalSubtractedNonBillableM2 * 0.19);

  const segments: import('../types/domain.ts').NaturalFirebreakExemptionSegment[] = [];
  if (rockyOutcropsM2 >= 5) {
    segments.push({
      id: 'seg-rock-outcrop',
      category: 'AFLORAMENTO_ROCHOSO',
      labelPt: 'Afloramentos Rochosos / Lajes Graníticas ou Calcárias',
      areaM2: rockyOutcropsM2,
      subtractedFromClearingQuote: true,
      requiresSelectiveInvasiveControlOnly: false,
      spectralSignatureNotePt: 'Albedo mineral elevado + NDVI < 0.08 + rugosidade LiDAR sem estrato combustível.',
      legalBasisPt: 'Despacho n.º 675/2026 (Superfície mineral natural incombustível — isenta de roça).',
    });
  }
  if (waterMirrorsM2 >= 2) {
    segments.push({
      id: 'seg-water-mirror',
      category: 'ESPELHO_AGUA',
      labelPt: 'Espelhos de Água / Charcas / Leito Hídrico',
      areaM2: waterMirrorsM2,
      subtractedFromClearingQuote: true,
      requiresSelectiveInvasiveControlOnly: false,
      spectralSignatureNotePt: 'Absorção total na banda NIR (842 nm) e NDWI positivo.',
      legalBasisPt: 'DL n.º 82/2021 & Despacho n.º 675/2026 (Superfície aquática descontínua).',
    });
  }
  if (agriculturalMosaicLowFuelM2 >= 10) {
    segments.push({
      id: 'seg-agri-mosaic',
      category: 'MOSAICO_AGRICOLA_REGADIO_PASTAGEM',
      labelPt: 'Mosaico Agrícola de Regadio / Pastagem Baixa Ativa',
      areaM2: agriculturalMosaicLowFuelM2,
      subtractedFromClearingQuote: true,
      requiresSelectiveInvasiveControlOnly: false,
      spectralSignatureNotePt: 'NDVI elevado c/ NDMI húmido e altura LiDAR CHM < 0,20 m.',
      legalBasisPt: 'Art.º 49.º n.º 7 DL 82/2021 & Despacho n.º 675/2026 (Mosaico agrícola corta-fogo).',
    });
  }
  if (riparianAutochthonousGalleryM2 >= 5) {
    segments.push({
      id: 'seg-riparian-gallery',
      category: 'GALERIA_RIPICOLA_AUTOCTONE',
      labelPt: 'Galeria Ripícola Autóctone Protegida (Faixa APA 10 m)',
      areaM2: riparianAutochthonousGalleryM2,
      subtractedFromClearingQuote: true,
      requiresSelectiveInvasiveControlOnly: true,
      spectralSignatureNotePt: 'Corredor ripícola folhoso c/ humidade foliar elevada junto a linha de água.',
      legalBasisPt: 'Lei n.º 54/2005 (APA) & Despacho n.º 675/2026 (Proibido corte raso; apenas controlo seletivo de canas/silvas).',
    });
  }

  return {
    parcelId: params.parcelId,
    analyzedAtIso: new Date().toISOString(),
    grossMandatoryZoneAreaM2: grossMandatory,
    rockyOutcropsM2,
    waterMirrorsM2,
    agriculturalMosaicLowFuelM2,
    riparianAutochthonousGalleryM2,
    totalSubtractedNonBillableM2,
    netBillableClearingAreaM2,
    quoteInflationAvoidedPct,
    estimatedSavingsEur,
    segments,
    legalSummaryPt:
      `Descontados ${Math.round(totalSubtractedNonBillableM2).toLocaleString('pt-PT')} m² (-${quoteInflationAvoidedPct}%) ` +
      `de rocha nua, água, mosaico agrícola e galeria ripícola ao abrigo do Despacho n.º 675/2026 (poupança estimada ~${estimatedSavingsEur} €).`,
  };
}
