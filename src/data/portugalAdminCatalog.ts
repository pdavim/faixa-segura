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
import { PORTUGAL_PARISHES_BY_DICO } from './portugalParishesByDico.ts';

export {
  FULL_PORTUGAL_MUNICIPALITIES,
  PORTUGAL_DISTRICTS,
  PORTUGAL_PARISHES_BY_DICO,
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

const clientParishesByDicoCache = new Map<string, string[]>();
let fullStaticParishesJsonPromise: Promise<Record<string, readonly string[]> | null> | null = null;

export function getTotalPortugalParishesCount(): number {
  return Object.values(PORTUGAL_PARISHES_BY_DICO).reduce((sum, list) => sum + list.length, 0);
}

export function getParishesByMunicipality(params: {
  dico: string;
  municipalityName?: string;
  currentParish?: string;
}): string[] {
  const { dico, municipalityName, currentParish } = params;
  const normalizedDico = String(dico ?? '').trim().padStart(4, '0');
  const muni = findMunicipalityByDico(normalizedDico);
  const officialParishes =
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
 * Loads parishes by DICO on demand from `/api/parishes/:dico` or static `/data/parishes-by-dico.json`
 * with an in-memory `Map` cache (`FS2-008`), falling back to dynamic chunk import offline.
 */
export async function loadParishesByMunicipalityAsync(params: {
  dico: string;
  municipalityName?: string;
  currentParish?: string;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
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

  const cached = clientParishesByDicoCache.get(normalizedDico);
  if (cached && cached.length > 0) {
    return applyCurrentParish(cached);
  }

  const fetchFn = params.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (fetchFn && typeof window !== 'undefined') {
    try {
      const apiRes = await fetchFn(`/api/parishes/${encodeURIComponent(normalizedDico)}`);
      if (apiRes.ok) {
        const json = (await apiRes.json()) as { parishes?: string[] };
        if (Array.isArray(json.parishes) && json.parishes.length > 0) {
          clientParishesByDicoCache.set(normalizedDico, json.parishes);
          return applyCurrentParish(json.parishes);
        }
      }
    } catch {
      // Fall through to static `/data/parishes-by-dico.json`
    }

    try {
      if (!fullStaticParishesJsonPromise) {
        fullStaticParishesJsonPromise = fetchFn('/data/parishes-by-dico.json')
          .then((r) => (r.ok ? (r.json() as Promise<Record<string, readonly string[]>>) : null))
          .catch(() => null);
      }
      const staticCatalog = await fullStaticParishesJsonPromise;
      const fromStatic = staticCatalog?.[normalizedDico] ?? staticCatalog?.[muni.dico];
      if (fromStatic && fromStatic.length > 0) {
        const copy = [...fromStatic];
        clientParishesByDicoCache.set(normalizedDico, copy);
        return applyCurrentParish(copy);
      }
    } catch {
      // Fall through to bundled dynamic fallback
    }
  }

  const mod = await import('./portugalParishesByDico.ts');
  const officialParishes =
    mod.PORTUGAL_PARISHES_BY_DICO[normalizedDico] ??
    mod.PORTUGAL_PARISHES_BY_DICO[muni.dico] ??
    [(params.municipalityName ?? muni.name).trim() || muni.name];
  clientParishesByDicoCache.set(normalizedDico, [...officialParishes]);
  return applyCurrentParish(officialParishes);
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
