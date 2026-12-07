import type {
  ActiveFireIncident,
  AnepcNationalSummary,
  ParcelRecord,
  StormAlertIncident,
  StormHazardKind,
  StormSeverityLevel,
} from '../types/domain.ts';
import { haversineDistanceKm } from './spatialEngine.ts';

export interface IpmaAreaLocation {
  idAreaAviso: string;
  district: string;
  municipality: string;
  lat: number;
  lon: number;
}

/**
 * Complete official IPMA `idAreaAviso` catalog for Mainland Portugal + Autonomous Regions.
 * Note: IPMA uses `PTO` for Porto and `STB` for Setúbal in `warnings_www.json` & `distrits-islands.json`.
 */
export const DEFAULT_IPMA_AREA_LOCATIONS: Record<string, IpmaAreaLocation> = {
  AVR: { idAreaAviso: 'AVR', district: 'Aveiro', municipality: 'Aveiro', lat: 40.6413, lon: -8.6535 },
  BJA: { idAreaAviso: 'BJA', district: 'Beja', municipality: 'Beja', lat: 38.0151, lon: -7.8632 },
  BRG: { idAreaAviso: 'BRG', district: 'Braga', municipality: 'Braga', lat: 41.5454, lon: -8.4265 },
  BGC: { idAreaAviso: 'BGC', district: 'Bragança', municipality: 'Bragança', lat: 41.8061, lon: -6.7567 },
  CBR: { idAreaAviso: 'CBR', district: 'Castelo Branco', municipality: 'Castelo Branco', lat: 39.8222, lon: -7.4909 },
  COI: { idAreaAviso: 'COI', district: 'Coimbra', municipality: 'Coimbra', lat: 40.2033, lon: -8.4103 },
  EVO: { idAreaAviso: 'EVO', district: 'Évora', municipality: 'Évora', lat: 38.5714, lon: -7.9135 },
  FAR: { idAreaAviso: 'FAR', district: 'Faro', municipality: 'Faro', lat: 37.0194, lon: -7.9304 },
  GUA: { idAreaAviso: 'GUA', district: 'Guarda', municipality: 'Guarda', lat: 40.5373, lon: -7.2658 },
  LRA: { idAreaAviso: 'LRA', district: 'Leiria', municipality: 'Leiria', lat: 39.7436, lon: -8.8071 },
  LSB: { idAreaAviso: 'LSB', district: 'Lisboa', municipality: 'Lisboa', lat: 38.7223, lon: -9.1393 },
  PTG: { idAreaAviso: 'PTG', district: 'Portalegre', municipality: 'Portalegre', lat: 39.2967, lon: -7.4285 },
  PTO: { idAreaAviso: 'PTO', district: 'Porto', municipality: 'Porto', lat: 41.1579, lon: -8.6291 },
  SAN: { idAreaAviso: 'SAN', district: 'Santarém', municipality: 'Santarém', lat: 39.2362, lon: -8.6871 },
  STB: { idAreaAviso: 'STB', district: 'Setúbal', municipality: 'Setúbal', lat: 38.5244, lon: -8.8882 },
  VCT: { idAreaAviso: 'VCT', district: 'Viana do Castelo', municipality: 'Viana do Castelo', lat: 41.6918, lon: -8.8344 },
  VRL: { idAreaAviso: 'VRL', district: 'Vila Real', municipality: 'Vila Real', lat: 41.3006, lon: -7.7441 },
  VIS: { idAreaAviso: 'VIS', district: 'Viseu', municipality: 'Viseu', lat: 40.6566, lon: -7.9125 },
  MCN: { idAreaAviso: 'MCN', district: 'Ilha da Madeira', municipality: 'Costa Norte (Madeira)', lat: 32.815, lon: -17.046 },
  MCS: { idAreaAviso: 'MCS', district: 'Ilha da Madeira', municipality: 'Costa Sul / Funchal', lat: 32.65, lon: -16.908 },
  MRM: { idAreaAviso: 'MRM', district: 'Ilha da Madeira', municipality: 'Regiões Montanhosas (Madeira)', lat: 32.735, lon: -16.948 },
  MPS: { idAreaAviso: 'MPS', district: 'Ilha de Porto Santo', municipality: 'Porto Santo', lat: 33.06, lon: -16.34 },
  AOR: { idAreaAviso: 'AOR', district: 'Açores (Grupo Oriental)', municipality: 'Ponta Delgada', lat: 37.7412, lon: -25.6756 },
  ACE: { idAreaAviso: 'ACE', district: 'Açores (Grupo Central)', municipality: 'Angra do Heroísmo', lat: 38.655, lon: -27.218 },
  AOC: { idAreaAviso: 'AOC', district: 'Açores (Grupo Ocidental)', municipality: 'Santa Cruz das Flores', lat: 39.456, lon: -31.127 },
};

const DISTRICT_NORMALIZED_TO_IPMA_CODE: Record<string, string> = {};
for (const area of Object.values(DEFAULT_IPMA_AREA_LOCATIONS)) {
  DISTRICT_NORMALIZED_TO_IPMA_CODE[normalizePortugueseLookupKey(area.district)] = area.idAreaAviso;
}

export function normalizePortugueseLookupKey(value: string | undefined | null): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function resolveIpmaAreaCodeForDistrict(district: string | undefined | null): string | null {
  const key = normalizePortugueseLookupKey(district);
  return DISTRICT_NORMALIZED_TO_IPMA_CODE[key] ?? null;
}

/**
 * Checks if an official IPMA district-wide meteorological warning applies directly
 * to the administrative district where the user's parcel is located.
 */
export function doesIpmaWarningMatchParcelDistrict(
  storm: Pick<StormAlertIncident, 'district' | 'ipmaAreaCode' | 'isDistrictWideWarning'>,
  parcel: Pick<ParcelRecord, 'district'>
): boolean {
  if (!storm.isDistrictWideWarning) return false;
  const parcelCode = resolveIpmaAreaCodeForDistrict(parcel.district);
  if (parcelCode && storm.ipmaAreaCode && parcelCode === storm.ipmaAreaCode.toUpperCase()) {
    return true;
  }
  const stormDistrictNorm = normalizePortugueseLookupKey(storm.district);
  const parcelDistrictNorm = normalizePortugueseLookupKey(parcel.district);
  return Boolean(stormDistrictNorm && parcelDistrictNorm && stormDistrictNorm === parcelDistrictNorm);
}

/**
 * Enriches the static IPMA area map with live coordinates from
 * `https://api.ipma.pt/open-data/distrits-islands.json`.
 */
