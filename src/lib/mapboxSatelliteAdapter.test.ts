import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  DEFAULT_MAPBOX_SATELLITE_STYLE_ID,
  buildMapboxSatelliteSlippyTileUrl,
  buildMapboxStaticBboxCropUrl,
  isValidMapboxAccessTokenFormat,
  redactMapboxTokenFromUrl,
  sanitizeMapboxStyleId,
  shouldTripMapboxQuotaOrAuthBreaker,
} from './mapboxSatelliteAdapter.ts';
import {
  buildFreeEsriOrthoFallbackTileUrl,
  formatActiveBaseMapBannerPt,
  isServerMapboxProxyEnabled,
  resolveTileTemplateUrl,
  setServerMapboxProxyEnabled,
} from './offlineTileCache.ts';
import { acquireServerCroppedParcelOrthophoto } from '../server/services/orthophotoServerInference.ts';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';

const SAMPLE_VALID_MAPBOX_TOKEN = 'pk.eyJ1IjoiZmFpeGFzZWd1cmEiLCJhIjoiY20xMjM0NTY3ODkwYWJjZGVmIn0. signature_demo_12345'.replace(
  ' ',
  ''
);

test('Mapbox Satellite adapter validates tokens, prevents style path traversal, and redacts credentials', () => {
  assert.equal(isValidMapboxAccessTokenFormat(''), false);
  assert.equal(isValidMapboxAccessTokenFormat('invalid_key_123'), false);
  assert.equal(isValidMapboxAccessTokenFormat('pk.short'), false);
  assert.equal(isValidMapboxAccessTokenFormat(SAMPLE_VALID_MAPBOX_TOKEN), true);

  assert.equal(sanitizeMapboxStyleId(undefined), DEFAULT_MAPBOX_SATELLITE_STYLE_ID);
  assert.equal(sanitizeMapboxStyleId('mapbox/satellite-streets-v12'), 'mapbox/satellite-streets-v12');
  assert.equal(
    sanitizeMapboxStyleId('../../internal/admin?evil=1'),
    DEFAULT_MAPBOX_SATELLITE_STYLE_ID,
    'Traversal or query-Bearing style IDs must revert to default mapbox/satellite-v9'
  );

  const tileUrl = buildMapboxSatelliteSlippyTileUrl({
    z: 19,
    x: 248362,
    y: 200748,
    accessToken: SAMPLE_VALID_MAPBOX_TOKEN,
    styleId: 'mapbox/satellite-v9',
    retina2x: true,
  });
  assert.ok(
    tileUrl.startsWith(
      'https://api.mapbox.com/styles/v1/mapbox/satellite-v9/tiles/256/19/248362/200748@2x?access_token='
    )
  );

  const redacted = redactMapboxTokenFromUrl(tileUrl);
  assert.equal(redacted.includes('eyJ1IjoiZmFpeGFzZWd1cmEi'), false);
  assert.ok(redacted.includes('access_token=[REDACTED]'));

  assert.equal(shouldTripMapboxQuotaOrAuthBreaker(401), true);
  assert.equal(shouldTripMapboxQuotaOrAuthBreaker(403), true);
  assert.equal(shouldTripMapboxQuotaOrAuthBreaker(429), true);
  assert.equal(shouldTripMapboxQuotaOrAuthBreaker(500), false);
});

test('Client tile resolver routes ORTHOPHOTO through server Mapbox proxy when active and computes Z19->Z18 free Esri fallback', () => {
  try {
    setServerMapboxProxyEnabled(false);
    assert.equal(isServerMapboxProxyEnabled(), false);
    assert.ok(
      resolveTileTemplateUrl('ORTHOPHOTO').includes('/World_Imagery/MapServer/tile/{z}/{y}/{x}')
    );

    setServerMapboxProxyEnabled(true);
    assert.equal(isServerMapboxProxyEnabled(), true);
    assert.equal(
      resolveTileTemplateUrl('ORTHOPHOTO'),
      '/api/v1/geo/ortho-satellite-tile?z={z}&x={x}&y={y}'
    );
    // Explicit envOverride={} in offline tests still deterministically resolves default Esri template
    assert.ok(
      resolveTileTemplateUrl('ORTHOPHOTO', {}).includes('/World_Imagery/MapServer/tile/{z}/{y}/{x}')
    );

    // Z19 coordinate automatically scales down to Z18 parent tile on free Esri fallback
    const fallbackZ19 = buildFreeEsriOrthoFallbackTileUrl(19, 248362, 200748);
    assert.ok(fallbackZ19.endsWith('/World_Imagery/MapServer/tile/18/100374/124181'));

    const healthyBanner = formatActiveBaseMapBannerPt({
      baseMapStyle: 'ORTHOPHOTO',
      orthoFlightInfo: null,
      mapboxStatus: { mapboxConfigured: true, mapboxHealthy: true },
      envOverride: { VITE_MAP_ORTHO_TILE_URL: '' },
    });
    assert.ok(healthyBanner.includes('Mapbox Satellite HD (@2x'));
    assert.ok(healthyBanner.includes('fallback gratuito automático'));

    const quotaFallbackBanner = formatActiveBaseMapBannerPt({
      baseMapStyle: 'ORTHOPHOTO',
      orthoFlightInfo: null,
      mapboxStatus: { mapboxConfigured: true, mapboxHealthy: false },
      envOverride: { VITE_MAP_ORTHO_TILE_URL: '' },
    });
    assert.ok(quotaFallbackBanner.includes('Fallback Gratuito Ativo'));
  } finally {
    setServerMapboxProxyEnabled(false);
  }
});

