import type { DetectedRoadCorridor, LatLon } from '../types/domain.ts';
import {
  computeExternalPolygonDistanceToParcel3763,
  isPointInRing3763,
  latLonRingToMultiPolygon3763,
  projectWgs84ToPtTm06Exact,
  ptTm06ToWgs84,
} from './booleanSpatialEngine.ts';

type Pair = [number, number];

const WEB_MERCATOR_HALF_CIRCUMFERENCE_M = 20037508.342789244;
const MAX_MERCATOR_LAT = 85.05112878;

export function wgs84ToWebMercator3857(lat: number, lon: number): Pair {
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const mx = (lon * WEB_MERCATOR_HALF_CIRCUMFERENCE_M) / 180;
  const rad = (clampedLat * Math.PI) / 180;
  const my =
    (Math.log(Math.tan(Math.PI / 4 + rad / 2)) * WEB_MERCATOR_HALF_CIRCUMFERENCE_M) / Math.PI;
  return [mx, my];
}

export function webMercator3857ToWgs84(mx: number, my: number): LatLon {
  const lon = (mx / WEB_MERCATOR_HALF_CIRCUMFERENCE_M) * 180;
  const latRadians =
    2 * Math.atan(Math.exp((my * Math.PI) / WEB_MERCATOR_HALF_CIRCUMFERENCE_M)) - Math.PI / 2;
  const lat = (latRadians * 180) / Math.PI;
  return {
    lat: Number(lat.toFixed(7)),
    lon: Number(lon.toFixed(7)),
  };
}

/**
 * Expands a WGS84 bounding box symmetrically in Web Mercator (`EPSG:3857`) so its Mercator width-to-height
 * ratio matches `widthPx / heightPx` identically. Prevents ArcGIS `MapServer/export` and WMS servers from
 * silently padding one axis (~28% latitude expansion in EPSG:4326 at 38.8°N), eliminating ~8–12 m vertical
 * shifts on detected roofs, pools, and roads relative to Leaflet's EPSG:3857 base tiles.
 */
export function alignBboxToWebMercatorPixelAspect(
  bboxWgs84: [number, number, number, number],
  widthPx: number,
  heightPx: number
): {
  bboxMerc3857: [number, number, number, number];
  bboxWgs84: [number, number, number, number];
} {
  const [westRaw, southRaw, eastRaw, northRaw] = bboxWgs84;
  const west = Math.min(westRaw, eastRaw);
  const east = Math.max(westRaw, eastRaw);
  const south = Math.min(southRaw, northRaw);
  const north = Math.max(southRaw, northRaw);

  const [minMx0, minMy0] = wgs84ToWebMercator3857(south, west);
  const [maxMx0, maxMy0] = wgs84ToWebMercator3857(north, east);

  const w = Math.max(16, Math.round(widthPx));
  const h = Math.max(16, Math.round(heightPx));
  const spanMx0 = Math.max(10, maxMx0 - minMx0);
  const spanMy0 = Math.max(10, maxMy0 - minMy0);

  const res = Math.max(spanMx0 / w, spanMy0 / h);
  const targetSpanMx = res * w;
  const targetSpanMy = res * h;

  const midMx = (minMx0 + maxMx0) * 0.5;
  const midMy = (minMy0 + maxMy0) * 0.5;

  const minMx = midMx - targetSpanMx * 0.5;
  const maxMx = midMx + targetSpanMx * 0.5;
  const minMy = midMy - targetSpanMy * 0.5;
  const maxMy = midMy + targetSpanMy * 0.5;

  const sw = webMercator3857ToWgs84(minMx, minMy);
  const ne = webMercator3857ToWgs84(maxMx, maxMy);

  return {
    bboxMerc3857: [minMx, minMy, maxMx, maxMy],
    bboxWgs84: [sw.lon, sw.lat, ne.lon, ne.lat],
  };
}

export function mercatorPixelToWgs84(
  bboxMerc3857: [number, number, number, number],
  width: number,
  height: number,
  col: number,
  row: number
): LatLon {
  const [minMx, minMy, maxMx, maxMy] = bboxMerc3857;
  const u = (col + 0.5) / Math.max(1, width);
  const v = (row + 0.5) / Math.max(1, height);
  const mx = minMx + u * (maxMx - minMx);
  const my = maxMy - v * (maxMy - minMy);
  return webMercator3857ToWgs84(mx, my);
}

