import React, { useMemo, useState } from 'react';
import { Archive, Download, QrCode, Search, Trash2 } from 'lucide-react';
import type { ComplianceCertificate } from '../../types/domain.ts';
import type { AnnotatedHistoryRecord } from '../../lib/offlineStorage.ts';
import { generateComplianceCertificatePdf } from '../../lib/pdfTemplates.ts';

export interface UserHistorySubTabProps {
  historyItems: AnnotatedHistoryRecord[];
  certificates: ComplianceCertificate[];
  onOpenHistoryModal: () => void;
  onArchiveHistoryEntry: (entryId: string) => Promise<void>;
  onDeleteHistoryEntry: (entryId: string) => Promise<void>;
  onInspectCertificate: (cert: ComplianceCertificate) => void;
  onNavigateTab: (
    tab: 'today' | 'map' | 'certify' | 'providers' | 'docs' | 'user',
    subMode?: string
  ) => void;
}

export const UserHistorySubTab: React.FC<UserHistorySubTabProps> = ({
  historyItems,
  certificates,
  onOpenHistoryModal,
  onArchiveHistoryEntry,
  onDeleteHistoryEntry,
  onInspectCertificate,
  onNavigateTab,
}) => {
  const [historyQuery, setHistoryQuery] = useState('');

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return historyItems;
    return historyItems.filter(
      (h) =>
        h.title.toLowerCase().includes(q) ||
        h.parcelLabel.toLowerCase().includes(q) ||
        h.referenceCode.toLowerCase().includes(q) ||
        h.municipality.toLowerCase().includes(q)
    );
  }, [historyItems, historyQuery]);

  const handleDownloadCertificatePdf = async (cert: ComplianceCertificate) => {
    const bytes = await generateComplianceCertificatePdf(cert, window.location.origin);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${cert.shortCode}_Auto_SGIFR.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#263248]">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white tabular-nums">
              Registo de Intervenções &amp; Histórico Pessoal ({historyItems.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Cronologia auditável de limpezas, terrenos registados, orçamentos e autos emitidos.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenHistoryModal}
            className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#14532D] dark:bg-[#22C55E] text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap"
          >
            Registar Intervenção Manual
          </button>
        </div>

        <div className="relative">
          <label htmlFor="user-hist-search" className="sr-only">
            Filtrar histórico pessoal
          </label>
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="user-hist-search"
            type="search"
            value={historyQuery}
            onChange={(e) => setHistoryQuery(e.target.value)}
            placeholder="Pesquisar por título, código ou terreno..."
            className="w-full min-h-[42px] pl-9 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>

        {filteredHistory.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
            Ainda não existem entradas registadas para este filtro.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {filteredHistory.map((item) => (
              <div
                key={item.id}
                className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <span className="font-mono">{item.referenceCode}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{item.parcelLabel}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{new Date(item.createdAtIso).toLocaleDateString('pt-PT')}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{item.status === 'ARCHIVED' ? 'Arquivado' : 'Ativo'}</span>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {item.title}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{item.summary}</p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {item.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => void onArchiveHistoryEntry(item.id)}
                      aria-label={`Arquivar registo ${item.title}`}
                      className="min-h-[38px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                      Arquivar
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onDeleteHistoryEntry(item.id)}
                    aria-label={`Eliminar registo ${item.title}`}
                    className="min-h-[38px] px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Eliminar
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#263248]">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white tabular-nums">
              Autos Digitais SHA-256 ({certificates.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Comprovativos criptográficos para GNR / SEPNA e Seguradoras.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('certify', 'neighbor')}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap"
          >
            Dossiê Vizinho
          </button>
        </div>

        {certificates.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
            Ainda não foram emitidos Autos Digitais SHA-256 nesta carteira.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {certificates.map((cert) => (
              <div
                key={cert.id}
                className="py-3 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              >
                <div>
                  <div className="text-xs font-mono font-bold text-slate-900 dark:text-white">
                    #{cert.shortCode} · {cert.municipality}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {cert.parcelLabel} · {cert.cleanedAreaM2.toFixed(0)} m² ·{' '}
                    {new Date(cert.issuedAt).toLocaleDateString('pt-PT')}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onInspectCertificate(cert)}
                    aria-label={`Verificar hash de ${cert.shortCode}`}
                    className="min-h-[38px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                    Hash
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadCertificatePdf(cert)}
                    aria-label={`Transferir PDF de ${cert.shortCode}`}
                    className="min-h-[38px] px-2.5 py-1 rounded-lg bg-[#0F172A] dark:bg-white text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    PDF
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
