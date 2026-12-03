import type {
  ChipperPickupRequest,
  ComplianceCertificate,
  DailyPirForecast,
  EscrowPaymentRecord,
  ForestryProvider,
  GdprAuditEvent,
  HitlActiveLearningRecord,
  NeighborComplaintRecord,
  ParcelCollaborator,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  QuoteLead,
  RevokedCertificateHashRecord,
  VillageDbscanClusterBundle,
} from '../../types/domain.ts';
import {
  INITIAL_CERTIFICATES,
  INITIAL_PARCELS,
  INITIAL_PROVIDERS,
  INITIAL_QUOTES,
} from '../../data/seedCatalog.ts';
import {
  buildMunicipalGtfGeoJson,
  buildMunicipalGtfKml,
  wgs84ToPtTm06,
} from '../../lib/spatialEngine.ts';
import { detectSentinel2ClearingCompletion } from '../../lib/pirTrendEngine.ts';
import {
  ServerInfraBridge,
  WebPushNotificationHub,
} from '../../lib/serverInfraAndNotifications.ts';
import {
  runDbscanParcelClusteringEpsg3763,
  type GroupBuyParticipantEntry,
} from '../../lib/villageGroupBuyEngine.ts';
import {
  signCertificateWithEd25519AndTsa,
  signGtfGeometryToken,
} from '../services/cryptoSigningService.ts';
import { appendGdprAuditEvent } from '../services/gdprComplianceService.ts';

export interface PirCacheEntry {
  expiresAt: number;
  forecasts: DailyPirForecast[];
  source: 'IPMA Open Data (rcm)' | 'Cache Determinístico Regional IPMA';
  hazardStatus: 'OFFICIAL_LIVE' | 'CACHED_STALE' | 'UNAVAILABLE_RETRY';
}

export interface OverpassCacheEntry {
  expiresAt: number;
  parsed: ParcelVectorContext;
}

export interface OrthophotoCvCacheEntry {
  expiresAt: number;
  analysis: ParcelOrthophotoCvAnalysis;
}

export interface AppStateStore {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  neighborComplaintsStore: NeighborComplaintRecord[];
  providersStore: ForestryProvider[];
  quotesStore: QuoteLead[];
  hitlFeedbackStore: Array<Record<string, unknown>>;
  activeLearningFeedbackStore: HitlActiveLearningRecord[];
  chipperPickupStore: ChipperPickupRequest[];
  collaboratorsStore: ParcelCollaborator[];
  escrowPaymentsStore: EscrowPaymentRecord[];
  groupBuyLeadsStore: GroupBuyParticipantEntry[];
  clusterBundlesStore: VillageDbscanClusterBundle[];
  auditLogStore: GdprAuditEvent[];
  revokedCertificateHashesStore: RevokedCertificateHashRecord[];
  pirRedisCache: Map<string, PirCacheEntry>;
  overpassContextCache: Map<string, OverpassCacheEntry>;
  orthophotoCvCache: Map<string, OrthophotoCvCacheEntry>;
  infraBridge: ServerInfraBridge;
  webPushHub: WebPushNotificationHub;
}

