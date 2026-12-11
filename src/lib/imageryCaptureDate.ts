import type { DgtOrthoFlightMetadata } from '../types/domain.ts';
import type { MapTileStyle } from './offlineTileCache.ts';

export interface EsriWorldImageryCitationMetadata {
  captureDateIso: string | null;
  captureDatePt: string | null;
  captureMonthYearPt: string | null;
  resolutionCm: number | null;
  sensorLabel: string | null;
  providerLabel: string;
  releaseName: string | null;
  layerName: string | null;
  sourceMode: 'LIVE_ESRI_WORLD_IMAGERY_IDENTIFY' | 'UNAVAILABLE';
}

export interface VisibleMapImageryDateSummary {
  captureDateIso: string | null;
  displayDatePt: string;
  detailTextPt: string;
  sourceNamePt: string;
  resolutionCm: number | null;
  isExactCaptureDate: boolean;
}

const MONTHS_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

export function formatIsoDateToPt(isoDate: string | null | undefined): {
  datePt: string | null;
  monthYearPt: string | null;
} {
  if (!isoDate) return { datePt: null, monthYearPt: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return { datePt: null, monthYearPt: null };
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31 || year < 1990 || year > 2100) {
    return { datePt: null, monthYearPt: null };
  }
  const dd = String(day).padStart(2, '0');
  const mm = String(monthIdx + 1).padStart(2, '0');
  return {
    datePt: `${dd}/${mm}/${year}`,
    monthYearPt: `${MONTHS_PT[monthIdx]}/${year}`,
  };
}

function parseEsriDateToIso(rawYyyymmdd?: string, rawSrcDate2?: string): string | null {
  const compact = (rawYyyymmdd ?? '').trim();
  if (/^\d{8}$/.test(compact)) {
    const yyyy = compact.slice(0, 4);
    const mm = compact.slice(4, 6);
    const dd = compact.slice(6, 8);
    const iso = `${yyyy}-${mm}-${dd}`;
    if (formatIsoDateToPt(iso).datePt) return iso;
  }

  const slash = (rawSrcDate2 ?? '').trim();
  // Esri SRC_DATE2 is typically M/D/YYYY (US format)
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(slash);
  if (usMatch) {
    const mm = usMatch[1].padStart(2, '0');
    const dd = usMatch[2].padStart(2, '0');
    const yyyy = usMatch[3];
    const iso = `${yyyy}-${mm}-${dd}`;
    if (formatIsoDateToPt(iso).datePt) return iso;
  }

  return null;
}

function cleanEsriAttr(val: unknown): string {
  if (typeof val !== 'string' && typeof val !== 'number') return '';
  const trimmed = String(val).trim();
  return trimmed.toLowerCase() === 'null' ? '' : trimmed;
}

