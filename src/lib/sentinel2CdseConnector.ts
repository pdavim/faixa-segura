import type { LatLon, SatelliteObservation } from '../types/domain.ts';
import { UpstreamCircuitBreaker } from './officialAlertsIngestor.ts';
import { safeOutboundFetch } from './urlSafety.ts';

const DEFAULT_CDSE_TOKEN_URL =
  'https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token';
const DEFAULT_CDSE_STATS_URL = 'https://sh.dataspace.copernicus.eu/api/v1/statistics';
const DEFAULT_CDSE_CATALOG_URL =
  'https://catalogue.dataspace.copernicus.eu/resto/api/collections/Sentinel2/search.json';

const ALLOWED_COPERNICUS_HOSTS = ['.copernicus.eu', 'dataspace.copernicus.eu'];
const cdseStatsBreaker = new UpstreamCircuitBreaker('copernicus_cdse_stats', {
  failureThreshold: 3,
  cooldownMs: 60_000,
});

export type Sentinel2DataProvenance =
  | 'SATELITE_SENTINEL2_L2A_CDSE'
  | 'CATALOGO_ABERTO_SENTINEL2'
  | 'SERIE_REFERENCIA_CONTINGENCIA';

export const SENTINEL2_CONTINGENCY_BANNER_PT =
  'Satélite Sentinel-2: A aguardar credenciais CDSE / Passagem sem nuvens';

export interface ParcelSentinel2CdseSummary {
  fetchedAtIso: string;
  provenance: Sentinel2DataProvenance;
  source: 'COPERNICUS_LIVE_L2A' | 'OPEN_CATALOG_METADATA' | 'UNCONFIGURED_CONTINGENCY';
  liveCdseConfigured: boolean;
  provenanceBadgePt: string;
  statusBannerPt: string | null;
  latestDate: string | null;
  latest_ndvi: number;
  latest_ndmi: number;
  bare_soil_index: number;
  latest_nbr: number;
  cloudFreeObservationsCount: number;
  clearingDetected: boolean;
  twoConsecutivePassesVerified: boolean;
  clearingDate: string | null;
  secondConfirmPassDate: string | null;
  ndviDropDelta: number;
  bsiRiseDelta: number;
  observations: SatelliteObservation[];
}

/**
 * Sentinel-2 L2A Statistical API Evalscript (V3):
 * Masks out Cloud Shadow (3), Medium/High Probability Clouds (8, 9), Thin Cirrus (10), and Snow/Ice (11)
 * via Scene Classification Layer (`SCL`) so indices reflect true ground/canopy reflectance.
 */
export const CDSE_SENTINEL2_L2A_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{
      bands: ["B02", "B04", "B08", "B11", "B12", "SCL", "dataMask"],
      units: "REFLECTANCE"
    }],
    output: [
      { id: "indices", bands: 4, sampleType: "FLOAT32" },
      { id: "dataMask", bands: 1 }
    ]
  };
}

function safeRatio(num, den) {
  return Math.abs(den) < 1e-6 ? 0.0 : num / den;
}

