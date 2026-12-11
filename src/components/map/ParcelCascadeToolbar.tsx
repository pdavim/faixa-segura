import React, { useState } from 'react';
import type L from 'leaflet';
import {
  ArrowLeft,
  ChevronRight,
  Eraser,
  FileText,
  Layers,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  PenTool,
  PlusCircle,
  RotateCcw,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CadastralCascadeCandidate,
  CadastralPointResolutionResponse,
  LandClass,
  LatLon,
  MunicipalityInfo,
  ParcelRecord,
} from '../../types/domain.ts';
import type { MapTileStyle } from '../../lib/offlineTileCache.ts';
import { computePolygonMetrics3763 } from '../../lib/spatialEngine.ts';
import {
  parseBupiRggFile,
  parseMultiParcelBupiArchive,
  type MultiParcelArchiveParseResult,
} from '../../lib/bupiImporter.ts';
import { parseBupiFileOffThread } from '../../lib/spatialWorkerClient.ts';
import {
  buildLocalParcelRecord,
  extractCadernetaOffline,
} from '../../lib/offlineParcelBuilder.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';
import {
  resolveBaseMapStyleMetaPt,
  resolveMapToolModeMetaPt,
  type ParcelWorkspacePane,
} from '../../lib/mapHudState.ts';
import { SnapToParcelBottomSheet } from './SnapToParcelBottomSheet.tsx';
import type { MapToolMode } from './MapCanvasCore.tsx';

interface ParcelCascadeHeaderBarProps {
  activeParcel: ParcelRecord;
  mapToolMode: MapToolMode;
  baseMapStyle: MapTileStyle;
  terrain3dMode: boolean;
  workspacePane: ParcelWorkspacePane;
  onChangeWorkspacePane: (pane: ParcelWorkspacePane) => void;
  onOpenFieldCartographyModal?: () => void;
}

