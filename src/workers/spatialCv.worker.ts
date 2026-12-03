import { computeParcelFgc } from '../lib/spatialEngine.ts';
import {
  computeParcelCvRasterGrid,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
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
      };
    };

const workerGlobal = self as unknown as {
  onmessage: ((ev: MessageEvent<SpatialWorkerRequest>) => void) | null;
  postMessage: (msg: unknown) => void;
};

workerGlobal.onmessage = (ev: MessageEvent<SpatialWorkerRequest>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  try {
    if (msg.kind === 'COMPUTE_FGC') {
      const spatial = computeParcelFgc(msg.payload);
      workerGlobal.postMessage({ id: msg.id, ok: true, result: spatial });
      return;
    }
    if (msg.kind === 'RUN_LOCAL_CV') {
      const grid = computeParcelCvRasterGrid(msg.payload.parcelVertices, 24, 208);
      const rgba = synthesizeDeterministicParcelOrthophotoRgba({
        grid,
        parcelVertices: msg.payload.parcelVertices,
        landClass: msg.payload.landClass,
        spatial: msg.payload.spatial,
        vectorContext: msg.payload.vectorContext,
      });
      const out = runOrthophotoPixelPipeline({
        rgba,
        grid,
        parcelVertices: msg.payload.parcelVertices,
        landClass: msg.payload.landClass,
        spatial: msg.payload.spatial,
        vectorContext: msg.payload.vectorContext,
        imagerySourceLabel: 'Mosaico Multiespectral Local (Web Worker)',
        engineMode: 'OFFLINE_SYNTHETIC_CV',
      });
      workerGlobal.postMessage({ id: msg.id, ok: true, result: out.analysis });
    }
  } catch (err) {
    workerGlobal.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker calculation error',
    });
  }
};
