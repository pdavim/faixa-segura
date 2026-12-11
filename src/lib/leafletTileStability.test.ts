import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatActiveBaseMapBannerPt,
  resolveDgtCollectionForTileStyle,
} from './offlineTileCache.ts';
import type { DgtOrthoFlightMetadata } from '../types/domain.ts';

const ROOT_DIR = process.cwd();

test('Leaflet map container keeps static className so switching BUPI -> 1-Toque Terreno never wipes .leaflet-container', () => {
  const mapCanvasSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/map/MapCanvasCore.tsx'),
    'utf8'
  );
  const modalMapSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/ParcelPolygonMapModal.tsx'),
    'utf8'
  );

  // Extract the JSX tag around ref={mapContainerRef} in both Leaflet map components
  const mainContainerTagMatch = mapCanvasSrc.match(
    /<div\s+ref=\{mapContainerRef\}[\s\S]*?\/>/
  );
  assert.ok(mainContainerTagMatch, 'Expected <div ref={mapContainerRef} ... /> in MapCanvasCore.tsx');
  const mainContainerTag = mainContainerTagMatch[0];

  assert.ok(
    !mainContainerTag.includes('className={`'),
    'MapCanvasCore mapContainerRef must use a static string className so React never overwrites .leaflet-container on mode transitions'
  );
  assert.ok(
    mainContainerTag.includes('data-cursor-mode='),
    'MapCanvasCore mapContainerRef must toggle cursor via data-cursor-mode attribute'
  );

  const modalContainerTagMatch = modalMapSrc.match(
    /<div\s+ref=\{mapContainerRef\}[\s\S]*?\/>/
  );
  assert.ok(
    modalContainerTagMatch,
    'Expected <div ref={mapContainerRef} ... /> in ParcelPolygonMapModal.tsx'
  );
  assert.ok(
    !modalContainerTagMatch[0].includes('className={`'),
    'ParcelPolygonMapModal mapContainerRef must use a static string className'
  );
});

test('CSS protects Leaflet raster tiles against Tailwind Preflight collapse and wires data-cursor-mode="crosshair"', () => {
  const cssSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/index.css'), 'utf8');

  assert.ok(
    cssSrc.includes('.leaflet-tile-pane img.leaflet-tile'),
    'src/index.css must protect .leaflet-tile-pane img.leaflet-tile from max-width: 100% collapse'
  );
  assert.ok(
    cssSrc.includes('max-width: none !important'),
    'src/index.css must enforce max-width: none !important on Leaflet tiles'
  );
  assert.ok(
    cssSrc.includes('.leaflet-container[data-cursor-mode="crosshair"]'),
    'src/index.css must style crosshair mode via data-cursor-mode="crosshair"'
  );
});

