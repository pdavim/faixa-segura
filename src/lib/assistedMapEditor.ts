import * as polygonClippingNs from 'polygon-clipping';
import type { MultiPolygon, Pair } from 'polygon-clipping';
import type {
  CustomLegalZoneLabels,
  DetectedExemptFeature,
  DetectedLinearEasement,
  DetectedPoolOrWaterBody,
  DetectedRoofStructure,
  DetectedTreeCrown,
  DetectedVectorBuilding,
  EasementCategory,
  ExemptFeatureCategory,
  LatLon,
  LegalZoneKey,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  RoofMaterialType,
  ZoneCvComplianceMetrics,
} from '../types/domain.ts';
import {
  cleanOpenRing3763,
  computeExternalPolygonDistanceToParcel3763,
  computeMultiPolygonArea3763,
  latLonRingToMultiPolygon3763,
  projectWgs84ToPtTm06Exact,
  ptTm06ToWgs84,
} from './booleanSpatialEngine.ts';
import { computeParcelFgc } from './spatialEngine.ts';
import { synthesizeDeterministicCadastreContext } from './vectorContextIngestor.ts';

const pc: typeof polygonClippingNs =
  (polygonClippingNs as unknown as { default?: typeof polygonClippingNs }).default ??
  polygonClippingNs;

export type AssistedSubTool =
  | 'REVIEW'
  | 'OWN_BUILDING'
  | 'NEIGHBOR_BUILDING'
  | 'POOL_WATER'
  | 'OWN_BOUNDARY'
  | 'NEIGHBOR_BOUNDARY'
  | 'EASEMENT_LINE'
  | 'EXEMPT_ZONE';

export type BuildingDrawStyle = 'STAMP_1CLICK' | 'POLYGON';

export type EasementPresetCode = 'EREDES_MT' | 'EREDES_AT' | 'REN_MAT' | 'PUBLIC_ROAD';

export type ExemptPresetCode = 'RIPARIAN_WATERWAY' | 'IRRIGATED_AGRICULTURE' | 'IMPERVIOUS_WATER';

export const ROOF_MATERIAL_LABELS_PT: Record<RoofMaterialType, string> = {
  TERRACOTTA_TILE: 'Telha Cerâmica',
  CEMENT_CONCRETE: 'Cimento / Laje',
  LIGHT_CONCRETE_WHITEWASH: 'Cobertura Clara / Anexo',
  SLATE_DARK_METAL: 'Chapa / Ardósia',
};

export const DEFAULT_LEGAL_ZONE_LABELS_PT: Record<LegalZoneKey, string> = {
  ZONE_1: 'Zona 1 · Interface Imediata (0–2 m)',
  ZONE_2: 'Zona 2 · Interface Próxima (2–10 m)',
  ZONE_3: 'Zona 3 · Interface Alargada (10–50 m)',
  EASEMENTS: 'Servidões de Terceiros (E-REDES / Vias)',
  EXEMPT: 'Zona Isenta & Superfícies Incombustíveis',
  NEIGHBOR_OVERFLOW: 'Transbordo de Faixa no Vizinho',
};

export function resolveLegalZoneDisplayLabel(
  parcel: Pick<ParcelRecord, 'customZoneLabels'> | undefined,
  zoneKey: LegalZoneKey
): string {
  const custom = parcel?.customZoneLabels?.[zoneKey]?.trim();
  return custom && custom.length > 0 ? custom : DEFAULT_LEGAL_ZONE_LABELS_PT[zoneKey];
}

export const EASEMENT_PRESETS: Record<
  EasementPresetCode,
  {
    category: EasementCategory;
    labelPt: string;
    operatorLabel: string;
    defaultHalfWidthM: number;
  }
> = {
  EREDES_MT: {
    category: 'EREDES_MT_AT',
    labelPt: 'Linha Aérea E-REDES Média Tensão (15–30 kV)',
    operatorLabel: 'E-REDES Distribuição Elétrica',
    defaultHalfWidthM: 4.25,
  },
  EREDES_AT: {
    category: 'EREDES_MT_AT',
    labelPt: 'Linha Aérea E-REDES Alta Tensão (60 kV)',
    operatorLabel: 'E-REDES Distribuição Elétrica',
    defaultHalfWidthM: 5.0,
  },
  REN_MAT: {
    category: 'REN_MAT',
    labelPt: 'Linha REN Muito Alta Tensão (150–400 kV)',
    operatorLabel: 'REN Rede Elétrica Nacional',
    defaultHalfWidthM: 14.0,
  },
  PUBLIC_ROAD: {
    category: 'PUBLIC_ROAD',
    labelPt: 'Estrada / Caminho Municipal Público',
    operatorLabel: 'Câmara Municipal / IP',
    defaultHalfWidthM: 5.0,
  },
};

export const EXEMPT_PRESETS: Record<
  ExemptPresetCode,
  {
    category: ExemptFeatureCategory;
    labelPt: string;
    legalBasis: string;
    minPoints: 2 | 3;
    defaultHalfWidthM?: number;
  }
> = {
  RIPARIAN_WATERWAY: {
    category: 'RIPARIAN_WATERWAY',
    labelPt: 'Ribeira / Linha de Água (Galeria Ripícola)',
    legalBasis: 'Proteção de vegetação ripícola (Art.º 49.º DL 82/2021 & Lei da Água)',
    minPoints: 2,
    defaultHalfWidthM: 5.0,
  },
  IRRIGATED_AGRICULTURE: {
    category: 'IRRIGATED_AGRICULTURE',
    labelPt: 'Pomar / Olival / Cultura Agrícola Regada',
    legalBasis: 'Solo agrícola cultivado isento de desbaste florestal (DL 82/2021)',
    minPoints: 3,
  },
  IMPERVIOUS_WATER: {
    category: 'IMPERVIOUS_WATER',
    labelPt: 'Piscina / Tanque / Espelho de Água Incombustível',
    legalBasis:
      'Superfície aquática/incombustível isenta de roça (Despacho n.º 675/2026) & Reserva Hídrica Privada',
    minPoints: 3,
  },
};

/**
 * Ensures a parcel always has an initialized `ParcelVectorContext` before applying Human-in-the-Loop edits.
 */
export function ensureParcelVectorContext(parcel: ParcelRecord): ParcelVectorContext {
  if (parcel.vectorContext) {
    return {
      ...parcel.vectorContext,
      buildings: [...parcel.vectorContext.buildings],
      easements: [...parcel.vectorContext.easements],
      exemptFeatures: [...parcel.vectorContext.exemptFeatures],
      neighborParcels: parcel.vectorContext.neighborParcels
        ? [...parcel.vectorContext.neighborParcels]
        : [],
    };
  }
  return synthesizeDeterministicCadastreContext({
    parcelVertices: parcel.vertices,
    buildingCenter: parcel.buildingCenter,
    hasEredesLine: parcel.hasEredesLine,
    eredesType: parcel.eredesType,
    hasProtectedOaks: parcel.hasProtectedOaks,
  });
}

/**
 * Counts how many active vector or CV elements have been manually verified or created by the user.
 */
export function countHumanVerifiedEdits(
  ctx?: ParcelVectorContext,
  cv?: ParcelOrthophotoCvAnalysis
): number {
  let total = 0;
  if (ctx) {
    total += ctx.buildings.filter((b) => b.source === 'USER_DEFINED').length;
    total += ctx.easements.filter((e) => e.source === 'USER_DEFINED').length;
    total += ctx.exemptFeatures.filter((ex) => ex.source === 'USER_DEFINED').length;
    total += (ctx.neighborParcels ?? []).filter((np) => np.id.startsWith('user-nb-')).length;
  }
  if (cv) {
    total += cv.detectedRoofs.filter(
      (r) => r.reviewStatus === 'ACCEPTED' || r.reviewStatus === 'DISMISSED'
    ).length;
    total += cv.crowns.filter((c) => Boolean(c.humanOverride)).length;
  }
  return total;
}

/**
 * Builds an exact metric rectangular building footprint centered at `centerWgs84` in EPSG:3763 meters.
 */
export function buildRectangularFootprintAtWgs84(
  centerWgs84: LatLon,
  widthM = 8.5,
  heightM = 6.5
): LatLon[] {
  const [cx, cy] = projectWgs84ToPtTm06Exact(centerWgs84);
  const hw = Math.max(1.5, widthM / 2);
  const hh = Math.max(1.5, heightM / 2);
  return [
    ptTm06ToWgs84([cx - hw, cy - hh]),
    ptTm06ToWgs84([cx + hw, cy - hh]),
    ptTm06ToWgs84([cx + hw, cy + hh]),
    ptTm06ToWgs84([cx - hw, cy + hh]),
  ];
}

function buildHumanContextSummaryPt(ctx: ParcelVectorContext, cv?: ParcelOrthophotoCvAnalysis): string {
  const userCount = countHumanVerifiedEdits(ctx, cv);
  const basePrefix =
    ctx.sourceMode === 'LIVE_OVERPASS_WFS'
      ? 'OSM Overpass + Edição Assistida'
      : 'Cadastro + Edição Assistida';
  return `${basePrefix} (${ctx.buildings.length} edifícios · ${ctx.easements.length} servidões · ${ctx.exemptFeatures.length} isenções${userCount > 0 ? ` · ${userCount} validado(s) manualmente` : ''})`;
}

/**
 * Recomputes CV compliance summary & counters deterministically after user roof/crown reviews.
 */
