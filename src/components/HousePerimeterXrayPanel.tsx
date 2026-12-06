import React, { useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, ScanSearch, Upload } from 'lucide-react';
import type {
  HouseCornerCardinal,
  HouseMicroHazardsAuditResult,
  HousePerimeterMicroHazardDetection,
  ParcelRecord,
} from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface HousePerimeterXrayPanelProps {
  parcel: ParcelRecord;
  onSyncCasaSeguraFlags?: (flags: {
    firewoodAndGasOver10m: boolean;
    nonCombustibleZone0to2m: boolean;
  }) => void;
}

const CORNERS: Array<{ id: HouseCornerCardinal; labelPt: string }> = [
  { id: 'NORTE', labelPt: 'Canto Norte' },
  { id: 'SUL', labelPt: 'Canto Sul' },
  { id: 'NASCENTE', labelPt: 'Canto Nascente' },
  { id: 'POENTE', labelPt: 'Canto Poente' },
];

function buildCornerSampleSvgDataUrl(corner: HouseCornerCardinal, parcelLabel: string): string {
  const safeLabel = parcelLabel.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#1E293B"/>
        <stop offset="55%" stop-color="#334155"/>
        <stop offset="100%" stop-color="#1F2937"/>
      </linearGradient>
    </defs>
    <rect width="800" height="500" fill="url(#sky)"/>
    <rect x="0" y="310" width="800" height="190" fill="#293524"/>
    <rect x="70" y="130" width="330" height="215" rx="6" fill="#E2E8F0" stroke="#94A3B8" stroke-width="3"/>
    <polygon points="55,135 235,60 415,135" fill="#9A3412"/>
    <rect x="128" y="272" width="160" height="82" rx="4" fill="#78350F"/>
    <rect x="496" y="255" width="96" height="100" rx="8" fill="#DC2626"/>
    <g fill="#14532D">
      <circle cx="645" cy="175" r="68"/>
      <rect x="635" y="220" width="20" height="125" fill="#451A03"/>
    </g>
    <text x="28" y="38" fill="#F8FAFC" font-family="sans-serif" font-size="18" font-weight="700">
      Envolvente 0–2 m e 2–10 m · Fachada ${corner} (${safeLabel})
    </text>
    <text x="28" y="476" fill="#CBD5E1" font-family="monospace" font-size="14">
      Inspeção ao nível do solo (sob copas / beiral) · Anexo I Despacho n.º 675/2026
    </text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export const HousePerimeterXrayPanel: React.FC<HousePerimeterXrayPanelProps> = ({
  parcel,
  onSyncCasaSeguraFlags,
}) => {
  const [activeCorner, setActiveCorner] = useState<HouseCornerCardinal>('NORTE');
  const [cornerPhotos, setCornerPhotos] = useState<Partial<Record<HouseCornerCardinal, string>>>({});
  const [cornerNotes, setCornerNotes] = useState<Record<HouseCornerCardinal, string>>({
    NORTE: 'Pilha de lenha junto à parede norte e botija de gás exterior no pátio.',
    SUL: 'Pavimento em lajeta de granito limpa na faixa 0–2 m.',
    NASCENTE: 'Vedação seca de caniço a 4 m da janela nascente.',
    POENTE: 'Pinheiro na faixa 2–10 m com ramos baixos a 1,8 m do solo.',
  });
  const [auditResult, setAuditResult] = useState<HouseMicroHazardsAuditResult | null>(null);
  const [cornerImgDims, setCornerImgDims] = useState<
    Partial<Record<HouseCornerCardinal, { w: number; h: number }>>
  >({});
  const [loading, setLoading] = useState(false);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [selectedHazardId, setSelectedHazardId] = useState<string | null>(null);

  const handleUploadCornerPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorPt(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCornerPhotos((prev) => ({ ...prev, [activeCorner]: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const runFourCornersAudit = async () => {
    setLoading(true);
    setErrorPt(null);
    try {
      const cornersPayload = CORNERS.map((c) => ({
        corner: c.id,
        imageBase64: cornerPhotos[c.id],
        fieldObservationHint: cornerNotes[c.id],
      }));
      const resp = await authFetch('/api/v1/ai/house-micro-hazards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          corners: cornersPayload,
        }),
      });
      const json = (await resp.json()) as HouseMicroHazardsAuditResult & { error?: string };
      if (!resp.ok) {
        setErrorPt(json.error || 'Não foi possível concluir o Raio-X dos 4 cantos.');
        return;
      }
      setAuditResult(json);
      if (json.postExifDimensionsByCorner) {
        setCornerImgDims((prev) => {
          const next = { ...prev };
          for (const [k, dims] of Object.entries(json.postExifDimensionsByCorner!)) {
            if (dims && dims.width > 0 && dims.height > 0) {
              next[k as HouseCornerCardinal] = { w: dims.width, h: dims.height };
            }
          }
          return next;
        });
      }
      const firstInActive = json.detections.find((d) => d.corner === activeCorner) ?? json.detections[0];
      setSelectedHazardId(firstInActive?.id ?? null);

      if (onSyncCasaSeguraFlags) {
        const hasFirewoodOrGas = json.detections.some(
          (d) =>
            d.hazardClass === 'FIREWOOD_PILE_0_2M' || d.hazardClass === 'GAS_CYLINDER_EXPOSED'
        );
        const hasZeroToTwoViolation = json.detections.some((d) => d.zoneBand === 'ZONA_1_0_2M');
        onSyncCasaSeguraFlags({
          firewoodAndGasOver10m: !hasFirewoodOrGas,
          nonCombustibleZone0to2m: !hasZeroToTwoViolation,
        });
      }
    } catch {
      setErrorPt('Sem ligação ao motor de auditoria perimetral. Tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  const currentCornerImage =
    cornerPhotos[activeCorner] ?? buildCornerSampleSvgDataUrl(activeCorner, parcel.label);

  const activeCornerDetections: HousePerimeterMicroHazardDetection[] = (
    auditResult?.detections ?? []
  ).filter((d) => d.corner === activeCorner);

  return (
    <div
      data-testid="house-4corners-xray-panel"
      className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold text-slate-900 dark:text-white">
            Raio-X Fotográfico 4 Cantos da Habitação (0–2 m e 2–10 m)
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Deteta micro-riscos invisíveis a satélite: lenha encostada, botijas de gás, sebes secas e ramos baixos
          </p>
        </div>
        {auditResult && (
          <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
            {auditResult.cornersEvaluated.length}/4 cantos · {auditResult.detections.length} micro-riscos
          </span>
        )}
      </div>

      {/* Interactive 4-Corner Selector */}
      <div
        role="tablist"
        aria-label="Selecionar canto da habitação"
        className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-xl bg-slate-100 dark:bg-[#0B0F17] p-1"
      >
        {CORNERS.map((c) => {
          const count = (auditResult?.detections ?? []).filter((d) => d.corner === c.id).length;
          const isSelected = activeCorner === c.id;
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setActiveCorner(c.id)}
              className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isSelected
                  ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {c.labelPt}
              {auditResult ? ` (${count})` : ''}
            </button>
          );
        })}
      </div>

      {/* Corner Viewfinder with Intrinsic Post-EXIF Aspect Ratio & Relative [0..1] SVG Overlay (FS3-020) */}
      <div
        data-testid="house-corner-viewfinder"
        style={{
          aspectRatio: `${cornerImgDims[activeCorner]?.w ?? 800} / ${cornerImgDims[activeCorner]?.h ?? 500}`,
        }}
        className="relative w-full max-h-[380px] mx-auto rounded-xl overflow-hidden border border-slate-300 dark:border-[#263248] bg-slate-950"
      >
        <img
          src={currentCornerImage}
          alt={`Vista ao nível do solo do canto ${activeCorner} da envolvente habitacional`}
          referrerPolicy="no-referrer"
          onLoad={(ev) => {
            const nw = ev.currentTarget.naturalWidth;
            const nh = ev.currentTarget.naturalHeight;
            if (nw > 0 && nh > 0) {
              setCornerImgDims((prev) => ({ ...prev, [activeCorner]: { w: nw, h: nh } }));
            }
          }}
          className="w-full h-full object-contain select-none"
        />

        {activeCornerDetections.length > 0 && (
          <svg
            data-testid="house-corner-bbox-svg"
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 w-full h-full"
          >
            {activeCornerDetections.map((det) => {
              const rel =
                det.boxRelative0to1 ?? [
                  det.boxNormalized[0] / 1000,
                  det.boxNormalized[1] / 1000,
                  det.boxNormalized[2] / 1000,
                  det.boxNormalized[3] / 1000,
                ];
              const [ymin, xmin, ymax, xmax] = rel;
              const x = Math.max(0, Math.min(0.96, xmin));
              const y = Math.max(0, Math.min(0.96, ymin));
              const w = Math.max(0.06, Math.min(1 - x, xmax - xmin));
              const h = Math.max(0.06, Math.min(1 - y, ymax - ymin));
              const stroke = det.severity === 'CRITICAL' ? '#EF4444' : '#F59E0B';
              const fill =
                det.severity === 'CRITICAL' ? 'rgba(239, 68, 68, 0.16)' : 'rgba(245, 158, 11, 0.16)';
              return (
                <rect
                  key={`svg-${det.id}`}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={selectedHazardId === det.id ? 0.008 : 0.005}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
        )}

        {activeCornerDetections.map((det) => {
          const rel =
            det.boxRelative0to1 ?? [
              det.boxNormalized[0] / 1000,
              det.boxNormalized[1] / 1000,
              det.boxNormalized[2] / 1000,
              det.boxNormalized[3] / 1000,
            ];
          const [ymin, xmin, ymax, xmax] = rel;
          const topPct = Math.max(0, Math.min(96, ymin * 100));
          const leftPct = Math.max(0, Math.min(96, xmin * 100));
          const heightPct = Math.max(6, Math.min(100 - topPct, (ymax - ymin) * 100));
          const widthPct = Math.max(8, Math.min(100 - leftPct, (xmax - xmin) * 100));
          const isCritical = det.severity === 'CRITICAL';
          const isFocused = selectedHazardId === det.id;

          return (
            <button
              key={det.id}
              type="button"
              data-testid={`micro-hazard-bbox-${det.hazardClass.toLowerCase()}`}
              onClick={() => setSelectedHazardId(det.id)}
              aria-label={`${det.labelPt} (${det.confidencePct}%)`}
              style={{
                top: `${topPct}%`,
                left: `${leftPct}%`,
                width: `${widthPct}%`,
                height: `${heightPct}%`,
              }}
              className={`absolute rounded-md border text-left transition-opacity focus-visible:outline-2 focus-visible:outline-white ${
                isCritical ? 'border-[#EF4444]/80' : 'border-[#F59E0B]/80'
              } ${isFocused ? 'ring-2 ring-white' : ''}`}
            >
              <span className="inline-block max-w-full truncate bg-slate-950/90 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white">
                {det.zoneBand === 'ZONA_1_0_2M' ? '0–2m' : '2–10m'} · {det.labelPt} ({det.confidencePct}%)
              </span>
            </button>
          );
        })}
      </div>

      {/* Corner Notes + Photo Upload */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
        <div className="sm:col-span-8">
          <label
            htmlFor="house-corner-notes"
            className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Observação no {CORNERS.find((c) => c.id === activeCorner)?.labelPt}
          </label>
          <input
            id="house-corner-notes"
            type="text"
            value={cornerNotes[activeCorner]}
            onChange={(e) =>
              setCornerNotes((prev) => ({ ...prev, [activeCorner]: e.target.value }))
            }
            placeholder="Ex.: Pilha de lenha ou sebe seca junto à parede"
            className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>

        <label
          htmlFor="house-corner-photo-upload"
          className="sm:col-span-4 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#0B0F17] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Foto {activeCorner}</span>
          <input
            id="house-corner-photo-upload"
            type="file"
            accept="image/*"
            onChange={handleUploadCornerPhoto}
            className="sr-only"
          />
        </label>
      </div>

      <button
        type="button"
        data-testid="run-house-4corners-xray-btn"
        disabled={loading}
        onClick={runFourCornersAudit}
        className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-[#38BDF8] dark:hover:bg-[#0EA5E9] text-white dark:text-slate-950 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
      >
        {loading ? (
          <>
            <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>A inspecionar 4 cantos (0–2 m e 2–10 m)…</span>
          </>
        ) : (
          <>
            <ScanSearch className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Executar Raio-X aos 4 Cantos (0–2 m &amp; 2–10 m)</span>
          </>
        )}
      </button>

      {errorPt && (
        <p role="alert" className="text-xs font-semibold text-[#DC2626] dark:text-red-400">
          {errorPt}
        </p>
      )}

      {auditResult && (
        <div
          data-testid="house-4corners-xray-results"
          className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
              {auditResult.overallStatus === 'CLEAR' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-[#D97706]" aria-hidden="true" />
              )}
              {auditResult.overallStatus === 'CLEAR'
                ? 'Faixa 0–10 m isenta de micro-riscos críticos'
                : auditResult.summaryPt}
            </span>
            <span className="font-mono tabular-nums">{auditResult.providerUsed}</span>
          </div>

          {auditResult.detections.length > 0 && (
            <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs">
              {auditResult.detections.map((d) => (
                <div key={d.id} className="py-2 space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveCorner(d.corner);
                        setSelectedHazardId(d.id);
                      }}
                      className="font-semibold text-slate-900 dark:text-white hover:underline text-left"
                    >
                      {d.corner} · {d.labelPt}
                    </button>
                    <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                      Faixa {d.zoneBand === 'ZONA_1_0_2M' ? '0–2 m' : '2–10 m'} · BBox [{d.boxNormalized.join(', ')}]
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    {d.remediationPt}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
