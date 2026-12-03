import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { zipSync, strToU8 } from 'fflate';
import {
  validateResolvedDnsAddresses,
  safeOutboundFetch,
} from './urlSafety.ts';
import {
  checkAndConsumeDailyAiQuota,
  resetDailyAiQuotaForTest,
} from '../server/services/geminiAndOllamaService.ts';
import {
  evaluateAnexoIShrubSteppedTable,
  evaluateAnexoIShrubRule,
  resolveStatutoryOuterBufferRadiusM,
} from './pirRules.ts';
import { computeBooleanParcelDecomposition } from './booleanSpatialEngine.ts';
import {
  UpstreamCircuitBreaker,
  SourceCircuitBreakerRegistry,
} from './officialAlertsIngestor.ts';
import {
  parseBupiArchiveBuffer,
  normalizeRingWindingWgs84,
} from './bupiImporter.ts';
import {
  parseDgtClickInspectBundle,
  tileZxyToWebMercatorBbox3857,
  buildDgtOrtos25cmWmsTileUrl,
  evaluateEnvironmentalConstraints,
} from './externalGeoConnectors.ts';
import { resolveTileTemplateUrl } from './offlineTileCache.ts';
import { createApiV1Router } from '../server/routes/apiV1Router.ts';
import {
  INITIAL_CERTIFICATES,
  INITIAL_PARCELS,
  INITIAL_PROVIDERS,
  INITIAL_QUOTES,
} from '../data/seedCatalog.ts';

function buildMinimalShapefilePolygonZ(params: {
  ringXY: Array<[number, number]>;
  zValues: number[];
}): Uint8Array {
  const closed = [...params.ringXY, params.ringXY[0]];
  const closedZ = [...params.zValues, params.zValues[0]];
  const numParts = 1;
  const numPoints = closed.length;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of closed) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  // PolygonZ content: shapeType(4) + bbox(32) + numParts(4) + numPoints(4) + parts(4*1) + points(16*N) + zRange(16) + zArray(8*N)
  const contentByteLen = 4 + 32 + 4 + 4 + 4 * numParts + 16 * numPoints + 16 + 8 * numPoints;
  const totalByteLen = 100 + 8 + contentByteLen;
  const buf = new ArrayBuffer(totalByteLen);
  const dv = new DataView(buf);

  // Main file header (100 bytes)
  dv.setInt32(0, 9994, false); // file code big-endian
  dv.setInt32(24, totalByteLen / 2, false); // file length in 16-bit words big-endian
  dv.setInt32(28, 1000, true); // version little-endian
  dv.setInt32(32, 15, true); // shapeType = 15 (PolygonZ)
  dv.setFloat64(36, minX, true);
  dv.setFloat64(44, minY, true);
  dv.setFloat64(52, maxX, true);
  dv.setFloat64(60, maxY, true);

  // Record 1 header (offset 100, big-endian)
  dv.setInt32(100, 1, false);
  dv.setInt32(104, contentByteLen / 2, false);

  // Record 1 content (offset 108, little-endian)
  let off = 108;
  dv.setInt32(off, 15, true); // PolygonZ
  off += 4;
  dv.setFloat64(off, minX, true);
  dv.setFloat64(off + 8, minY, true);
  dv.setFloat64(off + 16, maxX, true);
  dv.setFloat64(off + 24, maxY, true);
  off += 32;
  dv.setInt32(off, numParts, true);
  dv.setInt32(off + 4, numPoints, true);
  off += 8;
  dv.setInt32(off, 0, true); // part[0] starts at index 0
  off += 4;

  for (const [x, y] of closed) {
    dv.setFloat64(off, x, true);
    dv.setFloat64(off + 8, y, true);
    off += 16;
  }

  // Zmin, Zmax + Z array
  dv.setFloat64(off, 100.0, true);
  dv.setFloat64(off + 8, 180.0, true);
  off += 16;
  for (const z of closedZ) {
    dv.setFloat64(off, z, true);
    off += 8;
  }

  return new Uint8Array(buf);
}

