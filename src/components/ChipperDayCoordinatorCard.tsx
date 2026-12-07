import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, MapPin, Recycle, Send, Trees } from 'lucide-react';
import type { ParcelRecord, ParishChipperRouteSummary } from '../types/domain.ts';
import { calculateBiomassAndFirewoodReturn } from '../lib/firefighterAccessAndAgtechEngine.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface ChipperDayCoordinatorCardProps {
  parcel: ParcelRecord;
  defaultOwnerName?: string;
}

/**
 * Honest Community Biotrituration & Slash Disposal Coordinator (`FS3-026` & `FS2-049`).
 * Strictly distinguishes:
 * - **Juntas de Freguesia Aderentes** (`protocolActive === true`, official municipal GTF calendar confirmed).
 * - **Freguesias Sem Protocolo** (`protocolActive === false`, collective interest registration / private chipping quote CTA,
 *   paired with an explicit wildfire hazard warning against abandoning dry slash on the roadside).
 */
export const ChipperDayCoordinatorCard: React.FC<ChipperDayCoordinatorCardProps> = ({
  parcel,
  defaultOwnerName = '',
}) => {
  const [summary, setSummary] = useState<ParishChipperRouteSummary | null>(null);
  const [ownerName, setOwnerName] = useState<string>(defaultOwnerName);
  const [contactPhone, setContactPhone] = useState<string>('');
  const [estimatedSlashM3, setEstimatedSlashM3] = useState<string>('4.5');
  const [destination, setDestination] = useState<
    'ESTILHA_COMPOSTAGEM_LOCAL' | 'CENTRAL_BIOMASSA_MUNICIPAL'
  >('ESTILHA_COMPOSTAGEM_LOCAL');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [feedbackPt, setFeedbackPt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setErrorPt(null);
    setFeedbackPt(null);
    authFetch(`/api/v1/community/chipper-requests?parcelId=${encodeURIComponent(parcel.id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ParishChipperRouteSummary | null) => {
        if (!cancelled && data) {
          setSummary(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [parcel.id]);

  const protocolActive = Boolean(summary?.protocolActive);
  const biomassReturn = useMemo(() => calculateBiomassAndFirewoodReturn(parcel), [parcel]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorPt(null);
    setFeedbackPt(null);

    const cleanOwner = ownerName.trim();
    const cleanPhone = contactPhone.trim();
    const volNum = Number(estimatedSlashM3);

    if (cleanOwner.length < 2) {
      setErrorPt('Indique o nome de referência do proprietário.');
      return;
    }
    if (cleanPhone.length < 9) {
      setErrorPt('Indique um número de telemóvel válido para confirmação de agendamento.');
      return;
    }
    if (!Number.isFinite(volNum) || volNum < 0.5 || volNum > 500) {
      setErrorPt('Indique o volume estimado de sobrantes entre 0,5 m³ e 500 m³.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await authFetch('/api/v1/community/chipper-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: parcel.id,
          ownerName: cleanOwner,
          contactPhone: cleanPhone,
          gateLat: parcel.spatial.centroidWgs84.lat,
          gateLon: parcel.spatial.centroidWgs84.lon,
          estimatedSlashM3: volNum,
          biomassDestination: destination,
        }),
      });
      const json = (await resp.json()) as {
        error?: string;
        parishSummary?: ParishChipperRouteSummary;
      };
      if (!resp.ok || !json.parishSummary) {
        setErrorPt(json.error || 'Não foi possível registar a manifestação de trituração.');
        return;
      }
      setSummary(json.parishSummary);
      if (json.parishSummary.protocolActive) {
        setFeedbackPt(
          json.parishSummary.routeTriggered
            ? `Rota oficial da Junta de Freguesia confirmada em ${json.parishSummary.parish} — aguarde SMS/contacto antes de colocar sobrantes no portão.`
            : `Pedido registado no protocolo oficial da Junta de ${json.parishSummary.parish}. Mantenha os sobrantes no interior do terreno até confirmação da data.`
        );
      } else {
        setFeedbackPt(
          `Manifestação de interesse coletivo e pedido de orçamento privado registados para ${parcel.parish}. Não deposite sobrantes na berma sem data confirmada.`
        );
      }
    } catch {
      setErrorPt('Sem ligação ao servidor comunitário. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  const count = summary?.activeRequestsCount ?? 0;
  const threshold = summary?.thresholdNeighbors ?? 5;
  const progressPct = Math.min(100, Math.round((count / threshold) * 100));

  return (
    <section
      aria-labelledby="chipper-day-heading"
      data-testid="chipper-day-coordinator-card"
      data-protocol-active={protocolActive ? 'true' : 'false'}
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {protocolActive ? (
              <span className="text-[#16A34A] dark:text-[#4ADE80]">
                Junta de Freguesia Aderente · Calendário Oficial Confirmado no Portal GTF
              </span>
            ) : (
              <span className="text-[#D97706] dark:text-amber-400">
                Freguesia Sem Protocolo de Biotrituração Ativo ({parcel.parish})
              </span>
            )}
          </div>
          <h2
            id="chipper-day-heading"
            className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2"
          >
            <Recycle className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0" aria-hidden="true" />
            <span>
              {protocolActive
                ? 'Biotriturador Municipal · Freguesia Aderente'
                : 'Gestão de Sobrantes Sem Queima · Interesse Coletivo & Privado'}
            </span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            {protocolActive
              ? `Protocolo autárquico ativo em ${parcel.parish}${summary?.officialScheduleLabelPt ? ` (${summary.officialScheduleLabelPt})` : ''}. Alternativa segura às queimas (Art.º 66.º DL n.º 82/2021).`
              : `A Junta de Freguesia de ${parcel.parish} ainda não publicou calendário oficial de destroçador comunitário no portal GTF. Registe interesse coletivo dos moradores ou solicite trituração mecânica privada.`}
          </p>
        </div>

        <div className="text-xs font-mono font-bold tabular-nums text-right shrink-0">
          <span
            data-testid="chipper-parish-counter"
            className={
              protocolActive && summary?.routeTriggered
                ? 'text-[#16A34A] dark:text-[#4ADE80]'
                : 'text-slate-900 dark:text-white'
            }
          >
            {count} {count === 1 ? 'manifestação real' : 'manifestações reais'}
          </span>
          <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
            {summary?.totalEstimatedSlashM3?.toFixed(1) ?? '0.0'} m³ declarados em {parcel.parish}
          </div>
        </div>
      </div>

      {/* Mandatory Roadside Fire-Hazard Warning when no official parish protocol is confirmed (FS3-026) */}
      <div
        role="note"
        data-testid="chipper-roadside-fire-warning"
        className="rounded-xl border border-amber-300 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 flex items-start gap-2.5 text-xs text-slate-800 dark:text-slate-200 leading-relaxed"
      >
        <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <strong className="font-bold text-slate-900 dark:text-white">
            Aviso Crítico de Risco de Incêndio (Art.º 66.º DL n.º 82/2021):
          </strong>{' '}
          Nunca empilhe nem abandone sobrantes florestais secos na berma da estrada ou via pública sem data e hora de recolha oficialmente confirmadas. A acumulação de biomassa seca junto à rede viária agrava o risco de ignição e constitui contraordenação ambiental.
        </div>
      </div>

      {/* FS3-053: Valorização Económica de Sobrantes / Estilha / Lenha */}
      <div
        data-testid="chipper-biomass-valorization-strip"
        className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 tabular-nums"
      >
        <span>
          Valor comercial estimado dos sobrantes ({biomassReturn.standLabelPt}):{' '}
          <strong className="font-mono text-slate-900 dark:text-white">
            ~{biomassReturn.estimatedSlashWoodchipsTon.toFixed(1)} t estilha +{' '}
            {biomassReturn.estimatedFirewoodLenhaTon.toFixed(1)} t lenha
          </strong>
        </span>
        <span className="font-mono font-semibold text-[#14532D] dark:text-[#4ADE80]">
          Retoma potencial até {biomassReturn.totalBiomassReturnEur.toLocaleString('pt-PT')} € (-
          {biomassReturn.billOffsetPct.toFixed(0)}%)
        </span>
      </div>

      {/* Progress bar only for Adherent Parishes with real threshold */}
      {protocolActive && (
        <div className="space-y-1.5">
          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-[#0B0F17] overflow-hidden">
            <div
              className={`h-full transition-transform duration-200 origin-left ${
                summary?.routeTriggered ? 'bg-[#16A34A]' : 'bg-[#0284C7]'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <p
            data-testid="chipper-status-banner"
            className="text-xs text-slate-700 dark:text-slate-300 tabular-nums leading-relaxed"
          >
            {summary?.statusBannerPt}
          </p>
        </div>
      )}

      {/* Registration Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="pt-3 border-t border-slate-200 dark:border-[#263248] grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
      >
        <div className="sm:col-span-4">
          <label
            htmlFor={`chipper-owner-${parcel.id}`}
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Proprietário / Referência
          </label>
          <input
            id={`chipper-owner-${parcel.id}`}
            data-testid="chipper-owner-input"
            type="text"
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            placeholder="Ex.: Joaquim Silva"
            className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>

        <div className="sm:col-span-3">
          <label
            htmlFor={`chipper-phone-${parcel.id}`}
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Telemóvel
          </label>
          <input
            id={`chipper-phone-${parcel.id}`}
            data-testid="chipper-phone-input"
            type="tel"
            value={contactPhone}
            onChange={(e) => setContactPhone(e.target.value)}
            placeholder="Ex.: 912 345 678"
            className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
          />
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor={`chipper-vol-${parcel.id}`}
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Volume (m³)
          </label>
          <input
            id={`chipper-vol-${parcel.id}`}
            data-testid="chipper-volume-input"
            type="number"
            step="0.5"
            min="0.5"
            max="500"
            value={estimatedSlashM3}
            onChange={(e) => setEstimatedSlashM3(e.target.value)}
            className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
          />
        </div>

        <div className="sm:col-span-3">
          <label
            htmlFor={`chipper-dest-${parcel.id}`}
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Destino da Estilha
          </label>
          <select
            id={`chipper-dest-${parcel.id}`}
            value={destination}
            onChange={(e) =>
              setDestination(
                e.target.value as 'ESTILHA_COMPOSTAGEM_LOCAL' | 'CENTRAL_BIOMASSA_MUNICIPAL'
              )
            }
            className="w-full min-h-[42px] px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          >
            <option value="ESTILHA_COMPOSTAGEM_LOCAL">Estilha no Próprio Terreno (Mulching)</option>
            <option value="CENTRAL_BIOMASSA_MUNICIPAL">Transporte p/ Central de Biomassa</option>
          </select>
        </div>

        <div className="sm:col-span-12 flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Portão EPSG:3763 X {parcel.spatial.centroidPtTm06.x.toFixed(0)} · Y{' '}
            {parcel.spatial.centroidPtTm06.y.toFixed(0)} · Integrado na Rota VRP 2-opt do GTF
          </span>

          <button
            type="submit"
            data-testid="submit-chipper-request-btn"
            disabled={submitting}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {submitting
                ? 'A registar...'
                : protocolActive
                  ? 'Agendar no Calendário Oficial da Junta'
                  : 'Manifestar Interesse Coletivo / Pedir Orçamento de Trituração Privada'}
            </span>
          </button>
        </div>
      </form>

      {errorPt && (
        <p role="alert" className="text-xs font-semibold text-[#DC2626]">
          {errorPt}
        </p>
      )}

      {feedbackPt && (
        <div
          role="status"
          data-testid="chipper-submit-feedback"
          className="text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] flex items-center gap-1.5 tabular-nums"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{feedbackPt}</span>
        </div>
      )}

      {summary && summary.requests.length > 0 && (
        <div className="pt-2 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          <span className="font-semibold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1">
            <Trees className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Registos verificados na freguesia:
          </span>
          {summary.requests.slice(0, 3).map((r, idx) => (
            <React.Fragment key={r.id}>
              {idx > 0 && <span aria-hidden="true">·</span>}
              <span>
                {r.parcelLabel} ({r.estimatedSlashM3.toFixed(1)} m³)
              </span>
            </React.Fragment>
          ))}
        </div>
      )}
    </section>
  );
};