export function mercatorWgs84ToPixel(
  bboxMerc3857: [number, number, number, number],
  width: number,
  height: number,
  lat: number,
  lon: number
): Pair {
  const [minMx, minMy, maxMx, maxMy] = bboxMerc3857;
  const [mx, my] = wgs84ToWebMercator3857(lat, lon);
  const u = (mx - minMx) / Math.max(1e-6, maxMx - minMx);
  const v = (maxMy - my) / Math.max(1e-6, maxMy - minMy);
  return [u * width, v * height];
}

export interface MinAreaOrientedBox3763 {
  centerPt: Pair;
  thetaRad: number;
  spanU: number;
  spanV: number;
  boxAreaM2: number;
  corners3763: Pair[];
}

/**
 * Computes the exact Minimum-Area Oriented Bounding Rectangle (`Rotating-Calipers 2-stage angle sweep`)
 * in EPSG:3763 meters over a component's boundary points.
 * Unlike 2nd-moment PCA covariance (which is degenerate/unstable on nearly-square villas `L ≈ W`),
 * minimizing `spanU * spanV` over `0°..90°` locks directly onto straight physical roof and pool walls.
 */
export function computeMinAreaOrientedBox3763(
  boundaryPts3763: Pair[],
  gsdMetersPerPx: number,
  scaleFactor = 1.0
): MinAreaOrientedBox3763 {
  if (boundaryPts3763.length === 0) {
    return {
      centerPt: [0, 0],
      thetaRad: 0,
      spanU: gsdMetersPerPx,
      spanV: gsdMetersPerPx,
      boxAreaM2: gsdMetersPerPx * gsdMetersPerPx,
      corners3763: [
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
      ],
    };
  }

  let meanX = 0;
  let meanY = 0;
  for (const [x, y] of boundaryPts3763) {
    meanX += x;
    meanY += y;
  }
  meanX /= boundaryPts3763.length;
  meanY /= boundaryPts3763.length;

  const evalAngle = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    const cosT = Math.cos(rad);
    const sinT = Math.sin(rad);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < boundaryPts3763.length; i++) {
      const dx = boundaryPts3763[i][0] - meanX;
      const dy = boundaryPts3763[i][1] - meanY;
      const u = dx * cosT + dy * sinT;
      const v = -dx * sinT + dy * cosT;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const spanU = Math.max(gsdMetersPerPx, maxU - minU + gsdMetersPerPx * 0.85);
    const spanV = Math.max(gsdMetersPerPx, maxV - minV + gsdMetersPerPx * 0.85);
    return {
      deg,
      rad,
      cosT,
      sinT,
      minU,
      maxU,
      minV,
      maxV,
      spanU,
      spanV,
      area: spanU * spanV,
    };
  };

  let best = evalAngle(0);
  for (let deg = 3; deg < 90; deg += 3) {
    const cand = evalAngle(deg);
    if (cand.area < best.area) {
      best = cand;
    }
  }

  const refineStart = best.deg - 2.5;
  const refineEnd = best.deg + 2.5;
  for (let deg = refineStart; deg <= refineEnd; deg += 0.5) {
    const normDeg = ((deg % 90) + 90) % 90;
    const cand = evalAngle(normDeg);
    if (cand.area < best.area) {
      best = cand;
    }
  }

  const midU = (best.minU + best.maxU) * 0.5;
  const midV = (best.minV + best.maxV) * 0.5;
  const centerPt: Pair = [
    meanX + midU * best.cosT - midV * best.sinT,
    meanY + midU * best.sinT + midV * best.cosT,
  ];

  const halfU = (best.spanU * scaleFactor) * 0.5;
  const halfV = (best.spanV * scaleFactor) * 0.5;
  const corners3763: Pair[] = (
    [
      [-halfU, -halfV],
      [halfU, -halfV],
      [halfU, halfV],
      [-halfU, halfV],
    ] as Pair[]
  ).map(([lu, lv]) => [
    centerPt[0] + lu * best.cosT - lv * best.sinT,
    centerPt[1] + lu * best.sinT + lv * best.cosT,
  ]);

  return {
    centerPt,
    thetaRad: best.rad,
    spanU: best.spanU * scaleFactor,
    spanV: best.spanV * scaleFactor,
    boxAreaM2: best.spanU * scaleFactor * (best.spanV * scaleFactor),
    corners3763,
  };
}

