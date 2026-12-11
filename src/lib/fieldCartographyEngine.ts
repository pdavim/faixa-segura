import type {
  DetectedExemptFeature,
  DetectedLinearEasement,
  DetectedTimberDepot,
  DetectedVectorBuilding,
  EasementCategory,
  ExemptFeatureCategory,
  LatLon,
  ParcelRecord,
  ParcelVectorContext,
  RoofMaterialType,
} from '../types/domain.ts';
import {
  computeMultiPolygonArea3763,
  latLonRingToMultiPolygon3763,
} from './booleanSpatialEngine.ts';
import { classifyDl82TerrainSlope, type Dl82SlopeClassSpec } from './slopeClassesDl82.ts';
import { computeParcelFgc, computePolygonMetrics3763, wgs84ToPtTm06 } from './spatialEngine.ts';
import { synthesizeDeterministicCadastreContext } from './vectorContextIngestor.ts';

/**
 * Authorized privacy tolerance buffer around the user's parcel polygon in meters (EPSG:3763).
 * Allows correcting misaligned cadastral boundary corners (+35 m) while blocking capture on third-party land.
 */
export const PARCEL_PRIVACY_BUFFER_M = 35;

/**
 * Fallback authorized radius around parcel reference point when a parcel has fewer than 3 vertices.
 */
export const INITIAL_UNMAPPED_PRIVACY_RADIUS_M = 100;

/**
 * Arrival threshold in meters to trigger haptic & visual waypoint arrival confirmation.
 */
export const STOPPING_POINT_ARRIVAL_RADIUS_M = 3.0;

export interface FieldCartographyEnvironmentInput {
  isStandaloneDisplayMode: boolean;
  isIosStandaloneNavigator?: boolean;
  isTouchCoarsePointer: boolean;
  maxTouchPoints: number;
  viewportWidthPx: number;
  userAgent: string;
  isDemoSession: boolean;
}

export interface FieldCartographyAccessEvaluation {
  unlockedDirectly: boolean;
  isInstalledPwa: boolean;
  isMobileOrTablet: boolean;
  canLaunchDemoSimulator: boolean;
  platformHint: 'IOS_IPADOS' | 'ANDROID' | 'DESKTOP_OR_OTHER';
  blockTitlePt: string;
  blockReasonPt: string;
}

export function evaluateFieldCartographyAccess(
  env: FieldCartographyEnvironmentInput
): FieldCartographyAccessEvaluation {
  const ua = (env.userAgent || '').toLowerCase();
  const isIosUa = /iphone|ipad|ipod/.test(ua) || (/macintosh/.test(ua) && env.maxTouchPoints > 1);
  const isAndroidUa = /android/.test(ua);
  const isMobileOrTabletUa =
    isIosUa || isAndroidUa || /mobile|tablet|silk|playbook/.test(ua);

  const isMobileOrTablet =
    isMobileOrTabletUa ||
    ((env.isTouchCoarsePointer || env.maxTouchPoints > 0) && env.viewportWidthPx <= 1180);

  const isInstalledPwa = Boolean(env.isStandaloneDisplayMode || env.isIosStandaloneNavigator);
  const unlockedDirectly = isInstalledPwa && isMobileOrTablet;

  const platformHint: FieldCartographyAccessEvaluation['platformHint'] = isIosUa
    ? 'IOS_IPADOS'
    : isAndroidUa
      ? 'ANDROID'
      : 'DESKTOP_OR_OTHER';

  let blockTitlePt = 'Funcionalidade Exclusiva da App Instalada em Telemóvel ou Tablet';
  let blockReasonPt =
    'Para cartografar o terreno com GPS de alta precisão, bússola e clinómetro de câmara, abra o FaixaSegura num smartphone ou tablet e instale a aplicação no Ecrã Principal.';

  if (isMobileOrTablet && !isInstalledPwa) {
    blockTitlePt = 'Instale a App no Ecrã Principal para Desbloquear a Cartografia de Campo';
    blockReasonPt =
      'Está num dispositivo móvel/tablet, mas ainda no navegador. Instale a WebApp (PWA) no ecrã inicial para ativar o levantamento offline de vértices, declives e fotografias no terreno.';
  } else if (!isMobileOrTablet && isInstalledPwa) {
    blockTitlePt = 'Cartografia de Campo Disponível Apenas em Smartphone ou Tablet';
    blockReasonPt =
      'A aplicação está instalada, mas este equipamento não é um telemóvel ou tablet com sensores móveis de campo.';
  }

  return {
    unlockedDirectly,
    isInstalledPwa,
    isMobileOrTablet,
    canLaunchDemoSimulator: Boolean(env.isDemoSession),
    platformHint,
    blockTitlePt,
    blockReasonPt,
  };
}

export function detectBrowserFieldCartographyEnvironment(
  isDemoSession: boolean
): FieldCartographyEnvironmentInput {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isStandaloneDisplayMode: false,
      isIosStandaloneNavigator: false,
      isTouchCoarsePointer: false,
      maxTouchPoints: 0,
      viewportWidthPx: 1440,
      userAgent: '',
      isDemoSession,
    };
  }

  const standaloneMedia =
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.matchMedia?.('(display-mode: fullscreen)')?.matches ||
    false;
  const iosStandalone =
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches || false;

  return {
    isStandaloneDisplayMode: standaloneMedia,
    isIosStandaloneNavigator: iosStandalone,
    isTouchCoarsePointer: coarsePointer,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    viewportWidthPx: window.innerWidth || 1440,
    userAgent: navigator.userAgent || '',
    isDemoSession,
  };
}