export function recomputeCvComplianceSummary(
  cv: ParcelOrthophotoCvAnalysis
): ParcelOrthophotoCvAnalysis {
  const unmappedRoofsCount = cv.detectedRoofs.filter(
    (r) => r.isUnmappedInOsm && r.reviewStatus !== 'DISMISSED' && r.reviewStatus !== 'ACCEPTED'
  ).length;

  const zone2CrownsUnder5mCount = cv.crowns.filter(
    (c) =>
      c.zoneCode !== 'OUTSIDE' &&
      c.distanceToBuildingWallM < 5.0 &&
      c.violationRulePt !== null
  ).length;

  const crownSpacingViolationsCount = cv.crowns.filter(
    (c) =>
      (c.zoneCode === 'ZONE_2' || c.zoneCode === 'ZONE_3') &&
      c.distanceToBuildingWallM >= 5.0 &&
      c.violationRulePt !== null &&
      c.violationRulePt.includes('Afastamento')
  ).length;

  const baseZc = cv.zoneCompliance;
  let overallStatus: ZoneCvComplianceMetrics['overallStatus'] = 'COMPLIANT';
  if (zone2CrownsUnder5mCount > 0 || crownSpacingViolationsCount > 0 || !baseZc.zone1Compliant) {
    overallStatus =
      zone2CrownsUnder5mCount > 0 || baseZc.zone1BareMineralPct < 60
        ? 'NON_COMPLIANT'
        : 'ATTENTION';
  } else if (baseZc.zone3ShrubPct > 25 || baseZc.easementCanopyIntrusionPct > 20) {
    overallStatus = 'ATTENTION';
  }

  const protectedOaksMarked = cv.crowns.filter(
    (c) => c.humanOverride === 'PROTECTED_QUERCUS'
  ).length;
  const prunedMarked = cv.crowns.filter((c) => c.humanOverride === 'PRUNED_COMPLIANT').length;

  const auditParts: string[] = [];
  if (!baseZc.zone1Compliant) {
    auditParts.push(`Zona 1 com ${baseZc.zone1BareMineralPct}% inerte (alvo ≥85%)`);
  } else {
    auditParts.push(`Zona 1 conforme (${baseZc.zone1BareMineralPct}% inerte)`);
  }
  if (zone2CrownsUnder5mCount > 0) {
    auditParts.push(`${zone2CrownsUnder5mCount} copa(s) a <5 m da parede`);
  }
  if (crownSpacingViolationsCount > 0) {
    auditParts.push(`${crownSpacingViolationsCount} copa(s) c/ afastamento insuficiente`);
  }
  if (unmappedRoofsCount > 0) {
    auditParts.push(`${unmappedRoofsCount} anexo(s)/edifício(s) omisso(s) no OSM`);
  }
  if (protectedOaksMarked > 0) {
    auditParts.push(`${protectedOaksMarked} quercínea(s) protegida(s) ICNF`);
  }
  if (prunedMarked > 0) {
    auditParts.push(`${prunedMarked} copa(s) desramada(s)/validada(s)`);
  }

  return {
    ...cv,
    unmappedRoofsCount,
    zoneCompliance: {
      ...baseZc,
      zone2CrownsUnder5mCount,
      crownSpacingViolationsCount,
      overallStatus,
      auditSummaryPt: auditParts.join(' · '),
    },
  };
}

/**
 * Recomputes a parcel's exact EPSG:3763 boolean zones (`computeParcelFgc`) and metadata
 * whenever its `vectorContext` or `cvAnalysis` is modified in Human-in-the-Loop mode.
 */
export function recomputeParcelFromEditedContext(
  parcel: ParcelRecord,
  nextContext: ParcelVectorContext,
  nextCv: ParcelOrthophotoCvAnalysis | undefined = parcel.cvAnalysis
): ParcelRecord {
  const refreshedCv = nextCv ? recomputeCvComplianceSummary(nextCv) : undefined;
  const powerEasements = nextContext.easements.filter(
    (e) => e.category === 'EREDES_MT_AT' || e.category === 'REN_MAT'
  );
  const hasPowerEasement = powerEasements.length > 0;
  const maxPowerHalfWidth = powerEasements.reduce(
    (acc, e) => Math.max(acc, e.bufferHalfWidthM),
    0
  );

  const nextEredesType: ParcelRecord['eredesType'] = hasPowerEasement
    ? maxPowerHalfWidth >= 5.0
      ? 'AT 60kV (Faixa 10m)'
      : 'MT 15kV (Faixa 7m)'
    : 'Sem linha aérea';

  const humanCount = countHumanVerifiedEdits(nextContext, refreshedCv);
  const finalizedContext: ParcelVectorContext = {
    ...nextContext,
    detectedAtIso: new Date().toISOString(),
    humanVerifiedCount: humanCount,
    sourceSummaryPt: buildHumanContextSummaryPt(nextContext, refreshedCv),
  };

  // Update primary buildingCenter if own buildings exist
  const firstOwn = finalizedContext.buildings.find(
    (b) => b.role === 'OWN' && b.footprint.length >= 3
  );
  const nextBuildingCenter = firstOwn
    ? {
        lat: Number(
          (
            firstOwn.footprint.reduce((s, p) => s + p.lat, 0) / firstOwn.footprint.length
          ).toFixed(6)
        ),
        lon: Number(
          (
            firstOwn.footprint.reduce((s, p) => s + p.lon, 0) / firstOwn.footprint.length
          ).toFixed(6)
        ),
      }
    : parcel.buildingCenter;

  const nextSpatial = computeParcelFgc({
    vertices: parcel.vertices,
    buildingCenter: nextBuildingCenter,
    landClass: parcel.landClass,
    hasEredesLine: hasPowerEasement,
    eredesType: nextEredesType,
    vectorContext: finalizedContext,
  });

  const hasProtectedCrownOverride =
    refreshedCv?.crowns.some((c) => c.humanOverride === 'PROTECTED_QUERCUS') ?? false;
  const nextHasProtectedOaks = parcel.hasProtectedOaks || hasProtectedCrownOverride;
  const nextOakNotes =
    hasProtectedCrownOverride && !parcel.hasProtectedOaks
      ? 'Sobreiro/Azinheira validado manualmente em ortofoto — abate interdito sem autorização ICNF (DL 169/2001).'
      : parcel.protectedOakNotes;

  return {
    ...parcel,
    buildingCenter: nextBuildingCenter,
    hasEredesLine: hasPowerEasement,
    eredesType: nextEredesType,
    hasProtectedOaks: nextHasProtectedOaks,
    protectedOakNotes: nextOakNotes,
    vectorContext: finalizedContext,
    cvAnalysis: refreshedCv,
    spatial: nextSpatial,
  };
}

/**
 * Adds a user-drawn or 1-click stamped building footprint (`OWN` or `NEIGHBOR`) and recomputes EPSG:3763 zones.
 */
export function addAssistedBuildingToParcel(
  parcel: ParcelRecord,
  params: {
    footprint: LatLon[];
    role?: 'AUTO' | 'OWN' | 'NEIGHBOR';
    roofMaterial?: RoofMaterialType;
    label?: string;
    id?: string;
  }
): ParcelRecord {
  if (!Array.isArray(params.footprint) || params.footprint.length < 3) {
    return parcel;
  }
  const baseCtx = ensureParcelVectorContext(parcel);
  const parcelMp = latLonRingToMultiPolygon3763(parcel.vertices);
  const parcelOpen3763 = cleanOpenRing3763(parcel.vertices.map(projectWgs84ToPtTm06Exact));

  const normFootprint = params.footprint.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));
  const bMp = latLonRingToMultiPolygon3763(normFootprint);
  const areaM2 = Math.max(4, Number(computeMultiPolygonArea3763(bMp).toFixed(1)));
  const bRing3763 = cleanOpenRing3763(normFootprint.map(projectWgs84ToPtTm06Exact));
  const distM = Number(
    computeExternalPolygonDistanceToParcel3763(bRing3763, parcelMp, parcelOpen3763).toFixed(2)
  );

  const resolvedRole: 'OWN' | 'NEIGHBOR' =
    params.role === 'OWN' || params.role === 'NEIGHBOR'
      ? params.role
      : distM <= 0.5
        ? 'OWN'
        : 'NEIGHBOR';

  const matSuffix = params.roofMaterial ? ` · ${ROOF_MATERIAL_LABELS_PT[params.roofMaterial]}` : '';

  const newBuilding: DetectedVectorBuilding = {
    id: params.id ?? `user-bldg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: resolvedRole,
    roofMaterial: params.roofMaterial,
    label:
      params.label?.trim() ||
      (resolvedRole === 'OWN'
        ? `Telhado Próprio (${areaM2.toFixed(0)} m²${matSuffix})`
        : `Telhado Vizinho (${areaM2.toFixed(0)} m²${matSuffix} · ${distM.toFixed(1)} m)`),
    source: 'USER_DEFINED',
    footprint: normFootprint,
    areaM2,
    distanceToParcelEdgeM: resolvedRole === 'OWN' ? 0 : distM,
  };

  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    buildings: [...baseCtx.buildings, newBuilding],
  });
}

/**
 * Adds a user-drawn or 1-click stamped swimming pool / water tank (`IMPERVIOUS_WATER`) and updates EPSG:3763 exemptions.
 */
export function addAssistedPoolToParcel(
  parcel: ParcelRecord,
  params: {
    footprint: LatLon[];
    label?: string;
    id?: string;
  }
): ParcelRecord {
  if (!Array.isArray(params.footprint) || params.footprint.length < 3) {
    return parcel;
  }
  const baseCtx = ensureParcelVectorContext(parcel);
  const normFootprint = params.footprint.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));
  const areaM2 = Math.max(
    4,
    Number(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(normFootprint)).toFixed(1))
  );
  const estVolM3 = Math.max(6, Math.round(areaM2 * 1.45));
  const poolId = params.id ?? `user-pool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const newPoolExempt: DetectedExemptFeature = {
    id: poolId,
    category: 'IMPERVIOUS_WATER',
    label:
      params.label?.trim() ||
      `Piscina / Reserva de Água (${areaM2.toFixed(0)} m² · ~${estVolM3} m³)`,
    legalBasis: EXEMPT_PRESETS.IMPERVIOUS_WATER.legalBasis,
    polygon: normFootprint,
    source: 'USER_DEFINED',
  };

  const centerWgs84: LatLon = {
    lat: Number((normFootprint.reduce((s, p) => s + p.lat, 0) / normFootprint.length).toFixed(6)),
    lon: Number((normFootprint.reduce((s, p) => s + p.lon, 0) / normFootprint.length).toFixed(6)),
  };
  const parcelMp = latLonRingToMultiPolygon3763(parcel.vertices);
  const parcelOpen3763 = cleanOpenRing3763(parcel.vertices.map(projectWgs84ToPtTm06Exact));
  const pRing3763 = cleanOpenRing3763(normFootprint.map(projectWgs84ToPtTm06Exact));
  const distEdge = computeExternalPolygonDistanceToParcel3763(pRing3763, parcelMp, parcelOpen3763);

  const nextWaterPoint =
    estVolM3 >= 8 &&
    (!baseCtx.nearestWaterPoint ||
      baseCtx.nearestWaterPoint.source === 'MUNICIPAL_DFCI_SEED' ||
      distEdge <= baseCtx.nearestWaterPoint.distanceToParcelEdgeM)
      ? {
          id: `wp-${poolId}`,
          code: `PA-USR-${poolId.slice(-5).toUpperCase()}`,
          kind: 'TANQUE' as const,
          operationalOrder: 2 as const,
          labelPt: `${newPoolExempt.label} · Motobomba`,
          coordinatesWgs84: centerWgs84,
          distanceToParcelEdgeM: Math.round(distEdge),
          capacityM3: estVolM3,
          fireTruckAccessible: true,
          source: 'CV_ORTHOPHOTO_25CM' as const,
        }
      : baseCtx.nearestWaterPoint;

  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    nearestWaterPoint: nextWaterPoint,
    exemptFeatures: [...baseCtx.exemptFeatures, newPoolExempt],
  });
}

