import React from 'react';
import { Pause, Play, Sun, Wind, X } from 'lucide-react';
import {
  azimuthToCardinalPt,
  formatMinutesToClock,
  type SolarPositionSnapshot,
  type SolarSeasonPreset,
} from '../../lib/solarPosition.ts';
import type { LiveWindVectorSnapshot } from '../../lib/windVector.ts';

interface MapCompassRoseProps {
  solarOverlayEnabled: boolean;
  solarSnapshot: SolarPositionSnapshot;
  windOverlayEnabled: boolean;
  onToggleWindOverlay: () => void;
  windSnapshot: LiveWindVectorSnapshot;
  isLoadingWind?: boolean;
}

export const MapCompassRose: React.FC<MapCompassRoseProps> = ({
  solarOverlayEnabled,
  solarSnapshot,
  windOverlayEnabled,
  onToggleWindOverlay,
  windSnapshot,
  isLoadingWind = false,
}) => {
  const showSunPip = solarOverlayEnabled && solarSnapshot.isDaylight;
  const sunRad = ((solarSnapshot.azimuthDeg - 90) * Math.PI) / 180;
  const sunPipX = Number((32 + Math.cos(sunRad) * 26).toFixed(2));
  const sunPipY = Number((32 + Math.sin(sunRad) * 26).toFixed(2));

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="absolute right-3 top-[92px] sm:top-[64px] z-[955] flex flex-col items-end gap-1.5 select-none pointer-events-auto"
    >
      {/* Compass Rose (Rosa dos Ventos) with live Solar pip & Wind Vector needle */}
      <div
        data-testid="map-compass-rose"
        role="img"
        aria-label={`Rosa dos ventos orientada a Norte. Vento atual de ${windSnapshot.fromCardinalPt} para ${windSnapshot.toCardinalPt} a ${windSnapshot.speedKmh} quilómetros por hora${
          showSunPip
            ? `. Sol a ${Math.round(solarSnapshot.azimuthDeg)} graus (${solarSnapshot.cardinalPt})`
            : ''
        }`}
        title={`Rosa dos Ventos — Norte Geográfico · Vento ${windSnapshot.fromCardinalPt} → ${windSnapshot.toCardinalPt} (${windSnapshot.speedKmh} km/h)`}
        className="pointer-events-none rounded-full bg-slate-950/82 backdrop-blur-md border border-slate-600/80 shadow-lg p-1"
      >
        <svg width="60" height="60" viewBox="0 0 64 64" className="block">
          {/* Outer dial & subtle intercardinal crosshairs */}
          <circle
            cx="32"
            cy="32"
            r="26"
            fill="none"
            stroke="rgba(148,163,184,0.38)"
            strokeWidth="1"
          />
          <line
            x1="15"
            y1="15"
            x2="49"
            y2="49"
            stroke="rgba(148,163,184,0.28)"
            strokeWidth="0.9"
          />
          <line
            x1="49"
            y1="15"
            x2="15"
            y2="49"
            stroke="rgba(148,163,184,0.28)"
            strokeWidth="0.9"
          />

          {/* 4-point Compass Star */}
          <polygon points="32,12 36,32 32,29 28,32" fill="#EF4444" />
          <polygon points="32,52 36,32 32,35 28,32" fill="#E2E8F0" />
          <polygon points="52,32 32,28 35,32 32,36" fill="rgba(226,232,240,0.72)" />
          <polygon points="12,32 32,28 29,32 32,36" fill="rgba(226,232,240,0.72)" />

          {/* Live Wind Flow Vector Arrow across the compass dial (pointing in wind travel direction toDeg) */}
          <g
            transform={`rotate(${windSnapshot.toDeg} 32 32)`}
            opacity={windOverlayEnabled ? 0.96 : 0.45}
          >
            <line
              x1="32"
              y1="50"
              x2="32"
              y2="17"
              stroke={windSnapshot.vectorColorHex}
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <polygon
              points="32,11.5 27.5,20 32,17.8 36.5,20"
              fill={windSnapshot.vectorColorHex}
              stroke="#0F172A"
              strokeWidth="0.7"
            />
          </g>

          <circle cx="32" cy="32" r="2.6" fill="#0F172A" stroke="#F8FAFC" strokeWidth="1.2" />

          {/* Cardinal Labels */}
          <text
            x="32"
            y="9.5"
            textAnchor="middle"
            fill="#FCA5A5"
            fontSize="8.5"
            fontWeight="800"
            fontFamily="IBM Plex Mono, monospace"
          >
            N
          </text>
          <text
            x="32"
            y="60.5"
            textAnchor="middle"
            fill="#CBD5E1"
            fontSize="7.5"
            fontWeight="700"
            fontFamily="IBM Plex Mono, monospace"
          >
            S
          </text>
          <text
            x="57.5"
            y="34.5"
            textAnchor="middle"
            fill="#CBD5E1"
            fontSize="7.5"
            fontWeight="700"
            fontFamily="IBM Plex Mono, monospace"
          >
            E
          </text>
          <text
            x="6.5"
            y="34.5"
            textAnchor="middle"
            fill="#CBD5E1"
            fontSize="7.5"
            fontWeight="700"
            fontFamily="IBM Plex Mono, monospace"
          >
            O
          </text>

          {/* Live Solar Azimuth Indicator on Compass Bezel */}
          {showSunPip && (
            <g>
              <circle
                cx={sunPipX}
                cy={sunPipY}
                r="3.8"
                fill="#F59E0B"
                stroke="#FEF3C7"
                strokeWidth="1.2"
              />
            </g>
          )}
        </svg>
      </div>

      {/* Live Present-Moment Wind Vector Indicator & Map Streamline Toggle */}
      <button
        type="button"
        data-testid="map-live-wind-vector-hud"
        data-wind-from-deg={windSnapshot.fromDeg}
        data-wind-to-deg={windSnapshot.toDeg}
        aria-pressed={windOverlayEnabled}
        aria-label={`Vento atual ${windSnapshot.speedKmh} km/h de ${windSnapshot.fromCardinalPt} para ${windSnapshot.toCardinalPt}. Clique para ${windOverlayEnabled ? 'ocultar' : 'mostrar'} vetores no mapa.`}
        title={`${windSnapshot.sourceLabelPt}${windSnapshot.observedAtLocalTime ? ` (${windSnapshot.observedAtLocalTime})` : ''} · ${windSnapshot.beaufortLabelPt} · Clique para alternar vetores no mapa`}
        onClick={onToggleWindOverlay}
        className={`rounded-xl px-2.5 py-1.5 backdrop-blur-md border shadow-lg text-left transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] ${
          windOverlayEnabled
            ? 'bg-slate-950/88 border-sky-400/60 text-slate-100 hover:bg-slate-900/95'
            : 'bg-slate-950/70 border-slate-700/80 text-slate-400 hover:text-slate-200'
        }`}
      >
        <div className="flex items-center gap-2">
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            aria-hidden="true"
            className="shrink-0"
          >
            <circle
              cx="10"
              cy="10"
              r="9"
              fill="rgba(15,23,42,0.85)"
              stroke={windOverlayEnabled ? windSnapshot.vectorColorHex : '#64748B'}
              strokeWidth="1.2"
            />
            <g transform={`rotate(${windSnapshot.toDeg} 10 10)`}>
              <line
                x1="10"
                y1="15.5"
                x2="10"
                y2="5.5"
                stroke={windOverlayEnabled ? windSnapshot.vectorColorHex : '#94A3B8'}
                strokeWidth="2"
                strokeLinecap="round"
              />
              <polygon
                points="10,2.8 6.8,8 10,6.6 13.2,8"
                fill={windOverlayEnabled ? windSnapshot.vectorColorHex : '#94A3B8'}
              />
            </g>
          </svg>

          <div className="leading-tight font-mono tabular-nums">
            <div className="flex items-center gap-1 text-[11px] font-bold text-white whitespace-nowrap">
              <Wind className="w-3 h-3 text-[#38BDF8] shrink-0" aria-hidden="true" />
              <span>
                {isLoadingWind
                  ? 'A ler vento…'
                  : `${windSnapshot.speedKmh.toFixed(0)} km/h · ${windSnapshot.fromCardinalPt}→${windSnapshot.toCardinalPt}`}
              </span>
            </div>
            <div className="text-[10px] text-slate-300 whitespace-nowrap">
              Vetor {windSnapshot.toDeg}°
              {windSnapshot.observedAtLocalTime
                ? ` · ${windSnapshot.observedAtLocalTime}`
                : windSnapshot.isLive
                  ? ' · Agora'
                  : ' · Ref.'}
            </div>
          </div>
        </div>
      </button>
    </div>
  );
};