const CARDINALS_8_PT = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] as const;

export function bearingToCardinalPt(bearingDeg: number): string {
  const norm = (((bearingDeg % 360) + 360) % 360);
  const idx = Math.round(norm / 45) % 8;
  return CARDINALS_8_PT[idx];
}

function pointToSegmentClosest3763(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): { distM: number; closestX: number; closestY: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return { distM: Math.hypot(p.x - a.x, p.y - a.y), closestX: a.x, closestY: a.y };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const closestX = a.x + t * dx;
  const closestY = a.y + t * dy;
  return {
    distM: Math.hypot(p.x - closestX, p.y - closestY),
    closestX,
    closestY,
  };
}

function pointInPolygon3763(
  pt: { x: number; y: number },
  ring: ReadonlyArray<{ x: number; y: number }>
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function computeBearingTrueNorth3763(
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number }
): number {
  const dx = toPt.x - fromPt.x;
  const dy = toPt.y - fromPt.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 0;
  // atan2(East, North) -> clockwise degrees from True North
  const rad = Math.atan2(dx, dy);
  const deg = (rad * 180) / Math.PI;
  return Number((((deg % 360) + 360) % 360).toFixed(1));
}

export interface ParcelPrivacyGeofenceEvaluation {
  allowed: boolean;
  insideParcel: boolean;
  distanceToBoundaryM: number;
  distanceOutsideParcelM: number;
  authorizedBufferM: number;
  remainingMarginM: number;
  returnAzimuthDeg: number;
  returnCardinalPt: string;
  positionPtTm06: { x: number; y: number };
  statusLabelPt: string;
  privacyLockReasonPt: string | null;
}

export function evaluateParcelPrivacyGeofence3763(params: {
  parcel: Pick<ParcelRecord, 'vertices' | 'buildingCenter' | 'spatial'>;
  positionWgs84: LatLon;
  bufferMeters?: number;
}): ParcelPrivacyGeofenceEvaluation {
  const bufferM = params.bufferMeters ?? PARCEL_PRIVACY_BUFFER_M;
  const pos3763 = wgs84ToPtTm06(params.positionWgs84);
  const vertices = params.parcel.vertices ?? [];

  if (vertices.length < 3) {
    const anchor = params.parcel.spatial?.centroidWgs84 ?? params.parcel.buildingCenter;
    const anchor3763 = wgs84ToPtTm06(anchor);
    const distM = Number(Math.hypot(pos3763.x - anchor3763.x, pos3763.y - anchor3763.y).toFixed(1));
    const allowed = distM <= INITIAL_UNMAPPED_PRIVACY_RADIUS_M;
    const returnAzimuthDeg = computeBearingTrueNorth3763(pos3763, anchor3763);
    const returnCardinalPt = bearingToCardinalPt(returnAzimuthDeg);

    return {
      allowed,
      insideParcel: allowed,
      distanceToBoundaryM: distM,
      distanceOutsideParcelM: allowed ? 0 : Number((distM - INITIAL_UNMAPPED_PRIVACY_RADIUS_M).toFixed(1)),
      authorizedBufferM: INITIAL_UNMAPPED_PRIVACY_RADIUS_M,
      remainingMarginM: Number(Math.max(0, INITIAL_UNMAPPED_PRIVACY_RADIUS_M - distM).toFixed(1)),
      returnAzimuthDeg,
      returnCardinalPt,
      positionPtTm06: { x: Number(pos3763.x.toFixed(2)), y: Number(pos3763.y.toFixed(2)) },
      statusLabelPt: allowed
        ? `Zona Inicial Autorizada (${distM.toFixed(1)} m / ${INITIAL_UNMAPPED_PRIVACY_RADIUS_M} m)`
        : `Fora do Perímetro de Privacidade (+${(distM - INITIAL_UNMAPPED_PRIVACY_RADIUS_M).toFixed(1)} m)`,
      privacyLockReasonPt: allowed
        ? null
        : `Câmara e marcação bloqueadas por privacidade: encontra-se a ${distM.toFixed(1)} m da referência do terreno (máx. ${INITIAL_UNMAPPED_PRIVACY_RADIUS_M} m). Regresse rumo a ${returnCardinalPt} (${returnAzimuthDeg}°).`,
    };
  }

  const ring3763 = vertices.map(wgs84ToPtTm06);
  const insideParcel = pointInPolygon3763(pos3763, ring3763);

  let minEdgeDistM = Infinity;
  let nearestPoint = { x: ring3763[0].x, y: ring3763[0].y };
  for (let i = 0; i < ring3763.length; i++) {
    const a = ring3763[i];
    const b = ring3763[(i + 1) % ring3763.length];
    const res = pointToSegmentClosest3763(pos3763, a, b);
    if (res.distM < minEdgeDistM) {
      minEdgeDistM = res.distM;
      nearestPoint = { x: res.closestX, y: res.closestY };
    }
  }

  const distanceToBoundaryM = Number(minEdgeDistM.toFixed(1));
  const distanceOutsideParcelM = insideParcel ? 0 : distanceToBoundaryM;
  const allowed = insideParcel || distanceOutsideParcelM <= bufferM;
  const remainingMarginM = insideParcel
    ? Number((bufferM + distanceToBoundaryM).toFixed(1))
    : Number(Math.max(0, bufferM - distanceOutsideParcelM).toFixed(1));

  const returnAzimuthDeg = computeBearingTrueNorth3763(pos3763, nearestPoint);
  const returnCardinalPt = bearingToCardinalPt(returnAzimuthDeg);

  let statusLabelPt = `No Interior do Terreno (${distanceToBoundaryM} m da estrema)`;
  if (!insideParcel && allowed) {
    statusLabelPt = `Margem de Ajuste de Estrema (+${distanceOutsideParcelM} m / ${bufferM} m máx.)`;
  } else if (!allowed) {
    statusLabelPt = `Bloqueio de Privacidade (${distanceOutsideParcelM} m fora da estrema)`;
  }

  const privacyLockReasonPt = allowed
    ? null
    : `Encontra-se a ${distanceOutsideParcelM} m fora da estrema do seu terreno (limite máximo de ajuste: ${bufferM} m). Câmara e registo de vértices bloqueados por Salvaguarda de Privacidade — regresse ${(distanceOutsideParcelM - bufferM).toFixed(1)} m para ${returnCardinalPt} (${returnAzimuthDeg}°).`;

  return {
    allowed,
    insideParcel,
    distanceToBoundaryM,
    distanceOutsideParcelM,
    authorizedBufferM: bufferM,
    remainingMarginM,
    returnAzimuthDeg,
    returnCardinalPt,
    positionPtTm06: { x: Number(pos3763.x.toFixed(2)), y: Number(pos3763.y.toFixed(2)) },
    statusLabelPt,
    privacyLockReasonPt,
  };
}