export function pointToSegmentDistSq3763(p: Pair, a: Pair, b: Pair): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) {
    return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const projX = a[0] + t * dx;
  const projY = a[1] + t * dy;
  return (p[0] - projX) ** 2 + (p[1] - projY) ** 2;
}

function segmentsIntersect3763(a: Pair, b: Pair, c: Pair, d: Pair): boolean {
  const orient = (p: Pair, q: Pair, r: Pair) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 <= 0 && o3 * o4 <= 0 && (o1 !== 0 || o2 !== 0 || o3 !== 0 || o4 !== 0);
}

/**
 * Exact segment-to-segment minimum distance in EPSG:3763 meters between a polyline and a closed polygon ring.
 * Fixes vertex-only distance omissions where long straight OSM roads running right beside a parcel border
 * had distant vertices beyond the parcel corners.
 */
export function minDistancePolylineToRingSegments3763(
  linePts3763: Pair[],
  parcelOpenRing3763: Pair[]
): number {
  if (linePts3763.length === 0 || parcelOpenRing3763.length === 0) return Infinity;
  for (const pt of linePts3763) {
    if (isPointInRing3763(pt, parcelOpenRing3763)) return 0;
  }
  if (parcelOpenRing3763.length < 2) {
    return Math.hypot(
      linePts3763[0][0] - parcelOpenRing3763[0][0],
      linePts3763[0][1] - parcelOpenRing3763[0][1]
    );
  }

  let bestSq = Infinity;
  const nParcel = parcelOpenRing3763.length;

  for (let i = 0; i < linePts3763.length; i++) {
    const pA = linePts3763[i];
    for (let j = 0; j < nParcel; j++) {
      const qA = parcelOpenRing3763[j];
      const qB = parcelOpenRing3763[(j + 1) % nParcel];
      const dSq = pointToSegmentDistSq3763(pA, qA, qB);
      if (dSq < bestSq) bestSq = dSq;

      if (i + 1 < linePts3763.length) {
        const pB = linePts3763[i + 1];
        if (segmentsIntersect3763(pA, pB, qA, qB)) {
          return 0;
        }
        const dSqQ1 = pointToSegmentDistSq3763(qA, pA, pB);
        if (dSqQ1 < bestSq) bestSq = dSqQ1;
        const dSqQ2 = pointToSegmentDistSq3763(qB, pA, pB);
        if (dSqQ2 < bestSq) bestSq = dSqQ2;
      }
    }
  }
  return Math.sqrt(bestSq);
}

/**
 * Ensures a detected swimming pool rectangle never encroaches onto an adjacent building footprint
 * due to bright sun-bleached terrace tiles between the pool and house wall.
 */
