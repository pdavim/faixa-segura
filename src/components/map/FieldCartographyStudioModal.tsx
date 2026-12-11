import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Compass,
  Crosshair,
  Download,
  Layers,
  Lock,
  MapPin,
  Mountain,
  Plus,
  Smartphone,
  X,
} from 'lucide-react';
import type {
  EasementCategory,
  ExemptFeatureCategory,
  LatLon,
  ParcelRecord,
  RoofMaterialType,
} from '../../types/domain.ts';
import {
  CONTINENTAL_PORTUGAL_MAGNETIC_DECLINATION_DEG,
  normalizeCompassHeadingWithDeclination,
  smoothGpsFixWeightedByAccuracy,
  type WeightedGpsFix,
} from '../FieldBoundaryWalkerModal.tsx';
import { useOnlineStatus, usePWAInstall } from '../../hooks/usePWAInstall.ts';
import { isSandboxDemoModeRequested } from '../../lib/appShellMode.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';
import {
  PARCEL_PRIVACY_BUFFER_M,
  applyFieldSurveySessionToParcel,
  buildFieldStoppingPoints,
  computeBearingTrueNorth3763,
  computeClinometerSlopeAndElevation,
  computeSurveyElevationProfile,
  computeWaypointGuidance3763,
  detectBrowserFieldCartographyEnvironment,
  deviceOrientationBetaToCameraPitchDeg,
  estimateBaselineVertexElevationM,
  evaluateFieldCartographyAccess,
  evaluateParcelPrivacyGeofence3763,
  listSelectableParcelElements,
  type FieldElementKind,
  type SurveyStoppingPoint,
  type SurveyTargetMode,
} from '../../lib/fieldCartographyEngine.ts';
import {
  captureReticleStampedFieldFrame,
  deleteFieldSurveyPhoto,
  listFieldSurveyPhotosForParcel,
  saveFieldSurveyPhoto,
  type FieldSurveyPhotoRecord,
} from '../../lib/fieldSurveyPhotoVault.ts';
import { offsetLatLonByMeters } from '../../lib/solarPosition.ts';
import { wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';
import {
  FieldCameraClinometerViewport,
  FieldElevationAndPhotosPanel,
  FieldTacticalStoppingMapSvg,
} from './FieldCartographyCameraAndMapHud.tsx';

interface FieldCartographyStudioModalProps {
  parcel: ParcelRecord;
  onCommitSurvey: (updatedParcel: ParcelRecord, summaryPt: string) => void;
  onClose: () => void;
}

type StudioViewTab = 'CAMERA' | 'MAP' | 'PROFILE';

type OrientationEventWithWebkit = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
};

type DeviceOrientationConstructorWithPermission = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
};

const NEW_ELEMENT_KIND_LABELS: Record<FieldElementKind, string> = {
  OWN_BUILDING: 'Casa / Anexo Próprio (Faixas 0–2–10–50 m)',
  POOL_WATER: 'Piscina / Tanque de Água (Superfície Isenta)',
  EASEMENT_LINE: 'Caminho / Linha de Servidão',
  EXEMPT_ZONE: 'Zona Agrícola Regada / Galeria Ripícola',
  TIMBER_DEPOT: 'Depósito de Lenha / Madeira (Faixa 10 m)',
  PARCEL_BOUNDARY: 'Redesenhar Estrema Completa do Terreno',
};

