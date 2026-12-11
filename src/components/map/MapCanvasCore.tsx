import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Calendar,
  Check,
  CloudOff,
  HardDriveDownload,
  LocateFixed,
  Minus,
  Plus,
  RefreshCw,
  Trash2,
  Wifi,
} from 'lucide-react';
import type {
  ActiveFireIncident,
  CadastralCascadeCandidate,
  DgtOrthoFlightMetadata,
  EffisParcelThermalReport,
  GeohashGroupBuyCircle,
  LatLon,
  LatLonMultiPolygon,
  ParcelRecord,
  RoofMaterialType,
  StormAlertIncident,
} from '../../types/domain.ts';
import {
  computeParcelLeafletBounds,
  haversineDistanceKm,
} from '../../lib/spatialEngine.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';
import { synthesizeDeterministicWaterPointFallback } from '../../lib/vectorContextIngestor.ts';
import {
  appendPolygonVertex,
  updatePolygonVertexAt,
} from '../../lib/userWorkspaceStore.ts';
import {
  addAssistedBuildingToParcel,
  addAssistedPoolToParcel,
  buildRectangularFootprintAtWgs84,
  insertEditableElementVertexAtEdge,
  overrideCvCrownStatus,
  removeEditableElementVertex,
  resolveEditableElement,
  resolveLegalZoneDisplayLabel,
  ROOF_MATERIAL_LABELS_PT,
  updateEditableElementGeometry,
  type AssistedSubTool,
  type BuildingDrawStyle,
  type ExemptPresetCode,
} from '../../lib/assistedMapEditor.ts';
import {
  buildFreeEsriOrthoFallbackTileUrl,
  buildOfflineFallbackTileSvgDataUrl,
  buildTileUrl,
  formatActiveBaseMapBannerPt,
  formatByteSizePt,
  getSharedOfflineTileCacheManager,
  isServerMapboxProxyEnabled,
  latLonToTileXY,
  resolveDgtCollectionForTileStyle,
  resolveTileTemplateUrl,
  setServerMapboxProxyEnabled,
  type MapTileStyle,
  type OfflineParcelMapSnapshot,
  type OfflineTileCacheManager,
  type OfflineTileCacheStats,
  type SnapshotDownloadProgress,
  type TileServeSource,
} from '../../lib/offlineTileCache.ts';
import type { SatelliteProviderStatusSummary } from '../../lib/mapboxSatelliteAdapter.ts';
import { useOnlineStatus } from '../../hooks/usePWAInstall.ts';
import type { computeTopographicChimneyRothermel300m } from '../../lib/parcelHazardMonitor.ts';
import { evaluateFirefighterAccessCorridor } from '../../lib/firefighterAccessAndAgtechEngine.ts';
import {
  computeSolarPosition,
  formatMinutesToClock,
  getDayOfYearForSeason,
  offsetLatLonByMeters,
  resolveHouseSolarOrigin,
  type SolarSeasonPreset,
} from '../../lib/solarPosition.ts';
import {
  buildLiveWindVectorSnapshot,
  type LiveWindVectorSnapshot,
} from '../../lib/windVector.ts';
import {
  resolveVisibleMapImageryDateSummary,
  type EsriWorldImageryCitationMetadata,
} from '../../lib/imageryCaptureDate.ts';
import {
  MapBasemapOverlay,
  MapLayerTogglesBar,
  MapToolModeOverlay,
  type MapFloatingPopoverId,
  type VisibleMapLayers,
} from './OrthoLayerSwitcher.tsx';
import {
  MapAnalysisSettingsOverlay,
  type UnifiedDetectionControlsProps,
} from './UnifiedDetectionTopBar.tsx';
import { toggleMapFloatingPopover } from '../../lib/mapHudState.ts';
import { MapCompassRose, MapSolarControlHud } from './MapCompassAndSolarHud.tsx';

class OfflineAwareLeafletTileLayer extends L.TileLayer {
  private readonly tileStyle: MapTileStyle;
  private readonly tileCacheManager: OfflineTileCacheManager;
  private readonly getActiveParcelId: () => string;
  private readonly onTileServed?: (source: TileServeSource) => void;
  private readonly activeObjectUrls = new Set<string>();

  constructor(params: {
    style: MapTileStyle;
    maxZoom: number;
    tileCacheManager: OfflineTileCacheManager;
    getActiveParcelId: () => string;
    onTileServed?: (source: TileServeSource) => void;
  }) {
    const templateUrl = resolveTileTemplateUrl(params.style);
    const useMapboxHdZoom = params.style === 'ORTHOPHOTO' && isServerMapboxProxyEnabled();

    super(templateUrl, {
      maxZoom: params.maxZoom,
      ...(useMapboxHdZoom ? { maxNativeZoom: 19 } : { maxNativeZoom: 18 }),
      keepBuffer: 4,
      updateWhenZooming: false,
      attribution:
        params.style === 'DGT_ORTOS_25CM_RGB'
          ? 'DGT · Ortofotos Oficiais 25 cm RGB (EPSG:3857 / PT-TM06)'
          : params.style === 'DGT_ORTOSAT_30CM'
            ? 'DGT · OrtoSat 30 cm Recente (OGC / WMS PT-TM06)'
            : params.style === 'DGT_ORTOS_25CM_NIR'
              ? 'DGT · Ortofotos Falsa-Cor Infravermelho NIR 25 cm (Vigor Vegetativo)'
              : params.style === 'ORTHOPHOTO'
                ? useMapboxHdZoom
                  ? 'Mapbox Satellite HD @2x (Maxar 30 cm) · Fallback Gratuito Esri/DGT'
                  : 'Ortofoto Aérea / Satélite · Cache Offline EPSG:3763'
                : 'Cartografia Topográfica & Vetorial OSM · Cache Offline',
    });

    this.tileStyle = params.style;
    this.tileCacheManager = params.tileCacheManager;
    this.getActiveParcelId = params.getActiveParcelId;
    this.onTileServed = params.onTileServed;

    this.on('tileunload', (ev: L.TileEvent) => {
      const tileEl = ev.tile as HTMLElement | undefined;
      const blobUrl = tileEl?.getAttribute('data-blob-url');
      if (blobUrl) {
        tileEl?.removeAttribute('data-blob-url');
        this.revokeTrackedObjectUrl(blobUrl);
      }
    });
  }

  private revokeTrackedObjectUrl(objectUrl: string): void {
    if (this.activeObjectUrls.delete(objectUrl)) {
      URL.revokeObjectURL(objectUrl);
    }
  }

  public override onRemove(map: L.Map): this {
    super.onRemove(map);
    for (const objectUrl of this.activeObjectUrls) {
      URL.revokeObjectURL(objectUrl);
    }
    this.activeObjectUrls.clear();
    return this;
  }

  protected override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const img = document.createElement('img');
    img.alt = '';
    img.setAttribute('role', 'presentation');

    const style = this.tileStyle;
    const maxTileIndex = Math.pow(2, coords.z);
    const normX = ((coords.x % maxTileIndex) + maxTileIndex) % maxTileIndex;
    const normY = coords.y;

    const applyFallbackSvg = () => {
      img.removeAttribute('crossorigin');
      img.onload = () => {
        this.onTileServed?.('FALLBACK_SVG');
        done(undefined, img);
      };
      img.onerror = () => {
        done(undefined, img);
      };
      img.src = buildOfflineFallbackTileSvgDataUrl(style, coords.z, normX, normY);
    };

    const tryDirectOnlineImageFallback = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        applyFallbackSvg();
        return;
      }

      const primaryUrl = buildTileUrl(style, coords.z, normX, normY);
      const freeEsriFallbackUrl = buildFreeEsriOrthoFallbackTileUrl(coords.z, normX, normY);
      const secondaryOrthoUrl =
        style !== 'VECTOR' && primaryUrl !== freeEsriFallbackUrl ? freeEsriFallbackUrl : null;

      img.crossOrigin = 'anonymous';
      img.setAttribute('data-tile-source', 'NETWORK');
      img.setAttribute('data-tile-url', primaryUrl);

      img.onload = () => {
        this.onTileServed?.('NETWORK');
        done(undefined, img);
      };
      img.onerror = () => {
        if (secondaryOrthoUrl && img.src !== secondaryOrthoUrl) {
          img.setAttribute('data-tile-url', secondaryOrthoUrl);
          img.onerror = () => {
            applyFallbackSvg();
          };
          img.src = secondaryOrthoUrl;
          return;
        }
        applyFallbackSvg();
      };
      img.src = primaryUrl;
    };

    if (normY < 0 || normY >= maxTileIndex) {
      applyFallbackSvg();
      return img;
    }

    void this.tileCacheManager
      .getOrFetchTile({
        style,
        z: coords.z,
        x: normX,
        y: normY,
        parcelId: this.getActiveParcelId(),
      })
      .then((lookup) => {
        if (!lookup) {
          tryDirectOnlineImageFallback();
          return;
        }

        const blob = new Blob([lookup.data], { type: lookup.mimeType });
        const objectUrl = URL.createObjectURL(blob);
        this.activeObjectUrls.add(objectUrl);
        img.setAttribute('data-blob-url', objectUrl);
        img.setAttribute('data-tile-source', lookup.source);
        img.setAttribute('data-tile-url', buildTileUrl(style, coords.z, normX, normY));

        img.onload = () => {
          this.onTileServed?.(lookup.source);
          done(undefined, img);
        };
        img.onerror = () => {
          img.removeAttribute('data-blob-url');
          this.revokeTrackedObjectUrl(objectUrl);
          tryDirectOnlineImageFallback();
        };
        img.src = objectUrl;
      })
      .catch(() => {
        tryDirectOnlineImageFallback();
      });

    return img;
  }
}

function createOfflineAwareLeafletTileLayer(params: {
  style: MapTileStyle;
  maxZoom: number;
  tileCacheManager: OfflineTileCacheManager;
  getActiveParcelId: () => string;
  onTileServed?: (source: TileServeSource) => void;
}): L.TileLayer {
  return new OfflineAwareLeafletTileLayer(params);
}

export type MapToolMode = 'INSPECT' | 'SNAP_1CLICK' | 'ASSISTED' | 'DRAW' | 'CADERNETA';

interface MapCanvasCoreProps {
  mapInstanceRef: React.MutableRefObject<L.Map | null>;
  activeParcel: ParcelRecord;
  baseMapStyle: MapTileStyle;
  onChangeBaseMapStyle: (style: MapTileStyle) => void;
  terrain3dMode: boolean;
  onToggleTerrain3dMode: () => void;
  mapToolMode: MapToolMode;
  onChangeMapToolMode: (mode: MapToolMode) => void;
  analysisControls: UnifiedDetectionControlsProps;
  visibleLayers: VisibleMapLayers;
  onToggleLayer: (key: keyof VisibleMapLayers) => void;
  drawnVertices: LatLon[];
  setDrawnVertices: React.Dispatch<React.SetStateAction<LatLon[]>>;
  drawVertexActionMode: 'ADD_EDIT' | 'DELETE_VERTEX';
  onDeleteDrawnVertexAt: (index: number) => void;
  onClearDrawError: () => void;
  onSnapPointClick?: (pt: LatLon) => void;
  snapPreviewCandidates?: CadastralCascadeCandidate[];
  snapSelectedCandidateIndex?: number;
  assistedSubTool: AssistedSubTool;
  assistedBldgStyle: BuildingDrawStyle;
  assistedRoofMaterial: RoofMaterialType;
  assistedBldgLabel: string;
  onClearAssistedBldgLabel: () => void;
  assistedRedrawTargetId: string | null;
  assistedExemptPreset: ExemptPresetCode;
  assistedDraftPoints: LatLon[];
  setAssistedDraftPoints: React.Dispatch<React.SetStateAction<LatLon[]>>;
  assistedSelectedId: string | null;
  setAssistedSelectedId: React.Dispatch<React.SetStateAction<string | null>>;
  onCommitAssistedMutation: (nextParcel: ParcelRecord, feedbackPt: string) => void;
  fires: ActiveFireIncident[];
  storms: StormAlertIncident[];
  proximityAlertRadiusKm: number;
  groupBuyCircles: GeohashGroupBuyCircle[];
  rothermelModel: ReturnType<typeof computeTopographicChimneyRothermel300m>;
  selectedZoneCallout: string | null;
  setSelectedZoneCallout: React.Dispatch<React.SetStateAction<string | null>>;
  onSelectParcel: (parcelId: string) => void;
  onNavigateTab: (tab: 'today' | 'map' | 'certify' | 'providers' | 'docs', subMode?: string) => void;
  belowMapSlot?: React.ReactNode;
}

function escapeMapLabelHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function centroidOfLatLons(pts: LatLon[]): LatLon | null {
  if (!pts.length) return null;
  const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const lon = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
  return { lat, lon };
}

