import { unzipSync } from 'fflate';
import polygonClipping from 'polygon-clipping';
import type { LatLon, LatLonMultiPolygon } from '../types/domain.ts';
import { computePolygonMetrics3763 } from './spatialEngine.ts';
import {
  computeNormalizedGeometryMd5Epsg3763,
  convertPortugueseCoordToWgs84,
  detectPortugueseCrsFromText,
  parseMetricDxfPolygons,
  wgs84ToEpsg3763,
  type SupportedPortugueseCrs,
} from './ptProjections.ts';

export { detectPortugueseCrsFromText, computeNormalizedGeometryMd5Epsg3763 };
export type { SupportedPortugueseCrs };

export interface BupiParsedPolygonResult {
  verticesWgs84: LatLon[];
  multiPolygonRingsWgs84: LatLonMultiPolygon;
  detectedCrs: SupportedPortugueseCrs;
  sourceFormat: 'GEOJSON' | 'KML' | 'KMZ' | 'GML' | 'SHAPEFILE' | 'DXF' | 'ZIP_ARCHIVE';
  stripped3dZ: boolean;
  geometryNormalizedMd5?: string;
  bupiRggCode?: string;
  matrixArticle?: string;
  parish?: string;
  municipality?: string;
  warningsPt: string[];
}

export interface RggNeighborOverlapDetail {
  neighborId: string;
  overlapAreaM2: number;
  overlapPct: number;
}

export interface RggParcelOverlapReport {
  parcelAreaM2: number;
  totalOverlapAreaM2: number;
  maxOverlapPct: number;
  hasRggBoundaryConflict: boolean;
  overlappingNeighbors: RggNeighborOverlapDetail[];
}

export interface MultiParcelArchiveCandidate {
  id: string;
  label: string;
  bupiRggCode?: string;
  matrixArticle?: string;
  parish?: string;
  municipality?: string;
  verticesWgs84: LatLon[];
  areaM2: number;
  detectedCrs: SupportedPortugueseCrs;
  geometryNormalizedMd5: string;
  hasRggBoundaryConflict: boolean;
  overlapAreaM2: number;
  overlapPct: number;
}

export interface MultiParcelArchiveParseResult {
  sourceFormat: BupiParsedPolygonResult['sourceFormat'];
  detectedCrs: SupportedPortugueseCrs;
  parcels: MultiParcelArchiveCandidate[];
  exactDuplicatesRemovedCount: number;
  warningsPt: string[];
}

const MAX_DECOMPRESSED_ZIP_BYTES = 20 * 1024 * 1024; // 20 MB zip-bomb safety ceiling
export const RGG_CONFLICT_OVERLAP_THRESHOLD_PCT = 2.0; // > 2% parcel area triggers litigious boundary flag (FS3-016)

function cleanVertexRing(points: LatLon[]): LatLon[] {
  const deduped: LatLon[] = [];
  for (const pt of points) {
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) continue;
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.lat - pt.lat) < 1e-7 && Math.abs(prev.lon - pt.lon) < 1e-7) {
      continue;
    }
    deduped.push(pt);
  }
  if (deduped.length >= 3) {
    const first = deduped[0];
    const last = deduped[deduped.length - 1];
    if (Math.abs(first.lat - last.lat) < 1e-7 && Math.abs(first.lon - last.lon) < 1e-7) {
      deduped.pop();
    }
  }
  return deduped;
}

function signedGeographicAreaLonLat(ring: LatLon[]): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.lon * b.lat - b.lon * a.lat;
  }
  return sum / 2;
}

/**
 * Normalizes polygon ring orientation per RFC 7946 §3.1.6 (FS2-017):
 * - Exterior ring (`isHole = false`): Counter-Clockwise (`signedArea > 0`)
 * - Interior hole ring (`isHole = true`): Clockwise (`signedArea < 0`)
 */
export function normalizeRingWindingWgs84(ring: LatLon[], isHole = false): LatLon[] {
  const clean = cleanVertexRing(ring);
  if (clean.length < 3) return clean;
  const signed = signedGeographicAreaLonLat(clean);
  if (!isHole && signed < 0) {
    return [clean[0], ...clean.slice(1).reverse()];
  }
  if (isHole && signed > 0) {
    return [clean[0], ...clean.slice(1).reverse()];
  }
  return clean;
}

function ringToClosed3763PairRing(ringWgs84: LatLon[]): polygonClipping.Ring | null {
  const clean = cleanVertexRing(ringWgs84);
  if (clean.length < 3) return null;
  const coords: polygonClipping.Ring = clean.map((p) => {
    const m = wgs84ToEpsg3763(p);
    return [m.x, m.y];
  });
  coords.push([coords[0][0], coords[0][1]]);
  return coords;
}

function multiPolygonArea3763(mp: polygonClipping.MultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    for (let r = 0; r < poly.length; r++) {
      const ring = poly[r];
      let sum = 0;
      for (let i = 0; i + 1 < ring.length; i++) {
        sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
      }
      const ringArea = Math.abs(sum) / 2;
      total += r === 0 ? ringArea : -ringArea;
    }
  }
  return Math.max(0, total);
}

/**
 * Computes exact EPSG:3763 intersection area (`overlap_area_m2`) between a candidate RGG polygon
 * and neighboring polygons (`FS3-016` — 752,069 partial BUPi RGG overlap cases).
 * Flags `hasRggBoundaryConflict: true` when overlap exceeds `2%` of the candidate parcel's area
 * (ignoring exact identical duplicates handled separately by normalized MD5 deduplication).
 */
