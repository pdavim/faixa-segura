import express from 'express';
import { z } from 'zod';
import type {
  ActiveFireIncident,
  CvDetectionSensitivity,
  DailyPirForecast,
  LandClass,
  LatLon,
  ParcelOrthophotoCvAnalysis,
  ParcelRecord,
  ParcelVectorContext,
  SatelliteObservation,
} from '../../types/domain.ts';
import { FULL_PORTUGAL_MUNICIPALITIES as MUNICIPALITIES } from '../../data/municipalityCatalogLite.ts';
import { getParishesByMunicipality } from '../../data/portugalAdminCatalog.ts';
import { computeParcelFgc, haversineDistanceKm } from '../../lib/spatialEngine.ts';
import {
  computeSeasonalRegionalMeteoFallback,
  evaluateOperationalSemaphore,
} from '../../lib/pirRules.ts';
import { synthesizeDeterministicCadastreContext } from '../../lib/vectorContextIngestor.ts';
import {
  buildOrthophotoInferenceSpec,
  computeParcelCvRasterGrid,
  fuseCvDetectionsIntoVectorContext,
} from '../../lib/orthophotoCvPipeline.ts';
import {
  executeRemoteOrthophotoInference,
  probeOrthophotoServiceHealth,
  resolveConfiguredOrthophotoServiceUrl,
  resolveOrthophotoServiceEndpoints,
  type PixelCropRect,
} from '../services/orthophotoServerInference.ts';
import {
  buildDgtCadastreOgcUrl,
  detectOgcExceptionReportInBody,
  parseDgtCadastreFeatures,
} from '../../lib/externalGeoConnectors.ts';
import type { ServerIntegrationCapabilities } from '../../lib/serverInfraAndNotifications.ts';
import { validateSafeExternalUrl } from '../../lib/urlSafety.ts';
import {
  ParcelBodySchema,
  ParcelUpdateBodySchema,
  aiHeavyLimiter,
  enforceParcelMaxArea50Ha,
  mutationLimiter,
  requireAuthenticatedActor,
  resolveBearerActor,
  validateZodBody,
} from '../middlewares/security.ts';
import { getOrInitEd25519KeyPair } from '../services/cryptoSigningService.ts';
import { sharedApiSingleflight } from '../middlewares/singleflightAndCache.ts';
import {
  canActorAccessOrMutateParcel,
  evaluateParcelRevisionGuard,
  type AppStateStore,
  type PirCacheEntry,
} from '../state/appStateStore.ts';
import {
  fetchCopernicusSentinel2Observations,
  fetchIpmaRcmLevel,
  fetchLiveOpenMeteoSynopticForecast,
  fetchLiveParcelVectorContext,
  fetchRealParcelTerrainSlope,
  formatDayPt,
  type RealtimeOfficialHazardsHub,
} from '../services/hazardsAndGeoRuntime.ts';

const CollaboratorsBodySchema = z.object({
  sharedViewerEmails: z.array(z.string().email().max(140)).max(10).default([]),
  sharedViewerUids: z.array(z.string().min(2).max(128)).max(10).default([]),
});

