import { auth, isFirebaseConfigured } from './firebase.ts';

/**
 * Ephemeral In-Memory Bearer Authentication Client (FS-001).
 * - Uses verified Firebase Auth ID token (`auth.currentUser.getIdToken()`) whenever signed into Google Cloud.
 * - Falls back to an HMAC-signed ephemeral preview session token (`POST /api/v1/auth/preview-session`)
 *   held strictly in JS module memory (NEVER stored in `localStorage` or `sessionStorage`).
 */

interface CachedPreviewToken {
  token: string;
  uid: string;
  expiresAtMs: number;
}

let inMemoryPreviewSession: CachedPreviewToken | null = null;
let inflightSessionPromise: Promise<string> | null = null;

export async function getBearerTokenForApi(preferredDisplayName?: string): Promise<string> {
  if (isFirebaseConfigured && auth?.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) return idToken;
    } catch {
      // Fall back to ephemeral server-signed preview session
    }
  }

  const now = Date.now();
  if (inMemoryPreviewSession && inMemoryPreviewSession.expiresAtMs - 60_000 > now) {
    return inMemoryPreviewSession.token;
  }

  if (inflightSessionPromise) {
    return inflightSessionPromise;
  }

  inflightSessionPromise = (async () => {
    try {
      const resp = await fetch('/api/v1/auth/preview-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: preferredDisplayName || 'Proprietário FaixaSegura',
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
  init?: RequestInit
): Promise<Response> {
  const token = await getBearerTokenForApi();
  const buildHeaders = (bearer: string): Headers => {
    const h = new Headers(init?.headers ?? {});
    if (bearer) {
      h.set('Authorization', `Bearer ${bearer}`);
    }
    return h;
  };

  const firstResp = await fetch(input, {
    ...init,
    headers: buildHeaders(token),
  });

  if (firstResp.status === 401) {
    inMemoryPreviewSession = null;
    const freshToken = await getBearerTokenForApi();
    if (freshToken && freshToken !== token) {
      return fetch(input, {
        ...init,
        headers: buildHeaders(freshToken),
      });
    }
  }

  return firstResp;
}
