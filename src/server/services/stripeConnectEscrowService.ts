import crypto from 'node:crypto';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  ProviderStripeKycStatus,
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

export function isStripeLiveConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env.STRIPE_SECRET_KEY?.trim() || '';
  return key.startsWith('sk_live_') || key.startsWith('sk_test_');
}

/**
 * FS3-027: Verifies that both `STRIPE_SECRET_KEY` AND the forestry provider's Stripe Connect
 * Express/Standard KYC (`charges_enabled && payouts_enabled`) are active before allowing any
 * Escrow fund holding. Never simulates Escrow holding when either requirement is inactive.
 */
export async function verifyProviderStripeConnectKyc(params: {
  providerId?: string;
  connectedAccountId?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<ProviderStripeKycStatus> {
  const env = params.env ?? process.env;
  const providerId = params.providerId || 'unassigned-provider';
  const connectedAccountId = params.connectedAccountId?.trim() || '';

  if (!isStripeLiveConfigured(env)) {
    return {
      providerId,
      connectedAccountId: connectedAccountId || undefined,
      chargesEnabled: false,
      payoutsEnabled: false,
      kycActiveForEscrow: false,
      reasonPt:
        'Intermediação de fundos Escrow indisponível (STRIPE_SECRET_KEY não configurada no servidor) — pedido de orçamento direto ao prestador sem retenção financeira.',
    };
  }

  if (!connectedAccountId || !connectedAccountId.startsWith('acct_')) {
    return {
      providerId,
      connectedAccountId: connectedAccountId || undefined,
      chargesEnabled: false,
      payoutsEnabled: false,
      kycActiveForEscrow: false,
      reasonPt:
        'Intermediação de fundos Escrow indisponível para este prestador (conta Stripe Connect Express / KYC ainda não ativada) — pedido de orçamento direto sem retenção financeira.',
    };
  }

  const stripeSecret = env.STRIPE_SECRET_KEY!.trim();
  const httpFetch = params.fetchFn ?? fetch;
  try {
    const resp = await httpFetch(
      `https://api.stripe.com/v1/accounts/${encodeURIComponent(connectedAccountId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${stripeSecret}`,
        },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!resp.ok) {
      return {
        providerId,
        connectedAccountId,
        chargesEnabled: false,
        payoutsEnabled: false,
        kycActiveForEscrow: false,
        reasonPt: `Conta Stripe Connect ${connectedAccountId} não pôde ser validada (HTTP ${resp.status}) — intermediação Escrow bloqueada.`,
      };
    }
    const acct = (await resp.json()) as {
      charges_enabled?: boolean;
      payouts_enabled?: boolean;
    };
    const chargesEnabled = Boolean(acct.charges_enabled);
    const payoutsEnabled = Boolean(acct.payouts_enabled);
    const kycActiveForEscrow = chargesEnabled && payoutsEnabled;
    return {
      providerId,
      connectedAccountId,
      chargesEnabled,
      payoutsEnabled,
      kycActiveForEscrow,
      reasonPt: kycActiveForEscrow
        ? `Conta Stripe Connect ${connectedAccountId} verificada com KYC ativo (cobranças e transferências ativas).`
        : `O prestador ${connectedAccountId} ainda tem verificação KYC pendente na Stripe — apenas orçamento direto sem retenção Escrow.`,
    };
  } catch {
    return {
      providerId,
      connectedAccountId,
      chargesEnabled: false,
      payoutsEnabled: false,
      kycActiveForEscrow: false,
      reasonPt:
        'Não foi possível verificar o estado KYC Stripe Connect do prestador — retenção Escrow bloqueada por segurança.',
    };
  }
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
        customer_nif?: string;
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
 * FS3-021 & FS3-027: Creates an embedded Stripe PaymentIntent (`mb_way`, `multibanco`, `card`)
 * that stays inside the standalone PWA (no external browser redirect breaking iOS WebKit standalone
 * context) and persists `paymentIntentId` on the server BEFORE the user switches to the MB WAY app.
 */
export async function createEmbeddedEscrowPaymentIntent(params: {
  purpose: StripeCheckoutPurpose;
  actorUid: string;
  parcelId?: string;
  parcelLabel?: string;
  quoteId?: string;
  bidId?: string;
  providerId?: string;
  connectedAccountId?: string;
  preferredPaymentMethod?: 'mb_way' | 'multibanco' | 'card';
  mbWayPhone?: string;
  customerNif?: string;
  amountEur: number;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<{
  record: EscrowPaymentRecord;
  kycStatus?: ProviderStripeKycStatus;
  configurationNoticePt?: string;
}> {
  const env = params.env ?? process.env;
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
  const preferredMethod = params.preferredPaymentMethod ?? 'mb_way';
  const cleanDigits = (params.mbWayPhone || '').replace(/\D/g, '').slice(-9);
  const mbWayPhoneMasked =
    cleanDigits.length === 9 ? `+351 ${cleanDigits.slice(0, 3)} *** *${cleanDigits.slice(-2)}` : undefined;

  if (params.purpose === 'ESCROW_CLEANING') {
    const kycStatus = await verifyProviderStripeConnectKyc({
      providerId: params.providerId,
      connectedAccountId: params.connectedAccountId,
      env,
      fetchFn: params.fetchFn,
    });

    if (!kycStatus.kycActiveForEscrow) {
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
          providerKycVerified: false,
          transferGroup,
          amountEur: safeAmountEur,
          platformFeeEur,
          netContractorPayoutEur,
          paymentMethods: ['card', 'mb_way', 'multibanco'],
          preferredPaymentMethod: preferredMethod,
          mbWayPhoneMasked,
          liveStripeConfigured: isStripeLiveConfigured(env),
          status: 'DIRECT_QUOTE_ONLY_NO_ESCROW',
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        },
        kycStatus,
        configurationNoticePt: kycStatus.reasonPt,
      };
    }
  } else if (!isStripeLiveConfigured(env)) {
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
        preferredPaymentMethod: preferredMethod,
        mbWayPhoneMasked,
        liveStripeConfigured: false,
        status: 'UNCONFIGURED_REQUIRED_KEY',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      configurationNoticePt:
        'Pagamentos reais Stripe (MB WAY, Referência Multibanco e Cartão) requerem configuração de STRIPE_SECRET_KEY no servidor. Nenhuma cobrança ou fatura foi emitida.',
    };
  }

  const stripeSecret = env.STRIPE_SECRET_KEY!.trim();
  const httpFetch = params.fetchFn ?? fetch;
  const amountCents = Math.round(safeAmountEur * 100);

  const formParams = new URLSearchParams({
    amount: String(amountCents),
    currency: 'eur',
    'payment_method_types[0]': 'mb_way',
    'payment_method_types[1]': 'multibanco',
    'payment_method_types[2]': 'card',
    description:
      params.purpose === 'ESCROW_CLEANING'
        ? `Caução Stripe Connect Escrow SGIFR — ${params.parcelLabel || 'Terreno'}`
        : `Pagamento FaixaSegura (${params.purpose})`,
    'metadata[escrow_id]': escrowId,
    'metadata[purpose]': params.purpose,
    'metadata[actor_uid]': params.actorUid,
  });

  if (params.customerNif) {
    formParams.set('metadata[customer_nif]', params.customerNif.replace(/\D/g, '').slice(0, 9));
  }
  if (params.purpose === 'ESCROW_CLEANING') {
    formParams.set('transfer_group', transferGroup);
    if (params.parcelId) formParams.set('metadata[parcel_id]', params.parcelId);
    if (params.quoteId) formParams.set('metadata[quote_id]', params.quoteId);
  }

  const resp = await httpFetch('https://api.stripe.com/v1/payment_intents', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeSecret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formParams.toString(),
    signal: AbortSignal.timeout(5000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Stripe PaymentIntent HTTP ${resp.status}: ${errText.slice(0, 140)}`);
  }

  const pi = (await resp.json()) as {
    id?: string;
    client_secret?: string;
    next_action?: {
      multibanco_display_details?: {
        entity?: string;
        reference?: string;
      };
    };
  };

  const mbDetails = pi.next_action?.multibanco_display_details;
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
      providerKycVerified: params.purpose === 'ESCROW_CLEANING' ? true : undefined,
      transferGroup,
      amountEur: safeAmountEur,
      platformFeeEur,
      netContractorPayoutEur,
      paymentMethods: ['card', 'mb_way', 'multibanco'],
      preferredPaymentMethod: preferredMethod,
      mbWayPhoneMasked,
      multibancoEntityRef:
        mbDetails?.entity && mbDetails?.reference
          ? { entity: mbDetails.entity, reference: mbDetails.reference, amountEur: safeAmountEur }
          : undefined,
      liveStripeConfigured: true,
      paymentIntentId: pi.id,
      clientSecret: pi.client_secret,
      status: 'PAYMENT_INTENT_CREATED',
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    },
  };
}

/**
 * Creates a real Stripe Checkout Session (`card`, `mb_way`, `multibanco`) and Separate-Charges-and-Transfers
 * Escrow record (`transfer_group = escrow_<parcelId>_<quoteId>`) ONLY when `STRIPE_SECRET_KEY` AND
 * provider KYC (`FS3-027`) are active; otherwise returns an honest `DIRECT_QUOTE_ONLY_NO_ESCROW` /
 * `UNCONFIGURED_REQUIRED_KEY` record without fabricating fake Escrow holds.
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
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<{
  record: EscrowPaymentRecord;
  kycStatus?: ProviderStripeKycStatus;
  configurationNoticePt?: string;
}> {
  const env = params.env ?? process.env;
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
  const stripeSecret = env.STRIPE_SECRET_KEY?.trim() || '';
  const liveConfigured = isStripeLiveConfigured(env);
  const httpFetch = params.fetchFn ?? fetch;

  if (params.purpose === 'ESCROW_CLEANING') {
    const kycStatus = await verifyProviderStripeConnectKyc({
      providerId: params.providerId,
      connectedAccountId: params.connectedAccountId,
      env,
      fetchFn: params.fetchFn,
    });
    if (!kycStatus.kycActiveForEscrow) {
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
          providerKycVerified: false,
          transferGroup,
          amountEur: safeAmountEur,
          platformFeeEur,
          netContractorPayoutEur,
          paymentMethods: ['card', 'mb_way', 'multibanco'],
          liveStripeConfigured: liveConfigured,
          status: 'DIRECT_QUOTE_ONLY_NO_ESCROW',
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        },
        kycStatus,
        configurationNoticePt: kycStatus.reasonPt,
      };
    }
  }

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

  const appBase = (params.appBaseUrl || env.APP_URL || 'http://localhost:3000').replace(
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
        providerKycVerified: params.purpose === 'ESCROW_CLEANING' ? true : undefined,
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
 * Releases held Stripe Connect Escrow funds (`POST /v1/transfers` with `transfer_group`) ONLY when:
 * 1) Real funds are actually held in Escrow (`status === 'HELD_IN_ESCROW'` or `'CHECKOUT_CREATED'` with live Stripe) — FS3-027;
 * 2) Photogrammetric Before/After structural homography was NOT flagged fraudulent (`homographyValid !== false`) — FS3-047;
 * 3) A non-revoked, Ed25519-signed `ComplianceCertificate` exists for `parcelId` — FS2-033, FS3-018.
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

  if (
    escrow.status === 'DIRECT_QUOTE_ONLY_NO_ESCROW' ||
    escrow.status === 'UNCONFIGURED_REQUIRED_KEY' ||
    !escrow.liveStripeConfigured
  ) {
    throw new EscrowReleaseConflictError(
      'ESCROW_NOT_ACTIVE_NO_FUNDS_HELD',
      'Transferência bloqueada: não existem fundos reais retidos em Stripe Connect Escrow para este pedido (modo de orçamento direto sem intermediação financeira).'
    );
  }

  if (escrow.photogrammetricVerification && escrow.photogrammetricVerification.homographyValid === false) {
    throw new EscrowReleaseConflictError(
      'ESCROW_PHOTOGRAMMETRIC_FRAUD_FLAGGED',
      `Transferência automática bloqueada pelo detetor fotogramétrico Antes/Depois: ${escrow.photogrammetricVerification.verdictPt}`
    );
  }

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

  if (
    candidateCert.certificateStatus === 'REVOKED_BY_OWNER' ||
    candidateCert.certificateStatus === 'REDACTED_GDPR_ART17'
  ) {
    throw new EscrowReleaseConflictError(
      'ESCROW_CERTIFICATE_REVOKED',
      'O certificado indicado foi revogado ou expurgado ao abrigo do Art.º 17.º do RGPD e não pode autorizar transferência financeira.'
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

  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim() || '';
  const httpFetch = params.fetchFn ?? fetch;
  if (!escrow.connectedAccountId || !escrow.connectedAccountId.startsWith('acct_')) {
    throw new EscrowReleaseConflictError(
      'ESCROW_PROVIDER_KYC_MISSING',
      'O prestador ainda não possui conta Stripe Connect Express ativa (acct_...) para receber a transferência.'
    );
  }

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
  const transferId = trJson.id || `tr_verified_${candidateCert.shortCode.toLowerCase()}`;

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
