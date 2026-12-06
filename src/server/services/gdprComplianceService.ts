import crypto from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import type {
  CollaboratorRole,
  ComplianceCertificate,
  EscrowPaymentRecord,
  GdprAuditEvent,
  NeighborComplaintRecord,
  ParcelCollaborator,
  ParcelRecord,
  QuoteLead,
  RevokedCertificateHashRecord,
} from '../../types/domain.ts';
import type { GroupBuyParticipantEntry } from '../../lib/villageGroupBuyEngine.ts';
import { wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';

export const GENESIS_AUDIT_CHAIN_HASH =
  '0000000000000000000000000000000000000000000000000000000000000000';

let runtimeInviteSecret: Buffer | null = null;

function getCollaboratorInviteHmacKey(): Buffer {
  const configured = process.env.COLLABORATOR_INVITE_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return Buffer.from(configured, 'utf8');
  }
  if (!runtimeInviteSecret) {
    runtimeInviteSecret = crypto.randomBytes(32);
  }
  return runtimeInviteSecret;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Appends an immutable, SHA-256 hash-chained audit log event (FS2-060, FS2-028).
 * Returned object is frozen (`Object.freeze`) so runtime mutation is impossible.
 */
export function appendGdprAuditEvent(
  auditLogStore: GdprAuditEvent[],
  params: {
    actorUid: string;
    actorEmail?: string;
    eventType: GdprAuditEvent['eventType'];
    resourceId: string;
    summaryPt: string;
    createdAtIso?: string;
  }
): GdprAuditEvent {
  const createdAtIso = params.createdAtIso ?? new Date().toISOString();
  const prevChainHash =
    auditLogStore.length > 0
      ? auditLogStore[auditLogStore.length - 1].entrySha256Hash
      : GENESIS_AUDIT_CHAIN_HASH;

  const canonical = `${prevChainHash}|${params.actorUid}|${params.eventType}|${params.resourceId}|${params.summaryPt}|${createdAtIso}`;
  const entrySha256Hash = sha256Hex(canonical);

  const event: GdprAuditEvent = Object.freeze({
    id: `aud-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    eventType: params.eventType,
    resourceId: params.resourceId,
    summaryPt: params.summaryPt,
    prevChainHash,
    entrySha256Hash,
    createdAtIso,
  });

  auditLogStore.push(event);
  return event;
}

export function verifyAuditChainIntegrity(events: ReadonlyArray<GdprAuditEvent>): {
  intact: boolean;
  checkedCount: number;
  brokenAtIndex?: number;
} {
  let expectedPrev = GENESIS_AUDIT_CHAIN_HASH;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.prevChainHash !== expectedPrev) {
      return { intact: false, checkedCount: i, brokenAtIndex: i };
    }
    const recomputed = sha256Hex(
      `${ev.prevChainHash}|${ev.actorUid}|${ev.eventType}|${ev.resourceId}|${ev.summaryPt}|${ev.createdAtIso}`
    );
    if (recomputed !== ev.entrySha256Hash) {
      return { intact: false, checkedCount: i, brokenAtIndex: i };
    }
    expectedPrev = ev.entrySha256Hash;
  }
  return { intact: true, checkedCount: events.length };
}

/**
 * Creates a cryptographically signed collaborator invite (`Heranças Indivisas & Guardião Familiar`, FS2-032).
 */
export function createSignedCollaboratorInvite(params: {
  collaboratorsStore: ParcelCollaborator[];
  parcel: ParcelRecord;
  ownerUid: string;
  collaboratorEmail: string;
  collaboratorName: string;
  role: CollaboratorRole;
  telegramChatId?: string;
  appBaseUrl?: string;
}): {
  collaborator: ParcelCollaborator;
  rawSignedToken: string;
  signedInviteUrl: string;
} {
  const cleanEmail = params.collaboratorEmail.trim().toLowerCase();
  const nonce = crypto.randomBytes(12).toString('base64url');
  const issuedUnix = Math.floor(Date.now() / 1000);
  const payloadJson = JSON.stringify({
    p: params.parcel.id,
    e: cleanEmail,
    r: params.role,
    t: issuedUnix,
    n: nonce,
  });
  const payloadB64 = Buffer.from(payloadJson, 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getCollaboratorInviteHmacKey())
    .update(payloadB64, 'utf8')
    .digest('base64url');

  const rawSignedToken = `${payloadB64}.${sigB64}`;
  const inviteTokenHash = sha256Hex(rawSignedToken);
  const baseUrl = (params.appBaseUrl || process.env.APP_URL || 'http://localhost:3000').replace(
    /\/$/,
    ''
  );
  const signedInviteUrl = `${baseUrl}/?autostart=1&invite=${encodeURIComponent(rawSignedToken)}`;

  const existingIdx = params.collaboratorsStore.findIndex(
    (c) => c.parcelId === params.parcel.id && c.collaboratorEmail === cleanEmail
  );

  const collaborator: ParcelCollaborator = {
    id:
      existingIdx >= 0
        ? params.collaboratorsStore[existingIdx].id
        : `collab-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    parcelId: params.parcel.id,
    parcelLabel: params.parcel.label,
    ownerUid: params.ownerUid,
    collaboratorEmail: cleanEmail,
    collaboratorName: params.collaboratorName.trim(),
    role: params.role,
    telegramChatId: params.telegramChatId?.trim() || undefined,
    status: 'PENDING',
    inviteTokenHash,
    signedInviteUrl,
    approvedQuoteIds: existingIdx >= 0 ? params.collaboratorsStore[existingIdx].approvedQuoteIds : [],
    createdAtIso: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    params.collaboratorsStore[existingIdx] = collaborator;
  } else {
    params.collaboratorsStore.push(collaborator);
  }

  return { collaborator, rawSignedToken, signedInviteUrl };
}

export function acceptSignedCollaboratorInvite(params: {
  rawSignedToken: string;
  actorUid: string;
  actorEmail?: string;
  collaboratorsStore: ParcelCollaborator[];
  parcelsStore: ParcelRecord[];
  maxAgeSeconds?: number;
}): {
  accepted: boolean;
  collaborator?: ParcelCollaborator;
  parcel?: ParcelRecord;
  errorPt?: string;
} {
  const token = (params.rawSignedToken || '').trim();
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) {
    return { accepted: false, errorPt: 'Token de convite familiar malformado.' };
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);

  const expectedSig = crypto
    .createHmac('sha256', getCollaboratorInviteHmacKey())
    .update(payloadB64, 'utf8')
    .digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return { accepted: false, errorPt: 'Assinatura de convite inválida.' };
  }

  if (
    providedSig.byteLength !== expectedSig.byteLength ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    return {
      accepted: false,
      errorPt: 'Assinatura criptográfica do convite de comproprietário inválida ou expirada.',
    };
  }

  let parsed: { p?: string; e?: string; r?: CollaboratorRole; t?: number };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      p?: string;
      e?: string;
      r?: CollaboratorRole;
      t?: number;
    };
  } catch {
    return { accepted: false, errorPt: 'Conteúdo do convite corrompido.' };
  }

  const maxAge = params.maxAgeSeconds ?? 14 * 86_400; // 14 days
  const nowSec = Math.floor(Date.now() / 1000);
  if (!parsed.t || nowSec - parsed.t > maxAge) {
    return { accepted: false, errorPt: 'Este convite de herança indivisa expirou (validade 14 dias).' };
  }

  const tokenHash = sha256Hex(token);
  const collab = params.collaboratorsStore.find(
    (c) => c.inviteTokenHash === tokenHash && c.status !== 'REVOKED'
  );
  if (!collab) {
    return {
      accepted: false,
      errorPt: 'Convite não encontrado ou já revogado pelo cabeça-de-casal.',
    };
  }

  collab.status = 'ACTIVE';
  collab.collaboratorUid = params.actorUid;
  collab.acceptedAtIso = new Date().toISOString();

  const parcel = params.parcelsStore.find((p) => p.id === collab.parcelId);
  if (parcel) {
    const uids = new Set(parcel.sharedViewerUids ?? []);
    uids.add(params.actorUid);
    parcel.sharedViewerUids = Array.from(uids);

    const emails = new Set((parcel.sharedViewerEmails ?? []).map((e) => e.toLowerCase()));
    emails.add(collab.collaboratorEmail);
    if (params.actorEmail) emails.add(params.actorEmail.toLowerCase());
    parcel.sharedViewerEmails = Array.from(emails);
  }

  return { accepted: true, collaborator: collab, parcel };
}

