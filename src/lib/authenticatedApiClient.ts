import { auth, isFirebaseConfigured } from './firebase.ts';

/**
 * Canonical Authenticated API Client (`FS3-006` & `FS-001`).
 * - Attaches verified Firebase Auth ID token (`auth.currentUser.getIdToken()`) whenever signed in.
 * - Falls back to an HMAC-signed ephemeral preview session token (`POST /api/v1/auth/preview-session`)
 *   held strictly in JS module memory (NEVER stored in `localStorage` or `sessionStorage`).
 * - Attaches `X-Requested-With: FaixaSegura-SPA` on all requests and a deterministic UUIDv4
 *   `Idempotency-Key` on mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`).
 * - Automatically retries once on `401 Unauthorized` after forcing `getIdToken(true)` refresh.
 */

export const SPA_CSRF_HEADER_NAME = 'X-Requested-With';
export const SPA_CSRF_HEADER_VALUE = 'FaixaSegura-SPA';
export const IDEMPOTENCY_HEADER_NAME = 'Idempotency-Key';

const MUTATING_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface CachedPreviewToken {
  token: string;
  uid: string;
  expiresAtMs: number;
}

export interface BearerTokenOptions {
  preferredDisplayName?: string;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}

let inMemoryPreviewSession: CachedPreviewToken | null = null;
let inflightSessionPromise: Promise<string> | null = null;

export function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function clearInMemoryPreviewSession(): void {
  inMemoryPreviewSession = null;
  inflightSessionPromise = null;
}

export async function getBearerTokenForApi(
  options?: string | BearerTokenOptions
): Promise<string> {
  const normalized: BearerTokenOptions =
    typeof options === 'string' ? { preferredDisplayName: options } : (options ?? {});
  const forceRefresh = Boolean(normalized.forceRefresh);
  const fetchFn = normalized.fetchImpl ?? fetch;

  if (isFirebaseConfigured && auth?.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken(forceRefresh);
      if (idToken) return idToken;
    } catch {
      // Fall back to ephemeral server-signed preview session when Firebase token refresh fails offline
    }
  }

  if (forceRefresh) {
    inMemoryPreviewSession = null;
  }

  const now = Date.now();
  if (inMemoryPreviewSession && inMemoryPreviewSession.expiresAtMs - 60_000 > now) {
    return inMemoryPreviewSession.token;
  }

  if (inflightSessionPromise && !forceRefresh) {
    return inflightSessionPromise;
  }

  inflightSessionPromise = (async () => {
    try {
      const resp = await fetchFn('/api/v1/auth/preview-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [SPA_CSRF_HEADER_NAME]: SPA_CSRF_HEADER_VALUE,
          [IDEMPOTENCY_HEADER_NAME]: generateUuidV4(),
        },
        body: JSON.stringify({
          displayName: normalized.preferredDisplayName || 'Proprietário FaixaSegura',
        }),
      });
      if (!resp.ok) {
        return '';
      }
      const data = (await resp.json()) as {
        token?: string;
        uid?: string;
        expiresAtIso?: string;
      };
      if (data.token) {
        const expMs = data.expiresAtIso
          ? new Date(data.expiresAtIso).getTime()
          : Date.now() + 3_600_000;
        inMemoryPreviewSession = {
          token: data.token,
          uid: data.uid ?? 'preview-owner',
          expiresAtMs: Number.isFinite(expMs) ? expMs : Date.now() + 3_600_000,
        };
        return data.token;
      }
      return '';
    } catch {
      return '';
    } finally {
      inflightSessionPromise = null;
    }
  })();

  return inflightSessionPromise;
}

export async function authFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const method = String(init?.method ?? 'GET').toUpperCase();
  const isMutating = MUTATING_HTTP_METHODS.has(method);
  const callerHeaders = new Headers(init?.headers ?? {});
  const stableIdempotencyKey = isMutating
    ? callerHeaders.get(IDEMPOTENCY_HEADER_NAME) || generateUuidV4()
    : null;

  const buildHeaders = (bearer: string): Headers => {
    const h = new Headers(init?.headers ?? {});
    if (!h.has(SPA_CSRF_HEADER_NAME)) {
      h.set(SPA_CSRF_HEADER_NAME, SPA_CSRF_HEADER_VALUE);
    }
    if (stableIdempotencyKey && !h.has(IDEMPOTENCY_HEADER_NAME)) {
      h.set(IDEMPOTENCY_HEADER_NAME, stableIdempotencyKey);
    }
    if (bearer) {
      h.set('Authorization', `Bearer ${bearer}`);
    }
    return h;
  };

  const token = await getBearerTokenForApi({ fetchImpl });
  const firstResp = await fetchImpl(input, {
    ...init,
    headers: buildHeaders(token),
  });

  if (firstResp.status === 401) {
    inMemoryPreviewSession = null;
    const freshToken = await getBearerTokenForApi({ forceRefresh: true, fetchImpl });
    if (freshToken) {
      return fetchImpl(input, {
        ...init,
        headers: buildHeaders(freshToken),
      });
    }
  }

  return firstResp;
}
