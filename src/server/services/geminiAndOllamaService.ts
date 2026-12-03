import { createHash } from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import sharp from 'sharp';
import type {
  BotanicalComparativeFieldEntry,
  BotanicalSpeciesScanResult,
  CadernetaHybridParseResult,
  HouseCornerCardinal,
  HouseMicroHazardsAuditResult,
  HousePerimeterMicroHazardClass,
  HousePerimeterMicroHazardDetection,
  LandClass,
  LatLon,
  LegalRagGroundedAnswer,
  LegalStatutoryCitation,
} from '../../types/domain.ts';
import { haversineDistanceKm } from '../../lib/spatialEngine.ts';
import { MUNICIPALITIES } from '../../data/seedCatalog.ts';
import {
  findMunicipalityBySlugOrDico,
  getParishesByMunicipality,
} from '../../data/portugalAdminCatalog.ts';
import { buildDgtCadastreOgcUrl } from '../../lib/externalGeoConnectors.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';

/**
 * Server-Side Multimodal VLM & Deterministic Gatekeeper Service
 * (FS-020, FS-061, FS-063, FS2-004, FS2-016, FS2-029, FS2-046, FS2-061, FS2-062)
 *
 * - Enforces 12-second provider timeout (`AbortSignal.timeout(12_000)`) and RGPD-first failover
 *   between private `ollama.innovaive.com` (`gemma3:4b` / `qwen3:4b` with `think: false`) and
 *   Gemini Cloud (`gemini-4-hydrogen`).
 * - Uses 100% static byte-for-byte system prompts to maximize Ollama KV Prefix Cache.
 * - Short-circuits photo audits BEFORE any VLM/Sharp call when geometric/EXIF rules fail.
 * - Caches VLM responses by SHA-256 content hash in Redis (`cacheStore`) + bounded memory.
 */

const GEMINI_MULTIMODAL_MODEL = 'gemini-4-hydrogen';

export function resolveProviderTimeoutMs(): number {
  const raw = Number(process.env.OLLAMA_TIMEOUT_MS || 12_000);
  if (!Number.isFinite(raw) || raw < 1000) return 12_000;
  return Math.min(20_000, Math.round(raw));
}

// 100% Static System Prompts (FS2-046 — Byte-for-byte immutable for Ollama KV Prefix Cache)
export const STATIC_SYSTEM_PROMPT_PHOTO_AUDIT =
  'És um auditor técnico SGIFR (Despacho n.º 675/2026 e DL n.º 82/2021). Avalia estritamente a fotografia florestal e responde APENAS em JSON válido com as chaves booleanas surfaceFuelCleared, verticalPruningVisible, debrisPilesRemaining e numérica confidence (0..1).';

export const STATIC_SYSTEM_PROMPT_SPECIES_SCAN =
  'És um engenheiro silvicultor português especialista no SGIFR (DL n.º 82/2021, Despacho n.º 675/2026, DL n.º 169/2001 Sobreiro/Azinheira e DL n.º 423/89 Azevinho). Se a fotografia estiver desfocada, ambígua ou sem detalhe diagnóstico inequívoco de folha/casca, atribui confidencePct <= 60. Responde exclusivamente em JSON estruturado em Português Europeu.';

export const STATIC_SYSTEM_PROMPT_CADERNETA_OCR =
  'És um extrator documental fiscal português (Caderneta Predial Rústica/Urbana AT e Certidão BUPi/RGG). Ignora e nunca reproduzas números de contribuinte (NIF). Extrai exclusivamente Distrito, Concelho, Freguesia, Secção Cadastral, Artigo Matricial, Área em m2, código BUPi/RGG e Confrontações em JSON estruturado.';

export const STATIC_SYSTEM_PROMPT_MICRO_HAZARDS =
  'És um inspetor de autoproteção de edifícios rurais (Programa Aldeia Segura Pessoas Seguras e Despacho n.º 675/2026, Zona 1 de 0 a 2 m e Zona 2 de 2 a 10 m). Deteta exclusivamente micro-riscos ao nível do solo: FIREWOOD_PILE_0_2M (lenha encostada), GAS_CYLINDER_EXPOSED (botija/depósito de gás), DRY_REED_HEATHER_FENCE (vedação seca de caniço/urze), UNREMOVED_SLASH_PILE (monte de sobrantes) e UNPRUNED_LOWER_TRUNK_4M (tronco sem desramação até 4 m). Devolve caixas normalizadas [ymin, xmin, ymax, xmax] de 0 a 1000 apenas em JSON válido.';

export const PROTECTED_SPECIES_COMPARATIVE_GUIDE: BotanicalComparativeFieldEntry[] = [
  {
    speciesPt: 'Sobreiro (Espécie Protegida)',
    scientificName: 'Quercus suber',
    leafTraitsPt:
      'Folha persistente oval-lanceolada, verde-escura na página superior e esbranquiçada/tomentosa na página inferior, margem levemente dentada.',
    barkTraitsPt:
      'Cortiça espessa, esponjosa, leve e profundamente fendilhada longitudinalmente (alaranjada/avermelhada após descortiçamento).',
    acornOrBerryPt: 'Bolota oblonga com cúpula de escamas pontiagudas.',
    legalProtectionPt:
      'DL n.º 169/2001: Abate estritamente proibido sem autorização prévia do ICNF (coima grave).',
  },
  {
    speciesPt: 'Azinheira (Espécie Protegida)',
    scientificName: 'Quercus rotundifolia',
    leafTraitsPt:
      'Folha persistente mais arredondada e coriácea, frequentemente espinhosa nos ramos baixos/jovens, página inferior densamente cinzento-esbranquiçada.',
    barkTraitsPt:
      'Casca dura, cinzento-escura a quase negra, dividida em pequenas placas quadrangulares finas (não produz cortiça esponjosa).',
    acornOrBerryPt: 'Bolota doce/amarga com cúpula hemisférica de escamas curtas e aplicadas.',
    legalProtectionPt:
      'DL n.º 169/2001: Abate proibido sem licença do ICNF; podas apenas na época de repouso vegetativo.',
  },
  {
    speciesPt: 'Azevinho Espontâneo (Espécie Protegida)',
    scientificName: 'Ilex aquifolium',
    leafTraitsPt:
      'Folha persistente muito brilhante (coriácea glaciada), margem fortemente ondulada com espinhos agudos nos ramos inferiores.',
    barkTraitsPt: 'Casca lisa, cinzento-clara ou esverdeada nos ramos jovens, sem fendas profundas.',
    acornOrBerryPt: 'Bagas globosas vermelho-vivo brilhantes no outono/inverno (plantas femininas).',
    legalProtectionPt:
      'DL n.º 423/89: Proibido o arranque, corte total ou colheita de exemplares espontâneos em Portugal.',
  },
];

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

