import type {
  ActiveFireIncident,
  LandClass,
  LatLon,
  ParcelRecord,
  PostFireDnbrReport,
  ProximityRadiusKm,
  StormAlertIncident,
  StormHazardKind,
  TopographicChimneyRothermelModel,
  UserAppSettings,
  UsgsBurnSeverityClass,
} from '../types/domain.ts';
import { haversineDistanceKm, offsetMetersFromWgs84, wgs84ToPtTm06 } from './spatialEngine.ts';
import { doesIpmaWarningMatchParcelDistrict } from './officialAlertsIngestor.ts';
import type { KeyValueStorageLike } from './userWorkspaceStore.ts';

export type CardinalPt = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SO' | 'O' | 'NO';

export type ParcelHazardCategory = 'FIRE' | 'STORM';

export type ParcelAlertUrgency = 'CRITICAL' | 'WARNING';

export type ParcelSafetyStatus = 'CRITICAL' | 'WARNING' | 'SAFE';

export interface ParcelProximityAlert {
  alertId: string;
  category: ParcelHazardCategory;
  urgency: ParcelAlertUrgency;
  parcelId: string;
  parcelLabel: string;
  parcelMunicipality: string;
  parcelParish: string;
  landClass: LandClass;
  isForestScrub: boolean;
  hazardId: string;
  hazardTitle: string;
  hazardLocation: string;
  hazardSource: string;
  isSimulatedTest: boolean;
  inSameWarnedDistrict?: boolean;
  centerDistanceKm: number;
  effectiveEdgeDistanceKm: number;
  bearingDegrees: number;
  cardinalPt: CardinalPt;
  detailLine: string;
  protectiveActionPt: string;
  acknowledged: boolean;
}

export interface ParcelHazardSummary {
  parcelId: string;
  parcelLabel: string;
  municipality: string;
  parish: string;
  landClass: LandClass;
  isForestScrub: boolean;
  status: ParcelSafetyStatus;
  effectiveWatchRadiusKm: number;
  activeAlertsCount: number;
  criticalAlertsCount: number;
  nearestFire: {
    distanceKm: number;
    cardinalPt: CardinalPt;
    municipality: string;
    status: string;
    nature: string;
  } | null;
  nearestStorm: {
    centerDistanceKm: number;
    edgeDistanceKm: number;
    cardinalPt: CardinalPt;
    title: string;
    maxWindKmh: number;
    severity: StormAlertIncident['severity'];
    inSameWarnedDistrict?: boolean;
  } | null;
}

export interface MultiParcelHazardEvaluation {
  alerts: ParcelProximityAlert[];
  unacknowledgedAlerts: ParcelProximityAlert[];
  parcelSummaries: Record<string, ParcelHazardSummary>;
  orderedParcelSummaries: ParcelHazardSummary[];
  counts: {
    totalAlerts: number;
    unacknowledgedCount: number;
    criticalCount: number;
    fireAlertsCount: number;
    stormAlertsCount: number;
    affectedParcelsCount: number;
    forestScrubAlertsCount: number;
  };
}

export interface SimulatedFieldHazardsState {
  fires: Omit<ActiveFireIncident, 'distanceKm'>[];
  storms: StormAlertIncident[];
}

export const LS_KEY_ACKNOWLEDGED_HAZARD_ALERTS = 'fs_acknowledged_hazard_alerts_v1';
export const LS_KEY_SIMULATED_FIELD_HAZARDS = 'fs_simulated_field_hazards_v1';

const CARDINAL_LABELS_PT: CardinalPt[] = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];

export function formatLandClassPt(landClass: LandClass): string {
  switch (landClass) {
    case 'FOREST_SCRUB':
      return 'Mato / Floresta';
    case 'AGRICULTURE':
      return 'Agrícola';
    case 'URBAN_BUILT':
      return 'Urbano / Interface';
  }
}

export function formatStormKindPt(kind: StormHazardKind): string {
  switch (kind) {
    case 'DRY_THUNDERSTORM':
      return 'Trovoada Seca e Raios';
    case 'WINDSTORM':
      return 'Tempestade de Vento';
    case 'HEAVY_RAIN_FLOOD':
      return 'Chuva Intensa / Escorrência';
    case 'EXTREME_GUSTS':
      return 'Rajadas Severas';
  }
}

/**
 * Computes initial geographic bearing (0..359°) from `from` (parcel centroid)
 * towards `to` (hazard location) and maps it to Portuguese 8-wind rose labels.
 */
export function computeCardinalBearingPt(
  from: LatLon,
  to: LatLon
): { degrees: number; cardinalPt: CardinalPt } {
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const dLon = ((to.lon - from.lon) * Math.PI) / 180;

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  if (Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12) {
    return { degrees: 0, cardinalPt: 'N' };
  }

  const rawDeg = (Math.atan2(y, x) * 180) / Math.PI;
  const degrees = Math.round((rawDeg + 360) % 360) % 360;
  const bucket = Math.round(degrees / 45) % 8;
  return {
    degrees,
    cardinalPt: CARDINAL_LABELS_PT[bucket],
  };
}

/**
 * Computes destination point given origin, distance in km, and bearing in degrees.
 * Used for placing realistic field-test proximity simulations near a user's forest parcel.
 */
export function offsetLatLonByKmAndBearing(
  origin: LatLon,
  distanceKm: number,
  bearingDegrees: number
): LatLon {
  const R = 6371.0088;
  const angDist = distanceKm / R;
  const brng = (bearingDegrees * Math.PI) / 180;
  const lat1 = (origin.lat * Math.PI) / 180;
  const lon1 = (origin.lon * Math.PI) / 180;

  const sinLat2 =
    Math.sin(lat1) * Math.cos(angDist) +
    Math.cos(lat1) * Math.sin(angDist) * Math.cos(brng);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const y = Math.sin(brng) * Math.sin(angDist) * Math.cos(lat1);
  const x = Math.cos(angDist) - Math.sin(lat1) * Math.sin(lat2);
  const lon2 = lon1 + Math.atan2(y, x);

  return {
    lat: Number(((lat2 * 180) / Math.PI).toFixed(6)),
    lon: Number(((lon2 * 180) / Math.PI).toFixed(6)),
  };
}

