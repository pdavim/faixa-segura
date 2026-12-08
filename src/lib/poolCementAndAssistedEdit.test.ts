import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_PARCELS } from '../data/seedCatalog.ts';
import {
  computeParcelCvRasterGrid,
  fuseCvDetectionsIntoVectorContext,
  runOrthophotoPixelPipeline,
} from './orthophotoCvPipeline.ts';
import {
  addAssistedBuildingToParcel,
  addAssistedNeighborParcelBoundary,
  addAssistedPoolToParcel,
  commitAssistedMapDraft,
  deleteEditableElementById,
  insertEditableElementVertexAtEdge,
  orthogonalizeEditableElement,
  removeEditableElementVertex,
  resolveEditableElement,
  resolveLegalZoneDisplayLabel,
  toggleParcelShowMapLabels,
  updateAssistedElementMetadata,
  updateEditableElementGeometry,
  updateOwnParcelBoundaryVertices,
  updateParcelLegalZoneLabel,
} from './assistedMapEditor.ts';
import { synthesizeDeterministicCadastreContext } from './vectorContextIngestor.ts';

test('CV detects mint/turquoise swimming pool, neighbor cement flat roof with drop-shadow, and neighbor sun-bleached terracotta roof while rejecting elongated grey road', () => {
  const baseParcel = INITIAL_PARCELS[0];
  const grid = computeParcelCvRasterGrid(baseParcel.vertices, 45, 320);
  const { width, height } = grid;
  const [minX, minY, maxX, maxY] = grid.bbox3763;
  const stepX = (maxX - minX) / width;
  const stepY = (maxY - minY) / height;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Fill background with dry grass / green yard
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 112;
    rgba[i * 4 + 1] = 136;
    rgba[i * 4 + 2] = 84;
    rgba[i * 4 + 3] = 255;
  }

  const paintMetricRect = (
    x0: number,
    y0: number,
    wM: number,
    hM: number,
    rgb: [number, number, number]
  ) => {
    for (let py = 0; py < height; py++) {
      const my = maxY - (py + 0.5) * stepY;
      if (my < y0 || my > y0 + hM) continue;
      for (let px = 0; px < width; px++) {
        const mx = minX + (px + 0.5) * stepX;
        if (mx < x0 || mx > x0 + wM) continue;
        const idx = (py * width + px) * 4;
        rgba[idx] = rgb[0];
        rgba[idx + 1] = rgb[1];
        rgba[idx + 2] = rgb[2];
        rgba[idx + 3] = 255;
      }
    }
  };

  // Parcel center in EPSG:3763
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  // 1) Mint/aqua turquoise swimming pool inside the parcel (G > B >> R, as in image_7ec6dde0.png)
  paintMetricRect(cx - 4, cy - 14, 9.0, 4.8, [145, 214, 206]);

  // 2) Neighbor grey cement/concrete flat roof ~20 m West of parcel border + dark northern cast drop-shadow
  const cementX = minX + 10;
  const cementY = cy - 4;
  paintMetricRect(cementX, cementY, 16.0, 11.0, [166, 168, 158]);
  // Northern & western cast drop shadow of 3D cement building
  paintMetricRect(cementX - 2.2, cementY, 2.2, 13.0, [42, 48, 42]);
  paintMetricRect(cementX, cementY + 11.0, 16.0, 2.4, [42, 48, 42]);

  // 3) Neighbor sun-bleached salmon-terracotta tile roof to the South-East outside parcel
  const terraX = maxX - 26;
  const terraY = minY + 12;
  paintMetricRect(terraX, terraY, 14.0, 8.5, [214, 156, 130]);

  // 4) Elongated flat grey asphalt road along the bottom border (aspect >> 4 — must NOT become a cement roof)
  paintMetricRect(minX + 4, minY + 2, maxX - minX - 8, 5.2, [156, 158, 154]);

  const emptyCtx = {
    ...synthesizeDeterministicCadastreContext({
      parcelVertices: baseParcel.vertices,
      buildingCenter: baseParcel.buildingCenter,
      hasEredesLine: false,
    }),
    buildings: [],
  };

  const out = runOrthophotoPixelPipeline({
    rgba,
    grid,
    parcelVertices: baseParcel.vertices,
    landClass: baseParcel.landClass,
    spatial: baseParcel.spatial,
    vectorContext: emptyCtx,
    imagerySourceLabel: 'DGT Ortofoto 25 cm Teste Piscina Turquesa & Cimento',
    engineMode: 'REAL_ORTHOPHOTO_PIXEL_CV',
    cvSensitivity: 'BALANCED',
  });

  assert.ok(
    (out.analysis.detectedPools?.length ?? 0) >= 1,
    `Expected mint/turquoise pool to be detected, got ${out.analysis.detectedPools?.length ?? 0}`
  );

  const cementRoofs = out.analysis.detectedRoofs.filter(
    (r) => r.materialClass === 'CEMENT_CONCRETE'
  );
  assert.equal(
    cementRoofs.length,
    1,
    `Expected exactly 1 3D cement roof (rejecting the elongated grey road), got ${cementRoofs.length}`
  );
  assert.equal(cementRoofs[0].role, 'NEIGHBOR');

  const terraRoofs = out.analysis.detectedRoofs.filter(
    (r) => r.materialClass === 'TERRACOTTA_TILE'
  );
  assert.ok(
    terraRoofs.length >= 1,
    `Expected neighbor sun-bleached terracotta roof to be detected, got ${terraRoofs.length}`
  );

  const fused = fuseCvDetectionsIntoVectorContext({
    existingContext: emptyCtx,
    cvAnalysis: out.analysis,
    parcelVertices: baseParcel.vertices,
  });

  assert.ok(
    fused.vectorContext.buildings.some((b) => b.roofMaterial === 'CEMENT_CONCRETE'),
    'Fused buildings should preserve CEMENT_CONCRETE roofMaterial'
  );
  assert.ok(
    fused.vectorContext.buildings.some((b) => b.roofMaterial === 'TERRACOTTA_TILE'),
    'Fused buildings should preserve TERRACOTTA_TILE roofMaterial'
  );
  assert.ok(
    fused.vectorContext.exemptFeatures.some((ex) => ex.category === 'IMPERVIOUS_WATER'),
    'Fused exemptFeatures should include the detected turquoise swimming pool'
  );
});