export function hydrateIpmaAreaLocations(
  rawDistritsIslandsPayload: unknown
): Record<string, IpmaAreaLocation> {
  const merged: Record<string, IpmaAreaLocation> = { ...DEFAULT_IPMA_AREA_LOCATIONS };
  if (!rawDistritsIslandsPayload || typeof rawDistritsIslandsPayload !== 'object') {
    return merged;
  }
  const data = (rawDistritsIslandsPayload as { data?: unknown }).data;
  if (!Array.isArray(data)) return merged;

  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as {
      idAreaAviso?: string;
      local?: string;
      latitude?: string | number;
      longitude?: string | number;
    };
    const code = String(rec.idAreaAviso || '').trim().toUpperCase();
    const lat = Number(rec.latitude);
    const lon = Number(rec.longitude);
    if (!code || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const existing = merged[code];
    if (existing) {
      merged[code] = {
        ...existing,
        municipality: rec.local?.trim() || existing.municipality,
        lat,
        lon,
      };
    } else {
      const localName = rec.local?.trim() || code;
      merged[code] = {
        idAreaAviso: code,
        district: localName,
        municipality: localName,
        lat,
        lon,
      };
    }
  }

  return merged;
}

export interface RawIpmaWarningItem {
  idAreaAviso?: string;
  awarenessTypeName?: string;
  awarenessLevelID?: string;
  startTime?: string;
  endTime?: string;
  text?: string;
}

function severityRank(level: StormSeverityLevel): number {
  if (level === 'RED') return 3;
  if (level === 'ORANGE') return 2;
  return 1;
}

function formatIpmaValidityWindowPt(startTime?: string, endTime?: string): string {
  const startHm = typeof startTime === 'string' && startTime.length >= 16 ? startTime.slice(11, 16) : '';
  const endHm = typeof endTime === 'string' && endTime.length >= 16 ? endTime.slice(11, 16) : '';
  const endDay = typeof endTime === 'string' && endTime.length >= 10 ? endTime.slice(8, 10) + '/' + endTime.slice(5, 7) : '';
  if (startHm && endHm && endDay) {
    return `${startHm}–${endHm} (${endDay})`;
  }
  if (endHm) {
    return `Até às ${endHm}`;
  }
  return 'Aviso oficial em vigor';
}

/**
 * Parses official IPMA `warnings_www.json` entries into normalized `StormAlertIncident` items.
 * Deduplicates multiple forecast windows per `(idAreaAviso, awarenessTypeName)` keeping the highest severity.
 */
export function parseIpmaWarningsPayload(
  rawWarnings: unknown,
  areaLocations: Record<string, IpmaAreaLocation> = DEFAULT_IPMA_AREA_LOCATIONS,
  nowMs?: number
): StormAlertIncident[] {
  if (!Array.isArray(rawWarnings)) return [];

  const deduped = new Map<string, StormAlertIncident>();

  for (const raw of rawWarnings) {
    if (!raw || typeof raw !== 'object') continue;
    const w = raw as RawIpmaWarningItem;
    const levelRaw = String(w.awarenessLevelID || '').trim().toLowerCase();
    if (levelRaw !== 'yellow' && levelRaw !== 'orange' && levelRaw !== 'red') {
      continue;
    }

    if (typeof nowMs === 'number' && typeof w.endTime === 'string' && w.endTime.trim()) {
      const parsedEnd = Date.parse(w.endTime.endsWith('Z') ? w.endTime : `${w.endTime}Z`);
      if (Number.isFinite(parsedEnd) && parsedEnd < nowMs - 30 * 60_000) {
        continue;
      }
    }

    const code = String(w.idAreaAviso || '').trim().toUpperCase();
    // Normalize legacy aliases if ever encountered
    const normalizedCode = code === 'PRT' ? 'PTO' : code === 'SET' ? 'STB' : code;
    const area = areaLocations[normalizedCode];
    if (!area) continue;

    const rawTypeName = String(w.awarenessTypeName || 'Meteorologia Severa').trim();
    const typeKey = normalizePortugueseLookupKey(rawTypeName);

    // Exclude marine-only surf warnings (Agitação Marítima), which IPMA pins to inland district capitals
    if (typeKey.includes('agitacao maritima') || typeKey.includes('maritima')) {
      continue;
    }

    const isThunder = typeKey.includes('trovoada');
    const isRainOrSnow =
      typeKey.includes('precipitacao') ||
      typeKey.includes('chuva') ||
      typeKey.includes('neve') ||
      typeKey.includes('nevoeiro');
    const isWind = typeKey.includes('vento');
    const isExtremeTemp = typeKey.includes('tempo quente') || typeKey.includes('tempo frio');

    if (!isThunder && !isRainOrSnow && !isWind && !isExtremeTemp) {
      continue;
    }

    const severity: StormSeverityLevel =
      levelRaw === 'red' ? 'RED' : levelRaw === 'orange' ? 'ORANGE' : 'YELLOW';

    let kind: StormHazardKind = 'WINDSTORM';
    if (isThunder) {
      kind = 'DRY_THUNDERSTORM';
    } else if (isRainOrSnow) {
      kind = 'HEAVY_RAIN_FLOOD';
    } else if (isWind && severity !== 'YELLOW') {
      kind = 'EXTREME_GUSTS';
    }

    const levelPt =
      severity === 'RED' ? 'Vermelho' : severity === 'ORANGE' ? 'Laranja' : 'Amarelo';
    const descriptionSuffix = w.text?.trim() ? ` — ${w.text.trim()}` : '';

    const candidate: StormAlertIncident = {
      id: `ipma_${normalizedCode}_${typeKey.replace(/[^a-z0-9]+/g, '_').slice(0, 18)}`,
      title: `Aviso IPMA ${levelPt} de ${rawTypeName}${descriptionSuffix}`,
      kind,
      severity,
      municipality: area.municipality,
      district: area.district,
      lat: area.lat,
      lon: area.lon,
      radiusKm: severity === 'RED' ? 22 : severity === 'ORANGE' ? 18 : 14,
      maxWindKmh: isWind
        ? severity === 'RED'
          ? 115
          : severity === 'ORANGE'
            ? 92
            : 75
        : 48,
      precipitationMmH: isRainOrSnow
        ? severity === 'RED'
          ? 42
          : severity === 'ORANGE'
            ? 26
            : 14
        : 4,
      lightningRisk: isThunder || (isExtremeTemp && typeKey.includes('quente')),
      validUntil: formatIpmaValidityWindowPt(w.startTime, w.endTime),
      source: 'IPMA Avisos Oficiais (Tempo Real)',
      ipmaAreaCode: normalizedCode,
      isDistrictWideWarning: true,
      updatedAtIso: w.startTime || undefined,
    };

    const existing = deduped.get(candidate.id);
    if (!existing || severityRank(candidate.severity) > severityRank(existing.severity)) {
      deduped.set(candidate.id, candidate);
    }
  }

  return Array.from(deduped.values()).sort(
    (a, b) => severityRank(b.severity) - severityRank(a.severity)
  );
}

