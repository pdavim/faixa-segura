import { createHash } from 'node:crypto';
import {
  brotliCompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzipSync,
} from 'node:zlib';
import type express from 'express';

/**
 * FS2-011 + FS3-010: Request Coalescing (Singleflight) + 2-Tier Distributed Cache:
 * - L1 Short Bounded LRU in process RAM (`maxLocalEntries = 500`, `maxLocalTtlSeconds = 15`)
 * - L2 Distributed Redis 7 (`SET key val EX ttl`) with automatic Gzip compression for GeoJSON/JSON payloads > 8 KB
 * - Selective cache invalidation (`invalidateKey` and `invalidateByPrefix`) across L1 + L2
 * - HTTP Brotli/Gzip + Weak SHA-256 ETag middleware for `/api/v1/*`
 */

export const REDIS_GZIP_THRESHOLD_BYTES = 8 * 1024;
const REDIS_GZIP_PREFIX = 'gz:';

export interface RawRedisStringDriver {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  scan?(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number
  ): Promise<[string, string[]]>;
}

export interface SingleflightCacheBacking {
  cacheGetJson<T>(key: string): Promise<T | null>;
  cacheSetJson<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  cacheInvalidateKey?(key: string): Promise<number>;
  cacheInvalidatePrefix?(prefix: string): Promise<number>;
}

/**
 * Encodes a JSON/GeoJSON value for Redis 7 storage, automatically applying `gzip` compression
 * (`gz:` + base64) whenever the UTF-8 payload exceeds 8 KB (`8192` bytes) per `FS3-010`.
 */
export function encodeRedisCachePayload<T>(value: T): {
  encoded: string;
  rawBytes: number;
  compressedBytes: number;
  compressed: boolean;
} {
  const json = JSON.stringify(value);
  const rawBuf = Buffer.from(json, 'utf8');
  if (rawBuf.byteLength > REDIS_GZIP_THRESHOLD_BYTES) {
    const gz = gzipSync(rawBuf, { level: 6 });
    const encoded = `${REDIS_GZIP_PREFIX}${gz.toString('base64')}`;
    return {
      encoded,
      rawBytes: rawBuf.byteLength,
      compressedBytes: Buffer.byteLength(encoded, 'utf8'),
      compressed: true,
    };
  }
  return {
    encoded: json,
    rawBytes: rawBuf.byteLength,
    compressedBytes: rawBuf.byteLength,
    compressed: false,
  };
}

/**
 * Decodes a Redis 7 payload transparently whether uncompressed JSON or `gz:` gzipped GeoJSON.
 */
export function decodeRedisCachePayload<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  if (raw.startsWith(REDIS_GZIP_PREFIX)) {
    const compressedBuf = Buffer.from(raw.slice(REDIS_GZIP_PREFIX.length), 'base64');
    const json = gunzipSync(compressedBuf).toString('utf8');
    return JSON.parse(json) as T;
  }
  return JSON.parse(raw) as T;
}

/**
 * Standalone L2 Redis 7 adapter implementing `SingleflightCacheBacking` with >8 KB Gzip compression
 * and `SCAN` + `DEL` selective prefix invalidation (`FS3-010`).
 */
export class Redis7DistributedCacheAdapter implements SingleflightCacheBacking {
  private readonly redis: RawRedisStringDriver;
  private readonly namespacePrefix: string;

  constructor(redis: RawRedisStringDriver, namespacePrefix = 'fs:l2:') {
    this.redis = redis;
    this.namespacePrefix = namespacePrefix;
  }

  private fullKey(key: string): string {
    return `${this.namespacePrefix}${key}`;
  }

  public async cacheGetJson<T>(key: string): Promise<T | null> {
    const raw = await this.redis.get(this.fullKey(key));
    return decodeRedisCachePayload<T>(raw);
  }

  public async cacheSetJson<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    const { encoded } = encodeRedisCachePayload(value);
    await this.redis.set(this.fullKey(key), encoded, 'EX', Math.max(1, Math.round(ttlSeconds)));
  }

  public async cacheInvalidateKey(key: string): Promise<number> {
    return this.redis.del(this.fullKey(key));
  }

  public async cacheInvalidatePrefix(prefix: string): Promise<number> {
    if (!this.redis.scan) return 0;
    let cursor = '0';
    let deleted = 0;
    const pattern = `${this.namespacePrefix}${prefix}*`;
    do {
      const [nextCursor, keys] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        deleted += await this.redis.del(...keys);
      }
    } while (cursor !== '0');
    return deleted;
  }
}

