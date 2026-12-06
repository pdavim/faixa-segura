import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  deleteUser,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  ParcelRecord,
  PirLevel,
  UserAccountProfile,
  UserHistoryCategory,
  UserHistoryRecord,
} from '../types/domain.ts';

interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
  oAuthClientId?: string;
  recaptchaSiteKey?: string;
}

const bundledConfigs = (
  typeof import.meta.glob === 'function'
    ? import.meta.glob('../../firebase-applet-config.json', {
        eager: true,
        import: 'default',
      })
    : {}
) as Record<string, Partial<FirebaseAppletConfig>>;

const fileConfig: Partial<FirebaseAppletConfig> = Object.values(bundledConfigs)[0] ?? {};
const env = ((import.meta as { env?: Record<string, string | undefined> }).env ?? {}) as Record<
  string,
  string | undefined
>;

const firebaseConfig: FirebaseAppletConfig = {
  projectId: env.VITE_FIREBASE_PROJECT_ID || fileConfig.projectId || 'demo-faixasegura',
  appId: env.VITE_FIREBASE_APP_ID || fileConfig.appId || '1:000000000000:web:000000000000',
  apiKey: env.VITE_FIREBASE_API_KEY || fileConfig.apiKey || '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || fileConfig.authDomain || 'localhost',
  firestoreDatabaseId: env.VITE_FIREBASE_DATABASE_ID || fileConfig.firestoreDatabaseId || '(default)',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || fileConfig.storageBucket || '',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || fileConfig.messagingSenderId || '',
};

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey);

const app = isFirebaseConfigured ? initializeApp(firebaseConfig) : null;
export const db = app
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : (null as unknown as ReturnType<typeof getFirestore>);
export const auth = app
  ? getAuth(app)
  : (null as unknown as ReturnType<typeof getAuth>);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Validate connection to Firestore on boot per Firebase Integration specification
async function testConnection(): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// Blueprint-synchronized defensive sanitization helpers (UserPublicProfile + UserPrivateInfo)
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

function sanitizeSafeId(raw: string, fallbackPrefix = 'id'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  if (cleaned.length >= 1 && SAFE_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}-${Date.now()}`;
}

function clampString(
  val: string | undefined | null,
  minLen: number,
  maxLen: number,
  fallback: string
): string {
  const trimmed = (val ?? '').trim();
  const base = trimmed.length >= minLen ? trimmed : fallback;
  return base.slice(0, maxLen);
}

function sanitizeDico(raw: string | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length === 4 ? digits : '1111';
}

export function subscribeAuthState(
  authInstance: typeof auth,
  callback: (user: User | null) => void
): Unsubscribe {
  if (!isFirebaseConfigured || !authInstance) {
    queueMicrotask(() => callback(null));
    return () => {};
  }
  return onAuthStateChanged(authInstance, callback);
}

export { subscribeAuthState as onAuthStateChanged, type User };

export async function signInWithGooglePopup(): Promise<User> {
  if (!isFirebaseConfigured || !auth) {
    throw new Error(
      'Autenticação Google não configurada nesta instância Docker (defina VITE_FIREBASE_API_KEY).'
    );
  }
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function signOutCurrentUser(): Promise<void> {
  if (!isFirebaseConfigured || !auth) return;
  await signOut(auth);
}

/**
 * FS3-018: Client-side Firebase Auth user deletion for RGPD Art.º 17.º ("Direito ao Esquecimento").
 * Avoids server-side `firebase-admin` IAM calls that are unavailable on Google-hosted Starter Tier projects.
 */
export async function deleteCurrentFirebaseAuthUser(): Promise<{
  deleted: boolean;
  requiresRecentLogin: boolean;
}> {
  if (!isFirebaseConfigured || !auth?.currentUser) {
    return { deleted: false, requiresRecentLogin: false };
  }
  try {
    await deleteUser(auth.currentUser);
    return { deleted: true, requiresRecentLogin: false };
  } catch (error) {
    const code = (error as { code?: string })?.code ?? '';
    if (code === 'auth/requires-recent-login') {
      await signOut(auth).catch(() => {});
      return { deleted: false, requiresRecentLogin: true };
    }
    await signOut(auth).catch(() => {});
    return { deleted: false, requiresRecentLogin: false };
  }
}

/**
 * FS3-001: Firebase Firestore is strictly scoped to the user identity anchor (/users/{uid})
 * and isolated PII contact profile (/users/{uid}/private/profile).
 * All geospatial parcels, certificates, quotes, escrow, and audit trails are persisted
 * exclusively in PostgreSQL/PostGIS via the canonical `/api/*` backend.
 */
export async function ensureUserAnchorAndProfile(
  user: User,
  defaultDico = '1111'
): Promise<UserAccountProfile> {
  const uid = sanitizeSafeId(user.uid, 'usr');
  const publicPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/profile`;

  const publicRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'profile');

  let publicSnap;
  try {
    publicSnap = await getDoc(publicRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, publicPath);
  }

  const displayName = clampString(
    user.displayName || user.email?.split('@')[0],
    1,
    100,
    'Proprietário FaixaSegura'
  );
  const email = clampString(user.email, 3, 160, 'utilizador@faixasegura.pt');
  const preferredDico = sanitizeDico(defaultDico);

  if (!publicSnap.exists()) {
    try {
      const batch = writeBatch(db);
      batch.set(publicRef, {
        uid,
        displayName,
        preferredDico,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(privateRef, {
        uid,
        email,
        nif: '',
        phone: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, publicPath);
    }

    return {
      uid,
      displayName,
      email,
      preferredDico,
      nif: '',
      phone: '',
    };
  }

  let privateSnap;
  try {
    privateSnap = await getDoc(privateRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, privatePath);
  }

  const pubData = publicSnap.data();
  const privData = privateSnap.exists() ? privateSnap.data() : null;

  if (!privData) {
    try {
      await setDoc(privateRef, {
        uid,
        email,
        nif: '',
        phone: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, privatePath);
    }
  }

  return {
    uid,
    displayName: typeof pubData?.displayName === 'string' ? pubData.displayName : displayName,
    preferredDico:
      typeof pubData?.preferredDico === 'string' ? pubData.preferredDico : preferredDico,
    email: typeof privData?.email === 'string' ? privData.email : email,
    nif: typeof privData?.nif === 'string' ? privData.nif : '',
    phone: typeof privData?.phone === 'string' ? privData.phone : '',
  };
}

export async function updateUserContactProfile(params: {
  uid: string;
  displayName: string;
  preferredDico: string;
  email: string;
  nif: string;
  phone: string;
}): Promise<void> {
  const uid = sanitizeSafeId(params.uid, 'usr');
  const publicPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/profile`;

  const cleanName = clampString(params.displayName, 1, 100, 'Proprietário FaixaSegura');
  const cleanDico = sanitizeDico(params.preferredDico);
  const cleanEmail = clampString(params.email, 3, 160, 'utilizador@faixasegura.pt');
  const cleanNif = params.nif.replace(/\D/g, '').slice(0, 9);
  const cleanPhone = params.phone.trim().slice(0, 24);

  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: cleanName,
      preferredDico: cleanDico,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, publicPath);
  }

  try {
    await updateDoc(doc(db, 'users', uid, 'private', 'profile'), {
      email: cleanEmail,
      nif: cleanNif,
      phone: cleanPhone,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, privatePath);
  }
}

