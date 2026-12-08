import type {
  CvDetectionSensitivity,
  LatLon,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  SpatialZoneBreakdown,
} from '../types/domain.ts';
import { computeParcelFgc } from './spatialEngine.ts';
import { synthesizeDeterministicCadastreContext } from './vectorContextIngestor.ts';
import {
  computeParcelCvRasterGrid,
  fuseCvDetectionsIntoVectorContext,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
} from './orthophotoCvPipeline.ts';
import { mergePreservingUserDefinedContext } from './assistedMapEditor.ts';

export type UnifiedDetectionPhaseId =
  | 'OSM_VECTOR'
  | 'MDT_SLOPE'
  | 'ORTHOPHOTO_CV'
  | 'BOOLEAN_FUSION';

export type UnifiedDetectionStepStatus = 'pending' | 'active' | 'done';

export interface UnifiedDetectionStepDescriptor {
  id: UnifiedDetectionPhaseId;
  stepNumber: number;
  titlePt: string;
  activeDetailPt: string;
  status: UnifiedDetectionStepStatus;
  summaryPt?: string;
}

export interface UnifiedDetectionProgressState {
  running: boolean;
  parcelId: string;
  activePhaseId: UnifiedDetectionPhaseId;
  activeStepNumber: number;
  totalSteps: 4;
  progressPct: number;
  activeTitlePt: string;
  activeDetailPt: string;
  isCustomCropUpload: boolean;
  steps: UnifiedDetectionStepDescriptor[];
}

export interface UnifiedDetectionPhaseMeta {
  id: UnifiedDetectionPhaseId;
  stepNumber: number;
  progressPct: number;
  titlePt: string;
  standardDetailPt: string;
  cropDetailPt?: string;
}

export const UNIFIED_DETECTION_PHASES: readonly UnifiedDetectionPhaseMeta[] = [
  {
    id: 'OSM_VECTOR',
    stepNumber: 1,
    progressPct: 18,
    titlePt: 'Elementos reais e redes (OSM / E-REDES / Vias e Linhas de Água)',
    standardDetailPt:
      'A consultar edifícios, servidões elétricas, estradas e linhas de água reais…',
  },
  {
    id: 'MDT_SLOPE',
    stepNumber: 2,
    progressPct: 44,
    titlePt: 'Topografia, altimetria e declive MDT',
    standardDetailPt:
      'A calcular cotas altimétricas, exposição da vertente e declive médio MDT…',
  },
  {
    id: 'ORTHOPHOTO_CV',
    stepNumber: 3,
    progressPct: 74,
    titlePt: 'Segmentação CV de ortofoto 25 cm (casas, telhados, piscinas e copas)',
    standardDetailPt:
      'A detetar telhados em telha/cimento, piscinas, copas arbóreas e mato na ortofoto 25 cm…',
    cropDetailPt:
      'A segmentar o recorte de ortofoto enviado (telhados, piscinas, copas e mato)…',
  },
  {
    id: 'BOOLEAN_FUSION',
    stepNumber: 4,
    progressPct: 94,
    titlePt: 'Fusão booleana EPSG:3763 e relatórios legais 0–2–10–50 m',
    standardDetailPt:
      'A fundir geometria em EPSG:3763 e atualizar faixas legais, Anexo I e biomassa…',
  },
] as const;

export function buildUnifiedDetectionProgressState(args: {
  parcelId: string;
  activePhaseId: UnifiedDetectionPhaseId;
  isCustomCropUpload?: boolean;
  completedSummaries?: Partial<Record<UnifiedDetectionPhaseId, string>>;
}): UnifiedDetectionProgressState {
  const isCrop = Boolean(args.isCustomCropUpload);
  const activeIndex = UNIFIED_DETECTION_PHASES.findIndex((p) => p.id === args.activePhaseId);
  const resolvedIndex = activeIndex >= 0 ? activeIndex : 0;
  const activeMeta = UNIFIED_DETECTION_PHASES[resolvedIndex];

  const steps: UnifiedDetectionStepDescriptor[] = UNIFIED_DETECTION_PHASES.map((meta, idx) => {
    const detail = isCrop && meta.cropDetailPt ? meta.cropDetailPt : meta.standardDetailPt;
    const status: UnifiedDetectionStepStatus =
      idx < resolvedIndex ? 'done' : idx === resolvedIndex ? 'active' : 'pending';
    return {
      id: meta.id,
      stepNumber: meta.stepNumber,
      titlePt: meta.titlePt,
      activeDetailPt: detail,
      status,
      summaryPt: args.completedSummaries?.[meta.id],
    };
  });

  const activeDetailPt =
    isCrop && activeMeta.cropDetailPt ? activeMeta.cropDetailPt : activeMeta.standardDetailPt;

  return {
    running: true,
    parcelId: args.parcelId,
    activePhaseId: activeMeta.id,
    activeStepNumber: activeMeta.stepNumber,
    totalSteps: 4,
    progressPct: activeMeta.progressPct,
    activeTitlePt: activeMeta.titlePt,
    activeDetailPt,
    isCustomCropUpload: isCrop,
    steps,
  };
}

