import type {
  DailyPirForecast,
  ParcelRecord,
  PirLevel,
  SatelliteClearingCorroboration,
  SpringRegrowthPhenologyForecast,
} from '../types/domain.ts';
import { PIR_SCALE } from './pirRules.ts';

export const SENTINEL2_CONTINGENCY_BANNER_PT =
  'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens';

export type SoilMoistureProvenance =
  | 'OPEN_METEO_ECMWF_IFS'
  | 'CONTINGENCIA_HIDROLOGICA_LOCAL';

export interface PirSoilTrendPoint {
  isoDate: string;
  shortDate: string;
  weekdayShort: string;
  isToday: boolean;
  pirLevel: PirLevel;
  pirLabel: string;
  pirColorHex: string;
  soilMoisturePct: number; // Volumetric soil moisture 0-7 cm (%)
  soilMoisture7to28cmPct: number; // Sub-surface root-zone moisture 7-28 cm (%)
  vapourPressureDeficitKpa: number; // Afternoon peak VPD (kPa)
  airHumidityMinPct: number;
  tempMaxC: number;
  windKmh: number;
  precipitationMm: number;
  interventionScore: number; // 0-100 suitability score for safe fuel-break clearing
  interventionVerdict: 'IDEAL' | 'CONDICIONADO' | 'INTERDITO';
  allowedToolSummary: string;
}

