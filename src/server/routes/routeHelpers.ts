import type express from 'express';
import type { MunicipalityInfo, ParcelRecord } from '../../types/domain.ts';
import { FULL_PORTUGAL_MUNICIPALITIES } from '../../data/municipalityCatalogLite.ts';
import { findMunicipalityBySlugOrDico } from '../../data/portugalAdminCatalog.ts';
import { computeParcelFgc } from '../../lib/spatialEngine.ts';
import { synthesizeDeterministicCadastreContext } from '../../lib/vectorContextIngestor.ts';
import type { CanonicalPostgisRepositories } from '../db/repositories/index.ts';
import type {
  ChipperPickupRequest,
  ComplianceCertificate,
  EscrowPaymentRecord,
  ForestryProvider,
  GdprAuditEvent,
  HitlActiveLearningRecord,
  InsurtechMitigationAppealSubscription,
  NeighborComplaintRecord,
  ParcelCollaborator,
  QuoteLead,
  RevokedCertificateHashRecord,
  TractorOperatorWorkLinkRecord,
  VillageDbscanClusterBundle,
} from '../../types/domain.ts';
import type { GroupBuyParticipantEntry } from '../../lib/villageGroupBuyEngine.ts';

export interface ApiV1RouterDeps {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  neighborComplaintsStore: NeighborComplaintRecord[];
  providersStore: ForestryProvider[];
  quotesStore: QuoteLead[];
  hitlFeedbackStore: Array<Record<string, unknown>>;
  activeLearningFeedbackStore?: HitlActiveLearningRecord[];
  chipperPickupStore?: ChipperPickupRequest[];
  collaboratorsStore?: ParcelCollaborator[];
  escrowPaymentsStore?: EscrowPaymentRecord[];
  groupBuyLeadsStore?: GroupBuyParticipantEntry[];
  clusterBundlesStore?: VillageDbscanClusterBundle[];
  auditLogStore?: GdprAuditEvent[];
  revokedCertificateHashesStore?: RevokedCertificateHashRecord[];
  tractorOperatorLinksStore?: TractorOperatorWorkLinkRecord[];
  mitigationAppealWebhooksStore?: InsurtechMitigationAppealSubscription[];
  repos?: CanonicalPostgisRepositories;
  getSandboxDemoSlice?: () => Promise<{ parcels: ParcelRecord[] }>;
  persistQuoteLead: (lead: QuoteLead) => Promise<boolean>;
}

export async function findParcelCanonicalOrSandbox(
  deps: Pick<ApiV1RouterDeps, 'parcelsStore' | 'getSandboxDemoSlice'>,
  parcelId: string
): Promise<ParcelRecord | undefined> {
  const direct = deps.parcelsStore.find((p) => p.id === parcelId);
  if (direct) return direct;
  if (deps.getSandboxDemoSlice) {
    const sandbox = await deps.getSandboxDemoSlice();
    return sandbox.parcels.find((p) => p.id === parcelId);
  }
  return undefined;
}

export function resolveMunicipalityCatalogItem(slugOrDico?: string): MunicipalityInfo {
  if (slugOrDico && slugOrDico.trim()) {
    const found = findMunicipalityBySlugOrDico(slugOrDico.trim());
    if (found) return found;
    const padded = slugOrDico.trim().padStart(4, '0');
    const byDico = FULL_PORTUGAL_MUNICIPALITIES.find((m) => m.dico === padded);
    if (byDico) return byDico;
  }
  return (
    FULL_PORTUGAL_MUNICIPALITIES.find((m) => m.dico === '1111') ?? FULL_PORTUGAL_MUNICIPALITIES[0]
  );
}

/**
 * Resolves an existing parcel by `parcelId` or `dico`, or synthesizes a lightweight
 * geometric envelope for the municipality when the canonical store is empty in clean production.
 */
