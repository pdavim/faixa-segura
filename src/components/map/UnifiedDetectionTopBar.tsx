import React, { useRef, useState } from 'react';
import { Check, Layers, RefreshCw, Upload } from 'lucide-react';
import type { CvDetectionSensitivity, ParcelRecord } from '../../types/domain.ts';
import type { UnifiedDetectionProgressState } from '../../lib/unifiedParcelDetection.ts';

function progressWidthClass(pct: number): string {
  if (pct >= 90) return 'w-11/12';
  if (pct >= 70) return 'w-3/4';
  if (pct >= 40) return 'w-5/12';
  return 'w-1/5';
}

interface UnifiedDetectionTopBarProps {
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

export const UnifiedDetectionTopBar: React.FC<UnifiedDetectionTopBarProps> = ({
  activeParcel,
  isOnline,
  detectionProgress,
  onRunUnifiedDetection,
  onFuseCvIntoBoolean,
  cvStatusNotice,
  cvCropError,
  setCvCropError,
}) => {
  const croppedImageInputRef = useRef<HTMLInputElement | null>(null);
  const [cvSensitivity, setCvSensitivity] = useState<CvDetectionSensitivity>(
    activeParcel.cvAnalysis?.cvSensitivity ?? 'BALANCED'
  );
  const [autoFuseCv, setAutoFuseCv] = useState<boolean>(true);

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

  return (
    <section
      aria-label="Sensibilidade e controlos de deteção do terreno"
      data-testid="unified-detection-top-bar"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] px-4 py-3 space-y-2.5"
    >
      <input
        ref={croppedImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="Carregar imagem recortada da ortofoto"
        onChange={(ev) => void handleUploadCroppedOrthophotoFile(ev)}
        className="hidden"
      />

      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3 min-w-0 flex-1">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
            <label
              htmlFor="cv-sensitivity-select"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0"
            >
              Sensibilidade:
            </label>
            <select
              id="cv-sensitivity-select"
              aria-label="Sensibilidade de deteção na ortofoto"
              data-testid="cv-sensitivity-select"
              disabled={Boolean(detectionProgress?.running)}
              value={cvSensitivity}
              onChange={(e) => setCvSensitivity(e.target.value as CvDetectionSensitivity)}
              className="w-full sm:w-[290px] min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-medium text-slate-900 dark:text-white shrink-0 disabled:opacity-60"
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
            className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none min-w-0"
          >
            <input
              type="checkbox"
              data-testid="cv-autofuse-checkbox"
              disabled={Boolean(detectionProgress?.running)}
              checked={autoFuseCv}
              onChange={(e) => setAutoFuseCv(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-[#14532D] focus:ring-[#14532D] shrink-0"
            />
            <span className="leading-snug">
              Substituir placeholders e ajustar faixas 0–2–10–50 m
            </span>
          </label>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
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
            className="text-xs text-slate-600 dark:text-slate-300"
          >
            {detectionProgress.activeDetailPt}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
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
    </section>
  );
};
