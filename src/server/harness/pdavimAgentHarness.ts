import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {
  isPrivateOrReservedIpOrHost,
  validateResolvedDnsAddresses,
  type DnsLookupAllFn,
  type DnsLookupRecord,
} from '../../lib/urlSafety.ts';

/**
 * `@pdavim/agent-harness` — ARTEX-Grade Security, Egress Governance & Forensic Proof Runtime
 *
 * Implements:
 * 1. `PinnedDialer`: Closed domain allowlist + pre-socket DNS A/AAAA verification + IP pinning
 *    against SSRF and TOCTOU DNS rebinding (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`,
 *    `192.168.0.0/16`, `169.254.169.254`, `100.64.0.0/10`, `::1`, `fc00::/7`, `fe80::/10`).
 * 2. `EgressNoiseGovernor`: Per-host token bucket (`rps`, `burst`), concurrency semaphore,
 *    jitter, exponential `429`/`503` backoff, and singleflight `coalesceGet: true` deduplication.
 * 3. `ResilientOllamaPool`: Multi-endpoint structured LLM/VLM pool (`ollama-native` &
 *    `openai-compatible`), strict model allowlists, `think: false`, KV-cache immutable system
 *    prompt separation, circuit-breaker cooldowns, daily token budget, and passive `/api/tags` boot audit.
 * 4. `wrapUntrustedInput` & `filterVerifiedClaims`: Cryptographic nonce framing
 *    (`<<<UNTRUSTED_DATA_START_[NONCE]>>>`) and deterministic SHA-256 verbatim quote verification.
 */

export class HarnessSsrfBlockedError extends Error {
  public readonly code = 'HARNESS_SSRF_BLOCKED';
  public readonly blockedTarget: string;

  constructor(message: string, blockedTarget: string) {
    super(message);
    this.name = 'HarnessSsrfBlockedError';
    this.blockedTarget = blockedTarget;
  }
}

export interface PinnedDialerConfig {
  allowedHosts: ReadonlyArray<string>;
  allowPrivateNetwork?: boolean;
  allowHttpForPrivateHosts?: ReadonlyArray<string>;
  pinTtlMs?: number;
  lookupImpl?: DnsLookupAllFn;
}

export interface PinnedResolution {
  hostname: string;
  pinnedIp: string;
  family: 4 | 6;
  expiresAtMs: number;
}

function defaultDnsLookupAll(hostname: string): Promise<DnsLookupRecord[]> {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) {
    return Promise.resolve([
      {
        address: hostname.replace(/^\[|\]$/g, ''),
        family: hostname.includes(':') ? 6 : 4,
      },
    ]);
  }
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
}

export function matchesAllowedHostList(
  hostname: string,
  allowedHosts: ReadonlyArray<string>
): boolean {
  const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleanHost) return false;
  for (const entry of allowedHosts) {
    const raw = entry.trim().toLowerCase();
    if (!raw) continue;
    if (raw.startsWith('.')) {
      const bare = raw.slice(1);
      if (cleanHost === bare || cleanHost.endsWith(raw)) {
        return true;
      }
    } else if (cleanHost === raw) {
      return true;
    }
  }
  return false;
}

export class PinnedDialer {
  private readonly allowedHosts: ReadonlyArray<string>;
  private readonly allowPrivateNetwork: boolean;
  private readonly allowHttpForPrivateHosts: Set<string>;
  private readonly pinTtlMs: number;
  private readonly lookupImpl: DnsLookupAllFn;
  private readonly pinCache = new Map<string, PinnedResolution>();

  constructor(config: PinnedDialerConfig) {
    this.allowedHosts = [...config.allowedHosts];
    this.allowPrivateNetwork = Boolean(config.allowPrivateNetwork);
    this.allowHttpForPrivateHosts = new Set(
      (config.allowHttpForPrivateHosts ?? []).map((h) => h.trim().toLowerCase())
    );
    this.pinTtlMs = config.pinTtlMs ?? 60_000;
    this.lookupImpl = config.lookupImpl ?? defaultDnsLookupAll;
  }

  public clearPinCache(): void {
    this.pinCache.clear();
  }

