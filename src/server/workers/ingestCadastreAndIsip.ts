import type { Pool } from 'pg';
import type { LatLon } from '../../types/domain.ts';
import {
  CONTINENTAL_PORTUGAL_18_DISTRICTS,
  EREDES_POSITIONAL_DISCLAIMER_PT,
} from '../../lib/vectorContextIngestor.ts';
import {
  buildDgtCadastreOgcUrl,
  buildIfapIsipWfsUrl,
  detectOgcExceptionReportInBody,
  fetchEredesAerialLinesPaginatedByDistrict,
  parseDgtCadastreFeatures,
  parseIfapIsipOpenDataParcels,
} from '../../lib/externalGeoConnectors.ts';
import { safeOutboundFetch } from '../../lib/urlSafety.ts';
import { getOrCreatePgPool, withPgTransaction } from '../db/pgPool.ts';

function toGeoJsonMultiPolygonWgs84(ring: LatLon[]): string {
  const closed = [...ring, ring[0]].map((pt) => [Number(pt.lon.toFixed(7)), Number(pt.lat.toFixed(7))]);
  return JSON.stringify({
    type: 'MultiPolygon',
    coordinates: [[closed]],
  });
}

function toGeoJsonLineStringWgs84(line: LatLon[]): string {
  return JSON.stringify({
    type: 'LineString',
    coordinates: line.map((pt) => [Number(pt.lon.toFixed(7)), Number(pt.lat.toFixed(7))]),
  });
}

export interface CadastreAndIsipHarvestSummary {
  dico: string;
  cadastre1aUpserted: number;
  ifapIsip1cUpserted: number;
  eredesAerialUpserted: number;
  eredesUndergroundExcluded: number;
}

/**
 * Harvests Official DGT Cadastre (Tier 1A), IFAP iSIP Open Data Parcelário (Tier 1C),
 * and 18-district paginated E-REDES Aerial Lines (`tipo="Aéreo"`, excluding underground cables)
 * into PostGIS (`FS3-013`, `FS3-031`, `FS3-037`).
 */
