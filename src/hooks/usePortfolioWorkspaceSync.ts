import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ComplianceCertificate,
  ForestryProvider,
  MunicipalityInfo,
  ParcelDocumentRecord,
  ParcelRecord,
  PirLevel,
  QuoteLead,
  SyncConflictInfo,
  UserAccountProfile,
  UserHistoryCategory,
  UserHistoryRecord,
} from '../types/domain.ts';
import { FULL_PORTUGAL_MUNICIPALITIES } from '../data/municipalityCatalogLite.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import {
  archiveUserHistoryEntry,
  auth,
  deleteUserHistoryEntry,
  deleteUserParcelFromCloud,
  ensureUserAnchorAndProfile,
  onAuthStateChanged,
  saveUserParcelToCloud,
  subscribeToUserHistory,
  syncHistoryEntryToCloud,
} from '../lib/firebase.ts';
import {
  OFFLINE_LOCAL_UID,
  OfflineSyncCoordinator,
  buildLocalHistoryEntry,
  computeEffectivePendingSyncCount,
  createBrowserOfflineStorageAdapter,
  detectParcelSyncConflict,
  mergeHistoryWithOffline,
  mergeParcelsWithOffline,
  type OfflineSyncOperation,
} from '../lib/offlineStorage.ts';
import { resolveDeepLinkParcelSelection } from '../lib/appShellMode.ts';
import {
  findCertificateByScannedPayload,
  prefetchAndCacheEd25519JwksOffline,
} from '../lib/qrVerification.ts';
import {
  createBrowserParcelDocumentStorage,
  removeParcelSafely,
} from '../lib/userWorkspaceStore.ts';
import type { WorkspaceNavTab } from '../components/shell/WorkspaceShellChrome.tsx';

export interface UsePortfolioWorkspaceSyncParams {
  isOnline: boolean;
  sandboxDemoActive: boolean;
  initialDeepLinkParcelId: string | null;
  fallbackReferenceParcel: ParcelRecord;
  localSessionProfile: UserAccountProfile | null;
  onNavigateCollaboratorGuardian: (parcelId: string, bannerPt: string) => void;
  onAutoVerifyCertificate: (cert: ComplianceCertificate) => void;
  onServiceWorkerNavigateTab: (tab: WorkspaceNavTab) => void;
}

