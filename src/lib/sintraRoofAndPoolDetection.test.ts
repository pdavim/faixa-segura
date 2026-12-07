import test from 'node:test';
import assert from 'node:assert/strict';
import type { LatLon } from '../types/domain.ts';
import { computeParcelFgc } from './spatialEngine.ts';
import {
  buildOverpassParcelContextQuery,
  parseOverpassVectorContext,
  synthesizeDeterministicCadastreContext,
} from './vectorContextIngestor.ts';
import {
  computeParcelCvRasterGrid,
  fuseCvDetectionsIntoVectorContext,
  runOrthophotoPixelPipeline,
} from './orthophotoCvPipeline.ts';
import { processRemoteInferencePayloadToCvAnalysis } from '../server/services/orthophotoServerInference.ts';

// Diagonal ~38° NE–SW Sintra parcel (~11,800 m², ~165 m × 72 m) matching user example
const SINTRA_DIAGONAL_PARCEL: LatLon[] = [
  { lat: 38.7982, lon: -9.4216 }, // SW
  { lat: 38.79932, lon: -9.42025 }, // NW-NE long edge
  { lat: 38.79892, lon: -9.41955 }, // NE
  { lat: 38.7978, lon: -9.4209 }, // SE
];

function paintRotatedRectRgba(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  cx: number;
  cy: number;
  halfLen: number;
  halfWid: number;
  angleDeg: number;
  sunlitRgb: [number, number, number];
  shadedRgb?: [number, number, number];
}): void {
  const rad = (params.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const rMax = Math.ceil(Math.hypot(params.halfLen, params.halfWid)) + 2;

  for (let row = Math.max(0, Math.floor(params.cy - rMax)); row <= Math.min(params.height - 1, Math.ceil(params.cy + rMax)); row++) {
    for (let col = Math.max(0, Math.floor(params.cx - rMax)); col <= Math.min(params.width - 1, Math.ceil(params.cx + rMax)); col++) {
      const dx = col - params.cx;
      const dy = row - params.cy;
      const u = dx * cosA + dy * sinA;
      const v = -dx * sinA + dy * cosA;
      if (Math.abs(u) <= params.halfLen && Math.abs(v) <= params.halfWid) {
        const rgb = params.shadedRgb && v < 0 ? params.shadedRgb : params.sunlitRgb;
        const base = (row * params.width + col) * 4;
        params.rgba[base] = rgb[0];
        params.rgba[base + 1] = rgb[1];
        params.rgba[base + 2] = rgb[2];
        params.rgba[base + 3] = 255;
      }
    }
  }
}

test('Sintra diagonal villas + swimming pool CV: detects 40° terracotta houses & turquoise pool, rejects diffuse dirt, and purges fake CADASTRO_SEED placeholders', () => {
  const synthSeedContext = synthesizeDeterministicCadastreContext({
    parcelVertices: SINTRA_DIAGONAL_PARCEL,
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
  });
  // Confirm seed starts with fake CADASTRO_SEED buildings and synthetic stream
  assert.equal(synthSeedContext.sourceMode, 'SYNTHESIZED_CADASTRE');
  assert.equal(
    synthSeedContext.buildings.every((b) => b.source === 'CADASTRO_SEED'),
    true
  );

  const initialSpatial = computeParcelFgc({
    vertices: SINTRA_DIAGONAL_PARCEL,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    vectorContext: synthSeedContext,
  });

  const grid = computeParcelCvRasterGrid(SINTRA_DIAGONAL_PARCEL, 20, 320);
  const rgba = new Uint8ClampedArray(grid.width * grid.height * 4);

  // Fill background with realistic green herbaceous/meadow grass
  for (let r = 0; r < grid.height; r++) {
    for (let c = 0; c < grid.width; c++) {
      const base = (r * grid.width + c) * 4;
      const jitter = ((r * 17 + c * 31) % 11) - 5;
      rgba[base] = 84 + jitter;
      rgba[base + 1] = 132 + jitter;
      rgba[base + 2] = 66 + jitter;
      rgba[base + 3] = 255;
    }
  }

  // Helper to convert fractional parcel UV into pixel coordinates inside the parcel
  const swCol = Math.round(grid.width * 0.34);
  const swRow = Math.round(grid.height * 0.69);
  const neCol = Math.round(grid.width * 0.62);
  const neRow = Math.round(grid.height * 0.34);

  // 1. SW Villa (~14 m × 11 m rotated at 38° with sunlit terracotta + shaded terracotta roof slope)
  const pxPerMeter = 1 / grid.gsdMetersPerPx;
  paintRotatedRectRgba({
    rgba,
    width: grid.width,
    height: grid.height,
    cx: swCol,
    cy: swRow,
    halfLen: 7.0 * pxPerMeter,
    halfWid: 5.5 * pxPerMeter,
    angleDeg: 38,
    sunlitRgb: [204, 126, 86],
    shadedRgb: [148, 92, 66],
  });

  // 2. Turquoise Chlorinated Swimming Pool (~8.5 m × 4.5 m rotated at 38° next to SW Villa)
  const poolOffsetPx = 11.5 * pxPerMeter;
  paintRotatedRectRgba({
    rgba,
    width: grid.width,
    height: grid.height,
    cx: swCol + Math.round(poolOffsetPx * 0.78),
    cy: swRow + Math.round(poolOffsetPx * 0.42),
    halfLen: 4.2 * pxPerMeter,
    halfWid: 2.3 * pxPerMeter,
    angleDeg: 38,
    sunlitRgb: [96, 206, 224],
  });

  // 3. NE Villa (~11 m × 8.5 m rotated at 40° with warm sunlit ochre/terracotta tiles)
  paintRotatedRectRgba({
    rgba,
    width: grid.width,
    height: grid.height,
    cx: neCol,
    cy: neRow,
    halfLen: 5.5 * pxPerMeter,
    halfWid: 4.2 * pxPerMeter,
    angleDeg: 40,
    sunlitRgb: [212, 138, 96],
    shadedRgb: [154, 98, 70],
  });

  // 4. Diffuse low-gradient bare dirt clearing outside parcel NE corner (soft blended edges -> should NOT become an OWN house)
  const dirtCx = Math.round(grid.width * 0.82);
  const dirtCy = Math.round(grid.height * 0.14);
  const dirtR = 7.5 * pxPerMeter;
  for (let r = Math.max(0, Math.floor(dirtCy - dirtR * 1.6)); r < Math.min(grid.height, Math.ceil(dirtCy + dirtR * 1.6)); r++) {
    for (let c = Math.max(0, Math.floor(dirtCx - dirtR * 1.6)); c < Math.min(grid.width, Math.ceil(dirtCx + dirtR * 1.6)); c++) {
      const dist = Math.hypot(c - dirtCx, r - dirtCy);
      if (dist < dirtR * 1.5) {
        const alpha = Math.max(0, Math.min(1, 1 - dist / (dirtR * 1.5)));
        const base = (r * grid.width + c) * 4;
        rgba[base] = Math.round(rgba[base] * (1 - alpha) + 152 * alpha);
        rgba[base + 1] = Math.round(rgba[base + 1] * (1 - alpha) + 128 * alpha);
        rgba[base + 2] = Math.round(rgba[base + 2] * (1 - alpha) + 106 * alpha);
      }
    }
  }

  const out = runOrthophotoPixelPipeline({
    rgba,
    grid,
    parcelVertices: SINTRA_DIAGONAL_PARCEL,
    landClass: 'FOREST_SCRUB',
    spatial: initialSpatial,
    vectorContext: synthSeedContext,
    imagerySourceLabel: 'Ortofoto Aérea Real 25 cm (Sintra Test)',
    engineMode: 'REAL_ORTHOPHOTO_PIXEL_CV',
    cvSensitivity: 'BALANCED',
  });

  const ownRoofs = out.analysis.detectedRoofs.filter((r) => r.role === 'OWN');
  assert.equal(
    ownRoofs.length,
    2,
    `Expected 2 diagonal villas inside Sintra parcel, got ${ownRoofs.length}`
  );
  // Check full roof envelope area preservation (~154 m² SW villa and ~93 m² NE villa)
  const sortedAreas = ownRoofs.map((r) => r.areaM2).sort((a, b) => b - a);
  assert.ok(sortedAreas[0] >= 115, `SW villa area should be >= 115 m², got ${sortedAreas[0]}`);
  assert.ok(sortedAreas[1] >= 65, `NE villa area should be >= 65 m², got ${sortedAreas[1]}`);

  const pools = out.analysis.detectedPools ?? [];
  assert.equal(pools.length, 1, `Expected 1 swimming pool detected, got ${pools.length}`);
  assert.equal(pools[0].kind, 'SWIMMING_POOL');
  assert.ok(pools[0].areaM2 >= 22 && pools[0].areaM2 <= 65, `Pool area=${pools[0].areaM2}`);
  assert.equal(pools[0].usableForFirefightingSuction, true);

  // Fuse CV detections into vectorContext and verify fake CADASTRO_SEED placeholders & fake APA stream are purged!
  const fused = fuseCvDetectionsIntoVectorContext({
    existingContext: synthSeedContext,
    cvAnalysis: out.analysis,
    parcelVertices: SINTRA_DIAGONAL_PARCEL,
  });

  assert.equal(fused.addedBuildingsCount, 2);
  assert.equal(fused.addedPoolsCount, 1);
  assert.equal(
    fused.vectorContext.buildings.some((b) => b.source === 'CADASTRO_SEED'),
    false,
    'Fake CADASTRO_SEED centroid and neighbor placeholder boxes must be purged upon real CV fusion'
  );
  assert.equal(
    fused.vectorContext.exemptFeatures.some((ex) => ex.source === 'CADASTRO_SEED'),
    false,
    'Fake CADASTRO_SEED riparian stream must be purged upon real CV fusion'
  );
  assert.equal(Boolean(fused.vectorContext.apaWaterDomainBlock?.active), false);
  assert.equal(
    fused.vectorContext.exemptFeatures.some((ex) => ex.category === 'IMPERVIOUS_WATER'),
    true,
    'Swimming pool must be fused as IMPERVIOUS_WATER non-combustible surface'
  );
  assert.equal(fused.vectorContext.nearestWaterPoint?.source, 'CV_ORTHOPHOTO_25CM');

  const recomputedSpatial = computeParcelFgc({
    vertices: SINTRA_DIAGONAL_PARCEL,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    vectorContext: fused.vectorContext,
  });
  assert.equal(recomputedSpatial.decompositionMeta?.ownBuildingsCount, 2);
  assert.equal(recomputedSpatial.decompositionMeta?.hasApaWaterDomainBlock, false);
  assert.ok(recomputedSpatial.zone1ImmediateM2 > 110);
});

test('HIGH_RECALL sensitivity detects whitewashed / light-concrete roofs; remote OrthoSeg hybrid preserves pools & skips CADASTRO_SEED', () => {
  const seedCtx = synthesizeDeterministicCadastreContext({
    parcelVertices: SINTRA_DIAGONAL_PARCEL,
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
  });
  const spatial = computeParcelFgc({
    vertices: SINTRA_DIAGONAL_PARCEL,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    vectorContext: seedCtx,
  });
  const grid = computeParcelCvRasterGrid(SINTRA_DIAGONAL_PARCEL, 20, 256);
  const rgba = new Uint8ClampedArray(grid.width * grid.height * 4);
  for (let i = 0; i < grid.width * grid.height; i++) {
    rgba[i * 4] = 80;
    rgba[i * 4 + 1] = 128;
    rgba[i * 4 + 2] = 65;
    rgba[i * 4 + 3] = 255;
  }

  const pxPerMeter = 1 / grid.gsdMetersPerPx;
  // Paint a light-concrete / whitewashed roof (neutral low-chroma bright roof) + pool
  paintRotatedRectRgba({
    rgba,
    width: grid.width,
    height: grid.height,
    cx: Math.round(grid.width * 0.45),
    cy: Math.round(grid.height * 0.52),
    halfLen: 6.0 * pxPerMeter,
    halfWid: 4.5 * pxPerMeter,
    angleDeg: 35,
    sunlitRgb: [226, 224, 218],
  });
  paintRotatedRectRgba({
    rgba,
    width: grid.width,
    height: grid.height,
    cx: Math.round(grid.width * 0.56),
    cy: Math.round(grid.height * 0.44),
    halfLen: 3.8 * pxPerMeter,
    halfWid: 2.2 * pxPerMeter,
    angleDeg: 35,
    sunlitRgb: [82, 198, 222],
  });

  const remoteProcessed = processRemoteInferencePayloadToCvAnalysis({
    remotePayload: {
      type: 'FeatureCollection',
      features: [],
    },
    grid,
    rgba: new Uint8Array(rgba.buffer),
    parcelVertices: SINTRA_DIAGONAL_PARCEL,
    landClass: 'FOREST_SCRUB',
    spatial,
    vectorContext: seedCtx,
    imagerySourceLabel: 'Ortofoto Aérea Real 25 cm · OrthoSeg KVM',
    configuredModelProfile: 'yolo11s-seg+segformer-b2-dgt25cm',
    cvSensitivity: 'HIGH_RECALL',
  });

  assert.equal(remoteProcessed.cvAnalysis.cvSensitivity, 'HIGH_RECALL');
  assert.equal(remoteProcessed.cvAnalysis.detectedRoofs.length, 1);
  assert.equal(remoteProcessed.cvAnalysis.detectedPools?.length, 1);
});

test('Overpass query & parser extract relation["building"] multipolygons and leisure=swimming_pool / man_made=water_tank', () => {
  const q = buildOverpassParcelContextQuery(SINTRA_DIAGONAL_PARCEL, 110);
  assert.ok(q.includes('relation["building"]'));
  assert.ok(q.includes('way["leisure"="swimming_pool"]'));
  assert.ok(q.includes('way["man_made"~"^(water_tank|reservoir_covered|storage_tank)$"]'));

  const parsed = parseOverpassVectorContext({
    parcelVertices: SINTRA_DIAGONAL_PARCEL,
    overpassJson: {
      elements: [
        {
          type: 'relation',
          id: 901,
          tags: { type: 'multipolygon', building: 'detached', name: 'Moradia Sintra' },
          members: [
            {
              type: 'way',
              role: 'outer',
              geometry: [
                { lat: 38.79835, lon: -9.42125 },
                { lat: 38.79846, lon: -9.42112 },
                { lat: 38.79839, lon: -9.42102 },
                { lat: 38.79828, lon: -9.42115 },
                { lat: 38.79835, lon: -9.42125 },
              ],
            },
          ],
        },
        {
          type: 'way',
          id: 902,
          tags: { leisure: 'swimming_pool' },
          geometry: [
            { lat: 38.79829, lon: -9.42108 },
            { lat: 38.79834, lon: -9.42101 },
            { lat: 38.79830, lon: -9.42096 },
            { lat: 38.79825, lon: -9.42103 },
            { lat: 38.79829, lon: -9.42108 },
          ],
        },
      ],
    },
  });

  assert.equal(parsed.buildings.length, 1);
  assert.equal(parsed.buildings[0].role, 'OWN');
  assert.equal(parsed.exemptFeatures.length, 1);
  assert.equal(parsed.exemptFeatures[0].category, 'IMPERVIOUS_WATER');
  assert.ok(parsed.exemptFeatures[0].label.includes('Piscina'));
});