/**
 * Generates an authenticated RGPD Art.º 20.º Data Portability `.zip` archive (`fflate.zipSync`)
 * containing user profile metadata, `EPSG:3763` GeoJSON parcels, quotes, certificates, collaborators, and audit trail (FS2-060).
 */
export function buildGdprPortabilityZipArchive(params: {
  actorUid: string;
  actorEmail?: string;
  parcels: ParcelRecord[];
  quotes: QuoteLead[];
  certificates: ComplianceCertificate[];
  collaborators: ParcelCollaborator[];
  escrowRecords: EscrowPaymentRecord[];
  auditEvents: GdprAuditEvent[];
}): Uint8Array {
  const exportedAtIso = new Date().toISOString();

  const featuresEpsg3763 = params.parcels.map((parcel) => {
    const ring3763 = parcel.vertices.map((v) => {
      const p = wgs84ToPtTm06(v);
      return [Number(p.x.toFixed(2)), Number(p.y.toFixed(2))];
    });
    if (
      ring3763.length > 0 &&
      (ring3763[0][0] !== ring3763[ring3763.length - 1][0] ||
        ring3763[0][1] !== ring3763[ring3763.length - 1][1])
    ) {
      ring3763.push([...ring3763[0]]);
    }
    return {
      type: 'Feature',
      properties: {
        parcelId: parcel.id,
        label: parcel.label,
        municipality: parcel.municipality,
        parish: parcel.parish,
        dico: parcel.dico,
        dicofre: parcel.dicofre,
        matrixArticle: parcel.matrixArticle,
        bupiRggId: parcel.bupiRggId,
        mandatoryCleanAreaM2: parcel.spatial.mandatoryCleanAreaM2,
        totalAreaM2: parcel.spatial.totalAreaM2,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [ring3763],
      },
    };
  });

  const geojson3763 = {
    type: 'FeatureCollection',
    name: 'faixasegura_portabilidade_parcelas_epsg3763',
    crs: {
      type: 'name',
      properties: { name: 'urn:ogc:def:crs:EPSG::3763' },
    },
    exportedAtIso,
    features: featuresEpsg3763,
  };

  const profileDoc = {
    schema: 'FAIXASEGURA_RGPD_ART20_PORTABILITY_V1',
    legalBasis: 'Regulamento (UE) 2016/679 (RGPD) — Artigo 20.º (Direito de portabilidade dos dados)',
    actorUid: params.actorUid,
    actorEmail: params.actorEmail ?? null,
    exportedAtIso,
    counts: {
      parcels: params.parcels.length,
      quotes: params.quotes.length,
      certificates: params.certificates.length,
      collaborators: params.collaborators.length,
      escrowRecords: params.escrowRecords.length,
      auditEvents: params.auditEvents.length,
    },
  };

  const readmeTxt = [
    'FAIXASEGURA PORTUGAL 2026 — ARQUIVO DE PORTABILIDADE DE DADOS (ART.º 20.º RGPD)',
    `Data/Hora UTC de Exportação: ${exportedAtIso}`,
    `Identificador do Titular (UID): ${params.actorUid}`,
    '',
    'CONTEÚDO ESTRUTURADO E INTEROPERÁVEL DESTE ARQUIVO (.ZIP):',
    '1. 01_perfil_titular.json — Metadados da conta e resumo estatístico;',
    '2. 02_parcelas_epsg3763.geojson — Geometrias oficiais PT-TM06 (EPSG:3763) compatíveis com QGIS / BUPi;',
    '3. 03_orcamentos_e_escrow.json — Pedidos de orçamento e registos de caução Stripe Connect;',
    '4. 04_certificados_emitidos.json — Autos Digitais de Conformidade Preventiva SHA-256 / Ed25519;',
    '5. 05_colaboradores_heranca.json — Comproprietários e Guardiões Familiares associados;',
    '6. 06_registo_auditoria_imutavel.json — Cadeia criptográfica SHA-256 de eventos da conta.',
    '',
  ].join('\n');

  return zipSync({
    '01_perfil_titular.json': strToU8(JSON.stringify(profileDoc, null, 2)),
    '02_parcelas_epsg3763.geojson': strToU8(JSON.stringify(geojson3763, null, 2)),
    '03_orcamentos_e_escrow.json': strToU8(
      JSON.stringify({ quotes: params.quotes, escrowRecords: params.escrowRecords }, null, 2)
    ),
    '04_certificados_emitidos.json': strToU8(JSON.stringify(params.certificates, null, 2)),
    '05_colaboradores_heranca.json': strToU8(JSON.stringify(params.collaborators, null, 2)),
    '06_registo_auditoria_imutavel.json': strToU8(JSON.stringify(params.auditEvents, null, 2)),
    'LEIAME_PORTABILIDADE_RGPD_ART20.txt': strToU8(readmeTxt),
  });
}

