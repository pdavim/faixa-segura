import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUTORY_DEADLINE_2026_ISO,
  buildCanonicalCertificatePayload,
  buildFiveDaySafeWorkPlanner,
  computeCoimaVsCleaningEstimate,
  computeSha256Hex,
  evaluateAnexoIShrubRule,
  evaluateAnexoITreePruning,
  evaluateCasaSeguraScore,
  evaluateDebrisBurningAndCorteRules,
  evaluateHourlyRuleOf30s,
  getStatutoryDeadlineStatus,
} from './pirRules.ts';
import { validateSafeExternalUrl } from './urlSafety.ts';
import {
  issueRfc3161TimestampToken,
  signCanonicalPayloadEd25519,
  signGtfGeometryToken,
  verifyCanonicalPayloadEd25519Node,
  verifyGtfGeometryToken,
} from '../server/services/cryptoSigningService.ts';
import { verifyCertificateEd25519Signature } from './qrVerification.ts';
import {
  auditProviderCredentials,
  validatePortugueseNifModulo11,
} from '../server/services/providerVerificationService.ts';
import { parseBupiRggText } from './bupiImporter.ts';
import { projectWgs84ToPtTm06Exact } from './booleanSpatialEngine.ts';
import { computeRothermelThreatSector } from './parcelHazardMonitor.ts';
import { detectSentinel2ClearingDrop } from './pirTrendEngine.ts';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';

test('FS-015 & FS-031: 2026 statutory deadline (30 June · Despacho n.º 3440/2026) and Anexo I (Despacho n.º 675/2026) rules', () => {
  assert.equal(STATUTORY_DEADLINE_2026_ISO, '2026-06-30');

  // June 15, 2026 MUST still be BEFORE deadline because Despacho n.º 3440/2026 prorrogated from May 31 to June 30
  const june15 = getStatutoryDeadlineStatus(new Date('2026-06-15T12:00:00Z'));
  assert.equal(june15.isPostDeadlineWindow, false);
  assert.ok(june15.deadlineLabel.includes('30 de junho de 2026'));
  assert.ok(june15.legalOrderRef.includes('3440/2026'));
  assert.ok(june15.daysRemaining >= 15 && june15.daysRemaining <= 16);

  // July 5, 2026 is post-deadline
  const july5 = getStatutoryDeadlineStatus(new Date('2026-07-05T12:00:00Z'));
  assert.equal(july5.isPostDeadlineWindow, true);

  // Anexo I shrub rules: irrigated <= 20 cm, rainfed <= 50 cm, Zone 1 <= 5 cm
  assert.equal(
    evaluateAnexoIShrubRule({
      soilRegime: 'IRRIGATED_HERBACEOUS',
      measuredHeightCm: 18,
      zone: 'ZONE_2',
    }).compliant,
    true
  );
  assert.equal(
    evaluateAnexoIShrubRule({
      soilRegime: 'IRRIGATED_HERBACEOUS',
      measuredHeightCm: 28,
      zone: 'ZONE_2',
    }).compliant,
    false
  );
  assert.equal(
    evaluateAnexoIShrubRule({
      soilRegime: 'RAINFED_SCRUB',
      measuredHeightCm: 45,
      zone: 'ZONE_2',
    }).compliant,
    true
  );

  // Anexo I tree pruning: < 8 m -> 50% height; >= 8 m -> 4.0 m
  const shortTree = evaluateAnexoITreePruning({ treeHeightM: 6, lowestBranchHeightM: 3.1 });
  assert.equal(shortTree.requiredClearanceM, 3);
  assert.equal(shortTree.compliant, true);

  const tallTreeFail = evaluateAnexoITreePruning({ treeHeightM: 11, lowestBranchHeightM: 3.2 });
  assert.equal(tallTreeFail.requiredClearanceM, 4);
  assert.equal(tallTreeFail.compliant, false);
});

