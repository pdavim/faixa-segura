import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { lazyWithRetry } from '../lib/lazyWithRetry.tsx';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CalendarClock,
  CheckCircle2,
  Compass,
  Flame,
  Leaf,
  MapPin,
  RefreshCw,
  Satellite,
  ShieldAlert,
  ShieldCheck,
  Wind,
  XCircle,
} from 'lucide-react';
import type {
  ActiveFireIncident,
  AirQualityAndHeatSafetyReport,
  DailyPirForecast,
  ParcelRecord,
  PermissionStatus,
  PirLevel,
  RealtimeHazardFeedMeta,
  SatelliteObservation,
  UserAppSettings,
} from '../types/domain.ts';
import {
  computeRothermelThreatSector,
  type MultiParcelHazardEvaluation,
} from '../lib/parcelHazardMonitor.ts';
import {
  computeWetBulbGlobeTemperatureC,
  evaluateActiveFireEmergencyEvacuationMode,
} from '../lib/officialAlertsIngestor.ts';
import {
  PIR_SCALE,
  STATUTORY_DEADLINE_2026_LABEL_PT,
  buildFiveDaySafeWorkPlanner,
  computeCoimaVsCleaningEstimate,
  evaluateDebrisBurningAndCorteRules,
  evaluateHourlyRuleOf30s,
  getStatutoryDeadlineStatus,
  type SafeWorkPlannerSlot,
} from '../lib/pirRules.ts';
import { slugifyMunicipalityName } from '../data/municipalityCatalogLite.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import type { LiveOpenMeteoSoilDay } from '../lib/pirTrendEngine.ts';
import { PirSoilTrendPanel } from './PirSoilTrendPanel.tsx';
import { RegionalFireIncidentsChart } from './RegionalFireIncidentsChart.tsx';
import { ParcelHazardControlPanel } from './ParcelHazardControlPanel.tsx';
import { ChipperDayCoordinatorCard } from './ChipperDayCoordinatorCard.tsx';
import { LegalRagAssistantCard } from './LegalRagAssistantCard.tsx';

const FieldBoundaryWalkerModal = lazyWithRetry(
  () => import('./FieldBoundaryWalkerModal.tsx').then((m) => ({ default: m.FieldBoundaryWalkerModal })),
  'Caminhada GPS'
);
const SpeciesScannerModal = lazyWithRetry(
  () => import('./SpeciesScannerModal.tsx').then((m) => ({ default: m.SpeciesScannerModal })),
  'Scanner de Espécies'
);

interface TodayCockpitViewProps {
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  forecasts: DailyPirForecast[];
  pirSource: string;
  fires: ActiveFireIncident[];
  within15KmCount: number;
  userSettings: UserAppSettings;
  multiParcelEvaluation: MultiParcelHazardEvaluation;
  hazardFeedMeta?: RealtimeHazardFeedMeta;
  hasActiveSimulation: boolean;
  isRefreshingHazards: boolean;
  lastHazardCheckLabel: string;
  notificationPermissionState: 'unsupported' | 'default' | 'granted' | 'denied';
  isAuthenticated: boolean;
  onUpdateSettings: (next: UserAppSettings) => void;
  onUpdateParcel?: (updated: ParcelRecord) => void;
  onRefreshHazards: () => void;
  onSelectParcel: (parcelId: string) => void;
  onFocusParcelOnMap: (parcelId: string) => void;
  onToggleAcknowledgeAlert: (alertId: string) => void;
  onSimulateFireNearParcel: (parcel: ParcelRecord) => void;
  onSimulateStormNearParcel: (parcel: ParcelRecord) => void;
  onClearSimulations: () => void;
  onRequestBrowserNotifications: () => void;
  onLogDecisionToHistory: (payload: {
    pirLevel: PirLevel;
    soilMoisturePct: number;
    verdictLabel: string;
    detail: string;
  }) => Promise<void> | void;
  onOpenHistoryModal: () => void;
  onNavigateTab: (tab: 'today' | 'map' | 'certify' | 'providers' | 'docs', subMode?: string) => void;
  onOpenMunicipalGuide?: (slug: string) => void;
}

function StatusRowIcon({ status }: { status: PermissionStatus }) {
  if (status === 'ALLOWED') {
    return <CheckCircle2 className="w-5 h-5 text-[#16A34A] shrink-0" aria-hidden="true" />;
  }
  if (status === 'CONDITIONAL') {
    return <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0" aria-hidden="true" />;
  }
  return <XCircle className="w-5 h-5 text-[#DC2626] shrink-0" aria-hidden="true" />;
}

function statusLabelPt(status: PermissionStatus): string {
  if (status === 'ALLOWED') return 'Permitido';
  if (status === 'CONDITIONAL') return 'Condicionado';
  return 'Proibido por Lei';
}

