import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type L from 'leaflet';
import type {
  ActiveFireIncident,
  GeohashGroupBuyCircle,
  LatLon,
  MunicipalityInfo,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  SpatialZoneBreakdown,
  StormAlertIncident,
} from '../types/domain.ts';
import { computeParcelFgc } from '../lib/spatialEngine.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { synthesizeDeterministicCadastreContext } from '../lib/vectorContextIngestor.ts';
import { computeTopographicChimneyRothermel300m } from '../lib/parcelHazardMonitor.ts';
import {
  computeParcelCvRasterGrid,
  fuseCvDetectionsIntoVectorContext,
  runOrthophotoPixelPipeline,
  synthesizeDeterministicParcelOrthophotoRgba,
} from '../lib/orthophotoCvPipeline.ts';
import { runLocalCvOffThread } from '../lib/spatialWorkerClient.ts';
import {
  clearAllPolygonVertices,
  removePolygonVertexAt,
} from '../lib/userWorkspaceStore.ts';
import {
  addAssistedBuildingToParcel,
  addAssistedEasementToParcel,
  addAssistedExemptZoneToParcel,
  attachPorchOrAnnexToBuilding,
  mergePreservingUserDefinedContext,
  overrideCvCrownStatus,
  regularizeParcelBuildingById,
  removeAssistedVectorElement,
  resetParcelToAutomaticContext,
  reviewCvRoofDetection,
  toggleAssistedBuildingRole,
  updateAssistedEasementWidth,
  type AssistedSubTool,
  type BuildingDrawStyle,
  type EasementPresetCode,
  type ExemptPresetCode,
} from '../lib/assistedMapEditor.ts';
import type { MapTileStyle } from '../lib/offlineTileCache.ts';
import { useOnlineStatus } from '../hooks/usePWAInstall.ts';
import { useCadastralSnapAndBatch } from '../hooks/useCadastralSnapAndBatch.ts';
import type { VisibleMapLayers } from './map/OrthoLayerSwitcher.tsx';
import { MapCanvasCore, type MapToolMode } from './map/MapCanvasCore.tsx';
import {
  ParcelCascadeHeaderBar,
  ParcelCascadeToolbar,
} from './map/ParcelCascadeToolbar.tsx';
import { BatchMultiParcelImportModal } from './map/BatchMultiParcelImportModal.tsx';
import { ZonesLegendDrawer } from './map/ZonesLegendDrawer.tsx';

const LazyAssistedHitlPanel = lazy(() =>
  import('./AssistedHitlPanel.tsx').then((m) => ({
    default: m.AssistedHitlPanel,
  }))
);

