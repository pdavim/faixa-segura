import type { LatLon, ParcelRecord } from '../types/domain.ts';
import { isPgPoolConnected, queryPgParameterized } from '../server/db/pgPool.ts';

/**
 * FS3-011 — Native Mapbox Vector Tiles (.pbf) encoder & PostGIS ST_AsMVT service.
 * Implements Mapbox Vector Tile Specification v2.1 (Protocol Buffers wire format)
 * with zoom-adaptive Douglas-Peucker simplification and `ST_AsMVT` / `ST_AsMVTGeom`
 * delegation whenever PostGIS is connected.
 */

export const SUPPORTED_MVT_LAYERS = [
  'cadastre_dgt',
  'bupi_rgg',
  'eredes_aerial',
  'icnf_hazard',
  'municipal_parcels',
] as const;

export type SupportedMvtLayer = (typeof SUPPORTED_MVT_LAYERS)[number];

export function isSupportedMvtLayer(layer: string): layer is SupportedMvtLayer {
  return (SUPPORTED_MVT_LAYERS as readonly string[]).includes(layer);
}

export interface MvtFeatureInput {
  id: number;
  geometryType: 'POINT' | 'LINESTRING' | 'POLYGON';
  ringsWgs84: LatLon[][];
  properties: Record<string, string | number | boolean>;
}

export interface TileWebMercatorBBox {
  westLon: number;
  southLat: number;
  eastLon: number;
  northLat: number;
  minX3857: number;
  minY3857: number;
  maxX3857: number;
  maxY3857: number;
}

const ORIGIN_SHIFT_3857 = 20037508.342789244;
const MVT_EXTENT = 4096;

export function wgs84ToWebMercatorMeters(pt: LatLon): { x: number; y: number } {
  const x = (pt.lon * ORIGIN_SHIFT_3857) / 180.0;
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, pt.lat));
  const yRad = Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360.0));
  const y = (yRad * ORIGIN_SHIFT_3857) / Math.PI;
  return { x, y };
}

export function computeSlippyTileBounds(z: number, x: number, y: number): TileWebMercatorBBox {
  const n = Math.pow(2, z);
  const span3857 = (2 * ORIGIN_SHIFT_3857) / n;
  const minX3857 = -ORIGIN_SHIFT_3857 + x * span3857;
  const maxX3857 = minX3857 + span3857;
  const maxY3857 = ORIGIN_SHIFT_3857 - y * span3857;
  const minY3857 = maxY3857 - span3857;

  const tileToLon = (tx: number) => (tx / n) * 360.0 - 180.0;
  const tileToLat = (ty: number) => {
    const rad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
    return (rad * 180.0) / Math.PI;
  };

  return {
    westLon: tileToLon(x),
    eastLon: tileToLon(x + 1),
    northLat: tileToLat(y),
    southLat: tileToLat(y + 1),
    minX3857,
    minY3857,
    maxX3857,
    maxY3857,
  };
}

function encodeVarint(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v & 0x7f);
  return out;
}

function encodeZigZag32(n: number): number {
  const i = Math.trunc(n);
  return ((i << 1) ^ (i >> 31)) >>> 0;
}

function encodeLengthDelimitedField(fieldNum: number, payload: number[] | Uint8Array): number[] {
  const tag = (fieldNum << 3) | 2;
  const bytes = Array.isArray(payload) ? payload : Array.from(payload);
  return [...encodeVarint(tag), ...encodeVarint(bytes.length), ...bytes];
}

function encodeVarintField(fieldNum: number, value: number): number[] {
  const tag = (fieldNum << 3) | 0;
  return [...encodeVarint(tag), ...encodeVarint(value)];
}

function encodeStringField(fieldNum: number, str: string): number[] {
  const utf8 = new TextEncoder().encode(str);
  return encodeLengthDelimitedField(fieldNum, utf8);
}

function encodeDoubleField(fieldNum: number, num: number): number[] {
  const tag = (fieldNum << 3) | 1; // 64-bit wire type
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, num, true);
  return [...encodeVarint(tag), ...Array.from(new Uint8Array(buf))];
}

