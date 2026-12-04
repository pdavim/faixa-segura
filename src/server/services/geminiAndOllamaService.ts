/**
 * Declarative Barrel Re-Export for Specialized AI & Deterministic Gatekeeper Modules (FS3-003)
 * Decomposed into 5 bounded modules under `src/server/services/ai/` (< 60 lines).
 */
export {
  ALLOWED_OLLAMA_MODELS,
  type AllowedOllamaModel,
  type AiQuotaCacheStore,
  type DailyAiActorQuotaRecord,
  type DailyAiQuotaCheckResult,
  assertOllamaGenerateEndpointOnly,
  checkAndConsumeDailyAiQuota,
  clearVlmSha256CacheForTest,
  computeVlmContentCacheKey,
  detectPromptInjectionAttempt,
  getDailyAiQuotaSnapshot,
  invokeGeminiStructuredJson,
  invokePrivateOllamaJson,
  resetDailyAiQuotaForTest,
  resolveProviderTimeoutMs,
  validateOllamaModelAllowlist,
  wrapUntrustedUserInput,
} from './ai/aiGatewayAndPromptGuard.ts';

export {
  PROTECTED_SPECIES_COMPARATIVE_GUIDE,
  STATIC_SYSTEM_PROMPT_SPECIES_SCAN,
  buildInconclusiveBotanicalResult,
  classifySpeciesByBotanicalKey,
  scanBotanicalSpeciesMultiProvider,
  scanBotanicalSpeciesWithGemini,
} from './ai/botanicalVisionService.ts';

export {
  STATIC_SYSTEM_PROMPT_CADERNETA_OCR,
  extractCadernetaWithGeminiOcr,
  parseCadernetaHybridRegexAndVlm,
  parseCadernetaTextRegexFirst,
  redactPortugueseNif,
} from './ai/cadernetaOcrService.ts';

export {
  STATIC_SYSTEM_PROMPT_MICRO_HAZARDS,
  STATIC_SYSTEM_PROMPT_PHOTO_AUDIT,
  auditInterventionPhotoEvidence,
  detectHousePerimeterMicroHazards,
} from './ai/perimeterAndPhotoAuditService.ts';

export {
  LEGAL_RAG_DISCLAIMER_PT,
  SGIFR_LEGAL_CORPUS_CHUNKS,
  STATIC_SYSTEM_PROMPT_LEGAL_RAG,
  type SgifrStatutoryCorpusChunk,
  answerLegalQuestionRagGrounded,
  retrieveRelevantLegalChunks,
} from './ai/legalRagService.ts';
