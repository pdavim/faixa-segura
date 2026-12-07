import express from 'express';
import { apiGeneralLimiter } from '../middlewares/security.ts';
import { apiV1CacheAndCompressionMiddleware } from '../middlewares/singleflightAndCache.ts';
import { createAiVisionRouter } from './aiVisionRouter.ts';
import { createCadastreCascadeRouter } from './cadastreCascadeRouter.ts';
import { createCommunityChipperRouter } from './communityChipperRouter.ts';
import { createEscrowBillingRouter } from './escrowBillingRouter.ts';
import { createGdprAccountRouter } from './gdprAccountRouter.ts';
import { createGtfB2gRouter } from './gtfB2gRouter.ts';
import { createHarnessAndDualGraphRouter } from './harnessAndDualGraphRouter.ts';
import { createInsurtechApiRouter } from './insurtechApiRouter.ts';
import { buildOpenApiSpecV26 } from './openApiSpec.ts';
import type { ApiV1RouterDeps } from './routeHelpers.ts';

export type { ApiV1RouterDeps } from './routeHelpers.ts';

const OPENAPI_CORE_PATHS: Record<string, unknown> = {
  '/api/v1/gtf/{shortCode}/geometry': {
    get: { summary: 'Signed 1-Click Municipal GTF Geometry Download (?format=kml|geojson)' },
  },
  '/api/v1/account/gdpr-export.zip': {
    get: { summary: 'RGPD Art. 20 Data Portability Binary ZIP Export Alias' },
  },
  '/api/v1/geo/dgt-cadastre': {
    get: { summary: 'PinnedDialer & EgressNoiseGovernor DGT Cadastre OGC Proxy (<= 50 ha)' },
  },
  '/api/v1/audits/before-after': {
    post: { summary: 'Deterministic EXIF/GPS/Azimuth Pre-Gate + gemma3:4b Before/After Vision Audit' },
  },
  '/api/v1/parcels/locate-from-caderneta': {
    post: { summary: 'RGPD NIF-Masked Caderneta Predial Extraction with Verbatim Quote Proof' },
  },
  '/api/v1/graph/parcels/{parcelId}': {
    get: { summary: 'ARTEX Dual-Graph Projection (Asset Graph + Seasonal Exploration/Compliance Graph)' },
  },
  '/api/v1/escrow/{escrowId}/retester-proof-gate': {
    post: { summary: 'Proof-Gate + Retester Cycle (EXIF + gemma3:4b + Sentinel-2 ΔNDVI)' },
  },
};

const OPENAPI_META = {
  version: '2.6.0',
} as const;

/**
 * Pure Declarative Aggregator for `/api/v1/*` (`FS3-002`, strictly < 120 lines).
 * All domain handlers reside in dedicated bounded-context routers.
 */
export function createApiV1Router(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();
  router.use(apiGeneralLimiter);
  router.use(apiV1CacheAndCompressionMiddleware);

  router.use(
    '/gtf',
    createGtfB2gRouter({
      parcelsStore: deps.parcelsStore,
      certificatesStore: deps.certificatesStore,
      neighborComplaintsStore: deps.neighborComplaintsStore,
      chipperPickupStore: deps.chipperPickupStore,
      securityRepo: deps.repos?.security,
    })
  );

  router.use(
    createInsurtechApiRouter({
      parcelsStore: deps.parcelsStore,
      certificatesStore: deps.certificatesStore,
      mitigationAppealWebhooksStore: deps.mitigationAppealWebhooksStore,
      securityRepo: deps.repos?.security,
    })
  );

  router.use(createGdprAccountRouter(deps));
  router.use(createCadastreCascadeRouter(deps));
  router.use(createAiVisionRouter(deps));
  router.use(createEscrowBillingRouter(deps));
  router.use(createCommunityChipperRouter(deps));
  router.use(createHarnessAndDualGraphRouter(deps));

  router.get('/openapi.json', (_req, res) => {
    const spec = buildOpenApiSpecV26(OPENAPI_CORE_PATHS);
    spec.info.version = OPENAPI_META.version;
    res.json(spec);
  });

  return router;
}