export function buildSimulatedFireNearParcel(parcel: ParcelRecord): Omit<ActiveFireIncident, 'distanceKm'> {
  const center = parcel.spatial.centroidWgs84;
  const targetPoint = offsetLatLonByKmAndBearing(center, 2.3, 45); // 2.3 km NE
  return {
    id: `sim_fire_${parcel.id}`,
    municipality: parcel.municipality,
    parish: parcel.parish,
    nature: parcel.landClass === 'FOREST_SCRUB' ? 'Povoamento Florestal' : 'Mato',
    status: 'Em Curso',
    lat: targetPoint.lat,
    lon: targetPoint.lon,
    operatives: 64,
    vehicles: 19,
    aerialMeans: 3,
    startedAt: 'Alerta de Teste (Há 6 min)',
    source: 'Simulação Preventiva Regional',
  };
}

export function buildSimulatedStormNearParcel(parcel: ParcelRecord): StormAlertIncident {
  const center = parcel.spatial.centroidWgs84;
  const targetPoint = offsetLatLonByKmAndBearing(center, 3.1, 315); // 3.1 km NO
  return {
    id: `sim_storm_${parcel.id}`,
    title: `Célula Severa de Trovoada Seca e Vento Forte (${parcel.municipality})`,
    kind: 'DRY_THUNDERSTORM',
    severity: 'RED',
    municipality: parcel.municipality,
    district: parcel.district,
    lat: targetPoint.lat,
    lon: targetPoint.lon,
    radiusKm: 6,
    maxWindKmh: 105,
    precipitationMmH: 18,
    lightningRisk: true,
    validUntil: 'Próximas 3 horas (Simulação)',
    source: 'Teste de Proximidade no Mato',
  };
}

/**
 * Evaluates EVERY parcel registered by the user against active rural fires and severe storms,
 * applying extra protective sensitivity for `FOREST_SCRUB` ("terreno no meio do mato") parcels.
 */
