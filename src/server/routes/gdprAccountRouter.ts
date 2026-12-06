import express from 'express';
import { z } from 'zod';
import { dispatchTelegramAlert } from '../../lib/serverInfraAndNotifications.ts';
import {
  mintPreviewSessionToken,
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
} from '../middlewares/security.ts';
import {
  acceptSignedCollaboratorInvite,
  appendGdprAuditEvent,
  buildGdprPortabilityZipArchive,
  createSignedCollaboratorInvite,
  executeGdprRightToErasure,
  verifyAuditChainIntegrity,
} from '../services/gdprComplianceService.ts';
import { resolvePublicBaseUrl, type ApiV1RouterDeps } from './routeHelpers.ts';

const PreviewSessionBodySchema = z
  .object({
    requestedUid: z.string().max(64).optional(),
    displayName: z.string().max(80).optional(),
  })
  .optional();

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

/**
 * Bounded-Context Router: Session Auth, Multi-Owner Estate Collaborators,
 * Immutable Hash-Chained Audit Log & RGPD Art. 17 / Art. 20 Rights (FS3-002).
 */
export function createGdprAccountRouter(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();
  const collaboratorsStore = deps.collaboratorsStore ?? [];
  const escrowPaymentsStore = deps.escrowPaymentsStore ?? [];
  const groupBuyLeadsStore = deps.groupBuyLeadsStore ?? [];
  const auditLogStore = deps.auditLogStore ?? [];
  const revokedCertificateHashesStore = deps.revokedCertificateHashesStore ?? [];

  router.post(
    '/auth/preview-session',
    mutationLimiter,
    validateZodBody(PreviewSessionBodySchema),
    (req, res) => {
      const body = (req.body ?? {}) as { requestedUid?: string; displayName?: string };
      const minted = mintPreviewSessionToken({
        requestedUid: body.requestedUid,
        displayName: body.displayName,
      });
      res.json({
        token: minted.token,
        uid: minted.uid,
        expiresAtIso: minted.expiresAtIso,
      });
    }
  );

  router.get('/parcels/:id/collaborators', (req, res) => {
    const parcelId = req.params.id;
    const items = collaboratorsStore.filter(
      (c) => c.parcelId === parcelId && c.status !== 'REVOKED'
    );
    res.json({ parcelId, collaborators: items });
  });

  router.post(
    '/parcels/:id/collaborators/invite',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CollaboratorInviteSchema),
    async (req, res) => {
      const parcel = deps.parcelsStore.find((p) => p.id === req.params.id);
      if (!parcel) {
        res.status(404).json({ error: 'Terreno não encontrado para partilha familiar.' });
        return;
      }

      const body = req.body as z.infer<typeof CollaboratorInviteSchema>;
      const ownerUid = req.actor?.uid || parcel.ownerUid || 'local-owner';
      const invited = createSignedCollaboratorInvite({
        collaboratorsStore,
        parcel,
        ownerUid,
        collaboratorEmail: body.collaboratorEmail,
        collaboratorName: body.collaboratorName,
        role: body.role,
        telegramChatId: body.telegramChatId,
        appBaseUrl: resolvePublicBaseUrl(req),
      });

      if (deps.repos) {
        await deps.repos.parcels.saveCollaboratorTransactional(invited.collaborator);
      }

      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid: ownerUid,
        actorEmail: req.actor?.email,
        eventType: 'COLLABORATOR_INVITED',
        resourceId: invited.collaborator.id,
        summaryPt: `Convite assinado de Herança Indivisa (${body.role}) emitido para ${body.collaboratorEmail} em "${parcel.label}".`,
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }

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
    async (req, res) => {
      const { inviteToken } = req.body as z.infer<typeof CollaboratorAcceptSchema>;
      const actorUid = req.actor?.uid || 'local-coheir';
      const result = acceptSignedCollaboratorInvite({
        rawSignedToken: inviteToken,
        actorUid,
        actorEmail: req.actor?.email,
        collaboratorsStore,
        parcelsStore: deps.parcelsStore,
      });

      if (!result.accepted || !result.collaborator) {
        res.status(400).json({ error: result.errorPt || 'Convite inválido.' });
        return;
      }

      if (deps.repos) {
        await deps.repos.parcels.saveCollaboratorTransactional(result.collaborator);
        if (result.parcel) {
          await deps.repos.parcels.upsertParcelTransactional(result.parcel);
        }
      }

      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid,
        actorEmail: req.actor?.email ?? result.collaborator.collaboratorEmail,
        eventType: 'COLLABORATOR_ACCEPTED',
        resourceId: result.collaborator.id,
        summaryPt: `Comproprietário ${result.collaborator.collaboratorName} (${result.collaborator.role}) aceitou acesso a "${result.collaborator.parcelLabel}".`,
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }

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
    async (req, res) => {
      const found = collaboratorsStore.find(
        (c) => c.parcelId === req.params.id && c.id === req.params.collabId
      );
      if (!found) {
        res.status(404).json({ error: 'Comproprietário não encontrado.' });
        return;
      }
      found.status = 'REVOKED';
      if (deps.repos) {
        await deps.repos.parcels.saveCollaboratorTransactional(found);
      }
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

      const collab = collaboratorsStore.find(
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
      if (deps.repos) {
        await deps.repos.certificates.upsertQuoteLeadTransactional(lead);
      }

      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid: req.actor?.uid || 'coheir',
        actorEmail: approverEmail,
        eventType: 'COLLABORATOR_APPROVED_QUOTE',
        resourceId: lead.id,
        summaryPt: `Aprovação conjunta de orçamento registada por ${approverEmail} para "${lead.parcelLabel}".`,
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }

      res.json({ lead, approvedByEmails: lead.coheirApprovedByEmails });
    }
  );

  router.get('/account/audit-events', requireAuthenticatedActor, (req, res) => {
    const actorUid = req.actor?.uid || '';
    const isAdmin = Boolean(req.actor?.isAdmin);
    const chainStatus = verifyAuditChainIntegrity(auditLogStore);

    const visibleEvents = auditLogStore
      .filter(
        (ev) =>
          isAdmin ||
          ev.actorUid === actorUid ||
          ev.actorUid === 'system-ledger' ||
          ev.actorUid === 'local-owner' ||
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

  const ClientAuditActionSchema = z.object({
    eventType: z.enum([
      'CADERNETA_EXTRACTED',
      'SNAP_TO_PARCEL',
      'ORTHOSEG_ANALYZED',
      'CROWN_MARKED_ALREADY_REMOVED',
      'CHIPPER_REQUESTED',
      'VILLAGE_GROUP_JOINED',
      'CERTIFICATE_ISSUED',
    ]),
    resourceId: z.string().min(1).max(120),
    summaryPt: z.string().min(4).max(320),
  });

  router.post(
    '/account/audit-events/client-action',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(ClientAuditActionSchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof ClientAuditActionSchema>;
      const actorUid = req.actor?.uid || 'local-owner';
      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid,
        actorEmail: req.actor?.email,
        eventType: body.eventType,
        resourceId: body.resourceId,
        summaryPt: body.summaryPt,
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }
      res.status(201).json({ recorded: true, event: auditEvent });
    }
  );

  /**
   * FS3-022: Unified cursor-paginated audit timeline merging immutable RGPD hash-chain events,
   * compliance certificates, cadastre Snap-to-Parcel & OrthoSeg runs, village group-buy / chipper
   * actions, escrow payments, quotes, and neighbor complaints.
   */
  router.get('/account/audit-trail', requireAuthenticatedActor, (req, res) => {
    const actorUid = req.actor?.uid || '';
    const actorEmail = req.actor?.email || '';
    const isAdmin = Boolean(req.actor?.isAdmin);
    const rawLimit = Number(req.query.limit ?? 25);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 25;
    const cursor =
      typeof req.query.cursor === 'string' && req.query.cursor.trim()
        ? req.query.cursor.trim()
        : null;
    const categoryFilter =
      typeof req.query.category === 'string' && req.query.category.trim()
        ? req.query.category.trim().toUpperCase()
        : null;

    const chainStatus = verifyAuditChainIntegrity(auditLogStore);
    const unified = new Map<
      string,
      {
        id: string;
        timestampIso: string;
        createdAtIso: string;
        category:
          | 'CADASTRE'
          | 'ORTHOSEG_3D'
          | 'COMPLIANCE_CERT'
          | 'MARKETPLACE_ESCROW'
          | 'ESTATE_RGPD'
          | 'COMMUNITY';
        eventType: string;
        titlePt: string;
        summaryPt: string;
        resourceId: string;
        parcelId?: string;
        parcelLabel?: string;
        actorUid?: string;
        entryHashSha256?: string;
        entrySha256Hash?: string;
      }
    >();

    for (const ev of auditLogStore) {
      const visible =
        isAdmin ||
        ev.actorUid === actorUid ||
        ev.actorUid === 'system-ledger' ||
        ev.actorUid === 'local-owner' ||
        (actorEmail && ev.actorEmail === actorEmail);
      if (!visible) continue;

      const cat =
        ev.eventType === 'CADERNETA_EXTRACTED' || ev.eventType === 'SNAP_TO_PARCEL'
          ? 'CADASTRE'
          : ev.eventType === 'ORTHOSEG_ANALYZED' || ev.eventType === 'CROWN_MARKED_ALREADY_REMOVED'
            ? 'ORTHOSEG_3D'
            : ev.eventType === 'CERTIFICATE_ISSUED' || ev.eventType === 'CERTIFICATE_REVOKED'
              ? 'COMPLIANCE_CERT'
              : ev.eventType === 'ESCROW_PAYMENT_CREATED' ||
                  ev.eventType === 'ESCROW_RELEASED' ||
                  ev.eventType === 'COLLABORATOR_APPROVED_QUOTE'
                ? 'MARKETPLACE_ESCROW'
                : ev.eventType === 'CHIPPER_REQUESTED' || ev.eventType === 'VILLAGE_GROUP_JOINED'
                  ? 'COMMUNITY'
                  : 'ESTATE_RGPD';

      unified.set(`audit:${ev.id}`, {
        id: `audit:${ev.id}`,
        timestampIso: ev.createdAtIso,
        createdAtIso: ev.createdAtIso,
        category: cat,
        eventType: ev.eventType,
        titlePt: ev.eventType.replace(/_/g, ' '),
        summaryPt: ev.summaryPt,
        resourceId: ev.resourceId,
        parcelId: ev.resourceId,
        actorUid: ev.actorUid,
        entryHashSha256: ev.entrySha256Hash,
        entrySha256Hash: ev.entrySha256Hash,
      });
    }

    for (const p of deps.parcelsStore) {
      const ts = p.updatedAtIso || '2026-03-10T09:00:00.000Z';
      unified.set(`parcel-snap:${p.id}`, {
        id: `parcel-snap:${p.id}`,
        timestampIso: ts,
        createdAtIso: ts,
        category: 'CADASTRE',
        eventType: 'SNAP_TO_PARCEL',
        titlePt: 'Delimitação Predial & Matriz Registada',
        summaryPt: `Terreno "${p.label}" (${p.municipality}) delimitado · Matriz ${p.matrixArticle} (${p.bupiRggId}).`,
        resourceId: p.id,
        parcelId: p.id,
        parcelLabel: p.label,
      });
      if (p.cvAnalysis) {
        unified.set(`parcel-orthoseg:${p.id}`, {
          id: `parcel-orthoseg:${p.id}`,
          timestampIso: p.cvAnalysis.analyzedAtIso,
          createdAtIso: p.cvAnalysis.analyzedAtIso,
          category: 'ORTHOSEG_3D',
          eventType: 'ORTHOSEG_ANALYZED',
          titlePt: 'Segmentação 3D OrthoSeg + Anexo I',
          summaryPt: `Análise "${p.label}": ${p.cvAnalysis.crowns.length} copas detetadas (${p.cvAnalysis.engineTransparencyBadgePt ?? p.cvAnalysis.modelProfile}).`,
          resourceId: p.id,
          parcelId: p.id,
          parcelLabel: p.label,
        });
      }
    }

    for (const cert of deps.certificatesStore) {
      unified.set(`cert:${cert.id}`, {
        id: `cert:${cert.id}`,
        timestampIso: cert.issuedAt,
        createdAtIso: cert.issuedAt,
        category: 'COMPLIANCE_CERT',
        eventType: 'CERTIFICATE_ISSUED',
        titlePt: 'Auto de Conformidade FGC Emitido',
        summaryPt: `Auto ${cert.shortCode} (${cert.certificateStatus ?? 'VALID'}) emitido para "${cert.parcelLabel}" · SHA-256 ${cert.sha256Hash.slice(0, 12)}…`,
        resourceId: cert.id,
        parcelId: cert.parcelId,
        parcelLabel: cert.parcelLabel,
        entryHashSha256: cert.sha256Hash,
        entrySha256Hash: cert.sha256Hash,
      });
    }

    for (const q of deps.quotesStore) {
      unified.set(`quote:${q.id}`, {
        id: `quote:${q.id}`,
        timestampIso: q.createdAt,
        createdAtIso: q.createdAt,
        category: 'MARKETPLACE_ESCROW',
        eventType: 'QUOTE_REQUESTED',
        titlePt: 'Pedido de Orçamento Empreiteiro ICNF',
        summaryPt: `Pedido para "${q.parcelLabel}" (${q.estimatedBudgetRange} · ${q.status}).`,
        resourceId: q.id,
        parcelId: q.parcelId,
        parcelLabel: q.parcelLabel,
      });
    }

    for (const esc of escrowPaymentsStore) {
      const ts = esc.updatedAtIso || esc.createdAtIso;
      unified.set(`escrow:${esc.escrowId}`, {
        id: `escrow:${esc.escrowId}`,
        timestampIso: ts,
        createdAtIso: ts,
        category: 'MARKETPLACE_ESCROW',
        eventType: 'ESCROW_PAYMENT',
        titlePt: 'Pagamento Protegido Escrow',
        summaryPt: `Escrow ${esc.escrowId} (${esc.amountEur.toFixed(2)} € · ${esc.status}) com prestador ${esc.providerId ?? 'N/D'}.`,
        resourceId: esc.escrowId,
        parcelId: esc.parcelId,
      });
    }

    for (const lead of groupBuyLeadsStore) {
      const leadKey = `${lead.geohash6}:${lead.parcelId}`;
      unified.set(`groupbuy:${leadKey}`, {
        id: `groupbuy:${leadKey}`,
        timestampIso: lead.joinedAtIso,
        createdAtIso: lead.joinedAtIso,
        category: 'COMMUNITY',
        eventType: 'VILLAGE_GROUP_JOINED',
        titlePt: 'Adesão a Condomínio / Limpeza Coletiva',
        summaryPt: `Inscrição em lote coletivo em ${lead.municipality} (${lead.parish} · ${(lead.mandatoryCleanAreaM2 / 10_000).toFixed(2)} ha).`,
        resourceId: leadKey,
        parcelId: lead.parcelId,
      });
    }

    for (const nc of deps.neighborComplaintsStore) {
      unified.set(`complaint:${nc.id}`, {
        id: `complaint:${nc.id}`,
        timestampIso: nc.issuedAt,
        createdAtIso: nc.issuedAt,
        category: 'COMMUNITY',
        eventType: 'NEIGHBOR_COMPLAINT_ISSUED',
        titlePt: 'Requerimento Art.º 58.º Terreno Confinante',
        summaryPt: `Minuta formal emitida em ${nc.municipality} (${nc.parish}) a ${nc.minDistanceFacadeM} m da habitação.`,
        resourceId: nc.id,
        parcelId: nc.parcelId,
      });
    }

    let sorted = Array.from(unified.values()).sort((a, b) => {
      const cmp = b.timestampIso.localeCompare(a.timestampIso);
      return cmp !== 0 ? cmp : b.id.localeCompare(a.id);
    });

    if (categoryFilter) {
      sorted = sorted.filter((item) => item.category === categoryFilter);
    }

    const totalCount = sorted.length;
    let startIdx = 0;
    if (cursor) {
      const idx = sorted.findIndex(
        (item) => `${item.timestampIso}|${item.id}` === cursor || item.id === cursor
      );
      if (idx >= 0) {
        startIdx = idx + 1;
      }
    }

    const pageItems = sorted.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + limit < sorted.length;
    const lastItem = pageItems[pageItems.length - 1];
    const nextCursor = hasMore && lastItem ? `${lastItem.timestampIso}|${lastItem.id}` : null;

    res.json({
      items: pageItems,
      nextCursor,
      hasMore,
      totalCount,
      totalEstimate: totalCount,
      chainIntact: chainStatus.intact,
    });
  });

  router.get('/account/revoked-certificates', (_req, res) => {
    res.json({ revokedCertificates: revokedCertificateHashesStore });
  });

  router.post(
    '/certificates/:shortCode/revoke',
    mutationLimiter,
    requireAuthenticatedActor,
    async (req, res) => {
      const shortCode = req.params.shortCode.trim();
      const idx = deps.certificatesStore.findIndex((c) => c.shortCode === shortCode);
      if (idx < 0) {
        res.status(404).json({ error: 'Auto Digital não encontrado para revogação.' });
        return;
      }
      const cert = deps.certificatesStore[idx];
      const revokedAtIso = new Date().toISOString();
      cert.certificateStatus = 'REVOKED_BY_OWNER';
      revokedCertificateHashesStore.push({
        shortCode: cert.shortCode,
        sha256Hash: cert.sha256Hash,
        ed25519KeyId: cert.ed25519KeyId,
        status: 'REVOKED_BY_OWNER',
        revokedAtIso,
      });
      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid: req.actor?.uid || 'local-owner',
        actorEmail: req.actor?.email,
        eventType: 'CERTIFICATE_REVOKED',
        resourceId: cert.shortCode,
        summaryPt: `Auto Digital ${cert.shortCode} marcado como REVOKED_BY_OWNER pelo titular.`,
        createdAtIso: revokedAtIso,
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }
      res.json({
        revoked: true,
        shortCode: cert.shortCode,
        status: 'REVOKED_BY_OWNER',
        revokedAtIso,
      });
    }
  );

  router.get(
    ['/account/gdpr-export', '/account/gdpr-export.zip'],
    requireAuthenticatedActor,
    async (req, res) => {
      const actorUid = req.actor?.uid || 'authenticated-owner';
      const actorEmail = req.actor?.email;

      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid,
        actorEmail,
        eventType: 'GDPR_EXPORT_DOWNLOADED',
        resourceId: `gdpr-export-${actorUid}`,
        summaryPt:
          'Exportação integral de portabilidade RGPD (Art.º 20.º) em formato .ZIP / EPSG:3763.',
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }

      const userParcels = deps.parcelsStore.filter(
        (p) => !p.ownerUid || p.ownerUid === actorUid || p.sharedViewerUids?.includes(actorUid)
      );
      const parcelIdSet = new Set(userParcels.map((p) => p.id));
      const userQuotes = deps.quotesStore.filter((q) => parcelIdSet.has(q.parcelId));
      const userCerts = deps.certificatesStore.filter((c) => parcelIdSet.has(c.parcelId));
      const userCollabs = collaboratorsStore.filter(
        (c) => c.ownerUid === actorUid || c.collaboratorUid === actorUid
      );
      const userEscrows = escrowPaymentsStore.filter((e) => e.actorUid === actorUid);
      const userAudits = auditLogStore.filter(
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
    }
  );

  router.delete(
    '/account/gdpr-erase',
    mutationLimiter,
    requireAuthenticatedActor,
    async (req, res) => {
      const actorUid = req.actor?.uid;
      if (!actorUid) {
        res
          .status(401)
          .json({ error: 'Autenticação obrigatória para apagamento RGPD Art.º 17.º.' });
        return;
      }

      const body = (req.body ?? {}) as { ownerNif?: string; confirmPhrase?: string };
      if (body.confirmPhrase !== 'APAGAR DADOS') {
        res.status(400).json({
          error:
            'Confirme explicitamente escrevendo "APAGAR DADOS" antes de executar o Direito ao Esquecimento.',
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
        collaboratorsStore,
        escrowPaymentsStore,
        groupBuyLeadsStore,
        revokedCertificateHashesStore,
        auditLogStore,
      });

      res.json({
        erased: true,
        clientAuthDeleteRequired: true,
        legalBasis: 'Artigo 17.º do Regulamento (UE) 2016/679 (Direito ao apagamento dos dados)',
        ...summary,
      });
    }
  );

  return router;
}
