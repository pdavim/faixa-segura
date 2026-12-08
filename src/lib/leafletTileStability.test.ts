import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
