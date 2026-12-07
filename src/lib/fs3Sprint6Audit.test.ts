import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import type { ComplianceCertificate, ParcelRecord } from '../types/domain';
import {
  classifyNaturalFirebreakExemptionsDespacho675,
  computeParcelFgc,
} from './spatialEngine';
import {
  buildAgtechWorkAndExclusionFeatures,
  calculateBiomassAndFirewoodReturn,
  evaluateFirefighterAccessCorridor,
  exportAgtechTractorGpx,
  exportAgtechTractorKml,
  exportAgtechTractorShapefileZip,
} from './firefighterAccessAndAgtechEngine';
import {
  detectTopographicSaddlesAndRidgesMdt,
  evaluatePostFireAutumnAshAndLandslideAlert,
  synthesizeDeterministicMdt300mGrid,
} from './parcelHazardMonitor';
import { evaluateAnonymousNeighborPeaceCheck } from './pazNaEstremaEngine';
import {
  buildMunicipalPmeAnnualReport,
  computeObjectiveWuiSeverityTriageQueue,
  serializeMunicipalPmeCsv,
  serializeMunicipalPmeGeoPackageBytes,
} from './gtfPmeAndTriageEngine';
import {
  buildGuided30sWalkaroundSampleCandidates,
  computeLaplacianSharpnessVariance,
} from './videoWalkaroundKeyframeExtractor';
import { predictSpringRegrowthOptimalCuttingWindow } from './pirTrendEngine';
import {
  buildSampleForestryAtQrPayload,
  parsePortugueseAtInvoiceQrPayload,
  validateNifModulo11Pure,
  verifyForestryCleaningAtInvoice,
} from './atInvoiceQrParser';

const SAMPLE_VERTICES = [
  { lat: 39.9214, lon: -8.1444 },
  { lat: 39.9214, lon: -8.1422 },
  { lat: 39.9196, lon: -8.1422 },
  { lat: 39.9196, lon: -8.1444 },
];

function makeSprint6SampleParcel(overrides?: Partial<ParcelRecord>): ParcelRecord {
  const spatial = computeParcelFgc({
    vertices: SAMPLE_VERTICES,
    buildingCenter: { lat: 39.9205, lon: -8.1433 },
    landClass: 'FOREST_SCRUB',
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)',
  });

  return {
    id: 'parcel-sprint6-test',
    label: 'Quinta da Cumeada Sprint 6',
    district: 'Leiria',
    municipality: 'Pedrógão Grande',
    parish: 'Pedrógão Grande',
    dico: '1013',
    dicofre: '101304',
    matrixArticle: 'Art.º 218 Sec. C',
    bupiRggId: 'RGG-1013-660',
    isPriorityParish: true,
    landClass: 'FOREST_SCRUB',
    dominantForestStand: 'PINHAL_EUCALIPTAL',
    hasPavedAccess: true,
    roadFrontageM: 38,
    vertices: SAMPLE_VERTICES,
    buildingCenter: { lat: 39.9205, lon: -8.1433 },
    hasEredesLine: true,
    eredesType: 'MT 15kV (Faixa 7m)',
    hasProtectedOaks: true,
    protectedOakNotes: 'Sobreiro isolado protegido junto à estrema norte (Pinhal Bravo dominante)',
    avgSlopePct: 22,
    hazardLevel: 5,
    neighborInfo: {
      bupiRef: 'RGG-1013-661',
      vegetationDescription: 'Pinhal bravo denso com mato contínuo',
      shrubHeightM: 1.35,
      dominantSpecies: 'Pinhal bravo e eucalipto',
      ndvi: 0.66,
    },
    ndviHistory: [
      { date: '2026-03-01', ndvi: 0.48, ndmi: 0.22, bsi: -0.08, cloudCoverPct: 4, validPixelRatio: 0.96 },
      { date: '2026-03-15', ndvi: 0.54, ndmi: 0.25, bsi: -0.11, cloudCoverPct: 5, validPixelRatio: 0.95 },
    ],
    spatial,
    ...overrides,
  };
}

