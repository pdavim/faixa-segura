import React, { useEffect, useState } from 'react';
import { Compass, Download, Layers, Trees } from 'lucide-react';
import type {
  AgtechExportFormat,
  BiomassTimberValorizationResult,
  DominantStandFuelProfile,
  NaturalFirebreakExemptionAnalysis,
  ParcelRecord,
} from '../../types/domain.ts';
import {
  calculateBiomassAndFirewoodReturn,
  exportAgtechTractorGpx,
  exportAgtechTractorKml,
  exportAgtechTractorShapefileZip,
} from '../../lib/firefighterAccessAndAgtechEngine.ts';
import { classifyNaturalFirebreakExemptionsDespacho675 } from '../../lib/orthophotoCvPipeline.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';

interface AgtechAndBiomassValorizationCardProps {
  parcel: ParcelRecord;
  includeBiomassBuyback?: boolean;
  onToggleBiomassBuyback?: (checked: boolean) => void;
}

const STAND_OPTIONS: Array<{ value: DominantStandFuelProfile; labelPt: string }> = [
  { value: 'MATO_DENSO_TOJO_URZE', labelPt: 'Mato Denso (Tojo / Urze · Estilha)' },
  { value: 'PINHAL_BRAVO_MANSO', labelPt: 'Pinhal Bravo / Manso (Rolaria + Biomassa)' },
  { value: 'EUCALIPTAL_PRODUCAO', labelPt: 'Eucaliptal (Celulose + Bicadas)' },
  { value: 'FOLHOSAS_MISTAS', labelPt: 'Folhosas Mistas (Lenha + Estilha)' },
];

export const AgtechAndBiomassValorizationCard: React.FC<
  AgtechAndBiomassValorizationCardProps