export function usePortfolioWorkspaceSync({
  isOnline,
  sandboxDemoActive,
  initialDeepLinkParcelId,
  fallbackReferenceParcel,
  localSessionProfile,
  onNavigateCollaboratorGuardian,
  onAutoVerifyCertificate,
  onServiceWorkerNavigateTab,
}: UsePortfolioWorkspaceSyncParams) {
  const [municipalities, setMunicipalities] = useState<MunicipalityInfo[]>(
    FULL_PORTUGAL_MUNICIPALITIES
  );
  const [parcels, setParcels] = useState<ParcelRecord[]>([]);
  const [activeParcelId, setActiveParcelId] = useState<string>(
    initialDeepLinkParcelId || fallbackReferenceParcel.id
  );
  const pendingDeepLinkParcelIdRef = useRef<string | null>(initialDeepLinkParcelId);

  const [certificates, setCertificates] = useState<ComplianceCertificate[]>([]);
  const [providers, setProviders] = useState<ForestryProvider[]>([]);
  const [quotes, setQuotes] = useState<QuoteLead[]>([]);
  const [parcelDocuments, setParcelDocuments] = useState<ParcelDocumentRecord[]>([]);
  const docStorage = useMemo(() => createBrowserParcelDocumentStorage(), []);

  const [ed25519PublicKeyPem, setEd25519PublicKeyPem] = useState<string | undefined>(undefined);
  const [syncConflict, setSyncConflict] = useState<SyncConflictInfo | null>(null);

  const [authReady, setAuthReady] = useState<boolean>(false);
  const [cloudUserProfile, setCloudUserProfile] = useState<UserAccountProfile | null>(null);

  const userProfile = cloudUserProfile ?? localSessionProfile;
  const isCloudSession = Boolean(cloudUserProfile);

  const [remoteHistory, setRemoteHistory] = useState<UserHistoryRecord[]>([]);
  const [localHistory, setLocalHistory] = useState<UserHistoryRecord[]>([]);
  const [outboxOps, setOutboxOps] = useState<OfflineSyncOperation[]>([]);
  const [offlineParcelsCount, setOfflineParcelsCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncedAtIso, setLastSyncedAtIso] = useState<string | null>(null);
  const [storageBackend, setStorageBackend] = useState<'indexeddb' | 'localstorage' | 'memory'>(
    'indexeddb'
  );
  const [historySyncError, setHistorySyncError] = useState<string | null>(null);

  const activeParcel =
    parcels.find((p) => p.id === activeParcelId) ?? parcels[0] ?? fallbackReferenceParcel;

  const cloudUidRef = useRef<string | null>(null);
  cloudUidRef.current = cloudUserProfile?.uid ?? null;
  const activeUidRef = useRef<string | null>(null);
  activeUidRef.current = userProfile?.uid ?? null;

  // FS3-028: Dynamically hydrate seedCatalog ONLY when Sandbox Demo (?sandbox=demo) is active
  useEffect(() => {
    if (!sandboxDemoActive) return;
    let cancelled = false;
    void import('../data/seedCatalog.ts').then((seed) => {
      if (cancelled) return;
      setMunicipalities(seed.MUNICIPALITIES);
      setParcels((prev) => (prev.length > 0 ? prev : seed.INITIAL_PARCELS));
      setActiveParcelId((prev) => {
        const resolution = resolveDeepLinkParcelSelection(
          seed.INITIAL_PARCELS,
          initialDeepLinkParcelId || prev,
          seed.INITIAL_PARCELS[0].id
        );
        return resolution.selectedId;
      });
      setCertificates((prev) => (prev.length > 0 ? prev : seed.INITIAL_CERTIFICATES));
      setProviders((prev) => (prev.length > 0 ? prev : seed.INITIAL_PROVIDERS));
      setQuotes((prev) => (prev.length > 0 ? prev : seed.INITIAL_QUOTES));
    });
    return () => {
      cancelled = true;
    };
  }, [sandboxDemoActive, initialDeepLinkParcelId]);

  const syncCoordinator = useMemo(() => {
    const storage = createBrowserOfflineStorageAdapter();
    return new OfflineSyncCoordinator({
      storage,
      transport: {
        saveParcel: saveUserParcelToCloud,
        deleteParcel: deleteUserParcelFromCloud,
        createHistory: syncHistoryEntryToCloud,
        archiveHistory: archiveUserHistoryEntry,
        deleteHistory: deleteUserHistoryEntry,
        syncParcelToBackend: async (parcel) => {
          const resp = await authFetch('/api/parcels', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: parcel.id,
              label: parcel.label,
              district: parcel.district,
              dico: parcel.dico,
              parish: parcel.parish,
              matrixArticle: parcel.matrixArticle,
              bupiRggId: parcel.bupiRggId,
              avgSlopePct: parcel.avgSlopePct,
              hasProtectedOaks: parcel.hasProtectedOaks,
              userNotes: parcel.userNotes ?? '',
              vertices: parcel.vertices,
              buildingCenter: parcel.buildingCenter,
              landClass: parcel.landClass,
              hasEredesLine: parcel.hasEredesLine,
              eredesType: parcel.eredesType,
              vectorContext: parcel.vectorContext,
              cvAnalysis: parcel.cvAnalysis,
              ndviHistory: parcel.ndviHistory,
              satelliteSourceLabel: parcel.satelliteSourceLabel,
              elevationMeta: parcel.elevationMeta,
            }),
          });
          if (!resp.ok) {
            throw new Error(`Falha HTTP ${resp.status} na sincronização do terreno.`);
          }
        },
        deleteParcelFromBackend: async (parcelId) => {
          const resp = await authFetch(`/api/parcels/${encodeURIComponent(parcelId)}`, {
            method: 'DELETE',
          });
          if (!resp.ok && resp.status !== 404) {
            throw new Error(`Falha HTTP ${resp.status} ao remover terreno no servidor.`);
          }
        },
      },
    });
  }, []);

  const refreshOfflineMirror = useCallback(async () => {
    const hydrated = await syncCoordinator.hydrateState();
    setLocalHistory(hydrated.history);
    setOutboxOps(hydrated.outbox);
    setOfflineParcelsCount(hydrated.parcels.length);
    setStorageBackend(syncCoordinator.getStorageBackend());
    if (hydrated.parcels.length > 0 || hydrated.deletedParcelIds.length > 0) {
      setParcels((prev) =>
        mergeParcelsWithOffline(prev, hydrated.parcels, hydrated.deletedParcelIds, {
          allowEmpty: !sandboxDemoActive,
        })
      );
    }
    return hydrated;
  }, [syncCoordinator, sandboxDemoActive]);

  const flushPendingToFirestore = useCallback(
    async (explicitCloudUid?: string | null) => {
      const targetUid = explicitCloudUid !== undefined ? explicitCloudUid : cloudUidRef.current;
      setIsSyncing(true);
      try {
        const res = await syncCoordinator.flushOutbox(targetUid);
        if (res.lastSyncedAtIso) setLastSyncedAtIso(res.lastSyncedAtIso);
        if (res.errorMessage) {
          setHistorySyncError(res.errorMessage);
        } else if (!res.offlineSkipped) {
          setHistorySyncError(null);
        }
        await refreshOfflineMirror();
      } finally {
        setIsSyncing(false);
      }
    },
    [syncCoordinator, refreshOfflineMirror]
  );

  const recordParcelOfflineFirst = useCallback(
    async (parcelToSave: ParcelRecord, selectAfterSave = true) => {
      setParcels((prev) => {
        const exists = prev.some((p) => p.id === parcelToSave.id);
        if (exists) {
          return prev.map((p) => (p.id === parcelToSave.id ? parcelToSave : p));
        }
        return mergeParcelsWithOffline(prev, [parcelToSave], [], { allowEmpty: true });
      });
      if (selectAfterSave) {
        setActiveParcelId(parcelToSave.id);
      }
      setIsSyncing(true);
      try {
        const { syncResult } = await syncCoordinator.recordParcel(
          parcelToSave,
          cloudUidRef.current
        );
        if (syncResult.lastSyncedAtIso) setLastSyncedAtIso(syncResult.lastSyncedAtIso);
        await refreshOfflineMirror();
      } finally {
        setIsSyncing(false);
      }
    },
    [syncCoordinator, refreshOfflineMirror]
  );

  const recordHistoryOfflineFirst = useCallback(
    async (params: {
      category: UserHistoryCategory;
      title: string;
      parcelId: string;
      parcelLabel: string;
      municipality: string;
      referenceCode: string;
      areaM2: number;
      pirLevel: PirLevel;
      soilMoisturePct: number;
      summary: string;
    }) => {
      const entry = buildLocalHistoryEntry({
        ...params,
        uid: activeUidRef.current || OFFLINE_LOCAL_UID,
      });
      setIsSyncing(true);
      try {
        const { syncResult } = await syncCoordinator.recordHistoryCreation(
          entry,
          cloudUidRef.current
        );
        if (syncResult.lastSyncedAtIso) setLastSyncedAtIso(syncResult.lastSyncedAtIso);
        await refreshOfflineMirror();
      } finally {
        setIsSyncing(false);
      }
    },
    [syncCoordinator, refreshOfflineMirror]
  );

  const archiveHistoryEntry = useCallback(
    async (entryId: string) => {
      setIsSyncing(true);
      try {
        const { syncResult } = await syncCoordinator.recordHistoryArchive(
          entryId,
          cloudUidRef.current
        );
        if (syncResult.lastSyncedAtIso) setLastSyncedAtIso(syncResult.lastSyncedAtIso);
        await refreshOfflineMirror();
      } finally {
        setIsSyncing(false);
      }
    },
    [syncCoordinator, refreshOfflineMirror]
  );

  const deleteHistoryEntry = useCallback(
    async (entryId: string) => {
      setIsSyncing(true);
      try {
        const { syncResult } = await syncCoordinator.recordHistoryDelete(
          entryId,
          cloudUidRef.current
        );
        if (syncResult.lastSyncedAtIso) setLastSyncedAtIso(syncResult.lastSyncedAtIso);
        await refreshOfflineMirror();
      } finally {
        setIsSyncing(false);
      }
    },
    [syncCoordinator, refreshOfflineMirror]
  );

  const deleteParcelSafelyAndSync = useCallback(
    async (
      targetParcelId: string,
      pirLevel: PirLevel,
      soilMoisturePct: number
    ): Promise<{ ok: boolean; error?: string }> => {
      const check = removeParcelSafely(parcels, activeParcel.id, targetParcelId);
      if (!check.ok) return { ok: false, error: check.error };
      const removedParcel = parcels.find((p) => p.id === targetParcelId);
      setParcels(check.nextParcels);
      setActiveParcelId(check.nextActiveParcelId);
      await docStorage.deleteDocumentsByParcel(targetParcelId);
      setParcelDocuments(await docStorage.loadDocuments());
      setIsSyncing(true);
      try {
        const { syncResult } = await syncCoordinator.recordParcelDelete(
          targetParcelId,
          cloudUidRef.current
        );
        if (syncResult.lastSyncedAtIso) setLastSyncedAtIso(syncResult.lastSyncedAtIso);
        await refreshOfflineMirror();
      } finally {
        setIsSyncing(false);
      }
      if (removedParcel) {
        void recordHistoryOfflineFirst({
          category: 'PARCEL',
          title: `Propriedade removida: ${removedParcel.label}`,
          parcelId: removedParcel.id,
          parcelLabel: removedParcel.label,
          municipality: removedParcel.municipality,
          referenceCode: removedParcel.bupiRggId,
          areaM2: removedParcel.spatial.mandatoryCleanAreaM2,
          pirLevel,
          soilMoisturePct,
          summary: `Propriedade eliminada da carteira pelo utilizador (${removedParcel.matrixArticle}).`,
        });
      }
      return { ok: true };
    },
    [parcels, activeParcel.id, docStorage, syncCoordinator, refreshOfflineMirror, recordHistoryOfflineFirst]
  );

  const displayedHistory = useMemo(
    () =>
      mergeHistoryWithOffline({
        remoteItems: remoteHistory,
        localItems: localHistory,
        outbox: outboxOps,
        activeUid: userProfile?.uid,
      }),
    [remoteHistory, localHistory, outboxOps, userProfile?.uid]
  );

  const effectivePendingSyncCount = useMemo(
    () => computeEffectivePendingSyncCount(outboxOps, isCloudSession),
    [outboxOps, isCloudSession]
  );

  const activeHistoryCount = useMemo(
    () => displayedHistory.filter((h) => h.status === 'ACTIVE').length,
    [displayedHistory]
  );

  const pullRemoteBackendState = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      void prefetchAndCacheEd25519JwksOffline();
      const stateEndpoint = sandboxDemoActive ? '/api/state?sandbox=demo' : '/api/state?excludeDemo=1';
      const r = await authFetch(stateEndpoint);
      if (!r.ok) return;
      const data = await r.json();
      if (!data) return;
      if (typeof data.ed25519PublicKeySpkiPem === 'string' && data.ed25519PublicKeySpkiPem.trim()) {
        setEd25519PublicKeyPem(data.ed25519PublicKeySpkiPem);
      }
      const offlineState = await syncCoordinator.hydrateState();
      if (Array.isArray(data.municipalities) && data.municipalities.length > 0) {
        setMunicipalities(data.municipalities);
      }
      if (Array.isArray(data.parcels)) {
        const remoteParcels = data.parcels as ParcelRecord[];
        for (const localP of offlineState.parcels) {
          const remoteMatch = remoteParcels.find((rp) => rp.id === localP.id);
          if (remoteMatch) {
            const conflict = detectParcelSyncConflict(localP, remoteMatch);
            if (conflict) {
              setSyncConflict(conflict);
              break;
            }
          }
        }
        const mergedParcels = mergeParcelsWithOffline(
          remoteParcels,
          offlineState.parcels,
          offlineState.deletedParcelIds,
          { allowEmpty: !sandboxDemoActive }
        );
        setParcels(mergedParcels);
      }
      if (Array.isArray(data.certificates)) setCertificates(data.certificates);
      if (Array.isArray(data.providers)) setProviders(data.providers);
      if (Array.isArray(data.quotes)) setQuotes(data.quotes);

      const params = new URLSearchParams(window.location.search);
      const verifyCode = params.get('verify');
      if (verifyCode && Array.isArray(data.certificates)) {
        const { certificate: found } = findCertificateByScannedPayload(data.certificates, verifyCode);
        if (found) onAutoVerifyCertificate(found);
      }

      const inviteToken = params.get('invite');
      if (inviteToken) {
        const invResp = await authFetch('/api/v1/parcels/collaborators/accept', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ inviteToken }),
        });
        if (invResp.ok) {
          const invData = (await invResp.json()) as {
            collaborator?: { parcelId: string; role: string; name: string };
          };
          if (invData.collaborator) {
            setActiveParcelId(invData.collaborator.parcelId);
            onNavigateCollaboratorGuardian(
              invData.collaborator.parcelId,
              `Convite de co-titularidade aceite (${invData.collaborator.name} · ${invData.collaborator.role}).`
            );
          }
        }
      }
    } catch {
      // Offline-resilient fallback
    }
  }, [syncCoordinator, sandboxDemoActive, onAutoVerifyCertificate, onNavigateCollaboratorGuardian]);

  useEffect(() => {
    void refreshOfflineMirror();
  }, [refreshOfflineMirror]);

  useEffect(() => {
    void docStorage.loadDocuments().then((docs) => setParcelDocuments(docs));
  }, [docStorage]);

  useEffect(() => {
    if (!isOnline) return;
    void (async () => {
      await flushPendingToFirestore(cloudUserProfile?.uid ?? null);
      await pullRemoteBackendState();
    })();
  }, [isOnline, cloudUserProfile?.uid, flushPendingToFirestore, pullRemoteBackendState]);

  useEffect(() => {
    const triggerAutoSync = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void (async () => {
        await flushPendingToFirestore(cloudUidRef.current);
        await pullRemoteBackendState();
      })();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') triggerAutoSync();
    };
    window.addEventListener('online', triggerAutoSync);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', triggerAutoSync);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [flushPendingToFirestore, pullRemoteBackendState]);

  useEffect(() => {
    if (!isOnline || effectivePendingSyncCount <= 0) return;
    const timer = window.setInterval(() => {
      void flushPendingToFirestore(cloudUidRef.current);
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [isOnline, effectivePendingSyncCount, flushPendingToFirestore]);

  useEffect(() => {
    let unsubscribeHistory: (() => void) | null = null;
    const unsubscribeAuth = onAuthStateChanged(auth, async (fbUser) => {
      if (unsubscribeHistory) {
        unsubscribeHistory();
        unsubscribeHistory = null;
      }
      if (!fbUser) {
        setCloudUserProfile(null);
        setRemoteHistory([]);
        setHistorySyncError(null);
        setAuthReady(true);
        return;
      }
      try {
        const hydrated = await ensureUserAnchorAndProfile(fbUser, activeParcel.dico);
        setCloudUserProfile(hydrated);
        setAuthReady(true);
        void flushPendingToFirestore(hydrated.uid);
        unsubscribeHistory = subscribeToUserHistory(
          hydrated.uid,
          (items) => {
            setRemoteHistory(items);
            setHistorySyncError(null);
            void syncCoordinator
              .cacheRemoteHistorySnapshot(items)
              .then(() => refreshOfflineMirror());
          },
          (errMsg) => setHistorySyncError(errMsg)
        );
      } catch {
        setAuthReady(true);
      }
    });
    return () => {
      unsubscribeAuth();
      if (unsubscribeHistory) unsubscribeHistory();
    };
  }, [syncCoordinator, refreshOfflineMirror, flushPendingToFirestore, activeParcel.dico]);

  useEffect(() => {
    const pendingId = pendingDeepLinkParcelIdRef.current;
    if (!pendingId || parcels.length === 0) return;
    const resolution = resolveDeepLinkParcelSelection(parcels, pendingId, activeParcelId);
    if (resolution.matched) {
      setActiveParcelId(resolution.selectedId);
      pendingDeepLinkParcelIdRef.current = null;
    }
  }, [parcels, activeParcelId]);

  useEffect(() => {
    const onServiceWorkerMessage = (ev: MessageEvent) => {
      const payload = ev.data as
        | { type?: string; url?: string; subscription?: PushSubscriptionJSON }
        | undefined;
      if (payload?.type === 'FAIXASEGURA_PUSH_SUBSCRIPTION_ROTATED' && payload.subscription?.endpoint) {
        void authFetch('/api/notifications/webpush/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: payload.subscription }),
        }).catch(() => {});
        return;
      }
      if (payload?.type !== 'FAIXASEGURA_PUSH_NAVIGATE' || typeof payload.url !== 'string') return;
      try {
        const parsed = new URL(payload.url, window.location.origin);
        const parcelParam = parsed.searchParams.get('parcel');
        const tabParam = parsed.searchParams.get('tab');
        if (parcelParam) {
          const resolution = resolveDeepLinkParcelSelection(parcels, parcelParam, activeParcelId);
          if (resolution.matched) setActiveParcelId(resolution.selectedId);
          else pendingDeepLinkParcelIdRef.current = parcelParam;
        }
        if (
          tabParam === 'today' ||
          tabParam === 'map' ||
          tabParam === 'certify' ||
          tabParam === 'providers' ||
          tabParam === 'user'
        ) {
          onServiceWorkerNavigateTab(tabParam);
        }
      } catch {
        // Ignore malformed SW deep-link
      }
    };
    navigator.serviceWorker?.addEventListener?.('message', onServiceWorkerMessage);
    return () => navigator.serviceWorker?.removeEventListener?.('message', onServiceWorkerMessage);
  }, [parcels, activeParcelId, onServiceWorkerNavigateTab]);

  return {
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
  };
}
