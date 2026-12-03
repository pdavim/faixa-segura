import { unzipSync } from 'fflate';
import proj4 from 'proj4';
import type { LatLon, LatLonMultiPolygon } from '../types/domain.ts';
import { ptTm06ToWgs84 } from './booleanSpatialEngine.ts';
import { computePolygonMetrics3763 } from './spatialEngine.ts';

export type SupportedPortugueseCrs =
  | 'EPSG:4326'
  | 'EPSG:3763'
  | 'EPSG:27493'
  | 'EPSG:20790'
  | 'EPSG:4258';

export interface BupiParsedPolygonResult {
  verticesWgs84: LatLon[];
  multiPolygonRingsWgs84: LatLonMultiPolygon;
  detectedCrs: SupportedPortugueseCrs;
  sourceFormat: 'GEOJSON' | 'KML' | 'KMZ' | 'GML' | 'SHAPEFILE' | 'ZIP_ARCHIVE';
  stripped3dZ: boolean;
  bupiRggCode?: string;
  matrixArticle?: string;
  parish?: string;
  municipality?: string;
  warningsPt: string[];
}

// Register official Portuguese geodetic datum definitions (DGT / IGeoE) in proj4:
// - EPSG:3763: ETRS89 / Portugal TM06
// - EPSG:27493: Datum 73 / Modified Portuguese Grid (Hayford-Gauss + Molodensky Bursa-Wolf shift)
// - EPSG:20790: Lisbon (Datum Lisboa) / Portuguese National Grid
// - EPSG:4258: ETRS89 geographic
const PROJ4_DEFS: Record<Exclude<SupportedPortugueseCrs, 'EPSG:4326'>, string> = {
  'EPSG:3763':
    '+proj=tmerc +lat_0=39.66825833333333 +lon_0=-8.133108333333334 +k=1 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:27493':
    '+proj=tmerc +lat_0=39.66666666666666 +lon_0=-8.131906111111112 +k=1 +x_0=180.598 +y_0=-86.99 +ellps=intl +towgs84=-223.237,110.193,36.649,0,0,0,0 +units=m +no_defs',
  'EPSG:20790':
    '+proj=tmerc +lat_0=39.66666666666666 +lon_0=-8.131906111111112 +k=1 +x_0=200000 +y_0=300000 +ellps=intl +towgs84=-304.046,-60.576,103.64,0,0,0,0 +units=m +no_defs',
  'EPSG:4258': '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs',
};

let projRegistered = false;
function ensureProj4Defs(): void {
  if (projRegistered) return;
  for (const [code, def] of Object.entries(PROJ4_DEFS)) {
    proj4.defs(code, def);
  }
  projRegistered = true;
}

const MAX_DECOMPRESSED_ZIP_BYTES = 20 * 1024 * 1024; // 20 MB zip-bomb safety ceiling

export function detectPortugueseCrsFromText(rawHint?: string): SupportedPortugueseCrs | null {
  if (!rawHint) return null;
  const text = rawHint.toUpperCase();
  if (text.includes('27493') || text.includes('DATUM_73') || text.includes('DATUM 73')) {
    return 'EPSG:27493';
  }
  if (text.includes('20790') || text.includes('DATUM_LISBOA') || text.includes('LISBON')) {
    return 'EPSG:20790';
  }
  if (text.includes('3763') || text.includes('PT-TM06') || text.includes('PT_TM06') || text.includes('PORTUGAL_TM06')) {
    return 'EPSG:3763';
  }
  if (text.includes('4258')) {
    return 'EPSG:4258';
  }
  if (text.includes('4326') || text.includes('CRS84') || text.includes('WGS_1984') || text.includes('WGS 84')) {
    return 'EPSG:4326';
  }
  return null;
}

function isLikelyProjectedMeters(x: number, y: number): boolean {
  return (
    Math.abs(x) > 180 ||
    Math.abs(y) > 90 ||
    (x >= -150_000 && x <= 420_000 && y >= -330_000 && y <= 620_000 && (Math.abs(x) > 500 || Math.abs(y) > 500))
  );
}

function convertCoordinateToWgs84(
  rawX: number,
  rawY: number,
  crsHint: SupportedPortugueseCrs | null
): { point: LatLon; crs: SupportedPortugueseCrs } {
  ensureProj4Defs();

  if (crsHint === 'EPSG:27493' || crsHint === 'EPSG:20790') {
    const [lon, lat] = proj4(crsHint, 'EPSG:4326', [rawX, rawY]);
    return {
      point: { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) },
      crs: crsHint,
    };
  }

  if (crsHint === 'EPSG:3763' || (!crsHint && isLikelyProjectedMeters(rawX, rawY))) {
    // Distinguish legacy Lisbon grid (False Easting 200,000, Northing 300,000) when no .prj is present
    if (!crsHint && rawX > 165_000 && rawY > 240_000) {
      const [lon, lat] = proj4('EPSG:20790', 'EPSG:4326', [rawX, rawY]);
      return {
        point: { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) },
        crs: 'EPSG:20790',
      };
    }
    const wgs = ptTm06ToWgs84([rawX, rawY]);
    return {
      point: { lat: Number(wgs.lat.toFixed(6)), lon: Number(wgs.lon.toFixed(6)) },
      crs: 'EPSG:3763',
    };
  }

  // Handle swapped lat/lon vs lon/lat for Portugal [lat 32..43, lon -32..-6]
  if (rawX >= 32 && rawX <= 43 && rawY >= -32 && rawY <= -6) {
    return {
      point: { lat: Number(rawX.toFixed(6)), lon: Number(rawY.toFixed(6)) },
      crs: crsHint === 'EPSG:4258' ? 'EPSG:4258' : 'EPSG:4326',
    };
  }

  return {
    point: { lat: Number(rawY.toFixed(6)), lon: Number(rawX.toFixed(6)) },
    crs: crsHint === 'EPSG:4258' ? 'EPSG:4258' : 'EPSG:4326',
  };
}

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
        const { point, crs } = convertCoordinateToWgs84(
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
    props.bupiRggId ?? props.numeroProcesso ?? props.rgg ?? props.NIC ?? props.nip ?? props.id_bupi ?? props.name;
  const matrixCandidate = props.artigoMatricial ?? props.matriz ?? props.matrixArticle ?? props.artigo;
  const warningsPt: string[] = [];
  if (detectedCrs !== 'EPSG:4326') {
    warningsPt.push(`Coordenadas ${detectedCrs} convertidas automaticamente para WGS84.`);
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
        const res = convertCoordinateToWgs84(tuple[0], tuple[1], crsHint);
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
        const res = convertCoordinateToWgs84(nums[i], nums[i + 1], localCrs);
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
        bupiRggCode: inspireRefMatch?.[1]?.trim(),
        warningsPt,
      };
    }
  }

  throw new Error('Não foi possível extrair coordenadas válidas do ficheiro KML/KMZ/GML BUPi.');
}

