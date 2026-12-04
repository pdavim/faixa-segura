import proj4 from 'proj4';
import type { LatLon, PtTm06Coord } from '../types/domain.ts';

/**
 * Official Portuguese Geodetic Reference Systems & Metric CAD (.dxf) Parser (`FS3-032` & `FS3-016`).
 *
 * Implements the official Direção-Geral do Território (DGT) 7-parameter Bursa-Wolf Helmert
 * transformations between legacy local datums (Datum 73 / International 1924 ellipsoid `EPSG:27493`
 * and Datum Lisboa `EPSG:20790`) and ETRS89 (`EPSG:3763` PT-TM06 / `EPSG:4258`), preventing the
 * >100 m boundary displacement caused by unshifted Hayford-Gauss transformations.
 */

export type SupportedPortugueseCrs =
  | 'EPSG:4326'
  | 'EPSG:3763'
  | 'EPSG:27493'
  | 'EPSG:20790'
  | 'EPSG:4258'
  | 'EPSG:3857';

/**
 * Official DGT Bursa-Wolf 7-parameter transformation definitions (`+towgs84=dx,dy,dz,rx,ry,rz,ds`).
 * Reference: DGT — "Parâmetros de Transformação entre os Sistemas de Referência Locais (Datum 73 e Datum Lisboa) e ETRS89".
 */
export const OFFICIAL_DGT_PROJ4_DEFS: Record<
  Exclude<SupportedPortugueseCrs, 'EPSG:4326' | 'EPSG:3857'>,
  string
> = {
  'EPSG:3763':
    '+proj=tmerc +lat_0=39.66825833333333 +lon_0=-8.133108333333334 +k=1 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:27493':
    '+proj=tmerc +lat_0=39.66666666666666 +lon_0=-8.131906111111112 +k=1 +x_0=180.598 +y_0=-86.99 +ellps=intl +towgs84=-239.749,88.181,30.488,0.263,0.082,-1.211,2.229 +units=m +no_defs',
  'EPSG:20790':
    '+proj=tmerc +lat_0=39.66666666666666 +lon_0=-8.131906111111112 +k=1 +x_0=200000 +y_0=300000 +ellps=intl +towgs84=-283.088,-70.693,117.445,-1.157,0.059,-0.652,-4.058 +units=m +no_defs',
  'EPSG:4258': '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs',
};

let dgtDefsRegistered = false;

export function ensurePortugueseProj4Registered(): void {
  if (dgtDefsRegistered) return;
  for (const [crs, def] of Object.entries(OFFICIAL_DGT_PROJ4_DEFS)) {
    proj4.defs(crs, def);
  }
  dgtDefsRegistered = true;
}

export function detectPortugueseCrsFromText(rawHint?: string): SupportedPortugueseCrs | null {
  if (!rawHint) return null;
  const text = rawHint.toUpperCase();
  if (
    text.includes('27493') ||
    text.includes('DATUM_73') ||
    text.includes('DATUM 73') ||
    text.includes('HAYFORD_GAUSS_D73') ||
    text.includes('D73')
  ) {
    return 'EPSG:27493';
  }
  if (
    text.includes('20790') ||
    text.includes('DATUM_LISBOA') ||
    text.includes('DATUM LISBOA') ||
    text.includes('LISBON') ||
    text.includes('IGEOE')
  ) {
    return 'EPSG:20790';
  }
  if (
    text.includes('3763') ||
    text.includes('PT-TM06') ||
    text.includes('PT_TM06') ||
    text.includes('PORTUGAL_TM06') ||
    (text.includes('ETRS89') && text.includes('TM06'))
  ) {
    return 'EPSG:3763';
  }
  if (text.includes('3857') || text.includes('900913') || text.includes('WEB_MERCATOR')) {
    return 'EPSG:3857';
  }
  if (text.includes('4258') || (text.includes('ETRS89') && !text.includes('3763'))) {
    return 'EPSG:4258';
  }
  if (
    text.includes('4326') ||
    text.includes('CRS84') ||
    text.includes('WGS_1984') ||
    text.includes('WGS 84')
  ) {
    return 'EPSG:4326';
  }
  return null;
}

