import type {
  LatLon,
  ParcelRecord,
  TractorOperatorTreeDirective,
  TractorOperatorWorkLinkRecord,
} from '../types/domain.ts';
import { haversineDistanceKm } from './spatialEngine.ts';

/**
 * Sprint 5 — FS3-050: Offline "Equipa de Sapadores / Operador de Trator" 48-Hour Accountless Work Link
 *
 * Security & RGPD Privacy-by-Design invariants:
 * - Token links expire strictly after 48 hours (`TRACTOR_LINK_TTL_MS = 48 * 3600 * 1000`).
 * - Sanitized briefing NEVER includes owner NIF, owner email, owner phone, or tax matrix identifiers.
 * - Exposes ONLY operational field polygons (`50m`/`100m` boundary, building footprint),
 *   red prune/thin tree markers, and blue `"PROIBIDO CORTAR"` shields for protected Quercus & Holly.
 * - Supports offline IndexedDB / localStorage caching and offline completion queue when there is zero 4G in the woods.
 */

export const TRACTOR_LINK_TTL_HOURS = 48;
export const TRACTOR_LINK_TTL_MS = TRACTOR_LINK_TTL_HOURS * 60 * 60 * 1000;

export const LS_KEY_TRACTOR_OFFLINE_BRIEFINGS = 'faixasegura_tractor_briefings_v1';
export const LS_KEY_TRACTOR_PENDING_COMPLETIONS = 'faixasegura_tractor_pending_completions_v1';

export interface SimpleTractorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getBrowserStorage(): SimpleTractorStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in private/sandboxed contexts
  }
  return null;
}

export function buildTractorTreeDirectivesFromParcel(
  parcel: ParcelRecord
): TractorOperatorTreeDirective[] {
  const directives: TractorOperatorTreeDirective[] = [];
  const crowns = parcel.cvAnalysis?.crowns ?? [];

  for (const crown of crowns) {
    const isProtected =
      crown.humanOverride === 'PROTECTED_QUERCUS' ||
      (crown.speciesGroup === 'BROADLEAF_QUERCUS' && Boolean(parcel.hasProtectedOaks)) ||
      /sobreir|azinheir|azevinh|quercus|ilex/i.test(crown.violationRulePt || '');

    if (isProtected) {
      directives.push({
        id: `dir-prot-${crown.id}`,
        lat: crown.centerWgs84.lat,
        lon: crown.centerWgs84.lon,
        action: 'PROTECTED_DO_NOT_CUT_BLUE',
        labelPt: 'PROIBIDO CORTAR — Espécie Protegida (Sobreiro / Azinheira / Azevinho)',
        detailPt:
          'Escudo Azul ICNF (DL n.º 169/2001 e DL n.º 423/89): proibido abater, ferir casca/cortiça ou passar grade pesada sobre raízes. Limpar apenas mato rasteiro à volta.',
      });
    } else if (
      crown.violationRulePt ||
      (crown.nearestCrownGapM ?? crown.nearestCrownDistanceM) < 4 ||
      crown.distanceToBuildingWallM < 5
    ) {
      const reqSpacing = crown.speciesGroup === 'RESINOUS_EUCALYPT' ? 10 : 4;
      directives.push({
        id: `dir-cut-${crown.id}`,
        lat: crown.centerWgs84.lat,
        lon: crown.centerWgs84.lon,
        action: 'THIN_OR_PRUNE_RED',
        labelPt:
          crown.distanceToBuildingWallM < 5
            ? 'CORTAR / DESRAMAR — Copa < 5 m do telhado'
            : `DESBASTAR / DESRAMAR ATÉ 4 m — Afastamento ${reqSpacing} m`,
        detailPt:
          crown.violationRulePt ||
          `Garantir ${reqSpacing} m entre copas e desramação nos primeiros 4 m acima do solo (Anexo I Despacho n.º 675/2026).`,
      });
    }
  }

  // Ensure explicit protected shield when parcel has protected oaks/holly flagged even before CV run
  if (
    parcel.hasProtectedOaks &&
    !directives.some((d) => d.action === 'PROTECTED_DO_NOT_CUT_BLUE')
  ) {
    const c = parcel.spatial.centroidWgs84;
    directives.push({
      id: `dir-prot-parcel-${parcel.id}`,
      lat: Number((c.lat + 0.00012).toFixed(6)),
      lon: Number((c.lon - 0.00014).toFixed(6)),
      action: 'PROTECTED_DO_NOT_CUT_BLUE',
      labelPt: 'PROIBIDO CORTAR — Sobreiros / Azinheiras / Azevinhos na Parcela',
      detailPt:
        parcel.protectedOakNotes ||
        'Exemplares protegidos pelo ICNF: interdito o abate ou mutilação. Roçar apenas estrato arbustivo seco envolvente.',
    });
  }

  // Ensure at least one clear perimeter thinning marker if CV crowns list is empty
  if (!directives.some((d) => d.action === 'THIN_OR_PRUNE_RED')) {
    const v0 = parcel.vertices[0] ?? parcel.spatial.centroidWgs84;
    directives.push({
      id: `dir-cut-perim-${parcel.id}`,
      lat: Number(((v0.lat + parcel.spatial.centroidWgs84.lat) / 2).toFixed(6)),
      lon: Number(((v0.lon + parcel.spatial.centroidWgs84.lon) / 2).toFixed(6)),
      action: 'THIN_OR_PRUNE_RED',
      labelPt: 'ROÇAR MATO (<= 20 cm) E DESRAMAR ATÉ 4 m',
      detailPt:
        'Faixa de Gestão de Combustível: controlar mato rasteiro e afastar copas de pinheiro/eucalipto >= 10 m (folhosas >= 4 m).',
    });
  }

  return directives;
}

