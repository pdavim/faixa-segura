import test from 'node:test';
import assert from 'node:assert/strict';
import {
  importWithRetry,
  isDynamicImportFailure,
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