export interface ParsedSseFrame {
  event: string;
  data: string;
}

/**
 * Buffers arbitrary UTF-8 stream chunks and extracts only complete SSE frames
 * delimited by `\n\n` (or `\r\n\r\n`). Prevents `JSON.parse` failures on 35KB+ ANEPC frames.
 */
export function consumeSseBuffer(rawBuffer: string): {
  frames: ParsedSseFrame[];
  remainder: string;
} {
  const normalized = rawBuffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const remainder = parts.pop() ?? '';
  const frames: ParsedSseFrame[] = [];

  for (const block of parts) {
    const trimmed = block.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;

    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }

    if (dataLines.length > 0) {
      frames.push({
        event: eventName,
        data: dataLines.join('\n'),
      });
    }
  }

  return { frames, remainder };
}

export function parseAnepcCountsPayload(rawData: string | unknown): AnepcNationalSummary | null {
  try {
    const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.total_ocorrencias !== 'number') return null;
    return {
      totalOccurrences: Number(obj.total_ocorrencias) || 0,
      totalOperatives: Number(obj.total_operacionais) || 0,
      totalVehicles: Number(obj.total_veiculos) || 0,
      totalAerial: Number(obj.total_aereos) || 0,
      totalFires: Number(obj.total_incendios) || 0,
      totalSignificant: Number(obj.total_significativas) || 0,
    };
  } catch {
    return null;
  }
}

export interface RawAnepcSadoIncident {
  id?: string | number;
  dates?: {
    started?: string;
    last_updated?: string;
    finished?: string;
  };
  means_involved?: {
    aerial?: number;
    aquatic?: number;
    man?: number;
    terrain?: number;
    total_meios?: number;
  };
  location?: {
    district?: string;
    county?: string;
    parish?: string;
    locality?: string;
  };
  coordinates?: {
    latitude?: string | number;
    longitude?: string | number;
  };
  occurrence?: {
    status?: string;
    natureza?: string;
    naturezaCode?: string;
    category?: string;
    category_name?: string;
    significant?: boolean;
  };
}

function mapAnepcStatusPt(rawStatus?: string): ActiveFireIncident['status'] {
  const s = normalizePortugueseLookupKey(rawStatus);
  if (s.includes('resolucao')) return 'Em Resolução';
  if (s.includes('conclusao') || s.includes('encerrad')) return 'Em Conclusão';
  if (s.includes('vigilancia')) return 'Vigilância';
  if (s.includes('despacho') || s.includes('chegada')) return 'Despacho';
  return 'Em Curso';
}

function formatAnepcTimeLabel(started?: string, rawStatus?: string): string {
  const statusClean = rawStatus?.trim() || 'Ativo';
  if (typeof started === 'string' && started.length >= 16) {
    const hm = started.slice(11, 16);
    return `Início ${hm} · ${statusClean}`;
  }
  return statusClean;
}

/**
 * Classifies live ANEPC SADO occurrences into:
 * 1. `fires`: Rural/forest/bush/agricultural fires and `category === 'fire'` (`Situação Crítica`).
 * 2. `civilWeatherHazards`: Fallen trees, floods, road hazard clearance, landslides, downed lines,
 *    so rural parcel owners are alerted in real time when Proteção Civil teams operate near their land.
 */