export function buildEsriWorldImageryIdentifyUrl(params: {
  lat: number;
  lon: number;
  zoom?: number;
}): string {
  const lat = Number(params.lat.toFixed(6));
  const lon = Number(params.lon.toFixed(6));
  const zoom = Math.max(8, Math.min(19, Math.round(params.zoom ?? 18)));
  const spanDeg = Math.max(0.0005, Math.min(0.2, 360 / Math.pow(2, zoom + 2)));
  const minLon = (lon - spanDeg).toFixed(6);
  const minLat = (lat - spanDeg).toFixed(6);
  const maxLon = (lon + spanDeg).toFixed(6);
  const maxLat = (lat + spanDeg).toFixed(6);

  return (
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/identify` +
    `?f=json&geometry=${lon},${lat}&geometryType=esriGeometryPoint&sr=4326` +
    `&layers=all&tolerance=1&mapExtent=${minLon},${minLat},${maxLon},${maxLat}` +
    `&imageDisplay=512,512,96&returnGeometry=false`
  );
}

export function parseEsriWorldImageryIdentifyPayload(
  rawJson: unknown,
  zoom = 18
): EsriWorldImageryCitationMetadata {
  const results =
    rawJson && typeof rawJson === 'object' && Array.isArray((rawJson as { results?: unknown[] }).results)
      ? ((rawJson as { results: Array<Record<string, unknown>> }).results ?? [])
      : [];

  interface Candidate {
    iso: string;
    resM: number;
    zoomMatch: boolean;
    drawOrder: number;
    sensor: string;
    source: string;
    sourceInfo: string;
    releaseName: string;
    layerName: string;
  }

  const candidates: Candidate[] = [];
  for (const row of results) {
    const attrs =
      row && typeof row.attributes === 'object' && row.attributes !== null
        ? (row.attributes as Record<string, unknown>)
        : null;
    if (!attrs) continue;

    const iso = parseEsriDateToIso(
      cleanEsriAttr(attrs['DATE (YYYYMMDD)'] ?? attrs['SRC_DATE']),
      cleanEsriAttr(attrs['SRC_DATE2'])
    );
    if (!iso) continue;

    const resRaw = Number(cleanEsriAttr(attrs['RESOLUTION (M)'] ?? attrs['SRC_RES']));
    const resM = Number.isFinite(resRaw) && resRaw > 0 ? resRaw : 1.0;
    const minLvl = Number(cleanEsriAttr(attrs['MinMapLevel']));
    const maxLvl = Number(cleanEsriAttr(attrs['MaxMapLevel']));
    const zoomMatch =
      Number.isFinite(minLvl) && Number.isFinite(maxLvl)
        ? zoom >= minLvl && zoom <= maxLvl
        : true;
    const drawOrder = Number(cleanEsriAttr(attrs['DrawOrder'])) || 0;

    candidates.push({
      iso,
      resM,
      zoomMatch,
      drawOrder,
      sensor: cleanEsriAttr(attrs['DESCRIPTION'] ?? attrs['SRC_DESC']),
      source: cleanEsriAttr(attrs['SOURCE']),
      sourceInfo: cleanEsriAttr(attrs['SOURCE_INFO'] ?? attrs['NICE_NAME']),
      releaseName: cleanEsriAttr(attrs['ReleaseName']),
      layerName: cleanEsriAttr(row.layerName),
    });
  }

  if (candidates.length === 0) {
    return {
      captureDateIso: null,
      captureDatePt: null,
      captureMonthYearPt: null,
      resolutionCm: null,
      sensorLabel: null,
      providerLabel: 'Esri World Imagery',
      releaseName: null,
      layerName: null,
      sourceMode: 'UNAVAILABLE',
    };
  }

  // Prefer zoom-matching highest-resolution (smallest resM), then highest drawOrder, then newest date
  candidates.sort((a, b) => {
    if (a.zoomMatch !== b.zoomMatch) return a.zoomMatch ? -1 : 1;
    if (Math.abs(a.resM - b.resM) > 0.01) return a.resM - b.resM;
    if (a.drawOrder !== b.drawOrder) return b.drawOrder - a.drawOrder;
    return b.iso.localeCompare(a.iso);
  });

  const best = candidates[0];
  const { datePt, monthYearPt } = formatIsoDateToPt(best.iso);
  const resolutionCm = Math.round(best.resM * 100);
  const providerParts = [best.source, best.sourceInfo].filter(Boolean);
  const providerLabel =
    providerParts.length > 0 ? `${providerParts.join(' · ')} (Esri)` : 'Esri World Imagery';

  return {
    captureDateIso: best.iso,
    captureDatePt: datePt,
    captureMonthYearPt: monthYearPt,
    resolutionCm: resolutionCm > 0 ? resolutionCm : null,
    sensorLabel: best.sensor || null,
    providerLabel,
    releaseName: best.releaseName || null,
    layerName: best.layerName || null,
    sourceMode: 'LIVE_ESRI_WORLD_IMAGERY_IDENTIFY',
  };
}

export function resolveVisibleMapImageryDateSummary(params: {
  baseMapStyle: MapTileStyle;
  esriMetadata: EsriWorldImageryCitationMetadata | null;
  orthoFlightInfo: DgtOrthoFlightMetadata | null;
  mapboxStatus?: { mapboxConfigured: boolean; mapboxHealthy: boolean } | null;
  isLoadingEsriDate?: boolean;
}): VisibleMapImageryDateSummary {
  const { baseMapStyle, esriMetadata, orthoFlightInfo, mapboxStatus, isLoadingEsriDate } = params;

  if (baseMapStyle === 'VECTOR') {
    return {
      captureDateIso: null,
      displayDatePt: 'Vetorial / Topográfico',
      detailTextPt: 'Sem fotografia aérea (OSM / Esri Topo)',
      sourceNamePt: 'Cartografia Vetorial',
      resolutionCm: null,
      isExactCaptureDate: false,
    };
  }

  if (baseMapStyle === 'DGT_ORTOSAT_30CM') {
    const info =
      orthoFlightInfo?.collectionId === 'DGT_ORTOSAT_30CM' ? orthoFlightInfo : null;
    const formatted = formatIsoDateToPt(info?.flightDateIso);
    const displayDate = formatted.datePt ?? info?.flightMonthYearPt ?? 'A consultar DGT…';
    return {
      captureDateIso: info?.flightDateIso ?? null,
      displayDatePt: displayDate,
      detailTextPt: `OrtoSat DGT · ${info?.gsdCm ?? 30} cm`,
      sourceNamePt: 'DGT OrtoSat 30 cm',
      resolutionCm: info?.gsdCm ?? 30,
      isExactCaptureDate: Boolean(formatted.datePt || info?.flightMonthYearPt),
    };
  }

  if (baseMapStyle === 'DGT_ORTOS_25CM_RGB' || baseMapStyle === 'DGT_ORTOS_25CM_NIR') {
    const info =
      orthoFlightInfo && orthoFlightInfo.collectionId !== 'DGT_ORTOSAT_30CM'
        ? orthoFlightInfo
        : null;
    const formatted = formatIsoDateToPt(info?.flightDateIso);
    const displayDate = formatted.datePt ?? info?.flightMonthYearPt ?? 'Agosto/2023';
    const bandLabel = baseMapStyle === 'DGT_ORTOS_25CM_NIR' ? 'DGT NIR 25 cm' : 'Ortofoto DGT 25 cm';
    return {
      captureDateIso: info?.flightDateIso ?? null,
      displayDatePt: displayDate,
      detailTextPt: `${bandLabel}${info?.blockCode ? ` · ${info.blockCode}` : ''}`,
      sourceNamePt: bandLabel,
      resolutionCm: info?.gsdCm ?? 25,
      isExactCaptureDate: Boolean(formatted.datePt || info?.flightMonthYearPt),
    };
  }

  // ORTHOPHOTO (Mapbox Satellite HD primary or Esri World Imagery free mosaic)
  const isMapboxActive = Boolean(mapboxStatus?.mapboxConfigured && mapboxStatus?.mapboxHealthy);

  if (esriMetadata?.captureDatePt) {
    const resStr = esriMetadata.resolutionCm ? `${esriMetadata.resolutionCm} cm` : '30 cm';
    const sensorStr = esriMetadata.sensorLabel ? ` · ${esriMetadata.sensorLabel}` : '';
    if (isMapboxActive) {
      return {
        captureDateIso: esriMetadata.captureDateIso,
        displayDatePt: `Ref. ${esriMetadata.captureDatePt}`,
        detailTextPt: `Mapbox HD @2x · ${resStr}${sensorStr}`,
        sourceNamePt: 'Mapbox Satellite HD',
        resolutionCm: esriMetadata.resolutionCm ?? 30,
        isExactCaptureDate: true,
      };
    }
    return {
      captureDateIso: esriMetadata.captureDateIso,
      displayDatePt: esriMetadata.captureDatePt,
      detailTextPt: `${esriMetadata.providerLabel} · ${resStr}${sensorStr}`,
      sourceNamePt: esriMetadata.providerLabel,
      resolutionCm: esriMetadata.resolutionCm ?? 30,
      isExactCaptureDate: true,
    };
  }

  if (isLoadingEsriDate) {
    return {
      captureDateIso: null,
      displayDatePt: 'A consultar data…',
      detailTextPt: isMapboxActive ? 'Mapbox Satellite HD @2x' : 'Satélite Global (Maxar / Esri)',
      sourceNamePt: isMapboxActive ? 'Mapbox Satellite HD' : 'Esri World Imagery',
      resolutionCm: 30,
      isExactCaptureDate: false,
    };
  }

  return {
    captureDateIso: null,
    displayDatePt: isMapboxActive ? 'Mosaico Mapbox HD' : 'Mosaico Satélite Global',
    detailTextPt: 'Data exata indisponível offline',
    sourceNamePt: isMapboxActive ? 'Mapbox Satellite HD' : 'Esri World Imagery',
    resolutionCm: 30,
    isExactCaptureDate: false,
  };
}
