import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { FileCheck2, FileWarning, Send } from 'lucide-react';
import { lazyWithRetry } from '../lib/lazyWithRetry.tsx';
import type {
  ComplianceCertificate,
  DailyPirForecast,
  NeighborComplaintRecord,
  ParcelRecord,
  QuoteLead,
} from '../types/domain.ts';

const CertificateIssueSubTab = lazyWithRetry(
  () =>
    import('./certify/CertificateIssueSubTab.tsx').then((m) => ({
      default: m.CertificateIssueSubTab,
    })),
  'Certificado FGC'
);
const QuotesEscrowSubTab = lazyWithRetry(
  () =>
    import('./certify/QuotesEscrowSubTab.tsx').then((m) => ({
      default: m.QuotesEscrowSubTab,
    })),
  'Orçamentos & Escrow'
);
const NeighborPetitionSubTab = lazyWithRetry(
  () =>
    import('./certify/NeighborPetitionSubTab.tsx').then((m) => ({
      default: m.NeighborPetitionSubTab,
    })),
  'Requerimento de Vizinhança'
);

export interface CertifyQuotesViewProps {
  activeParcel: ParcelRecord;
  certificates: ComplianceCertificate[];
  todayForecast?: DailyPirForecast;
  defaultOwnerName?: string;
  defaultOwnerNif?: string;
  initialSubMode?: string;
  onUpdateParcel?: (updated: ParcelRecord) => void;
  onCertificateIssued: (cert: ComplianceCertificate) => void;
  onQuoteCreated: (lead: QuoteLead) => void;
  onNeighborComplaintCreated?: (rec: NeighborComplaintRecord) => void;
  onInspectCertificate: (cert: ComplianceCertificate) => void;
}

export const CertifyQuotesView: React.FC<CertifyQuotesViewProps> = ({
  activeParcel,
  certificates,
  todayForecast,
  defaultOwnerName,
  defaultOwnerNif,
  initialSubMode,
  onUpdateParcel,
  onCertificateIssued,
  onQuoteCreated,
  onNeighborComplaintCreated,
  onInspectCertificate,
}) => {
  const [subMode, setSubMode] = useState<'certificate' | 'quotes' | 'neighbor'>('certificate');
  const [latestIssuedCert, setLatestIssuedCert] = useState<ComplianceCertificate | null>(null);

  useEffect(() => {
    if (
      initialSubMode === 'quotes' ||
      initialSubMode === 'neighbor' ||
      initialSubMode === 'certificate'
    ) {
      setSubMode(initialSubMode);
    }
  }, [initialSubMode]);

  const orderedCertificates = useMemo(() => {
    const seen = new Set<string>();
    const merged: ComplianceCertificate[] = [];
    for (const c of latestIssuedCert ? [latestIssuedCert, ...certificates] : certificates) {
      if (!seen.has(c.id)) {
        seen.add(c.id);
        merged.push(c);
      }
    }
    return merged.sort((a, b) => {
      const aActive = a.parcelId === activeParcel.id ? 1 : 0;
      const bActive = b.parcelId === activeParcel.id ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.issuedAt.localeCompare(a.issuedAt);
    });
  }, [certificates, latestIssuedCert, activeParcel.id]);

  return (
    <div className="space-y-6">
      {/* Header + 3-Flow Segmented Switcher */}
      <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Prova Legal SHA-256, Orçamentos &amp; Fiscalização Confinante
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Parcela ativa: {activeParcel.label} · Faixa exigível:{' '}
            {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m² · Isenção E-REDES:{' '}
            {activeParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
          </p>
        </div>

        <div
          role="group"
          aria-label="Escolher fluxo documental ou orçamentação"
          className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] overflow-x-auto"
        >
          <button
            type="button"
            onClick={() => setSubMode('certificate')}
            className={`min-h-[42px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subMode === 'certificate'
                ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
            Auto SHA-256
          </button>
          <button
            type="button"
            onClick={() => setSubMode('quotes')}
            className={`min-h-[42px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subMode === 'quotes'
                ? 'bg-[#D97706] text-white'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            Pedir 3 Orçamentos
          </button>
          <button
            type="button"
            onClick={() => setSubMode('neighbor')}
            className={`min-h-[42px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subMode === 'neighbor'
                ? 'bg-[#7E22CE] text-white'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            <FileWarning className="w-3.5 h-3.5" aria-hidden="true" />
            Vizinho Incumpridor
          </button>
        </div>
      </div>

      <Suspense
        fallback={
          <div className="py-10 text-center text-xs font-semibold text-slate-500 dark:text-slate-400">
            A carregar fluxo documental…
          </div>
        }
      >
        {subMode === 'certificate' && (
          <CertificateIssueSubTab
            activeParcel={activeParcel}
            orderedCertificates={orderedCertificates}
            latestIssuedCert={latestIssuedCert}
            todayForecast={todayForecast}
            defaultOwnerName={defaultOwnerName}
            defaultOwnerNif={defaultOwnerNif}
            onUpdateParcel={onUpdateParcel}
            onCertificateIssued={(cert) => {
              setLatestIssuedCert(cert);
              onCertificateIssued(cert);
            }}
            onInspectCertificate={onInspectCertificate}
          />
        )}

        {subMode === 'quotes' && (
          <QuotesEscrowSubTab
            activeParcel={activeParcel}
            orderedCertificates={orderedCertificates}
            onQuoteCreated={onQuoteCreated}
          />
        )}

        {subMode === 'neighbor' && (
          <NeighborPetitionSubTab
            activeParcel={activeParcel}
            latestIssuedCertShortCode={latestIssuedCert?.shortCode}
            onNeighborComplaintCreated={onNeighborComplaintCreated}
          />
        )}
      </Suspense>
    </div>
  );
};