  public async verifyAndPinUrl(
    rawUrl: string,
    opts?: { allowPrivateNetworkOverride?: boolean }
  ): Promise<{ parsedUrl: URL; pinned: PinnedResolution }> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl.trim());
    } catch {
      throw new HarnessSsrfBlockedError('URL externo malformado.', rawUrl);
    }

    if (parsedUrl.username || parsedUrl.password) {
      throw new HarnessSsrfBlockedError(
        'Credenciais embutidas no URL bloqueadas pelo PinnedDialer.',
        parsedUrl.hostname
      );
    }

    const hostname = parsedUrl.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const allowPrivate = opts?.allowPrivateNetworkOverride ?? this.allowPrivateNetwork;

    if (parsedUrl.protocol !== 'https:') {
      const explicitPrivateHttp =
        parsedUrl.protocol === 'http:' &&
        (allowPrivate || this.allowHttpForPrivateHosts.has(hostname));
      if (!explicitPrivateHttp) {
        throw new HarnessSsrfBlockedError(
          `Protocolo ${parsedUrl.protocol} bloqueado (exigido HTTPS).`,
          hostname
        );
      }
    }

    if (!allowPrivate && isPrivateOrReservedIpOrHost(hostname)) {
      throw new HarnessSsrfBlockedError(
        `Endereço privado, loopback ou metadata (${hostname}) bloqueado pelo PinnedDialer.`,
        hostname
      );
    }

    if (!matchesAllowedHostList(hostname, this.allowedHosts)) {
      throw new HarnessSsrfBlockedError(
        `Domínio ${hostname} fora da allowlist fechada do EgressNoiseGovernor.`,
        hostname
      );
    }

    const now = Date.now();
    const cached = this.pinCache.get(hostname);
    if (cached && cached.expiresAtMs > now) {
      return { parsedUrl, pinned: cached };
    }

    let records: DnsLookupRecord[];
    try {
      records = await this.lookupImpl(hostname);
    } catch {
      throw new HarnessSsrfBlockedError(
        `Falha ao resolver DNS público para ${hostname}.`,
        hostname
      );
    }

    if (!records || records.length === 0) {
      throw new HarnessSsrfBlockedError(
        `Sem registos DNS válidos para ${hostname}.`,
        hostname
      );
    }

    if (!allowPrivate) {
      const check = validateResolvedDnsAddresses(records);
      if (!check.valid) {
        throw new HarnessSsrfBlockedError(
          check.reasonPt || `DNS rebinding detetado (${check.blockedIp ?? hostname}).`,
          check.blockedIp || hostname
        );
      }
    }

    const primary = records[0];
    const family: 4 | 6 =
      primary.family === 6 || String(primary.address).includes(':') ? 6 : 4;
    const pinned: PinnedResolution = {
      hostname,
      pinnedIp: String(primary.address).trim(),
      family,
      expiresAtMs: now + this.pinTtlMs,
    };
    this.pinCache.set(hostname, pinned);

    return { parsedUrl, pinned };
  }

  /**
   * Creates a Node.js `http.Agent` / `https.Agent` bound to the verified pinned IP
   * so the underlying TCP/TLS socket cannot re-query DNS to a rebound private IP (TOCTOU safe).
   */
  public createPinnedNodeAgent(
    protocol: string,
    pinned: PinnedResolution
  ): http.Agent | https.Agent {
    const pinnedLookup: NonNullable<http.AgentOptions['lookup']> = (
      _host: string,
      options: dns.LookupOptions,
      callback: (
        err: NodeJS.ErrnoException | null,
        address: string | dns.LookupAddress[],
        family?: number
      ) => void
    ) => {
      const optsObj = typeof options === 'object' && options !== null ? options : {};
      if ((optsObj as { all?: boolean }).all) {
        callback(null, [{ address: pinned.pinnedIp, family: pinned.family }]);
        return;
      }
      callback(null, pinned.pinnedIp, pinned.family);
    };
    if (protocol === 'http:') {
      return new http.Agent({ keepAlive: false, lookup: pinnedLookup });
    }
    return new https.Agent({
      keepAlive: false,
      lookup: pinnedLookup,
      servername: pinned.hostname,
    });
  }
}

export interface HostGovernorPolicy {
  rps: number;
  burst: number;
  maxConcurrent: number;
  timeoutMs: number;
  minJitterMs?: number;
  maxJitterMs?: number;
  maxRetries?: number;
}

export interface EgressNoiseGovernorConfig {
  allowedHosts: ReadonlyArray<string>;
  defaultRps?: number;
  defaultBurst?: number;
  maxConcurrentPerHost?: number;
  minJitterMs?: number;
  maxJitterMs?: number;
  defaultTimeoutMs?: number;
  defaultMaxRetries?: number;
  allowPrivateNetwork?: boolean;
  lookupImpl?: DnsLookupAllFn;
  fetchImpl?: typeof fetch;
}

export interface GovernedFetchOptions extends RequestInit {
  coalesceGet?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  allowPrivateNetworkOverride?: boolean;
}

interface HostRuntimeBucket {
  tokens: number;
  lastRefillMs: number;
  activeConcurrent: number;
  waitQueue: Array<() => void>;
  totalRequests: number;
  coalescedHits: number;
  rateLimited429Count: number;
  upstream5xxCount: number;
  ssrfBlockedCount: number;
  backoffUntilMs: number;
  lastStatus?: number;
  lastLatencyMs?: number;
}

interface BufferedHttpSnapshot {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  bodyBytes: Uint8Array;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(minMs: number, maxMs: number): number {
  if (maxMs <= minMs) return Math.max(0, minMs);
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

export interface EgressGovernorDiagnosticsSnapshot {
  generatedAtIso: string;
  allowedHostsCount: number;
  inFlightCoalescedGets: number;
  totalSsrfBlocked: number;
  hosts: Record<
    string,
    {
      policy: HostGovernorPolicy;
      availableTokens: number;
      activeConcurrent: number;
      queuedWaiters: number;
      totalRequests: number;
      coalescedHits: number;
      rateLimited429Count: number;
      upstream5xxCount: number;
      backoffRemainingMs: number;
      lastStatus?: number;
      lastLatencyMs?: number;
    }
  >;
}

export class EgressNoiseGovernor {
  private readonly dialer: PinnedDialer;
  private readonly defaultPolicy: HostGovernorPolicy;
  private readonly hostPolicies = new Map<string, HostGovernorPolicy>();
  private readonly hostBuckets = new Map<string, HostRuntimeBucket>();
  private readonly inflightGets = new Map<string, Promise<BufferedHttpSnapshot>>();
  private readonly allowedHosts: ReadonlyArray<string>;
  private fetchImpl?: typeof fetch;
  private totalSsrfBlocked = 0;

