import express from 'express';
import { z } from 'zod';
import type { EscrowMilestoneState, ProviderQuoteBid } from '../../types/domain.ts';
import {
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
} from '../middlewares/security.ts';
import {
  auditProviderCredentials,
  crossCheckProviderAgainstPortalBase,
  evaluateHonestMunicipalityPartnerCoverage,
  fetchPortalBaseMunicipalityBenchmark,
} from '../services/providerVerificationService.ts';
import {
  EscrowReleaseConflictError,
  constructStripeWebhookEvent,
  createStripeBillingPortalSession,
  createStripeConnectCheckoutSession,
  isStripeLiveConfigured,
  releaseEscrowTransferToContractor,
} from '../services/stripeConnectEscrowService.ts';
import {
  buildOpenSslTsVerifyCommand,
  generateCertificateWalletPkpassZip,
  issueRfc3161TimestampToken,
  verifyRfc3161TimestampToken,
} from '../services/cryptoSigningService.ts';
import { appendGdprAuditEvent } from '../services/gdprComplianceService.ts';
import {
  resolveMunicipalityCatalogItem,
  resolvePublicBaseUrl,
  type ApiV1RouterDeps,
} from './routeHelpers.ts';

const ProviderVerifyBodySchema = z.object({
  nif: z.string().min(9).max(16),
  caeCode: z.string().min(4).max(10),
  icnfOperatorCode: z.string().max(40).optional(),
  rcInsurancePolicyNumber: z.string().max(60).optional(),
  hasRcInsurance: z.boolean().default(true),
});

const QuoteBidBodySchema = z.object({
  providerId: z.string().min(2).max(80),
  priceEur: z.number().min(80).max(250_000),
  estimatedDays: z.number().int().min(1).max(90),
  earliestStartDateIso: z.string().min(8).max(32).optional(),
  includesDebrisChipping: z.boolean().default(true),
  machinerySummaryPt: z.string().min(3).max(200).optional(),
  notesPt: z.string().max(500).optional(),
});

const EscrowTransitionBodySchema = z.object({
  action: z.enum(['SELECT_BID_AND_DEPOSIT_30', 'RELEASE_70_UPON_CERTIFICATE']),
  bidId: z.string().max(80).optional(),
  certificateShortCode: z.string().max(40).optional(),
});

const CheckoutCreateSchema = z.object({
  purpose: z
    .enum(['GUARDIAN_SUBSCRIPTION', 'B2B_LEAD_UNLOCK', 'ESCROW_CLEANING'])
    .default('ESCROW_CLEANING'),
  parcelId: z.string().max(128).optional(),
  quoteId: z.string().max(80).optional(),
  bidId: z.string().max(80).optional(),
  providerId: z.string().max(80).optional(),
  connectedAccountId: z.string().max(80).optional(),
  amountEur: z.number().min(5).max(250_000).optional(),
});

const EscrowReleaseSchema = z
  .object({
    certificateShortCode: z.string().max(40).optional(),
  })
  .optional();

const BillingPortalSchema = z
  .object({
    customerId: z.string().max(120).optional(),
    returnUrl: z.string().max(300).optional(),
  })
  .optional();

const processedWebhookEventIdsMemory = new Set<string>();

/**
 * Dedicated raw-body Stripe Webhook handler (`express.raw({ type: 'application/json' })`)
 * mounted BEFORE `express.json()` in `server.ts` (FS3-004).
 */