/**
 * Updates the active parcel's own property boundary vertices (and optional parcel designation) and recomputes all EPSG:3763 zones.
 */
export function updateOwnParcelBoundaryVertices(
  parcel: ParcelRecord,
  nextVertices: LatLon[],
  nextParcelLabel?: string
): ParcelRecord {
  if (!Array.isArray(nextVertices) || nextVertices.length < 3) {
    return parcel;
  }
  const normVertices = nextVertices.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));
  const baseCtx = ensureParcelVectorContext(parcel);
  const parcelMp = latLonRingToMultiPolygon3763(normVertices);
  const parcelOpen3763 = cleanOpenRing3763(normVertices.map(projectWgs84ToPtTm06Exact));

  const updatedBuildings = baseCtx.buildings.map((b) => {
    if (b.footprint.length < 3) return b;
    const bRing3763 = cleanOpenRing3763(b.footprint.map(projectWgs84ToPtTm06Exact));
    const distM = Number(
      computeExternalPolygonDistanceToParcel3763(bRing3763, parcelMp, parcelOpen3763).toFixed(2)
    );
    return {
      ...b,
      distanceToParcelEdgeM: b.role === 'OWN' ? 0 : distM,
    };
  });

  const updatedBaseParcel: ParcelRecord = {
    ...parcel,
    label: nextParcelLabel?.trim() ? nextParcelLabel.trim() : parcel.label,
    vertices: normVertices,
  };

  return recomputeParcelFromEditedContext(updatedBaseParcel, {
    ...baseCtx,
    buildings: updatedBuildings,
  });
}

/**
 * Adds a neighbor property boundary polygon (`vectorContext.neighborParcels`) with custom owner/confrontation label.
 */
export function addAssistedNeighborParcelBoundary(
  parcel: ParcelRecord,
  params: {
    polygon: LatLon[];
    label?: string;
    bupiRef?: string;
    ndvi?: number;
    id?: string;
  }
): ParcelRecord {
  if (!Array.isArray(params.polygon) || params.polygon.length < 3) {
    return parcel;
  }
  const baseCtx = ensureParcelVectorContext(parcel);
  const normPolygon = params.polygon.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));
  const existingNb = baseCtx.neighborParcels ?? [];
  const nextIndex = existingNb.length + 1;
  const areaM2 = Math.max(
    10,
    Math.round(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(normPolygon)))
  );

  const newNb = {
    id: params.id ?? `user-nb-parcel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: params.label?.trim() || `Limite Propriedade Vizinha #${nextIndex} (${areaM2} m²)`,
    bupiRef: params.bupiRef?.trim() || 'Confrontação Marcada pelo Utilizador',
    polygon: normPolygon,
    ndvi: params.ndvi ?? 0.58,
  };

  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    neighborParcels: [...existingNb, newNb],
  });
}

export function removeAssistedNeighborParcelBoundary(
  parcel: ParcelRecord,
  neighborParcelId: string
): ParcelRecord {
  const baseCtx = ensureParcelVectorContext(parcel);
  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    neighborParcels: (baseCtx.neighborParcels ?? []).filter((np) => np.id !== neighborParcelId),
  });
}

/**
 * Adds a user-traced linear utility or roadway easement (`>= 2` points) and subtracts its legal corridor in EPSG:3763.
 */
export function addAssistedEasementToParcel(
  parcel: ParcelRecord,
  params: {
    centerline: LatLon[];
    preset?: EasementPresetCode;
    category?: EasementCategory;
    bufferHalfWidthM?: number;
    label?: string;
    operatorLabel?: string;
    id?: string;
  }
): ParcelRecord {
  if (!Array.isArray(params.centerline) || params.centerline.length < 2) {
    return parcel;
  }
  const baseCtx = ensureParcelVectorContext(parcel);
  const presetMeta = params.preset ? EASEMENT_PRESETS[params.preset] : EASEMENT_PRESETS.EREDES_MT;
  const category = params.category ?? presetMeta.category;
  const halfWidth = Math.max(
    1.5,
    Math.min(30, Number((params.bufferHalfWidthM ?? presetMeta.defaultHalfWidthM).toFixed(2)))
  );

  const centerline = params.centerline.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));

  const newEasement: DetectedLinearEasement = {
    id: params.id ?? `user-eas-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    category,
    label: params.label?.trim() || `${presetMeta.labelPt} (±${halfWidth} m)`,
    operatorLabel: params.operatorLabel?.trim() || presetMeta.operatorLabel,
    bufferHalfWidthM: halfWidth,
    centerline,
    source: 'USER_DEFINED',
  };

  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    easements: [...baseCtx.easements, newEasement],
  });
}

/**
 * Adds a user-traced riparian waterway (`>= 2` points) or irrigated orchard/agricultural exemption polygon (`>= 3` points).
 */
export function addAssistedExemptZoneToParcel(
  parcel: ParcelRecord,
  params: {
    points: LatLon[];
    preset?: ExemptPresetCode;
    category?: ExemptFeatureCategory;
    bufferHalfWidthM?: number;
    label?: string;
    id?: string;
  }
): ParcelRecord {
  const presetMeta =
    params.preset ? EXEMPT_PRESETS[params.preset] : EXEMPT_PRESETS.RIPARIAN_WATERWAY;
  const category = params.category ?? presetMeta.category;
  const isLineWaterway = category === 'RIPARIAN_WATERWAY';
  const minPts = isLineWaterway ? 2 : 3;

  if (!Array.isArray(params.points) || params.points.length < minPts) {
    return parcel;
  }

  const baseCtx = ensureParcelVectorContext(parcel);
  const normPts = params.points.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));

  const halfWidth = isLineWaterway
    ? Math.max(2, Math.min(20, Number((params.bufferHalfWidthM ?? 5.0).toFixed(2))))
    : undefined;

  const newExempt: DetectedExemptFeature = {
    id: params.id ?? `user-exempt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    category,
    label:
      params.label?.trim() ||
      (isLineWaterway
        ? `${presetMeta.labelPt} (±${halfWidth} m)`
        : presetMeta.labelPt),
    legalBasis: presetMeta.legalBasis,
    bufferHalfWidthM: halfWidth,
    centerline: isLineWaterway ? normPts : undefined,
    polygon: !isLineWaterway ? normPts : undefined,
    source: 'USER_DEFINED',
  };

  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    exemptFeatures: [...baseCtx.exemptFeatures, newExempt],
  });
}

/**
 * Toggles an existing vector building between `OWN` (inside/belonging to parcel) and `NEIGHBOR` (external building),
 * marking it as human-verified (`USER_DEFINED`) and recomputing boolean rings.
 */
export function toggleAssistedBuildingRole(
  parcel: ParcelRecord,
  buildingId: string
): ParcelRecord {
  const baseCtx = ensureParcelVectorContext(parcel);
  const parcelMp = latLonRingToMultiPolygon3763(parcel.vertices);
  const parcelOpen3763 = cleanOpenRing3763(parcel.vertices.map(projectWgs84ToPtTm06Exact));

  let changed = false;
  const nextBuildings = baseCtx.buildings.map((b) => {
    if (b.id !== buildingId) return b;
    changed = true;
    const nextRole: 'OWN' | 'NEIGHBOR' = b.role === 'OWN' ? 'NEIGHBOR' : 'OWN';
    const bRing3763 = cleanOpenRing3763(b.footprint.map(projectWgs84ToPtTm06Exact));
    const exactDist = computeExternalPolygonDistanceToParcel3763(
      bRing3763,
      parcelMp,
      parcelOpen3763
    );
    return {
      ...b,
      role: nextRole,
      source: 'USER_DEFINED' as const,
      distanceToParcelEdgeM: nextRole === 'OWN' ? 0 : Number(Math.max(0.5, exactDist).toFixed(1)),
      label:
        nextRole === 'OWN'
          ? `Edificação Própria Validada (${b.areaM2.toFixed(0)} m²)`
          : `Edificação Vizinha Validada (${b.areaM2.toFixed(0)} m²)`,
    };
  });

  if (!changed) return parcel;
  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    buildings: nextBuildings,
  });
}

/**
 * Updates the legal half-width (`bufferHalfWidthM`) of an easement corridor (e.g., 3.5m -> 5.0m -> 14.0m)
 * and recomputes the exact subtracted third-party area in EPSG:3763.
 */
export function updateAssistedEasementWidth(
  parcel: ParcelRecord,
  easementId: string,
  nextHalfWidthM: number
): ParcelRecord {
  const baseCtx = ensureParcelVectorContext(parcel);
  const clamped = Math.max(1.5, Math.min(30, Number(nextHalfWidthM.toFixed(2))));
  let changed = false;

  const nextEasements = baseCtx.easements.map((e) => {
    if (e.id !== easementId) return e;
    changed = true;
    return {
      ...e,
      bufferHalfWidthM: clamped,
      source: 'USER_DEFINED' as const,
    };
  });

  if (!changed) return parcel;
  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    easements: nextEasements,
  });
}

/**
 * Removes a specific building, easement, or exempt feature from `vectorContext` and recomputes EPSG:3763 zones.
 */
export function removeAssistedVectorElement(
  parcel: ParcelRecord,
  kind: 'BUILDING' | 'EASEMENT' | 'EXEMPT',
  elementId: string
): ParcelRecord {
  const baseCtx = ensureParcelVectorContext(parcel);
  const nextCtx: ParcelVectorContext = {
    ...baseCtx,
    buildings:
      kind === 'BUILDING'
        ? baseCtx.buildings.filter((b) => b.id !== elementId)
        : baseCtx.buildings,
    easements:
      kind === 'EASEMENT'
        ? baseCtx.easements.filter((e) => e.id !== elementId)
        : baseCtx.easements,
    exemptFeatures:
      kind === 'EXEMPT'
        ? baseCtx.exemptFeatures.filter((ex) => ex.id !== elementId)
        : baseCtx.exemptFeatures,
  };

  return recomputeParcelFromEditedContext(parcel, nextCtx);
}

