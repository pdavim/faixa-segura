import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { INITIAL_PARCELS } from '../data/seedCatalog.ts';
import {
  buildSpatialWorkerTransferList,
  cancelPendingSpatialCvJobs,
  runLocalCvOffThread,
} from './spatialWorkerClient.ts';
import {
  DEFAULT_TILE_PREFETCH_CONCURRENCY,
  MIN_FREE_STORAGE_BYTES,
  OfflineTileCacheManager,
  createMemoryTileStorageAdapter,
} from './offlineTileCache.ts';
import {
  CONTINENTAL_PORTUGAL_MAGNETIC_DECLINATION_DEG,
  normalizeCompassHeadingWithDeclination,
  smoothGpsFixWeightedByAccuracy,
} from '../components/FieldBoundaryWalkerModal.tsx';
import {
  readJpegExifOrientationTag,
  resolvePhotoOrientationLock,
} from '../components/BeforeAfterCurtainSlider.tsx';
import { buildAndStageOfflineParcel } from './offlineParcelBuilder.ts';
import {
  createMemoryOfflineStorageAdapter,
  loadPendingMutations,
} from './offlineStorage.ts';
import {
  reconcileWorkspaceParcelsWithRemote,
  syncWorkspaceParcelToCanonicalApi,
} from './userWorkspaceStore.ts';
import {
  clearDgtLidar50cmTileCache,
  computeChmAndSlopeFromMdtMdsGrids,
  fetchDgtLidar50cmChmWindow,
  parseTiffIfdHeaderFromRangeBytes,
  selectLatestDgtLidarStacAssets,
} from './externalGeoConnectors.ts';
import {
  classifyFourBandRgbnAndChmStratum,
  clearOrthoSeg200mTileCache,
  enumerate200mSpatialTileKeysForBbox,
  executeOrthoSegV2AnalyzeArea,
  getOrthoSegJobStreamSnapshot,
  parseOrthoSegSseChunk,
} from '../server/services/orthophotoServerInference.ts';
import {
  computeParcelCvRasterGrid,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
} from './orthophotoCvPipeline.ts';
import {
  CrownSpatialRTree,
  computeCanopyOverhangAndPropagationGraph,
  computeParcelFgc,
  ptTm06ToWgs84,
  wgs84ToPtTm06,
} from './spatialEngine.ts';
import {
  attachPorchOrAnnexToBuilding,
  regularizeBuildingFootprintOrthogonal,
  regularizeParcelBuildingById,
} from './assistedMapEditor.ts';
import {
  mergeExternalOfficialVectorsIntoContext,
  synthesizeDeterministicCadastreContext,
} from './vectorContextIngestor.ts';
import { projectWgs84ToPtTm06Exact } from './booleanSpatialEngine.ts';
import type { DetectedTreeCrown } from '../types/domain.ts';

