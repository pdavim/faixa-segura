import {
  EgressNoiseGovernor,
  ResilientOllamaPool,
  type LlmEndpointProfile,
} from '@pdavim/agent-harness';
import { registerGovernedExternalGeoFetch } from '../../lib/externalGeoConnectors.ts';

/**
 * FaixaSegura Central Egress Noise Governor, PinnedDialer Allowlist & Ollama Pool (`[FS-003]`).
 *
 * Prevents IP blacklisting on Portuguese State OGC/WFS/WMS portals (`dgterritorio.gov.pt`,
 * `icnf.pt`, `ipma.pt`, `apambiente.pt`, Copernicus CDSE) via per-host token buckets + jitter +
 * `coalesceGet: true` singleflight deduplication, while blocking SSRF and DNS rebinding.
 */

export const FAIXA_ALLOWED_EXTERNAL_HOSTS: ReadonlyArray<string> = [
  '.dgterritorio.gov.pt',
  '.icnf.pt',
  '.ipma.pt',
  '.snirh.pt',
  '.apambiente.pt',
  '.prociv.pt',
  '.apiaberta.pt',
  'api.open-meteo.com',
  'air-quality-api.open-meteo.com',
  'dataspace.copernicus.eu',
  '.dataspace.copernicus.eu',
  'sh.dataspace.copernicus.eu',
  '.copernicus.eu',
  'eredes.opendatasoft.com',
  'e-redes.opendatasoft.com',
  'www.nif.pt',
  'router.project-osrm.org',
  'freetsa.org',
  'diariodarepublica.pt',
  'dados.gov.pt',
  'ollama.innovaive.com',
  'llm.innovaive.com',
  'pdavim-ollama',
];

export const FAIXA_ALLOWED_OLLAMA_MODELS = [
  'gemma3:4b',
  'qwen3:4b',
  'glm-ocr:q8_0',
] as const;

function resolveConfiguredDynamicHosts(): string[] {
  const extra: string[] = [];
  const candidateUrls = [
    process.env.OLLAMA_BASE_URL,
    process.env.BIFROST_FALLBACK_URL,
    process.env.ORTHOPHOTO_CV_SERVICE_URL,
    process.env.ORTHOSEG_SERVICE_URL,
    process.env.ORTHOSEG_V2_URL,
  ];
  for (const raw of candidateUrls) {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed.toLowerCase() === 'local') continue;
    try {
      const host = new URL(trimmed).hostname.trim().toLowerCase();
      if (host && !FAIXA_ALLOWED_EXTERNAL_HOSTS.includes(host)) {
        extra.push(host);
      }
    } catch {
      // Ignore invalid env URL
    }
  }
  return extra;
}

export const faixaEgressGovernor = new EgressNoiseGovernor({
  allowedHosts: [...FAIXA_ALLOWED_EXTERNAL_HOSTS, ...resolveConfiguredDynamicHosts()],
  defaultRps: 2,
  defaultBurst: 4,
  maxConcurrentPerHost: 2,
  minJitterMs: 35,
  maxJitterMs: 140,
  defaultTimeoutMs: 8_000,
});

// Fine-grained host policies for Portuguese State OGC/STAC & KVM 4 CPU Ollama inference
faixaEgressGovernor.setHostPolicy('ogcapi.dgterritorio.gov.pt', {
  rps: 2,
  burst: 3,
  maxConcurrent: 2,
  timeoutMs: 4_500,
});
faixaEgressGovernor.setHostPolicy('cdd.dgterritorio.gov.pt', {
  rps: 1.5,
  burst: 2,
  maxConcurrent: 2,
  timeoutMs: 12_000,
});
faixaEgressGovernor.setHostPolicy('ollama.innovaive.com', {
  rps: 1,
  burst: 2,
  maxConcurrent: 2,
  timeoutMs: 42_000,
});

