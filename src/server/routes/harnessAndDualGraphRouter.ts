import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { HarnessSsrfBlockedError } from '@pdavim/agent-harness';
import {
  assertSafeBboxWgs84,
  faixaEgressGovernor,
  faixaOllamaPool,
} from '../harness/faixaHarness.ts';
import {
  auditBeforeAfterCleaningPair,
  extractCadernetaWithQuoteProof,
} from '../services/beforeAfterAuditService.ts';
import {
  buildDualGraphProjectionForParcel,
  recordSeasonalExplorationEvent,
} from '../services/dualGraphComplianceService.ts';
import {
  getLatestEscrowRetesterVerdict,
  runEscrowProofGateRetester,
} from '../services/escrowProofGateRetesterService.ts';
import {
  mutationLimiter,
  rateLimitKeyGenerator,
  requireAuthenticatedActor,
  resolveBearerActor,
  validateZodBody,
} from '../middlewares/security.ts';
import {
  findParcelCanonicalOrSandbox,
  resolveParcelOrEphemeralReference,
  type ApiV1RouterDeps,
} from './routeHelpers.ts';

/**
 * Bounded-Context Router (`[FS-003]`, `[FS3-003]`, `[FS-047]`, `[FS-056]`, ARTEX Dual-Graph):
 * - `GET  /api/v1/geo/dgt-cadastre` (PinnedDialer + EgressNoiseGovernor + 50 ha BBox guard + Singleflight)
 * - `POST /api/v1/audits/before-after` (Deterministic EXIF/GPS/Azimuth Gate + sharp 896px + gemma3:4b)
 * - `POST /api/v1/parcels/locate-from-caderneta` (NIF Masking + Nonce Framing + Verbatim Quote Proof)
 * - `GET  /api/v1/telemetry/harness` (Authenticated Governor & Ollama Pool Diagnostics)
 * - `GET  /api/v1/graph/parcels/:parcelId` & `POST /api/v1/graph/parcels/:parcelId/events` (Dual-Graph)
 * - `POST /api/v1/escrow/:escrowId/retester-proof-gate` (EXIF + gemma3:4b + Sentinel-2 ΔNDVI Tri-State Gate)
 */

export const geoProxyLimiter = rateLimit({
  windowMs: 60_000,
  limit: 45,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: rateLimitKeyGenerator,
  message: {
    error: 'Limite de consultas cartográficas por minuto atingido. Aguarde alguns segundos.',
  },
});

export const heavyAiInferenceLimiter = rateLimit({
  windowMs: 5 * 60_000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) =>
    req.actor?.uid ? `uid:${req.actor.uid}` : rateLimitKeyGenerator(req),
  message: {
    error: 'Limite de auditorias visuais/OCR atingido (10 pedidos / 5 min).',
  },
});

const GeoPhotoPayloadSchema = z.object({
  base64: z.string().min(16).max(7_500_000),
  lat: z.number().min(32.0).max(42.5),
  lon: z.number().min(-31.6).max(-5.8),
  azimuthDeg: z.number().min(0).max(360),
  capturedAtUnix: z.number().positive(),
});

const BeforeAfterAuditBodySchema = z.object({
  parcelId: z.string().trim().min(1).max(128),
  before: GeoPhotoPayloadSchema,
  after: GeoPhotoPayloadSchema,
  contractorNotes: z.string().max(1_200).optional(),
});

const LocateFromCadernetaBodySchema = z.object({
  ocrText: z.string().min(20).max(60_000),
});

const RecordDualGraphEventBodySchema = z.object({
  targetAssetNodeId: z.string().max(160).optional(),
  fireSeasonYear: z.number().int().min(2020).max(2035),
  kind: z.enum([
    'SEASONAL_FGC_INSPECTION',
    'GNR_GTF_NOTICE',
    'MARKETPLACE_QUOTE',
    'RETESTER_PROOF_VERDICT',
    'ED25519_CERTIFICATE',
  ]),
  status: z.enum([
    'OPEN_NON_COMPLIANT',
    'IN_REMEDIATION',
    'INCONCLUSIVE_REVIEW',
    'VERIFIED_COMPLIANT',
  ]),
  actorOrAuthority: z.string().trim().min(2).max(120),
  summaryPt: z.string().trim().min(4).max(500),
  proofHashSha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .optional(),
  metadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
});

