import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Scale, Users } from 'lucide-react';
import type {
  ForestryProvider,
  GeohashGroupBuyCircle,
  ParcelRecord,
  PortalBaseMunicipalityBenchmark,
} from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { OMNIBUS_ZERO_NEIGHBORS_CTA_PT } from '../lib/villageGroupBuyEngine.ts';

interface NeighborhoodGroupBuyCardProps {
  parcel: ParcelRecord;
  includeDebris: boolean;
}

/**
 * Honest Marketplace Intelligence & Omnibus-Compliant Village Group-Buy Card (`FS3-025`, `FS2-026`, `FS2-058`).
 * - Uses `authFetch` exclusively (`FS3-006`).
 * - Queries real spatial clusters (`GET /api/v1/clusters/nearby`) in PostGIS `EPSG:3763`.
 * - Never displays synthetic neighbor counts or fabricated savings when `activeClusterCount === 0` (`participantCount < 2`).
 */
export const NeighborhoodGroupBuyCard: React.FC<NeighborhoodGroupBuyCardProps> = ({
  parcel,
  includeDebris,
}) => {
  const [circle, setCircle] = useState<GeohashGroupBuyCircle | null>(null);
  const [nearbyClusterCount, setNearbyClusterCount] = useState<number>(0);
  const [benchmark, setBenchmark] = useState<PortalBaseMunicipalityBenchmark | null>(null);
  const [coverage, setCoverage] = useState<{
    matchedProvidersCount: number;
    onboardingStatus: 'ACTIVE_PARTNERS' | 'RECRUITING_PARTNERS_24_48H';
    onboardingNoticePt: string;
    providers: ForestryProvider[];
  } | null>(null);
  const [joining, setJoining] = useState(false);
  const [joinedSuccess, setJoinedSuccess] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setJoinedSuccess(false);

    const loadAll = async () => {
      try {
        const { lat, lon } = parcel.spatial.centroidWgs84;
        const [gbResp, nearbyResp, baseResp, provResp] = await Promise.all([
          authFetch(`/api/v1/marketplace/group-buy?parcelId=${encodeURIComponent(parcel.id)}`),
          authFetch(
            `/api/v1/clusters/nearby?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&dico=${encodeURIComponent(parcel.dico)}`
          ),
          authFetch(
            `/api/v1/marketplace/base-reference-prices?dico=${encodeURIComponent(parcel.dico)}&areaM2=${Math.round(parcel.spatial.mandatoryCleanAreaM2)}&slopePct=${parcel.avgSlopePct}&includeDebris=${includeDebris}`
          ),
          authFetch(`/api/v1/marketplace/providers?dico=${encodeURIComponent(parcel.dico)}`),
        ]);

        if (!cancelled && gbResp.ok) {
          const gbJson = (await gbResp.json()) as { activeCircle?: GeohashGroupBuyCircle };
          if (gbJson.activeCircle) setCircle(gbJson.activeCircle);
        }
        if (!cancelled && nearbyResp.ok) {
          const nearbyJson = (await nearbyResp.json()) as { activeClusterCount?: number };
          setNearbyClusterCount(Math.max(0, Number(nearbyJson.activeClusterCount ?? 0)));
        }
        if (!cancelled && baseResp.ok) {
          const baseJson = (await baseResp.json()) as PortalBaseMunicipalityBenchmark;
          setBenchmark(baseJson);
        }
        if (!cancelled && provResp.ok) {
          const provJson = (await provResp.json()) as {
            matchedProvidersCount: number;
            onboardingStatus: 'ACTIVE_PARTNERS' | 'RECRUITING_PARTNERS_24_48H';
            onboardingNoticePt: string;
            providers: ForestryProvider[];
          };
          setCoverage(provJson);
        }
      } catch {
        // Offline graceful state
      }
    };

    void loadAll();
    return () => {
      cancelled = true;
    };
  }, [
    parcel.id,
    parcel.dico,
    parcel.avgSlopePct,
    parcel.spatial.centroidWgs84,
    parcel.spatial.mandatoryCleanAreaM2,
    includeDebris,
  ]);

  const handleJoinNeighborhoodGroup = async () => {
    setJoining(true);
    try {
      const resp = await authFetch('/api/v1/marketplace/group-buy/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parcelId: parcel.id }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { circle?: GeohashGroupBuyCircle };
        if (data.circle) setCircle(data.circle);
        setJoinedSuccess(true);
      }
    } finally {
      setJoining(false);
    }
  };

  const handleCopyShareMessage = async () => {
    if (!circle) return;
    try {
      await navigator.clipboard.writeText(circle.whatsappMessagePt);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      // Ignore clipboard unavailability
    }
  };

  const hasRealNeighborCluster =
    Boolean(circle && circle.participantCount >= 2 && circle.discountPct > 0) ||
    nearbyClusterCount > 0;

  return (
    <div
      data-testid="sprint5-marketplace-intelligence-panel"
      className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-4 text-xs"
    >
      {/* 1. Honest Partner Coverage Disclosure (FS2-026) */}
      {coverage && (
        <div
          data-testid="honest-partner-coverage-banner"
          className="space-y-1 pb-3 border-b border-slate-200 dark:border-[#263248]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">
              Operadores Certificados em {parcel.municipality}
            </span>
            <span
              className={`font-mono font-semibold tabular-nums ${
                coverage.onboardingStatus === 'ACTIVE_PARTNERS'
                  ? 'text-[#16A34A]'
                  : 'text-[#D97706]'
              }`}
            >
              {coverage.matchedProvidersCount} registados
            </span>
          </div>
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
            {coverage.onboardingNoticePt}
          </p>
        </div>
      )}

      {/* 2. Portal BASE Reference Benchmark (CPV 77200000-2 & 77312000-0, FS2-058) */}
      {benchmark && (
        <div
          data-testid="portal-base-benchmark-card"
          className="space-y-2 pb-3 border-b border-slate-200 dark:border-[#263248]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
              <Scale className="w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8] shrink-0" aria-hidden="true" />
              <span>Referência Pública Portal BASE (CPV 77312000-0)</span>
            </span>
            <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
              {benchmark.medianEurPerHa.toLocaleString('pt-PT')} €/ha ·{' '}
              {benchmark.calibratedEurPerM2.toFixed(2)} €/m²
            </span>
          </div>
          <div className="text-slate-600 dark:text-slate-400 tabular-nums leading-relaxed">
            Intervalo justo calibrado ({parcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m², declive{' '}
            {parcel.avgSlopePct}%):{' '}
            <strong className="font-mono text-slate-900 dark:text-white">
              {benchmark.calibratedFairMinEur.toLocaleString('pt-PT')} € –{' '}
              {benchmark.calibratedFairMaxEur.toLocaleString('pt-PT')} €
            </strong>{' '}
            · Amostra de {benchmark.contractsSampleCount} adjudicações públicas (24 meses).
          </div>
          {benchmark.recentContracts[0] && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              Última adjudicação indexada: {benchmark.recentContracts[0].contractingEntity} ·{' '}
              <span className="font-mono">{benchmark.recentContracts[0].contractId}</span> ·{' '}
              <span className="font-mono">
                {benchmark.recentContracts[0].unitPriceEurHa.toLocaleString('pt-PT')} €/ha
              </span>
            </div>
          )}
        </div>
      )}

      {/* 3. Omnibus-Compliant Village Group-Buy Radar (FS3-025 & FS2-051) */}
      {circle && (
        <div data-testid="geohash-group-buy-card" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-[#14532D] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
              <span>Grupo de Aldeia ({circle.geohash6.toUpperCase()})</span>
            </span>
            <span className="font-mono font-bold tabular-nums text-[#16A34A]">
              {hasRealNeighborCluster && circle.discountPct > 0
                ? `-${circle.discountPct}% confirmado`
                : '0 grupos ativos num raio de 1 km'}
            </span>
          </div>

          {hasRealNeighborCluster && circle.participantCount >= 2 ? (
            <p className="text-slate-600 dark:text-slate-300 tabular-nums leading-relaxed">
              Quadrícula anónima de ~1 km em {circle.parish} (sem expor estremas nem dados pessoais):{' '}
              <strong className="text-slate-900 dark:text-white">
                {circle.participantCount} terrenos reais inscritos
              </strong>{' '}
              ({circle.totalCleanAreaM2.toLocaleString('pt-PT')} m² acumulados · desconto real de{' '}
              {circle.discountPct}% equivalente a ~{circle.estimatedSavingsPerParcelEur} €/lote na deslocação de máquinas).
            </p>
          ) : (
            <p
              data-testid="omnibus-zero-neighbors-cta"
              className="text-slate-700 dark:text-slate-200 leading-relaxed font-medium"
            >
              {OMNIBUS_ZERO_NEIGHBORS_CTA_PT}.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={joining}
              onClick={() => void handleJoinNeighborhoodGroup()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              {joining
                ? 'A abrir grupo...'
                : joinedSuccess
                  ? 'Grupo de Aldeia Aberto'
                  : hasRealNeighborCluster
                    ? 'Associar o meu terreno ao Grupo de Aldeia'
                    : 'Abrir 1.º Grupo de Aldeia nesta Zona'}
            </button>

            <a
              href={circle.whatsappShareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Partilhar no WhatsApp dos Vizinhos</span>
            </a>

            <button
              type="button"
              onClick={() => void handleCopyShareMessage()}
              className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedLink ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
                  <span>Convite Copiado</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copiar Link</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* 4. Selo Aldeia / Condomínio Resiliente IBHS Wildfire Prepared Neighborhood 2026 (FS3-049) */}
      {circle?.resilientNeighborhoodSeal && (
        <div
          data-testid="ibhs-resilient-neighborhood-seal-card"
          className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">
              Selo Aldeia / Condomínio Resiliente (IBHS 2026 · Limiar &ge; 75%)
            </span>
            <span
              className={`font-mono font-bold tabular-nums ${
                circle.resilientNeighborhoodSeal.sealUnlocked
                  ? 'text-[#16A34A]'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {circle.resilientNeighborhoodSeal.compliancePct}% ·{' '}
              {circle.resilientNeighborhoodSeal.compliantParcelsCount}/
              {circle.resilientNeighborhoodSeal.monitoredParcelsCount} lotes
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={circle.resilientNeighborhoodSeal.compliancePct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Progresso real de conformidade comunitária IBHS 2026"
            className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
          >
            <div
              className={`h-full transition-all ${
                circle.resilientNeighborhoodSeal.sealUnlocked ? 'bg-[#16A34A]' : 'bg-[#D97706]'
              }`}
              style={{
                width: `${Math.min(100, Math.max(0, circle.resilientNeighborhoodSeal.compliancePct))}%`,
              }}
            />
          </div>
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed tabular-nums">
            {circle.resilientNeighborhoodSeal.statusHeadlinePt}
          </p>
        </div>
      )}
    </div>
  );
};
