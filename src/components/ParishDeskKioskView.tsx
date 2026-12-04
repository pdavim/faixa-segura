import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Home,
  MapPin,
  Printer,
  RotateCcw,
  ShieldCheck,
  Trees,
} from 'lucide-react';
import type { DailyPirForecast, MunicipalityInfo, ParcelRecord } from '../types/domain.ts';
import { KIOSK_INACTIVITY_TIMEOUT_SECONDS } from '../lib/appShellMode.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { buildLocalParcelRecord } from '../lib/offlineParcelBuilder.ts';
import { generateParishKioskA4InstructionsPdf } from '../lib/pdfTemplates.ts';

interface ParishDeskKioskViewProps {
  parcels: ParcelRecord[];
  municipalities: MunicipalityInfo[];
  activeParcel?: ParcelRecord | null;
  todayForecast?: DailyPirForecast;
  onSelectParcel: (parcelId: string) => void;
  onExitKioskMode: () => void;
}

/**
 * Isolated Parish Desk & BUPi Counter Kiosk (`?mode=junta` / `PARISH_KIOSK` — FS2-050 & FS3-019).
 * Safeguards (`FS3-019`):
 * 1. Strictly volatile `sessionMemoryOnly` state in JS RAM — ZERO writes to `localStorage` or `IndexedDB`.
 * 2. Automatic citizen session wipe upon `window` `afterprint` event (and one-click manual wipe).
 * 3. Automatic 90-second inactivity countdown timer resetting the desk to initial clean state between citizens.
 */
