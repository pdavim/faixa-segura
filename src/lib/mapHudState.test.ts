import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_MAP_STYLE_DESCRIPTORS,
  MAP_TOOL_MODE_DESCRIPTORS,
  resolveBaseMapStyleMetaPt,
  resolveCvSensitivityShortLabelPt,
  resolveMapToolModeMetaPt,
  toggleMapFloatingPopover,
} from './mapHudState.ts';

test('toggleMapFloatingPopover enforces mutual exclusion and clean toggle-off', () => {
  assert.equal(toggleMapFloatingPopover(null, 'MODE'), 'MODE');
  assert.equal(toggleMapFloatingPopover('MODE', 'MODE'), null);
  assert.equal(toggleMapFloatingPopover('MODE', 'BASEMAP'), 'BASEMAP');
  assert.equal(toggleMapFloatingPopover('BASEMAP', 'ANALYSIS'), 'ANALYSIS');
  assert.equal(toggleMapFloatingPopover('ANALYSIS', 'LAYERS'), 'LAYERS');
  assert.equal(toggleMapFloatingPopover('LAYERS', 'LAYERS'), null);
});

test('resolveMapToolModeMetaPt and resolveBaseMapStyleMetaPt return descriptive Portuguese metadata', () => {
  assert.equal(MAP_TOOL_MODE_DESCRIPTORS.length, 5);
  assert.equal(BASE_MAP_STYLE_DESCRIPTORS.length, 5);

  const drawMeta = resolveMapToolModeMetaPt('DRAW');
  assert.equal(drawMeta.labelPt, 'Desenhar Lote');
  assert.equal(drawMeta.testId, 'map-mode-draw-btn');

  const dgtFlat = resolveBaseMapStyleMetaPt('DGT_ORTOS_25CM_RGB', false);
  assert.equal(dgtFlat.labelPt, 'DGT 25cm');
  assert.equal(dgtFlat.summaryPt, 'DGT 25cm');

  const dgt3d = resolveBaseMapStyleMetaPt('DGT_ORTOS_25CM_RGB', true);
  assert.equal(dgt3d.summaryPt, 'DGT 25cm · 3D Relevo');
});

test('resolveCvSensitivityShortLabelPt maps all CV sensitivity modes cleanly', () => {
  assert.equal(resolveCvSensitivityShortLabelPt('BALANCED'), 'Equilibrada');
  assert.equal(resolveCvSensitivityShortLabelPt('HIGH_RECALL'), 'Alta Sensibilidade');
  assert.equal(resolveCvSensitivityShortLabelPt('STRICT'), 'Estrita');
});