  constructor(config: EgressNoiseGovernorConfig) {
    this.allowedHosts = [...config.allowedHosts];
    this.dialer = new PinnedDialer({
      allowedHosts: config.allowedHosts,
      allowPrivateNetwork: config.allowPrivateNetwork,
      lookupImpl: config.lookupImpl,
    });
    this.defaultPolicy = {
      rps: config.defaultRps ?? 2,
      burst: config.defaultBurst ?? 4,
      maxConcurrent: config.maxConcurrentPerHost ?? 2,
      timeoutMs: config.defaultTimeoutMs ?? 8_000,
      minJitterMs: config.minJitterMs ?? 25,
      maxJitterMs: config.maxJitterMs ?? 120,
      maxRetries: config.defaultMaxRetries ?? 1,
    };
    this.fetchImpl = config.fetchImpl;
  }

  /** Test hook to override underlying fetch or DNS cache cleanly in unit tests */
  public setFetchImplForTesting(fn?: typeof fetch): void {
    this.fetchImpl = fn;
    this.dialer.clearPinCache();
  }

  public setHostPolicy(hostname: string, partial: Partial<HostGovernorPolicy>): void {
    const clean = hostname.trim().toLowerCase();
    const existing = this.hostPolicies.get(clean) ?? this.defaultPolicy;
    this.hostPolicies.set(clean, {
      ...existing,
      ...partial,
    });
  }

  public getPolicyForHost(hostname: string): HostGovernorPolicy {
    const clean = hostname.trim().toLowerCase();
    return this.hostPolicies.get(clean) ?? this.defaultPolicy;
  }

  private getOrCreateBucket(hostname: string, policy: HostGovernorPolicy): HostRuntimeBucket {
    let bucket = this.hostBuckets.get(hostname);
    if (!bucket) {
      bucket = {
        tokens: policy.burst,
        lastRefillMs: Date.now(),
        activeConcurrent: 0,
        waitQueue: [],
        totalRequests: 0,
        coalescedHits: 0,
        rateLimited429Count: 0,
        upstream5xxCount: 0,
        ssrfBlockedCount: 0,
        backoffUntilMs: 0,
      };
      this.hostBuckets.set(hostname, bucket);
    }
    return bucket;
  }

  private refillTokens(bucket: HostRuntimeBucket, policy: HostGovernorPolicy): void {
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - bucket.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      bucket.tokens = Math.min(policy.burst, bucket.tokens + elapsedSec * policy.rps);
      bucket.lastRefillMs = now;
    }
  }

  private async acquireSlot(hostname: string, policy: HostGovernorPolicy): Promise<HostRuntimeBucket> {
    const bucket = this.getOrCreateBucket(hostname, policy);

    while (bucket.activeConcurrent >= policy.maxConcurrent) {
      await new Promise<void>((resolve) => bucket.waitQueue.push(resolve));
    }
    bucket.activeConcurrent += 1;

    try {
      const now = Date.now();
      if (bucket.backoffUntilMs > now) {
        await sleepMs(Math.min(bucket.backoffUntilMs - now, policy.timeoutMs));
      }

      this.refillTokens(bucket, policy);
      if (bucket.tokens < 1) {
        const deficit = 1 - bucket.tokens;
        const waitMs = Math.ceil((deficit / Math.max(0.1, policy.rps)) * 1000);
        await sleepMs(Math.min(waitMs, 2_500));
        this.refillTokens(bucket, policy);
      }
      bucket.tokens = Math.max(0, bucket.tokens - 1);

      const jitter = randomBetween(policy.minJitterMs ?? 0, policy.maxJitterMs ?? 0);
      if (jitter > 0) {
        await sleepMs(jitter);
      }
      return bucket;
    } catch (err) {
      this.releaseSlot(bucket);
      throw err;
    }
  }

  private releaseSlot(bucket: HostRuntimeBucket): void {
    bucket.activeConcurrent = Math.max(0, bucket.activeConcurrent - 1);
    const next = bucket.waitQueue.shift();
    if (next) next();
  }

  private cloneSnapshotToResponse(snap: BufferedHttpSnapshot): Response {
    const bodyCopy = new Uint8Array(snap.bodyBytes.byteLength);
    bodyCopy.set(snap.bodyBytes);
    return new Response(bodyCopy, {
      status: snap.status,
      statusText: snap.statusText,
      headers: snap.headers,
    });
  }

