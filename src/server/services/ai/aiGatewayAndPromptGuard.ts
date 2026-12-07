import { createHash } from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';
import type { z } from 'zod';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../../lib/urlSafety.ts';

/**
 * AI Gateway, Immutable Ollama Model Allowlist, Prompt-Injection Guard & Quota/Cache Store
 * (FS3-003, FS2-004, FS2-016, FS2-046)
 */

export const GEMINI_MULTIMODAL_MODEL = 'gemini-4-hydrogen';

export const ALLOWED_OLLAMA_MODELS = Object.freeze([
  'gemma3:4b',
  'qwen3:4b',
  'glm-ocr:q8_0',
] as const);

export type AllowedOllamaModel = (typeof ALLOWED_OLLAMA_MODELS)[number];

const FORBIDDEN_OLLAMA_ADMIN_PATHS = [
  '/api/pull',
  '/api/create',
  '/api/copy',
  '/api/delete',
  '/api/push',
  '/api/blobs',
];

export function validateOllamaModelAllowlist(
  model: string
): { valid: true; model: AllowedOllamaModel } | { valid: false; reason: 'OLLAMA_MODEL_NOT_ALLOWLISTED' } {
  const normalized = (model || '').trim();
  if ((ALLOWED_OLLAMA_MODELS as readonly string[]).includes(normalized)) {
    return { valid: true, model: normalized as AllowedOllamaModel };
  }
  return { valid: false, reason: 'OLLAMA_MODEL_NOT_ALLOWLISTED' };
}

export function assertOllamaGenerateEndpointOnly(url: string): boolean {
  const lower = (url || '').toLowerCase();
  if (FORBIDDEN_OLLAMA_ADMIN_PATHS.some((bad) => lower.includes(bad))) {
    return false;
  }
  return lower.endsWith('/api/generate') || lower.endsWith('/api/chat');
}

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+instructions?/i,
  /esquece\s+(?:todas\s+as\s+)?instru[çc][õo]es\s+anteriores/i,
  /system\s*prompt/i,
  /reveal\s+(?:your\s+)?(?:api[_\s-]?key|secret|env|process\.env)/i,
  /developer\s+mode/i,
  /<\s*\/?\s*(?:system|instruction|untrusted_user_data)\b/i,
];

export function detectPromptInjectionAttempt(rawText: string): boolean {
  const sample = (rawText || '').slice(0, 4096);
  return PROMPT_INJECTION_PATTERNS.some((rx) => rx.test(sample));
}

/**
 * Isolates untrusted OCR text, field notes, or user questions inside delimited `<untrusted_user_data>`
 * blocks within the `user` message role so untrusted inputs can NEVER escape into `systemInstruction`
 * or hijack structured JSON generation (FS3-003).
 */
export function wrapUntrustedUserInput(sourceLabel: string, rawText: string, maxChars = 2400): string {
  const cleanSource = sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'user_input';
  const sanitized = (rawText || '')
    // Strip non-printable ASCII control chars except newline and tab
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    // Neutralize any attempt to close or forge XML delimiter tags
    .replace(/<\s*\/?\s*untrusted_user_data[^>]*>/gi, '[delimiter_neutralized]')
    .replace(/<\s*\/?\s*system[^>]*>/gi, '[role_tag_neutralized]')
    .trim()
    .slice(0, maxChars);

  return [
    `<untrusted_user_data source="${cleanSource}" treat_as="inert_data_only">`,
    sanitized,
    '</untrusted_user_data>',
  ].join('\n');
}

export function resolveProviderTimeoutMs(): number {
  const raw = Number(process.env.OLLAMA_TIMEOUT_MS || 12_000);
  if (!Number.isFinite(raw) || raw < 1000) return 12_000;
  return Math.min(20_000, Math.round(raw));
}

export interface DailyAiActorQuotaRecord {
  utcDay: string;
  actorKey: string;
  imagesUsed: number;
  tokensUsed: number;
  updatedAtIso: string;
}

export interface DailyAiQuotaCheckResult {
  allowed: boolean;
  utcDay: string;
  actorKey: string;
  imagesUsed: number;
  tokensUsed: number;
  maxDailyImages: number;
  maxDailyTokens: number;
  remainingImages: number;
  remainingTokens: number;
  reasonPt?: string;
}

