import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { lazyWithRetry } from '../lib/lazyWithRetry.tsx';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  FileCheck2,
  History,
  LogOut,
  MapPin,
  Moon,
  Settings,
  Star,
  Sun,
} from 'lucide-react';
import type {
  ComplianceCertificate,
  ForestryProvider,
  MunicipalityInfo,
  ParcelDocumentRecord,
  ParcelRecord,
  UserAccountProfile,
  UserAppSettings,
} from '../types/domain.ts';
import type { AnnotatedHistoryRecord } from '../lib/offlineStorage.ts';
import {
  buildUserGalleryCatalog,
  type UserGalleryItemId,
} from '../lib/userWorkspaceStore.ts';
import { resolveMergedMunicipalityCatalog } from '../data/portugalAdminCatalog.ts';
import faixaSeguraLogoImg from '../assets/images/faixasegura_pwa_logo_1794821062754.webp';

const UserPropertiesSubTab = lazyWithRetry(
  () => import('./user/UserPropertiesSubTab.tsx').then((m) => ({ default: m.UserPropertiesSubTab })),
  'Propriedades'
);
const UserFavoritesSubTab = lazyWithRetry(
  () => import('./user/UserFavoritesSubTab.tsx').then((m) => ({ default: m.UserFavoritesSubTab })),
  'Prestadores Favoritos'
);
const UserSettingsSubTab = lazyWithRetry(
  () => import('./user/UserSettingsSubTab.tsx').then((m) => ({ default: m.UserSettingsSubTab })),
  'Definições'
);
const UserThemeSubTab = lazyWithRetry(
  () => import('./user/UserThemeSubTab.tsx').then((m) => ({ default: m.UserThemeSubTab })),
  'Tema Visual'
);
const UserHistorySubTab = lazyWithRetry(
  () => import('./user/UserHistorySubTab.tsx').then((m) => ({ default: m.UserHistorySubTab })),
  'Histórico'
);
const DocsArchitectureView = lazyWithRetry(
  () => import('./DocsArchitectureView.tsx').then((m) => ({ default: m.DocsArchitectureView })),
  'Documentação'
);

export type UserSubTab =
  | 'gallery'
  | 'properties'
  | 'favorites'
  | 'settings'
  | 'theme'
  | 'history'
  | 'docs';

const USER_SECTION_LABELS: Record<Exclude<UserSubTab, 'gallery'>, string> = {
  properties: 'Terrenos & Documentos',
  favorites: 'Prestadores Favoritos',
  settings: 'Perfil & Configurações',
  theme: 'Tema & Modo Escuro',
  history: 'Histórico & Autos SHA-256',
  docs: 'Documentação Técnica',
};

export interface UserManagementViewProps {
  initialSubTab?: UserSubTab;
  subTabRequestNonce?: number;
  profile: UserAccountProfile;
  isCloudSession: boolean;
  isFirebaseConfigured: boolean;
  isOnline: boolean;
  darkMode: boolean;
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  municipalities: MunicipalityInfo[];
  providers: ForestryProvider[];
  favoriteProviderIds: string[];
  parcelDocuments: ParcelDocumentRecord[];
  userSettings: UserAppSettings;
  certificates: ComplianceCertificate[];
  historyItems: AnnotatedHistoryRecord[];
  pendingSyncCount: number;
  isSyncing: boolean;
  lastSyncedAtIso: string | null;
  storageBackend: 'indexeddb' | 'localstorage' | 'memory';
  onToggleDarkMode: (nextDark: boolean) => void;
  onSelectParcel: (parcelId: string) => void;
  onCreateParcel: (created: ParcelRecord) => Promise<void> | void;
  onUpdateParcel: (updated: ParcelRecord) => Promise<void> | void;
  onDeleteParcel: (parcelId: string) => Promise<{ ok: boolean; error?: string }>;
  onUploadParcelDocument: (doc: ParcelDocumentRecord) => Promise<void> | void;
  onDeleteParcelDocument: (docId: string) => Promise<void> | void;
  onToggleFavoriteProvider: (providerId: string) => void;
  onUpdateProfile: (params: {
    displayName: string;
    email: string;
    nif: string;
    phone: string;
    preferredDico: string;
  }) => Promise<void>;
  onUpdateSettings: (nextSettings: UserAppSettings) => void;
  onManualSync: () => Promise<void>;
  onSignInGoogle: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onInspectCertificate: (cert: ComplianceCertificate) => void;
  onOpenHistoryModal: () => void;
  onArchiveHistoryEntry: (entryId: string) => Promise<void>;
  onDeleteHistoryEntry: (entryId: string) => Promise<void>;
  onNavigateTab: (
    tab: 'today' | 'map' | 'certify' | 'providers' | 'docs' | 'user',
    subMode?: string
  ) => void;
}

