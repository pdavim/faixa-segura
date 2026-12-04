import React, { useState } from 'react';
import { Compass, MapPin, Plus, ShieldCheck } from 'lucide-react';
import type { LandClass, MunicipalityInfo, ParcelRecord } from '../../types/domain.ts';
import { buildLocalParcelRecord } from '../../lib/offlineParcelBuilder.ts';

export interface EmptyPortfolioOnboardingCardProps {
  municipalities: MunicipalityInfo[];
  defaultDico: string;
  ownerUid?: string;
  onCreateFirstParcel: (parcel: ParcelRecord) => void | Promise<void>;
  onOpenMapDrawer: () => void;
  onActivateSandboxDemo: () => void;
}

export const EmptyPortfolioOnboardingCard: React.FC<EmptyPortfolioOnboardingCardProps> = ({
  municipalities,
  defaultDico,
  ownerUid,
  onCreateFirstParcel,
  onOpenMapDrawer,
  onActivateSandboxDemo,
}) => {
  const [label, setLabel] = useState('');
  const [selectedDico, setSelectedDico] = useState(defaultDico || '1111');
  const [matrixArticle, setMatrixArticle] = useState('');
  const [bupiRggId, setBupiRggId] = useState('');
  const [landClass, setLandClass] = useState<LandClass>('FOREST_SCRUB');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = label.trim();
    if (cleanLabel.length < 3) {
      setValidationError('Indique o nome ou identificação do terreno (mínimo 3 caracteres).');
      return;
    }
    setValidationError(null);
    setSubmitting(true);
    try {
      const created = buildLocalParcelRecord({
        label: cleanLabel,
        dico: selectedDico,
        matrixArticle: matrixArticle.trim() || 'Rústico (a confirmar)',
        bupiRggId: bupiRggId.trim() || 'RGG-PROPRIO',
        landClass,
        municipalities,
        ownerUid,
      });
      await onCreateFirstParcel(created);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="empty-portfolio-heading"
      data-testid="empty-portfolio-onboarding-card"
      className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-white dark:bg-[#161E2E] p-6 sm:p-8 space-y-6"
    >
      <div className="max-w-3xl space-y-2">
        <p className="text-xs font-semibold text-[#14532D] dark:text-[#22C55E]">
          Carteira Real Sem Dados Fictícios · Decreto-Lei n.º 82/2021 (SGIFR)
        </p>
        <h1
          id="empty-portfolio-heading"
          className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white"
        >
          Registe o seu primeiro terreno rústico ou urbano
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          A sua conta está pronta e isenta de propriedades de demonstração. Adicione a sua parcela real por concelho e artigo matricial ou desenhe os limites diretamente sobre ortofotomapa oficial DGT para calcular faixas FGC (50 m / 100 m), risco IPMA e autos criptográficos.
        </p>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div className="md:col-span-4 space-y-1.5">
          <label
            htmlFor="first-parcel-label-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            Nome / Identificação da Propriedade *
          </label>
          <input
            id="first-parcel-label-input"
            type="text"
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder="Ex.: Pinhal da Encosta Norte"
            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#14532D] dark:focus:ring-[#22C55E]"
          />
        </div>

        <div className="md:col-span-3 space-y-1.5">
          <label
            htmlFor="first-parcel-dico-select"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            Concelho (308 Municípios)
          </label>
          <select
            id="first-parcel-dico-select"
            value={selectedDico}
            onChange={(e) => setSelectedDico(e.target.value)}
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-white"
          >
            {municipalities.map((m) => (
              <option key={m.dico} value={m.dico}>
                {m.name} ({m.district})
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2 space-y-1.5">
          <label
            htmlFor="first-parcel-matrix-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            Artigo Matricial / NIP
          </label>
          <input
            id="first-parcel-matrix-input"
            type="text"
            value={matrixArticle}
            onChange={(e) => setMatrixArticle(e.target.value)}
            placeholder="Ex.: Secção B · Art. 142"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-white font-mono"
          />
        </div>

        <div className="md:col-span-3 space-y-1.5">
          <label
            htmlFor="first-parcel-landclass-select"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            Ocupação Predominante
          </label>
          <select
            id="first-parcel-landclass-select"
            value={landClass}
            onChange={(e) => setLandClass(e.target.value as LandClass)}
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-white"
          >
            <option value="FOREST_SCRUB">Mato / Pinhal / Eucaliptal</option>
            <option value="AGRICULTURAL">Agrícola / Pomar / Vinha</option>
            <option value="MIXED_INTERFACE">Interface Urbano-Florestal</option>
          </select>
        </div>

        <div className="md:col-span-4 space-y-1.5">
          <label
            htmlFor="first-parcel-bupi-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            Código RGG BUPi (Opcional)
          </label>
          <input
            id="first-parcel-bupi-input"
            type="text"
            value={bupiRggId}
            onChange={(e) => setBupiRggId(e.target.value)}
            placeholder="Ex.: RGG-2026-88412"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-white font-mono"
          />
        </div>

        <div className="md:col-span-8 flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={submitting}
            data-testid="register-first-parcel-submit-btn"
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Registar o Meu Primeiro Terreno</span>
          </button>

          <button
            type="button"
            onClick={onOpenMapDrawer}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#0B0F17] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Compass className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Desenhar Polígono no Mapa</span>
          </button>

          <button
            type="button"
            data-testid="activate-sandbox-demo-btn"
            onClick={onActivateSandboxDemo}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-amber-300 dark:border-amber-700/80 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Explorar Sandbox Demo</span>
          </button>
        </div>
      </form>

      {validationError && (
        <p role="alert" className="text-xs font-semibold text-[#DC2626] dark:text-rose-400">
          {validationError}
        </p>
      )}

      <div className="pt-4 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
          Geometria rigorosa ETRS89 / PT-TM06 (EPSG:3763)
        </span>
        <span aria-hidden="true">·</span>
        <span>Persistência PostgreSQL + PostGIS e modo offline IndexedDB</span>
        <span aria-hidden="true">·</span>
        <span>Zero descontos ou vizinhos simulados</span>
      </div>
    </section>
  );
};