function evaluatePixel(samples) {
  const invalidScl = [0, 1, 3, 8, 9, 10, 11];
  const valid = samples.dataMask === 1 && invalidScl.indexOf(samples.SCL) === -1 ? 1 : 0;
  const ndvi = safeRatio(samples.B08 - samples.B04, samples.B08 + samples.B04);
  const ndmi = safeRatio(samples.B08 - samples.B11, samples.B08 + samples.B11);
  const bsi = safeRatio(
    (samples.B11 + samples.B04) - (samples.B08 + samples.B02),
    (samples.B11 + samples.B04) + (samples.B08 + samples.B02)
  );
  const nbr = safeRatio(samples.B08 - samples.B12, samples.B08 + samples.B12);
  return {
    indices: [ndvi, ndmi, bsi, nbr],
    dataMask: [valid]
  };
}`;

let cachedCdseToken: { accessToken: string; expiresAtMs: number } | null = null;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function closeWgs84PolygonRing(vertices: LatLon[]): Array<[number, number]> {
  const cleaned = vertices
    .filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lon))
    .map((v) => [Number(v.lon.toFixed(6)), Number(v.lat.toFixed(6))] as [number, number]);

  if (cleaned.length < 3) {
    return [
      [-9.4312, 38.7984],
      [-9.4302, 38.7984],
      [-9.4302, 38.7992],
      [-9.4312, 38.7992],
      [-9.4312, 38.7984],
    ];
  }

  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    cleaned.push([first[0], first[1]]);
  }
  return cleaned;
}

export function buildCdseStatisticalApiRequestBody(params: {
  vertices: LatLon[];
  fromIsoDate: string;
  toIsoDate: string;
  aggregationDays?: number;
}): Record<string, unknown> {
  const ring = closeWgs84PolygonRing(params.vertices);
  const days = Math.max(1, Math.min(30, Math.round(params.aggregationDays ?? 5)));
  const fromIso = params.fromIsoDate.includes('T')
    ? params.fromIsoDate
    : `${params.fromIsoDate.slice(0, 10)}T00:00:00Z`;
  const toIso = params.toIsoDate.includes('T')
    ? params.toIsoDate
    : `${params.toIsoDate.slice(0, 10)}T23:59:59Z`;

  return {
    input: {
      bounds: {
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
        properties: {
          crs: 'http://www.opengis.net/def/crs/OGC/1.3/CRS84',
        },
      },
      data: [
        {
          type: 'sentinel-2-l2a',
          dataFilter: {
            maxCloudCoverage: 40,
            mosaickingOrder: 'leastCC',
          },
        },
      ],
    },
    aggregation: {
      timeRange: {
        from: fromIso,
        to: toIso,
      },
      aggregationInterval: {
        of: `P${days}D`,
      },
      evalscript: CDSE_SENTINEL2_L2A_EVALSCRIPT,
      resx: 0.0001,
      resy: 0.0001,
    },
    calculations: {
      default: {},
    },
  };
}

interface CdseBandStat {
  stats?: {
    mean?: number;
    sampleCount?: number;
    noDataCount?: number;
  };
}

interface CdseIntervalItem {
  interval?: {
    from?: string;
    to?: string;
  };
  outputs?: {
    indices?: {
      bands?: {
        B0?: CdseBandStat;
        B1?: CdseBandStat;
        B2?: CdseBandStat;
        B3?: CdseBandStat;
      };
    };
  };
}

export function parseCdseStatisticalApiResponse(rawPayload: unknown): SatelliteObservation[] {
  const rows = Array.isArray((rawPayload as { data?: unknown[] })?.data)
    ? ((rawPayload as { data: CdseIntervalItem[] }).data ?? [])
    : [];

  const parsed: SatelliteObservation[] = [];
  for (const item of rows) {
    const dateStr = (item.interval?.to || item.interval?.from || '').slice(0, 10);
    const bands = item.outputs?.indices?.bands;
    if (!dateStr || !bands) continue;

    const sampleCount = Number(bands.B0?.stats?.sampleCount ?? 0);
    const noDataCount = Number(bands.B0?.stats?.noDataCount ?? 0);
    const validCount = Math.max(0, sampleCount - noDataCount);
    const validPixelRatio =
      sampleCount > 0 ? Number((validCount / sampleCount).toFixed(4)) : 1.0;

    // FS3-017: Reject passes with < 80% valid pixels (cirrus SCL=10, cloud shadow SCL=3, topographic shadow)
    if (sampleCount > 0 && validPixelRatio < 0.8) {
      continue;
    }

    const ndviRaw = Number(bands.B0?.stats?.mean);
    const ndmiRaw = Number(bands.B1?.stats?.mean);
    const bsiRaw = Number(bands.B2?.stats?.mean);
    const nbrRaw = Number(bands.B3?.stats?.mean);
    if (!Number.isFinite(ndviRaw) || !Number.isFinite(ndmiRaw)) continue;

    const cloudCoverPct =
      sampleCount > 0 ? clamp(Math.round((noDataCount / sampleCount) * 100), 0, 100) : 0;

    parsed.push({
      date: dateStr,
      ndvi: Number(clamp(ndviRaw, -1, 1).toFixed(3)),
      ndmi: Number(clamp(ndmiRaw, -1, 1).toFixed(3)),
      bsi: Number.isFinite(bsiRaw) ? Number(clamp(bsiRaw, -1, 1).toFixed(3)) : undefined,
      nbr: Number.isFinite(nbrRaw) ? Number(clamp(nbrRaw, -1, 1).toFixed(3)) : undefined,
      cloudCoverPct,
      validPixelRatio,
    });
  }

  return parsed.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * FS3-017 — Strict 2-Pass Sentinel-2 Clearing Evaluator:
 * Prevents single-pass cirrus or winter topographic shadow false-positives (`ΔNDVI` dip)
 * by requiring `ΔNDVI <= -0.18` AND rising Bare Soil Index (`ΔBSI >= +0.04`) sustained across
 * **two consecutive cloud-free passes** (`validPixelRatio >= 0.80` / `cloudCoverPct <= 20`).
 */
export function evaluateTwoPassSentinel2Clearing(observations: SatelliteObservation[]): {
  twoPassConfirmed: boolean;
  firstClearDate: string | null;
  secondConfirmDate: string | null;
  ndviDropDelta: number;
  bsiRiseDelta: number;
} {
  const cleanPasses = [...observations]
    .filter((obs) => {
      const ratio = obs.validPixelRatio ?? (100 - (obs.cloudCoverPct ?? 0)) / 100;
      return ratio >= 0.8 && (obs.cloudCoverPct ?? 0) <= 20;
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const inferBsi = (obs: SatelliteObservation) =>
    obs.bsi ?? clamp(0.22 - obs.ndvi * 0.48 - obs.ndmi * 0.22, -0.6, 0.7);

  let bestDrop = 0;
  let bestBsiRise = 0;
  let firstClearDate: string | null = null;
  let secondConfirmDate: string | null = null;
  let twoPassConfirmed = false;

  for (let i = 0; i + 2 < cleanPasses.length; i++) {
    const pre = cleanPasses[i];
    const pass1 = cleanPasses[i + 1];
    const pass2 = cleanPasses[i + 2];

    const dNdvi1 = Number((pass1.ndvi - pre.ndvi).toFixed(3));
    const dNdvi2 = Number((pass2.ndvi - pre.ndvi).toFixed(3));
    const dBsi1 = Number((inferBsi(pass1) - inferBsi(pre)).toFixed(3));
    const dBsi2 = Number((inferBsi(pass2) - inferBsi(pre)).toFixed(3));

    if (dNdvi1 <= -0.18 && dNdvi2 <= -0.18 && dBsi1 >= 0.04 && dBsi2 >= 0.04) {
      twoPassConfirmed = true;
      bestDrop = Math.min(dNdvi1, dNdvi2);
      bestBsiRise = Math.max(dBsi1, dBsi2);
      firstClearDate = pass1.date;
      secondConfirmDate = pass2.date;
    } else if (dNdvi1 < bestDrop) {
      bestDrop = dNdvi1;
      bestBsiRise = dBsi1;
    }
  }

  if (!twoPassConfirmed && cleanPasses.length === 2) {
    bestDrop = Number((cleanPasses[1].ndvi - cleanPasses[0].ndvi).toFixed(3));
    bestBsiRise = Number((inferBsi(cleanPasses[1]) - inferBsi(cleanPasses[0])).toFixed(3));
  }

  return {
    twoPassConfirmed,
    firstClearDate,
    secondConfirmDate,
    ndviDropDelta: bestDrop,
    bsiRiseDelta: bestBsiRise,
  };
}

export function summarizeSentinel2IndexSeries(
  observations: SatelliteObservation[],
  provenance: Sentinel2DataProvenance,
): ParcelSentinel2CdseSummary {
  const sorted = [...observations].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted[sorted.length - 1];
  const latest_ndvi = Number((latest?.ndvi ?? 0.42).toFixed(3));
  const latest_ndmi = Number((latest?.ndmi ?? 0.16).toFixed(3));
  const fallbackBsi = Number(clamp(0.22 - latest_ndvi * 0.48 - latest_ndmi * 0.22, -0.6, 0.7).toFixed(3));
  const fallbackNbr = Number(clamp(latest_ndvi * 0.78 + latest_ndmi * 0.25, -0.6, 0.85).toFixed(3));
  const bare_soil_index = Number((latest?.bsi ?? fallbackBsi).toFixed(3));
  const latest_nbr = Number((latest?.nbr ?? fallbackNbr).toFixed(3));

  const twoPassEval = evaluateTwoPassSentinel2Clearing(sorted);
  const source: ParcelSentinel2CdseSummary['source'] =
    provenance === 'SATELITE_SENTINEL2_L2A_CDSE'
      ? 'COPERNICUS_LIVE_L2A'
      : provenance === 'CATALOGO_ABERTO_SENTINEL2'
        ? 'OPEN_CATALOG_METADATA'
        : 'UNCONFIGURED_CONTINGENCY';
  const liveCdseConfigured = source === 'COPERNICUS_LIVE_L2A';

  // FS3-030: Never emit automatic "terreno limpo" notifications when CDSE credentials are absent!
  const clearingDetected = liveCdseConfigured && twoPassEval.twoPassConfirmed;
  const statusBannerPt = liveCdseConfigured ? null : SENTINEL2_CONTINGENCY_BANNER_PT;

  const provenanceBadgePt =
    provenance === 'SATELITE_SENTINEL2_L2A_CDSE'
      ? 'Satélite Sentinel-2 L2A (Copernicus CDSE Statistical API · 10 m · >= 80% píxeis válidos)'
      : SENTINEL2_CONTINGENCY_BANNER_PT;

  return {
    fetchedAtIso: new Date().toISOString(),
    provenance,
    source,
    liveCdseConfigured,
    provenanceBadgePt,
    statusBannerPt,
    latestDate: latest?.date ?? null,
    latest_ndvi,
    latest_ndmi,
    bare_soil_index,
    latest_nbr,
    cloudFreeObservationsCount: sorted.length,
    clearingDetected,
    twoConsecutivePassesVerified: twoPassEval.twoPassConfirmed,
    clearingDate: clearingDetected ? twoPassEval.firstClearDate : null,
    secondConfirmPassDate: clearingDetected ? twoPassEval.secondConfirmDate : null,
    ndviDropDelta: twoPassEval.ndviDropDelta,
    bsiRiseDelta: twoPassEval.bsiRiseDelta,
    observations: sorted,
  };
}

export async function acquireCdseAccessToken(options?: {
  clientId?: string;
  clientSecret?: string;
  tokenUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<string | null> {
  const clientId = (
    options?.clientId ??
    process.env.CDSE_CLIENT_ID ??
    process.env.COPERNICUS_CLIENT_ID ??
    ''
  ).trim();
  const clientSecret = (
    options?.clientSecret ??
    process.env.CDSE_CLIENT_SECRET ??
    process.env.COPERNICUS_CLIENT_SECRET ??
    ''
  ).trim();

  if (!clientId || !clientSecret) {
    return null;
  }

  const now = Date.now();
  if (cachedCdseToken && cachedCdseToken.expiresAtMs > now + 30_000 && !options?.fetchFn) {
    return cachedCdseToken.accessToken;
  }

  const tokenUrl = (
    options?.tokenUrl ??
    process.env.COPERNICUS_TOKEN_URL ??
    DEFAULT_CDSE_TOKEN_URL
  ).trim();

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  }).toString();

  const fetchImpl = options?.fetchFn;
  const resp = fetchImpl
    ? await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(8_000),
      })
    : await safeOutboundFetch(
        tokenUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          timeoutMs: 8_000,
        },
        { allowedHostSuffixes: ALLOWED_COPERNICUS_HOSTS },
      );

  if (!resp.ok) {
    return null;
  }
  const tokenJson = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!tokenJson.access_token) {
    return null;
  }

  if (!options?.fetchFn) {
    cachedCdseToken = {
      accessToken: tokenJson.access_token,
      expiresAtMs: now + Math.max(60, Number(tokenJson.expires_in ?? 600)) * 1000,
    };
  }
  return tokenJson.access_token;
}

export async function fetchParcelSentinel2CdseSummary(params: {
  vertices: LatLon[];
  fallbackObservations?: SatelliteObservation[];
  lookbackDays?: number;
  clientId?: string;
  clientSecret?: string;
  fetchFn?: typeof fetch;
}): Promise<ParcelSentinel2CdseSummary> {
  const breaker = cdseStatsBreaker;
  const toDate = new Date();
  const lookback = Math.max(15, Math.min(180, params.lookbackDays ?? 60));
  const fromDate = new Date(toDate.getTime() - lookback * 86_400_000);

  if (breaker.canAttemptRequest()) {
    try {
      const accessToken = await acquireCdseAccessToken({
        clientId: params.clientId,
        clientSecret: params.clientSecret,
        fetchFn: params.fetchFn,
      });

      if (accessToken) {
        const statsUrl = (process.env.COPERNICUS_STATS_URL || DEFAULT_CDSE_STATS_URL).trim();
        const requestBody = buildCdseStatisticalApiRequestBody({
          vertices: params.vertices,
          fromIsoDate: fromDate.toISOString(),
          toIsoDate: toDate.toISOString(),
          aggregationDays: 5,
        });

        const statsResp = params.fetchFn
          ? await params.fetchFn(statsUrl, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              body: JSON.stringify(requestBody),
              signal: AbortSignal.timeout(10_000),
            })
          : await safeOutboundFetch(
              statsUrl,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
                },
                body: JSON.stringify(requestBody),
                timeoutMs: 10_000,
              },
              { allowedHostSuffixes: ALLOWED_COPERNICUS_HOSTS },
            );

        if (statsResp.ok) {
          const json = await statsResp.json();
          const observations = parseCdseStatisticalApiResponse(json);
          if (observations.length > 0) {
            breaker.recordSuccess();
            return summarizeSentinel2IndexSeries(observations, 'SATELITE_SENTINEL2_L2A_CDSE');
          }
        } else {
          breaker.recordFailure();
        }
      } else {
        // Without OAuth2 client credentials, check Open Resto Catalog for real Sentinel-2 pass dates & cloud cover
        const ring = closeWgs84PolygonRing(params.vertices);
        const centerLon = ring[0][0];
        const centerLat = ring[0][1];
        const catalogBase = (process.env.COPERNICUS_CATALOG_URL || DEFAULT_CDSE_CATALOG_URL).trim();
        const catalogUrl = `${catalogBase}?point=${centerLon},${centerLat}&cloudCover=[0,35]&maxRecords=5&sortParam=startDate&sortOrder=descending`;
        const catResp = params.fetchFn
          ? await params.fetchFn(catalogUrl, { signal: AbortSignal.timeout(6_500) })
          : await safeOutboundFetch(
              catalogUrl,
              { timeoutMs: 6_500 },
              { allowedHostSuffixes: ALLOWED_COPERNICUS_HOSTS },
            );
        if (catResp.ok) {
          const catJson = (await catResp.json()) as {
            features?: Array<{
              properties?: { startDate?: string; cloudCover?: number };
            }>;
          };
          const feats = Array.isArray(catJson.features) ? catJson.features : [];
          if (feats.length > 0 && params.fallbackObservations?.length) {
            breaker.recordSuccess();
            const merged = params.fallbackObservations.map((obs, idx) => {
              const matchedFeat = feats[feats.length - 1 - idx] || feats[0];
              const passDate = matchedFeat?.properties?.startDate?.slice(0, 10) || obs.date;
              const cc = Number(matchedFeat?.properties?.cloudCover ?? obs.cloudCoverPct);
              return {
                ...obs,
                date: passDate,
                cloudCoverPct: Number.isFinite(cc) ? Math.round(cc) : obs.cloudCoverPct,
              };
            });
            return summarizeSentinel2IndexSeries(merged, 'CATALOGO_ABERTO_SENTINEL2');
          }
        }
      }
    } catch {
      breaker.recordFailure();
    }
  }

  return summarizeSentinel2IndexSeries(
    params.fallbackObservations ?? [],
    'SERIE_REFERENCIA_CONTINGENCIA',
  );
}

/**
 * FS3-058 & FS3-063: Derives weekly Sentinel-2 NDVI regrowth slope (`d(NDVI)/dt`)
 * and post-fire differenced Normalized Burn Ratio (`dNBR`) estimate from cloud-filtered L2A passes.
 */
export function computeSentinel2RegrowthVelocityAndDnbr(
  observations: Array<{
    date: string;
    ndvi: number;
    ndmi?: number;
    nbr?: number;
    cloudCoverPct?: number;
  }>,
): {
  ndviWeeklyVelocity: number;
  latestNdvi: number;
  estimatedDnbr: number;
  burnDetectedAbove027: boolean;
  validPassesCount: number;
} {
  const clean = Array.isArray(observations)
    ? observations
        .filter((o) => Number.isFinite(o.ndvi) && (o.cloudCoverPct ?? 0) <= 25)
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  if (clean.length === 0) {
    return {
      ndviWeeklyVelocity: 0.014,
      latestNdvi: 0.42,
      estimatedDnbr: 0.06,
      burnDetectedAbove027: false,
      validPassesCount: 0,
    };
  }

  const latest = clean[clean.length - 1];
  const inferNbr = (pt: { ndvi: number; ndmi?: number; nbr?: number }): number => {
    if (typeof pt.nbr === 'number' && Number.isFinite(pt.nbr)) return pt.nbr;
    const ndmi = typeof pt.ndmi === 'number' && Number.isFinite(pt.ndmi) ? pt.ndmi : pt.ndvi * 0.55;
    return Number((0.62 * pt.ndvi + 0.38 * ndmi).toFixed(3));
  };

  let ndviWeeklyVelocity = 0.012;
  let maxDnbr = 0;

  if (clean.length >= 2) {
    const prev = clean[clean.length - 2];
    const t1 = Date.parse(prev.date);
    const t2 = Date.parse(latest.date);
    const weeks = Number.isFinite(t1) && Number.isFinite(t2)
      ? Math.max(0.5, (t2 - t1) / (7 * 86_400_000))
      : 2;
    ndviWeeklyVelocity = Number(((latest.ndvi - prev.ndvi) / weeks).toFixed(4));

    let peakPreBurnNbr = inferNbr(clean[0]);
    for (let i = 0; i < clean.length; i += 1) {
      const nbr = inferNbr(clean[i]);
      if (nbr > peakPreBurnNbr) peakPreBurnNbr = nbr;
      const dropDnbr = Number(Math.max(0, peakPreBurnNbr - nbr).toFixed(3));
      if (dropDnbr > maxDnbr) maxDnbr = dropDnbr;
    }
  } else if (latest.ndvi < 0.16) {
    maxDnbr = Number((0.44 - latest.ndvi * 0.9).toFixed(3));
  }

  return {
    ndviWeeklyVelocity,
    latestNdvi: Number(latest.ndvi.toFixed(3)),
    estimatedDnbr: maxDnbr,
    burnDetectedAbove027: maxDnbr > 0.27,
    validPassesCount: clean.length,
  };
}

