import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import type { Pool } from 'pg';
import {
  buildPublicJwksDocument,
  getOrInitEd25519KeyPair,
  resetCachedEd25519KeysForTest,
  signCanonicalPayloadEd25519,
  verifyCanonicalPayloadEd25519Node,
} from '../server/services/cryptoSigningService.ts';
import {
  apiJsonErrorMiddleware,
  installExpressAsyncErrorForwarding,
} from '../server/middlewares/security.ts';
import {
  isPgPoolConnected,
  markPgPoolSchemaReady,
  verifyPgPostgisConnectivity,
} from '../server/db/pgPool.ts';
import { runPendingSqlMigrations } from '../server/db/migrator.ts';

function writeSshString(payload: Buffer | string): Buffer {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(buf.length, 0);
  return Buffer.concat([lenBuf, buf]);
}

function buildOpenSshEd25519PemFromSeed(seed32: Buffer, pub32: Buffer): string {
  const magic = Buffer.from('openssh-key-v1\0', 'ascii');
  const pubSection = Buffer.concat([writeSshString('ssh-ed25519'), writeSshString(pub32)]);

  const checkInt = Buffer.alloc(4);
  checkInt.writeUInt32BE(0x12345678, 0);
  const priv64 = Buffer.concat([seed32, pub32]);
  const unpaddedInner = Buffer.concat([
    checkInt,
    checkInt,
    writeSshString('ssh-ed25519'),
    writeSshString(pub32),
    writeSshString(priv64),
    writeSshString('faixasegura@prod'),
  ]);
  const padLen = (8 - (unpaddedInner.length % 8)) % 8;
  const padBuf = Buffer.alloc(padLen);
  for (let i = 0; i < padLen; i++) padBuf[i] = i + 1;
  const privSection = Buffer.concat([unpaddedInner, padBuf]);

  const numKeys = Buffer.alloc(4);
  numKeys.writeUInt32BE(1, 0);

  const fullBlob = Buffer.concat([
    magic,
    writeSshString('none'),
    writeSshString('none'),
    writeSshString(Buffer.alloc(0)),
    numKeys,
    writeSshString(pubSection),
    writeSshString(privSection),
  ]);
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${fullBlob.toString('base64')}\n-----END OPENSSH PRIVATE KEY-----`;
}

test('Prod Crash Fix 1: getOrInitEd25519KeyPair decodes quoted, single-line, base64-PEM, JWK, raw seed/DER, OpenSSH, and HKDF secret formats without ERR_OSSL_UNSUPPORTED', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' });
  const seed32 = pkcs8Der.subarray(pkcs8Der.length - 32);
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const pub32 = spkiDer.subarray(spkiDer.length - 32);
  const jwkPriv = privateKey.export({ format: 'jwk' });

  const samplePayload = 'FAIXASEGURA|FS-20261207-PROD|sintra-01|1111|218492310|1540.00|3|2026-12-07T23:06:13.000Z';

  // 1. Docker/Dokploy double-quoted PEM with literal \n
  const quotedEscaped = `"${pkcs8Pem.replace(/\n/g, '\\n')}"`;
  const k1 = getOrInitEd25519KeyPair({ NODE_ENV: 'production', ED25519_PRIVATE_KEY_PEM: quotedEscaped });
  assert.equal(k1.publicKeySpkiPem, spkiPem);

  // 2. Single-line collapsed PEM (no newlines after BEGIN / before END — previously caused ERR_OSSL_UNSUPPORTED)
  const singleLineCollapsed = pkcs8Pem.replace(/\n+/g, ' ').trim();
  const k2 = getOrInitEd25519KeyPair({ NODE_ENV: 'production', ED25519_PRIVATE_KEY_PEM: singleLineCollapsed });
  assert.equal(k2.publicKeySpkiPem, spkiPem);
  assert.equal(k2.detectedFormat, 'PEM_SINGLELINE_NORMALIZED');

  // 3. Base64-wrapped full PEM string
  const b64WrappedPem = Buffer.from(pkcs8Pem, 'utf8').toString('base64');
  const k3 = getOrInitEd25519KeyPair({ NODE_ENV: 'production', ED25519_PRIVATE_KEY_PEM: b64WrappedPem });
  assert.equal(k3.publicKeySpkiPem, spkiPem);
  assert.equal(k3.detectedFormat, 'BASE64_WRAPPED_PEM');

  // 4. JWK JSON string
  const k4 = getOrInitEd25519KeyPair({ NODE_ENV: 'production', ED25519_PRIVATE_KEY_PEM: JSON.stringify(jwkPriv) });
  assert.equal(k4.publicKeySpkiPem, spkiPem);
  assert.equal(k4.detectedFormat, 'JWK_OKP');

  // 5. Raw PKCS#8 base64 (without PEM armor) and raw 32-byte hex seed
  const k5 = getOrInitEd25519KeyPair({
    NODE_ENV: 'production',
    ED25519_PRIVATE_KEY_PEM: pkcs8Der.toString('base64'),
  });
  assert.equal(k5.publicKeySpkiPem, spkiPem);
  const k5Seed = getOrInitEd25519KeyPair({
    NODE_ENV: 'production',
    ED25519_PRIVATE_KEY_PEM: seed32.toString('hex'),
  });
  assert.equal(k5Seed.publicKeySpkiPem, spkiPem);

  // 6. OpenSSH Ed25519 private key (`ssh-keygen -t ed25519`)
  const openSshPem = buildOpenSshEd25519PemFromSeed(seed32, pub32);
  const k6 = getOrInitEd25519KeyPair({ NODE_ENV: 'production', ED25519_PRIVATE_KEY_PEM: openSshPem });
  assert.equal(k6.publicKeySpkiPem, spkiPem);
  assert.equal(k6.detectedFormat, 'OPENSSH_ED25519');

  // 7. Arbitrary passphrase / malformed key + corrupted ED25519_PUBLIC_KEY_PEM -> deterministic HKDF fallback, zero crash
  const fallbackEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    ED25519_PRIVATE_KEY_PEM: 'dokploy-prod-passphrase-secret-2026-not-a-pem',
    ED25519_PUBLIC_KEY_PEM: 'corrupted-or-mismatched-public-key',
  };
  const k7a = getOrInitEd25519KeyPair(fallbackEnv);
  const k7b = getOrInitEd25519KeyPair({ ...fallbackEnv });
  assert.equal(k7a.detectedFormat, 'HKDF_DETERMINISTIC_SECRET');
  assert.equal(k7a.keyId, k7b.keyId, 'HKDF fallback must produce identical deterministic keyId across restarts');
  assert.equal(k7a.publicKeySpkiPem, k7b.publicKeySpkiPem);

  const signed = signCanonicalPayloadEd25519(samplePayload, fallbackEnv);
  assert.equal(
    verifyCanonicalPayloadEd25519Node({
      canonicalPayload: samplePayload,
      signatureHex: signed.signatureHex,
      publicKeySpkiPem: signed.publicKeySpkiPem,
    }),
    true
  );

  const jwks = buildPublicJwksDocument(fallbackEnv);
  assert.equal(jwks.activeKeyId, k7a.keyId);
  assert.equal(jwks.keys.length, 1);
  assert.ok(jwks.keys[0].x.length > 20);

  resetCachedEd25519KeysForTest();
});

test('Prod Crash Fix 2: installExpressAsyncErrorForwarding forwards rejected Express 4 async route promises to apiJsonErrorMiddleware without unhandledRejection', async () => {
  assert.equal(installExpressAsyncErrorForwarding(), true);

  const app = express();
  const router = express.Router();
  router.get('/state-crash-probe', async (_req, _res) => {
    await Promise.resolve();
    throw new Error('Falha assíncrona controlada sem crash');
  });
  app.use('/api', router);
  app.use(['/api', '/.well-known'], apiJsonErrorMiddleware);

  let unhandledFired = false;
  const onUnhandled = () => {
    unhandledFired = true;
  };
  process.once('unhandledRejection', onUnhandled);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const resp = await fetch(`http://127.0.0.1:${addr.port}/api/state-crash-probe`);
    assert.equal(resp.status, 500);
    const body = (await resp.json()) as { error?: string };
    assert.equal(body.error, 'Falha assíncrona controlada sem crash');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(unhandledFired, false, 'Express 4 async rejection must not escape as unhandledRejection');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Prod Crash Fix 3: PostGIS deferReadyMark keeps pool gated until baseline unique index & orthoseg columns finish reconciling', async () => {
  markPgPoolSchemaReady(false);
  const executedSql: string[] = [];

  const mockPool = {
    async query(sql: string) {
      executedSql.push(sql);
      if (sql.includes("table_name = 'user_parcels'")) {
        return { rows: [{ exists: true }], rowCount: 1 };
      }
      if (sql.includes('SELECT version, checksum_sha256 FROM faixasegura.schema_migrations')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ ok: 1 }], rowCount: 1 };
    },
    async connect() {
      return {
        async query(sql: string) {
          executedSql.push(sql);
          return { rows: [], rowCount: 1 };
        },
        release() {},
      };
    },
  } as unknown as Pool;

  const connected = await verifyPgPostgisConnectivity(mockPool, { deferReadyMark: true });
  assert.equal(connected, true);
  assert.equal(isPgPoolConnected(), false, 'Pool must stay gated while migrations are still running');

  const report = await runPendingSqlMigrations({ pool: mockPool });
  assert.equal(report.executed, true);
  assert.ok(
    executedSql.some((s) => s.includes('CREATE UNIQUE INDEX IF NOT EXISTS uq_user_parcels_external_id')),
    'Expected unique index reconciliation on user_parcels.external_id'
  );
  assert.ok(
    executedSql.some((s) => s.includes('ALTER TABLE IF EXISTS orthoseg.processed_tiles')),
    'Expected baseline column reconciliation on orthoseg.processed_tiles'
  );

  markPgPoolSchemaReady(true);
  assert.equal(isPgPoolConnected(), true);
  markPgPoolSchemaReady(false);
});