export interface SevenDayInterventionSummary {
  points: PirSoilTrendPoint[];
  avgPir7d: number;
  pirDelta7d: number;
  currentSoilMoisturePct: number;
  currentSoilMoisture7to28cmPct: number;
  currentVpdKpa: number;
  soilMoistureDelta7d: number;
  soilDataProvenance: SoilMoistureProvenance;
  soilDataSourceLabelPt: string;
  satelliteDataSourceLabelPt: string;
  bestDay: PirSoilTrendPoint;
  actionHeadline: string;
  actionDetail: string;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function deterministicDaySeed(dico: string, dayOffset: number): number {
  const numericDico = parseInt(dico.replace(/\D/g, '') || '1111', 10);
  const x = Math.sin(numericDico * 17.3 + (dayOffset + 10) * 31.7) * 10000;
  return x - Math.floor(x);
}

export interface LiveOpenMeteoSoilDay {
  isoDate: string;
  soilMoisture0to7cmPct: number;
  soilMoisture7to28cmPct?: number;
  vapourPressureDeficitKpa?: number;
  et0Mm?: number;
  precipitationMm?: number;
  tempMaxC?: number;
  windMaxKmh?: number;
}

export function parseOpenMeteoLandSurfacePayload(rawJson: unknown): LiveOpenMeteoSoilDay[] {
  const payload = (rawJson ?? {}) as {
    daily?: {
      time?: string[];
      et0_fao_evapotranspiration?: number[];
      precipitation_sum?: number[];
      temperature_2m_max?: number[];
      wind_speed_10m_max?: number[];
    };
    hourly?: {
      time?: string[];
      soil_moisture_0_to_7cm?: number[];
      soil_moisture_7_to_28cm?: number[];
      vapour_pressure_deficit?: number[];
    };
  };

  const dailyTimes = Array.isArray(payload.daily?.time) ? payload.daily!.time! : [];
  const hourlyTimes = Array.isArray(payload.hourly?.time) ? payload.hourly!.time! : [];
  const hourlySm0to7 = Array.isArray(payload.hourly?.soil_moisture_0_to_7cm)
    ? payload.hourly!.soil_moisture_0_to_7cm!
    : [];
  const hourlySm7to28 = Array.isArray(payload.hourly?.soil_moisture_7_to_28cm)
    ? payload.hourly!.soil_moisture_7_to_28cm!
    : [];
  const hourlyVpd = Array.isArray(payload.hourly?.vapour_pressure_deficit)
    ? payload.hourly!.vapour_pressure_deficit!
    : [];

  const buckets = new Map<
    string,
    { sm0: number[]; sm7: number[]; vpdMax: number }
  >();

  for (let i = 0; i < hourlyTimes.length; i += 1) {
    const isoDate = String(hourlyTimes[i] || '').slice(0, 10);
    if (!isoDate) continue;
    let bucket = buckets.get(isoDate);
    if (!bucket) {
      bucket = { sm0: [], sm7: [], vpdMax: 0 };
      buckets.set(isoDate, bucket);
    }
    const v0 = Number(hourlySm0to7[i]);
    if (Number.isFinite(v0)) bucket.sm0.push(v0 * 100);
    const v7 = Number(hourlySm7to28[i]);
    if (Number.isFinite(v7)) bucket.sm7.push(v7 * 100);
    const vpd = Number(hourlyVpd[i]);
    if (Number.isFinite(vpd) && vpd > bucket.vpdMax) {
      bucket.vpdMax = vpd;
    }
  }

  const dates = dailyTimes.length > 0 ? dailyTimes : [...buckets.keys()].sort();
  const out: LiveOpenMeteoSoilDay[] = [];

  for (let idx = 0; idx < dates.length; idx += 1) {
    const isoDate = dates[idx];
    const bucket = buckets.get(isoDate);
    if (!bucket || bucket.sm0.length === 0) continue;

    const meanSm0 = bucket.sm0.reduce((a, b) => a + b, 0) / bucket.sm0.length;
    const meanSm7 =
      bucket.sm7.length > 0
        ? bucket.sm7.reduce((a, b) => a + b, 0) / bucket.sm7.length
        : meanSm0 * 1.12;

    out.push({
      isoDate,
      soilMoisture0to7cmPct: Number(clamp(meanSm0, 3, 60).toFixed(1)),
      soilMoisture7to28cmPct: Number(clamp(meanSm7, 4, 62).toFixed(1)),
      vapourPressureDeficitKpa: Number(clamp(bucket.vpdMax || 1.1, 0.1, 7.5).toFixed(2)),
      et0Mm: Number.isFinite(Number(payload.daily?.et0_fao_evapotranspiration?.[idx]))
        ? Number(Number(payload.daily!.et0_fao_evapotranspiration![idx]).toFixed(2))
        : undefined,
      precipitationMm: Number.isFinite(Number(payload.daily?.precipitation_sum?.[idx]))
        ? Number(Number(payload.daily!.precipitation_sum![idx]).toFixed(1))
        : undefined,
      tempMaxC: Number.isFinite(Number(payload.daily?.temperature_2m_max?.[idx]))
        ? Math.round(Number(payload.daily!.temperature_2m_max![idx]))
        : undefined,
      windMaxKmh: Number.isFinite(Number(payload.daily?.wind_speed_10m_max?.[idx]))
        ? Math.round(Number(payload.daily!.wind_speed_10m_max![idx]))
        : undefined,
    });
  }

  return out;
}

export async function fetchOpenMeteoLandSurfaceSeries(params: {
  lat: number;
  lon: number;
  pastDays?: number;
  forecastDays?: number;
  fetchFn?: typeof fetch;
}): Promise<{
  provenance: SoilMoistureProvenance;
  sourceLabelPt: string;
  daily: LiveOpenMeteoSoilDay[];
}> {
  const pastDays = clamp(Math.round(params.pastDays ?? 7), 1, 14);
  const forecastDays = clamp(Math.round(params.forecastDays ?? 2), 1, 7);
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${params.lat.toFixed(4)}&longitude=${params.lon.toFixed(4)}` +
    `&past_days=${pastDays}&forecast_days=${forecastDays}` +
    `&hourly=soil_moisture_0_to_7cm,soil_moisture_7_to_28cm,vapour_pressure_deficit` +
    `&daily=et0_fao_evapotranspiration,precipitation_sum,temperature_2m_max,wind_speed_10m_max` +
    `&timezone=Europe%2FLisbon`;

  try {
    const fetchImpl = params.fetchFn ?? fetch;
    const resp = await fetchImpl(url, { signal: AbortSignal.timeout(6_000) });
    if (resp.ok) {
      const json = await resp.json();
      const daily = parseOpenMeteoLandSurfacePayload(json);
      if (daily.length > 0) {
        return {
          provenance: 'OPEN_METEO_ECMWF_IFS',
          sourceLabelPt: 'Modelo Meteorológico ECMWF/IFS (Open-Meteo Land-Surface · 0–7 cm & 7–28 cm)',
          daily,
        };
      }
    }
  } catch {
    // Graceful fallback to hydrological local contingency
  }

  return {
    provenance: 'CONTINGENCIA_HIDROLOGICA_LOCAL',
    sourceLabelPt: 'Contingência Hidrológica Local (Sem Leitura Satélite Direta)',
    daily: [],
  };
}

/**
 * Builds a deterministic 7-day meteorological risk (PIR 1-5) and volumetric soil moisture (%)
 * series anchored to live Open-Meteo ECMWF/IFS Land-Surface soil moisture (FS2-027) and IPMA RCM,
 * keeping explicit provenance badges between meteorological modeling and Sentinel-2 satellite passes.
 */
export function buildSevenDayPirSoilSeries(
  parcel: ParcelRecord,
  todayForecast?: DailyPirForecast,
  referenceDate: Date = new Date(),
  liveOpenMeteoDaily?: LiveOpenMeteoSoilDay[]
): SevenDayInterventionSummary {
  const latestSat = parcel.ndviHistory[parcel.ndviHistory.length - 1];
  const baseNdmi = latestSat?.ndmi ?? 0.18;
  const slopeDrainagePenalty = Math.min(8, parcel.avgSlopePct * 0.28);
  const anchorSoilMoisture = clamp(
    Math.round(24 + baseNdmi * 52 - slopeDrainagePenalty),
    11,
    46
  );
  const anchorPir: PirLevel = todayForecast?.pirLevel ?? (parcel.hazardLevel >= 4 ? 3 : 2);
  const openMeteoList = Array.isArray(liveOpenMeteoDaily) ? liveOpenMeteoDaily : [];
  const openMeteoByDate = new Map<string, LiveOpenMeteoSoilDay>(
    openMeteoList.map((d) => [d.isoDate, d])
  );
  const hasLiveOpenMeteo = openMeteoList.some((d) => Number.isFinite(d.soilMoisture0to7cmPct));

  const rawPoints: Array<{
    isoDate: string;
    shortDate: string;
    weekdayShort: string;
    isToday: boolean;
    pirLevel: PirLevel;
    tempMaxC: number;
    airHumidityMinPct: number;
    windKmh: number;
    precipitationMm: number;
    soilMoisturePct: number;
    soilMoisture7to28cmPct: number;
    vapourPressureDeficitKpa: number;
  }> = [];

  let rollingMoisture = clamp(anchorSoilMoisture + 5, 12, 48);

  for (let offset = -6; offset <= 0; offset += 1) {
    const d = new Date(referenceDate.getTime() + offset * 86_400_000);
    const isoDate = d.toISOString().slice(0, 10);
    const shortDate = `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;
    const rawWd = d.toLocaleDateString('pt-PT', { weekday: 'short' }).replace('.', '');
    const weekdayShort = rawWd.charAt(0).toUpperCase() + rawWd.slice(1, 3);
    const isToday = offset === 0;

    const seed = deterministicDaySeed(parcel.dico, offset);
    const seed2 = deterministicDaySeed(parcel.id, offset * 2);
    const liveSoilDay = openMeteoByDate.get(isoDate);

    let pirLevel: PirLevel;
    let tempMaxC: number;
    let airHumidityMinPct: number;
    let windKmh: number;
    let precipitationMm: number;

    if (isToday && todayForecast) {
      pirLevel = todayForecast.pirLevel;
      tempMaxC = todayForecast.tempMaxC;
      airHumidityMinPct = todayForecast.humidityMinPct;
      windKmh = todayForecast.windKmh;
      precipitationMm =
        liveSoilDay?.precipitationMm ??
        (pirLevel === 1 && seed > 0.55 ? Number((seed * 4.5).toFixed(1)) : 0);
    } else {
      const wave = Math.round(Math.sin((offset + 6) * 0.95 + seed * 1.6) * 1.35);
      pirLevel = clamp(anchorPir + wave, 1, 5) as PirLevel;
      tempMaxC =
        liveSoilDay?.tempMaxC ?? Math.round(16 + pirLevel * 3.1 + (seed2 - 0.5) * 3);
      airHumidityMinPct = clamp(Math.round(66 - pirLevel * 9.5 + (seed - 0.5) * 6), 14, 82);
      windKmh =
        liveSoilDay?.windMaxKmh ?? Math.max(6, Math.round(8 + pirLevel * 4.6 + (seed2 - 0.4) * 6));
      precipitationMm =
        liveSoilDay?.precipitationMm ??
        (pirLevel <= 2 && seed > 0.48 ? Number(((seed - 0.42) * 11).toFixed(1)) : 0);
    }

    if (liveSoilDay && Number.isFinite(liveSoilDay.soilMoisture0to7cmPct)) {
      rollingMoisture = clamp(Number(liveSoilDay.soilMoisture0to7cmPct.toFixed(1)), 5, 55);
    } else if (isToday) {
      rollingMoisture = anchorSoilMoisture;
    } else {
      const evapLoss = (tempMaxC - 14) * 0.16 + windKmh * 0.05;
      const rainGain = precipitationMm * 1.35;
      rollingMoisture = clamp(
        Number((rollingMoisture - evapLoss + rainGain).toFixed(1)),
        10,
        48
      );
    }

    const soilMoisturePct = Number(rollingMoisture.toFixed(1));
    const soilMoisture7to28cmPct = Number(
      clamp(
        liveSoilDay?.soilMoisture7to28cmPct ?? soilMoisturePct * 1.14 + 1.8,
        6,
        58
      ).toFixed(1)
    );
    const derivedVpd =
      0.6108 *
      Math.exp((17.27 * tempMaxC) / (tempMaxC + 237.3)) *
      (1 - airHumidityMinPct / 100);
    const vapourPressureDeficitKpa = Number(
      clamp(liveSoilDay?.vapourPressureDeficitKpa ?? derivedVpd, 0.15, 6.8).toFixed(2)
    );

    rawPoints.push({
      isoDate,
      shortDate,
      weekdayShort: isToday ? 'Hoje' : weekdayShort,
      isToday,
      pirLevel,
      tempMaxC,
      airHumidityMinPct,
      windKmh,
      precipitationMm,
      soilMoisturePct,
      soilMoisture7to28cmPct,
      vapourPressureDeficitKpa,
    });
  }

