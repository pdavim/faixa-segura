import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { lazyWithRetry } from '../lib/lazyWithRetry.tsx';
import type L from 'leaflet';
import type {
  ActiveFireIncident,
  CvDetectionSensitivity,
  GeohashGroupBuyCircle,
  LatLon,
  MunicipalityInfo,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  RoofMaterialType,
  SpatialZoneBreakdown,
  StormAlertIncident,
} from '../types/domain.ts';
import { computeParcelFgc } from '../lib/spatialEngine.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { synthesizeDeterministicCadastreContext } from '../lib/vectorContextIngestor.ts';
import { computeTopographicChimneyRothermel300m } from '../lib/parcelHazardMonitor.ts';
import {
  fuseCvDetectionsIntoVectorContext,
} from '../lib/orthophotoCvPipeline.ts';
import { runLocalCvOffThread } from '../lib/spatialWorkerClient.ts';
import {
  executeUnifiedParcelDetection,
  type UnifiedDetectionProgressState,
} from '../lib/unifiedParcelDetection.ts';
import {
  clearAllPolygonVertices,
  removePolygonVertexAt,
} from '../lib/userWorkspaceStore.ts';
import {
  commitAssistedMapDraft,
  resetParcelToAutomaticContext,
  type AssistedSubTool,
  type BuildingDrawStyle,
  type EasementPresetCode,
  type ExemptPresetCode,
} from '../lib/assistedMapEditor.ts';
import type { MapTileStyle } from '../lib/offlineTileCache.ts';
import { useOnlineStatus } from '../hooks/usePWAInstall.ts';
import { useCadastralSnapAndBatch } from '../hooks/useCadastralSnapAndBatch.ts';
import { ChevronRight, Layers } from 'lucide-react';
import type { ParcelWorkspacePane } from '../lib/mapHudState.ts';
import type { VisibleMapLayers } from './map/OrthoLayerSwitcher.tsx';
import { MapCanvasCore, type MapToolMode } from './map/MapCanvasCore.tsx';
import {
  ParcelCascadeHeaderBar,
  ParcelCascadeToolbar,
} from './map/ParcelCascadeToolbar.tsx';
import { BatchMultiParcelImportModal } from './map/BatchMultiParcelImportModal.tsx';
import { ZonesLegendDrawer } from './map/ZonesLegendDrawer.tsx';

const LazyAssistedHitlPanel = lazyWithRetry(
  () => import('./AssistedHitlPanel.tsx').then((m) => ({ default: m.AssistedHitlPanel })),
  'Edição Assistida'
);

const LazyFieldBoundaryWalkerModal = lazyWithRetry(
  () => import('./FieldBoundaryWalkerModal.tsx').then((m) => ({ default: m.FieldBoundaryWalkerModal })),
  ' GPS de Campo'
);

const LazyFieldCartographyStudioModal = lazyWithRetry(
  () =>
    import('./map/FieldCartographyStudioModal.tsx').then((m) => ({
      default: m.FieldCartographyStudioModal,
    })),
  'Cartografia de Campo PWA'
);

interface MapZonesViewProps {
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  municipalities: MunicipalityInfo[];
  fires: ActiveFireIncident[];
  storms?: StormAlertIncident[];
  proximityAlertRadiusKm?: number;
  onSelectParcel: (parcelId: string) => void;
  onCreateParcel: (newParcel: ParcelRecord) => void;
  onUpdateParcel?: (updatedParcel: ParcelRecord) => void;
  onNavigateTab: (tab: 'today' | 'map' | 'certify' | 'providers' | 'docs', subMode?: string) => void;
}