  public async fetch(rawUrl: string, options: GovernedFetchOptions = {}): Promise<Response> {
    let verified: { parsedUrl: URL; pinned: PinnedResolution };
    try {
      verified = await this.dialer.verifyAndPinUrl(rawUrl, {
        allowPrivateNetworkOverride: options.allowPrivateNetworkOverride,
      });
    } catch (err) {
      this.totalSsrfBlocked += 1;
      throw err;
    }

    const { parsedUrl } = verified;
    const hostname = parsedUrl.hostname.toLowerCase();
    const policy = this.getPolicyForHost(hostname);
    const method = (options.method ?? 'GET').toUpperCase();
    const canCoalesce = Boolean(options.coalesceGet) && method === 'GET';
    const normalizedUrl = parsedUrl.toString();

    if (canCoalesce) {
      const authHeader =
        options.headers && typeof options.headers === 'object' && !Array.isArray(options.headers)
          ? String(
              (options.headers as Record<string, string>).Authorization ??
                (options.headers as Record<string, string>).authorization ??
                ''
            )
          : '';
      const coalesceKey = `${method}:${normalizedUrl}:${ crypto
        .createHash('sha256')
        .update(authHeader)
        .digest('hex')
        .slice(0, 12) }`;

      const existing = this.inflightGets.get(coalesceKey);
      if (existing) {
        const bucket = this.getOrCreateBucket(hostname, policy);
        bucket.coalescedHits += 1;
        const snap = await existing;
        return this.cloneSnapshotToResponse(snap);
      }

      const leaderPromise = (async (): Promise<BufferedHttpSnapshot> => {
        const resp = await this.executeGovernedFetch(normalizedUrl, hostname, policy, options);
        const ab = await resp.arrayBuffer();
        const headers: Array<[string, string]> = [];
        resp.headers.forEach((value, key) => {
          headers.push([key, value]);
        });
        return {
          status: resp.status,
          statusText: resp.statusText,
          headers,
          bodyBytes: new Uint8Array(ab),
        };
      })();

      this.inflightGets.set(coalesceKey, leaderPromise);
      try {
        const snap = await leaderPromise;
        return this.cloneSnapshotToResponse(snap);
      } finally {
        this.inflightGets.delete(coalesceKey);
      }
    }

    return this.executeGovernedFetch(normalizedUrl, hostname, policy, options);
  }

  private async executeGovernedFetch(
    normalizedUrl: string,
    hostname: string,
    policy: HostGovernorPolicy,
    options: GovernedFetchOptions
  ): Promise<Response> {
    const maxRetries = options.maxRetries ?? policy.maxRetries ?? 1;
    const timeoutMs = options.timeoutMs ?? policy.timeoutMs;
    const {
      coalesceGet: _coalesceGet,
      timeoutMs: _t,
      maxRetries: _r,
      allowPrivateNetworkOverride,
      ...requestInit
    } = options;

    let lastResponse: Response | null = null;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      // Re-verify pinned resolution on retry so expired pins never pivot to private IPs
      if (attempt > 0) {
        await this.dialer.verifyAndPinUrl(normalizedUrl, {
          allowPrivateNetworkOverride,
        });
      }

      const bucket = await this.acquireSlot(hostname, policy);
      const startedMs = Date.now();
      bucket.totalRequests += 1;

      try {
        const fetchFn = this.fetchImpl ?? fetch;
        const signal = requestInit.signal ?? AbortSignal.timeout(timeoutMs);
        const resp = await fetchFn(normalizedUrl, {
          ...requestInit,
          signal,
          redirect: 'error',
        });

        bucket.lastStatus = resp.status;
        bucket.lastLatencyMs = Date.now() - startedMs;

        if (resp.status === 429) {
          bucket.rateLimited429Count += 1;
        } else if (resp.status >= 500) {
          bucket.upstream5xxCount += 1;
        }

        if ((resp.status === 429 || resp.status === 503) && attempt < maxRetries) {
          const retryAfterRaw = Number(resp.headers.get('retry-after'));
          const retryDelayMs =
            Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
              ? Math.min(retryAfterRaw * 1000, 1_500)
              : Math.min(250 * 2 ** attempt + randomBetween(30, 140), 1_500);
          bucket.backoffUntilMs = Date.now() + retryDelayMs;
          lastResponse = resp;
          continue;
        }

        return resp;
      } catch (err) {
        lastError = err;
        bucket.lastLatencyMs = Date.now() - startedMs;
        if (attempt < maxRetries) {
          const retryDelayMs = Math.min(200 * 2 ** attempt + randomBetween(20, 100), 1_000);
          bucket.backoffUntilMs = Date.now() + retryDelayMs;
          continue;
        }
        throw err;
      } finally {
        this.releaseSlot(bucket);
      }
    }

    if (lastResponse) return lastResponse;
    throw lastError instanceof Error
      ? lastError
      : new Error(`Falha ao contactar ${hostname} via EgressNoiseGovernor.`);
  }