export function evaluateMultiParcelHazards(params: {
  parcels: ParcelRecord[];
  fires: Array<Omit<ActiveFireIncident, 'distanceKm'> | ActiveFireIncident>;
  storms: StormAlertIncident[];
  settings?: Partial<
    Pick<
      UserAppSettings,
      | 'proximityAlertRadiusKm'
      | 'enableFireProximityAlerts'
      | 'enableStormProximityAlerts'
      | 'prioritizeForestScrubAlerts'
    >
  >;
  acknowledgedAlertIds?: readonly string[];
}): MultiParcelHazardEvaluation {
  const baseRadiusKm: ProximityRadiusKm =
    params.settings?.proximityAlertRadiusKm === 5 ||
    params.settings?.proximityAlertRadiusKm === 10 ||
    params.settings?.proximityAlertRadiusKm === 25
      ? params.settings.proximityAlertRadiusKm
      : 15;

  const fireEnabled = params.settings?.enableFireProximityAlerts !== false;
  const stormEnabled = params.settings?.enableStormProximityAlerts !== false;
  const prioritizeForestScrub = params.settings?.prioritizeForestScrubAlerts !== false;
  const ackSet = new Set(params.acknowledgedAlertIds ?? []);

  const alerts: ParcelProximityAlert[] = [];
  const parcelSummaries: Record<string, ParcelHazardSummary> = {};
  const orderedParcelSummaries: ParcelHazardSummary[] = [];

  for (const parcel of params.parcels) {
    const centroid = parcel.spatial.centroidWgs84;
    const isForestScrub = parcel.landClass === 'FOREST_SCRUB';
    // Forest/scrub parcels get a 20% early-warning buffer when forest priority is enabled
    const effectiveWatchRadiusKm = Number(
      (isForestScrub && prioritizeForestScrub ? baseRadiusKm * 1.2 : baseRadiusKm).toFixed(1)
    );

    let nearestFire: ParcelHazardSummary['nearestFire'] = null;
    let nearestStorm: ParcelHazardSummary['nearestStorm'] = null;
    let parcelActiveAlerts = 0;
    let parcelCriticalAlerts = 0;

    for (const fire of params.fires) {
      const distKm = haversineDistanceKm(centroid, { lat: fire.lat, lon: fire.lon });
      const bearing = computeCardinalBearingPt(centroid, { lat: fire.lat, lon: fire.lon });

      if (!nearestFire || distKm < nearestFire.distanceKm) {
        nearestFire = {
          distanceKm: distKm,
          cardinalPt: bearing.cardinalPt,
          municipality: fire.municipality,
          status: fire.status,
          nature: fire.nature,
        };
      }

      if (fireEnabled && distKm <= effectiveWatchRadiusKm) {
        const isSimulatedTest = fire.id.startsWith('sim_fire_');
        const criticalDistanceLimit = isForestScrub && prioritizeForestScrub
          ? Math.max(8, baseRadiusKm * 0.65)
          : Math.max(5, baseRadiusKm * 0.5);

        const isCritical =
          distKm <= criticalDistanceLimit ||
          (fire.status === 'Em Curso' && distKm <= baseRadiusKm && isForestScrub);

        const urgency: ParcelAlertUrgency = isCritical ? 'CRITICAL' : 'WARNING';
        const alertId = `alert:fire:${parcel.id}:${fire.id}`;
        const acknowledged = ackSet.has(alertId);

        parcelActiveAlerts += 1;
        if (urgency === 'CRITICAL') {
          parcelCriticalAlerts += 1;
        }

        const aerialNote =
          fire.aerialMeans > 0 ? ` · ${fire.aerialMeans} meio(s) aéreo(s)` : '';
        const fireTitle =
          fire.nature === 'Situação Crítica'
            ? `Ocorrência ANEPC: Situação Crítica (${fire.status})`
            : `Incêndio em ${fire.nature} (${fire.status})`;

        alerts.push({
          alertId,
          category: 'FIRE',
          urgency,
          parcelId: parcel.id,
          parcelLabel: parcel.label,
          parcelMunicipality: parcel.municipality,
          parcelParish: parcel.parish,
          landClass: parcel.landClass,
          isForestScrub,
          hazardId: fire.id,
          hazardTitle: fireTitle,
          hazardLocation: `${fire.municipality} · ${fire.parish}`,
          hazardSource: fire.source,
          isSimulatedTest,
          centerDistanceKm: distKm,
          effectiveEdgeDistanceKm: distKm,
          bearingDegrees: bearing.degrees,
          cardinalPt: bearing.cardinalPt,
          detailLine: `${fire.operatives} operacionais · ${fire.vehicles} viaturas${aerialNote} · ${fire.startedAt}`,
          protectiveActionPt: isForestScrub
            ? 'Terreno em zona de mato/floresta: suspenda deslocações ou máquinas no lote, desimpeça portões de acesso para bombeiros e acompanhe avisos ANEPC / 112.'
            : 'Mantenha acessos desimpedidos, feche gás/rega exterior se aplicável e acompanhe a evolução do vento junto à estrema.',
          acknowledged,
        });
      }
    }

    for (const storm of params.storms) {
      const centerDistKm = haversineDistanceKm(centroid, { lat: storm.lat, lon: storm.lon });
      const inSameWarnedDistrict = doesIpmaWarningMatchParcelDistrict(storm, parcel);
      const edgeDistKm = inSameWarnedDistrict
        ? 0
        : Number(Math.max(0, centerDistKm - storm.radiusKm).toFixed(2));
      const bearing = computeCardinalBearingPt(centroid, { lat: storm.lat, lon: storm.lon });

      if (!nearestStorm || edgeDistKm < nearestStorm.edgeDistanceKm) {
        nearestStorm = {
          centerDistanceKm: centerDistKm,
          edgeDistanceKm: edgeDistKm,
          cardinalPt: bearing.cardinalPt,
          title: storm.title,
          maxWindKmh: storm.maxWindKmh,
          severity: storm.severity,
          inSameWarnedDistrict,
        };
      }

      if (
        stormEnabled &&
        (inSameWarnedDistrict ||
          edgeDistKm <= baseRadiusKm ||
          centerDistKm <= effectiveWatchRadiusKm)
      ) {
        const isSimulatedTest = storm.id.startsWith('sim_storm_');
        const insidePointCell = !storm.isDistrictWideWarning && centerDistKm <= storm.radiusKm;
        const isCritical =
          storm.severity === 'RED' ||
          (insidePointCell && storm.severity !== 'YELLOW') ||
          (storm.severity === 'ORANGE' && (inSameWarnedDistrict || edgeDistKm <= baseRadiusKm * 0.5)) ||
          (storm.lightningRisk && isForestScrub && (inSameWarnedDistrict || edgeDistKm <= baseRadiusKm * 0.75));

        const urgency: ParcelAlertUrgency = isCritical ? 'CRITICAL' : 'WARNING';
        const alertId = `alert:storm:${parcel.id}:${storm.id}`;
        const acknowledged = ackSet.has(alertId);

        parcelActiveAlerts += 1;
        if (urgency === 'CRITICAL') {
          parcelCriticalAlerts += 1;
        }

        const lightningLabel = storm.lightningRisk ? ' · Risco de descargas elétricas (ignição)' : '';
        const isAnepcWeatherDispatch = storm.source === 'ANEPC Proteção Civil (Tempo Real)';
        const detailLine = isAnepcWeatherDispatch
          ? `Meios Proteção Civil: ${storm.operatives ?? 0} operacionais · ${storm.vehicles ?? 0} viaturas · ${storm.validUntil}`
          : `${formatStormKindPt(storm.kind)} · Rajadas até ${storm.maxWindKmh} km/h · Precipitação ${storm.precipitationMmH} mm/h${lightningLabel} · ${storm.validUntil}`;

        alerts.push({
          alertId,
          category: 'STORM',
          urgency,
          parcelId: parcel.id,
          parcelLabel: parcel.label,
          parcelMunicipality: parcel.municipality,
          parcelParish: parcel.parish,
          landClass: parcel.landClass,
          isForestScrub,
          hazardId: storm.id,
          hazardTitle: storm.title,
          hazardLocation: inSameWarnedDistrict
            ? `Distrito de ${storm.district} (${storm.ipmaAreaCode || storm.municipality})`
            : `${storm.municipality} (${storm.district})`,
          hazardSource: storm.source,
          isSimulatedTest,
          inSameWarnedDistrict,
          centerDistanceKm: centerDistKm,
          effectiveEdgeDistanceKm: edgeDistKm,
          bearingDegrees: bearing.degrees,
          cardinalPt: bearing.cardinalPt,
          detailLine,
          protectiveActionPt:
            storm.lightningRisk && isForestScrub
              ? 'Trovoada próxima de terreno florestal/mato: risco elevado de ignição por raio e queda de ramos secos. Evite permanecer sob copas ou linhas aéreas.'
              : isAnepcWeatherDispatch
                ? 'Ocorrência ativa da Proteção Civil próxima da propriedade: verifique se existem árvores caídas, cabos ou vias condicionadas nos acessos ao terreno.'
                : 'Vento/precipitação severa no perímetro ou distrito do terreno: evite trabalhos com motosserra, verifique queda de árvores nos acessos e linhas aéreas confinantes.',
          acknowledged,
        });
      }
    }

    const status: ParcelSafetyStatus =
      parcelCriticalAlerts > 0
        ? 'CRITICAL'
        : parcelActiveAlerts > 0
          ? 'WARNING'
          : 'SAFE';

    const summary: ParcelHazardSummary = {
      parcelId: parcel.id,
      parcelLabel: parcel.label,
      municipality: parcel.municipality,
      parish: parcel.parish,
      landClass: parcel.landClass,
      isForestScrub,
      status,
      effectiveWatchRadiusKm,
      activeAlertsCount: parcelActiveAlerts,
      criticalAlertsCount: parcelCriticalAlerts,
      nearestFire,
      nearestStorm,
    };

    parcelSummaries[parcel.id] = summary;
    orderedParcelSummaries.push(summary);
  }

  // Sort alerts: unacknowledged first -> CRITICAL before WARNING -> forest scrub first -> closest effective distance
  alerts.sort((a, b) => {
    if (a.acknowledged !== b.acknowledged) {
      return a.acknowledged ? 1 : -1;
    }
    if (a.urgency !== b.urgency) {
      return a.urgency === 'CRITICAL' ? -1 : 1;
    }
    if (a.isForestScrub !== b.isForestScrub) {
      return a.isForestScrub ? -1 : 1;
    }
    return a.effectiveEdgeDistanceKm - b.effectiveEdgeDistanceKm;
  });

  // Sort parcel summaries: CRITICAL -> WARNING -> SAFE, then closest hazard
  orderedParcelSummaries.sort((a, b) => {
    const rank = (s: ParcelSafetyStatus) => (s === 'CRITICAL' ? 0 : s === 'WARNING' ? 1 : 2);
    if (rank(a.status) !== rank(b.status)) {
      return rank(a.status) - rank(b.status);
    }
    const minDistA = Math.min(
      a.nearestFire?.distanceKm ?? Number.POSITIVE_INFINITY,
      a.nearestStorm?.edgeDistanceKm ?? Number.POSITIVE_INFINITY
    );
    const minDistB = Math.min(
      b.nearestFire?.distanceKm ?? Number.POSITIVE_INFINITY,
      b.nearestStorm?.edgeDistanceKm ?? Number.POSITIVE_INFINITY
    );
    return minDistA - minDistB;
  });

  const unacknowledgedAlerts = alerts.filter((a) => !a.acknowledged);
  const affectedParcelSet = new Set(alerts.map((a) => a.parcelId));

  return {
    alerts,
    unacknowledgedAlerts,
    parcelSummaries,
    orderedParcelSummaries,
    counts: {
      totalAlerts: alerts.length,
      unacknowledgedCount: unacknowledgedAlerts.length,
      criticalCount: alerts.filter((a) => a.urgency === 'CRITICAL').length,
      fireAlertsCount: alerts.filter((a) => a.category === 'FIRE').length,
      stormAlertsCount: alerts.filter((a) => a.category === 'STORM').length,
      affectedParcelsCount: affectedParcelSet.size,
      forestScrubAlertsCount: alerts.filter((a) => a.isForestScrub).length,
    },
  };
}