  const points: PirSoilTrendPoint[] = rawPoints.map((pt) => {
    const pirMeta = PIR_SCALE[pt.pirLevel];
    const pirScore = (6 - pt.pirLevel) * 15;
    const moistureBonus = clamp((pt.soilMoisturePct - 12) * 0.85, 0, 25);
    const vpdPenalty = pt.vapourPressureDeficitKpa >= 2.6 ? 8 : 0;
    const interventionScore = clamp(Math.round(pirScore + moistureBonus - vpdPenalty), 5, 100);

    let interventionVerdict: 'IDEAL' | 'CONDICIONADO' | 'INTERDITO';
    let allowedToolSummary: string;

    if (pt.pirLevel <= 2 && pt.soilMoisturePct >= 20 && pt.vapourPressureDeficitKpa < 2.4) {
      interventionVerdict = 'IDEAL';
      allowedToolSummary = 'Janela ótima: disco metálico, motosserra e trituração permitidos.';
    } else if (pt.pirLevel <= 3) {
      interventionVerdict = 'CONDICIONADO';
      allowedToolSummary =
        pt.pirLevel === 3
          ? 'Risco Elevado: preferir fio de nylon/polímero antes das 11h00.'
          : 'Solo superficial seco (<20%) ou VPD elevado: vigiar faúlhas em pedras.';
    } else {
      interventionVerdict = 'INTERDITO';
      allowedToolSummary =
        pt.pirLevel === 4
          ? 'Proibido disco metálico: apenas fio de nylon fora das 11h–19h.'
          : 'Risco Máximo (RCM 5): interdição total de maquinaria na faixa.';
    }

    return {
      ...pt,
      pirLabel: pirMeta.designation,
      pirColorHex: pirMeta.colorHex,
      interventionScore,
      interventionVerdict,
      allowedToolSummary,
    };
  });

