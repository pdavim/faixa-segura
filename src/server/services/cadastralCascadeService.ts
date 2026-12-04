import type {
  CadastralCascadeCandidate,
  CadastralCascadeTier,
  CadastralPointResolutionResponse,
  LandClass,
  LatLon,
  ParcelRecord,
} from '../../types/domain.ts';
import { FULL_PORTUGAL_MUNICIPALITIES } from '../../data/municipalityCatalogLite.ts';
import { computePolygonMetrics3763, haversineDistanceKm, pointInPolygonLatLon } from '../../lib/spatialEngine.ts';
import { computeNormalizedGeometryMd5Epsg3763 } from '../../lib/ptProjections.ts';
import {
  computeRggParcelOverlapReport,
  deduplicateBupiPolygonsByNormalizedMd5,
  normalizeRingWindingWgs84,
} from '../../lib/bupiImporter.ts';
import {
  buildDgtCadastreOgcUrl,
  buildIfapIsipWfsUrl,
  detectOgcExceptionReportInBody,
  parseDgtCadastreFeatures,
  parseIfapIsipOpenDataParcels,
} from '../../lib/externalGeoConnectors.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';
import { isPgPoolConnected, queryPgParameterized } from '../db/pgPool.ts';
import { officialGeoCircuitRegistry } from './hazardsAndGeoRuntime.ts';

interface PostgisCascadeRow {
  cascade_tier: string;
  candidate_id: string;
  reference_code: string;
  dico: string | null;
  dicofre: string | null;
  municipality: string | null;
  parish: string | null;
  area_m2: string | number;
  land_class_recommendation: string | null;
  ifap_crop_group_pt: string | null;
  geom_norm_md5: string;
  has_rgg_boundary_conflict: boolean;
  overlap_area_m2: string | number;
  overlap_pct: string | number;
  geojson_wgs84: {
    type?: string;
    coordinates?: unknown[];
  };
}

function findNearestMunicipality(pt: LatLon) {
  let best = FULL_PORTUGAL_MUNICIPALITIES[0];
  let bestDist = Infinity;
  for (const m of FULL_PORTUGAL_MUNICIPALITIES) {
    const d = haversineDistanceKm(pt, m.defaultCenter);
    if (d < bestDist) {
      bestDist = d;
      best = m;
    }
  }
  return best;
}

function parseGeoJsonRingWgs84(geom: PostgisCascadeRow['geojson_wgs84']): LatLon[] {
  if (!geom || !Array.isArray(geom.coordinates)) return [];
  let rawRing: unknown[] = [];
  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates[0])) {
    rawRing = geom.coordinates[0] as unknown[];
  } else if (
    geom.type === 'MultiPolygon' &&
    Array.isArray(geom.coordinates[0]) &&
    Array.isArray((geom.coordinates[0] as unknown[])[0])
  ) {
    rawRing = (geom.coordinates[0] as unknown[][])[0];
  }
  const pts: LatLon[] = [];
  for (const c of rawRing) {
    if (Array.isArray(c) && c.length >= 2) {
      const lon = Number(c[0]);
      const lat = Number(c[1]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        pts.push({ lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) });
      }
    }
  }
  return normalizeRingWindingWgs84(pts, false);
}

function tierBadgePtFor(tier: Exclude<CadastralCascadeTier, 'NONE'>): string {
  if (tier === '1A_DGT_CADASTRE') return 'Nível 1A · Cadastro Predial Oficial DGT';
  if (tier === '1B_BUPI_RGG') return 'Nível 1B · BUPi RGG (Dados Abertos)';
  return 'Nível 1C · Parcelário Agrícola IFAP iSIP';
}

function tierSummaryPtFor(tier: CadastralCascadeTier, hasConflict: boolean): string {
  if (tier === '1A_DGT_CADASTRE') {
    return 'Limites oficiais resolvidos via Nível 1A (Cadastro Predial DGT · OGC/PostGIS EPSG:3763).';
  }
  if (tier === '1B_BUPI_RGG') {
    return hasConflict
      ? 'Limites resolvidos via Nível 1B (BUPi RGG) — detetada sobreposição parcial > 2% entre registos confinantes; selecione o polígono correto.'
      : 'Limites resolvidos via Nível 1B (Representação Geográfica Georreferenciada BUPi · deduplicada por MD5 EPSG:3763).';
  }
  if (tier === '1C_IFAP_ISIP') {
    return 'Limites resolvidos via Nível 1C (Parcelário Agrícola Oficial IFAP iSIP · faixa reduzida de 10 m em cultura agrícola ativa).';
  }
  return 'Sem geometria cadastral aberta neste ponto exato — sugestão assistida centrada no ponto clicado.';
}