export const ParcelCascadeHeaderBar: React.FC<ParcelCascadeHeaderBarProps> = ({
  activeParcel,
  mapToolMode,
  baseMapStyle,
  terrain3dMode,
  workspacePane,
  onChangeWorkspacePane,
  onOpenFieldCartographyModal,
}) => {
  const modeMeta = resolveMapToolModeMetaPt(mapToolMode);
  const basemapMeta = resolveBaseMapStyleMetaPt(baseMapStyle, terrain3dMode);

  return (
    <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white text-balance">
          Raio-X Cartográfico EPSG:3763 · Despacho n.º 675/2026
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            {activeParcel.label}
          </span>
          <span aria-hidden="true">·</span>
          <span>{activeParcel.bupiRggId}</span>
          <span aria-hidden="true">·</span>
          <span>{activeParcel.matrixArticle}</span>
          {workspacePane === 'MAP' && (
            <>
              <span aria-hidden="true">·</span>
              <span>Modo: {modeMeta.labelPt}</span>
              <span aria-hidden="true">·</span>
              <span>Fundo: {basemapMeta.summaryPt}</span>
            </>
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
        {/* Desktop (>= 1024px): Clean 2-tab switcher between Mapa Cartográfico & Decomposição Legal (m²) */}
        <div
          role="tablist"
          aria-label="Vista do mapa ou decomposição legal da parcela"
          className="hidden lg:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspacePane === 'MAP'}
            data-testid="parcel-view-tab-map"
            onClick={() => onChangeWorkspacePane('MAP')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              workspacePane === 'MAP'
                ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 shadow-xs'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <MapIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Mapa Cartográfico</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspacePane === 'DECOMPOSITION'}
            data-testid="parcel-view-tab-decomposition"
            onClick={() => onChangeWorkspacePane('DECOMPOSITION')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              workspacePane === 'DECOMPOSITION'
                ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 shadow-xs'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Decomposição Legal (m²)</span>
          </button>
        </div>

        {/* Mobile & Tablet (< 1024px): Dedicated navigation button to switch to/from Legal Decomposition view */}
        <div className="flex lg:hidden items-center gap-2 w-full sm:w-auto">
          {workspacePane === 'MAP' ? (
            <button
              type="button"
              data-testid="mobile-open-decomposition-view-btn"
              onClick={() => onChangeWorkspacePane('DECOMPOSITION')}
              className="flex-1 sm:flex-initial min-h-[44px] px-3.5 py-2 rounded-xl border border-[#14532D]/40 dark:border-[#22C55E]/45 bg-[#14532D]/8 dark:bg-[#22C55E]/12 text-[#14532D] dark:text-[#4ADE80] text-xs font-semibold transition-colors inline-flex items-center justify-between sm:justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <span className="inline-flex items-center gap-1.5">
                <Layers className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Decomposição Legal (m²)</span>
              </span>
              <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              data-testid="mobile-back-to-map-btn"
              onClick={() => onChangeWorkspacePane('MAP')}
              className="flex-1 sm:flex-initial min-h-[44px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Voltar ao Mapa</span>
            </button>
          )}

          {workspacePane === 'MAP' && onOpenFieldCartographyModal && (
            <button
              type="button"
              data-testid="open-field-cartography-pwa-mobile-btn"
              onClick={onOpenFieldCartographyModal}
              className="min-h-[44px] px-3 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Campo PWA</span>
            </button>
          )}
        </div>

        {workspacePane === 'MAP' && onOpenFieldCartographyModal && (
          <button
            type="button"
            data-testid="open-field-cartography-pwa-btn"
            onClick={onOpenFieldCartographyModal}
            className="hidden lg:inline-flex min-h-[42px] px-3 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors items-center justify-center gap-1.5 whitespace-nowrap shrink-0 shadow-xs"
          >
            <Smartphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Cartografia Campo (PWA)</span>
          </button>
        )}
      </div>
    </div>
  );
};

interface ParcelCascadeToolbarProps {
  mapInstanceRef: React.MutableRefObject<L.Map | null>;
  activeParcel: ParcelRecord;
  municipalities: MunicipalityInfo[];
  mapToolMode: MapToolMode;
  onChangeMapToolMode: (mode: MapToolMode) => void;
  drawnVertices: LatLon[];
  setDrawnVertices: React.Dispatch<React.SetStateAction<LatLon[]>>;
  drawVertexActionMode: 'ADD_EDIT' | 'DELETE_VERTEX';
  setDrawVertexActionMode: React.Dispatch<React.SetStateAction<'ADD_EDIT' | 'DELETE_VERTEX'>>;
  onDeleteDrawnVertexAt: (index: number) => void;
  onClearAllDrawnVertices: () => void;
  drawError: string | null;
  setDrawError: React.Dispatch<React.SetStateAction<string | null>>;
  onCreateParcel: (newParcel: ParcelRecord) => void;
  onOpenWalkerModal: () => void;
  onOpenFieldCartographyModal?: () => void;
  snapResolution?: CadastralPointResolutionResponse | null;
  snapLoading?: boolean;
  snapSelectedCandidateIndex?: number;
  onSelectSnapCandidateIndex?: (index: number) => void;
  onTriggerSnapAtCenter?: (simulateRggConflict?: boolean) => void;
  onConfirmSnapOwnParcel?: (candidate: CadastralCascadeCandidate, customLabel: string) => void;
  onAssignSnapNeighborParcel?: (candidate: CadastralCascadeCandidate) => void;
  onDismissSnapSheet?: () => void;
  onOpenMultiParcelBatchModal?: (archiveResult: MultiParcelArchiveParseResult) => void;
}

export const ParcelCascadeToolbar: React.FC<ParcelCascadeToolbarProps> = ({
  mapInstanceRef,
  activeParcel,
  municipalities,
  mapToolMode,
  onChangeMapToolMode,
  drawnVertices,
  setDrawnVertices,
  drawVertexActionMode,
  setDrawVertexActionMode,
  onDeleteDrawnVertexAt,
  onClearAllDrawnVertices,
  drawError,
  setDrawError,
  onCreateParcel,
  onOpenWalkerModal,
  onOpenFieldCartographyModal,
  snapResolution = null,
  snapLoading = false,
  snapSelectedCandidateIndex = 0,
  onSelectSnapCandidateIndex,
  onTriggerSnapAtCenter,
  onConfirmSnapOwnParcel,
  onAssignSnapNeighborParcel,
  onDismissSnapSheet,
  onOpenMultiParcelBatchModal,
}) => {
  const [newParcelLabel, setNewParcelLabel] = useState('');
  const [newParcelDico, setNewParcelDico] = useState(activeParcel.dico);
  const [newParcelLandClass, setNewParcelLandClass] = useState<LandClass>('FOREST_SCRUB');
  const [newParcelEredes, setNewParcelEredes] = useState(true);
  const [savingParcel, setSavingParcel] = useState(false);

  const [cadernetaText, setCadernetaText] = useState('');
  const [extractingCaderneta, setExtractingCaderneta] = useState(false);
  const [uploadingBupi, setUploadingBupi] = useState(false);
  const [bupiUploadNotice, setBupiUploadNotice] = useState<string | null>(null);
  const [ocrUploading, setOcrUploading] = useState(false);
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);
  const [lookingUpCadastre, setLookingUpCadastre] = useState(false);
  const [cadastreLookupNotice, setCadastreLookupNotice] = useState<string | null>(null);

  const drawnMetrics = computePolygonMetrics3763(drawnVertices);

  const handleUploadBupiRggFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingBupi(true);
    setBupiUploadNotice(null);
    setDrawError(null);
    try {
      const buf = await file.arrayBuffer();
      const rawBytes = new Uint8Array(buf);

      // FS3-032 & FS3-016: Check if archive contains multiple parcels for batch import
      if (onOpenMultiParcelBatchModal) {
        try {
          const multiArchive = parseMultiParcelBupiArchive({
            fileName: file.name,
            bytes: rawBytes,
          });
          if (multiArchive.parcels.length > 1) {
            onOpenMultiParcelBatchModal(multiArchive);
            return;
          }
        } catch {
          // Fall through to single-parcel parser
        }
      }

      let parsed;
      try {
        parsed = await parseBupiFileOffThread({
          fileName: file.name,
          bytes: rawBytes,
        });
      } catch {
        parsed = await parseBupiRggFile({
          fileName: file.name,
          bytes: rawBytes,
        });
      }
      setDrawnVertices(parsed.verticesWgs84);
      setNewParcelLabel(
        parsed.bupiRggCode
          ? `Prédio BUPi ${parsed.bupiRggCode}`
          : `Polígono BUPi (${file.name.replace(/\.[^.]+$/, '')})`
      );
      onChangeMapToolMode('DRAW');
      if (parsed.verticesWgs84[0]) {
        mapInstanceRef.current?.panTo([parsed.verticesWgs84[0].lat, parsed.verticesWgs84[0].lon]);
      }
      const partCount = parsed.multiPolygonRingsWgs84?.length ?? 1;
      setBupiUploadNotice(
        `Importado ${parsed.sourceFormat} (${parsed.detectedCrs} -> WGS84) com ${parsed.verticesWgs84.length} vértices${partCount > 1 ? ` (${partCount} polígonos)` : ''}.`
      );
    } catch (err) {
      setDrawError(err instanceof Error ? err.message : 'Ficheiro BUPi RGG / DXF inválido.');
    } finally {
      setUploadingBupi(false);
    }
  };

  const handleUploadCadernetaOcrFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOcrUploading(true);
    setOcrNotice(null);
    setDrawError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Falha ao ler ficheiro da Caderneta.'));
        reader.readAsDataURL(file);
      });

      const resp = await authFetch('/api/v1/ai/caderneta-ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileBase64: dataUrl }),
      });
      const payload = (await resp.json()) as {
        suggestedLabel?: string;
        dico?: string;
        matrixArticle?: string;
        hasProtectedOaks?: boolean;
        vertices?: LatLon[];
        error?: string;
      };
      if (!resp.ok || !payload.suggestedLabel || !payload.vertices) {
        setDrawError(payload.error || 'Não foi possível extrair a Caderneta Predial por OCR.');
        return;
      }

      const created = buildLocalParcelRecord({
        label: payload.suggestedLabel,
        dico: payload.dico || activeParcel.dico,
        matrixArticle: payload.matrixArticle || 'Art.º OCR',
        hasProtectedOaks: Boolean(payload.hasProtectedOaks),
        vertices: payload.vertices,
        landClass: 'FOREST_SCRUB',
        hasEredesLine: true,
        municipalities,
      });
      onCreateParcel(created);
      setOcrNotice(`Caderneta extraída com sucesso: ${payload.suggestedLabel}.`);
      onChangeMapToolMode('INSPECT');
    } catch {
      setDrawError('Serviço OCR indisponível neste momento. Cole o texto da Caderneta abaixo.');
    } finally {
      setOcrUploading(false);
    }
  };

  const handleLookupOfficialDgtCadastre = async () => {
    setLookingUpCadastre(true);
    setCadastreLookupNotice(null);
    setDrawError(null);
    try {
      const center = mapInstanceRef.current?.getCenter();
      const targetPoint: LatLon = center
        ? { lat: Number(center.lat.toFixed(6)), lon: Number(center.lng.toFixed(6)) }
        : activeParcel.spatial.centroidWgs84;

      const bundleResp = await authFetch('/api/v1/geo/dgt-click-inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetPoint }),
      });

      if (bundleResp.ok) {
        const bundleData = (await bundleResp.json()) as {
          found?: boolean;
          match?: {
            cadastralReference: string;
            areaM2: number;
            vertices: LatLon[];
            sourceLabel: string;
          } | null;
          bundle?: {
            recommendedLandClass?: LandClass;
            caopAdmin?: { dico?: string };
            summaryPt?: string;
          };
        };
        if (bundleData.bundle?.recommendedLandClass) {
          setNewParcelLandClass(bundleData.bundle.recommendedLandClass);
        }
        if (
          bundleData.bundle?.caopAdmin?.dico &&
          municipalities.some((m) => m.dico === bundleData.bundle?.caopAdmin?.dico)
        ) {
          setNewParcelDico(bundleData.bundle.caopAdmin.dico);
        }
        if (
          bundleData.found &&
          bundleData.match &&
          Array.isArray(bundleData.match.vertices) &&
          bundleData.match.vertices.length >= 3
        ) {
          setDrawnVertices(bundleData.match.vertices);
          setNewParcelLabel(`Prédio DGT ${bundleData.match.cadastralReference}`);
          onChangeMapToolMode('DRAW');
          setCadastreLookupNotice(
            bundleData.bundle?.summaryPt ||
              `Polígono oficial ${bundleData.match.cadastralReference} (${bundleData.match.areaM2.toFixed(0)} m²) carregado para validação.`
          );
          return;
        }
        if (bundleData.bundle?.summaryPt) {
          setCadastreLookupNotice(bundleData.bundle.summaryPt);
          return;
        }
      }

      const resp = await authFetch('/api/spatial/official-cadastre', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetPoint }),
      });
      if (!resp.ok) {
        setCadastreLookupNotice('Serviço OGC da DGT temporariamente indisponível.');
        return;
      }
      const data = (await resp.json()) as {
        found?: boolean;
        match?: {
          cadastralReference: string;
          areaM2: number;
          vertices: LatLon[];
          sourceLabel: string;
        } | null;
        fallbackNotePt?: string;
      };
      if (data.found && data.match && Array.isArray(data.match.vertices) && data.match.vertices.length >= 3) {
        setDrawnVertices(data.match.vertices);
        setNewParcelLabel(`Prédio DGT ${data.match.cadastralReference}`);
        onChangeMapToolMode('DRAW');
        setCadastreLookupNotice(
          `Polígono oficial ${data.match.cadastralReference} (${data.match.areaM2.toFixed(0)} m²) carregado para validação.`
        );
      } else {
        setCadastreLookupNotice(
          data.fallbackNotePt ||
            'Sem geometria cadastral oficial publicada pela DGT neste ponto (concelho sem cadastro geométrico aberto).'
        );
      }
    } catch {
      setCadastreLookupNotice('Sem ligação ao endpoint de cadastro oficial DGT.');
    } finally {
      setLookingUpCadastre(false);
    }
  };

  const handleSaveDrawnParcel = async (e: React.FormEvent) => {
    e.preventDefault();
    setDrawError(null);
    if (!newParcelLabel.trim()) {
      setDrawError('Indique um nome identificador para o terreno (ex.: Pinhal Avô Mafra).');
      return;
    }
    if (drawnVertices.length < 3) {
      setDrawError('Toque em pelo menos 3 cantos no mapa para fechar o polígono do lote.');
      return;
    }

    setSavingParcel(true);
    try {
      let createdParcel: ParcelRecord | null = null;
      const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isBrowserOnline) {
        try {
          const res = await authFetch('/api/parcels', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              label: newParcelLabel.trim(),
              dico: newParcelDico,
              vertices: drawnVertices,
              landClass: newParcelLandClass,
              hasEredesLine: newParcelEredes,
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            setDrawError(data.error || 'Erro ao guardar terreno.');
            return;
          }
          createdParcel = data as ParcelRecord;
        } catch {
          // Network unreachable — fall back to deterministic client-side EPSG:3763 engine
        }
      }

      if (!createdParcel) {
        createdParcel = buildLocalParcelRecord({
          label: newParcelLabel.trim(),
          dico: newParcelDico,
          vertices: drawnVertices,
          landClass: newParcelLandClass,
          hasEredesLine: newParcelEredes,
          municipalities,
        });
      }

      onCreateParcel(createdParcel);
      setDrawnVertices([]);
      setNewParcelLabel('');
      onChangeMapToolMode('INSPECT');
    } finally {
      setSavingParcel(false);
    }
  };

  const handleExtractCaderneta = async (sampleText?: string) => {
    const rawText = (sampleText ?? cadernetaText).trim();
    if (!rawText) {
      setDrawError('Cole os dados da Caderneta Predial ou carregue um exemplo oficial.');
      return;
    }
    setDrawError(null);
    setExtractingCaderneta(true);
    try {
      let createdParcel: ParcelRecord | null = null;
      const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isBrowserOnline) {
        try {
          const res = await authFetch('/api/ai/caderneta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rawText }),
          });
          if (res.ok) {
            const extracted = await res.json();
            const createRes = await authFetch('/api/parcels', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                label: extracted.suggestedLabel,
                dico: extracted.dico,
                matrixArticle: extracted.matrixArticle,
                hasProtectedOaks: extracted.hasProtectedOaks,
                vertices: extracted.vertices,
                landClass: 'FOREST_SCRUB',
                hasEredesLine: true,
              }),
            });
            if (createRes.ok) {
              createdParcel = (await createRes.json()) as ParcelRecord;
            }
          }
        } catch {
          // Network unreachable — fall back to offline Caderneta parser + EPSG:3763 engine
        }
      }

      if (!createdParcel) {
        const offlineExtracted = extractCadernetaOffline(rawText, municipalities);
        createdParcel = buildLocalParcelRecord({
          label: offlineExtracted.suggestedLabel,
          dico: offlineExtracted.dico,
          matrixArticle: offlineExtracted.matrixArticle,
          hasProtectedOaks: offlineExtracted.hasProtectedOaks,
          vertices: offlineExtracted.vertices,
          landClass: 'FOREST_SCRUB',
          hasEredesLine: true,
          municipalities,
        });
      }

      onCreateParcel(createdParcel);
      setCadernetaText('');
      onChangeMapToolMode('INSPECT');
    } finally {
      setExtractingCaderneta(false);
    }
  };

  if (mapToolMode === 'DRAW') {
    return (
      <form
        onSubmit={(e) => void handleSaveDrawnParcel(e)}
        className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Desenhar Novo Polígono no Mapa
          </h2>
          <button
            type="button"
            data-testid="map-draw-clear-all-btn"
            disabled={drawnVertices.length === 0}
            onClick={onClearAllDrawnVertices}
            className="min-h-[38px] px-3 py-1 rounded-xl border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Apagar Todos ({drawnVertices.length})
          </button>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Toque em 3 ou mais vértices sobre a ortofoto para calcular imediatamente as coroas legais
          em EPSG:3763, ou importe o ficheiro oficial RGG do portal BUPi.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <label className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#14532D]/40 dark:border-[#22C55E]/40 bg-[#14532D]/5 dark:bg-[#22C55E]/10 text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0">
            <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {uploadingBupi
                ? 'A converter CRS -> WGS84...'
                : 'Importar BUPi / CAD (.geojson/.kml/.shp/.zip/.kmz/.dxf)'}
            </span>
            <input
              type="file"
              accept=".geojson,.json,.kml,.gml,.shp,.zip,.kmz,.dxf"
              onChange={(ev) => void handleUploadBupiRggFile(ev)}
              className="sr-only"
            />
          </label>
          <button
            type="button"
            onClick={onOpenWalkerModal}
            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Bússola GPS no Terreno</span>
          </button>
          {onOpenFieldCartographyModal && (
            <button
              type="button"
              onClick={onOpenFieldCartographyModal}
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#14532D]/40 dark:border-[#22C55E]/40 bg-[#14532D]/5 dark:bg-[#22C55E]/10 text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Smartphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Cartografia Campo (PWA)</span>
            </button>
          )}
        </div>
        {bupiUploadNotice && (
          <p role="status" className="text-xs font-medium text-[#16A34A]">
            {bupiUploadNotice}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Modo de edição de vértices no mapa principal"
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
          >
            <button
              type="button"
              data-testid="map-draw-mode-add"
              onClick={() => setDrawVertexActionMode('ADD_EDIT')}
              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                drawVertexActionMode === 'ADD_EDIT'
                  ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              <PenTool className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Adicionar / Mover</span>
            </button>
            <button
              type="button"
              data-testid="map-draw-mode-delete"
              disabled={drawnVertices.length === 0}
              onClick={() =>
                setDrawVertexActionMode((prev) =>
                  prev === 'DELETE_VERTEX' ? 'ADD_EDIT' : 'DELETE_VERTEX'
                )
              }
              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-45 ${
                drawVertexActionMode === 'DELETE_VERTEX'
                  ? 'bg-[#DC2626] text-white'
                  : 'text-[#DC2626] dark:text-rose-400'
              }`}
            >
              <Eraser className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Apagar Vértice</span>
            </button>
          </div>

          <button
            type="button"
            disabled={drawnVertices.length === 0}
            onClick={() => onDeleteDrawnVertexAt(drawnVertices.length - 1)}
            className="min-h-[36px] px-2.5 py-1 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Anular Último
          </button>
        </div>

        <div className="rounded-xl p-3 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2.5">
          <div className="text-xs font-mono tabular-nums flex items-center justify-between">
            <span>Vértices marcados: {drawnVertices.length}</span>
            <span>Área EPSG:3763: {drawnMetrics.areaM2.toLocaleString('pt-PT')} m²</span>
          </div>

          {drawnVertices.length > 0 && (
            <div
              data-testid="map-draw-vertex-list"
              className="max-h-[120px] overflow-y-auto pt-2 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center gap-1.5"
            >
              {drawnVertices.map((pt, idx) => (
                <div
                  key={`${idx}-${pt.lat}-${pt.lon}`}
                  className="inline-flex items-center rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-xs"
                >
                  <button
                    type="button"
                    onClick={() => mapInstanceRef.current?.panTo([pt.lat, pt.lon])}
                    className="min-h-[32px] px-2 py-1 font-mono tabular-nums inline-flex items-center gap-1 whitespace-nowrap text-slate-800 dark:text-slate-200"
                  >
                    <span className="font-bold text-[#14532D] dark:text-[#4ADE80]">V{idx + 1}</span>
                    <span>
                      {pt.lat.toFixed(5)}, {pt.lon.toFixed(5)}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid={`map-draw-delete-vertex-${idx}`}
                    aria-label={`Apagar vértice V${idx + 1}`}
                    onClick={() => onDeleteDrawnVertexAt(idx)}
                    className="min-h-[32px] min-w-[28px] px-1.5 border-l border-slate-200 dark:border-[#263248] text-slate-500 hover:text-[#DC2626] dark:text-slate-400 dark:hover:text-rose-400 inline-flex items-center justify-center transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <label
            htmlFor="draw-parcel-label"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Nome Identificador do Terreno
          </label>
          <input
            id="draw-parcel-label"
            type="text"
            value={newParcelLabel}
            onChange={(e) => setNewParcelLabel(e.target.value)}
            placeholder="Ex.: Pinhal da Encosta · Mafra"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="draw-dico"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Município (DICO)
            </label>
            <select
              id="draw-dico"
              value={newParcelDico}
              onChange={(e) => setNewParcelDico(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
            >
              {municipalities.map((m) => (
                <option key={m.dico} value={m.dico}>
                  {m.name} ({m.district})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="draw-cos"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Ocupação COS (DGT)
            </label>
            <select
              id="draw-cos"
              value={newParcelLandClass}
              onChange={(e) => setNewParcelLandClass(e.target.value as LandClass)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
            >
              <option value="FOREST_SCRUB">Florestal / Mato (50 m)</option>
              <option value="AGRICULTURE">Agrícola / Pomar (10 m)</option>
            </select>
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 min-h-[40px] cursor-pointer">
          <input
            type="checkbox"
            checked={newParcelEredes}
            onChange={(e) => setNewParcelEredes(e.target.checked)}
            className="w-4 h-4 rounded accent-[#14532D]"
          />
          Atravessado por linha aérea MT/AT da E-REDES (subtrair faixa de servidão)
        </label>

        {drawError && (
          <p role="alert" className="text-xs font-semibold text-[#DC2626]">
            {drawError}
          </p>
        )}

        <button
          type="submit"
          disabled={savingParcel}
          className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
        >
          <PlusCircle className="w-4 h-4" aria-hidden="true" />
          {savingParcel ? 'A calcular faixas EPSG:3763...' : 'Calcular Faixas e Guardar Terreno'}
        </button>
      </form>
    );
  }

  if (mapToolMode === 'CADERNETA') {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Importar Caderneta Predial Rústica / Urbana (RGPD Privado)
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Extraia automaticamente Concelho, Artigo Matricial, Secção e alertas de
          Sobreiros/Azinheiras a partir do texto da Caderneta das Finanças.
        </p>

        <label htmlFor="caderneta-textarea" className="sr-only">
          Texto da Caderneta Predial
        </label>
        <textarea
          id="caderneta-textarea"
          rows={4}
          value={cadernetaText}
          onChange={(e) => setCadernetaText(e.target.value)}
          placeholder="Ex.: Prédio Rústico sito em Figueiró dos Vinhos, Artigo Matricial 318, Secção H, composto por pinhal e 3 sobreiros adultos..."
          className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
        />

        {drawError && (
          <p role="alert" className="text-xs font-semibold text-[#DC2626]">
            {drawError}
          </p>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={() =>
              void handleExtractCaderneta(
                'AUTORIDADE TRIBUTÁRIA - CADERNETA PREDIAL RÚSTICA. Concelho: Mafra. Artigo Matricial: 412 Secção: M. Confrontações Norte: Caminho Público. Cultura: Mato, Pinhal e 4 Sobreiros.'
              )
            }
            className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Testar c/ Caderneta Exemplo (Mafra)
          </button>
          <button
            type="button"
            disabled={extractingCaderneta}
            onClick={() => void handleExtractCaderneta()}
            className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 text-xs font-semibold whitespace-nowrap"
          >
            {extractingCaderneta ? 'A extrair...' : 'Extrair e Posicionar Lote'}
          </button>
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-[#14532D]/40 dark:border-[#22C55E]/40 bg-[#14532D]/5 dark:bg-[#22C55E]/10 text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0">
              <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {ocrUploading ? 'A ler Caderneta (OCR)...' : 'Foto / PDF Caderneta (OCR Gemini)'}
              </span>
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(ev) => void handleUploadCadernetaOcrFile(ev)}
                className="sr-only"
              />
            </label>
            <label className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0">
              <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Importar BUPi / eBUPi (.kml/.shp/.zip/.kmz/.dxf)</span>
              <input
                type="file"
                accept=".geojson,.json,.kml,.gml,.shp,.zip,.kmz,.dxf"
                onChange={(ev) => void handleUploadBupiRggFile(ev)}
                className="sr-only"
              />
            </label>
          </div>
          {ocrNotice && (
            <p role="status" className="text-xs font-medium text-[#16A34A]">
              {ocrNotice}
            </p>
          )}
          <button
            type="button"
            data-testid="lookup-dgt-cadastre-btn"
            disabled={lookingUpCadastre}
            onClick={() => void handleLookupOfficialDgtCadastre()}
            className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <LocateFixed className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {lookingUpCadastre
                ? 'A consultar OGC API DGT...'
                : 'Consultar Cadastro Oficial DGT no Centro do Mapa'}
            </span>
          </button>
          {cadastreLookupNotice && (
            <p
              role="status"
              data-testid="dgt-cadastre-lookup-notice"
              className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
            >
              {cadastreLookupNotice}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (mapToolMode === 'SNAP_1CLICK') {
    return (
      <div className="space-y-4">
        <div
          data-testid="snap-1click-guide-card"
          className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-3"
        >
          <div className="space-y-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Cascata Predial 3 Níveis · Seleção num Toque
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                Toque em qualquer ponto do mapa para resolver automaticamente a estrema oficial:
                1A Cadastro DGT · 1B RGG BUPi deduplicado · 1C Parcelário IFAP iSIP (faixa agrícola 10 m).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="snap-resolve-center-btn"
                disabled={snapLoading}
                onClick={() => onTriggerSnapAtCenter?.(false)}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <LocateFixed className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{snapLoading ? 'A resolver cascata...' : 'Resolver Ponto Central'}</span>
              </button>

              <button
                type="button"
                data-testid="snap-test-rgg-conflict-btn"
                disabled={snapLoading}
                onClick={() => onTriggerSnapAtCenter?.(true)}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <span>Desambiguar Sobreposição RGG</span>
              </button>

              <label className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap">
                <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Importar Lote eBUPi (.kmz/.zip/.dxf)</span>
                <input
                  type="file"
                  data-testid="multi-parcel-file-input"
                  accept=".geojson,.json,.kml,.gml,.shp,.zip,.kmz,.dxf"
                  onChange={(ev) => void handleUploadBupiRggFile(ev)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {drawError && (
            <p role="alert" className="text-xs font-semibold text-[#DC2626]">
              {drawError}
            </p>
          )}
          {bupiUploadNotice && (
            <p role="status" className="text-xs font-medium text-[#16A34A]">
              {bupiUploadNotice}
            </p>
          )}
        </div>

        <SnapToParcelBottomSheet
          resolution={snapResolution}
          loading={snapLoading}
          selectedCandidateIndex={snapSelectedCandidateIndex}
          onSelectCandidateIndex={(idx) => onSelectSnapCandidateIndex?.(idx)}
          onConfirmOwnParcel={(cand, customLabel) =>
            onConfirmSnapOwnParcel?.(cand, customLabel)
          }
          onAssignNeighborParcel={(cand) => onAssignSnapNeighborParcel?.(cand)}
          onDismiss={() => onDismissSnapSheet?.()}
        />
      </div>
    );
  }

  return null;
};

