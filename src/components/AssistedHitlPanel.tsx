import React, { useEffect, useState } from 'react';
import {
  Building2,
  Check,
  Download,
  Droplets,
  Edit3,
  Home,
  MapPin,
  MousePointerClick,
  RefreshCw,
  RotateCcw,
  Tag,
  Trash2,
  Trees,
  Zap,
} from 'lucide-react';
import type {
  LatLon,
  LegalZoneKey,
  ParcelRecord,
  RoofMaterialType,
} from '../types/domain.ts';
import {
  attachPorchOrAnnexToBuilding,
  countHumanVerifiedEdits,
  DEFAULT_LEGAL_ZONE_LABELS_PT,
  deleteEditableElementById,
  EASEMENT_PRESETS,
  ensureParcelVectorContext,
  EXEMPT_PRESETS,
  orthogonalizeEditableElement,
  overrideCvCrownStatus,
  regularizeParcelBuildingById,
  removeAssistedNeighborParcelBoundary,
  removeAssistedVectorElement,
  resolveEditableElement,
  resolveLegalZoneDisplayLabel,
  reviewCvRoofDetection,
  ROOF_MATERIAL_LABELS_PT,
  toggleAssistedBuildingRole,
  toggleParcelShowMapLabels,
  updateAssistedEasementWidth,
  updateAssistedElementMetadata,
  updateParcelLegalZoneLabel,
  type AssistedSubTool,
  type BuildingDrawStyle,
  type EasementPresetCode,
  type ExemptPresetCode,
} from '../lib/assistedMapEditor.ts';
import { exportHitlTrainingDatasetJson } from '../lib/orthophotoCvPipeline.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface AssistedHitlPanelProps {
  activeParcel: ParcelRecord;
  subTool: AssistedSubTool;
  onSelectSubTool: (tool: AssistedSubTool) => void;
  buildingDrawStyle: BuildingDrawStyle;
  onChangeBuildingDrawStyle: (style: BuildingDrawStyle) => void;
  roofMaterial: RoofMaterialType;
  onChangeRoofMaterial: (mat: RoofMaterialType) => void;
  buildingCustomLabel: string;
  onChangeBuildingCustomLabel: (val: string) => void;
  redrawTargetId: string | null;
  onSetRedrawTargetId: (id: string | null) => void;
  easementPreset: EasementPresetCode;
  onChangeEasementPreset: (preset: EasementPresetCode) => void;
  easementHalfWidthM: number;
  onChangeEasementHalfWidthM: (val: number) => void;
  exemptPreset: ExemptPresetCode;
  onChangeExemptPreset: (preset: ExemptPresetCode) => void;
  exemptHalfWidthM: number;
  onChangeExemptHalfWidthM: (val: number) => void;
  draftPoints: LatLon[];
  onClearDraftPoints: () => void;
  onRemoveLastDraftPoint: () => void;
  onCommitDraftGeometry: () => void;
  selectedElementId: string | null;
  onSelectElementId: (id: string | null) => void;
  onFocusMapLatLon: (pt: LatLon) => void;
  onApplyParcelEdit: (
    nextParcel: ParcelRecord,
    feedbackPt: string,
    nextSelectId?: string | null
  ) => void;
  undoCount: number;
  onUndoLastEdit: () => void;
  onResetToAutomatic: () => void;
  onRunOrthophotoCv: () => void;
  runningOrthophotoCv: boolean;
  statusFeedbackPt: string | null;
}

const EDITABLE_ZONE_KEYS: LegalZoneKey[] = [
  'ZONE_1',
  'ZONE_2',
  'ZONE_3',
  'EASEMENTS',
  'EXEMPT',
  'NEIGHBOR_OVERFLOW',
];

function formatProvenancePt(source: string): string {
  if (source === 'USER_DEFINED') return 'Validado manualmente';
  if (source === 'CV_ORTHOPHOTO_25CM') return 'Ortofoto CV 25 cm';
  if (source === 'OSM_OVERPASS') return 'OSM Overpass';
  return 'Cadastro base';
}