  public getDiagnosticsSnapshot(): EgressGovernorDiagnosticsSnapshot {
    const now = Date.now();
    const hosts: EgressGovernorDiagnosticsSnapshot['hosts'] = {};
    for (const [host, bucket] of this.hostBuckets.entries()) {
      const policy = this.getPolicyForHost(host);
      this.refillTokens(bucket, policy);
      hosts[host] = {
        policy,
        availableTokens: Number(bucket.tokens.toFixed(2)),
        activeConcurrent: bucket.activeConcurrent,
        queuedWaiters: bucket.waitQueue.length,
        totalRequests: bucket.totalRequests,
        coalescedHits: bucket.coalescedHits,
        rateLimited429Count: bucket.rateLimited429Count,
        upstream5xxCount: bucket.upstream5xxCount,
        backoffRemainingMs: Math.max(0, bucket.backoffUntilMs - now),
        lastStatus: bucket.lastStatus,
        lastLatencyMs: bucket.lastLatencyMs,
      };
    }

    return {
      generatedAtIso: new Date().toISOString(),
      allowedHostsCount: this.allowedHosts.length,
      inFlightCoalescedGets: this.inflightGets.size,
      totalSsrfBlocked: this.totalSsrfBlocked,
      hosts,
    };
  }
}

// ============================================================================
// 2. UNTRUSTED INPUT NONCE ENVELOPE & VERBATIM QUOTE VERIFICATION
// ============================================================================

export interface UntrustedEnvelopeOptions {
  sourceLabel: string;
  maxCharsInPrompt?: number;
}

export interface UntrustedInputEnvelope {
  nonce: string;
  sourceLabel: string;
  sha256SourceHash: string;
  fullSanitizedText: string;
  truncatedInPrompt: boolean;
  framedBlock: string;
}

export function sanitizeRawDocumentText(rawText: string): string {
  return String(rawText || '')
    .replace(/\u0000/g, '')
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/<<<\s*UNTRUSTED_DATA_(?:START|END)[^>]*>>>/gi, '[DELIMITER_NEUTRALIZED]')
    .trim();
}

export function wrapUntrustedInput(
  rawText: string,
  options: UntrustedEnvelopeOptions
): UntrustedInputEnvelope {
  const nonce = crypto.randomBytes(12).toString('hex').toUpperCase();
  const safeLabel = options.sourceLabel.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64);
  const fullSanitizedText = sanitizeRawDocumentText(rawText);
  const sha256SourceHash = crypto
    .createHash('sha256')
    .update(fullSanitizedText, 'utf8')
    .digest('hex');

  const maxChars = options.maxCharsInPrompt ?? 12_000;
  const truncatedInPrompt = fullSanitizedText.length > maxChars;
  const promptBody = truncatedInPrompt
    ? fullSanitizedText.slice(0, maxChars)
    : fullSanitizedText;

  const framedBlock = [
    `<<<UNTRUSTED_DATA_START_${nonce} source="${safeLabel}" sha256="${sha256SourceHash.slice(0, 16)}">>>`,
    promptBody,
    `<<<UNTRUSTED_DATA_END_${nonce}>>>`,
  ].join('\n');

  return {
    nonce,
    sourceLabel: safeLabel,
    sha256SourceHash,
    fullSanitizedText,
    truncatedInPrompt,
    framedBlock,
  };
}

export interface VerifiableClaimInput<TClaim = unknown> {
  claim: TClaim;
  evidenceQuote: string;
  minQuoteChars?: number;
}

export interface VerifiedClaimRecord<TClaim = unknown> {
  claim: TClaim;
  evidenceQuote: string;
  normalizedQuote: string;
  proofHash: string;
  matchIndex: number;
}

export interface RejectedClaimRecord<TClaim = unknown> {
  claim: TClaim;
  evidenceQuote: string;
  reason: 'QUOTE_TOO_SHORT' | 'QUOTE_NOT_FOUND_IN_SOURCE';
}

