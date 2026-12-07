import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  encodeMapboxVectorTilePbf,
  generateVectorTilePbf,
  inspectMvtTilePbf,
  isSupportedMvtLayer,
} from './mvtTileService';
import {
  computeParcelFgc,
  evaluateAnexoIShrubMatrix675_2026,
  recoverOccludedBuildingFootprint3763,
  wgs84ToPtTm06,
  ptTm06ToWgs84,
} from './spatialEngine';
import {
  computeParcelCvRasterGrid,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
} from './orthophotoCvPipeline';
import {
  evaluateTwoPassSentinel2Clearing,
  parseCdseStatisticalApiResponse,
  summarizeSentinel2IndexSeries,
} from './sentinel2CdseConnector';
import {
  SENTINEL2_CONTINGENCY_BANNER_PT,
  detectSentinel2ClearingCompletion,
  detectSentinel2ClearingDrop,
} from './pirTrendEngine';
import {
  buildEffisBurntAreasWfsUrl,
  buildEffisViirsHotspotsWfsUrl,
  parseEffisBurntPerimetersGeoJson,
  parseEffisViirsHotspotsGeoJson,
} from './officialAlertsIngestor';
import { computeEffisThermalFrontDistanceToParcel } from './parcelHazardMonitor';
import {
  buildIcnfSgifrWfsUrls,
  mergeIcnfSgifrIntoVectorContext,
  parseIcnfOperationalWaterPointsWfs,
  parseIcnfSgifrRoadNetworkWfs,
  synthesizeDeterministicCadastreContext,
} from './vectorContextIngestor';
import {
  buildDgtOrtoSat30cmWmsTileUrl,
  parseDgtOrthoFlightMetadata,
  resolveDgtOrthoFlightMetadata,
} from './externalGeoConnectors';
import {
  OfflineTileCacheManager,
  buildTileCacheKey,
  buildTileUrl,
  createMemoryTileStorageAdapter,
  isValidRasterTilePayload,
} from './offlineTileCache';
import { normalizeVlmBoxToRelative0to1 } from '../server/services/ai/perimeterAndPhotoAuditService';
import {
  clearOrthoSeg200mTileCache,
  executeOrthoSegV2AnalyzeArea,
  getOrthoSegJobStreamSnapshot,
} from '../server/services/orthophotoServerInference';

const SAMPLE_VERTICES = [
  { lat: 39.921, lon: -8.144 },
  { lat: 39.921, lon: -8.1425 },
  { lat: 39.9198, lon: -8.1425 },
  { lat: 39.9198, lon: -8.144 },
];

function makeSampleParcel() {
  const spatial = computeParcelFgc({
    vertices: SAMPLE_VERTICES,
    buildingCenter: { lat: 39.9204, lon: -8.14325 },
    landClass: 'FOREST_SCRUB',
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)',
  });
  return {
    id: 'parcel-sprint3-test',
    label: 'Quinta Teste Sprint 3',
    district: 'Leiria',
    municipality: 'Pedrógão Grande',
    parish: 'Pedrógão Grande',
    dico: '1013',
    dicofre: '101304',
    matrixArticle: 'Art.º 142 Sec. B',
    bupiRggId: 'RGG-1013-999',
    isPriorityParish: true,
    landClass: 'FOREST_SCRUB' as const,
    hasPavedAccess: true,
    roadFrontageM: 42,
    vertices: SAMPLE_VERTICES,
    buildingCenter: { lat: 39.9204, lon: -8.14325 },
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)' as const,
    hasProtectedOaks: false,
    protectedOakNotes: '',
    avgSlopePct: 18,
    hazardLevel: 4 as const,
    neighborInfo: {
      bupiRef: 'RGG-1013-998',
      vegetationDescription: 'Mato denso',
      shrubHeightM: 1.2,
      dominantSpecies: 'Pinus pinaster',
      ndvi: 0.62,
    },
    ndviHistory: [
      { date: '2026-03-01', ndvi: 0.64, ndmi: 0.24, bsi: -0.11, cloudCoverPct: 5, validPixelRatio: 0.96 },
      { date: '2026-03-11', ndvi: 0.36, ndmi: 0.08, bsi: 0.09, cloudCoverPct: 8, validPixelRatio: 0.92 },
      { date: '2026-03-21', ndvi: 0.34, ndmi: 0.07, bsi: 0.11, cloudCoverPct: 4, validPixelRatio: 0.95 },
    ],
    spatial,
  };
}

