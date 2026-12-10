import crypto from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';

/**
 * Server-Side Authentication, Rate Limiting, Input Validation & Webhook Security (FS-001, FS-003, FS-035).
 * Supports:
 *  1. Verified Firebase ID Tokens (RS256 signature checked against Google Identity Toolkit X.509 certs)
 *  2. Ephemeral HMAC-SHA256 Preview/Local Session Tokens minted by `POST /api/v1/auth/preview-session`
 *     (stored strictly in client JS memory — never in localStorage).
 */

export interface AuthenticatedActor {
  uid: string;
  email?: string;
  isAdmin: boolean;
  authSource: 'FIREBASE_ID_TOKEN' | 'PREVIEW_MEMORY_SESSION';
}

declare global {
  namespace Express {
    interface Request {
      actor?: AuthenticatedActor;
    }
  }
}

const ADMIN_EMAIL = 'pdavimmilkman@gmail.com';
const previewSessionSecret: Buffer = process.env.SESSION_HMAC_SECRET?.trim()
  ? Buffer.from(process.env.SESSION_HMAC_SECRET.trim(), 'utf8')
  : crypto.randomBytes(32);

function resolveFirebaseProjectId(): string {
  if (process.env.VITE_FIREBASE_PROJECT_ID?.trim()) {
    return process.env.VITE_FIREBASE_PROJECT_ID.trim();
  }
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (raw.projectId) return raw.projectId;
    }
  } catch {
    // Ignore read errors
  }
  return 'manager-73bf2';
}

interface GoogleCertCache {
  expiresAtMs: number;
  certs: Record<string, string>;
}
let googleCertCache: GoogleCertCache | null = null;

async function fetchGoogleSecureTokenCerts(): Promise<Record<string, string>> {
  if (googleCertCache && googleCertCache.expiresAtMs > Date.now()) {
    return googleCertCache.certs;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3200);
  try {
    const resp = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: ctrl.signal }
    );
    if (!resp.ok) return googleCertCache?.certs ?? {};
    const certs = (await resp.json()) as Record<string, string>;
    googleCertCache = {
      expiresAtMs: Date.now() + 50 * 60_000,
      certs,
    };
    return certs;
  } catch {
    return googleCertCache?.certs ?? {};
  } finally {
    clearTimeout(timer);
  }
}

function base64UrlDecodeToBuffer(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

export function mintPreviewSessionToken(params?: {
  requestedUid?: string;
  displayName?: string;
}): { token: string; uid: string; expiresAtIso: string } {
  const rawUid = params?.requestedUid?.trim() || '';
  const safeUid =
    rawUid && /^[a-zA-Z0-9_-]{3,64}$/.test(rawUid)
      ? rawUid
      : `preview_${crypto.randomBytes(8).toString('hex')}`;
  const expSec = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payloadJson = JSON.stringify({
    v: 1,
    typ: 'FS_PREVIEW_SESSION',
    uid: safeUid,
    name: (params?.displayName || 'Sessão Operacional').slice(0, 80),
    exp: expSec,
  });
  const payloadB64 = Buffer.from(payloadJson, 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', previewSessionSecret)
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `fsps.${payloadB64}.${sigB64}`,
    uid: safeUid,
    expiresAtIso: new Date(expSec * 1000).toISOString(),
  };
}

export function verifyPreviewSessionToken(token: string): AuthenticatedActor | null {
  if (!token.startsWith('fsps.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', previewSessionSecret)
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecodeToBuffer(payloadB64).toString('utf8')) as {
      typ?: string;
      uid?: string;
      exp?: number;
    };
    if (parsed.typ !== 'FS_PREVIEW_SESSION' || !parsed.uid) return null;
    if (!parsed.exp || parsed.exp * 1000 <= Date.now()) return null;
    return {
      uid: parsed.uid,
      isAdmin: false,
      authSource: 'PREVIEW_MEMORY_SESSION',
    };
  } catch {
    return false as never;
  }
}

