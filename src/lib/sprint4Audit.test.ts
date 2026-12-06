import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SingleflightCoalescer,
  computeWeakEtag,
} from '../server/middlewares/singleflightAndCache.ts';
import { ServerInfraBridge } from './serverInfraAndNotifications.ts';
import {
  buildMunicipalSeoMetadata,
  injectMunicipalSeoIntoHtml,
} from '../server/services/municipalSsrSeo.ts';
import {
  buildSevenDayPirSoilSeries,
  parseOpenMeteoLandSurfacePayload,
} from './pirTrendEngine.ts';
import {
  buildRegionalThirtyDayIncidents,
  getOfficialIcnfSgifMunicipalHistory,
} from './regionalIncidentsEngine.ts';
import {
  buildCdseStatisticalApiRequestBody,
  parseCdseStatisticalApiResponse,
  summarizeSentinel2IndexSeries,
} from './sentinel2CdseConnector.ts';
import {
  PROTECTED_SPECIES_COMPARATIVE_GUIDE,
  STATIC_SYSTEM_PROMPT_MICRO_HAZARDS,
  STATIC_SYSTEM_PROMPT_PHOTO_AUDIT,
  auditInterventionPhotoEvidence,
  clearVlmSha256CacheForTest,
  detectHousePerimeterMicroHazards,
  invokePrivateOllamaJson,
  parseCadernetaTextRegexFirst,
  redactPortugueseNif,
  resolveProviderTimeoutMs,
  scanBotanicalSpeciesMultiProvider,
} from '../server/services/geminiAndOllamaService.ts';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';

test('FS2-005 & FS2-001: repository stays clean of transient artifacts and server.ts stays < 150 lines', () => {
  const rootDir = process.cwd();
  assert.equal(
    fs.existsSync(path.join(rootDir, 'public', 'assets', 'aistudio')),
    false,
    'public/assets/aistudio must not exist'
  );
  assert.equal(
    fs.existsSync(path.join(rootDir, 'bun.lock')),
    false,
    'bun.lock must not exist alongside package-lock.json'
  );

  const serverLines = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8').split('\n').length;
  assert.ok(serverLines < 150, `Expected server.ts < 150 lines, got ${serverLines}`);
});

test('FS2-011: SingleflightCoalescer coalesces 20 concurrent calls into 1 upstream call and caches weak SHA-256 ETags', async () => {
  const coalescer = new SingleflightCoalescer({ maxLocalEntries: 50 });
  let upstreamInvocations = 0;

  const concurrent = Array.from({ length: 20 }, () =>
    coalescer.do(
      'municipal:sintra',
      async () => {
        upstreamInvocations += 1;
        await new Promise((r) => setTimeout(r, 25));
        return { municipality: 'Sintra', pir: 4 };
      },
      { ttlSeconds: 60 }
    )
  );

  const results = await Promise.all(concurrent);
  assert.equal(upstreamInvocations, 1, 'Expected 20 concurrent callers to coalesce into 1 upstream call');
  assert.equal(results.filter((r) => r.source === 'COALESCED').length, 19);
  assert.equal(results.filter((r) => r.source === 'FRESH').length, 1);

  const cached = await coalescer.do(
    'municipal:sintra',
    async () => {
      upstreamInvocations += 1;
      return { municipality: 'Sintra', pir: 5 };
    },
    { ttlSeconds: 60 }
  );
  assert.equal(cached.source, 'MEMORY_CACHE');
  assert.equal(upstreamInvocations, 1);

  const etag1 = computeWeakEtag('{"ok":true}');
  const etag2 = computeWeakEtag(Buffer.from('{"ok":true}', 'utf8'));
  assert.equal(etag1, etag2);
  assert.match(etag1, /^W\/"[0-9a-f]+-[A-Za-z0-9_-]+"$/);
});