/**
 * Parses minimal dBASE III (`.dbf`) attribute records for ESRI Shapefile metadata (`NIPC`, `RGG`, `ARTIGO`, `CONCELHO`, `FREGUESIA`).
 */
function parseDbfFirstRecordAttributes(dbfBytes?: Uint8Array): Record<string, string> {
  if (!dbfBytes || dbfBytes.byteLength < 34) return {};
  const view = new DataView(dbfBytes.buffer, dbfBytes.byteOffset, dbfBytes.byteLength);
  const numRecords = view.getUint32(4, true);
  const headerBytes = view.getUint16(8, true);
  const recordBytes = view.getUint16(10, true);
  if (numRecords < 1 || headerBytes < 33 || headerBytes + recordBytes > dbfBytes.byteLength) {
    return {};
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

  const attrs: Record<string, string> = {};
  let recPos = headerBytes + 1; // Skip 1-byte deletion flag (0x20 active)
  for (const field of fields) {
    if (recPos + field.length > headerBytes + recordBytes) break;
    const val = decoder.decode(dbfBytes.subarray(recPos, recPos + field.length)).trim();
    if (val) {
      attrs[field.name.toUpperCase()] = val;
    }
    recPos += field.length;
  }
  return attrs;
}

/**
 * Binary ESRI Shapefile (`.shp` + `.dbf` + `.prj`) parser supporting Polygon (`5`), PolygonZ (`15`), and PolygonM (`25`) (FS2-031, FS2-017).
 * Automatically strips Z/M elevation arrays, splits exterior vs. interior rings by signed area, and reprojects `EPSG:3763`, `EPSG:27493` (Datum 73), and `EPSG:20790` (Datum Lisboa).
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

  let offset = 100; // Skip 100-byte main file header
  while (offset + 8 <= shpBytes.byteLength) {
    const contentLengthWords = view.getInt32(offset + 4, false); // Big-endian 16-bit words
    const contentBytes = contentLengthWords * 2;
    const recStart = offset + 8;
    const recEnd = recStart + contentBytes;
    if (contentBytes <= 0 || recEnd > shpBytes.byteLength) break;

    const shapeType = view.getInt32(recStart, true); // Little-endian
    if (shapeType === 5 || shapeType === 15 || shapeType === 25) {
      if (shapeType === 15 || shapeType === 25) {
        stripped3dZ = true;
      }
      if (recStart + 44 <= recEnd) {
        const numParts = view.getInt32(recStart + 36, true);
        const numPoints = view.getInt32(recStart + 40, true);
        const partsOffset = recStart + 44;
        const pointsOffset = partsOffset + numParts * 4;
        if (
          numParts > 0 &&
          numPoints >= 3 &&
          pointsOffset + numPoints * 16 <= recEnd
        ) {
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
              const conv = convertCoordinateToWgs84(rawX, rawY, crsHint);
              if (conv.crs !== 'EPSG:4326') detectedCrs = conv.crs;
              ringPtsWgs84.push(conv.point);
            }

            // In ESRI Shapefile spec, clockwise rings (signedArea < 0) are exterior shells; counter-clockwise are interior holes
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

  const dbfAttrs = parseDbfFirstRecordAttributes(dbfBytes);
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
 * Synchronous Worker-safe archive & vector parser (`FS2-031` + `FS2-017`).
 * Supports `.zip` (containing `.shp`+`.dbf`+`.prj`, `.geojson`, `.kml`, or `.gml`), `.kmz` (`doc.kml`), `.shp`, `.geojson`, `.kml`, and `.gml`.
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

    // Priority 2: KMZ (`doc.kml`) or vector XML/GeoJSON inside ZIP
    const vectorEntry = entries.find((e) =>
      /\.(geojson|json|kml|gml|xml)$/i.test(e.lowerBase)
    );
    if (!vectorEntry) {
      throw new Error(
        'O arquivo ZIP/KMZ não contém um ficheiro vetorial suportado (.shp, .geojson, .kml ou .gml).'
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
      sourceFormat: lowerName.endsWith('.kmz') ? 'KMZ' : 'ZIP_ARCHIVE',
      warningsPt: [`Extraído de ${vectorEntry.baseName}.`, ...inner.warningsPt],
    };
  }

  // Raw uncompressed .shp upload
  if (lowerName.endsWith('.shp') || (bytes.byteLength >= 100 && new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, false) === 9994)) {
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
 * Async wrapper preserved for backward compatibility (`FS-032` + `FS2-031`).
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
