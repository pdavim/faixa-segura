import express from 'express';
import { z } from 'zod';
import type { HitlActiveLearningRecord } from '../../types/domain.ts';
import {
  aiHeavyLimiter,
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
} from '../middlewares/security.ts';
import {
  answerLegalQuestionRagGrounded,
  checkAndConsumeDailyAiQuota,
  detectHousePerimeterMicroHazards,
  extractCadernetaWithGeminiOcr,
  parseCadernetaHybridRegexAndVlm,
} from '../services/geminiAndOllamaService.ts';
import {
  classifySpeciesByBotanicalKey,
  scanBotanicalSpeciesMultiProvider,
} from '../services/ai/botanicalVisionService.ts';
import { analyzeEnforcementNoticeMultiProvider } from '../services/ai/enforcementNoticeService.ts';
import {
  auditHouse360VideoWalkaroundKeyframes,
  auditInterventionPhotoEvidence,
} from '../services/ai/perimeterAndPhotoAuditService.ts';
import { generateMunicipalEnforcementResponsePdf } from '../../lib/pdfTemplates.ts';
import {
  resolveAiQuotaActorKey,
  resolveMunicipalityCatalogItem,
  resolveParcelOrEphemeralReference,
  type ApiV1RouterDeps,
} from './routeHelpers.ts';

const HitlFeedbackBodySchema = z.object({
  parcelId: z.string().min(2).max(128),
  targetKind: z.enum(['ROOF', 'CROWN', 'EXEMPT_PATCH']),
  targetId: z.string().min(1).max(128),
  humanLabel: z.string().min(2).max(80),
  originalModelConfidence: z.number().min(0).max(1).optional(),
});