/**
 * Executes RGPD Art.º 17.º Right to Erasure ("Direito ao Esquecimento") with non-destructive
 * relational cascade (`FS3-018`):
 * - Standalone personal parcels are deleted; parcels referenced by active B2B/Escrow/AT records
 *   have `ownerUid = undefined` and PII scrubbed so foreign keys never break;
 * - All binary Before/After EXIF photo blobs (`previewDataUrl`) on user parcels are purged;
 * - Settled/holding Escrow records have `actorUid = 'REDACTED_GDPR_ART17'` preserved for AT tax audit
 *   (Art.º 17.º n.º 3 al. b) RGPD), while draft/pending checkout sessions are deleted;
 * - Certificates retain ONLY `{ shortCode, sha256Hash, ed25519KeyId, status, revokedAtIso }`.
 */
export function executeGdprRightToErasure(params: {
  actorUid: string;
  actorEmail?: string;
  ownerNif?: string;
  revocationReason?: 'REDACTED_GDPR_ART17' | 'REVOKED_BY_OWNER';
  parcelsStore: ParcelRecord[];
  quotesStore: QuoteLead[];
  certificatesStore: ComplianceCertificate[];
  neighborComplaintsStore: NeighborComplaintRecord[];
  collaboratorsStore: ParcelCollaborator[];
  escrowPaymentsStore: EscrowPaymentRecord[];
  groupBuyLeadsStore: GroupBuyParticipantEntry[];
  revokedCertificateHashesStore: RevokedCertificateHashRecord[];
  auditLogStore: GdprAuditEvent[];
}): {
  erasedParcelsCount: number;
  anonymizedParcelsCount: number;
  purgedPhotoBlobsCount: number;
  erasedQuotesCount: number;
  redactedCertificatesCount: number;
  erasedCollaboratorsCount: number;
  erasedEscrowCount: number;
  anonymizedEscrowCount: number;
  revokedShortCodes: string[];
  erasedAtIso: string;
} {
  const erasedAtIso = new Date().toISOString();
  const cleanEmail = params.actorEmail?.trim().toLowerCase();
  const cleanNif = (params.ownerNif || '').replace(/\D/g, '');
  const certRevocationStatus = params.revocationReason ?? 'REDACTED_GDPR_ART17';

  // Identify parcels that have active B2B/Escrow financial audit obligations
  const parcelsWithFinancialLedger = new Set<string>();
  for (const esc of params.escrowPaymentsStore) {
    if (
      esc.parcelId &&
      (esc.status === 'HELD_IN_ESCROW' ||
        esc.status === 'RELEASED_TO_CONTRACTOR' ||
        Boolean(esc.atInvoice))
    ) {
      parcelsWithFinancialLedger.add(esc.parcelId);
    }
  }
  for (const q of params.quotesStore) {
    if (q.parcelId && q.unlockedByProviderIds && q.unlockedByProviderIds.length > 0) {
      parcelsWithFinancialLedger.add(q.parcelId);
    }
  }

  const ownedParcelIds = new Set<string>();
  let erasedParcelsCount = 0;
  let anonymizedParcelsCount = 0;
  let purgedPhotoBlobsCount = 0;

  for (let i = params.parcelsStore.length - 1; i >= 0; i--) {
    const p = params.parcelsStore[i];
    if (p.ownerUid && p.ownerUid === params.actorUid) {
      ownedParcelIds.add(p.id);
      purgedPhotoBlobsCount += Array.isArray(p.photos) ? p.photos.length : 0;

      if (parcelsWithFinancialLedger.has(p.id)) {
        // Non-destructive cascade: preserve parcel geometry & ID for B2B/Escrow FK, scrub all PII & EXIF blobs
        p.ownerUid = undefined;
        p.label = 'Prédio Anonimizado (RGPD Art.º 17.º)';
        p.userNotes = '';
        p.photos = [];
        p.sharedViewerUids = [];
        p.sharedViewerEmails = [];
        p.updatedAtIso = erasedAtIso;
        anonymizedParcelsCount++;
      } else {
        params.parcelsStore.splice(i, 1);
        erasedParcelsCount++;
      }
    } else {
      if (p.sharedViewerUids?.includes(params.actorUid)) {
        p.sharedViewerUids = p.sharedViewerUids.filter((u) => u !== params.actorUid);
      }
      if (cleanEmail && p.sharedViewerEmails) {
        p.sharedViewerEmails = p.sharedViewerEmails.filter(
          (e) => e.toLowerCase() !== cleanEmail
        );
      }
    }
  }

  let erasedQuotesCount = 0;
  for (let i = params.quotesStore.length - 1; i >= 0; i--) {
    const q = params.quotesStore[i];
    if (ownedParcelIds.has(q.parcelId)) {
      if (q.unlockedByProviderIds && q.unlockedByProviderIds.length > 0) {
        // Scrub owner PII from unlocked B2B lead while keeping foreign keys valid
        q.parcelLabel = 'Prédio Anonimizado (RGPD Art.º 17.º)';
        q.ownerName = 'REDACTED_GDPR_ART17';
        q.ownerPhone = 'REDACTED_GDPR_ART17';
        q.coheirApprovedByEmails = [];
      } else {
        params.quotesStore.splice(i, 1);
        erasedQuotesCount++;
      }
    }
  }

  for (let i = params.neighborComplaintsStore.length - 1; i >= 0; i--) {
    const nc = params.neighborComplaintsStore[i];
    const matchesEmail = cleanEmail && nc.complainantEmail.toLowerCase() === cleanEmail;
    const matchesNif = cleanNif.length === 9 && nc.complainantNif.replace(/\D/g, '') === cleanNif;
    if (ownedParcelIds.has(nc.parcelId) || matchesEmail || matchesNif) {
      params.neighborComplaintsStore.splice(i, 1);
    }
  }

  let erasedCollaboratorsCount = 0;
  for (let i = params.collaboratorsStore.length - 1; i >= 0; i--) {
    const col = params.collaboratorsStore[i];
    const matchesActor =
      col.ownerUid === params.actorUid ||
      col.collaboratorUid === params.actorUid ||
      (cleanEmail && col.collaboratorEmail === cleanEmail) ||
      ownedParcelIds.has(col.parcelId);
    if (matchesActor) {
      params.collaboratorsStore.splice(i, 1);
      erasedCollaboratorsCount++;
    }
  }

  let erasedEscrowCount = 0;
  let anonymizedEscrowCount = 0;
  for (let i = params.escrowPaymentsStore.length - 1; i >= 0; i--) {
    const esc = params.escrowPaymentsStore[i];
    if (esc.actorUid === params.actorUid || (esc.parcelId && ownedParcelIds.has(esc.parcelId))) {
      const hasAccountingObligation =
        esc.status === 'HELD_IN_ESCROW' ||
        esc.status === 'RELEASED_TO_CONTRACTOR' ||
        Boolean(esc.atInvoice);
      if (hasAccountingObligation) {
        esc.actorUid = 'REDACTED_GDPR_ART17';
        esc.ownerPiiRedacted = true;
        if (esc.atInvoice) {
          esc.atInvoice = {
            ...esc.atInvoice,
            customerNif: '999999990',
          };
        }
        anonymizedEscrowCount++;
      } else {
        params.escrowPaymentsStore.splice(i, 1);
        erasedEscrowCount++;
      }
    }
  }

  for (let i = params.groupBuyLeadsStore.length - 1; i >= 0; i--) {
    const gb = params.groupBuyLeadsStore[i];
    if (gb.actorUid === params.actorUid || ownedParcelIds.has(gb.parcelId)) {
      params.groupBuyLeadsStore.splice(i, 1);
    }
  }

  // Certificates: erase all personal data & photos, preserving ONLY anonymized SHA-256 revocation record
  let redactedCertificatesCount = 0;
  const revokedShortCodes: string[] = [];
  for (let i = params.certificatesStore.length - 1; i >= 0; i--) {
    const cert = params.certificatesStore[i];
    const isActorCert =
      ownedParcelIds.has(cert.parcelId) ||
      (cleanNif.length === 9 && cert.ownerNif.replace(/\D/g, '') === cleanNif);
    if (isActorCert && !cert.id.startsWith('cert-seed-')) {
      purgedPhotoBlobsCount += Array.isArray(cert.photos) ? cert.photos.length : 0;
      params.revokedCertificateHashesStore.push({
        shortCode: cert.shortCode,
        sha256Hash: cert.sha256Hash,
        ed25519KeyId: cert.ed25519KeyId,
        status: certRevocationStatus,
        revokedAtIso: erasedAtIso,
      });
      revokedShortCodes.push(cert.shortCode);
      params.certificatesStore.splice(i, 1);
      redactedCertificatesCount++;
    }
  }

  const anonymizedActorHash = sha256Hex(`erased:${params.actorUid}`).slice(0, 16);
  appendGdprAuditEvent(params.auditLogStore, {
    actorUid: `REDACTED_${anonymizedActorHash}`,
    eventType: 'GDPR_ACCOUNT_ERASED',
    resourceId: `erasure-${anonymizedActorHash}`,
    summaryPt: `Apagamento em cascata RGPD Art.º 17.º executado (${erasedParcelsCount} parcelas apagadas, ${anonymizedParcelsCount} anonimizadas B2B, ${purgedPhotoBlobsCount} blobs fotográficos expurgados, ${redactedCertificatesCount} certificados anonimizados).`,
    createdAtIso: erasedAtIso,
  });

  return {
    erasedParcelsCount,
    anonymizedParcelsCount,
    purgedPhotoBlobsCount,
    erasedQuotesCount,
    redactedCertificatesCount,
    erasedCollaboratorsCount,
    erasedEscrowCount,
    anonymizedEscrowCount,
    revokedShortCodes,
    erasedAtIso,
  };
}

