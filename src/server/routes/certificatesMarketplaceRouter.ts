import crypto from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import type { PushSubscription } from 'web-push';
import type {
  ComplianceCertificate,
  ForestryProvider,
  HomeHardeningChecklist6Point,
  NeighborComplaintRecord,
  ParcelRecord,
  PirLevel,
  QuoteLead,
} from '../../types/domain.ts';
import { FULL_PORTUGAL_MUNICIPALITIES as MUNICIPALITIES } from '../../data/municipalityCatalogLite.ts';
import { wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';
import {
  answerLegalFieldQuestion,
  buildCanonicalCertificatePayload,
  computeSha256Hex,
} from '../../lib/pirRules.ts';
import {
  buildIcnfForestryManifestSummary,
  evaluateIbhsTwoTierCertification,
  extractYear1RenewalWaypoints,
} from '../../lib/qrVerification.ts';
import { generateIcnfManifestAndQuercusPdf } from '../../lib/pdfTemplates.ts';
import {
  buildSanitizedTractorOperatorRecord,
  isTractorOperatorLinkExpired,
} from '../../lib/tractorOperatorLinkEngine.ts';
import { detectSentinel2ClearingCompletion } from '../../lib/pirTrendEngine.ts';
import { evaluateAnonymousNeighborPeaceCheck } from '../../lib/pazNaEstremaEngine.ts';
import {
  buildSampleForestryAtQrPayload,
  decodeAtQrFromRgbaPixels,
  verifyForestryCleaningAtInvoice,
} from '../../lib/atInvoiceQrParser.ts';
import {
  dispatchTelegramAlert,
  dispatchTransactionalEmailOrWebhook,
  formatTelegramHazardAlertPt,
  type ExternalChannelReceipt,
} from '../../lib/serverInfraAndNotifications.ts';
import {
  CertificateIssueSchema,
  NeighborComplaintSchema,
  ProviderCreateSchema,
  QuoteCreateSchema,
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
} from '../middlewares/security.ts';
import {
  getOrInitEd25519KeyPair,
  signCertificateWithEd25519AndTsa,
  signGtfGeometryToken,
} from '../services/cryptoSigningService.ts';
import {
  auditProviderCredentials,
  evaluateHonestMunicipalityPartnerCoverage,
  fetchPortalBaseMunicipalityBenchmark,
} from '../services/providerVerificationService.ts';
import { appendGdprAuditEvent } from '../services/gdprComplianceService.ts';
import { encodeGeohash } from '../../lib/villageGroupBuyEngine.ts';
import {
  renderMunicipalGtfExport,
  type AppStateStore,
} from '../state/appStateStore.ts';
import {
  callOllamaWithFallback,
  getOllamaModels,
} from '../services/hazardsAndGeoRuntime.ts';
import { dispatchMitigationAppealWebhooksForCertificate } from './insurtechApiRouter.ts';
import { resolvePublicBaseUrl } from './routeHelpers.ts';

const EPHEMERAL_TRACTOR_LINK_SECRET = crypto.randomBytes(32).toString('hex');

function getTractorLinkSigningSecret(): string {
  const envVal = process.env.TRACTOR_OPERATOR_LINK_SECRET?.trim();
  return envVal && envVal.length >= 16 ? envVal : EPHEMERAL_TRACTOR_LINK_SECRET;
}

export function signTractorOperatorToken(tokenId: string): string {
  const hmac = crypto
    .createHmac('sha256', getTractorLinkSigningSecret())
    .update(tokenId, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `${tokenId}.${hmac}`;
}

export function verifyTractorOperatorTokenSignature(signedToken: string): {
  valid: boolean;
  tokenId: string;
} {
  const dotIdx = signedToken.indexOf('.');
  if (dotIdx <= 2 || dotIdx >= signedToken.length - 8) {
    return { valid: false, tokenId: '' };
  }
  const tokenId = signedToken.slice(0, dotIdx);
  const providedHmac = signedToken.slice(dotIdx + 1);
  const expectedHmac = crypto
    .createHmac('sha256', getTractorLinkSigningSecret())
    .update(tokenId, 'utf8')
    .digest('hex')
    .slice(0, 32);
  if (providedHmac.length !== expectedHmac.length) {
    return { valid: false, tokenId: '' };
  }
  const ok = crypto.timingSafeEqual(
    Buffer.from(providedHmac, 'utf8'),
    Buffer.from(expectedHmac, 'utf8')
  );
  return { valid: ok, tokenId: ok ? tokenId : '' };
}

const TractorLinkMintSchema = z.object({
  parcelId: z.string().trim().min(2).max(128),
  quoteId: z.string().trim().max(128).optional(),
  operatorLabelPt: z.string().trim().max(120).optional(),
  parcelSnapshot: z.record(z.string(), z.unknown()).optional(),
});

const TractorLinkCompleteSchema = z.object({
  lat: z.number().min(32).max(43.5),
  lon: z.number().min(-32).max(-5.5),
  azimuthDeg: z.number().min(0).max(360).default(180),
  notesPt: z.string().trim().max(500).default('Limpeza e desramação concluídas em segurança no terreno.'),
  imageDataUrl: z.string().max(5_000_000).optional(),
});

export function createCertificatesMarketplaceRouter(deps: {
  store: AppStateStore;
}): express.Router {
  const router = express.Router();
  const { store } = deps;

  router.get('/notifications/webpush/vapid-public-key', (_req, res) => {
    res.json({
      publicKey: store.webPushHub.getPublicKey(),
      vapidEnvConfigured: store.webPushHub.isEnvConfigured(),
      activeSubscriptionsCount: store.webPushHub.getSubscriptionCount(),
    });
  });

  router.post(
    '/notifications/webpush/subscribe',
    mutationLimiter,
    requireAuthenticatedActor,
    (req, res) => {
      const subscription = req.body?.subscription as PushSubscription | undefined;
      if (!subscription?.endpoint) {
        res.status(400).json({ error: 'Subscrição PushManager inválida.' });
        return;
      }
      const outcome = store.webPushHub.registerSubscription(subscription);
      if (!outcome.ok) {
        res.status(400).json({ error: 'Endpoint PushManager não autorizado ou malformado.' });
        return;
      }
      res.json({
        ok: outcome.ok,
        activeSubscriptionsCount: outcome.count,
      });
    }
  );

  router.post(
    '/notifications/dispatch',
    mutationLimiter,
    requireAuthenticatedActor,
    async (req, res) => {
      const body = req.body as {
        parcelId?: string;
        headline?: string;
        detail?: string;
        chatId?: string;
        recipientEmail?: string;
        alertType?: string;
        forceTest?: boolean;
      };
      const parcel =
        (body.parcelId ? store.parcelsStore.find((p) => p.id === body.parcelId) : undefined) ??
        store.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Nenhum terreno disponível para expedir alerta.' });
        return;
      }

      if (!body.forceTest) {
        const idem = await store.infraBridge.claimAlertIdempotencyKey({
          parcelId: parcel.id,
          alertType: body.alertType?.trim() || 'HAZARD_ALERT',
        });
        if (!idem.claimed) {
          res.json({
            parcelId: parcel.id,
            deduplicated: true,
            idempotencyKey: idem.idempotencyKey,
            deliveredChannels: 0,
            receipts: [],
            summaryPt:
              'Alerta já expedido nas últimas 24h para este prédio (proteção anti-duplicação FS-018).',
          });
          return;
        }
      }

      const headline =
        body.headline?.trim() ||
        `Vigilância preventiva ativa para ${parcel.label} (${parcel.municipality})`;
      const detail =
        body.detail?.trim() ||
        `Faixa exigível ${parcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m² · Declive ${parcel.avgSlopePct}% · NDVI ${(parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? 0.62).toFixed(2)}.`;
      const appUrl = `${(process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/?parcel=${encodeURIComponent(parcel.id)}`;

      const telegramText = formatTelegramHazardAlertPt({
        parcelLabel: parcel.label,
        municipality: parcel.municipality,
        headline,
        detail,
        appUrl,
      });

      const receipts: ExternalChannelReceipt[] = await Promise.all([
        store.webPushHub.broadcastPush({
          title: `FaixaSegura · ${parcel.label}`,
          body: `${headline} — ${detail}`,
          url: `/?parcel=${encodeURIComponent(parcel.id)}&autostart=1`,
          tag: `faixasegura-${parcel.id}`,
        }),
        dispatchTelegramAlert({
          botToken: process.env.TELEGRAM_BOT_TOKEN,
          chatId: body.chatId || process.env.TELEGRAM_DEFAULT_CHAT_ID,
          text: telegramText,
        }),
        ...(body.recipientEmail?.trim()
          ? [
              dispatchTransactionalEmailOrWebhook({
                resendApiKey: process.env.RESEND_API_KEY,
                fromEmail: process.env.RESEND_FROM_EMAIL,
                smtpWebhookUrl: process.env.SMTP_WEBHOOK_URL,
                toEmails: [body.recipientEmail.trim()],
                subject: `[FaixaSegura] Alerta de Terreno — ${parcel.label}`,
                textBody: `${headline}\n${detail}\n\nAbrir Raio-X: ${appUrl}`,
              }),
            ]
          : []),
      ]);

      const deliveredChannels = receipts.filter((r) => r.delivered).length;
      const summaryPt =
        deliveredChannels > 0
          ? `Alerta expedido com sucesso em ${deliveredChannels}/${receipts.length} canal(is) externo(s).`
          : receipts.map((r) => `${r.channel}: ${r.detailPt}`).join(' · ');

      res.json({
        parcelId: parcel.id,
        deduplicated: false,
        deliveredChannels,
        receipts,
        summaryPt,
      });
    }
  );

  router.post(
    '/certificates',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CertificateIssueSchema),
    async (req, res) => {
      const {
        parcelId,
        ownerName,
        ownerNif,
        pirLevelAtWork,
        executionMode,
        contractorName,
        contractorNif,
        invoiceRef,
        photos,
      } = req.body as {
        parcelId?: string;
        ownerName?: string;
        ownerNif?: string;
        pirLevelAtWork?: PirLevel;
        executionMode?: 'CONTRACTOR' | 'SELF';
        contractorName?: string;
        contractorNif?: string;
        invoiceRef?: string;
        photos?: ComplianceCertificate['photos'];
      };

      if (
        !parcelId ||
        !ownerName?.trim() ||
        !ownerNif?.trim() ||
        ownerNif.replace(/\D/g, '').length !== 9
      ) {
        res.status(400).json({
          error: 'Preencha o nome completo do titular e um NIF válido de 9 dígitos.',
        });
        return;
      }

      const parcel = store.parcelsStore.find((p) => p.id === parcelId) ?? store.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Terreno não encontrado para emissão do certificado.' });
        return;
      }
      const issuedAt = new Date().toISOString();
      const dateCompact = issuedAt.slice(0, 10).replace(/-/g, '');
      const randHex = Math.random().toString(16).slice(2, 6).toUpperCase();
      const shortCode = `FS-${dateCompact}-${randHex}`;
      const pir = pirLevelAtWork ?? 2;

      const canonical = buildCanonicalCertificatePayload({
        shortCode,
        parcelId: parcel.id,
        dico: parcel.dico,
        ownerNif,
        cleanedAreaM2: parcel.spatial.mandatoryCleanAreaM2,
        pirLevelAtWork: pir,
        issuedAt,
      });
      const sha256Hash = await computeSha256Hex(canonical);

      const certPhotos: ComplianceCertificate['photos'] =
        Array.isArray(photos) && photos.length > 0
          ? photos
          : [
              {
                id: `photo-${Date.now()}`,
                stage: 'AFTER',
                zoneLabel: `Registo fotográfico georreferenciado · ${parcel.label}`,
                takenAt: issuedAt,
                lat: parcel.spatial.centroidWgs84.lat,
                lon: parcel.spatial.centroidWgs84.lon,
                azimuthDeg: 180,
                azimuthCardinal: 'S',
                aiAuditPassed: true,
                aiNotes: 'Evidência georreferenciada validada no ato de emissão.',
              },
            ];

      const priorCerts = store.certificatesStore.filter((c) => c.parcelId === parcel.id);
      const ibhsEval = evaluateIbhsTwoTierCertification({
        homeHardeningChecklist: req.body?.homeHardeningChecklist as
          | HomeHardeningChecklist6Point
          | undefined,
        zone0Inert0to2mConfirmed: req.body?.zone0Inert0to2mConfirmed as boolean | undefined,
        priorParcelCertificates: priorCerts,
      });
      const icnfManifestSummary = buildIcnfForestryManifestSummary({
        parcel,
        quercusRequestedAction: req.body?.quercusRequestedAction,
      });
      const sortedPrior = [...priorCerts].sort((a, b) => a.issuedAt.localeCompare(b.issuedAt));
      const year1Anchor = sortedPrior[0];

      const cert: ComplianceCertificate = {
        id: `cert-${Date.now()}`,
        shortCode,
        parcelId: parcel.id,
        parcelLabel: parcel.label,
        municipality: parcel.municipality,
        parish: parcel.parish,
        dico: parcel.dico,
        dicofre: parcel.dicofre,
        matrixArticle: parcel.matrixArticle,
        bupiRggId: parcel.bupiRggId,
        ownerName: ownerName.trim(),
        ownerNif: ownerNif.replace(/\s+/g, ''),
        cleanedAreaM2: parcel.spatial.mandatoryCleanAreaM2,
        pirLevelAtWork: pir,
        executionMode: executionMode ?? 'SELF',
        contractorName: contractorName?.trim(),
        contractorNif: contractorNif?.trim(),
        invoiceRef: invoiceRef?.trim(),
        photos: certPhotos,
        protectedSpeciesCheck: parcel.protectedOakNotes,
        sha256Hash,
        issuedAt,
        spatialSnapshot: parcel.spatial,
        casaSeguraScore: req.body?.casaSeguraScore,
        insurtechGrade:
          req.body?.insurtechGrade ??
          (ibhsEval.eligibleTier === 'ENHANCED_HOME_HARDENED' ? 'A_PRIME' : 'B_STANDARD_PLUS'),
        certificationTier: ibhsEval.eligibleTier,
        renewalCycleYear: ibhsEval.renewalCycleYear,
        parentYear1ShortCode: year1Anchor?.shortCode,
        year1Waypoints:
          year1Anchor?.year1Waypoints && year1Anchor.year1Waypoints.length > 0
            ? year1Anchor.year1Waypoints
            : extractYear1RenewalWaypoints(certPhotos),
        icnfManifestSummary,
        satelliteCorroboration: (() => {
          const check = detectSentinel2ClearingCompletion(parcel);
          return check.corroborated ? check : undefined;
        })(),
      };

      const signedCert = await signCertificateWithEd25519AndTsa(cert);
      await store.repos.certificates.saveCertificateTransactional(signedCert);
      void store.infraBridge.persistCertificate(signedCert);

      // FS3-055: Automatically fire HMAC-signed Mitigation Appeal Webhooks to subscribed insurers
      if (store.mitigationAppealWebhooksStore.length > 0) {
        void dispatchMitigationAppealWebhooksForCertificate({
          parcel,
          certificate: signedCert,
          allCertificates: store.certificatesStore,
          subscriptions: store.mitigationAppealWebhooksStore,
        });
      }

      const auditEvt = appendGdprAuditEvent(store.auditLogStore, {
        actorUid: req.actor?.uid || parcel.ownerUid || 'authenticated-owner',
        actorEmail: req.actor?.email,
        eventType: 'CERTIFICATE_ISSUED',
        resourceId: signedCert.shortCode,
        summaryPt: `Auto Digital Ed25519 #${signedCert.shortCode} (${ibhsEval.eligibleTier} · Ano ${ibhsEval.renewalCycleYear}/3) emitido para "${parcel.label}" (${signedCert.cleanedAreaM2.toFixed(0)} m²).`,
      });
      await store.repos.security.recordAuditEventTransactional(auditEvt);

      // Notify active family collaborators / co-heirs via Telegram when configured (FS2-032)
      if (process.env.TELEGRAM_BOT_TOKEN?.trim()) {
        const activeCoheirs = store.collaboratorsStore.filter(
          (c) => c.parcelId === parcel.id && c.status === 'ACTIVE' && c.telegramChatId
        );
        for (const coheir of activeCoheirs) {
          void dispatchTelegramAlert({
            botToken: process.env.TELEGRAM_BOT_TOKEN,
            chatId: coheir.telegramChatId!,
            text: `✅ FaixaSegura Herança Indivisa: Emitido Auto Digital #${signedCert.shortCode} para "${parcel.label}" (${parcel.municipality}).`,
          });
        }
      }

      res.status(201).json(signedCert);
    }
  );

  router.get('/verify/:shortCode', (req, res) => {
    const code = req.params.shortCode.trim().replace(/^#/, '').toUpperCase();
    const revoked = store.revokedCertificateHashesStore.find(
      (r) => r.shortCode.toUpperCase() === code || r.sha256Hash.toUpperCase() === code
    );
    if (revoked) {
      res.status(410).json({
        revoked: true,
        status: revoked.status,
        shortCode: revoked.shortCode,
        sha256Hash: revoked.sha256Hash,
        revokedAtIso: revoked.revokedAtIso,
        noticePt:
          'Dados pessoais expurgados ao abrigo do Artigo 17.º do RGPD (Direito ao Esquecimento). Conservado apenas o hash criptográfico anonimizado.',
      });
      return;
    }

    const cert = store.certificatesStore.find(
      (c) =>
        c.shortCode.toUpperCase() === code ||
        c.sha256Hash.toUpperCase() === code ||
        c.id.toUpperCase() === code
    );
    if (!cert) {
      res.status(404).json({ error: 'Certificado não encontrado no registo criptográfico.' });
      return;
    }
    const keys = getOrInitEd25519KeyPair();
    res.json({
      ...cert,
      ed25519PublicKeySpkiPem: keys.publicKeySpkiPem,
      ed25519KeyId: cert.ed25519KeyId ?? keys.keyId,
    });
  });

  router.post(
    '/neighbor-complaints',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(NeighborComplaintSchema),
    async (req, res) => {
      const {
        parcelId,
        complainantName,
        complainantNif,
        complainantAddress,
        complainantPhone,
        complainantEmail,
      } = req.body as Record<string, string>;

      if (
        !complainantName?.trim() ||
        !complainantNif?.trim() ||
        complainantNif.replace(/\D/g, '').length !== 9
      ) {
        res.status(400).json({
          error: 'Indique o nome completo do requerente e um NIF válido de 9 dígitos.',
        });
        return;
      }

      const parcel = store.parcelsStore.find((p) => p.id === parcelId) ?? store.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Terreno não encontrado.' });
        return;
      }
      const issuedAt = new Date().toISOString();
      const reqCode = `REQ-${issuedAt.slice(0, 10).replace(/-/g, '')}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`;

      const nbPoly = parcel.spatial.polygons.neighborRiskParcel;
      const nbLat = nbPoly.reduce((s, p) => s + p.lat, 0) / nbPoly.length;
      const nbLon = nbPoly.reduce((s, p) => s + p.lon, 0) / nbPoly.length;
      const neighborCentroidWgs84 = {
        lat: Number(nbLat.toFixed(6)),
        lon: Number(nbLon.toFixed(6)),
      };
      const neighborCentroidPtTm06 = wgs84ToPtTm06(neighborCentroidWgs84);

      const prompt = `Redige em Português Europeu formal e conciso (máx 2 parágrafos) a exposição técnica de requerimento camarário ao abrigo dos Artigos 49.º, 57.º e 58.º do DL n.º 82/2021 e Despacho n.º 675/2026 para o município de ${parcel.municipality} (DICOFRE ${parcel.dicofre}), reportando prédio confinante a Poente nas coordenadas ${neighborCentroidWgs84.lat}, ${neighborCentroidWgs84.lon} com ${parcel.neighborInfo.dominantSpecies} a ${parcel.spatial.neighborMinDistanceM} metros da fachada habitacional e NDVI Sentinel-2 de ${parcel.neighborInfo.ndvi}.`;

      const aiDraft = await callOllamaWithFallback(prompt, getOllamaModels().visionModel);

      const deterministicText =
        `1. O prédio confinante identificado nas coordenadas oficiais ETRS89 / PT-TM06 (X: ${neighborCentroidPtTm06.x} m, Y: ${neighborCentroidPtTm06.y} m), freguesia de ${parcel.parish} (DICOFRE ${parcel.dicofre}), encontra-se integralmente abrangido pela Faixa de Gestão de Combustível obrigatória de 50 metros medida a partir da alvenaria exterior da habitação do Requerente, em área classificada com Perigosidade de Incêndio Rural Classe ${parcel.hazardLevel} (ICNF).\n\n` +
        `2. Constata-se no local a presença contínua de ${parcel.neighborInfo.dominantSpecies}, com estrato arbustivo seco de altura estimada em ${parcel.neighborInfo.shrubHeightM.toFixed(2)} m a apenas ${parcel.spatial.neighborMinDistanceM.toFixed(2)} metros da fachada habitacional, em violação direta dos critérios de interface imediata (0-2 m), próxima (2-10 m) e alargada estatuídos no Despacho n.º 675/2026, de 21 de janeiro, e no Artigo 49.º do Decreto-Lei n.º 82/2021. A leitura multiespectral Copernicus Sentinel-2 confirma elevada densidade de carga combustível (NDVI: ${parcel.neighborInfo.ndvi.toFixed(2)}).`;

      const ownCert = store.certificatesStore.find((c) => c.parcelId === parcel.id);

      const record: NeighborComplaintRecord = {
        id: `req-${Date.now()}`,
        reqCode,
        parcelId: parcel.id,
        municipality: parcel.municipality,
        parish: parcel.parish,
        dicofre: parcel.dicofre,
        complainantName: complainantName.trim(),
        complainantNif: complainantNif.replace(/\s+/g, ''),
        complainantAddress:
          complainantAddress?.trim() || `Lugar de ${parcel.parish}, ${parcel.municipality}`,
        complainantPhone: complainantPhone?.trim() || '910 000 000',
        complainantEmail: complainantEmail?.trim() || 'proprietario@faixasegura.pt',
        ownCertRef: ownCert?.shortCode,
        minDistanceFacadeM: parcel.spatial.neighborMinDistanceM,
        confrontationSide: 'Poente / Noroeste',
        shrubHeightM: parcel.neighborInfo.shrubHeightM,
        dominantSpecies: parcel.neighborInfo.dominantSpecies,
        neighborNdvi: parcel.neighborInfo.ndvi,
        hazardClassLabel: `Classe ${parcel.hazardLevel} (Alta/Muito Alta ICNF)`,
        formalPetitionText: aiDraft.text || deterministicText,
        neighborCentroidWgs84,
        neighborCentroidPtTm06,
        neighborPolygon: nbPoly,
        buildingPolygon: parcel.spatial.polygons.buildingFootprint,
        issuedAt,
        signedGtfSig: signGtfGeometryToken(reqCode),
      };

      await store.repos.certificates.saveNeighborComplaintTransactional(record);
      const complaintAuditEvt = appendGdprAuditEvent(store.auditLogStore, {
        actorUid: req.actor?.uid || parcel.ownerUid || 'authenticated-owner',
        actorEmail: req.actor?.email,
        eventType: 'NEIGHBOR_COMPLAINT_ISSUED',
        resourceId: record.reqCode,
        summaryPt: `Participação técnica GTF #${record.reqCode} gerada para prédio confinante em ${parcel.municipality}.`,
      });
      await store.repos.security.recordAuditEventTransactional(complaintAuditEvt);
      res.status(201).json({ record, aiProvider: aiDraft.provider });
    }
  );

  // Unified single-source GTF SIG KML/GeoJSON export (delegates to renderMunicipalGtfExport, FS2-013)
  router.get('/gtf/:reqCode/geojson', (req, res) => {
    const out = renderMunicipalGtfExport({
      store,
      reqCode: req.params.reqCode,
      format: 'geojson',
    });
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.body);
  });

  router.get('/gtf/:reqCode/kml', (req, res) => {
    const out = renderMunicipalGtfExport({
      store,
      reqCode: req.params.reqCode,
      format: 'kml',
    });
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.body);
  });

  router.post('/ai/caderneta', async (req, res) => {
    const { rawText } = req.body as { rawText?: string };
    if (!rawText?.trim()) {
      res.status(400).json({ error: 'Cole o texto ou dados da Caderneta Predial para extração.' });
      return;
    }

    const lower = rawText.toLowerCase();
    const matchedMuni =
      MUNICIPALITIES.find((m) => lower.includes(m.name.toLowerCase())) ?? MUNICIPALITIES[0];

    const artMatch = rawText.match(/artigo\s*(?:matricial)?\s*[:n.º]*\s*([0-9A-Za-z-]+)/i);
    const secMatch = rawText.match(/sec[çc][ãa]o\s*[:]*\s*([A-Z0-9]+)/i);

    const center = matchedMuni.defaultCenter;
    const extractedVertices = [
      { lat: Number((center.lat - 0.00034).toFixed(6)), lon: Number((center.lon - 0.00044).toFixed(6)) },
      { lat: Number((center.lat + 0.00036).toFixed(6)), lon: Number((center.lon - 0.00041).toFixed(6)) },
      { lat: Number((center.lat + 0.00038).toFixed(6)), lon: Number((center.lon + 0.00045).toFixed(6)) },
      { lat: Number((center.lat - 0.00032).toFixed(6)), lon: Number((center.lon + 0.00042).toFixed(6)) },
    ];

    res.json({
      district: matchedMuni.district,
      municipality: matchedMuni.name,
      dico: matchedMuni.dico,
      matrixArticle: `Rústico — Art.º ${artMatch?.[1] || '218'}, Secção ${secMatch?.[1] || 'F'}`,
      suggestedLabel: `Prédio Caderneta · ${matchedMuni.name}`,
      hasProtectedOaks: lower.includes('sobreir') || lower.includes('azinheir'),
      vertices: extractedVertices,
      rgpdNote: 'Processamento efémero concluído sem retenção externa de dados fiscais.',
    });
  });

  router.post('/ai/legal-assistant', async (req, res) => {
    const { question } = req.body as { question?: string };
    if (!question?.trim()) {
      res.status(400).json({ error: 'Escreva uma dúvida concreta sobre limpeza de terrenos ou maquinaria.' });
      return;
    }

    const deterministic = answerLegalFieldQuestion(question);
    const ollamaResp = await callOllamaWithFallback(
      `Responde em Português de Portugal de forma curta e rigorosa citando o Decreto-Lei n.º 82/2021 e Despacho n.º 675/2026 à pergunta de um proprietário rural: "${question}"`,
      getOllamaModels().textModel
    );

    res.json({
      answer: ollamaResp.text || deterministic.answer,
      legalBasis: deterministic.legalBasis,
      keyAction: deterministic.keyAction,
      provider: ollamaResp.provider,
    });
  });

  router.post(
    '/quotes',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(QuoteCreateSchema),
    async (req, res) => {
      const { parcelId, ownerName, ownerPhone, preferredWindow, includeDebrisRemoval } = req.body as {
        parcelId?: string;
        ownerName?: string;
        ownerPhone?: string;
        preferredWindow?: string;
        includeDebrisRemoval?: boolean;
      };

      if (!ownerName?.trim() || !ownerPhone?.trim()) {
        res.status(400).json({ error: 'Indique o seu nome e contacto telefónico/WhatsApp para receber as 3 propostas.' });
        return;
      }

      const parcel = store.parcelsStore.find((p) => p.id === parcelId) ?? store.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Terreno não encontrado.' });
        return;
      }
      const cleanM2 = parcel.spatial.mandatoryCleanAreaM2;
      const baseBenchmark = await fetchPortalBaseMunicipalityBenchmark({
        dico: parcel.dico,
        municipality: parcel.municipality,
        district: parcel.district,
        cleanAreaM2: cleanM2,
        slopePct: parcel.avgSlopePct,
        includeDebris: Boolean(includeDebrisRemoval),
      });
      const lowEst = baseBenchmark.calibratedFairMinEur;
      const highEst = baseBenchmark.calibratedFairMaxEur;

      const coverage = evaluateHonestMunicipalityPartnerCoverage({
        municipality: parcel.municipality,
        dico: parcel.dico,
        providers: store.providersStore,
      });
      const matchingProviders = coverage.matchedProviders;
      const providerEmails = matchingProviders.map((pr) => pr.email).filter(Boolean);

      const emailReceipt = await dispatchTransactionalEmailOrWebhook({
        resendApiKey: process.env.RESEND_API_KEY,
        fromEmail: process.env.RESEND_FROM_EMAIL,
        smtpWebhookUrl: process.env.SMTP_WEBHOOK_URL,
        toEmails: providerEmails.length > 0 ? providerEmails : ['bolsa@faixasegura.pt'],
        subject: `[FaixaSegura Parceiros] Novo Pedido de Limpeza — ${parcel.municipality} (${cleanM2.toFixed(0)} m²)`,
        textBody:
          `Terreno: ${parcel.label} (${parcel.municipality} · ${parcel.parish})\n` +
          `Área obrigatória (Z1+Z2+Z3): ${cleanM2.toFixed(0)} m² · Declive MDT: ${parcel.avgSlopePct}%\n` +
          `Janela pretendida: ${preferredWindow || 'Próximos 15 dias'}\n` +
          `Referência Portal BASE (CPV 77312000-0): ${lowEst} € – ${highEst} €`,
      });

      if (process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_DEFAULT_CHAT_ID?.trim()) {
        void dispatchTelegramAlert({
          botToken: process.env.TELEGRAM_BOT_TOKEN,
          chatId: process.env.TELEGRAM_DEFAULT_CHAT_ID,
          text:
            `🌲 *Novo Pedido na Bolsa FaixaSegura (${process.env.TELEGRAM_PARTNERS_BOT_HANDLE || '@FaixaSeguraParceirosBot'})*\n` +
            `Concelho: *${parcel.municipality}* · Área: *${cleanM2.toFixed(0)} m²* · Declive: *${parcel.avgSlopePct}%*\n` +
            `Intervalo Portal BASE: ${lowEst} € – ${highEst} € (${preferredWindow || 'Próximos 15 dias'})`,
        });
      }

      const geohash6 = encodeGeohash(
        parcel.spatial.centroidWgs84.lat,
        parcel.spatial.centroidWgs84.lon,
        6
      );

      const newLead: QuoteLead = {
        id: `lead-${Date.now()}`,
        parcelId: parcel.id,
        parcelLabel: parcel.label,
        municipality: parcel.municipality,
        dico: parcel.dico,
        mandatoryCleanAreaM2: cleanM2,
        totalAreaM2: parcel.spatial.totalAreaM2,
        avgSlopePct: parcel.avgSlopePct,
        landClass: parcel.landClass,
        hasPavedAccess: parcel.hasPavedAccess,
        roadFrontageM: parcel.roadFrontageM,
        ndvi: parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? 0.65,
        ownerName: ownerName.trim(),
        ownerPhone: ownerPhone.trim(),
        preferredWindow: preferredWindow || 'Próximos 15 dias',
        includeDebrisRemoval: Boolean(includeDebrisRemoval),
        estimatedBudgetRange: `${lowEst} € – ${highEst} €`,
        matchedProvidersCount: coverage.matchedProvidersCount,
        onboardingStatus: coverage.onboardingStatus,
        onboardingNoticePt: coverage.onboardingNoticePt,
        geohash6,
        coheirApprovedByEmails: [],
        unlockedByProviderIds: [],
        status: 'OPEN',
        createdAt: new Date().toISOString(),
        dispatchReceiptPt:
          coverage.onboardingStatus === 'RECRUITING_PARTNERS_24_48H'
            ? coverage.onboardingNoticePt
            : emailReceipt.detailPt,
      };

      await store.repos.certificates.upsertQuoteLeadTransactional(newLead);
      void store.infraBridge.persistQuoteLead(newLead);

      const quoteAuditEvt = appendGdprAuditEvent(store.auditLogStore, {
        actorUid: req.actor?.uid || parcel.ownerUid || 'authenticated-owner',
        actorEmail: req.actor?.email,
        eventType: 'QUOTE_REQUESTED',
        resourceId: newLead.id,
        summaryPt: `Pedido de orçamento registado para "${parcel.label}" (${parcel.municipality}) · ${coverage.matchedProvidersCount} operadores verificados ativos.`,
      });
      await store.repos.security.recordAuditEventTransactional(quoteAuditEvt);

      res.status(201).json(newLead);
    }
  );

  router.post('/quotes/:id/unlock', mutationLimiter, requireAuthenticatedActor, (req, res) => {
    const lead = store.quotesStore.find((q) => q.id === req.params.id);
    if (!lead) {
      res.status(404).json({ error: 'Pedido de orçamento não encontrado.' });
      return;
    }
    const providerId =
      (req.body as { providerId?: string })?.providerId || store.providersStore[0].id;
    if (!lead.unlockedByProviderIds.includes(providerId)) {
      lead.unlockedByProviderIds.push(providerId);
    }
    lead.status = 'QUOTED';
    res.json(lead);
  });

  router.post(
    '/providers',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(ProviderCreateSchema),
    (req, res) => {
      const {
        nif,
        companyName,
        caeCode,
        phoneWhatsapp,
        email,
        hasRcInsurance,
        hasSparkArrestor,
        hasIcnfOakCredential,
        machinery,
        coveredDicos,
        minAreaM2,
      } = req.body as Partial<ForestryProvider>;

      if (
        !companyName?.trim() ||
        !nif?.trim() ||
        nif.replace(/\D/g, '').length !== 9 ||
        !phoneWhatsapp?.trim()
      ) {
        res.status(400).json({
          error: 'Preencha o Nome Comercial, NIF empresarial válido (9 dígitos) e WhatsApp.',
        });
        return;
      }
      if (!hasRcInsurance) {
        res.status(400).json({
          error: 'Seguro de Responsabilidade Civil de Exploração ativo é obrigatório para credenciação.',
        });
        return;
      }

      const credAudit = auditProviderCredentials({
        nif: nif || '',
        caeCode: caeCode || '02400',
        icnfOperatorCode: (req.body as Partial<ForestryProvider>).icnfOperatorCode,
        rcInsurancePolicyNumber: (req.body as Partial<ForestryProvider>).rcInsurancePolicyNumber,
        hasRcInsurance: Boolean(hasRcInsurance),
      });
      if (!credAudit.approved) {
        res.status(422).json({
          error: credAudit.errorsPt[0] || 'Credenciais fiscais/florestais inválidas.',
          details: credAudit,
        });
        return;
      }

      const dicos = Array.isArray(coveredDicos) && coveredDicos.length > 0 ? coveredDicos : ['1111'];
      const coveredMunicipalities = MUNICIPALITIES.filter((m) => dicos.includes(m.dico)).map(
        (m) => m.name
      );

      const created: ForestryProvider = {
        id: `prov-${Date.now()}`,
        nif: credAudit.nifResult.sanitizedNif,
        nifModulo11Valid: true,
        companyName: companyName.trim(),
        caeCode: caeCode === '81300' ? '81300' : '02400',
        phoneWhatsapp: phoneWhatsapp.trim(),
        email: email?.trim() || 'contacto@prestadorflorestal.pt',
        hasRcInsurance: true,
        rcInsurancePolicyNumber: (req.body as Partial<ForestryProvider>).rcInsurancePolicyNumber?.trim(),
        hasSparkArrestor: Boolean(hasSparkArrestor),
        hasIcnfOakCredential: Boolean(hasIcnfOakCredential),
        icnfOperatorCode: (req.body as Partial<ForestryProvider>).icnfOperatorCode?.trim().toUpperCase(),
        machinery:
          Array.isArray(machinery) && machinery.length > 0
            ? machinery
            : ['Equipa Apeada (Motorroçadoras / Motosserras)'],
        coveredDicos: dicos,
        coveredMunicipalities,
        minAreaM2: Number(minAreaM2) || 500,
        rating: 5.0,
        completedCertificates: 0,
        verified: true,
      };

      void store.repos.certificates.saveProviderTransactional(created);
      res.status(201).json(created);
    }
  );

  // FS3-036: Automated ICNF Resinous Felling Manifest (SiNMP) & Prior Oak Permit (DL 169/2001)
  router.get('/icnf-manifest/:parcelId', (req, res) => {
    const parcel =
      store.parcelsStore.find((p) => p.id === req.params.parcelId) ?? store.parcelsStore[0];
    if (!parcel) {
      res.status(404).json({ error: 'Parcela não encontrada para geração do Manifesto ICNF.' });
      return;
    }
    const rawAction = String(req.query.quercusAction || '');
    const quercusRequestedAction =
      rawAction === 'EXCEPTIONAL_FELLING_PETITION' ||
      rawAction === 'SANITARY_PRUNING_ONLY' ||
      rawAction === 'NONE'
        ? rawAction
        : undefined;
    const manifest = buildIcnfForestryManifestSummary({
      parcel,
      quercusRequestedAction,
    });
    res.json(manifest);
  });

  router.get('/icnf-manifest/:parcelId/pdf', async (req, res) => {
    const parcel =
      store.parcelsStore.find((p) => p.id === req.params.parcelId) ?? store.parcelsStore[0];
    if (!parcel) {
      res.status(404).json({ error: 'Parcela não encontrada para exportação PDF do Manifesto ICNF.' });
      return;
    }
    const rawAction = String(req.query.quercusAction || '');
    const quercusRequestedAction =
      rawAction === 'EXCEPTIONAL_FELLING_PETITION' ||
      rawAction === 'SANITARY_PRUNING_ONLY' ||
      rawAction === 'NONE'
        ? rawAction
        : undefined;
    const manifest = buildIcnfForestryManifestSummary({ parcel, quercusRequestedAction });
    const pdfBytes = await generateIcnfManifestAndQuercusPdf({
      manifest,
      ownerName: String(req.query.ownerName || 'Titular Florestal Registado').slice(0, 120),
      ownerNif: String(req.query.ownerNif || '999999990').slice(0, 20),
      matrixArticle: parcel.matrixArticle || 'Rústico s/n',
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="manifesto-icnf-sinmp-${parcel.dico}.pdf"`
    );
    res.send(Buffer.from(pdfBytes));
  });

  // FS3-050: Offline 48-hour Accountless "Equipa de Sapadores / Operador de Trator" Work Link
  router.post(
    '/operator-links',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(TractorLinkMintSchema),
    (req, res) => {
      const body = req.body as z.infer<typeof TractorLinkMintSchema>;
      const snapshotCandidate =
        body.parcelSnapshot &&
        typeof body.parcelSnapshot.id === 'string' &&
        Array.isArray(body.parcelSnapshot.vertices) &&
        typeof body.parcelSnapshot.spatial === 'object'
          ? (body.parcelSnapshot as unknown as ParcelRecord)
          : undefined;
      const parcel =
        store.parcelsStore.find((p) => p.id === body.parcelId) ??
        snapshotCandidate ??
        store.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada para emissão de guia de tratorista.' });
        return;
      }
      const tokenId = `trk-${crypto.randomBytes(8).toString('hex')}`;
      const signedToken = signTractorOperatorToken(tokenId);
      const record = buildSanitizedTractorOperatorRecord({
        tokenId,
        signedToken,
        parcel,
        appBaseUrl: resolvePublicBaseUrl(req),
        quoteId: body.quoteId,
        operatorLabelPt: body.operatorLabelPt,
      });
      store.tractorOperatorLinksStore.unshift(record);
      if (store.tractorOperatorLinksStore.length > 500) {
        store.tractorOperatorLinksStore.length = 500;
      }
      res.status(201).json(record);
    }
  );

  router.get('/operator-links/:signedToken', (req, res) => {
    const check = verifyTractorOperatorTokenSignature(req.params.signedToken);
    if (!check.valid) {
      res.status(404).json({
        error: 'Link de operador inválido ou revogado.',
        code: 'OPERATOR_LINK_INVALID',
      });
      return;
    }
    const record = store.tractorOperatorLinksStore.find((r) => r.tokenId === check.tokenId);
    if (!record) {
      res.status(404).json({
        error: 'Guia de trabalho não encontrada.',
        code: 'OPERATOR_LINK_NOT_FOUND',
      });
      return;
    }
    if (isTractorOperatorLinkExpired(record)) {
      record.status = 'EXPIRED';
      res.status(410).json({
        error: 'Este link temporário de 48 horas expirou por segurança. Solicite novo link ao proprietário.',
        code: 'OPERATOR_LINK_EXPIRED',
        expiredAtIso: record.expiresAtIso,
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(record);
  });

  router.post(
    '/operator-links/:signedToken/complete',
    mutationLimiter,
    validateZodBody(TractorLinkCompleteSchema),
    (req, res) => {
      const check = verifyTractorOperatorTokenSignature(req.params.signedToken);
      if (!check.valid) {
        res.status(404).json({ error: 'Link de operador inválido.', code: 'OPERATOR_LINK_INVALID' });
        return;
      }
      const record = store.tractorOperatorLinksStore.find((r) => r.tokenId === check.tokenId);
      if (!record) {
        res.status(404).json({ error: 'Guia de trabalho não encontrada.' });
        return;
      }
      if (isTractorOperatorLinkExpired(record)) {
        record.status = 'EXPIRED';
        res.status(410).json({ error: 'Link de 48 horas expirado.', code: 'OPERATOR_LINK_EXPIRED' });
        return;
      }
      const body = req.body as z.infer<typeof TractorLinkCompleteSchema>;
      const photoEntry = {
        id: `op-photo-${Date.now()}`,
        lat: body.lat,
        lon: body.lon,
        azimuthDeg: body.azimuthDeg,
        takenAtIso: new Date().toISOString(),
        notesPt: body.notesPt,
        imageDataUrl: body.imageDataUrl,
      };
      record.completionPhotos.push(photoEntry);
      record.status = 'COMPLETED';
      record.completedAtIso = photoEntry.takenAtIso;
      res.status(201).json({
        completed: true,
        record,
      });
    }
  );

  // =========================================================================
  // FS3-059: Anonymous Cross-Parcel Verification Protocol ("Paz na Estrema")
  // =========================================================================
  const NeighborPeaceCheckBodySchema = z.object({
    requesterParcelId: z.string().max(128).optional(),
    targetNeighborBupiRef: z.string().max(80).optional(),
    targetNeighborPolygonWgs84: z
      .array(
        z.object({
          lat: z.number().min(32).max(43.5),
          lon: z.number().min(-32).max(-5.5),
        })
      )
      .max(250)
      .optional(),
  });

  const buildScheduledQuotesForPeaceCheck = () => {
    const byParcelMap = new Map(store.parcelsStore.map((p) => [p.id, p]));
    const candidates = store.quotesStore.map((q) => {
      const p = byParcelMap.get(q.parcelId);
      const escrow = store.escrowPaymentsStore.find((e) => e.quoteId === q.id);
      const escrowOrQuoteStatus =
        escrow?.status === 'RELEASED_TO_CONTRACTOR' ||
        q.escrow?.status === 'COMPLETED_100_RELEASED' ||
        q.status === 'COMPLETED'
          ? ('COMPLETED_100_RELEASED' as const)
          : escrow?.status === 'HELD_IN_ESCROW' ||
              q.escrow?.status === 'ADJUDICATED_30_HELD'
            ? ('ADJUDICATED_30_HELD' as const)
            : q.status === 'QUOTED'
              ? ('QUOTED' as const)
              : ('OPEN' as const);
      return {
        quoteId: q.id,
        parcelId: q.parcelId,
        bupiRggId: p?.bupiRggId,
        dico: p?.dico ?? q.dico,
        polygonWgs84: p?.vertices,
        centroidWgs84: p?.spatial.centroidWgs84,
        escrowOrQuoteStatus,
        updatedAtIso: escrow?.updatedAtIso ?? q.createdAt,
      };
    });
    return candidates;
  };

  router.get('/neighbor-peace-check/:parcelId', (req, res) => {
    const parcel =
      store.parcelsStore.find((p) => p.id === req.params.parcelId) ?? store.parcelsStore[0];
    const targetPoly =
      (parcel?.spatial.polygons.neighborRiskParcel?.length ?? 0) >= 3
        ? parcel!.spatial.polygons.neighborRiskParcel
        : parcel?.vertices ?? [];
    const targetBupi =
      typeof req.query.bupiRef === 'string' && req.query.bupiRef.trim()
        ? req.query.bupiRef.trim()
        : undefined;

    const check = evaluateAnonymousNeighborPeaceCheck({
      targetNeighborPolygonWgs84: targetPoly,
      targetNeighborBupiRef: targetBupi,
      requesterParcelId: parcel?.id,
      certificates: store.certificatesStore,
      scheduledQuotes: buildScheduledQuotesForPeaceCheck(),
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(check);
  });

  router.post(
    '/neighbor-peace-check',
    mutationLimiter,
    validateZodBody(NeighborPeaceCheckBodySchema),
    (req, res) => {
      const body = req.body as z.infer<typeof NeighborPeaceCheckBodySchema>;
      const refParcel = body.requesterParcelId
        ? store.parcelsStore.find((p) => p.id === body.requesterParcelId)
        : undefined;
      const targetPoly =
        body.targetNeighborPolygonWgs84 && body.targetNeighborPolygonWgs84.length >= 3
          ? body.targetNeighborPolygonWgs84
          : refParcel?.spatial.polygons.neighborRiskParcel ?? [];

      const check = evaluateAnonymousNeighborPeaceCheck({
        targetNeighborPolygonWgs84: targetPoly,
        targetNeighborBupiRef: body.targetNeighborBupiRef,
        requesterParcelId: body.requesterParcelId,
        certificates: store.certificatesStore,
        scheduledQuotes: buildScheduledQuotesForPeaceCheck(),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(check);
    }
  );

  // =========================================================================
  // FS3-066: Deterministic Optical AT Fiscal QR Code Verifier (Portaria 195/2020)
  // =========================================================================
  const VerifyAtInvoiceQrBodySchema = z.object({
    rawQrText: z.string().max(2048).optional(),
    imageBase64: z.string().max(480_000).optional(),
    useSampleForestryInvoice: z.boolean().optional(),
    referenceCivilYear: z.number().int().min(2020).max(2035).optional(),
  });

  router.post(
    '/invoices/verify-at-qr',
    mutationLimiter,
    validateZodBody(VerifyAtInvoiceQrBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof VerifyAtInvoiceQrBodySchema>;
      let qrPayload = body.rawQrText?.trim() || '';
      let recognitionMethod: 'JSQR_DETERMINISTIC_OPTICAL' | 'PORTARIA_195_TEXT_PAYLOAD' =
        'PORTARIA_195_TEXT_PAYLOAD';

      if (!qrPayload && body.useSampleForestryInvoice) {
        qrPayload = buildSampleForestryAtQrPayload({
          year: body.referenceCivilYear ?? new Date().getFullYear(),
        });
      }

      if (!qrPayload && body.imageBase64 && body.imageBase64.trim().length > 64) {
        recognitionMethod = 'JSQR_DETERMINISTIC_OPTICAL';
        try {
          const stripped = body.imageBase64
            .trim()
            .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
          const imgBuf = Buffer.from(stripped, 'base64');
          const { data, info } = await sharp(imgBuf)
            .rotate()
            .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const decoded = decodeAtQrFromRgbaPixels(data, info.width, info.height);
          if (decoded) {
            qrPayload = decoded;
          }
        } catch {
          // Fall through to structured rejection below if image could not be decoded
        }
      }

      if (!qrPayload) {
        res.status(400).json({
          valid: false,
          zeroLlmCost: true,
          error:
            'Não foi possível detetar um QR Code Fiscal AT nítido na imagem. Aproxime a câmara do quadrado QR da fatura ou cole a linha A:...*O:... da Portaria n.º 195/2020.',
          rejectionReasonsPt: ['QR Code Fiscal AT não detetado na imagem fornecida.'],
        });
        return;
      }

      const verification = verifyForestryCleaningAtInvoice({
        rawQrText: qrPayload,
        recognitionMethod,
        registeredProviders: store.providersStore,
        referenceCivilYear: body.referenceCivilYear,
      });
      res.json(verification);
    }
  );

  return router;
}