/**
 * Human-in-the-Loop review of an unmapped roof structure detected by Phase 2 25 cm Orthophoto CV:
 *  - `ACCEPT_OWN` / `ACCEPT_NEIGHBOR`: promotes the roof into `vectorContext.buildings` as `USER_DEFINED`
 *  - `DISMISS_FALSE_POSITIVE`: marks the CV detection as dismissed (e.g., rock outcrop or greenhouse tarp)
 */
export function reviewCvRoofDetection(
  parcel: ParcelRecord,
  roofId: string,
  decision: 'ACCEPT_OWN' | 'ACCEPT_NEIGHBOR' | 'DISMISS_FALSE_POSITIVE'
): ParcelRecord {
  if (!parcel.cvAnalysis) return parcel;
  const targetRoof = parcel.cvAnalysis.detectedRoofs.find((r) => r.id === roofId);
  if (!targetRoof) return parcel;

  const baseCtx = ensureParcelVectorContext(parcel);
  let nextBuildings = [...baseCtx.buildings];

  const nextRoofs: DetectedRoofStructure[] = parcel.cvAnalysis.detectedRoofs.map((r) => {
    if (r.id !== roofId) return r;
    if (decision === 'DISMISS_FALSE_POSITIVE') {
      return {
        ...r,
        isUnmappedInOsm: false,
        reviewStatus: 'DISMISSED',
      };
    }
    const acceptedRole: 'OWN' | 'NEIGHBOR' =
      decision === 'ACCEPT_OWN' ? 'OWN' : 'NEIGHBOR';
    return {
      ...r,
      role: acceptedRole,
      isUnmappedInOsm: false,
      reviewStatus: 'ACCEPTED',
    };
  });

  if (decision === 'ACCEPT_OWN' || decision === 'ACCEPT_NEIGHBOR') {
    const role: 'OWN' | 'NEIGHBOR' = decision === 'ACCEPT_OWN' ? 'OWN' : 'NEIGHBOR';
    const c3763 = projectWgs84ToPtTm06Exact(targetRoof.centerWgs84);
    const alreadyExists = nextBuildings.some((b) => {
      if (b.id === `hitl-${targetRoof.id}` || b.id === `bldg-${targetRoof.id}`) return true;
      if (b.footprint.length < 3) return false;
      const pts = b.footprint.map(projectWgs84ToPtTm06Exact);
      const bx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const by = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      return Math.hypot(bx - c3763[0], by - c3763[1]) <= 3.5;
    });

    if (!alreadyExists && targetRoof.footprintWgs84.length >= 3) {
      nextBuildings = [
        ...nextBuildings,
        {
          id: `hitl-${targetRoof.id}`,
          role,
          label:
            role === 'OWN'
              ? `Anexo Validado em Ortofoto (${targetRoof.areaM2.toFixed(0)} m²)`
              : `Construção Vizinha Validada (${targetRoof.areaM2.toFixed(0)} m²)`,
          source: 'USER_DEFINED',
          footprint: targetRoof.footprintWgs84,
          areaM2: targetRoof.areaM2,
          distanceToParcelEdgeM: role === 'OWN' ? 0 : targetRoof.distanceToParcelEdgeM,
        },
      ];
    }
  } else {
    // If previously promoted, remove it when dismissed
    nextBuildings = nextBuildings.filter(
      (b) => b.id !== `hitl-${targetRoof.id}` && b.id !== `bldg-${targetRoof.id}`
    );
  }

  const nextCv: ParcelOrthophotoCvAnalysis = {
    ...parcel.cvAnalysis,
    detectedRoofs: nextRoofs,
  };

  return recomputeParcelFromEditedContext(
    parcel,
    {
      ...baseCtx,
      buildings: nextBuildings,
    },
    nextCv
  );
}

/**
 * Human-in-the-Loop override of an individual tree crown detected by Phase 2 CV:
 *  - `PROTECTED_QUERCUS`: classifies tree as protected Cork/Holm Oak (`Sobreiro/Azinheira` — DL 169/2001),
 *    clearing felling spacing violations (except <2m direct wall contact) and enabling `hasProtectedOaks`.
 *  - `PRUNED_COMPLIANT`: records that field pruning/thinning was already performed on this tree.
 *  - `CLEAR`: restores automatic CV rule audit.
 */
export function overrideCvCrownStatus(
  parcel: ParcelRecord,
  crownId: string,
  override: 'PROTECTED_QUERCUS' | 'PRUNED_COMPLIANT' | 'CLEAR'
): ParcelRecord {
  if (!parcel.cvAnalysis) return parcel;
  let changed = false;

  const nextCrowns: DetectedTreeCrown[] = parcel.cvAnalysis.crowns.map((crown) => {
    if (crown.id !== crownId) return crown;
    changed = true;
    const baselineRule =
      crown.originalViolationRulePt !== undefined
        ? crown.originalViolationRulePt
        : crown.violationRulePt;

    if (override === 'CLEAR') {
      const restored: DetectedTreeCrown = {
        ...crown,
        violationRulePt: baselineRule,
        originalViolationRulePt: baselineRule,
      };
      delete restored.humanOverride;
      return restored;
    }

    if (override === 'PROTECTED_QUERCUS') {
      return {
        ...crown,
        speciesGroup: 'BROADLEAF_QUERCUS',
        originalViolationRulePt: baselineRule,
        humanOverride: 'PROTECTED_QUERCUS',
        violationRulePt: null,
      };
    }

    return {
      ...crown,
      originalViolationRulePt: baselineRule,
      humanOverride: 'PRUNED_COMPLIANT',
      violationRulePt: null,
    };
  });

  if (!changed) return parcel;

  const baseCtx = ensureParcelVectorContext(parcel);
  const nextCv: ParcelOrthophotoCvAnalysis = {
    ...parcel.cvAnalysis,
    crowns: nextCrowns,
  };

  return recomputeParcelFromEditedContext(parcel, baseCtx, nextCv);
}

function centerOfRing3763(pts: LatLon[]): Pair {
  const projected = pts.map(projectWgs84ToPtTm06Exact);
  if (projected.length === 0) return [0, 0];
  const sx = projected.reduce((s, p) => s + p[0], 0) / projected.length;
  const sy = projected.reduce((s, p) => s + p[1], 0) / projected.length;
  return [sx, sy];
}

/**
 * Preserves all `source === 'USER_DEFINED'` buildings, easements, and exempt features from a previous
 * parcel context when refreshing automatic OSM Overpass / cadastral detections, preventing data loss!
 */
export function mergePreservingUserDefinedContext(
  autoContext: ParcelVectorContext,
  previousContext?: ParcelVectorContext
): ParcelVectorContext {
  if (!previousContext) return autoContext;

  const userBuildings = previousContext.buildings.filter((b) => b.source === 'USER_DEFINED');
  const userEasements = previousContext.easements.filter((e) => e.source === 'USER_DEFINED');
  const userExempts = previousContext.exemptFeatures.filter((ex) => ex.source === 'USER_DEFINED');
  const userNbParcels = (previousContext.neighborParcels ?? []).filter((np) =>
    np.id.startsWith('user-nb-')
  );

  if (
    userBuildings.length === 0 &&
    userEasements.length === 0 &&
    userExempts.length === 0 &&
    userNbParcels.length === 0
  ) {
    return autoContext;
  }

  // Deduplicate auto buildings that sit right underneath a user-verified footprint (< 3.5 m center distance)
  const userBldgCenters = userBuildings.map((ub) => centerOfRing3763(ub.footprint));
  const keptAutoBuildings = autoContext.buildings.filter((ab) => {
    if (ab.source === 'USER_DEFINED') return false;
    const ac = centerOfRing3763(ab.footprint);
    return !userBldgCenters.some((uc) => Math.hypot(ac[0] - uc[0], ac[1] - uc[1]) <= 3.5);
  });

  const mergedBuildings = [...keptAutoBuildings, ...userBuildings];
  const mergedEasements = [
    ...autoContext.easements.filter((e) => e.source !== 'USER_DEFINED'),
    ...userEasements,
  ];
  const mergedExempts = [
    ...autoContext.exemptFeatures.filter((ex) => ex.source !== 'USER_DEFINED'),
    ...userExempts,
  ];
  const mergedNbParcels = [
    ...(autoContext.neighborParcels ?? []).filter((np) => !np.id.startsWith('user-nb-')),
    ...userNbParcels,
  ];

  const userTotal =
    userBuildings.length + userEasements.length + userExempts.length + userNbParcels.length;

  return {
    ...autoContext,
    humanVerifiedCount: userTotal,
    buildings: mergedBuildings,
    easements: mergedEasements,
    exemptFeatures: mergedExempts,
    neighborParcels: mergedNbParcels,
    sourceSummaryPt: `${autoContext.sourceSummaryPt} · +${userTotal} elemento(s) validado(s) pelo utilizador`,
  };
}

/**
 * Resets all manual `USER_DEFINED` additions/overrides back to the deterministic baseline cadastre context.
 */
export function resetParcelToAutomaticContext(parcel: ParcelRecord): ParcelRecord {
  const synth = synthesizeDeterministicCadastreContext({
    parcelVertices: parcel.vertices,
    buildingCenter: parcel.buildingCenter,
    hasEredesLine: parcel.hasEredesLine,
    eredesType: parcel.eredesType,
    hasProtectedOaks: parcel.hasProtectedOaks,
  });

  const resetCv: ParcelOrthophotoCvAnalysis | undefined = parcel.cvAnalysis
    ? recomputeCvComplianceSummary({
        ...parcel.cvAnalysis,
        fusedIntoVectorContext: false,
        detectedRoofs: parcel.cvAnalysis.detectedRoofs.map((r) => {
          const copy: DetectedRoofStructure = {
            ...r,
            isUnmappedInOsm: r.reviewStatus === 'ACCEPTED' || r.reviewStatus === 'DISMISSED' ? true : r.isUnmappedInOsm,
          };
          delete copy.reviewStatus;
          return copy;
        }),
        crowns: parcel.cvAnalysis.crowns.map((c) => {
          const copy: DetectedTreeCrown = {
            ...c,
            violationRulePt:
              c.originalViolationRulePt !== undefined
                ? c.originalViolationRulePt
                : c.violationRulePt,
          };
          delete copy.humanOverride;
          return copy;
        }),
      })
    : undefined;

  const nextSpatial = computeParcelFgc({
    vertices: parcel.vertices,
    buildingCenter: parcel.buildingCenter,
    landClass: parcel.landClass,
    hasEredesLine: parcel.hasEredesLine,
    eredesType: parcel.eredesType,
    vectorContext: synth,
  });

  return {
    ...parcel,
    vectorContext: synth,
    cvAnalysis: resetCv,
    spatial: nextSpatial,
  };
}

