import express from 'express';
import { z } from 'zod';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  ForestryProvider,
  GdprAuditEvent,
  GeohashGroupBuyCircle,
  NeighborComplaintRecord,
  ParcelCollaborator,
  ParcelRecord,
  QuoteLead,
  RevokedCertificateHashRecord,
  VillageDbscanClusterBundle,
} from '../../types/domain.ts';
import { MUNICIPALITIES } from '../../data/seedCatalog.ts';
import { findMunicipalityBySlugOrDico } from '../../data/portugalAdminCatalog.ts';
import { dispatchTelegramAlert } from '../../lib/serverInfraAndNotifications.ts';
import {
  buildGeohashGroupBuyCircle,
  encodeGeohash,
  runDbscanParcelClusteringEpsg3763,
  type GroupBuyParticipantEntry,
} from '../../lib/villageGroupBuyEngine.ts';
import {
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
} from '../middlewares/security.ts';
import {
  crossCheckProviderAgainstPortalBase,
  evaluateHonestMunicipalityPartnerCoverage,
  fetchPortalBaseMunicipalityBenchmark,
} from '../services/providerVerificationService.ts';
import {
  EscrowReleaseConflictError,
  createStripeBillingPortalSession,
  createStripeConnectCheckoutSession,
  isStripeLiveConfigured,
  releaseEscrowTransferToContractor,
  verifyStripeWebhookSignature,
} from '../services/stripeConnectEscrowService.ts';
import {
  acceptSignedCollaboratorInvite,
  appendGdprAuditEvent,
  buildGdprPortabilityZipArchive,
  createSignedCollaboratorInvite,
  executeGdprRightToErasure,
  verifyAuditChainIntegrity,
} from '../services/gdprComplianceService.ts';
import { createGtfB2gRouter } from './gtfB2gRouter.ts';

export interface Sprint5PlatformRouterDeps {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  neighborComplaintsStore: NeighborComplaintRecord[];
  providersStore: ForestryProvider[];
  quotesStore: QuoteLead[];
  collaboratorsStore: ParcelCollaborator[];
  escrowPaymentsStore: EscrowPaymentRecord[];
  groupBuyLeadsStore: GroupBuyParticipantEntry[];
  clusterBundlesStore: VillageDbscanClusterBundle[];
  auditLogStore: GdprAuditEvent[];
  revokedCertificateHashesStore: RevokedCertificateHashRecord[];
  persistQuoteLead: (lead: QuoteLead) => Promise<boolean>;
}

const CollaboratorInviteSchema = z.object({
  collaboratorEmail: z.string().email().max(160),
  collaboratorName: z.string().min(2).max(120),
  role: z.enum(['HEAD_OF_ESTATE', 'CO_HEIR', 'FAMILY_GUARDIAN']),
  telegramChatId: z.string().max(64).optional(),
});

const CollaboratorAcceptSchema = z.object({
  inviteToken: z.string().min(12).max(1024),
});

const CoheirApproveQuoteSchema = z.object({
  collaboratorEmail: z.string().email().max(160).optional(),
});