function buildMinimalDbfSingleField(fieldName: string, fieldValue: string): Uint8Array {
  const fieldLen = 24;
  const headerBytes = 32 + 32 + 1; // 1 field descriptor + 0x0D terminator
  const recordBytes = 1 + fieldLen;
  const buf = new Uint8Array(headerBytes + recordBytes + 1);
  const dv = new DataView(buf.buffer);

  buf[0] = 0x03; // dBASE III
  dv.setUint32(4, 1, true); // 1 record
  dv.setUint16(8, headerBytes, true);
  dv.setUint16(10, recordBytes, true);

  // Field descriptor at offset 32
  const nameBytes = strToU8(fieldName.slice(0, 10));
  buf.set(nameBytes, 32);
  buf[32 + 11] = 'C'.charCodeAt(0);
  buf[32 + 16] = fieldLen;
  buf[64] = 0x0d; // header terminator

  // Record 0 at offset 65
  buf[65] = 0x20; // active record
  const paddedVal = fieldValue.padEnd(fieldLen, ' ').slice(0, fieldLen);
  buf.set(strToU8(paddedVal), 66);
  buf[headerBytes + recordBytes] = 0x1a; // EOF
  return buf;
}

test('Sprint 1 Gap Closure (FS2-003, FS2-005, FS2-008): clean public dir, lazy parishes & authFetch', () => {
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'public/assets/aistudio')),
    false,
    'public/assets/aistudio must not exist'
  );

  const catalogSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/data/portugalAdminCatalog.ts'),
    'utf8'
  );
  assert.equal(
    catalogSrc.includes("from './portugalParishesByDico"),
    false,
    'portugalAdminCatalog.ts must not statically bundle portugalParishesByDico.ts'
  );

  for (const relFile of [
    'src/hooks/useRealtimeHazards.ts',
    'src/components/MunicipalSeoPageView.tsx',
    'src/components/TodayCockpitView.tsx',
  ]) {
    const content = fs.readFileSync(path.resolve(process.cwd(), relFile), 'utf8');
    assert.equal(content.includes('authFetch'), true, `${relFile} should use authFetch`);
  }
});

test('FS2-004: Anti-DNS rebinding blocks RFC1918/metadata/loopback IPs and enforces daily AI quotas', async () => {
  assert.equal(validateResolvedDnsAddresses([{ address: '93.184.216.34' }]).valid, true);
  assert.equal(validateResolvedDnsAddresses([{ address: '127.0.0.1' }]).valid, false);
  assert.equal(validateResolvedDnsAddresses([{ address: '169.254.169.254' }]).valid, false);
  assert.equal(validateResolvedDnsAddresses([{ address: '10.14.2.9' }]).valid, false);
  assert.equal(validateResolvedDnsAddresses([{ address: '192.168.1.20' }]).valid, false);
  assert.equal(validateResolvedDnsAddresses([{ address: '::ffff:127.0.0.1' }]).valid, false);

  await assert.rejects(
    () => safeOutboundFetch('https://169.254.169.254/latest/meta-data/'),
    /bloqueado|metadados|privado|loopback|não permitido/i
  );

  resetDailyAiQuotaForTest();
  const q1 = await checkAndConsumeDailyAiQuota({
    actorKey: 'uid:tester-quota',
    imagesCount: 2,
    estimatedTokens: 2000,
    maxDailyImages: 3,
    maxDailyTokens: 5000,
  });
  assert.equal(q1.allowed, true);
  assert.equal(q1.remainingImages, 1);

  const q2 = await checkAndConsumeDailyAiQuota({
    actorKey: 'uid:tester-quota',
    imagesCount: 2,
    estimatedTokens: 2000,
    maxDailyImages: 3,
    maxDailyTokens: 5000,
  });
  assert.equal(q2.allowed, false);
  assert.match(q2.reasonPt ?? '', /Quota diária/i);
  resetDailyAiQuotaForTest();
});