export function createStripeRawWebhookHandler(
  deps: Pick<ApiV1RouterDeps, 'escrowPaymentsStore' | 'auditLogStore' | 'repos'>
): express.RequestHandler {
  return async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : ((req as express.Request & { rawBody?: Buffer }).rawBody ?? null);

    const constructed = constructStripeWebhookEvent({
      rawBody,
      signatureHeader: req.get('stripe-signature') || undefined,
    });
    if (!constructed.ok) {
      res.status(constructed.statusCode).json({ error: constructed.errorPt });
      return;
    }

    const { event, rawBuffer } = constructed;
    const escrowId = event.data?.object?.metadata?.escrow_id;

    if (processedWebhookEventIdsMemory.has(event.id)) {
      res.status(200).json({ received: true, duplicate: true, eventId: event.id });
      return;
    }

    if (deps.repos) {
      const idem = await deps.repos.escrow.claimStripeWebhookEventIdempotent({
        eventId: event.id,
        eventType: event.type,
        rawPayload: rawBuffer,
        escrowId,
      });
      if (!idem.claimed) {
        processedWebhookEventIdsMemory.add(event.id);
        res.status(200).json({ received: true, duplicate: true, eventId: event.id });
        return;
      }
    }
    processedWebhookEventIdsMemory.add(event.id);

    const escrowPaymentsStore = deps.escrowPaymentsStore ?? [];
    const auditLogStore = deps.auditLogStore ?? [];

    if (
      (event.type === 'checkout.session.completed' || event.type === 'payment_intent.succeeded') &&
      escrowId
    ) {
      const target = escrowPaymentsStore.find((e) => e.escrowId === escrowId);
      if (target) {
        target.status =
          target.purpose === 'GUARDIAN_SUBSCRIPTION' ? 'SUBSCRIPTION_ACTIVE' : 'HELD_IN_ESCROW';
        target.paymentIntentId =
          typeof event.data?.object?.payment_intent === 'string'
            ? event.data.object.payment_intent
            : event.type === 'payment_intent.succeeded' && typeof event.data?.object?.id === 'string'
              ? event.data.object.id
              : target.paymentIntentId;
        target.updatedAtIso = new Date().toISOString();
        if (deps.repos) {
          await deps.repos.escrow.upsertEscrowChargeTransactional(target);
        }
      }
    }

    const auditEvt = appendGdprAuditEvent(auditLogStore, {
      actorUid: event.data?.object?.metadata?.actor_uid || 'stripe-webhook',
      eventType: 'STRIPE_WEBHOOK_PROCESSED',
      resourceId: escrowId || event.id,
      summaryPt: `Webhook Stripe verificado por HMAC-SHA256 sobre Buffer bruto (${event.type} · ${event.id}).`,
    });
    if (deps.repos) {
      await deps.repos.security.recordAuditEventTransactional(auditEvt);
    }

    res.json({ received: true, duplicate: false, eventId: event.id, eventType: event.type });
  };
}

/**
 * Bounded-Context Router: Marketplace Providers, Portal BASE Benchmarks, Stripe Connect Escrow,
 * Billing Portal, RFC 3161 Timestamp (.tsr) & Apple/Google Wallet (.pkpass) (FS3-002, FS3-004).
 */