test('Sprint 1 & 2 Residual Closures (FS2-005, FS2-007, FS2-019, FS2-020, FS2-040, FS2-042)', () => {
  // FS2-005: Temporary AI Studio paste directory must not pollute public/assets
  const pollutedDir = path.resolve(process.cwd(), 'public/assets/aistudio');
  assert.equal(fs.existsSync(pollutedDir), false, 'public/assets/aistudio must remain removed');

  // FS2-019: ParcelPolygonMapModal touch-none & modalMapActive scroll-bleed isolation
  const polyModalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ParcelPolygonMapModal.tsx'),
    'utf8'
  );
  assert.ok(polyModalSrc.includes('touch-none'));
  assert.ok(polyModalSrc.includes('modalMapActive'));

  // FS2-020: QrCertificateScannerModal immediate offline Ed25519 verification + History badge
  const qrModalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/QrCertificateScannerModal.tsx'),
    'utf8'
  );
  assert.ok(qrModalSrc.includes('verifyCertificateOfflineWithJwksOrPem'));
  assert.ok(qrModalSrc.includes('qr-offline-ed25519-history-badge'));

  // FS2-007: MapZonesView lazy-loads FieldBoundaryWalkerModal
  const mapZonesSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/MapZonesView.tsx'),
    'utf8'
  );
  assert.ok(mapZonesSrc.includes("import('./FieldBoundaryWalkerModal.tsx')"));

  // FS2-040 & FS2-042: Merge E-REDES Open Data + APA 10m WFS + ICNF RNAP polygons into vectorContext & boolean FGC
  const sampleParcel = INITIAL_PARCELS[0];
  const baseCtx = synthesizeDeterministicCadastreContext({
    parcelVertices: sampleParcel.vertices,
    buildingCenter: sampleParcel.buildingCenter,
    hasEredesLine: false,
  });
  const baseSpatial = computeParcelFgc({
    vertices: sampleParcel.vertices,
    buildingCenter: sampleParcel.buildingCenter,
    landClass: sampleParcel.landClass,
    hasEredesLine: false,
    vectorContext: baseCtx,
  });

  const c = sampleParcel.buildingCenter;
  const mergedCtx = mergeExternalOfficialVectorsIntoContext({
    baseContext: baseCtx,
    eredesLines: [
      {
        id: 'eredes-live-30kv',
        voltageKv: 30,
        centerline: [
          { lat: c.lat - 0.00025, lon: c.lon - 0.00035 },
          { lat: c.lat + 0.00025, lon: c.lon + 0.00035 },
        ],
      },
    ],
    apaWaterways: [
      {
        id: 'apa-stream-10m',
        name: 'Ribeira de Colares (APA)',
        centerline: [
          { lat: c.lat - 0.0002, lon: c.lon + 0.0002 },
          { lat: c.lat + 0.0002, lon: c.lon - 0.0002 },
        ],
      },
    ],
    icnfProtectedPolygons: [
      {
        id: 'icnf-sintra-cascais',
        designationPt: 'PN Sintra-Cascais (RNAP)',
        polygon: [
          { lat: c.lat + 0.0001, lon: c.lon + 0.0001 },
          { lat: c.lat + 0.00028, lon: c.lon + 0.0001 },
          { lat: c.lat + 0.00028, lon: c.lon + 0.00028 },
        ],
      },
    ],
  });

  assert.ok(mergedCtx.easements.some((e) => e.source === 'EREDES_OPENDATA'));
  assert.ok(mergedCtx.exemptFeatures.some((f) => f.source === 'APA_SNIRH_WFS'));
  assert.ok(mergedCtx.exemptFeatures.some((f) => f.source === 'ICNF_RNAP_RN2000'));

  const mergedSpatial = computeParcelFgc({
    vertices: sampleParcel.vertices,
    buildingCenter: sampleParcel.buildingCenter,
    landClass: sampleParcel.landClass,
    hasEredesLine: false,
    vectorContext: mergedCtx,
  });
  assert.ok(mergedSpatial.thirdPartyEasementM2 > baseSpatial.thirdPartyEasementM2);
  assert.ok(
    mergedSpatial.thirdPartyEasementM2 + (mergedSpatial.decompositionMeta?.riparianProtectedM2 ?? 0) >
      baseSpatial.thirdPartyEasementM2 + (baseSpatial.decompositionMeta?.riparianProtectedM2 ?? 0)
  );
  assert.ok(mergedSpatial.mandatoryCleanAreaM2 < baseSpatial.mandatoryCleanAreaM2);
});

test('FS2-009: Zero-copy Transferable list & AbortSignal cancellation in spatialWorkerClient', async () => {
  const rgbaBuf = new ArrayBuffer(1024);
  const nirBuf = new ArrayBuffer(256);
  const chmBuf = new ArrayBuffer(512);
  const transfers = buildSpatialWorkerTransferList({
    rgbaBuffer: rgbaBuf,
    nirBuffer: nirBuf,
    lidarChmBuffer: chmBuf,
    bytes: new Uint8Array(rgbaBuf), // duplicate buffer must be deduplicated
  });
  assert.equal(transfers.length, 3);
  assert.ok(transfers.includes(rgbaBuf));
  assert.ok(transfers.includes(nirBuf));
  assert.ok(transfers.includes(chmBuf));

  const preAborted = new AbortController();
  preAborted.abort();
  const sampleParcel = INITIAL_PARCELS[0];
  await assert.rejects(
    () =>
      runLocalCvOffThread(
        {
          parcelVertices: sampleParcel.vertices,
          landClass: sampleParcel.landClass,
          spatial: sampleParcel.spatial,
        },
        { signal: preAborted.signal }
      ),
    (err: Error) => err.name === 'AbortError'
  );
  cancelPendingSpatialCvJobs();
});

