import type {
  LandClass,
  LatLon,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  SpatialZoneBreakdown,
} from '../types/domain.ts';
import { computeParcelFgc } from './spatialEngine.ts';
import {
  computeParcelCvRasterGrid,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
} from './orthophotoCvPipeline.ts';

let sharedWorker: Worker | null = null;
let workerFailed = false;
const pendingCallbacks = new Map<
  string,
  { resolve: (val: unknown) => void; reject: (err: Error) => void }
>();

function getSpatialWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined' || typeof window === 'undefined') {
    return null;
  }
  if (sharedWorker) return sharedWorker;
  try {
    const w = new Worker(new URL('../workers/spatialCv.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<{ id: string; ok: boolean; result?: unknown; error?: string }>) => {
      const pending = pendingCallbacks.get(ev.data?.id);
      if (!pending) return;
      pendingCallbacks.delete(ev.data.id);
      if (ev.data.ok) {
        pending.resolve(ev.data.result);
      } else {
        pending.reject(new Error(ev.data.error || 'Spatial worker error'));
      }
    };
    w.onerror = () => {
      workerFailed = true;
      sharedWorker = null;
      for (const p of pendingCallbacks.values()) {
        p.reject(new Error('Web Worker terminated'));
      }
      pendingCallbacks.clear();
    };
    sharedWorker = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * Offloads heavy EPSG:3763 Minkowski boolean buffering off the UI main thread via Web Worker (FS-010),
 * with transparent in-process fallback in Node.js (`tsx --test`) or restricted sandboxes.
 */
export async function computeParcelFgcOffThread(params: {
  vertices: LatLon[];
  buildingCenter?: LatLon;
  landClass: LandClass;
  hasEredesLine: boolean;
  eredesType?: ParcelRecord['eredesType'];
  isClusterInterface?: boolean;
  neighborDistanceOverrideM?: number;
  vectorContext?: ParcelVectorContext;
}): Promise<SpatialZoneBreakdown> {
  const worker = getSpatialWorker();
  if (!worker) {
    return computeParcelFgc(params);
  }
  const id = `fgc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise<SpatialZoneBreakdown>((resolve) => {
    const timer = setTimeout(() => {
      pendingCallbacks.delete(id);
      resolve(computeParcelFgc(params));
    }, 3500);
    pendingCallbacks.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val as SpatialZoneBreakdown);
      },
      reject: () => {
        clearTimeout(timer);
        resolve(computeParcelFgc(params));
      },
    });
    worker.postMessage({ id, kind: 'COMPUTE_FGC', payload: params });
  });
}

export async function runLocalCvOffThread(params: {
  parcelVertices: LatLon[];
  landClass: LandClass;
  spatial: SpatialZoneBreakdown;
  vectorContext?: ParcelVectorContext;
}): Promise<ParcelOrthophotoCvAnalysis> {
  const worker = getSpatialWorker();
  if (!worker) {
    const grid = computeParcelCvRasterGrid(params.parcelVertices, 24, 208);
    const rgba = synthesizeDeterministicParcelOrthophotoRgba({
      grid,
      parcelVertices: params.parcelVertices,
      landClass: params.landClass,
      spatial: params.spatial,
      vectorContext: params.vectorContext,
    });
    return runOrthophotoPixelPipeline({
      rgba,
      grid,
      parcelVertices: params.parcelVertices,
      landClass: params.landClass,
      spatial: params.spatial,
      vectorContext: params.vectorContext,
      imagerySourceLabel: 'Mosaico Multiespectral Local',
      engineMode: 'OFFLINE_SYNTHETIC_CV',
    }).analysis;
  }
  const id = `cv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise<ParcelOrthophotoCvAnalysis>((resolve, reject) => {
    pendingCallbacks.set(id, {
      resolve: (val) => resolve(val as ParcelOrthophotoCvAnalysis),
      reject,
    });
    worker.postMessage({ id, kind: 'RUN_LOCAL_CV', payload: params });
  });
}

export async function parseBupiFileOffThread(params: {
  fileName: string;
  bytes: Uint8Array;
}): Promise<import('./bupiImporter.ts').BupiParsedPolygonResult> {
  const worker = getSpatialWorker();
  if (!worker) {
    const { parseBupiArchiveBuffer } = await import('./bupiImporter.ts');
    return parseBupiArchiveBuffer(params.fileName, params.bytes);
  }
  const id = `bupi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise<import('./bupiImporter.ts').BupiParsedPolygonResult>((resolve, reject) => {
    const timer = setTimeout(async () => {
      pendingCallbacks.delete(id);
      try {
        const { parseBupiArchiveBuffer } = await import('./bupiImporter.ts');
        resolve(parseBupiArchiveBuffer(params.fileName, params.bytes));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Falha ao importar ficheiro BUPi.'));
      }
    }, 5000);
    pendingCallbacks.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val as import('./bupiImporter.ts').BupiParsedPolygonResult);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    worker.postMessage({ id, kind: 'PARSE_BUPI_ARCHIVE', payload: params });
  });
}