test('FS3-052: Firefighter VFCI/VTTR access corridor (>= 3.5 m x 4.0 m, 12 m turning bay) & <= 150 m motobomba water supply', () => {
  const parcel = makeSprint6SampleParcel({ avgSlopePct: 18 });
  const compliant = evaluateFirefighterAccessCorridor(parcel, {
    customCorridorWidthM: 3.8,
    customVerticalClearanceM: 4.3,
    hasPrivatePoolOrTankWithin50m: true,
  });

  assert.equal(compliant.widthCompliant, true);
  assert.equal(compliant.verticalClearanceCompliant, true);
  assert.equal(compliant.turningBayCompliant, true);
  assert.equal(compliant.overallCorridorCompliant, true);
  assert.equal(compliant.statusTier, 'OPERACIONAL_VFCI_VTTR');
  assert.equal(compliant.primaryWaterSupply.kind, 'PISCINA_PRIVADA');
  assert.equal(compliant.motobombaReachable150m, true);
  assert.ok(compliant.primaryWaterSupply.distanceToBuildingM <= 50);

  const constrained = evaluateFirefighterAccessCorridor(parcel, {
    customCorridorWidthM: 2.8,
    customVerticalClearanceM: 3.4,
  });
  assert.equal(constrained.widthCompliant, false);
  assert.equal(constrained.verticalClearanceCompliant, false);
  assert.equal(constrained.statusTier, 'SEM_ACESSO_PESADOS_CRITICO');
  assert.ok(constrained.pinchPoints.length >= 2);
});

test('FS3-053: Biomass, timber (rolaria), firewood (lenha) & woodchips (estilha) return offsets clearing invoice (> 0.5 ha commercial scale)', () => {
  const parcel = makeSprint6SampleParcel();
  const res = calculateBiomassAndFirewoodReturn(parcel, {
    standProfileOverride: 'EUCALIPTAL_PRODUCAO',
    overrideHarvestAreaM2: 7500, // 0.75 ha >= 0.5 ha commercial threshold
  });

  assert.equal(res.qualifiesCommercialScaleHalfHa, true);
  assert.ok(res.estimatedTimberRolariaM3 > 15);
  assert.ok(res.estimatedSlashWoodchipsTon > 8);
  assert.ok(res.totalBiomassReturnEur > 0);
  assert.ok(res.netClearingCostAfterBuybackEur <= res.grossClearingCostEstEur);
  assert.ok(res.billOffsetPct > 40);
  assert.ok(
    res.tradeInModalitiesAvailablePt.some((m) => m.includes('Manifesto de Corte ICNF'))
  );
});