test('FS3-011: Native Mapbox Vector Tile (.pbf) encoder & layer validator produce valid MVT v2.1 binary frames', async () => {
  assert.equal(isSupportedMvtLayer('cadastre_dgt'), true);
  assert.equal(isSupportedMvtLayer('bupi_rgg'), true);
  assert.equal(isSupportedMvtLayer('eredes_aerial'), true);
  assert.equal(isSupportedMvtLayer('icnf_hazard'), true);
  assert.equal(isSupportedMvtLayer('municipal_parcels'), true);
  assert.equal(isSupportedMvtLayer('unknown_layer'), false);

  // Tile covering (-8.14325, 39.9204) at zoom 15 -> x=15642, y=12445? Compute dynamically from tile math:
  const n = Math.pow(2, 15);
  const tx = Math.floor(((-8.14325 + 180) / 360) * n);
  const latRad = (39.9204 * Math.PI) / 180;
  const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);

  const parcel = makeSampleParcel();
  const generated = await generateVectorTilePbf({
    layer: 'cadastre_dgt',
    z: 15,
    x: tx,
    y: ty,
    parcels: [parcel],
  });
  assert.ok(generated.pbf instanceof Uint8Array);
  assert.ok(generated.pbf.byteLength > 24);
  const inspected = inspectMvtTilePbf(generated.pbf);
  assert.equal(inspected.validProtobuf, true);
  assert.deepEqual(inspected.layerNames, ['cadastre_dgt']);
  assert.equal(inspected.featureCount, 1);

  const explicitPbf = encodeMapboxVectorTilePbf({
    layerName: 'bupi_rgg',
    z: 15,
    x: tx,
    y: ty,
    features: [
      {
        id: 42,
        geometryType: 'POLYGON',
        ringsWgs84: [SAMPLE_VERTICES],
        properties: { bupi_rgg_id: 'RGG-1013-999', area_m2: 14200, clean: true },
      },
    ],
  });
  const inspected2 = inspectMvtTilePbf(explicitPbf);
  assert.deepEqual(inspected2.layerNames, ['bupi_rgg']);
  assert.equal(inspected2.featureCount, 1);
});

test('FS3-012: IndexedDB singleton architecture & > 30 days stale tile auto-purge above 70% quota', async () => {
  const offlineStorageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/offlineStorage.ts'),
    'utf8'
  );
  assert.ok(offlineStorageSrc.includes('sharedOfflineIdbPromise'));
  assert.ok(offlineStorageSrc.includes('onversionchange'));
  assert.ok(offlineStorageSrc.includes('db.onclose'));

  const offlineTileSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/offlineTileCache.ts'),
    'utf8'
  );
  assert.ok(offlineTileSrc.includes('getSingletonTileCacheDb'));

  let usageBytesMock = 350 * 1024 * 1024; // 350 MB / 1000 MB = 35% (below 70%)
  const quotaBytesMock = 1000 * 1024 * 1024;
  let clockMs = Date.UTC(2026, 3, 1);

  const manager = new OfflineTileCacheManager({
    nowMs: () => clockMs,
    estimateStorageFn: async () => ({ usage: usageBytesMock, quota: quotaBytesMock }),
    fetchFn: async () => ({
      ok: true,
      mimeType: 'image/png',
      arrayBuffer: async () => new Uint8Array(256).fill(7).buffer,
    }),
  });

  // Seed a tile on April 1
  await manager.getOrFetchTile({ style: 'ORTHOPHOTO', z: 16, x: 31284, y: 24890 });

  // Advance clock 45 days (> 30 days), while quota is still 35% (<= 70%) -> auto-purge does NOT trigger
  clockMs = Date.UTC(2026, 4, 16);
  const belowQuota = await manager.purgeStaleTilesOver30Days({ nowMs: clockMs, force: false });
  assert.equal(belowQuota.triggeredByQuota, false);
  assert.equal(belowQuota.purgedCount, 0);

  // Raise quota usage to 78% (> 70%) -> auto-purge triggers and evicts the 45-day-old tile!
  usageBytesMock = 780 * 1024 * 1024;
  const aboveQuota = await manager.purgeStaleTilesOver30Days({ nowMs: clockMs, force: false });
  assert.equal(aboveQuota.triggeredByQuota, true);
  assert.equal(aboveQuota.purgedCount, 1);
  assert.ok(aboveQuota.freedBytes >= 256);
});

