import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { assertProductionServerEnv, validateServerEnv } from './src/server/middlewares/envConfig.ts';
import {
  apiGeneralLimiter,
  resolveTrustProxyHops,
  securityHeadersAndCspMiddleware,
} from './src/server/middlewares/security.ts';
import { buildPublicJwksDocument } from './src/server/services/cryptoSigningService.ts';
import { createAppStateStore } from './src/server/state/appStateStore.ts';
import {
  DEV_SERVICE_WORKER_JS,
  attachHazardsWebSocketHub,
  resolveServerPort,
} from './src/server/services/hazardsAndGeoRuntime.ts';
import { createApiV1Router } from './src/server/routes/apiV1Router.ts';
import { createParcelsSpatialRouter } from './src/server/routes/parcelsSpatialRouter.ts';
import { createCertificatesMarketplaceRouter } from './src/server/routes/certificatesMarketplaceRouter.ts';

dotenv.config();
assertProductionServerEnv();
const envCheck = validateServerEnv();
if (!envCheck.ok) {
  console.warn('[FaixaSegura Env] Avisos de configuração:', envCheck.issues.join(' | '));
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const store = createAppStateStore();

async function startServer() {
  const app = express();
  const httpServer = createHttpServer(app);
  const { hazardsWss, hazardsHub } = attachHazardsWebSocketHub(httpServer);

  app.disable('x-powered-by');
  app.set('trust proxy', resolveTrustProxyHops());
  app.use(securityHeadersAndCspMiddleware);

  // Public RFC 8037 Ed25519 JWKS Discovery for Offline GNR/SEPNA Verification & Key Rotation
  app.get('/.well-known/faixasegura-jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json(buildPublicJwksDocument());
  });

  const mediaJsonParser = express.json({ limit: '5mb' });
  app.use('/api/v1/ai', mediaJsonParser);
  app.use('/api/spatial/orthophoto-cv', mediaJsonParser);
  app.use('/api/certificates', mediaJsonParser);
  app.use(express.json({ limit: '512kb' }));
  app.use('/api', apiGeneralLimiter);

  app.use(
    '/api/v1',
    createApiV1Router({
      parcelsStore: store.parcelsStore,
      certificatesStore: store.certificatesStore,
      neighborComplaintsStore: store.neighborComplaintsStore,
      providersStore: store.providersStore,
      quotesStore: store.quotesStore,
      hitlFeedbackStore: store.hitlFeedbackStore,
      persistQuoteLead: (lead) => store.infraBridge.persistQuoteLead(lead),
    })
  );
  app.use('/api', createParcelsSpatialRouter({ store, hazardsHub }));
  app.use('/api', createCertificatesMarketplaceRouter({ store }));

  const PORT = resolveServerPort();

  if (process.env.NODE_ENV !== 'production') {
    app.get('/sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.send(DEV_SERVICE_WORKER_JS);
    });
    app.get('/registerSW.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.send(
        "if ('serviceWorker' in navigator) { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); }\n"
      );
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(PORT, '0.0.0.0', () => {
        console.log(`FaixaSegura server listening on http://0.0.0.0:${PORT}`);
        resolve();
      });
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`FaixaSegura production server listening on http://0.0.0.0:${PORT}`);
    });
  }

  const shutdown = (signal: string) => {
    console.log(`[FaixaSegura] Sinal ${signal} recebido — encerramento gracioso iniciado.`);
    hazardsHub.stop();
    hazardsWss.close();
    httpServer.close(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

void startServer();