test('FS3-054: AgTech exports produce valid GPX 1.1, OGC KML 2.2, and genuine binary ESRI Shapefile (.shp/.shx/.dbf/.prj in .zip)', () => {
  const parcel = makeSprint6SampleParcel();
  const feats = buildAgtechWorkAndExclusionFeatures(parcel);
  assert.ok(feats.some((f) => f.ringCode === 'Z1_0_2M_MINERAL'));
  assert.ok(feats.some((f) => f.ringCode === 'Z2_2_10M_DESCONTINUIDADE'));
  assert.ok(feats.some((f) => f.ringCode === 'Z3_10_50M_FAIXA_SECUNDARIA'));
  assert.ok(feats.some((f) => f.ringCode === 'EXCLUSAO_QUERCUS_ILEX'));

  const gpx = exportAgtechTractorGpx(parcel);
  assert.ok(gpx.includes('<gpx version="1.1"'));
  assert.ok(gpx.includes('<trkpt '));
  assert.ok(gpx.includes('EXCLUSAO_QUERCUS_ILEX'));

  const kml = exportAgtechTractorKml(parcel);
  assert.ok(kml.includes('<kml xmlns="http://www.opengis.net/kml/2.2">'));
  assert.ok(kml.includes('<Polygon><outerBoundaryIs><LinearRing>'));

  const zipBytes = exportAgtechTractorShapefileZip(parcel);
  assert.ok(zipBytes.byteLength > 200);
  const unzipped = unzipSync(zipBytes);
  const fileNames = Object.keys(unzipped);
  const shpKey = fileNames.find((k) => k.endsWith('.shp'));
  const shxKey = fileNames.find((k) => k.endsWith('.shx'));
  const dbfKey = fileNames.find((k) => k.endsWith('.dbf'));
  const prjKey = fileNames.find((k) => k.endsWith('.prj'));
  assert.ok(shpKey && shxKey && dbfKey && prjKey, 'Shapefile zip must include .shp, .shx, .dbf, and .prj');

  const shpView = new DataView(
    unzipped[shpKey].buffer,
    unzipped[shpKey].byteOffset,
    unzipped[shpKey].byteLength
  );
  assert.equal(shpView.getInt32(0, false), 9994, 'ESRI Shapefile Big-Endian file code must be 9994');
  assert.equal(shpView.getInt32(28, true), 1000, 'ESRI Shapefile Little-Endian version must be 1000');
  assert.equal(shpView.getInt32(32, true), 5, 'ESRI Shapefile shape type must be 5 (Polygon)');
});

test('FS3-058: Post-fire autumn ash-runoff & landslide cascading alert triggers on dNBR > 0.27 + slope > 20% + IPMA rain warning', () => {
  const emergency = evaluatePostFireAutumnAshAndLandslideAlert({
    parcelId: 'parcel-sprint6-test',
    meanDnbr: 0.52,
    avgSlopePct: 26.5,
    ipmaRainWarningLevel: 'ORANGE',
    forecastPrecipitationMm24h: 48,
  });

  assert.equal(emergency.dnbrExceedsThreshold027, true);
  assert.equal(emergency.slopeExceeds20Pct, true);
  assert.equal(emergency.heavyRainImminent, true);
  assert.equal(emergency.cascadingAlertActive, true);
  assert.equal(emergency.riskTier, 'EMERGENCIA_DERROCADA_E_CONTAMINACAO');
  assert.equal(emergency.ashWaterContaminationRisk, true);
  assert.equal(emergency.downstreamLandslideRisk, true);
  assert.ok(emergency.emergencyStabilizationActionsPt.length >= 3);

  const nominal = evaluatePostFireAutumnAshAndLandslideAlert({
    parcelId: 'parcel-sprint6-test',
    meanDnbr: 0.08,
    avgSlopePct: 24,
    ipmaRainWarningLevel: 'ORANGE',
  });
  assert.equal(nominal.cascadingAlertActive, false);
  assert.equal(nominal.riskTier, 'NOMINAL');
});