export function computeRggParcelOverlapReport(
  candidateVerticesWgs84: LatLon[],
  neighbors: Array<{ id: string; verticesWgs84: LatLon[] }>
): RggParcelOverlapReport {
  const parcelAreaM2 = computePolygonMetrics3763(candidateVerticesWgs84).areaM2;
  const candRing = ringToClosed3763PairRing(candidateVerticesWgs84);
  if (!candRing || parcelAreaM2 <= 0.1) {
    return {
      parcelAreaM2: 0,
      totalOverlapAreaM2: 0,
      maxOverlapPct: 0,
      hasRggBoundaryConflict: false,
      overlappingNeighbors: [],
    };
  }

  const candMd5 = computeNormalizedGeometryMd5Epsg3763(candidateVerticesWgs84);
  const overlappingNeighbors: RggNeighborOverlapDetail[] = [];
  let totalOverlapAreaM2 = 0;
  let maxOverlapPct = 0;

  for (const neighbor of neighbors) {
    if (computeNormalizedGeometryMd5Epsg3763(neighbor.verticesWgs84) === candMd5) {
      // Exact duplicate (60,116 BUPi cases) — deduplicated upstream rather than treated as partial overlap
      continue;
    }
    const nRing = ringToClosed3763PairRing(neighbor.verticesWgs84);
    if (!nRing) continue;
    try {
      const inter = polygonClipping.intersection([candRing], [nRing]);
      const overlapAreaM2 = Number(multiPolygonArea3763(inter).toFixed(2));
      if (overlapAreaM2 <= 0.05) continue;
      const overlapPct = Number(((overlapAreaM2 / parcelAreaM2) * 100).toFixed(2));
      totalOverlapAreaM2 = Number((totalOverlapAreaM2 + overlapAreaM2).toFixed(2));
      if (overlapPct > maxOverlapPct) maxOverlapPct = overlapPct;
      overlappingNeighbors.push({
        neighborId: neighbor.id,
        overlapAreaM2,
        overlapPct,
      });
    } catch {
      // Skip degenerate self-intersecting ring
    }
  }

  return {
    parcelAreaM2: Number(parcelAreaM2.toFixed(2)),
    totalOverlapAreaM2,
    maxOverlapPct,
    hasRggBoundaryConflict: maxOverlapPct > RGG_CONFLICT_OVERLAP_THRESHOLD_PCT,
    overlappingNeighbors,
  };
}

/**
 * Deduplicates exact repeated BUPi RGG polygons (`FS3-016` — 60,116 identical geometry cases)
 * using `computeNormalizedGeometryMd5Epsg3763`.
 */
export function deduplicateBupiPolygonsByNormalizedMd5<
  T extends { verticesWgs84: LatLon[]; geometryNormalizedMd5?: string },
>(items: T[]): { unique: Array<T & { geometryNormalizedMd5: string }>; exactDuplicatesRemovedCount: number } {
  const seen = new Set<string>();
  const unique: Array<T & { geometryNormalizedMd5: string }> = [];
  let exactDuplicatesRemovedCount = 0;

  for (const item of items) {
    const md5 = item.geometryNormalizedMd5 || computeNormalizedGeometryMd5Epsg3763(item.verticesWgs84);
    if (seen.has(md5)) {
      exactDuplicatesRemovedCount += 1;
      continue;
    }
    seen.add(md5);
    unique.push({ ...item, geometryNormalizedMd5: md5 });
  }

  return { unique, exactDuplicatesRemovedCount };
}

function pickPrimaryVerticesFromMultiPolygon(mp: LatLonMultiPolygon): LatLon[] {
  let bestRing: LatLon[] = [];
  let bestArea = -1;
  for (const poly of mp) {
    const ext = poly[0];
    if (!ext || ext.length < 3) continue;
    const area = computePolygonMetrics3763(ext).areaM2;
    if (area > bestArea) {
      bestArea = area;
      bestRing = ext;
    }
  }
  return bestRing;
}

function parseGeoJsonContent(rawText: string): BupiParsedPolygonResult {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  const crsHint = detectPortugueseCrsFromText(JSON.stringify(parsed.crs ?? ''));

  const geometries: Array<{ geom: Record<string, unknown>; props: Record<string, unknown> }> = [];
  if (parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    for (const f of parsed.features) {
      const feat = f as Record<string, unknown>;
      if (feat?.geometry && typeof feat.geometry === 'object') {
        geometries.push({
          geom: feat.geometry as Record<string, unknown>,
          props: (feat.properties as Record<string, unknown>) ?? {},
        });
      }
    }
  } else if (parsed.type === 'Feature' && parsed.geometry) {
    geometries.push({
      geom: parsed.geometry as Record<string, unknown>,
      props: (parsed.properties as Record<string, unknown>) ?? {},
    });
  } else if (parsed.type === 'Polygon' || parsed.type === 'MultiPolygon') {
    geometries.push({ geom: parsed, props: {} });
  }

  if (geometries.length === 0) {
    throw new Error('O ficheiro GeoJSON não contém nenhuma geometria Polygon ou MultiPolygon válida.');
  }

  let detectedCrs: SupportedPortugueseCrs = crsHint ?? 'EPSG:4326';
  let stripped3dZ = false;
  const multiPolygonRingsWgs84: LatLonMultiPolygon = [];
  const props = geometries[0].props;

  const convertRawPolyRings = (rawRings: unknown[]) => {
    const polyOut: LatLon[][] = [];
    rawRings.forEach((rawRing, ringIdx) => {
      if (!Array.isArray(rawRing)) return;
      const pts: LatLon[] = [];
      for (const coord of rawRing) {
        if (!Array.isArray(coord) || coord.length < 2) continue;
        if (coord.length >= 3 && Number.isFinite(Number(coord[2]))) {
          stripped3dZ = true;
        }
        const { point, crs } = convertPortugueseCoordToWgs84(
          Number(coord[0]),
          Number(coord[1]),
          crsHint
        );
        if (crs !== 'EPSG:4326') detectedCrs = crs;
        pts.push(point);
      }
      const oriented = normalizeRingWindingWgs84(pts, ringIdx > 0);
      if (oriented.length >= 3) {
        polyOut.push(oriented);
      }
    });
    if (polyOut.length > 0) {
      multiPolygonRingsWgs84.push(polyOut);
    }
  };

  for (const { geom } of geometries) {
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      convertRawPolyRings(geom.coordinates);
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) {
        if (Array.isArray(poly)) convertRawPolyRings(poly);
      }
    }
  }

  const verticesWgs84 = pickPrimaryVerticesFromMultiPolygon(multiPolygonRingsWgs84);
  if (verticesWgs84.length < 3) {
    throw new Error('Polígono BUPi inválido: são necessários pelo menos 3 vértices distintos.');
  }

  const rggCandidate =
    props.bupiRggId ??
    props.numeroProcesso ??
    props.rgg ??
    props.NIC ??
    props.nip ??
    props.id_bupi ??
    props.name;
  const matrixCandidate =
    props.artigoMatricial ?? props.matriz ?? props.matrixArticle ?? props.artigo;
  const warningsPt: string[] = [];
  if (detectedCrs !== 'EPSG:4326') {
    warningsPt.push(`Coordenadas ${detectedCrs} convertidas automaticamente (parâmetros DGT) para WGS84.`);
  }
  if (stripped3dZ) {
    warningsPt.push('Coordenadas 3D (Z/M) normalizadas para topologia plana 2D.');
  }
  if (multiPolygonRingsWgs84.length > 1) {
    warningsPt.push(`MultiPolygon com ${multiPolygonRingsWgs84.length} partes preservado integralmente.`);
  }

  return {
    verticesWgs84,
    multiPolygonRingsWgs84,
    detectedCrs,
    sourceFormat: 'GEOJSON',
    stripped3dZ,
    geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(verticesWgs84),
    bupiRggCode: typeof rggCandidate === 'string' ? rggCandidate.trim() : undefined,
    matrixArticle: typeof matrixCandidate === 'string' ? matrixCandidate.trim() : undefined,
    parish: typeof props.freguesia === 'string' ? props.freguesia.trim() : undefined,
    municipality: typeof props.concelho === 'string' ? props.concelho.trim() : undefined,
    warningsPt,
  };
}

