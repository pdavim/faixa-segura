import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  computeNormalizedGeometryMd5Epsg3763,
  datum73ToEpsg3763,
  epsg3763ToDatum73,
  epsg3763ToWgs84,
  parseMetricDxfPolygons,
  wgs84ToEpsg3763,
} from './ptProjections.ts';
import {
  RGG_CONFLICT_OVERLAP_THRESHOLD_PCT,
  computeRggParcelOverlapReport,
  deduplicateBupiPolygonsByNormalizedMd5,
  parseMultiParcelBupiArchive,
} from './bupiImporter.ts';
import {
  classifyProtectedFloraRegime,
  evaluateDespacho675SpecialRules,
} from './pirRules.ts';
import { computeBooleanParcelDecomposition } from './booleanSpatialEngine.ts';
import { isAerialPowerInstallation } from './vectorContextIngestor.ts';
import {
  DGT_CDD_PROACTIVE_RENEWAL_MS,
  DgtCddSessionManager,
  buildEredes18DistrictsPaginatedUrls,
  buildEredesOpenDataUrl,
  buildIfapIsipWfsUrl,
  parseEredesOpenDataLinesDetailed,
  parseIfapIsipOpenDataParcels,
  selectLatestDgtLidarStacAssets,
  validateGeoTiffMagicBytes,
} from './externalGeoConnectors.ts';
import { computeMagneticEdgeSnap20x20 } from './spatialWorkerClient.ts';
import {
  REDIS_GZIP_THRESHOLD_BYTES,
  Redis7DistributedCacheAdapter,
  SingleflightCoalescer,
  decodeRedisCachePayload,
  encodeRedisCachePayload,
  type RawRedisStringDriver,
} from '../server/middlewares/singleflightAndCache.ts';
import { resolveCadastralCascadeAtPoint } from '../server/services/cadastralCascadeService.ts';
import type { LatLon, ParcelVectorContext } from '../types/domain.ts';

const rootDir = process.cwd();

test('FS3-005: COOP/COEP credentialless, same-origin WMTS proxy & non-root read-only Docker hardening', () => {
  const securityTs = fs.readFileSync(
    path.join(rootDir, 'src/server/middlewares/security.ts'),
    'utf8'
  );
  assert.match(securityTs, /Cross-Origin-Opener-Policy['"]:\s*['"]same-origin['"]/);
  assert.match(securityTs, /Cross-Origin-Embedder-Policy['"]:\s*['"]credentialless['"]/);

  const viteCfg = fs.readFileSync(path.join(rootDir, 'vite.config.ts'), 'utf8');
  assert.match(viteCfg, /Cross-Origin-Embedder-Policy['"]:\s*['"]credentialless['"]/);

  const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /USER node/);
  assert.match(dockerfile, /STOPSIGNAL SIGTERM/);
  assert.match(dockerfile, /HEALTHCHECK/);

  const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /read_only:\s*true/);
  assert.match(compose, /no-new-privileges:true/);

  const cascadeRouter = fs.readFileSync(
    path.join(rootDir, 'src/server/routes/cadastreCascadeRouter.ts'),
    'utf8'
  );
  assert.match(cascadeRouter, /\/geo\/dgt-wmts-tile/);
  assert.match(cascadeRouter, /Cross-Origin-Resource-Policy['"],\s*['"]same-origin['"]/);
});

