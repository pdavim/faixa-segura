import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Calculator, MapPin, ShieldCheck } from 'lucide-react';
import type {
  DailyPirForecast,
  IbhsResilientNeighborhoodProgress,
  MunicipalityInfo,
} from '../types/domain.ts';
import {
  FULL_PORTUGAL_MUNICIPALITIES,
  findMunicipalityBySlugOrDico,
  loadParishesByMunicipalityAsync,
  slugifyMunicipalityName,
} from '../data/portugalAdminCatalog.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import {
  PIR_SCALE,
  STATUTORY_DEADLINE_2026_LABEL_PT,
  computeCoimaVsCleaningEstimate,
  evaluateOperationalSemaphore,
  getStatutoryDeadlineStatus,
} from '../lib/pirRules.ts';

interface MunicipalSeoPageViewProps {
  initialSlugOrDico: string;
  initialFreguesiaSlug?: string | null;
  onEnterWorkspace: (selectedDico?: string) => void;
  onSelectConcelhoSlug?: (slug: string, parishSlug?: string | null) => void;
}

interface MunicipalOverviewPayload {
  municipality: string;
  slug: string;
  district: string;
  dico: string;
  dicofreDefault: string;
  parishName?: string | null;
  parishSlug?: string | null;
  parishesList?: string[];
  isPriorityParishDefault: boolean;
  statutoryDeadlineLabelPt: string;
  legalFrameworkPt: string;
  semaphoreToday: DailyPirForecast;
  b2gAnonymizedStats: {
    monitoredParcelsCount: number;
    verifiedCertificatesCount: number;
    accreditedProvidersCount: number;
    priorityEnforcementTierPt: string;
  };
  resilientNeighborhoodSeal?: IbhsResilientNeighborhoodProgress;
}

function readSsrInitialMunicipalData(): MunicipalOverviewPayload | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as { __INITIAL_MUNICIPAL_DATA__?: MunicipalOverviewPayload })
    .__INITIAL_MUNICIPAL_DATA__;
  if (candidate && typeof candidate === 'object' && typeof candidate.slug === 'string') {
    return candidate;
  }
  return null;
}