  const avgPir7d = Number(
    (points.reduce((acc, p) => acc + p.pirLevel, 0) / points.length).toFixed(1)
  );
  const pirDelta7d = points[points.length - 1].pirLevel - points[0].pirLevel;
  const todayPt = points[points.length - 1];
  const currentSoilMoisturePct = todayPt.soilMoisturePct;
  const currentSoilMoisture7to28cmPct = todayPt.soilMoisture7to28cmPct;
  const currentVpdKpa = todayPt.vapourPressureDeficitKpa;
  const soilMoistureDelta7d = Number(
    (currentSoilMoisturePct - points[0].soilMoisturePct).toFixed(1)
  );

  const bestDay = [...points].sort((a, b) => b.interventionScore - a.interventionScore)[0];

  let actionHeadline: string;
  let actionDetail: string;

  if (todayPt.interventionVerdict === 'IDEAL') {
    actionHeadline = `Condições favoráveis hoje (RCM ${todayPt.pirLevel} · Solo 0–7 cm ${todayPt.soilMoisturePct}%)`;
    actionDetail = `Humidade superficial (${todayPt.soilMoisturePct}%), subsuperficial 7–28 cm (${todayPt.soilMoisture7to28cmPct}%) e VPD controlado (${todayPt.vapourPressureDeficitKpa} kPa) permitem limpeza mecânica nas Zonas 1–3 (${parcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²).`;
  } else if (todayPt.pirLevel === 3 || todayPt.pirLevel === 4) {
    actionHeadline = `Intervenção condicionada hoje (RCM ${todayPt.pirLevel} · Solo 0–7 cm ${todayPt.soilMoisturePct}%)`;
    actionDetail =
      soilMoistureDelta7d < 0
        ? `O solo perdeu ${Math.abs(soilMoistureDelta7d).toFixed(1)} p.p. de humidade nos últimos 7 dias (VPD ${todayPt.vapourPressureDeficitKpa} kPa). Utilize exclusivamente cabeça de fio de nylon no período matinal (07h00–11h00).`
        : `Mantenha trabalhos com fio de polímero fora das horas de calor e evite lâminas metálicas devido ao índice RCM ${todayPt.pirLevel}.`;
  } else {
    actionHeadline = `Suspender maquinaria hoje (RCM ${todayPt.pirLevel} · Solo seco ${todayPt.soilMoisturePct}%)`;
    actionDetail = `Índice RCM Máximo combinado com défice de pressão de vapor (${todayPt.vapourPressureDeficitKpa} kPa). Agende equipa credenciada assim que o índice desça para RCM ≤ 3.`;
  }

