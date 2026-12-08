import React, { useEffect, useRef, useState } from 'react';
import { Check, Layers, Mountain, SlidersHorizontal, X } from 'lucide-react';
import type { MapTileStyle } from '../../lib/offlineTileCache.ts';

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
      <button
        type="button"
        data-testid="basemap-orthophoto-btn"
        aria-pressed={baseMapStyle === 'ORTHOPHOTO'}
        onClick={() => onChangeBaseMapStyle('ORTHOPHOTO')}
        title="Mosaico Satélite Global (Maxar / Esri World Imagery · 30–50 cm)"
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
          baseMapStyle === 'ORTHOPHOTO'
            ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
        }`}
      >
        <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Ortofoto</span>
      </button>
      <button
        type="button"
        data-testid="basemap-dgt-rgb-btn"
        aria-pressed={baseMapStyle === 'DGT_ORTOS_25CM_RGB'}
        onClick={() => onChangeBaseMapStyle('DGT_ORTOS_25CM_RGB')}
        title="Ortofotos Oficiais DGT 25 cm RGB (WMS EPSG:3857)"
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
          baseMapStyle === 'DGT_ORTOS_25CM_RGB'
            ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
        }`}
      >
        <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>DGT 25cm</span>
      </button>
      <button
        type="button"
        data-testid="basemap-dgt-ortosat-btn"
        aria-pressed={baseMapStyle === 'DGT_ORTOSAT_30CM'}
        onClick={() => onChangeBaseMapStyle('DGT_ORTOSAT_30CM')}
        title="OrtoSat 30 cm Recente DGT (OGC / WMS)"
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
          baseMapStyle === 'DGT_ORTOSAT_30CM'
            ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
        }`}
      >
        <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>OrtoSat 30cm</span>
      </button>
      <button
        type="button"
        data-testid="basemap-dgt-nir-btn"
        aria-pressed={baseMapStyle === 'DGT_ORTOS_25CM_NIR'}
        onClick={() => onChangeBaseMapStyle('DGT_ORTOS_25CM_NIR')}
        title="Ortofotos Falsa-Cor Infravermelho Próximo DGT 25 cm (Vigor Vegetativo)"
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
          baseMapStyle === 'DGT_ORTOS_25CM_NIR'
            ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
        }`}
      >
        <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>DGT NIR</span>
      </button>
      <button
        type="button"
        data-testid="basemap-vector-btn"
        aria-pressed={baseMapStyle === 'VECTOR'}
        onClick={() => onChangeBaseMapStyle('VECTOR')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
          baseMapStyle === 'VECTOR'
            ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
        }`}
      >
        <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Topográfico</span>
      </button>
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

interface MapLayerTogglesBarProps {
  visibleLayers: VisibleMapLayers;
  onToggleLayer: (key: keyof VisibleMapLayers) => void;
  proximityAlertRadiusKm: number;
  criticalFireEntryCardinalPt: string;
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
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const mvtActive = visibleLayers.mvtVectorGrid !== false;
  const firefighterActive = visibleLayers.firefighterAccess !== false;

  const handleToggleItem = (item: LayerOptionSpec) => {
    if (item.optionalDefaultTrue && visibleLayers[item.key] === undefined) {
      // Transition undefined (implicit true) -> explicit false on first toggle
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
        setIsOpen(false);
      }
    };
    const handlePointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen]);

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
          className="absolute left-3 top-16 bottom-[68px] w-[min(320px,calc(100%-1.5rem))] z-[975] rounded-2xl bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border border-slate-300 dark:border-[#263248] shadow-xl flex flex-col overflow-hidden"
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
              onClick={() => setIsOpen(false)}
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
                  className={`w-full min-h-[34px] px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-between gap-2.5 text-left tabular-nums ${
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
        onClick={() => setIsOpen((prev) => !prev)}
        className={`absolute left-3 bottom-4 z-[960] min-h-[46px] min-w-[46px] rounded-2xl backdrop-blur-md border-2 shadow-lg flex items-center justify-center transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] ${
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
