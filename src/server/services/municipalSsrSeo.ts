import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import {
  FULL_PORTUGAL_MUNICIPALITIES,
  findMunicipalityBySlugOrDico,
  getParishesByMunicipality,
  slugifyMunicipalityName,
} from '../../data/portugalAdminCatalog.ts';
import {
  STATUTORY_DEADLINE_2026_LABEL_PT,
  computeCoimaVsCleaningEstimate,
  computeSeasonalRegionalMeteoFallback,
  evaluateOperationalSemaphore,
  formatLisbonDayPt,
} from '../../lib/pirRules.ts';
import { computeWeakEtag } from '../middlewares/singleflightAndCache.ts';

export interface MunicipalInitialOverviewData {
  municipality: string;
  slug: string;
  district: string;
  dico: string;
  dicofreDefault: string;
  parishName: string | null;
  parishSlug: string | null;
  parishesList: string[];
  isPriorityParishDefault: boolean;
  statutoryDeadlineLabelPt: string;
  legalFrameworkPt: string;
  semaphoreToday: ReturnType<typeof evaluateOperationalSemaphore>;
  b2gAnonymizedStats: {
    monitoredParcelsCount: number;
    verifiedCertificatesCount: number;
    accreditedProvidersCount: number;
    priorityEnforcementTierPt: string;
  };
}

export interface MunicipalSeoMetadata {
  municipalityName: string;
  municipalitySlug: string;
  dico: string;
  district: string;
  parishName: string | null;
  parishSlug: string | null;
  canonicalUrl: string;
  title: string;
  description: string;
  h1Heading: string;
  summaryParagraphPt: string;
  jsonLdString: string;
  initialOverviewPayload: MunicipalInitialOverviewData;
}