export const MapCanvasCore: React.FC<MapCanvasCoreProps> = ({
  mapInstanceRef,
  activeParcel,
  baseMapStyle,
  onChangeBaseMapStyle,
  terrain3dMode,
  onToggleTerrain3dMode,
  mapToolMode,
  onChangeMapToolMode,
  analysisControls,
  visibleLayers,
  onToggleLayer,
  drawnVertices,
  setDrawnVertices,
  drawVertexActionMode,
  onDeleteDrawnVertexAt,
  onClearDrawError,
  onSnapPointClick,
  snapPreviewCandidates = [],
  snapSelectedCandidateIndex = 0,
  assistedSubTool,
  assistedBldgStyle,
  assistedRoofMaterial,
  assistedBldgLabel,
  onClearAssistedBldgLabel,
  assistedRedrawTargetId,
  assistedExemptPreset,
  assistedDraftPoints,
  setAssistedDraftPoints,
  assistedSelectedId,
  setAssistedSelectedId,
  onCommitAssistedMutation,
  fires,
  storms,
  proximityAlertRadiusKm,
  groupBuyCircles,
  rothermelModel,
  selectedZoneCallout,
  setSelectedZoneCallout,
  onSelectParcel,
  onNavigateTab,
  belowMapSlot,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const overlaysGroupRef = useRef<L.LayerGroup | null>(null);
  const solarOverlayGroupRef = useRef<L.LayerGroup | null>(null);
  const windOverlayGroupRef = useRef<L.LayerGroup | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const [activePopover, setActivePopover] = useState<MapFloatingPopoverId>(null);

  const commitAssistedMutationRef = useRef(onCommitAssistedMutation);
  commitAssistedMutationRef.current = onCommitAssistedMutation;

  const setAssistedSelectedIdRef = useRef(setAssistedSelectedId);
  setAssistedSelectedIdRef.current = setAssistedSelectedId;

  const snapClickRef = useRef(onSnapPointClick);
  snapClickRef.current = onSnapPointClick;

  const activeParcelObjRef = useRef(activeParcel);
  activeParcelObjRef.current = activeParcel;

  const activeParcelIdRef = useRef(activeParcel.id);
  activeParcelIdRef.current = activeParcel.id;

  const assistedSubToolRef = useRef(assistedSubTool);
  assistedSubToolRef.current = assistedSubTool;

  const assistedBldgStyleRef = useRef(assistedBldgStyle);
  assistedBldgStyleRef.current = assistedBldgStyle;

  const assistedRoofMaterialRef = useRef(assistedRoofMaterial);
  assistedRoofMaterialRef.current = assistedRoofMaterial;

  const assistedRedrawTargetIdRef = useRef(assistedRedrawTargetId);
  assistedRedrawTargetIdRef.current = assistedRedrawTargetId;

  const assistedBldgLabelRef = useRef(assistedBldgLabel);
  assistedBldgLabelRef.current = assistedBldgLabel;

  const clearAssistedBldgLabelRef = useRef(onClearAssistedBldgLabel);
  clearAssistedBldgLabelRef.current = onClearAssistedBldgLabel;

  const clearDrawErrorRef = useRef(onClearDrawError);
  clearDrawErrorRef.current = onClearDrawError;

  const mapToolModeRef = useRef(mapToolMode);
  mapToolModeRef.current = mapToolMode;

  const drawVertexActionModeRef = useRef(drawVertexActionMode);
  drawVertexActionModeRef.current = drawVertexActionMode;

  const isOnline = useOnlineStatus();
  const firefighterCorridor = useMemo(
    () => evaluateFirefighterAccessCorridor(activeParcel),
    [activeParcel]
  );
  const tileCacheManagerRef = useRef<OfflineTileCacheManager>(getSharedOfflineTileCacheManager());
  const statsRefreshTimerRef = useRef<number | null>(null);

  const [savedSnapshots, setSavedSnapshots] = useState<OfflineParcelMapSnapshot[]>([]);
  const [cacheStats, setCacheStats] = useState<OfflineTileCacheStats>({
    tileCount: 0,
    totalBytes: 0,
    snapshotCount: 0,
  });
  const [downloadProgress, setDownloadProgress] = useState<SnapshotDownloadProgress | null>(null);
  const [cacheFeedback, setCacheFeedback] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [offlineCacheHits, setOfflineCacheHits] = useState(0);
  const [currentZoom, setCurrentZoom] = useState<number>(18);
  const baseMapStyleRef = useRef<MapTileStyle>(baseMapStyle);
  baseMapStyleRef.current = baseMapStyle;
  const [orthoFlightInfo, setOrthoFlightInfo] = useState<DgtOrthoFlightMetadata | null>(null);
  const [esriImageryMeta, setEsriImageryMeta] = useState<EsriWorldImageryCitationMetadata | null>(
    null
  );
  const [isLoadingEsriDate, setIsLoadingEsriDate] = useState<boolean>(false);
  const [satelliteStatus, setSatelliteStatus] = useState<SatelliteProviderStatusSummary | null>(
    null
  );
  const [effisThermal, setEffisThermal] = useState<EffisParcelThermalReport | null>(null);
  const [mvtTileStatus, setMvtTileStatus] = useState<{
    bytes: number;
    engine: string;
    z: number;
  } | null>(null);
  const [removedTreeNoticePt, setRemovedTreeNoticePt] = useState<string | null>(null);
  const removedTreePhotoInputRef = useRef<HTMLInputElement | null>(null);

  const [solarOverlayEnabled, setSolarOverlayEnabled] = useState<boolean>(true);
  const [solarMinutesOfDay, setSolarMinutesOfDay] = useState<number>(810); // 13:30
  const [solarSeason, setSolarSeason] = useState<SolarSeasonPreset>('TODAY');
  const [isSolarPlaying, setIsSolarPlaying] = useState<boolean>(false);

  const [windOverlayEnabled, setWindOverlayEnabled] = useState<boolean>(true);
  const [isLoadingLiveWind, setIsLoadingLiveWind] = useState<boolean>(false);
  const [liveWindSnapshot, setLiveWindSnapshot] = useState<LiveWindVectorSnapshot>(() =>
    buildLiveWindVectorSnapshot({
      fallbackCardinalPt: rothermelModel.criticalFireEntryCardinalPt,
      speedKmh: 12,
      isLive: false,
    })
  );

  const houseSolarAnchor = useMemo(
    () => resolveHouseSolarOrigin(activeParcel),
    [activeParcel]
  );

  useEffect(() => {
    let cancelled = false;
    const { lat, lon } = activeParcel.spatial.centroidWgs84;
    const dico = activeParcel.dico || '1111';
    if (!isOnline) {
      setLiveWindSnapshot(
        buildLiveWindVectorSnapshot({
          fallbackCardinalPt: rothermelModel.criticalFireEntryCardinalPt,
          speedKmh: 12,
          isLive: false,
          sourceLabelPt: 'Offline · Referência Local',
        })
      );
      return;
    }

    setIsLoadingLiveWind(true);
    void authFetch(
      `/api/pir/${encodeURIComponent(dico)}?lat=${encodeURIComponent(lat.toFixed(4))}&lon=${encodeURIComponent(lon.toFixed(4))}`
    )
      .then(async (resp) => {
        if (!resp.ok) return null;
        return (await resp.json()) as {
          source?: string;
          forecasts?: Array<{
            windKmh?: number;
            windCurrentKmh?: number;
            windDirectionDeg?: number;
            windDirectionCardinalPt?: string;
            observedAtLocalTime?: string;
            meteoLive?: boolean;
          }>;
        };
      })
      .then((payload) => {
        if (cancelled || !payload?.forecasts?.[0]) return;
        const today = payload.forecasts[0];
        setLiveWindSnapshot(
          buildLiveWindVectorSnapshot({
            fromDeg: today.windDirectionDeg,
            fallbackCardinalPt:
              today.windDirectionCardinalPt ?? rothermelModel.criticalFireEntryCardinalPt,
            speedKmh: today.windCurrentKmh ?? today.windKmh ?? 0,
            observedAtLocalTime: today.observedAtLocalTime,
            isLive: Boolean(today.meteoLive),
            sourceLabelPt: payload.source ?? 'Open-Meteo · Tempo Real',
          })
        );
      })
      .catch(() => {
        if (!cancelled) {
          setLiveWindSnapshot(
            buildLiveWindVectorSnapshot({
              fallbackCardinalPt: rothermelModel.criticalFireEntryCardinalPt,
              speedKmh: 12,
              isLive: false,
            })
          );
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingLiveWind(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeParcel.id,
    activeParcel.dico,
    activeParcel.spatial.centroidWgs84.lat,
    activeParcel.spatial.centroidWgs84.lon,
    isOnline,
    rothermelModel.criticalFireEntryCardinalPt,
  ]);

  const solarSnapshot = useMemo(() => {
    const dayOfYear = getDayOfYearForSeason(solarSeason);
    return computeSolarPosition({
      lat: houseSolarAnchor.origin.lat,
      lon: houseSolarAnchor.origin.lon,
      dayOfYear,
      minutesOfDay: solarMinutesOfDay,
    });
  }, [
    houseSolarAnchor.origin.lat,
    houseSolarAnchor.origin.lon,
    solarSeason,
    solarMinutesOfDay,
  ]);

  useEffect(() => {
    if (!isSolarPlaying || !solarOverlayEnabled) return;
    const timer = window.setInterval(() => {
      setSolarMinutesOfDay((prev) => {
        const next = prev + 10;
        if (next > Math.min(1290, solarSnapshot.sunsetMinutes + 15)) {
          return Math.max(330, solarSnapshot.sunriseMinutes - 10);
        }
        return next;
      });
    }, 120);
    return () => window.clearInterval(timer);
  }, [
    isSolarPlaying,
    solarOverlayEnabled,
    solarSnapshot.sunriseMinutes,
    solarSnapshot.sunsetMinutes,
  ]);

  const MIN_MAP_ZOOM = 6;
  const MAX_MAP_ZOOM = 19;

  const refreshCacheOverview = useCallback(async () => {
    const manager = tileCacheManagerRef.current;
    const [snaps, stats] = await Promise.all([manager.listSnapshots(), manager.getStats()]);
    setSavedSnapshots(snaps);
    setCacheStats(stats);
  }, []);

  const scheduleStatsRefresh = useCallback(() => {
    if (statsRefreshTimerRef.current !== null) return;
    statsRefreshTimerRef.current = window.setTimeout(() => {
      statsRefreshTimerRef.current = null;
      void refreshCacheOverview();
    }, 550);
  }, [refreshCacheOverview]);

  useEffect(() => {
    void refreshCacheOverview();
    return () => {
      if (statsRefreshTimerRef.current !== null) {
        window.clearTimeout(statsRefreshTimerRef.current);
      }
    };
  }, [refreshCacheOverview]);

  useEffect(() => {
    const controller = new AbortController();
    void authFetch('/api/v1/geo/satellite-provider-status', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((info: SatelliteProviderStatusSummary | null) => {
        if (!info) return;
        const shouldEnableProxy = Boolean(info.mapboxConfigured);
        if (isServerMapboxProxyEnabled() !== shouldEnableProxy) {
          setServerMapboxProxyEnabled(shouldEnableProxy);
          tileCacheManagerRef.current.clearHotMemoryCache();
        }
        setSatelliteStatus(info);
      })
      .catch(() => {
        // Offline graceful fallback
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { lat, lon } = activeParcel.spatial.centroidWgs84;
    const collection = resolveDgtCollectionForTileStyle(baseMapStyle);
    void authFetch(
      `/api/v1/geo/dgt-ortho-flight-date?parcelId=${encodeURIComponent(activeParcel.id)}&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&collection=${collection}`,
      { signal: controller.signal }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((info: DgtOrthoFlightMetadata | null) => {
        if (info && (info.mapCornerWarningPt || info.bannerMessagePt)) {
          setOrthoFlightInfo(info);
        }
      })
      .catch(() => {
        // Offline graceful fallback
      });

    return () => controller.abort();
  }, [activeParcel.id, activeParcel.spatial.centroidWgs84, baseMapStyle]);

  const roundedImageryZoom = Math.max(8, Math.min(19, Math.round(currentZoom)));

  useEffect(() => {
    if (!isOnline) {
      setIsLoadingEsriDate(false);
      return;
    }
    const controller = new AbortController();
    const { lat, lon } = activeParcel.spatial.centroidWgs84;
    setIsLoadingEsriDate(true);
    void authFetch(
      `/api/v1/geo/imagery-capture-date?parcelId=${encodeURIComponent(activeParcel.id)}&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=${roundedImageryZoom}`,
      { signal: controller.signal }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((meta: EsriWorldImageryCitationMetadata | null) => {
        if (meta && meta.sourceMode) {
          setEsriImageryMeta(meta);
        }
      })
      .catch(() => {
        // Offline / aborted graceful fallback
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingEsriDate(false);
        }
      });

    return () => controller.abort();
  }, [activeParcel.id, activeParcel.spatial.centroidWgs84, roundedImageryZoom, isOnline]);

  useEffect(() => {
    const controller = new AbortController();
    void authFetch(`/api/v1/geo/effis-thermal?parcelId=${encodeURIComponent(activeParcel.id)}`, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((rep: EffisParcelThermalReport | null) => {
        if (rep) setEffisThermal(rep);
      })
      .catch(() => {
        // Offline graceful fallback
      });

    return () => controller.abort();
  }, [activeParcel.id]);

  useEffect(() => {
    if (visibleLayers.mvtVectorGrid === false || !isOnline) return;
    const controller = new AbortController();
    const z = Math.max(12, Math.min(18, Math.round(currentZoom)));
    const { lat, lon } = activeParcel.spatial.centroidWgs84;
    const xy = latLonToTileXY(lat, lon, z);
    void authFetch(
      `/api/v1/tiles/cadastre_dgt/${z}/${xy.x}/${xy.y}.pbf?dico=${encodeURIComponent(activeParcel.dico)}`,
      { signal: controller.signal }
    )
      .then(async (resp) => {
        if (!resp.ok) return;
        const buf = await resp.arrayBuffer();
        setMvtTileStatus({
          bytes: buf.byteLength,
          engine: resp.headers.get('X-MVT-Engine') || 'MVT_PBF',
          z,
        });
      })
      .catch(() => {
        // Keep last MVT telemetry when offline
      });
    return () => controller.abort();
  }, [activeParcel.dico, activeParcel.spatial.centroidWgs84, currentZoom, isOnline, visibleLayers.mvtVectorGrid]);

  const handleTileServed = useCallback(
    (source: TileServeSource) => {
      if (source === 'CACHE') {
        setOfflineCacheHits((prev) => prev + 1);
      } else if (source === 'NETWORK') {
        scheduleStatsRefresh();
      }
    },
    [scheduleStatsRefresh]
  );

  const handleTileServedRef = useRef(handleTileServed);
  handleTileServedRef.current = handleTileServed;

  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const initialBounds = computeParcelLeafletBounds(activeParcelObjRef.current);
    const map = L.map(mapContainerRef.current, {
      center: [initialBounds.center.lat, initialBounds.center.lon],
      zoom: 18,
      minZoom: MIN_MAP_ZOOM,
      maxZoom: MAX_MAP_ZOOM,
      zoomControl: false,
    });

    const initialTileLayer = createOfflineAwareLeafletTileLayer({
      style: baseMapStyleRef.current,
      maxZoom: MAX_MAP_ZOOM,
      tileCacheManager: tileCacheManagerRef.current,
      getActiveParcelId: () => activeParcelIdRef.current,
      onTileServed: (src) => handleTileServedRef.current(src),
    }).addTo(map);

    tileLayerRef.current = initialTileLayer;
    overlaysGroupRef.current = L.layerGroup().addTo(map);
    solarOverlayGroupRef.current = L.layerGroup().addTo(map);
    windOverlayGroupRef.current = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;

    map.fitBounds(initialBounds.leafletBounds, {
      padding: [36, 36],
      maxZoom: 18,
      animate: false,
    });
    setCurrentZoom(map.getZoom());

    map.on('zoomend', () => {
      setCurrentZoom(map.getZoom());
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      if (mapToolModeRef.current === 'SNAP_1CLICK') {
        snapClickRef.current?.({
          lat: Number(ev.latlng.lat.toFixed(6)),
          lon: Number(ev.latlng.lng.toFixed(6)),
        });
        return;
      }

      if (
        mapToolModeRef.current === 'DRAW' &&
        drawVertexActionModeRef.current !== 'DELETE_VERTEX'
      ) {
        clearDrawErrorRef.current();
        setDrawnVertices((prev) =>
          appendPolygonVertex(prev, {
            lat: ev.latlng.lat,
            lon: ev.latlng.lng,
          })
        );
        return;
      }

      if (mapToolModeRef.current === 'ASSISTED') {
        const sub = assistedSubToolRef.current;
        const clickPt: LatLon = {
          lat: Number(ev.latlng.lat.toFixed(6)),
          lon: Number(ev.latlng.lng.toFixed(6)),
        };

        if (assistedRedrawTargetIdRef.current) {
          setAssistedDraftPoints((prev) => appendPolygonVertex(prev, clickPt));
          return;
        }

        if (
          (sub === 'OWN_BUILDING' || sub === 'NEIGHBOR_BUILDING') &&
          assistedBldgStyleRef.current === 'STAMP_1CLICK'
        ) {
          const role = sub === 'OWN_BUILDING' ? 'OWN' : 'NEIGHBOR';
          const rect = buildRectangularFootprintAtWgs84(clickPt, 8.5, 6.5);
          const newBldgId = `user-bldg-${Date.now().toString(36)}`;
          const nextParcel = addAssistedBuildingToParcel(activeParcelObjRef.current, {
            id: newBldgId,
            footprint: rect,
            role,
            roofMaterial: assistedRoofMaterialRef.current,
            label: assistedBldgLabelRef.current.trim() || undefined,
          });
          clearAssistedBldgLabelRef.current();
          setAssistedSelectedIdRef.current(newBldgId);
          commitAssistedMutationRef.current(
            nextParcel,
            role === 'OWN'
              ? 'Telhado próprio adicionado e faixas 0–2–10–50 m recalculadas em EPSG:3763.'
              : 'Telhado vizinho adicionado e obrigação confinante recalculada em EPSG:3763.'
          );
          return;
        }

        if (sub === 'POOL_WATER' && assistedBldgStyleRef.current === 'STAMP_1CLICK') {
          const rect = buildRectangularFootprintAtWgs84(clickPt, 8.0, 4.2);
          const newPoolId = `user-pool-${Date.now().toString(36)}`;
          const nextParcel = addAssistedPoolToParcel(activeParcelObjRef.current, {
            id: newPoolId,
            footprint: rect,
            label: assistedBldgLabelRef.current.trim() || undefined,
          });
          clearAssistedBldgLabelRef.current();
          setAssistedSelectedIdRef.current(newPoolId);
          commitAssistedMutationRef.current(
            nextParcel,
            'Piscina / tanque marcado como superfície incombustível isenta em EPSG:3763.'
          );
          return;
        }

        if (sub !== 'REVIEW' && sub !== 'OWN_BOUNDARY') {
          setAssistedDraftPoints((prev) => appendPolygonVertex(prev, clickPt));
        }
      }
    });

    const containerEl = mapContainerRef.current;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && containerEl
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
          })
        : null;
    if (resizeObserver && containerEl) {
      resizeObserver.observe(containerEl);
    }

    return () => {
      resizeObserver?.disconnect();
      solarOverlayGroupRef.current = null;
      windOverlayGroupRef.current = null;
      map.remove();
      mapInstanceRef.current = null;
    };
  }, [mapInstanceRef, setAssistedDraftPoints, setDrawnVertices]);

  useEffect(() => {
    const windGroup = windOverlayGroupRef.current;
    if (!windGroup) return;
    windGroup.clearLayers();
    if (!windOverlayEnabled) return;

    const origin = houseSolarAnchor.origin;
    const parcelRadiusM = Math.sqrt(Math.max(400, activeParcel.spatial.totalAreaM2) / Math.PI);
    const halfSpanM = Math.max(20, Math.min(46, Math.round(parcelRadiusM * 0.96)));
    const lateralSpacingM = Math.max(9, Math.round(halfSpanM * 0.42));
    const headSizeM = Math.max(3.8, Math.min(6.5, halfSpanM * 0.16));

    const drawWindArrow = (lateralOffsetM: number, isPrimary: boolean) => {
      const shiftedOrigin =
        lateralOffsetM === 0
          ? origin
          : offsetLatLonByMeters(origin, liveWindSnapshot.toDeg + 90, lateralOffsetM);
      const startPt = offsetLatLonByMeters(shiftedOrigin, liveWindSnapshot.fromDeg, halfSpanM);
      const endPt = offsetLatLonByMeters(shiftedOrigin, liveWindSnapshot.toDeg, halfSpanM);

      L.polyline(
        [
          [startPt.lat, startPt.lon],
          [endPt.lat, endPt.lon],
        ],
        {
          color: liveWindSnapshot.vectorColorHex,
          weight: isPrimary ? 3 : 2,
          opacity: isPrimary ? 0.92 : 0.62,
          dashArray: isPrimary ? '10, 6' : '6, 7',
          interactive: false,
        }
      ).addTo(windGroup);

      // Aerodynamic arrowhead at the downwind tip pointing in toDeg
      const wingLeft = offsetLatLonByMeters(endPt, liveWindSnapshot.fromDeg - 26, headSizeM);
      const wingRight = offsetLatLonByMeters(endPt, liveWindSnapshot.fromDeg + 26, headSizeM);
      L.polygon(
        [
          [endPt.lat, endPt.lon],
          [wingLeft.lat, wingLeft.lon],
          [wingRight.lat, wingRight.lon],
        ],
        {
          color: '#0F172A',
          weight: 1,
          fillColor: liveWindSnapshot.vectorColorHex,
          fillOpacity: isPrimary ? 0.95 : 0.72,
          interactive: false,
        }
      ).addTo(windGroup);

      return { startPt, endPt };
    };

    const primaryVec = drawWindArrow(0, true);
    drawWindArrow(-lateralSpacingM, false);
    drawWindArrow(lateralSpacingM, false);

    // Floating upwind vector label on the primary streamline
    const labelText = escapeMapLabelHtml(
      `Vento ${liveWindSnapshot.speedKmh.toFixed(0)} km/h · ${liveWindSnapshot.fromCardinalPt} → ${liveWindSnapshot.toCardinalPt}`
    );
    L.marker([primaryVec.startPt.lat, primaryVec.startPt.lon], {
      interactive: false,
      zIndexOffset: 880,
      icon: L.divIcon({
        className: 'faixasegura-wind-vector-label',
        iconSize: [148, 22],
        iconAnchor: [74, 11],
        html: `<div style="display:inline-flex;align-items:center;gap:4px;background:rgba(15,23,42,0.9);color:#E0F2FE;border:1px solid ${liveWindSnapshot.vectorColorHex};border-radius:7px;padding:2px 6px;font:700 10px/1.2 'IBM Plex Mono',monospace;white-space:nowrap;pointer-events:none;box-shadow:0 2px 6px rgba(0,0,0,0.35);">${labelText}</div>`,
      }),
    }).addTo(windGroup);
  }, [
    windOverlayEnabled,
    liveWindSnapshot,
    houseSolarAnchor.origin,
    activeParcel.spatial.totalAreaM2,
  ]);

  useEffect(() => {
    const solarGroup = solarOverlayGroupRef.current;
    if (!solarGroup) return;
    solarGroup.clearLayers();
    if (!solarOverlayEnabled) return;

    const origin = houseSolarAnchor.origin;
    const parcelRadiusM = Math.sqrt(Math.max(400, activeParcel.spatial.totalAreaM2) / Math.PI);
    const orbitRadiusM = Math.max(22, Math.min(44, Math.round(parcelRadiusM * 0.92)));

    // Subtle reference orbit circle centered on the house
    L.circle([origin.lat, origin.lon], {
      radius: orbitRadiusM,
      color: '#F59E0B',
      weight: 1.25,
      opacity: 0.48,
      dashArray: '3, 5',
      fillOpacity: 0,
      interactive: false,
    }).addTo(solarGroup);

    // Sunrise-to-sunset solar trajectory arc around the house
    if (solarSnapshot.arcSamples.length >= 2) {
      const arcLatLngs: L.LatLngExpression[] = solarSnapshot.arcSamples.map((pt) => {
        const p = offsetLatLonByMeters(origin, pt.azimuthDeg, orbitRadiusM);
        return [p.lat, p.lon];
      });
      L.polyline(arcLatLngs, {
        color: '#FBBF24',
        weight: 2.5,
        opacity: 0.88,
        dashArray: '6, 4',
        interactive: false,
      }).addTo(solarGroup);

      // Subtle sunrise & sunset azimuth vectors from house center
      const firstPt = solarSnapshot.arcSamples[0];
      const lastPt = solarSnapshot.arcSamples[solarSnapshot.arcSamples.length - 1];
      const sunriseTip = offsetLatLonByMeters(origin, firstPt.azimuthDeg, orbitRadiusM);
      const sunsetTip = offsetLatLonByMeters(origin, lastPt.azimuthDeg, orbitRadiusM);

      L.polyline(
        [
          [origin.lat, origin.lon],
          [sunriseTip.lat, sunriseTip.lon],
        ],
        {
          color: '#FDE68A',
          weight: 1.4,
          opacity: 0.65,
          dashArray: '3, 4',
          interactive: false,
        }
      ).addTo(solarGroup);

      L.polyline(
        [
          [origin.lat, origin.lon],
          [sunsetTip.lat, sunsetTip.lon],
        ],
        {
          color: '#FB923C',
          weight: 1.4,
          opacity: 0.65,
          dashArray: '3, 4',
          interactive: false,
        }
      ).addTo(solarGroup);
    }

    if (solarSnapshot.isDaylight) {
      const sunPos = offsetLatLonByMeters(origin, solarSnapshot.azimuthDeg, orbitRadiusM);

      // Dynamic cast shadow wedge opposite the solar azimuth behind the house
      const shadowReachM = Math.max(
        7,
        Math.min(orbitRadiusM * 0.95, 7 + solarSnapshot.shadowLengthFactor * 7.5)
      );
      const baseHalfSpanM = Math.max(4, Math.min(8, orbitRadiusM * 0.18));
      const leftBase = offsetLatLonByMeters(origin, solarSnapshot.azimuthDeg - 90, baseHalfSpanM);
      const rightBase = offsetLatLonByMeters(origin, solarSnapshot.azimuthDeg + 90, baseHalfSpanM);
      const leftTip = offsetLatLonByMeters(
        leftBase,
        solarSnapshot.shadowAzimuthDeg - 7,
        shadowReachM
      );
      const rightTip = offsetLatLonByMeters(
        rightBase,
        solarSnapshot.shadowAzimuthDeg + 7,
        shadowReachM
      );

      L.polygon(
        [
          [leftBase.lat, leftBase.lon],
          [rightBase.lat, rightBase.lon],
          [rightTip.lat, rightTip.lon],
          [leftTip.lat, leftTip.lon],
        ],
        {
          color: '#0F172A',
          weight: 1,
          opacity: 0.55,
          fillColor: '#0F172A',
          fillOpacity: 0.42,
          interactive: false,
        }
      ).addTo(solarGroup);

      // Live directional sunbeam ray from Sun disc to house center
      L.polyline(
        [
          [sunPos.lat, sunPos.lon],
          [origin.lat, origin.lon],
        ],
        {
          color: '#F59E0B',
          weight: 3,
          opacity: 0.92,
          interactive: false,
        }
      ).addTo(solarGroup);

      // House anchor dot
      L.circleMarker([origin.lat, origin.lon], {
        radius: 4.5,
        color: '#FEF3C7',
        weight: 2,
        fillColor: '#F59E0B',
        fillOpacity: 0.95,
        interactive: false,
      }).addTo(solarGroup);

      // Glowing Sun disc marker with live clock & elevation
      const clockText = formatMinutesToClock(solarMinutesOfDay);
      const elevText = `${Math.round(solarSnapshot.elevationDeg)}°`;
      L.marker([sunPos.lat, sunPos.lon], {
        interactive: false,
        zIndexOffset: 900,
        icon: L.divIcon({
          className: 'faixasegura-solar-marker',
          iconSize: [36, 36],
          iconAnchor: [18, 18],
          html: `<div style="position:relative;width:36px;height:36px;display:flex;align-items:center;justify-content:center;pointer-events:none;">
            <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
              <circle cx="18" cy="18" r="14" fill="rgba(245,158,11,0.28)" />
              <circle cx="18" cy="18" r="8.5" fill="#F59E0B" stroke="#FEF3C7" stroke-width="2" />
              <g stroke="#FDE68A" stroke-width="1.8" stroke-linecap="round">
                <line x1="18" y1="2.5" x2="18" y2="6" />
                <line x1="18" y1="30" x2="18" y2="33.5" />
                <line x1="2.5" y1="18" x2="6" y2="18" />
                <line x1="30" y1="18" x2="33.5" y2="18" />
                <line x1="7" y1="7" x2="9.5" y2="9.5" />
                <line x1="26.5" y1="26.5" x2="29" y2="29" />
                <line x1="29" y1="7" x2="26.5" y2="9.5" />
                <line x1="9.5" y1="26.5" x2="7" y2="29" />
              </g>
            </svg>
            <span style="position:absolute;top:34px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.9);color:#FDE68A;border:1px solid rgba(251,191,36,0.55);border-radius:6px;padding:1px 5px;font:700 10px/1.2 'IBM Plex Mono',monospace;white-space:nowrap;">${clockText} · ${elevText}</span>
          </div>`,
        }),
      }).addTo(solarGroup);
    }
  }, [
    solarOverlayEnabled,
    solarMinutesOfDay,
    solarSnapshot,
    houseSolarAnchor.origin,
    activeParcel.spatial.totalAreaM2,
  ]);

  const mapboxProxyKey = satelliteStatus?.mapboxConfigured ? 'mbx' : 'std';
  const appliedLayerKeyRef = useRef<string>(`${baseMapStyle}:${mapboxProxyKey}`);
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const nextLayerKey = `${baseMapStyle}:${mapboxProxyKey}`;
    if (appliedLayerKeyRef.current === nextLayerKey && tileLayerRef.current) {
      return;
    }
    appliedLayerKeyRef.current = nextLayerKey;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    tileLayerRef.current = createOfflineAwareLeafletTileLayer({
      style: baseMapStyle,
      maxZoom: MAX_MAP_ZOOM,
      tileCacheManager: tileCacheManagerRef.current,
      getActiveParcelId: () => activeParcelIdRef.current,
      onTileServed: (src) => handleTileServedRef.current(src),
    }).addTo(map);
  }, [baseMapStyle, mapboxProxyKey, mapInstanceRef]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const rafId = window.requestAnimationFrame(() => {
      if (mapContainerRef.current && !mapContainerRef.current.classList.contains('leaflet-container')) {
        mapContainerRef.current.classList.add('leaflet-container');
      }
      map.invalidateSize({ animate: false });
      tileLayerRef.current?.redraw();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [terrain3dMode, mapInstanceRef]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const rafId = window.requestAnimationFrame(() => {
      if (mapContainerRef.current && !mapContainerRef.current.classList.contains('leaflet-container')) {
        mapContainerRef.current.classList.add('leaflet-container');
      }
      map.invalidateSize({ animate: false });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [mapToolMode, assistedSubTool, mapInstanceRef]);

  const handleCenterOnActiveParcel = useCallback(
    (animate = true) => {
      const map = mapInstanceRef.current;
      if (!map) return;
      const bounds = computeParcelLeafletBounds(activeParcelObjRef.current);
      map.fitBounds(bounds.leafletBounds, {
        padding: [36, 36],
        maxZoom: 18,
        animate,
      });
      setCurrentZoom(map.getZoom());
    },
    [mapInstanceRef]
  );

  const handleZoomIn = useCallback(() => {
    mapInstanceRef.current?.zoomIn(1);
  }, [mapInstanceRef]);

  const handleZoomOut = useCallback(() => {
    mapInstanceRef.current?.zoomOut(1);
  }, [mapInstanceRef]);

  useEffect(() => {
    handleCenterOnActiveParcel(false);
  }, [activeParcel.id, handleCenterOnActiveParcel]);

  useEffect(() => {
    const group = overlaysGroupRef.current;
    if (!group) return;
    group.clearLayers();

    const sp = activeParcel.spatial;
    const mp = sp.multiPolygons;
    const meta = sp.decompositionMeta;
    const outerRadiusM = meta?.outerBufferRadiusM ?? 50;
    const isActivelyDrawingAssisted =
      mapToolMode === 'ASSISTED' &&
      (Boolean(assistedRedrawTargetId) ||
        assistedDraftPoints.length > 0 ||
        (assistedSubTool !== 'REVIEW' && assistedSubTool !== 'OWN_BOUNDARY'));
    const allowOverlayClick =
      mapToolMode === 'INSPECT' || (mapToolMode === 'ASSISTED' && !isActivelyDrawingAssisted);
    const zone1Label = resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_1');
    const zone2Label = resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_2');
    const zone3Label = resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_3');
    const easementsLabel = resolveLegalZoneDisplayLabel(activeParcel, 'EASEMENTS');
    const exemptLabel = resolveLegalZoneDisplayLabel(activeParcel, 'EXEMPT');
    const neighborOverflowLabel = resolveLegalZoneDisplayLabel(activeParcel, 'NEIGHBOR_OVERFLOW');
    const toLatLngs = (pts: LatLon[]): L.LatLngExpression[] => pts.map((p) => [p.lat, p.lon]);
    const toMultiPolyLatLngs = (
      multi: LatLonMultiPolygon | undefined,
      fallback?: LatLon[]
    ): L.LatLngExpression[][][] => {
      if (multi && multi.length > 0) {
        return multi
          .map((poly) =>
            poly
              .filter((ring) => ring.length >= 3)
              .map((ring) => ring.map((p) => [p.lat, p.lon] as [number, number]))
          )
          .filter((poly) => poly.length > 0);
      }
      if (fallback && fallback.length >= 3) {
        return [[fallback.map((p) => [p.lat, p.lon] as [number, number])]];
      }
      return [];
    };

    if (visibleLayers.orthophotoCv && activeParcel.cvAnalysis?.overlayDataUrl) {
      L.imageOverlay(
        activeParcel.cvAnalysis.overlayDataUrl,
        activeParcel.cvAnalysis.leafletBounds,
        { opacity: 0.54, interactive: false }
      ).addTo(group);
    }

    if (visibleLayers.exempt) {
      const exemptCoords = toMultiPolyLatLngs(mp?.exemptCore, sp.polygons.exemptCore);
      if (exemptCoords.length > 0 && sp.exemptAreaM2 > 0) {
        L.polygon(exemptCoords, {
          color: '#4ADE80',
          weight: 1.5,
          fillColor: '#4ADE80',
          fillOpacity: 0.16,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `${exemptLabel} (${sp.exemptAreaM2.toFixed(0)} m² · Ripícola/Agrícola: ${(meta?.riparianProtectedM2 ?? 0).toFixed(0)} m²)`,
            { sticky: true }
          )
          .on('click', () =>
            setSelectedZoneCallout(
              `${exemptLabel} (${sp.exemptAreaM2.toFixed(0)} m²): Fora das faixas obrigatórias ou protegida por galeria ripícola / regime agrícola (${(meta?.riparianProtectedM2 ?? 0).toFixed(0)} m²).`
            )
          )
          .addTo(group);
      }

      const riparianCoords = toMultiPolyLatLngs(mp?.riparianAndAgriExempt);
      if (riparianCoords.length > 0 && (meta?.riparianProtectedM2 ?? 0) > 0) {
        L.polygon(riparianCoords, {
          color: '#10B981',
          weight: 2,
          dashArray: '4, 3',
          fillColor: '#10B981',
          fillOpacity: 0.24,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `Galeria Ripícola / Solo Agrícola Protegido: ${(meta?.riparianProtectedM2 ?? 0).toFixed(0)} m² (Isenção DL 82/2021)`,
            { sticky: true }
          )
          .on('click', () =>
            setSelectedZoneCallout(
              `Galeria Ripícola / Solo Agrícola Protegido (${(meta?.riparianProtectedM2 ?? 0).toFixed(0)} m²): Vegetação ripícola junto a linha de água protegida contra corte raso (Art.º 49.º DL 82/2021).`
            )
          )
          .addTo(group);
      }
    }

    if (visibleLayers.zones675) {
      const z3Coords = toMultiPolyLatLngs(mp?.zone3Extended, sp.polygons.zone3Extended);
      if (z3Coords.length > 0 && sp.zone3ExtendedM2 > 0) {
        L.polygon(z3Coords, {
          color: '#F59E0B',
          weight: 2,
          fillColor: '#F59E0B',
          fillOpacity: 0.24,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `${zone3Label} (10–${outerRadiusM}m): ${sp.zone3ExtendedM2.toFixed(0)} m²`,
            { sticky: true }
          )
          .on('click', () =>
            setSelectedZoneCallout(
              `${zone3Label} (${sp.zone3ExtendedM2.toFixed(0)} m²): Mato rasteiro (<20 cm) e copas afastadas 4 m (10 m pinheiro/eucalipto).`
            )
          )
          .addTo(group);
      }

      const z2Coords = toMultiPolyLatLngs(mp?.zone2Near, sp.polygons.zone2Near);
      if (z2Coords.length > 0 && sp.zone2NearM2 > 0) {
        L.polygon(z2Coords, {
          color: '#EA580C',
          weight: 2,
          fillColor: '#EA580C',
          fillOpacity: 0.32,
          interactive: allowOverlayClick,
        })
          .bindTooltip(`${zone2Label}: ${sp.zone2NearM2.toFixed(0)} m²`, { sticky: true })
          .on('click', () =>
            setSelectedZoneCallout(
              `${zone2Label} (${sp.zone2NearM2.toFixed(0)} m²): Desramação a 50% / mín. 4m e zero copas a menos de 5m da parede.`
            )
          )
          .addTo(group);
      }

      const z1Coords = toMultiPolyLatLngs(mp?.zone1Immediate, sp.polygons.zone1Immediate);
      if (z1Coords.length > 0 && sp.zone1ImmediateM2 > 0) {
        L.polygon(z1Coords, {
          color: '#E11D48',
          weight: 2.5,
          fillColor: '#E11D48',
          fillOpacity: 0.42,
          interactive: allowOverlayClick,
        })
          .bindTooltip(`${zone1Label}: ${sp.zone1ImmediateM2.toFixed(0)} m²`, {
            sticky: true,
          })
          .on('click', () =>
            setSelectedZoneCallout(
              `${zone1Label} (${sp.zone1ImmediateM2.toFixed(0)} m²): Faixa inerte obrigatória (brita, lajeado ou solo mineral nu).`
            )
          )
          .addTo(group);
      }

      const nbInducedCoords = toMultiPolyLatLngs(mp?.neighborInducedObligation);
      if (nbInducedCoords.length > 0 && (meta?.neighborInducedCleanAreaM2 ?? 0) > 0) {
        L.polygon(nbInducedCoords, {
          color: '#FB7185',
          weight: 2,
          dashArray: '5, 4',
          fillColor: '#FB7185',
          fillOpacity: 0.14,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `Obrigação Induzida por Edifício Vizinho: ${(meta?.neighborInducedCleanAreaM2 ?? 0).toFixed(0)} m² dentro desta parcela`,
            { sticky: true }
          )
          .on('click', () =>
            setSelectedZoneCallout(
              `Obrigação Induzida por Vizinho (${(meta?.neighborInducedCleanAreaM2 ?? 0).toFixed(0)} m²): Área no interior do seu lote abrangida pelo raio legal de 50 m de habitação confinante externa.`
            )
          )
          .addTo(group);
      }
    }

    const easementCoords = toMultiPolyLatLngs(
      mp?.thirdPartyCorridor,
      sp.polygons.thirdPartyCorridor
    );
    if (visibleLayers.eredes && easementCoords.length > 0 && sp.thirdPartyEasementM2 > 0) {
      L.polygon(easementCoords, {
        color: '#06B6D4',
        weight: 2.5,
        fillColor: '#06B6D4',
        fillOpacity: 0.32,
        interactive: allowOverlayClick,
      })
        .bindTooltip(
          `${easementsLabel}: ${sp.thirdPartyEasementM2.toFixed(0)} m² (E-REDES ${(meta?.eredesEasementM2 ?? 0).toFixed(0)} m² · Rede Viária ${(meta?.roadEasementM2 ?? 0).toFixed(0)} m²)`,
          { sticky: true }
        )
        .on('click', () =>
          setSelectedZoneCallout(
            `${easementsLabel} (${sp.thirdPartyEasementM2.toFixed(0)} m²): E-REDES ${(meta?.eredesEasementM2 ?? 0).toFixed(0)} m² + Faixa Viária ${(meta?.roadEasementM2 ?? 0).toFixed(0)} m² — gestão da responsabilidade da entidade gestora (Art.º 49.º DL 82/2021, poupança ~${sp.estimatedEredesSavingsEur.toFixed(0)} €).`
          )
        )
        .addTo(group);
    }

    const neighborOverflowCoords = toMultiPolyLatLngs(
      mp?.neighborRiskOverflow,
      sp.polygons.neighborRiskParcel
    );
    if (visibleLayers.neighborRisk && neighborOverflowCoords.length > 0) {
      L.polygon(neighborOverflowCoords, {
        color: '#A855F7',
        weight: 2.5,
        dashArray: '5, 5',
        fillColor: '#A855F7',
        fillOpacity: 0.32,
        interactive: allowOverlayClick,
      })
        .bindTooltip(
          `${neighborOverflowLabel} (${(meta?.neighborOverflowRiskM2 ?? 0).toFixed(0)} m² · Fachada a ${sp.neighborMinDistanceM.toFixed(1)} m · NDVI ${activeParcel.neighborInfo.ndvi})`,
          { sticky: true }
        )
        .on('click', () =>
          setSelectedZoneCallout(
            `ALERTA VIZINHO (${neighborOverflowLabel}): Coroa de 50 m da sua habitação transborda ${(meta?.neighborOverflowRiskM2 ?? 0).toFixed(0)} m² para terreno confinante (${sp.neighborDirection}, parede a ${sp.neighborMinDistanceM.toFixed(1)} m). Pode emitir Requerimento GTF.`
          )
        )
        .addTo(group);
    }

    if (
      (visibleLayers.detectedContext || visibleLayers.neighborRisk || mapToolMode === 'ASSISTED') &&
      activeParcel.vectorContext?.neighborParcels
    ) {
      for (const np of activeParcel.vectorContext.neighborParcels) {
        if (np.polygon.length < 3) continue;
        L.polygon(toLatLngs(np.polygon), {
          color: '#6366F1',
          weight: assistedSelectedId === np.id ? 3.5 : 2.2,
          dashArray: '7, 5',
          fillColor: '#818CF8',
          fillOpacity: 0.12,
          interactive: allowOverlayClick,
        })
          .bindTooltip(`${np.label} · ${np.bupiRef}`, { sticky: true })
          .on('click', () => {
            setAssistedSelectedId(np.id);
            setSelectedZoneCallout(
              `${np.label} (${np.bupiRef}): Limite de propriedade vizinha confinante.`
            );
          })
          .addTo(group);
      }
    }

    if (visibleLayers.detectedContext && activeParcel.vectorContext) {
      for (const bldg of activeParcel.vectorContext.buildings) {
        if (bldg.footprint.length < 3) continue;
        if (bldg.role === 'NEIGHBOR') {
          const isUserDef = bldg.source === 'USER_DEFINED';
          const mat = bldg.roofMaterial;
          const fillColor =
            mat === 'CEMENT_CONCRETE'
              ? '#94A3B8'
              : mat === 'LIGHT_CONCRETE_WHITEWASH'
                ? '#E2E8F0'
                : mat === 'TERRACOTTA_TILE'
                  ? '#FB923C'
                  : '#C084FC';
          const matNote = mat ? ` · ${ROOF_MATERIAL_LABELS_PT[mat]}` : '';
          L.polygon(toLatLngs(bldg.footprint), {
            color: isUserDef ? '#6D28D9' : '#9333EA',
            weight: assistedSelectedId === bldg.id ? 3.5 : 2.2,
            fillColor,
            fillOpacity: 0.8,
            interactive: allowOverlayClick,
          })
            .bindTooltip(
              `${bldg.label}${matNote} · ${bldg.areaM2.toFixed(0)} m² (a ${bldg.distanceToParcelEdgeM.toFixed(1)} m da estrema)`,
              { sticky: true }
            )
            .on('click', () => {
              setAssistedSelectedId(bldg.id);
              setSelectedZoneCallout(
                `${bldg.label}${matNote}: Edifício externo a ${bldg.distanceToParcelEdgeM.toFixed(1)} m do limite da parcela — projeta faixa obrigatória sobre o seu terreno.`
              );
            })
            .addTo(group);
        }
      }

      for (const eas of activeParcel.vectorContext.easements) {
        if (eas.centerline.length < 2) continue;
        const isPower = eas.category === 'EREDES_MT_AT' || eas.category === 'REN_MAT';
        if (!isPower) continue;
        L.polyline(toLatLngs(eas.centerline), {
          color: '#06B6D4',
          weight: assistedSelectedId === eas.id ? 4.5 : 3,
          dashArray: eas.source === 'USER_DEFINED' ? undefined : '8, 4',
          interactive: allowOverlayClick,
        })
          .bindTooltip(`${eas.label} · ${eas.operatorLabel} (±${eas.bufferHalfWidthM} m)`, {
            sticky: true,
          })
          .on('click', () => {
            setAssistedSelectedId(eas.id);
            setSelectedZoneCallout(
              `${eas.label} (±${eas.bufferHalfWidthM} m · ${eas.operatorLabel}): Faixa linear subtraída à sua área obrigatória de limpeza.`
            );
          })
          .addTo(group);
      }

      for (const ex of activeParcel.vectorContext.exemptFeatures) {
        if (ex.centerline && ex.centerline.length >= 2) {
          L.polyline(toLatLngs(ex.centerline), {
            color: '#10B981',
            weight: assistedSelectedId === ex.id ? 4 : 2.5,
            dashArray: ex.source === 'USER_DEFINED' ? undefined : '3, 5',
            interactive: allowOverlayClick,
          })
            .bindTooltip(`${ex.label} · ${ex.legalBasis}`, { sticky: true })
            .on('click', () => {
              setAssistedSelectedId(ex.id);
              setSelectedZoneCallout(`${ex.label}: ${ex.legalBasis}`);
            })
            .addTo(group);
        } else if (ex.polygon && ex.polygon.length >= 3) {
          const isPoolWater = ex.category === 'IMPERVIOUS_WATER';
          L.polygon(toLatLngs(ex.polygon), {
            color: isPoolWater ? '#0284C7' : '#059669',
            weight: assistedSelectedId === ex.id ? 3.5 : isPoolWater ? 2.5 : 2,
            fillColor: isPoolWater ? '#38BDF8' : '#10B981',
            fillOpacity: isPoolWater ? 0.56 : 0.28,
            interactive: allowOverlayClick,
          })
            .bindTooltip(`${ex.label} · ${ex.legalBasis}`, { sticky: true })
            .on('click', () => {
              setAssistedSelectedId(ex.id);
              setSelectedZoneCallout(`${ex.label}: ${ex.legalBasis}`);
            })
            .addTo(group);
        }
      }

      const waterPt =
        activeParcel.vectorContext.nearestWaterPoint ??
        synthesizeDeterministicWaterPointFallback(activeParcel);
      const capacityNote = waterPt.capacityM3
        ? `${waterPt.capacityM3} m³`
        : waterPt.fireTruckAccessible
          ? 'acesso autotanque'
          : 'acesso ligeiro';
      L.circleMarker([waterPt.coordinatesWgs84.lat, waterPt.coordinatesWgs84.lon], {
        radius: 6,
        color: '#FFFFFF',
        weight: 2,
        fillColor: '#0284C7',
        fillOpacity: 0.95,
        interactive: allowOverlayClick,
      })
        .bindTooltip(
          `${waterPt.labelPt} (${waterPt.distanceToParcelEdgeM} m da estrema)`,
          { sticky: true }
        )
        .on('click', () =>
          setSelectedZoneCallout(
            `${waterPt.labelPt}: A ${waterPt.distanceToParcelEdgeM} m da estrema (${capacityNote}).`
          )
        )
        .addTo(group);
    }

    if (
      (visibleLayers.detectedContext || visibleLayers.eredes || visibleLayers.orthophotoCv) &&
      activeParcel.vectorContext
    ) {
      for (const eas of activeParcel.vectorContext.easements) {
        if (eas.category !== 'PUBLIC_ROAD' || eas.centerline.length < 2) continue;
        const latLngs = toLatLngs(eas.centerline);
        const isSelected = assistedSelectedId === eas.id;
        const isCvRoad = eas.source === 'CV_ORTHOPHOTO_25CM';
        // High-contrast cartographic outer road casing so roads stand out against dark pine forest & bright asphalt
        L.polyline(latLngs, {
          color: '#0F172A',
          weight: isSelected ? 8.5 : 6.5,
          opacity: 0.84,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(group);
        L.polyline(latLngs, {
          color: '#FBBF24',
          weight: isSelected ? 4.5 : 3.2,
          opacity: 0.98,
          dashArray: isCvRoad ? '8, 5' : undefined,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `Estrada / Via: ${eas.label} · ${eas.operatorLabel} (±${eas.bufferHalfWidthM} m)`,
            { sticky: true }
          )
          .on('click', () => {
            setAssistedSelectedId(eas.id);
            setSelectedZoneCallout(
              `${eas.label} (±${eas.bufferHalfWidthM} m · ${eas.operatorLabel}): Estrada / caminho identificado junto à parcela (faixa viária subtraída à obrigação própria quando interseta o terreno).`
            );
          })
          .addTo(group);
      }
    }

    const ownVectorBldgs = (activeParcel.vectorContext?.buildings ?? []).filter(
      (b) => b.role === 'OWN' && b.footprint.length >= 3
    );
    if (ownVectorBldgs.length > 0) {
      for (const bldg of ownVectorBldgs) {
        const mat = bldg.roofMaterial;
        const ownFill =
          mat === 'CEMENT_CONCRETE'
            ? '#CBD5E1'
            : mat === 'TERRACOTTA_TILE'
              ? '#FED7AA'
              : '#FFFFFF';
        const ownStroke =
          mat === 'TERRACOTTA_TILE'
            ? '#9A3412'
            : bldg.source === 'USER_DEFINED'
              ? '#14532D'
              : '#0F172A';
        const matNote = mat ? ` · ${ROOF_MATERIAL_LABELS_PT[mat]}` : '';
        L.polygon(toLatLngs(bldg.footprint), {
          color: ownStroke,
          weight: assistedSelectedId === bldg.id ? 3.2 : 2,
          fillColor: ownFill,
          fillOpacity: 0.92,
          interactive: allowOverlayClick,
        })
          .bindTooltip(`${bldg.label}${matNote} (${bldg.areaM2.toFixed(0)} m²)`, { sticky: true })
          .on('click', () => {
            setAssistedSelectedId(bldg.id);
            setSelectedZoneCallout(
              `${bldg.label}${matNote} (${bldg.areaM2.toFixed(0)} m²): Edificação própria na parcela que gera as faixas concêntricas 0–2 m, 2–10 m e 10–50 m.`
            );
          })
          .addTo(group);
      }
    } else {
      const ownBldgCoords = toMultiPolyLatLngs(mp?.ownBuildings, sp.polygons.buildingFootprint);
      if (ownBldgCoords.length > 0) {
        L.polygon(ownBldgCoords, {
          color: '#0F172A',
          weight: 1.5,
          fillColor: '#FFFFFF',
          fillOpacity: 0.92,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `Edificação Própria na Parcela (${(meta?.ownBuildingsAreaM2 ?? 102).toFixed(0)} m²)`,
            { sticky: true }
          )
          .addTo(group);
      }
    }

    if (visibleLayers.orthophotoCv && activeParcel.cvAnalysis) {
      for (const roof of activeParcel.cvAnalysis.detectedRoofs) {
        if (
          !roof.isUnmappedInOsm ||
          roof.reviewStatus === 'DISMISSED' ||
          roof.reviewStatus === 'ACCEPTED' ||
          roof.footprintWgs84.length < 3
        ) {
          continue;
        }
        L.polygon(toLatLngs(roof.footprintWgs84), {
          color: '#F43F5E',
          weight: assistedSelectedId === roof.id ? 3.5 : 2.5,
          dashArray: '4, 3',
          fillColor: '#F43F5E',
          fillOpacity: 0.52,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `${roof.label} · ${roof.areaM2.toFixed(1)} m² (Confiança ${Math.round(roof.confidence * 100)}%)`,
            { sticky: true }
          )
          .on('click', () => {
            setAssistedSelectedId(roof.id);
            setSelectedZoneCallout(
              `${roof.label} (${roof.areaM2.toFixed(1)} m²): Cobertura detetada em ortofoto 25 cm não constante no OSM/Cadastro. Pode validá-la ou descartá-la em Edição Assistida.`
            );
          })
          .addTo(group);
      }

      if (!visibleLayers.detectedContext || !activeParcel.cvAnalysis.fusedIntoVectorContext) {
        for (const pool of activeParcel.cvAnalysis.detectedPools ?? []) {
          if (pool.footprintWgs84.length < 3) continue;
          L.polygon(toLatLngs(pool.footprintWgs84), {
            color: '#0284C7',
            weight: assistedSelectedId === pool.id ? 3.5 : 2.5,
            fillColor: '#38BDF8',
            fillOpacity: 0.58,
            interactive: allowOverlayClick,
          })
            .bindTooltip(
              `${pool.labelPt} · ${pool.areaM2.toFixed(1)} m² (~${pool.estimatedVolumeM3} m³)`,
              { sticky: true }
            )
            .on('click', () => {
              setAssistedSelectedId(pool.id);
              setSelectedZoneCallout(
                `${pool.labelPt} (${pool.areaM2.toFixed(1)} m² · ~${pool.estimatedVolumeM3} m³): Superfície incombustível detetada em ortofoto 25 cm${
                  pool.usableForFirefightingSuction ? ' e reserva hídrica útil para motobomba.' : '.'
                }`
              );
            })
            .addTo(group);
        }

        for (const road of activeParcel.cvAnalysis.detectedRoads ?? []) {
          if (road.centerlineWgs84.length < 2) continue;
          const latLngs = toLatLngs(road.centerlineWgs84);
          const isSelected = assistedSelectedId === road.id;
          L.polyline(latLngs, {
            color: '#0F172A',
            weight: isSelected ? 8.5 : 6.5,
            opacity: 0.84,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false,
          }).addTo(group);
          L.polyline(latLngs, {
            color: '#FBBF24',
            weight: isSelected ? 4.5 : 3.2,
            opacity: 0.98,
            dashArray: '8, 5',
            lineCap: 'round',
            lineJoin: 'round',
            interactive: allowOverlayClick,
          })
            .bindTooltip(
              `${road.labelPt} · ~${road.estimatedWidthM.toFixed(1)} m larg. (±${road.bufferHalfWidthM} m)`,
              { sticky: true }
            )
            .on('click', () => {
              setAssistedSelectedId(road.id);
              setSelectedZoneCallout(
                `${road.labelPt} (comprimento ${road.lengthM.toFixed(0)} m · largura ~${road.estimatedWidthM.toFixed(1)} m): Via / acesso detetado na ortofoto 25 cm.`
              );
            })
            .addTo(group);
        }
      }

      for (const crown of activeParcel.cvAnalysis.crowns) {
        if (crown.polygonWgs84.length < 3) continue;
        const isProtectedOak = crown.humanOverride === 'PROTECTED_QUERCUS';
        const isViolating = crown.violationRulePt !== null;
        const strokeColor = isProtectedOak
          ? '#D97706'
          : isViolating
            ? '#DC2626'
            : '#15803D';
        const fillColor = isProtectedOak
          ? '#F59E0B'
          : isViolating
            ? '#EF4444'
            : '#22C55E';
        L.polygon(toLatLngs(crown.polygonWgs84), {
          color: strokeColor,
          weight: assistedSelectedId === crown.id ? 3 : isViolating || isProtectedOak ? 2 : 1.5,
          dashArray: isViolating ? '3, 3' : undefined,
          fillColor,
          fillOpacity: isViolating ? 0.34 : isProtectedOak ? 0.32 : 0.2,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            `Copa Ø ${crown.diameterM.toFixed(1)} m (${
              isProtectedOak
                ? 'Sobreiro/Azinheira Protegida ICNF'
                : crown.speciesGroup === 'RESINOUS_EUCALYPT'
                  ? 'Pinheiro/Eucalipto'
                  : 'Folhosa/Quercínea'
            }) · Parede: ${crown.distanceToBuildingWallM.toFixed(1)} m · Copa vizinha: ${crown.nearestCrownDistanceM.toFixed(1)} m${isViolating ? ` · ${crown.violationRulePt}` : ' · Conforme'}`,
            { sticky: true }
          )
          .on('click', () => {
            setAssistedSelectedId(crown.id);
            setSelectedZoneCallout(
              `Copa Individual ${crown.id} (Ø ${crown.diameterM.toFixed(1)} m · ${crown.areaM2.toFixed(1)} m²): A ${crown.distanceToBuildingWallM.toFixed(1)} m da fachada — ${
                isProtectedOak
                  ? 'Marcada como Quercínea Protegida (DL 169/2001)'
                  : crown.violationRulePt ?? 'Cumpre Despacho n.º 675/2026'
              }.`
            );
          })
          .addTo(group);
      }

      for (const bridge of activeParcel.cvAnalysis.propagationBridges ?? []) {
        const isRoofBridge = bridge.kind === 'ROOF_OVERHANG';
        L.polyline(
          [
            [bridge.fromWgs84.lat, bridge.fromWgs84.lon],
            [bridge.toWgs84.lat, bridge.toWgs84.lon],
          ],
          {
            color: isRoofBridge ? '#DC2626' : '#EA580C',
            weight: isRoofBridge ? 3.5 : 2.5,
            dashArray: isRoofBridge ? '4, 4' : '6, 4',
            opacity: 0.92,
            interactive: allowOverlayClick,
          }
        )
          .bindTooltip(bridge.rulePt, { sticky: true })
          .on('click', () => {
            setSelectedZoneCallout(`Ponte Crítica de Propagação: ${bridge.rulePt}`);
          })
          .addTo(group);
      }
    }

    L.polygon(toLatLngs(sp.polygons.parcel), {
      color: '#FACC15',
      weight: assistedSelectedId === 'OWN_PARCEL' ? 4 : 3,
      dashArray: '8, 6',
      fillColor: '#FACC15',
      fillOpacity: 0.05,
      interactive: false,
    }).addTo(group);

    if (mapToolMode === 'ASSISTED' && !isActivelyDrawingAssisted && sp.polygons.parcel.length >= 3) {
      const closedRing = [...sp.polygons.parcel, sp.polygons.parcel[0]];
      L.polyline(toLatLngs(closedRing), {
        color: '#FACC15',
        opacity: 0.01,
        weight: 14,
        interactive: true,
      })
        .bindTooltip(`Limite da Propriedade: ${activeParcel.label} (clique para editar vértices)`, {
          sticky: true,
        })
        .on('click', () => {
          setAssistedSelectedId('OWN_PARCEL');
          setSelectedZoneCallout(
            `Limite da Propriedade Própria (${activeParcel.label} · ${sp.totalAreaM2.toFixed(0)} m²): Arraste os vértices amarelos ou clique em + nas arestas para afinar a estrema.`
          );
        })
        .addTo(group);
    }

    if (snapPreviewCandidates.length > 0) {
      snapPreviewCandidates.forEach((cand, idx) => {
        if (cand.verticesWgs84.length < 3) return;
        const isSelected = idx === snapSelectedCandidateIndex;
        L.polygon(toLatLngs(cand.verticesWgs84), {
          color: isSelected ? '#22C55E' : '#F59E0B',
          weight: isSelected ? 3.5 : 2.5,
          dashArray: isSelected ? undefined : '6, 4',
          fillColor: isSelected ? '#22C55E' : '#F59E0B',
          fillOpacity: isSelected ? 0.28 : 0.14,
          interactive: false,
        })
          .bindTooltip(
            `${cand.labelPt} · ${cand.areaM2.toLocaleString('pt-PT')} m²`,
            { sticky: true }
          )
          .addTo(group);
      });

      if (effisThermal) {
        for (const hs of effisThermal.hotspots ?? []) {
          L.circleMarker([hs.lat, hs.lon], {
            radius: 6,
            color: '#FDE047',
            weight: 2,
            fillColor: '#EA580C',
            fillOpacity: 0.9,
          })
            .bindTooltip(
              `Anomalia Térmica Satélite VIIRS 375m: FRP ${hs.frpMw.toFixed(1)} MW (${hs.sensor})`,
              { sticky: true }
            )
            .addTo(group);
        }
        for (const ba of effisThermal.burntPerimeters ?? []) {
          if (ba.polygonWgs84.length >= 3) {
            L.polygon(toLatLngs(ba.polygonWgs84), {
              color: '#991B1B',
              weight: 2,
              dashArray: '4, 3',
              fillColor: '#EF4444',
              fillOpacity: 0.22,
            })
              .bindTooltip(
                `Perímetro Ardido EFFIS (${ba.municipality} · ${ba.areaHa.toFixed(1)} ha) · Frente a ${effisThermal.minDistanceToParcelEdgeM ?? 0} m da estrema`,
                { sticky: true }
              )
              .addTo(group);
          }
        }
      }
    }

    if (drawnVertices.length > 0) {
      if (drawnVertices.length >= 3) {
        L.polygon(toLatLngs(drawnVertices), {
          color: '#38BDF8',
          weight: 2.5,
          fillColor: '#38BDF8',
          fillOpacity: 0.25,
        }).addTo(group);
      } else if (drawnVertices.length === 2) {
        L.polyline(toLatLngs(drawnVertices), {
          color: '#38BDF8',
          weight: 2.5,
          dashArray: '6 4',
        }).addTo(group);
      }

      const isDeleteMode = drawVertexActionMode === 'DELETE_VERTEX';
      drawnVertices.forEach((pt, idx) => {
        const badgeClasses = isDeleteMode
          ? 'w-7 h-7 rounded-full bg-[#DC2626] border-2 border-white text-white text-[10px] font-mono font-bold flex items-center justify-center shadow-md cursor-pointer'
          : 'w-6 h-6 rounded-full bg-[#FACC15] border-2 border-[#0F172A] text-slate-950 text-[10px] font-mono font-bold flex items-center justify-center shadow-md cursor-grab';
        const sizePx = isDeleteMode ? 28 : 24;
        const anchorPx = sizePx / 2;

        const marker = L.marker([pt.lat, pt.lon], {
          draggable: !isDeleteMode,
          icon: L.divIcon({
            className: 'fs-draw-vertex-handle bg-transparent border-0',
            html: `<div data-testid="map-draw-vertex-marker-${idx}" class="${badgeClasses}">${
              isDeleteMode ? `V${idx + 1}×` : `V${idx + 1}`
            }</div>`,
            iconSize: [sizePx, sizePx],
            iconAnchor: [anchorPx, anchorPx],
          }),
          title: isDeleteMode
            ? `Clique para apagar vértice V${idx + 1}`
            : `Vértice V${idx + 1} (${pt.lat.toFixed(6)}, ${pt.lon.toFixed(6)}) · Arraste para mover`,
        });

        marker.on('click', (ev: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(ev);
          if (drawVertexActionModeRef.current === 'DELETE_VERTEX') {
            onDeleteDrawnVertexAt(idx);
          }
        });

        marker.on('contextmenu', (ev: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(ev);
          onDeleteDrawnVertexAt(idx);
        });

        marker.on('dragend', () => {
          const pos = marker.getLatLng();
          clearDrawErrorRef.current();
          setDrawnVertices((prev) =>
            updatePolygonVertexAt(prev, idx, {
              lat: pos.lat,
              lon: pos.lng,
            })
          );
        });

        marker.addTo(group);
      });
    }

    if (mapToolMode === 'ASSISTED' && assistedDraftPoints.length > 0) {
      const isLineDraft =
        assistedSubTool === 'EASEMENT_LINE' ||
        (assistedSubTool === 'EXEMPT_ZONE' && assistedExemptPreset === 'RIPARIAN_WATERWAY');

      if (isLineDraft && assistedDraftPoints.length >= 2) {
        L.polyline(toLatLngs(assistedDraftPoints), {
          color: assistedSubTool === 'EASEMENT_LINE' ? '#06B6D4' : '#10B981',
          weight: 3.5,
          dashArray: '6, 4',
        }).addTo(group);
      } else if (!isLineDraft && assistedDraftPoints.length >= 3) {
        L.polygon(toLatLngs(assistedDraftPoints), {
          color: '#22C55E',
          weight: 2.5,
          fillColor: '#22C55E',
          fillOpacity: 0.26,
        }).addTo(group);
      } else if (assistedDraftPoints.length === 2) {
        L.polyline(toLatLngs(assistedDraftPoints), {
          color: '#22C55E',
          weight: 2.5,
          dashArray: '5, 4',
        }).addTo(group);
      }

      assistedDraftPoints.forEach((pt, idx) => {
        const marker = L.marker([pt.lat, pt.lon], {
          draggable: true,
          icon: L.divIcon({
            className: 'fs-hitl-draft-handle bg-transparent border-0',
            html: `<div data-testid="hitl-draft-marker-${idx}" class="w-6 h-6 rounded-full bg-[#22C55E] border-2 border-[#0F172A] text-slate-950 text-[10px] font-mono font-bold flex items-center justify-center shadow-md cursor-grab">P${idx + 1}</div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12],
          }),
        });
        marker.on('dragend', () => {
          const pos = marker.getLatLng();
          setAssistedDraftPoints((prev) =>
            updatePolygonVertexAt(prev, idx, { lat: pos.lat, lon: pos.lng })
          );
        });
        marker.addTo(group);
      });
    }

    // Live On-Map Vertex & Midpoint Handle Editor for any selected element in Assisted Mode
    if (
      mapToolMode === 'ASSISTED' &&
      !assistedRedrawTargetId &&
      assistedDraftPoints.length === 0 &&
      assistedSelectedId
    ) {
      const editableTarget = resolveEditableElement(activeParcel, assistedSelectedId);
      if (editableTarget && editableTarget.points.length >= editableTarget.minPoints) {
        if (editableTarget.isClosedPolygon) {
          L.polygon(toLatLngs(editableTarget.points), {
            color: '#22C55E',
            weight: 3,
            dashArray: '4, 3',
            fillOpacity: 0,
            interactive: false,
          }).addTo(group);
        } else {
          L.polyline(toLatLngs(editableTarget.points), {
            color: '#22C55E',
            weight: 3.5,
            dashArray: '4, 3',
            interactive: false,
          }).addTo(group);
        }

        const maxEdges = editableTarget.isClosedPolygon
          ? editableTarget.points.length
          : editableTarget.points.length - 1;

        for (let edgeIdx = 0; edgeIdx < maxEdges; edgeIdx++) {
          const a = editableTarget.points[edgeIdx];
          const b = editableTarget.points[(edgeIdx + 1) % editableTarget.points.length];
          const midLat = (a.lat + b.lat) * 0.5;
          const midLon = (a.lon + b.lon) * 0.5;
          const midMarker = L.marker([midLat, midLon], {
            icon: L.divIcon({
              className: 'fs-hitl-midpoint-handle bg-transparent border-0',
              html: `<div data-testid="hitl-midpoint-handle-${edgeIdx}" class="w-4 h-4 rounded-full bg-[#0F172A] border border-[#22C55E] text-[#4ADE80] text-[10px] font-mono font-bold flex items-center justify-center shadow-sm cursor-pointer">+</div>`,
              iconSize: [16, 16],
              iconAnchor: [8, 8],
            }),
            title: 'Clique para inserir um novo canto nesta aresta',
          });
          midMarker.on('click', (ev: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(ev);
            const nextParcel = insertEditableElementVertexAtEdge(
              activeParcelObjRef.current,
              editableTarget.id,
              edgeIdx
            );
            if (editableTarget.kind === 'CV_UNREVIEWED_ROOF') {
              setAssistedSelectedId(`hitl-${editableTarget.id}`);
            } else if (editableTarget.kind === 'CV_UNREVIEWED_POOL') {
              setAssistedSelectedId(`exempt-${editableTarget.id}`);
            }
            commitAssistedMutationRef.current(
              nextParcel,
              `Novo vértice inserido em "${editableTarget.label}" — arraste-o para ajustar o canto.`
            );
          });
          midMarker.addTo(group);
        }

        editableTarget.points.forEach((pt, vIdx) => {
          const canDeleteVertex = editableTarget.points.length > editableTarget.minPoints;
          const vMarker = L.marker([pt.lat, pt.lon], {
            draggable: true,
            icon: L.divIcon({
              className: 'fs-hitl-edit-vertex bg-transparent border-0',
              html: `<div data-testid="hitl-edit-vertex-${vIdx}" class="w-5 h-5 rounded-full bg-[#FACC15] border-2 border-[#0F172A] text-slate-950 text-[9px] font-mono font-bold flex items-center justify-center shadow-md cursor-grab">V${vIdx + 1}</div>`,
              iconSize: [20, 20],
              iconAnchor: [10, 10],
            }),
            title: canDeleteVertex
              ? `Vértice V${vIdx + 1} · Arraste para mover · Clique direito para apagar`
              : `Vértice V${vIdx + 1} · Arraste para mover`,
          });

          vMarker.on('click', (ev: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(ev);
          });

          vMarker.on('contextmenu', (ev: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(ev);
            if (!canDeleteVertex) return;
            const nextParcel = removeEditableElementVertex(
              activeParcelObjRef.current,
              editableTarget.id,
              vIdx
            );
            commitAssistedMutationRef.current(
              nextParcel,
              `Vértice V${vIdx + 1} removido de "${editableTarget.label}".`
            );
          });

          vMarker.on('dragend', () => {
            const pos = vMarker.getLatLng();
            const nextPts = editableTarget.points.map((orig, k) =>
              k === vIdx
                ? { lat: Number(pos.lat.toFixed(6)), lon: Number(pos.lng.toFixed(6)) }
                : orig
            );
            const nextParcel = updateEditableElementGeometry(
              activeParcelObjRef.current,
              editableTarget.id,
              nextPts
            );
            if (editableTarget.kind === 'CV_UNREVIEWED_ROOF') {
              setAssistedSelectedId(`hitl-${editableTarget.id}`);
            } else if (editableTarget.kind === 'CV_UNREVIEWED_POOL') {
              setAssistedSelectedId(`exempt-${editableTarget.id}`);
            }
            commitAssistedMutationRef.current(
              nextParcel,
              `Vértice V${vIdx + 1} de "${editableTarget.label}" ajustado e faixas EPSG:3763 recalculadas.`
            );
          });

          vMarker.addTo(group);
        });
      }
    }

    // Cartographic On-Map Labels Overlay (elements & customized zones) with screen-space de-clustering
    if (activeParcel.showMapLabels || mapToolMode === 'ASSISTED') {
      const mapRef = mapInstanceRef.current;
      const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];

      const addCartographicLabel = (
        pt: LatLon | null,
        text: string,
        borderTailwindClass: string
      ) => {
        if (!pt || !text.trim()) return;
        const cleanText = text.trim().length > 32 ? `${text.trim().slice(0, 31)}…` : text.trim();
        const shortText = escapeMapLabelHtml(cleanText);
        const estW = Math.max(64, cleanText.length * 6.1 + 16);
        const estH = 21;

        let renderLat = pt.lat;
        let renderLon = pt.lon;

        if (mapRef) {
          const basePx = mapRef.latLngToContainerPoint([pt.lat, pt.lon]);
          const candidateOffsets: Array<[number, number]> = [
            [0, 0],
            [0, -23],
            [0, 23],
            [0, -45],
            [0, 45],
            [36, -23],
            [-36, 23],
          ];
          let chosenPx: { x: number; y: number } | null = null;
          for (const [dx, dy] of candidateOffsets) {
            const cx = basePx.x + dx;
            const cy = basePx.y + dy;
            const collides = placedBoxes.some(
              (b) =>
                Math.abs(cx - b.x) < (estW + b.w) * 0.5 + 4 &&
                Math.abs(cy - b.y) < (estH + b.h) * 0.5 + 3
            );
            if (!collides) {
              chosenPx = { x: cx, y: cy };
              break;
            }
          }
          if (!chosenPx) return;
          placedBoxes.push({ x: chosenPx.x, y: chosenPx.y, w: estW, h: estH });
          const nudgedLatLng = mapRef.containerPointToLatLng([chosenPx.x, chosenPx.y]);
          renderLat = nudgedLatLng.lat;
          renderLon = nudgedLatLng.lng;
        }

        L.marker([renderLat, renderLon], {
          interactive: false,
          icon: L.divIcon({
            className: 'fs-cartographic-map-label bg-transparent border-0 pointer-events-none',
            html: `<div class="px-1.5 py-0.5 rounded bg-slate-950/90 border ${borderTailwindClass} text-white text-[10px] font-medium whitespace-nowrap shadow-xs pointer-events-none -translate-x-1/2 -translate-y-1/2">${shortText}</div>`,
            iconSize: [0, 0],
            iconAnchor: [0, 0],
          }),
        }).addTo(group);
      };

      if (activeParcel.vectorContext) {
        for (const bldg of activeParcel.vectorContext.buildings) {
          addCartographicLabel(
            centroidOfLatLons(bldg.footprint),
            bldg.label,
            bldg.role === 'OWN' ? 'border-emerald-400' : 'border-purple-400'
          );
        }
        for (const ex of activeParcel.vectorContext.exemptFeatures) {
          const pts = ex.polygon ?? ex.centerline ?? [];
          addCartographicLabel(
            centroidOfLatLons(pts),
            ex.label,
            ex.category === 'IMPERVIOUS_WATER' ? 'border-sky-400' : 'border-emerald-500'
          );
        }
        for (const np of activeParcel.vectorContext.neighborParcels ?? []) {
          addCartographicLabel(centroidOfLatLons(np.polygon), np.label, 'border-indigo-400');
        }
      }

      if (activeParcel.showMapLabels) {
        const northAnchor =
          activeParcel.vertices.length > 0
            ? activeParcel.vertices.reduce((best, v) => (v.lat > best.lat ? v : best))
            : sp.centroidWgs84;
        addCartographicLabel(northAnchor, activeParcel.label, 'border-amber-400');
      }

      if (activeParcel.showMapLabels && activeParcel.customZoneLabels) {
        if (activeParcel.customZoneLabels.ZONE_1 && sp.polygons.zone1Immediate.length >= 3) {
          const z1SouthPt = sp.polygons.zone1Immediate.reduce((best, v) =>
            v.lat < best.lat ? v : best
          );
          addCartographicLabel(z1SouthPt, activeParcel.customZoneLabels.ZONE_1, 'border-rose-400');
        }
        if (activeParcel.customZoneLabels.ZONE_2 && sp.polygons.zone2Near.length >= 3) {
          const z2EastPt = sp.polygons.zone2Near.reduce((best, v) =>
            v.lon > best.lon ? v : best
          );
          addCartographicLabel(z2EastPt, activeParcel.customZoneLabels.ZONE_2, 'border-orange-400');
        }
        if (activeParcel.customZoneLabels.ZONE_3 && sp.polygons.zone3Extended.length >= 3) {
          const z3SouthPt = sp.polygons.zone3Extended.reduce((best, v) =>
            v.lat < best.lat ? v : best
          );
          addCartographicLabel(z3SouthPt, activeParcel.customZoneLabels.ZONE_3, 'border-amber-400');
        }
      }
    }

    if (visibleLayers.hazardPerimeter) {
      L.circle([sp.centroidWgs84.lat, sp.centroidWgs84.lon], {
        radius: proximityAlertRadiusKm * 1000,
        color: '#22C55E',
        weight: 1.5,
        dashArray: '6, 6',
        fillColor: '#22C55E',
        fillOpacity: 0.03,
        interactive: false,
      }).addTo(group);

      storms.forEach((st) => {
        const stormColor =
          st.severity === 'RED'
            ? '#DC2626'
            : st.severity === 'ORANGE'
              ? '#D97706'
              : '#0284C7';
        const distKm = haversineDistanceKm(sp.centroidWgs84, { lat: st.lat, lon: st.lon });

        L.circle([st.lat, st.lon], {
          radius: st.radiusKm * 1000,
          color: stormColor,
          weight: 2,
          dashArray: '6, 4',
          fillColor: stormColor,
          fillOpacity: 0.12,
        })
          .bindTooltip(
            `Tempestade / Aviso Meteorológico: ${st.title} · Rajadas ${st.maxWindKmh} km/h (${distKm.toFixed(1)} km)`,
            { sticky: true }
          )
          .on('click', () =>
            setSelectedZoneCallout(
              `ALERTA TEMPESTADE (${st.municipality}): ${st.title} — Vento até ${st.maxWindKmh} km/h, precipitação ${st.precipitationMmH} mm/h (${st.validUntil}).`
            )
          )
          .addTo(group);

        L.circleMarker([st.lat, st.lon], {
          radius: 7,
          color: '#FFFFFF',
          weight: 2,
          fillColor: stormColor,
          fillOpacity: 0.95,
        })
          .bindTooltip(
            `Centro de Tempestade (${st.municipality}): ${distKm.toFixed(1)} km · ${st.maxWindKmh} km/h`,
            { sticky: true }
          )
          .addTo(group);
      });

      fires.forEach((f) => {
        L.circleMarker([f.lat, f.lon], {
          radius: 8,
          color: '#FFFFFF',
          weight: 2,
          fillColor: '#DC2626',
          fillOpacity: 0.95,
        })
          .bindTooltip(`Fogo Ativo ANEPC: ${f.municipality} (${f.distanceKm.toFixed(1)} km)`, {
            sticky: true,
          })
          .on('click', () =>
            setSelectedZoneCallout(
              `OCORRÊNCIA ANEPC (${f.municipality} · ${f.parish}): Incêndio em ${f.nature} (${f.status}) a ${f.distanceKm.toFixed(1)} km deste terreno (${f.operatives} operacionais).`
            )
          )
          .addTo(group);
      });
    }

    if (visibleLayers.groupBuyRadar && groupBuyCircles.length > 0) {
      for (const gb of groupBuyCircles) {
        L.circle([gb.centerWgs84.lat, gb.centerWgs84.lon], {
          radius: gb.diffuseRadiusM,
          color: '#16A34A',
          weight: 1.5,
          dashArray: '8, 6',
          fillColor: '#22C55E',
          fillOpacity: 0.12,
          interactive: allowOverlayClick,
        })
          .bindTooltip(
            gb.discountPct > 0
              ? `Radar Desconto Vizinhança (geohash6 ${gb.geohash6}) · ${gb.participantCount} terrenos · -${gb.discountPct}% mobilização`
              : `Radar Agrupamento (geohash6 ${gb.geohash6}) · ${gb.participantCount} terreno registado`,
            { sticky: true }
          )
          .on('click', () =>
            setSelectedZoneCallout(
              `${gb.whatsappMessagePt} (Célula difusa geohash6 ${gb.geohash6} sem expor estremas privadas).`
            )
          )
          .addTo(group);
      }
    }

    if (visibleLayers.rothermelCorridor && rothermelModel.criticalCorridorPolygonWgs84.length >= 3) {
      L.polygon(
        rothermelModel.criticalCorridorPolygonWgs84.map(
          (pt) => [pt.lat, pt.lon] as [number, number]
        ),
        {
          color: '#EA580C',
          weight: 2,
          dashArray: '6, 4',
          fillColor: '#F97316',
          fillOpacity: 0.16,
          interactive: allowOverlayClick,
        }
      )
        .bindTooltip(
          `Corredor Topográfico Crítico (${rothermelModel.criticalFireEntryCardinalPt} · ${rothermelModel.slopeSpreadMultiplier.toFixed(1)}x Rothermel · Chama ~${rothermelModel.estimatedFlameLengthM.toFixed(1)} m)`,
          { sticky: true }
        )
        .on('click', () =>
          setSelectedZoneCallout(
            `CORREDOR TOPOGRÁFICO CRÍTICO (Rothermel 300x300m): Entrada dominante ${rothermelModel.criticalFireEntryCardinalPt} (${rothermelModel.slopeSpreadMultiplier.toFixed(1)}x propagação). ${rothermelModel.tacticalClearingDirectivePt}`
          )
        )
        .addTo(group);

      const [rStart, rEnd] = rothermelModel.ridgelineAxisWgs84;
      L.polyline(
        [
          [rStart.lat, rStart.lon],
          [rEnd.lat, rEnd.lon],
        ],
        {
          color: '#FACC15',
          weight: 2.5,
          dashArray: '4, 6',
          interactive: false,
        }
      ).addTo(group);
    }

    if (
      visibleLayers.firefighterAccess !== false &&
      firefighterCorridor.corridorPolylineWgs84.length >= 2
    ) {
      const corridorColor = firefighterCorridor.overallCorridorCompliant ? '#22C55E' : '#F59E0B';
      L.polyline(
        firefighterCorridor.corridorPolylineWgs84.map(
          (pt) => [pt.lat, pt.lon] as [number, number]
        ),
        {
          color: corridorColor,
          weight: 5,
          opacity: 0.9,
          interactive: allowOverlayClick,
        }
      )
        .bindTooltip(
          `Corredor Bombeiros VFCI/VTTR: ${firefighterCorridor.minHorizontalWidthM.toFixed(1)} m largura × ${firefighterCorridor.minVerticalClearanceM.toFixed(1)} m altura livre (mín. 3,5 m × 4,0 m)`,
          { sticky: true }
        )
        .on('click', () =>
          setSelectedZoneCallout(
            `ACESSO DE BOMBEIROS (VFCI/VTTR): Largura ${firefighterCorridor.minHorizontalWidthM.toFixed(1)} m · Gálibo vertical ${firefighterCorridor.minVerticalClearanceM.toFixed(1)} m · Baía de inversão Ø ${firefighterCorridor.turningBayDiameterM.toFixed(1)} m. ${firefighterCorridor.recommendationsPt[0] ?? ''}`
          )
        )
        .addTo(group);

      L.circle(
        [
          firefighterCorridor.turningBayCenterWgs84.lat,
          firefighterCorridor.turningBayCenterWgs84.lon,
        ],
        {
          radius: firefighterCorridor.turningBayDiameterM / 2,
          color: firefighterCorridor.turningBayCompliant ? '#0EA5E9' : '#EF4444',
          weight: 2,
          dashArray: '4, 4',
          fillColor: '#0EA5E9',
          fillOpacity: 0.16,
          interactive: allowOverlayClick,
        }
      )
        .bindTooltip(
          `Baía de Inversão VFCI/VTTR: Ø ${firefighterCorridor.turningBayDiameterM.toFixed(1)} m (mín. 12,0 m)`,
          { sticky: true }
        )
        .addTo(group);

      const [sA, sB] = firefighterCorridor.suctionLineWgs84;
      L.polyline(
        [
          [sA.lat, sA.lon],
          [sB.lat, sB.lon],
        ],
        {
          color: firefighterCorridor.motobombaReachable150m ? '#38BDF8' : '#EF4444',
          weight: 2.5,
          dashArray: '6, 5',
          interactive: allowOverlayClick,
        }
      )
        .bindTooltip(
          `Linha de Aspiração / Motobomba → ${firefighterCorridor.primaryWaterSupply.labelPt} (${firefighterCorridor.primaryWaterSupply.distanceToBuildingM.toFixed(0)} m · limite 150 m)`,
          { sticky: true }
        )
        .addTo(group);

      for (const pinch of firefighterCorridor.pinchPoints) {
        L.circleMarker([pinch.coordinatesWgs84.lat, pinch.coordinatesWgs84.lon], {
          radius: 6,
          color: '#FFFFFF',
          weight: 2,
          fillColor: '#EF4444',
          fillOpacity: 0.95,
        })
          .bindTooltip(`Estrangulamento Acesso Bombeiros: ${pinch.notePt}`, { sticky: true })
          .addTo(group);
      }
    }
  }, [
    activeParcel,
    firefighterCorridor,
    visibleLayers,
    drawnVertices,
    drawVertexActionMode,
    onDeleteDrawnVertexAt,
    mapToolMode,
    assistedSubTool,
    assistedRedrawTargetId,
    assistedExemptPreset,
    assistedDraftPoints,
    assistedSelectedId,
    fires,
    effisThermal,
    storms,
    proximityAlertRadiusKm,
    groupBuyCircles,
    rothermelModel,
    setAssistedDraftPoints,
    setAssistedSelectedId,
    setDrawnVertices,
    setSelectedZoneCallout,
    snapPreviewCandidates,
    snapSelectedCandidateIndex,
  ]);

  const activeParcelSnapshot =
    savedSnapshots.find((snap) => snap.parcelId === activeParcel.id) ?? null;
  const isDownloadingSnapshot = downloadProgress !== null;

  const handleDownloadOfflineSnapshot = async () => {
    if (isDownloadingSnapshot) return;
    setCacheError(null);
    setCacheFeedback(null);

    if (!isOnline) {
      setCacheError(
        'Sem ligação à internet. Pré-descarregue o snapshot antes de entrar numa zona sem cobertura.'
      );
      return;
    }

    try {
      const snapshot = await tileCacheManagerRef.current.downloadParcelSnapshot(
        activeParcel,
        (prog) => setDownloadProgress(prog)
      );
      await refreshCacheOverview();
      tileLayerRef.current?.redraw();
      setCacheFeedback(
        `Snapshot guardado: ${snapshot.tileCount} mosaicos (Ortofoto + Vetorial · Z${Math.min(...snapshot.zoomLevels)}–Z${Math.max(...snapshot.zoomLevels)} · ${formatByteSizePt(snapshot.totalBytes)}) disponíveis sem internet.`
      );
    } catch (err) {
      setCacheError(
        err instanceof Error
          ? err.message
          : 'Não foi possível guardar o snapshot offline da parcela.'
      );
    } finally {
      setDownloadProgress(null);
    }
  };

  const handleSelectSavedSnapshot = (snapshot: OfflineParcelMapSnapshot) => {
    setCacheError(null);
    onSelectParcel(snapshot.parcelId);
    const map = mapInstanceRef.current;
    if (map) {
      map.fitBounds(snapshot.bounds.leafletBounds, {
        padding: [36, 36],
        maxZoom: 18,
        animate: true,
      });
      setCurrentZoom(map.getZoom());
    }
  };

  const handleDeleteSnapshot = async (parcelId: string, parcelLabel: string) => {
    setCacheError(null);
    await tileCacheManagerRef.current.deleteParcelSnapshot(parcelId);
    await refreshCacheOverview();
    setCacheFeedback(`Snapshot offline removido para ${parcelLabel}.`);
  };

  const handleClearAllTileCache = async () => {
    setCacheError(null);
    await tileCacheManagerRef.current.clearAll();
    setOfflineCacheHits(0);
    await refreshCacheOverview();
    setCacheFeedback('Cache cartográfica offline limpa deste dispositivo.');
  };

  const handlePurgeStale30dTiles = async () => {
    setCacheError(null);
    const out = await tileCacheManagerRef.current.purgeStaleTilesOver30Days({ force: true });
    await refreshCacheOverview();
    setCacheFeedback(
      out.purgedCount > 0
        ? `Reciclagem > 30 dias concluída: ${out.purgedCount} mosaicos removidos (${formatByteSizePt(out.freedBytes)} libertados).`
        : 'Nenhum mosaico inativo há mais de 30 dias encontrado na cache local (auto-purge ativo acima de 70% da quota).'
    );
  };

  const applyAlreadyRemovedCrownOverride = (evidenceNotePt: string) => {
    const crowns = activeParcel.cvAnalysis?.crowns ?? [];
    const targetCrown =
      crowns.find((c) => c.id === assistedSelectedId) ??
      crowns.find((c) => c.violationRulePt !== null) ??
      crowns[0];

    if (targetCrown) {
      const updated = overrideCvCrownStatus(activeParcel, targetCrown.id, 'PRUNED_COMPLIANT');
      onCommitAssistedMutation(
        updated,
        `Copa ${targetCrown.id} marcada como 'Já Removida' (${evidenceNotePt}) após voo ortofoto ${orthoFlightInfo?.flightMonthYearPt ?? 'DGT'}.`
      );
    }
    const msg = targetCrown
      ? `Copa ${targetCrown.id} marcada como 'Já Removida' (${evidenceNotePt}). Infração suprimida face ao voo ${orthoFlightInfo?.flightMonthYearPt ?? 'DGT'}.`
      : `Registo 'Já Removida' (${evidenceNotePt}) associado a ${activeParcel.label} face ao voo ${orthoFlightInfo?.flightMonthYearPt ?? 'DGT'}.`;
    setRemovedTreeNoticePt(msg);

    void authFetch('/api/v1/account/audit-events/client-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventType: 'CROWN_MARKED_ALREADY_REMOVED',
        resourceId: activeParcel.id,
        summaryPt: msg,
      }),
    }).catch(() => {});
  };

  const flightBannerText = formatActiveBaseMapBannerPt({
    baseMapStyle,
    orthoFlightInfo,
    mapboxStatus: satelliteStatus,
  });

  const imageryDateSummary = useMemo(
    () =>
      resolveVisibleMapImageryDateSummary({
        baseMapStyle,
        esriMetadata: esriImageryMeta,
        orthoFlightInfo,
        mapboxStatus: satelliteStatus,
        isLoadingEsriDate,
      }),
    [baseMapStyle, esriImageryMeta, orthoFlightInfo, satelliteStatus, isLoadingEsriDate]
  );

  return (
    <div className="w-full space-y-4">
      {terrain3dMode && (
        <div
          data-testid="terrain-3d-relief-banner"
          className="rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/70 px-3.5 py-3 text-xs tabular-nums space-y-1 overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-900 dark:text-white">
            <span>Perspetiva Topográfica 3D (MDT LiDAR 2m · Cumeada &amp; Efeito Chaminé)</span>
            <span className="font-mono text-[#B45309] dark:text-[#FBBF24]">
              Declive médio {activeParcel.avgSlopePct}% · Fator Rothermel{' '}
              {rothermelModel.slopeSpreadMultiplier.toFixed(1)}x
            </span>
          </div>
          <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
            {activeParcel.avgSlopePct >= 40
              ? 'Alerta de Capotamento Crítico (> 40%): proibido trator agrícola de rodas — obrigatório destroçador florestal de rastos ou equipa de sapadores apeados.'
              : activeParcel.avgSlopePct >= 25
                ? 'Atenção Operacional (> 25% declive): risco de capotamento lateral para trator convencional — trabalhar segundo a linha de maior declive ou usar máquina de rastos.'
                : 'Declive moderado (< 25%): apto para trator florestal de rodas com destroçador. Linha tracejada amarela indica eixo de cumeada/encosta dominante.'}
          </p>
        </div>
      )}

      <div
        data-3d-relief={terrain3dMode ? 'active' : 'flat'}
        className={`isolate z-0 rounded-2xl overflow-hidden border-2 border-slate-300 dark:border-[#263248] bg-[#1c2e22] relative ${
          terrain3dMode ? '[perspective:1200px]' : ''
        }`}
      >
        <div
          className={`w-full transition-transform duration-200 ${
            terrain3dMode
              ? '[transform:rotateX(28deg)_scale(1.16)] [transform-origin:50%_58%]'
              : ''
          }`}
        >
          <div
            ref={mapContainerRef}
            data-testid="faixasegura-leaflet-map"
            data-zoom={currentZoom}
            data-cursor-mode={
              mapToolMode === 'SNAP_1CLICK' ||
              mapToolMode === 'DRAW' ||
              (mapToolMode === 'ASSISTED' && assistedSubTool !== 'REVIEW')
                ? 'crosshair'
                : 'grab'
            }
            className="w-full h-[400px] sm:h-[480px] z-0"
          />
        </div>

        {/* Official DGT Orthophoto Flight Date Badge + 'Já Removida' Override (FS3-042) & MVT Status (FS3-011) */}
        <div
          data-testid="dgt-ortho-flight-date-badge"
          className="absolute left-2.5 top-2.5 right-3 sm:right-16 z-[950] rounded-xl bg-slate-950/85 backdrop-blur-xs border border-slate-700/80 px-3 py-2 text-[11px] text-slate-100 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex flex-col gap-0.5 min-w-0">
            <div
              data-testid="map-imagery-capture-date-badge"
              data-capture-date-iso={imageryDateSummary.captureDateIso ?? ''}
              className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug"
            >
              <Calendar
                className={`w-3.5 h-3.5 shrink-0 ${
                  imageryDateSummary.isExactCaptureDate ? 'text-[#4ADE80]' : 'text-slate-400'
                }`}
                aria-hidden="true"
              />
              <span className="text-slate-300 font-medium">Data da imagem:</span>
              <span
                className={`font-mono tabular-nums font-bold ${
                  imageryDateSummary.isExactCaptureDate ? 'text-[#FDE68A]' : 'text-slate-100'
                }`}
              >
                {imageryDateSummary.displayDatePt}
              </span>
              <span className="text-slate-400" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-300">{imageryDateSummary.detailTextPt}</span>
            </div>
            <span className="leading-snug text-[10.5px] text-slate-300/90">
              {flightBannerText}
              {mvtTileStatus && visibleLayers.mvtVectorGrid !== false ? (
                <span className="font-mono text-slate-400 tabular-nums">
                  {' '}· MVT Z{mvtTileStatus.z} ({mvtTileStatus.bytes} B · 60 FPS)
                </span>
              ) : null}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <input
              ref={removedTreePhotoInputRef}
              type="file"
              accept="image/*"
              aria-label="Anexar foto atual de árvore já removida"
              onChange={(ev) => {
                const file = ev.target.files?.[0];
                ev.target.value = '';
                if (file) {
                  applyAlreadyRemovedCrownOverride(`foto atual ${file.name}`);
                }
              }}
              className="hidden"
            />
            <button
              type="button"
              data-testid="mark-tree-already-removed-btn"
              onClick={() => applyAlreadyRemovedCrownOverride('confirmação no terreno')}
              className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#22C55E] hover:bg-[#16A34A] text-slate-950 font-semibold whitespace-nowrap shrink-0"
            >
              Marcar &apos;Já Removida&apos;
            </button>
            <button
              type="button"
              data-testid="upload-removed-tree-photo-btn"
              onClick={() => removedTreePhotoInputRef.current?.click()}
              className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-500 hover:bg-slate-800 text-white font-semibold whitespace-nowrap shrink-0"
            >
              1 Foto Atual
            </button>
          </div>
        </div>

        {/* Upright 2D HUD Controls (never warped or clipped by 3D Relief tilt) */}
        <div
          role="group"
          aria-label="Controlos de zoom e enquadramento da parcela"
          data-testid="custom-leaflet-controls"
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="absolute right-3 bottom-6 z-[960] flex flex-col items-end gap-2 select-none pointer-events-auto"
        >
          <div className="flex flex-col rounded-2xl overflow-hidden bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border-2 border-[#14532D]/35 dark:border-[#22C55E]/45 shadow-lg divide-y divide-slate-200 dark:divide-[#263248]">
            <button
              type="button"
              data-testid="leaflet-zoom-in-btn"
              onClick={handleZoomIn}
              disabled={currentZoom >= MAX_MAP_ZOOM}
              aria-label="Aumentar zoom do mapa"
              title="Aumentar zoom"
              className="min-h-[46px] min-w-[46px] flex items-center justify-center text-[#14532D] dark:text-[#22C55E] hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15 active:scale-95 transition disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#14532D] dark:focus-visible:ring-[#22C55E]"
            >
              <Plus className="w-5 h-5 stroke-[2.5]" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="leaflet-zoom-out-btn"
              onClick={handleZoomOut}
              disabled={currentZoom <= MIN_MAP_ZOOM}
              aria-label="Diminuir zoom do mapa"
              title="Diminuir zoom"
              className="min-h-[46px] min-w-[46px] flex items-center justify-center text-[#14532D] dark:text-[#22C55E] hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15 active:scale-95 transition disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#14532D] dark:focus-visible:ring-[#22C55E]"
            >
              <Minus className="w-5 h-5 stroke-[2.5]" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            data-testid="leaflet-center-parcel-btn"
            onClick={() => handleCenterOnActiveParcel(true)}
            aria-label={`Centrar mapa nos limites de ${activeParcel.label}`}
            title={`Enquadrar limites de ${activeParcel.label}`}
            className="min-h-[46px] min-w-[46px] px-0 sm:px-3.5 py-2 rounded-2xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 border-2 border-[#FACC15] dark:border-[#0B0F17] shadow-lg inline-flex items-center justify-center gap-1.5 text-xs font-bold whitespace-nowrap active:scale-95 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15]"
          >
            <LocateFixed className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Centrar Lote</span>
          </button>
        </div>

        {/* Top-right Compass Rose (Rosa dos Ventos) + Live Wind Vector HUD */}
        <MapCompassRose
          solarOverlayEnabled={solarOverlayEnabled}
          solarSnapshot={solarSnapshot}
          windOverlayEnabled={windOverlayEnabled}
          onToggleWindOverlay={() => setWindOverlayEnabled((prev) => !prev)}
          windSnapshot={liveWindSnapshot}
          isLoadingWind={isLoadingLiveWind}
        />

        {/* Unified Bottom-left Floating Configuration Icons Dock (Modo · Fundo · Análise · Camadas · Sol) */}
        <div
          role="toolbar"
          aria-label="Configurações rápidas sobre o mapa"
          data-testid="map-floating-config-dock"
          className="absolute left-3 right-3 bottom-6 z-[960] flex items-center gap-1.5 pointer-events-none"
        >
          <MapToolModeOverlay
            mapToolMode={mapToolMode}
            onChangeMapToolMode={onChangeMapToolMode}
            isOpen={activePopover === 'MODE'}
            onToggleOpen={() =>
              setActivePopover((prev) => toggleMapFloatingPopover(prev, 'MODE'))
            }
            onClose={() => setActivePopover((prev) => (prev === 'MODE' ? null : prev))}
          />

          <MapBasemapOverlay
            baseMapStyle={baseMapStyle}
            onChangeBaseMapStyle={onChangeBaseMapStyle}
            terrain3dMode={terrain3dMode}
            onToggleTerrain3dMode={onToggleTerrain3dMode}
            isOpen={activePopover === 'BASEMAP'}
            onToggleOpen={() =>
              setActivePopover((prev) => toggleMapFloatingPopover(prev, 'BASEMAP'))
            }
            onClose={() => setActivePopover((prev) => (prev === 'BASEMAP' ? null : prev))}
          />

          <MapAnalysisSettingsOverlay
            {...analysisControls}
            isOpen={activePopover === 'ANALYSIS'}
            onToggleOpen={() =>
              setActivePopover((prev) => toggleMapFloatingPopover(prev, 'ANALYSIS'))
            }
            onClose={() => setActivePopover((prev) => (prev === 'ANALYSIS' ? null : prev))}
          />

          <MapLayerTogglesBar
            visibleLayers={visibleLayers}
            onToggleLayer={onToggleLayer}
            proximityAlertRadiusKm={proximityAlertRadiusKm}
            criticalFireEntryCardinalPt={rothermelModel.criticalFireEntryCardinalPt}
            docked
            controlledOpen={activePopover === 'LAYERS'}
            onToggleControlledOpen={() =>
              setActivePopover((prev) => toggleMapFloatingPopover(prev, 'LAYERS'))
            }
            onCloseControlled={() =>
              setActivePopover((prev) => (prev === 'LAYERS' ? null : prev))
            }
          />

          <MapSolarControlHud
            enabled={solarOverlayEnabled}
            onToggleEnabled={() => {
              setActivePopover(null);
              setSolarOverlayEnabled((prev) => {
                if (prev) setIsSolarPlaying(false);
                return !prev;
              });
            }}
            minutesOfDay={solarMinutesOfDay}
            onChangeMinutesOfDay={(mins) => {
              setIsSolarPlaying(false);
              setSolarMinutesOfDay(mins);
            }}
            season={solarSeason}
            onChangeSeason={(nextSeason) => setSolarSeason(nextSeason)}
            isPlaying={isSolarPlaying}
            onTogglePlaying={() => setIsSolarPlaying((prev) => !prev)}
            solarSnapshot={solarSnapshot}
            anchorLabelPt={houseSolarAnchor.anchorLabelPt}
            docked
            hideSliderPanel={activePopover !== null}
          />
        </div>
      </div>

      {belowMapSlot}

      <section
        aria-label="Cache offline de mapas"
        data-testid="offline-map-cache-panel"
        className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4 space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              {isOnline ? (
                <Wifi className="w-4 h-4 text-[#16A34A] shrink-0" aria-hidden="true" />
              ) : (
                <CloudOff className="w-4 h-4 text-[#D97706] shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">Snapshots de Mapa Offline</span>
            </div>
            <p
              data-testid="offline-cache-status-line"
              className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums"
            >
              {!isOnline ? (
                <>
                  <span className="font-semibold text-[#B45309] dark:text-[#FBBF24]">
                    Modo sem rede ativo
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>
                    {activeParcelSnapshot
                      ? `Snapshot local pronto (${activeParcelSnapshot.tileCount} mosaicos · Z15–Z19)`
                      : `${cacheStats.tileCount} mosaicos em cache local`}
                  </span>
                  {offlineCacheHits > 0 && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span>{offlineCacheHits} servidos offline</span>
                    </>
                  )}
                </>
              ) : activeParcelSnapshot ? (
                <>
                  <span className="font-semibold text-[#14532D] dark:text-[#4ADE80]">
                    Snapshot Offline Pronto
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>{activeParcelSnapshot.tileCount} mosaicos (Ortofoto + Vetorial)</span>
                  <span aria-hidden="true"> · </span>
                  <span>Z15–Z19</span>
                  <span aria-hidden="true"> · </span>
                  <span>{formatByteSizePt(activeParcelSnapshot.totalBytes)}</span>
                </>
              ) : (
                <>
                  <span>Cache local: {cacheStats.tileCount} mosaicos</span>
                  <span aria-hidden="true"> · </span>
                  <span>{formatByteSizePt(cacheStats.totalBytes)}</span>
                  <span aria-hidden="true"> · </span>
                  <span>Guarde o lote antes de ir para zonas sem rede</span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="save-offline-snapshot-btn"
              disabled={!isOnline || isDownloadingSnapshot}
              onClick={() => void handleDownloadOfflineSnapshot()}
              className="min-h-[42px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:pointer-events-none"
            >
              {isDownloadingSnapshot ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span className="tabular-nums">
                    A guardar {downloadProgress.completedTiles}/{downloadProgress.totalTiles}
                  </span>
                </>
              ) : activeParcelSnapshot ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Atualizar Snapshot</span>
                </>
              ) : (
                <>
                  <HardDriveDownload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Guardar Mapa Offline</span>
                </>
              )}
            </button>

            {!isDownloadingSnapshot && (
              <button
                type="button"
                data-testid="purge-stale-30d-tiles-btn"
                onClick={() => void handlePurgeStale30dTiles()}
                className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <span>Reciclar &gt; 30 dias</span>
              </button>
            )}

            {cacheStats.tileCount > 0 && !isDownloadingSnapshot && (
              <button
                type="button"
                data-testid="clear-offline-cache-btn"
                onClick={() => void handleClearAllTileCache()}
                aria-label="Limpar cache cartográfica offline"
                className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Limpar Cache</span>
              </button>
            )}
          </div>
        </div>

        {removedTreeNoticePt && (
          <p
            role="status"
            data-testid="removed-tree-override-notice"
            className="text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] tabular-nums"
          >
            {removedTreeNoticePt}
          </p>
        )}

        {downloadProgress && (
          <div className="space-y-1.5" role="status" aria-live="polite">
            <progress
              aria-label="Progresso de transferência do snapshot offline"
              value={downloadProgress.completedTiles}
              max={Math.max(1, downloadProgress.totalTiles)}
              className="w-full h-2 rounded-full overflow-hidden block [&::-webkit-progress-bar]:bg-slate-200 dark:[&::-webkit-progress-bar]:bg-[#0B0F17] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:bg-[#14532D] dark:[&::-webkit-progress-value]:bg-[#22C55E] [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:bg-[#14532D] dark:[&::-moz-progress-bar]:bg-[#22C55E]"
            />
            <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              A pré-carregar Ortofoto + Mapa Vetorial (Z15–Z19): {downloadProgress.completedTiles}{' '}
              de {downloadProgress.totalTiles} mosaicos ·{' '}
              {formatByteSizePt(downloadProgress.bytesStored)}
            </p>
          </div>
        )}

        {savedSnapshots.length > 0 && (
          <div className="pt-2.5 border-t border-slate-200 dark:border-[#263248] space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span className="whitespace-nowrap">
                Snapshots prontos sem rede ({savedSnapshots.length})
              </span>
              <span className="whitespace-nowrap shrink-0">
                Total: {formatByteSizePt(cacheStats.totalBytes)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {savedSnapshots.map((snap) => {
                const isSelected = snap.parcelId === activeParcel.id;
                return (
                  <div
                    key={snap.parcelId}
                    className={`inline-flex items-center rounded-xl border text-xs transition-colors max-w-full ${
                      isSelected
                        ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                        : 'border-slate-300 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectSavedSnapshot(snap)}
                      className="min-h-[40px] px-3 py-1.5 font-semibold inline-flex items-center gap-1.5 truncate max-w-[230px] sm:max-w-[280px]"
                    >
                      <LocateFixed
                        className="w-3.5 h-3.5 shrink-0 text-[#14532D] dark:text-[#22C55E]"
                        aria-hidden="true"
                      />
                      <span className="truncate">{snap.parcelLabel}</span>
                      <span className="font-mono font-normal text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                        · {snap.tileCount}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSnapshot(snap.parcelId, snap.parcelLabel)}
                      aria-label={`Remover snapshot offline de ${snap.parcelLabel}`}
                      className="min-h-[40px] min-w-[36px] px-2 text-slate-400 hover:text-[#DC2626] transition-colors inline-flex items-center justify-center border-l border-slate-200 dark:border-[#263248]"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {cacheFeedback && !downloadProgress && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{cacheFeedback}</span>
          </p>
        )}

        {cacheError && (
          <p role="alert" className="text-xs font-semibold text-[#DC2626]">
            {cacheError}
          </p>
        )}
      </section>

      {selectedZoneCallout && (
        <div className="rounded-xl p-3.5 bg-slate-900 text-white text-xs leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span>{selectedZoneCallout}</span>
          {selectedZoneCallout.includes('VIZINHO') && (
            <button
              type="button"
              onClick={() => onNavigateTab('certify', 'neighbor')}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#A855F7] hover:bg-[#9333EA] text-white font-semibold whitespace-nowrap shrink-0"
            >
              Emitir Requerimento GTF
            </button>
          )}
        </div>
      )}
    </div>
  );
};
