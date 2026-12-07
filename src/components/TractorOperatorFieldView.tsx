import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Compass,
  Navigation,
  RefreshCw,
  ShieldAlert,
  Trees,
  WifiOff,
} from 'lucide-react';
import type { LatLon, TractorOperatorWorkLinkRecord } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import {
  drainOfflineTractorCompletions,
  enqueueOfflineTractorCompletion,
  evaluateOperatorGpsProximityToBoundary,
  isTractorOperatorLinkExpired,
  loadTractorBriefingOffline,
  saveTractorBriefingOffline,
} from '../lib/tractorOperatorLinkEngine.ts';

interface TractorOperatorFieldViewProps {
  signedToken: string;
  onExitToApp?: () => void;
}

export const TractorOperatorFieldView: React.FC<TractorOperatorFieldViewProps> = ({
  signedToken,
  onExitToApp,
}) => {
  const [record, setRecord] = useState<TractorOperatorWorkLinkRecord | null>(() =>
    loadTractorBriefingOffline(signedToken)
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [offlineCached, setOfflineCached] = useState<boolean>(false);
  const [operatorPos, setOperatorPos] = useState<LatLon | null>(null);
  const [notesPt, setNotesPt] = useState(
    'Faixa roçada (<= 20 cm), desramação até 4 m concluída e sobreiros/azinheiras respeitados.'
  );
  const [azimuthDeg, setAzimuthDeg] = useState<number>(180);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [statusFeedbackPt, setStatusFeedbackPt] = useState<string | null>(null);

  const loadBriefing = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await authFetch(
        `/api/operator-links/${encodeURIComponent(signedToken)}`
      );
      if (!resp.ok) {
        const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
        const cached = loadTractorBriefingOffline(signedToken);
        if (cached && !isTractorOperatorLinkExpired(cached)) {
          setRecord(cached);
          setOfflineCached(true);
          setLoading(false);
          return;
        }
        setErrorMsg(
          errJson.error ||
            'Link temporário de 48 horas inválido ou expirado. Peça ao proprietário para gerar nova guia.'
        );
        setLoading(false);
        return;
      }
      const data = (await resp.json()) as TractorOperatorWorkLinkRecord;
      saveTractorBriefingOffline(data);
      setRecord(data);
      setOfflineCached(false);
    } catch {
      const cached = loadTractorBriefingOffline(signedToken);
      if (cached && !isTractorOperatorLinkExpired(cached)) {
        setRecord(cached);
        setOfflineCached(true);
      } else {
        setErrorMsg(
          'Sem ligação à rede móvel e sem guia guardada em memória offline neste telemóvel.'
        );
      }
    } finally {
      setLoading(false);
    }
  }, [signedToken]);

  useEffect(() => {
    void loadBriefing();
  }, [loadBriefing]);

  // Flush queued completions automatically when network returns
  useEffect(() => {
    const syncPending = async () => {
      const pending = drainOfflineTractorCompletions();
      if (pending.length === 0) return;
      for (const item of pending) {
        try {
          await authFetch(
            `/api/operator-links/${encodeURIComponent(item.signedToken)}/complete`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                lat: item.lat,
                lon: item.lon,
                azimuthDeg: item.azimuthDeg,
                notesPt: item.notesPt,
                imageDataUrl: item.imageDataUrl,
              }),
            }
          );
        } catch {
          enqueueOfflineTractorCompletion(item);
        }
      }
    };
    window.addEventListener('online', syncPending);
    return () => window.removeEventListener('online', syncPending);
  }, []);

  const handleLocateGps = () => {
    if (!navigator.geolocation) {
      if (record?.boundaryPolygonWgs84[0]) {
        setOperatorPos(record.boundaryPolygonWgs84[0]);
      }
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setOperatorPos({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      () => {
        if (record?.boundaryPolygonWgs84[0]) {
          setOperatorPos(record.boundaryPolygonWgs84[0]);
        }
      },
      { enableHighAccuracy: true, timeout: 6000 }
    );
  };

  const proximity = useMemo(() => {
    if (!record || !operatorPos) return null;
    return evaluateOperatorGpsProximityToBoundary({
      operatorPosition: operatorPos,
      boundaryPolygonWgs84: record.boundaryPolygonWgs84,
      treeDirectives: record.treeDirectives,
    });
  }, [record, operatorPos]);

  const svgGeometry = useMemo(() => {
    if (!record || record.boundaryPolygonWgs84.length < 3) return null;
    const allPts = [
      ...record.boundaryPolygonWgs84,
      ...record.fgcOuterRingWgs84,
      ...record.buildingFootprintWgs84,
      ...record.treeDirectives.map((t) => ({ lat: t.lat, lon: t.lon })),
    ];
    const lats = allPts.map((p) => p.lat);
    const lons = allPts.map((p) => p.lon);
    const minLat = Math.min(...lats) - 0.00025;
    const maxLat = Math.max(...lats) + 0.00025;
    const minLon = Math.min(...lons) - 0.00025;
    const maxLon = Math.max(...lons) + 0.00025;
    const w = 520;
    const h = 300;
    const project = (pt: LatLon) => {
      const x = ((pt.lon - minLon) / Math.max(1e-6, maxLon - minLon)) * (w - 40) + 20;
      const y = h - (((pt.lat - minLat) / Math.max(1e-6, maxLat - minLat)) * (h - 40) + 20);
      return { x, y };
    };
    const toPointsAttr = (poly: LatLon[]) =>
      poly
        .map(project)
        .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
        .join(' ');

    return {
      w,
      h,
      project,
      boundaryPoints: toPointsAttr(record.boundaryPolygonWgs84),
      fgcPoints: toPointsAttr(record.fgcOuterRingWgs84),
      buildingPoints:
        record.buildingFootprintWgs84.length >= 3
          ? toPointsAttr(record.buildingFootprintWgs84)
          : null,
    };
  }, [record]);

  const handleCompleteWork = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!record) return;
    setSubmitting(true);
    setStatusFeedbackPt(null);
    const fallbackCenter = record.boundaryPolygonWgs84[0] ?? { lat: 39.8, lon: -8.1 };
    const coords = operatorPos ?? fallbackCenter;

    try {
      const resp = await authFetch(
        `/api/operator-links/${encodeURIComponent(signedToken)}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lat: coords.lat,
            lon: coords.lon,
            azimuthDeg,
            notesPt,
          }),
        }
      );
      if (resp.ok) {
        const json = (await resp.json()) as { record: TractorOperatorWorkLinkRecord };
        saveTractorBriefingOffline(json.record);
        setRecord(json.record);
        setStatusFeedbackPt(
          'Conclusão georreferenciada registada com sucesso e disponível para o Auto Digital do proprietário.'
        );
      } else {
        throw new Error('offline-fallback');
      }
    } catch {
      enqueueOfflineTractorCompletion({
        signedToken,
        lat: coords.lat,
        lon: coords.lon,
        azimuthDeg,
        notesPt,
        queuedAtIso: new Date().toISOString(),
      });
      setStatusFeedbackPt(
        'Sem rede 4G no mato: registo guardado na fila offline do telemóvel — será enviado automaticamente assim que recuperar sinal.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const blueTrees =
    record?.treeDirectives.filter((d) => d.action === 'PROTECTED_DO_NOT_CUT_BLUE') ?? [];
  const redTrees =
    record?.treeDirectives.filter((d) => d.action === 'THIN_OR_PRUNE_RED') ?? [];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="flex items-center justify-between gap-8 px-6 py-4 border-b border-slate-800 bg-slate-900">
        <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          FaixaSegura Campo
        </span>
        <div className="hidden md:flex items-center gap-4 text-xs text-slate-400">
          <span>Guia Operacional 48h Sem Conta</span>
          <span aria-hidden="true">·</span>
          <span>Zero Dados Fiscais (RGPD)</span>
          {offlineCached && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300 inline-flex items-center gap-1">
                <WifiOff className="w-3.5 h-3.5" /> Modo Offline Ativo
              </span>
            </>
          )}
        </div>
        {onExitToApp ? (
          <button
            type="button"
            onClick={onExitToApp}
            className="px-4 py-2 text-xs font-medium bg-slate-800 text-slate-100 rounded-lg hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
          >
            Voltar à Plataforma
          </button>
        ) : (
          <a
            href="/"
            className="px-4 py-2 text-xs font-medium bg-slate-800 text-slate-100 rounded-lg hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
          >
            Abrir FaixaSegura
          </a>
        )}
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {loading && (
          <div className="p-6 rounded-xl border border-slate-800 bg-slate-900 text-sm text-slate-300 flex items-center gap-3">
            <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
            <span>A carregar geometria operacional e árvores protegidas para uso offline...</span>
          </div>
        )}

        {!loading && errorMsg && (
          <div className="p-6 rounded-xl border border-red-800/70 bg-red-950/40 space-y-3">
            <div className="flex items-center gap-2 text-red-300 font-semibold">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <span>Guia Temporária Indisponível</span>
            </div>
            <p className="text-sm text-slate-200">{errorMsg}</p>
          </div>
        )}

        {!loading && record && (
          <>
            <section className="p-6 rounded-xl border border-slate-800 bg-slate-900 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-xs text-slate-400 tabular-nums">
                    {record.parish} · {record.municipality} · DICOFRE {record.dicofre} · Expira{' '}
                    {new Date(record.expiresAtIso).toLocaleString('pt-PT')}
                  </div>
                  <h1 className="text-2xl font-bold text-white">{record.parcelLabel}</h1>
                  <p className="text-sm text-slate-300">
                    Destinatário: {record.operatorLabelPt} · Estado:{' '}
                    {record.status === 'COMPLETED' ? 'Concluído no Terreno' : 'Pronto para Execução'}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleLocateGps}
                    className="px-4 py-2.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Navigation className="w-4 h-4" />
                    Verificar Posição GPS no Terreno
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-3 border-t border-slate-800 text-sm tabular-nums">
                <div>
                  <div className="text-xs text-slate-400">Faixa Obrigatória</div>
                  <div className="text-lg font-bold text-white">
                    {record.mandatoryCleanAreaM2.toLocaleString('pt-PT')} m²
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Raio Legal FGC</div>
                  <div className="text-lg font-bold text-white">{record.outerBufferRadiusM} m</div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Declive Médio</div>
                  <div className="text-lg font-bold text-white">{record.avgSlopePct}%</div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Escudos Azuis ICNF</div>
                  <div className="text-lg font-bold text-sky-300">{blueTrees.length}</div>
                </div>
              </div>

              {proximity && (
                <div
                  className={`p-4 rounded-lg border text-sm tabular-nums ${
                    proximity.protectedTreeWarningPt
                      ? 'border-sky-500 bg-sky-950/60 text-sky-100'
                      : 'border-slate-700 bg-slate-950 text-slate-200'
                  }`}
                >
                  <div className="font-semibold">
                    Distância à estrema cadastral: {proximity.nearestBoundaryMeter} m
                    {proximity.nearestProtectedTreeMeter !== null &&
                      ` · Árvore protegida mais próxima: ${proximity.nearestProtectedTreeMeter} m`}
                  </div>
                  {proximity.protectedTreeWarningPt && (
                    <p className="mt-1 text-sky-200 font-semibold">
                      {proximity.protectedTreeWarningPt}
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Offline Vector Sketch of Boundary, 50m/100m Ring & Red/Blue Tree Directives */}
            {svgGeometry && (
              <section className="p-6 rounded-xl border border-slate-800 bg-slate-900 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-white">
                    Croqui Vetorial Offline — Estrema, Faixa {record.outerBufferRadiusM} m e Árvores Assinaladas
                  </h2>
                  <div className="text-xs text-slate-400">
                     tracejado amarelo = Estrema · vermelho = Cortar/Desramar · azul = PROIBIDO CORTAR
                  </div>
                </div>
                <div className="rounded-lg bg-slate-950 border border-slate-800 overflow-hidden">
                  <svg
                    viewBox={`0 0 ${svgGeometry.w} ${svgGeometry.h}`}
                    className="w-full h-64 sm:h-72"
                    role="img"
                    aria-label="Mapa vetorial offline para operador de trator"
                  >
                    <polygon
                      points={svgGeometry.fgcPoints}
                      fill="rgba(245, 158, 11, 0.10)"
                      stroke="#f59e0b"
                      strokeWidth="1.5"
                      strokeDasharray="6 4"
                    />
                    <polygon
                      points={svgGeometry.boundaryPoints}
                      fill="rgba(16, 185, 129, 0.14)"
                      stroke="#34d399"
                      strokeWidth="2.2"
                    />
                    {svgGeometry.buildingPoints && (
                      <polygon
                        points={svgGeometry.buildingPoints}
                        fill="rgba(248, 250, 252, 0.85)"
                        stroke="#0f172a"
                        strokeWidth="1.5"
                      />
                    )}
                    {record.treeDirectives.map((t) => {
                      const pt = svgGeometry.project({ lat: t.lat, lon: t.lon });
                      const isBlue = t.action === 'PROTECTED_DO_NOT_CUT_BLUE';
                      return (
                        <g key={t.id}>
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={isBlue ? 9 : 7}
                            fill={isBlue ? '#0284c7' : '#dc2626'}
                            stroke="#ffffff"
                            strokeWidth="2"
                          />
                          <text
                            x={pt.x + 12}
                            y={pt.y + 4}
                            fill={isBlue ? '#7dd3fc' : '#fca5a5'}
                            fontSize="10"
                            fontWeight="bold"
                          >
                            {isBlue ? 'PROIBIDO CORTAR' : 'DESRAMAR'}
                          </text>
                        </g>
                      );
                    })}
                    {operatorPos && (() => {
                      const op = svgGeometry.project(operatorPos);
                      return (
                        <circle
                          cx={op.x}
                          cy={op.y}
                          r={7}
                          fill="#22c55e"
                          stroke="#ffffff"
                          strokeWidth="2.5"
                        />
                      );
                    })()}
                  </svg>
                </div>
              </section>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <section className="p-6 rounded-xl border border-sky-800/70 bg-slate-900 space-y-3">
                <div className="flex items-center gap-2 text-sky-300 font-semibold">
                  <ShieldAlert className="w-5 h-5 shrink-0" />
                  <h2>Escudos Azuis — PROIBIDO CORTAR ({blueTrees.length})</h2>
                </div>
                <div className="space-y-3 text-sm">
                  {blueTrees.map((item) => (
                    <div key={item.id} className="pt-2 border-t border-slate-800">
                      <div className="font-semibold text-sky-200">{item.labelPt}</div>
                      <p className="text-xs text-slate-300 mt-0.5">{item.detailPt}</p>
                      <div className="text-xs text-slate-400 font-mono tabular-nums mt-1">
                        GPS: {item.lat.toFixed(5)}, {item.lon.toFixed(5)}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="p-6 rounded-xl border border-red-900/70 bg-slate-900 space-y-3">
                <div className="flex items-center gap-2 text-red-300 font-semibold">
                  <Trees className="w-5 h-5 shrink-0" />
                  <h2>Marcações Vermelhas — Desbastar / Desramar ({redTrees.length})</h2>
                </div>
                <div className="space-y-3 text-sm">
                  {redTrees.map((item) => (
                    <div key={item.id} className="pt-2 border-t border-slate-800">
                      <div className="font-semibold text-red-200">{item.labelPt}</div>
                      <p className="text-xs text-slate-300 mt-0.5">{item.detailPt}</p>
                      <div className="text-xs text-slate-400 font-mono tabular-nums mt-1">
                        GPS: {item.lat.toFixed(5)}, {item.lon.toFixed(5)}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            {/* Geotagged Completion Submission */}
            <section className="p-6 rounded-xl border border-slate-800 bg-slate-900 space-y-4">
              <div className="flex items-center gap-2">
                <Camera className="w-5 h-5 text-emerald-400 shrink-0" />
                <h2 className="text-base font-semibold text-white">
                  Confirmar Trabalho Concluído (Envia Evidência para o Auto Digital do Proprietário)
                </h2>
              </div>
              <form onSubmit={handleCompleteWork} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <label className="block space-y-1 text-xs text-slate-300 sm:col-span-2">
                    <span>Resumo da intervenção executada</span>
                    <input
                      type="text"
                      value={notesPt}
                      onChange={(e) => setNotesPt(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                      required
                    />
                  </label>
                  <label className="block space-y-1 text-xs text-slate-300">
                    <span className="inline-flex items-center gap-1">
                      <Compass className="w-3.5 h-3.5" /> Azimute da foto (°)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={360}
                      value={azimuthDeg}
                      onChange={(e) => setAzimuthDeg(Number(e.target.value) || 180)}
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white tabular-nums"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <span className="text-xs text-slate-400">
                    Sem registo de conta: este registo associa hora, GPS e orientação diretamente ao processo de obra.
                  </span>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2.5 text-sm font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {submitting ? 'A registar conclusão...' : 'Registar Conclusão no Terreno'}
                  </button>
                </div>
              </form>

              {statusFeedbackPt && (
                <div className="p-3.5 rounded-lg border border-emerald-700/60 bg-emerald-950/40 text-sm text-emerald-200">
                  {statusFeedbackPt}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
};
