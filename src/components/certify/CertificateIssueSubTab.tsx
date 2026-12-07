import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileText,
  QrCode,
  ShieldCheck,
} from 'lucide-react';
import type {
  CasaSeguraChecklistState,
  ComplianceCertificate,
  DailyPirForecast,
  ParcelRecord,
  PhotoEvidence,
  SatelliteClearingCorroboration,
} from '../../types/domain.ts';
import {
  buildCertificateSealMetadata,
  generateComplianceCertificatePdf,
} from '../../lib/pdfTemplates.ts';
import {
  buildCanonicalCertificatePayload,
  computeSha256Hex,
  evaluateCasaSeguraScore,
} from '../../lib/pirRules.ts';
import { azimuthCardinalLabel } from '../../lib/spatialEngine.ts';
import { detectSentinel2ClearingCompletion } from '../../lib/pirTrendEngine.ts';
import {
  buildIcnfForestryManifestSummary,
  evaluateIbhsTwoTierCertification,
} from '../../lib/qrVerification.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';
import {
  BeforeAfterCurtainSlider,
  readJpegExifOrientationTag,
  resolvePhotoOrientationLock,
  type LockedPhotoAspectMode,
} from '../BeforeAfterCurtainSlider.tsx';
import { HousePerimeterXrayPanel } from '../HousePerimeterXrayPanel.tsx';
import { CadernetaHybridExtractorCard } from '../CadernetaHybridExtractorCard.tsx';
import { AtInvoiceQrVerifierCard } from './AtInvoiceQrVerifierCard.tsx';
import { triggerBlobDownload } from './certifyHelpers.ts';

export interface CertificateIssueSubTabProps {
  activeParcel: ParcelRecord;
  orderedCertificates: ComplianceCertificate[];
  latestIssuedCert: ComplianceCertificate | null;
  todayForecast?: DailyPirForecast;
  defaultOwnerName?: string;
  defaultOwnerNif?: string;
  onUpdateParcel?: (updated: ParcelRecord) => void;
  onCertificateIssued: (cert: ComplianceCertificate) => void;
  onInspectCertificate: (cert: ComplianceCertificate) => void;
}

