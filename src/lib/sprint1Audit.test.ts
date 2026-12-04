import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertProductionServerEnv,
  validateServerEnv,
} from '../server/middlewares/envConfig.ts';
import { buildContentSecurityPolicyHeader } from '../server/middlewares/security.ts';
import {
  buildPublicJwksDocument,
  getOrInitEd25519KeyPair,
  resetCachedEd25519KeysForTest,
  signCanonicalPayloadEd25519,
} from '../server/services/cryptoSigningService.ts';
import {
  createAppStateStore,
  evaluateParcelRevisionGuard,
  renderMunicipalGtfExport,
} from '../server/state/appStateStore.ts';
import {
  cacheEd25519JwksOffline,
  loadCachedEd25519JwksOffline,
  verifyCertificateOfflineWithJwksOrPem,
} from './qrVerification.ts';
import { buildLocalParcelRecord } from './offlineParcelBuilder.ts';
import { mergeParcelsWithOffline } from './offlineStorage.ts';
import {
  applyParcelUpdate,
  reconcileWorkspaceParcelsWithRemote,
  syncWorkspaceParcelToCanonicalApi,
} from './userWorkspaceStore.ts';
import {
  isCleanPortfolioPreferenceActive,
  isDemoPortfolioVisible,
  isExplicitDemoModeRequested,
  setCleanPortfolioPreference,
} from './appShellMode.ts';
import {
  buildDgtLidarStacSearchUrl,
  buildDgtOgcCollectionItemsUrl,
  detectOgcExceptionReportInBody,
} from './externalGeoConnectors.ts';
import {
  detectUpstreamPayloadError,
  evaluateOfficialFeedIntegrity,
} from './officialAlertsIngestor.ts';
import {
  evaluateEnvironmentalAndUtilityConstraints,
  synthesizeDeterministicCadastreContext,
} from './vectorContextIngestor.ts';
import {
  classifyFourBandRgbnAndChmStratum,
  compute200mSpatialTileCacheKey,
  executeOrthoSegV2AnalyzeArea,
} from '../server/services/orthophotoServerInference.ts';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

test('FS2-001, FS2-005 & FS2-008: server.ts < 150 lines, repo hygiene clean, and parishes-by-dico.json emitted', () => {
  const rootDir = process.cwd();
  const serverTs = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  const lineCount = serverTs.split('\n').length;
  assert.ok(lineCount < 150, `Expected server.ts < 150 lines, got ${lineCount}`);

  assert.equal(fs.existsSync(path.join(rootDir, 'bun.lock')), false, 'bun.lock must be removed');
  assert.equal(
    fs.existsSync(path.join(rootDir, 'public/assets/aistudio')),
    false,
    'public/assets/aistudio raw pastes must be removed'
  );

  const parishesJsonPath = path.join(rootDir, 'public/data/parishes-by-dico.json');
  assert.equal(fs.existsSync(parishesJsonPath), true, 'parishes-by-dico.json must exist');
  const parishesDict = JSON.parse(fs.readFileSync(parishesJsonPath, 'utf8')) as Record<
    string,
    string[]
  >;
  assert.ok(Array.isArray(parishesDict['1111']) && parishesDict['1111'].length >= 5);
});

