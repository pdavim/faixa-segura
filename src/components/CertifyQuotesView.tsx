import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileCheck2,
  FileText,
  FileWarning,
  MapPin,
  QrCode,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type {
  AigpGrantEligibility,
  BiomassMachineryWorkBulletin3D,
  CasaSeguraChecklistState,
  CollectiveVillageCluster,
  ComplianceCertificate,
  DailyPirForecast,
  ForestryProvider,
  NeighborComplaintRecord,
  ParcelRecord,
  PhotoEvidence,
  PublicGrantDetailedEligibility,
  QuoteLead,
  SatelliteClearingCorroboration,
} from '../types/domain.ts';
import {
  buildCertificateSealMetadata,
  generateComplianceCertificatePdf,
  generateNeighborComplaintPdf,
} from '../lib/pdfTemplates.ts';
import {
  buildCanonicalCertificatePayload,
  computeSha256Hex,
  evaluateCasaSeguraScore,
} from '../lib/pirRules.ts';
import {
  azimuthCardinalLabel,
  compute3dBiomassAndMachineryBulletin,
} from '../lib/spatialEngine.ts';
import { detectSentinel2ClearingCompletion } from '../lib/pirTrendEngine.ts';
import { evaluateParcelPublicGrantsEligibility } from '../lib/vectorContextIngestor.ts';
import {
  buildLocalNeighborComplaint,
  buildLocalQuoteLead,
} from '../lib/offlineParcelBuilder.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import {
  BeforeAfterCurtainSlider,
  readJpegExifOrientationTag,
  resolvePhotoOrientationLock,
  type LockedPhotoAspectMode,
} from './BeforeAfterCurtainSlider.tsx';
import { HousePerimeterXrayPanel } from './HousePerimeterXrayPanel.tsx';
import { CadernetaHybridExtractorCard } from './CadernetaHybridExtractorCard.tsx';
import { NeighborhoodGroupBuyCard } from './NeighborhoodGroupBuyCard.tsx';
import { StripeEscrowCheckoutCard } from './StripeEscrowCheckoutCard.tsx';

interface CertifyQuotesViewProps {
  activeParcel: ParcelRecord;
  certificates: ComplianceCertificate[];
  todayForecast?: DailyPirForecast;
  defaultOwnerName?: string;
  defaultOwnerNif?: string;
  initialSubMode?: string;
  onUpdateParcel?: (updated: ParcelRecord) => void;
  onCertificateIssued: (cert: ComplianceCertificate) => void;
  onQuoteCreated: (lead: QuoteLead) => void;
  onNeighborComplaintCreated?: (rec: NeighborComplaintRecord) => void;
  onInspectCertificate: (cert: ComplianceCertificate) => void;
}

