import { azimuthToCardinalPt } from './solarPosition.ts';

export type WindVectorSeverity = 'CALM' | 'MODERATE' | 'STRONG' | 'EXTREME';

export interface LiveWindVectorSnapshot {
  /** Meteorological wind origin in degrees (0 = from North, 90 = from East, 180 = from South, 270 = from West). */
  fromDeg: number;
  /** Direction the wind blows TOWARD in degrees ((fromDeg + 180) % 360) — vector arrow heading. */
  toDeg: number;
  fromCardinalPt: string;
  toCardinalPt: string;
  speedKmh: number;
  beaufortLabelPt: string;
  severity: WindVectorSeverity;
  vectorColorHex: string;
  observedAtLocalTime?: string;
  isLive: boolean;
  sourceLabelPt: string;
}

export function normalizeBearingDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Math.round(((deg % 360) + 360) % 360) % 360;
}

export function cardinalPtToBearingDeg(cardinalPt: string | undefined): number {
  const norm = (cardinalPt ?? '').trim().toUpperCase();
  const map: Record<string, number> = {
    N: 0,
    NE: 45,
    E: 90,
    SE: 135,
    S: 180,
    SO: 225,
    SW: 225,
    O: 270,
    W: 270,
    NO: 315,
    NW: 315,
  };
  return map[norm] ?? 315; // Default Portuguese Atlantic Nortada (NO) if unavailable
}

export function classifyWindSpeedPt(speedKmh: number): {
  beaufortLabelPt: string;
  severity: WindVectorSeverity;
  vectorColorHex: string;
} {
  const safe = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  if (safe >= 40) {
    return {
      beaufortLabelPt: 'Vento Muito Forte',
      severity: 'EXTREME',
      vectorColorHex: '#EF4444',
    };
  }
  if (safe >= 25) {
    return {
      beaufortLabelPt: 'Vento Forte',
      severity: 'STRONG',
      vectorColorHex: '#F59E0B',
    };
  }
  if (safe >= 12) {
    return {
      beaufortLabelPt: 'Brisa Moderada',
      severity: 'MODERATE',
      vectorColorHex: '#38BDF8',
    };
  }
  if (safe >= 2) {
    return {
      beaufortLabelPt: 'Brisa Ligeira',
      severity: 'CALM',
      vectorColorHex: '#7DD3FC',
    };
  }
  return {
    beaufortLabelPt: 'Calmo',
    severity: 'CALM',
    vectorColorHex: '#BAE6FD',
  };
}

export function buildLiveWindVectorSnapshot(params: {
  fromDeg?: number;
  fallbackCardinalPt?: string;
  speedKmh?: number;
  observedAtLocalTime?: string;
  isLive?: boolean;
  sourceLabelPt?: string;
}): LiveWindVectorSnapshot {
  const fromDeg =
    typeof params.fromDeg === 'number' && Number.isFinite(params.fromDeg)
      ? normalizeBearingDeg(params.fromDeg)
      : cardinalPtToBearingDeg(params.fallbackCardinalPt);
  const toDeg = normalizeBearingDeg(fromDeg + 180);
  const speedKmh =
    typeof params.speedKmh === 'number' && Number.isFinite(params.speedKmh)
      ? Number(Math.max(0, params.speedKmh).toFixed(1))
      : 0;
  const { beaufortLabelPt, severity, vectorColorHex } = classifyWindSpeedPt(speedKmh);

  return {
    fromDeg,
    toDeg,
    fromCardinalPt: azimuthToCardinalPt(fromDeg),
    toCardinalPt: azimuthToCardinalPt(toDeg),
    speedKmh,
    beaufortLabelPt,
    severity,
    vectorColorHex,
    observedAtLocalTime: params.observedAtLocalTime,
    isLive: Boolean(params.isLive),
    sourceLabelPt:
      params.sourceLabelPt ??
      (params.isLive ? 'Open-Meteo · Tempo Real' : 'Referência Local'),
  };
}