export const FieldCartographyStudioModal: React.FC<FieldCartographyStudioModalProps> = ({
  parcel,
  onCommitSurvey,
  onClose,
}) => {
  const isOnline = useOnlineStatus();
  const { isInstalled, isInstallable, isIOS, install } = usePWAInstall();

  const isDemoSession = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const sp = new URLSearchParams(window.location.search);
    return (
      isSandboxDemoModeRequested(window.location.search) ||
      sp.get('demo') === '1' ||
      sp.get('sandbox') === 'demo'
    );
  }, []);

  const access = useMemo(() => {
    const env = detectBrowserFieldCartographyEnvironment(isDemoSession);
    if (isInstalled) {
      env.isStandaloneDisplayMode = true;
    }
    return evaluateFieldCartographyAccess(env);
  }, [isDemoSession, isInstalled]);

  const [simulatorEnabled, setSimulatorEnabled] = useState<boolean>(false);
  const studioUnlocked = access.unlockedDirectly || simulatorEnabled;

  const selectableElements = useMemo(() => listSelectableParcelElements(parcel), [parcel]);

  const [targetMode, setTargetMode] = useState<SurveyTargetMode>('PARCEL_BOUNDARY');
  const [selectedElementId, setSelectedElementId] = useState<string>(
    () => selectableElements[0]?.id ?? ''
  );
  const [newElementKind, setNewElementKind] = useState<FieldElementKind>('OWN_BUILDING');
  const [newElementLabel, setNewElementLabel] = useState<string>('');
  const [newRoofMaterial, setNewRoofMaterial] = useState<RoofMaterialType>('TERRACOTTA_TILE');
  const [newEasementCat, setNewEasementCat] = useState<EasementCategory>('PUBLIC_ROAD');
  const [newExemptCat, setNewExemptCat] = useState<ExemptFeatureCategory>('IRRIGATED_AGRICULTURE');

  const [stoppingPoints, setStoppingPoints] = useState<SurveyStoppingPoint[]>(() =>
    buildFieldStoppingPoints({
      parcel,
      targetMode: 'PARCEL_BOUNDARY',
    })
  );
  const [activeStopIndex, setActiveStopIndex] = useState<number>(0);
  const [activeViewTab, setActiveViewTab] = useState<StudioViewTab>('CAMERA');

  const [liveParcelElevationMeta, setLiveParcelElevationMeta] = useState<
    ParcelRecord['elevationMeta'] | undefined
  >(parcel.elevationMeta);

  // Live GPS, Compass, Clinometer & Rear Camera state
  const [positionWgs84, setPositionWgs84] = useState<LatLon>(
    () => parcel.vertices[0] ?? parcel.spatial.centroidWgs84
  );
  const [gpsAccuracyM, setGpsAccuracyM] = useState<number>(3.4);
  const [gpsAltitudeM, setGpsAltitudeM] = useState<number | null>(null);
  const [liveGpsActive, setLiveGpsActive] = useState<boolean>(false);
  const [headingTrueNorthDeg, setHeadingTrueNorthDeg] = useState<number>(35);
  const [clinometerPitchDeg, setClinometerPitchDeg] = useState<number>(8.5);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraErrorPt, setCameraErrorPt] = useState<string | null>(null);

  const [savedPhotos, setSavedPhotos] = useState<FieldSurveyPhotoRecord[]>([]);
  const [statusFeedbackPt, setStatusFeedbackPt] = useState<string | null>(null);
  const [errorFeedbackPt, setErrorFeedbackPt] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const gpsWatchIdRef = useRef<number | null>(null);
  const smoothedFixRef = useRef<WeightedGpsFix | null>(null);
  const orientationCleanupRef = useRef<(() => void) | null>(null);
  const lastArrivedStopIdRef = useRef<string>('');

  const parcelWithLiveElev = useMemo<ParcelRecord>(
    () =>
      liveParcelElevationMeta
        ? { ...parcel, elevationMeta: liveParcelElevationMeta }
        : parcel,
    [parcel, liveParcelElevationMeta]
  );

  // Load saved local IndexedDB field survey photos for this parcel
  const reloadPhotos = useCallback(async () => {
    const rows = await listFieldSurveyPhotosForParcel(parcel.id);
    setSavedPhotos(rows);
  }, [parcel.id]);

  useEffect(() => {
    void reloadPhotos();
  }, [reloadPhotos]);

  // Fetch official DGT MDT LiDAR 2m elevation metadata if not yet cached on parcel
  useEffect(() => {
    if (!studioUnlocked || !isOnline || liveParcelElevationMeta || parcel.vertices.length < 3) {
      return;
    }
    let cancelled = false;
    void authFetch('/api/spatial/elevation-slope', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parcelId: parcel.id, vertices: parcel.vertices }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { elevationMeta?: ParcelRecord['elevationMeta'] } | null) => {
        if (!cancelled && data?.elevationMeta) {
          setLiveParcelElevationMeta(data.elevationMeta);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [studioUnlocked, isOnline, liveParcelElevationMeta, parcel.id, parcel.vertices]);

  // Rebuild stopping points when switching target mode or selected element
  const handleSelectTargetMode = (
    nextMode: SurveyTargetMode,
    explicitElementId?: string
  ) => {
    setErrorFeedbackPt(null);
    setStatusFeedbackPt(null);
    setTargetMode(nextMode);
    const elemId = explicitElementId ?? selectedElementId;
    if (explicitElementId !== undefined) {
      setSelectedElementId(explicitElementId);
    }
    const nextStops = buildFieldStoppingPoints({
      parcel: parcelWithLiveElev,
      targetMode: nextMode,
      selectedElementId: elemId,
    });
    setStoppingPoints(nextStops);
    setActiveStopIndex(0);
    if (nextStops[0]) {
      if (simulatorEnabled) {
        setPositionWgs84(nextStops[0].effectiveWgs84);
      }
    }
  };

  const stopCameraStream = useCallback(() => {
    if (cameraStreamRef.current) {
      for (const track of cameraStreamRef.current.getTracks()) {
        track.stop();
      }
      cameraStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const startRearCamera = useCallback(async () => {
    setCameraErrorPt(null);
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraActive(false);
      setCameraErrorPt('Visor ótico sintético ativo (câmara física indisponível)');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      cameraStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraActive(true);
    } catch {
      setCameraActive(false);
      setCameraErrorPt('Visor ótico sintético ativo (sem permissão de câmara)');
    }
  }, []);

  const stopSensorsAndGps = useCallback(() => {
    if (gpsWatchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
    }
    if (orientationCleanupRef.current) {
      orientationCleanupRef.current();
      orientationCleanupRef.current = null;
    }
    setLiveGpsActive(false);
  }, []);

  const startLiveFieldSensors = useCallback(async () => {
    setErrorFeedbackPt(null);
    try {
      if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
        const DevOrient = window.DeviceOrientationEvent as DeviceOrientationConstructorWithPermission;
        if (typeof DevOrient?.requestPermission === 'function') {
          await DevOrient.requestPermission().catch(() => 'denied');
        }
      }
    } catch {
      // Non-iOS or permission skipped
    }

    if (typeof window !== 'undefined') {
      if (orientationCleanupRef.current) orientationCleanupRef.current();
      const onOrient = (ev: Event) => {
        const oEv = ev as OrientationEventWithWebkit;
        let rawMag: number | null = null;
        if (typeof oEv.webkitCompassHeading === 'number' && Number.isFinite(oEv.webkitCompassHeading)) {
          rawMag = oEv.webkitCompassHeading;
        } else if (typeof oEv.alpha === 'number' && Number.isFinite(oEv.alpha)) {
          rawMag = (360 - oEv.alpha) % 360;
        }
        if (rawMag !== null) {
          const trueNorth = normalizeCompassHeadingWithDeclination(
            rawMag,
            CONTINENTAL_PORTUGAL_MAGNETIC_DECLINATION_DEG
          );
          setHeadingTrueNorthDeg(Math.round(trueNorth));
        }
        if (typeof oEv.beta === 'number' && Number.isFinite(oEv.beta)) {
          const nextPitch = deviceOrientationBetaToCameraPitchDeg(oEv.beta);
          // Smooth low-pass filter to eliminate hand tremor while aiming clinometer
          setClinometerPitchDeg((prev) => Number((prev * 0.72 + nextPitch * 0.28).toFixed(1)));
        }
      };
      window.addEventListener('deviceorientationabsolute', onOrient as EventListener, true);
      window.addEventListener('deviceorientation', onOrient as EventListener, true);
      orientationCleanupRef.current = () => {
        window.removeEventListener('deviceorientationabsolute', onOrient as EventListener, true);
        window.removeEventListener('deviceorientation', onOrient as EventListener, true);
      };
    }

    if (typeof navigator !== 'undefined' && navigator.geolocation && !simulatorEnabled) {
      smoothedFixRef.current = null;
      setLiveGpsActive(true);
      gpsWatchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const smoothed = smoothGpsFixWeightedByAccuracy(smoothedFixRef.current, {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            accuracyM: pos.coords.accuracy || 10,
          });
          smoothedFixRef.current = smoothed;
          setPositionWgs84({ lat: smoothed.lat, lon: smoothed.lon });
          setGpsAccuracyM(smoothed.accuracyM);
          if (typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)) {
            setGpsAltitudeM(Number(pos.coords.altitude.toFixed(1)));
          }
          if (typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)) {
            setHeadingTrueNorthDeg(Math.round(pos.coords.heading));
          }
        },
        () => {
          setLiveGpsActive(false);
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 8000 }
      );
    }
  }, [simulatorEnabled]);

  useEffect(() => {
    if (access.unlockedDirectly) {
      void startLiveFieldSensors();
      void startRearCamera();
    }
    return () => {
      stopCameraStream();
      stopSensorsAndGps();
    };
  }, [access.unlockedDirectly, startLiveFieldSensors, startRearCamera, stopCameraStream, stopSensorsAndGps]);

  const geofence = useMemo(
    () =>
      evaluateParcelPrivacyGeofence3763({
        parcel: parcelWithLiveElev,
        positionWgs84,
      }),
    [parcelWithLiveElev, positionWgs84]
  );

  const activeStop = stoppingPoints[activeStopIndex] ?? null;
  const nextStop =
    stoppingPoints.length > 1
      ? stoppingPoints[(activeStopIndex + 1) % stoppingPoints.length]
      : null;

  const currentElevationEstimate = useMemo(() => {
    if (activeStop?.elevationM !== null && activeStop?.elevationM !== undefined) {
      return {
        elevationM: activeStop.elevationM,
        labelPt:
          activeStop.elevationSource === 'CLINOMETER_CHAIN'
            ? 'Clinómetro + MDT LiDAR'
            : activeStop.elevationSource === 'LIDAR_MDT_2M'
              ? 'MDT LiDAR 2m DGT'
              : 'GNSS + MDT',
      };
    }
    const base = estimateBaselineVertexElevationM(parcelWithLiveElev, positionWgs84);
    if (gpsAltitudeM !== null && base.source === 'ESTIMATED') {
      return { elevationM: gpsAltitudeM, labelPt: 'Altitude GNSS' };
    }
    return {
      elevationM: base.elevationM,
      labelPt: base.source === 'LIDAR_MDT_2M' ? 'MDT LiDAR 2m DGT' : 'Referência Altimétrica',
    };
  }, [activeStop, parcelWithLiveElev, positionWgs84, gpsAltitudeM]);

  const guidance = useMemo(() => {
    if (!activeStop) return null;
    return computeWaypointGuidance3763({
      currentPositionWgs84: positionWgs84,
      headingTrueNorthDeg,
      targetPointWgs84: activeStop.effectiveWgs84,
      targetLabelPt: activeStop.code,
    });
  }, [activeStop, positionWgs84, headingTrueNorthDeg]);

  useEffect(() => {
    if (guidance?.arrived && activeStop && lastArrivedStopIdRef.current !== activeStop.id) {
      lastArrivedStopIdRef.current = activeStop.id;
      navigator.vibrate?.(90);
    }
  }, [guidance?.arrived, activeStop]);

  const clinometer = useMemo(
    () =>
      computeClinometerSlopeAndElevation({
        pitchDeg: clinometerPitchDeg,
        fromPointWgs84: activeStop?.effectiveWgs84 ?? positionWgs84,
        toPointWgs84: nextStop?.effectiveWgs84 ?? null,
        currentElevationM: currentElevationEstimate.elevationM,
      }),
    [clinometerPitchDeg, activeStop, nextStop, positionWgs84, currentElevationEstimate.elevationM]
  );

  const isLinearActiveTarget = useMemo(() => {
    if (targetMode === 'PARCEL_BOUNDARY') return false;
    if (targetMode === 'NEW_ELEMENT') {
      return (
        newElementKind === 'EASEMENT_LINE' ||
        (newElementKind === 'EXEMPT_ZONE' && newExemptCat === 'RIPARIAN_WATERWAY')
      );
    }
    const found = selectableElements.find((e) => e.id === selectedElementId);
    return found?.geometryType === 'POLYLINE';
  }, [targetMode, newElementKind, newExemptCat, selectableElements, selectedElementId]);

  const elevationProfile = useMemo(
    () =>
      computeSurveyElevationProfile({
        stoppingPoints,
        closeLoop: !isLinearActiveTarget,
        fallbackAvgSlopePct: parcel.avgSlopePct,
      }),
    [stoppingPoints, isLinearActiveTarget, parcel.avgSlopePct]
  );

  // Action 1: Mark or Update Stopping Point at current phone GPS position
  const handleMarkVertexHere = () => {
    setErrorFeedbackPt(null);
    if (!geofence.allowed) {
      setErrorFeedbackPt(
        geofence.privacyLockReasonPt ||
          `Fora da margem de privacidade de ${PARCEL_PRIVACY_BUFFER_M} m.`
      );
      navigator.vibrate?.([80, 60, 80]);
      return;
    }

    const baseElev =
      gpsAltitudeM !== null && !liveParcelElevationMeta
        ? { elevationM: gpsAltitudeM, source: 'GPS_ALTITUDE' as const }
        : estimateBaselineVertexElevationM(parcelWithLiveElev, positionWgs84);

    if (targetMode === 'NEW_ELEMENT' || stoppingPoints.length === 0) {
      const nextIdx = stoppingPoints.length;
      const code = `N${nextIdx + 1}`;
      const newStop: SurveyStoppingPoint = {
        id: `stop-new-${Date.now().toString(36)}-${nextIdx + 1}`,
        index: nextIdx,
        code,
        labelPt: `${NEW_ELEMENT_KIND_LABELS[newElementKind].split(' (')[0]} · ${code}`,
        originalWgs84: null,
        surveyedWgs84: positionWgs84,
        effectiveWgs84: positionWgs84,
        accuracyM: gpsAccuracyM,
        elevationM: baseElev.elevationM,
        elevationSource: baseElev.source,
        segmentPitchDeg: null,
        segmentSlopePct: null,
        sightingAzimuthDeg: headingTrueNorthDeg,
        photoIds: [],
        visited: true,
      };
      const updated = [...stoppingPoints, newStop];
      setStoppingPoints(updated);
      setActiveStopIndex(updated.length - 1);
      setStatusFeedbackPt(
        `Ponto ${code} marcado com precisão ±${gpsAccuracyM.toFixed(1)} m (Cota ${baseElev.elevationM} m).`
      );
      navigator.vibrate?.(70);
      return;
    }

    // Update existing stopping point & advance to next stopping point in guided walk
    setStoppingPoints((prev) =>
      prev.map((s, idx) =>
        idx === activeStopIndex
          ? {
              ...s,
              surveyedWgs84: positionWgs84,
              effectiveWgs84: positionWgs84,
              accuracyM: gpsAccuracyM,
              elevationM: s.elevationM ?? baseElev.elevationM,
              elevationSource: s.elevationSource ?? baseElev.source,
              visited: true,
            }
          : s
      )
    );
    const markedCode = activeStop?.code ?? `V${activeStopIndex + 1}`;
    const nextIdx = (activeStopIndex + 1) % stoppingPoints.length;
    setActiveStopIndex(nextIdx);
    setStatusFeedbackPt(
      `Paragem ${markedCode} confirmada no terreno (±${gpsAccuracyM.toFixed(1)} m) — próximo alvo: ${stoppingPoints[nextIdx]?.code ?? ''}.`
    );
    navigator.vibrate?.(70);
  };

  // Action 1b: Insert an intermediate vertex right after the active stopping point
  const handleInsertIntermediateStop = () => {
    if (!geofence.allowed) {
      setErrorFeedbackPt(geofence.privacyLockReasonPt);
      return;
    }
    const baseElev = estimateBaselineVertexElevationM(parcelWithLiveElev, positionWgs84);
    const insertAt = Math.min(stoppingPoints.length, activeStopIndex + 1);
    const prefix = targetMode === 'PARCEL_BOUNDARY' ? 'V' : 'P';
    const inserted: SurveyStoppingPoint = {
      id: `stop-ins-${Date.now().toString(36)}`,
      index: insertAt,
      code: `${prefix}${insertAt + 1}`,
      labelPt: `Marco Adicional · ${prefix}${insertAt + 1}`,
      originalWgs84: null,
      surveyedWgs84: positionWgs84,
      effectiveWgs84: positionWgs84,
      accuracyM: gpsAccuracyM,
      elevationM: baseElev.elevationM,
      elevationSource: baseElev.source,
      segmentPitchDeg: null,
      segmentSlopePct: null,
      sightingAzimuthDeg: headingTrueNorthDeg,
      photoIds: [],
      visited: true,
    };
    const nextList = [
      ...stoppingPoints.slice(0, insertAt),
      inserted,
      ...stoppingPoints.slice(insertAt),
    ].map((s, i) => ({
      ...s,
      index: i,
      code: `${prefix}${i + 1}`,
    }));
    setStoppingPoints(nextList);
    setActiveStopIndex(insertAt);
    setStatusFeedbackPt(`Novo ponto ${prefix}${insertAt + 1} inserido na posição atual.`);
  };

  // Action 2: Lock Clinometer Slope & Project Elevation Delta to Next Stopping Point
  const handleLockClinometerSlope = () => {
    setErrorFeedbackPt(null);
    if (!geofence.allowed) {
      setErrorFeedbackPt(geofence.privacyLockReasonPt);
      return;
    }
    if (stoppingPoints.length === 0) {
      setErrorFeedbackPt('Marque primeiro um ponto de paragem antes de fixar o declive do troço.');
      return;
    }

    const nextIdx = (activeStopIndex + 1) % stoppingPoints.length;
    setStoppingPoints((prev) =>
      prev.map((s, idx) => {
        if (idx === activeStopIndex) {
          return {
            ...s,
            segmentPitchDeg: clinometer.clampedPitchDeg,
            segmentSlopePct: clinometer.slopePct,
            sightingAzimuthDeg: headingTrueNorthDeg,
          };
        }
        if (
          idx === nextIdx &&
          idx !== activeStopIndex &&
          clinometer.projectedNextElevationM !== null
        ) {
          return {
            ...s,
            elevationM: clinometer.projectedNextElevationM,
            elevationSource: 'CLINOMETER_CHAIN',
          };
        }
        return s;
      })
    );

    const segTitle =
      stoppingPoints.length > 1
        ? `${activeStop?.code} → ${stoppingPoints[nextIdx]?.code}`
        : `${activeStop?.code}`;
    setStatusFeedbackPt(
      `Declive ${clinometer.absSlopePct}% (${clinometer.dl82Class.codePt} · ΔZ ${clinometer.deltaZM > 0 ? '+' : ''}${clinometer.deltaZM} m) registado em ${segTitle}.`
    );
  };

  // Action 3: Capture Geotagged Reticle-Stamped Field Photo into Private Local IndexedDB Vault
  const handleCaptureFieldPhoto = async () => {
    setErrorFeedbackPt(null);
    if (!geofence.allowed) {
      setErrorFeedbackPt(geofence.privacyLockReasonPt);
      return;
    }
    const stopCode = activeStop?.code ?? `P${stoppingPoints.length + 1}`;
    const elemTitle =
      targetMode === 'PARCEL_BOUNDARY'
        ? `Estrema ${parcel.label}`
        : targetMode === 'NEW_ELEMENT'
          ? newElementLabel.trim() || NEW_ELEMENT_KIND_LABELS[newElementKind].split(' (')[0]
          : selectableElements.find((e) => e.id === selectedElementId)?.labelPt ?? parcel.label;

    const dataUrl = captureReticleStampedFieldFrame({
      videoEl: cameraActive ? videoRef.current : null,
      stoppingPointCode: stopCode,
      elementLabelPt: elemTitle,
      coordinatesWgs84: positionWgs84,
      azimuthTrueNorthDeg: headingTrueNorthDeg,
      clinometerPitchDeg: clinometer.clampedPitchDeg,
      clinometerSlopePct: clinometer.absSlopePct,
      elevationM: currentElevationEstimate.elevationM,
    });

    const saved = await saveFieldSurveyPhoto({
      geofenceAllowed: geofence.allowed,
      parcelId: parcel.id,
      stoppingPointCode: stopCode,
      elementLabelPt: elemTitle,
      coordinatesWgs84: positionWgs84,
      azimuthTrueNorthDeg: headingTrueNorthDeg,
      clinometerPitchDeg: clinometer.clampedPitchDeg,
      clinometerSlopePct: clinometer.absSlopePct,
      elevationM: currentElevationEstimate.elevationM,
      imageDataUrl: dataUrl,
    });

    if (!saved.ok || !saved.record) {
      setErrorFeedbackPt(saved.errorPt || 'Não foi possível guardar a fotografia localmente.');
      return;
    }

    const photoId = saved.record.id;
    setStoppingPoints((prev) =>
      prev.map((s, idx) =>
        idx === activeStopIndex ? { ...s, photoIds: [...s.photoIds, photoId] } : s
      )
    );
    await reloadPhotos();
    setStatusFeedbackPt(`Fotografia técnica guardada no cofre local do dispositivo (${stopCode}).`);
  };

  // Action 4: Consolidate Field Survey into ParcelRecord & Recompute EPSG:3763 Legal Zones
  const handleCommitSurveyToParcel = () => {
    setErrorFeedbackPt(null);
    const res = applyFieldSurveySessionToParcel({
      parcel: parcelWithLiveElev,
      targetMode,
      selectedElementId,
      newElementConfig: {
        kind: newElementKind,
        labelPt: newElementLabel,
        roofMaterial: newRoofMaterial,
        easementCategory: newEasementCat,
        exemptCategory: newExemptCat,
      },
      stoppingPoints,
      updateParcelSlopeFromSurvey: true,
    });

    if (!res.ok) {
      setErrorFeedbackPt(res.errorPt || 'Não foi possível consolidar o levantamento.');
      return;
    }

    stopCameraStream();
    stopSensorsAndGps();
    onCommitSurvey(res.parcel, res.summaryPt);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="field-cartography-modal-title"
      data-testid="field-cartography-studio-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 sm:p-4 backdrop-blur-xs overflow-y-auto"
    >
      <div className="w-full max-w-2xl rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden max-h-[96vh] flex flex-col">
        {/* Compact Sticky Top Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-[#263248] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span>PWA Mobile Campo</span>
              <span aria-hidden="true">·</span>
              <span>EPSG:3763</span>
              <span aria-hidden="true">·</span>
              <span>±{gpsAccuracyM.toFixed(1)} m</span>
              {simulatorEnabled && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#D97706] dark:text-[#FBBF24] font-semibold">
                    Simulador Demo
                  </span>
                </>
              )}
            </div>
            <h2
              id="field-cartography-modal-title"
              className="text-base font-bold tracking-tight text-slate-900 dark:text-white truncate"
            >
              Cartografia de Campo · {parcel.label}
            </h2>
          </div>

          <button
            type="button"
            onClick={() => {
              stopCameraStream();
              stopSensorsAndGps();
              onClose();
            }}
            aria-label="Fechar Cartografia de Campo"
            className="min-h-[48px] min-w-[48px] rounded-xl border border-slate-200 dark:border-[#263248] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* VIEW A: PWA Mobile/Tablet Exclusive Gate when opened outside an installed Mobile/Tablet PWA */}
        {!studioUnlocked ? (
          <div
            data-testid="field-cartography-pwa-gate"
            className="p-5 sm:p-6 space-y-5 overflow-y-auto"
          >
            <div className="flex items-start gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-[#14532D]/10 dark:bg-[#22C55E]/15 text-[#14532D] dark:text-[#4ADE80] flex items-center justify-center shrink-0">
                <Smartphone className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {access.blockTitlePt}
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {access.blockReasonPt}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>1. Smartphone ou Tablet</span>
                  <span
                    className={
                      access.isMobileOrTablet
                        ? 'text-[#16A34A] dark:text-[#4ADE80]'
                        : 'text-amber-600 dark:text-amber-400'
                    }
                  >
                    {access.isMobileOrTablet ? 'Detetado ✓' : 'Requer Mobile/Tablet'}
                  </span>
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                  Utiliza o recetor GNSS, giroscópio/clinómetro e câmara traseira no terreno.
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>2. WebApp Instalada (PWA)</span>
                  <span
                    className={
                      access.isInstalledPwa
                        ? 'text-[#16A34A] dark:text-[#4ADE80]'
                        : 'text-amber-600 dark:text-amber-400'
                    }
                  >
                    {access.isInstalledPwa ? 'Instalada ✓' : 'Não instalada'}
                  </span>
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                  Garante cache offline no mato, ecrã completo e cofre privado de fotos no dispositivo.
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-slate-50/70 dark:bg-[#0B0F17]/70 p-4 space-y-2.5 text-xs">
              <p className="font-bold text-slate-900 dark:text-white">
                Como instalar no seu telemóvel ou tablet em 10 segundos:
              </p>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                <strong>iPhone / iPad (Safari):</strong> Toque em <strong>Partilhar</strong> na barra do navegador e escolha <strong>Adicionar ao Ecrã Principal</strong>.
              </p>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                <strong>Android (Chrome / Edge):</strong> Toque em <strong>Instalar aplicação</strong> abaixo ou no menu <strong>⋮ → Adicionar ao ecrã principal</strong>.
              </p>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                <strong>Salvaguarda de Privacidade:</strong> Mesmo após instalada, a câmara e a marcação de pontos só funcionam dentro da área do seu terreno (+{PARCEL_PRIVACY_BUFFER_M} m de margem para ajuste de estremais).
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="min-h-[48px] px-4 py-2.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Instalar Aplicação PWA Agora</span>
                </button>
              )}

              {isIOS && !isInstallable && (
                <p className="text-xs font-semibold text-[#14532D] dark:text-[#4ADE80]">
                  Abra no Safari iOS e escolha Partilhar → Adicionar ao Ecrã Principal.
                </p>
              )}

              {access.canLaunchDemoSimulator && (
                <button
                  type="button"
                  data-testid="field-cartography-launch-demo-sim-btn"
                  onClick={() => {
                    setSimulatorEnabled(true);
                    const initialPt = parcel.vertices[0] ?? parcel.spatial.centroidWgs84;
                    setPositionWgs84(initialPt);
                  }}
                  className="min-h-[48px] px-4 py-2.5 rounded-xl border border-[#D97706] dark:border-[#FBBF24] bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 text-amber-950 dark:text-amber-200 text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Compass className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Ativar Simulador de Campo (Modo Demo)</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          /* VIEW B: Active Mobile PWA Field Cartography Studio */
          <div
            data-testid="field-cartography-active-studio"
            className="p-4 space-y-3.5 overflow-y-auto flex-1"
          >
            {/* Target Mode & Privacy Geofence Status Bar */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div
                  data-testid="field-geofence-status-line"
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    geofence.allowed
                      ? 'text-[#14532D] dark:text-[#4ADE80]'
                      : 'text-[#DC2626] dark:text-rose-400'
                  }`}
                >
                  {geofence.allowed ? (
                    <MapPin className="w-4 h-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{geofence.statusLabelPt}</span>
                </div>

                {guidance && (
                  <span
                    data-testid="field-waypoint-distance-readout"
                    className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300"
                  >
                    Alvo {activeStop?.code}: {guidance.distanceM.toFixed(1)} m {guidance.cardinalPt}
                  </span>
                )}
              </div>

              {/* Segmented Target Mode Switcher: Boundary | Existing Element | Create New Element */}
              <div
                role="group"
                aria-label="Selecionar alvo de cartografia no terreno"
                className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
              >
                <button
                  type="button"
                  data-testid="field-target-boundary-btn"
                  onClick={() => handleSelectTargetMode('PARCEL_BOUNDARY')}
                  className={`min-h-[44px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate ${
                    targetMode === 'PARCEL_BOUNDARY'
                      ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  Estrema ({parcel.vertices.length})
                </button>
                <button
                  type="button"
                  data-testid="field-target-existing-btn"
                  disabled={selectableElements.length === 0}
                  onClick={() =>
                    handleSelectTargetMode(
                      'EXISTING_ELEMENT',
                      selectedElementId || selectableElements[0]?.id || ''
                    )
                  }
                  className={`min-h-[44px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate disabled:opacity-45 ${
                    targetMode === 'EXISTING_ELEMENT'
                      ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  Elementos ({selectableElements.length})
                </button>
                <button
                  type="button"
                  data-testid="field-target-new-btn"
                  onClick={() => handleSelectTargetMode('NEW_ELEMENT')}
                  className={`min-h-[42px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate ${
                    targetMode === 'NEW_ELEMENT'
                      ? 'bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="hidden sm:inline">+ Novo Elemento</span>
                  <span className="sm:hidden">+ Novo</span>
                </button>
              </div>

              {/* Existing Element Dropdown */}
              {targetMode === 'EXISTING_ELEMENT' && selectableElements.length > 0 && (
                <div>
                  <label htmlFor="field-existing-element-select" className="sr-only">
                    Elemento demarcado a percorrer
                  </label>
                  <select
                    id="field-existing-element-select"
                    data-testid="field-existing-element-select"
                    value={selectedElementId}
                    onChange={(e) => handleSelectTargetMode('EXISTING_ELEMENT', e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {selectableElements.map((el) => (
                      <option key={el.id} value={el.id}>
                        {el.labelPt} · {el.vertices.length} pontos de paragem
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* New Element Configuration Bar */}
              {targetMode === 'NEW_ELEMENT' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="field-new-element-kind" className="sr-only">
                      Tipo de novo elemento a demarcar
                    </label>
                    <select
                      id="field-new-element-kind"
                      data-testid="field-new-element-kind"
                      value={newElementKind}
                      onChange={(e) => {
                        setNewElementKind(e.target.value as FieldElementKind);
                        setStoppingPoints([]);
                        setActiveStopIndex(0);
                      }}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      {(Object.keys(NEW_ELEMENT_KIND_LABELS) as FieldElementKind[]).map((k) => (
                        <option key={k} value={k}>
                          {NEW_ELEMENT_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="field-new-element-label" className="sr-only">
                      Nome do novo elemento
                    </label>
                    <input
                      id="field-new-element-label"
                      data-testid="field-new-element-label"
                      type="text"
                      value={newElementLabel}
                      onChange={(e) => setNewElementLabel(e.target.value)}
                      placeholder="Nome (ex.: Anexo Norte, Tanque Rega)"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                    />
                  </div>

                  {newElementKind === 'OWN_BUILDING' && (
                    <select
                      aria-label="Material da cobertura"
                      value={newRoofMaterial}
                      onChange={(e) => setNewRoofMaterial(e.target.value as RoofMaterialType)}
                      className="sm:col-span-2 min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                    >
                      <option value="TERRACOTTA_TILE">Cobertura: Telha Cerâmica</option>
                      <option value="CEMENT_CONCRETE">Cobertura: Laje / Cimento</option>
                      <option value="LIGHT_CONCRETE_WHITEWASH">Cobertura Clara / Anexo</option>
                      <option value="SLATE_DARK_METAL">Chapa Metálica / Ardósia</option>
                    </select>
                  )}

                  {newElementKind === 'EASEMENT_LINE' && (
                    <select
                      aria-label="Categoria de caminho ou servidão"
                      value={newEasementCat}
                      onChange={(e) => setNewEasementCat(e.target.value as EasementCategory)}
                      className="sm:col-span-2 min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                    >
                      <option value="PUBLIC_ROAD">Caminho / Estrada Municipal (Faixa 10 m)</option>
                      <option value="EREDES_MT_AT">Linha Aérea E-REDES MT/AT</option>
                      <option value="REN_MAT">Corredor REN Muito Alta Tensão</option>
                    </select>
                  )}

                  {newElementKind === 'EXEMPT_ZONE' && (
                    <select
                      aria-label="Categoria de zona isenta"
                      value={newExemptCat}
                      onChange={(e) => setNewExemptCat(e.target.value as ExemptFeatureCategory)}
                      className="sm:col-span-2 min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                    >
                      <option value="IRRIGATED_AGRICULTURE">Pomar / Agrícola Regado (Polígono)</option>
                      <option value="RIPARIAN_WATERWAY">Linha de Água / Galeria Ripícola (Traçado)</option>
                      <option value="IMPERVIOUS_WATER">Superfície Mineral / Rocha Incombustível</option>
                    </select>
                  )}
                </div>
              )}
            </div>

            {/* Viewport Mode Switcher: Camera Clinometer | Tactical Stopping Map | Elevation & Photos */}
            <div
              role="tablist"
              aria-label="Modos de visualização de campo"
              className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeViewTab === 'CAMERA'}
                data-testid="field-tab-camera"
                onClick={() => setActiveViewTab('CAMERA')}
                className={`min-h-[40px] px-1.5 sm:px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap truncate ${
                  activeViewTab === 'CAMERA'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Camera className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Câmara &amp; Declive</span>
                <span className="sm:hidden">Câmara</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeViewTab === 'MAP'}
                data-testid="field-tab-map"
                onClick={() => setActiveViewTab('MAP')}
                className={`min-h-[40px] px-1.5 sm:px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap truncate ${
                  activeViewTab === 'MAP'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Paragens ({stoppingPoints.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeViewTab === 'PROFILE'}
                data-testid="field-tab-profile"
                onClick={() => setActiveViewTab('PROFILE')}
                className={`min-h-[40px] px-1.5 sm:px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap truncate ${
                  activeViewTab === 'PROFILE'
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Mountain className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Cotas &amp; Fotos ({savedPhotos.length})</span>
                <span className="sm:hidden">Cotas ({savedPhotos.length})</span>
              </button>
            </div>

            {/* Center Viewport */}
            {activeViewTab === 'CAMERA' && (
              <FieldCameraClinometerViewport
                videoRef={videoRef}
                cameraActive={cameraActive}
                cameraErrorPt={cameraErrorPt}
                geofence={geofence}
                clinometer={clinometer}
                headingTrueNorthDeg={headingTrueNorthDeg}
                currentElevationM={currentElevationEstimate.elevationM}
                elevationSourceLabelPt={currentElevationEstimate.labelPt}
                guidance={guidance}
                activeStop={activeStop}
                nextStop={nextStop}
                onToggleCamera={() => {
                  if (cameraActive) {
                    stopCameraStream();
                  } else {
                    void startRearCamera();
                  }
                }}
              />
            )}

            {activeViewTab === 'MAP' && (
              <FieldTacticalStoppingMapSvg
                parcel={parcelWithLiveElev}
                stoppingPoints={stoppingPoints}
                activeStopIndex={activeStopIndex}
                positionWgs84={positionWgs84}
                headingTrueNorthDeg={headingTrueNorthDeg}
                geofence={geofence}
                closeLoop={!isLinearActiveTarget}
                onSelectStopIndex={(idx) => {
                  setActiveStopIndex(idx);
                  if (simulatorEnabled && stoppingPoints[idx]) {
                    setPositionWgs84(stoppingPoints[idx].effectiveWgs84);
                  }
                }}
              />
            )}

            {activeViewTab === 'PROFILE' && (
              <FieldElevationAndPhotosPanel
                profile={elevationProfile}
                photos={savedPhotos}
                onDeletePhoto={(id) => {
                  void deleteFieldSurveyPhoto(id).then(() => reloadPhotos());
                }}
              />
            )}

            {/* Demo Simulator Controls (Rendered strictly in Demo Simulator mode) */}
            {simulatorEnabled && (
              <div
                data-testid="field-demo-simulator-controls"
                className="rounded-2xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/75 dark:bg-amber-950/25 p-3 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-amber-200">
                    Controlos do Simulador de Campo (Demo)
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="sim-move-to-active-stop-btn"
                      onClick={() => {
                        const target = activeStop?.effectiveWgs84 ?? parcel.vertices[0] ?? parcel.spatial.centroidWgs84;
                        setPositionWgs84(target);
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap"
                    >
                      Ir p/ Paragem Ativa
                    </button>
                    <button
                      type="button"
                      data-testid="sim-move-margin-20m-btn"
                      onClick={() => {
                        const centroid = parcel.spatial.centroidWgs84;
                        const edge = parcel.vertices[0] ?? centroid;
                        const outwardBearing = computeBearingTrueNorth3763(
                          wgs84ToPtTm06(centroid),
                          wgs84ToPtTm06(edge)
                        );
                        setPositionWgs84(offsetLatLonByMeters(edge, outwardBearing, 20));
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap"
                    >
                      Estrema +20 m (Permitido)
                    </button>
                    <button
                      type="button"
                      data-testid="sim-move-outside-60m-btn"
                      onClick={() => {
                        const centroid = parcel.spatial.centroidWgs84;
                        const edge = parcel.vertices[0] ?? centroid;
                        const outwardBearing = computeBearingTrueNorth3763(
                          wgs84ToPtTm06(centroid),
                          wgs84ToPtTm06(edge)
                        );
                        setPositionWgs84(offsetLatLonByMeters(edge, outwardBearing, 65));
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-800 font-semibold text-rose-900 dark:text-rose-200 whitespace-nowrap"
                    >
                      Sair +60 m (Testar Bloqueio)
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="flex justify-between font-mono tabular-nums text-[11px]">
                      <span>Inclinação Clinómetro</span>
                      <span>
                        {clinometerPitchDeg > 0 ? '+' : ''}
                        {clinometerPitchDeg}° ({clinometer.absSlopePct}%)
                      </span>
                    </span>
                    <input
                      type="range"
                      aria-label="Simular inclinação do clinómetro em graus"
                      data-testid="sim-clinometer-pitch-slider"
                      min={-40}
                      max={40}
                      step={0.5}
                      value={clinometerPitchDeg}
                      onChange={(e) => setClinometerPitchDeg(Number(e.target.value))}
                      className="w-full accent-[#14532D]"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="flex justify-between font-mono tabular-nums text-[11px]">
                      <span>Azimute Bússola</span>
                      <span>{headingTrueNorthDeg}° N</span>
                    </span>
                    <input
                      type="range"
                      aria-label="Simular azimute da bússola"
                      min={0}
                      max={359}
                      step={1}
                      value={headingTrueNorthDeg}
                      onChange={(e) => setHeadingTrueNorthDeg(Number(e.target.value))}
                      className="w-full accent-[#14532D]"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Status & Validation Feedback */}
            {statusFeedbackPt && (
              <p
                role="status"
                data-testid="field-status-feedback"
                className="text-xs font-medium text-[#14532D] dark:text-[#4ADE80]"
              >
                {statusFeedbackPt}
              </p>
            )}
            {errorFeedbackPt && (
              <p
                role="alert"
                data-testid="field-error-feedback"
                className="text-xs font-semibold text-[#DC2626] dark:text-rose-400"
              >
                {errorFeedbackPt}
              </p>
            )}

            {/* Natural Thumb Zone Controls (All >= 48px height) */}
            <div className="pt-2 border-t border-slate-200 dark:border-[#263248] space-y-2">
              {/* Guided Stopping-Point Stepper */}
              {stoppingPoints.length > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    aria-label="Ponto de paragem anterior"
                    onClick={() => {
                      const prevIdx =
                        (activeStopIndex - 1 + stoppingPoints.length) % stoppingPoints.length;
                      setActiveStopIndex(prevIdx);
                    }}
                    className="min-h-[48px] min-w-[48px] px-3 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                    <span className="hidden sm:inline">Anterior</span>
                  </button>

                  <div className="text-center min-w-0 px-1 flex-1">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate tabular-nums">
                      Paragem {activeStopIndex + 1}/{stoppingPoints.length} · {activeStop?.code}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                      {activeStop?.visited ? 'Confirmado no terreno ✓' : 'Aguarda marcação no local'}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {targetMode !== 'NEW_ELEMENT' && (
                      <button
                        type="button"
                        data-testid="field-insert-stop-btn"
                        disabled={!geofence.allowed}
                        onClick={handleInsertIntermediateStop}
                        aria-label="Inserir novo vértice intermédio nesta posição"
                        title="Inserir novo vértice intermédio nesta posição"
                        className="min-h-[48px] min-w-[48px] px-2.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center justify-center gap-1 whitespace-nowrap"
                      >
                        <Plus className="w-4 h-4" aria-hidden="true" />
                        <span className="hidden sm:inline">Inserir</span>
                      </button>
                    )}

                    <button
                      type="button"
                      aria-label="Próximo ponto de paragem"
                      onClick={() => {
                        const nextIdx = (activeStopIndex + 1) % stoppingPoints.length;
                        setActiveStopIndex(nextIdx);
                      }}
                      className="min-h-[48px] min-w-[48px] px-3 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1 whitespace-nowrap"
                    >
                      <span className="hidden sm:inline">Seguinte</span>
                      <ArrowRight className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {/* Primary Field Capture Action Row: 1 Clear Primary CTA + 2 Side-by-Side Secondary Tools on Mobile */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  data-testid="field-mark-vertex-btn"
                  disabled={!geofence.allowed}
                  onClick={handleMarkVertexHere}
                  className="col-span-2 sm:col-span-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-40 transition-colors"
                >
                  <Crosshair className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {targetMode === 'NEW_ELEMENT'
                      ? `Marcar Ponto N${stoppingPoints.length + 1}`
                      : `Marcar ${activeStop?.code ?? 'Ponto'} Aqui`}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="field-lock-slope-btn"
                  disabled={!geofence.allowed || stoppingPoints.length === 0}
                  onClick={handleLockClinometerSlope}
                  className="min-h-[48px] px-2.5 sm:px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-40 transition-colors"
                >
                  <Mountain className="w-4 h-4 text-[#D97706] dark:text-[#FBBF24] shrink-0" aria-hidden="true" />
                  <span>Declive ({clinometer.absSlopePct}%)</span>
                </button>

                <button
                  type="button"
                  data-testid="field-capture-photo-btn"
                  disabled={!geofence.allowed}
                  onClick={() => void handleCaptureFieldPhoto()}
                  className="min-h-[48px] px-2.5 sm:px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-900 dark:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-40 transition-colors"
                >
                  <Camera className="w-4 h-4 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
                  <span>Fotografar</span>
                </button>
              </div>

              {/* Final Consolidation CTA */}
              <div className="flex items-center justify-between gap-2 pt-1">
                {!simulatorEnabled && (
                  <button
                    type="button"
                    onClick={() => void startLiveFieldSensors()}
                    className="min-h-[48px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Compass className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{liveGpsActive ? 'GPS Ativo' : 'Calibrar GPS'}</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="field-commit-survey-btn"
                  onClick={handleCommitSurveyToParcel}
                  className="flex-1 min-w-0 min-h-[48px] px-3 sm:px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                >
                  <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Guardar Levantamento no Terreno</span>
                  <span className="sm:hidden truncate">Guardar Levantamento</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