export function isLikelyPortugueseProjectedMeters(x: number, y: number): boolean {
  return (
    Math.abs(x) > 180 ||
    Math.abs(y) > 90 ||
    (x >= -150_000 &&
      x <= 420_000 &&
      y >= -330_000 &&
      y <= 620_000 &&
      (Math.abs(x) > 500 || Math.abs(y) > 500))
  );
}

export function transformPtCoordinate(
  x: number,
  y: number,
  sourceCrs: SupportedPortugueseCrs,
  targetCrs: SupportedPortugueseCrs
): [number, number] {
  ensurePortugueseProj4Registered();
  if (sourceCrs === targetCrs) return [x, y];
  const [outX, outY] = proj4(sourceCrs, targetCrs, [x, y]);
  return [outX, outY];
}

export function wgs84ToEpsg3763(pt: LatLon): PtTm06Coord {
  ensurePortugueseProj4Registered();
  const [x, y] = proj4('EPSG:4326', 'EPSG:3763', [pt.lon, pt.lat]);
  return { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) };
}

export function epsg3763ToWgs84(x: number, y: number): LatLon {
  ensurePortugueseProj4Registered();
  const [lon, lat] = proj4('EPSG:3763', 'EPSG:4326', [x, y]);
  return { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) };
}

export function datum73ToEpsg3763(xD73: number, yD73: number): PtTm06Coord {
  ensurePortugueseProj4Registered();
  const [x, y] = proj4('EPSG:27493', 'EPSG:3763', [xD73, yD73]);
  return { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) };
}

export function epsg3763ToDatum73(x3763: number, y3763: number): PtTm06Coord {
  ensurePortugueseProj4Registered();
  const [x, y] = proj4('EPSG:3763', 'EPSG:27493', [x3763, y3763]);
  return { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) };
}

export function convertPortugueseCoordToWgs84(
  rawX: number,
  rawY: number,
  crsHint: SupportedPortugueseCrs | null
): { point: LatLon; crs: SupportedPortugueseCrs } {
  ensurePortugueseProj4Registered();

  if (crsHint === 'EPSG:27493' || crsHint === 'EPSG:20790' || crsHint === 'EPSG:3857') {
    const [lon, lat] = proj4(crsHint, 'EPSG:4326', [rawX, rawY]);
    return {
      point: { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) },
      crs: crsHint,
    };
  }

  if (crsHint === 'EPSG:3763' || (!crsHint && isLikelyPortugueseProjectedMeters(rawX, rawY))) {
    // Legacy Lisbon Military Grid has False Easting 200,000 and False Northing 300,000
    if (!crsHint && rawX > 165_000 && rawY > 240_000) {
      const [lon, lat] = proj4('EPSG:20790', 'EPSG:4326', [rawX, rawY]);
      return {
        point: { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) },
        crs: 'EPSG:20790',
      };
    }
    const [lon, lat] = proj4('EPSG:3763', 'EPSG:4326', [rawX, rawY]);
    return {
      point: { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) },
      crs: 'EPSG:3763',
    };
  }

  // Handle swapped [lat, lon] vs [lon, lat] for Portugal [lat 32..43, lon -32..-6]
  if (rawX >= 32 && rawX <= 43 && rawY >= -32 && rawY <= -6) {
    return {
      point: { lat: Number(rawX.toFixed(7)), lon: Number(rawY.toFixed(7)) },
      crs: crsHint === 'EPSG:4258' ? 'EPSG:4258' : 'EPSG:4326',
    };
  }

  return {
    point: { lat: Number(rawY.toFixed(7)), lon: Number(rawX.toFixed(7)) },
    crs: crsHint === 'EPSG:4258' ? 'EPSG:4258' : 'EPSG:4326',
  };
}

export interface ParsedDxfPolygonEntity {
  id: string;
  layer: string;
  verticesWgs84: LatLon[];
  detectedCrs: SupportedPortugueseCrs;
  stripped3dZ: boolean;
}

/**
 * Parses metric AutoCAD `.dxf` (`LWPOLYLINE` and `POLYLINE`/`VERTEX`/`SEQEND`) files commonly delivered
 * by Portuguese land surveyors in inheritance partitions (`FS3-032`).
 * Defaults metric coordinates to `EPSG:3763` unless the header/layer specifies Datum 73 (`EPSG:27493`) or Datum Lisboa (`EPSG:20790`).
 */