test('FS2-012: OfflineTileCacheManager concurrency pool (<= 4), < 200 MB preflight guard & LRU purge', async () => {
  assert.equal(DEFAULT_TILE_PREFETCH_CONCURRENCY, 4);
  assert.equal(MIN_FREE_STORAGE_BYTES, 200 * 1024 * 1024);

  const storage = createMemoryTileStorageAdapter();
  let activeInFlight = 0;
  let peakInFlight = 0;

  const manager = new OfflineTileCacheManager({
    storage,
    isOnline: () => true,
    estimateStorageFn: async () => ({
      usage: 100 * 1024 * 1024,
      quota: 600 * 1024 * 1024, // 500 MB free >= 200 MB
    }),
    fetchFn: async () => {
      activeInFlight++;
      peakInFlight = Math.max(peakInFlight, activeInFlight);
      await new Promise((r) => setTimeout(r, 8));
      activeInFlight--;
      return {
        ok: true,
        mimeType: 'image/png',
        arrayBuffer: async () => new Uint8Array(64).buffer,
      };
    },
  });

  const snap = await manager.downloadParcelSnapshot(INITIAL_PARCELS[0], undefined, {
    zoomLevels: [16],
    styles: ['ORTHOPHOTO', 'VECTOR'],
    concurrency: 12, // Requested 12 must still clamp strictly to 4!
  });
  assert.ok(snap.tileCount > 0);
  assert.ok(peakInFlight <= 4, `Expected peak concurrency <= 4, got ${peakInFlight}`);

  // Preflight < 200 MB free space must abort cleanly after LRU purge attempt
  const lowSpaceManager = new OfflineTileCacheManager({
    storage,
    isOnline: () => true,
    estimateStorageFn: async () => ({
      usage: 900 * 1024 * 1024,
      quota: 1000 * 1024 * 1024, // Only 100 MB free (< 200 MB)
    }),
    fetchFn: async () => ({
      ok: true,
      mimeType: 'image/png',
      arrayBuffer: async () => new Uint8Array(64).buffer,
    }),
  });

  await assert.rejects(
    () => lowSpaceManager.downloadParcelSnapshot(INITIAL_PARCELS[0], undefined, { zoomLevels: [15] }),
    /Espaço livre insuficiente/
  );
});

test('FS2-021: Compass magnetic declination (-1.6° Continental PT) & accuracy-weighted GNSS smoothing', () => {
  assert.equal(CONTINENTAL_PORTUGAL_MAGNETIC_DECLINATION_DEG, -1.6);
  assert.equal(normalizeCompassHeadingWithDeclination(360), 358.4);
  assert.equal(normalizeCompassHeadingWithDeclination(1.0), 359.4);
  assert.equal(normalizeCompassHeadingWithDeclination(91.6), 90.0);

  const highPrecisionFix = smoothGpsFixWeightedByAccuracy(null, {
    lat: 38.7984,
    lon: -9.4621,
    accuracyM: 3.0,
  });
  // Noisy canopy multipath spike (accuracy 30 m) 0.0020° away (~220 m) must barely move the 3 m fix
  const afterMultipathSpike = smoothGpsFixWeightedByAccuracy(highPrecisionFix, {
    lat: 38.8004,
    lon: -9.4601,
    accuracyM: 30.0,
  });
  assert.ok(
    Math.abs(afterMultipathSpike.lat - 38.7984) < 0.00005,
    'High-accuracy fix must dominate noisy 30m multipath spike'
  );
});

