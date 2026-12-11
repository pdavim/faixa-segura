import React, { useEffect, useRef, useState } from 'react';
import { Check, Layers, RefreshCw, Settings, Upload, X } from 'lucide-react';
import type { CvDetectionSensitivity, ParcelRecord } from '../../types/domain.ts';
import type { UnifiedDetectionProgressState } from '../../lib/unifiedParcelDetection.ts';
import { resolveCvSensitivityShortLabelPt } from '../../lib/mapHudState.ts';

function progressWidthClass(pct: number): string {
  if (pct >= 90) return 'w-11/12';
  if (pct >= 70) return 'w-3/4';
  if (pct >= 40) return 'w-5/12';
  return 'w-1/5';
}

export interface UnifiedDetectionControlsProps {
  activeParcel: ParcelRecord;
  isOnline: boolean;
  detectionProgress: UnifiedDetectionProgressState | null;
  onRunUnifiedDetection: (opts?: {
    croppedImageBase64?: string;
    cvSensitivity?: CvDetectionSensitivity;
    fuseIntoBoolean?: boolean;
  }) => Promise<void>;
  onFuseCvIntoBoolean: () => void;
  cvStatusNotice: { parcelId: string; summary: string; analyzedAtTime: string } | null;
  cvCropError: string | null;
  setCvCropError: React.Dispatch<React.SetStateAction<string | null>>;
}

interface MapAnalysisSettingsOverlayProps extends UnifiedDetectionControlsProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
}