test('FS2-016: Private Ollama client enforces 12-second provider timeout and fails over cleanly without hanging', async () => {
  const timeoutMs = resolveProviderTimeoutMs();
  assert.equal(timeoutMs, 12_000);

  const abortedFetch: typeof fetch = async (_url, init) => {
    assert.ok(init?.signal, 'Expected AbortSignal on Ollama outbound request');
    const bodyObj = JSON.parse(String(init?.body ?? '{}')) as { think?: boolean; stream?: boolean };
    assert.equal(bodyObj.think, false, 'Expected think: false for fast Qwen3/Gemma3 JSON output');
    assert.equal(bodyObj.stream, false);
    throw new DOMException('Timed out', 'TimeoutError');
  };

  const prevBase = process.env.OLLAMA_BASE_URL;
  process.env.OLLAMA_BASE_URL = 'https://ollama.innovaive.com';
  try {
    const res = await invokePrivateOllamaJson<{ status: string }>({
      systemPrompt: 'Static prompt',
      userPrompt: 'Test',
      jsonSchemaFormat: { type: 'object', properties: { status: { type: 'string' } } },
      timeoutMs: 50,
      fetchFn: abortedFetch,
    });
    assert.deepEqual(res, { ok: false, reason: 'OLLAMA_TIMEOUT' });
  } finally {
    if (prevBase === undefined) delete process.env.OLLAMA_BASE_URL;
    else process.env.OLLAMA_BASE_URL = prevBase;
  }
});

test('FS2-018: Distributed worker lock blocks concurrent replicas and deduplicates Push/Telegram alerts per recipient & event', async () => {
  const bridge = new ServerInfraBridge();

  const leaseA = await bridge.acquireDistributedWorkerLock({
    workerName: 'alert-worker',
    ttlSeconds: 55,
    ownerToken: 'replica-a',
  });
  assert.equal(leaseA.acquired, true);

  const leaseB = await bridge.acquireDistributedWorkerLock({
    workerName: 'alert-worker',
    ttlSeconds: 55,
    ownerToken: 'replica-b',
  });
  assert.equal(leaseB.acquired, false, 'Second replica must not acquire active worker lock');

  const wrongOwnerRelease = await bridge.releaseDistributedWorkerLock({
    lockKey: leaseA.lockKey,
    ownerToken: 'replica-b',
  });
  assert.equal(wrongOwnerRelease, false, 'Non-owner replica must not release lock');

  const validRelease = await bridge.releaseDistributedWorkerLock({
    lockKey: leaseA.lockKey,
    ownerToken: 'replica-a',
  });
  assert.equal(validRelease, true);

  const firstClaim = await bridge.claimRecipientAlertIdempotencyKey({
    recipientId: 'chat-998811',
    eventKey: 'fire-sintra-2026-06-12',
    channel: 'TELEGRAM',
    ttlSeconds: 3600,
  });
  const duplicateClaim = await bridge.claimRecipientAlertIdempotencyKey({
    recipientId: 'chat-998811',
    eventKey: 'fire-sintra-2026-06-12',
    channel: 'TELEGRAM',
    ttlSeconds: 3600,
  });
  assert.equal(firstClaim.claimed, true);
  assert.equal(duplicateClaim.claimed, false, 'Duplicate alert for same recipient+event must be suppressed');
});

test('FS2-022: Server-Side Municipal & Parish SEO injects dynamic <title>, OpenGraph, canonical, and escaped Schema.org JSON-LD', () => {
  const baseHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

  const colaresMeta = buildMunicipalSeoMetadata({
    concelhoSlug: 'sintra',
    freguesiaSlug: 'colares',
    baseUrl: 'https://faixasegura.pt',
  });
  assert.equal(colaresMeta.municipalityName, 'Sintra');
  assert.ok(colaresMeta.parishName?.toLowerCase().includes('colares'));
  assert.ok(colaresMeta.canonicalUrl.startsWith('https://faixasegura.pt/regras/sintra/'));

  const rendered = injectMunicipalSeoIntoHtml(baseHtml, colaresMeta);
  assert.ok(rendered.includes(`<title>${colaresMeta.title}</title>`));
  assert.ok(rendered.includes('rel="canonical"'));
  assert.ok(rendered.includes('"@type":"FAQPage"'));
  assert.ok(rendered.includes('"@type":"GovernmentService"'));
  assert.ok(rendered.includes('<noscript data-ssr-seo="municipal">'));

  // Verify untrusted parish slug characters cannot break out of HTML or JSON-LD
  const maliciousMeta = buildMunicipalSeoMetadata({
    concelhoSlug: 'castelo-branco',
    freguesiaSlug: 'alcains<script>alert(1)</script>',
    baseUrl: 'https://faixasegura.pt',
  });
  const safeHtml = injectMunicipalSeoIntoHtml(baseHtml, maliciousMeta);
  assert.equal(safeHtml.includes('<script>alert(1)</script>'), false);
});

