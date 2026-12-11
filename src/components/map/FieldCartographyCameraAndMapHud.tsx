import React from 'react';
import { CameraOff, Lock, Navigation, Trash2 } from 'lucide-react';
import type { LatLon, ParcelRecord } from '../../types/domain.ts';
import type {
  ClinometerSightingMeasurement,
  ParcelPrivacyGeofenceEvaluation,
  SurveyElevationProfileSummary,
  SurveyStoppingPoint,
  WaypointNavigationGuidance,
} from '../../lib/fieldCartographyEngine.ts';
import type { FieldSurveyPhotoRecord } from '../../lib/fieldSurveyPhotoVault.ts';
import { wgs84ToPtTm06 } from '../../lib/spatialEngine.ts';

interface FieldCameraClinometerViewportProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  cameraActive: boolean;
  cameraErrorPt: string | null;
  geofence: ParcelPrivacyGeofenceEvaluation;
  clinometer: ClinometerSightingMeasurement;
  headingTrueNorthDeg: number;
  currentElevationM: number | null;
  elevationSourceLabelPt: string;
  guidance: WaypointNavigationGuidance | null;
  activeStop: SurveyStoppingPoint | null;
  nextStop: SurveyStoppingPoint | null;
  onToggleCamera: () => void;
}

export const FieldCameraClinometerViewport: React.FC<FieldCameraClinometerViewportProps> = ({
  videoRef,
  cameraActive,
  cameraErrorPt,
  geofence,
  clinometer,
  headingTrueNorthDeg,
  currentElevationM,
  elevationSourceLabelPt,
  guidance,
  activeStop,
  nextStop,
  onToggleCamera,
}) => {
  const pitchOffsetSvg = Math.max(-72, Math.min(72, Math.round((clinometer.clampedPitchDeg / 45) * 68)));
  const turnClampDeg = guidance ? Math.max(-180, Math.min(180, guidance.relativeTurnDeg)) : 0;

  return (
    <div
      data-testid="field-camera-clinometer-viewport"
      data-geofence-allowed={geofence.allowed ? 'true' : 'false'}
      className="relative w-full h-[290px] sm:h-[340px] rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 select-none"
    >
      {/* Live Rear Camera Feed (automatically blurred when outside +35m parcel privacy buffer) */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        aria-label="Visor da câmara traseira de cartografia no terreno"
        className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${
          cameraActive ? 'opacity-100' : 'opacity-0 pointer-events-none'
        } ${!geofence.allowed ? 'blur-xl scale-105 opacity-25' : ''}`}
      />

      {/* Synthetic High-Contrast Optical Reticle Backdrop when camera is off or unavailable */}
      {!cameraActive && (
        <div className="absolute inset-0 bg-gradient-to-b from-slate-900 via-slate-950 to-[#0B1D13]" />
      )}

      {/* Measured Contrast Scrim for Outdoor Sunlight Readability */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/65 pointer-events-none" />

      {/* Pure SVG Artificial Horizon, Clinometer Scale & Waypoint Bearing Reticle */}
      {geofence.allowed && (
        <svg
          viewBox="0 0 360 240"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          {/* Artificial Horizon Line shifted by live camera pitch */}
          <g transform={`translate(0 ${pitchOffsetSvg})`}>
            <line
              x1="44"
              y1="120"
              x2="142"
              y2="120"
              stroke="#4ADE80"
              strokeWidth="1.8"
              strokeDasharray="6 3"
            />
            <line
              x1="218"
              y1="120"
              x2="316"
              y2="120"
              stroke="#4ADE80"
              strokeWidth="1.8"
              strokeDasharray="6 3"
            />
            <text
              x="46"
              y="114"
              fill="#4ADE80"
              fontSize="9"
              fontFamily="monospace"
              fontWeight="bold"
            >
              0° HORIZONTE
            </text>
          </g>

          {/* Pitch Ladder Marks (+15°, -15°) */}
          <line x1="164" y1="84" x2="196" y2="84" stroke="rgba(248,250,252,0.45)" strokeWidth="1" />
          <line x1="164" y1="156" x2="196" y2="156" stroke="rgba(248,250,252,0.45)" strokeWidth="1" />

          {/* Central Optical Sighting Crosshair */}
          <circle cx="180" cy="120" r="24" fill="none" stroke="#FACC15" strokeWidth="1.8" />
          <circle cx="180" cy="120" r="2.5" fill="#FACC15" />
          <line x1="142" y1="120" x2="164" y2="120" stroke="#FACC15" strokeWidth="1.8" />
          <line x1="196" y1="120" x2="218" y2="120" stroke="#FACC15" strokeWidth="1.8" />
          <line x1="180" y1="82" x2="180" y2="104" stroke="#FACC15" strokeWidth="1.8" />
          <line x1="180" y1="136" x2="180" y2="158" stroke="#FACC15" strokeWidth="1.8" />

          {/* Waypoint Direction Pointer on Outer Ring */}
          {guidance && (
            <g transform={`rotate(${turnClampDeg} 180 120)`}>
              <polygon points="180,74 174,85 186,85" fill="#22C55E" />
            </g>
          )}
        </svg>
      )}

      {/* Top Overlay: Azimuth, Elevation & Camera Toggle */}
      <div className="absolute top-2.5 left-3 right-3 flex items-center justify-between gap-2 text-xs text-slate-100">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
          <span className="font-bold text-[#4ADE80]">Az {Math.round(headingTrueNorthDeg)}° N</span>
          <span aria-hidden="true" className="text-slate-400">
            ·
          </span>
          <span>
            Cota {currentElevationM !== null ? `${currentElevationM.toFixed(1)} m` : 'n/d'}
          </span>
          <span aria-hidden="true" className="text-slate-400 hidden sm:inline">
            ·
          </span>
          <span className="text-[11px] text-slate-300 hidden sm:inline">
            {elevationSourceLabelPt}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleCamera}
          className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <CameraOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{cameraActive ? 'Desligar Câmara' : 'Ligar Câmara'}</span>
        </button>
      </div>

      {/* Strict Privacy Geofence Lock Overlay (> 35m outside parcel boundary) */}
      {!geofence.allowed && (
        <div
          role="alert"
          data-testid="field-privacy-lock-overlay"
          className="absolute inset-x-3 top-14 bottom-14 rounded-2xl bg-slate-950/92 border border-rose-500/80 p-4 flex flex-col items-center justify-center text-center space-y-2"
        >
          <div className="w-10 h-10 rounded-xl bg-rose-950/80 border border-rose-500/60 flex items-center justify-center text-rose-400">
            <Lock className="w-5 h-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-bold text-white">
            Salvaguarda de Privacidade Ativa (&gt; {geofence.authorizedBufferM} m fora do terreno)
          </p>
          <p className="text-xs text-slate-300 max-w-md leading-relaxed">
            {geofence.privacyLockReasonPt}
          </p>
          <div className="inline-flex items-center gap-2 text-xs font-mono font-bold text-[#FBBF24] tabular-nums">
            <Navigation className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              Regresse rumo a {geofence.returnCardinalPt} ({geofence.returnAzimuthDeg}°)
            </span>
          </div>
        </div>
      )}

      {/* Bottom Overlay: Real-Time Clinometer Slope, DL 82/2021 Class & Sighting Target */}
      {geofence.allowed && (
        <div className="absolute bottom-2.5 left-3 right-3 flex flex-col sm:flex-row sm:items-end justify-between gap-1.5 text-xs text-white">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
              <span
                data-testid="field-clinometer-slope-readout"
                className="text-base font-bold text-[#FACC15]"
              >
                Declive {clinometer.absSlopePct.toFixed(1)}% ({clinometer.clampedPitchDeg > 0 ? '+' : ''}
                {clinometer.clampedPitchDeg.toFixed(1)}°)
              </span>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="font-semibold text-slate-100">
                {clinometer.dl82Class.codePt} ({clinometer.directionLabelPt})
              </span>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="text-slate-300">ΔZ {clinometer.deltaZM > 0 ? '+' : ''}{clinometer.deltaZM} m</span>
            </div>
            <p className="text-[11px] text-slate-300 truncate">
              {activeStop && nextStop
                ? `Visada ${activeStop.code} → ${nextStop.code} (${clinometer.horizontalDistanceM} m) · ${clinometer.dl82Class.machineryRulePt}`
                : activeStop
                  ? `Ponto ativo: ${activeStop.labelPt} · ${clinometer.dl82Class.machineryRulePt}`
                  : 'Aponte a mira ao próximo marco à altura dos olhos para medir o declive'}
            </p>
          </div>
          {cameraErrorPt && (
            <span className="text-[11px] text-amber-300 shrink-0">{cameraErrorPt}</span>
          )}
        </div>
      )}
    </div>
  );
};

interface FieldTacticalStoppingMapSvgProps {
  parcel: ParcelRecord;
  stoppingPoints: ReadonlyArray<SurveyStoppingPoint>;
  activeStopIndex: number;
  positionWgs84: LatLon;
  headingTrueNorthDeg: number;
  geofence: ParcelPrivacyGeofenceEvaluation;
  closeLoop: boolean;
  onSelectStopIndex: (idx: number) => void;
}

export const FieldTacticalStoppingMapSvg: React.FC<FieldTacticalStoppingMapSvgProps> = ({
  parcel,
  stoppingPoints,
  activeStopIndex,
  positionWgs84,
  headingTrueNorthDeg,
  geofence,
  closeLoop,
  onSelectStopIndex,
}) => {
  const parcelPts3763 = parcel.vertices.map(wgs84ToPtTm06);
  const stopPts3763 = stoppingPoints.map((s) => ({
    stop: s,
    pt: wgs84ToPtTm06(s.effectiveWgs84),
  }));
  const user3763 = wgs84ToPtTm06(positionWgs84);

  const allCoords = [
    ...parcelPts3763,
    ...stopPts3763.map((s) => s.pt),
    user3763,
  ];

  let minX = user3763.x - 45;
  let maxX = user3763.x + 45;
  let minY = user3763.y - 45;
  let maxY = user3763.y + 45;

  if (allCoords.length > 0) {
    minX = Math.min(...allCoords.map((c) => c.x)) - 42;
    maxX = Math.max(...allCoords.map((c) => c.x)) + 42;
    minY = Math.min(...allCoords.map((c) => c.y)) - 42;
    maxY = Math.max(...allCoords.map((c) => c.y)) + 42;
  }

  const spanX = Math.max(40, maxX - minX);
  const spanY = Math.max(40, maxY - minY);
  const svgW = 360;
  const svgH = 216;
  const scale = Math.min((svgW - 36) / spanX, (svgH - 36) / spanY);
  const offsetX = (svgW - spanX * scale) / 2;
  const offsetY = (svgH - spanY * scale) / 2;

  const toSvg = (pt: { x: number; y: number }) => ({
    x: Number((offsetX + (pt.x - minX) * scale).toFixed(1)),
    y: Number((svgH - offsetY - (pt.y - minY) * scale).toFixed(1)),
  });

  const parcelPolyPoints = parcelPts3763
    .map((p) => {
      const s = toSvg(p);
      return `${s.x},${s.y}`;
    })
    .join(' ');

  const surveyedPathPoints = stopPts3763
    .map((s) => {
      const sv = toSvg(s.pt);
      return `${sv.x},${sv.y}`;
    })
    .join(' ');

  const userSvg = toSvg(user3763);
  const bufferStrokeWidth = Math.max(4, Math.min(36, Math.round(geofence.authorizedBufferM * scale * 2)));

  return (
    <div
      data-testid="field-tactical-stopping-map"
      className="space-y-2.5"
    >
      <div className="relative w-full h-[230px] rounded-2xl overflow-hidden bg-[#0E1A14] border border-slate-800">
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full h-full"
          role="img"
          aria-label="Mapa tático dos pontos de paragem e limite de privacidade de 35 metros"
        >
          {/* Authorized +35m Privacy Envelope around Parcel */}
          {parcelPts3763.length >= 3 && (
            <polygon
              points={parcelPolyPoints}
              fill="none"
              stroke="rgba(34, 197, 94, 0.14)"
              strokeWidth={bufferStrokeWidth}
              strokeLinejoin="round"
            />
          )}

          {/* Base Parcel Polygon */}
          {parcelPts3763.length >= 3 && (
            <polygon
              points={parcelPolyPoints}
              fill="rgba(34, 197, 94, 0.16)"
              stroke="#4ADE80"
              strokeWidth="1.6"
              strokeDasharray="4 2"
            />
          )}

          {/* Active Element / Boundary Stopping-Point Path */}
          {stopPts3763.length >= 2 &&
            (closeLoop && stopPts3763.length >= 3 ? (
              <polygon
                points={surveyedPathPoints}
                fill="rgba(250, 204, 21, 0.12)"
                stroke="#FACC15"
                strokeWidth="2"
              />
            ) : (
              <polyline
                points={surveyedPathPoints}
                fill="none"
                stroke="#FACC15"
                strokeWidth="2"
              />
            ))}

          {/* Stopping Points (Pontos de Paragem) */}
          {stopPts3763.map(({ stop, pt }, idx) => {
            const sv = toSvg(pt);
            const isActive = idx === activeStopIndex;
            return (
              <g key={stop.id}>
                <circle
                  cx={sv.x}
                  cy={sv.y}
                  r={isActive ? 9 : 6.5}
                  fill={stop.visited ? '#22C55E' : isActive ? '#FACC15' : '#1E293B'}
                  stroke="#FFFFFF"
                  strokeWidth={isActive ? 2.2 : 1.3}
                />
                <text
                  x={sv.x}
                  y={sv.y - 11}
                  textAnchor="middle"
                  fill={isActive ? '#FDE68A' : '#E2E8F0'}
                  fontSize="9.5"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  {stop.code}
                </text>
              </g>
            );
          })}

          {/* Live User GPS Marker + True North Heading Vector */}
          <g transform={`translate(${userSvg.x} ${userSvg.y})`}>
            <g transform={`rotate(${headingTrueNorthDeg})`}>
              <polygon points="0,-16 -6,-3 6,-3" fill={geofence.allowed ? '#38BDF8' : '#F43F5E'} />
            </g>
            <circle
              cx="0"
              cy="0"
              r="5.5"
              fill={geofence.allowed ? '#0284C7' : '#DC2626'}
              stroke="#FFFFFF"
              strokeWidth="2"
            />
          </g>
        </svg>

        <div className="absolute bottom-2 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300 font-mono tabular-nums pointer-events-none">
          <span>Faixa verde exterior: margem privacidade +{geofence.authorizedBufferM} m</span>
          <span>
            M {Math.round(geofence.positionPtTm06.x)} · P {Math.round(geofence.positionPtTm06.y)}
          </span>
        </div>
      </div>

      {/* Accessible Touch-Friendly Stopping Point Selector Strip (min-h-[44px]) */}
      {stoppingPoints.length > 0 ? (
        <div
          role="list"
          aria-label="Pontos de paragem demarcados"
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          {stoppingPoints.map((stop, idx) => {
            const active = idx === activeStopIndex;
            return (
              <button
                key={stop.id}
                type="button"
                data-testid={`field-stop-select-${stop.code}`}
                onClick={() => onSelectStopIndex(idx)}
                className={`min-h-[44px] px-3 py-1.5 rounded-xl border text-xs font-mono tabular-nums whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#14532D] text-white border-[#14532D] dark:bg-[#22C55E] dark:text-slate-950 dark:border-[#22C55E] font-bold'
                    : stop.visited
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                      : 'bg-white dark:bg-[#161E2E] text-slate-700 dark:text-slate-200 border-slate-300 dark:border-[#263248]'
                }`}
              >
                {stop.code}
                {stop.visited ? ' ✓' : ''}
                {stop.elevationM !== null ? ` · ${Math.round(stop.elevationM)}m` : ''}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Nenhum ponto marcado ainda para este novo elemento — caminhe até ao primeiro canto e toque em{' '}
          <strong>Marcar Ponto Aqui</strong>.
        </p>
      )}
    </div>
  );
};

interface FieldElevationAndPhotosPanelProps {
  profile: SurveyElevationProfileSummary;
  photos: ReadonlyArray<FieldSurveyPhotoRecord>;
  onDeletePhoto: (photoId: string) => void;
}

export const FieldElevationAndPhotosPanel: React.FC<FieldElevationAndPhotosPanelProps> = ({
  profile,
  photos,
  onDeletePhoto,
}) => {
  return (
    <div
      data-testid="field-elevation-and-photos-panel"
      className="space-y-4 max-h-[320px] overflow-y-auto pr-1"
    >
      <div className="grid grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3">
          <span className="text-slate-500 dark:text-slate-400">Cota Mín / Máx</span>
          <p className="mt-1 font-mono font-bold text-sm tabular-nums text-slate-900 dark:text-white">
            {profile.minElevationM} – {profile.maxElevationM} m
          </p>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Desnível ΔZ {profile.reliefM} m
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3">
          <span className="text-slate-500 dark:text-slate-400">Declive Médio</span>
          <p className="mt-1 font-mono font-bold text-sm tabular-nums text-slate-900 dark:text-white">
            {profile.weightedAvgSlopePct}%
          </p>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Máx. troço {profile.maxSegmentSlopePct}%
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3">
          <span className="text-slate-500 dark:text-slate-400">DL n.º 82/2021</span>
          <p className="mt-1 font-bold text-sm text-slate-900 dark:text-white">
            {profile.dominantDl82Class.codePt}
          </p>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {profile.dominantDl82Class.labelPt}
          </span>
        </div>
      </div>

      {profile.segments.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-[#263248] overflow-hidden">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-400">
              <tr>
                <th className="px-3 py-2 font-semibold">Troço</th>
                <th className="px-3 py-2 font-semibold">Dist.</th>
                <th className="px-3 py-2 font-semibold">ΔZ</th>
                <th className="px-3 py-2 font-semibold">Declive</th>
                <th className="px-3 py-2 font-semibold">Classe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#263248] bg-white dark:bg-[#161E2E]">
              {profile.segments.map((seg) => (
                <tr key={`${seg.fromCode}-${seg.toCode}`}>
                  <td className="px-3 py-2 font-mono font-semibold text-slate-900 dark:text-white">
                    {seg.fromCode} → {seg.toCode}
                  </td>
                  <td className="px-3 py-2 font-mono text-slate-700 dark:text-slate-300">
                    {seg.distanceM} m
                  </td>
                  <td className="px-3 py-2 font-mono text-slate-700 dark:text-slate-300">
                    {seg.deltaZM > 0 ? '+' : ''}
                    {seg.deltaZM} m
                  </td>
                  <td className="px-3 py-2 font-mono font-bold text-slate-900 dark:text-white">
                    {seg.slopePct}%
                  </td>
                  <td className="px-3 py-2 text-slate-700 dark:text-slate-300">
                    {seg.dl82Class.codePt}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-900 dark:text-white">
            Fotografias Georreferenciadas no Dispositivo ({photos.length})
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            Cofre local IndexedDB · Sem EXIF pessoal
          </span>
        </div>

        {photos.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Nenhuma fotografia capturada ainda neste terreno. Utilize o botão Fotografar junto de cada ponto de paragem.
          </p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {photos.map((ph) => (
              <div
                key={ph.id}
                data-testid={`field-saved-photo-${ph.stoppingPointCode}`}
                className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] overflow-hidden"
              >
                <img
                  src={ph.imageDataUrl}
                  alt={`Registo fotográfico no ponto ${ph.stoppingPointCode}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-24 object-cover bg-slate-900"
                />
                <div className="p-2 flex items-center justify-between gap-1 text-[11px]">
                  <div className="min-w-0 font-mono tabular-nums">
                    <p className="font-bold text-slate-900 dark:text-white truncate">
                      {ph.stoppingPointCode} · {ph.clinometerSlopePct}%
                    </p>
                    <p className="text-slate-500 dark:text-slate-400 truncate">
                      Az {ph.azimuthTrueNorthDeg}°{ph.elevationM !== null ? ` · ${ph.elevationM}m` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Apagar fotografia do ponto ${ph.stoppingPointCode}`}
                    onClick={() => onDeletePhoto(ph.id)}
                    className="min-h-[36px] min-w-[36px] rounded-lg text-slate-500 hover:text-[#DC2626] dark:text-slate-400 dark:hover:text-rose-400 inline-flex items-center justify-center shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