test('Offline tile layers revoke blob URLs on tileunload and onRemove instead of inside img.onload', () => {
  for (const relPath of [
    'src/components/map/MapCanvasCore.tsx',
    'src/components/ParcelPolygonMapModal.tsx',
  ]) {
    const src = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
    assert.ok(
      src.includes("this.on('tileunload'"),
      `${relPath} must revoke cached tile blob URLs when Leaflet fires tileunload`
    );
    assert.ok(
      src.includes('public override onRemove(map: L.Map)'),
      `${relPath} must clean up tracked blob URLs when the tile layer is removed`
    );
    const onloadRevokePattern = /img\.onload\s*=\s*\(\)\s*=>\s*\{\s*URL\.revokeObjectURL/;
    assert.equal(
      onloadRevokePattern.test(src),
      false,
      `${relPath} must not revoke blob URL synchronously inside img.onload while tile remains mounted`
    );
  }
});

test('Map workspace places Mode, Basemap, Analysis Settings, and Layer icons over the map and separates Legal Decomposition into a dedicated tab/view', () => {
  const mapZonesSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/MapZonesView.tsx'),
    'utf8'
  );
  const mapCoreSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/map/MapCanvasCore.tsx'),
    'utf8'
  );
  const orthoLayersSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/map/OrthoLayerSwitcher.tsx'),
    'utf8'
  );
  const topBarSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/map/UnifiedDetectionTopBar.tsx'),
    'utf8'
  );
  const toolbarSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/map/ParcelCascadeToolbar.tsx'),
    'utf8'
  );

  // 1) MapZonesView separates Map pane and dedicated Legal Decomposition pane
  assert.ok(mapZonesSrc.includes('data-testid="parcel-map-workspace-pane"'));
  assert.ok(mapZonesSrc.includes('data-testid="parcel-legal-decomposition-view"'));
  assert.ok(mapZonesSrc.includes('<ZonesLegendDrawer'));
  assert.ok(toolbarSrc.includes('data-testid="parcel-view-tab-map"'));
  assert.ok(toolbarSrc.includes('data-testid="parcel-view-tab-decomposition"'));
  assert.ok(toolbarSrc.includes('data-testid="mobile-open-decomposition-view-btn"'));

  // 2) Floating analysis settings overlay over map exposes gear trigger, sensitivity selector, auto-fuse checkbox, and action buttons
  assert.ok(topBarSrc.includes('data-testid="map-analysis-settings-trigger-btn"'));
  assert.ok(topBarSrc.includes('data-testid="cv-sensitivity-select"'));
  assert.ok(topBarSrc.includes('data-testid="cv-autofuse-checkbox"'));
  assert.ok(topBarSrc.includes('data-testid="run-orthophoto-cv-btn"'));
  assert.ok(topBarSrc.includes('data-testid="upload-cropped-orthophoto-btn"'));

  // 3) MapCanvasCore spans full width and docks Mode, Basemap, Analysis, Layers, and Solar icons over the map
  assert.equal(mapCoreSrc.includes('md:col-span-7'), false);
  assert.ok(mapCoreSrc.includes('data-testid="map-floating-config-dock"'));
  assert.ok(mapCoreSrc.includes('<MapToolModeOverlay'));
  assert.ok(mapCoreSrc.includes('<MapBasemapOverlay'));
  assert.ok(mapCoreSrc.includes('<MapAnalysisSettingsOverlay'));
  assert.ok(mapCoreSrc.includes('{belowMapSlot}'));

  // 4) Floating Mode, Basemap, and Layer triggers & popovers exist in OrthoLayerSwitcher
  assert.ok(orthoLayersSrc.includes('data-testid="map-tool-mode-trigger-btn"'));
  assert.ok(orthoLayersSrc.includes('data-testid="map-basemap-trigger-btn"'));
  assert.ok(orthoLayersSrc.includes('data-testid="map-layers-filter-trigger-btn"'));
  assert.ok(orthoLayersSrc.includes('left-3 bottom-4'));
  assert.ok(orthoLayersSrc.includes('data-testid="map-layers-filter-modal"'));
  assert.ok(orthoLayersSrc.includes('role="list"'));
});

