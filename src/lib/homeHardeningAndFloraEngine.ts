import type {
  ChipperPickupRequest,
  ClimateFloraZone,
  HomeHardeningChecklist6Point,
  HomeHardeningEvaluationResult,
  ParishChipperRouteSummary,
  ResilientPlantRecommendation,
} from '../types/domain.ts';

/**
 * Sprint 6 Pure Domain Engine:
 * - FS2-036: Checklist Estrutural "Casa Resiliente" (6 Pontos SGIFR / AGIF Nov 2026)
 * - FS2-054: Guia Visual de Alternativas Paisagísticas Resilientes por Zona Climática
 * - FS2-049: Agregador Comunitário "Dia do Destroçador na Aldeia" (ChipperDay — 5+ Vizinhos)
 */

export const DEFAULT_HOME_HARDENING_6POINT: HomeHardeningChecklist6Point = {
  guttersCleanNoNeedles: true,
  chimneySparkMesh3mm: true,
  shuttersNonWoodOrProtected: true,
  noReedHeatherFence10m: true,
  gasAndFirewoodCleared10m: true,
  waterSprinklerHoseReady: false,
};

export interface HomeHardeningItemMeta {
  key: keyof HomeHardeningChecklist6Point;
  titlePt: string;
  weightPts: number;
  criticalFailureGapPt: string;
  remediationTipPt: string;
}

export const HOME_HARDENING_6POINT_ITEMS: HomeHardeningItemMeta[] = [
  {
    key: 'guttersCleanNoNeedles',
    titlePt: 'Algerozes, caleiras e rincões do telhado limpos de caruma e folhas secas',
    weightPts: 20,
    criticalFailureGapPt:
      'Acumulação de caruma seca em algerozes/caleiras (principal foco de ignição por projeção de fagulhas a > 500 m).',
    remediationTipPt: 'Limpar caleiras antes de 31 de maio e instalar grelha metálica anti-folhas.',
  },
  {
    key: 'chimneySparkMesh3mm',
    titlePt: 'Rede tapa-chispas metálica (malha <= 3 mm) em chaminés e respiros de sótão',
    weightPts: 18,
    criticalFailureGapPt:
      'Chaminés ou grelhas de ventilação sem rede metálica <= 3 mm permitem entrada direta de fagulhas incandescentes no desvão do telhado.',
    remediationTipPt: 'Aplicar rede inox/galvanizada de malha 2–3 mm em todas as aberturas de ventilação.',
  },
  {
    key: 'shuttersNonWoodOrProtected',
    titlePt: 'Portadas metálicas/alumínio ou vidro duplo temperado (sem madeira ressequida exposta)',
    weightPts: 16,
    criticalFailureGapPt:
      'Portadas de madeira seca ou vidro simples fissuram sob radiação térmica intensa, expondo o interior da habitação.',
    remediationTipPt: 'Fechar portadas metálicas/estores térmicos em dias de índice RCM >= 4.',
  },
  {
    key: 'noReedHeatherFence10m',
    titlePt: 'Ausência de vedações em caniço seco, urze ou sebes resinosas contínuas (0–10 m)',
    weightPts: 16,
    criticalFailureGapPt:
      'Vedações em caniço seco/urze ou sebes de cipreste/tuia funcionam como pavio direto até às paredes e janelas.',
    remediationTipPt: 'Substituir caniço/tuia por rede metálica, muro de alvenaria ou trepadeiras caducifólias regadas.',
  },
  {
    key: 'gasAndFirewoodCleared10m',
    titlePt: 'Botijas/depósito de gás e pilhas de lenha afastados > 10 m da alvenaria (ou compartimento RF)',
    weightPts: 18,
    criticalFailureGapPt:
      'Lenha encostada à parede ou botijas GPL expostas na faixa 0–10 m agravam severamente o risco de explosão e perda total.',
    remediationTipPt: 'Deslocar pilhas de lenha para > 10 m da casa e resguardar botijas em nicho ventilado incombustível.',
  },
  {
    key: 'waterSprinklerHoseReady',
    titlePt: 'Ponto de água autónomo, mangueira de alcance perimetral ou aspersão de cobertura operacional',
    weightPts: 12,
    criticalFailureGapPt:
      'Sem reserva/mangueira perimetral autónoma caso falhe a pressão da rede pública ou energia elétrica durante o incêndio.',
    remediationTipPt: 'Manter mangueira >= 25 m ligada a torneira exterior ou depósito gravítico/motobomba.',
  },
];