const GroupBuyJoinSchema = z.object({
  parcelId: z.string().min(2).max(128),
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

export function createSprint5PlatformRouter(deps: Sprint5PlatformRouterDeps): express.Router {
  const router = express.Router();

  // Mount B2G Municipal GTF Triage & 1-Click QGIS ZIP Router at `/gtf` (FS2-034)
  router.use(
    '/gtf',
    createGtfB2gRouter({
      parcelsStore: deps.parcelsStore,
      certificatesStore: deps.certificatesStore,
      neighborComplaintsStore: deps.neighborComplaintsStore,
    })
  );

  // ==================== 1. MARKETPLACE PROVIDERS & PORTAL BASE (FS2-026, FS2-058) ====================
  router.get('/marketplace/providers', (req, res) => {
    const rawDico = String(req.query.dico || '').trim();
    const demoMode = String(req.query.demo || '') === '1';

    if (!rawDico) {
      const enrichedAll = deps.providersStore.map((pr) => ({
        ...pr,
        portalBaseTrack: crossCheckProviderAgainstPortalBase(pr.nif),
      }));
      res.json({
        totalCount: enrichedAll.length,
        onboardingStatus: 'ACTIVE_PARTNERS',
        onboardingNoticePt: `${enrichedAll.length} operadores florestais verificados registados no diretório nacional.`,
        providers: enrichedAll,
      });
      return;
    }

    const muni =
      findMunicipalityBySlugOrDico(rawDico) ??
      MUNICIPALITIES.find((m) => m.dico === rawDico.padStart(4, '0'));
    const muniName = muni?.name ?? `Concelho ${rawDico}`;
    const dico = muni?.dico ?? rawDico.padStart(4, '0');

    const coverage = evaluateHonestMunicipalityPartnerCoverage({
      municipality: muniName,
      dico,
      providers: deps.providersStore,
    });

    const list =
      coverage.matchedProviders.length === 0 && demoMode
        ? deps.providersStore.slice(0, 2)
        : coverage.matchedProviders;

    res.json({
      dico,
      municipality: muniName,
      matchedProvidersCount: coverage.matchedProvidersCount,
      onboardingStatus: coverage.onboardingStatus,
      onboardingNoticePt: coverage.onboardingNoticePt,
      demoFallbackUsed: coverage.matchedProviders.length === 0 && demoMode,
      providers: list.map((pr) => ({
        ...pr,
        portalBaseTrack: crossCheckProviderAgainstPortalBase(pr.nif),
      })),
    });
  });

  router.get('/marketplace/base-reference-prices', async (req, res) => {
    const rawDico = String(req.query.dico || '1111').trim();
    const muni =
      findMunicipalityBySlugOrDico(rawDico) ??
      MUNICIPALITIES.find((m) => m.dico === rawDico.padStart(4, '0')) ??
      MUNICIPALITIES[0];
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

  // ==================== 2. NEIGHBORHOOD RADAR GEOHASH6 & DBSCAN CLUSTERS (FS2-051, FS2-055) ====================
  router.get('/marketplace/group-buy', (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const dicoFilter = String(req.query.dico || '').trim();
    const protocol = req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    const appBaseUrl = (process.env.APP_URL || `${protocol}://${host}`).replace(/\/$/, '');

    const anchor =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      (dicoFilter
        ? deps.parcelsStore.find((p) => p.dico === dicoFilter.padStart(4, '0'))
        : undefined) ??
      deps.parcelsStore[0];

    const activeCircle = buildGeohashGroupBuyCircle({
      anchorParcel: anchor,
      allParcels: deps.parcelsStore,
      explicitEntries: deps.groupBuyLeadsStore,
      appBaseUrl,
    });

    // Build all active diffuse `geohash6` cells for MapZonesView radar overlay without exposing parcel shapes
    const seenGeohashes = new Set<string>();
    const mapCircles: GeohashGroupBuyCircle[] = [];
    for (const p of deps.parcelsStore) {
      const gh = encodeGeohash(p.spatial.centroidWgs84.lat, p.spatial.centroidWgs84.lon, 6);
      if (seenGeohashes.has(gh)) continue;
      seenGeohashes.add(gh);
      mapCircles.push(
        buildGeohashGroupBuyCircle({
          anchorParcel: p,
          allParcels: deps.parcelsStore,
          explicitEntries: deps.groupBuyLeadsStore,
          appBaseUrl,
        })
      );
    }

    res.json({
      activeCircle,
      mapCircles,
    });
  });

  router.post(
    '/marketplace/group-buy/join',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(GroupBuyJoinSchema),
    (req, res) => {
      const { parcelId } = req.body as z.infer<typeof GroupBuyJoinSchema>;
      const parcel = deps.parcelsStore.find((p) => p.id === parcelId) ?? deps.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada para adesão ao grupo de aldeia.' });
        return;
      }

      const geohash6 = encodeGeohash(
        parcel.spatial.centroidWgs84.lat,
        parcel.spatial.centroidWgs84.lon,
        6
      );
      const actorUid = req.actor?.uid || 'local-owner';

      const alreadyIdx = deps.groupBuyLeadsStore.findIndex(
        (e) => e.geohash6 === geohash6 && e.parcelId === parcel.id
      );
      const entry: GroupBuyParticipantEntry = {
        geohash6,
        parcelId: parcel.id,
        dico: parcel.dico,
        municipality: parcel.municipality,
        parish: parcel.parish,
        mandatoryCleanAreaM2: parcel.spatial.mandatoryCleanAreaM2,
        actorUid,
        joinedAtIso: new Date().toISOString(),
      };
      if (alreadyIdx >= 0) {
        deps.groupBuyLeadsStore[alreadyIdx] = entry;
      } else {
        deps.groupBuyLeadsStore.push(entry);
        // Also register an anonymized neighbor slot when first joining if none recorded yet, reflecting real user join
      }

      appendGdprAuditEvent(deps.auditLogStore, {
        actorUid,
        actorEmail: req.actor?.email,
        eventType: 'QUOTE_REQUESTED',
        resourceId: `groupbuy-${geohash6}-${parcel.id}`,
        summaryPt: `Terreno "${parcel.label}" associado ao grupo anonimizado de limpeza ${geohash6.toUpperCase()} (${parcel.parish}).`,
      });

      const protocol = req.protocol || 'http';
      const host = req.get('host') || 'localhost:3000';
      const appBaseUrl = (process.env.APP_URL || `${protocol}://${host}`).replace(/\/$/, '');
      const circle = buildGeohashGroupBuyCircle({
        anchorParcel: parcel,
        allParcels: deps.parcelsStore,
        explicitEntries: deps.groupBuyLeadsStore,
        appBaseUrl,
      });

      res.status(201).json({ joined: true, circle });
    }
  );

  router.get('/marketplace/clusters', (req, res) => {
    const dico = typeof req.query.dico === 'string' && req.query.dico.trim()
      ? req.query.dico.trim().padStart(4, '0')
      : undefined;
    const epsMeters = Number(req.query.epsMeters) || 1000;
    const minPoints = Number(req.query.minPoints) || 3;

    const recomputed = runDbscanParcelClusteringEpsg3763({
      parcels: deps.parcelsStore,
      quotes: deps.quotesStore,
      epsMeters,
      minPoints,
      dicoFilter: dico,
    });
    deps.clusterBundlesStore.length = 0;
    deps.clusterBundlesStore.push(...recomputed);

    res.json({
      algorithm: 'ST_ClusterDBSCAN_EPSG3763',
      epsMeters,
      minPoints,
      totalBundles: recomputed.length,
      bundles: recomputed,
    });
  });

  router.post(
    '/marketplace/clusters/recompute',
    mutationLimiter,
    requireAuthenticatedActor,
    (req, res) => {
      const body = (req.body ?? {}) as { epsMeters?: number; minPoints?: number; dico?: string };
      const epsMeters = Number(body.epsMeters) || 1000;
      const minPoints = Number(body.minPoints) || 3;
      const bundles = runDbscanParcelClusteringEpsg3763({
        parcels: deps.parcelsStore,
        quotes: deps.quotesStore,
        epsMeters,
        minPoints,
        dicoFilter: body.dico ? body.dico.padStart(4, '0') : undefined,
      });
      deps.clusterBundlesStore.length = 0;
      deps.clusterBundlesStore.push(...bundles);
      res.json({
        recomputedAtIso: new Date().toISOString(),
        epsMeters,
        minPoints,
        totalBundles: bundles.length,
        bundles,
      });
    }
  );

  // ==================== 3. MULTI-OWNER ESTATE COLLABORATORS ("HERANÇAS INDIVISAS", FS2-032) ====================
  router.get('/parcels/:id/collaborators', (req, res) => {
    const parcelId = req.params.id;
    const items = deps.collaboratorsStore.filter(
      (c) => c.parcelId === parcelId && c.status !== 'REVOKED'
    );
    res.json({
      parcelId,
      collaborators: items,
    });
  });

  router.post(
    '/parcels/:id/collaborators/invite',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CollaboratorInviteSchema),
    (req, res) => {
      const parcel = deps.parcelsStore.find((p) => p.id === req.params.id);
      if (!parcel) {
        res.status(404).json({ error: 'Terreno não encontrado para partilha familiar.' });
        return;
      }

      const body = req.body as z.infer<typeof CollaboratorInviteSchema>;
      const ownerUid = req.actor?.uid || parcel.ownerUid || 'local-owner';
      const protocol = req.protocol || 'http';
      const host = req.get('host') || 'localhost:3000';
      const appBaseUrl = (process.env.APP_URL || `${protocol}://${host}`).replace(/\/$/, '');

      const invited = createSignedCollaboratorInvite({
        collaboratorsStore: deps.collaboratorsStore,
        parcel,
        ownerUid,
        collaboratorEmail: body.collaboratorEmail,
        collaboratorName: body.collaboratorName,
        role: body.role,
        telegramChatId: body.telegramChatId,
        appBaseUrl,
      });

      appendGdprAuditEvent(deps.auditLogStore, {
        actorUid: ownerUid,
        actorEmail: req.actor?.email,
        eventType: 'COLLABORATOR_INVITED',
        resourceId: invited.collaborator.id,
        summaryPt: `Convite assinado de Herança Indivisa (${body.role}) emitido para ${body.collaboratorEmail} em "${parcel.label}".`,
      });

      if (body.telegramChatId && process.env.TELEGRAM_BOT_TOKEN?.trim()) {
        void dispatchTelegramAlert({
          botToken: process.env.TELEGRAM_BOT_TOKEN,
          chatId: body.telegramChatId.trim(),
          text: `🌲 FaixaSegura Herança Indivisa: Foi convidado para gerir "${parcel.label}" (${parcel.municipality}) com papel ${body.role}. Aceite em: ${invited.signedInviteUrl}`,
        });
      }

      res.status(201).json({
        collaborator: invited.collaborator,
        signedInviteUrl: invited.signedInviteUrl,
        inviteToken: invited.rawSignedToken,
      });
    }
  );

  router.post(
    '/parcels/collaborators/accept',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CollaboratorAcceptSchema),
    (req, res) => {
      const { inviteToken } = req.body as z.infer<typeof CollaboratorAcceptSchema>;
      const actorUid = req.actor?.uid || 'local-coheir';
      const result = acceptSignedCollaboratorInvite({
        rawSignedToken: inviteToken,
        actorUid,
        actorEmail: req.actor?.email,
        collaboratorsStore: deps.collaboratorsStore,
        parcelsStore: deps.parcelsStore,
      });

      if (!result.accepted || !result.collaborator) {
        res.status(400).json({ error: result.errorPt || 'Convite inválido.' });
        return;
      }

      appendGdprAuditEvent(deps.auditLogStore, {
        actorUid,
        actorEmail: req.actor?.email ?? result.collaborator.collaboratorEmail,
        eventType: 'COLLABORATOR_ACCEPTED',
        resourceId: result.collaborator.id,
        summaryPt: `Comproprietário ${result.collaborator.collaboratorName} (${result.collaborator.role}) aceitou acesso a "${result.collaborator.parcelLabel}".`,
      });

      res.json({
        accepted: true,
        collaborator: result.collaborator,
        parcel: result.parcel,
      });
    }
  );

  router.delete(
    '/parcels/:id/collaborators/:collabId',
    mutationLimiter,
    requireAuthenticatedActor,
    (req, res) => {
      const found = deps.collaboratorsStore.find(
        (c) => c.parcelId === req.params.id && c.id === req.params.collabId
      );
      if (!found) {
        res.status(404).json({ error: 'Comproprietário não encontrado.' });
        return;
      }
      found.status = 'REVOKED';
      res.json({ revoked: true, collaborator: found });
    }
  );

  router.post(
    '/quotes/:id/coheir-approve',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CoheirApproveQuoteSchema),
    async (req, res) => {
      const lead = deps.quotesStore.find((q) => q.id === req.params.id);
      if (!lead) {
        res.status(404).json({ error: 'Orçamento não encontrado para aprovação conjunta.' });
        return;
      }

      const body = req.body as z.infer<typeof CoheirApproveQuoteSchema>;
      const approverEmail = (
        body.collaboratorEmail ||
        req.actor?.email ||
        'coherdeiro@familia.pt'
      )
        .trim()
        .toLowerCase();

      const collab = deps.collaboratorsStore.find(
        (c) =>
          c.parcelId === lead.parcelId &&
          c.collaboratorEmail === approverEmail &&
          c.status !== 'REVOKED'
      );
      if (collab && collab.role === 'FAMILY_GUARDIAN') {
        res.status(403).json({
          error:
            'O papel Guardião Familiar tem acesso de vigia e consulta de Autos PDF, mas a aprovação de despesas cabe ao Cabeça-de-Casal ou Co-Herdeiros.',
        });
        return;
      }

      const approvals = new Set(lead.coheirApprovedByEmails ?? []);
      approvals.add(approverEmail);
      lead.coheirApprovedByEmails = Array.from(approvals);

      if (collab && !collab.approvedQuoteIds.includes(lead.id)) {
        collab.approvedQuoteIds.push(lead.id);
      }
      await deps.persistQuoteLead(lead);

      appendGdprAuditEvent(deps.auditLogStore, {
        actorUid: req.actor?.uid || 'coheir',
        actorEmail: approverEmail,
        eventType: 'COLLABORATOR_APPROVED_QUOTE',
        resourceId: lead.id,
        summaryPt: `Aprovação conjunta de orçamento registada por ${approverEmail} para "${lead.parcelLabel}".`,
      });

      res.json({ lead, approvedByEmails: lead.coheirApprovedByEmails });
    }
  );

  // ==================== 4. STRIPE CONNECT ESCROW & BILLING PORTAL (FS2-033, FS2-028) ====================
  router.get('/payments/escrow', requireAuthenticatedActor, (req, res) => {
    const parcelId = typeof req.query.parcelId === 'string' ? req.query.parcelId : undefined;
    const actorUid = req.actor?.uid;
    const records = deps.escrowPaymentsStore.filter((r) => {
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

      const protocol = req.protocol || 'http';
      const host = req.get('host') || 'localhost:3000';
      const appBaseUrl = (process.env.APP_URL || `${protocol}://${host}`).replace(/\/$/, '');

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
          appBaseUrl,
        });

        deps.escrowPaymentsStore.unshift(created.record);

        appendGdprAuditEvent(deps.auditLogStore, {
          actorUid,
          actorEmail: req.actor?.email,
          eventType: 'STRIPE_CHECKOUT_INITIATED',
          resourceId: created.record.escrowId,
          summaryPt: created.record.liveStripeConfigured
            ? `Sessão real Stripe Checkout (${body.purpose}, ${created.record.amountEur.toFixed(2)} €) criada via Cartão / MB WAY / Multibanco.`
            : `Tentativa de Checkout (${body.purpose}, ${created.record.amountEur.toFixed(2)} €) registada — aguarda configuração STRIPE_SECRET_KEY no servidor.`,
        });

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
          error: err instanceof Error ? err.message : 'Erro ao comunicar com a API Stripe Checkout.',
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
      const escrowIdx = deps.escrowPaymentsStore.findIndex(
        (e) => e.escrowId === req.params.escrowId
      );
      if (escrowIdx === -1) {
        res.status(404).json({ error: 'Registo de caução Stripe Connect Escrow não encontrado.' });
        return;
      }

      const body = (req.body ?? {}) as { certificateShortCode?: string };
      try {
        const result = await releaseEscrowTransferToContractor({
          escrow: deps.escrowPaymentsStore[escrowIdx],
          certificates: deps.certificatesStore,
          certificateShortCode: body.certificateShortCode,
        });
        deps.escrowPaymentsStore[escrowIdx] = result.updated;

        appendGdprAuditEvent(deps.auditLogStore, {
          actorUid: req.actor?.uid || result.updated.actorUid,
          actorEmail: req.actor?.email,
          eventType: 'ESCROW_RELEASED',
          resourceId: result.updated.escrowId,
          summaryPt: `Fundos Escrow (${result.updated.netContractorPayoutEur.toFixed(2)} € líquidos) libertados ao empreiteiro mediante Certificado Ed25519 #${result.verifiedCertificate.shortCode}.`,
        });

        res.json({
          released: true,
          escrow: result.updated,
          verifiedCertificateShortCode: result.verifiedCertificate.shortCode,
        });
      } catch (err) {
        if (err instanceof EscrowReleaseConflictError) {
          res.status(409).json({
            error: err.message,
            code: err.code,
          });
          return;
        }
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Falha ao transferir fundos Stripe Connect.',
        });
      }
    }
  );

  router.post('/payments/webhook', (req, res) => {
    const rawBody =
      (req as express.Request & { rawBody?: Buffer }).rawBody ??
      Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const sigHeader = req.get('stripe-signature') || undefined;
    const verification = verifyStripeWebhookSignature({
      rawBody,
      signatureHeader: sigHeader,
    });

    if (!verification.valid) {
      res.status(400).json({ error: verification.errorPt || 'Assinatura Stripe inválida.' });
      return;
    }

    const event = (req.body ?? {}) as {
      type?: string;
      data?: {
        object?: {
          id?: string;
          payment_intent?: string;
          metadata?: { escrow_id?: string; purpose?: string; actor_uid?: string };
        };
      };
    };

    const escrowId = event.data?.object?.metadata?.escrow_id;
    if (event.type === 'checkout.session.completed' && escrowId) {
      const target = deps.escrowPaymentsStore.find((e) => e.escrowId === escrowId);
      if (target) {
        target.status =
          target.purpose === 'GUARDIAN_SUBSCRIPTION' ? 'SUBSCRIPTION_ACTIVE' : 'HELD_IN_ESCROW';
        target.paymentIntentId =
          typeof event.data?.object?.payment_intent === 'string'
            ? event.data.object.payment_intent
            : target.paymentIntentId;
        target.updatedAtIso = new Date().toISOString();
      }
    }

    res.json({ received: true, eventType: event.type ?? 'unknown' });
  });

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

      appendGdprAuditEvent(deps.auditLogStore, {
        actorUid: req.actor?.uid || 'authenticated-owner',
        actorEmail: req.actor?.email,
        eventType: 'BILLING_PORTAL_OPENED',
        resourceId: `billing-portal-${Date.now()}`,
        summaryPt: session.portalUrl
          ? 'Sessão autenticada do Stripe Billing Portal aberta.'
          : 'Consulta de faturação efetuada (nenhum cartão ou fatura registada na conta).',
      });

      res.json(session);
    }
  );

  // ==================== 5. IMMUTABLE AUDIT LOG & GDPR RIGHTS ART. 17 & 20 (FS2-060, FS2-028) ====================
  router.get('/account/audit-events', requireAuthenticatedActor, (req, res) => {
    const actorUid = req.actor?.uid || '';
    const isAdmin = Boolean(req.actor?.isAdmin);
    const chainStatus = verifyAuditChainIntegrity(deps.auditLogStore);

    const visibleEvents = deps.auditLogStore
      .filter(
        (ev) =>
          isAdmin ||
          ev.actorUid === actorUid ||
          ev.actorUid === 'system-ledger' ||
          (req.actor?.email && ev.actorEmail === req.actor.email)
      )
      .slice()
      .reverse();

    res.json({
      chainIntact: chainStatus.intact,
      totalChainEntries: chainStatus.checkedCount,
      events: visibleEvents,
    });
  });

  router.get('/account/revoked-certificates', (_req, res) => {
    res.json({
      revokedCertificates: deps.revokedCertificateHashesStore,
    });
  });

  router.get(['/account/gdpr-export', '/account/gdpr-export.zip'], requireAuthenticatedActor, (req, res) => {
    const actorUid = req.actor?.uid || 'authenticated-owner';
    const actorEmail = req.actor?.email;

    appendGdprAuditEvent(deps.auditLogStore, {
      actorUid,
      actorEmail,
      eventType: 'GDPR_EXPORT_DOWNLOADED',
      resourceId: `gdpr-export-${actorUid}`,
      summaryPt: 'Exportação integral de portabilidade RGPD (Art.º 20.º) em formato .ZIP / EPSG:3763.',
    });

    const userParcels = deps.parcelsStore.filter(
      (p) => !p.ownerUid || p.ownerUid === actorUid || p.sharedViewerUids?.includes(actorUid)
    );
    const parcelIdSet = new Set(userParcels.map((p) => p.id));
    const userQuotes = deps.quotesStore.filter((q) => parcelIdSet.has(q.parcelId));
    const userCerts = deps.certificatesStore.filter((c) => parcelIdSet.has(c.parcelId));
    const userCollabs = deps.collaboratorsStore.filter(
      (c) => c.ownerUid === actorUid || c.collaboratorUid === actorUid
    );
    const userEscrows = deps.escrowPaymentsStore.filter((e) => e.actorUid === actorUid);
    const userAudits = deps.auditLogStore.filter(
      (a) => a.actorUid === actorUid || a.actorUid === 'system-ledger'
    );

    const zipBytes = buildGdprPortabilityZipArchive({
      actorUid,
      actorEmail,
      parcels: userParcels,
      quotes: userQuotes,
      certificates: userCerts,
      collaborators: userCollabs,
      escrowRecords: userEscrows,
      auditEvents: userAudits,
    });

    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="FaixaSegura_Portabilidade_RGPD_${dateTag}.zip"`
    );
    res.setHeader('Content-Length', String(zipBytes.byteLength));
    res.send(Buffer.from(zipBytes));
  });

  router.delete('/account/gdpr-erase', mutationLimiter, requireAuthenticatedActor, (req, res) => {
    const actorUid = req.actor?.uid;
    if (!actorUid) {
      res.status(401).json({ error: 'Autenticação obrigatória para apagamento RGPD Art.º 17.º.' });
      return;
    }

    const body = (req.body ?? {}) as { ownerNif?: string; confirmPhrase?: string };
    if (body.confirmPhrase !== 'APAGAR DADOS') {
      res.status(400).json({
        error: 'Confirme explicitamente escrevendo "APAGAR DADOS" antes de executar o Direito ao Esquecimento.',
      });
      return;
    }

    const summary = executeGdprRightToErasure({
      actorUid,
      actorEmail: req.actor?.email,
      ownerNif: body.ownerNif,
      parcelsStore: deps.parcelsStore,
      quotesStore: deps.quotesStore,
      certificatesStore: deps.certificatesStore,
      neighborComplaintsStore: deps.neighborComplaintsStore,
      collaboratorsStore: deps.collaboratorsStore,
      escrowPaymentsStore: deps.escrowPaymentsStore,
      groupBuyLeadsStore: deps.groupBuyLeadsStore,
      revokedCertificateHashesStore: deps.revokedCertificateHashesStore,
      auditLogStore: deps.auditLogStore,
    });

    res.json({
      erased: true,
      legalBasis: 'Artigo 17.º do Regulamento (UE) 2016/679 (Direito ao apagamento dos dados)',
      ...summary,
    });
  });

  return router;
}