test('FS3-009: orthophotoInferenceService.ts thin client < 12 KB and 20x20 Magnetic Edge Snapping', () => {
  const stat = fs.statSync(path.join(rootDir, 'src/lib/orthophotoInferenceService.ts'));
  assert.ok(
    stat.size < 12_000,
    `Expected orthophotoInferenceService.ts < 12000 bytes, got ${stat.size}`
  );

  // Create a synthetic 20x20 RGBA patch with a sharp vertical wall edge at x = 13
  const rgba20x20 = new Uint8ClampedArray(20 * 20 * 4);
  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      const idx = (r * 20 + c) * 4;
      const lum = c >= 13 ? 235 : 25;
      rgba20x20[idx] = lum;
      rgba20x20[idx + 1] = lum;
      rgba20x20[idx + 2] = lum;
      rgba20x20[idx + 3] = 255;
    }
  }
  const snap = computeMagneticEdgeSnap20x20({
    rgba20x20,
    metersPerPixel: 0.25,
    minGradientThreshold: 30,
  });
  assert.equal(snap.windowSizePx, 20);
  assert.equal(snap.snapped, true);
  assert.ok(snap.deltaPxX > 0, 'Cursor should snap rightwards toward the high-contrast edge at x=13');
  assert.ok(snap.gradientMagnitude > 100);
});

test('FS3-010: Two-tier L1 LRU (max 500, 15s) + L2 Redis 7 gzip (> 8 KB) & selective prefix invalidation', async () => {
  const largeGeoJson = {
    type: 'FeatureCollection',
    features: Array.from({ length: 180 }, (_, i) => ({
      type: 'Feature',
      id: `parcel-${i}`,
      properties: { dico: '1008', matrix: `H-${100 + i}`, notes: 'Faixa de Gestão de Combustível EPSG:3763' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[-8.27, 39.9], [-8.269, 39.9], [-8.269, 39.901], [-8.27, 39.901], [-8.27, 39.9]]],
      },
    })),
  };

  const payloadEncoded = encodeRedisCachePayload(largeGeoJson);
  assert.ok(payloadEncoded.rawBytes > REDIS_GZIP_THRESHOLD_BYTES);
  assert.equal(payloadEncoded.compressed, true);
  assert.ok(payloadEncoded.encoded.startsWith('gz:'));
  assert.ok(payloadEncoded.compressedBytes < payloadEncoded.rawBytes);

  const decoded = decodeRedisCachePayload<typeof largeGeoJson>(payloadEncoded.encoded);
  assert.equal(decoded?.features.length, 180);

  const store = new Map<string, string>();
  const mockDriver: RawRedisStringDriver = {
    async get(key) {
      return store.get(key) ?? null;
    },
    async set(key, value, _mode, _ttlSeconds) {
      store.set(key, value);
      return 'OK';
    },
    async del(...keys) {
      let removed = 0;
      for (const k of keys) {
        if (store.delete(k)) removed += 1;
      }
      return removed;
    },
    async scan(_cursor, _matchTok, pattern, _countTok, _count) {
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      const matched = Array.from(store.keys()).filter((k) => k.startsWith(prefix));
      return ['0', matched];
    },
  };

  const l2 = new Redis7DistributedCacheAdapter(mockDriver);
  const coalescer = new SingleflightCoalescer({
    maxLocalEntries: 500,
    maxLocalTtlSeconds: 15,
    defaultCacheStore: l2,
  });

  await coalescer.execute('parcel:p1:context', async () => largeGeoJson, { ttlSeconds: 120 });
  await coalescer.execute('parcel:p1:lidar', async () => ({ gsdCm: 50 }), { ttlSeconds: 120 });
  await coalescer.execute('parcel:p2:context', async () => ({ id: 'p2' }), { ttlSeconds: 120 });
  assert.equal(store.size, 3);

  const invalidated = await coalescer.invalidateByPrefix('parcel:p1:');
  assert.ok(invalidated >= 2);
  assert.equal(store.has('fs:l2:sf:parcel:p1:context'), false);
  assert.equal(store.has('fs:l2:sf:parcel:p2:context'), true);
});