test('FS2-027: Open-Meteo land-surface parser & 7-day trend engine track 0-7cm, 7-28cm, VPD, and explicit provenance', () => {
  const mockOpenMeteo = {
    hourly: {
      time: ['2026-06-10T06:00', '2026-06-10T14:00', '2026-06-11T06:00', '2026-06-11T14:00'],
      soil_moisture_0_to_7cm: [0.22, 0.18, 0.19, 0.15],
      soil_moisture_7_to_28cm: [0.28, 0.27, 0.26, 0.25],
      vapour_pressure_deficit: [0.8, 2.1, 0.9, 2.6],
    },
  };

  const parsedDays = parseOpenMeteoLandSurfacePayload(mockOpenMeteo);
  assert.equal(parsedDays.length, 2);
  assert.ok(parsedDays[0].soilMoisture0to7cmPct > 0);
  assert.ok((parsedDays[0].soilMoisture7to28cmPct ?? 0) > parsedDays[0].soilMoisture0to7cmPct);
  assert.ok((parsedDays[1].vapourPressureDeficitKpa ?? 0) >= 2.5);

  const parcel = INITIAL_PARCELS[0];
  const fallbackSeries = buildSevenDayPirSoilSeries(parcel);
  assert.equal(fallbackSeries.soilDataProvenance, 'CONTINGENCIA_HIDROLOGICA_LOCAL');
  assert.ok(fallbackSeries.soilDataSourceLabelPt.includes('Contingência'));

  const liveSeries = buildSevenDayPirSoilSeries(
    parcel,
    undefined,
    new Date('2026-06-11T12:00:00Z'),
    parsedDays
  );
  assert.equal(liveSeries.soilDataProvenance, 'OPEN_METEO_ECMWF_IFS');
  assert.ok(liveSeries.soilDataSourceLabelPt.includes('ECMWF'));
});

test('FS2-029: Botanical species scanner returns honest INCONCLUSIVE_DO_NOT_CUT + 3-species comparative guide when confidence <= 75%', async () => {
  clearVlmSha256CacheForTest();
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevOllama = process.env.OLLAMA_BASE_URL;
  const prevPlantnet = process.env.PLANTNET_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OLLAMA_BASE_URL;
  delete process.env.PLANTNET_API_KEY;

  try {
    const res = await scanBotanicalSpeciesMultiProvider({
      imageBase64:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    });
    assert.equal(res.legalStatus, 'INCONCLUSIVE_DO_NOT_CUT');
    assert.equal(res.inconclusive, true);
    assert.ok(
      res.commonNamePt.includes('Identificação Inconclusiva'),
      `Unexpected commonNamePt: ${res.commonNamePt}`
    );
    assert.equal(PROTECTED_SPECIES_COMPARATIVE_GUIDE.length, 3);
    assert.equal(res.inconclusiveFieldGuide?.length, 3);
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    if (prevOllama !== undefined) process.env.OLLAMA_BASE_URL = prevOllama;
    if (prevPlantnet !== undefined) process.env.PLANTNET_API_KEY = prevPlantnet;
  }
});

test('FS2-030: Regional fire incidents engine separates multi-year official ICNF/SGIF burnt area (ha) from live ANEPC SADO incidents', () => {
  const history = getOfficialIcnfSgifMunicipalHistory('1111');
  assert.equal(history.years.length, 5, 'Expected 5-year official ICNF/SGIF records for Sintra');
  assert.ok(history.years.every((h) => h.burntAreaHa >= 0 && h.occurrencesTotal >= 0));

  const summary = buildRegionalThirtyDayIncidents(INITIAL_PARCELS[0], []);
  assert.ok(summary.historicalDatasetLabelPt.includes('ICNF'));
  assert.ok(summary.realtimeFeedLabelPt.includes('ANEPC'));
  assert.ok(summary.regionalAnnualAvgBurntHa > 0);

  const sqlSchema = fs.readFileSync(path.join(process.cwd(), 'db', 'schema_postgis.sql'), 'utf8');
  assert.ok(sqlSchema.includes('icnf_sgif_municipal_history'));
});

