import type {
  DailyPirForecast,
  PirLevel,
  RegulatoryDeadlineConfig,
} from '../types/domain.ts';

export interface PirMeta {
  level: PirLevel;
  designation: string;
  colorHex: string;
  badgeBgLight: string;
  badgeTextLight: string;
  shortRule: string;
}

export const PIR_SCALE: Record<PirLevel, PirMeta> = {
  1: {
    level: 1,
    designation: 'Reduzido',
    colorHex: '#16A34A',
    badgeBgLight: '#DCFCE7',
    badgeTextLight: '#14532D',
    shortRule: 'Maquinaria metálica e trabalhos florestais permitidos.',
  },
  2: {
    level: 2,
    designation: 'Moderado',
    colorHex: '#65A30D',
    badgeBgLight: '#ECFCCB',
    badgeTextLight: '#365314',
    shortRule: 'Maquinaria permitida (recomendado meio de 1.ª intervenção no local).',
  },
  3: {
    level: 3,
    designation: 'Elevado',
    colorHex: '#EAB308',
    badgeBgLight: '#FEF9C3',
    badgeTextLight: '#713F12',
    shortRule: 'Condicionado: exige retenção de faúlhas e extintor 2 kg / mochila de água.',
  },
  4: {
    level: 4,
    designation: 'Muito Elevado',
    colorHex: '#EA580C',
    badgeBgLight: '#FFEDD5',
    badgeTextLight: '#7C2D12',
    shortRule: 'PROIBIDO usar lâmina metálica/discos, motosserra de risco e queimas.',
  },
  5: {
    level: 5,
    designation: 'Máximo',
    colorHex: '#991B1B',
    badgeBgLight: '#FEE2E2',
    badgeTextLight: '#7F1D1D',
    shortRule: 'INTERDIÇÃO TOTAL de maquinaria geradora de faísca, queimas e permanência em APPS.',
  },
};

const CARDINAL_8_PT = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] as const;

export function bearingToCardinalPt8(deg?: number): string | undefined {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return undefined;
  const norm = ((deg % 360) + 360) % 360;
  return CARDINAL_8_PT[Math.round(norm / 45) % 8];
}

export function formatLisbonDayPt(
  offsetDays: number,
  referenceDate: Date = new Date()
): { label: string; isoDate: string; month1to12: number } {
  const target = new Date(referenceDate.getTime() + offsetDays * 86_400_000);
  const isoParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target);
  const year = isoParts.find((p) => p.type === 'year')?.value ?? String(target.getUTCFullYear());
  const month = isoParts.find((p) => p.type === 'month')?.value ?? '01';
  const day = isoParts.find((p) => p.type === 'day')?.value ?? '01';
  const isoDate = `${year}-${month}-${day}`;

  const weekday = new Intl.DateTimeFormat('pt-PT', {
    timeZone: 'Europe/Lisbon',
    weekday: 'long',
  }).format(target);
  const capWeekday = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const prefix = offsetDays === 0 ? 'Hoje' : offsetDays === 1 ? 'Amanhã' : 'Depois de Amanhã';

  return {
    label: `${prefix} · ${capWeekday}`,
    isoDate,
    month1to12: Number(month) || 1,
  };
}

/**
 * Seasonally calibrated Portuguese meteorological fallback used ONLY when live IPMA RCM
 * or Open-Meteo ECMWF/IFS is unreachable (prevents summer 26-29 °C placeholders in winter).
 */
export function computeSeasonalRegionalMeteoFallback(params: {
  month1to12: number;
  lat?: number;
  catalogSummerPir: PirLevel;
  dayOffset?: number;
}): {
  pirLevel: PirLevel;
  tempMaxC: number;
  tempMinC: number;
  humidityMinPct: number;
  windKmh: number;
} {
  const m = params.month1to12;
  const lat = params.lat ?? 39.0;
  const northCoolAdjust = lat >= 40.3 ? -2 : lat <= 37.6 ? 2 : 0;
  const offset = params.dayOffset ?? 0;
  const dayDelta = offset === 1 ? 1 : offset === 2 ? -1 : 0;

  // Winter wet season (Nov-Feb)
  if (m === 11 || m === 12 || m === 1 || m === 2) {
    return {
      pirLevel: 1,
      tempMaxC: Math.round(15 + northCoolAdjust + dayDelta),
      tempMinC: Math.round(8 + northCoolAdjust),
      humidityMinPct: 62 - offset * 2,
      windKmh: 13 + offset * 2,
    };
  }

  // Spring / Autumn transition (Mar, Apr, Oct)
  if (m === 3 || m === 4 || m === 10) {
    const pir = Math.min(params.catalogSummerPir, 2) as PirLevel;
    return {
      pirLevel: pir,
      tempMaxC: Math.round(19 + northCoolAdjust + dayDelta),
      tempMinC: Math.round(11 + northCoolAdjust),
      humidityMinPct: 48 - pir * 2,
      windKmh: 14 + offset * 2,
    };
  }

  // May pre-summer transition
  if (m === 5) {
    const pir = Math.min(params.catalogSummerPir, 3) as PirLevel;
    return {
      pirLevel: pir,
      tempMaxC: Math.round(23 + northCoolAdjust + dayDelta),
      tempMinC: Math.round(13 + northCoolAdjust),
      humidityMinPct: 40 - pir * 2,
      windKmh: 15 + offset * 2,
    };
  }

  // Critical summer fire season (Jun-Sep)
  const pir = params.catalogSummerPir;
  return {
    pirLevel: pir,
    tempMaxC: Math.round(21 + pir * 2.5 + northCoolAdjust + dayDelta),
    tempMinC: Math.round(14 + pir * 1.2 + northCoolAdjust),
    humidityMinPct: Math.max(18, Math.round(58 - pir * 8)),
    windKmh: 10 + pir * 4 + offset,
  };
}

/**
 * Deterministic Operational Semaphore Matrix (DL n.º 82/2021 Art.º 66.º-69.º + ICNF)
 */
