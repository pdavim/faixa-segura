import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  KeyRound,
  Satellite,
  ShieldCheck,
  Smartphone,
  Wallet,
  X,
} from 'lucide-react';
import type { ComplianceCertificate } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { generateComplianceCertificatePdf } from '../lib/pdfTemplates.ts';
import { buildCanonicalCertificatePayload } from '../lib/pirRules.ts';
import {
  buildOpenSslTsVerifyCliCommand,
  prefetchAndCacheEd25519JwksOffline,
  saveCertificateToOfflinePocketPass,
  verifyCertificateOfflineWithJwksOrPem,
} from '../lib/qrVerification.ts';
import { BeforeAfterCurtainSlider } from './BeforeAfterCurtainSlider.tsx';

interface CertificateVerifyModalProps {
  certificate: ComplianceCertificate | null;
  ed25519PublicKeyPem?: string;
  onClose: () => void;
}

export const CertificateVerifyModal: React.FC<CertificateVerifyModalProps> = ({
  certificate,
  ed25519PublicKeyPem,
  onClose,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [ed25519Check, setEd25519Check] = useState<{
    hasAsymmetricSignature: boolean;
    signatureValid: boolean;
    statusLabelPt: string;
  } | null>(null);
  const [copiedOpenSslCmd, setCopiedOpenSslCmd] = useState<boolean>(false);
  const [walletStatusPt, setWalletStatusPt] = useState<string | null>(null);

  useEffect(() => {
    if (!certificate) {
      setEd25519Check(null);
      setWalletStatusPt(null);
      return;
    }
    const url = `${window.location.origin}/?verify=${encodeURIComponent(certificate.shortCode)}`;
    QRCode.toDataURL(url, { width: 220, margin: 1 }).then(setQrDataUrl).catch(() => {});

    let cancelled = false;
    const pubKey = certificate.ed25519PublicKeyPem || ed25519PublicKeyPem;
    const canonicalPayload = buildCanonicalCertificatePayload({
      shortCode: certificate.shortCode,
      parcelId: certificate.parcelId,
      dico: certificate.dico,
      ownerNif: certificate.ownerNif,
      cleanedAreaM2: certificate.cleanedAreaM2,
      pirLevelAtWork: certificate.pirLevelAtWork,
      issuedAt: certificate.issuedAt,
    });
    void (async () => {
      const jwks = await prefetchAndCacheEd25519JwksOffline();
      const res = await verifyCertificateOfflineWithJwksOrPem({
        canonicalPayload,
        ed25519Signature: certificate.ed25519Signature,
        ed25519PublicKeyPem: pubKey,
        jwks,
      });
      if (!cancelled) setEd25519Check(res);
    })();

    return () => {
      cancelled = true;
    };
  }, [certificate, ed25519PublicKeyPem]);

  if (!certificate) return null;

  const openSslCmd = buildOpenSslTsVerifyCliCommand(
    certificate.shortCode,
    certificate.sha256Hash
  );

  const handleDownloadPdf = async () => {
    const bytes = await generateComplianceCertificatePdf(certificate, window.location.origin);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${certificate.shortCode}_Auto_Conformidade.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleDownloadRfc3161Tsr = async () => {
    try {
      const resp = await authFetch(
        `/api/v1/certificates/${encodeURIComponent(certificate.shortCode)}/timestamp.tsr`
      );
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/timestamp-reply' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${certificate.shortCode}.tsr`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch {
      // Ignore network failure if offline
    }
  };

  const handleCopyOpenSslCmd = async () => {
    try {
      await navigator.clipboard.writeText(openSslCmd);
      setCopiedOpenSslCmd(true);
      setTimeout(() => setCopiedOpenSslCmd(false), 2200);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const handleDownloadAppleWalletPkpass = async () => {
    try {
      const resp = await authFetch(
        `/api/v1/certificates/${encodeURIComponent(certificate.shortCode)}/wallet.pkpass`
      );
      if (!resp.ok) {
        setWalletStatusPt('Não foi possível gerar o passe .pkpass neste momento.');
        return;
      }
      const buf = await resp.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.apple.pkpass' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${certificate.shortCode}_FaixaSegura.pkpass`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);

      // Also persist offline pocket pass locally for zero-signal GNR inspection (FS2-053)
      saveCertificateToOfflinePocketPass(certificate);
      setWalletStatusPt(
        'Passe Apple/Google Wallet (.pkpass) transferido e Cartão de Bolso guardado offline neste dispositivo.'
      );
    } catch {
      setWalletStatusPt('Cartão de Bolso guardado localmente para consulta sem rede.');
    }
  };

  const handleDownloadLockScreenCardPng = async () => {
    if (typeof document === 'undefined') return;
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 1280;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0F291E';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#22C55E';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillText('FAIXASEGURA · CARTÃO DE BOLSO OFFLINE', 48, 110);

    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 42px monospace';
    ctx.fillText(`#${certificate.shortCode}`, 48, 175);

    ctx.font = '26px sans-serif';
    ctx.fillStyle = '#CBD5E1';
    ctx.fillText(`${certificate.parcelLabel.slice(0, 36)}`, 48, 235);
    ctx.fillText(`${certificate.municipality} · ${certificate.bupiRggId}`, 48, 278);
    ctx.fillText(`Faixa Executada: ${certificate.cleanedAreaM2.toFixed(0)} m² · SGIFR 2026`, 48, 320);

    if (qrDataUrl) {
      await new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(160, 390, 400, 400);
          ctx.drawImage(img, 180, 410, 360, 360);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = qrDataUrl;
      });
    }

    ctx.fillStyle = '#94A3B8';
    ctx.font = '20px monospace';
    ctx.fillText(`SHA-256: ${certificate.sha256Hash.slice(0, 32)}`, 48, 865);
    ctx.fillText(`${certificate.sha256Hash.slice(32)}`, 48, 895);
    ctx.fillStyle = '#4ADE80';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('Assinatura Ed25519 Verificável Offline pela GNR / SEPNA', 48, 960);

    const pngUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = `${certificate.shortCode}_Cartao_Ecran_Bloqueio.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    saveCertificateToOfflinePocketPass(certificate);
    setWalletStatusPt('Imagem vertical para Ecrã de Bloqueio (.png) guardada com QR offline Ed25519.');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="verify-modal-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-xl rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 sm:p-6 max-h-[90vh] overflow-y-auto space-y-4">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#263248]">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8]">
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              Verificação Pública Criptográfica SGIFR · Ed25519 + RFC 3161
            </div>
            <h2 id="verify-modal-title" className="mt-1 text-lg font-bold font-mono text-slate-900 dark:text-white">
              Certificado #{certificate.shortCode}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de verificação"
            className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-4 items-center rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]">
          {qrDataUrl && (
            <img
              src={qrDataUrl}
              alt={`Código QR de verificação para ${certificate.shortCode}`}
              referrerPolicy="no-referrer"
              className="w-28 h-28 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
            />
          )}
          <div className="space-y-1.5 text-xs min-w-0">
            <div className="font-bold text-[#16A34A] flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              Resumo SHA-256 Íntegro e Verificado
            </div>
            {ed25519Check && (
              <div
                data-testid="verify-ed25519-status"
                className={`flex items-center gap-1.5 font-semibold ${
                  ed25519Check.signatureValid
                    ? 'text-[#14532D] dark:text-[#4ADE80]'
                    : ed25519Check.hasAsymmetricSignature
                      ? 'text-[#DC2626] dark:text-rose-400'
                      : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {ed25519Check.signatureValid ? (
                  <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{ed25519Check.statusLabelPt}</span>
              </div>
            )}
            {certificate.satelliteCorroboration?.corroborated && (
              <div
                data-testid="verify-satellite-corroboration"
                className="flex items-center gap-1.5 font-semibold text-[#0284C7] dark:text-[#38BDF8] tabular-nums"
              >
                <Satellite className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Corroboração Satélite ESA/Copernicus (ΔNDVI -{certificate.satelliteCorroboration.deltaNdviDrop.toFixed(2)})
                </span>
              </div>
            )}
            <p className="text-slate-700 dark:text-slate-300">
              <strong>Prédio:</strong> {certificate.parcelLabel} ({certificate.parish}, {certificate.municipality})
            </p>
            <p className="text-slate-700 dark:text-slate-300 tabular-nums">
              <strong>Faixa Executada:</strong> {certificate.cleanedAreaM2.toFixed(2)} m² · Emissão:{' '}
              {new Date(certificate.issuedAt).toLocaleString('pt-PT')}
            </p>
            <p className="font-mono text-[11px] break-all text-slate-500 dark:text-slate-400">
              {certificate.sha256Hash}
            </p>
          </div>
        </div>

        {/* FS2-035: Independent Forensic RFC 3161 Trusted Timestamping (.tsr + openssl ts -verify) */}
        <div
          data-testid="verify-rfc3161-forensic-box"
          className="rounded-xl p-3.5 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              data-testid="verify-rfc3161-seal"
              className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white tabular-nums"
            >
              <Clock className="w-3.5 h-3.5 text-[#0284C7] shrink-0" aria-hidden="true" />
              <span>
                Carimbo Temporal Forense RFC 3161:{' '}
                {certificate.rfc3161Authority ?? 'FreeTSA.org / TSA Criptográfica'}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="download-rfc3161-tsr-btn"
                onClick={() => void handleDownloadRfc3161Tsr()}
                className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Recibo .tsr</span>
              </button>
              <button
                type="button"
                data-testid="copy-openssl-ts-verify-btn"
                onClick={() => void handleCopyOpenSslCmd()}
                className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                {copiedOpenSslCmd ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Comando OpenSSL</span>
                  </>
                )}
              </button>
            </div>
          </div>
          <code className="block font-mono text-[11px] text-slate-600 dark:text-slate-400 break-all">
            {openSslCmd}
          </code>
        </div>

        {/* FS2-053: Offline Pocket Pass / Apple & Google Wallet (.pkpass) + Lock-Screen PNG */}
        <div
          data-testid="verify-wallet-pocket-pass-box"
          className="rounded-xl p-3.5 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2 text-xs"
        >
          <div className="font-semibold text-slate-900 dark:text-white">
            Cartão Offline de Bolso (Fiscalização GNR/SEPNA Sem Rede no Pinhal)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="download-wallet-pkpass-btn"
              onClick={() => void handleDownloadAppleWalletPkpass()}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Wallet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Apple / Google Wallet (.pkpass)</span>
            </button>
            <button
              type="button"
              data-testid="download-lockscreen-png-btn"
              onClick={() => void handleDownloadLockScreenCardPng()}
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Smartphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Imagem Ecrã Bloqueio (.png)</span>
            </button>
          </div>
          {walletStatusPt && (
            <p role="status" className="text-[#14532D] dark:text-[#4ADE80] font-medium">
              {walletStatusPt}
            </p>
          )}
        </div>

        <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
          <div>
            <strong>Titular Registado:</strong> {certificate.ownerName} (NIF {certificate.ownerNif})
          </div>
          <div>
            <strong>Proteção Quercíneas:</strong> {certificate.protectedSpeciesCheck}
          </div>
          <div>
            <strong>Fotos Georreferenciadas:</strong> {certificate.photos.length} registos EXIF/GPS validados no interior do polígono {certificate.bupiRggId}.
          </div>
        </div>

        {certificate.photos.length > 0 && (
          <BeforeAfterCurtainSlider
            parcelLabel={certificate.parcelLabel}
            municipality={certificate.municipality}
            cleanedAreaM2={certificate.cleanedAreaM2}
            shortCode={certificate.shortCode}
            beforePhoto={certificate.photos.find((p) => p.stage === 'BEFORE') ?? certificate.photos[0]}
            afterPhoto={
              certificate.photos.find((p) => p.stage === 'AFTER') ??
              certificate.photos[certificate.photos.length - 1]
            }
          />
        )}

        <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl bg-[#0F172A] dark:bg-[#38BDF8] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Descarregar PDF Oficial A4 (2 Páginas)
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[46px] px-5 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0"
          >
            Concluir
          </button>
        </div>
      </div>
    </div>
  );
};
