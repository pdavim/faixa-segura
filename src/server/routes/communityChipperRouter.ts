import express from 'express';
import { z } from 'zod';
import type {
  ChipperPickupRequest,
  CollectiveVillageCluster,
  GeohashGroupBuyCircle,
  LatLon,
} from '../../types/domain.ts';
import { summarizeParishChipperRequests } from '../../lib/homeHardeningAndFloraEngine.ts';
import { generateParishKioskA4InstructionsPdf } from '../../lib/pdfTemplates.ts';
import {
  estimateBiomassAndMachinery,
  haversineDistanceKm,
  wgs84ToPtTm06,
} from '../../lib/spatialEngine.ts';
import {
  buildGeohashGroupBuyCircle,
  encodeGeohash,
  runDbscanParcelClusteringEpsg3763,
  type GroupBuyParticipantEntry,
} from '../../lib/villageGroupBuyEngine.ts';
import {
  mutationLimiter,
  requireAuthenticatedActor,
  validateZodBody,
} from '../middlewares/security.ts';
import { appendGdprAuditEvent } from '../services/gdprComplianceService.ts';
import {
  resolveParcelOrEphemeralReference,
  resolvePublicBaseUrl,
  type ApiV1RouterDeps,
} from './routeHelpers.ts';

export const OMNIBUS_ZERO_NEIGHBORS_CTA_PT =
  'Sê o 1.º proprietário desta zona a abrir um Grupo de Aldeia e partilha o link no WhatsApp dos vizinhos para destravar -25% na deslocação de máquinas';

export const NON_PROTOCOL_CHIPPER_CTA_PT =
  'Manifestar Interesse Coletivo / Pedir Orçamento de Trituração Privada';

export const ROADSIDE_SLASH_FIRE_WARNING_PT =
  'Aviso Preventivo de Risco de Incêndio (DL n.º 82/2021): Não deposite sobrantes vegetais secos na berma da via pública sem recolha agendada — mantenha-os afastados > 10 m de habitações e botijas de gás até confirmação de trituração.';

const GroupBuyJoinSchema = z.object({
  parcelId: z.string().min(2).max(128),
});

const ChipperRequestBodySchema = z.object({
  parcelId: z.string().trim().min(2).max(128),
  ownerName: z.string().trim().min(2).max(120),
  contactPhone: z.string().trim().min(6).max(32),
  gateLat: z.number().min(32).max(43.5).optional(),
  gateLon: z.number().min(-32).max(-5.5).optional(),
  estimatedSlashM3: z.number().min(0.5).max(500),
  biomassDestination: z
    .enum(['ESTILHA_COMPOSTAGEM_LOCAL', 'CENTRAL_BIOMASSA_MUNICIPAL'])
    .default('ESTILHA_COMPOSTAGEM_LOCAL'),
  notesPt: z.string().max(400).optional(),
});

const ParishProtocolUpsertSchema = z.object({
  dicofre: z.string().trim().min(4).max(12),
  dico: z.string().trim().min(4).max(4),
  municipality: z.string().trim().min(2).max(120),
  parish: z.string().trim().min(2).max(140),
  protocolActive: z.boolean(),
  confirmedNextDateIso: z.string().max(24).optional(),
  scheduleWindowPt: z.string().max(200).optional(),
  gtfContactNoticePt: z.string().max(300).optional(),
});

/**
 * Bounded-Context Router: Village Group-Buy (FS3-025), DBSCAN Clusters,
 * Community Slash Chipper Protocols (FS3-026) & Parish Desk Kiosk PDF (FS3-002).
 */