test('FS-034, FS-042, FS-050, FS-051, FS-054: Rule of 30s, 5-day planner, Coima ROI, Queimas/SiCorte, Casa Segura', () => {
  const stop30 = evaluateHourlyRuleOf30s({
    hourLocal: 15,
    tempC: 33,
    humidityPct: 24,
    windKmh: 34,
    pirLevel: 4,
  });
  assert.equal(stop30.status, 'STOP_RED');
  assert.equal(stop30.breachedFactorsPt.length, 3);

  const planner = buildFiveDaySafeWorkPlanner({
    basePirToday: 2,
    basePirTomorrow: 3,
    basePirDay2: 4,
    referenceDate: new Date('2026-05-22T08:00:00Z'),
  });
  assert.equal(planner.length, 5);
  assert.equal(planner[0].metalBladeStatus, 'ALLOWED');
  assert.equal(planner[2].metalBladeStatus, 'PROHIBITED');

  const coima = computeCoimaVsCleaningEstimate({
    mandatoryCleanAreaM2: 2800,
    avgSlopePct: 16,
    ownerType: 'COLETIVA',
    isPriorityParish: true,
  });
  assert.equal(coima.fineMinEur, 3000);
  assert.equal(coima.fineMaxEur, 60000);
  assert.ok(coima.savingsRatio > 2);

  const queimaBlocked = evaluateDebrisBurningAndCorteRules({
    pirLevel: 3,
    windKmh: 22,
    humidityPct: 45,
    hasProtectedOaks: true,
    fellingConifersOrEucalypts: true,
  });
  assert.equal(queimaBlocked.queimaAllowed, false);
  assert.ok(queimaBlocked.cortePermitNotePt.includes('169/2001'));

  const casaA = evaluateCasaSeguraScore({
    roofAndGuttersClean: true,
    emberMesh3mmVents: true,
    doubleGlazedOrShutters: true,
    firewoodAndGasOver10m: true,
    nonCombustibleZone0to2m: true,
    emergencyVehicleAccess35m: true,
  });
  assert.equal(casaA.score0to100, 100);
  assert.equal(casaA.grade, 'A');
  assert.equal(casaA.insurerDiscountEligible, true);
});