test('FS3-013: E-REDES strictly excludes underground cables from Zona Azul & paginates 18 districts', () => {
  assert.equal(isAerialPowerInstallation({ tipo: 'Aéreo', tensao: 'MT 15kV' }), true);
  assert.equal(isAerialPowerInstallation({ tipo: 'Subterrâneo', tensao: 'MT 15kV' }), false);
  assert.equal(isAerialPowerInstallation({ location: 'underground', power: 'line' }), false);
  assert.equal(isAerialPowerInstallation({ power: 'cable' }), false);

  const sampleVertices: LatLon[] = [
    { lat: 39.901, lon: -8.276 },
    { lat: 39.901, lon: -8.274 },
    { lat: 39.903, lon: -8.274 },
    { lat: 39.903, lon: -8.276 },
  ];
  const eredesUrl = buildEredesOpenDataUrl({ vertices: sampleVertices, distrito: 'Leiria' });
  assert.ok(decodeURIComponent(eredesUrl).includes('tipo="Aéreo"'));
  assert.ok(decodeURIComponent(eredesUrl).includes('distrito="Leiria"'));

  const districtPages = buildEredes18DistrictsPaginatedUrls({ pageSize: 100, pageOffset: 0 });
  assert.equal(districtPages.length, 18);

  const parsed = parseEredesOpenDataLinesDetailed({
    results: [
      {
        id: 'aerial-1',
        tipo: 'Aéreo',
        nivel_tensao: 'MT 30kV',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-8.2765, 39.902],
            [-8.2735, 39.902],
          ],
        },
      },
      {
        id: 'buried-2',
        tipo: 'Subterrâneo',
        nivel_tensao: 'MT 30kV',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-8.2765, 39.9015],
            [-8.2735, 39.9015],
          ],
        },
      },
    ],
  });
  assert.equal(parsed.easements.length, 1);
  assert.equal(parsed.excludedUndergroundCount, 1);
  assert.match(parsed.positionalDisclaimerPt, /confirmar apoios físicos no terreno/i);

  // Verify Boolean spatial engine NEVER subtracts underground cables as Blue Zone (`thirdPartyEasementM2 === 0`)
  const undergroundContext: ParcelVectorContext = {
    detectedAtIso: new Date().toISOString(),
    sourceMode: 'LIVE_OVERPASS_WFS',
    sourceSummaryPt: 'Teste E-REDES subterrâneo',
    searchRadiusM: 120,
    buildings: [],
    exemptFeatures: [],
    easements: [
      {
        id: 'underground-line',
        category: 'EREDES_MT_AT',
        label: 'Cabo Subterrâneo MT',
        operatorLabel: 'E-REDES',
        installationType: 'SUBTERRANEO',
        bufferHalfWidthM: 5,
        centerline: [
          { lat: 39.902, lon: -8.2765 },
          { lat: 39.902, lon: -8.2735 },
        ],
        source: 'EREDES_OPENDATA',
      },
    ],
  };
  const decompUnderground = computeBooleanParcelDecomposition({
    vertices: sampleVertices,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)',
    vectorContext: undergroundContext,
  });
  assert.equal(decompUnderground.thirdPartyEasementM2, 0);
});

