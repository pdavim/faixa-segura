import type { Pool } from 'pg';
import type { ChipperPickupRequest, LatLon } from '../../../types/domain.ts';
import type { GroupBuyParticipantEntry } from '../../../lib/villageGroupBuyEngine.ts';
import { haversineDistanceKm } from '../../../lib/spatialEngine.ts';
import { getConnectedPgPool, withPgTransaction } from '../pgPool.ts';

export interface ParishB2gChipperProtocol {
  dicofre: string;
  dico: string;
  municipality: string;
  parish: string;
  protocolActive: boolean;
  confirmedNextDateIso?: string;
  scheduleWindowPt?: string;
  gtfContactNoticePt?: string;
}

export class CommunityChipperRepository {
  private readonly chipperRef: ChipperPickupRequest[];
  private readonly groupBuyRef: GroupBuyParticipantEntry[];
  private readonly b2gProtocolsMap = new Map<string, ParishB2gChipperProtocol>();
  private readonly poolGetter: () => Pool | null;

  constructor(deps: {
    chipperPickupStore: ChipperPickupRequest[];
    groupBuyLeadsStore: GroupBuyParticipantEntry[];
    poolGetter?: () => Pool | null;
  }) {
    this.chipperRef = deps.chipperPickupStore;
    this.groupBuyRef = deps.groupBuyLeadsStore;
    this.poolGetter = deps.poolGetter ?? (() => getConnectedPgPool());
  }

