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
    };

const cancelledJobIds = new Set<string>();

const workerGlobal = self as unknown as {
  onmessage: ((ev: MessageEvent<SpatialWorkerRequest>) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

function decodeImageBitmapViaOffscreenCanvas(
  bitmap: ImageBitmap,
  targetWidth: number,
  targetHeight: number
): Uint8ClampedArray | null {
  if (typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const canvas = new OffscreenCanvas(targetWidth, targetHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
  try {
    bitmap.close();
  } catch {
    // Ignore close errors
  }
  return ctx.getImageData(0, 0, targetWidth, targetHeight).data;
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
