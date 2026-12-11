import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'push-sw.js',
        ],
        manifest: {
          id: '/',
          name: 'FaixaSegura — Gestão de Combustível & Prova Legal',
          short_name: 'FaixaSegura',
          description: 'Diagnóstico geométrico de faixas (DL 82/2021 e Despacho 675/2026), semáforo IPMA, satélite Sentinel-2 e Auto PDF SHA-256.',
          theme_color: '#14532D',
          background_color: '#F8FAFC',
          display: 'standalone',
          start_url: '/?mode=webapp',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          importScripts: ['/push-sw.js'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,webp,woff2}'],
          globIgnores: ['**/assets/aistudio/**', '**/Paste_*', '**/data/parishes-by-dico.json'],
          runtimeCaching: [
            {
              urlPattern: /^\/data\/parishes-by-dico\.json$/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'faixasegura-parishes-catalog-v1',
                expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 30 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^\/\.well-known\/faixasegura-jwks\.json$/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'faixasegura-jwks-offline-v1',
                expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 30 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern:
                /^https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/(World_Imagery|World_Topo_Map)\/MapServer\/tile\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'faixasegura-map-tiles-v3',
                expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 30 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^https:\/\/[a-d]\.basemaps\.cartocdn\.com\/light_all\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'faixasegura-map-tiles-v3',
                expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 30 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^\/api\/v1\/geo\/dgt-wmts-tile.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'faixasegura-dgt-wmts-sameorigin-v1',
                expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 30 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    resolve: {
      dedupe: ['react', 'react-dom', 'react-is'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
        '@pdavim/agent-harness': path.resolve(
          import.meta.dirname,
          './src/server/harness/pdavimAgentHarness.ts'
        ),
      },
    },
    optimizeDeps: {
      holdUntilCrawlEnd: true,
      entries: ['index.html', 'src/main.tsx', 'src/App.tsx'],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'react-is',
        'fflate',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'jsqr',
        'leaflet',
        'lucide-react',
        'pdf-lib',
        'polygon-clipping',
        'proj4',
        'qrcode',
        'recharts',
      ],
    },
    build: {
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('leaflet')) return 'vendor-leaflet';
              if (id.includes('pdf-lib')) return 'vendor-pdf';
              if (id.includes('qrcode') || id.includes('jsqr')) {
                return 'vendor-qr';
              }
              if (id.includes('recharts') || id.includes('d3-')) return 'vendor-charts';
              if (id.includes('firebase') || id.includes('@firebase')) return 'vendor-firebase';
              if (id.includes('polygon-clipping') || id.includes('proj4')) return 'vendor-geo';
              if (id.includes('lucide-react')) return 'vendor-icons';
              if (id.includes('motion')) return 'vendor-motion';
              if (
                id.includes('/react/') ||
                id.includes('/react-dom/') ||
                id.includes('/scheduler/')
              ) {
                return 'vendor-react';
              }
            }
            return undefined;
          },
        },
      },
    },
    server: {
      allowedHosts: true as const,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
    },
  };
});
