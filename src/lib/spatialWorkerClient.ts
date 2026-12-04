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
  type ParcelCvRasterGrid,
} from './orthophotoCvPipeline.ts';

let sharedWorker: Worker | null = null;
let workerFailed = false;
let activeCvAbortController: AbortController | null = null;

const pendingCallbacks = new Map<
  string,
  { resolve: (val: unknown) => void; reject: (err: Error) => void }
>();

export function createWorkerAbortError(message = 'Operação geoespacial cancelada'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError') as unknown as Error;
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Builds the zero-copy `Transferable[]` array (`ArrayBuffer` / `ImageBitmap`) so large
 * 25 cm RGBA/NIR/LiDAR rasters and BUPi ZIP archives cross the Worker boundary in O(1)
 * without structured-clone duplication (`FS2-009`).
 */
export function buildSpatialWorkerTransferList(payload: {
  rgbaBuffer?: ArrayBuffer;
  nirBuffer?: ArrayBuffer;
  lidarChmBuffer?: ArrayBuffer;
  imageBitmap?: ImageBitmap;
  bytes?: Uint8Array | ArrayBuffer;
}): Transferable[] {
  const seen = new Set<object>();
  const transfers: Transferable[] = [];
  const pushBuffer = (buf?: ArrayBuffer) => {
    if (buf && buf.byteLength > 0 && !seen.has(buf)) {
      seen.add(buf);
      transfers.push(buf);
    }
  };
  pushBuffer(payload.rgbaBuffer);
  pushBuffer(payload.nirBuffer);
  pushBuffer(payload.lidarChmBuffer);
  if (payload.imageBitmap && !seen.has(payload.imageBitmap)) {
    seen.add(payload.imageBitmap);
    transfers.push(payload.imageBitmap);
  }
  if (payload.bytes) {
    if (payload.bytes instanceof Uint8Array) {
      if (
        payload.bytes.byteOffset === 0 &&
        payload.bytes.byteLength === payload.bytes.buffer.byteLength
      ) {
        pushBuffer(payload.bytes.buffer as ArrayBuffer);
      }
    } else {
      pushBuffer(payload.bytes);
    }
  }
  return transfers;
}

export function cancelPendingSpatialCvJobs(): void {
  if (activeCvAbortController) {
    activeCvAbortController.abort();
    activeCvAbortController = null;
  }
}

function getSpatialWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined' || typeof window === 'undefined') {
    return null;
  }
  if (sharedWorker) return sharedWorker;
  try {
    const w = new Worker(new URL('../workers/spatialCv.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (
      ev: MessageEvent<{
        id: string;
        ok: boolean;
        aborted?: boolean;
        result?: unknown;
        error?: string;
      }>
    ) => {
      const pending = pendingCallbacks.get(ev.data?.id);
      if (!pending) return;
      pendingCallbacks.delete(ev.data.id);
      if (ev.data.aborted) {
        pending.reject(createWorkerAbortError());
      } else if (ev.data.ok) {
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
export async function computeParcelFgcOffThread(
  params: {
    vertices: LatLon[];
    buildingCenter?: LatLon;
    landClass: LandClass;
    hasEredesLine: boolean;
    eredesType?: ParcelRecord['eredesType'];
    isClusterInterface?: boolean;
    neighborDistanceOverrideM?: number;
    vectorContext?: ParcelVectorContext;
  },
  options?: { signal?: AbortSignal }
): Promise<SpatialZoneBreakdown> {
  if (options?.signal?.aborted) {
    throw createWorkerAbortError();
  }
  const worker = getSpatialWorker();
  if (!worker) {
    return computeParcelFgc(params);
  }
  const id = `fgc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise<SpatialZoneBreakdown>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      pendingCallbacks.delete(id);
      worker.postMessage({ id: `cancel-${id}`, kind: 'CANCEL_JOB', payload: { targetJobId: id } });
      reject(createWorkerAbortError());
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      options?.signal?.removeEventListener('abort', onAbort);
      pendingCallbacks.delete(id);
      resolve(computeParcelFgc(params));
    }, 3500);
    pendingCallbacks.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        resolve(val as SpatialZoneBreakdown);
      },
      reject: (err) => {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        if (err.name === 'AbortError') {
          reject(err);
        } else {
          resolve(computeParcelFgc(params));
        }
      },
    });
    worker.postMessage({ id, kind: 'COMPUTE_FGC', payload: params });
  });
}

export async function runLocalCvOffThread(
  params: {
    parcelVertices: LatLon[];
    landClass: LandClass;
    spatial: SpatialZoneBreakdown;
    vectorContext?: ParcelVectorContext;
    grid?: ParcelCvRasterGrid;
    rgbaBuffer?: ArrayBuffer;
    nirBuffer?: ArrayBuffer;
    lidarChmBuffer?: ArrayBuffer;
    imageBitmap?: ImageBitmap;
    imagerySourceLabel?: string;
  },
  options?: { signal?: AbortSignal; supersedePrevious?: boolean }
): Promise<ParcelOrthophotoCvAnalysis> {
  if (options?.signal?.aborted) {
    throw createWorkerAbortError();
  }

  if (options?.supersedePrevious !== false) {
    cancelPendingSpatialCvJobs();
  }
  const internalController = new AbortController();
  activeCvAbortController = internalController;

  const callerSignal = options?.signal;
  if (callerSignal) {
    if (callerSignal.aborted) {
      internalController.abort();
      throw createWorkerAbortError();
    }
    callerSignal.addEventListener('abort', () => internalController.abort(), { once: true });
  }

  const worker = getSpatialWorker();
  if (!worker) {
    if (internalController.signal.aborted) {
      throw createWorkerAbortError();
    }
    const grid = params.grid ?? computeParcelCvRasterGrid(params.parcelVertices, 24, 208);
    const rgba =
      params.rgbaBuffer && params.rgbaBuffer.byteLength >= grid.width * grid.height * 4
        ? new Uint8ClampedArray(params.rgbaBuffer)
        : synthesizeDeterministicParcelOrthophotoRgba({
            grid,
            parcelVertices: params.parcelVertices,
            landClass: params.landClass,
            spatial: params.spatial,
            vectorContext: params.vectorContext,
          });
    const nirBand = params.nirBuffer ? new Uint8Array(params.nirBuffer) : undefined;
    const lidarChmMeters = params.lidarChmBuffer
      ? new Float32Array(params.lidarChmBuffer)
      : undefined;
    return runOrthophotoPixelPipeline({
      rgba,
      nirBand,
      lidarChmMeters,
      grid,
      parcelVertices: params.parcelVertices,
      landClass: params.landClass,
      spatial: params.spatial,
      vectorContext: params.vectorContext,
      imagerySourceLabel: params.imagerySourceLabel ?? 'Mosaico Multiespectral Local',
      engineMode: params.rgbaBuffer ? 'REAL_ORTHOPHOTO_PIXEL_CV' : 'OFFLINE_SYNTHETIC_CV',
    }).analysis;
  }

  const id = `cv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const transfers = buildSpatialWorkerTransferList(params);

  return new Promise<ParcelOrthophotoCvAnalysis>((resolve, reject) => {
    const onAbort = () => {
      pendingCallbacks.delete(id);
      worker.postMessage({ id: `cancel-${id}`, kind: 'CANCEL_JOB', payload: { targetJobId: id } });
      reject(createWorkerAbortError());
    };
    internalController.signal.addEventListener('abort', onAbort, { once: true });

    pendingCallbacks.set(id, {
      resolve: (val) => {
        internalController.signal.removeEventListener('abort', onAbort);
        if (activeCvAbortController === internalController) {
          activeCvAbortController = null;
        }
        resolve(val as ParcelOrthophotoCvAnalysis);
      },
      reject: (err) => {
        internalController.signal.removeEventListener('abort', onAbort);
        if (activeCvAbortController === internalController) {
          activeCvAbortController = null;
        }
        reject(err);
      },
    });
    worker.postMessage({ id, kind: 'RUN_LOCAL_CV', payload: params }, transfers);
  });
}

export async function parseBupiFileOffThread(
  params: {
    fileName: string;
    bytes: Uint8Array;
  },
  options?: { signal?: AbortSignal }
): Promise<import('./bupiImporter.ts').BupiParsedPolygonResult> {
  if (options?.signal?.aborted) {
    throw createWorkerAbortError();
  }
  const worker = getSpatialWorker();
  if (!worker) {
    const { parseBupiArchiveBuffer } = await import('./bupiImporter.ts');
    return parseBupiArchiveBuffer(params.fileName, params.bytes);
  }
  const id = `bupi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  // Clone buffer slice only if shared view; otherwise zero-copy transfer owned buffer
  const transferClone = params.bytes.slice();
  const transfers = buildSpatialWorkerTransferList({ bytes: transferClone });

  return new Promise<import('./bupiImporter.ts').BupiParsedPolygonResult>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      pendingCallbacks.delete(id);
      worker.postMessage({ id: `cancel-${id}`, kind: 'CANCEL_JOB', payload: { targetJobId: id } });
      reject(createWorkerAbortError());
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(async () => {
      options?.signal?.removeEventListener('abort', onAbort);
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
        options?.signal?.removeEventListener('abort', onAbort);
        resolve(val as import('./bupiImporter.ts').BupiParsedPolygonResult);
      },
      reject: (err) => {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    });
    worker.postMessage(
      { id, kind: 'PARSE_BUPI_ARCHIVE', payload: { fileName: params.fileName, bytes: transferClone } },
      transfers
    );
  });
}

export interface MagneticEdgeSnap20x20Result {
  snapped: boolean;
  windowSizePx: 20;
  deltaPxX: number;
  deltaPxY: number;
  gradientMagnitude: number;
  deltaEastM: number;
  deltaNorthM: number;
}

/**
 * Pure deterministic 20x20 px Sobel edge detector for magnetic vertex snapping over 25 cm orthophotos (`FS3-009`).
 */
export function computeMagneticEdgeSnap20x20(params: {
  rgba20x20: Uint8Array | Uint8ClampedArray;
  metersPerPixel?: number;
  minGradientThreshold?: number;
}): MagneticEdgeSnap20x20Result {
  const W = 20;
  const H = 20;
  const metersPerPixel = params.metersPerPixel ?? 0.25;
  const minGradientThreshold = params.minGradientThreshold ?? 28;

  if (params.rgba20x20.length < W * H * 4) {
    return {
      snapped: false,
      windowSizePx: 20,
      deltaPxX: 0,
      deltaPxY: 0,
      gradientMagnitude: 0,
      deltaEastM: 0,
      deltaNorthM: 0,
    };
  }

  const luma = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const r = params.rgba20x20[i * 4];
    const g = params.rgba20x20[i * 4 + 1];
    const b = params.rgba20x20[i * 4 + 2];
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  const center = 9.5;
  let bestScore = -1;
  let bestMag = 0;
  let bestC = center;
  let bestR = center;

  for (let r = 1; r < H - 1; r++) {
    for (let c = 1; c < W - 1; c++) {
      const p00 = luma[(r - 1) * W + (c - 1)];
      const p01 = luma[(r - 1) * W + c];
      const p02 = luma[(r - 1) * W + (c + 1)];
      const p10 = luma[r * W + (c - 1)];
      const p12 = luma[r * W + (c + 1)];
      const p20 = luma[(r + 1) * W + (c - 1)];
      const p21 = luma[(r + 1) * W + c];
      const p22 = luma[(r + 1) * W + (c + 1)];

      const gx = -p00 + p02 - 2 * p10 + 2 * p12 - p20 + p22;
      const gy = -p00 - 2 * p01 - p02 + p20 + 2 * p21 + p22;
      const mag = Math.hypot(gx, gy) / 4;

      const distFromCenter = Math.hypot(c - center, r - center);
      const radialWeight = Math.max(0.45, 1 - distFromCenter / 18);
      const weightedScore = mag * radialWeight;

      if (weightedScore > bestScore) {
        bestScore = weightedScore;
        bestMag = mag;
        bestC = c;
        bestR = r;
      }
    }
  }

  if (bestMag < minGradientThreshold) {
    return {
      snapped: false,
      windowSizePx: 20,
      deltaPxX: 0,
      deltaPxY: 0,
      gradientMagnitude: Number(bestMag.toFixed(2)),
      deltaEastM: 0,
      deltaNorthM: 0,
    };
  }

  const deltaPxX = Number((bestC - center).toFixed(2));
  const deltaPxY = Number((bestR - center).toFixed(2));
  return {
    snapped: true,
    windowSizePx: 20,
    deltaPxX,
    deltaPxY,
    gradientMagnitude: Number(bestMag.toFixed(2)),
    deltaEastM: Number((deltaPxX * metersPerPixel).toFixed(3)),
    deltaNorthM: Number((-deltaPxY * metersPerPixel).toFixed(3)),
  };
}

/**
 * Offloads 20x20 px Magnetic Edge Snapping over OffscreenCanvas / Transferable ArrayBuffer to `spatialCv.worker.ts` (`FS3-009`).
 */
export async function snapCursor20x20OffThread(params: {
  rgba20x20?: Uint8Array | Uint8ClampedArray;
  imageBitmap?: ImageBitmap;
  cropOriginX?: number;
  cropOriginY?: number;
  metersPerPixel?: number;
  minGradientThreshold?: number;
}): Promise<MagneticEdgeSnap20x20Result> {
  const worker = getSpatialWorker();
  if (!worker) {
    if (params.rgba20x20) {
      return computeMagneticEdgeSnap20x20({
        rgba20x20: params.rgba20x20,
        metersPerPixel: params.metersPerPixel,
        minGradientThreshold: params.minGradientThreshold,
      });
    }
    return {
      snapped: false,
      windowSizePx: 20,
      deltaPxX: 0,
      deltaPxY: 0,
      gradientMagnitude: 0,
      deltaEastM: 0,
      deltaNorthM: 0,
    };
  }

  const id = `snap20-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const clonedBuf = params.rgba20x20 ? params.rgba20x20.slice().buffer : undefined;
  const transfers = buildSpatialWorkerTransferList({
    rgbaBuffer: clonedBuf,
    imageBitmap: params.imageBitmap,
  });

  return new Promise<MagneticEdgeSnap20x20Result>((resolve) => {
    const timer = setTimeout(() => {
      pendingCallbacks.delete(id);
      if (params.rgba20x20) {
        resolve(
          computeMagneticEdgeSnap20x20({
            rgba20x20: params.rgba20x20,
            metersPerPixel: params.metersPerPixel,
            minGradientThreshold: params.minGradientThreshold,
          })
        );
      } else {
        resolve({
          snapped: false,
          windowSizePx: 20,
          deltaPxX: 0,
          deltaPxY: 0,
          gradientMagnitude: 0,
          deltaEastM: 0,
          deltaNorthM: 0,
        });
      }
    }, 600);

    pendingCallbacks.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val as MagneticEdgeSnap20x20Result);
      },
      reject: () => {
        clearTimeout(timer);
        resolve({
          snapped: false,
          windowSizePx: 20,
          deltaPxX: 0,
          deltaPxY: 0,
          gradientMagnitude: 0,
          deltaEastM: 0,
          deltaNorthM: 0,
        });
      },
    });

    worker.postMessage(
      {
        id,
        kind: 'MAGNETIC_SNAP_20X20',
        payload: {
          patchRgbaBuffer: clonedBuf,
          imageBitmap: params.imageBitmap,
          cropOriginX: params.cropOriginX,
          cropOriginY: params.cropOriginY,
          metersPerPixel: params.metersPerPixel,
          minGradientThreshold: params.minGradientThreshold,
        },
      },
      transfers
    );
  });
}

