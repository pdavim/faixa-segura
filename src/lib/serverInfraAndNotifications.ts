import pg from 'pg';
import { Redis } from 'ioredis';
import * as webPushNs from 'web-push';
import type { PushSubscription } from 'web-push';
import type { ComplianceCertificate, ParcelRecord, QuoteLead } from '../types/domain.ts';
import { wgs84ToPtTm06 } from './spatialEngine.ts';
import { ALLOWED_WEBPUSH_HOST_SUFFIXES, validateSafeExternalUrl } from './urlSafety.ts';

const { Pool } = pg;
const webPush = (
  'default' in webPushNs && webPushNs.default ? webPushNs.default : webPushNs
) as typeof webPushNs;

export interface ExternalChannelReceipt {
  channel: 'TELEGRAM' | 'WEBPUSH' | 'EMAIL';
  delivered: boolean;
  providerLabel: string;
  detailPt: string;
}

export interface ServerIntegrationCapabilities {
  postgresConfigured: boolean;
  postgresConnected: boolean;
  redisConfigured: boolean;
  redisConnected: boolean;
  copernicusOAuthConfigured: boolean;
  eredesApiKeyConfigured: boolean;
  orthophotoCvMicroserviceConfigured: boolean;
  ollamaApiKeyConfigured: boolean;
  telegramBotConfigured: boolean;
  webPushVapidReady: boolean;
  vapidEnvConfigured: boolean;
  emailDispatchConfigured: boolean;
}

/**
 * Non-blocking PostgreSQL/PostGIS (`DATABASE_URL`) & Redis (`REDIS_URL`) persistence + cache bridge.
 * Falls back cleanly to in-memory Map storage when external daemons are absent (e.g. serverless dev preview).
 */
export class ServerInfraBridge {
  private pgPool: pg.Pool | null = null;
  private pgReady = false;
  private redisClient: Redis | null = null;
  private redisReady = false;
  private memoryCache = new Map<string, { expiresAt: number; json: string }>();

  public async initializeFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<void> {
    const dbUrl = env.DATABASE_URL?.trim();
    if (dbUrl) {
      try {
        const pool = new Pool({
          connectionString: dbUrl,
          max: 4,
          connectionTimeoutMillis: 1800,
          idleTimeoutMillis: 15000,
        });
        pool.on('error', () => {
          this.pgReady = false;
        });
        await pool.query(
          `CREATE TABLE IF NOT EXISTS faixasegura_kv_store (
             collection VARCHAR(48) NOT NULL,
             doc_id VARCHAR(128) NOT NULL,
             payload JSONB NOT NULL,
             updated_at TIMESTAMPTZ DEFAULT NOW(),
             PRIMARY KEY (collection, doc_id)
           );`
        );
        this.pgPool = pool;
        this.pgReady = true;
      } catch {
        this.pgReady = false;
      }
    }

    const redisUrl = env.REDIS_URL?.trim();
    if (redisUrl) {
      try {
        const client = new Redis(redisUrl, {
          lazyConnect: true,
          connectTimeout: 1500,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          retryStrategy: (times) => (times > 2 ? null : Math.min(times * 400, 1200)),
        });
        client.on('error', () => {
          this.redisReady = false;
        });
        await client.connect();
        await client.ping();
        this.redisClient = client;
        this.redisReady = true;
      } catch {
        this.redisReady = false;
      }
    }
  }

  public isPostgresConnected(): boolean {
    return this.pgReady;
  }

  public isRedisConnected(): boolean {
    return this.redisReady;
  }

  private setBoundedMemoryCache(key: string, serialized: string, ttlSeconds: number): void {
    const maxL1Entries = 500;
    const cappedL1TtlSec = Math.min(15, Math.max(1, Math.round(ttlSeconds)));
    if (this.memoryCache.has(key)) {
      this.memoryCache.delete(key);
    } else if (this.memoryCache.size >= maxL1Entries) {
      const lruKey = this.memoryCache.keys().next().value;
      if (lruKey !== undefined) {
        this.memoryCache.delete(lruKey);
      }
    }
    this.memoryCache.set(key, {
      expiresAt: Date.now() + cappedL1TtlSec * 1000,
      json: serialized,
    });
  }

