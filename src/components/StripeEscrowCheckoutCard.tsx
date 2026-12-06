import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CreditCard, Lock, Receipt, ShieldCheck, Smartphone } from 'lucide-react';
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
  providerId?: string;
  connectedAccountId?: string;
  certificates?: ComplianceCertificate[];
  buttonLabelPt: string;
}

const SESSION_KEY_PREFIX = 'faixasegura_pwa_escrow_session_v4:';

export const StripeEscrowCheckoutCard: React.FC<StripeEscrowCheckoutCardProps> = ({
  purpose,
  amountEur,
  parcelId,
  parcelLabel,
  quoteId,
  bidId,
  providerId,
  connectedAccountId,
  certificates = [],
  buttonLabelPt,
}) => {
  const sessionKey = `${SESSION_KEY_PREFIX}${purpose}:${parcelId || 'global'}`;
  const [escrowRecord, setEscrowRecord] = useState<EscrowPaymentRecord | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<'mb_way' | 'multibanco' | 'card'>('mb_way');
  const [mbWayPhone, setMbWayPhone] = useState('');
  const [customerNif, setCustomerNif] = useState('');
  const [atQrInput, setAtQrInput] = useState('');
  const [showQrValidator, setShowQrValidator] = useState(false);
  const [noticePt, setNoticePt] = useState<string | null>(null);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const matchingCert = parcelId
    ? certificates.find(
        (c) =>
          c.parcelId === parcelId &&
          c.certificateStatus !== 'REVOKED_BY_OWNER' &&
          c.certificateStatus !== 'REDACTED_GDPR_ART17'
      )
    : undefined;

  const civaSummary = useMemo(() => {
    const safeGross = Math.max(0, amountEur);
    if (purpose !== 'ESCROW_CLEANING') {
      const net = safeGross / 1.23;
      return {
        forestryGross: 0,
        forestryVat: 0,
        platformGross: safeGross,
        platformVat: safeGross - net,
      };
    }
    const platformGross = Number((safeGross * 0.08).toFixed(2));
    const forestryGross = Number((safeGross - platformGross).toFixed(2));
    return {
      forestryGross,
      forestryVat: Number((forestryGross - forestryGross / 1.06).toFixed(2)),
      platformGross,
      platformVat: Number((platformGross - platformGross / 1.23).toFixed(2)),
    };
  }, [amountEur, purpose]);

  const refreshEscrowStatus = useCallback(
    async (escrowId: string) => {
      try {
        const resp = await authFetch(
          `/api/v1/payments/escrow/${encodeURIComponent(escrowId)}/status`
        );
        if (!resp.ok) return;
        const data = (await resp.json()) as { escrow?: EscrowPaymentRecord };
        if (data.escrow) {
          setEscrowRecord(data.escrow);
        }
      } catch {
        // Silent offline tolerance
      }
    },
    []
  );

  // FS3-021: Recover persisted PaymentIntent session across iOS standalone PWA app switches (MB WAY push)
  useEffect(() => {
    try {
      const savedEscrowId = window.sessionStorage.getItem(sessionKey);
      if (savedEscrowId) {
        void refreshEscrowStatus(savedEscrowId);
      }
    } catch {
      // Ignore storage restrictions
    }
  }, [sessionKey, refreshEscrowStatus]);

  useEffect(() => {
    if (!escrowRecord?.escrowId) return;
    if (
      escrowRecord.status !== 'PAYMENT_INTENT_CREATED' &&
      escrowRecord.status !== 'CHECKOUT_CREATED'
    ) {
      return;
    }

    const onVisibilityResume = () => {
      if (document.visibilityState === 'visible') {
        void refreshEscrowStatus(escrowRecord.escrowId);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityResume);
    const pollTimer = window.setInterval(() => {
      void refreshEscrowStatus(escrowRecord.escrowId);
    }, 6000);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityResume);
      window.clearInterval(pollTimer);
    };
  }, [escrowRecord?.escrowId, escrowRecord?.status, refreshEscrowStatus]);

  const handleStartEmbeddedPayment = async () => {
    if (selectedMethod === 'mb_way' && mbWayPhone.trim()) {
      const digits = mbWayPhone.replace(/\D/g, '');
      if (digits.length !== 9 && !(digits.length === 12 && digits.startsWith('351'))) {
        setErrorPt('Introduza um número telemóvel MB WAY português válido (9 dígitos).');
        return;
      }
    }

    setBusy(true);
    setErrorPt(null);
    setNoticePt(null);
    try {
      const resp = await authFetch('/api/v1/payments/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose,
          amountEur,
          parcelId,
          quoteId,
          bidId,
          providerId,
          connectedAccountId,
          preferredPaymentMethod: selectedMethod,
          mbWayPhone: mbWayPhone.trim() || undefined,
          customerNif: customerNif.trim() || undefined,
        }),
      });
      const data = (await resp.json()) as {
        liveStripe?: boolean;
        escrow?: EscrowPaymentRecord;
        configurationNoticePt?: string;
        error?: string;
      };
      if (!resp.ok) {
        setErrorPt(data.error || 'Não foi possível preparar o pagamento embutido Stripe.');
        return;
      }
      if (data.escrow) {
        setEscrowRecord(data.escrow);
        if (data.escrow.paymentIntentId) {
          try {
            window.sessionStorage.setItem(sessionKey, data.escrow.escrowId);
          } catch {
            // Ignore storage restrictions
          }
        }
      }
      if (data.configurationNoticePt) {
        setNoticePt(data.configurationNoticePt);
      } else if (data.escrow?.status === 'PAYMENT_INTENT_CREATED') {
        setNoticePt(
          selectedMethod === 'mb_way'
            ? 'Notificação push MB WAY preparada sem sair da PWA: aprove na app MB WAY e regresse a este ecrã.'
            : 'Sessão Stripe Payment Element criada e persistida localmente.'
        );
      }
    } catch {
      setErrorPt('Falha de comunicação ao iniciar pagamento embutido.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyProviderAtQr = async () => {
    if (!escrowRecord || !atQrInput.trim()) return;
    setErrorPt(null);
    try {
      const resp = await authFetch(
        `/api/v1/payments/escrow/${encodeURIComponent(escrowRecord.escrowId)}/verify-at-qr`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ atQrRaw: atQrInput.trim() }),
        }
      );
      const data = (await resp.json()) as {
        valid?: boolean;
        atInvoice?: EscrowPaymentRecord['atInvoice'];
        error?: string;
      };
      if (!resp.ok || !data.valid) {
        setErrorPt(data.error || 'Código QR fiscal AT inválido.');
        return;
      }
      setEscrowRecord((prev) => (prev ? { ...prev, atInvoice: data.atInvoice } : prev));
      setShowQrValidator(false);
      setAtQrInput('');
      setNoticePt(data.atInvoice?.noticePt || 'Fatura certificada AT validada e associada.');
    } catch {
      setErrorPt('Não foi possível validar o código QR fiscal AT.');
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
            'Libertação bloqueada: é obrigatório um Certificado Ed25519 válido e verificação fotogramétrica aprovada.'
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
          <span>Checkout Embutido PWA (iOS Standalone Safe): MB WAY · Multibanco · Cartão</span>
        </span>
        <span className="font-mono font-bold text-slate-900 dark:text-white">
          {amountEur.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
        </span>
      </div>

      {/* FS3-021: Embedded method selector inside PWA (zero external browser redirect) */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]">
        {(
          [
            { id: 'mb_way', label: 'MB WAY Push' },
            { id: 'multibanco', label: 'Ref. Multibanco' },
            { id: 'card', label: 'Cartão' },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setSelectedMethod(m.id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              selectedMethod === m.id
                ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {selectedMethod === 'mb_way' && (
          <div>
            <label
              htmlFor={`mbway-phone-${purpose}`}
              className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Telemóvel MB WAY (notificação direta na app)
            </label>
            <div className="relative">
              <Smartphone
                className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                id={`mbway-phone-${purpose}`}
                type="tel"
                inputMode="numeric"
                value={mbWayPhone}
                onChange={(e) => setMbWayPhone(e.target.value)}
                placeholder="912 345 678"
                className="w-full min-h-[40px] pl-8 pr-3 py-1.5 rounded-lg bg-white dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono text-xs text-slate-900 dark:text-white tabular-nums"
              />
            </div>
          </div>
        )}
        <div>
          <label
            htmlFor={`at-nif-${purpose}`}
            className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
          >
            NIF para Fatura Certificada AT (opcional)
          </label>
          <input
            id={`at-nif-${purpose}`}
            type="text"
            inputMode="numeric"
            maxLength={9}
            value={customerNif}
            onChange={(e) => setCustomerNif(e.target.value.replace(/\D/g, '').slice(0, 9))}
            placeholder="Consumidor final ou 9 dígitos"
            className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono text-xs text-slate-900 dark:text-white tabular-nums"
          />
        </div>
      </div>

      {/* FS3-034: Portuguese CIVA Verba 4.1/5.4 Lista I (6%) vs 23% transparency */}
      {purpose === 'ESCROW_CLEANING' && (
        <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed tabular-nums space-y-0.5">
          <p>
            Proteção Stripe Connect Escrow ({parcelLabel || 'Terreno SGIFR'}): fundos retidos apenas com conta KYC ativa do prestador e libertados após Auto Digital Ed25519 + validação fotogramétrica Antes/Depois.
          </p>
          <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            Enquadramento CIVA: Serviço silvícola {civaSummary.forestryGross.toFixed(2)} € (IVA 6% · Verba 4.1/5.4 Lista I: {civaSummary.forestryVat.toFixed(2)} €) · Taxa plataforma {civaSummary.platformGross.toFixed(2)} € (IVA 23%: {civaSummary.platformVat.toFixed(2)} €)
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleStartEmbeddedPayment()}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <CreditCard className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{busy ? 'A validar Stripe / KYC...' : buttonLabelPt}</span>
        </button>

        {escrowRecord && (
          <button
            type="button"
            onClick={() => setShowQrValidator((v) => !v)}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Receipt className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Validar QR Fatura AT</span>
          </button>
        )}
      </div>

      {showQrValidator && escrowRecord && (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2">
          <label
            htmlFor={`at-qr-raw-${purpose}`}
            className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300"
          >
            String QR Fiscal da Fatura (Portaria n.º 195/2020 — ex.: A:509...*G:FR 2026/1*H:ABCD1234-1*O:420.00)
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id={`at-qr-raw-${purpose}`}
              type="text"
              value={atQrInput}
              onChange={(e) => setAtQrInput(e.target.value)}
              placeholder="A:509123456*B:999999990*F:20260512*G:FR 2026/14*H:ATCUD26-14*I1:PT*O:420.00*R:1234"
              className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] font-mono text-[11px] text-slate-900 dark:text-white"
            />
            <button
              type="button"
              onClick={() => void handleVerifyProviderAtQr()}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
            >
              Confirmar ATCUD
            </button>
          </div>
        </div>
      )}

      {escrowRecord && (
        <div
          data-testid={`escrow-session-state-${purpose.toLowerCase()}`}
          className="pt-2.5 border-t border-slate-200 dark:border-[#263248] space-y-2 tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
              Ref. {escrowRecord.escrowId}
              {escrowRecord.paymentIntentId ? ` · PI ${escrowRecord.paymentIntentId}` : ''}
            </span>
            <span className="font-semibold text-slate-900 dark:text-white">
              {escrowRecord.status === 'RELEASED_TO_CONTRACTOR'
                ? `Transferido (#${escrowRecord.releasedCertificateShortCode})`
                : escrowRecord.status === 'DIRECT_QUOTE_ONLY_NO_ESCROW'
                  ? 'Orçamento Direto · Sem Retenção Escrow'
                  : escrowRecord.status === 'UNCONFIGURED_REQUIRED_KEY'
                    ? 'Chave Stripe Pendente no Servidor'
                    : escrowRecord.status === 'HELD_IN_ESCROW'
                      ? 'Fundos Retidos em Caução Escrow'
                      : 'Sessão Embutida Ativa (Aguarda Confirmação)'}
            </span>
          </div>

          {escrowRecord.multibancoEntityRef && (
            <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300">
              Entidade {escrowRecord.multibancoEntityRef.entity} · Referência{' '}
              {escrowRecord.multibancoEntityRef.reference} · Montante{' '}
              {escrowRecord.multibancoEntityRef.amountEur.toFixed(2)} €
            </div>
          )}

          {escrowRecord.atInvoice && (
            <div className="text-[11px] text-slate-700 dark:text-slate-300 font-mono">
              Fatura AT:{' '}
              {escrowRecord.atInvoice.atcudCode
                ? `${escrowRecord.atInvoice.invoiceNumber || ''} · ATCUD ${escrowRecord.atInvoice.atcudCode} (IVA 6% CIVA)`
                : escrowRecord.atInvoice.noticePt}
            </div>
          )}

          {purpose === 'ESCROW_CLEANING' &&
            escrowRecord.liveStripeConfigured &&
            escrowRecord.status !== 'DIRECT_QUOTE_ONLY_NO_ESCROW' &&
            escrowRecord.status !== 'UNCONFIGURED_REQUIRED_KEY' &&
            escrowRecord.status !== 'RELEASED_TO_CONTRACTOR' && (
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
                  <ShieldCheck
                    className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80]"
                    aria-hidden="true"
                  />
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
        <p
          role="status"
          className="text-slate-700 dark:text-slate-300 flex items-start gap-1.5 leading-relaxed"
        >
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