test('FS2-023: Transactional offline outbox blocks remote hydration overwrite until HTTP 200', async () => {
  const offlineStore = createMemoryOfflineStorageAdapter();
  const { parcel: fieldParcel, pendingMutations } = await buildAndStageOfflineParcel({
    storage: offlineStore,
    label: 'Quinta dos Sobreiros (Estrema GPS)',
    dico: '1111',
    uid: 'user-field-1',
    nowMs: 1765000000000,
  });

  assert.equal(fieldParcel.dirtyOffline, true);
  assert.equal(pendingMutations.length, 1);
  assert.equal(pendingMutations[0].targetId, fieldParcel.id);

  // Simulate stale remote snapshot trying to overwrite the field-edited parcel
  const staleServerVersion = {
    ...fieldParcel,
    label: 'Versão Antiga Servidor',
    dirtyOffline: false,
    clientRevision: fieldParcel.clientRevision,
  };

  const reconciled = reconcileWorkspaceParcelsWithRemote({
    localParcels: [fieldParcel],
    remoteParcels: [staleServerVersion],
    pendingOutboxParcelIds: pendingMutations.map((m) => m.targetId),
  });
  assert.equal(reconciled.parcels[0].label, 'Quinta dos Sobreiros (Estrema GPS)');
  assert.equal(reconciled.parcels[0].dirtyOffline, true);

  // Confirm HTTP 200 sync clears dirtyOffline and drains pendingMutations outbox
  const syncOutcome = await syncWorkspaceParcelToCanonicalApi(fieldParcel, {
    offlineStorage: offlineStore,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ...fieldParcel, clientRevision: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  });
  assert.equal(syncOutcome.ok, true);
  assert.equal(syncOutcome.parcel?.dirtyOffline, false);

  const remainingOutbox = await loadPendingMutations(offlineStore);
  assert.equal(remainingOutbox.length, 0);
});

test('FS2-024: EXIF 0x0112 orientation parser & 3:4 / 4:3 Before-After lock', () => {
  // Construct minimal valid JPEG with APP1 Exif\0\0 little-endian TIFF header + tag 0x0112 = 6 (90° CW portrait)
  const buf = new Uint8Array(44);
  const view = new DataView(buf.buffer);
  buf[0] = 0xff;
  buf[1] = 0xd8; // SOI
  buf[2] = 0xff;
  buf[3] = 0xe1; // APP1
  view.setUint16(4, 36, false); // APP1 length (big-endian)
  // "Exif\0\0" at offset 6..11
  buf.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
  // Little-endian TIFF header at offset 12
  buf[12] = 0x49;
  buf[13] = 0x49; // "II"
  view.setUint16(14, 42, true);
  view.setUint32(16, 8, true); // IFD0 offset = 8 -> byte 20
  view.setUint16(20, 1, true); // 1 IFD entry at byte 22
  view.setUint16(22, 0x0112, true); // Tag: Orientation
  view.setUint16(24, 3, true); // Type: SHORT
  view.setUint32(26, 1, true); // Count: 1
  view.setUint16(30, 6, true); // Value: 6 (Rotated 90° CW)
  buf[40] = 0xff;
  buf[41] = 0xd9; // EOI

  const orientation = readJpegExifOrientationTag(buf);
  assert.equal(orientation, 6);

  // Raw sensor 4032x3024 with EXIF orientation 6 becomes 3024x4032 -> PORTRAIT_3_4
  const lockPortrait = resolvePhotoOrientationLock({
    width: 4032,
    height: 3024,
    exifOrientation: orientation,
  });
  assert.equal(lockPortrait.mode, 'PORTRAIT_3_4');
  assert.equal(lockPortrait.aspectRatioLabel, '3:4');

  const lockLandscape = resolvePhotoOrientationLock({
    width: 4032,
    height: 3024,
    exifOrientation: 1,
  });
  assert.equal(lockLandscape.mode, 'LANDSCAPE_4_3');
  assert.equal(lockLandscape.aspectRatioLabel, '4:3');
});