  public async cacheGetJson<T>(key: string): Promise<T | null> {
    const entry = this.memoryCache.get(key);
    if (entry) {
      if (entry.expiresAt > Date.now()) {
        // LRU promotion
        this.memoryCache.delete(key);
        this.memoryCache.set(key, entry);
        try {
          return JSON.parse(entry.json) as T;
        } catch {
          this.memoryCache.delete(key);
        }
      } else {
        this.memoryCache.delete(key);
      }
    }

    if (this.redisReady && this.redisClient) {
      try {
        const raw = await this.redisClient.get(`fs:${key}`);
        if (raw) {
          const { gunzipSync } = await import('node:zlib');
          const jsonText = raw.startsWith('gz:')
            ? gunzipSync(Buffer.from(raw.slice(3), 'base64')).toString('utf8')
            : raw;
          this.setBoundedMemoryCache(key, jsonText, 15);
          return JSON.parse(jsonText) as T;
        }
      } catch {
        // Fall through on transient Redis error
      }
    }
    return null;
  }

  public async cacheSetJson<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    const serialized = JSON.stringify(value);
    this.setBoundedMemoryCache(key, serialized, ttlSeconds);
    if (this.redisReady && this.redisClient) {
      try {
        const rawBytes = Buffer.from(serialized, 'utf8');
        let redisPayload = serialized;
        if (rawBytes.byteLength > 8192) {
          const { gzipSync } = await import('node:zlib');
          redisPayload = `gz:${gzipSync(rawBytes, { level: 6 }).toString('base64')}`;
        }
        await this.redisClient.set(
          `fs:${key}`,
          redisPayload,
          'EX',
          Math.max(1, Math.round(ttlSeconds))
        );
      } catch {
        // Non-fatal cache write failure
      }
    }
  }

  public async cacheInvalidateKey(key: string): Promise<number> {
    let removed = 0;
    if (this.memoryCache.delete(key)) {
      removed += 1;
    }
    if (this.redisReady && this.redisClient) {
      try {
        removed += await this.redisClient.del(`fs:${key}`);
      } catch {
        // Non-fatal invalidation failure
      }
    }
    return removed;
  }

  public async cacheInvalidatePrefix(prefix: string): Promise<number> {
    let removed = 0;
    for (const k of Array.from(this.memoryCache.keys())) {
      if (k.startsWith(prefix)) {
        this.memoryCache.delete(k);
        removed += 1;
      }
    }
    if (this.redisReady && this.redisClient) {
      try {
        let cursor = '0';
        const matchPattern = `fs:${prefix}*`;
        do {
          const [nextCursor, keys] = await this.redisClient.scan(
            cursor,
            'MATCH',
            matchPattern,
            'COUNT',
            100
          );
          cursor = nextCursor;
          if (keys.length > 0) {
            removed += await this.redisClient.del(...keys);
          }
        } while (cursor !== '0');
      } catch {
        // Non-fatal Redis scan failure
      }
    }
    return removed;
  }

  public async persistDocument(collection: string, docId: string, payload: unknown): Promise<boolean> {
    if (!this.pgReady || !this.pgPool) return false;
    try {
      await this.pgPool.query(
        `INSERT INTO faixasegura_kv_store (collection, doc_id, payload, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (collection, doc_id)
         DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW();`,
        [collection, docId, JSON.stringify(payload)]
      );
      return true;
    } catch {
      return false;
    }
  }

  public async persistParcelPostgis(parcel: ParcelRecord): Promise<boolean> {
    const kvSaved = await this.persistDocument('parcels', parcel.id, {
      ...parcel,
      cvAnalysis: parcel.cvAnalysis
        ? { ...parcel.cvAnalysis, overlayDataUrl: undefined }
        : undefined,
    });
    if (!this.pgReady || !this.pgPool || parcel.vertices.length < 3) return kvSaved;

    // Also attempt PostGIS geometry upsert if faixasegura.user_parcels exists
    try {
      const tmPts = parcel.vertices.map(wgs84ToPtTm06);
      const closed = [...tmPts, tmPts[0]];
      const wkt3763 = `POLYGON((${closed.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(', ')}))`;
      await this.pgPool.query(
        `INSERT INTO faixasegura.user_parcels (
           label, dico, dicofre, municipality, district, matrix_article, bupi_rgg_id,
           total_area_m2, avg_slope_pct, geom_3763,
           zone1_immediate_m2, zone2_near_m2, zone3_extended_m2,
           mandatory_clean_area_m2, third_party_clean_area_m2, exempt_area_m2,
           max_hazard_level, is_priority_parish
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_GeomFromText($10, 3763)), 3)),
           $11, $12, $13, $14, $15, $16, $17, $18
         ) ON CONFLICT DO NOTHING;`,
        [
          parcel.label.slice(0, 100),
          parcel.dico.slice(0, 4),
          parcel.dicofre.slice(0, 6),
          parcel.municipality.slice(0, 80),
          parcel.district.slice(0, 60),
          parcel.matrixArticle.slice(0, 40),
          parcel.bupiRggId.slice(0, 64),
          parcel.spatial.totalAreaM2,
          parcel.avgSlopePct,
          wkt3763,
          parcel.spatial.zone1ImmediateM2,
          parcel.spatial.zone2NearM2,
          parcel.spatial.zone3ExtendedM2,
          parcel.spatial.mandatoryCleanAreaM2,
          parcel.spatial.thirdPartyEasementM2,
          parcel.spatial.exemptAreaM2,
          parcel.hazardLevel,
          parcel.isPriorityParish,
        ]
      );
    } catch {
      // Schema faixasegura.user_parcels optional outside full PostGIS container
    }
    return kvSaved;
  }

  public async persistCertificate(cert: ComplianceCertificate): Promise<boolean> {
    return this.persistDocument('certificates', cert.shortCode, cert);
  }

  public async persistQuoteLead(lead: QuoteLead): Promise<boolean> {
    return this.persistDocument('quotes', lead.id, lead);
  }

  private memoryLocks = new Map<string, { ownerToken: string; expiresAtMs: number }>();

  /**
   * FS2-018: Distributed Redis worker lock (`SET lock:<workerName> <ownerToken> NX EX 55`)
   * with atomic compare-and-delete release and local memory lease fallback so rolling-update
   * replicas (e.g. Dokploy 15-30s overlap) never run duplicate background cron cycles.
   */
  public async acquireDistributedWorkerLock(params: {
    workerName: string;
    ttlSeconds?: number;
    ownerToken?: string;
  }): Promise<{
    acquired: boolean;
    lockKey: string;
    ownerToken: string;
    backend: 'REDIS_NX_EX' | 'MEMORY_LEASE';
  }> {
    const cleanWorker = params.workerName.replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 64) || 'alert-worker';
    const lockKey = `lock:${cleanWorker}`;
    const ttlSeconds = Math.max(5, Math.round(params.ttlSeconds ?? 55));
    const ownerToken =
      params.ownerToken?.trim() ||
      `pid-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (this.redisReady && this.redisClient) {
      try {
        const res = await this.redisClient.set(lockKey, ownerToken, 'EX', ttlSeconds, 'NX');
        return {
          acquired: res === 'OK',
          lockKey,
          ownerToken,
          backend: 'REDIS_NX_EX',
        };
      } catch {
        // Fall back cleanly to process lease lock if Redis connection drops mid-cycle
      }
    }

    const now = Date.now();
    const current = this.memoryLocks.get(lockKey);
    if (current && current.expiresAtMs > now && current.ownerToken !== ownerToken) {
      return {
        acquired: false,
        lockKey,
        ownerToken,
        backend: 'MEMORY_LEASE',
      };
    }

    this.memoryLocks.set(lockKey, {
      ownerToken,
      expiresAtMs: now + ttlSeconds * 1000,
    });
    return {
      acquired: true,
      lockKey,
      ownerToken,
      backend: 'MEMORY_LEASE',
    };
  }

  public async releaseDistributedWorkerLock(params: {
    lockKey: string;
    ownerToken: string;
  }): Promise<boolean> {
    if (this.redisReady && this.redisClient) {
      try {
        const luaCompareAndDelete =
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
        const deleted = await this.redisClient.eval(
          luaCompareAndDelete,
          1,
          params.lockKey,
          params.ownerToken
        );
        return Number(deleted) === 1;
      } catch {
        // Fall through to memory cleanup
      }
    }

    const existing = this.memoryLocks.get(params.lockKey);
    if (existing && existing.ownerToken === params.ownerToken) {
      this.memoryLocks.delete(params.lockKey);
      return true;
    }
    return false;
  }

  public async withDistributedWorkerLock<T>(
    params: { workerName: string; ttlSeconds?: number; ownerToken?: string },
    workFn: () => Promise<T>
  ): Promise<{ executed: boolean; lockKey: string; result?: T }> {
    const lease = await this.acquireDistributedWorkerLock(params);
    if (!lease.acquired) {
      return { executed: false, lockKey: lease.lockKey };
    }
    try {
      const result = await workFn();
      return { executed: true, lockKey: lease.lockKey, result };
    } finally {
      await this.releaseDistributedWorkerLock({
        lockKey: lease.lockKey,
        ownerToken: lease.ownerToken,
      });
    }
  }

  /**
   * FS2-018: Per-recipient + per-event idempotency deduplication (`SET alert-dedup:<recipient>:<event> NX EX <ttl>`)
   * preventing duplicate Push / Telegram notifications across multi-replica deployments.
   */
  public async claimRecipientAlertIdempotencyKey(params: {
    recipientId: string;
    eventKey: string;
    channel: 'TELEGRAM' | 'WEBPUSH' | 'EMAIL';
    ttlSeconds?: number;
  }): Promise<{ claimed: boolean; idempotencyKey: string }> {
    const cleanRecipient = params.recipientId.replace(/[^a-zA-Z0-9@_.:-]/g, '').slice(0, 96) || 'anon';
    const cleanEvent = params.eventKey.replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 120) || 'evt';
    const ttlSeconds = Math.max(60, Math.round(params.ttlSeconds ?? 24 * 3600));
    const idempotencyKey = `alert-dedup:${params.channel}:${cleanRecipient}:${cleanEvent}`;

    if (this.redisReady && this.redisClient) {
      try {
        const res = await this.redisClient.set(
          `fs:${idempotencyKey}`,
          JSON.stringify({ claimedAtIso: new Date().toISOString() }),
          'EX',
          ttlSeconds,
          'NX'
        );
        return { claimed: res === 'OK', idempotencyKey };
      } catch {
        // Fall back to memory/cache JSON check
      }
    }

    const existing = await this.cacheGetJson<{ claimedAtIso: string }>(idempotencyKey);
    if (existing) {
      return { claimed: false, idempotencyKey };
    }
    await this.cacheSetJson(idempotencyKey, { claimedAtIso: new Date().toISOString() }, ttlSeconds);
    return { claimed: true, idempotencyKey };
  }

  /**
   * FS-018: 24-hour idempotency key (`parcelId + isoDate + alertType`) backed by Redis
   * (with local TTL cache fallback) to prevent duplicate Telegram/Push dispatches.
   */
  public async claimAlertIdempotencyKey(params: {
    parcelId: string;
    alertType: string;
    isoDate?: string;
    ttlSeconds?: number;
  }): Promise<{ claimed: boolean; idempotencyKey: string }> {
    const dayKey = (params.isoDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    return this.claimRecipientAlertIdempotencyKey({
      recipientId: params.parcelId,
      eventKey: `${dayKey}:${params.alertType}`,
      channel: 'TELEGRAM',
      ttlSeconds: params.ttlSeconds ?? 24 * 3600,
    });
  }
}

/**
 * Formats a concise Portuguese Markdown message for Telegram Bot API (`@FaixaSeguraBot`).
 */
export function formatTelegramHazardAlertPt(params: {
  parcelLabel: string;
  municipality: string;
  headline: string;
  detail: string;
  appUrl?: string;
}): string {
  const linkLine = params.appUrl ? `\nAbrir Raio-X: ${params.appUrl}` : '';
  return (
    `🔥 *FaixaSegura SGIFR — Alerta de Terreno*\n` +
    `Terreno: *${params.parcelLabel}* (${params.municipality})\n` +
    `Ocorrência: ${params.headline}\n` +
    `${params.detail}${linkLine}`
  );
}

/**
 * Dispatches a message via the official Telegram Bot HTTP API (`TELEGRAM_BOT_TOKEN` + `chatId`).
 */
export async function dispatchTelegramAlert(params: {
  botToken?: string;
  chatId?: string;
  text: string;
  eventKey?: string;
  infraBridge?: Pick<ServerInfraBridge, 'claimRecipientAlertIdempotencyKey'>;
  fetchImpl?: typeof fetch;
}): Promise<ExternalChannelReceipt> {
  const token = params.botToken?.trim();
  const chatId = params.chatId?.trim();
  const fetchFn = params.fetchImpl ?? fetch;

  if (!token || !chatId) {
    return {
      channel: 'TELEGRAM',
      delivered: false,
      providerLabel: 'Telegram Bot API (Por configurar no servidor)',
      detailPt:
        'Defina TELEGRAM_BOT_TOKEN e TELEGRAM_DEFAULT_CHAT_ID no servidor para entrega 24/7 via Telegram.',
    };
  }

  if (params.infraBridge && params.eventKey) {
    const dedup = await params.infraBridge.claimRecipientAlertIdempotencyKey({
      recipientId: chatId,
      eventKey: params.eventKey,
      channel: 'TELEGRAM',
    });
    if (!dedup.claimed) {
      return {
        channel: 'TELEGRAM',
        delivered: false,
        providerLabel: 'Telegram Bot API (Idempotência Redis)',
        detailPt: `Alerta duplicado suprimido por chave de idempotência (${dedup.idempotencyKey}).`,
      };
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const resp = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: params.text,
        parse_mode: 'Markdown',
        disable_web_page_preview: true,
      }),
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      return {
        channel: 'TELEGRAM',
        delivered: false,
        providerLabel: 'Telegram Bot API',
        detailPt: `Telegram respondeu HTTP ${resp.status} ao enviar para o chat ${chatId}.`,
      };
    }
    return {
      channel: 'TELEGRAM',
      delivered: true,
      providerLabel: 'Telegram Bot API (@FaixaSeguraBot)',
      detailPt: `Alerta entregue em tempo real no Telegram (chat ${chatId}).`,
    };
  } catch {
    return {
      channel: 'TELEGRAM',
      delivered: false,
      providerLabel: 'Telegram Bot API',
      detailPt: 'Falha de rede ao contactar api.telegram.org.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dispatches transactional email via Resend (`RESEND_API_KEY`) or generic JSON webhook (`SMTP_WEBHOOK_URL`).
 */
export async function dispatchTransactionalEmailOrWebhook(params: {
  resendApiKey?: string;
  fromEmail?: string;
  smtpWebhookUrl?: string;
  toEmails: string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  fetchImpl?: typeof fetch;
}): Promise<ExternalChannelReceipt> {
  const apiKey = params.resendApiKey?.trim();
  const webhookUrl = params.smtpWebhookUrl?.trim();
  const from = params.fromEmail?.trim() || 'FaixaSegura SGIFR <alertas@faixasegura.pt>';
  const recipients = params.toEmails.map((e) => e.trim()).filter(Boolean);
  const fetchFn = params.fetchImpl ?? fetch;

  if (recipients.length === 0) {
    return {
      channel: 'EMAIL',
      delivered: false,
      providerLabel: 'Despacho Email',
      detailPt: 'Sem destinatários de email válidos.',
    };
  }

  if (apiKey) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    try {
      const resp = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: recipients,
          subject: params.subject,
          text: params.textBody,
          html: params.htmlBody ?? `<pre style="font-family:sans-serif">${params.textBody}</pre>`,
        }),
        signal: ctrl.signal,
      });
      if (resp.ok) {
        return {
          channel: 'EMAIL',
          delivered: true,
          providerLabel: 'Resend Transactional Email',
          detailPt: `Notificação enviada por email para ${recipients.length} destinatário(s).`,
        };
      }
      return {
        channel: 'EMAIL',
        delivered: false,
        providerLabel: 'Resend Transactional Email',
        detailPt: `Serviço Resend devolveu HTTP ${resp.status}.`,
      };
    } catch {
      return {
        channel: 'EMAIL',
        delivered: false,
        providerLabel: 'Resend Transactional Email',
        detailPt: 'Falha de ligação ao serviço de email Resend.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (webhookUrl) {
    const safeCheck = validateSafeExternalUrl(webhookUrl, { allowHttp: false });
    if (!safeCheck.valid) {
      return {
        channel: 'EMAIL',
        delivered: false,
        providerLabel: 'SMTP Webhook',
        detailPt: safeCheck.reasonPt || 'URL de webhook bloqueado por política de segurança.',
      };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const resp = await fetchFn(safeCheck.normalizedUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: recipients,
          subject: params.subject,
          text: params.textBody,
        }),
        signal: ctrl.signal,
      });
      if (resp.ok) {
        return {
          channel: 'EMAIL',
          delivered: true,
          providerLabel: 'SMTP Webhook',
          detailPt: `Pedido despachado via webhook SMTP para ${recipients.length} destinatário(s).`,
        };
      }
    } catch {
      // Fall through
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    channel: 'EMAIL',
    delivered: false,
    providerLabel: 'Bolsa Interna FaixaSegura',
    detailPt: `Registado na bolsa interna (${recipients.length} prestador(es) elegível(eis)); configure RESEND_API_KEY ou SMTP_WEBHOOK_URL para envio SMTP externo.`,
  };
}

/**
 * RFC 8291 Web Push VAPID Hub (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` + ephemeral runtime fallback).
 */