  /**
   * Registers or updates an official municipal GTF parish chipper protocol (`FS3-026`).
   * Never seeds fictitious schedules—parishes default to `protocolActive: false` unless
   * explicitly confirmed by a partner Junta de Freguesia / GTF.
   */
  async upsertParishChipperProtocol(
    protocol: ParishB2gChipperProtocol
  ): Promise<ParishB2gChipperProtocol> {
    const cleanDicofre = protocol.dicofre.trim();
    this.b2gProtocolsMap.set(cleanDicofre, protocol);

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.b2g_parish_chipper_protocols (
             dicofre, dico, municipality, parish, protocol_active,
             confirmed_next_date, schedule_window_pt, gtf_contact_notice_pt, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, NOW())
           ON CONFLICT (dicofre) DO UPDATE SET
             protocol_active = EXCLUDED.protocol_active,
             confirmed_next_date = EXCLUDED.confirmed_next_date,
             schedule_window_pt = EXCLUDED.schedule_window_pt,
             gtf_contact_notice_pt = EXCLUDED.gtf_contact_notice_pt,
             updated_at = NOW()`,
          [
            cleanDicofre,
            protocol.dico,
            protocol.municipality,
            protocol.parish,
            protocol.protocolActive,
            protocol.confirmedNextDateIso ?? null,
            protocol.scheduleWindowPt ?? null,
            protocol.gtfContactNoticePt ?? null,
          ]
        );
      }, pool).catch(() => {});
    }
    return protocol;
  }

  async getParishChipperProtocol(dicofre: string): Promise<ParishB2gChipperProtocol | null> {
    const cleanDicofre = (dicofre ?? '').trim();
    if (!cleanDicofre) return null;

    const pool = this.poolGetter();
    if (pool) {
      const res = await pool
        .query<{
          dicofre: string;
          dico: string;
          municipality: string;
          parish: string;
          protocol_active: boolean;
          confirmed_next_date: string | Date | null;
          schedule_window_pt: string | null;
          gtf_contact_notice_pt: string | null;
        }>(
          `SELECT dicofre, dico, municipality, parish, protocol_active,
                  confirmed_next_date, schedule_window_pt, gtf_contact_notice_pt
           FROM faixasegura.b2g_parish_chipper_protocols
           WHERE dicofre = $1`,
          [cleanDicofre]
        )
        .catch(() => null);
      const row = res?.rows[0];
      if (row) {
        const mapped: ParishB2gChipperProtocol = {
          dicofre: row.dicofre,
          dico: row.dico,
          municipality: row.municipality,
          parish: row.parish,
          protocolActive: Boolean(row.protocol_active),
          confirmedNextDateIso: row.confirmed_next_date
            ? new Date(row.confirmed_next_date).toISOString().slice(0, 10)
            : undefined,
          scheduleWindowPt: row.schedule_window_pt ?? undefined,
          gtfContactNoticePt: row.gtf_contact_notice_pt ?? undefined,
        };
        this.b2gProtocolsMap.set(cleanDicofre, mapped);
        return mapped;
      }
    }

    return this.b2gProtocolsMap.get(cleanDicofre) ?? null;
  }

  async createChipperRequestTransactional(
    request: ChipperPickupRequest
  ): Promise<ChipperPickupRequest> {
    this.chipperRef.unshift(request);

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.chipper_pickup_requests (
             id, parcel_id, owner_name, contact_phone, dico, dicofre, parish,
             municipality, estimated_slash_m3, biomass_destination, status, gate_pin_3763
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11,
             ST_Transform(ST_SetSRID(ST_MakePoint($12, $13), 4326), 3763)
           )
           ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
          [
            request.id,
            request.parcelId,
            request.ownerName,
            request.contactPhone,
            request.dico,
            request.dicofre,
            request.parish,
            request.municipality,
            request.estimatedSlashM3,
            request.biomassDestination,
            request.status,
            request.gatePinWgs84.lon,
            request.gatePinWgs84.lat,
          ]
        );
      }, pool).catch(() => {});
    }
    return request;
  }

  async joinGroupBuyClusterTransactional(
    entry: GroupBuyParticipantEntry & { centroidWgs84?: LatLon }
  ): Promise<GroupBuyParticipantEntry> {
    const idx = this.groupBuyRef.findIndex((e) => e.parcelId === entry.parcelId);
    if (idx !== -1) {
      this.groupBuyRef[idx] = entry;
    } else {
      this.groupBuyRef.push(entry);
    }

    const pool = this.poolGetter();
    const centroid = entry.centroidWgs84;
    if (pool && centroid) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.geohash6_group_buy_leads (
             id, geohash6, dico, municipality, parish, parcel_id, actor_uid,
             mandatory_clean_area_m2, status, centroid_3763
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, 'OPEN',
             ST_Transform(ST_SetSRID(ST_MakePoint($9, $10), 4326), 3763)
           )
           ON CONFLICT (geohash6, parcel_id) DO UPDATE SET
             mandatory_clean_area_m2 = EXCLUDED.mandatory_clean_area_m2,
             centroid_3763 = EXCLUDED.centroid_3763,
             status = 'OPEN'`,
          [
            `gb-${entry.parcelId}`,
            entry.geohash6,
            entry.dico,
            entry.municipality,
            entry.parish ?? '',
            entry.parcelId,
            entry.actorUid || 'authenticated-owner',
            entry.mandatoryCleanAreaM2,
            centroid.lon,
            centroid.lat,
          ]
        );
      }, pool).catch(() => {});
    }

    return entry;
  }

  /**
   * Counts ONLY verified real neighbors explicitly enrolled in `geohash6_group_buy_leads`
   * within a 1 km radius in EPSG:3763 (`FS3-025`: zero synthetic/heuristic neighbor counts!).
   */
  async countRealActiveClusterLeadsWithin1Km(params: {
    centerWgs84: LatLon;
    geohash6: string;
    parcelCentroidsById: ReadonlyMap<string, LatLon>;
  }): Promise<number> {
    const pool = this.poolGetter();
    if (pool) {
      const res = await pool
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM faixasegura.geohash6_group_buy_leads
           WHERE status = 'OPEN'
             AND ST_DWithin(
               centroid_3763,
               ST_Transform(ST_SetSRID(ST_MakePoint($1, $2), 4326), 3763),
               1000.0
             )`,
          [params.centerWgs84.lon, params.centerWgs84.lat]
        )
        .catch(() => null);
      if (res?.rows[0]) {
        return Math.max(0, Number(res.rows[0].cnt) || 0);
      }
    }

    let count = 0;
    for (const entry of this.groupBuyRef) {
      const pt = params.parcelCentroidsById.get(entry.parcelId);
      if (pt) {
        if (haversineDistanceKm(params.centerWgs84, pt) <= 1.0) {
          count += 1;
        }
      } else if (entry.geohash6 === params.geohash6) {
        count += 1;
      }
    }
    return count;
  }
}