export function classifyAnepcIncidents(rawPayload: string | unknown): {
  fires: Omit<ActiveFireIncident, 'distanceKm'>[];
  civilWeatherHazards: StormAlertIncident[];
} {
  let list: unknown[] = [];
  try {
    const parsed = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
    if (Array.isArray(parsed)) {
      list = parsed;
    }
  } catch {
    return { fires: [], civilWeatherHazards: [] };
  }

  const fires: Omit<ActiveFireIncident, 'distanceKm'>[] = [];
  const civilWeatherHazards: StormAlertIncident[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const inc = item as RawAnepcSadoIncident;
    const lat = Number(inc.coordinates?.latitude);
    const lon = Number(inc.coordinates?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < 30 || lat > 44 || lon < -33 || lon > -5) continue;

    const category = normalizePortugueseLookupKey(inc.occurrence?.category);
    const naturezaRaw = String(inc.occurrence?.natureza || 'Ocorrência Proteção Civil').trim();
    const naturezaNorm = normalizePortugueseLookupKey(naturezaRaw);
    const categoryNameNorm = normalizePortugueseLookupKey(inc.occurrence?.category_name);
    const statusRaw = String(inc.occurrence?.status || 'Em Curso').trim();

    const municipality = inc.location?.county?.trim() || inc.location?.district?.trim() || 'Portugal';
    const parish = inc.location?.parish?.trim() || inc.location?.locality?.trim() || municipality;
    const district = inc.location?.district?.trim() || municipality;
    const operatives = Math.max(0, Number(inc.means_involved?.man ?? 0));
    const vehicles = Math.max(0, Number(inc.means_involved?.terrain ?? 0));
    const aerialMeans = Math.max(0, Number(inc.means_involved?.aerial ?? 0));
    const id = `anepc_${String(inc.id ?? `${lat.toFixed(4)}_${lon.toFixed(4)}`)}`;

    const isRuralOrCriticalFire =
      category === 'fire' ||
      categoryNameNorm.includes('incendio') ||
      naturezaNorm.includes('mato') ||
      naturezaNorm.includes('povoamento') ||
      naturezaNorm.includes('florestal') ||
      naturezaNorm.includes('agricola') ||
      naturezaNorm.includes('queima') ||
      naturezaNorm.includes('situacao critica') ||
      (naturezaNorm.includes('incendio') && !naturezaNorm.includes('urbano') && !naturezaNorm.includes('habitacional'));

    if (isRuralOrCriticalFire) {
      let nature: ActiveFireIncident['nature'] = 'Mato';
      if (naturezaNorm.includes('povoamento') || naturezaNorm.includes('florest')) {
        nature = 'Povoamento Florestal';
      } else if (naturezaNorm.includes('agricola')) {
        nature = 'Agrícola';
      } else if (naturezaNorm.includes('situacao critica')) {
        nature = 'Situação Crítica';
      }

      fires.push({
        id,
        municipality,
        parish,
        district,
        nature,
        status: mapAnepcStatusPt(statusRaw),
        lat,
        lon,
        operatives,
        vehicles,
        aerialMeans,
        startedAt: formatAnepcTimeLabel(inc.dates?.started, statusRaw),
        source: 'ANEPC Proteção Civil (Tempo Real)',
        anepcNaturezaCode: inc.occurrence?.naturezaCode,
        updatedAtIso: inc.dates?.last_updated || inc.dates?.started,
      });
      continue;
    }

    const isWeatherOrTerrainHazard =
      naturezaNorm.includes('queda de arvore') ||
      naturezaNorm.includes('inundac') ||
      naturezaNorm.includes('cheia') ||
      naturezaNorm.includes('submersao') ||
      naturezaNorm.includes('deslizamento') ||
      naturezaNorm.includes('desabamento') ||
      naturezaNorm.includes('queda de estrutura') ||
      naturezaNorm.includes('limpeza de via') ||
      naturezaNorm.includes('sinalizacao de perigo') ||
      naturezaNorm.includes('meteorolog') ||
      naturezaNorm.includes('vento') ||
      naturezaNorm.includes('eletric') ||
      categoryNameNorm.includes('comprometimento') ||
      categoryNameNorm.includes('meteorolog');

    if (isWeatherOrTerrainHazard) {
      const isFlood =
        naturezaNorm.includes('inundac') ||
        naturezaNorm.includes('cheia') ||
        naturezaNorm.includes('deslizamento');
      const severity: StormSeverityLevel =
        inc.occurrence?.significant || operatives >= 15
          ? 'RED'
          : operatives >= 6
            ? 'ORANGE'
            : 'YELLOW';

      civilWeatherHazards.push({
        id,
        title: `Proteção Civil: ${naturezaRaw} (${statusRaw})`,
        kind: isFlood ? 'HEAVY_RAIN_FLOOD' : 'WINDSTORM',
        severity,
        municipality,
        district,
        lat,
        lon,
        radiusKm: severity === 'RED' ? 6 : 4,
        maxWindKmh: severity === 'RED' ? 85 : 60,
        precipitationMmH: isFlood ? 22 : 8,
        lightningRisk: naturezaNorm.includes('eletric'),
        validUntil: formatAnepcTimeLabel(inc.dates?.started, statusRaw),
        source: 'ANEPC Proteção Civil (Tempo Real)',
        isDistrictWideWarning: false,
        anepcNaturezaCode: inc.occurrence?.naturezaCode,
        operatives,
        vehicles,
        updatedAtIso: inc.dates?.last_updated || inc.dates?.started,
      });
    }
  }

  return { fires, civilWeatherHazards };
}

/**
 * Merges secondary `api.apiaberta.pt/v1/anpc/incidents/active` rural fires without duplicating
 * incidents already ingested from the primary ANEPC SADO real-time stream.
 */
export function mergeSecondaryApiAbertaFires(
  primaryFires: Omit<ActiveFireIncident, 'distanceKm'>[],
  rawApiAbertaData: unknown
): Omit<ActiveFireIncident, 'distanceKm'>[] {
  if (!Array.isArray(rawApiAbertaData) || rawApiAbertaData.length === 0) {
    return primaryFires;
  }

  const merged = [...primaryFires];
  for (const raw of rawApiAbertaData) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as {
      id?: string | number;
      concelho?: string;
      freguesia?: string;
      natureza?: string;
      estado?: string;
      lat?: number;
      lng?: number;
      man?: number;
      terrain?: number;
      aerial?: number;
    };
    const lat = Number(it.lat);
    const lon = Number(it.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const alreadyPresent = merged.some(
      (f) =>
        f.id === `anepc_${String(it.id)}` ||
        haversineDistanceKm({ lat: f.lat, lon: f.lon }, { lat, lon }) < 0.75
    );
    if (alreadyPresent) continue;

    merged.push({
      id: `apiaberta_${String(it.id ?? `${lat.toFixed(4)}_${lon.toFixed(4)}`)}`,
      municipality: it.concelho?.trim() || 'Portugal',
      parish: it.freguesia?.trim() || 'Freguesia',
      nature: it.natureza?.toLowerCase().includes('florest') ? 'Povoamento Florestal' : 'Mato',
      status: mapAnepcStatusPt(it.estado),
      lat,
      lon,
      operatives: Math.max(0, Number(it.man ?? 0)),
      vehicles: Math.max(0, Number(it.terrain ?? 0)),
      aerialMeans: Math.max(0, Number(it.aerial ?? 0)),
      startedAt: it.estado?.trim() || 'Ativo ANEPC',
      source: 'ANEPC / API Aberta',
    });
  }

  return merged;
}

/**
 * Detects upstream XML ExceptionReports, HTML gateway pages, or rate-limit envelopes served with HTTP 200 OK.
 */
export function detectUpstreamPayloadError(rawText: string): {
  isErrorPayload: boolean;
  reason?: string;
} {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    return { isErrorPayload: true, reason: 'EMPTY_PAYLOAD' };
  }
  if (
    /<(?:ows:)?ExceptionReport\b/i.test(trimmed) ||
    /<ServiceExceptionReport\b/i.test(trimmed) ||
    /<ServiceException\b/i.test(trimmed)
  ) {
    return { isErrorPayload: true, reason: 'XML_EXCEPTION_REPORT' };
  }
  if (/^<!DOCTYPE\s+html/i.test(trimmed) || /^<html\b/i.test(trimmed)) {
    return { isErrorPayload: true, reason: 'HTML_ERROR_GATEWAY' };
  }
  if (
    trimmed.startsWith('{') &&
    /"(?:errorCode|faultstring|ExceptionText)"\s*:/i.test(trimmed)
  ) {
    return { isErrorPayload: true, reason: 'JSON_ERROR_ENVELOPE' };
  }
  return { isErrorPayload: false };
}

/**
 * Classifies official feed freshness so degraded/stale data is explicitly distinguished from live official reads.
 */