export function evaluateHomeHardening6Point(
  checklist: HomeHardeningChecklist6Point
): HomeHardeningEvaluationResult {
  let score = 0;
  let completedPointsCount = 0;
  const criticalGapsPt: string[] = [];

  for (const item of HOME_HARDENING_6POINT_ITEMS) {
    if (checklist[item.key]) {
      score += item.weightPts;
      completedPointsCount += 1;
    } else {
      criticalGapsPt.push(item.criticalFailureGapPt);
    }
  }

  const score0to100 = Math.max(0, Math.min(100, score));
  const grade: HomeHardeningEvaluationResult['grade'] =
    score0to100 >= 88
      ? 'A'
      : score0to100 >= 70
        ? 'B'
        : score0to100 >= 48
          ? 'C'
          : 'D';

  const insurerDiscountEligible =
    score0to100 >= 82 &&
    checklist.guttersCleanNoNeedles &&
    checklist.gasAndFirewoodCleared10m;

  const recommendedMultirriscosTierPt =
    grade === 'A'
      ? 'Escalão Preferencial A (-10% a -15% Prémio Multirriscos Incêndio Rural)'
      : grade === 'B'
        ? 'Escalão Bonificado B (-5% a -8% Prémio Multirriscos)'
        : grade === 'C'
          ? 'Escalão Standard Condicionado (Corrigir pontos críticos 0–10 m)'
          : 'Risco Estrutural Agravado (Intervenção imediata em caleiras/lenha/gás)';

  const summaryPt =
    completedPointsCount === 6
      ? 'Autoproteção estrutural completa (6/6 pontos AGIF/SGIFR verificados) — habitação preparada contra projeção de fagulhas.'
      : `${completedPointsCount}/6 pontos estruturais cumpridos (${score0to100}/100 · Classe ${grade}). Corrija ${criticalGapsPt.length} vulnerabilidade(s) perimetral(is).`;

  return {
    score0to100,
    grade,
    insurerDiscountEligible,
    recommendedMultirriscosTierPt,
    completedPointsCount,
    criticalGapsPt,
    summaryPt,
    normativeReferencePt:
      'Referencial AGIF / Aldeia Segura Pessoas Seguras & Revisão Estrutural SGIFR (Nov 2026) + Despacho n.º 675/2026',
  };
}