export function evaluateOperationalSemaphore(params: {
  dateLabel: string;
  isoDate: string;
  pirLevel: PirLevel;
  tempMaxC: number;
  tempMinC?: number;
  tempCurrentC?: number;
  humidityMinPct: number;
  humidityCurrentPct?: number;
  windKmh: number;
  windCurrentKmh?: number;
  windMaxKmh?: number;
  windDirectionDeg?: number;
  windDirectionCardinalPt?: string;
  precipitationMm?: number;
  observedAtLocalTime?: string;
  meteoLive?: boolean;
}): DailyPirForecast {
  const { pirLevel } = params;
  const meta = PIR_SCALE[pirLevel];

  const ruleOf30sTriggered = params.windKmh > 30 || params.humidityMinPct < 30;
  const safeMorningWindowPt =
    pirLevel <= 2 && !ruleOf30sTriggered
      ? '07h00–19h00 (dia favorável)'
      : pirLevel <= 3
        ? '06h30–11h00 (evitar pico térmico e vento > 30 km/h)'
        : pirLevel === 4
          ? '06h30–10h00 apenas fio de nylon s/ metal'
          : 'Interdito todo o dia (PIR Máximo)';

  if (pirLevel === 1 || pirLevel === 2) {
    return {
      ...params,
      designation: meta.designation,
      ruleOf30sTriggered,
      safeMorningWindowPt,
      nylonTrimmer: {
        status: 'ALLOWED',
        summary: 'PERMITIDO sem restrições horárias especiais.',
      },
      metalBladeMachinery: {
        status: ruleOf30sTriggered ? 'CONDITIONAL' : 'ALLOWED',
        summary: ruleOf30sTriggered
          ? 'CONDICIONADO (Regra dos 30): Vento > 30 km/h ou HR < 30% exige retenção de faúlhas e extintor 2 kg.'
          : 'PERMITIDO usar lâmina metálica, motosserra e grade de discos (recomendado extintor/água).',
      },
      debrisBurning: {
        status: ruleOf30sTriggered ? 'PROHIBITED' : 'CONDITIONAL',
        summary: ruleOf30sTriggered
          ? 'INTERDITO HOJE: Rajadas > 30 km/h ou HR < 30% impedem queima segura de amontoados.'
          : 'PERMITIDO apenas com registo prévio obrigatório na plataforma ICNF Queimas e Queimadas (808 200 520).',
      },
    };
  }

  if (pirLevel === 3) {
    return {
      ...params,
      designation: meta.designation,
      ruleOf30sTriggered,
      safeMorningWindowPt,
      nylonTrimmer: {
        status: 'ALLOWED',
        summary: 'PERMITIDO operar motorroçadora com cabeça de fio de nylon.',
      },
      metalBladeMachinery: {
        status: 'CONDITIONAL',
        summary: 'CONDICIONADO: Obrigatório dispositivo de retenção de faúlhas e meio de 1.ª intervenção (extintor 2 kg / pá / água).',
      },
      debrisBurning: {
        status: ruleOf30sTriggered ? 'PROHIBITED' : 'CONDITIONAL',
        summary: ruleOf30sTriggered
          ? 'PROIBIDO: Vento > 30 km/h ou HR < 30% agrava risco de escape em PIR Elevado.'
          : 'CONDICIONADO: Apenas fora da época crítica, vento fraco, faixa limpa de 2 m em redor e registo ICNF.',
      },
      affiliateTip: {
        title: 'Kit Obrigatório de 1.ª Intervenção (Extintor Florestal 2 kg + Cabeça Fio Polímero)',
        reason: 'Exigido em fiscalização GNR/SEPNA para operar maquinaria em dias de risco Elevado.',
        category: 'Segurança Operacional',
      },
    };
  }

  // Levels 4 (Muito Elevado) and 5 (Máximo)
  return {
    ...params,
    designation: meta.designation,
    ruleOf30sTriggered: true,
    safeMorningWindowPt,
    nylonTrimmer: {
      status: 'CONDITIONAL',
      summary:
        pirLevel === 5
          ? 'EVITAR nas horas de calor; interdito em Áreas Prioritárias de Prevenção e Segurança (APPS).'
          : 'PERMITIDO APENAS fio de nylon (sem peças metálicas de corte), evitando o período 11h00–19h00.',
    },
    metalBladeMachinery: {
      status: 'PROHIBITED',
      summary:
        'PROIBIDO POR LEI operar motorroçadoras com lâminas/discos metálicos, corta-matos e grades de discos (Art.º 68.º DL 82/2021 — contraordenação grave).',
    },
    debrisBurning: {
      status: 'PROHIBITED',
      summary:
        'ESTRITAMENTE PROIBIDO queimar amontoados ou sobrantes (infração muito grave / crime de incêndio rural).',
    },
    affiliateTip: {
      title: 'Cabeça Automática de Fio Nylon Torcido 3.0 mm + Roçadora Brushless 36V s/ Faísca',
      reason: 'Substitui o disco metálico proibido hoje em risco Muito Elevado/Máximo e elimina faúlhas em terreno pedregoso.',
      category: 'Equipamento Sem Faísca',
    },
  };
}

/**
 * FS3-057: Dynamic Versioned Calendar of Annual Statutory & Ministerial Fuel-Management Deadlines
 * - Standard baseline under Art.º 49.º n.º 1 do DL n.º 82/2021: May 31 (`YYYY-05-31`).
 * - Exceptional government extensions (e.g. Despacho n.º 3440/2026 extending 2026 to June 30)
 *   resolved dynamically by year from PostGIS `regulatory_deadlines_by_year`, DRE RSS, or env override.
 */
export const STATUTORY_DEADLINE_2026_ISO = '2026-06-30';
export const STATUTORY_DEADLINE_2026_LABEL_PT =
  '30 de junho de 2026 (Despacho n.º 3440/2026)';

const PT_MONTH_NAMES: Record<number, string> = {
  1: 'janeiro',
  2: 'fevereiro',
  3: 'março',
  4: 'abril',
  5: 'maio',
  6: 'junho',
  7: 'julho',
  8: 'agosto',
  9: 'setembro',
  10: 'outubro',
  11: 'novembro',
  12: 'dezembro',
};

const PT_MONTH_LOOKUP: Record<string, string> = {
  janeiro: '01',
  fevereiro: '02',
  marco: '03',
  março: '03',
  abril: '04',
  maio: '05',
  junho: '06',
  julho: '07',
  agosto: '08',
  setembro: '09',
  outubro: '10',
  novembro: '11',
  dezembro: '12',
};

function formatIsoDatePt(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return `${day} de ${PT_MONTH_NAMES[month] || 'maio'} de ${year}`;
}

export const DEFAULT_REGULATORY_DEADLINES_BY_YEAR: Record<number, RegulatoryDeadlineConfig> = {
  2025: {
    calendarYear: 2025,
    statutoryDeadlineIso: '2025-05-31',
    statutoryDeadlineFormattedPt: '31 de maio de 2025',
    dispatchLabelPt: 'Art.º 49.º n.º 1 do DL n.º 82/2021 (prazo ordinário SGIFR)',
    officialDreUrl: 'https://diariodarepublica.pt/dr/legislacao-consolidada/decreto-lei/2021-172745143',
    isExceptionalExtension: false,
    sourceMode: 'ENV_OR_DEFAULT_STATUTORY',
  },
  2026: {
    calendarYear: 2026,
    statutoryDeadlineIso: '2026-06-30',
    statutoryDeadlineFormattedPt: '30 de junho de 2026',
    dispatchLabelPt: 'Despacho n.º 3440/2026 (prorrogação oficial 2026)',
    officialDreUrl: 'https://diariodarepublica.pt/dr/pesquisa-avancada/despacho/3440-2026',
    isExceptionalExtension: true,
    sourceMode: 'ENV_OR_DEFAULT_STATUTORY',
  },
};

export function resolveRegulatoryDeadlineForYear(
  year = new Date().getUTCFullYear(),
  overrides?: Record<number, Partial<RegulatoryDeadlineConfig>>
): RegulatoryDeadlineConfig {
  const envIso =
    typeof process !== 'undefined' && process.env?.STATUTORY_FGC_DEADLINE_ISO
      ? process.env.STATUTORY_FGC_DEADLINE_ISO.trim()
      : '';
  const envMatchesYear = /^\d{4}-\d{2}-\d{2}$/.test(envIso) && Number(envIso.slice(0, 4)) === year;

  const base: RegulatoryDeadlineConfig = DEFAULT_REGULATORY_DEADLINES_BY_YEAR[year] ?? {
    calendarYear: year,
    statutoryDeadlineIso: `${year}-05-31`,
    statutoryDeadlineFormattedPt: `31 de maio de ${year}`,
    dispatchLabelPt: 'Art.º 49.º n.º 1 do DL n.º 82/2021',
    officialDreUrl: 'https://diariodarepublica.pt/dr/legislacao-consolidada/decreto-lei/2021-172745143',
    isExceptionalExtension: false,
    sourceMode: 'ENV_OR_DEFAULT_STATUTORY',
  };

  const override = overrides?.[year];
  const mergedIso =
    override?.statutoryDeadlineIso && /^\d{4}-\d{2}-\d{2}$/.test(override.statutoryDeadlineIso)
      ? override.statutoryDeadlineIso
      : envMatchesYear
        ? envIso
        : base.statutoryDeadlineIso;

  const isExtension =
    override?.isExceptionalExtension ?? (!mergedIso.endsWith('-05-31') || base.isExceptionalExtension);

  return {
    calendarYear: year,
    statutoryDeadlineIso: mergedIso,
    statutoryDeadlineFormattedPt:
      override?.statutoryDeadlineFormattedPt || formatIsoDatePt(mergedIso),
    dispatchLabelPt:
      override?.dispatchLabelPt ||
      (envMatchesYear && mergedIso !== base.statutoryDeadlineIso
        ? `Despacho Governamental de Prorrogação (${formatIsoDatePt(mergedIso)})`
        : base.dispatchLabelPt),
    officialDreUrl: override?.officialDreUrl || base.officialDreUrl,
    isExceptionalExtension: isExtension,
    sourceMode: override?.sourceMode || base.sourceMode,
    dreRssLastCheckedIso: override?.dreRssLastCheckedIso,
    dreRssMatchedDispatches: override?.dreRssMatchedDispatches,
  };
}