export function evaluateOfficialFeedIntegrity(params: {
  anepcLive: boolean;
  ipmaLive: boolean;
  lastValidReadIso?: string;
  nowMs?: number;
}): {
  dataIntegrity: 'OFFICIAL_LIVE' | 'DEGRADED_STALE';
  staleMinutes: number;
  warningBadgePt?: string;
} {
  const now = params.nowMs ?? Date.now();
  const parsedLast = params.lastValidReadIso ? Date.parse(params.lastValidReadIso) : NaN;
  const staleMinutes = Number.isFinite(parsedLast)
    ? Math.max(0, Math.round((now - parsedLast) / 60_000))
    : 60;

  if (params.anepcLive && params.ipmaLive && staleMinutes <= 30) {
    return {
      dataIntegrity: 'OFFICIAL_LIVE',
      staleMinutes,
    };
  }

  return {
    dataIntegrity: 'DEGRADED_STALE',
    staleMinutes,
    warningBadgePt: `Dados de contingência — última leitura oficial válida há ${staleMinutes} min`,
  };
}

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface UpstreamCircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  nowFn?: () => number;
}

export interface UpstreamCircuitSnapshot<T = unknown> {
  sourceName: string;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  lastValidReadIso?: string;
  lastFailureReason?: string;
  openUntilMs: number;
  hasCachedValidData: boolean;
  lastValidData?: T;
}

/**
 * Stateful circuit breaker (`CLOSED` -> `OPEN` -> `HALF_OPEN` -> `CLOSED`) for external Portuguese
 * public APIs (ANEPC, IPMA, DGT OGC/WMS, APA WFS, ICNF WFS, E-REDES).
 * Prevents cascading latency and guarantees degraded upstream faults never masquerade as "0 fogos / 0 restrições".
 */
export class UpstreamCircuitBreaker<T = unknown> {
  public readonly sourceName: string;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly nowFn: () => number;

  private state: CircuitBreakerState = 'CLOSED';
  private consecutiveFailures = 0;
  private openUntilMs = 0;
  private lastValidReadIso: string | undefined;
  private lastFailureReason: string | undefined;
  private lastValidData: T | undefined;
  private hasValidData = false;

  constructor(sourceName: string, options?: UpstreamCircuitBreakerOptions) {
    this.sourceName = sourceName;
    this.failureThreshold = Math.max(1, options?.failureThreshold ?? 2);
    this.cooldownMs = Math.max(1_000, options?.cooldownMs ?? 60_000);
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  public getState(): CircuitBreakerState {
    if (this.state === 'OPEN' && this.nowFn() >= this.openUntilMs) {
      this.state = 'HALF_OPEN';
    }
    return this.state;
  }

  public canAttemptRequest(): boolean {
    const current = this.getState();
    return current === 'CLOSED' || current === 'HALF_OPEN';
  }

  public recordSuccess(validData?: T): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openUntilMs = 0;
    this.lastFailureReason = undefined;
    this.lastValidReadIso = new Date(this.nowFn()).toISOString();
    if (validData !== undefined) {
      this.lastValidData = validData;
      this.hasValidData = true;
    }
  }

  public recordFailure(reason = 'UPSTREAM_ERROR'): CircuitBreakerState {
    const now = this.nowFn();
    const current = this.getState();
    this.consecutiveFailures += 1;
    this.lastFailureReason = reason;

    if (current === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openUntilMs = now + this.cooldownMs;
    }
    return this.state;
  }

  public recordRawBodyAndClassify(
    httpStatus: number,
    rawBodyText: string,
    parseFn?: (rawText: string) => T
  ): {
    ok: boolean;
    dataIntegrity: 'OFFICIAL_LIVE' | 'DEGRADED_STALE';
    state: CircuitBreakerState;
    data?: T;
    reason?: string;
  } {
    if (httpStatus < 200 || httpStatus >= 300) {
      const nextState = this.recordFailure(`HTTP_${httpStatus}`);
      return {
        ok: false,
        dataIntegrity: 'DEGRADED_STALE',
        state: nextState,
        data: this.hasValidData ? this.lastValidData : undefined,
        reason: `HTTP_${httpStatus}`,
      };
    }

    const payloadErr = detectUpstreamPayloadError(rawBodyText);
    if (payloadErr.isErrorPayload) {
      const nextState = this.recordFailure(payloadErr.reason || 'PAYLOAD_ERROR');
      return {
        ok: false,
        dataIntegrity: 'DEGRADED_STALE',
        state: nextState,
        data: this.hasValidData ? this.lastValidData : undefined,
        reason: payloadErr.reason,
      };
    }

    try {
      const parsed = parseFn ? parseFn(rawBodyText) : (rawBodyText as unknown as T);
      this.recordSuccess(parsed);
      return {
        ok: true,
        dataIntegrity: 'OFFICIAL_LIVE',
        state: this.getState(),
        data: parsed,
      };
    } catch {
      const nextState = this.recordFailure('MALFORMED_JSON_OR_XML');
      return {
        ok: false,
        dataIntegrity: 'DEGRADED_STALE',
        state: nextState,
        data: this.hasValidData ? this.lastValidData : undefined,
        reason: 'MALFORMED_JSON_OR_XML',
      };
    }
  }

  public getSnapshot(): UpstreamCircuitSnapshot<T> {
    return {
      sourceName: this.sourceName,
      state: this.getState(),
      consecutiveFailures: this.consecutiveFailures,
      lastValidReadIso: this.lastValidReadIso,
      lastFailureReason: this.lastFailureReason,
      openUntilMs: this.openUntilMs,
      hasCachedValidData: this.hasValidData,
      lastValidData: this.lastValidData,
    };
  }
}

export class SourceCircuitBreakerRegistry {
  private readonly breakers = new Map<string, UpstreamCircuitBreaker<unknown>>();
  private readonly defaultOptions?: UpstreamCircuitBreakerOptions;

  constructor(defaultOptions?: UpstreamCircuitBreakerOptions) {
    this.defaultOptions = defaultOptions;
  }

  public getBreaker<T = unknown>(
    sourceName: string,
    overrideOptions?: UpstreamCircuitBreakerOptions
  ): UpstreamCircuitBreaker<T> {
    let found = this.breakers.get(sourceName);
    if (!found) {
      found = new UpstreamCircuitBreaker<unknown>(sourceName, overrideOptions ?? this.defaultOptions);
      this.breakers.set(sourceName, found);
    }
    return found as UpstreamCircuitBreaker<T>;
  }

  public getStatesMap(): Record<string, CircuitBreakerState> {
    const out: Record<string, CircuitBreakerState> = {};
    for (const [name, br] of this.breakers.entries()) {
      out[name] = br.getState();
    }
    return out;
  }
}

