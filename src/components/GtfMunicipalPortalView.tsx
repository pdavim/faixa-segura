import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, BrainCircuit, Download, FileArchive, Filter, ShieldAlert, Truck } from 'lucide-react';
import type {
  ChipperVrpRoutePlan,
  GtfAiInspectionTriageItem,
  GtfTriageItem,
  MunicipalPmeAnnualReport,
  MunicipalityInfo,
} from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface GtfMunicipalPortalViewProps {
  municipalities: MunicipalityInfo[];
  defaultDico?: string;
}

export const GtfMunicipalPortalView: React.FC<GtfMunicipalPortalViewProps> = ({
  municipalities,
  defaultDico = '',
}) => {
  const [selectedDico, setSelectedDico] = useState<string>(defaultDico);
  const [tierFilter, setTierFilter] = useState<
    'ALL' | 'CRITICA_IMEDIATA' | 'ALTA_PRIORIDADE' | 'MONITORIZACAO'
  >('ALL');
  const [items, setItems] = useState<GtfTriageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [downloadingCode, setDownloadingCode] = useState<string | null>(null);
  const [downloadStatusPt, setDownloadStatusPt] = useState<string | null>(null);

  const [vrpPlan, setVrpPlan] = useState<ChipperVrpRoutePlan | null>(null);
  const [pmeReport, setPmeReport] = useState<MunicipalPmeAnnualReport | null>(null);
  const [aiWuiQueue, setAiWuiQueue] = useState<GtfAiInspectionTriageItem[]>([]);

  const loadTriage = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (selectedDico) qs.set('dico', selectedDico);
      if (tierFilter !== 'ALL') qs.set('tier', tierFilter);
      const vrpQs = new URLSearchParams();
      if (selectedDico) vrpQs.set('dico', selectedDico);
      const [resp, vrpResp, pmeResp, aiQueueResp] = await Promise.all([
        authFetch(`/api/v1/gtf/triage?${qs.toString()}`),
        authFetch(`/api/v1/gtf/chipper-vrp-route?${vrpQs.toString()}`),
        authFetch(`/api/v1/gtf/pme-report?${vrpQs.toString()}`),
        authFetch(`/api/v1/gtf/ai-triage-queue?${vrpQs.toString()}`),
      ]);
      if (resp.ok) {
        const data = (await resp.json()) as { items?: GtfTriageItem[] };
        setItems(data.items ?? []);
      }
      if (vrpResp.ok) {
        const vrpData = (await vrpResp.json()) as ChipperVrpRoutePlan;
        setVrpPlan(vrpData);
      }
      if (pmeResp.ok) {
        const pmeData = (await pmeResp.json()) as MunicipalPmeAnnualReport;
        setPmeReport(pmeData);
      }
      if (aiQueueResp.ok) {
        const aiData = (await aiQueueResp.json()) as { items?: GtfAiInspectionTriageItem[] };
        setAiWuiQueue(aiData.items ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedDico, tierFilter]);

  useEffect(() => {
    void loadTriage();
  }, [loadTriage]);

  const handleDownloadPmeExport = async (fmt: 'csv' | 'gpkg') => {
    setDownloadStatusPt(null);
    const qs = selectedDico ? `?dico=${encodeURIComponent(selectedDico)}` : '';
    const endpoint =
      fmt === 'csv' ? `/api/v1/gtf/pme-report.csv${qs}` : `/api/v1/gtf/pme-report.gpkg${qs}`;
    const resp = await authFetch(endpoint);
    if (!resp.ok) return;
    const buf = await resp.arrayBuffer();
    const mime = fmt === 'csv' ? 'text/csv;charset=utf-8' : 'application/geopackage+sqlite3';
    const blob = new Blob([buf], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dicoTag = pmeReport?.dico || selectedDico || 'municipal';
    const yearTag = pmeReport?.reportingYear || new Date().getUTCFullYear();
    a.download =
      fmt === 'csv'
        ? `pme-sgifr-${dicoTag}-${yearTag}.csv`
        : `pme-sgifr-${dicoTag}-${yearTag}-epsg3763.gpkg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    setDownloadStatusPt(
      fmt === 'csv'
        ? `Relatório Anual PME SGIFR (.CSV AGIF/ICNF, ${(buf.byteLength / 1024).toFixed(1)} KB) exportado com sucesso.`
        : `GeoPackage Oficial OGC (.GPKG SQLite EPSG:3763, ${(buf.byteLength / 1024).toFixed(1)} KB) exportado para submissão ICNF/QGIS.`
    );
  };

  const handleDownloadQgisZip = async (item: GtfTriageItem) => {
    setDownloadingCode(item.shortCode);
    setDownloadStatusPt(null);
    try {
      const resp = await authFetch(item.qgisZipDownloadPath);
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${item.shortCode}_Dossie_QGIS_GTF_EPSG3763.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setDownloadStatusPt(
        `Pacote QGIS .ZIP (#${item.shortCode}, ${(buf.byteLength / 1024).toFixed(1)} KB) transferido com GeoJSON EPSG:3763, KML, PDF A4 e manifesto Ed25519.`
      );
    } finally {
      setDownloadingCode(null);
    }
  };

  return (
    <section
      data-testid="gtf-municipal-portal-view"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-5"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#263248]">
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            <span>Portal B2G Autárquico</span>
            <span aria-hidden="true"> · </span>
            <span>Projeção Oficial ETRS89 / PT-TM06 (EPSG:3763)</span>
            <span aria-hidden="true"> · </span>
            <span>Compatível QGIS 3.28+ / ArcGIS</span>
          </div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-[#D97706] shrink-0" aria-hidden="true" />
            <span>Gabinete Técnico Florestal (GTF) — Fila de Triagem Espacial &amp; Queixas</span>
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            <label htmlFor="gtf-muni-select" className="sr-only">
              Filtrar por Concelho
            </label>
            <select
              id="gtf-muni-select"
              value={selectedDico}
              onChange={(e) => setSelectedDico(e.target.value)}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-900 dark:text-white"
            >
              <option value="">Todos os Concelhos ({municipalities.length})</option>
              {municipalities.map((m) => (
                <option key={m.dico} value={m.dico}>
                  {m.name} (DICO {m.dico})
                </option>
              ))}
            </select>
          </div>

          <div
            role="group"
            aria-label="Filtro de prioridade de fiscalização GTF"
            className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
          >
            {(
              [
                ['ALL', 'Todas'],
                ['CRITICA_IMEDIATA', 'Crítica'],
                ['ALTA_PRIORIDADE', 'Alta'],
                ['MONITORIZACAO', 'Vigilância'],
              ] as const
            ).map(([code, label]) => (
              <button
                key={code}
                type="button"
                onClick={() => setTierFilter(code)}
                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  tierFilter === code
                    ? 'bg-white dark:bg-[#161E2E] text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {downloadStatusPt && (
        <p role="status" className="text-xs font-semibold text-[#16A34A] tabular-nums">
          {downloadStatusPt}
        </p>
      )}

      <div
        data-testid="gtf-mvt-vector-tiles-bar"
        className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
      >
        <div className="space-y-0.5 min-w-0">
          <div className="font-semibold text-slate-900 dark:text-white">
            Servidor Mapbox Vector Tiles MVT (PostGIS ST_AsMVT · 60 FPS para QGIS / MapLibre)
          </div>
          <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 truncate tabular-nums">
            /api/v1/tiles/municipal_parcels/&#123;z&#125;/&#123;x&#125;/&#123;y&#125;.pbf
            {selectedDico ? `?dico=${selectedDico}` : ''} · Camadas: cadastre_dgt, bupi_rgg, eredes_aerial, icnf_hazard, municipal_parcels
          </div>
        </div>
        <button
          type="button"
          data-testid="probe-gtf-mvt-tile-btn"
          onClick={async () => {
            const qs = selectedDico ? `?dico=${encodeURIComponent(selectedDico)}` : '';
            const resp = await authFetch(`/api/v1/tiles/municipal_parcels/15/15602/12456.pbf${qs}`);
            if (resp.ok) {
              const buf = await resp.arrayBuffer();
              const engine = resp.headers.get('X-MVT-Engine') || 'MVT_PBF';
              setDownloadStatusPt(
                `Mosaico vetorial MVT .pbf validado (${buf.byteLength} bytes · ${engine} · application/vnd.mapbox-vector-tile).`
              );
            }
          }}
          className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0"
        >
          Testar Mosaico MVT (.pbf)
        </button>
      </div>

      {/* FS3-056: Roteirização VRP Capacitada + 2-opt do Camião Destroçador Municipal */}
      {vrpPlan && (
        <div
          data-testid="gtf-chipper-vrp-panel"
          className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] p-4 space-y-3 text-xs tabular-nums"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0" aria-hidden="true" />
                <span>
                  Roteirização VRP + 2-opt do Camião Destroçador ({vrpPlan.municipality} · Cap.{' '}
                  {vrpPlan.truckCapacityM3} m³)
                </span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                {vrpPlan.depotLabelPt} · {vrpPlan.totalStops} recolhas ({vrpPlan.totalSlashVolumeM3.toFixed(1)} m³) · Distância otimizada{' '}
                <strong>{vrpPlan.optimizedDistanceKm.toFixed(1)} km</strong> vs.{' '}
                {vrpPlan.naiveDistanceKm.toFixed(1)} km sequencial (-{vrpPlan.distanceSavedKm.toFixed(1)} km / -
                {vrpPlan.distanceSavedPct}%)
              </p>
            </div>

            {vrpPlan.trips.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <a
                  href={vrpPlan.trips[0].googleMapsMultiStopUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 font-semibold inline-flex items-center whitespace-nowrap shrink-0"
                >
                  Abrir Rota Google Maps
                </a>
                <a
                  href={vrpPlan.trips[0].wazeFirstStopUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 font-semibold inline-flex items-center whitespace-nowrap shrink-0"
                >
                  Waze 1.ª Paragem
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([vrpPlan.printableDriverSheetTextPt], {
                      type: 'text/plain;charset=utf-8',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `Folha_Motorista_Destrocador_${vrpPlan.dico}.txt`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
                >
                  Folha Motorista (.TXT)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* FS3-060: Relatório Anual PME SGIFR (AGIF / ICNF) — CSV + GeoPackage OGC EPSG:3763 */}
      {pmeReport && (
        <div
          data-testid="gtf-pme-annual-report-panel"
          className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] p-4 space-y-3 text-xs tabular-nums"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <BarChart3 className="w-4 h-4 text-[#0284C7] shrink-0" aria-hidden="true" />
                <span>
                  Relatório Anual PME SGIFR {pmeReport.reportingYear} ({pmeReport.municipality} · Schema{' '}
                  {pmeReport.agifSchemaVersion} · {pmeReport.crsEpsg})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                <span>Autodeclaração Cidadãos: {pmeReport.citizenCertifiedHa.toFixed(2)} ha ({pmeReport.citizenCertifiedParcelsCount})</span>
                <span aria-hidden="true">·</span>
                <span>Operadores Escrow: {pmeReport.operatorEscrowHa.toFixed(2)} ha ({pmeReport.operatorEscrowParcelsCount})</span>
                <span aria-hidden="true">·</span>
                <span>Execução Direta/Coerciva: {pmeReport.municipalCoerciveOrDirectHa.toFixed(2)} ha</span>
                <span aria-hidden="true">·</span>
                <span>Taxa PME: {pmeReport.executionRatePct.toFixed(1)}% ({pmeReport.totalExecutedHa.toFixed(2)} / {pmeReport.annualPmeTargetHa.toFixed(1)} ha)</span>
                <span aria-hidden="true">·</span>
                <span>Poupança Vistorias: {pmeReport.estimatedMunicipalInspectionSavingsEur.toLocaleString('pt-PT')} €</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="download-gtf-pme-csv-btn"
                onClick={() => void handleDownloadPmeExport('csv')}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Exportar PME (.CSV)</span>
              </button>
              <button
                type="button"
                data-testid="download-gtf-pme-gpkg-btn"
                onClick={() => void handleDownloadPmeExport('gpkg')}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0F172A] dark:bg-white text-white dark:text-slate-950 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Exportar GeoPackage (.GPKG EPSG:3763)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FS3-065: Triagem IA de Vistorias WUI (0–100) + Resumo Executivo de 3 Linhas */}
      {aiWuiQueue.length > 0 && (
        <div
          data-testid="gtf-ai-wui-triage-panel"
          className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] p-4 space-y-3 text-xs tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
              <BrainCircuit className="w-4 h-4 text-[#D97706] shrink-0" aria-hidden="true" />
              <span>
                Agente de Triagem de Vistorias WUI (Índice Objetivo 0–100 + Síntese Executiva de 3 Linhas)
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {aiWuiQueue.length} prédios ordenados por severidade WUI (Edificado 0–35 · ICNF 0–25 · NDVI 0–20 · Recorrência 40a 0–20)
            </span>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {aiWuiQueue.slice(0, 4).map((wui) => (
              <div key={wui.parcelId} className="py-2.5 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    #{wui.priorityRank} · {wui.label} ({wui.parish} · {wui.bupiId})
                  </div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    <strong
                      className={
                        wui.triageTier === 'PRIORIDADE_1_IMEDIATA_48H'
                          ? 'text-[#DC2626]'
                          : wui.triageTier === 'PRIORIDADE_2_SEMANAL'
                            ? 'text-[#D97706]'
                            : 'text-[#16A34A]'
                      }
                    >
                      WUI {wui.objectiveWuiSeverityScore0to100}/100
                    </strong>
                    <span> · </span>
                    <span>
                      Edif {wui.factorBreakdown.buildingProximityPts0to35}pt ({wui.factorBreakdown.nearestBuildingDistanceM}m) · ICNF{' '}
                      {wui.factorBreakdown.icnfHazardPts0to25}pt · NDVI {wui.factorBreakdown.ndviFuelLoadPts0to20}pt · Fogo40a{' '}
                      {wui.factorBreakdown.fireRecurrencePts0to20}pt
                    </span>
                  </div>
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5 leading-relaxed">
                  {wui.executiveBrief3LinesPt.map((line, lIdx) => (
                    <p key={lIdx}>{line}</p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
          A calcular matriz espacial de prioridade GTF (ICNF + Distância Fachada + Declive + NDVI)...
        </div>
      ) : items.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
          Nenhum processo de triagem registado para os critérios selecionados.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#263248] text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pr-3 font-semibold">Processo / Tipo</th>
                <th className="py-2.5 px-3 font-semibold">Freguesia (DICOFRE)</th>
                <th className="py-2.5 px-3 font-semibold text-right">Prioridade</th>
                <th className="py-2.5 px-3 font-semibold text-right">Cota Fachada</th>
                <th className="py-2.5 px-3 font-semibold text-right">Declive · NDVI</th>
                <th className="py-2.5 px-3 font-semibold text-right">PT-TM06 (EPSG:3763)</th>
                <th className="py-2.5 pl-3 font-semibold text-right">Dossiê QGIS (.ZIP)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#263248] tabular-nums">
              {items.map((item) => (
                <tr
                  key={`${item.shortCode}-${item.dicofre}`}
                  className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                >
                  <td className="py-3 pr-3">
                    <div className="font-mono font-bold text-slate-900 dark:text-white">
                      #{item.shortCode}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {item.kind === 'NEIGHBOR_COMPLAINT'
                        ? 'Queixa Vizinho (Art.º 58.º)'
                        : item.kind === 'COMPLIANCE_CERTIFICATE'
                          ? 'Auto Preventivo Verificado'
                          : 'Triagem Risco Faixa 50 m'}
                    </div>
                  </td>
                  <td className="py-3 px-3">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      {item.municipality} · {item.parish}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      DICOFRE {item.dicofre} · Perigosidade {item.hazardLevel}/5
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono">
                    <span
                      className={`font-bold ${
                        item.priorityTier === 'CRITICA_IMEDIATA'
                          ? 'text-[#DC2626]'
                          : item.priorityTier === 'ALTA_PRIORIDADE'
                            ? 'text-[#D97706]'
                            : 'text-[#16A34A]'
                      }`}
                    >
                      {item.priorityScore0to100}/100
                    </span>
                    <div className="text-[11px] text-slate-500">
                      {item.priorityTier === 'CRITICA_IMEDIATA'
                        ? 'Crítica Imediata'
                        : item.priorityTier === 'ALTA_PRIORIDADE'
                          ? 'Alta Prioridade'
                          : 'Monitorização'}
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900 dark:text-white">
                    {item.minFacadeDistanceM.toFixed(1)} m
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                    {item.slopePct}% · {item.ndvi.toFixed(2)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[11px] text-slate-600 dark:text-slate-400">
                    X {item.centroidPtTm06.x.toFixed(0)} · Y {item.centroidPtTm06.y.toFixed(0)}
                  </td>
                  <td className="py-3 pl-3 text-right">
                    <button
                      type="button"
                      disabled={downloadingCode === item.shortCode}
                      onClick={() => void handleDownloadQgisZip(item)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {downloadingCode === item.shortCode ? (
                        <FileArchive className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {downloadingCode === item.shortCode ? 'A empacotar...' : 'Transferir .ZIP QGIS'}
                      </span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