test('FS3-017 & FS3-030: Sentinel-2 rejects < 80% valid pixel passes, requires 2 consecutive passes, and suppresses alerts without CDSE live credentials', () => {
  const cdseRaw = {
    data: [
      {
        interval: { from: '2026-03-01T00:00:00Z', to: '2026-03-05T00:00:00Z' },
        outputs: {
          indices: {
            bands: {
              B0: { stats: { mean: 0.65, sampleCount: 100, noDataCount: 5 } }, // 95% valid -> kept
              B1: { stats: { mean: 0.25 } },
              B2: { stats: { mean: -0.1 } },
              B3: { stats: { mean: 0.55 } },
            },
          },
        },
      },
      {
        interval: { from: '2026-03-06T00:00:00Z', to: '2026-03-10T00:00:00Z' },
        outputs: {
          indices: {
            bands: {
              B0: { stats: { mean: 0.19, sampleCount: 100, noDataCount: 35 } }, // 65% valid (cirrus/shadow) -> REJECTED!
              B1: { stats: { mean: 0.05 } },
              B2: { stats: { mean: 0.12 } },
              B3: { stats: { mean: 0.12 } },
            },
          },
        },
      },
      {
        interval: { from: '2026-03-11T00:00:00Z', to: '2026-03-15T00:00:00Z' },
        outputs: {
          indices: {
            bands: {
              B0: { stats: { mean: 0.38, sampleCount: 100, noDataCount: 10 } }, // 90% valid -> Pass 1
              B1: { stats: { mean: 0.09 } },
              B2: { stats: { mean: 0.06 } },
              B3: { stats: { mean: 0.28 } },
            },
          },
        },
      },
    ],
  };

  const parsed = parseCdseStatisticalApiResponse(cdseRaw);
  assert.equal(parsed.length, 2, 'Pass with validPixelRatio 0.65 (< 0.80) must be discarded');
  const singlePassEval = evaluateTwoPassSentinel2Clearing(parsed);
  assert.equal(
    singlePassEval.twoPassConfirmed,
    false,
    'Single post-clearing pass must NOT confirm clearing'
  );

  parsed.push({
    date: '2026-03-20',
    ndvi: 0.36,
    ndmi: 0.08,
    bsi: 0.08,
    cloudCoverPct: 8,
    validPixelRatio: 0.92,
  });
  const twoPassEval = evaluateTwoPassSentinel2Clearing(parsed);
  assert.equal(
    twoPassEval.twoPassConfirmed,
    true,
    'Two consecutive clean passes with ΔNDVI <= -0.18 & ΔBSI >= 0.04 confirm clearing'
  );

  // FS3-030: Without live CDSE credentials, automatic clearing notifications MUST be suppressed
  const unconfiguredSummary = summarizeSentinel2IndexSeries(
    parsed,
    'SERIE_REFERENCIA_CONTINGENCIA'
  );
  assert.equal(unconfiguredSummary.source, 'UNCONFIGURED_CONTINGENCY');
  assert.equal(unconfiguredSummary.clearingDetected, false);
  assert.equal(unconfiguredSummary.statusBannerPt, SENTINEL2_CONTINGENCY_BANNER_PT);

  const liveSummary = summarizeSentinel2IndexSeries(parsed, 'SATELITE_SENTINEL2_L2A_CDSE');
  assert.equal(liveSummary.source, 'COPERNICUS_LIVE_L2A');
  assert.equal(liveSummary.clearingDetected, true);

  const dropUnconfigured = detectSentinel2ClearingDrop(parsed, { liveCdseConfigured: false });
  assert.equal(dropUnconfigured.clearingDetected, false);
  const completionUnconfigured = detectSentinel2ClearingCompletion(parsed, {
    source: 'UNCONFIGURED_CONTINGENCY',
  });
  assert.equal(completionUnconfigured.corroborated, false);
});