export interface UnifiedDetectionNotices {
  vectorStatusNotice: {
    parcelId: string;
    summary: string;
    detectedAtTime: string;
  };
  slopeStatusNotice: {
    parcelId: string;
    summary: string;
  };
  cvStatusNotice?: {
    parcelId: string;
    summary: string;
    analyzedAtTime: string;
  };
}

export interface ExecuteUnifiedDetectionInput {
  parcel: ParcelRecord;
  isOnline: boolean;
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  runLocalCvFn?: (args: {
    parcelVertices: LatLon[];
    landClass: ParcelRecord['landClass'];
    spatial: SpatialZoneBreakdown;
    vectorContext: ParcelVectorContext;
  }) => Promise<ParcelOrthophotoCvAnalysis>;
  croppedImageBase64?: string;
  customBboxWgs84?: [number, number, number, number];
  cvSensitivity?: CvDetectionSensitivity;
  fuseIntoBoolean?: boolean;
  minPhaseDwellMs?: number;
  nowIsoFn?: () => string;
  onProgress?: (state: UnifiedDetectionProgressState) => void;
}

export interface ExecuteUnifiedDetectionResult {
  ok: boolean;
  parcel: ParcelRecord;
  cropErrorPt?: string;
  notices: UnifiedDetectionNotices;
}

async function waitRemainingPhaseDwell(phaseStartedMs: number, minPhaseDwellMs: number): Promise<void> {
  if (minPhaseDwellMs <= 0) return;
  const elapsed = Date.now() - phaseStartedMs;
  const remaining = minPhaseDwellMs - elapsed;
  if (remaining > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, remaining);
    });
  }
}