export function resolveParcelOrEphemeralReference(params: {
  parcelsStore: ParcelRecord[];
  parcelId?: string;
  dico?: string;
  dicofre?: string;
}): ParcelRecord {
  const cleanId = params.parcelId?.trim();
  if (cleanId) {
    const byId = params.parcelsStore.find((p) => p.id === cleanId);
    if (byId) return byId;
  }
  const cleanDicofre = params.dicofre?.trim();
  if (cleanDicofre) {
    const byDicofre = params.parcelsStore.find((p) => p.dicofre === cleanDicofre);
    if (byDicofre) return byDicofre;
  }
  const cleanDico = params.dico?.trim() ? params.dico.trim().padStart(4, '0') : undefined;
  if (cleanDico) {
    const byDico = params.parcelsStore.find((p) => p.dico === cleanDico);
    if (byDico) return byDico;
  }
  if (params.parcelsStore[0]) {
    return params.parcelsStore[0];
  }

  const muni = resolveMunicipalityCatalogItem(cleanDico || '1111');
  const c = muni.defaultCenter;
  const vertices = [
    { lat: Number((c.lat - 0.00032).toFixed(6)), lon: Number((c.lon - 0.00042).toFixed(6)) },
    { lat: Number((c.lat + 0.00034).toFixed(6)), lon: Number((c.lon - 0.0004).toFixed(6)) },
    { lat: Number((c.lat + 0.00036).toFixed(6)), lon: Number((c.lon + 0.00044).toFixed(6)) },
    { lat: Number((c.lat - 0.0003).toFixed(6)), lon: Number((c.lon + 0.00041).toFixed(6)) },
  ];
  const vectorContext = synthesizeDeterministicCadastreContext({
    parcelVertices: vertices,
    buildingCenter: c,
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    hasProtectedOaks: false,
  });
  const spatial = computeParcelFgc({
    vertices,
    buildingCenter: c,
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    vectorContext,
  });

  return {
    id: `ref-${muni.dico}`,
    label: `Referência Municipal ${muni.name}`,
    parish: muni.name,
    municipality: muni.name,
    district: muni.district,
    dico: muni.dico,
    dicofre: cleanDicofre || muni.dicofreDefault,
    matrixArticle: 'Referência Concelhia SGIFR',
    bupiRggId: `REF-${muni.dico}`,
    landClass: 'FOREST_SCRUB',
    avgSlopePct: 14,
    hasPavedAccess: true,
    roadFrontageM: 24,
    hazardLevel: 4,
    hazardStatus: 'OFFICIAL_LIVE',
    isPriorityParish: muni.isPriorityParishDefault,
    hasProtectedOaks: false,
    protectedOakNotes: 'Sem quercíneas protegidas assinaladas.',
    vertices,
    buildingCenter: c,
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    ndviHistory: [
      { date: '2026-04-15', ndvi: 0.56, ndmi: 0.22, cloudCoverPct: 6 },
      { date: '2026-05-15', ndvi: 0.58, ndmi: 0.19, cloudCoverPct: 5 },
    ],
    neighborInfo: {
      bupiRef: 'Confrontação Municipal',
      vegetationDescription: 'Estrato arbustivo periférico',
      shrubHeightM: 1.2,
      dominantSpecies: 'Mato mediterrânico',
      ndvi: 0.61,
    },
    isDemoSeed: false,
    vectorContext,
    spatial,
  };
}

export function resolvePublicBaseUrl(req: express.Request): string {
  if (process.env.APP_URL?.trim()) {
    return process.env.APP_URL.trim().replace(/\/$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'faixasegura.pt')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

export function resolveAiQuotaActorKey(req: express.Request): string {
  const uid = req.actor?.uid?.trim();
  if (uid) return `uid:${uid}`;
  const rawIp = String(req.ip || req.socket?.remoteAddress || 'anon').replace(
    /[^a-zA-Z0-9.:_-]/g,
    ''
  );
  return `ip:${rawIp || 'anon'}`;
}