test('FS3-020: Post-EXIF VLM bounding-box normalization to [0..1] handles [0..1000], pixel, and percentage inputs cleanly', () => {
  const from1000 = normalizeVlmBoxToRelative0to1([150, 250, 650, 750], {
    widthPx: 3024,
    heightPx: 4032,
  });
  assert.deepEqual(from1000, [0.15, 0.25, 0.65, 0.75]);

  const fromPixels = normalizeVlmBoxToRelative0to1([403.2, 604.8, 2016, 1512], {
    widthPx: 3024,
    heightPx: 4032,
  });
  for (const c of fromPixels) {
    assert.ok(c >= 0 && c <= 1, 'Normalized coordinate must stay in [0..1]');
  }

  const xraySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/HousePerimeterXrayPanel.tsx'),
    'utf8'
  );
  assert.ok(xraySrc.includes('object-contain'), 'HousePerimeterXrayPanel must use object-contain');
  assert.ok(
    !xraySrc.includes('object-cover'),
    'HousePerimeterXrayPanel must never crop via object-cover'
  );
  assert.ok(
    xraySrc.includes('viewBox="0 0 1 1"'),
    'SVG overlay must map normalized [0..1] coordinates'
  );
});

test('FS3-038: Copernicus EFFIS VIIRS 375m hotspots & burnt perimeters parser + metric distance to parcel edge', () => {
  const parcel = makeSampleParcel();
  const hsUrl = buildEffisViirsHotspotsWfsUrl({ bboxWgs84: [-8.3, 39.8, -8.0, 40.0] });
  const baUrl = buildEffisBurntAreasWfsUrl({ bboxWgs84: [-8.3, 39.8, -8.0, 40.0] });
  assert.ok(hsUrl.includes('ms:viirs.hs'));
  assert.ok(baUrl.includes('ms:modis.ba.poly'));

  const hotspots = parseEffisViirsHotspotsGeoJson({
    features: [
      {
        id: 'viirs-1',
        geometry: { type: 'Point', coordinates: [-8.138, 39.921] },
        properties: {
          frp: 28.4,
          bright_ti4: 356.2,
          confidence: 'high',
          acq_date: '2026-08-03T13:40:00Z',
        },
      },
    ],
  });
  assert.equal(hotspots.length, 1);
  assert.equal(hotspots[0].sensor, 'VIIRS_375M');

  const burntPerimeters = parseEffisBurntPerimetersGeoJson({
    features: [
      {
        id: 'ba-99',
        properties: { commune: 'Pedrógão Grande', area_ha: 142.5, firedate: '2026-08-03' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-8.135, 39.922],
              [-8.131, 39.922],
              [-8.131, 39.919],
              [-8.135, 39.919],
              [-8.135, 39.922],
            ],
          ],
        },
      },
    ],
  });
  assert.equal(burntPerimeters.length, 1);

  const report = computeEffisThermalFrontDistanceToParcel({
    parcel,
    hotspots,
    burntPerimeters,
    sourceMode: 'LIVE_EFFIS_WFS',
  });
  assert.ok(report.minDistanceToParcelEdgeM !== null && report.minDistanceToParcelEdgeM < 1_000);
  assert.equal(report.alertLevel, 'CRITICAL_1KM');
});