// =============================================================================
// FS3-038: EFFIS / Copernicus GWIS Thermal Anomalies (VIIRS 375 m) & Burnt Areas
// =============================================================================

import type { EffisBurntPerimeter, EffisThermalHotspot, LatLon } from '../types/domain.ts';

const DEFAULT_EFFIS_WFS_URL = 'https://maps.effis.emergency.copernicus.eu/effis';
const effisBreaker = new UpstreamCircuitBreaker('copernicus_effis_wfs', {
  failureThreshold: 3,
  cooldownMs: 90_000,
});

export function buildEffisViirsHotspotsWfsUrl(params: {
  bboxWgs84: [number, number, number, number]; // [westLon, southLat, eastLon, northLat]
  baseUrl?: string;
}): string {
  const [west, south, east, north] = params.bboxWgs84;
  const base = (
    params.baseUrl?.trim() ||
    process.env.EFFIS_WFS_URL?.trim() ||
    DEFAULT_EFFIS_WFS_URL
  ).replace(/\/+$/, '');
  const sep = base.includes('?') ? '&' : '?';
  return (
    `${base}${sep}service=WFS&version=2.0.0&request=GetFeature&typeNames=ms:viirs.hs` +
    `&srsName=EPSG:4326&bbox=${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)},urn:ogc:def:crs:EPSG::4326` +
    `&count=150&outputFormat=application/json`
  );
}

export function buildEffisBurntAreasWfsUrl(params: {
  bboxWgs84: [number, number, number, number]; // [westLon, southLat, eastLon, northLat]
  baseUrl?: string;
}): string {
  const [west, south, east, north] = params.bboxWgs84;
  const base = (
    params.baseUrl?.trim() ||
    process.env.EFFIS_WFS_URL?.trim() ||
    DEFAULT_EFFIS_WFS_URL
  ).replace(/\/+$/, '');
  const sep = base.includes('?') ? '&' : '?';
  return (
    `${base}${sep}service=WFS&version=2.0.0&request=GetFeature&typeNames=ms:modis.ba.poly` +
    `&srsName=EPSG:4326&bbox=${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)},urn:ogc:def:crs:EPSG::4326` +
    `&count=50&outputFormat=application/json`
  );
}

export function parseEffisViirsHotspotsGeoJson(rawJson: unknown): EffisThermalHotspot[] {
  const features = (rawJson as { features?: Array<Record<string, unknown>> })?.features;
  if (!Array.isArray(features)) return [];

  const out: EffisThermalHotspot[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const props = (f?.properties ?? {}) as Record<string, unknown>;
    const geom = (f?.geometry ?? {}) as { type?: string; coordinates?: unknown };

    let lon = Number(props.longitude ?? props.lon);
    let lat = Number(props.latitude ?? props.lat);
    if (
      (!Number.isFinite(lat) || !Number.isFinite(lon)) &&
      geom.type === 'Point' &&
      Array.isArray(geom.coordinates)
    ) {
      lon = Number(geom.coordinates[0]);
      lat = Number(geom.coordinates[1]);
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < 32 || lat > 43.5 || lon < -32 || lon > -5.5) continue;

    const confRaw = String(props.confidence ?? 'nominal').toLowerCase();
    const confidence: EffisThermalHotspot['confidence'] =
      confRaw.startsWith('h') || Number(confRaw) >= 80
        ? 'high'
        : confRaw.startsWith('l') || (Number.isFinite(Number(confRaw)) && Number(confRaw) < 35)
          ? 'low'
          : 'nominal';

    out.push({
      id: String(props.id ?? f.id ?? `viirs-${i + 1}`),
      sensor: String(props.instrument ?? 'VIIRS').toUpperCase().includes('MODIS')
        ? 'MODIS_1KM'
        : 'VIIRS_375M',
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      frpMw: Number(Math.max(0, Number(props.frp ?? 4.5)).toFixed(2)),
      brightnessK: Number(Math.max(270, Number(props.bright_ti4 ?? props.brightness ?? 332)).toFixed(1)),
      confidence,
      acquiredAtIso: String(props.acq_date ?? props.firedate ?? new Date().toISOString()),
    });
  }
  return out;
}

export function parseEffisBurntPerimetersGeoJson(rawJson: unknown): EffisBurntPerimeter[] {
  const features = (rawJson as { features?: Array<Record<string, unknown>> })?.features;
  if (!Array.isArray(features)) return [];

  const out: EffisBurntPerimeter[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const props = (f?.properties ?? {}) as Record<string, unknown>;
    const geom = (f?.geometry ?? {}) as { type?: string; coordinates?: unknown };

    let outerCoords: unknown[] | null = null;
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      outerCoords = Array.isArray(geom.coordinates[0]) ? (geom.coordinates[0] as unknown[]) : null;
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      const firstPoly = geom.coordinates[0];
      outerCoords =
        Array.isArray(firstPoly) && Array.isArray(firstPoly[0])
          ? (firstPoly[0] as unknown[])
          : null;
    }
    if (!outerCoords || outerCoords.length < 3) continue;

    const ring: LatLon[] = [];
    for (const pt of outerCoords) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        ring.push({ lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) });
      }
    }
    if (ring.length < 3) continue;

    out.push({
      effisFireId: String(props.id ?? props.effis_id ?? f.id ?? `effis-ba-${i + 1}`),
      municipality: String(props.commune ?? props.admlvl3 ?? props.municipality ?? 'Portugal'),
      areaHa: Number(Math.max(0, Number(props.area_ha ?? props.area ?? 0)).toFixed(2)),
      fireDateIso: String(props.firedate ?? props.lastupdate ?? new Date().toISOString()),
      polygonWgs84: ring,
    });
  }
  return out;
}