export async function harvestMunicipalCadastreIsipAndEredes(params: {
  dico: string;
  municipality: string;
  district: (typeof CONTINENTAL_PORTUGAL_18_DISTRICTS)[number];
  samplePoints: LatLon[];
  pool?: Pool | null;
}): Promise<CadastreAndIsipHarvestSummary> {
  const dico = params.dico.padStart(4, '0').slice(0, 4);
  const pool = params.pool ?? getOrCreatePgPool();
  let cadastre1aUpserted = 0;
  let ifapIsip1cUpserted = 0;
  let eredesAerialUpserted = 0;
  let eredesUndergroundExcluded = 0;

  const cadastreItems: Array<{ nip: string; areaM2: number; vertices: LatLon[] }> = [];
  const isipItems: Array<{
    parcelarioId: string;
    occupationCode: string;
    occupationLabelPt: string;
    isActiveAgriculturalUse: boolean;
    areaM2: number;
    vertices: LatLon[];
  }> = [];

  for (const pt of params.samplePoints) {
    try {
      const dgtUrl = buildDgtCadastreOgcUrl({ targetPoint: pt, searchHalfSpanM: 250, limit: 20 });
      const dgtResp = await safeOutboundFetch(dgtUrl, {
        headers: { Accept: 'application/geo+json,application/json' },
        timeoutMs: 4000,
      });
      if (dgtResp.ok) {
        const txt = await dgtResp.text();
        if (!detectOgcExceptionReportInBody(txt).isOgcException) {
          const match = parseDgtCadastreFeatures(JSON.parse(txt), pt);
          if (match && match.vertices.length >= 3) {
            cadastreItems.push({
              nip: match.cadastralReference,
              areaM2: match.areaM2,
              vertices: match.vertices,
            });
          }
        }
      }
    } catch {
      // Upstream OGC unavailable — continue cascade
    }

    try {
      const isipUrl = buildIfapIsipWfsUrl({ targetPoint: pt, searchHalfSpanM: 300, limit: 25 });
      const isipResp = await safeOutboundFetch(isipUrl, {
        headers: { Accept: 'application/json' },
        timeoutMs: 4000,
      });
      if (isipResp.ok) {
        const txt = await isipResp.text();
        if (!detectOgcExceptionReportInBody(txt).isOgcException) {
          const matches = parseIfapIsipOpenDataParcels(JSON.parse(txt), pt);
          for (const m of matches) {
            isipItems.push({
              parcelarioId: m.parcelarioId,
              occupationCode: m.occupationCode,
              occupationLabelPt: m.occupationLabelPt,
              isActiveAgriculturalUse: m.isActiveAgriculturalUse,
              areaM2: m.areaM2,
              vertices: m.vertices,
            });
          }
        }
      }
    } catch {
      // Upstream IFAP WFS unavailable — continue
    }
  }

  const eredesHarvest = await fetchEredesAerialLinesPaginatedByDistrict({
    distrito: params.district,
    maxPages: 3,
    pageSize: 100,
    fetchFn: (input, init) =>
      safeOutboundFetch(String(input), {
        ...init,
        headers: { Accept: 'application/json' },
        timeoutMs: 4500,
      }),
  });
  eredesUndergroundExcluded = eredesHarvest.excludedUndergroundCount;

  if (pool) {
    await withPgTransaction(async (client) => {
      for (const cad of cadastreItems) {
        await client.query(
          `INSERT INTO faixasegura.public_cadastre_dgt (
             nip, dico, municipality, area_m2, geom_3763, synced_at
           )
           VALUES (
             $1, $2, $3, $4,
             ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($5), 4326), 3763)), 3)),
             NOW()
           )
           ON CONFLICT (nip) DO UPDATE SET
             area_m2 = EXCLUDED.area_m2,
             geom_3763 = EXCLUDED.geom_3763,
             synced_at = NOW()`,
          [cad.nip, dico, params.municipality, cad.areaM2, toGeoJsonMultiPolygonWgs84(cad.vertices)]
        );
        cadastre1aUpserted += 1;
      }

      for (const isip of isipItems) {
        await client.query(
          `INSERT INTO faixasegura.public_ifap_isip (
             parcelario_id, occupation_code, occupation_label_pt, is_active_agriculture,
             dico, municipality, area_m2, geom_3763, synced_at
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($8), 4326), 3763)), 3)),
             NOW()
           )
           ON CONFLICT (parcelario_id) DO UPDATE SET
             occupation_code = EXCLUDED.occupation_code,
             occupation_label_pt = EXCLUDED.occupation_label_pt,
             is_active_agriculture = EXCLUDED.is_active_agriculture,
             area_m2 = EXCLUDED.area_m2,
             geom_3763 = EXCLUDED.geom_3763,
             synced_at = NOW()`,
          [
            isip.parcelarioId,
            isip.occupationCode,
            isip.occupationLabelPt,
            isip.isActiveAgriculturalUse,
            dico,
            params.municipality,
            isip.areaM2,
            toGeoJsonMultiPolygonWgs84(isip.vertices),
          ]
        );
        ifapIsip1cUpserted += 1;
      }

      for (const line of eredesHarvest.easements) {
        if (line.installationType !== 'AEREO' || line.centerline.length < 2) continue;
        const receptorType = line.bufferHalfWidthM >= 5 ? 'EREDES_HV_LINE' : 'EREDES_MV_LINE';
        const requiredBufferM = Math.round(line.bufferHalfWidthM * 2);
        await client.query(
          `INSERT INTO faixasegura.external_receptors (
             external_source_id, receptor_type, required_buffer_m, responsibility,
             installation_type, positional_disclaimer_pt, synced_at, geom
           )
           VALUES (
             $1, $2, $3, 'UTILITY_OR_MUNICIPALITY',
             'AEREO', $4, NOW(),
             ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($5), 4326), 3763)
           )
           ON CONFLICT (external_source_id) DO UPDATE SET
             required_buffer_m = EXCLUDED.required_buffer_m,
             installation_type = 'AEREO',
             positional_disclaimer_pt = EXCLUDED.positional_disclaimer_pt,
             synced_at = NOW()`,
          [
            line.id,
            receptorType,
            requiredBufferM,
            EREDES_POSITIONAL_DISCLAIMER_PT,
            toGeoJsonLineStringWgs84(line.centerline),
          ]
        );
        eredesAerialUpserted += 1;
      }
    }, pool);
  }

  return {
    dico,
    cadastre1aUpserted,
    ifapIsip1cUpserted,
    eredesAerialUpserted,
    eredesUndergroundExcluded,
  };
}