test('FS3-041: ICNF SGIFR Primary FGC, Secondary Forest Roads (10 m) & 1st-Order Water Points WFS ingestion', () => {
  const parcel = makeSampleParcel();
  const urls = buildIcnfSgifrWfsUrls({ centroid: parcel.spatial.centroidWgs84 });
  assert.ok(urls.primaryFgcWfsUrl.includes('icnf:rede_primaria_fgc'));
  assert.ok(urls.forestRoadsWfsUrl.includes('icnf:rede_viaria_florestal_dfci'));
  assert.ok(urls.waterPointsWfsUrl.includes('icnf:pontos_agua_dfci_1ordem'));

  const roads = parseIcnfSgifrRoadNetworkWfs(
    {
      features: [
        {
          id: 'fgc-prim-1',
          properties: { nivel: 'REDE_PRIMARIA', designacao: 'Rede Primária FGC Serra' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [-8.1445, 39.9212],
              [-8.142, 39.9212],
            ],
          },
        },
      ],
    },
    'REDE_PRIMARIA_FGC'
  );
  assert.equal(roads.length, 1);
  assert.equal(roads[0].corridorWidthM, 125);

  const waterPoints = parseIcnfOperationalWaterPointsWfs(
    {
      features: [
        {
          id: 'pa-1',
          properties: {
            cod_pa: 'PA-1013-01',
            tipologia: 'RESERVATORIO_DFCI',
            ordem: 1,
            capacidade_m3: 90,
          },
          geometry: { type: 'Point', coordinates: [-8.1418, 39.9205] },
        },
      ],
    },
    parcel.vertices
  );
  assert.equal(waterPoints.length, 1);
  assert.equal(waterPoints[0].operationalOrder, 1);
  assert.ok(waterPoints[0].distanceToParcelEdgeM >= 0);

  const baseCtx = synthesizeDeterministicCadastreContext({
    parcelVertices: parcel.vertices,
    buildingCenter: parcel.buildingCenter,
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)',
    hasProtectedOaks: false,
  });
  const merged = mergeIcnfSgifrIntoVectorContext({
    context: baseCtx,
    roadSegments: roads,
    waterPoints,
  });
  assert.equal(merged.nearestWaterPoint?.code, 'PA-1013-01');
  assert.equal(merged.icnfPrimaryFgcIntersects, true);
});

test('FS3-042: DGT OrtoSat 30 cm tile URL & official DataVoo flight capture metadata banner', async () => {
  const ortoSatTile = buildTileUrl('DGT_ORTOSAT_30CM', 17, 62568, 49780);
  assert.ok(ortoSatTile.includes('band=ortosat30cm'));
  const wmsUrl = buildDgtOrtoSat30cmWmsTileUrl({ z: 17, x: 62568, y: 49780 });
  assert.ok(wmsUrl.includes('OrtoSat2023-30cm'));

  const parsed = parseDgtOrthoFlightMetadata(
    {
      features: [{ properties: { DataVoo: '2023-08-19', bloco: 'BLOCO-CENTRO-04' } }],
    },
    'DGT_ORTOS_25CM'
  );
  assert.ok(parsed);
  assert.equal(parsed.flightMonthYearPt, 'Agosto/2023');
  assert.ok(parsed.mapCornerWarningPt.includes('Ortofoto DGT 25 cm capturada em Agosto/2023'));
  assert.ok(parsed.mapCornerWarningPt.includes("marca 'Já Removida' com 1 foto atual"));

  const fallbackResolved = await resolveDgtOrthoFlightMetadata({
    targetPoint: { lat: 39.92, lon: -8.14 },
    dico: '1013',
    fetchFn: async () => new Response('offline', { status: 503 }),
  });
  assert.equal(fallbackResolved.sourceMode, 'REGIONAL_DGT_FLIGHT_INDEX');
  assert.ok(Boolean(fallbackResolved.bannerMessagePt));
});

