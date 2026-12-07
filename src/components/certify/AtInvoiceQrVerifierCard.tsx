import React, { useRef, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, QrCode } from 'lucide-react';
import type { AtFiscalInvoiceQrVerification } from '../../types/domain.ts';
import {
  buildSampleForestryAtQrPayload,
  decodeAtQrFromRgbaPixels,
  verifyForestryCleaningAtInvoice,
} from '../../lib/atInvoiceQrParser.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';

export interface AtInvoiceQrVerifierCardProps {
  onApplyVerifiedInvoice: (params: {
    contractorNif: string;
    contractorName: string;
    invoiceRef: string;
    atcud: string;
  }) => void;
}

async function decodeOrResizeInvoiceImage(file: File): Promise<{
  decodedQrText: string | null;
  downscaledJpegBase64: string;
}> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Falha ao ler imagem da fatura.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Imagem inválida.'));
    el.src = dataUrl;
  });

  const maxSide = 800;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(16, Math.round((img.naturalWidth || 640) * scale));
  const height = Math.max(16, Math.round((img.naturalHeight || 480) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { decodedQrText: null, downscaledJpegBase64: '' };
  }
  ctx.drawImage(img, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const decodedQrText = decodeAtQrFromRgbaPixels(imageData.data, width, height);
  const downscaledJpegBase64 = canvas.toDataURL('image/jpeg', 0.72);

  return { decodedQrText, downscaledJpegBase64 };
}

export const AtInvoiceQrVerifierCard: React.FC<AtInvoiceQrVerifierCardProps> = ({
  onApplyVerifiedInvoice,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawQrInput, setRawQrInput] = useState<string>('');
  const [verifying, setVerifying] = useState<boolean>(false);
  const [result, setResult] = useState<AtFiscalInvoiceQrVerification | null>(null);
  const [errorPt, setErrorPt] = useState<string | null>(null);

  const runVerification = async (payload: {
    rawQrText?: string;
    imageBase64?: string;
    useSampleForestryInvoice?: boolean;
  }) => {
    setVerifying(true);
    setErrorPt(null);
    try {
      let verification: AtFiscalInvoiceQrVerification | null = null;
      try {
        const resp = await authFetch('/api/invoices/verify-at-qr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = (await resp.json()) as AtFiscalInvoiceQrVerification & { error?: string };
        if (resp.ok || json.rejectionReasonsPt) {
          verification = json;
        } else if (json.error) {
          setErrorPt(json.error);
        }
      } catch {
        // Offline deterministic verification fallback
      }

      if (!verification) {
        const fallbackQr =
          payload.rawQrText ||
          (payload.useSampleForestryInvoice ? buildSampleForestryAtQrPayload() : '');
        if (!fallbackQr) {
          setErrorPt(
            'Não foi possível detetar um QR Code Fiscal AT nítido na imagem. Aproxime a câmara do quadrado QR da fatura ou cole a linha A:...*O:...'
          );
          return;
        }
        verification = verifyForestryCleaningAtInvoice({
          rawQrText: fallbackQr,
          recognitionMethod: 'PORTARIA_195_TEXT_PAYLOAD',
        });
      }

      setResult(verification);
      if (verification.valid && verification.parsedFields) {
        onApplyVerifiedInvoice({
          contractorNif: verification.parsedFields.issuerNifA,
          contractorName:
            verification.matchedContractorNamePt ??
            `Operador Florestal CAE ${verification.matchedForestryCae ?? '02400'}`,
          invoiceRef: `${verification.parsedFields.documentUniqueIdG} (ATCUD ${verification.parsedFields.atcudH})`,
          atcud: verification.parsedFields.atcudH,
        });
      }
    } finally {
      setVerifying(false);
    }
  };

  const handlePhotoUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setVerifying(true);
    setErrorPt(null);
    try {
      const { decodedQrText, downscaledJpegBase64 } = await decodeOrResizeInvoiceImage(file);
      if (decodedQrText) {
        setRawQrInput(decodedQrText);
        await runVerification({ rawQrText: decodedQrText });
      } else {
        await runVerification({ imageBase64: downscaledJpegBase64 });
      }
    } catch {
      setErrorPt('Não foi possível processar a fotografia da fatura.');
      setVerifying(false);
    }
  };

  const handleVerifyText = () => {
    const trimmed = rawQrInput.trim();
    if (!trimmed) {
      setErrorPt('Cole o texto do QR Code Fiscal AT (A:...*O:...) ou fotografe a fatura.');
      return;
    }
    void runVerification({ rawQrText: trimmed });
  };

  const handleUseSampleForestryQr = () => {
    const sample = buildSampleForestryAtQrPayload();
    setRawQrInput(sample);
    void runVerification({ rawQrText: sample });
  };

  return (
    <div
      data-testid="at-invoice-qr-verifier-card"
      className="rounded-xl p-3.5 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2.5 text-xs tabular-nums"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
          <QrCode className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
          <span>Leitura Ótica Determinística de QR Code Fiscal AT (Portaria n.º 195/2020)</span>
        </span>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">
          Zero custo LLM · NIF Módulo-11 + CAE Florestal + ATCUD
        </span>
      </div>

      <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
        Fotografe o QR Code oficial impresso na fatura de limpeza (mesmo contratada fora da plataforma) para validar NIF emitente, CAE florestal (02400/02100/02200/81300), ano civil e IVA reduzido 6%:
      </p>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <label htmlFor="at-qr-raw-input" className="sr-only">
          Linha do QR Code Fiscal AT Portaria 195/2020
        </label>
        <input
          id="at-qr-raw-input"
          data-testid="at-qr-raw-input"
          type="text"
          value={rawQrInput}
          onChange={(e) => setRawQrInput(e.target.value)}
          placeholder="A:514882913*B:234567890*C:PT*D:FT*E:N*F:20260416*G:FT FS2026/0218*H:JJ9F4K2M-218*O:614.80..."
          className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] font-mono text-[11px] text-slate-900 dark:text-white"
        />
        <button
          type="button"
          data-testid="verify-at-qr-text-btn"
          disabled={verifying}
          onClick={handleVerifyText}
          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
        >
          {verifying ? 'A validar AT...' : 'Validar QR AT'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          aria-label="Fotografar ou carregar imagem de fatura com QR Code Fiscal AT"
          onChange={(ev) => void handlePhotoUpload(ev)}
          className="hidden"
        />
        <button
          type="button"
          data-testid="upload-at-qr-photo-btn"
          disabled={verifying}
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Camera className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Fotografar QR da Fatura</span>
        </button>

        <button
          type="button"
          data-testid="sample-forestry-at-qr-btn"
          disabled={verifying}
          onClick={handleUseSampleForestryQr}
          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-700 dark:text-slate-300 font-semibold whitespace-nowrap shrink-0"
        >
          Testar Fatura Florestal AT Certificada (CAE 02400)
        </button>
      </div>

      {errorPt && (
        <p role="alert" className="font-semibold text-[#DC2626] dark:text-rose-400">
          {errorPt}
        </p>
      )}

      {result && (
        <div
          data-testid="at-invoice-qr-verification-result"
          className={`p-3 rounded-lg border space-y-1 ${
            result.valid
              ? 'bg-emerald-50/80 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/70'
              : 'bg-rose-50/80 dark:bg-rose-950/25 border-rose-300 dark:border-rose-800/70'
          }`}
        >
          {result.valid && result.parsedFields ? (
            <>
              <div className="flex flex-wrap items-center gap-2 font-bold text-[#14532D] dark:text-[#4ADE80]">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{result.awardedSealPt}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300 font-mono text-[11px]">
                <span>NIF {result.parsedFields.issuerNifA}</span>
                <span aria-hidden="true">·</span>
                <span>CAE {result.matchedForestryCae}</span>
                <span aria-hidden="true">·</span>
                <span>ATCUD {result.parsedFields.atcudH}</span>
                <span aria-hidden="true">·</span>
                <span>Total {result.parsedFields.grossTotalEurO.toFixed(2)} €</span>
                {result.reducedForestryVat6PctDetected && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>IVA Florestal 6% Verificado</span>
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-1 text-[#DC2626] dark:text-rose-300">
              <div className="font-bold inline-flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Fatura Reprovada na Verificação Fiscal AT</span>
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {result.rejectionReasonsPt.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