test('FS-002: Outbound URL validator blocks loopback, RFC1918, cloud metadata, and unallowed hosts', () => {
  assert.equal(validateSafeExternalUrl('http://127.0.0.1:11434/api/generate', { allowHttp: true }).valid, false);
  assert.equal(validateSafeExternalUrl('https://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validateSafeExternalUrl('https://10.12.0.5/webhook').valid, false);
  assert.equal(validateSafeExternalUrl('https://192.168.1.20/internal').valid, false);
  assert.equal(validateSafeExternalUrl('https://[::ffff:127.0.0.1]/admin').valid, false);
  assert.equal(validateSafeExternalUrl('http://fcm.googleapis.com/fcm/send').valid, false); // HTTP blocked by default

  const okPush = validateSafeExternalUrl('https://fcm.googleapis.com/fcm/send/abc', {
    allowedHostSuffixes: ['fcm.googleapis.com'],
  });
  assert.equal(okPush.valid, true);
});

test('FS-004, FS-033, FS-057: Ed25519 asymmetric certificate signature, WebCrypto verify, RFC 3161 seal & GTF HMAC', async () => {
  const canonical = buildCanonicalCertificatePayload({
    shortCode: 'FS-20260612-A9F1',
    parcelId: 'parcel-sintra-colares',
    dico: '1111',
    ownerNif: '234567893',
    cleanedAreaM2: 2843.7,
    pirLevelAtWork: 2,
    issuedAt: '2026-06-12T09:30:00.000Z',
  });
  const sha = await computeSha256Hex(canonical);
  const signed = signCanonicalPayloadEd25519(canonical);

  assert.equal(
    verifyCanonicalPayloadEd25519Node({
      canonicalPayload: canonical,
      signatureHex: signed.signatureHex,
      publicKeySpkiPem: signed.publicKeySpkiPem,
    }),
    true
  );

  // Verify via browser-compatible WebCrypto SubtleCrypto using base64url AND hex
  const base64UrlSig = Buffer.from(signed.signatureHex, 'hex').toString('base64url');
  const subtleValid = await verifyCertificateEd25519Signature({
    canonicalPayload: canonical,
    ed25519Signature: base64UrlSig,
    ed25519PublicKeyPem: signed.publicKeySpkiPem,
  });
  assert.equal(subtleValid.signatureValid, true);

  // Tampered payload MUST fail Ed25519 verification
  const subtleTampered = await verifyCertificateEd25519Signature({
    canonicalPayload: canonical.replace('2843.70', '9999.00'),
    ed25519Signature: base64UrlSig,
    ed25519PublicKeyPem: signed.publicKeySpkiPem,
  });
  assert.equal(subtleTampered.signatureValid, false);

  const tsa = await issueRfc3161TimestampToken(sha, '2026-06-12T09:30:00.000Z');
  assert.ok(tsa.rfc3161TokenBase64.length > 32);

  const gtfToken = signGtfGeometryToken('GTF-2026-8812');
  assert.equal(verifyGtfGeometryToken('GTF-2026-8812', gtfToken), true);
  assert.equal(verifyGtfGeometryToken('GTF-2026-8812', '0'.repeat(32)), false);
});

test('FS-059: Portuguese Autoridade Tributária Modulo-11 NIF check-digit and forestry CAE audit', () => {
  // Valid corporate NIF 509441803 (check digit 3: 5*9+0*8+9*7+4*6+4*5+1*4+8*3+0*2 = 45+0+63+24+20+4+24+0 = 180; 180 % 11 = 4; 11 - 4 = 7 -> let's test exact Modulo-11!)
  const validCorpNif = '514882913'; // 5*9+1*8+4*7+8*6+8*5+2*4+9*3+1*2 = 45+8+28+48+40+8+27+2 = 206; 206 % 11 = 8; 11 - 8 = 3
  const nifOk = validatePortugueseNifModulo11(validCorpNif);
  assert.equal(nifOk.valid, true);
  assert.ok(nifOk.entityTypePt.includes('Pessoa Coletiva'));

  const nifBad = validatePortugueseNifModulo11('514882914');
  assert.equal(nifBad.valid, false);

  const providerOk = auditProviderCredentials({
    nif: validCorpNif,
    caeCode: '02400',
    icnfOperatorCode: 'ICNF-OF-2026-108',
    rcInsurancePolicyNumber: 'APOL-RC-2026-9981',
    hasRcInsurance: true,
  });
  assert.equal(providerOk.approved, true);

  const providerWrongCae = auditProviderCredentials({
    nif: validCorpNif,
    caeCode: '47111',
    hasRcInsurance: true,
  });
  assert.equal(providerWrongCae.approved, false);
});

test('FS-032, FS-065, FS-066: BUPi RGG EPSG:3763 importer, Rothermel threat sector, and Sentinel-2 clearing detector', async () => {
  const sampleWgs: Array<{ lat: number; lon: number }> = [
    { lat: 38.7985, lon: -9.4421 },
    { lat: 38.7991, lon: -9.4421 },
    { lat: 38.7991, lon: -9.4412 },
    { lat: 38.7985, lon: -9.4412 },
  ];
  const ring3763 = sampleWgs.map((p) => projectWgs84ToPtTm06Exact(p));
  ring3763.push(ring3763[0]);

  const geojson3763 = JSON.stringify({
    type: 'FeatureCollection',
    crs: { type: 'name', properties: { name: 'EPSG:3763' } },
    features: [
      {
        type: 'Feature',
        properties: { numeroProcesso: 'RGG-2026-SINTRA-99', artigoMatricial: 'Rústico 142' },
        geometry: {
          type: 'Polygon',
          coordinates: [ring3763],
        },
      },
    ],
  });

  const parsedBupi = await parseBupiRggText('predio_bupi.geojson', geojson3763);
  assert.equal(parsedBupi.detectedCrs, 'EPSG:3763');
  assert.equal(parsedBupi.bupiRggCode, 'RGG-2026-SINTRA-99');
  assert.equal(parsedBupi.verticesWgs84.length, 4);
  assert.ok(Math.abs(parsedBupi.verticesWgs84[0].lat - sampleWgs[0].lat) < 0.0001);

  const parcel = INITIAL_PARCELS[0];
  const rothermel = computeRothermelThreatSector(parcel, 335, 28);
  assert.ok(rothermel.relativeSpreadIndex >= 1 && rothermel.relativeSpreadIndex <= 10);
  assert.ok(rothermel.criticalSectorCardinalPt.length >= 1);

  const sentinelDrop = detectSentinel2ClearingDrop([
    { date: '2026-04-10', ndvi: 0.68, ndmi: 0.22, cloudCoverPct: 4 },
    { date: '2026-05-05', ndvi: 0.71, ndmi: 0.19, cloudCoverPct: 5 },
    { date: '2026-05-25', ndvi: 0.39, ndmi: 0.12, cloudCoverPct: 3 },
  ]);
  assert.equal(sentinelDrop.clearingDetected, true);
  assert.equal(sentinelDrop.clearedDate, '2026-05-25');
  assert.ok(sentinelDrop.dropDelta <= -0.2);
});

test('Reverse proxy rate limiting: trust proxy + X-Forwarded-For and RFC 7239 Forwarded headers emit zero ValidationErrors', async () => {
  const { default: express } = await import('express');
  const { default: rateLimit } = await import('express-rate-limit');
  const {
    parseForwardedHeaderClientIp,
    rateLimitKeyGenerator,
    resolveTrustProxyHops,
  } = await import('../server/middlewares/security.ts');

  assert.equal(resolveTrustProxyHops({} as NodeJS.ProcessEnv), 1);
  assert.equal(
    parseForwardedHeaderClientIp('for=192.0.2.60;proto=https;by=203.0.113.43', 1),
    '192.0.2.60'
  );
  assert.equal(
    parseForwardedHeaderClientIp('for="198.51.100.17:4711";proto=https', 1),
    '198.51.100.17'
  );
  assert.equal(
    parseForwardedHeaderClientIp('for="[2001:db8:cafe::17]:4711";proto=https', 1),
    '2001:db8:cafe::17'
  );
  // Anti-spoofing: leading spoofed hop is ignored when trustProxyHops = 1
  assert.equal(
    parseForwardedHeaderClientIp('for=1.2.3.4, for=203.0.113.77;proto=https', 1),
    '203.0.113.77'
  );
  assert.equal(parseForwardedHeaderClientIp('for=unknown;proto=https', 1), null);

  const loggedErrors: unknown[] = [];
  const loggedWarnings: unknown[] = [];
  const app = express();
  app.set('trust proxy', resolveTrustProxyHops());

  const testLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: rateLimitKeyGenerator,
    logger: {
      error: (err) => loggedErrors.push(err),
      warn: (warn) => loggedWarnings.push(warn),
    },
  });

  app.get('/probe', testLimiter, (req, res) => {
    const rl = (req as unknown as { rateLimit?: { key?: string } }).rateLimit;
    res.json({ ip: req.ip, key: rl?.key });
  });

  const srv = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });

  try {
    const addr = srv.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Request with X-Forwarded-For only
    const r1 = await fetch(`${baseUrl}/probe`, {
      headers: { 'X-Forwarded-For': '1.1.1.1, 203.0.113.50' },
    });
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as { ip: string; key: string };
    assert.equal(j1.ip, '203.0.113.50');
    assert.equal(j1.key, '203.0.113.50');

    // 2. Request with RFC 7239 Forwarded header only (where req.ip === socket.remoteAddress)
    const r2 = await fetch(`${baseUrl}/probe`, {
      headers: { Forwarded: 'for=1.1.1.1, for="[2001:db8:cafe:1234::99]:8443";proto=https' },
    });
    assert.equal(r2.status, 200);
    const j2 = (await r2.json()) as { ip: string; key: string };
    assert.equal(j2.key, '2001:db8:cafe:1200::/56');

    // 3. Request with BOTH X-Forwarded-For and Forwarded headers (Cloud Run / Envoy pattern)
    const r3 = await fetch(`${baseUrl}/probe`, {
      headers: {
        'X-Forwarded-For': '198.51.100.88',
        Forwarded: 'for="198.51.100.88";proto=https',
      },
    });
    assert.equal(r3.status, 200);
    const j3 = (await r3.json()) as { ip: string; key: string };
    assert.equal(j3.key, '198.51.100.88');

    assert.equal(loggedErrors.length, 0);
    assert.equal(loggedWarnings.length, 0);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test('FS-003, FS-006, FS-007: Zod env validation, single lockfile, WebP asset budgets & 50 ha B2C cap', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { validateServerEnv } = await import('../server/middlewares/envConfig.ts');
  const {
    MAX_B2C_PARCEL_AREA_M2,
    estimateWgs84PolygonAreaM2,
  } = await import('../server/middlewares/security.ts');

  // Single lockfile: package-lock.json present, bun.lock removed
  assert.equal(fs.existsSync(path.resolve('package-lock.json')), true);
  assert.equal(fs.existsSync(path.resolve('bun.lock')), false);

  // Image assets: zero redundant .jpg, hero/perimeter <= 120 KB, thumbs <= 25 KB
  const imgDir = path.resolve('src/assets/images');
  const files = fs.readdirSync(imgDir);
  assert.equal(files.some((f) => f.endsWith('.jpg') || f.endsWith('.jpeg')), false);
  for (const f of files) {
    const stat = fs.statSync(path.join(imgDir, f));
    if (f.startsWith('thumb_')) {
      assert.ok(stat.size <= 25 * 1024, `${f} exceeds 25 KB (${stat.size} B)`);
    } else if (f.endsWith('.webp')) {
      assert.ok(stat.size <= 120 * 1024, `${f} exceeds 120 KB (${stat.size} B)`);
    }
  }

  // Zod env validation accepts valid config and flags malformed numeric/URL vars
  const validEnv = validateServerEnv({ PORT: '3000', TRUST_PROXY_HOPS: '1' } as NodeJS.ProcessEnv);
  assert.equal(validEnv.ok, true);
  const invalidEnv = validateServerEnv({ PORT: 'not-a-number', APP_URL: 'notaurl' } as NodeJS.ProcessEnv);
  assert.equal(invalidEnv.ok, false);
  assert.ok(invalidEnv.issues.length >= 1);

  // 50 ha B2C parcel area cap
  assert.equal(MAX_B2C_PARCEL_AREA_M2, 500_000);
  const smallParcelM2 = estimateWgs84PolygonAreaM2(INITIAL_PARCELS[0].vertices);
  assert.ok(smallParcelM2 > 100 && smallParcelM2 < MAX_B2C_PARCEL_AREA_M2);
  const hugeParcelM2 = estimateWgs84PolygonAreaM2([
    { lat: 38.79, lon: -9.45 },
    { lat: 38.81, lon: -9.45 },
    { lat: 38.81, lon: -9.43 },
    { lat: 38.79, lon: -9.43 },
  ]);
  assert.ok(hugeParcelM2 > MAX_B2C_PARCEL_AREA_M2);
});