export function createAppStateStore(options?: { skipInfraInit?: boolean }): AppStateStore {
  const infraBridge = new ServerInfraBridge();
  if (!options?.skipInfraInit) {
    void infraBridge.initializeFromEnv().catch(() => {});
  }
  const webPushHub = new WebPushNotificationHub();

  const parcelsStore: ParcelRecord[] = structuredClone(INITIAL_PARCELS);
  const certificatesStore: ComplianceCertificate[] = structuredClone(INITIAL_CERTIFICATES);
  const neighborComplaintsStore: NeighborComplaintRecord[] = [];
  const providersStore: ForestryProvider[] = structuredClone(INITIAL_PROVIDERS);
  const quotesStore: QuoteLead[] = structuredClone(INITIAL_QUOTES);
  const hitlFeedbackStore: Array<Record<string, unknown>> = [];
  const p0 = parcelsStore[0];
  const p0Center = p0?.spatial.centroidWgs84 ?? { lat: 38.7984, lon: -9.4621 };
  const activeLearningFeedbackStore: HitlActiveLearningRecord[] = p0
    ? [
        {
          id: 'al-seed-1',
          orthoTileId: `DGT-25CM-${p0.dico}-SEED`,
          parcelId: p0.id,
          dico: p0.dico,
          explicitGdprOptIn: true,
          rawAiMaskSummary: {
            modelProfile: 'OrthoSeg-KVM-v2',
            crownsCount: p0.cvAnalysis?.crowns.length ?? 6,
            roofsCount: p0.cvAnalysis?.detectedRoofs.length ?? 1,
            overallStatus: 'REVIEWED',
          },
          hitlCorrectedGeoJson: {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: {
                  type: 'Point',
                  coordinates: [p0Center.lon, p0Center.lat],
                },
                properties: {
                  category: 'TREE_CROWN_PROTECTED_QUERCUS',
                  speciesGroup: 'QUERCUS_PROTECTED',
                },
              },
            ],
          },
          submittedAtIso: '2026-05-22T09:30:00.000Z',
        },
      ]
    : [];
  const chipperPickupStore: ChipperPickupRequest[] = p0
    ? [1, 2, 3, 4].map((idx) => {
        const gateWgs = {
          lat: Number((p0Center.lat + idx * 0.00042).toFixed(6)),
          lon: Number((p0Center.lon - idx * 0.00035).toFixed(6)),
        };
        return {
          id: `chipper-seed-${idx}`,
          parcelId: p0.id,
          parcelLabel: `Terreno Vizinho #${idx} (${p0.parish})`,
          municipality: p0.municipality,
          parish: p0.parish,
          dico: p0.dico,
          dicofre: p0.dicofre,
          ownerName: `Morador Aderente #${idx} (${p0.parish})`,
          contactPhone: `+351 910 000 00${idx}`,
          gatePinWgs84: gateWgs,
          gatePinPtTm06: wgs84ToPtTm06(gateWgs),
          estimatedSlashM3: Number((3.5 + idx * 1.2).toFixed(1)),
          biomassDestination:
            idx % 2 === 0 ? 'CENTRAL_BIOMASSA_MUNICIPAL' : 'ESTILHA_COMPOSTAGEM_LOCAL',
          notesPt: 'Ramos desramados empilhados junto ao portão principal.',
          status: 'AGUARDA_VIZINHOS',
          createdAtIso: new Date(Date.now() - idx * 86_400_000).toISOString(),
        };
      })
    : [];
  const collaboratorsStore: ParcelCollaborator[] = [];
  const escrowPaymentsStore: EscrowPaymentRecord[] = [];
  const groupBuyLeadsStore: GroupBuyParticipantEntry[] = [];
  const clusterBundlesStore: VillageDbscanClusterBundle[] = runDbscanParcelClusteringEpsg3763({
    parcels: parcelsStore,
    quotes: quotesStore,
    epsMeters: 1000,
    minPoints: 3,
  });
  const auditLogStore: GdprAuditEvent[] = [];
  const revokedCertificateHashesStore: RevokedCertificateHashRecord[] = [];

  if (certificatesStore[0]) {
    const matchedParcel = parcelsStore.find((p) => p.id === certificatesStore[0].parcelId);
    if (matchedParcel) {
      const satCheck = detectSentinel2ClearingCompletion(matchedParcel);
      if (satCheck.corroborated) {
        certificatesStore[0].satelliteCorroboration = satCheck;
      }
    }
    appendGdprAuditEvent(auditLogStore, {
      actorUid: 'system-ledger',
      eventType: 'CERTIFICATE_ISSUED',
      resourceId: certificatesStore[0].shortCode,
      summaryPt: `Auto Preventivo #${certificatesStore[0].shortCode} registado na cadeia criptográfica SHA-256 (${certificatesStore[0].municipality}).`,
      createdAtIso: certificatesStore[0].issuedAt,
    });
  }

  // Pre-sign seeded certificates with active Ed25519 keypair + RFC 3161 UTC seal
  void (async () => {
    try {
      for (let i = 0; i < certificatesStore.length; i++) {
        certificatesStore[i] = await signCertificateWithEd25519AndTsa(certificatesStore[i]);
      }
    } catch {
      // Ignore in test environments testing missing prod keys
    }
  })();

  return {
    parcelsStore,
    certificatesStore,
    neighborComplaintsStore,
    providersStore,
    quotesStore,
    hitlFeedbackStore,
    activeLearningFeedbackStore,
    chipperPickupStore,
    collaboratorsStore,
    escrowPaymentsStore,
    groupBuyLeadsStore,
    clusterBundlesStore,
    auditLogStore,
    revokedCertificateHashesStore,
    pirRedisCache: new Map<string, PirCacheEntry>(),
    overpassContextCache: new Map<string, OverpassCacheEntry>(),
    orthophotoCvCache: new Map<string, OrthophotoCvCacheEntry>(),
    infraBridge,
    webPushHub,
  };
}

/**
 * Shared single-source GTF SIG export builder (FS2-013: eliminates duplicate KML/GeoJSON logic
 * between `/api/gtf/:reqCode/*` and `/api/v1/gtf/:reqCode/*`).
 */