export function buildSanitizedTractorOperatorRecord(params: {
  tokenId: string;
  signedToken: string;
  parcel: ParcelRecord;
  appBaseUrl: string;
  quoteId?: string;
  operatorLabelPt?: string;
  nowMs?: number;
}): TractorOperatorWorkLinkRecord {
  const now = params.nowMs ?? Date.now();
  const createdAtIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + TRACTOR_LINK_TTL_MS).toISOString();
  const outerRadius: 50 | 100 =
    params.parcel.spatial.decompositionMeta?.outerBufferRadiusM === 100 ? 100 : 50;

  const sharePath = `/obra/${encodeURIComponent(params.signedToken)}`;
  const fullUrl = `${params.appBaseUrl.replace(/\/$/, '')}${sharePath}`;
  const operatorLabelPt =
    params.operatorLabelPt?.trim() || 'Equipa de Sapadores / Operador de Trator';

  const whatsappMsg =
    ` Guia de Obra no Mato (${params.parcel.parish}, ${params.parcel.municipality}) — válido 48h sem login:\n` +
    `• Limite da faixa ${outerRadius} m + árvores a desramar (vermelho) + espécies protegidas PROIBIDO CORTAR (azul)\n` +
    `• Funciona sem rede após abrir: ${fullUrl}`;

  const safetyNotesPt: string[] = [
    `Faixa obrigatória de ${outerRadius} m: manter faixa 0–2 m junto a paredes 100% limpa/inerte e mato <= 20 cm.`,
    'Escudos Azuis = PROIBIDO CORTAR: Sobreiro, Azinheira (DL n.º 169/2001) e Azevinho espontâneo (DL n.º 423/89).',
    'Usar dispositivo retenção de faúlhas (tapa-chispas) e manter extintor/mochila de água operacional junto à máquina.',
  ];
  if (params.parcel.hasEredesLine) {
    safetyNotesPt.push(
      'Atenção Linha Elétrica Aérea E-REDES: manter distância de segurança da lança/trator aos condutores.'
    );
  }

  return {
    tokenId: params.tokenId,
    signedToken: params.signedToken,
    sharePath,
    whatsappShareUrl: `https://wa.me/?text=${encodeURIComponent(whatsappMsg.trim())}`,
    parcelId: params.parcel.id,
    parcelLabel: params.parcel.label,
    municipality: params.parcel.municipality,
    parish: params.parcel.parish,
    dicofre: params.parcel.dicofre,
    quoteId: params.quoteId,
    operatorLabelPt,
    createdAtIso,
    expiresAtIso,
    status: 'ACTIVE',
    mandatoryCleanAreaM2: Math.round(params.parcel.spatial.mandatoryCleanAreaM2),
    avgSlopePct: params.parcel.avgSlopePct,
    outerBufferRadiusM: outerRadius,
    boundaryPolygonWgs84: params.parcel.vertices,
    fgcOuterRingWgs84:
      (params.parcel.spatial.polygons?.zone3Extended?.length ?? 0) >= 3
        ? params.parcel.spatial.polygons!.zone3Extended
        : params.parcel.vertices,
    buildingFootprintWgs84: params.parcel.spatial.polygons?.buildingFootprint ?? [],
    treeDirectives: buildTractorTreeDirectivesFromParcel(params.parcel),
    safetyNotesPt,
    completionPhotos: [],
  };
}