export type FieldElementKind =
  | 'PARCEL_BOUNDARY'
  | 'OWN_BUILDING'
  | 'POOL_WATER'
  | 'EASEMENT_LINE'
  | 'EXEMPT_ZONE'
  | 'TIMBER_DEPOT';

export type SurveyTargetMode = 'PARCEL_BOUNDARY' | 'EXISTING_ELEMENT' | 'NEW_ELEMENT';

export interface SelectableParcelElementOption {
  id: string;
  kind: Exclude<FieldElementKind, 'PARCEL_BOUNDARY'>;
  labelPt: string;
  geometryType: 'POLYGON' | 'POLYLINE';
  minVertices: 2 | 3;
  vertices: LatLon[];
}

export interface SurveyStoppingPoint {
  id: string;
  index: number;
  code: string;
  labelPt: string;
  originalWgs84: LatLon | null;
  surveyedWgs84: LatLon | null;
  effectiveWgs84: LatLon;
  accuracyM: number | null;
  elevationM: number | null;
  elevationSource: 'LIDAR_MDT_2M' | 'CLINOMETER_CHAIN' | 'GPS_ALTITUDE' | 'ESTIMATED' | null;
  segmentPitchDeg: number | null;
  segmentSlopePct: number | null;
  sightingAzimuthDeg: number | null;
  photoIds: string[];
  visited: boolean;
}

export function listSelectableParcelElements(
  parcel: ParcelRecord
): SelectableParcelElementOption[] {
  const ctx =
    parcel.vectorContext ??
    synthesizeDeterministicCadastreContext({
      parcelVertices: parcel.vertices,
      buildingCenter: parcel.buildingCenter,
      hasEredesLine: parcel.hasEredesLine,
      eredesType: parcel.eredesType,
      hasProtectedOaks: parcel.hasProtectedOaks,
    });

  const items: SelectableParcelElementOption[] = [];

  for (const b of ctx.buildings ?? []) {
    if (b.role !== 'OWN' || !Array.isArray(b.footprint) || b.footprint.length < 3) continue;
    items.push({
      id: b.id,
      kind: 'OWN_BUILDING',
      labelPt: `${b.label} (${Math.round(b.areaM2)} m²)`,
      geometryType: 'POLYGON',
      minVertices: 3,
      vertices: b.footprint,
    });
  }

  for (const td of ctx.timberDepots ?? []) {
    if (!Array.isArray(td.footprint) || td.footprint.length < 3) continue;
    items.push({
      id: td.id,
      kind: 'TIMBER_DEPOT',
      labelPt: td.label,
      geometryType: 'POLYGON',
      minVertices: 3,
      vertices: td.footprint,
    });
  }

  for (const e of ctx.easements ?? []) {
    if (!Array.isArray(e.centerline) || e.centerline.length < 2) continue;
    items.push({
      id: e.id,
      kind: 'EASEMENT_LINE',
      labelPt: e.label,
      geometryType: 'POLYLINE',
      minVertices: 2,
      vertices: e.centerline,
    });
  }

  for (const ex of ctx.exemptFeatures ?? []) {
    const kind: SelectableParcelElementOption['kind'] =
      ex.category === 'IMPERVIOUS_WATER' ? 'POOL_WATER' : 'EXEMPT_ZONE';
    if (Array.isArray(ex.polygon) && ex.polygon.length >= 3) {
      items.push({
        id: ex.id,
        kind,
        labelPt: ex.label,
        geometryType: 'POLYGON',
        minVertices: 3,
        vertices: ex.polygon,
      });
    } else if (Array.isArray(ex.centerline) && ex.centerline.length >= 2) {
      items.push({
        id: ex.id,
        kind,
        labelPt: ex.label,
        geometryType: 'POLYLINE',
        minVertices: 2,
        vertices: ex.centerline,
      });
    }
  }

  return items;
}