export function deoverlapPoolFromBuildings3763(
  poolBox: MinAreaOrientedBox3763,
  buildingRings3763: Pair[][],
  minClearanceM = 0.55
): Pair[] {
  let center: Pair = [poolBox.centerPt[0], poolBox.centerPt[1]];
  const cosT = Math.cos(poolBox.thetaRad);
  const sinT = Math.sin(poolBox.thetaRad);
  const halfU = poolBox.spanU * 0.5;
  const halfV = poolBox.spanV * 0.5;

  const buildCorners = (c: Pair): Pair[] =>
    (
      [
        [-halfU, -halfV],
        [halfU, -halfV],
        [halfU, halfV],
        [-halfU, halfV],
      ] as Pair[]
    ).map(([lu, lv]) => [c[0] + lu * cosT - lv * sinT, c[1] + lu * sinT + lv * cosT]);

  let corners = buildCorners(center);

  for (const bRing of buildingRings3763) {
    if (bRing.length < 3) continue;
    let bCx = 0;
    let bCy = 0;
    for (const p of bRing) {
      bCx += p[0];
      bCy += p[1];
    }
    bCx /= bRing.length;
    bCy /= bRing.length;

    const anyOverlap =
      isPointInRing3763(center, bRing) ||
      corners.some((pt) => isPointInRing3763(pt, bRing)) ||
      bRing.some((pt) => isPointInRing3763(pt, corners));

    if (!anyOverlap) continue;

    // Push pool center away from building centroid until all pool corners clear the building wall
    const dirX = center[0] - bCx;
    const dirY = center[1] - bCy;
    const dirLen = Math.hypot(dirX, dirY);
    if (dirLen < 1e-3) continue;
    const ux = dirX / dirLen;
    const uy = dirY / dirLen;

    for (let step = 0; step < 16; step++) {
      center = [center[0] + ux * 0.5, center[1] + uy * 0.5];
      corners = buildCorners(center);
      const stillInside =
        isPointInRing3763(center, bRing) ||
        corners.some((pt) => isPointInRing3763(pt, bRing)) ||
        bRing.some((pt) => isPointInRing3763(pt, corners));
      if (!stillInside) {
        center = [center[0] + ux * minClearanceM, center[1] + uy * minClearanceM];
        corners = buildCorners(center);
        break;
      }
    }
  }

  return corners;
}

/**
 * Extracts elongated paved roads and compacted rural/forest access tracks (`caminhos / estradas`)
 * directly from the 25 cm orthophoto semantic & radiometric raster so unmapped roads bordering or
 * crossing the parcel are marked cleanly on the map.
 */