export function isTractorOperatorLinkExpired(
  record: Pick<TractorOperatorWorkLinkRecord, 'expiresAtIso' | 'status'>,
  nowMs = Date.now()
): boolean {
  if (record.status === 'EXPIRED') return true;
  const expMs = Date.parse(record.expiresAtIso);
  if (!Number.isFinite(expMs)) return true;
  return nowMs > expMs;
}

export function evaluateOperatorGpsProximityToBoundary(params: {
  operatorPosition: LatLon;
  boundaryPolygonWgs84: LatLon[];
  treeDirectives: TractorOperatorTreeDirective[];
}): {
  nearestBoundaryMeter: number;
  nearestProtectedTreeMeter: number | null;
  protectedTreeWarningPt: string | null;
} {
  let minBoundaryKm = Infinity;
  for (const v of params.boundaryPolygonWgs84) {
    const dKm = haversineDistanceKm(params.operatorPosition, v);
    if (dKm < minBoundaryKm) minBoundaryKm = dKm;
  }

  let minProtectedKm = Infinity;
  for (const t of params.treeDirectives) {
    if (t.action !== 'PROTECTED_DO_NOT_CUT_BLUE') continue;
    const dKm = haversineDistanceKm(params.operatorPosition, { lat: t.lat, lon: t.lon });
    if (dKm < minProtectedKm) minProtectedKm = dKm;
  }

  const nearestBoundaryMeter = Number.isFinite(minBoundaryKm)
    ? Math.round(minBoundaryKm * 1000)
    : 0;
  const nearestProtectedTreeMeter = Number.isFinite(minProtectedKm)
    ? Math.round(minProtectedKm * 1000)
    : null;

  const protectedTreeWarningPt =
    nearestProtectedTreeMeter !== null && nearestProtectedTreeMeter <= 12
      ? `ATENÇÃO OPERADOR: Árvore Protegida a ${nearestProtectedTreeMeter} m — PROIBIDO CORTAR OU FERIR RAÍZES!`
      : null;

  return {
    nearestBoundaryMeter,
    nearestProtectedTreeMeter,
    protectedTreeWarningPt,
  };
}

export function saveTractorBriefingOffline(
  record: TractorOperatorWorkLinkRecord,
  storage: SimpleTractorStorage | null = getBrowserStorage()
): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(LS_KEY_TRACTOR_OFFLINE_BRIEFINGS);
    const map: Record<string, TractorOperatorWorkLinkRecord> = raw ? JSON.parse(raw) : {};
    map[record.signedToken] = record;
    storage.setItem(LS_KEY_TRACTOR_OFFLINE_BRIEFINGS, JSON.stringify(map));
  } catch {
    // Ignore quota errors
  }
}

export function loadTractorBriefingOffline(
  signedToken: string,
  storage: SimpleTractorStorage | null = getBrowserStorage()
): TractorOperatorWorkLinkRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LS_KEY_TRACTOR_OFFLINE_BRIEFINGS);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, TractorOperatorWorkLinkRecord>;
    return map[signedToken] ?? null;
  } catch {
    return null;
  }
}

export interface QueuedTractorCompletionPayload {
  signedToken: string;
  lat: number;
  lon: number;
  azimuthDeg: number;
  notesPt: string;
  imageDataUrl?: string;
  queuedAtIso: string;
}

export function enqueueOfflineTractorCompletion(
  payload: QueuedTractorCompletionPayload,
  storage: SimpleTractorStorage | null = getBrowserStorage()
): QueuedTractorCompletionPayload[] {
  if (!storage) return [payload];
  try {
    const raw = storage.getItem(LS_KEY_TRACTOR_PENDING_COMPLETIONS);
    const list: QueuedTractorCompletionPayload[] = raw ? JSON.parse(raw) : [];
    const updated = [...list, payload].slice(-20);
    storage.setItem(LS_KEY_TRACTOR_PENDING_COMPLETIONS, JSON.stringify(updated));
    return updated;
  } catch {
    return [payload];
  }
}

export function drainOfflineTractorCompletions(
  storage: SimpleTractorStorage | null = getBrowserStorage()
): QueuedTractorCompletionPayload[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(LS_KEY_TRACTOR_PENDING_COMPLETIONS);
    if (!raw) return [];
    const list = JSON.parse(raw) as QueuedTractorCompletionPayload[];
    storage.setItem(LS_KEY_TRACTOR_PENDING_COMPLETIONS, '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