export interface CreateHistoryEntryInput {
  uid: string;
  category: UserHistoryCategory;
  title: string;
  parcelId: string;
  parcelLabel: string;
  municipality: string;
  referenceCode: string;
  areaM2: number;
  pirLevel: PirLevel;
  soilMoisturePct: number;
  summary: string;
}

/**
 * FS3-001: Direct client Firestore writes to `/users/{uid}/history` and `/users/{uid}/parcels`
 * have been retired to eliminate dual-source split-brain. Canonical persistence lives in
 * PostgreSQL/PostGIS via `/api/parcels` and `/api/v1/account/audit-log`.
 */
export async function recordUserHistoryEntry(input: CreateHistoryEntryInput): Promise<string> {
  const uid = sanitizeSafeId(input.uid, 'usr');
  return sanitizeSafeId(`hist-${uid.slice(0, 8)}-${Date.now()}`, 'hist');
}

export async function syncHistoryEntryToCloud(
  _uidRaw: string,
  _entry: UserHistoryRecord
): Promise<void> {
  // Delegated to canonical PostgreSQL/PostGIS audit trail (/api/v1/account/audit-log).
}

export async function saveUserParcelToCloud(
  _uidRaw: string,
  _parcel: ParcelRecord
): Promise<void> {
  // Delegated exclusively to syncWorkspaceParcelToCanonicalApi (/api/parcels -> PostGIS EPSG:3763).
}

export async function deleteUserParcelFromCloud(
  _uidRaw: string,
  _parcelIdRaw: string
): Promise<void> {
  // Delegated exclusively to DELETE /api/parcels/:id -> PostGIS EPSG:3763.
}

export async function archiveUserHistoryEntry(
  _uidRaw: string,
  _entryIdRaw: string
): Promise<void> {
  // Local/canonical history archive state managed via workspace store + PostGIS audit log.
}

export async function deleteUserHistoryEntry(
  _uidRaw: string,
  _entryIdRaw: string
): Promise<void> {
  // Local/canonical history deletion managed via workspace store + GDPR Art. 17 endpoint.
}

export function subscribeToUserHistory(
  _uidRaw: string,
  _onItems: (records: UserHistoryRecord[]) => void,
  _onErrorCallback?: (message: string) => void
): Unsubscribe {
  // FS3-001: Zero Firestore listener on retired `/users/{uid}/history` subcollection.
  return () => {};
}