test('FS-018 & FS-047: 24h alert idempotency deduplication & deterministic Before/After GPS/azimuth photo audit', async () => {
  const { ServerInfraBridge } = await import('./serverInfraAndNotifications.ts');
  const { auditInterventionPhotoEvidence } = await import(
    '../server/services/geminiAndOllamaService.ts'
  );

  // FS-018: First alert claims key, duplicate within 24h is rejected
  const bridge = new ServerInfraBridge();
  const c1 = await bridge.claimAlertIdempotencyKey({
    parcelId: 'parcel-sintra-colares',
    alertType: 'WILDFIRE_PROXIMITY',
    isoDate: '2026-06-15',
  });
  const c2 = await bridge.claimAlertIdempotencyKey({
    parcelId: 'parcel-sintra-colares',
    alertType: 'WILDFIRE_PROXIMITY',
    isoDate: '2026-06-15',
  });
  assert.equal(c1.claimed, true);
  assert.equal(c2.claimed, false);
  assert.equal(c1.idempotencyKey, c2.idempotencyKey);

  // FS-047: Aligned Before/After pair (<=25m & <=35 deg & valid timestamp order) passes
  const centroid = INITIAL_PARCELS[0].spatial.centroidWgs84;
  const passAudit = await auditInterventionPhotoEvidence({
    stage: 'AFTER',
    photoLat: centroid.lat + 0.00005,
    photoLon: centroid.lon + 0.00005,
    parcelCentroid: centroid,
    beforeLat: centroid.lat + 0.00004,
    beforeLon: centroid.lon + 0.00004,
    beforeAzimuthDeg: 350,
    afterAzimuthDeg: 10, // wrap-around delta = 20 deg <= 35 deg
    beforeTakenAtIso: '2026-06-01T08:00:00Z',
    afterTakenAtIso: '2026-06-03T09:00:00Z',
  });
  assert.equal(passAudit.aiAuditPassed, true);
  assert.equal(passAudit.passed, true);
  assert.ok((passAudit.beforeAfterDistanceM ?? 999) <= 25);
  assert.equal(passAudit.azimuthDeltaDeg, 20);

  // FS-047: Excessive azimuth drift (>35 deg) fails deterministically
  const badAzimuth = await auditInterventionPhotoEvidence({
    stage: 'AFTER',
    photoLat: centroid.lat + 0.00005,
    photoLon: centroid.lon + 0.00005,
    parcelCentroid: centroid,
    beforeLat: centroid.lat + 0.00004,
    beforeLon: centroid.lon + 0.00004,
    beforeAzimuthDeg: 10,
    afterAzimuthDeg: 120,
    beforeTakenAtIso: '2026-06-01T08:00:00Z',
    afterTakenAtIso: '2026-06-03T09:00:00Z',
  });
  assert.equal(badAzimuth.aiAuditPassed, false);
  assert.equal(badAzimuth.azimuthDeltaDeg, 110);
});

