import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildLiveWindVectorSnapshot,
  cardinalPtToBearingDeg,
  classifyWindSpeedPt,
  normalizeBearingDeg,
} from './windVector.ts';

test('buildLiveWindVectorSnapshot converts meteorological origin bearing to airflow travel vector and classifies wind speed', () => {
  // Nortada (from NW = 315°) must blow toward SE (135°)
  const nortada = buildLiveWindVectorSnapshot({
    fromDeg: 315,
    speedKmh: 18.4,
    observedAtLocalTime: '14:15',
    isLive: true,
  });
  assert.equal(nortada.fromDeg, 315);
  assert.equal(nortada.toDeg, 135);
  assert.equal(nortada.fromCardinalPt, 'NO');
  assert.equal(nortada.toCardinalPt, 'SE');
  assert.equal(nortada.speedKmh, 18.4);
  assert.equal(nortada.severity, 'MODERATE');
  assert.equal(nortada.isLive, true);

  // Strong east wind (from E = 90°) blows toward W (270°)
  const leste = buildLiveWindVectorSnapshot({
    fromDeg: 90,
    speedKmh: 32,
    isLive: true,
  });
  assert.equal(leste.toDeg, 270);
  assert.equal(leste.fromCardinalPt, 'E');
  assert.equal(leste.toCardinalPt, 'O');
  assert.equal(leste.severity, 'STRONG');

  // Extreme gusts >= 40 km/h
  assert.equal(classifyWindSpeedPt(48).severity, 'EXTREME');
  assert.equal(classifyWindSpeedPt(1.2).beaufortLabelPt, 'Calmo');

  // Normalization & cardinal fallback
  assert.equal(normalizeBearingDeg(-45), 315);
  assert.equal(normalizeBearingDeg(720), 0);
  assert.equal(cardinalPtToBearingDeg('SO'), 225);
});

test('Map HUD and Leaflet canvas wire live wind vector indicator on compass rose and map streamlines', () => {
  const hudSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../components/map/MapCompassAndSolarHud.tsx'),
    'utf8'
  );
  const mapCoreSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../components/map/MapCanvasCore.tsx'),
    'utf8'
  );

  assert.ok(hudSrc.includes('data-testid="map-live-wind-vector-hud"'));
  assert.ok(hudSrc.includes('windSnapshot'));
  assert.ok(mapCoreSrc.includes('windOverlayGroupRef'));
  assert.ok(mapCoreSrc.includes('faixasegura-wind-vector-label'));
});