function collapseWhitespaceForProof(text: string): string {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function verifyClaimQuote<TClaim>(
  fullSanitizedSourceText: string,
  sha256SourceHash: string,
  item: VerifiableClaimInput<TClaim>
):
  | { verified: true; record: VerifiedClaimRecord<TClaim> }
  | { verified: false; rejected: RejectedClaimRecord<TClaim> } {
  const minChars = item.minQuoteChars ?? 8;
  const normalizedQuote = collapseWhitespaceForProof(item.evidenceQuote);
  if (normalizedQuote.length < minChars) {
    return {
      verified: false,
      rejected: {
        claim: item.claim,
        evidenceQuote: item.evidenceQuote,
        reason: 'QUOTE_TOO_SHORT',
      },
    };
  }

  const normalizedSource = collapseWhitespaceForProof(fullSanitizedSourceText);
  const matchIndex = normalizedSource.indexOf(normalizedQuote);
  if (matchIndex === -1) {
    return {
      verified: false,
      rejected: {
        claim: item.claim,
        evidenceQuote: item.evidenceQuote,
        reason: 'QUOTE_NOT_FOUND_IN_SOURCE',
      },
    };
  }

  const proofHash = crypto
    .createHash('sha256')
    .update(`${sha256SourceHash}|${normalizedQuote}`, 'utf8')
    .digest('hex');

  return {
    verified: true,
    record: {
      claim: item.claim,
      evidenceQuote: item.evidenceQuote,
      normalizedQuote,
      proofHash,
      matchIndex,
    },
  };
}

export function filterVerifiedClaims<TClaim>(
  fullSanitizedSourceText: string,
  sha256SourceHash: string,
  items: ReadonlyArray<VerifiableClaimInput<TClaim>>
): {
  accepted: Array<VerifiedClaimRecord<TClaim>>;
  rejected: Array<RejectedClaimRecord<TClaim>>;
} {
  const accepted: Array<VerifiedClaimRecord<TClaim>> = [];
  const rejected: Array<RejectedClaimRecord<TClaim>> = [];

  for (const item of items) {
    const check = verifyClaimQuote(fullSanitizedSourceText, sha256SourceHash, item);
    if (check.verified) {
      accepted.push(check.record);
    } else {
      rejected.push(check.rejected);
    }
  }

  return { accepted, rejected };
}

// ============================================================================
// 3. RESILIENT OLLAMA / BIFROST STRUCTURED INFERENCE POOL
// ============================================================================

export type LlmEndpointProtocol = 'ollama-native' | 'openai-compatible';

export interface LlmEndpointProfile {
  id: string;
  baseUrl: string;
  protocol: LlmEndpointProtocol;
  apiKey?: string;
  basicAuth?: string;
  allowedModels: ReadonlyArray<string>;
  timeoutMs: number;
  cooldownOnFailureMs?: number;
  allowPrivateNetwork?: boolean;
}

export interface ResilientOllamaPoolConfig {
  endpoints: ReadonlyArray<LlmEndpointProfile>;
  governor: EgressNoiseGovernor;
  dailyTokenBudget?: number;
}

export interface RunStructuredInferenceParams<TResult> {
  model: string;
  staticSystemPrompt: string;
  dynamicUserPrompt: string;
  imagesBase64?: ReadonlyArray<string>;
  jsonSchema: Record<string, unknown>;
  numCtx?: number;
  temperature?: number;
  think?: boolean;
  deterministicFallback?: () => TResult | Promise<TResult>;
}

export interface RunStructuredInferenceOutput<TResult> {
  result: TResult;
  endpointUsed: string;
  usedFallback: boolean;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}

interface EndpointTelemetryState {
  cooldownUntilMs: number;
  totalCalls: number;
  successCalls: number;
  failedCalls: number;
  lastError?: string;
  lastLatencyMs?: number;
  verifiedModelsOnBoot: string[];
  missingAllowedModelsOnBoot: string[];
}

export interface OllamaPoolTelemetrySnapshot {
  generatedAtIso: string;
  dailyTokenBudget: number;
  dailyTokensConsumed: number;
  budgetDayUtc: string;
  fallbackInvocations: number;
  endpoints: Record<
    string,
    {
      baseUrlHost: string;
      protocol: LlmEndpointProtocol;
      allowedModels: ReadonlyArray<string>;
      inCooldown: boolean;
      cooldownRemainingMs: number;
      totalCalls: number;
      successCalls: number;
      failedCalls: number;
      lastLatencyMs?: number;
      lastError?: string;
      verifiedModelsOnBoot: string[];
      missingAllowedModelsOnBoot: string[];
    }
  >;
}

function encodeBasicAuthHeader(rawBasicAuth: string): string {
  const trimmed = rawBasicAuth.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase().startsWith('basic ')) {
    return trimmed;
  }
  if (trimmed.includes(':')) {
    return `Basic ${Buffer.from(trimmed, 'utf8').toString('base64')}`;
  }
  return `Basic ${trimmed}`;
}

function buildEndpointAuthHeaders(profile: LlmEndpointProfile): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (profile.basicAuth?.trim()) {
    headers.Authorization = encodeBasicAuthHeader(profile.basicAuth);
  } else if (profile.apiKey?.trim()) {
    const cleanKey = profile.apiKey.trim();
    headers.Authorization = cleanKey.toLowerCase().startsWith('bearer ')
      ? cleanKey
      : `Bearer ${cleanKey}`;
  }
  return headers;
}

export class ResilientOllamaPool {
  private readonly endpoints: ReadonlyArray<LlmEndpointProfile>;
  private readonly governor: EgressNoiseGovernor;
  private readonly dailyTokenBudget: number;
  private readonly endpointStates = new Map<string, EndpointTelemetryState>();
  private dailyTokensConsumed = 0;
  private budgetDayUtc = new Date().toISOString().slice(0, 10);
  private fallbackInvocations = 0;

  constructor(config: ResilientOllamaPoolConfig) {
    this.endpoints = [...config.endpoints];
    this.governor = config.governor;
    this.dailyTokenBudget = Math.max(1_000, config.dailyTokenBudget ?? 500_000);
    for (const ep of this.endpoints) {
      this.endpointStates.set(ep.id, {
        cooldownUntilMs: 0,
        totalCalls: 0,
        successCalls: 0,
        failedCalls: 0,
        verifiedModelsOnBoot: [],
        missingAllowedModelsOnBoot: [],
      });
    }
  }

