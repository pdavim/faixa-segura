import React from 'react';
import { Layers, Mountain } from 'lucide-react';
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

export const MapLayerTogglesBar: React.FC<MapLayerTogglesBarProps> = ({
  visibleLayers,
  onToggleLayer,
  proximityAlertRadiusKm,
  criticalFireEntryCardinalPt,
}) => {
  const mvtActive = visibleLayers.mvtVectorGrid !== false;
  const firefighterActive = visibleLayers.firefighterAccess !== false;
  const handleToggleOptionalDefaultTrue = (key: 'mvtVectorGrid' | 'firefighterAccess') => {
    if (visibleLayers[key] === undefined) {
      onToggleLayer(key);
      onToggleLayer(key);
    } else {
      onToggleLayer(key);
    }
  };
  return (
    <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-3 flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-semibold text-slate-600 dark:text-slate-400 mr-0.5 whitespace-nowrap">
        Camadas:
      </span>
      <button
        type="button"
        onClick={() => onToggleLayer('zones675')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          visibleLayers.zones675
            ? 'border-[#E11D48] bg-[#E11D48]/10 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#E11D48] shrink-0" aria-hidden="true" />
        Faixas 0–2–10–50m
      </button>
      <button
        type="button"
        onClick={() => onToggleLayer('eredes')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          visibleLayers.eredes
            ? 'border-[#06B6D4] bg-[#06B6D4]/10 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#06B6D4] shrink-0" aria-hidden="true" />
        Servidão E-REDES
      </button>
      <button
        type="button"
        onClick={() => onToggleLayer('exempt')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          visibleLayers.exempt
            ? 'border-[#16A34A] bg-[#4ADE80]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#4ADE80] shrink-0" aria-hidden="true" />
        Zona Isenta
      </button>
      <button
        type="button"
        onClick={() => onToggleLayer('neighborRisk')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          visibleLayers.neighborRisk
            ? 'border-[#A855F7] bg-[#A855F7]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#A855F7] shrink-0" aria-hidden="true" />
        Vizinho em Risco
      </button>
      <button
        type="button"
        data-testid="layer-toggle-detected-context"
        onClick={() => onToggleLayer('detectedContext')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          visibleLayers.detectedContext
            ? 'border-[#9333EA] bg-[#C084FC]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#C084FC] shrink-0" aria-hidden="true" />
        Elementos Detetados
      </button>
      <button
        type="button"
        data-testid="layer-toggle-orthophoto-cv"
        onClick={() => onToggleLayer('orthophotoCv')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          visibleLayers.orthophotoCv
            ? 'border-[#15803D] bg-[#15803D]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#15803D] shrink-0" aria-hidden="true" />
        Segmentação CV 25 cm
      </button>
      <button
        type="button"
        data-testid="layer-toggle-mvt-vector-grid"
        onClick={() => handleToggleOptionalDefaultTrue('mvtVectorGrid')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
          mvtActive
            ? 'border-[#0284C7] bg-[#0284C7]/10 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#0284C7] shrink-0" aria-hidden="true" />
        Camadas MVT 60 FPS
      </button>
      <button
        type="button"
        data-testid="layer-toggle-hazard-perimeter"
        onClick={() => onToggleLayer('hazardPerimeter')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
          visibleLayers.hazardPerimeter
            ? 'border-[#DC2626] bg-[#DC2626]/10 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626] shrink-0" aria-hidden="true" />
        Incêndios &amp; EFFIS ({proximityAlertRadiusKm} km)
      </button>
      <button
        type="button"
        data-testid="layer-toggle-group-buy-radar"
        onClick={() => onToggleLayer('groupBuyRadar')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
          visibleLayers.groupBuyRadar
            ? 'border-[#16A34A] bg-[#22C55E]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-full bg-[#16A34A] shrink-0" aria-hidden="true" />
        Radar Desconto Vizinhança (geohash6)
      </button>
      <button
        type="button"
        data-testid="layer-toggle-rothermel-corridor"
        onClick={() => onToggleLayer('rothermelCorridor')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
          visibleLayers.rothermelCorridor
            ? 'border-[#EA580C] bg-[#F97316]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#EA580C] shrink-0" aria-hidden="true" />
        Corredor Rothermel ({criticalFireEntryCardinalPt})
      </button>
      <button
        type="button"
        data-testid="layer-toggle-firefighter-access"
        onClick={() => handleToggleOptionalDefaultTrue('firefighterAccess')}
        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
          firefighterActive
            ? 'border-[#0EA5E9] bg-[#0EA5E9]/15 text-slate-900 dark:text-white'
            : 'border-slate-300 dark:border-slate-700 text-slate-500'
        }`}
      >
        <span className="w-2.5 h-2.5 rounded-sm bg-[#0EA5E9] shrink-0" aria-hidden="true" />
        Corredor Bombeiros ≥ 3,5m
      </button>
    </div>
  );
};
