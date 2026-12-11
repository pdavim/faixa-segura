import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDuplicateViteReactDepHash,
  importWithRetry,
  isDynamicImportFailure,
  isStaleReactModuleMismatchError,
  shouldAttemptStaleChunkPageReload,
} from './lazyWithRetry.tsx';

test('isDynamicImportFailure detects Chrome, Safari, Firefox, and Vite chunk fetch failures', () => {
  assert.equal(
    isDynamicImportFailure(
      new TypeError(
        'Failed to fetch dynamically imported module: https://ais-dev-voxuf3m6b5qwulzxagibsl-242361103933.europe-west2.run.app/src/components/MapZonesView.tsx'
      )
    ),
    true
  );
  assert.equal(
    isDynamicImportFailure(new TypeError('Importing a module script failed.')),
    true
  );
  assert.equal(
    isDynamicImportFailure(new TypeError('error loading dynamically imported module')),
    true
  );
  const chunkErr = new Error('Loading chunk MapZonesView-abc123 failed.');
  chunkErr.name = 'ChunkLoadError';
  assert.equal(isDynamicImportFailure(chunkErr), true);

  assert.equal(isDynamicImportFailure(new ReferenceError('foo is not defined')), false);
  assert.equal(isDynamicImportFailure(null), false);
});

test('importWithRetry retries transient dynamic import failures across container cold-wake and resolves', async () => {
  let attempts = 0;
  const delays: number[] = [];

  const mod = await importWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new TypeError(
          'Failed to fetch dynamically imported module: https://example.run.app/src/components/MapZonesView.tsx'
        );
      }
      return { default: 'MapZonesViewLoaded' };
    },
    {
      retries: 3,
      baseDelayMs: 400,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    }
  );

  assert.equal(mod.default, 'MapZonesViewLoaded');
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [400, 840]);
});

test('importWithRetry immediately rethrows non-network code errors without retrying', async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      importWithRetry(
        async () => {
          attempts += 1;
          throw new ReferenceError('unexpected undefined identifier');
        },
        {
          retries: 3,
          sleepFn: async () => {},
        }
      ),
    /unexpected undefined identifier/
  );
  assert.equal(attempts, 1);
});

test('shouldAttemptStaleChunkPageReload enforces cooldown guard against infinite reload loops', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.equal(shouldAttemptStaleChunkPageReload(mockStorage, 100_000, 25_000), true);
  assert.equal(shouldAttemptStaleChunkPageReload(mockStorage, 110_000, 25_000), false);
  assert.equal(shouldAttemptStaleChunkPageReload(mockStorage, 126_000, 25_000), true);
  assert.equal(shouldAttemptStaleChunkPageReload(null, 130_000, 25_000), false);
});

test('detectDuplicateViteReactDepHash allows Vite 8 single browserHash + single core chunk hash and flags true dual-React splits', () => {
  // Normal Vite 8 (Rolldown): entrypoints share ?v=eebd96e9 and shared chunk uses ?v=2848d54e
  const consistentVite8Session = [
    'https://ais-dev.run.app/node_modules/.vite/deps/react-dom_client.js?v=eebd96e9',
    'https://ais-dev.run.app/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=eebd96e9',
    'https://ais-dev.run.app/node_modules/.vite/deps/react.js?v=eebd96e9',
    'https://ais-dev.run.app/node_modules/.vite/deps/react-4hkZzRew.js?v=2848d54e',
    'https://ais-dev.run.app/node_modules/.vite/deps/react-dom-CRx58tZq.js?v=2848d54e',
    'https://ais-dev.run.app/node_modules/.vite/deps/react-is-CixLYIpk.js?v=2848d54e',
    'https://ais-dev.run.app/node_modules/.vite/deps/leaflet.js?v=99999999',
  ];
  assert.equal(detectDuplicateViteReactDepHash(consistentVite8Session), false);

  // Split entrypoint hashes across dev-server restart without HMR
  const splitEntrypointSession = [
    'https://ais-dev.run.app/node_modules/.vite/deps/react-dom_client.js?v=9bb2fb9f',
    'https://ais-dev.run.app/node_modules/.vite/deps/react.js?v=4d26ff25',
  ];
  assert.equal(detectDuplicateViteReactDepHash(splitEntrypointSession), true);

  // Split React core implementation chunk (dual ReactSharedInternals.H)
  const splitCoreChunkSession = [
    'https://ais-dev.run.app/node_modules/.vite/deps/react-dom_client.js?v=9bb2fb9f',
    'https://ais-dev.run.app/node_modules/.vite/deps/react-4hkZzRew.js?v=9bb2fb9f',
    'https://ais-dev.run.app/node_modules/.vite/deps/react-4hkZzRew.js?v=4d26ff25',
  ];
  assert.equal(detectDuplicateViteReactDepHash(splitCoreChunkSession), true);
});

test('isStaleReactModuleMismatchError recognizes null hook dispatcher crashes caused by duplicate React instances', () => {
  assert.equal(
    isStaleReactModuleMismatchError(
      new TypeError("Cannot read properties of null (reading 'useState')")
    ),
    true
  );
  assert.equal(
    isStaleReactModuleMismatchError(
      new TypeError("Cannot read properties of null (reading 'useRef')")
    ),
    true
  );
  assert.equal(
    isStaleReactModuleMismatchError(
      new Error('Invalid hook call. Hooks can only be called inside of the body of a function component.')
    ),
    true
  );
  assert.equal(
    isStaleReactModuleMismatchError(new TypeError("Cannot read properties of undefined (reading 'map')")),
    false
  );
});

test('importWithRetry triggers a single safe reload when a dual Vite React dep hash is detected', async () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  let reloadCalls = 0;

  const pending = importWithRetry(async () => ({ default: 'TodayCockpitView' }), {
    getResourceUrlsFn: () => [
      'https://ais-dev.run.app/node_modules/.vite/deps/react-dom_client.js?v=9bb2fb9f',
      'https://ais-dev.run.app/node_modules/.vite/deps/react.js?v=4d26ff25',
      'https://ais-dev.run.app/node_modules/.vite/deps/react-4hkZzRew.js?v=11111111',
      'https://ais-dev.run.app/node_modules/.vite/deps/react-4hkZzRew.js?v=4d26ff25',
    ],
    reloadFn: () => {
      reloadCalls += 1;
    },
    storage: mockStorage,
  });

  // Race against a microtask timer to verify importWithRetry holds Suspense while reload runs
  const outcome = await Promise.race([
    pending.then(() => 'RESOLVED'),
    new Promise<string>((resolve) => setTimeout(() => resolve('HOLDING_FOR_RELOAD'), 25)),
  ]);
  assert.equal(reloadCalls, 1);
  assert.equal(outcome, 'HOLDING_FOR_RELOAD');

  // Within cooldown, throws clean sync error instead of looping reloads
  await assert.rejects(
    () =>
      importWithRetry(async () => ({ default: 'MapZonesView' }), {
        getResourceUrlsFn: () => [
          'https://ais-dev.run.app/node_modules/.vite/deps/react-dom_client.js?v=9bb2fb9f',
          'https://ais-dev.run.app/node_modules/.vite/deps/react.js?v=4d26ff25',
        ],
        reloadFn: () => {
          reloadCalls += 1;
        },
        storage: mockStorage,
      }),
    /sincronizar os módulos React/
  );
  assert.equal(reloadCalls, 1);
});
