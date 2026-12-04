import { computeParcelFgc } from '../lib/spatialEngine.ts';
import { parseBupiArchiveBuffer } from '../lib/bupiImporter.ts';
import {
  computeParcelCvRasterGrid,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
  type ParcelCvRasterGrid,
} from '../lib/orthophotoCvPipeline.ts';
import type {
  LandClass,
  LatLon,
  ParcelRecord,
  ParcelVectorContext,
  SpatialZoneBreakdown,
} from '../types/domain.ts';

export type SpatialWorkerRequest =
  | {
      id: string;
      kind: 'CANCEL_JOB';
      payload: { targetJobId: string };
    }
  | {
      id: string;
      kind: 'COMPUTE_FGC';
      payload: {
        vertices: LatLon[];
        buildingCenter?: LatLon;
        landClass: LandClass;
        hasEredesLine: boolean;
        eredesType?: ParcelRecord['eredesType'];
        isClusterInterface?: boolean;
        neighborDistanceOverrideM?: number;
        vectorContext?: ParcelVectorContext;
      };
    }
  | {
      id: string;
      kind: 'RUN_LOCAL_CV';
      payload: {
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
      };
    }
  | {
      id: string;
      kind: 'PARSE_BUPI_ARCHIVE';
      payload: {
        fileName: string;
        bytes: Uint8Array | ArrayBuffer;
      };
    }
  | {
      id: string;
      kind: 'MAGNETIC_SNAP_20X20';
      payload: {
        patchRgbaBuffer?: ArrayBuffer;
        imageBitmap?: ImageBitmap;
        cropOriginX?: number;
        cropOriginY?: number;
        metersPerPixel?: number;
        minGradientThreshold?: number;
      };
    };

const cancelledJobIds = new Set<string>();