export async function verifyFirebaseJwtIdToken(idToken: string): Promise<AuthenticatedActor | null> {
  const segments = idToken.split('.');
  if (segments.length !== 3) return null;
  try {
    const header = JSON.parse(base64UrlDecodeToBuffer(segments[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;

    const payload = JSON.parse(base64UrlDecodeToBuffer(segments[1]).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
    };

    const projectId = resolveFirebaseProjectId();
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    if (!payload.exp || payload.exp <= nowSec - 30) return null;

    const certs = await fetchGoogleSecureTokenCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${segments[0]}.${segments[1]}`);
    verifier.end();
    const sigValid = verifier.verify(certPem, base64UrlDecodeToBuffer(segments[2]));
    if (!sigValid) return null;

    const emailLower = payload.email?.toLowerCase();
    const isAdmin = emailLower === ADMIN_EMAIL && Boolean(payload.email_verified);
    return {
      uid: payload.sub,
      email: payload.email,
      isAdmin,
      authSource: 'FIREBASE_ID_TOKEN',
    };
  } catch {
    return null;
  }
}

export async function resolveBearerActor(authHeader?: string): Promise<AuthenticatedActor | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken || rawToken.length > 4096) return null;

  if (rawToken.startsWith('fsps.')) {
    return verifyPreviewSessionToken(rawToken);
  }
  return verifyFirebaseJwtIdToken(rawToken);
}

export async function requireAuthenticatedActor(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const actor = await resolveBearerActor(req.headers.authorization);
  if (!actor) {
    res.status(401).json({
      error: 'Sessão não autenticada. Inicie sessão ou atualize a página para continuar.',
      code: 'AUTH_REQUIRED',
    });
    return;
  }
  req.actor = actor;
  next();
}

export function verifyTelegramWebhookSecret(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const configuredSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!configuredSecret) {
    res.status(503).json({
      error: 'Webhook Telegram desativado até definir TELEGRAM_WEBHOOK_SECRET no servidor.',
    });
    return;
  }
  const receivedHeader = String(req.headers['x-telegram-bot-api-secret-token'] || '');
  const a = Buffer.from(receivedHeader, 'utf8');
  const b = Buffer.from(configuredSecret, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Assinatura X-Telegram-Bot-Api-Secret-Token inválida.' });
    return;
  }
  next();
}

export function resolveTrustProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.TRUST_PROXY_HOPS ?? 1);
  if (!Number.isFinite(raw) || raw < 1) return 1;
  return Math.min(10, Math.floor(raw));
}

function cleanForwardedNodeCandidate(rawNode: string): string | null {
  let token = rawNode.trim();
  if (!token) return null;
  if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
    token = token.slice(1, -1).trim();
  }
  if (!token || token.toLowerCase() === 'unknown' || token.startsWith('_')) {
    return null;
  }

  // RFC 7239 bracketed IPv6 with optional port: [2001:db8:cafe::17]:4711
  if (token.startsWith('[')) {
    const closeIdx = token.indexOf(']');
    if (closeIdx <= 1) return null;
    token = token.slice(1, closeIdx);
  } else {
    // Unbracketed IPv4 with optional port: 192.0.2.60:47011 (only strip when single colon)
    const firstColon = token.indexOf(':');
    const lastColon = token.lastIndexOf(':');
    if (firstColon > 0 && firstColon === lastColon) {
      token = token.slice(0, firstColon);
    }
  }

  // Strip optional IPv6 zone identifier (%eth0)
  const zoneIdx = token.indexOf('%');
  if (zoneIdx > 0) {
    token = token.slice(0, zoneIdx);
  }

  return isIP(token) !== 0 ? token : null;
}

export function parseForwardedHeaderClientIp(
  forwardedHeader: string | string[] | undefined,
  trustProxyHops = 1
): string | null {
  if (!forwardedHeader) return null;
  const joined = Array.isArray(forwardedHeader) ? forwardedHeader.join(', ') : forwardedHeader;
  if (!joined.trim()) return null;

  const segments = joined.split(',');
  const extractedIps: string[] = [];
  for (const seg of segments) {
    const match = /(?:^|;)\s*for\s*=\s*("[^"]+"|[^\s;,]+)/i.exec(seg);
    if (!match?.[1]) continue;
    const cleaned = cleanForwardedNodeCandidate(match[1]);
    if (cleaned) {
      extractedIps.push(cleaned);
    }
  }

  if (extractedIps.length === 0) return null;
  const hops = Math.max(1, Math.floor(trustProxyHops));
  const trustedIndex = Math.max(0, extractedIps.length - hops);
  return extractedIps[trustedIndex] ?? null;
}

export function resolveTrustedClientIp(
  req: Request,
  trustProxyHops = resolveTrustProxyHops()
): string {
  const socketIp = req.socket?.remoteAddress;
  if (req.ip && req.ip !== socketIp && isIP(req.ip) !== 0) {
    return req.ip;
  }

  const forwardedIp = parseForwardedHeaderClientIp(req.headers.forwarded, trustProxyHops);
  if (forwardedIp) {
    return forwardedIp;
  }

  if (req.ip && isIP(req.ip) !== 0) {
    return req.ip;
  }

  if (socketIp && isIP(socketIp) !== 0) {
    return socketIp;
  }

  return '127.0.0.1';
}

export function rateLimitKeyGenerator(req: Request): string {
  const resolvedIp = resolveTrustedClientIp(req) || (req.ip && isIP(req.ip) !== 0 ? req.ip : '127.0.0.1');
  return ipKeyGenerator(resolvedIp, 56);
}

// Rate Limiters (FS-003)
export const apiGeneralLimiter = rateLimit({
  windowMs: 60_000,
  limit: 240,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: rateLimitKeyGenerator,
  skip: (req: Request) =>
    req.method === 'GET' &&
    (req.path.startsWith('/v1/geo/dgt-ortos-wms') ||
      req.path.startsWith('/v1/geo/dgt-wmts-tile') ||
      req.path.startsWith('/v1/tiles/')),
  message: { error: 'Limite de pedidos atingido. Aguarde alguns segundos.' },
});

export const mutationLimiter = rateLimit({
  windowMs: 60_000,
  limit: 45,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: rateLimitKeyGenerator,
  message: { error: 'Demasiadas alterações por minuto. Aguarde um momento.' },
});

export const aiHeavyLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: rateLimitKeyGenerator,
  message: { error: 'Limite de análises IA/CV por minuto atingido. Aguarde alguns segundos.' },
});

// Zod Validation Schemas (FS-003)
export const LatLonSchema = z.object({
  lat: z.number().min(32).max(43.5),
  lon: z.number().min(-32).max(-5.5),
});

export const ParcelBodySchema = z
  .object({
    id: z.string().max(128).optional(),
    label: z.string().trim().min(2).max(140),
    dico: z.string().trim().max(8).optional(),
    parish: z.string().trim().max(120).optional(),
    district: z.string().trim().max(80).optional(),
    matrixArticle: z.string().trim().max(80).optional(),
    bupiRggId: z.string().trim().max(80).optional(),
    landClass: z.enum(['FOREST_SCRUB', 'AGRICULTURE', 'URBAN_BUILT', 'URBAN_GARDEN']).optional(),
    avgSlopePct: z.number().min(0).max(120).optional(),
    hasEredesLine: z.boolean().optional(),
    hasProtectedOaks: z.boolean().optional(),
    userNotes: z.string().max(2500).optional(),
    vertices: z.array(LatLonSchema).min(3).max(2500),
    clientRevision: z.number().int().min(0).optional(),
  })
  .passthrough();

export const ParcelUpdateBodySchema = ParcelBodySchema.partial().passthrough();

export const CertificateIssueSchema = z
  .object({
    parcelId: z.string().trim().min(2).max(128),
    ownerName: z.string().trim().min(2).max(140),
    ownerNif: z.string().trim().min(9).max(16),
    pirLevelAtWork: z.number().int().min(1).max(5).optional(),
    executionMode: z.enum(['CONTRACTOR', 'SELF']).optional(),
    contractorName: z.string().max(160).optional(),
    contractorNif: z.string().max(16).optional(),
    invoiceRef: z.string().max(80).optional(),
  })
  .passthrough();

export const NeighborComplaintSchema = z
  .object({
    parcelId: z.string().trim().max(128).optional(),
    complainantName: z.string().trim().min(2).max(140),
    complainantNif: z.string().trim().min(9).max(16),
    complainantAddress: z.string().max(220).optional(),
    complainantPhone: z.string().max(32).optional(),
    complainantEmail: z.string().max(140).optional(),
  })
  .passthrough();

export const QuoteCreateSchema = z
  .object({
    parcelId: z.string().trim().max(128).optional(),
    ownerName: z.string().trim().min(2).max(140),
    ownerPhone: z.string().trim().min(6).max(32),
    preferredWindow: z.string().max(80).optional(),
    includeDebrisRemoval: z.boolean().optional(),
  })
  .passthrough();

export const ProviderCreateSchema = z
  .object({
    companyName: z.string().trim().min(2).max(160),
    nif: z.string().trim().min(9).max(16),
    caeCode: z.string().trim().max(12).optional(),
    phoneWhatsapp: z.string().trim().min(6).max(32),
    email: z.string().trim().max(140).optional(),
    hasRcInsurance: z.boolean(),
    hasSparkArrestor: z.boolean().optional(),
    hasIcnfOakCredential: z.boolean().optional(),
    icnfOperatorCode: z.string().max(40).optional(),
    rcInsurancePolicyNumber: z.string().max(60).optional(),
    minAreaM2: z.number().min(50).max(1_000_000).optional(),
  })
  .passthrough();

export function validateZodBody<T extends z.ZodTypeAny>(schema: T) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      res.status(400).json({
        error: `Dados inválidos (${firstIssue?.path.join('.') || 'corpo'}): ${firstIssue?.message || 'verifique os campos preenchidos'}.`,
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

/**
 * FS-003: Maximum B2C parcel polygon area cap (50 hectares = 500,000 m²)
 * Prevents CPU/RAM DoS via giant continental polygons on boolean/CV endpoints.
 */
export const MAX_B2C_PARCEL_AREA_M2 = 500_000;

export function estimateWgs84PolygonAreaM2(
  vertices: Array<{ lat: number; lon: number }>
): number {
  if (!Array.isArray(vertices) || vertices.length < 3) return 0;
  const meanLatRad =
    (vertices.reduce((sum, v) => sum + v.lat, 0) / vertices.length) * (Math.PI / 180);
  const mPerDegLat = 111_132.95;
  const mPerDegLon = 111_319.49 * Math.cos(meanLatRad);

  let area2 = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const ax = a.lon * mPerDegLon;
    const ay = a.lat * mPerDegLat;
    const bx = b.lon * mPerDegLon;
    const by = b.lat * mPerDegLat;
    area2 += ax * by - bx * ay;
  }
  return Math.abs(area2) * 0.5;
}

export function enforceParcelMaxArea50Ha(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const vertices = (req.body as { vertices?: Array<{ lat: number; lon: number }> })?.vertices;
  if (!Array.isArray(vertices) || vertices.length < 3) {
    next();
    return;
  }
  const areaM2 = estimateWgs84PolygonAreaM2(vertices);
  if (areaM2 > MAX_B2C_PARCEL_AREA_M2) {
    res.status(400).json({
      error: `Área do polígono (${(areaM2 / 10_000).toFixed(1)} ha) excede o limite de 50 ha por parcela no plano B2C. Divida o prédio por secção cadastral.`,
      code: 'PARCEL_AREA_LIMIT_EXCEEDED',
      maxAreaHa: 50,
    });
    return;
  }
  next();
}

/**
 * FS2-005: Explicit Content-Security-Policy & Hardened HTTP Response Headers.
 * Note: Intentionally omits X-Frame-Options and restrictive frame-ancestors so
 * embedded iframe previews work seamlessly while blocking XSS/object injection.
 */
export function buildContentSecurityPolicyHeader(isProduction = process.env.NODE_ENV === 'production'): string {
  const scriptSrc = isProduction
    ? "script-src 'self' 'unsafe-inline' blob: https://apis.google.com https://www.gstatic.com"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://apis.google.com https://www.gstatic.com";

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    [
      "connect-src 'self' ws: wss: blob: data:",
      'https://*.dgterritorio.gov.pt',
      'https://*.ipma.pt',
      'https://*.icnf.pt',
      'https://*.prociv.pt',
      'https://*.apiaberta.pt',
      'https://*.open-meteo.com',
      'https://*.openstreetmap.org',
      'https://*.arcgisonline.com',
      'https://*.basemaps.cartocdn.com',
      'https://api.mapbox.com',
      'https://*.tiles.mapbox.com',
      'https://*.googleapis.com',
      'https://*.firebaseio.com',
      'https://*.firebaseapp.com',
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.google.com',
      'https://e-redes.opendatasoft.com',
      'https://*.copernicus.eu',
      'https://api.stripe.com',
      'https://overpass-api.de',
    ].join(' '),
    "worker-src 'self' blob:",
    "media-src 'self' blob: mediastream:",
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://checkout.stripe.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://checkout.stripe.com",
  ].join('; ');
}

export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
} as const;

export function securityHeadersAndCspMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader('Content-Security-Policy', buildContentSecurityPolicyHeader());
  res.setHeader(
    'Cross-Origin-Opener-Policy',
    CROSS_ORIGIN_ISOLATION_HEADERS['Cross-Origin-Opener-Policy']
  );
  res.setHeader(
    'Cross-Origin-Embedder-Policy',
    CROSS_ORIGIN_ISOLATION_HEADERS['Cross-Origin-Embedder-Policy']
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
  next();
}

/**
 * Constant-time B2B InsurTech & Mortgage Underwriting API Key Verifier (`FS2-057`):
 * Hashes both candidate and configured keys from `INSURTECH_B2B_API_KEYS` (comma-separated)
 * with SHA-256 before `crypto.timingSafeEqual` so key count/length never leaks timing signals.
 */
export function verifyB2bInsurtechApiKeyValue(
  candidateKey: string | undefined,
  configuredKeysCsv: string | undefined = process.env.INSURTECH_B2B_API_KEYS
): { configured: boolean; valid: boolean; matchedKeySlot: number } {
  const configuredList = String(configuredKeysCsv || '')
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k.length >= 12);

  if (configuredList.length === 0) {
    return { configured: false, valid: false, matchedKeySlot: -1 };
  }

  const cleanCandidate = String(candidateKey || '').trim();
  if (!cleanCandidate || cleanCandidate.length > 512) {
    return { configured: true, valid: false, matchedKeySlot: -1 };
  }

  const candidateDigest = crypto.createHash('sha256').update(cleanCandidate, 'utf8').digest();
  let matchedSlot = -1;
  for (let i = 0; i < configuredList.length; i++) {
    const allowedDigest = crypto.createHash('sha256').update(configuredList[i], 'utf8').digest();
    if (crypto.timingSafeEqual(candidateDigest, allowedDigest)) {
      matchedSlot = i;
    }
  }

  return {
    configured: true,
    valid: matchedSlot !== -1,
    matchedKeySlot: matchedSlot,
  };
}

export function requireB2bInsurtechApiKey(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const headerKey =
    typeof req.headers['x-b2b-api-key'] === 'string'
      ? req.headers['x-b2b-api-key']
      : undefined;

  const check = verifyB2bInsurtechApiKeyValue(headerKey);
  if (!check.configured) {
    res.status(503).json({
      error:
        'API B2B InsurTech/Banca desativada até configurar INSURTECH_B2B_API_KEYS nas variáveis de ambiente do servidor.',
      code: 'B2B_KEYS_UNCONFIGURED',
    });
    return;
  }

  if (!check.valid) {
    res.status(401).json({
      error: 'Cabeçalho X-B2B-Api-Key em falta ou inválido.',
      code: 'B2B_API_KEY_INVALID',
    });
    return;
  }

  next();
}

export const b2bB2gScopedLimiter = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: Request): string => {
    const apiKeyHeader =
      (typeof req.headers['x-b2b-api-key'] === 'string' && req.headers['x-b2b-api-key']) ||
      (typeof req.headers['x-gtf-api-key'] === 'string' && req.headers['x-gtf-api-key']) ||
      (typeof req.headers['x-b2g-api-key'] === 'string' && req.headers['x-b2g-api-key']) ||
      '';
    if (apiKeyHeader.trim()) {
      return `apikey:${crypto.createHash('sha256').update(apiKeyHeader.trim(), 'utf8').digest('hex').slice(0, 24)}`;
    }
    return rateLimitKeyGenerator(req);
  },
  message: {
    error: 'Limite dedicado de consultas B2B/B2G atingido (60 req/min por chave).',
    code: 'B2B_B2G_RATE_LIMIT_EXCEEDED',
  },
});

interface CachedIdempotentResponse {
  statusCode: number;
  body: unknown;
  expiresAtMs: number;
}

const idempotencyResponseCache = new Map<string, CachedIdempotentResponse>();

/**
 * FS3-006: Protects mutating API routes (`POST`/`PUT`/`PATCH`/`DELETE`) against cross-origin
 * CSRF replay and enforces `Idempotency-Key` UUIDv4 deduplication on financial/account mutations.
 */
export function enforceMutatingCsrfAndIdempotency(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const method = req.method.toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') {
    next();
    return;
  }

  // Webhook endpoints authenticate via HMAC secret headers on raw payloads
  if (req.path.endsWith('/payments/webhook') || req.path.includes('/telegram/webhook')) {
    next();
    return;
  }

  // Verify Origin header matches Host / X-Forwarded-Host whenever a browser sends Origin
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (originHeader && originHeader !== 'null') {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      const forwardedHost =
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
          : '';
      const hostHeader = (req.get('host') || '').trim().toLowerCase();
      if (originHost && hostHeader && originHost !== hostHeader && originHost !== forwardedHost) {
        res.status(403).json({
          error: 'Pedido bloqueado pela proteção anti-CSRF (Origin cruzada não autorizada).',
          code: 'CSRF_ORIGIN_MISMATCH',
        });
        return;
      }
    } catch {
      res.status(403).json({
        error: 'Cabeçalho Origin malformado.',
        code: 'CSRF_ORIGIN_INVALID',
      });
      return;
    }
  }

  // Deduplicate replayed mutations carrying Idempotency-Key
  const rawIdemKey =
    typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim()
      : '';
  if (!rawIdemKey) {
    next();
    return;
  }

  const scopedKey = `${method}:${req.baseUrl}${req.path}:${rawIdemKey.slice(0, 128)}`;
  const existing = idempotencyResponseCache.get(scopedKey);
  if (existing && existing.expiresAtMs > Date.now()) {
    res.setHeader('X-Idempotent-Replay', 'true');
    res.status(existing.statusCode).json(existing.body);
    return;
  }
  if (existing) {
    idempotencyResponseCache.delete(scopedKey);
  }

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 500 && res.statusCode !== 401 && res.statusCode !== 429) {
      if (idempotencyResponseCache.size >= 500) {
        const oldest = idempotencyResponseCache.keys().next().value;
        if (oldest) idempotencyResponseCache.delete(oldest);
      }
      idempotencyResponseCache.set(scopedKey, {
        statusCode: res.statusCode,
        body,
        expiresAtMs: Date.now() + 10 * 60_000,
      });
    }
    return originalJson(body);
  }) as typeof res.json;

  next();
}

const EXPRESS_ASYNC_PATCHED_SYM = Symbol.for('faixasegura.express4.async.patched');

/**
 * Installs Express 5-compatible Promise rejection forwarding onto Express 4's Router Layer prototype
 * so any `async (req, res) => ...` handler or middleware that throws/rejects forwards the error to
 * `next(err)` (`apiJsonErrorMiddleware`) instead of terminating Node.js v22 via unhandledRejection.
 */
export function installExpressAsyncErrorForwarding(): boolean {
  try {
    const probeRouter = express.Router() as express.Router & {
      stack?: Array<{ handle_request?: (req: Request, res: Response, next: NextFunction) => void }>;
    };
    probeRouter.use((_req: Request, _res: Response, next: NextFunction) => next());
    const sampleLayer = probeRouter.stack?.[0];
    if (!sampleLayer) return false;

    const layerProto = Object.getPrototypeOf(sampleLayer) as {
      [EXPRESS_ASYNC_PATCHED_SYM]?: boolean;
      handle?: (req: Request, res: Response, next: NextFunction) => unknown;
      handle_request?: (req: Request, res: Response, next: NextFunction) => void;
    };
    if (!layerProto || typeof layerProto.handle_request !== 'function') {
      return false;
    }
    if (layerProto[EXPRESS_ASYNC_PATCHED_SYM]) {
      return true;
    }

    layerProto.handle_request = function handleAsyncSafe(
      this: { handle: (req: Request, res: Response, next: NextFunction) => unknown },
      req: Request,
      res: Response,
      next: NextFunction
    ): void {
      const fn = this.handle;
      if (fn.length > 3) {
        next();
        return;
      }
      try {
        const maybePromise = fn(req, res, next);
        if (
          maybePromise !== null &&
          typeof maybePromise === 'object' &&
          typeof (maybePromise as Promise<unknown>).catch === 'function'
        ) {
          (maybePromise as Promise<unknown>).catch(next);
        }
      } catch (err) {
        next(err);
      }
    };
    layerProto[EXPRESS_ASYNC_PATCHED_SYM] = true;
    return true;
  } catch {
    return false;
  }
}

export function apiJsonErrorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  const msg = err instanceof Error ? err.message : 'Erro interno ao processar o pedido.';
  res.status(500).json({ error: msg });
}