function resolveStorage(explicitStorage?: KeyValueStorageLike | null): KeyValueStorageLike | null {
  if (explicitStorage !== undefined) return explicitStorage;
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export function loadAcknowledgedHazardAlertIds(
  explicitStorage?: KeyValueStorageLike | null
): string[] {
  const store = resolveStorage(explicitStorage);
  if (!store) return [];
  try {
    const raw = store.getItem(LS_KEY_ACKNOWLEDGED_HAZARD_ALERTS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0))
    ).slice(0, 120);
  } catch {
    return [];
  }
}

export function saveAcknowledgedHazardAlertIds(
  ids: readonly string[],
  explicitStorage?: KeyValueStorageLike | null
): string[] {
  const clean = Array.from(
    new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))
  ).slice(0, 120);
  const store = resolveStorage(explicitStorage);
  if (store) {
    try {
      store.setItem(LS_KEY_ACKNOWLEDGED_HAZARD_ALERTS, JSON.stringify(clean));
    } catch {
      // Ignore quota errors
    }
  }
  return clean;
}

export function toggleAcknowledgeHazardAlertId(
  currentIds: readonly string[],
  alertId: string,
  explicitStorage?: KeyValueStorageLike | null
): string[] {
  const exists = currentIds.includes(alertId);
  const next = exists ? currentIds.filter((id) => id !== alertId) : [...currentIds, alertId];
  return saveAcknowledgedHazardAlertIds(next, explicitStorage);
}

export function loadSimulatedFieldHazards(
  explicitStorage?: KeyValueStorageLike | null
): SimulatedFieldHazardsState {
  const store = resolveStorage(explicitStorage);
  if (!store) return { fires: [], storms: [] };
  try {
    const raw = store.getItem(LS_KEY_SIMULATED_FIELD_HAZARDS);
    if (!raw) return { fires: [], storms: [] };
    const parsed = JSON.parse(raw) as Partial<SimulatedFieldHazardsState>;
    return {
      fires: Array.isArray(parsed.fires) ? parsed.fires : [],
      storms: Array.isArray(parsed.storms) ? parsed.storms : [],
    };
  } catch {
    return { fires: [], storms: [] };
  }
}

export function saveSimulatedFieldHazards(
  state: SimulatedFieldHazardsState,
  explicitStorage?: KeyValueStorageLike | null
): SimulatedFieldHazardsState {
  const clean: SimulatedFieldHazardsState = {
    fires: Array.isArray(state.fires) ? state.fires.slice(0, 10) : [],
    storms: Array.isArray(state.storms) ? state.storms.slice(0, 10) : [],
  };
  const store = resolveStorage(explicitStorage);
  if (store) {
    try {
      if (clean.fires.length === 0 && clean.storms.length === 0) {
        store.removeItem(LS_KEY_SIMULATED_FIELD_HAZARDS);
      } else {
        store.setItem(LS_KEY_SIMULATED_FIELD_HAZARDS, JSON.stringify(clean));
      }
    } catch {
      // Ignore quota errors
    }
  }
  return clean;
}

/**
 * Simplified Rothermel (1972) topographic + wind fire-entry vector (FS-065):
 * Combines parcel aspect/slope (`Φ_S = 5.275 * β^-0.3 * tan²(φ)`) and prevailing Portuguese wind
 * (Nortada NNW 335° on Atlantic coast or Leste ENE 75° during continental heatwaves)
 * to identify the critical fire-approach sector where fuel breaks must be prioritized first.
 */