> = ({ parcel, includeBiomassBuyback = false, onToggleBiomassBuyback }) => {
  const [standOverride, setStandOverride] = useState<DominantStandFuelProfile | ''>('');
  const [naturalExemptions, setNaturalExemptions] = useState<NaturalFirebreakExemptionAnalysis>(() =>
    classifyNaturalFirebreakExemptionsDespacho675({
      parcelId: parcel.id,
      landClass: parcel.landClass,
      avgSlopePct: parcel.avgSlopePct,
      reliefM: parcel.reliefM,
      spatial: parcel.spatial,
      vectorContext: parcel.vectorContext,
      cvAnalysis: parcel.cvAnalysis,
    })
  );
  const [biomassValorization, setBiomassValorization] =
    useState<BiomassTimberValorizationResult>(() => calculateBiomassAndFirewoodReturn(parcel));
  const [downloadingFormat, setDownloadingFormat] = useState<AgtechExportFormat | null>(null);
  const [agtechFeedbackPt, setAgtechFeedbackPt] = useState<string | null>(null);

  useEffect(() => {
    setStandOverride('');
    setAgtechFeedbackPt(null);
  }, [parcel.id]);

  useEffect(() => {
    let cancelled = false;
    const pid = encodeURIComponent(parcel.id);
    const fallbackExemptions = classifyNaturalFirebreakExemptionsDespacho675({
      parcelId: parcel.id,
      landClass: parcel.landClass,
      avgSlopePct: parcel.avgSlopePct,
      reliefM: parcel.reliefM,
      spatial: parcel.spatial,
      vectorContext: parcel.vectorContext,
      cvAnalysis: parcel.cvAnalysis,
    });
    setNaturalExemptions(fallbackExemptions);

    authFetch(`/api/v1/parcels/${pid}/natural-exemptions-cv`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: NaturalFirebreakExemptionAnalysis | null) => {
        if (!cancelled && json && json.parcelId) {
          setNaturalExemptions(json);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [parcel]);

  useEffect(() => {
    let cancelled = false;
    const pid = encodeURIComponent(parcel.id);
    const standParam = standOverride ? `?standProfile=${encodeURIComponent(standOverride)}` : '';
    const localVal = calculateBiomassAndFirewoodReturn(parcel, {
      standProfileOverride: standOverride || undefined,
      overrideHarvestAreaM2: naturalExemptions.netBillableClearingAreaM2,
    });
    setBiomassValorization(localVal);

    authFetch(`/api/v1/parcels/${pid}/biomass-valorization${standParam}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: BiomassTimberValorizationResult | null) => {
        if (!cancelled && json && json.parcelId) {
          setBiomassValorization(json);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [parcel, standOverride, naturalExemptions.netBillableClearingAreaM2]);

  const handleDownloadAgtechFile = async (format: AgtechExportFormat) => {
    setDownloadingFormat(format);
    setAgtechFeedbackPt(null);
    try {
      const pid = encodeURIComponent(parcel.id);
      const safeId = (parcel.bupiRggId || parcel.id).replace(/[^a-zA-Z0-9_-]/g, '_');
      let blob: Blob | null = null;

      try {
        const resp = await authFetch(
          `/api/v1/parcels/${pid}/agtech-export?format=${encodeURIComponent(format)}`
        );
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          const mime =
            format === 'gpx'
              ? 'application/gpx+xml'
              : format === 'kml'
                ? 'application/vnd.google-earth.kml+xml'
                : 'application/zip';
          blob = new Blob([buf], { type: mime });
        }
      } catch {
        // Offline / local deterministic fallback
      }

      if (!blob) {
        if (format === 'gpx') {
          blob = new Blob([exportAgtechTractorGpx(parcel)], { type: 'application/gpx+xml' });
        } else if (format === 'kml') {
          blob = new Blob([exportAgtechTractorKml(parcel)], {
            type: 'application/vnd.google-earth.kml+xml',
          });
        } else {
          const zipBytes = exportAgtechTractorShapefileZip(parcel);
          blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
        }
      }

      const ext = format === 'shp' ? 'shp.zip' : format;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `faixasegura_agtech_${safeId}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setAgtechFeedbackPt(
        `Ficheiro AgTech .${ext.toUpperCase()} exportado (${(blob.size / 1024).toFixed(1)} KB · Coroas 0–2–10–50m + Exclusões Quercus/APA).`
      );
    } finally {
      setDownloadingFormat(null);
    }
  };

  return (
    <div
      data-testid="agtech-biomass-exemptions-card"
      className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-4 text-xs tabular-nums"
    >
      {/* FS3-061: Subtração Multiespectral de Afloramentos Rochosos, Mosaicos Agrícolas & Galerias Ripícolas */}
      <div data-testid="natural-firebreak-exemptions-section" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
            <span>Isenções Naturais Corta-Fogo (Despacho n.º 675/2026)</span>
          </span>
          <span className="font-mono font-bold text-[#16A34A] dark:text-[#4ADE80]">
            -{naturalExemptions.totalSubtractedNonBillableM2.toFixed(0)} m² (-
            {naturalExemptions.quoteInflationAvoidedPct.toFixed(1)}% · ~
            {naturalExemptions.estimatedSavingsEur} € poupados)
          </span>
        </div>

        <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
          {naturalExemptions.legalSummaryPt}
        </p>

        {naturalExemptions.segments.length > 0 && (
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {naturalExemptions.segments.map((seg) => (
              <div key={seg.id} className="py-1.5 flex items-center justify-between gap-2">
                <span className="text-slate-700 dark:text-slate-300">{seg.labelPt}</span>
                <span className="font-mono text-slate-900 dark:text-white shrink-0">
                  -{seg.areaM2.toFixed(0)} m²
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
          <span>Área líquida faturável após subtração mineral/ripícola:</span>
          <strong className="font-mono text-slate-900 dark:text-white">
            {naturalExemptions.netBillableClearingAreaM2.toFixed(0)} m²
          </strong>
        </div>
      </div>

      {/* FS3-053: Calculadora de Retoma Comercial de Madeira, Rolaria, Lenha e Biomassa */}
      <div
        data-testid="biomass-timber-valorization-section"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Trees className="w-3.5 h-3.5 text-[#B45309] dark:text-[#FBBF24] shrink-0" aria-hidden="true" />
            <span>Valorização de Madeira, Lenha &amp; Biomassa</span>
          </span>
          <span className="font-mono font-bold text-[#14532D] dark:text-[#4ADE80]">
            Retoma até {biomassValorization.totalBiomassReturnEur.toLocaleString('pt-PT')} € (-
            {biomassValorization.billOffsetPct.toFixed(0)}%)
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <label
            htmlFor={`stand-profile-select-${parcel.id}`}
            className="text-slate-600 dark:text-slate-400 whitespace-nowrap"
          >
            Povoamento dominante:
          </label>
          <select
            id={`stand-profile-select-${parcel.id}`}
            data-testid="biomass-stand-profile-select"
            value={standOverride || biomassValorization.standProfile}
            onChange={(e) => setStandOverride(e.target.value as DominantStandFuelProfile)}
            className="min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          >
            {STAND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.labelPt}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
          <div>
            Rolaria:{' '}
            <strong className="font-mono text-slate-900 dark:text-white">
              {biomassValorization.estimatedTimberRolariaM3.toFixed(1)} m³
            </strong>{' '}
            ({biomassValorization.timberRolariaCreditEur} €)
          </div>
          <div>
            Lenha:{' '}
            <strong className="font-mono text-slate-900 dark:text-white">
              {biomassValorization.estimatedFirewoodLenhaTon.toFixed(1)} t
            </strong>{' '}
            ({biomassValorization.firewoodCreditEur} €)
          </div>
          <div>
            Estilha:{' '}
            <strong className="font-mono text-slate-900 dark:text-white">
              {biomassValorization.estimatedSlashWoodchipsTon.toFixed(1)} t
            </strong>{' '}
            ({biomassValorization.woodchipsPelletsCreditEur} €)
          </div>
        </div>

        <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
          {biomassValorization.summaryHeadlinePt}
        </p>

        {onToggleBiomassBuyback && (
          <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300 pt-0.5">
            <input
              type="checkbox"
              data-testid="request-biomass-buyback-checkbox"
              checked={includeBiomassBuyback}
              onChange={(e) => onToggleBiomassBuyback(e.target.checked)}
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
            <span>Solicitar modalidade de limpeza com retoma de lenha/biomassa na fatura</span>
          </label>
        )}
      </div>

      {/* FS3-054: Exportação Direta AgTech (.GPX, .KML, .SHP.ZIP) para Tratores GPS, Lagartas RC e Drones */}
      <div
        data-testid="agtech-tractor-export-section"
        className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Compass className="w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8] shrink-0" aria-hidden="true" />
            <span>Exportação AgTech p/ Tratores GPS, Lagartas RC &amp; Drones</span>
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Trimble · John Deere · Energreen · DJI
          </span>
        </div>
        <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
          Descarregue as 3 coroas operacionais (0–2 m, 2–10 m, 10–50/100 m) e polígonos de exclusão (Sobreiros/Azevinho + 10 m APA + E-REDES):
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="agtech-export-gpx-btn"
            disabled={downloadingFormat !== null}
            onClick={() => void handleDownloadAgtechFile('gpx')}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-900 text-slate-900 dark:text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{downloadingFormat === 'gpx' ? 'A exportar...' : 'Barra GPS (.GPX)'}</span>
          </button>
          <button
            type="button"
            data-testid="agtech-export-kml-btn"
            disabled={downloadingFormat !== null}
            onClick={() => void handleDownloadAgtechFile('kml')}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-slate-50 hover:bg-slate-100 dark:bg-[#0B0F17] dark:hover:bg-slate-900 text-slate-900 dark:text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{downloadingFormat === 'kml' ? 'A exportar...' : 'Drone / Earth (.KML)'}</span>
          </button>
          <button
            type="button"
            data-testid="agtech-export-shp-btn"
            disabled={downloadingFormat !== null}
            onClick={() => void handleDownloadAgtechFile('shp')}
            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{downloadingFormat === 'shp' ? 'A gerar ESRI...' : 'Shapefile (.SHP.ZIP)'}</span>
          </button>
        </div>
        {agtechFeedbackPt && (
          <p role="status" className="text-[11px] font-semibold text-[#14532D] dark:text-[#4ADE80]">
            {agtechFeedbackPt}
          </p>
        )}
      </div>
    </div>
  );
};
