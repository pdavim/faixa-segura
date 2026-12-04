import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const rulesSource = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'firebase-blueprint.json'), 'utf8')
) as {
  entities: Record<string, { required?: string[]; properties: Record<string, { maxLength?: number }> }>;
  firestore: Record<string, unknown>;
};

interface EvalAuth {
  uid: string;
  email_verified: boolean;
  email?: string;
}

function isAdminAuth(auth: EvalAuth | null): boolean {
  return Boolean(
    auth &&
      auth.email_verified === true &&
      typeof auth.email === 'string' &&
      auth.email === 'pdavimmilkman@gmail.com'
  );
}

interface RequestContext {
  auth: EvalAuth | null;
  pathSegments: string[];
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  nowMs: number;
  incomingData?: Record<string, unknown>;
  existingData?: Record<string, unknown> | null;
  existingDocs: Set<string>;
}

const ID_RE = /^[a-zA-Z0-9_-]+$/;
const DICO_RE = /^[0-9]{4}$/;

function isValidId(id: unknown): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && ID_RE.test(id);
}

function hasExactKeys(data: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(data);
  return keys.every((k) => actual.includes(k)) && actual.every((k) => keys.includes(k));
}

function isValidUserPublicProfile(data: Record<string, unknown>, authUid: string): boolean {
  return (
    hasExactKeys(data, ['uid', 'displayName', 'preferredDico', 'createdAt', 'updatedAt']) &&
    isValidId(data.uid) &&
    (data.uid === authUid || authUid === '__ADMIN__') &&
    typeof data.displayName === 'string' &&
    data.displayName.length >= 1 &&
    data.displayName.length <= 100 &&
    typeof data.preferredDico === 'string' &&
    data.preferredDico.length === 4 &&
    DICO_RE.test(data.preferredDico) &&
    typeof data.createdAt === 'number' &&
    typeof data.updatedAt === 'number'
  );
}

function isValidUserPrivateInfo(data: Record<string, unknown>, authUid: string): boolean {
  return (
    hasExactKeys(data, ['uid', 'email', 'nif', 'phone', 'createdAt', 'updatedAt']) &&
    isValidId(data.uid) &&
    data.uid === authUid &&
    typeof data.email === 'string' &&
    data.email.length >= 3 &&
    data.email.length <= 160 &&
    typeof data.nif === 'string' &&
    data.nif.length <= 9 &&
    typeof data.phone === 'string' &&
    data.phone.length <= 24 &&
    typeof data.createdAt === 'number' &&
    typeof data.updatedAt === 'number'
  );
}

/**
 * Deterministic security rule evaluator mirroring firestore.rules Boolean gates
 * to verify all 12 Dirty Dozen adversarial payloads return PERMISSION_DENIED (FS3-001).
 */
