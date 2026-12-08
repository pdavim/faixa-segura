import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveFireIncident,
  DailyPirForecast,
  LatLon,
  MunicipalityInfo,
  ParcelRecord,
  UserAppSettings,
} from '../types/domain.ts';
import {
  computeSeasonalRegionalMeteoFallback,
  evaluateOperationalSemaphore,
  formatLisbonDayPt,
} from '../lib/pirRules.ts';
import { buildSevenDayPirSoilSeries } from '../lib/pirTrendEngine.ts';
import { haversineDistanceKm } from '../lib/spatialEngine.ts';
import { findMunicipalityByDico } from '../data/municipalityCatalogLite.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import {
  buildSimulatedFireNearParcel,
  buildSimulatedStormNearParcel,
  evaluateMultiParcelHazards,
  loadAcknowledgedHazardAlertIds,
  loadSimulatedFieldHazards,
  saveSimulatedFieldHazards,
  toggleAcknowledgeHazardAlertId,
  type SimulatedFieldHazardsState,
} from '../lib/parcelHazardMonitor.ts';
import { useRealtimeHazards } from './useRealtimeHazards.ts';

export function buildInitialForecasts(
  dico: string,
  extraMunicipalities?: MunicipalityInfo[],
  coords?: LatLon,
  referenceDate: Date = new Date()
): DailyPirForecast[] {
  const muni = findMunicipalityByDico(dico, extraMunicipalities);
  const lat = coords?.lat ?? muni.defaultCenter.lat;
  const d0 = formatLisbonDayPt(0, referenceDate);
  const d1 = formatLisbonDayPt(1, referenceDate);
  const d2 = formatLisbonDayPt(2, referenceDate);

  const fb0 = computeSeasonalRegionalMeteoFallback({
    month1to12: d0.month1to12,
    lat,
    catalogSummerPir: muni.basePirToday,
    dayOffset: 0,
  });
  const fb1 = computeSeasonalRegionalMeteoFallback({
    month1to12: d1.month1to12,
    lat,
    catalogSummerPir: muni.basePirTomorrow,
    dayOffset: 1,
  });
  const fb2 = computeSeasonalRegionalMeteoFallback({
    month1to12: d2.month1to12,
    lat,
    catalogSummerPir: muni.basePirDay2,
    dayOffset: 2,
  });

  return [
    evaluateOperationalSemaphore({
      dateLabel: d0.label,
      isoDate: d0.isoDate,
      pirLevel: fb0.pirLevel,
      tempMaxC: fb0.tempMaxC,
      tempMinC: fb0.tempMinC,
      humidityMinPct: fb0.humidityMinPct,
      windKmh: fb0.windKmh,
    }),
    evaluateOperationalSemaphore({
      dateLabel: d1.label,
      isoDate: d1.isoDate,
      pirLevel: fb1.pirLevel,
      tempMaxC: fb1.tempMaxC,
      tempMinC: fb1.tempMinC,
      humidityMinPct: fb1.humidityMinPct,
      windKmh: fb1.windKmh,
    }),
    evaluateOperationalSemaphore({
      dateLabel: d2.label,
      isoDate: d2.isoDate,
      pirLevel: fb2.pirLevel,
      tempMaxC: fb2.tempMaxC,
      tempMinC: fb2.tempMinC,
      humidityMinPct: fb2.humidityMinPct,
      windKmh: fb2.windKmh,
    }),
  ];
}