/**
 * Estimates dominant architectural wall orientation mod `90°` (`π/2`) weighted by edge length in `EPSG:3763` (`FS2-047`).
 */
function estimateDominantRightAngleOrientationRad(ring3763: Pair[]): number {
  let sumCos4 = 0;
  let sumSin4 = 0;
  for (let i = 0; i < ring3763.length; i++) {
    const a = ring3763[i];
    const b = ring3763[(i + 1) % ring3763.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 0.15) continue;
    const ang = Math.atan2(dy, dx);
    sumCos4 += len * Math.cos(4 * ang);
    sumSin4 += len * Math.sin(4 * ang);
  }
  if (Math.hypot(sumCos4, sumSin4) < 1e-6) return 0;
  return 0.25 * Math.atan2(sumSin4, sumCos4);
}

/**
 * Regularizes a jagged AI raster or hand-drawn building polygon to clean `90°` architectural walls
 * in metric `EPSG:3763` coordinates while preserving centroid and footprint area (`FS2-047`).
 */
export function regularizeBuildingFootprintOrthogonal(footprintWgs84: LatLon[]): LatLon[] {
  const ring3763 = cleanOpenRing3763(footprintWgs84.map(projectWgs84ToPtTm06Exact));
  if (ring3763.length < 3) return footprintWgs84;

  const origMp = latLonRingToMultiPolygon3763(footprintWgs84);
  const origAreaM2 = Math.max(4, computeMultiPolygonArea3763(origMp));

  const cx = ring3763.reduce((s, p) => s + p[0], 0) / ring3763.length;
  const cy = ring3763.reduce((s, p) => s + p[1], 0) / ring3763.length;
  const theta = estimateDominantRightAngleOrientationRad(ring3763);
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  // Project into local dominant-axis frame (u, v)
  const localPts: Pair[] = ring3763.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    return [dx * cosT + dy * sinT, -dx * sinT + dy * cosT];
  });

  // Snap each edge to horizontal (du) or vertical (dv) in local frame for rectilinear L-shapes,
  // or produce an exact area-preserving oriented rectangle when convex/noisy.
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [u, v] of localPts) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const bboxW = Math.max(2.0, maxU - minU);
  const bboxH = Math.max(2.0, maxV - minV);
  const bboxArea = bboxW * bboxH;
  const fillRatio = origAreaM2 / Math.max(1e-3, bboxArea);

  let orthoLocalCorners: Pair[];

  // If the polygon is an L-shape (fillRatio between 0.52 and 0.84 and >= 6 vertices), build an exact 6-corner rectilinear L-polygon
  if (ring3763.length >= 6 && fillRatio >= 0.48 && fillRatio <= 0.84) {
    // Identify which quadrant of the oriented bounding box has the fewest/lowest-coverage vertices (the L cutout)
    const midU = (minU + maxU) * 0.5;
    const midV = (minV + maxV) * 0.5;
    const quadCounts = [0, 0, 0, 0]; // 0: +u +v (NE), 1: -u +v (NW), 2: -u -v (SW), 3: +u -v (SE)
    for (const [u, v] of localPts) {
      if (u >= midU && v >= midV) quadCounts[0]++;
      else if (u < midU && v >= midV) quadCounts[1]++;
      else if (u < midU && v < midV) quadCounts[2]++;
      else quadCounts[3]++;
    }
    let cutoutQuad = 0;
    for (let q = 1; q < 4; q++) {
      if (quadCounts[q] < quadCounts[cutoutQuad]) cutoutQuad = q;
    }
    const cutFrac = Math.sqrt(Math.max(0.12, Math.min(0.48, 1 - fillRatio)));
    const cutW = bboxW * cutFrac;
    const cutH = bboxH * cutFrac;

    if (cutoutQuad === 0) {
      // Cutout top-right (+u, +v)
      orthoLocalCorners = [
        [minU, minV],
        [maxU, minV],
        [maxU, maxV - cutH],
        [maxU - cutW, maxV - cutH],
        [maxU - cutW, maxV],
        [minU, maxV],
      ];
    } else if (cutoutQuad === 1) {
      // Cutout top-left (-u, +v)
      orthoLocalCorners = [
        [minU, minV],
        [maxU, minV],
        [maxU, maxV],
        [minU + cutW, maxV],
        [minU + cutW, maxV - cutH],
        [minU, maxV - cutH],
      ];
    } else if (cutoutQuad === 2) {
      // Cutout bottom-left (-u, -v)
      orthoLocalCorners = [
        [minU + cutW, minV],
        [maxU, minV],
        [maxU, maxV],
        [minU, maxV],
        [minU, minV + cutH],
        [minU + cutW, minV + cutH],
      ];
    } else {
      // Cutout bottom-right (+u, -v)
      orthoLocalCorners = [
        [minU, minV],
        [maxU - cutW, minV],
        [maxU - cutW, minV + cutH],
        [maxU, minV + cutH],
        [maxU, maxV],
        [minU, maxV],
      ];
    }
  } else {
    // Clean 4-corner orthogonal rectangle scaled to preserve exact area around local bbox center
    const centerU = (minU + maxU) * 0.5;
    const centerV = (minV + maxV) * 0.5;
    const scale = Math.sqrt(origAreaM2 / Math.max(1e-3, bboxArea));
    const hw = (bboxW * scale) * 0.5;
    const hh = (bboxH * scale) * 0.5;
    orthoLocalCorners = [
      [centerU - hw, centerV - hh],
      [centerU + hw, centerV - hh],
      [centerU + hw, centerV + hh],
      [centerU - hw, centerV + hh],
    ];
  }

  return orthoLocalCorners.map(([lu, lv]) => {
    const x = cx + lu * cosT - lv * sinT;
    const y = cy + lu * sinT + lv * cosT;
    return ptTm06ToWgs84([x, y]);
  });
}

/**
 * Orthogonalizes (`90°`) a specific building in `parcel.vectorContext.buildings` and recomputes `EPSG:3763` zones (`FS2-047`).
 */
export function regularizeParcelBuildingById(
  parcel: ParcelRecord,
  buildingId: string
): ParcelRecord {
  const baseCtx = ensureParcelVectorContext(parcel);
  let changed = false;

  const nextBuildings = baseCtx.buildings.map((b) => {
    if (b.id !== buildingId) return b;
    changed = true;
    const orthoFootprint = regularizeBuildingFootprintOrthogonal(b.footprint);
    const areaM2 = Math.max(
      4,
      Number(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(orthoFootprint)).toFixed(1))
    );
    return {
      ...b,
      footprint: orthoFootprint,
      areaM2,
      source: 'USER_DEFINED' as const,
      label: b.label.includes('90°') ? b.label : `${b.label} · Ortogonal 90°`,
    };
  });

  if (!changed) return parcel;
  return recomputeParcelFromEditedContext(parcel, {
    ...baseCtx,
    buildings: nextBuildings,
  });
}

/**
 * 1-Tap `"Anexar Alpendre / Telheiro"` (`FS2-047`): merges an adjacent porch/shed polygon (by CV roof ID,
 * explicit footprint, or automatic contiguous `3.2 m` porch extension on the primary facade) into the target
 * building footprint via boolean union (`polygon-clipping`), orthogonalizes the combined footprint at `90°`,
 * and immediately expands the `0–2 m` inert Zone 1 from the outer porch edge!
 */