test('FS2-003, FS2-005 & FS2-020: Production fail-fast Ed25519 guard, CSP header, and offline RFC 8037 JWKS verification', async () => {
  const prodMissingKey = validateServerEnv({ NODE_ENV: 'production' });
  assert.equal(prodMissingKey.fatalInProduction, true);
  assert.throws(() => assertProductionServerEnv({ NODE_ENV: 'production' }), /Boot Fatal/i);
  assert.throws(() => getOrInitEd25519KeyPair({ NODE_ENV: 'production' }), /ED25519_PRIVATE_KEY_PEM/i);

  const csp = buildContentSecurityPolicyHeader(true);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(csp.includes("frame-ancestors 'none'"), false, 'Must preserve iframe embeddability');

  resetCachedEd25519KeysForTest();
  const jwks = buildPublicJwksDocument({ NODE_ENV: 'test', APP_URL: 'https://faixasegura.pt' });
  assert.ok(jwks.keys.length >= 1);
  assert.equal(jwks.keys[0].kty, 'OKP');
  assert.equal(jwks.keys[0].crv, 'Ed25519');

  const memStore = createMemoryStorage();
  assert.equal(cacheEd25519JwksOffline(jwks, memStore), true);
  const loadedJwks = loadCachedEd25519JwksOffline(memStore);
  assert.ok(loadedJwks && loadedJwks.keys.length >= 1);

  const canonical = 'FAIXASEGURA|FS-20261203-TEST|sintra-colares-01|1111|218492310|2844.00|2|2026-12-03T10:00:00.000Z';
  const signed = signCanonicalPayloadEd25519(canonical);

  // Verify completely offline using ONLY cached JWK (ed25519PublicKeyPem omitted!)
  const verifiedOffline = await verifyCertificateOfflineWithJwksOrPem({
    canonicalPayload: canonical,
    ed25519Signature: signed.signatureHex,
    ed25519KeyId: signed.keyId,
    storage: memStore,
  });
  assert.equal(verifiedOffline.signatureValid, true);
  assert.equal(verifiedOffline.verifiedVia, 'JWKS_OFFLINE');
  assert.equal(verifiedOffline.statusLabelPt, 'Assinatura Criptográfica Ed25519 Válida Offline');

  // Tampered payload must fail offline verification
  const tamperedOffline = await verifyCertificateOfflineWithJwksOrPem({
    canonicalPayload: `${canonical}|TAMPERED`,
    ed25519Signature: signed.signatureHex,
    storage: memStore,
  });
  assert.equal(tamperedOffline.signatureValid, false);
});

test('FS2-013 & FS-055: Single-source renderMunicipalGtfExport produces consistent GeoJSON, KML, and signed QGIS package', () => {
  const store = createAppStateStore({ skipInfraInit: true });
  const geo = renderMunicipalGtfExport({ store, reqCode: 'GTF-2026-SINTRA', format: 'geojson' });
  const kml = renderMunicipalGtfExport({ store, reqCode: 'GTF-2026-SINTRA', format: 'kml' });
  const pkg = renderMunicipalGtfExport({ store, reqCode: 'GTF-2026-SINTRA', format: 'package' });

  const geoParsed = JSON.parse(geo.body) as { type: string; features: unknown[] };
  assert.equal(geoParsed.type, 'FeatureCollection');
  assert.ok(geoParsed.features.length >= 1);
  assert.match(kml.body, /<kml/i);

  const pkgParsed = JSON.parse(pkg.body) as {
    schema: string;
    hmacSignature: string;
    geojson: { type: string };
    kmlXml: string;
  };
  assert.equal(pkgParsed.schema, 'FAIXASEGURA-GTF-SIG-PACKAGE-2026-V1');
  assert.match(pkgParsed.hmacSignature, /^[0-9a-f]{32}$/);
  assert.equal(pkgParsed.geojson.type, 'FeatureCollection');
  assert.equal(pkgParsed.kmlXml, kml.body);
});