test('FS3-014: Despacho n.º 675/2026 PROHIBITED_HOLLY vs ICNF_PERMIT_QUERCUS, TIMBER_DEPOT_10M_BARE & APA block', () => {
  const holly = classifyProtectedFloraRegime('Ilex aquifolium (Azevinho espontâneo)');
  assert.equal(holly.regime, 'PROHIBITED_HOLLY');
  assert.equal(holly.strictTotalCutBan, true);
  assert.equal(holly.fellingAllowedWithPermit, false);

  const corkOak = classifyProtectedFloraRegime('Quercus suber (Sobreiro)');
  assert.equal(corkOak.regime, 'ICNF_PERMIT_QUERCUS');
  assert.equal(corkOak.strictTotalCutBan, false);
  assert.equal(corkOak.fellingAllowedWithPermit, true);

  const special = evaluateDespacho675SpecialRules({
    hasSpontaneousHolly: true,
    hasProtectedQuercus: true,
    hasTimberDepotStructure: true,
    intersectsWatercourseOrRiparian: true,
  });
  assert.equal(special.immediateBareInterfaceRadiusM, 10);
  assert.equal(special.hollyStrictProhibitionActive, true);
  assert.equal(special.quercusIcnfPermitRequired, true);
  assert.equal(special.apaWaterDomainPreventiveBlock, true);
  assert.equal(special.blockingNoticesPt.length, 4);

  // Verify Boolean spatial engine expands immediate Zone 1 bare ring to 10 m for TIMBER_DEPOT_10M_BARE
  const parcelRing: LatLon[] = [
    { lat: 39.9005, lon: -8.2765 },
    { lat: 39.9005, lon: -8.2735 },
    { lat: 39.9035, lon: -8.2735 },
    { lat: 39.9035, lon: -8.2765 },
  ];
  const buildingFootprint: LatLon[] = [
    { lat: 39.9019, lon: -8.2752 },
    { lat: 39.9019, lon: -8.2750 },
    { lat: 39.9021, lon: -8.2750 },
    { lat: 39.9021, lon: -8.2752 },
  ];

  const houseDecomp = computeBooleanParcelDecomposition({
    vertices: parcelRing,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    vectorContext: {
      detectedAtIso: new Date().toISOString(),
      sourceMode: 'LIVE_OVERPASS_WFS',
      sourceSummaryPt: 'Habitação',
      searchRadiusM: 100,
      easements: [],
      exemptFeatures: [],
      buildings: [
        {
          id: 'b-house',
          role: 'OWN',
          label: 'Habitação',
          structureType: 'STANDARD_BUILDING_2M',
          areaM2: 400,
          distanceToParcelEdgeM: 0,
          footprint: buildingFootprint,
          source: 'OSM_OVERPASS',
        },
      ],
    },
  });

  const depotDecomp = computeBooleanParcelDecomposition({
    vertices: parcelRing,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    vectorContext: {
      detectedAtIso: new Date().toISOString(),
      sourceMode: 'LIVE_OVERPASS_WFS',
      sourceSummaryPt: 'Carregadouro Florestal',
      searchRadiusM: 100,
      easements: [],
      exemptFeatures: [],
      buildings: [
        {
          id: 'b-depot',
          role: 'OWN',
          label: 'Carregadouro Florestal',
          structureType: 'TIMBER_DEPOT_10M_BARE',
          areaM2: 400,
          distanceToParcelEdgeM: 0,
          footprint: buildingFootprint,
          source: 'OSM_OVERPASS',
        },
      ],
    },
  });

  assert.ok(
    depotDecomp.zone1ImmediateM2 > houseDecomp.zone1ImmediateM2 * 2.5,
    `Expected 10m timber depot bare ring (${depotDecomp.zone1ImmediateM2} m²) >> 2m house ring (${houseDecomp.zone1ImmediateM2} m²)`
  );
});