export function parseMetricDxfPolygons(
  rawDxfText: string,
  explicitCrsHint?: SupportedPortugueseCrs | null
): ParsedDxfPolygonEntity[] {
  const lines = rawDxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: Array<{ code: number; value: string }> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (!Number.isNaN(code)) {
      pairs.push({ code, value: lines[i + 1].trim() });
    }
  }

  const globalCrsHint =
    explicitCrsHint ?? detectPortugueseCrsFromText(rawDxfText.slice(0, 8000)) ?? 'EPSG:3763';

  const entities: ParsedDxfPolygonEntity[] = [];
  let idx = 0;
  let polyCounter = 0;

  while (idx < pairs.length) {
    const p = pairs[idx];
    if (p.code === 0 && p.value.toUpperCase() === 'LWPOLYLINE') {
      idx += 1;
      let layer = 'PARCELA';
      let handle = '';
      let stripped3dZ = false;
      const rawCoords: Array<[number, number]> = [];
      let pendingX: number | null = null;

      while (idx < pairs.length && pairs[idx].code !== 0) {
        const cur = pairs[idx];
        if (cur.code === 8 && cur.value) layer = cur.value;
        else if (cur.code === 5 && cur.value) handle = cur.value;
        else if (cur.code === 38 && Number.isFinite(Number(cur.value)) && Number(cur.value) !== 0) {
          stripped3dZ = true;
        } else if (cur.code === 10) {
          pendingX = Number(cur.value);
        } else if (cur.code === 20 && pendingX !== null) {
          const yVal = Number(cur.value);
          if (Number.isFinite(pendingX) && Number.isFinite(yVal)) {
            rawCoords.push([pendingX, yVal]);
          }
          pendingX = null;
        }
        idx += 1;
      }

      if (rawCoords.length >= 3) {
        const layerCrs = detectPortugueseCrsFromText(layer) ?? globalCrsHint;
        let resolvedCrs: SupportedPortugueseCrs = layerCrs;
        const verticesWgs84 = rawCoords.map(([rx, ry]) => {
          const conv = convertPortugueseCoordToWgs84(rx, ry, layerCrs);
          resolvedCrs = conv.crs;
          return conv.point;
        });
        polyCounter += 1;
        entities.push({
          id: handle ? `DXF-${handle}` : `DXF-LWPOLY-${polyCounter}`,
          layer,
          verticesWgs84,
          detectedCrs: resolvedCrs,
          stripped3dZ,
        });
      }
      continue;
    }

    if (p.code === 0 && p.value.toUpperCase() === 'POLYLINE') {
      idx += 1;
      let layer = 'PARCELA';
      let handle = '';
      let stripped3dZ = false;
      while (idx < pairs.length && pairs[idx].code !== 0) {
        const cur = pairs[idx];
        if (cur.code === 8 && cur.value) layer = cur.value;
        else if (cur.code === 5 && cur.value) handle = cur.value;
        idx += 1;
      }

      const rawCoords: Array<[number, number]> = [];
      while (idx < pairs.length) {
        const ent = pairs[idx];
        if (ent.code === 0 && ent.value.toUpperCase() === 'SEQEND') {
          idx += 1;
          break;
        }
        if (ent.code === 0 && ent.value.toUpperCase() === 'VERTEX') {
          idx += 1;
          let vx: number | null = null;
          let vy: number | null = null;
          while (idx < pairs.length && pairs[idx].code !== 0) {
            const vc = pairs[idx];
            if (vc.code === 10) vx = Number(vc.value);
            else if (vc.code === 20) vy = Number(vc.value);
            else if (vc.code === 30 && Number.isFinite(Number(vc.value)) && Number(vc.value) !== 0) {
              stripped3dZ = true;
            }
            idx += 1;
          }
          if (vx !== null && vy !== null && Number.isFinite(vx) && Number.isFinite(vy)) {
            rawCoords.push([vx, vy]);
          }
          continue;
        }
        if (ent.code === 0) break;
        idx += 1;
      }

      if (rawCoords.length >= 3) {
        const layerCrs = detectPortugueseCrsFromText(layer) ?? globalCrsHint;
        let resolvedCrs: SupportedPortugueseCrs = layerCrs;
        const verticesWgs84 = rawCoords.map(([rx, ry]) => {
          const conv = convertPortugueseCoordToWgs84(rx, ry, layerCrs);
          resolvedCrs = conv.crs;
          return conv.point;
        });
        polyCounter += 1;
        entities.push({
          id: handle ? `DXF-${handle}` : `DXF-POLY-${polyCounter}`,
          layer,
          verticesWgs84,
          detectedCrs: resolvedCrs,
          stripped3dZ,
        });
      }
      continue;
    }

    idx += 1;
  }

  return entities;
}

