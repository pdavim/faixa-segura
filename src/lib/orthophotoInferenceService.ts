import type { LatLon, ParcelOrthophotoCvAnalysis } from '../types/domain.ts';
import { authFetch } from './authenticatedApiClient.ts';
import { projectWgs84ToPtTm06Exact } from './booleanSpatialEngine.ts';

/**
 * Thin Client SSE / REST Orthophoto Inference Connector (< 12 KB — FS3-009).
 * Heavy 98 KB ONNX / SegFormer / PNG / 4-band raster orchestration now executes exclusively
 * on the backend (`/src/server/services/orthophotoServerInference.ts`), protecting mobile
 * devices with <= 4 GB RAM from OOM crashes while streaming real-time progress via SSE.
 */

export interface OrthoSegStreamEvent {
  jobId: string;
  stage:
    | 'queued'
    | 'tile_cache_lookup'
    | 'orthophoto_ndvi'
    | 'lidar_chm_fusion'
    | 'completed'
    | 'error';
  progressPct: number;
  messagePt: string;
  tileKey?: string;
  fromTileCache?: boolean;
  elapsedMs?: number;
  result?: Record<string, unknown>;
}

export interface OrthoSegAnalyzeAreaClientResponse {
  fromTileCache: boolean;
  tileKey: string;
  coveredTileKeys: string[];
  elapsedMs: number;
  statusHttp: number;
  jobId: string;
  streamUrl: string;
  payload: Record<string, unknown>;
}

/**
 * Computes the canonical `200m × 200m` EPSG:3763 tile cache key (`orthoseg3763:200m:<gx>:<gy>`).
 */
export function compute200mSpatialTileCacheKey(point: LatLon): string {
  const [eastingM, northingM] = projectWgs84ToPtTm06Exact(point);
  const gx = Math.floor(eastingM / 200);
  const gy = Math.floor(northingM / 200);
  return `orthoseg3763:200m:${gx}:${gy}`;
}

/**
 * Enumerates all `200m × 200m` EPSG:3763 tiles intersecting `[minLon, minLat, maxLon, maxLat]`.
 */
export function enumerate200mSpatialTileKeysForBbox(
  bboxWgs84: [number, number, number, number]
): Array<{ tileKey: string; gridX: number; gridY: number }> {
  const [minLon, minLat, maxLon, maxLat] = bboxWgs84;
  const [minX, minY] = projectWgs84ToPtTm06Exact({ lat: minLat, lon: minLon });
  const [maxX, maxY] = projectWgs84ToPtTm06Exact({ lat: maxLat, lon: maxLon });

  const gxStart = Math.floor(Math.min(minX, maxX) / 200);
  const gxEnd = Math.floor(Math.max(minX, maxX) / 200);
  const gyStart = Math.floor(Math.min(minY, maxY) / 200);
  const gyEnd = Math.floor(Math.max(minY, maxY) / 200);

  const tiles: Array<{ tileKey: string; gridX: number; gridY: number }> = [];
  const maxTiles = 64;
  for (let gx = gxStart; gx <= gxEnd && tiles.length < maxTiles; gx++) {
    for (let gy = gyStart; gy <= gyEnd && tiles.length < maxTiles; gy++) {
      tiles.push({
        tileKey: `orthoseg3763:200m:${gx}:${gy}`,
        gridX: gx,
        gridY: gy,
      });
    }
  }
  return tiles;
}

/**
 * Parses Server-Sent Events (`text/event-stream`) frames from `/api/v1/orthoseg/jobs/:id/stream`.
 */
export function parseOrthoSegSseChunk(rawSseText: string): OrthoSegStreamEvent[] {
  const events: OrthoSegStreamEvent[] = [];
  const blocks = rawSseText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    let dataLine = '';
    for (const ln of lines) {
      if (ln.startsWith('data:')) {
        dataLine += ln.slice(5).trim();
      }
    }
    if (!dataLine) continue;
    try {
      const parsed = JSON.parse(dataLine) as OrthoSegStreamEvent;
      if (parsed && typeof parsed.stage === 'string') {
        events.push(parsed);
      }
    } catch {
      // Ignore keepalive comments
    }
  }
  return events;
}

/**
 * Submits a parcel bounding-box to the backend OrthoSeg v2 analyzer (`POST /api/v1/orthoseg/analyze-area`)
 * via authenticated `authFetch`.
 */
export async function requestOrthoSegAreaAnalysis(params: {
  bboxWgs84: [number, number, number, number];
  centroid: LatLon;
  signal?: AbortSignal;
}): Promise<OrthoSegAnalyzeAreaClientResponse> {
  const resp = await authFetch('/api/v1/orthoseg/analyze-area', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bboxWgs84: params.bboxWgs84,
      centroid: params.centroid,
    }),
    signal: params.signal,
  });

  if (!resp.ok) {
    throw new Error(`Falha ao submeter área OrthoSeg (HTTP ${resp.status})`);
  }

  const data = (await resp.json()) as OrthoSegAnalyzeAreaClientResponse;
  return {
    ...data,
    streamUrl: `/api/v1/orthoseg/jobs/${encodeURIComponent(data.jobId)}/stream`,
  };
}

/**
 * Streams progress events from `GET /api/v1/orthoseg/jobs/:id/stream` via `authFetch` ReadableStream.
 */
export async function streamOrthoSegJobEvents(params: {
  jobId: string;
  onEvent?: (ev: OrthoSegStreamEvent) => void;
  signal?: AbortSignal;
}): Promise<OrthoSegStreamEvent[]> {
  const resp = await authFetch(
    `/api/v1/orthoseg/jobs/${encodeURIComponent(params.jobId)}/stream`,
    {
      headers: { Accept: 'text/event-stream' },
      signal: params.signal,
    }
  );
  if (!resp.ok) {
    throw new Error(`Stream OrthoSeg indisponível (HTTP ${resp.status})`);
  }

  if (!resp.body) {
    const raw = await resp.text();
    const parsed = parseOrthoSegSseChunk(raw);
    parsed.forEach((ev) => params.onEvent?.(ev));
    return parsed;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const collected: OrthoSegStreamEvent[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const splitIdx = buffer.lastIndexOf('\n\n');
    if (splitIdx >= 0) {
      const chunk = buffer.slice(0, splitIdx + 2);
      buffer = buffer.slice(splitIdx + 2);
      const frames = parseOrthoSegSseChunk(chunk);
      for (const f of frames) {
        collected.push(f);
        params.onEvent?.(f);
      }
    }
  }

  if (buffer.trim()) {
    for (const f of parseOrthoSegSseChunk(buffer)) {
      collected.push(f);
      params.onEvent?.(f);
    }
  }
  return collected;
}

/**
 * Thin REST helper for parcel-scoped 25 cm CV segmentation (`POST /api/v1/parcels/:id/analyze-orthophoto`).
 */
export async function analyzeParcelOrthophotoOnServer(params: {
  parcelId: string;
  croppedImageBase64?: string;
  signal?: AbortSignal;
}): Promise<ParcelOrthophotoCvAnalysis> {
  const resp = await authFetch(
    `/api/v1/parcels/${encodeURIComponent(params.parcelId)}/analyze-orthophoto`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        croppedImageBase64: params.croppedImageBase64,
      }),
      signal: params.signal,
    }
  );
  if (!resp.ok) {
    throw new Error(`Análise CV remota falhou (HTTP ${resp.status})`);
  }
  const json = (await resp.json()) as { cvAnalysis: ParcelOrthophotoCvAnalysis };
  return json.cvAnalysis;
}
