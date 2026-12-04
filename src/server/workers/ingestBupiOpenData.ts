import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import type { LatLon } from '../../types/domain.ts';
import { computePolygonMetrics3763 } from '../../lib/spatialEngine.ts';
import {
  computeNormalizedGeometryMd5Epsg3763,
  convertPortugueseCoordToWgs84,
  detectPortugueseCrsFromText,
} from '../../lib/ptProjections.ts';
import {
  computeRggParcelOverlapReport,
  normalizeRingWindingWgs84,
} from '../../lib/bupiImporter.ts';
import { getOrCreatePgPool, withPgTransaction } from '../db/pgPool.ts';

export interface BupiOpenDataRawFeature {
  id?: string | number;
  properties?: Record<string, unknown>;
  geometry?: {
    type?: string;
    coordinates?: unknown[];
  };
}

export interface PreparedBupiRggRow {
  processoRggId: string;
  dico: string;
  dicofre: string | null;
  municipality: string | null;
  parish: string | null;
  matrixArticle: string | null;
  areaM2: number;
  verticesWgs84: LatLon[];
  geomNormMd5: string;
  duplicateProcessIds: string[];
  maxNeighborOverlapM2: number;
  maxNeighborOverlapPct: number;
  hasRggBoundaryConflict: boolean;
}

export interface BupiOpenDataBatchSummary {
  inputFeaturesCount: number;
  uniquePreparedCount: number;
  exactDuplicatesCollapsedCount: number;
  conflictingRggCount: number;
  rows: PreparedBupiRggRow[];
}

