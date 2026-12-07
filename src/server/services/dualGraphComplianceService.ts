import crypto from 'node:crypto';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  NeighborComplaintRecord,
  ParcelRecord,
  QuoteLead,
} from '../../types/domain.ts';
import { haversineMeters } from './beforeAfterAuditService.ts';
import { getConnectedPgPool } from '../db/pgPool.ts';

/**
 * ARTEX-Inspired Dual-Graph Architecture for Rural Properties (`FaixaSegura` Context B.2).
 *
 * Strictly separates:
 * 1. **Asset Graph (`AssetGraphNode`, `AssetGraphEdge`)**:
 *    Multi-year, neighbor-shared physical & cadastral entities (cadastral parcels, buildings,
 *    APA water lines/points, E-REDES overhead corridors, and OrthoSeg KVM detected tree crowns /
 *    canopy propagation bridges). Deterministic node IDs remain stable across 2025, 2026, 2027...
 * 2. **Exploration / Compliance Graph (`ComplianceExplorationNode`, `ComplianceExplorationEdge`)**:
 *    Annual fire-season operational & legal lifecycle events (`SEASONAL_FGC_INSPECTION`,
 *    `GNR_GTF_NOTICE`, `MARKETPLACE_QUOTE`, `RETESTER_PROOF_VERDICT`, `ED25519_CERTIFICATE`)
 *    referenced to `AssetGraphNode.assetNodeId` + `fireSeasonYear`.
 */

export type AssetGraphNodeKind =
  | 'CADASTRAL_PARCEL'
  | 'BUILDING_STRUCTURE'
  | 'WATER_COURSE_APA'
  | 'EREDES_AERIAL_CORRIDOR'
  | 'ORTHOSEG_TREE_CROWN'
  | 'PROPAGATION_BRIDGE';

export type AssetGraphEdgeRelation =
  | 'CONTAINS_STRUCTURE'
  | 'INTERSECTS_50M_FGC_BUFFER'
  | 'BORDERS_NEIGHBOR_PARCEL'
  | 'CROSSED_BY_EREDES_CORRIDOR'
  | 'BORDERS_WATER_COURSE'
  | 'HAS_ORTHOSEG_CROWN'
  | 'CROWN_BRIDGE_TO_STRUCTURE';

export interface AssetGraphNode {
  assetNodeId: string;
  kind: AssetGraphNodeKind;
  labelPt: string;
  dico: string;
  centroidLat: number;
  centroidLon: number;
  sharedAcrossParcelIds: string[];
  attributes: Record<string, string | number | boolean | null>;
}

export interface AssetGraphEdge {
  edgeId: string;
  fromAssetNodeId: string;
  toAssetNodeId: string;
  relation: AssetGraphEdgeRelation;
  distanceMeters?: number;
}

export type ComplianceExplorationEventKind =
  | 'SEASONAL_FGC_INSPECTION'
  | 'GNR_GTF_NOTICE'
  | 'MARKETPLACE_QUOTE'
  | 'RETESTER_PROOF_VERDICT'
  | 'ED25519_CERTIFICATE';

export type ComplianceExplorationStatus =
  | 'OPEN_NON_COMPLIANT'
  | 'IN_REMEDIATION'
  | 'INCONCLUSIVE_REVIEW'
  | 'VERIFIED_COMPLIANT';

export interface ComplianceExplorationNode {
  eventNodeId: string;
  targetAssetNodeId: string;
  parcelId: string;
  fireSeasonYear: number;
  kind: ComplianceExplorationEventKind;
  status: ComplianceExplorationStatus;
  recordedAtIso: string;
  actorOrAuthority: string;
  proofHashSha256?: string;
  summaryPt: string;
  metadata: Record<string, string | number | boolean | null>;
}

export interface ComplianceExplorationEdge {
  edgeId: string;
  fromEventNodeId: string;
  toAssetNodeId: string;
  fireSeasonYear: number;
  relation: 'EVALUATES_ASSET' | 'ENFORCES_ON_ASSET' | 'MITIGATES_ASSET' | 'CERTIFIES_ASSET';
}

