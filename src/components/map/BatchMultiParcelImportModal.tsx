import React, { useState } from 'react';
import { AlertTriangle, CheckSquare, PlusCircle, Square, X } from 'lucide-react';
import type {
  MultiParcelArchiveCandidate,
  MultiParcelArchiveParseResult,
} from '../../lib/bupiImporter.ts';

interface BatchMultiParcelImportModalProps {
  archiveResult: MultiParcelArchiveParseResult;
  onImportSelected: (selectedCandidates: MultiParcelArchiveCandidate[]) => void;
  onClose: () => void;
}

export const BatchMultiParcelImportModal: React.FC<BatchMultiParcelImportModalProps> = ({
  archiveResult,
  onImportSelected,
  onClose,
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(archiveResult.parcels.map((p) => p.id))
  );

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === archiveResult.parcels.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(archiveResult.parcels.map((p) => p.id)));
    }
  };

  const selectedList = archiveResult.parcels.filter((p) => selectedIds.has(p.id));
  const totalSelectedAreaM2 = selectedList.reduce((sum, p) => sum + p.areaM2, 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-import-modal-title"
      data-testid="batch-multi-parcel-modal"
      className="fixed inset-0 z-[1300] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 sm:p-6 shadow-xl space-y-4 max-h-[88vh] flex flex-col">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="batch-import-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 dark:text-white"
            >
              Importação Multi-Artigo em Lote ({archiveResult.parcels.length} prédios)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
              <span>Formato {archiveResult.sourceFormat}</span>
              <span aria-hidden="true"> · </span>
              <span>Projeção detetada {archiveResult.detectedCrs} → WGS84 / EPSG:3763</span>
              {archiveResult.exactDuplicatesRemovedCount > 0 && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>
                    {archiveResult.exactDuplicatesRemovedCount} duplicado(s) exato(s) removido(s)
                  </span>
                </>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de importação multi-artigo"
            className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {archiveResult.warningsPt.length > 0 && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/70 p-3 text-xs text-amber-950 dark:text-amber-200 space-y-1">
            {archiveResult.warningsPt.map((w, idx) => (
              <p key={idx} className="flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0 mt-0.5" aria-hidden="true" />
                <span>{w}</span>
              </p>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={toggleAll}
            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {selectedIds.size === archiveResult.parcels.length
              ? 'Desmarcar Todos'
              : 'Selecionar Todos'}
          </button>
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
            Selecionados: {selectedList.length}/{archiveResult.parcels.length} ·{' '}
            {totalSelectedAreaM2.toLocaleString('pt-PT')} m²
          </span>
        </div>

        <div className="overflow-y-auto divide-y divide-slate-200 dark:divide-[#263248] border border-slate-200 dark:border-[#263248] rounded-xl flex-1 min-h-[160px]">
          {archiveResult.parcels.map((cand) => {
            const checked = selectedIds.has(cand.id);
            return (
              <button
                key={cand.id}
                type="button"
                onClick={() => toggleId(cand.id)}
                className="w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {checked ? (
                    <CheckSquare
                      className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <Square className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {cand.label}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                      <span>{cand.detectedCrs}</span>
                      {cand.municipality && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>{cand.municipality}</span>
                        </>
                      )}
                      {cand.hasRggBoundaryConflict && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="text-[#D97706] font-semibold">
                            Conflito estrema RGG ({cand.overlapPct.toFixed(1)}%)
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-200 shrink-0">
                  {cand.areaM2.toLocaleString('pt-PT')} m²
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col sm:flex-row justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cancelar
          </button>
          <button
            type="button"
            data-testid="batch-import-confirm-btn"
            disabled={selectedList.length === 0}
            onClick={() => onImportSelected(selectedList)}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <PlusCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Importar {selectedList.length} Prédio(s) para Carteira</span>
          </button>
        </div>
      </div>
    </div>
  );
};
