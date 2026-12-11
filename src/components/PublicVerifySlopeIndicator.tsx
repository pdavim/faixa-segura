import React from 'react';
import { Mountain } from 'lucide-react';
import type { Dl82SlopeClassSpec, TerrainSlopeAssessment } from '../lib/slopeClassesDl82.ts';

interface PublicVerifySlopeIndicatorProps {
  assessment: TerrainSlopeAssessment;
}

function getSeverityTextClass(severity: Dl82SlopeClassSpec['severity']): string {
  switch (severity) {
    case 'LOW':
      return 'text-[#15803D] dark:text-[#4ADE80] hc:text-[#0A3619] hc:dark:text-[#4ADE80]';
    case 'MODERATE':
      return 'text-[#A16207] dark:text-[#FACC15] hc:text-[#78350F] hc:dark:text-[#FACC15]';
    case 'HIGH':
      return 'text-[#C2410C] dark:text-[#FB923C] hc:text-[#9A3412] hc:dark:text-[#FDBA74]';
    case 'CRITICAL':
      return 'text-[#DC2626] dark:text-[#F87171] hc:text-[#B91C1C] hc:dark:text-[#FCA5A5]';
  }
}

function getSeveritySegmentColor(severity: Dl82SlopeClassSpec['severity']): string {
  switch (severity) {
    case 'LOW':
      return 'bg-[#16A34A]';
    case 'MODERATE':
      return 'bg-[#EAB308]';
    case 'HIGH':
      return 'bg-[#EA580C]';
    case 'CRITICAL':
      return 'bg-[#DC2626]';
  }
}