/**
 * Pure RFC 1321 MD5 implementation (zero Node-only imports so it runs identically in Web Workers and Node).
 * Used to mirror PostGIS `MD5(ST_AsBinary(ST_Normalize(geom_3763)))` for exact RGG duplicate elimination (`FS3-016`).
 */
export function md5HexPure(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const padLen = ((56 - ((utf8.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(utf8.length + 1 + padLen + 8);
  buf.set(utf8, 0);
  buf[utf8.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, bitLen >>> 0, true);
  dv.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  const k = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }
  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const rotl = (x: number, c: number) => ((x << c) | (x >>> (32 - c))) >>> 0;

  for (let offset = 0; offset < buf.length; offset += 64) {
    const m = new Uint32Array(16);
    for (let j = 0; j < 16; j++) {
      m[j] = dv.getUint32(offset + j * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + k[i] + m[g]) >>> 0;
      b = (b + rotl(sum, s[i])) >>> 0;
      a = temp;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0, true);
  outDv.setUint32(4, b0, true);
  outDv.setUint32(8, c0, true);
  outDv.setUint32(12, d0, true);
  return Array.from(out)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Computes an orientation- and start-vertex-invariant normalized MD5 digest of a polygon in `EPSG:3763`
 * (centimeter-snapped `0.01 m`), matching PostGIS `MD5(ST_AsBinary(ST_Normalize(geom_3763)))` semantics (`FS3-016`).
 */
export function computeNormalizedGeometryMd5Epsg3763(ringWgs84: LatLon[]): string {
  const pts = ringWgs84
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .map((p) => {
      const m = wgs84ToEpsg3763(p);
      return [Math.round(m.x * 100) / 100, Math.round(m.y * 100) / 100] as [number, number];
    });

  // Remove consecutive duplicate vertices + closing duplicate
  const deduped: Array<[number, number]> = [];
  for (const [x, y] of pts) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev[0] - x) < 0.015 && Math.abs(prev[1] - y) < 0.015) continue;
    deduped.push([x, y]);
  }
  if (deduped.length >= 3) {
    const first = deduped[0];
    const last = deduped[deduped.length - 1];
    if (Math.abs(first[0] - last[0]) < 0.015 && Math.abs(first[1] - last[1]) < 0.015) {
      deduped.pop();
    }
  }
  if (deduped.length < 3) {
    return md5HexPure('EMPTY_POLYGON_3763');
  }

  // Normalize winding to Counter-Clockwise (signedArea > 0)
  let signed2 = 0;
  for (let i = 0; i < deduped.length; i++) {
    const [x1, y1] = deduped[i];
    const [x2, y2] = deduped[(i + 1) % deduped.length];
    signed2 += x1 * y2 - x2 * y1;
  }
  const ccw = signed2 < 0 ? [...deduped].reverse() : deduped;

  // Rotate ring so lexicographically smallest (x, y) is always vertex 0
  let minIdx = 0;
  for (let i = 1; i < ccw.length; i++) {
    if (
      ccw[i][0] < ccw[minIdx][0] - 0.005 ||
      (Math.abs(ccw[i][0] - ccw[minIdx][0]) <= 0.005 && ccw[i][1] < ccw[minIdx][1])
    ) {
      minIdx = i;
    }
  }
  const canonical = [...ccw.slice(minIdx), ...ccw.slice(0, minIdx)];
  const wktCanonical = canonical.map(([x, y]) => `${x.toFixed(2)}:${y.toFixed(2)}`).join(';');
  return md5HexPure(`SRID=3763;RING(${wktCanonical})`);
}
