import React, { useEffect, useState } from 'react';
import { CheckCircle2, MapPin, Recycle, Send, Trees } from 'lucide-react';
import type { ParcelRecord, ParishChipperRouteSummary } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface ChipperDayCoordinatorCardProps {
  parcel: ParcelRecord;
  defaultOwnerName?: string;
}

export const ChipperDayCoordinatorCard: React.FC<ChipperDayCoordinatorCardProps> = ({
  parcel,
  defaultOwnerName = '',
}) => {
  const [summary, setSummary] = useState<ParishChipperRouteSummary | null>(null);
  const [ownerName, setOwnerName] = useState<string>(defaultOwnerName);
  const [contactPhone, setContactPhone] = useState<string>('912 345 678');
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorPt(null);
    setFeedbackPt(null);

    const cleanOwner = ownerName.trim();
    const cleanPhone = contactPhone.trim();
    const volNum = Number(estimatedSlashM3);

    if (cleanOwner.length < 2) {
      setErrorPt('Indique o nome de referência para o ponto de recolha à entrada do terreno.');
      return;
    }
    if (cleanPhone.length < 6) {
      setErrorPt('Indique um número de telefone válido para coordenação da carrinha/triturador.');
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
        setErrorPt(json.error || 'Não foi possível registar o pedido de trituração.');
        return;
      }
      setSummary(json.parishSummary);
      setFeedbackPt(
        json.parishSummary.routeTriggered
          ? `5+ vizinhos atingidos em ${json.parishSummary.parish} — Rota comunitária do biotriturador acionada sem queima de sobrantes.`
          : `Pedido registado à entrada do portão (${parcel.spatial.centroidPtTm06.x.toFixed(0)}, ${parcel.spatial.centroidPtTm06.y.toFixed(0)} PT-TM06).`
      );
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
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1">
          <h2
            id="chipper-day-heading"
            className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2"
          >
            <Recycle className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0" aria-hidden="true" />
            <span>Dia do Destroçador na Aldeia · Trituração Comunitária Sem Fogo</span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Alternativa legal às queimas de sobrantes (Art.º 66.º DL n.º 82/2021): quando ≥ {threshold} vizinhos na freguesia sinalizam ramos junto ao portão, é acionada rota conjunta da Junta/empreiteiro.
          </p>
        </div>

        <div className="text-xs font-mono font-bold tabular-nums text-right shrink-0">
          <span
            data-testid="chipper-parish-counter"
            className={
              summary?.routeTriggered
                ? 'text-[#16A34A] dark:text-[#4ADE80]'
                : 'text-slate-900 dark:text-white'
            }
          >
            {count}/{threshold} vizinhos em {parcel.parish}
          </span>
          <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
            {summary?.totalEstimatedSlashM3?.toFixed(1) ?? '0.0'} m³ sobrantes · {count} queimas evitadas
          </div>
        </div>
      </div>

      {/* Progress bar & Parish status */}
      <div className="space-y-1.5">
        <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-[#0B0F17] overflow-hidden">
          <div
            className={`h-full transition-transform duration-200 origin-left ${
              summary?.routeTriggered ? 'bg-[#16A34A]' : 'bg-[#D97706]'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <p
          data-testid="chipper-status-banner"
          className="text-xs text-slate-700 dark:text-slate-300 tabular-nums leading-relaxed"
        >
          {summary?.statusBannerPt ||
            `A consultar pedidos comunitários de biotrituração na freguesia de ${parcel.parish}...`}
        </p>
      </div>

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
            Nome / Portão de Recolha
          </label>
          <input
            id={`chipper-owner-${parcel.id}`}
            data-testid="chipper-owner-input"
            type="text"
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            placeholder="Ex.: Joaquim Silva (Portão Sul)"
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
            <option value="ESTILHA_COMPOSTAGEM_LOCAL">Ficar c/ Estilha p/ Mulching</option>
            <option value="CENTRAL_BIOMASSA_MUNICIPAL">Recolha Junta / Biomassa</option>
          </select>
        </div>

        <div className="sm:col-span-12 flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Coordenada Portão: {parcel.spatial.centroidWgs84.lat.toFixed(5)}° N,{' '}
            {parcel.spatial.centroidWgs84.lon.toFixed(5)}° W (EPSG:3763 X{' '}
            {parcel.spatial.centroidPtTm06.x.toFixed(0)} · Y{' '}
            {parcel.spatial.centroidPtTm06.y.toFixed(0)})
          </span>

          <button
            type="submit"
            data-testid="submit-chipper-request-btn"
            disabled={submitting}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {submitting ? 'A registar pedido...' : 'Pedir Recolha / Trituração na Rua'}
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
            Últimos pontos na freguesia:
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
