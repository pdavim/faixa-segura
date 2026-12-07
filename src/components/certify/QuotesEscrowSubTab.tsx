import React, { useEffect, useState } from 'react';
import { CheckCircle2, Send, ShieldCheck } from 'lucide-react';
import type {
  AigpGrantEligibility,
  BiomassMachineryWorkBulletin3D,
  CollectiveVillageCluster,
  ComplianceCertificate,
  ForestryProvider,
  OfficialAigpSpatialIntersectionResult,
  ParcelRecord,
  PublicGrantDetailedEligibility,
  QuoteLead,
  TractorOperatorWorkLinkRecord,
} from '../../types/domain.ts';
import { compute3dBiomassAndMachineryBulletin } from '../../lib/spatialEngine.ts';
import { evaluateParcelPublicGrantsEligibility } from '../../lib/vectorContextIngestor.ts';
import { buildLocalQuoteLead } from '../../lib/offlineParcelBuilder.ts';
import { authFetch } from '../../lib/authenticatedApiClient.ts';
import { NeighborhoodGroupBuyCard } from '../NeighborhoodGroupBuyCard.tsx';
import { StripeEscrowCheckoutCard } from '../StripeEscrowCheckoutCard.tsx';
import { AgtechAndBiomassValorizationCard } from './AgtechAndBiomassValorizationCard.tsx';

export interface QuotesEscrowSubTabProps {
  activeParcel: ParcelRecord;
  orderedCertificates: ComplianceCertificate[];
  onQuoteCreated: (lead: QuoteLead) => void;
}

