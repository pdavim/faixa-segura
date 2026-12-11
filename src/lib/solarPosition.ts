import type { LatLon, ParcelRecord } from '../types/domain.ts';

export type SolarSeasonPreset = 'SUMMER_SOLSTICE' | 'TODAY' | 'EQUINOX' | 'WINTER_SOLSTICE';

export interface SolarArcSample {
  minutesOfDay: number;
  azimuthDeg: number;
  elevationDeg: number;
}

export interface SolarPositionSnapshot {
  azimuthDeg: number;
  elevationDeg: number;
  isDaylight: boolean;
  cardinalPt: string;
  shadowAzimuthDeg: number;
  shadowLengthFactor: number;
  sunriseMinutes: number;
  sunsetMinutes: number;
  solarNoonMinutes: number;
  arcSamples: SolarArcSample[];
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function getDayOfYearForSeason(
  season: SolarSeasonPreset,
  now: Date = new Date()
): number {
  switch (season) {
    case 'SUMMER_SOLSTICE':
      return 172; // June 21
    case 'EQUINOX':
      return 80; // March 21
    case 'WINTER_SOLSTICE':
      return 355; // December 21
    case 'TODAY':
    default: {
      const start = new Date(now.getFullYear(), 0, 0);
      const diffMs = now.getTime() - start.getTime();
      return Math.max(1, Math.min(365, Math.floor(diffMs / 86_400_000)));
    }
  }
}

export function getPortugalUtcOffsetHours(dayOfYear: number): number {
  // Continental Portugal: WEST (UTC+1) roughly late March (day ~86) to late October (day ~300), WET (UTC+0) otherwise
  return dayOfYear >= 86 && dayOfYear <= 300 ? 1 : 0;
}

export function formatMinutesToClock(minutesOfDay: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(minutesOfDay)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function azimuthToCardinalPt(azimuthDeg: number): string {
  const norm = ((azimuthDeg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  return dirs[Math.round(norm / 45) % 8];
}

function computeRawSolarAngles(params: {
  lat: number;
  lon: number;
  dayOfYear: number;
  minutesOfDay: number;
  utcOffsetHours: number;
}): { azimuthDeg: number; elevationDeg: number; declRad: number; eqTimeMin: number } {
  const { lat, lon, dayOfYear, minutesOfDay, utcOffsetHours } = params;
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (minutesOfDay / 60 - 12) / 24);

  const eqTimeMin =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  const declRad =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const timeOffsetMin = eqTimeMin + 4 * lon - 60 * utcOffsetHours;
  const trueSolarTimeMin = minutesOfDay + timeOffsetMin;
  const hourAngleDeg = trueSolarTimeMin / 4 - 180;
  const hourAngleRad = hourAngleDeg * DEG2RAD;
  const latRad = lat * DEG2RAD;

  const cosZenith = Math.max(
    -1,
    Math.min(
      1,
      Math.sin(latRad) * Math.sin(declRad) +
        Math.cos(latRad) * Math.cos(declRad) * Math.cos(hourAngleRad)
    )
  );
  const zenithRad = Math.acos(cosZenith);
  const elevationDeg = 90 - zenithRad * RAD2DEG;

  const sinZenith = Math.sin(zenithRad);
  let azimuthDeg = 180;
  if (sinZenith > 1e-6) {
    const cosAz = Math.max(
      -1,
      Math.min(
        1,
        (Math.sin(declRad) - Math.sin(latRad) * cosZenith) / (Math.cos(latRad) * sinZenith)
      )
    );
    const baseAzDeg = Math.acos(cosAz) * RAD2DEG;
    azimuthDeg = hourAngleDeg > 0 ? (360 - baseAzDeg) % 360 : baseAzDeg % 360;
  }

  return {
    azimuthDeg: Number(azimuthDeg.toFixed(1)),
    elevationDeg: Number(elevationDeg.toFixed(1)),
    declRad,
    eqTimeMin,
  };
}

export function computeSolarPosition(params: {
  lat: number;
  lon: number;
  dayOfYear: number;
  minutesOfDay: number;
  utcOffsetHours?: number;
}): SolarPositionSnapshot {
  const utcOffsetHours = params.utcOffsetHours ?? getPortugalUtcOffsetHours(params.dayOfYear);
  const current = computeRawSolarAngles({
    lat: params.lat,
    lon: params.lon,
    dayOfYear: params.dayOfYear,
    minutesOfDay: params.minutesOfDay,
    utcOffsetHours,
  });

  // Compute sunrise / sunset & solar noon from noon declination
  const noon = computeRawSolarAngles({
    lat: params.lat,
    lon: params.lon,
    dayOfYear: params.dayOfYear,
    minutesOfDay: 720,
    utcOffsetHours,
  });
  const latRad = params.lat * DEG2RAD;
  const zenithSunriseRad = 90.833 * DEG2RAD;
  const cosHa =
    Math.cos(zenithSunriseRad) / (Math.cos(latRad) * Math.cos(noon.declRad)) -
    Math.tan(latRad) * Math.tan(noon.declRad);
  const clampedCosHa = Math.max(-1, Math.min(1, cosHa));
  const haDeg = Math.acos(clampedCosHa) * RAD2DEG;
  const solarNoonMinutes = Math.round(720 - 4 * params.lon - noon.eqTimeMin + utcOffsetHours * 60);
  const sunriseMinutes = Math.max(0, Math.round(solarNoonMinutes - haDeg * 4));
  const sunsetMinutes = Math.min(1439, Math.round(solarNoonMinutes + haDeg * 4));

  const arcSamples: SolarArcSample[] = [];
  const stepMin = 20;
  for (let m = sunriseMinutes; m <= sunsetMinutes; m += stepMin) {
    const sample = computeRawSolarAngles({
      lat: params.lat,
      lon: params.lon,
      dayOfYear: params.dayOfYear,
      minutesOfDay: m,
      utcOffsetHours,
    });
    if (sample.elevationDeg >= -1) {
      arcSamples.push({
        minutesOfDay: m,
        azimuthDeg: sample.azimuthDeg,
        elevationDeg: sample.elevationDeg,
      });
    }
  }
  if (
    arcSamples.length === 0 ||
    arcSamples[arcSamples.length - 1].minutesOfDay < sunsetMinutes
  ) {
    const endSample = computeRawSolarAngles({
      lat: params.lat,
      lon: params.lon,
      dayOfYear: params.dayOfYear,
      minutesOfDay: sunsetMinutes,
      utcOffsetHours,
    });
    arcSamples.push({
      minutesOfDay: sunsetMinutes,
      azimuthDeg: endSample.azimuthDeg,
      elevationDeg: Math.max(0, endSample.elevationDeg),
    });
  }

  const isDaylight = current.elevationDeg > 0;
  const shadowAzimuthDeg = Number(((current.azimuthDeg + 180) % 360).toFixed(1));
  const effectiveElevDeg = Math.max(8, current.elevationDeg);
  const shadowLengthFactor = isDaylight
    ? Number(Math.min(3.2, Math.max(0.45, 1 / Math.tan(effectiveElevDeg * DEG2RAD))).toFixed(2))
    : 0;

  return {
    azimuthDeg: current.azimuthDeg,
    elevationDeg: current.elevationDeg,
    isDaylight,
    cardinalPt: azimuthToCardinalPt(current.azimuthDeg),
    shadowAzimuthDeg,
    shadowLengthFactor,
    sunriseMinutes,
    sunsetMinutes,
    solarNoonMinutes,
    arcSamples,
  };
}

export function offsetLatLonByMeters(
  origin: LatLon,
  bearingDeg: number,
  distanceM: number
): LatLon {
  const rad = bearingDeg * DEG2RAD;
  const dNorth = Math.cos(rad) * distanceM;
  const dEast = Math.sin(rad) * distanceM;
  const dLat = dNorth / 111_320;
  const cosLat = Math.max(0.2, Math.cos(origin.lat * DEG2RAD));
  const dLon = dEast / (111_320 * cosLat);
  return {
    lat: Number((origin.lat + dLat).toFixed(7)),
    lon: Number((origin.lon + dLon).toFixed(7)),
  };
}

export function resolveHouseSolarOrigin(parcel: ParcelRecord): {
  origin: LatLon;
  anchorLabelPt: string;
} {
  const ownBldgs = parcel.vectorContext?.buildings?.filter((b) => b.role === 'OWN') ?? [];
  if (ownBldgs.length > 0) {
    // Pick largest own building (main house)
    const primary = [...ownBldgs].sort((a, b) => (b.areaM2 ?? 0) - (a.areaM2 ?? 0))[0];
    if (primary.footprint.length >= 3) {
      const lat =
        primary.footprint.reduce((s, p) => s + p.lat, 0) / primary.footprint.length;
      const lon =
        primary.footprint.reduce((s, p) => s + p.lon, 0) / primary.footprint.length;
      return {
        origin: { lat, lon },
        anchorLabelPt: primary.label || 'Habitação Principal',
      };
    }
  }

  const fp = parcel.spatial?.polygons?.buildingFootprint ?? [];
  if (fp.length >= 3) {
    const lat = fp.reduce((s, p) => s + p.lat, 0) / fp.length;
    const lon = fp.reduce((s, p) => s + p.lon, 0) / fp.length;
    return {
      origin: { lat, lon },
      anchorLabelPt: 'Habitação',
    };
  }

  return {
    origin: parcel.spatial.centroidWgs84,
    anchorLabelPt: parcel.label,
  };
}