export const UserManagementView: React.FC<UserManagementViewProps> = ({
  initialSubTab = 'gallery',
  subTabRequestNonce = 0,
  profile,
  isCloudSession,
  isFirebaseConfigured,
  isOnline,
  darkMode,
  parcels,
  activeParcel,
  municipalities,
  providers,
  favoriteProviderIds,
  parcelDocuments,
  userSettings,
  certificates,
  historyItems,
  pendingSyncCount,
  isSyncing,
  lastSyncedAtIso,
  storageBackend,
  onToggleDarkMode,
  onSelectParcel,
  onCreateParcel,
  onUpdateParcel,
  onDeleteParcel,
  onUploadParcelDocument,
  onDeleteParcelDocument,
  onToggleFavoriteProvider,
  onUpdateProfile,
  onUpdateSettings,
  onManualSync,
  onSignInGoogle,
  onSignOut,
  onInspectCertificate,
  onOpenHistoryModal,
  onArchiveHistoryEntry,
  onDeleteHistoryEntry,
  onNavigateTab,
}) => {
  const [subTab, setSubTab] = useState<UserSubTab>(initialSubTab);

  useEffect(() => {
    if (subTabRequestNonce > 0) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab, subTabRequestNonce]);

  const allMunicipalities = useMemo(
    () => resolveMergedMunicipalityCatalog(municipalities),
    [municipalities]
  );

  const favoriteProviderCount = useMemo(
    () => providers.filter((p) => favoriteProviderIds.includes(p.id)).length,
    [providers, favoriteProviderIds]
  );

  const galleryItems = useMemo(
    () =>
      buildUserGalleryCatalog({
        parcelCount: parcels.length,
        documentCount: parcelDocuments.length,
        favoriteProviderCount,
        darkMode,
        historyCount: historyItems.length,
        certificateCount: certificates.length,
        displayName: profile.displayName,
        isCloudSession,
      }),
    [
      parcels.length,
      parcelDocuments.length,
      favoriteProviderCount,
      darkMode,
      historyItems.length,
      certificates.length,
      profile.displayName,
      isCloudSession,
    ]
  );

  const renderGalleryThumbnailIcon = (id: UserGalleryItemId) => {
    switch (id) {
      case 'properties':
        return <MapPin className="w-6 h-6 sm:w-7 sm:h-7 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />;
      case 'favorites':
        return <Star className="w-6 h-6 sm:w-7 sm:h-7 text-[#D97706] dark:text-[#FACC15]" aria-hidden="true" />;
      case 'settings':
        return <Settings className="w-6 h-6 sm:w-7 sm:h-7 text-slate-700 dark:text-slate-200" aria-hidden="true" />;
      case 'theme':
        return darkMode ? (
          <Moon className="w-6 h-6 sm:w-7 sm:h-7 text-sky-400" aria-hidden="true" />
        ) : (
          <Sun className="w-6 h-6 sm:w-7 sm:h-7 text-amber-500" aria-hidden="true" />
        );
      case 'history':
        return <History className="w-6 h-6 sm:w-7 sm:h-7 text-[#14532D] dark:text-[#4ADE80]" aria-hidden="true" />;
      case 'docs':
        return <BookOpen className="w-6 h-6 sm:w-7 sm:h-7 text-sky-700 dark:text-sky-400" aria-hidden="true" />;
      case 'logout':
        return <LogOut className="w-6 h-6 sm:w-7 sm:h-7 text-[#DC2626] dark:text-rose-400" aria-hidden="true" />;
    }
  };

  return (
    <div data-testid="user-management-view" className="space-y-5 sm:space-y-6">
      <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-[#14532D] border border-slate-300 dark:border-[#263248] overflow-hidden flex items-center justify-center shrink-0">
              <img
                src={faixaSeguraLogoImg}
                alt="Logótipo FaixaSegura"
                data-testid="faixasegura-user-pwa-logo"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
                onError={(e) => {
                  e.currentTarget.classList.add('hidden');
                }}
              />
            </div>
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                <span>{isCloudSession ? 'Conta Google Cloud Sincronizada' : 'Sessão Local no Dispositivo'}</span>
                <span aria-hidden="true"> · </span>
                <span>{parcels.length} propriedades</span>
                <span aria-hidden="true"> · </span>
                <span>{parcelDocuments.length} documentos carregados</span>
                <span aria-hidden="true"> · </span>
                <span>{favoriteProviderCount} prestadores favoritos</span>
              </div>
              <h1 className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight truncate">
                Área do Utilizador · {profile.displayName}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigateTab('certify', 'certificate')}
              className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <FileCheck2 className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              Emitir Auto SHA-256
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('map')}
              className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <MapPin className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              <span className="sm:hidden">Ver Mapa</span>
              <span className="hidden sm:inline">Ver Terreno no Mapa</span>
            </button>
          </div>
        </div>

        {subTab !== 'gallery' && (
          <div className="pt-3 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              data-testid="back-to-user-gallery-btn"
              onClick={() => setSubTab('gallery')}
              className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-900 dark:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              Voltar à Galeria User
            </button>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <span>Galeria User</span>
              <span aria-hidden="true"> / </span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {USER_SECTION_LABELS[subTab]}
              </span>
            </div>
          </div>
        )}
      </section>

      {subTab === 'gallery' && (
        <section
          aria-label="Galeria da Área do Utilizador"
          data-testid="user-thumbnail-gallery"
          className="grid grid-cols-2 md:landscape:grid-cols-3 xl:grid-cols-3 gap-3 sm:gap-5"
        >
          {galleryItems.map((item) => {
            const isLogout = item.actionKind === 'LOGOUT';
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`user-gallery-card-${item.id}`}
                onClick={() => {
                  if (isLogout) {
                    void onSignOut();
                  } else if (item.id !== 'logout') {
                    setSubTab(item.id);
                  }
                }}
                className={`group text-left rounded-2xl bg-white dark:bg-[#161E2E] border overflow-hidden flex flex-col focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#14532D] dark:focus-visible:outline-[#22C55E] ${
                  isLogout
                    ? 'border-slate-300 dark:border-[#263248] hover:border-rose-400 dark:hover:border-rose-700'
                    : 'border-slate-300 dark:border-[#263248] hover:border-[#14532D] dark:hover:border-[#22C55E]'
                }`}
              >
                <div
                  data-testid={`user-gallery-icon-stage-${item.id}`}
                  className={`relative h-24 sm:h-28 w-full overflow-hidden border-b flex items-center justify-center ${
                    isLogout
                      ? 'bg-rose-50/60 dark:bg-[#191118] border-rose-200/80 dark:border-rose-950/60'
                      : 'bg-slate-100/80 dark:bg-[#0B0F17] border-slate-200 dark:border-[#263248]'
                  }`}
                >
                  <svg
                    viewBox="0 0 160 100"
                    fill="none"
                    aria-hidden="true"
                    className="absolute inset-0 w-full h-full opacity-35 dark:opacity-25 pointer-events-none"
                  >
                    <polygon
                      points="58,10 102,10 130,38 130,62 102,90 58,90 30,62 30,38"
                      stroke="currentColor"
                      strokeWidth="1"
                      className={
                        isLogout
                          ? 'text-rose-400 dark:text-rose-600'
                          : 'text-slate-300 dark:text-slate-600'
                      }
                    />
                    <polygon
                      points="64,20 96,20 118,42 118,58 96,80 64,80 42,58 42,42"
                      stroke="currentColor"
                      strokeWidth="1"
                      className={
                        isLogout
                          ? 'text-rose-300 dark:text-rose-700'
                          : 'text-[#14532D]/30 dark:text-[#22C55E]/35'
                      }
                    />
                  </svg>

                  <div
                    className={`relative z-10 w-12 h-12 sm:w-14 sm:h-14 rounded-2xl border flex items-center justify-center group-hover:scale-105 transition-transform duration-150 ${
                      isLogout
                        ? 'bg-white dark:bg-[#161E2E] border-rose-300 dark:border-rose-800/70'
                        : 'bg-white dark:bg-[#161E2E] border-slate-300 dark:border-[#263248] group-hover:border-[#14532D] dark:group-hover:border-[#22C55E]'
                    }`}
                  >
                    {renderGalleryThumbnailIcon(item.id)}
                  </div>
                </div>

                <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between gap-1.5">
                  <div className="space-y-1 min-w-0">
                    <div className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                      {item.kicker}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-sm sm:text-base font-bold tracking-tight truncate ${
                          isLogout
                            ? 'text-[#DC2626] dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        <span className="sm:hidden">{item.shortTitle}</span>
                        <span className="hidden sm:inline">{item.title}</span>
                      </span>
                      {isLogout ? (
                        <LogOut
                          className="w-4 h-4 shrink-0 text-[#DC2626] dark:text-rose-400"
                          aria-hidden="true"
                        />
                      ) : (
                        <ArrowRight
                          className="w-4 h-4 shrink-0 text-slate-400 group-hover:text-[#14532D] dark:group-hover:text-[#22C55E]"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  </div>
                  <p className="hidden sm:block text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                    {item.description}
                  </p>
                </div>
              </button>
            );
          })}
        </section>
      )}

      {subTab !== 'gallery' && (
        <Suspense
          fallback={
            <div className="py-10 text-center text-xs font-semibold text-slate-500 dark:text-slate-400">
              A carregar secção do utilizador…
            </div>
          }
        >
          {subTab === 'properties' && (
            <UserPropertiesSubTab
              profile={profile}
              parcels={parcels}
              activeParcel={activeParcel}
              allMunicipalities={allMunicipalities}
              parcelDocuments={parcelDocuments}
              onSelectParcel={onSelectParcel}
              onCreateParcel={onCreateParcel}
              onUpdateParcel={onUpdateParcel}
              onDeleteParcel={onDeleteParcel}
              onUploadParcelDocument={onUploadParcelDocument}
              onDeleteParcelDocument={onDeleteParcelDocument}
              onNavigateTab={onNavigateTab}
            />
          )}

          {subTab === 'favorites' && (
            <UserFavoritesSubTab
              providers={providers}
              favoriteProviderIds={favoriteProviderIds}
              onToggleFavoriteProvider={onToggleFavoriteProvider}
              onNavigateTab={onNavigateTab}
            />
          )}

          {subTab === 'settings' && (
            <UserSettingsSubTab
              profile={profile}
              activeParcel={activeParcel}
              allMunicipalities={allMunicipalities}
              isCloudSession={isCloudSession}
              isFirebaseConfigured={isFirebaseConfigured}
              isOnline={isOnline}
              darkMode={darkMode}
              userSettings={userSettings}
              pendingSyncCount={pendingSyncCount}
              isSyncing={isSyncing}
              lastSyncedAtIso={lastSyncedAtIso}
              storageBackend={storageBackend}
              onUpdateProfile={onUpdateProfile}
              onUpdateSettings={onUpdateSettings}
              onManualSync={onManualSync}
              onSignInGoogle={onSignInGoogle}
              onSignOut={onSignOut}
              onOpenThemeSubTab={() => setSubTab('theme')}
            />
          )}

          {subTab === 'theme' && (
            <UserThemeSubTab darkMode={darkMode} onToggleDarkMode={onToggleDarkMode} />
          )}

          {subTab === 'history' && (
            <UserHistorySubTab
              historyItems={historyItems}
              certificates={certificates}
              onOpenHistoryModal={onOpenHistoryModal}
              onArchiveHistoryEntry={onArchiveHistoryEntry}
              onDeleteHistoryEntry={onDeleteHistoryEntry}
              onInspectCertificate={onInspectCertificate}
              onNavigateTab={onNavigateTab}
            />
          )}

          {subTab === 'docs' && <DocsArchitectureView />}
        </Suspense>
      )}
    </div>
  );
};