export const AssistedHitlPanel: React.FC<AssistedHitlPanelProps> = ({
  activeParcel,
  subTool,
  onSelectSubTool,
  buildingDrawStyle,
  onChangeBuildingDrawStyle,
  roofMaterial,
  onChangeRoofMaterial,
  buildingCustomLabel,
  onChangeBuildingCustomLabel,
  redrawTargetId,
  onSetRedrawTargetId,
  easementPreset,
  onChangeEasementPreset,
  easementHalfWidthM,
  onChangeEasementHalfWidthM,
  exemptPreset,
  onChangeExemptPreset,
  exemptHalfWidthM,
  onChangeExemptHalfWidthM,
  draftPoints,
  onClearDraftPoints,
  onRemoveLastDraftPoint,
  onCommitDraftGeometry,
  selectedElementId,
  onSelectElementId,
  onFocusMapLatLon,
  onApplyParcelEdit,
  undoCount,
  onUndoLastEdit,
  onResetToAutomatic,
  onRunOrthophotoCv,
  runningOrthophotoCv,
  statusFeedbackPt,
}) => {
  const ctx = ensureParcelVectorContext(activeParcel);
  const cv = activeParcel.cvAnalysis;
  const humanEditsCount = countHumanVerifiedEdits(ctx, cv);
  const [hitlExportNotice, setHitlExportNotice] = useState<string | null>(null);
  const [gdprActiveLearningOptIn, setGdprActiveLearningOptIn] = useState<boolean>(false);
  const [zoneLabelsExpanded, setZoneLabelsExpanded] = useState<boolean>(false);

  const selectedEditable = resolveEditableElement(activeParcel, selectedElementId);
  const redrawTarget = resolveEditableElement(activeParcel, redrawTargetId);

  const [editElementLabel, setEditElementLabel] = useState<string>('');
  const [editNeighborRef, setEditNeighborRef] = useState<string>('');
  const [zoneLabelDrafts, setZoneLabelDrafts] = useState<Record<LegalZoneKey, string>>(() => ({
    ZONE_1: resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_1'),
    ZONE_2: resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_2'),
    ZONE_3: resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_3'),
    EASEMENTS: resolveLegalZoneDisplayLabel(activeParcel, 'EASEMENTS'),
    EXEMPT: resolveLegalZoneDisplayLabel(activeParcel, 'EXEMPT'),
    NEIGHBOR_OVERFLOW: resolveLegalZoneDisplayLabel(activeParcel, 'NEIGHBOR_OVERFLOW'),
  }));

  useEffect(() => {
    setEditElementLabel(selectedEditable?.label ?? '');
    setEditNeighborRef(selectedEditable?.bupiRef ?? '');
  }, [selectedEditable?.id, selectedEditable?.label, selectedEditable?.bupiRef]);

  useEffect(() => {
    setZoneLabelDrafts({
      ZONE_1: resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_1'),
      ZONE_2: resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_2'),
      ZONE_3: resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_3'),
      EASEMENTS: resolveLegalZoneDisplayLabel(activeParcel, 'EASEMENTS'),
      EXEMPT: resolveLegalZoneDisplayLabel(activeParcel, 'EXEMPT'),
      NEIGHBOR_OVERFLOW: resolveLegalZoneDisplayLabel(activeParcel, 'NEIGHBOR_OVERFLOW'),
    });
  }, [activeParcel.id, activeParcel.customZoneLabels]);

  const sendHitlFeedbackAsync = (params: {
    targetKind: 'ROOF' | 'CROWN' | 'EXEMPT_PATCH';
    targetId: string;
    humanLabel: string;
    originalModelConfidence?: number;
  }) => {
    void authFetch('/api/v1/cv/hitl-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parcelId: activeParcel.id,
        ...params,
      }),
    }).catch(() => {});

    if (gdprActiveLearningOptIn) {
      void authFetch('/api/v1/ai/hitl-feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gdprOptIn: true,
          orthoTileId: `DGT-25CM-${activeParcel.dico}-${params.targetId}`,
          targetKind: params.targetKind === 'EXEMPT_PATCH' ? 'SHRUB_PATCH' : params.targetKind,
          humanCorrectionType: params.humanLabel,
          rawAiMaskGeoJson: {
            type: 'Feature',
            properties: { confidence: params.originalModelConfidence ?? 0.72 },
            geometry: {
              type: 'Polygon',
              coordinates: [activeParcel.vertices.map((v) => [v.lon, v.lat])],
            },
          },
          hitlCorrectedGeoJson: {
            type: 'Feature',
            properties: { verifiedLabel: params.humanLabel },
            geometry: {
              type: 'Polygon',
              coordinates: [activeParcel.vertices.map((v) => [v.lon, v.lat])],
            },
          },
        }),
      }).catch(() => {});
    }
  };

  const handleExportHitlDataset = async (format: 'local' | 'coco' | 'geopackage' = 'local') => {
    if (format === 'coco' || format === 'geopackage') {
      try {
        const resp = await authFetch(`/api/v1/ai/hitl-feedback/export?format=${format}`);
        if (resp.ok) {
          const text = await resp.text();
          const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download =
            format === 'coco'
              ? 'orthoseg_hitl_coco_2026.json'
              : 'orthoseg_hitl_2026.gpkg.geojson';
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          setHitlExportNotice(
            format === 'coco'
              ? 'Dataset anonimizado OrthoSeg exportado em formato COCO JSON.'
              : 'Dataset anonimizado OrthoSeg exportado em GeoPackage/GeoJSON.'
          );
          return;
        }
      } catch {
        // Fall through to local dataset export
      }
    }
    const jsonText = exportHitlTrainingDatasetJson(activeParcel);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hitl-dataset-${activeParcel.id}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setHitlExportNotice('Dataset HITL Active Learning exportado em JSON.');
  };

  const unreviewedRoofs = (cv?.detectedRoofs ?? []).filter(
    (r) => r.isUnmappedInOsm && r.reviewStatus !== 'DISMISSED' && r.reviewStatus !== 'ACCEPTED'
  );
  const priorityCrowns = (cv?.crowns ?? [])
    .filter((c) => c.violationRulePt !== null || Boolean(c.humanOverride))
    .slice(0, 4);
  const neighborParcels = ctx.neighborParcels ?? [];

  const isMultiPointMode =
    Boolean(redrawTarget) ||
    ((subTool === 'OWN_BUILDING' ||
      subTool === 'NEIGHBOR_BUILDING' ||
      subTool === 'POOL_WATER') &&
      buildingDrawStyle === 'POLYGON') ||
    subTool === 'NEIGHBOR_BOUNDARY' ||
    subTool === 'EASEMENT_LINE' ||
    subTool === 'EXEMPT_ZONE';

  const requiredMinPoints = redrawTarget
    ? redrawTarget.minPoints
    : subTool === 'EASEMENT_LINE'
      ? 2
      : subTool === 'EXEMPT_ZONE'
        ? EXEMPT_PRESETS[exemptPreset].minPoints
        : 3;

  const handleSaveZoneLabels = () => {
    let nextParcel = activeParcel;
    for (const zk of EDITABLE_ZONE_KEYS) {
      nextParcel = updateParcelLegalZoneLabel(nextParcel, zk, zoneLabelDrafts[zk] ?? '');
    }
    onApplyParcelEdit(nextParcel, 'Rótulos personalizados das zonas legais guardados.');
  };

  return (
    <section
      aria-label="Edição assistida e validação humana no mapa"
      data-testid="assisted-hitl-panel"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
    >
      {/* Header & Undo / Reset Bar */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Edição Assistida no Mapa
          </h2>
          <p
            data-testid="hitl-summary-telemetry"
            className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5"
          >
            <span>Validados: {humanEditsCount}</span>
            <span aria-hidden="true"> · </span>
            <span>Telhados: {ctx.buildings.length}</span>
            <span aria-hidden="true"> · </span>
            <span>Piscinas/Isenções: {ctx.exemptFeatures.length}</span>
            <span aria-hidden="true"> · </span>
            <span>Limites vizinhos: {neighborParcels.length}</span>
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="hitl-undo-btn"
            disabled={undoCount === 0}
            onClick={onUndoLastEdit}
            title="Anular última alteração na parcela"
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">Anular ({undoCount})</span>
          </button>

          <button
            type="button"
            data-testid="hitl-reset-btn"
            disabled={humanEditsCount === 0}
            onClick={onResetToAutomatic}
            title="Repor deteção automática base sem edições manuais"
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
          >
            <span>Repor Base</span>
          </button>
        </div>
      </div>

      {/* 8-Tool Selector Grid */}
      <div
        role="group"
        aria-label="Selecionar tipo de elemento a editar no mapa"
        className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
      >
        <button
          type="button"
          data-testid="hitl-tool-review"
          onClick={() => onSelectSubTool('REVIEW')}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'REVIEW'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <MousePointerClick className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Rever / Vértices</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-own-bldg"
          onClick={() => onSelectSubTool('OWN_BUILDING')}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'OWN_BUILDING'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Home className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Telhado Próprio</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-neighbor-bldg"
          onClick={() => onSelectSubTool('NEIGHBOR_BUILDING')}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'NEIGHBOR_BUILDING'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Building2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Telhado Vizinho</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-pool"
          onClick={() => onSelectSubTool('POOL_WATER')}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'POOL_WATER'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Droplets className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Piscina / Tanque</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-own-boundary"
          onClick={() => {
            onSelectSubTool('OWN_BOUNDARY');
            onSelectElementId('OWN_PARCEL');
          }}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'OWN_BOUNDARY'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Limite Próprio</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-neighbor-boundary"
          onClick={() => {
            onSelectSubTool('NEIGHBOR_BOUNDARY');
            onSelectElementId(null);
          }}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'NEIGHBOR_BOUNDARY'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Edit3 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Limite Vizinho</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-easement"
          onClick={() => onSelectSubTool('EASEMENT_LINE')}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'EASEMENT_LINE'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Zap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Linha / Estrada</span>
        </button>

        <button
          type="button"
          data-testid="hitl-tool-exempt"
          onClick={() => onSelectSubTool('EXEMPT_ZONE')}
          className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${
            subTool === 'EXEMPT_ZONE'
              ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
              : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Trees className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Ribeira / Pomar</span>
        </button>
      </div>

      {/* Active Redraw Banner */}
      {redrawTarget && (
        <div
          data-testid="hitl-active-redraw-banner"
          className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/60 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <span className="text-amber-950 dark:text-amber-200">
            A redesenhar <strong>{redrawTarget.label}</strong>: clique nos novos cantos sobre a
            ortofoto (mín. {redrawTarget.minPoints} pontos) e prima <strong>Guardar Traçado</strong>.
          </span>
          <button
            type="button"
            data-testid="hitl-cancel-redraw-btn"
            onClick={() => {
              onSetRedrawTargetId(null);
              onClearDraftPoints();
            }}
            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-amber-400 dark:border-amber-700 text-amber-950 dark:text-amber-200 font-semibold whitespace-nowrap shrink-0"
          >
            Cancelar Redesenho
          </button>
        </div>
      )}

      {/* Active Sub-Tool Instructions & Parameters */}
      {subTool === 'REVIEW' && !redrawTarget && (
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Clique em qualquer piscina, telhado próprio ou vizinho (telha ou cimento), estrada ou
          limite de propriedade no mapa para arrastar vértices <strong>V1..Vn</strong>, inserir
          novos cantos (<strong>+</strong>) ou editar o respetivo rótulo.
        </p>
      )}

      {(subTool === 'OWN_BUILDING' || subTool === 'NEIGHBOR_BUILDING') && !redrawTarget && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              {subTool === 'OWN_BUILDING'
                ? 'Adicionar Telhado Próprio (gera faixas 0–2–10–50 m)'
                : 'Adicionar Telhado Vizinho em Telha ou Cimento (projeta faixa de 50 m)'}
            </span>

            <div
              role="group"
              aria-label="Modo de desenho da cobertura"
              className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
            >
              <button
                type="button"
                data-testid="hitl-bldg-style-stamp"
                onClick={() => onChangeBuildingDrawStyle('STAMP_1CLICK')}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  buildingDrawStyle === 'STAMP_1CLICK'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                1-Clique (8.5×6.5 m)
              </button>
              <button
                type="button"
                data-testid="hitl-bldg-style-poly"
                onClick={() => onChangeBuildingDrawStyle('POLYGON')}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  buildingDrawStyle === 'POLYGON'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Polígono (≥3 pts)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="hitl-roof-material"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Material da cobertura
              </label>
              <select
                id="hitl-roof-material"
                data-testid="hitl-roof-material-select"
                value={roofMaterial}
                onChange={(e) => onChangeRoofMaterial(e.target.value as RoofMaterialType)}
                className="w-full min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="TERRACOTTA_TILE">Telha Cerâmica</option>
                <option value="CEMENT_CONCRETE">Cimento / Laje</option>
                <option value="LIGHT_CONCRETE_WHITEWASH">Cobertura Clara / Anexo</option>
                <option value="SLATE_DARK_METAL">Chapa / Ardósia</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="hitl-bldg-label"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Rótulo / designação opcional
              </label>
              <input
                id="hitl-bldg-label"
                type="text"
                value={buildingCustomLabel}
                onChange={(e) => onChangeBuildingCustomLabel(e.target.value)}
                placeholder={
                  subTool === 'OWN_BUILDING'
                    ? 'Ex.: Moradia Principal / Telheiro'
                    : 'Ex.: Pavilhão Vizinho Poente (Cimento)'
                }
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
        </div>
      )}

      {subTool === 'POOL_WATER' && !redrawTarget && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Desenhar Piscina / Tanque (superfície incombustível e reserva de água)
            </span>

            <div
              role="group"
              aria-label="Modo de desenho da piscina"
              className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
            >
              <button
                type="button"
                data-testid="hitl-pool-style-stamp"
                onClick={() => onChangeBuildingDrawStyle('STAMP_1CLICK')}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  buildingDrawStyle === 'STAMP_1CLICK'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                1-Clique (8.0×4.2 m)
              </button>
              <button
                type="button"
                data-testid="hitl-pool-style-poly"
                onClick={() => onChangeBuildingDrawStyle('POLYGON')}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  buildingDrawStyle === 'POLYGON'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Polígono Exato (≥3 pts)
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="hitl-pool-label"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Rótulo da piscina / espelho de água
            </label>
            <input
              id="hitl-pool-label"
              type="text"
              value={buildingCustomLabel}
              onChange={(e) => onChangeBuildingCustomLabel(e.target.value)}
              placeholder="Ex.: Piscina Sul (48 m³) / Tanque de Rega"
              className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
          </div>
        </div>
      )}

      {subTool === 'OWN_BOUNDARY' && !redrawTarget && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-700 dark:text-slate-300">
            Os vértices amarelos <strong>V1..V{activeParcel.vertices.length}</strong> do seu terreno
            estão ativos no mapa para arrastar ou adicionar cantos (<strong>+</strong>).
          </span>
          <button
            type="button"
            data-testid="hitl-redraw-own-boundary-btn"
            onClick={() => {
              onSetRedrawTargetId('OWN_PARCEL');
              onClearDraftPoints();
            }}
            className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 dark:border-[#263248] font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            Redesenhar Limite do Zero
          </button>
        </div>
      )}

      {subTool === 'NEIGHBOR_BOUNDARY' && !redrawTarget && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] space-y-2.5">
          <div>
            <label
              htmlFor="hitl-nb-boundary-label"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Rótulo do limite de propriedade vizinha
            </label>
            <input
              id="hitl-nb-boundary-label"
              data-testid="hitl-nb-boundary-label-input"
              type="text"
              value={buildingCustomLabel}
              onChange={(e) => onChangeBuildingCustomLabel(e.target.value)}
              placeholder="Ex.: Propriedade Vizinha Poente (Família Silva / Art.º 48)"
              className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Clique nos cantos da estrema do terreno vizinho na ortofoto (mínimo 3 pontos) e prima
            Guardar Traçado.
          </p>
        </div>
      )}

      {subTool === 'EASEMENT_LINE' && !redrawTarget && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2">
              <label
                htmlFor="hitl-easement-preset"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Tipo de infraestrutura linear
              </label>
              <select
                id="hitl-easement-preset"
                data-testid="hitl-easement-preset-select"
                value={easementPreset}
                onChange={(e) => {
                  const nextPreset = e.target.value as EasementPresetCode;
                  onChangeEasementPreset(nextPreset);
                  onChangeEasementHalfWidthM(EASEMENT_PRESETS[nextPreset].defaultHalfWidthM);
                }}
                className="w-full min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="EREDES_MT">Linha Aérea E-REDES MT (15–30 kV · ±4.25 m)</option>
                <option value="EREDES_AT">Linha Aérea E-REDES AT (60 kV · ±5.0 m)</option>
                <option value="REN_MAT">Linha REN Muito Alta Tensão (±14.0 m)</option>
                <option value="PUBLIC_ROAD">Estrada / Caminho Municipal (±5.0 m)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="hitl-easement-width"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Meia-faixa (m)
              </label>
              <input
                id="hitl-easement-width"
                type="number"
                step="0.5"
                min="1.5"
                max="30"
                value={easementHalfWidthM}
                onChange={(e) => onChangeEasementHalfWidthM(Number(e.target.value) || 4.25)}
                className="w-full min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <input
            type="text"
            aria-label="Designação opcional da linha ou estrada"
            value={buildingCustomLabel}
            onChange={(e) => onChangeBuildingCustomLabel(e.target.value)}
            placeholder="Rótulo opcional (ex.: Rua do Pinhal / Ramal MT Sul)"
            className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>
      )}

      {subTool === 'EXEMPT_ZONE' && !redrawTarget && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2">
              <label
                htmlFor="hitl-exempt-preset"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Regime de proteção ambiental / agrícola
              </label>
              <select
                id="hitl-exempt-preset"
                data-testid="hitl-exempt-preset-select"
                value={exemptPreset}
                onChange={(e) => onChangeExemptPreset(e.target.value as ExemptPresetCode)}
                className="w-full min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="RIPARIAN_WATERWAY">Ribeira / Linha de Água (≥2 pontos)</option>
                <option value="IRRIGATED_AGRICULTURE">Pomar / Olival / Horta Regada (≥3 pontos)</option>
                <option value="IMPERVIOUS_WATER">Piscina / Espelho de Água (≥3 pontos)</option>
              </select>
            </div>

            {exemptPreset === 'RIPARIAN_WATERWAY' && (
              <div>
                <label
                  htmlFor="hitl-exempt-width"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Galeria (±m)
                </label>
                <input
                  id="hitl-exempt-width"
                  type="number"
                  step="1"
                  min="2"
                  max="20"
                  value={exemptHalfWidthM}
                  onChange={(e) => onChangeExemptHalfWidthM(Number(e.target.value) || 5)}
                  className="w-full min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
            )}
          </div>

          <input
            type="text"
            aria-label="Designação opcional da zona isenta"
            value={buildingCustomLabel}
            onChange={(e) => onChangeBuildingCustomLabel(e.target.value)}
            placeholder="Rótulo opcional (ex.: Pomar de Citrinos / Ribeira Norte)"
            className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>
      )}

      {/* Multi-Point Draft Commit Controls */}
      {isMultiPointMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
            Pontos marcados: {draftPoints.length} / mín. {requiredMinPoints}
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={draftPoints.length === 0}
              onClick={onRemoveLastDraftPoint}
              className="min-h-[36px] px-2.5 py-1 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              Apagar Último
            </button>
            <button
              type="button"
              disabled={draftPoints.length === 0}
              onClick={onClearDraftPoints}
              className="min-h-[36px] px-2.5 py-1 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              Limpar
            </button>
            <button
              type="button"
              data-testid="hitl-commit-geometry-btn"
              disabled={draftPoints.length < requiredMinPoints}
              onClick={onCommitDraftGeometry}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Guardar Traçado</span>
            </button>
          </div>
        </div>
      )}

      {/* Selected Element Live Geometry & Label Editor */}
      {selectedEditable && !redrawTarget && (
        <div
          data-testid="hitl-selected-element-editor"
          className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Selecionado: {selectedEditable.label}
              </div>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <span>{selectedEditable.points.length} vértices ativos no mapa</span>
                {selectedEditable.areaM2 !== undefined && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{selectedEditable.areaM2.toFixed(1)} m²</span>
                  </>
                )}
                {selectedEditable.roofMaterial && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{ROOF_MATERIAL_LABELS_PT[selectedEditable.roofMaterial]}</span>
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectElementId(null)}
              className="min-h-[30px] px-2 py-0.5 rounded-lg border border-slate-300 dark:border-[#263248] text-[11px] font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0"
            >
              Fechar
            </button>
          </div>

          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Arraste os círculos <strong>V1..V{selectedEditable.points.length}</strong> no mapa para
            corrigir paredes/bordos, clique em <strong>+</strong> para adicionar cantos (ex.: casa
            em L), ou clique direito num vértice para o remover.
          </p>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              aria-label="Editar rótulo do elemento selecionado"
              data-testid="hitl-edit-selected-label-input"
              value={editElementLabel}
              onChange={(e) => setEditElementLabel(e.target.value)}
              className="flex-1 min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
            {selectedEditable.kind === 'NEIGHBOR_PARCEL' && (
              <input
                type="text"
                aria-label="Editar referência ou confrontação do vizinho"
                value={editNeighborRef}
                onChange={(e) => setEditNeighborRef(e.target.value)}
                placeholder="Confrontação / Ref. BUPi"
                className="sm:w-44 min-h-[38px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              />
            )}
            <button
              type="button"
              data-testid="hitl-save-selected-label-btn"
              onClick={() => {
                const updated = updateAssistedElementMetadata(activeParcel, selectedEditable.id, {
                  label: editElementLabel,
                  bupiRef:
                    selectedEditable.kind === 'NEIGHBOR_PARCEL' ? editNeighborRef : undefined,
                });
                onApplyParcelEdit(updated, `Rótulo atualizado para "${editElementLabel.trim()}".`);
              }}
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              Guardar Rótulo
            </button>
          </div>

          {(selectedEditable.kind === 'BUILDING' ||
            selectedEditable.kind === 'CV_UNREVIEWED_ROOF') && (
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="hitl-selected-material"
                className="text-xs font-medium text-slate-600 dark:text-slate-400"
              >
                Cobertura:
              </label>
              <select
                id="hitl-selected-material"
                data-testid="hitl-edit-selected-material-select"
                value={selectedEditable.roofMaterial ?? 'TERRACOTTA_TILE'}
                onChange={(e) => {
                  const mat = e.target.value as RoofMaterialType;
                  const updated = updateAssistedElementMetadata(
                    activeParcel,
                    selectedEditable.id,
                    { roofMaterial: mat }
                  );
                  onApplyParcelEdit(
                    updated,
                    `Material classificado como ${ROOF_MATERIAL_LABELS_PT[mat]}.`
                  );
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="TERRACOTTA_TILE">Telha Cerâmica</option>
                <option value="CEMENT_CONCRETE">Cimento / Laje</option>
                <option value="LIGHT_CONCRETE_WHITEWASH">Cobertura Clara / Anexo</option>
                <option value="SLATE_DARK_METAL">Chapa / Ardósia</option>
              </select>

              <button
                type="button"
                onClick={() => {
                  const nextRole = selectedEditable.role === 'OWN' ? 'NEIGHBOR' : 'OWN';
                  const updated =
                    selectedEditable.kind === 'BUILDING'
                      ? toggleAssistedBuildingRole(activeParcel, selectedEditable.id)
                      : updateAssistedElementMetadata(activeParcel, selectedEditable.id, {
                          role: nextRole,
                        });
                  onApplyParcelEdit(
                    updated,
                    'Papel da cobertura (Próprio ↔ Vizinho) atualizado em EPSG:3763.'
                  );
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                {selectedEditable.role === 'OWN' ? 'Mudar p/ Vizinho' : 'Mudar p/ Próprio'}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="hitl-redraw-selected-btn"
              onClick={() => {
                onSetRedrawTargetId(selectedEditable.id);
                onClearDraftPoints();
              }}
              className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Redesenhar Forma
            </button>

            {selectedEditable.isClosedPolygon && (
              <button
                type="button"
                data-testid="hitl-ortho-selected-btn"
                onClick={() => {
                  const updated = orthogonalizeEditableElement(activeParcel, selectedEditable.id);
                  const nextSel =
                    selectedEditable.kind === 'CV_UNREVIEWED_ROOF'
                      ? `hitl-${selectedEditable.id}`
                      : selectedEditable.kind === 'CV_UNREVIEWED_POOL'
                        ? `exempt-${selectedEditable.id}`
                        : selectedEditable.id;
                  onApplyParcelEdit(
                    updated,
                    `Ângulos de "${selectedEditable.label}" alinhados a 90° em EPSG:3763.`,
                    nextSel
                  );
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                Ortogonalizar 90°
              </button>
            )}

            {selectedEditable.kind !== 'OWN_PARCEL' && (
              <button
                type="button"
                data-testid="hitl-delete-selected-btn"
                onClick={() => {
                  const updated = deleteEditableElementById(activeParcel, selectedEditable.id);
                  onApplyParcelEdit(
                    updated,
                    `Elemento "${selectedEditable.label}" removido e faixas recalculadas.`,
                    null
                  );
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800/60 text-xs font-semibold text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 whitespace-nowrap shrink-0"
              >
                Eliminar Elemento
              </button>
            )}
          </div>
        </div>
      )}

      {statusFeedbackPt && (
        <p
          role="status"
          aria-live="polite"
          data-testid="hitl-status-feedback"
          className="text-xs text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
        >
          <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{statusFeedbackPt}</span>
        </p>
      )}

      {/* Custom Legal Zone Labels & Map Label Overlay Section */}
      <div
        data-testid="hitl-zone-labels-section"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              data-testid="hitl-toggle-map-labels-checkbox"
              checked={Boolean(activeParcel.showMapLabels)}
              onChange={(e) => {
                const updated = toggleParcelShowMapLabels(activeParcel, e.target.checked);
                onApplyParcelEdit(
                  updated,
                  e.target.checked
                    ? 'Rótulos fixos sobre a ortofoto ativados (visíveis em todos os modos).'
                    : 'Rótulos fixos sobre a ortofoto ocultados fora da Edição Assistida.'
                );
              }}
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
            <span>Mostrar rótulos fixos sobre a ortofoto</span>
          </label>

          <button
            type="button"
            data-testid="hitl-expand-zone-labels-btn"
            aria-expanded={zoneLabelsExpanded}
            onClick={() => setZoneLabelsExpanded((prev) => !prev)}
            className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Tag className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{zoneLabelsExpanded ? 'Ocultar Rótulos de Zonas' : 'Editar Rótulos de Zonas'}</span>
          </button>
        </div>

        {zoneLabelsExpanded && (
          <div className="space-y-2 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {EDITABLE_ZONE_KEYS.map((zk) => (
                <div key={zk}>
                  <label
                    htmlFor={`zone-label-${zk}`}
                    className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5 truncate"
                  >
                    {DEFAULT_LEGAL_ZONE_LABELS_PT[zk]}
                  </label>
                  <input
                    id={`zone-label-${zk}`}
                    data-testid={`hitl-zone-label-input-${zk}`}
                    type="text"
                    value={zoneLabelDrafts[zk] ?? ''}
                    onChange={(e) =>
                      setZoneLabelDrafts((prev) => ({ ...prev, [zk]: e.target.value }))
                    }
                    className="w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                  />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  let cleared = activeParcel;
                  for (const zk of EDITABLE_ZONE_KEYS) {
                    cleared = updateParcelLegalZoneLabel(cleared, zk, '');
                  }
                  onApplyParcelEdit(cleared, 'Rótulos padrão das zonas legais repostos.');
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0"
              >
                Repor Padrão
              </button>
              <button
                type="button"
                data-testid="hitl-save-zone-labels-btn"
                onClick={handleSaveZoneLabels}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Guardar Rótulos de Zonas
              </button>
            </div>
          </div>
        )}
      </div>

      {/* CV 25cm Human Validation Queue (Roofs & Tree Crowns) */}
      <div
        data-testid="hitl-cv-review-queue"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Fila de Validação CV 25 cm (IA → Humano)
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {cv && (
              <>
                <button
                  type="button"
                  data-testid="hitl-export-dataset-btn"
                  onClick={() => void handleExportHitlDataset('coco')}
                  className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>COCO JSON</span>
                </button>
                <button
                  type="button"
                  data-testid="hitl-export-geopackage-btn"
                  onClick={() => void handleExportHitlDataset('geopackage')}
                  className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>GeoPackage</span>
                </button>
              </>
            )}
            {!cv && (
              <button
                type="button"
                data-testid="hitl-trigger-cv-btn"
                disabled={runningOrthophotoCv}
                onClick={onRunOrthophotoCv}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${runningOrthophotoCv ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {runningOrthophotoCv ? 'A detetar terreno…' : 'Detetar Terreno Completo'}
                </span>
              </button>
            )}
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
          <input
            type="checkbox"
            data-testid="hitl-gdpr-optin-checkbox"
            checked={gdprActiveLearningOptIn}
            onChange={(e) => setGdprActiveLearningOptIn(e.target.checked)}
            className="mt-0.5 w-4 h-4 rounded accent-[#14532D] shrink-0"
          />
          <span>
            Contribuir anonimamente com esta correção para treinar o modelo OrthoSeg (RGPD Opt-In
            explícito · sem NIF, nome ou titular).
          </span>
        </label>

        {hitlExportNotice && (
          <p role="status" className="text-xs text-[#14532D] dark:text-[#4ADE80]">
            {hitlExportNotice}
          </p>
        )}

        {!cv ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Execute a segmentação 25 cm para detetar piscinas, telhados vizinhos em telha ou
            cimento e validar copas.
          </p>
        ) : unreviewedRoofs.length === 0 && priorityCrowns.length === 0 ? (
          <p className="text-xs text-[#14532D] dark:text-[#4ADE80]">
            Todas as deteções automáticas de ortofoto foram revistas e integradas.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs">
            {unreviewedRoofs.map((roof) => (
              <div
                key={roof.id}
                className={`py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  selectedElementId === roof.id
                    ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectElementId(roof.id);
                    onFocusMapLatLon(roof.centerWgs84);
                  }}
                  className="text-left min-w-0"
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {roof.label}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>{roof.areaM2.toFixed(1)} m²</span>
                    <span aria-hidden="true"> · </span>
                    <span>Confiança {Math.round(roof.confidence * 100)}%</span>
                    <span aria-hidden="true"> · </span>
                    <span>{roof.role === 'OWN' ? 'Interior do lote' : 'Exterior vizinho'}</span>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid={`hitl-accept-own-${roof.id}`}
                    onClick={() => {
                      sendHitlFeedbackAsync({
                        targetKind: 'ROOF',
                        targetId: roof.id,
                        humanLabel: 'ACCEPT_OWN',
                        originalModelConfidence: roof.confidence,
                      });
                      onApplyParcelEdit(
                        reviewCvRoofDetection(activeParcel, roof.id, 'ACCEPT_OWN'),
                        'Cobertura validada como própria e fundida em EPSG:3763.'
                      );
                    }}
                    className={`min-h-[34px] px-2.5 py-1 rounded-lg font-semibold whitespace-nowrap shrink-0 ${
                      roof.role === 'OWN'
                        ? 'bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white'
                        : 'border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {roof.role === 'OWN' ? 'Validar Próprio' : 'Próprio'}
                  </button>
                  <button
                    type="button"
                    data-testid={`hitl-accept-neighbor-${roof.id}`}
                    onClick={() => {
                      sendHitlFeedbackAsync({
                        targetKind: 'ROOF',
                        targetId: roof.id,
                        humanLabel: 'ACCEPT_NEIGHBOR',
                        originalModelConfidence: roof.confidence,
                      });
                      onApplyParcelEdit(
                        reviewCvRoofDetection(activeParcel, roof.id, 'ACCEPT_NEIGHBOR'),
                        'Cobertura validada como vizinha e fundida em EPSG:3763.'
                      );
                    }}
                    className={`min-h-[34px] px-2.5 py-1 rounded-lg font-semibold whitespace-nowrap shrink-0 ${
                      roof.role === 'NEIGHBOR'
                        ? 'bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white'
                        : 'border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {roof.role === 'NEIGHBOR' ? 'Validar Vizinho' : 'Vizinho'}
                  </button>
                  <button
                    type="button"
                    data-testid={`hitl-dismiss-${roof.id}`}
                    onClick={() => {
                      sendHitlFeedbackAsync({
                        targetKind: 'ROOF',
                        targetId: roof.id,
                        humanLabel: 'DISMISS_FALSE_POSITIVE',
                        originalModelConfidence: roof.confidence,
                      });
                      onApplyParcelEdit(
                        reviewCvRoofDetection(activeParcel, roof.id, 'DISMISS_FALSE_POSITIVE'),
                        'Falso positivo de cobertura descartado.'
                      );
                    }}
                    className="min-h-[34px] px-2 py-1 rounded-lg border border-rose-300 dark:border-rose-800/60 text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-semibold whitespace-nowrap shrink-0"
                  >
                    Descartar
                  </button>
                </div>
              </div>
            ))}

            {priorityCrowns.map((crown) => (
              <div
                key={crown.id}
                className={`py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  selectedElementId === crown.id
                    ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectElementId(crown.id);
                    onFocusMapLatLon(crown.centerWgs84);
                  }}
                  className="text-left min-w-0"
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                    <span>Copa {crown.id}</span>
                    <span aria-hidden="true"> · </span>
                    <span>Ø {crown.diameterM.toFixed(1)} m</span>
                    <span aria-hidden="true"> · </span>
                    <span>Parede {crown.distanceToBuildingWallM.toFixed(1)} m</span>
                  </div>
                  <div className="text-slate-500 dark:text-slate-400 truncate">
                    {crown.humanOverride === 'PROTECTED_QUERCUS'
                      ? 'Validada: Sobreiro / Azinheira Protegida (DL 169/2001)'
                      : crown.humanOverride === 'PRUNED_COMPLIANT'
                        ? 'Validada: Copa já desramada / conforme no terreno'
                        : crown.violationRulePt}
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  {crown.humanOverride ? (
                    <button
                      type="button"
                      data-testid={`hitl-crown-clear-${crown.id}`}
                      onClick={() =>
                        onApplyParcelEdit(
                          overrideCvCrownStatus(activeParcel, crown.id, 'CLEAR'),
                          'Regra automática CV reposta para esta copa.'
                        )
                      }
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold whitespace-nowrap shrink-0"
                    >
                      Repor Regra CV
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid={`hitl-crown-quercus-${crown.id}`}
                        onClick={() => {
                          sendHitlFeedbackAsync({
                            targetKind: 'CROWN',
                            targetId: crown.id,
                            humanLabel: 'PROTECTED_QUERCUS',
                          });
                          onApplyParcelEdit(
                            overrideCvCrownStatus(activeParcel, crown.id, 'PROTECTED_QUERCUS'),
                            'Copa marcada como Sobreiro/Azinheira protegida (DL 169/2001).'
                          );
                        }}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 font-semibold whitespace-nowrap shrink-0"
                      >
                        Sobreiro ICNF
                      </button>
                      <button
                        type="button"
                        data-testid={`hitl-crown-pruned-${crown.id}`}
                        onClick={() => {
                          sendHitlFeedbackAsync({
                            targetKind: 'CROWN',
                            targetId: crown.id,
                            humanLabel: 'PRUNED_COMPLIANT',
                          });
                          onApplyParcelEdit(
                            overrideCvCrownStatus(activeParcel, crown.id, 'PRUNED_COMPLIANT'),
                            'Copa registada como desramada/conforme no terreno.'
                          );
                        }}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#14532D]/40 dark:border-[#22C55E]/40 text-[#14532D] dark:text-[#4ADE80] hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15 font-semibold whitespace-nowrap shrink-0"
                      >
                        Já Podada
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Active Elements Inspector (Own & Neighbor Boundaries, Roofs, Pools, Easements, Exemptions) */}
      <div
        data-testid="hitl-active-elements-list"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2"
      >
        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          Elementos &amp; Limites Editáveis (
          {1 +
            neighborParcels.length +
            ctx.buildings.length +
            ctx.easements.length +
            ctx.exemptFeatures.length}
          )
        </div>

        <div className="max-h-[260px] overflow-y-auto divide-y divide-slate-200 dark:divide-[#263248] text-xs pr-0.5">
          {/* Own Parcel Boundary Row */}
          <div
            className={`py-2 flex items-center justify-between gap-2 ${
              selectedElementId === 'OWN_PARCEL'
                ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg'
                : ''
            }`}
          >
            <button
              type="button"
              data-testid="hitl-select-own-parcel-row"
              onClick={() => {
                onSelectElementId('OWN_PARCEL');
                onFocusMapLatLon(activeParcel.spatial.centroidWgs84);
              }}
              className="text-left min-w-0"
            >
              <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                Limite Próprio: {activeParcel.label}
              </div>
              <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <span>{activeParcel.vertices.length} vértices</span>
                <span aria-hidden="true"> · </span>
                <span>{activeParcel.spatial.totalAreaM2.toFixed(0)} m²</span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => onSelectElementId('OWN_PARCEL')}
              className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold whitespace-nowrap shrink-0"
            >
              Editar Vértices
            </button>
          </div>

          {/* Neighbor Parcel Boundaries */}
          {neighborParcels.map((np) => (
            <div
              key={np.id}
              className={`py-2 flex items-center justify-between gap-2 ${
                selectedElementId === np.id ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectElementId(np.id);
                  if (np.polygon[0]) onFocusMapLatLon(np.polygon[0]);
                }}
                className="text-left min-w-0"
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {np.label}
                </div>
                <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  <span>Limite Vizinho</span>
                  <span aria-hidden="true"> · </span>
                  <span>{np.polygon.length} vértices</span>
                  <span aria-hidden="true"> · </span>
                  <span>{np.bupiRef}</span>
                </div>
              </button>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onSelectElementId(np.id)}
                  className="min-h-[32px] px-2 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold whitespace-nowrap shrink-0"
                >
                  Editar
                </button>
                <button
                  type="button"
                  aria-label={`Remover limite vizinho ${np.label}`}
                  onClick={() =>
                    onApplyParcelEdit(
                      removeAssistedNeighborParcelBoundary(activeParcel, np.id),
                      'Limite de propriedade vizinha removido.',
                      selectedElementId === np.id ? null : selectedElementId
                    )
                  }
                  className="min-h-[34px] min-w-[34px] px-2 rounded-lg border border-slate-200 dark:border-[#263248] text-slate-500 hover:text-[#DC2626] dark:text-slate-400 dark:hover:text-rose-400 inline-flex items-center justify-center transition-colors shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}

          {/* Own & Neighbor Roofs / Buildings */}
          {ctx.buildings.map((bldg) => (
            <div
              key={bldg.id}
              className={`py-2 flex items-center justify-between gap-2 ${
                selectedElementId === bldg.id ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectElementId(bldg.id);
                  if (bldg.footprint[0]) onFocusMapLatLon(bldg.footprint[0]);
                }}
                className="text-left min-w-0"
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {bldg.label}
                </div>
                <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  <span>
                    {bldg.role === 'OWN'
                      ? 'Próprio'
                      : `Vizinho (${bldg.distanceToParcelEdgeM.toFixed(1)} m)`}
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>{bldg.areaM2.toFixed(0)} m²</span>
                  {bldg.roofMaterial && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span>{ROOF_MATERIAL_LABELS_PT[bldg.roofMaterial]}</span>
                    </>
                  )}
                  <span aria-hidden="true"> · </span>
                  <span>{formatProvenancePt(bldg.source)}</span>
                </div>
              </button>

              <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                <button
                  type="button"
                  data-testid={`hitl-ortho90-bldg-${bldg.id}`}
                  onClick={() =>
                    onApplyParcelEdit(
                      regularizeParcelBuildingById(activeParcel, bldg.id),
                      'Implantação regularizada a 90° e faixa 0–2 m recalculada em EPSG:3763.'
                    )
                  }
                  title="Alinhar paredes a ângulos retos de 90° em EPSG:3763"
                  className="min-h-[34px] px-2 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold whitespace-nowrap shrink-0"
                >
                  Ortogonalizar 90°
                </button>
                {bldg.role === 'OWN' && (
                  <button
                    type="button"
                    data-testid={`hitl-attach-porch-${bldg.id}`}
                    onClick={() =>
                      onApplyParcelEdit(
                        attachPorchOrAnnexToBuilding(activeParcel, bldg.id),
                        'Alpendre unificado à habitação — faixa 0–2 m expandida a partir do beiral.'
                      )
                    }
                    title="Unir telheiro/alpendre contíguo à implantação base"
                    className="min-h-[34px] px-2 py-1 rounded-lg border border-[#14532D]/40 dark:border-[#22C55E]/40 text-[#14532D] dark:text-[#4ADE80] hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15 font-semibold whitespace-nowrap shrink-0"
                  >
                    Anexar Alpendre
                  </button>
                )}
                <button
                  type="button"
                  data-testid={`hitl-toggle-bldg-${bldg.id}`}
                  onClick={() =>
                    onApplyParcelEdit(
                      toggleAssistedBuildingRole(activeParcel, bldg.id),
                      'Papel da edificação (Próprio ↔ Vizinho) atualizado em EPSG:3763.'
                    )
                  }
                  title="Alternar classificação entre Edifício Próprio e Edifício Vizinho"
                  className="min-h-[34px] px-2 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold whitespace-nowrap shrink-0"
                >
                  {bldg.role === 'OWN' ? '→ Vizinho' : '→ Próprio'}
                </button>
                <button
                  type="button"
                  data-testid={`hitl-remove-bldg-${bldg.id}`}
                  aria-label={`Remover edifício ${bldg.label}`}
                  onClick={() =>
                    onApplyParcelEdit(
                      removeAssistedVectorElement(activeParcel, 'BUILDING', bldg.id),
                      'Elemento removido e áreas legais recalculadas em EPSG:3763.',
                      selectedElementId === bldg.id ? null : selectedElementId
                    )
                  }
                  className="min-h-[34px] min-w-[34px] px-2 rounded-lg border border-slate-200 dark:border-[#263248] text-slate-500 hover:text-[#DC2626] dark:text-slate-400 dark:hover:text-rose-400 inline-flex items-center justify-center transition-colors shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}

          {/* Easements & Roads */}
          {ctx.easements.map((eas) => (
            <div
              key={eas.id}
              className={`py-2 flex items-center justify-between gap-2 ${
                selectedElementId === eas.id ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectElementId(eas.id);
                  if (eas.centerline[0]) onFocusMapLatLon(eas.centerline[0]);
                }}
                className="text-left min-w-0"
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {eas.label}
                </div>
                <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  <span>±{eas.bufferHalfWidthM} m</span>
                  <span aria-hidden="true"> · </span>
                  <span>{eas.operatorLabel}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{formatProvenancePt(eas.source)}</span>
                </div>
              </button>

              <div className="flex items-center gap-1.5 shrink-0">
                <select
                  aria-label={`Largura da servidão ${eas.label}`}
                  data-testid={`hitl-easement-width-${eas.id}`}
                  value={String(eas.bufferHalfWidthM)}
                  onChange={(e) =>
                    onApplyParcelEdit(
                      updateAssistedEasementWidth(activeParcel, eas.id, Number(e.target.value)),
                      `Servidão ajustada para ±${Number(e.target.value)} m e subtraída em EPSG:3763.`
                    )
                  }
                  className="min-h-[34px] px-1.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono tabular-nums text-slate-900 dark:text-white"
                >
                  {[2.5, 3.5, 4.0, 4.25, 5.0, 7.0, 10.0, 14.0].map((val) => (
                    <option key={val} value={String(val)}>
                      ±{val} m
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid={`hitl-remove-eas-${eas.id}`}
                  aria-label={`Remover servidão ${eas.label}`}
                  onClick={() =>
                    onApplyParcelEdit(
                      removeAssistedVectorElement(activeParcel, 'EASEMENT', eas.id),
                      'Servidão removida e áreas legais recalculadas em EPSG:3763.',
                      selectedElementId === eas.id ? null : selectedElementId
                    )
                  }
                  className="min-h-[34px] min-w-[34px] px-2 rounded-lg border border-slate-200 dark:border-[#263248] text-slate-500 hover:text-[#DC2626] dark:text-slate-400 dark:hover:text-rose-400 inline-flex items-center justify-center transition-colors shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}

          {/* Pools & Exempt Features */}
          {ctx.exemptFeatures.map((ex) => {
            const focusPt = ex.centerline?.[0] ?? ex.polygon?.[0];
            return (
              <div
                key={ex.id}
                className={`py-2 flex items-center justify-between gap-2 ${
                  selectedElementId === ex.id ? 'bg-slate-50 dark:bg-[#0B0F17] px-2 rounded-lg' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectElementId(ex.id);
                    if (focusPt) onFocusMapLatLon(focusPt);
                  }}
                  className="text-left min-w-0"
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {ex.label}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>
                      {ex.category === 'IMPERVIOUS_WATER'
                        ? 'Piscina / Água Incombustível'
                        : ex.bufferHalfWidthM
                          ? `±${ex.bufferHalfWidthM} m`
                          : 'Polígono agrícola'}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>{formatProvenancePt(ex.source)}</span>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSelectElementId(ex.id)}
                    className="min-h-[32px] px-2 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold whitespace-nowrap shrink-0"
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    data-testid={`hitl-remove-exempt-${ex.id}`}
                    aria-label={`Remover zona isenta ${ex.label}`}
                    onClick={() =>
                      onApplyParcelEdit(
                        removeAssistedVectorElement(activeParcel, 'EXEMPT', ex.id),
                        'Elemento removido e áreas legais recalculadas em EPSG:3763.',
                        selectedElementId === ex.id ? null : selectedElementId
                      )
                    }
                    className="min-h-[34px] min-w-[34px] px-2 rounded-lg border border-slate-200 dark:border-[#263248] text-slate-500 hover:text-[#DC2626] dark:text-slate-400 dark:hover:text-rose-400 inline-flex items-center justify-center transition-colors shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