test('FS3-059: "Paz na Estrema" anonymous neighbor cross-check confirms certified or Escrow-scheduled parcels with zero PII leakage', () => {
  const parcel = makeSprint6SampleParcel();
  const neighborPoly = parcel.spatial.polygons.neighborRiskParcel;
  const refNow = new Date('2026-04-20T10:00:00Z');

  const mockCert = {
    id: 'cert-neighbor-001',
    shortCode: 'FS-2026-NEIGH',
    issuedAt: '2026-04-02T12:00:00Z',
    parcelId: 'neighbor-parcel-99',
    parcelLabel: 'Segredo Privado do Vizinho',
    municipality: 'Pedrógão Grande',
    parish: 'Pedrógão Grande',
    dico: '1013',
    dicofre: '101304',
    matrixArticle: 'Art. 999',
    bupiRggId: 'RGG-1013-661',
    ownerName: 'João Segredo Confidencial',
    ownerNif: '234567890',
    executionMode: 'CONTRACTOR',
    contractorName: 'SilviSintra Lda',
    contractorNif: '509123456',
    cleanedAreaM2: 3400,
    gpsCenter: parcel.buildingCenter,
    pirAtExecution: 2,
    photosCount: 4,
    sha256Hash: 'abc123def456',
    certificateStatus: 'ACTIVE_VERIFIED',
    spatialSnapshot: parcel.spatial,
  } as unknown as ComplianceCertificate;

  const certHit = evaluateAnonymousNeighborPeaceCheck({
    targetNeighborPolygonWgs84: neighborPoly,
    targetNeighborBupiRef: 'RGG-1013-661',
    requesterParcelId: parcel.id,
    certificates: [mockCert],
    scheduledQuotes: [],
    referenceDate: refNow,
  });

  assert.equal(certHit.peaceConfirmed, true);
  assert.equal(certHit.peaceStatus, 'CERTIFIED_VALID');
  assert.ok(certHit.anonymousAttestationRef?.startsWith('PAZ-'));
  const serializedCertHit = JSON.stringify(certHit);
  assert.equal(serializedCertHit.includes('João Segredo'), false, 'Must NEVER leak neighbor owner name');
  assert.equal(serializedCertHit.includes('234567890'), false, 'Must NEVER leak neighbor NIF');

  const escrowHit = evaluateAnonymousNeighborPeaceCheck({
    targetNeighborPolygonWgs84: neighborPoly,
    targetNeighborBupiRef: 'RGG-1013-661',
    requesterParcelId: parcel.id,
    certificates: [],
    scheduledQuotes: [
      {
        quoteId: 'qt-escrow-77',
        parcelId: 'neighbor-parcel-99',
        bupiRggId: 'RGG-1013-661',
        escrowOrQuoteStatus: 'ADJUDICATED_30_HELD',
        scheduledStartDateIso: '2026-04-28T08:00:00Z',
      },
    ],
    referenceDate: refNow,
  });
  assert.equal(escrowHit.peaceConfirmed, true);
  assert.equal(escrowHit.peaceStatus, 'ESCROW_SCHEDULED_15D');
  assert.equal(
    escrowHit.reassuranceSealPt,
    'Boa notícia: este terreno confinante já tem limpeza adjudicada e agendada'
  );

  const noRecord = evaluateAnonymousNeighborPeaceCheck({
    targetNeighborPolygonWgs84: neighborPoly,
    targetNeighborBupiRef: 'RGG-9999-000',
    requesterParcelId: parcel.id,
    certificates: [],
    scheduledQuotes: [],
    referenceDate: refNow,
  });
  assert.equal(noRecord.peaceConfirmed, false);
  assert.equal(noRecord.peaceStatus, 'NO_VERIFIED_RECORD');
});

test('FS3-060: Municipal PME annual SGIFR report aggregates ha by parish and exports AGIF CSV + valid OGC GeoPackage (.gpkg EPSG:3763)', () => {
  const parcel = makeSprint6SampleParcel();
  const certCitizen = {
    id: 'cert-pme-1',
    shortCode: 'FS-PME-1',
    issuedAt: '2026-04-10T10:00:00Z',
    parcelId: parcel.id,
    municipality: 'Pedrógão Grande',
    parish: 'Pedrógão Grande',
    dico: '1013',
    dicofre: '101304',
    bupiRggId: parcel.bupiRggId,
    executionMode: 'SELF',
    cleanedAreaM2: 4500,
    certificateStatus: 'ACTIVE_VERIFIED',
  } as unknown as ComplianceCertificate;

  const report = buildMunicipalPmeAnnualReport({
    dico: '1013',
    municipality: 'Pedrógão Grande',
    reportingYear: 2026,
    parcels: [parcel],
    certificates: [certCitizen],
    quotes: [
      {
        parcelId: 'parcel-escrow-2',
        dicofre: '101304',
        parish: 'Pedrógão Grande',
        cleanedAreaM2: 8000,
        status: 'COMPLETED_100_RELEASED',
      },
    ],
  });

  assert.equal(report.crsEpsg, 'EPSG:3763');
  assert.equal(report.citizenCertifiedParcelsCount, 1);
  assert.equal(report.operatorEscrowParcelsCount, 1);
  assert.equal(report.totalExecutedHa, 1.25);
  assert.ok(report.parishBreakdown.length >= 1);

  const csv = serializeMunicipalPmeCsv(report);
  assert.ok(csv.includes('ESQUEMA_AGIF_ICNF;ANO_CAMPANHA;DICO;MUNICIPIO'));
  assert.ok(csv.includes('EPSG:3763'));
  assert.ok(csv.includes('101304'));

  const gpkg = serializeMunicipalPmeGeoPackageBytes({ report, parcels: [parcel] });
  assert.equal(gpkg.byteLength, 4096 * 3);
  const sqliteHeader = new TextDecoder().decode(gpkg.subarray(0, 15));
  assert.equal(sqliteHeader, 'SQLite format 3');
  const dv = new DataView(gpkg.buffer, gpkg.byteOffset, gpkg.byteLength);
  assert.equal(dv.getUint32(68, false), 0x47504b47, 'OGC GeoPackage application_id must be "GPKG" (0x47504B47)');
});