export type SingleflightSource = 'FRESH' | 'COALESCED' | 'MEMORY_CACHE' | 'REDIS_L2_CACHE';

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
  private readonly maxLocalTtlSeconds: number;
  private defaultCacheStore: SingleflightCacheBacking | null;
  private totalRequests = 0;
  private coalescedHits = 0;
  private cacheHits = 0;
  private redisL2Hits = 0;
  private invalidations = 0;

  constructor(options?: {
    maxLocalEntries?: number;
    maxLocalTtlSeconds?: number;
    defaultCacheStore?: SingleflightCacheBacking | null;
  }) {
    this.maxLocalEntries = Math.max(1, options?.maxLocalEntries ?? 500);
    this.maxLocalTtlSeconds = Math.max(1, options?.maxLocalTtlSeconds ?? 15);
    this.defaultCacheStore = options?.defaultCacheStore ?? null;
  }

  public bindDefaultCacheStore(store: SingleflightCacheBacking | null): void {
    this.defaultCacheStore = store;
  }

  private normalizeKey(key: string): string {
    return key.startsWith('sf:') ? key : `sf:${key}`;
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
    const normalizedKey = this.normalizeKey(key);
    const ttlSeconds = options?.ttlSeconds ?? 0;
    const activeL2Store = options?.cacheStore ?? this.defaultCacheStore ?? undefined;

    if (!options?.bypassCache && ttlSeconds > 0) {
      const localHit = this.localTtlCache.get(normalizedKey);
      if (localHit && localHit.expiresAtMs > Date.now()) {
        // Strict LRU promotion: move touched entry to most-recently-used tail
        this.localTtlCache.delete(normalizedKey);
        this.localTtlCache.set(normalizedKey, localHit);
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

      if (activeL2Store) {
        try {
          const remoteHit = await activeL2Store.cacheGetJson<T>(normalizedKey);
          if (remoteHit !== null && remoteHit !== undefined) {
            this.setLocalCache(normalizedKey, remoteHit, ttlSeconds);
            this.cacheHits += 1;
            this.redisL2Hits += 1;
            return {
              value: remoteHit,
              coalescedInFlight: false,
              fromCache: true,
              source: 'REDIS_L2_CACHE',
            };
          }
        } catch {
          // Proceed to singleflight execution if Redis L2 is transiently unreachable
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
        if (activeL2Store) {
          try {
            await activeL2Store.cacheSetJson(normalizedKey, computed, ttlSeconds);
          } catch {
            // Non-fatal Redis L2 write error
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

  private setLocalCache(key: string, value: unknown, requestedTtlSeconds: number): void {
    const l1TtlSec = Math.min(this.maxLocalTtlSeconds, Math.max(1, requestedTtlSeconds));
    if (this.localTtlCache.has(key)) {
      this.localTtlCache.delete(key);
    } else if (this.localTtlCache.size >= this.maxLocalEntries) {
      const oldestKey = this.localTtlCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.localTtlCache.delete(oldestKey);
      }
    }
    this.localTtlCache.set(key, {
      expiresAtMs: Date.now() + l1TtlSec * 1000,
      value,
    });
  }

  /**
   * Selectively invalidates a single cache key across both L1 LRU and L2 Redis (`FS3-010`).
   */
  public async invalidateKey(
    key: string,
    cacheStore?: SingleflightCacheBacking
  ): Promise<number> {
    const normalizedKey = this.normalizeKey(key);
    let removed = 0;
    if (this.localTtlCache.delete(normalizedKey)) {
      removed += 1;
    }
    const store = cacheStore ?? this.defaultCacheStore;
    if (store?.cacheInvalidateKey) {
      try {
        removed += await store.cacheInvalidateKey(normalizedKey);
      } catch {
        // Ignore transient L2 error
      }
    }
    this.invalidations += removed;
    return removed;
  }

  /**
   * Selectively invalidates all keys matching a namespace prefix (e.g. `resolve-point:1109` or `municipal:1111`)
   * across both L1 LRU and L2 Redis (`FS3-010`).
   */
  public async invalidateByPrefix(
    prefix: string,
    cacheStore?: SingleflightCacheBacking
  ): Promise<number> {
    const normalizedPrefix = this.normalizeKey(prefix);
    let removed = 0;
    for (const k of Array.from(this.localTtlCache.keys())) {
      if (k.startsWith(normalizedPrefix)) {
        this.localTtlCache.delete(k);
        removed += 1;
      }
    }
    const store = cacheStore ?? this.defaultCacheStore;
    if (store?.cacheInvalidatePrefix) {
      try {
        removed += await store.cacheInvalidatePrefix(normalizedPrefix);
      } catch {
        // Ignore transient L2 error
      }
    }
    this.invalidations += removed;
    return removed;
  }

  public getStats(): {
    inFlightCount: number;
    localCachedCount: number;
    maxLocalEntries: number;
    maxLocalTtlSeconds: number;
    totalRequests: number;
    coalescedHits: number;
    cacheHits: number;
    redisL2Hits: number;
    invalidations: number;
  } {
    return {
      inFlightCount: this.inFlight.size,
      localCachedCount: this.localTtlCache.size,
      maxLocalEntries: this.maxLocalEntries,
      maxLocalTtlSeconds: this.maxLocalTtlSeconds,
      totalRequests: this.totalRequests,
      coalescedHits: this.coalescedHits,
      cacheHits: this.cacheHits,
      redisL2Hits: this.redisL2Hits,
      invalidations: this.invalidations,
    };
  }

  public clearForTest(): void {
    this.inFlight.clear();
    this.localTtlCache.clear();
    this.totalRequests = 0;
    this.coalescedHits = 0;
    this.cacheHits = 0;
    this.redisL2Hits = 0;
    this.invalidations = 0;
  }
}

export const sharedApiSingleflight = new SingleflightCoalescer({
  maxLocalEntries: 500,
  maxLocalTtlSeconds: 15,
});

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
    p.startsWith('/parcels/resolve-point') ||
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