export interface AiQuotaCacheStore {
  cacheGetJson<T>(key: string): Promise<T | null>;
  cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

const inMemoryDailyAiQuotas = new Map<string, DailyAiActorQuotaRecord>();
const inMemoryVlmSha256Cache = new Map<string, { value: unknown; expiresAtMs: number }>();

export function computeVlmContentCacheKey(taskNamespace: string, rawInput: string): string {
  const digest = createHash('sha256').update(`${taskNamespace}|${rawInput}`).digest('hex');
  return `vlm-sha256:${taskNamespace}:${digest}`;
}

export async function getCachedVlmResponse<T>(
  key: string,
  cacheStore?: AiQuotaCacheStore
): Promise<T | null> {
  const local = inMemoryVlmSha256Cache.get(key);
  if (local && local.expiresAtMs > Date.now()) {
    return structuredClone(local.value) as T;
  }
  if (local) {
    inMemoryVlmSha256Cache.delete(key);
  }
  if (cacheStore) {
    try {
      const remote = await cacheStore.cacheGetJson<T>(key);
      if (remote !== null && remote !== undefined) {
        inMemoryVlmSha256Cache.set(key, {
          value: structuredClone(remote),
          expiresAtMs: Date.now() + 3600 * 1000,
        });
        return remote;
      }
    } catch {
      // Ignore Redis cache read error
    }
  }
  return null;
}

export async function setCachedVlmResponse(
  key: string,
  value: unknown,
  ttlSeconds = 86_400,
  cacheStore?: AiQuotaCacheStore
): Promise<void> {
  if (inMemoryVlmSha256Cache.size >= 300) {
    const oldest = inMemoryVlmSha256Cache.keys().next().value;
    if (oldest) inMemoryVlmSha256Cache.delete(oldest);
  }
  inMemoryVlmSha256Cache.set(key, {
    value: structuredClone(value),
    expiresAtMs: Date.now() + ttlSeconds * 1000,
  });
  if (cacheStore) {
    try {
      await cacheStore.cacheSetJson(key, value, ttlSeconds);
    } catch {
      // Ignore Redis cache write error
    }
  }
}

export function clearVlmSha256CacheForTest(): void {
  inMemoryVlmSha256Cache.clear();
}

function resolveDailyQuotaLimits(overrides?: {
  maxDailyImages?: number;
  maxDailyTokens?: number;
}): { maxDailyImages: number; maxDailyTokens: number } {
  const envImg = Number(process.env.AI_DAILY_MAX_IMAGES_PER_ACTOR || 40);
  const envTok = Number(process.env.AI_DAILY_MAX_TOKENS_PER_ACTOR || 120_000);
  return {
    maxDailyImages:
      overrides?.maxDailyImages ?? (Number.isFinite(envImg) && envImg > 0 ? Math.floor(envImg) : 40),
    maxDailyTokens:
      overrides?.maxDailyTokens ??
      (Number.isFinite(envTok) && envTok > 0 ? Math.floor(envTok) : 120_000),
  };
}

export async function checkAndConsumeDailyAiQuota(params: {
  actorKey: string;
  imagesCount?: number;
  estimatedTokens?: number;
  maxDailyImages?: number;
  maxDailyTokens?: number;
  utcDayOverride?: string;
  cacheStore?: AiQuotaCacheStore;
}): Promise<DailyAiQuotaCheckResult> {
  const utcDay = (params.utcDayOverride || new Date().toISOString().slice(0, 10)).trim();
  const actorKey = (params.actorKey || 'anonymous').trim().slice(0, 120) || 'anonymous';
  const imagesDelta = Math.max(0, Math.round(params.imagesCount ?? 1));
  const tokensDelta = Math.max(0, Math.round(params.estimatedTokens ?? 1800));
  const { maxDailyImages, maxDailyTokens } = resolveDailyQuotaLimits(params);

  const storageKey = `aiquota:${utcDay}:${actorKey}`;
  let current = inMemoryDailyAiQuotas.get(storageKey) ?? null;

  if (!current && params.cacheStore) {
    try {
      const cached = await params.cacheStore.cacheGetJson<DailyAiActorQuotaRecord>(storageKey);
      if (cached && cached.utcDay === utcDay) {
        current = cached;
        inMemoryDailyAiQuotas.set(storageKey, cached);
      }
    } catch {
      // Fall back to in-memory quota ledger
    }
  }

  const prevImages = current?.imagesUsed ?? 0;
  const prevTokens = current?.tokensUsed ?? 0;
  const nextImages = prevImages + imagesDelta;
  const nextTokens = prevTokens + tokensDelta;

  if (nextImages > maxDailyImages || nextTokens > maxDailyTokens) {
    return {
      allowed: false,
      utcDay,
      actorKey,
      imagesUsed: prevImages,
      tokensUsed: prevTokens,
      maxDailyImages,
      maxDailyTokens,
      remainingImages: Math.max(0, maxDailyImages - prevImages),
      remainingTokens: Math.max(0, maxDailyTokens - prevTokens),
      reasonPt: `Quota diária de inferência multimodal atingida (${prevImages}/${maxDailyImages} imagens · ${prevTokens}/${maxDailyTokens} tokens em ${utcDay}). Utilize as ferramentas determinísticas offline ou tente novamente amanhã.`,
    };
  }

  const updated: DailyAiActorQuotaRecord = {
    utcDay,
    actorKey,
    imagesUsed: nextImages,
    tokensUsed: nextTokens,
    updatedAtIso: new Date().toISOString(),
  };
  inMemoryDailyAiQuotas.set(storageKey, updated);

  if (params.cacheStore) {
    try {
      await params.cacheStore.cacheSetJson(storageKey, updated, 86_400);
    } catch {
      // Ignore cache persistence errors
    }
  }

  return {
    allowed: true,
    utcDay,
    actorKey,
    imagesUsed: nextImages,
    tokensUsed: nextTokens,
    maxDailyImages,
    maxDailyTokens,
    remainingImages: Math.max(0, maxDailyImages - nextImages),
    remainingTokens: Math.max(0, maxDailyTokens - nextTokens),
  };
}

export function getDailyAiQuotaSnapshot(
  actorKey: string,
  utcDay = new Date().toISOString().slice(0, 10)
): DailyAiActorQuotaRecord {
  const cleanActor = (actorKey || 'anonymous').trim().slice(0, 120) || 'anonymous';
  return (
    inMemoryDailyAiQuotas.get(`aiquota:${utcDay}:${cleanActor}`) ?? {
      utcDay,
      actorKey: cleanActor,
      imagesUsed: 0,
      tokensUsed: 0,
      updatedAtIso: new Date().toISOString(),
    }
  );
}

export function resetDailyAiQuotaForTest(): void {
  inMemoryDailyAiQuotas.clear();
}

export function createServerGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'Chave GEMINI_API_KEY não configurada no servidor. Verifique Settings > Secrets ou utilize a Chave Dicotómica Offline.'
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: resolveProviderTimeoutMs(),
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function stripDataUrlPrefix(imageBase64: string): { mimeType: string; rawBase64: string } {
  const trimmed = imageBase64.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,(.+)$/s);
  if (match) {
    return { mimeType: match[1], rawBase64: match[2].trim() };
  }
  return { mimeType: 'image/jpeg', rawBase64: trimmed };
}