/**
 * Estimates baseline vertex elevation (m) from the parcel's official DGT MDT LiDAR 2m metadata
 * when available, giving each vertex a realistic topographic baseline before clinometer sighting.
 */
export function estimateBaselineVertexElevationM(
  parcel: Pick<ParcelRecord, 'vertices' | 'elevationMeta' | 'spatial'>,
  pointWgs84: LatLon
): { elevationM: number; source: 'LIDAR_MDT_2M' | 'ESTIMATED' } {
  const meta = parcel.elevationMeta;
  if (!meta || !Number.isFinite(meta.minElevationM) || !Number.isFinite(meta.maxElevationM)) {
    return { elevationM: 145.0, source: 'ESTIMATED' };
  }
  const allPts = (parcel.vertices ?? []).map(wgs84ToPtTm06);
  if (allPts.length < 2) {
    return {
      elevationM: Number(((meta.minElevationM + meta.maxElevationM) / 2).toFixed(1)),
      source: 'LIDAR_MDT_2M',
    };
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of allPts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const pt3763 = wgs84ToPtTm06(pointWgs84);
  const spanY = Math.max(1, maxY - minY);
  const ratio = Math.max(0, Math.min(1, (pt3763.y - minY) / spanY));
  const elev = meta.minElevationM + ratio * (meta.maxElevationM - meta.minElevationM);
  return {
    elevationM: Number(elev.toFixed(1)),
    source: 'LIDAR_MDT_2M',
  };
}

export function buildFieldStoppingPoints(params: {
  parcel: ParcelRecord;
  targetMode: SurveyTargetMode;
  selectedElementId?: string | null;
  codePrefix?: string;
}): SurveyStoppingPoint[] {
  const { parcel, targetMode, selectedElementId } = params;

  if (targetMode === 'NEW_ELEMENT') {
    return [];
  }

  let sourceVertices: LatLon[] = parcel.vertices ?? [];
  let prefix = params.codePrefix ?? 'V';
  let baseTitle = 'Marco Estrema';

  if (targetMode === 'EXISTING_ELEMENT' && selectedElementId) {
    const found = listSelectableParcelElements(parcel).find((el) => el.id === selectedElementId);
    if (found) {
      sourceVertices = found.vertices;
      prefix = 'P';
      baseTitle = found.labelPt.split(' (')[0];
    }
  }

  return sourceVertices.map((pt, idx) => {
    const baseElev = estimateBaselineVertexElevationM(parcel, pt);
    return {
      id: `stop-${targetMode.toLowerCase()}-${selectedElementId || 'parcel'}-${idx + 1}`,
      index: idx,
      code: `${prefix}${idx + 1}`,
      labelPt: `${baseTitle} · ${prefix}${idx + 1}`,
      originalWgs84: pt,
      surveyedWgs84: null,
      effectiveWgs84: pt,
      accuracyM: null,
      elevationM: baseElev.elevationM,
      elevationSource: baseElev.source,
      segmentPitchDeg: null,
      segmentSlopePct: null,
      sightingAzimuthDeg: null,
      photoIds: [],
      visited: false,
    };
  });
}

export interface WaypointNavigationGuidance {
  distanceM: number;
  bearingTrueNorthDeg: number;
  relativeTurnDeg: number;
  cardinalPt: string;
  arrived: boolean;
  instructionPt: string;
}

export function computeWaypointGuidance3763(params: {
  currentPositionWgs84: LatLon;
  headingTrueNorthDeg: number;
  targetPointWgs84: LatLon;
  targetLabelPt: string;
}): WaypointNavigationGuidance {
  const cur3763 = wgs84ToPtTm06(params.currentPositionWgs84);
  const tgt3763 = wgs84ToPtTm06(params.targetPointWgs84);
  const distanceM = Number(Math.hypot(tgt3763.x - cur3763.x, tgt3763.y - cur3763.y).toFixed(1));
  const bearingTrueNorthDeg = computeBearingTrueNorth3763(cur3763, tgt3763);
  const cardinalPt = bearingToCardinalPt(bearingTrueNorthDeg);

  const rawDiff = bearingTrueNorthDeg - params.headingTrueNorthDeg;
  const relativeTurnDeg = Number(((((rawDiff + 540) % 360) - 180)).toFixed(1));
  const arrived = distanceM <= STOPPING_POINT_ARRIVAL_RADIUS_M;

  let instructionPt = `Siga ${distanceM.toFixed(1)} m para ${cardinalPt} (${Math.round(bearingTrueNorthDeg)}°) até ${params.targetLabelPt}`;
  if (arrived) {
    instructionPt = `No ponto de paragem ${params.targetLabelPt} (${distanceM.toFixed(1)} m) — pronto a marcar vértice, declive ou foto`;
  }

  return {
    distanceM,
    bearingTrueNorthDeg,
    relativeTurnDeg,
    cardinalPt,
    arrived,
    instructionPt,
  };
}

export interface ClinometerSightingMeasurement {
  clampedPitchDeg: number;
  slopePct: number;
  absSlopePct: number;
  horizontalDistanceM: number;
  deltaZM: number;
  projectedNextElevationM: number | null;
  dl82Class: Dl82SlopeClassSpec;
  directionLabelPt: 'Subida' | 'Descida' | 'Nivelado';
}

/**
 * Converts camera clinometer pitch angle (`-65°..+65°`, where `0°` is level horizon)
 * and horizontal metric distance to the next stopping point into longitudinal slope `%`,
 * vertical elevation difference `ΔZ` (m), and DL n.º 82/2021 slope classification.
 */
export function computeClinometerSlopeAndElevation(params: {
  pitchDeg: number;
  fromPointWgs84: LatLon;
  toPointWgs84?: LatLon | null;
  currentElevationM?: number | null;
}): ClinometerSightingMeasurement {
  const clampedPitchDeg = Number(
    Math.max(-65, Math.min(65, Number.isFinite(params.pitchDeg) ? params.pitchDeg : 0)).toFixed(1)
  );
  const rad = (clampedPitchDeg * Math.PI) / 180;
  const slopePct = Number((Math.tan(rad) * 100).toFixed(1));
  const absSlopePct = Number(Math.abs(slopePct).toFixed(1));
  const dl82Class = classifyDl82TerrainSlope(absSlopePct);

  let horizontalDistanceM = 15;
  if (params.toPointWgs84) {
    const a = wgs84ToPtTm06(params.fromPointWgs84);
    const b = wgs84ToPtTm06(params.toPointWgs84);
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > 0.4) {
      horizontalDistanceM = Number(d.toFixed(1));
    }
  }

  const deltaZM = Number((horizontalDistanceM * Math.tan(rad)).toFixed(2));
  const projectedNextElevationM =
    typeof params.currentElevationM === 'number' && Number.isFinite(params.currentElevationM)
      ? Number((params.currentElevationM + deltaZM).toFixed(1))
      : null;

  const directionLabelPt: ClinometerSightingMeasurement['directionLabelPt'] =
    clampedPitchDeg > 1.0 ? 'Subida' : clampedPitchDeg < -1.0 ? 'Descida' : 'Nivelado';

  return {
    clampedPitchDeg,
    slopePct,
    absSlopePct,
    horizontalDistanceM,
    deltaZM,
    projectedNextElevationM,
    dl82Class,
    directionLabelPt,
  };
}

