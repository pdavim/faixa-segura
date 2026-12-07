import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Droplets,
  Flame,
  Home,
  Leaf,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import type {
  ClimateFloraZone,
  FirefighterAccessCorridorAssessment,
  HomeHardeningChecklist6Point,
  ParcelRecord,
  PostFireCascadingAutumnAlert,
  PostFireDnbrReport,
} from '../types/domain.ts';
import {
  DEFAULT_HOME_HARDENING_6POINT,
  HOME_HARDENING_6POINT_ITEMS,
  evaluateHomeHardening6Point,
  getResilientFloraByClimateZone,
  inferDefaultClimateZoneFromDistrict,
} from '../lib/homeHardeningAndFloraEngine.ts';
import {
  computePostFireDnbrAndAshErosionReport,
  evaluatePostFireAutumnAshAndLandslideAlert,
} from '../lib/parcelHazardMonitor.ts';
import { evaluateFirefighterAccessCorridor } from '../lib/firefighterAccessAndAgtechEngine.ts';
import { generatePostFireDnbrDossierPdf } from '../lib/pdfTemplates.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface HomeHardeningAndResilientFloraPanelProps {
  parcel: ParcelRecord;
}

type ResilienceTab = 'CASA_RESILIENTE' | 'FLORA_RESILIENTE' | 'POS_INCENDIO_DNBR';

const CLIMATE_ZONE_LABELS: Record<ClimateFloraZone, string> = {
  NORTE_ATLANTICO: 'Norte & Litoral Atlântico',
  CENTRO_INTERIOR: 'Centro & Interior Montanhoso',
  SUL_MEDITERRANICO: 'Sul & Mediterrânico Seco',
};

export const HomeHardeningAndResilientFloraPanel: React.FC<
  HomeHardeningAndResilientFloraPanelProps