test('FS-037, FS-038, FS-041, FS-055: API v1 DGT ortho, LiDAR CHM, APA/ICNF restrictions & B2G compliance GeoJSON', async () => {
  const { default: express } = await import('express');
  const { createApiV1Router } = await import('../server/routes/apiV1Router.ts');
  const {
    INITIAL_CERTIFICATES,
    INITIAL_PROVIDERS,
    INITIAL_QUOTES,
  } = await import('../data/seedCatalog.ts');

  const app = express();
  app.use(express.json({ limit: '512kb' }));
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

  const srv = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });

  try {
    const addr = srv.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}/api/v1`;

    // FS-037: DGT Ortho descriptor & oversized bbox guard
    const orthoOk = await fetch(
      `${base}/geo/dgt-ortho?bbox=-9.450,38.795,-9.445,38.800&band=nir&mode=descriptor`
    );
    assert.equal(orthoOk.status, 200);
    const orthoJson = (await orthoOk.json()) as { band: string; resolutionCm: number };
    assert.equal(orthoJson.band, 'nir');
    assert.equal(orthoJson.resolutionCm, 25);

    const orthoOversized = await fetch(`${base}/geo/dgt-ortho?bbox=-10,38,-9,39&mode=descriptor`);
    assert.equal(orthoOversized.status, 400);

    // FS-038: LiDAR CHM stratification
    const chmRes = await fetch(`${base}/geo/lidar-chm?parcelId=${INITIAL_PARCELS[0].id}`);
    assert.equal(chmRes.status, 200);
    const chmJson = (await chmRes.json()) as {
      chmHeightP90M: number;
      dominantStratum: string;
      strataBreakdown: unknown[];
    };
    assert.ok(chmJson.chmHeightP90M > 0);
    assert.equal(chmJson.strataBreakdown.length, 4);

    // FS-041: APA waterline & ICNF protected restrictions + DGT Cadastre OGC URL
    const restRes = await fetch(
      `${base}/geo/protected-restrictions?parcelId=${INITIAL_PARCELS[0].id}`
    );
    assert.equal(restRes.status, 200);
    const restJson = (await restRes.json()) as {
      apaWaterlineDomain: { legalBasisPt: string };
      icnfProtectedAreas: { legalBasisPt: string };
      dgtCadastreOgcUrl: string;
    };
    assert.ok(restJson.apaWaterlineDomain.legalBasisPt.includes('54/2005'));
    assert.ok(restJson.icnfProtectedAreas.legalBasisPt.includes('169/2001'));
    assert.ok(restJson.dgtCadastreOgcUrl.startsWith('https://'));

    // FS-055: B2G Municipal GTF Anonymized GeoJSON Compliance Map
    const b2gRes = await fetch(`${base}/b2g/municipality/1111/compliance-map`);
    assert.equal(b2gRes.status, 200);
    const b2gJson = (await b2gRes.json()) as {
      type: string;
      metadata: { municipality: string; rgpdNoticePt: string };
      features: Array<{ properties: Record<string, unknown> }>;
    };
    assert.equal(b2gJson.type, 'FeatureCollection');
    assert.equal(b2gJson.metadata.municipality, 'Sintra');
    assert.ok(b2gJson.features.length >= 1);
    assert.equal(b2gJson.features[0].properties.anonymized, true);
    assert.equal('ownerNif' in b2gJson.features[0].properties, false);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