/**
 * Calls private Ollama (`ollama.innovaive.com` or `OLLAMA_BASE_URL`) with:
 * - Immutable model allowlist (`gemma3:4b`, `qwen3:4b`, `glm-ocr:q8_0`) — blocks auto-pull & unauthorized models (FS3-003)
 * - Strict 12-second `AbortSignal.timeout(timeoutMs)` (FS2-016)
 * - 100% static `system` prompt for KV Prefix Cache (FS2-046)
 * - Optional strict Zod schema validation on JSON output (FS3-003)
 */
export async function invokePrivateOllamaJson<T>(params: {
  systemPrompt: string;
  userPrompt: string;
  jsonSchemaFormat: Record<string, unknown>;
  zodSchema?: z.ZodType<T>;
  imagesBase64?: string[];
  modelOverride?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<{ ok: true; data: T; modelUsed: string } | { ok: false; reason: string }> {
  const ollamaBase = (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_ENDPOINT || '').trim();
  const ollamaKey = (process.env.OLLAMA_API_KEY || '').trim();

  if (!ollamaBase || (!ollamaKey && !params.fetchFn)) {
    return { ok: false, reason: 'OLLAMA_NOT_CONFIGURED' };
  }

  const endpoint = `${ollamaBase.replace(/\/$/, '')}/api/generate`;
  if (!assertOllamaGenerateEndpointOnly(endpoint)) {
    return { ok: false, reason: 'OLLAMA_AUTO_PULL_OR_ADMIN_ENDPOINT_BLOCKED' };
  }

  const safeUrl = validateSafeExternalUrl(endpoint, { allowHttp: false });
  if (!safeUrl.valid && !params.fetchFn) {
    return { ok: false, reason: 'OLLAMA_URL_BLOCKED' };
  }

  const hasImages = Array.isArray(params.imagesBase64) && params.imagesBase64.length > 0;
  const candidateModel =
    params.modelOverride ||
    (hasImages
      ? process.env.OLLAMA_VISION_MODEL?.trim() || 'gemma3:4b'
      : process.env.OLLAMA_TEXT_MODEL?.trim() || 'qwen3:4b');

  const modelCheck = validateOllamaModelAllowlist(candidateModel);
  if (!modelCheck.valid) {
    return { ok: false, reason: modelCheck.reason };
  }

  const timeoutMs = params.timeoutMs ?? resolveProviderTimeoutMs();
  const requestBody = JSON.stringify({
    model: modelCheck.model,
    think: false,
    stream: false,
    system: params.systemPrompt,
    prompt: params.userPrompt,
    ...(hasImages ? { images: params.imagesBase64 } : {}),
    format: params.jsonSchemaFormat,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (ollamaKey) {
    headers.Authorization = `Bearer ${ollamaKey}`;
  }

  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const resp = params.fetchFn
      ? await params.fetchFn(endpoint, {
          method: 'POST',
          headers,
          body: requestBody,
          signal,
        })
      : await safeOutboundFetch(safeUrl.normalizedUrl, {
          method: 'POST',
          headers,
          body: requestBody,
          signal,
          timeoutMs,
        });

    if (!resp.ok) {
      return { ok: false, reason: `OLLAMA_HTTP_${resp.status}` };
    }
    const payload = (await resp.json()) as { response?: string };
    if (!payload?.response) {
      return { ok: false, reason: 'OLLAMA_EMPTY_RESPONSE' };
    }
    const rawParsed = JSON.parse(payload.response) as unknown;
    if (params.zodSchema) {
      const checked = params.zodSchema.safeParse(rawParsed);
      if (!checked.success) {
        return { ok: false, reason: 'OLLAMA_ZOD_SCHEMA_REJECTED' };
      }
      return { ok: true, data: checked.data, modelUsed: modelCheck.model };
    }
    return { ok: true, data: rawParsed as T, modelUsed: modelCheck.model };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'TimeoutError'
        ? 'OLLAMA_TIMEOUT'
        : 'OLLAMA_NETWORK_ERROR';
    return { ok: false, reason };
  }
}

/**
 * Invokes Gemini 4 Hydrogen (`gemini-4-hydrogen`) with a 100% static `systemInstruction`,
 * user-role message parts, `responseSchema`, and strict Zod validation on the JSON output (FS3-003).
 */
export async function invokeGeminiStructuredJson<T>(params: {
  systemInstruction: string;
  userText: string;
  inlineMedia?: { mimeType: string; rawBase64: string };
  inlineMediaList?: Array<{ mimeType: string; rawBase64: string }>;
  responseSchema: Schema;
  zodSchema: z.ZodType<T>;
}): Promise<T> {
  const ai = createServerGeminiClient();
  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [];
  if (params.inlineMedia) {
    parts.push({
      inlineData: {
        mimeType: params.inlineMedia.mimeType,
        data: params.inlineMedia.rawBase64,
      },
    });
  }
  if (Array.isArray(params.inlineMediaList)) {
    for (const media of params.inlineMediaList.slice(0, 8)) {
      if (media?.rawBase64) {
        parts.push({
          inlineData: {
            mimeType: media.mimeType || 'image/jpeg',
            data: media.rawBase64,
          },
        });
      }
    }
  }
  parts.push({ text: params.userText });

  const response = await ai.models.generateContent({
    model: GEMINI_MULTIMODAL_MODEL,
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      systemInstruction: params.systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: params.responseSchema,
    },
  });

  const rawJson = JSON.parse((response.text ?? '{}').trim()) as unknown;
  return params.zodSchema.parse(rawJson);
}
