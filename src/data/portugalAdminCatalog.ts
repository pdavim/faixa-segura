import type { LandClass, ParcelRecord } from '../types/domain.ts';
import {
  FULL_PORTUGAL_MUNICIPALITIES,
  PORTUGAL_DISTRICTS,
  findMunicipalityByDico,
  findMunicipalityBySlugOrDico,
  getDistrictsList,
  getMunicipalitiesByDistrict,
  resolveMergedMunicipalityCatalog,
  slugifyMunicipalityName,
} from './municipalityCatalogLite.ts';

const parishesRuntimeDict: Record<string, readonly string[]> = {};
const clientParishesByDicoCache = new Map<string, string[]>();
let fullStaticParishesJsonPromise: Promise<Record<string, readonly string[]> | null> | null = null;
let nodeParishesHydrated = false;

function hydrateNodeParishesFromPublicJsonSync(): void {
  if (nodeParishesHydrated || typeof window !== 'undefined') return;
  nodeParishesHydrated = true;
  try {
    const proc = typeof process !== 'undefined' ? (process as unknown as {
      cwd?: () => string;
      getBuiltinModule?: (id: string) => unknown;
    }) : undefined;
    if (!proc || typeof proc.getBuiltinModule !== 'function' || typeof proc.cwd !== 'function') {
      return;
    }
    const fsMod = proc.getBuiltinModule('fs') as {
      existsSync: (p: string) => boolean;
      readFileSync: (p: string, enc: string) => string;
    } | undefined;
    const pathMod = proc.getBuiltinModule('path') as {
      join: (...parts: string[]) => string;
    } | undefined;
    if (!fsMod || !pathMod) return;
    const jsonPath = pathMod.join(proc.cwd(), 'public', 'data', 'parishes-by-dico.json');
    if (!fsMod.existsSync(jsonPath)) return;
    const parsed = JSON.parse(fsMod.readFileSync(jsonPath, 'utf8')) as Record<
      string,
      readonly string[]
    >;
    for (const [dico, list] of Object.entries(parsed)) {
      if (Array.isArray(list)) {
        parishesRuntimeDict[dico] = list;
        clientParishesByDicoCache.set(dico, [...list]);
      }
    }
  } catch {
    // Browser or sandboxed runtime falls back to async JSON fetch
  }
}

hydrateNodeParishesFromPublicJsonSync();

// In browser, warm the static JSON catalog during idle time without blocking initial JS parse
if (typeof window !== 'undefined' && typeof fetch === 'function') {
  setTimeout(() => {
    if (!fullStaticParishesJsonPromise) {
      fullStaticParishesJsonPromise = fetch('/data/parishes-by-dico.json')
        .then(async (r) => {
          if (!r.ok) return null;
          const json = (await r.json()) as Record<string, readonly string[]>;
          for (const [dico, list] of Object.entries(json)) {
            if (Array.isArray(list)) {
              parishesRuntimeDict[dico] = list;
              if (!clientParishesByDicoCache.has(dico)) {
                clientParishesByDicoCache.set(dico, [...list]);
              }
            }
          }
          return json;
        })
        .catch(() => null);
    }
  }, 50);
}

export const PORTUGAL_PARISHES_BY_DICO: Record<string, readonly string[]> = parishesRuntimeDict;

export {
  FULL_PORTUGAL_MUNICIPALITIES,
  PORTUGAL_DISTRICTS,
  findMunicipalityByDico,
  findMunicipalityBySlugOrDico,
  getDistrictsList,
  getMunicipalitiesByDistrict,
  resolveMergedMunicipalityCatalog,
  slugifyMunicipalityName,
};

export const CUSTOM_USER_INPUT_VALUE = '__USER_INPUT__';

export interface SelectOptionItem {
  value: string;
  label: string;
}

export function getTotalPortugalParishesCount(): number {
  hydrateNodeParishesFromPublicJsonSync();
  return Object.values(PORTUGAL_PARISHES_BY_DICO).reduce((sum, list) => sum + list.length, 0);
}

export function getParishesByMunicipality(params: {
  dico: string;
  municipalityName?: string;
  currentParish?: string;
}): string[] {
  hydrateNodeParishesFromPublicJsonSync();
  const { dico, municipalityName, currentParish } = params;
  const normalizedDico = String(dico ?? '').trim().padStart(4, '0');
  const muni = findMunicipalityByDico(normalizedDico);
  const officialParishes =
    clientParishesByDicoCache.get(normalizedDico) ??
    PORTUGAL_PARISHES_BY_DICO[normalizedDico] ??
    PORTUGAL_PARISHES_BY_DICO[muni.dico] ??
    [(municipalityName ?? muni.name).trim() || muni.name];

  const sorted = Array.from(new Set(officialParishes)).sort((a, b) =>
    a.localeCompare(b, 'pt-PT')
  );

  const trimmedCurrent = (currentParish ?? '').trim();
  if (
    trimmedCurrent &&
    trimmedCurrent !== CUSTOM_USER_INPUT_VALUE &&
    !sorted.includes(trimmedCurrent)
  ) {
    return [trimmedCurrent, ...sorted];
  }
  return sorted;
}