function encodeMvtValue(val: string | number | boolean): number[] {
  if (typeof val === 'string') {
    return encodeStringField(1, val);
  }
  if (typeof val === 'boolean') {
    return encodeVarintField(7, val ? 1 : 0);
  }
  if (Number.isInteger(val) && val >= 0 && val <= 0x7fffffff) {
    return encodeVarintField(5, val);
  }
  return encodeDoubleField(3, Number(val));
}

function perpendicularDistSq(
  pt: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) {
    const px = pt.x - a.x;
    const py = pt.y - a.y;
    return px * px + py * py;
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / (dx * dx + dy * dy)));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const ex = pt.x - projX;
  const ey = pt.y - projY;
  return ex * ex + ey * ey;
}

function simplifyTileCoords(
  pts: Array<{ x: number; y: number }>,
  toleranceUnits: number
): Array<{ x: number; y: number }> {
  if (toleranceUnits <= 0 || pts.length <= 4) return pts;
  const tolSq = toleranceUnits * toleranceUnits;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDistSq = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const dSq = perpendicularDistSq(pts[i], pts[first], pts[last]);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        index = i;
      }
    }
    if (maxDistSq > tolSq && index !== -1) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return pts.filter((_, idx) => keep[idx] === 1);
}

function projectToTileGrid(
  pt: LatLon,
  bounds: TileWebMercatorBBox
): { x: number; y: number } {
  const m = wgs84ToWebMercatorMeters(pt);
  const spanX = bounds.maxX3857 - bounds.minX3857 || 1;
  const spanY = bounds.maxY3857 - bounds.minY3857 || 1;
  const gx = Math.round(((m.x - bounds.minX3857) / spanX) * MVT_EXTENT);
  // MVT Y axis runs top-down from north (maxY3857 -> 0) to south (minY3857 -> 4096)
  const gy = Math.round(((bounds.maxY3857 - m.y) / spanY) * MVT_EXTENT);
  return {
    x: Math.max(-256, Math.min(MVT_EXTENT + 256, gx)),
    y: Math.max(-256, Math.min(MVT_EXTENT + 256, gy)),
  };
}

function encodeGeometryCommands(
  geometryType: MvtFeatureInput['geometryType'],
  ringsWgs84: LatLon[][],
  bounds: TileWebMercatorBBox,
  zoom: number
): number[] {
  const simplifyUnits = zoom >= 17 ? 0 : zoom >= 15 ? 2 : zoom >= 13 ? 6 : 14;
  const cmds: number[] = [];
  let cursorX = 0;
  let cursorY = 0;

  if (geometryType === 'POINT') {
    const pts = ringsWgs84.flat();
    if (pts.length === 0) return [];
    // CommandInteger: id=1 (MoveTo), count=pts.length
    cmds.push((1 & 0x7) | (pts.length << 3));
    for (const p of pts) {
      const g = projectToTileGrid(p, bounds);
      cmds.push(encodeZigZag32(g.x - cursorX), encodeZigZag32(g.y - cursorY));
      cursorX = g.x;
      cursorY = g.y;
    }
    return cmds;
  }

  for (const ring of ringsWgs84) {
    if (ring.length < (geometryType === 'POLYGON' ? 3 : 2)) continue;
    const rawProjected = ring.map((p) => projectToTileGrid(p, bounds));
    const simplified = simplifyTileCoords(rawProjected, simplifyUnits);
    // Deduplicate consecutive identical integer grid points
    const deduped: Array<{ x: number; y: number }> = [];
    for (const pt of simplified) {
      const prev = deduped[deduped.length - 1];
      if (!prev || prev.x !== pt.x || prev.y !== pt.y) {
        deduped.push(pt);
      }
    }
    if (
      geometryType === 'POLYGON' &&
      deduped.length >= 2 &&
      deduped[0].x === deduped[deduped.length - 1].x &&
      deduped[0].y === deduped[deduped.length - 1].y
    ) {
      deduped.pop();
    }
    const minVertices = geometryType === 'POLYGON' ? 3 : 2;
    if (deduped.length < minVertices) continue;

    // MoveTo(1)
    cmds.push((1 & 0x7) | (1 << 3));
    cmds.push(
      encodeZigZag32(deduped[0].x - cursorX),
      encodeZigZag32(deduped[0].y - cursorY)
    );
    cursorX = deduped[0].x;
    cursorY = deduped[0].y;

    // LineTo(n - 1)
    const lineCount = deduped.length - 1;
    cmds.push((2 & 0x7) | (lineCount << 3));
    for (let i = 1; i < deduped.length; i++) {
      const dx = deduped[i].x - cursorX;
      const dy = deduped[i].y - cursorY;
      cmds.push(encodeZigZag32(dx), encodeZigZag32(dy));
      cursorX = deduped[i].x;
      cursorY = deduped[i].y;
    }

    if (geometryType === 'POLYGON') {
      // ClosePath(1): id=7, count=1 -> 15
      cmds.push((7 & 0x7) | (1 << 3));
    }
  }

  return cmds;
}