registerGovernedExternalGeoFetch(((input: RequestInfo | URL, init?: RequestInit) => {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const method = (init?.method ?? 'GET').toUpperCase();
  return faixaEgressGovernor.fetch(rawUrl, {
    ...init,
    coalesceGet: method === 'GET',
  });
}) as typeof fetch);

const ollamaEndpoints: LlmEndpointProfile[] = [
  {
    id: 'kvm4-ollama-primary',
    baseUrl: process.env.OLLAMA_BASE_URL?.trim() || 'https://ollama.innovaive.com',
    protocol: 'ollama-native',
    apiKey: process.env.OLLAMA_API_KEY,
    basicAuth: process.env.OLLAMA_BASIC_AUTH,
    allowedModels: [...FAIXA_ALLOWED_OLLAMA_MODELS],
    timeoutMs: 42_000,
    cooldownOnFailureMs: 30_000,
    allowPrivateNetwork: process.env.OLLAMA_ALLOW_PRIVATE_NETWORK === 'true',
  },
];

if (process.env.BIFROST_FALLBACK_URL?.trim() && process.env.BIFROST_VIRTUAL_KEY?.trim()) {
  ollamaEndpoints.push({
    id: 'bifrost-gateway-failover',
    baseUrl: process.env.BIFROST_FALLBACK_URL.trim(),
    protocol: 'openai-compatible',
    apiKey: process.env.BIFROST_VIRTUAL_KEY.trim(),
    allowedModels: ['gemma3:4b', 'qwen3:4b'],
    timeoutMs: 25_000,
    cooldownOnFailureMs: 45_000,
  });
}

export const faixaOllamaPool = new ResilientOllamaPool({
  endpoints: ollamaEndpoints,
  governor: faixaEgressGovernor,
  dailyTokenBudget: Number(process.env.DAILY_LLM_TOKEN_BUDGET || 500_000),
});

/**
 * Portugal Continental + Autonomous Regions (Azores & Madeira) geographic envelope
 * and strict B2C cadastral BBox ceiling (`<= 50 ha` / `500_000 m²`, `[FS-003]`).
 */
export const PT_BOUNDS = {
  minLon: -31.5,
  maxLon: -6.0,
  minLat: 32.2,
  maxLat: 42.3,
} as const;

export const MAX_B2C_PARCEL_AREA_M2 = 500_000; // 50 hectares maximum per B2C request

export interface SafeBboxMetrics {
  bbox: [number, number, number, number];
  approxAreaM2: number;
  widthMeters: number;
  heightMeters: number;
}

export function assertSafeBboxWgs84(bboxRaw: string): SafeBboxMetrics {
  const parts = String(bboxRaw || '')
    .split(',')
    .map((n) => Number(n.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error('BBox inválido. Esperado: minLon,minLat,maxLon,maxLat');
  }
  const [minLon, minLat, maxLon, maxLat] = parts;
  if (minLon >= maxLon || minLat >= maxLat) {
    throw new Error('Coordenadas BBox invertidas ou degeneradas.');
  }
  if (
    minLon < PT_BOUNDS.minLon ||
    maxLon > PT_BOUNDS.maxLon ||
    minLat < PT_BOUNDS.minLat ||
    maxLat > PT_BOUNDS.maxLat
  ) {
    throw new Error('BBox fora do território nacional (Continente e Regiões Autónomas).');
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const widthMeters = (maxLon - minLon) * 111_320 * Math.cos(midLatRad);
  const heightMeters = (maxLat - minLat) * 110_574;
  const approxAreaM2 = widthMeters * heightMeters;

  if (approxAreaM2 > MAX_B2C_PARCEL_AREA_M2) {
    throw new Error(
      `Área pedida (${(approxAreaM2 / 10_000).toFixed(1)} ha) excede o limite de segurança de 50 ha.`
    );
  }

  return {
    bbox: [minLon, minLat, maxLon, maxLat],
    approxAreaM2: Math.round(approxAreaM2),
    widthMeters: Number(widthMeters.toFixed(2)),
    heightMeters: Number(heightMeters.toFixed(2)),
  };
}
