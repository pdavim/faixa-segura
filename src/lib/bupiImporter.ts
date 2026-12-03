import type { LatLon } from '../types/domain.ts';
import { ptTm06ToWgs84 } from './booleanSpatialEngine.ts';

export interface BupiParsedPolygonResult {
  verticesWgs84: LatLon[];
  detectedCrs: 'EPSG:4326' | 'EPSG:3763';
  sourceFormat: 'GEOJSON' | 'KML' | 'GML' | 'ZIP_ARCHIVE';
  bupiRggCode?: string;
  matrixArticle?: string;
  parish?: string;
  municipality?: string;
  warningsPt: string[];
}

function isLikelyPtTm06(x: number, y: number): boolean {
  // Mainland Portugal EPSG:3763 Easting [-130000..175000], Northing [-310000..290000]
  return (
    Math.abs(x) > 180 ||
    Math.abs(y) > 90 ||
    (x >= -140_000 && x <= 185_000 && y >= -320_000 && y <= 300_000 && (Math.abs(x) > 500 || Math.abs(y) > 500))
  );
}

function toWgs84Pair(rawX: number, rawY: number, force3763 = false): { point: LatLon; crs: 'EPSG:4326' | 'EPSG:3763' } {
  if (force3763 || isLikelyPtTm06(rawX, rawY)) {
    const wgs = ptTm06ToWgs84([rawX, rawY]);
    return {
      point: { lat: Number(wgs.lat.toFixed(6)), lon: Number(wgs.lon.toFixed(6)) },
      crs: 'EPSG:3763',
    };
  }
  // Check swapped lat/lon vs lon/lat for Portugal [lat 32..43, lon -32..-6]
  if (rawX >= 32 && rawX <= 43 && rawY >= -32 && rawY <= -6) {
    return {
      point: { lat: Number(rawX.toFixed(6)), lon: Number(rawY.toFixed(6)) },
      crs: 'EPSG:4326',
    };
  }
  return {
    point: { lat: Number(rawY.toFixed(6)), lon: Number(rawX.toFixed(6)) },
    crs: 'EPSG:4326',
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
  if (deduped.length > 3) {
    const first = deduped[0];
    const last = deduped[deduped.length - 1];
    if (Math.abs(first.lat - last.lat) < 1e-7 && Math.abs(first.lon - last.lon) < 1e-7) {
      deduped.pop();
    }
  }
  return deduped;
}

function parseGeoJsonContent(rawText: string): BupiParsedPolygonResult {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  const crsText = JSON.stringify(parsed.crs ?? '').toUpperCase();
  const force3763 = crsText.includes('3763');

  let geometry: Record<string, unknown> | null = null;
  let props: Record<string, unknown> = {};

  if (parsed.type === 'FeatureCollection' && Array.isArray(parsed.features) && parsed.features.length > 0) {
    const feat = parsed.features[0] as Record<string, unknown>;
    geometry = (feat.geometry as Record<string, unknown>) ?? null;
    props = (feat.properties as Record<string, unknown>) ?? {};
  } else if (parsed.type === 'Feature') {
    geometry = (parsed.geometry as Record<string, unknown>) ?? null;
    props = (parsed.properties as Record<string, unknown>) ?? {};
  } else if (parsed.type === 'Polygon' || parsed.type === 'MultiPolygon') {
    geometry = parsed;
  }

  if (!geometry) {
    throw new Error('O ficheiro GeoJSON não contém nenhuma geometria Polygon ou MultiPolygon válida.');
  }

  let rawRing: unknown[] = [];
  if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
    rawRing = (geometry.coordinates[0] as unknown[]) ?? [];
  } else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    const firstPoly = (geometry.coordinates[0] as unknown[]) ?? [];
    rawRing = (firstPoly[0] as unknown[]) ?? [];
  }

  let detectedCrs: 'EPSG:4326' | 'EPSG:3763' = force3763 ? 'EPSG:3763' : 'EPSG:4326';
  const converted: LatLon[] = [];
  for (const coord of rawRing) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const { point, crs } = toWgs84Pair(Number(coord[0]), Number(coord[1]), force3763);
    if (crs === 'EPSG:3763') detectedCrs = 'EPSG:3763';
    converted.push(point);
  }

  const verticesWgs84 = cleanVertexRing(converted);
  if (verticesWgs84.length < 3) {
    throw new Error('Polígono BUPi inválido: são necessários pelo menos 3 vértices distintos.');
  }

  const rggCandidate =
    props.bupiRggId ?? props.numeroProcesso ?? props.rgg ?? props.NIC ?? props.id_bupi ?? props.name;
  const matrixCandidate = props.artigoMatricial ?? props.matriz ?? props.matrixArticle;

  return {
    verticesWgs84,
    detectedCrs,
    sourceFormat: 'GEOJSON',
    bupiRggCode: typeof rggCandidate === 'string' ? rggCandidate.trim() : undefined,
    matrixArticle: typeof matrixCandidate === 'string' ? matrixCandidate.trim() : undefined,
    parish: typeof props.freguesia === 'string' ? props.freguesia.trim() : undefined,
    municipality: typeof props.concelho === 'string' ? props.concelho.trim() : undefined,
    warningsPt:
      detectedCrs === 'EPSG:3763'
        ? ['Coordenadas oficiais PT-TM06 (EPSG:3763) convertidas automaticamente para WGS84.']
        : [],
  };
}