/**
 * Encodes a single MVT v2.1 layer into a binary `.pbf` Uint8Array.
 */
export function encodeMapboxVectorTilePbf(params: {
  layerName: string;
  z: number;
  x: number;
  y: number;
  features: MvtFeatureInput[];
}): Uint8Array {
  const bounds = computeSlippyTileBounds(params.z, params.x, params.y);
  const keyIndex = new Map<string, number>();
  const keysList: string[] = [];
  const valIndex = new Map<string, number>();
  const valsEncodedList: number[][] = [];
  const encodedFeatures: number[][] = [];

  for (const feat of params.features) {
    const geomCmds = encodeGeometryCommands(
      feat.geometryType,
      feat.ringsWgs84,
      bounds,
      params.z
    );
    if (geomCmds.length === 0) continue;

    const tags: number[] = [];
    for (const [k, rawVal] of Object.entries(feat.properties)) {
      if (rawVal === undefined || rawVal === null) continue;
      let kIdx = keyIndex.get(k);
      if (kIdx === undefined) {
        kIdx = keysList.length;
        keyIndex.set(k, kIdx);
        keysList.push(k);
      }
      const valCacheKey = `${typeof rawVal}:${String(rawVal)}`;
      let vIdx = valIndex.get(valCacheKey);
      if (vIdx === undefined) {
        vIdx = valsEncodedList.length;
        valIndex.set(valCacheKey, vIdx);
        valsEncodedList.push(encodeMvtValue(rawVal));
      }
      tags.push(kIdx, vIdx);
    }

    const packedTags = tags.flatMap((t) => encodeVarint(t));
    const packedGeom = geomCmds.flatMap((g) => encodeVarint(g));
    const geomTypeEnum =
      feat.geometryType === 'POINT' ? 1 : feat.geometryType === 'LINESTRING' ? 2 : 3;

    const featureBytes = [
      ...encodeVarintField(1, Math.max(1, feat.id)),
      ...(packedTags.length > 0 ? encodeLengthDelimitedField(2, packedTags) : []),
      ...encodeVarintField(3, geomTypeEnum),
      ...encodeLengthDelimitedField(4, packedGeom),
    ];
    encodedFeatures.push(featureBytes);
  }

  // Layer message (Tile.layers = field 3):
  // version (field 15 = 2), name (field 1), features (field 2), keys (field 3), values (field 4), extent (field 5 = 4096)
  const layerPayload: number[] = [
    ...encodeVarintField(15, 2),
    ...encodeStringField(1, params.layerName),
  ];
  for (const fb of encodedFeatures) {
    layerPayload.push(...encodeLengthDelimitedField(2, fb));
  }
  for (const k of keysList) {
    layerPayload.push(...encodeStringField(3, k));
  }
  for (const vb of valsEncodedList) {
    layerPayload.push(...encodeLengthDelimitedField(4, vb));
  }
  layerPayload.push(...encodeVarintField(5, MVT_EXTENT));

  const tileBytes = encodeLengthDelimitedField(3, layerPayload);
  return new Uint8Array(tileBytes);
}