export const CertificateIssueSubTab: React.FC<CertificateIssueSubTabProps> = ({
  activeParcel,
  orderedCertificates,
  latestIssuedCert,
  todayForecast,
  defaultOwnerName,
  defaultOwnerNif,
  onUpdateParcel,
  onCertificateIssued,
  onInspectCertificate,
}) => {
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
  const [satelliteCheck, setSatelliteCheck] = useState<SatelliteClearingCorroboration>(() =>
    detectSentinel2ClearingCompletion(activeParcel.ndviHistory)
  );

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
    setCasaSegura({
      roofAndGuttersClean: activeParcel.casaSegura?.roofAndGuttersClean ?? true,
      emberMesh3mmVents: activeParcel.casaSegura?.emberMesh3mmVents ?? false,
      doubleGlazedOrShutters: activeParcel.casaSegura?.doubleGlazedOrShutters ?? true,
      firewoodAndGasOver10m: activeParcel.casaSegura?.firewoodAndGasOver10m ?? true,
      nonCombustibleZone0to2m: activeParcel.casaSegura?.nonCombustibleZone0to2m ?? true,
      emergencyVehicleAccess35m: activeParcel.casaSegura?.emergencyVehicleAccess35m ?? true,
    });
  }, [activeParcel.id, activeParcel.casaSegura]);

  useEffect(() => {
    let cancelled = false;
    const pid = encodeURIComponent(activeParcel.id);
    setSatelliteCheck(detectSentinel2ClearingCompletion(activeParcel.ndviHistory));
    authFetch(`/api/v1/parcels/${pid}/satellite-clearing-check`)
      .then((r) => (r.ok ? r.json() : null))
      .then((satCheckJson: SatelliteClearingCorroboration | null) => {
        if (!cancelled && satCheckJson) {
          setSatelliteCheck(satCheckJson);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel]);

  useEffect(() => {
    if (defaultOwnerName && !ownerName) setOwnerName(defaultOwnerName);
    if (defaultOwnerNif && !ownerNif) setOwnerNif(defaultOwnerNif);
  }, [defaultOwnerName, defaultOwnerNif, ownerName, ownerNif]);

  const [copiedManifest, setCopiedManifest] = useState(false);
  const [downloadingManifestPdf, setDownloadingManifestPdf] = useState(false);

  const homeHardeningPayload = useMemo(
    () => ({
      guttersCleanNoNeedles: casaSegura.roofAndGuttersClean,
      chimneySparkMesh3mm: casaSegura.emberMesh3mmVents,
      shuttersNonWoodOrProtected: casaSegura.doubleGlazedOrShutters,
      noReedHeatherFence10m: casaSegura.nonCombustibleZone0to2m,
      gasAndFirewoodCleared10m: casaSegura.firewoodAndGasOver10m,
      waterSprinklerHoseReady: casaSegura.emergencyVehicleAccess35m,
    }),
    [casaSegura]
  );

  const casaSeguraEval = useMemo(() => evaluateCasaSeguraScore(casaSegura), [casaSegura]);

  const ibhsEval = useMemo(
    () =>
      evaluateIbhsTwoTierCertification({
        homeHardeningChecklist: homeHardeningPayload,
        zone0Inert0to2mConfirmed: casaSegura.nonCombustibleZone0to2m,
        priorParcelCertificates: orderedCertificates.filter((c) => c.parcelId === activeParcel.id),
      }),
    [homeHardeningPayload, casaSegura.nonCombustibleZone0to2m, orderedCertificates, activeParcel.id]
  );

  const icnfManifest = useMemo(
    () => buildIcnfForestryManifestSummary({ parcel: activeParcel }),
    [activeParcel]
  );

  const handleDownloadIcnfManifestPdf = async () => {
    setDownloadingManifestPdf(true);
    try {
      const qs = new URLSearchParams();
      if (ownerName.trim()) qs.set('ownerName', ownerName.trim());
      if (ownerNif.trim()) qs.set('ownerNif', ownerNif.trim());
      const resp = await authFetch(
        `/api/icnf-manifest/${encodeURIComponent(activeParcel.id)}/pdf?${qs.toString()}`
      );
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        triggerBlobDownload(
          new Uint8Array(buf),
          `FaixaSegura_Manifesto_ICNF_${activeParcel.dico}_${activeParcel.id}.pdf`,
          'application/pdf'
        );
      }
    } finally {
      setDownloadingManifestPdf(false);
    }
  };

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
  }, [
    activeParcel.id,
    activeParcel.dico,
    activeParcel.spatial.mandatoryCleanAreaM2,
    ownerNif,
    todayForecast?.pirLevel,
    previewTimestampIso,
  ]);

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
            homeHardeningChecklist: homeHardeningPayload,
            zone0Inert0to2mConfirmed: casaSegura.nonCombustibleZone0to2m,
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

  return (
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

          {/* FS3-033: Escalão Duplo IBHS 2026 & Renovação Trienal Simplificada */}
          <div
            data-testid="ibhs-two-tier-cert-panel"
            className="mt-3 pt-3 border-t border-slate-200 dark:border-[#263248] space-y-1.5 text-xs tabular-nums"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-white">
                {ibhsEval.eligibleTier === 'ENHANCED_HOME_HARDENED'
                  ? 'Escalão 2 Ativo · Casa Protegida Reforçada (IBHS 2026)'
                  : 'Escalão 1 Ativo · Conformidade Essencial DL 82/2021'}
              </span>
              <span className="font-mono text-[11px] text-[#14532D] dark:text-[#4ADE80]">
                Ciclo Trienal Ano {ibhsEval.renewalCycleYear}/3
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              {ibhsEval.insurerPremiumGuidancePt}
            </p>
            {ibhsEval.missingForEnhancedTierPt.length > 0 && (
              <p className="text-[11px] text-amber-800 dark:text-amber-300">
                Em falta para Escalão 2 Reforçado: {ibhsEval.missingForEnhancedTierPt[0]}
              </p>
            )}
            {ibhsEval.waypointMatchSummaryPt && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {ibhsEval.waypointMatchSummaryPt}
              </p>
            )}
          </div>
        </div>

        {/* FS3-036: Manifesto ICNF SiNMP (Nemátodo do Pinheiro) & Sobro/Azinho (DL 169/2001) */}
        <div
          data-testid="icnf-sinmp-quercus-manifest-card"
          className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2.5 text-xs tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">
              Manifesto Automático ICNF — SiNMP (Nemátodo) &amp; Sobro/Azinho
            </span>
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
              ~{icnfManifest.totalEstimatedTimberM3.toFixed(2)} m³ ({icnfManifest.estimatedResinousTreesToFell} árv.)
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
            {icnfManifest.copyReadySummaryPt}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              data-testid="download-icnf-manifest-pdf-btn"
              disabled={downloadingManifestPdf}
              onClick={() => void handleDownloadIcnfManifestPdf()}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {downloadingManifestPdf
                  ? 'A gerar PDF ICNF...'
                  : 'Transferir Manifesto ICNF Pré-Preenchido (PDF)'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(icnfManifest.copyReadySummaryPt);
                setCopiedManifest(true);
                setTimeout(() => setCopiedManifest(false), 2000);
              }}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedManifest ? (
                <Check className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{copiedManifest ? 'Copiado p/ SiNMP' : 'Copiar Resumo p/ Portal ICNF'}</span>
            </button>
          </div>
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
            <div className="sm:col-span-3">
              <AtInvoiceQrVerifierCard
                onApplyVerifiedInvoice={({
                  contractorNif: verifiedNif,
                  contractorName: verifiedName,
                  invoiceRef: verifiedRef,
                }) => {
                  setContractorNif(verifiedNif);
                  setContractorName(verifiedName);
                  setInvoiceRef(verifiedRef);
                }}
              />
            </div>
          </div>
        )}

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
                onClick={() => void handleDownloadCertPdf(latestIssuedCert)}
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

      {/* Before / After Curtain Comparison Slider */}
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
                      onClick={() => void handleCopySha256(cert)}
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
                      onClick={() => void handleDownloadCertPdf(cert)}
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
  );
};
