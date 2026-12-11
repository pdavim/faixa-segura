import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  FileText,
  Layers,
  LocateFixed,
  MapPin,
  Mountain,
  MousePointerClick,
  PenTool,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { MapTileStyle } from '../../lib/offlineTileCache.ts';
import {
  BASE_MAP_STYLE_DESCRIPTORS,
  MAP_TOOL_MODE_DESCRIPTORS,
  resolveBaseMapStyleMetaPt,
  resolveMapToolModeMetaPt,
  type MapFloatingPopoverId,
  type MapHudToolMode,
} from '../../lib/mapHudState.ts';

export interface VisibleMapLayers {
  zones675: boolean;
  eredes: boolean;
  exempt: boolean;
  neighborRisk: boolean;
  detectedContext: boolean;
  orthophotoCv: boolean;
  hazardPerimeter: boolean;
  groupBuyRadar: boolean;
  rothermelCorridor: boolean;
  mvtVectorGrid?: boolean;
  firefighterAccess?: boolean;
}

interface OrthoLayerSwitcherProps {
  baseMapStyle: MapTileStyle;
  onChangeBaseMapStyle: (style: MapTileStyle) => void;
  terrain3dMode: boolean;
  onToggleTerrain3dMode: () => void;
}

export const OrthoLayerSwitcher: React.FC<OrthoLayerSwitcherProps> = ({
  baseMapStyle,
  onChangeBaseMapStyle,
  terrain3dMode,
  onToggleTerrain3dMode,
}) => {
  return (
    <div
      role="group"
      aria-label="Fundo cartográfico"
      className="grid grid-cols-2 sm:inline-flex flex-wrap items-center gap-1 p-1 w-full sm:w-auto rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
    >
      {BASE_MAP_STYLE_DESCRIPTORS.map((opt) => (
        <button
          key={opt.id}
          type="button"
          data-testid={opt.testId}
          aria-pressed={baseMapStyle === opt.id}
          onClick={() => onChangeBaseMapStyle(opt.id)}
          title={opt.descriptionPt}
          className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
            baseMapStyle === opt.id
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
          }`}
        >
          <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{opt.labelPt}</span>
        </button>
      ))}
      <button
        type="button"
        data-testid="toggle-3d-terrain-btn"
        aria-pressed={terrain3dMode}
        onClick={onToggleTerrain3dMode}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
          terrain3dMode
            ? 'bg-[#B45309] text-white dark:bg-[#F59E0B] dark:text-slate-950'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
        }`}
      >
        <Mountain className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{terrain3dMode ? '3D Relevo Ativo' : '3D Relevo'}</span>
      </button>
    </div>
  );
};

function ToolModeIcon({ mode, className }: { mode: MapHudToolMode; className?: string }) {
  switch (mode) {
    case 'SNAP_1CLICK':
      return <LocateFixed className={className} aria-hidden="true" />;
    case 'ASSISTED':
      return <MousePointerClick className={className} aria-hidden="true" />;
    case 'DRAW':
      return <PenTool className={className} aria-hidden="true" />;
    case 'CADERNETA':
      return <FileText className={className} aria-hidden="true" />;
    case 'INSPECT':
    default:
      return <MapPin className={className} aria-hidden="true" />;
  }
}

interface MapToolModeOverlayProps {
  mapToolMode: MapHudToolMode;
  onChangeMapToolMode: (mode: MapHudToolMode) => void;
  isOpen: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
}

export const MapToolModeOverlay: React.FC<MapToolModeOverlayProps> = ({
  mapToolMode,
  onChangeMapToolMode,
  isOpen,
  onToggleOpen,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeMeta = resolveMapToolModeMetaPt(mapToolMode);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    const handlePointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen, onClose]);

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto select-none"
    >
      {isOpen && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Modo de interação cartográfica"
          data-testid="map-tool-mode-popover"
          className="absolute left-0 bottom-[54px] w-[min(332px,100%)] max-h-[296px] sm:max-h-[380px] z-[975] rounded-2xl bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border border-slate-300 dark:border-[#263248] shadow-xl flex flex-col overflow-hidden"
        >
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-[#263248] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Modo de Interação
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Ativo: {activeMeta.labelPt}
              </div>
            </div>
            <button
              type="button"
              data-testid="map-tool-mode-close-btn"
              onClick={onClose}
              aria-label="Fechar modos de interação do mapa"
              className="min-h-[34px] min-w-[34px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div
            role="list"
            aria-label="Modos cartográficos disponíveis"
            className="flex-1 overflow-y-auto p-2 space-y-1"
          >
            {MAP_TOOL_MODE_DESCRIPTORS.map((item) => {
              const isSelected = mapToolMode === item.id;
              return (
                <div key={item.id} role="listitem">
                  <button
                    type="button"
                    data-testid={item.testId}
                    aria-pressed={isSelected}
                    onClick={() => {
                      onChangeMapToolMode(item.id);
                      onClose();
                    }}
                    className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2.5 ${
                      isSelected
                        ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-[#263248] bg-slate-50/75 dark:bg-[#0B0F17]/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <ToolModeIcon
                        mode={item.id}
                        className={`w-4 h-4 mt-0.5 shrink-0 ${
                          isSelected
                            ? 'text-[#14532D] dark:text-[#4ADE80]'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{item.labelPt}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                          {item.descriptionPt}
                        </div>
                      </div>
                    </div>
                    {isSelected && (
                      <Check
                        className="w-4 h-4 text-[#14532D] dark:text-[#4ADE80] shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="map-tool-mode-trigger-btn"
        aria-label={`Modo de interação cartográfica (${activeMeta.labelPt})`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={`Modo de interação: ${activeMeta.labelPt}`}
        onClick={onToggleOpen}
        className={`min-h-[46px] min-w-[46px] rounded-2xl backdrop-blur-md border-2 shadow-lg flex items-center justify-center transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] ${
          isOpen || mapToolMode !== 'INSPECT'
            ? 'bg-[#14532D] text-white border-[#FACC15] dark:bg-[#22C55E] dark:text-slate-950 dark:border-[#0B0F17]'
            : 'bg-white/95 dark:bg-[#161E2E]/95 text-[#14532D] dark:text-[#22C55E] border-[#14532D]/35 dark:border-[#22C55E]/45 hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15'
        }`}
      >
        <ToolModeIcon mode={mapToolMode} className="w-5 h-5 stroke-[2.25]" />
      </button>
    </div>
  );
};

interface MapBasemapOverlayProps {
  baseMapStyle: MapTileStyle;
  onChangeBaseMapStyle: (style: MapTileStyle) => void;
  terrain3dMode: boolean;
  onToggleTerrain3dMode: () => void;
  isOpen: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
}

export const MapBasemapOverlay: React.FC<MapBasemapOverlayProps> = ({
  baseMapStyle,
  onChangeBaseMapStyle,
  terrain3dMode,
  onToggleTerrain3dMode,
  isOpen,
  onToggleOpen,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeMeta = resolveBaseMapStyleMetaPt(baseMapStyle, terrain3dMode);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    const handlePointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen, onClose]);

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto select-none"
    >
      {isOpen && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Fundo cartográfico e relevo 3D"
          data-testid="map-basemap-popover"
          className="absolute left-0 bottom-[54px] w-[min(332px,100%)] max-h-[296px] sm:max-h-[384px] z-[975] rounded-2xl bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border border-slate-300 dark:border-[#263248] shadow-xl flex flex-col overflow-hidden"
        >
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-[#263248] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Fundo Cartográfico &amp; Relevo
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Ativo: {activeMeta.summaryPt}
              </div>
            </div>
            <button
              type="button"
              data-testid="map-basemap-close-btn"
              onClick={onClose}
              aria-label="Fechar opções de fundo cartográfico"
              className="min-h-[34px] min-w-[34px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div
            className="flex-1 overflow-y-auto p-2 space-y-1"
            role="list"
            aria-label="Estilos de mapa base"
          >
            {BASE_MAP_STYLE_DESCRIPTORS.map((opt) => {
              const isSelected = baseMapStyle === opt.id;
              return (
                <div key={opt.id} role="listitem">
                  <button
                    type="button"
                    data-testid={opt.testId}
                    aria-pressed={isSelected}
                    onClick={() => {
                      onChangeBaseMapStyle(opt.id);
                      onClose();
                    }}
                    className={`w-full min-h-[42px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2.5 ${
                      isSelected
                        ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-[#263248] bg-slate-50/75 dark:bg-[#0B0F17]/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Layers
                        className={`w-4 h-4 mt-0.5 shrink-0 ${
                          isSelected
                            ? 'text-[#14532D] dark:text-[#4ADE80]'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{opt.labelPt}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                          {opt.descriptionPt}
                        </div>
                      </div>
                    </div>
                    {isSelected && (
                      <Check
                        className="w-4 h-4 text-[#14532D] dark:text-[#4ADE80] shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                </div>
              );
            })}

            <div className="pt-1.5 mt-1 border-t border-slate-200 dark:border-[#263248]">
              <button
                type="button"
                data-testid="toggle-3d-terrain-btn"
                aria-pressed={terrain3dMode}
                onClick={onToggleTerrain3dMode}
                className={`w-full min-h-[42px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2.5 ${
                  terrain3dMode
                    ? 'border-[#B45309] bg-[#F59E0B]/15 text-slate-900 dark:border-[#F59E0B] dark:bg-[#F59E0B]/20 dark:text-white'
                    : 'border-slate-200 dark:border-[#263248] bg-slate-50/75 dark:bg-[#0B0F17]/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Mountain
                    className={`w-4 h-4 shrink-0 ${
                      terrain3dMode
                        ? 'text-[#B45309] dark:text-[#FBBF24]'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">
                      {terrain3dMode ? '3D Relevo Ativo' : 'Perspetiva 3D Relevo'}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Inclinação MDT LiDAR 2m &amp; eixo de cumeada
                    </div>
                  </div>
                </div>
                <span
                  className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                    terrain3dMode
                      ? 'border-[#B45309] bg-[#B45309] text-white dark:border-[#F59E0B] dark:bg-[#F59E0B] dark:text-slate-950'
                      : 'border-slate-300 dark:border-slate-600'
                  }`}
                  aria-hidden="true"
                >
                  {terrain3dMode ? <Check className="w-3 h-3 stroke-[2.75]" /> : null}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="map-basemap-trigger-btn"
        aria-label={`Fundo cartográfico e relevo 3D (${activeMeta.summaryPt})`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={`Fundo cartográfico: ${activeMeta.summaryPt}`}
        onClick={onToggleOpen}
        className={`min-h-[46px] min-w-[46px] rounded-2xl backdrop-blur-md border-2 shadow-lg flex items-center justify-center transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] ${
          isOpen
            ? 'bg-[#14532D] text-white border-[#FACC15] dark:bg-[#22C55E] dark:text-slate-950 dark:border-[#0B0F17]'
            : terrain3dMode || baseMapStyle !== 'ORTHOPHOTO'
              ? 'bg-[#14532D]/95 text-white border-[#FACC15]/80 dark:bg-[#22C55E]/90 dark:text-slate-950 dark:border-[#0B0F17]'
              : 'bg-white/95 dark:bg-[#161E2E]/95 text-[#14532D] dark:text-[#22C55E] border-[#14532D]/35 dark:border-[#22C55E]/45 hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15'
        }`}
      >
        <Layers className="w-5 h-5 stroke-[2.25]" aria-hidden="true" />
      </button>
    </div>
  );
};

interface MapLayerTogglesBarProps {
  visibleLayers: VisibleMapLayers;
  onToggleLayer: (key: keyof VisibleMapLayers) => void;
  proximityAlertRadiusKm: number;
  criticalFireEntryCardinalPt: string;
  controlledOpen?: boolean;
  onToggleControlledOpen?: () => void;
  onCloseControlled?: () => void;
  docked?: boolean;
}

interface LayerOptionSpec {
  key: keyof VisibleMapLayers;
  label: string;
  active: boolean;
  swatchClass: string;
  activeRowClass: string;
  testId?: string;
  optionalDefaultTrue?: boolean;
}

export const MapLayersFilterOverlay: React.FC<MapLayerTogglesBarProps> = ({
  visibleLayers,
  onToggleLayer,
  proximityAlertRadiusKm,
  criticalFireEntryCardinalPt,
  controlledOpen,
  onToggleControlledOpen,
  onCloseControlled,
  docked = false,
}) => {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const containerRef = useRef<HTMLDivElement | null>(null);

  const closeModal = () => {
    if (onCloseControlled) {
      onCloseControlled();
    } else {
      setUncontrolledOpen(false);
    }
  };

  const toggleModal = () => {
    if (onToggleControlledOpen) {
      onToggleControlledOpen();
    } else {
      setUncontrolledOpen((prev) => !prev);
    }
  };

  const mvtActive = visibleLayers.mvtVectorGrid !== false;
  const firefighterActive = visibleLayers.firefighterAccess !== false;

  const handleToggleItem = (item: LayerOptionSpec) => {
    if (item.optionalDefaultTrue && visibleLayers[item.key] === undefined) {
      onToggleLayer(item.key);
      onToggleLayer(item.key);
    } else {
      onToggleLayer(item.key);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        closeModal();
      }
    };
    const handlePointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        closeModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  });

  const layerOptions: LayerOptionSpec[] = [
    {
      key: 'zones675',
      label: 'Faixas 0–2–10–50m',
      active: visibleLayers.zones675,
      swatchClass: 'rounded-sm bg-[#E11D48]',
      activeRowClass: 'border-[#E11D48]/60 bg-[#E11D48]/10 text-slate-900 dark:text-white',
      testId: 'layer-toggle-zones675',
    },
    {
      key: 'eredes',
      label: 'Servidão E-REDES',
      active: visibleLayers.eredes,
      swatchClass: 'rounded-sm bg-[#06B6D4]',
      activeRowClass: 'border-[#06B6D4]/60 bg-[#06B6D4]/10 text-slate-900 dark:text-white',
      testId: 'layer-toggle-eredes',
    },
    {
      key: 'exempt',
      label: 'Zona Isenta',
      active: visibleLayers.exempt,
      swatchClass: 'rounded-sm bg-[#4ADE80]',
      activeRowClass: 'border-[#16A34A]/60 bg-[#4ADE80]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-exempt',
    },
    {
      key: 'neighborRisk',
      label: 'Vizinho em Risco',
      active: visibleLayers.neighborRisk,
      swatchClass: 'rounded-sm bg-[#A855F7]',
      activeRowClass: 'border-[#A855F7]/60 bg-[#A855F7]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-neighbor-risk',
    },
    {
      key: 'detectedContext',
      label: 'Elementos Detetados',
      active: visibleLayers.detectedContext,
      swatchClass: 'rounded-sm bg-[#C084FC]',
      activeRowClass: 'border-[#9333EA]/60 bg-[#C084FC]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-detected-context',
    },
    {
      key: 'orthophotoCv',
      label: 'Segmentação CV 25 cm',
      active: visibleLayers.orthophotoCv,
      swatchClass: 'rounded-sm bg-[#15803D]',
      activeRowClass: 'border-[#15803D]/60 bg-[#15803D]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-orthophoto-cv',
    },
    {
      key: 'mvtVectorGrid',
      label: 'Camadas MVT 60 FPS',
      active: mvtActive,
      swatchClass: 'rounded-sm bg-[#0284C7]',
      activeRowClass: 'border-[#0284C7]/60 bg-[#0284C7]/10 text-slate-900 dark:text-white',
      testId: 'layer-toggle-mvt-vector-grid',
      optionalDefaultTrue: true,
    },
    {
      key: 'hazardPerimeter',
      label: `Incêndios & EFFIS (${proximityAlertRadiusKm} km)`,
      active: visibleLayers.hazardPerimeter,
      swatchClass: 'rounded-full bg-[#DC2626]',
      activeRowClass: 'border-[#DC2626]/60 bg-[#DC2626]/10 text-slate-900 dark:text-white',
      testId: 'layer-toggle-hazard-perimeter',
    },
    {
      key: 'groupBuyRadar',
      label: 'Radar Desconto Vizinhança (geohash6)',
      active: visibleLayers.groupBuyRadar,
      swatchClass: 'rounded-full bg-[#16A34A]',
      activeRowClass: 'border-[#16A34A]/60 bg-[#22C55E]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-group-buy-radar',
    },
    {
      key: 'rothermelCorridor',
      label: `Corredor Rothermel (${criticalFireEntryCardinalPt})`,
      active: visibleLayers.rothermelCorridor,
      swatchClass: 'rounded-sm bg-[#EA580C]',
      activeRowClass: 'border-[#EA580C]/60 bg-[#F97316]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-rothermel-corridor',
    },
    {
      key: 'firefighterAccess',
      label: 'Corredor Bombeiros ≥ 3,5m',
      active: firefighterActive,
      swatchClass: 'rounded-sm bg-[#0EA5E9]',
      activeRowClass: 'border-[#0EA5E9]/60 bg-[#0EA5E9]/15 text-slate-900 dark:text-white',
      testId: 'layer-toggle-firefighter-access',
      optionalDefaultTrue: true,
    },
  ];

  const activeCount = layerOptions.filter((opt) => opt.active).length;

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto select-none"
    >
      {isOpen && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Camadas e filtros do mapa"
          data-testid="map-layers-filter-modal"
          className={`${
            docked
              ? 'absolute left-0 bottom-[54px] w-[min(332px,100%)] max-h-[296px] sm:max-h-[384px]'
              : 'absolute left-3 top-16 bottom-[68px] w-[min(320px,calc(100%-1.5rem))]'
          } z-[975] rounded-2xl bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border border-slate-300 dark:border-[#263248] shadow-xl flex flex-col overflow-hidden`}
        >
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-[#263248] flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Camadas do Mapa
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {activeCount} de {layerOptions.length} camadas visíveis
              </div>
            </div>
            <button
              type="button"
              data-testid="map-layers-filter-close-btn"
              onClick={closeModal}
              aria-label="Fechar filtro de camadas do mapa"
              className="min-h-[34px] min-w-[34px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div
            role="list"
            aria-label="Lista de camadas cartográficas"
            className="flex-1 overflow-y-auto p-2 space-y-1"
          >
            {layerOptions.map((item) => (
              <div key={item.key} role="listitem">
                <button
                  type="button"
                  data-testid={item.testId}
                  aria-pressed={item.active}
                  onClick={() => handleToggleItem(item)}
                  className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-between gap-2.5 text-left tabular-nums ${
                    item.active
                      ? item.activeRowClass
                      : 'border-slate-200 dark:border-[#263248] bg-slate-50/70 dark:bg-[#0B0F17]/60 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 shrink-0 ${item.swatchClass}`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span
                    className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                      item.active
                        ? 'border-[#14532D] bg-[#14532D] text-white dark:border-[#22C55E] dark:bg-[#22C55E] dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-600 bg-transparent'
                    }`}
                    aria-hidden="true"
                  >
                    {item.active ? <Check className="w-3 h-3 stroke-[2.75]" /> : null}
                  </span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="map-layers-filter-trigger-btn"
        aria-label="Filtrar camadas do mapa"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={`Filtrar camadas do mapa (${activeCount}/${layerOptions.length} ativas)`}
        onClick={toggleModal}
        className={`${
          docked ? '' : 'absolute left-3 bottom-4 z-[960] '
        }min-h-[46px] min-w-[46px] rounded-2xl backdrop-blur-md border-2 shadow-lg flex items-center justify-center transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] ${
          isOpen
            ? 'bg-[#14532D] text-white border-[#FACC15] dark:bg-[#22C55E] dark:text-slate-950 dark:border-[#0B0F17]'
            : 'bg-white/95 dark:bg-[#161E2E]/95 text-[#14532D] dark:text-[#22C55E] border-[#14532D]/35 dark:border-[#22C55E]/45 hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15'
        }`}
      >
        <SlidersHorizontal className="w-5 h-5 stroke-[2.25]" aria-hidden="true" />
      </button>
    </div>
  );
};

export const MapLayerTogglesBar = MapLayersFilterOverlay;

export type { MapFloatingPopoverId };