test('FS3-015: DGT CDD 20-min proactive session renewal, TIFF/BigTIFF magic bytes & MDS-2m fallback', async () => {
  assert.equal(DGT_CDD_PROACTIVE_RENEWAL_MS, 20 * 60 * 1000);

  assert.equal(
    validateGeoTiffMagicBytes(new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])).valid,
    true
  );
  assert.equal(
    validateGeoTiffMagicBytes(new Uint8Array([0x4d, 0x4d, 0x00, 0x2b, 0x00, 0x08, 0x00, 0x00])).valid,
    true
  );
  const htmlRedirectBytes = new TextEncoder().encode('<!DOCTYPE html><html><body>Login CDD</body></html>');
  assert.equal(validateGeoTiffMagicBytes(htmlRedirectBytes).valid, false);

  let loginCalls = 0;
  const mgr = new DgtCddSessionManager({
    loginFn: async () => {
      loginCalls += 1;
      return `CDD_SESSION=tok_${loginCalls}`;
    },
  });

  const s1 = await mgr.ensureFreshSession(1_000_000);
  assert.equal(s1?.cookieOrBearer, 'CDD_SESSION=tok_1');
  assert.equal(mgr.needsProactiveRenewal(1_000_000 + 19 * 60 * 1000), false);
  assert.equal(mgr.needsProactiveRenewal(1_000_000 + 20 * 60 * 1000), true);

  let fetchAttempt = 0;
  const cogRes = await mgr.fetchCogBytesWithSessionRetry({
    url: 'https://cdd.dgterritorio.gov.pt/cog/MDS-50cm/tile.tif',
    nowMs: 1_000_000 + 5_000,
    fetchFn: (async () => {
      fetchAttempt += 1;
      if (fetchAttempt === 1) {
        return new Response(htmlRedirectBytes, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response(new Uint8Array([0x49, 0x49, 0x2a, 0x00, 1, 2, 3, 4]), {
        status: 206,
        headers: { 'Content-Type': 'image/tiff' },
      });
    }) as unknown as typeof fetch,
  });

  assert.equal(cogRes.ok, true);
  assert.equal(cogRes.retriedAfterExpiry, true);
  assert.equal(loginCalls, 2);

  const stac2mOnly = selectLatestDgtLidarStacAssets({
    features: [
      {
        id: 'DGT-MDS-2m-2024_v01',
        collection: 'MDS-2m',
        assets: {
          data: { href: 'https://cdd.dgterritorio.gov.pt/cog/MDS-2m/tile_2m_v01.tif' },
        },
      },
    ],
  });
  assert.equal(stac2mOnly.gsdCm, 200);
  assert.match(stac2mOnly.mdsCogUrl, /MDS-2m/);
});

test('FS3-016 & FS3-032: EPSG:3763 / Datum 73 Bursa-Wolf sub-meter accuracy, MD5 dedup, >2% RGG conflict & DXF', () => {
  assert.equal(RGG_CONFLICT_OVERLAP_THRESHOLD_PCT, 2.0);

  const samplePt: LatLon = { lat: 39.9025, lon: -8.2755 };
  const tm06 = wgs84ToEpsg3763(samplePt);
  const d73 = epsg3763ToDatum73(tm06.x, tm06.y);
  const backTm06 = datum73ToEpsg3763(d73.x, d73.y);
  const errM = Math.hypot(backTm06.x - tm06.x, backTm06.y - tm06.y);
  assert.ok(errM < 0.05, `Expected Bursa-Wolf Datum 73 <-> EPSG:3763 round-trip < 0.05m, got ${errM}m`);

  const backWgs = epsg3763ToWgs84(backTm06.x, backTm06.y);
  assert.ok(Math.abs(backWgs.lat - samplePt.lat) < 1e-5);
  assert.ok(Math.abs(backWgs.lon - samplePt.lon) < 1e-5);

  const polyA: LatLon[] = [
    { lat: 39.901, lon: -8.276 },
    { lat: 39.901, lon: -8.275 },
    { lat: 39.902, lon: -8.275 },
    { lat: 39.902, lon: -8.276 },
  ];
  const polyAShiftedReversed: LatLon[] = [
    { lat: 39.902, lon: -8.275 },
    { lat: 39.901, lon: -8.275 },
    { lat: 39.901, lon: -8.276 },
    { lat: 39.902, lon: -8.276 },
  ];
  assert.equal(
    computeNormalizedGeometryMd5Epsg3763(polyA),
    computeNormalizedGeometryMd5Epsg3763(polyAShiftedReversed)
  );

  const dedup = deduplicateBupiPolygonsByNormalizedMd5([
    { id: 'rgg-1', verticesWgs84: polyA },
    { id: 'rgg-1-dup', verticesWgs84: polyAShiftedReversed },
  ]);
  assert.equal(dedup.unique.length, 1);
  assert.equal(dedup.exactDuplicatesRemovedCount, 1);

  const polyBOverlapping: LatLon[] = [
    { lat: 39.901, lon: -8.2758 },
    { lat: 39.901, lon: -8.2748 },
    { lat: 39.902, lon: -8.2748 },
    { lat: 39.902, lon: -8.2758 },
  ];
  const overlap = computeRggParcelOverlapReport(polyA, [
    { id: 'rgg-neighbor', verticesWgs84: polyBOverlapping },
  ]);
  assert.equal(overlap.hasRggBoundaryConflict, true);
  assert.ok(overlap.maxOverlapPct > 2.0);

  const dxfSample = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'ESTREMA_RGG', '70', '1',
    '10', String(tm06.x - 25), '20', String(tm06.y - 25),
    '10', String(tm06.x + 25), '20', String(tm06.y - 25),
    '10', String(tm06.x + 25), '20', String(tm06.y + 25),
    '10', String(tm06.x - 25), '20', String(tm06.y + 25),
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const dxfPolys = parseMetricDxfPolygons(dxfSample, 'EPSG:3763');
  assert.equal(dxfPolys.length, 1);
  assert.ok(dxfPolys[0].verticesWgs84.length >= 4);

  const multiGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { rgg_id: 'RGG-101', matriz: 'Art. 101 Sec H' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[-8.276, 39.901], [-8.275, 39.901], [-8.275, 39.902], [-8.276, 39.902], [-8.276, 39.901]]],
        },
      },
      {
        type: 'Feature',
        properties: { rgg_id: 'RGG-101-DUP', matriz: 'Art. 101 Dup' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[-8.276, 39.901], [-8.275, 39.901], [-8.275, 39.902], [-8.276, 39.902], [-8.276, 39.901]]],
        },
      },
      {
        type: 'Feature',
        properties: { rgg_id: 'RGG-202', matriz: 'Art. 202 Sec M' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[-8.274, 39.903], [-8.273, 39.903], [-8.273, 39.904], [-8.274, 39.904], [-8.274, 39.903]]],
        },
      },
    ],
  });
  const multiParsed = parseMultiParcelBupiArchive({
    fileName: 'ebupi_heranca_lote.geojson',
    bytes: new TextEncoder().encode(multiGeoJson),
  });
  assert.equal(multiParsed.parcels.length, 2);
  assert.equal(multiParsed.exactDuplicatesRemovedCount, 1);
});

