import type { Pool } from 'pg';
import type { ParcelCollaborator, ParcelRecord } from '../../../types/domain.ts';
import { getConnectedPgPool, withPgTransaction } from '../pgPool.ts';

function toClosedGeoJsonPolygon(vertices: ParcelRecord['vertices']): string {
  const closed = [...vertices, vertices[0]].map((v) => [v.lon, v.lat]);
  return JSON.stringify({
    type: 'Polygon',
    coordinates: [closed],
  });
}

function toClosedGeoJsonMultiPolygon(ring: ParcelRecord['vertices'] | undefined): string | null {
  if (!ring || ring.length < 3) return null;
  const closed = [...ring, ring[0]].map((v) => [v.lon, v.lat]);
  return JSON.stringify({
    type: 'MultiPolygon',
    coordinates: [[closed]],
  });
}

export class ParcelsPostgisRepository {
  private readonly parcelsRef: ParcelRecord[];
  private readonly collaboratorsRef: ParcelCollaborator[];
  private readonly poolGetter: () => Pool | null;

  constructor(deps: {
    parcelsStore: ParcelRecord[];
    collaboratorsStore: ParcelCollaborator[];
    poolGetter?: () => Pool | null;
  }) {
    this.parcelsRef = deps.parcelsStore;
    this.collaboratorsRef = deps.collaboratorsStore;
    this.poolGetter = deps.poolGetter ?? (() => getConnectedPgPool());
  }

  async hydrateFromPostgis(): Promise<number> {
    const pool = this.poolGetter();
    if (!pool) return 0;

    let rows: Array<{ payload_json: ParcelRecord | null }> = [];
    try {
      const res = await pool.query<{ payload_json: ParcelRecord | null }>(
        `SELECT payload_json
         FROM faixasegura.user_parcels
         WHERE payload_json IS NOT NULL
         ORDER BY COALESCE(updated_at, created_at) DESC NULLS LAST
         LIMIT 500`
      );
      rows = res.rows;
    } catch {
      // Fallback for unmigrated read-only replicas where updated_at or payload_json may still be reconciling
      const fallbackRes = await pool
        .query<{ payload_json: ParcelRecord | null }>(
          `SELECT payload_json
           FROM faixasegura.user_parcels
           WHERE payload_json IS NOT NULL
           LIMIT 500`
        )
        .catch(() => null);
      rows = fallbackRes?.rows ?? [];
    }

    let hydrated = 0;
    for (const row of rows) {
      if (!row.payload_json?.id) continue;
      const idx = this.parcelsRef.findIndex((p) => p.id === row.payload_json!.id);
      if (idx === -1) {
        this.parcelsRef.push(row.payload_json);
      } else {
        this.parcelsRef[idx] = row.payload_json;
      }
      hydrated += 1;
    }
    return hydrated;
  }