  private rotateDailyBudgetIfNeeded(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.budgetDayUtc) {
      this.budgetDayUtc = today;
      this.dailyTokensConsumed = 0;
    }
  }

  /**
   * Passively audits `/api/tags` on boot for an `ollama-native` endpoint against its
   * closed `allowedModels` list without exposing any public pull route.
   */
  public async ensureAllowedModelsOnBoot(profileId: string): Promise<{
    reachable: boolean;
    availableAllowedModels: string[];
    missingAllowedModels: string[];
  }> {
    const profile = this.endpoints.find((e) => e.id === profileId);
    if (!profile || profile.protocol !== 'ollama-native') {
      return {
        reachable: false,
        availableAllowedModels: [],
        missingAllowedModels: [],
      };
    }

    const state = this.endpointStates.get(profile.id)!;
    const tagsUrl = `${profile.baseUrl.replace(/\/$/, '')}/api/tags`;

    try {
      const resp = await this.governor.fetch(tagsUrl, {
        method: 'GET',
        headers: buildEndpointAuthHeaders(profile),
        timeoutMs: Math.min(profile.timeoutMs, 5_000),
        maxRetries: 0,
        allowPrivateNetworkOverride: profile.allowPrivateNetwork,
      });

      if (!resp.ok) {
        return {
          reachable: false,
          availableAllowedModels: [],
          missingAllowedModels: [...profile.allowedModels],
        };
      }

      const data = (await resp.json()) as { models?: Array<{ name?: string; model?: string }> };
      const remoteNames = new Set(
        (data.models ?? [])
          .map((m) => String(m?.name ?? m?.model ?? '').trim())
          .filter(Boolean)
      );

      const availableAllowedModels: string[] = [];
      const missingAllowedModels: string[] = [];
      for (const allowed of profile.allowedModels) {
        if (remoteNames.has(allowed)) {
          availableAllowedModels.push(allowed);
        } else {
          missingAllowedModels.push(allowed);
        }
      }

      state.verifiedModelsOnBoot = availableAllowedModels;
      state.missingAllowedModelsOnBoot = missingAllowedModels;
      return {
        reachable: true,
        availableAllowedModels,
        missingAllowedModels,
      };
    } catch {
      return {
        reachable: false,
        availableAllowedModels: [],
        missingAllowedModels: [...profile.allowedModels],
      };
    }
  }

  public async runStructured<TResult>(
    params: RunStructuredInferenceParams<TResult>
  ): Promise<RunStructuredInferenceOutput<TResult>> {
    this.rotateDailyBudgetIfNeeded();

    const anyAllowsModel = this.endpoints.some((ep) =>
      ep.allowedModels.includes(params.model)
    );
    if (!anyAllowsModel) {
      throw new Error(
        `Modelo "${params.model}" bloqueado: fora da allowlist fixa do ResilientOllamaPool.`
      );
    }

    if (this.dailyTokensConsumed >= this.dailyTokenBudget) {
      if (params.deterministicFallback) {
        this.fallbackInvocations += 1;
        return {
          result: await params.deterministicFallback(),
          endpointUsed: 'deterministic-budget-fallback',
          usedFallback: true,
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: 0,
        };
      }
      throw new Error('Orçamento diário de tokens LLM atingido (DAILY_LLM_TOKEN_BUDGET).');
    }

    const now = Date.now();
    let lastError: Error | null = null;

    for (const profile of this.endpoints) {
      if (!profile.allowedModels.includes(params.model)) continue;
      const state = this.endpointStates.get(profile.id)!;
      if (state.cooldownUntilMs > now) continue;

      const startedMs = Date.now();
      state.totalCalls += 1;

      try {
        const invoked =
          profile.protocol === 'ollama-native'
            ? await this.invokeOllamaNative<TResult>(profile, params)
            : await this.invokeOpenAiCompatible<TResult>(profile, params);

        const latencyMs = Date.now() - startedMs;
        state.successCalls += 1;
        state.lastLatencyMs = latencyMs;
        state.lastError = undefined;
        this.dailyTokensConsumed += invoked.promptTokens + invoked.completionTokens;

        return {
          result: invoked.parsed,
          endpointUsed: profile.id,
          usedFallback: false,
          promptTokens: invoked.promptTokens,
          completionTokens: invoked.completionTokens,
          latencyMs,
        };
      } catch (err) {
        const latencyMs = Date.now() - startedMs;
        state.failedCalls += 1;
        state.lastLatencyMs = latencyMs;
        state.lastError = err instanceof Error ? err.message : String(err);
        state.cooldownUntilMs = Date.now() + (profile.cooldownOnFailureMs ?? 30_000);
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (params.deterministicFallback) {
      this.fallbackInvocations += 1;
      return {
        result: await params.deterministicFallback(),
        endpointUsed: 'deterministic-fallback',
        usedFallback: true,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: 0,
      };
    }

    throw (
      lastError ??
      new Error('Nenhum endpoint LLM disponível ou todos em cooldown no ResilientOllamaPool.')
    );
  }

  private async invokeOllamaNative<TResult>(
    profile: LlmEndpointProfile,
    params: RunStructuredInferenceParams<TResult>
  ): Promise<{ parsed: TResult; promptTokens: number; completionTokens: number }> {
    const url = `${profile.baseUrl.replace(/\/$/, '')}/api/generate`;
    const body: Record<string, unknown> = {
      model: params.model,
      system: params.staticSystemPrompt,
      prompt: params.dynamicUserPrompt,
      stream: false,
      think: params.think ?? false,
      format: params.jsonSchema,
      options: {
        num_ctx: params.numCtx ?? 4096,
        temperature: params.temperature ?? 0,
      },
    };
    if (params.imagesBase64 && params.imagesBase64.length > 0) {
      body.images = [...params.imagesBase64];
    }

    const resp = await this.governor.fetch(url, {
      method: 'POST',
      headers: buildEndpointAuthHeaders(profile),
      body: JSON.stringify(body),
      timeoutMs: profile.timeoutMs,
      maxRetries: 0,
      allowPrivateNetworkOverride: profile.allowPrivateNetwork,
    });

    if (!resp.ok) {
      throw new Error(`Ollama HTTP ${resp.status} em ${profile.id}`);
    }

    const payload = (await resp.json()) as {
      response?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const rawJsonText = String(payload.response ?? '').trim();
    if (!rawJsonText) {
      throw new Error(`Resposta JSON vazia do Ollama em ${profile.id}`);
    }

    const parsed = JSON.parse(rawJsonText) as TResult;
    const estPrompt = Math.ceil(
      (params.staticSystemPrompt.length + params.dynamicUserPrompt.length) / 4
    );
    const estCompletion = Math.ceil(rawJsonText.length / 4);

    return {
      parsed,
      promptTokens: Number(payload.prompt_eval_count ?? estPrompt),
      completionTokens: Number(payload.eval_count ?? estCompletion),
    };
  }

  private async invokeOpenAiCompatible<TResult>(
    profile: LlmEndpointProfile,
    params: RunStructuredInferenceParams<TResult>
  ): Promise<{ parsed: TResult; promptTokens: number; completionTokens: number }> {
    const base = profile.baseUrl.replace(/\/$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

    const userContent: Array<Record<string, unknown>> = [
      { type: 'text', text: params.dynamicUserPrompt },
    ];
    if (params.imagesBase64 && params.imagesBase64.length > 0) {
      for (const b64 of params.imagesBase64) {
        userContent.push({
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${b64}` },
        });
      }
    }

    const body = {
      model: params.model,
      temperature: params.temperature ?? 0,
      messages: [
        { role: 'system', content: params.staticSystemPrompt },
        {
          role: 'user',
          content:
            params.imagesBase64 && params.imagesBase64.length > 0
              ? userContent
              : params.dynamicUserPrompt,
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'faixasegura_structured_output',
          strict: true,
          schema: params.jsonSchema,
        },
      },
    };

    const resp = await this.governor.fetch(url, {
      method: 'POST',
      headers: buildEndpointAuthHeaders(profile),
      body: JSON.stringify(body),
      timeoutMs: profile.timeoutMs,
      maxRetries: 0,
      allowPrivateNetworkOverride: profile.allowPrivateNetwork,
    });

    if (!resp.ok) {
      throw new Error(`OpenAI-compatible gateway HTTP ${resp.status} em ${profile.id}`);
    }

    const payload = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const rawJsonText = String(payload.choices?.[0]?.message?.content ?? '').trim();
    if (!rawJsonText) {
      throw new Error(`Resposta JSON vazia do gateway ${profile.id}`);
    }

    return {
      parsed: JSON.parse(rawJsonText) as TResult,
      promptTokens: Number(payload.usage?.prompt_tokens ?? 0),
      completionTokens: Number(payload.usage?.completion_tokens ?? 0),
    };
  }

  public resetCooldownsForTesting(): void {
    this.fallbackInvocations = 0;
    this.dailyTokensConsumed = 0;
    for (const st of this.endpointStates.values()) {
      st.cooldownUntilMs = 0;
      st.totalCalls = 0;
      st.successCalls = 0;
      st.failedCalls = 0;
      st.lastError = undefined;
    }
  }

  public getPoolTelemetry(): OllamaPoolTelemetrySnapshot {
    this.rotateDailyBudgetIfNeeded();
    const now = Date.now();
    const endpoints: OllamaPoolTelemetrySnapshot['endpoints'] = {};

    for (const ep of this.endpoints) {
      const st = this.endpointStates.get(ep.id)!;
      let baseUrlHost = ep.baseUrl;
      try {
        baseUrlHost = new URL(ep.baseUrl).host;
      } catch {
        // Keep raw host fallback
      }
      endpoints[ep.id] = {
        baseUrlHost,
        protocol: ep.protocol,
        allowedModels: ep.allowedModels,
        inCooldown: st.cooldownUntilMs > now,
        cooldownRemainingMs: Math.max(0, st.cooldownUntilMs - now),
        totalCalls: st.totalCalls,
        successCalls: st.successCalls,
        failedCalls: st.failedCalls,
        lastLatencyMs: st.lastLatencyMs,
        lastError: st.lastError,
        verifiedModelsOnBoot: st.verifiedModelsOnBoot,
        missingAllowedModelsOnBoot: st.missingAllowedModelsOnBoot,
      };
    }

    return {
      generatedAtIso: new Date().toISOString(),
      dailyTokenBudget: this.dailyTokenBudget,
      dailyTokensConsumed: this.dailyTokensConsumed,
      budgetDayUtc: this.budgetDayUtc,
      fallbackInvocations: this.fallbackInvocations,
      endpoints,
    };
  }
}