const LazyFieldBoundaryWalkerModal = lazy(() =>
  import('./FieldBoundaryWalkerModal.tsx').then((m) => ({
    default: m.FieldBoundaryWalkerModal,
  }))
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

  const [detectingContext, setDetectingContext] = useState(false);
  const [runningOrthophotoCv, setRunningOrthophotoCv] = useState(false);
  const [calculatingSlope, setCalculatingSlope] = useState(false);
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
  const [assistedBldgLabel, setAssistedBldgLabel] = useState('');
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
    setAssistedSelectedId(null);
    setAssistedFeedback(null);
    setAssistedUndoStack([]);
  }, [activeParcel.id]);

  useEffect(() => {
    if (drawnVertices.length === 0 && drawVertexActionMode === 'DELETE_VERTEX') {
      setDrawVertexActionMode('ADD_EDIT');
    }
  }, [drawnVertices.length, drawVertexActionMode]);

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



  const handleDetectVectorContext = async () => {
    if (detectingContext) return;
    setDetectingContext(true);
    try {
      let nextVectorContext: ParcelVectorContext | null = null;
      let nextSpatial: SpatialZoneBreakdown | null = null;

      if (isOnline) {
        try {
          const res = await authFetch('/api/spatial/vector-context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parcelId: activeParcel.id,
              vertices: activeParcel.vertices,
              buildingCenter: activeParcel.buildingCenter,
              landClass: activeParcel.landClass,
              hasEredesLine: activeParcel.hasEredesLine,
              eredesType: activeParcel.eredesType,
              hasProtectedOaks: activeParcel.hasProtectedOaks,
              existingContext: activeParcel.vectorContext,
              forceRefresh: true,
            }),
          });
          if (res.ok) {
            const payload = (await res.json()) as {
              vectorContext?: ParcelVectorContext;
              spatial?: SpatialZoneBreakdown;
            };
            if (payload.vectorContext && payload.spatial) {
              nextVectorContext = payload.vectorContext;
              nextSpatial = payload.spatial;
            }
          }
        } catch {
          // Offline fallback below
        }
      }

      if (!nextVectorContext || !nextSpatial) {
        const autoSynth = synthesizeDeterministicCadastreContext({
          parcelVertices: activeParcel.vertices,
          buildingCenter: activeParcel.buildingCenter,
          hasEredesLine: activeParcel.hasEredesLine,
          eredesType: activeParcel.eredesType,
          hasProtectedOaks: activeParcel.hasProtectedOaks,
        });
        nextVectorContext = mergePreservingUserDefinedContext(
          autoSynth,
          activeParcel.vectorContext
        );
        nextSpatial = computeParcelFgc({
          vertices: activeParcel.vertices,
          buildingCenter: activeParcel.buildingCenter,
          landClass: activeParcel.landClass,
          hasEredesLine: activeParcel.hasEredesLine,
          eredesType: activeParcel.eredesType,
          vectorContext: nextVectorContext,
        });
      }

      onUpdateParcel?.({
        ...activeParcel,
        vectorContext: nextVectorContext,
        spatial: nextSpatial,
      });
      setVisibleLayers((prev) => ({ ...prev, detectedContext: true }));
      setVectorStatusNotice({
        parcelId: activeParcel.id,
        summary: nextVectorContext.sourceSummaryPt,
        detectedAtTime: new Date().toISOString().slice(11, 19) + ' UTC',
      });
    } finally {
      setDetectingContext(false);
    }
  };

  const handleRefreshElevationSlope = async () => {
    setCalculatingSlope(true);
    try {
      const resp = await authFetch('/api/spatial/elevation-slope', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: activeParcel.id,
          vertices: activeParcel.vertices,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          avgSlopePct?: number;
          elevationMeta?: ParcelRecord['elevationMeta'];
        };
        if (typeof data.avgSlopePct === 'number' && data.elevationMeta) {
          onUpdateParcel?.({
            ...activeParcel,
            avgSlopePct: data.avgSlopePct,
            elevationMeta: data.elevationMeta,
          });
          setSlopeStatusNotice({
            parcelId: activeParcel.id,
            summary: `Declive MDT ${data.avgSlopePct}% · Alt. ${data.elevationMeta.minElevationM}–${data.elevationMeta.maxElevationM} m (desnível ${data.elevationMeta.reliefM} m) · ${data.elevationMeta.aspectLabelPt}`,
          });
        }
      }
    } catch {
      setSlopeStatusNotice({
        parcelId: activeParcel.id,
        summary: `Declive ${activeParcel.avgSlopePct}% mantido localmente.`,
      });
    } finally {
      setCalculatingSlope(false);
    }
  };

  const handleRunOrthophotoCv = async (opts?: {
    croppedImageBase64?: string;
    customBboxWgs84?: [number, number, number, number];
  }) => {
    if (runningOrthophotoCv) return;
    setRunningOrthophotoCv(true);
    setCvCropError(null);
    try {
      let nextCv: ParcelOrthophotoCvAnalysis | null = null;
      let nextVectorContext: ParcelVectorContext | undefined = activeParcel.vectorContext;
      let nextSpatial: SpatialZoneBreakdown = activeParcel.spatial;
      let telemetrySummary: string | null = null;

      if (isOnline) {
        const endpoint = opts?.croppedImageBase64
          ? '/api/spatial/orthophoto-cv/crop'
          : '/api/spatial/orthophoto-cv';
        try {
          const res = await authFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parcelId: activeParcel.id,
              vertices: activeParcel.vertices,
              buildingCenter: activeParcel.buildingCenter,
              landClass: activeParcel.landClass,
              hasEredesLine: activeParcel.hasEredesLine,
              eredesType: activeParcel.eredesType,
              vectorContext: activeParcel.vectorContext,
              croppedImageBase64: opts?.croppedImageBase64,
              bboxWgs84: opts?.customBboxWgs84,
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
              if (payload.vectorContext) nextVectorContext = payload.vectorContext;
              if (payload.spatial) nextSpatial = payload.spatial;
              if (payload.telemetry?.usedRemoteService) {
                const secs = ((payload.telemetry.elapsedMs ?? 0) / 1000).toFixed(1);
                const modelTag =
                  payload.telemetry.sourceModels?.join(' + ') || nextCv.modelProfile;
                telemetrySummary = `Inferência remota (${modelTag}) · ${nextCv.crowns.length} copas · GSD ${nextCv.gsdMetersPerPx.toFixed(2)} m/px · ${secs} s`;
              }
            }
          } else if (opts?.croppedImageBase64) {
            const errJson = (await res.json().catch(() => ({}))) as { error?: string };
            setCvCropError(errJson.error ?? 'Falha ao analisar o recorte da ortofoto.');
            return;
          }
        } catch {
          // Local pixel CV fallback
        }
      }

      if (!nextCv) {
        const localCtx =
          nextVectorContext ??
          synthesizeDeterministicCadastreContext({
            parcelVertices: activeParcel.vertices,
            buildingCenter: activeParcel.buildingCenter,
            hasEredesLine: activeParcel.hasEredesLine,
            eredesType: activeParcel.eredesType,
            hasProtectedOaks: activeParcel.hasProtectedOaks,
          });
        nextVectorContext = localCtx;
        try {
          nextCv = await runLocalCvOffThread({
            parcelVertices: activeParcel.vertices,
            landClass: activeParcel.landClass,
            spatial: nextSpatial,
            vectorContext: localCtx,
          });
        } catch {
          const grid = computeParcelCvRasterGrid(activeParcel.vertices, 28, 224);
          const synthRgba = synthesizeDeterministicParcelOrthophotoRgba({
            grid,
            parcelVertices: activeParcel.vertices,
            landClass: activeParcel.landClass,
            spatial: nextSpatial,
            vectorContext: localCtx,
          });
          const localOut = runOrthophotoPixelPipeline({
            rgba: synthRgba,
            grid,
            parcelVertices: activeParcel.vertices,
            landClass: activeParcel.landClass,
            spatial: nextSpatial,
            vectorContext: localCtx,
            imagerySourceLabel: 'Ortofoto Sintética Georreferenciada EPSG:3763 (Offline)',
            engineMode: 'OFFLINE_SYNTHETIC_CV',
          });
          nextCv = localOut.analysis;
        }
      }

      onUpdateParcel?.({
        ...activeParcel,
        vectorContext: nextVectorContext,
        cvAnalysis: nextCv,
        spatial: nextSpatial,
      });
      setVisibleLayers((prev) => ({ ...prev, orthophotoCv: true }));
      setCvStatusNotice({
        parcelId: activeParcel.id,
        summary:
          telemetrySummary ??
          `${nextCv.imagerySourceLabel} · ${nextCv.crowns.length} copas · GSD ${nextCv.gsdMetersPerPx.toFixed(2)} m/px`,
        analyzedAtTime: new Date().toISOString().slice(11, 19) + ' UTC',
      });
    } finally {
      setRunningOrthophotoCv(false);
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

    const updatedAuditSummary = activeParcel.cvAnalysis.zoneCompliance.auditSummaryPt.replace(
      /\s*·\s*\d+\s*anexo\(s\)\/edifício\(s\)\s*omisso\(s\)\s*no\s*OSM/i,
      fused.addedBuildingsCount > 0
        ? ` · ${fused.addedBuildingsCount} anexo(s) CV fundido(s) nas faixas`
        : ''
    );

    const updatedCv: ParcelOrthophotoCvAnalysis = {
      ...activeParcel.cvAnalysis,
      unmappedRoofsCount: 0,
      fusedIntoVectorContext: true,
      detectedRoofs: activeParcel.cvAnalysis.detectedRoofs.map((r) => ({
        ...r,
        isUnmappedInOsm: false,
      })),
      zoneCompliance: {
        ...activeParcel.cvAnalysis.zoneCompliance,
        auditSummaryPt: updatedAuditSummary,
      },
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
        fused.addedBuildingsCount > 0
          ? `${fused.addedBuildingsCount} estrutura(s) CV fundida(s) na álgebra booleana EPSG:3763`
          : 'Geometria CV já sincronizada com as faixas booleanas EPSG:3763',
      analyzedAtTime: new Date().toISOString().slice(11, 19) + ' UTC',
    });
  };

  const handleCommitAssistedDraft = () => {
    if (assistedSubTool === 'OWN_BUILDING' || assistedSubTool === 'NEIGHBOR_BUILDING') {
      if (assistedDraftPoints.length < 3) return;
      const role = assistedSubTool === 'OWN_BUILDING' ? 'OWN' : 'NEIGHBOR';
      const next = addAssistedBuildingToParcel(activeParcel, {
        footprint: assistedDraftPoints,
        role,
        label: assistedBldgLabel.trim() || undefined,
      });
      setAssistedDraftPoints([]);
      setAssistedBldgLabel('');
      commitAssistedParcelMutation(
        next,
        role === 'OWN'
          ? 'Polígono de edificação própria guardado e faixas recalculadas em EPSG:3763.'
          : 'Polígono de edifício vizinho guardado e obrigação confinante recalculada.'
      );
      return;
    }

    if (assistedSubTool === 'EASEMENT_LINE') {
      if (assistedDraftPoints.length < 2) return;
      const next = addAssistedEasementToParcel(activeParcel, {
        centerline: assistedDraftPoints,
        preset: assistedEasementPreset,
        bufferHalfWidthM: assistedEasementWidthM,
      });
      setAssistedDraftPoints([]);
      commitAssistedParcelMutation(
        next,
        `Servidão linear (±${assistedEasementWidthM} m) subtraída às faixas obrigatórias em EPSG:3763.`
      );
      return;
    }

    if (assistedSubTool === 'EXEMPT_ZONE') {
      const next = addAssistedExemptZoneToParcel(activeParcel, {
        points: assistedDraftPoints,
        preset: assistedExemptPreset,
        bufferHalfWidthM: assistedExemptWidthM,
      });
      if (next === activeParcel) return;
      setAssistedDraftPoints([]);
      commitAssistedParcelMutation(
        next,
        assistedExemptPreset === 'RIPARIAN_WATERWAY'
          ? `Galeria ripícola (±${assistedExemptWidthM} m) protegida e recalculada em EPSG:3763.`
          : 'Polígono agrícola regado classificado como zona isenta em EPSG:3763.'
      );
    }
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
    <div className="space-y-5">
      <ParcelCascadeHeaderBar
        activeParcel={activeParcel}
        mapToolMode={mapToolMode}
        onChangeMapToolMode={setMapToolMode}
        baseMapStyle={baseMapStyle}
        onChangeBaseMapStyle={setBaseMapStyle}
        terrain3dMode={terrain3dMode}
        onToggleTerrain3dMode={() => setTerrain3dMode((p) => !p)}
      />

      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
        <MapCanvasCore
          mapInstanceRef={mapInstanceRef}
          activeParcel={activeParcel}
          baseMapStyle={baseMapStyle}
          terrain3dMode={terrain3dMode}
          mapToolMode={mapToolMode}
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
          assistedBldgLabel={assistedBldgLabel}
          onClearAssistedBldgLabel={() => setAssistedBldgLabel('')}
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
        />

        <div className="md:col-span-5 space-y-4">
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
                  setAssistedDraftPoints([]);
                }}
                buildingDrawStyle={assistedBldgStyle}
                onChangeBuildingDrawStyle={(style) => {
                  setAssistedBldgStyle(style);
                  setAssistedDraftPoints([]);
                }}
                buildingCustomLabel={assistedBldgLabel}
                onChangeBuildingCustomLabel={setAssistedBldgLabel}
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
                onToggleBuildingRole={(buildingId) => {
                  const next = toggleAssistedBuildingRole(activeParcel, buildingId);
                  commitAssistedParcelMutation(
                    next,
                    'Papel da edificação (Próprio ↔ Vizinho) atualizado e faixas EPSG:3763 recalculadas.'
                  );
                }}
                onRegularizeBuilding={(buildingId) => {
                  const next = regularizeParcelBuildingById(activeParcel, buildingId);
                  commitAssistedParcelMutation(
                    next,
                    'Implantação regularizada com ângulos arquitetónicos de 90° e coroa 0–2 m recalculada em EPSG:3763.'
                  );
                }}
                onAttachPorchToBuilding={(buildingId, annexRoofId) => {
                  const next = attachPorchOrAnnexToBuilding(activeParcel, buildingId, annexRoofId);
                  commitAssistedParcelMutation(
                    next,
                    'Alpendre / telheiro unificado à habitação base — faixa imediata 0–2 m expandida a partir do beiral exterior.'
                  );
                }}
                onUpdateEasementWidth={(easementId, nextHalfWidthM) => {
                  const next = updateAssistedEasementWidth(
                    activeParcel,
                    easementId,
                    nextHalfWidthM
                  );
                  commitAssistedParcelMutation(
                    next,
                    `Largura da servidão ajustada para ±${nextHalfWidthM} m e subtraída em EPSG:3763.`
                  );
                }}
                onRemoveVectorElement={(kind, id) => {
                  const next = removeAssistedVectorElement(activeParcel, kind, id);
                  if (assistedSelectedId === id) setAssistedSelectedId(null);
                  commitAssistedParcelMutation(
                    next,
                    'Elemento removido da decomposição e áreas legais recalculadas em EPSG:3763.'
                  );
                }}
                onReviewCvRoof={(roofId, decision) => {
                  const next = reviewCvRoofDetection(activeParcel, roofId, decision);
                  commitAssistedParcelMutation(
                    next,
                    decision === 'DISMISS_FALSE_POSITIVE'
                      ? 'Falso positivo de cobertura descartado da auditoria CV.'
                      : 'Cobertura validada pelo utilizador e fundida nos anéis booleanos EPSG:3763.'
                  );
                }}
                onOverrideCvCrown={(crownId, override) => {
                  const next = overrideCvCrownStatus(activeParcel, crownId, override);
                  commitAssistedParcelMutation(
                    next,
                    override === 'PROTECTED_QUERCUS'
                      ? 'Copa classificada como Sobreiro/Azinheira protegida (DL 169/2001) — abate interdito sem licença ICNF.'
                      : override === 'PRUNED_COMPLIANT'
                        ? 'Copa registada como já desramada/conforme no terreno.'
                        : 'Regra automática de auditoria CV reposta para esta copa.'
                  );
                }}
                undoCount={assistedUndoStack.length}
                onUndoLastEdit={handleUndoAssistedEdit}
                onResetToAutomatic={handleResetAssistedToAuto}
                onRunOrthophotoCv={handleRunOrthophotoCv}
                runningOrthophotoCv={runningOrthophotoCv}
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

          <ZonesLegendDrawer
            parcels={parcels}
            activeParcel={activeParcel}
            isOnline={isOnline}
            detectingContext={detectingContext}
            onDetectVectorContext={() => void handleDetectVectorContext()}
            vectorStatusNotice={vectorStatusNotice}
            calculatingSlope={calculatingSlope}
            onRefreshElevationSlope={() => void handleRefreshElevationSlope()}
            slopeStatusNotice={slopeStatusNotice}
            runningOrthophotoCv={runningOrthophotoCv}
            onRunOrthophotoCv={handleRunOrthophotoCv}
            onFuseCvIntoBoolean={handleFuseCvIntoBoolean}
            remoteCvHealth={remoteCvHealth}
            cvStatusNotice={cvStatusNotice}
            cvCropError={cvCropError}
            setCvCropError={setCvCropError}
            onSelectParcel={onSelectParcel}
            onNavigateTab={onNavigateTab}
            onOpenWalkerModal={() => setWalkerModalOpen(true)}
          />
        </div>
      </div>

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
    </div>
  );
};