test('FS3-061: Natural firebreak exemption detector subtracts rocky outcrops, water mirrors, agri mosaics & 10m APA riparian galleries', () => {
  const parcel = makeSprint6SampleParcel({ landClass: 'AGRICULTURE', avgSlopePct: 25 });
  const analysis = classifyNaturalFirebreakExemptionsDespacho675({
    parcelId: parcel.id,
    landClass: parcel.landClass,
    avgSlopePct: parcel.avgSlopePct,
    reliefM: 24,
    spatial: parcel.spatial,
    customRockOutcropPct: 14,
  });

  assert.ok(analysis.rockyOutcropsM2 > 0);
  assert.ok(analysis.agriculturalMosaicLowFuelM2 > 0);
  assert.ok(analysis.totalSubtractedNonBillableM2 > 0);
  assert.ok(analysis.netBillableClearingAreaM2 < analysis.grossMandatoryZoneAreaM2);
  assert.ok(analysis.quoteInflationAvoidedPct > 15);
  assert.ok(analysis.segments.some((s) => s.category === 'AFLORAMENTO_ROCHOSO'));
});

test('FS3-062: 360° Walkaround video keyframe sampler discards motion-blurred frames via Laplacian variance and selects 6 sharp 60° compass sectors', () => {
  const w = 48;
  const h = 48;
  const flatBlur = new Uint8ClampedArray(w * h * 4).fill(128);
  const sharpChecker = new Uint8ClampedArray(w * h * 4);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const idx = (r * w + c) * 4;
      const v = (r + c) % 2 === 0 ? 235 : 25;
      sharpChecker[idx] = v;
      sharpChecker[idx + 1] = v;
      sharpChecker[idx + 2] = v;
      sharpChecker[idx + 3] = 255;
    }
  }

  const blurScore = computeLaplacianSharpnessVariance(flatBlur, w, h, 4);
  const sharpScore = computeLaplacianSharpnessVariance(sharpChecker, w, h, 4);
  assert.equal(blurScore, 0);
  assert.ok(sharpScore > 1000, `Sharp checkerboard must yield high Laplacian variance (got ${sharpScore})`);

  const walkaround = buildGuided30sWalkaroundSampleCandidates('Moradia Pinhal');
  assert.equal(walkaround.totalEvaluated, 18);
  assert.equal(walkaround.discardedBlurryCount, 6);
  assert.equal(walkaround.selectedKeyframes.length, 6);
  assert.deepEqual(
    walkaround.selectedKeyframes.map((k) => k.compassDegrees),
    [0, 60, 120, 180, 240, 300]
  );
  assert.ok(walkaround.selectedKeyframes.every((k) => k.sharpEnough));
});

