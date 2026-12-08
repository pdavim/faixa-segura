import React from 'react';
import {
  AlertTriangle,
  Check,
  CloudLightning,
  Download,
  Flame,
  History,
  LogOut,
  Map as MapIcon,
  MapPin,
  Moon,
  Share2,
  Sun,
  SunMedium,
  Tractor,
  User as UserIcon,
  WifiOff,
} from 'lucide-react';
import type {
  ParcelRecord,
  SyncConflictInfo,
  UserAccountProfile,
} from '../../types/domain.ts';
import type { MultiParcelHazardEvaluation } from '../../lib/parcelHazardMonitor.ts';

export type WorkspaceNavTab = 'today' | 'map' | 'certify' | 'providers' | 'docs' | 'user';

export interface WorkspaceShellChromeProps {
  activeTab: WorkspaceNavTab;
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  userProfile: UserAccountProfile | null;
  activeHistoryCount: number;
  effectivePendingSyncCount: number;
  offlineParcelsCount: number;
  storageBackend: 'indexeddb' | 'localstorage' | 'memory';
  isOnline: boolean;
  darkMode: boolean;
  isInstalled: boolean;
  isInstallable: boolean;
  isIOS: boolean;
  sandboxDemoActive: boolean;
  dismissedDemoPortfolioPrompt: boolean;
  syncConflict: SyncConflictInfo | null;
  multiParcelEvaluation: MultiParcelHazardEvaluation;
  shareToast: { parcelId: string; shareUrl: string } | null;
  showIosInstallGuide: boolean;
  onNavigate: (tab: WorkspaceNavTab, subMode?: string) => void;
  onSelectParcel: (parcelId: string) => void;
  onShareActiveParcel: () => void;
  onOpenHistoryModal: () => void;
  onInstallPwa: () => void;
  onToggleIosInstallGuide: (open: boolean) => void;
  onToggleDarkMode: () => void;
  onSignOut: () => void;
  onResolveSyncConflict: (chosenParcel: ParcelRecord) => void;
  onStartCleanPortfolio: () => void;
  onDismissDemoBanner: () => void;
  onFocusParcelOnMap: (parcelId: string) => void;
  onToggleAcknowledgeAlert: (alertId: string) => void;
  children: React.ReactNode;
}