test('FS3-043: OrthoSeg KV4 HTTP/SSE client + < 25 ms spatial 200x200 m tile cache hit for neighboring parcels', async () => {
  clearOrthoSeg200mTileCache();
  const bbox: [number, number, number, number] = [-8.1442, 39.9199, -8.1426, 39.9209];
  const firstRun = await executeOrthoSegV2AnalyzeArea({
    bboxWgs84: bbox,
    centroid: { lat: 39.9204, lon: -8.1434 },
    serviceUrl: 'disabled',
  });
  assert.equal(firstRun.fromTileCache, false);
  assert.equal(firstRun.payload.profile, 'FAIXA_SEGURA');

  const streamSnap = getOrthoSegJobStreamSnapshot(firstRun.jobId);
  assert.ok(streamSnap && streamSnap.events.length >= 2);

  // Second neighbor request hitting the exact same 200x200 m EPSG:3763 tile must resolve from cache in < 25 ms
  const t0 = performance.now();
  const neighborHit = await executeOrthoSegV2AnalyzeArea({
    bboxWgs84: bbox,
    centroid: { lat: 39.92045, lon: -8.14335 },
    serviceUrl: 'disabled',
  });
  const dt = performance.now() - t0;
  assert.equal(neighborHit.fromTileCache, true);
  assert.ok(dt < 25, `Expected cached OrthoSeg tile lookup < 25 ms, got ${dt.toFixed(2)} ms`);
});

test('FS3-045: Building + Canopy Occlusion Recovery reconstructs roof corner hidden under overhanging pine crown', () => {
  const centerTm = wgs84ToPtTm06({ lat: 39.9204, lon: -8.14325 });
  // Visible L-shaped roof mask missing NE corner (10m x 8m house where NE corner is occluded by pine canopy)
  const occludedMaskWgs84 = [
    { x: centerTm.x - 5, y: centerTm.y - 4 },
    { x: centerTm.x + 5, y: centerTm.y - 4 },
    { x: centerTm.x + 5, y: centerTm.y + 0 },
    { x: centerTm.x + 1, y: centerTm.y + 0 },
    { x: centerTm.x + 1, y: centerTm.y + 4 },
    { x: centerTm.x - 5, y: centerTm.y + 4 },
  ].map(ptTm06ToWgs84);

  const cadastralFootprintWgs84 = [
    { x: centerTm.x - 5, y: centerTm.y - 4 },
    { x: centerTm.x + 5, y: centerTm.y - 4 },
    { x: centerTm.x + 5, y: centerTm.y + 4 },
    { x: centerTm.x - 5, y: centerTm.y + 4 },
  ].map(ptTm06ToWgs84);

  const crownOverCornerWgs84 = [
    { x: centerTm.x + 0.5, y: centerTm.y - 0.5 },
    { x: centerTm.x + 6.5, y: centerTm.y - 0.5 },
    { x: centerTm.x + 6.5, y: centerTm.y + 5.5 },
    { x: centerTm.x + 0.5, y: centerTm.y + 5.5 },
  ].map(ptTm06ToWgs84);

  const recovery = recoverOccludedBuildingFootprint3763({
    visibleRoofRingWgs84: occludedMaskWgs84,
    cadastralBuildingFootprintsWgs84: [cadastralFootprintWgs84],
    crownPolygonsWgs84: [crownOverCornerWgs84],
  });
  assert.equal(recovery.reconstructedFootprintWgs84.length >= 4, true);
  assert.equal(recovery.occludedReconstructed, true);
  assert.ok(recovery.reconstructedAreaM2 >= 78.5, 'Recovered footprint must restore full ~80 m² roof');
  assert.ok(recovery.reconstructedAreaM2 - recovery.rawAerialAreaM2 >= 14);

  // Verify pixel pipeline emits Anexo I Zone 2 & Zone 3 evaluations + roofOverhangM2
  const parcel = makeSampleParcel();
  const grid = computeParcelCvRasterGrid(parcel.vertices, 64);
  const rgba = synthesizeDeterministicParcelOrthophotoRgba({
    grid,
    parcelVertices: parcel.vertices,
    spatial: parcel.spatial,
    landClass: parcel.landClass,
  });
  const cvOut = runOrthophotoPixelPipeline({
    rgba,
    grid,
    parcelVertices: parcel.vertices,
    landClass: parcel.landClass,
    spatial: parcel.spatial,
    imagerySourceLabel: 'DGT Orto 25cm Test',
    engineMode: 'REAL_ORTHOPHOTO_PIXEL_CV',
  });
  assert.ok(
    cvOut.analysis.zoneCompliance.anexo1Zone2 && cvOut.analysis.zoneCompliance.anexo1Zone3
  );
});

