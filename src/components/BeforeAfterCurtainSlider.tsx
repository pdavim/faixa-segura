import React, { useId, useState } from 'react';
import { Download, Eye } from 'lucide-react';
import type {
  PhotoEvidence,
  PhotogrammetricBeforeAfterVerification,
} from '../types/domain.ts';

export type LockedPhotoAspectMode = 'PORTRAIT_3_4' | 'LANDSCAPE_4_3';

/**
 * Parses JPEG APP1 (`0xFFE1` `Exif\0\0`) TIFF header (`II` little-endian or `MM` big-endian)
 * to extract EXIF Orientation tag `0x0112` (`1..8`, defaulting to `1` when absent) (`FS2-024`).
 */
export function readJpegExifOrientationTag(bytes: Uint8Array): number {
  if (bytes.byteLength < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return 1;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (offset + 2 > bytes.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > bytes.byteLength) break;

    // APP1 marker (0xFFE1) starting with "Exif\0\0"
    if (
      marker === 0xe1 &&
      segLen >= 16 &&
      bytes[offset + 2] === 0x45 &&
      bytes[offset + 3] === 0x78 &&
      bytes[offset + 4] === 0x69 &&
      bytes[offset + 5] === 0x66 &&
      bytes[offset + 6] === 0x00 &&
      bytes[offset + 7] === 0x00
    ) {
      const tiffStart = offset + 8;
      const isLE = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
      const isBE = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
      if (!isLE && !isBE) return 1;
      if (view.getUint16(tiffStart + 2, isLE) !== 42) return 1;

      const ifdRelOffset = view.getUint32(tiffStart + 4, isLE);
      const ifdPos = tiffStart + ifdRelOffset;
      if (ifdPos + 2 > bytes.byteLength) return 1;

      const entryCount = view.getUint16(ifdPos, isLE);
      for (let i = 0; i < entryCount; i++) {
        const entryBase = ifdPos + 2 + i * 12;
        if (entryBase + 12 > bytes.byteLength) break;
        const tag = view.getUint16(entryBase, isLE);
        if (tag === 0x0112) {
          const val = view.getUint16(entryBase + 8, isLE);
          return val >= 1 && val <= 8 ? val : 1;
        }
      }
      return 1;
    }

    offset += segLen;
  }

  return 1;
}

/**
 * Resolves the canonical aspect-ratio lock (`PORTRAIT_3_4` vs `LANDSCAPE_4_3`) accounting for
 * 90°/270° rotated smartphone EXIF orientations (`5, 6, 7, 8`) (`FS2-024`).
 */
export function resolvePhotoOrientationLock(params: {
  width: number;
  height: number;
  exifOrientation?: number;
}): {
  mode: LockedPhotoAspectMode;
  effectiveWidth: number;
  effectiveHeight: number;
  aspectRatioLabel: '3:4' | '4:3';
} {
  const orient = params.exifOrientation ?? 1;
  const swapped = orient >= 5 && orient <= 8;
  const effectiveWidth = Math.max(1, swapped ? params.height : params.width);
  const effectiveHeight = Math.max(1, swapped ? params.width : params.height);
  const isPortrait = effectiveHeight > effectiveWidth;

  return {
    mode: isPortrait ? 'PORTRAIT_3_4' : 'LANDSCAPE_4_3',
    effectiveWidth,
    effectiveHeight,
    aspectRatioLabel: isPortrait ? '3:4' : '4:3',
  };
}

interface BeforeAfterCurtainSliderProps {
  parcelLabel: string;
  municipality: string;
  cleanedAreaM2: number;
  beforePhoto?: PhotoEvidence;
  afterPhoto?: PhotoEvidence;
  photogrammetricVerification?: PhotogrammetricBeforeAfterVerification;
  shortCode?: string;
  orientationLock?: LockedPhotoAspectMode;
  defaultGhostOverlay?: boolean;
}