export async function executeUnifiedParcelDetection(
  input: ExecuteUnifiedDetectionInput
): Promise<ExecuteUnifiedDetectionResult> {
  const {
    parcel,
    isOnline,
    fetchFn,
    runLocalCvFn,
    croppedImageBase64,
    customBboxWgs84,
    onProgress,
  } = input;

  const isCustomCropUpload = Boolean(croppedImageBase64);
  const cvSensitivity: CvDetectionSensitivity =
    input.cvSensitivity ?? parcel.cvAnalysis?.cvSensitivity ?? 'BALANCED';
  const shouldFuse = input.fuseIntoBoolean ?? true;
  const minPhaseDwellMs = input.minPhaseDwellMs ?? 200;
  const getUtcTimeTag = () => (input.nowIsoFn ? input.nowIsoFn() : new Date().toISOString()).slice(11, 19) + ' UTC';

  const completedSummaries: Partial<Record<UnifiedDetectionPhaseId, string>> = {};
  let workingParcel: ParcelRecord = { ...parcel };

  const emitPhase = (activePhaseId: UnifiedDetectionPhaseId) => {
    onProgress?.(
      buildUnifiedDetectionProgressState({
        parcelId: parcel.id,
        activePhaseId,
        isCustomCropUpload,
        completedSummaries: { ...completedSummaries },
      })
    );
  };

  // =========================================================================
  // FASE 1/4: Contexto Vetorial Real (OSM Overpass / E-REDES / Vias / Água)
  // =========================================================================
  const phase1Start = Date.now();
  emitPhase('OSM_VECTOR');

  let stage1VectorContext: ParcelVectorContext | null = null;
  let stage1Spatial: SpatialZoneBreakdown | null = null;
  let effectiveHasEredes = workingParcel.hasEredesLine;
  let effectiveEredesType = workingParcel.eredesType;

  if (isOnline) {
    try {
      const res = await fetchFn('/api/spatial/vector-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: workingParcel.id,
          vertices: workingParcel.vertices,
          buildingCenter: workingParcel.buildingCenter,
          landClass: workingParcel.landClass,
          hasEredesLine: workingParcel.hasEredesLine,
          eredesType: workingParcel.eredesType,
          hasProtectedOaks: workingParcel.hasProtectedOaks,
          existingContext: workingParcel.vectorContext,
          forceRefresh: true,
          autoDetectFromOrthophoto: false,
        }),
      });
      if (res.ok) {
        const payload = (await res.json()) as {
          vectorContext?: ParcelVectorContext;
          spatial?: SpatialZoneBreakdown;
          effectiveHasEredes?: boolean;
          effectiveEredesType?: ParcelRecord['eredesType'];
        };
        if (payload.vectorContext && payload.spatial) {
          stage1VectorContext = mergePreservingUserDefinedContext(
            payload.vectorContext,
            workingParcel.vectorContext
          );
          if (typeof payload.effectiveHasEredes === 'boolean') {
            effectiveHasEredes = payload.effectiveHasEredes;
          }
          if (payload.effectiveEredesType) {
            effectiveEredesType = payload.effectiveEredesType;
          }
          stage1Spatial =
            stage1VectorContext === payload.vectorContext
              ? payload.spatial
              : computeParcelFgc({
                  vertices: workingParcel.vertices,
                  buildingCenter: workingParcel.buildingCenter,
                  landClass: workingParcel.landClass,
                  hasEredesLine: effectiveHasEredes,
                  eredesType: effectiveEredesType,
                  vectorContext: stage1VectorContext,
                });
        }
      }
    } catch {
      // Fallback handled deterministically below
    }
  }

  if (!stage1VectorContext || !stage1Spatial) {
    const autoSynth = synthesizeDeterministicCadastreContext({
      parcelVertices: workingParcel.vertices,
      buildingCenter: workingParcel.buildingCenter,
      hasEredesLine: workingParcel.hasEredesLine,
      eredesType: workingParcel.eredesType,
      hasProtectedOaks: workingParcel.hasProtectedOaks,
    });
    stage1VectorContext = mergePreservingUserDefinedContext(autoSynth, workingParcel.vectorContext);
    stage1Spatial = computeParcelFgc({
      vertices: workingParcel.vertices,
      buildingCenter: workingParcel.buildingCenter,
      landClass: workingParcel.landClass,
      hasEredesLine: effectiveHasEredes,
      eredesType: effectiveEredesType,
      vectorContext: stage1VectorContext,
    });
  }

  workingParcel = {
    ...workingParcel,
    hasEredesLine: effectiveHasEredes,
    eredesType: effectiveEredesType,
    vectorContext: stage1VectorContext,
    spatial: stage1Spatial,
  };

  const vectorDetectedAtTime = getUtcTimeTag();
  const vectorNotice = {
    parcelId: parcel.id,
    summary: stage1VectorContext.sourceSummaryPt,
    detectedAtTime: vectorDetectedAtTime,
  };
  completedSummaries.OSM_VECTOR = `${stage1VectorContext.buildings.length} edifícios · ${stage1VectorContext.easements.length} servidões`;
  await waitRemainingPhaseDwell(phase1Start, minPhaseDwellMs);

  // =========================================================================
  // FASE 2/4: Topografia, Altimetria & Declive MDT
  // =========================================================================
  const phase2Start = Date.now();
  emitPhase('MDT_SLOPE');

  let slopeSummaryPt = workingParcel.elevationMeta
    ? `Declive MDT ${workingParcel.avgSlopePct}% · Alt. ${workingParcel.elevationMeta.minElevationM}–${workingParcel.elevationMeta.maxElevationM} m (desnível ${workingParcel.elevationMeta.reliefM} m) · ${workingParcel.elevationMeta.aspectLabelPt}`
    : `Declive ${workingParcel.avgSlopePct}% mantido localmente.`;

  if (isOnline) {
    try {
      const resp = await fetchFn('/api/spatial/elevation-slope', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: workingParcel.id,
          vertices: workingParcel.vertices,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          avgSlopePct?: number;
          elevationMeta?: ParcelRecord['elevationMeta'];
        };
        if (typeof data.avgSlopePct === 'number' && data.elevationMeta) {
          workingParcel = {
            ...workingParcel,
            avgSlopePct: data.avgSlopePct,
            elevationMeta: data.elevationMeta,
          };
          slopeSummaryPt = `Declive MDT ${data.avgSlopePct}% · Alt. ${data.elevationMeta.minElevationM}–${data.elevationMeta.maxElevationM} m (desnível ${data.elevationMeta.reliefM} m) · ${data.elevationMeta.aspectLabelPt}`;
        }
      }
    } catch {
      // Keep local slope summary
    }
  }

  const slopeNotice = {
    parcelId: parcel.id,
    summary: slopeSummaryPt,
  };
  completedSummaries.MDT_SLOPE = `Declive ${workingParcel.avgSlopePct}%${
    workingParcel.elevationMeta
      ? ` · ${workingParcel.elevationMeta.minElevationM}–${workingParcel.elevationMeta.maxElevationM} m`
      : ''
  }`;
  await waitRemainingPhaseDwell(phase2Start, minPhaseDwellMs);

  // =========================================================================
  // FASE 3/4: Segmentação CV de Ortofoto 25 cm
  // =========================================================================
  const phase3Start = Date.now();
  emitPhase('ORTHOPHOTO_CV');

  let nextCv: ParcelOrthophotoCvAnalysis | null = null;
  let postCvVectorContext: ParcelVectorContext = stage1VectorContext;
  let postCvSpatial: SpatialZoneBreakdown = workingParcel.spatial;
  let telemetrySummary: string | null = null;

  if (isOnline) {
    const endpoint = croppedImageBase64
      ? '/api/spatial/orthophoto-cv/crop'
      : '/api/spatial/orthophoto-cv';
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: workingParcel.id,
          vertices: workingParcel.vertices,
          buildingCenter: workingParcel.buildingCenter,
          landClass: workingParcel.landClass,
          hasEredesLine: workingParcel.hasEredesLine,
          eredesType: workingParcel.eredesType,
          vectorContext: stage1VectorContext,
          croppedImageBase64,
          bboxWgs84: customBboxWgs84,
          cvSensitivity,
          fuseIntoBoolean: shouldFuse,
          forceRefresh: true,
        }),
      });
      if (res.ok) {
        const payload = (await res.json()) as {
          cvAnalysis?: ParcelOrthophotoCvAnalysis;
          vectorContext?: ParcelVectorContext;
          spatial?: SpatialZoneBreakdown;
          telemetry?: {
            usedRemoteService?: boolean;
            elapsedMs?: number;
            sourceModels?: string[];
          } | null;
        };
        if (payload.cvAnalysis) {
          nextCv = payload.cvAnalysis;
          if (payload.vectorContext) {
            postCvVectorContext = mergePreservingUserDefinedContext(
              payload.vectorContext,
              workingParcel.vectorContext
            );
          }
          if (payload.spatial) {
            postCvSpatial = payload.spatial;
          }
          if (payload.telemetry?.usedRemoteService) {
            const secs = ((payload.telemetry.elapsedMs ?? 0) / 1000).toFixed(1);
            const modelTag = payload.telemetry.sourceModels?.join(' + ') || nextCv.modelProfile;
            telemetrySummary = `Inferência remota (${modelTag}) · ${nextCv.detectedRoofs.length} casas · ${nextCv.detectedPools?.length ?? 0} piscinas · ${nextCv.crowns.length} copas · ${secs} s`;
          }
        }
      } else if (croppedImageBase64) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        return {
          ok: false,
          parcel: workingParcel,
          cropErrorPt: errJson.error ?? 'Falha ao analisar o recorte da ortofoto.',
          notices: {
            vectorStatusNotice: vectorNotice,
            slopeStatusNotice: slopeNotice,
          },
        };
      }
    } catch {
      if (croppedImageBase64) {
        return {
          ok: false,
          parcel: workingParcel,
          cropErrorPt: 'Falha de ligação ao analisar o recorte da ortofoto.',
          notices: {
            vectorStatusNotice: vectorNotice,
            slopeStatusNotice: slopeNotice,
          },
        };
      }
    }
  }

  if (!nextCv) {
    if (runLocalCvFn) {
      try {
        nextCv = await runLocalCvFn({
          parcelVertices: workingParcel.vertices,
          landClass: workingParcel.landClass,
          spatial: postCvSpatial,
          vectorContext: postCvVectorContext,
        });
      } catch {
        nextCv = null;
      }
    }
    if (!nextCv) {
      const grid = computeParcelCvRasterGrid(workingParcel.vertices, 28, 224);
      const synthRgba = synthesizeDeterministicParcelOrthophotoRgba({
        grid,
        parcelVertices: workingParcel.vertices,
        landClass: workingParcel.landClass,
        spatial: postCvSpatial,
        vectorContext: postCvVectorContext,
      });
      nextCv = runOrthophotoPixelPipeline({
        rgba: synthRgba,
        grid,
        parcelVertices: workingParcel.vertices,
        landClass: workingParcel.landClass,
        spatial: postCvSpatial,
        vectorContext: postCvVectorContext,
        imagerySourceLabel: 'Ortofoto Sintética Georreferenciada EPSG:3763 (Offline)',
        engineMode: 'OFFLINE_SYNTHETIC_CV',
        cvSensitivity,
      }).analysis;
    }
  }

  completedSummaries.ORTHOPHOTO_CV = `${nextCv.detectedRoofs.length} coberturas · ${nextCv.detectedPools?.length ?? 0} piscinas · ${nextCv.crowns.length} copas`;
  await waitRemainingPhaseDwell(phase3Start, minPhaseDwellMs);

  // =========================================================================
  // FASE 4/4: Fusão Booleana EPSG:3763 & Recálculo Completo de Relatórios
  // =========================================================================
  const phase4Start = Date.now();
  emitPhase('BOOLEAN_FUSION');

  let finalVectorContext = postCvVectorContext;
  let finalCv = nextCv;
  let finalSpatial = postCvSpatial;

  if (shouldFuse && !finalCv.fusedIntoVectorContext) {
    const fused = fuseCvDetectionsIntoVectorContext({
      existingContext: finalVectorContext,
      cvAnalysis: finalCv,
      parcelVertices: workingParcel.vertices,
    });
    finalVectorContext = mergePreservingUserDefinedContext(
      fused.vectorContext,
      workingParcel.vectorContext
    );
    finalSpatial = computeParcelFgc({
      vertices: workingParcel.vertices,
      buildingCenter: workingParcel.buildingCenter,
      landClass: workingParcel.landClass,
      hasEredesLine: workingParcel.hasEredesLine,
      eredesType: workingParcel.eredesType,
      vectorContext: finalVectorContext,
    });
    finalCv = {
      ...finalCv,
      unmappedRoofsCount: 0,
      fusedIntoVectorContext: true,
      detectedRoofs: finalCv.detectedRoofs.map((r) => ({ ...r, isUnmappedInOsm: false })),
    };
  } else {
    const preserved = mergePreservingUserDefinedContext(
      finalVectorContext,
      workingParcel.vectorContext
    );
    if (preserved !== finalVectorContext) {
      finalVectorContext = preserved;
      finalSpatial = computeParcelFgc({
        vertices: workingParcel.vertices,
        buildingCenter: workingParcel.buildingCenter,
        landClass: workingParcel.landClass,
        hasEredesLine: workingParcel.hasEredesLine,
        eredesType: workingParcel.eredesType,
        vectorContext: finalVectorContext,
      });
    }
  }

  const finalParcel: ParcelRecord = {
    ...workingParcel,
    vectorContext: finalVectorContext,
    cvAnalysis: finalCv,
    spatial: finalSpatial,
  };

  const cvAnalyzedAtTime = getUtcTimeTag();
  const cvSummaryPt =
    telemetrySummary ??
    `${finalCv.imagerySourceLabel} · ${finalCv.detectedRoofs.length} casas · ${finalCv.detectedPools?.length ?? 0} piscinas · ${finalCv.crowns.length} copas`;

  completedSummaries.BOOLEAN_FUSION = `Faixas 0–2–10–50 m atualizadas (${finalSpatial.mandatoryCleanAreaM2.toFixed(0)} m² obrigatórios)`;
  await waitRemainingPhaseDwell(phase4Start, minPhaseDwellMs);

  return {
    ok: true,
    parcel: finalParcel,
    notices: {
      vectorStatusNotice: {
        parcelId: parcel.id,
        summary: finalVectorContext.sourceSummaryPt,
        detectedAtTime: vectorDetectedAtTime,
      },
      slopeStatusNotice: slopeNotice,
      cvStatusNotice: {
        parcelId: parcel.id,
        summary: cvSummaryPt,
        analyzedAtTime: cvAnalyzedAtTime,
      },
    },
  };
}
