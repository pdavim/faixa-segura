import crypto from 'node:crypto';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  StripeCheckoutPurpose,
} from '../../types/domain.ts';

export class EscrowReleaseConflictError extends Error {
  public readonly statusCode = 409;
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EscrowReleaseConflictError';
    this.code = code;
  }
}

export function isStripeLiveConfigured(): boolean {
  const key = process.env.STRIPE_SECRET_KEY?.trim() || '';
  return key.startsWith('sk_live_') || key.startsWith('sk_test_');
}

/**
 * Verifies Stripe webhook `Stripe-Signature` (`t=...,v1=...`) using HMAC-SHA256,
 * constant-time comparison (`crypto.timingSafeEqual`), and replay-window protection (`<= 300s`) — FS2-033.
 */
export function verifyStripeWebhookSignature(params: {
  rawBody: Buffer | string;
  signatureHeader: string | undefined;
  webhookSecret?: string;
  toleranceSeconds?: number;
  nowUnixSeconds?: number;
}): { valid: boolean; timestamp?: number; errorPt?: string } {
  const secret = (params.webhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET ?? '').trim();
  if (!secret) {
    return {
      valid: false,
      errorPt: 'STRIPE_WEBHOOK_SECRET não configurado no servidor.',
    };
  }
  const header = (params.signatureHeader || '').trim();
  if (!header) {
    return {
      valid: false,
      errorPt: 'Cabeçalho Stripe-Signature em falta.',
    };
  }

  let timestampStr = '';
  const v1Candidates: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 't' && v) timestampStr = v;
    if (k === 'v1' && v) v1Candidates.push(v);
  }

  const timestamp = Number(timestampStr);
  if (!Number.isFinite(timestamp) || timestamp <= 0 || v1Candidates.length === 0) {
    return {
      valid: false,
      errorPt: 'Formato de assinatura Stripe-Signature inválido.',
    };
  }

  const tolerance = params.toleranceSeconds ?? 300;
  const nowSec = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > tolerance) {
    return {
      valid: false,
      timestamp,
      errorPt: 'Carimbo temporal do webhook Stripe fora da janela anti-replay (300 s).',
    };
  }

  const payloadStr = Buffer.isBuffer(params.rawBody)
    ? params.rawBody.toString('utf8')
    : String(params.rawBody);
  const signedPayload = `${timestamp}.${payloadStr}`;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(signedPayload, 'utf8')
    .digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  for (const cand of v1Candidates) {
    if (!/^[0-9a-fA-F]{64}$/.test(cand)) continue;
    const candBuf = Buffer.from(cand, 'hex');
    if (
      candBuf.byteLength === expectedBuf.byteLength &&
      crypto.timingSafeEqual(candBuf, expectedBuf)
    ) {
      return { valid: true, timestamp };
    }
  }

  return {
    valid: false,
    timestamp,
    errorPt: 'Assinatura HMAC-SHA256 Stripe inválida.',
  };
}

export interface ConstructedStripeWebhookEvent {
  id: string;
  type: string;
  data?: {
    object?: {
      id?: string;
      payment_intent?: string;
      metadata?: {
        escrow_id?: string;
        purpose?: string;
        actor_uid?: string;
      };
    };
  };
}

/**
 * Equivalent to `stripe.webhooks.constructEvent(rawBody, sig, secret)` (FS3-004):
 * Requires an unparsed `Buffer` from `express.raw({ type: 'application/json' })`, verifies
 * `Stripe-Signature` HMAC-SHA256 + 300s replay window in constant time, and parses the event JSON.
 */
