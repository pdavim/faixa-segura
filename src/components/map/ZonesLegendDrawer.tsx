import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Layers,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Upload,
  Zap,
} from 'lucide-react';
import type {
  AnexoISoilRegime,
  CvDetectionSensitivity,
  ParcelRecord,
} from '../../types/domain.ts';
import {
  buildParcelGeoJsonFilename,
  buildParcelLegalDecompositionGeoJson,
  buildParcelLegalGeoJsonFilename,
  buildParcelVerticesGeoJson,
  estimateBiomassAndMachinery,
} from '../../lib/spatialEngine.ts';
import { evaluateAnexoIShrubMatrix675_2026 } from '../../lib/orthophotoCvPipeline.ts';
import { synthesizeDeterministicWaterPointFallback } from '../../lib/vectorContextIngestor.ts';
import {
  evaluateAnexoIShrubRule,
  evaluateAnexoITreePruning,
} from '../../lib/pirRules.ts';
import { resolveLegalZoneDisplayLabel } from '../../lib/assistedMapEditor.ts';
import type { UnifiedDetectionProgressState } from '../../lib/unifiedParcelDetection.ts';

function progressWidthClass(pct: number): string {
  if (pct >= 90) return 'w-11/12';
  if (pct >= 70) return 'w-3/4';
  if (pct >= 40) return 'w-5/12';
  return 'w-1/5';
}

interface ZonesLegendDrawerProps {
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  isOnline: boolean;
  detectionProgress: UnifiedDetectionProgressState | null;
  onRunUnifiedDetection: (opts?: {
    croppedImageBase64?: string;
    cvSensitivity?: CvDetectionSensitivity;
    fuseIntoBoolean?: boolean;
  }) => Promise<void>;
  vectorStatusNotice: { parcelId: string; summary: string; detectedAtTime: string } | null;
  slopeStatusNotice: { parcelId: string; summary: string } | null;
  onFuseCvIntoBoolean: () => void;
  remoteCvHealth: {
    reachable: boolean;
    configured: boolean;
    workers?: number;
    executionMode?: string;
    latencyMs?: number;
  } | null;
  cvStatusNotice: { parcelId: string; summary: string; analyzedAtTime: string } | null;
  cvCropError: string | null;
  setCvCropError: React.Dispatch<React.SetStateAction<string | null>>;
  onSelectParcel: (parcelId: string) => void;
  onNavigateTab: (tab: 'today' | 'map' | 'certify' | 'providers' | 'docs', subMode?: string) => void;
  onOpenWalkerModal: () => void;
}