test('FS3-031 & FS3-037: 3-Tier Cadastral Cascade RGG disambiguation & IFAP iSIP Tier 1C 10m agriculture rule', async () => {
  const dualConflict = await resolveCadastralCascadeAtPoint({
    point: { lat: 39.9022, lon: -8.2754 },
    parcelsStore: [],
    simulateRggConflict: true,
  });
  assert.equal(dualConflict.resolved, true);
  assert.equal(dualConflict.tier, '1B_BUPI_RGG');
  assert.equal(dualConflict.hasRggBoundaryConflict, true);
  assert.equal(dualConflict.candidates.length, 2);
  assert.ok(dualConflict.overlapPct > 2.0);

  const isipUrl = buildIfapIsipWfsUrl({ targetPoint: { lat: 38.57, lon: -7.91 } });
  assert.match(isipUrl, /typeNames=isip:parcelas_agricolas/);

  const isipMatches = parseIfapIsipOpenDataParcels(
    {
      type: 'FeatureCollection',
      features: [
        {
          id: 'ISIP-EVORA-901',
          properties: {
            iqs: 'PT-ISIP-0705-901',
            cod_ocupacao: 'OLV',
            ocupacao_solo: 'Olival Tradicional em Produção',
          },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-7.911, 38.569],
                [-7.909, 38.569],
                [-7.909, 38.571],
                [-7.911, 38.571],
                [-7.911, 38.569],
              ],
            ],
          },
        },
      ],
    },
    { lat: 38.57, lon: -7.91 }
  );
  assert.equal(isipMatches.length, 1);
  assert.equal(isipMatches[0].isActiveAgriculturalUse, true);
  assert.equal(isipMatches[0].parcelarioId, 'PT-ISIP-0705-901');
});