/**
 * Loads parishes by DICO on demand from `/data/parishes-by-dico.json` (cached in memory + Service Worker)
 * or `/api/parishes/:dico` (`FS3-007`, `FS2-008`), with zero bundled `.ts` parish dictionary.
 */
export async function loadParishesByMunicipalityAsync(params: {
  dico: string;
  municipalityName?: string;
  currentParish?: string;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  hydrateNodeParishesFromPublicJsonSync();
  const normalizedDico = String(params.dico ?? '').trim().padStart(4, '0');
  const muni = findMunicipalityByDico(normalizedDico);

  const applyCurrentParish = (list: readonly string[]): string[] => {
    const sorted = Array.from(new Set(list)).sort((a, b) => a.localeCompare(b, 'pt-PT'));
    const trimmedCurrent = (params.currentParish ?? '').trim();
    if (
      trimmedCurrent &&
      trimmedCurrent !== CUSTOM_USER_INPUT_VALUE &&
      !sorted.includes(trimmedCurrent)
    ) {
      return [trimmedCurrent, ...sorted];
    }
    return sorted;
  };

  const cached =
    clientParishesByDicoCache.get(normalizedDico) ??
    PORTUGAL_PARISHES_BY_DICO[normalizedDico] ??
    PORTUGAL_PARISHES_BY_DICO[muni.dico];
  if (cached && cached.length > 0) {
    return applyCurrentParish(cached);
  }

  const customFetch = params.fetchImpl;
  if (typeof window !== 'undefined' || customFetch) {
    // 1. Prefer static JSON asset `/data/parishes-by-dico.json` (cached by Workbox StaleWhileRevalidate SW + memory Map)
    const staticFetcher = customFetch ?? (typeof fetch === 'function' ? fetch : undefined);
    if (staticFetcher) {
      try {
        if (!fullStaticParishesJsonPromise || customFetch) {
          const reqPromise = staticFetcher('/data/parishes-by-dico.json')
            .then((r) => (r.ok ? (r.json() as Promise<Record<string, readonly string[]>>) : null))
            .catch(() => null);
          if (!customFetch) {
            fullStaticParishesJsonPromise = reqPromise;
          }
          const staticCatalog = await reqPromise;
          if (staticCatalog) {
            for (const [k, v] of Object.entries(staticCatalog)) {
              if (Array.isArray(v)) {
                parishesRuntimeDict[k] = v;
                clientParishesByDicoCache.set(k, [...v]);
              }
            }
            const fromStatic = staticCatalog[normalizedDico] ?? staticCatalog[muni.dico];
            if (fromStatic && fromStatic.length > 0) {
              return applyCurrentParish(fromStatic);
            }
          }
        } else {
          const staticCatalog = await fullStaticParishesJsonPromise;
          const fromStatic = staticCatalog?.[normalizedDico] ?? staticCatalog?.[muni.dico];
          if (fromStatic && fromStatic.length > 0) {
            clientParishesByDicoCache.set(normalizedDico, [...fromStatic]);
            return applyCurrentParish(fromStatic);
          }
        }
      } catch {
        // Fall through to canonical API endpoint
      }
    }

    // 2. Fallback to `/api/parishes/:dico` via injected fetchImpl or canonical authFetch
    try {
      const apiFetcher =
        customFetch ??
        (await import('../lib/authenticatedApiClient.ts').then((m) => m.authFetch));
      if (apiFetcher) {
        const apiRes = await apiFetcher(`/api/parishes/${encodeURIComponent(normalizedDico)}`);
        if (apiRes.ok) {
          const json = (await apiRes.json()) as { parishes?: string[] };
          if (Array.isArray(json.parishes) && json.parishes.length > 0) {
            parishesRuntimeDict[normalizedDico] = json.parishes;
            clientParishesByDicoCache.set(normalizedDico, json.parishes);
            return applyCurrentParish(json.parishes);
          }
        }
      }
    } catch {
      // Offline graceful municipality name fallback
    }
  }

  const fallbackParishes = [(params.municipalityName ?? muni.name).trim() || muni.name];
  return applyCurrentParish(fallbackParishes);
}

function buildMunicipalityShortCode(name: string): string {
  const letters = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase();
  return (letters.slice(0, 3) || 'PRT').padEnd(3, 'X');
}

export function buildMatrixArticleOptions(params: {
  landClass: LandClass;
  dico: string;
  municipalityName?: string;
  existingParcels?: ParcelRecord[];
  currentValue?: string;
}): SelectOptionItem[] {
  const { landClass, dico, existingParcels = [], currentValue } = params;

  const existingForMuni = existingParcels
    .filter((p) => p.dico === dico && p.matrixArticle?.trim())
    .map((p) => p.matrixArticle.trim());

  const existingGlobal = existingParcels
    .map((p) => p.matrixArticle?.trim())
    .filter((v): v is string => Boolean(v));

  const classTemplates: string[] =
    landClass === 'AGRICULTURE'
      ? [
          'Rústico — Art.º 204, Secção D (Agrícola / Pomar)',
          'Rústico — Art.º 78, Secção B (Olival / Vinha)',
          'Misto — Art.º 115, Secção C',
          'Rústico — Art.º 142, Secção G',
        ]
      : landClass === 'URBAN_BUILT'
        ? [
            'Urbano — Art.º 1024 (Logradouro / Interface)',
            'Urbano/Rústico — Art.º 311, Secção B',
            'Misto — Art.º 89, Secção C',
            'Urbano — Art.º 518 (Moradia Isolada)',
          ]
        : [
            'Rústico — Art.º 142, Secção G',
            'Rústico — Art.º 204, Secção D',
            'Rústico — Art.º 318, Secção F',
            'Misto — Art.º 89, Secção C',
            'Urbano/Rústico — Art.º 311, Secção B',
          ];

  const generalPossibilities = [
    'Prédio em Herança Indivisa — Matriz Rústica AT',
    'Prédio Omisso na Matriz (Mod. 1 IMI em regularização)',
    'Cadastro Predial Simplificado — Secção Única',
  ];

  const orderedUnique = new Set<string>();
  const trimmedCurrent = (currentValue ?? '').trim();
  if (trimmedCurrent && trimmedCurrent !== CUSTOM_USER_INPUT_VALUE) {
    orderedUnique.add(trimmedCurrent);
  }
  for (const item of existingForMuni) orderedUnique.add(item);
  for (const item of classTemplates) orderedUnique.add(item);
  for (const item of existingGlobal) orderedUnique.add(item);
  for (const item of generalPossibilities) orderedUnique.add(item);

  const options: SelectOptionItem[] = Array.from(orderedUnique).map((val) => ({
    value: val,
    label: val,
  }));

  options.push({
    value: CUSTOM_USER_INPUT_VALUE,
    label: 'Input do utilizador (inserir manualmente)',
  });

  return options;
}

export function buildBupiCodeOptions(params: {
  dico: string;
  municipalityName?: string;
  existingParcels?: ParcelRecord[];
  currentValue?: string;
}): SelectOptionItem[] {
  const { dico, municipalityName, existingParcels = [], currentValue } = params;
  const muni = findMunicipalityByDico(dico);
  const code3 = buildMunicipalityShortCode(municipalityName ?? muni.name);

  const existingForMuni = existingParcels
    .filter((p) => p.dico === dico && p.bupiRggId?.trim())
    .map((p) => p.bupiRggId.trim());

  const municipalityTemplates = [
    `RGG-${dico}01-${code3}`,
    `RGG-${dico}42-${code3}`,
    `RGG-884120-${code3}`,
    `BUPI-${dico}-2026-VALIDADO`,
    `BUPI-${dico}-EM-VALIDACAO`,
    `SINERGIC-DGT-${dico}`,
    `ISENTO-MATRIZ-URBANA-${code3}`,
    'SEM-RGG-PENDENTE',
  ];

  const orderedUnique = new Set<string>();
  const trimmedCurrent = (currentValue ?? '').trim();
  if (trimmedCurrent && trimmedCurrent !== CUSTOM_USER_INPUT_VALUE) {
    orderedUnique.add(trimmedCurrent);
  }
  for (const item of existingForMuni) orderedUnique.add(item);
  for (const item of municipalityTemplates) orderedUnique.add(item);

  const options: SelectOptionItem[] = Array.from(orderedUnique).map((val) => ({
    value: val,
    label: val,
  }));

  options.push({
    value: CUSTOM_USER_INPUT_VALUE,
    label: 'Input do utilizador (inserir manualmente)',
  });

  return options;
}

export function resolveDropdownOrCustomValue(params: {
  selectedOption: string;
  customInput: string;
  fallbackValue: string;
}): string {
  if (params.selectedOption === CUSTOM_USER_INPUT_VALUE) {
    const trimmed = params.customInput.trim();
    return trimmed || params.fallbackValue;
  }
  return params.selectedOption.trim() || params.fallbackValue;
}