export function attachPorchOrAnnexToBuilding(
  parcel: ParcelRecord,
  targetBuildingId: string,
  annexIdOrFootprint?: string | LatLon[]
): ParcelRecord {
  const baseCtx = ensureParcelVectorContext(parcel);
  const target = baseCtx.buildings.find((b) => b.id === targetBuildingId);
  if (!target || target.footprint.length < 3) return parcel;

  let annexFootprint: LatLon[] | null = null;
  let consumedCvRoofId: string | null = null;
  let consumedBuildingId: string | null = null;

  if (Array.isArray(annexIdOrFootprint) && annexIdOrFootprint.length >= 3) {
    annexFootprint = annexIdOrFootprint;
  } else if (typeof annexIdOrFootprint === 'string' && annexIdOrFootprint.trim()) {
    const matchedRoof = parcel.cvAnalysis?.detectedRoofs.find((r) => r.id === annexIdOrFootprint);
    if (matchedRoof && matchedRoof.footprintWgs84.length >= 3) {
      annexFootprint = matchedRoof.footprintWgs84;
      consumedCvRoofId = matchedRoof.id;
    } else {
      const matchedBldg = baseCtx.buildings.find(
        (b) => b.id === annexIdOrFootprint && b.id !== targetBuildingId
      );
      if (matchedBldg && matchedBldg.footprint.length >= 3) {
        annexFootprint = matchedBldg.footprint;
        consumedBuildingId = matchedBldg.id;
      }
    }
  }

  // If no explicit annex was passed, look for the closest nearby unreviewed CV roof within 9 m,
  // or synthesize a contiguous 3.2 m deep architectural porch (alpendre) along the primary wall
  if (!annexFootprint) {
    const targetCenter = centerOfRing3763(target.footprint);
    const candidateRoof = (parcel.cvAnalysis?.detectedRoofs ?? []).find((r) => {
      if (r.reviewStatus === 'DISMISSED' || r.footprintWgs84.length < 3) return false;
      const rc = projectWgs84ToPtTm06Exact(r.centerWgs84);
      const dist = Math.hypot(rc[0] - targetCenter[0], rc[1] - targetCenter[1]);
      return dist > 1.0 && dist <= 12.0;
    });
    if (candidateRoof) {
      annexFootprint = candidateRoof.footprintWgs84;
      consumedCvRoofId = candidateRoof.id;
    } else {
      const ring3763 = cleanOpenRing3763(target.footprint.map(projectWgs84ToPtTm06Exact));
      const theta = estimateDominantRightAngleOrientationRad(ring3763);
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const cx = ring3763.reduce((s, p) => s + p[0], 0) / ring3763.length;
      const cy = ring3763.reduce((s, p) => s + p[1], 0) / ring3763.length;

      let minU = Infinity;
      let maxU = -Infinity;
      let maxV = -Infinity;
      for (const [x, y] of ring3763) {
        const dx = x - cx;
        const dy = y - cy;
        const u = dx * cosT + dy * sinT;
        const v = -dx * sinT + dy * cosT;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v > maxV) maxV = v;
      }
      const porchW = Math.max(3.0, (maxU - minU) * 0.6);
      const porchDepthM = 3.2;
      const porchLocal: Pair[] = [
        [minU, maxV - 0.25],
        [minU + porchW, maxV - 0.25],
        [minU + porchW, maxV + porchDepthM],
        [minU, maxV + porchDepthM],
      ];
      annexFootprint = porchLocal.map(([lu, lv]) =>
        ptTm06ToWgs84([cx + lu * cosT - lv * sinT, cy + lu * sinT + lv * cosT])
      );
    }
  }

  const targetMp = latLonRingToMultiPolygon3763(target.footprint);
  const annexMp = latLonRingToMultiPolygon3763(annexFootprint);
  let mergedWgs84: LatLon[] = target.footprint;

  if (targetMp.length > 0 && annexMp.length > 0) {
    try {
      const unionMp: MultiPolygon = pc.union(targetMp, annexMp);
      if (unionMp.length > 0 && unionMp[0][0] && unionMp[0][0].length >= 4) {
        // If disjoint by a narrow sub-meter gap in orthophoto, bridge via convex/orthogonal hull of both rings
        if (unionMp.length === 1) {
          const outerClosed = unionMp[0][0];
          const rawMerged = outerClosed.slice(0, -1).map((pt) => ptTm06ToWgs84(pt));
          mergedWgs84 = regularizeBuildingFootprintOrthogonal(rawMerged);
        } else {
          mergedWgs84 = regularizeBuildingFootprintOrthogonal([
            ...target.footprint,
            ...annexFootprint,
          ]);
        }
      }
    } catch {
      mergedWgs84 = regularizeBuildingFootprintOrthogonal([
        ...target.footprint,
        ...annexFootprint,
      ]);
    }
  }

  const mergedAreaM2 = Math.max(
    6,
    Number(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(mergedWgs84)).toFixed(1))
  );

  const nextBuildings = baseCtx.buildings
    .filter((b) => b.id !== consumedBuildingId)
    .map((b) => {
      if (b.id !== targetBuildingId) return b;
      return {
        ...b,
        footprint: mergedWgs84,
        areaM2: mergedAreaM2,
        source: 'USER_DEFINED' as const,
        label: `Edificação + Alpendre Unificado (${mergedAreaM2.toFixed(0)} m²)`,
      };
    });

  const nextCv: ParcelOrthophotoCvAnalysis | undefined =
    consumedCvRoofId && parcel.cvAnalysis
      ? {
          ...parcel.cvAnalysis,
          detectedRoofs: parcel.cvAnalysis.detectedRoofs.map((r) =>
            r.id === consumedCvRoofId
              ? { ...r, isUnmappedInOsm: false, reviewStatus: 'ACCEPTED' }
              : r
          ),
        }
      : parcel.cvAnalysis;

  return recomputeParcelFromEditedContext(
    parcel,
    {
      ...baseCtx,
      buildings: nextBuildings,
    },
    nextCv
  );
}

export interface EditableMapElementDescriptor {
  id: string;
  kind:
    | 'BUILDING'
    | 'POOL_EXEMPT'
    | 'POLY_EXEMPT'
    | 'LINE_EXEMPT'
    | 'EASEMENT'
    | 'NEIGHBOR_PARCEL'
    | 'OWN_PARCEL'
    | 'CV_UNREVIEWED_ROOF'
    | 'CV_UNREVIEWED_POOL';
  label: string;
  points: LatLon[];
  isClosedPolygon: boolean;
  minPoints: 2 | 3;
  areaM2?: number;
  role?: 'OWN' | 'NEIGHBOR';
  roofMaterial?: RoofMaterialType;
  bupiRef?: string;
}

/**
 * Resolves any map-selectable element (own parcel boundary, neighbor parcel boundary, own/neighbor roof,
 * swimming pool, agricultural/riparian exemption, road/power easement, or unreviewed CV roof/pool)
 * into a unified editable descriptor for live on-map vertex dragging, midpoint insertion, and label editing.
 */
export function resolveEditableElement(
  parcel: ParcelRecord,
  selectedId: string | null | undefined
): EditableMapElementDescriptor | null {
  if (!selectedId) return null;

  if (selectedId === 'OWN_PARCEL' || selectedId === parcel.id) {
    return {
      id: 'OWN_PARCEL',
      kind: 'OWN_PARCEL',
      label: parcel.label,
      points: parcel.vertices,
      isClosedPolygon: true,
      minPoints: 3,
      areaM2: parcel.spatial.totalAreaM2,
    };
  }

  const ctx = parcel.vectorContext;
  if (ctx) {
    const bldg = ctx.buildings.find((b) => b.id === selectedId);
    if (bldg && bldg.footprint.length >= 3) {
      return {
        id: bldg.id,
        kind: 'BUILDING',
        label: bldg.label,
        points: bldg.footprint,
        isClosedPolygon: true,
        minPoints: 3,
        areaM2: bldg.areaM2,
        role: bldg.role,
        roofMaterial: bldg.roofMaterial,
      };
    }

    const exempt = ctx.exemptFeatures.find((ex) => ex.id === selectedId);
    if (exempt) {
      if (exempt.polygon && exempt.polygon.length >= 3) {
        const areaM2 = Number(
          computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(exempt.polygon)).toFixed(1)
        );
        return {
          id: exempt.id,
          kind: exempt.category === 'IMPERVIOUS_WATER' ? 'POOL_EXEMPT' : 'POLY_EXEMPT',
          label: exempt.label,
          points: exempt.polygon,
          isClosedPolygon: true,
          minPoints: 3,
          areaM2,
        };
      }
      if (exempt.centerline && exempt.centerline.length >= 2) {
        return {
          id: exempt.id,
          kind: 'LINE_EXEMPT',
          label: exempt.label,
          points: exempt.centerline,
          isClosedPolygon: false,
          minPoints: 2,
        };
      }
    }

    const eas = ctx.easements.find((e) => e.id === selectedId);
    if (eas && eas.centerline.length >= 2) {
      return {
        id: eas.id,
        kind: 'EASEMENT',
        label: eas.label,
        points: eas.centerline,
        isClosedPolygon: false,
        minPoints: 2,
      };
    }

    const nbParcel = (ctx.neighborParcels ?? []).find((np) => np.id === selectedId);
    if (nbParcel && nbParcel.polygon.length >= 3) {
      const areaM2 = Number(
        computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(nbParcel.polygon)).toFixed(1)
      );
      return {
        id: nbParcel.id,
        kind: 'NEIGHBOR_PARCEL',
        label: nbParcel.label,
        points: nbParcel.polygon,
        isClosedPolygon: true,
        minPoints: 3,
        areaM2,
        bupiRef: nbParcel.bupiRef,
      };
    }
  }

  const cv = parcel.cvAnalysis;
  if (cv) {
    const cvRoof = cv.detectedRoofs.find(
      (r) => r.id === selectedId && r.reviewStatus !== 'DISMISSED'
    );
    if (cvRoof && cvRoof.footprintWgs84.length >= 3) {
      return {
        id: cvRoof.id,
        kind: 'CV_UNREVIEWED_ROOF',
        label: cvRoof.label,
        points: cvRoof.footprintWgs84,
        isClosedPolygon: true,
        minPoints: 3,
        areaM2: cvRoof.areaM2,
        role: cvRoof.role,
        roofMaterial:
          cvRoof.materialClass && cvRoof.materialClass !== 'NEURAL_ONNX'
            ? cvRoof.materialClass
            : undefined,
      };
    }

    const cvPool = (cv.detectedPools ?? []).find((p) => p.id === selectedId);
    if (cvPool && cvPool.footprintWgs84.length >= 3) {
      return {
        id: cvPool.id,
        kind: 'CV_UNREVIEWED_POOL',
        label: cvPool.labelPt,
        points: cvPool.footprintWgs84,
        isClosedPolygon: true,
        minPoints: 3,
        areaM2: cvPool.areaM2,
      };
    }
  }

  return null;
}

/**
 * Updates the polygon or polyline vertices of any selected element (`BUILDING`, `POOL_EXEMPT`, `OWN_PARCEL`,
 * `NEIGHBOR_PARCEL`, `EASEMENT`, `LINE_EXEMPT`, or unreviewed CV roof/pool) and recomputes EPSG:3763 boolean zones.
 */