/**
 * Extracts stabilized camera pitch angle (in degrees, `-65..+65`, `0°` when phone is held upright aiming horizontally)
 * from standard `DeviceOrientationEvent` (`beta` in portrait `[0..180]`, where `90°` upright = `0°` horizon).
 */
export function deviceOrientationBetaToCameraPitchDeg(betaDeg: number | null | undefined): number {
  if (typeof betaDeg !== 'number' || !Number.isFinite(betaDeg)) return 0;
  // When holding a phone vertically in portrait aiming at the horizon, beta ~= 90°.
  // Tilting phone upward toward an uphill target increases beta (> 90° -> positive uphill pitch).
  // Tilting phone downward toward a downhill target decreases beta (< 90° -> negative downhill pitch).
  const rawPitch = betaDeg - 90;
  return Number(Math.max(-65, Math.min(65, rawPitch)).toFixed(1));
}

export interface SurveySegmentSlopeRow {
  fromCode: string;
  toCode: string;
  distanceM: number;
  fromElevationM: number | null;
  toElevationM: number | null;
  deltaZM: number;
  slopePct: number;
  dl82Class: Dl82SlopeClassSpec;
  measuredViaClinometer: boolean;
}

export interface SurveyElevationProfileSummary {
  minElevationM: number;
  maxElevationM: number;
  reliefM: number;
  weightedAvgSlopePct: number;
  maxSegmentSlopePct: number;
  dominantDl82Class: Dl82SlopeClassSpec;
  measuredSegmentsCount: number;
  segments: SurveySegmentSlopeRow[];
}