const EscrowRetesterProofGateBodySchema = z.object({
  parcelId: z.string().trim().min(1).max(128).optional(),
  before: GeoPhotoPayloadSchema,
  after: GeoPhotoPayloadSchema,
  contractorNotes: z.string().max(1_200).optional(),
  ownerNif: z.string().max(16).optional(),
  pirLevelAtWork: z
    .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)])
    .optional(),
  sentinel2Evidence: z
    .object({
      ndviBefore: z.number().min(-1).max(1),
      ndviAfter: z.number().min(-1).max(1),
      cloudCoverPct: z.number().min(0).max(100).optional(),
      canopyCoverPct: z.number().min(0).max(100).optional(),
      acquisitionAfterIso: z.string().max(32).optional(),
    })
    .optional(),
});

function decodeImageBase64Payload(rawBase64OrDataUrl: string): Buffer {
  const trimmed = rawBase64OrDataUrl.trim();
  const commaIdx = trimmed.indexOf(',');
  const cleanBase64 =
    trimmed.startsWith('data:image/') && commaIdx !== -1
      ? trimmed.slice(commaIdx + 1)
      : trimmed;
  return Buffer.from(cleanBase64, 'base64');
}

function timingSafeMatchSecret(candidate: string | undefined, expected: string | undefined): boolean {
  const a = (candidate ?? '').trim();
  const b = (expected ?? '').trim();
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

const optionalActorResolver: express.RequestHandler = async (req, _res, next) => {
  const actor = await resolveBearerActor(req.headers.authorization);
  if (actor) req.actor = actor;
  next();
};

export function createHarnessAndDualGraphRouter(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();

  // 1. Governed DGT Cadastre OGC API Proxy (50 ha max BBox + PinnedDialer + Singleflight)
  router.get('/geo/dgt-cadastre', geoProxyLimiter, async (req, res) => {
    let validatedBbox: ReturnType<typeof assertSafeBboxWgs84>;
    try {
      validatedBbox = assertSafeBboxWgs84(String(req.query.bbox ?? ''));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'BBox inválido.',
      });
      return;
    }

    const baseOgcUrl =
      process.env.DGT_CADASTRE_OGC_URL?.trim() ||
      'https://ogcapi.dgterritorio.gov.pt/collections/cadastro/items';
    const targetUrl = new URL(baseOgcUrl);
    targetUrl.searchParams.set('bbox', validatedBbox.bbox.join(','));
    targetUrl.searchParams.set('limit', '50');
    targetUrl.searchParams.set('f', 'json');

    try {
      const upstream = await faixaEgressGovernor.fetch(targetUrl.toString(), {
        coalesceGet: true,
        headers: { Accept: 'application/geo+json, application/json' },
      });

      if (!upstream.ok) {
        res.status(502).json({
          status: 'UNAVAILABLE_RETRY',
          upstreamStatus: upstream.status,
          message:
            'Serviço oficial DGT temporariamente sobrecarregado. Tente novamente em instantes.',
        });
        return;
      }

      const geojson = await upstream.json();
      res.json(geojson);
    } catch (err) {
      if (err instanceof HarnessSsrfBlockedError) {
        res.status(403).json({
          status: 'EGRESS_BLOCKED',
          error: err.message,
        });
        return;
      }
      res.status(502).json({
        status: 'UNAVAILABLE_RETRY',
        message: 'Falha de comunicação segura com o servidor oficial DGT.',
      });
    }
  });

  // 2. Forensic Before/After Cleaning Vision Audit (`[FS-047]`)
  router.post(
    '/audits/before-after',
    optionalActorResolver,
    heavyAiInferenceLimiter,
    validateZodBody(BeforeAfterAuditBodySchema),
    async (req, res) => {
      try {
        const body = req.body as z.infer<typeof BeforeAfterAuditBodySchema>;
        const verdict = await auditBeforeAfterCleaningPair({
          parcelId: body.parcelId,
          before: {
            imageBuffer: decodeImageBase64Payload(body.before.base64),
            lat: body.before.lat,
            lon: body.before.lon,
            azimuthDeg: body.before.azimuthDeg,
            capturedAtUnix: body.before.capturedAtUnix,
          },
          after: {
            imageBuffer: decodeImageBase64Payload(body.after.base64),
            lat: body.after.lat,
            lon: body.after.lon,
            azimuthDeg: body.after.azimuthDeg,
            capturedAtUnix: body.after.capturedAtUnix,
          },
          contractorNotes: body.contractorNotes,
        });

        const httpStatus = verdict.passedDeterministicGate ? 200 : 422;
        res.status(httpStatus).json(verdict);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Erro na auditoria visual Antes/Depois.',
        });
      }
    }
  );

  // 3. Caderneta Predial RGPD Extraction with Verbatim Quote Proof (`[FS3-003]`)
  router.post(
    '/parcels/locate-from-caderneta',
    optionalActorResolver,
    heavyAiInferenceLimiter,
    validateZodBody(LocateFromCadernetaBodySchema),
    async (req, res) => {
      try {
        const body = req.body as z.infer<typeof LocateFromCadernetaBodySchema>;
        const result = await extractCadernetaWithQuoteProof(body.ocrText);
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error ? err.message : 'Erro ao processar Caderneta Predial.',
        });
      }
    }
  );

  // 4. Protected Harness & Ollama Pool Diagnostics Telemetry
  router.get('/telemetry/harness', optionalActorResolver, (req, res) => {
    const providedKey = req.get('x-harness-telemetry-key');
    const configuredKey = process.env.HARNESS_TELEMETRY_KEY;
    const keyValid = timingSafeMatchSecret(providedKey, configuredKey);
    const actorValid = Boolean(req.actor?.uid);

    if (!keyValid && !actorValid) {
      res.status(401).json({
        error: 'Autenticação obrigatória para aceder à telemetria interna do Harness.',
      });
      return;
    }

    res.json({
      egress: faixaEgressGovernor.getDiagnosticsSnapshot(),
      ollamaPool: faixaOllamaPool.getPoolTelemetry(),
    });
  });

  // 5. ARTEX Dual-Graph Projection (Asset Graph vs. Seasonal Exploration/Compliance Graph)
  router.get('/graph/parcels/:parcelId', async (req, res, next) => {
    try {
      const parcelId = String(req.params.parcelId || '').trim();
      const activeSeasonYearRaw = Number(req.query.seasonYear);
      const activeSeasonYear =
        Number.isInteger(activeSeasonYearRaw) &&
        activeSeasonYearRaw >= 2020 &&
        activeSeasonYearRaw <= 2035
          ? activeSeasonYearRaw
          : new Date().getUTCFullYear();

      const found =
        (await findParcelCanonicalOrSandbox(deps, parcelId)) ??
        resolveParcelOrEphemeralReference({
          parcelsStore: deps.parcelsStore,
          parcelId,
        });

      const dualGraph = buildDualGraphProjectionForParcel({
        targetParcel: found,
        allParcels: deps.parcelsStore,
        certificates: deps.certificatesStore,
        quotes: deps.quotesStore,
        escrowPayments: deps.escrowPaymentsStore,
        neighborComplaints: deps.neighborComplaintsStore,
        activeSeasonYear,
      });

      res.json(dualGraph);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/graph/parcels/:parcelId/events',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(RecordDualGraphEventBodySchema),
    async (req, res, next) => {
      try {
        const parcelId = String(req.params.parcelId || '').trim();
        const body = req.body as z.infer<typeof RecordDualGraphEventBodySchema>;
        const parcel =
          (await findParcelCanonicalOrSandbox(deps, parcelId)) ??
          resolveParcelOrEphemeralReference({
            parcelsStore: deps.parcelsStore,
            parcelId,
          });

        const recorded = await recordSeasonalExplorationEvent({
          parcel,
          targetAssetNodeId: body.targetAssetNodeId,
          fireSeasonYear: body.fireSeasonYear,
          kind: body.kind,
          status: body.status,
          actorOrAuthority: body.actorOrAuthority,
          summaryPt: body.summaryPt,
          proofHashSha256: body.proofHashSha256,
          metadata: body.metadata,
        });

        const dualGraph = buildDualGraphProjectionForParcel({
          targetParcel: parcel,
          allParcels: deps.parcelsStore,
          certificates: deps.certificatesStore,
          quotes: deps.quotesStore,
          escrowPayments: deps.escrowPaymentsStore,
          neighborComplaints: deps.neighborComplaintsStore,
          activeSeasonYear: body.fireSeasonYear,
        });

        res.status(201).json({
          recordedEvent: recorded,
          dualGraph,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // 6. ARTEX Proof-Gate + Retester Cycle for Escrow Release (`[FS-056]`)
  router.post(
    '/escrow/:escrowId/retester-proof-gate',
    requireAuthenticatedActor,
    heavyAiInferenceLimiter,
    validateZodBody(EscrowRetesterProofGateBodySchema),
    async (req, res, next) => {
      try {
        const escrowId = String(req.params.escrowId || '').trim();
        const body = req.body as z.infer<typeof EscrowRetesterProofGateBodySchema>;
        const escrowPaymentsStore = deps.escrowPaymentsStore ?? [];
        const escrowRecord = escrowPaymentsStore.find((e) => e.escrowId === escrowId);

        const resolvedParcelId =
          body.parcelId || escrowRecord?.parcelId || deps.parcelsStore[0]?.id || 'ref-1111';
        const parcel =
          (await findParcelCanonicalOrSandbox(deps, resolvedParcelId)) ??
          resolveParcelOrEphemeralReference({
            parcelsStore: deps.parcelsStore,
            parcelId: resolvedParcelId,
          });

        const retesterResult = await runEscrowProofGateRetester({
          escrowId,
          parcelId: parcel.id,
          beforeAfterInput: {
            parcelId: parcel.id,
            before: {
              imageBuffer: decodeImageBase64Payload(body.before.base64),
              lat: body.before.lat,
              lon: body.before.lon,
              azimuthDeg: body.before.azimuthDeg,
              capturedAtUnix: body.before.capturedAtUnix,
            },
            after: {
              imageBuffer: decodeImageBase64Payload(body.after.base64),
              lat: body.after.lat,
              lon: body.after.lon,
              azimuthDeg: body.after.azimuthDeg,
              capturedAtUnix: body.after.capturedAtUnix,
            },
            contractorNotes: body.contractorNotes,
          },
          sentinel2Evidence: body.sentinel2Evidence,
          parcel,
          escrowRecord,
          ownerNif: body.ownerNif,
          pirLevelAtWork: body.pirLevelAtWork,
        });

        if (retesterResult.mintedCertificate) {
          deps.certificatesStore.unshift(retesterResult.mintedCertificate);
          if (deps.repos) {
            await deps.repos.certificates.saveCertificateTransactional(
              retesterResult.mintedCertificate
            );
          }
        }

        const statusHttp =
          retesterResult.verdict === 'CONFORME'
            ? 200
            : retesterResult.verdict === 'INCONCLUSIVO'
              ? 202
              : 422;
        res.status(statusHttp).json(retesterResult);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/escrow/:escrowId/retester-proof-gate', requireAuthenticatedActor, (req, res) => {
    const escrowId = String(req.params.escrowId || '').trim();
    const latest = getLatestEscrowRetesterVerdict(escrowId);
    if (!latest) {
      res.status(404).json({
        error: 'Ainda não existe avaliação do Agente Retester para este Escrow.',
      });
      return;
    }
    res.json(latest);
  });

  return router;
}