/**
 * FS3-057: Parses official Diário da República RSS XML (`diariodarepublica.pt` / `dre.pt`)
 * for ministerial dispatches extending fuel-management deadlines (`faixas de gestão de combustível` / `SGIFR`).
 */
export function parseDreRssForFuelManagementDispatches(rssXml: string): Array<{
  title: string;
  link: string;
  pubDateIso: string;
  detectedExtendedDeadlineIso?: string;
}> {
  if (!rssXml || typeof rssXml !== 'string') return [];
  const items: Array<{
    title: string;
    link: string;
    pubDateIso: string;
    detectedExtendedDeadlineIso?: string;
  }> = [];

  const stripXml = (val: string) =>
    val
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(rssXml)) !== null && items.length < 15) {
    const block = match[1];
    const titleRaw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '';
    const descRaw = /<description[^>]*>([\s\S]*?)<\/description>/i.exec(block)?.[1] || '';
    const linkRaw = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1] || '';
    const pubDateRaw = /<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1] || '';

    const title = stripXml(titleRaw).slice(0, 260);
    const desc = stripXml(descRaw).slice(0, 900);
    const link = stripXml(linkRaw);
    const combined = `${title} ${desc}`.toLowerCase();

    const matchesFuelMgmt =
      combined.includes('gestão de combustível') ||
      combined.includes('gestao de combustivel') ||
      combined.includes('faixas de gestão') ||
      combined.includes('fogos rurais') ||
      combined.includes('sgifr') ||
      combined.includes('3440/2026');

    if (!matchesFuelMgmt) continue;

    let safeLink = 'https://diariodarepublica.pt/dr/home';
    try {
      const parsedUrl = new URL(link);
      const host = parsedUrl.hostname.toLowerCase();
      if (
        parsedUrl.protocol === 'https:' &&
        (host === 'diariodarepublica.pt' ||
          host.endsWith('.diariodarepublica.pt') ||
          host === 'dre.pt' ||
          host.endsWith('.dre.pt'))
      ) {
        safeLink = parsedUrl.toString();
      }
    } catch {
      // Keep default official DRE portal URL
    }

    let detectedExtendedDeadlineIso: string | undefined;
    const ptDateMatch =
      /(?:até|ate|prorrogad[oa]\s+até)\s+(\d{1,2})\s+de\s+(abril|maio|junho|julho|agosto)\s+de\s+(20\d{2})/i.exec(
        `${title} ${desc}`
      ) ||
      /\b(\d{1,2})\s+de\s+(maio|junho|julho)\s+de\s+(20\d{2})\b/i.exec(`${title} ${desc}`);
    if (ptDateMatch) {
      const dayPadded = ptDateMatch[1].padStart(2, '0');
      const monthPadded = PT_MONTH_LOOKUP[ptDateMatch[2].toLowerCase()] || '05';
      const yr = ptDateMatch[3];
      detectedExtendedDeadlineIso = `${yr}-${monthPadded}-${dayPadded}`;
    }

    const parsedPub = pubDateRaw ? Date.parse(stripXml(pubDateRaw)) : NaN;
    const pubDateIso = Number.isFinite(parsedPub)
      ? new Date(parsedPub).toISOString()
      : new Date().toISOString();

    items.push({
      title: title || 'Despacho SGIFR — Diário da República',
      link: safeLink,
      pubDateIso,
      detectedExtendedDeadlineIso,
    });
  }

  return items;
}

function parseIsoDeadlineToUtcEnd(isoDate: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return new Date(Date.UTC(new Date().getUTCFullYear(), 4, 31, 23, 59, 59));
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59));
}