test('Assisted editing supports pools, cement/tile roofs, own & neighbor property boundaries, vertex insertion/dragging, redraw, and custom element/zone labels', () => {
  let parcel = INITIAL_PARCELS[0];
  const c = parcel.spatial.centroidWgs84;

  // 1) Add swimming pool
  parcel = addAssistedPoolToParcel(parcel, {
    id: 'user-pool-test',
    footprint: [
      { lat: c.lat - 0.00008, lon: c.lon - 0.00005 },
      { lat: c.lat - 0.00008, lon: c.lon + 0.00005 },
      { lat: c.lat - 0.00002, lon: c.lon + 0.00005 },
      { lat: c.lat - 0.00002, lon: c.lon - 0.00005 },
    ],
    label: 'Piscina Sul Principal',
  });
  const poolDesc = resolveEditableElement(parcel, 'user-pool-test');
  assert.ok(poolDesc);
  assert.equal(poolDesc.kind, 'POOL_EXEMPT');
  assert.equal(poolDesc.label, 'Piscina Sul Principal');

  // 2) Insert a vertex on edge 0 of the pool, drag it, and orthogonalize
  parcel = insertEditableElementVertexAtEdge(parcel, 'user-pool-test', 0);
  assert.equal(resolveEditableElement(parcel, 'user-pool-test')?.points.length, 5);

  parcel = removeEditableElementVertex(parcel, 'user-pool-test', 1);
  assert.equal(resolveEditableElement(parcel, 'user-pool-test')?.points.length, 4);

  parcel = orthogonalizeEditableElement(parcel, 'user-pool-test');
  assert.equal(resolveEditableElement(parcel, 'user-pool-test')?.points.length, 4);

  // 3) Add neighbor cement roof & change its label/material
  parcel = addAssistedBuildingToParcel(parcel, {
    id: 'user-nb-cement-1',
    role: 'NEIGHBOR',
    roofMaterial: 'CEMENT_CONCRETE',
    footprint: [
      { lat: c.lat + 0.00045, lon: c.lon - 0.0006 },
      { lat: c.lat + 0.00045, lon: c.lon - 0.00045 },
      { lat: c.lat + 0.00055, lon: c.lon - 0.00045 },
      { lat: c.lat + 0.00055, lon: c.lon - 0.0006 },
    ],
  });
  assert.equal(
    resolveEditableElement(parcel, 'user-nb-cement-1')?.roofMaterial,
    'CEMENT_CONCRETE'
  );
  parcel = updateAssistedElementMetadata(parcel, 'user-nb-cement-1', {
    label: 'Armazém Vizinho Poente (Laje Cimento)',
    roofMaterial: 'TERRACOTTA_TILE',
  });
  const updatedRoof = resolveEditableElement(parcel, 'user-nb-cement-1');
  assert.equal(updatedRoof?.label, 'Armazém Vizinho Poente (Laje Cimento)');
  assert.equal(updatedRoof?.roofMaterial, 'TERRACOTTA_TILE');

  // 4) Add neighbor property boundary & edit its vertices and label
  parcel = addAssistedNeighborParcelBoundary(parcel, {
    id: 'user-nb-parcel-west',
    label: 'Lote Vizinho Poente',
    bupiRef: 'Art.º 142 Rústico',
    polygon: [
      { lat: c.lat - 0.0003, lon: c.lon - 0.0009 },
      { lat: c.lat - 0.0003, lon: c.lon - 0.0004 },
      { lat: c.lat + 0.0004, lon: c.lon - 0.0004 },
      { lat: c.lat + 0.0004, lon: c.lon - 0.0009 },
    ],
  });
  const nbDesc = resolveEditableElement(parcel, 'user-nb-parcel-west');
  assert.ok(nbDesc);
  assert.equal(nbDesc.kind, 'NEIGHBOR_PARCEL');

  parcel = insertEditableElementVertexAtEdge(parcel, 'user-nb-parcel-west', 2);
  assert.equal(resolveEditableElement(parcel, 'user-nb-parcel-west')?.points.length, 5);

  // 5) Redraw existing pool via commitAssistedMapDraft with redrawTargetId
  const redrawRes = commitAssistedMapDraft({
    parcel,
    subTool: 'REVIEW',
    redrawTargetId: 'user-pool-test',
    draftPoints: [
      { lat: c.lat - 0.00009, lon: c.lon - 0.00006 },
      { lat: c.lat - 0.00009, lon: c.lon + 0.00006 },
      { lat: c.lat - 0.00001, lon: c.lon + 0.00006 },
      { lat: c.lat - 0.00001, lon: c.lon - 0.00006 },
    ],
    customDraftLabel: 'Piscina Redesenhada 10x5m',
    easementPreset: 'EREDES_MT',
    easementHalfWidthM: 4.25,
    exemptPreset: 'RIPARIAN_WATERWAY',
    exemptHalfWidthM: 5,
  });
  assert.ok(redrawRes);
  parcel = redrawRes.parcel;
  assert.equal(resolveEditableElement(parcel, 'user-pool-test')?.label, 'Piscina Redesenhada 10x5m');

  // 6) Edit own parcel boundary vertices & custom legal zone labels
  const origVerts = parcel.vertices;
  parcel = updateOwnParcelBoundaryVertices(
    parcel,
    [
      ...origVerts.slice(0, -1),
      {
        lat: origVerts[origVerts.length - 1].lat + 0.00004,
        lon: origVerts[origVerts.length - 1].lon,
      },
    ],
    'Quinta Própria Editada'
  );
  assert.equal(parcel.label, 'Quinta Própria Editada');

  const movedOwnVerts = updateEditableElementGeometry(parcel, 'OWN_PARCEL', origVerts);
  assert.equal(movedOwnVerts.vertices.length, origVerts.length);

  parcel = updateParcelLegalZoneLabel(parcel, 'ZONE_1', 'Faixa Britada 0–2m Casa & Piscina');
  parcel = toggleParcelShowMapLabels(parcel, true);
  assert.equal(
    resolveLegalZoneDisplayLabel(parcel, 'ZONE_1'),
    'Faixa Britada 0–2m Casa & Piscina'
  );
  assert.equal(parcel.showMapLabels, true);

  // 7) Delete neighbor boundary element cleanly
  parcel = deleteEditableElementById(parcel, 'user-nb-parcel-west');
  assert.equal(resolveEditableElement(parcel, 'user-nb-parcel-west'), null);
});