export const RESILIENT_FLORA_CATALOG: ResilientPlantRecommendation[] = [
  {
    id: 'flora-carvalho-alvarinho',
    commonNamePt: 'Carvalho-alvarinho / Carvalho-negral',
    scientificName: 'Quercus robur / Quercus pyrenaica',
    climateZones: ['NORTE_ATLANTICO', 'CENTRO_INTERIOR'],
    flammabilityRating: 'MUITO_BAIXA',
    allowedBand: 'FAIXA_10_50M_ESPACADA',
    minCrownGapM: 4,
    minWallDistanceM: 5,
    replacesInflammablePt: 'Eucalipto (Eucalyptus globulus), Acácia/Mimosa e Pinheiro-bravo',
    despacho675RulePt:
      'Permitido na Zona 3 (10–50 m) com afastamento >= 4 m entre copas (em vez dos 10 m exigidos a pinheiro/eucalipto) e desramação até 4 m.',
    ecologicalBenefitPt:
      'Copa caducifólia húmida que trava radiação térmica, sombreia o mato heliófilo e reduz a velocidade de propagação superficial.',
  },
  {
    id: 'flora-castanheiro',
    commonNamePt: 'Castanheiro Souto Ordenado',
    scientificName: 'Castanea sativa',
    climateZones: ['NORTE_ATLANTICO', 'CENTRO_INTERIOR'],
    flammabilityRating: 'MUITO_BAIXA',
    allowedBand: 'FAIXA_10_50M_ESPACADA',
    minCrownGapM: 4,
    minWallDistanceM: 5,
    replacesInflammablePt: 'Pinhal denso contínuo e giestal/tojal alto',
    despacho675RulePt:
      'Afastamento mínimo de 4 m entre copas na faixa 10–50 m, sem projeção sobre coberturas e estrato herbáceo mantido <= 20 cm.',
    ecologicalBenefitPt:
      'Dupla rentabilidade agroflorestal (castanha) + barreira corta-fogo produtiva elegível em programas Condomínio de Aldeia.',
  },
  {
    id: 'flora-nogueira-figueira',
    commonNamePt: 'Nogueira, Figueira ou Citrinos Regados',
    scientificName: 'Juglans regia / Ficus carica / Citrus spp.',
    climateZones: ['NORTE_ATLANTICO', 'CENTRO_INTERIOR', 'SUL_MEDITERRANICO'],
    flammabilityRating: 'MUITO_BAIXA',
    allowedBand: 'POMAR_HORTA_REGADIO',
    minCrownGapM: 0,
    minWallDistanceM: 5,
    replacesInflammablePt: 'Sebes de cipreste/tuia (Cupressus), canavial e mato de sequeiro na Zona 2',
    despacho675RulePt:
      'Pomar/horta regada ativo reduz drasticamente a carga combustível; manter árvores a >= 5 m da parede exterior e faixa 0–2 m inerte.',
    ecologicalBenefitPt:
      'Elevado teor hídrico foliar (> 120% humidade viva no verão) atua como escudo térmico junto à habitação.',
  },
  {
    id: 'flora-lodao-alfarrobeira',
    commonNamePt: 'Lódão-bastardo / Alfarrobeira',
    scientificName: 'Celtis australis / Ceratonia siliqua',
    climateZones: ['CENTRO_INTERIOR', 'SUL_MEDITERRANICO'],
    flammabilityRating: 'BAIXA',
    allowedBand: 'FAIXA_10_50M_ESPACADA',
    minCrownGapM: 4,
    minWallDistanceM: 5,
    replacesInflammablePt: 'Esteval denso (Cistus ladanifer), pinheiro-manso jovem não desramado e acácia',
    despacho675RulePt:
      'Exemplares isolados ou espaçados >= 4 m entre copas, desramados nos primeiros 4 m acima do solo (Anexo I Despacho n.º 675/2026).',
    ecologicalBenefitPt:
      'Elevada resistência à seca estival mediterrânica sem óleos essenciais voláteis explosivos.',
  },
  {
    id: 'flora-medronheiro-isolado',
    commonNamePt: 'Medronheiro Autóctone Conduzido em Árvore Isolada',
    scientificName: 'Arbutus unedo',
    climateZones: ['NORTE_ATLANTICO', 'CENTRO_INTERIOR', 'SUL_MEDITERRANICO'],
    flammabilityRating: 'BAIXA',
    allowedBand: 'FAIXA_2_10M_ISOLADA',
    minCrownGapM: 4,
    minWallDistanceM: 5,
    replacesInflammablePt: 'Urze seca, carqueja e sebes ornamentais inflamáveis',
    despacho675RulePt:
      'Apenas exemplares isolados podados em fuste único sem continuidade arbustiva inferior e afastados >= 5 m da fachada.',
    ecologicalBenefitPt:
      'Espécie autóctone pirófita resiliente com excelente regeneração e valorização económica do fruto.',
  },
  {
    id: 'flora-azevinho-protegido-intocavel',
    commonNamePt: 'Azevinho Espontâneo (Proteção Integral DL n.º 423/89)',
    scientificName: 'Ilex aquifolium',
    climateZones: ['NORTE_ATLANTICO', 'CENTRO_INTERIOR'],
    flammabilityRating: 'MUITO_BAIXA',
    allowedBand: 'FAIXA_10_50M_ESPACADA',
    minCrownGapM: 4,
    minWallDistanceM: 5,
    replacesInflammablePt: 'Mato heliófilo seco em encostas húmidas sombrias (manter exemplares espontâneos intactos)',
    despacho675RulePt:
      'DL n.º 423/89 + Despacho n.º 675/2026: PROIBIDO o arranque, corte total ou corte parcial (desramação/decepagem) de exemplares espontâneos; limpar apenas estrato herbáceo seco envolvente.',
    ecologicalBenefitPt:
      'Relíquia laurissilva autóctone com folhagem coriácea húmida e abrigo essencial de avifauna invernal.',
  },
];

export function getResilientFloraByClimateZone(
  climateZone: ClimateFloraZone
): ResilientPlantRecommendation[] {
  return RESILIENT_FLORA_CATALOG.filter((item) => item.climateZones.includes(climateZone));
}

export function inferDefaultClimateZoneFromDistrict(district: string): ClimateFloraZone {
  const norm = (district || '').toLowerCase();
  if (/(viana|braga|porto|aveiro|coimbra|leiria|lisboa)/.test(norm)) {
    return 'NORTE_ATLANTICO';
  }
  if (/(faro|beja|evora|évora|setubal|setúbal|portalegre|santarem|santarém)/.test(norm)) {
    return 'SUL_MEDITERRANICO';
  }
  return 'CENTRO_INTERIOR';
}

export const CHIPPER_ROUTE_NEIGHBOR_THRESHOLD = 5;