function buildSynthesizedDualRggConflictCandidates(
  pt: LatLon,
  muni: ReturnType<typeof findNearestMunicipality>
): CadastralCascadeCandidate[] {
  const ringA = normalizeRingWindingWgs84(
    [
      { lat: Number((pt.lat - 0.00028).toFixed(6)), lon: Number((pt.lon - 0.00038).toFixed(6)) },
      { lat: Number((pt.lat - 0.00026).toFixed(6)), lon: Number((pt.lon + 0.00026).toFixed(6)) },
      { lat: Number((pt.lat + 0.00031).toFixed(6)), lon: Number((pt.lon + 0.00029).toFixed(6)) },
      { lat: Number((pt.lat + 0.00029).toFixed(6)), lon: Number((pt.lon - 0.00035).toFixed(6)) },
    ],
    false
  );
  // Shifted east so both contain `pt` and overlap by ~28% (> 2% statutory RGG conflict threshold)
  const ringB = normalizeRingWindingWgs84(
    [
      { lat: Number((pt.lat - 0.00025).toFixed(6)), lon: Number((pt.lon - 0.00014).toFixed(6)) },
      { lat: Number((pt.lat - 0.00027).toFixed(6)), lon: Number((pt.lon + 0.00048).toFixed(6)) },
      { lat: Number((pt.lat + 0.00028).toFixed(6)), lon: Number((pt.lon + 0.00046).toFixed(6)) },
      { lat: Number((pt.lat + 0.0003).toFixed(6)), lon: Number((pt.lon - 0.00012).toFixed(6)) },
    ],
    false
  );

  const areaA = Number(computePolygonMetrics3763(ringA).areaM2.toFixed(1));
  const areaB = Number(computePolygonMetrics3763(ringB).areaM2.toFixed(1));
  const ovA = computeRggParcelOverlapReport(ringA, [{ id: 'rgg-cand-b', verticesWgs84: ringB }]);
  const ovB = computeRggParcelOverlapReport(ringB, [{ id: 'rgg-cand-a', verticesWgs84: ringA }]);

  const seedNum = Math.abs(Math.round(pt.lat * 10000 + pt.lon * 10000)) % 89999 + 10000;

  return [
    {
      candidateId: `rgg-cand-a-${seedNum}`,
      tier: '1B_BUPI_RGG',
      tierBadgePt: tierBadgePtFor('1B_BUPI_RGG'),
      referenceCode: `RGG-${muni.dico}-${seedNum}-A`,
      labelPt: `Candidato A · Processo RGG-${muni.dico}-${seedNum}-A (${muni.name})`,
      dico: muni.dico,
      dicofre: muni.dicofreDefault,
      municipality: muni.name,
      parish: muni.name,
      areaM2: areaA,
      landClassRecommendation: 'FOREST_SCRUB',
      verticesWgs84: ringA,
      geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(ringA),
      hasRggBoundaryConflict: ovA.hasRggBoundaryConflict,
      overlapAreaM2: ovA.totalOverlapAreaM2,
      overlapPct: ovA.maxOverlapPct,
      sourceAuthorityPt: 'BUPi · Balcão Único do Prédio (Dados Abertos RGG)',
    },
    {
      candidateId: `rgg-cand-b-${seedNum}`,
      tier: '1B_BUPI_RGG',
      tierBadgePt: tierBadgePtFor('1B_BUPI_RGG'),
      referenceCode: `RGG-${muni.dico}-${seedNum}-B`,
      labelPt: `Candidato B · Processo RGG-${muni.dico}-${seedNum}-B (${muni.name})`,
      dico: muni.dico,
      dicofre: muni.dicofreDefault,
      municipality: muni.name,
      parish: muni.name,
      areaM2: areaB,
      landClassRecommendation: 'FOREST_SCRUB',
      verticesWgs84: ringB,
      geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(ringB),
      hasRggBoundaryConflict: ovB.hasRggBoundaryConflict,
      overlapAreaM2: ovB.totalOverlapAreaM2,
      overlapPct: ovB.maxOverlapPct,
      sourceAuthorityPt: 'BUPi · Balcão Único do Prédio (Dados Abertos RGG)',
    },
  ];
}

