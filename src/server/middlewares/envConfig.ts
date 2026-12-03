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

export function validateServerEnv(
  env: NodeJS.ProcessEnv = process.env
): { ok: boolean; config: ValidatedServerEnv; issues: string[] } {
  const parsed = ServerEnvSchema.safeParse(env);
  if (parsed.success) {
    return { ok: true, config: parsed.data, issues: [] };
  }
  const issues = parsed.error.issues.map(
    (issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`
  );
  // Return safe defaults so dev preview never crashes while logging exact invalid keys
  const fallback = ServerEnvSchema.parse({
    NODE_ENV: env.NODE_ENV === 'production' || env.NODE_ENV === 'test' ? env.NODE_ENV : 'development',
  });
  return { ok: false, config: fallback, issues };
}