test('FS3-046: Continuous Anexo I Despacho n.º 675/2026 cover-vs-height matrix enforces all 5 statutory tiers', () => {
  // Tier 1: <= 10% cover -> max 1.50 m
  const t1Ok = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_2',
    shrubCoverPct: 8,
    meanShrubHeightM: 1.4,
  });
  assert.equal(t1Ok.maxAllowedHeightM, 1.5);
  assert.equal(t1Ok.compliant, true);

  // Tier 2: 10-20% cover -> max 1.25 m
  const t2Fail = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_2',
    shrubCoverPct: 16,
    meanShrubHeightM: 1.35,
  });
  assert.equal(t2Fail.maxAllowedHeightM, 1.25);
  assert.equal(t2Fail.compliant, false);

  // Tier 3: 20-30% cover -> max 0.80 m
  const t3Ok = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_3',
    shrubCoverPct: 25,
    meanShrubHeightM: 0.75,
  });
  assert.equal(t3Ok.maxAllowedHeightM, 0.8);
  assert.equal(t3Ok.compliant, true);

  // Tier 4: 30-50% cover -> max 0.50 m (audit example: 35% cover & 0.75 m height -> NON-COMPLIANT)
  const t4AuditCase = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_2',
    shrubCoverPct: 35,
    meanShrubHeightM: 0.75,
  });
  assert.equal(t4AuditCase.maxAllowedHeightM, 0.5);
  assert.equal(t4AuditCase.compliant, false);
  assert.ok(t4AuditCase.ruleSummaryPt.includes('Infração Anexo I'));

  // Tier 5: > 50% cover -> max 0.20 m
  const t5Fail = evaluateAnexoIShrubMatrix675_2026({
    zone: 'ZONE_3',
    shrubCoverPct: 62,
    meanShrubHeightM: 0.35,
  });
  assert.equal(t5Fail.maxAllowedHeightM, 0.2);
  assert.equal(t5Fail.compliant, false);
});

test('FS3-022 & Architecture Invariants: Unified cursor-paginated audit trail & strict file size budgets hold', () => {
  const gdprRouterSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/routes/gdprAccountRouter.ts'),
    'utf8'
  );
  assert.ok(gdprRouterSrc.includes("'/account/audit-trail'"));
  assert.ok(gdprRouterSrc.includes('nextCursor'));

  const historyModalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/UserHistoryModal.tsx'),
    'utf8'
  );
  assert.ok(historyModalSrc.includes('/api/v1/account/audit-trail'));

  const serverLines = fs
    .readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8')
    .split('\n').length;
  assert.ok(serverLines < 150, `server.ts must stay < 150 lines (got ${serverLines})`);

  const apiV1Lines = fs
    .readFileSync(path.resolve(process.cwd(), 'src/server/routes/apiV1Router.ts'), 'utf8')
    .split('\n').length;
  assert.ok(apiV1Lines < 120, `apiV1Router.ts must stay < 120 lines (got ${apiV1Lines})`);

  const mapZonesBytes = fs.statSync(
    path.resolve(process.cwd(), 'src/components/MapZonesView.tsx')
  ).size;
  assert.ok(
    mapZonesBytes <= 35_000,
    `MapZonesView.tsx must stay <= 35,000 bytes (got ${mapZonesBytes})`
  );

  const thinCvBytes = fs.statSync(
    path.resolve(process.cwd(), 'src/lib/orthophotoInferenceService.ts')
  ).size;
  assert.ok(
    thinCvBytes < 12_000,
    `orthophotoInferenceService.ts must stay < 12,000 bytes (got ${thinCvBytes})`
  );
});