export class WebPushNotificationHub {
  private publicKey: string;
  private privateKey: string;
  private subject: string;
  private envConfigured: boolean;
  private subscriptions = new Map<string, PushSubscription>();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const envPub = env.VAPID_PUBLIC_KEY?.trim();
    const envPriv = env.VAPID_PRIVATE_KEY?.trim();
    this.subject = env.VAPID_SUBJECT?.trim() || 'mailto:alertas@faixasegura.pt';

    if (envPub && envPriv) {
      try {
        webPush.setVapidDetails(this.subject, envPub, envPriv);
        this.publicKey = envPub;
        this.privateKey = envPriv;
        this.envConfigured = true;
        return;
      } catch {
        // Malformed env VAPID key — fall back safely to runtime ephemeral keys
      }
    }

    const generated = webPush.generateVAPIDKeys();
    this.publicKey = generated.publicKey;
    this.privateKey = generated.privateKey;
    this.envConfigured = false;
    webPush.setVapidDetails(this.subject, this.publicKey, this.privateKey);
  }

  public getPublicKey(): string {
    return this.publicKey;
  }

  public isEnvConfigured(): boolean {
    return this.envConfigured;
  }

  public getSubscriptionCount(): number {
    return this.subscriptions.size;
  }

  public registerSubscription(sub: PushSubscription): { ok: boolean; count: number } {
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      return { ok: false, count: this.subscriptions.size };
    }
    const endpointCheck = validateSafeExternalUrl(sub.endpoint, {
      allowHttp: false,
      allowedHostSuffixes: ALLOWED_WEBPUSH_HOST_SUFFIXES,
    });
    if (!endpointCheck.valid) {
      return { ok: false, count: this.subscriptions.size };
    }
    this.subscriptions.set(endpointCheck.normalizedUrl, {
      ...sub,
      endpoint: endpointCheck.normalizedUrl,
    });
    return { ok: true, count: this.subscriptions.size };
  }

  public async broadcastPush(payload: {
    title: string;
    body: string;
    url?: string;
    tag?: string;
    eventKey?: string;
    dedupTtlSeconds?: number;
    infraBridge?: ServerInfraBridge;
  }): Promise<ExternalChannelReceipt> {
    if (this.subscriptions.size === 0) {
      return {
        channel: 'WEBPUSH',
        delivered: false,
        providerLabel: 'Web Push VAPID (RFC 8291)',
        detailPt:
          'Sem subscrições PushManager ativas neste navegador (clique em «Ativar Alertas no Dispositivo»).',
      };
    }

    const message = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/?autostart=1',
      tag: payload.tag || 'faixasegura-hazard',
    });

    let deliveredCount = 0;
    let deduplicatedCount = 0;
    for (const [endpoint, sub] of this.subscriptions.entries()) {
      if (payload.infraBridge && payload.eventKey) {
        const shouldSend = await payload.infraBridge.claimRecipientAlertIdempotencyKey({
          channel: 'WEBPUSH',
          recipientId: endpoint,
          eventKey: payload.eventKey,
          ttlSeconds: payload.dedupTtlSeconds ?? 21_600,
        });
        if (!shouldSend) {
          deduplicatedCount += 1;
          continue;
        }
      }
      try {
        await webPush.sendNotification(sub, message, { TTL: 3600 });
        deliveredCount += 1;
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          this.subscriptions.delete(endpoint);
        }
      }
    }

    if (deliveredCount === 0 && deduplicatedCount > 0) {
      return {
        channel: 'WEBPUSH',
        delivered: true,
        providerLabel: 'Web Push VAPID (Deduplicado)',
        detailPt: `Alerta Web Push já entregue neste ciclo (${deduplicatedCount} subscrição(ões) deduplicada(s) para o evento «${payload.eventKey}»).`,
      };
    }

    return {
      channel: 'WEBPUSH',
      delivered: deliveredCount > 0,
      providerLabel: 'Web Push VAPID (RFC 8291)',
      detailPt:
        deliveredCount > 0
          ? `Notificação Web Push cifrada entregue a ${deliveredCount} dispositivo(s).`
          : 'Subscrição Web Push registada, mas o endpoint push do navegador rejeitou a entrega.',
    };
  }
}