export function updateEditableElementGeometry(
  parcel: ParcelRecord,
  selectedId: string,
  nextPoints: LatLon[]
): ParcelRecord {
  const target = resolveEditableElement(parcel, selectedId);
  if (!target || !Array.isArray(nextPoints) || nextPoints.length < target.minPoints) {
    return parcel;
  }

  const normPts = nextPoints.map((pt) => ({
    lat: Number(pt.lat.toFixed(6)),
    lon: Number(pt.lon.toFixed(6)),
  }));

  if (target.kind === 'OWN_PARCEL') {
    return updateOwnParcelBoundaryVertices(parcel, normPts);
  }

  const baseCtx = ensureParcelVectorContext(parcel);
  const parcelMp = latLonRingToMultiPolygon3763(parcel.vertices);
  const parcelOpen3763 = cleanOpenRing3763(parcel.vertices.map(projectWgs84ToPtTm06Exact));

  if (target.kind === 'BUILDING') {
    const areaM2 = Math.max(
      4,
      Number(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(normPts)).toFixed(1))
    );
    const bRing3763 = cleanOpenRing3763(normPts.map(projectWgs84ToPtTm06Exact));
    const distM = Number(
      computeExternalPolygonDistanceToParcel3763(bRing3763, parcelMp, parcelOpen3763).toFixed(2)
    );
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      buildings: baseCtx.buildings.map((b) =>
        b.id === selectedId
          ? {
              ...b,
              footprint: normPts,
              areaM2,
              distanceToParcelEdgeM: b.role === 'OWN' ? 0 : distM,
              source: 'USER_DEFINED',
            }
          : b
      ),
    });
  }

  if (target.kind === 'POOL_EXEMPT' || target.kind === 'POLY_EXEMPT') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      exemptFeatures: baseCtx.exemptFeatures.map((ex) =>
        ex.id === selectedId
          ? {
              ...ex,
              polygon: normPts,
              source: 'USER_DEFINED',
            }
          : ex
      ),
    });
  }

  if (target.kind === 'LINE_EXEMPT') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      exemptFeatures: baseCtx.exemptFeatures.map((ex) =>
        ex.id === selectedId
          ? {
              ...ex,
              centerline: normPts,
              source: 'USER_DEFINED',
            }
          : ex
      ),
    });
  }

  if (target.kind === 'EASEMENT') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      easements: baseCtx.easements.map((e) =>
        e.id === selectedId
          ? {
              ...e,
              centerline: normPts,
              source: 'USER_DEFINED',
            }
          : e
      ),
    });
  }

  if (target.kind === 'NEIGHBOR_PARCEL') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      neighborParcels: (baseCtx.neighborParcels ?? []).map((np) =>
        np.id === selectedId
          ? {
              ...np,
              polygon: normPts,
            }
          : np
      ),
    });
  }

  if (target.kind === 'CV_UNREVIEWED_ROOF' && parcel.cvAnalysis) {
    const areaM2 = Math.max(
      4,
      Number(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(normPts)).toFixed(1))
    );
    const centerWgs84: LatLon = {
      lat: Number((normPts.reduce((s, p) => s + p.lat, 0) / normPts.length).toFixed(6)),
      lon: Number((normPts.reduce((s, p) => s + p.lon, 0) / normPts.length).toFixed(6)),
    };
    const bRing3763 = cleanOpenRing3763(normPts.map(projectWgs84ToPtTm06Exact));
    const distM = Number(
      computeExternalPolygonDistanceToParcel3763(bRing3763, parcelMp, parcelOpen3763).toFixed(2)
    );
    const promotedId = `hitl-${selectedId}`;
    const role = target.role ?? (distM <= 0.5 ? 'OWN' : 'NEIGHBOR');
    const existingIdx = baseCtx.buildings.findIndex(
      (b) => b.id === promotedId || b.id === `bldg-${selectedId}`
    );
    const nextBuildings = [...baseCtx.buildings];
    const promotedBldg: DetectedVectorBuilding = {
      id: existingIdx !== -1 ? nextBuildings[existingIdx].id : promotedId,
      role,
      roofMaterial: target.roofMaterial,
      label: target.label,
      source: 'USER_DEFINED',
      footprint: normPts,
      areaM2,
      distanceToParcelEdgeM: role === 'OWN' ? 0 : distM,
    };
    if (existingIdx !== -1) {
      nextBuildings[existingIdx] = promotedBldg;
    } else {
      nextBuildings.push(promotedBldg);
    }
    const nextCv: ParcelOrthophotoCvAnalysis = {
      ...parcel.cvAnalysis,
      detectedRoofs: parcel.cvAnalysis.detectedRoofs.map((r) =>
        r.id === selectedId
          ? {
              ...r,
              footprintWgs84: normPts,
              centerWgs84,
              areaM2,
              isUnmappedInOsm: false,
              reviewStatus: 'ACCEPTED',
            }
          : r
      ),
    };
    return recomputeParcelFromEditedContext(
      parcel,
      { ...baseCtx, buildings: nextBuildings },
      nextCv
    );
  }

  if (target.kind === 'CV_UNREVIEWED_POOL' && parcel.cvAnalysis) {
    const areaM2 = Math.max(
      4,
      Number(computeMultiPolygonArea3763(latLonRingToMultiPolygon3763(normPts)).toFixed(1))
    );
    const estVolM3 = Math.max(6, Math.round(areaM2 * 1.45));
    const centerWgs84: LatLon = {
      lat: Number((normPts.reduce((s, p) => s + p.lat, 0) / normPts.length).toFixed(6)),
      lon: Number((normPts.reduce((s, p) => s + p.lon, 0) / normPts.length).toFixed(6)),
    };
    const exemptPoolId = `exempt-${selectedId}`;
    const existingPoolIdx = baseCtx.exemptFeatures.findIndex((ex) => ex.id === exemptPoolId);
    const nextExempts = [...baseCtx.exemptFeatures];
    const poolExempt: DetectedExemptFeature = {
      id: exemptPoolId,
      category: 'IMPERVIOUS_WATER',
      label: target.label,
      legalBasis: EXEMPT_PRESETS.IMPERVIOUS_WATER.legalBasis,
      polygon: normPts,
      source: 'USER_DEFINED',
    };
    if (existingPoolIdx !== -1) {
      nextExempts[existingPoolIdx] = poolExempt;
    } else {
      nextExempts.push(poolExempt);
    }
    const nextCv: ParcelOrthophotoCvAnalysis = {
      ...parcel.cvAnalysis,
      detectedPools: (parcel.cvAnalysis.detectedPools ?? []).map((p): DetectedPoolOrWaterBody =>
        p.id === selectedId
          ? {
              ...p,
              footprintWgs84: normPts,
              centerWgs84,
              areaM2,
              estimatedVolumeM3: estVolM3,
            }
          : p
      ),
    };
    return recomputeParcelFromEditedContext(
      parcel,
      { ...baseCtx, exemptFeatures: nextExempts },
      nextCv
    );
  }

  return parcel;
}

/**
 * Inserts a new vertex along edge `edgeIndex` (at midpoint unless `pointOverride` is supplied).
 */
export function insertEditableElementVertexAtEdge(
  parcel: ParcelRecord,
  selectedId: string,
  edgeIndex: number,
  pointOverride?: LatLon
): ParcelRecord {
  const target = resolveEditableElement(parcel, selectedId);
  if (!target || target.points.length < target.minPoints) return parcel;
  const maxEdges = target.isClosedPolygon ? target.points.length : target.points.length - 1;
  if (edgeIndex < 0 || edgeIndex >= maxEdges) return parcel;

  const a = target.points[edgeIndex];
  const b = target.points[(edgeIndex + 1) % target.points.length];
  const mid: LatLon = pointOverride ?? {
    lat: Number(((a.lat + b.lat) * 0.5).toFixed(6)),
    lon: Number(((a.lon + b.lon) * 0.5).toFixed(6)),
  };
  const nextPoints = [
    ...target.points.slice(0, edgeIndex + 1),
    mid,
    ...target.points.slice(edgeIndex + 1),
  ];
  return updateEditableElementGeometry(parcel, selectedId, nextPoints);
}

/**
 * Removes vertex `vertexIndex` from a selected element if `points.length > minPoints`.
 */
export function removeEditableElementVertex(
  parcel: ParcelRecord,
  selectedId: string,
  vertexIndex: number
): ParcelRecord {
  const target = resolveEditableElement(parcel, selectedId);
  if (!target || target.points.length <= target.minPoints) return parcel;
  if (vertexIndex < 0 || vertexIndex >= target.points.length) return parcel;

  const nextPoints = target.points.filter((_, idx) => idx !== vertexIndex);
  return updateEditableElementGeometry(parcel, selectedId, nextPoints);
}

/**
 * Orthogonalizes (`90°`) any selected roof or swimming pool polygon while preserving area and L-shapes.
 */
export function orthogonalizeEditableElement(
  parcel: ParcelRecord,
  selectedId: string
): ParcelRecord {
  const target = resolveEditableElement(parcel, selectedId);
  if (!target || !target.isClosedPolygon || target.points.length < 3) return parcel;
  const orthoPts = regularizeBuildingFootprintOrthogonal(target.points);
  return updateEditableElementGeometry(parcel, selectedId, orthoPts);
}

/**
 * Updates custom `label`, `roofMaterial` (`Telha` / `Cimento` / `Cobertura Clara`), `role` (`OWN`/`NEIGHBOR`),
 * or `bupiRef` on any selected element (building, pool, road/easement, neighbor boundary, CV detection, or own parcel).
 */
export function updateAssistedElementMetadata(
  parcel: ParcelRecord,
  selectedId: string,
  updates: {
    label?: string;
    roofMaterial?: RoofMaterialType;
    role?: 'OWN' | 'NEIGHBOR';
    bupiRef?: string;
  }
): ParcelRecord {
  const target = resolveEditableElement(parcel, selectedId);
  if (!target) return parcel;

  const trimmedLabel = updates.label !== undefined ? updates.label.trim() : undefined;

  if (target.kind === 'OWN_PARCEL') {
    if (!trimmedLabel) return parcel;
    return {
      ...parcel,
      label: trimmedLabel,
    };
  }

  const baseCtx = ensureParcelVectorContext(parcel);
  const parcelMp = latLonRingToMultiPolygon3763(parcel.vertices);
  const parcelOpen3763 = cleanOpenRing3763(parcel.vertices.map(projectWgs84ToPtTm06Exact));

  if (target.kind === 'BUILDING') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      buildings: baseCtx.buildings.map((b) => {
        if (b.id !== selectedId) return b;
        const nextRole = updates.role ?? b.role;
        const bRing3763 = cleanOpenRing3763(b.footprint.map(projectWgs84ToPtTm06Exact));
        const distM = Number(
          computeExternalPolygonDistanceToParcel3763(bRing3763, parcelMp, parcelOpen3763).toFixed(2)
        );
        return {
          ...b,
          role: nextRole,
          roofMaterial: updates.roofMaterial ?? b.roofMaterial,
          label: trimmedLabel || b.label,
          distanceToParcelEdgeM: nextRole === 'OWN' ? 0 : distM,
          source: 'USER_DEFINED',
        };
      }),
    });
  }

  if (
    target.kind === 'POOL_EXEMPT' ||
    target.kind === 'POLY_EXEMPT' ||
    target.kind === 'LINE_EXEMPT'
  ) {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      exemptFeatures: baseCtx.exemptFeatures.map((ex) =>
        ex.id === selectedId
          ? {
              ...ex,
              label: trimmedLabel || ex.label,
              source: 'USER_DEFINED',
            }
          : ex
      ),
    });
  }

  if (target.kind === 'EASEMENT') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      easements: baseCtx.easements.map((e) =>
        e.id === selectedId
          ? {
              ...e,
              label: trimmedLabel || e.label,
              source: 'USER_DEFINED',
            }
          : e
      ),
    });
  }

  if (target.kind === 'NEIGHBOR_PARCEL') {
    return recomputeParcelFromEditedContext(parcel, {
      ...baseCtx,
      neighborParcels: (baseCtx.neighborParcels ?? []).map((np) =>
        np.id === selectedId
          ? {
              ...np,
              label: trimmedLabel || np.label,
              bupiRef: updates.bupiRef !== undefined ? updates.bupiRef.trim() || np.bupiRef : np.bupiRef,
            }
          : np
      ),
    });
  }

  if (target.kind === 'CV_UNREVIEWED_ROOF' && parcel.cvAnalysis) {
    const nextCv: ParcelOrthophotoCvAnalysis = {
      ...parcel.cvAnalysis,
      detectedRoofs: parcel.cvAnalysis.detectedRoofs.map((r) =>
        r.id === selectedId
          ? {
              ...r,
              label: trimmedLabel || r.label,
              role: updates.role ?? r.role,
              materialClass: updates.roofMaterial ?? r.materialClass,
            }
          : r
      ),
    };
    return recomputeParcelFromEditedContext(parcel, baseCtx, nextCv);
  }

  if (target.kind === 'CV_UNREVIEWED_POOL' && parcel.cvAnalysis) {
    const nextCv: ParcelOrthophotoCvAnalysis = {
      ...parcel.cvAnalysis,
      detectedPools: (parcel.cvAnalysis.detectedPools ?? []).map((p) =>
        p.id === selectedId
          ? {
              ...p,
              labelPt: trimmedLabel || p.labelPt,
            }
          : p
      ),
    };
    return recomputeParcelFromEditedContext(parcel, baseCtx, nextCv);
  }

  return parcel;
}