export function useParcelHazardsAndPush(params: {
  isOnline: boolean;
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  municipalities: MunicipalityInfo[];
  userSettings: UserAppSettings;
  onUpdateUserSettings: (nextSettings: UserAppSettings) => void;
}) {
  const { isOnline, parcels, activeParcel, municipalities, userSettings, onUpdateUserSettings } =
    params;

  const [forecasts, setForecasts] = useState<DailyPirForecast[]>(() =>
    buildInitialForecasts(activeParcel.dico, municipalities, activeParcel.spatial.centroidWgs84)
  );
  const [pirSource, setPirSource] = useState<string>('IPMA RCM');
  const {
    rawFires,
    rawStorms,
    feedMeta: hazardFeedMeta,
    isRefreshing: isRefreshingHazards,
    lastCheckedAtLabel: lastHazardCheckLabel,
    forceRefresh: refreshActiveHazardsFeed,
  } = useRealtimeHazards({
    isOnline,
    referenceCoord: activeParcel.spatial.centroidWgs84,
  });

  const [simulatedHazards, setSimulatedHazards] = useState<SimulatedFieldHazardsState>(() =>
    loadSimulatedFieldHazards()
  );
  const [acknowledgedAlertIds, setAcknowledgedAlertIds] = useState<string[]>(() =>
    loadAcknowledgedHazardAlertIds()
  );
  const [notificationPermissionState, setNotificationPermissionState] = useState<
    'unsupported' | 'default' | 'granted' | 'denied'
  >(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      return 'unsupported';
    }
    return Notification.permission;
  });
  const notifiedAlertIdsRef = useRef<Set<string>>(new Set());

  const combinedFires = useMemo(
    () => [...simulatedHazards.fires, ...rawFires],
    [simulatedHazards.fires, rawFires]
  );
  const combinedStorms = useMemo(
    () => [...simulatedHazards.storms, ...rawStorms],
    [simulatedHazards.storms, rawStorms]
  );

  const fires = useMemo<ActiveFireIncident[]>(() => {
    const centroid = activeParcel.spatial.centroidWgs84;
    return combinedFires
      .map((f) => ({
        ...f,
        distanceKm: haversineDistanceKm(centroid, { lat: f.lat, lon: f.lon }),
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [combinedFires, activeParcel.spatial.centroidWgs84]);

  const within15KmCount = useMemo(
    () => fires.filter((f) => f.distanceKm <= userSettings.proximityAlertRadiusKm).length,
    [fires, userSettings.proximityAlertRadiusKm]
  );

  const multiParcelEvaluation = useMemo(
    () =>
      evaluateMultiParcelHazards({
        parcels,
        fires: combinedFires,
        storms: combinedStorms,
        settings: userSettings,
        acknowledgedAlertIds,
      }),
    [parcels, combinedFires, combinedStorms, userSettings, acknowledgedAlertIds]
  );

  const hasActiveSimulation =
    simulatedHazards.fires.length > 0 || simulatedHazards.storms.length > 0;

  const currentSoilMoisturePct = buildSevenDayPirSoilSeries(
    activeParcel,
    forecasts[0]
  ).currentSoilMoisturePct;

  useEffect(() => {
    let cancelled = false;
    const { lat, lon } = activeParcel.spatial.centroidWgs84;
    setForecasts(
      buildInitialForecasts(activeParcel.dico, municipalities, activeParcel.spatial.centroidWgs84)
    );
    if (!isOnline) return;
    authFetch(
      `/api/pir/${encodeURIComponent(activeParcel.dico)}?lat=${encodeURIComponent(lat.toFixed(4))}&lon=${encodeURIComponent(lon.toFixed(4))}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.forecasts?.length) {
          setForecasts(data.forecasts);
          setPirSource(data.source || 'IPMA RCM');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    activeParcel.id,
    activeParcel.dico,
    activeParcel.spatial.centroidWgs84,
    isOnline,
    municipalities,
  ]);

  useEffect(() => {
    if (
      !userSettings.browserNotificationsEnabled ||
      typeof window === 'undefined' ||
      typeof Notification === 'undefined' ||
      Notification.permission !== 'granted'
    ) {
      return;
    }
    for (const alert of multiParcelEvaluation.unacknowledgedAlerts) {
      if (alert.urgency !== 'CRITICAL' || notifiedAlertIdsRef.current.has(alert.alertId)) continue;
      notifiedAlertIdsRef.current.add(alert.alertId);
      try {
        new Notification(
          `FaixaSegura: ${alert.category === 'FIRE' ? 'Incêndio' : 'Tempestade'} perto de ${alert.parcelLabel}`,
          {
            body: `${alert.hazardTitle} a ${alert.centerDistanceKm.toFixed(1)} km (${alert.cardinalPt}) do terreno em ${alert.parcelMunicipality}.`,
          }
        );
      } catch {
        // Ignore restricted notification context
      }
    }
  }, [multiParcelEvaluation.unacknowledgedAlerts, userSettings.browserNotificationsEnabled]);

  const handleToggleAcknowledgeAlert = useCallback((alertId: string) => {
    setAcknowledgedAlertIds((prev) => toggleAcknowledgeHazardAlertId(prev, alertId));
  }, []);

  const handleSimulateFireNearParcel = useCallback((targetParcel: ParcelRecord) => {
    const simFire = buildSimulatedFireNearParcel(targetParcel);
    setSimulatedHazards((prev) =>
      saveSimulatedFieldHazards({
        fires: [simFire, ...prev.fires.filter((f) => f.id !== simFire.id)],
        storms: prev.storms,
      })
    );
    setAcknowledgedAlertIds((prev) =>
      prev.filter((id) => id !== `alert:fire:${targetParcel.id}:${simFire.id}`)
    );
  }, []);

  const handleSimulateStormNearParcel = useCallback((targetParcel: ParcelRecord) => {
    const simStorm = buildSimulatedStormNearParcel(targetParcel);
    setSimulatedHazards((prev) =>
      saveSimulatedFieldHazards({
        fires: prev.fires,
        storms: [simStorm, ...prev.storms.filter((s) => s.id !== simStorm.id)],
      })
    );
    setAcknowledgedAlertIds((prev) =>
      prev.filter((id) => id !== `alert:storm:${targetParcel.id}:${simStorm.id}`)
    );
  }, []);

  const handleClearSimulations = useCallback(() => {
    setSimulatedHazards(saveSimulatedFieldHazards({ fires: [], storms: [] }));
  }, []);

  const subscribeBrowserWebPush = useCallback(async () => {
    if (
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      return;
    }
    try {
      const keyRes = await authFetch('/api/notifications/webpush/vapid-public-key');
      if (!keyRes.ok) return;
      const keyJson = (await keyRes.json()) as { publicKey?: string };
      const vapidPublicKey = keyJson.publicKey?.trim();
      if (!vapidPublicKey) return;
      const padding = '='.repeat((4 - (vapidPublicKey.length % 4)) % 4);
      const base64 = (vapidPublicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
      const rawData = window.atob(base64);
      const applicationServerKey = new Uint8Array(rawData.length);
      for (let i = 0; i < rawData.length; i++) applicationServerKey[i] = rawData.charCodeAt(i);
      const registration = await navigator.serviceWorker.ready;
      const existingSub = await registration.pushManager.getSubscription();
      const sub =
        existingSub ??
        (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }));
      await authFetch('/api/notifications/webpush/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
    } catch {
      // Non-blocking fallback
    }
  }, []);

  const handleRequestBrowserNotifications = useCallback(async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      setNotificationPermissionState('unsupported');
      return;
    }
    if (Notification.permission === 'granted') {
      setNotificationPermissionState('granted');
      const nextEnabled = !userSettings.browserNotificationsEnabled;
      onUpdateUserSettings({ ...userSettings, browserNotificationsEnabled: nextEnabled });
      if (nextEnabled) void subscribeBrowserWebPush();
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setNotificationPermissionState(result);
      if (result === 'granted') {
        onUpdateUserSettings({ ...userSettings, browserNotificationsEnabled: true });
        void subscribeBrowserWebPush();
      }
    } catch {
      // Ignore permission dialog restrictions
    }
  }, [userSettings, onUpdateUserSettings, subscribeBrowserWebPush]);

  return {
    forecasts,
    pirSource,
    fires,
    combinedStorms,
    within15KmCount,
    multiParcelEvaluation,
    hazardFeedMeta,
    hasActiveSimulation,
    isRefreshingHazards,
    lastHazardCheckLabel,
    notificationPermissionState,
    currentSoilMoisturePct,
    refreshActiveHazardsFeed,
    handleToggleAcknowledgeAlert,
    handleSimulateFireNearParcel,
    handleSimulateStormNearParcel,
    handleClearSimulations,
    handleRequestBrowserNotifications,
  };
}