/**
 * Lightweight MVT v2.1 binary inspector used by unit tests & health diagnostics
 * to verify valid Protobuf framing, layer name, MVT v2 version=2, extent=4096, and feature count.
 */
export function inspectMvtTilePbf(pbf: Uint8Array): {
  validProtobuf: boolean;
  byteLength: number;
  layerNames: string[];
  featureCount: number;
  extent: number;
  version: number;
} {
  if (!pbf || pbf.byteLength === 0) {
    return {
      validProtobuf: true,
      byteLength: 0,
      layerNames: [],
      featureCount: 0,
      extent: MVT_EXTENT,
      version: 2,
    };
  }

  const readVarint = (buf: Uint8Array, pos: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let idx = pos;
    while (idx < buf.length) {
      const b = buf[idx++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return [result >>> 0, idx];
      shift += 7;
      if (shift > 35) throw new Error('Varint overflow');
    }
    throw new Error('Unexpected EOF in varint');
  };

  try {
    const layerNames: string[] = [];
    let featureCount = 0;
    let extent = 4096;
    let version = 2;
    let offset = 0;

    while (offset < pbf.length) {
      const [tag, next] = readVarint(pbf, offset);
      offset = next;
      const fieldNo = tag >>> 3;
      const wireType = tag & 0x7;

      if (wireType === 2) {
        const [len, dataStart] = readVarint(pbf, offset);
        const dataEnd = dataStart + len;
        if (dataEnd > pbf.length) return { validProtobuf: false, byteLength: pbf.byteLength, layerNames: [], featureCount: 0, extent: 0, version: 0 };
        if (fieldNo === 3) {
          // Parse Layer submessage
          let lPos = dataStart;
          while (lPos < dataEnd) {
            const [lTag, lNext] = readVarint(pbf, lPos);
            lPos = lNext;
            const lField = lTag >>> 3;
            const lWire = lTag & 0x7;
            if (lWire === 0) {
              const [val, vEnd] = readVarint(pbf, lPos);
              lPos = vEnd;
              if (lField === 5) extent = val;
              if (lField === 15) version = val;
            } else if (lWire === 2) {
              const [subLen, subStart] = readVarint(pbf, lPos);
              lPos = subStart + subLen;
              if (lField === 1) {
                layerNames.push(new TextDecoder().decode(pbf.subarray(subStart, lPos)));
              } else if (lField === 2) {
                featureCount++;
              }
            } else if (lWire === 1) {
              lPos += 8;
            } else if (lWire === 5) {
              lPos += 4;
            } else {
              break;
            }
          }
        }
        offset = dataEnd;
      } else if (wireType === 0) {
        const [, vEnd] = readVarint(pbf, offset);
        offset = vEnd;
      } else if (wireType === 1) {
        offset += 8;
      } else if (wireType === 5) {
        offset += 4;
      } else {
        return { validProtobuf: false, byteLength: pbf.byteLength, layerNames: [], featureCount: 0, extent: 0, version: 0 };
      }
    }

    return {
      validProtobuf: true,
      byteLength: pbf.byteLength,
      layerNames,
      featureCount,
      extent,
      version,
    };
  } catch {
    return {
      validProtobuf: false,
      byteLength: pbf.byteLength,
      layerNames: [],
      featureCount: 0,
      extent: 0,
      version: 0,
    };
  }
}

function bboxIntersectsParcel(bounds: TileWebMercatorBBox, vertices: LatLon[]): boolean {
  if (vertices.length === 0) return false;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const v of vertices) {
    if (v.lat < minLat) minLat = v.lat;
    if (v.lat > maxLat) maxLat = v.lat;
    if (v.lon < minLon) minLon = v.lon;
    if (v.lon > maxLon) maxLon = v.lon;
  }
  return !(
    maxLon < bounds.westLon ||
    minLon > bounds.eastLon ||
    maxLat < bounds.southLat ||
    minLat > bounds.northLat
  );
}

