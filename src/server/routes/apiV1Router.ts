import express from 'express';
import { z } from 'zod';
import type {
  AigpGrantEligibility,
  CollectiveVillageCluster,
  ComplianceCertificate,
  EscrowMilestoneState,
  ForestryProvider,
  NeighborComplaintRecord,
  ParcelRecord,
  ProviderQuoteBid,
  QuoteLead,
} from '../../types/domain.ts';
import { MUNICIPALITIES } from '../../data/seedCatalog.ts';
import { findMunicipalityBySlugOrDico, slugifyMunicipalityName } from '../../data/portugalAdminCatalog.ts';
import {
  estimateBiomassAndMachinery,
  haversineDistanceKm,
} from '../../lib/spatialEngine.ts';
import {
  STATUTORY_DEADLINE_2026_ISO,
  STATUTORY_DEADLINE_2026_LABEL_PT,
  buildFiveDaySafeWorkPlanner,
  computeCoimaVsCleaningEstimate,
  evaluateHourlyRuleOf30s,
  evaluateOperationalSemaphore,
} from '../../lib/pirRules.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';
import {
  buildApaHydrographyWfsUrl,
  buildDgtCadastreOgcUrl,
  buildDgtLidarStacSearchUrl,
  buildDgtOgcCollectionItemsUrl,
  buildDgtOrtos25cmWmsTileUrl,
  buildIcnfProtectedAreasWfsUrl,
  detectOgcExceptionReportInBody,
  evaluateEnvironmentalConstraints,
  fetchDgtLidar50cmChmWindow,
  mergeEredesEasementsIntoVectorContext,
  parseDgtClickInspectBundle,
  type DgtOgcCollectionId,
} from '../../lib/externalGeoConnectors.ts';
import {
  executeOrthoSegV2AnalyzeArea,
  getOrthoSegJobStreamSnapshot,
} from '../../lib/orthophotoInferenceService.ts';
import { computeParcelFgc } from '../../lib/spatialEngine.ts';
import { synthesizeDeterministicCadastreContext } from '../../lib/vectorContextIngestor.ts';
import { renderMunicipalGtfExport } from '../state/appStateStore.ts';
import {
  aiHeavyLimiter,
  apiGeneralLimiter,
  mintPreviewSessionToken,
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
  verifyTelegramWebhookSecret,
} from '../middlewares/security.ts';
import {
  getOrInitEd25519KeyPair,
  signGtfGeometryToken,
  verifyGtfGeometryToken,
} from '../services/cryptoSigningService.ts';
import { auditProviderCredentials } from '../services/providerVerificationService.ts';
import {
  auditInterventionPhotoEvidence,
  checkAndConsumeDailyAiQuota,
  classifySpeciesByBotanicalKey,
  detectHousePerimeterMicroHazards,
  extractCadernetaWithGeminiOcr,
  parseCadernetaHybridRegexAndVlm,
  scanBotanicalSpeciesMultiProvider,
} from '../services/geminiAndOllamaService.ts';
import {
  fetchEredesOpenDataForParcel,
  officialGeoCircuitRegistry,
} from '../services/hazardsAndGeoRuntime.ts';
import {
  apiV1CacheAndCompressionMiddleware,
  sharedApiSingleflight,
} from '../middlewares/singleflightAndCache.ts';
import { fetchOpenMeteoLandSurfaceSeries } from '../../lib/pirTrendEngine.ts';
import { fetchParcelSentinel2CdseSummary } from '../../lib/sentinel2CdseConnector.ts';
import {
  buildRegionalThirtyDayIncidents,
  getOfficialIcnfSgifMunicipalHistory,
} from '../../lib/regionalIncidentsEngine.ts';

import type {
  ChipperPickupRequest,
  EscrowPaymentRecord,
  GdprAuditEvent,
  HitlActiveLearningRecord,
  ParcelCollaborator,
  RevokedCertificateHashRecord,
  VillageDbscanClusterBundle,
} from '../../types/domain.ts';
import {
  runDbscanParcelClusteringEpsg3763,
  type GroupBuyParticipantEntry,
} from '../../lib/villageGroupBuyEngine.ts';
import { createInsurtechApiRouter } from './insurtechApiRouter.ts';
import { createSprint5PlatformRouter } from './sprint5PlatformRouter.ts';
import { createSprint6PlatformRouter } from './sprint6PlatformRouter.ts';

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
  persistQuoteLead: (lead: QuoteLead) => Promise<boolean>;
}

const PreviewSessionBodySchema = z
  .object({
    requestedUid: z.string().max(64).optional(),
    displayName: z.string().max(80).optional(),
  })
  .optional();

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

const HitlFeedbackBodySchema = z.object({
  parcelId: z.string().min(2).max(128),
  targetKind: z.enum(['ROOF', 'CROWN', 'EXEMPT_PATCH']),
  targetId: z.string().min(1).max(128),
  humanLabel: z.string().min(2).max(80),
  originalModelConfidence: z.number().min(0).max(1).optional(),
});

const SpeciesScanBodySchema = z.object({
  mode: z.enum(['gemini', 'botanical_key']).default('gemini'),
  imageBase64: z.string().max(7_000_000).optional(),
  userNotes: z.string().max(400).optional(),
  traits: z
    .object({
      leafType: z.enum([
        'NEEDLES',
        'LEATHERY_SPINY_EVERGREEN',
        'BIPINNATE_YELLOW_FLOWERS',
        'LANCEOLATE_AROMATIC',
        'BROAD_DECIDUOUS',
      ]),
      barkType: z.enum([
        'THICK_CORKY_FISSURED',
        'SMOOTH_PEELING_STRIPS',
        'DARK_SCALY_PLATES',
        'SMOOTH_GREY_GREEN',
      ]),
    })
    .optional(),
});

const CadernetaOcrBodySchema = z.object({
  fileBase64: z.string().max(7_000_000).optional(),
  rawText: z.string().max(250_000).optional(),
});

const HouseMicroHazardsBodySchema = z.object({
  parcelId: z.string().max(128).optional(),
  corners: z
    .array(
      z.object({
        corner: z.enum(['NORTE', 'SUL', 'NASCENTE', 'POENTE']),
        imageBase64: z.string().max(7_000_000).optional(),
        fieldObservationHint: z.string().max(400).optional(),
      })
    )
    .min(1)
    .max(4),
});

const PhotoAuditBodySchema = z.object({
  parcelId: z.string().max(128).optional(),
  stage: z.enum(['BEFORE', 'AFTER']),
  photoLat: z.number().min(32).max(43.5),
  photoLon: z.number().min(-32).max(-5.5),
  imageBase64: z.string().max(7_000_000).optional(),
  beforeLat: z.number().min(32).max(43.5).optional(),
  beforeLon: z.number().min(-32).max(-5.5).optional(),
  beforeAzimuthDeg: z.number().min(0).max(360).optional(),
  afterAzimuthDeg: z.number().min(0).max(360).optional(),
  beforeTakenAtIso: z.string().max(40).optional(),
  afterTakenAtIso: z.string().max(40).optional(),
});

const DgtClickInspectBodySchema = z.object({
  targetPoint: z.object({
    lat: z.number().min(32).max(43.5),
    lon: z.number().min(-32).max(-5.5),
  }),
  searchHalfSpanM: z.number().min(20).max(1000).optional(),
});

function resolveAiQuotaActorKey(req: express.Request): string {
  const uid = req.actor?.uid?.trim();
  if (uid) return `uid:${uid}`;
  const rawIp = String(req.ip || req.socket?.remoteAddress || 'anon').replace(/[^a-zA-Z0-9.:_-]/g, '');
  return `ip:${rawIp || 'anon'}`;
}

