import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, FileWarning, MapPin, ShieldCheck } from 'lucide-react';
import type {
  NeighborComplaintRecord,
  NeighborPeaceCrossCheckResult,
  ParcelRecord,
} from '../../types/domain.ts';
import { generateNeighborComplaintPdf } from '../../lib/pdfTemplates.ts';
import { buildLocalNeighborComplaint } from '../../lib/offlineParcelBuilder.ts';
import { evaluateAnonymousNeighborPeaceCheck } from '../../lib/pazNaEstremaEngine.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';
import { triggerBlobDownload } from './certifyHelpers.ts';

export interface NeighborPetitionSubTabProps {
  activeParcel: ParcelRecord;
  latestIssuedCertShortCode?: string;
  onNeighborComplaintCreated?: (rec: NeighborComplaintRecord) => void;
}

export const NeighborPetitionSubTab: React.FC<NeighborPetitionSubTabProps> = ({
  activeParcel,
  latestIssuedCertShortCode,
  onNeighborComplaintCreated,
}) => {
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
  const [neighborBupiInput, setNeighborBupiInput] = useState<string>('');
  const [checkingPeace, setCheckingPeace] = useState<boolean>(false);
  const [peaceResult, setPeaceResult] = useState<NeighborPeaceCrossCheckResult | null>(null);

  useEffect(() => {
    setPeaceResult(null);
    setNeighborBupiInput('');
  }, [activeParcel.id]);

  const handleRunNeighborPeaceCheck = async () => {
    setCheckingPeace(true);
    try {
      const qs = neighborBupiInput.trim()
        ? `?bupiRef=${encodeURIComponent(neighborBupiInput.trim())}`
        : '';
      const resp = await authFetch(
        `/api/neighbor-peace-check/${encodeURIComponent(activeParcel.id)}${qs}`
      );
      if (resp.ok) {
        const json = (await resp.json()) as NeighborPeaceCrossCheckResult;
        setPeaceResult(json);
        return;
      }
    } catch {
      // Offline zero-PII fallback
    } finally {
      setCheckingPeace(false);
    }
    setPeaceResult(
      evaluateAnonymousNeighborPeaceCheck({
        targetNeighborPolygonWgs84:
          activeParcel.spatial.polygons.neighborRiskParcel.length >= 3
            ? activeParcel.spatial.polygons.neighborRiskParcel
            : activeParcel.vertices,
        targetNeighborBupiRef: neighborBupiInput.trim() || undefined,
        requesterParcelId: activeParcel.id,
        certificates: [],
        scheduledQuotes: [],
      })
    );
  };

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
              complainantAddress:
                compAddress.trim() || `${activeParcel.parish}, ${activeParcel.municipality}`,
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
          complainantAddress:
            compAddress.trim() || `${activeParcel.parish}, ${activeParcel.municipality}`,
          complainantPhone: compPhone.trim() || '912 345 678',
          complainantEmail: compEmail.trim() || 'requerente@faixasegura.pt',
          ownCertRef: latestIssuedCertShortCode,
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
    triggerBlobDownload(
      bytes,
      `${rec.reqCode}_Requerimento_Execucao_Coerciva_${rec.municipality}.pdf`,
      'application/pdf'
    );
  };

  return (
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

        {/* FS3-059: Protocolo Anónimo de Verificação Cruzada "Paz na Estrema" (Zero PII) */}
        <div
          data-testid="paz-na-estrema-card"
          className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2.5 text-xs tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
              <span>Mediação Anónima &quot;Paz na Estrema&quot;</span>
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              RGPD Zero-PII
            </span>
          </div>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            Antes de formalizar queixa à GNR/Câmara, verifique anonimamente se o vizinho confinante já certificou a limpeza ou adjudicou obra em Escrow p/ os próximos 15 dias (sem expor nomes, NIF ou valores):
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <label htmlFor="peace-bupi-ref-input" className="sr-only">
              Referência BUPi opcional do terreno vizinho
            </label>
            <input
              id="peace-bupi-ref-input"
              data-testid="peace-bupi-ref-input"
              type="text"
              value={neighborBupiInput}
              onChange={(e) => setNeighborBupiInput(e.target.value)}
              placeholder="Ref. BUPi vizinho (opcional)"
              className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono text-xs text-slate-900 dark:text-white"
            />
            <button
              type="button"
              data-testid="run-paz-na-estrema-btn"
              disabled={checkingPeace}
              onClick={() => void handleRunNeighborPeaceCheck()}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
            >
              {checkingPeace ? 'A cruzar estrema...' : "Verificar 'Paz na Estrema'"}
            </button>
          </div>

          {peaceResult && (
            <div
              data-testid="paz-na-estrema-result"
              className={`p-3 rounded-xl border space-y-1 ${
                peaceResult.peaceConfirmed
                  ? 'bg-emerald-50/80 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/70'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-[#263248]'
              }`}
            >
              {peaceResult.peaceConfirmed ? (
                <div className="space-y-1">
                  <div className="font-bold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{peaceResult.reassuranceSealPt}</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    Atestado anónimo #{peaceResult.anonymousAttestationRef}
                    {peaceResult.scheduledWithinDays
                      ? ` · Intervenção prevista até ${peaceResult.scheduledWithinDays} dias`
                      : peaceResult.validUntilYear
                        ? ` · Válido campanha ${peaceResult.validUntilYear}`
                        : ''}
                  </div>
                </div>
              ) : (
                <p className="text-slate-700 dark:text-slate-300">
                  Sem certificado ativo nem adjudicação Escrow confirmada na estrema confinante neste momento. Pode prosseguir com o requerimento técnico abaixo se o risco persistir.
                </p>
              )}
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {peaceResult.privacyGuaranteePt}
              </p>
            </div>
          )}
        </div>
      </div>

      <form
        onSubmit={handleGenerateNeighborPetition}
        className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
      >
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Gerar Requerimento Formal à Câmara Municipal ({activeParcel.municipality}) &amp; GNR/SEPNA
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
                onClick={() => void handleDownloadNeighborPdf(createdPetition)}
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
  );
};