export function createEscrowBillingRouter(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();
  const escrowPaymentsStore = deps.escrowPaymentsStore ?? [];
  const auditLogStore = deps.auditLogStore ?? [];

  router.get('/certificates/:shortCode/timestamp.tsr', async (req, res) => {
    const code = String(req.params.shortCode || '').trim().toUpperCase();
    const cert = deps.certificatesStore.find((c) => c.shortCode.toUpperCase() === code);
    if (!cert) {
      res.status(404).json({ error: 'Certificado não encontrado.' });
      return;
    }
    if (!cert.rfc3161TsrBase64) {
      const minted = await issueRfc3161TimestampToken(cert.sha256Hash, cert.issuedAt);
      cert.rfc3161TsrBase64 = minted.rfc3161TokenBase64;
      cert.rfc3161TimestampIso = minted.rfc3161TimestampIso;
      cert.rfc3161Authority = minted.rfc3161Authority;
      if (deps.repos) {
        await deps.repos.certificates.saveCertificateTransactional(cert);
      }
    }
    if (String(req.query.format || '').toLowerCase() === 'json') {
      const verification = verifyRfc3161TimestampToken({
        rfc3161TokenBase64: cert.rfc3161TsrBase64,
        expectedSha256Hex: cert.sha256Hash,
        ed25519PublicKeyPem: cert.ed25519PublicKeyPem,
      });
      res.json({
        shortCode: cert.shortCode,
        sha256Hash: cert.sha256Hash,
        rfc3161TimestampIso: cert.rfc3161TimestampIso,
        rfc3161Authority: cert.rfc3161Authority,
        rfc3161TsrBase64: cert.rfc3161TsrBase64,
        openSslVerifyCommand: buildOpenSslTsVerifyCommand(cert.shortCode).replace(
          '<SHA256_HEX>',
          cert.sha256Hash
        ),
        verification,
      });
      return;
    }
    const rawBytes = Buffer.from(cert.rfc3161TsrBase64, 'base64');
    res.setHeader('Content-Type', 'application/timestamp-reply');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${cert.shortCode.replace(/[^A-Za-z0-9_-]/g, '')}.tsr"`
    );
    res.send(rawBytes);
  });

  router.get('/certificates/:shortCode/wallet.pkpass', (req, res) => {
    const code = String(req.params.shortCode || '').trim().toUpperCase();
    const cert = deps.certificatesStore.find((c) => c.shortCode.toUpperCase() === code);
    if (!cert) {
      res
        .status(404)
        .json({ error: 'Certificado não encontrado para emissão de cartão Wallet.' });
      return;
    }
    const pkpassBytes = generateCertificateWalletPkpassZip(cert, resolvePublicBaseUrl(req));
    res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${cert.shortCode.replace(/[^A-Za-z0-9_-]/g, '')}.pkpass"`
    );
    res.send(Buffer.from(pkpassBytes));
  });

  router.post(
    '/providers/verify-credentials',
    mutationLimiter,
    validateZodBody(ProviderVerifyBodySchema),
    (req, res) => {
      const result = auditProviderCredentials(req.body);
      res.status(result.approved ? 200 : 422).json(result);
    }
  );

  router.get('/marketplace/providers', (req, res) => {
    const rawDico = String(req.query.dico || '').trim();
    const sandboxDemo =
      String(req.query.sandbox || '') === 'demo' || String(req.query.demo || '') === '1';

    if (!rawDico) {
      const enrichedAll = deps.providersStore.map((pr) => ({
        ...pr,
        portalBaseTrack: crossCheckProviderAgainstPortalBase(pr.nif),
      }));
      res.json({
        totalCount: enrichedAll.length,
        onboardingStatus:
          enrichedAll.length > 0 ? 'ACTIVE_PARTNERS' : 'RECRUITING_PARTNERS_24_48H',
        onboardingNoticePt:
          enrichedAll.length > 0
            ? `${enrichedAll.length} operadores florestais verificados registados no diretório nacional.`
            : 'Diretório em recrutamento ativo: registe o seu pedido para ativação prioritária em 24–48h.',
        providers: enrichedAll,
      });
      return;
    }

    const muni = resolveMunicipalityCatalogItem(rawDico);
    const coverage = evaluateHonestMunicipalityPartnerCoverage({
      municipality: muni.name,
      dico: muni.dico,
      providers: deps.providersStore,
    });
    const list =
      coverage.matchedProviders.length === 0 && sandboxDemo
        ? deps.providersStore.slice(0, 2)
        : coverage.matchedProviders;

    res.json({
      dico: muni.dico,
      municipality: muni.name,
      matchedProvidersCount: coverage.matchedProvidersCount,
      onboardingStatus: coverage.onboardingStatus,
      onboardingNoticePt: coverage.onboardingNoticePt,
      demoFallbackUsed: coverage.matchedProviders.length === 0 && sandboxDemo,
      providers: list.map((pr) => ({
        ...pr,
        portalBaseTrack: crossCheckProviderAgainstPortalBase(pr.nif),
      })),
    });
  });

  router.get('/marketplace/base-reference-prices', async (req, res) => {
    const rawDico = String(req.query.dico || '1111').trim();
    const muni = resolveMunicipalityCatalogItem(rawDico);
    const cleanAreaM2 = Math.max(200, Math.min(200_000, Number(req.query.areaM2) || 1850));
    const slopePct = Math.max(0, Math.min(85, Number(req.query.slopePct) || 16));
    const includeDebris = String(req.query.includeDebris ?? 'true') !== 'false';

    const benchmark = await fetchPortalBaseMunicipalityBenchmark({
      dico: muni.dico,
      municipality: muni.name,
      district: muni.district,
      cleanAreaM2,
      slopePct,
      includeDebris,
    });
    res.json(benchmark);
  });

  router.post(
    '/quotes/:id/bids',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(QuoteBidBodySchema),
    async (req, res) => {
      const lead = deps.quotesStore.find((q) => q.id === req.params.id);
      if (!lead) {
        res.status(404).json({ error: 'Pedido de orçamento não encontrado.' });
        return;
      }
      const body = req.body as z.infer<typeof QuoteBidBodySchema>;
      const provider =
        deps.providersStore.find((p) => p.id === body.providerId) ?? deps.providersStore[0];
      if (!provider) {
        res.status(404).json({ error: 'Operador florestal verificado não encontrado.' });
        return;
      }

      const bids: ProviderQuoteBid[] = Array.isArray(lead.bids) ? [...lead.bids] : [];
      const newBid: ProviderQuoteBid = {
        id: `bid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        quoteId: lead.id,
        providerId: provider.id,
        providerName: provider.companyName,
        providerNif: provider.nif,
        providerRating: provider.rating,
        hasIcnfCredential: provider.hasIcnfOakCredential,
        priceEur: Math.round(body.priceEur),
        estimatedDays: body.estimatedDays,
        earliestStartDateIso:
          body.earliestStartDateIso ||
          new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10),
        includesDebrisChipping: body.includesDebrisChipping,
        machinerySummaryPt:
          body.machinerySummaryPt || provider.machinery[0] || 'Equipa Apeada Certificada',
        notesPt:
          body.notesPt ||
          'Inclui relatório fotográfico georreferenciado para Certificado SGIFR.',
        createdAtIso: new Date().toISOString(),
      };

      const existingIdx = bids.findIndex((b) => b.providerId === provider.id);
      if (existingIdx !== -1) bids[existingIdx] = newBid;
      else bids.push(newBid);
      lead.bids = bids.slice(0, 5);
      if (!lead.unlockedByProviderIds.includes(provider.id)) {
        lead.unlockedByProviderIds.push(provider.id);
      }
      if (lead.status === 'OPEN') lead.status = 'QUOTED';

      await deps.persistQuoteLead(lead);
      if (deps.repos) await deps.repos.certificates.upsertQuoteLeadTransactional(lead);
      res.status(201).json({ lead, bid: newBid });
    }
  );

  router.post(
    '/quotes/:id/escrow',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(EscrowTransitionBodySchema),
    async (req, res) => {
      const lead = deps.quotesStore.find((q) => q.id === req.params.id);
      if (!lead) {
        res.status(404).json({ error: 'Pedido de orçamento não encontrado.' });
        return;
      }
      const body = req.body as z.infer<typeof EscrowTransitionBodySchema>;
      const bids = lead.bids ?? [];

      if (body.action === 'SELECT_BID_AND_DEPOSIT_30') {
        const chosenBid =
          (body.bidId ? bids.find((b) => b.id === body.bidId) : undefined) ?? bids[0];
        if (!chosenBid) {
          res
            .status(400)
            .json({ error: 'Selecione uma proposta válida antes de constituir caução Escrow.' });
          return;
        }
        const total = chosenBid.priceEur;
        const deposit30 = Math.round(total * 0.3);
        const completion70 = total - deposit30;
        const stripeLive = Boolean(process.env.STRIPE_SECRET_KEY?.trim());
        const escrow: EscrowMilestoneState = {
          status: 'ADJUDICATED_30_HELD',
          selectedBidId: chosenBid.id,
          totalAgreedEur: total,
          upfrontDeposit30Eur: deposit30,
          completionRelease70Eur: completion70,
          adjudicatedAtIso: new Date().toISOString(),
          paymentRailLabelPt: stripeLive
            ? 'Stripe Connect Escrow Caução 30%/70%'
            : 'Conta Caução Operacional FaixaSegura (30% Adjudicação / 70% Certificado)',
        };
        lead.escrow = escrow;
        lead.status = 'COMPLETED';
        await deps.persistQuoteLead(lead);
        if (deps.repos) await deps.repos.certificates.upsertQuoteLeadTransactional(lead);
        res.json({ lead, escrow });
        return;
      }

      if (!lead.escrow || lead.escrow.status === 'AWAITING_BIDS') {
        res.status(400).json({
          error: 'Não existe caução de 30% ativa para libertar os restantes 70%.',
        });
        return;
      }
      const matchedCert = body.certificateShortCode
        ? deps.certificatesStore.find(
            (c) => c.shortCode.toUpperCase() === body.certificateShortCode!.trim().toUpperCase()
          )
        : deps.certificatesStore.find((c) => c.parcelId === lead.parcelId);

      if (!matchedCert) {
        res.status(422).json({
          error:
            'A tranche final de 70% só pode ser libertada após emissão de Certificado Criptográfico SGIFR válido para este terreno.',
        });
        return;
      }
      lead.escrow = {
        ...lead.escrow,
        status: 'COMPLETED_100_RELEASED',
        releasedCertificateShortCode: matchedCert.shortCode,
        releasedAtIso: new Date().toISOString(),
      };
      await deps.persistQuoteLead(lead);
      if (deps.repos) await deps.repos.certificates.upsertQuoteLeadTransactional(lead);
      res.json({ lead, escrow: lead.escrow });
    }
  );

  router.get('/payments/escrow', requireAuthenticatedActor, (req, res) => {
    const parcelId = typeof req.query.parcelId === 'string' ? req.query.parcelId : undefined;
    const actorUid = req.actor?.uid;
    const records = escrowPaymentsStore.filter((r) => {
      if (parcelId && r.parcelId !== parcelId) return false;
      if (actorUid && !req.actor?.isAdmin && r.actorUid !== actorUid) return false;
      return true;
    });
    res.json({
      liveStripeConfigured: isStripeLiveConfigured(),
      supportedPaymentMethods: ['card', 'mb_way', 'multibanco'],
      records,
    });
  });

  router.post(
    '/payments/checkout-session',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CheckoutCreateSchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof CheckoutCreateSchema>;
      const actorUid = req.actor?.uid || 'authenticated-owner';
      const lead = body.quoteId
        ? deps.quotesStore.find((q) => q.id === body.quoteId)
        : deps.quotesStore.find((q) => q.parcelId === body.parcelId) ?? deps.quotesStore[0];
      const parcel = body.parcelId
        ? deps.parcelsStore.find((p) => p.id === body.parcelId)
        : lead
          ? deps.parcelsStore.find((p) => p.id === lead.parcelId)
          : deps.parcelsStore[0];
      const chosenBid =
        body.bidId && lead?.bids
          ? lead.bids.find((b) => b.id === body.bidId)
          : lead?.bids?.[0];

      const defaultGuardianPrice = Number(process.env.STRIPE_GUARDIAN_PRICE_EUR) || 14.9;
      const resolvedAmountEur =
        body.amountEur ??
        (body.purpose === 'GUARDIAN_SUBSCRIPTION'
          ? defaultGuardianPrice
          : body.purpose === 'B2B_LEAD_UNLOCK'
            ? 9.5
            : chosenBid?.priceEur ?? 420);

      try {
        const created = await createStripeConnectCheckoutSession({
          purpose: body.purpose,
          actorUid,
          parcelId: parcel?.id ?? body.parcelId,
          parcelLabel: parcel?.label,
          quoteId: lead?.id ?? body.quoteId,
          bidId: chosenBid?.id ?? body.bidId,
          providerId: chosenBid?.providerId ?? body.providerId,
          connectedAccountId: body.connectedAccountId,
          amountEur: resolvedAmountEur,
          appBaseUrl: resolvePublicBaseUrl(req),
        });

        if (deps.repos) {
          await deps.repos.escrow.upsertEscrowChargeTransactional(created.record);
        } else {
          escrowPaymentsStore.unshift(created.record);
        }

        const auditEvent = appendGdprAuditEvent(auditLogStore, {
          actorUid,
          actorEmail: req.actor?.email,
          eventType: 'STRIPE_CHECKOUT_INITIATED',
          resourceId: created.record.escrowId,
          summaryPt: created.record.liveStripeConfigured
            ? `Sessão real Stripe Checkout (${body.purpose}, ${created.record.amountEur.toFixed(2)} €) criada via Cartão / MB WAY / Multibanco.`
            : `Tentativa de Checkout (${body.purpose}, ${created.record.amountEur.toFixed(2)} €) registada — aguarda configuração STRIPE_SECRET_KEY no servidor.`,
        });
        if (deps.repos) {
          await deps.repos.security.recordAuditEventTransactional(auditEvent);
        }

        res.status(created.record.liveStripeConfigured ? 201 : 200).json({
          liveStripe: created.record.liveStripeConfigured,
          paymentMethods: created.record.paymentMethods,
          deposit30Eur: Number((created.record.amountEur * 0.3).toFixed(2)),
          escrow: created.record,
          checkoutSessionId: created.record.checkoutSessionId,
          checkoutUrl: created.record.checkoutUrl,
          configurationNoticePt: created.configurationNoticePt,
        });
      } catch (err) {
        res.status(502).json({
          error:
            err instanceof Error ? err.message : 'Erro ao comunicar com a API Stripe Checkout.',
        });
      }
    }
  );

  router.post(
    '/payments/escrow/:escrowId/release',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(EscrowReleaseSchema),
    async (req, res) => {
      const escrowIdx = escrowPaymentsStore.findIndex((e) => e.escrowId === req.params.escrowId);
      if (escrowIdx === -1) {
        res
          .status(404)
          .json({ error: 'Registo de caução Stripe Connect Escrow não encontrado.' });
        return;
      }
      const body = (req.body ?? {}) as { certificateShortCode?: string };
      try {
        const result = await releaseEscrowTransferToContractor({
          escrow: escrowPaymentsStore[escrowIdx],
          certificates: deps.certificatesStore,
          certificateShortCode: body.certificateShortCode,
        });
        escrowPaymentsStore[escrowIdx] = result.updated;
        if (deps.repos) {
          await deps.repos.escrow.upsertEscrowChargeTransactional(result.updated);
        }

        const auditEvent = appendGdprAuditEvent(auditLogStore, {
          actorUid: req.actor?.uid || result.updated.actorUid,
          actorEmail: req.actor?.email,
          eventType: 'ESCROW_RELEASED',
          resourceId: result.updated.escrowId,
          summaryPt: `Fundos Escrow (${result.updated.netContractorPayoutEur.toFixed(2)} € líquidos) libertados ao empreiteiro mediante Certificado Ed25519 #${result.verifiedCertificate.shortCode}.`,
        });
        if (deps.repos) {
          await deps.repos.security.recordAuditEventTransactional(auditEvent);
        }

        res.json({
          released: true,
          escrow: result.updated,
          verifiedCertificateShortCode: result.verifiedCertificate.shortCode,
        });
      } catch (err) {
        if (err instanceof EscrowReleaseConflictError) {
          res.status(409).json({ error: err.message, code: err.code });
          return;
        }
        res.status(502).json({
          error:
            err instanceof Error ? err.message : 'Falha ao transferir fundos Stripe Connect.',
        });
      }
    }
  );

  // Primary raw-body Stripe webhook route is mounted BEFORE express.json() in server.ts (FS3-004).
  router.post('/payments/webhook', createStripeRawWebhookHandler(deps));

  router.post(
    '/billing/portal-session',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(BillingPortalSchema),
    async (req, res) => {
      const body = (req.body ?? {}) as { customerId?: string; returnUrl?: string };
      const session = await createStripeBillingPortalSession({
        customerId: body.customerId,
        returnUrl: body.returnUrl,
      });
      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid: req.actor?.uid || 'authenticated-owner',
        actorEmail: req.actor?.email,
        eventType: 'BILLING_PORTAL_OPENED',
        resourceId: `billing-portal-${Date.now()}`,
        summaryPt: session.portalUrl
          ? 'Sessão autenticada do Stripe Billing Portal aberta.'
          : 'Consulta de faturação efetuada (nenhum cartão ou fatura registada na conta).',
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }
      res.json(session);
    }
  );

  return router;
}