export const ParishDeskKioskView: React.FC<ParishDeskKioskViewProps> = ({
  parcels,
  municipalities,
  activeParcel,
  todayForecast,
  onSelectParcel,
  onExitKioskMode,
}) => {
  const defaultDico = activeParcel?.dico ?? municipalities[0]?.dico ?? '1111';
  const [selectedDico, setSelectedDico] = useState<string>(defaultDico);
  const [ephemeralMatrixRef, setEphemeralMatrixRef] = useState<string>('');
  const [ephemeralBupiId, setEphemeralBupiId] = useState<string>('');
  const [citizenRefLabel, setCitizenRefLabel] = useState<string>('');
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);
  const [downloadSuccessPt, setDownloadSuccessPt] = useState<string | null>(null);
  const [downloadErrorPt, setDownloadErrorPt] = useState<string | null>(null);
  const [wipeBannerPt, setWipeBannerPt] = useState<string | null>(null);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(
    KIOSK_INACTIVITY_TIMEOUT_SECONDS
  );

  const initialDicoRef = useRef<string>(defaultDico);
  const initialParcelIdRef = useRef<string | undefined>(activeParcel?.id ?? parcels[0]?.id);

  // Synthesize a strictly volatile in-memory parcel whenever the municipality has no persisted parcel in RAM
  const effectiveParcel = useMemo<ParcelRecord>(() => {
    const byDico = parcels.filter((p) => p.dico === selectedDico);
    if (activeParcel && activeParcel.dico === selectedDico) {
      return activeParcel;
    }
    if (byDico.length > 0) {
      return byDico[0];
    }
    const muni = municipalities.find((m) => m.dico === selectedDico) ?? municipalities[0];
    return buildLocalParcelRecord({
      label: citizenRefLabel.trim() || `Consulta Balcão · ${muni?.name ?? 'Município'}`,
      dico: selectedDico,
      parish: muni?.name,
      matrixArticle: ephemeralMatrixRef.trim() || 'Consulta Presencial s/ Registo',
      bupiRggId: ephemeralBupiId.trim() || `BALCAO-${selectedDico}`,
      municipalities,
    });
  }, [
    activeParcel,
    citizenRefLabel,
    ephemeralBupiId,
    ephemeralMatrixRef,
    municipalities,
    parcels,
    selectedDico,
  ]);

  const filteredParcels = useMemo(() => {
    const byDico = parcels.filter((p) => p.dico === selectedDico);
    return byDico;
  }, [parcels, selectedDico]);

  const wipeCitizenKioskSession = useCallback(
    (reasonPt: string) => {
      setCitizenRefLabel('');
      setEphemeralMatrixRef('');
      setEphemeralBupiId('');
      setDownloadSuccessPt(null);
      setDownloadErrorPt(null);
      setSelectedDico(initialDicoRef.current);
      if (initialParcelIdRef.current) {
        onSelectParcel(initialParcelIdRef.current);
      }
      setSecondsRemaining(KIOSK_INACTIVITY_TIMEOUT_SECONDS);
      setWipeBannerPt(reasonPt);
    },
    [onSelectParcel]
  );

  // FS3-019: Automatic wipe immediately after printing (`afterprint`)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleAfterPrint = () => {
      wipeCitizenKioskSession(
        'Sessão anterior limpa automaticamente após impressão (isolamento entre utentes ativo).'
      );
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [wipeCitizenKioskSession]);

  // FS3-019: Reset 90s inactivity countdown on user interaction and auto-wipe at 0s
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const resetTimer = () => {
      setSecondsRemaining(KIOSK_INACTIVITY_TIMEOUT_SECONDS);
    };
    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'change',
      'input',
    ];
    for (const evt of events) {
      window.addEventListener(evt, resetTimer, { passive: true });
    }

    const intervalId = window.setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          wipeCitizenKioskSession(
            'Ecrã reiniciado automaticamente após 90 segundos de inatividade para proteger a privacidade do utente.'
          );
          return KIOSK_INACTIVITY_TIMEOUT_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, resetTimer);
      }
      window.clearInterval(intervalId);
    };
  }, [wipeCitizenKioskSession]);

  const handleSelectMunicipality = (nextDico: string) => {
    setWipeBannerPt(null);
    setSelectedDico(nextDico);
    const match = parcels.find((p) => p.dico === nextDico);
    if (match) {
      onSelectParcel(match.id);
    }
  };

  const handleDownloadPrintableSheet = async (triggerBrowserPrint = false) => {
    setDownloadingPdf(true);
    setDownloadErrorPt(null);
    setDownloadSuccessPt(null);
    setWipeBannerPt(null);
    try {
      let pdfBytes: Uint8Array | null = null;
      const cleanLabel = citizenRefLabel.trim() || effectiveParcel.label;
      const cleanParcelForPdf: ParcelRecord = {
        ...effectiveParcel,
        label: cleanLabel,
        matrixArticle: ephemeralMatrixRef.trim() || effectiveParcel.matrixArticle,
        bupiRggId: ephemeralBupiId.trim() || effectiveParcel.bupiRggId,
      };

      if (parcels.some((p) => p.id === effectiveParcel.id)) {
        try {
          const resp = await authFetch(
            `/api/v1/kiosk/instructions-pdf?parcelId=${encodeURIComponent(effectiveParcel.id)}&label=${encodeURIComponent(cleanLabel)}`
          );
          if (resp.ok) {
            const buf = await resp.arrayBuffer();
            pdfBytes = new Uint8Array(buf);
          }
        } catch {
          // Offline kiosk fallback using identical client-side pdf-lib generator in volatile RAM
        }
      }

      if (!pdfBytes) {
        pdfBytes = await generateParishKioskA4InstructionsPdf(
          cleanParcelForPdf,
          window.location.origin
        );
      }

      const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Folha_A4_Balcao_Junta_${cleanParcelForPdf.bupiRggId || cleanParcelForPdf.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1800);

      if (triggerBrowserPrint && typeof window.print === 'function') {
        window.print();
      } else {
        // Clear volatile citizen inputs right after emitting the PDF so next citizen never sees prior refs
        setCitizenRefLabel('');
        setEphemeralMatrixRef('');
        setEphemeralBupiId('');
        setDownloadSuccessPt(
          `Folha A4 de Instruções Visuais gerada (${(pdfBytes.byteLength / 1024).toFixed(1)} KB) — dados voláteis do utente limpos da memória.`
        );
      }
    } catch {
      setDownloadErrorPt('Não foi possível gerar a folha A4 neste momento. Tente novamente.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div
      data-testid="parish-desk-kiosk-view"
      data-session-storage-mode="sessionMemoryOnly"
      className="min-h-screen bg-[#F8FAFC] dark:bg-[#0B0F17] text-slate-900 dark:text-white flex flex-col"
    >
      {/* Top Bar Contract (3 Zones: Wordmark, Context, Exit Action) */}
      <header className="border-b border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-xl font-bold text-[#14532D] dark:text-[#22C55E] whitespace-nowrap shrink-0">
            FaixaSegura Sénior
          </span>
          <span className="hidden sm:inline text-sm font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
            Balcão Junta de Freguesia &amp; BUPi · Memória Volátil Isolada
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
        {/* FS3-019 Session Isolation & 90s Auto-Reset Bar */}
        <div
          data-testid="kiosk-volatile-isolation-bar"
          className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-700 dark:text-slate-300">
            <Clock className="w-4 h-4 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
            <span>Sessão apenas em memória RAM (zero gravação em disco/browser)</span>
            <span aria-hidden="true">·</span>
            <span
              data-testid="kiosk-inactivity-countdown"
              className="font-mono font-bold tabular-nums text-slate-900 dark:text-white"
            >
              Reinício automático em {secondsRemaining}s
            </span>
          </div>

          <button
            type="button"
            data-testid="kiosk-manual-wipe-btn"
            onClick={() =>
              wipeCitizenKioskSession(
                'Sessão do utente limpa manualmente. Balcão pronto para o próximo munícipe.'
              )
            }
            className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Novo Utente / Limpar Ecrã</span>
          </button>
        </div>

        {wipeBannerPt && (
          <div
            role="status"
            data-testid="kiosk-session-wiped-banner"
            className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 text-xs font-semibold text-[#14532D] dark:text-[#4ADE80]"
          >
            {wipeBannerPt}
          </div>
        )}

        <section className="rounded-2xl bg-white dark:bg-[#161E2E] border-2 border-slate-300 dark:border-[#263248] p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <p className="text-sm font-semibold text-[#14532D] dark:text-[#4ADE80]">
              Atendimento Presencial Simplificado · Prazo Anual 30 de Junho de 2026 (Despacho n.º 3440/2026)
            </p>
            <h1
              className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]"
            >
              Emitir Folha A4 de Limpeza em 3 Passos Simples
            </h1>
            <p className="text-base text-slate-700 dark:text-slate-300 max-w-3xl leading-relaxed">
              Escolha o concelho e identifique o prédio BUPi/Matriz para entregar ao munícipe uma folha A4 ilustrada com as faixas exatas que tem de limpar à volta da casa e a isenção de cabos elétricos.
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
              {filteredParcels.length > 0 ? (
                <select
                  id="kiosk-parcel-select"
                  data-testid="kiosk-parcel-select"
                  value={effectiveParcel.id}
                  onChange={(e) => onSelectParcel(e.target.value)}
                  className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border-2 border-slate-300 dark:border-[#263248] text-base font-semibold text-slate-900 dark:text-white"
                >
                  {filteredParcels.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.bupiRggId} · {p.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="kiosk-parcel-select"
                  data-testid="kiosk-ephemeral-bupi-input"
                  type="text"
                  value={ephemeralBupiId}
                  onChange={(e) => setEphemeralBupiId(e.target.value)}
                  placeholder="Ex.: RGG-111101 ou Art.º 204 Secção D"
                  className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border-2 border-slate-300 dark:border-[#263248] text-base font-mono text-slate-900 dark:text-white"
                />
              )}
            </div>

            <div>
              <label
                htmlFor="kiosk-citizen-ref"
                className="block text-sm font-bold text-slate-900 dark:text-white mb-2"
              >
                03. Referência na Folha (Volátil)
              </label>
              <input
                id="kiosk-citizen-ref"
                data-testid="kiosk-citizen-ref-input"
                type="text"
                autoComplete="off"
                value={citizenRefLabel}
                onChange={(e) => setCitizenRefLabel(e.target.value)}
                placeholder={`Ex.: ${effectiveParcel.label}`}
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
                  {effectiveParcel.spatial.zone1ImmediateM2.toFixed(0)} m²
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
                  {effectiveParcel.spatial.zone2NearM2.toFixed(0)} m²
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
                  {effectiveParcel.spatial.zone3ExtendedM2.toFixed(0)} m²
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
                Total Obrigatório a Limpar: {effectiveParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²{' '}
                <span className="font-normal text-slate-600 dark:text-slate-300">
                  (de {effectiveParcel.spatial.totalAreaM2.toFixed(0)} m² · {effectiveParcel.parish})
                </span>
              </div>
              <div className="text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  Isenção Servidão E-REDES / Estrada: {effectiveParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Risco Hoje ({effectiveParcel.municipality}): RCM {todayForecast?.pirLevel ?? effectiveParcel.hazardLevel} ({todayForecast?.designation ?? 'Moderado'})
                </span>
              </div>
            </div>

            {/* Primary 1-Click Printable PDF Action (>= 56px height) */}
            <button
              type="button"
              data-testid="kiosk-download-a4-pdf-btn"
              disabled={downloadingPdf}
              onClick={() => void handleDownloadPrintableSheet(false)}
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
            Modo Quiosque Isolado — zero escrita em localStorage/IndexedDB e limpeza automática após impressão (RGPD Art.º 5.º)
          </span>
          <span>Decreto-Lei n.º 82/2021 · Despacho n.º 675/2026 · Cartografia EPSG:3763</span>
        </footer>
      </main>
    </div>
  );
};
