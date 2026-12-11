import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildEsriWorldImageryIdentifyUrl,
  formatIsoDateToPt,
  parseEsriWorldImageryIdentifyPayload,
  resolveVisibleMapImageryDateSummary,
} from './imageryCaptureDate.ts';
import type { DgtOrthoFlightMetadata } from '../types/domain.ts';

test('parseEsriWorldImageryIdentifyPayload extracts exact highest-resolution capture date and sensor for Portugal', () => {
  const samplePayload = {
    results: [
      {
        layerId: 1,
        layerName: 'Low Resolution 15m Imagery',
        attributes: {
          'RESOLUTION (M)': '15',
          DESCRIPTION: 'TerraColor NextGen',
          SOURCE: 'Earthstar Geographics',
          SRC_DATE2: 'Null',
          MinMapLevel: '0',
          MaxMapLevel: '11',
          DrawOrder: '70',
        },
      },
      {
        layerId: 3,
        layerName: 'High Resolution 30cm Imagery',
        attributes: {
          'DATE (YYYYMMDD)': '20250701',
          'RESOLUTION (M)': '0.31',
          DESCRIPTION: 'WV03',
          SOURCE_INFO: 'Vivid',
          SOURCE: 'Vantor',
          SRC_DATE2: '7/1/2025',
          MinMapLevel: '12',
          MaxMapLevel: '19',
          DrawOrder: '80',
          ReleaseName: 'Raster Basemaps 2026.R03',
        },
      },
    ],
  };

  const parsed = parseEsriWorldImageryIdentifyPayload(samplePayload, 18);
  assert.equal(parsed.captureDateIso, '2025-07-01');
  assert.equal(parsed.captureDatePt, '01/07/2025');
  assert.equal(parsed.captureMonthYearPt, 'Julho/2025');
  assert.equal(parsed.resolutionCm, 31);
  assert.equal(parsed.sensorLabel, 'WV03');
  assert.ok(parsed.providerLabel.includes('Vivid'));
  assert.equal(parsed.sourceMode, 'LIVE_ESRI_WORLD_IMAGERY_IDENTIFY');

  const url = buildEsriWorldImageryIdentifyUrl({ lat: 39.8, lon: -8.1, zoom: 18 });
  assert.ok(url.startsWith('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/identify'));
  assert.ok(url.includes('geometry=-8.1,39.8'));

  assert.deepEqual(formatIsoDateToPt('2023-08-14'), {
    datePt: '14/08/2023',
    monthYearPt: 'Agosto/2023',
  });
});

test('resolveVisibleMapImageryDateSummary returns exact capture date across Ortofoto, DGT 25cm, OrtoSat 30cm, NIR, and Vector', () => {
  const esriMeta = parseEsriWorldImageryIdentifyPayload(
    {
      results: [
        {
          layerName: 'High Resolution 30cm Imagery',
          attributes: {
            'DATE (YYYYMMDD)': '20250701',
            'RESOLUTION (M)': '0.31',
            DESCRIPTION: 'WV03',
            SOURCE_INFO: 'Vivid',
            SOURCE: 'Vantor',
            MinMapLevel: '12',
            MaxMapLevel: '19',
          },
        },
      ],
    },
    18
  );

  const dgt25: DgtOrthoFlightMetadata = {
    collectionId: 'DGT_ORTOS_25CM',
    flightDateIso: '2023-08-14',
    flightMonthYearPt: 'Agosto/2023',
    gsdCm: 25,
    blockCode: 'DGT-ORTO25-1013',
    sourceMode: 'REGIONAL_DGT_FLIGHT_INDEX',
    mapCornerWarningPt: '',
    bannerMessagePt: '',
  };

  const ortoSat30: DgtOrthoFlightMetadata = {
    collectionId: 'DGT_ORTOSAT_30CM',
    flightDateIso: '2024-08-09',
    flightMonthYearPt: 'Agosto/2024',
    gsdCm: 30,
    blockCode: 'DGT-SAT30-1013',
    sourceMode: 'REGIONAL_DGT_FLIGHT_INDEX',
    mapCornerWarningPt: '',
    bannerMessagePt: '',
  };

  const orthoEsri = resolveVisibleMapImageryDateSummary({
    baseMapStyle: 'ORTHOPHOTO',
    esriMetadata: esriMeta,
    orthoFlightInfo: dgt25,
  });
  assert.equal(orthoEsri.displayDatePt, '01/07/2025');
  assert.equal(orthoEsri.isExactCaptureDate, true);
  assert.ok(orthoEsri.detailTextPt.includes('31 cm'));

  const orthoMapbox = resolveVisibleMapImageryDateSummary({
    baseMapStyle: 'ORTHOPHOTO',
    esriMetadata: esriMeta,
    orthoFlightInfo: dgt25,
    mapboxStatus: { mapboxConfigured: true, mapboxHealthy: true },
  });
  assert.equal(orthoMapbox.displayDatePt, 'Ref. 01/07/2025');
  assert.ok(orthoMapbox.detailTextPt.includes('Mapbox HD'));

  const dgtRgb = resolveVisibleMapImageryDateSummary({
    baseMapStyle: 'DGT_ORTOS_25CM_RGB',
    esriMetadata: esriMeta,
    orthoFlightInfo: dgt25,
  });
  assert.equal(dgtRgb.displayDatePt, '14/08/2023');

  const ortoSat = resolveVisibleMapImageryDateSummary({
    baseMapStyle: 'DGT_ORTOSAT_30CM',
    esriMetadata: esriMeta,
    orthoFlightInfo: ortoSat30,
  });
  assert.equal(ortoSat.displayDatePt, '09/08/2024');

  const vector = resolveVisibleMapImageryDateSummary({
    baseMapStyle: 'VECTOR',
    esriMetadata: esriMeta,
    orthoFlightInfo: dgt25,
  });
  assert.equal(vector.isExactCaptureDate, false);
  assert.ok(vector.displayDatePt.includes('Vetorial'));

  // Verify endpoint and on-map badge wiring
  const routerSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../server/routes/cadastreCascadeRouter.ts'),
    'utf8'
  );
  const mapCoreSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../components/map/MapCanvasCore.tsx'),
    'utf8'
  );
  assert.ok(routerSrc.includes("'/geo/imagery-capture-date'"));
  assert.ok(mapCoreSrc.includes('data-testid="map-imagery-capture-date-badge"'));
});
