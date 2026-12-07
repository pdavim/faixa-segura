import React, { useEffect, useState } from 'react';
import { CalendarClock, Mountain } from 'lucide-react';
import type {
  ParcelRecord,
  SpringRegrowthPhenologyForecast,
  TopographicSaddleAndRidgeAnalysis,
} from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { predictSpringRegrowthOptimalCuttingWindow } from '../lib/pirTrendEngine.ts';
import {
  detectTopographicSaddlesAndRidgesMdt,
  synthesizeDeterministicMdt300mGrid,
} from '../lib/parcelHazardMonitor.ts';

interface PhenologyAndTopographyDecisionStripProps {
  parcel: ParcelRecord;
}

export const PhenologyAndTopographyDecisionStrip: React.FC<
  PhenologyAndTopographyDecisionStripProps
> = ({ parcel }) => {
  const [phenology, setPhenology] = useState<SpringRegrowthPhenologyForecast>(() =>
    predictSpringRegrowthOptimalCuttingWindow({ parcel })
  );
  const [saddle, setSaddle] = useState<TopographicSaddleAndRidgeAnalysis>(() =>
    detectTopographicSaddlesAndRidgesMdt({
      parcelId: parcel.id,
      grid300m: synthesizeDeterministicMdt300mGrid({
        parcelId: parcel.id,
        baseElevationM: parcel.elevationMeta
          ? (parcel.elevationMeta.minElevationM + parcel.elevationMeta.maxElevationM) / 2
          : 380,
        avgSlopePct: parcel.avgSlopePct,
      }),
    })
  );

  useEffect(() => {
    let cancelled = false;
    setPhenology(predictSpringRegrowthOptimalCuttingWindow({ parcel }));
    setSaddle(
      detectTopographicSaddlesAndRidgesMdt({
        parcelId: parcel.id,
        grid300m: synthesizeDeterministicMdt300mGrid({
          parcelId: parcel.id,
          baseElevationM: parcel.elevationMeta
            ? (parcel.elevationMeta.minElevationM + parcel.elevationMeta.maxElevationM) / 2
            : 380,
          avgSlopePct: parcel.avgSlopePct,
        }),
      })
    );

    const loadLive = async () => {
      try {
        const [phenResp, saddleResp] = await Promise.all([
          authFetch(
            `/api/v1/parcels/${encodeURIComponent(parcel.id)}/phenology-cutting-window`
          ),
          authFetch(`/api/v1/parcels/${encodeURIComponent(parcel.id)}/topographic-saddles`),
        ]);
        if (!cancelled && phenResp.ok) {
          const pData = (await phenResp.json()) as SpringRegrowthPhenologyForecast;
          if (pData && pData.optimalSingleCutWeekIso) {
            setPhenology(pData);
          }
        }
        if (!cancelled && saddleResp.ok) {
          const sData = (await saddleResp.json()) as TopographicSaddleAndRidgeAnalysis;
          if (sData && sData.morphologyLabelPt) {
            setSaddle(sData);
          }
        }
      } catch {
        // Offline / local deterministic engines already hydrated above
      }
    };

    void loadLive();
    return () => {
      cancelled = true;
    };
  }, [parcel]);

  return (
    <div
      data-testid="phenology-and-topography-decision-strip"
      className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-3 border-t border-slate-200 dark:border-[#263248]"
    >
      {/* FS3-063: Estimador Preditivo de Rebentação Primaveril & Semana Ótima de Corte Único */}
      <div
        data-testid="spring-phenology-forecast-card"
        className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
            <CalendarClock className="w-4 h-4 shrink-0 text-[#16A34A]" aria-hidden="true" />
            <span>Previsão Fenológica de Rebentação (Corte Único Anual)</span>
          </div>
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            {phenology.optimalSingleCutWeekIso} · {phenology.optimalSingleCutWindowStartIso} a{' '}
            {phenology.optimalSingleCutWindowEndIso}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
          <span>
            Sub-bosque: {phenology.estimatedCurrentShrubHeightCm} / {phenology.anexoIMaxShrubHeightCm} cm (Anexo I)
          </span>
          <span aria-hidden="true">·</span>
          <span>Ultrapassagem est.: {phenology.predictedAnexoIBreachDateIso}</span>
          <span aria-hidden="true">·</span>
          <span>
            Chuva {phenology.accumulatedWinterSpringRainMm} mm · GDD {phenology.accumulatedGrowingDegreeDaysC} °C·d
          </span>
        </div>

        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
          {phenology.tooEarlyCutWarningPt}
        </p>
      </div>

      {/* FS3-064: Detetor Automático de Cumeadas e Colos Topográficos no MDT-50cm (300 m) */}
      <div
        data-testid="topographic-saddle-mdt-card"
        className="rounded-xl border border-slate-200 dark:border-[#263248] bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
            <Mountain
              className={`w-4 h-4 shrink-0 ${
                saddle.isCriticalSaddleOrRidge ? 'text-[#D97706]' : 'text-slate-500'
              }`}
              aria-hidden="true"
            />
            <span>Morfologia MDT-50cm (Raio 300 m · Colos e Cumeadas)</span>
          </div>
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            Vento {saddle.windAccelerationFactor}× · Risco {saddle.eruptiveConvectionRisk}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
          <span className="font-sans font-semibold text-slate-800 dark:text-slate-100">
            {saddle.morphologyLabelPt}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            TPI {saddle.topographicPositionIndexM >= 0 ? '+' : ''}
            {saddle.topographicPositionIndexM} m
          </span>
          <span aria-hidden="true">·</span>
          <span>det(H) {saddle.gaussianSaddleDeterminant}</span>
        </div>

        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
          {saddle.recommendedFuelBreakActionPt}
        </p>
      </div>
    </div>
  );
};