export async function fetchEffisThermalIntelligence(params: {
  centroid: LatLon;
  radiusKm?: number;
  fetchFn?: typeof fetch;
}): Promise<{
  sourceMode: 'LIVE_EFFIS_WFS' | 'SYNTHESIZED_CONTINGENCY';
  hotspots: EffisThermalHotspot[];
  burntPerimeters: EffisBurntPerimeter[];
}> {
  const rKm = Math.max(2, Math.min(50, params.radiusKm ?? 18));
  const dLat = rKm / 111.32;
  const dLon = rKm / Math.max(25, 111.32 * Math.cos((params.centroid.lat * Math.PI) / 180));
  const bboxWgs84: [number, number, number, number] = [
    params.centroid.lon - dLon,
    params.centroid.lat - dLat,
    params.centroid.lon + dLon,
    params.centroid.lat + dLat,
  ];

  if (effisBreaker.canAttemptRequest()) {
    try {
      const fetchImpl = params.fetchFn ?? fetch;
      const hsUrl = buildEffisViirsHotspotsWfsUrl({ bboxWgs84 });
      const baUrl = buildEffisBurntAreasWfsUrl({ bboxWgs84 });
      const [hsResp, baResp] = await Promise.all([
        fetchImpl(hsUrl, { signal: AbortSignal.timeout(5_500) }),
        fetchImpl(baUrl, { signal: AbortSignal.timeout(5_500) }),
      ]);
      if (hsResp.ok || baResp.ok) {
        const hotspots = hsResp.ok ? parseEffisViirsHotspotsGeoJson(await hsResp.json()) : [];
        const burntPerimeters = baResp.ok
          ? parseEffisBurntPerimetersGeoJson(await baResp.json())
          : [];
        effisBreaker.recordSuccess({ hotspots, burntPerimeters });
        return {
          sourceMode: 'LIVE_EFFIS_WFS',
          hotspots,
          burntPerimeters,
        };
      }
      effisBreaker.recordFailure('EFFIS_HTTP_NON_200');
    } catch {
      effisBreaker.recordFailure('EFFIS_TIMEOUT_OR_NET');
    }
  }

  return {
    sourceMode: 'SYNTHESIZED_CONTINGENCY',
    hotspots: [],
    burntPerimeters: [],
  };
}

// ============================================================================
// SPRINT 5 — FS3-035: Modo de Resposta a Incêndio Ativo (< 10 km) — GNR/ANEPC 112
// ("Aldeia Segura, Pessoas Seguras")
// ============================================================================

export function evaluateActiveFireEmergencyEvacuationMode(params: {
  parcelCentroid: LatLon;
  municipality: string;
  parish: string;
  activeFires: ActiveFireIncident[];
  windFromDirectionDeg?: number;
  triggerRadiusKm?: number;
}): import('../types/domain.ts').ActiveFireEmergencyStatus {
  const triggerKm = params.triggerRadiusKm ?? 10;
  const activeCandidates = params.activeFires
    .filter((f) => f.status !== 'Em Conclusão')
    .map((f) => {
      const dKm =
        typeof f.distanceKm === 'number' && Number.isFinite(f.distanceKm)
          ? f.distanceKm
          : haversineDistanceKm(params.parcelCentroid, { lat: f.lat, lon: f.lon });
      return { fire: f, dKm: Number(dKm.toFixed(2)) };
    })
    .sort((a, b) => a.dKm - b.dKm);

  const nearest = activeCandidates[0];
  const emergencyActive = Boolean(nearest && nearest.dKm <= triggerKm);

  let upwindApproachWarning = false;
  if (nearest && typeof params.windFromDirectionDeg === 'number') {
    const dLat = nearest.fire.lat - params.parcelCentroid.lat;
    const dLon =
      (nearest.fire.lon - params.parcelCentroid.lon) *
      Math.cos((params.parcelCentroid.lat * Math.PI) / 180);
    const bearingToFireDeg = ((Math.atan2(dLon, dLat) * 180) / Math.PI + 360) % 360;
    const delta = Math.abs((((bearingToFireDeg - params.windFromDirectionDeg) % 360) + 540) % 360 - 180);
    upwindApproachWarning = delta <= 65;
  }

  const checklist: import('../types/domain.ts').ActiveFireEvacuationChecklistItem[] = [
    {
      id: 'evac-1-stop-machinery',
      order: 1,
      titlePt: 'Suspender imediatamente roçadoras, motosserras e tratores',
      detailPt:
        'Não inicie trabalhos no mato com incêndio em aproximação: o fumo denso reduz a visibilidade a metros e bloqueia caminhos florestais.',
      critical: true,
    },
    {
      id: 'evac-2-gas-shutters',
      order: 2,
      titlePt: 'Fechar corte geral de gás (botijas/depósito GPL) e correr estores/portadas',
      detailPt:
        'Feche janelas, claraboias e portadas exteriores para impedir a entrada de fagulhas incandescentes projetadas pelo vento.',
      critical: true,
    },
    {
      id: 'evac-3-gates-35m',
      order: 3,
      titlePt: 'Destrancar portões de acesso (>= 3,5 m livres) e retirar viaturas da entrada',
      detailPt:
        'Permita a manobra imediata de autotanque VFCI/VTTR dos Bombeiros junto à habitação e sinalize pontos de água/piscina.',
      critical: true,
    },
    {
      id: 'evac-4-hose-combustibles',
      order: 4,
      titlePt: 'Afastar mobiliário/capachos da fachada e deixar mangueira ligada no exterior',
      detailPt:
        'Retire toldos, almofadas e lenha solta junto a portas; não suba ao telhado durante a aproximação da frente de chamas.',
      critical: false,
    },
    {
      id: 'evac-5-kit-gnr-shelter',
      order: 5,
      titlePt: 'Preparar Kit de Evacuação (documentos, medicação, água, animais) e seguir a GNR',
      detailPt: `Se a GNR ou a Proteção Civil ordenar evacuação preventiva em ${params.parish}, dirija-se de imediato ao Abrigo/Refúgio Coletivo Aldeia Segura.`,
      critical: true,
    },
  ];

  return {
    emergencyActive,
    nearestFireDistanceKm: nearest ? nearest.dKm : null,
    nearestFireMunicipality: nearest?.fire.municipality,
    nearestFireParish: nearest?.fire.parish,
    nearestFireStatusPt: nearest?.fire.status,
    upwindApproachWarning,
    emergencyHeadlinePt: emergencyActive
      ? `Fogo Rural Ativo a ${nearest.dKm.toFixed(1)} km (${nearest.fire.parish}, ${nearest.fire.municipality})${upwindApproachWarning ? ' · A Barlavento' : ''} — Checklist Oficial de Autoproteção GNR/ANEPC`
      : 'Sem incêndios rurais ativos num raio crítico de 10 km.',
    suspendBrushcutterNoticePt:
      'Operações de motorroçadora e pedidos de orçamento de rotina ocultados temporariamente: prioridade absoluta à proteção de pessoas e bens (Programa Aldeia Segura, Pessoas Seguras).',
    emergencyPhone: '112',
    parishShelterHintPt: `Refúgio/Abrigo Coletivo de ${params.parish} (${params.municipality}) — Siga exclusivamente estradas pavimentadas principais indicadas pela GNR.`,
    checklist,
  };
}

