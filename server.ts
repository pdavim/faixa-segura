import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { assertProductionServerEnv, validateServerEnv } from './src/server/middlewares/envConfig.ts';
import {
  apiGeneralLimiter,
  apiJsonErrorMiddleware,
  enforceMutatingCsrfAndIdempotency,
  installExpressAsyncErrorForwarding,
  resolveTrustProxyHops,
  securityHeadersAndCspMiddleware,
} from './src/server/middlewares/security.ts';
import { buildPublicJwksDocument, getOrInitEd25519KeyPair } from './src/server/services/cryptoSigningService.ts';
import { createAppStateStore } from './src/server/state/appStateStore.ts';
import {
  DEV_SERVICE_WORKER_JS,
  attachHazardsWebSocketHub,
  resolveServerPort,
} from './src/server/services/hazardsAndGeoRuntime.ts';
import { createApiV1Router } from './src/server/routes/apiV1Router.ts';
import { createStripeRawWebhookHandler } from './src/server/routes/escrowBillingRouter.ts';
import { createParcelsSpatialRouter } from './src/server/routes/parcelsSpatialRouter.ts';
import { createCertificatesMarketplaceRouter } from './src/server/routes/certificatesMarketplaceRouter.ts';
import { createMunicipalSeoSsrHandler } from './src/server/services/municipalSsrSeo.ts';
import { faixaOllamaPool } from './src/server/harness/faixaHarness.ts';

dotenv.config({ quiet: true });
installExpressAsyncErrorForwarding();
assertProductionServerEnv();
getOrInitEd25519KeyPair();
const envCheck = validateServerEnv();
if (!envCheck.ok) {
  console.warn('[FaixaSegura Env] Avisos de configuração:', envCheck.issues.join(' | '));
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const store = createAppStateStore({ productionClean: true });

async function startServer() {
  const app = express();
  const httpServer = createHttpServer(app);
  const { hazardsWss, hazardsHub } = attachHazardsWebSocketHub(httpServer, store.infraBridge);

  app.disable('x-powered-by');
  app.set('trust proxy', resolveTrustProxyHops());
  app.use(securityHeadersAndCspMiddleware);

  app.get('/.well-known/faixasegura-jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json(buildPublicJwksDocument());
  });

  // FS3-004: Stripe Webhook MUST receive raw Buffer BEFORE JSON body parsers
  app.post(
    '/api/v1/payments/webhook',
    express.raw({ type: 'application/json', limit: '512kb' }),
    createStripeRawWebhookHandler(store)
  );

  const rawBodySaver = (req: express.Request, _res: express.Response, buf: Buffer) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  };
  const mediaJsonParser = express.json({ limit: '6mb', verify: rawBodySaver });
  app.use(
    ['/api/v1/audits/before-after', '/api/v1/parcels/locate-from-caderneta', '/api/v1/escrow', '/api/v1/ai', '/api/spatial/orthophoto-cv', '/api/certificates'],
    mediaJsonParser
  );
  app.use(express.json({ limit: '512kb', verify: rawBodySaver }));
  app.use('/api', apiGeneralLimiter, enforceMutatingCsrfAndIdempotency);

  app.use(
    '/api/v1',
    createApiV1Router({
      ...store,
      persistQuoteLead: (lead) => store.infraBridge.persistQuoteLead(lead),
    })
  );
  app.use('/api', createParcelsSpatialRouter({ store, hazardsHub }));
  app.use('/api', createCertificatesMarketplaceRouter({ store }));
  app.use(['/api', '/.well-known'], apiJsonErrorMiddleware);

  const municipalSsr = createMunicipalSeoSsrHandler(__dirname);
  app.get(['/regras/:concelho', '/regras/:concelho/:freguesia'], municipalSsr.handler);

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
      res.send("if ('serviceWorker' in navigator) { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); }\n");
    });
    const viteReady = import('vite').then(async ({ createServer: createViteServer }) => {
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          allowedHosts: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        },
        appType: 'spa',
      });
      municipalSsr.attachVite(vite);
      return vite;
    });
    app.use((req, res, next) => {
      viteReady.then((vite) => vite.middlewares(req, res, next)).catch(next);
    });
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(PORT, '0.0.0.0', () => {
        console.log(`FaixaSegura server listening on http://0.0.0.0:${PORT}`);
        void faixaOllamaPool.ensureAllowedModelsOnBoot('kvm4-ollama-primary');
        resolve();
      });
    });
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => (/\.(?:m?js|tsx?|css|map)$/i.test(req.path) ? res.status(404).end() : res.sendFile(path.join(distPath, 'index.html'))));
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`FaixaSegura production server listening on http://0.0.0.0:${PORT}`);
      void faixaOllamaPool.ensureAllowedModelsOnBoot('kvm4-ollama-primary');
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

startServer().catch((err) => {
  console.error('[FaixaSegura] Falha crítica no arranque do servidor:', err);
  process.exit(1);
});