  const soilDataProvenance: SoilMoistureProvenance = hasLiveOpenMeteo
    ? 'OPEN_METEO_ECMWF_IFS'
    : 'CONTINGENCIA_HIDROLOGICA_LOCAL';

  const soilDataSourceLabelPt = hasLiveOpenMeteo
    ? 'Modelo Meteorológico ECMWF/IFS (Open-Meteo Land-Surface)'
    : 'Contingência Hidrológica Local (Sem Leitura Direta de Satélite)';

  const satelliteDataSourceLabelPt = parcel.satelliteSourceLabel?.trim()
    ? parcel.satelliteSourceLabel
    : latestSat
      ? ` Última Passagem Sentinel-2 L2A (${latestSat.date} · NDMI ${latestSat.ndmi.toFixed(2)})`
      : 'Sem passagem Sentinel-2 L2A associada';

  return {
    points,
    avgPir7d,
    pirDelta7d,
    currentSoilMoisturePct,
    currentSoilMoisture7to28cmPct,
    currentVpdKpa,
    soilMoistureDelta7d,
    soilDataProvenance,
    soilDataSourceLabelPt,
    satelliteDataSourceLabelPt,
    bestDay,
    actionHeadline,
    actionDetail,
  };
}

/**
 * Automatic Sentinel-2 pre/post clearing detector (FS-066):
 * Flags abrupt biomass reduction (`ΔNDVI <= -0.20` between consecutive cloud-free passes)
 * so owners are prompted to emit their Compliance Certificate immediately.
 */
export function detectSentinel2ClearingDrop(
  ndviHistory: ParcelRecord['ndviHistory'],
  options?: { liveCdseConfigured?: boolean }
): {
  clearingDetected: boolean;
  dropDelta: number;
  clearedDate: string | null;
  summaryPt: string;
} {
  if (options?.liveCdseConfigured === false) {
    return {
      clearingDetected: false,
      dropDelta: 0,
      clearedDate: null,
      summaryPt: SENTINEL2_CONTINGENCY_BANNER_PT,
    };
  }
  if (!Array.isArray(ndviHistory) || ndviHistory.length < 2) {
    return {
      clearingDetected: false,
      dropDelta: 0,
      clearedDate: null,
      summaryPt: 'Série multiespectral insuficiente para deteção diferencial de corte.',
    };
  }
  const sorted = [...ndviHistory].sort((a, b) => a.date.localeCompare(b.date));
  let sharpestDrop = 0;
  let clearedDate: string | null = null;
  for (let i = 1; i < sorted.length; i++) {
    const delta = Number((sorted[i].ndvi - sorted[i - 1].ndvi).toFixed(3));
    if (delta < sharpestDrop) {
      sharpestDrop = delta;
      clearedDate = sorted[i].date;
    }
  }
  const clearingDetected = sharpestDrop <= -0.2;
  return {
    clearingDetected,
    dropDelta: sharpestDrop,
    clearedDate: clearingDetected ? clearedDate : null,
    summaryPt: clearingDetected
      ? `Queda abrupta de biomassa detetada em passagem Sentinel-2 (${sharpestDrop.toFixed(2)} NDVI em ${clearedDate}) — limpeza de mato confirmada por satélite.`
      : `Sem corte abrupto recente (ΔNDVI mín. ${sharpestDrop.toFixed(2)} > -0.20).`,
  };
}

/**
 * Sentinel-2 L2A Spectral Clearing Corroboration (`FS2-065`):
 * Detects completed fuel-break clearing by combining an abrupt drop in photosynthetic vigor
 * (`deltaNdviDrop >= 0.18`) with a simultaneous Bare Soil Index rise (`deltaBsiRise >= 0.04`)
 * across consecutive cloud-free Sentinel-2 passes, issuing the "Corroboração Satélite Independente ESA/Copernicus" seal.
 */
export interface Sentinel2SeriesPointLike {
  date: string;
  ndvi: number;
  ndmi: number;
  bsi?: number;
  cloudCoverPct?: number;
  validPixelRatio?: number;
}