export const MunicipalSeoPageView: React.FC<MunicipalSeoPageViewProps> = ({
  initialSlugOrDico,
  initialFreguesiaSlug,
  onEnterWorkspace,
  onSelectConcelhoSlug,
}) => {
  const ssrSeed = useMemo(() => readSsrInitialMunicipalData(), []);
  const [slugOrDico, setSlugOrDico] = useState(initialSlugOrDico || ssrSeed?.slug || 'sintra');
  const [parishSlug, setParishSlug] = useState<string | null>(
    initialFreguesiaSlug ?? ssrSeed?.parishSlug ?? null
  );
  const [areaM2, setAreaM2] = useState<number>(1850);
  const [slopePct, setSlopePct] = useState<number>(15);
  const [ownerType, setOwnerType] = useState<'SINGULAR' | 'COLETIVA'>('SINGULAR');
  const [remoteOverview, setRemoteOverview] = useState<MunicipalOverviewPayload | null>(() => {
    const seed = readSsrInitialMunicipalData();
    if (!seed) return null;
    const targetMuni = findMunicipalityBySlugOrDico(initialSlugOrDico || 'sintra');
    if (targetMuni && seed.dico === targetMuni.dico) {
      return seed;
    }
    return null;
  });
  const [parishesList, setParishesList] = useState<string[]>(() => {
    const seed = readSsrInitialMunicipalData();
    if (seed?.parishesList && Array.isArray(seed.parishesList) && seed.parishesList.length > 0) {
      return seed.parishesList;
    }
    return [];
  });

  useEffect(() => {
    setSlugOrDico(initialSlugOrDico || 'sintra');
  }, [initialSlugOrDico]);

  useEffect(() => {
    setParishSlug(initialFreguesiaSlug ?? null);
  }, [initialFreguesiaSlug]);

  const muni: MunicipalityInfo = useMemo(() => {
    return (
      findMunicipalityBySlugOrDico(slugOrDico) ??
      findMunicipalityBySlugOrDico('sintra') ??
      FULL_PORTUGAL_MUNICIPALITIES[0]
    );
  }, [slugOrDico]);

  useEffect(() => {
    let cancelled = false;
    const targetSlug = slugifyMunicipalityName(muni.name);

    // FS3-023: Skip duplicate /overview XHR when SSR window.__INITIAL_MUNICIPAL_DATA__ already hydrated this municipality
    if (ssrSeed && ssrSeed.dico === muni.dico && ssrSeed.parishesList?.length) {
      setRemoteOverview((prev) => (prev?.dico === muni.dico ? prev : ssrSeed));
      setParishesList((prev) => (prev.length > 0 ? prev : ssrSeed.parishesList ?? []));
      return () => {
        cancelled = true;
      };
    }

    void loadParishesByMunicipalityAsync({
      dico: muni.dico,
      municipalityName: muni.name,
    }).then((list) => {
      if (!cancelled) setParishesList(list);
    });
    authFetch(`/api/v1/municipal/${encodeURIComponent(targetSlug)}/overview`)
      .then(async (r) => (r.ok ? ((await r.json()) as MunicipalOverviewPayload) : null))
      .then((data) => {
        if (!cancelled && data) {
          setRemoteOverview(data);
        }
      })
      .catch(() => {
        // Local deterministic calculation handles offline seamlessly
      });
    return () => {
      cancelled = true;
    };
  }, [muni, ssrSeed]);

  const parishCount = parishesList.length > 0 ? parishesList.length : null;
  const activeParishName = useMemo(() => {
    if (!parishSlug) return null;
    const clean = parishSlug.trim().toLowerCase();
    const exact = parishesList.find((p) => slugifyMunicipalityName(p) === clean);
    if (exact) return exact;
    const partial = parishesList.find((p) => slugifyMunicipalityName(p).includes(clean));
    if (partial) return partial;
    return clean
      .split('-')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }, [parishSlug, parishesList]);
  const locationDisplayLabel = activeParishName ? `${activeParishName}, ${muni.name}` : muni.name;

  const deadlineStatus = useMemo(() => getStatutoryDeadlineStatus(), []);
  const localSemaphore = useMemo(() => {
    return (
      remoteOverview?.semaphoreToday ??
      evaluateOperationalSemaphore({
        dateLabel: 'Hoje',
        isoDate: new Date().toISOString().slice(0, 10),
        pirLevel: muni.basePirToday,
        tempMaxC: 18 + muni.basePirToday * 3,
        humidityMinPct: Math.max(18, 62 - muni.basePirToday * 9),
        windKmh: 10 + muni.basePirToday * 5,
      })
    );
  }, [muni, remoteOverview]);

  const coimaCalc = useMemo(
    () =>
      computeCoimaVsCleaningEstimate({
        mandatoryCleanAreaM2: areaM2,
        avgSlopePct: slopePct,
        ownerType,
        isPriorityParish: muni.isPriorityParishDefault,
      }),
    [areaM2, slopePct, ownerType, muni.isPriorityParishDefault]
  );

  // Inject dynamic SEO title, meta description & Schema.org FAQPage + GovernmentService JSON-LD (FS-052 / FS2-022)
  useEffect(() => {
    const prevTitle = document.title;
    const pageTitle = activeParishName
      ? `Limpeza de Terrenos em ${activeParishName}, ${muni.name} (2026) | FaixaSegura`
      : `Limpeza de Terrenos em ${muni.name} (2026) — Prazo 30 Junho e Regras | FaixaSegura`;
    document.title = pageTitle;

    const metaDesc = document.querySelector('meta[name="description"]');
    const prevDesc = metaDesc?.getAttribute('content') ?? '';
    const newDesc = `Regras oficiais de gestão de combustível em ${locationDisplayLabel} (${muni.district}): prazo prorrogado a 30 de junho de 2026 (Despacho n.º 3440/2026), semáforo IPMA RCM hoje e simulador de coimas DL n.º 82/2021.`;
    metaDesc?.setAttribute('content', newDesc);

    const jsonLd = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'GovernmentService',
          name: `Conformidade de Faixas de Gestão de Combustível em ${locationDisplayLabel}`,
          serviceType: 'Sistema de Gestão Integrada de Fogos Rurais (SGIFR)',
          areaServed: {
            '@type': 'AdministrativeArea',
            name: `${locationDisplayLabel}, Distrito de ${muni.district}, Portugal`,
          },
          provider: {
            '@type': 'Organization',
            name: 'FaixaSegura Portugal',
          },
        },
        {
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: `Qual é o prazo obrigatório para limpar terrenos em ${locationDisplayLabel} em 2026?`,
              acceptedAnswer: {
                '@type': 'Answer',
                text: `Em 2026, o prazo legal para execução das faixas de gestão de combustível em ${locationDisplayLabel} termina a 30 de junho de 2026, nos termos do Despacho n.º 3440/2026 e do Decreto-Lei n.º 82/2021.`,
              },
            },
            {
              '@type': 'Question',
              name: `Qual é o valor da coima por falta de limpeza de mato em ${locationDisplayLabel}?`,
              acceptedAnswer: {
                '@type': 'Answer',
                text: `Ao abrigo do Artigo 72.º do Decreto-Lei n.º 82/2021, as coimas variam até 5 000 € para pessoas singulares e de 3 000 € a 60 000 € para pessoas coletivas, acrescidas do custo de execução coerciva camarária.`,
              },
            },
          ],
        },
      ],
    };

    const scriptEl = document.createElement('script');
    scriptEl.type = 'application/ld+json';
    scriptEl.id = 'faixasegura-municipal-jsonld';
    scriptEl.textContent = JSON.stringify(jsonLd);
    document.getElementById('faixasegura-municipal-jsonld')?.remove();
    document.head.appendChild(scriptEl);

    return () => {
      document.title = prevTitle;
      if (metaDesc && prevDesc) metaDesc.setAttribute('content', prevDesc);
      scriptEl.remove();
    };
  }, [muni, activeParishName, locationDisplayLabel]);

  const pirMeta = PIR_SCALE[localSemaphore.pirLevel];
  const pirTextColorClass =
    localSemaphore.pirLevel === 1
      ? 'text-[#16A34A]'
      : localSemaphore.pirLevel === 2
        ? 'text-[#65A30D]'
        : localSemaphore.pirLevel === 3
          ? 'text-[#D97706]'
          : localSemaphore.pirLevel === 4
            ? 'text-[#EA580C]'
            : 'text-[#DC2626]';

  const handleConcelhoChange = (nextDico: string) => {
    const nextMuni = FULL_PORTUGAL_MUNICIPALITIES.find((m) => m.dico === nextDico);
    if (!nextMuni) return;
    const nextSlug = slugifyMunicipalityName(nextMuni.name);
    setSlugOrDico(nextSlug);
    setParishSlug(null);
    onSelectConcelhoSlug?.(nextSlug, null);
  };

  const handleParishChange = (nextParishSlug: string) => {
    const clean = nextParishSlug || null;
    setParishSlug(clean);
    onSelectConcelhoSlug?.(slugifyMunicipalityName(muni.name), clean);
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 py-4">
          <button
            type="button"
            onClick={() => onEnterWorkspace()}
            className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            FaixaSegura
          </button>

          <nav
            aria-label="Navegação do guia concelhio"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            <a href="#semaforo-concelho" className="hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0">
              Semáforo Hoje
            </a>
            <a href="#calculadora-coima" className="hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0">
              Coima vs. Limpeza
            </a>
            <a href="#painel-gtf" className="hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0">
              Indicadores GTF
            </a>
            <a href="#faq-juridico" className="hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0">
              Perguntas Frequentes
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => onEnterWorkspace(muni.dico)}
              className="min-h-[44px] rounded-lg bg-emerald-700 hover:bg-emerald-800 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              Analisar Terreno em {muni.name}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8 space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => onEnterWorkspace()}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Voltar à página principal
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="seo-concelho-picker"
              className="text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap"
            >
              Concelho (308):
            </label>
            <select
              id="seo-concelho-picker"
              value={muni.dico}
              onChange={(e) => handleConcelhoChange(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100"
            >
              {FULL_PORTUGAL_MUNICIPALITIES.map((item) => (
                <option key={item.dico} value={item.dico}>
                  {item.name} ({item.district})
                </option>
              ))}
            </select>

            {parishesList.length > 0 && (
              <>
                <label
                  htmlFor="seo-freguesia-picker"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap"
                >
                  Freguesia:
                </label>
                <select
                  id="seo-freguesia-picker"
                  value={parishSlug ?? ''}
                  onChange={(e) => handleParishChange(e.target.value)}
                  className="min-h-[40px] max-w-[220px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100"
                >
                  <option value="">Todas as freguesias ({parishesList.length})</option>
                  {parishesList.map((parish) => {
                    const pSlug = slugifyMunicipalityName(parish);
                    return (
                      <option key={pSlug} value={pSlug}>
                        {parish}
                      </option>
                    );
                  })}
                </select>
              </>
            )}
          </div>
        </div>

        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              Concelho de {muni.name}
            </span>
            {activeParishName && (
              <>
                <span>·</span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Freguesia de {activeParishName}
                </span>
              </>
            )}
            <span>·</span>
            <span>Distrito de {muni.district}</span>
            <span>·</span>
            <span className="font-mono tabular-nums">DICO {muni.dico}</span>
            {parishCount !== null && (
              <>
                <span>·</span>
                <span className="tabular-nums">{parishCount} freguesias CAOP</span>
              </>
            )}
            <span>·</span>
            <span>Prazo Oficial: {STATUTORY_DEADLINE_2026_LABEL_PT}</span>
          </div>

          <h1 className="mt-3 text-2xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white max-w-3xl [text-wrap:balance]">
            {activeParishName
              ? `Regras de Limpeza de Terrenos na Freguesia de ${activeParishName}, ${muni.name} (2026)`
              : `Regras de Limpeza de Terrenos e Faixas de Combustível em ${muni.name} (2026)`}
          </h1>
          <p className="mt-3 max-w-3xl text-sm sm:text-base leading-relaxed text-slate-600 dark:text-slate-300">
            Consulte o índice diário de Perigo de Incêndio Rural (IPMA RCM), as coroas obrigatórias
            de 0–2 m, 2–10 m e 10–50 m do Anexo I do Despacho n.º 675/2026 e a prorrogação oficial
            até <strong>30 de junho de 2026</strong> (Despacho n.º 3440/2026).
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            {deadlineStatus.urgencyText}
          </p>
        </section>

        <section id="semaforo-concelho" className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Índice IPMA RCM Hoje em {muni.name}
            </p>
            <p className={`mt-2 text-2xl font-extrabold ${pirTextColorClass}`}>
              Nível {localSemaphore.pirLevel} — {localSemaphore.designation}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {pirMeta.shortRule}
            </p>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              Janela recomendada: <strong>{localSemaphore.safeMorningWindowPt}</strong>
            </p>
            <p className="mt-2 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
              Máx. {localSemaphore.tempMaxC} °C · HR mín. {localSemaphore.humidityMinPct}% · Vento{' '}
              {localSemaphore.windKmh} km/h
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Motorroçadora Lâmina Metálica / Trator
            </p>
            <p className="mt-2 text-base font-bold text-slate-900 dark:text-white">
              {localSemaphore.metalBladeMachinery.status === 'ALLOWED'
                ? 'Permitido com precaução'
                : localSemaphore.metalBladeMachinery.status === 'CONDITIONAL'
                  ? 'Condicionado (Retenção de Faúlhas)'
                  : 'Interdito Hoje (Art.º 68.º DL 82/2021)'}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {localSemaphore.metalBladeMachinery.summary}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Queima de Sobrantes & Fio de Nylon
            </p>
            <p className="mt-2 text-base font-bold text-slate-900 dark:text-white">
              {localSemaphore.debrisBurning.status === 'PROHIBITED'
                ? 'Queimas Estritamente Proibidas'
                : 'Sujeito a Registo Prévio ICNF'}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {localSemaphore.debrisBurning.summary}
            </p>
          </div>
        </section>

        <section
          id="calculadora-coima"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Artigos 58.º e 72.º do Decreto-Lei n.º 82/2021
              </p>
              <h2 className="mt-1 text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Calculator className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
                Simulador Coima + Execução Coerciva vs. Limpeza Preventiva em {muni.name}
              </h2>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
              <button
                type="button"
                onClick={() => setOwnerType('SINGULAR')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  ownerType === 'SINGULAR'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Pessoa Singular
              </button>
              <button
                type="button"
                onClick={() => setOwnerType('COLETIVA')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  ownerType === 'COLETIVA'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Pessoa Coletiva / Herança PJ
              </button>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="seo-area-range"
                  className="flex justify-between text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  <span>Área Sujeita a Gestão Obrigatória</span>
                  <span className="font-mono tabular-nums">
                    {areaM2.toLocaleString('pt-PT')} m²
                  </span>
                </label>
                <input
                  id="seo-area-range"
                  type="range"
                  min={300}
                  max={12000}
                  step={100}
                  value={areaM2}
                  onChange={(e) => setAreaM2(Number(e.target.value))}
                  className="mt-2 w-full accent-emerald-700"
                />
              </div>

              <div>
                <label
                  htmlFor="seo-slope-range"
                  className="flex justify-between text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  <span>Declive Médio do Terreno</span>
                  <span className="font-mono tabular-nums">{slopePct}%</span>
                </label>
                <input
                  id="seo-slope-range"
                  type="range"
                  min={0}
                  max={45}
                  step={1}
                  value={slopePct}
                  onChange={(e) => setSlopePct(Number(e.target.value))}
                  className="mt-2 w-full accent-emerald-700"
                />
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400">{coimaCalc.legalNotePt}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-4">
                <span className="text-xs font-medium text-emerald-900 dark:text-emerald-300">
                  Limpeza Preventiva Estimada
                </span>
                <p className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-emerald-800 dark:text-emerald-300">
                  {coimaCalc.preventiveCleaningMinEur} € – {coimaCalc.preventiveCleaningMaxEur} €
                </p>
                <p className="mt-1 text-xs text-emerald-900/80 dark:text-emerald-300/80">
                  Inclui Auto Digital Ed25519 + desconto de servidões E-REDES.
                </p>
              </div>

              <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-4">
                <span className="text-xs font-medium text-rose-900 dark:text-rose-300">
                  Risco de Coima + Execução Coerciva
                </span>
                <p className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-rose-800 dark:text-rose-300">
                  {(coimaCalc.fineMinEur + coimaCalc.coerciveMunicipalExecutionEstEur).toLocaleString('pt-PT')} €+
                </p>
                <p className="mt-1 text-xs text-rose-900/80 dark:text-rose-300/80">
                  Coima até {coimaCalc.fineMaxEur.toLocaleString('pt-PT')} € +{' '}
                  {coimaCalc.coerciveMunicipalExecutionEstEur} € posse administrativa ({coimaCalc.savingsRatio}× mais caro).
                </p>
              </div>
            </div>
          </div>
        </section>

        <section
          id="painel-gtf"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Observatório Anonimizado B2G · Gabinete Técnico Florestal (GTF)
              </p>
              <h2 className="mt-0.5 text-lg font-bold text-slate-900 dark:text-white">
                Indicadores de Conformidade SGIFR em {muni.name}
              </h2>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {remoteOverview?.b2gAnonymizedStats.priorityEnforcementTierPt ??
                (muni.isPriorityParishDefault
                  ? 'Freguesia Prioritária APPF (Fiscalização GNR/SEPNA 1.ª Fase)'
                  : 'Regime Geral Municipal SGIFR')}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4">
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Prédios Monitorizados (Anonimizados)
              </span>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums">
                {remoteOverview?.b2gAnonymizedStats.monitoredParcelsCount ?? 1}
              </p>
            </div>
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Autos Criptográficos Ed25519 Emitidos
              </span>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums">
                {remoteOverview?.b2gAnonymizedStats.verifiedCertificatesCount ?? 1}
              </p>
            </div>
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Operadores Florestais CAE 02400 no Concelho
              </span>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums">
                {remoteOverview?.b2gAnonymizedStats.accreditedProvidersCount ?? 2}
              </p>
            </div>
          </div>

          {remoteOverview?.resilientNeighborhoodSeal && (
            <div
              data-testid="municipal-ibhs-resilient-seal-strip"
              className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs tabular-nums"
            >
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-900 dark:text-white">
                  Selo Aldeia / Condomínio Resiliente (IBHS Wildfire Prepared Neighborhood 2026)
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  {remoteOverview.resilientNeighborhoodSeal.statusHeadlinePt}
                </p>
              </div>
              <div className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
                {remoteOverview.resilientNeighborhoodSeal.compliancePct}% (
                {remoteOverview.resilientNeighborhoodSeal.compliantParcelsCount}/
                {remoteOverview.resilientNeighborhoodSeal.monitoredParcelsCount} lotes · Meta 75%)
              </div>
            </div>
          )}
        </section>

        <section
          id="faq-juridico"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
            Perguntas Frequentes — Gestão de Combustível em {muni.name}
          </h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
            <div className="py-3">
              <h3 className="font-semibold text-slate-900 dark:text-white">
                1. Até quando tenho de limpar o meu terreno em {muni.name} em 2026?
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                O prazo legal de 2026 foi prorrogado até <strong>30 de junho de 2026</strong> pelo
                Despacho n.º 3440/2026, mantendo-se a obrigação de manutenção contínua dos estratos
                herbáceo e arbustivo durante todo o período crítico de verão.
              </p>
            </div>
            <div className="py-3">
              <h3 className="font-semibold text-slate-900 dark:text-white">
                2. Como funcionam as 3 coroas (0–2 m, 2–10 m e 10–50 m) junto à habitação?
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Nos termos do Anexo I do Despacho n.º 675/2026: entre 0 e 2 m exige-se faixa inerte
                sem vegetação nem lenha; entre 2 e 10 m ervas até 20 cm (regadio) ou mato até 50 cm
                (sequeiro) sem ramos sobre o telhado; entre 10 e 50 m copas afastadas no mínimo 4 m
                (ou 10 m em pinheiro-bravo e eucalipto) e desramadas até 4 m de altura.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
