/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { lazyWithRetry } from './lib/lazyWithRetry.tsx';
import type {
  ComplianceCertificate,
  NeighborComplaintRecord,
  ParcelRecord,
  UserAccountProfile,
  UserAppSettings,
} from './types/domain.ts';
import { buildLocalParcelRecord } from './lib/offlineParcelBuilder.ts';
import {
  isFirebaseConfigured,
  signInWithGooglePopup,
  signOutCurrentUser,
  updateUserContactProfile,
} from './lib/firebase.ts';
import {
  buildDefaultDemoProfile,
  buildLocalSessionProfile,
  buildParcelShareUrl,
  clearLocalAuthSession,
  clearMunicipalGuideHistoryState,
  copyDeepLinkToClipboard,
  detectEntryExperienceMode,
  extractMunicipalSeoRoute,
  extractRequestedParcelId,
  extractTractorOperatorSignedToken,
  isParishDeskKioskMode,
  isSandboxDemoModeRequested,
  loadLocalAuthSession,
  pushMunicipalGuideHistoryState,
  resolveDeepLinkParcelSelection,
  saveLocalAuthSession,
  setCleanPortfolioPreference,
  shouldAutoStartWorkspace,
  type EntryModeOverride,
} from './lib/appShellMode.ts';
import {
  loadFavoriteProviderIds,
  loadHighContrastPreference,
  loadThemeDarkPreference,
  loadUserAppSettings,
  resolveDocumentThemeClasses,
  saveFavoriteProviderIds,
  saveHighContrastPreference,
  saveThemeDarkPreference,
  saveUserAppSettings,
  toggleFavoriteProviderId,
} from './lib/userWorkspaceStore.ts';
import {
  useOnlineStatus,
  usePWAInstall,
  usePushDeepLinkListener,
  type ResolvedPushDeepLink,
} from './hooks/usePWAInstall.ts';
import { usePortfolioWorkspaceSync } from './hooks/usePortfolioWorkspaceSync.ts';
import { useParcelHazardsAndPush } from './hooks/useParcelHazardsAndPush.ts';
import type { UserSubTab } from './components/UserManagementView.tsx';
import { MunicipalSeoPageView } from './components/MunicipalSeoPageView.tsx';
import {
  WorkspaceShellChrome,
  type WorkspaceNavTab,
} from './components/shell/WorkspaceShellChrome.tsx';
import { EmptyPortfolioOnboardingCard } from './components/shell/EmptyPortfolioOnboardingCard.tsx';

const PublicWebviewHomepage = lazyWithRetry(
  () =>
    import('./components/PublicWebviewHomepage.tsx').then((m) => ({
      default: m.PublicWebviewHomepage,
    })),
  'Página Inicial'
);
const WebAppOnboardingSplash = lazyWithRetry(
  () =>
    import('./components/WebAppOnboardingSplash.tsx').then((m) => ({
      default: m.WebAppOnboardingSplash,
    })),
  'Boas-vindas'
);
const TodayCockpitView = lazyWithRetry(
  () => import('./components/TodayCockpitView.tsx').then((m) => ({ default: m.TodayCockpitView })),
  'Painel Hoje'
);
const CertificateVerifyModal = lazyWithRetry(
  () =>
    import('./components/CertificateVerifyModal.tsx').then((m) => ({
      default: m.CertificateVerifyModal,
    })),
  'Verificação de Certificado'
);
const UserHistoryModal = lazyWithRetry(
  () =>
    import('./components/UserHistoryModal.tsx').then((m) => ({
      default: m.UserHistoryModal,
    })),
  'Histórico'
);
const MapZonesView = lazyWithRetry(
  () => import('./components/MapZonesView.tsx').then((m) => ({ default: m.MapZonesView })),
  'Mapa & Faixas'
);
const CertifyQuotesView = lazyWithRetry(
  () =>
    import('./components/CertifyQuotesView.tsx').then((m) => ({ default: m.CertifyQuotesView })),
  'Orçamentos & Certificação'
);
const ProvidersGuardianView = lazyWithRetry(
  () =>
    import('./components/ProvidersGuardianView.tsx').then((m) => ({
      default: m.ProvidersGuardianView,
    })),
  'Prestadores'
);
const UserManagementView = lazyWithRetry(
  () =>
    import('./components/UserManagementView.tsx').then((m) => ({ default: m.UserManagementView })),
  'Área do Utilizador'
);
const ParishDeskKioskView = lazyWithRetry(
  () =>
    import('./components/ParishDeskKioskView.tsx').then((m) => ({
      default: m.ParishDeskKioskView,
    })),
  'Quiosque da Junta'
);
const TractorOperatorFieldView = lazyWithRetry(
  () =>
    import('./components/TractorOperatorFieldView.tsx').then((m) => ({
      default: m.TractorOperatorFieldView,
    })),
  'Modo Operador Florestal'
);