const SpeciesScanBodySchema = z.object({
  mode: z.enum(['gemini', 'botanical_key']).default('gemini'),
  parcelId: z.string().trim().max(128).optional(),
  imageBase64: z.string().max(7_000_000).optional(),
  userNotes: z.string().max(400).optional(),
  biogeographicContext: z
    .object({
      dicofre: z.string().trim().max(12).optional(),
      dico: z.string().trim().max(8).optional(),
      municipality: z.string().trim().max(80).optional(),
      altitudeM: z.number().min(-20).max(2500).optional(),
      cosForestClassPt: z.string().trim().max(140).optional(),
    })
    .optional(),
  traits: z
    .object({
      leafType: z.enum([
        'NEEDLES',
        'LEATHERY_SPINY_EVERGREEN',
        'GLOSSY_UNDULATE_SPINY_RED_BERRIES',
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

const EnforcementNoticeBodySchema = z.object({
  parcelId: z.string().trim().max(128).optional(),
  rawNoticeText: z.string().max(40_000).optional(),
  imageBase64: z.string().max(7_000_000).optional(),
  noticeDateIso: z.string().trim().max(24).optional(),
  voluntaryComplianceDays: z.number().int().min(5).max(90).optional(),
  entityType: z.enum(['PESSOA_SINGULAR', 'PESSOA_COLETIVA']).optional(),
  ownerName: z.string().trim().max(120).optional(),
  ownerNif: z.string().trim().max(20).optional(),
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

const Walkaround360BodySchema = z.object({
  parcelId: z.string().max(128).optional(),
  totalCandidateFramesEvaluated: z.number().int().min(1).max(1200).optional(),
  discardedBlurryFramesCount: z.number().int().min(0).max(1200).optional(),
  keyframes: z
    .array(
      z.object({
        sector: z.enum([
          '0_NORTE',
          '60_NORDESTE',
          '120_SUDESTE',
          '180_SUL',
          '240_SUDOESTE',
          '300_NOROESTE',
        ]),
        compassDegrees: z.number().min(0).max(360).optional(),
        compassLabelPt: z.string().max(48).optional(),
        timestampSec: z.number().min(0).max(300).optional(),
        laplacianSharpnessScore: z.number().min(0).max(10_000),
        discardedBlurryFramesInSector: z.number().int().min(0).max(400).optional(),
        imageBase64: z.string().max(4_000_000).optional(),
        fieldHint: z.string().max(320).optional(),
      })
    )
    .min(1)
    .max(6),
});

const PhotoAuditBodySchema = z.object({
  parcelId: z.string().max(128).optional(),
  stage: z.enum(['BEFORE', 'AFTER']),
  photoLat: z.number().min(32).max(43.5),
  photoLon: z.number().min(-32).max(-5.5),
  imageBase64: z.string().max(7_000_000).optional(),
  beforeImageBase64: z.string().max(7_000_000).optional(),
  beforeLat: z.number().min(32).max(43.5).optional(),
  beforeLon: z.number().min(-32).max(-5.5).optional(),
  beforeAzimuthDeg: z.number().min(0).max(360).optional(),
  afterAzimuthDeg: z.number().min(0).max(360).optional(),
  beforeTakenAtIso: z.string().max(40).optional(),
  afterTakenAtIso: z.string().max(40).optional(),
});

const ActiveLearningBodySchema = z.object({
  parcelId: z.string().trim().min(2).max(128),
  orthoTileId: z.string().trim().min(2).max(128).optional(),
  explicitGdprOptIn: z.boolean(),
  rawAiMaskSummary: z
    .object({
      modelProfile: z.string().max(120).default('OrthoSeg-KVM-v2'),
      crownsCount: z.number().int().min(0).max(5000).default(0),
      roofsCount: z.number().int().min(0).max(500).default(0),
      overallStatus: z.string().max(80).default('REVIEWED'),
    })
    .optional(),
  hitlCorrectedGeoJson: z.object({
    type: z.literal('FeatureCollection'),
    features: z
      .array(
        z.object({
          type: z.literal('Feature'),
          geometry: z.object({
            type: z.enum(['Polygon', 'Point']),
            coordinates: z.unknown(),
          }),
          properties: z.record(z.string(), z.unknown()).default({}),
        })
      )
      .max(500),
  }),
});

const LegalRagBodySchema = z.object({
  question: z.string().trim().min(4).max(800),
  parcelId: z.string().trim().max(128).optional(),
});

/**
 * Bounded-Context Router: AI Vision, Caderneta OCR, Botanical Scanner, Photo Audit, Legal RAG & HITL (FS3-002).
 */
export function createAiVisionRouter(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();
  const activeLearningFeedbackStore = deps.activeLearningFeedbackStore ?? [];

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

  router.post(
    '/ai/species-scan',
    aiHeavyLimiter,
    validateZodBody(SpeciesScanBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof SpeciesScanBodySchema>;
      const refParcel = body.parcelId
        ? deps.parcelsStore.find((p) => p.id === body.parcelId)
        : undefined;
      const resolvedBiogeo = body.biogeographicContext ??
        (refParcel
          ? {
              dicofre: refParcel.dicofre,
              dico: refParcel.dico,
              municipality: refParcel.municipality,
              altitudeM: refParcel.elevationMeta
                ? Math.round(
                    (refParcel.elevationMeta.minElevationM +
                      refParcel.elevationMeta.maxElevationM) /
                      2
                  )
                : Math.round(140 + refParcel.avgSlopePct * 9),
              cosForestClassPt:
                refParcel.landClass === 'FOREST_SCRUB'
                  ? 'COS2023 Povoamento Florestal Misto / Montado'
                  : 'COS2023 Interface Urbano-Florestal / Mato',
            }
          : undefined);

      if (body.mode === 'botanical_key') {
        if (!body.traits) {
          res.status(400).json({ error: 'Selecione as características de folha e casca da árvore.' });
          return;
        }
        const keyResult = classifySpeciesByBotanicalKey(body.traits, resolvedBiogeo);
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
        biogeographicContext: resolvedBiogeo,
      });
      res.json(scanResult);
    }
  );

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

    const matchedMuni = resolveMunicipalityCatalogItem(parsed.dico);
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
        // Fallback below
      }
    }

    res.json({
      ...parsed,
      suggestedLabel: `Prédio ${parsed.parish} · ${parsed.matrixArticle}`,
      hasProtectedOaks: /sobreir|azinheir/i.test(body.rawText || ''),
      vertices,
    });
  };

  router.post(
    '/ai/parse-caderneta',
    aiHeavyLimiter,
    validateZodBody(CadernetaOcrBodySchema),
    handleCadernetaParse
  );
  router.post(
    '/ai/caderneta-ocr',
    aiHeavyLimiter,
    validateZodBody(CadernetaOcrBodySchema),
    handleCadernetaParse
  );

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

      const audit = await detectHousePerimeterMicroHazards({ corners: body.corners });
      res.json(audit);
    }
  );

  // FS3-062: Guided 360° 30-second video walkaround audit (6 sharp compass keyframes)
  router.post(
    '/ai/perimeter-walkaround-360',
    aiHeavyLimiter,
    validateZodBody(Walkaround360BodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof Walkaround360BodySchema>;
      const imagesCount = body.keyframes.filter(
        (kf) => kf.imageBase64 && kf.imageBase64.trim().length > 64
      ).length;

      if (imagesCount > 0) {
        const quota = await checkAndConsumeDailyAiQuota({
          actorKey: resolveAiQuotaActorKey(req),
          imagesCount,
          estimatedTokens: 1600 + imagesCount * 550,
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

      const result = await auditHouse360VideoWalkaroundKeyframes({
        keyframes: body.keyframes,
        totalCandidateFramesEvaluated: body.totalCandidateFramesEvaluated,
        discardedBlurryFramesCount: body.discardedBlurryFramesCount,
      });
      res.json(result);
    }
  );

  const handlePhotoAudit: express.RequestHandler = async (req, res) => {
    const body = req.body as z.infer<typeof PhotoAuditBodySchema>;
    if (body.imageBase64 && body.imageBase64.trim().length > 64) {
      const quota = await checkAndConsumeDailyAiQuota({
        actorKey: resolveAiQuotaActorKey(req),
        imagesCount: body.beforeImageBase64 ? 2 : 1,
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

    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: body.parcelId,
    });
    const audit = await auditInterventionPhotoEvidence({
      imageBase64: body.imageBase64,
      beforeImageBase64: body.beforeImageBase64,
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
  };

  router.post(
    '/ai/photo-audit',
    aiHeavyLimiter,
    requireAuthenticatedActor,
    validateZodBody(PhotoAuditBodySchema),
    handlePhotoAudit
  );
  router.post(
    '/ai/verify-photo',
    aiHeavyLimiter,
    requireAuthenticatedActor,
    validateZodBody(PhotoAuditBodySchema),
    handlePhotoAudit
  );

  router.post('/ai/hitl-feedback', mutationLimiter, (req, res) => {
    const parsed = ActiveLearningBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Formato de correção vetorial HITL inválido.',
        code: 'HITL_INVALID_SCHEMA',
      });
      return;
    }
    const body = parsed.data;
    if (body.explicitGdprOptIn !== true) {
      res.status(400).json({
        error:
          'Opt-in explícito RGPD obrigatório ("Contribuir anonimamente com esta correção para treinar o modelo OrthoSeg"). Nenhum dado foi gravado.',
        code: 'GDPR_OPT_IN_REQUIRED',
      });
      return;
    }

    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: body.parcelId,
    });
    const sanitizedFeatures = body.hitlCorrectedGeoJson.features.map((f) => {
      const cleanProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f.properties ?? {})) {
        if (/nif|name|nome|email|phone|telefone|uid|owner/i.test(k)) continue;
        cleanProps[k] = v;
      }
      return { type: 'Feature' as const, geometry: f.geometry, properties: cleanProps };
    });

    const record: HitlActiveLearningRecord = {
      id: `al-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      orthoTileId:
        body.orthoTileId ||
        `DGT-25CM-${parcel.dico}-${Math.round(parcel.spatial.centroidPtTm06.x / 200)}_${Math.round(parcel.spatial.centroidPtTm06.y / 200)}`,
      parcelId: parcel.id,
      dico: parcel.dico,
      explicitGdprOptIn: true,
      rawAiMaskSummary: body.rawAiMaskSummary ?? {
        modelProfile: parcel.cvAnalysis?.modelProfile ?? 'OrthoSeg-KVM-v2',
        crownsCount: parcel.cvAnalysis?.crowns.length ?? 0,
        roofsCount: parcel.cvAnalysis?.detectedRoofs.length ?? 0,
        overallStatus: 'REVIEWED',
      },
      hitlCorrectedGeoJson: { type: 'FeatureCollection', features: sanitizedFeatures },
      submittedAtIso: new Date().toISOString(),
    };

    activeLearningFeedbackStore.unshift(record);
    if (activeLearningFeedbackStore.length > 500) {
      activeLearningFeedbackStore.length = 500;
    }
    res.status(201).json({
      saved: true,
      anonymizedPii: true,
      totalDatasetSamples: activeLearningFeedbackStore.length,
      record,
    });
  });

  router.get('/ai/hitl-feedback/export', (req, res) => {
    const format = String(req.query.format || 'coco').toLowerCase();
    const samples = activeLearningFeedbackStore;

    if (format === 'geopackage' || format === 'gpkg') {
      const gpkgCollection = {
        schema: 'OGC-GEOPACKAGE-VECTOR-EXPORT-V1',
        crs: 'EPSG:3763 (ETRS89 / PT-TM06) + CRS84',
        generatedAtIso: new Date().toISOString(),
        anonymizedGdpr: true,
        tables: {
          cv_hitl_feedback: samples.map((s) => ({
            id: s.id,
            ortho_tile_id: s.orthoTileId,
            dico: s.dico,
            submitted_at: s.submittedAtIso,
            raw_ai_mask: s.rawAiMaskSummary,
            feature_collection: s.hitlCorrectedGeoJson,
          })),
        },
      };
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="orthoseg-active-learning-geopackage.geojson"'
      );
      res.send(JSON.stringify(gpkgCollection, null, 2));
      return;
    }

    const categories = [
      { id: 1, name: 'TREE_CROWN_RESINOUS', supercategory: 'vegetation' },
      { id: 2, name: 'TREE_CROWN_PROTECTED_QUERCUS', supercategory: 'vegetation' },
      { id: 3, name: 'ROOF_STRUCTURE', supercategory: 'building' },
      { id: 4, name: 'INERT_FUEL_BREAK', supercategory: 'ground' },
    ];
    const images = samples.map((s, idx) => ({
      id: idx + 1,
      file_name: `${s.orthoTileId}.tif`,
      width: 800,
      height: 800,
      date_captured: s.submittedAtIso,
      dico: s.dico,
    }));
    const annotations: Array<Record<string, unknown>> = [];
    samples.forEach((s, imgIdx) => {
      s.hitlCorrectedGeoJson.features.forEach((feat) => {
        annotations.push({
          id: annotations.length + 1,
          image_id: imgIdx + 1,
          category_id: String(feat.properties?.category || '').includes('ROOF')
            ? 3
            : String(feat.properties?.speciesGroup || '').includes('QUERCUS')
              ? 2
              : 1,
          iscrowd: 0,
          geojson_geometry: feat.geometry,
          attributes: feat.properties,
        });
      });
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="orthoseg-hitl-coco.json"');
    res.send(
      JSON.stringify(
        {
          info: {
            description: 'FaixaSegura OrthoSeg Anonymized Active Learning Dataset (RGPD Opt-In)',
            version: '2.6.0',
            year: 2026,
          },
          images,
          annotations,
          categories,
        },
        null,
        2
      )
    );
  });

  router.post('/ai/legal-rag', aiHeavyLimiter, async (req, res) => {
    const parsed = LegalRagBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error:
          'Introduza uma pergunta clara sobre regras de limpeza, sobreiros, prazos ou vizinhos.',
      });
      return;
    }
    const { question, parcelId } = parsed.data;
    const quota = await checkAndConsumeDailyAiQuota({
      actorKey: resolveAiQuotaActorKey(req),
      imagesCount: 0,
      estimatedTokens: 900,
    });
    if (!quota.allowed) {
      res.status(429).json({
        error: quota.reasonPt,
        code: 'AI_DAILY_QUOTA_EXCEEDED',
      });
      return;
    }

    const parcel = parcelId
      ? deps.parcelsStore.find((p) => p.id === parcelId)
      : deps.parcelsStore[0];
    const answer = await answerLegalQuestionRagGrounded({
      question,
      parcelContext: parcel
        ? {
            parcelId: parcel.id,
            municipality: parcel.municipality,
            landClass: parcel.landClass,
            outerBufferRadiusM: parcel.spatial.decompositionMeta?.outerBufferRadiusM ?? 50,
            hasProtectedOaks: parcel.hasProtectedOaks,
            hasEredesLine: parcel.hasEredesLine,
            avgSlopePct: parcel.avgSlopePct,
          }
        : undefined,
    });
    res.json(answer);
  });

  router.post(
    '/ai/enforcement-notice',
    aiHeavyLimiter,
    validateZodBody(EnforcementNoticeBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof EnforcementNoticeBodySchema>;
      const hasImage = Boolean(body.imageBase64 && body.imageBase64.trim().length >= 64);
      const hasText = Boolean(body.rawNoticeText && body.rawNoticeText.trim().length >= 6);
      const hasStructuredOverrides = Boolean(body.voluntaryComplianceDays || body.noticeDateIso);
      if (!hasImage && !hasText && !hasStructuredOverrides) {
        res.status(400).json({
          error:
            'Anexe uma fotografia da notificação municipal/GNR, cole o texto do ofício ou indique a data e prazo concedidos.',
        });
        return;
      }

      if (hasImage) {
        const quota = await checkAndConsumeDailyAiQuota({
          actorKey: resolveAiQuotaActorKey(req),
          imagesCount: 1,
          estimatedTokens: 1200,
        });
        if (!quota.allowed) {
          res.status(429).json({ error: quota.reasonPt, code: 'AI_DAILY_QUOTA_EXCEEDED' });
          return;
        }
      }

      const parcel = body.parcelId
        ? deps.parcelsStore.find((p) => p.id === body.parcelId)
        : deps.parcelsStore[0];
      const simulation = await analyzeEnforcementNoticeMultiProvider({
        rawNoticeText: body.rawNoticeText,
        imageBase64: body.imageBase64,
        noticeDateIso: body.noticeDateIso,
        voluntaryComplianceDays: body.voluntaryComplianceDays,
        entityType: body.entityType,
        parcel,
      });
      res.json(simulation);
    }
  );

  router.post(
    '/ai/enforcement-notice/response-pdf',
    mutationLimiter,
    validateZodBody(EnforcementNoticeBodySchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof EnforcementNoticeBodySchema>;
      const parcel = body.parcelId
        ? deps.parcelsStore.find((p) => p.id === body.parcelId)
        : deps.parcelsStore[0];
      const simulation = await analyzeEnforcementNoticeMultiProvider({
        rawNoticeText: body.rawNoticeText,
        noticeDateIso: body.noticeDateIso,
        voluntaryComplianceDays: body.voluntaryComplianceDays,
        entityType: body.entityType,
        parcel,
      });
      const pdfBytes = await generateMunicipalEnforcementResponsePdf({
        simulation,
        ownerName: body.ownerName?.trim() || 'Titular do Prédio Notificado',
        ownerNif: body.ownerNif?.trim() || '999999990',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="minuta-resposta-gtf-${simulation.noticeId}.pdf"`
      );
      res.send(Buffer.from(pdfBytes));
    }
  );

  return router;
}