test('FS2-038: DGT LiDAR 50 cm STAC revision selector, COG Range IFD parser & CHM/Horn slope', async () => {
  clearDgtLidar50cmTileCache();

  const stacMock = {
    type: 'FeatureCollection',
    features: [
      {
        id: 'MDT_2m_v03',
        collection: 'MDT-2m',
        assets: { data: { href: 'https://cdd.dgterritorio.gov.pt/cog/MDT_2m_v03.tif' } },
      },
      {
        id: 'MDT_50cm_v01',
        collection: 'MDT-50cm',
        assets: { data: { href: 'https://cdd.dgterritorio.gov.pt/cog/MDT_50cm_v01.tif' } },
      },
      {
        id: 'MDT_50cm_v02',
        collection: 'MDT-50cm',
        assets: { data: { href: 'https://cdd.dgterritorio.gov.pt/cog/MDT_50cm_v02.tif' } },
      },
      {
        id: 'MDS_50cm_v02',
        collection: 'MDS-50cm',
        assets: { data: { href: 'https://cdd.dgterritorio.gov.pt/cog/MDS_50cm_v02.tif' } },
      },
    ],
  };

  const selected = selectLatestDgtLidarStacAssets(stacMock);
  assert.equal(selected.gsdCm, 50);
  assert.equal(selected.revisionTag, 'v02');
  assert.ok(selected.mdtCogUrl.endsWith('MDT_50cm_v02.tif'));
  assert.ok(selected.mdsCogUrl.endsWith('MDS_50cm_v02.tif'));

  // Build synthetic TIFF header for HTTP Range IFD0 parsing
  const tiffBytes = new Uint8Array(96);
  const tv = new DataView(tiffBytes.buffer);
  tiffBytes[0] = 0x49;
  tiffBytes[1] = 0x49;
  tv.setUint16(2, 42, true);
  tv.setUint32(4, 8, true);
  tv.setUint16(8, 4, true); // 4 IFD entries
  const writeEntry = (idx: number, tag: number, val: number) => {
    const b = 10 + idx * 12;
    tv.setUint16(b, tag, true);
    tv.setUint16(b + 2, 4, true);
    tv.setUint32(b + 4, 1, true);
    tv.setUint32(b + 8, val, true);
  };
  writeEntry(0, 256, 2000); // ImageWidth
  writeEntry(1, 257, 2000); // ImageLength
  writeEntry(2, 324, 4096); // TileOffsets
  writeEntry(3, 325, 2304); // TileByteCounts

  const parsedIfd = parseTiffIfdHeaderFromRangeBytes(tiffBytes);
  assert.equal(parsedIfd.validTiff, true);
  assert.equal(parsedIfd.imageWidth, 2000);
  assert.equal(parsedIfd.firstTileOffset, 4096);

  // Exact CHM = MDS - MDT + Horn 3x3 slope
  const mdt = new Float32Array([
    100, 100.1, 100.2,
    100, 100.1, 100.2,
    100, 100.1, 100.2,
  ]);
  const mds = new Float32Array([
    100.2, 101.6, 109.7,
    100.2, 101.6, 109.7,
    100.2, 101.6, 109.7,
  ]);
  const stats = computeChmAndSlopeFromMdtMdsGrids({
    mdtMeters: mdt,
    mdsMeters: mds,
    width: 3,
    height: 3,
    cellSizeM: 0.5,
  });
  assert.equal(stats.maxChmM, 9.5);
  assert.equal(stats.avgSlopePct, 20);

  const firstWin = await fetchDgtLidar50cmChmWindow({
    vertices: INITIAL_PARCELS[0].vertices,
    stacJsonOverride: stacMock,
  });
  assert.equal(firstWin.fromCache, false);
  assert.equal(firstWin.gsdCm, 50);

  const secondWin = await fetchDgtLidar50cmChmWindow({
    vertices: INITIAL_PARCELS[0].vertices,
    stacJsonOverride: stacMock,
  });
  assert.equal(secondWin.fromCache, true);
});