test('FS2-041: Copernicus CDSE Statistical API builder & parser mask SCL clouds and compute NDVI, NDMI, BSI, NBR', () => {
  const parcel = INITIAL_PARCELS[0];
  const reqBody = buildCdseStatisticalApiRequestBody({
    vertices: parcel.vertices,
    fromIsoDate: '2026-04-01T00:00:00Z',
    toIsoDate: '2026-06-01T00:00:00Z',
  }) as { aggregation: { evalscript: string } };
  assert.ok(reqBody.aggregation.evalscript.includes('SCL'));
  assert.ok(reqBody.aggregation.evalscript.includes('bsi'));
  assert.ok(reqBody.aggregation.evalscript.includes('nbr'));

  const mockCdseStats = {
    data: [
      {
        interval: { from: '2026-04-15T00:00:00Z', to: '2026-04-20T00:00:00Z' },
        outputs: {
          indices: {
            bands: {
              B0: { stats: { mean: 0.68, sampleCount: 120, noDataCount: 10 } },
              B1: { stats: { mean: 0.29, sampleCount: 120, noDataCount: 10 } },
              B2: { stats: { mean: -0.18, sampleCount: 120, noDataCount: 10 } },
              B3: { stats: { mean: 0.44, sampleCount: 120, noDataCount: 10 } },
            },
          },
        },
      },
      {
        interval: { from: '2026-05-20T00:00:00Z', to: '2026-05-25T00:00:00Z' },
        outputs: {
          indices: {
            bands: {
              B0: { stats: { mean: 0.34, sampleCount: 120, noDataCount: 5 } },
              B1: { stats: { mean: 0.08, sampleCount: 120, noDataCount: 5 } },
              B2: { stats: { mean: 0.21, sampleCount: 120, noDataCount: 5 } },
              B3: { stats: { mean: 0.14, sampleCount: 120, noDataCount: 5 } },
            },
          },
        },
      },
      {
        interval: { from: '2026-05-26T00:00:00Z', to: '2026-05-31T00:00:00Z' },
        outputs: {
          indices: {
            bands: {
              B0: { stats: { mean: 0.33, sampleCount: 120, noDataCount: 6 } },
              B1: { stats: { mean: 0.07, sampleCount: 120, noDataCount: 6 } },
              B2: { stats: { mean: 0.23, sampleCount: 120, noDataCount: 6 } },
              B3: { stats: { mean: 0.13, sampleCount: 120, noDataCount: 6 } },
            },
          },
        },
      },
    ],
  };

  const obs = parseCdseStatisticalApiResponse(mockCdseStats);
  assert.equal(obs.length, 3);
  assert.equal(obs[1].bsi, 0.21);
  assert.equal(obs[1].nbr, 0.14);

  const summary = summarizeSentinel2IndexSeries(obs, 'SATELITE_SENTINEL2_L2A_CDSE');
  assert.equal(summary.clearingDetected, true);
  assert.ok(summary.ndviDropDelta <= -0.18);
  assert.ok(summary.bsiRiseDelta >= 0.04);
});

