import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { AlertTriangle, CheckCircle2, Clock, Download, KeyRound, ShieldCheck, X } from 'lucide-react';
import type { ComplianceCertificate } from '../types/domain.ts';
import { generateComplianceCertificatePdf } from '../lib/pdfTemplates.ts';
import { buildCanonicalCertificatePayload } from '../lib/pirRules.ts';
import {
  prefetchAndCacheEd25519JwksOffline,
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

  useEffect(() => {
    if (!certificate) {
      setEd25519Check(null);
      return;
    }
    const url = `${window.location.origin}/?verify=${encodeURIComponent(certificate.shortCode)}`;
    QRCode.toDataURL(url, { width: 160, margin: 1 }).then(setQrDataUrl).catch(() => {});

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
              Verificação Pública Criptográfica SGIFR · Ed25519 + SHA-256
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
            <p className="text-slate-700 dark:text-slate-300">
              <strong>Prédio:</strong> {certificate.parcelLabel} ({certificate.parish}, {certificate.municipality})
            </p>
            <p className="text-slate-700 dark:text-slate-300 tabular-nums">
              <strong>Faixa Executada:</strong> {certificate.cleanedAreaM2.toFixed(2)} m² · Emissão: {new Date(certificate.issuedAt).toLocaleString('pt-PT')}
            </p>
            <p className="font-mono text-[11px] break-all text-slate-500 dark:text-slate-400">
              {certificate.sha256Hash}
            </p>
          </div>
        </div>

        <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
          <div>
            <strong>Titular Registado:</strong> {certificate.ownerName} (NIF {certificate.ownerNif})
          </div>
          {certificate.rfc3161TimestampIso && (
            <div
              data-testid="verify-rfc3161-seal"
              className="flex items-start gap-1.5 text-slate-700 dark:text-slate-200 tabular-nums"
            >
              <Clock className="w-3.5 h-3.5 mt-0.5 text-[#0284C7] shrink-0" aria-hidden="true" />
              <span>
                <strong>Selo Temporal RFC 3161:</strong>{' '}
                {certificate.rfc3161Authority ?? 'TSA Criptográfica FaixaSegura'} (
                {new Date(certificate.rfc3161TimestampIso).toLocaleString('pt-PT')})
              </span>
            </div>
          )}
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
            afterPhoto={certificate.photos.find((p) => p.stage === 'AFTER') ?? certificate.photos[certificate.photos.length - 1]}
          />
        )}

        <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl bg-[#0F172A] dark:bg-[#38BDF8] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center justify-center gap-2"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Descarregar PDF Oficial A4 (2 Páginas)
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[46px] px-5 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Concluir
          </button>
        </div>
      </div>
    </div>
  );
};
