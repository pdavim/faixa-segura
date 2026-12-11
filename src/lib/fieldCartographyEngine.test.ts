import test from 'node:test';
import assert from 'node:assert/strict';
import type { LatLon, ParcelRecord } from '../types/domain';
import { buildLocalParcelRecord } from './offlineParcelBuilder';
import { offsetLatLonByMeters } from './solarPosition';
import {
  PARCEL_PRIVACY_BUFFER_M,
  applyFieldSurveySessionToParcel,
  buildFieldStoppingPoints,
  computeClinometerSlopeAndElevation,
  computeSurveyElevationProfile,
  computeWaypointGuidance3763,
  deviceOrientationBetaToCameraPitchDeg,
  evaluateFieldCartographyAccess,
  evaluateParcelPrivacyGeofence3763,
  listSelectableParcelElements,
  type SurveyStoppingPoint,
} from './fieldCartographyEngine';
import {
  clearMemoryPhotoVaultForTests,
  listFieldSurveyPhotosForParcel,
  saveFieldSurveyPhoto,
} from './fieldSurveyPhotoVault';

function createFixtureParcel(): ParcelRecord {
  const center: LatLon = { lat: 39.885, lon: -8.385 };
  // Polar offsets (bearingDeg, distanceM) forming a ~70m x 70m square around center
  const vertices: LatLon[] = [
    offsetLatLonByMeters(center, 315, 50),
    offsetLatLonByMeters(center, 45, 50),
    offsetLatLonByMeters(center, 135, 50),
    offsetLatLonByMeters(center, 225, 50),
  ];
  const base = buildLocalParcelRecord({
    label: 'Quinta da Encosta · Figueiró',
    dico: '1008',
    matrixArticle: 'Rústico — Art.º 142, Secção C',
    hasProtectedOaks: false,
    vertices,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: true,
    municipalities: [],
  });

  return {
    ...base,
    id: 'parcel-field-test-1',
    buildingCenter: center,
    avgSlopePct: 12.4,
    reliefM: 8.2,
    elevationMeta: {
      minElevationM: 210,
      maxElevationM: 224,
      reliefM: 14,
      aspectLabelPt: 'Sul-Sudoeste',
      sourceLabel: 'MDT LiDAR 2m DGT',
      sampledPointsCount: 16,
    },
  };
}

test('evaluateFieldCartographyAccess strictly enforces installed mobile/tablet PWA and isolates demo simulator', () => {
  const desktopBrowserProd = evaluateFieldCartographyAccess({
    isStandaloneDisplayMode: false,
    isTouchCoarsePointer: false,
    maxTouchPoints: 0,
    viewportWidthPx: 1440,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0',
    isDemoSession: false,
  });
  assert.equal(desktopBrowserProd.unlockedDirectly, false);
  assert.equal(desktopBrowserProd.canLaunchDemoSimulator, false);

  const desktopBrowserDemo = evaluateFieldCartographyAccess({
    isStandaloneDisplayMode: false,
    isTouchCoarsePointer: false,
    maxTouchPoints: 0,
    viewportWidthPx: 1440,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0',
    isDemoSession: true,
  });
  assert.equal(desktopBrowserDemo.unlockedDirectly, false);
  assert.equal(desktopBrowserDemo.canLaunchDemoSimulator, true);

  const mobileBrowserNotInstalled = evaluateFieldCartographyAccess({
    isStandaloneDisplayMode: false,
    isTouchCoarsePointer: true,
    maxTouchPoints: 5,
    viewportWidthPx: 390,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    isDemoSession: false,
  });
  assert.equal(mobileBrowserNotInstalled.isMobileOrTablet, true);
  assert.equal(mobileBrowserNotInstalled.isInstalledPwa, false);
  assert.equal(mobileBrowserNotInstalled.unlockedDirectly, false);

  const mobileInstalledPwa = evaluateFieldCartographyAccess({
    isStandaloneDisplayMode: true,
    isTouchCoarsePointer: true,
    maxTouchPoints: 5,
    viewportWidthPx: 390,
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile',
    isDemoSession: false,
  });
  assert.equal(mobileInstalledPwa.isMobileOrTablet, true);
  assert.equal(mobileInstalledPwa.isInstalledPwa, true);
  assert.equal(mobileInstalledPwa.unlockedDirectly, true);
});