test('FS2-010: Anexo I Quadro 1 stepped shrub matrix, agricultural 10m exception & 10m timber depot buffer', () => {
  const stepLowCover = evaluateAnexoIShrubSteppedTable({
    shrubCoverPct: 15,
    measuredHeightCm: 110,
    zone: 'ZONE_3',
  });
  assert.equal(stepLowCover.maxAllowedHeightCm, 125);
  assert.equal(stepLowCover.compliant, true);

  const stepMidCover = evaluateAnexoIShrubSteppedTable({
    shrubCoverPct: 28,
    measuredHeightCm: 80,
    zone: 'ZONE_3',
  });
  assert.equal(stepMidCover.maxAllowedHeightCm, 75);
  assert.equal(stepMidCover.compliant, false);

  const stepDenseStepped = evaluateAnexoIShrubSteppedTable({
    shrubCoverPct: 62,
    measuredHeightCm: 35,
    zone: 'ZONE_3',
  });
  assert.equal(stepDenseStepped.requiresCoverThinning, true);

  const stepDenseCover = evaluateAnexoIShrubRule({
    soilRegime: 'FOREST_UNDERSTORY',
    shrubCoverPct: 62,
    measuredHeightCm: 35,
    zone: 'ZONE_3',
  });
  assert.equal(stepDenseCover.maxAllowedHeightCm, 20);
  assert.equal(stepDenseCover.compliant, false);

  assert.equal(
    resolveStatutoryOuterBufferRadiusM({
      landClass: 'FOREST_SCRUB',
      cosDominantClass: 'EXCLUSIVE_AGRICULTURE',
    }),
    10
  );
  assert.equal(
    resolveStatutoryOuterBufferRadiusM({
      landClass: 'FOREST_SCRUB',
      isSettlementInterface100m: true,
    }),
    100
  );

  const sampleParcel = INITIAL_PARCELS[0];
  const depotCenter = sampleParcel.spatial.centroidWgs84;
  const fgcWithDepot = computeBooleanParcelDecomposition({
    vertices: sampleParcel.vertices,
    buildingCenter: sampleParcel.buildingCenter,
    landClass: sampleParcel.landClass,
    hasEredesLine: sampleParcel.hasEredesLine,
    eredesType: sampleParcel.eredesType,
    vectorContext: {
      detectedAtIso: new Date().toISOString(),
      sourceMode: 'SYNTHESIZED_CADASTRE',
      sourceSummaryPt: 'Teste Estaleiro Madeireiro',
      searchRadiusM: 100,
      buildings: [],
      easements: [],
      exemptFeatures: [],
      timberDepots: [
        {
          id: 'depot-1',
          label: 'Carregadouro Florestal Norte',
          footprint: [
            { lat: depotCenter.lat - 0.00004, lon: depotCenter.lon - 0.00004 },
            { lat: depotCenter.lat - 0.00004, lon: depotCenter.lon + 0.00004 },
            { lat: depotCenter.lat + 0.00004, lon: depotCenter.lon + 0.00004 },
            { lat: depotCenter.lat + 0.00004, lon: depotCenter.lon - 0.00004 },
          ],
          bufferRadiusM: 10,
          source: 'USER_DEFINED',
        },
      ],
    },
  });
  assert.equal(
    (fgcWithDepot.decompositionMeta?.timberDepotBuffer10mM2 ?? 0) > 50,
    true,
    '10 m timber depot fuel-break ring must be computed in EPSG:3763'
  );
});

