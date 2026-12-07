import crypto from 'node:crypto';
import express from 'express';
import { strToU8, zipSync } from 'fflate';
import type {
  ChipperPickupRequest,
  ComplianceCertificate,
  GtfTriageItem,
  LatLon,
  NeighborComplaintRecord,
  ParcelRecord,
  PirLevel,
  QuoteLead,
} from '../../types/domain.ts';
import { findMunicipalityByDico } from '../../data/portugalAdminCatalog.ts';
import { optimizeMunicipalChipperVrp } from '../../lib/chipperVrpOptimizer.ts';
import {
  buildMunicipalPmeAnnualReport,
  computeObjectiveWuiSeverityTriageQueue,
  serializeMunicipalPmeCsv,
  serializeMunicipalPmeGeoPackageBytes,
  type GtfRawInspectionCandidate,
} from '../../lib/gtfPmeAndTriageEngine.ts';
import { Type } from '@google/genai';
import { z } from 'zod';
import {
  invokeGeminiStructuredJson,
  invokePrivateOllamaJson,
} from '../services/ai/aiGatewayAndPromptGuard.ts';
import {
  generateComplianceCertificatePdf,
  generateNeighborComplaintPdf,
} from '../../lib/pdfTemplates.ts';
import { buildMunicipalGtfKml, wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';
import type { SecurityAuditRepository } from '../db/repositories/securityAuditRepository.ts';
import {
  b2bB2gScopedLimiter,
  resolveBearerActor,
  resolveTrustedClientIp,
} from '../middlewares/security.ts';
import {
  getOrInitEd25519KeyPair,
  signGtfGeometryToken,
  verifyGtfGeometryToken,
} from '../services/cryptoSigningService.ts';

export interface GtfB2gRouterDeps {
  parcelsStore: ParcelRecord[];
  certificatesStore: ComplianceCertificate[];
  neighborComplaintsStore: NeighborComplaintRecord[];
  quotesStore?: QuoteLead[];
  chipperPickupStore?: ChipperPickupRequest[];
  securityRepo?: SecurityAuditRepository;
}

function resolvePirForDico(dico: string): PirLevel {
  const muni = findMunicipalityByDico(dico);
  return muni?.basePirToday ?? 3;
}

/**
 * Computes composite municipal spatial triage priority (`0..100`) for GTF field inspection (FS2-034):
 * - Structural ICNF hazard class (1..5 -> up to 35 pts)
 * - Facade vegetation proximity (< 50 m -> up to 30 pts)
 * - Terrain slope MDT (up to 15 pts)
 * - Sentinel-2 NDVI biomass fuel load (up to 12 pts)
 * - Daily IPMA Fire Risk PIR (up to 8 pts)
 */
export function computeGtfCompositePriorityScore(params: {
  hazardLevel: 1 | 2 | 3 | 4 | 5;
  minFacadeDistanceM: number;
  slopePct: number;
  ndvi: number;
  pirLevel: PirLevel;
}): {
  score0to100: number;
  tier: 'CRITICA_IMEDIATA' | 'ALTA_PRIORIDADE' | 'MONITORIZACAO';
} {
  const hazardPts = params.hazardLevel * 7; // 7..35
  const proximityRatio = Math.max(0, Math.min(1, (50 - params.minFacadeDistanceM) / 50));
  const proximityPts = proximityRatio * 30; // 0..30
  const slopePts = Math.min(15, (Math.max(0, params.slopePct) / 35) * 15); // 0..15
  const ndviPts = Math.min(12, Math.max(0, params.ndvi) * 14); // 0..12
  const pirPts = (params.pirLevel / 5) * 8; // 1.6..8

  const score0to100 = Math.max(
    5,
    Math.min(100, Math.round(hazardPts + proximityPts + slopePts + ndviPts + pirPts))
  );
  const tier =
    score0to100 >= 75
      ? 'CRITICA_IMEDIATA'
      : score0to100 >= 52
        ? 'ALTA_PRIORIDADE'
        : 'MONITORIZACAO';
  return { score0to100, tier };
}

export function buildGtfSpatialTriageQueue(
  deps: GtfB2gRouterDeps,
  dicoFilter?: string
): GtfTriageItem[] {
  const cleanDico = dicoFilter ? dicoFilter.trim().padStart(4, '0') : '';
  const items: GtfTriageItem[] = [];

  // 1. Formal Neighbor Non-Compliance Complaints (highest legal urgency — Art. 57.º & 58.º DL 82/2021)
  for (const nc of deps.neighborComplaintsStore) {
    const dico = nc.dicofre.slice(0, 4);
    if (cleanDico && dico !== cleanDico) continue;
    const anchorParcel = deps.parcelsStore.find((p) => p.id === nc.parcelId);
    const hazardLevel = anchorParcel?.hazardLevel ?? 4;
    const slopePct = anchorParcel?.avgSlopePct ?? 22;
    const pirLevel = resolvePirForDico(dico);

    const { score0to100, tier } = computeGtfCompositePriorityScore({
      hazardLevel,
      minFacadeDistanceM: nc.minDistanceFacadeM,
      slopePct,
      ndvi: nc.neighborNdvi,
      pirLevel,
    });
    const sig = nc.signedGtfSig || signGtfGeometryToken(nc.reqCode);

    items.push({
      shortCode: nc.reqCode,
      kind: 'NEIGHBOR_COMPLAINT',
      municipality: nc.municipality,
      parish: nc.parish,
      dico,
      dicofre: nc.dicofre,
      priorityScore0to100: Math.min(100, score0to100 + 8),
      priorityTier: score0to100 + 8 >= 75 ? 'CRITICA_IMEDIATA' : tier,
      hazardLevel,
      pirLevel,
      minFacadeDistanceM: nc.minDistanceFacadeM,
      slopePct,
      ndvi: nc.neighborNdvi,
      centroidWgs84: nc.neighborCentroidWgs84,
      centroidPtTm06: nc.neighborCentroidPtTm06,
      legalBasisPt: 'Art.º 57.º e 58.º DL n.º 82/2021 — Vistoria GTF p/ Execução Coerciva Municipal',
      qgisZipDownloadPath: `/api/v1/gtf/${encodeURIComponent(nc.reqCode)}/package.zip?sig=${encodeURIComponent(sig)}`,
      issuedAtIso: nc.issuedAt,
    });
  }

  // 2. Monitored High-Risk Rural Parcels & Neighbor Interfaces
  for (const parcel of deps.parcelsStore) {
    if (cleanDico && parcel.dico !== cleanDico) continue;
    const pirLevel = resolvePirForDico(parcel.dico);
    const latestNdvi =
      parcel.ndviHistory[parcel.ndviHistory.length - 1]?.ndvi ?? parcel.neighborInfo.ndvi;
    const minDist = parcel.spatial.neighborMinDistanceM;

    const { score0to100, tier } = computeGtfCompositePriorityScore({
      hazardLevel: parcel.hazardLevel,
      minFacadeDistanceM: minDist,
      slopePct: parcel.avgSlopePct,
      ndvi: latestNdvi,
      pirLevel,
    });

    const matchedCert = deps.certificatesStore.find((c) => c.parcelId === parcel.id);
    const shortCode = matchedCert ? matchedCert.shortCode : `GTF-${parcel.dico}-${parcel.id.slice(-4).toUpperCase()}`;
    const sig = signGtfGeometryToken(shortCode);

    items.push({
      shortCode,
      kind: matchedCert ? 'COMPLIANCE_CERTIFICATE' : 'HIGH_RISK_PARCEL',
      municipality: parcel.municipality,
      parish: parcel.parish,
      dico: parcel.dico,
      dicofre: parcel.dicofre,
      priorityScore0to100: matchedCert ? Math.max(15, score0to100 - 25) : score0to100,
      priorityTier: matchedCert ? 'MONITORIZACAO' : tier,
      hazardLevel: parcel.hazardLevel,
      pirLevel,
      minFacadeDistanceM: minDist,
      slopePct: parcel.avgSlopePct,
      ndvi: latestNdvi,
      centroidWgs84: parcel.spatial.centroidWgs84,
      centroidPtTm06: parcel.spatial.centroidPtTm06,
      legalBasisPt: matchedCert
        ? `Auto Preventivo #${matchedCert.shortCode} Verificado (Art.º 49.º DL 82/2021 + Despacho 675/2026)`
        : 'Triagem Preventiva Faixa Secundária 50 m / 100 m (Despacho n.º 3440/2026)',
      qgisZipDownloadPath: `/api/v1/gtf/${encodeURIComponent(shortCode)}/package.zip?sig=${encodeURIComponent(sig)}`,
      issuedAtIso: matchedCert?.issuedAt ?? parcel.updatedAtIso ?? new Date().toISOString(),
    });
  }

  return items.sort((a, b) => b.priorityScore0to100 - a.priorityScore0to100);
}

function projectRingToEpsg3763(ring: LatLon[]): Array<[number, number]> {
  const projected: Array<[number, number]> = ring.map((pt) => {
    const c = wgs84ToPtTm06(pt);
    return [Number(c.x.toFixed(2)), Number(c.y.toFixed(2))];
  });
  if (
    projected.length > 0 &&
    (projected[0][0] !== projected[projected.length - 1][0] ||
      projected[0][1] !== projected[projected.length - 1][1])
  ) {
    projected.push([projected[0][0], projected[0][1]]);
  }
  return projected;
}

/**
 * Builds the 1-click Municipal QGIS `.zip` Dossier (`GET /api/v1/gtf/:shortCode/package.zip`, FS2-034)
 * containing:
 * 1. Official A4 PDF (`01_documento_oficial_<shortCode>.pdf`)
 * 2. Official metric `EPSG:3763` GeoJSON (`02_geometria_epsg3763.geojson`)
 * 3. `WGS84` KML (`03_geometria_wgs84.kml`)
 * 4. Geotagged EXIF & Ed25519 forensic manifest (`evidencias_georreferenciadas/manifesto_exif_ed25519.json`)
 * 5. Municipal QGIS quick-import guide (`LEIAME_QGIS_GTF.txt`)
 */
export async function buildGtfQgisZipPackage(params: {
  deps: GtfB2gRouterDeps;
  shortCode: string;
  appBaseUrl: string;
}): Promise<{
  filename: string;
  zipBytes: Uint8Array;
}> {
  const cleanCode = params.shortCode.trim().toUpperCase();
  const keys = getOrInitEd25519KeyPair();

  const complaint = params.deps.neighborComplaintsStore.find(
    (nc) => nc.reqCode.toUpperCase() === cleanCode
  );
  const certificate = params.deps.certificatesStore.find(
    (c) => c.shortCode.toUpperCase() === cleanCode
  );
  const parcelBySuffix = params.deps.parcelsStore.find(
    (p) => `GTF-${p.dico}-${p.id.slice(-4).toUpperCase()}` === cleanCode
  );
  const anchorParcel =
    (complaint ? params.deps.parcelsStore.find((p) => p.id === complaint.parcelId) : undefined) ??
    (certificate ? params.deps.parcelsStore.find((p) => p.id === certificate.parcelId) : undefined) ??
    parcelBySuffix ??
    params.deps.parcelsStore[0];

  if (!complaint && !certificate && !anchorParcel) {
    const notFoundErr = new Error(`Processo GTF #${cleanCode} não encontrado.`) as Error & {
      statusCode?: number;
    };
    notFoundErr.statusCode = 404;
    throw notFoundErr;
  }

  let pdfBytes: Uint8Array;
  let pdfName: string;

  if (complaint) {
    pdfBytes = await generateNeighborComplaintPdf(complaint, params.appBaseUrl);
    pdfName = `01_requerimento_fiscalizacao_${cleanCode}.pdf`;
  } else if (certificate) {
    pdfBytes = await generateComplianceCertificatePdf(certificate, params.appBaseUrl);
    pdfName = `01_auto_conformidade_${cleanCode}.pdf`;
  } else {
    const syntheticComplaint: NeighborComplaintRecord = {
      id: `gtf-triage-${anchorParcel.id}`,
      reqCode: cleanCode,
      parcelId: anchorParcel.id,
      municipality: anchorParcel.municipality,
      parish: anchorParcel.parish,
      dicofre: anchorParcel.dicofre,
      complainantName: 'Gabinete Técnico Florestal Municipal (Triagem Preventiva)',
      complainantNif: '500000000',
      complainantAddress: `${anchorParcel.parish}, ${anchorParcel.municipality}`,
      complainantPhone: '210000000',
      complainantEmail: 'gtf@municipio.pt',
      minDistanceFacadeM: anchorParcel.spatial.neighborMinDistanceM,
      confrontationSide: anchorParcel.spatial.neighborDirection,
      shrubHeightM: anchorParcel.neighborInfo.shrubHeightM,
      dominantSpecies: anchorParcel.neighborInfo.dominantSpecies,
      neighborNdvi: anchorParcel.neighborInfo.ndvi,
      hazardClassLabel: `Perigosidade Estrutural Nível ${anchorParcel.hazardLevel}/5`,
      formalPetitionText:
        `Ficha técnica de triagem espacial preventiva gerada para inspeção do Gabinete Técnico Florestal de ${anchorParcel.municipality} ao abrigo do Decreto-Lei n.º 82/2021, Despacho n.º 675/2026 e Despacho n.º 3440/2026.`,
      neighborCentroidWgs84: anchorParcel.spatial.centroidWgs84,
      neighborCentroidPtTm06: anchorParcel.spatial.centroidPtTm06,
      neighborPolygon: anchorParcel.spatial.polygons.neighborRiskParcel,
      buildingPolygon: anchorParcel.spatial.polygons.buildingFootprint,
      signedGtfSig: signGtfGeometryToken(cleanCode),
      issuedAt: new Date().toISOString(),
    };
    pdfBytes = await generateNeighborComplaintPdf(syntheticComplaint, params.appBaseUrl);
    pdfName = `01_ficha_triagem_gtf_${cleanCode}.pdf`;
  }

  const primaryPolygonWgs84 = complaint
    ? complaint.neighborPolygon
    : anchorParcel!.vertices;
  const buildingPolygonWgs84 = complaint
    ? complaint.buildingPolygon
    : anchorParcel!.spatial.polygons.buildingFootprint;

  const geojsonEpsg3763 = {
    type: 'FeatureCollection',
    name: `faixasegura_gtf_${cleanCode.toLowerCase()}_epsg3763`,
    crs: {
      type: 'name',
      properties: { name: 'urn:ogc:def:crs:EPSG::3763' },
    },
    features: [
      {
        type: 'Feature',
        properties: {
          codigo_processo: cleanCode,
          municipio: complaint?.municipality ?? certificate?.municipality ?? anchorParcel!.municipality,
          freguesia: complaint?.parish ?? certificate?.parish ?? anchorParcel!.parish,
          dicofre: complaint?.dicofre ?? certificate?.dicofre ?? anchorParcel!.dicofre,
          camada: complaint ? 'PREDIO_CONFINANTE_INFRACAO' : 'PARCELA_MONITORIZADA_SGIFR',
          cota_fachada_m: complaint?.minDistanceFacadeM ?? anchorParcel?.spatial.neighborMinDistanceM ?? 50,
          ndvi_sentinel2: complaint?.neighborNdvi ?? anchorParcel?.neighborInfo.ndvi ?? 0.35,
          area_limpeza_obrigatoria_m2:
            certificate?.cleanedAreaM2 ?? anchorParcel?.spatial.mandatoryCleanAreaM2 ?? 0,
          diploma_legal: 'DL 82/2021 + Despacho 675/2026 + Despacho 3440/2026',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [projectRingToEpsg3763(primaryPolygonWgs84)],
        },
      },
      {
        type: 'Feature',
        properties: {
          codigo_processo: cleanCode,
          camada: 'EDIFICACAO_RECETOR_SENSIVEL',
          faixa_obrigatoria_m: anchorParcel?.landClass === 'AGRICULTURE' ? 10 : 50,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [projectRingToEpsg3763(buildingPolygonWgs84)],
        },
      },
    ],
  };

  const kmlWgs84 = buildMunicipalGtfKml({
    reqCode: cleanCode,
    municipality: complaint?.municipality ?? certificate?.municipality ?? anchorParcel!.municipality,
    minDistanceFacadeM: complaint?.minDistanceFacadeM ?? anchorParcel?.spatial.neighborMinDistanceM ?? 50,
    neighborPolygon: primaryPolygonWgs84,
  });

  const evidenceManifest = {
    schema: 'FAIXASEGURA_GTF_EVIDENCE_MANIFEST_2026_V1',
    shortCode: cleanCode,
    crsOfficial: 'EPSG:3763 (ETRS89 / PT-TM06)',
    ed25519KeyId: certificate?.ed25519KeyId ?? keys.keyId,
    ed25519PublicKeyPem: certificate?.ed25519PublicKeyPem ?? keys.publicKeySpkiPem,
    ed25519Signature: certificate?.ed25519Signature ?? null,
    sha256Hash: certificate?.sha256Hash ?? null,
    gtfHmacToken: signGtfGeometryToken(cleanCode),
    geotaggedPhotos: (certificate?.photos ?? []).map((ph) => ({
      id: ph.id,
      stage: ph.stage,
      takenAtIso: ph.takenAt,
      wgs84: { lat: ph.lat, lon: ph.lon },
      ptTm06: wgs84ToPtTm06({ lat: ph.lat, lon: ph.lon }),
      azimuthDeg: ph.azimuthDeg,
      azimuthCardinal: ph.azimuthCardinal,
      aiAuditPassed: ph.aiAuditPassed,
      aiNotes: ph.aiNotes,
    })),
    generatedAtUtc: new Date().toISOString(),
  };

  const qgisReadme = [
    `DOSSIÊ SIG MUNICIPAL GTF / GNR SEPNA — PROCESSO #${cleanCode}`,
    '========================================================================',
    'INSTRUÇÕES DE ABERTURA EM 1 CLIQUE NO QGIS (>= 3.28 LTR):',
    '1. Extraia este ficheiro .ZIP para uma pasta de processo municipal;',
    '2. Arraste `02_geometria_epsg3763.geojson` diretamente para o ecrã do QGIS:',
    '   - Sistema de Referência Oficial: ETRS89 / Portugal TM06 (EPSG:3763, métrico);',
    '   - Compatível com ortofotos DGT 25 cm, Cadastro Predial OGC e Carta de Perigosidade ICNF;',
    '3. Para visualização em Google Earth / tablet de patrulha, abra `03_geometria_wgs84.kml`;',
    `4. Consulte o auto/requerimento assinado em \`${pdfName}\` e a telemetria EXIF/Ed25519 em`,
    '   `evidencias_georreferenciadas/manifesto_exif_ed25519.json`.',
    '',
  ].join('\n');

  const filesMap: Record<string, Uint8Array> = {
    [pdfName]: pdfBytes,
    '02_geometria_epsg3763.geojson': strToU8(JSON.stringify(geojsonEpsg3763, null, 2)),
    '03_geometria_wgs84.kml': strToU8(kmlWgs84),
    'evidencias_georreferenciadas/manifesto_exif_ed25519.json': strToU8(
      JSON.stringify(evidenceManifest, null, 2)
    ),
    'LEIAME_QGIS_GTF.txt': strToU8(qgisReadme),
  };

  return {
    filename: `${cleanCode}_Dossie_QGIS_GTF_EPSG3763.zip`,
    zipBytes: zipSync(filesMap),
  };
}

export function createGtfB2gRouter(deps: GtfB2gRouterDeps): express.Router {
  const router = express.Router();

  async function verifyB2gAccessAndAudit(params: {
    req: express.Request;
    res: express.Response;
    targetDico?: string;
    resourceId: string;
    actionLabelPt: string;
    hasValidHmacSig?: boolean;
  }): Promise<{ authorized: boolean; actorLabel: string; forcedDicoScope?: string }> {
    const { req, res } = params;
    const rawApiKey =
      (typeof req.headers['x-gtf-api-key'] === 'string' && req.headers['x-gtf-api-key']) ||
      (typeof req.headers['x-b2g-api-key'] === 'string' && req.headers['x-b2g-api-key']) ||
      undefined;

    let actorLabel = 'gtf-portal-authenticated';
    let forcedDicoScope: string | undefined;

    if (rawApiKey && deps.securityRepo) {
      const requestedDico = params.targetDico ? params.targetDico.trim().padStart(4, '0') : '*';
      const keyCheck = await deps.securityRepo.verifyScopedApiKey({
        providedKey: rawApiKey,
        requiredScope: `b2g:dico:${requestedDico}`,
        targetDico: params.targetDico ? params.targetDico.trim().padStart(4, '0') : undefined,
      });
      if (!keyCheck.valid) {
        const status =
          keyCheck.reason === 'API_KEY_DICO_FORBIDDEN' || keyCheck.reason === 'API_KEY_SCOPE_FORBIDDEN'
            ? 403
            : 401;
        res.status(status).json({
          error:
            status === 403
              ? `Chave API B2G sem permissão para o município DICO ${requestedDico}.`
              : 'Chave X-GTF-Api-Key inválida.',
          code: keyCheck.reason || 'B2G_API_KEY_INVALID',
        });
        return { authorized: false, actorLabel: '' };
      }
      actorLabel = `b2g:${keyCheck.keyId}`;
      forcedDicoScope = keyCheck.dicoScope;
    } else if (!params.hasValidHmacSig) {
      const bearerActor = await resolveBearerActor(req.headers.authorization);
      if (bearerActor) {
        actorLabel = bearerActor.uid;
      } else if (process.env.GTF_B2G_API_KEYS?.trim()) {
        res.status(401).json({
          error: 'Autenticação B2G obrigatória (X-GTF-Api-Key com escopo municipal ou sessão autenticada).',
          code: 'B2G_AUTH_REQUIRED',
        });
        return { authorized: false, actorLabel: '' };
      }
    } else {
      actorLabel = 'gtf-signed-token';
    }

    if (deps.securityRepo) {
      const ipHash = crypto
        .createHash('sha256')
        .update(resolveTrustedClientIp(req), 'utf8')
        .digest('hex');
      await deps.securityRepo.recordAuditEventTransactional({
        actorUid: actorLabel,
        eventType: 'B2G_GTF_QUERIED',
        resourceId: params.resourceId,
        summaryPt: `${params.actionLabelPt} por ${actorLabel}.`,
        ipHash,
      });
    }

    return { authorized: true, actorLabel, forcedDicoScope };
  }

  // Priority spatial triage queue for Municipal GTF technicians (FS2-034, FS3-004)
  router.get('/triage', b2bB2gScopedLimiter, async (req, res) => {
    const queryDico = typeof req.query.dico === 'string' && req.query.dico.trim() ? req.query.dico.trim() : undefined;
    const authCheck = await verifyB2gAccessAndAudit({
      req,
      res,
      targetDico: queryDico,
      resourceId: queryDico ? `gtf-triage:${queryDico}` : 'gtf-triage:all',
      actionLabelPt: `Consulta fila espacial GTF (${queryDico ? `DICO ${queryDico}` : 'nacional'})`,
    });
    if (!authCheck.authorized) return;

    const effectiveDico = queryDico ?? authCheck.forcedDicoScope;
    const tierFilter = typeof req.query.tier === 'string' ? req.query.tier.toUpperCase() : undefined;
    let items = buildGtfSpatialTriageQueue(deps, effectiveDico);
    if (tierFilter && tierFilter !== 'ALL') {
      items = items.filter((item) => item.priorityTier === tierFilter);
    }

    res.json({
      generatedAtIso: new Date().toISOString(),
      crsOfficial: 'EPSG:3763',
      dicoScopeApplied: effectiveDico ?? null,
      totalItems: items.length,
      criticalCount: items.filter((i) => i.priorityTier === 'CRITICA_IMEDIATA').length,
      highPriorityCount: items.filter((i) => i.priorityTier === 'ALTA_PRIORIDADE').length,
      items,
    });
  });

  // Capacitated VRP + 2-opt Municipal Slash Chipper Route Optimizer (`GET /api/v1/gtf/chipper-vrp-route`, FS3-056)
  router.get('/chipper-vrp-route', b2bB2gScopedLimiter, async (req, res) => {
    const queryDico =
      typeof req.query.dico === 'string' && req.query.dico.trim()
        ? req.query.dico.trim().padStart(4, '0')
        : undefined;
    const queryDicofre =
      typeof req.query.dicofre === 'string' && req.query.dicofre.trim()
        ? req.query.dicofre.trim()
        : undefined;

    const authCheck = await verifyB2gAccessAndAudit({
      req,
      res,
      targetDico: queryDico ?? (queryDicofre ? queryDicofre.slice(0, 4) : undefined),
      resourceId: queryDicofre
        ? `gtf-vrp:${queryDicofre}`
        : queryDico
          ? `gtf-vrp:${queryDico}`
          : 'gtf-vrp:default',
      actionLabelPt: `Otimização VRP 2-opt do camião destroçador (${queryDicofre || queryDico || 'municipal'})`,
    });
    if (!authCheck.authorized) return;

    const effectiveDico =
      queryDico ??
      authCheck.forcedDicoScope ??
      (queryDicofre ? queryDicofre.slice(0, 4) : undefined) ??
      deps.parcelsStore[0]?.dico ??
      '1111';
    const muni = findMunicipalityByDico(effectiveDico);
    const municipalityName = muni?.name ?? deps.parcelsStore[0]?.municipality ?? 'Sintra';
    const depotWgs84 = muni?.defaultCenter ?? deps.parcelsStore[0]?.spatial.centroidWgs84 ?? {
      lat: 38.7984,
      lon: -9.4621,
    };
    const truckCapacityM3 = Math.max(4, Math.min(80, Number(req.query.truckCapacityM3) || 18));
    const skipLiveOsrm = req.query.skipLiveOsrm === '1' || req.query.skipLiveOsrm === 'true';

    const realRequests = (deps.chipperPickupStore ?? []).filter(
      (r) => !r.id.startsWith('chipper-seed-')
    );
    const plan = await optimizeMunicipalChipperVrp({
      requests: realRequests,
      municipality: municipalityName,
      dico: effectiveDico,
      dicofre: queryDicofre,
      depotWgs84,
      depotLabelPt: `Estaleiro Municipal / Junta (${municipalityName})`,
      truckCapacityM3,
      skipLiveOsrm,
    });
    res.json(plan);
  });

  // =========================================================================
  // FS3-060: Municipal Annual PME Execution Report (AGIF / ICNF SGIFR)
  // JSON + Official CSV + OGC GeoPackage (.gpkg in EPSG:3763)
  // =========================================================================
  const resolvePmeContext = async (req: express.Request, res: express.Response, fmtLabel: string) => {
    const rawDico =
      typeof req.query.dico === 'string' && /^\d{4}$/.test(req.query.dico.trim())
        ? req.query.dico.trim()
        : undefined;
    const authCheck = await verifyB2gAccessAndAudit({
      req,
      res,
      targetDico: rawDico,
      resourceId: `gtf-pme:${rawDico || 'default'}`,
      actionLabelPt: `Relatório Anual PME SGIFR ${fmtLabel} (${rawDico || 'municipal'})`,
    });
    if (!authCheck.authorized) return null;

    const effectiveDico =
      rawDico ??
      authCheck.forcedDicoScope ??
      deps.parcelsStore[0]?.dico ??
      '1009';
    const muni = findMunicipalityByDico(effectiveDico);
    const municipalityName = muni?.name ?? deps.parcelsStore[0]?.municipality ?? 'Marinha Grande';
    const yearRaw = Number(req.query.year);
    const reportingYear =
      Number.isInteger(yearRaw) && yearRaw >= 2024 && yearRaw <= 2035
        ? yearRaw
        : new Date().getUTCFullYear();

    const pmeQuotes = (deps.quotesStore ?? []).map((q) => {
      const p = deps.parcelsStore.find((item) => item.id === q.parcelId);
      const resolvedStatus =
        q.escrow?.status === 'COMPLETED_100_RELEASED'
          ? ('COMPLETED_100_RELEASED' as const)
          : q.escrow?.status === 'ADJUDICATED_30_HELD'
            ? ('ADJUDICATED_30_HELD' as const)
            : q.status;
      return {
        parcelId: q.parcelId,
        dicofre: p?.dicofre,
        parish: p?.parish,
        cleanedAreaM2: p?.spatial.mandatoryCleanAreaM2 ?? q.mandatoryCleanAreaM2,
        status: resolvedStatus,
      };
    });

    const report = buildMunicipalPmeAnnualReport({
      dico: effectiveDico,
      municipality: municipalityName,
      reportingYear,
      parcels: deps.parcelsStore,
      certificates: deps.certificatesStore,
      quotes: pmeQuotes,
    });
    return { report, effectiveDico };
  };

  router.get('/pme-report', b2bB2gScopedLimiter, async (req, res) => {
    const ctx = await resolvePmeContext(req, res, 'JSON');
    if (!ctx) return;
    res.json(ctx.report);
  });

  router.get('/pme-report.csv', b2bB2gScopedLimiter, async (req, res) => {
    const ctx = await resolvePmeContext(req, res, 'CSV');
    if (!ctx) return;
    const csv = serializeMunicipalPmeCsv(ctx.report);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="pme-sgifr-${ctx.effectiveDico}-${ctx.report.reportingYear}.csv"`
    );
    res.send(csv);
  });

  router.get('/pme-report.gpkg', b2bB2gScopedLimiter, async (req, res) => {
    const ctx = await resolvePmeContext(req, res, 'GPKG EPSG:3763');
    if (!ctx) return;
    const gpkgBytes = serializeMunicipalPmeGeoPackageBytes({
      report: ctx.report,
      parcels: deps.parcelsStore,
    });
    res.setHeader('Content-Type', 'application/geopackage+sqlite3');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="pme-sgifr-${ctx.effectiveDico}-${ctx.report.reportingYear}-epsg3763.gpkg"`
    );
    res.setHeader('Content-Length', String(gpkgBytes.byteLength));
    res.send(Buffer.from(gpkgBytes));
  });

  // =========================================================================
  // FS3-065: Objective WUI Severity Index (0–100) & 3-Line AI Executive Triage
  // =========================================================================
  const TriageBriefZod = z.object({
    line1: z.string().min(8).max(240),
    line2: z.string().min(8).max(240),
    line3: z.string().min(8).max(240),
  });

  router.get('/ai-triage-queue', b2bB2gScopedLimiter, async (req, res) => {
    const rawDico =
      typeof req.query.dico === 'string' && /^\d{4}$/.test(req.query.dico.trim())
        ? req.query.dico.trim()
        : undefined;
    const authCheck = await verifyB2gAccessAndAudit({
      req,
      res,
      targetDico: rawDico,
      resourceId: `gtf-ai-triage:${rawDico || 'default'}`,
      actionLabelPt: `Triagem IA de Vistorias WUI 0-100 (${rawDico || 'municipal'})`,
    });
    if (!authCheck.authorized) return;

    const effectiveDico = rawDico ?? authCheck.forcedDicoScope;
    const candidates: GtfRawInspectionCandidate[] = [];

    for (const p of deps.parcelsStore) {
      if (effectiveDico && p.dico !== effectiveDico) continue;
      const hasCert = deps.certificatesStore.some(
        (c) =>
          c.parcelId === p.id &&
          c.certificateStatus !== 'REVOKED_BY_OWNER' &&
          c.certificateStatus !== 'REDACTED_GDPR_ART17'
      );
      const latestNdvi =
        p.ndviHistory.length > 0
          ? p.ndviHistory[p.ndviHistory.length - 1].ndvi
          : p.neighborInfo.ndvi;
      candidates.push({
        parcelId: p.id,
        bupiId: p.bupiRggId,
        label: p.label,
        parish: p.parish,
        dicofre: p.dicofre,
        dico: p.dico,
        status: hasCert ? 'VERIFIED_CERT' : 'PENDING_INSPECTION',
        mandatoryAreaM2: p.spatial.mandatoryCleanAreaM2,
        nearestBuildingDistanceM: Math.max(1.5, p.spatial.neighborMinDistanceM),
        icnfHazardClass1to5: p.hazardLevel,
        currentSentinelNdvi: latestNdvi,
        polygonWgs84: p.vertices,
      });
    }

    for (const nc of deps.neighborComplaintsStore) {
      const ncDico = nc.dicofre.slice(0, 4);
      if (effectiveDico && ncDico !== effectiveDico) continue;
      if (candidates.some((c) => c.parcelId === nc.parcelId)) continue;
      candidates.push({
        parcelId: nc.parcelId,
        bupiId: nc.reqCode,
        label: `Reclamação Confinante #${nc.reqCode}`,
        parish: nc.parish,
        dicofre: nc.dicofre,
        dico: ncDico,
        status: 'NEIGHBOR_COMPLAINT',
        mandatoryAreaM2: 1850,
        nearestBuildingDistanceM: Math.max(1.5, nc.minDistanceFacadeM),
        icnfHazardClass1to5: 4,
        currentSentinelNdvi: nc.neighborNdvi,
        polygonWgs84: nc.neighborPolygon,
      });
    }

    const queue = computeObjectiveWuiSeverityTriageQueue(candidates);

    // Optional AI executive enrichment on #1 critical WUI inspection item when requested (`?enrichAi=1`)
    if (req.query.enrichAi === '1' && queue.length > 0) {
      const top = queue[0];
      const sysPrompt =
        'És um engenheiro florestal coordenador de GTF Municipal (SGIFR DL 82/2021 e Despacho 675/2026). Sintetiza em exatamente 3 frases curtas (line1, line2, line3) o motivo objetivo da prioridade de vistoria e a ação coerciva/preventiva recomendada, apenas em JSON válido.';
      const usrPrompt = `Prédio ${top.bupiId} (${top.parish}): Índice Severidade WUI ${top.objectiveWuiSeverityScore0to100}/100, habitação a ${top.factorBreakdown.nearestBuildingDistanceM} m, Perigosidade ICNF ${top.factorBreakdown.icnfHazardClass1to5}/5, NDVI Sentinel-2 ${top.factorBreakdown.currentSentinelNdvi.toFixed(2)}, recorrência histórica 40 anos: ${top.factorBreakdown.historicalFireRecurrence40y} incêndios.`;

      const ollamaBrief = await invokePrivateOllamaJson({
        systemPrompt: sysPrompt,
        userPrompt: usrPrompt,
        zodSchema: TriageBriefZod,
        jsonSchemaFormat: {
          type: 'object',
          properties: {
            line1: { type: 'string' },
            line2: { type: 'string' },
            line3: { type: 'string' },
          },
          required: ['line1', 'line2', 'line3'],
        },
      });
      if (ollamaBrief.ok) {
        top.executiveBrief3LinesPt = [
          ollamaBrief.data.line1,
          ollamaBrief.data.line2,
          ollamaBrief.data.line3,
        ];
        top.inferenceSource = 'OLLAMA_PRIVATE';
      } else if (process.env.GEMINI_API_KEY?.trim()) {
        try {
          const gemBrief = await invokeGeminiStructuredJson({
            systemInstruction: sysPrompt,
            userText: usrPrompt,
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                line1: { type: Type.STRING },
                line2: { type: Type.STRING },
                line3: { type: Type.STRING },
              },
              required: ['line1', 'line2', 'line3'],
            },
            zodSchema: TriageBriefZod,
          });
          top.executiveBrief3LinesPt = [gemBrief.line1, gemBrief.line2, gemBrief.line3];
          top.inferenceSource = 'GEMINI_CLOUD';
        } catch {
          // Keep deterministic 3-line executive brief
        }
      }
    }

    res.json({
      generatedAtIso: new Date().toISOString(),
      dicoScope: effectiveDico ?? 'ALL',
      totalQueuedItems: queue.length,
      immediate48hCount: queue.filter((i) => i.triageTier === 'PRIORIDADE_1_IMEDIATA_48H').length,
      items: queue,
    });
  });

  // 1-Click Binary ZIP Package for Municipal QGIS & GNR/SEPNA (`GET /api/v1/gtf/:shortCode/package.zip`)
  router.get('/:shortCode/package.zip', b2bB2gScopedLimiter, async (req, res) => {
    const shortCode = String(req.params.shortCode || '').trim().toUpperCase();
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;
    if (sig && !verifyGtfGeometryToken(shortCode, sig)) {
      res.status(403).json({
        error: 'Assinatura criptográfica do pacote ZIP GTF inválida.',
      });
      return;
    }

    const complaint = deps.neighborComplaintsStore.find((nc) => nc.reqCode.toUpperCase() === shortCode);
    const cert = deps.certificatesStore.find((c) => c.shortCode.toUpperCase() === shortCode);
    const inferredDico = complaint?.dicofre.slice(0, 4) ?? cert?.dicofre.slice(0, 4);

    const authCheck = await verifyB2gAccessAndAudit({
      req,
      res,
      targetDico: inferredDico,
      resourceId: shortCode,
      actionLabelPt: `Exportação dossiê QGIS .ZIP (#${shortCode})`,
      hasValidHmacSig: Boolean(sig),
    });
    if (!authCheck.authorized) return;

    try {
      const protocol = req.protocol || 'http';
      const host = req.get('host') || 'localhost:3000';
      const appBaseUrl = (process.env.APP_URL || `${protocol}://${host}`).replace(/\/$/, '');
      const { filename, zipBytes } = await buildGtfQgisZipPackage({
        deps,
        shortCode,
        appBaseUrl,
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(zipBytes.byteLength));
      res.send(Buffer.from(zipBytes));
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode ?? 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Erro ao compilar pacote ZIP QGIS para o GTF.',
      });
    }
  });

  // Signed Single-Vector Download (`GET /api/v1/gtf/:shortCode/geometry?format=kml|geojson`, FS-033)
  router.get('/:shortCode/geometry', b2bB2gScopedLimiter, async (req, res) => {
    const shortCode = String(req.params.shortCode || '').trim().toUpperCase();
    const format = String(req.query.format || 'geojson').trim().toLowerCase();
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;
    if (sig && !verifyGtfGeometryToken(shortCode, sig)) {
      res.status(403).json({
        error: 'Assinatura criptográfica do pacote geométrico GTF inválida.',
      });
      return;
    }

    const complaint = deps.neighborComplaintsStore.find(
      (nc) => nc.reqCode.toUpperCase() === shortCode
    );
    const certificate = deps.certificatesStore.find(
      (c) => c.shortCode.toUpperCase() === shortCode
    );
    const anchorParcel =
      (complaint ? deps.parcelsStore.find((p) => p.id === complaint.parcelId) : undefined) ??
      (certificate ? deps.parcelsStore.find((p) => p.id === certificate.parcelId) : undefined) ??
      deps.parcelsStore[0];

    if (!complaint && !anchorParcel) {
      res.status(404).json({ error: `Geometria GTF #${shortCode} não encontrada.` });
      return;
    }

    const inferredDico = complaint?.dicofre.slice(0, 4) ?? anchorParcel?.dico;
    const authCheck = await verifyB2gAccessAndAudit({
      req,
      res,
      targetDico: inferredDico,
      resourceId: shortCode,
      actionLabelPt: `Exportação vetorial GTF ${format.toUpperCase()} (#${shortCode})`,
      hasValidHmacSig: Boolean(sig),
    });
    if (!authCheck.authorized) return;

    const ringWgs84 = complaint ? complaint.neighborPolygon : anchorParcel!.vertices;
    const buildingWgs84 = complaint
      ? complaint.buildingPolygon
      : anchorParcel!.spatial.polygons.buildingFootprint;

    if (format === 'kml') {
      const kmlTarget: NeighborComplaintRecord =
        complaint ?? {
          id: `gtf-geom-${anchorParcel!.id}`,
          reqCode: shortCode,
          parcelId: anchorParcel!.id,
          municipality: anchorParcel!.municipality,
          parish: anchorParcel!.parish,
          dicofre: anchorParcel!.dicofre,
          complainantName: 'Gabinete Técnico Florestal Municipal',
          complainantNif: '500000000',
          complainantAddress: `${anchorParcel!.parish}, ${anchorParcel!.municipality}`,
          complainantPhone: '210000000',
          complainantEmail: 'gtf@municipio.pt',
          minDistanceFacadeM: anchorParcel!.spatial.neighborMinDistanceM,
          confrontationSide: anchorParcel!.spatial.neighborDirection,
          shrubHeightM: anchorParcel!.neighborInfo.shrubHeightM,
          dominantSpecies: anchorParcel!.neighborInfo.dominantSpecies,
          neighborNdvi: anchorParcel!.neighborInfo.ndvi,
          hazardClassLabel: `Perigosidade Estrutural Nível ${anchorParcel!.hazardLevel}/5`,
          formalPetitionText: `Geometria GTF ${shortCode}`,
          neighborCentroidWgs84: anchorParcel!.spatial.centroidWgs84,
          neighborCentroidPtTm06: anchorParcel!.spatial.centroidPtTm06,
          neighborPolygon: ringWgs84,
          buildingPolygon: buildingWgs84,
          issuedAt: new Date().toISOString(),
        };
      const kml = buildMunicipalGtfKml(kmlTarget);
      res.setHeader('Content-Type', 'application/vnd.google-earth.kml+xml; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${shortCode}_gtf_wgs84.kml"`);
      res.send(kml);
      return;
    }

    const ring3763 = ringWgs84.map((pt: LatLon) => {
      const p = wgs84ToPtTm06(pt);
      return [p.x, p.y];
    });
    if (
      ring3763.length > 0 &&
      (ring3763[0][0] !== ring3763[ring3763.length - 1][0] ||
        ring3763[0][1] !== ring3763[ring3763.length - 1][1])
    ) {
      ring3763.push([ring3763[0][0], ring3763[0][1]]);
    }

    const geojson = {
      type: 'FeatureCollection',
      crs: {
        type: 'name',
        properties: { name: 'urn:ogc:def:crs:EPSG::3763' },
      },
      features: [
        {
          type: 'Feature',
          properties: {
            shortCode,
            municipality: complaint?.municipality ?? anchorParcel!.municipality,
            parish: complaint?.parish ?? anchorParcel!.parish,
            dicofre: complaint?.dicofre ?? anchorParcel!.dicofre,
            minDistanceFacadeM:
              complaint?.minDistanceFacadeM ?? anchorParcel!.spatial.neighborMinDistanceM,
            crs: 'EPSG:3763',
          },
          geometry: {
            type: 'Polygon',
            coordinates: [ring3763],
          },
        },
      ],
    };
    res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${shortCode}_gtf_epsg3763.geojson"`
    );
    res.send(JSON.stringify(geojson, null, 2));
  });

  return router;
}