export function summarizeParishChipperRequests(params: {
  requests: ChipperPickupRequest[];
  dicofre: string;
  parish: string;
  municipality: string;
  dico: string;
}): ParishChipperRouteSummary {
  const targetDicofre = params.dicofre.trim();
  const matching = params.requests.filter((r) => r.dicofre === targetDicofre);
  const activeRequestsCount = matching.length;
  const routeTriggered = activeRequestsCount >= CHIPPER_ROUTE_NEIGHBOR_THRESHOLD;
  const remainingToTrigger = Math.max(0, CHIPPER_ROUTE_NEIGHBOR_THRESHOLD - activeRequestsCount);
  const totalEstimatedSlashM3 = Number(
    matching.reduce((acc, r) => acc + (Number(r.estimatedSlashM3) || 0), 0).toFixed(1)
  );

  // Sync status flag in returned view
  const normalizedRequests: ChipperPickupRequest[] = matching.map((r) => ({
    ...r,
    status: routeTriggered ? 'ROTA_ACIONADA_JUNTA' : 'AGUARDA_VIZINHOS',
  }));

  const statusBannerPt = routeTriggered
    ? `Rota Comunitária do Biotriturador ACIONADA em ${params.parish} (${activeRequestsCount} pedidos · ${totalEstimatedSlashM3} m³ de sobrantes) — aviso enviado à Junta de Freguesia e empreiteiros locais.`
    : activeRequestsCount === 0
      ? `Ainda sem pedidos ativos em ${params.parish}. Registe os seus sobrantes à entrada do portão (${CHIPPER_ROUTE_NEIGHBOR_THRESHOLD} vizinhos ativam rota partilhada sem queima).`
      : `${activeRequestsCount}/${CHIPPER_ROUTE_NEIGHBOR_THRESHOLD} pedidos registados em ${params.parish} (${totalEstimatedSlashM3} m³). Faltam ${remainingToTrigger} vizinho(s) para acionar o biotriturador comunitário.`;

  return {
    dicofre: targetDicofre,
    parish: params.parish,
    municipality: params.municipality,
    dico: params.dico,
    thresholdNeighbors: CHIPPER_ROUTE_NEIGHBOR_THRESHOLD,
    activeRequestsCount,
    remainingToTrigger,
    routeTriggered,
    totalEstimatedSlashM3,
    avoidedOpenBurnsCount: activeRequestsCount,
    statusBannerPt,
    requests: normalizedRequests,
  };
}

// ============================================================================
// SPRINT 5 — FS3-048: Classificador Botânico de 2.º Estágio (Foto Terrestre +
// Priors Biogeográficos COS/IFN + Altitude MDT + DICOFRE)
// ============================================================================

/**
 * Refines 1st-stage leaf/bark visual classification using Portuguese biogeographic priors
 * (DICOFRE region, MDT altitude in meters, and DGT COS/IFN forest class) to disambiguate:
 * - Young spiny foliage of *Quercus rotundifolia* (Azinheira — protected DL 169/2001) vs.
 *   *Quercus coccifera* (Carrasco — Mediterranean calcareous shrubland) vs.
 *   *Ilex aquifolium* (Azevinho — humid montane > 450 m, protected DL 423/89);
 * - Invasive *Acacia dealbata* / *Hakea sericea* / *Cortaderia selloana* (DL 92/2019).
 */