export function computeSurveyElevationProfile(params: {
  stoppingPoints: ReadonlyArray<SurveyStoppingPoint>;
  closeLoop: boolean;
  fallbackAvgSlopePct: number;
}): SurveyElevationProfileSummary {
  const pts = params.stoppingPoints;
  const elevations = pts
    .map((p) => p.elevationM)
    .filter((e): e is number => typeof e === 'number' && Number.isFinite(e));

  const minElevationM =
    elevations.length > 0 ? Number(Math.min(...elevations).toFixed(1)) : 120;
  const maxElevationM =
    elevations.length > 0 ? Number(Math.max(...elevations).toFixed(1)) : 120;
  const reliefM = Number(Math.max(0, maxElevationM - minElevationM).toFixed(1));

  const segments: SurveySegmentSlopeRow[] = [];
  if (pts.length >= 2) {
    const edgeCount = params.closeLoop && pts.length >= 3 ? pts.length : pts.length - 1;
    for (let i = 0; i < edgeCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const a3763 = wgs84ToPtTm06(a.effectiveWgs84);
      const b3763 = wgs84ToPtTm06(b.effectiveWgs84);
      const distM = Number(Math.max(0.5, Math.hypot(b3763.x - a3763.x, b3763.y - a3763.y)).toFixed(1));

      let slopePct = 0;
      let deltaZM = 0;
      let measuredViaClinometer = false;

      if (typeof a.segmentSlopePct === 'number' && Number.isFinite(a.segmentSlopePct)) {
        slopePct = Number(Math.abs(a.segmentSlopePct).toFixed(1));
        deltaZM = Number(((a.segmentSlopePct / 100) * distM).toFixed(2));
        measuredViaClinometer = true;
      } else if (
        typeof a.elevationM === 'number' &&
        typeof b.elevationM === 'number' &&
        Number.isFinite(a.elevationM) &&
        Number.isFinite(b.elevationM)
      ) {
        deltaZM = Number((b.elevationM - a.elevationM).toFixed(2));
        slopePct = Number(Math.min(100, (Math.abs(deltaZM) / distM) * 100).toFixed(1));
      } else {
        slopePct = Number(Math.max(0, params.fallbackAvgSlopePct).toFixed(1));
        deltaZM = Number(((slopePct / 100) * distM).toFixed(2));
      }

      segments.push({
        fromCode: a.code,
        toCode: b.code,
        distanceM: distM,
        fromElevationM: a.elevationM,
        toElevationM: b.elevationM,
        deltaZM,
        slopePct,
        dl82Class: classifyDl82TerrainSlope(slopePct),
        measuredViaClinometer,
      });
    }
  }

  let totalLengthM = 0;
  let weightedSlopeSum = 0;
  let maxSegmentSlopePct = 0;
  let measuredSegmentsCount = 0;

  for (const seg of segments) {
    totalLengthM += seg.distanceM;
    weightedSlopeSum += seg.slopePct * seg.distanceM;
    if (seg.slopePct > maxSegmentSlopePct) maxSegmentSlopePct = seg.slopePct;
    if (seg.measuredViaClinometer) measuredSegmentsCount += 1;
  }

  const weightedAvgSlopePct =
    totalLengthM > 0
      ? Number((weightedSlopeSum / totalLengthM).toFixed(1))
      : Number(Math.max(0, params.fallbackAvgSlopePct).toFixed(1));

  return {
    minElevationM,
    maxElevationM,
    reliefM,
    weightedAvgSlopePct,
    maxSegmentSlopePct: Number(maxSegmentSlopePct.toFixed(1)),
    dominantDl82Class: classifyDl82TerrainSlope(weightedAvgSlopePct),
    measuredSegmentsCount,
    segments,
  };
}

export interface NewFieldElementConfig {
  kind: FieldElementKind;
  labelPt: string;
  roofMaterial?: RoofMaterialType;
  easementCategory?: EasementCategory;
  easementHalfWidthM?: number;
  exemptCategory?: ExemptFeatureCategory;
  exemptHalfWidthM?: number;
}

export interface ApplyFieldSurveyResult {
  ok: boolean;
  parcel: ParcelRecord;
  summaryPt: string;
  errorPt?: string;
  createdOrUpdatedElementId?: string;
}

function computeFootprintAreaM2(footprint: LatLon[]): number {
  const mp = latLonRingToMultiPolygon3763(footprint);
  return Math.max(4, Math.round(computeMultiPolygonArea3763(mp)));
}