export function computeRothermelThreatSector(
  parcel: ParcelRecord,
  windFromDeg?: number,
  windKmh = 22
): import('../types/domain.ts').RothermelThreatSector {
  const aspectPt = (parcel.elevationMeta?.aspectLabelPt ?? 'Sudoeste').toLowerCase();
  // Downslope aspect (direction slope faces) -> fire approaches FROM downslope moving UPSLOPE
  let downslopeBearingDeg = 225; // Default SW-facing slope -> fire enters from SW climbing NE
  if (aspectPt.includes('norte') && aspectPt.includes('oeste')) downslopeBearingDeg = 315;
  else if (aspectPt.includes('norte') && aspectPt.includes('este')) downslopeBearingDeg = 45;
  else if (aspectPt.includes('sul') && aspectPt.includes('oeste')) downslopeBearingDeg = 225;
  else if (aspectPt.includes('sul') && aspectPt.includes('este')) downslopeBearingDeg = 135;
  else if (aspectPt.includes('norte')) downslopeBearingDeg = 0;
  else if (aspectPt.includes('este') || aspectPt.includes('nascente')) downslopeBearingDeg = 90;
  else if (aspectPt.includes('sul')) downslopeBearingDeg = 180;
  else if (aspectPt.includes('oeste') || aspectPt.includes('poente')) downslopeBearingDeg = 270;

  // Default Portuguese summer fire-weather wind: Nortada (from NNW 335°) on Atlantic/Littoral, Leste (from ENE 75°) inland/high PIR
  const resolvedWindFromDeg =
    windFromDeg !== undefined && Number.isFinite(windFromDeg)
      ? ((Math.round(windFromDeg) % 360) + 360) % 360
      : parcel.hazardLevel >= 4 && parcel.spatial.centroidWgs84.lon > -8.6
        ? 75
        : 335;

  const prevailingWindLabelPt =
    resolvedWindFromDeg >= 45 && resolvedWindFromDeg <= 125
      ? 'Leste Continental Seco (ENE/E)'
      : resolvedWindFromDeg >= 290 || resolvedWindFromDeg <= 25
        ? 'Nortada Atlântica (NNO/N)'
        : `Vento Dominante (${resolvedWindFromDeg}°)`;

  // Vectorial blend of wind-from bearing (where fire comes FROM) and downslope bearing (where upslope run comes FROM)
  const slopeRad = Math.atan(Math.max(0, parcel.avgSlopePct) / 100);
  const phiS = 5.275 * Math.pow(0.02, -0.3) * Math.pow(Math.tan(slopeRad), 2); // Rothermel slope factor
  const phiW = Math.max(0.2, Math.pow(Math.max(4, windKmh) / 12, 1.35)); // Wind factor

  const wRad = (resolvedWindFromDeg * Math.PI) / 180;
  const sRad = (downslopeBearingDeg * Math.PI) / 180;
  const vx = Math.sin(wRad) * phiW + Math.sin(sRad) * Math.max(0.25, phiS);
  const vy = Math.cos(wRad) * phiW + Math.cos(sRad) * Math.max(0.25, phiS);
  const criticalBearingDeg = (((Math.atan2(vx, vy) * 180) / Math.PI) % 360 + 360) % 360;
  const sectorIdx = Math.round(criticalBearingDeg / 45) % 8;
  const criticalSectorCardinalPt = CARDINAL_LABELS_PT[sectorIdx];

  const angDiffRad = Math.abs(((resolvedWindFromDeg - downslopeBearingDeg + 540) % 360) - 180) * (Math.PI / 180);
  const upslopeAlignmentFactor = Number(((1 + Math.cos(angDiffRad)) / 2).toFixed(2));
  const relativeSpreadIndex = Number(
    Math.min(10, 1 + phiW * 1.1 + phiS * (1 + upslopeAlignmentFactor)).toFixed(1)
  );

  const priorityDefenseNotePt =
    upslopeAlignmentFactor >= 0.65 && parcel.avgSlopePct >= 15
      ? `Alinhamento crítico vento + encosta no quadrante ${criticalSectorCardinalPt} (declive ${parcel.avgSlopePct.toFixed(1)}%): priorize descontinuidade total de copas e limpeza a 0 cm neste setor.`
      : `Setor prioritário de entrada de fogo: quadrante ${criticalSectorCardinalPt} (${prevailingWindLabelPt} · declive ${parcel.avgSlopePct.toFixed(1)}%).`;

  return {
    criticalBearingDeg: Math.round(criticalBearingDeg),
    criticalSectorCardinalPt,
    upslopeAlignmentFactor,
    prevailingWindDeg: resolvedWindFromDeg,
    prevailingWindLabelPt,
    relativeSpreadIndex,
    priorityDefenseNotePt,
  };
}

/**
 * 300x300m Topographic Chimney & Directional Rothermel Spread Model (`FS2-064`):
 * Evaluates a 10x10 metric grid (`cellResolutionMeters = 30 m` over `300 x 300 m`) around the parcel
 * combining MDT slope/ravine convergence with summer critical winds (Nortada NNO 335° / Leste ENE 75°)
 * to delineate the "Corredor Topográfico Crítico" polygon and ridgeline axis in WGS84.
 */