const FALLBACK_REFERENCE_PARCEL: ParcelRecord = {
  ...buildLocalParcelRecord({
    label: 'Referência Concelhia (Sintra)',
    dico: '1111',
    matrixArticle: 'Referência Concelhia',
    bupiRggId: 'RGG-REF',
    nowMs: 1_760_000_000_000,
  }),
  id: 'ref-parcel-1111',
  dirtyOffline: false,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceNavTab>(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('mode') === 'gtf') return 'providers';
    }
    return 'today';
  });
  const [certifySubMode, setCertifySubMode] = useState<string>('certificate');
  const [providersInitialSection, setProvidersInitialSection] = useState<
    'leads' | 'register' | 'guardian' | 'gtf'
  >(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('mode') === 'gtf') return 'gtf';
      if (sp.get('invite')) return 'guardian';
    }
    return 'leads';
  });
  const [inviteAcceptBannerPt, setInviteAcceptBannerPt] = useState<string | null>(null);
  const [userInitialSubTab, setUserInitialSubTab] = useState<UserSubTab>('gallery');
  const [userSubTabNonce, setUserSubTabNonce] = useState<number>(0);
  const [darkMode, setDarkMode] = useState<boolean>(() => loadThemeDarkPreference());
  const [highContrastMode, setHighContrastMode] = useState<boolean>(() =>
    loadHighContrastPreference()
  );

  const updateDarkMode = useCallback((nextValue: boolean | ((prev: boolean) => boolean)) => {
    setDarkMode((prev) => {
      const resolved = typeof nextValue === 'function' ? nextValue(prev) : nextValue;
      return saveThemeDarkPreference(resolved);
    });
  }, []);

  const updateHighContrastMode = useCallback(
    (nextValue: boolean | ((prev: boolean) => boolean)) => {
      setHighContrastMode((prev) => {
        const resolved = typeof nextValue === 'function' ? nextValue(prev) : nextValue;
        return saveHighContrastPreference(resolved);
      });
    },
    []
  );

  const [sandboxDemoActive, setSandboxDemoActive] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isSandboxDemoModeRequested(window.location.search) : false
  );
  const initialDeepLinkParcelId = useMemo(
    () => (typeof window !== 'undefined' ? extractRequestedParcelId(window.location.search) : null),
    []
  );
  const [shareToast, setShareToast] = useState<{ parcelId: string; shareUrl: string } | null>(null);
  const shareResetTimerRef = useRef<number | null>(null);

  const [favoriteProviderIds, setFavoriteProviderIds] = useState<string[]>(() =>
    loadFavoriteProviderIds()
  );
  const [userSettings, setUserSettings] = useState<UserAppSettings>(() => loadUserAppSettings());
  const [verifyingCert, setVerifyingCert] = useState<ComplianceCertificate | null>(null);
  const [dismissedDemoPortfolioPrompt, setDismissedDemoPortfolioPrompt] = useState<boolean>(false);
  const [concelhoRouteSlug, setConcelhoRouteSlug] = useState<string | null>(
    () => extractMunicipalSeoRoute()?.concelhoSlug ?? null
  );
  const [freguesiaRouteSlug, setFreguesiaRouteSlug] = useState<string | null>(
    () => extractMunicipalSeoRoute()?.freguesiaSlug ?? null
  );
  const [parishKioskActive, setParishKioskActive] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isParishDeskKioskMode(window.location.search) : false
  );
  const [tractorOperatorToken, setTractorOperatorToken] = useState<string | null>(() =>
    extractTractorOperatorSignedToken()
  );
  const [showIosInstallGuide, setShowIosInstallGuide] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState<boolean>(false);

  const [localSessionProfile, setLocalSessionProfile] = useState<UserAccountProfile | null>(() => {
    const existing = loadLocalAuthSession();
    if (existing) return existing;
    if (typeof window !== 'undefined' && shouldAutoStartWorkspace(window.location.search)) {
      const localProfile = buildLocalSessionProfile({
        displayName: 'Titular FaixaSegura',
        preferredDico: '1111',
      });
      saveLocalAuthSession(localProfile);
      return localProfile;
    }
    return null;
  });
  const [entryModeOverride, setEntryModeOverride] = useState<EntryModeOverride>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches
    );
  });

  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const handleUpdateUserSettings = useCallback((nextSettings: UserAppSettings) => {
    setUserSettings(saveUserAppSettings(nextSettings));
  }, []);

  const onNavigateCollaboratorGuardian = useCallback((_parcelId: string, bannerPt: string) => {
    setActiveTab('providers');
    setProvidersInitialSection('guardian');
    setInviteAcceptBannerPt(bannerPt);
  }, []);

  const {
    municipalities,
    parcels,
    setParcels,
    activeParcelId,
    setActiveParcelId,
    activeParcel,
    pendingDeepLinkParcelIdRef,
    certificates,
    setCertificates,
    providers,
    setProviders,
    quotes,
    setQuotes,
    parcelDocuments,
    setParcelDocuments,
    docStorage,
    ed25519PublicKeyPem,
    syncConflict,
    setSyncConflict,
    authReady,
    cloudUserProfile,
    setCloudUserProfile,
    userProfile,
    isCloudSession,
    displayedHistory,
    effectivePendingSyncCount,
    activeHistoryCount,
    offlineParcelsCount,
    isSyncing,
    lastSyncedAtIso,
    storageBackend,
    historySyncError,
    flushPendingToFirestore,
    recordParcelOfflineFirst,
    recordHistoryOfflineFirst,
    archiveHistoryEntry,
    deleteHistoryEntry,
    deleteParcelSafelyAndSync,
  } = usePortfolioWorkspaceSync({
    isOnline,
    sandboxDemoActive,
    initialDeepLinkParcelId,
    fallbackReferenceParcel: FALLBACK_REFERENCE_PARCEL,
    localSessionProfile,
    onNavigateCollaboratorGuardian,
    onAutoVerifyCertificate: setVerifyingCert,
    onServiceWorkerNavigateTab: setActiveTab,
  });

  const isAuthenticated = Boolean(userProfile);

  const {
    forecasts,
    pirSource,
    fires,
    combinedStorms,
    within15KmCount,
    multiParcelEvaluation,
    hazardFeedMeta,
    hasActiveSimulation,
    isRefreshingHazards,
    lastHazardCheckLabel,
    notificationPermissionState,
    currentSoilMoisturePct,
    refreshActiveHazardsFeed,
    handleToggleAcknowledgeAlert,
    handleSimulateFireNearParcel,
    handleSimulateStormNearParcel,
    handleClearSimulations,
    handleRequestBrowserNotifications,
  } = useParcelHazardsAndPush({
    isOnline,
    parcels,
    activeParcel,
    municipalities,
    userSettings,
    onUpdateUserSettings: handleUpdateUserSettings,
  });

  const entryExperienceMode = useMemo(() => {
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const navStandalone =
      typeof window !== 'undefined'
        ? (window.navigator as unknown as { standalone?: boolean }).standalone === true
        : false;
    const referrer = typeof document !== 'undefined' ? document.referrer : '';
    return detectEntryExperienceMode({
      search,
      isStandaloneDisplay: isStandalonePwa,
      navigatorStandalone: navStandalone,
      referrer,
      overrideMode: entryModeOverride,
    });
  }, [isStandalonePwa, entryModeOverride]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(display-mode: standalone)');
    const onChange = (e: MediaQueryListEvent) => setIsStandalonePwa(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const resolved = resolveDocumentThemeClasses({ darkMode, highContrastMode });
    for (const cls of resolved.activeClasses) root.classList.add(cls);
    for (const cls of resolved.inactiveClasses) root.classList.remove(cls);
    root.setAttribute('data-high-contrast', resolved.dataHighContrast);
  }, [darkMode, highContrastMode]);

  useEffect(() => {
    const onPopState = () => {
      const seoRoute = extractMunicipalSeoRoute();
      setConcelhoRouteSlug(seoRoute?.concelhoSlug ?? null);
      setFreguesiaRouteSlug(seoRoute?.freguesiaSlug ?? null);
      setSandboxDemoActive(isSandboxDemoModeRequested(window.location.search));
      const reqId = extractRequestedParcelId(window.location.search);
      if (!reqId) return;
      const resolution = resolveDeepLinkParcelSelection(parcels, reqId, activeParcelId);
      if (resolution.matched) setActiveParcelId(resolution.selectedId);
      else pendingDeepLinkParcelIdRef.current = reqId;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [parcels, activeParcelId, setActiveParcelId, pendingDeepLinkParcelIdRef]);

  useEffect(() => {
    return () => {
      if (shareResetTimerRef.current !== null) window.clearTimeout(shareResetTimerRef.current);
    };
  }, []);

  const handleShareActiveParcel = useCallback(async () => {
    if (typeof window === 'undefined' || parcels.length === 0) return;
    const shareUrl = buildParcelShareUrl(window.location.href, activeParcel.id);
    try {
      window.history.replaceState(null, '', shareUrl);
    } catch {
      // Ignore history restrictions
    }
    await copyDeepLinkToClipboard(shareUrl);
    setShareToast({ parcelId: activeParcel.id, shareUrl });
    if (shareResetTimerRef.current !== null) window.clearTimeout(shareResetTimerRef.current);
    shareResetTimerRef.current = window.setTimeout(() => {
      setShareToast(null);
      shareResetTimerRef.current = null;
    }, 2800);
  }, [activeParcel.id, parcels.length]);

  const handleNavigate = useCallback((tab: WorkspaceNavTab, subMode?: string) => {
    if (tab === 'docs') {
      setActiveTab('user');
      setUserInitialSubTab('docs');
      setUserSubTabNonce((n) => n + 1);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      return;
    }
    setActiveTab(tab);
    if (tab === 'user') {
      setUserInitialSubTab((subMode as UserSubTab | undefined) ?? 'gallery');
      setUserSubTabNonce((n) => n + 1);
    } else if (subMode) {
      setCertifySubMode(subMode);
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleFocusParcelOnMap = useCallback(
    (parcelId: string) => {
      setActiveParcelId(parcelId);
      setActiveTab('map');
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    },
    [setActiveParcelId]
  );

  const handleToggleFavoriteProvider = useCallback((providerId: string) => {
    setFavoriteProviderIds((prev) => {
      const next = toggleFavoriteProviderId(prev, providerId);
      saveFavoriteProviderIds(next);
      return next;
    });
  }, []);

  const handleSignInLocalCustom = useCallback(
    ({ displayName, nif }: { displayName: string; nif: string }) => {
      const profile = buildLocalSessionProfile({
        displayName,
        nif,
        preferredDico: activeParcel.dico,
      });
      saveLocalAuthSession(profile);
      setLocalSessionProfile(profile);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    },
    [activeParcel.dico]
  );

  const activateSandboxDemoMode = useCallback(() => {
    setSandboxDemoActive(true);
    setDismissedDemoPortfolioPrompt(false);
    setCleanPortfolioPreference(false);
    if (typeof window !== 'undefined') {
      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('sandbox', 'demo');
        window.history.replaceState({}, '', nextUrl.toString());
      } catch {
        // Ignore history restrictions
      }
    }
  }, []);

  const handleSignInDemo = useCallback(() => {
    const demo = buildDefaultDemoProfile(activeParcel.dico);
    saveLocalAuthSession(demo);
    setLocalSessionProfile(demo);
    activateSandboxDemoMode();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [activeParcel.dico, activateSandboxDemoMode]);

  const handleSignOutAll = useCallback(async () => {
    clearLocalAuthSession();
    setLocalSessionProfile(null);
    setShowHistoryModal(false);
    if (cloudUserProfile) await signOutCurrentUser();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [cloudUserProfile]);

  const handleStartCleanCloudPortfolio = useCallback(() => {
    setCleanPortfolioPreference(true);
    setSandboxDemoActive(false);
    setDismissedDemoPortfolioPrompt(true);
    setParcels((prev) => prev.filter((p) => !p.isDemoSeed));
    setCertificates((prev) =>
      prev.filter(
        (c) =>
          !c.parcelId.startsWith('sintra-') &&
          !c.parcelId.startsWith('maia-') &&
          !c.parcelId.startsWith('pedrogao-')
      )
    );
    if (typeof window !== 'undefined') {
      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.delete('sandbox');
        nextUrl.searchParams.delete('demo');
        window.history.replaceState({}, '', nextUrl.toString());
      } catch {
        // Ignore history restrictions
      }
    }
  }, [setParcels, setCertificates]);

  const handleOpenMunicipalGuide = useCallback((slug: string, parishSlug?: string | null) => {
    const cleanSlug = slug.trim().toLowerCase();
    const cleanParish = parishSlug ? parishSlug.trim().toLowerCase() : null;
    setConcelhoRouteSlug(cleanSlug);
    setFreguesiaRouteSlug(cleanParish);
    pushMunicipalGuideHistoryState(cleanSlug, cleanParish);
  }, []);

  const handleExitMunicipalGuide = useCallback(
    (selectedDico?: string) => {
      setConcelhoRouteSlug(null);
      setFreguesiaRouteSlug(null);
      clearMunicipalGuideHistoryState();
      if (selectedDico) {
        const matchedParcel = parcels.find((p) => p.dico === selectedDico);
        if (matchedParcel) setActiveParcelId(matchedParcel.id);
        if (!isAuthenticated) {
          const localProfile = buildLocalSessionProfile({
            displayName: 'Titular FaixaSegura',
            preferredDico: selectedDico,
          });
          saveLocalAuthSession(localProfile);
          setLocalSessionProfile(localProfile);
        }
        setActiveTab('today');
      }
    },
    [parcels, isAuthenticated, setActiveParcelId]
  );

  const updateProfileHandler = useCallback(
    async ({
      displayName,
      email,
      nif,
      phone,
      preferredDico,
    }: {
      displayName: string;
      email?: string;
      nif: string;
      phone: string;
      preferredDico?: string;
    }) => {
      if (!userProfile) return;
      const targetDico = preferredDico ?? activeParcel.dico;
      if (cloudUserProfile) {
        await updateUserContactProfile({
          uid: cloudUserProfile.uid,
          displayName,
          preferredDico: targetDico,
          email: email ?? cloudUserProfile.email,
          nif,
          phone,
        });
        setCloudUserProfile((prev) =>
          prev
            ? {
                ...prev,
                displayName,
                email: email ?? prev.email,
                nif,
                phone,
                preferredDico: targetDico,
              }
            : null
        );
      } else {
        const updatedLocal: UserAccountProfile = {
          ...userProfile,
          displayName,
          email: email ?? userProfile.email,
          nif,
          phone,
          preferredDico: targetDico,
        };
        saveLocalAuthSession(updatedLocal);
        setLocalSessionProfile(updatedLocal);
      }
    },
    [userProfile, cloudUserProfile, activeParcel.dico, setCloudUserProfile]
  );

  const registerParcelAndLog = useCallback(
    async (created: ParcelRecord) => {
      await recordParcelOfflineFirst(created, true);
      void recordHistoryOfflineFirst({
        category: 'PARCEL',
        title: `Terreno registado: ${created.label}`,
        parcelId: created.id,
        parcelLabel: created.label,
        municipality: created.municipality,
        referenceCode: created.bupiRggId,
        areaM2: created.spatial.mandatoryCleanAreaM2,
        pirLevel: forecasts[0]?.pirLevel ?? 2,
        soilMoisturePct: currentSoilMoisturePct,
        summary: `Área total ${created.spatial.totalAreaM2.toFixed(0)} m² · Limpeza exigível ${created.spatial.mandatoryCleanAreaM2.toFixed(0)} m² (${created.matrixArticle}).`,
      });
    },
    [recordParcelOfflineFirst, recordHistoryOfflineFirst, forecasts, currentSoilMoisturePct]
  );

  const handlePushDeepLink = useCallback(
    (target: ResolvedPushDeepLink) => {
      if (!isAuthenticated) {
        const autoProfile = buildLocalSessionProfile({
          displayName: 'Titular FaixaSegura',
          preferredDico: activeParcel.dico,
        });
        saveLocalAuthSession(autoProfile);
        setLocalSessionProfile(autoProfile);
      }
      if (target.parcelId) {
        const resolution = resolveDeepLinkParcelSelection(parcels, target.parcelId, activeParcelId);
        if (resolution.matched) {
          setActiveParcelId(resolution.selectedId);
        } else {
          pendingDeepLinkParcelIdRef.current = target.parcelId;
        }
      }
      if (target.tab) {
        handleNavigate(target.tab, target.subMode ?? undefined);
      }
    },
    [
      isAuthenticated,
      activeParcel.dico,
      parcels,
      activeParcelId,
      setActiveParcelId,
      pendingDeepLinkParcelIdRef,
      handleNavigate,
    ]
  );

  usePushDeepLinkListener(handlePushDeepLink);

  if (tractorOperatorToken) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-slate-950 text-sm font-semibold text-slate-200">
            A abrir Guia Operacional de Campo (48h)…
          </div>
        }
      >
        <TractorOperatorFieldView
          signedToken={tractorOperatorToken}
          onExitToApp={() => {
            setTractorOperatorToken(null);
            try {
              window.history.replaceState({}, '', '/');
            } catch {
              // Ignore history restrictions
            }
          }}
        />
      </Suspense>
    );
  }

  if (parishKioskActive) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-sm font-semibold text-slate-700 dark:text-slate-200">
            A abrir Balcão Junta de Freguesia / BUPi…
          </div>
        }
      >
        <ParishDeskKioskView
          parcels={parcels}
          municipalities={municipalities}
          activeParcel={activeParcel}
          todayForecast={forecasts[0]}
          onSelectParcel={(id) => setActiveParcelId(id)}
          onExitKioskMode={() => {
            setParishKioskActive(false);
            try {
              const nextUrl = new URL(window.location.href);
              nextUrl.searchParams.delete('mode');
              nextUrl.searchParams.delete('junta');
              window.history.replaceState({}, '', nextUrl.toString());
            } catch {
              // Ignore history restrictions
            }
          }}
        />
      </Suspense>
    );
  }

  if (concelhoRouteSlug) {
    return (
      <MunicipalSeoPageView
        initialSlugOrDico={concelhoRouteSlug}
        initialFreguesiaSlug={freguesiaRouteSlug}
        onEnterWorkspace={handleExitMunicipalGuide}
        onSelectConcelhoSlug={handleOpenMunicipalGuide}
      />
    );
  }

  if (!isAuthenticated) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-600 dark:text-slate-300">
            A iniciar FaixaSegura…
          </div>
        }
      >
        {entryExperienceMode === 'WEBAPP_ONBOARDING' ? (
          <WebAppOnboardingSplash
            darkMode={darkMode}
            isOnline={isOnline}
            isFirebaseConfigured={isFirebaseConfigured}
            onToggleDarkMode={() => updateDarkMode((d) => !d)}
            onSignInGoogle={async () => {
              await signInWithGooglePopup();
            }}
            onSignInLocalCustom={handleSignInLocalCustom}
            onSignInDemo={handleSignInDemo}
            onSwitchToWebviewHomepage={() => setEntryModeOverride('webview')}
          />
        ) : (
          <PublicWebviewHomepage
            darkMode={darkMode}
            highContrastMode={highContrastMode}
            isOnline={isOnline}
            isFirebaseConfigured={isFirebaseConfigured}
            isInstallable={isInstallable}
            isInstalled={isInstalled}
            isIOS={isIOS}
            certificates={certificates}
            parcels={parcels}
            onVerifyCertificate={(cert) => setVerifyingCert(cert)}
            onOpenMunicipalGuide={handleOpenMunicipalGuide}
            onToggleDarkMode={() => updateDarkMode((d) => !d)}
            onToggleHighContrast={() => updateHighContrastMode((hc) => !hc)}
            onSignInGoogle={async () => {
              await signInWithGooglePopup();
            }}
            onSignInLocalCustom={handleSignInLocalCustom}
            onSignInDemo={handleSignInDemo}
            onSwitchToWebAppOnboarding={() => setEntryModeOverride('webapp')}
            onInstallPwa={install}
            onOpenIosGuide={() => setShowIosInstallGuide(true)}
          />
        )}
        {verifyingCert && (
          <CertificateVerifyModal
            certificate={verifyingCert}
            ed25519PublicKeyPem={ed25519PublicKeyPem}
            onClose={() => setVerifyingCert(null)}
          />
        )}
      </Suspense>
    );
  }

  return (
    <WorkspaceShellChrome
      activeTab={activeTab}
      parcels={parcels}
      activeParcel={activeParcel}
      userProfile={userProfile}
      activeHistoryCount={activeHistoryCount}
      effectivePendingSyncCount={effectivePendingSyncCount}
      offlineParcelsCount={offlineParcelsCount}
      storageBackend={storageBackend}
      isOnline={isOnline}
      darkMode={darkMode}
      isInstalled={isInstalled}
      isInstallable={isInstallable}
      isIOS={isIOS}
      sandboxDemoActive={sandboxDemoActive}
      dismissedDemoPortfolioPrompt={dismissedDemoPortfolioPrompt}
      syncConflict={syncConflict}
      multiParcelEvaluation={multiParcelEvaluation}
      shareToast={shareToast}
      showIosInstallGuide={showIosInstallGuide}
      onNavigate={handleNavigate}
      onSelectParcel={(nextId) => {
        setActiveParcelId(nextId);
        if (typeof window !== 'undefined' && extractRequestedParcelId(window.location.search)) {
          try {
            window.history.replaceState(null, '', buildParcelShareUrl(window.location.href, nextId));
          } catch {
            // Ignore history restrictions
          }
        }
      }}
      onShareActiveParcel={() => void handleShareActiveParcel()}
      onOpenHistoryModal={() => setShowHistoryModal(true)}
      onInstallPwa={install}
      onToggleIosInstallGuide={setShowIosInstallGuide}
      onToggleDarkMode={() => updateDarkMode((d) => !d)}
      onSignOut={() => void handleSignOutAll()}
      onResolveSyncConflict={(chosenParcel) => {
        void recordParcelOfflineFirst(chosenParcel, false);
        setSyncConflict(null);
      }}
      onStartCleanPortfolio={handleStartCleanCloudPortfolio}
      onDismissDemoBanner={() => setDismissedDemoPortfolioPrompt(true)}
      onFocusParcelOnMap={handleFocusParcelOnMap}
      onToggleAcknowledgeAlert={handleToggleAcknowledgeAlert}
    >
      {inviteAcceptBannerPt && (
        <div
          role="status"
          data-testid="collaborator-invite-accepted-banner"
          className="mb-5 rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-800 p-4 text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center justify-between gap-3"
        >
          <span>{inviteAcceptBannerPt}</span>
          <button
            type="button"
            onClick={() => setInviteAcceptBannerPt(null)}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-emerald-400 dark:border-emerald-700 text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      <Suspense
        fallback={
          <div className="py-12 text-center text-xs font-semibold text-slate-500 dark:text-slate-400">
            A carregar módulo operacional…
          </div>
        }
      >
        {activeTab === 'today' &&
          (parcels.length === 0 && !sandboxDemoActive ? (
            <EmptyPortfolioOnboardingCard
              municipalities={municipalities}
              defaultDico={userProfile?.preferredDico || '1111'}
              ownerUid={userProfile?.uid}
              onCreateFirstParcel={registerParcelAndLog}
              onOpenMapDrawer={() => handleNavigate('map')}
              onActivateSandboxDemo={activateSandboxDemoMode}
            />
          ) : (
            <TodayCockpitView
              parcels={parcels}
              activeParcel={activeParcel}
              forecasts={forecasts}
              pirSource={pirSource}
              fires={fires}
              within15KmCount={within15KmCount}
              userSettings={userSettings}
              multiParcelEvaluation={multiParcelEvaluation}
              hazardFeedMeta={hazardFeedMeta}
              hasActiveSimulation={hasActiveSimulation}
              isRefreshingHazards={isRefreshingHazards}
              lastHazardCheckLabel={lastHazardCheckLabel}
              notificationPermissionState={notificationPermissionState}
              isAuthenticated={Boolean(userProfile)}
              onUpdateSettings={handleUpdateUserSettings}
              onUpdateParcel={(updated) => void recordParcelOfflineFirst(updated, false)}
              onRefreshHazards={() => void refreshActiveHazardsFeed()}
              onSelectParcel={(id) => setActiveParcelId(id)}
              onFocusParcelOnMap={handleFocusParcelOnMap}
              onToggleAcknowledgeAlert={handleToggleAcknowledgeAlert}
              onSimulateFireNearParcel={handleSimulateFireNearParcel}
              onSimulateStormNearParcel={handleSimulateStormNearParcel}
              onClearSimulations={handleClearSimulations}
              onRequestBrowserNotifications={() => void handleRequestBrowserNotifications()}
              onOpenHistoryModal={() => setShowHistoryModal(true)}
              onLogDecisionToHistory={async ({ pirLevel, soilMoisturePct, verdictLabel, detail }) => {
                await recordHistoryOfflineFirst({
                  category: 'INTERVENTION',
                  title: verdictLabel,
                  parcelId: activeParcel.id,
                  parcelLabel: activeParcel.label,
                  municipality: activeParcel.municipality,
                  referenceCode: `DEC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
                  areaM2: activeParcel.spatial.mandatoryCleanAreaM2,
                  pirLevel,
                  soilMoisturePct,
                  summary: detail,
                });
              }}
              onNavigateTab={handleNavigate}
              onOpenMunicipalGuide={handleOpenMunicipalGuide}
            />
          ))}

        {activeTab === 'map' && (
          <MapZonesView
            parcels={parcels}
            activeParcel={activeParcel}
            municipalities={municipalities}
            fires={fires}
            storms={combinedStorms}
            proximityAlertRadiusKm={userSettings.proximityAlertRadiusKm}
            onSelectParcel={(id) => setActiveParcelId(id)}
            onCreateParcel={(created) => void registerParcelAndLog(created)}
            onUpdateParcel={(updated) => void recordParcelOfflineFirst(updated, false)}
            onNavigateTab={handleNavigate}
          />
        )}

        {activeTab === 'certify' && (
          <CertifyQuotesView
            activeParcel={activeParcel}
            certificates={certificates}
            todayForecast={forecasts[0]}
            defaultOwnerName={userProfile?.displayName}
            defaultOwnerNif={userProfile?.nif}
            initialSubMode={certifySubMode}
            onUpdateParcel={(updated) => void recordParcelOfflineFirst(updated, false)}
            onCertificateIssued={(cert) => {
              setCertificates((prev) => [cert, ...prev]);
              void recordHistoryOfflineFirst({
                category: 'CERTIFICATE',
                title: `Auto SHA-256 Emitido (${cert.shortCode})`,
                parcelId: cert.parcelId,
                parcelLabel: cert.parcelLabel,
                municipality: cert.municipality,
                referenceCode: cert.shortCode,
                areaM2: cert.cleanedAreaM2,
                pirLevel: cert.pirLevelAtWork,
                soilMoisturePct: currentSoilMoisturePct,
                summary: `Certificado criptográfico SHA-256 (${cert.sha256Hash.slice(0, 16)}...) para ${cert.ownerName}.`,
              });
            }}
            onQuoteCreated={(lead) => {
              setQuotes((prev) => [lead, ...prev]);
              void recordHistoryOfflineFirst({
                category: 'QUOTE',
                title: `Pedido de 3 Orçamentos (${lead.estimatedBudgetRange})`,
                parcelId: lead.parcelId,
                parcelLabel: lead.parcelLabel,
                municipality: lead.municipality,
                referenceCode: lead.id.toUpperCase().slice(0, 18),
                areaM2: lead.mandatoryCleanAreaM2,
                pirLevel: forecasts[0]?.pirLevel ?? 2,
                soilMoisturePct: currentSoilMoisturePct,
                summary: `Janela preferencial: ${lead.preferredWindow} · Declive ${lead.avgSlopePct}% · ${lead.matchedProvidersCount} empresas notificadas.`,
              });
            }}
            onNeighborComplaintCreated={(rec: NeighborComplaintRecord) => {
              void recordHistoryOfflineFirst({
                category: 'NEIGHBOR',
                title: `Dossiê Vizinho Incumpridor (${rec.reqCode})`,
                parcelId: rec.parcelId,
                parcelLabel: activeParcel.label,
                municipality: rec.municipality,
                referenceCode: rec.reqCode,
                areaM2: activeParcel.spatial.mandatoryCleanAreaM2,
                pirLevel: forecasts[0]?.pirLevel ?? 3,
                soilMoisturePct: currentSoilMoisturePct,
                summary: `Confrontação ${rec.confrontationSide} a ${rec.minDistanceFacadeM.toFixed(1)} m da fachada · NDVI ${rec.neighborNdvi.toFixed(2)}.`,
              });
            }}
            onInspectCertificate={(cert) => setVerifyingCert(cert)}
          />
        )}

        {activeTab === 'providers' && (
          <ProvidersGuardianView
            parcels={parcels}
            activeParcel={activeParcel}
            certificates={certificates}
            providers={providers}
            quotes={quotes}
            municipalities={municipalities}
            initialSection={providersInitialSection}
            favoriteProviderIds={favoriteProviderIds}
            onToggleFavoriteProvider={handleToggleFavoriteProvider}
            onSelectParcel={(id) => setActiveParcelId(id)}
            onInspectCertificate={(cert) => setVerifyingCert(cert)}
            onProviderRegistered={(prov) => setProviders((prev) => [prov, ...prev])}
            onQuoteUnlocked={(updated) =>
              setQuotes((prev) => prev.map((q) => (q.id === updated.id ? updated : q)))
            }
          />
        )}

        {activeTab === 'user' && userProfile && (
          <UserManagementView
            initialSubTab={userInitialSubTab}
            subTabRequestNonce={userSubTabNonce}
            profile={userProfile}
            isCloudSession={isCloudSession}
            isFirebaseConfigured={isFirebaseConfigured}
            isOnline={isOnline}
            darkMode={darkMode}
            parcels={parcels}
            activeParcel={activeParcel}
            municipalities={municipalities}
            providers={providers}
            favoriteProviderIds={favoriteProviderIds}
            parcelDocuments={parcelDocuments}
            userSettings={userSettings}
            certificates={certificates}
            historyItems={displayedHistory}
            pendingSyncCount={effectivePendingSyncCount}
            isSyncing={isSyncing}
            lastSyncedAtIso={lastSyncedAtIso}
            storageBackend={storageBackend}
            onToggleDarkMode={(nextDark) => updateDarkMode(nextDark)}
            onSelectParcel={(id) => setActiveParcelId(id)}
            onCreateParcel={registerParcelAndLog}
            onUpdateParcel={async (updated) => {
              await recordParcelOfflineFirst(updated, false);
              void recordHistoryOfflineFirst({
                category: 'PARCEL',
                title: `Propriedade atualizada: ${updated.label}`,
                parcelId: updated.id,
                parcelLabel: updated.label,
                municipality: updated.municipality,
                referenceCode: updated.bupiRggId,
                areaM2: updated.spatial.mandatoryCleanAreaM2,
                pirLevel: forecasts[0]?.pirLevel ?? 2,
                soilMoisturePct: currentSoilMoisturePct,
                summary: `Dados cadastrais atualizados · Área obrigatória ${updated.spatial.mandatoryCleanAreaM2.toFixed(0)} m² (${updated.matrixArticle}).`,
              });
            }}
            onDeleteParcel={(targetId) =>
              deleteParcelSafelyAndSync(
                targetId,
                forecasts[0]?.pirLevel ?? 2,
                currentSoilMoisturePct
              )
            }
            onUploadParcelDocument={async (docRecord) => {
              await docStorage.saveDocument(docRecord);
              setParcelDocuments(await docStorage.loadDocuments());
            }}
            onDeleteParcelDocument={async (docId) => {
              await docStorage.deleteDocument(docId);
              setParcelDocuments(await docStorage.loadDocuments());
            }}
            onToggleFavoriteProvider={handleToggleFavoriteProvider}
            onUpdateProfile={updateProfileHandler}
            onUpdateSettings={handleUpdateUserSettings}
            onManualSync={async () => flushPendingToFirestore(cloudUserProfile?.uid ?? null)}
            onSignInGoogle={async () => {
              await signInWithGooglePopup();
            }}
            onSignOut={handleSignOutAll}
            onInspectCertificate={(cert) => setVerifyingCert(cert)}
            onOpenHistoryModal={() => setShowHistoryModal(true)}
            onArchiveHistoryEntry={archiveHistoryEntry}
            onDeleteHistoryEntry={deleteHistoryEntry}
            onNavigateTab={handleNavigate}
          />
        )}

        {verifyingCert && (
          <CertificateVerifyModal
            certificate={verifyingCert}
            ed25519PublicKeyPem={ed25519PublicKeyPem}
            onClose={() => setVerifyingCert(null)}
          />
        )}

        {showHistoryModal && (
          <UserHistoryModal
            isOpen={showHistoryModal}
            onClose={() => setShowHistoryModal(false)}
            authReady={authReady}
            profile={userProfile}
            isCloudSession={isCloudSession}
            historyItems={displayedHistory}
            activeParcel={activeParcel}
            todayForecast={forecasts[0]}
            currentSoilMoisturePct={currentSoilMoisturePct}
            syncError={historySyncError}
            isOnline={isOnline}
            pendingSyncCount={effectivePendingSyncCount}
            isSyncing={isSyncing}
            lastSyncedAtIso={lastSyncedAtIso}
            storageBackend={storageBackend}
            onManualSync={async () => flushPendingToFirestore(cloudUserProfile?.uid ?? null)}
            onSignInGoogle={async () => {
              await signInWithGooglePopup();
            }}
            onSignOut={handleSignOutAll}
            onUpdateProfile={updateProfileHandler}
            onCreateIntervention={async ({ title, summary, pirLevel, soilMoisturePct }) => {
              await recordHistoryOfflineFirst({
                category: 'INTERVENTION',
                title,
                parcelId: activeParcel.id,
                parcelLabel: activeParcel.label,
                municipality: activeParcel.municipality,
                referenceCode: `INT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
                areaM2: activeParcel.spatial.mandatoryCleanAreaM2,
                pirLevel,
                soilMoisturePct,
                summary,
              });
            }}
            onArchiveEntry={archiveHistoryEntry}
            onDeleteEntry={deleteHistoryEntry}
          />
        )}
      </Suspense>
    </WorkspaceShellChrome>
  );
}