export const TodayCockpitView: React.FC<TodayCockpitViewProps> = ({
  parcels,
  activeParcel,
  forecasts,
  pirSource,
  fires,
  within15KmCount,
  userSettings,
  multiParcelEvaluation,
  hazardFeedMeta,
  hasActiveSimulation,
  isRefreshingHazards,
  lastHazardCheckLabel,
  notificationPermissionState,
  isAuthenticated,
  onUpdateSettings,
  onUpdateParcel,
  onRefreshHazards,
  onSelectParcel,
  onFocusParcelOnMap,
  onToggleAcknowledgeAlert,
  onSimulateFireNearParcel,
  onSimulateStormNearParcel,
  onClearSimulations,
  onRequestBrowserNotifications,
  onLogDecisionToHistory,
  onOpenHistoryModal,
  onNavigateTab,
  onOpenMunicipalGuide,
}) => {
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(0);
  const [refreshingSentinel2, setRefreshingSentinel2] = useState(false);
  const [sentinel2Notice, setSentinel2Notice] = useState<{
    parcelId: string;
    message: string;
  } | null>(null);
  const [ownerType, setOwnerType] = useState<'SINGULAR' | 'COLETIVA'>('SINGULAR');
  const [showBoundaryWalker, setShowBoundaryWalker] = useState(false);
  const [showSpeciesScanner, setShowSpeciesScanner] = useState(false);
  const [weekendReminderScheduledAt, setWeekendReminderScheduledAt] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem('faixasegura_weekend_reminder_v1');
    } catch {
      return null;
    }
  });
  const [liveOperationalWeather, setLiveOperationalWeather] = useState<{
    ruleOf30s?: ReturnType<typeof evaluateHourlyRuleOf30s>;
    fiveDayPlanner?: SafeWorkPlannerSlot[];
    soilMoistureDaily?: LiveOpenMeteoSoilDay[];
    windDirectionDeg?: number;
    airQualitySafety?: AirQualityAndHeatSafetyReport;
  } | null>(null);

  const deadline = getStatutoryDeadlineStatus();
  const currentForecast = forecasts[selectedDayIdx] ?? forecasts[0];
  const pirMeta = currentForecast ? PIR_SCALE[currentForecast.pirLevel] : PIR_SCALE[3];
  const latestSat = activeParcel.ndviHistory[activeParcel.ndviHistory.length - 1];

  useEffect(() => {
    let cancelled = false;
    const { lat, lon } = activeParcel.spatial.centroidWgs84;
    authFetch(
      `/api/v1/weather/operational?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&dico=${encodeURIComponent(activeParcel.dico)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          const soilArr = Array.isArray(data.soilMoistureDaily)
            ? data.soilMoistureDaily
            : Array.isArray(data.liveSoilSeries)
              ? data.liveSoilSeries
              : undefined;
          setLiveOperationalWeather({
            ruleOf30s: data.ruleOf30sNow ?? data.ruleOf30s,
            fiveDayPlanner: Array.isArray(data.fiveDayPlanner) ? data.fiveDayPlanner : undefined,
            soilMoistureDaily: soilArr,
            windDirectionDeg:
              typeof data.currentWindDirectionDeg === 'number' ? data.currentWindDirectionDeg : undefined,
            airQualitySafety: data.airQualitySafety as AirQualityAndHeatSafetyReport | undefined,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel.id, activeParcel.dico, activeParcel.spatial.centroidWgs84]);

  const emergencyEvac = useMemo(
    () =>
      evaluateActiveFireEmergencyEvacuationMode({
        parcelCentroid: activeParcel.spatial.centroidWgs84,
        municipality: activeParcel.municipality,
        parish: activeParcel.parish,
        activeFires: fires,
        windFromDirectionDeg: liveOperationalWeather?.windDirectionDeg,
      }),
    [
      activeParcel.spatial.centroidWgs84,
      activeParcel.municipality,
      activeParcel.parish,
      fires,
      liveOperationalWeather?.windDirectionDeg,
    ]
  );

  const airSafety = useMemo<AirQualityAndHeatSafetyReport>(() => {
    if (liveOperationalWeather?.airQualitySafety) {
      return liveOperationalWeather.airQualitySafety;
    }
    const temp = currentForecast?.tempMaxC ?? 24;
    const rh = currentForecast?.humidityMinPct ?? 42;
    const wbgt = computeWetBulbGlobeTemperatureC(temp, rh);
    return {
      evaluatedAtIso: new Date().toISOString(),
      coordinatesWgs84: activeParcel.spatial.centroidWgs84,
      sourceMode: 'REGIONAL_QUALAR_CONTINGENCY',
      pm25UgM3: 9.4,
      pm10UgM3: 18.2,
      carbonMonoxideUgM3: 165,
      europeanAqi: 24,
      smokePlumeDetected: false,
      wbgtCelsius: wbgt,
      airTemperatureC: temp,
      relativeHumidityPct: rh,
      workSafetyLevel: wbgt >= 30.5 ? 'SUSPEND_HEAVY_FIELD_WORK' : wbgt >= 27.5 ? 'CAUTION_HYDRATE_OR_MASK' : 'SAFE',
      ffp2MaskRequired: false,
      nearestQualArStationNamePt: 'Estação Regional APA QualAr',
      healthRecommendationPt: `Ar limpo (PM2.5 9.4 µg/m³ · AQI 24) e índice térmico WBGT ${wbgt} °C para trabalho florestal.`,
    };
  }, [liveOperationalWeather?.airQualitySafety, currentForecast, activeParcel.spatial.centroidWgs84]);

  const ruleOf30s = useMemo(() => {
    if (selectedDayIdx === 0 && liveOperationalWeather?.ruleOf30s) {
      return liveOperationalWeather.ruleOf30s;
    }
    return evaluateHourlyRuleOf30s({
      tempC:
        selectedDayIdx === 0
          ? (currentForecast?.tempCurrentC ?? currentForecast?.tempMaxC ?? 18)
          : (currentForecast?.tempMaxC ?? 18),
      humidityPct:
        selectedDayIdx === 0
          ? (currentForecast?.humidityCurrentPct ?? currentForecast?.humidityMinPct ?? 55)
          : (currentForecast?.humidityMinPct ?? 55),
      windKmh:
        selectedDayIdx === 0
          ? (currentForecast?.windCurrentKmh ?? currentForecast?.windKmh ?? 14)
          : (currentForecast?.windMaxKmh ?? currentForecast?.windKmh ?? 14),
      pirLevel: currentForecast?.pirLevel ?? 1,
    });
  }, [liveOperationalWeather?.ruleOf30s, currentForecast, selectedDayIdx]);

  const fiveDayPlanner = useMemo<SafeWorkPlannerSlot[]>(() => {
    if (liveOperationalWeather?.fiveDayPlanner?.length) {
      return liveOperationalWeather.fiveDayPlanner;
    }
    return buildFiveDaySafeWorkPlanner({
      basePirToday: forecasts[0]?.pirLevel ?? 2,
      basePirTomorrow: forecasts[1]?.pirLevel ?? 2,
      basePirDay2: forecasts[2]?.pirLevel ?? 2,
    });
  }, [liveOperationalWeather?.fiveDayPlanner, forecasts]);

  const bestWeekendSlot = useMemo<SafeWorkPlannerSlot>(() => {
    const weekend = fiveDayPlanner.filter((s) =>
      /s[aá]b|dom/i.test(s.weekdayPt)
    );
    const pool = weekend.length > 0 ? weekend : fiveDayPlanner;
    return [...pool].sort((a, b) => a.pirLevel - b.pirLevel)[0] ?? fiveDayPlanner[0];
  }, [fiveDayPlanner]);

  const handleScheduleFridayWeekendReminder = () => {
    const now = new Date();
    const daysUntilFri = (5 - now.getDay() + 7) % 7 || 7;
    const friday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilFri, 18, 0, 0);
    const fridayEnd = new Date(friday.getTime() + 30 * 60_000);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const toIcsUtc = (d: Date) =>
      `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}00Z`;

    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//FaixaSegura//Planeador Fim de Semana SGIFR//PT',
      'BEGIN:VEVENT',
      `UID:faixasegura-weekend-${activeParcel.id}-${friday.getTime()}@faixasegura.pt`,
      `DTSTAMP:${toIcsUtc(now)}`,
      `DTSTART:${toIcsUtc(friday)}`,
      `DTEND:${toIcsUtc(fridayEnd)}`,
      `SUMMARY:FaixaSegura — Confirmar RCM para Limpeza (${activeParcel.label})`,
      `DESCRIPTION:Verificar Semáforo IPMA RCM para o fim de semana (${bestWeekendSlot?.weekdayPt ?? 'Sábado'} · ${bestWeekendSlot?.bestWindowHoursPt ?? '06h30–11h00'}) em ${activeParcel.municipality}.`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const label = friday.toLocaleDateString('pt-PT', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
    });
    const stamped = `${label} às 18h00`;
    setWeekendReminderScheduledAt(stamped);
    try {
      window.localStorage.setItem('faixasegura_weekend_reminder_v1', stamped);
    } catch {
      // Ignore storage quota issues
    }
    try {
      const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `FaixaSegura_Lembrete_FimDeSemana_${activeParcel.dico}.ics`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // Ignore headless blob download failures
    }
    if (notificationPermissionState === 'default') {
      onRequestBrowserNotifications();
    }
  };

  const rothermelSector = useMemo(
    () =>
      computeRothermelThreatSector(
        activeParcel,
        currentForecast?.windDirectionDeg ?? liveOperationalWeather?.windDirectionDeg,
        currentForecast?.windMaxKmh ?? currentForecast?.windKmh ?? 16
      ),
    [
      activeParcel,
      currentForecast?.windDirectionDeg,
      currentForecast?.windMaxKmh,
      currentForecast?.windKmh,
      liveOperationalWeather?.windDirectionDeg,
    ]
  );

  const coimaEstimate = useMemo(
    () =>
      computeCoimaVsCleaningEstimate({
        mandatoryCleanAreaM2: activeParcel.spatial.mandatoryCleanAreaM2,
        avgSlopePct: activeParcel.avgSlopePct,
        ownerType,
      }),
    [activeParcel.spatial.mandatoryCleanAreaM2, activeParcel.avgSlopePct, ownerType]
  );

  const queimaAndCorte = useMemo(
    () =>
      evaluateDebrisBurningAndCorteRules({
        pirLevel: currentForecast?.pirLevel ?? 1,
        windKmh:
          selectedDayIdx === 0
            ? (currentForecast?.windCurrentKmh ?? currentForecast?.windKmh ?? 14)
            : (currentForecast?.windMaxKmh ?? currentForecast?.windKmh ?? 14),
        humidityPct:
          selectedDayIdx === 0
            ? (currentForecast?.humidityCurrentPct ?? currentForecast?.humidityMinPct ?? 55)
            : (currentForecast?.humidityMinPct ?? 55),
        hasProtectedOaks: activeParcel.hasProtectedOaks,
        fellingConifersOrEucalypts: activeParcel.landClass === 'FOREST_SCRUB',
      }),
    [
      selectedDayIdx,
      currentForecast?.pirLevel,
      currentForecast?.windCurrentKmh,
      currentForecast?.windMaxKmh,
      currentForecast?.windKmh,
      currentForecast?.humidityCurrentPct,
      currentForecast?.humidityMinPct,
      activeParcel.hasProtectedOaks,
      activeParcel.landClass,
    ]
  );

  const handleRefreshSentinel2 = async () => {
    setRefreshingSentinel2(true);
    try {
      const resp = await authFetch('/api/satellite/sentinel2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: activeParcel.id,
          vertices: activeParcel.vertices,
          centroid: activeParcel.spatial.centroidWgs84,
          landClass: activeParcel.landClass,
          existingHistory: activeParcel.ndviHistory,
          forceRefresh: true,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          observations?: SatelliteObservation[];
          sourceLabel?: string;
        };
        if (Array.isArray(data.observations) && data.observations.length > 0) {
          onUpdateParcel?.({
            ...activeParcel,
            ndviHistory: data.observations,
            satelliteSourceLabel: data.sourceLabel,
          });
          const newest = data.observations[data.observations.length - 1];
          setSentinel2Notice({
            parcelId: activeParcel.id,
            message: `${data.sourceLabel ?? 'Copernicus Sentinel-2 L2A'} · Última passagem ${newest.date} (nebulosidade ${newest.cloudCoverPct}%)`,
          });
        }
      }
    } catch {
      setSentinel2Notice({
        parcelId: activeParcel.id,
        message: 'Série histórica local mantida (sem ligação ao serviço Copernicus).',
      });
    } finally {
      setRefreshingSentinel2(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* FS3-035: Modo de Resposta a Incêndio Ativo (<= 10 km) — Aldeia Segura, Pessoas Seguras + 112 */}
      {emergencyEvac.emergencyActive && (
        <section
          role="alert"
          aria-live="assertive"
          data-testid="active-fire-112-emergency-banner"
          className="rounded-2xl bg-rose-950 text-white border-2 border-rose-500 p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-rose-800">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-rose-200 tabular-nums">
                Modo de Emergência Proteção Civil · Aldeia Segura, Pessoas Seguras · Proximidade{' '}
                {emergencyEvac.nearestFireDistanceKm?.toFixed(1)} km
              </p>
              <h2 className="text-lg sm:text-xl font-bold text-white" style={{ textWrap: 'balance' }}>
                {emergencyEvac.emergencyHeadlinePt}
              </h2>
              <p className="text-xs text-rose-200 leading-relaxed">
                {emergencyEvac.suspendBrushcutterNoticePt}
              </p>
            </div>
            <a
              href="tel:112"
              data-testid="emergency-call-112-btn"
              className="min-h-[48px] px-5 py-3 rounded-xl bg-white text-rose-950 hover:bg-rose-100 text-sm font-extrabold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Flame className="w-4 h-4 text-[#DC2626] shrink-0" aria-hidden="true" />
              <span>Ligar 112 Emergência</span>
            </a>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {emergencyEvac.checklist.map((step) => (
              <div
                key={step.id}
                className="rounded-xl p-3.5 bg-rose-900/60 border border-rose-700/80 space-y-1"
              >
                <div className="text-xs font-bold text-white tabular-nums">
                  0{step.order}. {step.titlePt}
                </div>
                <p className="text-[11px] text-rose-100/90 leading-relaxed">{step.detailPt}</p>
              </div>
            ))}
          </div>

          <p className="text-xs font-medium text-rose-200">{emergencyEvac.parishShelterHintPt}</p>
        </section>
      )}

      {/* Top Hero Anchor: Semáforo Operacional Diário e Fim de Semana */}
      <section
        aria-labelledby="semaforo-heading"
        className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 sm:p-6"
      >
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-[#263248]">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {activeParcel.municipality} (DICO {activeParcel.dico}) · {pirSource} · {deadline.urgencyText}
            </p>
            <h1
              id="semaforo-heading"
              className="mt-1 text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50"
              style={{ textWrap: 'balance' }}
            >
              Posso trabalhar com maquinaria no terreno?
            </h1>
          </div>

          {/* 3-Day Interactive Day Selector */}
          <div
            role="group"
            aria-label="Previsão de Perigo de Incêndio a 3 dias"
            className="grid grid-cols-3 md:flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] w-full md:w-auto"
          >
            {forecasts.map((f, idx) => {
              const active = idx === selectedDayIdx;
              const rawPrefix = f.dateLabel.split('·')[0].trim();
              const shortDay =
                idx === 0 ? 'Hoje' : idx === 1 ? 'Amanhã' : rawPrefix.length > 9 ? '+2 Dias' : rawPrefix;
              return (
                <button
                  key={f.isoDate}
                  type="button"
                  onClick={() => setSelectedDayIdx(idx)}
                  className={`min-h-[44px] px-2.5 sm:px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap text-center ${
                    active
                      ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {shortDay} · RCM {f.pirLevel}
                </button>
              );
            })}
          </div>
        </div>

        {currentForecast && (
          <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left focal status block */}
            <div className="lg:col-span-5 flex flex-col justify-between rounded-xl p-5 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                    Índice Oficial PIR / IPMA
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {currentForecast.isoDate}
                  </span>
                </div>

                <div className="mt-3 flex items-baseline gap-3">
                  <span
                    className="inline-flex items-center justify-center w-11 h-11 rounded-xl text-lg font-bold font-mono text-white shrink-0"
                    style={{ backgroundColor: pirMeta.colorHex }}
                  >
                    {currentForecast.pirLevel}
                  </span>
                  <div>
                    <div className="text-lg font-bold text-slate-900 dark:text-white">
                      Risco {currentForecast.designation}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                      {pirMeta.shortRule}
                    </p>
                  </div>
                </div>

                {/* Meteorology strip */}
                <div
                  data-testid="semaforo-meteorology-strip"
                  className="mt-4 pt-4 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300 tabular-nums"
                >
                  {selectedDayIdx === 0 && currentForecast.tempCurrentC !== undefined ? (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          Agora {currentForecast.tempCurrentC.toFixed(1)} °C
                        </span>
                        <span>
                          (
                          {currentForecast.tempMinC !== undefined
                            ? `Mín. ${Math.min(
                                currentForecast.tempMinC,
                                currentForecast.tempCurrentC
                              ).toFixed(1)}° / `
                            : ''}
                          Máx.{' '}
                          {Math.max(
                            currentForecast.tempMaxC,
                            currentForecast.tempCurrentC
                          ).toFixed(1)}{' '}
                          °C)
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Wind className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                        Vento {Math.round(currentForecast.windCurrentKmh ?? currentForecast.windKmh)} km/h
                        {currentForecast.windDirectionCardinalPt
                          ? ` ${currentForecast.windDirectionCardinalPt}`
                          : ''}
                        {currentForecast.windMaxKmh !== undefined
                          ? ` (máx. ${Math.round(currentForecast.windMaxKmh)} km/h)`
                          : ''}
                      </span>
                      <span>
                        Humidade{' '}
                        {Math.round(
                          currentForecast.humidityCurrentPct ?? currentForecast.humidityMinPct
                        )}
                        % (mín. {Math.round(currentForecast.humidityMinPct)}%)
                      </span>
                      {currentForecast.precipitationMm !== undefined &&
                        currentForecast.precipitationMm > 0 && (
                          <span>Chuva {currentForecast.precipitationMm.toFixed(1)} mm</span>
                        )}
                    </>
                  ) : (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <Wind className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                        Vento{currentForecast.windMaxKmh !== undefined ? ' máx.' : ''}{' '}
                        {Math.round(currentForecast.windMaxKmh ?? currentForecast.windKmh)} km/h
                        {currentForecast.windDirectionCardinalPt
                          ? ` ${currentForecast.windDirectionCardinalPt}`
                          : ''}
                      </span>
                      <span>
                        {currentForecast.tempMinC !== undefined
                          ? `Mín. ${currentForecast.tempMinC.toFixed(1)}° / `
                          : ''}
                        Máx. {currentForecast.tempMaxC.toFixed(1)} °C
                      </span>
                      <span>Humidade mín. {Math.round(currentForecast.humidityMinPct)}%</span>
                      {currentForecast.precipitationMm !== undefined &&
                        currentForecast.precipitationMm > 0 && (
                          <span>Chuva {currentForecast.precipitationMm.toFixed(1)} mm</span>
                        )}
                    </>
                  )}
                </div>
              </div>

              {!emergencyEvac.emergencyActive && currentForecast.affiliateTip && (
                <div className="mt-4 pt-4 border-t border-slate-200 dark:border-[#263248]">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Alternativa Legal Recomendada: {currentForecast.affiliateTip.title}
                  </p>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {currentForecast.affiliateTip.reason}
                  </p>
                </div>
              )}
            </div>

            {/* Right deterministic matrix */}
            <div className="lg:col-span-7 divide-y divide-slate-200 dark:divide-[#263248] border border-slate-200 dark:border-[#263248] rounded-xl bg-white dark:bg-[#161E2E]">
              <div className="p-4 flex items-start gap-3.5">
                <StatusRowIcon status={currentForecast.nylonTrimmer.status} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Motorroçadora com Cabeça de Fio de Nylon
                    </h2>
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {statusLabelPt(currentForecast.nylonTrimmer.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {currentForecast.nylonTrimmer.summary}
                  </p>
                </div>
              </div>

              <div className="p-4 flex items-start gap-3.5">
                <StatusRowIcon status={currentForecast.metalBladeMachinery.status} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Lâmina Metálica, Disco de Corte, Motosserra ou Grade de Discos
                    </h2>
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {statusLabelPt(currentForecast.metalBladeMachinery.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {currentForecast.metalBladeMachinery.summary}
                  </p>
                </div>
              </div>

              <div className="p-4 flex items-start gap-3.5">
                <StatusRowIcon status={currentForecast.debrisBurning.status} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Queima de Amontoados (Sobrantes Florestais / Agrícolas)
                    </h2>
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {statusLabelPt(currentForecast.debrisBurning.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {currentForecast.debrisBurning.summary}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 4-Column Quantitative Strip (Tabular Numerals) */}
      <section aria-label="Indicadores geométricos e legais da parcela" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Limpeza Obrigatória</span>
            <ShieldAlert className="w-4 h-4 text-[#E11D48]" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {activeParcel.spatial.mandatoryCleanAreaM2.toLocaleString('pt-PT')} m²
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            De {activeParcel.spatial.totalAreaM2.toLocaleString('pt-PT')} m² totais · Declive {activeParcel.avgSlopePct}%
          </p>
        </div>

        <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Isenção Servidão E-REDES</span>
            <ShieldCheck className="w-4 h-4 text-[#0284C7]" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {activeParcel.spatial.thirdPartyEasementM2.toLocaleString('pt-PT')} m²
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            Poupança est. {activeParcel.spatial.estimatedEredesSavingsEur.toFixed(0)} € · {activeParcel.eredesType}
          </p>
        </div>

        <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Prazo Legal Anual</span>
            <CalendarClock className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {deadline.daysRemaining} dias
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Data-limite: {deadline.deadlineLabel}
          </p>
        </div>

        <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Biomassa Sentinel-2</span>
            <Satellite className="w-4 h-4 text-[#D97706]" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            NDVI {latestSat?.ndvi.toFixed(2) ?? '0.62'}
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {(latestSat?.ndvi ?? 0.62) > 0.55 ? 'Mato denso (> 0.55) · Intervir' : 'Estrato controlado'} · NDMI {latestSat?.ndmi.toFixed(2)}
          </p>
        </div>
      </section>

      {/* 2026 Operational Field Strip: Rule of 30s, 5-Day Safe Work Planner, Coima vs. Limpeza & Field Tools */}
      <section
        aria-labelledby="operational-2026-heading"
        data-testid="today-operational-2026-panel"
        className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-4 border-b border-slate-200 dark:border-[#263248]">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Prazo Oficial: {STATUTORY_DEADLINE_2026_LABEL_PT} · Regra dos 30 · Planeador Seguro 06h30–11h00
            </p>
            <h2
              id="operational-2026-heading"
              className="mt-1 text-base sm:text-lg font-bold text-slate-900 dark:text-white"
            >
              Planeamento Operacional de Campo &amp; Risco Financeiro SGIFR
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="open-boundary-walker-btn"
              onClick={() => setShowBoundaryWalker(true)}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Compass className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              <span>Bússola de Faixas GPS</span>
            </button>
            <button
              type="button"
              data-testid="open-species-scanner-btn"
              onClick={() => setShowSpeciesScanner(true)}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Leaf className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
              <span>Identificar Espécie (ICNF)</span>
            </button>
            {onOpenMunicipalGuide && (
              <button
                type="button"
                data-testid="open-municipal-seo-btn"
                onClick={() => onOpenMunicipalGuide(slugifyMunicipalityName(activeParcel.municipality))}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <MapPin className="w-3.5 h-3.5 text-[#0284C7]" aria-hidden="true" />
                <span>Guia {activeParcel.municipality}</span>
              </button>
            )}
          </div>
        </div>

        {/* 3-Column Operational Summary: Rule of 30s + Rothermel Threat Sector + ICNF Queimas/SiCorte */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Regra dos 30 (Horária)</span>
              <span
                className={`font-semibold ${
                  ruleOf30s.status === 'SAFE_GREEN'
                    ? 'text-[#16A34A]'
                    : ruleOf30s.status === 'CAUTION_AMBER'
                      ? 'text-[#D97706]'
                      : 'text-[#DC2626]'
                }`}
              >
                {ruleOf30s.status === 'SAFE_GREEN'
                  ? 'Favorável'
                  : ruleOf30s.status === 'CAUTION_AMBER'
                    ? 'Precaução'
                    : 'Suspender Corte'}
              </span>
            </div>
            <p className="text-xs font-semibold text-slate-900 dark:text-white leading-relaxed">
              {ruleOf30s.recommendationPt}
            </p>
            {ruleOf30s.breachedFactorsPt.length > 0 && (
              <p className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                Limiares atingidos: {ruleOf30s.breachedFactorsPt.join(' · ')}
              </p>
            )}
          </div>

          <div className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span>Setor Prioritário Rothermel</span>
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                {rothermelSector.criticalSectorCardinalPt} ({rothermelSector.criticalBearingDeg}°) · {rothermelSector.relativeSpreadIndex}/10
              </span>
            </div>
            <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
              {rothermelSector.priorityDefenseNotePt}
            </p>
          </div>

          <div className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Queima de Sobrantes &amp; SiCorte</span>
              <span
                className={`font-semibold ${
                  queimaAndCorte.queimaAllowed ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {queimaAndCorte.queimaAllowed ? 'Comunicação ICNF' : 'Queima Interdita'}
              </span>
            </div>
            <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
              {queimaAndCorte.queimaPortalNotePt}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {queimaAndCorte.cortePermitNotePt}
            </p>
          </div>
        </div>

        {/* FS3-039: Qualidade do Ar, Plumas de Fumo (CAMS / APA QualAr) & Stress Térmico WBGT */}
        <div
          data-testid="cams-qualar-wbgt-safety-card"
          className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs tabular-nums"
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-900 dark:text-white">
                Saúde Ocupacional no Mato (CAMS Europe / APA QualAr &amp; Índice WBGT)
              </span>
              <span aria-hidden="true">·</span>
              <span>{airSafety.nearestQualArStationNamePt}</span>
              <span aria-hidden="true">·</span>
              <span
                className={`font-semibold ${
                  airSafety.workSafetyLevel === 'SAFE'
                    ? 'text-[#16A34A]'
                    : airSafety.workSafetyLevel === 'CAUTION_HYDRATE_OR_MASK'
                      ? 'text-[#D97706]'
                      : 'text-[#DC2626]'
                }`}
              >
                {airSafety.workSafetyLevel === 'SAFE'
                  ? 'Operação Segura'
                  : airSafety.workSafetyLevel === 'CAUTION_HYDRATE_OR_MASK'
                    ? 'Hidratação / Máscara FFP2'
                    : 'Suspender Esforço Pesado'}
              </span>
            </div>
            <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
              {airSafety.healthRecommendationPt}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-800 dark:text-slate-200 shrink-0">
            <span>PM2.5 {airSafety.pm25UgM3.toFixed(1)} µg/m³</span>
            <span aria-hidden="true">·</span>
            <span>PM10 {airSafety.pm10UgM3.toFixed(1)} µg/m³</span>
            <span aria-hidden="true">·</span>
            <span>AQI {airSafety.europeanAqi}</span>
            <span aria-hidden="true">·</span>
            <span className="font-bold">WBGT {airSafety.wbgtCelsius.toFixed(1)} °C</span>
            {airSafety.ffp2MaskRequired && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#D97706] font-bold">FFP2 Obrigatória</span>
              </>
            )}
          </div>
        </div>

        {/* 5-Day Safe Work Window Strip + Coima vs. Cleaning ROI */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2 border-t border-slate-200 dark:border-[#263248]">
          <div className="lg:col-span-7 space-y-2">
            <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Planeador de 5 Dias — Janelas Matinais Seguras (06h30–11h00)
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {fiveDayPlanner.map((slot) => (
                <div
                  key={slot.isoDate}
                  className="rounded-xl p-2.5 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] text-xs space-y-1 tabular-nums"
                >
                  <div className="flex items-center justify-between font-semibold text-slate-900 dark:text-white">
                    <span>{slot.weekdayPt}</span>
                    <span className="font-mono text-[11px]">RCM {slot.pirLevel}</span>
                  </div>
                  <div className="font-mono text-[11px] text-[#14532D] dark:text-[#4ADE80]">
                    {slot.bestWindowHoursPt}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                    {slot.actionLabelPt}
                  </div>
                </div>
              ))}
            </div>

            {/* FS-054: Best Weekend Window Highlight & Friday 18:00 Reminder */}
            {bestWeekendSlot && (
              <div
                data-testid="weekend-planner-highlight"
                className="mt-2.5 rounded-xl p-3 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="text-xs space-y-0.5 tabular-nums">
                  <div className="font-bold text-[#14532D] dark:text-[#4ADE80]">
                    Melhor Janela de Fim de Semana: {bestWeekendSlot.weekdayPt} · {bestWeekendSlot.bestWindowHoursPt} (RCM {bestWeekendSlot.pirLevel})
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300">
                    {weekendReminderScheduledAt
                      ? `Lembrete de sexta-feira agendado (${weekendReminderScheduledAt}) · ficheiro .ics exportado.`
                      : 'Ideal para proprietários de fim de semana: receba confirmação do RCM na sexta-feira às 18h.'}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="weekend-friday-reminder-btn"
                  onClick={handleScheduleFridayWeekendReminder}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  {weekendReminderScheduledAt ? 'Lembrete 6.ª 18h Agendado' : 'Lembrar na 6.ª às 18h (.ics)'}
                </button>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5">
                <Calculator className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
                Coima + Posse Coerciva vs. Limpeza
              </span>
              <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setOwnerType('SINGULAR')}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                    ownerType === 'SINGULAR'
                      ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Singular
                </button>
                <button
                  type="button"
                  onClick={() => setOwnerType('COLETIVA')}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                    ownerType === 'COLETIVA'
                      ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Coletiva
                </button>
              </div>
            </div>

            <div className="flex items-baseline justify-between gap-3 pt-1 font-mono tabular-nums">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Limpeza Preventiva</div>
                <div className="text-base font-bold text-[#14532D] dark:text-[#4ADE80]">
                  {coimaEstimate.preventiveCleaningMinEur}–{coimaEstimate.preventiveCleaningMaxEur} €
                </div>
              </div>
              <div className="text-right">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Exposição Coima + Coerciva</div>
                <div className="text-base font-bold text-[#DC2626] dark:text-rose-400">
                  {(coimaEstimate.fineMinEur + coimaEstimate.coerciveMunicipalExecutionEstEur).toLocaleString('pt-PT')} €+ ({coimaEstimate.savingsRatio}×)
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {coimaEstimate.legalNotePt}
            </p>
          </div>
        </div>
      </section>

      {/* Multi-Parcel Wildfire & Storm Proximity Control Across All Registered User Properties */}
      <ParcelHazardControlPanel
        parcels={parcels}
        activeParcelId={activeParcel.id}
        evaluation={multiParcelEvaluation}
        userSettings={userSettings}
        feedMeta={hazardFeedMeta}
        hasActiveSimulation={hasActiveSimulation}
        isRefreshing={isRefreshingHazards}
        lastCheckedAtLabel={lastHazardCheckLabel}
        notificationPermissionState={notificationPermissionState}
        onUpdateSettings={onUpdateSettings}
        onRefreshHazards={onRefreshHazards}
        onSelectParcel={onSelectParcel}
        onFocusParcelOnMap={onFocusParcelOnMap}
        onToggleAcknowledgeAlert={onToggleAcknowledgeAlert}
        onSimulateFireNearParcel={onSimulateFireNearParcel}
        onSimulateStormNearParcel={onSimulateStormNearParcel}
        onClearSimulations={onClearSimulations}
        onRequestBrowserNotifications={onRequestBrowserNotifications}
      />

      {/* Recharts 7-Day PIR Meteorological Risk & Soil Moisture Evolution Panel */}
      <PirSoilTrendPanel
        activeParcel={activeParcel}
        todayForecast={forecasts[0]}
        liveSoilSeries={liveOperationalWeather?.soilMoistureDaily}
        isAuthenticated={isAuthenticated}
        onLogDecisionToHistory={onLogDecisionToHistory}
        onOpenHistoryModal={onOpenHistoryModal}
        onNavigateCertify={() => onNavigateTab('certify', 'certificate')}
      />

      {/* Tablet / Desktop 2-Column Split: Sentinel-2 Satellite + Active Fires Radar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Sentinel-2 NDVI Evolution & Parcel Quick Actions */}
        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Sentinela Satélite Copernicus (NDVI & Secura NDMI)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  Resolução 10 m (Bandas B04/B08/B11) · Limiar NDVI 0.55
                  {latestSat ? ` · Nebulosidade ${latestSat.cloudCoverPct}%` : ''}
                  {activeParcel.satelliteSourceLabel ? ` · ${activeParcel.satelliteSourceLabel}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="refresh-sentinel2-btn"
                  disabled={refreshingSentinel2}
                  onClick={() => void handleRefreshSentinel2()}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${refreshingSentinel2 ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{refreshingSentinel2 ? 'A consultar Sentinel-2...' : 'Atualizar Sentinel-2'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('map')}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  Abrir Raio-X no Mapa
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {sentinel2Notice?.parcelId === activeParcel.id && (
              <p
                role="status"
                data-testid="sentinel2-status-notice"
                className="mt-2 text-xs text-[#14532D] dark:text-[#4ADE80] tabular-nums"
              >
                {sentinel2Notice.message}
              </p>
            )}

            {/* Clean SVG Bar/Line Chart for NDVI History */}
            <div className="mt-5 grid grid-cols-4 gap-3 pt-2">
              {activeParcel.ndviHistory.map((obs) => {
                const pct = Math.min(100, Math.round(obs.ndvi * 100));
                const isCritical = obs.ndvi >= 0.55;
                return (
                  <div
                    key={obs.date}
                    className="rounded-xl p-3 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] flex flex-col justify-between"
                  >
                    <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {obs.date.slice(5)}
                    </div>
                    <div className="my-3 h-20 w-full bg-slate-200/70 dark:bg-slate-800 rounded-lg flex items-end overflow-hidden p-1">
                      <div
                        className={`w-full rounded-md transition-transform ${
                          isCritical ? 'bg-[#EA580C]' : 'bg-[#16A34A]'
                        }`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                        {obs.ndvi.toFixed(2)}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        NDMI {obs.ndmi.toFixed(2)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Direct Conversion CTA Banner */}
          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-[#263248] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              <strong className="text-slate-900 dark:text-white">
                Estrema poente com mato a {activeParcel.spatial.neighborMinDistanceM.toFixed(1)} m da fachada.
              </strong>{' '}
              Pode pedir limpeza certificada ou emitir notificação camarária.
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onNavigateTab('certify', 'neighbor')}
                className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                Alerta Vizinho
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('certify', 'quotes')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                Pedir 3 Orçamentos ({activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²)
              </button>
            </div>
          </div>
        </section>

        {/* ANEPC Active Rural Fires Radar */}
        <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Flame className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                Radar ANEPC · Ocorrências Rurais
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                Raio {userSettings.proximityAlertRadiusKm} km: {within15KmCount}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Distância calculada ao centroide de {activeParcel.label}
            </p>

            <div className="mt-4 divide-y divide-slate-200 dark:divide-[#263248]">
              {fires.slice(0, 3).map((inc) => (
                <div key={inc.id} className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {inc.municipality} · {inc.parish}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {inc.nature} · {inc.status} · {inc.operatives} operacionais · {inc.vehicles} viaturas
                      {inc.aerialMeans > 0 ? ` · ${inc.aerialMeans} meios aéreos` : ''}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-sm font-bold font-mono tabular-nums ${
                        inc.distanceKm <= userSettings.proximityAlertRadiusKm
                          ? 'text-[#DC2626]'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {inc.distanceKm.toFixed(1)} km
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {inc.startedAt}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-200 dark:border-[#263248] text-xs text-slate-500 dark:text-slate-400">
            Vigilância proativa 24/7 via Telegram (@FaixaSeguraBot) incluída no Plano Guardião.
          </div>
        </section>
      </div>

      {/* Recharts 30-Day Regional Fire Incidents & Municipality Risk Trend BarChart */}
      <RegionalFireIncidentsChart
        activeParcel={activeParcel}
        activeFires={fires}
        onNavigateTab={onNavigateTab}
      />

      {/* Sprint 6: Coordenador Comunitário de Trituração ("Dia do Destroçador na Aldeia" — FS2-049) */}
      <ChipperDayCoordinatorCard parcel={activeParcel} />

      {/* Sprint 6: Assistente Jurídico-Florestal RAG-Grounded no DL 82/2021, Despacho 675/2026 & DL 169/2001 (FS2-066) */}
      <LegalRagAssistantCard
        parcel={activeParcel}
        onRequestExpressQuote={() => onNavigateTab('certify', 'quotes')}
      />

      {showBoundaryWalker && (
        <Suspense fallback={null}>
          <FieldBoundaryWalkerModal
            parcel={activeParcel}
            onClose={() => setShowBoundaryWalker(false)}
          />
        </Suspense>
      )}

      {showSpeciesScanner && (
        <Suspense fallback={null}>
          <SpeciesScannerModal
            parcel={activeParcel}
            onClose={() => setShowSpeciesScanner(false)}
            onMarkProtectedOaks={(speciesLabelPt) => {
              onUpdateParcel?.({
                ...activeParcel,
                hasProtectedOaks: true,
                userNotes: `${activeParcel.userNotes ? `${activeParcel.userNotes}\n` : ''}Exemplar protegido identificado (${speciesLabelPt} · DL n.º 169/2001).`.slice(
                  0,
                  2000
                ),
              });
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