export const QuotesEscrowSubTab: React.FC<QuotesEscrowSubTabProps> = ({
  activeParcel,
  orderedCertificates,
  onQuoteCreated,
}) => {
  const [quoteName, setQuoteName] = useState('');
  const [quotePhone, setQuotePhone] = useState('');
  const [quoteWindow, setQuoteWindow] = useState('Próximos 10 dias úteis');
  const [includeDebris, setIncludeDebris] = useState(true);
  const [includeBiomassBuyback, setIncludeBiomassBuyback] = useState(true);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [submittingQuote, setSubmittingQuote] = useState(false);
  const [createdQuote, setCreatedQuote] = useState<QuoteLead | null>(null);
  const [villageCluster, setVillageCluster] = useState<CollectiveVillageCluster | null>(null);
  const [aigpGrant, setAigpGrant] = useState<AigpGrantEligibility | null>(null);
  const [envConstraints, setEnvConstraints] = useState<{
    apaWaterDomain10m?: {
      intersectsWaterline: boolean;
      machineryRestrictionPt: string;
      legalBasisPt: string;
    };
    icnfConservation?: {
      intersectsProtectedArea: boolean;
      hasProtectedQuercus: boolean;
      quercusRestrictionPt: string;
      legalBasisPt: string;
    };
    cadernoEncargosDirectivesPt?: string[];
  } | null>(null);
  const [escrowBusy, setEscrowBusy] = useState(false);
  const [escrowError, setEscrowError] = useState<string | null>(null);
  const [selectedBidId, setSelectedBidId] = useState<string>('');
  const [gateWidthM, setGateWidthM] = useState<string>('3.4');
  const [grantsDetail, setGrantsDetail] = useState<PublicGrantDetailedEligibility>(() =>
    evaluateParcelPublicGrantsEligibility(activeParcel)
  );
  const [biomassBulletin, setBiomassBulletin] = useState<BiomassMachineryWorkBulletin3D>(() =>
    compute3dBiomassAndMachineryBulletin(activeParcel, { gateWidthM: 3.4 })
  );

  const [aigpIntersects, setAigpIntersects] =
    useState<OfficialAigpSpatialIntersectionResult | null>(null);
  const [operatorLabelPt, setOperatorLabelPt] = useState('Equipa Tratorista / Sapadores');
  const [mintingOperatorLink, setMintingOperatorLink] = useState(false);
  const [mintedOperatorLink, setMintedOperatorLink] =
    useState<TractorOperatorWorkLinkRecord | null>(null);

  const handleMintOperatorLink = async () => {
    setMintingOperatorLink(true);
    try {
      const resp = await authFetch('/api/operator-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: activeParcel.id,
          quoteId: createdQuote?.id,
          operatorLabelPt: operatorLabelPt.trim() || 'Operador de Trator',
          parcelSnapshot: activeParcel,
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as TractorOperatorWorkLinkRecord;
        const { saveTractorBriefingOffline } = await import('../../lib/tractorOperatorLinkEngine.ts');
        saveTractorBriefingOffline(json);
        setMintedOperatorLink(json);
      }
    } finally {
      setMintingOperatorLink(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const pid = encodeURIComponent(activeParcel.id);
    setGrantsDetail(evaluateParcelPublicGrantsEligibility(activeParcel));
    setMintedOperatorLink(null);
    Promise.all([
      authFetch(`/api/v1/clusters/nearby?parcelId=${pid}`).then((r) => (r.ok ? r.json() : null)),
      authFetch(`/api/v1/grants/aigp?parcelId=${pid}`).then((r) => (r.ok ? r.json() : null)),
      authFetch(`/api/v1/geo/environmental-constraints?parcelId=${pid}`).then((r) =>
        r.ok ? r.json() : null
      ),
      authFetch(`/api/v1/parcels/${pid}/grants-eligibility`).then((r) => (r.ok ? r.json() : null)),
      authFetch(`/api/v1/grants/aigp-intersects?parcelId=${pid}`).then((r) =>
        r.ok ? r.json() : null
      ),
    ])
      .then(([clusterJson, grantJson, envJson, grantsDetailJson, aigpIntersectsJson]) => {
        if (cancelled) return;
        if (clusterJson) setVillageCluster(clusterJson as CollectiveVillageCluster);
        if (grantJson) setAigpGrant(grantJson as AigpGrantEligibility);
        if (envJson) setEnvConstraints(envJson);
        if (grantsDetailJson) setGrantsDetail(grantsDetailJson as PublicGrantDetailedEligibility);
        if (aigpIntersectsJson) {
          setAigpIntersects(aigpIntersectsJson as OfficialAigpSpatialIntersectionResult);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel]);

  useEffect(() => {
    let cancelled = false;
    const parsedGate = Number(gateWidthM);
    const validGate = Number.isFinite(parsedGate) && parsedGate >= 1.2 ? parsedGate : 3.4;
    setBiomassBulletin(compute3dBiomassAndMachineryBulletin(activeParcel, { gateWidthM: validGate }));
    const pid = encodeURIComponent(activeParcel.id);
    authFetch(`/api/v1/parcels/${pid}/biomass-work-bulletin?gateWidthM=${encodeURIComponent(validGate)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: BiomassMachineryWorkBulletin3D | null) => {
        if (!cancelled && json) {
          setBiomassBulletin(json);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel, gateWidthM]);

  const handleConsultVerifiedMunicipalProviders = async () => {
    if (!createdQuote) return;
    setEscrowBusy(true);
    setEscrowError(null);
    try {
      const provResp = await authFetch(
        `/api/v1/marketplace/providers?dico=${encodeURIComponent(activeParcel.dico)}`
      );
      if (!provResp.ok) {
        setEscrowError('Não foi possível consultar operadores credenciados neste concelho.');
        return;
      }
      const provData = (await provResp.json()) as {
        matchedProvidersCount: number;
        onboardingStatus: 'ACTIVE_PARTNERS' | 'RECRUITING_PARTNERS_24_48H';
        onboardingNoticePt: string;
        providers: ForestryProvider[];
      };

      if (!provData.providers || provData.providers.length === 0) {
        setCreatedQuote({
          ...createdQuote,
          matchedProvidersCount: 0,
          onboardingStatus: 'RECRUITING_PARTNERS_24_48H',
          onboardingNoticePt:
            provData.onboardingNoticePt ||
            `Estamos a validar operadores certificados em ${activeParcel.municipality} — deixa o teu pedido e notificamos em 24h–48h.`,
        });
        return;
      }

      const baseArea = Math.max(250, activeParcel.spatial.mandatoryCleanAreaM2);
      const baseUnitEurM2 =
        createdQuote.portalBaseReferenceEurPerM2 && createdQuote.portalBaseReferenceEurPerM2 > 0
          ? createdQuote.portalBaseReferenceEurPerM2
          : 0.28;
      const basePrice = Math.round(baseArea * baseUnitEurM2);

      let updatedLead = createdQuote;
      for (let i = 0; i < Math.min(3, provData.providers.length); i++) {
        const prov = provData.providers[i];
        const factor = i === 0 ? 1.0 : i === 1 ? 1.06 : 0.95;
        const resp = await authFetch(`/api/v1/quotes/${encodeURIComponent(createdQuote.id)}/bids`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerId: prov.id,
            priceEur: Math.max(165, Math.round(basePrice * factor)),
            estimatedDays: 2 + (i % 2),
            includesDebrisChipping: includeDebris,
            machinerySummaryPt:
              prov.machinery[0] || 'Equipa Florestal Credenciada c/ Retenção de Faúlhas',
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { lead?: QuoteLead };
          if (data.lead) updatedLead = data.lead;
        }
      }
      setCreatedQuote(updatedLead);
      if (updatedLead.bids?.[0] && !selectedBidId) {
        setSelectedBidId(updatedLead.bids[0].id);
      }
    } catch {
      setEscrowError('Não foi possível sincronizar propostas verificadas neste momento.');
    } finally {
      setEscrowBusy(false);
    }
  };

  const handleEscrowTransition = async (
    action: 'SELECT_BID_AND_DEPOSIT_30' | 'RELEASE_70_UPON_CERTIFICATE'
  ) => {
    if (!createdQuote) return;
    setEscrowBusy(true);
    setEscrowError(null);
    try {
      const certForParcel = orderedCertificates.find((c) => c.parcelId === activeParcel.id);
      const resp = await authFetch(`/api/v1/quotes/${encodeURIComponent(createdQuote.id)}/escrow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          bidId: selectedBidId || createdQuote.bids?.[0]?.id,
          certificateShortCode: certForParcel?.shortCode,
        }),
      });
      const data = (await resp.json()) as { lead?: QuoteLead; error?: string };
      if (!resp.ok) {
        setEscrowError(data.error || 'Transição de caução Escrow recusada.');
        return;
      }
      if (data.lead) {
        setCreatedQuote(data.lead);
      }
    } catch {
      setEscrowError('Falha de rede ao atualizar estado da conta caução Escrow.');
    } finally {
      setEscrowBusy(false);
    }
  };

  const handleSubmitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuoteError(null);
    if (!quoteName.trim() || !quotePhone.trim()) {
      setQuoteError('Indique o seu nome e número de telemóvel/WhatsApp para receber as 3 propostas.');
      return;
    }

    setSubmittingQuote(true);
    try {
      let lead: QuoteLead | null = null;
      const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isBrowserOnline) {
        try {
          const res = await authFetch('/api/quotes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parcelId: activeParcel.id,
              ownerName: quoteName.trim(),
              ownerPhone: quotePhone.trim(),
              preferredWindow: quoteWindow,
              includeDebrisRemoval: includeDebris,
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            setQuoteError(data.error || 'Erro ao submeter pedido de orçamento.');
            return;
          }
          lead = data as QuoteLead;
        } catch {
          // Offline fallback
        }
      }

      if (!lead) {
        lead = buildLocalQuoteLead({
          parcel: activeParcel,
          ownerName: quoteName.trim(),
          ownerPhone: quotePhone.trim(),
          preferredWindow: quoteWindow,
          includeDebrisRemoval: includeDebris,
        });
      }

      setCreatedQuote(lead);
      onQuoteCreated(lead);
    } finally {
      setSubmittingQuote(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Caderno Técnico Enviado às Empresas Locais
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Evita deslocações cegas: o prestador recebe a mancha exata em m², declive altimétrico e largura de acesso viário.
        </p>
        <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs tabular-nums">
          <div className="py-2.5 flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Município / Freguesia</span>
            <span className="font-semibold text-slate-900 dark:text-white">
              {activeParcel.municipality} · {activeParcel.parish}
            </span>
          </div>
          <div className="py-2.5 flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Área Exata a Limpar (Z1+Z2+Z3)</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white">
              {activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²
            </span>
          </div>
          <div className="py-2.5 flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Área Excluída (E-REDES)</span>
            <span className="font-mono font-semibold text-[#0284C7] dark:text-[#38BDF8]">
              -{activeParcel.spatial.thirdPartyEasementM2.toFixed(0)} m²
            </span>
          </div>
          <div className="py-2.5 flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Declive Médio (MDT DGT)</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-white">
              {activeParcel.avgSlopePct}% ({activeParcel.avgSlopePct > 20 ? 'Equipa Apeada / Rastos' : 'Apto p/ Trator Florestal'})
            </span>
          </div>
          <div className="py-2.5 flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Frente Viária Pavimentada</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-white">
              Sim ({activeParcel.roadFrontageM} m)
            </span>
          </div>
        </div>

        {villageCluster && (
          <div
            data-testid="collective-village-cluster-card"
            className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-1.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-white">
                Agrupamento Coletivo de Aldeia (Raio {villageCluster.radiusMeters} m)
              </span>
              <span className="font-mono font-bold tabular-nums text-[#16A34A]">
                -{villageCluster.discountPct}% (~{villageCluster.estimatedSavingsPerOwnerEur} €)
              </span>
            </div>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed tabular-nums">
              {villageCluster.mobilizationNotePt}
            </p>
          </div>
        )}

        {aigpGrant && (
          <div
            data-testid="aigp-grant-eligibility-card"
            className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-1.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-white">
                Apoios Públicos AIGP / Condomínio de Aldeia
              </span>
              <span className="font-mono font-semibold tabular-nums text-[#0284C7] dark:text-[#38BDF8]">
                {aigpGrant.eligible ? `Até ${aigpGrant.fundingRatePct}% (~${aigpGrant.estimatedSupportEur} €)` : 'Regime Geral'}
              </span>
            </div>
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              {aigpGrant.programTitlePt}
            </p>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              {aigpGrant.summaryPt}
            </p>
          </div>
        )}

        {envConstraints && (envConstraints.cadernoEncargosDirectivesPt?.length ?? 0) > 0 && (
          <div
            data-testid="environmental-constraints-card"
            className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
                <span>Condicionantes Ambientais APA &amp; ICNF</span>
              </span>
              <span className="font-mono text-[11px] font-semibold text-[#B45309] dark:text-[#FBBF24]">
                Lei 54/2005 · DL 169/2001
              </span>
            </div>
            <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed">
              {envConstraints.cadernoEncargosDirectivesPt!.map((rulePt, idx) => (
                <li key={idx} className="flex items-start gap-1.5">
                  <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[#14532D] dark:bg-[#4ADE80] shrink-0" aria-hidden="true" />
                  <span>{rulePt}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div
          data-testid="biomass-3d-work-bulletin-card"
          className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2.5 text-xs tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">
              Boletim Técnico de Obra 3D (CHM LiDAR 2m &amp; Maquinaria)
            </span>
            <span className="font-mono font-bold text-[#14532D] dark:text-[#4ADE80]">
              {biomassBulletin.calibratedFairMinEur.toLocaleString('pt-PT')} € – {biomassBulletin.calibratedFairMaxEur.toLocaleString('pt-PT')} €
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <div>
              Altura copa CHM: <strong className="font-mono text-slate-900 dark:text-white">{biomassBulletin.meanLidarChmM.toFixed(1)} m</strong>
            </div>
            <div>
              Volume copa: <strong className="font-mono text-slate-900 dark:text-white">{biomassBulletin.estimatedCanopyVolumeM3.toFixed(0)} m³</strong>
            </div>
            <div>
              Biomassa verde: <strong className="font-mono text-slate-900 dark:text-white">{biomassBulletin.estimatedGreenBiomassTons.toFixed(1)} t</strong>
            </div>
            <div>
              Horas equipa: <strong className="font-mono text-slate-900 dark:text-white">~{biomassBulletin.estimatedTeamHours.toFixed(1)} h</strong>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <label htmlFor="bulletin-gate-width" className="text-slate-600 dark:text-slate-400">
              Largura livre portão/caminho (m):
            </label>
            <input
              id="bulletin-gate-width"
              data-testid="bulletin-gate-width-input"
              type="number"
              step="0.2"
              min="1.2"
              max="8"
              value={gateWidthM}
              onChange={(e) => setGateWidthM(e.target.value)}
              className="w-20 min-h-[34px] px-2 py-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] font-mono text-right text-xs text-slate-900 dark:text-white"
            />
          </div>

          <p className="font-semibold text-slate-900 dark:text-white">
            Meio recomendado: {biomassBulletin.recommendedMachineryLabelPt}
          </p>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            {biomassBulletin.accessibilityConstraintReasonPt}
          </p>
        </div>

        <AgtechAndBiomassValorizationCard
          parcel={activeParcel}
          includeBiomassBuyback={includeBiomassBuyback}
          onToggleBiomassBuyback={setIncludeBiomassBuyback}
        />

        <div
          data-testid="public-grants-detailed-card"
          className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2 text-xs tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">
              Cruzamento Espacial de Subsídios Públicos SGIFR
            </span>
            <span className="font-mono font-bold text-[#0284C7] dark:text-[#38BDF8]">
              Até {grantsDetail.totalEstimatedFirstYearSupportEur.toLocaleString('pt-PT')} € (1.º ano)
            </span>
          </div>
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
            {grantsDetail.headlineNoticePt}
          </p>
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {grantsDetail.programs.map((prog) => (
              <div key={prog.code} className="py-1.5 flex items-center justify-between gap-2">
                <span className="text-slate-700 dark:text-slate-300">
                  <strong>{prog.code}</strong> · {prog.managingEntityPt}
                </span>
                <span
                  className={`font-mono font-semibold whitespace-nowrap ${
                    prog.eligible
                      ? 'text-[#16A34A] dark:text-[#4ADE80]'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {prog.eligible
                    ? `Elegível ${prog.fundingRatePct}% (~${(prog.estimatedOneOffCapexEur + prog.estimatedAnnualSupportEur).toLocaleString('pt-PT')} €)`
                    : 'Fora de perímetro'}
                </span>
              </div>
            ))}
          </div>
          {aigpIntersects && (
            <p
              data-testid="official-aigp-intersects-note"
              className="pt-1.5 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed"
            >
              SNIG / DGT Perímetros AIGP &amp; Condomínio de Aldeia ({aigpIntersects.sourceMode}):{' '}
              {aigpIntersects.summaryPt}
            </p>
          )}
        </div>

        <NeighborhoodGroupBuyCard parcel={activeParcel} includeDebris={includeDebris} />

        {/* FS3-050: Guia Offline 48h para Operador de Trator / Equipa de Sapadores (Sem Conta e Zero PII) */}
        <div
          data-testid="mint-tractor-operator-link-card"
          className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">
              Guia de Campo 48h para Tratorista / Sapadores (Sem Conta · Offline)
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Zero NIF/email expostos · GPS ao vivo
            </span>
          </div>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            Gera um endereço temporário assinado (48h) com a estrema exata, faixa 50 m / 100 m, árvores protegidas a azul e câmara para submeter a foto «Depois» diretamente para o seu dossiê.
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <label htmlFor="operator-label-input" className="sr-only">
              Identificação da equipa ou tratorista
            </label>
            <input
              id="operator-label-input"
              type="text"
              value={operatorLabelPt}
              onChange={(e) => setOperatorLabelPt(e.target.value)}
              placeholder="Ex.: Sr. Joaquim — Trator Corta-Mato"
              className="flex-1 min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
            <button
              type="button"
              data-testid="generate-operator-48h-link-btn"
              disabled={mintingOperatorLink}
              onClick={() => void handleMintOperatorLink()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white font-semibold whitespace-nowrap shrink-0"
            >
              {mintingOperatorLink ? 'A assinar link 48h...' : 'Gerar Guia 48h p/ Tratorista'}
            </button>
          </div>

          {mintedOperatorLink && (
            <div
              data-testid="minted-operator-link-result"
              className="rounded-xl p-3 bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/60 space-y-2 tabular-nums"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                <span>Válido até {new Date(mintedOperatorLink.expiresAtIso).toLocaleString('pt-PT')}</span>
                <span>{mintedOperatorLink.treeDirectives.length} diretivas arbóreas</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={mintedOperatorLink.sharePath}
                  data-testid="open-operator-link-anchor"
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 font-semibold inline-flex items-center whitespace-nowrap shrink-0"
                >
                  Abrir Vista Offline do Operador
                </a>
                <a
                  href={mintedOperatorLink.whatsappShareUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 font-semibold inline-flex items-center whitespace-nowrap shrink-0"
                >
                  Enviar Guia por WhatsApp
                </a>
              </div>
            </div>
          )}
        </div>
      </div>

      <form
        onSubmit={handleSubmitQuote}
        className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
      >
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Pedir 3 Orçamentos Chave-na-Mão c/ Auto Certificado Incluído
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label htmlFor="quote-owner-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Nome de Contacto
            </label>
            <input
              id="quote-owner-name"
              type="text"
              value={quoteName}
              onChange={(e) => setQuoteName(e.target.value)}
              placeholder="Ex.: Rui Pedro Monteiro"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label htmlFor="quote-owner-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Telemóvel / WhatsApp
            </label>
            <input
              id="quote-owner-phone"
              type="tel"
              value={quotePhone}
              onChange={(e) => setQuotePhone(e.target.value)}
              placeholder="Ex.: 914 820 190"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>
        </div>

        <div>
          <label htmlFor="quote-window" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Prazo Pretendido de Execução
          </label>
          <select
            id="quote-window"
            value={quoteWindow}
            onChange={(e) => setQuoteWindow(e.target.value)}
            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
          >
            <option value="Urgente (próximos 7 dias)">Urgente (próximos 7 dias)</option>
            <option value="Próximos 10 dias úteis">Próximos 10 dias úteis</option>
            <option value="Até ao fim deste mês">Até ao fim deste mês</option>
          </select>
        </div>

        <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 min-h-[40px] cursor-pointer">
          <input
            type="checkbox"
            checked={includeDebris}
            onChange={(e) => setIncludeDebris(e.target.checked)}
            className="w-4 h-4 rounded accent-[#D97706]"
          />
          Incluir biotrituração ou recolha/transporte de sobrantes (obrigatório quando é proibido queimar)
        </label>

        {quoteError && (
          <p role="alert" className="text-xs font-semibold text-[#DC2626]">
            {quoteError}
          </p>
        )}

        <button
          type="submit"
          disabled={submittingQuote}
          className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
        >
          <Send className="w-4 h-4" aria-hidden="true" />
          {submittingQuote
            ? 'A notificar prestadores certificados...'
            : `Pedir 3 Orçamentos para ${activeParcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²`}
        </button>

        {createdQuote && (
          <div className="rounded-xl p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs space-y-3">
            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" aria-hidden="true" />
              <span>
                {createdQuote.matchedProvidersCount > 0
                  ? `Pedido registado e enviado a ${createdQuote.matchedProvidersCount} prestador(es) verificado(s) em ${createdQuote.municipality}.`
                  : createdQuote.onboardingNoticePt ||
                    `Estamos a validar operadores certificados em ${createdQuote.municipality} — deixa o teu pedido e notificamos em 24h–48h.`}
              </span>
            </div>
            <p className="text-slate-700 dark:text-slate-300 tabular-nums">
              Intervalo orientativo (Portal BASE / Mercado): <strong>{createdQuote.estimatedBudgetRange}</strong> · Registado no portal <strong>Prestadores</strong>.
            </p>
            {createdQuote.dispatchReceiptPt && (
              <p
                data-testid="quote-dispatch-receipt"
                className="text-slate-600 dark:text-slate-400"
              >
                {createdQuote.dispatchReceiptPt}
              </p>
            )}

            <div
              data-testid="quote-bids-escrow-panel"
              className="pt-3 border-t border-amber-200 dark:border-amber-800/70 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-white">
                  Propostas de Operadores Verificados &amp; Caução Stripe Escrow
                </span>
                {(!createdQuote.bids || createdQuote.bids.length === 0) &&
                  createdQuote.matchedProvidersCount > 0 && (
                    <button
                      type="button"
                      disabled={escrowBusy}
                      onClick={() => void handleConsultVerifiedMunicipalProviders()}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
                    >
                      {escrowBusy
                        ? 'A consultar operadores...'
                        : 'Consultar Propostas de Operadores Credenciados'}
                    </button>
                  )}
              </div>

              {createdQuote.bids && createdQuote.bids.length > 0 && (
                <div className="divide-y divide-amber-200/80 dark:divide-amber-800/60">
                  {createdQuote.bids.map((bid) => {
                    const isSelected = (selectedBidId || createdQuote.bids?.[0]?.id) === bid.id;
                    return (
                      <label
                        key={bid.id}
                        className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-start gap-2.5">
                          <input
                            type="radio"
                            name="selected-quote-bid"
                            checked={isSelected}
                            onChange={() => setSelectedBidId(bid.id)}
                            className="mt-1 accent-[#14532D]"
                          />
                          <div>
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {bid.providerName}{' '}
                              <span className="font-mono text-[11px] text-slate-500">
                                · NIF {bid.providerNif}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                              {bid.machinerySummaryPt} · Prazo {bid.estimatedDays} dias · Início {bid.earliestStartDateIso}
                            </div>
                          </div>
                        </div>
                        <div className="font-mono font-bold text-sm tabular-nums text-slate-900 dark:text-white shrink-0">
                          {bid.priceEur.toLocaleString('pt-PT')} €
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {createdQuote.escrow ? (
                <div className="rounded-lg p-3 bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-2 tabular-nums">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {createdQuote.escrow.paymentRailLabelPt}
                    </span>
                    <span className="font-mono text-[#14532D] dark:text-[#4ADE80] font-bold">
                      {createdQuote.escrow.status === 'COMPLETED_100_RELEASED'
                        ? `100% Liquidado (#${createdQuote.escrow.releasedCertificateShortCode})`
                        : `30% Retido (${createdQuote.escrow.upfrontDeposit30Eur} €) · 70% Após Certificado (${createdQuote.escrow.completionRelease70Eur} €)`}
                    </span>
                  </div>
                  {createdQuote.escrow.status === 'ADJUDICATED_30_HELD' && (
                    <button
                      type="button"
                      disabled={escrowBusy}
                      onClick={() => void handleEscrowTransition('RELEASE_70_UPON_CERTIFICATE')}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
                    >
                      Libertar 70% Finais mediante Certificado SGIFR
                    </button>
                  )}
                </div>
              ) : (
                createdQuote.bids &&
                createdQuote.bids.length > 0 && (
                  <button
                    type="button"
                    disabled={escrowBusy}
                    onClick={() => void handleEscrowTransition('SELECT_BID_AND_DEPOSIT_30')}
                    className="min-h-[42px] px-4 py-2 rounded-lg bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950 font-semibold whitespace-nowrap shrink-0"
                  >
                    Adjudicar Proposta &amp; Constituir Caução 30% Escrow
                  </button>
                )
              )}

              <StripeEscrowCheckoutCard
                purpose="ESCROW_CLEANING"
                amountEur={
                  createdQuote.bids?.find(
                    (b) => b.id === (selectedBidId || createdQuote.bids?.[0]?.id)
                  )?.priceEur ??
                  Math.max(180, Math.round(activeParcel.spatial.mandatoryCleanAreaM2 * 0.28))
                }
                parcelId={activeParcel.id}
                parcelLabel={activeParcel.label}
                quoteId={createdQuote.id}
                bidId={selectedBidId || createdQuote.bids?.[0]?.id}
                certificates={orderedCertificates}
                buttonLabelPt="Pagar Caução Escrow Stripe (MB WAY / Multibanco / Cartão)"
              />

              {escrowError && (
                <p role="alert" className="font-semibold text-[#DC2626]">
                  {escrowError}
                </p>
              )}
            </div>
          </div>
        )}
      </form>
    </div>
  );
};