export function applyBiogeographicFloraPriors(
  scan: import('../types/domain.ts').BotanicalSpeciesScanResult,
  context?: import('../types/domain.ts').BotanicalBiogeographicContext
): import('../types/domain.ts').BotanicalSpeciesScanResult {
  if (!context || (!context.dicofre && !context.dico && context.altitudeM === undefined && !context.cosForestClassPt)) {
    return scan;
  }

  const dico = (context.dico || context.dicofre?.slice(0, 4) || '').padStart(4, '0');
  const districtPrefix = dico.slice(0, 2);
  const alt = typeof context.altitudeM === 'number' ? context.altitudeM : undefined;
  const cosNorm = (context.cosForestClassPt || '').toLowerCase();
  const sciLower = (scan.scientificName || '').toLowerCase();
  const nameLower = (scan.commonNamePt || '').toLowerCase();

  // Southern dry interior Alentejo/Algarve prefixes: 02 Beja, 07 Évora, 08 Faro, 12 Portalegre
  const isDrySouthernLowland =
    ['02', '07', '08', '12'].includes(districtPrefix) && (alt === undefined || alt < 420);
  // Humid Northern/Central Montane (> 500 m in Minho, Trás-os-Montes, Lafões, Estrela, Lousã)
  const isHumidMontane =
    ['03', '04', '06', '09', '16', '17', '18'].includes(districtPrefix) &&
    alt !== undefined &&
    alt >= 500;
  // Calcareous coastal/karst scrubland (Arrábida 15, Aire e Candeeiros 10/14, Sintra-Cascais 11, Barrocal 08)
  const isCalcareousMaquis =
    ['08', '10', '11', '14', '15'].includes(districtPrefix) &&
    (alt === undefined || alt < 380) &&
    /mato|charneca|escler[oó]fil|calc[aá]r/i.test(cosNorm);

  let adjustedConfidence = scan.confidencePct;
  let notePt = `Priors Biogeográficos COS/IFN aplicados (DICO ${dico}${alt !== undefined ? ` · Altitude MDT ${Math.round(alt)} m` : ''}${context.cosForestClassPt ? ` · ${context.cosForestClassPt}` : ''}): `;

  // Case 1: Holly (Ilex aquifolium) predicted in hot dry low-altitude Alentejo montado (< 420 m) ->
  // warn operator of classic confusion with young spiny Azinheira (Quercus rotundifolia), BOTH protected!
  if (
    scan.legalStatus === 'PROHIBITED_HOLLY' &&
    isDrySouthernLowland &&
    /montado|azinheir|sobreir|quercus/i.test(cosNorm || 'montado')
  ) {
    notePt +=
      'Em baixa altitude no Sul/Alentejo (< 420 m · manchas COS de Montado), folha jovem espinhosa corresponde com elevada probabilidade a rebento de Azinheira (Quercus rotundifolia, DL n.º 169/2001) e não Azevinho montano — em ambos os casos é ESTRITAMENTE PROIBIDO O ABATE.';
    return {
      ...scan,
      biogeographicContextApplied: context,
      biogeographicPriorNotePt: notePt,
    };
  }

  // Case 2: Holly in humid montane (>= 500 m) -> boost posterior confidence
  if (scan.legalStatus === 'PROHIBITED_HOLLY' && isHumidMontane) {
    adjustedConfidence = Math.min(99, scan.confidencePct + 5);
    notePt +=
      'Habitat montano húmido (>= 500 m) plenamente compatível com Azevinho espontâneo (Ilex aquifolium · DL n.º 423/89 — corte total ou parcial proibido).';
    return {
      ...scan,
      confidencePct: adjustedConfidence,
      biogeographicContextApplied: context,
      biogeographicPriorNotePt: notePt,
    };
  }

  // Case 3: Ambiguous Quercus rotundifolia vs. Quercus coccifera (Carrasco) in calcareous coastal maquis
  if (
    (sciLower.includes('rotundifolia') || nameLower.includes('azinheira')) &&
    isCalcareousMaquis
  ) {
    notePt +=
      'Em matagal calcário costeiro (< 380 m), distinga rebento jovem de Azinheira (página inferior densamente esbranquiçada/tomentosa — protegida DL n.º 169/2001) de Carrasco (Quercus coccifera, página inferior verde-glabra brilhante). Na dúvida, conserve os exemplares arbóreos isolados >= 4 m.';
    return {
      ...scan,
      biogeographicContextApplied: context,
      biogeographicPriorNotePt: notePt,
    };
  }

  // Case 4: COS class matches Eucalyptus/Pinus or Invasive Acacia stand -> corroborate confidence
  if (
    scan.legalStatus === 'INVASIVE_MANDATORY_CONTROL' ||
    /acacia|hakea|cortaderia/i.test(sciLower)
  ) {
    adjustedConfidence = Math.min(99, Math.max(scan.confidencePct, 88));
    notePt +=
      'Espécie exótica invasora listada no DL n.º 92/2019: remoção prioritária recomendada na Faixa de Gestão de Combustível evitando disseminação de sementes.';
    return {
      ...scan,
      confidencePct: adjustedConfidence,
      biogeographicContextApplied: context,
      biogeographicPriorNotePt: notePt,
    };
  }

  notePt +=
    /pinheiro|resinos|eucalipt/i.test(cosNorm) && scan.legalStatus === 'HIGH_FUEL_RESINOUS'
      ? 'Povoamento COS/IFN concordante com espécie resinosa/eucalipto de elevada inflamabilidade (afastamento obrigatório >= 10 m).'
      : 'Distribuição ecológica compatível com o inventário florestal nacional (IFN6/COS).';

  return {
    ...scan,
    confidencePct: adjustedConfidence,
    biogeographicContextApplied: context,
    biogeographicPriorNotePt: notePt,
  };
}

