import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_CERTIFICATES, INITIAL_PARCELS } from '../data/seedCatalog.ts';
import {
  buildIcnfForestryManifestSummary,
  evaluateIbhsTwoTierCertification,
  extractYear1RenewalWaypoints,
  validateSimplifiedAnnualRenewalPhoto,
} from './qrVerification.ts';
import {
  computeWetBulbGlobeTemperatureC,
  evaluateActiveFireEmergencyEvacuationMode,
  fetchAirQualityAndHeatSafetyReport,
} from './officialAlertsIngestor.ts';
import { evaluateOfficialAigpAndCondominioIntersection } from './vectorContextIngestor.ts';
import { applyBiogeographicFloraPriors } from './homeHardeningAndFloraEngine.ts';
import { computeIbhsResilientNeighborhoodProgress } from './villageGroupBuyEngine.ts';
import {
  TRACTOR_LINK_TTL_MS,
  buildSanitizedTractorOperatorRecord,
  drainOfflineTractorCompletions,
  enqueueOfflineTractorCompletion,
  evaluateOperatorGpsProximityToBoundary,
  isTractorOperatorLinkExpired,
  loadTractorBriefingOffline,
  saveTractorBriefingOffline,
  type SimpleTractorStorage,
} from './tractorOperatorLinkEngine.ts';
import { computeDeterministicEnforcementNotice } from '../server/services/ai/enforcementNoticeService.ts';
import {
  computeB2bUnderwritingScore,
  computeInsurtechWebhookSignatureHex,
} from '../server/routes/insurtechApiRouter.ts';
import { optimizeMunicipalChipperVrp } from './chipperVrpOptimizer.ts';
import {
  generateIcnfManifestAndQuercusPdf,
  generateMunicipalEnforcementResponsePdf,
} from './pdfTemplates.ts';
import { validateSafeExternalUrl } from './urlSafety.ts';
import type {
  BotanicalSpeciesScanResult,
  ChipperPickupRequest,
  ComplianceCertificate,
  ParcelRecord,
} from '../types/domain.ts';