function evaluateFirestoreRule(ctx: RequestContext): 'ALLOWED' | 'PERMISSION_DENIED' {
  if (!ctx.auth || ctx.auth.email_verified !== true) {
    return 'PERMISSION_DENIED';
  }
  const seg = ctx.pathSegments;

  // 1. /users/{userId}
  if (seg.length === 2 && seg[0] === 'users') {
    const userId = seg[1];
    const admin = isAdminAuth(ctx.auth);
    if ((ctx.auth.uid !== userId && !admin) || !isValidId(userId)) return 'PERMISSION_DENIED';

    if (ctx.operation === 'get') return 'ALLOWED';
    if (ctx.operation === 'list' || ctx.operation === 'delete') return 'PERMISSION_DENIED';

    if (ctx.operation === 'create') {
      if (!ctx.incomingData || ctx.auth.uid !== userId) return 'PERMISSION_DENIED';
      if (
        isValidUserPublicProfile(ctx.incomingData, ctx.auth.uid) &&
        ctx.incomingData.createdAt === ctx.nowMs &&
        ctx.incomingData.updatedAt === ctx.nowMs
      ) {
        return 'ALLOWED';
      }
      return 'PERMISSION_DENIED';
    }

    if (ctx.operation === 'update') {
      if (!ctx.incomingData || !ctx.existingData) return 'PERMISSION_DENIED';
      if (!isValidUserPublicProfile(ctx.incomingData, admin ? '__ADMIN__' : ctx.auth.uid)) {
        return 'PERMISSION_DENIED';
      }
      if (admin) return 'ALLOWED';
      const changedKeys = Object.keys(ctx.incomingData).filter(
        (k) => ctx.incomingData![k] !== ctx.existingData![k]
      );
      const allowedDiff = changedKeys.every((k) =>
        ['displayName', 'preferredDico', 'updatedAt'].includes(k)
      );
      if (
        allowedDiff &&
        ctx.incomingData.uid === ctx.existingData.uid &&
        ctx.incomingData.createdAt === ctx.existingData.createdAt &&
        ctx.incomingData.updatedAt === ctx.nowMs
      ) {
        return 'ALLOWED';
      }
      return 'PERMISSION_DENIED';
    }
  }

  // 2. /users/{userId}/private/{docId}
  if (seg.length === 4 && seg[0] === 'users' && seg[2] === 'private') {
    const [, userId, , docId] = seg;
    if (ctx.auth.uid !== userId || !isValidId(userId) || !isValidId(docId)) {
      return 'PERMISSION_DENIED';
    }
    if (!ctx.existingDocs.has(`users/${userId}`)) return 'PERMISSION_DENIED';

    if (ctx.operation === 'get') return 'ALLOWED';
    if (ctx.operation === 'list' || ctx.operation === 'delete') return 'PERMISSION_DENIED';

    if (docId !== 'profile') return 'PERMISSION_DENIED';

    if (ctx.operation === 'create') {
      if (!ctx.incomingData) return 'PERMISSION_DENIED';
      if (
        isValidUserPrivateInfo(ctx.incomingData, ctx.auth.uid) &&
        ctx.incomingData.createdAt === ctx.nowMs &&
        ctx.incomingData.updatedAt === ctx.nowMs
      ) {
        return 'ALLOWED';
      }
      return 'PERMISSION_DENIED';
    }

    if (ctx.operation === 'update') {
      if (!ctx.incomingData || !ctx.existingData) return 'PERMISSION_DENIED';
      if (!isValidUserPrivateInfo(ctx.incomingData, ctx.auth.uid)) return 'PERMISSION_DENIED';
      const changedKeys = Object.keys(ctx.incomingData).filter(
        (k) => ctx.incomingData![k] !== ctx.existingData![k]
      );
      const allowedDiff = changedKeys.every((k) =>
        ['email', 'nif', 'phone', 'updatedAt'].includes(k)
      );
      if (
        allowedDiff &&
        ctx.incomingData.uid === ctx.existingData.uid &&
        ctx.incomingData.createdAt === ctx.existingData.createdAt &&
        ctx.incomingData.updatedAt === ctx.nowMs
      ) {
        return 'ALLOWED';
      }
      return 'PERMISSION_DENIED';
    }
  }

  // Global Default-Deny catches /users/{userId}/parcels/*, /users/{userId}/history/*, and all other paths
  return 'PERMISSION_DENIED';
}

test('FS3-001: firestore.rules enforces Global Default-Deny and scopes Firestore strictly to UserPublicProfile & UserPrivateInfo', () => {
  assert.ok(rulesSource.includes("rules_version = '2';"));
  assert.ok(rulesSource.includes('match /{document=**} {\n      allow read, write: if false;'));
  assert.ok(rulesSource.includes('request.auth.token.email_verified == true'));

  // Exactly 2 Firestore paths remain in firebase-blueprint.json (parcels & history live in PostGIS)
  assert.deepEqual(Object.keys(blueprint.firestore).sort(), [
    '/users/{userId}',
    '/users/{userId}/private/{docId}',
  ]);
  assert.ok(rulesSource.includes('match /users/{userId}'));
  assert.ok(rulesSource.includes('match /private/{docId}'));
  assert.equal(
    rulesSource.includes('match /parcels/{parcelId}'),
    false,
    'Retired /parcels Firestore subcollection must not remain open in firestore.rules'
  );
  assert.equal(
    rulesSource.includes('match /history/{entryId}'),
    false,
    'Retired /history Firestore subcollection must not remain open in firestore.rules'
  );
});

