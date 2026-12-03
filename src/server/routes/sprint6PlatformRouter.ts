import express from 'express';
import { z } from 'zod';
import type {
  ChipperPickupRequest,
  ComplianceCertificate,
  HitlActiveLearningRecord,
  ParcelRecord,
} from '../../types/domain.ts';
import { summarizeParishChipperRequests } from '../../lib/homeHardeningAndFloraEngine.ts';
import {
  computePostFireDnbrAndAshErosionReport,
  computeTopographicChimneyRothermel300m,
} from '../../lib/parcelHazardMonitor.ts';
import {
  generateParishKioskA4InstructionsPdf,
  generatePostFireDnbrDossierPdf,
} from '../../lib/pdfTemplates.ts';
import { detectSentinel2ClearingCompletion } from '../../lib/pirTrendEngine.ts';
import { compute3dBiomassAndMachineryBulletin, wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';
import { evaluateParcelPublicGrantsEligibility } from '../../lib/vectorContextIngestor.ts';
import { aiHeavyLimiter, mutationLimiter } from '../middlewares/security.ts';
import {
  buildOpenSslTsVerifyCommand,
  generateCertificateWalletPkpassZip,
  issueRfc3161TimestampToken,
  verifyRfc3161TimestampToken,
} from '../services/cryptoSigningService.ts';
import {
  answerLegalQuestionRagGrounded,
  checkAndConsumeDailyAiQuota,
} from '../services/geminiAndOllamaService.ts';

/**
 * Sprint 6 Platform Router (`FS2-035`, `FS2-048`, `FS2-049`, `FS2-050`, `FS2-053`,
 * `FS2-056`, `FS2-059`, `FS2-063`, `FS2-064`, `FS2-065`, `FS2-066`).
 */

export interface Sprint6PlatformRouterDeps {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  activeLearningFeedbackStore: HitlActiveLearningRecord[];
  chipperPickupStore: ChipperPickupRequest[];
}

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

const ChipperRequestBodySchema = z.object({
  parcelId: z.string().trim().min(2).max(128),
  ownerName: z.string().trim().min(2).max(120),
  contactPhone: z.string().trim().min(6).max(32),
  gateLat: z.number().min(32).max(43.5).optional(),
  gateLon: z.number().min(-32).max(-5.5).optional(),
  estimatedSlashM3: z.number().min(0.5).max(500),
  biomassDestination: z
    .enum(['ESTILHA_COMPOSTAGEM_LOCAL', 'CENTRAL_BIOMASSA_MUNICIPAL'])
    .default('ESTILHA_COMPOSTAGEM_LOCAL'),
  notesPt: z.string().max(400).optional(),
});

const LegalRagBodySchema = z.object({
  question: z.string().trim().min(4).max(800),
  parcelId: z.string().trim().max(128).optional(),
});

function resolvePublicBaseUrl(req: express.Request): string {
  if (process.env.APP_URL?.trim()) {
    return process.env.APP_URL.trim().replace(/\/$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'faixasegura.pt').split(',')[0].trim();
  return `${proto}://${host}`;
}

export function createSprint6PlatformRouter(deps: Sprint6PlatformRouterDeps): express.Router {
  const router = express.Router();

  // 1. RFC 3161 Trusted Timestamp (.tsr binary & verification JSON) (`FS2-035`)
  router.get('/certificates/:shortCode/timestamp.tsr', async (req, res) => {
    const code = String(req.params.shortCode || '').trim().toUpperCase();
    const cert = deps.certificatesStore.find((c) => c.shortCode.toUpperCase() === code);
    if (!cert) {
      res.status(404).json({ error: 'Certificado não encontrado.' });
      return;
    }

    if (!cert.rfc3161TsrBase64) {
      const minted = await issueRfc3161TimestampToken(cert.sha256Hash, cert.issuedAt);
      cert.rfc3161TsrBase64 = minted.rfc3161TokenBase64;
      cert.rfc3161TimestampIso = minted.rfc3161TimestampIso;
      cert.rfc3161Authority = minted.rfc3161Authority;
    }

    if (String(req.query.format || '').toLowerCase() === 'json') {
      const verification = verifyRfc3161TimestampToken({
        rfc3161TokenBase64: cert.rfc3161TsrBase64,
        expectedSha256Hex: cert.sha256Hash,
        ed25519PublicKeyPem: cert.ed25519PublicKeyPem,
      });
      res.json({
        shortCode: cert.shortCode,
        sha256Hash: cert.sha256Hash,
        rfc3161TimestampIso: cert.rfc3161TimestampIso,
        rfc3161Authority: cert.rfc3161Authority,
        rfc3161TsrBase64: cert.rfc3161TsrBase64,
        openSslVerifyCommand: buildOpenSslTsVerifyCommand(cert.shortCode).replace(
          '<SHA256_HEX>',
          cert.sha256Hash
        ),
        verification,
      });
      return;
    }

    const rawBytes = Buffer.from(cert.rfc3161TsrBase64, 'base64');
    res.setHeader('Content-Type', 'application/timestamp-reply');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${cert.shortCode.replace(/[^A-Za-z0-9_-]/g, '')}.tsr"`
    );
    res.send(rawBytes);
  });

  // 2. Apple & Google Wallet Offline Pocket Pass (.pkpass) (`FS2-053`)
  router.get('/certificates/:shortCode/wallet.pkpass', (req, res) => {
    const code = String(req.params.shortCode || '').trim().toUpperCase();
    const cert = deps.certificatesStore.find((c) => c.shortCode.toUpperCase() === code);
    if (!cert) {
      res.status(404).json({ error: 'Certificado não encontrado para emissão de cartão Wallet.' });
      return;
    }

    const pkpassBytes = generateCertificateWalletPkpassZip(cert, resolvePublicBaseUrl(req));
    res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${cert.shortCode.replace(/[^A-Za-z0-9_-]/g, '')}.pkpass"`
    );
    res.send(Buffer.from(pkpassBytes));
  });

  // 3. Anonymized HITL Active Learning Dataset Pipeline & COCO/GeoPackage Export (`FS2-048`)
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

    const parcel =
      deps.parcelsStore.find((p) => p.id === body.parcelId) ?? deps.parcelsStore[0];

    // Strip any accidental PII keys from GeoJSON feature properties before persisting
    const sanitizedFeatures = body.hitlCorrectedGeoJson.features.map((f) => {
      const cleanProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f.properties ?? {})) {
        if (/nif|name|nome|email|phone|telefone|uid|owner/i.test(k)) continue;
        cleanProps[k] = v;
      }
      return {
        type: 'Feature' as const,
        geometry: f.geometry,
        properties: cleanProps,
      };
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
      hitlCorrectedGeoJson: {
        type: 'FeatureCollection',
        features: sanitizedFeatures,
      },
      submittedAtIso: new Date().toISOString(),
    };

    deps.activeLearningFeedbackStore.unshift(record);
    if (deps.activeLearningFeedbackStore.length > 500) {
      deps.activeLearningFeedbackStore.length = 500;
    }

    res.status(201).json({
      saved: true,
      anonymizedPii: true,
      totalDatasetSamples: deps.activeLearningFeedbackStore.length,
      record,
    });
  });

  router.get('/ai/hitl-feedback/export', (req, res) => {
    const format = String(req.query.format || 'coco').toLowerCase();
    const samples = deps.activeLearningFeedbackStore;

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

    // Default: MS COCO Instance Segmentation JSON (`format=coco`)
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
          category_id:
            String(feat.properties?.category || '').includes('ROOF')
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

  // 4. Community Slash Chipping & Pickup Coordinator ("Dia do Destroçador na Aldeia" — `FS2-049`)
  router.get('/community/chipper-requests', (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const dicofreQuery = String(req.query.dicofre || '').trim();
    const anchor =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      (dicofreQuery ? deps.parcelsStore.find((p) => p.dicofre === dicofreQuery) : undefined) ??
      deps.parcelsStore[0];

    const summary = summarizeParishChipperRequests({
      requests: deps.chipperPickupStore,
      dicofre: dicofreQuery || anchor.dicofre,
      parish: anchor.parish,
      municipality: anchor.municipality,
      dico: anchor.dico,
    });
    res.json(summary);
  });

  router.post('/community/chipper-requests', mutationLimiter, (req, res) => {
    const parsed = ChipperRequestBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Verifique o nome, contacto telefónico e volume estimado de sobrantes (m³).',
      });
      return;
    }
    const body = parsed.data;
    const parcel =
      deps.parcelsStore.find((p) => p.id === body.parcelId) ?? deps.parcelsStore[0];

    const gateWgs84 = {
      lat: Number((body.gateLat ?? parcel.spatial.centroidWgs84.lat).toFixed(6)),
      lon: Number((body.gateLon ?? parcel.spatial.centroidWgs84.lon).toFixed(6)),
    };
    const gatePtTm06 = wgs84ToPtTm06(gateWgs84);

    const newReq: ChipperPickupRequest = {
      id: `chip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      parcelId: parcel.id,
      parcelLabel: parcel.label,
      municipality: parcel.municipality,
      parish: parcel.parish,
      dico: parcel.dico,
      dicofre: parcel.dicofre,
      ownerName: body.ownerName,
      contactPhone: body.contactPhone,
      gatePinWgs84: gateWgs84,
      gatePinPtTm06: gatePtTm06,
      estimatedSlashM3: Number(body.estimatedSlashM3.toFixed(1)),
      biomassDestination: body.biomassDestination,
      notesPt:
        body.notesPt?.trim() ||
        'Sobrantes empilhados junto ao portão da rua para trituração mecânica sem recurso ao fogo.',
      status: 'AGUARDA_VIZINHOS',
      createdAtIso: new Date().toISOString(),
    };

    deps.chipperPickupStore.unshift(newReq);

    // Update status across parish if threshold >= 5 is reached
    const parishCount = deps.chipperPickupStore.filter(
      (r) => r.dicofre === parcel.dicofre || (r.dico === parcel.dico && r.parish === parcel.parish)
    ).length;

    if (parishCount >= 5) {
      for (const r of deps.chipperPickupStore) {
        if (r.dicofre === parcel.dicofre || (r.dico === parcel.dico && r.parish === parcel.parish)) {
          r.status = 'ROTA_ACIONADA_JUNTA';
        }
      }
    }

    const summary = summarizeParishChipperRequests({
      requests: deps.chipperPickupStore,
      dicofre: parcel.dicofre,
      parish: parcel.parish,
      municipality: parcel.municipality,
      dico: parcel.dico,
    });

    res.status(201).json({
      request: newReq,
      parishSummary: summary,
    });
  });

  // 5. Senior Parish Desk / BUPi Kiosk 1-Click Color A4 Instructions PDF (`FS2-050`)
  router.get('/kiosk/instructions-pdf', async (req, res) => {
    const parcelId = String(req.query.parcelId || '').trim();
    const dicoQuery = String(req.query.dico || '').trim();
    const parcel =
      (parcelId ? deps.parcelsStore.find((p) => p.id === parcelId) : undefined) ??
      (dicoQuery ? deps.parcelsStore.find((p) => p.dico === dicoQuery.padStart(4, '0')) : undefined) ??
      deps.parcelsStore[0];

    const pdfBytes = await generateParishKioskA4InstructionsPdf(parcel, resolvePublicBaseUrl(req));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="folha-instrucoes-junta-${parcel.dico}.pdf"`
    );
    res.send(Buffer.from(pdfBytes));
  });

  // 6. Automatic Public Grants Spatial Eligibility (`FS2-056`)
  router.get('/parcels/:id/grants-eligibility', (req, res) => {
    const parcel = deps.parcelsStore.find((p) => p.id === req.params.id) ?? deps.parcelsStore[0];
    res.json(evaluateParcelPublicGrantsEligibility(parcel));
  });

  // 7. Sentinel-2 Post-Fire dNBR & Autumn Ash Erosion Report + PDF (`FS2-059`)
  router.get('/parcels/:id/post-fire-dnbr', (req, res) => {
    const parcel = deps.parcelsStore.find((p) => p.id === req.params.id);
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
  });

  router.get('/parcels/:id/post-fire-dnbr.pdf', async (req, res) => {
    const parcel = deps.parcelsStore.find((p) => p.id === req.params.id) ?? deps.parcelsStore[0];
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
  });

  // 8. 3D Biomass Volume, Machinery Accessibility & Fair Cost Bulletin (`FS2-063`)
  router.get('/parcels/:id/biomass-work-bulletin', (req, res) => {
    const parcel = deps.parcelsStore.find((p) => p.id === req.params.id);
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
  });

  // 9. 300x300m Directional Rothermel & Topographic Chimney Model (`FS2-064`)
  router.get('/parcels/:id/rothermel-chimney', (req, res) => {
    const parcel = deps.parcelsStore.find((p) => p.id === req.params.id);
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
  });

  // 10. Sentinel-2 Spectral Clearing Completion Detector (`FS2-065`)
  router.get('/parcels/:id/satellite-clearing-check', (req, res) => {
    const parcel = deps.parcelsStore.find((p) => p.id === req.params.id);
    if (!parcel) {
      res.status(404).json({ error: 'Parcela não encontrada.' });
      return;
    }
    res.json(detectSentinel2ClearingCompletion(parcel.ndviHistory));
  });

  // 11. RAG-Grounded Legal Forestry Assistant (`FS2-066`)
  router.post('/ai/legal-rag', aiHeavyLimiter, async (req, res) => {
    const parsed = LegalRagBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Introduza uma pergunta clara sobre regras de limpeza, sobreiros, prazos ou vizinhos.',
      });
      return;
    }
    const { question, parcelId } = parsed.data;
    const actorIp = String(req.ip || req.socket?.remoteAddress || 'anon').replace(/[^a-zA-Z0-9.:_-]/g, '');
    const quota = await checkAndConsumeDailyAiQuota({
      actorKey: req.actor?.uid ? `uid:${req.actor.uid}` : `ip:${actorIp}`,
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

  return router;
}