test('FS3-063: Predictive spring shrub regrowth estimator computes Anexo I breach date (20 cm vs 50 cm) and optimal single annual cut ISO week', () => {
  const pineParcel = makeSprint6SampleParcel({ dominantForestStand: 'PINHAL_EUCALIPTAL' });
  const oakParcel = makeSprint6SampleParcel({ dominantForestStand: 'SOBREIRAL_AZINHAL_MONTADO' });
  const refDate = new Date('2026-03-25T10:00:00Z');

  const pineForecast = predictSpringRegrowthOptimalCuttingWindow({
    parcel: pineParcel,
    accumulatedWinterSpringRainMm: 420,
    accumulatedGrowingDegreeDaysC: 340,
    referenceDate: refDate,
  });
  const oakForecast = predictSpringRegrowthOptimalCuttingWindow({
    parcel: oakParcel,
    accumulatedWinterSpringRainMm: 420,
    accumulatedGrowingDegreeDaysC: 340,
    referenceDate: refDate,
  });

  assert.equal(pineForecast.anexoIMaxShrubHeightCm, 20);
  assert.equal(oakForecast.anexoIMaxShrubHeightCm, 50);
  assert.match(pineForecast.optimalSingleCutWeekIso, /^2026-W\d{2}$/);
  assert.ok(
    pineForecast.optimalSingleCutWindowStartIso <= pineForecast.optimalSingleCutWindowEndIso
  );
  assert.ok(pineForecast.tooEarlyCutWarningPt.includes('rebentação secundária'));
});

test('FS3-064: 300 m MDT-50cm TPI & 2D Hessian curvature detector flags hyperbolic topographic saddles ("Colos de Cumeada")', () => {
  const saddleGrid = {
    centerM: 420,
    eastM: 458,
    westM: 454,
    northM: 382,
    southM: 386,
    northEastM: 422,
    northWestM: 420,
    southEastM: 419,
    southWestM: 421,
  };

  const saddle = detectTopographicSaddlesAndRidgesMdt({
    parcelId: 'parcel-saddle-test',
    grid300m: saddleGrid,
  });

  assert.ok(saddle.gaussianSaddleDeterminant < 0, 'Hyperbolic saddle must have negative Hessian determinant');
  assert.equal(saddle.isCriticalSaddleOrRidge, true);
  assert.equal(saddle.morphologyClass, 'COLO_DE_CUMEADA');
  assert.equal(saddle.eruptiveConvectionRisk, 'CRITICO_FORESTWISE');
  assert.equal(saddle.despacho675PriorityFuelBreakRequired, true);
  assert.ok(saddle.windAccelerationFactor > 1.4);

  const synth = synthesizeDeterministicMdt300mGrid({
    parcelId: 'parcel-sprint6-test',
    baseElevationM: 410,
    avgSlopePct: 24,
  });
  const synthRes = detectTopographicSaddlesAndRidgesMdt({
    parcelId: 'parcel-sprint6-test',
    grid300m: synth,
  });
  assert.equal(synthRes.analysisRadiusM, 300);
});

test('FS3-065: Objective WUI Severity Index (0-100) ranks critical < 10m uncleaned complaints above verified parcels and emits 3-line executive brief', () => {
  const ranked = computeObjectiveWuiSeverityTriageQueue([
    {
      parcelId: 'p-verified',
      bupiId: 'RGG-1013-100',
      label: 'Terreno Certificado',
      parish: 'Pedrógão Grande',
      dicofre: '101304',
      dico: '1013',
      status: 'VERIFIED_CERT',
      mandatoryAreaM2: 3200,
      nearestBuildingDistanceM: 8,
      icnfHazardClass1to5: 5,
      currentSentinelNdvi: 0.31,
      historicalFireRecurrence40y: 6,
    },
    {
      parcelId: 'p-critical-wui',
      bupiId: 'RGG-1013-200',
      label: 'Encosta Mato Encostado à Casa',
      parish: 'Graça',
      dicofre: '101302',
      dico: '1013',
      status: 'NEIGHBOR_COMPLAINT',
      mandatoryAreaM2: 5400,
      nearestBuildingDistanceM: 6.4,
      icnfHazardClass1to5: 5,
      currentSentinelNdvi: 0.72,
      historicalFireRecurrence40y: 7,
    },
  ]);

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].parcelId, 'p-critical-wui');
  assert.equal(ranked[0].priorityRank, 1);
  assert.ok(ranked[0].objectiveWuiSeverityScore0to100 >= 85);
  assert.equal(ranked[0].triageTier, 'PRIORIDADE_1_IMEDIATA_48H');
  assert.equal(ranked[0].executiveBrief3LinesPt.length, 3);
  assert.ok(ranked[1].objectiveWuiSeverityScore0to100 < ranked[0].objectiveWuiSeverityScore0to100);
});