function parseKmlOrGmlContent(
  rawXml: string,
  formatHint: 'KML' | 'KMZ' | 'GML'
): BupiParsedPolygonResult {
  const crsHint =
    detectPortugueseCrsFromText(rawXml) ??
    (/ETRS89/i.test(rawXml) && !/CRS84|4326/i.test(rawXml) ? 'EPSG:3763' : null);

  // 1. KML / KMZ: support multiple <Polygon> / <coordinates> blocks + strip altitude Z
  const kmlCoordBlocks = Array.from(
    rawXml.matchAll(/<coordinates[^>]*>([\s\S]*?)<\/coordinates>/gi)
  );
  if (kmlCoordBlocks.length > 0) {
    let detectedCrs: SupportedPortugueseCrs = crsHint ?? 'EPSG:4326';
    let stripped3dZ = false;
    const multiPolygonRingsWgs84: LatLonMultiPolygon = [];

    for (const match of kmlCoordBlocks) {
      const tuples = (match[1] ?? '')
        .trim()
        .split(/\s+/)
        .map((token) => token.split(',').map(Number))
        .filter((arr) => arr.length >= 2 && Number.isFinite(arr[0]) && Number.isFinite(arr[1]));
      if (tuples.length < 3) continue;

      const pts = tuples.map((tuple) => {
        if (tuple.length >= 3 && Number.isFinite(tuple[2])) {
          stripped3dZ = true;
        }
        const res = convertPortugueseCoordToWgs84(tuple[0], tuple[1], crsHint);
        if (res.crs !== 'EPSG:4326') detectedCrs = res.crs;
        return res.point;
      });
      const oriented = normalizeRingWindingWgs84(pts, false);
      if (oriented.length >= 3) {
        multiPolygonRingsWgs84.push([oriented]);
      }
    }

    const verticesWgs84 = pickPrimaryVerticesFromMultiPolygon(multiPolygonRingsWgs84);
    if (verticesWgs84.length >= 3) {
      const nameMatch = rawXml.match(/<name>([^<]+)<\/name>/i);
      const warningsPt: string[] = [];
      if (stripped3dZ) {
        warningsPt.push('Altitude 3D KML/KMZ removida (ST_Force2D).');
      }
      return {
        verticesWgs84,
        multiPolygonRingsWgs84,
        detectedCrs,
        sourceFormat: formatHint === 'KMZ' ? 'KMZ' : 'KML',
        stripped3dZ,
        geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(verticesWgs84),
        bupiRggCode: nameMatch?.[1]?.trim(),
        warningsPt,
      };
    }
  }

  // 2. INSPIRE Cadastral GML: support multiple <gml:posList srsDimension="2|3"> across MultiSurface / PolygonPatch
  const posListMatches = Array.from(
    rawXml.matchAll(/<(?:[a-z0-9_]+:)?posList([^>]*)>([\s\S]*?)<\/(?:[a-z0-9_]+:)?posList>/gi)
  );
  if (posListMatches.length > 0) {
    let detectedCrs: SupportedPortugueseCrs = crsHint ?? 'EPSG:4326';
    let stripped3dZ = false;
    const multiPolygonRingsWgs84: LatLonMultiPolygon = [];

    for (const match of posListMatches) {
      const attrs = match[1] ?? '';
      const dimMatch = attrs.match(/srsDimension\s*=\s*["'](\d+)["']/i);
      const stride = dimMatch ? Math.max(2, Number(dimMatch[1])) : 2;
      if (stride >= 3) stripped3dZ = true;
      const localCrs = detectPortugueseCrsFromText(attrs) ?? crsHint;

      const nums = (match[2] ?? '')
        .trim()
        .split(/\s+/)
        .map(Number)
        .filter(Number.isFinite);

      const pts: LatLon[] = [];
      for (let i = 0; i + 1 < nums.length; i += stride) {
        const res = convertPortugueseCoordToWgs84(nums[i], nums[i + 1], localCrs);
        if (res.crs !== 'EPSG:4326') detectedCrs = res.crs;
        pts.push(res.point);
      }
      const oriented = normalizeRingWindingWgs84(pts, false);
      if (oriented.length >= 3) {
        multiPolygonRingsWgs84.push([oriented]);
      }
    }

    const verticesWgs84 = pickPrimaryVerticesFromMultiPolygon(multiPolygonRingsWgs84);
    if (verticesWgs84.length >= 3) {
      const inspireRefMatch = rawXml.match(
        /<(?:[a-z0-9_]+:)?(?:nationalCadastralReference|label)>([^<]+)<\/(?:[a-z0-9_]+:)?(?:nationalCadastralReference|label)>/i
      );
      const warningsPt: string[] = [];
      if (detectedCrs !== 'EPSG:4326') {
        warningsPt.push(`Geometria GML INSPIRE/BUPi (${detectedCrs}) reprojetada para WGS84.`);
      }
      if (stripped3dZ) {
        warningsPt.push('Terceira dimensão GML (srsDimension=3) convertida para 2D.');
      }
      return {
        verticesWgs84,
        multiPolygonRingsWgs84,
        detectedCrs,
        sourceFormat: 'GML',
        stripped3dZ,
        geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(verticesWgs84),
        bupiRggCode: inspireRefMatch?.[1]?.trim(),
        warningsPt,
      };
    }
  }

  throw new Error('Não foi possível extrair coordenadas válidas do ficheiro KML/KMZ/GML BUPi.');
}

function parseDxfContent(rawDxfText: string): BupiParsedPolygonResult {
  const entities = parseMetricDxfPolygons(rawDxfText);
  if (entities.length === 0) {
    throw new Error('O ficheiro CAD .dxf não contém nenhuma polilinha fechada (LWPOLYLINE / POLYLINE) com >= 3 vértices.');
  }
  const multiPolygonRingsWgs84: LatLonMultiPolygon = [];
  let stripped3dZ = false;
  let detectedCrs: SupportedPortugueseCrs = entities[0].detectedCrs;
  for (const ent of entities) {
    if (ent.stripped3dZ) stripped3dZ = true;
    if (ent.detectedCrs !== 'EPSG:4326') detectedCrs = ent.detectedCrs;
    const oriented = normalizeRingWindingWgs84(ent.verticesWgs84, false);
    if (oriented.length >= 3) {
      multiPolygonRingsWgs84.push([oriented]);
    }
  }
  const verticesWgs84 = pickPrimaryVerticesFromMultiPolygon(multiPolygonRingsWgs84);
  if (verticesWgs84.length < 3) {
    throw new Error('Polígono .dxf inválido: menos de 3 vértices distintos.');
  }
  const warningsPt = [
    `Levantamento CAD .dxf (${detectedCrs} -> WGS84) importado com ${multiPolygonRingsWgs84.length} prédio(s).`,
  ];
  if (stripped3dZ) {
    warningsPt.push('Cotas altimétricas 3D do .dxf projetadas em 2D.');
  }
  return {
    verticesWgs84,
    multiPolygonRingsWgs84,
    detectedCrs,
    sourceFormat: 'DXF',
    stripped3dZ,
    geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(verticesWgs84),
    bupiRggCode: entities[0].id,
    warningsPt,
  };
}

/**
 * Parses dBASE III (`.dbf`) attribute records for ESRI Shapefile metadata (`NIPC`, `RGG`, `ARTIGO`, `CONCELHO`, `FREGUESIA`).
 */
function parseDbfAllRecordsAttributes(dbfBytes?: Uint8Array): Array<Record<string, string>> {
  if (!dbfBytes || dbfBytes.byteLength < 34) return [];
  const view = new DataView(dbfBytes.buffer, dbfBytes.byteOffset, dbfBytes.byteLength);
  const numRecords = view.getUint32(4, true);
  const headerBytes = view.getUint16(8, true);
  const recordBytes = view.getUint16(10, true);
  if (numRecords < 1 || headerBytes < 33 || headerBytes + recordBytes > dbfBytes.byteLength) {
    return [];
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const fields: Array<{ name: string; length: number }> = [];
  let offset = 32;
  while (offset + 32 <= headerBytes && dbfBytes[offset] !== 0x0d) {
    const rawName = decoder
      .decode(dbfBytes.subarray(offset, offset + 11))
      .replace(/\0+$/g, '')
      .trim();
    const fieldLen = dbfBytes[offset + 16];
    if (rawName && fieldLen > 0) {
      fields.push({ name: rawName, length: fieldLen });
    }
    offset += 32;
  }

  const records: Array<Record<string, string>> = [];
  for (let r = 0; r < numRecords; r++) {
    const recBase = headerBytes + r * recordBytes;
    if (recBase + recordBytes > dbfBytes.byteLength) break;
    if (dbfBytes[recBase] === 0x2a) {
      records.push({});
      continue;
    }
    const attrs: Record<string, string> = {};
    let recPos = recBase + 1;
    for (const field of fields) {
      if (recPos + field.length > recBase + recordBytes) break;
      const val = decoder.decode(dbfBytes.subarray(recPos, recPos + field.length)).trim();
      if (val) {
        attrs[field.name.toUpperCase()] = val;
      }
      recPos += field.length;
    }
    records.push(attrs);
  }
  return records;
}

/**
 * Binary ESRI Shapefile (`.shp` + `.dbf` + `.prj`) parser supporting Polygon (`5`), PolygonZ (`15`), and PolygonM (`25`).
 */
export function parseShapefileComponents(params: {
  shpBytes: Uint8Array;
  dbfBytes?: Uint8Array;
  prjText?: string;
}): BupiParsedPolygonResult {
  const { shpBytes, dbfBytes, prjText } = params;
  if (shpBytes.byteLength < 100) {
    throw new Error('Ficheiro .shp corrompido ou truncado (< 100 bytes).');
  }
  const view = new DataView(shpBytes.buffer, shpBytes.byteOffset, shpBytes.byteLength);
  const fileCode = view.getInt32(0, false); // Big-endian 9994
  if (fileCode !== 9994) {
    throw new Error('Assinatura binária ESRI Shapefile inválida (esperado 9994).');
  }

  const crsHint = detectPortugueseCrsFromText(prjText);
  let detectedCrs: SupportedPortugueseCrs = crsHint ?? 'EPSG:4326';
  let stripped3dZ = false;
  const multiPolygonRingsWgs84: LatLonMultiPolygon = [];

  let offset = 100;
  while (offset + 8 <= shpBytes.byteLength) {
    const contentLengthWords = view.getInt32(offset + 4, false);
    const contentBytes = contentLengthWords * 2;
    const recStart = offset + 8;
    const recEnd = recStart + contentBytes;
    if (contentBytes <= 0 || recEnd > shpBytes.byteLength) break;

    const shapeType = view.getInt32(recStart, true);
    if (shapeType === 5 || shapeType === 15 || shapeType === 25) {
      if (shapeType === 15 || shapeType === 25) {
        stripped3dZ = true;
      }
      if (recStart + 44 <= recEnd) {
        const numParts = view.getInt32(recStart + 36, true);
        const numPoints = view.getInt32(recStart + 40, true);
        const partsOffset = recStart + 44;
        const pointsOffset = partsOffset + numParts * 4;
        if (numParts > 0 && numPoints >= 3 && pointsOffset + numPoints * 16 <= recEnd) {
          const partStarts: number[] = [];
          for (let p = 0; p < numParts; p++) {
            partStarts.push(view.getInt32(partsOffset + p * 4, true));
          }

          let currentPoly: LatLon[][] | null = null;
          for (let p = 0; p < numParts; p++) {
            const startIdx = partStarts[p];
            const endIdx = p + 1 < numParts ? partStarts[p + 1] : numPoints;
            const rawProjectedAreaPoints: Array<[number, number]> = [];
            const ringPtsWgs84: LatLon[] = [];

            for (let idx = startIdx; idx < endIdx; idx++) {
              const ptPos = pointsOffset + idx * 16;
              const rawX = view.getFloat64(ptPos, true);
              const rawY = view.getFloat64(ptPos + 8, true);
              rawProjectedAreaPoints.push([rawX, rawY]);
              const conv = convertPortugueseCoordToWgs84(rawX, rawY, crsHint);
              if (conv.crs !== 'EPSG:4326') detectedCrs = conv.crs;
              ringPtsWgs84.push(conv.point);
            }

            let rawSigned = 0;
            for (let i = 0; i < rawProjectedAreaPoints.length; i++) {
              const [x1, y1] = rawProjectedAreaPoints[i];
              const [x2, y2] = rawProjectedAreaPoints[(i + 1) % rawProjectedAreaPoints.length];
              rawSigned += x1 * y2 - x2 * y1;
            }
            const isShapefileHole = p > 0 && rawSigned > 0;
            const normalized = normalizeRingWindingWgs84(ringPtsWgs84, isShapefileHole);
            if (normalized.length >= 3) {
              if (isShapefileHole && currentPoly) {
                currentPoly.push(normalized);
              } else {
                currentPoly = [normalized];
                multiPolygonRingsWgs84.push(currentPoly);
              }
            }
          }
        }
      }
    }

    offset = recEnd;
  }

  const verticesWgs84 = pickPrimaryVerticesFromMultiPolygon(multiPolygonRingsWgs84);
  if (verticesWgs84.length < 3) {
    throw new Error('O Shapefile (.shp) não contém polígonos válidos (Polygon / PolygonZ).');
  }

  const allDbfAttrs = parseDbfAllRecordsAttributes(dbfBytes);
  const dbfAttrs = allDbfAttrs[0] ?? {};
  const bupiRggCode =
    dbfAttrs.NIPC ??
    dbfAttrs.RGG ??
    dbfAttrs.RGG_ID ??
    dbfAttrs.NUM_RGG ??
    dbfAttrs.CODIGO_RGG ??
    dbfAttrs.NIC ??
    dbfAttrs.PROCESSO ??
    dbfAttrs.ID_BUPI;
  const matrixArticle = dbfAttrs.ARTIGO ?? dbfAttrs.MATRIZ ?? dbfAttrs.NIP;

  const warningsPt: string[] = [
    `Shapefile ESRI (${detectedCrs} -> WGS84) importado com ${multiPolygonRingsWgs84.length} polígono(s).`,
  ];
  if (stripped3dZ) {
    warningsPt.push('Coordenadas 3D PolygonZ/PolygonM normalizadas para 2D.');
  }

  return {
    verticesWgs84,
    multiPolygonRingsWgs84,
    detectedCrs,
    sourceFormat: 'SHAPEFILE',
    stripped3dZ,
    geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(verticesWgs84),
    bupiRggCode,
    matrixArticle,
    parish: dbfAttrs.FREGUESIA,
    municipality: dbfAttrs.CONCELHO ?? dbfAttrs.MUNICIPIO,
    warningsPt,
  };
}

function safeBaseName(entryPath: string): string {
  const normalized = entryPath.replace(/\\/g, '/');
  if (normalized.includes('..')) {
    throw new Error('Caminho inválido detetado no arquivo comprimido.');
  }
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

/**
 * Synchronous Worker-safe archive & vector parser (`FS2-031`, `FS3-032`, `FS3-016`).
 * Supports `.zip` (`.shp`+`.dbf`+`.prj`, `.geojson`, `.kml`, `.gml`, `.dxf`), `.kmz` (`doc.kml`), `.shp`, `.dxf`, `.geojson`, `.kml`, and `.gml`.
 */
export function parseBupiArchiveBuffer(
  fileName: string,
  bytes: Uint8Array
): BupiParsedPolygonResult {
  const lowerName = fileName.toLowerCase();
  const isZipMagic =
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;

  if (isZipMagic || lowerName.endsWith('.zip') || lowerName.endsWith('.kmz')) {
    let totalBytes = 0;
    const unzipped = unzipSync(bytes, {
      filter(file) {
        totalBytes += file.originalSize ?? 0;
        if (totalBytes > MAX_DECOMPRESSED_ZIP_BYTES) {
          throw new Error('Arquivo ZIP/KMZ excede o limite de segurança de 20 MB descomprimidos.');
        }
        return !file.name.endsWith('/');
      },
    });

    const entries = Object.entries(unzipped).map(([rawPath, content]) => ({
      baseName: safeBaseName(rawPath),
      lowerBase: safeBaseName(rawPath).toLowerCase(),
      content,
    }));

    // Priority 1: ESRI Shapefile bundle (.shp + optional .dbf + .prj)
    const shpEntry = entries.find((e) => e.lowerBase.endsWith('.shp'));
    if (shpEntry) {
      const stem = shpEntry.lowerBase.slice(0, -4);
      const dbfEntry =
        entries.find((e) => e.lowerBase === `${stem}.dbf`) ??
        entries.find((e) => e.lowerBase.endsWith('.dbf'));
      const prjEntry =
        entries.find((e) => e.lowerBase === `${stem}.prj`) ??
        entries.find((e) => e.lowerBase.endsWith('.prj'));
      const prjText = prjEntry ? new TextDecoder('utf-8').decode(prjEntry.content) : undefined;
      const shpParsed = parseShapefileComponents({
        shpBytes: shpEntry.content,
        dbfBytes: dbfEntry?.content,
        prjText,
      });
      return {
        ...shpParsed,
        sourceFormat: 'SHAPEFILE',
      };
    }

    // Priority 2: KMZ (`doc.kml`), DXF, or vector XML/GeoJSON inside ZIP
    const vectorEntry = entries.find((e) =>
      /\.(geojson|json|kml|gml|xml|dxf)$/i.test(e.lowerBase)
    );
    if (!vectorEntry) {
      throw new Error(
        'O arquivo ZIP/KMZ não contém um ficheiro vetorial suportado (.shp, .geojson, .kml, .gml ou .dxf).'
      );
    }
    const text = new TextDecoder('utf-8').decode(vectorEntry.content);
    const inner = parseBupiRggTextSync(
      vectorEntry.baseName,
      text,
      lowerName.endsWith('.kmz') ? 'KMZ' : undefined
    );
    return {
      ...inner,
      sourceFormat: lowerName.endsWith('.kmz')
        ? 'KMZ'
        : inner.sourceFormat === 'DXF'
          ? 'DXF'
          : 'ZIP_ARCHIVE',
      warningsPt: [`Extraído de ${vectorEntry.baseName}.`, ...inner.warningsPt],
    };
  }

  // Raw uncompressed .shp upload
  if (
    lowerName.endsWith('.shp') ||
    (bytes.byteLength >= 100 &&
      new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, false) === 9994)
  ) {
    return parseShapefileComponents({ shpBytes: bytes });
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  return parseBupiRggTextSync(fileName, text);
}

export function parseBupiRggTextSync(
  fileName: string,
  rawText: string,
  overrideFormat?: 'KMZ'
): BupiParsedPolygonResult {
  const trimmed = rawText.trim();
  const lower = fileName.toLowerCase();

  if (
    lower.endsWith('.dxf') ||
    (/(?:^|\n)\s*0\s*\n\s*(?:SECTION|LWPOLYLINE|POLYLINE)\b/i.test(trimmed) && !trimmed.startsWith('<'))
  ) {
    return parseDxfContent(trimmed);
  }
  if (trimmed.startsWith('{') || lower.endsWith('.geojson') || lower.endsWith('.json')) {
    return parseGeoJsonContent(trimmed);
  }
  if (
    lower.endsWith('.gml') ||
    /<(?:[a-z0-9_]+:)?posList\b/i.test(trimmed) ||
    /<(?:[a-z0-9_]+:)?CadastralParcel\b/i.test(trimmed)
  ) {
    return parseKmlOrGmlContent(trimmed, 'GML');
  }
  return parseKmlOrGmlContent(trimmed, overrideFormat ?? 'KML');
}

/**
 * Extracts all individual distinct parcels from multi-parcel eBUPi `.kmz`/`.zip`/`.kml`/`.geojson`/`.dxf`/`.shp`
 * family inheritance exports (`FS3-032`), automatically deduplicating exact geometry clones (`FS3-016`)
 * and flagging partial boundary overlaps > 2% between sibling/neighbor claims.
 */
export function parseMultiParcelBupiArchive(params: {
  fileName: string;
  bytes: Uint8Array;
}): MultiParcelArchiveParseResult {
  const { fileName, bytes } = params;
  const lowerName = fileName.toLowerCase();
  const isZipMagic =
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;

  const rawItems: Array<
    Omit<
      MultiParcelArchiveCandidate,
      'geometryNormalizedMd5' | 'hasRggBoundaryConflict' | 'overlapAreaM2' | 'overlapPct'
    >
  > = [];
  let sourceFormat: BupiParsedPolygonResult['sourceFormat'] = 'KML';
  let detectedCrs: SupportedPortugueseCrs = 'EPSG:4326';
  const warningsPt: string[] = [];

  const collectFromText = (entryName: string, rawText: string, isKmz: boolean) => {
    const trimmed = rawText.trim();
    const low = entryName.toLowerCase();

    if (
      low.endsWith('.dxf') ||
      (/(?:^|\n)\s*0\s*\n\s*(?:SECTION|LWPOLYLINE|POLYLINE)\b/i.test(trimmed) && !trimmed.startsWith('<'))
    ) {
      sourceFormat = 'DXF';
      const dxfPolys = parseMetricDxfPolygons(trimmed);
      dxfPolys.forEach((ent, idx) => {
        const ring = normalizeRingWindingWgs84(ent.verticesWgs84, false);
        const areaM2 = computePolygonMetrics3763(ring).areaM2;
        if (ring.length >= 3 && areaM2 > 1) {
          detectedCrs = ent.detectedCrs;
          rawItems.push({
            id: `${ent.id}-${idx + 1}`,
            label: `Prédio CAD ${ent.layer} #${idx + 1}`,
            bupiRggCode: ent.id,
            verticesWgs84: ring,
            areaM2: Number(areaM2.toFixed(1)),
            detectedCrs: ent.detectedCrs,
          });
        }
      });
      return;
    }

    if (trimmed.startsWith('{') || low.endsWith('.geojson') || low.endsWith('.json')) {
      sourceFormat = 'GEOJSON';
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const crsHint = detectPortugueseCrsFromText(JSON.stringify(parsed.crs ?? ''));
      const features: Array<Record<string, unknown>> =
        parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)
          ? (parsed.features as Array<Record<string, unknown>>)
          : parsed.type === 'Feature'
            ? [parsed]
            : [{ type: 'Feature', geometry: parsed, properties: {} }];

      features.forEach((feat, fIdx) => {
        const geom = feat.geometry as Record<string, unknown> | undefined;
        const props = (feat.properties as Record<string, unknown>) ?? {};
        if (!geom) return;
        const singleJson = JSON.stringify({
          type: 'Feature',
          crs: parsed.crs,
          properties: props,
          geometry: geom,
        });
        try {
          const single = parseGeoJsonContent(singleJson);
          if (crsHint || single.detectedCrs !== 'EPSG:4326') detectedCrs = single.detectedCrs;
          const ringsToEmit =
            single.multiPolygonRingsWgs84.length > 1
              ? single.multiPolygonRingsWgs84.map((p) => p[0])
              : [single.verticesWgs84];
          ringsToEmit.forEach((ring, partIdx) => {
            const areaM2 = computePolygonMetrics3763(ring).areaM2;
            if (ring.length >= 3 && areaM2 > 1) {
              const code =
                single.bupiRggCode ||
                (typeof props.id === 'string' ? props.id : undefined) ||
                `RGG-${fIdx + 1}${ringsToEmit.length > 1 ? `-${partIdx + 1}` : ''}`;
              rawItems.push({
                id: `gj-${fIdx + 1}-${partIdx + 1}`,
                label: single.bupiRggCode
                  ? `Prédio ${single.bupiRggCode}${ringsToEmit.length > 1 ? ` (Parte ${partIdx + 1})` : ''}`
                  : `Artigo ${single.matrixArticle || `#${fIdx + 1}`}`,
                bupiRggCode: code,
                matrixArticle: single.matrixArticle,
                parish: single.parish,
                municipality: single.municipality,
                verticesWgs84: ring,
                areaM2: Number(areaM2.toFixed(1)),
                detectedCrs: single.detectedCrs,
              });
            }
          });
        } catch {
          // Skip non-polygon feature
        }
      });
      return;
    }

    // KML / KMZ Placemarks
    const placemarkMatches = Array.from(
      trimmed.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi)
    );
    if (placemarkMatches.length > 0) {
      sourceFormat = isKmz ? 'KMZ' : 'KML';
      const crsHint = detectPortugueseCrsFromText(trimmed);
      placemarkMatches.forEach((pm, pIdx) => {
        const block = pm[1] ?? '';
        const nameMatch = block.match(/<name>([^<]+)<\/name>/i);
        const articleMatch = block.match(
          /<SimpleData\s+name=["'](?:artigo|matriz|artigoMatricial)["']>([^<]+)<\/SimpleData>/i
        );
        const rggMatch = block.match(
          /<SimpleData\s+name=["'](?:rgg|numeroProcesso|bupi|nipc)["']>([^<]+)<\/SimpleData>/i
        );
        const coordBlocks = Array.from(
          block.matchAll(/<coordinates[^>]*>([\s\S]*?)<\/coordinates>/gi)
        );
        coordBlocks.forEach((cb, cIdx) => {
          const tuples = (cb[1] ?? '')
            .trim()
            .split(/\s+/)
            .map((t) => t.split(',').map(Number))
            .filter((a) => a.length >= 2 && Number.isFinite(a[0]) && Number.isFinite(a[1]));
          if (tuples.length < 3) return;
          let localCrs: SupportedPortugueseCrs = crsHint ?? 'EPSG:4326';
          const pts = tuples.map((t) => {
            const conv = convertPortugueseCoordToWgs84(t[0], t[1], crsHint);
            if (conv.crs !== 'EPSG:4326') localCrs = conv.crs;
            return conv.point;
          });
          detectedCrs = localCrs;
          const ring = normalizeRingWindingWgs84(pts, false);
          const areaM2 = computePolygonMetrics3763(ring).areaM2;
          if (ring.length >= 3 && areaM2 > 1) {
            const code = rggMatch?.[1]?.trim() || nameMatch?.[1]?.trim() || `KML-${pIdx + 1}`;
            rawItems.push({
              id: `kml-${pIdx + 1}-${cIdx + 1}`,
              label: nameMatch?.[1]?.trim()
                ? `${nameMatch[1].trim()}${coordBlocks.length > 1 ? ` (${cIdx + 1})` : ''}`
                : `Prédio BUPi #${pIdx + 1}`,
              bupiRggCode: code,
              matrixArticle: articleMatch?.[1]?.trim(),
              verticesWgs84: ring,
              areaM2: Number(areaM2.toFixed(1)),
              detectedCrs: localCrs,
            });
          }
        });
      });
      if (rawItems.length > 0) return;
    }

    // Fallback to generic single/multi-ring parser
    const single = parseBupiRggTextSync(entryName, trimmed, isKmz ? 'KMZ' : undefined);
    sourceFormat = single.sourceFormat;
    detectedCrs = single.detectedCrs;
    single.multiPolygonRingsWgs84.forEach((poly, idx) => {
      const ring = poly[0];
      const areaM2 = computePolygonMetrics3763(ring).areaM2;
      if (ring && ring.length >= 3 && areaM2 > 1) {
        rawItems.push({
          id: `poly-${idx + 1}`,
          label: single.bupiRggCode
            ? `${single.bupiRggCode}${single.multiPolygonRingsWgs84.length > 1 ? ` · Lote ${idx + 1}` : ''}`
            : `Prédio Importado #${idx + 1}`,
          bupiRggCode: single.bupiRggCode,
          matrixArticle: single.matrixArticle,
          parish: single.parish,
          municipality: single.municipality,
          verticesWgs84: ring,
          areaM2: Number(areaM2.toFixed(1)),
          detectedCrs: single.detectedCrs,
        });
      }
    });
  };

  if (isZipMagic || lowerName.endsWith('.zip') || lowerName.endsWith('.kmz')) {
    let totalBytes = 0;
    const unzipped = unzipSync(bytes, {
      filter(file) {
        totalBytes += file.originalSize ?? 0;
        if (totalBytes > MAX_DECOMPRESSED_ZIP_BYTES) {
          throw new Error('Arquivo ZIP/KMZ excede o limite de segurança de 20 MB descomprimidos.');
        }
        return !file.name.endsWith('/');
      },
    });
    const entries = Object.entries(unzipped).map(([rawPath, content]) => ({
      baseName: safeBaseName(rawPath),
      lowerBase: safeBaseName(rawPath).toLowerCase(),
      content,
    }));

    const shpEntries = entries.filter((e) => e.lowerBase.endsWith('.shp'));
    if (shpEntries.length > 0) {
      sourceFormat = 'SHAPEFILE';
      for (const shpEntry of shpEntries) {
        const stem = shpEntry.lowerBase.slice(0, -4);
        const dbfEntry = entries.find((e) => e.lowerBase === `${stem}.dbf`);
        const prjEntry = entries.find((e) => e.lowerBase === `${stem}.prj`);
        const prjText = prjEntry ? new TextDecoder('utf-8').decode(prjEntry.content) : undefined;
        const shpRes = parseShapefileComponents({
          shpBytes: shpEntry.content,
          dbfBytes: dbfEntry?.content,
          prjText,
        });
        const allAttrs = parseDbfAllRecordsAttributes(dbfEntry?.content);
        detectedCrs = shpRes.detectedCrs;
        shpRes.multiPolygonRingsWgs84.forEach((poly, idx) => {
          const ring = poly[0];
          const areaM2 = computePolygonMetrics3763(ring).areaM2;
          const recAttr = allAttrs[idx] ?? {};
          const code =
            recAttr.RGG ?? recAttr.NIPC ?? recAttr.NIC ?? shpRes.bupiRggCode ?? `SHP-${idx + 1}`;
          if (ring && ring.length >= 3 && areaM2 > 1) {
            rawItems.push({
              id: `shp-${stem}-${idx + 1}`,
              label: `Prédio ${code}`,
              bupiRggCode: code,
              matrixArticle: recAttr.ARTIGO ?? shpRes.matrixArticle,
              parish: recAttr.FREGUESIA ?? shpRes.parish,
              municipality: recAttr.CONCELHO ?? shpRes.municipality,
              verticesWgs84: ring,
              areaM2: Number(areaM2.toFixed(1)),
              detectedCrs: shpRes.detectedCrs,
            });
          }
        });
      }
    } else {
      const vectorEntries = entries.filter((e) =>
        /\.(geojson|json|kml|gml|xml|dxf)$/i.test(e.lowerBase)
      );
      for (const ve of vectorEntries) {
        collectFromText(
          ve.baseName,
          new TextDecoder('utf-8').decode(ve.content),
          lowerName.endsWith('.kmz')
        );
      }
    }
  } else if (lowerName.endsWith('.shp')) {
    const shpRes = parseShapefileComponents({ shpBytes: bytes });
    sourceFormat = 'SHAPEFILE';
    detectedCrs = shpRes.detectedCrs;
    shpRes.multiPolygonRingsWgs84.forEach((poly, idx) => {
      const ring = poly[0];
      const areaM2 = computePolygonMetrics3763(ring).areaM2;
      if (ring && ring.length >= 3 && areaM2 > 1) {
        rawItems.push({
          id: `shp-${idx + 1}`,
          label: `Prédio Shapefile #${idx + 1}`,
          verticesWgs84: ring,
          areaM2: Number(areaM2.toFixed(1)),
          detectedCrs: shpRes.detectedCrs,
        });
      }
    });
  } else {
    collectFromText(fileName, new TextDecoder('utf-8').decode(bytes), false);
  }

  if (rawItems.length === 0) {
    throw new Error('Nenhum polígono predial válido encontrado no ficheiro importado.');
  }

  const { unique, exactDuplicatesRemovedCount } = deduplicateBupiPolygonsByNormalizedMd5(rawItems);
  if (exactDuplicatesRemovedCount > 0) {
    warningsPt.push(
      `${exactDuplicatesRemovedCount} polígono(s) RGG exato(s) repetido(s) deduplicado(s) por hash geométrico EPSG:3763.`
    );
  }

  const parcels: MultiParcelArchiveCandidate[] = unique.map((cand, idx) => {
    const others = unique
      .filter((_, j) => j !== idx)
      .map((o) => ({ id: o.id, verticesWgs84: o.verticesWgs84 }));
    const overlap = computeRggParcelOverlapReport(cand.verticesWgs84, others);
    return {
      ...cand,
      hasRggBoundaryConflict: overlap.hasRggBoundaryConflict,
      overlapAreaM2: overlap.totalOverlapAreaM2,
      overlapPct: overlap.maxOverlapPct,
    };
  });

  if (parcels.some((p) => p.hasRggBoundaryConflict)) {
    warningsPt.push(
      'Detetada sobreposição parcial entre estremas RGG (> 2% da área) — reveja os polígonos assinalados a âmbar.'
    );
  }

  return {
    sourceFormat,
    detectedCrs,
    parcels,
    exactDuplicatesRemovedCount,
    warningsPt,
  };
}

/**
 * Async wrapper preserved for backward compatibility (`FS-032` + `FS2-031` + `FS3-032`).
 */
export async function parseBupiRggFile(params: {
  fileName: string;
  bytes: Uint8Array;
}): Promise<BupiParsedPolygonResult> {
  return parseBupiArchiveBuffer(params.fileName, params.bytes);
}

export async function parseBupiRggText(
  fileName: string,
  rawText: string
): Promise<BupiParsedPolygonResult> {
  return parseBupiRggTextSync(fileName, rawText);
}