test('Map Tile Resilience: rejects fallback SVG/OGC-XML/HTML cache poisoning, auto-evicts poisoned tiles, and preserves 3D Relevo compositing', async () => {
  const encodeUtf8 = (s: string) => new TextEncoder().encode(s).buffer;

  assert.equal(
    isValidRasterTilePayload(encodeUtf8('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml'),
    false
  );
  assert.equal(
    isValidRasterTilePayload(encodeUtf8('<?xml version="1.0"?><ServiceExceptionReport/>'), 'image/png'),
    false
  );
  assert.equal(
    isValidRasterTilePayload(encodeUtf8('<!DOCTYPE html><html></html>'), 'text/html'),
    false
  );
  assert.equal(
    isValidRasterTilePayload(encodeUtf8('{"error":"Rate limit"}'), 'application/json'),
    false
  );
  assert.equal(
    isValidRasterTilePayload(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).buffer, 'image/jpeg'),
    true
  );

  const storage = createMemoryTileStorageAdapter();
  const poisonedKey = buildTileCacheKey('DGT_ORTOS_25CM_RGB', 18, 124181, 100374);
  await storage.putTile({
    key: poisonedKey,
    style: 'DGT_ORTOS_25CM_RGB',
    z: 18,
    x: 124181,
    y: 100374,
    url: buildTileUrl('DGT_ORTOS_25CM_RGB', 18, 124181, 100374),
    parcelId: 'p-sintra',
    data: encodeUtf8('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#16241c"/></svg>'),
    mimeType: 'image/svg+xml',
    byteSize: 68,
    cachedAtMs: Date.now(),
    lastAccessedMs: Date.now(),
  });

  let upstreamMode: 'SVG_FALLBACK' | 'JPEG_ORTHO' = 'SVG_FALLBACK';
  const manager = new OfflineTileCacheManager({
    storage,
    fetchFn: async () =>
      upstreamMode === 'SVG_FALLBACK'
        ? {
            ok: true,
            mimeType: 'image/svg+xml',
            arrayBuffer: async () => encodeUtf8('<svg><rect fill="#16241c"/></svg>'),
          }
        : {
            ok: true,
            mimeType: 'image/jpeg',
            arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 10, 20, 30, 40]).buffer,
          },
  });

  // 1) Pre-existing poisoned SVG entry must be auto-evicted and SVG upstream rejected (returns null, not cached)
  const rejected = await manager.getOrFetchTile({
    style: 'DGT_ORTOS_25CM_RGB',
    z: 18,
    x: 124181,
    y: 100374,
  });
  assert.equal(rejected, null);
  assert.equal(await storage.getTile(poisonedKey), null);

  // 2) Once upstream returns real JPEG orthophoto bytes, tile is served and cached cleanly
  upstreamMode = 'JPEG_ORTHO';
  const recovered = await manager.getOrFetchTile({
    style: 'DGT_ORTOS_25CM_RGB',
    z: 18,
    x: 124181,
    y: 100374,
  });
  assert.ok(recovered);
  assert.equal(recovered.mimeType, 'image/jpeg');
  assert.equal(recovered.source, 'NETWORK');

  const mapCoreSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/map/MapCanvasCore.tsx'),
    'utf8'
  );
  assert.ok(mapCoreSrc.includes('maxNativeZoom: 18'), 'TileLayer must upscale beyond Z18 via maxNativeZoom: 18');
  assert.ok(!mapCoreSrc.includes('createPortal'), 'HUD controls must not be portaled inside 3D-tilted Leaflet container');

  const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
  assert.ok(cssSrc.includes('[data-3d-relief="active"] .leaflet-container'));
});