test('FS2-014: UpstreamCircuitBreaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and preserves valid cache on OGC XML exception', () => {
  let fakeNow = 1_700_000_000_000;
  const registry = new SourceCircuitBreakerRegistry({
    failureThreshold: 2,
    cooldownMs: 30_000,
    nowFn: () => fakeNow,
  });
  const dgtBreaker = registry.getBreaker<string[]>('dgt-wfs');

  const okRes = dgtBreaker.recordRawBodyAndClassify(200, '["parcel-101"]', (txt) =>
    JSON.parse(txt) as string[]
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.dataIntegrity, 'OFFICIAL_LIVE');
  assert.equal(dgtBreaker.getState(), 'CLOSED');

  // HTTP 200 with OGC ServiceExceptionReport XML must be treated as failure and return cached data with DEGRADED_STALE
  const err1 = dgtBreaker.recordRawBodyAndClassify(
    200,
    '<?xml version="1.0"?><ServiceExceptionReport><ServiceException>Layer busy</ServiceException></ServiceExceptionReport>'
  );
  assert.equal(err1.ok, false);
  assert.equal(err1.dataIntegrity, 'DEGRADED_STALE');
  assert.deepEqual(err1.data, ['parcel-101']);
  assert.equal(dgtBreaker.getState(), 'CLOSED'); // 1st failure < threshold 2

  const err2 = dgtBreaker.recordRawBodyAndClassify(503, 'Service Unavailable');
  assert.equal(err2.state, 'OPEN');
  assert.equal(dgtBreaker.canAttemptRequest(), false);

  // Advance clock past cooldown -> HALF_OPEN
  fakeNow += 31_000;
  assert.equal(dgtBreaker.getState(), 'HALF_OPEN');
  assert.equal(dgtBreaker.canAttemptRequest(), true);

  // Recovery closes circuit
  dgtBreaker.recordSuccess(['parcel-102']);
  assert.equal(dgtBreaker.getState(), 'CLOSED');
});