test('Active basemap provenance banner distinguishes Maxar/Esri satellite, DGT OrtoSat 30cm, DGT 25cm aerial flight, and Vector basemaps', () => {
  assert.equal(resolveDgtCollectionForTileStyle('DGT_ORTOSAT_30CM'), 'DGT_ORTOSAT_30CM');
  assert.equal(resolveDgtCollectionForTileStyle('DGT_ORTOS_25CM_RGB'), 'DGT_ORTOS_25CM');
  assert.equal(resolveDgtCollectionForTileStyle('DGT_ORTOS_25CM_NIR'), 'DGT_ORTOS_25CM');
  assert.equal(resolveDgtCollectionForTileStyle('ORTHOPHOTO'), 'DGT_ORTOS_25CM');

  const dgt25Info: DgtOrthoFlightMetadata = {
    collectionId: 'DGT_ORTOS_25CM',
    flightDateIso: '2023-08-14',
    flightMonthYearPt: 'Agosto/2023',
    gsdCm: 25,
    blockCode: 'DGT-ORTO25-1013',
    sourceMode: 'REGIONAL_DGT_FLIGHT_INDEX',
    mapCornerWarningPt:
      "Ortofoto DGT 25 cm capturada em Agosto/2023 — se já cortaste esta árvore depois desta data, marca 'Já Removida' com 1 foto atual",
    bannerMessagePt:
      "Ortofoto DGT 25 cm capturada em Agosto/2023 — se já cortaste esta árvore depois desta data, marca 'Já Removida' com 1 foto atual",
  };

  const ortoSat30Info: DgtOrthoFlightMetadata = {
    collectionId: 'DGT_ORTOSAT_30CM',
    flightDateIso: '2024-08-09',
    flightMonthYearPt: 'Agosto/2024',
    gsdCm: 30,
    blockCode: 'DGT-SAT30-1013',
    sourceMode: 'REGIONAL_DGT_FLIGHT_INDEX',
    mapCornerWarningPt:
      "OrtoSat DGT 30 cm capturada em Agosto/2024 — se já cortaste esta árvore depois desta data, marca 'Já Removida' com 1 foto atual",
    bannerMessagePt:
      "OrtoSat DGT 30 cm capturada em Agosto/2024 — se já cortaste esta árvore depois desta data, marca 'Já Removida' com 1 foto atual",
  };

  // Default ORTHOPHOTO (Maxar / Esri satellite mosaic) must NOT claim to be the 2023 DGT 25cm flight
  const orthoGlobalBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'ORTHOPHOTO',
    orthoFlightInfo: dgt25Info,
    envOverride: { VITE_MAP_ORTHO_TILE_URL: '' },
  });
  assert.ok(orthoGlobalBanner.includes('Mosaico Satélite Global'));
  assert.equal(orthoGlobalBanner.includes('Agosto/2023'), false);

  // Custom sub-meter satellite feed via VITE_MAP_ORTHO_TILE_URL
  const customFeedBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'ORTHOPHOTO',
    orthoFlightInfo: dgt25Info,
    envOverride: { VITE_MAP_ORTHO_TILE_URL: 'https://tiles.example.com/{z}/{x}/{y}.jpg' },
  });
  assert.ok(customFeedBanner.includes('Feed Satélite Submétrico Personalizado'));

  // OrtoSat 30cm shows 2024+ satellite flight metadata (and ignores stale DGT 25cm metadata while switching)
  const ortoSatLoadingBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'DGT_ORTOSAT_30CM',
    orthoFlightInfo: dgt25Info,
  });
  assert.ok(ortoSatLoadingBanner.includes('OrtoSat DGT 30 cm'));
  assert.equal(ortoSatLoadingBanner.includes('Agosto/2023'), false);

  const ortoSatResolvedBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'DGT_ORTOSAT_30CM',
    orthoFlightInfo: ortoSat30Info,
  });
  assert.ok(ortoSatResolvedBanner.includes('OrtoSat DGT 30 cm capturada em Agosto/2024'));

  // DGT 25cm RGB & NIR show official DGT 25cm flight capture date
  const dgtRgbBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'DGT_ORTOS_25CM_RGB',
    orthoFlightInfo: dgt25Info,
  });
  assert.ok(dgtRgbBanner.includes('Ortofoto DGT 25 cm capturada em Agosto/2023'));

  const dgtNirBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'DGT_ORTOS_25CM_NIR',
    orthoFlightInfo: dgt25Info,
  });
  assert.ok(dgtNirBanner.includes('Ortofoto DGT NIR 25 cm (Infravermelho) capturada em Agosto/2023'));

  // Vector topographic mode
  const vectorBanner = formatActiveBaseMapBannerPt({
    baseMapStyle: 'VECTOR',
    orthoFlightInfo: dgt25Info,
  });
  assert.ok(vectorBanner.includes('Cartografia Topográfica & Vetorial'));

  // Verify MapCanvasCore requests collection= query parameter and uses formatActiveBaseMapBannerPt
  const mapCoreSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/map/MapCanvasCore.tsx'),
    'utf8'
  );
  assert.ok(mapCoreSrc.includes('&collection=${collection}'));
  assert.ok(mapCoreSrc.includes('formatActiveBaseMapBannerPt('));
});


