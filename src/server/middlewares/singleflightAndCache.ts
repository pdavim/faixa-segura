import { createHash } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import type express from 'express';

/**
 * FS2-011: Request Coalescing (Singleflight) + Redis/LRU TTL Cache + Brotli/Gzip & ETag Middleware
 *
 * Prevents thundering-herd upstream stampedes during IPMA Red Warning days or statutory deadline peaks
 * when hundreds of landowners in the same municipality (`dico` / `tileKey`) query PIR, active incidents,
 * Open-Meteo soil moisture, or Copernicus Sentinel-2 stats simultaneously.
 */

export interface SingleflightCacheBacking {
  cacheGetJson<T>(key: string): Promise<T | null>;
  cacheSetJson<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
}

export type SingleflightSource = 'FRESH' | 'COALESCED' | 'MEMORY_CACHE';

export interface SingleflightExecutionResult<T> {
  value: T;
  coalescedInFlight: boolean;
  fromCache: boolean;
  source: SingleflightSource;
}

export class SingleflightCoalescer {
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly localTtlCache = new Map<string, { expiresAtMs: number; value: unknown }>();
  private readonly maxLocalEntries: number;
  private totalRequests = 0;
  private coalescedHits = 0;
  private cacheHits = 0;

  constructor(options?: { maxLocalEntries?: number }) {
    this.maxLocalEntries = options?.maxLocalEntries ?? 512;
  }

  public async execute<T>(
    key: string,
    workFn: () => Promise<T>,
    options?: {
      ttlSeconds?: number;
      cacheStore?: SingleflightCacheBacking;
      bypassCache?: boolean;
    }
  ): Promise<SingleflightExecutionResult<T>> {
    this.totalRequests += 1;
    const normalizedKey = `sf:${key}`;
    const ttlSeconds = options?.ttlSeconds ?? 0;

    if (!options?.bypassCache && ttlSeconds > 0) {
      const localHit = this.localTtlCache.get(normalizedKey);
      if (localHit && localHit.expiresAtMs > Date.now()) {
        this.cacheHits += 1;
        return {
          value: localHit.value as T,
          coalescedInFlight: false,
          fromCache: true,
          source: 'MEMORY_CACHE',
        };
      }
      if (localHit) {
        this.localTtlCache.delete(normalizedKey);
      }

      if (options?.cacheStore) {
        try {
          const remoteHit = await options.cacheStore.cacheGetJson<T>(normalizedKey);
          if (remoteHit !== null && remoteHit !== undefined) {
            this.setLocalCache(normalizedKey, remoteHit, ttlSeconds);
            this.cacheHits += 1;
            return {
              value: remoteHit,
              coalescedInFlight: false,
              fromCache: true,
              source: 'MEMORY_CACHE',
            };
          }
        } catch {
          // Proceed to singleflight execution if Redis is transiently unreachable
        }
      }
    }

    const existingPromise = this.inFlight.get(normalizedKey) as Promise<T> | undefined;
    if (existingPromise) {
      this.coalescedHits += 1;
      const sharedValue = await existingPromise;
      return {
        value: sharedValue,
        coalescedInFlight: true,
        fromCache: false,
        source: 'COALESCED',
      };
    }

    const launched = (async () => {
      const computed = await workFn();
      if (ttlSeconds > 0) {
        this.setLocalCache(normalizedKey, computed, ttlSeconds);
        if (options?.cacheStore) {
          try {
            await options.cacheStore.cacheSetJson(normalizedKey, computed, ttlSeconds);
          } catch {
            // Non-fatal Redis write error
          }
        }
      }
      return computed;
    })();

    this.inFlight.set(normalizedKey, launched);
    try {
      const result = await launched;
      return {
        value: result,
        coalescedInFlight: false,
        fromCache: false,
        source: 'FRESH',
      };
    } finally {
      this.inFlight.delete(normalizedKey);
    }
  }

  public async do<T>(
    key: string,
    workFn: () => Promise<T>,
    options?: {
      ttlSeconds?: number;
      cacheStore?: SingleflightCacheBacking;
      bypassCache?: boolean;
    }
  ): Promise<SingleflightExecutionResult<T>> {
    return this.execute(key, workFn, options);
  }

  private setLocalCache(key: string, value: unknown, ttlSeconds: number): void {
    if (this.localTtlCache.size >= this.maxLocalEntries) {
      const oldestKey = this.localTtlCache.keys().next().value;
      if (oldestKey) {
        this.localTtlCache.delete(oldestKey);
      }
    }
    this.localTtlCache.set(key, {
      expiresAtMs: Date.now() + Math.max(1, ttlSeconds) * 1000,
      value,
    });
  }