export function createCommunityChipperRouter(deps: ApiV1RouterDeps): express.Router {
  const router = express.Router();
  const groupBuyLeadsStore = deps.groupBuyLeadsStore ?? [];
  const chipperPickupStore = deps.chipperPickupStore ?? [];
  const auditLogStore = deps.auditLogStore ?? [];
  const clusterBundlesStore =
    deps.clusterBundlesStore ??
    runDbscanParcelClusteringEpsg3763({
      parcels: deps.parcelsStore.filter((p) => !p.isDemoSeed),
      quotes: deps.quotesStore,
      epsMeters: 1000,
      minPoints: 3,
    });

  // 1. Real PostGIS 1km Village Cluster Pricing — ZERO synthetic neighbor counts (FS3-025)
  router.get('/clusters/nearby', async (req, res) => {
    const anchor = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
      dicofre: String(req.query.dicofre || ''),
    });
    const center = anchor.spatial.centroidWgs84;
    const geohash6 = encodeGeohash(center.lat, center.lon, 6);

    const realParcels = deps.parcelsStore.filter((p) => !p.isDemoSeed);
    const parcelCentroidsById = new Map<string, LatLon>(
      realParcels.map((p) => [p.id, p.spatial.centroidWgs84])
    );

    const repoLeadCount = deps.repos
      ? await deps.repos.community.countRealActiveClusterLeadsWithin1Km({
          centerWgs84: center,
          geohash6,
          parcelCentroidsById,
        })
      : groupBuyLeadsStore.filter((e) => e.geohash6 === geohash6).length;

    const realOtherParcelsWithin1Km = realParcels.filter(
      (p) => p.id !== anchor.id && haversineDistanceKm(center, p.spatial.centroidWgs84) <= 1.0
    );

    const activeClusterCount = Math.max(repoLeadCount, realOtherParcelsWithin1Km.length);

    if (activeClusterCount === 0) {
      const emptyCluster: CollectiveVillageCluster = {
        clusterId: `cluster-${anchor.dicofre}`,
        municipality: anchor.municipality,
        parish: anchor.parish,
        radiusMeters: 1000,
        parcelCount: 0,
        totalMandatoryAreaM2: 0,
        discountPct: 0,
        estimatedSavingsPerOwnerEur: 0,
        mobilizationNotePt: OMNIBUS_ZERO_NEIGHBORS_CTA_PT,
      };
      res.json(emptyCluster);
      return;
    }

    const totalMandatoryAreaM2 = Math.round(
      anchor.spatial.mandatoryCleanAreaM2 +
        realOtherParcelsWithin1Km.reduce((s, p) => s + p.spatial.mandatoryCleanAreaM2, 0)
    );
    const discountPct = activeClusterCount >= 5 ? 25 : activeClusterCount >= 3 ? 20 : activeClusterCount >= 2 ? 15 : 0;
    const biomass = estimateBiomassAndMachinery(anchor);
    const soloMidCost = Math.round(
      (biomass.estimatedFairCostMinEur + biomass.estimatedFairCostMaxEur) / 2
    );
    const estimatedSavingsPerOwnerEur =
      discountPct > 0 ? Math.round((soloMidCost * discountPct) / 100) : 0;

    const cluster: CollectiveVillageCluster = {
      clusterId: `cluster-${anchor.dicofre}`,
      municipality: anchor.municipality,
      parish: anchor.parish,
      radiusMeters: 1000,
      parcelCount: activeClusterCount,
      totalMandatoryAreaM2,
      discountPct,
      estimatedSavingsPerOwnerEur,
      mobilizationNotePt:
        discountPct > 0
          ? `${activeClusterCount} proprietários verificados num raio de 1 km em ${anchor.parish}: partilha real de deslocação reduz custo individual em ${discountPct}% (-${estimatedSavingsPerOwnerEur} €).`
          : `1 proprietário inscrito num raio de 1 km em ${anchor.parish}. Convide mais 1 vizinho por WhatsApp para desbloquear -15% a -25% na deslocação de máquinas.`,
    };
    res.json(cluster);
  });

  // 2. Anonymized geohash6 Neighborhood Group-Buy Radar (FS2-051 + FS3-025)
  router.get('/marketplace/group-buy', (req, res) => {
    const appBaseUrl = resolvePublicBaseUrl(req);
    const anchor = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
    });
    const realParcels = deps.parcelsStore.filter((p) => !p.isDemoSeed);

    const activeCircle = buildGeohashGroupBuyCircle({
      anchorParcel: anchor,
      allParcels: realParcels,
      explicitEntries: groupBuyLeadsStore,
      certificates: deps.certificatesStore,
      appBaseUrl,
    });

    const seenGeohashes = new Set<string>();
    const mapCircles: GeohashGroupBuyCircle[] = [];
    for (const p of realParcels) {
      const gh = encodeGeohash(p.spatial.centroidWgs84.lat, p.spatial.centroidWgs84.lon, 6);
      if (seenGeohashes.has(gh)) continue;
      seenGeohashes.add(gh);
      mapCircles.push(
        buildGeohashGroupBuyCircle({
          anchorParcel: p,
          allParcels: realParcels,
          explicitEntries: groupBuyLeadsStore,
          certificates: deps.certificatesStore,
          appBaseUrl,
        })
      );
    }

    res.json({ activeCircle, mapCircles });
  });

  router.get('/community/resilient-neighborhood', (req, res) => {
    const anchor = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
    });
    const gh = encodeGeohash(
      anchor.spatial.centroidWgs84.lat,
      anchor.spatial.centroidWgs84.lon,
      6
    );
    const parcelsInCell = deps.parcelsStore.filter(
      (p) =>
        !p.isDemoSeed &&
        encodeGeohash(p.spatial.centroidWgs84.lat, p.spatial.centroidWgs84.lon, 6) === gh
    );
    const circle = buildGeohashGroupBuyCircle({
      anchorParcel: anchor,
      allParcels: parcelsInCell,
      explicitEntries: groupBuyLeadsStore,
      certificates: deps.certificatesStore,
      appBaseUrl: resolvePublicBaseUrl(req),
    });
    res.json({
      parcelId: anchor.id,
      resilientNeighborhoodSeal: circle.resilientNeighborhoodSeal,
    });
  });

  router.post(
    '/marketplace/group-buy/join',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(GroupBuyJoinSchema),
    async (req, res) => {
      const { parcelId } = req.body as z.infer<typeof GroupBuyJoinSchema>;
      const parcel = deps.parcelsStore.find((p) => p.id === parcelId) ?? deps.parcelsStore[0];
      if (!parcel) {
        res.status(404).json({ error: 'Parcela não encontrada para adesão ao grupo de aldeia.' });
        return;
      }

      const geohash6 = encodeGeohash(
        parcel.spatial.centroidWgs84.lat,
        parcel.spatial.centroidWgs84.lon,
        6
      );
      const actorUid = req.actor?.uid || 'local-owner';
      const entry: GroupBuyParticipantEntry = {
        geohash6,
        parcelId: parcel.id,
        dico: parcel.dico,
        municipality: parcel.municipality,
        parish: parcel.parish,
        mandatoryCleanAreaM2: parcel.spatial.mandatoryCleanAreaM2,
        actorUid,
        joinedAtIso: new Date().toISOString(),
      };

      if (deps.repos) {
        await deps.repos.community.joinGroupBuyClusterTransactional({
          ...entry,
          centroidWgs84: parcel.spatial.centroidWgs84,
        });
      } else {
        const alreadyIdx = groupBuyLeadsStore.findIndex(
          (e) => e.geohash6 === geohash6 && e.parcelId === parcel.id
        );
        if (alreadyIdx >= 0) groupBuyLeadsStore[alreadyIdx] = entry;
        else groupBuyLeadsStore.push(entry);
      }

      const auditEvent = appendGdprAuditEvent(auditLogStore, {
        actorUid,
        actorEmail: req.actor?.email,
        eventType: 'QUOTE_REQUESTED',
        resourceId: `groupbuy-${geohash6}-${parcel.id}`,
        summaryPt: `Terreno "${parcel.label}" associado ao grupo anonimizado de limpeza ${geohash6.toUpperCase()} (${parcel.parish}).`,
      });
      if (deps.repos) {
        await deps.repos.security.recordAuditEventTransactional(auditEvent);
      }

      const circle = buildGeohashGroupBuyCircle({
        anchorParcel: parcel,
        allParcels: deps.parcelsStore.filter((p) => !p.isDemoSeed),
        explicitEntries: groupBuyLeadsStore,
        certificates: deps.certificatesStore,
        appBaseUrl: resolvePublicBaseUrl(req),
      });

      res.status(201).json({ joined: true, circle });
    }
  );

  router.get('/marketplace/clusters', (req, res) => {
    const dico =
      typeof req.query.dico === 'string' && req.query.dico.trim()
        ? req.query.dico.trim().padStart(4, '0')
        : undefined;
    const epsMeters = Number(req.query.epsMeters) || 1000;
    const minPoints = Number(req.query.minPoints) || 3;

    const recomputed = runDbscanParcelClusteringEpsg3763({
      parcels: deps.parcelsStore.filter((p) => !p.isDemoSeed),
      quotes: deps.quotesStore,
      epsMeters,
      minPoints,
      dicoFilter: dico,
    });
    clusterBundlesStore.length = 0;
    clusterBundlesStore.push(...recomputed);

    res.json({
      algorithm: 'ST_ClusterDBSCAN_EPSG3763',
      epsMeters,
      minPoints,
      totalBundles: recomputed.length,
      bundles: recomputed,
    });
  });

  router.post(
    '/marketplace/clusters/recompute',
    mutationLimiter,
    requireAuthenticatedActor,
    (req, res) => {
      const body = (req.body ?? {}) as { epsMeters?: number; minPoints?: number; dico?: string };
      const epsMeters = Number(body.epsMeters) || 1000;
      const minPoints = Number(body.minPoints) || 3;
      const bundles = runDbscanParcelClusteringEpsg3763({
        parcels: deps.parcelsStore.filter((p) => !p.isDemoSeed),
        quotes: deps.quotesStore,
        epsMeters,
        minPoints,
        dicoFilter: body.dico ? body.dico.padStart(4, '0') : undefined,
      });
      clusterBundlesStore.length = 0;
      clusterBundlesStore.push(...bundles);
      res.json({
        recomputedAtIso: new Date().toISOString(),
        epsMeters,
        minPoints,
        totalBundles: bundles.length,
        bundles,
      });
    }
  );

  // 3. Community Slash Chipper Coordinator — Strict Protocol vs Non-Protocol Parishes (FS3-026)
  router.get('/community/chipper-requests', async (req, res) => {
    const dicofreQuery = String(req.query.dicofre || '').trim();
    const anchor = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
      dicofre: dicofreQuery,
    });
    const targetDicofre = dicofreQuery || anchor.dicofre;
    const protocol = deps.repos
      ? await deps.repos.community.getParishChipperProtocol(targetDicofre)
      : null;

    const realRequests = chipperPickupStore.filter((r) => !r.id.startsWith('chipper-seed-'));
    const summary = summarizeParishChipperRequests({
      requests: realRequests,
      dicofre: targetDicofre,
      parish: anchor.parish,
      municipality: anchor.municipality,
      dico: anchor.dico,
    });

    const protocolActive = Boolean(protocol?.protocolActive);
    const officialScheduleLabelPt = protocolActive
      ? protocol?.scheduleWindowPt ||
        (protocol?.confirmedNextDateIso
          ? `Calendário Oficial Junta de Freguesia Aderente: próxima passagem confirmada em ${protocol.confirmedNextDateIso}.`
          : `Junta de Freguesia de ${anchor.parish} com Protocolo B2G de Biotriturador ativo.`)
      : `Freguesia de ${anchor.parish} ainda sem Protocolo Municipal de Biotriturador ativo.`;

    res.json({
      ...summary,
      protocolActive,
      officialScheduleLabelPt,
      gtfPortalConfirmedAtIso: protocol?.confirmedNextDateIso,
      nonProtocolCtaLabelPt: NON_PROTOCOL_CHIPPER_CTA_PT,
      fireRiskRoadsideWarningPt: ROADSIDE_SLASH_FIRE_WARNING_PT,
    });
  });

  router.post('/community/chipper-requests', mutationLimiter, async (req, res) => {
    const parsed = ChipperRequestBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Verifique o nome, contacto telefónico e volume estimado de sobrantes (m³).',
      });
      return;
    }
    const body = parsed.data;
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: body.parcelId,
    });

    const gateWgs84 = {
      lat: Number((body.gateLat ?? parcel.spatial.centroidWgs84.lat).toFixed(6)),
      lon: Number((body.gateLon ?? parcel.spatial.centroidWgs84.lon).toFixed(6)),
    };
    const gatePtTm06 = wgs84ToPtTm06(gateWgs84);

    const newReq: ChipperPickupRequest = {
      id: `chip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      parcelId: parcel.id,
      parcelLabel: parcel.label,
      municipality: parcel.municipality,
      parish: parcel.parish,
      dico: parcel.dico,
      dicofre: parcel.dicofre,
      ownerName: body.ownerName,
      contactPhone: body.contactPhone,
      gatePinWgs84: gateWgs84,
      gatePinPtTm06: gatePtTm06,
      estimatedSlashM3: Number(body.estimatedSlashM3.toFixed(1)),
      biomassDestination: body.biomassDestination,
      notesPt:
        body.notesPt?.trim() ||
        'Manifestação de interesse coletivo / trituração mecânica sem recurso ao fogo.',
      status: 'AGUARDA_VIZINHOS',
      createdAtIso: new Date().toISOString(),
    };

    if (deps.repos) {
      await deps.repos.community.createChipperRequestTransactional(newReq);
    } else {
      chipperPickupStore.unshift(newReq);
    }

    const protocol = deps.repos
      ? await deps.repos.community.getParishChipperProtocol(parcel.dicofre)
      : null;
    const protocolActive = Boolean(protocol?.protocolActive);
    const realRequests = chipperPickupStore.filter((r) => !r.id.startsWith('chipper-seed-'));

    if (protocolActive) {
      const parishCount = realRequests.filter((r) => r.dicofre === parcel.dicofre).length;
      if (parishCount >= 5) {
        for (const r of realRequests) {
          if (r.dicofre === parcel.dicofre) {
            r.status = 'ROTA_ACIONADA_JUNTA';
          }
        }
      }
    }

    const summary = summarizeParishChipperRequests({
      requests: realRequests,
      dicofre: parcel.dicofre,
      parish: parcel.parish,
      municipality: parcel.municipality,
      dico: parcel.dico,
    });

    res.status(201).json({
      request: newReq,
      parishSummary: {
        ...summary,
        protocolActive,
        officialScheduleLabelPt: protocolActive
          ? protocol?.scheduleWindowPt || `Protocolo Oficial ativo em ${parcel.parish}.`
          : `Freguesia de ${parcel.parish} sem Protocolo Municipal ativo — pedido registado como manifestação coletiva / orçamento privado.`,
        nonProtocolCtaLabelPt: NON_PROTOCOL_CHIPPER_CTA_PT,
        fireRiskRoadsideWarningPt: ROADSIDE_SLASH_FIRE_WARNING_PT,
      },
    });
  });

  router.post(
    '/community/chipper-protocols',
    mutationLimiter,
    requireAuthenticatedActor,
    validateZodBody(ParishProtocolUpsertSchema),
    async (req, res) => {
      if (!deps.repos) {
        res.status(503).json({ error: 'Repositório de protocolos indisponível.' });
        return;
      }
      const saved = await deps.repos.community.upsertParishChipperProtocol(req.body);
      res.status(201).json({ protocol: saved });
    }
  );

  // 4. Senior Parish Desk / BUPi Kiosk 1-Click Color A4 Instructions PDF (FS2-050, FS3-019)
  router.get('/kiosk/instructions-pdf', async (req, res) => {
    const parcel = resolveParcelOrEphemeralReference({
      parcelsStore: deps.parcelsStore,
      parcelId: String(req.query.parcelId || ''),
      dico: String(req.query.dico || ''),
    });
    const pdfBytes = await generateParishKioskA4InstructionsPdf(parcel, resolvePublicBaseUrl(req));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="folha-instrucoes-junta-${parcel.dico}.pdf"`
    );
    res.send(Buffer.from(pdfBytes));
  });

  return router;
}