export function detectSentinel2ClearingCompletion(
  input: Sentinel2SeriesPointLike[] | { ndviHistory: Sentinel2SeriesPointLike[] },
  options?: {
    minNdviDrop?: number;
    minBsiRise?: number;
    requireTwoConsecutivePasses?: boolean;
    liveCdseConfigured?: boolean;
    source?: 'COPERNICUS_LIVE_L2A' | 'OPEN_CATALOG_METADATA' | 'UNCONFIGURED_CONTINGENCY';
  }
): SatelliteClearingCorroboration {
  const ndviHistory = Array.isArray(input) ? input : input?.ndviHistory;
  const minNdviDrop = options?.minNdviDrop ?? 0.18;
  const minBsiRise = options?.minBsiRise ?? 0.04;
  const source = options?.source;
  const liveCdseConfigured =
    options?.liveCdseConfigured ??
    (source ? source === 'COPERNICUS_LIVE_L2A' : true);

  // Filter out cloud/cirrus/shadow contaminated passes (< 80% valid pixels or > 20% cloud cover)
  const cleanHistory = Array.isArray(ndviHistory)
    ? ndviHistory.filter((pt) => {
        const ratio = pt.validPixelRatio ?? (100 - (pt.cloudCoverPct ?? 0)) / 100;
        return ratio >= 0.8 && (pt.cloudCoverPct ?? 0) <= 20;
      })
    : [];

  if (cleanHistory.length < 2) {
    return {
      corroborated: false,
      twoConsecutivePassesVerified: false,
      liveCdseConfigured,
      source: source ?? (liveCdseConfigured ? 'COPERNICUS_LIVE_L2A' : 'UNCONFIGURED_CONTINGENCY'),
      preClearDateIso: '',
      postClearDateIso: '',
      ndviBefore: 0,
      ndviAfter: 0,
      deltaNdviDrop: 0,
      bsiBefore: 0,
      bsiAfter: 0,
      deltaBsiRise: 0,
      sealLabelPt: liveCdseConfigured
        ? 'Aguarda 2.ª passagem Sentinel-2 L2A sem nuvens (>= 80% píxeis válidos)'
        : 'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens',
      promptNotificationPt: liveCdseConfigured
        ? 'Série Sentinel-2 insuficiente para corroborar desbaste automático (mínimo 2 passagens limpas com >= 80% píxeis válidos).'
        : 'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens',
      contingencyBannerPt: liveCdseConfigured
        ? undefined
        : 'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens',
      copernicusCollectionLabel: 'Copernicus Sentinel-2 L2A (10 m · Bandas B04/B08/B11)',
    };
  }

  const sorted = [...cleanHistory].sort((a, b) => a.date.localeCompare(b.date));
  const inferBsi = (pt: { ndvi: number; ndmi: number; bsi?: number }): number => {
    if (typeof pt.bsi === 'number' && Number.isFinite(pt.bsi)) {
      return Number(pt.bsi.toFixed(3));
    }
    return Number((0.28 - pt.ndvi * 0.42 - pt.ndmi * 0.25).toFixed(3));
  };

  let bestIdx = 1;
  let bestDrop = -Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const drop = Number((sorted[i - 1].ndvi - sorted[i].ndvi).toFixed(3));
    if (drop > bestDrop) {
      bestDrop = drop;
      bestIdx = i;
    }
  }

  const prev = sorted[bestIdx - 1];
  const curr = sorted[bestIdx];
  const nextAfterCurr = sorted[bestIdx + 1];
  const ndviBefore = Number(prev.ndvi.toFixed(3));
  const ndviAfter = Number(curr.ndvi.toFixed(3));
  const deltaNdviDrop = Number(Math.max(0, ndviBefore - ndviAfter).toFixed(3));

  const bsiBefore = inferBsi(prev);
  const bsiAfter = inferBsi(curr);
  const deltaBsiRise = Number((bsiAfter - bsiBefore).toFixed(3));

  const singleTransitionValid = deltaNdviDrop >= minNdviDrop && deltaBsiRise >= minBsiRise;
  const secondPassDrop = nextAfterCurr
    ? Number((ndviBefore - nextAfterCurr.ndvi).toFixed(3))
    : 0;
  const secondPassBsiRise = nextAfterCurr
    ? Number((inferBsi(nextAfterCurr) - bsiBefore).toFixed(3))
    : 0;
  const twoConsecutivePassesVerified = Boolean(
    singleTransitionValid &&
      nextAfterCurr &&
      secondPassDrop >= minNdviDrop &&
      secondPassBsiRise >= minBsiRise
  );

  const strictTwoPassRequired = options?.requireTwoConsecutivePasses === true;
  const corroborated =
    liveCdseConfigured &&
    (strictTwoPassRequired ? twoConsecutivePassesVerified : singleTransitionValid);

  const minValidPixelRatio = Number(
    Math.min(
      ...sorted.map((pt) => pt.validPixelRatio ?? (100 - (pt.cloudCoverPct ?? 0)) / 100)
    ).toFixed(2)
  );

  return {
    corroborated,
    twoConsecutivePassesVerified,
    liveCdseConfigured,
    source: source ?? (liveCdseConfigured ? 'COPERNICUS_LIVE_L2A' : 'UNCONFIGURED_CONTINGENCY'),
    preClearDateIso: prev.date,
    postClearDateIso: curr.date,
    secondConfirmPassDateIso: twoConsecutivePassesVerified ? nextAfterCurr?.date : undefined,
    ndviBefore,
    ndviAfter,
    deltaNdviDrop,
    bsiBefore,
    bsiAfter,
    deltaBsiRise,
    minValidPixelRatio,
    sealLabelPt: !liveCdseConfigured
      ? 'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens'
      : corroborated
        ? 'Corroboração Satélite Independente ESA/Copernicus'
        : strictTwoPassRequired && singleTransitionValid
          ? 'Aguarda 2.ª passagem consecutiva sem nuvens para confirmar limpeza'
          : 'Sem evidência espectral recente de corte completo',
    promptNotificationPt: !liveCdseConfigured
      ? 'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens'
      : corroborated
        ? `Detetámos por satélite Sentinel-2 que o seu terreno foi limpo entre ${prev.date} e ${curr.date} (queda ΔNDVI -${deltaNdviDrop.toFixed(2)} e subida solo mineral ΔBSI +${deltaBsiRise.toFixed(2)}) — emita já o Certificado Anual em 2 cliques!`
        : `Última variação Sentinel-2 (ΔNDVI -${deltaNdviDrop.toFixed(2)} · ΔBSI ${deltaBsiRise >= 0 ? '+' : ''}${deltaBsiRise.toFixed(2)}) abaixo do limiar de corte (-${minNdviDrop.toFixed(2)} NDVI).`,
    contingencyBannerPt: liveCdseConfigured
      ? undefined
      : 'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens',
    copernicusCollectionLabel: 'Copernicus Sentinel-2 L2A (B02/B04/B08/B11 · 10 m)',
  };
}

