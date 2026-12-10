/**
 * Server-Side Mapbox Satellite HD (@2x Retina, 30 cm Maxar) Adapter & Free Fallback Helpers.
 * Keeps `MAPBOX_ACCESS_TOKEN` strictly on the backend, enforces strict style-slug allowlisting
 * and `api.mapbox.com` host confinement, and provides token-redaction helpers so credentials
 * never leak to browser URLs, response headers, or server logs.
 */

export const DEFAULT_MAPBOX_SATELLITE_STYLE_ID = 'mapbox/satellite-v9';

const SAFE_MAPBOX_STYLE_SLUG_RE = /^[a-zA-Z0-9_-]{1,64}\/[a-zA-Z0-9_-]{1,64}$/;
const VALID_MAPBOX_TOKEN_RE = /^(?:pk|sk)\.[A-Za-z0-9._-]{20,512}$/;

export interface SatelliteProviderStatusSummary {
  mapboxConfigured: boolean;
  mapboxHealthy: boolean;
  styleId: string;
  activePrimaryProvider: 'MAPBOX_SATELLITE_HD_2X' | 'ESRI_WORLD_IMAGERY_FREE';
  fallbackProviders: readonly ['DGT_ORTOSAT_30CM_FREE', 'ESRI_WORLD_IMAGERY_FREE'];
  maxNativeZoom: 19 | 18;
  proxyTileTemplate: string;
}

export function sanitizeMapboxStyleId(rawStyleId?: string | null): string {
  const trimmed = String(rawStyleId ?? '').trim();
  if (!trimmed) return DEFAULT_MAPBOX_SATELLITE_STYLE_ID;
  return SAFE_MAPBOX_STYLE_SLUG_RE.test(trimmed) ? trimmed : DEFAULT_MAPBOX_SATELLITE_STYLE_ID;
}

export function isValidMapboxAccessTokenFormat(rawToken?: string | null): boolean {
  const trimmed = String(rawToken ?? '').trim();
  if (!trimmed) return false;
  return VALID_MAPBOX_TOKEN_RE.test(trimmed);
}

export function redactMapboxTokenFromUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  return rawUrl.replace(/([?&]access_token=)[^&#\s]+/gi, '$1[REDACTED]');
}

/**
 * Builds a standard Web Mercator 256-coordinate slippy tile URL (`{z}/{x}/{y}`) using Mapbox
 * Static Tiles API v1 with `@2x` Retina (`512x512 px` per tile).
 * Using `/tiles/256/{z}/{x}/{y}@2x` aligns 1-to-1 with standard OSM/Esri/DGT `{z}/{x}/{y}` tile
 * indices so falling back mid-session to free Esri or DGT tiles has zero `zoomOffset` shift.
 */
export function buildMapboxSatelliteSlippyTileUrl(params: {
  z: number;
  x: number;
  y: number;
  accessToken: string;
  styleId?: string | null;
  retina2x?: boolean;
}): string {
  const token = String(params.accessToken ?? '').trim();
  if (!isValidMapboxAccessTokenFormat(token)) {
    throw new Error('MAPBOX_ACCESS_TOKEN ausente ou com formato inválido (esperado pk.* ou sk.*).');
  }
  const z = Math.max(0, Math.min(22, Math.floor(params.z)));
  const maxIdx = Math.max(0, Math.pow(2, z) - 1);
  const x = Math.max(0, Math.min(maxIdx, Math.floor(params.x)));
  const y = Math.max(0, Math.min(maxIdx, Math.floor(params.y)));
  const safeStyle = sanitizeMapboxStyleId(params.styleId);
  const retinaSuffix = params.retina2x === false ? '' : '@2x';

  return (
    `https://api.mapbox.com/styles/v1/${safeStyle}/tiles/256/${z}/${x}/${y}${retinaSuffix}` +
    `?access_token=${encodeURIComponent(token)}`
  );
}

/**
 * Builds a Mapbox Static Images API bounding-box crop URL (`[minLon,minLat,maxLon,maxLat]`)
 * for server-side 25–30 cm computer-vision roof/pool/crown inference.
 * When `bboxWgs84` is pre-aligned to Web Mercator (`EPSG:3857`) aspect ratio, the returned
 * `@2x` raster aligns sub-pixel with Leaflet's Web Mercator canvas.
 */
export function buildMapboxStaticBboxCropUrl(params: {
  bboxWgs84: [number, number, number, number];
  widthPx: number;
  heightPx: number;
  accessToken: string;
  styleId?: string | null;
  retina2x?: boolean;
}): string {
  const token = String(params.accessToken ?? '').trim();
  if (!isValidMapboxAccessTokenFormat(token)) {
    throw new Error('MAPBOX_ACCESS_TOKEN ausente ou com formato inválido (esperado pk.* ou sk.*).');
  }
  const [minLon, minLat, maxLon, maxLat] = params.bboxWgs84;
  if (
    ![minLon, minLat, maxLon, maxLat].every((n) => Number.isFinite(n)) ||
    maxLon <= minLon ||
    maxLat <= minLat
  ) {
    throw new Error('Bounding box WGS84 inválida para recorte estático Mapbox.');
  }
  // Mapbox Static Images API caps base dimensions at 1280x1280 (2560x2560 with @2x)
  const w = Math.max(32, Math.min(1280, Math.round(params.widthPx)));
  const h = Math.max(32, Math.min(1280, Math.round(params.heightPx)));
  const safeStyle = sanitizeMapboxStyleId(params.styleId);
  const retinaSuffix = params.retina2x === false ? '' : '@2x';
  const bboxParam = `[${minLon.toFixed(6)},${minLat.toFixed(6)},${maxLon.toFixed(6)},${maxLat.toFixed(6)}]`;

  return (
    `https://api.mapbox.com/styles/v1/${safeStyle}/static/${bboxParam}/${w}x${h}${retinaSuffix}` +
    `?attribution=false&logo=false&access_token=${encodeURIComponent(token)}`
  );
}

export function shouldTripMapboxQuotaOrAuthBreaker(httpStatus: number): boolean {
  return httpStatus === 401 || httpStatus === 402 || httpStatus === 403 || httpStatus === 429;
}