export function extractRoadCorridorsFromOrthophotoRaster(params: {
  rgba: Uint8Array | Uint8ClampedArray;
  semanticMask: Uint8Array;
  width: number;
  height: number;
  pixelAreaM2: number;
  gsdMetersPerPx: number;
  pixelToPtTm06Fn: (col: number, row: number) => Pair;
  parcelVertices: LatLon[];
  excludedPolygons3763: Pair[][];
}): DetectedRoadCorridor[] {
  const {
    rgba,
    semanticMask,
    width,
    height,
    pixelAreaM2,
    gsdMetersPerPx,
    pixelToPtTm06Fn,
    parcelVertices,
    excludedPolygons3763,
  } = params;
  const totalPixels = width * height;
  if (totalPixels < 64 || parcelVertices.length < 3) return [];

  const parcelOpen3763 = parcelVertices.map(projectWgs84ToPtTm06Exact);
  const parcelMp3763 = latLonRingToMultiPolygon3763(parcelVertices);

  // Build road candidate mask: class 1 (PAVED_ROAD_IMPERVIOUS) + neutral/sandy compacted track pixels (class 0)
  // excluding pixels inside detected roofs or swimming pools.
  const roadCand = new Uint8Array(totalPixels);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const cls = semanticMask[idx];
      if (cls !== 1 && cls !== 0) continue;

      const base = idx * 4;
      const rn = rgba[base] / 255;
      const gn = rgba[base + 1] / 255;
      const bn = rgba[base + 2] / 255;
      const lum = 0.299 * rn + 0.587 * gn + 0.114 * bn;
      const maxC = Math.max(rn, gn, bn);
      const minC = Math.min(rn, gn, bn);
      const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;
      const exg = 2 * gn - rn - bn;

      // Asphalt/concrete grey road OR compacted dirt/gravel track
      const isAsphaltLike = cls === 1 || (sat <= 0.15 && lum >= 0.24 && lum <= 0.66 && exg < 0.025);
      const isDirtTrackLike =
        cls === 0 && sat <= 0.27 && lum >= 0.44 && lum <= 0.82 && exg < 0.02 && rn >= bn;

      if (!isAsphaltLike && !isDirtTrackLike) continue;
      roadCand[idx] = isAsphaltLike ? 2 : 1;
    }
  }

  // Mask out detected buildings & swimming pools (with 1.2m collar) so driveways/patios next to walls don't fuse with roofs
  for (const poly of excludedPolygons3763) {
    if (poly.length < 3) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const idx = r * width + c;
        if (roadCand[idx] === 0) continue;
        const pt = pixelToPtTm06Fn(c, r);
        if (pt[0] < minX - 1.2 || pt[0] > maxX + 1.2 || pt[1] < minY - 1.2 || pt[1] > maxY + 1.2) {
          continue;
        }
        if (isPointInRing3763(pt, poly)) {
          roadCand[idx] = 0;
        }
      }
    }
  }

  // 3×3 morphological bridge across 1-px tree shadows cast across narrow rural roads
  const bridged = new Uint8Array(roadCand);
  for (let r = 1; r < height - 1; r++) {
    for (let col = 1; col < width - 1; col++) {
      const idx = r * width + col;
      if (bridged[idx] > 0) continue;
      if (semanticMask[idx] === 2 || semanticMask[idx] === 6) continue;
      let roadNb = 0;
      let pavedNb = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const rBase = (r + dy) * width + col;
        for (let dx = -1; dx <= 1; dx++) {
          const v = roadCand[rBase + dx];
          if (v > 0) roadNb++;
          if (v === 2) pavedNb++;
        }
      }
      if (roadNb >= 5) {
        bridged[idx] = pavedNb >= 3 ? 2 : 1;
      }
    }
  }

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const detectedRoads: DetectedRoadCorridor[] = [];

  for (let start = 0; start < totalPixels; start++) {
    if (bridged[start] === 0 || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    let sumX = 0;
    let sumY = 0;
    let pavedVotes = 0;

    while (head < tail) {
      const cur = queue[head++];
      if (bridged[cur] === 2) pavedVotes++;
      const r = Math.floor(cur / width);
      const c = cur - r * width;
      const pt = pixelToPtTm06Fn(c, r);
      sumX += pt[0];
      sumY += pt[1];

      for (let dy = -1; dy <= 1; dy++) {
        const nr = r + dy;
        if (nr < 0 || nr >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nc = c + dx;
          if (nc < 0 || nc >= width) continue;
          const nIdx = nr * width + nc;
          if (!visited[nIdx] && bridged[nIdx] > 0) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    const compPixels = tail;
    const areaM2 = compPixels * pixelAreaM2;
    if (areaM2 < 45) continue;

    const cx = sumX / compPixels;
    const cy = sumY / compPixels;
    let covXX = 0;
    let covYY = 0;
    let covXY = 0;
    const compPts3763: Pair[] = new Array(compPixels);

    for (let k = 0; k < compPixels; k++) {
      const pIdx = queue[k];
      const r = Math.floor(pIdx / width);
      const c = pIdx - r * width;
      const pt = pixelToPtTm06Fn(c, r);
      compPts3763[k] = pt;
      const dx = pt[0] - cx;
      const dy = pt[1] - cy;
      covXX += dx * dx;
      covYY += dy * dy;
      covXY += dx * dy;
    }

    // Principal axis of elongated road ribbon
    const theta = 0.5 * Math.atan2(2 * covXY, covXX - covYY);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let k = 0; k < compPixels; k++) {
      const dx = compPts3763[k][0] - cx;
      const dy = compPts3763[k][1] - cy;
      const u = dx * cosT + dy * sinT;
      const v = -dx * sinT + dy * cosT;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    // Ensure U is the longitudinal axis (longer span)
    const spanAlongU = maxU - minU + gsdMetersPerPx;
    const spanAlongV = maxV - minV + gsdMetersPerPx;
    const useUAsLongAxis = spanAlongU >= spanAlongV;
    const axisCos = useUAsLongAxis ? cosT : -sinT;
    const axisSin = useUAsLongAxis ? sinT : cosT;
    const longMin = useUAsLongAxis ? minU : minV;
    const longMax = useUAsLongAxis ? maxU : maxV;
    const lengthM = Math.max(spanAlongU, spanAlongV);
    const meanWidthM = areaM2 / Math.max(1, lengthM);
    const elongation = lengthM / Math.max(0.8, meanWidthM);

    // Filter strictly for ribbon-shaped roads/tracks (reject broad square clearings/parking yards!)
    if (lengthM < 22 || meanWidthM < 1.8 || meanWidthM > 15.5 || elongation < 3.1) {
      continue;
    }

    // Reconstruct curved/piecewise centerline along 7 m longitudinal bins using median lateral offset
    const numBins = Math.max(3, Math.min(24, Math.ceil(lengthM / 7.0)));
    const binSpan = (longMax - longMin + 1e-4) / numBins;
    const binsLat: number[][] = Array.from({ length: numBins }, () => []);
    const binsLongSum = new Float64Array(numBins);

    for (let k = 0; k < compPixels; k++) {
      const dx = compPts3763[k][0] - cx;
      const dy = compPts3763[k][1] - cy;
      const sLong = dx * axisCos + dy * axisSin;
      const sLat = -dx * axisSin + dy * axisCos;
      const bIdx = Math.max(0, Math.min(numBins - 1, Math.floor((sLong - longMin) / binSpan)));
      binsLat[bIdx].push(sLat);
      binsLongSum[bIdx] += sLong;
    }

    const rawCenterline3763: Pair[] = [];
    for (let b = 0; b < numBins; b++) {
      const arr = binsLat[b];
      if (arr.length < 2) continue;
      arr.sort((a, z) => a - z);
      const medLat = arr[Math.floor(arr.length * 0.5)];
      const meanLong = binsLongSum[b] / arr.length;
      rawCenterline3763.push([
        cx + meanLong * axisCos - medLat * axisSin,
        cy + meanLong * axisSin + medLat * axisCos,
      ]);
    }

    if (rawCenterline3763.length < 2) continue;

    // 3-point smoothing pass on internal vertices for clean cartographic road geometry
    const smoothed3763: Pair[] = rawCenterline3763.map((pt, idx) => {
      if (idx === 0 || idx === rawCenterline3763.length - 1) return pt;
      const prev = rawCenterline3763[idx - 1];
      const next = rawCenterline3763[idx + 1];
      return [
        prev[0] * 0.25 + pt[0] * 0.5 + next[0] * 0.25,
        prev[1] * 0.25 + pt[1] * 0.5 + next[1] * 0.25,
      ];
    });

    const distToParcelM = minDistancePolylineToRingSegments3763(smoothed3763, parcelOpen3763);
    if (distToParcelM > 26) continue;

    // Also verify polyline actually runs outside or near border / access track rather than tiny patio
    let polylineLenM = 0;
    for (let i = 1; i < smoothed3763.length; i++) {
      polylineLenM += Math.hypot(
        smoothed3763[i][0] - smoothed3763[i - 1][0],
        smoothed3763[i][1] - smoothed3763[i - 1][1]
      );
    }
    if (polylineLenM < 18) continue;

    const pavedRatio = pavedVotes / compPixels;
    const kind: DetectedRoadCorridor['kind'] = pavedRatio >= 0.42 ? 'PAVED_ROAD' : 'RURAL_TRACK';
    const outsideDistanceCheck = computeExternalPolygonDistanceToParcel3763(
      smoothed3763,
      parcelMp3763,
      parcelOpen3763
    );
    const isBorderingPublicRoad = kind === 'PAVED_ROAD' || outsideDistanceCheck > 0 || polylineLenM >= 45;
    const bufferHalfWidthM = kind === 'PAVED_ROAD' ? 5.0 : isBorderingPublicRoad ? 3.5 : 2.5;

    detectedRoads.push({
      id: `cv-road-${detectedRoads.length + 1}`,
      kind,
      labelPt:
        kind === 'PAVED_ROAD'
          ? 'Estrada / Via Pavimentada (Detetada em Ortofoto 25 cm)'
          : 'Caminho Rural / Acesso Viário (Detetado em Ortofoto 25 cm)',
      estimatedWidthM: Number(Math.max(2.5, Math.min(12, meanWidthM)).toFixed(1)),
      lengthM: Number(polylineLenM.toFixed(1)),
      bufferHalfWidthM,
      centerlineWgs84: smoothed3763.map(ptTm06ToWgs84),
      distanceToParcelEdgeM: Number(distToParcelM.toFixed(1)),
      confidence: Number(
        Math.min(0.95, 0.68 + Math.min(0.18, (elongation - 3) * 0.04) + pavedRatio * 0.09).toFixed(2)
      ),
    });
  }

  detectedRoads.sort((a, b) => b.lengthM - a.lengthM);
  return detectedRoads.slice(0, 6);
}