> = ({ parcel }) => {
  const [activeTab, setActiveTab] = useState<ResilienceTab>('CASA_RESILIENTE');
  const [checklist, setChecklist] = useState<HomeHardeningChecklist6Point>(() => {
    try {
      const saved = localStorage.getItem(`fs2_home_hardening_${parcel.id}`);
      if (saved) {
        return { ...DEFAULT_HOME_HARDENING_6POINT, ...JSON.parse(saved) };
      }
    } catch {
      // Ignore storage error
    }
    return DEFAULT_HOME_HARDENING_6POINT;
  });

  const [hasPrivatePool50m, setHasPrivatePool50m] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`fs3_pool_50m_${parcel.id}`) === '1';
    } catch {
      return false;
    }
  });
  const [firefighterCorridor, setFirefighterCorridor] =
    useState<FirefighterAccessCorridorAssessment>(() =>
      evaluateFirefighterAccessCorridor(parcel, { hasPrivatePoolOrTankWithin50m: hasPrivatePool50m })
    );

  const [climateZone, setClimateZone] = useState<ClimateFloraZone>(() =>
    inferDefaultClimateZoneFromDistrict(parcel.district)
  );
  const [dnbrReport, setDnbrReport] = useState<PostFireDnbrReport | null>(null);
  const [simPostFireNbr, setSimPostFireNbr] = useState<string>('');
  const [ipmaRainWarning, setIpmaRainWarning] = useState<'NONE' | 'YELLOW' | 'ORANGE' | 'RED'>(
    'NONE'
  );
  const [cascadingAutumnAlert, setCascadingAutumnAlert] =
    useState<PostFireCascadingAutumnAlert | null>(null);
  const [downloadingDnbrPdf, setDownloadingDnbrPdf] = useState<boolean>(false);
  const [dnbrFeedbackPt, setDnbrFeedbackPt] = useState<string | null>(null);

  useEffect(() => {
    setClimateZone(inferDefaultClimateZoneFromDistrict(parcel.district));
    try {
      const saved = localStorage.getItem(`fs2_home_hardening_${parcel.id}`);
      if (saved) {
        setChecklist({ ...DEFAULT_HOME_HARDENING_6POINT, ...JSON.parse(saved) });
      } else {
        setChecklist(DEFAULT_HOME_HARDENING_6POINT);
      }
      setHasPrivatePool50m(localStorage.getItem(`fs3_pool_50m_${parcel.id}`) === '1');
    } catch {
      setChecklist(DEFAULT_HOME_HARDENING_6POINT);
      setHasPrivatePool50m(false);
    }
  }, [parcel.id, parcel.district]);

  useEffect(() => {
    let cancelled = false;
    const poolQuery = hasPrivatePool50m ? '?hasPool50m=1' : '';
    authFetch(`/api/v1/parcels/${encodeURIComponent(parcel.id)}/firefighter-access${poolQuery}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: FirefighterAccessCorridorAssessment | null) => {
        if (cancelled) return;
        if (json && json.corridorId) {
          setFirefighterCorridor(json);
        } else {
          setFirefighterCorridor(
            evaluateFirefighterAccessCorridor(parcel, {
              hasPrivatePoolOrTankWithin50m: hasPrivatePool50m,
            })
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFirefighterCorridor(
            evaluateFirefighterAccessCorridor(parcel, {
              hasPrivatePoolOrTankWithin50m: hasPrivatePool50m,
            })
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [parcel, hasPrivatePool50m]);

  useEffect(() => {
    let cancelled = false;
    const querySuffix =
      simPostFireNbr.trim() !== '' && Number.isFinite(Number(simPostFireNbr))
        ? `?postFireNbr=${encodeURIComponent(simPostFireNbr.trim())}`
        : '';
    authFetch(`/api/v1/parcels/${encodeURIComponent(parcel.id)}/post-fire-dnbr${querySuffix}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: PostFireDnbrReport | null) => {
        if (cancelled) return;
        if (json) {
          setDnbrReport(json);
        } else {
          setDnbrReport(computePostFireDnbrAndAshErosionReport(parcel));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDnbrReport(computePostFireDnbrAndAshErosionReport(parcel));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [parcel, simPostFireNbr]);

  useEffect(() => {
    let cancelled = false;
    const effectiveDnbr =
      dnbrReport?.deltaNbr ?? computePostFireDnbrAndAshErosionReport(parcel).deltaNbr;
    const simRainMm =
      ipmaRainWarning === 'RED'
        ? 68
        : ipmaRainWarning === 'ORANGE'
          ? 46
          : ipmaRainWarning === 'YELLOW'
            ? 26
            : 4;
    const qs = new URLSearchParams({
      meanDnbr: String(effectiveDnbr),
      ipmaWarning: ipmaRainWarning,
      rainMm24h: String(simRainMm),
    });
    authFetch(
      `/api/v1/parcels/${encodeURIComponent(parcel.id)}/cascading-postfire-alert?${qs.toString()}`
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((json: PostFireCascadingAutumnAlert | null) => {
        if (cancelled) return;
        if (json && json.parcelId) {
          setCascadingAutumnAlert(json);
        } else {
          setCascadingAutumnAlert(
            evaluatePostFireAutumnAshAndLandslideAlert({
              parcelId: parcel.id,
              meanDnbr: effectiveDnbr,
              avgSlopePct: parcel.avgSlopePct,
              ipmaRainWarningLevel: ipmaRainWarning,
              forecastPrecipitationMm24h: simRainMm,
            })
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCascadingAutumnAlert(
            evaluatePostFireAutumnAshAndLandslideAlert({
              parcelId: parcel.id,
              meanDnbr: effectiveDnbr,
              avgSlopePct: parcel.avgSlopePct,
              ipmaRainWarningLevel: ipmaRainWarning,
              forecastPrecipitationMm24h: simRainMm,
            })
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [parcel, dnbrReport?.deltaNbr, ipmaRainWarning]);

  const evaluation = useMemo(() => evaluateHomeHardening6Point(checklist), [checklist]);
  const floraList = useMemo(() => getResilientFloraByClimateZone(climateZone), [climateZone]);

  const togglePoint = (key: keyof HomeHardeningChecklist6Point) => {
    setChecklist((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(`fs2_home_hardening_${parcel.id}`, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleTogglePrivatePool50m = () => {
    setHasPrivatePool50m((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(`fs3_pool_50m_${parcel.id}`, next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleDownloadDnbrPdf = async () => {
    setDownloadingDnbrPdf(true);
    setDnbrFeedbackPt(null);
    try {
      let pdfBytes: Uint8Array | null = null;
      const querySuffix =
        simPostFireNbr.trim() !== '' && Number.isFinite(Number(simPostFireNbr))
          ? `?postFireNbr=${encodeURIComponent(simPostFireNbr.trim())}`
          : '';
      try {
        const resp = await authFetch(
          `/api/v1/parcels/${encodeURIComponent(parcel.id)}/post-fire-dnbr.pdf${querySuffix}`
        );
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          pdfBytes = new Uint8Array(buf);
        }
      } catch {
        // Fallback to local deterministic PDF generation
      }
      if (!pdfBytes) {
        const report = dnbrReport ?? computePostFireDnbrAndAshErosionReport(parcel);
        pdfBytes = await generatePostFireDnbrDossierPdf(parcel, report);
      }
      const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Dossier_Pos_Incendio_dNBR_${parcel.bupiRggId || parcel.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setDnbrFeedbackPt(
        `Dossier Pós-Sinistro Sentinel-2 dNBR gerado (${(pdfBytes.byteLength / 1024).toFixed(1)} KB).`
      );
    } catch {
      setDnbrFeedbackPt('Não foi possível gerar o PDF Pós-Sinistro neste momento.');
    } finally {
      setDownloadingDnbrPdf(false);
    }
  };

  return (
    <div
      data-testid="home-hardening-flora-dnbr-panel"
      className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-4"
    >
      {/* Header + Segmented Functional Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Autoproteção Estrutural SGIFR, Paisagismo Resiliente &amp; Monitorização Pós-Fogo
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Referencial AGIF Nov 2026 · Despacho n.º 675/2026 · Severidade Sentinel-2 ΔNBR (B8A/B12)
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Módulos de resiliência estrutural e ambiental"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'CASA_RESILIENTE'}
            data-testid="tab-casa-resiliente"
            onClick={() => setActiveTab('CASA_RESILIENTE')}
            className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'CASA_RESILIENTE'
                ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Home className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Casa Resiliente ({evaluation.score0to100}/100)</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'FLORA_RESILIENTE'}
            data-testid="tab-flora-resiliente"
            onClick={() => setActiveTab('FLORA_RESILIENTE')}
            className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'FLORA_RESILIENTE'
                ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Leaf className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>O Que Plantar (Flora Resiliente)</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'POS_INCENDIO_DNBR'}
            data-testid="tab-pos-incendio-dnbr"
            onClick={() => setActiveTab('POS_INCENDIO_DNBR')}
            className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'POS_INCENDIO_DNBR'
                ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Flame className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Pós-Incêndio ΔNBR &amp; Cinzas</span>
          </button>
        </div>
      </div>

      {/* TAB 1: FS2-036 Checklist Estrutural "Casa Resiliente" + FS3-052 Corredor de Acesso de Bombeiros */}
      {activeTab === 'CASA_RESILIENTE' && (
        <div data-testid="casa-resiliente-6point-panel" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
              <span className="font-bold text-slate-900 dark:text-white">
                Índice Casa Resiliente: {evaluation.score0to100}/100 (Classe {evaluation.grade})
              </span>
              <span aria-hidden="true">·</span>
              <span>{evaluation.completedPointsCount}/6 requisitos verificados</span>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#14532D] dark:text-[#4ADE80]">
                {evaluation.recommendedMultirriscosTierPt}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {HOME_HARDENING_6POINT_ITEMS.map((item) => {
              const checked = checklist[item.key];
              return (
                <label
                  key={item.key}
                  className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] cursor-pointer text-xs"
                >
                  <input
                    type="checkbox"
                    data-testid={`hardening-checkbox-${item.key}`}
                    checked={checked}
                    onChange={() => togglePoint(item.key)}
                    className="mt-0.5 w-4 h-4 rounded accent-[#14532D] shrink-0"
                  />
                  <div className="space-y-1 min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white leading-snug">
                      {item.titlePt}{' '}
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        (+{item.weightPts} pts)
                      </span>
                    </div>
                    {!checked && (
                      <p className="text-[11px] text-[#B45309] dark:text-[#FBBF24] leading-relaxed">
                        {item.remediationTipPt}
                      </p>
                    )}
                  </div>
                </label>
              );
            })}
          </div>

          {/* FS3-052: Corredor de Acesso de Meios de Socorro (VFCI/VTTR) e Ponto de Água Motobomba */}
          <div
            data-testid="firefighter-access-corridor-summary"
            className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5 text-xs tabular-nums"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
                <Truck className="w-4 h-4 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
                <span className="font-bold text-slate-900 dark:text-white">
                  Acesso Tático de Bombeiros (VFCI/VTTR):
                </span>
                <span
                  className={
                    firefighterCorridor.overallCorridorCompliant
                      ? 'font-semibold text-[#16A34A] dark:text-[#4ADE80]'
                      : 'font-semibold text-[#B45309] dark:text-[#FBBF24]'
                  }
                >
                  {firefighterCorridor.overallCorridorCompliant
                    ? 'Conforme (Gálibo ≥ 3,5m × 4,0m · Baía ≥ 12m)'
                    : 'Restrição de Gálibo ou Inversão Detetada'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  Largura {firefighterCorridor.minHorizontalWidthM.toFixed(1)} m · Altura{' '}
                  {firefighterCorridor.minVerticalClearanceM.toFixed(1)} m · Baía Ø{' '}
                  {firefighterCorridor.turningBayDiameterM.toFixed(1)} m
                </span>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0">
                <input
                  type="checkbox"
                  data-testid="private-pool-50m-checkbox"
                  checked={hasPrivatePool50m}
                  onChange={handleTogglePrivatePool50m}
                  className="w-4 h-4 rounded accent-[#14532D] shrink-0"
                />
                <span>Tenho piscina/tanque acessível (&lt; 50 m)</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
              <Droplets className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" aria-hidden="true" />
              <span>
                Ponto de água operacional: <strong>{firefighterCorridor.primaryWaterSupply.labelPt}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                {firefighterCorridor.primaryWaterSupply.distanceToBuildingM.toFixed(0)} m da fachada
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  firefighterCorridor.motobombaReachable150m
                    ? 'font-semibold text-[#16A34A] dark:text-[#4ADE80]'
                    : 'font-semibold text-[#DC2626] dark:text-rose-400'
                }
              >
                {firefighterCorridor.motobombaReachable150m
                  ? 'Alcance motobomba ≤ 150 m garantido'
                  : 'Fora do alcance direto de motobomba (> 150 m)'}
              </span>
            </div>

            {firefighterCorridor.recommendationsPt.length > 0 && (
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                {firefighterCorridor.recommendationsPt[0]}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              {evaluation.completedPointsCount === 6 ? (
                <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-[#B45309] shrink-0" aria-hidden="true" />
              )}
              <span>{evaluation.summaryPt}</span>
            </span>
            <span>{evaluation.normativeReferencePt}</span>
          </div>
        </div>
      )}

      {/* TAB 2: FS2-054 Guia Visual de Alternativas Paisagísticas Resilientes */}
      {activeTab === 'FLORA_RESILIENTE' && (
        <div data-testid="resilient-flora-guide-panel" className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Substitua eucaliptos, acácias e sebes de cipreste/tuia por espécies autóctones de baixa inflamabilidade compatíveis com o Despacho n.º 675/2026:
            </p>
            <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17]">
              {(Object.keys(CLIMATE_ZONE_LABELS) as ClimateFloraZone[]).map((zone) => (
                <button
                  key={zone}
                  type="button"
                  data-testid={`flora-zone-btn-${zone}`}
                  onClick={() => setClimateZone(zone)}
                  className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    climateZone === zone
                      ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {CLIMATE_ZONE_LABELS[zone]}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-[#263248] border-y border-slate-200 dark:border-[#263248]">
            {floraList.map((plant) => (
              <div key={plant.id} className="py-3 space-y-1 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 dark:text-white">
                    {plant.commonNamePt}{' '}
                    <span className="italic font-normal text-slate-500 dark:text-slate-400">
                      ({plant.scientificName})
                    </span>
                  </div>
                  <div className="text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                    Inflamabilidade {plant.flammabilityRating === 'MUITO_BAIXA' ? 'Muito Baixa' : 'Baixa'} · Copas ≥ {plant.minCrownGapM} m · Parede ≥ {plant.minWallDistanceM} m
                  </div>
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  <strong>Substitui:</strong> {plant.replacesInflammablePt}.{' '}
                  <strong>Regra legal:</strong> {plant.despacho675RulePt}
                </p>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                  {plant.ecologicalBenefitPt}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: FS2-059 Sentinel-2 Post-Fire dNBR & FS3-058 Alerta em Cascata Escorrência de Cinzas e Derrocadas */}
      {activeTab === 'POS_INCENDIO_DNBR' && dnbrReport && (
        <div data-testid="post-fire-dnbr-panel" className="space-y-3 text-xs tabular-nums">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
                <span className="font-bold text-slate-900 dark:text-white">
                  Severidade Espectral USGS: {dnbrReport.severityLabelPt}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  ΔNBR {dnbrReport.deltaNbr.toFixed(3)} (Pré {dnbrReport.nbrPreFire.toFixed(2)} → Pós {dnbrReport.nbrPostFire.toFixed(2)})
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Risco Erosão Cinzas Outonal:{' '}
                  <strong
                    className={
                      dnbrReport.autumnAshErosionRisk === 'CRITICO_ESCORRENCIA_CINZAS'
                        ? 'text-[#DC2626] dark:text-rose-400'
                        : dnbrReport.autumnAshErosionRisk === 'MODERADO'
                          ? 'text-[#B45309] dark:text-[#FBBF24]'
                          : 'text-[#16A34A] dark:text-[#4ADE80]'
                    }
                  >
                    {dnbrReport.autumnAshErosionRisk}
                  </strong>
                </span>
              </div>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                {dnbrReport.autumnErosionAdvisoryPt}
              </p>
            </div>

            <button
              type="button"
              data-testid="download-dnbr-dossier-pdf-btn"
              disabled={downloadingDnbrPdf}
              onClick={() => void handleDownloadDnbrPdf()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{downloadingDnbrPdf ? 'A gerar Dossier...' : 'Dossier Pós-Sinistro PDF'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200 dark:border-[#263248]">
            <div className="flex items-center gap-2">
              <label
                htmlFor="sim-post-nbr-select"
                className="font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                Cenário NBR pós-evento:
              </label>
              <select
                id="sim-post-nbr-select"
                data-testid="sim-post-nbr-select"
                value={simPostFireNbr}
                onChange={(e) => setSimPostFireNbr(e.target.value)}
                className="min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="">Leitura atual Sentinel-2 da parcela (sem incêndio)</option>
                <option value="0.05">Severidade Moderada (NBR pós-fogo +0,05)</option>
                <option value="-0.28">Severidade Elevada + Alerta Erosão Outonal (NBR -0,28)</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="ipma-rain-warning-select"
                className="font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                Aviso Chuva IPMA (Outono):
              </label>
              <select
                id="ipma-rain-warning-select"
                data-testid="ipma-rain-warning-select"
                value={ipmaRainWarning}
                onChange={(e) =>
                  setIpmaRainWarning(e.target.value as 'NONE' | 'YELLOW' | 'ORANGE' | 'RED')
                }
                className="min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              >
                <option value="NONE">Sem aviso IPMA (&lt; 20 mm/24h)</option>
                <option value="YELLOW">Aviso Amarelo IPMA (26 mm/24h)</option>
                <option value="ORANGE">Aviso Laranja IPMA (46 mm/24h)</option>
                <option value="RED">Aviso Vermelho IPMA (68 mm/24h)</option>
              </select>
            </div>
          </div>

          {/* FS3-058: Alerta em Cascata Pós-Incêndio (dNBR > 0.27 + MDT > 20% + Chuva Intensa IPMA) */}
          {cascadingAutumnAlert && (
            <div
              data-testid="cascading-postfire-autumn-alert"
              className={`p-3 rounded-xl border space-y-1.5 ${
                cascadingAutumnAlert.cascadingAlertActive
                  ? 'bg-rose-50/80 dark:bg-rose-950/25 border-rose-300 dark:border-rose-800/70'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-[#263248]'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-900 dark:text-white">
                  {cascadingAutumnAlert.headlinePt}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-slate-600 dark:text-slate-300">
                  Declive MDT {cascadingAutumnAlert.avgSlopePct.toFixed(1)}% · Precipitação{' '}
                  {cascadingAutumnAlert.forecastPrecipitationMm24h.toFixed(0)} mm/24h
                </span>
              </div>
              <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                {cascadingAutumnAlert.emergencyStabilizationActionsPt.map((act, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <AlertTriangle
                      className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                        cascadingAutumnAlert.cascadingAlertActive
                          ? 'text-[#DC2626] dark:text-rose-400'
                          : 'text-[#B45309] dark:text-[#FBBF24]'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{act}</span>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {cascadingAutumnAlert.legalAndTechnicalBasisPt}
              </p>
            </div>
          )}

          {dnbrFeedbackPt && (
            <p role="status" className="text-xs font-semibold text-[#14532D] dark:text-[#4ADE80]">
              {dnbrFeedbackPt}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