test('FS2-002, FS2-023 & FS2-025: Dirty offline parcel protection, revision conflict guard, and clean portfolio mode', async () => {
  const created = buildLocalParcelRecord({
    label: 'Quinta Nova Sintra',
    dico: '1111',
    ownerUid: 'uid-owner-1',
  });
  assert.equal(created.dirtyOffline, true);
  assert.equal(created.isDemoSeed, false);

  const updated = applyParcelUpdate(created, {
    label: 'Quinta Nova Sintra Editada Offline',
    vertices: created.vertices.map((v, idx) =>
      idx === 0 ? { lat: v.lat + 0.00015, lon: v.lon } : v
    ),
  });
  assert.equal(updated.dirtyOffline, true);
  assert.ok((updated.clientRevision ?? 0) > (created.clientRevision ?? 0));

  // 1) Older parent snapshot from GET /api/state: preserves local dirty edit with 0 false conflicts
  const staleServerClone = {
    ...created,
    label: 'Versão Antiga Servidor',
    dirtyOffline: false,
    clientRevision: 1,
    updatedAtIso: '2026-01-01T00:00:00.000Z',
  };
  const merged = mergeParcelsWithOffline([staleServerClone], [updated]);
  assert.equal(merged[0].label, 'Quinta Nova Sintra Editada Offline');

  const noConflictReconcile = reconcileWorkspaceParcelsWithRemote({
    localParcels: [updated, ...INITIAL_PARCELS],
    remoteParcels: [staleServerClone, ...INITIAL_PARCELS],
    excludeDemoSeed: true,
  });
  assert.equal(noConflictReconcile.parcels.length, 1);
  assert.equal(noConflictReconcile.parcels[0].label, 'Quinta Nova Sintra Editada Offline');
  assert.equal(noConflictReconcile.conflicts.length, 0);

  // 2) Concurrent divergent server revision from another device: still preserves local dirty edit AND surfaces conflict
  const concurrentServerClone = {
    ...created,
    label: 'Edição Concorrente Noutro Dispositivo',
    dirtyOffline: false,
    clientRevision: (updated.clientRevision ?? 2) + 1,
    updatedAtIso: new Date(Date.now() + 5_000).toISOString(),
  };
  const conflictReconcile = reconcileWorkspaceParcelsWithRemote({
    localParcels: [updated, ...INITIAL_PARCELS],
    remoteParcels: [concurrentServerClone, ...INITIAL_PARCELS],
    excludeDemoSeed: true,
  });
  assert.equal(conflictReconcile.parcels.length, 1);
  assert.equal(conflictReconcile.parcels[0].label, 'Quinta Nova Sintra Editada Offline');
  assert.equal(conflictReconcile.conflicts.length, 1);

  // Server revision guard detects stale client write unless forceOverwrite is set
  const guardConflict = evaluateParcelRevisionGuard({
    existing: { ...created, clientRevision: 5 },
    incomingClientRevision: 3,
  });
  assert.equal(guardConflict.conflict, true);
  assert.equal(
    evaluateParcelRevisionGuard({
      existing: { ...created, clientRevision: 5 },
      incomingClientRevision: 3,
      forceOverwrite: true,
    }).conflict,
    false
  );

  // Canonical API sync clears dirtyOffline on HTTP 201
  const syncOutcome = await syncWorkspaceParcelToCanonicalApi(updated, {
    isUpdate: false,
    fetchImpl: async (_url, init) => {
      const sent = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...updated, ...sent }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.equal(syncOutcome.ok, true);
  assert.equal(syncOutcome.parcel?.dirtyOffline, false);

  // Clean portfolio mode storage & ?demo=1 checks
  const mem = createMemoryStorage();
  assert.equal(isDemoPortfolioVisible(INITIAL_PARCELS, ''), true);
  assert.equal(isDemoPortfolioVisible([updated], ''), false);
  assert.equal(isExplicitDemoModeRequested('?demo=1'), true);
  setCleanPortfolioPreference(true, mem);
  assert.equal(isCleanPortfolioPreferenceActive('', mem), true);
  assert.equal(isCleanPortfolioPreferenceActive('?demo=1', mem), false);
});

test('FS2-014, FS2-037, FS2-040 & FS2-042: DGT OGC collections, XML exception detection, feed integrity, and E-REDES/APA/ICNF constraints', () => {
  for (const col of ['cadastro', 'cos', 'crus', 'caop'] as const) {
    const url = buildDgtOgcCollectionItemsUrl({
      collection: col,
      targetPoint: { lat: 38.7984, lon: -9.4621 },
    });
    assert.match(url, new RegExp(`/collections/${col}/items\\?f=json&bbox=`));
  }
  const lidarStac = buildDgtLidarStacSearchUrl({ targetPoint: { lat: 38.7984, lon: -9.4621 } });
  assert.match(lidarStac, /MDT-50cm,MDS-50cm/);

  assert.equal(
    detectOgcExceptionReportInBody('<ows:ExceptionReport><ows:Exception/></ows:ExceptionReport>')
      .isOgcException,
    true
  );
  assert.equal(detectUpstreamPayloadError('<!DOCTYPE html><html>502</html>').isErrorPayload, true);

  const degraded = evaluateOfficialFeedIntegrity({
    anepcLive: false,
    ipmaLive: true,
    lastValidReadIso: new Date(Date.now() - 45 * 60_000).toISOString(),
  });
  assert.equal(degraded.dataIntegrity, 'DEGRADED_STALE');
  assert.match(degraded.warningBadgePt ?? '', /contingência/i);

  const synthCtx = synthesizeDeterministicCadastreContext({
    parcelVertices: INITIAL_PARCELS[0].vertices,
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)',
    hasProtectedOaks: true,
  });
  const constraints = evaluateEnvironmentalAndUtilityConstraints(synthCtx, true);
  assert.equal(constraints.eredesBlueZoneActive, true);
  assert.ok(constraints.eredesCorridorWidthM >= 8.5);
  assert.equal(constraints.apaRiparianBuffer10mActive, true);
  assert.equal(constraints.icnfProtectedSpeciesLock, true);
});

test('FS2-043 & FS2-044: OrthoSeg v2 200m tile cache key, 4-band RGBN + CHM classification, and X-Innovaive-Internal-Key header', async () => {
  const keyA = compute200mSpatialTileCacheKey({ lat: 38.7984, lon: -9.4621 });
  const keyB = compute200mSpatialTileCacheKey({ lat: 38.79845, lon: -9.46215 });
  assert.equal(keyA, keyB);

  assert.equal(
    classifyFourBandRgbnAndChmStratum({ red: 0.25, nir: 0.27, chmHeightM: 0.1 }).stratum,
    'MINERAL_IMPERVIOUS'
  );
  assert.equal(
    classifyFourBandRgbnAndChmStratum({ red: 0.08, nir: 0.45, chmHeightM: 1.8 }).stratum,
    'SHRUB_ANEXO_I'
  );
  assert.equal(
    classifyFourBandRgbnAndChmStratum({ red: 0.06, nir: 0.52, chmHeightM: 11.2 }).stratum,
    'TREE_OVER_8M'
  );

  let capturedHeader: string | null = null;
  const v2Res = await executeOrthoSegV2AnalyzeArea({
    bboxWgs84: [-9.463, 38.797, -9.461, 38.799],
    centroid: { lat: 39.9512, lon: -8.1423 },
    serviceUrl: 'https://orthoseg.faixasegura.pt',
    internalKey: 'test-internal-orthoseg-secret',
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      capturedHeader = hdrs?.['X-Innovaive-Internal-Key'] ?? null;
      return new Response(
        JSON.stringify({ status: 'ok', jobId: 'job-99', features: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });
  assert.equal(capturedHeader, 'test-internal-orthoseg-secret');
  assert.equal(v2Res.fromTileCache, false);
  assert.equal(v2Res.streamJobUrl, 'https://orthoseg.faixasegura.pt/v2/jobs/job-99/stream');

  // Second call within 200m hits spatial tile cache without calling fetch
  const cachedRes = await executeOrthoSegV2AnalyzeArea({
    bboxWgs84: [-9.463, 38.797, -9.461, 38.799],
    centroid: { lat: 39.95122, lon: -8.14232 },
    serviceUrl: 'https://orthoseg.faixasegura.pt',
    internalKey: 'test-internal-orthoseg-secret',
    fetchImpl: (async () => {
      throw new Error('Should not invoke network when 200m tile cache hits');
    }) as typeof fetch,
  });
  assert.equal(cachedRes.fromTileCache, true);
});
