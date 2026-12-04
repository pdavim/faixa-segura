import React, { useMemo, useState } from 'react';
import { Search, Star } from 'lucide-react';
import type { ForestryProvider } from '../../types/domain.ts';

export interface UserFavoritesSubTabProps {
  providers: ForestryProvider[];
  favoriteProviderIds: string[];
  onToggleFavoriteProvider: (providerId: string) => void;
  onNavigateTab: (
    tab: 'today' | 'map' | 'certify' | 'providers' | 'docs' | 'user',
    subMode?: string
  ) => void;
}

export const UserFavoritesSubTab: React.FC<UserFavoritesSubTabProps> = ({
  providers,
  favoriteProviderIds,
  onToggleFavoriteProvider,
  onNavigateTab,
}) => {
  const [providerSearch, setProviderSearch] = useState('');

  const favoriteProviders = useMemo(
    () => providers.filter((p) => favoriteProviderIds.includes(p.id)),
    [providers, favoriteProviderIds]
  );

  const filteredCatalogProviders = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter(
      (p) =>
        p.companyName.toLowerCase().includes(q) ||
        p.nif.includes(q) ||
        p.coveredMunicipalities.some((m) => m.toLowerCase().includes(q))
    );
  }, [providers, providerSearch]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#263248]">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white tabular-nums">
              Prestadores Florestais Favoritos ({favoriteProviders.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Empresas credenciadas guardadas para contacto rápido e pedidos de orçamento nos seus terrenos.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('certify', 'quotes')}
            className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Pedir 3 Orçamentos
          </button>
        </div>

        {favoriteProviders.length === 0 ? (
          <div className="py-6 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              Ainda não guardou nenhum prestador florestal nos favoritos.
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Selecione empresas credenciadas na lista ao lado ou no separador Prestadores para acesso rápido.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {favoriteProviders.map((prov) => (
              <div
                key={prov.id}
                className="py-4 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {prov.companyName}
                  </h3>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    NIF {prov.nif} · CAE {prov.caeCode} · Tel. {prov.phoneWhatsapp} · {prov.completedCertificates} Autos SHA-256
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    Concelhos: {prov.coveredMunicipalities.join(', ')}
                    {prov.hasIcnfOakCredential ? ' · Credenciado Quercíneas ICNF' : ''}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNavigateTab('certify', 'quotes')}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#14532D] dark:bg-[#22C55E] text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap"
                  >
                    Pedir Proposta
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFavoriteProvider(prov.id)}
                    aria-label={`Remover ${prov.companyName} dos favoritos`}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Remover
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Diretório de Empresas Credenciadas
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Adicione ou remova empresas favoritas por concelho de atuação.
          </p>
        </div>

        <div className="relative">
          <label htmlFor="fav-provider-search" className="sr-only">
            Pesquisar prestadores florestais
          </label>
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="fav-provider-search"
            type="search"
            value={providerSearch}
            onChange={(e) => setProviderSearch(e.target.value)}
            placeholder="Pesquisar empresa ou concelho..."
            className="w-full min-h-[42px] pl-9 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>

        {filteredCatalogProviders.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
            Nenhum prestador registado corresponde à pesquisa atual.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {filteredCatalogProviders.map((prov) => {
              const isFav = favoriteProviderIds.includes(prov.id);
              return (
                <div
                  key={prov.id}
                  className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {prov.companyName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {prov.coveredMunicipalities.join(', ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleFavoriteProvider(prov.id)}
                    aria-label={
                      isFav
                        ? `Desmarcar ${prov.companyName} dos favoritos`
                        : `Adicionar ${prov.companyName} aos favoritos`
                    }
                    className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                      isFav
                        ? 'border-[#D97706] bg-[#D97706]/10 text-[#B45309] dark:text-[#FBBF24]'
                        : 'border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`}
                      aria-hidden="true"
                    />
                    {isFav ? 'Favorito' : 'Adicionar'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