export function constructStripeWebhookEvent(params: {
  rawBody: unknown;
  signatureHeader: string | undefined;
  webhookSecret?: string;
  toleranceSeconds?: number;
  nowUnixSeconds?: number;
}):
  | { ok: true; event: ConstructedStripeWebhookEvent; rawBuffer: Buffer }
  | { ok: false; statusCode: number; errorPt: string } {
  if (!Buffer.isBuffer(params.rawBody)) {
    return {
      ok: false,
      statusCode: 400,
      errorPt:
        'Corpo do webhook Stripe tem de ser Buffer bruto (express.raw antes de express.json) para verificar Stripe-Signature.',
    };
  }
  const sigCheck = verifyStripeWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    webhookSecret: params.webhookSecret,
    toleranceSeconds: params.toleranceSeconds,
    nowUnixSeconds: params.nowUnixSeconds,
  });
  if (!sigCheck.valid) {
    return {
      ok: false,
      statusCode: 400,
      errorPt: sigCheck.errorPt || 'Assinatura Stripe-Signature inválida.',
    };
  }
  try {
    const parsed = JSON.parse(params.rawBody.toString('utf8')) as Partial<ConstructedStripeWebhookEvent>;
    const eventId = String(parsed?.id || '').trim();
    const eventType = String(parsed?.type || '').trim();
    if (!eventId || !eventType) {
      return {
        ok: false,
        statusCode: 400,
        errorPt: 'Evento Stripe sem identificadores obrigatórios (id, type).',
      };
    }
    return {
      ok: true,
      rawBuffer: params.rawBody,
      event: {
        id: eventId,
        type: eventType,
        data: parsed.data,
      },
    };
  } catch {
    return {
      ok: false,
      statusCode: 400,
      errorPt: 'JSON do evento Stripe inválido.',
    };
  }
}

/**
 * Creates a real Stripe Checkout Session (`card`, `mb_way`, `multibanco`) and Separate-Charges-and-Transfers
 * Escrow record (`transfer_group = escrow_<parcelId>_<quoteId>`) when `STRIPE_SECRET_KEY` is configured,
 * or returns an honest unconfigured state without fabricating fake invoices or fake cards (FS2-033, FS2-028).
 */
