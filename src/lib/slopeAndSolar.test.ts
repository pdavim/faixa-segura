import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyDl82TerrainSlope,
  DL82_SLOPE_CLASSES,
  resolveVerifyTerrainSlopeAssessment,
  slopePercentToDegrees,
} from './slopeClassesDl82.ts';
import {
  azimuthToCardinalPt,
  computeSolarPosition,
  formatMinutesToClock,
  getDayOfYearForSeason,
  offsetLatLonByMeters,
  resolveHouseSolarOrigin,
} from './solarPosition.ts';
import { INITIAL_CERTIFICATES, INITIAL_PARCELS } from '../data/seedCatalog.ts';

test('DL n.º 82/2021 terrain slope classifier maps all 4 classes, angle degrees, and matched certificate parcels', () => {
  assert.equal(DL82_SLOPE_CLASSES.length, 4);
  assert.equal(classifyDl82TerrainSlope(5).id, 'CLASSE_I');
  assert.equal(classifyDl82TerrainSlope(14.5).id, 'CLASSE_II');
  assert.equal(classifyDl82TerrainSlope(28).id, 'CLASSE_III');
  assert.equal(classifyDl82TerrainSlope(42).id, 'CLASSE_IV');

  assert.equal(slopePercentToDegrees(0), 0);
  assert.equal(slopePercentToDegrees(100), 45);
  assert.ok(slopePercentToDegrees(20) > 11 && slopePercentToDegrees(20) < 12);

  const sampleCert = INITIAL_CERTIFICATES[0];
  const matched = resolveVerifyTerrainSlopeAssessment({
    typedCode: sampleCert.shortCode,
    certificates: INITIAL_CERTIFICATES,
    parcels: INITIAL_PARCELS,
  });
  assert.equal(matched.isMatchedCertificate, true);
  assert.ok(matched.sourceLabelPt.includes(sampleCert.shortCode));
  assert.ok(matched.avgSlopePct >= 0 && matched.avgSlopePct <= 75);
  assert.equal(matched.allClasses.length, 4);

  const fallback = resolveVerifyTerrainSlopeAssessment({
    typedCode: '',
    certificates: INITIAL_CERTIFICATES,
    parcels: INITIAL_PARCELS,
  });
  assert.equal(fallback.isMatchedCertificate, false);
  assert.ok(fallback.scaleMarkerPct >= 2 && fallback.scaleMarkerPct <= 98);
});

test('NOAA solar position engine computes accurate Portugal sunrise/noon/sunset azimuths, elevations, and opposite shadows', () => {
  // Central Portugal (Sertã / Coimbra latitude ~39.8°N, -8.1°W)
  const summerDay = getDayOfYearForSeason('SUMMER_SOLSTICE');
  const winterDay = getDayOfYearForSeason('WINTER_SOLSTICE');

  const summerMorning = computeSolarPosition({
    lat: 39.8,
    lon: -8.1,
    dayOfYear: summerDay,
    minutesOfDay: 540, // 09:00 WEST
  });
  const summerNoon = computeSolarPosition({
    lat: 39.8,
    lon: -8.1,
    dayOfYear: summerDay,
    minutesOfDay: 815, // ~13:35 WEST (Portugal solar noon)
  });
  const summerEvening = computeSolarPosition({
    lat: 39.8,
    lon: -8.1,
    dayOfYear: summerDay,
    minutesOfDay: 1110, // 18:30 WEST
  });
  const winterNoon = computeSolarPosition({
    lat: 39.8,
    lon: -8.1,
    dayOfYear: winterDay,
    minutesOfDay: 755, // ~12:35 WET
  });

  // Morning in East quadrant, solar noon near South (~180°), evening in West quadrant
  assert.equal(summerMorning.isDaylight, true);
  assert.ok(summerMorning.azimuthDeg > 60 && summerMorning.azimuthDeg < 130);
  assert.ok(summerNoon.azimuthDeg > 165 && summerNoon.azimuthDeg < 195);
  assert.ok(summerEvening.azimuthDeg > 240 && summerEvening.azimuthDeg < 305);

  // Summer noon is much higher than winter noon at ~40°N
  assert.ok(summerNoon.elevationDeg > 70);
  assert.ok(winterNoon.elevationDeg > 20 && winterNoon.elevationDeg < 32);
  assert.ok(summerNoon.elevationDeg > winterNoon.elevationDeg + 40);

  // Cast shadow is always directly opposite solar azimuth (+180°)
  const azDelta = Math.abs(
    ((summerMorning.shadowAzimuthDeg - summerMorning.azimuthDeg + 360) % 360) - 180
  );
  assert.ok(azDelta < 0.2);
  assert.ok(summerMorning.shadowLengthFactor > summerNoon.shadowLengthFactor);
  assert.ok(summerNoon.arcSamples.length >= 15);
  assert.equal(formatMinutesToClock(810), '13:30');
  assert.equal(azimuthToCardinalPt(0), 'N');
  assert.equal(azimuthToCardinalPt(180), 'S');
  assert.equal(azimuthToCardinalPt(270), 'O');

  // Geodesic meter offset moves North on bearing 0 and East on bearing 90
  const origin = { lat: 39.8, lon: -8.1 };
  const northPt = offsetLatLonByMeters(origin, 0, 100);
  const eastPt = offsetLatLonByMeters(origin, 90, 100);
  assert.ok(northPt.lat > origin.lat);
  assert.ok(Math.abs(northPt.lon - origin.lon) < 1e-6);
  assert.ok(eastPt.lon > origin.lon);
  assert.ok(Math.abs(eastPt.lat - origin.lat) < 1e-6);

  // House anchor resolves valid WGS84 coordinates from parcel
  const anchor = resolveHouseSolarOrigin(INITIAL_PARCELS[0]);
  assert.ok(Number.isFinite(anchor.origin.lat) && Number.isFinite(anchor.origin.lon));
  assert.ok(anchor.anchorLabelPt.length > 0);
});

test('UI wiring verifies green pulse animation on #public-verify-code-input, DL 82/2021 slope panel, compass rose, and live solar overlay', () => {
  const indexCss = fs.readFileSync(path.resolve(import.meta.dirname, '../index.css'), 'utf8');
  const homepageSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../components/PublicWebviewHomepage.tsx'),
    'utf8'
  );
  const mapCoreSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../components/map/MapCanvasCore.tsx'),
    'utf8'
  );
  const compassSolarSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../components/map/MapCompassAndSolarHud.tsx'),
    'utf8'
  );

  assert.ok(indexCss.includes('@keyframes verify-code-green-pulse'));
  assert.ok(indexCss.includes('.verify-code-input-wrap[data-pulse-active="true"]::after'));
  assert.ok(homepageSrc.includes('PublicVerifySlopeIndicator'));
  assert.ok(homepageSrc.includes('data-pulse-active={verifyGreenPulseActive'));
  assert.ok(mapCoreSrc.includes('MapCompassRose'));
  assert.ok(mapCoreSrc.includes('MapSolarControlHud'));
  assert.ok(mapCoreSrc.includes('solarOverlayGroupRef'));
  assert.ok(compassSolarSrc.includes('data-testid="map-compass-rose"'));
  assert.ok(compassSolarSrc.includes('data-testid="map-solar-time-slider"'));
});