export const MapAnalysisSettingsOverlay: React.FC<MapAnalysisSettingsOverlayProps> = ({
  activeParcel,
  isOnline,
  detectionProgress,
  onRunUnifiedDetection,
  onFuseCvIntoBoolean,
  cvStatusNotice,
  cvCropError,
  setCvCropError,
  isOpen,
  onToggleOpen,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const croppedImageInputRef = useRef<HTMLInputElement | null>(null);
  const [cvSensitivity, setCvSensitivity] = useState<CvDetectionSensitivity>(
    activeParcel.cvAnalysis?.cvSensitivity ?? 'BALANCED'
  );
  const [autoFuseCv, setAutoFuseCv] = useState<boolean>(true);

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

  const sensitivityShort = resolveCvSensitivityShortLabelPt(cvSensitivity);

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto select-none"
    >
      <input
        ref={croppedImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="Carregar imagem recortada da ortofoto"
        onChange={(ev) => void handleUploadCroppedOrthophotoFile(ev)}
        className="hidden"
      />

      {!isOpen && detectionProgress?.running && (
        <div
          role="status"
          aria-live="polite"
          data-testid="unified-detection-floating-progress"
          className="absolute left-0 bottom-[54px] w-[min(332px,100%)] z-[970] rounded-2xl bg-slate-950/92 backdrop-blur-md border border-[#22C55E]/50 shadow-xl px-3.5 py-2.5 text-xs text-slate-100 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold truncate flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 text-[#4ADE80] animate-spin shrink-0" aria-hidden="true" />
              <span>
                Fase {detectionProgress.activeStepNumber}/{detectionProgress.totalSteps} ·{' '}
                {detectionProgress.activeTitlePt}
              </span>
            </span>
            <span className="font-mono font-bold tabular-nums text-[#4ADE80] shrink-0">
              {detectionProgress.progressPct}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full bg-[#22C55E] ${progressWidthClass(
                detectionProgress.progressPct
              )}`}
            />
          </div>
        </div>
      )}

      {isOpen && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Configurações da análise e deteção do terreno"
          data-testid="map-analysis-settings-popover"
          className="absolute left-0 bottom-[54px] w-[min(348px,100%)] max-h-[296px] sm:max-h-[384px] z-[975] rounded-2xl bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border border-slate-300 dark:border-[#263248] shadow-xl flex flex-col overflow-hidden"
        >
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-[#263248] flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Configurações da Análise
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Sensibilidade: {sensitivityShort} · Ortofoto 25 cm
              </div>
            </div>
            <button
              type="button"
              data-testid="map-analysis-settings-close-btn"
              onClick={onClose}
              aria-label="Fechar configurações da análise"
              className="min-h-[34px] min-w-[34px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="p-3.5 overflow-y-auto space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="cv-sensitivity-select"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Sensibilidade da Deteção CV:
              </label>
              <select
                id="cv-sensitivity-select"
                aria-label="Sensibilidade de deteção na ortofoto"
                data-testid="cv-sensitivity-select"
                disabled={Boolean(detectionProgress?.running)}
                value={cvSensitivity}
                onChange={(e) => setCvSensitivity(e.target.value as CvDetectionSensitivity)}
                className="w-full min-h-[42px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-medium text-slate-900 dark:text-white disabled:opacity-60"
              >
                <option value="BALANCED">
                  Equilibrada (Telha Lusa, Cimento, Piscinas &amp; Anexos)
                </option>
                <option value="HIGH_RECALL">
                  Alta Sensibilidade (Casas Claras, Sombra &amp; Piscinas)
                </option>
                <option value="STRICT">Estrita (Anti-Ruído Solo Seco / Clareiras)</option>
              </select>
            </div>

            <label
              title="Substituir placeholders cadastrais e ajustar faixas 0–2–10–50 m às casas e piscinas reais detetadas"
              className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none rounded-xl p-2.5 bg-slate-50/80 dark:bg-[#0B0F17]/60 border border-slate-200 dark:border-[#263248]"
            >
              <input
                type="checkbox"
                data-testid="cv-autofuse-checkbox"
                disabled={Boolean(detectionProgress?.running)}
                checked={autoFuseCv}
                onChange={(e) => setAutoFuseCv(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#14532D] focus:ring-[#14532D] shrink-0"
              />
              <span className="leading-snug">
                Substituir placeholders e ajustar faixas 0–2–10–50 m
              </span>
            </label>

            <div className="grid grid-cols-1 gap-2">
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
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60"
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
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
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Layers className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" aria-hidden="true" />
                    <span>Fundir Anexos nas Faixas</span>
                  </button>
                )}
            </div>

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
                  className="text-[11px] text-slate-600 dark:text-slate-300"
                >
                  {detectionProgress.activeDetailPt}
                </p>

                <div className="space-y-1 text-[11px]">
                  {detectionProgress.steps.map((step) => (
                    <div
                      key={step.id}
                      data-testid={`unified-detection-step-${step.id}`}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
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
                          ? 'OK'
                          : step.status === 'active'
                            ? 'Em curso…'
                            : 'Pendente'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {cvCropError && (
              <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                {cvCropError}
              </p>
            )}

            {!detectionProgress?.running && cvStatusNotice?.parcelId === activeParcel.id && (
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
        </div>
      )}

      <button
        type="button"
        data-testid="map-analysis-settings-trigger-btn"
        aria-label="Configurações da análise do terreno"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={`Configurações da análise (${sensitivityShort})`}
        onClick={onToggleOpen}
        className={`min-h-[46px] min-w-[46px] rounded-2xl backdrop-blur-md border-2 shadow-lg flex items-center justify-center transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] ${
          isOpen || detectionProgress?.running
            ? 'bg-[#14532D] text-white border-[#FACC15] dark:bg-[#22C55E] dark:text-slate-950 dark:border-[#0B0F17]'
            : 'bg-white/95 dark:bg-[#161E2E]/95 text-[#14532D] dark:text-[#22C55E] border-[#14532D]/35 dark:border-[#22C55E]/45 hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15'
        }`}
      >
        <Settings
          className={`w-5 h-5 stroke-[2.25] ${detectionProgress?.running ? 'animate-spin' : ''}`}
          aria-hidden="true"
        />
      </button>
    </div>
  );
};

export const UnifiedDetectionTopBar = MapAnalysisSettingsOverlay;