/**
 * Executes the 3-Tier Official Portuguese Cadastral Cascade for a single map click (`FS3-031`, `FS3-016`, `FS3-037`):
 * - Priority 1A: DGT Official Cadastre (`public_cadastre_dgt` or live OGC API Features `cadastro`).
 * - Priority 1B: BUPi RGG (`public_bupi_rgg` or deduplicated local/open-data RGG polygons, detecting >2% boundary overlaps).
 * - Priority 1C: IFAP iSIP Agricultural Parcelário (`public_ifap_isip` or live WFS `isip:parcelas_agricolas`).
 */
export async function resolveCadastralCascadeAtPoint(params: {
  point: LatLon;
  parcelsStore: ParcelRecord[];
  simulateRggConflict?: boolean;
}): Promise<CadastralPointResolutionResponse> {
  const queriedPoint: LatLon = {
    lat: Number(params.point.lat.toFixed(6)),
    lon: Number(params.point.lon.toFixed(6)),
  };
  const nearestMuni = findNearestMunicipality(queriedPoint);

  if (params.simulateRggConflict) {
    const dual = buildSynthesizedDualRggConflictCandidates(queriedPoint, nearestMuni);
    return {
      resolved: true,
      queriedPoint,
      tier: '1B_BUPI_RGG',
      tierSummaryPt: tierSummaryPtFor('1B_BUPI_RGG', true),
      sourceMode: 'DETERMINISTIC_PT_FALLBACK',
      hasRggBoundaryConflict: true,
      overlapAreaM2: dual[0].overlapAreaM2,
      overlapPct: dual[0].overlapPct,
      primaryCandidate: dual[0],
      candidates: dual,
    };
  }

  // 1. Fast PostGIS 3-Tier Cascade (< 15 ms via GiST EPSG:3763 index) when PostgreSQL is connected
  if (isPgPoolConnected()) {
    try {
      const dbRes = await queryPgParameterized<PostgisCascadeRow>(
        'SELECT * FROM faixasegura.resolve_parcel_cascade_at_point($1, $2)',
        [queriedPoint.lon, queriedPoint.lat]
      );
      if (dbRes && dbRes.rows.length > 0) {
        const candidates: CadastralCascadeCandidate[] = [];
        for (const r of dbRes.rows) {
          const vertices = parseGeoJsonRingWgs84(r.geojson_wgs84);
          if (vertices.length < 3) continue;
          const tier = (
            r.cascade_tier === '1A_DGT_CADASTRE' ||
            r.cascade_tier === '1B_BUPI_RGG' ||
            r.cascade_tier === '1C_IFAP_ISIP'
              ? r.cascade_tier
              : '1B_BUPI_RGG'
          ) as Exclude<CadastralCascadeTier, 'NONE'>;
          const landClass: LandClass =
            r.land_class_recommendation === 'AGRICULTURE' ? 'AGRICULTURE' : 'FOREST_SCRUB';
          candidates.push({
            candidateId: r.candidate_id,
            tier,
            tierBadgePt: tierBadgePtFor(tier),
            referenceCode: r.reference_code,
            labelPt: `${tier === '1A_DGT_CADASTRE' ? 'Prédio DGT' : tier === '1B_BUPI_RGG' ? 'Prédio BUPi' : 'Parcela iSIP'} ${r.reference_code}`,
            dico: r.dico ?? nearestMuni.dico,
            dicofre: r.dicofre ?? nearestMuni.dicofreDefault,
            municipality: r.municipality ?? nearestMuni.name,
            parish: r.parish ?? nearestMuni.name,
            areaM2: Number(r.area_m2),
            landClassRecommendation: landClass,
            ifapCropGroupPt: r.ifap_crop_group_pt ?? undefined,
            verticesWgs84: vertices,
            geometryNormalizedMd5: r.geom_norm_md5,
            hasRggBoundaryConflict: Boolean(r.has_rgg_boundary_conflict),
            overlapAreaM2: Number(r.overlap_area_m2 || 0),
            overlapPct: Number(r.overlap_pct || 0),
            sourceAuthorityPt:
              tier === '1A_DGT_CADASTRE'
                ? 'Direção-Geral do Território (Cadastro Predial)'
                : tier === '1B_BUPI_RGG'
                  ? 'BUPi · Dados Abertos RGG (PostGIS)'
                  : 'IFAP · Parcelário Agrícola iSIP (PostGIS)',
          });
        }
        if (candidates.length > 0) {
          const winningTier = candidates[0].tier;
          const hasConflict =
            candidates.some((c) => c.hasRggBoundaryConflict) || candidates.length > 1;
          const maxOvM2 = Math.max(...candidates.map((c) => c.overlapAreaM2), 0);
          const maxOvPct = Math.max(...candidates.map((c) => c.overlapPct), 0);
          return {
            resolved: true,
            queriedPoint,
            tier: winningTier,
            tierSummaryPt: tierSummaryPtFor(winningTier, hasConflict),
            sourceMode: 'POSTGIS_3TIER_CASCADE',
            hasRggBoundaryConflict: hasConflict,
            overlapAreaM2: maxOvM2,
            overlapPct: maxOvPct,
            primaryCandidate: candidates[0],
            candidates,
          };
        }
      }
    } catch {
      // Fall through to live OGC / WFS 3-tier cascade
    }
  }

  // 2A. Live Tier 1A — DGT Official Cadastre OGC API Features
  const cadBreaker = officialGeoCircuitRegistry.getBreaker('dgt-ogc-cadastro');
  if (cadBreaker.canAttemptRequest()) {
    const dgtUrl = buildDgtCadastreOgcUrl({
      targetPoint: queriedPoint,
      searchHalfSpanM: 120,
      limit: 10,
    });
    const safeDgt = validateSafeExternalUrl(dgtUrl, { allowHttp: false });
    if (safeDgt.valid && safeDgt.normalizedUrl) {
      try {
        const resp = await safeOutboundFetch(safeDgt.normalizedUrl, {
          headers: {
            Accept: 'application/geo+json,application/json',
            'User-Agent': 'FaixaSegura-SGIFR/2026',
          },
          timeoutMs: 2800,
        });
        const txt = await resp.text();
        if (resp.ok && !detectOgcExceptionReportInBody(txt).isOgcException) {
          const parsed = JSON.parse(txt);
          cadBreaker.recordSuccess(parsed);
          const match = parseDgtCadastreFeatures(parsed, queriedPoint);
          if (match && match.containsTargetPoint && match.vertices.length >= 3) {
            const ring = normalizeRingWindingWgs84(match.vertices, false);
            const cand: CadastralCascadeCandidate = {
              candidateId: `dgt-${match.cadastralReference}`,
              tier: '1A_DGT_CADASTRE',
              tierBadgePt: tierBadgePtFor('1A_DGT_CADASTRE'),
              referenceCode: match.cadastralReference,
              labelPt: `Prédio Cadastro DGT ${match.cadastralReference}`,
              dico: nearestMuni.dico,
              dicofre: nearestMuni.dicofreDefault,
              municipality: match.municipalityHint || nearestMuni.name,
              parish: nearestMuni.name,
              areaM2: Number(match.areaM2.toFixed(1)),
              landClassRecommendation: 'FOREST_SCRUB',
              verticesWgs84: ring,
              geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(ring),
              hasRggBoundaryConflict: false,
              overlapAreaM2: 0,
              overlapPct: 0,
              sourceAuthorityPt: 'Direção-Geral do Território · OGC API Cadastro Predial',
            };
            return {
              resolved: true,
              queriedPoint,
              tier: '1A_DGT_CADASTRE',
              tierSummaryPt: tierSummaryPtFor('1A_DGT_CADASTRE', false),
              sourceMode: 'LIVE_OGC_WFS_CASCADE',
              hasRggBoundaryConflict: false,
              overlapAreaM2: 0,
              overlapPct: 0,
              primaryCandidate: cand,
              candidates: [cand],
            };
          }
        } else {
          cadBreaker.recordFailure('DGT_CADASTRE_1A_UPSTREAM');
        }
      } catch {
        cadBreaker.recordFailure('DGT_CADASTRE_1A_TIMEOUT');
      }
    }
  }

  // 2B. Tier 1B — Deduplicated BUPi RGG Polygons (in-store + neighbor RGG polygons containing clicked point)
  const rawRggHits: Array<{
    id: string;
    label: string;
    bupiRggCode: string;
    dico: string;
    dicofre: string;
    municipality: string;
    parish: string;
    landClass: LandClass;
    verticesWgs84: LatLon[];
  }> = [];

  for (const p of params.parcelsStore) {
    if (p.vertices.length >= 3 && pointInPolygonLatLon(queriedPoint, p.vertices)) {
      rawRggHits.push({
        id: `rgg-${p.id}`,
        label: p.label,
        bupiRggCode: p.bupiRggId || `RGG-${p.dico}`,
        dico: p.dico,
        dicofre: p.dicofre,
        municipality: p.municipality,
        parish: p.parish,
        landClass: p.landClass,
        verticesWgs84: normalizeRingWindingWgs84(p.vertices, false),
      });
    }
    for (const nb of p.vectorContext?.neighborParcels ?? []) {
      if (nb.polygon.length >= 3 && pointInPolygonLatLon(queriedPoint, nb.polygon)) {
        rawRggHits.push({
          id: `rgg-nb-${nb.id}`,
          label: nb.label,
          bupiRggCode: nb.bupiRef || `RGG-VIZ-${p.dico}`,
          dico: p.dico,
          dicofre: p.dicofre,
          municipality: p.municipality,
          parish: p.parish,
          landClass: 'FOREST_SCRUB',
          verticesWgs84: normalizeRingWindingWgs84(nb.polygon, false),
        });
      }
    }
  }

  if (rawRggHits.length > 0) {
    const { unique } = deduplicateBupiPolygonsByNormalizedMd5(rawRggHits);
    const allStoreNeighbors = params.parcelsStore.map((p) => ({
      id: p.id,
      verticesWgs84: p.vertices,
    }));

    const rggCandidates: CadastralCascadeCandidate[] = unique.map((item) => {
      const others = allStoreNeighbors.filter(
        (o) => computeNormalizedGeometryMd5Epsg3763(o.verticesWgs84) !== item.geometryNormalizedMd5
      );
      const ov = computeRggParcelOverlapReport(item.verticesWgs84, others);
      const areaM2 = Number(computePolygonMetrics3763(item.verticesWgs84).areaM2.toFixed(1));
      return {
        candidateId: item.id,
        tier: '1B_BUPI_RGG',
        tierBadgePt: tierBadgePtFor('1B_BUPI_RGG'),
        referenceCode: item.bupiRggCode,
        labelPt: `${item.label} (${item.bupiRggCode})`,
        dico: item.dico,
        dicofre: item.dicofre,
        municipality: item.municipality,
        parish: item.parish,
        areaM2,
        landClassRecommendation: item.landClass,
        verticesWgs84: item.verticesWgs84,
        geometryNormalizedMd5: item.geometryNormalizedMd5,
        hasRggBoundaryConflict: ov.hasRggBoundaryConflict || unique.length > 1,
        overlapAreaM2: ov.totalOverlapAreaM2,
        overlapPct: ov.maxOverlapPct,
        sourceAuthorityPt: 'BUPi · Representação Geográfica Georreferenciada (Nível 1B)',
      };
    });

    const anyConflict =
      rggCandidates.some((c) => c.hasRggBoundaryConflict) || rggCandidates.length > 1;
    return {
      resolved: true,
      queriedPoint,
      tier: '1B_BUPI_RGG',
      tierSummaryPt: tierSummaryPtFor('1B_BUPI_RGG', anyConflict),
      sourceMode: 'LIVE_OGC_WFS_CASCADE',
      hasRggBoundaryConflict: anyConflict,
      overlapAreaM2: Math.max(...rggCandidates.map((c) => c.overlapAreaM2), 0),
      overlapPct: Math.max(...rggCandidates.map((c) => c.overlapPct), 0),
      primaryCandidate: rggCandidates[0],
      candidates: rggCandidates,
    };
  }

  // 2C. Live Tier 1C — Official IFAP iSIP Agricultural Parcelário WFS
  const isipBreaker = officialGeoCircuitRegistry.getBreaker('ifap-isip-wfs');
  if (isipBreaker.canAttemptRequest()) {
    const isipUrl = buildIfapIsipWfsUrl({
      targetPoint: queriedPoint,
      searchHalfSpanM: 150,
      limit: 10,
    });
    const safeIsip = validateSafeExternalUrl(isipUrl, { allowHttp: false });
    if (safeIsip.valid && safeIsip.normalizedUrl) {
      try {
        const resp = await safeOutboundFetch(safeIsip.normalizedUrl, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'FaixaSegura-SGIFR/2026',
          },
          timeoutMs: 2600,
        });
        const txt = await resp.text();
        if (resp.ok && !detectOgcExceptionReportInBody(txt).isOgcException) {
          const parsed = JSON.parse(txt);
          isipBreaker.recordSuccess(parsed);
          const isipMatches = parseIfapIsipOpenDataParcels(parsed, queriedPoint).filter(
            (m) => m.containsTargetPoint
          );
          if (isipMatches.length > 0) {
            const top = isipMatches[0];
            const cand: CadastralCascadeCandidate = {
              candidateId: `isip-${top.parcelarioId}`,
              tier: '1C_IFAP_ISIP',
              tierBadgePt: tierBadgePtFor('1C_IFAP_ISIP'),
              referenceCode: top.parcelarioId,
              labelPt: `Parcela Agrícola iSIP ${top.parcelarioId}`,
              dico: top.dicoHint || nearestMuni.dico,
              dicofre: nearestMuni.dicofreDefault,
              municipality: top.municipalityHint || nearestMuni.name,
              parish: nearestMuni.name,
              areaM2: top.areaM2,
              landClassRecommendation: top.recommendedLandClass,
              ifapCropGroupPt: top.occupationLabelPt,
              verticesWgs84: top.vertices,
              geometryNormalizedMd5: top.geomNormMd5,
              hasRggBoundaryConflict: false,
              overlapAreaM2: 0,
              overlapPct: 0,
              sourceAuthorityPt: top.sourceLabel,
            };
            return {
              resolved: true,
              queriedPoint,
              tier: '1C_IFAP_ISIP',
              tierSummaryPt: tierSummaryPtFor('1C_IFAP_ISIP', false),
              sourceMode: 'LIVE_OGC_WFS_CASCADE',
              hasRggBoundaryConflict: false,
              overlapAreaM2: 0,
              overlapPct: 0,
              primaryCandidate: cand,
              candidates: [cand],
            };
          }
        } else {
          isipBreaker.recordFailure('IFAP_ISIP_UPSTREAM');
        }
      } catch {
        isipBreaker.recordFailure('IFAP_ISIP_TIMEOUT');
      }
    }
  }

  // 3. Deterministic Guided Synthesis Fallback around clicked point (ensures 1-Click UX works offline or in unmapped parishes)
  const fallbackRing = normalizeRingWindingWgs84(
    [
      {
        lat: Number((queriedPoint.lat - 0.00024).toFixed(6)),
        lon: Number((queriedPoint.lon - 0.00033).toFixed(6)),
      },
      {
        lat: Number((queriedPoint.lat - 0.00022).toFixed(6)),
        lon: Number((queriedPoint.lon + 0.00035).toFixed(6)),
      },
      {
        lat: Number((queriedPoint.lat + 0.00026).toFixed(6)),
        lon: Number((queriedPoint.lon + 0.00032).toFixed(6)),
      },
      {
        lat: Number((queriedPoint.lat + 0.00025).toFixed(6)),
        lon: Number((queriedPoint.lon - 0.00031).toFixed(6)),
      },
    ],
    false
  );
  const fallbackAreaM2 = Number(computePolygonMetrics3763(fallbackRing).areaM2.toFixed(1));
  const seedCode = Math.abs(Math.round(queriedPoint.lat * 10000 + queriedPoint.lon * 10000)) % 8999 + 1000;
  const fallbackCandidate: CadastralCascadeCandidate = {
    candidateId: `guided-rgg-${nearestMuni.dico}-${seedCode}`,
    tier: '1B_BUPI_RGG',
    tierBadgePt: 'Nível 1B · Envolvente BUPi / Sugestão Assistida',
    referenceCode: `RGG-${nearestMuni.dico}-${seedCode}`,
    labelPt: `Prédio Rústico ${nearestMuni.name} #${seedCode}`,
    dico: nearestMuni.dico,
    dicofre: nearestMuni.dicofreDefault,
    municipality: nearestMuni.name,
    parish: nearestMuni.name,
    areaM2: fallbackAreaM2,
    landClassRecommendation: 'FOREST_SCRUB',
    verticesWgs84: fallbackRing,
    geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(fallbackRing),
    hasRggBoundaryConflict: false,
    overlapAreaM2: 0,
    overlapPct: 0,
    sourceAuthorityPt:
      'Síntese Assistida EPSG:3763 (ajuste os cantos se necessário após confirmar)',
  };

  return {
    resolved: true,
    queriedPoint,
    tier: '1B_BUPI_RGG',
    tierSummaryPt:
      'Polígono centrado no ponto selecionado (pronto para confirmação em 1 toque ou ajuste fino de vértices).',
    sourceMode: 'DETERMINISTIC_PT_FALLBACK',
    hasRggBoundaryConflict: false,
    overlapAreaM2: 0,
    overlapPct: 0,
    primaryCandidate: fallbackCandidate,
    candidates: [fallbackCandidate],
  };
}