function extractOuterRingWgs84(
  geom: BupiOpenDataRawFeature['geometry'],
  crsHintText?: string
): LatLon[] {
  if (!geom || !Array.isArray(geom.coordinates)) return [];
  const crsHint = detectPortugueseCrsFromText(crsHintText);
  let rawCoords: unknown[] = [];
  if (geom.type === 'Polygon') {
    rawCoords = Array.isArray(geom.coordinates[0]) ? (geom.coordinates[0] as unknown[]) : [];
  } else if (geom.type === 'MultiPolygon') {
    const firstPoly = geom.coordinates[0];
    rawCoords =
      Array.isArray(firstPoly) && Array.isArray(firstPoly[0]) ? (firstPoly[0] as unknown[]) : [];
  }
  const pts: LatLon[] = [];
  for (const item of rawCoords) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const x = Number(item[0]);
    const y = Number(item[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push(convertPortugueseCoordToWgs84(x, y, crsHint).point);
  }
  return normalizeRingWindingWgs84(pts, false);
}

/**
 * Pure deterministic preprocessor for monthly BUPi RGG Open Data (`dados.gov.pt`) ingestion (`FS3-016`, `FS3-031`):
 * 1. Projects coordinates (`EPSG:3763`, `EPSG:27493`, `EPSG:4258`, `WGS84`) into canonical polygons.
 * 2. Deduplicates exact repeated geometries (`60,116` cases in national dataset) via `MD5(ST_Normalize(geom_3763))`
 *    while preserving secondary `processo_rgg_id` references in `duplicateProcessIds`.
 * 3. Computes pairwise boundary overlaps (`752,069` cases) and flags `hasRggBoundaryConflict = true` when `overlapPct > 2%`.
 */
export function prepareBupiOpenDataFeaturesBatch(params: {
  features: BupiOpenDataRawFeature[];
  defaultDico?: string;
  crsHintText?: string;
}): BupiOpenDataBatchSummary {
  const defaultDico = (params.defaultDico || '1111').padStart(4, '0').slice(0, 4);
  const byMd5 = new Map<string, PreparedBupiRggRow>();
  let exactDuplicatesCollapsedCount = 0;

  params.features.forEach((feat, idx) => {
    const verticesWgs84 = extractOuterRingWgs84(feat.geometry, params.crsHintText);
    if (verticesWgs84.length < 3) return;
    const metrics = computePolygonMetrics3763(verticesWgs84);
    if (metrics.areaM2 < 5) return;

    const props = feat.properties ?? {};
    const processoRggId = String(
      props.numero_processo ??
        props.processo_rgg ??
        props.rgg ??
        props.nipc ??
        feat.id ??
        `RGG-OPEN-${idx + 1}`
    ).trim();
    const dicofreRaw = String(props.dicofre ?? props.DICOFRE ?? props.dtmnfr ?? '').trim();
    const dicoRaw = String(props.dico ?? props.DICO ?? dicofreRaw.slice(0, 4) ?? defaultDico)
      .trim()
      .padStart(4, '0')
      .slice(0, 4);

    const geomNormMd5 = computeNormalizedGeometryMd5Epsg3763(verticesWgs84);
    const existing = byMd5.get(geomNormMd5);
    if (existing) {
      exactDuplicatesCollapsedCount += 1;
      if (
        processoRggId !== existing.processoRggId &&
        !existing.duplicateProcessIds.includes(processoRggId)
      ) {
        existing.duplicateProcessIds.push(processoRggId);
      }
      return;
    }

    byMd5.set(geomNormMd5, {
      processoRggId,
      dico: /^\d{4}$/.test(dicoRaw) ? dicoRaw : defaultDico,
      dicofre: dicofreRaw ? dicofreRaw.slice(0, 6) : null,
      municipality: typeof props.municipio === 'string' ? props.municipio.trim() : null,
      parish: typeof props.freguesia === 'string' ? props.freguesia.trim() : null,
      matrixArticle:
        typeof props.artigo_matricial === 'string'
          ? props.artigo_matricial.trim()
          : typeof props.artigo === 'string'
            ? props.artigo.trim()
            : null,
      areaM2: Number(metrics.areaM2.toFixed(2)),
      verticesWgs84,
      geomNormMd5,
      duplicateProcessIds: [],
      maxNeighborOverlapM2: 0,
      maxNeighborOverlapPct: 0,
      hasRggBoundaryConflict: false,
    });
  });

  const uniqueRows = Array.from(byMd5.values());
  let conflictingRggCount = 0;

  for (let i = 0; i < uniqueRows.length; i++) {
    const target = uniqueRows[i];
    const sameDicoNeighbors = uniqueRows
      .filter((other, j) => j !== i && other.dico === target.dico)
      .map((other) => ({ id: other.processoRggId, verticesWgs84: other.verticesWgs84 }));
    if (sameDicoNeighbors.length === 0) continue;
    const report = computeRggParcelOverlapReport(target.verticesWgs84, sameDicoNeighbors);
    target.maxNeighborOverlapM2 = report.totalOverlapAreaM2;
    target.maxNeighborOverlapPct = report.maxOverlapPct;
    target.hasRggBoundaryConflict = report.hasRggBoundaryConflict;
    if (target.hasRggBoundaryConflict) {
      conflictingRggCount += 1;
    }
  }

  return {
    inputFeaturesCount: params.features.length,
    uniquePreparedCount: uniqueRows.length,
    exactDuplicatesCollapsedCount,
    conflictingRggCount,
    rows: uniqueRows,
  };
}

function buildGeoJsonMultiPolygonWgs84(ring: LatLon[]): string {
  const closed = [...ring, ring[0]].map((pt) => [Number(pt.lon.toFixed(7)), Number(pt.lat.toFixed(7))]);
  return JSON.stringify({
    type: 'MultiPolygon',
    coordinates: [[closed]],
  });
}

/**
 * Persists a prepared BUPi RGG Open Data batch into `faixasegura.public_bupi_rgg`
 * using strictly parameterized SQL and `ON CONFLICT (geom_norm_md5) DO UPDATE` (`FS3-016`, `FS3-031`).
 */
export async function upsertBupiOpenDataBatchToPostgis(
  summary: BupiOpenDataBatchSummary,
  explicitPool?: Pool | null
): Promise<{ upsertedCount: number; recomputedDicos: string[] }> {
  const pool = explicitPool ?? getOrCreatePgPool();
  if (!pool || summary.rows.length === 0) {
    return { upsertedCount: 0, recomputedDicos: [] };
  }

  const touchedDicos = new Set<string>();
  let upsertedCount = 0;

  await withPgTransaction(async (client) => {
    for (const row of summary.rows) {
      touchedDicos.add(row.dico);
      const geojsonWgs84 = buildGeoJsonMultiPolygonWgs84(row.verticesWgs84);
      await client.query(
        `INSERT INTO faixasegura.public_bupi_rgg (
           processo_rgg_id, dico, dicofre, municipality, parish, matrix_article,
           area_m2, geom_3763, duplicate_process_ids,
           max_neighbor_overlap_m2, max_neighbor_overlap_pct, has_rgg_boundary_conflict, synced_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7,
           ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($8), 4326), 3763)), 3)),
           $9, $10, $11, $12, NOW()
         )
         ON CONFLICT (geom_norm_md5) DO UPDATE SET
           duplicate_process_ids = ARRAY(
             SELECT DISTINCT unnest(faixasegura.public_bupi_rgg.duplicate_process_ids || EXCLUDED.duplicate_process_ids)
           ),
           max_neighbor_overlap_m2 = GREATEST(faixasegura.public_bupi_rgg.max_neighbor_overlap_m2, EXCLUDED.max_neighbor_overlap_m2),
           max_neighbor_overlap_pct = GREATEST(faixasegura.public_bupi_rgg.max_neighbor_overlap_pct, EXCLUDED.max_neighbor_overlap_pct),
           has_rgg_boundary_conflict = (faixasegura.public_bupi_rgg.has_rgg_boundary_conflict OR EXCLUDED.has_rgg_boundary_conflict),
           synced_at = NOW()`,
        [
          row.processoRggId,
          row.dico,
          row.dicofre,
          row.municipality,
          row.parish,
          row.matrixArticle,
          row.areaM2,
          geojsonWgs84,
          row.duplicateProcessIds,
          row.maxNeighborOverlapM2,
          row.maxNeighborOverlapPct,
          row.hasRggBoundaryConflict,
        ]
      );
      upsertedCount += 1;
    }

    for (const dico of touchedDicos) {
      await client.query('SELECT faixasegura.recompute_bupi_rgg_overlaps_for_dico($1)', [dico]);
    }
  }, pool);

  return { upsertedCount, recomputedDicos: Array.from(touchedDicos) };
}

/**
 * Safe confined file reader for monthly Open Data GeoJSON dumps inside `./data/opendata` or `/tmp/faixasegura-opendata`.
 */
export async function ingestBupiGeoJsonDumpFile(params: {
  filePath: string;
  allowedBaseDir?: string;
  defaultDico?: string;
  pool?: Pool | null;
}): Promise<BupiOpenDataBatchSummary & { upsertedToPostgis: number }> {
  const baseDir = path.resolve(params.allowedBaseDir || path.join(process.cwd(), 'data'));
  const resolved = path.resolve(baseDir, params.filePath);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Caminho de ficheiro BUPi Open Data fora do diretório confinado permitido.');
  }
  const rawText = await fs.promises.readFile(resolved, 'utf-8');
  const parsed = JSON.parse(rawText) as {
    crs?: unknown;
    features?: BupiOpenDataRawFeature[];
  };
  const features = Array.isArray(parsed.features) ? parsed.features : [];
  const summary = prepareBupiOpenDataFeaturesBatch({
    features,
    defaultDico: params.defaultDico,
    crsHintText: parsed.crs ? JSON.stringify(parsed.crs) : undefined,
  });
  const dbOut = await upsertBupiOpenDataBatchToPostgis(summary, params.pool);
  return {
    ...summary,
    upsertedToPostgis: dbOut.upsertedCount,
  };
}