export function escapeHtmlText(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function serializeSafeJsonLd(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function resolveParishFromSlug(params: {
  dico: string;
  municipalityName: string;
  freguesiaSlug?: string | null;
}): { parishName: string | null; parishSlug: string | null } {
  const cleanSlug = (params.freguesiaSlug ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');
  if (!cleanSlug) {
    return { parishName: null, parishSlug: null };
  }

  const parishes = getParishesByMunicipality({
    dico: params.dico,
    municipalityName: params.municipalityName,
  });

  const exactMatch = parishes.find((p) => slugifyMunicipalityName(p) === cleanSlug);
  if (exactMatch) {
    return { parishName: exactMatch, parishSlug: slugifyMunicipalityName(exactMatch) };
  }

  const partialMatch = parishes.find((p) => slugifyMunicipalityName(p).includes(cleanSlug));
  if (partialMatch) {
    return { parishName: partialMatch, parishSlug: slugifyMunicipalityName(partialMatch) };
  }

  const humanized = cleanSlug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return { parishName: humanized || null, parishSlug: humanized ? cleanSlug : null };
}

export function buildMunicipalSeoMetadata(params: {
  concelhoSlug: string;
  freguesiaSlug?: string | null;
  baseUrl?: string;
}): MunicipalSeoMetadata {
  const cleanConcelho = decodeURIComponent(String(params.concelhoSlug ?? 'sintra'))
    .trim()
    .toLowerCase();

  const muni =
    findMunicipalityBySlugOrDico(cleanConcelho) ??
    findMunicipalityBySlugOrDico('sintra') ??
    FULL_PORTUGAL_MUNICIPALITIES[0];

  const municipalitySlug = slugifyMunicipalityName(muni.name);
  const { parishName, parishSlug } = resolveParishFromSlug({
    dico: muni.dico,
    municipalityName: muni.name,
    freguesiaSlug: params.freguesiaSlug,
  });
  const parishesList = getParishesByMunicipality({
    dico: muni.dico,
    municipalityName: muni.name,
  });

  const normalizedBase = (
    params.baseUrl ||
    process.env.APP_URL ||
    'https://faixasegura.pt'
  ).replace(/\/+$/, '');

  const routePath = parishSlug
    ? `/regras/${municipalitySlug}/${parishSlug}`
    : `/regras/${municipalitySlug}`;
  const canonicalUrl = `${normalizedBase}${routePath}`;

  const lisbonToday = formatLisbonDayPt(0);
  const seasonalToday = computeSeasonalRegionalMeteoFallback({
    month1to12: lisbonToday.month1to12,
    lat: muni.defaultCenter.lat,
    catalogSummerPir: muni.basePirToday,
    dayOffset: 0,
  });
  const semaphore = evaluateOperationalSemaphore({
    dateLabel: lisbonToday.label,
    isoDate: lisbonToday.isoDate,
    pirLevel: seasonalToday.pirLevel,
    tempMaxC: seasonalToday.tempMaxC,
    tempMinC: seasonalToday.tempMinC,
    humidityMinPct: seasonalToday.humidityMinPct,
    windKmh: seasonalToday.windKmh,
  });

  const coimaEstimate = computeCoimaVsCleaningEstimate({
    mandatoryCleanAreaM2: 1850,
    avgSlopePct: 15,
    ownerType: 'SINGULAR',
    isPriorityParish: muni.isPriorityParishDefault,
  });

  const locationLabel = parishName ? `${parishName}, ${muni.name}` : muni.name;
  const title = parishName
    ? `Limpeza de Terrenos em ${parishName}, ${muni.name} (2026) | FaixaSegura`
    : `Limpeza de Terrenos em ${muni.name} (2026) — Prazo 30 Junho e Regras | FaixaSegura`;

  const description = `Regras oficiais de limpeza de mato em ${locationLabel} (${muni.district}): prazo até ${STATUTORY_DEADLINE_2026_LABEL_PT}, semáforo IPMA Nível ${semaphore.pirLevel} (${semaphore.designation}) e simulador de coimas DL 82/2021.`;

  const h1Heading = parishName
    ? `Regras de Limpeza de Terrenos na Freguesia de ${parishName}, ${muni.name} (2026)`
    : `Regras de Limpeza de Terrenos e Faixas de Combustível em ${muni.name} (2026)`;

  const summaryParagraphPt = `Guia concelhio SGIFR para ${locationLabel} (Distrito de ${muni.district}, DICO ${muni.dico}): coroas obrigatórias de 0–2 m, 2–10 m e 10–50 m (Despacho n.º 675/2026), prazo prorrogado até ${STATUTORY_DEADLINE_2026_LABEL_PT} (Despacho n.º 3440/2026) e limpeza preventiva estimada entre ${coimaEstimate.preventiveCleaningMinEur} € e ${coimaEstimate.preventiveCleaningMaxEur} € face a coimas até ${coimaEstimate.fineMaxEur.toLocaleString('pt-PT')} € (Art.º 72.º DL n.º 82/2021).`;

  const initialOverviewPayload: MunicipalInitialOverviewData = {
    municipality: muni.name,
    slug: municipalitySlug,
    district: muni.district,
    dico: muni.dico,
    dicofreDefault: `${muni.dico}01`,
    parishName,
    parishSlug,
    parishesList,
    isPriorityParishDefault: muni.isPriorityParishDefault,
    statutoryDeadlineLabelPt: STATUTORY_DEADLINE_2026_LABEL_PT,
    legalFrameworkPt: 'Decreto-Lei n.º 82/2021 + Despachos n.º 675/2026 e n.º 3440/2026',
    semaphoreToday: semaphore,
    b2gAnonymizedStats: {
      monitoredParcelsCount: 1,
      verifiedCertificatesCount: 1,
      accreditedProvidersCount: 2,
      priorityEnforcementTierPt: muni.isPriorityParishDefault
        ? 'Freguesia Prioritária APPF (Fiscalização GNR/SEPNA 1.ª Fase)'
        : 'Regime Geral Municipal SGIFR',
    },
  };

  const jsonLdPayload = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'GovernmentService',
        name: `Conformidade de Faixas de Gestão de Combustível em ${locationLabel}`,
        serviceType: 'Sistema de Gestão Integrada de Fogos Rurais (SGIFR)',
        url: canonicalUrl,
        areaServed: {
          '@type': 'AdministrativeArea',
          name: `${locationLabel}, Distrito de ${muni.district}, Portugal`,
        },
        provider: {
          '@type': 'Organization',
          name: 'FaixaSegura Portugal',
        },
      },
      {
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: `Qual é o prazo obrigatório para limpar terrenos em ${locationLabel} em 2026?`,
            acceptedAnswer: {
              '@type': 'Answer',
              text: `Em 2026, o prazo legal para execução das faixas de gestão de combustível em ${locationLabel} termina a 30 de junho de 2026, ao abrigo do Despacho n.º 3440/2026 e do Decreto-Lei n.º 82/2021.`,
            },
          },
          {
            '@type': 'Question',
            name: `Qual é o valor da coima por falta de limpeza de terrenos em ${locationLabel}?`,
            acceptedAnswer: {
              '@type': 'Answer',
              text: `Nos termos do Artigo 72.º do Decreto-Lei n.º 82/2021, as coimas atingem 5 000 € para pessoas singulares e até 60 000 € para pessoas coletivas, acrescidas dos custos de execução coerciva municipal.`,
            },
          },
          {
            '@type': 'Question',
            name: `Como funcionam as faixas de 0–2 m, 2–10 m e 10–50 m em ${muni.name}?`,
            acceptedAnswer: {
              '@type': 'Answer',
              text: `Segundo o Anexo I do Despacho n.º 675/2026: faixa inerte sem lenha nem vegetação entre 0 e 2 m; estrato herbáceo até 20 cm ou mato até 50 cm sem ramos sobre o telhado entre 2 e 10 m; copas afastadas no mínimo 4 m (10 m em pinheiro-bravo e eucalipto) e desramadas até 4 m entre 10 e 50 m.`,
            },
          },
        ],
      },
    ],
  };

  return {
    municipalityName: muni.name,
    municipalitySlug,
    dico: muni.dico,
    district: muni.district,
    parishName,
    parishSlug,
    canonicalUrl,
    title,
    description,
    h1Heading,
    summaryParagraphPt,
    jsonLdString: serializeSafeJsonLd(jsonLdPayload),
    initialOverviewPayload,
  };
}