// ============================================================================
// SPRINT 5 — FS3-039: Qualidade do Ar, Plumas de Fumo (CAMS / Open-Meteo / QualAr)
// & Stress Térmico WBGT (Wet-Bulb Globe Temperature) para Operadores no Mato
// ============================================================================

/**
 * Stull (2011) wet-bulb approximation + outdoor solar WBGT estimate (`0.7 * Tw + 0.3 * (Ta + 4)`).
 */
export function computeWetBulbGlobeTemperatureC(
  airTempC: number,
  relativeHumidityPct: number
): number {
  const T = Math.max(-10, Math.min(52, airTempC));
  const RH = Math.max(5, Math.min(100, relativeHumidityPct));
  const tw =
    T * Math.atan(0.151977 * Math.sqrt(RH + 8.313659)) +
    Math.atan(T + RH) -
    Math.atan(RH - 1.676331) +
    0.00391838 * Math.pow(RH, 1.5) * Math.atan(0.023101 * RH) -
    4.686035;
  const tgApprox = T + 4.2; // Direct summer solar radiation globe offset for PPE field operator
  const wbgt = 0.7 * tw + 0.2 * tgApprox + 0.1 * T;
  return Number(wbgt.toFixed(1));
}

function resolveNearestQualArStationPt(lat: number): string {
  if (lat >= 41.1) return 'Estação APA QualAr Norte (Chamusca / Ermesinde / Douro Litoral)';
  if (lat >= 39.6) return 'Estação APA QualAr Centro (Coimbra / Ervedal da Beira / Fundão)';
  if (lat >= 38.4) return 'Estação APA QualAr LVT (Sintra / Chamusca / Loures)';
  return 'Estação APA QualAr Sul (Terena / Cerro / Loulé)';
}

export async function fetchAirQualityAndHeatSafetyReport(params: {
  lat: number;
  lon: number;
  fallbackAirTempC?: number;
  fallbackRhPct?: number;
  fetchFn?: typeof fetch;
}): Promise<import('../types/domain.ts').AirQualityAndHeatSafetyReport> {
  const { lat, lon } = params;
  const airTemperatureC = Number((params.fallbackAirTempC ?? 25).toFixed(1));
  const relativeHumidityPct = Math.round(params.fallbackRhPct ?? 44);
  const wbgtCelsius = computeWetBulbGlobeTemperatureC(airTemperatureC, relativeHumidityPct);
  const stationPt = resolveNearestQualArStationPt(lat);

  let pm25UgM3 = 9.4;
  let pm10UgM3 = 18.2;
  let carbonMonoxideUgM3 = 165;
  let europeanAqi = 24;
  let sourceMode: import('../types/domain.ts').AirQualityAndHeatSafetyReport['sourceMode'] =
    'REGIONAL_QUALAR_CONTINGENCY';

  const envAqUrl =
    typeof process !== 'undefined' ? process.env?.OPEN_METEO_AIR_QUALITY_URL : undefined;
  const baseAqUrl = (
    envAqUrl || 'https://air-quality-api.open-meteo.com/v1/air-quality'
  ).replace(/\/$/, '');
  const fullUrl =
    `${baseAqUrl}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=pm10,pm2_5,carbon_monoxide,european_aqi&domains=cams_europe`;

  try {
    const fetchImpl = params.fetchFn ?? fetch;
    const resp = await fetchImpl(fullUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
      signal: AbortSignal.timeout(3_200),
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        current?: {
          pm2_5?: number;
          pm10?: number;
          carbon_monoxide?: number;
          european_aqi?: number;
        };
      };
      if (json.current && typeof json.current.pm2_5 === 'number') {
        pm25UgM3 = Number(json.current.pm2_5.toFixed(1));
        pm10UgM3 = Number((json.current.pm10 ?? pm25UgM3 * 1.8).toFixed(1));
        carbonMonoxideUgM3 = Math.round(json.current.carbon_monoxide ?? 170);
        europeanAqi = Math.round(json.current.european_aqi ?? 28);
        sourceMode = 'LIVE_OPEN_METEO_CAMS';
      }
    }
  } catch {
    // Keep regional QualAr contingency baseline
  }

  const smokePlumeDetected = pm25UgM3 >= 35 || carbonMonoxideUgM3 >= 650 || europeanAqi >= 75;
  const ffp2MaskRequired = pm25UgM3 >= 25 || pm10UgM3 >= 50;

  let workSafetyLevel: import('../types/domain.ts').AirQualityAndHeatSafetyReport['workSafetyLevel'] =
    'SAFE';
  let healthRecommendationPt =
    `Ar limpo (PM2.5 ${pm25UgM3} µg/m³ · AQI ${europeanAqi}) e stress térmico WBGT ${wbgtCelsius} °C dentro dos limites seguros para operação florestal.`;

  if (pm25UgM3 >= 55 || wbgtCelsius >= 30.5) {
    workSafetyLevel = 'SUSPEND_HEAVY_FIELD_WORK';
    healthRecommendationPt =
      pm25UgM3 >= 55
        ? `Pluma de fumo densa CAMS/QualAr (PM2.5 ${pm25UgM3} µg/m³ · CO ${carbonMonoxideUgM3} µg/m³): suspenda o esforço físico intenso com motorroçadora ao ar livre.`
        : `Risco extremo de golpe de calor (WBGT ${wbgtCelsius} °C com EPI): suspenda roça pesada nas horas de maior insolação e trabalhe apenas entre as 06h30 e as 10h30.`;
  } else if (ffp2MaskRequired || wbgtCelsius >= 27.5) {
    workSafetyLevel = 'CAUTION_HYDRATE_OR_MASK';
    healthRecommendationPt =
      `Precaução Saúde no Mato (PM2.5 ${pm25UgM3} µg/m³ · WBGT ${wbgtCelsius} °C): ` +
      `${ffp2MaskRequired ? 'utilize máscara autofiltrante FFP2 contra partículas/poeiras finas e ' : ''}` +
      `faça pausas à sombra de 15 min por hora com hidratação reforçada.`;
  }

  return {
    evaluatedAtIso: new Date().toISOString(),
    coordinatesWgs84: { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) },
    sourceMode,
    pm25UgM3,
    pm10UgM3,
    carbonMonoxideUgM3,
    europeanAqi,
    smokePlumeDetected,
    wbgtCelsius,
    airTemperatureC,
    relativeHumidityPct,
    workSafetyLevel,
    ffp2MaskRequired,
    nearestQualArStationNamePt: stationPt,
    healthRecommendationPt,
  };
}