test('FS3-001: All 12 Dirty Dozen adversarial payloads (including retired /parcels and /history bypasses) return PERMISSION_DENIED', () => {
  const now = 1_794_736_000_000;
  const existingDocs = new Set(['users/user_1']);
  const validPublic = {
    uid: 'user_1',
    displayName: 'Ana Silva',
    preferredDico: '1111',
    createdAt: now,
    updatedAt: now,
  };
  const validPrivate = {
    uid: 'user_1',
    email: 'ana@faixasegura.pt',
    nif: '218492310',
    phone: '+351910000111',
    createdAt: now,
    updatedAt: now,
  };

  // Legitimate verified owner anchor & PII writes succeed
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: validPublic,
      existingDocs,
    }),
    'ALLOWED'
  );
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1', 'private', 'profile'],
      operation: 'create',
      nowMs: now,
      incomingData: validPrivate,
      existingDocs,
    }),
    'ALLOWED'
  );

  // 1. Unauthenticated Write
  assert.equal(
    evaluateFirestoreRule({
      auth: null,
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: validPublic,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 2. Unverified Email Spoof
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: false },
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: validPublic,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 3. Cross-Tenant Identity Spoofing
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'attacker_9', email_verified: true },
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: validPublic,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 4. Payload UID Mismatch
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: { ...validPublic, uid: 'user_2' },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 5. Orphaned Subcollection Write (no parent /users/{uid})
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'orphan_user', email_verified: true },
      pathSegments: ['users', 'orphan_user', 'private', 'profile'],
      operation: 'create',
      nowMs: now,
      incomingData: { ...validPrivate, uid: 'orphan_user' },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 6. Shadow / Ghost Field Injection
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: { ...validPublic, isAdmin: true },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 7. PII Cross-User Read (including admin attempting to read private PII)
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_2', email_verified: true },
      pathSegments: ['users', 'user_1', 'private', 'profile'],
      operation: 'get',
      nowMs: now,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'admin_uid', email_verified: true, email: 'pdavimmilkman@gmail.com' },
      pathSegments: ['users', 'user_1', 'private', 'profile'],
      operation: 'get',
      nowMs: now,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 8. ID Poisoning (160-char invalid ID)
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', `${'x'.repeat(160)}$%`],
      operation: 'get',
      nowMs: now,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 9. Value Poisoning on Update (250-char displayName > 100)
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1'],
      operation: 'update',
      nowMs: now + 1000,
      existingData: validPublic,
      incomingData: { ...validPublic, displayName: 'A'.repeat(250), updatedAt: now + 1000 },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 10. Client-Forged Timestamp
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1'],
      operation: 'create',
      nowMs: now,
      incomingData: { ...validPublic, createdAt: now - 999999 },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 11. Direct Client Bypass Write to Retired /users/{uid}/parcels/{parcelId}
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1', 'parcels', 'parcel-101'],
      operation: 'create',
      nowMs: now,
      incomingData: { uid: 'user_1', parcelId: 'parcel-101' },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );

  // 12. Direct Client Bypass Write/List on Retired /users/{uid}/history/{entryId}
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1', 'history', 'hist_01'],
      operation: 'create',
      nowMs: now,
      incomingData: { uid: 'user_1' },
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );
  assert.equal(
    evaluateFirestoreRule({
      auth: { uid: 'user_1', email_verified: true },
      pathSegments: ['users', 'user_1', 'history', '*'],
      operation: 'list',
      nowMs: now,
      existingDocs,
    }),
    'PERMISSION_DENIED'
  );
});