export interface ParcelDualGraphProjection {
  parcelId: string;
  primaryParcelAssetId: string;
  generatedAtIso: string;
  assetGraph: {
    nodes: AssetGraphNode[];
    edges: AssetGraphEdge[];
    sharedNeighborAssetCount: number;
  };
  explorationComplianceGraph: {
    activeSeasonYear: number;
    availableSeasons: number[];
    events: ComplianceExplorationNode[];
    edges: ComplianceExplorationEdge[];
    seasonComplianceSummary: Record<
      number,
      {
        totalEvents: number;
        latestStatus: ComplianceExplorationStatus;
        hasValidEd25519Certificate: boolean;
      }
    >;
  };
}

// In-memory store for custom recorded seasonal exploration events (backed by PostGIS when connected)
const recordedExplorationEventsMemory: ComplianceExplorationNode[] = [];

export function resetDualGraphMemoryForTesting(): void {
  recordedExplorationEventsMemory.length = 0;
}

function quantizeCoordKey(lat: number, lon: number, decimals = 4): string {
  return `${lat.toFixed(decimals)}_${lon.toFixed(decimals)}`;
}

export function computeCanonicalParcelAssetId(parcel: Pick<ParcelRecord, 'id' | 'dico' | 'bupiRggId' | 'matrixArticle'>): string {
  const stableRef = (parcel.bupiRggId || parcel.matrixArticle || parcel.id)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '_');
  return `asset:parcel:${parcel.dico || '0000'}:${stableRef}`;
}

export function computeBuildingAssetId(lat: number, lon: number): string {
  return `asset:building:${quantizeCoordKey(lat, lon, 4)}`;
}

function inferYearFromIso(rawIso: string | undefined, fallbackYear: number): number {
  if (!rawIso) return fallbackYear;
  const parsed = Number(String(rawIso).slice(0, 4));
  return Number.isInteger(parsed) && parsed >= 2020 && parsed <= 2035 ? parsed : fallbackYear;
}

/**
 * Projects both the shared multi-year **Asset Graph** and the seasonal **Exploration/Compliance Graph**
 * for a rural parcel and its neighboring properties within `250 m`.
 */