export function applyFieldSurveySessionToParcel(params: {
  parcel: ParcelRecord;
  targetMode: SurveyTargetMode;
  selectedElementId?: string | null;
  newElementConfig?: NewFieldElementConfig;
  stoppingPoints: ReadonlyArray<SurveyStoppingPoint>;
  updateParcelSlopeFromSurvey?: boolean;
  nowIso?: string;
}): ApplyFieldSurveyResult {
  const { parcel, targetMode, selectedElementId, newElementConfig, stoppingPoints } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();

  const effectiveKind: FieldElementKind =
    targetMode === 'PARCEL_BOUNDARY'
      ? 'PARCEL_BOUNDARY'
      : targetMode === 'NEW_ELEMENT'
        ? (newElementConfig?.kind ?? 'OWN_BUILDING')
        : (listSelectableParcelElements(parcel).find((e) => e.id === selectedElementId)?.kind ??
          'OWN_BUILDING');

  const isLinearKind =
    effectiveKind === 'EASEMENT_LINE' ||
    (effectiveKind === 'EXEMPT_ZONE' &&
      targetMode === 'NEW_ELEMENT' &&
      newElementConfig?.exemptCategory === 'RIPARIAN_WATERWAY');

  const minRequired = isLinearKind ? 2 : 3;
  const vertices = stoppingPoints.map((p) => p.effectiveWgs84);

  if (vertices.length < minRequired) {
    return {
      ok: false,
      parcel,
      summaryPt: '',
      errorPt: `Marque pelo menos ${minRequired} pontos de paragem no terreno para guardar este elemento.`,
    };
  }

  // Validate every surveyed point against the 35m parcel privacy geofence
  for (const pt of stoppingPoints) {
    if (!pt.surveyedWgs84) continue;
    const check = evaluateParcelPrivacyGeofence3763({
      parcel,
      positionWgs84: pt.surveyedWgs84,
    });
    if (!check.allowed) {
      return {
        ok: false,
        parcel,
        summaryPt: '',
        errorPt: `O ponto ${pt.code} excede o limite de privacidade de ${PARCEL_PRIVACY_BUFFER_M} m em redor do terreno.`,
      };
    }
  }

  const baseCtx: ParcelVectorContext =
    parcel.vectorContext ??
    synthesizeDeterministicCadastreContext({
      parcelVertices: parcel.vertices,
      buildingCenter: parcel.buildingCenter,
      hasEredesLine: parcel.hasEredesLine,
      eredesType: parcel.eredesType,
      hasProtectedOaks: parcel.hasProtectedOaks,
    });

  let nextVertices = parcel.vertices;
  let nextBuildingCenter = parcel.buildingCenter;
  let nextCtx: ParcelVectorContext = {
    ...baseCtx,
    detectedAtIso: nowIso,
    humanVerifiedCount: (baseCtx.humanVerifiedCount ?? 0) + 1,
  };

  let createdOrUpdatedElementId: string | undefined;
  let actionSummaryPt = '';

  if (
    targetMode === 'PARCEL_BOUNDARY' ||
    (targetMode === 'NEW_ELEMENT' && effectiveKind === 'PARCEL_BOUNDARY')
  ) {
    nextVertices = vertices;
    const metrics = computePolygonMetrics3763(nextVertices);
    actionSummaryPt = `Estrema do terreno levantada no campo (${nextVertices.length} marcos · ${metrics.areaM2.toLocaleString('pt-PT')} m²).`;
  } else if (targetMode === 'EXISTING_ELEMENT' && selectedElementId) {
    createdOrUpdatedElementId = selectedElementId;
    nextCtx = {
      ...nextCtx,
      buildings: (nextCtx.buildings ?? []).map((b) => {
        if (b.id !== selectedElementId) return b;
        const areaM2 = computeFootprintAreaM2(vertices);
        actionSummaryPt = `Elemento "${b.label}" atualizado no terreno (${vertices.length} vértices · ${areaM2} m²).`;
        return {
          ...b,
          footprint: vertices,
          areaM2,
          distanceToParcelEdgeM: 0,
          source: 'USER_DEFINED',
        };
      }),
      timberDepots: (nextCtx.timberDepots ?? []).map((td) => {
        if (td.id !== selectedElementId) return td;
        actionSummaryPt = `Elemento "${td.label}" atualizado no terreno (${vertices.length} vértices).`;
        return {
          ...td,
          footprint: vertices,
          source: 'USER_DEFINED',
        };
      }),
      easements: (nextCtx.easements ?? []).map((e) => {
        if (e.id !== selectedElementId) return e;
        actionSummaryPt = `Traçado "${e.label}" atualizado no terreno (${vertices.length} pontos).`;
        return {
          ...e,
          centerline: vertices,
          source: 'USER_DEFINED',
        };
      }),
      exemptFeatures: (nextCtx.exemptFeatures ?? []).map((ex) => {
        if (ex.id !== selectedElementId) return ex;
        actionSummaryPt = `Zona "${ex.label}" atualizada no terreno (${vertices.length} pontos).`;
        if (Array.isArray(ex.polygon) && ex.polygon.length >= 3) {
          return { ...ex, polygon: vertices, source: 'USER_DEFINED' };
        }
        return { ...ex, centerline: vertices, source: 'USER_DEFINED' };
      }),
    };
  } else if (targetMode === 'NEW_ELEMENT') {
    const cfg = newElementConfig ?? {
      kind: 'OWN_BUILDING',
      labelPt: 'Construção Levantada no Terreno',
    };
    const stampId = `field-${cfg.kind.toLowerCase()}-${Date.now().toString(36)}`;
    createdOrUpdatedElementId = stampId;

    if (cfg.kind === 'OWN_BUILDING') {
      const areaM2 = computeFootprintAreaM2(vertices);
      const label = cfg.labelPt.trim() || 'Edifício Levantado c/ GPS';
      const newBldg: DetectedVectorBuilding = {
        id: stampId,
        role: 'OWN',
        structureType: 'STANDARD_BUILDING_2M',
        roofMaterial: cfg.roofMaterial ?? 'TERRACOTTA_TILE',
        label,
        source: 'USER_DEFINED',
        footprint: vertices,
        areaM2,
        distanceToParcelEdgeM: 0,
      };
      nextCtx = {
        ...nextCtx,
        buildings: [...(nextCtx.buildings ?? []), newBldg],
      };
      // Center primary building anchor if first own building
      if (!(nextCtx.buildings ?? []).some((b) => b.role === 'OWN' && b.id !== stampId)) {
        const sumLat = vertices.reduce((acc, v) => acc + v.lat, 0);
        const sumLon = vertices.reduce((acc, v) => acc + v.lon, 0);
        nextBuildingCenter = {
          lat: Number((sumLat / vertices.length).toFixed(6)),
          lon: Number((sumLon / vertices.length).toFixed(6)),
        };
      }
      actionSummaryPt = `Novo edifício "${label}" demarcado no terreno (${vertices.length} cantos · ${areaM2} m²).`;
    } else if (cfg.kind === 'POOL_WATER') {
      const areaM2 = computeFootprintAreaM2(vertices);
      const label = cfg.labelPt.trim() || 'Piscina / Tanque Levantado no Terreno';
      const newExemptWater: DetectedExemptFeature = {
        id: stampId,
        category: 'IMPERVIOUS_WATER',
        label,
        legalBasis: 'Plano de água incombustível levantado no terreno (Despacho n.º 675/2026)',
        polygon: vertices,
        source: 'USER_DEFINED',
      };
      nextCtx = {
        ...nextCtx,
        exemptFeatures: [...(nextCtx.exemptFeatures ?? []), newExemptWater],
      };
      actionSummaryPt = `Novo plano de água "${label}" demarcado no terreno (${areaM2} m²).`;
    } else if (cfg.kind === 'TIMBER_DEPOT') {
      const label = cfg.labelPt.trim() || 'Depósito de Lenha / Madeira';
      const depot: DetectedTimberDepot = {
        id: stampId,
        label,
        structureType: 'TIMBER_DEPOT_10M_BARE',
        footprint: vertices,
        bufferRadiusM: 10,
        source: 'USER_DEFINED',
      };
      nextCtx = {
        ...nextCtx,
        timberDepots: [...(nextCtx.timberDepots ?? []), depot],
      };
      actionSummaryPt = `Depósito "${label}" demarcado no terreno (faixa mineral 10 m).`;
    } else if (cfg.kind === 'EASEMENT_LINE') {
      const cat = cfg.easementCategory ?? 'PUBLIC_ROAD';
      const halfW = cfg.easementHalfWidthM ?? 5;
      const label = cfg.labelPt.trim() || 'Caminho / Servidão Levantado no Terreno';
      const easement: DetectedLinearEasement = {
        id: stampId,
        category: cat,
        installationType: 'AEREO',
        label,
        operatorLabel: cat === 'PUBLIC_ROAD' ? 'Rede Viária / Caminho' : 'Operador de Rede',
        bufferHalfWidthM: halfW,
        centerline: vertices,
        source: 'USER_DEFINED',
      };
      nextCtx = {
        ...nextCtx,
        easements: [...(nextCtx.easements ?? []), easement],
      };
      actionSummaryPt = `Traçado "${label}" demarcado no terreno (${vertices.length} pontos).`;
    } else if (cfg.kind === 'EXEMPT_ZONE') {
      const exCat = cfg.exemptCategory ?? 'IRRIGATED_AGRICULTURE';
      const label = cfg.labelPt.trim() || 'Zona Agrícola / Galeria Ripícola Isenta';
      const exemptFeat: DetectedExemptFeature =
        exCat === 'RIPARIAN_WATERWAY'
          ? {
              id: stampId,
              category: 'RIPARIAN_WATERWAY',
              label,
              legalBasis: 'Linha de água / galeria ripícola levantada no terreno (DL n.º 82/2021)',
              bufferHalfWidthM: cfg.exemptHalfWidthM ?? 5,
              centerline: vertices,
              source: 'USER_DEFINED',
            }
          : {
              id: stampId,
              category: exCat,
              label,
              legalBasis: 'Área agrícola regada / superfície isenta levantada no terreno',
              polygon: vertices,
              source: 'USER_DEFINED',
            };
      nextCtx = {
        ...nextCtx,
        exemptFeatures: [...(nextCtx.exemptFeatures ?? []), exemptFeat],
      };
      actionSummaryPt = `Zona isenta "${label}" demarcada no terreno (${vertices.length} pontos).`;
    }
  }

  const profile = computeSurveyElevationProfile({
    stoppingPoints,
    closeLoop: !isLinearKind,
    fallbackAvgSlopePct: parcel.avgSlopePct,
  });

  const hasSurveyedSlopeOrElevation =
    params.updateParcelSlopeFromSurvey !== false &&
    (profile.measuredSegmentsCount > 0 ||
      stoppingPoints.some((p) => p.elevationSource === 'CLINOMETER_CHAIN' || p.elevationSource === 'GPS_ALTITUDE'));

  const nextAvgSlopePct = hasSurveyedSlopeOrElevation
    ? profile.weightedAvgSlopePct
    : parcel.avgSlopePct;

  const nextElevationMeta: ParcelRecord['elevationMeta'] = hasSurveyedSlopeOrElevation
    ? {
        minElevationM: profile.minElevationM,
        maxElevationM: profile.maxElevationM,
        reliefM: profile.reliefM,
        aspectLabelPt: parcel.elevationMeta?.aspectLabelPt ?? 'Levantamento Direto no Terreno',
        sourceLabel:
          profile.measuredSegmentsCount > 0
            ? `Clinómetro Ótico de Campo + GPS/MDT (${profile.measuredSegmentsCount} troços medidos)`
            : (parcel.elevationMeta?.sourceLabel ?? 'Altimetria de Campo + MDT LiDAR 2m'),
        sampledPointsCount: stoppingPoints.length,
      }
    : parcel.elevationMeta;

  const recomputedSpatial = computeParcelFgc({
    vertices: nextVertices,
    buildingCenter: nextBuildingCenter,
    landClass: parcel.landClass,
    hasEredesLine: parcel.hasEredesLine,
    eredesType: parcel.eredesType,
    vectorContext: nextCtx,
  });

  const nextParcel: ParcelRecord = {
    ...parcel,
    vertices: nextVertices,
    buildingCenter: nextBuildingCenter,
    avgSlopePct: nextAvgSlopePct,
    reliefM: nextElevationMeta?.reliefM ?? parcel.reliefM,
    elevationMeta: nextElevationMeta,
    vectorContext: nextCtx,
    spatial: recomputedSpatial,
    clientRevision: (parcel.clientRevision ?? 1) + 1,
    updatedAtIso: nowIso,
    dirtyOffline: true,
  };

  const slopeSuffix =
    profile.measuredSegmentsCount > 0
      ? ` Declive médio atualizado para ${nextAvgSlopePct}% (${profile.dominantDl82Class.codePt} · ΔZ ${profile.reliefM} m).`
      : '';

  return {
    ok: true,
    parcel: nextParcel,
    summaryPt: `${actionSummaryPt}${slopeSuffix}`,
    createdOrUpdatedElementId,
  };
}