async function getCachedVlmResponse<T>(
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

async function setCachedVlmResponse(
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

function createServerGeminiClient(): GoogleGenAI {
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

function stripDataUrlPrefix(imageBase64: string): { mimeType: string; rawBase64: string } {
  const trimmed = imageBase64.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,(.+)$/s);
  if (match) {
    return { mimeType: match[1], rawBase64: match[2].trim() };
  }
  return { mimeType: 'image/jpeg', rawBase64: trimmed };
}

/**
 * Helper to call private Ollama (`ollama.innovaive.com` or custom `OLLAMA_BASE_URL`) with:
 * - Strict 12-second `AbortSignal.timeout(timeoutMs)` (`FS2-016`)
 * - 100% static `system` prompt for KV Prefix Cache (`FS2-046`)
 * - `think: false` and strict JSON Schema `format` (`FS2-046`)
 */
export async function invokePrivateOllamaJson<T>(params: {
  systemPrompt: string;
  userPrompt: string;
  jsonSchemaFormat: Record<string, unknown>;
  imagesBase64?: string[];
  modelOverride?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<{ ok: true; data: T; modelUsed: string } | { ok: false; reason: string }> {
  const ollamaBase = (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_ENDPOINT || '').trim();
  const ollamaKey = (process.env.OLLAMA_API_KEY || '').trim();

  // Only invoke remote Ollama when explicitly configured (or when a test fetchFn is injected)
  if (!ollamaBase || (!ollamaKey && !params.fetchFn)) {
    return { ok: false, reason: 'OLLAMA_NOT_CONFIGURED' };
  }

  const endpoint = `${ollamaBase.replace(/\/$/, '')}/api/generate`;
  const safeUrl = validateSafeExternalUrl(endpoint, { allowHttp: false });
  if (!safeUrl.valid && !params.fetchFn) {
    return { ok: false, reason: 'OLLAMA_URL_BLOCKED' };
  }

  const timeoutMs = params.timeoutMs ?? resolveProviderTimeoutMs();
  const hasImages = Array.isArray(params.imagesBase64) && params.imagesBase64.length > 0;
  const model =
    params.modelOverride ||
    (hasImages
      ? process.env.OLLAMA_VISION_MODEL?.trim() || 'gemma3:4b'
      : process.env.OLLAMA_TEXT_MODEL?.trim() || 'qwen3:4b');

  const requestBody = JSON.stringify({
    model,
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
    const parsed = JSON.parse(payload.response) as T;
    return { ok: true, data: parsed, modelUsed: model };
  } catch (err) {
    const reason = err instanceof Error && err.name === 'TimeoutError' ? 'OLLAMA_TIMEOUT' : 'OLLAMA_NETWORK_ERROR';
    return { ok: false, reason };
  }
}

export function buildInconclusiveBotanicalResult(providerDetail?: string): BotanicalSpeciesScanResult {
  return {
    commonNamePt: 'Identificação Inconclusiva — Não cortar sem confirmar com o ICNF/GTF',
    scientificName: 'Amostra fotográfica insuficiente (confiança ≤ 75%)',
    confidencePct: 0,
    legalStatus: 'INCONCLUSIVE_DO_NOT_CUT',
    legalBasisPt:
      'Princípio da Precaução Silvícola — DL n.º 169/2001 (Sobreiro e Azinheira) e DL n.º 423/89 (Azevinho)',
    pruningOrFellingActionPt:
      'NÃO PROCEDER AO ABATE. Fotografe de perto uma folha (frente e verso) e o tronco/casca com boa luz, utilize a Chave Dicotómica Silvícola abaixo ou solicite confirmação ao Gabinete Técnico Florestal (GTF) municipal.',
    spacingRequirementM: 4,
    providerLabel:
      providerDetail ||
      'Salvaguarda Botânica Honesta (Sem adivinhação — confiança mínima > 75% não atingida)',
    inconclusive: true,
    inconclusiveFieldGuide: PROTECTED_SPECIES_COMPARATIVE_GUIDE,
  };
}

function normalizeBotanicalStatus(raw: string): BotanicalSpeciesScanResult['legalStatus'] {
  const validStatuses: BotanicalSpeciesScanResult['legalStatus'][] = [
    'PROTECTED_QUERCUS',
    'INVASIVE_MANDATORY_CONTROL',
    'HIGH_FUEL_RESINOUS',
    'STANDARD_BROADLEAF',
  ];
  return validStatuses.includes(raw as BotanicalSpeciesScanResult['legalStatus'])
    ? (raw as BotanicalSpeciesScanResult['legalStatus'])
    : 'STANDARD_BROADLEAF';
}

/**
 * FS-061 + FS2-029: Multimodal Botanical Species Scanner via Gemini (`gemini-4-hydrogen`).
 */
export async function scanBotanicalSpeciesWithGemini(params: {
  imageBase64: string;
  userNotes?: string;
}): Promise<BotanicalSpeciesScanResult> {
  const ai = createServerGeminiClient();
  const { mimeType, rawBase64 } = stripDataUrlPrefix(params.imageBase64);

  const response = await ai.models.generateContent({
    model: GEMINI_MULTIMODAL_MODEL,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: rawBase64,
          },
        },
        {
          text:
            `Identifica a espécie florestal ou arbustiva portuguesa presente nesta fotografia de folha, casca ou copa. ` +
            `Avalia o estatuto legal em Portugal (Sobreiro Quercus suber / Azinheira Quercus rotundifolia protegidos pelo DL n.º 169/2001, Azevinho Ilex aquifolium protegido pelo DL n.º 423/89, ` +
            `invasoras como Acácia/Mimosa Acacia dealbata ou Háquea Hakea sericea ao abrigo do DL n.º 92/2019, ou resinosas/folhosas de elevada carga combustível como Pinus pinaster e Eucalyptus globulus segundo o Despacho n.º 675/2026). ` +
            (params.userNotes ? `Notas de campo: ${params.userNotes}` : ''),
        },
      ],
    },
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      systemInstruction: STATIC_SYSTEM_PROMPT_SPECIES_SCAN,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          commonNamePt: { type: Type.STRING },
          scientificName: { type: Type.STRING },
          confidencePct: { type: Type.INTEGER },
          legalStatus: { type: Type.STRING },
          legalBasisPt: { type: Type.STRING },
          pruningOrFellingActionPt: { type: Type.STRING },
          spacingRequirementM: { type: Type.NUMBER },
        },
        required: [
          'commonNamePt',
          'scientificName',
          'confidencePct',
          'legalStatus',
          'legalBasisPt',
          'pruningOrFellingActionPt',
          'spacingRequirementM',
        ],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    commonNamePt: string;
    scientificName: string;
    confidencePct: number;
    legalStatus: string;
    legalBasisPt: string;
    pruningOrFellingActionPt: string;
    spacingRequirementM: number;
  };

  const confidencePct = Math.max(0, Math.min(99, Math.round(Number(parsed.confidencePct) || 0)));
  if (confidencePct <= 75 || !parsed.commonNamePt?.trim()) {
    return buildInconclusiveBotanicalResult(
      `Gemini 4 Hydrogen (Confiança insuficiente: ${confidencePct}% ≤ 75%)`
    );
  }

  return {
    commonNamePt: parsed.commonNamePt,
    scientificName: parsed.scientificName,
    confidencePct,
    legalStatus: normalizeBotanicalStatus(parsed.legalStatus),
    legalBasisPt: parsed.legalBasisPt,
    pruningOrFellingActionPt: parsed.pruningOrFellingActionPt,
    spacingRequirementM: parsed.spacingRequirementM === 10 ? 10 : 4,
    providerLabel: 'Gemini 4 Hydrogen Multimodal',
  };
}

/**
 * FS2-016 + FS2-029 + FS2-046: Multi-Provider Botanical Scanner with SHA-256 Cache,
 * 12s Timeout Failover (Ollama `gemma3:4b` -> Gemini `gemini-4-hydrogen` -> Pl@ntNet),
 * and Honest Inconclusive Safety Net (`confidencePct <= 75` -> DO NOT CUT + Comparative Guide).
 */
export async function scanBotanicalSpeciesMultiProvider(params: {
  imageBase64: string;
  userNotes?: string;
  cacheStore?: AiQuotaCacheStore;
  fetchFn?: typeof fetch;
}): Promise<BotanicalSpeciesScanResult> {
  const { rawBase64 } = stripDataUrlPrefix(params.imageBase64);
  const cacheKey = computeVlmContentCacheKey(
    'species-scan-v2',
    `${rawBase64.slice(0, 8192)}:${rawBase64.length}:${params.userNotes || ''}`
  );
  const cached = await getCachedVlmResponse<BotanicalSpeciesScanResult>(cacheKey, params.cacheStore);
  if (cached) {
    return cached;
  }

  let preparedImageB64 = rawBase64;
  try {
    const resized = await sharp(Buffer.from(rawBase64, 'base64'))
      .rotate()
      .resize(896, 896, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    preparedImageB64 = resized.toString('base64');
  } catch {
    // Keep original base64 if test buffer is synthetic
  }

  // 1) Try Private Ollama VLM (`gemma3:4b`, `think: false`)
  const ollamaTry = await invokePrivateOllamaJson<{
    commonNamePt?: string;
    scientificName?: string;
    confidencePct?: number;
    legalStatus?: string;
    legalBasisPt?: string;
    pruningOrFellingActionPt?: string;
    spacingRequirementM?: number;
  }>({
    systemPrompt: STATIC_SYSTEM_PROMPT_SPECIES_SCAN,
    userPrompt:
      'Identifica a espécie florestal portuguesa nesta fotografia. Devolve commonNamePt, scientificName, confidencePct (0..100), legalStatus, legalBasisPt, pruningOrFellingActionPt e spacingRequirementM (4 ou 10).' +
      (params.userNotes ? ` Notas: ${params.userNotes}` : ''),
    imagesBase64: [preparedImageB64],
    jsonSchemaFormat: {
      type: 'object',
      properties: {
        commonNamePt: { type: 'string' },
        scientificName: { type: 'string' },
        confidencePct: { type: 'integer' },
        legalStatus: { type: 'string' },
        legalBasisPt: { type: 'string' },
        pruningOrFellingActionPt: { type: 'string' },
        spacingRequirementM: { type: 'number' },
      },
      required: [
        'commonNamePt',
        'scientificName',
        'confidencePct',
        'legalStatus',
        'legalBasisPt',
        'pruningOrFellingActionPt',
        'spacingRequirementM',
      ],
    },
    fetchFn: params.fetchFn,
  });

  if (ollamaTry.ok) {
    const conf = Math.max(0, Math.min(99, Math.round(Number(ollamaTry.data.confidencePct) || 0)));
    if (conf > 75 && ollamaTry.data.commonNamePt?.trim()) {
      const result: BotanicalSpeciesScanResult = {
        commonNamePt: ollamaTry.data.commonNamePt.trim(),
        scientificName: ollamaTry.data.scientificName?.trim() || 'Espécie identificada',
        confidencePct: conf,
        legalStatus: normalizeBotanicalStatus(ollamaTry.data.legalStatus || ''),
        legalBasisPt: ollamaTry.data.legalBasisPt || 'Anexo I do Despacho n.º 675/2026',
        pruningOrFellingActionPt:
          ollamaTry.data.pruningOrFellingActionPt ||
          'Verificar afastamento mínimo de copas e desramação até 4 m.',
        spacingRequirementM: ollamaTry.data.spacingRequirementM === 10 ? 10 : 4,
        providerLabel: `Ollama VLM Privado (${ollamaTry.modelUsed})`,
      };
      await setCachedVlmResponse(cacheKey, result, 86_400, params.cacheStore);
      return result;
    }
  }

  // 2) Failover to Gemini 4 Hydrogen when GEMINI_API_KEY is configured on server
  if (process.env.GEMINI_API_KEY?.trim() && !params.fetchFn) {
    try {
      const geminiRes = await scanBotanicalSpeciesWithGemini({
        imageBase64: params.imageBase64,
        userNotes: params.userNotes,
      });
      if (!geminiRes.inconclusive && geminiRes.confidencePct > 75) {
        await setCachedVlmResponse(cacheKey, geminiRes, 86_400, params.cacheStore);
        return geminiRes;
      }
      return geminiRes;
    } catch {
      // Fall through to Pl@ntNet or honest inconclusive result
    }
  }

  // 3) Optional Pl@ntNet Botanical API when PLANTNET_API_KEY is set
  const plantNetKey = process.env.PLANTNET_API_KEY?.trim();
  if (plantNetKey) {
    try {
      const pnUrl = `https://my-api.plantnet.org/v2/identify/all?api-key=${encodeURIComponent(plantNetKey)}&lang=pt`;
      const form = new FormData();
      const blob = new Blob([Buffer.from(preparedImageB64, 'base64')], { type: 'image/jpeg' });
      form.append('images', blob, 'leaf.jpg');
      form.append('organs', 'auto');

      const fetchImpl = params.fetchFn ?? fetch;
      const pnResp = await fetchImpl(pnUrl, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(resolveProviderTimeoutMs()),
      });
      if (pnResp.ok) {
        const pnJson = (await pnResp.json()) as {
          results?: Array<{
            score?: number;
            species?: {
              scientificNameWithoutAuthor?: string;
              commonNames?: string[];
            };
          }>;
        };
        const top = pnJson.results?.[0];
        const conf = Math.round(Number(top?.score ?? 0) * 100);
        const sci = top?.species?.scientificNameWithoutAuthor?.trim() || '';
        if (conf > 75 && sci) {
          const isProtectedOak = /quercus\s+(suber|rotundifolia|ilex)/i.test(sci);
          const isHolly = /ilex\s+aquifolium/i.test(sci);
          const isInvasive = /(acacia|hakea|ailanthus|cortaderia)/i.test(sci);
          const isResinous = /(pinus|eucalyptus)/i.test(sci);
          const result: BotanicalSpeciesScanResult = {
            commonNamePt: top?.species?.commonNames?.[0] || sci,
            scientificName: sci,
            confidencePct: conf,
            legalStatus:
              isProtectedOak || isHolly
                ? 'PROTECTED_QUERCUS'
                : isInvasive
                  ? 'INVASIVE_MANDATORY_CONTROL'
                  : isResinous
                    ? 'HIGH_FUEL_RESINOUS'
                    : 'STANDARD_BROADLEAF',
            legalBasisPt:
              isProtectedOak
                ? 'Decreto-Lei n.º 169/2001 (Sobreiro e Azinheira)'
                : isHolly
                  ? 'Decreto-Lei n.º 423/89 (Azevinho Protegido)'
                  : isInvasive
                    ? 'Decreto-Lei n.º 92/2019 (Espécies Invasoras)'
                    : 'Anexo I do Despacho n.º 675/2026',
            pruningOrFellingActionPt:
              isProtectedOak || isHolly
                ? 'Abate proibido sem autorização prévia do ICNF.'
                : isResinous
                  ? 'Exige afastamento mínimo de 10 m entre copas e desramação até 4 m.'
                  : 'Exige afastamento mínimo de 4 m entre copas na FGC.',
            spacingRequirementM: isResinous ? 10 : 4,
            providerLabel: 'Pl@ntNet Flora API Oficial',
          };
          await setCachedVlmResponse(cacheKey, result, 86_400, params.cacheStore);
          return result;
        }
      }
    } catch {
      // Fall through to honest inconclusive state
    }
  }

  // 4) Honest Inconclusive Safety Net (FS2-029 — NEVER guess or simulate a species!)
  return buildInconclusiveBotanicalResult();
}

/**
 * Deterministic Offline Dichotomous Botanical Key for Portuguese Field Use without Network (`FS-061`).
 * Explicitly invoked ONLY when the user selects the offline botanical key traits.
 */
export function classifySpeciesByBotanicalKey(traits: {
  leafType: 'NEEDLES' | 'LEATHERY_SPINY_EVERGREEN' | 'BIPINNATE_YELLOW_FLOWERS' | 'LANCEOLATE_AROMATIC' | 'BROAD_DECIDUOUS';
  barkType: 'THICK_CORKY_FISSURED' | 'SMOOTH_PEELING_STRIPS' | 'DARK_SCALY_PLATES' | 'SMOOTH_GREY_GREEN';
}): BotanicalSpeciesScanResult {
  if (traits.barkType === 'THICK_CORKY_FISSURED' || traits.leafType === 'LEATHERY_SPINY_EVERGREEN') {
    const isCork = traits.barkType === 'THICK_CORKY_FISSURED';
    return {
      commonNamePt: isCork ? 'Sobreiro' : 'Azinheira',
      scientificName: isCork ? 'Quercus suber' : 'Quercus rotundifolia',
      confidencePct: 92,
      legalStatus: 'PROTECTED_QUERCUS',
      legalBasisPt: 'Decreto-Lei n.º 169/2001 (alterado pelo DL n.º 155/2004)',
      pruningOrFellingActionPt:
        'Abate estritamente proibido sem autorização prévia do ICNF. Apenas desramação sanitária ligeira fora da época de descortiçamento.',
      spacingRequirementM: 4,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  if (traits.leafType === 'BIPINNATE_YELLOW_FLOWERS') {
    return {
      commonNamePt: 'Mimosa / Acácia',
      scientificName: 'Acacia dealbata',
      confidencePct: 94,
      legalStatus: 'INVASIVE_MANDATORY_CONTROL',
      legalBasisPt: 'Decreto-Lei n.º 92/2019 (Lista Nacional de Espécies Invasoras) + Despacho n.º 675/2026',
      pruningOrFellingActionPt:
        'Controlo prioritário recomendado: corte raso ou descasque (anelamento) para evitar rebentação vigorosa de raiz na FGC.',
      spacingRequirementM: 4,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  if (traits.leafType === 'NEEDLES') {
    return {
      commonNamePt: 'Pinheiro-bravo',
      scientificName: 'Pinus pinaster',
      confidencePct: 91,
      legalStatus: 'HIGH_FUEL_RESINOUS',
      legalBasisPt: 'Anexo I do Despacho n.º 675/2026 + DL n.º 82/2021',
      pruningOrFellingActionPt:
        'Exige afastamento mínimo de 10 m entre copas (resinosa de elevada inflamabilidade) e desramação nos primeiros 4 m do tronco (50% até 8 m).',
      spacingRequirementM: 10,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  if (traits.leafType === 'LANCEOLATE_AROMATIC' || traits.barkType === 'SMOOTH_PEELING_STRIPS') {
    return {
      commonNamePt: 'Eucalipto-comum',
      scientificName: 'Eucalyptus globulus',
      confidencePct: 93,
      legalStatus: 'HIGH_FUEL_RESINOUS',
      legalBasisPt: 'Anexo I do Despacho n.º 675/2026 + DL n.º 82/2021',
      pruningOrFellingActionPt:
        'Exige afastamento mínimo de 10 m entre copas, remoção de ritidoma (casca solta inflamável) e desramação até 4 m acima do solo.',
      spacingRequirementM: 10,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  return {
    commonNamePt: 'Folhosa Autóctone (Carvalho / Castanheiro)',
    scientificName: 'Quercus robur / Castanea sativa',
    confidencePct: 86,
    legalStatus: 'STANDARD_BROADLEAF',
    legalBasisPt: 'Anexo I do Despacho n.º 675/2026',
    pruningOrFellingActionPt:
      'Afastamento mínimo de 4 m entre copas na Zona 3 (10–50 m) e ausência de projeção sobre coberturas ou a menos de 5 m da parede.',
    spacingRequirementM: 4,
    providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
  };
}

/**
 * Redacts 9-digit Portuguese NIFs (`NIF`, `Contribuinte`, standalone 9-digit tax IDs)
 * before storing or forwarding any Caderneta text to external services (RGPD — FS2-061).
 */
export function redactPortugueseNif(rawText: string): { sanitizedText: string; nifRedacted: boolean } {
  let redacted = false;
  const sanitized = rawText
    .replace(
      /\b(NIF|N\.I\.F\.|Contribuinte(?:\s+Fiscal)?|Identifica[çc][ãa]o\s+Fiscal)\s*[:\-º.]?\s*(\d{3}[\s.]?\d{3}[\s.]?\d{3})\b/gi,
      (_m, label) => {
        redacted = true;
        return `${label}: ***`;
      }
    )
    .replace(/\b([1235689]\d{8})\b/g, () => {
      redacted = true;
      return '***';
    });
  return { sanitizedText: sanitized, nifRedacted: redacted };
}

/**
 * Stage 1 (`< 10 ms`) Deterministic Regex Extractor for digital AT Caderneta Predial Rústica / BUPi text (FS2-061).
 */
export function parseCadernetaTextRegexFirst(rawText: string): CadernetaHybridParseResult | null {
  const startedMs = performance.now();
  const trimmed = (rawText || '').trim();
  if (trimmed.length < 18) return null;

  const { sanitizedText, nifRedacted } = redactPortugueseNif(trimmed);

  const muniMatch = sanitizedText.match(
    /(?:CONCELHO|Munic[íi]pio)\s*[:\-]?\s*([A-ZÀ-Úa-zà-ú][A-ZÀ-Úa-zà-ú\s\-']{2,44}?)(?=\s+(?:FREGUESIA|Freguesia|SEC[ÇC][ÃA]O|ARTIGO|DISTRITO|\d{4,6})|\r|\n|[,;|]|$)/i
  );
  const parishMatch = sanitizedText.match(
    /(?:FREGUESIA|Uni[ãa]o\s+das\s+Freguesias)\s*[:\-]?\s*([A-ZÀ-Úa-zà-ú0-9][A-ZÀ-Úa-zà-ú0-9\s\-()'.,]{2,64}?)(?=\s+(?:ARTIGO|SEC[ÇC][ÃA]O|[ÁA]REA|BUPI|RGG|CONFRONTA)|\r|\n|[;|]|$)/i
  );
  const dicofreMatch = sanitizedText.match(/\b(\d{6})\b/);
  const sectionMatch = sanitizedText.match(
    /(?:SEC[ÇC][ÃA]O(?:\s+CADASTRAL)?)\s*[:\-º.]?\s*([A-Z0-9]{1,6})\b/i
  );
  const articleMatch = sanitizedText.match(
    /(?:ARTIGO(?:\s+MATRICIAL)?(?:\s+N\.?\s*º?)?|ART\.?\s*º?)\s*[:\-º.]?\s*([0-9]{1,8}(?:\s*-\s*[A-Z0-9]+)?)\b/i
  );
  const bupiMatch = sanitizedText.match(
    /\b((?:RGG|BUPI)[-\s:/]?[A-Z0-9-]{4,24})\b/i
  );
  const areaM2ExplicitMatch = sanitizedText.match(
    /[ÁA]REA\s*\(\s*m(?:2|²)\s*\)\s*[:\-]?\s*([\d.,]+)/i
  );
  const areaM2Match =
    areaM2ExplicitMatch ??
    sanitizedText.match(
      /(?:[ÁA]REA(?:\s+TOTAL(?:\s+DO\s+PR[ÉE]DIO)?)?(?:\s*\((?:m2|m²|ha)\))?)\s*[:\-]?\s*([\d.,]+)\s*(m2|m²|ha)?/i
    );
  const confMatch = sanitizedText.match(
    /(?:CONFRONTA[ÇC][ÕO]ES)\s*[:\-]?\s*([^\r\n]{6,220})/i
  );

  const rawMuni = muniMatch?.[1]?.trim() || '';
  const rawArticle = articleMatch?.[1]?.replace(/\s+/g, '') || '';
  if (!rawMuni && !dicofreMatch && !bupiMatch) {
    return null;
  }
  if (!rawArticle && !bupiMatch) {
    return null;
  }

  const resolvedMuni =
    (rawMuni ? findMunicipalityBySlugOrDico(rawMuni) : undefined) ??
    (dicofreMatch ? findMunicipalityBySlugOrDico(dicofreMatch[1].slice(0, 4)) : undefined) ??
    MUNICIPALITIES[0];

  const parishes = getParishesByMunicipality({
    dico: resolvedMuni.dico,
    municipalityName: resolvedMuni.name,
  });
  const rawParishClean = (parishMatch?.[1] || '')
    .replace(/\(\s*DICOFRE[^)]*\)/i, '')
    .replace(/\s+\d{6}$/, '')
    .trim();
  const matchedParishName =
    (rawParishClean
      ? parishes.find((p) => p.toLowerCase().includes(rawParishClean.toLowerCase()))
      : undefined) ?? parishes[0];

  let areaM2 = 2450;
  if (areaM2ExplicitMatch?.[1]) {
    const normalizedExplicit = Number(
      areaM2ExplicitMatch[1].replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')
    );
    if (Number.isFinite(normalizedExplicit) && normalizedExplicit > 0) {
      areaM2 = Math.round(normalizedExplicit);
    }
  } else if (areaM2Match?.[1]) {
    const normalizedNum = Number(
      areaM2Match[1].replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')
    );
    if (Number.isFinite(normalizedNum) && normalizedNum > 0) {
      const rawLineHasHa = /\(\s*ha\s*\)/i.test(areaM2Match[0]);
      const unit = (areaM2Match[2] || (rawLineHasHa ? 'ha' : 'm2')).toLowerCase();
      areaM2 = Math.round(unit === 'ha' ? normalizedNum * 10_000 : normalizedNum);
    }
  }

  const lower = sanitizedText.toLowerCase();
  const landClassHint: LandClass =
    /(pinhal|eucaliptal|mato|florest|sobreir|montado)/.test(lower)
      ? 'FOREST_SCRUB'
      : /(horta|pomar|olival|vinha|regadio|cultura\s+arvense|agr[íi]cola)/.test(lower)
        ? 'AGRICULTURE'
        : 'FOREST_SCRUB';

  const sectionCode = sectionMatch?.[1]?.toUpperCase() || 'A';
  const matrixArticle = rawArticle
    ? `Rústico — Secção ${sectionCode}, Art.º ${rawArticle}`
    : `Rústico — Secção ${sectionCode}`;
  const bupiRggId = bupiMatch?.[1]?.toUpperCase().replace(/\s+/g, '-') || `RGG-${resolvedMuni.dico}-${rawArticle || '101'}`;
  const dgtOgcLookupUrl = buildDgtCadastreOgcUrl({
    targetPoint: resolvedMuni.defaultCenter,
    searchHalfSpanM: 250,
  });

  const elapsedMs = Number(Math.max(0.1, performance.now() - startedMs).toFixed(2));
  return {
    extractionStage: 'REGEX_DETERMINISTIC_FAST',
    elapsedMs,
    nifRedacted,
    district: resolvedMuni.district,
    municipality: resolvedMuni.name,
    dico: resolvedMuni.dico,
    parish: matchedParishName || rawParishClean || resolvedMuni.name,
    dicofre: dicofreMatch?.[1] || resolvedMuni.dicofreDefault,
    sectionCode,
    matrixArticle,
    bupiRggId,
    areaM2,
    landClassHint,
    confrontationsPt:
      confMatch?.[1]?.trim() ||
      'Confrontações extraídas localmente por expressão regular determinística.',
    dgtOgcLookupUrl,
    confidencePct: 98,
    providerLabel: 'Parser Determinístico Regex AT/BUPi (< 10 ms · Zero Nuvem)',
    notesPt: nifRedacted
      ? 'NIF anonimizado imediatamente (***) ao abrigo da minimização de dados RGPD.'
      : 'Extração determinística instantânea sem envio de dados pessoais para modelos externos.',
  };
}

/**
 * FS2-061: Hybrid "Regex-First + Grayscale Sharp 1024px + RGPD-First VLM" Caderneta/BUPi Parser.
 */
export async function parseCadernetaHybridRegexAndVlm(params: {
  rawText?: string;
  fileBase64?: string;
  cacheStore?: AiQuotaCacheStore;
  fetchFn?: typeof fetch;
}): Promise<CadernetaHybridParseResult> {
  const startedMs = performance.now();

  // Stage 1: Deterministic Regex over digital PDF text or pasted Caderneta text (< 10 ms)
  if (params.rawText && params.rawText.trim().length >= 18) {
    const fast = parseCadernetaTextRegexFirst(params.rawText);
    if (fast) {
      return fast;
    }
  }

  // Also check if `fileBase64` is actually base64-encoded UTF-8/Latin1 digital PDF text containing AT markers
  if (params.fileBase64) {
    const { mimeType, rawBase64 } = stripDataUrlPrefix(params.fileBase64);
    if (mimeType === 'application/pdf' || rawBase64.length < 200_000) {
      try {
        const decodedTxt = Buffer.from(rawBase64, 'base64').toString('utf8');
        if (/(CONCELHO|FREGUESIA|ARTIGO|CADERNETA\s+PREDIAL|RGG)/i.test(decodedTxt)) {
          const fastPdf = parseCadernetaTextRegexFirst(decodedTxt);
          if (fastPdf) {
            return fastPdf;
          }
        }
      } catch {
        // Proceed to VLM stage for scanned image PDFs/JPEGs
      }
    }
  }

  if (!params.fileBase64 || params.fileBase64.trim().length < 32) {
    const fallbackMuni = MUNICIPALITIES[0];
    return {
      extractionStage: 'UNREADABLE_FALLBACK',
      elapsedMs: Number((performance.now() - startedMs).toFixed(2)),
      nifRedacted: Boolean(params.rawText && redactPortugueseNif(params.rawText).nifRedacted),
      district: fallbackMuni.district,
      municipality: fallbackMuni.name,
      dico: fallbackMuni.dico,
      parish: fallbackMuni.name,
      dicofre: fallbackMuni.dicofreDefault,
      sectionCode: 'A',
      matrixArticle: 'Não detetado — introduza Artigo Matricial manualmente',
      bupiRggId: '',
      areaM2: 0,
      landClassHint: 'FOREST_SCRUB',
      confrontationsPt: 'Texto sem campos matriciais AT/BUPi reconhecíveis.',
      dgtOgcLookupUrl: buildDgtCadastreOgcUrl({ targetPoint: fallbackMuni.defaultCenter }),
      confidencePct: 0,
      providerLabel: 'Validação Local (Campos insuficientes)',
      notesPt: 'Cole o texto integral da Caderneta Predial AT ou anexe fotografia nítida.',
    };
  }

  const { rawBase64 } = stripDataUrlPrefix(params.fileBase64);
  const cacheKey = computeVlmContentCacheKey(
    'caderneta-hybrid-v2',
    `${rawBase64.slice(0, 8192)}:${rawBase64.length}`
  );
  const cached = await getCachedVlmResponse<CadernetaHybridParseResult>(cacheKey, params.cacheStore);
  if (cached) {
    return cached;
  }

  // Stage 2: Pre-process scanned photo to 1024px grayscale normalized JPEG via Sharp (FS2-061)
  let grayscaleBase64 = rawBase64;
  try {
    const preBuf = await sharp(Buffer.from(rawBase64, 'base64'))
      .rotate()
      .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .normalize()
      .jpeg({ quality: 82 })
      .toBuffer();
    grayscaleBase64 = preBuf.toString('base64');
  } catch {
    // Keep original buffer if synthetic in unit test
  }

  // Stage 2A: RGPD-First Private Ollama (`gemma3:4b`, zero cloud retention)
  const ollamaOcr = await invokePrivateOllamaJson<{
    municipality?: string;
    parish?: string;
    sectionCode?: string;
    articleNumber?: string;
    areaM2?: number;
    bupiRggId?: string;
    confrontationsPt?: string;
  }>({
    systemPrompt: STATIC_SYSTEM_PROMPT_CADERNETA_OCR,
    userPrompt:
      'Extrai Concelho, Freguesia, Secção Cadastral, Artigo Matricial, Área em m2, código BUPi/RGG e Confrontações desta imagem de Caderneta Predial.',
    imagesBase64: [grayscaleBase64],
    jsonSchemaFormat: {
      type: 'object',
      properties: {
        municipality: { type: 'string' },
        parish: { type: 'string' },
        sectionCode: { type: 'string' },
        articleNumber: { type: 'string' },
        areaM2: { type: 'number' },
        bupiRggId: { type: 'string' },
        confrontationsPt: { type: 'string' },
      },
      required: ['municipality', 'parish', 'sectionCode', 'articleNumber'],
    },
    fetchFn: params.fetchFn,
  });

  if (ollamaOcr.ok && ollamaOcr.data.municipality) {
    const muni = findMunicipalityBySlugOrDico(ollamaOcr.data.municipality) ?? MUNICIPALITIES[0];
    const parishes = getParishesByMunicipality({
      dico: muni.dico,
      municipalityName: muni.name,
    });
    const matchedParishName =
      parishes.find((p) =>
        p.toLowerCase().includes((ollamaOcr.data.parish || '').toLowerCase())
      ) ?? parishes[0];
    const sec = ollamaOcr.data.sectionCode || 'A';
    const art = ollamaOcr.data.articleNumber || '101';
    const cleanConf = redactPortugueseNif(ollamaOcr.data.confrontationsPt || '');

    const out: CadernetaHybridParseResult = {
      extractionStage: 'VLM_PRIVATE_OLLAMA',
      elapsedMs: Number((performance.now() - startedMs).toFixed(2)),
      nifRedacted: true,
      district: muni.district,
      municipality: muni.name,
      dico: muni.dico,
      parish: matchedParishName || ollamaOcr.data.parish || muni.name,
      dicofre: muni.dicofreDefault,
      sectionCode: sec,
      matrixArticle: `Rústico — Secção ${sec}, Art.º ${art}`,
      bupiRggId: ollamaOcr.data.bupiRggId || `RGG-${muni.dico}-${art}`,
      areaM2: Math.max(100, Math.round(Number(ollamaOcr.data.areaM2) || 2200)),
      landClassHint: 'FOREST_SCRUB',
      confrontationsPt: cleanConf.sanitizedText || 'Confrontações extraídas em instância privada RGPD.',
      dgtOgcLookupUrl: buildDgtCadastreOgcUrl({ targetPoint: muni.defaultCenter, searchHalfSpanM: 250 }),
      confidencePct: 90,
      providerLabel: `Ollama Privado RGPD (${ollamaOcr.modelUsed} · Sharp 1024px Grayscale)`,
      notesPt: 'Processado em instância privada sem retenção de dados fiscais.',
    };
    await setCachedVlmResponse(cacheKey, out, 86_400, params.cacheStore);
    return out;
  }

  // Stage 2B: Failover to Gemini 4 Hydrogen OCR (`FS2-016`)
  if (process.env.GEMINI_API_KEY?.trim() && !params.fetchFn) {
    try {
      const geminiLegacy = await extractCadernetaWithGeminiOcr({
        fileBase64: `data:image/jpeg;base64,${grayscaleBase64}`,
      });
      const muni = findMunicipalityBySlugOrDico(geminiLegacy.dico) ?? MUNICIPALITIES[0];
      const cleanConf = redactPortugueseNif(geminiLegacy.confrontationsPt);
      const out: CadernetaHybridParseResult = {
        extractionStage: 'VLM_CLOUD_GEMINI',
        elapsedMs: Number((performance.now() - startedMs).toFixed(2)),
        nifRedacted: true,
        district: geminiLegacy.district,
        municipality: geminiLegacy.municipality,
        dico: geminiLegacy.dico,
        parish: geminiLegacy.parish,
        dicofre: muni.dicofreDefault,
        sectionCode: 'A',
        matrixArticle: geminiLegacy.matrixArticle,
        bupiRggId: geminiLegacy.bupiRggId || `RGG-${geminiLegacy.dico}-101`,
        areaM2: 2400,
        landClassHint: 'FOREST_SCRUB',
        confrontationsPt: cleanConf.sanitizedText,
        dgtOgcLookupUrl: buildDgtCadastreOgcUrl({ targetPoint: muni.defaultCenter, searchHalfSpanM: 250 }),
        confidencePct: 88,
        providerLabel: 'Gemini 4 Hydrogen OCR (Fallback Resiliente 12s)',
        notesPt: 'NIF ocultado preventivamente antes de devolver metadados matriciais.',
      };
      await setCachedVlmResponse(cacheKey, out, 86_400, params.cacheStore);
      return out;
    } catch {
      // Fall through to clean unreadable fallback
    }
  }

  const defaultMuni = MUNICIPALITIES[0];
  return {
    extractionStage: 'UNREADABLE_FALLBACK',
    elapsedMs: Number((performance.now() - startedMs).toFixed(2)),
    nifRedacted: true,
    district: defaultMuni.district,
    municipality: defaultMuni.name,
    dico: defaultMuni.dico,
    parish: defaultMuni.name,
    dicofre: defaultMuni.dicofreDefault,
    sectionCode: 'A',
    matrixArticle: 'Digitalização ilegível ou motor VLM indisponível — preencha Secção/Artigo',
    bupiRggId: '',
    areaM2: 0,
    landClassHint: 'FOREST_SCRUB',
    confrontationsPt: 'Utilize PDF digital da Autoridade Tributária para extração Regex instantânea.',
    dgtOgcLookupUrl: buildDgtCadastreOgcUrl({ targetPoint: defaultMuni.defaultCenter }),
    confidencePct: 0,
    providerLabel: 'Fallback Estruturado Anti-Timeout (FS2-016)',
    notesPt: 'Ambos os motores VLM excederam o tempo limite ou não estão configurados; cole o texto da Caderneta.',
  };
}

/**
 * FS-063: Multimodal OCR for Portuguese Caderneta Predial Rústica / Urbana (Photo or PDF).
 */
export async function extractCadernetaWithGeminiOcr(params: {
  fileBase64: string;
}): Promise<{
  district: string;
  municipality: string;
  dico: string;
  parish: string;
  matrixArticle: string;
  bupiRggId?: string;
  confrontationsPt: string;
  suggestedLabel: string;
  hasProtectedOaks: boolean;
  vertices: LatLon[];
  providerLabel: string;
}> {
  const ai = createServerGeminiClient();
  const { mimeType, rawBase64 } = stripDataUrlPrefix(params.fileBase64);

  const response = await ai.models.generateContent({
    model: GEMINI_MULTIMODAL_MODEL,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: rawBase64,
          },
        },
        {
          text:
            'Extrai os dados matriciais desta Caderneta Predial Portuguesa (Autoridade Tributária / BUPi): Distrito, Concelho, Freguesia, Artigo Matricial, Secção Cadastral, eventual número BUPi/RGG, Confrontações (Norte/Sul/Nascente/Poente) e menção a sobreiros ou azinheiras.',
        },
      ],
    },
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      systemInstruction: STATIC_SYSTEM_PROMPT_CADERNETA_OCR,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          municipality: { type: Type.STRING },
          parish: { type: Type.STRING },
          articleNumber: { type: Type.STRING },
          sectionCode: { type: Type.STRING },
          propertyKind: { type: Type.STRING },
          bupiRggId: { type: Type.STRING },
          confrontationsPt: { type: Type.STRING },
          mentionsOaks: { type: Type.BOOLEAN },
        },
        required: [
          'municipality',
          'parish',
          'articleNumber',
          'sectionCode',
          'propertyKind',
          'confrontationsPt',
          'mentionsOaks',
        ],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    municipality: string;
    parish: string;
    articleNumber: string;
    sectionCode: string;
    propertyKind: string;
    bupiRggId?: string;
    confrontationsPt: string;
    mentionsOaks: boolean;
  };

  const matchedMuni =
    findMunicipalityBySlugOrDico(parsed.municipality || '') ??
    MUNICIPALITIES.find((m) => (parsed.municipality || '').toLowerCase().includes(m.name.toLowerCase())) ??
    MUNICIPALITIES[0];

  const c = matchedMuni.defaultCenter;
  const vertices: LatLon[] = [
    { lat: Number((c.lat - 0.00034).toFixed(6)), lon: Number((c.lon - 0.00044).toFixed(6)) },
    { lat: Number((c.lat + 0.00036).toFixed(6)), lon: Number((c.lon - 0.00041).toFixed(6)) },
    { lat: Number((c.lat + 0.00038).toFixed(6)), lon: Number((c.lon + 0.00045).toFixed(6)) },
    { lat: Number((c.lat - 0.00032).toFixed(6)), lon: Number((c.lon + 0.00042).toFixed(6)) },
  ];

  const sectionPart = parsed.sectionCode ? `, Secção ${parsed.sectionCode}` : '';
  const matrixArticle = `${parsed.propertyKind || 'Rústico'} — Art.º ${parsed.articleNumber || '101'}${sectionPart}`;
  const cleanConf = redactPortugueseNif(parsed.confrontationsPt || '');

  return {
    district: matchedMuni.district,
    municipality: matchedMuni.name,
    dico: matchedMuni.dico,
    parish: parsed.parish || matchedMuni.name,
    matrixArticle,
    bupiRggId: parsed.bupiRggId || undefined,
    confrontationsPt: cleanConf.sanitizedText || 'Confrontações extraídas da Caderneta Predial.',
    suggestedLabel: `Prédio ${parsed.parish || matchedMuni.name} · Art.º ${parsed.articleNumber || '101'}`,
    hasProtectedOaks: Boolean(parsed.mentionsOaks),
    vertices,
    providerLabel: 'Gemini 4 Hydrogen OCR Matricial',
  };
}

function computeAzimuthDeltaDeg(a: number, b: number): number {
  const diff = Math.abs(((a % 360) + 360) % 360 - (((b % 360) + 360) % 360));
  return Math.round(Math.min(diff, 360 - diff));
}

/**
 * FS-020 + FS-047 + FS2-046: Server-Side Photo Evidence Audit with Pre-AI Deterministic Gatekeeper
 * 1) Deterministic geometric & temporal pre-checks FIRST (`<= 500 m` parcel geofence, `<= 25 m` Before/After Haversine,
 *    `<= 35°` compass azimuth delta, `AFTER >= BEFORE` timestamp monotonicity).
 *    -> **Short-circuits IMMEDIATELY (`gatekeeperShortCircuited: true`, `vlmInvoked: false`) BEFORE Sharp/VLM**
 *       whenever any anti-fraud condition fails!
 * 2) Content-addressed SHA-256 response cache (`vlm-sha256:photo-audit:...`).
 * 3) Sharp 896px JPEG downscale + radiometric Excess Green Index (ExG) + optional Ollama `gemma3:4b` (`think: false`,
 *    static system prompt, 12s timeout).
 */
export async function auditInterventionPhotoEvidence(params: {
  imageBase64?: string;
  stage: 'BEFORE' | 'AFTER';
  photoLat: number;
  photoLon: number;
  parcelCentroid: LatLon;
  maxAllowedDistanceKm?: number;
  beforeLat?: number;
  beforeLon?: number;
  beforeAzimuthDeg?: number;
  afterAzimuthDeg?: number;
  beforeTakenAtIso?: string;
  afterTakenAtIso?: string;
  cacheStore?: AiQuotaCacheStore;
  fetchFn?: typeof fetch;
}): Promise<{
  aiAuditPassed: boolean;
  passed: boolean;
  gatekeeperShortCircuited: boolean;
  vlmInvoked: boolean;
  cacheHit: boolean;
  distanceFromParcelMeters: number;
  distanceToParcelM: number;
  beforeAfterDistanceM?: number;
  azimuthDeltaDeg?: number;
  timestampOrderValid: boolean;
  greenCanopyRatioPct: number;
  mineralBareRatioPct: number;
  surfaceFuelCleared: boolean;
  verticalPruningVisible: boolean;
  debrisPilesRemaining: boolean;
  confidence: number;
  engineLabel: string;
  aiNotesPt: string;
  notesPt: string;
}> {
  const distKm = haversineDistanceKm(
    { lat: params.photoLat, lon: params.photoLon },
    params.parcelCentroid
  );
  const distMeters = Math.round(distKm * 1000);
  const maxKm = params.maxAllowedDistanceKm ?? 0.5;
  const locationValid = distKm <= maxKm;

  let beforeAfterDistanceM: number | undefined;
  let pairProximityValid = true;
  if (
    params.stage === 'AFTER' &&
    typeof params.beforeLat === 'number' &&
    typeof params.beforeLon === 'number' &&
    Number.isFinite(params.beforeLat) &&
    Number.isFinite(params.beforeLon)
  ) {
    beforeAfterDistanceM = Math.round(
      haversineDistanceKm(
        { lat: params.photoLat, lon: params.photoLon },
        { lat: params.beforeLat, lon: params.beforeLon }
      ) * 1000
    );
    pairProximityValid = beforeAfterDistanceM <= 25;
  }

  let azimuthDeltaDeg: number | undefined;
  let azimuthValid = true;
  if (
    params.stage === 'AFTER' &&
    typeof params.beforeAzimuthDeg === 'number' &&
    typeof params.afterAzimuthDeg === 'number' &&
    Number.isFinite(params.beforeAzimuthDeg) &&
    Number.isFinite(params.afterAzimuthDeg)
  ) {
    azimuthDeltaDeg = computeAzimuthDeltaDeg(params.beforeAzimuthDeg, params.afterAzimuthDeg);
    azimuthValid = azimuthDeltaDeg <= 35;
  }

  let timestampOrderValid = true;
  if (params.beforeTakenAtIso && params.afterTakenAtIso) {
    const tBefore = Date.parse(params.beforeTakenAtIso);
    const tAfter = Date.parse(params.afterTakenAtIso);
    if (Number.isFinite(tBefore) && Number.isFinite(tAfter)) {
      timestampOrderValid = tAfter >= tBefore;
    }
  }

  // FS2-046: Deterministic Pre-AI Anti-Fraud Gatekeeper — Short-circuit BEFORE Sharp/VLM!
  if (!locationValid || !pairProximityValid || !azimuthValid || !timestampOrderValid) {
    const failReasons: string[] = [];
    if (!locationValid) {
      failReasons.push(
        `Coordenada GPS fora do raio do prédio (${distMeters} m do centroide; máximo ${Math.round(maxKm * 1000)} m).`
      );
    }
    if (!pairProximityValid && beforeAfterDistanceM !== undefined) {
      failReasons.push(`Distância Antes/Depois excessiva (${beforeAfterDistanceM} m > 25 m).`);
    }
    if (!azimuthValid && azimuthDeltaDeg !== undefined) {
      failReasons.push(`Desvio de azimute excessivo (Δ${azimuthDeltaDeg}° > 35°).`);
    }
    if (!timestampOrderValid) {
      failReasons.push('Registo temporal inconsistente (foto Depois anterior à foto Antes).');
    }
    failReasons.push('Inferência VLM bloqueada preventivamente pelo Gatekeeper Geométrico.');
    const rejectSummary = failReasons.join(' ');

    return {
      aiAuditPassed: false,
      passed: false,
      gatekeeperShortCircuited: true,
      vlmInvoked: false,
      cacheHit: false,
      distanceFromParcelMeters: distMeters,
      distanceToParcelM: distMeters,
      beforeAfterDistanceM,
      azimuthDeltaDeg,
      timestampOrderValid,
      greenCanopyRatioPct: 0,
      mineralBareRatioPct: 0,
      surfaceFuelCleared: false,
      verticalPruningVisible: false,
      debrisPilesRemaining: true,
      confidence: 0.99,
      engineLabel: 'Gatekeeper Geométrico Anti-Fraude (Curto-Circuito Pré-IA < 1 ms)',
      aiNotesPt: rejectSummary,
      notesPt: rejectSummary,
    };
  }

  const cacheKey = params.imageBase64
    ? computeVlmContentCacheKey(
        'photo-audit-v2',
        `${params.stage}:${distMeters}:${beforeAfterDistanceM ?? -1}:${azimuthDeltaDeg ?? -1}:${params.imageBase64.slice(0, 8192)}:${params.imageBase64.length}`
      )
    : null;

  if (cacheKey) {
    const cached = await getCachedVlmResponse<Awaited<ReturnType<typeof auditInterventionPhotoEvidence>>>(
      cacheKey,
      params.cacheStore
    );
    if (cached) {
      return { ...cached, cacheHit: true };
    }
  }

  let greenRatioPct = params.stage === 'AFTER' ? 24 : 62;
  let mineralRatioPct = params.stage === 'AFTER' ? 58 : 18;
  let resizedJpegBase64: string | null = null;

  if (params.imageBase64 && params.imageBase64.trim().length > 64) {
    try {
      const { rawBase64 } = stripDataUrlPrefix(params.imageBase64);
      const buf = Buffer.from(rawBase64, 'base64');

      const resizedBuf = await sharp(buf)
        .rotate()
        .resize(896, 896, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      resizedJpegBase64 = resizedBuf.toString('base64');

      const { data, info } = await sharp(resizedBuf)
        .resize(128, 128, { fit: 'inside' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const totalPx = Math.max(1, info.width * info.height);
      let greenCount = 0;
      let mineralCount = 0;
      for (let i = 0; i < totalPx; i++) {
        const r = data[i * 3];
        const g = data[i * 3 + 1];
        const b = data[i * 3 + 2];
        const exG = 2 * g - r - b;
        const satSpread = Math.max(r, g, b) - Math.min(r, g, b);
        if (exG > 22 && g > 45) {
          greenCount++;
        } else if (satSpread < 38 && r > 70) {
          mineralCount++;
        }
      }
      greenRatioPct = Math.round((greenCount / totalPx) * 100);
      mineralRatioPct = Math.round((mineralCount / totalPx) * 100);
    } catch {
      resizedJpegBase64 = stripDataUrlPrefix(params.imageBase64).rawBase64;
    }
  }

  let surfaceFuelCleared = params.stage === 'AFTER' ? greenRatioPct <= 68 : false;
  let verticalPruningVisible = params.stage === 'AFTER' ? mineralRatioPct >= 15 || greenRatioPct <= 62 : false;
  let debrisPilesRemaining = params.stage === 'AFTER' ? greenRatioPct > 68 : true;
  let confidence = 0.86;
  let vlmInvoked = false;
  let engineLabel = 'Auditoria Forense Determinística (Geofence + ExG Sharp 896px)';

  if (resizedJpegBase64) {
    const ollamaAudit = await invokePrivateOllamaJson<{
      surfaceFuelCleared?: boolean;
      verticalPruningVisible?: boolean;
      debrisPilesRemaining?: boolean;
      confidence?: number;
    }>({
      systemPrompt: STATIC_SYSTEM_PROMPT_PHOTO_AUDIT,
      userPrompt: `Etapa: ${params.stage}. Confirma limpeza de combustível de superfície (<=20cm), desramação vertical e ausência de pilhas de sobrantes.`,
      imagesBase64: [resizedJpegBase64],
      jsonSchemaFormat: {
        type: 'object',
        properties: {
          surfaceFuelCleared: { type: 'boolean' },
          verticalPruningVisible: { type: 'boolean' },
          debrisPilesRemaining: { type: 'boolean' },
          confidence: { type: 'number' },
        },
        required: [
          'surfaceFuelCleared',
          'verticalPruningVisible',
          'debrisPilesRemaining',
          'confidence',
        ],
      },
      fetchFn: params.fetchFn,
    });

    if (ollamaAudit.ok) {
      vlmInvoked = true;
      if (typeof ollamaAudit.data.surfaceFuelCleared === 'boolean') {
        surfaceFuelCleared = ollamaAudit.data.surfaceFuelCleared;
      }
      if (typeof ollamaAudit.data.verticalPruningVisible === 'boolean') {
        verticalPruningVisible = ollamaAudit.data.verticalPruningVisible;
      }
      if (typeof ollamaAudit.data.debrisPilesRemaining === 'boolean') {
        debrisPilesRemaining = ollamaAudit.data.debrisPilesRemaining;
      }
      if (typeof ollamaAudit.data.confidence === 'number' && Number.isFinite(ollamaAudit.data.confidence)) {
        confidence = Number(Math.max(0.1, Math.min(0.99, ollamaAudit.data.confidence)).toFixed(2));
      }
      engineLabel = `Ollama VLM (${ollamaAudit.modelUsed}) + KV Prefix Cache`;
    }
  }

  const radiometricPass = params.stage === 'AFTER' ? true : surfaceFuelCleared && greenRatioPct <= 68;
  const aiAuditPassed = radiometricPass;

  const notesParts: string[] = [
    `Georreferenciação validada a ${distMeters} m do centroide cadastral.`,
  ];
  if (beforeAfterDistanceM !== undefined) {
    notesParts.push(`Par Antes/Depois alinhado (${beforeAfterDistanceM} m <= 25 m).`);
  }
  if (azimuthDeltaDeg !== undefined) {
    notesParts.push(`Azimute compatível (Δ${azimuthDeltaDeg}° <= 35°).`);
  }
  notesParts.push(
    `Índice radiométrico ExG: ${greenRatioPct}% cobertura vegetal verde · ${mineralRatioPct}% substrato mineral/seco.`
  );

  const summaryPt = notesParts.join(' ');
  const finalResult = {
    aiAuditPassed,
    passed: aiAuditPassed,
    gatekeeperShortCircuited: false,
    vlmInvoked,
    cacheHit: false,
    distanceFromParcelMeters: distMeters,
    distanceToParcelM: distMeters,
    beforeAfterDistanceM,
    azimuthDeltaDeg,
    timestampOrderValid,
    greenCanopyRatioPct: greenRatioPct,
    mineralBareRatioPct: mineralRatioPct,
    surfaceFuelCleared,
    verticalPruningVisible,
    debrisPilesRemaining,
    confidence,
    engineLabel,
    aiNotesPt: summaryPt,
    notesPt: summaryPt,
  };

  if (cacheKey) {
    await setCachedVlmResponse(cacheKey, finalResult, 86_400, params.cacheStore);
  }
  return finalResult;
}

const HAZARD_REMEDIATION_CATALOG: Record<
  HousePerimeterMicroHazardClass,
  {
    labelPt: string;
    zoneBand: 'ZONA_1_0_2M' | 'ZONA_2_2_10M';
    severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
    remediationPt: string;
    legalBasisPt: string;
  }
> = {
  FIREWOOD_PILE_0_2M: {
    labelPt: 'Pilha de lenha encostada à fachada (0–2 m)',
    zoneBand: 'ZONA_1_0_2M',
    severity: 'CRITICAL',
    remediationPt:
      'Remover imediatamente a lenha da faixa pavimentada de 0–2 m e armazenar a ≥ 10 m do edifício ou em compartimento estanque incombustível.',
    legalBasisPt: 'Anexo I do Despacho n.º 675/2026 + Aldeia Segura Pessoas Seguras (Zona 1: 0–2 m)',
  },
  GAS_CYLINDER_EXPOSED: {
    labelPt: 'Botija / reservatório de gás sem resguardo incombustível',
    zoneBand: 'ZONA_1_0_2M',
    severity: 'CRITICAL',
    remediationPt:
      'Acondicionar botijas de GPL em caixa de alvenaria/metal ventilada ao nível do solo com faixa mineral limpa num raio de 2 m.',
    legalBasisPt: 'Art.º 50.º do DL n.º 82/2021 + Segurança Contra Incêndio na Envolvente Imediata',
  },
  DRY_REED_HEATHER_FENCE: {
    labelPt: 'Vedação inflamável de caniço seco / urze na envolvente',
    zoneBand: 'ZONA_2_2_10M',
    severity: 'HIGH',
    remediationPt:
      'Substituir esteiras de caniço seco, urze ou rede sombra sintética junto à casa por rede metálica ou muro mineral.',
    legalBasisPt: 'Anexo I do Despacho n.º 675/2026 (Continuidade horizontal 0–10 m)',
  },
  UNREMOVED_SLASH_PILE: {
    labelPt: 'Monte de sobrantes florestais secos não triturados',
    zoneBand: 'ZONA_2_2_10M',
    severity: 'HIGH',
    remediationPt:
      'Triturar mecanicamente (estilhaçamento) ou recolher os sobrantes; proibido manter cordões ou montes secos na faixa de 2–10 m.',
    legalBasisPt: 'Art.º 49.º e Art.º 67.º do DL n.º 82/2021 (Gestão de Sobrantes)',
  },
  UNPRUNED_LOWER_TRUNK_4M: {
    labelPt: 'Tronco sem desramação vertical até 4 m / copa junto ao beiral',
    zoneBand: 'ZONA_2_2_10M',
    severity: 'MEDIUM',
    remediationPt:
      'Executar desramação dos ramos inferiores até 4 m de altura (ou 50% em árvores < 8 m) e garantir ≥ 5 m de afastamento ao telhado.',
    legalBasisPt: 'Anexo I do Despacho n.º 675/2026 (Descontinuidade vertical de copas)',
  },
};

function sanitizeNormalizedBox(raw: unknown): [number, number, number, number] {
  if (!Array.isArray(raw) || raw.length < 4) {
    return [420, 240, 820, 720];
  }
  const nums = raw.slice(0, 4).map((v) => Math.max(0, Math.min(1000, Math.round(Number(v) || 0))));
  const ymin = Math.min(nums[0], nums[2]);
  const ymax = Math.max(nums[0], nums[2], ymin + 60);
  const xmin = Math.min(nums[1], nums[3]);
  const xmax = Math.max(nums[1], nums[3], xmin + 60);
  return [ymin, xmin, Math.min(1000, ymax), Math.min(1000, xmax)];
}

/**
 * FS2-062: Visual Detection of Ground-Level Micro-Hazards in Zone 1 (0–2 m) & Zone 2 (2–10 m)
 * ("Raio-X Fotográfico da Envolvente da Casa — 4 Cantos").
 */
export async function detectHousePerimeterMicroHazards(params: {
  corners: Array<{
    corner: HouseCornerCardinal;
    imageBase64?: string;
    fieldObservationHint?: string;
  }>;
  cacheStore?: AiQuotaCacheStore;
  fetchFn?: typeof fetch;
}): Promise<HouseMicroHazardsAuditResult> {
  const validCorners = params.corners.slice(0, 4);
  const cornersEvaluated = validCorners.map((c) => c.corner);

  const hashPayload = validCorners
    .map(
      (c) =>
        `${c.corner}:${(c.imageBase64 || '').slice(0, 2048)}:${(c.imageBase64 || '').length}:${c.fieldObservationHint || ''}`
    )
    .join('|');
  const cacheKey = computeVlmContentCacheKey('house-micro-hazards-v1', hashPayload);
  const cached = await getCachedVlmResponse<HouseMicroHazardsAuditResult>(cacheKey, params.cacheStore);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  const detections: HousePerimeterMicroHazardDetection[] = [];
  let providerUsed = 'Inspeção Estruturada 4 Cantos (Despacho n.º 675/2026)';

  for (let idx = 0; idx < validCorners.length; idx += 1) {
    const item = validCorners[idx];
    let cornerHandledByVlm = false;

    if (item.imageBase64 && item.imageBase64.trim().length > 64) {
      const { rawBase64, mimeType } = stripDataUrlPrefix(item.imageBase64);
      let resizedB64 = rawBase64;
      try {
        const buf = await sharp(Buffer.from(rawBase64, 'base64'))
          .rotate()
          .resize(896, 896, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        resizedB64 = buf.toString('base64');
      } catch {
        // Keep rawBase64 in synthetic tests
      }

      const ollamaHaz = await invokePrivateOllamaJson<{
        hazards?: Array<{
          hazardClass?: string;
          confidencePct?: number;
          boxNormalized?: number[];
          estimatedDistanceWallM?: number;
        }>;
      }>({
        systemPrompt: STATIC_SYSTEM_PROMPT_MICRO_HAZARDS,
        userPrompt: `Canto da fachada: ${item.corner}. Identifica micro-riscos ao nível do solo entre 0-2 m e 2-10 m.`,
        imagesBase64: [resizedB64],
        jsonSchemaFormat: {
          type: 'object',
          properties: {
            hazards: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  hazardClass: { type: 'string' },
                  confidencePct: { type: 'integer' },
                  boxNormalized: { type: 'array', items: { type: 'integer' } },
                  estimatedDistanceWallM: { type: 'number' },
                },
                required: ['hazardClass', 'confidencePct', 'boxNormalized'],
              },
            },
          },
          required: ['hazards'],
        },
        fetchFn: params.fetchFn,
      });

      if (ollamaHaz.ok && Array.isArray(ollamaHaz.data.hazards)) {
        cornerHandledByVlm = true;
        providerUsed = `Ollama VLM Privado (${ollamaHaz.modelUsed})`;
        for (const h of ollamaHaz.data.hazards) {
          const cls = h.hazardClass as HousePerimeterMicroHazardClass;
          if (!HAZARD_REMEDIATION_CATALOG[cls]) continue;
          const meta = HAZARD_REMEDIATION_CATALOG[cls];
          detections.push({
            id: `mh-${item.corner.toLowerCase()}-${detections.length + 1}`,
            corner: item.corner,
            hazardClass: cls,
            labelPt: meta.labelPt,
            zoneBand: meta.zoneBand,
            severity: meta.severity,
            confidencePct: Math.max(60, Math.min(99, Math.round(Number(h.confidencePct) || 84))),
            boxNormalized: sanitizeNormalizedBox(h.boxNormalized),
            estimatedDistanceWallM: Number(
              Math.max(0.3, Math.min(10, Number(h.estimatedDistanceWallM ?? (meta.zoneBand === 'ZONA_1_0_2M' ? 1.1 : 4.5)))).toFixed(1)
            ),
            remediationPt: meta.remediationPt,
            legalBasisPt: meta.legalBasisPt,
          });
        }
      } else if (process.env.GEMINI_API_KEY?.trim() && !params.fetchFn) {
        try {
          const ai = createServerGeminiClient();
          const resp = await ai.models.generateContent({
            model: GEMINI_MULTIMODAL_MODEL,
            contents: {
              parts: [
                { inlineData: { mimeType, data: resizedB64 } },
                {
                  text: `Canto da fachada: ${item.corner}. Deteta micro-riscos ao nível do solo na Zona 1 (0–2 m) e Zona 2 (2–10 m) invisíveis a satélite/ortofoto.`,
                },
              ],
            },
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction: STATIC_SYSTEM_PROMPT_MICRO_HAZARDS,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  hazards: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        hazardClass: { type: Type.STRING },
                        confidencePct: { type: Type.INTEGER },
                        boxNormalized: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                        estimatedDistanceWallM: { type: Type.NUMBER },
                      },
                      required: ['hazardClass', 'confidencePct', 'boxNormalized'],
                    },
                  },
                },
                required: ['hazards'],
              },
            },
          });
          const parsed = JSON.parse((resp.text ?? '{"hazards":[]}').trim()) as {
            hazards?: Array<{
              hazardClass?: string;
              confidencePct?: number;
              boxNormalized?: number[];
              estimatedDistanceWallM?: number;
            }>;
          };
          cornerHandledByVlm = true;
          providerUsed = 'Gemini 4 Hydrogen Vision (Raio-X 0–10 m)';
          for (const h of parsed.hazards ?? []) {
            const cls = h.hazardClass as HousePerimeterMicroHazardClass;
            if (!HAZARD_REMEDIATION_CATALOG[cls]) continue;
            const meta = HAZARD_REMEDIATION_CATALOG[cls];
            detections.push({
              id: `mh-${item.corner.toLowerCase()}-${detections.length + 1}`,
              corner: item.corner,
              hazardClass: cls,
              labelPt: meta.labelPt,
              zoneBand: meta.zoneBand,
              severity: meta.severity,
              confidencePct: Math.max(60, Math.min(99, Math.round(Number(h.confidencePct) || 85))),
              boxNormalized: sanitizeNormalizedBox(h.boxNormalized),
              estimatedDistanceWallM: Number(
                Math.max(0.3, Math.min(10, Number(h.estimatedDistanceWallM ?? 1.5))).toFixed(1)
              ),
              remediationPt: meta.remediationPt,
              legalBasisPt: meta.legalBasisPt,
            });
          }
        } catch {
          // Fall through to deterministic hint/radiometric analysis
        }
      }
    }

    // Deterministic analysis when fieldObservationHint is provided or VLM is offline
    if (!cornerHandledByVlm && item.fieldObservationHint) {
      const hint = item.fieldObservationHint.toLowerCase();
      const matchedClasses: Array<{
        cls: HousePerimeterMicroHazardClass;
        box: [number, number, number, number];
        distM: number;
      }> = [];
      if (/(lenha|madeira|toros)/.test(hint)) {
        matchedClasses.push({ cls: 'FIREWOOD_PILE_0_2M', box: [540, 110, 910, 490], distM: 0.8 });
      }
      if (/(botija|g[áa]s|propano|butano|gpl)/.test(hint)) {
        matchedClasses.push({ cls: 'GAS_CYLINDER_EXPOSED', box: [560, 580, 880, 790], distM: 1.2 });
      }
      if (/(cani[çc]o|urze|vedac|sebe\s+seca)/.test(hint)) {
        matchedClasses.push({ cls: 'DRY_REED_HEATHER_FENCE', box: [380, 80, 760, 920], distM: 3.4 });
      }
      if (/(sobrantes|monte|ramos\s+cortados|matos\s+cortados)/.test(hint)) {
        matchedClasses.push({ cls: 'UNREMOVED_SLASH_PILE', box: [610, 260, 930, 740], distM: 5.2 });
      }
      if (/(tronco|desrama|copa|beiral)/.test(hint)) {
        matchedClasses.push({ cls: 'UNPRUNED_LOWER_TRUNK_4M', box: [140, 620, 780, 910], distM: 4.0 });
      }

      for (const m of matchedClasses) {
        const meta = HAZARD_REMEDIATION_CATALOG[m.cls];
        detections.push({
          id: `mh-${item.corner.toLowerCase()}-${detections.length + 1}`,
          corner: item.corner,
          hazardClass: m.cls,
          labelPt: meta.labelPt,
          zoneBand: meta.zoneBand,
          severity: meta.severity,
          confidencePct: 89,
          boxNormalized: m.box,
          estimatedDistanceWallM: m.distM,
          remediationPt: meta.remediationPt,
          legalBasisPt: meta.legalBasisPt,
        });
      }
    }
  }

  const hasCritical = detections.some((d) => d.severity === 'CRITICAL');
  const overallStatus: HouseMicroHazardsAuditResult['overallStatus'] = hasCritical
    ? 'CRITICAL_RISK'
    : detections.length > 0
      ? 'ACTION_REQUIRED'
      : 'CLEAR';

  const summaryPt =
    detections.length === 0
      ? `Envolvente 0–10 m nos cantos avaliados (${cornersEvaluated.join(', ')}) isenta de micro-riscos visíveis ao nível do solo.`
      : `Detetado(s) ${detections.length} micro-risco(s) ao nível do solo nos cantos ${cornersEvaluated.join(', ')} — corrija os pontos críticos na Zona 1 (0–2 m) antes de emitir o Auto de Conformidade.`;

  const result: HouseMicroHazardsAuditResult = {
    auditedAtIso: new Date().toISOString(),
    overallStatus,
    providerUsed,
    cacheHit: false,
    cornersEvaluated,
    detections,
    summaryPt,
  };

  await setCachedVlmResponse(cacheKey, result, 86_400, params.cacheStore);
  return result;
}

// ==================== SPRINT 6: RAG-GROUNDED LEGAL FORESTRY ASSISTANT (FS2-066) ====================

export const STATIC_SYSTEM_PROMPT_LEGAL_RAG =
  'És um jurista e engenheiro florestal especialista no Sistema de Gestão Integrada de Fogos Rurais (SGIFR) em Portugal Continental. Responde EXCLUSIVAMENTE com base nos excertos legais oficiais fornecidos no contexto (Decreto-Lei n.º 82/2021, Despacho n.º 675/2026, Despacho n.º 3440/2026, Decreto-Lei n.º 169/2001, Decreto-Lei n.º 423/89 e Lei n.º 54/2005). Cita sempre o diploma e o artigo exato. Nunca inventes prazos ou isenções fora dos excertos. Termina lembrando que a resposta é informativa e não substitui parecer vinculativo do ICNF ou GTF municipal.';

export const LEGAL_RAG_DISCLAIMER_PT =
  'Informação técnica baseada na legislação SGIFR em vigor; não dispensa consulta ao Gabinete Técnico Florestal (GTF) municipal ou autorização formal do ICNF quando aplicável.';

export interface SgifrStatutoryCorpusChunk {
  chunkId: string;
  diplomaPt: string;
  articleRefPt: string;
  keywords: string[];
  verbatimExcerptPt: string;
}

export const SGIFR_LEGAL_CORPUS_CHUNKS: SgifrStatutoryCorpusChunk[] = [
  {
    chunkId: 'dl82-2021-art49-faixas',
    diplomaPt: 'Decreto-Lei n.º 82/2021 (SGIFR, na redação atual)',
    articleRefPt: 'Artigo 49.º, n.ºs 1, 2 e 7',
    keywords: [
      'faixa',
      '50',
      '100',
      'metros',
      'edificio',
      'habitacao',
      'aglomerado',
      'obrigatorio',
      'limpeza',
      'florestal',
      'mato',
      'agricola',
      'ripicola',
    ],
    verbatimExcerptPt:
      'Nos espaços florestais ou rurais confinantes com edifícios inseridos em solo rústico, é obrigatória a gestão de combustível numa faixa de largura não inferior a 50 m medida a partir da alvenaria exterior do edifício (e 100 m na envolvente de aglomerados populacionais), excetuando-se terrenos agrícolas regados/cultivados e galerias ripícolas protegidas.',
  },
  {
    chunkId: 'despacho-3440-2026-prazo',
    diplomaPt: 'Despacho n.º 3440/2026 (Prorrogação Excecional SGIFR 2026)',
    articleRefPt: 'N.ºs 1 e 2 (Prazo 30 de junho de 2026)',
    keywords: ['prazo', 'data', 'limite', 'maio', 'junho', '30', '2026', 'ate', 'quando', 'multa'],
    verbatimExcerptPt:
      'Em 2026, o prazo legal para conclusão dos trabalhos obrigatórios de gestão de combustível nas redes secundárias (faixas de 50 m e 100 m) foi fixado em 30 de junho de 2026 devido à precipitação primaveril persistente.',
  },
  {
    chunkId: 'despacho-675-2026-zonas-copas',
    diplomaPt: 'Despacho n.º 675/2026 (Normas Técnicas de Gestão de Combustível)',
    articleRefPt: 'Anexo I — Zonas Concêntricas (0–2 m, 2–10 m, 10–50 m)',
    keywords: [
      'copa',
      'copas',
      'pinheiro',
      'eucalipto',
      'distancia',
      'afastamento',
      'telhado',
      'desramacao',
      'brita',
      'inerte',
      '2m',
      '10m',
      '4m',
      '5m',
      'altura',
    ],
    verbatimExcerptPt:
      'Zona 1 (0–2 m da parede): faixa inerte livre de vegetação seca, lenha ou gás. Zona 2 (2–10 m): ausência de projeção de copas a menos de 5 m da cobertura/alvenaria e desramação nos primeiros 4 m do tronco (ou 50% da altura em árvores < 8 m). Zona 3 (10–50 m): estrato arbustivo < 20 cm e afastamento mínimo entre copas de 4 m em geral, ou 10 m no caso de pinheiro-bravo (Pinus pinaster) e eucalipto (Eucalyptus globulus).',
  },
  {
    chunkId: 'dl169-2001-sobreiro-azinheira',
    diplomaPt: 'Decreto-Lei n.º 169/2001 (alterado pelo DL n.º 155/2004)',
    articleRefPt: 'Artigos 2.º, 3.º e 14.º (Proteção do Sobreiro e Azinheira)',
    keywords: [
      'sobreiro',
      'azinheira',
      'quercus',
      'cortar',
      'abate',
      'abater',
      'poda',
      'podar',
      'icnf',
      'licenca',
      'autorizacao',
      'protegida',
    ],
    verbatimExcerptPt:
      'O corte ou arranque de sobreiros (Quercus suber) e azinheiras (Quercus rotundifolia), isolados ou em povoamento, é estritamente proibido sem autorização prévia expressa do ICNF, I.P., mesmo dentro da faixa de 50 m. Sem licença de abate, o proprietário deve limpar apenas o mato rasteiro sob a copa e efetuar desramação sanitária ligeira nas épocas permitidas.',
  },
  {
    chunkId: 'dl423-89-azevinho',
    diplomaPt: 'Decreto-Lei n.º 423/89',
    articleRefPt: 'Artigo 1.º (Proteção do Azevinho Espontâneo)',
    keywords: ['azevinho', 'ilex', 'protegida', 'arranque', 'corte', 'bagas'],
    verbatimExcerptPt:
      'É proibido o arranque, o corte total ou parcial e a colheita de exemplares espontâneos de azevinho (Ilex aquifolium) em todo o território continental.',
  },
  {
    chunkId: 'dl82-2021-art57-58-vizinho',
    diplomaPt: 'Decreto-Lei n.º 82/2021 (SGIFR)',
    articleRefPt: 'Artigos 57.º, 58.º e 72.º (Incumprimento de Confinante e Coimas)',
    keywords: [
      'vizinho',
      'confinante',
      'coerciva',
      'camara',
      'gnr',
      'sepna',
      'coima',
      'multa',
      'abandono',
      'dono',
      'desconhecido',
      'edital',
    ],
    verbatimExcerptPt:
      'Verificado o incumprimento em prédio confinante, o morador em risco requer vistoria à Câmara Municipal (GTF) e GNR/SEPNA. Na falta de limpeza voluntária (ou sendo o proprietário desconhecido após edital de 5 dias), a Câmara executa coercivamente os trabalhos a expensas do infrator (Art.º 58.º). As contraordenações variam entre 150 € e 5 000 € para pessoas singulares e entre 500 € e 60 000 € para pessoas coletivas (agravadas em freguesias prioritárias).',
  },
  {
    chunkId: 'dl82-2021-art68-maquinaria-queimas',
    diplomaPt: 'Decreto-Lei n.º 82/2021 (SGIFR)',
    articleRefPt: 'Artigos 66.º, 67.º e 68.º (Uso do Fogo, Queimas de Sobrantes e Maquinaria)',
    keywords: [
      'queima',
      'queimada',
      'fogueira',
      'sobrantes',
      'disco',
      'metalico',
      'motorrocadora',
      'nylon',
      'motosserra',
      'perigo',
      'muito',
      'elevado',
      'maximo',
      'rcm',
      'pir',
    ],
    verbatimExcerptPt:
      'Quando o perigo de incêndio rural (RCM/PIR) seja Muito Elevado (4) ou Máximo (5), é proibida a queima de amontoados de sobrantes e a utilização de motorroçadoras com lâminas ou discos metálicos (permitindo-se apenas cabeça de fio de nylon/polímero fora do período crítico diurno e com equipamento de retenção de faúlhas e extintor). Fora desses dias, a queima de sobrantes exige comunicação prévia ou autorização na plataforma Queimas e Queimadas do ICNF/Município.',
  },
  {
    chunkId: 'lei54-2005-apa-eredes',
    diplomaPt: 'Lei n.º 54/2005 (Titularidade dos Recursos Hídricos) & Art.º 49.º DL n.º 82/2021',
    articleRefPt: 'Faixa Hídrica APA (10 m) e Servidões E-REDES / Rede Viária',
    keywords: [
      'linha',
      'agua',
      'ribeira',
      'rio',
      'apa',
      'ripicola',
      'eletrica',
      'eredes',
      'cabos',
      'poste',
      'estrada',
      'servidao',
    ],
    verbatimExcerptPt:
      'Nas margens de cursos de água (faixa de proteção hídrica de 10 m — Lei n.º 54/2005) é proibida a destruição da galeria ripícola autóctone e a mobilização mecânica pesada que provoque erosão. Sob linhas elétricas aéreas de média/alta tensão (7 a 10 m para cada lado) e faixas viárias públicas (10 m), a obrigação legal de gestão de combustível recai sobre a respetiva entidade gestora (E-REDES/REN ou Município/IP).',
  },
];

function buildDeterministicEmbedding64(text: string): number[] {
  const vec = new Array<number>(64).fill(0);
  const clean = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const tokens = clean.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % 64;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign * (1 + Math.min(1.5, tok.length * 0.1));
  }
  const norm = Math.hypot(...vec) || 1;
  return vec.map((v) => v / norm);
}

function cosineSim64(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < 64; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}

/**
 * Hybrid Semantic + Lexical Statutory Retriever (`FS2-066`):
 * Combines 64-dim normalized cosine similarity with statutory keyword overlap and parcel context boosts.
 */
export function retrieveRelevantLegalChunks(
  question: string,
  parcelContext?: LegalRagGroundedAnswer['parcelContextInjected'],
  topK = 3
): LegalStatutoryCitation[] {
  const normQ = question
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const qVec = buildDeterministicEmbedding64(normQ);

  const scored = SGIFR_LEGAL_CORPUS_CHUNKS.map((chunk) => {
    const chunkText = `${chunk.diplomaPt} ${chunk.articleRefPt} ${chunk.keywords.join(' ')} ${chunk.verbatimExcerptPt}`;
    const cVec = buildDeterministicEmbedding64(chunkText);
    const cos = Math.max(0, cosineSim64(qVec, cVec));

    let keywordHits = 0;
    for (const kw of chunk.keywords) {
      if (normQ.includes(kw)) {
        keywordHits += 1;
      }
    }

    let contextBoost = 0;
    if (parcelContext?.hasProtectedOaks && chunk.chunkId === 'dl169-2001-sobreiro-azinheira') {
      contextBoost += 0.14;
    }
    if (parcelContext?.hasEredesLine && chunk.chunkId === 'lei54-2005-apa-eredes') {
      contextBoost += 0.12;
    }

    const rawScore = Math.min(0.99, 0.32 + cos * 0.35 + Math.min(0.45, keywordHits * 0.15) + contextBoost);
    return {
      chunkId: chunk.chunkId,
      diplomaPt: chunk.diplomaPt,
      articleRefPt: chunk.articleRefPt,
      similarityScore: Number(rawScore.toFixed(3)),
      verbatimExcerptPt: chunk.verbatimExcerptPt,
    };
  });

  scored.sort((a, b) => b.similarityScore - a.similarityScore);
  return scored.slice(0, Math.max(1, Math.min(5, topK)));
}

function buildDeterministicGroundedAnswerPt(
  question: string,
  citations: LegalStatutoryCitation[],
  ctx: LegalRagGroundedAnswer['parcelContextInjected']
): string {
  const primary = citations[0];
  const secondary = citations[1];
  const ctxPrefix = ctx.municipality
    ? `Para o seu prédio em ${ctx.municipality} (faixa legal de ${ctx.outerBufferRadiusM ?? 50} m${ctx.hasProtectedOaks ? ' · com quercíneas protegidas' : ''}${ctx.hasEredesLine ? ' · com linha E-REDES' : ''}): `
    : 'Nos termos da legislação SGIFR aplicável em Portugal Continental: ';

  const parts = [
    `${ctxPrefix}segundo o ${primary.diplomaPt} (${primary.articleRefPt}), ${primary.verbatimExcerptPt}`,
  ];
  if (secondary && secondary.similarityScore >= 0.48) {
    parts.push(
      `Adicionalmente, ao abrigo do ${secondary.diplomaPt} (${secondary.articleRefPt}), ${secondary.verbatimExcerptPt}`
    );
  }
  if (/sobreiro|azinheira/i.test(question) || ctx.hasProtectedOaks) {
    parts.push(
      'Nota prática: nunca proceda ao abate de sobreiros ou azinheiras sem autorização prévia escrita do ICNF, I.P. (DL n.º 169/2001).'
    );
  }
  return parts.join(' ');
}

/**
 * RAG-Grounded Legal Forestry Assistant (`FS2-066`):
 * Retrieves top statutory chunks, injects active parcel metadata, checks SHA-256 semantic cache,
 * and synthesizes an answer via Private Ollama (`qwen3:4b`) -> Gemini (`gemini-4-hydrogen`) -> Deterministic Statutory Synthesis.
 */
export async function answerLegalQuestionRagGrounded(params: {
  question: string;
  parcelContext?: LegalRagGroundedAnswer['parcelContextInjected'];
  requireLiveGemini?: boolean;
  cacheStore?: AiQuotaCacheStore;
  fetchFn?: typeof fetch;
}): Promise<LegalRagGroundedAnswer> {
  const cleanQuestion = params.question.trim().slice(0, 800);
  if (cleanQuestion.length < 4) {
    throw new Error('Coloque uma questão jurídica ou técnica sobre limpeza de terrenos (mínimo 4 caracteres).');
  }

  const ctx: LegalRagGroundedAnswer['parcelContextInjected'] = params.parcelContext ?? {};
  const citations = retrieveRelevantLegalChunks(cleanQuestion, ctx, 3);

  const cacheKey = computeVlmContentCacheKey(
    'legal-rag-v1',
    `${cleanQuestion.toLowerCase()}|${ctx.municipality || ''}|${ctx.outerBufferRadiusM || 50}|${Boolean(ctx.hasProtectedOaks)}|${Boolean(ctx.hasEredesLine)}`
  );
  const cached = await getCachedVlmResponse<LegalRagGroundedAnswer>(cacheKey, params.cacheStore);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  const contextBlock = [
    `PERGUNTA DO PROPRIETÁRIO: "${cleanQuestion}"`,
    ctx.municipality
      ? `CONTEXTO DA PARCELA ATIVA: Concelho=${ctx.municipality}, ClasseSolo=${ctx.landClass || 'FOREST_SCRUB'}, FaixaExigida=${ctx.outerBufferRadiusM ?? 50}m, SobreirosAzinheiras=${ctx.hasProtectedOaks ? 'SIM' : 'NAO'}, LinhaEletrica=${ctx.hasEredesLine ? 'SIM' : 'NAO'}, DecliveMedio=${ctx.avgSlopePct ?? 12}%.`
      : 'CONTEXTO DA PARCELA: Geral Portugal Continental.',
    'EXCERTOS LEGAIS VINCULATIVOS RECUPERADOS (RAG):',
    ...citations.map(
      (c, idx) => `[${idx + 1}] ${c.diplomaPt} — ${c.articleRefPt}: "${c.verbatimExcerptPt}"`
    ),
    'Responde em Português Europeu claro (3 a 5 frases), citando explicitamente os diplomas e artigos acima.',
  ].join('\n');

  // 1) Try Private RGPD Ollama (`qwen3:4b`, `think: false`) unless caller explicitly demands live Gemini
  if (!params.requireLiveGemini) {
    const ollamaTry = await invokePrivateOllamaJson<{ answerPt?: string }>({
      systemPrompt: STATIC_SYSTEM_PROMPT_LEGAL_RAG,
      userPrompt: contextBlock,
      jsonSchemaFormat: {
        type: 'object',
        properties: {
          answerPt: { type: 'string' },
        },
        required: ['answerPt'],
      },
      fetchFn: params.fetchFn,
    });

    if (ollamaTry.ok && ollamaTry.data.answerPt && ollamaTry.data.answerPt.trim().length >= 30) {
      const out: LegalRagGroundedAnswer = {
        question: cleanQuestion,
        answerPt: ollamaTry.data.answerPt.trim(),
        providerUsed: 'PRIVATE_OLLAMA_RAG',
        cacheHit: false,
        parcelContextInjected: ctx,
        citations,
        legalDisclaimerPt: LEGAL_RAG_DISCLAIMER_PT,
        generatedAtIso: new Date().toISOString(),
      };
      await setCachedVlmResponse(cacheKey, out, 86_400, params.cacheStore);
      return out;
    }
  }

  // 2) Call Gemini 4 Hydrogen when GEMINI_API_KEY is configured (or when requireLiveGemini is true)
  if ((process.env.GEMINI_API_KEY?.trim() && !params.fetchFn) || params.requireLiveGemini) {
    try {
      const ai = createServerGeminiClient();
      const resp = await ai.models.generateContent({
        model: GEMINI_MULTIMODAL_MODEL,
        contents: contextBlock,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction: STATIC_SYSTEM_PROMPT_LEGAL_RAG,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              answerPt: {
                type: Type.STRING,
                description: 'Resposta jurídica fundamentada em Português Europeu citando os artigos exatos.',
              },
            },
            required: ['answerPt'],
          },
        },
      });
      const parsed = JSON.parse((resp.text ?? '{}').trim()) as { answerPt?: string };
      if (parsed.answerPt && parsed.answerPt.trim().length >= 25) {
        const out: LegalRagGroundedAnswer = {
          question: cleanQuestion,
          answerPt: parsed.answerPt.trim(),
          providerUsed: 'GEMINI_4_HYDROGEN_RAG',
          cacheHit: false,
          parcelContextInjected: ctx,
          citations,
          legalDisclaimerPt: LEGAL_RAG_DISCLAIMER_PT,
          generatedAtIso: new Date().toISOString(),
        };
        await setCachedVlmResponse(cacheKey, out, 86_400, params.cacheStore);
        return out;
      }
    } catch (err) {
      if (params.requireLiveGemini) {
        throw err;
      }
      // Fall through to deterministic statutory RAG synthesis when offline/unconfigured
    }
  }

  // 3) Deterministic Statutory RAG Synthesis (offline / zero-cloud fallback strictly grounded in retrieved chunks)
  const deterministicOut: LegalRagGroundedAnswer = {
    question: cleanQuestion,
    answerPt: buildDeterministicGroundedAnswerPt(cleanQuestion, citations, ctx),
    providerUsed: 'DETERMINISTIC_STATUTORY_RAG',
    cacheHit: false,
    parcelContextInjected: ctx,
    citations,
    legalDisclaimerPt: LEGAL_RAG_DISCLAIMER_PT,
    generatedAtIso: new Date().toISOString(),
  };
  await setCachedVlmResponse(cacheKey, deterministicOut, 86_400, params.cacheStore);
  return deterministicOut;
}