  async upsertParcelTransactional(parcel: ParcelRecord): Promise<ParcelRecord> {
    const idx = this.parcelsRef.findIndex((p) => p.id === parcel.id);
    if (idx !== -1) {
      this.parcelsRef[idx] = parcel;
    } else {
      this.parcelsRef.unshift(parcel);
    }

    const pool = this.poolGetter();
    if (!pool) {
      return parcel;
    }

    const parcelGeoJson = toClosedGeoJsonPolygon(parcel.vertices);
    const z1GeoJson = toClosedGeoJsonMultiPolygon(parcel.spatial.polygons.zone1Immediate);
    const z2GeoJson = toClosedGeoJsonMultiPolygon(parcel.spatial.polygons.zone2Near);
    const z3GeoJson = toClosedGeoJsonMultiPolygon(parcel.spatial.polygons.zone3Extended);

    await withPgTransaction(async (client) => {
      await client.query(
        `INSERT INTO faixasegura.user_parcels (
           external_id, owner_firebase_uid, label, district, municipality, dico, dicofre,
           parish, matrix_article, bupi_rgg_id, land_class, total_area_m2, avg_slope_pct,
           has_eredes_line, eredes_type, has_protected_oaks, user_notes,
           geom_3763, zone_immediate_0_2m_geom, zone_near_2_10m_geom, zone_extended_10_50m_geom,
           mandatory_clean_area_m2, client_revision, shared_viewer_uids, shared_viewer_emails,
           payload_json, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12, $13,
           $14, $15, $16, $17,
           ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($18), 4326), 3763))), 3)),
           CASE WHEN $19::text IS NULL THEN NULL ELSE ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($19), 4326), 3763))), 3)) END,
           CASE WHEN $20::text IS NULL THEN NULL ELSE ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($20), 4326), 3763))), 3)) END,
           CASE WHEN $21::text IS NULL THEN NULL ELSE ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($21), 4326), 3763))), 3)) END,
           $22, $23, $24::text[], $25::text[],
           $26::jsonb, NOW()
         )
         ON CONFLICT (external_id) DO UPDATE SET
           label = EXCLUDED.label,
           district = EXCLUDED.district,
           municipality = EXCLUDED.municipality,
           dico = EXCLUDED.dico,
           dicofre = EXCLUDED.dicofre,
           parish = EXCLUDED.parish,
           matrix_article = EXCLUDED.matrix_article,
           bupi_rgg_id = EXCLUDED.bupi_rgg_id,
           land_class = EXCLUDED.land_class,
           total_area_m2 = EXCLUDED.total_area_m2,
           avg_slope_pct = EXCLUDED.avg_slope_pct,
           has_eredes_line = EXCLUDED.has_eredes_line,
           eredes_type = EXCLUDED.eredes_type,
           has_protected_oaks = EXCLUDED.has_protected_oaks,
           user_notes = EXCLUDED.user_notes,
           geom_3763 = EXCLUDED.geom_3763,
           zone_immediate_0_2m_geom = EXCLUDED.zone_immediate_0_2m_geom,
           zone_near_2_10m_geom = EXCLUDED.zone_near_2_10m_geom,
           zone_extended_10_50m_geom = EXCLUDED.zone_extended_10_50m_geom,
           mandatory_clean_area_m2 = EXCLUDED.mandatory_clean_area_m2,
           client_revision = EXCLUDED.client_revision,
           shared_viewer_uids = EXCLUDED.shared_viewer_uids,
           shared_viewer_emails = EXCLUDED.shared_viewer_emails,
           payload_json = EXCLUDED.payload_json,
           updated_at = NOW()`,
        [
          parcel.id,
          parcel.ownerUid || 'anonymous-preview',
          parcel.label,
          parcel.district,
          parcel.municipality,
          parcel.dico,
          parcel.dicofre,
          parcel.parish,
          parcel.matrixArticle,
          parcel.bupiRggId,
          parcel.landClass,
          parcel.spatial.totalAreaM2,
          parcel.avgSlopePct,
          parcel.hasEredesLine,
          parcel.eredesType,
          parcel.hasProtectedOaks,
          parcel.userNotes ?? '',
          parcelGeoJson,
          z1GeoJson,
          z2GeoJson,
          z3GeoJson,
          parcel.spatial.mandatoryCleanAreaM2,
          parcel.clientRevision ?? 1,
          parcel.sharedViewerUids ?? [],
          parcel.sharedViewerEmails ?? [],
          JSON.stringify(parcel),
        ]
      );
    }, pool);

    return parcel;
  }

  async deleteParcelTransactional(parcelId: string): Promise<boolean> {
    const idx = this.parcelsRef.findIndex((p) => p.id === parcelId);
    if (idx !== -1) {
      this.parcelsRef.splice(idx, 1);
    }

    const pool = this.poolGetter();
    if (!pool) {
      return idx !== -1;
    }

    await withPgTransaction(async (client) => {
      await client.query('DELETE FROM faixasegura.user_parcels WHERE external_id = $1', [
        parcelId,
      ]);
    }, pool);
    return true;
  }

  async saveCollaboratorTransactional(collab: ParcelCollaborator): Promise<ParcelCollaborator> {
    const idx = this.collaboratorsRef.findIndex((c) => c.id === collab.id);
    if (idx !== -1) {
      this.collaboratorsRef[idx] = collab;
    } else {
      this.collaboratorsRef.unshift(collab);
    }

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.parcel_collaborators (
             id, parcel_id, owner_uid, collaborator_email, collaborator_uid,
             collaborator_name, role, status, invite_token_hash, invite_token_sha256,
             telegram_chat_id, invited_at, accepted_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11::timestamptz, $12::timestamptz)
           ON CONFLICT (id) DO UPDATE SET
             collaborator_uid = EXCLUDED.collaborator_uid,
             status = EXCLUDED.status,
             accepted_at = EXCLUDED.accepted_at`,
          [
            collab.id,
            collab.parcelId,
            collab.ownerUid,
            collab.collaboratorEmail,
            collab.collaboratorUid ?? null,
            collab.collaboratorName || collab.collaboratorEmail,
            collab.role,
            collab.status,
            collab.inviteTokenHash,
            collab.telegramChatId ?? null,
            collab.createdAtIso,
            collab.acceptedAtIso ?? null,
          ]
        );
      }, pool).catch(() => {});
    }
    return collab;
  }
}
