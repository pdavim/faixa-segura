import React, { useCallback, useEffect, useState } from 'react';
import { CreditCard, Download, ExternalLink, ShieldCheck, Trash2 } from 'lucide-react';
import type { GdprAuditEvent } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface AccountGdprAndAuditPanelProps {
  ownerNif?: string;
  onAccountErased?: () => void;
}

export const AccountGdprAndAuditPanel: React.FC<AccountGdprAndAuditPanelProps> = ({
  ownerNif,
  onAccountErased,
}) => {
  const [auditEvents, setAuditEvents] = useState<GdprAuditEvent[]>([]);
  const [chainIntact, setChainIntact] = useState<boolean>(true);
  const [billingNoticePt, setBillingNoticePt] = useState<string | null>(null);
  const [billingPortalUrl, setBillingPortalUrl] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportNoticePt, setExportNoticePt] = useState<string | null>(null);
  const [showEraseConfirm, setShowEraseConfirm] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [eraseBusy, setEraseBusy] = useState(false);
  const [eraseFeedbackPt, setEraseFeedbackPt] = useState<string | null>(null);
  const [eraseErrorPt, setEraseErrorPt] = useState<string | null>(null);

  const loadAuditEvents = useCallback(async () => {
    try {
      const resp = await authFetch('/api/v1/account/audit-events');
      if (resp.ok) {
        const data = (await resp.json()) as {
          chainIntact?: boolean;
          events?: GdprAuditEvent[];
        };
        setChainIntact(data.chainIntact !== false);
        setAuditEvents(data.events ?? []);
      }
    } catch {
      // Offline graceful fallback
    }
  }, []);

  useEffect(() => {
    void loadAuditEvents();
  }, [loadAuditEvents]);

  const handleOpenBillingPortal = async () => {
    setBillingNoticePt(null);
    const resp = await authFetch('/api/v1/billing/portal-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnUrl: window.location.href }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { portalUrl?: string; noticePt?: string };
      setBillingPortalUrl(data.portalUrl ?? null);
      setBillingNoticePt(data.noticePt ?? null);
      await loadAuditEvents();
    }
  };

  const handleDownloadGdprZip = async () => {
    setExportBusy(true);
    setExportNoticePt(null);
    try {
      const resp = await authFetch('/api/v1/account/gdpr-export');
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const a = document.createElement('a');
      a.href = url;
      a.download = `FaixaSegura_Portabilidade_RGPD_${dateStr}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setExportNoticePt(
        `Arquivo .ZIP de Portabilidade RGPD (${(buf.byteLength / 1024).toFixed(1)} KB) transferido com parcelas EPSG:3763, orçamentos, autos e cadeia de auditoria.`
      );
      await loadAuditEvents();
    } finally {
      setExportBusy(false);
    }
  };

  const handleExecuteGdprErase = async () => {
    setEraseErrorPt(null);
    if (confirmPhrase.trim() !== 'APAGAR DADOS') {
      setEraseErrorPt('Escreva exatamente "APAGAR DADOS" para confirmar o Direito ao Esquecimento.');
      return;
    }
    setEraseBusy(true);
    try {
      const resp = await authFetch('/api/v1/account/gdpr-erase', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerNif,
          confirmPhrase: confirmPhrase.trim(),
        }),
      });
      const data = (await resp.json()) as {
        erased?: boolean;
        erasedParcelsCount?: number;
        redactedCertificatesCount?: number;
        error?: string;
      };
      if (!resp.ok) {
        setEraseErrorPt(data.error || 'Falha ao executar apagamento RGPD.');
        return;
      }
      setEraseFeedbackPt(
        `Direito ao Esquecimento executado: ${data.erasedParcelsCount ?? 0} parcelas pessoais eliminadas e ${data.redactedCertificatesCount ?? 0} certificados convertidos em hash anonimizado.`
      );
      setShowEraseConfirm(false);
      setConfirmPhrase('');
      onAccountErased?.();
      await loadAuditEvents();
    } finally {
      setEraseBusy(false);
    }
  };

  return (
    <section
      data-testid="account-gdpr-audit-panel"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-[#263248]">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
            <span>Auditoria Imutável, Faturação Real Stripe &amp; Direitos RGPD (Art.º 17.º e 20.º)</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Sem faturas nem cartões simulados · Integridade da cadeia SHA-256:{' '}
            <strong className={chainIntact ? 'text-[#16A34A]' : 'text-[#DC2626]'}>
              {chainIntact ? 'Íntegra (Append-Only)' : 'Inconsistente'}
            </strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenBillingPortal()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <CreditCard className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Portal de Faturação Stripe</span>
          </button>

          <button
            type="button"
            disabled={exportBusy}
            onClick={() => void handleDownloadGdprZip()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{exportBusy ? 'A gerar .ZIP...' : 'Exportar Dados RGPD (.ZIP)'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowEraseConfirm((prev) => !prev)}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Direito ao Esquecimento</span>
          </button>
        </div>
      </div>

      {billingNoticePt && (
        <div className="text-xs text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-2">
          <span>{billingNoticePt}</span>
          {billingPortalUrl && (
            <a
              href={billingPortalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-[#0284C7] dark:text-[#38BDF8] inline-flex items-center gap-1 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Abrir Stripe Billing Portal</span>
            </a>
          )}
        </div>
      )}

      {exportNoticePt && (
        <p role="status" className="text-xs font-semibold text-[#16A34A] tabular-nums">
          {exportNoticePt}
        </p>
      )}

      {eraseFeedbackPt && (
        <p role="status" className="text-xs font-semibold text-[#16A34A] tabular-nums">
          {eraseFeedbackPt}
        </p>
      )}

      {showEraseConfirm && (
        <div
          data-testid="gdpr-erase-confirmation-box"
          className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-rose-300 dark:border-rose-800/70 space-y-3 text-xs"
        >
          <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
            <strong>Artigo 17.º do RGPD (Apagamento em Cascata):</strong> elimina parcelas pessoais, pedidos de orçamento, convites de herança indivisa e cauções associadas à conta. Nos Autos Digitais já emitidos, todos os dados pessoais e fotografias são expurgados, conservando-se exclusivamente o hash criptográfico SHA-256 anonimizado (<code className="font-mono">REDACTED_GDPR_ART17</code>).
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <label htmlFor="gdpr-confirm-phrase" className="sr-only">
              Escreva APAGAR DADOS para confirmar
            </label>
            <input
              id="gdpr-confirm-phrase"
              type="text"
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              placeholder='Escreva "APAGAR DADOS"'
              className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] font-mono text-xs text-slate-900 dark:text-white"
            />
            <button
              type="button"
              disabled={eraseBusy}
              onClick={() => void handleExecuteGdprErase()}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#DC2626] hover:bg-rose-700 text-white font-semibold whitespace-nowrap shrink-0"
            >
              {eraseBusy ? 'A expurgar dados...' : 'Confirmar Apagamento Definitivo'}
            </button>
          </div>
          {eraseErrorPt && (
            <p role="alert" className="font-semibold text-[#DC2626]">
              {eraseErrorPt}
            </p>
          )}
        </div>
      )}

      {/* Real Immutable Audit Chain Table */}
      <div className="space-y-2">
        <div className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
          Registo Criptográfico de Eventos Reais ({auditEvents.length})
        </div>
        {auditEvents.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Sem eventos registados nesta sessão.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248] max-h-64 overflow-y-auto">
            {auditEvents.slice(0, 12).map((ev) => (
              <div
                key={ev.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs tabular-nums"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                    {new Date(ev.createdAtIso).toLocaleString('pt-PT')} · {ev.eventType} · SHA-256{' '}
                    {ev.entrySha256Hash.slice(0, 16)}...
                  </div>
                  <div className="text-slate-800 dark:text-slate-200">{ev.summaryPt}</div>
                </div>
                <span className="font-mono text-[11px] text-slate-500 shrink-0">
                  {ev.resourceId}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