function parseKmlOrGmlContent(rawXml: string, formatHint: 'KML' | 'GML'): BupiParsedPolygonResult {
  const is3763 = /3763|PT-TM06|ETRS89/i.test(rawXml) && !/CRS84|4326/i.test(rawXml);

  // KML <coordinates>lon,lat[,alt] ...</coordinates>
  const kmlMatch = rawXml.match(/<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i);
  if (kmlMatch?.[1]) {
    const tuples = kmlMatch[1]
      .trim()
      .split(/\s+/)
      .map((token) => token.split(',').map(Number))
      .filter((arr) => arr.length >= 2 && Number.isFinite(arr[0]) && Number.isFinite(arr[1]));

    let detectedCrs: 'EPSG:4326' | 'EPSG:3763' = 'EPSG:4326';
    const pts = tuples.map(([x, y]) => {
      const res = toWgs84Pair(x, y, is3763);
      if (res.crs === 'EPSG:3763') detectedCrs = 'EPSG:3763';
      return res.point;
    });
    const verticesWgs84 = cleanVertexRing(pts);
    if (verticesWgs84.length >= 3) {
      const nameMatch = rawXml.match(/<name>([^<]+)<\/name>/i);
      return {
        verticesWgs84,
        detectedCrs,
        sourceFormat: 'KML',
        bupiRggCode: nameMatch?.[1]?.trim(),
        warningsPt: [],
      };
    }
  }

  // GML <gml:posList>x1 y1 x2 y2 ...</gml:posList>
  const gmlMatch = rawXml.match(/<(?:gml:)?posList[^>]*>([\s\S]*?)<\/(?:gml:)?posList>/i);
  if (gmlMatch?.[1]) {
    const nums = gmlMatch[1]
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter(Number.isFinite);

    let detectedCrs: 'EPSG:4326' | 'EPSG:3763' = is3763 ? 'EPSG:3763' : 'EPSG:4326';
    const pts: LatLon[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const res = toWgs84Pair(nums[i], nums[i + 1], is3763);
      if (res.crs === 'EPSG:3763') detectedCrs = 'EPSG:3763';
      pts.push(res.point);
    }
    const verticesWgs84 = cleanVertexRing(pts);
    if (verticesWgs84.length >= 3) {
      return {
        verticesWgs84,
        detectedCrs,
        sourceFormat: formatHint,
        warningsPt:
          detectedCrs === 'EPSG:3763'
            ? ['Geometria GML INSPIRE/BUPi (EPSG:3763) reprojetada com sucesso.']
            : [],
      };
    }
  }

  throw new Error('Não foi possível extrair coordenadas válidas do ficheiro KML/GML BUPi.');
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Descompressão ZIP não suportada neste ambiente.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  await writer.write(new Uint8Array(compressed));
  await writer.close();
  const resp = new Response(ds.readable);
  const ab = await resp.arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * Extracts text files (.geojson, .json, .kml, .gml) from a BUPi .zip / .kmz archive
 * using standard PKZIP local file headers (method 0 stored or method 8 deflate-raw).
 */
async function extractVectorFileFromZip(zipBytes: Uint8Array): Promise<{ fileName: string; text: string }> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let offset = 0;
  const decoder = new TextDecoder('utf-8');

  while (offset + 30 <= zipBytes.byteLength) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;

    const compressionMethod = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const fileNameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameBytes = zipBytes.subarray(offset + 30, offset + 30 + fileNameLen);
    const fileName = decoder.decode(nameBytes);
    const dataStart = offset + 30 + fileNameLen + extraLen;
    const dataEnd = dataStart + compressedSize;

    if (/\.(geojson|json|kml|gml|xml)$/i.test(fileName) && dataEnd <= zipBytes.byteLength) {
      const slice = zipBytes.subarray(dataStart, dataEnd);
      const rawBytes =
        compressionMethod === 0
          ? slice
          : compressionMethod === 8
            ? await inflateRawBytes(slice)
            : null;
      if (rawBytes) {
        return { fileName, text: decoder.decode(rawBytes) };
      }
    }

    offset = dataEnd;
  }

  throw new Error(
    'O arquivo ZIP/KMZ não contém um ficheiro vetorial suportado (.geojson, .kml ou .gml).'
  );
}

/**
 * Parses an official BUPi RGG export (.geojson, .json, .kml, .gml, .kmz, or .zip) into WGS84 vertices (FS-032).
 */
export async function parseBupiRggFile(params: {
  fileName: string;
  bytes: Uint8Array;
}): Promise<BupiParsedPolygonResult> {
  const lowerName = params.fileName.toLowerCase();
  const isZipMagic =
    params.bytes.byteLength >= 4 &&
    params.bytes[0] === 0x50 &&
    params.bytes[1] === 0x4b &&
    params.bytes[2] === 0x03 &&
    params.bytes[3] === 0x04;

  if (isZipMagic || lowerName.endsWith('.zip') || lowerName.endsWith('.kmz')) {
    const extracted = await extractVectorFileFromZip(params.bytes);
    const inner = await parseBupiRggText(extracted.fileName, extracted.text);
    return {
      ...inner,
      sourceFormat: 'ZIP_ARCHIVE',
      warningsPt: [`Extraído do arquivo BUPi (${extracted.fileName}).`, ...inner.warningsPt],
    };
  }

  const text = new TextDecoder('utf-8').decode(params.bytes);
  return parseBupiRggText(params.fileName, text);
}

export async function parseBupiRggText(
  fileName: string,
  rawText: string
): Promise<BupiParsedPolygonResult> {
  const trimmed = rawText.trim();
  const lower = fileName.toLowerCase();

  if (trimmed.startsWith('{') || lower.endsWith('.geojson') || lower.endsWith('.json')) {
    return parseGeoJsonContent(trimmed);
  }
  if (lower.endsWith('.gml') || /<(?:gml:)?posList/i.test(trimmed)) {
    return parseKmlOrGmlContent(trimmed, 'GML');
  }
  return parseKmlOrGmlContent(trimmed, 'KML');
}