test('FS2-015 & FS2-017: PostGIS schema contains subdivided COS, CLUSTER, partial GIST indexes, ST_Force2D and MultiPolygon neighbor_complaints', () => {
  const sql = fs.readFileSync(path.resolve(process.cwd(), 'db/schema_postgis.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS subdivided_land_cover_zones/i);
  assert.match(sql, /CLUSTER\s+(?:faixasegura\.)?subdivided_hazard_zones\s+USING\s+idx_subdivided_hazard_geom/i);
  assert.match(sql, /idx_subdivided_hazard_critical_partial/i);
  assert.match(sql, /ST_Force2D/i);
  assert.match(sql, /neighbor_geom_3763\s+GEOMETRY\(MultiPolygon,\s*3763\)/i);
});

test('FS2-031: Multi-format BUPi importer handles Shapefile .zip (PolygonZ + Datum 73 .prj + .dbf), .kmz, INSPIRE MultiSurface .gml & RFC 7946 winding', async () => {
  // 1. Shapefile (.shp PolygonZ + .dbf + .prj Datum 73 EPSG:27493) inside .zip
  const shpBytes = buildMinimalShapefilePolygonZ({
    ringXY: [
      [-92000, -102000],
      [-91940, -102000],
      [-91940, -101940],
      [-92000, -101940],
    ],
    zValues: [145.2, 146.8, 149.1, 144.7],
  });
  const dbfBytes = buildMinimalDbfSingleField('RGG_ID', 'RGG-2026-SHP73');
  const prjText =
    'PROJCS["Datum_73_Hayford_Gauss_IPCC",GEOGCS["GCS_Datum_73",DATUM["D_Datum_73",SPHEROID["International_1924",6378388.0,297.0]]],PROJECTION["Transverse_Mercator"],UNIT["Meter",1.0]]';

  const zippedShp = zipSync({
    'predio_d73.shp': shpBytes,
    'predio_d73.dbf': dbfBytes,
    'predio_d73.prj': strToU8(prjText),
  });

  const parsedShp = parseBupiArchiveBuffer('predio_d73.zip', zippedShp);
  assert.equal(parsedShp.sourceFormat, 'SHAPEFILE');
  assert.equal(parsedShp.detectedCrs, 'EPSG:27493');
  assert.equal(parsedShp.bupiRggCode, 'RGG-2026-SHP73');
  assert.equal(parsedShp.verticesWgs84.length >= 4, true);
  assert.equal(
    parsedShp.verticesWgs84[0].lat > 36.5 && parsedShp.verticesWgs84[0].lat < 42.5,
    true
  );

  // 2. KMZ compressed KML with 3D Z coordinates
  const kmlDoc = `<?xml version="1.0" encoding="UTF-8"?>
    <kml xmlns="http://www.opengis.net/kml/2.2">
      <Placemark>
        <name>RGG-2026-KMZ01</name>
        <Polygon><outerBoundaryIs><LinearRing><coordinates>
          -9.4625,38.7980,215.4 -9.4618,38.7980,216.0 -9.4618,38.7986,218.2 -9.4625,38.7986,214.9 -9.4625,38.7980,215.4
        </coordinates></LinearRing></outerBoundaryIs></Polygon>
      </Placemark>
    </kml>`;
  const kmzBytes = zipSync({ 'doc.kml': strToU8(kmlDoc) });
  const parsedKmz = parseBupiArchiveBuffer('parcela_sintra.kmz', kmzBytes);
  assert.equal(parsedKmz.sourceFormat, 'KMZ');
  assert.equal(parsedKmz.bupiRggCode, 'RGG-2026-KMZ01');
  assert.equal(parsedKmz.verticesWgs84.length, 4);

  // 3. INSPIRE MultiSurface GML with 2 non-contiguous polygons and srsDimension="3"
  const gmlMulti = `<?xml version="1.0" encoding="UTF-8"?>
    <FeatureCollection xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:cp="http://inspire.ec.europa.eu/schemas/cp/4.0">
      <cp:nationalCadastralReference>RGG-2026-GMLMP</cp:nationalCadastralReference>
      <gml:MultiSurface srsName="urn:ogc:def:crs:EPSG::3763">
        <gml:surfaceMember>
          <gml:Polygon><gml:exterior><gml:LinearRing>
            <gml:posList srsDimension="3">-96000 -104000 120 -95930 -104000 121 -95930 -103930 123 -96000 -103930 122 -96000 -104000 120</gml:posList>
          </gml:LinearRing></gml:exterior></gml:Polygon>
        </gml:surfaceMember>
        <gml:surfaceMember>
          <gml:Polygon><gml:exterior><gml:LinearRing>
            <gml:posList srsDimension="3">-95800 -104000 118 -95760 -104000 118 -95760 -103960 119 -95800 -103960 119 -95800 -104000 118</gml:posList>
          </gml:LinearRing></gml:exterior></gml:Polygon>
        </gml:surfaceMember>
      </gml:MultiSurface>
    </FeatureCollection>`;
  const parsedGml = parseBupiArchiveBuffer('inspire_multipolygon.gml', strToU8(gmlMulti));
  assert.equal(parsedGml.sourceFormat, 'GML');
  assert.equal(parsedGml.detectedCrs, 'EPSG:3763');
  assert.equal(parsedGml.multiPolygonRingsWgs84.length, 2);

  // 4. Clockwise exterior ring normalized to CCW (RFC 7946)
  const cwRing = [
    { lat: 38.798, lon: -9.463 },
    { lat: 38.799, lon: -9.463 },
    { lat: 38.799, lon: -9.462 },
    { lat: 38.798, lon: -9.462 },
  ];
  const ccw = normalizeRingWindingWgs84(cwRing, false);
  let shoelace = 0;
  for (let i = 0; i < ccw.length; i++) {
    const a = ccw[i];
    const b = ccw[(i + 1) % ccw.length];
    shoelace += a.lon * b.lat - b.lon * a.lat;
  }
  assert.equal(shoelace > 0, true, 'Normalized exterior ring must be counter-clockwise');
});

test('FS2-037, FS2-039, FS2-040 & FS2-042: Geo connectors, DGT 25cm RGB/NIR tiles, E-REDES corridors & APA/ICNF constraints API', async () => {
  // Pure unit checks
  const bbox3857 = tileZxyToWebMercatorBbox3857(17, 62090, 50112);
  assert.equal(bbox3857.length, 4);
  assert.equal(bbox3857[2] > bbox3857[0] && bbox3857[3] > bbox3857[1], true);

  const nirUrl = buildDgtOrtos25cmWmsTileUrl({ z: 17, x: 62090, y: 50112, band: 'nir' });
  assert.match(nirUrl, /Ortos2023-25cm-FC/);
  assert.match(nirUrl, /SRS=EPSG:3857/);

  assert.match(resolveTileTemplateUrl('DGT_ORTOS_25CM_RGB'), /\/api\/v1\/geo\/dgt-ortos-wms\?band=rgb/);
  assert.match(resolveTileTemplateUrl('DGT_ORTOS_25CM_NIR'), /\/api\/v1\/geo\/dgt-ortos-wms\?band=nir/);

  const clickBundle = parseDgtClickInspectBundle({
    targetPoint: { lat: 38.7984, lon: -9.4621 },
    cosJson: { features: [{ properties: { COS23_n1_C: '2.1.1', COS23_n1_L: 'Pomares e Vinhas' } }] },
    crusJson: { features: [{ properties: { classe_2021: 'Solo Rustico' } }] },
    caopJson: { features: [{ properties: { dicofre: '111105', freguesia: 'Colares', municipio: 'Sintra' } }] },
  });
  assert.equal(clickBundle.cosDominantClass, 'EXCLUSIVE_AGRICULTURE');
  assert.equal(clickBundle.statutoryOuterRadiusM, 10);
  assert.equal(clickBundle.recommendedLandClass, 'AGRICULTURE');
  assert.equal(clickBundle.caopAdmin.dicofre, '111105');

  const envEval = evaluateEnvironmentalConstraints({
    hasLocalRiparianFeature: true,
    hasProtectedOaks: true,
    isPriorityParish: true,
    avgSlopePct: 24,
  });
  assert.equal(envEval.apaWaterDomain10m.intersectsWaterline, true);
  assert.equal(envEval.icnfConservation.hasProtectedQuercus, true);
  assert.equal(envEval.cadernoEncargosDirectivesPt.length >= 3, true);

  // Express integration tests on /api/v1
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1',
    createApiV1Router({
      parcelsStore: structuredClone(INITIAL_PARCELS),
      certificatesStore: structuredClone(INITIAL_CERTIFICATES),
      neighborComplaintsStore: [],
      providersStore: structuredClone(INITIAL_PROVIDERS),
      quotesStore: structuredClone(INITIAL_QUOTES),
      hitlFeedbackStore: [],
      persistQuoteLead: async () => true,
    })
  );

  const srv = app.listen(0);
  try {
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}/api/v1`;

    const wmsDesc = await fetch(`${base}/geo/dgt-ortos-wms?band=nir&z=17&x=62090&y=50112&mode=descriptor`);
    assert.equal(wmsDesc.status, 200);
    const wmsJson = (await wmsDesc.json()) as { band: string; wmsTileUrl: string };
    assert.equal(wmsJson.band, 'nir');
    assert.match(wmsJson.wmsTileUrl, /EPSG:3857/);

    const eredesRes = await fetch(`${base}/geo/eredes-corridors?parcelId=${INITIAL_PARCELS[0].id}`);
    assert.equal(eredesRes.status, 200);
    const eredesJson = (await eredesRes.json()) as { thirdPartyEasementM2: number; legalBasisPt: string };
    assert.equal(typeof eredesJson.thirdPartyEasementM2, 'number');
    assert.match(eredesJson.legalBasisPt, /DL n\.º 82\/2021/);

    const envRes = await fetch(`${base}/geo/environmental-constraints?parcelId=${INITIAL_PARCELS[0].id}`);
    assert.equal(envRes.status, 200);
    const envJson = (await envRes.json()) as { cadernoEncargosDirectivesPt: string[] };
    assert.equal(Array.isArray(envJson.cadernoEncargosDirectivesPt), true);
    assert.equal(envJson.cadernoEncargosDirectivesPt.length >= 2, true);
  } finally {
    srv.close();
  }
});