/**
 * Generates a binary Mapbox Vector Tile (.pbf) for `/api/v1/tiles/:layer/:z/:x/:y.pbf`.
 * Delegates to PostGIS `faixasegura.generate_layer_mvt_pbf` (`ST_AsMVT` + `ST_AsMVTGeom`)
 * when connected, and falls back seamlessly to native MVT v2.1 encoding from active parcels.
 */
export async function generateVectorTilePbf(params: {
  layer: SupportedMvtLayer;
  z: number;
  x: number;
  y: number;
  dico?: string | null;
  parcels?: ParcelRecord[];
}): Promise<{
  pbf: Uint8Array;
  engine: 'POSTGIS_ST_ASMVT' | 'NATIVE_MVT_V2_ENCODER';
  featureCount: number;
}> {
  if (isPgPoolConnected()) {
    try {
      const pgRes = await queryPgParameterized<{ mvt: Buffer | Uint8Array | null }>(
        'SELECT faixasegura.generate_layer_mvt_pbf($1, $2, $3, $4, $5) AS mvt',
        [params.layer, params.z, params.x, params.y, params.dico ?? null]
      );
      const raw = pgRes?.rows?.[0]?.mvt;
      if (raw && raw.byteLength > 0) {
        const bytes = new Uint8Array(raw);
        const inspected = inspectMvtTilePbf(bytes);
        return {
          pbf: bytes,
          engine: 'POSTGIS_ST_ASMVT',
          featureCount: inspected.featureCount,
        };
      }
    } catch {
      // Fall through to native MVT v2.1 encoder
    }
  }

  const bounds = computeSlippyTileBounds(params.z, params.x, params.y);
  const parcels = (params.parcels ?? []).filter((p) =>
    params.dico ? p.dico === params.dico : true
  );
  const features: MvtFeatureInput[] = [];
  let seq = 1;

  for (const parcel of parcels) {
    const ring =
      parcel.vertices.length >= 3 ? parcel.vertices : parcel.spatial.polygons.parcel;
    if (!bboxIntersectsParcel(bounds, ring)) continue;

    if (
      params.layer === 'municipal_parcels' ||
      params.layer === 'cadastre_dgt' ||
      params.layer === 'bupi_rgg'
    ) {
      features.push({
        id: seq++,
        geometryType: 'POLYGON',
        ringsWgs84: [ring],
        properties: {
          parcel_id: parcel.id,
          label: parcel.label,
          bupi_rgg_id: parcel.bupiRggId,
          municipality: parcel.municipality,
          dico: parcel.dico,
          compliance_status: parcel.cvAnalysis ? 'ANALYZED' : 'MONITORED',
          clean_area_m2: Math.round(parcel.spatial.mandatoryCleanAreaM2),
          layer_source: params.layer,
        },
      });
    } else if (params.layer === 'eredes_aerial') {
      const eredesLines = (parcel.vectorContext?.powerLines ?? []).filter(
        (pl) => pl.placement !== 'UNDERGROUND' && pl.lineWgs84.length >= 2
      );
      for (const pl of eredesLines) {
        features.push({
          id: seq++,
          geometryType: 'LINESTRING',
          ringsWgs84: [pl.lineWgs84],
          properties: {
            line_id: pl.id,
            voltage_class: pl.voltageClass,
            corridor_width_m: pl.corridorWidthM,
            parcel_id: parcel.id,
          },
        });
      }
    } else if (params.layer === 'icnf_hazard') {
      const roads = parcel.vectorContext?.roads ?? [];
      for (const rd of roads) {
        if (rd.lineWgs84.length >= 2) {
          features.push({
            id: seq++,
            geometryType: 'LINESTRING',
            ringsWgs84: [rd.lineWgs84],
            properties: {
              road_id: rd.id,
              corridor_width_m: rd.corridorWidthM,
              parcel_id: parcel.id,
            },
          });
        }
      }
    }
  }

  const pbf = encodeMapboxVectorTilePbf({
    layerName: params.layer,
    z: params.z,
    x: params.x,
    y: params.y,
    features,
  });

  return {
    pbf,
    engine: 'NATIVE_MVT_V2_ENCODER',
    featureCount: features.length,
  };
}
