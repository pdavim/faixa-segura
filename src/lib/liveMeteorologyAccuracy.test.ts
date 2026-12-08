import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bearingToCardinalPt8,
  buildFiveDaySafeWorkPlanner,
  computeSeasonalRegionalMeteoFallback,
  evaluateOperationalSemaphore,
  formatLisbonDayPt,
} from './pirRules.ts';
import { parseOpenMeteoSynopticPayload } from '../server/services/hazardsAndGeoRuntime.ts';
import { buildInitialForecasts } from '../hooks/useParcelHazardsAndPush.ts';

test('formatLisbonDayPt formats dates and Portuguese weekdays strictly in Europe/Lisbon timezone', () => {
  // Winter WET (UTC+0): 2026-12-07T23:30:00Z is Monday 23:30 in Lisbon (even if host container is US-Pacific)
  const dec0 = formatLisbonDayPt(0, new Date('2026-12-07T23:30:00Z'));
  assert.equal(dec0.isoDate, '2026-12-07');
  assert.equal(dec0.month1to12, 12);
  assert.match(dec0.label, /^Hoje · Segunda-feira$/i);

  const dec1 = formatLisbonDayPt(1, new Date('2026-12-07T23:30:00Z'));
  assert.equal(dec1.isoDate, '2026-12-08');
  assert.match(dec1.label, /^Amanhã · Terça-feira$/i);

  // Summer WEST (UTC+1): 2026-07-15T23:30:00Z is already 2026-07-16 00:30 in Lisbon
  const jul0 = formatLisbonDayPt(0, new Date('2026-07-15T23:30:00Z'));
  assert.equal(jul0.isoDate, '2026-07-16');
  assert.equal(jul0.month1to12, 7);
  assert.match(jul0.label, /^Hoje · Quinta-feira$/i);
});

test('computeSeasonalRegionalMeteoFallback prevents summer 26-29°C & PIR 3-4 placeholders in winter while preserving summer fire risk', () => {
  const winterSintra = computeSeasonalRegionalMeteoFallback({
    month1to12: 12,
    lat: 38.7984,
    catalogSummerPir: 4,
    dayOffset: 0,
  });
  assert.equal(winterSintra.pirLevel, 1);
  assert.ok(winterSintra.tempMaxC >= 12 && winterSintra.tempMaxC <= 18);
  assert.ok(winterSintra.humidityMinPct >= 55);

  const summerCasteloBranco = computeSeasonalRegionalMeteoFallback({
    month1to12: 8,
    lat: 39.82,
    catalogSummerPir: 4,
    dayOffset: 0,
  });
  assert.equal(summerCasteloBranco.pirLevel, 4);
  assert.ok(summerCasteloBranco.tempMaxC >= 28);
  assert.ok(summerCasteloBranco.humidityMinPct <= 35);
});

test('parseOpenMeteoSynopticPayload parses live Open-Meteo ECMWF/IFS current and 3-day daily meteorological bundle', () => {
  const samplePayload = {
    current: {
      time: '2026-12-07T23:30',
      temperature_2m: 10.7,
      relative_humidity_2m: 83,
      wind_speed_10m: 8.1,
      wind_direction_10m: 77,
      precipitation: 0.0,
    },
    daily: {
      time: ['2026-12-07', '2026-12-08', '2026-12-09'],
      temperature_2m_max: [16.5, 17.5, 15.0],
      temperature_2m_min: [10.5, 9.0, 8.0],
      relative_humidity_2m_min: [60, 56, 48],
      relative_humidity_2m_mean: [74, 71, 65],
      wind_speed_10m_max: [25.5, 11.8, 17.7],
      wind_direction_10m_dominant: [73, 58, 24],
      precipitation_sum: [0.0, 1.4, 0.0],
    },
  };

  const parsed = parseOpenMeteoSynopticPayload(samplePayload);
  assert.ok(parsed);
  assert.ok(parsed.current);
  assert.equal(parsed.current.observedAtLocalTime, '23:30');
  assert.equal(parsed.current.tempC, 10.7);
  assert.equal(parsed.current.humidityPct, 83);
  assert.equal(parsed.current.windKmh, 8.1);
  assert.equal(parsed.current.windDirectionCardinalPt, bearingToCardinalPt8(77));

  assert.equal(parsed.daily.length, 3);
  assert.equal(parsed.daily[0].isoDate, '2026-12-07');
  assert.equal(parsed.daily[0].tempMaxC, 16.5);
  assert.equal(parsed.daily[0].tempMinC, 10.5);
  assert.equal(parsed.daily[0].humidityMinPct, 60);
  assert.equal(parsed.daily[0].windMaxKmh, 25.5);
  assert.equal(parsed.daily[1].precipitationMm, 1.4);

  const sem0 = evaluateOperationalSemaphore({
    dateLabel: 'Hoje · Segunda-feira',
    isoDate: parsed.daily[0].isoDate,
    pirLevel: 1,
    tempMaxC: parsed.daily[0].tempMaxC,
    tempMinC: parsed.daily[0].tempMinC,
    tempCurrentC: parsed.current.tempC,
    humidityMinPct: parsed.daily[0].humidityMinPct,
    humidityCurrentPct: parsed.current.humidityPct,
    windKmh: Math.round(parsed.current.windKmh),
    windCurrentKmh: parsed.current.windKmh,
    windMaxKmh: parsed.daily[0].windMaxKmh,
    windDirectionCardinalPt: parsed.current.windDirectionCardinalPt,
    meteoLive: true,
  });
  assert.equal(sem0.tempCurrentC, 10.7);
  assert.equal(sem0.tempMaxC, 16.5);
  assert.equal(sem0.tempMinC, 10.5);
  assert.equal(sem0.humidityCurrentPct, 83);
  assert.equal(sem0.humidityMinPct, 60);
  assert.equal(sem0.windMaxKmh, 25.5);
  assert.equal(sem0.meteoLive, true);
});

test('buildInitialForecasts and buildFiveDaySafeWorkPlanner use dynamic Lisbon dates and seasonal/live meteorology', () => {
  const decRef = new Date('2026-12-07T15:00:00Z');
  const initial = buildInitialForecasts('1111', undefined, { lat: 38.7984, lon: -9.4621 }, decRef);
  assert.equal(initial.length, 3);
  assert.equal(initial[0].isoDate, '2026-12-07');
  assert.equal(initial[0].pirLevel, 1);
  assert.ok(initial[0].tempMaxC <= 18);
  assert.ok(!initial[0].dateLabel.includes('Sábado'));

  const planner = buildFiveDaySafeWorkPlanner({
    basePirToday: 1,
    basePirTomorrow: 1,
    basePirDay2: 1,
    referenceDate: decRef,
    lat: 38.7984,
    dailyMeteo: [
      { isoDate: '2026-12-07', tempMaxC: 16.5, humidityMinPct: 60, windMaxKmh: 25.5 },
      { isoDate: '2026-12-08', tempMaxC: 17.5, humidityMinPct: 56, windMaxKmh: 11.8 },
    ],
  });
  assert.equal(planner.length, 5);
  assert.equal(planner[0].tempMaxC, 17);
  assert.equal(planner[0].humidityMinPct, 60);
  assert.equal(planner[1].windMaxKmh, 12);
});
