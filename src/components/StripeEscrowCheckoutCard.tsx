import React, { useState } from 'react';
import { CheckCircle2, CreditCard, ExternalLink, Lock, ShieldCheck } from 'lucide-react';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  StripeCheckoutPurpose,
} from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface StripeEscrowCheckoutCardProps {
  purpose: StripeCheckoutPurpose;
  amountEur: number;
  parcelId?: string;
  parcelLabel?: string;
  quoteId?: string;
  bidId?: string;
  certificates?: ComplianceCertificate[];
  buttonLabelPt: string;
}

export const StripeEscrowCheckoutCard: React.FC<StripeEscrowCheckoutCardProps> = ({
  purpose,
  amountEur,
  parcelId,
  parcelLabel,
  quoteId,
  bidId,
  certificates = [],
  buttonLabelPt,
}) => {
  const [escrowRecord, setEscrowRecord] = useState<EscrowPaymentRecord | null>(null);
  const [noticePt, setNoticePt] = useState<string | null>(null);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const matchingCert = parcelId
    ? certificates.find((c) => c.parcelId === parcelId)
    : undefined;

  const handleStartCheckout = async () => {
    setBusy(true);
    setErrorPt(null);
    setNoticePt(null);
    try {
      const resp = await authFetch('/api/v1/payments/checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose,
          amountEur,
          parcelId,
          quoteId,
          bidId,
        }),
      });
      const data = (await resp.json()) as {
        liveStripe?: boolean;
        escrow?: EscrowPaymentRecord;
        checkoutUrl?: string;
        configurationNoticePt?: string;
        error?: string;
      };
      if (!resp.ok) {
        setErrorPt(data.error || 'Não foi possível criar sessão Stripe Checkout.');
        return;
      }
      if (data.escrow) setEscrowRecord(data.escrow);
      if (data.configurationNoticePt) setNoticePt(data.configurationNoticePt);
    } catch {
      setErrorPt('Falha de comunicação ao iniciar pagamento Stripe.');
    } finally {
      setBusy(false);
    }
  };

  const handleReleaseToContractor = async () => {
    if (!escrowRecord) return;
    setReleasing(true);
    setErrorPt(null);
    try {
      const resp = await authFetch(
        `/api/v1/payments/escrow/${encodeURIComponent(escrowRecord.escrowId)}/release`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            certificateShortCode: matchingCert?.shortCode,
          }),
        }
      );
      const data = (await resp.json()) as {
        released?: boolean;
        escrow?: EscrowPaymentRecord;
        verifiedCertificateShortCode?: string;
        error?: string;
      };
      if (!resp.ok) {
        setErrorPt(
          data.error ||
            'Libertação bloqueada: é obrigatório um Certificado Ed25519 válido para este terreno.'
        );
        return;
      }
      if (data.escrow) setEscrowRecord(data.escrow);
      setNoticePt(
        `Transferência Stripe Connect autorizada mediante Certificado #${data.verifiedCertificateShortCode}.`
      );
    } catch {
      setErrorPt('Não foi possível verificar o certificado para libertar a caução.');
    } finally {
      setReleasing(false);
    }
  };

  return (
    <div
      data-testid={`stripe-checkout-card-${purpose.toLowerCase()}`}
      className="space-y-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
          <Lock className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
          <span>Meios suportados: MB WAY · Referência Multibanco · Cartão</span>
        </span>
        <span className="font-mono font-bold text-slate-900 dark:text-white">
          {amountEur.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
        </span>
      </div>

      {purpose === 'ESCROW_CLEANING' && (
        <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed tabular-nums">
          Proteção Stripe Connect Escrow ({parcelLabel || 'Terreno SGIFR'}): o valor pago fica retido em{' '}
          <code className="font-mono">transfer_group</code> e só é transferido ao prestador após emissão de Auto Digital assinado com Ed25519 e fotos Pós-Limpeza aprovadas.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleStartCheckout()}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <CreditCard className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{busy ? 'A contactar Stripe...' : buttonLabelPt}</span>
        </button>

        {escrowRecord?.checkoutUrl && (
          <a
            href={escrowRecord.checkoutUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Concluir Pagamento Seguro Stripe</span>
          </a>
        )}
      </div>

      {escrowRecord && (
        <div className="pt-2.5 border-t border-slate-200 dark:border-[#263248] space-y-2 tabular-nums">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
              Ref. {escrowRecord.escrowId} · {escrowRecord.transferGroup}
            </span>
            <span className="font-semibold text-slate-900 dark:text-white">
              {escrowRecord.status === 'RELEASED_TO_CONTRACTOR'
                ? `Transferido (#${escrowRecord.releasedCertificateShortCode})`
                : escrowRecord.status === 'UNCONFIGURED_REQUIRED_KEY'
                  ? 'Chave Stripe Pendente no Servidor'
                  : 'Sessão Criada · Fundos Protegidos'}
            </span>
          </div>

          {purpose === 'ESCROW_CLEANING' && escrowRecord.status !== 'RELEASED_TO_CONTRACTOR' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">
                Líquido prestador: <strong>{escrowRecord.netContractorPayoutEur.toFixed(2)} €</strong>{' '}
                {matchingCert
                  ? `· Certificado detetado: #${matchingCert.shortCode}`
                  : '· Sem Certificado Ed25519 emitido ainda'}
              </span>
              <button
                type="button"
                disabled={releasing}
                onClick={() => void handleReleaseToContractor()}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80]" aria-hidden="true" />
                <span>
                  {releasing
                    ? 'A validar Certificado...'
                    : 'Libertar Caução c/ Certificado Ed25519'}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {noticePt && (
        <p role="status" className="text-slate-700 dark:text-slate-300 flex items-start gap-1.5 leading-relaxed">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0 mt-0.5" aria-hidden="true" />
          <span>{noticePt}</span>
        </p>
      )}

      {errorPt && (
        <p role="alert" className="font-semibold text-[#DC2626] leading-relaxed">
          {errorPt}
        </p>
      )}
    </div>
  );
};