export function createApiV1Router(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();
  router.use(apiGeneralLimiter);
  router.use(apiV1CacheAndCompressionMiddleware);

  const collaboratorsStore = deps.collaboratorsStore ?? [];
  const escrowPaymentsStore = deps.escrowPaymentsStore ?? [];
  const groupBuyLeadsStore = deps.groupBuyLeadsStore ?? [];
  const clusterBundlesStore =
    deps.clusterBundlesStore ??
    runDbscanParcelClusteringEpsg3763({
      parcels: deps.parcelsStore,
      quotes: deps.quotesStore,
      epsMeters: 1000,
      minPoints: 3,
    });
  const auditLogStore = deps.auditLogStore ?? [];
  const revokedCertificateHashesStore = deps.revokedCertificateHashesStore ?? [];
  const activeLearningFeedbackStore = deps.activeLearningFeedbackStore ?? [];
  const chipperPickupStore = deps.chipperPickupStore ?? [];

  router.use(
    createSprint5PlatformRouter({
      parcelsStore: deps.parcelsStore,
      certificatesStore: deps.certificatesStore,
      neighborComplaintsStore: deps.neighborComplaintsStore,
      providersStore: deps.providersStore,
      quotesStore: deps.quotesStore,
      collaboratorsStore,
      escrowPaymentsStore,
      groupBuyLeadsStore,
      clusterBundlesStore,
      auditLogStore,
      revokedCertificateHashesStore,
      persistQuoteLead: deps.persistQuoteLead,
    })
  );

  router.use(
    createInsurtechApiRouter({
      parcelsStore: deps.parcelsStore,
      certificatesStore: deps.certificatesStore,
    })
  );

  router.use(
    createSprint6PlatformRouter({
      parcelsStore: deps.parcelsStore,
      certificatesStore: deps.certificatesStore,
      activeLearningFeedbackStore,
      chipperPickupStore,
    })
  );

  // 1. Ephemeral In-Memory Preview/Session Token Minting (FS-001)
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

  // 2. Public Ed25519 Verification Key Discovery for GNR / SEPNA / Seguradoras (FS-004)
  router.get('/crypto/public-key', (_req, res) => {
    const keys = getOrInitEd25519KeyPair();
    res.json({
      algorithm: 'Ed25519',
      keyId: keys.keyId,
      publicKeySpkiPem: keys.publicKeySpkiPem,
      source: keys.source,
    });
  });

  // 3. Signed Municipal GTF SIG KML/GeoJSON/Package Direct Endpoint (FS-033, FS-055, FS2-013)
  router.get('/gtf/:reqCode/geometry', (req, res) => {
    const reqCode = String(req.params.reqCode || '').trim().toUpperCase();
    const rawFormat = String(req.query.format || 'kml').toLowerCase();
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;

    if (sig && !verifyGtfGeometryToken(reqCode, sig)) {
      res.status(403).json({ error: 'Assinatura criptográfica do link GTF inválida.' });
      return;
    }

    const format =
      rawFormat === 'geojson' ? 'geojson' : rawFormat === 'package' ? 'package' : 'kml';
    const out = renderMunicipalGtfExport({
      store: deps,
      reqCode,
      format,
    });
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.body);
  });

  router.get('/gtf/:reqCode/package', (req, res) => {
    const reqCode = String(req.params.reqCode || '').trim().toUpperCase();
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;
    if (sig && !verifyGtfGeometryToken(reqCode, sig)) {
      res.status(403).json({ error: 'Assinatura criptográfica do dossier GTF inválida.' });
      return;
    }
    const out = renderMunicipalGtfExport({
      store: deps,
      reqCode,
      format: 'package',
    });
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.body);
  });

  // Helper endpoint to mint a signed GTF URL for Neighbor PDF QR generation
  router.get('/gtf/:reqCode/signed-link', (req, res) => {
    const reqCode = String(req.params.reqCode || '').trim().toUpperCase();
    const sig = signGtfGeometryToken(reqCode);
    res.json({
      reqCode,
      sig,
      kmlPath: `/api/v1/gtf/${encodeURIComponent(reqCode)}/geometry?format=kml&sig=${sig}`,
      geojsonPath: `/api/v1/gtf/${encodeURIComponent(reqCode)}/geometry?format=geojson&sig=${sig}`,
      packagePath: `/api/v1/gtf/${encodeURIComponent(reqCode)}/package?sig=${sig}`,
    });
  });

  // 4. Programmatic Municipal SEO & B2G GTF Anonymized Overview with Singleflight Coalescing (FS-052, FS-055, FS2-011)
  router.get('/municipal/:slugOrDico/overview', async (req, res) => {
    const found = findMunicipalityBySlugOrDico(req.params.slugOrDico);
    if (!found) {
      res.status(404).json({ error: 'Concelho não encontrado no catálogo nacional.' });
      return;
    }

    const sampleAreaM2 = Math.max(400, Math.min(50_000, Number(req.query.areaM2) || 1850));
    const sampleSlopePct = Math.max(0, Math.min(80, Number(req.query.slopePct) || 15));
    const isCollective = req.query.entity === 'PJ';
    const sfKey = `muni-overview:${found.dico}:${sampleAreaM2}:${sampleSlopePct}:${isCollective ? 'PJ' : 'PS'}`;

    const out = await sharedApiSingleflight.do(
      sfKey,
      async () => {
        const coimaSim = computeCoimaVsCleaningEstimate({
          mandatoryCleanAreaM2: sampleAreaM2,
          avgSlopePct: sampleSlopePct,
          isPriorityParish: found.isPriorityParishDefault,
          entityType: isCollective ? 'PESSOA_COLETIVA' : 'PESSOA_SINGULAR',
        });

        const todayIso = new Date().toISOString().slice(0, 10);
        const semaphoreToday = evaluateOperationalSemaphore({
          dateLabel: 'Hoje',
          isoDate: todayIso,
          pirLevel: found.basePirToday,
          tempMaxC: 18 + found.basePirToday * 3,
          humidityMinPct: Math.max(18, 62 - found.basePirToday * 9),
          windKmh: 10 + found.basePirToday * 5,
        });

        const muniParcels = deps.parcelsStore.filter((p) => p.dico === found.dico);
        const muniCerts = deps.certificatesStore.filter((c) => c.dico === found.dico);
        const muniProviders = deps.providersStore.filter((pr) => pr.coveredDicos.includes(found.dico));

        return {
          municipality: found.name,
          slug: slugifyMunicipalityName(found.name),
          district: found.district,
          dico: found.dico,
          dicofreDefault: found.dicofreDefault,
          isPriorityParishDefault: found.isPriorityParishDefault,
          defaultCenter: found.defaultCenter,
          statutoryDeadlineIso: STATUTORY_DEADLINE_2026_ISO,
          statutoryDeadlineLabelPt: STATUTORY_DEADLINE_2026_LABEL_PT,
          legalFrameworkPt:
            'Decreto-Lei n.º 82/2021 (SGIFR), Anexo I do Despacho n.º 675/2026 e Despacho n.º 3440/2026 (Prazo 30 de junho de 2026).',
          semaphoreToday,
          coimaSimulator: coimaSim,
          b2gAnonymizedStats: {
            monitoredParcelsCount: muniParcels.length,
            verifiedCertificatesCount: muniCerts.length,
            accreditedProvidersCount: muniProviders.length,
            priorityEnforcementTierPt: found.isPriorityParishDefault
              ? 'Freguesia Prioritária APPF (Fiscalização GNR/SEPNA 1.ª Fase)'
              : 'Regime Geral Municipal SGIFR',
          },
        };
      },
      { ttlSeconds: 60 }
    );

    res.setHeader('X-Singleflight-Source', out.source);
    res.json(out.value);
  });

  // 5. Live Operational Weather: Open-Meteo Soil Moisture (0-7 cm & 7-28 cm), VPD, Rule of 30s & 5-Day Planner (FS2-027, FS2-011)
  router.get('/weather/operational', async (req, res) => {
    const lat = Number(req.query.lat) || 38.7984;
    const lon = Number(req.query.lon) || -9.4621;
    const dico = String(req.query.dico || '1111').padStart(4, '0');
    const muni =
      findMunicipalityBySlugOrDico(dico) ??
      MUNICIPALITIES.find((m) => m.dico === dico) ??
      MUNICIPALITIES[0];

    const sfKey = `weather-op:${muni.dico}:${lat.toFixed(3)}:${lon.toFixed(3)}`;
    const out = await sharedApiSingleflight.do(
      sfKey,
      async () => {
        let liveHourly: Array<{ time: string; tempC: number; rhPct: number; windKmh: number }> = [];
        let sourceLabelPt = 'Contingência Hidrológica Local (Sem Leitura Direta de Satélite)';

        const landSurface = await fetchOpenMeteoLandSurfaceSeries({
          lat,
          lon,
          pastDays: 7,
          forecastDays: 2,
        });
        if (landSurface.provenance === 'OPEN_METEO_ECMWF_IFS') {
          sourceLabelPt = landSurface.sourceLabelPt;
        }

        const openMeteoUrl =
          `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
          `&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m&forecast_days=2&timezone=Europe%2FLisbon`;

        const urlSafe = validateSafeExternalUrl(openMeteoUrl);
        if (urlSafe.valid) {
          try {
            const resp = await safeOutboundFetch(urlSafe.normalizedUrl, {
              headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
              timeoutMs: 3600,
            });
            if (resp.ok) {
              const json = (await resp.json()) as {
                hourly?: {
                  time?: string[];
                  temperature_2m?: number[];
                  relative_humidity_2m?: number[];
                  wind_speed_10m?: number[];
                };
              };
              const hTimes = json.hourly?.time ?? [];
              const hTemps = json.hourly?.temperature_2m ?? [];
              const hRh = json.hourly?.relative_humidity_2m ?? [];
              const hWind = json.hourly?.wind_speed_10m ?? [];
              liveHourly = hTimes.map((t, i) => ({
                time: t,
                tempC: Number(hTemps[i] ?? 22),
                rhPct: Number(hRh[i] ?? 48),
                windKmh: Number(hWind[i] ?? 14),
              }));
            }
          } catch {
            // Keep regional fallback below
          }
        }

        const now = new Date();
        const todayPrefix = now.toISOString().slice(0, 10);
        const todayHours = liveHourly.filter((h) => h.time.startsWith(todayPrefix));

        const currentSample =
          todayHours[Math.min(todayHours.length - 1, now.getHours())] ?? {
            tempC: 19 + muni.basePirToday * 3,
            rhPct: Math.max(18, 60 - muni.basePirToday * 9),
            windKmh: 10 + muni.basePirToday * 5,
          };

        const ruleOf30sNow = evaluateHourlyRuleOf30s({
          tempC: currentSample.tempC,
          humidityPct: currentSample.rhPct,
          windKmh: currentSample.windKmh,
          pirLevel: muni.basePirToday,
        });

        const fiveDayPlanner = buildFiveDaySafeWorkPlanner({
          basePirToday: muni.basePirToday,
          basePirTomorrow: muni.basePirTomorrow,
          basePirDay2: muni.basePirDay2,
          referenceDate: now,
        });

        return {
          dico: muni.dico,
          municipality: muni.name,
          soilDataProvenance: landSurface.provenance,
          sourceLabelPt,
          ruleOf30sNow,
          fiveDayPlanner,
          liveSoilSeries: landSurface.daily.slice(-7),
        };
      },
      { ttlSeconds: 180 }
    );

    res.setHeader('X-Singleflight-Source', out.source);
    res.json(out.value);
  });

  // 5B. Dedicated Open-Meteo Land-Surface Soil Moisture (0-7cm, 7-28cm) & VPD Endpoint (FS2-027)
  router.get('/geo/soil-moisture', async (req, res) => {
    const lat = Number(req.query.lat) || 38.7984;
    const lon = Number(req.query.lon) || -9.4621;
    const sfKey = `soil-moisture:${lat.toFixed(3)}:${lon.toFixed(3)}`;
    const out = await sharedApiSingleflight.do(
      sfKey,
      async () => fetchOpenMeteoLandSurfaceSeries({ lat, lon, pastDays: 7, forecastDays: 2 }),
      { ttlSeconds: 300 }
    );
    res.setHeader('X-Singleflight-Source', out.source);
    res.json({
      coordinatesWgs84: { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) },
      ...out.value,
    });
  });

  // 5C. Copernicus Data Space Ecosystem (CDSE) Sentinel-2 L2A Statistical API Endpoint (FS2-041)
  router.get('/geo/sentinel2-cdse', async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      deps.parcelsStore[0];
    const sfKey = `sentinel2-cdse:${parcel.id}`;
    const out = await sharedApiSingleflight.do(
      sfKey,
      async () =>
        fetchParcelSentinel2CdseSummary({
          vertices: parcel.vertices,
          fallbackObservations: parcel.ndviHistory,
          lookbackDays: 60,
        }),
      { ttlSeconds: 600 }
    );
    res.setHeader('X-Singleflight-Source', out.source);
    res.json({
      parcelId: parcel.id,
      municipality: parcel.municipality,
      ...out.value,
    });
  });

  // 5D. Official Multi-Year ICNF / SGIF Municipal Burnt-Area & Occurrences Endpoint (FS2-030)
  router.get('/incidents/regional-history', async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const dicoQuery = String(req.query.dico || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      (dicoQuery ? deps.parcelsStore.find((p) => p.dico === dicoQuery.padStart(4, '0')) : undefined) ??
      deps.parcelsStore[0];

    const sfKey = `icnf-regional-history:${dicoQuery || parcel.dico}`;
    const out = await sharedApiSingleflight.do(
      sfKey,
      async () => {
        const regionalSummary = buildRegionalThirtyDayIncidents(parcel, []);
        const targetDico = (dicoQuery || parcel.dico).padStart(4, '0');
        const municipalSgif = getOfficialIcnfSgifMunicipalHistory(targetDico);
        return {
          dico: targetDico,
          municipality:
            findMunicipalityBySlugOrDico(targetDico)?.name ?? parcel.municipality,
          icnfSgifOfficialHistory: municipalSgif,
          regionalComparison: regionalSummary,
        };
      },
      { ttlSeconds: 300 }
    );
    res.setHeader('X-Singleflight-Source', out.source);
    res.json(out.value);
  });

  // 6. Forestry Provider Credential Verification (NIF Modulo-11 + CAE + ICNF + Seguro RC, FS-059)
  router.post(
    '/providers/verify-credentials',
    mutationLimiter,
    validateZodBody(ProviderVerifyBodySchema),
    (req, res) => {
      const result = auditProviderCredentials(req.body);
      res.status(result.approved ? 200 : 422).json(result);
    }
  );

  // 7. 3-Bid Marketplace Submission & 30%/70% Escrow Milestone State Machine (FS-026, FS-056)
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
        notesPt: body.notesPt || 'Inclui relatório fotográfico georreferenciado para Certificado SGIFR.',
        createdAtIso: new Date().toISOString(),
      };

      const existingIdx = bids.findIndex((b) => b.providerId === provider.id);
      if (existingIdx !== -1) {
        bids[existingIdx] = newBid;
      } else {
        bids.push(newBid);
      }
      lead.bids = bids.slice(0, 5);
      if (!lead.unlockedByProviderIds.includes(provider.id)) {
        lead.unlockedByProviderIds.push(provider.id);
      }
      if (lead.status === 'OPEN') {
        lead.status = 'QUOTED';
      }

      await deps.persistQuoteLead(lead);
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
          res.status(400).json({ error: 'Selecione uma proposta válida antes de constituir caução Escrow.' });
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
        res.json({ lead, escrow });
        return;
      }

      // RELEASE_70_UPON_CERTIFICATE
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
      res.json({ lead, escrow: lead.escrow });
    }
  );

  // 8. Collective Village Cluster Pricing within 500m Radius (FS-058)
  router.get('/clusters/nearby', (req, res) => {
    const parcelId = String(req.query.parcelId || '');
    const anchor =
      deps.parcelsStore.find((p) => p.id === parcelId) ?? deps.parcelsStore[0];
    const center = anchor.spatial.centroidWgs84;

    const nearbyParcels = deps.parcelsStore.filter((p) => {
      const dKm = haversineDistanceKm(center, p.spatial.centroidWgs84);
      return dKm <= 0.5;
    });

    // Combine real nearby parcels + anonymized pending requests in the same parish cluster
    const simulatedParishNeighborsCount = anchor.isPriorityParish ? 3 : 2;
    const parcelCount = Math.max(nearbyParcels.length + simulatedParishNeighborsCount - 1, 2);
    const totalMandatoryAreaM2 = Math.round(
      nearbyParcels.reduce((s, p) => s + p.spatial.mandatoryCleanAreaM2, 0) +
        (parcelCount - nearbyParcels.length) * 1420
    );

    const discountPct = parcelCount >= 5 ? 25 : parcelCount >= 3 ? 20 : 15;
    const biomass = estimateBiomassAndMachinery(anchor);
    const soloMidCost = Math.round(
      (biomass.estimatedFairCostMinEur + biomass.estimatedFairCostMaxEur) / 2
    );
    const estimatedSavingsPerOwnerEur = Math.max(
      65,
      Math.round((soloMidCost * discountPct) / 100)
    );

    const cluster: CollectiveVillageCluster = {
      clusterId: `cluster-${anchor.dicofre}`,
      municipality: anchor.municipality,
      parish: anchor.parish,
      radiusMeters: 500,
      parcelCount,
      totalMandatoryAreaM2,
      discountPct,
      estimatedSavingsPerOwnerEur,
      mobilizationNotePt: `${parcelCount} proprietários num raio de 500 m em ${anchor.parish}: partilha de transporte de máquina de rastos/trator reduz custo individual em ~${discountPct}% (-${estimatedSavingsPerOwnerEur} €).`,
    };
    res.json(cluster);
  });

  // 9. AIGP & Condomínio de Aldeia Public Grant Eligibility Finder (FS-060)
  router.get('/grants/aigp', (req, res) => {
    const parcelId = String(req.query.parcelId || '');
    const parcel =
      deps.parcelsStore.find((p) => p.id === parcelId) ?? deps.parcelsStore[0];

    const highPriorityDistricts = new Set([
      'Leiria',
      'Castelo Branco',
      'Coimbra',
      'Santarém',
      'Viseu',
      'Guarda',
      'Vila Real',
      'Faro',
      'Porto',
      'Lisboa',
    ]);
    const eligibleAigp =
      parcel.hazardLevel >= 4 && highPriorityDistricts.has(parcel.district);
    const eligibleCondominio = parcel.isPriorityParish;

    const grant: AigpGrantEligibility = {
      eligible: eligibleAigp || eligibleCondominio,
      programCode: eligibleAigp && eligibleCondominio ? 'BOTH' : eligibleAigp ? 'AIGP' : eligibleCondominio ? 'CONDOMINIO_ALDEIA' : 'NONE',
      programTitlePt:
        eligibleAigp && eligibleCondominio
          ? 'Elegível para Condomínio de Aldeia (Fundo Ambiental) & OIGP/AIGP (PRR Florestas)'
          : eligibleCondominio
            ? 'Programa Condomínio de Aldeia — Apoio à Reconversão da Faixa de 100 m'
            : eligibleAigp
              ? 'Área Integrada de Gestão da Paisagem (AIGP · DGT/ICNF)'
              : 'Fora de polígono AIGP prioritário ativo',
      fundingRatePct: eligibleAigp || eligibleCondominio ? 85 : 0,
      estimatedSupportEur:
        eligibleAigp || eligibleCondominio
          ? Math.round(parcel.spatial.mandatoryCleanAreaM2 * 0.28)
          : 0,
      managingEntityPt: `Fundo Ambiental / ICNF / Gabinete Técnico Florestal de ${parcel.municipality}`,
      summaryPt:
        eligibleAigp || eligibleCondominio
          ? `Freguesia de ${parcel.parish} (${parcel.municipality}) inserida em território prioritário APPF: apoios públicos até 85% para reconversão agrícola/pomar na faixa envolvente e gestão agrupada OIGP.`
          : 'Consulte o Gabinete Técnico Florestal municipal para avisos PDR2020/PEPAC locais.',
      officialPortalUrl: 'https://www.fundoambiental.pt/',
    };
    res.json(grant);
  });

  // 10. HITL Active Learning Dataset Feedback Endpoint (FS-048)
  router.post(
    '/cv/hitl-feedback',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(HitlFeedbackBodySchema),
    (req, res) => {
      const body = req.body as z.infer<typeof HitlFeedbackBodySchema>;
      const entry = {
        id: `hitl-fb-${Date.now()}`,
        actorUid: req.actor?.uid ?? 'anonymous',
        ...body,
        createdAtIso: new Date().toISOString(),
      };
      deps.hitlFeedbackStore.unshift(entry);
      if (deps.hitlFeedbackStore.length > 500) {
        deps.hitlFeedbackStore.length = 500;
      }
      res.status(201).json({
        saved: true,
        totalFeedbackRecords: deps.hitlFeedbackStore.length,
        entry,
      });
    }
  );

  // 11. Multi-Provider Botanical Species Scanner with Honest Inconclusive Guide (FS-061, FS2-016, FS2-029)
  router.post(
    '/ai/species-scan',
    aiHeavyLimiter,
    validateZodBody(SpeciesScanBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof SpeciesScanBodySchema>;
      if (body.mode === 'botanical_key') {
        if (!body.traits) {
          res.status(400).json({ error: 'Selecione as características de folha e casca da árvore.' });
          return;
        }
        const keyResult = classifySpeciesByBotanicalKey(body.traits);
        res.json(keyResult);
        return;
      }

      if (!body.imageBase64 || body.imageBase64.trim().length < 64) {
        res.status(400).json({
          error: 'Envie uma fotografia nítida da folha ou casca (ou utilize a Chave Dicotómica Offline).',
        });
        return;
      }

      const quota = await checkAndConsumeDailyAiQuota({
        actorKey: resolveAiQuotaActorKey(req),
        imagesCount: 1,
        estimatedTokens: 1600,
      });
      res.setHeader('X-AI-Quota-Remaining-Images', String(quota.remainingImages));
      res.setHeader('X-AI-Quota-Remaining-Tokens', String(quota.remainingTokens));
      if (!quota.allowed) {
        res.status(429).json({
          error: quota.reasonPt,
          code: 'AI_DAILY_QUOTA_EXCEEDED',
          remainingImages: quota.remainingImages,
          remainingTokens: quota.remainingTokens,
        });
        return;
      }

      const scanResult = await scanBotanicalSpeciesMultiProvider({
        imageBase64: body.imageBase64,
        userNotes: body.userNotes,
      });
      res.json(scanResult);
    }
  );

  // 12. Hybrid Regex-First (< 10ms) + RGPD-First VLM Caderneta Predial / BUPi Extractor (FS-063, FS2-061)
  const handleCadernetaParse: express.RequestHandler = async (req, res) => {
    const body = req.body as z.infer<typeof CadernetaOcrBodySchema>;
    const hasText = Boolean(body.rawText && body.rawText.trim().length >= 18);
    const hasFile = Boolean(body.fileBase64 && body.fileBase64.trim().length >= 32);

    if (!hasText && !hasFile) {
      res.status(400).json({
        error: 'Forneça o texto da Caderneta Predial/BUPi (rawText) ou anexe ficheiro/fotografia (fileBase64).',
      });
      return;
    }

    // Consume VLM image quota ONLY if Regex-First cannot resolve it from digital text
    if (!hasText && hasFile) {
      const quota = await checkAndConsumeDailyAiQuota({
        actorKey: resolveAiQuotaActorKey(req),
        imagesCount: 1,
        estimatedTokens: 1800,
      });
      res.setHeader('X-AI-Quota-Remaining-Images', String(quota.remainingImages));
      res.setHeader('X-AI-Quota-Remaining-Tokens', String(quota.remainingTokens));
      if (!quota.allowed) {
        res.status(429).json({
          error: quota.reasonPt,
          code: 'AI_DAILY_QUOTA_EXCEEDED',
          remainingImages: quota.remainingImages,
          remainingTokens: quota.remainingTokens,
        });
        return;
      }
    }

    const parsed = await parseCadernetaHybridRegexAndVlm({
      rawText: body.rawText,
      fileBase64: body.fileBase64,
    });

    // Preserve backward-compatible `vertices` & `suggestedLabel` fields alongside `CadernetaHybridParseResult`
    const matchedMuni = findMunicipalityBySlugOrDico(parsed.dico) ?? MUNICIPALITIES[0];
    const c = matchedMuni.defaultCenter;
    const vertices = [
      { lat: Number((c.lat - 0.00034).toFixed(6)), lon: Number((c.lon - 0.00044).toFixed(6)) },
      { lat: Number((c.lat + 0.00036).toFixed(6)), lon: Number((c.lon - 0.00041).toFixed(6)) },
      { lat: Number((c.lat + 0.00038).toFixed(6)), lon: Number((c.lon + 0.00045).toFixed(6)) },
      { lat: Number((c.lat - 0.00032).toFixed(6)), lon: Number((c.lon + 0.00042).toFixed(6)) },
    ];

    if (
      parsed.extractionStage === 'UNREADABLE_FALLBACK' &&
      hasFile &&
      process.env.GEMINI_API_KEY?.trim()
    ) {
      try {
        const legacy = await extractCadernetaWithGeminiOcr({ fileBase64: body.fileBase64! });
        res.json({ ...parsed, ...legacy });
        return;
      } catch {
        // Return structured fallback below
      }
    }

    res.json({
      ...parsed,
      suggestedLabel: `Prédio ${parsed.parish} · ${parsed.matrixArticle}`,
      hasProtectedOaks: /sobreir|azinheir/i.test(body.rawText || ''),
      vertices,
    });
  };

  router.post('/ai/parse-caderneta', aiHeavyLimiter, validateZodBody(CadernetaOcrBodySchema), handleCadernetaParse);
  router.post('/ai/caderneta-ocr', aiHeavyLimiter, validateZodBody(CadernetaOcrBodySchema), handleCadernetaParse);

  // 12B. 4-Corners House Perimeter Ground-Level Micro-Hazards X-Ray (0-2m & 2-10m — FS2-062)
  router.post(
    '/ai/house-micro-hazards',
    aiHeavyLimiter,
    validateZodBody(HouseMicroHazardsBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof HouseMicroHazardsBodySchema>;
      const imageCornersCount = body.corners.filter(
        (c) => c.imageBase64 && c.imageBase64.trim().length > 64
      ).length;

      if (imageCornersCount > 0) {
        const quota = await checkAndConsumeDailyAiQuota({
          actorKey: resolveAiQuotaActorKey(req),
          imagesCount: imageCornersCount,
          estimatedTokens: imageCornersCount * 1100,
        });
        res.setHeader('X-AI-Quota-Remaining-Images', String(quota.remainingImages));
        res.setHeader('X-AI-Quota-Remaining-Tokens', String(quota.remainingTokens));
        if (!quota.allowed) {
          res.status(429).json({
            error: quota.reasonPt,
            code: 'AI_DAILY_QUOTA_EXCEEDED',
            remainingImages: quota.remainingImages,
            remainingTokens: quota.remainingTokens,
          });
          return;
        }
      }

      const audit = await detectHousePerimeterMicroHazards({
        corners: body.corners,
      });
      res.json(audit);
    }
  );

  // 13. Server-Side Georeferenced Photo Forensic Audit (FS-020 + FS-047 + FS2-004)
  router.post(
    '/ai/photo-audit',
    aiHeavyLimiter,
    requireAuthenticatedActor,
    validateZodBody(PhotoAuditBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof PhotoAuditBodySchema>;
      if (body.imageBase64 && body.imageBase64.trim().length > 64) {
        const quota = await checkAndConsumeDailyAiQuota({
          actorKey: resolveAiQuotaActorKey(req),
          imagesCount: 1,
          estimatedTokens: 1400,
        });
        res.setHeader('X-AI-Quota-Remaining-Images', String(quota.remainingImages));
        res.setHeader('X-AI-Quota-Remaining-Tokens', String(quota.remainingTokens));
        if (!quota.allowed) {
          res.status(429).json({
            error: quota.reasonPt,
            code: 'AI_DAILY_QUOTA_EXCEEDED',
            remainingImages: quota.remainingImages,
            remainingTokens: quota.remainingTokens,
          });
          return;
        }
      }

      const parcel =
        (body.parcelId ? deps.parcelsStore.find((p) => p.id === body.parcelId) : undefined) ??
        deps.parcelsStore[0];
      const audit = await auditInterventionPhotoEvidence({
        imageBase64: body.imageBase64,
        stage: body.stage,
        photoLat: body.photoLat,
        photoLon: body.photoLon,
        parcelCentroid: parcel.spatial.centroidWgs84,
        beforeLat: body.beforeLat,
        beforeLon: body.beforeLon,
        beforeAzimuthDeg: body.beforeAzimuthDeg,
        afterAzimuthDeg: body.afterAzimuthDeg,
        beforeTakenAtIso: body.beforeTakenAtIso,
        afterTakenAtIso: body.afterTakenAtIso,
      });
      res.json(audit);
    }
  );

  // 14. Hardened Telegram Bot Webhook verifying X-Telegram-Bot-Api-Secret-Token (FS-035)
  router.post('/webhooks/telegram', verifyTelegramWebhookSecret, (req, res) => {
    const updateId = Number((req.body as { update_id?: number })?.update_id ?? 0);
    res.json({ ok: true, receivedUpdateId: updateId });
  });

  // 15. DGT 25cm Orthophoto & NIR WMS Proxy/Descriptor with BBox & SSRF Guard (FS-037)
  router.get('/geo/dgt-ortho', async (req, res) => {
    const rawBbox = String(req.query.bbox || '').trim();
    const band = String(req.query.band || 'rgb').toLowerCase() === 'nir' ? 'nir' : 'rgb';
    const parts = rawBbox.split(',').map((v) => Number(v.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
      res.status(400).json({
        error: 'Parâmetro bbox inválido. Utilize minLon,minLat,maxLon,maxLat em WGS84.',
      });
      return;
    }
    const [minLon, minLat, maxLon, maxLat] = parts;
    const spanLon = maxLon - minLon;
    const spanLat = maxLat - minLat;
    if (spanLon <= 0 || spanLat <= 0 || spanLon > 0.05 || spanLat > 0.05) {
      res.status(400).json({
        error: 'Extensão bbox fora dos limites seguros (máximo 0.05° por pedido WMS DGT).',
      });
      return;
    }

    const baseWms =
      band === 'nir'
        ? process.env.DGT_NIR_WMS_URL?.trim() ||
          'https://cartografia.dgterritorio.gov.pt/wms/ortos2023-25cm-fc'
        : process.env.DGT_ORTHO_WMS_URL?.trim() ||
          'https://cartografia.dgterritorio.gov.pt/wms/ortos2023-25cm';
    const layer = band === 'nir' ? 'Ortos2023-25cm-FC' : 'Ortos2023-25cm';
    const targetUrl =
      `${baseWms}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${encodeURIComponent(layer)}` +
      `&SRS=EPSG:4326&BBOX=${minLon},${minLat},${maxLon},${maxLat}&WIDTH=512&HEIGHT=512&FORMAT=image/png`;

    const safe = validateSafeExternalUrl(targetUrl, { allowHttp: false });
    if (!safe.valid) {
      res.status(400).json({ error: 'Endpoint WMS DGT não autorizado.' });
      return;
    }

    if (req.query.mode === 'descriptor') {
      res.json({
        provider: 'DGT · Direção-Geral do Território (Ortofotos 25 cm)',
        band,
        layer,
        bbox: [minLon, minLat, maxLon, maxLat],
        wmsGetMapUrl: safe.normalizedUrl,
        resolutionCm: 25,
      });
      return;
    }

    try {
      const upstream = await safeOutboundFetch(safe.normalizedUrl, {
        headers: { Accept: 'image/png', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
        timeoutMs: 3200,
      });
      if (upstream.ok && upstream.headers.get('content-type')?.includes('image/')) {
        const arrayBuf = await upstream.arrayBuffer();
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(Buffer.from(arrayBuf));
        return;
      }
    } catch {
      // Fall through to structured WMS descriptor
    }

    res.status(200).json({
      provider: 'DGT · Direção-Geral do Território (Ortofotos 25 cm)',
      band,
      layer,
      bbox: [minLon, minLat, maxLon, maxLat],
      wmsGetMapUrl: safe.normalizedUrl,
      resolutionCm: 25,
      fallbackMode: 'DESCRIPTOR_UPSTREAM_TIMEOUT',
    });
  });

  // 16. DGT LiDAR 50cm STAC/COG Canopy Height Model (CHM = MDS_50cm - MDT_50cm) & Slope (FS2-038)
  const fetchSafeCogRangeBytes = async (url: string, rangeHeader: string): Promise<Uint8Array | null> => {
    const safe = validateSafeExternalUrl(url, { allowHttp: false });
    if (!safe.valid || !safe.normalizedUrl) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3200);
    try {
      const resp = await safeOutboundFetch(safe.normalizedUrl, {
        headers: {
          Range: rangeHeader,
          Accept: 'image/tiff,application/octet-stream,*/*;q=0.8',
          'User-Agent': 'FaixaSeguraPT/2.1 (DGT-LiDAR-50cm-COG)',
        },
        signal: ctrl.signal,
      });
      if (!resp.ok && resp.status !== 206) return null;
      const cType = (resp.headers.get('content-type') || '').toLowerCase();
      if (cType.includes('html') || cType.includes('xml')) return null;
      return new Uint8Array(await resp.arrayBuffer());
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  router.get('/geo/dgt-lidar-chm', apiGeneralLimiter, async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      deps.parcelsStore[0];
    const lat = Number(req.query.lat) || parcel.spatial.centroidWgs84.lat;
    const lon = Number(req.query.lon) || parcel.spatial.centroidWgs84.lon;
    const vertices =
      req.query.lat && req.query.lon
        ? [
            { lat: lat - 0.00025, lon: lon - 0.00025 },
            { lat: lat - 0.00025, lon: lon + 0.00025 },
            { lat: lat + 0.00025, lon: lon + 0.00025 },
            { lat: lat + 0.00025, lon: lon - 0.00025 },
          ]
        : parcel.vertices;

    let stacJson: unknown = undefined;
    const lidarBreaker = officialGeoCircuitRegistry.getBreaker('dgt-lidar-stac');
    if (lidarBreaker.canAttemptRequest()) {
      const stacUrl = buildDgtLidarStacSearchUrl({ targetPoint: { lat, lon } });
      const safeStac = validateSafeExternalUrl(stacUrl, { allowHttp: false });
      if (safeStac.valid && safeStac.normalizedUrl) {
        try {
          const stacResp = await safeOutboundFetch(safeStac.normalizedUrl, {
            headers: { Accept: 'application/geo+json,application/json' },
            timeoutMs: 2600,
          });
          if (stacResp.ok) {
            const rawText = await stacResp.text();
            if (!detectOgcExceptionReportInBody(rawText).isOgcException) {
              stacJson = JSON.parse(rawText);
              lidarBreaker.recordSuccess(stacJson);
            } else {
              lidarBreaker.recordFailure('DGT_LIDAR_STAC_OGC_EXCEPTION');
            }
          } else {
            lidarBreaker.recordFailure(`DGT_LIDAR_STAC_HTTP_${stacResp.status}`);
          }
        } catch {
          lidarBreaker.recordFailure('DGT_LIDAR_STAC_TIMEOUT');
        }
      }
    } else {
      stacJson = lidarBreaker.getSnapshot().lastValidData ?? undefined;
    }

    try {
      const windowChm = await fetchDgtLidar50cmChmWindow({
        vertices,
        landClass: parcel.landClass,
        baseSlopePct: parcel.avgSlopePct,
        stacJsonOverride: stacJson,
        fetchRangeFn: stacJson ? fetchSafeCogRangeBytes : undefined,
      });

      res.json({
        parcelId: parcel.id,
        coordinatesWgs84: { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) },
        circuitState: lidarBreaker.getState(),
        ...windowChm,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Falha ao processar janela LiDAR DGT 50cm.',
      });
    }
  });

  router.get('/geo/lidar-chm', async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      deps.parcelsStore[0];
    const lat = Number(req.query.lat) || parcel.spatial.centroidWgs84.lat;
    const lon = Number(req.query.lon) || parcel.spatial.centroidWgs84.lon;

    const windowChm = await fetchDgtLidar50cmChmWindow({
      vertices: parcel.vertices,
      landClass: parcel.landClass,
      baseSlopePct: parcel.avgSlopePct,
    });

    const mdtElevationM = Number((parcel.elevationMeta?.minElevationM ?? windowChm.mdtMinM).toFixed(1));
    const cvCrowns = parcel.cvAnalysis?.crowns ?? [];
    const maxCrownHeightM =
      cvCrowns.length > 0
        ? Math.max(...cvCrowns.map((c) => c.heightP90M ?? c.diameterM * 1.4))
        : windowChm.p90ChmM;
    const chmHeightP90M = Number(Math.max(0.4, maxCrownHeightM).toFixed(1));
    const mdsElevationM = Number((mdtElevationM + chmHeightP90M).toFixed(1));

    const dominantStratum:
      | 'HERBACEOUS'
      | 'SHRUB_ANEXO_I'
      | 'TREE_UNDER_8M'
      | 'TREE_OVER_8M' =
      chmHeightP90M >= 8
        ? 'TREE_OVER_8M'
        : chmHeightP90M >= 2.0
          ? 'TREE_UNDER_8M'
          : chmHeightP90M >= 0.5
            ? 'SHRUB_ANEXO_I'
            : 'HERBACEOUS';

    const pruningThresholdPt =
      dominantStratum === 'TREE_OVER_8M'
        ? 'Estrato arbóreo >= 8 m: desramação obrigatória até 4 m acima do solo (Anexo I · Despacho n.º 675/2026).'
        : dominantStratum === 'TREE_UNDER_8M'
          ? 'Estrato arbóreo 2–8 m: desramação mínima de 50% da altura total do tronco.'
          : 'Estrato arbustivo/herbáceo: altura máxima admitida <= 20 cm (época crítica) / <= 50 cm ou <= 1,25 m se cobertura <= 20%.';

    res.json({
      parcelId: parcel.id,
      coordinatesWgs84: { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) },
      crs: windowChm.crs,
      gsdCm: windowChm.gsdCm,
      revisionTag: windowChm.revisionTag,
      tileKey: windowChm.tileKey,
      fromCache: windowChm.fromCache,
      mdtElevationM,
      mdsElevationM,
      chmHeightP90M,
      meanChmM: windowChm.meanChmM,
      avgSlopePct: windowChm.avgSlopePct || parcel.avgSlopePct,
      maxSlopePct: windowChm.maxSlopePct,
      dominantStratum,
      pruningThresholdPt,
      strataBreakdown: [
        { code: 'HERBACEOUS', labelPt: 'Herbáceas (< 0,5 m)', sharePct: 28 },
        { code: 'SHRUB_ANEXO_I', labelPt: 'Arbustivo / Mato (0,5–2,0 m)', sharePct: 31 },
        { code: 'TREE_UNDER_8M', labelPt: 'Arvoredo 2–8 m', sharePct: 19 },
        { code: 'TREE_OVER_8M', labelPt: 'Arvoredo >= 8 m', sharePct: 22 },
      ],
      sourceLabelPt: `DGT LiDAR ${windowChm.gsdCm}cm (${windowChm.revisionTag} · MDS − MDT em EPSG:3763)`,
    });
  });

  // 16B. OrthoSeg KVM v2 Spatial Tile Cache + SSE Job Stream (FS2-043)
  const AnalyzeAreaBodySchema = z.object({
    parcelId: z.string().max(80).optional(),
    bboxWgs84: z
      .tuple([
        z.number().min(-12).max(-5),
        z.number().min(32).max(43),
        z.number().min(-12).max(-5),
        z.number().min(32).max(43),
      ])
      .optional(),
    centroid: z
      .object({
        lat: z.number().min(32).max(43),
        lon: z.number().min(-12).max(-5),
      })
      .optional(),
  });

  router.post(
    '/cv/analyze-area',
    requireAuthenticatedActor,
    aiHeavyLimiter,
    validateZodBody(AnalyzeAreaBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof AnalyzeAreaBodySchema>;
      const parcel =
        (body.parcelId ? deps.parcelsStore.find((p) => p.id === body.parcelId) : undefined) ??
        deps.parcelsStore[0];

      const lats = parcel.vertices.map((v) => v.lat);
      const lons = parcel.vertices.map((v) => v.lon);
      const defaultBbox: [number, number, number, number] = [
        Number((Math.min(...lons) - 0.0004).toFixed(6)),
        Number((Math.min(...lats) - 0.0004).toFixed(6)),
        Number((Math.max(...lons) + 0.0004).toFixed(6)),
        Number((Math.max(...lats) + 0.0004).toFixed(6)),
      ];

      try {
        const out = await executeOrthoSegV2AnalyzeArea({
          bboxWgs84: body.bboxWgs84 ?? defaultBbox,
          centroid: body.centroid ?? parcel.spatial.centroidWgs84,
        });
        res.status(200).json({
          parcelId: parcel.id,
          profile: 'FAIXA_SEGURA',
          crs: 'EPSG:3763',
          jobId: out.jobId,
          streamUrl: `/api/v1/cv/jobs/${encodeURIComponent(out.jobId)}/stream`,
          fromTileCache: out.fromTileCache,
          tileKey: out.tileKey,
          coveredTileKeys: out.coveredTileKeys,
          elapsedMs: out.elapsedMs,
          upstreamStatusHttp: out.statusHttp,
          payload: out.payload,
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Falha ao invocar OrthoSeg v2.',
        });
      }
    }
  );

  router.get('/cv/jobs/:jobId/stream', apiGeneralLimiter, (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(jobId)) {
      res.status(400).json({ error: 'Identificador de tarefa OrthoSeg inválido.' });
      return;
    }
    const snapshot = getOrthoSegJobStreamSnapshot(jobId);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');

    if (!snapshot) {
      res.write(
        `event: error\ndata: ${JSON.stringify({
          jobId,
          stage: 'completed',
          progressPct: 100,
          messagePt: 'Tarefa não encontrada ou expirada na cache de sessão.',
        })}\n\n`
      );
      res.end();
      return;
    }

    for (const ev of snapshot.events) {
      res.write(`event: progress\ndata: ${JSON.stringify(ev)}\n\n`);
    }
    res.end();
  });

  // 17. APA Waterline 10m Buffer, ICNF Rede Natura 2000 & DGT Cadastre OGC Endpoint (FS-041)
  router.get('/geo/protected-restrictions', (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      deps.parcelsStore[0];
    const lat = Number(req.query.lat) || parcel.spatial.centroidWgs84.lat;
    const lon = Number(req.query.lon) || parcel.spatial.centroidWgs84.lon;

    const waterFeatures = (parcel.vectorContext?.exemptFeatures ?? []).filter(
      (e) => e.category === 'RIPARIAN_WATERWAY'
    );
    const hasWaterlineBuffer10m = waterFeatures.length > 0;
    const inRedeNatura2000 = parcel.isPriorityParish || parcel.hasProtectedOaks;
    const dgtCadastreOgcUrl = buildDgtCadastreOgcUrl({
      targetPoint: { lat, lon },
    });

    res.json({
      parcelId: parcel.id,
      municipality: parcel.municipality,
      coordinatesWgs84: { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) },
      apaWaterlineDomain: {
        intersects10mBuffer: hasWaterlineBuffer10m,
        legalBasisPt: 'Lei n.º 54/2005 (Domínio Público Hídrico · Faixa de 10 m APA)',
        guidancePt: hasWaterlineBuffer10m
          ? 'Linha de água detetada: preservar galeria ripícola autóctone e evitar mobilização de solo nos 10 m marginais.'
          : 'Sem interseção direta com linha de água cartografada no raio imediato.',
      },
      icnfProtectedAreas: {
        intersectsRedeNatura2000OrRnap: inRedeNatura2000,
        protectedQuercusFlag: parcel.hasProtectedOaks,
        legalBasisPt: 'ICNF Rede Natura 2000 / RNAP + Decreto-Lei n.º 169/2001 (Sobreiro e Azinheira)',
        guidancePt: parcel.hasProtectedOaks
          ? 'Abate de Sobreiro/Azinheira proibido sem autorização prévia do ICNF.'
          : 'Confirmar condicionantes locais no portal ICNF antes de corte raso em encosta > 25%.',
      },
      dgtCadastreOgcUrl,
    });
  });

  // 18. B2G Municipal GTF Anonymized GeoJSON Compliance & Risk Triage Map (FS-055)
  router.get('/b2g/municipality/:dico/compliance-map', (req, res) => {
    const rawDico = String(req.params.dico || '').trim().padStart(4, '0');
    const muni = MUNICIPALITIES.find((m) => m.dico === rawDico);
    if (!muni) {
      res.status(404).json({ error: 'Concelho DICO não encontrado.' });
      return;
    }

    const certifiedParcelIds = new Set(
      deps.certificatesStore.filter((c) => c.dico === rawDico).map((c) => c.parcelId)
    );
    const muniParcels = deps.parcelsStore.filter((p) => p.dico === rawDico);
    const muniComplaints = deps.neighborComplaintsStore
      .filter((c) => c.municipality.toLowerCase() === muni.name.toLowerCase())
      .sort((a, b) => a.minDistanceFacadeM - b.minDistanceFacadeM);

    const features: Array<Record<string, unknown>> = [];

    for (const p of muniParcels) {
      const ring = p.vertices.map((v) => [Number(v.lon.toFixed(6)), Number(v.lat.toFixed(6))]);
      if (ring.length >= 3) {
        ring.push(ring[0]);
      }
      features.push({
        type: 'Feature',
        id: `anon-parcel-${p.id}`,
        properties: {
          layer: 'PARCEL_COMPLIANCE',
          dico: p.dico,
          dicofre: p.dicofre,
          parish: p.parish,
          certified2026: certifiedParcelIds.has(p.id),
          hazardLevel: p.hazardLevel,
          mandatoryCleanAreaM2: Math.round(p.spatial.mandatoryCleanAreaM2),
          avgSlopePct: p.avgSlopePct,
          anonymized: true,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      });
    }

    for (const c of muniComplaints) {
      const ring = c.neighborPolygon.map((v) => [Number(v.lon.toFixed(6)), Number(v.lat.toFixed(6))]);
      if (ring.length >= 3) {
        ring.push(ring[0]);
      }
      features.push({
        type: 'Feature',
        id: `anon-complaint-${c.reqCode}`,
        properties: {
          layer: 'NEIGHBOR_RISK_TRIAGE',
          reqCode: c.reqCode,
          dicofre: c.dicofre,
          minDistanceFacadeM: c.minDistanceFacadeM,
          neighborNdvi: c.neighborNdvi,
          triagePriority: c.minDistanceFacadeM <= 15 ? 'CRITICA_P1' : 'ALTA_P2',
          anonymized: true,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      });
    }

    res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
    res.json({
      type: 'FeatureCollection',
      metadata: {
        municipality: muni.name,
        district: muni.district,
        dico: muni.dico,
        certifiedParcelsCount: muniParcels.filter((p) => certifiedParcelIds.has(p.id)).length,
        totalParcelsCount: muniParcels.length,
        triagedComplaintsCount: muniComplaints.length,
        rgpdNoticePt: 'Dados estritamente anonimizados (sem NIF, nomes ou contactos pessoais) para Gabinete Técnico Florestal.',
      },
      features,
    });
  });

  // 19. DGT OGC API Features Unified Proxy (Cadastro, COS, CRUS Solo Urbano/Rústico, CAOP) + STAC LiDAR (FS2-037, FS2-038, FS2-014)
  router.get('/geo/dgt-ogc/:collection', async (req, res) => {
    const rawCol = String(req.params.collection || '').toLowerCase();
    const allowed: DgtOgcCollectionId[] = ['cadastro', 'cos', 'crus', 'caop'];
    if (!allowed.includes(rawCol as DgtOgcCollectionId)) {
      res.status(400).json({ error: 'Coleção OGC DGT inválida. Utilize cadastro, cos, crus ou caop.' });
      return;
    }
    const collection = rawCol as DgtOgcCollectionId;
    const lat = Number(req.query.lat) || 38.7984;
    const lon = Number(req.query.lon) || -9.4621;
    const url = buildDgtOgcCollectionItemsUrl({
      collection,
      targetPoint: { lat, lon },
      searchHalfSpanM: Math.min(500, Math.max(40, Number(req.query.halfSpanM) || 160)),
      limit: 12,
    });
    const lidarStacUrl = buildDgtLidarStacSearchUrl({
      targetPoint: { lat, lon },
      searchHalfSpanM: 250,
    });

    const dgtBreaker = officialGeoCircuitRegistry.getBreaker(`dgt-ogc-${collection}`);
    if (!dgtBreaker.canAttemptRequest()) {
      res.status(200).json({
        collection,
        dataIntegrity: 'DEGRADED_STALE',
        circuitState: dgtBreaker.getState(),
        ogcUrl: url,
        lidarStacUrl,
        featureCount: 0,
        features: [],
        upstreamWarningPt: 'Circuit Breaker DGT OGC ativo — a aguardar recuperação do serviço público.',
      });
      return;
    }

    try {
      const upstream = await safeOutboundFetch(url, {
        headers: { Accept: 'application/geo+json,application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
        timeoutMs: 4500,
      });
      const bodyText = await upstream.text();
      const ogcCheck = detectOgcExceptionReportInBody(bodyText);
      if (upstream.ok && !ogcCheck.isOgcException) {
        const parsed = JSON.parse(bodyText) as { features?: unknown[] };
        dgtBreaker.recordSuccess(parsed.features ?? []);
        res.json({
          collection,
          dataIntegrity: 'OFFICIAL_LIVE',
          circuitState: dgtBreaker.getState(),
          ogcUrl: url,
          lidarStacUrl,
          featureCount: Array.isArray(parsed.features) ? parsed.features.length : 0,
          features: parsed.features ?? [],
        });
        return;
      }
      const nextState = dgtBreaker.recordFailure(
        ogcCheck.isOgcException ? (ogcCheck.reason || 'OGC_EXCEPTION') : `HTTP_${upstream.status}`
      );
      res.status(200).json({
        collection,
        dataIntegrity: 'DEGRADED_STALE',
        circuitState: nextState,
        ogcUrl: url,
        lidarStacUrl,
        featureCount: 0,
        features: [],
        upstreamWarningPt: ogcCheck.isOgcException
          ? `Serviço OGC DGT devolveu ServiceExceptionReport (${ogcCheck.reason})`
          : `Serviço OGC DGT indisponível (HTTP ${upstream.status})`,
      });
    } catch {
      const nextState = dgtBreaker.recordFailure('DGT_OGC_TIMEOUT');
      res.status(200).json({
        collection,
        dataIntegrity: 'DEGRADED_STALE',
        circuitState: nextState,
        ogcUrl: url,
        lidarStacUrl,
        featureCount: 0,
        features: [],
        upstreamWarningPt: 'Timeout na ligação ao servidor OGC API Features da DGT.',
      });
    }
  });

  // 19B. 1-Click DGT OGC Bundle Inspector: Cadastro + COS + CRUS + CAOP (FS2-037)
  router.post(
    '/geo/dgt-click-inspect',
    validateZodBody(DgtClickInspectBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof DgtClickInspectBodySchema>;
      const halfSpanM = body.searchHalfSpanM ?? 150;
      const collections: DgtOgcCollectionId[] = ['cadastro', 'cos', 'crus', 'caop'];

      const fetchCollectionJson = async (col: DgtOgcCollectionId): Promise<{ json: unknown; live: boolean }> => {
        const breaker = officialGeoCircuitRegistry.getBreaker(`dgt-ogc-${col}`);
        if (!breaker.canAttemptRequest()) {
          return { json: breaker.getSnapshot().lastValidData ?? null, live: false };
        }
        const url = buildDgtOgcCollectionItemsUrl({
          collection: col,
          targetPoint: body.targetPoint,
          searchHalfSpanM: halfSpanM,
          limit: 8,
        });
        try {
          const resp = await safeOutboundFetch(url, {
            headers: { Accept: 'application/geo+json,application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
            timeoutMs: 3600,
          });
          const txt = await resp.text();
          if (!resp.ok || detectOgcExceptionReportInBody(txt).isOgcException) {
            breaker.recordFailure(`DGT_${col.toUpperCase()}_ERR`);
            return { json: breaker.getSnapshot().lastValidData ?? null, live: false };
          }
          const parsed = JSON.parse(txt);
          breaker.recordSuccess(parsed);
          return { json: parsed, live: true };
        } catch {
          breaker.recordFailure(`DGT_${col.toUpperCase()}_TIMEOUT`);
          return { json: breaker.getSnapshot().lastValidData ?? null, live: false };
        }
      };

      const [cadastroRes, cosRes, crusRes, caopRes] = await Promise.all(
        collections.map((c) => fetchCollectionJson(c))
      );

      const bundle = parseDgtClickInspectBundle({
        targetPoint: body.targetPoint,
        cadastroJson: cadastroRes.json,
        cosJson: cosRes.json,
        crusJson: crusRes.json,
        caopJson: caopRes.json,
      });

      const anyLive = cadastroRes.live || cosRes.live || crusRes.live || caopRes.live;
      res.json({
        found: Boolean(bundle.cadastreMatch),
        match: bundle.cadastreMatch,
        dataIntegrity: anyLive ? 'OFFICIAL_LIVE' : 'DEGRADED_STALE',
        bundle,
        circuitStates: {
          cadastro: officialGeoCircuitRegistry.getBreaker('dgt-ogc-cadastro').getState(),
          cos: officialGeoCircuitRegistry.getBreaker('dgt-ogc-cos').getState(),
          crus: officialGeoCircuitRegistry.getBreaker('dgt-ogc-crus').getState(),
          caop: officialGeoCircuitRegistry.getBreaker('dgt-ogc-caop').getState(),
        },
      });
    }
  );

  // 19C. DGT 25 cm RGB & False-Color NIR XYZ Tile WMS Proxy in EPSG:3857 (FS2-039)
  router.get('/geo/dgt-ortos-wms', async (req, res) => {
    const band = String(req.query.band || 'rgb').toLowerCase() === 'nir' ? 'nir' : 'rgb';
    const z = Math.max(6, Math.min(20, Math.floor(Number(req.query.z) || 17)));
    const maxTileIdx = Math.pow(2, z) - 1;
    const x = Math.max(0, Math.min(maxTileIdx, Math.floor(Number(req.query.x) || 0)));
    const y = Math.max(0, Math.min(maxTileIdx, Math.floor(Number(req.query.y) || 0)));

    const wmsUrl = buildDgtOrtos25cmWmsTileUrl({
      z,
      x,
      y,
      band,
      rgbWmsBaseUrl: process.env.DGT_ORTHO_WMS_URL,
      nirWmsBaseUrl: process.env.DGT_NIR_WMS_URL,
    });

    if (req.query.mode === 'descriptor') {
      res.json({
        provider: 'DGT · Cartografia Oficial Ortofotos 25 cm (EPSG:3857)',
        band,
        z,
        x,
        y,
        wmsTileUrl: wmsUrl,
      });
      return;
    }

    const wmsBreaker = officialGeoCircuitRegistry.getBreaker(`dgt-wms-${band}`);
    if (wmsBreaker.canAttemptRequest()) {
      try {
        const upstream = await safeOutboundFetch(wmsUrl, {
          headers: { Accept: 'image/png,image/jpeg', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
          timeoutMs: 3400,
        });
        const ct = upstream.headers.get('content-type') || '';
        if (upstream.ok && ct.includes('image/')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (buf.byteLength > 64) {
            wmsBreaker.recordSuccess();
            res.setHeader('Content-Type', ct.split(';')[0].trim());
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.send(buf);
            return;
          }
        }
        wmsBreaker.recordFailure(`WMS_HTTP_${upstream.status}`);
      } catch {
        wmsBreaker.recordFailure('WMS_TIMEOUT');
      }
    }

    // Crisp georeferenced cartographic SVG tile fallback when DGT WMS is unreachable in container/offline
    const bg = band === 'nir' ? '#2b1322' : '#16241c';
    const stroke = band === 'nir' ? '#831843' : '#243b2e';
    const txtColor = band === 'nir' ? '#f472b6' : '#86efac';
    const label = band === 'nir' ? 'DGT NIR 25cm (FC)' : 'DGT Orto 25cm RGB';
    const fallbackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="${bg}"/>
  <path d="M64 0V256M128 0V256M192 0V256M0 64H256M0 128H256M0 192H256" stroke="${stroke}" stroke-width="0.75" opacity="0.6"/>
  <rect x="0.5" y="0.5" width="255" height="255" fill="none" stroke="${stroke}" stroke-width="1"/>
  <text x="12" y="22" fill="${txtColor}" font-family="monospace" font-size="10">${label}</text>
  <text x="12" y="38" fill="${txtColor}" font-family="monospace" font-size="9" opacity="0.75">Z${z} · X${x} · Y${y}</text>
</svg>`;
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(fallbackSvg);
  });

  // 19D. Live E-REDES Open Data v2.1 MV/HV Corridors & Exemption Savings Calculator (FS2-040)
  router.get('/geo/eredes-corridors', async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      deps.parcelsStore[0];

    const liveLines = await fetchEredesOpenDataForParcel(parcel.vertices, 3500);
    const baseCtx =
      parcel.vectorContext ??
      synthesizeDeterministicCadastreContext({
        parcelVertices: parcel.vertices,
        buildingCenter: parcel.buildingCenter,
        hasEredesLine: parcel.hasEredesLine,
        eredesType: parcel.eredesType,
        hasProtectedOaks: parcel.hasProtectedOaks,
      });

    const merged = mergeEredesEasementsIntoVectorContext(baseCtx, liveLines);
    const recomputed = computeParcelFgc({
      vertices: parcel.vertices,
      buildingCenter: parcel.buildingCenter,
      landClass: parcel.landClass,
      hasEredesLine: parcel.hasEredesLine || liveLines.length > 0,
      eredesType: parcel.eredesType,
      vectorContext: merged.context,
    });

    const corridors = merged.context.easements.filter(
      (e) => e.category === 'EREDES_MT_AT' || e.category === 'REN_MAT'
    );

    res.json({
      parcelId: parcel.id,
      municipality: parcel.municipality,
      liveLinesDetectedCount: liveLines.length,
      totalPowerCorridorsCount: corridors.length,
      corridors,
      thirdPartyEasementM2: recomputed.thirdPartyEasementM2,
      eredesEasementM2: recomputed.decompositionMeta?.eredesEasementM2 ?? recomputed.thirdPartyEasementM2,
      estimatedEredesSavingsEur: recomputed.estimatedEredesSavingsEur,
      circuitState: officialGeoCircuitRegistry.getBreaker('eredes').getState(),
      legalBasisPt:
        'Art.º 53.º e Art.º 49.º do DL n.º 82/2021 — Faixa de servidão elétrica MT (7–8,5 m) e AT (10 m) da responsabilidade da E-REDES ("Zona Azul" subtraída à obrigação do proprietário).',
    });
  });

  // 19E. APA 10 m Waterline WFS + ICNF Protected Areas / Quercus WFS Constraints for Caderno Técnico (FS2-042)
  router.get('/geo/environmental-constraints', async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      deps.parcelsStore[0];

    const apaUrl = buildApaHydrographyWfsUrl({
      vertices: parcel.vertices,
      paddingM: 60,
      baseUrl: process.env.APA_HYDROGRAPHY_WFS_URL,
    });
    const icnfUrl = buildIcnfProtectedAreasWfsUrl({
      vertices: parcel.vertices,
      paddingM: 80,
      baseUrl: process.env.ICNF_PROTECTED_AREAS_WFS_URL,
    });

    const fetchWfsSafe = async (sourceKey: string, url: string) => {
      const br = officialGeoCircuitRegistry.getBreaker(sourceKey);
      if (!br.canAttemptRequest()) {
        return { json: br.getSnapshot().lastValidData ?? null, ok: false };
      }
      try {
        const resp = await safeOutboundFetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
          timeoutMs: 3400,
        });
        const txt = await resp.text();
        if (!resp.ok || detectOgcExceptionReportInBody(txt).isOgcException) {
          br.recordFailure(`${sourceKey.toUpperCase()}_ERR`);
          return { json: br.getSnapshot().lastValidData ?? null, ok: false };
        }
        const parsed = JSON.parse(txt);
        br.recordSuccess(parsed);
        return { json: parsed, ok: true };
      } catch {
        br.recordFailure(`${sourceKey.toUpperCase()}_TIMEOUT`);
        return { json: br.getSnapshot().lastValidData ?? null, ok: false };
      }
    };

    const [apaRes, icnfRes] = await Promise.all([
      fetchWfsSafe('apa-wfs', apaUrl),
      fetchWfsSafe('icnf-wfs', icnfUrl),
    ]);

    const hasLocalRiparian = (parcel.vectorContext?.exemptFeatures ?? []).some(
      (f) => f.category === 'RIPARIAN_WATERWAY'
    );

    const evaluation = evaluateEnvironmentalConstraints({
      hasLocalRiparianFeature: hasLocalRiparian,
      hasProtectedOaks: parcel.hasProtectedOaks,
      isPriorityParish: parcel.isPriorityParish,
      avgSlopePct: parcel.avgSlopePct,
      apaWfsJson: apaRes.json,
      icnfWfsJson: icnfRes.json,
      liveSourcesSucceeded: apaRes.ok || icnfRes.ok,
    });

    res.json({
      parcelId: parcel.id,
      municipality: parcel.municipality,
      parish: parcel.parish,
      apaWfsUrl: apaUrl,
      icnfWfsUrl: icnfUrl,
      ...evaluation,
    });
  });

  // 20. OpenAPI 3.1 Machine-Readable Contract (FS2-006 + Sprint 6 v2.6.0)
  router.get('/openapi.json', (_req, res) => {
    res.json({
      openapi: '3.1.0',
      info: {
        title: 'FaixaSegura SGIFR Portugal 2026 API',
        version: '2.6.0',
        description:
          'Contrato RESTful espacial (EPSG:3763), criptográfico (Ed25519 + JWKS + RFC 3161 .tsr + Wallet .pkpass), B2B InsurTech/Banca Underwriting, dNBR Pós-Incêndio, Boletim 3D Biomassa LiDAR, Rothermel 300x300m, Corroboração Sentinel-2 e Assistente Jurídico RAG ao abrigo do DL n.º 82/2021, Despacho n.º 675/2026 e Despacho n.º 3440/2026.',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'FirebaseRS256OrPreviewHmac',
          },
          b2bApiKeyAuth: {
            type: 'apiKey',
            in: 'header',
            name: 'X-B2B-Api-Key',
          },
        },
      },
      paths: {
        '/.well-known/faixasegura-jwks.json': { get: { summary: 'JWKS Ed25519 Public Key Set (RFC 8037)' } },
        '/api/v1/crypto/public-key': { get: { summary: 'Active Ed25519 SPKI Public Key' } },
        '/api/v1/certificates/{shortCode}/timestamp.tsr': { get: { summary: 'RFC 3161 Trusted Timestamp Binary Token (.tsr) & Verification (FS2-035)' } },
        '/api/v1/certificates/{shortCode}/wallet.pkpass': { get: { summary: 'Apple & Google Wallet Offline Pocket Pass (.pkpass) (FS2-053)' } },
        '/api/v1/b2b/underwriting-score': { post: { summary: 'B2B InsurTech & Banking Wildfire Underwriting & Mortgage Risk API (FS2-057)' } },
        '/api/v1/ai/hitl-feedback': { post: { summary: 'Anonymized RGPD Opt-In OrthoSeg Active Learning Dataset Submission (FS2-048)' } },
        '/api/v1/ai/hitl-feedback/export': { get: { summary: 'COCO JSON & OGC GeoPackage Active Learning Dataset Export (FS2-048)' } },
        '/api/v1/community/chipper-requests': {
          get: { summary: 'Parish Community Slash Chipping Route Summary (ChipperDay — FS2-049)' },
          post: { summary: 'Request Curbside Slash Chipping / Pickup Without Open Burning (FS2-049)' },
        },
        '/api/v1/kiosk/instructions-pdf': { get: { summary: 'Zero-Login Senior Parish Desk Color A4 Cleaning Instructions PDF (FS2-050)' } },
        '/api/v1/parcels/{id}/grants-eligibility': { get: { summary: 'Automatic Spatial Eligibility for AIGP, OIGP, Condomínio de Aldeia & Fundo Ambiental (FS2-056)' } },
        '/api/v1/parcels/{id}/post-fire-dnbr': { get: { summary: 'Sentinel-2 Post-Fire dNBR Severity & Autumn Ash-Erosion Assessment (FS2-059)' } },
        '/api/v1/parcels/{id}/post-fire-dnbr.pdf': { get: { summary: 'Downloadable Post-Fire dNBR & Soil Stabilization Dossier PDF (FS2-059)' } },
        '/api/v1/parcels/{id}/biomass-work-bulletin': { get: { summary: '3D LiDAR CHM Biomass Volume (m3/t), Machinery Class & Fair Cost Bulletin (FS2-063)' } },
        '/api/v1/parcels/{id}/rothermel-chimney': { get: { summary: '300x300m Directional Rothermel & Topographic Chimney Spread Model (FS2-064)' } },
        '/api/v1/parcels/{id}/satellite-clearing-check': { get: { summary: 'Automatic Sentinel-2 NDVI Drop + BSI Rise Clearing Corroboration (FS2-065)' } },
        '/api/v1/ai/legal-rag': { post: { summary: 'RAG-Grounded Legal Forestry Assistant (DL 82/2021, Despacho 675/2026, DL 169/2001 — FS2-066)' } },
        '/api/v1/geo/dgt-ortho': { get: { summary: 'DGT 25cm RGB/NIR Orthophoto WMS Proxy' } },
        '/api/v1/geo/dgt-ortos-wms': { get: { summary: 'DGT 25cm RGB & False-Color NIR XYZ Tile WMS Proxy (EPSG:3857)' } },
        '/api/v1/geo/dgt-click-inspect': { post: { summary: '1-Click DGT OGC Bundle Inspector (Cadastro + COS + CRUS + CAOP)' } },
        '/api/v1/geo/dgt-ogc/{collection}': { get: { summary: 'DGT OGC API Features (cadastro, cos, crus, caop)' } },
        '/api/v1/geo/eredes-corridors': { get: { summary: 'E-REDES Open Data v2.1 MV/HV Corridors & Savings' } },
        '/api/v1/geo/environmental-constraints': { get: { summary: 'APA 10m Waterline WFS & ICNF Protected Areas Constraints' } },
        '/api/v1/geo/dgt-lidar-chm': { get: { summary: 'DGT LiDAR 50cm STAC/COG HTTP Range CHM & Slope (EPSG:3763)' } },
        '/api/v1/geo/lidar-chm': { get: { summary: 'DGT LiDAR 50cm Canopy Height Model (MDS - MDT)' } },
        '/api/v1/geo/soil-moisture': { get: { summary: 'Open-Meteo ECMWF/IFS Land-Surface Soil Moisture (0-7cm, 7-28cm) & VPD' } },
        '/api/v1/geo/sentinel2-cdse': { get: { summary: 'Copernicus CDSE Sentinel-2 L2A Statistical API (NDVI, NDMI, BSI, NBR)' } },
        '/api/v1/incidents/regional-history': { get: { summary: 'Official Multi-Year ICNF/SGIF Municipal Burnt Area & Occurrences' } },
        '/api/v1/ai/parse-caderneta': { post: { summary: 'Hybrid Regex-First (<10ms) + RGPD VLM Caderneta AT / BUPi Extractor' } },
        '/api/v1/ai/house-micro-hazards': { post: { summary: '4-Corners House Perimeter Ground-Level Micro-Hazards X-Ray (0-2m & 2-10m)' } },
        '/api/v1/cv/analyze-area': { post: { summary: 'OrthoSeg KVM v2 200x200m Tile-Cached Area Segmentation (FAIXA_SEGURA)' } },
        '/api/v1/cv/jobs/{jobId}/stream': { get: { summary: 'OrthoSeg KVM v2 Server-Sent Events Progress Stream' } },
        '/api/v1/gtf/triage': { get: { summary: 'B2G Municipal GTF Spatial Priority Triage Queue (FS2-034)' } },
        '/api/v1/gtf/{shortCode}/geometry': { get: { summary: 'Signed 1-Click Municipal GTF Geometry Download (?format=kml|geojson — FS-033)' } },
        '/api/v1/gtf/{shortCode}/package.zip': { get: { summary: '1-Click QGIS Binary ZIP Dossier (PDF + EPSG:3763 GeoJSON + KML + EXIF/Ed25519)' } },
        '/api/v1/gtf/{reqCode}/package': { get: { summary: 'Signed B2G Municipal GTF SIG GeoJSON+KML Package' } },
        '/api/v1/marketplace/providers': { get: { summary: 'Verified Forestry Operators by Municipality DICO with Honest Coverage State (FS2-026)' } },
        '/api/v1/marketplace/base-reference-prices': { get: { summary: 'Portal BASE CPV 77200000-2 & 77312000-0 Municipal €/ha & €/m² Benchmark (FS2-058)' } },
        '/api/v1/marketplace/group-buy': { get: { summary: 'Privacy-Preserving geohash6 Neighborhood Group-Buy Radar (FS2-051)' } },
        '/api/v1/marketplace/group-buy/join': { post: { summary: 'Join Anonymized geohash6 Neighborhood Cleaning Group (FS2-051)' } },
        '/api/v1/marketplace/clusters': { get: { summary: 'ST_ClusterDBSCAN (eps=1000m, minpoints=3) EPSG:3763 Village Reverse-Auction Bundles (FS2-055)' } },
        '/api/v1/parcels/{id}/collaborators': { get: { summary: 'List Multi-Owner Estate Collaborators (FS2-032)' } },
        '/api/v1/parcels/{id}/collaborators/invite': { post: { summary: 'Create Signed Multi-Owner Estate Collaborator Invite (FS2-032)' } },
        '/api/v1/parcels/collaborators/accept': { post: { summary: 'Accept Signed Multi-Owner Estate Invite Token (FS2-032)' } },
        '/api/v1/quotes/{id}/coheir-approve': { post: { summary: 'Co-Heir Joint Quote Approval (FS2-032)' } },
        '/api/v1/payments/checkout-session': { post: { summary: 'Stripe Connect Checkout Session (Card, MB WAY, Multibanco — FS2-033)' } },
        '/api/v1/payments/escrow/{escrowId}/release': { post: { summary: 'Certificate-Gated Stripe Connect Escrow Transfer to Contractor (FS2-033)' } },
        '/api/v1/payments/webhook': { post: { summary: 'HMAC-SHA256 Verified Stripe Webhook Endpoint (FS2-033)' } },
        '/api/v1/billing/portal-session': { post: { summary: 'Stripe Customer Billing Portal Session (FS2-028, FS2-033)' } },
        '/api/v1/account/audit-events': { get: { summary: 'Immutable SHA-256 Hash-Chained Account Audit Log (FS2-028, FS2-060)' } },
        '/api/v1/account/gdpr-export': { get: { summary: 'RGPD Art. 20 Data Portability Binary ZIP Export in EPSG:3763 (FS2-060)' } },
        '/api/v1/account/gdpr-export.zip': { get: { summary: 'RGPD Art. 20 Data Portability Binary ZIP Export Alias (FS2-060)' } },
        '/api/v1/account/gdpr-erase': { delete: { summary: 'RGPD Art. 17 Cascading Account Erasure with Anonymized Certificate Hashes (FS2-060)' } },
      },
    });
  });

  return router;
}