function makeMemoryStorage(): SimpleTractorStorage {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

test('FS3-033: Two-tier IBHS Wildfire Prepared Home 2026 certification & 3-year simplified annual renewal', () => {
  const essentialEval = evaluateIbhsTwoTierCertification({
    homeHardeningChecklist: {
      guttersCleanNoNeedles: true,
      chimneySparkMesh3mm: false,
      shuttersNonWoodOrProtected: true,
      noReedHeatherFence10m: false,
      gasAndFirewoodCleared10m: true,
      waterSprinklerHoseReady: true,
    },
    zone0Inert0to2mConfirmed: false,
  });
  assert.equal(essentialEval.eligibleTier, 'ESSENTIAL_DL82');
  assert.ok(essentialEval.missingForEnhancedTierPt.length >= 2);
  assert.equal(essentialEval.renewalCycleYear, 1);

  const year1Cert = INITIAL_CERTIFICATES[0];
  const enhancedYear2Eval = evaluateIbhsTwoTierCertification({
    homeHardeningChecklist: {
      guttersCleanNoNeedles: true,
      chimneySparkMesh3mm: true,
      shuttersNonWoodOrProtected: true,
      noReedHeatherFence10m: true,
      gasAndFirewoodCleared10m: true,
      waterSprinklerHoseReady: true,
    },
    zone0Inert0to2mConfirmed: true,
    priorParcelCertificates: [{ ...year1Cert, issuedAt: '2025-05-15T10:00:00Z' }],
    nowYear: 2026,
  });
  assert.equal(enhancedYear2Eval.eligibleTier, 'ENHANCED_HOME_HARDENED');
  assert.equal(enhancedYear2Eval.missingForEnhancedTierPt.length, 0);
  assert.equal(enhancedYear2Eval.renewalCycleYear, 2);
  assert.equal(enhancedYear2Eval.simplifiedRenewalEligible, true);

  const waypoints = extractYear1RenewalWaypoints(year1Cert.photos);
  assert.ok(waypoints.length >= 1);
  const wp0 = waypoints[0];

  const validRenewal = validateSimplifiedAnnualRenewalPhoto({
    waypoint: wp0,
    candidatePhoto: {
      lat: wp0.lat + 0.00005,
      lon: wp0.lon - 0.00005,
      azimuthDeg: (wp0.azimuthDeg + 12) % 360,
    },
  });
  assert.equal(validRenewal.matched, true);
  assert.ok(validRenewal.distanceM <= 25);

  const misalignedRenewal = validateSimplifiedAnnualRenewalPhoto({
    waypoint: wp0,
    candidatePhoto: {
      lat: wp0.lat + 0.001,
      lon: wp0.lon,
      azimuthDeg: (wp0.azimuthDeg + 95) % 360,
    },
  });
  assert.equal(misalignedRenewal.matched, false);
});

test('FS3-035: Active wildfire emergency mode (<= 10 km) activates 112 & Aldeia Segura evacuation checklist', () => {
  const parcel = INITIAL_PARCELS[0];
  const c = parcel.spatial.centroidWgs84;

  const emergency = evaluateActiveFireEmergencyEvacuationMode({
    parcelCentroid: c,
    municipality: parcel.municipality,
    parish: parcel.parish,
    windFromDirectionDeg: 0,
    activeFires: [
      {
        id: 'fire-near-1',
        municipality: parcel.municipality,
        parish: parcel.parish,
        nature: 'Povoamento Florestal',
        status: 'Em Curso',
        lat: c.lat + 0.032, // ~3.5 km North
        lon: c.lon,
        distanceKm: 3.5,
        operatives: 84,
        vehicles: 24,
        aerialMeans: 4,
        startedAt: 'Início 14:20 · Em Curso',
        source: 'ANEPC Proteção Civil (Tempo Real)',
      },
    ],
  });

  assert.equal(emergency.emergencyActive, true);
  assert.ok(emergency.nearestFireDistanceKm !== null && emergency.nearestFireDistanceKm <= 10);
  assert.equal(emergency.upwindApproachWarning, true);
  assert.equal(emergency.emergencyPhone, '112');
  assert.equal(emergency.checklist.length, 5);

  const calm = evaluateActiveFireEmergencyEvacuationMode({
    parcelCentroid: c,
    municipality: parcel.municipality,
    parish: parcel.parish,
    activeFires: [],
  });
  assert.equal(calm.emergencyActive, false);
});

test('FS3-036: Automated ICNF SiNMP resinous manifest & DL 169/2001 Quercus prior permit PDF generation', async () => {
  const parcelWithOaks: ParcelRecord = {
    ...INITIAL_PARCELS[0],
    hasProtectedOaks: true,
    landClass: 'FOREST_SCRUB',
  };
  const manifest = buildIcnfForestryManifestSummary({
    parcel: parcelWithOaks,
    quercusRequestedAction: 'SANITARY_PRUNING_ONLY',
  });

  assert.equal(manifest.sinmpNematodeZoneActive, true);
  assert.equal(manifest.manifestKind, 'COMBINED_SINMP_AND_QUERCUS');
  assert.ok(manifest.estimatedPinusVolumeM3 > 0);
  assert.ok(manifest.copyReadySummaryPt.includes('EPSG:3763'));

  const pdfBytes = await generateIcnfManifestAndQuercusPdf({
    manifest,
    ownerName: 'Maria Silva',
    ownerNif: '123456789',
    matrixArticle: parcelWithOaks.matrixArticle,
  });
  const header = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
  assert.equal(header, '%PDF-');
  assert.ok(pdfBytes.byteLength > 1000);
});

test('FS3-039: Copernicus CAMS / Open-Meteo smoke plume & WBGT heat-stress safety assessment', async () => {
  const hotHumidWbgt = computeWetBulbGlobeTemperatureC(36, 58);
  const mildWbgt = computeWetBulbGlobeTemperatureC(21, 40);
  assert.ok(hotHumidWbgt > mildWbgt);
  assert.ok(hotHumidWbgt >= 29);

  const smokeReport = await fetchAirQualityAndHeatSafetyReport({
    lat: 39.82,
    lon: -8.15,
    fallbackAirTempC: 31,
    fallbackRhPct: 35,
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          current: {
            pm2_5: 64.2,
            pm10: 98.5,
            carbon_monoxide: 780,
            european_aqi: 92,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch,
  });

  assert.equal(smokeReport.sourceMode, 'LIVE_OPEN_METEO_CAMS');
  assert.equal(smokeReport.smokePlumeDetected, true);
  assert.equal(smokeReport.ffp2MaskRequired, true);
  assert.equal(smokeReport.workSafetyLevel, 'SUSPEND_HEAVY_FIELD_WORK');
});

test('FS3-040: Official AIGP / OIGP & Condomínio de Aldeia spatial intersection (SNIG WFS + catalog)', async () => {
  const parcel = INITIAL_PARCELS[0];
  const liveHit = await evaluateOfficialAigpAndCondominioIntersection({
    parcel,
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                codigo: 'AIGP-TEST-01',
                tipo: 'AIGP',
                designacao: 'AIGP Pinhal Interior Teste',
                entidade_gestora: 'OPF Pinhal Interior',
                taxa_apoio: 85,
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch,
  });

  assert.equal(liveHit.sourceMode, 'LIVE_SNIG_WFS_INTERSECTS');
  assert.equal(liveHit.intersectsAigp, true);
  assert.equal(liveHit.matchedPerimeters[0].fundingRatePct, 85);
  assert.ok(liveHit.estimatedSupportEur > 0);
});

test('FS3-048: 2nd-stage botanical classifier fuses terrestrial scan with COS/IFN biogeographic priors', () => {
  const baseHollyScan: BotanicalSpeciesScanResult = {
    commonNamePt: 'Azevinho',
    scientificName: 'Ilex aquifolium',
    confidencePct: 82,
    legalStatus: 'PROHIBITED_HOLLY',
    legalBasisPt: 'Decreto-Lei n.º 423/89',
    pruningOrFellingActionPt: 'PROIBIDO CORTAR.',
    spacingRequirementM: 4,
    providerLabel: 'DETERMINISTIC_FLORA_GUIDE',
  };

  // Lowland Alentejo Montado (< 420 m, DICO 0705 Évora) warns of young spiny Quercus rotundifolia confusion
  const alentejoRefined = applyBiogeographicFloraPriors(baseHollyScan, {
    dico: '0705',
    dicofre: '070501',
    altitudeM: 230,
    cosForestClassPt: 'Montado de Azinheira e Sobreiro',
  });
  assert.ok(alentejoRefined.biogeographicPriorNotePt?.includes('Azinheira'));

  // Humid Northern Montane (>= 500 m, DICO 1714 Vila Real) boosts Ilex aquifolium confidence
  const montaneRefined = applyBiogeographicFloraPriors(baseHollyScan, {
    dico: '1714',
    dicofre: '171401',
    altitudeM: 780,
    cosForestClassPt: 'Carvalhal e folhosas autóctones de montanha',
  });
  assert.ok(montaneRefined.confidencePct > baseHollyScan.confidencePct);
});

test('FS3-049: IBHS Wildfire Prepared Neighborhood 2026 seal enforces >= 75% real compliance and 0% when empty', () => {
  const emptyProgress = computeIbhsResilientNeighborhoodProgress({
    cellId: 'EYCKP9',
    municipality: 'Sertã',
    parish: 'Cernache do Bonjardim',
    parcelsInScope: [{ ...INITIAL_PARCELS[0], isDemoSeed: true }],
    certificates: INITIAL_CERTIFICATES,
  });
  assert.equal(emptyProgress.monitoredParcelsCount, 0);
  assert.equal(emptyProgress.compliancePct, 0);
  assert.equal(emptyProgress.sealUnlocked, false);

  const realParcels: ParcelRecord[] = [0, 1, 2, 3].map((idx) => ({
    ...INITIAL_PARCELS[0],
    id: `real-p-${idx}`,
    isDemoSeed: false,
  }));
  const certs: ComplianceCertificate[] = [0, 1, 2].map((idx) => ({
    ...INITIAL_CERTIFICATES[0],
    id: `cert-real-${idx}`,
    parcelId: `real-p-${idx}`,
    certificateStatus: 'VALID',
    certificationTier: 'ENHANCED_HOME_HARDENED',
  }));

  const unlockedProgress = computeIbhsResilientNeighborhoodProgress({
    cellId: 'EYCKP9',
    municipality: 'Sertã',
    parish: 'Cernache do Bonjardim',
    parcelsInScope: realParcels,
    certificates: certs,
  });
  assert.equal(unlockedProgress.monitoredParcelsCount, 4);
  assert.equal(unlockedProgress.compliantParcelsCount, 3);
  assert.equal(unlockedProgress.compliancePct, 75);
  assert.equal(unlockedProgress.sealUnlocked, true);
});

test('FS3-050: Offline 48h Tractor Operator link strips all owner PII, enforces 48h TTL & queues offline completions', () => {
  const parcelWithSecretOwner: ParcelRecord = {
    ...INITIAL_PARCELS[0],
    ownerUid: 'owner-nif-299888777-secret@example.com',
    hasProtectedOaks: true,
  };
  const nowMs = Date.UTC(2026, 5, 10, 8, 0, 0);
  const briefing = buildSanitizedTractorOperatorRecord({
    tokenId: 'op-test-1',
    signedToken: 'op-test-1.deadbeef',
    parcel: parcelWithSecretOwner,
    appBaseUrl: 'https://faixasegura.pt',
    operatorLabelPt: 'Sr. António — Trator Florestal',
    nowMs,
  });

  const serialized = JSON.stringify(briefing);
  assert.equal(serialized.includes('299888777'), false, 'Owner NIF must never appear in operator payload');
  assert.equal(
    serialized.includes('secret@example.com'),
    false,
    'Owner email must never appear in operator payload'
  );
  assert.ok(briefing.treeDirectives.some((d) => d.action === 'PROTECTED_DO_NOT_CUT_BLUE'));
  assert.equal(isTractorOperatorLinkExpired(briefing, nowMs + TRACTOR_LINK_TTL_MS - 1000), false);
  assert.equal(isTractorOperatorLinkExpired(briefing, nowMs + TRACTOR_LINK_TTL_MS + 1000), true);

  const blueTree = briefing.treeDirectives.find((d) => d.action === 'PROTECTED_DO_NOT_CUT_BLUE')!;
  const prox = evaluateOperatorGpsProximityToBoundary({
    operatorPosition: { lat: blueTree.lat, lon: blueTree.lon },
    boundaryPolygonWgs84: briefing.boundaryPolygonWgs84,
    treeDirectives: briefing.treeDirectives,
  });
  assert.ok(prox.protectedTreeWarningPt?.includes('PROIBIDO CORTAR'));

  const memStore = makeMemoryStorage();
  saveTractorBriefingOffline(briefing, memStore);
  assert.equal(loadTractorBriefingOffline('op-test-1.deadbeef', memStore)?.parcelId, briefing.parcelId);

  enqueueOfflineTractorCompletion(
    {
      signedToken: 'op-test-1.deadbeef',
      lat: blueTree.lat,
      lon: blueTree.lon,
      azimuthDeg: 180,
      notesPt: 'Roça concluída sem rede 4G',
      queuedAtIso: new Date(nowMs).toISOString(),
    },
    memStore
  );
  const drained = drainOfflineTractorCompletions(memStore);
  assert.equal(drained.length, 1);
  assert.equal(drainOfflineTractorCompletions(memStore).length, 0);
});

test('FS3-051: GNR / Municipal enforcement notice simulator computes deadline, fines & formal GTF PDF', async () => {
  const sim = computeDeterministicEnforcementNotice({
    rawNoticeText:
      'Guarda Nacional Republicana - SEPNA. Notificação Proc. n.º GNR-2026/4412 em freguesia prioritária APPF. Fica notificado para proceder à limpeza no prazo de 15 dias a contar de 2026-06-01.',
    nowDate: new Date('2026-06-06T12:00:00Z'),
  });

  assert.equal(sim.issuingAuthority, 'GNR_SEPNA');
  assert.equal(sim.voluntaryComplianceDays, 15);
  assert.equal(sim.voluntaryDeadlineIso, '2026-06-16');
  assert.equal(sim.isPriorityParish, true);
  assert.equal(sim.statutoryFineMinEur, 500);
  assert.equal(sim.statutoryFineMaxEur, 5000);
  assert.equal(sim.extractedReferenceCode, 'GNR-2026/4412');

  const pdf = await generateMunicipalEnforcementResponsePdf({
    simulation: { ...sim, providerUsed: 'DETERMINISTIC_LEGAL_PARSER' },
    ownerName: 'João Pereira',
    ownerNif: '198765432',
  });
  assert.equal(Buffer.from(pdf.slice(0, 5)).toString('ascii'), '%PDF-');
});

test('FS3-055: InsurTech transparent factor breakdown, right of contestation & HTTPS anti-SSRF webhook signature', () => {
  const parcel = INITIAL_PARCELS[0];
  const score = computeB2bUnderwritingScore({
    parcel,
    certificates: [],
  });
  assert.equal(score.factorBreakdown?.length, 5);
  const totalWeight = (score.factorBreakdown ?? []).reduce((s, f) => s + f.weightPct, 0);
  assert.equal(totalWeight, 100);
  assert.ok(score.appealRightsPt?.rightToContestSummaryPt.includes('Direito de Contraditório'));
  assert.equal(
    score.appealRightsPt?.appealWebhookEndpoint,
    '/api/v1/b2b/mitigation-appeals/subscribe'
  );

  const sig = computeInsurtechWebhookSignatureHex('{"event":"MITIGATION_CERTIFICATE_ISSUED"}', 'test-secret-key-123456');
  assert.equal(sig.length, 64);

  assert.equal(validateSafeExternalUrl('http://insurer.example.com/webhook', { allowHttp: false }).valid, false);
  assert.equal(validateSafeExternalUrl('https://127.0.0.1/webhook', { allowHttp: false }).valid, false);
  assert.equal(validateSafeExternalUrl('https://api.seguradora-exemplo.pt/webhooks/fgc', { allowHttp: false }).valid, true);
});

test('FS3-056: Capacitated VRP + 2-opt slash chipper optimizer splits loads by m3 capacity & reduces tour distance', async () => {
  const depot = { lat: 39.805, lon: -8.098 };
  const stops: ChipperPickupRequest[] = [
    {
      id: 'ch-1',
      parcelId: 'p-1',
      parcelLabel: 'Portão Norte',
      dicofre: '050903',
      parish: 'Cernache',
      municipality: 'Sertã',
      dico: '0509',
      ownerName: 'Utente 1',
      contactPhone: '910000001',
      gatePinWgs84: { lat: 39.835, lon: -8.095 },
      gatePinPtTm06: { x: 4200, y: 18500 },
      estimatedSlashM3: 7,
      biomassDestination: 'ESTILHA_COMPOSTAGEM_LOCAL',
      notesPt: 'Junto ao portão',
      status: 'AGUARDA_VIZINHOS',
      createdAtIso: '2026-06-01T09:00:00Z',
    },
    {
      id: 'ch-2',
      parcelId: 'p-2',
      parcelLabel: 'Portão Sul Extremo',
      dicofre: '050903',
      parish: 'Cernache',
      municipality: 'Sertã',
      dico: '0509',
      ownerName: 'Utente 2',
      contactPhone: '910000002',
      gatePinWgs84: { lat: 39.772, lon: -8.102 },
      gatePinPtTm06: { x: 3800, y: 11200 },
      estimatedSlashM3: 6,
      biomassDestination: 'ESTILHA_COMPOSTAGEM_LOCAL',
      notesPt: 'Junto ao portão',
      status: 'AGUARDA_VIZINHOS',
      createdAtIso: '2026-06-01T09:05:00Z',
    },
    {
      id: 'ch-3',
      parcelId: 'p-3',
      parcelLabel: 'Portão Norte Vizinho',
      dicofre: '050903',
      parish: 'Cernache',
      municipality: 'Sertã',
      dico: '0509',
      ownerName: 'Utente 3',
      contactPhone: '910000003',
      gatePinWgs84: { lat: 39.838, lon: -8.092 },
      gatePinPtTm06: { x: 4450, y: 18800 },
      estimatedSlashM3: 8,
      biomassDestination: 'ESTILHA_COMPOSTAGEM_LOCAL',
      notesPt: 'Junto ao portão',
      status: 'AGUARDA_VIZINHOS',
      createdAtIso: '2026-06-01T09:10:00Z',
    },
    {
      id: 'ch-4',
      parcelId: 'p-4',
      parcelLabel: 'Portão Sul Vizinho',
      dicofre: '050903',
      parish: 'Cernache',
      municipality: 'Sertã',
      dico: '0509',
      ownerName: 'Utente 4',
      contactPhone: '910000004',
      gatePinWgs84: { lat: 39.775, lon: -8.099 },
      gatePinPtTm06: { x: 4010, y: 11500 },
      estimatedSlashM3: 7,
      biomassDestination: 'ESTILHA_COMPOSTAGEM_LOCAL',
      notesPt: 'Junto ao portão',
      status: 'AGUARDA_VIZINHOS',
      createdAtIso: '2026-06-01T09:15:00Z',
    },
  ];

  const plan = await optimizeMunicipalChipperVrp({
    requests: stops,
    municipality: 'Sertã',
    dico: '0509',
    depotWgs84: depot,
    truckCapacityM3: 16,
    skipLiveOsrm: true,
  });

  assert.equal(plan.totalStops, 4);
  assert.equal(plan.totalSlashVolumeM3, 28);
  assert.equal(plan.trips.length, 2);
  for (const trip of plan.trips) {
    assert.ok(trip.tripSlashVolumeM3 <= 16, `Trip load ${trip.tripSlashVolumeM3} must respect 16 m³ capacity`);
    assert.ok(trip.googleMapsMultiStopUrl.startsWith('https://www.google.com/maps/dir/'));
    assert.ok(trip.wazeFirstStopUrl.startsWith('https://waze.com/ul'));
  }
  assert.ok(plan.optimizedDistanceKm <= plan.naiveDistanceKm);
  assert.ok(plan.printableDriverSheetTextPt.includes('FOLHA DE OBRA DIÁRIA'));
});

test('Sprint 5 architectural invariants & 66-ticket audit matrix status verification', () => {
  const rootDir = process.cwd();

  const serverLines = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8').split('\n').length;
  assert.ok(serverLines < 150, `server.ts must stay < 150 lines, got ${serverLines}`);

  const apiV1Content = fs.readFileSync(
    path.join(rootDir, 'src', 'server', 'routes', 'apiV1Router.ts'),
    'utf8'
  );
  const apiV1Lines = apiV1Content.split('\n').length;
  assert.ok(apiV1Lines < 120, `apiV1Router.ts must stay < 120 lines, got ${apiV1Lines}`);
  assert.equal(/sprint/i.test(apiV1Content), false, 'apiV1Router.ts must not contain *sprint* imports');

  const geminiServiceLines = fs
    .readFileSync(path.join(rootDir, 'src', 'server', 'services', 'geminiAndOllamaService.ts'), 'utf8')
    .split('\n').length;
  assert.ok(geminiServiceLines < 60, `geminiAndOllamaService.ts must stay < 60 lines, got ${geminiServiceLines}`);

  const orthoClientBytes = fs.statSync(
    path.join(rootDir, 'src', 'lib', 'orthophotoInferenceService.ts')
  ).size;
  assert.ok(orthoClientBytes < 12_000, `orthophotoInferenceService.ts must stay < 12 KB, got ${orthoClientBytes}`);

  const statusDoc = fs.readFileSync(
    path.join(rootDir, 'docs', 'STATUS_TICKETS_AUDITORIA_FS3.md'),
    'utf8'
  );
  const auditoriaRoot = fs.readFileSync(path.join(rootDir, 'auditoria_1.md'), 'utf8');

  const sprint5TicketIds = [
    'FS3-033',
    'FS3-035',
    'FS3-036',
    'FS3-039',
    'FS3-040',
    'FS3-048',
    'FS3-049',
    'FS3-050',
    'FS3-051',
    'FS3-055',
    'FS3-056',
  ];
  for (const tid of sprint5TicketIds) {
    assert.ok(statusDoc.includes(tid), `STATUS_TICKETS_AUDITORIA_FS3.md must include ${tid}`);
    assert.ok(auditoriaRoot.includes(tid), `auditoria_1.md must include ${tid}`);
  }
});