export const BeforeAfterCurtainSlider: React.FC<BeforeAfterCurtainSliderProps> = ({
  parcelLabel,
  municipality,
  cleanedAreaM2,
  beforePhoto,
  afterPhoto,
  photogrammetricVerification,
  shortCode,
  orientationLock = 'LANDSCAPE_4_3',
  defaultGhostOverlay = false,
}) => {
  const [splitPct, setSplitPct] = useState<number>(52);
  const [ghostOverlayEnabled, setGhostOverlayEnabled] = useState<boolean>(defaultGhostOverlay);
  const clipId = useId().replace(/:/g, '');
  const activePhotogrammetry =
    photogrammetricVerification ?? afterPhoto?.photogrammetricVerification;

  const isPortrait = orientationLock === 'PORTRAIT_3_4';
  const vbWidth = isPortrait ? 600 : 800;
  const vbHeight = isPortrait ? 480 : 300;
  const splitX = Math.round((splitPct / 100) * vbWidth);

  const exportComparisonReport = () => {
    const payload = {
      platform: 'FaixaSegura — Comparativo Forense Pré/Pós Intervenção SGIFR',
      parcelLabel,
      municipality,
      cleanedAreaM2: Math.round(cleanedAreaM2),
      orientationLock,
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
      data-orientation-lock={orientationLock}
      className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-white dark:bg-[#161E2E] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Prova Visual Comparativa · Antes vs. Depois · Enquadramento bloqueado{' '}
            {isPortrait ? '3:4 Vertical' : '4:3 Horizontal'}
          </p>
          <h3 className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white tabular-nums">
            Cortina de Verificação da Faixa 0–50 m ({Math.round(cleanedAreaM2).toLocaleString('pt-PT')} m²)
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="curtain-ghost-overlay-toggle"
            aria-pressed={ghostOverlayEnabled}
            onClick={() => setGhostOverlayEnabled((prev) => !prev)}
            className={`min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              ghostOverlayEnabled
                ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                : 'border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Sobreposição Fantasma 25%</span>
          </button>

          <button
            type="button"
            onClick={exportComparisonReport}
            className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-[#263248] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Exportar Ficha Comparativa</span>
          </button>
        </div>
      </div>

      <div
        className={`relative mt-4 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-[#263248] select-none ${
          isPortrait ? 'h-80 max-w-md mx-auto' : 'h-60'
        }`}
      >
        <svg
          viewBox={`0 0 ${vbWidth} ${vbHeight}`}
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
              <rect x={0} y={0} width={splitX} height={vbHeight} />
            </clipPath>
          </defs>

          {/* Base Layer: AFTER */}
          <rect x={0} y={0} width={vbWidth} height={vbHeight} fill={`url(#${clipId}-after)`} />
          {afterPhoto?.previewDataUrl && (
            <image
              href={afterPhoto.previewDataUrl}
              x={0}
              y={0}
              width={vbWidth}
              height={vbHeight}
              preserveAspectRatio="xMidYMid slice"
            />
          )}

          {/* Optional 25% Ghost Overlay of BEFORE photo across AFTER frame for landmark alignment verification (FS2-024) */}
          {ghostOverlayEnabled && beforePhoto?.previewDataUrl && (
            <image
              href={beforePhoto.previewDataUrl}
              x={0}
              y={0}
              width={vbWidth}
              height={vbHeight}
              opacity={0.25}
              preserveAspectRatio="xMidYMid slice"
            />
          )}
          {ghostOverlayEnabled && !beforePhoto?.previewDataUrl && (
            <rect
              x={0}
              y={0}
              width={vbWidth}
              height={vbHeight}
              fill={`url(#${clipId}-before)`}
              opacity={0.25}
            />
          )}

          {/* Clipped Layer: BEFORE */}
          <g clipPath={`url(#${clipId}-left)`}>
            <rect x={0} y={0} width={vbWidth} height={vbHeight} fill={`url(#${clipId}-before)`} />
            {beforePhoto?.previewDataUrl && (
              <image
                href={beforePhoto.previewDataUrl}
                x={0}
                y={0}
                width={vbWidth}
                height={vbHeight}
                preserveAspectRatio="xMidYMid slice"
              />
            )}
          </g>

          {/* Curtain Handle Line */}
          <line
            x1={splitX}
            y1={0}
            x2={splitX}
            y2={vbHeight}
            stroke="#FFFFFF"
            strokeWidth={3}
          />
          <circle
            cx={splitX}
            cy={Math.round(vbHeight / 2)}
            r={12}
            fill="#14532D"
            stroke="#FFFFFF"
            strokeWidth={2.5}
          />
        </svg>

        {/* Responsive HTML Overlays */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5 text-[11px] font-bold">
          <span className="rounded-md bg-black/65 px-2 py-0.5 text-amber-200 truncate max-w-[46%]">
            ANTES · Pré-Intervenção
          </span>
          <span className="rounded-md bg-black/65 px-2 py-0.5 text-emerald-200 truncate max-w-[46%] text-right">
            DEPOIS · Faixa Limpa{ghostOverlayEnabled ? ' (Guia 25%)' : ''}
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

      <div
        data-testid="photogrammetric-homography-readout"
        className="mt-3 pt-3 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 tabular-nums"
      >
        {activePhotogrammetry?.evaluated ? (
          <>
            <span>
              Fotogrametria ORB/RANSAC · SSIM Estrutural{' '}
              <strong className="font-mono text-slate-900 dark:text-white">
                {activePhotogrammetry.structuralSsim.toFixed(2)}
              </strong>{' '}
              · Inliers Homografia{' '}
              <strong className="font-mono text-slate-900 dark:text-white">
                {Math.round(activePhotogrammetry.inlierRatio * 100)}% (
                {activePhotogrammetry.matchedKeypointsCount}/
                {activePhotogrammetry.totalKeypointsSampled})
              </strong>
            </span>
            <span
              className={
                activePhotogrammetry.homographyValid
                  ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                  : 'font-semibold text-rose-700 dark:text-rose-400'
              }
            >
              {activePhotogrammetry.homographyValid
                ? 'Libertação Escrow Autorizada'
                : 'Libertação Escrow Bloqueada (Enquadramento Divergente)'}
            </span>
          </>
        ) : (
          <>
            <span>
              Controlo Anti-Fraude ORB/SSIM · Horizonte e alvenaria superior verificados antes de
              libertar Escrow
            </span>
            <span className="text-slate-500 dark:text-slate-400">
              Aguarda par fotográfico Antes + Depois
            </span>
          </>
        )}
      </div>
    </div>
  );
};