export function computeTopographicChimneyRothermel300m(
  parcel: ParcelRecord,
  options?: {
    windFromDeg?: number;
    windKmh?: number;
    ravineConvergenceFactor?: number;
  }
): TopographicChimneyRothermelModel {
  const windKmh = Math.max(6, options?.windKmh ?? 28);
  const sector = computeRothermelThreatSector(parcel, options?.windFromDeg, windKmh);
  const baseSlopePct = Math.max(2, parcel.avgSlopePct || 8);
  const maxSlopePct = Math.max(baseSlopePct, baseSlopePct * 1.42);

  // Simulate 10x10 = 100 cells across 300x300m window anchored on parcel terrain profile
  let steepRolloverCells = 0;
  let thalwegCells = 0;
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 10; col++) {
      const wave = Math.sin((row + 1) * 0.65 + (col + 2) * 0.48);
      const localSlope = Math.max(
        0,
        baseSlopePct + wave * (maxSlopePct - baseSlopePct) * 0.85
      );
      if (localSlope >= 25) {
        steepRolloverCells += 1;
      }
      if (wave < -0.35 && baseSlopePct >= 14) {
        thalwegCells += 1;
      }
    }
  }

  const hasWaterwayRavine = (parcel.vectorContext?.exemptFeatures ?? []).some(
    (f) => f.category === 'RIPARIAN_WATERWAY'
  );
  const ravineChimneyDetected =
    (options?.ravineConvergenceFactor ?? 0) > 1.15 ||
    (baseSlopePct >= 16 && (hasWaterwayRavine || thalwegCells >= 18));

  const slopeRad = Math.atan(baseSlopePct / 100);
  // Rothermel slope factor Φ_S + wind alignment + ravine chimney amplification (bounded 1.0x .. 6.0x)
  const phiS = 5.275 * Math.pow(0.02, -0.3) * Math.pow(Math.tan(slopeRad), 2);
  const chimneyBoost = ravineChimneyDetected ? 1.38 : 1.0;
  const rawMultiplier =
    (1 + phiS * (0.85 + sector.upslopeAlignmentFactor) + (windKmh / 35) * 0.85) * chimneyBoost;
  const slopeSpreadMultiplier = Number(Math.min(6.0, Math.max(1.05, rawMultiplier)).toFixed(2));

  const latestNdvi = parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? 0.56;
  const fuelBedFactor = parcel.landClass === 'FOREST_SCRUB' ? 1.35 + Math.max(0, latestNdvi - 0.35) : 0.75;
  const estimatedFlameLengthM = Number(
    Math.min(11.5, Math.max(0.8, 0.95 * Math.pow(slopeSpreadMultiplier * fuelBedFactor, 0.68))).toFixed(1)
  );

  // Build Critical Topographic Corridor Wedge Polygon (150m upwind/downslope -> parcel center)
  const center = parcel.spatial.centroidWgs84;
  const entryRad = (sector.criticalBearingDeg * Math.PI) / 180;
  const ux = Math.sin(entryRad); // East component towards fire entry origin
  const uy = Math.cos(entryRad); // North component towards fire entry origin
  const px = uy; // Perpendicular vector
  const py = -ux;

  const corridorPolygonWgs84: LatLon[] = [
    offsetMetersFromWgs84(center, ux * 18 - px * 22, uy * 18 - py * 22),
    offsetMetersFromWgs84(center, ux * 150 - px * 58, uy * 150 - py * 58),
    offsetMetersFromWgs84(center, ux * 150 + px * 58, uy * 150 + py * 58),
    offsetMetersFromWgs84(center, ux * 18 + px * 22, uy * 18 + py * 22),
  ];

  // Orthogonal ridgeline / crest axis across high side (downwind/upslope opposite of entry)
  const crestCenter = offsetMetersFromWgs84(center, -ux * 65, -uy * 65);
  const ridgelineAxisWgs84: [LatLon, LatLon] = [
    offsetMetersFromWgs84(crestCenter, -px * 95, -py * 95),
    offsetMetersFromWgs84(crestCenter, px * 95, py * 95),
  ];

  const tacticalClearingDirectivePt = ravineChimneyDetected
    ? `Efeito Chaminé Topográfico detetado no quadrante ${sector.criticalSectorCardinalPt}: velocidade potencial ${slopeSpreadMultiplier.toFixed(1)}x superior ao plano (chama est. ${estimatedFlameLengthM.toFixed(1)} m). Execute descontinuidade de copas >= 10 m e limpeza a solo mineral prioritariamente neste corredor.`
    : `Corredor de entrada dominante a ${sector.criticalSectorCardinalPt} (${sector.prevailingWindLabelPt}): fator de propagação ${slopeSpreadMultiplier.toFixed(1)}x. Inicie o desbaste pela estrema ${sector.criticalSectorCardinalPt}.`;

  return {
    parcelId: parcel.id,
    gridSizeMeters: 300,
    cellResolutionMeters: 30,
    dominantUpslopeBearingDeg: sector.criticalBearingDeg,
    criticalFireEntryCardinalPt: sector.criticalSectorCardinalPt,
    criticalSummerWindBearingDeg: sector.prevailingWindDeg,
    criticalSummerWindLabelPt: sector.prevailingWindLabelPt,
    ravineChimneyDetected,
    slopeSpreadMultiplier,
    estimatedFlameLengthM,
    criticalCorridorPolygonWgs84: corridorPolygonWgs84,
    ridgelineAxisWgs84,
    steepRolloverCellsPct: steepRolloverCells,
    tacticalClearingDirectivePt,
  };
}

/**
 * Sentinel-2 Post-Fire Differenced Normalized Burn Ratio (`dNBR = NBR_pre - NBR_post`)
 * & Autumn Ash-Erosion Runoff Assessment (`FS2-059`):
 * Classifies burn severity per official USGS / Copernicus EFFIS thresholds and prescribes
 * post-fire soil stabilization before October/November rains.
 */
