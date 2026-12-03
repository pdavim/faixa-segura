import React, { useId, useState } from 'react';
import { Download } from 'lucide-react';
import type { PhotoEvidence } from '../types/domain.ts';

interface BeforeAfterCurtainSliderProps {
  parcelLabel: string;
  municipality: string;
  cleanedAreaM2: number;
  beforePhoto?: PhotoEvidence;
  afterPhoto?: PhotoEvidence;
  shortCode?: string;
}

export const BeforeAfterCurtainSlider: React.FC<BeforeAfterCurtainSliderProps> = ({
  parcelLabel,
  municipality,
  cleanedAreaM2,
  beforePhoto,
  afterPhoto,
  shortCode,
}) => {
  const [splitPct, setSplitPct] = useState<number>(52);
  const clipId = useId().replace(/:/g, '');

  const exportComparisonReport = () => {
    const payload = {
      platform: 'FaixaSegura — Comparativo Forense Pré/Pós Intervenção SGIFR',
      parcelLabel,
      municipality,
      cleanedAreaM2: Math.round(cleanedAreaM2),
      certificateShortCode: shortCode ?? 'EM-PREPARACAO',
      before: beforePhoto ?? null,
      after: afterPhoto ?? null,
      exportedAtIso: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `comparativo-fgc-${(shortCode || parcelLabel).replace(/[^a-zA-Z0-9_-]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      data-testid="before-after-curtain-slider"
      className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-white dark:bg-[#161E2E] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Prova Visual Comparativa · Antes vs. Depois da Gestão de Combustível
          </p>
          <h3 className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white tabular-nums">
            Cortina de Verificação da Faixa 0–50 m ({Math.round(cleanedAreaM2).toLocaleString('pt-PT')} m²)
          </h3>
        </div>
        <button
          type="button"
          onClick={exportComparisonReport}
          className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-[#263248] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Exportar Ficha Comparativa</span>
        </button>
      </div>

      <div className="relative mt-4 h-52 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-[#263248] select-none">
        <svg
          viewBox="0 0 800 260"
          preserveAspectRatio="xMidYMid slice"
          className="h-full w-full block"
          role="img"
          aria-label={`Comparação visual antes e depois da intervenção em ${parcelLabel}`}
        >
          <defs>
            <linearGradient id={`${clipId}-after`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#052e16" />
              <stop offset="55%" stopColor="#14532d" />
              <stop offset="100%" stopColor="#292524" />
            </linearGradient>
            <linearGradient id={`${clipId}-before`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#451a03" />
              <stop offset="55%" stopColor="#7c2d12" />
              <stop offset="100%" stopColor="#1c1917" />
            </linearGradient>
            <clipPath id={`${clipId}-left`}>
              <rect x={0} y={0} width={Math.round((splitPct / 100) * 800)} height={260} />
            </clipPath>
          </defs>

          {/* Base Layer: AFTER */}
          <rect x={0} y={0} width={800} height={260} fill={`url(#${clipId}-after)`} />
          {afterPhoto?.previewDataUrl && (
            <image
              href={afterPhoto.previewDataUrl}
              x={0}
              y={0}
              width={800}
              height={260}
              preserveAspectRatio="xMidYMid slice"
            />
          )}

          {/* Clipped Layer: BEFORE */}
          <g clipPath={`url(#${clipId}-left)`}>
            <rect x={0} y={0} width={800} height={260} fill={`url(#${clipId}-before)`} />
            {beforePhoto?.previewDataUrl && (
              <image
                href={beforePhoto.previewDataUrl}
                x={0}
                y={0}
                width={800}
                height={260}
                preserveAspectRatio="xMidYMid slice"
              />
            )}
          </g>

          {/* Curtain Handle Line */}
          <line
            x1={Math.round((splitPct / 100) * 800)}
            y1={0}
            x2={Math.round((splitPct / 100) * 800)}
            y2={260}
            stroke="#FFFFFF"
            strokeWidth={3}
          />
          <circle
            cx={Math.round((splitPct / 100) * 800)}
            cy={130}
            r={12}
            fill="#14532D"
            stroke="#FFFFFF"
            strokeWidth={2.5}
          />
        </svg>

        {/* Responsive HTML Overlays (never clipped by SVG aspect ratio) */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5 text-[11px] font-bold">
          <span className="rounded-md bg-black/65 px-2 py-0.5 text-amber-200 truncate max-w-[46%]">
            ANTES · Pré-Intervenção
          </span>
          <span className="rounded-md bg-black/65 px-2 py-0.5 text-emerald-200 truncate max-w-[46%] text-right">
            DEPOIS · Faixa Limpa
          </span>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 grid grid-cols-2 gap-3 bg-black/65 px-3 py-2 text-[11px] leading-snug">
          <p className="text-amber-100 line-clamp-2">
            {beforePhoto?.aiNotes || 'Mato contínuo seco e manta morta junto à fachada antes da limpeza.'}
          </p>
          <p className="text-emerald-100 text-right line-clamp-2">
            {afterPhoto?.aiNotes || 'Solo mineral limpo junto à alvenaria e descontinuidade horizontal validada.'}
          </p>
        </div>
      </div>

      <div className="mt-3">
        <label
          htmlFor="before-after-curtain-range"
          className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400"
        >
          <span>Arraste a cortina para comparar Antes vs. Depois</span>
          <span className="font-mono tabular-nums">{splitPct}% Antes · {100 - splitPct}% Depois</span>
        </label>
        <input
          id="before-after-curtain-range"
          type="range"
          min={5}
          max={95}
          value={splitPct}
          onChange={(e) => setSplitPct(Number(e.target.value))}
          className="mt-1.5 w-full accent-[#14532D]"
        />
      </div>
    </div>
  );
};