export function buildDualGraphProjectionForParcel(params: {
  targetParcel: ParcelRecord;
  allParcels?: ReadonlyArray<ParcelRecord>;
  certificates?: ReadonlyArray<ComplianceCertificate>;
  quotes?: ReadonlyArray<QuoteLead>;
  escrowPayments?: ReadonlyArray<EscrowPaymentRecord>;
  neighborComplaints?: ReadonlyArray<NeighborComplaintRecord>;
  extraExplorationEvents?: ReadonlyArray<ComplianceExplorationNode>;
  activeSeasonYear?: number;
}): ParcelDualGraphProjection {
  const { targetParcel } = params;
  const activeSeasonYear = params.activeSeasonYear ?? new Date().getUTCFullYear();
  const assetNodesMap = new Map<string, AssetGraphNode>();
  const assetEdgesMap = new Map<string, AssetGraphEdge>();

  const upsertAssetNode = (node: AssetGraphNode) => {
    const existing = assetNodesMap.get(node.assetNodeId);
    if (!existing) {
      assetNodesMap.set(node.assetNodeId, {
        ...node,
        sharedAcrossParcelIds: Array.from(new Set(node.sharedAcrossParcelIds)),
      });
      return;
    }
    const mergedParcels = Array.from(
      new Set([...existing.sharedAcrossParcelIds, ...node.sharedAcrossParcelIds])
    );
    assetNodesMap.set(node.assetNodeId, {
      ...existing,
      sharedAcrossParcelIds: mergedParcels,
    });
  };

  const addAssetEdge = (
    fromAssetNodeId: string,
    toAssetNodeId: string,
    relation: AssetGraphEdgeRelation,
    distanceMeters?: number
  ) => {
    const edgeId = `aedge:${fromAssetNodeId}->${toAssetNodeId}:${relation}`;
    if (!assetEdgesMap.has(edgeId)) {
      assetEdgesMap.set(edgeId, {
        edgeId,
        fromAssetNodeId,
        toAssetNodeId,
        relation,
        ...(typeof distanceMeters === 'number'
          ? { distanceMeters: Number(distanceMeters.toFixed(1)) }
          : {}),
      });
    }
  };

  const primaryParcelAssetId = computeCanonicalParcelAssetId(targetParcel);
  const targetCenter = targetParcel.buildingCenter;

  // 1. Primary Parcel Asset Node
  upsertAssetNode({
    assetNodeId: primaryParcelAssetId,
    kind: 'CADASTRAL_PARCEL',
    labelPt: `${targetParcel.label} (${targetParcel.matrixArticle})`,
    dico: targetParcel.dico,
    centroidLat: targetCenter.lat,
    centroidLon: targetCenter.lon,
    sharedAcrossParcelIds: [targetParcel.id],
    attributes: {
      bupiRggId: targetParcel.bupiRggId,
      matrixArticle: targetParcel.matrixArticle,
      areaM2: Math.round(targetParcel.spatial.totalAreaM2),
      avgSlopePct: targetParcel.avgSlopePct,
      isPriorityParish: targetParcel.isPriorityParish,
      landClass: targetParcel.landClass,
    },
  });

  // 2. Primary Building Footprint Asset Node (quantized to ~11 m grid so bordering parcels share the same building asset)
  const primaryBuildingAssetId = computeBuildingAssetId(targetCenter.lat, targetCenter.lon);
  upsertAssetNode({
    assetNodeId: primaryBuildingAssetId,
    kind: 'BUILDING_STRUCTURE',
    labelPt: `Edificação / Habitação (${targetParcel.parish})`,
    dico: targetParcel.dico,
    centroidLat: targetCenter.lat,
    centroidLon: targetCenter.lon,
    sharedAcrossParcelIds: [targetParcel.id],
    attributes: {
      fgcBufferRadiusM: 50,
      settlementBufferRadiusM: 100,
    },
  });
  addAssetEdge(primaryParcelAssetId, primaryBuildingAssetId, 'CONTAINS_STRUCTURE', 0);

  // 3. Vector Context Physical Assets (Buildings, Water Lines/Points, E-REDES Aerial Corridors)
  const vc = targetParcel.vectorContext;
  if (vc) {
    for (const bld of (vc.buildings ?? []).slice(0, 8)) {
      const firstPt = bld.footprint[0] ?? targetCenter;
      const bId = computeBuildingAssetId(firstPt.lat, firstPt.lon);
      upsertAssetNode({
        assetNodeId: bId,
        kind: 'BUILDING_STRUCTURE',
        labelPt: bld.label || `Edifício ${bld.id}`,
        dico: targetParcel.dico,
        centroidLat: firstPt.lat,
        centroidLon: firstPt.lon,
        sharedAcrossParcelIds: [targetParcel.id],
        attributes: {
          role: bld.role,
          areaM2: Math.round(bld.areaM2),
          bufferRadiusM: vc.isSettlementInterface100m ? 100 : 50,
        },
      });
      const dist = haversineMeters(targetCenter.lat, targetCenter.lon, firstPt.lat, firstPt.lon);
      addAssetEdge(
        primaryParcelAssetId,
        bId,
        bld.role === 'OWN' || dist <= 55 ? 'CONTAINS_STRUCTURE' : 'INTERSECTS_50M_FGC_BUFFER',
        dist
      );
    }

    for (const easement of (vc.easements ?? []).slice(0, 6)) {
      const midPt = easement.centerline[0] ?? targetCenter;
      if (easement.category === 'EREDES_MT_AT' || easement.category === 'REN_MAT') {
        const eredesId = `asset:eredes:${targetParcel.dico}:${quantizeCoordKey(midPt.lat, midPt.lon, 3)}`;
        upsertAssetNode({
          assetNodeId: eredesId,
          kind: 'EREDES_AERIAL_CORRIDOR',
          labelPt: easement.label || targetParcel.eredesType || 'Corredor Aéreo E-REDES',
          dico: targetParcel.dico,
          centroidLat: midPt.lat,
          centroidLon: midPt.lon,
          sharedAcrossParcelIds: [targetParcel.id],
          attributes: {
            halfWidthM: easement.bufferHalfWidthM,
            voltageClass: targetParcel.eredesType,
          },
        });
        addAssetEdge(primaryParcelAssetId, eredesId, 'CROSSED_BY_EREDES_CORRIDOR');
      }
    }

    if (vc.nearestWaterPoint) {
      const wp = vc.nearestWaterPoint;
      const waterAssetId = `asset:water:${quantizeCoordKey(wp.coordinatesWgs84.lat, wp.coordinatesWgs84.lon, 3)}`;
      upsertAssetNode({
        assetNodeId: waterAssetId,
        kind: 'WATER_COURSE_APA',
        labelPt: wp.labelPt || 'Linha de Água / Ponto de Água SGIFR',
        dico: targetParcel.dico,
        centroidLat: wp.coordinatesWgs84.lat,
        centroidLon: wp.coordinatesWgs84.lon,
        sharedAcrossParcelIds: [targetParcel.id],
        attributes: {
          waterKind: wp.kind,
          riparianProtectionDespacho675: true,
        },
      });
      addAssetEdge(
        primaryParcelAssetId,
        waterAssetId,
        'BORDERS_WATER_COURSE',
        wp.distanceToParcelEdgeM
      );
    }
  } else if (targetParcel.hasEredesLine) {
    const eredesId = `asset:eredes:${targetParcel.dico}:${quantizeCoordKey(targetCenter.lat, targetCenter.lon, 3)}`;
    upsertAssetNode({
      assetNodeId: eredesId,
      kind: 'EREDES_AERIAL_CORRIDOR',
      labelPt: targetParcel.eredesType || 'Rede Aérea MT/AT E-REDES',
      dico: targetParcel.dico,
      centroidLat: targetCenter.lat,
      centroidLon: targetCenter.lon,
      sharedAcrossParcelIds: [targetParcel.id],
      attributes: {
        halfWidthM: targetParcel.eredesType.includes('AT') ? 10 : 7,
        voltageClass: targetParcel.eredesType,
      },
    });
    addAssetEdge(primaryParcelAssetId, eredesId, 'CROSSED_BY_EREDES_CORRIDOR');
  }

  // 4. OrthoSeg KVM Detected Tree Crowns & Propagation Bridges (Persistent Physical Canopy Assets)
  const ortho = targetParcel.cvAnalysis;
  if (ortho && Array.isArray(ortho.crowns) && ortho.crowns.length > 0) {
    const crowns = ortho.crowns.slice(0, 12);
    for (const crown of crowns) {
      const crownAssetId = `asset:crown:${quantizeCoordKey(crown.centerWgs84.lat, crown.centerWgs84.lon, 5)}`;
      upsertAssetNode({
        assetNodeId: crownAssetId,
        kind: 'ORTHOSEG_TREE_CROWN',
        labelPt: `Copa Detetada OrthoSeg (${crown.speciesGroup})`,
        dico: targetParcel.dico,
        centroidLat: crown.centerWgs84.lat,
        centroidLon: crown.centerWgs84.lon,
        sharedAcrossParcelIds: [targetParcel.id],
        attributes: {
          diameterM: crown.diameterM,
          speciesGroup: crown.speciesGroup,
          zoneCode: crown.zoneCode,
          violatesSpacing: Boolean(crown.violationRulePt),
          within5mOfHouse: crown.distanceToBuildingWallM < 5,
        },
      });
      addAssetEdge(primaryParcelAssetId, crownAssetId, 'HAS_ORTHOSEG_CROWN');
      if (crown.distanceToBuildingWallM < 5) {
        addAssetEdge(
          crownAssetId,
          primaryBuildingAssetId,
          'CROWN_BRIDGE_TO_STRUCTURE',
          crown.distanceToBuildingWallM
        );
      }
    }
  } else {
    // Synthesize canonical canopy stratum asset node from parcel forestry profile
    const stratumCrownId = `asset:crown:${quantizeCoordKey(targetCenter.lat + 0.00012, targetCenter.lon + 0.00012, 4)}`;
    upsertAssetNode({
      assetNodeId: stratumCrownId,
      kind: 'ORTHOSEG_TREE_CROWN',
      labelPt: `Estrato Arbóreo/Arbustivo (${targetParcel.neighborInfo?.dominantSpecies || 'Mato Mediterrânico'})`,
      dico: targetParcel.dico,
      centroidLat: Number((targetCenter.lat + 0.00012).toFixed(6)),
      centroidLon: Number((targetCenter.lon + 0.00012).toFixed(6)),
      sharedAcrossParcelIds: [targetParcel.id],
      attributes: {
        hasProtectedOaks: targetParcel.hasProtectedOaks,
        dominantSpecies: targetParcel.neighborInfo?.dominantSpecies || 'Misto',
      },
    });
    addAssetEdge(primaryParcelAssetId, stratumCrownId, 'HAS_ORTHOSEG_CROWN', 16);
  }

  // 5. Neighboring Properties Sharing Asset Graph Nodes (<= 250 m radius)
  for (const candidate of params.allParcels ?? []) {
    if (candidate.id === targetParcel.id) continue;
    const distM = haversineMeters(
      targetCenter.lat,
      targetCenter.lon,
      candidate.buildingCenter.lat,
      candidate.buildingCenter.lon
    );
    if (distM > 250) continue;

    const neighborAssetId = computeCanonicalParcelAssetId(candidate);
    upsertAssetNode({
      assetNodeId: neighborAssetId,
      kind: 'CADASTRAL_PARCEL',
      labelPt: `Estrema Vizinha: ${candidate.label}`,
      dico: candidate.dico,
      centroidLat: candidate.buildingCenter.lat,
      centroidLon: candidate.buildingCenter.lon,
      sharedAcrossParcelIds: [targetParcel.id, candidate.id],
      attributes: {
        bupiRggId: candidate.bupiRggId,
        matrixArticle: candidate.matrixArticle,
        distanceToTargetM: Math.round(distM),
      },
    });
    addAssetEdge(primaryParcelAssetId, neighborAssetId, 'BORDERS_NEIGHBOR_PARCEL', distM);

    // If neighbor's dwelling is within 100 m, its 50 m FGC buffer is a SHARED asset obligation!
    const neighborBuildingId = computeBuildingAssetId(
      candidate.buildingCenter.lat,
      candidate.buildingCenter.lon
    );
    upsertAssetNode({
      assetNodeId: neighborBuildingId,
      kind: 'BUILDING_STRUCTURE',
      labelPt: `Edificação Vizinha (${candidate.label})`,
      dico: candidate.dico,
      centroidLat: candidate.buildingCenter.lat,
      centroidLon: candidate.buildingCenter.lon,
      sharedAcrossParcelIds:
        distM <= 105 ? [targetParcel.id, candidate.id] : [candidate.id],
      attributes: {
        fgcBufferRadiusM: 50,
        sharedBoundaryBuffer: distM <= 105,
      },
    });
    if (distM <= 105) {
      addAssetEdge(
        primaryParcelAssetId,
        neighborBuildingId,
        'INTERSECTS_50M_FGC_BUFFER',
        distM
      );
    }
  }

  // ==========================================================================
  // EXPLORATION / COMPLIANCE GRAPH (Seasonal Operational & Forensic Events)
  // ==========================================================================
  const eventsMap = new Map<string, ComplianceExplorationNode>();
  const complianceEdges: ComplianceExplorationEdge[] = [];

  const registerExplorationEvent = (
    evt: ComplianceExplorationNode,
    relation: ComplianceExplorationEdge['relation']
  ) => {
    eventsMap.set(evt.eventNodeId, evt);
    complianceEdges.push({
      edgeId: `cedge:${evt.eventNodeId}->${evt.targetAssetNodeId}:${evt.fireSeasonYear}`,
      fromEventNodeId: evt.eventNodeId,
      toAssetNodeId: evt.targetAssetNodeId,
      fireSeasonYear: evt.fireSeasonYear,
      relation,
    });
  };

  // A. Annual Satellite / Spatial FGC Inspection Baseline from NDVI History
  const latestNdvi =
    targetParcel.ndviHistory[targetParcel.ndviHistory.length - 1] ?? {
      date: `${activeSeasonYear}-05-15`,
      ndvi: 0.52,
      ndmi: 0.2,
      cloudCoverPct: 8,
    };
  const baselineYear = inferYearFromIso(latestNdvi.date, activeSeasonYear);
  registerExplorationEvent(
    {
      eventNodeId: `expl:insp:${targetParcel.id}:${baselineYear}`,
      targetAssetNodeId: primaryParcelAssetId,
      parcelId: targetParcel.id,
      fireSeasonYear: baselineYear,
      kind: 'SEASONAL_FGC_INSPECTION',
      status: latestNdvi.ndvi >= 0.48 ? 'OPEN_NON_COMPLIANT' : 'VERIFIED_COMPLIANT',
      recordedAtIso: `${latestNdvi.date.slice(0, 10)}T09:00:00.000Z`,
      actorOrAuthority: 'Sentinel-2 L2A + Motor Espacial SGIFR',
      summaryPt: `Diagnóstico sazonal ${baselineYear}: área FGC obrigatória ${Math.round(targetParcel.spatial.mandatoryCleanAreaM2)} m² (NDVI ${latestNdvi.ndvi.toFixed(2)}).`,
      metadata: {
        mandatoryCleanAreaM2: Math.round(targetParcel.spatial.mandatoryCleanAreaM2),
        ndvi: latestNdvi.ndvi,
        ndmi: latestNdvi.ndmi,
      },
    },
    'EVALUATES_ASSET'
  );

  // B. GNR / GTF / Neighbor Boundary Notices
  for (const complaint of params.neighborComplaints ?? []) {
    if (complaint.parcelId !== targetParcel.id) continue;
    const year = inferYearFromIso(complaint.issuedAt, activeSeasonYear);
    registerExplorationEvent(
      {
        eventNodeId: `expl:notice:${complaint.id}`,
        targetAssetNodeId: primaryBuildingAssetId,
        parcelId: targetParcel.id,
        fireSeasonYear: year,
        kind: 'GNR_GTF_NOTICE',
        status: 'OPEN_NON_COMPLIANT',
        recordedAtIso: complaint.issuedAt,
        actorOrAuthority: 'GTF Municipal / SEPNA-GNR',
        summaryPt: `Notificação de faixa / estrema (${complaint.reqCode}): distância à fachada ${complaint.minDistanceFacadeM} m.`,
        metadata: {
          minDistanceFacadeM: complaint.minDistanceFacadeM,
          reqCode: complaint.reqCode,
        },
      },
      'ENFORCES_ON_ASSET'
    );
  }

  // C. Marketplace Quotes & Remediation Mobilization
  for (const quote of params.quotes ?? []) {
    if (quote.parcelId !== targetParcel.id) continue;
    const recordedIso =
      quote.escrow?.adjudicatedAtIso ||
      quote.bids?.[0]?.createdAtIso ||
      `${activeSeasonYear}-05-20T10:00:00.000Z`;
    const year = inferYearFromIso(recordedIso, activeSeasonYear);
    registerExplorationEvent(
      {
        eventNodeId: `expl:quote:${quote.id}`,
        targetAssetNodeId: primaryParcelAssetId,
        parcelId: targetParcel.id,
        fireSeasonYear: year,
        kind: 'MARKETPLACE_QUOTE',
        status: 'IN_REMEDIATION',
        recordedAtIso: recordedIso,
        actorOrAuthority: quote.ownerName || 'Proprietário',
        summaryPt: `Orçamento Marketplace (${Math.round(quote.mandatoryCleanAreaM2)} m² · ${quote.bids?.length ?? 0} propostas).`,
        metadata: {
          estimatedBudgetRange: quote.estimatedBudgetRange,
          escrowStatus: quote.escrow?.status ?? 'AWAITING_BIDS',
        },
      },
      'MITIGATES_ASSET'
    );
  }

  // D. Signed Ed25519 Compliance Certificates
  for (const cert of params.certificates ?? []) {
    if (cert.parcelId !== targetParcel.id) continue;
    if (cert.certificateStatus && cert.certificateStatus !== 'VALID') continue;
    const year = inferYearFromIso(cert.issuedAt, activeSeasonYear);
    registerExplorationEvent(
      {
        eventNodeId: `expl:cert:${cert.shortCode}`,
        targetAssetNodeId: primaryParcelAssetId,
        parcelId: targetParcel.id,
        fireSeasonYear: year,
        kind: 'ED25519_CERTIFICATE',
        status: 'VERIFIED_COMPLIANT',
        recordedAtIso: cert.issuedAt,
        actorOrAuthority: `Auto Forense Ed25519 (${cert.ed25519KeyId || 'JWKS'})`,
        proofHashSha256: cert.sha256Hash,
        summaryPt: `Certificado #${cert.shortCode} válido (${Math.round(cert.cleanedAreaM2)} m² limpos).`,
        metadata: {
          shortCode: cert.shortCode,
          cleanedAreaM2: Math.round(cert.cleanedAreaM2),
          tier: cert.certificationTier ?? 'ESSENCIAL_SGIFR_50M',
        },
      },
      'CERTIFIES_ASSET'
    );
  }

  // E. Custom Recorded Exploration Events (e.g., Retester verdicts, multi-season historical audits)
  const combinedCustom = [
    ...recordedExplorationEventsMemory.filter((e) => e.parcelId === targetParcel.id),
    ...(params.extraExplorationEvents ?? []).filter((e) => e.parcelId === targetParcel.id),
  ];
  for (const evt of combinedCustom) {
    const resolvedAssetId = assetNodesMap.has(evt.targetAssetNodeId)
      ? evt.targetAssetNodeId
      : primaryParcelAssetId;
    registerExplorationEvent(
      { ...evt, targetAssetNodeId: resolvedAssetId },
      evt.kind === 'ED25519_CERTIFICATE'
        ? 'CERTIFIES_ASSET'
        : evt.kind === 'GNR_GTF_NOTICE'
          ? 'ENFORCES_ON_ASSET'
          : evt.kind === 'MARKETPLACE_QUOTE'
            ? 'MITIGATES_ASSET'
            : 'EVALUATES_ASSET'
    );
  }

  const allNodes = Array.from(assetNodesMap.values());
  const sharedNeighborAssetCount = allNodes.filter(
    (n) => n.sharedAcrossParcelIds.length > 1
  ).length;

  const sortedEvents = Array.from(eventsMap.values()).sort((a, b) =>
    a.recordedAtIso.localeCompare(b.recordedAtIso)
  );

  const seasonsSet = new Set<number>([activeSeasonYear]);
  const seasonComplianceSummary: ParcelDualGraphProjection['explorationComplianceGraph']['seasonComplianceSummary'] =
    {};

  for (const evt of sortedEvents) {
    seasonsSet.add(evt.fireSeasonYear);
    const prev = seasonComplianceSummary[evt.fireSeasonYear];
    const hasCert =
      Boolean(prev?.hasValidEd25519Certificate) ||
      (evt.kind === 'ED25519_CERTIFICATE' && evt.status === 'VERIFIED_COMPLIANT');
    seasonComplianceSummary[evt.fireSeasonYear] = {
      totalEvents: (prev?.totalEvents ?? 0) + 1,
      latestStatus: hasCert ? 'VERIFIED_COMPLIANT' : evt.status,
      hasValidEd25519Certificate: hasCert,
    };
  }

  if (!seasonComplianceSummary[activeSeasonYear]) {
    seasonComplianceSummary[activeSeasonYear] = {
      totalEvents: 0,
      latestStatus: 'OPEN_NON_COMPLIANT',
      hasValidEd25519Certificate: false,
    };
  }

  return {
    parcelId: targetParcel.id,
    primaryParcelAssetId,
    generatedAtIso: new Date().toISOString(),
    assetGraph: {
      nodes: allNodes,
      edges: Array.from(assetEdgesMap.values()),
      sharedNeighborAssetCount,
    },
    explorationComplianceGraph: {
      activeSeasonYear,
      availableSeasons: Array.from(seasonsSet).sort((a, b) => a - b),
      events: sortedEvents,
      edges: complianceEdges,
      seasonComplianceSummary,
    },
  };
}

