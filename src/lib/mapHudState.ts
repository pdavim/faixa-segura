import type { CvDetectionSensitivity } from '../types/domain.ts';
import type { MapTileStyle } from './offlineTileCache.ts';

export type MapHudToolMode = 'INSPECT' | 'SNAP_1CLICK' | 'ASSISTED' | 'DRAW' | 'CADERNETA';

export type MapFloatingPopoverId = 'MODE' | 'BASEMAP' | 'ANALYSIS' | 'LAYERS' | null;

export type ParcelWorkspacePane = 'MAP' | 'DECOMPOSITION';

export function toggleMapFloatingPopover(
  current: MapFloatingPopoverId,
  target: Exclude<MapFloatingPopoverId, null>
): MapFloatingPopoverId {
  return current === target ? null : target;
}

export interface MapToolModeDescriptor {
  id: MapHudToolMode;
  labelPt: string;
  shortLabelPt: string;
  descriptionPt: string;
  testId: string;
}

export const MAP_TOOL_MODE_DESCRIPTORS: ReadonlyArray<MapToolModeDescriptor> = [
  {
    id: 'INSPECT',
    labelPt: 'BUPi / Zonas',
    shortLabelPt: 'Zonas',
    descriptionPt: 'Inspecionar faixas legais 0–2–10–50 m, copas e servidões',
    testId: 'map-mode-inspect-btn',
  },
  {
    id: 'SNAP_1CLICK',
    labelPt: '1-Toque Terreno',
    shortLabelPt: '1-Toque',
    descriptionPt: 'Identificar prédio BUPi/DGT com um toque sobre o mapa',
    testId: 'map-mode-snap-btn',
  },
  {
    id: 'ASSISTED',
    labelPt: 'Edição Assistida',
    shortLabelPt: 'Assistida',
    descriptionPt: 'Ajustar edifícios, piscinas, servidões E-REDES e zonas isentas',
    testId: 'map-mode-assisted-btn',
  },
  {
    id: 'DRAW',
    labelPt: 'Desenhar Lote',
    shortLabelPt: 'Desenhar',
    descriptionPt: 'Marcar vértices de nova parcela ou importar ficheiro RGG/CAD',
    testId: 'map-mode-draw-btn',
  },
  {
    id: 'CADERNETA',
    labelPt: 'Caderneta AT',
    shortLabelPt: 'Caderneta',
    descriptionPt: 'Extrair artigo matricial por OCR ou texto da Caderneta Predial',
    testId: 'map-mode-caderneta-btn',
  },
];

export interface BaseMapStyleDescriptor {
  id: MapTileStyle;
  labelPt: string;
  descriptionPt: string;
  testId: string;
}

export const BASE_MAP_STYLE_DESCRIPTORS: ReadonlyArray<BaseMapStyleDescriptor> = [
  {
    id: 'ORTHOPHOTO',
    labelPt: 'Ortofoto',
    descriptionPt: 'Mosaico Satélite Global (Maxar / Esri · 30–50 cm)',
    testId: 'basemap-orthophoto-btn',
  },
  {
    id: 'DGT_ORTOS_25CM_RGB',
    labelPt: 'DGT 25cm',
    descriptionPt: 'Ortofotos Oficiais DGT 25 cm RGB (WMS PT-TM06)',
    testId: 'basemap-dgt-rgb-btn',
  },
  {
    id: 'DGT_ORTOSAT_30CM',
    labelPt: 'OrtoSat 30cm',
    descriptionPt: 'OrtoSat Recente DGT 30 cm (OGC / WMS)',
    testId: 'basemap-dgt-ortosat-btn',
  },
  {
    id: 'DGT_ORTOS_25CM_NIR',
    labelPt: 'DGT NIR',
    descriptionPt: 'Falsa-Cor Infravermelho Próximo 25 cm (Vigor Vegetativo)',
    testId: 'basemap-dgt-nir-btn',
  },
  {
    id: 'VECTOR',
    labelPt: 'Topográfico',
    descriptionPt: 'Cartografia Vetorial, Curvas & Rede Viária',
    testId: 'basemap-vector-btn',
  },
];

export function resolveMapToolModeMetaPt(mode: MapHudToolMode): MapToolModeDescriptor {
  return (
    MAP_TOOL_MODE_DESCRIPTORS.find((item) => item.id === mode) ?? MAP_TOOL_MODE_DESCRIPTORS[0]
  );
}

export function resolveBaseMapStyleMetaPt(
  style: MapTileStyle,
  terrain3dMode: boolean
): { labelPt: string; summaryPt: string } {
  const found =
    BASE_MAP_STYLE_DESCRIPTORS.find((item) => item.id === style) ?? BASE_MAP_STYLE_DESCRIPTORS[0];
  return {
    labelPt: found.labelPt,
    summaryPt: terrain3dMode ? `${found.labelPt} · 3D Relevo` : found.labelPt,
  };
}

export function resolveCvSensitivityShortLabelPt(sensitivity: CvDetectionSensitivity): string {
  switch (sensitivity) {
    case 'HIGH_RECALL':
      return 'Alta Sensibilidade';
    case 'STRICT':
      return 'Estrita';
    case 'BALANCED':
    default:
      return 'Equilibrada';
  }
}