export function createParcelsSpatialRouter(deps: {
  store: AppStateStore;
  hazardsHub: RealtimeOfficialHazardsHub;
}): express.Router {
  const router = express.Router();
  const { store, hazardsHub } = deps;

  router.get('/health', (_req, res) => {
    const integrations: ServerIntegrationCapabilities = {
      postgresConfigured: Boolean(process.env.DATABASE_URL?.trim()),
      postgresConnected: store.infraBridge.isPostgresConnected(),
      redisConfigured: Boolean(process.env.REDIS_URL?.trim()),
      redisConnected: store.infraBridge.isRedisConnected(),
      copernicusOAuthConfigured: Boolean(
        process.env.COPERNICUS_CLIENT_ID?.trim() && process.env.COPERNICUS_CLIENT_SECRET?.trim()
      ),
      eredesApiKeyConfigured: Boolean(process.env.EREDES_OPENDATA_API_KEY?.trim()),
      orthophotoCvMicroserviceConfigured: Boolean(resolveConfiguredOrthophotoServiceUrl()),
      ollamaApiKeyConfigured: Boolean(process.env.OLLAMA_API_KEY?.trim()),
      telegramBotConfigured: Boolean(
        process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_DEFAULT_CHAT_ID?.trim()
      ),
      webPushVapidReady: Boolean(store.webPushHub.getPublicKey()),
      vapidEnvConfigured: store.webPushHub.isEnvConfigured(),
      emailDispatchConfigured: Boolean(
        process.env.RESEND_API_KEY?.trim() || process.env.SMTP_WEBHOOK_URL?.trim()
      ),
    };
    res.json({
      status: 'ok',
      service: 'faixasegura',
      ts: new Date().toISOString(),
      integrations,
    });
  });

  // Canonical state snapshot (filters private parcels belonging to other accounts unless shared; isolated ?sandbox=demo per FS3-028)
  router.get('/state', async (req, res) => {
    const actor = await resolveBearerActor(req.headers.authorization);
    const sandboxDemo =
      String(req.query.sandbox || '').toLowerCase() === 'demo' ||
      String(req.query.demo || '') === '1';
    const excludeDemo =
      !sandboxDemo && (req.query.excludeDemo === '1' || req.query.excludeDemo === 'true');
    const signingKeys = getOrInitEd25519KeyPair();

    if (sandboxDemo) {
      const demoSlice = await store.getSandboxDemoSlice();
      res.json({
        sandboxDemo: true,
        municipalities: MUNICIPALITIES,
        parcels: demoSlice.parcels,
        certificates: demoSlice.certificates,
        neighborComplaints: [],
        providers: demoSlice.providers,
        quotes: demoSlice.quotes,
        ed25519PublicKeySpkiPem: signingKeys.publicKeySpkiPem,
        ed25519KeyId: signingKeys.keyId,
      });
      return;
    }

    const visibleParcels = store.parcelsStore.filter((parcel) => {
      if (excludeDemo && parcel.isDemoSeed) return false;
      return canActorAccessOrMutateParcel({ parcel, actor: actor ?? undefined, requireWrite: false });
    });

    res.json({
      sandboxDemo: false,
      municipalities: MUNICIPALITIES,
      parcels: visibleParcels,
      certificates: store.certificatesStore,
      neighborComplaints: store.neighborComplaintsStore,
      providers: store.providersStore,
      quotes: store.quotesStore,
      ed25519PublicKeySpkiPem: signingKeys.publicKeySpkiPem,
      ed25519KeyId: signingKeys.keyId,
    });
  });

  router.get('/parishes/:dico', (req, res) => {
    const rawDico = String(req.params.dico || '1111').trim().padStart(4, '0');
    const muni = MUNICIPALITIES.find((m) => m.dico === rawDico);
    if (!muni) {
      res.status(404).json({ error: 'Concelho DICO não encontrado.' });
      return;
    }
    const parishes = getParishesByMunicipality({
      dico: muni.dico,
      municipalityName: muni.name,
    });
    res.json({
      dico: muni.dico,
      municipality: muni.name,
      district: muni.district,
      count: parishes.length,
      parishes,
    });
  });

  router.get('/pir/:dico', async (req, res) => {
    const dico = String(req.params.dico || '1111').trim().padStart(4, '0');
    const muni = MUNICIPALITIES.find((m) => m.dico === dico) ?? MUNICIPALITIES[0];

    const qLat = Number(req.query.lat);
    const qLon = Number(req.query.lon);
    const hasValidCoords =
      Number.isFinite(qLat) &&
      qLat >= 32 &&
      qLat <= 43.5 &&
      Number.isFinite(qLon) &&
      qLon >= -32 &&
      qLon <= -5.5;
    const targetLat = hasValidCoords ? qLat : muni.defaultCenter.lat;
    const targetLon = hasValidCoords ? qLon : muni.defaultCenter.lon;

    const cacheKey = `${dico}:${targetLat.toFixed(2)},${targetLon.toFixed(2)}`;
    const cached = store.pirRedisCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({
        dico,
        municipality: muni.name,
        source: cached.source,
        hazardStatus: cached.hazardStatus,
        forecasts: cached.forecasts,
      });
      return;
    }

    const [liveD0, liveD1, liveD2, synoptic] = await Promise.all([
      fetchIpmaRcmLevel(0, dico),
      fetchIpmaRcmLevel(1, dico),
      fetchIpmaRcmLevel(2, dico),
      fetchLiveOpenMeteoSynopticForecast({ lat: targetLat, lon: targetLon, forecastDays: 4 }),
    ]);

    const d0 = formatDayPt(0);
    const d1 = formatDayPt(1);
    const d2 = formatDayPt(2);

    const fb0 = computeSeasonalRegionalMeteoFallback({
      month1to12: d0.month1to12,
      lat: targetLat,
      catalogSummerPir: muni.basePirToday,
      dayOffset: 0,
    });
    const fb1 = computeSeasonalRegionalMeteoFallback({
      month1to12: d1.month1to12,
      lat: targetLat,
      catalogSummerPir: muni.basePirTomorrow,
      dayOffset: 1,
    });
    const fb2 = computeSeasonalRegionalMeteoFallback({
      month1to12: d2.month1to12,
      lat: targetLat,
      catalogSummerPir: muni.basePirDay2,
      dayOffset: 2,
    });

    const p0 = liveD0 ?? fb0.pirLevel;
    const p1 = liveD1 ?? fb1.pirLevel;
    const p2 = liveD2 ?? fb2.pirLevel;

    const day0Meteo =
      synoptic?.daily.find((d) => d.isoDate === d0.isoDate) ?? synoptic?.daily[0];
    const day1Meteo =
      synoptic?.daily.find((d) => d.isoDate === d1.isoDate) ?? synoptic?.daily[1];
    const day2Meteo =
      synoptic?.daily.find((d) => d.isoDate === d2.isoDate) ?? synoptic?.daily[2];
    const curr = synoptic?.current;

    const rawMax0 = day0Meteo ? day0Meteo.tempMaxC : fb0.tempMaxC;
    const rawMin0 = day0Meteo ? day0Meteo.tempMinC : fb0.tempMinC;

    const forecasts: DailyPirForecast[] = [
      evaluateOperationalSemaphore({
        dateLabel: d0.label,
        isoDate: d0.isoDate,
        pirLevel: p0,
        tempMaxC: curr ? Math.max(rawMax0, curr.tempC) : rawMax0,
        tempMinC: curr ? Math.min(rawMin0, curr.tempC) : rawMin0,
        tempCurrentC: curr?.tempC,
        humidityMinPct:
          day0Meteo
            ? curr
              ? Math.min(day0Meteo.humidityMinPct, curr.humidityPct)
              : day0Meteo.humidityMinPct
            : fb0.humidityMinPct,
        humidityCurrentPct: curr?.humidityPct,
        windKmh: curr
          ? Math.round(curr.windKmh)
          : day0Meteo
            ? Math.round(day0Meteo.windMaxKmh)
            : fb0.windKmh,
        windCurrentKmh: curr?.windKmh,
        windMaxKmh:
          day0Meteo && curr
            ? Math.max(day0Meteo.windMaxKmh, curr.windKmh)
            : day0Meteo?.windMaxKmh,
        windDirectionDeg: curr?.windDirectionDeg ?? day0Meteo?.windDirectionDeg,
        windDirectionCardinalPt:
          curr?.windDirectionCardinalPt ?? day0Meteo?.windDirectionCardinalPt,
        precipitationMm: day0Meteo?.precipitationMm ?? curr?.precipitationMm,
        observedAtLocalTime: curr?.observedAtLocalTime,
        meteoLive: Boolean(curr || day0Meteo),
      }),
      evaluateOperationalSemaphore({
        dateLabel: d1.label,
        isoDate: d1.isoDate,
        pirLevel: p1,
        tempMaxC: day1Meteo ? day1Meteo.tempMaxC : fb1.tempMaxC,
        tempMinC: day1Meteo ? day1Meteo.tempMinC : fb1.tempMinC,
        humidityMinPct: day1Meteo ? day1Meteo.humidityMinPct : fb1.humidityMinPct,
        windKmh: day1Meteo ? Math.round(day1Meteo.windMaxKmh) : fb1.windKmh,
        windMaxKmh: day1Meteo?.windMaxKmh,
        windDirectionDeg: day1Meteo?.windDirectionDeg,
        windDirectionCardinalPt: day1Meteo?.windDirectionCardinalPt,
        precipitationMm: day1Meteo?.precipitationMm,
        meteoLive: Boolean(day1Meteo),
      }),
      evaluateOperationalSemaphore({
        dateLabel: d2.label,
        isoDate: d2.isoDate,
        pirLevel: p2,
        tempMaxC: day2Meteo ? day2Meteo.tempMaxC : fb2.tempMaxC,
        tempMinC: day2Meteo ? day2Meteo.tempMinC : fb2.tempMinC,
        humidityMinPct: day2Meteo ? day2Meteo.humidityMinPct : fb2.humidityMinPct,
        windKmh: day2Meteo ? Math.round(day2Meteo.windMaxKmh) : fb2.windKmh,
        windMaxKmh: day2Meteo?.windMaxKmh,
        windDirectionDeg: day2Meteo?.windDirectionDeg,
        windDirectionCardinalPt: day2Meteo?.windDirectionCardinalPt,
        precipitationMm: day2Meteo?.precipitationMm,
        meteoLive: Boolean(day2Meteo),
      }),
    ];

    const source: PirCacheEntry['source'] =
      liveD0 !== null && synoptic !== null
        ? 'IPMA RCM + Open-Meteo ECMWF/IFS'
        : liveD0 !== null
          ? 'IPMA Open Data (rcm)'
          : synoptic !== null
            ? 'Open-Meteo ECMWF/IFS (Contingência RCM)'
            : 'Cache Determinístico Regional IPMA';
    const hazardStatus: PirCacheEntry['hazardStatus'] =
      liveD0 !== null || synoptic !== null ? 'OFFICIAL_LIVE' : 'UNAVAILABLE_RETRY';

    store.pirRedisCache.set(cacheKey, {
      expiresAt: Date.now() + 15 * 60_000,
      forecasts,
      source,
      hazardStatus,
    });

    res.json({ dico, municipality: muni.name, source, hazardStatus, forecasts });
  });

  router.get('/fires/active', async (req, res) => {
    const refLat = Number(req.query.lat) || 38.798412;
    const refLon = Number(req.query.lon) || -9.462108;

    await hazardsHub.waitUntilReady(2800);
    const snapshot = hazardsHub.buildSnapshot('http');

    const incidents: ActiveFireIncident[] = snapshot.fires
      .map((f) => ({
        ...f,
        distanceKm: haversineDistanceKm({ lat: refLat, lon: refLon }, { lat: f.lat, lon: f.lon }),
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);

    res.json({
      within15KmCount: incidents.filter((i) => i.distanceKm <= 15).length,
      incidents,
      meta: snapshot.meta,
    });
  });

  router.get('/hazards/stream', async (req, res) => {
    await hazardsHub.waitUntilReady(2500);
    hazardsHub.registerSseClient(req, res);
  });

  router.get('/hazards/active', async (req, res) => {
    const refLat = Number(req.query.lat) || 38.798412;
    const refLon = Number(req.query.lon) || -9.462108;

    await hazardsHub.waitUntilReady(3200);
    const snapshot = hazardsHub.buildSnapshot('http');

    const firesWithDistance: ActiveFireIncident[] = snapshot.fires
      .map((f) => ({
        ...f,
        distanceKm: haversineDistanceKm({ lat: refLat, lon: refLon }, { lat: f.lat, lon: f.lon }),
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);

    res.json({
      updatedAtIso: snapshot.updatedAtIso,
      fires: firesWithDistance,
      storms: snapshot.storms,
      meta: snapshot.meta,
    });
  });

  router.post('/hazards/refresh', async (req, res) => {
    const refLat = Number(req.body?.lat ?? req.query.lat) || 38.798412;
    const refLon = Number(req.body?.lon ?? req.query.lon) || -9.462108;

    const snapshot = await hazardsHub.refreshUpstreamOnce();
    const firesWithDistance: ActiveFireIncident[] = snapshot.fires
      .map((f) => ({
        ...f,
        distanceKm: haversineDistanceKm({ lat: refLat, lon: refLon }, { lat: f.lat, lon: f.lon }),
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);

    res.json({
      updatedAtIso: snapshot.updatedAtIso,
      fires: firesWithDistance,
      storms: snapshot.storms,
      meta: snapshot.meta,
    });
  });

  router.post('/spatial/vector-context', async (req, res) => {
    const body = req.body as {
      parcelId?: string;
      vertices?: LatLon[];
      buildingCenter?: LatLon;
      landClass?: LandClass;
      hasEredesLine?: boolean;
      eredesType?: ParcelRecord['eredesType'];
      hasProtectedOaks?: boolean;
      existingContext?: ParcelVectorContext;
      resetUserEdits?: boolean;
      forceRefresh?: boolean;
      autoDetectFromOrthophoto?: boolean;
      cvSensitivity?: CvDetectionSensitivity;
    };

    const existing = body.parcelId
      ? store.parcelsStore.find((p) => p.id === body.parcelId)
      : undefined;
    const vertices =
      Array.isArray(body.vertices) && body.vertices.length >= 3
        ? body.vertices
        : existing?.vertices;

    if (!vertices || vertices.length < 3) {
      res.status(400).json({ error: 'Indique pelo menos 3 vértices geográficos para analisar o contexto vetorial.' });
      return;
    }

    const landClass: LandClass = body.landClass ?? existing?.landClass ?? 'FOREST_SCRUB';
    const hasEredesInput =
      body.hasEredesLine !== undefined
        ? Boolean(body.hasEredesLine)
        : (existing?.hasEredesLine ?? false);
    const eredesTypeInput =
      body.eredesType ??
      existing?.eredesType ??
      (hasEredesInput ? 'MT 15kV (Faixa 7m)' : 'Sem linha aérea');
    const hasProtectedOaks =
      body.hasProtectedOaks !== undefined
        ? Boolean(body.hasProtectedOaks)
        : (existing?.hasProtectedOaks ?? false);

    const preservedContext = body.resetUserEdits
      ? undefined
      : (body.existingContext ?? existing?.vectorContext);

    let vectorContext = await fetchLiveParcelVectorContext(store, {
      vertices,
      buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
      hasEredesLine: hasEredesInput,
      eredesType: eredesTypeInput,
      hasProtectedOaks,
      existingContext: preservedContext,
      forceRefresh: Boolean(body.forceRefresh),
      timeoutMs: 5200,
    });

    const detectedPowerEasement = vectorContext.easements.some(
      (e) => e.category === 'EREDES_MT_AT' || e.category === 'REN_MAT'
    );
    const effectiveHasEredes = hasEredesInput || detectedPowerEasement;
    const effectiveEredesType: ParcelRecord['eredesType'] = effectiveHasEredes
      ? eredesTypeInput !== 'Sem linha aérea'
        ? eredesTypeInput
        : 'MT 15kV (Faixa 7m)'
      : 'Sem linha aérea';

    let spatial = computeParcelFgc({
      vertices,
      buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
      landClass,
      hasEredesLine: effectiveHasEredes,
      eredesType: effectiveEredesType,
      vectorContext,
    });

    let cvAnalysisOut: ParcelOrthophotoCvAnalysis | undefined;
    if (body.autoDetectFromOrthophoto) {
      try {
        const cvRes = await executeRemoteOrthophotoInference({
          parcelVertices: vertices,
          landClass,
          spatial,
          vectorContext,
          cvSensitivity: body.cvSensitivity ?? 'BALANCED',
        });
        const hasRealDetections =
          cvRes.cvAnalysis.engineMode !== 'OFFLINE_SYNTHETIC_CV' &&
          (cvRes.cvAnalysis.detectedRoofs.length > 0 ||
            (cvRes.cvAnalysis.detectedPools?.length ?? 0) > 0 ||
            (cvRes.cvAnalysis.detectedRoads?.length ?? 0) > 0);
        if (hasRealDetections) {
          const fused = fuseCvDetectionsIntoVectorContext({
            existingContext: vectorContext,
            cvAnalysis: cvRes.cvAnalysis,
            parcelVertices: vertices,
          });
          vectorContext = fused.vectorContext;
          spatial = computeParcelFgc({
            vertices,
            buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
            landClass,
            hasEredesLine: effectiveHasEredes,
            eredesType: effectiveEredesType,
            vectorContext,
          });
          cvAnalysisOut = {
            ...cvRes.cvAnalysis,
            unmappedRoofsCount: 0,
            fusedIntoVectorContext: true,
            detectedRoofs: cvRes.cvAnalysis.detectedRoofs.map((r) => ({
              ...r,
              isUnmappedInOsm: false,
            })),
          };
        }
      } catch {
        // Non-blocking: return vectorContext from OSM/cadastre as-is
      }
    }

    if (existing) {
      const idx = store.parcelsStore.findIndex((p) => p.id === existing.id);
      if (idx !== -1) {
        store.parcelsStore[idx] = {
          ...store.parcelsStore[idx],
          hasEredesLine: effectiveHasEredes,
          eredesType: effectiveEredesType,
          vectorContext,
          spatial,
          ...(cvAnalysisOut ? { cvAnalysis: cvAnalysisOut } : {}),
        };
      }
    }

    res.json({
      vectorContext,
      spatial,
      ...(cvAnalysisOut ? { cvAnalysis: cvAnalysisOut } : {}),
      hasDetectedPowerEasement: detectedPowerEasement,
      effectiveHasEredes,
      effectiveEredesType,
    });
  });

  router.get('/spatial/orthophoto-cv/spec', (_req, res) => {
    const profile =
      process.env.ORTHOPHOTO_ONNX_PROFILE?.trim() || 'yolo11s-seg+segformer-b2-dgt25cm';
    const resolvedUrl = resolveConfiguredOrthophotoServiceUrl();
    const endpoints = resolvedUrl ? resolveOrthophotoServiceEndpoints(resolvedUrl) : null;
    res.json({
      ...buildOrthophotoInferenceSpec(profile),
      externalMicroserviceConfigured: Boolean(resolvedUrl),
      remoteProtocol: endpoints?.preferredProtocol ?? null,
    });
  });

  router.get('/spatial/orthophoto-cv/health', async (req, res) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const health = await probeOrthophotoServiceHealth({ forceRefresh });
    res.json({
      reachable: health.reachable,
      configured: health.configured,
      status: health.status,
      workers: health.workers,
      workersWarmed: health.workersWarmed,
      executionMode: health.executionMode,
      buildingModelSource: health.buildingModelSource,
      latencyMs: health.latencyMs,
      checkedAtIso: health.checkedAtIso,
      errorMessage: health.errorMessage,
    });
  });

  const handleOrthophotoCvInferenceRequest = async (
    req: express.Request,
    res: express.Response
  ) => {
    const isRawBinary = Buffer.isBuffer(req.body);
    const body = (isRawBinary ? {} : req.body ?? {}) as {
      parcelId?: string;
      vertices?: LatLon[];
      buildingCenter?: LatLon;
      landClass?: LandClass;
      hasEredesLine?: boolean;
      eredesType?: ParcelRecord['eredesType'];
      vectorContext?: ParcelVectorContext;
      croppedImageBase64?: string;
      imageBase64?: string;
      bboxWgs84?: [number, number, number, number];
      cropRect?: PixelCropRect;
      cvSensitivity?: CvDetectionSensitivity;
      fuseIntoBoolean?: boolean;
      forceRefresh?: boolean;
    };

    const parcelId =
      body.parcelId ?? (typeof req.query.parcelId === 'string' ? req.query.parcelId : undefined);
    const existing = parcelId ? store.parcelsStore.find((p) => p.id === parcelId) : undefined;
    const vertices =
      Array.isArray(body.vertices) && body.vertices.length >= 3
        ? body.vertices
        : (existing?.vertices ?? []);

    if (vertices.length < 3) {
      res.status(400).json({
        error: 'Indique pelo menos 3 vértices geográficos ou um parcelId válido para analisar a ortofoto.',
      });
      return;
    }

    let queryBbox: [number, number, number, number] | undefined = body.bboxWgs84;
    if (!queryBbox && typeof req.query.bboxWgs84 === 'string') {
      const parts = req.query.bboxWgs84.split(',').map((n) => Number(n.trim()));
      if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
        queryBbox = [parts[0], parts[1], parts[2], parts[3]];
      }
    }

    const croppedImageBase64 = body.croppedImageBase64 ?? body.imageBase64;
    const rawImageBuffer =
      isRawBinary && (req.body as Buffer).length > 0 ? (req.body as Buffer) : undefined;
    const hasCustomCropInput = Boolean(
      rawImageBuffer || (croppedImageBase64 && croppedImageBase64.trim()) || body.cropRect || queryBbox
    );

    const landClass = body.landClass ?? existing?.landClass ?? 'FOREST_SCRUB';
    const cvSensitivity: CvDetectionSensitivity =
      body.cvSensitivity === 'HIGH_RECALL' || body.cvSensitivity === 'STRICT'
        ? body.cvSensitivity
        : 'BALANCED';
    const hasEredesLine =
      body.hasEredesLine !== undefined
        ? Boolean(body.hasEredesLine)
        : (existing?.hasEredesLine ?? false);
    const eredesType: ParcelRecord['eredesType'] = hasEredesLine
      ? (body.eredesType ?? existing?.eredesType ?? 'MT 15kV (Faixa 7m)')
      : 'Sem linha aérea';

    let vectorContext = body.vectorContext ?? existing?.vectorContext;
    if (!hasCustomCropInput && (!vectorContext || vectorContext.sourceMode === 'SYNTHESIZED_CADASTRE')) {
      try {
        vectorContext = await fetchLiveParcelVectorContext(store, {
          vertices,
          buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
          hasEredesLine,
          eredesType,
          hasProtectedOaks: existing?.hasProtectedOaks ?? false,
          existingContext: vectorContext,
          timeoutMs: 3600,
        });
      } catch {
        // Non-blocking fallback below
      }
    }
    if (!vectorContext) {
      vectorContext = synthesizeDeterministicCadastreContext({
        parcelVertices: vertices,
        buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
        hasEredesLine,
        eredesType,
      });
    }

    let spatial = computeParcelFgc({
      vertices,
      buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
      landClass,
      hasEredesLine,
      eredesType,
      vectorContext,
    });

    const gridForKey = computeParcelCvRasterGrid(vertices, 45, 640);
    const cacheKey = `${gridForKey.bboxWgs84.join(',')}:${landClass}:${cvSensitivity}:${vectorContext.buildings.length}`;
    const modelProfile =
      process.env.ORTHOPHOTO_ONNX_PROFILE?.trim() || 'yolo11s-seg+segformer-b2-dgt25cm';

    let cvAnalysis: ParcelOrthophotoCvAnalysis | null = null;
    let inferenceTelemetry: Awaited<
      ReturnType<typeof executeRemoteOrthophotoInference>
    >['telemetry'] | null = null;

    const cachedCv =
      !body.forceRefresh && !hasCustomCropInput ? store.orthophotoCvCache.get(cacheKey) : undefined;
    if (cachedCv && cachedCv.expiresAt > Date.now() && !body.fuseIntoBoolean) {
      cvAnalysis = cachedCv.analysis;
    }

    if (!cvAnalysis) {
      try {
        const result = await executeRemoteOrthophotoInference({
          parcelVertices: vertices,
          landClass,
          spatial,
          vectorContext,
          croppedImageBase64,
          rawImageBuffer,
          bboxWgs84: queryBbox,
          cropRect: body.cropRect,
          modelProfile,
          cvSensitivity,
        });
        cvAnalysis = result.cvAnalysis;
        inferenceTelemetry = result.telemetry;

        if (!hasCustomCropInput) {
          store.orthophotoCvCache.set(cacheKey, {
            expiresAt: Date.now() + 10 * 60_000,
            analysis: cvAnalysis,
          });
        }
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Falha ao processar o recorte da ortofoto no serviço de inferência.',
        });
        return;
      }
    }

    let addedBuildingsCount = 0;
    const fuseFlag =
      Boolean(body.fuseIntoBoolean) ||
      req.query.fuseIntoBoolean === '1' ||
      req.query.fuseIntoBoolean === 'true';

    if (fuseFlag) {
      const fused = fuseCvDetectionsIntoVectorContext({
        existingContext: vectorContext,
        cvAnalysis,
        parcelVertices: vertices,
      });
      vectorContext = fused.vectorContext;
      addedBuildingsCount = fused.addedBuildingsCount;
      spatial = computeParcelFgc({
        vertices,
        buildingCenter: body.buildingCenter ?? existing?.buildingCenter,
        landClass,
        hasEredesLine,
        eredesType,
        vectorContext,
      });
      const updatedSummary = cvAnalysis.zoneCompliance.auditSummaryPt.replace(
        /\s*·\s*\d+\s*(casa\(s\)\/)?anexo\(s\)(\/edifício\(s\))?\s*omisso\(s\)\s*no\s*OSM/i,
        addedBuildingsCount > 0 ? ` · ${addedBuildingsCount} casa(s)/anexo(s) CV fundido(s) nas faixas` : ''
      );
      cvAnalysis = {
        ...cvAnalysis,
        unmappedRoofsCount: 0,
        fusedIntoVectorContext: true,
        detectedRoofs: cvAnalysis.detectedRoofs.map((r) => ({
          ...r,
          isUnmappedInOsm: false,
        })),
        zoneCompliance: {
          ...cvAnalysis.zoneCompliance,
          auditSummaryPt: updatedSummary,
        },
      };
    }

    let updatedParcel: ParcelRecord | undefined;
    if (existing) {
      const idx = store.parcelsStore.findIndex((p) => p.id === existing.id);
      if (idx !== -1) {
        updatedParcel = {
          ...store.parcelsStore[idx],
          vectorContext,
          cvAnalysis,
          spatial,
        };
        store.parcelsStore[idx] = updatedParcel;
        void store.infraBridge.persistParcelPostgis(updatedParcel);
      }
    }

    res.json({
      cvAnalysis,
      vectorContext,
      spatial,
      addedBuildingsCount,
      parcel: updatedParcel,
      telemetry: inferenceTelemetry,
    });
  };

  router.post('/spatial/orthophoto-cv', aiHeavyLimiter, handleOrthophotoCvInferenceRequest);
  router.post(
    '/spatial/orthophoto-cv/crop',
    aiHeavyLimiter,
    express.raw({
      type: ['image/png', 'image/jpeg', 'application/octet-stream'],
      limit: '6mb',
    }),
    handleOrthophotoCvInferenceRequest
  );

  router.post('/spatial/official-cadastre', async (req, res) => {
    const body = req.body as {
      targetPoint?: LatLon;
      searchHalfSpanM?: number;
    };
    const pt = body.targetPoint;
    if (!pt || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) {
      res.status(400).json({ error: 'Indique coordenadas válidas (lat/lon) para consultar o cadastro oficial DGT.' });
      return;
    }

    const rawDgtCadastreBase = process.env.DGT_CADASTRE_OGC_URL?.trim();
    const safeDgtBase =
      rawDgtCadastreBase && validateSafeExternalUrl(rawDgtCadastreBase, { allowHttp: false }).valid
        ? rawDgtCadastreBase
        : undefined;
    const url = buildDgtCadastreOgcUrl({
      baseUrl: safeDgtBase,
      targetPoint: pt,
      searchHalfSpanM: body.searchHalfSpanM ?? 140,
      limit: 15,
    });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5200);
    try {
      const resp = await fetch(url, {
        headers: { Accept: 'application/geo+json,application/json', 'User-Agent': 'FaixaSegura-SGIFR/2.0' },
        signal: ctrl.signal,
      });
      if (resp.ok) {
        const rawText = await resp.text();
        const ogcErr = detectOgcExceptionReportInBody(rawText);
        if (!ogcErr.isOgcException) {
          const rawJson = JSON.parse(rawText);
          const match = parseDgtCadastreFeatures(rawJson, pt);
          if (match) {
            res.json({ found: true, match });
            return;
          }
        }
      }
      res.json({
        found: false,
        match: null,
        fallbackNotePt:
          'Sem geometria aberta publicada pela DGT/BUPi neste ponto exato (concelho fora do Cadastro Predial aberto ou RGG reservado). Desenhe o polígono ou cole a Caderneta Predial.',
      });
    } catch {
      res.json({
        found: false,
        match: null,
        fallbackNotePt:
          'Serviço OGC da DGT temporariamente indisponível — utilize Desenhar Lote ou importação de Caderneta AT.',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  router.post('/spatial/elevation-slope', async (req, res) => {
    const body = req.body as {
      parcelId?: string;
      vertices?: LatLon[];
    };
    const existing = body.parcelId ? store.parcelsStore.find((p) => p.id === body.parcelId) : undefined;
    const vertices =
      Array.isArray(body.vertices) && body.vertices.length >= 3
        ? body.vertices
        : (existing?.vertices ?? []);

    if (vertices.length < 3) {
      res.status(400).json({ error: 'Indique pelo menos 3 vértices para calcular o declive altimétrico MDT.' });
      return;
    }

    const slopeData = await fetchRealParcelTerrainSlope(store, {
      vertices,
      centroid: existing?.spatial.centroidWgs84,
      timeoutMs: 4200,
    });

    const resolvedSlope = slopeData?.avgSlopePct ?? existing?.avgSlopePct ?? 12.5;
    const resolvedMeta: NonNullable<ParcelRecord['elevationMeta']> =
      slopeData?.elevationMeta ?? {
        minElevationM: 112,
        maxElevationM: 126,
        reliefM: 14,
        aspectLabelPt: 'Exposição Sudoeste',
        sourceLabel: 'Modelo Altimétrico Regional EPSG:3763 (Contingência Local)',
        sampledPointsCount: vertices.length,
      };

    if (existing) {
      const idx = store.parcelsStore.findIndex((p) => p.id === existing.id);
      if (idx !== -1) {
        store.parcelsStore[idx] = {
          ...store.parcelsStore[idx],
          avgSlopePct: resolvedSlope,
          elevationMeta: resolvedMeta,
        };
        void store.infraBridge.persistParcelPostgis(store.parcelsStore[idx]);
      }
    }

    res.json({
      avgSlopePct: resolvedSlope,
      elevationMeta: resolvedMeta,
    });
  });

  router.post('/satellite/sentinel2', async (req, res) => {
    const body = req.body as {
      parcelId?: string;
      vertices?: LatLon[];
      centroid?: LatLon;
      landClass?: LandClass;
      existingHistory?: SatelliteObservation[];
      forceRefresh?: boolean;
    };

    const existing = body.parcelId ? store.parcelsStore.find((p) => p.id === body.parcelId) : undefined;
    const vertices =
      Array.isArray(body.vertices) && body.vertices.length >= 3
        ? body.vertices
        : (existing?.vertices ?? []);
    const centroid =
      body.centroid ??
      existing?.spatial.centroidWgs84 ??
      (vertices.length > 0
        ? {
            lat: vertices.reduce((s, v) => s + v.lat, 0) / vertices.length,
            lon: vertices.reduce((s, v) => s + v.lon, 0) / vertices.length,
          }
        : { lat: 38.7984, lon: -9.4621 });
    const landClass = body.landClass ?? existing?.landClass ?? 'FOREST_SCRUB';

    const result = await fetchCopernicusSentinel2Observations(store, {
      vertices,
      centroid,
      landClass,
      existingHistory: body.existingHistory ?? existing?.ndviHistory,
      forceRefresh: Boolean(body.forceRefresh),
    });

    if (existing) {
      const idx = store.parcelsStore.findIndex((p) => p.id === existing.id);
      if (idx !== -1) {
        store.parcelsStore[idx] = {
          ...store.parcelsStore[idx],
          ndviHistory: result.observations,
          satelliteSourceLabel: result.sourceLabel,
        };
        void store.infraBridge.persistParcelPostgis(store.parcelsStore[idx]);
      }
    }

    res.json(result);
  });

  router.post(
    '/parcels',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(ParcelBodySchema),
    enforceParcelMaxArea50Ha,
    async (req, res, next) => {
      try {
        const body = req.body as Partial<ParcelRecord> & { dico?: string; forceOverwrite?: boolean };
        if (!body.label || !Array.isArray(body.vertices) || body.vertices.length < 3) {
          res.status(400).json({ error: 'Indique uma designação e pelo menos 3 vértices geográficos para o lote.' });
          return;
        }

      const muni = MUNICIPALITIES.find((m) => m.dico === body.dico) ?? MUNICIPALITIES[0];
      const landClass = body.landClass ?? 'FOREST_SCRUB';
      const hasEredesInput = Boolean(body.hasEredesLine);
      const eredesTypeInput: ParcelRecord['eredesType'] = hasEredesInput
        ? body.eredesType && body.eredesType !== 'Sem linha aérea'
          ? body.eredesType
          : 'MT 15kV (Faixa 7m)'
        : 'Sem linha aérea';

      const requestedId =
        typeof body.id === 'string' && /^[a-zA-Z0-9_-]{2,128}$/.test(body.id)
          ? body.id
          : `parcel-${Date.now()}`;

      const existingMatch = store.parcelsStore.find((p) => p.id === requestedId);
      if (existingMatch && !canActorAccessOrMutateParcel({ parcel: existingMatch, actor: req.actor, requireWrite: true })) {
        res.status(403).json({ error: 'Sem permissão para alterar um terreno de outro titular.' });
        return;
      }

      const revCheck = evaluateParcelRevisionGuard({
        existing: existingMatch,
        incomingClientRevision: body.clientRevision,
        forceOverwrite: body.forceOverwrite,
      });
      if (revCheck.conflict) {
        res.status(409).json({
          error: 'Conflito de revisão detetado: o polígono foi atualizado noutro dispositivo.',
          code: 'PARCEL_REVISION_CONFLICT',
          serverRevision: revCheck.serverRevision,
          serverParcel: existingMatch,
        });
        return;
      }

      const vectorContext =
        body.vectorContext ??
        (await fetchLiveParcelVectorContext(store, {
          vertices: body.vertices,
          buildingCenter: body.buildingCenter ?? existingMatch?.buildingCenter,
          hasEredesLine: hasEredesInput,
          eredesType: eredesTypeInput,
          hasProtectedOaks: Boolean(body.hasProtectedOaks),
          timeoutMs: 3200,
        }));

      const detectedPower = vectorContext.easements.some(
        (e) => e.category === 'EREDES_MT_AT' || e.category === 'REN_MAT'
      );
      const hasEredesLine = hasEredesInput || detectedPower;
      const eredesType: ParcelRecord['eredesType'] = hasEredesLine
        ? eredesTypeInput !== 'Sem linha aérea'
          ? eredesTypeInput
          : 'MT 15kV (Faixa 7m)'
        : 'Sem linha aérea';

      let effectiveVectorContext = vectorContext;
      let spatial = computeParcelFgc({
        vertices: body.vertices,
        buildingCenter: body.buildingCenter ?? existingMatch?.buildingCenter,
        landClass,
        hasEredesLine,
        eredesType,
        vectorContext: effectiveVectorContext,
      });

      let resolvedCvAnalysis = body.cvAnalysis ?? existingMatch?.cvAnalysis;
      if (!resolvedCvAnalysis && !body.vectorContext) {
        try {
          const cvRes = await executeRemoteOrthophotoInference({
            parcelVertices: body.vertices,
            landClass,
            spatial,
            vectorContext: effectiveVectorContext,
            cvSensitivity: 'BALANCED',
            timeoutMs: 3600,
          });
          if (cvRes.cvAnalysis.engineMode !== 'OFFLINE_SYNTHETIC_CV') {
            const fused = fuseCvDetectionsIntoVectorContext({
              existingContext: effectiveVectorContext,
              cvAnalysis: cvRes.cvAnalysis,
              parcelVertices: body.vertices,
            });
            effectiveVectorContext = fused.vectorContext;
            spatial = computeParcelFgc({
              vertices: body.vertices,
              buildingCenter: body.buildingCenter ?? existingMatch?.buildingCenter,
              landClass,
              hasEredesLine,
              eredesType,
              vectorContext: effectiveVectorContext,
            });
            resolvedCvAnalysis = {
              ...cvRes.cvAnalysis,
              unmappedRoofsCount: 0,
              fusedIntoVectorContext: true,
              detectedRoofs: cvRes.cvAnalysis.detectedRoofs.map((r) => ({
                ...r,
                isUnmappedInOsm: false,
              })),
            };
          }
        } catch {
          // Non-blocking fallback when offline or imagery service times out
        }
      }

      const cleanUserNotes =
        typeof body.userNotes === 'string'
          ? body.userNotes.trim().slice(0, 2000)
          : (existingMatch?.userNotes ?? '');

      let computedSlopePct =
        body.avgSlopePct !== undefined ? Number(body.avgSlopePct) : existingMatch?.avgSlopePct;
      let resolvedElevationMeta = body.elevationMeta ?? existingMatch?.elevationMeta;
      if (computedSlopePct === undefined || Number.isNaN(computedSlopePct)) {
        const liveSlope = await fetchRealParcelTerrainSlope(store, {
          vertices: body.vertices,
          centroid: spatial.centroidWgs84,
          timeoutMs: 2800,
        });
        computedSlopePct = liveSlope?.avgSlopePct ?? 12.5;
        resolvedElevationMeta = liveSlope?.elevationMeta ?? resolvedElevationMeta;
      }

      const newParcel: ParcelRecord = {
        id: requestedId,
        label: body.label.trim(),
        parish: body.parish?.trim() || existingMatch?.parish || muni.name,
        municipality: muni.name,
        district: body.district?.trim() || muni.district,
        dico: muni.dico,
        dicofre: muni.dicofreDefault,
        matrixArticle: body.matrixArticle?.trim() || 'Rústico — Art.º 204, Secção D',
        bupiRggId: body.bupiRggId?.trim() || `RGG-${Math.floor(100000 + Math.random() * 899999)}`,
        landClass,
        avgSlopePct: computedSlopePct,
        elevationMeta: resolvedElevationMeta,
        hasPavedAccess: true,
        roadFrontageM: 24,
        hazardLevel: 4,
        hazardStatus: body.hazardStatus ?? existingMatch?.hazardStatus ?? 'OFFICIAL_LIVE',
        isPriorityParish: muni.isPriorityParishDefault,
        hasProtectedOaks: Boolean(body.hasProtectedOaks),
        protectedOakNotes: body.hasProtectedOaks
          ? 'Exemplares de Sobreiro/Azinheira assinalados — corte interdito sem autorização ICNF (DL 169/2001).'
          : 'Sem quercíneas protegidas assinaladas no polígono.',
        userNotes: cleanUserNotes,
        vertices: body.vertices,
        buildingCenter: body.buildingCenter ?? existingMatch?.buildingCenter ?? spatial.centroidWgs84,
        hasEredesLine,
        eredesType,
        ndviHistory:
          Array.isArray(body.ndviHistory) && body.ndviHistory.length > 0
            ? body.ndviHistory
            : existingMatch?.ndviHistory ?? [
                { date: '2026-03-15', ndvi: 0.43, ndmi: 0.28, cloudCoverPct: 7 },
                { date: '2026-04-02', ndvi: 0.51, ndmi: 0.23, cloudCoverPct: 10 },
                { date: '2026-04-18', ndvi: 0.57, ndmi: 0.19, cloudCoverPct: 6 },
                { date: '2026-05-04', ndvi: 0.63, ndmi: 0.15, cloudCoverPct: 8 },
              ],
        satelliteSourceLabel: body.satelliteSourceLabel ?? existingMatch?.satelliteSourceLabel,
        neighborInfo: existingMatch?.neighborInfo ?? {
          bupiRef: 'Confrontação Poente (Titular a apurar pela Câmara)',
          vegetationDescription: 'Mato contínuo e silvado junto à estrema poente',
          shrubHeightM: 1.75,
          dominantSpecies: 'Pinheiro-bravo, Eucalipto e Silvado',
          ndvi: 0.71,
        },
        ownerUid: existingMatch?.ownerUid ?? req.actor?.uid,
        sharedViewerUids: Array.isArray(body.sharedViewerUids)
          ? body.sharedViewerUids.slice(0, 10)
          : existingMatch?.sharedViewerUids,
        sharedViewerEmails: Array.isArray(body.sharedViewerEmails)
          ? body.sharedViewerEmails.slice(0, 10)
          : existingMatch?.sharedViewerEmails,
        isDemoSeed: false,
        dirtyOffline: false,
        clientRevision: Math.max((existingMatch?.clientRevision ?? 0) + 1, (body.clientRevision ?? 0) + 1),
        updatedAtIso: new Date().toISOString(),
        customZoneLabels: body.customZoneLabels ?? existingMatch?.customZoneLabels,
        showMapLabels: body.showMapLabels ?? existingMatch?.showMapLabels,
        vectorContext: effectiveVectorContext,
        cvAnalysis: resolvedCvAnalysis,
        spatial,
      };

        const wasExisting = store.parcelsStore.some((p) => p.id === requestedId);
        await store.repos.parcels.upsertParcelTransactional(newParcel);
        void store.infraBridge.persistParcelPostgis(newParcel).catch(() => {});
        void sharedApiSingleflight.invalidateByPrefix('resolve-point:');
        void sharedApiSingleflight.invalidateByPrefix(`muni-overview:${newParcel.dico}:`);

        res.status(wasExisting ? 200 : 201).json(newParcel);
      } catch (err) {
        next(err);
      }
    }
  );

  router.put(
    '/parcels/:id',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(ParcelUpdateBodySchema),
    enforceParcelMaxArea50Ha,
    async (req, res, next) => {
      try {
        const targetId = req.params.id;
        const idx = store.parcelsStore.findIndex((p) => p.id === targetId);
        if (idx === -1) {
          res.status(404).json({ error: 'Terreno não encontrado no servidor.' });
          return;
        }
      const existing = store.parcelsStore[idx];
      if (!canActorAccessOrMutateParcel({ parcel: existing, actor: req.actor, requireWrite: true })) {
        res.status(403).json({ error: 'Sem permissão para editar este terreno.' });
        return;
      }

      const body = req.body as Partial<ParcelRecord> & { dico?: string; forceOverwrite?: boolean };
      const revCheck = evaluateParcelRevisionGuard({
        existing,
        incomingClientRevision: body.clientRevision,
        forceOverwrite: body.forceOverwrite,
      });
      if (revCheck.conflict) {
        res.status(409).json({
          error: 'Conflito de revisão detetado: o polígono foi atualizado noutro dispositivo.',
          code: 'PARCEL_REVISION_CONFLICT',
          serverRevision: revCheck.serverRevision,
          serverParcel: existing,
        });
        return;
      }

      const muni = MUNICIPALITIES.find((m) => m.dico === (body.dico ?? existing.dico)) ?? MUNICIPALITIES[0];
      const vertices =
        Array.isArray(body.vertices) && body.vertices.length >= 3
          ? body.vertices
          : existing.vertices;
      const verticesChanged = vertices !== existing.vertices;
      const landClass = body.landClass ?? existing.landClass;
      const hasEredesLine =
        body.hasEredesLine !== undefined ? Boolean(body.hasEredesLine) : existing.hasEredesLine;
      const eredesType: ParcelRecord['eredesType'] = hasEredesLine
        ? existing.eredesType !== 'Sem linha aérea'
          ? existing.eredesType
          : 'MT 15kV (Faixa 7m)'
        : 'Sem linha aérea';
      const hasProtectedOaks =
        body.hasProtectedOaks !== undefined ? Boolean(body.hasProtectedOaks) : existing.hasProtectedOaks;

      const vectorContext =
        body.vectorContext ??
        (verticesChanged
          ? await fetchLiveParcelVectorContext(store, {
              vertices,
              hasEredesLine,
              eredesType,
              hasProtectedOaks,
              timeoutMs: 3200,
            })
          : existing.vectorContext);

      const spatial = computeParcelFgc({
        vertices,
        buildingCenter: verticesChanged ? undefined : existing.buildingCenter,
        landClass,
        hasEredesLine,
        eredesType,
        vectorContext,
      });

      const updated: ParcelRecord = {
        ...existing,
        label: body.label?.trim() || existing.label,
        parish: body.parish?.trim() || existing.parish,
        municipality: muni.name,
        district: body.district?.trim() || muni.district,
        dico: muni.dico,
        dicofre: muni.dico !== existing.dico ? muni.dicofreDefault : existing.dicofre,
        matrixArticle: body.matrixArticle?.trim() || existing.matrixArticle,
        bupiRggId: body.bupiRggId?.trim() || existing.bupiRggId,
        landClass,
        avgSlopePct: body.avgSlopePct !== undefined ? Number(body.avgSlopePct) : existing.avgSlopePct,
        hasEredesLine,
        eredesType,
        hasProtectedOaks,
        protectedOakNotes: hasProtectedOaks
          ? 'Exemplares de Sobreiro/Azinheira assinalados — corte interdito sem autorização ICNF (DL 169/2001).'
          : 'Sem quercíneas protegidas assinaladas no polígono.',
        userNotes:
          typeof body.userNotes === 'string'
            ? body.userNotes.trim().slice(0, 2000)
            : (existing.userNotes ?? ''),
        vertices,
        buildingCenter: verticesChanged ? spatial.centroidWgs84 : existing.buildingCenter,
        vectorContext,
        cvAnalysis: body.cvAnalysis ?? (verticesChanged ? undefined : existing.cvAnalysis),
        elevationMeta: body.elevationMeta ?? existing.elevationMeta,
        satelliteSourceLabel: body.satelliteSourceLabel ?? existing.satelliteSourceLabel,
        dirtyOffline: false,
        clientRevision: (existing.clientRevision ?? 0) + 1,
        updatedAtIso: new Date().toISOString(),
        sharedViewerUids: Array.isArray(body.sharedViewerUids)
          ? body.sharedViewerUids.slice(0, 10)
          : existing.sharedViewerUids,
        sharedViewerEmails: Array.isArray(body.sharedViewerEmails)
          ? body.sharedViewerEmails.slice(0, 10)
          : existing.sharedViewerEmails,
        casaSeguraChecklist: body.casaSeguraChecklist ?? existing.casaSeguraChecklist,
        customZoneLabels: body.customZoneLabels ?? existing.customZoneLabels,
        showMapLabels:
          body.showMapLabels !== undefined ? Boolean(body.showMapLabels) : existing.showMapLabels,
        spatial,
      };

        await store.repos.parcels.upsertParcelTransactional(updated);
        void store.infraBridge.persistParcelPostgis(updated).catch(() => {});
        void sharedApiSingleflight.invalidateByPrefix('resolve-point:');
        void sharedApiSingleflight.invalidateByPrefix(`muni-overview:${updated.dico}:`);
        res.json(updated);
      } catch (err) {
        next(err);
      }
    }
  );

  // FS-036 & FS2-002: Canonical Family / Heir / Co-Owner Collaborator Sharing
  router.post(
    '/parcels/:id/collaborators',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(CollaboratorsBodySchema),
    (req, res) => {
      const idx = store.parcelsStore.findIndex((p) => p.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: 'Terreno não encontrado.' });
        return;
      }
      const existing = store.parcelsStore[idx];
      if (!canActorAccessOrMutateParcel({ parcel: existing, actor: req.actor, requireWrite: true })) {
        res.status(403).json({ error: 'Apenas o titular principal pode gerir co-proprietários ou herdeiros.' });
        return;
      }
      const body = req.body as z.infer<typeof CollaboratorsBodySchema>;
      const updated: ParcelRecord = {
        ...existing,
        sharedViewerEmails: Array.from(new Set(body.sharedViewerEmails.map((e) => e.trim().toLowerCase()))),
        sharedViewerUids: Array.from(new Set(body.sharedViewerUids.map((u) => u.trim()))),
        clientRevision: (existing.clientRevision ?? 0) + 1,
        updatedAtIso: new Date().toISOString(),
      };
      store.parcelsStore[idx] = updated;
      void store.infraBridge.persistParcelPostgis(updated);
      res.json(updated);
    }
  );

  router.delete('/parcels/:id', mutationLimiter, requireAuthenticatedActor, async (req, res, next) => {
    try {
      const targetId = req.params.id;
      const idx = store.parcelsStore.findIndex((p) => p.id === targetId);
      if (idx === -1) {
        res.status(204).end();
        return;
      }
      const targetParcel = store.parcelsStore[idx];
      if (!canActorAccessOrMutateParcel({ parcel: targetParcel, actor: req.actor, requireWrite: true })) {
        res.status(403).json({ error: 'Sem permissão para remover este terreno.' });
        return;
      }
      const allowEmpty = req.query.allowEmpty === '1' || req.query.allowEmpty === 'true';
      if (!allowEmpty && store.parcelsStore.length <= 1) {
        res.status(400).json({ error: 'Deve manter pelo menos um terreno ativo.' });
        return;
      }
      await store.repos.parcels.deleteParcelTransactional(targetId);
      void sharedApiSingleflight.invalidateByPrefix('resolve-point:');
      void sharedApiSingleflight.invalidateByPrefix(`muni-overview:${targetParcel.dico}:`);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