export const PublicVerifySlopeIndicator: React.FC<PublicVerifySlopeIndicatorProps> = ({
  assessment,
}) => {
  const { avgSlopePct, slopeAngleDeg, activeClass, allClasses, scaleMarkerPct, sourceLabelPt } =
    assessment;

  // Compute exact geometric rise for a 68px-wide right triangle clamped smoothly within viewBox 80x44
  const clampedAngleRad = (Math.min(42, Math.max(2, slopeAngleDeg)) * Math.PI) / 180;
  const runPx = 58;
  const risePx = Math.min(30, Math.max(3, Math.round(Math.tan(clampedAngleRad) * runPx)));
  const baseX = 10;
  const baseY = 36;
  const topX = baseX + runPx;
  const topY = baseY - risePx;

  return (
    <div
      id="public-verify-slope-indicator"
      data-testid="public-verify-slope-indicator"
      data-slope-class={activeClass.id}
      className="pt-3 mt-1 border-t border-slate-200 dark:border-[#263248] hc:border-t-2 hc:border-black hc:dark:border-white space-y-2.5 text-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 font-semibold hc:font-bold text-slate-900 dark:text-white hc:text-black hc:dark:text-white">
            <Mountain className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E] shrink-0" aria-hidden="true" />
            <span>Declive Médio MDT &amp; Classes DL n.º 82/2021</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 hc:text-black hc:dark:text-slate-200 truncate">
            {sourceLabelPt}
          </p>
        </div>

        {/* Inline geometric slope angle profile SVG */}
        <div className="flex items-center gap-2.5 shrink-0">
          <svg
            width="76"
            height="42"
            viewBox="0 0 76 42"
            aria-label={`Perfil geométrico do declive médio de ${avgSlopePct.toFixed(1)} por cento (${slopeAngleDeg.toFixed(1)} graus)`}
            className="shrink-0"
          >
            <polygon
              points={`${baseX},${baseY} ${topX},${baseY} ${topX},${topY}`}
              className="fill-[#14532D]/15 dark:fill-[#22C55E]/20"
            />
            <line
              x1={baseX}
              y1={baseY}
              x2={topX}
              y2={baseY}
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth="1.25"
              strokeDasharray="2 2"
            />
            <line
              x1={topX}
              y1={baseY}
              x2={topX}
              y2={topY}
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth="1.25"
            />
            <line
              x1={baseX}
              y1={baseY}
              x2={topX}
              y2={topY}
              className="stroke-[#15803D] dark:stroke-[#4ADE80]"
              strokeWidth="2.25"
              strokeLinecap="round"
            />
            <circle
              cx={topX}
              cy={topY}
              r="2.5"
              className="fill-[#15803D] dark:fill-[#4ADE80]"
            />
          </svg>

          <div className="text-right font-mono tabular-nums leading-tight">
            <div
              data-testid="public-verify-slope-pct"
              className={`text-sm font-bold ${getSeverityTextClass(activeClass.severity)}`}
            >
              {avgSlopePct.toFixed(1).replace('.', ',')}%
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300 hc:text-black hc:dark:text-white">
              {slopeAngleDeg.toFixed(1).replace('.', ',')}° · {activeClass.codePt}
            </div>
          </div>
        </div>
      </div>

      {/* 4-segment proportional DL 82/2021 slope gauge with active position marker */}
      <div className="space-y-1">
        <svg
          viewBox="0 0 100 10"
          preserveAspectRatio="none"
          className="w-full h-2.5 rounded-full overflow-hidden block"
          role="img"
          aria-label={`Escala de declive DL 82/2021 com marcador em ${avgSlopePct.toFixed(1)} por cento`}
        >
          <rect x="0" y="1" width="22" height="8" fill="#16A34A" opacity="0.88" />
          <rect x="22" y="1" width="22" height="8" fill="#EAB308" opacity="0.88" />
          <rect x="44" y="1" width="34" height="8" fill="#EA580C" opacity="0.88" />
          <rect x="78" y="1" width="22" height="8" fill="#DC2626" opacity="0.88" />
          <rect
            x={Math.max(1, Math.min(97.5, scaleMarkerPct - 0.9))}
            y="0"
            width="1.8"
            height="10"
            rx="0.6"
            className="fill-slate-950 dark:fill-white stroke-white dark:stroke-slate-950"
            strokeWidth="0.6"
          />
        </svg>
        <div className="grid grid-cols-4 gap-1 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 hc:text-black hc:dark:text-slate-200">
          <span>I · &lt;10%</span>
          <span>II · 10–20%</span>
          <span>III · 20–35%</span>
          <span className="text-right">IV · &gt;35%</span>
        </div>
      </div>

      {/* Compact DL n.º 82/2021 slope class reference grid highlighting the applicable class */}
      <div
        role="list"
        aria-label="Classes de declive aplicáveis segundo DL n.º 82/2021"
        className="grid grid-cols-2 gap-1.5"
      >
        {allClasses.map((cls) => {
          const isCurrent = cls.id === activeClass.id;
          return (
            <div
              key={cls.id}
              role="listitem"
              data-active-slope-class={isCurrent ? 'true' : 'false'}
              className={`rounded-lg px-2.5 py-1.5 border transition-colors ${
                isCurrent
                  ? 'border-[#15803D] dark:border-[#22C55E] bg-[#15803D]/8 dark:bg-[#22C55E]/10 hc:border-2 hc:border-black hc:dark:border-[#4ADE80]'
                  : 'border-slate-200/80 dark:border-[#263248] bg-slate-50/60 dark:bg-[#0B0F17]/50 opacity-80'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[11px] text-slate-900 dark:text-white hc:text-black hc:dark:text-white truncate">
                  <span
                    className={`w-2 h-2 rounded-xs shrink-0 ${getSeveritySegmentColor(cls.severity)}`}
                    aria-hidden="true"
                  />
                  <span>
                    {cls.codePt} · {cls.labelPt}
                  </span>
                </span>
                <span className="font-mono tabular-nums text-[10px] text-slate-600 dark:text-slate-300 shrink-0">
                  {cls.rangeLabelPt}
                </span>
              </div>
              <div className="mt-0.5 text-[10px] text-slate-600 dark:text-slate-300 hc:text-black hc:dark:text-slate-200 font-mono tabular-nums">
                Rothermel {cls.rothermelFactorLabel}
                {isCurrent ? ' · Aplicável' : ''}
              </div>
            </div>
          );
        })}
      </div>

      {/* Operational & Legal takeaway for the active slope class */}
      <p className="text-[11px] text-slate-700 dark:text-slate-300 hc:text-black hc:dark:text-white leading-snug">
        <span className={`font-semibold ${getSeverityTextClass(activeClass.severity)}`}>
          {activeClass.codePt} ({activeClass.labelPt}):
        </span>{' '}
        {activeClass.machineryRulePt}
      </p>
    </div>
  );
};