/**
 * Records a seasonal Exploration/Compliance Graph event against a stable `AssetGraphNode`
 * without mutating historical seasons or duplicating physical Asset Graph geometry.
 */
export async function recordSeasonalExplorationEvent(input: {
  parcel: ParcelRecord;
  targetAssetNodeId?: string;
  fireSeasonYear: number;
  kind: ComplianceExplorationEventKind;
  status: ComplianceExplorationStatus;
  actorOrAuthority: string;
  summaryPt: string;
  proofHashSha256?: string;
  metadata?: Record<string, string | number | boolean | null>;
}): Promise<ComplianceExplorationNode> {
  const primaryAssetId = computeCanonicalParcelAssetId(input.parcel);
  const targetAssetNodeId = input.targetAssetNodeId?.trim() || primaryAssetId;
  const recordedAtIso = new Date().toISOString();
  const eventNodeId = `expl:${input.kind.toLowerCase()}:${input.parcel.id}:${input.fireSeasonYear}:${crypto
    .randomBytes(4)
    .toString('hex')}`;

  const node: ComplianceExplorationNode = {
    eventNodeId,
    targetAssetNodeId,
    parcelId: input.parcel.id,
    fireSeasonYear: input.fireSeasonYear,
    kind: input.kind,
    status: input.status,
    recordedAtIso,
    actorOrAuthority: input.actorOrAuthority,
    proofHashSha256: input.proofHashSha256,
    summaryPt: input.summaryPt,
    metadata: input.metadata ?? {},
  };

  recordedExplorationEventsMemory.push(node);

  const pool = await getConnectedPgPool();
  if (pool) {
    try {
      await pool.query(
        `INSERT INTO faixasegura.asset_graph_nodes (
           asset_node_id, node_kind, label_pt, dico, centroid_lat, centroid_lon, shared_parcel_ids, attributes_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
         ON CONFLICT (asset_node_id) DO UPDATE SET
           updated_at = NOW()`,
        [
          primaryAssetId,
          'CADASTRAL_PARCEL',
          input.parcel.label,
          input.parcel.dico,
          input.parcel.buildingCenter.lat,
          input.parcel.buildingCenter.lon,
          JSON.stringify([input.parcel.id]),
          JSON.stringify({
            bupiRggId: input.parcel.bupiRggId,
            matrixArticle: input.parcel.matrixArticle,
          }),
        ]
      );

      await pool.query(
        `INSERT INTO faixasegura.compliance_exploration_events (
           event_node_id, target_asset_node_id, parcel_id, fire_season_year,
           event_kind, compliance_status, actor_or_authority, proof_hash_sha256,
           summary_pt, metadata_json, recorded_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)
         ON CONFLICT (event_node_id) DO NOTHING`,
        [
          node.eventNodeId,
          node.targetAssetNodeId,
          node.parcelId,
          node.fireSeasonYear,
          node.kind,
          node.status,
          node.actorOrAuthority,
          node.proofHashSha256 ?? null,
          node.summaryPt,
          JSON.stringify(node.metadata),
          node.recordedAtIso,
        ]
      );
    } catch {
      // Keep in-memory projection active if DB migration has not yet run on transient instance
    }
  }

  return node;
}
