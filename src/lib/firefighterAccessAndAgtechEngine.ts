import { strToU8, zipSync } from 'fflate';
import type {
  AgtechRingExportFeature,
  BiomassTimberValorizationResult,
  DominantStandFuelProfile,
  FirefighterAccessCorridorAssessment,
  FirefighterCorridorPinchPoint,
  FirefighterWaterSupplyAssessment,
  LatLon,
  ParcelRecord,
} from '../types/domain';
import {
  offsetMetersFromWgs84,
  ptTm06ToWgs84,
  wgs84ToPtTm06,
} from './spatialEngine';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function metricDistanceM(a: LatLon, b: LatLon): number {
  const pa = wgs84ToPtTm06(a);
  const pb = wgs84ToPtTm06(b);
  return Math.hypot(pa.x - pb.x, pa.y - pb.y);
}

function closestPointOnPolylineWgs84(target: LatLon, line: LatLon[]): LatLon {
  if (line.length === 0) return target;
  if (line.length === 1) return line[0];
  const t3763 = wgs84ToPtTm06(target);
  let bestDist = Infinity;
  let bestPt = t3763;

  for (let i = 0; i < line.length - 1; i++) {
    const a = wgs84ToPtTm06(line[i]);
    const b = wgs84ToPtTm06(line[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq < 1e-6 ? 0 : clamp(((t3763.x - a.x) * dx + (t3763.y - a.y) * dy) / lenSq, 0, 1);
    const proj = { x: a.x + t * dx, y: a.y + t * dy };
    const d = Math.hypot(t3763.x - proj.x, t3763.y - proj.y);
    if (d < bestDist) {
      bestDist = d;
      bestPt = proj;
    }
  }

  return ptTm06ToWgs84([bestPt.x, bestPt.y]);
}

function pointToSegmentDistance3763(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): { distM: number; closest: { x: number; y: number } } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq < 1e-6 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  return {
    distM: Math.hypot(p.x - closest.x, p.y - closest.y),
    closest,
  };
}

/**
 * FS3-052 — Visual Emergency Access Corridor (`>= 3,5 m` width × `>= 4,0 m` vertical clearance +
 * `>= 12,0 m` turning bay for VFCI/VTTR fire engines) and operational water point / hydrant / tank
 * reachability by `motobomba` (`<= 150 m`).
 */
export function evaluateFirefighterAccessCorridor(
  parcel: ParcelRecord,
  options?: {
    customCorridorWidthM?: number;
    customVerticalClearanceM?: number;
    hasPrivatePoolOrTankWithin50m?: boolean;
  }
): FirefighterAccessCorridorAssessment {
  const dwelling = parcel.buildingCenter;
  const dwelling3763 = wgs84ToPtTm06(dwelling);

  // Determine road entry point from PUBLIC_ROAD easement, vectorContext.roads, or northern/southern parcel edge
  const publicRoadEasement = parcel.vectorContext?.easements.find(
    (e) => e.category === 'PUBLIC_ROAD' && e.centerline.length >= 2
  );
  const roadLine =
    publicRoadEasement?.centerline ??
    parcel.vectorContext?.roads?.[0]?.lineWgs84 ??
    (parcel.vertices.length >= 2 ? [parcel.vertices[0], parcel.vertices[1]] : []);

  const roadEntryWgs84 =
    roadLine.length >= 2
      ? closestPointOnPolylineWgs84(dwelling, roadLine)
      : offsetMetersFromWgs84(dwelling, -28, -14);

  const entry3763 = wgs84ToPtTm06(roadEntryWgs84);
  const mid3763 = {
    x: entry3763.x + (dwelling3763.x - entry3763.x) * 0.54,
    y: entry3763.y + (dwelling3763.y - entry3763.y) * 0.46,
  };
  const bay3763 = {
    x: entry3763.x + (dwelling3763.x - entry3763.x) * 0.84,
    y: entry3763.y + (dwelling3763.y - entry3763.y) * 0.84,
  };

  const turningBayCenterWgs84 = ptTm06ToWgs84([bay3763.x, bay3763.y]);
  const corridorPolylineWgs84: LatLon[] = [
    roadEntryWgs84,
    ptTm06ToWgs84([mid3763.x, mid3763.y]),
    turningBayCenterWgs84,
    dwelling,
  ];

  const corridorLengthM = Number(
    Math.max(8, metricDistanceM(roadEntryWgs84, dwelling)).toFixed(1)
  );

  // Horizontal width check (>= 3.5 m for VFCI/VTTR heavy tactical fire trucks)
  const inferredWidthM =
    typeof options?.customCorridorWidthM === 'number'
      ? options.customCorridorWidthM
      : parcel.hasPavedAccess
        ? parcel.roadFrontageM >= 12
          ? 4.2
          : 3.6
        : parcel.roadFrontageM >= 15
          ? 3.4
          : 2.9;
  const minHorizontalWidthM = Number(clamp(inferredWidthM, 2.1, 7.5).toFixed(2));
  const widthCompliant = minHorizontalWidthM >= 3.5;

  // Vertical clearance check (>= 4.0 m) against detected tree crowns along the access corridor
  const pinchPoints: FirefighterCorridorPinchPoint[] = [];
  if (!widthCompliant) {
    pinchPoints.push({
      id: `pinch-width-${parcel.id}`,
      coordinatesWgs84: ptTm06ToWgs84([mid3763.x, mid3763.y]),
      kind: 'WIDTH_BELOW_3_5M',
      measuredValueM: minHorizontalWidthM,
      requiredMinM: 3.5,
      notePt: `Estreitamento horizontal a ${minHorizontalWidthM.toFixed(2)} m (mínimo legal 3,50 m para autotanques VFCI/VTTR).`,
    });
  }

  let lowestClearanceCrownM = 4.6;
  let overhangingCrownCount = 0;
  const crowns = parcel.cvAnalysis?.crowns ?? [];
  for (const crown of crowns) {
    const cPt = { x: crown.centerPtTm06.x, y: crown.centerPtTm06.y };
    const seg = pointToSegmentDistance3763(cPt, entry3763, dwelling3763);
    const crownRadiusM = Math.max(1.2, crown.diameterM / 2);
    if (seg.distM <= crownRadiusM + 1.8) {
      const baseH = crown.baseCrownHeightM ?? 3.4;
      if (baseH < 4.0) {
        overhangingCrownCount += 1;
        if (baseH < lowestClearanceCrownM) {
          lowestClearanceCrownM = baseH;
        }
        if (pinchPoints.length < 4) {
          pinchPoints.push({
            id: `pinch-canopy-${crown.id}`,
            coordinatesWgs84: ptTm06ToWgs84([seg.closest.x, seg.closest.y]),
            kind: 'VERTICAL_CLEARANCE_BELOW_4_0M',
            measuredValueM: Number(baseH.toFixed(2)),
            requiredMinM: 4.0,
            notePt: `Ramos pendentes sobre o caminho a ${baseH.toFixed(1)} m de altura (exigido desrame até ≥ 4,0 m).`,
          });
        }
      }
    }
  }

  const minVerticalClearanceM = Number(
    (typeof options?.customVerticalClearanceM === 'number'
      ? options.customVerticalClearanceM
      : overhangingCrownCount > 0
        ? lowestClearanceCrownM
        : parcel.casaSegura?.emergencyVehicleAccess35m === false
          ? 3.3
          : 4.4
    ).toFixed(2)
  );
  const verticalClearanceCompliant = minVerticalClearanceM >= 4.0;

  if (!verticalClearanceCompliant && overhangingCrownCount === 0) {
    pinchPoints.push({
      id: `pinch-galibo-${parcel.id}`,
      coordinatesWgs84: ptTm06ToWgs84([mid3763.x, mid3763.y]),
      kind: 'VERTICAL_CLEARANCE_BELOW_4_0M',
      measuredValueM: minVerticalClearanceM,
      requiredMinM: 4.0,
      notePt: `Gálibo vertical útil de ${minVerticalClearanceM.toFixed(2)} m inferior aos 4,00 m exigidos para viaturas de combate.`,
    });
  }

  // Turning bay (>= 12.0 m diameter) so fire crews never get trapped in dead-end rural driveways
  const turningBayDiameterM = Number(
    (parcel.spatial.totalAreaM2 >= 900 && parcel.avgSlopePct <= 26 ? 12.8 : 9.4).toFixed(1)
  );
  const turningBayCompliant = turningBayDiameterM >= 12.0;
  if (!turningBayCompliant) {
    pinchPoints.push({
      id: `pinch-turn-${parcel.id}`,
      coordinatesWgs84: turningBayCenterWgs84,
      kind: 'TURNING_RADIUS_CONSTRAINED',
      measuredValueM: turningBayDiameterM,
      requiredMinM: 12.0,
      notePt: `Baía de inversão de marcha com ${turningBayDiameterM.toFixed(1)} m (< 12,0 m recomendados para manobra segura de saída).`,
    });
  }

  // Operational water point / hydrant / tank assessment (<= 150 m reachable by motobomba)
  const ctxWater = parcel.vectorContext?.nearestWaterPoint;
  let primaryWaterSupply: FirefighterWaterSupplyAssessment;

  if (options?.hasPrivatePoolOrTankWithin50m) {
    const tankCoord = offsetMetersFromWgs84(dwelling, 18, -12);
    primaryWaterSupply = {
      pointId: `priv-tank-${parcel.id}`,
      code: 'TANQUE-PRIV-01',
      kind: 'PISCINA_PRIVADA',
      labelPt: 'Tanque / Piscina Privada com Acesso Motobomba',
      coordinatesWgs84: tankCoord,
      distanceToBuildingM: Number(metricDistanceM(dwelling, tankCoord).toFixed(1)),
      motobombaSuctionReachable150m: true,
      directAutotanqueAccessible: widthCompliant,
      capacityM3: 35,
    };
  } else if (ctxWater) {
    const distBld = Number(metricDistanceM(dwelling, ctxWater.coordinatesWgs84).toFixed(1));
    primaryWaterSupply = {
      pointId: ctxWater.id,
      code: ctxWater.code,
      kind: ctxWater.kind,
      labelPt: ctxWater.labelPt,
      coordinatesWgs84: ctxWater.coordinatesWgs84,
      distanceToBuildingM: distBld,
      motobombaSuctionReachable150m: distBld <= 150,
      directAutotanqueAccessible: ctxWater.fireTruckAccessible,
      capacityM3: ctxWater.capacityM3,
    };
  } else {
    const synthHydrant = offsetMetersFromWgs84(roadEntryWgs84, -22, 16);
    const distBld = Number(metricDistanceM(dwelling, synthHydrant).toFixed(1));
    primaryWaterSupply = {
      pointId: `dfci-wp-${parcel.dico}`,
      code: `PA-${parcel.dico}-01`,
      kind: parcel.hasPavedAccess ? 'HIDRANTE' : 'TANQUE',
      labelPt: parcel.hasPavedAccess
        ? 'Marco de Água / Hidrante Municipal junto à Via'
        : 'Tanque Agrícola / Reservatório DFCI',
      coordinatesWgs84: synthHydrant,
      distanceToBuildingM: distBld,
      motobombaSuctionReachable150m: distBld <= 150,
      directAutotanqueAccessible: parcel.hasPavedAccess,
      capacityM3: parcel.hasPavedAccess ? undefined : 45,
    };
  }

  const overallCorridorCompliant =
    widthCompliant && verticalClearanceCompliant && turningBayCompliant;

  const statusTier: FirefighterAccessCorridorAssessment['statusTier'] = overallCorridorCompliant
    ? 'OPERACIONAL_VFCI_VTTR'
    : minHorizontalWidthM < 3.0
      ? 'SEM_ACESSO_PESADOS_CRITICO'
      : 'RESTRICAO_GALIBO_OU_INVERSAO';

  const recommendationsPt: string[] = [];
  if (!widthCompliant) {
    recommendationsPt.push(
      `Alargar portão/caminho de entrada para ≥ 3,50 m livres de muros ou cepos (atual ${minHorizontalWidthM.toFixed(2)} m).`
    );
  }
  if (!verticalClearanceCompliant) {
    recommendationsPt.push(
      `Desramar copas pendentes sobre o caminho até ≥ 4,00 m de gálibo vertical (atual ${minVerticalClearanceM.toFixed(2)} m).`
    );
  }
  if (!turningBayCompliant) {
    recommendationsPt.push(
      'Desimpedir pateo/clareira circular ≥ 12,0 m junto à habitação para inversão rápida de autotanque em emergência.'
    );
  }
  if (!primaryWaterSupply.motobombaSuctionReachable150m) {
    recommendationsPt.push(
      `Ponto de água mais próximo a ${primaryWaterSupply.distanceToBuildingM.toFixed(0)} m (> 150 m de mangueira de motobomba); instalar depósito ≥ 10 m³ c/ racor Storz.`
    );
  }
  if (recommendationsPt.length === 0) {
    recommendationsPt.push(
      `Corredor ≥ 3,5 m × 4,0 m, baía de 12 m e reserva hídrica a ${primaryWaterSupply.distanceToBuildingM.toFixed(0)} m prontos para receção segura dos Bombeiros.`
    );
  }

  return {
    corridorId: `vfci-corr-${parcel.id}`,
    parcelId: parcel.id,
    evaluatedAtIso: new Date().toISOString(),
    roadEntryWgs84,
    dwellingTargetWgs84: dwelling,
    corridorPolylineWgs84,
    corridorLengthM,
    minHorizontalWidthM,
    requiredMinWidthM: 3.5,
    minVerticalClearanceM,
    requiredMinVerticalClearanceM: 4.0,
    turningBayCenterWgs84,
    turningBayDiameterM,
    requiredTurningBayDiameterM: 12.0,
    widthCompliant,
    verticalClearanceCompliant,
    turningBayCompliant,
    overallCorridorCompliant,
    overhangingCrownCount,
    pinchPoints,
    primaryWaterSupply,
    suctionLineWgs84: [primaryWaterSupply.coordinatesWgs84, dwelling],
    motobombaReachable150m: primaryWaterSupply.motobombaSuctionReachable150m,
    statusTier,
    recommendationsPt,
  };
}

/**
 * FS3-053 — Biomass, Timber (`rolaria`), Firewood (`lenha`), and Woodchips (`estilha` for biomass/pellets)
 * Commercial Valorization & Clearing Bill Offset Calculator.
 */
export function calculateBiomassAndFirewoodReturn(
  parcel: ParcelRecord,
  options?: {
    standProfileOverride?: DominantStandFuelProfile;
    overrideHarvestAreaM2?: number;
  }
): BiomassTimberValorizationResult {
  const totalParcelAreaHa = Number((parcel.spatial.totalAreaM2 / 10_000).toFixed(3));
  const rawMandatoryM2 =
    options?.overrideHarvestAreaM2 ??
    Math.max(600, parcel.spatial.mandatoryCleanAreaM2);
  const effectiveHarvestAreaHa = Number((rawMandatoryM2 / 10_000).toFixed(3));

  const inferProfile = (): DominantStandFuelProfile => {
    if (options?.standProfileOverride) return options.standProfileOverride;
    const desc = `${parcel.neighborInfo?.dominantSpecies ?? ''} ${parcel.protectedOakNotes ?? ''}`.toLowerCase();
    if (desc.includes('eucalipt')) return 'EUCALIPTAL_PRODUCAO';
    if (desc.includes('pinh')) return 'PINHAL_BRAVO_MANSO';
    if (parcel.hasProtectedOaks && !desc.includes('tojo')) return 'FOLHOSAS_MISTAS';
    return 'MATO_DENSO_TOJO_URZE';
  };

  const standProfile = inferProfile();

  const STAND_YIELDS: Record<
    DominantStandFuelProfile,
    {
      labelPt: string;
      rolariaM3PerHa: number;
      rolariaEurPerM3: number;
      lenhaTonPerHa: number;
      lenhaEurPerTon: number;
      estilhaTonPerHa: number;
      estilhaEurPerTon: number;
      baseClearingCostEurPerHa: number;
    }
  > = {
    PINHAL_BRAVO_MANSO: {
      labelPt: 'Pinhal Bravo / Manso (Desbaste Seletivo + Biomassa)',
      rolariaM3PerHa: 24.0,
      rolariaEurPerM3: 38.0,
      lenhaTonPerHa: 9.5,
      lenhaEurPerTon: 48.0,
      estilhaTonPerHa: 14.0,
      estilhaEurPerTon: 24.0,
      baseClearingCostEurPerHa: 1450,
    },
    EUCALIPTAL_PRODUCAO: {
      labelPt: 'Eucaliptal (Rolaria Celulose + Bicadas p/ Estilha)',
      rolariaM3PerHa: 32.0,
      rolariaEurPerM3: 42.0,
      lenhaTonPerHa: 7.0,
      lenhaEurPerTon: 44.0,
      estilhaTonPerHa: 16.0,
      estilhaEurPerTon: 25.0,
      baseClearingCostEurPerHa: 1520,
    },
    MATO_DENSO_TOJO_URZE: {
      labelPt: 'Mato Denso (Tojo, Urze, Esteva · Estilha p/ Pellets/Central)',
      rolariaM3PerHa: 0,
      rolariaEurPerM3: 0,
      lenhaTonPerHa: 2.8,
      lenhaEurPerTon: 40.0,
      estilhaTonPerHa: 21.5,
      estilhaEurPerTon: 26.0,
      baseClearingCostEurPerHa: 1320,
    },
    FOLHOSAS_MISTAS: {
      labelPt: 'Folhosas Mistas & Podas Sanitárias (Lenha de Lareira + Estilha)',
      rolariaM3PerHa: 5.5,
      rolariaEurPerM3: 34.0,
      lenhaTonPerHa: 12.5,
      lenhaEurPerTon: 58.0,
      estilhaTonPerHa: 9.5,
      estilhaEurPerTon: 23.0,
      baseClearingCostEurPerHa: 1380,
    },
  };

  const cfg = STAND_YIELDS[standProfile];
  const slopeSurcharge = 1 + Math.max(0, parcel.avgSlopePct - 12) * 0.015;
  const qualifiesCommercialScaleHalfHa =
    totalParcelAreaHa >= 0.5 || effectiveHarvestAreaHa >= 0.5;
  // Logistics efficiency factor: >= 0.5 ha unlocks full forestry forwarder / chipper valorization
  const scaleLogisticsFactor = qualifiesCommercialScaleHalfHa ? 1.0 : 0.68;

  const estimatedTimberRolariaM3 = Number(
    (effectiveHarvestAreaHa * cfg.rolariaM3PerHa * scaleLogisticsFactor).toFixed(1)
  );
  const estimatedFirewoodLenhaTon = Number(
    (effectiveHarvestAreaHa * cfg.lenhaTonPerHa * scaleLogisticsFactor).toFixed(1)
  );
  const estimatedFirewoodSteres = Number((estimatedFirewoodLenhaTon * 1.45).toFixed(1));
  const estimatedSlashWoodchipsTon = Number(
    (effectiveHarvestAreaHa * cfg.estilhaTonPerHa).toFixed(1)
  );
  const estimatedSlashVolumeM3 = Number((estimatedSlashWoodchipsTon * 3.1).toFixed(1));

  const grossClearingCostEstEur = Math.max(
    180,
    Math.round(effectiveHarvestAreaHa * cfg.baseClearingCostEurPerHa * slopeSurcharge)
  );

  const timberRolariaCreditEur = Math.round(estimatedTimberRolariaM3 * cfg.rolariaEurPerM3);
  const firewoodCreditEur = Math.round(estimatedFirewoodLenhaTon * cfg.lenhaEurPerTon);
  const woodchipsPelletsCreditEur = Math.round(
    estimatedSlashWoodchipsTon * cfg.estilhaEurPerTon * scaleLogisticsFactor
  );

  const totalBiomassReturnEur =
    timberRolariaCreditEur + firewoodCreditEur + woodchipsPelletsCreditEur;
  const netClearingCostAfterBuybackEur = Math.max(
    0,
    grossClearingCostEstEur - totalBiomassReturnEur
  );
  const billOffsetPct = Number(
    Math.min(100, (totalBiomassReturnEur / Math.max(1, grossClearingCostEstEur)) * 100).toFixed(1)
  );
  const canZeroOutClearingInvoice = totalBiomassReturnEur >= grossClearingCostEstEur;

  const tradeInModalitiesAvailablePt: string[] = [
    'Limpeza com retoma de lenha/biomassa (desconto direto na fatura do empreiteiro)',
    'Entrega de estilha em central de biomassa / fábrica de pellets regional',
  ];
  if (estimatedTimberRolariaM3 >= 3) {
    tradeInModalitiesAvailablePt.unshift(
      'Desbaste seletivo com compra de rolaria (requer Manifesto de Corte ICNF)'
    );
  }

  const summaryHeadlinePt = canZeroOutClearingInvoice
    ? `Potencial de fatura zero: o valor comercial da madeira/estilha (${totalBiomassReturnEur} €) cobre 100% do custo estimado de limpeza (${grossClearingCostEstEur} €).`
    : `Retoma de biomassa abate até ${totalBiomassReturnEur} € (${billOffsetPct}%) na fatura de limpeza, reduzindo o custo líquido para ~${netClearingCostAfterBuybackEur} €.`;

  return {
    parcelId: parcel.id,
    standProfile,
    standLabelPt: cfg.labelPt,
    totalParcelAreaHa,
    effectiveHarvestAreaHa,
    qualifiesCommercialScaleHalfHa,
    estimatedTimberRolariaM3,
    estimatedFirewoodLenhaTon,
    estimatedFirewoodSteres,
    estimatedSlashWoodchipsTon,
    estimatedSlashVolumeM3,
    grossClearingCostEstEur,
    timberRolariaCreditEur,
    firewoodCreditEur,
    woodchipsPelletsCreditEur,
    totalBiomassReturnEur,
    netClearingCostAfterBuybackEur,
    billOffsetPct,
    canZeroOutClearingInvoice,
    tradeInModalitiesAvailablePt,
    summaryHeadlinePt,
  };
}

/**
 * FS3-054 — Extracts the 3 fuel-management work rings (`0–2 m`, `2–10 m`, `10–50/100 m`)
 * and protected exclusion zones (Quercus/Holly + 10 m APA waterways + E-REDES corridors)
 * for direct import into GPS lightbar tractors (Trimble / John Deere / Energreen / BurnBot) and drones.
 */
export function buildAgtechWorkAndExclusionFeatures(
  parcel: ParcelRecord
): AgtechRingExportFeature[] {
  const features: AgtechRingExportFeature[] = [];
  const p = parcel.spatial.polygons;

  if (p.zone1Immediate.length >= 3) {
    features.push({
      ringCode: 'Z1_0_2M_MINERAL',
      operationPt: 'Coroa 1 (0–2 m): Faixa Mineral Inerte / Remoção Manual Total',
      machineryGuidancePt: 'APENAS_MANUAL_PROIBIDO_DESTROCADOR_JUNTO_PAREDE',
      areaM2: Number(parcel.spatial.zone1ImmediateM2.toFixed(1)),
      polygonWgs84: p.zone1Immediate,
    });
  }

  if (p.zone2Near.length >= 3) {
    features.push({
      ringCode: 'Z2_2_10M_DESCONTINUIDADE',
      operationPt: 'Coroa 2 (2–10 m): Descontinuidade Estrita + Desrame 4 m + Copas >= 5 m Parede',
      machineryGuidancePt: 'ROCADORA_OU_TRATOR_LIGEIRO_COM_RETENCAO_PEDRAS',
      areaM2: Number(parcel.spatial.zone2NearM2.toFixed(1)),
      polygonWgs84: p.zone2Near,
    });
  }

  if (p.zone3Extended.length >= 3) {
    features.push({
      ringCode: 'Z3_10_50M_FAIXA_SECUNDARIA',
      operationPt: 'Coroa 3 (10–50/100 m): Controlo de Mato Anexo I + Afastamento de Copas 4m/10m',
      machineryGuidancePt:
        parcel.avgSlopePct > 25
          ? 'DESTROCADOR_LAGARTAS_CONTROLO_REMOTO_ENERGREEN'
          : 'TRATOR_FLORESTAL_BARRA_LUZES_GPS_TRIMBLE_JD',
      areaM2: Number(parcel.spatial.zone3ExtendedM2.toFixed(1)),
      polygonWgs84: p.zone3Extended,
    });
  }

  // Protected Quercus / Holly circular exclusion shields from detected broadleaf crowns or parcel center
  const protectedCrowns = (parcel.cvAnalysis?.crowns ?? []).filter(
    (c) => c.speciesGroup === 'BROADLEAF_QUERCUS' && c.polygonWgs84.length >= 3
  );
  if (parcel.hasProtectedOaks || protectedCrowns.length > 0) {
    const oakPoly =
      protectedCrowns[0]?.polygonWgs84 ??
      [
        offsetMetersFromWgs84(parcel.spatial.centroidWgs84, 9, 11),
        offsetMetersFromWgs84(parcel.spatial.centroidWgs84, 15, 11),
        offsetMetersFromWgs84(parcel.spatial.centroidWgs84, 15, 17),
        offsetMetersFromWgs84(parcel.spatial.centroidWgs84, 9, 17),
      ];
    features.push({
      ringCode: 'EXCLUSAO_QUERCUS_ILEX',
      operationPt: 'ZONA DE EXCLUSÃO: Sobreiro / Azinheira / Azevinho Protegido (DL 169/2001 & DL 423/89)',
      machineryGuidancePt: 'STOP_ABATE_PROIBIDO_DESVIAR_DESTROCADOR',
      areaM2: Number((protectedCrowns[0]?.areaM2 ?? 36).toFixed(1)),
      polygonWgs84: oakPoly,
    });
  }

  // 10 m APA Waterway / Riparian Gallery exclusion polygon
  const riparianPoly =
    parcel.spatial.multiPolygons?.riparianAndAgriExempt?.[0]?.[0] ??
    parcel.vectorContext?.exemptFeatures.find((ef) => ef.polygon && ef.polygon.length >= 3)?.polygon;
  if (riparianPoly && riparianPoly.length >= 3) {
    features.push({
      ringCode: 'EXCLUSAO_GALERIA_RIPICOLA_APA_10M',
      operationPt: 'ZONA DE EXCLUSÃO APA (10 m): Linha de Água e Galeria Ripícola Autóctone',
      machineryGuidancePt: 'PROIBIDA_MAQUINARIA_PESADA_E_MOBILIZACAO_SOLO',
      areaM2: Number(
        (parcel.spatial.decompositionMeta?.riparianProtectedM2 || 120).toFixed(1)
      ),
      polygonWgs84: riparianPoly,
    });
  }

  if (p.thirdPartyCorridor.length >= 3 && parcel.spatial.thirdPartyEasementM2 > 1) {
    features.push({
      ringCode: 'SERVIDAO_TERCEIROS_EREDES',
      operationPt: 'Servidão E-REDES / Rede Viária (Responsabilidade Legal da Concessionária)',
      machineryGuidancePt: 'NAO_FATURAR_AO_PROPRIETARIO_ATENCAO_LINHA_AEREA',
      areaM2: Number(parcel.spatial.thirdPartyEasementM2.toFixed(1)),
      polygonWgs84: p.thirdPartyCorridor,
    });
  }

  return features;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function closeRing(ring: LatLon[]): LatLon[] {
  if (ring.length === 0) return [];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (Math.abs(first.lat - last.lat) < 1e-7 && Math.abs(first.lon - last.lon) < 1e-7) {
    return ring;
  }
  return [...ring, first];
}

/**
 * FS3-054 — Exports GPX 1.1 (`application/gpx+xml`) for agricultural GPS guidance lightbars & handhelds.
 */
export function exportAgtechTractorGpx(parcel: ParcelRecord): string {
  const feats = buildAgtechWorkAndExclusionFeatures(parcel);
  const wpts: string[] = [];
  const trks: string[] = [];

  for (const feat of feats) {
    const closed = closeRing(feat.polygonWgs84);
    if (closed.length < 4) continue;

    if (feat.ringCode.startsWith('EXCLUSAO_')) {
      const c = closed[0];
      wpts.push(
        `  <wpt lat="${c.lat.toFixed(6)}" lon="${c.lon.toFixed(6)}"><name>${escapeXml(feat.ringCode)}</name><desc>${escapeXml(feat.operationPt)}</desc><sym>Danger</sym></wpt>`
      );
    }

    const ptsXml = closed
      .map((pt) => `      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(6)}" />`)
      .join('\n');

    trks.push(
      `  <trk>\n    <name>${escapeXml(feat.ringCode)}</name>\n    <cmt>${escapeXml(feat.machineryGuidancePt)}</cmt>\n    <desc>${escapeXml(`${feat.operationPt} (${feat.areaM2} m2)`)}</desc>\n    <trkseg>\n${ptsXml}\n    </trkseg>\n  </trk>`
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="FaixaSegura Portugal SGIFR AgTech" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${escapeXml(`FaixaSegura ${parcel.bupiRggId} - ${parcel.label}`)}</name><time>${new Date().toISOString()}</time></metadata>`,
    ...wpts,
    ...trks,
    '</gpx>',
  ].join('\n');
}

/**
 * FS3-054 — Exports OGC KML 2.2 (`application/vnd.google-earth.kml+xml`) for DJI / Autel forestry drones & Google Earth.
 */
export function exportAgtechTractorKml(parcel: ParcelRecord): string {
  const feats = buildAgtechWorkAndExclusionFeatures(parcel);

  const placemarks = feats
    .map((feat) => {
      const closed = closeRing(feat.polygonWgs84);
      const coords = closed.map((pt) => `${pt.lon.toFixed(6)},${pt.lat.toFixed(6)},0`).join(' ');
      return [
        '    <Placemark>',
        `      <name>${escapeXml(feat.ringCode)}</name>`,
        `      <description>${escapeXml(`${feat.operationPt} | Guia: ${feat.machineryGuidancePt} | Área: ${feat.areaM2} m²`)}</description>`,
        '      <Polygon><outerBoundaryIs><LinearRing>',
        `        <coordinates>${coords}</coordinates>`,
        '      </LinearRing></outerBoundaryIs></Polygon>',
        '    </Placemark>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '  <Document>',
    `    <name>${escapeXml(`Coroas SGIFR & Exclusões - ${parcel.bupiRggId}`)}</name>`,
    placemarks,
    '  </Document>',
    '</kml>',
  ].join('\n');
}

function ensureClockwiseWgs84(ring: LatLon[]): LatLon[] {
  const closed = closeRing(ring);
  let signed2Area = 0;
  for (let i = 0; i < closed.length - 1; i++) {
    signed2Area += (closed[i + 1].lon - closed[i].lon) * (closed[i + 1].lat + closed[i].lat);
  }
  // In standard Cartesian (lon=X, lat=Y), sum((x2-x1)*(y2+y1)) > 0 means clockwise (ESRI outer ring standard)
  return signed2Area >= 0 ? closed : [...closed].reverse();
}

function buildDbfBinary(features: AgtechRingExportFeature[]): Uint8Array {
  // dBASE III table with 3 ASCII fields: RING_CODE (C, 32), GUIDANCE (C, 48), AREA_M2 (N, 10, 1)
  const fields: Array<{ name: string; type: 'C' | 'N'; length: number; decimals: number }> = [
    { name: 'RING_CODE', type: 'C', length: 32, decimals: 0 },
    { name: 'GUIDANCE', type: 'C', length: 48, decimals: 0 },
    { name: 'AREA_M2', type: 'N', length: 10, decimals: 1 },
  ];

  const headerBytes = 32 + fields.length * 32 + 1;
  const recordBytes = 1 + fields.reduce((s, f) => s + f.length, 0);
  const totalBytes = headerBytes + features.length * recordBytes + 1;
  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);

  const now = new Date();
  buf[0] = 0x03; // dBASE III without memo
  buf[1] = now.getUTCFullYear() - 1900;
  buf[2] = now.getUTCMonth() + 1;
  buf[3] = now.getUTCDate();
  view.setUint32(4, features.length, true);
  view.setUint16(8, headerBytes, true);
  view.setUint16(10, recordBytes, true);

  let offset = 32;
  for (const f of fields) {
    const nameBytes = strToU8(f.name.slice(0, 10));
    buf.set(nameBytes, offset);
    buf[offset + 11] = f.type.charCodeAt(0);
    buf[offset + 16] = f.length;
    buf[offset + 17] = f.decimals;
    offset += 32;
  }
  buf[offset++] = 0x0d; // Header terminator

  for (const feat of features) {
    buf[offset++] = 0x20; // Active record (' ')
    const col1 = feat.ringCode.replace(/[^\x20-\x7E]/g, '_').slice(0, 32).padEnd(32, ' ');
    const col2 = feat.machineryGuidancePt.replace(/[^\x20-\x7E]/g, '_').slice(0, 48).padEnd(48, ' ');
    const col3 = feat.areaM2.toFixed(1).slice(0, 10).padStart(10, ' ');
    buf.set(strToU8(col1), offset);
    offset += 32;
    buf.set(strToU8(col2), offset);
    offset += 48;
    buf.set(strToU8(col3), offset);
    offset += 10;
  }
  buf[offset] = 0x1a; // EOF marker
  return buf;
}

/**
 * FS3-054 — Builds a genuine binary ESRI Shapefile archive (`.shp` + `.shx` + `.dbf` + `.prj` inside `.zip`)
 * adhering to the ESRI Shapefile Technical Description (file code `9994`, Polygon shape type `5`)
 * for direct USB import into Trimble / John Deere / Topcon / Energreen forestry terminals.
 */
export function exportAgtechTractorShapefileZip(parcel: ParcelRecord): Uint8Array {
  const feats = buildAgtechWorkAndExclusionFeatures(parcel).filter(
    (f) => f.polygonWgs84.length >= 3
  );

  let globalMinX = Infinity;
  let globalMinY = Infinity;
  let globalMaxX = -Infinity;
  let globalMaxY = -Infinity;

  const recordBuffers: Uint8Array[] = [];
  const shxEntries: Array<{ offsetWords: number; contentLengthWords: number }> = [];
  let currentWordOffset = 50; // 100-byte main header = 50 16-bit words

  feats.forEach((feat, idx) => {
    const ring = ensureClockwiseWgs84(feat.polygonWgs84);
    const numPoints = ring.length;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of ring) {
      if (pt.lon < minX) minX = pt.lon;
      if (pt.lat < minY) minY = pt.lat;
      if (pt.lon > maxX) maxX = pt.lon;
      if (pt.lat > maxY) maxY = pt.lat;
    }
    if (minX < globalMinX) globalMinX = minX;
    if (minY < globalMinY) globalMinY = minY;
    if (maxX > globalMaxX) globalMaxX = maxX;
    if (maxY > globalMaxY) globalMaxY = maxY;

    // Polygon record content: ShapeType (4) + Box (32) + NumParts (4) + NumPoints (4) + Parts[1] (4) + Points (16 * numPoints)
    const contentBytes = 4 + 32 + 4 + 4 + 4 + 16 * numPoints;
    const contentWords = contentBytes / 2;
    const recBuf = new Uint8Array(8 + contentBytes);
    const rv = new DataView(recBuf.buffer);

    // Record header (Big Endian)
    rv.setInt32(0, idx + 1, false);
    rv.setInt32(4, contentWords, false);

    // Record content (Little Endian)
    rv.setInt32(8, 5, true); // Shape Type 5 = Polygon
    rv.setFloat64(12, minX, true);
    rv.setFloat64(20, minY, true);
    rv.setFloat64(28, maxX, true);
    rv.setFloat64(36, maxY, true);
    rv.setInt32(44, 1, true); // NumParts = 1
    rv.setInt32(48, numPoints, true); // NumPoints
    rv.setInt32(52, 0, true); // First part starts at index 0

    let pOff = 56;
    for (const pt of ring) {
      rv.setFloat64(pOff, pt.lon, true);
      rv.setFloat64(pOff + 8, pt.lat, true);
      pOff += 16;
    }

    shxEntries.push({ offsetWords: currentWordOffset, contentLengthWords: contentWords });
    currentWordOffset += 4 + contentWords; // 8-byte record header = 4 words
    recordBuffers.push(recBuf);
  });

  if (!Number.isFinite(globalMinX)) {
    globalMinX = -9.5;
    globalMinY = 38.7;
    globalMaxX = -9.4;
    globalMaxY = 38.8;
  }

  const shpTotalBytes = currentWordOffset * 2;
  const shp = new Uint8Array(shpTotalBytes);
  const shpView = new DataView(shp.buffer);
  shpView.setInt32(0, 9994, false); // ESRI File Code (Big Endian)
  shpView.setInt32(24, currentWordOffset, false); // File length in 16-bit words (Big Endian)
  shpView.setInt32(28, 1000, true); // Version 1000 (Little Endian)
  shpView.setInt32(32, 5, true); // Shape Type 5 = Polygon
  shpView.setFloat64(36, globalMinX, true);
  shpView.setFloat64(44, globalMinY, true);
  shpView.setFloat64(52, globalMaxX, true);
  shpView.setFloat64(60, globalMaxY, true);

  let writePos = 100;
  for (const rb of recordBuffers) {
    shp.set(rb, writePos);
    writePos += rb.byteLength;
  }

  const shxTotalWords = 50 + shxEntries.length * 4;
  const shx = new Uint8Array(shxTotalWords * 2);
  shx.set(shp.subarray(0, 100), 0);
  const shxView = new DataView(shx.buffer);
  shxView.setInt32(24, shxTotalWords, false);
  let shxPos = 100;
  for (const entry of shxEntries) {
    shxView.setInt32(shxPos, entry.offsetWords, false);
    shxView.setInt32(shxPos + 4, entry.contentLengthWords, false);
    shxPos += 8;
  }

  const dbf = buildDbfBinary(feats);
  const prjWkt =
    'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

  const baseName = `faixasegura_${parcel.bupiRggId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  return zipSync({
    [`${baseName}.shp`]: shp,
    [`${baseName}.shx`]: shx,
    [`${baseName}.dbf`]: dbf,
    [`${baseName}.prj`]: strToU8(prjWkt),
  });
}