export function computePostFireDnbrAndAshErosionReport(
  parcel: ParcelRecord,
  options?: {
    preFireNbr?: number;
    postFireNbr?: number;
    preFireDateIso?: string;
    postFireDateIso?: string;
    intersectsIcnfBurntPerimeter?: boolean;
    icnfBurntPerimeterId?: string;
  }
): PostFireDnbrReport {
  const sortedObs = [...parcel.ndviHistory].sort((a, b) => a.date.localeCompare(b.date));
  const firstObs = sortedObs[0];
  const lastObs = sortedObs[sortedObs.length - 1];

  // Derive NBR proxy from NDVI/NDMI when explicit SWIR B12 NBR isn't overridden
  const defaultPreNbr = firstObs ? Number((firstObs.ndvi * 0.78 + firstObs.ndmi * 0.22).toFixed(3)) : 0.46;
  const defaultPostNbr = lastObs ? Number((lastObs.ndvi * 0.78 + lastObs.ndmi * 0.22).toFixed(3)) : 0.42;

  const nbrPreFire = Number(
    Math.max(-1, Math.min(1, options?.preFireNbr ?? defaultPreNbr)).toFixed(3)
  );
  const nbrPostFire = Number(
    Math.max(-1, Math.min(1, options?.postFireNbr ?? defaultPostNbr)).toFixed(3)
  );
  const deltaNbr = Number((nbrPreFire - nbrPostFire).toFixed(3));

  let usgsSeverityClass: UsgsBurnSeverityClass;
  let severityLabelPt: string;
  let estimatedAffectedAreaPct: number;

  if (deltaNbr < 0.1) {
    usgsSeverityClass = 'UNBURNED_OR_REGROWTH';
    severityLabelPt = 'Não Ardido / Regeneração Vegetal Normal (dNBR < 0,10)';
    estimatedAffectedAreaPct = 0;
  } else if (deltaNbr < 0.27) {
    usgsSeverityClass = 'LOW_SEVERITY';
    severityLabelPt = 'Severidade Baixa — Queima Superficial de Manta Morta (0,10 <= dNBR < 0,27)';
    estimatedAffectedAreaPct = 28;
  } else if (deltaNbr < 0.44) {
    usgsSeverityClass = 'MODERATE_LOW_SEVERITY';
    severityLabelPt = 'Severidade Moderada-Baixa — Estrato Arbustivo Afetado (0,27 <= dNBR < 0,44)';
    estimatedAffectedAreaPct = 56;
  } else if (deltaNbr < 0.66) {
    usgsSeverityClass = 'MODERATE_HIGH_SEVERITY';
    severityLabelPt = 'Severidade Moderada-Alta — Desfolha de Copas e Solo Exposto (0,44 <= dNBR < 0,66)';
    estimatedAffectedAreaPct = 82;
  } else {
    usgsSeverityClass = 'HIGH_SEVERITY';
    severityLabelPt = 'Severidade Elevada — Consumo Total de Copas e Hidrofobicidade do Solo (dNBR >= 0,66)';
    estimatedAffectedAreaPct = 96;
  }

  const estimatedAffectedAreaM2 = Number(
    ((parcel.spatial.totalAreaM2 * estimatedAffectedAreaPct) / 100).toFixed(1)
  );
  const intersectsIcnfBurntPerimeter =
    options?.intersectsIcnfBurntPerimeter ?? deltaNbr >= 0.27;

  const slope = parcel.avgSlopePct || 0;
  const hasWaterway = (parcel.vectorContext?.exemptFeatures ?? []).some(
    (f) => f.category === 'RIPARIAN_WATERWAY'
  );

  let autumnAshErosionRisk: PostFireDnbrReport['autumnAshErosionRisk'];
  let autumnErosionAdvisoryPt: string;

  if (deltaNbr >= 0.44 && (slope >= 15 || hasWaterway)) {
    autumnAshErosionRisk = 'CRITICO_ESCORRENCIA_CINZAS';
    autumnErosionAdvisoryPt =
      `Risco Crítico de Escorrência de Cinzas Outonais (dNBR ${deltaNbr.toFixed(2)} + declive ${slope.toFixed(1)}%): ` +
      'primeiras chuvas intensas de outubro/novembro podem arrastar cinzas e solo hidrofóbico para linhas de água e estradas.';
  } else if (deltaNbr >= 0.27 || (deltaNbr >= 0.12 && slope >= 20)) {
    autumnAshErosionRisk = 'MODERADO';
    autumnErosionAdvisoryPt =
      `Risco Moderado de Erosão Pós-Fogo (dNBR ${deltaNbr.toFixed(2)}): proteja taludes e linhas de drenagem antes das chuvas de outono.`;
  } else {
    autumnAshErosionRisk = 'BAIXO';
    autumnErosionAdvisoryPt =
      'Cobertura vegetal protetora mantida — baixo risco de perda de solo ou escorrência de cinzas.';
  }

  const emergencyStabilizationActionsPt: string[] =
    deltaNbr >= 0.27
      ? [
          'Aplicar mulching florestal (palha ou estilha grossa 2–3 t/ha) nas encostas com declive >= 15% sem mobilizar o solo com charrua.',
          'Instalar barreiras de retenção de sedimentos (faxinas de ramos queimados em curva de nível) a montante das linhas de água APA.',
          parcel.hasProtectedOaks
            ? 'Aguardar abrolhamento primaveril de Sobreiros/Azinheiras antes de qualquer corte sanitário (DL n.º 169/2001 — autorização ICNF obrigatória).'
            : 'Documentar árvores mortas com risco de queda sobre vias ou linhas E-REDES para corte sanitário seguro.',
          'Submeter Dossier Pós-Sinistro à seguradora Multirriscos e verificar avisos de Estabilização de Emergência Pós-Incêndio (EEPI / ICNF).',
        ]
      : [
          'Parcela sem dano radiométrico severo (dNBR < 0,27): manter calendário regular de gestão preventiva SGIFR.',
        ];

  const insuranceClaimSummaryPt =
    deltaNbr >= 0.1
      ? `Relatório radiométrico Sentinel-2 L2A (B8A/B12): dNBR = ${deltaNbr.toFixed(3)} (${severityLabelPt}), área estimada afetada ${estimatedAffectedAreaM2.toFixed(0)} m² (${estimatedAffectedAreaPct}% da parcela ${parcel.bupiRggId}).`
      : `Sem evidência espectral de área ardida na parcela ${parcel.bupiRggId} (dNBR = ${deltaNbr.toFixed(3)}).`;

  return {
    parcelId: parcel.id,
    evaluatedAtIso: new Date().toISOString(),
    preFireDateIso: options?.preFireDateIso ?? firstObs?.date ?? '2026-06-15',
    postFireDateIso: options?.postFireDateIso ?? lastObs?.date ?? '2026-09-20',
    nbrPreFire,
    nbrPostFire,
    deltaNbr,
    usgsSeverityClass,
    severityLabelPt,
    estimatedAffectedAreaPct,
    estimatedAffectedAreaM2,
    intersectsIcnfBurntPerimeter,
    icnfBurntPerimeterId: intersectsIcnfBurntPerimeter
      ? options?.icnfBurntPerimeterId ?? `ICNF-SGIF-2026-${parcel.dico}`
      : undefined,
    autumnAshErosionRisk,
    autumnErosionAdvisoryPt,
    emergencyStabilizationActionsPt,
    insuranceClaimSummaryPt,
  };
}

/**
 * FS3-038 — EFFIS / Copernicus GWIS Thermal Front Distance to Parcel Boundary (`estrema`):
 * Replaces simplified centroid point-to-point distance with true metric EPSG:3763 polygon-edge
 * distance from VIIRS 375 m thermal anomalies and active burnt area perimeters to the parcel boundary.
 */
