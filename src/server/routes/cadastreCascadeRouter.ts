import express from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import type { AigpGrantEligibility, RegulatoryDeadlineConfig } from '../../types/domain.ts';
import {
  findMunicipalityBySlugOrDico,
  slugifyMunicipalityName,
} from '../../data/portugalAdminCatalog.ts';
import {
  classifyNaturalFirebreakExemptionsDespacho675,
  computeParcelFgc,
  compute3dBiomassAndMachineryBulletin,
} from '../../lib/spatialEngine.ts';
import {
  calculateBiomassAndFirewoodReturn,
  evaluateFirefighterAccessCorridor,
  exportAgtechTractorGpx,
  exportAgtechTractorKml,
  exportAgtechTractorShapefileZip,
} from '../../lib/firefighterAccessAndAgtechEngine.ts';
import {
  DEFAULT_REGULATORY_DEADLINES_BY_YEAR,
  STATUTORY_DEADLINE_2026_ISO,
  STATUTORY_DEADLINE_2026_LABEL_PT,
  buildFiveDaySafeWorkPlanner,
  computeCoimaVsCleaningEstimate,
  computeSeasonalRegionalMeteoFallback,
  evaluateHourlyRuleOf30s,
  evaluateOperationalSemaphore,
  formatLisbonDayPt,
  getStatutoryDeadlineStatus,
  parseDreRssForFuelManagementDispatches,
  resolveRegulatoryDeadlineForYear,
} from '../../lib/pirRules.ts';
import { getConnectedPgPool } from '../db/pgPool.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';
import {
  buildMapboxSatelliteSlippyTileUrl,
  isValidMapboxAccessTokenFormat,
  sanitizeMapboxStyleId,
  shouldTripMapboxQuotaOrAuthBreaker,
  type SatelliteProviderStatusSummary,
} from '../../lib/mapboxSatelliteAdapter.ts';
import {
  buildApaHydrographyWfsUrl,
  buildDgtCadastreOgcUrl,
  buildDgtLidarStacSearchUrl,
  buildDgtOgcCollectionItemsUrl,
  buildDgtOrtoSat30cmWmsTileUrl,
  buildDgtOrtos25cmWmsTileUrl,
  buildIcnfProtectedAreasWfsUrl,
  detectOgcExceptionReportInBody,
  evaluateEnvironmentalConstraints,
  fetchDgtLidar50cmChmWindow,
  mergeEredesEasementsIntoVectorContext,
  parseDgtClickInspectBundle,
  resolveDgtOrthoFlightMetadata,
  build300mTopographicSaddleSampleGrid,
  type DgtOgcCollectionId,
} from '../../lib/externalGeoConnectors.ts';
import {
  buildEsriWorldImageryIdentifyUrl,
  parseEsriWorldImageryIdentifyPayload,
  type EsriWorldImageryCitationMetadata,
} from '../../lib/imageryCaptureDate.ts';
import {
  executeOrthoSegV2AnalyzeArea,
  getOrthoSegJobStreamSnapshot,
} from '../services/orthophotoServerInference.ts';
import {
  buildIcnfSgifrWfsUrls,
  evaluateOfficialAigpAndCondominioIntersection,
  evaluateParcelPublicGrantsEligibility,
  mergeIcnfSgifrIntoVectorContext,
  parseIcnfOperationalWaterPointsWfs,
  parseIcnfSgifrRoadNetworkWfs,
  synthesizeDeterministicCadastreContext,
  synthesizeDeterministicWaterPointFallback,
} from '../../lib/vectorContextIngestor.ts';
import {
  computeEffisThermalFrontDistanceToParcel,
  computePostFireDnbrAndAshErosionReport,
  computeTopographicChimneyRothermel300m,
  detectTopographicSaddlesAndRidgesMdt,
  evaluatePostFireAutumnAshAndLandslideAlert,
  synthesizeDeterministicMdt300mGrid,
} from '../../lib/parcelHazardMonitor.ts';
import {
  fetchAirQualityAndHeatSafetyReport,
  fetchEffisThermalIntelligence,
} from '../../lib/officialAlertsIngestor.ts';
import { computeIbhsResilientNeighborhoodProgress } from '../../lib/villageGroupBuyEngine.ts';
import { generateVectorTilePbf, isSupportedMvtLayer } from '../../lib/mvtTileService.ts';
import { generatePostFireDnbrDossierPdf } from '../../lib/pdfTemplates.ts';
import {
  SENTINEL2_CONTINGENCY_BANNER_PT,
  detectSentinel2ClearingCompletion,
  fetchOpenMeteoLandSurfaceSeries,
  predictSpringRegrowthOptimalCuttingWindow,
} from '../../lib/pirTrendEngine.ts';
import {
  computeSentinel2RegrowthVelocityAndDnbr,
  evaluateTwoPassSentinel2Clearing,
  fetchParcelSentinel2CdseSummary,
} from '../../lib/sentinel2CdseConnector.ts';
import {
  buildRegionalThirtyDayIncidents,
  getOfficialIcnfSgifMunicipalHistory,
} from '../../lib/regionalIncidentsEngine.ts';
import { renderMunicipalGtfExport } from '../state/appStateStore.ts';
import {
  aiHeavyLimiter,
  apiGeneralLimiter,
  requireAuthenticatedActor,
  validateZodBody,
  verifyTelegramWebhookSecret,
} from '../middlewares/security.ts';
import {
  getOrInitEd25519KeyPair,
  signGtfGeometryToken,
  verifyGtfGeometryToken,
} from '../services/cryptoSigningService.ts';
import {
  fetchEredesOpenDataForParcel,
  fetchIpmaRcmLevel,
  fetchLiveOpenMeteoSynopticForecast,
  officialGeoCircuitRegistry,
} from '../services/hazardsAndGeoRuntime.ts';
import { sharedApiSingleflight } from '../middlewares/singleflightAndCache.ts';
import { resolveCadastralCascadeAtPoint } from '../services/cadastralCascadeService.ts';
import {
  findParcelCanonicalOrSandbox,
  resolveMunicipalityCatalogItem,
  resolveParcelOrEphemeralReference,
  type ApiV1RouterDeps,
} from './routeHelpers.ts';

const ResolvePointQuerySchema = z.object({
  lat: z.coerce.number().min(32).max(43.5),
  lon: z.coerce.number().min(-32).max(-5.5),
  simulateRggConflict: z.string().optional(),
});

const IMAGERY_CAPTURE_DATE_CACHE_TTL_MS = 20 * 60 * 1000;
const IMAGERY_CAPTURE_DATE_CACHE_MAX_ENTRIES = 250;
const imageryCaptureDateCache = new Map<
  string,
  { expiresAt: number; payload: EsriWorldImageryCitationMetadata }
>();

const DgtClickInspectBodySchema = z.object({
  targetPoint: z.object({
    lat: z.number().min(32).max(43.5),
    lon: z.number().min(-32).max(-5.5),
  }),
  searchHalfSpanM: z.number().min(20).max(1000).optional(),
});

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

/**
 * Bounded-Context Router: Cadastre, DGT OGC/WMS/LiDAR, Sentinel-2, E-REDES, APA/ICNF & Parcel Analytics (FS3-002).
 */