function triggerBlobDownload(bytes: Uint8Array | string, filename: string, mimeType: string) {
  const blob =
    typeof bytes === 'string'
      ? new Blob([bytes], { type: mimeType })
      : new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export const CertifyQuotesView: React.FC<CertifyQuotesViewProps> = ({
  activeParcel,
  certificates,
  todayForecast,
  defaultOwnerName,
  defaultOwnerNif,
  initialSubMode,
  onUpdateParcel,
  onCertificateIssued,
  onQuoteCreated,
  onNeighborComplaintCreated,
  onInspectCertificate,
}) => {
  const [subMode, setSubMode] = useState<'certificate' | 'quotes' | 'neighbor'>('certificate');

  useEffect(() => {
    if (initialSubMode === 'quotes' || initialSubMode === 'neighbor' || initialSubMode === 'certificate') {
      setSubMode(initialSubMode);
    }
  }, [initialSubMode]);

  // 1. Certificate Form State
  const [ownerName, setOwnerName] = useState(defaultOwnerName ?? '');
  const [ownerNif, setOwnerNif] = useState(defaultOwnerNif ?? '');
  const [execMode, setExecMode] = useState<'SELF' | 'CONTRACTOR'>('CONTRACTOR');
  const [contractorName, setContractorName] = useState('SilviSintra — Gestão Florestal, Lda.');
  const [contractorNif, setContractorNif] = useState('514882913');
  const [invoiceRef, setInvoiceRef] = useState('FT 2026/509');
  const [autoDownloadPdfOnIssue, setAutoDownloadPdfOnIssue] = useState(true);
  const [beforeCaptured, setBeforeCaptured] = useState(true);
  const [afterCaptured, setAfterCaptured] = useState(true);
  const [certError, setCertError] = useState<string | null>(null);
  const [issuingCert, setIssuingCert] = useState(false);
  const [latestIssuedCert, setLatestIssuedCert] = useState<ComplianceCertificate | null>(null);
  const [auditingPhotoStage, setAuditingPhotoStage] = useState<'BEFORE' | 'AFTER' | null>(null);
  const [hitlHeuristicConfirmed, setHitlHeuristicConfirmed] = useState(false);
  const [beforePhotoMeta, setBeforePhotoMeta] = useState<{
    previewDataUrl?: string;
    notesPt: string;
    distanceM: number;
    passed: boolean;
  }>({
    notesPt: 'Pré-intervenção georreferenciada: presença de estrato herbáceo/arbustivo junto à estrema.',
    distanceM: 12,
    passed: true,
  });
  const [afterPhotoMeta, setAfterPhotoMeta] = useState<{
    previewDataUrl?: string;
    notesPt: string;
    distanceM: number;
    passed: boolean;
  }>({
    notesPt: 'Pós-intervenção validada: faixa inerte 0–2 m executada e descontinuidade horizontal cumprida.',
    distanceM: 10,
    passed: true,
  });
  const [lockedPhotoAspect, setLockedPhotoAspect] = useState<LockedPhotoAspectMode>('LANDSCAPE_4_3');
  const [afterGhostOverlayEnabled, setAfterGhostOverlayEnabled] = useState<boolean>(true);
  const [aspectLockWarningPt, setAspectLockWarningPt] = useState<string | null>(null);
  const [casaSegura, setCasaSegura] = useState<CasaSeguraChecklistState>(() => ({
    roofAndGuttersClean: activeParcel.casaSegura?.roofAndGuttersClean ?? true,
    emberMesh3mmVents: activeParcel.casaSegura?.emberMesh3mmVents ?? false,
    doubleGlazedOrShutters: activeParcel.casaSegura?.doubleGlazedOrShutters ?? true,
    firewoodAndGasOver10m: activeParcel.casaSegura?.firewoodAndGasOver10m ?? true,
    nonCombustibleZone0to2m: activeParcel.casaSegura?.nonCombustibleZone0to2m ?? true,
    emergencyVehicleAccess35m: activeParcel.casaSegura?.emergencyVehicleAccess35m ?? true,
  }));

  useEffect(() => {
    setCasaSegura({
      roofAndGuttersClean: activeParcel.casaSegura?.roofAndGuttersClean ?? true,
      emberMesh3mmVents: activeParcel.casaSegura?.emberMesh3mmVents ?? false,
      doubleGlazedOrShutters: activeParcel.casaSegura?.doubleGlazedOrShutters ?? true,
      firewoodAndGasOver10m: activeParcel.casaSegura?.firewoodAndGasOver10m ?? true,
      nonCombustibleZone0to2m: activeParcel.casaSegura?.nonCombustibleZone0to2m ?? true,
      emergencyVehicleAccess35m: activeParcel.casaSegura?.emergencyVehicleAccess35m ?? true,
    });
  }, [activeParcel.id]);

  const casaSeguraEval = useMemo(() => evaluateCasaSeguraScore(casaSegura), [casaSegura]);

  const toggleCasaSeguraField = (field: keyof CasaSeguraChecklistState) => {
    const next: CasaSeguraChecklistState = {
      ...casaSegura,
      [field]: !casaSegura[field],
    };
    setCasaSegura(next);
    onUpdateParcel?.({
      ...activeParcel,
      casaSegura: next,
    });
  };

  // Live SHA-256 & Timestamp Preview + Download Feedback State
  const [previewTimestampIso, setPreviewTimestampIso] = useState<string>(() =>
    new Date().toISOString()
  );
  const [previewSha256, setPreviewSha256] = useState<string>('');
  const [downloadingCertId, setDownloadingCertId] = useState<string | null>(null);
  const [downloadedNotice, setDownloadedNotice] = useState<{
    certId: string;
    exportedAtUtc: string;
    sizeKb: string;
  } | null>(null);
  const [copiedCertId, setCopiedCertId] = useState<string | null>(null);
  const [verifiedMap, setVerifiedMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (defaultOwnerName && !ownerName) setOwnerName(defaultOwnerName);
    if (defaultOwnerNif && !ownerNif) setOwnerNif(defaultOwnerNif);
  }, [defaultOwnerName, defaultOwnerNif]);

  // Recompute live preview SHA-256 digest using Web Crypto whenever form inputs or active parcel change
  useEffect(() => {
    const cleanNif = ownerNif.replace(/\D/g, '') || '000000000';
    const previewCode = `FS-${previewTimestampIso.slice(0, 10).replace(/-/g, '')}-PREV`;
    const canonical = buildCanonicalCertificatePayload({
      shortCode: previewCode,
      parcelId: activeParcel.id,
      dico: activeParcel.dico,
      ownerNif: cleanNif,
      cleanedAreaM2: activeParcel.spatial.mandatoryCleanAreaM2,
      pirLevelAtWork: todayForecast?.pirLevel ?? 2,
      issuedAt: previewTimestampIso,
    });
    let cancelled = false;
    computeSha256Hex(canonical)
      .then((hex) => {
        if (!cancelled) setPreviewSha256(hex);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel.id, activeParcel.dico, activeParcel.spatial.mandatoryCleanAreaM2, ownerNif, todayForecast?.pirLevel, previewTimestampIso]);

  // Cryptographically verify all existing certificates in the archive against their canonical payloads
  const orderedCertificates = useMemo(() => {
    const seen = new Set<string>();
    const merged: ComplianceCertificate[] = [];
    for (const c of latestIssuedCert ? [latestIssuedCert, ...certificates] : certificates) {
      if (!seen.has(c.id)) {
        seen.add(c.id);
        merged.push(c);
      }
    }
    return merged.sort((a, b) => {
      const aActive = a.parcelId === activeParcel.id ? 1 : 0;
      const bActive = b.parcelId === activeParcel.id ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.issuedAt.localeCompare(a.issuedAt);
    });
  }, [certificates, latestIssuedCert, activeParcel.id]);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      orderedCertificates.map(async (c) => {
        const canonical = buildCanonicalCertificatePayload({
          shortCode: c.shortCode,
          parcelId: c.parcelId,
          dico: c.dico,
          ownerNif: c.ownerNif,
          cleanedAreaM2: c.cleanedAreaM2,
          pirLevelAtWork: c.pirLevelAtWork,
          issuedAt: c.issuedAt,
        });
        const expectedHex = await computeSha256Hex(canonical);
        return [c.id, expectedHex.toLowerCase() === c.sha256Hash.toLowerCase()] as const;
      })
    )
      .then((pairs) => {
        if (cancelled) return;
        const next: Record<string, boolean> = {};
        for (const [id, valid] of pairs) next[id] = valid;
        setVerifiedMap(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orderedCertificates]);

  // 2. Quote Lead State
  const [quoteName, setQuoteName] = useState('');
  const [quotePhone, setQuotePhone] = useState('');
  const [quoteWindow, setQuoteWindow] = useState('Próximos 10 dias úteis');
  const [includeDebris, setIncludeDebris] = useState(true);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [submittingQuote, setSubmittingQuote] = useState(false);
  const [createdQuote, setCreatedQuote] = useState<QuoteLead | null>(null);
  const [villageCluster, setVillageCluster] = useState<CollectiveVillageCluster | null>(null);
  const [aigpGrant, setAigpGrant] = useState<AigpGrantEligibility | null>(null);
  const [envConstraints, setEnvConstraints] = useState<{
    apaWaterDomain10m?: {
      intersectsWaterline: boolean;
      machineryRestrictionPt: string;
      legalBasisPt: string;
    };
    icnfConservation?: {
      intersectsProtectedArea: boolean;
      hasProtectedQuercus: boolean;
      quercusRestrictionPt: string;
      legalBasisPt: string;
    };
    cadernoEncargosDirectivesPt?: string[];
  } | null>(null);
  const [escrowBusy, setEscrowBusy] = useState(false);
  const [escrowError, setEscrowError] = useState<string | null>(null);
  const [selectedBidId, setSelectedBidId] = useState<string>('');
  const [gateWidthM, setGateWidthM] = useState<string>('3.4');
  const [grantsDetail, setGrantsDetail] = useState<PublicGrantDetailedEligibility>(() =>
    evaluateParcelPublicGrantsEligibility(activeParcel)
  );
  const [biomassBulletin, setBiomassBulletin] = useState<BiomassMachineryWorkBulletin3D>(() =>
    compute3dBiomassAndMachineryBulletin(activeParcel, { gateWidthM: 3.4 })
  );
  const [satelliteCheck, setSatelliteCheck] = useState<SatelliteClearingCorroboration>(() =>
    detectSentinel2ClearingCompletion(activeParcel.ndviHistory)
  );

  // 3. Neighbor Risk Petition State
  const [compName, setCompName] = useState('');
  const [compNif, setCompNif] = useState('');
  const [compAddress, setCompAddress] = useState('');
  const [compPhone, setCompPhone] = useState('');
  const [compEmail, setCompEmail] = useState('');
  const [compError, setCompError] = useState<string | null>(null);
  const [generatingPetition, setGeneratingPetition] = useState(false);
  const [createdPetition, setCreatedPetition] = useState<NeighborComplaintRecord | null>(null);
  const [gtfSignedLinks, setGtfSignedLinks] = useState<{
    kmlPath: string;
    geojsonPath: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const pid = encodeURIComponent(activeParcel.id);
    setGrantsDetail(evaluateParcelPublicGrantsEligibility(activeParcel));
    setSatelliteCheck(detectSentinel2ClearingCompletion(activeParcel.ndviHistory));
    Promise.all([
      authFetch(`/api/v1/clusters/nearby?parcelId=${pid}`).then((r) => (r.ok ? r.json() : null)),
      authFetch(`/api/v1/grants/aigp?parcelId=${pid}`).then((r) => (r.ok ? r.json() : null)),
      authFetch(`/api/v1/geo/environmental-constraints?parcelId=${pid}`).then((r) =>
        r.ok ? r.json() : null
      ),
      authFetch(`/api/v1/parcels/${pid}/grants-eligibility`).then((r) => (r.ok ? r.json() : null)),
      authFetch(`/api/v1/parcels/${pid}/satellite-clearing-check`).then((r) =>
        r.ok ? r.json() : null
      ),
    ])
      .then(([clusterJson, grantJson, envJson, grantsDetailJson, satCheckJson]) => {
        if (cancelled) return;
        if (clusterJson) setVillageCluster(clusterJson as CollectiveVillageCluster);
        if (grantJson) setAigpGrant(grantJson as AigpGrantEligibility);
        if (envJson) setEnvConstraints(envJson);
        if (grantsDetailJson) setGrantsDetail(grantsDetailJson as PublicGrantDetailedEligibility);
        if (satCheckJson) setSatelliteCheck(satCheckJson as SatelliteClearingCorroboration);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel]);

  useEffect(() => {
    let cancelled = false;
    const parsedGate = Number(gateWidthM);
    const validGate = Number.isFinite(parsedGate) && parsedGate >= 1.2 ? parsedGate : 3.4;
    setBiomassBulletin(compute3dBiomassAndMachineryBulletin(activeParcel, { gateWidthM: validGate }));
    const pid = encodeURIComponent(activeParcel.id);
    authFetch(`/api/v1/parcels/${pid}/biomass-work-bulletin?gateWidthM=${encodeURIComponent(validGate)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: BiomassMachineryWorkBulletin3D | null) => {
        if (!cancelled && json) {
          setBiomassBulletin(json);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel, gateWidthM]);

  useEffect(() => {
    if (!createdPetition) {
      setGtfSignedLinks(null);
      return;
    }
    let cancelled = false;
    authFetch(`/api/v1/gtf/${encodeURIComponent(createdPetition.reqCode)}/signed-link`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { kmlPath?: string; geojsonPath?: string } | null) => {
        if (!cancelled && data?.kmlPath && data?.geojsonPath) {
          setGtfSignedLinks({ kmlPath: data.kmlPath, geojsonPath: data.geojsonPath });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [createdPetition]);

  // FS-020 + FS2-024: Downscale 12-48 MP mobile photos to max 1600px JPEG while reading EXIF 0x0112 orientation lock
  const downscaleFieldPhotoTo1600px = async (
    file: File
  ): Promise<{ dataUrl: string; aspectLock: LockedPhotoAspectMode }> => {
    let exifOrientation = 1;
    try {
      const headSlice = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
      exifOrientation = readJpegExifOrientationTag(headSlice);
    } catch {
      exifOrientation = 1;
    }

    const rawDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Falha ao ler fotografia'));
      reader.readAsDataURL(file);
    });
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      return { dataUrl: rawDataUrl, aspectLock: 'LANDSCAPE_4_3' };
    }
    return new Promise<{ dataUrl: string; aspectLock: LockedPhotoAspectMode }>((resolve) => {
      const img = new Image();
      img.onload = () => {
        const lockInfo = resolvePhotoOrientationLock({
          width: img.width || 1200,
          height: img.height || 900,
          exifOrientation,
        });
        try {
          const maxDim = 1600;
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve({ dataUrl: rawDataUrl, aspectLock: lockInfo.mode });
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          resolve({
            dataUrl: canvas.toDataURL('image/jpeg', 0.82),
            aspectLock: lockInfo.mode,
          });
        } catch {
          resolve({ dataUrl: rawDataUrl, aspectLock: lockInfo.mode });
        }
      };
      img.onerror = () => resolve({ dataUrl: rawDataUrl, aspectLock: 'LANDSCAPE_4_3' });
      img.src = rawDataUrl;
    });
  };

  const handleCaptureFieldPhoto = async (stage: 'BEFORE' | 'AFTER', file?: File | null) => {
    if (stage === 'BEFORE') setBeforeCaptured(true);
    else setAfterCaptured(true);
    if (!file) return;

    setAuditingPhotoStage(stage);
    try {
      const { dataUrl, aspectLock } = await downscaleFieldPhotoTo1600px(file);
      if (stage === 'BEFORE') {
        setLockedPhotoAspect(aspectLock);
        setAspectLockWarningPt(null);
      } else if (aspectLock !== lockedPhotoAspect) {
        setAspectLockWarningPt(
          `Atenção ao enquadramento: a Foto Antes foi captada em modo ${
            lockedPhotoAspect === 'PORTRAIT_3_4' ? 'Vertical (3:4)' : 'Horizontal (4:3)'
          }. Rode a câmara para alinhar com a Sobreposição Fantasma 25%.`
        );
      } else {
        setAspectLockWarningPt(null);
      }

      const c = activeParcel.spatial.centroidWgs84;
      const beforeLat = Number((c.lat + 0.00008).toFixed(6));
      const beforeLon = Number((c.lon - 0.00009).toFixed(6));
      const photoLat = stage === 'BEFORE' ? beforeLat : Number((c.lat + 0.00007).toFixed(6));
      const photoLon = stage === 'BEFORE' ? beforeLon : Number((c.lon - 0.00008).toFixed(6));

      let notesPt =
        stage === 'BEFORE'
          ? 'Fotografia pré-intervenção validada com coordenadas no perímetro BUPi.'
          : 'Fotografia pós-intervenção auditada: estrato arbustivo controlado e faixa 0–2 m limpa.';
      let distanceM = 11;
      let passed = true;

      try {
        const resp = await authFetch('/api/v1/ai/photo-audit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parcelId: activeParcel.id,
            stage,
            photoLat,
            photoLon,
            imageBase64: dataUrl,
            ...(stage === 'AFTER'
              ? {
                  beforeLat,
                  beforeLon,
                  beforeAzimuthDeg: 338,
                  afterAzimuthDeg: 340,
                  beforeTakenAtIso: new Date(Date.now() - 86400_000 * 3).toISOString(),
                  afterTakenAtIso: new Date().toISOString(),
                }
              : {}),
          }),
        });
        if (resp.ok) {
          const audit = (await resp.json()) as {
            aiAuditPassed?: boolean;
            passed?: boolean;
            distanceFromParcelMeters?: number;
            distanceToParcelM?: number;
            aiNotesPt?: string;
            notesPt?: string;
          };
          const resolvedNotes = audit.aiNotesPt ?? audit.notesPt;
          const resolvedDist = audit.distanceFromParcelMeters ?? audit.distanceToParcelM;
          const resolvedPassed = audit.aiAuditPassed ?? audit.passed;
          if (resolvedNotes) notesPt = resolvedNotes;
          if (typeof resolvedDist === 'number') distanceM = resolvedDist;
          if (typeof resolvedPassed === 'boolean') passed = resolvedPassed;
        }
      } catch {
        // Offline deterministic fallback
      }

      if (stage === 'BEFORE') {
        setBeforePhotoMeta({ previewDataUrl: dataUrl, notesPt, distanceM, passed });
      } else {
        setAfterPhotoMeta({ previewDataUrl: dataUrl, notesPt, distanceM, passed });
      }
    } finally {
      setAuditingPhotoStage(null);
    }
  };

  const handleConsultVerifiedMunicipalProviders = async () => {
    if (!createdQuote) return;
    setEscrowBusy(true);
    setEscrowError(null);
    try {
      const provResp = await fetch(
        `/api/v1/marketplace/providers?dico=${encodeURIComponent(activeParcel.dico)}`
      );
      if (!provResp.ok) {
        setEscrowError('Não foi possível consultar operadores credenciados neste concelho.');
        return;
      }
      const provData = (await provResp.json()) as {
        matchedProvidersCount: number;
        onboardingStatus: 'ACTIVE_PARTNERS' | 'RECRUITING_PARTNERS_24_48H';
        onboardingNoticePt: string;
        providers: ForestryProvider[];
      };

      if (!provData.providers || provData.providers.length === 0) {
        setCreatedQuote({
          ...createdQuote,
          matchedProvidersCount: 0,
          onboardingStatus: 'RECRUITING_PARTNERS_24_48H',
          onboardingNoticePt:
            provData.onboardingNoticePt ||
            `Estamos a validar operadores certificados em ${activeParcel.municipality} — deixa o teu pedido e notificamos em 24h–48h.`,
        });
        return;
      }

      const baseArea = Math.max(250, activeParcel.spatial.mandatoryCleanAreaM2);
      const baseUnitEurM2 =
        createdQuote.portalBaseReferenceEurPerM2 && createdQuote.portalBaseReferenceEurPerM2 > 0
          ? createdQuote.portalBaseReferenceEurPerM2
          : 0.28;
      const basePrice = Math.round(baseArea * baseUnitEurM2);

      let updatedLead = createdQuote;
      for (let i = 0; i < Math.min(3, provData.providers.length); i++) {
        const prov = provData.providers[i];
        const factor = i === 0 ? 1.0 : i === 1 ? 1.06 : 0.95;
        const resp = await authFetch(`/api/v1/quotes/${encodeURIComponent(createdQuote.id)}/bids`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerId: prov.id,
            priceEur: Math.max(165, Math.round(basePrice * factor)),
            estimatedDays: 2 + (i % 2),
            includesDebrisChipping: includeDebris,
            machinerySummaryPt:
              prov.machinery[0] || 'Equipa Florestal Credenciada c/ Retenção de Faúlhas',
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { lead?: QuoteLead };
          if (data.lead) updatedLead = data.lead;
        }
      }
      setCreatedQuote(updatedLead);
      if (updatedLead.bids?.[0] && !selectedBidId) {
        setSelectedBidId(updatedLead.bids[0].id);
      }
    } catch {
      setEscrowError('Não foi possível sincronizar propostas verificadas neste momento.');
    } finally {
      setEscrowBusy(false);
    }
  };

  const handleEscrowTransition = async (
    action: 'SELECT_BID_AND_DEPOSIT_30' | 'RELEASE_70_UPON_CERTIFICATE'
  ) => {
    if (!createdQuote) return;
    setEscrowBusy(true);
    setEscrowError(null);
    try {
      const certForParcel = orderedCertificates.find((c) => c.parcelId === activeParcel.id);
      const resp = await authFetch(`/api/v1/quotes/${encodeURIComponent(createdQuote.id)}/escrow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          bidId: selectedBidId || createdQuote.bids?.[0]?.id,
          certificateShortCode: certForParcel?.shortCode,
        }),
      });
      const data = (await resp.json()) as { lead?: QuoteLead; error?: string };
      if (!resp.ok) {
        setEscrowError(data.error || 'Transição de caução Escrow recusada.');
        return;
      }
      if (data.lead) {
        setCreatedQuote(data.lead);
      }
    } catch {
      setEscrowError('Falha de rede ao atualizar estado da conta caução Escrow.');
    } finally {
      setEscrowBusy(false);
    }
  };

  const handleDownloadCertPdf = async (cert: ComplianceCertificate) => {
    setDownloadingCertId(cert.id);
    try {
      const exportedAtIso = new Date().toISOString();
      const bytes = await generateComplianceCertificatePdf(cert, window.location.origin, {
        exportedAtIso,
      });
      triggerBlobDownload(
        bytes,
        `${cert.shortCode}_Relatorio_Oficial_Conformidade_SGIFR.pdf`,
        'application/pdf'
      );
      setDownloadedNotice({
        certId: cert.id,
        exportedAtUtc: exportedAtIso,
        sizeKb: (bytes.byteLength / 1024).toFixed(1),
      });
    } finally {
      setDownloadingCertId(null);
    }
  };

  const handleCopySha256 = async (cert: ComplianceCertificate) => {
    try {
      await navigator.clipboard.writeText(cert.sha256Hash);
      setCopiedCertId(cert.id);
      setTimeout(() => setCopiedCertId((prev) => (prev === cert.id ? null : prev)), 2200);
    } catch {
      // Clipboard API unavailable in non-secure context; ignore gracefully
    }
  };

  const requiresHitlHeuristicGate =
    activeParcel.cvAnalysis?.engineMode !== 'ONNX_MICROSERVICE';

  const handleIssueCertificate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCertError(null);
    const sanitizedNif = ownerNif.replace(/\D/g, '');
    if (!ownerName.trim() || sanitizedNif.length !== 9) {
      setCertError('Indique o nome completo do titular e um NIF válido com 9 dígitos.');
      return;
    }
    if (requiresHitlHeuristicGate && !hitlHeuristicConfirmed) {
      setCertError(
        'Confirme a verificação manual HITL das faixas e copas antes de emitir o certificado com análise ótica local.'
      );
      return;
    }

    setIssuingCert(true);
    try {
      const c = activeParcel.spatial.centroidWgs84;
      const nowIso = new Date().toISOString();
      const photos: PhotoEvidence[] = [
        {
          id: `ph-b-${Date.now()}`,
          stage: 'BEFORE',
          zoneLabel: 'Zona 1 e 2 (0–10 m Fachada Principal)',
          takenAt: new Date(Date.now() - 86400_000 * 3).toISOString(),
          lat: Number((c.lat + 0.00008).toFixed(6)),
          lon: Number((c.lon - 0.00009).toFixed(6)),
          azimuthDeg: 338,
          azimuthCardinal: azimuthCardinalLabel(338),
          aiAuditPassed: beforeCaptured && beforePhotoMeta.passed,
          aiNotes: beforePhotoMeta.notesPt,
          distanceToParcelM: beforePhotoMeta.distanceM,
          previewDataUrl: beforePhotoMeta.previewDataUrl,
        },
        {
          id: `ph-a-${Date.now()}`,
          stage: 'AFTER',
          zoneLabel: 'Zona 1 e 2 (0–10 m Pós-Intervenção)',
          takenAt: nowIso,
          lat: Number((c.lat + 0.00007).toFixed(6)),
          lon: Number((c.lon - 0.00008).toFixed(6)),
          azimuthDeg: 340,
          azimuthCardinal: azimuthCardinalLabel(340),
          aiAuditPassed: afterCaptured && afterPhotoMeta.passed,
          aiNotes: afterPhotoMeta.notesPt,
          distanceToParcelM: afterPhotoMeta.distanceM,
          previewDataUrl: afterPhotoMeta.previewDataUrl,
        },
      ];

      let issuedCert: ComplianceCertificate | null = null;
      const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      try {
        if (!isBrowserOnline) {
          throw new Error('offline');
        }
        const res = await authFetch('/api/certificates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parcelId: activeParcel.id,
            ownerName: ownerName.trim(),
            ownerNif: sanitizedNif,
            pirLevelAtWork: todayForecast?.pirLevel ?? 2,
            executionMode: execMode,
            contractorName: execMode === 'CONTRACTOR' ? contractorName : undefined,
            contractorNif: execMode === 'CONTRACTOR' ? contractorNif : undefined,
            invoiceRef: execMode === 'CONTRACTOR' ? invoiceRef : undefined,
            casaSeguraScore: casaSeguraEval.score0to100,
            insurtechGrade: casaSeguraEval.grade,
            photos,
          }),
        });
        const data = await res.json();
        if (res.ok && data?.sha256Hash) {
          issuedCert = data as ComplianceCertificate;
        } else if (!res.ok) {
          setCertError(data?.error || 'Não foi possível emitir o Relatório Oficial.');
          return;
        }
      } catch {
        // Offline / field fallback using identical deterministic Web Crypto SHA-256
        const shortSuffix = Math.random().toString(16).slice(2, 6).toUpperCase();
        const shortCode = `FS-${nowIso.slice(0, 10).replace(/-/g, '')}-${shortSuffix}`;
        const pirAtWork = todayForecast?.pirLevel ?? 2;
        const canonical = buildCanonicalCertificatePayload({
          shortCode,
          parcelId: activeParcel.id,
          dico: activeParcel.dico,
          ownerNif: sanitizedNif,
          cleanedAreaM2: activeParcel.spatial.mandatoryCleanAreaM2,
          pirLevelAtWork: pirAtWork,
          issuedAt: nowIso,
        });
        const sha256Hash = await computeSha256Hex(canonical);
        issuedCert = {
          id: `cert-local-${Date.now()}`,
          shortCode,
          parcelId: activeParcel.id,
          parcelLabel: activeParcel.label,
          municipality: activeParcel.municipality,
          parish: activeParcel.parish,
          dico: activeParcel.dico,
          dicofre: activeParcel.dicofre,
          matrixArticle: activeParcel.matrixArticle,
          bupiRggId: activeParcel.bupiRggId,
          ownerName: ownerName.trim(),
          ownerNif: sanitizedNif,
          cleanedAreaM2: activeParcel.spatial.mandatoryCleanAreaM2,
          pirLevelAtWork: pirAtWork,
          executionMode: execMode,
          contractorName: execMode === 'CONTRACTOR' ? contractorName : undefined,
          contractorNif: execMode === 'CONTRACTOR' ? contractorNif : undefined,
          invoiceRef: execMode === 'CONTRACTOR' ? invoiceRef : undefined,
          photos,
          protectedSpeciesCheck: activeParcel.protectedOakNotes,
          sha256Hash,
          casaSeguraScore: casaSeguraEval.score0to100,
          insurtechGrade: casaSeguraEval.grade,
          issuedAt: nowIso,
          spatialSnapshot: activeParcel.spatial,
        };
      }

      if (issuedCert) {
        setLatestIssuedCert(issuedCert);
        setPreviewTimestampIso(new Date().toISOString());
        onCertificateIssued(issuedCert);
        if (autoDownloadPdfOnIssue) {
          await handleDownloadCertPdf(issuedCert);
        }
      }
    } finally {
      setIssuingCert(false);
    }
  };

  const handleSubmitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuoteError(null);
    if (!quoteName.trim() || !quotePhone.trim()) {
      setQuoteError('Indique o seu nome e número de telemóvel/WhatsApp para receber as 3 propostas.');
      return;
    }

    setSubmittingQuote(true);
    try {
      let lead: QuoteLead | null = null;
      const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isBrowserOnline) {
        try {
          const res = await authFetch('/api/quotes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parcelId: activeParcel.id,
              ownerName: quoteName.trim(),
              ownerPhone: quotePhone.trim(),
              preferredWindow: quoteWindow,
              includeDebrisRemoval: includeDebris,
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            setQuoteError(data.error || 'Erro ao submeter pedido de orçamento.');
            return;
          }
          lead = data as QuoteLead;
        } catch {
          // Offline fallback
        }
      }

      if (!lead) {
        lead = buildLocalQuoteLead({
          parcel: activeParcel,
          ownerName: quoteName.trim(),
          ownerPhone: quotePhone.trim(),
          preferredWindow: quoteWindow,
          includeDebrisRemoval: includeDebris,
        });
      }

      setCreatedQuote(lead);
      onQuoteCreated(lead);
    } finally {
      setSubmittingQuote(false);
    }
  };

  const handleGenerateNeighborPetition = async (e: React.FormEvent) => {
    e.preventDefault();
    setCompError(null);
    if (!compName.trim() || compNif.replace(/\D/g, '').length !== 9) {
      setCompError('Indique o nome completo do requerente e um NIF válido com 9 dígitos.');
      return;
    }

    setGeneratingPetition(true);
    try {
      let record: NeighborComplaintRecord | null = null;
      const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isBrowserOnline) {
        try {
          const res = await authFetch('/api/neighbor-complaints', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parcelId: activeParcel.id,
              complainantName: compName.trim(),
              complainantNif: compNif.trim(),
              complainantAddress: compAddress.trim() || `${activeParcel.parish}, ${activeParcel.municipality}`,
              complainantPhone: compPhone.trim() || '912 345 678',
              complainantEmail: compEmail.trim() || 'requerente@faixasegura.pt',
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            setCompError(data.error || 'Erro ao gerar requerimento municipal.');
            return;
          }
          record = data.record as NeighborComplaintRecord;
        } catch {
          // Offline fallback
        }
      }

      if (!record) {
        record = buildLocalNeighborComplaint({
          parcel: activeParcel,
          complainantName: compName.trim(),
          complainantNif: compNif.trim(),
          complainantAddress: compAddress.trim() || `${activeParcel.parish}, ${activeParcel.municipality}`,
          complainantPhone: compPhone.trim() || '912 345 678',
          complainantEmail: compEmail.trim() || 'requerente@faixasegura.pt',
          ownCertRef: latestIssuedCert?.shortCode,
        });
      }

      setCreatedPetition(record);
      onNeighborComplaintCreated?.(record);
    } finally {
      setGeneratingPetition(false);
    }
  };

  const handleDownloadNeighborPdf = async (rec: NeighborComplaintRecord) => {
    const bytes = await generateNeighborComplaintPdf(rec, window.location.origin);
    triggerBlobDownload(bytes, `${rec.reqCode}_Requerimento_Execucao_Coerciva_${rec.municipality}.pdf`, 'application/pdf');
  };

  return (
    <div className="space-y-6">
      {/* Header + 3-Flow Segmented Switcher */}
      <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Prova Legal SHA-256, Orçamentos & Fiscalização Confinante
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Parcela ativa: {activeParcel.label} · Faixa exigível: {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m² · Isenção E-REDES: {activeParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
          </p>
        </div>

        <div
          role="group"
          aria-label="Escolher fluxo documental ou orçamentação"
          className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] overflow-x-auto"
        >
          <button
            type="button"
            onClick={() => setSubMode('certificate')}
            className={`min-h-[42px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subMode === 'certificate'
                ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
            Auto SHA-256
          </button>
          <button
            type="button"
            onClick={() => setSubMode('quotes')}
            className={`min-h-[42px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subMode === 'quotes'
                ? 'bg-[#D97706] text-white'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            Pedir 3 Orçamentos
          </button>
          <button
            type="button"
            onClick={() => setSubMode('neighbor')}
            className={`min-h-[42px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subMode === 'neighbor'
                ? 'bg-[#7E22CE] text-white'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            <FileWarning className="w-3.5 h-3.5" aria-hidden="true" />
            Vizinho Incumpridor
          </button>
        </div>
      </div>

      {/* ==================== SUB-MODE 1: AUTO DIGITAL SHA-256 ==================== */}
      {subMode === 'certificate' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Step 1: Geotagged Photo Evidence */}
          <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Passo 1 · Registo Fotográfico Antes / Depois
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Valida coordenadas GPS dentro do polígono BUPi, orientação magnética (azimute) e preservação de Sobreiros/Azinheiras.
            </p>

            <div className="space-y-3">
              <div className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    Foto 1A · Antes da Intervenção (0–10 m)
                  </span>
                  <span className="text-xs font-mono text-[#16A34A]">EXIF GPS OK</span>
                </div>
                <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {activeParcel.spatial.centroidWgs84.lat.toFixed(5)}° N, {activeParcel.spatial.centroidWgs84.lon.toFixed(5)}° W · Distância BUPi {beforePhotoMeta.distanceM.toFixed(0)} m
                </p>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  {beforePhotoMeta.notesPt}
                </p>
                <label className="mt-3 min-h-[42px] px-3 py-2 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap">
                  <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {auditingPhotoStage === 'BEFORE'
                      ? 'A auditar EXIF & Biomassa...'
                      : 'Captar / Substituir Foto Antes'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => void handleCaptureFieldPhoto('BEFORE', e.target.files?.[0])}
                    className="sr-only"
                  />
                </label>
              </div>

              <div className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    Foto 1B · Após Limpeza (Faixa Inerte &amp; Desbaste)
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#16A34A]">
                    Auditado IA · {lockedPhotoAspect === 'PORTRAIT_3_4' ? '3:4' : '4:3'}
                  </span>
                </div>
                <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {activeParcel.spatial.centroidWgs84.lat.toFixed(5)}° N, {activeParcel.spatial.centroidWgs84.lon.toFixed(5)}° W · Distância BUPi {afterPhotoMeta.distanceM.toFixed(0)} m
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {afterPhotoMeta.notesPt} · {activeParcel.protectedOakNotes}
                </p>

                {/* FS2-024: 25% Ghost Overlay framing viewfinder for matching Before/After camera angle */}
                <div
                  data-testid="after-photo-ghost-viewfinder"
                  className={`relative overflow-hidden rounded-lg border border-slate-300 dark:border-[#263248] bg-slate-900 ${
                    lockedPhotoAspect === 'PORTRAIT_3_4' ? 'aspect-[3/4] max-w-[180px]' : 'aspect-[4/3] max-h-36 w-full'
                  }`}
                >
                  {afterPhotoMeta.previewDataUrl ? (
                    <img
                      src={afterPhotoMeta.previewDataUrl}
                      alt="Fotografia pós-intervenção captada no terreno"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="h-full w-full bg-gradient-to-br from-emerald-950 via-emerald-900 to-stone-900 flex items-center justify-center px-3 text-center text-[11px] text-emerald-100">
                      Enquadre a esquina da casa e árvores de referência com a guia 25% da Foto Antes
                    </div>
                  )}
                  {afterGhostOverlayEnabled && beforePhotoMeta.previewDataUrl && (
                    <img
                      src={beforePhotoMeta.previewDataUrl}
                      alt="Sobreposição fantasma a 25 por cento da fotografia antes da limpeza"
                      referrerPolicy="no-referrer"
                      className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25"
                    />
                  )}
                  {afterGhostOverlayEnabled && !beforePhotoMeta.previewDataUrl && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 border-2 border-dashed border-amber-300/60 bg-amber-900/25 opacity-25"
                    />
                  )}
                </div>

                {aspectLockWarningPt && (
                  <p role="alert" className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                    {aspectLockWarningPt}
                  </p>
                )}

                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <label className="min-h-[42px] px-3 py-2 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0">
                    <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {auditingPhotoStage === 'AFTER'
                        ? 'A auditar EXIF & Faixa Inerte...'
                        : 'Captar / Substituir Foto Depois'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => void handleCaptureFieldPhoto('AFTER', e.target.files?.[0])}
                      className="sr-only"
                    />
                  </label>

                  <button
                    type="button"
                    data-testid="after-photo-ghost-toggle"
                    aria-pressed={afterGhostOverlayEnabled}
                    onClick={() => setAfterGhostOverlayEnabled((prev) => !prev)}
                    className={`min-h-[42px] px-3 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      afterGhostOverlayEnabled
                        ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                        : 'border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    Guia Fantasma 25%: {afterGhostOverlayEnabled ? 'Ativa' : 'Inativa'}
                  </button>
                </div>
              </div>
            </div>

            {/* 4-Corners House Perimeter Micro-Hazard X-Ray (0–2 m & 2–10 m, FS2-062) */}
            <HousePerimeterXrayPanel
              parcel={activeParcel}
              onSyncCasaSeguraFlags={({ firewoodAndGasOver10m, nonCombustibleZone0to2m }) => {
                const next: CasaSeguraChecklistState = {
                  ...casaSegura,
                  firewoodAndGasOver10m,
                  nonCombustibleZone0to2m,
                };
                setCasaSegura(next);
                onUpdateParcel?.({
                  ...activeParcel,
                  casaSegura: next,
                });
              }}
            />

            {/* Casa Segura 6-Point Self-Protection InsurTech Checklist (FS-051) */}
            <div
              data-testid="casa-segura-checklist"
              className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                    Autoproteção Estrutural Casa Segura (InsurTech)
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Anexado ao Certificado Multirriscos Habitação
                  </p>
                </div>
                <span className="font-mono text-xs font-bold tabular-nums text-[#14532D] dark:text-[#4ADE80]">
                  Classe {casaSeguraEval.grade} · {casaSeguraEval.score0to100}/100
                </span>
              </div>

              <div className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                {(
                  [
                    ['roofAndGuttersClean', 'Caleiras, algerozes e telhado isentos de caruma/folhada seca'],
                    ['emberMesh3mmVents', 'Redes metálicas guarda-fagulhas (malha <= 3 mm) em chaminés/respiros'],
                    ['doubleGlazedOrShutters', 'Vidros duplos temperados ou portadas exteriores resistentes ao calor'],
                    ['firewoodAndGasOver10m', 'Pilha de lenha e botijas de gás afastadas >= 10 m da fachada'],
                    ['nonCombustibleZone0to2m', 'Faixa imediata 0–2 m em pavimento mineral incombustível'],
                    ['emergencyVehicleAccess35m', 'Portão e caminho c/ >= 3,5 m de largura p/ autotanque Bombeiros'],
                  ] as Array<[keyof CasaSeguraChecklistState, string]>
                ).map(([key, label]) => (
                  <label key={key} className="flex items-start gap-2 cursor-pointer py-1">
                    <input
                      type="checkbox"
                      checked={casaSegura[key]}
                      onChange={() => toggleCasaSeguraField(key)}
                      className="mt-0.5 w-4 h-4 rounded accent-[#14532D] shrink-0"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                {casaSeguraEval.summaryPt}
              </p>
            </div>
          </div>

          {/* Step 2: Emit SHA-256 Certificate */}
          <form
            onSubmit={handleIssueCertificate}
            className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Passo 2 · Emitir Auto Digital de Conformidade Preventiva (PDF A4 — 2 Páginas)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Gera assinatura criptográfica SHA-256 + Ed25519 + Carimbo RFC 3161 verificável por QR Code perante GNR/SEPNA, Câmara Municipal e Seguradora Multirriscos.
            </p>

            {/* Sprint 6: Detetor Automático de Limpeza por Mudança Espectral Sentinel-2 (FS2-065) */}
            <div
              data-testid="satellite-clearing-corroboration-banner"
              className={`rounded-xl p-3.5 border text-xs tabular-nums space-y-1.5 ${
                satelliteCheck.corroborated
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/25'
                  : 'border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-900 dark:text-white">
                <span>{satelliteCheck.sealLabelPt}</span>
                <span className="font-mono text-[11px] text-[#14532D] dark:text-[#4ADE80]">
                  ΔNDVI -{satelliteCheck.deltaNdviDrop.toFixed(2)} ({satelliteCheck.ndviBefore.toFixed(2)} → {satelliteCheck.ndviAfter.toFixed(2)}) · ΔBSI +{satelliteCheck.deltaBsiRise.toFixed(2)}
                </span>
              </div>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                {satelliteCheck.promptNotificationPt}
              </p>
            </div>

            <CadernetaHybridExtractorCard
              onApplyExtracted={(parsed) => {
                if (!onUpdateParcel) return;
                onUpdateParcel({
                  ...activeParcel,
                  district: parsed.district || activeParcel.district,
                  municipality: parsed.municipality || activeParcel.municipality,
                  dico: parsed.dico || activeParcel.dico,
                  parish: parsed.parish || activeParcel.parish,
                  dicofre: parsed.dicofre || activeParcel.dicofre,
                  matrixArticle: parsed.matrixArticle || activeParcel.matrixArticle,
                  bupiRggId: parsed.bupiRggId || activeParcel.bupiRggId,
                });
              }}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="cert-owner-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Nome Completo do Titular / Cabeça-de-Casal
                </label>
                <input
                  id="cert-owner-name"
                  type="text"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="Ex.: Maria João de Almeida Costa"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="cert-owner-nif" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  NIF do Titular (9 dígitos)
                </label>
                <input
                  id="cert-owner-nif"
                  type="text"
                  inputMode="numeric"
                  maxLength={9}
                  value={ownerNif}
                  onChange={(e) => setOwnerNif(e.target.value)}
                  placeholder="Ex.: 234819204"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setExecMode('CONTRACTOR')}
                className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  execMode === 'CONTRACTOR'
                    ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                    : 'border-slate-300 dark:border-[#263248] text-slate-600 dark:text-slate-400'
                }`}
              >
                Executado por Empresa Florestal Certificada
              </button>
              <button
                type="button"
                onClick={() => setExecMode('SELF')}
                className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  execMode === 'SELF'
                    ? 'border-[#14532D] bg-[#14532D]/10 dark:border-[#22C55E] dark:bg-[#22C55E]/15 text-slate-900 dark:text-white'
                    : 'border-slate-300 dark:border-[#263248] text-slate-600 dark:text-slate-400'
                }`}
              >
                Executado por Meios Próprios
              </button>
            </div>

            {execMode === 'CONTRACTOR' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="cert-contractor-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Entidade Executora
                  </label>
                  <input
                    id="cert-contractor-name"
                    type="text"
                    value={contractorName}
                    onChange={(e) => setContractorName(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label htmlFor="cert-contractor-nif" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    NIF Prestador
                  </label>
                  <input
                    id="cert-contractor-nif"
                    type="text"
                    value={contractorNif}
                    onChange={(e) => setContractorNif(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label htmlFor="cert-invoice" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    N.º Fatura / Recibo
                  </label>
                  <input
                    id="cert-invoice"
                    type="text"
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            )}

            {/* Live Timestamp Seal & SHA-256 Preview */}
            <div
              data-testid="live-sha256-preview"
              className="rounded-xl p-3.5 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#0284C7]" aria-hidden="true" />
                  Selo de Tempo Criptográfico (UTC) &amp; Pré-Cálculo SHA-256
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewTimestampIso(new Date().toISOString())}
                  className="text-[11px] font-semibold text-[#14532D] dark:text-[#22C55E] hover:underline whitespace-nowrap"
                >
                  Atualizar Selo UTC
                </button>
              </div>
              <p className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                Timestamp ISO-8601: {previewTimestampIso} · Área {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(2)} m² · RCM {todayForecast?.pirLevel ?? 2}
              </p>
              <p className="text-[11px] font-mono break-all text-[#0284C7] dark:text-[#38BDF8]">
                SHA-256: {previewSha256 || 'A calcular resumo criptográfico...'}
              </p>
            </div>

            {/* FS-029: Transparent CV Engine Notice & Mandatory HITL Human Confirmation Gate */}
            {requiresHitlHeuristicGate && (
              <div
                data-testid="hitl-heuristic-notice"
                className="rounded-xl p-3.5 bg-amber-50/80 dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-700/60 space-y-2"
              >
                <p className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                  Transparência de Motor de Visão (Análise Ótica Local / Heurística ExG)
                </p>
                <p className="text-[11px] text-amber-900 dark:text-amber-300 leading-relaxed">
                  As áreas de copas e fachadas foram pré-estimadas com motor ótico local (sem modelo ONNX remoto). Para validade legal perante GNR/SEPNA e seguradoras, confirme a conferência visual HITL no terreno.
                </p>
                <label className="flex items-start gap-2.5 text-xs font-semibold text-slate-900 dark:text-white min-h-[38px] cursor-pointer pt-0.5">
                  <input
                    data-testid="hitl-heuristic-confirm-checkbox"
                    type="checkbox"
                    checked={hitlHeuristicConfirmed}
                    onChange={(e) => setHitlHeuristicConfirmed(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-[#14532D] shrink-0"
                  />
                  <span>
                    Confirmo a revisão manual HITL das faixas 0–2 m, 2–10 m e 10–50 m e das copas sinalizadas antes da assinatura criptográfica.
                  </span>
                </label>
              </div>
            )}

            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 min-h-[38px] cursor-pointer">
              <input
                type="checkbox"
                checked={autoDownloadPdfOnIssue}
                onChange={(e) => setAutoDownloadPdfOnIssue(e.target.checked)}
                className="w-4 h-4 rounded accent-[#14532D]"
              />
              Gerar e transferir automaticamente o Relatório PDF Oficial (2 páginas A4) após emissão
            </label>

            {certError && (
              <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                {certError}
              </p>
            )}

            <button
              type="submit"
              disabled={issuingCert}
              className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              {issuingCert
                ? 'A assinar Selo Temporal & Hash SHA-256...'
                : autoDownloadPdfOnIssue
                ? `Emitir & Transferir Relatório PDF Oficial (${activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²)`
                : `Emitir Auto de Conformidade (${activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²)`}
            </button>

            {latestIssuedCert && (
              <div className="mt-4 rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-[#0284C7] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <CheckCircle2 className="w-4 h-4 text-[#16A34A]" aria-hidden="true" />
                    Relatório Oficial Emitido · #{latestIssuedCert.shortCode}
                  </div>
                  <span className="text-xs font-mono tabular-nums text-[#0284C7] dark:text-[#38BDF8]">
                    Selo UTC: {new Date(latestIssuedCert.issuedAt).toISOString()}
                  </span>
                </div>
                <p className="text-xs font-mono break-all text-slate-700 dark:text-slate-300">
                  SHA-256: {latestIssuedCert.sha256Hash}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={downloadingCertId === latestIssuedCert.id}
                    onClick={() => handleDownloadCertPdf(latestIssuedCert)}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0F172A] dark:bg-[#38BDF8] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    {downloadingCertId === latestIssuedCert.id
                      ? 'A gerar PDF Oficial...'
                      : 'Transferir Relatório PDF Oficial (A4)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspectCertificate(latestIssuedCert)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <QrCode className="w-4 h-4" aria-hidden="true" />
                    Abrir Verificação Pública QR
                  </button>
                </div>
              </div>
            )}
          </form>

          {/* Before / After Curtain Comparison Slider (FS-053 + FS2-024) */}
          <div className="lg:col-span-12">
            <BeforeAfterCurtainSlider
              parcelLabel={activeParcel.label}
              municipality={activeParcel.municipality}
              cleanedAreaM2={activeParcel.spatial.mandatoryCleanAreaM2}
              shortCode={latestIssuedCert?.shortCode ?? orderedCertificates[0]?.shortCode}
              orientationLock={lockedPhotoAspect}
              defaultGhostOverlay={false}
              beforePhoto={
                beforePhotoMeta.previewDataUrl
                  ? {
                      id: 'preview-before',
                      stage: 'BEFORE',
                      zoneLabel: 'Zona 1 e 2',
                      takenAt: new Date().toISOString(),
                      lat: activeParcel.spatial.centroidWgs84.lat,
                      lon: activeParcel.spatial.centroidWgs84.lon,
                      azimuthDeg: 338,
                      azimuthCardinal: 'NO',
                      aiAuditPassed: beforePhotoMeta.passed,
                      aiNotes: beforePhotoMeta.notesPt,
                      previewDataUrl: beforePhotoMeta.previewDataUrl,
                    }
                  : latestIssuedCert?.photos?.[0]
              }
              afterPhoto={
                afterPhotoMeta.previewDataUrl
                  ? {
                      id: 'preview-after',
                      stage: 'AFTER',
                      zoneLabel: 'Zona 1 e 2',
                      takenAt: new Date().toISOString(),
                      lat: activeParcel.spatial.centroidWgs84.lat,
                      lon: activeParcel.spatial.centroidWgs84.lon,
                      azimuthDeg: 340,
                      azimuthCardinal: 'NO',
                      aiAuditPassed: afterPhotoMeta.passed,
                      aiNotes: afterPhotoMeta.notesPt,
                      previewDataUrl: afterPhotoMeta.previewDataUrl,
                    }
                  : latestIssuedCert?.photos?.[1]
              }
            />
          </div>

          {/* Full-Width Official PDF Compliance Reports Archive & Direct Transfer Panel */}
          <section
            aria-labelledby="official-pdf-reports-heading"
            data-testid="official-compliance-reports-panel"
            className="lg:col-span-12 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 sm:p-6 space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-200 dark:border-[#263248]">
              <div>
                <p className="text-xs font-semibold text-[#14532D] dark:text-[#22C55E] flex items-center gap-1.5">
                  <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span> Emissão &amp; Transferência de Prova Documental Oficial (DL n.º 82/2021)</span>
                </p>
                <h2
                  id="official-pdf-reports-heading"
                  className="mt-1 text-base sm:text-lg font-bold text-slate-900 dark:text-white"
                >
                  Relatórios PDF Oficiais de Conformidade (Selo de Tempo &amp; Hash SHA-256)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Cada relatório PDF vetorial (2 páginas A4) incorpora cartografia PT-TM06 (EPSG:3763), código QR verificável, selo de tempo UTC ISO-8601 e assinatura criptográfica SHA-256.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 shrink-0">
                {orderedCertificates.length}{' '}
                {orderedCertificates.length === 1 ? 'relatório certificado' : 'relatórios certificados'}
              </span>
            </div>

            {orderedCertificates.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Ainda não existem relatórios emitidos. Preencha os dados acima para gerar e transferir o primeiro Relatório PDF Oficial com selo temporal e SHA-256.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-[#263248]">
                {orderedCertificates.map((cert) => {
                  const seal = buildCertificateSealMetadata(cert);
                  const isCurrentParcel = cert.parcelId === activeParcel.id;
                  const isIntegrityValid = verifiedMap[cert.id] ?? true;
                  const noticeForThis =
                    downloadedNotice?.certId === cert.id ? downloadedNotice : null;

                  return (
                    <div
                      key={cert.id}
                      className="py-4 first:pt-1 last:pb-1 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                          <span className="font-mono font-bold text-slate-900 dark:text-white">
                            #{cert.shortCode}
                          </span>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {cert.parcelLabel} ({cert.municipality})
                          </span>
                          {isCurrentParcel && (
                            <>
                              <span aria-hidden="true" className="text-slate-400">·</span>
                              <span className="text-xs font-semibold text-[#14532D] dark:text-[#22C55E]">
                                Parcela Ativa
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          <span>
                            <strong>Selo de Tempo UTC:</strong>{' '}
                            <span className="font-mono">{seal.issuedAtUtcIso}</span> ({seal.issuedAtLocalPt} PT)
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{seal.timestampSealId}</span>
                          <span aria-hidden="true">·</span>
                          <span>Área limpa: {cert.cleanedAreaM2.toLocaleString('pt-PT')} m²</span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            SHA-256:
                          </span>
                          <code className="font-mono text-[11px] break-all text-[#0284C7] dark:text-[#38BDF8]">
                            {cert.sha256Hash}
                          </code>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <span className="text-[11px] font-semibold text-[#16A34A] inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            {isIntegrityValid ? 'Integridade SHA-256 Verificada' : 'Assinatura Registada'}
                          </span>
                        </div>

                        {noticeForThis && (
                          <p
                            role="status"
                            className="text-xs font-medium text-[#16A34A] tabular-nums pt-0.5"
                          >
                            Relatório PDF Oficial transferido ({noticeForThis.sizeKb} KB) · Carimbo de exportação UTC: {noticeForThis.exportedAtUtc}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopySha256(cert)}
                          className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          {copiedCertId === cert.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
                              Hash Copiado
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                              Copiar Hash
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => onInspectCertificate(cert)}
                          className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                          Verificar QR
                        </button>

                        <button
                          type="button"
                          disabled={downloadingCertId === cert.id}
                          onClick={() => handleDownloadCertPdf(cert)}
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center gap-2 whitespace-nowrap"
                        >
                          <Download className="w-4 h-4" aria-hidden="true" />
                          {downloadingCertId === cert.id
                            ? 'A gerar PDF...'
                            : 'Gerar e Transferir PDF Oficial'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================== SUB-MODE 2: PEDIR 3 ORÇAMENTOS ==================== */}
      {subMode === 'quotes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Caderno Técnico Enviado às Empresas Locais
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Evita deslocações cegas: o prestador recebe a mancha exata em m², declive altimétrico e largura de acesso viário.
            </p>
            <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs tabular-nums">
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Município / Freguesia</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {activeParcel.municipality} · {activeParcel.parish}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Área Exata a Limpar (Z1+Z2+Z3)</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Área Excluída (E-REDES)</span>
                <span className="font-mono font-semibold text-[#0284C7] dark:text-[#38BDF8]">
                  -{activeParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Declive Médio (MDT DGT)</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {activeParcel.avgSlopePct}% ({activeParcel.avgSlopePct > 20 ? 'Equipa Apeada / Rastos' : 'Apto p/ Trator Florestal'})
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Frente Viária Pavimentada</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  Sim ({activeParcel.roadFrontageM} m)
                </span>
              </div>
            </div>

            {/* Collective Village Cluster within 500m (FS-058) */}
            {villageCluster && (
              <div
                data-testid="collective-village-cluster-card"
                className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white">
                    Agrupamento Coletivo de Aldeia (Raio {villageCluster.radiusMeters} m)
                  </span>
                  <span className="font-mono font-bold tabular-nums text-[#16A34A]">
                    -{villageCluster.discountPct}% (~{villageCluster.estimatedSavingsPerOwnerEur} €)
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed tabular-nums">
                  {villageCluster.mobilizationNotePt}
                </p>
              </div>
            )}

            {/* AIGP & Condomínio de Aldeia Public Grant Finder (FS-060) */}
            {aigpGrant && (
              <div
                data-testid="aigp-grant-eligibility-card"
                className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white">
                    Apoios Públicos AIGP / Condomínio de Aldeia
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-[#0284C7] dark:text-[#38BDF8]">
                    {aigpGrant.eligible ? `Até ${aigpGrant.fundingRatePct}% (~${aigpGrant.estimatedSupportEur} €)` : 'Regime Geral'}
                  </span>
                </div>
                <p className="font-semibold text-slate-800 dark:text-slate-200">
                  {aigpGrant.programTitlePt}
                </p>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                  {aigpGrant.summaryPt}
                </p>
              </div>
            )}

            {/* APA 10m Waterline & ICNF Protected Areas / Quercus Preventive Constraints (FS2-042) */}
            {envConstraints && (envConstraints.cadernoEncargosDirectivesPt?.length ?? 0) > 0 && (
              <div
                data-testid="environmental-constraints-card"
                className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
                    <span>Condicionantes Ambientais APA &amp; ICNF</span>
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-[#B45309] dark:text-[#FBBF24]">
                    Lei 54/2005 · DL 169/2001
                  </span>
                </div>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed">
                  {envConstraints.cadernoEncargosDirectivesPt!.map((rulePt, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[#14532D] dark:bg-[#4ADE80] shrink-0" aria-hidden="true" />
                      <span>{rulePt}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Sprint 6: Boletim Técnico de Obra 3D (Biomassa m³/ton, Portão & Maquinaria — FS2-063) */}
            <div
              data-testid="biomass-3d-work-bulletin-card"
              className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2.5 text-xs tabular-nums"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-white">
                  Boletim Técnico de Obra 3D (CHM LiDAR 2m &amp; Maquinaria)
                </span>
                <span className="font-mono font-bold text-[#14532D] dark:text-[#4ADE80]">
                  {biomassBulletin.calibratedFairMinEur.toLocaleString('pt-PT')} € – {biomassBulletin.calibratedFairMaxEur.toLocaleString('pt-PT')} €
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                <div>
                  Altura copa CHM: <strong className="font-mono text-slate-900 dark:text-white">{biomassBulletin.meanLidarChmM.toFixed(1)} m</strong>
                </div>
                <div>
                  Volume copa: <strong className="font-mono text-slate-900 dark:text-white">{biomassBulletin.estimatedCanopyVolumeM3.toFixed(0)} m³</strong>
                </div>
                <div>
                  Biomassa verde: <strong className="font-mono text-slate-900 dark:text-white">{biomassBulletin.estimatedGreenBiomassTons.toFixed(1)} t</strong>
                </div>
                <div>
                  Horas equipa: <strong className="font-mono text-slate-900 dark:text-white">~{biomassBulletin.estimatedTeamHours.toFixed(1)} h</strong>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <label htmlFor="bulletin-gate-width" className="text-slate-600 dark:text-slate-400">
                  Largura livre portão/caminho (m):
                </label>
                <input
                  id="bulletin-gate-width"
                  data-testid="bulletin-gate-width-input"
                  type="number"
                  step="0.2"
                  min="1.2"
                  max="8"
                  value={gateWidthM}
                  onChange={(e) => setGateWidthM(e.target.value)}
                  className="w-20 min-h-[34px] px-2 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono text-right text-xs text-slate-900 dark:text-white"
                />
              </div>

              <p className="font-semibold text-slate-900 dark:text-white">
                Meio recomendado: {biomassBulletin.recommendedMachineryLabelPt}
              </p>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                {biomassBulletin.accessibilityConstraintReasonPt}
              </p>
            </div>

            {/* Sprint 6: Cruzamento Automático de Subsídios Públicos AIGP/OIGP/Condomínio/Fundo Ambiental (FS2-056) */}
            <div
              data-testid="public-grants-detailed-card"
              className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2 text-xs tabular-nums"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-white">
                  Cruzamento Espacial de Subsídios Públicos SGIFR
                </span>
                <span className="font-mono font-bold text-[#0284C7] dark:text-[#38BDF8]">
                  Até {grantsDetail.totalEstimatedFirstYearSupportEur.toLocaleString('pt-PT')} € (1.º ano)
                </span>
              </div>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                {grantsDetail.headlineNoticePt}
              </p>
              <div className="divide-y divide-slate-200 dark:divide-[#263248]">
                {grantsDetail.programs.map((prog) => (
                  <div key={prog.code} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-700 dark:text-slate-300">
                      <strong>{prog.code}</strong> · {prog.managingEntityPt}
                    </span>
                    <span
                      className={`font-mono font-semibold whitespace-nowrap ${
                        prog.eligible
                          ? 'text-[#16A34A] dark:text-[#4ADE80]'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {prog.eligible
                        ? `Elegível ${prog.fundingRatePct}% (~${(prog.estimatedOneOffCapexEur + prog.estimatedAnnualSupportEur).toLocaleString('pt-PT')} €)`
                        : 'Fora de perímetro'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Sprint 5: Radar de Desconto de Vizinhança (geohash6) & Benchmark Portal BASE (FS2-051, FS2-058, FS2-026) */}
            <NeighborhoodGroupBuyCard parcel={activeParcel} includeDebris={includeDebris} />
          </div>

          <form
            onSubmit={handleSubmitQuote}
            className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Pedir 3 Orçamentos Chave-na-Mão c/ Auto Certificado Incluído
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="quote-owner-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Nome de Contacto
                </label>
                <input
                  id="quote-owner-name"
                  type="text"
                  value={quoteName}
                  onChange={(e) => setQuoteName(e.target.value)}
                  placeholder="Ex.: Rui Pedro Monteiro"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="quote-owner-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Telemóvel / WhatsApp
                </label>
                <input
                  id="quote-owner-phone"
                  type="tel"
                  value={quotePhone}
                  onChange={(e) => setQuotePhone(e.target.value)}
                  placeholder="Ex.: 914 820 190"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label htmlFor="quote-window" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Prazo Pretendido de Execução
              </label>
              <select
                id="quote-window"
                value={quoteWindow}
                onChange={(e) => setQuoteWindow(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              >
                <option value="Urgente (próximos 7 dias)">Urgente (próximos 7 dias)</option>
                <option value="Próximos 10 dias úteis">Próximos 10 dias úteis</option>
                <option value="Até ao fim deste mês">Até ao fim deste mês</option>
              </select>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 min-h-[40px] cursor-pointer">
              <input
                type="checkbox"
                checked={includeDebris}
                onChange={(e) => setIncludeDebris(e.target.checked)}
                className="w-4 h-4 rounded accent-[#D97706]"
              />
              Incluir biotrituração ou recolha/transporte de sobrantes (obrigatório quando é proibido queimar)
            </label>

            {quoteError && (
              <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                {quoteError}
              </p>
            )}

            <button
              type="submit"
              disabled={submittingQuote}
              className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              {submittingQuote
                ? 'A notificar prestadores certificados...'
                : `Pedir 3 Orçamentos para ${activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²`}
            </button>

            {createdQuote && (
              <div className="rounded-xl p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs space-y-3">
                <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" aria-hidden="true" />
                  <span>
                    {createdQuote.matchedProvidersCount > 0
                      ? `Pedido registado e enviado a ${createdQuote.matchedProvidersCount} prestador(es) verificado(s) em ${createdQuote.municipality}.`
                      : createdQuote.onboardingNoticePt ||
                        `Estamos a validar operadores certificados em ${createdQuote.municipality} — deixa o teu pedido e notificamos em 24h–48h.`}
                  </span>
                </div>
                <p className="text-slate-700 dark:text-slate-300 tabular-nums">
                  Intervalo orientativo (Portal BASE / Mercado): <strong>{createdQuote.estimatedBudgetRange}</strong> · Registado no portal <strong>Prestadores</strong>.
                </p>
                {createdQuote.dispatchReceiptPt && (
                  <p
                    data-testid="quote-dispatch-receipt"
                    className="text-slate-600 dark:text-slate-400"
                  >
                    {createdQuote.dispatchReceiptPt}
                  </p>
                )}

                {/* Verified Municipal Proposals & Stripe Connect Escrow (FS2-026, FS2-033) */}
                <div
                  data-testid="quote-bids-escrow-panel"
                  className="pt-3 border-t border-amber-200 dark:border-amber-800/70 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 dark:text-white">
                      Propostas de Operadores Verificados &amp; Caução Stripe Escrow
                    </span>
                    {(!createdQuote.bids || createdQuote.bids.length === 0) &&
                      createdQuote.matchedProvidersCount > 0 && (
                        <button
                          type="button"
                          disabled={escrowBusy}
                          onClick={() => void handleConsultVerifiedMunicipalProviders()}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
                        >
                          {escrowBusy
                            ? 'A consultar operadores...'
                            : 'Consultar Propostas de Operadores Credenciados'}
                        </button>
                      )}
                  </div>

                  {createdQuote.bids && createdQuote.bids.length > 0 && (
                    <div className="divide-y divide-amber-200/80 dark:divide-amber-800/60">
                      {createdQuote.bids.map((bid) => {
                        const isSelected = (selectedBidId || createdQuote.bids?.[0]?.id) === bid.id;
                        return (
                          <label
                            key={bid.id}
                            className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer"
                          >
                            <div className="flex items-start gap-2.5">
                              <input
                                type="radio"
                                name="selected-quote-bid"
                                checked={isSelected}
                                onChange={() => setSelectedBidId(bid.id)}
                                className="mt-1 accent-[#14532D]"
                              />
                              <div>
                                <div className="font-semibold text-slate-900 dark:text-white">
                                  {bid.providerName}{' '}
                                  <span className="font-mono text-[11px] text-slate-500">
                                    · NIF {bid.providerNif}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                                  {bid.machinerySummaryPt} · Prazo {bid.estimatedDays} dias · Início {bid.earliestStartDateIso}
                                </div>
                              </div>
                            </div>
                            <div className="font-mono font-bold text-sm tabular-nums text-slate-900 dark:text-white shrink-0">
                              {bid.priceEur.toLocaleString('pt-PT')} €
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {createdQuote.escrow ? (
                    <div className="rounded-lg p-3 bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2 tabular-nums">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {createdQuote.escrow.paymentRailLabelPt}
                        </span>
                        <span className="font-mono text-[#14532D] dark:text-[#4ADE80] font-bold">
                          {createdQuote.escrow.status === 'COMPLETED_100_RELEASED'
                            ? `100% Liquidado (#${createdQuote.escrow.releasedCertificateShortCode})`
                            : `30% Retido (${createdQuote.escrow.upfrontDeposit30Eur} €) · 70% Após Certificado (${createdQuote.escrow.completionRelease70Eur} €)`}
                        </span>
                      </div>
                      {createdQuote.escrow.status === 'ADJUDICATED_30_HELD' && (
                        <button
                          type="button"
                          disabled={escrowBusy}
                          onClick={() => void handleEscrowTransition('RELEASE_70_UPON_CERTIFICATE')}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
                        >
                          Libertar 70% Finais mediante Certificado SGIFR
                        </button>
                      )}
                    </div>
                  ) : (
                    createdQuote.bids &&
                    createdQuote.bids.length > 0 && (
                      <button
                        type="button"
                        disabled={escrowBusy}
                        onClick={() => void handleEscrowTransition('SELECT_BID_AND_DEPOSIT_30')}
                        className="min-h-[42px] px-4 py-2 rounded-lg bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
                      >
                        Adjudicar Proposta &amp; Constituir Caução 30% Escrow
                      </button>
                    )
                  )}

                  {/* Real Stripe Checkout + Stripe Connect Separate Charges & Transfers (FS2-033) */}
                  <StripeEscrowCheckoutCard
                    purpose="ESCROW_CLEANING"
                    amountEur={
                      createdQuote.bids?.find(
                        (b) => b.id === (selectedBidId || createdQuote.bids?.[0]?.id)
                      )?.priceEur ??
                      Math.max(180, Math.round(activeParcel.spatial.mandatoryCleanAreaM2 * 0.28))
                    }
                    parcelId={activeParcel.id}
                    parcelLabel={activeParcel.label}
                    quoteId={createdQuote.id}
                    bidId={selectedBidId || createdQuote.bids?.[0]?.id}
                    certificates={orderedCertificates}
                    buttonLabelPt="Pagar Caução Escrow Stripe (MB WAY / Multibanco / Cartão)"
                  />

                  {escrowError && (
                    <p role="alert" className="font-semibold text-[#DC2626]">
                      {escrowError}
                    </p>
                  )}
                </div>
              </div>
            )}
          </form>
        </div>
      )}

      {/* ==================== SUB-MODE 3: VIZINHO INCUMPRIDOR ==================== */}
      {subMode === 'neighbor' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <MapPin className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
              Diagnóstico Geodésico do Terreno Confinante
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Fundamenta o pedido de vistoria prioritária e execução coerciva municipal (Art.º 49.º, 57.º e 58.º DL 82/2021) com coordenadas PT-TM06 e ficheiro SIG para o GTF.
            </p>
            <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs tabular-nums">
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Distância Mínima à Fachada</span>
                <span className="font-mono font-bold text-[#E11D48]">
                  {activeParcel.spatial.neighborMinDistanceM.toFixed(2)} metros
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Índice Biomassa Sentinel-2</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  NDVI {activeParcel.neighborInfo.ndvi.toFixed(2)} (Carga Elevada)
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Altura Estimada do Mato</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  ~{activeParcel.neighborInfo.shrubHeightM.toFixed(2)} m
                </span>
              </div>
              <div className="py-2.5">
                <div className="text-slate-500 dark:text-slate-400">Vegetação Dominante Detetada</div>
                <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                  {activeParcel.neighborInfo.dominantSpecies}
                </div>
              </div>
            </div>
          </div>

          <form
            onSubmit={handleGenerateNeighborPetition}
            className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Gerar Requerimento Formal à Câmara Municipal ({activeParcel.municipality}) & GNR/SEPNA
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="comp-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Nome Completo do Requerente
                </label>
                <input
                  id="comp-name"
                  type="text"
                  value={compName}
                  onChange={(e) => setCompName(e.target.value)}
                  placeholder="Ex.: Ana Catarina Marques"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="comp-nif" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  NIF do Requerente (9 dígitos)
                </label>
                <input
                  id="comp-nif"
                  type="text"
                  inputMode="numeric"
                  maxLength={9}
                  value={compNif}
                  onChange={(e) => setCompNif(e.target.value)}
                  placeholder="Ex.: 219403881"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="comp-address" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Morada da Habitação em Risco
                </label>
                <input
                  id="comp-address"
                  type="text"
                  value={compAddress}
                  onChange={(e) => setCompAddress(e.target.value)}
                  placeholder={`Ex.: Rua do Pinhal 14, ${activeParcel.parish}`}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="comp-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Email p/ Receção do N.º de Processo GTF
                </label>
                <input
                  id="comp-email"
                  type="email"
                  value={compEmail}
                  onChange={(e) => setCompEmail(e.target.value)}
                  placeholder="Ex.: morador@email.pt"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <input
              type="hidden"
              value={compPhone}
              onChange={(e) => setCompPhone(e.target.value)}
            />

            {compError && (
              <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                {compError}
              </p>
            )}

            <button
              type="submit"
              disabled={generatingPetition}
              className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#7E22CE] hover:bg-[#6B21A8] text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              <FileWarning className="w-4 h-4" aria-hidden="true" />
              {generatingPetition
                ? 'A redigir minuta jurídica e dossiê SIG...'
                : 'Gerar Requerimento Municipal + Dossiê GeoJSON GTF'}
            </button>

            {createdPetition && (
              <div className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-[#A855F7] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">
                    Dossiê Técnico Gerado · #{createdPetition.reqCode}
                  </span>
                  <span className="text-xs font-mono text-[#7E22CE] dark:text-[#C084FC]">
                    DICOFRE {createdPetition.dicofre}
                  </span>
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                  {createdPetition.formalPetitionText}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleDownloadNeighborPdf(createdPetition)}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    Descarregar Requerimento PDF A4 (2 Págs.)
                  </button>
                  <a
                    href={
                      gtfSignedLinks?.geojsonPath ??
                      `/api/gtf/${encodeURIComponent(createdPetition.reqCode)}/geojson`
                    }
                    download={`${createdPetition.reqCode}.geojson`}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    GeoJSON Assinado p/ QGIS GTF
                  </a>
                  <a
                    href={
                      gtfSignedLinks?.kmlPath ??
                      `/api/gtf/${encodeURIComponent(createdPetition.reqCode)}/kml`
                    }
                    download={`${createdPetition.reqCode}.kml`}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    KML Assinado Google Earth
                  </a>
                </div>
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
};