test('CV detector acquireServerCroppedParcelOrthophoto uses Mapbox @2x JPEG crop as primary and automatically falls back to free providers on 429 quota exhaustion', async () => {
  const sintra = INITIAL_PARCELS[0];

  // Build a non-uniform synthetic 128x128 RGB JPEG + PNG so standard-deviation check (> 4.5) passes
  const width = 128;
  const height = 128;
  const rawRgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      rawRgb[idx] = (x * 2) & 0xff;
      rawRgb[idx + 1] = (y * 2) & 0xff;
      rawRgb[idx + 2] = ((x + y) * 3) & 0xff;
    }
  }
  const mapboxJpegBuf = await sharp(rawRgb, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 90 })
    .toBuffer();
  const freeFallbackPngBuf = await sharp(rawRgb, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();

  const cropUrl = buildMapboxStaticBboxCropUrl({
    bboxWgs84: [-9.463, 38.797, -9.461, 38.799],
    widthPx: 320,
    heightPx: 320,
    accessToken: SAMPLE_VALID_MAPBOX_TOKEN,
    retina2x: true,
  });
  assert.ok(cropUrl.includes('https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/['));

  // 1) Mapbox healthy -> serves JPEG @2x crop and decodes RGBA cleanly via Sharp
  const requestedUrlsHealthy: string[] = [];
  const acquiredMapbox = await acquireServerCroppedParcelOrthophoto({
    parcelVertices: sintra.vertices,
    landClass: sintra.landClass,
    spatial: sintra.spatial,
    targetMaxDimPx: 128,
    mapboxAccessToken: SAMPLE_VALID_MAPBOX_TOKEN,
    fetchImpl: async (url) => {
      const u = String(url);
      requestedUrlsHealthy.push(u);
      return new Response(new Uint8Array(mapboxJpegBuf), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    },
  });
  assert.ok(requestedUrlsHealthy[0].startsWith('https://api.mapbox.com/styles/v1/'));
  assert.ok(acquiredMapbox.sourceLabel.includes('Mapbox Satellite HD 30 cm'));
  assert.ok(acquiredMapbox.rgba && acquiredMapbox.rgba.length === acquiredMapbox.width * acquiredMapbox.height * 4);

  // 2) Mapbox returns 429 quota exceeded -> seamlessly falls back to free DGT / Esri PNG
  const requestedUrlsFallback: string[] = [];
  const acquiredFallback = await acquireServerCroppedParcelOrthophoto({
    parcelVertices: sintra.vertices,
    landClass: sintra.landClass,
    spatial: sintra.spatial,
    targetMaxDimPx: 128,
    mapboxAccessToken: SAMPLE_VALID_MAPBOX_TOKEN,
    fetchImpl: async (url) => {
      const u = String(url);
      requestedUrlsFallback.push(u);
      if (u.includes('api.mapbox.com')) {
        return new Response('{"message":"Rate limit exceeded"}', {
          status: 429,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(new Uint8Array(freeFallbackPngBuf), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    },
  });
  assert.ok(requestedUrlsFallback.length >= 2, 'Expected retry against free DGT/Esri fallback after Mapbox 429');
  assert.equal(acquiredFallback.sourceLabel.includes('Mapbox'), false);
  assert.ok(acquiredFallback.rgba && acquiredFallback.rgba.length > 0);
});