test('evaluateParcelPrivacyGeofence3763 permits interior and +35m boundary margin, blocking >35m excursions', () => {
  const parcel = createFixtureParcel();
  assert.equal(PARCEL_PRIVACY_BUFFER_M, 35);

  const insideRes = evaluateParcelPrivacyGeofence3763({
    parcel,
    positionWgs84: parcel.buildingCenter,
  });
  assert.equal(insideRes.allowed, true);
  assert.equal(insideRes.insideParcel, true);
  assert.equal(insideRes.distanceOutsideParcelM, 0);
  assert.equal(insideRes.privacyLockReasonPt, null);

  // Northern edge is ~35.35m North of center -> 55m due North (bearing 0°) is ~19.6m outside northern edge (within 35m buffer)
  const marginPos = offsetLatLonByMeters(parcel.buildingCenter, 0, 55);
  const marginRes = evaluateParcelPrivacyGeofence3763({
    parcel,
    positionWgs84: marginPos,
  });
  assert.equal(marginRes.insideParcel, false);
  assert.equal(marginRes.allowed, true);
  assert.ok(marginRes.distanceOutsideParcelM > 15 && marginRes.distanceOutsideParcelM <= 25);

  // 95m due North (bearing 0°) is ~59.6m outside northern edge (> 35m buffer -> blocked)
  const outsidePos = offsetLatLonByMeters(parcel.buildingCenter, 0, 95);
  const outsideRes = evaluateParcelPrivacyGeofence3763({
    parcel,
    positionWgs84: outsidePos,
  });
  assert.equal(outsideRes.insideParcel, false);
  assert.equal(outsideRes.allowed, false);
  assert.ok(outsideRes.distanceOutsideParcelM > 35);
  assert.ok(outsideRes.privacyLockReasonPt && outsideRes.privacyLockReasonPt.includes('Privacidade'));
});

test('clinometer pitch, DL n.º 82/2021 slope classes, and chained elevation profile math are deterministic', () => {
  assert.equal(deviceOrientationBetaToCameraPitchDeg(90), 0);
  assert.equal(deviceOrientationBetaToCameraPitchDeg(108), 18);
  assert.equal(deviceOrientationBetaToCameraPitchDeg(75), -15);

  const a: LatLon = { lat: 39.885, lon: -8.385 };
  const b = offsetLatLonByMeters(a, 0, 40);

  const clino = computeClinometerSlopeAndElevation({
    pitchDeg: 20,
    fromPointWgs84: a,
    toPointWgs84: b,
    currentElevationM: 215,
  });
  // tan(20°) * 100 ≈ 36.4% -> DL n.º 82/2021 Classe IV (> 35%)
  assert.ok(Math.abs(clino.absSlopePct - 36.4) <= 0.3);
  assert.equal(clino.dl82Class.id, 'CLASSE_IV');
  assert.equal(clino.directionLabelPt, 'Subida');
  assert.ok(clino.projectedNextElevationM !== null && clino.projectedNextElevationM > 228);

  const parcel = createFixtureParcel();
  const stops = buildFieldStoppingPoints({
    parcel,
    targetMode: 'PARCEL_BOUNDARY',
  });
  assert.equal(stops.length, 4);
  stops[0].segmentSlopePct = 18.5;
  stops[1].segmentSlopePct = 8.0;

  const profile = computeSurveyElevationProfile({
    stoppingPoints: stops,
    closeLoop: true,
    fallbackAvgSlopePct: parcel.avgSlopePct,
  });
  assert.equal(profile.measuredSegmentsCount, 2);
  assert.equal(profile.segments.length, 4);
  assert.ok(profile.weightedAvgSlopePct > 0);
});