test('FS2-043: OrthoSeg v2 analyze-area FAIXA_SEGURA contract, 200m tile cache (< 25 ms) & SSE stream', async () => {
  clearOrthoSeg200mTileCache();

  const p = INITIAL_PARCELS[0];
  const grid = computeParcelCvRasterGrid(p.vertices, 20, 256);
  const covered = enumerate200mSpatialTileKeysForBbox(grid.bboxWgs84);
  assert.ok(covered.length >= 1);

  let sentHeaderKey = '';
  let sentProfile = '';
  const firstCall = await executeOrthoSegV2AnalyzeArea({
    bboxWgs84: grid.bboxWgs84,
    centroid: p.buildingCenter,
    serviceUrl: 'https://orthoseg-kvm.example.com',
    internalKey: 'secret-kvm-key-2026',
    fetchImpl: async (_input, init) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      sentHeaderKey = hdrs['X-Innovaive-Internal-Key'] ?? '';
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { profile?: string };
      sentProfile = parsedBody.profile ?? '';
      return new Response(
        JSON.stringify({
          jobId: 'job-faixa-001',
          type: 'FeatureCollection',
          features: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  assert.equal(sentHeaderKey, 'secret-kvm-key-2026');
  assert.equal(sentProfile, 'FAIXA_SEGURA');
  assert.equal(firstCall.fromTileCache, false);
  assert.equal(firstCall.jobId, 'job-faixa-001');

  // Neighboring parcel inside the same 200x200 m EPSG:3763 tile must hit cache in < 25 ms!
  const neighborCentroid = {
    lat: p.buildingCenter.lat + 0.00008,
    lon: p.buildingCenter.lon + 0.00008,
  };
  const cachedHit = await executeOrthoSegV2AnalyzeArea({
    bboxWgs84: grid.bboxWgs84,
    centroid: neighborCentroid,
    serviceUrl: 'https://orthoseg-kvm.example.com',
  });
  assert.equal(cachedHit.fromTileCache, true);
  assert.ok(cachedHit.elapsedMs < 25, `Expected < 25 ms tile cache hit, got ${cachedHit.elapsedMs} ms`);

  const snap = getOrthoSegJobStreamSnapshot('job-faixa-001');
  assert.ok(snap && snap.events.length >= 2);

  const sseEvents = parseOrthoSegSseChunk(
    `data: ${JSON.stringify({ jobId: 'job-faixa-001', stage: 'completed', progressPct: 100, messagePt: 'OK' })}\n\n`
  );
  assert.equal(sseEvents.length, 1);
  assert.equal(sseEvents[0].stage, 'completed');
});

test('FS2-044: Multimodal 4-band RGB+NIR + LiDAR CHM stratification & < 1.8m false-roof rejection', () => {
  // False roof / dark shadow on ground (CHM = 0.4 m < 1.8 m) must be rejected as roof
  const shadowCheck = classifyFourBandRgbnAndChmStratum({
    red: 65,
    nir: 70,
    chmHeightM: 0.4,
    isCandidateRoofPixel: true,
  });
  assert.equal(shadowCheck.discardFalseRoofShadow, true);
  assert.equal(shadowCheck.stratum, 'MINERAL_IMPERVIOUS');

  // Anexo I Shrub: discontinuous cover 15% (<= 20%) at 1.1 m -> compliant (<= 1.25 m)
  const sparseShrub = classifyFourBandRgbnAndChmStratum({
    red: 45,
    nir: 160,
    chmHeightM: 1.1,
    shrubCoverPct: 15,
    criticalSeason: true,
  });
  assert.equal(sparseShrub.stratum, 'SHRUB_ANEXO_I');
  assert.equal(sparseShrub.anexoIShrubCompliant, true);

  // Continuous shrub cover 45% (> 20%) at 1.1 m -> non-compliant (> 0.20 m critical / 0.50 m normal)
  const denseShrub = classifyFourBandRgbnAndChmStratum({
    red: 45,
    nir: 160,
    chmHeightM: 1.1,
    shrubCoverPct: 45,
    criticalSeason: true,
  });
  assert.equal(denseShrub.anexoIShrubCompliant, false);

  // Tree strata < 8 m vs >= 8 m
  const mediumTree = classifyFourBandRgbnAndChmStratum({ red: 35, nir: 185, chmHeightM: 5.5 });
  assert.equal(mediumTree.stratum, 'TREE_UNDER_8M');
  const tallTree = classifyFourBandRgbnAndChmStratum({ red: 30, nir: 195, chmHeightM: 11.2 });
  assert.equal(tallTree.stratum, 'TREE_OVER_8M');

  // Full pixel pipeline with 4-band NIR + LiDAR CHM rejects low-CHM false roof patch
  const p = INITIAL_PARCELS[0];
  const grid = computeParcelCvRasterGrid(p.vertices, 16, 128);
  const rgba = synthesizeDeterministicParcelOrthophotoRgba({
    grid,
    parcelVertices: p.vertices,
    landClass: p.landClass,
    spatial: p.spatial,
    vectorContext: p.vectorContext,
  });
  const totalPx = grid.width * grid.height;
  const nirBand = new Uint8Array(totalPx).fill(150);
  const chmMeters = new Float32Array(totalPx).fill(6.2);

  // Paint a synthetic terracotta-colored patio on the ground (CHM = 0.2 m < 1.8 m) away from OSM buildings
  for (let r = 8; r < 20; r++) {
    for (let c = 8; c < 20; c++) {
      const idx = r * grid.width + c;
      rgba[idx * 4] = 192;
      rgba[idx * 4 + 1] = 96;
      rgba[idx * 4 + 2] = 68;
      rgba[idx * 4 + 3] = 255;
      nirBand[idx] = 85;
      chmMeters[idx] = 0.2;
    }
  }

  const out = runOrthophotoPixelPipeline({
    rgba,
    nirBand,
    lidarChmMeters: chmMeters,
    grid,
    parcelVertices: p.vertices,
    landClass: p.landClass,
    spatial: p.spatial,
    vectorContext: p.vectorContext,
    imagerySourceLabel: 'DGT RGB+NIR 25cm + LiDAR CHM 50cm',
    engineMode: 'REAL_ORTHOPHOTO_PIXEL_CV',
  });
  assert.ok((out.analysis.lidarMeanChmM ?? 0) > 0);
  assert.ok((out.analysis.discardedFalseRoofsByLidarCount ?? 0) >= 1);
});

test('FS2-045: CrownSpatialRTree STRtree crown continuity bridges (< 4m / < 10m) & roofOverhangM2', () => {
  const rtree = new CrownSpatialRTree<string>(4);
  rtree.insert({ minX: 0, minY: 0, maxX: 5, maxY: 5 }, 'crown-a');
  rtree.insert({ minX: 50, minY: 50, maxX: 55, maxY: 55 }, 'crown-far');
  const hits = rtree.searchBBox({ minX: -2, minY: -2, maxX: 8, maxY: 8 });
  assert.deepEqual(hits, ['crown-a']);

  const baseTm = wgs84ToPtTm06(INITIAL_PARCELS[0].buildingCenter);
  const roofFootprint = [
    ptTm06ToWgs84([baseTm.x - 5, baseTm.y - 5]),
    ptTm06ToWgs84([baseTm.x + 5, baseTm.y - 5]),
    ptTm06ToWgs84([baseTm.x + 5, baseTm.y + 5]),
    ptTm06ToWgs84([baseTm.x - 5, baseTm.y + 5]),
  ];

  // Crown 1 directly overhangs NE corner of roof; Crown 2 is 6.5 m away (Pine < 10 m bridge!)
  const c1Center = { x: baseTm.x + 4.0, y: baseTm.y + 4.0 };
  const c2Center = { x: baseTm.x + 13.0, y: baseTm.y + 4.0 }; // center dist 9 m - radii (2 + 2) = 5.0 m gap (< 10 m!)

  const crowns: DetectedTreeCrown[] = [
    {
      id: 'crown-1',
      centerWgs84: ptTm06ToWgs84([c1Center.x, c1Center.y]),
      centerPtTm06: c1Center,
      diameterM: 4.0,
      areaM2: 12.5,
      polygonWgs84: [],
      speciesGroup: 'RESINOUS_EUCALYPT',
      zoneCode: 'ZONE_1',
      distanceToBuildingWallM: 0,
      nearestCrownDistanceM: 5.0,
      nearestCrownGapM: 5.0,
      violationRulePt: null,
    },
    {
      id: 'crown-2',
      centerWgs84: ptTm06ToWgs84([c2Center.x, c2Center.y]),
      centerPtTm06: c2Center,
      diameterM: 4.0,
      areaM2: 12.5,
      polygonWgs84: [],
      speciesGroup: 'RESINOUS_EUCALYPT',
      zoneCode: 'ZONE_2',
      distanceToBuildingWallM: 8.0,
      nearestCrownDistanceM: 5.0,
      nearestCrownGapM: 5.0,
      violationRulePt: null,
    },
  ];

  const graph = computeCanopyOverhangAndPropagationGraph(crowns, [roofFootprint], 'FOREST_SCRUB');
  assert.equal(graph.roofOverhangCount, 1);
  assert.ok(graph.totalRoofOverhangM2 > 1.0);
  assert.ok((graph.updatedCrowns[0].roofOverhangM2 ?? 0) > 1.0);
  assert.ok(graph.propagationBridges.some((b) => b.kind === 'ROOF_OVERHANG'));
  assert.ok(
    graph.propagationBridges.some(
      (b) => b.kind === 'CROWN_CONTINUITY' && b.thresholdMeters === 10
    )
  );
});

test('FS2-047: 90° Orthogonal building regularization & 1-tap Anexar Alpendre Zone 1 expansion', () => {
  const baseParcel = INITIAL_PARCELS[0];
  const [cx, cy] = projectWgs84ToPtTm06Exact(baseParcel.buildingCenter);

  // Skewed/noisy quadrilateral rotated ~25° with non-orthogonal corners
  const theta = (25 * Math.PI) / 180;
  const rot = (u: number, v: number) =>
    ptTm06ToWgs84([
      cx + u * Math.cos(theta) - v * Math.sin(theta),
      cy + u * Math.sin(theta) + v * Math.cos(theta),
    ]);
  const jaggedFootprint = [
    rot(-5.2, -3.7),
    rot(5.4, -4.1),
    rot(4.9, 4.2),
    rot(-5.0, 3.8),
  ];

  const ortho = regularizeBuildingFootprintOrthogonal(jaggedFootprint);
  assert.equal(ortho.length, 4);
  const pts3763 = ortho.map(projectWgs84ToPtTm06Exact);
  for (let i = 0; i < 4; i++) {
    const pPrev = pts3763[(i + 3) % 4];
    const pCurr = pts3763[i];
    const pNext = pts3763[(i + 1) % 4];
    const v1x = pCurr[0] - pPrev[0];
    const v1y = pCurr[1] - pPrev[1];
    const v2x = pNext[0] - pCurr[0];
    const v2y = pNext[1] - pCurr[1];
    const cosAngle =
      Math.abs(v1x * v2x + v1y * v2y) /
      Math.max(1e-6, Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y));
    assert.ok(
      cosAngle < 0.015,
      `Expected 90° corner (< 1° after WGS84 6-dec roundtrip), got |cos|=${cosAngle}`
    );
  }

  // Test regularizeParcelBuildingById + attachPorchOrAnnexToBuilding expanding Zone 1 (0-2m)
  const ownBldg = baseParcel.vectorContext?.buildings.find((b) => b.role === 'OWN');
  assert.ok(ownBldg);

  const regularizedParcel = regularizeParcelBuildingById(baseParcel, ownBldg.id);
  const regBldg = regularizedParcel.vectorContext?.buildings.find((b) => b.id === ownBldg.id);
  assert.ok(regBldg?.label.includes('90°'));

  const zone1Before = regularizedParcel.spatial.zone1ImmediateM2;
  const bldgAreaBefore = regBldg!.areaM2;

  const withPorchParcel = attachPorchOrAnnexToBuilding(regularizedParcel, ownBldg.id);
  const mergedBldg = withPorchParcel.vectorContext?.buildings.find((b) => b.id === ownBldg.id);
  assert.ok(mergedBldg!.areaM2 > bldgAreaBefore, 'Unified building + porch area must increase');
  assert.ok(
    withPorchParcel.spatial.zone1ImmediateM2 > zone1Before,
    `0-2m inert Zone 1 must expand outward from attached porch (${zone1Before} -> ${withPorchParcel.spatial.zone1ImmediateM2})`
  );
});