export function injectMunicipalSeoIntoHtml(rawHtml: string, meta: MunicipalSeoMetadata): string {
  const safeTitle = escapeHtmlText(meta.title);
  const safeDesc = escapeHtmlText(meta.description);
  const safeUrl = escapeHtmlText(meta.canonicalUrl);
  const safeH1 = escapeHtmlText(meta.h1Heading);
  const safeSummary = escapeHtmlText(meta.summaryParagraphPt);
  const safeInitialDataJson = serializeSafeJsonLd(meta.initialOverviewPayload);

  let html = rawHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);

  if (/<meta\s+name="description"[^>]*>/i.test(html)) {
    html = html.replace(
      /<meta\s+name="description"[^>]*>/i,
      `<meta name="description" content="${safeDesc}" />`
    );
  } else {
    html = html.replace('</head>', `  <meta name="description" content="${safeDesc}" />\n  </head>`);
  }

  if (/<meta\s+property="og:title"[^>]*>/i.test(html)) {
    html = html.replace(
      /<meta\s+property="og:title"[^>]*>/i,
      `<meta property="og:title" content="${safeTitle}" />`
    );
  }
  if (/<meta\s+property="og:description"[^>]*>/i.test(html)) {
    html = html.replace(
      /<meta\s+property="og:description"[^>]*>/i,
      `<meta property="og:description" content="${safeDesc}" />`
    );
  }

  const extraHeadTags = [
    `<link rel="canonical" href="${safeUrl}" />`,
    `<meta property="og:url" content="${safeUrl}" />`,
    `<meta property="og:site_name" content="FaixaSegura" />`,
    `<meta name="twitter:title" content="${safeTitle}" />`,
    `<meta name="twitter:description" content="${safeDesc}" />`,
    `<script id="faixasegura-ssr-jsonld" type="application/ld+json">${meta.jsonLdString}</script>`,
    `<script id="faixasegura-initial-municipal-data">window.__INITIAL_MUNICIPAL_DATA__ = ${safeInitialDataJson};</script>`,
  ].join('\n    ');

  html = html.replace('</head>', `    ${extraHeadTags}\n  </head>`);

  const noscriptSummary = `<noscript data-ssr-seo="municipal"><main><h1>${safeH1}</h1><p>${safeSummary}</p></main></noscript>`;
  if (html.includes('</body>')) {
    html = html.replace('</body>', `    ${noscriptSummary}\n  </body>`);
  }

  return html;
}

export function createMunicipalSeoSsrHandler(rootDir: string): {
  attachVite: (viteServer: { transformIndexHtml: (url: string, html: string) => Promise<string> }) => void;
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>;
} {
  let viteRef: { transformIndexHtml: (url: string, html: string) => Promise<string> } | null = null;

  return {
    attachVite(viteServer) {
      viteRef = viteServer;
    },
    async handler(req: Request, res: Response, next: NextFunction) {
      try {
        const isProd = process.env.NODE_ENV === 'production';
        const templatePath = isProd
          ? path.join(rootDir, 'dist', 'index.html')
          : path.join(rootDir, 'index.html');

        if (!fs.existsSync(templatePath)) {
          next();
          return;
        }

        let htmlTemplate = fs.readFileSync(templatePath, 'utf8');
        if (viteRef && !isProd) {
          htmlTemplate = await viteRef.transformIndexHtml(req.originalUrl, htmlTemplate);
        }

        const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)
          ?.split(',')[0]
          ?.trim();
        const protocol = forwardedProto || req.protocol || 'https';
        const host = req.get('host');
        const requestBaseUrl = process.env.APP_URL || (host ? `${protocol}://${host}` : undefined);

        const concelhoParam = Array.isArray(req.params.concelho)
          ? req.params.concelho[0]
          : req.params.concelho;
        const freguesiaParam = Array.isArray(req.params.freguesia)
          ? req.params.freguesia[0]
          : req.params.freguesia;

        const seoMeta = buildMunicipalSeoMetadata({
          concelhoSlug: concelhoParam || 'sintra',
          freguesiaSlug: freguesiaParam || null,
          baseUrl: requestBaseUrl,
        });

        const renderedHtml = injectMunicipalSeoIntoHtml(htmlTemplate, seoMeta);
        const etag = computeWeakEtag(renderedHtml);

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
        res.setHeader('ETag', etag);

        const ifNoneMatch = req.headers['if-none-match'];
        if (typeof ifNoneMatch === 'string' && ifNoneMatch.includes(etag)) {
          res.status(304).end();
          return;
        }

        res.status(200).send(renderedHtml);
      } catch (err) {
        next(err);
      }
    },
  };
}