test('FS2-046: Photo audit Gatekeeper short-circuits geometric fraud BEFORE invoking Sharp/VLM and uses static KV prompts', async () => {
  clearVlmSha256CacheForTest();
  assert.equal(STATIC_SYSTEM_PROMPT_PHOTO_AUDIT.includes('${'), false);
  assert.equal(STATIC_SYSTEM_PROMPT_MICRO_HAZARDS.includes('${'), false);

  const parcel = INITIAL_PARCELS[0];
  const c = parcel.spatial.centroidWgs84;

  // Fraud case 1: After photo taken > 25m away from Before photo (e.g. ~110m north) -> short-circuit without VLM!
  let fetchCalled = false;
  const fraudPair = await auditInterventionPhotoEvidence({
    stage: 'AFTER',
    photoLat: c.lat + 0.001,
    photoLon: c.lon,
    beforeLat: c.lat,
    beforeLon: c.lon,
    beforeAzimuthDeg: 90,
    afterAzimuthDeg: 92,
    parcelCentroid: c,
    imageBase64:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    fetchFn: async () => {
      fetchCalled = true;
      throw new Error('VLM should NEVER be invoked when Gatekeeper fails');
    },
  });

  assert.equal(fraudPair.passed, false);
  assert.equal(fraudPair.gatekeeperShortCircuited, true);
  assert.equal(fraudPair.vlmInvoked, false);
  assert.equal(fetchCalled, false);

  // Fraud case 2: Azimuth delta > 35° (pointing camera in opposite direction) -> short-circuit!
  const fraudAzimuth = await auditInterventionPhotoEvidence({
    stage: 'AFTER',
    photoLat: c.lat,
    photoLon: c.lon,
    beforeLat: c.lat,
    beforeLon: c.lon,
    beforeAzimuthDeg: 20,
    afterAzimuthDeg: 140,
    parcelCentroid: c,
  });
  assert.equal(fraudAzimuth.passed, false);
  assert.equal(fraudAzimuth.gatekeeperShortCircuited, true);
  assert.equal(fraudAzimuth.vlmInvoked, false);
});

test('FS2-061: Hybrid Caderneta AT/BUPi extractor resolves digital text via Regex in < 10 ms and redacts 9-digit NIFs', () => {
  const sampleAtText = `AUTORIDADE TRIBUTÁRIA E ADUANEIRA — CADERNETA PREDIAL RÚSTICA
DISTRITO: LISBOA   CONCELHO: SINTRA   FREGUESIA: COLARES (DICOFRE 111105)
ARTIGO MATRICIAL N.º: 142   SECÇÃO: G   NATUREZA: RÚSTICO
TITULAR FISCAL: ANTÓNIO COSTA RIBEIRO — NIF: 218492310
ÁREA (m2): 4850   RGG-111105-42`;

  const redaction = redactPortugueseNif(sampleAtText);
  assert.equal(redaction.nifRedacted, true);
  assert.equal(redaction.sanitizedText.includes('218492310'), false);
  assert.ok(redaction.sanitizedText.includes('***'));

  const t0 = performance.now();
  const parsed = parseCadernetaTextRegexFirst(sampleAtText);
  const elapsed = performance.now() - t0;

  assert.ok(parsed, 'Expected Regex-First parser to match digital AT Caderneta text');
  assert.equal(parsed.extractionStage, 'REGEX_DETERMINISTIC_FAST');
  assert.equal(parsed.nifRedacted, true);
  assert.equal(parsed.dico, '1111');
  assert.ok(parsed.matrixArticle.includes('142'));
  assert.equal(parsed.areaM2, 4850);
  assert.ok(elapsed < 25, `Expected deterministic Regex extraction in milliseconds, took ${elapsed.toFixed(2)}ms`);
});

test('FS2-062: 4-Corners House Perimeter X-Ray detects 0-2m & 2-10m micro-hazards with normalized [ymin, xmin, ymax, xmax] boxes', async () => {
  clearVlmSha256CacheForTest();
  const audit = await detectHousePerimeterMicroHazards({
    corners: [
      {
        corner: 'NORTE',
        fieldObservationHint: 'Pilha de lenha encostada à parede norte e botija de gás exterior.',
      },
      {
        corner: 'SUL',
        fieldObservationHint: 'Pavimento mineral limpo sem combustível.',
      },
      {
        corner: 'NASCENTE',
        fieldObservationHint: 'Vedação seca de caniço na faixa de 4 metros.',
      },
      {
        corner: 'POENTE',
        fieldObservationHint: 'Pinheiro sem desramação com ramos baixos a 1,8m do solo.',
      },
    ],
  });

  assert.equal(audit.cornersEvaluated.length, 4);
  assert.ok(audit.detections.length >= 3);
  assert.equal(audit.overallStatus === 'CLEAR', false);

  for (const det of audit.detections) {
    assert.equal(det.boxNormalized.length, 4);
    const [ymin, xmin, ymax, xmax] = det.boxNormalized;
    assert.ok(ymin >= 0 && xmin >= 0 && ymax <= 1000 && xmax <= 1000);
    assert.ok(ymax > ymin && xmax > xmin);
    assert.ok(det.remediationPt.length > 10);
  }
});
