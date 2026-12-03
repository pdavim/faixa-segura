import { z } from 'zod';

/**
 * Runtime Server Environment Validation (FS-006).
 * Validates and normalizes critical environment variables at server bootstrap
 * using Zod without breaking optional/offline preview defaults.
 */

const OptionalUrlSchema = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined))
  .refine(
    (v) => {
      if (!v) return true;
      try {
        const parsed = new URL(v);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'URL inválido nas variáveis de ambiente.' }
  );

export const ServerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).optional().default('development'),
  PORT: z
    .string()
    .optional()
    .transform((v) => {
      const n = Number(v || 3000);
      return Number.isFinite(n) && n > 0 && n <= 65535 ? Math.floor(n) : 3000;
    }),
  TRUST_PROXY_HOPS: z
    .string()
    .optional()
    .transform((v) => {
      const n = Number(v ?? 1);
      return Number.isFinite(n) && n >= 1 ? Math.min(10, Math.floor(n)) : 1;
    }),
  STATUTORY_DEADLINE_2026: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .default('2026-06-30'),
  APP_URL: OptionalUrlSchema,
  OLLAMA_BASE_URL: OptionalUrlSchema,
  DGT_ORTHO_WMS_URL: OptionalUrlSchema,
  DGT_NIR_WMS_URL: OptionalUrlSchema,
  LIDAR_WCS_BASE_URL: OptionalUrlSchema,
  DGT_CADASTRE_OGC_URL: OptionalUrlSchema,
  RFC3161_TSA_URL: OptionalUrlSchema,
  ELEVATION_API_URL: OptionalUrlSchema,
  OLLAMA_TIMEOUT_MS: z
    .string()
    .optional()
    .transform((v) => {
      const n = Number(v || 4500);
      return Number.isFinite(n) && n >= 1000 && n <= 60_000 ? Math.floor(n) : 4500;
    }),
});

export type ValidatedServerEnv = z.infer<typeof ServerEnvSchema>;

export interface ServerEnvValidationResult {
  ok: boolean;
  fatalInProduction: boolean;
  config: ValidatedServerEnv;
  issues: string[];
}

export function validateServerEnv(
  env: NodeJS.ProcessEnv = process.env
): ServerEnvValidationResult {
  const parsed = ServerEnvSchema.safeParse(env);
  const issues: string[] = [];
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push(`${issue.path.join('.') || 'env'}: ${issue.message}`);
    }
  }

  const isProd = env.NODE_ENV === 'production';
  const allowEphemeralInProd = env.FS_ALLOW_EPHEMERAL_KEYS_IN_PROD === 'true';
  let fatalInProduction = false;

  if (isProd && !allowEphemeralInProd && !env.ED25519_PRIVATE_KEY_PEM?.trim()) {
    fatalInProduction = true;
    issues.push(
      'ED25519_PRIVATE_KEY_PEM: obrigatória em NODE_ENV=production para garantir assinatura Ed25519 persistente dos certificados forenses.'
    );
  }

  const config = parsed.success
    ? parsed.data
    : ServerEnvSchema.parse({
        NODE_ENV: env.NODE_ENV === 'production' || env.NODE_ENV === 'test' ? env.NODE_ENV : 'development',
      });

  return {
    ok: issues.length === 0,
    fatalInProduction,
    config,
    issues,
  };
}

export function assertProductionServerEnv(env: NodeJS.ProcessEnv = process.env): ValidatedServerEnv {
  const check = validateServerEnv(env);
  if (check.fatalInProduction) {
    throw new Error(`[FaixaSegura Boot Fatal] ${check.issues.join(' | ')}`);
  }
  return check.config;
}