interface MapSolarControlHudProps {
  enabled: boolean;
  onToggleEnabled: () => void;
  minutesOfDay: number;
  onChangeMinutesOfDay: (minutes: number) => void;
  season: SolarSeasonPreset;
  onChangeSeason: (season: SolarSeasonPreset) => void;
  isPlaying: boolean;
  onTogglePlaying: () => void;
  solarSnapshot: SolarPositionSnapshot;
  anchorLabelPt: string;
  docked?: boolean;
  hideSliderPanel?: boolean;
}

const SEASON_OPTIONS: ReadonlyArray<{ id: SolarSeasonPreset; labelPt: string }> = [
  { id: 'SUMMER_SOLSTICE', labelPt: 'Verão' },
  { id: 'TODAY', labelPt: 'Hoje' },
  { id: 'EQUINOX', labelPt: 'Equinócio' },
  { id: 'WINTER_SOLSTICE', labelPt: 'Inverno' },
];

export const MapSolarControlHud: React.FC<MapSolarControlHudProps> = ({
  enabled,
  onToggleEnabled,
  minutesOfDay,
  onChangeMinutesOfDay,
  season,
  onChangeSeason,
  isPlaying,
  onTogglePlaying,
  solarSnapshot,
  anchorLabelPt,
  docked = false,
  hideSliderPanel = false,
}) => {
  const shadowDirPt = azimuthToCardinalPt(solarSnapshot.shadowAzimuthDeg);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto select-none"
    >
      {/* Bottom-left Solar Toggle Button beside Map Config Icons */}
      <button
        type="button"
        data-testid="map-solar-overlay-toggle-btn"
        aria-label="Alternar overlay de rotação solar sobre a habitação"
        aria-pressed={enabled}
        title={enabled ? 'Ocultar rotação solar' : 'Mostrar rotação solar sobre a casa'}
        onClick={onToggleEnabled}
        className={`${
          docked ? '' : 'absolute left-[66px] bottom-4 z-[960] '
        }min-h-[46px] min-w-[46px] rounded-2xl backdrop-blur-md border-2 shadow-lg flex items-center justify-center transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] ${
          enabled
            ? 'bg-[#D97706] text-white border-[#FDE68A] dark:bg-[#F59E0B] dark:text-slate-950 dark:border-[#0B0F17]'
            : 'bg-white/95 dark:bg-[#161E2E]/95 text-[#B45309] dark:text-[#FBBF24] border-[#B45309]/40 dark:border-[#F59E0B]/45 hover:bg-amber-50 dark:hover:bg-amber-950/40'
        }`}
      >
        <Sun className="w-5 h-5 stroke-[2.25]" aria-hidden="true" />
      </button>

      {enabled && !hideSliderPanel && (
        <div
          data-testid="map-solar-slider-panel"
          role="region"
          aria-label="Controlo da rotação solar em tempo real"
          className={`${
            docked
              ? 'absolute left-0 bottom-[54px] w-[min(376px,100%)]'
              : 'absolute left-3 right-3 bottom-[68px] sm:left-[122px] sm:right-auto sm:bottom-4 sm:w-[376px]'
          } z-[965] rounded-2xl bg-slate-950/90 backdrop-blur-md border border-amber-400/45 shadow-xl px-3.5 py-2.5 text-slate-100 space-y-2`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Sun className="w-4 h-4 text-[#FBBF24] shrink-0" aria-hidden="true" />
              <div className="min-w-0 leading-tight">
                <div className="text-xs font-bold text-white truncate">
                  Rotação Solar · {anchorLabelPt}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span
                data-testid="map-solar-clock-value"
                className="font-mono tabular-nums text-xs font-bold text-[#FDE68A] px-1.5"
              >
                {formatMinutesToClock(minutesOfDay)}
              </span>
              <button
                type="button"
                data-testid="map-solar-play-btn"
                onClick={onTogglePlaying}
                aria-label={isPlaying ? 'Pausar animação solar' : 'Reproduzir percurso solar'}
                title={isPlaying ? 'Pausar' : 'Animar percurso do sol'}
                className="min-h-[30px] min-w-[30px] rounded-lg bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/40 text-[#FDE68A] inline-flex items-center justify-center transition-colors"
              >
                {isPlaying ? (
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                data-testid="map-solar-close-btn"
                onClick={onToggleEnabled}
                aria-label="Fechar controlo solar"
                className="min-h-[30px] min-w-[30px] rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 inline-flex items-center justify-center transition-colors"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Real-time Solar Time Slider */}
          <div className="space-y-1">
            <input
              type="range"
              data-testid="map-solar-time-slider"
              aria-label="Hora da rotação solar sobre a habitação"
              min={330}
              max={1290}
              step={5}
              value={minutesOfDay}
              onChange={(ev) => onChangeMinutesOfDay(Number(ev.target.value))}
              className="w-full h-2 accent-[#F59E0B] cursor-pointer"
            />
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400">
              <button
                type="button"
                onClick={() => onChangeMinutesOfDay(solarSnapshot.sunriseMinutes)}
                className="hover:text-[#FDE68A] transition-colors"
              >
                Nascer {formatMinutesToClock(solarSnapshot.sunriseMinutes)}
              </button>
              <button
                type="button"
                onClick={() => onChangeMinutesOfDay(solarSnapshot.solarNoonMinutes)}
                className="hover:text-[#FDE68A] transition-colors"
              >
                Meio-dia {formatMinutesToClock(solarSnapshot.solarNoonMinutes)}
              </button>
              <button
                type="button"
                onClick={() => onChangeMinutesOfDay(solarSnapshot.sunsetMinutes)}
                className="hover:text-[#FDE68A] transition-colors"
              >
                Pôr {formatMinutesToClock(solarSnapshot.sunsetMinutes)}
              </button>
            </div>
          </div>

          {/* Season segmented switcher + live solar azimuth/elevation readout */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 border-t border-slate-800">
            <div
              role="group"
              aria-label="Época do ano para simulação solar"
              className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-900 border border-slate-800"
            >
              {SEASON_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`map-solar-season-${opt.id.toLowerCase()}`}
                  aria-pressed={season === opt.id}
                  onClick={() => onChangeSeason(opt.id)}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-colors whitespace-nowrap ${
                    season === opt.id
                      ? 'bg-[#F59E0B] text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {opt.labelPt}
                </button>
              ))}
            </div>

            <div
              data-testid="map-solar-telemetry"
              className="text-[10px] font-mono tabular-nums text-slate-300 whitespace-nowrap"
            >
              {solarSnapshot.isDaylight ? (
                <>
                  Az {Math.round(solarSnapshot.azimuthDeg)}° ({solarSnapshot.cardinalPt}) · Elev{' '}
                  {Math.round(solarSnapshot.elevationDeg)}° · Sombra {shadowDirPt}
                </>
              ) : (
                <>Sem sol direto (abaixo do horizonte)</>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
