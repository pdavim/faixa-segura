import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Home,
  MapPin,
  Printer,
  ShieldCheck,
  Trees,
} from 'lucide-react';
import type { DailyPirForecast, MunicipalityInfo, ParcelRecord } from '../types/domain.ts';
import { generateParishKioskA4InstructionsPdf } from '../lib/pdfTemplates.ts';

interface ParishDeskKioskViewProps {
  parcels: ParcelRecord[];
  municipalities: MunicipalityInfo[];
  activeParcel: ParcelRecord;
  todayForecast?: DailyPirForecast;
  onSelectParcel: (parcelId: string) => void;
  onExitKioskMode: () => void;
}

export const ParishDeskKioskView: React.FC<ParishDeskKioskViewProps> = ({
  parcels,
  municipalities,
  activeParcel,
  todayForecast,
  onSelectParcel,
  onExitKioskMode,
}) => {
  const [selectedDico, setSelectedDico] = useState<string>(activeParcel.dico);
  const [citizenRefLabel, setCitizenRefLabel] = useState<string>('');
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);
  const [downloadSuccessPt, setDownloadSuccessPt] = useState<string | null>(null);
  const [downloadErrorPt, setDownloadErrorPt] = useState<string | null>(null);

  const filteredParcels = useMemo(() => {
    const byDico = parcels.filter((p) => p.dico === selectedDico);
    return byDico.length > 0 ? byDico : parcels;
  }, [parcels, selectedDico]);

  const handleSelectMunicipality = (nextDico: string) => {
    setSelectedDico(nextDico);
    const match = parcels.find((p) => p.dico === nextDico);
    if (match) {
      onSelectParcel(match.id);
    }
  };

  const handleDownloadPrintableSheet = async () => {
    setDownloadingPdf(true);
    setDownloadErrorPt(null);
    setDownloadSuccessPt(null);
    try {
      let pdfBytes: Uint8Array | null = null;
      const cleanLabel = citizenRefLabel.trim() || activeParcel.label;
      try {
        const resp = await fetch(
          `/api/v1/kiosk/instructions-pdf?parcelId=${encodeURIComponent(activeParcel.id)}&label=${encodeURIComponent(cleanLabel)}`
        );
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          pdfBytes = new Uint8Array(buf);
        }
      } catch {
        // Offline kiosk fallback using identical client-side pdf-lib generator
      }

      if (!pdfBytes) {
        pdfBytes = await generateParishKioskA4InstructionsPdf(
          { ...activeParcel, label: cleanLabel },
          window.location.origin
        );
      }

      const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Folha_A4_Balcao_Junta_${activeParcel.bupiRggId || activeParcel.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1800);
      setDownloadSuccessPt(
        `Folha A4 de Instruções Visuais gerada (${(pdfBytes.byteLength / 1024).toFixed(1)} KB) — pronta para impressão a cores no balcão.`
      );
    } catch {
      setDownloadErrorPt('Não foi possível gerar a folha A4 neste momento. Tente novamente.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div
      data-testid="parish-desk-kiosk-view"
      className="min-h-screen bg-[#F8FAFC] dark:bg-[#0B0F17] text-slate-900 dark:text-white flex flex-col"
    >
      {/* Top Bar Contract (3 Zones: Wordmark, Context, Exit Action) */}
      <header className="border-b border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-xl font-bold text-[#14532D] dark:text-[#22C55E] whitespace-nowrap shrink-0">
            FaixaSegura Sénior
          </span>
          <span className="hidden sm:inline text-sm font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
            Atendimento Junta de Freguesia &amp; Balcão BUPi · Sem Login nem Email
          </span>
          <button
            type="button"
            data-testid="kiosk-exit-btn"
            onClick={onExitKioskMode}
            className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            Abrir Modo Completo
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <section className="rounded-2xl bg-white dark:bg-[#161E2E] border-2 border-slate-300 dark:border-[#263248] p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <p className="text-sm font-semibold text-[#14532D] dark:text-[#4ADE80]">
              Atendimento Presencial Simplificado · Prazo Anual 30 de Junho de 2026 (Despacho n.º 3440/2026)
            </p>
            <h1
              className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white"
              style={{ textWrap: 'balance' }}
            >
              Emitir Folha A4 de Limpeza em 3 Passos Simples
            </h1>
            <p className="text-base text-slate-700 dark:text-slate-300 max-w-3xl leading-relaxed">
              Escolha o concelho e o prédio BUPi/Matriz para entregar ao munícipe uma folha A4 ilustrada com as faixas exatas que tem de limpar à volta da casa e a isenção de cabos elétricos.
            </p>
          </div>

          {/* Step 1: Giant Selectors (>= 52px height for senior / desk ergonomics) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-200 dark:border-[#263248]">
            <div>
              <label
                htmlFor="kiosk-muni-select"
                className="block text-sm font-bold text-slate-900 dark:text-white mb-2"
              >
                01. Concelho
              </label>
              <select
                id="kiosk-muni-select"
                data-testid="kiosk-muni-select"
                value={selectedDico}
                onChange={(e) => handleSelectMunicipality(e.target.value)}
                className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border-2 border-slate-300 dark:border-[#263248] text-base font-semibold text-slate-900 dark:text-white"
              >
                {municipalities.map((m) => (
                  <option key={m.dico} value={m.dico}>
                    {m.name} (DICO {m.dico})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="kiosk-parcel-select"
                className="block text-sm font-bold text-slate-900 dark:text-white mb-2"
              >
                02. Prédio BUPi / Artigo Matricial
              </label>
              <select
                id="kiosk-parcel-select"
                data-testid="kiosk-parcel-select"
                value={activeParcel.id}
                onChange={(e) => onSelectParcel(e.target.value)}
                className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border-2 border-slate-300 dark:border-[#263248] text-base font-semibold text-slate-900 dark:text-white"
              >
                {filteredParcels.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.bupiRggId} · {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="kiosk-citizen-ref"
                className="block text-sm font-bold text-slate-900 dark:text-white mb-2"
              >
                03. Referência na Folha (Opcional)
              </label>
              <input
                id="kiosk-citizen-ref"
                data-testid="kiosk-citizen-ref-input"
                type="text"
                value={citizenRefLabel}
                onChange={(e) => setCitizenRefLabel(e.target.value)}
                placeholder={`Ex.: ${activeParcel.label}`}
                className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border-2 border-slate-300 dark:border-[#263248] text-base text-slate-900 dark:text-white"
              />
            </div>
          </div>

          {/* Step 2: Large High-Contrast Visual Zone Rules */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-[#263248]">
            <div className="rounded-2xl border-2 border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/25 p-5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#DC2626] dark:text-rose-400 inline-flex items-center gap-1.5">
                  <Home className="w-5 h-5 shrink-0" aria-hidden="true" />
                  Faixa 0 a 2 metros
                </span>
                <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  {activeParcel.spatial.zone1ImmediateM2.toFixed(0)} m²
                </span>
              </div>
              <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                <strong>Junto às paredes da casa:</strong> limpar tudo até à terra/brita. Retirar lenha, botijas de gás, sobrantes e folhas das caleiras.
              </p>
            </div>

            <div className="rounded-2xl border-2 border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 p-5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#B45309] dark:text-amber-400 inline-flex items-center gap-1.5">
                  <Trees className="w-5 h-5 shrink-0" aria-hidden="true" />
                  Faixa 2 a 10 metros
                </span>
                <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  {activeParcel.spatial.zone2NearM2.toFixed(0)} m²
                </span>
              </div>
              <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                <strong>À volta do quintal:</strong> cortar ervas secas e silvas, podar ramos baixos até 4 metros e afastar copas pelo menos 5 metros do telhado.
              </p>
            </div>

            <div className="rounded-2xl border-2 border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/25 p-5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center gap-1.5">
                  <MapPin className="w-5 h-5 shrink-0" aria-hidden="true" />
                  Faixa 10 a 50 metros
                </span>
                <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  {activeParcel.spatial.zone3ExtendedM2.toFixed(0)} m²
                </span>
              </div>
              <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                <strong>Mato alargado:</strong> manter mato abaixo de 20 cm e copas separadas (4 m folhosas; 10 m pinheiros e eucaliptos). Preservar Sobreiros.
              </p>
            </div>
          </div>

          {/* Summary Totals & Today's Safety Check */}
          <div className="rounded-2xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1 text-sm tabular-nums">
              <div className="text-base font-bold text-slate-900 dark:text-white">
                Total Obrigatório a Limpar: {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²{' '}
                <span className="font-normal text-slate-600 dark:text-slate-300">
                  (de {activeParcel.spatial.totalAreaM2.toFixed(0)} m² do lote · Freguesia de {activeParcel.parish})
                </span>
              </div>
              <div className="text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  Isenção Servidão E-REDES / Estrada: {activeParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Risco Hoje ({activeParcel.municipality}): RCM {todayForecast?.pirLevel ?? activeParcel.hazardLevel} ({todayForecast?.designation ?? 'Moderado'})
                </span>
              </div>
            </div>

            {/* Primary 1-Click Printable PDF Action (>= 56px height) */}
            <button
              type="button"
              data-testid="kiosk-download-a4-pdf-btn"
              disabled={downloadingPdf}
              onClick={() => void handleDownloadPrintableSheet()}
              className="min-h-[56px] px-6 py-3.5 rounded-2xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-base font-bold transition-colors inline-flex items-center justify-center gap-2.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {downloadingPdf ? (
                <>
                  <FileText className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>A gerar Folha A4...</span>
                </>
              ) : (
                <>
                  <Printer className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Descarregar Folha A4 para Imprimir</span>
                  <Download className="w-5 h-5 shrink-0" aria-hidden="true" />
                </>
              )}
            </button>
          </div>

          {downloadSuccessPt && (
            <div
              role="status"
              data-testid="kiosk-pdf-download-success"
              className="rounded-xl border border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 p-4 text-sm font-semibold text-[#14532D] dark:text-[#4ADE80] flex items-center gap-2 tabular-nums"
            >
              <CheckCircle2 className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>{downloadSuccessPt}</span>
            </div>
          )}

          {downloadErrorPt && (
            <p role="alert" className="text-sm font-semibold text-[#DC2626]">
              {downloadErrorPt}
            </p>
          )}
        </section>

        <footer className="text-xs text-slate-600 dark:text-slate-400 flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
            Atendimento público anónimo — zero dados pessoais recolhidos no balcão (RGPD Art.º 5.º)
          </span>
          <span>Decreto-Lei n.º 82/2021 · Despacho n.º 675/2026 · Cartografia EPSG:3763</span>
        </footer>
      </main>
    </div>
  );
};