/**
 * FS3-063: Predictive Spring Shrub Regrowth Estimator ("Quando vai o mato ultrapassar o limite do Anexo I?")
 * Combines winter/spring accumulated precipitation (mm), Growing Degree Days (GDD base 10 °C),
 * and Sentinel-2 NDVI weekly velocity `d(NDVI)/dt` to forecast when understory height will breach
 * Anexo I DL 82/2021 (`20 cm` for eucaliptal/pinhal, `50 cm` for sobreiral/azinhal/folhosas)
 * and pinpoints the optimal single annual cut week.
 */
export function predictSpringRegrowthOptimalCuttingWindow(params: {
  parcel: Pick<
    ParcelRecord,
    'id' | 'municipality' | 'dico' | 'landClass' | 'dominantForestStand' | 'ndviHistory'
  >;
  accumulatedWinterSpringRainMm?: number;
  accumulatedGrowingDegreeDaysC?: number;
  ndviWeeklyVelocityOverride?: number;
  estimatedCurrentShrubHeightCmOverride?: number;
  referenceDate?: Date;
}): SpringRegrowthPhenologyForecast {
  const refDate = params.referenceDate ?? new Date();
  const stand = params.parcel.dominantForestStand ?? 'PINHAL_EUCALIPTAL';
  const anexoIMaxShrubHeightCm =
    stand === 'SOBREIRAL_AZINHAL_MONTADO' || stand === 'FOLHOSAS_AUTOCTONES' ? 50 : 20;

  // Regional winter/spring climatology fallback when live Open-Meteo archive is not passed
  const dicoNum = parseInt(params.parcel.dico.slice(0, 2), 10) || 10;
  const defaultRainMm = dicoNum <= 6 || dicoNum === 16 || dicoNum === 13 ? 460 : dicoNum <= 11 ? 340 : 210;
  const rainMm = Math.max(
    40,
    Math.round(params.accumulatedWinterSpringRainMm ?? defaultRainMm),
  );
  const gddC = Math.max(
    60,
    Math.round(params.accumulatedGrowingDegreeDaysC ?? (dicoNum >= 14 ? 410 : 295)),
  );

  // Derive Sentinel-2 weekly NDVI slope d(NDVI)/dt
  const history = Array.isArray(params.parcel.ndviHistory)
    ? [...params.parcel.ndviHistory].sort((a, b) => a.date.localeCompare(b.date))
    : [];
  let derivedSlope = 0.016;
  let latestNdvi = 0.46;
  if (history.length >= 2) {
    const prev = history[history.length - 2];
    const curr = history[history.length - 1];
    latestNdvi = curr.ndvi;
    const weeks = Math.max(
      0.5,
      (Date.parse(curr.date) - Date.parse(prev.date)) / (7 * 86_400_000) || 2,
    );
    derivedSlope = (curr.ndvi - prev.ndvi) / weeks;
  } else if (history.length === 1) {
    latestNdvi = history[0].ndvi;
  }
  const ndviWeeklyVelocity = Number(
    (params.ndviWeeklyVelocityOverride ?? Math.max(0.004, derivedSlope)).toFixed(4),
  );

  const currentHeightCm = Number(
    Math.max(
      4,
      params.estimatedCurrentShrubHeightCmOverride ??
        Math.round(6 + Math.max(0, latestNdvi - 0.18) * (anexoIMaxShrubHeightCm * 1.45)),
    ).toFixed(1),
  );

  // Weekly shrub elongation rate (cm/week) driven by rain + GDD + photosynthetic velocity
  const rainFactor = Math.min(1.65, Math.max(0.55, rainMm / 320));
  const gddFactor = Math.min(1.6, Math.max(0.6, gddC / 280));
  const spectralBoost = Math.min(1.8, Math.max(0.65, 0.75 + ndviWeeklyVelocity * 28));
  const weeklyGrowthCm = Math.max(0.45, 1.35 * rainFactor * gddFactor * spectralBoost);

  const phenologyVigourClass: SpringRegrowthPhenologyForecast['phenologyVigourClass'] =
    weeklyGrowthCm >= 2.2
      ? 'EXPLOSAO_PRIMAVERIL_ALTA'
      : weeklyGrowthCm >= 1.25
        ? 'REBENTACAO_MODERADA'
        : 'REBENTACAO_LENTA';

  const remainingCm = Math.max(0, anexoIMaxShrubHeightCm - currentHeightCm);
  const daysUntilAnexoIBreach = Math.max(
    0,
    Math.min(180, Math.round((remainingCm / weeklyGrowthCm) * 7)),
  );
  const breachDate = new Date(refDate.getTime() + daysUntilAnexoIBreach * 86_400_000);
  const predictedAnexoIBreachDateIso = breachDate.toISOString().slice(0, 10);

  // Optimal single annual cut window: late enough that soil drying inhibits second flush before summer,
  // yet 12-18 days before either the Anexo I breach or the statutory May 31 / Despacho deadline bottleneck.
  const year = refDate.getUTCFullYear();
  const statutoryTargetMs = Date.UTC(year, 4, 18); // May 18 pre-deadline sweet spot
  const preBreachTargetMs = breachDate.getTime() - 10 * 86_400_000;
  const minFutureMs = refDate.getTime() + 5 * 86_400_000;
  const chosenCenterMs = Math.max(minFutureMs, Math.min(statutoryTargetMs, preBreachTargetMs));

  const winStart = new Date(chosenCenterMs - 3 * 86_400_000);
  const winEnd = new Date(chosenCenterMs + 4 * 86_400_000);
  const optimalSingleCutWindowStartIso = winStart.toISOString().slice(0, 10);
  const optimalSingleCutWindowEndIso = winEnd.toISOString().slice(0, 10);

  const startOfYearMs = Date.UTC(winStart.getUTCFullYear(), 0, 1);
  const isoWeekNum = Math.max(
    1,
    Math.min(52, Math.ceil(((winStart.getTime() - startOfYearMs) / 86_400_000 + 1) / 7)),
  );
  const optimalSingleCutWeekIso = `${winStart.getUTCFullYear()}-W${String(isoWeekNum).padStart(2, '0')}`;

  return {
    parcelId: params.parcel.id,
    municipality: params.parcel.municipality,
    dico: params.parcel.dico,
    computedAtIso: refDate.toISOString(),
    accumulatedWinterSpringRainMm: rainMm,
    accumulatedGrowingDegreeDaysC: gddC,
    ndviWeeklyVelocity,
    estimatedCurrentShrubHeightCm: currentHeightCm,
    anexoIMaxShrubHeightCm,
    predictedAnexoIBreachDateIso,
    daysUntilAnexoIBreach,
    optimalSingleCutWeekIso,
    optimalSingleCutWindowStartIso,
    optimalSingleCutWindowEndIso,
    optimalCutRationalePt: `Janela ótima de corte único anual (${optimalSingleCutWindowStartIso} a ${optimalSingleCutWindowEndIso} · ${optimalSingleCutWeekIso}): maximiza o esgotamento hídrico primaveril para evitar 2.ª rebentação antes do verão, mantendo o sub-bosque abaixo do teto legal de ${anexoIMaxShrubHeightCm} cm do Anexo I.`,
    tooEarlyCutWarningPt: `Cortar já com ${rainMm} mm acumulados e ${gddC} °C·dia (crescimento estimado ${weeklyGrowthCm.toFixed(1)} cm/semana) provocaria rebentação secundária vigorosa, exigindo 2.ª limpeza antes de junho.`,
    tooLateContractorBottleneckWarningPt:
      'Adiar para os últimos 10 dias de maio agrava a escassez de equipas florestais credenciadas (+25% a +40% custo por m²) e o risco de interdição de lâminas metálicas por subida do índice RCM.',
    phenologyVigourClass,
  };
}