export const MapZonesView: React.FC<MapZonesViewProps> = ({
  parcels,
  activeParcel,
  municipalities,
  fires,
  storms = [],
  proximityAlertRadiusKm = 15,
  onSelectParcel,
  onCreateParcel,
  onUpdateParcel,
  onNavigateTab,
}) => {
  const mapInstanceRef = useRef<L.Map | null>(null);
  const isOnline = useOnlineStatus();

  const [workspacePane, setWorkspacePane] = useState<ParcelWorkspacePane>('MAP');
  const [baseMapStyle, setBaseMapStyle] = useState<MapTileStyle>('ORTHOPHOTO');
  const [mapToolMode, setMapToolMode] = useState<MapToolMode>('INSPECT');
  const [terrain3dMode, setTerrain3dMode] = useState<boolean>(false);
  const [visibleLayers, setVisibleLayers] = useState<VisibleMapLayers>({
    zones675: true,
    eredes: true,
    exempt: true,
    neighborRisk: true,
    detectedContext: true,
    orthophotoCv: true,
    hazardPerimeter: true,
    groupBuyRadar: true,
    rothermelCorridor: true,
  });

  const [groupBuyCircles, setGroupBuyCircles] = useState<GeohashGroupBuyCircle[]>([]);
  const [drawnVertices, setDrawnVertices] = useState<LatLon[]>([]);
  const [drawVertexActionMode, setDrawVertexActionMode] = useState<'ADD_EDIT' | 'DELETE_VERTEX'>(
    'ADD_EDIT'
  );
  const [drawError, setDrawError] = useState<string | null>(null);
  const [selectedZoneCallout, setSelectedZoneCallout] = useState<string | null>(null);
  const [walkerModalOpen, setWalkerModalOpen] = useState(false);
  const [fieldCartographyOpen, setFieldCartographyOpen] = useState(false);

  const {
    snapResolution,
    setSnapResolution,
    snapLoading,
    snapSelectedCandidateIndex,
    setSnapSelectedCandidateIndex,
    batchArchiveResult,
    setBatchArchiveResult,
    handleResolveSnapPoint,
    handleConfirmSnapOwnParcel,
    handleAssignSnapNeighborParcel,
    handleImportSelectedBatchParcels,
  } = useCadastralSnapAndBatch({
    activeParcel,
    municipalities,
    isOnline,
    mapInstanceRef,
    onSelectParcel,
    onCreateParcel,
    onUpdateParcel,
    onNavigateTab,
    setMapToolMode,
  });

  const [detectionProgress, setDetectionProgress] =
    useState<UnifiedDetectionProgressState | null>(null);
  const [vectorStatusNotice, setVectorStatusNotice] = useState<{
    parcelId: string;
    summary: string;
    detectedAtTime: string;
  } | null>(null);
  const [slopeStatusNotice, setSlopeStatusNotice] = useState<{
    parcelId: string;
    summary: string;
  } | null>(null);
  const [cvStatusNotice, setCvStatusNotice] = useState<{
    parcelId: string;
    summary: string;
    analyzedAtTime: string;
  } | null>(null);
  const [cvCropError, setCvCropError] = useState<string | null>(null);
  const [remoteCvHealth, setRemoteCvHealth] = useState<{
    reachable: boolean;
    configured: boolean;
    workers?: number;
    executionMode?: string;
    latencyMs?: number;
  } | null>(null);

  const [assistedSubTool, setAssistedSubTool] = useState<AssistedSubTool>('REVIEW');
  const [assistedBldgStyle, setAssistedBldgStyle] = useState<BuildingDrawStyle>('STAMP_1CLICK');
  const [assistedRoofMaterial, setAssistedRoofMaterial] =
    useState<RoofMaterialType>('TERRACOTTA_TILE');
  const [assistedBldgLabel, setAssistedBldgLabel] = useState('');
  const [assistedRedrawTargetId, setAssistedRedrawTargetId] = useState<string | null>(null);
  const [assistedEasementPreset, setAssistedEasementPreset] =
    useState<EasementPresetCode>('EREDES_MT');
  const [assistedEasementWidthM, setAssistedEasementWidthM] = useState<number>(4.25);
  const [assistedExemptPreset, setAssistedExemptPreset] =
    useState<ExemptPresetCode>('RIPARIAN_WATERWAY');
  const [assistedExemptWidthM, setAssistedExemptWidthM] = useState<number>(5);
  const [assistedDraftPoints, setAssistedDraftPoints] = useState<LatLon[]>([]);
  const [assistedSelectedId, setAssistedSelectedId] = useState<string | null>(null);
  const [assistedFeedback, setAssistedFeedback] = useState<string | null>(null);
  const [assistedUndoStack, setAssistedUndoStack] = useState<ParcelRecord[]>([]);

  const rothermelModel = useMemo(
    () => computeTopographicChimneyRothermel300m(activeParcel),
    [activeParcel]
  );

  useEffect(() => {
    let cancelled = false;
    void authFetch(`/api/v1/marketplace/group-buy?parcelId=${encodeURIComponent(activeParcel.id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            mapCircles?: GeohashGroupBuyCircle[];
            activeCircle?: GeohashGroupBuyCircle;
          } | null
        ) => {
          if (cancelled || !data) return;
          if (Array.isArray(data.mapCircles) && data.mapCircles.length > 0) {
            setGroupBuyCircles(data.mapCircles);
          } else if (data.activeCircle) {
            setGroupBuyCircles([data.activeCircle]);
          } else {
            setGroupBuyCircles([]);
          }
        }
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel.id]);

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    void authFetch('/api/spatial/orthophoto-cv/health')
      .then(async (resp) => {
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as {
          reachable?: boolean;
          configured?: boolean;
          workers?: number;
          executionMode?: string;
          latencyMs?: number;
        };
        if (!cancelled) {
          setRemoteCvHealth({
            reachable: Boolean(data.reachable),
            configured: Boolean(data.configured),
            workers: data.workers,
            executionMode: data.executionMode,
            latencyMs: data.latencyMs,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOnline]);

  useEffect(() => {
    setSelectedZoneCallout(null);
    setAssistedDraftPoints([]);
    setAssistedRedrawTargetId(null);
    setAssistedSelectedId(null);
    setAssistedFeedback(null);
    setAssistedUndoStack([]);
  }, [activeParcel.id]);

  useEffect(() => {
    if (drawnVertices.length === 0 && drawVertexActionMode === 'DELETE_VERTEX') {
      setDrawVertexActionMode('ADD_EDIT');
    }
  }, [drawnVertices.length, drawVertexActionMode]);

  useEffect(() => {
    if (workspacePane !== 'MAP') return;
    const rafId = window.requestAnimationFrame(() => {
      mapInstanceRef.current?.invalidateSize();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [workspacePane]);

  const commitAssistedParcelMutation = useCallback(
    (nextParcel: ParcelRecord, feedbackPt: string) => {
      setAssistedUndoStack((prev) => [activeParcel, ...prev].slice(0, 10));
      onUpdateParcel?.(nextParcel);
      setAssistedFeedback(feedbackPt);
      setVisibleLayers((prev) => ({
        ...prev,
        zones675: true,
        eredes: true,
        exempt: true,
        detectedContext: true,
      }));
    },
    [activeParcel, onUpdateParcel]
  );

  const handleDeleteDrawnVertexAt = useCallback((indexToRemove: number) => {
    setDrawError(null);
    setDrawnVertices((prev) => removePolygonVertexAt(prev, indexToRemove));
  }, []);

  const handleClearAllDrawnVertices = useCallback(() => {
    setDrawError(null);
    setDrawnVertices(clearAllPolygonVertices());
    setDrawVertexActionMode('ADD_EDIT');
  }, []);


  const handleRunUnifiedDetection = async (opts?: {
    croppedImageBase64?: string;
    customBboxWgs84?: [number, number, number, number];
    cvSensitivity?: CvDetectionSensitivity;
    fuseIntoBoolean?: boolean;
  }) => {
    if (detectionProgress?.running) return;
    setCvCropError(null);
    const shouldFuse = opts?.fuseIntoBoolean ?? true;

    try {
      const result = await executeUnifiedParcelDetection({
        parcel: activeParcel,
        isOnline,
        fetchFn: authFetch,
        runLocalCvFn: runLocalCvOffThread,
        croppedImageBase64: opts?.croppedImageBase64,
        customBboxWgs84: opts?.customBboxWgs84,
        cvSensitivity: opts?.cvSensitivity,
        fuseIntoBoolean: shouldFuse,
        minPhaseDwellMs: 220,
        onProgress: (state) => {
          setDetectionProgress(state);
        },
      });

      onUpdateParcel?.(result.parcel);
      setVectorStatusNotice(result.notices.vectorStatusNotice);
      setSlopeStatusNotice(result.notices.slopeStatusNotice);

      if (!result.ok && result.cropErrorPt) {
        setCvCropError(result.cropErrorPt);
        return;
      }

      if (result.notices.cvStatusNotice) {
        setCvStatusNotice(result.notices.cvStatusNotice);
      }

      setVisibleLayers((prev) => ({
        ...prev,
        orthophotoCv: true,
        eredes: true,
        exempt: true,
        detectedContext: true,
        ...(shouldFuse ? { zones675: true } : {}),
      }));
    } finally {
      setDetectionProgress(null);
    }
  };

  const handleFuseCvIntoBoolean = () => {
    if (!activeParcel.cvAnalysis) return;
    const baseCtx =
      activeParcel.vectorContext ??
      synthesizeDeterministicCadastreContext({
        parcelVertices: activeParcel.vertices,
        buildingCenter: activeParcel.buildingCenter,
        hasEredesLine: activeParcel.hasEredesLine,
        eredesType: activeParcel.eredesType,
        hasProtectedOaks: activeParcel.hasProtectedOaks,
      });
    const fused = fuseCvDetectionsIntoVectorContext({
      existingContext: baseCtx,
      cvAnalysis: activeParcel.cvAnalysis,
      parcelVertices: activeParcel.vertices,
    });
    const recomputedSpatial = computeParcelFgc({
      vertices: activeParcel.vertices,
      buildingCenter: activeParcel.buildingCenter,
      landClass: activeParcel.landClass,
      hasEredesLine: activeParcel.hasEredesLine,
      eredesType: activeParcel.eredesType,
      vectorContext: fused.vectorContext,
    });
    const updatedCv: ParcelOrthophotoCvAnalysis = {
      ...activeParcel.cvAnalysis,
      unmappedRoofsCount: 0,
      fusedIntoVectorContext: true,
      detectedRoofs: activeParcel.cvAnalysis.detectedRoofs.map((r) => ({ ...r, isUnmappedInOsm: false })),
    };
    onUpdateParcel?.({
      ...activeParcel,
      vectorContext: fused.vectorContext,
      cvAnalysis: updatedCv,
      spatial: recomputedSpatial,
    });
    setVisibleLayers((prev) => ({ ...prev, zones675: true, detectedContext: true }));
    setCvStatusNotice({
      parcelId: activeParcel.id,
      summary:
        fused.addedBuildingsCount > 0 || fused.addedPoolsCount > 0
          ? `${fused.addedBuildingsCount} casa(s) e ${fused.addedPoolsCount} piscina(s) CV fundidas em EPSG:3763`
          : 'Geometria CV sincronizada com as faixas booleanas EPSG:3763',
      analyzedAtTime: new Date().toISOString().slice(11, 19) + ' UTC',
    });
  };

  const handleCommitAssistedDraft = () => {
    const res = commitAssistedMapDraft({
      parcel: activeParcel,
      subTool: assistedSubTool,
      draftPoints: assistedDraftPoints,
      redrawTargetId: assistedRedrawTargetId,
      roofMaterial: assistedRoofMaterial,
      customDraftLabel: assistedBldgLabel.trim() || undefined,
      easementPreset: assistedEasementPreset,
      easementHalfWidthM: assistedEasementWidthM,
      exemptPreset: assistedExemptPreset,
      exemptHalfWidthM: assistedExemptWidthM,
    });
    if (!res) return;
    setAssistedDraftPoints([]);
    setAssistedRedrawTargetId(null);
    setAssistedBldgLabel('');
    if (res.selectId !== undefined) setAssistedSelectedId(res.selectId);
    commitAssistedParcelMutation(res.parcel, res.statusMessagePt);
  };

  const handleUndoAssistedEdit = () => {
    if (assistedUndoStack.length === 0) return;
    const [previousSnapshot, ...rest] = assistedUndoStack;
    setAssistedUndoStack(rest);
    onUpdateParcel?.(previousSnapshot);
    setAssistedFeedback('Última edição assistida anulada e geometria EPSG:3763 restaurada.');
  };

  const handleResetAssistedToAuto = () => {
    const next = resetParcelToAutomaticContext(activeParcel);
    commitAssistedParcelMutation(
      next,
      'Edições manuais removidas — contexto vetorial e CV repostos para a base automática.'
    );
  };

  return (
    <div className="space-y-4">
      <ParcelCascadeHeaderBar
        activeParcel={activeParcel}
        mapToolMode={mapToolMode}
        baseMapStyle={baseMapStyle}
        terrain3dMode={terrain3dMode}
        workspacePane={workspacePane}
        onChangeWorkspacePane={setWorkspacePane}
        onOpenFieldCartographyModal={() => setFieldCartographyOpen(true)}
      />

      {/* MAP VIEW (kept mounted and toggled via hidden/block so Leaflet preserves tiles & viewport) */}
      <div
        data-testid="parcel-map-workspace-pane"
        className={workspacePane === 'MAP' ? 'space-y-4' : 'hidden'}
      >
        {mapToolMode !== 'ASSISTED' && assistedFeedback && (
          <div
            role="status"
            data-testid="field-survey-saved-banner"
            className="rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-800/70 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950 dark:text-emerald-200"
          >
            <span className="font-semibold">{assistedFeedback}</span>
            {assistedUndoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndoAssistedEdit}
                className="min-h-[34px] px-3 py-1 rounded-xl border border-emerald-400 dark:border-emerald-700 font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 whitespace-nowrap"
              >
                Anular Alteração
              </button>
            )}
          </div>
        )}

        {mapToolMode === 'ASSISTED' && (
          <Suspense
            fallback={
              <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 text-xs font-semibold text-slate-500">
                A carregar editor assistido…
              </div>
            }
          >
            <LazyAssistedHitlPanel
              activeParcel={activeParcel}
              subTool={assistedSubTool}
              onSelectSubTool={(tool) => {
                setAssistedSubTool(tool);
                setAssistedRedrawTargetId(null);
                setAssistedDraftPoints([]);
              }}
              buildingDrawStyle={assistedBldgStyle}
              onChangeBuildingDrawStyle={(style) => {
                setAssistedBldgStyle(style);
                setAssistedDraftPoints([]);
              }}
              roofMaterial={assistedRoofMaterial}
              onChangeRoofMaterial={setAssistedRoofMaterial}
              buildingCustomLabel={assistedBldgLabel}
              onChangeBuildingCustomLabel={setAssistedBldgLabel}
              redrawTargetId={assistedRedrawTargetId}
              onSetRedrawTargetId={setAssistedRedrawTargetId}
              easementPreset={assistedEasementPreset}
              onChangeEasementPreset={setAssistedEasementPreset}
              easementHalfWidthM={assistedEasementWidthM}
              onChangeEasementHalfWidthM={setAssistedEasementWidthM}
              exemptPreset={assistedExemptPreset}
              onChangeExemptPreset={(preset) => {
                setAssistedExemptPreset(preset);
                setAssistedDraftPoints([]);
              }}
              exemptHalfWidthM={assistedExemptWidthM}
              onChangeExemptHalfWidthM={setAssistedExemptWidthM}
              draftPoints={assistedDraftPoints}
              onClearDraftPoints={() => setAssistedDraftPoints([])}
              onRemoveLastDraftPoint={() =>
                setAssistedDraftPoints((prev) => prev.slice(0, -1))
              }
              onCommitDraftGeometry={handleCommitAssistedDraft}
              selectedElementId={assistedSelectedId}
              onSelectElementId={setAssistedSelectedId}
              onFocusMapLatLon={(pt) => mapInstanceRef.current?.panTo([pt.lat, pt.lon])}
              onApplyParcelEdit={(nextParcel, feedbackPt, nextSelectId) => {
                if (nextSelectId !== undefined) setAssistedSelectedId(nextSelectId);
                commitAssistedParcelMutation(nextParcel, feedbackPt);
              }}
              undoCount={assistedUndoStack.length}
              onUndoLastEdit={handleUndoAssistedEdit}
              onResetToAutomatic={handleResetAssistedToAuto}
              onRunOrthophotoCv={() => void handleRunUnifiedDetection()}
              runningOrthophotoCv={Boolean(detectionProgress?.running)}
              statusFeedbackPt={assistedFeedback}
            />
          </Suspense>
        )}

        <ParcelCascadeToolbar
          mapInstanceRef={mapInstanceRef}
          activeParcel={activeParcel}
          municipalities={municipalities}
          mapToolMode={mapToolMode}
          onChangeMapToolMode={setMapToolMode}
          drawnVertices={drawnVertices}
          setDrawnVertices={setDrawnVertices}
          drawVertexActionMode={drawVertexActionMode}
          setDrawVertexActionMode={setDrawVertexActionMode}
          onDeleteDrawnVertexAt={handleDeleteDrawnVertexAt}
          onClearAllDrawnVertices={handleClearAllDrawnVertices}
          drawError={drawError}
          setDrawError={setDrawError}
          onCreateParcel={onCreateParcel}
          onOpenWalkerModal={() => setWalkerModalOpen(true)}
          onOpenFieldCartographyModal={() => setFieldCartographyOpen(true)}
          snapResolution={snapResolution}
          snapLoading={snapLoading}
          snapSelectedCandidateIndex={snapSelectedCandidateIndex}
          onSelectSnapCandidateIndex={setSnapSelectedCandidateIndex}
          onTriggerSnapAtCenter={(simConflict) => {
            const c = mapInstanceRef.current?.getCenter();
            const pt = c
              ? { lat: Number(c.lat.toFixed(6)), lon: Number(c.lng.toFixed(6)) }
              : activeParcel.spatial.centroidWgs84;
            void handleResolveSnapPoint(pt, Boolean(simConflict));
          }}
          onConfirmSnapOwnParcel={(cand, label) => void handleConfirmSnapOwnParcel(cand, label)}
          onAssignSnapNeighborParcel={handleAssignSnapNeighborParcel}
          onDismissSnapSheet={() => setSnapResolution(null)}
          onOpenMultiParcelBatchModal={(res) => setBatchArchiveResult(res)}
        />

        <MapCanvasCore
          mapInstanceRef={mapInstanceRef}
          activeParcel={activeParcel}
          baseMapStyle={baseMapStyle}
          onChangeBaseMapStyle={setBaseMapStyle}
          terrain3dMode={terrain3dMode}
          onToggleTerrain3dMode={() => setTerrain3dMode((p) => !p)}
          mapToolMode={mapToolMode}
          onChangeMapToolMode={setMapToolMode}
          analysisControls={{
            activeParcel,
            isOnline,
            detectionProgress,
            onRunUnifiedDetection: handleRunUnifiedDetection,
            onFuseCvIntoBoolean: handleFuseCvIntoBoolean,
            cvStatusNotice,
            cvCropError,
            setCvCropError,
          }}
          visibleLayers={visibleLayers}
          onToggleLayer={(k) => setVisibleLayers((prev) => ({ ...prev, [k]: !prev[k] }))}
          drawnVertices={drawnVertices}
          setDrawnVertices={setDrawnVertices}
          drawVertexActionMode={drawVertexActionMode}
          onDeleteDrawnVertexAt={handleDeleteDrawnVertexAt}
          onClearDrawError={() => setDrawError(null)}
          onSnapPointClick={(pt) => {
            void handleResolveSnapPoint(pt, false);
          }}
          snapPreviewCandidates={snapResolution?.candidates ?? []}
          snapSelectedCandidateIndex={snapSelectedCandidateIndex}
          assistedSubTool={assistedSubTool}
          assistedBldgStyle={assistedBldgStyle}
          assistedRoofMaterial={assistedRoofMaterial}
          assistedBldgLabel={assistedBldgLabel}
          onClearAssistedBldgLabel={() => setAssistedBldgLabel('')}
          assistedRedrawTargetId={assistedRedrawTargetId}
          assistedExemptPreset={assistedExemptPreset}
          assistedDraftPoints={assistedDraftPoints}
          setAssistedDraftPoints={setAssistedDraftPoints}
          assistedSelectedId={assistedSelectedId}
          setAssistedSelectedId={setAssistedSelectedId}
          onCommitAssistedMutation={commitAssistedParcelMutation}
          fires={fires}
          storms={storms}
          proximityAlertRadiusKm={proximityAlertRadiusKm}
          groupBuyCircles={groupBuyCircles}
          rothermelModel={rothermelModel}
          selectedZoneCallout={selectedZoneCallout}
          setSelectedZoneCallout={setSelectedZoneCallout}
          onSelectParcel={onSelectParcel}
          onNavigateTab={onNavigateTab}
          belowMapSlot={
            <div className="lg:hidden">
              <button
                type="button"
                data-testid="mobile-below-map-decomposition-cta"
                onClick={() => setWorkspacePane('DECOMPOSITION')}
                className="w-full min-h-[58px] px-4 py-3 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] hover:border-[#14532D] dark:hover:border-[#22C55E] transition-colors flex items-center justify-between gap-3 text-left"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-xl bg-[#14532D]/10 dark:bg-[#22C55E]/15 text-[#14532D] dark:text-[#4ADE80] flex items-center justify-center shrink-0">
                    <Layers className="w-5 h-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      Decomposição Legal da Parcela (m²)
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                      {activeParcel.label} · {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m² a gerir · Faixas &amp; Anexo I
                    </div>
                  </div>
                </div>
                <ChevronRight
                  className="w-5 h-5 text-slate-400 dark:text-slate-300 shrink-0"
                  aria-hidden="true"
                />
              </button>
            </div>
          }
        />
      </div>

      {/* DEDICATED LEGAL DECOMPOSITION VIEW (Tab on Desktop / Dedicated Full View on Mobile & Tablet) */}
      {workspacePane === 'DECOMPOSITION' && (
        <div
          data-testid="parcel-legal-decomposition-view"
          className="space-y-4"
        >
          <ZonesLegendDrawer
            parcels={parcels}
            activeParcel={activeParcel}
            isOnline={isOnline}
            vectorStatusNotice={vectorStatusNotice}
            slopeStatusNotice={slopeStatusNotice}
            remoteCvHealth={remoteCvHealth}
            cvStatusNotice={cvStatusNotice}
            onSelectParcel={onSelectParcel}
            onNavigateTab={onNavigateTab}
            onOpenWalkerModal={() => setWalkerModalOpen(true)}
          />
        </div>
      )}

      {batchArchiveResult && (
        <BatchMultiParcelImportModal
          archiveResult={batchArchiveResult}
          onImportSelected={(selected) => void handleImportSelectedBatchParcels(selected)}
          onClose={() => setBatchArchiveResult(null)}
        />
      )}

      {walkerModalOpen && (
        <Suspense fallback={null}>
          <LazyFieldBoundaryWalkerModal
            parcel={activeParcel}
            onClose={() => setWalkerModalOpen(false)}
          />
        </Suspense>
      )}

      {fieldCartographyOpen && (
        <Suspense fallback={null}>
          <LazyFieldCartographyStudioModal
            parcel={activeParcel}
            onClose={() => setFieldCartographyOpen(false)}
            onCommitSurvey={(updatedParcel, summaryPt) => {
              commitAssistedParcelMutation(updatedParcel, summaryPt);
              setSlopeStatusNotice({
                parcelId: updatedParcel.id,
                summary: summaryPt,
              });
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