  public getStats(): {
    inFlightCount: number;
    localCachedCount: number;
    totalRequests: number;
    coalescedHits: number;
    cacheHits: number;
  } {
    return {
      inFlightCount: this.inFlight.size,
      localCachedCount: this.localTtlCache.size,
      totalRequests: this.totalRequests,
      coalescedHits: this.coalescedHits,
      cacheHits: this.cacheHits,
    };
  }

  public clearForTest(): void {
    this.inFlight.clear();
    this.localTtlCache.clear();
    this.totalRequests = 0;
    this.coalescedHits = 0;
    this.cacheHits = 0;
  }
}

export const sharedApiSingleflight = new SingleflightCoalescer({ maxLocalEntries: 600 });

export function computeWeakEtag(payload: Buffer | string): string {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const digest = createHash('sha256').update(buf).digest('base64url').slice(0, 27);
  return `W/"${buf.byteLength.toString(16)}-${digest}"`;
}

function isPublicCacheableGetPath(reqPath: string): boolean {
  const p = reqPath.toLowerCase();
  if (
    p.includes('/stream') ||
    p.startsWith('/auth/') ||
    p.startsWith('/account/') ||
    p.startsWith('/quotes/') ||
    p.startsWith('/payments/')
  ) {
    return false;
  }
  return (
    p.startsWith('/municipal/') ||
    p.startsWith('/weather/') ||
    p.startsWith('/geo/') ||
    p.startsWith('/clusters/') ||
    p.startsWith('/grants/') ||
    p.startsWith('/crypto/') ||
    p.startsWith('/b2g/') ||
    p === '/openapi.json' ||
    p.startsWith('/incidents/')
  );
}

/**
 * Express middleware for `/api/v1/*` providing:
 * - Strong/Weak SHA-256 `ETag` + `304 Not Modified` on `If-None-Match`
 * - `Cache-Control: public, max-age=60, stale-while-revalidate=300` on unauthenticated public GET endpoints
 *   (and strict `private, no-cache` whenever `Authorization` is present so private tokens never leak)
 * - Brotli (`br`) or Gzip (`gzip`) payload compression for JSON/GeoJSON/KML responses >= 1024 bytes
 */
export function apiV1CacheAndCompressionMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next();
    return;
  }

  // Never intercept Server-Sent Events streams
  if (req.path.endsWith('/stream') || (req.headers.accept || '').includes('text/event-stream')) {
    next();
    return;
  }

  const hasAuthHeader = Boolean(req.headers.authorization?.trim());
  const originalJson = res.json.bind(res);

  res.json = ((body: unknown): express.Response => {
    if (res.headersSent) {
      return originalJson(body);
    }

    const serialized = JSON.stringify(body);
    const rawBuffer = Buffer.from(serialized, 'utf8');
    const etag = computeWeakEtag(rawBuffer);

    res.setHeader('ETag', etag);
    res.setHeader('Vary', 'Accept-Encoding, Authorization');

    if (!res.getHeader('Cache-Control')) {
      if (!hasAuthHeader && isPublicCacheableGetPath(req.path) && res.statusCode < 400) {
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      } else {
        res.setHeader('Cache-Control', 'private, no-cache');
      }
    }

    const ifNoneMatch = req.headers['if-none-match'];
    if (
      typeof ifNoneMatch === 'string' &&
      res.statusCode >= 200 &&
      res.statusCode < 300 &&
      ifNoneMatch
        .split(',')
        .map((t) => t.trim())
        .includes(etag)
    ) {
      res.status(304);
      res.removeHeader('Content-Length');
      return res.end();
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase();
    if (rawBuffer.byteLength >= 1024 && !res.getHeader('Content-Encoding')) {
      if (acceptEncoding.includes('br')) {
        const compressed = brotliCompressSync(rawBuffer, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          },
        });
        res.setHeader('Content-Encoding', 'br');
        res.setHeader('Content-Length', String(compressed.byteLength));
        return res.send(compressed);
      }
      if (acceptEncoding.includes('gzip')) {
        const compressed = gzipSync(rawBuffer, { level: 6 });
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(compressed.byteLength));
        return res.send(compressed);
      }
    }

    res.setHeader('Content-Length', String(rawBuffer.byteLength));
    return res.send(rawBuffer);
  }) as typeof res.json;

  next();
}