export function getStatutoryDeadlineStatus(
  referenceDate = new Date(),
  overrides?: Record<number, Partial<RegulatoryDeadlineConfig>>
): {
  deadlineLabel: string;
  legalOrderRef: string;
  daysRemaining: number;
  isPostDeadlineWindow: boolean;
  urgencyText: string;
  activeConfig: RegulatoryDeadlineConfig;
} {
  const year = referenceDate.getUTCFullYear();
  const thisYearCfg = resolveRegulatoryDeadlineForYear(year, overrides);
  const deadlineThisYear = parseIsoDeadlineToUtcEnd(thisYearCfg.statutoryDeadlineIso);

  const diffCurrent = Math.ceil(
    (deadlineThisYear.getTime() - referenceDate.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffCurrent >= 0) {
    const label = thisYearCfg.statutoryDeadlineFormattedPt;
    const legalOrderRef = thisYearCfg.dispatchLabelPt;
    return {
      deadlineLabel: label,
      legalOrderRef,
      daysRemaining: diffCurrent,
      isPostDeadlineWindow: false,
      urgencyText:
        diffCurrent <= 30
          ? `Faltam ${diffCurrent} dias para o termo do prazo legal (${label} · ${legalOrderRef})`
          : `${diffCurrent} dias até ao prazo obrigatório de ${label} (${legalOrderRef})`,
      activeConfig: thisYearCfg,
    };
  }

  const nextYear = year + 1;
  const nextYearCfg = resolveRegulatoryDeadlineForYear(nextYear, overrides);
  const nextDeadline = parseIsoDeadlineToUtcEnd(nextYearCfg.statutoryDeadlineIso);
  const nextLabel = nextYearCfg.statutoryDeadlineFormattedPt;
  const daysToNext = Math.ceil(
    (nextDeadline.getTime() - referenceDate.getTime()) / (1000 * 60 * 60 * 24)
  );

  return {
    deadlineLabel: nextLabel,
    legalOrderRef: thisYearCfg.isExceptionalExtension
      ? `Pós-prazo ${thisYearCfg.dispatchLabelPt} — fiscalização GNR/GTF ativa`
      : thisYearCfg.dispatchLabelPt,
    daysRemaining: daysToNext,
    isPostDeadlineWindow: true,
    urgencyText: thisYearCfg.isExceptionalExtension
      ? `Prazo ${year} (${thisYearCfg.statutoryDeadlineFormattedPt} · ${thisYearCfg.dispatchLabelPt}) ultrapassado · Manutenção permanente ativa (próximo ciclo: ${nextLabel})`
      : `Manutenção pós-época ativa · Próximo prazo legal: ${nextLabel} (${daysToNext} dias)`,
    activeConfig: thisYearCfg,
  };
}

/**
 * Despacho n.º 675/2026 — Anexo I Quadro 1 stepped shrub cover (%) vs. maximum allowed height (cm) (FS2-015):
 * - Cobertura arbustiva <= 20% (mosaico descontínuo): altura máx. 125 cm (1,25 m)
 * - Cobertura arbustiva > 20% e <= 35%: altura máx. 75 cm (0,75 m)
 * - Cobertura arbustiva > 35% e <= 50%: altura máx. 40 cm (0,40 m)
 * - Cobertura arbustiva > 50%: altura máx. 20 cm (0,20 m) + desbaste obrigatório até cobertura <= 50%
 */
export function evaluateAnexoIShrubSteppedTable(params: {
  shrubCoverPct: number;
  measuredHeightCm: number;
  soilRegime?: 'IRRIGATED_HERBACEOUS' | 'RAINFED_SCRUB' | 'FOREST_UNDERSTORY';
  zone: 'ZONE_1' | 'ZONE_2' | 'ZONE_3';
}): {
  maxAllowedHeightCm: number;
  maxAllowedCoverPct: number;
  requiresCoverThinning: boolean;
  compliant: boolean;
  tierLabelPt: string;
  ruleSummaryPt: string;
} {
  const cover = Math.max(0, Math.min(100, Number(params.shrubCoverPct) || 0));
  const height = Math.max(0, Number(params.measuredHeightCm) || 0);

  if (params.zone === 'ZONE_1') {
    const compliant = height <= 5 && cover <= 5;
    return {
      maxAllowedHeightCm: 5,
      maxAllowedCoverPct: 5,
      requiresCoverThinning: cover > 5,
      compliant,
      tierLabelPt: 'Zona 1 Imediata (0–2 m Inerte Mineral)',
      ruleSummaryPt: compliant
        ? 'Conforme Zona 1: substrato mineral/pavimentado sem estrato arbustivo.'
        : `Incumprimento Zona 1 (0–2 m): altura ${height} cm / cobertura ${cover}% (exigido pavimento ou solo mineral <= 5 cm).`,
    };
  }

  if (params.soilRegime === 'IRRIGATED_HERBACEOUS') {
    const compliant = height <= 20;
    return {
      maxAllowedHeightCm: 20,
      maxAllowedCoverPct: 100,
      requiresCoverThinning: false,
      compliant,
      tierLabelPt: 'Herbáceas / Regadio Ativo (máx. 20 cm)',
      ruleSummaryPt: compliant
        ? `Conforme Anexo I (Regadio): ${height} cm <= 20 cm.`
        : `Excede Anexo I (Regadio): ${height} cm > limite 20 cm.`,
    };
  }

  let maxAllowedHeightCm: number;
  let tierLabelPt: string;
  const requiresCoverThinning = cover > 50;

  if (cover <= 20) {
    maxAllowedHeightCm = params.zone === 'ZONE_2' ? 75 : 125;
    tierLabelPt = `Cobertura Arbustiva <= 20% (máx. ${maxAllowedHeightCm} cm)`;
  } else if (cover <= 35) {
    maxAllowedHeightCm = params.zone === 'ZONE_2' ? 50 : 75;
    tierLabelPt = `Cobertura Arbustiva 20–35% (máx. ${maxAllowedHeightCm} cm)`;
  } else if (cover <= 50) {
    maxAllowedHeightCm = 40;
    tierLabelPt = 'Cobertura Arbustiva 35–50% (máx. 40 cm)';
  } else {
    maxAllowedHeightCm = 20;
    tierLabelPt = 'Cobertura Arbustiva > 50% (máx. 20 cm + redução obrigatória p/ <= 50%)';
  }

  const compliant = !requiresCoverThinning && height <= maxAllowedHeightCm;
  return {
    maxAllowedHeightCm,
    maxAllowedCoverPct: 50,
    requiresCoverThinning,
    compliant,
    tierLabelPt,
    ruleSummaryPt: requiresCoverThinning
      ? `Incumprimento Anexo I (Despacho n.º 675/2026): cobertura arbustiva de ${cover}% excede o teto legal de 50% (exige roça seletiva e altura <= 20 cm).`
      : compliant
        ? `Conforme Quadro Escalonado Anexo I (${cover}% cobertura): ${height} cm <= ${maxAllowedHeightCm} cm.`
        : `Excede Quadro Escalonado Anexo I (${cover}% cobertura): ${height} cm > limite ${maxAllowedHeightCm} cm.`,
  };
}

/**
 * Resolves the statutory outer fuel-break radius under Art.º 49.º n.º 7 al. b) DL n.º 82/2021 (FS2-015):
 * - 100 m around population clusters (`isSettlementInterface100m`)
 * - 10 m when embedded in an exclusive agricultural / irrigated pasture COS matrix (`AGRICULTURE` / `EXCLUSIVE_AGRICULTURE`)
 * - 50 m in forest, woodland, or scrubland (`FOREST_SCRUB`)
 */
export function resolveStatutoryOuterBufferRadiusM(params: {
  landClass: 'FOREST_SCRUB' | 'AGRICULTURE' | 'URBAN_BUILT';
  isSettlementInterface100m?: boolean;
  cosDominantClass?: 'EXCLUSIVE_AGRICULTURE' | 'FOREST_SCRUB' | 'URBAN_INTERFACE';
}): 10 | 50 | 100 {
  if (params.isSettlementInterface100m) return 100;
  if (params.cosDominantClass === 'EXCLUSIVE_AGRICULTURE') return 10;
  if (params.cosDominantClass === 'FOREST_SCRUB') return 50;
  return params.landClass === 'FOREST_SCRUB' ? 50 : 10;
}

/**
 * Despacho n.º 675/2026 — Anexo I lookup table for maximum shrub/herbaceous height by soil regime (FS-031, FS2-015).
 * When `shrubCoverPct` is supplied, delegates to the stepped cover-vs-height matrix (`evaluateAnexoIShrubSteppedTable`).
 */
export function evaluateAnexoIShrubRule(params: {
  soilRegime: 'IRRIGATED_HERBACEOUS' | 'RAINFED_SCRUB' | 'FOREST_UNDERSTORY';
  measuredHeightCm: number;
  zone: 'ZONE_1' | 'ZONE_2' | 'ZONE_3';
  shrubCoverPct?: number;
}): {
  maxAllowedHeightCm: number;
  compliant: boolean;
  regimeLabelPt: string;
  ruleSummaryPt: string;
} {
  if (typeof params.shrubCoverPct === 'number' && Number.isFinite(params.shrubCoverPct)) {
    const stepped = evaluateAnexoIShrubSteppedTable({
      shrubCoverPct: params.shrubCoverPct,
      measuredHeightCm: params.measuredHeightCm,
      soilRegime: params.soilRegime,
      zone: params.zone,
    });
    return {
      maxAllowedHeightCm: stepped.maxAllowedHeightCm,
      compliant: stepped.compliant,
      regimeLabelPt: stepped.tierLabelPt,
      ruleSummaryPt: stepped.ruleSummaryPt,
    };
  }

  if (params.zone === 'ZONE_1') {
    const compliant = params.measuredHeightCm <= 5;
    return {
      maxAllowedHeightCm: 5,
      compliant,
      regimeLabelPt: 'Zona 1 Imediata (0–2 m Inerte)',
      ruleSummaryPt: compliant
        ? 'Conforme: faixa inerte mineral/pavimentada sem combustível superficial.'
        : `Incumprimento Zona 1: medidos ${params.measuredHeightCm} cm (exigido pavimento/solo mineral <= 5 cm).`,
    };
  }

  const table: Record<
    'IRRIGATED_HERBACEOUS' | 'RAINFED_SCRUB' | 'FOREST_UNDERSTORY',
    { maxCm: number; label: string }
  > = {
    IRRIGATED_HERBACEOUS: { maxCm: 20, label: 'Herbáceas / Regadio (máx. 20 cm)' },
    RAINFED_SCRUB: { maxCm: 50, label: 'Mato em Sequeiro (máx. 50 cm)' },
    FOREST_UNDERSTORY: {
      maxCm: params.zone === 'ZONE_2' ? 50 : 100,
      label:
        params.zone === 'ZONE_2'
          ? 'Sub-bosque em Zona Próxima 2–10 m (máx. 50 cm)'
          : 'Sub-bosque Descontínuo 10–50 m (máx. 100 cm c/ descontinuidade)',
    },
  };

  const entry = table[params.soilRegime];
  const compliant = params.measuredHeightCm <= entry.maxCm;
  return {
    maxAllowedHeightCm: entry.maxCm,
    compliant,
    regimeLabelPt: entry.label,
    ruleSummaryPt: compliant
      ? `Conforme Anexo I (Despacho n.º 675/2026): ${params.measuredHeightCm} cm <= limite ${entry.maxCm} cm.`
      : `Excede Anexo I (Despacho n.º 675/2026): ${params.measuredHeightCm} cm > limite máximo ${entry.maxCm} cm.`,
  };
}

/**
 * Despacho n.º 675/2026 — Vertical pruning requirement for trees < 8 m vs >= 8 m (FS-031).
 */
export function evaluateAnexoITreePruning(params: {
  treeHeightM: number;
  lowestBranchHeightM: number;
}): {
  requiredClearanceM: number;
  compliant: boolean;
  ruleExplanationPt: string;
} {
  const h = Math.max(1, params.treeHeightM);
  const requiredClearanceM = h < 8 ? Number((h * 0.5).toFixed(2)) : 4.0;
  const compliant = params.lowestBranchHeightM >= requiredClearanceM - 0.05;
  return {
    requiredClearanceM,
    compliant,
    ruleExplanationPt:
      h < 8
        ? `Árvore < 8 m (${h.toFixed(1)} m): exige desramação na metade inferior (${requiredClearanceM.toFixed(1)} m). Atual: ${params.lowestBranchHeightM.toFixed(1)} m.`
        : `Árvore >= 8 m (${h.toFixed(1)} m): exige desramação mínima de 4,0 m acima do solo. Atual: ${params.lowestBranchHeightM.toFixed(1)} m.`,
  };
}

/**
 * Hourly "Rule of 30s" operational check (Temp >= 30°C, Wind >= 30 km/h, or RH <= 30%) (FS-042).
 */
export function evaluateHourlyRuleOf30s(params: {
  hourLocal?: number;
  tempC: number;
  humidityPct: number;
  windKmh: number;
  pirLevel: PirLevel;
}): {
  status: 'SAFE_GREEN' | 'CAUTION_AMBER' | 'STOP_RED';
  breachedFactorsPt: string[];
  recommendationPt: string;
} {
  const hourLocal = params.hourLocal ?? new Date().getHours();
  const breached: string[] = [];
  if (params.tempC >= 30) breached.push(`Temperatura ${params.tempC.toFixed(0)} °C (>= 30 °C)`);
  if (params.humidityPct <= 30) breached.push(`Humidade ${params.humidityPct.toFixed(0)}% (<= 30%)`);
  if (params.windKmh >= 30) breached.push(`Vento ${params.windKmh.toFixed(0)} km/h (>= 30 km/h)`);

  if (params.pirLevel >= 5 || breached.length >= 2 || (params.pirLevel >= 4 && hourLocal >= 11 && hourLocal <= 19)) {
    return {
      status: 'STOP_RED',
      breachedFactorsPt: breached,
      recommendationPt: 'Suspender corte mecânico nesta janela horária; retomar entre as 06h30 e as 10h00.',
    };
  }
  if (params.pirLevel >= 3 || breached.length === 1) {
    return {
      status: 'CAUTION_AMBER',
      breachedFactorsPt: breached,
      recommendationPt: 'Operar preferencialmente com fio de nylon e manter extintor 2 kg + mochila de água a < 10 m.',
    };
  }
  return {
    status: 'SAFE_GREEN',
    breachedFactorsPt: [],
    recommendationPt: 'Janela horária favorável para trabalhos de gestão de combustível.',
  };
}

export interface SafeWorkPlannerSlot {
  isoDate: string;
  weekdayPt: string;
  isWeekend: boolean;
  pirLevel: PirLevel;
  bestWindowHoursPt: string;
  metalBladeStatus: 'ALLOWED' | 'CONDITIONAL' | 'PROHIBITED';
  nylonStatus: 'ALLOWED' | 'CONDITIONAL' | 'PROHIBITED';
  tempMaxC: number;
  humidityMinPct: number;
  windMaxKmh: number;
  actionLabelPt: string;
}

/**
 * Builds a 5-day / weekend Safe Work Window Planner so owners can schedule machinery safely (FS-054).
 */
export function buildFiveDaySafeWorkPlanner(params: {
  basePirToday: PirLevel;
  basePirTomorrow: PirLevel;
  basePirDay2: PirLevel;
  referenceDate?: Date;
  lat?: number;
  dailyMeteo?: Array<{
    isoDate: string;
    tempMaxC: number;
    humidityMinPct: number;
    windMaxKmh: number;
  }>;
}): SafeWorkPlannerSlot[] {
  const ref = params.referenceDate ?? new Date();
  const weekdaysShort: Record<string, string> = {
    domingo: 'Dom',
    'segunda-feira': 'Seg',
    'terça-feira': 'Ter',
    'quarta-feira': 'Qua',
    'quinta-feira': 'Qui',
    'sexta-feira': 'Sex',
    sábado: 'Sáb',
  };
  const pirs: PirLevel[] = [
    params.basePirToday,
    params.basePirTomorrow,
    params.basePirDay2,
    Math.max(1, Math.min(5, params.basePirDay2 - 1)) as PirLevel,
    params.basePirDay2,
  ];

  return pirs.map((pir, idx) => {
    const lisbonDay = formatLisbonDayPt(idx, ref);
    const isoDate = lisbonDay.isoDate;
    const target = new Date(ref.getTime() + idx * 86_400_000);
    const rawWeekday = new Intl.DateTimeFormat('pt-PT', {
      timeZone: 'Europe/Lisbon',
      weekday: 'long',
    })
      .format(target)
      .toLowerCase();
    const shortWd = weekdaysShort[rawWeekday] ?? rawWeekday.slice(0, 3);
    const isWeekend = shortWd === 'Dom' || shortWd === 'Sáb';
    const [, mm, dd] = isoDate.split('-');
    const weekdayPt = `${shortWd} ${dd}/${mm}`;

    const liveDay = params.dailyMeteo?.find((d) => d.isoDate === isoDate) ?? params.dailyMeteo?.[idx];
    const seasonalFb = computeSeasonalRegionalMeteoFallback({
      month1to12: lisbonDay.month1to12,
      lat: params.lat,
      catalogSummerPir: pir,
      dayOffset: Math.min(2, idx),
    });

    const tempMaxC = liveDay ? Math.round(liveDay.tempMaxC) : seasonalFb.tempMaxC;
    const humidityMinPct = liveDay ? Math.round(liveDay.humidityMinPct) : seasonalFb.humidityMinPct;
    const windMaxKmh = liveDay ? Math.round(liveDay.windMaxKmh) : seasonalFb.windKmh;

    const sem = evaluateOperationalSemaphore({
      dateLabel: weekdayPt,
      isoDate,
      pirLevel: pir,
      tempMaxC,
      humidityMinPct,
      windKmh: windMaxKmh,
    });

    return {
      isoDate,
      weekdayPt,
      isWeekend,
      pirLevel: pir,
      bestWindowHoursPt: sem.safeMorningWindowPt ?? '07h00–11h30',
      metalBladeStatus: sem.metalBladeMachinery.status,
      nylonStatus: sem.nylonTrimmer.status,
      tempMaxC,
      humidityMinPct,
      windMaxKmh,
      actionLabelPt:
        sem.metalBladeMachinery.status === 'ALLOWED'
          ? 'Ideal p/ disco metálico e trituração'
          : sem.metalBladeMachinery.status === 'CONDITIONAL'
            ? 'Manhã 06h30–11h00 c/ retenção faúlhas'
            : 'Apenas fio de nylon cedo (s/ lâmina)',
    };
  });
}

/**
 * Coima vs Cleaning Cost ROI Calculator under DL n.º 82/2021 Art.º 72.º (FS-050).
 */
export function computeCoimaVsCleaningEstimate(params: {
  mandatoryCleanAreaM2: number;
  avgSlopePct: number;
  ownerType?: 'SINGULAR' | 'COLETIVA';
  entityType?: 'PESSOA_SINGULAR' | 'PESSOA_COLETIVA';
  isPriorityParish?: boolean;
}): {
  fineMinEur: number;
  fineMaxEur: number;
  coerciveMunicipalExecutionEstEur: number;
  preventiveCleaningMinEur: number;
  preventiveCleaningMaxEur: number;
  savingsRatio: number;
  legalNotePt: string;
} {
  const isCollective =
    params.ownerType === 'COLETIVA' || params.entityType === 'PESSOA_COLETIVA';
  const area = Math.max(100, params.mandatoryCleanAreaM2);
  const slopeFactor = 1 + Math.max(0, params.avgSlopePct - 10) * 0.014;
  const rateMin = 0.22 * slopeFactor;
  const rateMax = 0.38 * slopeFactor;

  const preventiveCleaningMinEur = Math.round(Math.max(160, area * rateMin));
  const preventiveCleaningMaxEur = Math.round(Math.max(260, area * rateMax));
  const coerciveMunicipalExecutionEstEur = Math.round(preventiveCleaningMaxEur * 1.85 + 250);

  const fineMinEur = isCollective ? 3000 : params.isPriorityParish ? 1500 : 500;
  const fineMaxEur = isCollective ? 60000 : 5000;
  const midCleaning = (preventiveCleaningMinEur + preventiveCleaningMaxEur) / 2;
  const totalExposure = fineMinEur + coerciveMunicipalExecutionEstEur;
  const savingsRatio = Number((totalExposure / Math.max(1, midCleaning)).toFixed(1));

  return {
    fineMinEur,
    fineMaxEur,
    coerciveMunicipalExecutionEstEur,
    preventiveCleaningMinEur,
    preventiveCleaningMaxEur,
    savingsRatio,
    legalNotePt: isCollective
      ? 'Pessoa Coletiva (Art.º 72.º DL n.º 82/2021): coima de 3 000 € a 60 000 € acrescida do custo da execução coerciva municipal.'
      : 'Pessoa Singular (Art.º 72.º DL n.º 82/2021): coima até 5 000 € acrescida da fatura de execução coerciva camarária (Art.º 58.º).',
  };
}

export type ProtectedFloraLegalRegime =
  | 'PROHIBITED_HOLLY'
  | 'ICNF_PERMIT_QUERCUS'
  | 'UNPROTECTED_FLORA';

/**
 * Distinguishes strictly prohibited spontaneous Holly (`Ilex aquifolium` — `PROHIBITED_HOLLY`, DL n.º 423/89 + Despacho n.º 675/2026)
 * from Cork/Holm Oak (`Quercus suber` / `Quercus rotundifolia` — `ICNF_PERMIT_QUERCUS`, DL n.º 169/2001) per `FS3-014`.
 */
export function classifyProtectedFloraRegime(speciesHint: string): {
  regime: ProtectedFloraLegalRegime;
  fellingAllowedWithPermit: boolean;
  strictTotalCutBan: boolean;
  legalBasisPt: string;
  mandatoryActionPt: string;
} {
  const s = (speciesHint || '').toLowerCase();
  if (s.includes('ilex aquifolium') || s.includes('azevinho')) {
    return {
      regime: 'PROHIBITED_HOLLY',
      fellingAllowedWithPermit: false,
      strictTotalCutBan: true,
      legalBasisPt:
        'Decreto-Lei n.º 423/89 + Despacho n.º 675/2026 (Proteção Integral do Azevinho Espontâneo)',
      mandatoryActionPt:
        'CORTE TOTAL OU PARCIAL ESTRITAMENTE PROIBIDO. Preservar integralmente o azevinho espontâneo, limpando apenas o estrato herbáceo/arbustivo seco adjacente manualmente.',
    };
  }
  if (
    s.includes('quercus suber') ||
    s.includes('quercus rotundifolia') ||
    s.includes('quercus ilex') ||
    s.includes('sobreiro') ||
    s.includes('azinheira')
  ) {
    return {
      regime: 'ICNF_PERMIT_QUERCUS',
      fellingAllowedWithPermit: true,
      strictTotalCutBan: false,
      legalBasisPt:
        'Decreto-Lei n.º 169/2001 (alterado pelo DL n.º 155/2004) + Despacho n.º 675/2026',
      mandatoryActionPt:
        'Poda formativa ou abate excecional condicionado a AUTORIZAÇÃO PRÉVIA DO ICNF. Sem licença emitida, limpar apenas o mato sob a copa.',
    };
  }
  return {
    regime: 'UNPROTECTED_FLORA',
    fellingAllowedWithPermit: true,
    strictTotalCutBan: false,
    legalBasisPt: 'Anexo I do Despacho n.º 675/2026 + DL n.º 82/2021',
    mandatoryActionPt:
      'Aplicar critérios gerais de afastamento de copas (4 m gerais; 10 m em pinheiro-bravo e eucalipto) e desramação até 4 m.',
  };
}

/**
 * Evaluates Despacho n.º 675/2026 omitted special rules (`FS3-014`):
 * 1) `PROHIBITED_HOLLY` vs `ICNF_PERMIT_QUERCUS`
 * 2) `TIMBER_DEPOT_10M_BARE` (10 m vegetation-free immediate interface around forestry depots/landings)
 * 3) Preventive APA Public Water Domain authorization block on watercourses (Lei n.º 54/2005)
 */
export function evaluateDespacho675SpecialRules(params: {
  hasSpontaneousHolly?: boolean;
  hasProtectedQuercus?: boolean;
  hasTimberDepotStructure?: boolean;
  intersectsWatercourseOrRiparian?: boolean;
}): {
  immediateBareInterfaceRadiusM: 2 | 10;
  hollyStrictProhibitionActive: boolean;
  quercusIcnfPermitRequired: boolean;
  apaWaterDomainPreventiveBlock: boolean;
  blockingNoticesPt: string[];
} {
  const immediateBareInterfaceRadiusM: 2 | 10 = params.hasTimberDepotStructure ? 10 : 2;
  const hollyStrictProhibitionActive = Boolean(params.hasSpontaneousHolly);
  const quercusIcnfPermitRequired = Boolean(params.hasProtectedQuercus);
  const apaWaterDomainPreventiveBlock = Boolean(params.intersectsWatercourseOrRiparian);
  const blockingNoticesPt: string[] = [];

  if (hollyStrictProhibitionActive) {
    blockingNoticesPt.push(
      'PROHIBITED_HOLLY (Ilex aquifolium — DL n.º 423/89 & Despacho n.º 675/2026): Corte total ou parcial de azevinho espontâneo estritamente proibido.'
    );
  }
  if (quercusIcnfPermitRequired) {
    blockingNoticesPt.push(
      'ICNF_PERMIT_QUERCUS (Sobreiro/Azinheira — DL n.º 169/2001): Poda ou abate condicionado a autorização prévia expressa do ICNF.'
    );
  }
  if (params.hasTimberDepotStructure) {
    blockingNoticesPt.push(
      'TIMBER_DEPOT_10M_BARE (Despacho n.º 675/2026): Carregadouros e depósitos de produtos florestais exigem faixa imediata de 10 m sem vegetação (0–10 m solo mineral/inerte).'
    );
  }
  if (apaWaterDomainPreventiveBlock) {
    blockingNoticesPt.push(
      'BLOQUEIO PREVENTIVO APA (Lei n.º 54/2005 & Despacho n.º 675/2026): Intervenções no Domínio Público Hídrico carecem de autorização prévia da APA — proibido corte raso ripícola e maquinaria pesada no leito/margens.'
    );
  }

  return {
    immediateBareInterfaceRadiusM,
    hollyStrictProhibitionActive,
    quercusIcnfPermitRequired,
    apaWaterDomainPreventiveBlock,
    blockingNoticesPt,
  };
}

/**
 * Evaluates ICNF Queimas de Amontoados & Manifesto de Corte / Espécies Protegidas obligations (FS-034, FS3-014).
 */
export function evaluateDebrisBurningAndCorteRules(params: {
  pirLevel: PirLevel;
  windKmh: number;
  humidityPct: number;
  hasProtectedOaks: boolean;
  hasSpontaneousHolly?: boolean;
  intersectsWatercourseApa?: boolean;
  fellingConifersOrEucalypts: boolean;
}): {
  queimaAllowed: boolean;
  queimaPortalNotePt: string;
  cortePermitNotePt: string;
  apaWaterNotePt?: string;
  icnfPhone: string;
} {
  const rule30Blocked = params.windKmh > 30 || params.humidityPct < 30;
  const queimaAllowed = params.pirLevel <= 2 && !rule30Blocked;
  return {
    queimaAllowed,
    queimaPortalNotePt: queimaAllowed
      ? 'Comunicação Prévia obrigatória na aplicação ICNF "Queimas e Queimadas" ou Linha 808 200 520 antes de acender.'
      : 'Queima de amontoados INTERDITA hoje (PIR >= 3 ou Vento > 30 km/h / HR < 30%). Opte por biotrituração / estilhaçamento no local.',
    cortePermitNotePt: params.hasSpontaneousHolly
      ? 'PROIBIÇÃO ABSOLUTA (Azevinho Espontâneo · DL n.º 423/89 + Despacho n.º 675/2026): Corte total ou parcial estritamente proibido.'
      : params.hasProtectedOaks
        ? 'ICNF_PERMIT_QUERCUS: Proibido podar/abater sobreiros ou azinheiras sem autorização prévia do ICNF (DL n.º 169/2001).'
        : params.fellingConifersOrEucalypts
          ? 'Corte/transporte de pinheiro ou eucalipto exige Manifesto de Corte de Árvores (SiCorte ICNF) + declaração NemaLab para coníferas.'
          : 'Desramação e roça de mato não carecem de Manifesto SiCorte, salvo comercialização de madeira.',
    apaWaterNotePt: params.intersectsWatercourseApa
      ? 'Domínio Público Hídrico: qualquer intervenção em leitos e margens de linhas de água carece de autorização prévia da APA (Lei n.º 54/2005).'
      : undefined,
    icnfPhone: '808 200 520',
  };
}

/**
 * Evaluates the 6-point "Casa Segura" self-protection structural vulnerability score (FS-051).
 */
export function evaluateCasaSeguraScore(state?: {
  roofAndGuttersClean: boolean;
  emberMesh3mmVents: boolean;
  doubleGlazedOrShutters: boolean;
  firewoodAndGasOver10m: boolean;
  nonCombustibleZone0to2m: boolean;
  emergencyVehicleAccess35m: boolean;
}): {
  score0to100: number;
  grade: 'A' | 'B' | 'C' | 'D';
  insurerDiscountEligible: boolean;
  criticalGapsPt: string[];
  summaryPt: string;
} {
  const s = state ?? {
    roofAndGuttersClean: true,
    emberMesh3mmVents: false,
    doubleGlazedOrShutters: true,
    firewoodAndGasOver10m: true,
    nonCombustibleZone0to2m: true,
    emergencyVehicleAccess35m: true,
  };

  let score = 0;
  const gaps: string[] = [];

  if (s.roofAndGuttersClean) score += 22;
  else gaps.push('Remover caruma e folhas secas de caleiras e beirados (principal foco de ignição por fagulhas).');

  if (s.nonCombustibleZone0to2m) score += 22;
  else gaps.push('Consolidar faixa inerte 0–2 m (gravilha, lajeta ou terra mineral junto às paredes).');

  if (s.firewoodAndGasOver10m) score += 18;
  else gaps.push('Afastar pilhas de lenha, sobrantes e botijas de gás a pelo menos 10 metros da habitação.');

  if (s.emberMesh3mmVents) score += 14;
  else gaps.push('Instalar rede metálica anti-fagulha (malha <= 3 mm) em chaminés e respiradouros.');

  if (s.doubleGlazedOrShutters) score += 12;
  else gaps.push('Proteger vãos envidraçados expostos ao quadrante de vento com portadas ou vidro duplo temperado.');

  if (s.emergencyVehicleAccess35m) score += 12;
  else gaps.push('Garantir largura livre >= 3,5 m no acesso para viaturas de socorro (VFCI).');

  const grade: 'A' | 'B' | 'C' | 'D' =
    score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D';

  return {
    score0to100: score,
    grade,
    insurerDiscountEligible: score >= 80,
    criticalGapsPt: gaps,
    summaryPt:
      grade === 'A'
        ? 'Autoproteção Estrutural Classe A — Elegível para Dossiê InsurTech Multirriscos Habitação.'
        : grade === 'B'
          ? 'Autoproteção Classe B — Bom nível; feche 1 lacuna estrutural para atingir Classe A.'
          : 'Vulnerabilidade estrutural a projeção de fagulhas — reveja os pontos assinalados.',
  };
}

/**
 * Deterministic canonical string builder for SHA-256 certificate hashing.
 * Preserves exact backward-compatibility with existing verified certificates.
 */
export function buildCanonicalCertificatePayload(input: {
  shortCode: string;
  parcelId: string;
  dico: string;
  ownerNif: string;
  cleanedAreaM2: number;
  pirLevelAtWork: number;
  issuedAt: string;
}): string {
  return [
    'FAIXASEGURA-SGIFR-V2026',
    input.shortCode.trim().toUpperCase(),
    input.parcelId.trim(),
    input.dico.trim(),
    input.ownerNif.replace(/\s+/g, ''),
    input.cleanedAreaM2.toFixed(2),
    String(input.pirLevelAtWork),
    input.issuedAt,
  ].join('|');
}

/**
 * Computes SHA-256 hex digest using Web Crypto API (works identically in Browser and Node 22).
 */
export async function computeSha256Hex(canonicalPayload: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(canonicalPayload);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Deterministic RAG Legal Knowledge Base for DL n.º 82/2021, Despacho n.º 675/2026, Despacho n.º 3440/2026 & DL n.º 169/2001.
 */
export function answerLegalFieldQuestion(question: string): {
  answer: string;
  legalBasis: string;
  keyAction: string;
} {
  const q = question.toLowerCase();

  if (q.includes('prazo') || q.includes('data') || q.includes('maio') || q.includes('junho') || q.includes('multa') || q.includes('coima')) {
    return {
      answer:
        'Em 2026, o prazo obrigatório para conclusão das faixas de gestão de combustível foi prorrogado excecionalmente de 31 de maio para 30 de junho de 2026 pelo Despacho n.º 3440/2026. Após essa data, o incumprimento constitui contraordenação punível com coima até 5 000 € (pessoas singulares) ou até 60 000 € (pessoas coletivas), além da execução coerciva municipal a expensas do proprietário.',
      legalBasis: 'Despacho n.º 3440/2026 + Artigos 49.º, 58.º e 72.º do Decreto-Lei n.º 82/2021',
      keyAction: 'Concluir a limpeza e emitir o Auto Digital assinado com Ed25519 antes de 30 de junho de 2026.',
    };
  }

  if (q.includes('sobreiro') || q.includes('azinheira') || q.includes('cortiça')) {
    return {
      answer:
        'Não pode abater nem podar intensivamente sobreiros (Quercus suber) ou azinheiras (Quercus rotundifolia) sem autorização expressa prévia do ICNF, mesmo dentro da faixa de 50 metros. Deve apenas limpar o estrato arbustivo/ervas secas sob a copa e remover ramos secos inferiores com corte cuidado.',
      legalBasis: 'Decreto-Lei n.º 169/2001 (Proteção do Sobreiro e Azinheira) conjugado com o DL n.º 82/2021',
      keyAction: 'Preservar os exemplares e registar a sua conservação no Auto Digital de Conformidade.',
    };
  }

  if (q.includes('fruto') || q.includes('limoeiro') || q.includes('figueira') || q.includes('oliveira') || q.includes('jardim') || q.includes('ornament')) {
    return {
      answer:
        'Árvores de fruto isoladas, oliveiras produtivas e espécies ornamentais de jardim não exigem abate obrigatório, desde que assegurada a descontinuidade vertical (ausência de ervas secas ou silvado contínuo debaixo da copa) e que os ramos não se projetem sobre o telhado nem a menos de 5 metros de chaminés/paredes na Zona Próxima.',
      legalBasis: 'Despacho n.º 675/2026, de 21 de janeiro (Anexo I) + Critérios Técnicos SGIFR (DL n.º 82/2021)',
      keyAction: 'Manter o solo mineral/relva curta (<= 20 cm em regadio) sob a copa e afastar ramos da cobertura.',
    };
  }

  if (q.includes('vizinho') || q.includes('abandonad') || q.includes('muro') || q.includes('estrema')) {
    return {
      answer:
        'A obrigação da faixa de 50 metros mede-se a partir da parede exterior da sua habitação, projetando-se para dentro do terreno vizinho. Se o proprietário confinante não limpar até ao prazo legal (30 de junho em 2026), a Câmara Municipal tem competência para notificar (mesmo por edital de 5 dias quando o dono é desconhecido) e realizar execução coerciva a expensas do infrator.',
      legalBasis: 'Artigos 49.º, 57.º e 58.º do Decreto-Lei n.º 82/2021 + Despacho n.º 3440/2026',
      keyAction: 'Emitir o Requerimento Formal "Vizinho Incumpridor" com ortofoto e QR assinado GTF (KML/GeoJSON).',
    };
  }

  if (q.includes('azevinho') || q.includes('ilex')) {
    return {
      answer:
        'O corte total ou parcial, arranque ou colheita de azevinho espontâneo (Ilex aquifolium) é estritamente proibido em Portugal Continental, mesmo dentro de faixas de gestão de combustível (regime PROHIBITED_HOLLY distinto do sobreiro/azinheira). Limpe apenas manualmente o mato seco rasteiro à volta sem danificar o exemplar.',
      legalBasis: 'Decreto-Lei n.º 423/89 + Despacho n.º 675/2026 (Proteção Integral do Azevinho)',
      keyAction: 'Sinalizar o azevinho espontâneo no mapa e proibir qualquer corte pela equipa de limpeza.',
    };
  }

  if (q.includes('carregadouro') || q.includes('depósito') || q.includes('deposito') || q.includes('rolaria')) {
    return {
      answer:
        'Os carregadouros e depósitos de produtos florestais ou biomassa exigem uma zona de interface imediata de 10 metros totalmente desprovida de vegetação (0–10 m de solo mineral/inerte, em vez dos 2 m aplicáveis a habitações comuns).',
      legalBasis: 'Despacho n.º 675/2026 (Regra Especial Carregadouros e Depósitos Florestais — TIMBER_DEPOT_10M_BARE)',
      keyAction: 'Garantir faixa mineral limpa de 10 m em redor de todo o perímetro do carregadouro.',
    };
  }

  if (q.includes('apa') || q.includes('ribeira') || q.includes('linha de água') || q.includes('hídrico') || q.includes('hidrico')) {
    return {
      answer:
        'As intervenções no Domínio Público Hídrico (leitos e margens de cursos de água) carecem de autorização prévia da Agência Portuguesa do Ambiente (APA), sendo proibido o corte raso da galeria ripícola autóctone e a mobilização mecânica pesada dos taludes.',
      legalBasis: 'Lei n.º 54/2005 (Titularidade dos Recursos Hídricos) + Despacho n.º 675/2026',
      keyAction: 'Solicitar título/comunicação prévia à APA antes de intervir na margem e preservar a galeria ripícola.',
    };
  }

  if (q.includes('e-redes') || q.includes('eletric') || q.includes('elétric') || q.includes('poste') || q.includes('linha') || q.includes('tensão') || q.includes('subterr')) {
    return {
      answer:
        'Apenas nas linhas AÉREAS de Média Tensão (faixa mínima de 7 m para cada lado do eixo) e Alta Tensão (10 m para cada lado) a gestão de combustível cabe à E-REDES/REN. Cabos subterrâneos NÃO isentam o proprietário de limpar a superfície, e o traçado Open Data é uma aproximação cartográfica que deve ser confirmada nos apoios físicos no terreno.',
      legalBasis: 'Artigo 49.º do Decreto-Lei n.º 82/2021 + Especificação Técnica E-REDES Open Data',
      keyAction: 'Confirmar os postes/apoios aéreos no terreno antes de descontar a Zona Azul.',
    };
  }

  if (q.includes('queima') || q.includes('sobrante') || q.includes('fogueira') || q.includes('manifesto')) {
    return {
      answer:
        'A queima de matos cortados e amontoados é estritamente proibida nos dias de risco Elevado, Muito Elevado ou Máximo, ou com vento > 30 km/h. Nos dias de risco Reduzido/Moderado exige sempre comunicação prévia obrigatória na aplicação ICNF Queimas e Queimadas (ou Linha 808 200 520). Privilegie o estilhaçamento/biotrituração no local.',
      legalBasis: 'Artigos 66.º e 67.º do Decreto-Lei n.º 82/2021 + Portal ICNF Queimas',
      keyAction: 'Verificar o Semáforo e a Regra dos 30 antes de qualquer queima ou optar por biotriturador.',
    };
  }

  if (q.includes('roçadora') || q.includes('disco') || q.includes('motosserra') || q.includes('sábado') || q.includes('domingo') || q.includes('horário')) {
    return {
      answer:
        'Nos dias em que o IPMA classifica o concelho com Perigo de Incêndio Rural (PIR) Muito Elevado (Nível 4) ou Máximo (Nível 5), é proibido usar motorroçadoras com lâminas ou discos metálicos, corta-matos e grades de discos. Nesses dias, apenas cabeças de fio de nylon (polímero não metálico) podem ser usadas com precaução nas primeiras horas da manhã (06h30–10h00).',
      legalBasis: 'Artigo 68.º e 69.º do Decreto-Lei n.º 82/2021 (Maquinaria e Equipamentos)',
      keyAction: 'Consultar o Planeador de Janela Segura de 5 Dias antes de ligar equipamento no fim de semana.',
    };
  }

  return {
    answer:
      'O Despacho n.º 675/2026 (Anexo I) estrutura a envolvente dos edifícios (50 m) em três coroas: Zona 1 Imediata (0–2 m, faixa inerte sem vegetação), Zona 2 Próxima (2–10 m, herbáceas <= 20 cm em regadio ou mato <= 50 cm em sequeiro, zero copas sobre o telhado) e Zona 3 Alargada (10–50 m, copas afastadas >= 4 m, ou >= 10 m em pinheiro-bravo e eucalipto, com desramação de 50% até 8 m ou mín. 4 m).',
    legalBasis: 'Decreto-Lei n.º 82/2021 + Despacho n.º 675/2026 + Despacho n.º 3440/2026',
    keyAction: 'Verificar no separador Mapa & Faixas as áreas exatas de cada coroa e a conformidade Anexo I.',
  };
}