export const ZonesLegendDrawer: React.FC<ZonesLegendDrawerProps> = ({
  parcels,
  activeParcel,
  isOnline,
  detectionProgress,
  onRunUnifiedDetection,
  vectorStatusNotice,
  slopeStatusNotice,
  onFuseCvIntoBoolean,
  remoteCvHealth,
  cvStatusNotice,
  cvCropError,
  setCvCropError,
  onSelectParcel,
  onNavigateTab,
  onOpenWalkerModal,
}) => {
  const croppedImageInputRef = useRef<HTMLInputElement | null>(null);
  const [exportedGeoJsonNotice, setExportedGeoJsonNotice] = useState<{
    parcelId: string;
    filename: string;
    detailLabel: string;
    exportedAtTime: string;
  } | null>(null);

  const [anexoISoilRegime, setAnexoISoilRegime] = useState<AnexoISoilRegime>(
    activeParcel.anexoISoilRegime ?? 'RAINFED_SCRUB'
  );
  const [anexoIShrubCm, setAnexoIShrubCm] = useState<number>(
    activeParcel.measuredShrubHeightCm ?? 35
  );
  const [anexoICoverPct, setAnexoICoverPct] = useState<number>(24);
  const [anexoITreeHeightM, setAnexoITreeHeightM] = useState<number>(9.5);
  const [anexoIBranchHeightM, setAnexoIBranchHeightM] = useState<number>(4.2);
  const [cvSensitivity, setCvSensitivity] = useState<CvDetectionSensitivity>(
    activeParcel.cvAnalysis?.cvSensitivity ?? 'BALANCED'
  );
  const [autoFuseCv, setAutoFuseCv] = useState<boolean>(true);

  const activeVertexCount =
    activeParcel.vertices.length >= 3
      ? activeParcel.vertices.length
      : activeParcel.spatial.polygons.parcel.length;

  const biomassEstimate = useMemo(
    () => estimateBiomassAndMachinery(activeParcel),
    [activeParcel]
  );
  const nearestWaterPoint = useMemo(
    () =>
      activeParcel.vectorContext?.nearestWaterPoint ??
      synthesizeDeterministicWaterPointFallback(activeParcel),
    [activeParcel]
  );
  const anexoIMatrixEval = useMemo(
    () =>
      evaluateAnexoIShrubMatrix675_2026({
        zone: 'ZONE_2',
        shrubCoverPct: anexoICoverPct,
        meanShrubHeightM: Number((anexoIShrubCm / 100).toFixed(2)),
      }),
    [anexoICoverPct, anexoIShrubCm]
  );
  const anexoIShrubEval = useMemo(
    () =>
      evaluateAnexoIShrubRule({
        soilRegime: anexoISoilRegime,
        measuredHeightCm: anexoIShrubCm,
        zone: 'ZONE_2',
      }),
    [anexoISoilRegime, anexoIShrubCm]
  );
  const anexoIPruningEval = useMemo(
    () =>
      evaluateAnexoITreePruning({
        treeHeightM: anexoITreeHeightM,
        lowestBranchHeightM: anexoIBranchHeightM,
      }),
    [anexoITreeHeightM, anexoIBranchHeightM]
  );

  const handleUploadCroppedOrthophotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCvCropError(null);

    try {
      const objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Não foi possível ler o ficheiro de imagem.'));
        el.src = objectUrl;
      });
      URL.revokeObjectURL(objectUrl);

      const maxDim = 640;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const targetW = Math.max(64, Math.round(((img.naturalWidth || 256) * scale) / 8) * 8);
      const targetH = Math.max(64, Math.round(((img.naturalHeight || 256) * scale) / 8) * 8);

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setCvCropError('Contexto gráfico indisponível para normalizar o recorte.');
        return;
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const dataUrl = canvas.toDataURL('image/png');

      await onRunUnifiedDetection({
        croppedImageBase64: dataUrl,
        cvSensitivity,
        fuseIntoBoolean: autoFuseCv,
      });
    } catch (err) {
      setCvCropError(
        err instanceof Error ? err.message : 'Erro ao preparar recorte da ortofoto.'
      );
    }
  };

  const handleExportParcelGeoJson = () => {
    const exportedAtIso = new Date().toISOString();
    const geoJsonContent = buildParcelVerticesGeoJson(activeParcel, exportedAtIso);
    const filename = buildParcelGeoJsonFilename(activeParcel);

    const blob = new Blob([geoJsonContent], {
      type: 'application/geo+json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    setExportedGeoJsonNotice({
      parcelId: activeParcel.id,
      filename,
      detailLabel: `${activeVertexCount} vértices`,
      exportedAtTime: exportedAtIso.slice(11, 19) + ' UTC',
    });
  };

  const handleExportLegalLayersGeoJson = () => {
    const exportedAtIso = new Date().toISOString();
    const geoJsonContent = buildParcelLegalDecompositionGeoJson(activeParcel, exportedAtIso);
    const filename = buildParcelLegalGeoJsonFilename(activeParcel);
    const parsedCount = (() => {
      try {
        const parsed = JSON.parse(geoJsonContent) as { features?: unknown[] };
        return Array.isArray(parsed.features) ? parsed.features.length : 10;
      } catch {
        return 10;
      }
    })();

    const blob = new Blob([geoJsonContent], {
      type: 'application/geo+json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    setExportedGeoJsonNotice({
      parcelId: activeParcel.id,
      filename,
      detailLabel: `${parsedCount} camadas booleanas MultiPolygon`,
      exportedAtTime: exportedAtIso.slice(11, 19) + ' UTC',
    });
  };

  return (
    <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Decomposição Legal da Parcela (m²)
        </h2>
        <select
          aria-label="Selecionar parcela BUPi registada"
          value={activeParcel.id}
          onChange={(e) => onSelectParcel(e.target.value)}
          className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-900 dark:text-white truncate"
        >
          {parcels.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>{activeVertexCount} vértices WGS84</span>
          <span aria-hidden="true"> · </span>
          <span>Perímetro {activeParcel.spatial.perimeterM.toFixed(1)} m</span>
          <span aria-hidden="true"> · </span>
          <span>Área total {activeParcel.spatial.totalAreaM2.toFixed(0)} m²</span>
        </p>
      </div>

      <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs">
        <div className="py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-sm bg-[#E11D48] shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_1')}
              </div>
              <div className="text-slate-500 dark:text-slate-400">
                Faixa inerte (brita/solo mineral nu, zero vegetação)
              </div>
            </div>
          </div>
          <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
            {activeParcel.spatial.zone1ImmediateM2.toFixed(0)} m²
          </span>
        </div>

        <div className="py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-sm bg-[#EA580C] shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {resolveLegalZoneDisplayLabel(activeParcel, 'ZONE_2')}
              </div>
              <div className="text-slate-500 dark:text-slate-400">
                Desramação 50% (mín. 4m) e zero copas a &lt;5m da parede
              </div>
            </div>
          </div>
          <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
            {activeParcel.spatial.zone2NearM2.toFixed(0)} m²
          </span>
        </div>

        <div className="py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-sm bg-[#F59E0B] shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {activeParcel.customZoneLabels?.ZONE_3?.trim() ||
                  `Zona 3 · Interface Alargada (10–${activeParcel.spatial.decompositionMeta?.outerBufferRadiusM ?? 50} m)`}
              </div>
              <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                Corte de mato e afastamento 10 m pinheiro/eucalipto
                {(activeParcel.spatial.decompositionMeta?.neighborInducedCleanAreaM2 ?? 0) > 0 && (
                  <>
                    {' · '}
                    <span className="text-slate-700 dark:text-slate-300">
                      {(
                        activeParcel.spatial.decompositionMeta?.neighborInducedCleanAreaM2 ?? 0
                      ).toFixed(0)}{' '}
                      m² por vizinho
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
          <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
            {activeParcel.spatial.zone3ExtendedM2.toFixed(0)} m²
          </span>
        </div>

        <div className="py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-sm bg-[#06B6D4] shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1">
                {resolveLegalZoneDisplayLabel(activeParcel, 'EASEMENTS')}
                <Zap className="w-3 h-3 text-[#0284C7]" aria-hidden="true" />
              </div>
              <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                E-REDES Aéreo{' '}
                {(
                  activeParcel.spatial.decompositionMeta?.eredesEasementM2 ??
                  activeParcel.spatial.thirdPartyEasementM2
                ).toFixed(0)}{' '}
                m²
                {' · '}
                Viária {(activeParcel.spatial.decompositionMeta?.roadEasementM2 ?? 0).toFixed(0)} m²
                {' · '}~{activeParcel.spatial.estimatedEredesSavingsEur.toFixed(0)} € poupados
              </div>
              {(activeParcel.spatial.decompositionMeta?.eredesPositionalDisclaimerPt ||
                activeParcel.vectorContext?.eredesPositionalDisclaimerPt ||
                activeParcel.hasEredesLine) && (
                <div
                  data-testid="eredes-positional-disclaimer"
                  className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300"
                >
                  {activeParcel.spatial.decompositionMeta?.eredesPositionalDisclaimerPt ??
                    activeParcel.vectorContext?.eredesPositionalDisclaimerPt ??
                    'Aproximação cartográfica — confirmar apoios físicos no terreno'}
                </div>
              )}
            </div>
          </div>
          <span className="font-mono font-bold tabular-nums text-[#0284C7] dark:text-[#38BDF8] shrink-0">
            {activeParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
          </span>
        </div>

        <div className="py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-sm bg-[#4ADE80] shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {activeParcel.customZoneLabels?.EXEMPT?.trim() || 'Zona Isenta & Galeria Ripícola'}
              </div>
              <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                Ripícola/Agrícola protegida{' '}
                {(activeParcel.spatial.decompositionMeta?.riparianProtectedM2 ?? 0).toFixed(0)} m² ·
                Fora de faixas
              </div>
            </div>
          </div>
          <span className="font-mono font-bold tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
            {activeParcel.spatial.exemptAreaM2.toFixed(0)} m²
          </span>
        </div>
      </div>

      {activeParcel.hasProtectedOaks && (
        <div className="rounded-xl p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/60 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" aria-hidden="true" />
          <span>{activeParcel.protectedOakNotes}</span>
        </div>
      )}

      {(activeParcel.spatial.decompositionMeta?.hasApaWaterDomainBlock ||
        activeParcel.vectorContext?.apaWaterDomainBlock?.active) && (
        <div
          data-testid="apa-water-domain-block-banner"
          className="rounded-xl p-3 bg-sky-50 dark:bg-sky-950/30 border border-sky-300 dark:border-sky-800/60 text-xs text-sky-950 dark:text-sky-200 flex items-start gap-2"
        >
          <ShieldAlert className="w-4 h-4 text-[#0284C7] shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {activeParcel.spatial.decompositionMeta?.apaWaterDomainWarningPt ??
              activeParcel.vectorContext?.apaWaterDomainBlock?.warningPt ??
              'Domínio Público Hídrico (Lei n.º 54/2005 + Despacho n.º 675/2026): qualquer corte em linha de água exige autorização prévia da APA.'}
          </span>
        </div>
      )}

      <div
        data-testid="boolean-vector-context-section"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
      >
        <div className="flex flex-col gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Álgebra Booleana EPSG:3763 &amp; Contexto Vetorial
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
              <span>
                Edifícios próprios: {activeParcel.spatial.decompositionMeta?.ownBuildingsCount ?? 1}{' '}
                ({(activeParcel.spatial.decompositionMeta?.ownBuildingsAreaM2 ?? 102).toFixed(0)}{' '}
                m²)
              </span>
              <span aria-hidden="true"> · </span>
              <span>
                Vizinhos ≤50 m:{' '}
                {activeParcel.spatial.decompositionMeta?.neighborBuildingsWithin50mCount ?? 0}
              </span>
              <span aria-hidden="true"> · </span>
              <span>
                Obrigação induzida:{' '}
                {(activeParcel.spatial.decompositionMeta?.neighborInducedCleanAreaM2 ?? 0).toFixed(
                  0
                )}{' '}
                m²
              </span>
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
              <span>
                Transbordo no vizinho:{' '}
                {(activeParcel.spatial.decompositionMeta?.neighborOverflowRiskM2 ?? 0).toFixed(0)}{' '}
                m² ({activeParcel.spatial.neighborDirection} ·{' '}
                {activeParcel.spatial.neighborMinDistanceM.toFixed(1)} m)
              </span>
              <span aria-hidden="true"> · </span>
              <span>
                {activeParcel.vectorContext?.sourceMode === 'LIVE_OVERPASS_WFS'
                  ? 'OSM Overpass Tempo Real'
                  : 'Síntese Cadastral EPSG:3763'}
              </span>
            </p>
            {activeParcel.elevationMeta ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                <span>Declive MDT {activeParcel.avgSlopePct}%</span>
                <span aria-hidden="true"> · </span>
                <span>
                  Alt. {activeParcel.elevationMeta.minElevationM}–
                  {activeParcel.elevationMeta.maxElevationM} m
                </span>
                <span aria-hidden="true"> · </span>
                <span>{activeParcel.elevationMeta.aspectLabelPt}</span>
              </p>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                <span>Declive MDT {activeParcel.avgSlopePct}%</span>
              </p>
            )}
            <p
              data-testid="icnf-water-point-readout"
              className="text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums mt-0.5"
            >
              <span>{nearestWaterPoint.labelPt}</span>
              <span aria-hidden="true"> · </span>
              <span>{nearestWaterPoint.distanceToParcelEdgeM} m da estrema</span>
            </p>
          </div>
        </div>

        {vectorStatusNotice?.parcelId === activeParcel.id && (
          <p
            role="status"
            aria-live="polite"
            data-testid="vector-context-status-notice"
            className="text-xs text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {vectorStatusNotice.summary} · {vectorStatusNotice.detectedAtTime}
            </span>
          </p>
        )}

        {slopeStatusNotice?.parcelId === activeParcel.id && (
          <p
            role="status"
            aria-live="polite"
            data-testid="elevation-slope-status-notice"
            className="text-xs text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{slopeStatusNotice.summary}</span>
          </p>
        )}
      </div>

      <div
        data-testid="orthophoto-cv-section"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
      >
        <div className="flex flex-col gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Pipeline CV Ortofoto 25 cm (Copas, Mato &amp; Anexos)
            </div>
            <p
              data-testid="orthophoto-remote-service-status"
              className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5"
            >
              {remoteCvHealth?.reachable ? (
                <>
                  <span className="text-[#14532D] dark:text-[#4ADE80] font-semibold">
                    Inferência neural remota ligada
                  </span>
                  {remoteCvHealth.workers !== undefined && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span>{remoteCvHealth.workers} workers</span>
                    </>
                  )}
                  {remoteCvHealth.executionMode && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span>{remoteCvHealth.executionMode}</span>
                    </>
                  )}
                  {remoteCvHealth.latencyMs !== undefined && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span>{remoteCvHealth.latencyMs} ms</span>
                    </>
                  )}
                </>
              ) : (
                <span>
                  {isOnline
                    ? 'Serviço CV Node.js pronto · SegFormer + DeepForest ONNX'
                    : 'Modo sem rede · Segmentação espectral local ativa'}
                </span>
              )}
            </p>

            {activeParcel.cvAnalysis ? (
              <>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-1">
                  <span>
                    Zona 1 inerte:{' '}
                    {activeParcel.cvAnalysis.zoneCompliance.zone1BareMineralPct.toFixed(0)}%
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>Copas: {activeParcel.cvAnalysis.crowns.length}</span>
                  <span aria-hidden="true"> · </span>
                  <span
                    className={
                      activeParcel.cvAnalysis.zoneCompliance.zone2CrownsUnder5mCount > 0 ||
                      activeParcel.cvAnalysis.zoneCompliance.crownSpacingViolationsCount > 0
                        ? 'text-[#DC2626] dark:text-rose-400 font-semibold'
                        : 'text-[#14532D] dark:text-[#4ADE80]'
                    }
                  >
                    Infrações copas:{' '}
                    {activeParcel.cvAnalysis.zoneCompliance.zone2CrownsUnder5mCount +
                      activeParcel.cvAnalysis.zoneCompliance.crownSpacingViolationsCount}
                  </span>
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                  <span>
                    Mato: {activeParcel.cvAnalysis.classAreasM2.SHRUB_SCRUB_FUEL.toFixed(0)} m²
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>
                    Copa arbórea:{' '}
                    {activeParcel.cvAnalysis.classAreasM2.TREE_CANOPY_CROWN.toFixed(0)} m²
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>
                    Casas/Coberturas: {activeParcel.cvAnalysis.detectedRoofs.length}
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span className="text-[#0284C7] dark:text-[#38BDF8] font-semibold">
                    Piscinas/Água: {activeParcel.cvAnalysis.detectedPools?.length ?? 0}
                  </span>
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums mt-0.5">
                  {activeParcel.cvAnalysis.zoneCompliance.auditSummaryPt}
                </p>
                {activeParcel.cvAnalysis.zoneCompliance.anexo1Zone2 && (
                  <p
                    data-testid="cv-anexo1-matrix-summary"
                    className="text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300 mt-1"
                  >
                    Anexo I 675/2026 (NIR+LiDAR): {activeParcel.cvAnalysis.zoneCompliance.anexo1Zone2.ruleSummaryPt}
                    {activeParcel.cvAnalysis.zoneCompliance.anexo1Zone3
                      ? ` · ${activeParcel.cvAnalysis.zoneCompliance.anexo1Zone3.ruleSummaryPt}`
                      : ''}
                  </p>
                )}
                {activeParcel.cvAnalysis.engineTransparencyBadgePt && (
                  <p
                    data-testid="cv-engine-transparency-label"
                    className="text-[11px] font-mono text-[#0284C7] dark:text-[#38BDF8] mt-1"
                  >
                    Motor: {activeParcel.cvAnalysis.engineTransparencyBadgePt}
                  </p>
                )}
                {activeParcel.cvAnalysis.zone1MicroHazards &&
                  activeParcel.cvAnalysis.zone1MicroHazards.length > 0 && (
                    <div
                      data-testid="cv-zone1-microhazards"
                      className="mt-2 pt-2 border-t border-slate-200 dark:border-[#263248] space-y-1 text-[11px]"
                    >
                      <div className="font-semibold text-[#DC2626] dark:text-rose-400">
                        Micro-Riscos Zona 1 Imediata (0–2 m):
                      </div>
                      {activeParcel.cvAnalysis.zone1MicroHazards.map((mh) => (
                        <div
                          key={mh.id}
                          className="text-slate-600 dark:text-slate-300 tabular-nums"
                        >
                          {mh.labelPt} ({mh.distanceToWallM.toFixed(1)} m) · {mh.remediationPt}
                        </div>
                      ))}
                    </div>
                  )}
              </>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Deteção multiespectral e orientada (PCA) de casas em diagonal, telhados claros/sombreados,
                piscinas/tanques e medição de copas individuais (&lt;5 m fachada / &lt;10 m pinhal).
              </p>
            )}
          </div>

          <div className="pt-2.5 border-t border-slate-200 dark:border-[#263248] space-y-2">
            <div>
              <label
                htmlFor="cv-sensitivity-select"
                className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300"
              >
                Sensibilidade da Deteção Completa (OSM + MDT + Ortofoto 25 cm)
              </label>
              <select
                id="cv-sensitivity-select"
                aria-label="Sensibilidade de deteção na ortofoto"
                data-testid="cv-sensitivity-select"
                disabled={Boolean(detectionProgress?.running)}
                value={cvSensitivity}
                onChange={(e) => setCvSensitivity(e.target.value as CvDetectionSensitivity)}
                className="mt-1 w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-medium text-slate-900 dark:text-white disabled:opacity-60"
              >
                <option value="BALANCED">
                  Equilibrada (Telha Lusa, Cimento, Piscinas &amp; Anexos)
                </option>
                <option value="HIGH_RECALL">
                  Alta Sensibilidade (Casas Claras, Vertentes em Sombra &amp; Piscinas)
                </option>
                <option value="STRICT">
                  Estrita (Anti-Ruído Solo Seco / Clareiras)
                </option>
              </select>
            </div>
            <label className="flex items-start gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="cv-autofuse-checkbox"
                disabled={Boolean(detectionProgress?.running)}
                checked={autoFuseCv}
                onChange={(e) => setAutoFuseCv(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-[#14532D] focus:ring-[#14532D]"
              />
              <span>
                Substituir placeholders cadastrais e ajustar faixas 0–2–10–50 m às casas e piscinas reais detetadas
              </span>
            </label>
          </div>

          <input
            ref={croppedImageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Carregar imagem recortada da ortofoto"
            onChange={(ev) => void handleUploadCroppedOrthophotoFile(ev)}
            className="hidden"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="run-orthophoto-cv-btn"
              disabled={Boolean(detectionProgress?.running)}
              onClick={() =>
                void onRunUnifiedDetection({
                  cvSensitivity,
                  fuseIntoBoolean: autoFuseCv,
                })
              }
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 shrink-0 ${detectionProgress?.running ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {detectionProgress?.running
                  ? `A detetar (${detectionProgress.activeStepNumber}/${detectionProgress.totalSteps})…`
                  : activeParcel.cvAnalysis
                    ? 'Reanalisar Terreno Completo'
                    : 'Detetar Terreno Completo'}
              </span>
            </button>

            <button
              type="button"
              data-testid="upload-cropped-orthophoto-btn"
              disabled={Boolean(detectionProgress?.running) || !isOnline}
              onClick={() => croppedImageInputRef.current?.click()}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Upload
                className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E] shrink-0"
                aria-hidden="true"
              />
              <span>Enviar Recorte Ortofoto</span>
            </button>

            {!detectionProgress?.running &&
              activeParcel.cvAnalysis &&
              (activeParcel.cvAnalysis.unmappedRoofsCount > 0 ||
                !activeParcel.cvAnalysis.fusedIntoVectorContext) && (
                <button
                  type="button"
                  data-testid="fuse-cv-into-boolean-btn"
                  onClick={onFuseCvIntoBoolean}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Layers className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" aria-hidden="true" />
                  <span>Fundir Anexos nas Faixas</span>
                </button>
              )}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Ação única: atualiza OSM / E-REDES, declive MDT, ortofoto 25 cm e faixas legais 0–2–10–50 m em sequência.
          </p>

          {detectionProgress?.running && (
            <div
              role="status"
              aria-live="polite"
              data-testid="unified-detection-progress"
              className="pt-2.5 border-t border-slate-200 dark:border-[#263248] space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Fase {detectionProgress.activeStepNumber} de {detectionProgress.totalSteps} ·{' '}
                  {detectionProgress.activeTitlePt}
                </span>
                <span className="font-mono font-semibold tabular-nums text-[#14532D] dark:text-[#4ADE80] shrink-0">
                  {detectionProgress.progressPct}%
                </span>
              </div>

              <div
                role="progressbar"
                aria-label="Progresso da deteção completa do terreno"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={detectionProgress.progressPct}
                className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-[#0B0F17] overflow-hidden"
              >
                <div
                  className={`h-full rounded-full bg-[#14532D] dark:bg-[#22C55E] transition-opacity ${progressWidthClass(
                    detectionProgress.progressPct
                  )}`}
                />
              </div>

              <p
                data-testid="unified-detection-active-detail"
                className="text-xs text-slate-600 dark:text-slate-300"
              >
                {detectionProgress.activeDetailPt}
              </p>

              <div className="divide-y divide-slate-200/80 dark:divide-[#263248]/80 text-[11px]">
                {detectionProgress.steps.map((step) => (
                  <div
                    key={step.id}
                    data-testid={`unified-detection-step-${step.id}`}
                    className="py-1.5 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {step.status === 'done' ? (
                        <Check
                          className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0"
                          aria-hidden="true"
                        />
                      ) : step.status === 'active' ? (
                        <RefreshCw
                          className="w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8] animate-spin shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <span className="w-3.5 font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0 text-center">
                          {step.stepNumber}.
                        </span>
                      )}
                      <span
                        className={`truncate ${
                          step.status === 'active'
                            ? 'font-semibold text-slate-900 dark:text-white'
                            : step.status === 'done'
                              ? 'text-slate-700 dark:text-slate-300'
                              : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {step.titlePt}
                      </span>
                    </div>
                    <span
                      className={`font-mono tabular-nums shrink-0 ${
                        step.status === 'done'
                          ? 'text-[#14532D] dark:text-[#4ADE80]'
                          : step.status === 'active'
                            ? 'text-[#0284C7] dark:text-[#38BDF8] font-semibold'
                            : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {step.status === 'done'
                        ? step.summaryPt || 'Concluído'
                        : step.status === 'active'
                          ? 'Em curso…'
                          : 'Pendente'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {cvCropError && (
          <p role="alert" className="text-xs font-semibold text-[#DC2626]">
            {cvCropError}
          </p>
        )}

        {cvStatusNotice?.parcelId === activeParcel.id && (
          <p
            role="status"
            aria-live="polite"
            data-testid="orthophoto-cv-status-notice"
            className="text-xs text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {cvStatusNotice.summary} · {cvStatusNotice.analyzedAtTime}
            </span>
          </p>
        )}
      </div>

      <div className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5">
        <div className="flex flex-col gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Interoperabilidade SIG / BUPi (RFC 7946)
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span>{activeVertexCount} vértices + anéis booleanos MultiPolygon</span>
              <span aria-hidden="true"> · </span>
              <span>QGIS / ArcGIS / PostGIS</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="export-legal-layers-geojson-btn"
              onClick={handleExportLegalLayersGeoJson}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#14532D]/35 dark:border-[#22C55E]/40 bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Layers
                className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E] shrink-0"
                aria-hidden="true"
              />
              <span>Exportar Camadas Legais</span>
            </button>
            <button
              type="button"
              onClick={handleExportParcelGeoJson}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download
                className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E] shrink-0"
                aria-hidden="true"
              />
              <span>Export GeoJSON</span>
            </button>
          </div>
        </div>

        {exportedGeoJsonNotice?.parcelId === activeParcel.id && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              Transferido: <span className="font-mono">{exportedGeoJsonNotice.filename}</span>
              {' · '}
              {exportedGeoJsonNotice.detailLabel} ({exportedGeoJsonNotice.exportedAtTime})
            </span>
          </p>
        )}
      </div>

      <div
        data-testid="biomass-and-anexo1-section"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-3 text-xs"
      >
        <div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Estimador de Biomassa Seca, Maquinaria &amp; Custo Justo
          </div>
          <p className="mt-0.5 font-mono tabular-nums text-slate-600 dark:text-slate-400">
            Carga ~{biomassEstimate.estimatedDryBiomassTons.toFixed(1)} t MS · Roçadora ~
            {biomassEstimate.brushcutterHours.toFixed(1)} h · Triturador ~
            {biomassEstimate.forestryMulcherHours.toFixed(1)} h
          </p>
          <p className="mt-0.5 text-slate-700 dark:text-slate-300 tabular-nums">
            {biomassEstimate.recommendedMachineryPt} · Intervalo justo:{' '}
            <strong className="font-mono">
              {biomassEstimate.estimatedFairCostMinEur} € –{' '}
              {biomassEstimate.estimatedFairCostMaxEur} €
            </strong>
          </p>
        </div>

        <div className="pt-2.5 border-t border-slate-200 dark:border-[#263248] space-y-2">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Verificador Anexo I (Despacho n.º 675/2026) · Mato &amp; Desramação
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="anexo1-soil"
                className="block text-[11px] text-slate-500 dark:text-slate-400"
              >
                Regime de Solo
              </label>
              <select
                id="anexo1-soil"
                value={anexoISoilRegime}
                onChange={(e) => setAnexoISoilRegime(e.target.value as AnexoISoilRegime)}
                className="mt-0.5 w-full min-h-[36px] px-2 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="IRRIGATED_HERBACEOUS">Regadio / Herbáceo (20 cm)</option>
                <option value="RAINFED_SCRUB">Sequeiro / Mato (50 cm)</option>
                <option value="FOREST_UNDERSTORY">Sub-bosque (50/100 cm)</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="anexo1-shrub-cm"
                className="block text-[11px] text-slate-500 dark:text-slate-400"
              >
                Altura Mato Medida (cm)
              </label>
              <input
                id="anexo1-shrub-cm"
                type="number"
                min={0}
                max={300}
                value={anexoIShrubCm}
                onChange={(e) => setAnexoIShrubCm(Number(e.target.value))}
                className="mt-0.5 w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono tabular-nums text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="anexo1-tree-m"
                className="block text-[11px] text-slate-500 dark:text-slate-400"
              >
                Altura Árvore (m)
              </label>
              <input
                id="anexo1-tree-m"
                type="number"
                step="0.5"
                min={1}
                max={40}
                value={anexoITreeHeightM}
                onChange={(e) => setAnexoITreeHeightM(Number(e.target.value))}
                className="mt-0.5 w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono tabular-nums text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label
                htmlFor="anexo1-branch-m"
                className="block text-[11px] text-slate-500 dark:text-slate-400"
              >
                1.º Ramo Acima Solo (m)
              </label>
              <input
                id="anexo1-branch-m"
                type="number"
                step="0.2"
                min={0}
                max={20}
                value={anexoIBranchHeightM}
                onChange={(e) => setAnexoIBranchHeightM(Number(e.target.value))}
                className="mt-0.5 w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono tabular-nums text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label
              htmlFor="anexo1-cover-pct"
              className="block text-[11px] text-slate-500 dark:text-slate-400 tabular-nums"
            >
              Percentagem de Cobertura Arbustiva Medida ({anexoICoverPct}% · Matriz Contínua Anexo I)
            </label>
            <input
              id="anexo1-cover-pct"
              type="range"
              min={0}
              max={100}
              value={anexoICoverPct}
              onChange={(e) => setAnexoICoverPct(Number(e.target.value))}
              className="w-full accent-[#14532D] dark:accent-[#22C55E]"
            />
          </div>
          <p
            data-testid="anexo1-continuous-matrix-verdict"
            className={`text-[11px] font-mono tabular-nums ${
              anexoIMatrixEval.compliant
                ? 'text-[#14532D] dark:text-[#4ADE80]'
                : 'text-[#DC2626] dark:text-rose-400 font-semibold'
            }`}
          >
            {anexoIMatrixEval.ruleSummaryPt}
          </p>
          <p
            className={`text-[11px] tabular-nums ${
              anexoIShrubEval.compliant && anexoIPruningEval.compliant
                ? 'text-[#14532D] dark:text-[#4ADE80]'
                : 'text-[#DC2626] dark:text-rose-400 font-semibold'
            }`}
          >
            {anexoIShrubEval.ruleSummaryPt} · {anexoIPruningEval.ruleExplanationPt}
          </p>
        </div>
      </div>

      <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => onNavigateTab('certify', 'certificate')}
          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold transition-colors whitespace-nowrap"
        >
          Certificar Limpeza SHA-256
        </button>
        <button
          type="button"
          onClick={() => onNavigateTab('certify', 'quotes')}
          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold transition-colors whitespace-nowrap"
        >
          Pedir 3 Orçamentos ({activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²)
        </button>
      </div>
      <button
        type="button"
        data-testid="open-field-walker-from-map-btn"
        onClick={onOpenWalkerModal}
        className="w-full min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
      >
        <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Abrir Bússola GPS de Estremas no Terreno</span>
      </button>
    </div>
  );
};