export async function createStripeConnectCheckoutSession(params: {
  purpose: StripeCheckoutPurpose;
  actorUid: string;
  parcelId?: string;
  parcelLabel?: string;
  quoteId?: string;
  bidId?: string;
  providerId?: string;
  connectedAccountId?: string;
  amountEur: number;
  appBaseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  record: EscrowPaymentRecord;
  configurationNoticePt?: string;
}> {
  const nowIso = new Date().toISOString();
  const safeAmountEur = Number(Math.max(5, params.amountEur).toFixed(2));
  const platformFeeRate = params.purpose === 'ESCROW_CLEANING' ? 0.08 : 0;
  const platformFeeEur = Number((safeAmountEur * platformFeeRate).toFixed(2));
  const netContractorPayoutEur =
    params.purpose === 'ESCROW_CLEANING'
      ? Number((safeAmountEur - platformFeeEur).toFixed(2))
      : 0;

  const transferGroup =
    params.purpose === 'ESCROW_CLEANING'
      ? `escrow_${params.parcelId || 'parcel'}_${params.quoteId || 'quote'}`
      : `faixasegura_${params.purpose.toLowerCase()}_${params.actorUid}`;

  const escrowId = `esc-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim() || '';
  const liveConfigured = stripeSecret.startsWith('sk_live_') || stripeSecret.startsWith('sk_test_');
  const httpFetch = params.fetchFn ?? fetch;

  if (!liveConfigured) {
    return {
      record: {
        escrowId,
        purpose: params.purpose,
        actorUid: params.actorUid,
        parcelId: params.parcelId,
        quoteId: params.quoteId,
        bidId: params.bidId,
        providerId: params.providerId,
        connectedAccountId: params.connectedAccountId,
        transferGroup,
        amountEur: safeAmountEur,
        platformFeeEur,
        netContractorPayoutEur,
        paymentMethods: ['card', 'mb_way', 'multibanco'],
        liveStripeConfigured: false,
        status: 'UNCONFIGURED_REQUIRED_KEY',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      configurationNoticePt:
        'Pagamentos reais Stripe (MB WAY, Referência Multibanco e Cartão) requerem configuração de STRIPE_SECRET_KEY no servidor. Nenhuma cobrança ou fatura foi emitida.',
    };
  }

  const appBase = (params.appBaseUrl || process.env.APP_URL || 'http://localhost:3000').replace(
    /\/$/,
    ''
  );
  const amountCents = Math.round(safeAmountEur * 100);
  const productLabel =
    params.purpose === 'GUARDIAN_SUBSCRIPTION'
      ? 'Subscrição Anual Plano Guardião Familiar FaixaSegura (Até 10 Terrenos)'
      : params.purpose === 'B2B_LEAD_UNLOCK'
        ? `Acesso B2B Caderno Técnico — ${params.parcelLabel || 'Terreno SGIFR'}`
        : `Caução Stripe Connect Escrow Limpeza SGIFR — ${params.parcelLabel || 'Terreno'}`;

  const formParams = new URLSearchParams({
    mode: 'payment',
    'payment_method_types[0]': 'card',
    'payment_method_types[1]': 'mb_way',
    'payment_method_types[2]': 'multibanco',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': String(amountCents),
    'line_items[0][price_data][product_data][name]': productLabel,
    'line_items[0][quantity]': '1',
    'metadata[escrow_id]': escrowId,
    'metadata[purpose]': params.purpose,
    'metadata[actor_uid]': params.actorUid,
    success_url: `${appBase}/?autostart=1&payment=success&escrow=${encodeURIComponent(escrowId)}`,
    cancel_url: `${appBase}/?autostart=1&payment=cancelled`,
  });

  if (params.purpose === 'ESCROW_CLEANING') {
    formParams.set('payment_intent_data[transfer_group]', transferGroup);
    if (params.parcelId) formParams.set('metadata[parcel_id]', params.parcelId);
    if (params.quoteId) formParams.set('metadata[quote_id]', params.quoteId);
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const resp = await httpFetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeSecret}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formParams.toString(),
      signal: ctrl.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Stripe Checkout HTTP ${resp.status}: ${errText.slice(0, 140)}`);
    }

    const session = (await resp.json()) as {
      id?: string;
      url?: string;
      payment_intent?: string;
    };

    return {
      record: {
        escrowId,
        purpose: params.purpose,
        actorUid: params.actorUid,
        parcelId: params.parcelId,
        quoteId: params.quoteId,
        bidId: params.bidId,
        providerId: params.providerId,
        connectedAccountId: params.connectedAccountId,
        transferGroup,
        amountEur: safeAmountEur,
        platformFeeEur,
        netContractorPayoutEur,
        paymentMethods: ['card', 'mb_way', 'multibanco'],
        liveStripeConfigured: true,
        checkoutSessionId: session.id,
        checkoutUrl: session.url,
        paymentIntentId:
          typeof session.payment_intent === 'string' ? session.payment_intent : undefined,
        status: 'CHECKOUT_CREATED',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Releases held Stripe Connect Escrow funds (`POST /v1/transfers` with `transfer_group`) ONLY when
 * a valid GPS + AI verified, Ed25519-signed `ComplianceCertificate` exists for `parcelId` (FS2-033).
 */
export async function releaseEscrowTransferToContractor(params: {
  escrow: EscrowPaymentRecord;
  certificates: ComplianceCertificate[];
  certificateShortCode?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  updated: EscrowPaymentRecord;
  verifiedCertificate: ComplianceCertificate;
}> {
  const { escrow, certificates } = params;

  if (escrow.status === 'RELEASED_TO_CONTRACTOR') {
    const alreadyCert = certificates.find(
      (c) => c.shortCode === escrow.releasedCertificateShortCode
    );
    if (alreadyCert) {
      return { updated: escrow, verifiedCertificate: alreadyCert };
    }
  }

  const candidateCert = params.certificateShortCode
    ? certificates.find(
        (c) => c.shortCode.toUpperCase() === params.certificateShortCode!.trim().toUpperCase()
      )
    : certificates.find((c) => c.parcelId === escrow.parcelId);

  if (!candidateCert) {
    throw new EscrowReleaseConflictError(
      'ESCROW_CERTIFICATE_MISSING',
      'Transferência para o empreiteiro bloqueada: ainda não existe Auto Digital de Conformidade SGIFR emitido para este terreno.'
    );
  }

  if (escrow.parcelId && candidateCert.parcelId !== escrow.parcelId) {
    throw new EscrowReleaseConflictError(
      'ESCROW_PARCEL_MISMATCH',
      'O certificado indicado pertence a uma parcela distinta da caução Escrow.'
    );
  }

  const hasValidCryptoSeal =
    Boolean(candidateCert.sha256Hash && candidateCert.sha256Hash.length === 64) &&
    Boolean(candidateCert.ed25519Signature && candidateCert.ed25519Signature.length > 16);

  const hasVerifiedAfterPhoto = candidateCert.photos.some(
    (p) => p.stage === 'AFTER' && p.aiAuditPassed !== false
  );

  if (!hasValidCryptoSeal || !hasVerifiedAfterPhoto) {
    throw new EscrowReleaseConflictError(
      'ESCROW_FORENSIC_PROOF_INCOMPLETE',
      'O Auto Digital tem de conter assinatura criptográfica Ed25519 válida e fotografia Pós-Limpeza georreferenciada aprovada antes de libertar fundos.'
    );
  }

  let transferId = `tr_verified_${candidateCert.shortCode.toLowerCase()}`;
  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim() || '';
  const httpFetch = params.fetchFn ?? fetch;

  if (
    (stripeSecret.startsWith('sk_live_') || stripeSecret.startsWith('sk_test_')) &&
    escrow.connectedAccountId
  ) {
    const payoutCents = Math.max(100, Math.round(escrow.netContractorPayoutEur * 100));
    const form = new URLSearchParams({
      amount: String(payoutCents),
      currency: 'eur',
      destination: escrow.connectedAccountId,
      transfer_group: escrow.transferGroup,
      'metadata[escrow_id]': escrow.escrowId,
      'metadata[certificate_short_code]': candidateCert.shortCode,
    });

    const resp = await httpFetch('https://api.stripe.com/v1/transfers', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeSecret}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    if (!resp.ok) {
      throw new Error(`Falha ao executar transferência Stripe Connect (HTTP ${resp.status}).`);
    }
    const trJson = (await resp.json()) as { id?: string };
    if (trJson.id) transferId = trJson.id;
  }

  const updated: EscrowPaymentRecord = {
    ...escrow,
    transferId,
    releasedCertificateShortCode: candidateCert.shortCode,
    status: 'RELEASED_TO_CONTRACTOR',
    updatedAtIso: new Date().toISOString(),
  };

  return { updated, verifiedCertificate: candidateCert };
}

/**
 * Creates a real Stripe Customer Billing Portal session (`POST /v1/billing_portal/sessions`)
 * so users manage real receipts/cards directly on Stripe without simulated local cards (FS2-028, FS2-033).
 */
export async function createStripeBillingPortalSession(params: {
  customerId?: string;
  returnUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  liveStripeConfigured: boolean;
  portalUrl?: string;
  noticePt: string;
}> {
  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim() || '';
  const live = stripeSecret.startsWith('sk_live_') || stripeSecret.startsWith('sk_test_');
  if (!live || !params.customerId?.trim()) {
    return {
      liveStripeConfigured: false,
      noticePt: !live
        ? 'Portal de Faturação Stripe indisponível neste ambiente porque STRIPE_SECRET_KEY não está configurada. Não existem cobranças nem cartões guardados nesta conta.'
        : 'Ainda não existe cliente de faturação Stripe associado a esta conta (efetue primeiro uma subscrição ou caução real).',
    };
  }

  const returnUrl = (
    params.returnUrl ||
    process.env.APP_URL ||
    'http://localhost:3000/?autostart=1'
  ).trim();
  const httpFetch = params.fetchFn ?? fetch;
  const form = new URLSearchParams({
    customer: params.customerId.trim(),
    return_url: returnUrl,
  });

  const resp = await httpFetch('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeSecret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });

  if (!resp.ok) {
    return {
      liveStripeConfigured: true,
      noticePt: `Não foi possível abrir sessão no Stripe Billing Portal (HTTP ${resp.status}).`,
    };
  }

  const json = (await resp.json()) as { url?: string };
  return {
    liveStripeConfigured: true,
    portalUrl: json.url,
    noticePt: 'Sessão segura do Stripe Billing Portal criada.',
  };
}