const workerGlobal = self as unknown as {
  onmessage: ((ev: MessageEvent<SpatialWorkerRequest>) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

function decodeImageBitmapViaOffscreenCanvas(
  bitmap: ImageBitmap,
  targetWidth: number,
  targetHeight: number,
  sx = 0,
  sy = 0
): Uint8ClampedArray | null {
  if (typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const canvas = new OffscreenCanvas(targetWidth, targetHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  if (sx > 0 || sy > 0) {
    ctx.drawImage(
      bitmap,
      sx,
      sy,
      targetWidth,
      targetHeight,
      0,
      0,
      targetWidth,
      targetHeight
    );
  } else {
    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
  }
  try {
    bitmap.close();
  } catch {
    // Ignore close errors
  }
  return ctx.getImageData(0, 0, targetWidth, targetHeight).data;
}

function runSobelMagneticSnap20x20(
  rgba: Uint8Array | Uint8ClampedArray,
  metersPerPixel = 0.25,
  minGradientThreshold = 28
): {
  snapped: boolean;
  windowSizePx: 20;
  deltaPxX: number;
  deltaPxY: number;
  gradientMagnitude: number;
  deltaEastM: number;
  deltaNorthM: number;
} {
  const W = 20;
  const H = 20;
  if (rgba.length < W * H * 4) {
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
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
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

workerGlobal.onmessage = (ev: MessageEvent<SpatialWorkerRequest>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.kind === 'CANCEL_JOB') {
    cancelledJobIds.add(msg.payload.targetJobId);
    if (cancelledJobIds.size > 128) {
      const oldest = cancelledJobIds.values().next().value;
      if (oldest) cancelledJobIds.delete(oldest);
    }
    return;
  }

  if (cancelledJobIds.has(msg.id)) {
    cancelledJobIds.delete(msg.id);
    workerGlobal.postMessage({ id: msg.id, ok: false, aborted: true, error: 'Aborted' });
    return;
  }

  try {
    if (msg.kind === 'COMPUTE_FGC') {
      const spatial = computeParcelFgc(msg.payload);
      workerGlobal.postMessage({ id: msg.id, ok: true, result: spatial });
      return;
    }

    if (msg.kind === 'MAGNETIC_SNAP_20X20') {
      let patch: Uint8Array | Uint8ClampedArray | null = null;
      if (msg.payload.imageBitmap) {
        patch = decodeImageBitmapViaOffscreenCanvas(
          msg.payload.imageBitmap,
          20,
          20,
          msg.payload.cropOriginX ?? 0,
          msg.payload.cropOriginY ?? 0
        );
      } else if (msg.payload.patchRgbaBuffer) {
        patch = new Uint8ClampedArray(msg.payload.patchRgbaBuffer);
      }
      const snapResult = patch
        ? runSobelMagneticSnap20x20(
            patch,
            msg.payload.metersPerPixel ?? 0.25,
            msg.payload.minGradientThreshold ?? 28
          )
        : {
            snapped: false,
            windowSizePx: 20 as const,
            deltaPxX: 0,
            deltaPxY: 0,
            gradientMagnitude: 0,
            deltaEastM: 0,
            deltaNorthM: 0,
          };
      workerGlobal.postMessage({ id: msg.id, ok: true, result: snapResult });
      return;
    }

    if (msg.kind === 'PARSE_BUPI_ARCHIVE') {
      const byteView =
        msg.payload.bytes instanceof Uint8Array
          ? msg.payload.bytes
          : new Uint8Array(msg.payload.bytes);
      const parsed = parseBupiArchiveBuffer(msg.payload.fileName, byteView);
      workerGlobal.postMessage({ id: msg.id, ok: true, result: parsed });
      return;
    }

    if (msg.kind === 'RUN_LOCAL_CV') {
      const grid =
        msg.payload.grid ?? computeParcelCvRasterGrid(msg.payload.parcelVertices, 24, 208);

      let rgba: Uint8Array | Uint8ClampedArray;
      let engineMode: 'REAL_ORTHOPHOTO_PIXEL_CV' | 'OFFLINE_SYNTHETIC_CV' =
        'OFFLINE_SYNTHETIC_CV';

      if (msg.payload.imageBitmap) {
        const decoded = decodeImageBitmapViaOffscreenCanvas(
          msg.payload.imageBitmap,
          grid.width,
          grid.height
        );
        if (decoded) {
          rgba = decoded;
          engineMode = 'REAL_ORTHOPHOTO_PIXEL_CV';
        } else {
          rgba = synthesizeDeterministicParcelOrthophotoRgba({
            grid,
            parcelVertices: msg.payload.parcelVertices,
            landClass: msg.payload.landClass,
            spatial: msg.payload.spatial,
            vectorContext: msg.payload.vectorContext,
          });
        }
      } else if (
        msg.payload.rgbaBuffer &&
        msg.payload.rgbaBuffer.byteLength >= grid.width * grid.height * 4
      ) {
        rgba = new Uint8ClampedArray(msg.payload.rgbaBuffer);
        engineMode = 'REAL_ORTHOPHOTO_PIXEL_CV';
      } else {
        rgba = synthesizeDeterministicParcelOrthophotoRgba({
          grid,
          parcelVertices: msg.payload.parcelVertices,
          landClass: msg.payload.landClass,
          spatial: msg.payload.spatial,
          vectorContext: msg.payload.vectorContext,
        });
      }

      if (cancelledJobIds.has(msg.id)) {
        cancelledJobIds.delete(msg.id);
        workerGlobal.postMessage({ id: msg.id, ok: false, aborted: true, error: 'Aborted' });
        return;
      }

      const nirBand = msg.payload.nirBuffer ? new Uint8Array(msg.payload.nirBuffer) : undefined;
      const lidarChmMeters = msg.payload.lidarChmBuffer
        ? new Float32Array(msg.payload.lidarChmBuffer)
        : undefined;

      const out = runOrthophotoPixelPipeline({
        rgba,
        nirBand,
        lidarChmMeters,
        grid,
        parcelVertices: msg.payload.parcelVertices,
        landClass: msg.payload.landClass,
        spatial: msg.payload.spatial,
        vectorContext: msg.payload.vectorContext,
        imagerySourceLabel:
          msg.payload.imagerySourceLabel ?? 'Mosaico Multiespectral Local (Web Worker Zero-Copy)',
        engineMode,
      });

      const overlayBuffer = out.overlayRgba.buffer;
      const maskBuffer = out.semanticMask.buffer;
      workerGlobal.postMessage(
        {
          id: msg.id,
          ok: true,
          result: out.analysis,
          overlayBuffer,
          maskBuffer,
        },
        [overlayBuffer, maskBuffer]
      );
    }
  } catch (err) {
    workerGlobal.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker calculation error',
    });
  }
};