test('stopping points, waypoint guidance, and applyFieldSurveySessionToParcel support boundary, existing elements, and new element creation', () => {
  const parcel = createFixtureParcel();
  const elements = listSelectableParcelElements(parcel);
  assert.ok(elements.length >= 1);

  const firstBldg = elements.find((e) => e.kind === 'OWN_BUILDING');
  assert.ok(firstBldg);

  const elemStops = buildFieldStoppingPoints({
    parcel,
    targetMode: 'EXISTING_ELEMENT',
    selectedElementId: firstBldg.id,
  });
  assert.equal(elemStops.length, firstBldg.vertices.length);

  const nav = computeWaypointGuidance3763({
    currentPositionWgs84: elemStops[0].effectiveWgs84,
    headingTrueNorthDeg: 45,
    targetPointWgs84: elemStops[0].effectiveWgs84,
    targetLabelPt: elemStops[0].code,
  });
  assert.equal(nav.arrived, true);
  assert.equal(nav.distanceM, 0);

  // Demarcate a brand-new pool/tank inside the parcel with 3 surveyed vertices
  const c = parcel.buildingCenter;
  const newStops: SurveyStoppingPoint[] = [
    offsetLatLonByMeters(c, 120, 14),
    offsetLatLonByMeters(c, 150, 20),
    offsetLatLonByMeters(c, 180, 16),
  ].map((pt, i) => ({
    id: `n-${i + 1}`,
    index: i,
    code: `N${i + 1}`,
    labelPt: `Tanque · N${i + 1}`,
    originalWgs84: null,
    surveyedWgs84: pt,
    effectiveWgs84: pt,
    accuracyM: 2.4,
    elevationM: 214 + i * 0.8,
    elevationSource: 'CLINOMETER_CHAIN',
    segmentPitchDeg: 6,
    segmentSlopePct: 10.5,
    sightingAzimuthDeg: 90,
    photoIds: [],
    visited: true,
  }));

  const committed = applyFieldSurveySessionToParcel({
    parcel,
    targetMode: 'NEW_ELEMENT',
    newElementConfig: {
      kind: 'POOL_WATER',
      labelPt: 'Tanque Agrícola Sul',
    },
    stoppingPoints: newStops,
    updateParcelSlopeFromSurvey: true,
  });
  assert.equal(committed.ok, true);
  assert.ok(
    committed.parcel.vectorContext?.exemptFeatures.some(
      (ex) => ex.category === 'IMPERVIOUS_WATER' && ex.label === 'Tanque Agrícola Sul'
    )
  );
  assert.equal(committed.parcel.dirtyOffline, true);

  // Reject out-of-geofence (>35m) surveyed point (130m due East is ~95m outside parcel edge)
  const illegalPt = offsetLatLonByMeters(c, 90, 130);
  const illegalStop: SurveyStoppingPoint = {
    ...newStops[0],
    surveyedWgs84: illegalPt,
    effectiveWgs84: illegalPt,
  };
  const rejected = applyFieldSurveySessionToParcel({
    parcel,
    targetMode: 'NEW_ELEMENT',
    newElementConfig: { kind: 'POOL_WATER', labelPt: 'Fora' },
    stoppingPoints: [illegalStop, newStops[1], newStops[2]],
  });
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errorPt && rejected.errorPt.includes('privacidade'));
});

test('fieldSurveyPhotoVault refuses captures outside privacy geofence and stores PT-TM06 stamped records inside', async () => {
  clearMemoryPhotoVaultForTests();
  const sampleDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  const blocked = await saveFieldSurveyPhoto({
    geofenceAllowed: false,
    parcelId: 'parcel-photo-1',
    stoppingPointCode: 'V1',
    elementLabelPt: 'Estrema',
    coordinatesWgs84: { lat: 39.885, lon: -8.385 },
    azimuthTrueNorthDeg: 120,
    clinometerPitchDeg: 11,
    clinometerSlopePct: 19.4,
    elevationM: 218.5,
    imageDataUrl: sampleDataUrl,
  });
  assert.equal(blocked.ok, false);

  const allowed = await saveFieldSurveyPhoto({
    geofenceAllowed: true,
    parcelId: 'parcel-photo-1',
    stoppingPointCode: 'V1',
    elementLabelPt: 'Estrema Norte',
    coordinatesWgs84: { lat: 39.885, lon: -8.385 },
    azimuthTrueNorthDeg: 120,
    clinometerPitchDeg: 11,
    clinometerSlopePct: 19.4,
    elevationM: 218.5,
    imageDataUrl: sampleDataUrl,
  });
  assert.equal(allowed.ok, true);
  assert.ok(allowed.record);
  assert.equal(allowed.record.stoppingPointCode, 'V1');
  assert.ok(Number.isFinite(allowed.record.coordinatesPtTm06.x));

  const listed = await listFieldSurveyPhotosForParcel('parcel-photo-1');
  assert.equal(listed.length, 1);
  clearMemoryPhotoVaultForTests();
});