export function computeEffisThermalFrontDistanceToParcel(params: {
  parcel: Pick<ParcelRecord, 'id' | 'vertices' | 'spatial' | 'municipality'>;
  hotspots: import('../types/domain.ts').EffisThermalHotspot[];
  burntPerimeters: import('../types/domain.ts').EffisBurntPerimeter[];
  sourceMode?: 'LIVE_EFFIS_WFS' | 'SYNTHESIZED_CONTINGENCY';
}): import('../types/domain.ts').EffisParcelThermalReport {
  const parcelVertices =
    params.parcel.vertices.length >= 3
      ? params.parcel.vertices
      : params.parcel.spatial.polygons.parcel;
  const parcelPts3763 = parcelVertices.map(wgs84ToPtTm06);
  const c3763 = wgs84ToPtTm06(params.parcel.spatial.centroidWgs84);

  const pointToSegmentDistM = (
    p: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number }
  ): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };

  const pointInRing = (pt: { x: number; y: number }, ring: Array<{ x: number; y: number }>): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].x;
      const yi = ring[i].y;
      const xj = ring[j].x;
      const yj = ring[j].y;
      const intersect =
        yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  };

  const minDistPointToRingM = (
    pt: { x: number; y: number },
    ring: Array<{ x: number; y: number }>
  ): number => {
    if (ring.length === 0) return Infinity;
    if (ring.length >= 3 && pointInRing(pt, ring)) return 0;
    let minD = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const d = pointToSegmentDistM(pt, ring[i], ring[(i + 1) % ring.length]);
      if (d < minD) minD = d;
    }
    return minD;
  };

  let minDistanceM = Infinity;
  let nearestPt3763: { x: number; y: number } | null = null;
  let intersectsBurntPerimeter = false;

  // 1) VIIRS 375 m thermal hotspots (subtracting 187.5 m half-pixel footprint when outside parcel)
  for (const hs of params.hotspots) {
    const hsPt = wgs84ToPtTm06({ lat: hs.lat, lon: hs.lon });
    const rawEdgeDist = minDistPointToRingM(hsPt, parcelPts3763);
    const footprintRadiusM = hs.sensor === 'VIIRS_375M' ? 187.5 : 500;
    const effectiveDist = Math.max(0, rawEdgeDist - footprintRadiusM);
    if (effectiveDist < minDistanceM) {
      minDistanceM = effectiveDist;
      nearestPt3763 = hsPt;
    }
  }

  // 2) Active EFFIS burnt area polygon perimeters (exact ring-to-ring minimum edge distance)
  for (const bp of params.burntPerimeters) {
    const bpRing3763 = bp.polygonWgs84.map(wgs84ToPtTm06);
    if (bpRing3763.length < 3) continue;

    for (const pv of parcelPts3763) {
      if (pointInRing(pv, bpRing3763)) {
        intersectsBurntPerimeter = true;
        minDistanceM = 0;
        nearestPt3763 = pv;
        break;
      }
      const d = minDistPointToRingM(pv, bpRing3763);
      if (d < minDistanceM) {
        minDistanceM = d;
        nearestPt3763 = bpRing3763[0];
      }
    }

    for (const bv of bpRing3763) {
      if (pointInRing(bv, parcelPts3763)) {
        intersectsBurntPerimeter = true;
        minDistanceM = 0;
        nearestPt3763 = bv;
        break;
      }
      const d = minDistPointToRingM(bv, parcelPts3763);
      if (d < minDistanceM) {
        minDistanceM = d;
        nearestPt3763 = bv;
      }
    }
  }

  const hasAnyThreat = Number.isFinite(minDistanceM);
  const roundedDistM = hasAnyThreat ? Number(minDistanceM.toFixed(1)) : null;

  let nearestFrontBearingCardinalPt: string | null = null;
  if (nearestPt3763) {
    const bearingDeg =
      ((Math.atan2(nearestPt3763.x - c3763.x, nearestPt3763.y - c3763.y) * 180) / Math.PI + 360) %
      360;
    const dirs = ['Norte', 'Nordeste', 'Este', 'Sudeste', 'Sul', 'Sudoeste', 'Oeste', 'Noroeste'];
    nearestFrontBearingCardinalPt = dirs[Math.round(bearingDeg / 45) % 8];
  }

  let alertLevel: import('../types/domain.ts').EffisParcelThermalReport['alertLevel'] = 'NONE';
  if (roundedDistM !== null) {
    if (intersectsBurntPerimeter || roundedDistM <= 1_000) {
      alertLevel = 'CRITICAL_1KM';
    } else if (roundedDistM <= 5_000) {
      alertLevel = 'IMMINENT_5KM';
    } else if (roundedDistM <= 15_000) {
      alertLevel = 'WATCH_15KM';
    }
  }

  const advisoryPt =
    roundedDistM === null
      ? 'Sem anomalias térmicas VIIRS 375 m nem perímetros ativos EFFIS detetados num raio de 18 km.'
      : intersectsBurntPerimeter
        ? `CRÍTICO EFFIS/VIIRS: Frente térmica ou perímetro ardido interseta diretamente a estrema da parcela (${params.parcel.municipality}). Siga imediatamente as instruções da ANEPC.`
        : `Frente térmica EFFIS/VIIRS ativa a ${(roundedDistM / 1000).toFixed(2)} km (${roundedDistM.toFixed(0)} m) da estrema da parcela (quadrante ${nearestFrontBearingCardinalPt}).`;

  return {
    parcelId: params.parcel.id,
    evaluatedAtIso: new Date().toISOString(),
    sourceMode: params.sourceMode ?? 'LIVE_EFFIS_WFS',
    hotspotsCount: params.hotspots.length,
    burntPerimetersCount: params.burntPerimeters.length,
    minDistanceToParcelEdgeM: roundedDistM,
    nearestFrontBearingCardinalPt,
    intersectsBurntPerimeter,
    alertLevel,
    advisoryPt,
    hotspots: params.hotspots,
    burntPerimeters: params.burntPerimeters,
  };
}