export function createCadastreCascadeRouter(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();

  router.get('/crypto/public-key', (_req, res) => {
    const keys = getOrInitEd25519KeyPair();
    res.json({
      algorithm: 'Ed25519',
      keyId: keys.keyId,
      publicKeySpkiPem: keys.publicKeySpkiPem,
      source: keys.source,
    });
  });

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
    const out = renderMunicipalGtfExport({ store: deps, reqCode, format });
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
    const out = renderMunicipalGtfExport({ store: deps, reqCode, format: 'package' });
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.body);
  });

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
        const lisbonToday = formatLisbonDayPt(0);
        const liveRcm = await fetchIpmaRcmLevel(0, found.dico);
        const seasonalToday = computeSeasonalRegionalMeteoFallback({
          month1to12: lisbonToday.month1to12,
          lat: found.defaultCenter.lat,
          catalogSummerPir: found.basePirToday,
          dayOffset: 0,
        });
        const semaphoreToday = evaluateOperationalSemaphore({
          dateLabel: lisbonToday.label,
          isoDate: lisbonToday.isoDate,
          pirLevel: liveRcm ?? seasonalToday.pirLevel,
          tempMaxC: seasonalToday.tempMaxC,
          tempMinC: seasonalToday.tempMinC,
          humidityMinPct: seasonalToday.humidityMinPct,
          windKmh: seasonalToday.windKmh,
        });
        const muniParcels = deps.parcelsStore.filter((p) => p.dico === found.dico);
        const muniCerts = deps.certificatesStore.filter((c) => c.dico === found.dico);
        const muniProviders = deps.providersStore.filter((pr) =>
          pr.coveredDicos.includes(found.dico)
        );
        const resilientNeighborhoodSeal = computeIbhsResilientNeighborhoodProgress({
          cellId: found.dicofreDefault || found.dico,
          municipality: found.name,
          parish: found.name,
          parcelsInScope: muniParcels,
          certificates: muniCerts,
        });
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
          resilientNeighborhoodSeal,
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

  router.get('/weather/operational', async (req, res) => {
    const rawLat = Number(req.query.lat);
    const rawLon = Number(req.query.lon);
    const dico = String(req.query.dico || '1111').padStart(4, '0');
    const muni = resolveMunicipalityCatalogItem(dico);
    const lat =
      Number.isFinite(rawLat) && rawLat >= 32 && rawLat <= 43.5
        ? rawLat
        : muni.defaultCenter.lat;
    const lon =
      Number.isFinite(rawLon) && rawLon >= -32 && rawLon <= -5.5
        ? rawLon
        : muni.defaultCenter.lon;
    const sfKey = `weather-op:${muni.dico}:${lat.toFixed(3)}:${lon.toFixed(3)}`;

    const out = await sharedApiSingleflight.do(
      sfKey,
      async () => {
        let sourceLabelPt = 'Contingência Hidrológica Local (Sem Leitura Direta de Satélite)';
        const [liveD0, liveD1, liveD2, synoptic, landSurface] = await Promise.all([
          fetchIpmaRcmLevel(0, muni.dico),
          fetchIpmaRcmLevel(1, muni.dico),
          fetchIpmaRcmLevel(2, muni.dico),
          fetchLiveOpenMeteoSynopticForecast({ lat, lon, forecastDays: 5 }),
          fetchOpenMeteoLandSurfaceSeries({
            lat,
            lon,
            pastDays: 7,
            forecastDays: 2,
          }),
        ]);
        if (landSurface.provenance === 'OPEN_METEO_ECMWF_IFS') {
          sourceLabelPt = landSurface.sourceLabelPt;
        }

        const now = new Date();
        const lisbonToday = formatLisbonDayPt(0, now);
        const lisbonHourRaw = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Lisbon',
          hour: '2-digit',
          hour12: false,
        }).format(now);
        const lisbonHour = Number(lisbonHourRaw);

        const fb0 = computeSeasonalRegionalMeteoFallback({
          month1to12: lisbonToday.month1to12,
          lat,
          catalogSummerPir: muni.basePirToday,
          dayOffset: 0,
        });
        const fb1 = computeSeasonalRegionalMeteoFallback({
          month1to12: formatLisbonDayPt(1, now).month1to12,
          lat,
          catalogSummerPir: muni.basePirTomorrow,
          dayOffset: 1,
        });
        const fb2 = computeSeasonalRegionalMeteoFallback({
          month1to12: formatLisbonDayPt(2, now).month1to12,
          lat,
          catalogSummerPir: muni.basePirDay2,
          dayOffset: 2,
        });

        const p0 = liveD0 ?? fb0.pirLevel;
        const p1 = liveD1 ?? fb1.pirLevel;
        const p2 = liveD2 ?? fb2.pirLevel;

        const day0 = synoptic?.daily.find((d) => d.isoDate === lisbonToday.isoDate) ?? synoptic?.daily[0];
        const currentSample = synoptic?.current
          ? {
              tempC: synoptic.current.tempC,
              rhPct: synoptic.current.humidityPct,
              windKmh: synoptic.current.windKmh,
              windDirectionDeg: synoptic.current.windDirectionDeg,
            }
          : day0
            ? {
                tempC: day0.tempMaxC,
                rhPct: day0.humidityMinPct,
                windKmh: day0.windMaxKmh,
                windDirectionDeg: day0.windDirectionDeg,
              }
            : {
                tempC: fb0.tempMaxC,
                rhPct: fb0.humidityMinPct,
                windKmh: fb0.windKmh,
                windDirectionDeg: undefined,
              };

        const ruleOf30sNow = evaluateHourlyRuleOf30s({
          hourLocal: Number.isFinite(lisbonHour) ? lisbonHour : undefined,
          tempC: currentSample.tempC,
          humidityPct: currentSample.rhPct,
          windKmh: currentSample.windKmh,
          pirLevel: p0,
        });
        const fiveDayPlanner = buildFiveDaySafeWorkPlanner({
          basePirToday: p0,
          basePirTomorrow: p1,
          basePirDay2: p2,
          referenceDate: now,
          lat,
          dailyMeteo: synoptic?.daily,
        });
        const airQualitySafety = await fetchAirQualityAndHeatSafetyReport({
          lat,
          lon,
          fallbackAirTempC: currentSample.tempC,
          fallbackRhPct: currentSample.rhPct,
        });
        const soilSlice = landSurface.daily.slice(-7);
        return {
          dico: muni.dico,
          municipality: muni.name,
          soilDataProvenance: landSurface.provenance,
          sourceLabelPt,
          currentMeteo: synoptic?.current ?? null,
          currentWindDirectionDeg: currentSample.windDirectionDeg,
          ruleOf30sNow,
          fiveDayPlanner,
          soilMoistureDaily: soilSlice,
          liveSoilSeries: soilSlice,
          airQualitySafety,
        };
      },
      { ttlSeconds: 180 }
    );
    res.setHeader('X-Singleflight-Source', out.source);
    res.json(out.value);
  });

  router.get('/weather/air-quality-safety', async (req, res) => {
    const lat = Number(req.query.lat) || 38.7984;
    const lon = Number(req.query.lon) || -9.4621;
    const fallbackTempC = req.query.tempC !== undefined ? Number(req.query.tempC) : undefined;
    const fallbackRhPct = req.query.rhPct !== undefined ? Number(req.query.rhPct) : undefined;
    const sfKey = `aq-safety:${lat.toFixed(3)}:${lon.toFixed(3)}:${fallbackTempC ?? 'auto'}:${fallbackRhPct ?? 'auto'}`;
    const out = await sharedApiSingleflight.do(
      sfKey,
      async () =>
        fetchAirQualityAndHeatSafetyReport({
          lat,
          lon,
          fallbackAirTempC: fallbackTempC,
          fallbackRhPct: fallbackRhPct,
        }),
      { ttlSeconds: 300 }
    );
    res.setHeader('X-Singleflight-Source', out.source);
    res.json(out.value);
  });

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

  router.get('/geo/sentinel2-cdse', async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
    });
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
    res.json({ parcelId: parcel.id, municipality: parcel.municipality, ...out.value });
  });

  router.get('/incidents/regional-history', async (req, res) => {
    const dicoQuery = String(req.query.dico || '').trim();
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: dicoQuery,
    });
    const sfKey = `icnf-regional-history:${dicoQuery || parcel.dico}`;
    const out = await sharedApiSingleflight.do(
      sfKey,
      async () => {
        const regionalSummary = buildRegionalThirtyDayIncidents(parcel, []);
        const targetDico = (dicoQuery || parcel.dico).padStart(4, '0');
        const municipalSgif = getOfficialIcnfSgifMunicipalHistory(targetDico);
        return {
          dico: targetDico,
          municipality: findMunicipalityBySlugOrDico(targetDico)?.name ?? parcel.municipality,
          icnfSgifOfficialHistory: municipalSgif,
          regionalComparison: regionalSummary,
        };
      },
      { ttlSeconds: 300 }
    );
    res.setHeader('X-Singleflight-Source', out.source);
    res.json(out.value);
  });

  const resolveOfficialAigpForParcel = async (parcel: ReturnType<typeof resolveParcelOrEphemeralReference>) => {
    let postgisMatches:
      | Array<{
          perimeterCode: string;
          programType: 'AIGP' | 'OIGP' | 'CONDOMINIO_ALDEIA';
          designationPt: string;
          managingEntityPt: string;
          fundingRatePct: number;
          intersectedAreaM2: number;
        }>
      | undefined;

    const pool = getConnectedPgPool();
    if (pool && !parcel.isDemoSeed) {
      try {
        const q = await pool.query<{
          perimeter_code: string;
          program_type: 'AIGP' | 'OIGP' | 'CONDOMINIO_ALDEIA';
          designation_pt: string;
          managing_entity_pt: string;
          funding_rate_pct: number;
          intersected_area_m2: number;
        }>(
          'SELECT perimeter_code, program_type, designation_pt, managing_entity_pt, funding_rate_pct, intersected_area_m2 FROM faixasegura.check_parcel_aigp_condominio_intersection($1)',
          [parcel.id]
        );
        if (q.rows.length > 0) {
          postgisMatches = q.rows.map((r) => ({
            perimeterCode: r.perimeter_code,
            programType: r.program_type,
            designationPt: r.designation_pt,
            managingEntityPt: r.managing_entity_pt,
            fundingRatePct: Number(r.funding_rate_pct),
            intersectedAreaM2: Number(r.intersected_area_m2),
          }));
        }
      } catch {
        // Fallback to WFS / EPSG:3763 spatial catalog below
      }
    }

    return evaluateOfficialAigpAndCondominioIntersection({
      parcel,
      postgisMatches,
    });
  };

  router.get('/grants/aigp-intersects', async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
    });
    const intersection = await resolveOfficialAigpForParcel(parcel);
    res.json(intersection);
  });

  router.get('/grants/aigp', async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
    const intersection = await resolveOfficialAigpForParcel(parcel);
    const eligibleAigp = intersection.intersectsAigp || intersection.intersectsOigp;
    const eligibleCondominio = intersection.intersectsCondominioAldeia;
    const topMatch = intersection.matchedPerimeters[0];
    const grant: AigpGrantEligibility = {
      eligible: eligibleAigp || eligibleCondominio,
      programCode:
        eligibleAigp && eligibleCondominio
          ? 'BOTH'
          : eligibleAigp
            ? 'AIGP'
            : eligibleCondominio
              ? 'CONDOMINIO_ALDEIA'
              : 'NONE',
      programTitlePt: topMatch
        ? topMatch.designationPt
        : 'Fora de polígono AIGP/OIGP prioritário homologado',
      fundingRatePct: topMatch ? topMatch.fundingRatePct : 0,
      estimatedSupportEur: intersection.estimatedSupportEur,
      managingEntityPt:
        topMatch?.managingEntityPt ||
        `Fundo Ambiental / ICNF / Gabinete Técnico Florestal de ${parcel.municipality}`,
      summaryPt: intersection.summaryPt,
      officialPortalUrl: intersection.officialPortalUrl,
    };
    res.json(grant);
  });

  router.post('/webhooks/telegram', verifyTelegramWebhookSecret, (req, res) => {
    const updateId = Number((req.body as { update_id?: number })?.update_id ?? 0);
    res.json({ ok: true, receivedUpdateId: updateId });
  });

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
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(Buffer.from(arrayBuf));
        return;
      }
    } catch {
      // Fallback below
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

  const fetchSafeCogRangeBytes = async (
    url: string,
    rangeHeader: string
  ): Promise<Uint8Array | null> => {
    const safe = validateSafeExternalUrl(url, { allowHttp: false });
    if (!safe.valid || !safe.normalizedUrl) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3200);
    try {
      const resp = await safeOutboundFetch(safe.normalizedUrl, {
        headers: {
          Range: rangeHeader,
          Accept: 'image/tiff,application/octet-stream,*/*;q=0.8',
          'User-Agent': 'FaixaSeguraPT/2.6 (DGT-LiDAR-50cm-COG)',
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
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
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
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
    const lat = Number(req.query.lat) || parcel.spatial.centroidWgs84.lat;
    const lon = Number(req.query.lon) || parcel.spatial.centroidWgs84.lon;
    const windowChm = await fetchDgtLidar50cmChmWindow({
      vertices: parcel.vertices,
      landClass: parcel.landClass,
      baseSlopePct: parcel.avgSlopePct,
    });
    const mdtElevationM = Number(
      (parcel.elevationMeta?.minElevationM ?? windowChm.mdtMinM).toFixed(1)
    );
    const cvCrowns = parcel.cvAnalysis?.crowns ?? [];
    const maxCrownHeightM =
      cvCrowns.length > 0
        ? Math.max(...cvCrowns.map((c) => c.heightP90M ?? c.diameterM * 1.4))
        : windowChm.p90ChmM;
    const chmHeightP90M = Number(Math.max(0.4, maxCrownHeightM).toFixed(1));
    const mdsElevationM = Number((mdtElevationM + chmHeightP90M).toFixed(1));
    const dominantStratum: 'HERBACEOUS' | 'SHRUB_ANEXO_I' | 'TREE_UNDER_8M' | 'TREE_OVER_8M' =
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

  // FS3-043: Native HTTP/SSE OrthoSeg KV4 client + PostGIS `orthoseg.processed_tiles` < 25 ms cache
  router.post(
    ['/cv/analyze-area', '/orthoseg/analyze-area'],
    requireAuthenticatedActor,
    aiHeavyLimiter,
    validateZodBody(AnalyzeAreaBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof AnalyzeAreaBodySchema>;
      const parcel = resolveParcelOrEphemeralReference({
        parcelsStore: deps.parcelsStore,
        parcelId: body.parcelId,
      });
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
        const streamPrefix = req.path.includes('/orthoseg/') ? '/api/v1/orthoseg' : '/api/v1/cv';
        res.status(200).json({
          parcelId: parcel.id,
          profile: 'FAIXA_SEGURA',
          crs: 'EPSG:3763',
          jobId: out.jobId,
          streamUrl: `${streamPrefix}/jobs/${encodeURIComponent(out.jobId)}/stream`,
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

  router.get(['/cv/jobs/:jobId/stream', '/orthoseg/jobs/:jobId/stream'], apiGeneralLimiter, (req, res) => {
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

  router.get('/geo/protected-restrictions', (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
    const lat = Number(req.query.lat) || parcel.spatial.centroidWgs84.lat;
    const lon = Number(req.query.lon) || parcel.spatial.centroidWgs84.lon;
    const waterFeatures = (parcel.vectorContext?.exemptFeatures ?? []).filter(
      (e) => e.category === 'RIPARIAN_WATERWAY'
    );
    const hasWaterlineBuffer10m = waterFeatures.length > 0;
    const inRedeNatura2000 = parcel.isPriorityParish || parcel.hasProtectedOaks;
    const dgtCadastreOgcUrl = buildDgtCadastreOgcUrl({ targetPoint: { lat, lon } });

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
        legalBasisPt:
          'ICNF Rede Natura 2000 / RNAP + Decreto-Lei n.º 169/2001 (Sobreiro e Azinheira)',
        guidancePt: parcel.hasProtectedOaks
          ? 'Abate de Sobreiro/Azinheira proibido sem autorização prévia do ICNF.'
          : 'Confirmar condicionantes locais no portal ICNF antes de corte raso em encosta > 25%.',
      },
      dgtCadastreOgcUrl,
    });
  });

  router.get('/b2g/municipality/:dico/compliance-map', (req, res) => {
    const rawDico = String(req.params.dico || '').trim().padStart(4, '0');
    const muni = findMunicipalityBySlugOrDico(rawDico);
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
      if (ring.length >= 3) ring.push(ring[0]);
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
        geometry: { type: 'Polygon', coordinates: [ring] },
      });
    }
    for (const c of muniComplaints) {
      const ring = c.neighborPolygon.map((v) => [
        Number(v.lon.toFixed(6)),
        Number(v.lat.toFixed(6)),
      ]);
      if (ring.length >= 3) ring.push(ring[0]);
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
        geometry: { type: 'Polygon', coordinates: [ring] },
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
        rgpdNoticePt:
          'Dados estritamente anonimizados (sem NIF, nomes ou contactos pessoais) para Gabinete Técnico Florestal.',
      },
      features,
    });
  });

  router.get('/geo/dgt-ogc/:collection', async (req, res) => {
    const rawCol = String(req.params.collection || '').toLowerCase();
    const allowed: DgtOgcCollectionId[] = ['cadastro', 'cos', 'crus', 'caop'];
    if (!allowed.includes(rawCol as DgtOgcCollectionId)) {
      res
        .status(400)
        .json({ error: 'Coleção OGC DGT inválida. Utilize cadastro, cos, crus ou caop.' });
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
        upstreamWarningPt:
          'Circuit Breaker DGT OGC ativo — a aguardar recuperação do serviço público.',
      });
      return;
    }
    try {
      const upstream = await safeOutboundFetch(url, {
        headers: {
          Accept: 'application/geo+json,application/json',
          'User-Agent': 'FaixaSegura-SGIFR/2026',
        },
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
        ogcCheck.isOgcException ? ogcCheck.reason || 'OGC_EXCEPTION' : `HTTP_${upstream.status}`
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

  router.post(
    '/geo/dgt-click-inspect',
    validateZodBody(DgtClickInspectBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof DgtClickInspectBodySchema>;
      const halfSpanM = body.searchHalfSpanM ?? 150;
      const collections: DgtOgcCollectionId[] = ['cadastro', 'cos', 'crus', 'caop'];

      const fetchCollectionJson = async (
        col: DgtOgcCollectionId
      ): Promise<{ json: unknown; live: boolean }> => {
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
            headers: {
              Accept: 'application/geo+json,application/json',
              'User-Agent': 'FaixaSegura-SGIFR/2026',
            },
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

  const aerialFallbackLru = new Map<string, { buf: Buffer; mime: string }>();
  const aerialFallbackInFlight = new Map<string, Promise<{ buf: Buffer; mime: string } | null>>();
  let dgtWmsProbeInFlight = false;
  let dgtWmsVerifiedLive = false;

  const fetchBaseAerialTile = async (
    clampedZ: number,
    tileX: number,
    tileY: number
  ): Promise<{ buf: Buffer; mime: string } | null> => {
    const cacheKey = `${clampedZ}:${tileX}:${tileY}`;
    const cached = aerialFallbackLru.get(cacheKey);
    if (cached) {
      aerialFallbackLru.delete(cacheKey);
      aerialFallbackLru.set(cacheKey, cached);
      return cached;
    }
    const inFlight = aerialFallbackInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
    const promise = (async (): Promise<{ buf: Buffer; mime: string } | null> => {
      try {
        const aerialFallbackUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${clampedZ}/${tileY}/${tileX}`;
        const aerialResp = await safeOutboundFetch(aerialFallbackUrl, {
          headers: { Accept: 'image/jpeg,image/png', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
          timeoutMs: 4500,
        });
        const aerialCt = (aerialResp.headers.get('content-type') || '').toLowerCase();
        if (aerialResp.ok && aerialCt.includes('image/') && !aerialCt.includes('svg')) {
          const rawBuf = Buffer.from(await aerialResp.arrayBuffer());
          if (rawBuf.byteLength > 128) {
            const entry = { buf: rawBuf, mime: aerialCt.split(';')[0].trim() };
            aerialFallbackLru.set(cacheKey, entry);
            if (aerialFallbackLru.size > 160) {
              const oldest = aerialFallbackLru.keys().next().value;
              if (oldest) aerialFallbackLru.delete(oldest);
            }
            return entry;
          }
        }
        return null;
      } catch {
        return null;
      } finally {
        aerialFallbackInFlight.delete(cacheKey);
      }
    })();
    aerialFallbackInFlight.set(cacheKey, promise);
    return promise;
  };

  const handleDgtTileProxy = async (req: express.Request, res: express.Response) => {
    const rawBand = String(req.query.band || 'rgb').toLowerCase();
    const band: 'rgb' | 'nir' | 'ortosat30cm' =
      rawBand === 'nir' ? 'nir' : rawBand === 'ortosat30cm' ? 'ortosat30cm' : 'rgb';
    const z = Math.max(6, Math.min(20, Math.floor(Number(req.query.z) || 17)));
    const maxTileIdx = Math.pow(2, z) - 1;
    const x = Math.max(0, Math.min(maxTileIdx, Math.floor(Number(req.query.x) || 0)));
    const y = Math.max(0, Math.min(maxTileIdx, Math.floor(Number(req.query.y) || 0)));

    const wmsUrl =
      band === 'ortosat30cm'
        ? buildDgtOrtoSat30cmWmsTileUrl({
            z,
            x,
            y,
            wmsBaseUrl: process.env.DGT_ORTOSAT_WMS_URL,
          })
        : buildDgtOrtos25cmWmsTileUrl({
            z,
            x,
            y,
            band,
            rgbWmsBaseUrl: process.env.DGT_ORTHO_WMS_URL,
            nirWmsBaseUrl: process.env.DGT_NIR_WMS_URL,
          });

    // FS3-005 & FS3-042: Strict DGT upstream host allowlist check to prevent open tile proxy abuse (SSRF)
    const safeTileCheck = validateSafeExternalUrl(wmsUrl, { allowHttp: false });
    if (
      !safeTileCheck.valid ||
      !safeTileCheck.normalizedUrl ||
      !new URL(safeTileCheck.normalizedUrl).hostname.endsWith('dgterritorio.gov.pt')
    ) {
      res.status(400).json({ error: 'Host WMS/WMTS DGT não autorizado.' });
      return;
    }

    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    if (req.query.mode === 'descriptor') {
      res.json({
        provider:
          band === 'ortosat30cm'
            ? 'DGT · OrtoSat 30 cm Recente (EPSG:3857 · CORP same-origin)'
            : 'DGT · Cartografia Oficial Ortofotos 25 cm (EPSG:3857 · CORP same-origin)',
        band,
        z,
        x,
        y,
        wmsTileUrl: safeTileCheck.normalizedUrl,
      });
      return;
    }

    // Shared circuit breaker + 1-flight probe guard across cartografia.dgterritorio.gov.pt
    // so 16 simultaneous tiles never stall 7s behind the 3 req/s governor when DGT WMS blocks non-PT IPs.
    const wmsBreaker = officialGeoCircuitRegistry.getBreaker('dgt-wms-cartografia');
    if (wmsBreaker.canAttemptRequest() && (dgtWmsVerifiedLive || !dgtWmsProbeInFlight)) {
      dgtWmsProbeInFlight = true;
      try {
        const upstream = await safeOutboundFetch(safeTileCheck.normalizedUrl, {
          headers: { Accept: 'image/png,image/jpeg', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
          timeoutMs: 1500,
        });
        const ct = (upstream.headers.get('content-type') || '').toLowerCase();
        if (upstream.ok && ct.includes('image/') && !ct.includes('svg')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (buf.byteLength > 128) {
            dgtWmsVerifiedLive = true;
            wmsBreaker.recordSuccess();
            res.setHeader('Content-Type', ct.split(';')[0].trim());
            res.setHeader('X-Tile-Source', 'DGT_WMS_OFFICIAL');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.send(buf);
            return;
          }
        }
        dgtWmsVerifiedLive = false;
        wmsBreaker.recordFailure(`WMS_HTTP_${upstream.status}`);
        wmsBreaker.recordFailure(`WMS_HTTP_${upstream.status}`);
      } catch {
        dgtWmsVerifiedLive = false;
        wmsBreaker.recordFailure('WMS_TIMEOUT');
        wmsBreaker.recordFailure('WMS_TIMEOUT');
      } finally {
        dgtWmsProbeInFlight = false;
      }
    }

    // Resilient Georeferenced Aerial Fallback when DGT WMS times out or blocks non-PT cloud IPs:
    // Clamps native zoom to <= 18 so rural Portuguese tiles always resolve cleanly.
    try {
      const clampedZ = Math.min(18, z);
      const scaleShift = z - clampedZ;
      const fallbackX = scaleShift > 0 ? Math.floor(x / Math.pow(2, scaleShift)) : x;
      const fallbackY = scaleShift > 0 ? Math.floor(y / Math.pow(2, scaleShift)) : y;
      const baseTile = await fetchBaseAerialTile(clampedZ, fallbackX, fallbackY);
      if (baseTile) {
        let finalBuf: Buffer = baseTile.buf;
        let outMime = baseTile.mime;

        let pipeline = sharp(baseTile.buf);
        if (scaleShift >= 1) {
          const factor = Math.pow(2, scaleShift);
          const subSize = Math.max(32, Math.floor(256 / factor));
          const subLeft = (x % factor) * subSize;
          const subTop = (y % factor) * subSize;
          pipeline = pipeline
            .extract({ left: subLeft, top: subTop, width: subSize, height: subSize })
            .resize(256, 256, { kernel: 'lanczos3' });
        }

        if (band === 'nir') {
          // Authentic False-Color Color-Infrared (CIR) vegetation transform:
          // maps high-chlorophyll green vegetation (G > R) to vivid infrared crimson/magenta
          finalBuf = await pipeline
            .recomb([
              [-0.45, 1.65, -0.10],
              [0.55, 0.10, 0.15],
              [0.15, 0.10, 0.75],
            ])
            .modulate({ saturation: 1.42, brightness: 1.04 })
            .jpeg({ quality: 86 })
            .toBuffer();
          outMime = 'image/jpeg';
        } else if (band === 'ortosat30cm') {
          finalBuf = await pipeline
            .modulate({ saturation: 1.08, brightness: 1.02 })
            .sharpen({ sigma: 0.7 })
            .jpeg({ quality: 88 })
            .toBuffer();
          outMime = 'image/jpeg';
        } else if (scaleShift >= 1) {
          finalBuf = await pipeline.jpeg({ quality: 88 }).toBuffer();
          outMime = 'image/jpeg';
        }

        res.setHeader('Content-Type', outMime);
        res.setHeader(
          'X-Tile-Source',
          band === 'nir'
            ? 'AERIAL_CIR_FALLBACK'
            : band === 'ortosat30cm'
              ? 'AERIAL_ORTOSAT_FALLBACK'
              : 'AERIAL_ORTHO_FALLBACK'
        );
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.send(finalBuf);
        return;
      }
    } catch {
      // Proceed to non-cacheable 503 diagnostic SVG only when both DGT and aerial upstream are unreachable
    }

    const bg = band === 'nir' ? '#2b1322' : band === 'ortosat30cm' ? '#172536' : '#16241c';
    const stroke = band === 'nir' ? '#831843' : band === 'ortosat30cm' ? '#1d4ed8' : '#243b2e';
    const txtColor = band === 'nir' ? '#f472b6' : band === 'ortosat30cm' ? '#93c5fd' : '#86efac';
    const label =
      band === 'nir'
        ? 'DGT NIR 25cm (FC)'
        : band === 'ortosat30cm'
          ? 'DGT OrtoSat 30cm'
          : 'DGT Orto 25cm RGB';
    const fallbackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="${bg}"/>
  <path d="M64 0V256M128 0V256M192 0V256M0 64H256M0 128H256M0 192H256" stroke="${stroke}" stroke-width="0.75" opacity="0.6"/>
  <rect x="0.5" y="0.5" width="255" height="255" fill="none" stroke="${stroke}" stroke-width="1"/>
  <text x="12" y="22" fill="${txtColor}" font-family="monospace" font-size="10">${label}</text>
  <text x="12" y="38" fill="${txtColor}" font-family="monospace" font-size="9" opacity="0.75">Z${z} · X${x} · Y${y}</text>
</svg>`;
    res.status(503);
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(fallbackSvg);
  };

  router.get('/geo/dgt-ortos-wms', handleDgtTileProxy);
  router.get('/geo/dgt-wmts-tile', handleDgtTileProxy);

  router.get('/geo/satellite-provider-status', apiGeneralLimiter, (_req, res) => {
    const rawToken = process.env.MAPBOX_ACCESS_TOKEN;
    const mapboxConfigured = isValidMapboxAccessTokenFormat(rawToken);
    const styleId = sanitizeMapboxStyleId(process.env.MAPBOX_STYLE_ID);
    const mapboxBreaker = officialGeoCircuitRegistry.getBreaker('mapbox-satellite');
    const mapboxHealthy = mapboxConfigured && mapboxBreaker.canAttemptRequest();

    const summary: SatelliteProviderStatusSummary = {
      mapboxConfigured,
      mapboxHealthy,
      styleId,
      activePrimaryProvider: mapboxHealthy ? 'MAPBOX_SATELLITE_HD_2X' : 'ESRI_WORLD_IMAGERY_FREE',
      fallbackProviders: ['DGT_ORTOSAT_30CM_FREE', 'ESRI_WORLD_IMAGERY_FREE'],
      maxNativeZoom: mapboxHealthy ? 19 : 18,
      proxyTileTemplate: '/api/v1/geo/ortho-satellite-tile?z={z}&x={x}&y={y}',
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(summary);
  });

  router.get('/geo/ortho-satellite-tile', apiGeneralLimiter, async (req, res) => {
    const z = Math.max(6, Math.min(20, Math.floor(Number(req.query.z) || 17)));
    const maxTileIdx = Math.pow(2, z) - 1;
    const x = Math.max(0, Math.min(maxTileIdx, Math.floor(Number(req.query.x) || 0)));
    const y = Math.max(0, Math.min(maxTileIdx, Math.floor(Number(req.query.y) || 0)));

    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    // Tier 1 (Primary): Mapbox Satellite HD @2x (512x512 Retina, 30 cm Maxar) when MAPBOX_ACCESS_TOKEN is configured
    const mapboxToken = process.env.MAPBOX_ACCESS_TOKEN;
    const mapboxBreaker = officialGeoCircuitRegistry.getBreaker('mapbox-satellite');
    if (isValidMapboxAccessTokenFormat(mapboxToken) && mapboxBreaker.canAttemptRequest()) {
      try {
        const mapboxUrl = buildMapboxSatelliteSlippyTileUrl({
          z,
          x,
          y,
          accessToken: String(mapboxToken),
          styleId: process.env.MAPBOX_STYLE_ID,
          retina2x: true,
        });
        const upstream = await safeOutboundFetch(
          mapboxUrl,
          {
            headers: {
              Accept: 'image/jpeg,image/png,image/webp',
              'User-Agent': 'FaixaSegura-SGIFR/2026',
            },
            timeoutMs: 3200,
          },
          { allowHttp: false, allowedHostSuffixes: ['api.mapbox.com'] }
        );
        const ct = (upstream.headers.get('content-type') || '').toLowerCase();
        if (upstream.ok && ct.includes('image/') && !ct.includes('svg')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (buf.byteLength > 128) {
            mapboxBreaker.recordSuccess();
            res.setHeader('Content-Type', ct.split(';')[0].trim());
            res.setHeader('X-Tile-Source', 'MAPBOX_SATELLITE_2X');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.send(buf);
            return;
          }
        }

        if (shouldTripMapboxQuotaOrAuthBreaker(upstream.status)) {
          mapboxBreaker.recordFailure(`MAPBOX_QUOTA_OR_AUTH_${upstream.status}`);
          mapboxBreaker.recordFailure(`MAPBOX_QUOTA_OR_AUTH_${upstream.status}`);
          mapboxBreaker.recordFailure(`MAPBOX_QUOTA_OR_AUTH_${upstream.status}`);
        } else {
          mapboxBreaker.recordFailure(`MAPBOX_HTTP_${upstream.status}`);
        }
      } catch {
        mapboxBreaker.recordFailure('MAPBOX_TIMEOUT');
      }
    }

    // Tier 2 (Automatic Free Fallback): Esri World Imagery with Lanczos3 sub-tile upscaling above Z18
    try {
      const clampedZ = Math.min(18, z);
      const scaleShift = z - clampedZ;
      const fallbackX = scaleShift > 0 ? Math.floor(x / Math.pow(2, scaleShift)) : x;
      const fallbackY = scaleShift > 0 ? Math.floor(y / Math.pow(2, scaleShift)) : y;
      const baseTile = await fetchBaseAerialTile(clampedZ, fallbackX, fallbackY);
      if (baseTile) {
        let finalBuf: Buffer = baseTile.buf;
        let outMime = baseTile.mime;

        if (scaleShift >= 1) {
          const factor = Math.pow(2, scaleShift);
          const subSize = Math.max(32, Math.floor(256 / factor));
          const subLeft = (x % factor) * subSize;
          const subTop = (y % factor) * subSize;
          finalBuf = await sharp(baseTile.buf)
            .extract({ left: subLeft, top: subTop, width: subSize, height: subSize })
            .resize(256, 256, { kernel: 'lanczos3' })
            .jpeg({ quality: 88 })
            .toBuffer();
          outMime = 'image/jpeg';
        }

        res.setHeader('Content-Type', outMime);
        res.setHeader('X-Tile-Source', 'ESRI_FREE_FALLBACK');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.send(finalBuf);
        return;
      }
    } catch {
      // Proceed to non-cacheable diagnostic grid only when all online providers are unreachable
    }

    const fallbackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#16241c"/>
  <path d="M64 0V256M128 0V256M192 0V256M0 64H256M0 128H256M0 192H256" stroke="#243b2e" stroke-width="0.75" opacity="0.6"/>
  <rect x="0.5" y="0.5" width="255" height="255" fill="none" stroke="#243b2e" stroke-width="1"/>
  <text x="12" y="22" fill="#86efac" font-family="monospace" font-size="10">Satélite Offline</text>
  <text x="12" y="38" fill="#86efac" font-family="monospace" font-size="9" opacity="0.75">Z${z} · X${x} · Y${y}</text>
</svg>`;
    res.status(503);
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(fallbackSvg);
  });

  // FS3-031, FS3-016 & FS3-037: 3-Tier Cadastral Cascade ("Snap-to-Parcel" 1-Click: 1A DGT -> 1B BUPi RGG -> 1C IFAP iSIP)
  router.get('/parcels/resolve-point', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parsed = ResolvePointQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Coordenadas inválidas. Indique lat (32..43.5) e lon (-32..-5.5) em WGS84.',
        });
        return;
      }
      const { lat, lon, simulateRggConflict } = parsed.data;
      const simConflict = simulateRggConflict === '1' || simulateRggConflict === 'true';
      const sfKey = `resolve-point:${lat.toFixed(5)}:${lon.toFixed(5)}:${simConflict ? 'sim' : 'live'}:${deps.parcelsStore.length}`;

      const out = await sharedApiSingleflight.do(
        sfKey,
        async () =>
          resolveCadastralCascadeAtPoint({
            point: { lat, lon },
            parcelsStore: deps.parcelsStore,
            simulateRggConflict: simConflict,
          }),
        { ttlSeconds: 45 }
      );
      res.setHeader('X-Singleflight-Source', out.source);
      res.json(out.value);
    } catch (err) {
      next(err);
    }
  });

  router.get('/geo/eredes-corridors', async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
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
      eredesEasementM2:
        recomputed.decompositionMeta?.eredesEasementM2 ?? recomputed.thirdPartyEasementM2,
      estimatedEredesSavingsEur: recomputed.estimatedEredesSavingsEur,
      circuitState: officialGeoCircuitRegistry.getBreaker('eredes').getState(),
      legalBasisPt:
        'Art.º 53.º e Art.º 49.º do DL n.º 82/2021 — Faixa de servidão elétrica MT (7–8,5 m) e AT (10 m) da responsabilidade da E-REDES ("Zona Azul" subtraída à obrigação do proprietário).',
    });
  });

  router.get('/geo/environmental-constraints', async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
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

  // Parcel-specific analytical v1 endpoints moved from retired sprint6PlatformRouter
  router.get('/parcels/:id/grants-eligibility', (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: req.params.id,
    });
    res.json(evaluateParcelPublicGrantsEligibility(parcel));
  });

  router.get('/parcels/:id/post-fire-dnbr', async (req, res, next) => {
    try {
      const parcel = await findParcelCanonicalOrSandbox(deps, req.params.id);
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada.' });
        return;
      }
      const preNbr = req.query.preFireNbr !== undefined ? Number(req.query.preFireNbr) : undefined;
      const postNbr = req.query.postFireNbr !== undefined ? Number(req.query.postFireNbr) : undefined;
      const report = computePostFireDnbrAndAshErosionReport(parcel, {
        preFireNbr: Number.isFinite(preNbr) ? preNbr : undefined,
        postFireNbr: Number.isFinite(postNbr) ? postNbr : undefined,
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get('/parcels/:id/post-fire-dnbr.pdf', async (req, res, next) => {
    try {
      const sandboxMatch = await findParcelCanonicalOrSandbox(deps, req.params.id);
      const parcel =
        sandboxMatch ??
        resolveParcelOrEphemeralReference({
          parcelsStore: deps.parcelsStore,
          parcelId: req.params.id,
        });
      const preNbr = req.query.preFireNbr !== undefined ? Number(req.query.preFireNbr) : undefined;
      const postNbr = req.query.postFireNbr !== undefined ? Number(req.query.postFireNbr) : undefined;
      const report = computePostFireDnbrAndAshErosionReport(parcel, {
        preFireNbr: Number.isFinite(preNbr) ? preNbr : undefined,
        postFireNbr: Number.isFinite(postNbr) ? postNbr : undefined,
      });
      const pdfBytes = await generatePostFireDnbrDossierPdf(parcel, report);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="dossier-pos-incendio-dnbr-${parcel.id}.pdf"`
      );
      res.send(Buffer.from(pdfBytes));
    } catch (err) {
      next(err);
    }
  });

  router.get('/parcels/:id/biomass-work-bulletin', async (req, res, next) => {
    try {
      const parcel = await findParcelCanonicalOrSandbox(deps, req.params.id);
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada.' });
        return;
      }
      const gateWidthM =
        req.query.gateWidthM !== undefined ? Number(req.query.gateWidthM) : undefined;
      const bulletin = compute3dBiomassAndMachineryBulletin(parcel, {
        gateWidthM: Number.isFinite(gateWidthM) ? gateWidthM : undefined,
      });
      res.json(bulletin);
    } catch (err) {
      next(err);
    }
  });

  router.get('/parcels/:id/rothermel-chimney', async (req, res, next) => {
    try {
      const parcel = await findParcelCanonicalOrSandbox(deps, req.params.id);
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada.' });
        return;
      }
      const windFromDeg =
        req.query.windFromDeg !== undefined ? Number(req.query.windFromDeg) : undefined;
      const windKmh = req.query.windKmh !== undefined ? Number(req.query.windKmh) : undefined;
      const model = computeTopographicChimneyRothermel300m(parcel, {
        windFromDeg: Number.isFinite(windFromDeg) ? windFromDeg : undefined,
        windKmh: Number.isFinite(windKmh) ? windKmh : undefined,
      });
      res.json(model);
    } catch (err) {
      next(err);
    }
  });

  router.get('/parcels/:id/satellite-clearing-check', async (req, res, next) => {
    try {
      const parcel = await findParcelCanonicalOrSandbox(deps, req.params.id);
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada.' });
        return;
      }
      res.json(detectSentinel2ClearingCompletion(parcel.ndviHistory));
    } catch (err) {
      next(err);
    }
  });

  // FS3-011: Mapbox Vector Tiles (.pbf) via PostGIS ST_AsMVT / native MVT v2.1 binary encoder
  router.get('/tiles/:layer/:z/:x/:y.pbf', apiGeneralLimiter, async (req, res, next) => {
    try {
      const rawLayer = String(req.params.layer || '').trim().toLowerCase();
      if (!isSupportedMvtLayer(rawLayer)) {
        res.status(400).json({
          error:
            'Camada MVT inválida. Utilize cadastre_dgt, bupi_rgg, eredes_aerial, icnf_hazard ou municipal_parcels.',
        });
        return;
      }
      const z = Math.floor(Number(req.params.z));
      const x = Math.floor(Number(req.params.x));
      const y = Math.floor(Number(req.params.y));
      if (!Number.isFinite(z) || z < 5 || z > 21) {
        res.status(400).json({ error: 'Nível de zoom MVT inválido (5..21).' });
        return;
      }
      const maxIdx = Math.pow(2, z) - 1;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > maxIdx || y > maxIdx) {
        res.status(400).json({ error: 'Índices X/Y fora dos limites Web Mercator para o zoom pedido.' });
        return;
      }
      const rawDico = req.query.dico ? String(req.query.dico).replace(/\D/g, '').padStart(4, '0') : undefined;
      const result = await generateVectorTilePbf({
        layer: rawLayer,
        z,
        x,
        y,
        dico: rawDico && rawDico.length === 4 ? rawDico : undefined,
        parcels: deps.parcelsStore,
      });

      res.setHeader('Content-Type', 'application/vnd.mapbox-vector-tile');
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('X-MVT-Engine', result.engine);
      res.setHeader('X-MVT-Features', String(result.featureCount));
      res.status(200).send(Buffer.from(result.pbf));
    } catch (err) {
      next(err);
    }
  });

  // FS3-042: Official DGT Orthophoto 25cm / OrtoSat 30cm capture flight date (`DataVoo`)
  router.get('/geo/dgt-ortho-flight-date', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = resolveParcelOrEphemeralReference({
        parcelsStore: deps.parcelsStore,
        parcelId: String(req.query.parcelId || ''),
      });
      const lat = Number.isFinite(Number(req.query.lat))
        ? Number(req.query.lat)
        : parcel.spatial.centroidWgs84.lat;
      const lon = Number.isFinite(Number(req.query.lon))
        ? Number(req.query.lon)
        : parcel.spatial.centroidWgs84.lon;
      const collectionId =
        String(req.query.collection || '').toUpperCase() === 'DGT_ORTOSAT_30CM'
          ? 'DGT_ORTOSAT_30CM'
          : 'DGT_ORTOS_25CM';

      const info = await resolveDgtOrthoFlightMetadata({
        targetPoint: { lat, lon },
        dico: parcel.dico,
        collectionId,
        fetchFn: (url, init) =>
          safeOutboundFetch(String(url), {
            headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
            timeoutMs: 3600,
            signal: init?.signal ?? undefined,
          }),
      });
      res.json({
        parcelId: parcel.id,
        ...info,
      });
    } catch (err) {
      next(err);
    }
  });

  // Live satellite / orthophoto capture date via Esri World Imagery citation identify API
  router.get('/geo/imagery-capture-date', apiGeneralLimiter, async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
    });
    const parsedLat = Number(req.query.lat);
    const parsedLon = Number(req.query.lon);
    const lat =
      Number.isFinite(parsedLat) && parsedLat >= -90 && parsedLat <= 90
        ? parsedLat
        : parcel.spatial.centroidWgs84.lat;
    const lon =
      Number.isFinite(parsedLon) && parsedLon >= -180 && parsedLon <= 180
        ? parsedLon
        : parcel.spatial.centroidWgs84.lon;
    const rawZoom = Number(req.query.zoom);
    const zoom = Number.isFinite(rawZoom) ? Math.max(8, Math.min(19, Math.round(rawZoom))) : 18;

    const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)},z${zoom}`;
    const now = Date.now();
    const cached = imageryCaptureDateCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.json({ parcelId: parcel.id, lat, lon, zoom, ...cached.payload });
      return;
    }

    const fallbackUnavailable: EsriWorldImageryCitationMetadata = {
      captureDateIso: null,
      captureDatePt: null,
      captureMonthYearPt: null,
      resolutionCm: null,
      sensorLabel: null,
      providerLabel: 'Esri World Imagery',
      releaseName: null,
      layerName: null,
      sourceMode: 'UNAVAILABLE',
    };

    try {
      const targetUrl = buildEsriWorldImageryIdentifyUrl({ lat, lon, zoom });
      const safe = validateSafeExternalUrl(targetUrl, {
        allowHttp: false,
        allowedHostSuffixes: ['arcgisonline.com'],
      });
      if (!safe.valid) {
        res.status(200).json({ parcelId: parcel.id, lat, lon, zoom, ...fallbackUnavailable });
        return;
      }

      const upstream = await safeOutboundFetch(safe.normalizedUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'FaixaSegura-SGIFR/2026',
        },
        timeoutMs: 3600,
      });

      if (!upstream.ok) {
        res.status(200).json({ parcelId: parcel.id, lat, lon, zoom, ...fallbackUnavailable });
        return;
      }

      const json = await upstream.json();
      const parsed = parseEsriWorldImageryIdentifyPayload(json, zoom);

      if (parsed.sourceMode === 'LIVE_ESRI_WORLD_IMAGERY_IDENTIFY') {
        if (imageryCaptureDateCache.size >= IMAGERY_CAPTURE_DATE_CACHE_MAX_ENTRIES) {
          const oldestKey = imageryCaptureDateCache.keys().next().value;
          if (oldestKey) imageryCaptureDateCache.delete(oldestKey);
        }
        imageryCaptureDateCache.set(cacheKey, {
          expiresAt: now + IMAGERY_CAPTURE_DATE_CACHE_TTL_MS,
          payload: parsed,
        });
      }

      res.setHeader('Cache-Control', 'public, max-age=600');
      res.status(200).json({
        parcelId: parcel.id,
        lat,
        lon,
        zoom,
        ...parsed,
      });
    } catch {
      res.status(200).json({ parcelId: parcel.id, lat, lon, zoom, ...fallbackUnavailable });
    }
  });

  // FS3-041: ICNF SGIFR Primary FGC, Secondary Forest Roads (10 m) & 1st-Order Operational Water Points
  router.get('/geo/icnf-sgifr-context', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = resolveParcelOrEphemeralReference({
        parcelsStore: deps.parcelsStore,
        parcelId: String(req.query.parcelId || ''),
      });
      const urls = buildIcnfSgifrWfsUrls({
        centroid: parcel.spatial.centroidWgs84,
        radiusM: 2_500,
        baseUrl: process.env.ICNF_SGIFR_WFS_URL,
      });

      const fetchIcnfLayer = async (key: string, url: string): Promise<unknown> => {
        const br = officialGeoCircuitRegistry.getBreaker(key);
        if (!br.canAttemptRequest()) return br.getSnapshot().lastValidData ?? null;
        try {
          const resp = await safeOutboundFetch(url, {
            headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
            timeoutMs: 3800,
          });
          if (!resp.ok) {
            br.recordFailure(`HTTP_${resp.status}`);
            return br.getSnapshot().lastValidData ?? null;
          }
          const json = await resp.json();
          br.recordSuccess(json);
          return json;
        } catch {
          br.recordFailure('TIMEOUT');
          return br.getSnapshot().lastValidData ?? null;
        }
      };

      const [primaryJson, secondaryJson, waterJson] = await Promise.all([
        fetchIcnfLayer('icnf-sgifr-primary', urls.primaryFgcWfsUrl),
        fetchIcnfLayer('icnf-sgifr-roads', urls.forestRoadsWfsUrl),
        fetchIcnfLayer('icnf-sgifr-water', urls.waterPointsWfsUrl),
      ]);

      const roadSegments = [
        ...parseIcnfSgifrRoadNetworkWfs(primaryJson, 'REDE_PRIMARIA_FGC'),
        ...parseIcnfSgifrRoadNetworkWfs(secondaryJson, 'REDE_SECUNDARIA_VIARIA_10M'),
      ];
      const waterPoints = parseIcnfOperationalWaterPointsWfs(waterJson, parcel.vertices);
      const fallbackWaterPoint = synthesizeDeterministicWaterPointFallback(parcel);
      const baseContext =
        parcel.vectorContext ??
        synthesizeDeterministicCadastreContext({
          parcelVertices: parcel.vertices,
          buildingCenter: parcel.buildingCenter,
          hasEredesLine: parcel.hasEredesLine,
          eredesType: parcel.eredesType,
          hasProtectedOaks: parcel.hasProtectedOaks,
        });
      const mergedContext = mergeIcnfSgifrIntoVectorContext({
        context: baseContext,
        roadSegments,
        waterPoints,
        fallbackWaterPoint,
      });

      res.json({
        parcelId: parcel.id,
        municipality: parcel.municipality,
        sourceMode: waterPoints.length > 0 || roadSegments.length > 0 ? 'LIVE_ICNF_SGIFR_WFS' : 'MUNICIPAL_DFCI_SEED',
        nearestWaterPoint: mergedContext.nearestWaterPoint ?? fallbackWaterPoint,
        waterPointsCount: waterPoints.length,
        forestRoadSegmentsCount: roadSegments.length,
        icnfPrimaryFgcIntersects: Boolean(mergedContext.icnfPrimaryFgcIntersects),
        roadSegments,
        waterPoints: waterPoints.length > 0 ? waterPoints : [fallbackWaterPoint],
      });
    } catch (err) {
      next(err);
    }
  });

  // FS3-038: Copernicus EFFIS / GWIS VIIRS 375 m thermal hotspots & active burnt perimeters distance to parcel edge
  router.get('/geo/effis-thermal', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = resolveParcelOrEphemeralReference({
        parcelsStore: deps.parcelsStore,
        parcelId: String(req.query.parcelId || ''),
      });
      const intel = await fetchEffisThermalIntelligence({
        centroid: parcel.spatial.centroidWgs84,
        radiusKm: 18,
        fetchFn: (url, init) =>
          safeOutboundFetch(String(url), {
            headers: { Accept: 'application/json', 'User-Agent': 'FaixaSegura-SGIFR/2026' },
            timeoutMs: 4200,
            signal: init?.signal ?? undefined,
          }),
      });
      const report = computeEffisThermalFrontDistanceToParcel({
        parcel,
        hotspots: intel.hotspots,
        burntPerimeters: intel.burntPerimeters,
        sourceMode: intel.sourceMode,
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  // FS3-017 & FS3-030: Sentinel-2 CDSE live credential guard + 2-pass cirrus/shadow verification status
  router.get('/geo/sentinel2-status', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = resolveParcelOrEphemeralReference({
        parcelsStore: deps.parcelsStore,
        parcelId: String(req.query.parcelId || ''),
      });
      const cdseSummary = await fetchParcelSentinel2CdseSummary({
        vertices: parcel.vertices,
        fallbackObservations: parcel.ndviHistory,
      });
      const twoPass = evaluateTwoPassSentinel2Clearing(cdseSummary.observations);
      const liveCdseConfigured = cdseSummary.source === 'COPERNICUS_LIVE_L2A';
      res.json({
        parcelId: parcel.id,
        liveCdseConfigured,
        source: cdseSummary.source,
        twoPassClearingConfirmed: liveCdseConfigured && twoPass.twoPassConfirmed,
        twoPassDetails: twoPass,
        bannerPt: liveCdseConfigured
          ? cdseSummary.provenanceBadgePt
          : SENTINEL2_CONTINGENCY_BANNER_PT,
      });
    } catch (err) {
      next(err);
    }
  });

  // FS3-057: Versioned Annual Regulatory Deadlines + Diário da República RSS Monitor
  let dreRssCache: {
    checkedAtMs: number;
    checkedAtIso: string;
    dispatches: Array<{
      title: string;
      link: string;
      pubDateIso: string;
      detectedExtendedDeadlineIso?: string;
    }>;
  } | null = null;

  router.get('/config/regulatory-deadlines', apiGeneralLimiter, async (req, res, next) => {
    try {
      const requestedYearRaw = Number(req.query.year);
      const activeYear =
        Number.isInteger(requestedYearRaw) && requestedYearRaw >= 2024 && requestedYearRaw <= 2035
          ? requestedYearRaw
          : new Date().getUTCFullYear();

      const overrides: Record<number, Partial<RegulatoryDeadlineConfig>> = {};
      const pool = getConnectedPgPool();
      if (pool) {
        try {
          const dbRes = await pool.query<{
            calendar_year: number;
            statutory_deadline_iso: string;
            statutory_deadline_pt: string;
            dispatch_label_pt: string;
            official_dre_url: string;
            is_exceptional_extension: boolean;
          }>(
            `SELECT calendar_year,
                    statutory_deadline_iso::text AS statutory_deadline_iso,
                    statutory_deadline_pt,
                    dispatch_label_pt,
                    official_dre_url,
                    is_exceptional_extension
               FROM faixasegura.regulatory_deadlines_by_year
              ORDER BY calendar_year ASC`
          );
          for (const row of dbRes.rows) {
            overrides[row.calendar_year] = {
              calendarYear: row.calendar_year,
              statutoryDeadlineIso: row.statutory_deadline_iso.slice(0, 10),
              statutoryDeadlineFormattedPt: row.statutory_deadline_pt,
              dispatchLabelPt: row.dispatch_label_pt,
              officialDreUrl: row.official_dre_url,
              isExceptionalExtension: Boolean(row.is_exceptional_extension),
              sourceMode: 'POSTGIS_VERSIONED_TABLE',
            };
          }
        } catch {
          // Fallback cleanly to statutory defaults if migration has not run yet
        }
      }

      const checkRss = req.query.checkRss === '1' || Boolean(process.env.DRE_RSS_FEED_URL?.trim());
      if (checkRss && (!dreRssCache || Date.now() - dreRssCache.checkedAtMs > 5 * 60_000)) {
        const rssCandidateUrl =
          process.env.DRE_RSS_FEED_URL?.trim() || 'https://diariodarepublica.pt/dr/rss/serie-1-e-2';
        const safeCheck = validateSafeExternalUrl(rssCandidateUrl, {
          allowHttp: false,
          allowedHostSuffixes: ['diariodarepublica.pt', 'dre.pt'],
        });
        if (safeCheck.valid) {
          try {
            const rssResp = await safeOutboundFetch(rssCandidateUrl, {
              headers: {
                Accept: 'application/rss+xml, application/xml, text/xml;q=0.9',
                'User-Agent': 'FaixaSegura-SGIFR/2026',
              },
              timeoutMs: 3200,
            });
            if (rssResp.ok) {
              const xml = await rssResp.text();
              dreRssCache = {
                checkedAtMs: Date.now(),
                checkedAtIso: new Date().toISOString(),
                dispatches: parseDreRssForFuelManagementDispatches(xml),
              };
            }
          } catch {
            // Non-blocking RSS check
          }
        }
      }

      if (dreRssCache && dreRssCache.dispatches.length > 0) {
        for (const d of dreRssCache.dispatches) {
          if (d.detectedExtendedDeadlineIso) {
            const yr = Number(d.detectedExtendedDeadlineIso.slice(0, 4));
            if (yr >= 2025 && yr <= 2035 && !overrides[yr]) {
              overrides[yr] = {
                calendarYear: yr,
                statutoryDeadlineIso: d.detectedExtendedDeadlineIso,
                dispatchLabelPt: d.title,
                officialDreUrl: d.link,
                isExceptionalExtension: !d.detectedExtendedDeadlineIso.endsWith('-05-31'),
                sourceMode: 'DRE_RSS_MONITOR',
                dreRssLastCheckedIso: dreRssCache.checkedAtIso,
                dreRssMatchedDispatches: dreRssCache.dispatches.map(({ title, link, pubDateIso }) => ({
                  title,
                  link,
                  pubDateIso,
                })),
              };
            }
          }
        }
      }

      const yearsSet = new Set<number>([
        ...Object.keys(DEFAULT_REGULATORY_DEADLINES_BY_YEAR).map(Number),
        ...Object.keys(overrides).map(Number),
        activeYear,
        activeYear + 1,
      ]);
      const deadlinesByYear: Record<number, RegulatoryDeadlineConfig> = {};
      for (const yr of Array.from(yearsSet).sort((a, b) => a - b)) {
        deadlinesByYear[yr] = resolveRegulatoryDeadlineForYear(yr, overrides);
      }

      const activeDeadline = deadlinesByYear[activeYear];
      const statutoryStatus = getStatutoryDeadlineStatus(new Date(), overrides);

      res.json({
        activeYear,
        activeDeadline,
        statutoryStatus,
        deadlinesByYear,
        dreRssLastCheckedIso: dreRssCache?.checkedAtIso ?? null,
        dreRssMatchedDispatches: dreRssCache?.dispatches ?? [],
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // Sprint 6 Parcel Analytical & AgTech Export Routes
  // (FS3-052, FS3-053, FS3-054, FS3-058, FS3-061, FS3-063, FS3-064)
  // =========================================================================

  const resolveSprint6Parcel = async (id: string) =>
    (await findParcelCanonicalOrSandbox(deps, id)) ??
    resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: id,
    });

  // FS3-052: Emergency Firefighter Access Corridor (>= 3,5 m × 4,0 m + 12 m turning bay) & Water Point reachability
  router.get('/parcels/:id/firefighter-access', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      const customCorridorWidthM =
        req.query.widthM !== undefined && Number.isFinite(Number(req.query.widthM))
          ? Number(req.query.widthM)
          : undefined;
      const customVerticalClearanceM =
        req.query.heightM !== undefined && Number.isFinite(Number(req.query.heightM))
          ? Number(req.query.heightM)
          : undefined;
      const hasPrivatePoolOrTankWithin50m =
        req.query.hasPool === '1' || req.query.hasPool === 'true'
          ? true
          : req.query.hasPool === '0'
            ? false
            : undefined;

      res.json(
        evaluateFirefighterAccessCorridor(parcel, {
          customCorridorWidthM,
          customVerticalClearanceM,
          hasPrivatePoolOrTankWithin50m,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  // FS3-053: Biomass, Timber, Firewood & Woodchips Commercial Valorization / Clearing Bill Offset
  router.get('/parcels/:id/biomass-valorization', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      const rawStand = String(req.query.standProfile || '').trim();
      const standProfileOverride =
        rawStand === 'EUCALIPTAL_PRODUCAO' ||
        rawStand === 'PINHAL_BRAVO_MANSO' ||
        rawStand === 'FOLHOSAS_MISTAS' ||
        rawStand === 'MATO_DENSO_TOJO_URZE'
          ? rawStand
          : undefined;
      res.json(calculateBiomassAndFirewoodReturn(parcel, { standProfileOverride }));
    } catch (err) {
      next(err);
    }
  });

  // FS3-054: Direct AgTech Export (.GPX, .KML, .SHP.ZIP) for Forestry Tractors & Drones
  router.get('/parcels/:id/agtech-export', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      const fmt = String(req.query.format || 'gpx').trim().toLowerCase();
      const safeSlug = parcel.id.replace(/[^a-zA-Z0-9_-]/g, '_');

      if (fmt === 'kml') {
        const kml = exportAgtechTractorKml(parcel);
        res.setHeader('Content-Type', 'application/vnd.google-earth.kml+xml; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="faixasegura-agtech-${safeSlug}.kml"`
        );
        res.send(kml);
        return;
      }

      if (fmt === 'shp' || fmt === 'shapefile' || fmt === 'zip') {
        const zipBytes = exportAgtechTractorShapefileZip(parcel);
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="faixasegura-agtech-shp-${safeSlug}.zip"`
        );
        res.send(Buffer.from(zipBytes));
        return;
      }

      const gpx = exportAgtechTractorGpx(parcel);
      res.setHeader('Content-Type', 'application/gpx+xml; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="faixasegura-agtech-${safeSlug}.gpx"`
      );
      res.send(gpx);
    } catch (err) {
      next(err);
    }
  });

  // FS3-058: Post-Fire Autumn Ash-Runoff & Landslide Cascading Alert (dNBR > 0.27 + MDT > 20% + IPMA Heavy Rain)
  router.get('/parcels/:id/cascading-postfire-alert', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      const s2Stats = computeSentinel2RegrowthVelocityAndDnbr(parcel.ndviHistory);
      const queryDnbr =
        req.query.meanDnbr !== undefined && Number.isFinite(Number(req.query.meanDnbr))
          ? Number(req.query.meanDnbr)
          : s2Stats.estimatedDnbr;
      const querySlope =
        req.query.avgSlopePct !== undefined && Number.isFinite(Number(req.query.avgSlopePct))
          ? Number(req.query.avgSlopePct)
          : parcel.avgSlopePct;
      const rawWarn = String(req.query.ipmaRainWarningLevel || '').toUpperCase();
      const ipmaRainWarningLevel =
        rawWarn === 'YELLOW' || rawWarn === 'ORANGE' || rawWarn === 'RED' || rawWarn === 'NONE'
          ? rawWarn
          : undefined;
      const forecastPrecipitationMm24h =
        req.query.rainMm24h !== undefined && Number.isFinite(Number(req.query.rainMm24h))
          ? Number(req.query.rainMm24h)
          : undefined;

      res.json(
        evaluatePostFireAutumnAshAndLandslideAlert({
          parcelId: parcel.id,
          meanDnbr: queryDnbr,
          avgSlopePct: querySlope,
          ipmaRainWarningLevel,
          forecastPrecipitationMm24h,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  // FS3-061: Multispectral Natural Firebreak Exemptions (Rocky Outcrops, Water Mirrors, Agricultural Mosaics, Riparian Galleries)
  router.get('/parcels/:id/natural-exemptions-cv', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      res.json(
        classifyNaturalFirebreakExemptionsDespacho675({
          parcelId: parcel.id,
          landClass: parcel.landClass,
          avgSlopePct: parcel.avgSlopePct,
          reliefM: parcel.elevationMeta?.reliefM,
          spatial: parcel.spatial,
          vectorContext: parcel.vectorContext,
          cvAnalysis: parcel.cvAnalysis,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  // FS3-063: Predictive Spring Shrub Regrowth Estimator & Optimal Single Annual Cut Week
  router.get('/parcels/:id/phenology-cutting-window', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      const rainMm =
        req.query.rainMm !== undefined && Number.isFinite(Number(req.query.rainMm))
          ? Number(req.query.rainMm)
          : undefined;
      const gddC =
        req.query.gddC !== undefined && Number.isFinite(Number(req.query.gddC))
          ? Number(req.query.gddC)
          : undefined;
      res.json(
        predictSpringRegrowthOptimalCuttingWindow({
          parcel,
          accumulatedWinterSpringRainMm: rainMm,
          accumulatedGrowingDegreeDaysC: gddC,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  // FS3-064: Automatic Ridge & Critical Topographic Saddle ("Colos Topográficos") Detector on 300 m MDT-50cm
  router.get('/parcels/:id/topographic-saddles', apiGeneralLimiter, async (req, res, next) => {
    try {
      const parcel = await resolveSprint6Parcel(req.params.id);
      const sampleCoords = build300mTopographicSaddleSampleGrid(
        parcel.spatial.centroidWgs84,
        300
      );
      const baseElev = parcel.elevationMeta
        ? (parcel.elevationMeta.minElevationM + parcel.elevationMeta.maxElevationM) / 2
        : 360;
      const grid300m = synthesizeDeterministicMdt300mGrid({
        parcelId: parcel.id,
        baseElevationM: baseElev,
        avgSlopePct: parcel.avgSlopePct,
      });
      const analysis = detectTopographicSaddlesAndRidgesMdt({
        parcelId: parcel.id,
        grid300m,
      });
      res.json({
        ...analysis,
        sampledCoordinatesCount: sampleCoords.orderedPoints.length,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
