import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Layers,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  CadastralCascadeCandidate,
  CadastralPointResolutionResponse,
} from '../../types/domain.ts';

interface SnapToParcelBottomSheetProps {
  resolution: CadastralPointResolutionResponse | null;
  loading: boolean;
  selectedCandidateIndex: number;
  onSelectCandidateIndex: (index: number) => void;
  onConfirmOwnParcel: (candidate: CadastralCascadeCandidate, customLabel: string) => void;
  onAssignNeighborParcel: (candidate: CadastralCascadeCandidate) => void;
  onDismiss: () => void;
}

export const SnapToParcelBottomSheet: React.FC<SnapToParcelBottomSheetProps> = ({
  resolution,
  loading,
  selectedCandidateIndex,
  onSelectCandidateIndex,
  onConfirmOwnParcel,
  onAssignNeighborParcel,
  onDismiss,
}) => {
  const [customLabel, setCustomLabel] = useState('');

  if (!loading && !resolution) return null;

  const candidates = resolution?.candidates ?? [];
  const safeIdx =
    selectedCandidateIndex >= 0 && selectedCandidateIndex < candidates.length
      ? selectedCandidateIndex
      : 0;
  const activeCandidate: CadastralCascadeCandidate | null =
    candidates[safeIdx] ?? resolution?.primaryCandidate ?? null;

  const statutoryRadiusM =
    activeCandidate?.landClassRecommendation === 'AGRICULTURE' ? 10 : 50;
  const areaHa = activeCandidate ? (activeCandidate.areaM2 / 10_000).toFixed(2) : '0.00';

  return (
    <section
      role="region"
      aria-label="Confirmação rápida de terreno num toque"
      data-testid="snap-to-parcel-bottom-sheet"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 shadow-lg space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
            {loading ? 'A localizar estremas na cascata oficial…' : 'É este o teu terreno?'}
          </h2>
          {!loading && activeCandidate && (
            <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              <span>{activeCandidate.tierBadgePt}</span>
              <span aria-hidden="true"> · </span>
              <span>{activeCandidate.referenceCode}</span>
              <span aria-hidden="true"> · </span>
              <span>
                {activeCandidate.areaM2.toLocaleString('pt-PT')} m² ({areaHa} ha)
              </span>
              <span aria-hidden="true"> · </span>
              <span>Raio legal {statutoryRadiusM} m</span>
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Fechar painel de seleção rápida de terreno"
          className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] p-4 space-y-2"
        >
          <div className="h-4 w-2/3 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
          <div className="h-3 w-1/2 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
        </div>
      )}

      {!loading && resolution && activeCandidate && (
        <>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {resolution.tierSummaryPt}
            {activeCandidate.ifapCropGroupPt ? ` (${activeCandidate.ifapCropGroupPt})` : ''}
          </p>

          {(resolution.hasRggBoundaryConflict || candidates.length > 1) && (
            <div
              data-testid="rgg-conflict-disambiguator"
              className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/70 p-3.5 space-y-2.5"
            >
              <div className="flex items-start gap-2 text-xs font-semibold text-amber-950 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Sobreposição RGG Detetada ({activeCandidate.overlapPct.toFixed(1)}% ·{' '}
                  {activeCandidate.overlapAreaM2.toLocaleString('pt-PT')} m²): escolha qual das
                  estremas corresponde ao prédio real antes de calcular as faixas.
                </span>
              </div>

              {candidates.length > 1 && (
                <div
                  role="group"
                  aria-label="Alternar entre polígonos RGG candidatos sobrepostos"
                  className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                >
                  {candidates.map((cand, idx) => {
                    const isSelected = idx === safeIdx;
                    const letter = String.fromCharCode(65 + idx);
                    return (
                      <button
                        key={cand.candidateId}
                        type="button"
                        data-testid={`rgg-candidate-btn-${idx}`}
                        onClick={() => onSelectCandidateIndex(idx)}
                        className={`min-h-[42px] px-3 py-2 rounded-xl border text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-[#14532D] text-white border-[#14532D] dark:bg-[#22C55E] dark:text-slate-950 dark:border-[#22C55E] font-semibold'
                            : 'bg-white dark:bg-[#0B0F17] text-slate-800 dark:text-slate-200 border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 tabular-nums">
                          <span className="truncate">
                            Candidato {letter} · {cand.referenceCode}
                          </span>
                          <span className="font-mono shrink-0">
                            {cand.areaM2.toLocaleString('pt-PT')} m²
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor="snap-parcel-custom-label"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Designação do Terreno (opcional)
            </label>
            <input
              id="snap-parcel-custom-label"
              type="text"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder={activeCandidate.labelPt}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              data-testid="snap-confirm-own-parcel-btn"
              onClick={() => {
                onConfirmOwnParcel(
                  activeCandidate,
                  customLabel.trim() || activeCandidate.labelPt
                );
                setCustomLabel('');
              }}
              className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Confirmar como Meu Terreno</span>
            </button>

            <button
              type="button"
              data-testid="snap-assign-neighbor-btn"
              onClick={() => onAssignNeighborParcel(activeCandidate)}
              className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <ShieldAlert className="w-4 h-4 shrink-0 text-[#D97706]" aria-hidden="true" />
              <span>Terreno Vizinho Infrator (GTF)</span>
            </button>
          </div>

          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 tabular-nums">
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              Fonte: {activeCandidate.sourceAuthorityPt} · Hash MD5 EPSG:3763:{' '}
              {activeCandidate.geometryNormalizedMd5.slice(0, 10)}
            </span>
          </div>
        </>
      )}
    </section>
  );
};
