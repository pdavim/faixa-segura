import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Compass, Crosshair, Navigation, X } from 'lucide-react';
import type { LatLon, ParcelRecord } from '../types/domain.ts';
import { wgs84ToPtTm06 } from '../lib/spatialEngine.ts';

interface FieldBoundaryWalkerModalProps {
  parcel: ParcelRecord;
  onClose: () => void;
}

function pointToSegmentDistanceMeters(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function pointInPolygon3763(
  pt: { x: number; y: number },
  ring: Array<{ x: number; y: number }>
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export const FieldBoundaryWalkerModal: React.FC<FieldBoundaryWalkerModalProps> = ({
  parcel,
  onClose,
}) => {
  const [liveGpsActive, setLiveGpsActive] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [walkStepMeters, setWalkStepMeters] = useState<number>(8);
  const [positionWgs84, setPositionWgs84] = useState<LatLon>(() => ({
    lat: Number((parcel.buildingCenter.lat + 0.00007).toFixed(6)),
    lon: Number((parcel.buildingCenter.lon - 0.00005).toFixed(6)),
  }));
  const [headingDeg, setHeadingDeg] = useState<number>(285);
  const watchIdRef = useRef<number | null>(null);
  const lastZoneRef = useRef<string>('');

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const startLiveGps = () => {
    if (!navigator.geolocation) {
      setGpsError('Geolocalização GPS não suportada neste dispositivo. Utilize o simulador métrico abaixo.');
      return;
    }
    setGpsError(null);
    setLiveGpsActive(true);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        setPositionWgs84({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lon: Number(pos.coords.longitude.toFixed(6)),
        });
        if (typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)) {
          setHeadingDeg(Math.round(pos.coords.heading));
        }
      },
      () => {
        setLiveGpsActive(false);
        setGpsError('Sinal GPS indisponível ou sem permissão no interior — modo de passo assistido ativo.');
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 7000 }
    );
  };

  const stopLiveGps = () => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setLiveGpsActive(false);
  };

  const applySimulatedDistanceFromBuilding = (metersFromWall: number) => {
    stopLiveGps();
    setWalkStepMeters(metersFromWall);
    // Project northwest toward western/northern boundary in degrees (~111,111 m/deg lat)
    const dLat = (metersFromWall * 0.55) / 111_111;
    const dLon = -(metersFromWall * 0.83) / (111_111 * Math.cos((parcel.buildingCenter.lat * Math.PI) / 180));
    setPositionWgs84({
      lat: Number((parcel.buildingCenter.lat + dLat).toFixed(6)),
      lon: Number((parcel.buildingCenter.lon + dLon).toFixed(6)),
    });
  };

  const telemetry = useMemo(() => {
    const pos3763 = wgs84ToPtTm06(positionWgs84);
    const bldg3763 = wgs84ToPtTm06(parcel.buildingCenter);
    const ring3763 = parcel.vertices.map(wgs84ToPtTm06);

    // Distance to building outer wall (~5m half-width subtracted from center)
    const distCenter = Math.hypot(pos3763.x - bldg3763.x, pos3763.y - bldg3763.y);
    const distWallM = Number(Math.max(0, distCenter - 4.8).toFixed(1));

    let minEdgeDistM = Infinity;
    for (let i = 0; i < ring3763.length; i++) {
      const a = ring3763[i];
      const b = ring3763[(i + 1) % ring3763.length];
      const d = pointToSegmentDistanceMeters(pos3763, a, b);
      if (d < minEdgeDistM) minEdgeDistM = d;
    }
    const insideParcel = pointInPolygon3763(pos3763, ring3763);
    const outerRadiusM = parcel.spatial.decompositionMeta?.outerBufferRadiusM ?? 50;

    let currentZoneLabelPt = 'Fora da Faixa de Gestão';
    let currentRulePt = 'Terreno isento de desmatação obrigatória nesta posição.';
    if (!insideParcel) {
      currentZoneLabelPt = 'Alem da Estrema Cadastral (Prédio Vizinho)';
      currentRulePt =
        distWallM <= outerRadiusM
          ? `Atenção: já transpôs o limite do seu prédio, mas continua a ${distWallM} m da parede (Faixa ${outerRadiusM} m incide sobre o vizinho).`
          : 'Fora do limite cadastral do prédio selecionado.';
    } else if (distWallM <= 2) {
      currentZoneLabelPt = 'Zona 1 Imediata (0–2 m Inerte)';
      currentRulePt = 'Exige pavimento ou solo mineral inerte (brita/terra batida), zero mato, lenha ou gás.';
    } else if (distWallM <= 10) {
      currentZoneLabelPt = 'Zona 2 Próxima (2–10 m)';
      currentRulePt = 'Herbáceas <= 20 cm (regadio) ou <= 50 cm (sequeiro); zero copas projetadas sobre o telhado.';
    } else if (distWallM <= outerRadiusM) {
      currentZoneLabelPt = `Zona 3 Alargada (10–${outerRadiusM} m)`;
      currentRulePt = 'Afastamento mínimo de 4 m entre copas (10 m em pinheiro/eucalipto) e desramação até 4 m.';
    }

    return {
      pos3763,
      distWallM,
      distBoundaryM: Number(minEdgeDistM.toFixed(1)),
      insideParcel,
      outerRadiusM,
      currentZoneLabelPt,
      currentRulePt,
    };
  }, [parcel, positionWgs84]);

  useEffect(() => {
    if (lastZoneRef.current && lastZoneRef.current !== telemetry.currentZoneLabelPt) {
      navigator.vibrate?.(120);
    }
    lastZoneRef.current = telemetry.currentZoneLabelPt;
  }, [telemetry.currentZoneLabelPt]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="boundary-walker-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-slate-900 dark:text-slate-100 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Orientação Métrica no Mato · PT-TM06 (EPSG:3763)
            </p>
            <h2 id="boundary-walker-title" className="mt-1 text-lg font-bold tracking-tight">
              Bússola GPS de Estrema e Coroas Legais
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar Bússola GPS de Estrema"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <span className="text-xs text-slate-500 dark:text-slate-400">Distância à Fachada</span>
            <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {telemetry.distWallM.toFixed(1)} m
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Limite legal: {telemetry.outerRadiusM} m
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <span className="text-xs text-slate-500 dark:text-slate-400">Distância à Estrema</span>
            <p
              className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                !telemetry.insideParcel
                  ? 'text-rose-600 dark:text-rose-400'
                  : telemetry.distBoundaryM <= 3
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {telemetry.distBoundaryM.toFixed(1)} m
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {telemetry.insideParcel ? 'Dentro do seu prédio' : 'Transpôs a estrema'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <span className="text-xs text-slate-500 dark:text-slate-400">Azimute Bússola</span>
            <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white flex items-center gap-1.5">
              <Compass className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              {headingDeg}°
            </p>
            <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
              M {Math.round(telemetry.pos3763.x)} · P {Math.round(telemetry.pos3763.y)}
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Posição Atual no Terreno</span>
            <span>·</span>
            <span className="font-mono tabular-nums">
              {positionWgs84.lat.toFixed(6)}, {positionWgs84.lon.toFixed(6)}
            </span>
          </div>
          <p className="mt-1.5 text-sm font-bold text-slate-900 dark:text-white">
            {telemetry.currentZoneLabelPt}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {telemetry.currentRulePt}
          </p>
        </div>

        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={liveGpsActive ? stopLiveGps : startLiveGps}
              className="min-h-[48px] inline-flex items-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-2.5 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Navigation className="w-4 h-4 shrink-0" />
              {liveGpsActive ? 'Pausar GPS em Direto' : 'Ativar GPS em Direto no Terreno'}
            </button>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Vibração tátil automática ao cruzar os limiares de 2 m, 10 m, 50 m ou estrema.
            </span>
          </div>

          {gpsError && (
            <p className="text-xs text-amber-700 dark:text-amber-400">{gpsError}</p>
          )}

          <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
            <label
              htmlFor="boundary-walker-slider"
              className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              <span className="inline-flex items-center gap-1.5">
                <Crosshair className="w-3.5 h-3.5 text-slate-500" />
                Simular Caminhada rumo à Estrema Poente
              </span>
              <span className="font-mono tabular-nums">{walkStepMeters} m da parede</span>
            </label>
            <input
              id="boundary-walker-slider"
              type="range"
              min={1}
              max={65}
              step={1}
              value={walkStepMeters}
              onChange={(e) => applySimulatedDistanceFromBuilding(Number(e.target.value))}
              className="mt-2 w-full accent-emerald-700"
            />
            <div className="mt-1 flex justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>1 m (Zona 1)</span>
              <span>6 m (Zona 2)</span>
              <span>25 m (Zona 3)</span>
              <span>55 m (Vizinho)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