export function renderMunicipalGtfExport(params: {
  store: Pick<AppStateStore, 'neighborComplaintsStore' | 'parcelsStore'>;
  reqCode: string;
  format: 'geojson' | 'kml' | 'package';
}): {
  contentType: string;
  filename: string;
  body: string;
} {
  const cleanCode = params.reqCode.trim().toUpperCase();
  const rec = params.store.neighborComplaintsStore.find(
    (r) => r.reqCode.toUpperCase() === cleanCode
  );
  const fallbackParcel = params.store.parcelsStore[0];
  const municipality = rec?.municipality ?? fallbackParcel.municipality;
  const dicofre = rec?.dicofre ?? fallbackParcel.dicofre;
  const minDistanceFacadeM =
    rec?.minDistanceFacadeM ?? fallbackParcel.spatial.neighborMinDistanceM;
  const neighborNdvi = rec?.neighborNdvi ?? fallbackParcel.neighborInfo.ndvi;
  const neighborPolygon =
    rec?.neighborPolygon ?? fallbackParcel.spatial.polygons.neighborRiskParcel;
  const buildingPolygon =
    rec?.buildingPolygon ?? fallbackParcel.spatial.polygons.buildingFootprint;

  const geojsonStr = buildMunicipalGtfGeoJson({
    reqCode: rec?.reqCode ?? cleanCode,
    municipality,
    dicofre,
    minDistanceFacadeM,
    neighborNdvi,
    neighborPolygon,
    buildingPolygon,
  });

  if (params.format === 'geojson') {
    return {
      contentType: 'application/geo+json; charset=utf-8',
      filename: `${cleanCode}.geojson`,
      body: geojsonStr,
    };
  }

  const kmlStr = buildMunicipalGtfKml({
    reqCode: rec?.reqCode ?? cleanCode,
    municipality,
    minDistanceFacadeM,
    neighborPolygon,
  });

  if (params.format === 'kml') {
    return {
      contentType: 'application/vnd.google-earth.kml+xml; charset=utf-8',
      filename: `${cleanCode}.kml`,
      body: kmlStr,
    };
  }

  // 'package' -> Signed Municipal GTF SIG Dossier Bundle (FS-055) for QGIS / Câmara Municipal
  const sig = rec?.signedGtfSig ?? signGtfGeometryToken(cleanCode);
  const bundle = {
    schema: 'FAIXASEGURA-GTF-SIG-PACKAGE-2026-V1',
    reqCode: rec?.reqCode ?? cleanCode,
    municipality,
    dicofre,
    crsOfficial: 'EPSG:3763 (ETRS89 / PT-TM06)',
    crsTransport: 'EPSG:4326 (WGS84)',
    qgisZipEndpoint: `/api/v1/gtf/${encodeURIComponent(cleanCode)}/package.zip?sig=${encodeURIComponent(sig)}`,
    legalBasisPt:
      'Artigos 49.º, 57.º e 58.º do Decreto-Lei n.º 82/2021 + Despacho n.º 675/2026 + Despacho n.º 3440/2026',
    hmacSignature: sig,
    generatedAtIso: new Date().toISOString(),
    geojson: JSON.parse(geojsonStr) as Record<string, unknown>,
    kmlXml: kmlStr,
  };

  return {
    contentType: 'application/json; charset=utf-8',
    filename: `${cleanCode}-gtf-sig-package.json`,
    body: JSON.stringify(bundle, null, 2),
  };
}

/**
 * FS2-002 & FS2-023: Checks whether a client mutation carries a stale revision compared
 * against the server store unless `forceOverwrite` is explicitly confirmed by the user.
 */
export function evaluateParcelRevisionGuard(params: {
  existing?: ParcelRecord;
  incomingClientRevision?: number;
  forceOverwrite?: boolean;
}): { conflict: boolean; serverRevision: number } {
  const serverRevision = params.existing?.clientRevision ?? 0;
  if (!params.existing || params.forceOverwrite) {
    return { conflict: false, serverRevision };
  }
  if (
    typeof params.incomingClientRevision === 'number' &&
    params.incomingClientRevision > 0 &&
    params.incomingClientRevision < serverRevision
  ) {
    return { conflict: true, serverRevision };
  }
  return { conflict: false, serverRevision };
}

export function canActorAccessOrMutateParcel(params: {
  parcel: ParcelRecord;
  actor?: { uid: string; email?: string; isAdmin: boolean };
  requireWrite?: boolean;
}): boolean {
  const { parcel, actor, requireWrite } = params;
  if (!parcel.ownerUid) return true;
  if (!actor) return false;
  if (actor.isAdmin || parcel.ownerUid === actor.uid) return true;
  if (!requireWrite) {
    if (parcel.sharedViewerUids?.includes(actor.uid)) return true;
    if (
      actor.email &&
      parcel.sharedViewerEmails?.some((e) => e.toLowerCase() === actor.email!.toLowerCase())
    ) {
      return true;
    }
  }
  return false;
}