test('FS3-066: Zero-LLM AT Fiscal Invoice QR parser (Portaria 195/2020) validates Modulo-11 NIF, forestry CAE & civil year', () => {
  assert.equal(validateNifModulo11Pure('514882913'), true);
  assert.equal(validateNifModulo11Pure('514882919'), false);

  const qrPayload = buildSampleForestryAtQrPayload({
    issuerNif: '514882913',
    year: 2026,
    netForestryBaseEur: 620,
  });
  const parsed = parsePortugueseAtInvoiceQrPayload(qrPayload);
  assert.ok(parsed);
  assert.equal(parsed.issuerNifA, '514882913');
  assert.equal(parsed.documentYear, 2026);
  assert.equal(parsed.reducedVat6PctBaseEurI3, 620);

  const verified = verifyForestryCleaningAtInvoice({
    rawQrText: qrPayload,
    referenceCivilYear: 2026,
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.zeroLlmCost, true);
  assert.equal(verified.issuerNifModulo11Valid, true);
  assert.equal(verified.forestryCaeVerified, true);
  assert.equal(verified.matchedForestryCae, '02400');
  assert.equal(verified.reducedForestryVat6PctDetected, true);
  assert.equal(verified.awardedSealPt, 'Intervenção Comprovada por Fatura Certificada AT');

  const wrongYear = verifyForestryCleaningAtInvoice({
    rawQrText: qrPayload,
    referenceCivilYear: 2027,
  });
  assert.equal(wrongYear.valid, false);
  assert.equal(wrongYear.civilYearValid, false);
});

test('Canonical 66/66 Audit Completion & Strict File Size Budgets Hold Across Sprints 1–6', () => {
  const statusDoc = fs.readFileSync(
    path.resolve(process.cwd(), 'docs/STATUS_TICKETS_AUDITORIA_FS3.md'),
    'utf8'
  );
  const auditoriaDoc = fs.readFileSync(
    path.resolve(process.cwd(), 'auditoria_1.md'),
    'utf8'
  );

  assert.equal(statusDoc.includes('📋'), false, 'STATUS_TICKETS_AUDITORIA_FS3.md must have 0 pending 📋 tickets');
  assert.equal(auditoriaDoc.includes('📋'), false, 'auditoria_1.md must have 0 pending 📋 tickets');
  assert.ok(statusDoc.includes('66/66') || statusDoc.includes('66 / 66'));
  assert.ok(auditoriaDoc.includes('66/66') || auditoriaDoc.includes('66 / 66'));

  const serverLines = fs
    .readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8')
    .split('\n').length;
  assert.ok(serverLines < 150, `server.ts must stay < 150 lines (got ${serverLines})`);

  const appBytes = fs.statSync(path.resolve(process.cwd(), 'src/App.tsx')).size;
  assert.ok(appBytes <= 42_000, `src/App.tsx must stay <= 42,000 B (got ${appBytes})`);

  const mapZonesBytes = fs.statSync(
    path.resolve(process.cwd(), 'src/components/MapZonesView.tsx')
  ).size;
  assert.ok(
    mapZonesBytes <= 35_000,
    `src/components/MapZonesView.tsx must stay <= 35,000 B (got ${mapZonesBytes})`
  );
});