/**
 * Sets or clears a custom user-facing label for a legal fuel-management zone (`ZONE_1`, `ZONE_2`, `ZONE_3`,
 * `EASEMENTS`, `EXEMPT`, `NEIGHBOR_OVERFLOW`).
 */
export function updateParcelLegalZoneLabel(
  parcel: ParcelRecord,
  zoneKey: LegalZoneKey,
  customLabel: string
): ParcelRecord {
  const clean = customLabel.trim().slice(0, 120);
  const nextLabels: CustomLegalZoneLabels = { ...(parcel.customZoneLabels ?? {}) };
  if (!clean || clean === DEFAULT_LEGAL_ZONE_LABELS_PT[zoneKey]) {
    delete nextLabels[zoneKey];
  } else {
    nextLabels[zoneKey] = clean;
  }
  return {
    ...parcel,
    customZoneLabels: Object.keys(nextLabels).length > 0 ? nextLabels : undefined,
  };
}

export function toggleParcelShowMapLabels(parcel: ParcelRecord, forceValue?: boolean): ParcelRecord {
  return {
    ...parcel,
    showMapLabels: forceValue !== undefined ? forceValue : !parcel.showMapLabels,
  };
}

/**
 * Deletes any selected editable element (`BUILDING`, `POOL_EXEMPT`, `POLY_EXEMPT`, `LINE_EXEMPT`, `EASEMENT`,
 * `NEIGHBOR_PARCEL`, or dismisses `CV_UNREVIEWED_ROOF` / `CV_UNREVIEWED_POOL`). Own parcel boundary is never deleted.
 */
export function deleteEditableElementById(parcel: ParcelRecord, selectedId: string): ParcelRecord {
  const target = resolveEditableElement(parcel, selectedId);
  if (!target || target.kind === 'OWN_PARCEL') return parcel;
  if (target.kind === 'BUILDING') {
    return removeAssistedVectorElement(parcel, 'BUILDING', selectedId);
  }
  if (
    target.kind === 'POOL_EXEMPT' ||
    target.kind === 'POLY_EXEMPT' ||
    target.kind === 'LINE_EXEMPT'
  ) {
    return removeAssistedVectorElement(parcel, 'EXEMPT', selectedId);
  }
  if (target.kind === 'EASEMENT') {
    return removeAssistedVectorElement(parcel, 'EASEMENT', selectedId);
  }
  if (target.kind === 'NEIGHBOR_PARCEL') {
    return removeAssistedNeighborParcelBoundary(parcel, selectedId);
  }
  if (target.kind === 'CV_UNREVIEWED_ROOF') {
    return reviewCvRoofDetection(parcel, selectedId, 'DISMISS_FALSE_POSITIVE');
  }
  if (target.kind === 'CV_UNREVIEWED_POOL' && parcel.cvAnalysis) {
    const baseCtx = ensureParcelVectorContext(parcel);
    const nextCv: ParcelOrthophotoCvAnalysis = {
      ...parcel.cvAnalysis,
      detectedPools: (parcel.cvAnalysis.detectedPools ?? []).filter((p) => p.id !== selectedId),
    };
    return recomputeParcelFromEditedContext(
      parcel,
      {
        ...baseCtx,
        exemptFeatures: baseCtx.exemptFeatures.filter((ex) => ex.id !== `exempt-${selectedId}`),
      },
      nextCv
    );
  }
  return parcel;
}

/**
 * Unified draft-commit helper for `MapZonesView` so polygon/polyline drawing, 1-click roof/pool stamps,
 * own/neighbor boundary tracing, and `redrawTargetId` shape replacement stay modular and unit-tested.
 */
export function commitAssistedMapDraft(params: {
  parcel: ParcelRecord;
  subTool: AssistedSubTool;
  draftPoints: LatLon[];
  redrawTargetId?: string | null;
  roofMaterial?: RoofMaterialType;
  customDraftLabel?: string;
  easementPreset: EasementPresetCode;
  easementHalfWidthM: number;
  exemptPreset: ExemptPresetCode;
  exemptHalfWidthM: number;
}): { parcel: ParcelRecord; statusMessagePt: string; selectId?: string } | null {
  const {
    parcel,
    subTool,
    draftPoints,
    redrawTargetId,
    roofMaterial,
    customDraftLabel,
    easementPreset,
    easementHalfWidthM,
    exemptPreset,
    exemptHalfWidthM,
  } = params;

  if (redrawTargetId) {
    const target = resolveEditableElement(parcel, redrawTargetId);
    if (!target || draftPoints.length < target.minPoints) return null;
    const updated = updateEditableElementGeometry(parcel, redrawTargetId, draftPoints);
    const withLabel =
      customDraftLabel && customDraftLabel.trim()
        ? updateAssistedElementMetadata(updated, redrawTargetId, { label: customDraftLabel })
        : updated;
    const nextSelId =
      target.kind === 'CV_UNREVIEWED_ROOF'
        ? `hitl-${redrawTargetId}`
        : target.kind === 'CV_UNREVIEWED_POOL'
          ? `exempt-${redrawTargetId}`
          : redrawTargetId;
    return {
      parcel: withLabel,
      statusMessagePt: `Geometria de "${target.label}" redesenhada (${draftPoints.length} vértices) e faixas EPSG:3763 recalculadas.`,
      selectId: nextSelId,
    };
  }

  if ((subTool === 'OWN_BUILDING' || subTool === 'NEIGHBOR_BUILDING') && draftPoints.length >= 3) {
    const newId = `user-bldg-${Date.now()}`;
    const updated = addAssistedBuildingToParcel(parcel, {
      id: newId,
      footprint: draftPoints,
      role: subTool === 'OWN_BUILDING' ? 'OWN' : 'NEIGHBOR',
      roofMaterial,
      label: customDraftLabel,
    });
    return {
      parcel: updated,
      statusMessagePt:
        subTool === 'OWN_BUILDING'
          ? 'Telhado próprio guardado e faixas 0–2–10–50 m recalculadas.'
          : 'Telhado vizinho guardado e obrigação induzida recalculada.',
      selectId: newId,
    };
  }

  if (subTool === 'POOL_WATER' && draftPoints.length >= 3) {
    const newId = `user-pool-${Date.now()}`;
    const updated = addAssistedPoolToParcel(parcel, {
      id: newId,
      footprint: draftPoints,
      label: customDraftLabel,
    });
    return {
      parcel: updated,
      statusMessagePt: 'Piscina / espelho de água marcado como superfície incombustível isenta.',
      selectId: newId,
    };
  }

  if (subTool === 'OWN_BOUNDARY' && draftPoints.length >= 3) {
    const updated = updateOwnParcelBoundaryVertices(parcel, draftPoints, customDraftLabel);
    return {
      parcel: updated,
      statusMessagePt: `Limite da propriedade própria atualizado (${draftPoints.length} vértices · ${updated.spatial.totalAreaM2} m²).`,
      selectId: 'OWN_PARCEL',
    };
  }

  if (subTool === 'NEIGHBOR_BOUNDARY' && draftPoints.length >= 3) {
    const newId = `user-nb-parcel-${Date.now()}`;
    const updated = addAssistedNeighborParcelBoundary(parcel, {
      id: newId,
      polygon: draftPoints,
      label: customDraftLabel,
    });
    return {
      parcel: updated,
      statusMessagePt: 'Limite de propriedade vizinha adicionado ao contexto cadastral.',
      selectId: newId,
    };
  }

  if (subTool === 'EASEMENT_LINE' && draftPoints.length >= 2) {
    const newId = `user-eas-${Date.now()}`;
    const updated = addAssistedEasementToParcel(parcel, {
      id: newId,
      centerline: draftPoints,
      preset: easementPreset,
      bufferHalfWidthM: easementHalfWidthM,
      label: customDraftLabel,
    });
    return {
      parcel: updated,
      statusMessagePt: `Corredor linear (±${easementHalfWidthM} m) guardado e subtraído em EPSG:3763.`,
      selectId: newId,
    };
  }

  if (subTool === 'EXEMPT_ZONE') {
    const minPts = EXEMPT_PRESETS[exemptPreset].minPoints;
    if (draftPoints.length < minPts) return null;
    const newId = `user-exempt-${Date.now()}`;
    const updated = addAssistedExemptZoneToParcel(parcel, {
      id: newId,
      points: draftPoints,
      preset: exemptPreset,
      bufferHalfWidthM: exemptHalfWidthM,
      label: customDraftLabel,
    });
    return {
      parcel: updated,
      statusMessagePt: 'Zona protegida / isenta guardada nas faixas EPSG:3763.',
      selectId: newId,
    };
  }

  return null;
}