export const WorkspaceShellChrome: React.FC<WorkspaceShellChromeProps> = ({
  activeTab,
  parcels,
  activeParcel,
  userProfile,
  activeHistoryCount,
  effectivePendingSyncCount,
  offlineParcelsCount,
  storageBackend,
  isOnline,
  darkMode,
  isInstalled,
  isInstallable,
  isIOS,
  sandboxDemoActive,
  dismissedDemoPortfolioPrompt,
  syncConflict,
  multiParcelEvaluation,
  shareToast,
  showIosInstallGuide,
  onNavigate,
  onSelectParcel,
  onShareActiveParcel,
  onOpenHistoryModal,
  onInstallPwa,
  onToggleIosInstallGuide,
  onToggleDarkMode,
  onSignOut,
  onResolveSyncConflict,
  onStartCleanPortfolio,
  onDismissDemoBanner,
  onFocusParcelOnMap,
  onToggleAcknowledgeAlert,
  children,
}) => {
  const hasParcels = parcels.length > 0;

  const warmMapChunk = React.useCallback(() => {
    if (!isOnline) return;
    void import('../MapZonesView.tsx').catch(() => {});
  }, [isOnline]);

  React.useEffect(() => {
    if (!isOnline || typeof window === 'undefined') return;
    const warmAllTabs = () => {
      void import('../MapZonesView.tsx').catch(() => {});
      void import('../CertifyQuotesView.tsx').catch(() => {});
      void import('../ProvidersGuardianView.tsx').catch(() => {});
      void import('../UserManagementView.tsx').catch(() => {});
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(warmAllTabs, { timeout: 2500 });
      return () => {
        if (typeof win.cancelIdleCallback === 'function') {
          win.cancelIdleCallback(idleId);
        }
      };
    }
    const timerId = window.setTimeout(warmAllTabs, 1200);
    return () => window.clearTimeout(timerId);
  }, [isOnline]);

  return (
    <div
      data-testid="authenticated-workspace"
      className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B0F17] text-[#0F172A] dark:text-[#F8FAFC] pb-20 lg:pb-10"
    >
      {/* Strict 3-Zone Top Bar Contract (h-12 mobile = 48px, lg:h-16) */}
      <header className="sticky top-0 z-30 h-12 lg:h-16 bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border-b border-slate-200 dark:border-[#263248]">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('today');
            }}
            className="font-display text-lg lg:text-xl font-bold tracking-tight text-[#14532D] dark:text-[#22C55E] whitespace-nowrap shrink-0"
          >
            FaixaSegura
          </a>

          {/* Zone 2: 4 concise single-line text navigation links */}
          <nav
            aria-label="Navegação principal"
            className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            <button
              type="button"
              onClick={() => onNavigate('today')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white ${
                activeTab === 'today'
                  ? 'text-[#14532D] dark:text-[#22C55E] font-semibold underline underline-offset-8 decoration-2'
                  : ''
              }`}
            >
              Hoje
            </button>
            <button
              type="button"
              onMouseEnter={warmMapChunk}
              onFocus={warmMapChunk}
              onClick={() => onNavigate('map')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white ${
                activeTab === 'map'
                  ? 'text-[#14532D] dark:text-[#22C55E] font-semibold underline underline-offset-8 decoration-2'
                  : ''
              }`}
            >
              Mapa &amp; Faixas
            </button>
            <button
              type="button"
              onClick={() => onNavigate('providers')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white ${
                activeTab === 'providers'
                  ? 'text-[#14532D] dark:text-[#22C55E] font-semibold underline underline-offset-8 decoration-2'
                  : ''
              }`}
            >
              Prestadores
            </button>
            <button
              type="button"
              onClick={() => onNavigate('user')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white ${
                activeTab === 'user'
                  ? 'text-[#14532D] dark:text-[#22C55E] font-semibold underline underline-offset-8 decoration-2'
                  : ''
              }`}
            >
              User
            </button>
          </nav>

          {/* Zone 3: 1 primary CTA action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('certify', 'quotes')}
              className="min-h-[38px] lg:min-h-[42px] px-3.5 lg:px-4 py-1.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              Pedir 3 Orçamentos
            </button>
          </div>
        </div>
      </header>

      {/* Non-sticky Workspace Context Toolbar */}
      <div className="border-b border-slate-200 dark:border-[#263248] bg-slate-100/70 dark:bg-[#0F1624]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-center gap-2 w-full sm:w-auto min-w-0">
            <label
              htmlFor="workspace-parcel-select"
              className="text-xs font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap shrink-0"
            >
              Terreno:
            </label>
            {hasParcels ? (
              <>
                <select
                  id="workspace-parcel-select"
                  value={activeParcel.id}
                  onChange={(e) => onSelectParcel(e.target.value)}
                  className="min-h-[42px] flex-1 sm:flex-initial sm:w-60 lg:w-72 min-w-0 px-3 py-1.5 rounded-xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-900 dark:text-white truncate"
                >
                  {parcels.map((p) => {
                    const hazardSummary = multiParcelEvaluation.parcelSummaries[p.id];
                    const suffix =
                      hazardSummary?.status === 'CRITICAL'
                        ? ' · Alerta Crítico'
                        : hazardSummary?.status === 'WARNING'
                          ? ' · Em Vigilância'
                          : '';
                    return (
                      <option key={p.id} value={p.id}>
                        {p.label} ({p.municipality}){suffix}
                      </option>
                    );
                  })}
                </select>
                <button
                  type="button"
                  id="workspace-parcel-share-btn"
                  data-testid="share-parcel-button"
                  onClick={onShareActiveParcel}
                  aria-label={`Partilhar ligação direta para ${activeParcel.label}`}
                  title={`Copiar URL para ${activeParcel.label}`}
                  className={`min-h-[42px] min-w-[44px] px-3 py-1.5 rounded-xl border transition-colors inline-flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#14532D] dark:focus-visible:ring-[#22C55E] ${
                    shareToast?.parcelId === activeParcel.id
                      ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D] dark:bg-[#22C55E] text-white dark:text-slate-950'
                      : 'border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-[#14532D] dark:text-[#22C55E] hover:bg-[#14532D]/10 dark:hover:bg-[#22C55E]/15'
                  }`}
                >
                  <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>
              </>
            ) : (
              <span
                id="workspace-parcel-select"
                className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate"
              >
                Sem terrenos registados · Registe abaixo a sua primeira parcela
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={onOpenHistoryModal}
                className={`min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
                  userProfile
                    ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D]/10 dark:bg-[#22C55E]/15 text-[#14532D] dark:text-[#22C55E]'
                    : 'border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <History className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {userProfile
                    ? `Histórico (${activeHistoryCount}) · ${userProfile.displayName.split(' ')[0]}${
                        effectivePendingSyncCount > 0 ? ` · ${effectivePendingSyncCount} pend.` : ''
                      }`
                    : `Histórico (${activeHistoryCount})`}
                </span>
                <span className="sm:hidden">{`Histórico (${activeHistoryCount})`}</span>
              </button>

              {!isInstalled && isInstallable && (
                <button
                  type="button"
                  onClick={onInstallPwa}
                  className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-[#14532D] dark:border-[#22C55E] text-xs font-semibold text-[#14532D] dark:text-[#22C55E] bg-white dark:bg-[#161E2E] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Instalar App
                </button>
              )}
              {!isInstalled && !isInstallable && isIOS && (
                <button
                  type="button"
                  onClick={() => onToggleIosInstallGuide(true)}
                  className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-[#161E2E] whitespace-nowrap shrink-0"
                >
                  Instalar no iOS
                </button>
              )}

              <button
                type="button"
                onClick={onToggleDarkMode}
                className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {darkMode ? (
                  <>
                    <Sun className="w-3.5 h-3.5 text-[#FACC15]" aria-hidden="true" />
                    <span className="hidden sm:inline">Modo Solar</span>
                    <span className="sm:hidden">Solar</span>
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" aria-hidden="true" />
                    <span className="hidden sm:inline">Modo Noite</span>
                    <span className="sm:hidden">Noite</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onSignOut}
                aria-label="Terminar sessão"
                className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" aria-hidden="true" />
                <span className="hidden sm:inline">Terminar Sessão</span>
                <span className="sm:hidden">Sair</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Offline Mode Indicator */}
      {!isOnline && (
        <div
          role="status"
          data-testid="offline-banner"
          className="bg-amber-500 text-slate-950 text-xs font-semibold px-4 py-2 text-center flex flex-wrap items-center justify-center gap-x-2 gap-y-1 tabular-nums"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            Modo Offline no Terreno ({storageBackend === 'indexeddb' ? 'IndexedDB' : 'localStorage'}) — {parcels.length} terrenos ({offlineParcelsCount} personalizados) · {effectivePendingSyncCount} operação(ões) em fila para sincronização automática.
          </span>
        </div>
      )}

      {/* Sync Conflict Resolution Banner */}
      {syncConflict && (
        <div
          role="alert"
          data-testid="sync-conflict-banner"
          className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3"
        >
          <div className="rounded-2xl border border-amber-300 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5">
              <p className="font-bold text-slate-900 dark:text-white">
                Conflito de Sincronização Detetado em {syncConflict.parcelLabel}
              </p>
              <p className="text-slate-700 dark:text-slate-300 tabular-nums">
                Versão local (rev. {syncConflict.localRevision}) difere da versão remota (rev. {syncConflict.remoteRevision}). Escolha qual geometria pretende conservar:
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onResolveSyncConflict(syncConflict.localParcel)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#14532D] text-white font-semibold whitespace-nowrap shrink-0"
              >
                Manter Versão Local
              </button>
              <button
                type="button"
                onClick={() => onResolveSyncConflict(syncConflict.remoteParcel)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-800 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
              >
                Aceitar Versão Remota
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Sandbox Demo Banner (FS3-028: shown only when ?sandbox=demo is active) */}
      {sandboxDemoActive && !dismissedDemoPortfolioPrompt && (
        <div
          role="region"
          aria-label="Modo Sandbox de Demonstração"
          data-testid="demo-mode-banner"
          className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3"
        >
          <div className="rounded-2xl border border-amber-300/80 dark:border-amber-700/70 bg-amber-50/85 dark:bg-amber-950/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <p className="text-slate-800 dark:text-slate-200">
              <strong className="text-slate-950 dark:text-white">
                Modo Sandbox de Demonstração (?sandbox=demo):
              </strong>{' '}
              Os terrenos exemplificativos estão isolados numa sessão sandbox. Para utilizar o FaixaSegura em produção apenas com propriedades reais, inicie uma carteira limpa.
            </p>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="start-clean-portfolio-btn"
                onClick={onStartCleanPortfolio}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] text-white font-semibold whitespace-nowrap shrink-0"
              >
                Iniciar Carteira Limpa
              </button>
              <button
                type="button"
                onClick={onDismissDemoBanner}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-slate-700 dark:text-slate-300 font-semibold whitespace-nowrap shrink-0"
              >
                Ocultar Aviso
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Global Persistent Multi-Parcel Wildfire & Storm Proximity Alert Banner */}
      {multiParcelEvaluation.unacknowledgedAlerts.length > 0 &&
        (() => {
          const topAlert = multiParcelEvaluation.unacknowledgedAlerts[0];
          const isCritical = topAlert.urgency === 'CRITICAL';
          const extraAlerts = multiParcelEvaluation.unacknowledgedAlerts.length - 1;
          const isOtherParcel = topAlert.parcelId !== activeParcel.id;
          return (
            <div
              role="region"
              aria-label="Alerta de proximidade de incêndio ou tempestade nos terrenos do utilizador"
              data-testid="global-parcel-hazard-banner"
              className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-4"
            >
              <div
                className={`rounded-2xl border p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 ${
                  isCritical
                    ? 'bg-rose-50/90 dark:bg-rose-950/35 border-rose-300 dark:border-rose-800/80 text-slate-900 dark:text-slate-100'
                    : 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800/80 text-slate-900 dark:text-slate-100'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1.5 font-bold ${
                        isCritical
                          ? 'text-[#DC2626] dark:text-rose-400'
                          : 'text-[#B45309] dark:text-[#FBBF24]'
                      }`}
                    >
                      {topAlert.category === 'FIRE' ? (
                        <Flame className="w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <CloudLightning className="w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                      <span>
                        {isCritical ? 'Alerta Crítico nos Seus Terrenos' : 'Vigilância nos Seus Terrenos'}
                      </span>
                    </span>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span className="font-semibold">
                      {topAlert.parcelLabel} ({topAlert.parcelMunicipality})
                    </span>
                    {isOtherParcel && (
                      <>
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          Noutro terreno da sua carteira
                        </span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span className="font-mono font-bold">
                      {topAlert.inSameWarnedDistrict
                        ? 'No distrito do terreno'
                        : `${topAlert.centerDistanceKm.toFixed(1)} km (${topAlert.cardinalPt})`}
                    </span>
                    {extraAlerts > 0 && (
                      <>
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          +{extraAlerts} outro(s) alerta(s) ativo(s)
                        </span>
                      </>
                    )}
                  </div>

                  <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white">
                    {topAlert.hazardTitle} em {topAlert.hazardLocation} —{' '}
                    <span className="font-normal text-slate-700 dark:text-slate-200">
                      {topAlert.isForestScrub
                        ? 'Terreno situado em zona de mato/floresta sob vigilância prioritária.'
                        : 'Dentro do raio de segurança configurado.'}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid="global-banner-focus-map-btn"
                    onClick={() => onFocusParcelOnMap(topAlert.parcelId)}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Ver Terreno Afetado</span>
                  </button>

                  <button
                    type="button"
                    data-testid="global-banner-open-control-btn"
                    onClick={() => {
                      if (activeTab !== 'today') {
                        onNavigate('today');
                      } else if (typeof document !== 'undefined') {
                        document
                          .getElementById('parcel-hazard-control-heading')
                          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }
                    }}
                    className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Abrir Controlo ({multiParcelEvaluation.counts.affectedParcelsCount} terrenos)</span>
                  </button>

                  <button
                    type="button"
                    data-testid="global-banner-ack-btn"
                    onClick={() => onToggleAcknowledgeAlert(topAlert.alertId)}
                    className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-white/80 dark:bg-[#0B0F17]/70 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    Marcar como Visto
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Main Content Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">{children}</main>

      {/* Quiet Institutional Footer (Desktop) */}
      <footer className="hidden lg:block border-t border-slate-200 dark:border-[#263248] py-5 text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-7xl mx-auto px-6 flex items-center justify-between">
          <span>
            FaixaSegura · Enquadramento Técnico: Decreto-Lei n.º 82/2021 (SGIFR), Despacho n.º 675/2026 &amp; Despacho n.º 3440/2026 (Prazo 30 Junho)
          </span>
          <span>Cartografia Métrica Oficial ETRS89 / PT-TM06 (EPSG:3763)</span>
        </div>
      </footer>

      {/* Mobile & Portrait Tablet Fixed Bottom 4-Tab Thumb Bar */}
      <nav
        aria-label="Navegação móvel de campo"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-white/95 dark:bg-[#161E2E]/95 backdrop-blur-md border-t border-slate-200 dark:border-[#263248] grid grid-cols-4 items-center"
      >
        <button
          type="button"
          onClick={() => onNavigate('today')}
          className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
            activeTab === 'today'
              ? 'text-[#14532D] dark:text-[#22C55E] font-bold'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <SunMedium className="w-5 h-5" aria-hidden="true" />
          <span className="text-[10px] tracking-tight mt-0.5 whitespace-nowrap">Hoje</span>
        </button>

        <button
          type="button"
          onMouseEnter={warmMapChunk}
          onFocus={warmMapChunk}
          onTouchStart={warmMapChunk}
          onClick={() => onNavigate('map')}
          className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
            activeTab === 'map'
              ? 'text-[#14532D] dark:text-[#22C55E] font-bold'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <MapIcon className="w-5 h-5" aria-hidden="true" />
          <span className="text-[10px] tracking-tight mt-0.5 whitespace-nowrap">Mapa &amp; Faixas</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('providers')}
          className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
            activeTab === 'providers'
              ? 'text-[#14532D] dark:text-[#22C55E] font-bold'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Tractor className="w-5 h-5" aria-hidden="true" />
          <span className="text-[10px] tracking-tight mt-0.5 whitespace-nowrap">Prestadores</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('user')}
          className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
            activeTab === 'user'
              ? 'text-[#14532D] dark:text-[#22C55E] font-bold'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <UserIcon className="w-5 h-5" aria-hidden="true" />
          <span className="text-[10px] tracking-tight mt-0.5 whitespace-nowrap">User</span>
        </button>
      </nav>

      {/* iOS Safari Install Instructions Dialog */}
      {showIosInstallGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Instruções de instalação no iOS"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#161E2E] p-5 border border-slate-300 dark:border-[#263248] space-y-3">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Instalar FaixaSegura no iPhone / iPad
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              1. Toque no botão <strong>Partilhar</strong> na barra do Safari.
              <br />
              2. Escolha <strong>Adicionar ao Ecrã Principal</strong> para acesso rápido offline no terreno.
            </p>
            <button
              type="button"
              onClick={() => onToggleIosInstallGuide(false)}
              className="w-full min-h-[44px] rounded-xl bg-[#14532D] text-white text-xs font-semibold"
            >
              Entendido
            </button>
          </div>
        </div>
      )}

      {/* Deep-Link Share Toast Notification */}
      {shareToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="share-copied-toast"
          className="fixed bottom-20 lg:bottom-6 right-4 sm:right-6 z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl bg-[#0F172A] dark:bg-[#161E2E] text-white border border-[#14532D] dark:border-[#22C55E] shadow-lg text-xs font-semibold"
        >
          <Check className="w-4 h-4 text-[#22C55E] shrink-0" aria-hidden="true" />
          <span>Ligação copiada</span>
          <span aria-hidden="true" className="text-slate-400">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-300 max-w-[200px] sm:max-w-[260px] truncate">
            ?parcel={shareToast.parcelId}
          </span>
        </div>
      )}
    </div>
  );
};
