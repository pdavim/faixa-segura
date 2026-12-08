import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';
import {
  addAssistedBuildingToParcel,
  updateParcelLegalZoneLabel,
} from './assistedMapEditor.ts';
import {
  UNIFIED_DETECTION_PHASES,
  buildUnifiedDetectionProgressState,
  executeUnifiedParcelDetection,
  type UnifiedDetectionProgressState,
} from './unifiedParcelDetection.ts';

test('buildUnifiedDetectionProgressState models all 4 sequential phases with deterministic progress and crop wording', () => {
  assert.equal(UNIFIED_DETECTION_PHASES.length, 4);

  const p1 = buildUnifiedDetectionProgressState({
    parcelId: 'parcel-sintra-1',
    activePhaseId: 'OSM_VECTOR',
  });
  assert.equal(p1.running, true);
  assert.equal(p1.activeStepNumber, 1);
  assert.equal(p1.totalSteps, 4);
  assert.equal(p1.progressPct, 18);
  assert.deepEqual(
    p1.steps.map((s) => s.status),
    ['active', 'pending', 'pending', 'pending']
  );

  const p3Crop = buildUnifiedDetectionProgressState({
    parcelId: 'parcel-sintra-1',
    activePhaseId: 'ORTHOPHOTO_CV',
    isCustomCropUpload: true,
    completedSummaries: {
      OSM_VECTOR: '4 edifícios · 1 servidões',
      MDT_SLOPE: 'Declive 14.2% · 118–134 m',
    },
  });
  assert.equal(p3Crop.activeStepNumber, 3);
  assert.equal(p3Crop.progressPct, 74);
  assert.equal(p3Crop.isCustomCropUpload, true);
  assert.match(p3Crop.activeDetailPt, /recorte de ortofoto/i);
  assert.deepEqual(
    p3Crop.steps.map((s) => s.status),
    ['done', 'done', 'active', 'pending']
  );
  assert.equal(p3Crop.steps[0].summaryPt, '4 edifícios · 1 servidões');
  assert.equal(p3Crop.steps[1].summaryPt, 'Declive 14.2% · 118–134 m');
});

test('executeUnifiedParcelDetection runs all 4 phases in one action, accumulates OSM + MDT + CV + Boolean Fusion, and preserves user HITL edits and custom zone labels', async () => {
  const baseSeed = INITIAL_PARCELS[0];
  const c = baseSeed.spatial.centroidWgs84;
  // Add a user-verified cement roof and a custom legal zone label to verify 100% preservation across unified detection
  const withUserRoof = addAssistedBuildingToParcel(baseSeed, {
    id: 'user-own-cement-garage',
    role: 'OWN',
    roofMaterial: 'CEMENT_CONCRETE',
    label: 'Garagem Laje Cimento Utilizador',
    footprint: [
      { lat: c.lat - 0.00004, lon: c.lon - 0.00005 },
      { lat: c.lat - 0.00004, lon: c.lon + 0.00005 },
      { lat: c.lat + 0.00004, lon: c.lon + 0.00005 },
      { lat: c.lat + 0.00004, lon: c.lon - 0.00005 },
    ],
  });
  const startParcel = updateParcelLegalZoneLabel(
    withUserRoof,
    'ZONE_1',
    'Zona 1 · Brita Calcária 0–2 m'
  );

  const progressEvents: UnifiedDetectionProgressState[] = [];
  const calledEndpoints: string[] = [];

  const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    calledEndpoints.push(url);

    if (url === '/api/spatial/vector-context') {
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
        autoDetectFromOrthophoto?: boolean;
      };
      // Unified Stage 1 must avoid duplicate server CV inference since Stage 3 runs orthophoto-cv
      assert.equal(reqBody.autoDetectFromOrthophoto, false);
      return new Response(
        JSON.stringify({
          vectorContext: startParcel.vectorContext,
          spatial: startParcel.spatial,
          effectiveHasEredes: true,
          effectiveEredesType: 'MT 15kV (Faixa 7m)',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url === '/api/spatial/elevation-slope') {
      return new Response(
        JSON.stringify({
          avgSlopePct: 16.4,
          elevationMeta: {
            minElevationM: 140,
            maxElevationM: 168,
            reliefM: 28,
            aspectLabelPt: 'Exposição Sul-Sudoeste',
            sourceLabel: 'MDT LiDAR 2m DGT',
            sampledPointsCount: 9,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url === '/api/spatial/orthophoto-cv') {
      // Simulate offline/fallback on Stage 3 so Stage 3 + Stage 4 run real local pixel CV + boolean fusion
      return new Response('unavailable', { status: 503 });
    }

    return new Response('{}', { status: 404 });
  };

  const result = await executeUnifiedParcelDetection({
    parcel: startParcel,
    isOnline: true,
    fetchFn: mockFetch,
    cvSensitivity: 'HIGH_RECALL',
    fuseIntoBoolean: true,
    minPhaseDwellMs: 0,
    nowIsoFn: () => '2026-12-08T19:15:42.000Z',
    onProgress: (state) => {
      progressEvents.push(state);
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calledEndpoints, [
    '/api/spatial/vector-context',
    '/api/spatial/elevation-slope',
    '/api/spatial/orthophoto-cv',
  ]);

  // All 4 phases emitted in exact sequential order
  assert.deepEqual(
    progressEvents.map((e) => e.activePhaseId),
    ['OSM_VECTOR', 'MDT_SLOPE', 'ORTHOPHOTO_CV', 'BOOLEAN_FUSION']
  );

  // Combined parcel preserves Stage 1 E-REDES + Stage 2 MDT slope/elevation + Stage 3/4 CV & Boolean Spatial + User HITL edits
  assert.equal(result.parcel.hasEredesLine, true);
  assert.equal(result.parcel.avgSlopePct, 16.4);
  assert.equal(result.parcel.elevationMeta?.minElevationM, 140);
  assert.equal(result.parcel.elevationMeta?.maxElevationM, 168);
  assert.equal(result.parcel.elevationMeta?.aspectLabelPt, 'Exposição Sul-Sudoeste');
  assert.ok(result.parcel.cvAnalysis, 'Expected complete cvAnalysis populated');
  assert.equal(result.parcel.cvAnalysis?.fusedIntoVectorContext, true);
  assert.ok(result.parcel.cvAnalysis?.zoneCompliance.anexo1Zone2, 'Expected Anexo I Zone 2 matrix');
  assert.equal(
    result.parcel.customZoneLabels?.ZONE_1,
    'Zona 1 · Brita Calcária 0–2 m',
    'Custom zone label must be preserved'
  );
  assert.ok(
    result.parcel.vectorContext?.buildings.some(
      (b) => b.source === 'USER_DEFINED' && b.label.includes('Garagem Laje Cimento Utilizador')
    ),
    'User-defined HITL building must be preserved across unified detection'
  );

  // All 3 complete status notices populated for the report sections
  assert.ok(result.notices.vectorStatusNotice.summary.length > 5);
  assert.equal(result.notices.vectorStatusNotice.detectedAtTime, '19:15:42 UTC');
  assert.match(result.notices.slopeStatusNotice.summary, /Declive MDT 16\.4%/);
  assert.ok(result.notices.cvStatusNotice);
  assert.equal(result.notices.cvStatusNotice?.analyzedAtTime, '19:15:42 UTC');
});
