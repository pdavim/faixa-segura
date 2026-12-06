import type {
  ParcelRecord,
  PirLevel,
  UserHistoryCategory,
  UserHistoryRecord,
} from '../types/domain.ts';
import { isParishKioskVolatileSession } from './appShellMode.ts';

export const OFFLINE_LOCAL_UID = 'local-offline-owner';

export type OfflineSyncOpType =
  | 'SAVE_PARCEL'
  | 'DELETE_PARCEL'
  | 'CREATE_HISTORY'
  | 'ARCHIVE_HISTORY'
  | 'DELETE_HISTORY';

export type ItemSyncStatus = 'SYNCED' | 'PENDING';

export interface AnnotatedHistoryRecord extends UserHistoryRecord {
  syncStatus: ItemSyncStatus;
}

export interface OfflineSyncOperation {
  opId: string;
  type: OfflineSyncOpType;
  targetId: string;
  uid?: string;
  parcel?: ParcelRecord;
  historyEntry?: UserHistoryRecord;
  backendSynced?: boolean;
  createdAtMs: number;
  attempts: number;
  lastError?: string;
}

export interface OfflineStorageAdapter {
  loadParcels(): Promise<ParcelRecord[]>;
  saveParcel(parcel: ParcelRecord): Promise<void>;
  deleteParcel?(parcelId: string): Promise<void>;
  loadDeletedParcelIds?(): Promise<string[]>;
  loadHistory(): Promise<UserHistoryRecord[]>;
  saveHistoryItem(item: UserHistoryRecord): Promise<void>;
  deleteHistoryItem(entryId: string): Promise<void>;
  loadOutbox(): Promise<OfflineSyncOperation[]>;
  saveOutbox(ops: OfflineSyncOperation[]): Promise<void>;
  getBackendType(): 'indexeddb' | 'localstorage' | 'memory';
}

export interface FirestoreSyncTransport {
  saveParcel: (uid: string, parcel: ParcelRecord) => Promise<void>;
  deleteParcel?: (uid: string, parcelId: string) => Promise<void>;
  createHistory: (uid: string, entry: UserHistoryRecord) => Promise<void>;
  archiveHistory: (uid: string, entryId: string) => Promise<void>;
  deleteHistory: (uid: string, entryId: string) => Promise<void>;
  syncParcelToBackend?: (parcel: ParcelRecord) => Promise<void>;
  deleteParcelFromBackend?: (parcelId: string) => Promise<void>;
}

export interface SyncFlushResult {
  syncedCount: number;
  backendSyncedCount?: number;
  remainingCount: number;
  offlineSkipped: boolean;
  awaitingAuthCount: number;
  lastSyncedAtIso?: string;
  errorMessage?: string;
}

/**
 * Computes the effective pending network synchronization count for the active session:
 * - Cloud session (isCloudSession === true): all remaining outbox operations awaiting Firestore commit.
 * - Local session (isCloudSession === false): parcel mutations not yet synchronized to the online backend (/api/parcels).
 */
export function computeEffectivePendingSyncCount(
  outbox: OfflineSyncOperation[],
  isCloudSession: boolean
): number {
  if (isCloudSession) {
    return outbox.length;
  }
  return outbox.filter(
    (op) => (op.type === 'SAVE_PARCEL' || op.type === 'DELETE_PARCEL') && !op.backendSynced
  ).length;
}

const DB_NAME = 'faixasegura_offline_v1';
const DB_VERSION = 1;
const STORE_PARCELS = 'parcels';
const STORE_HISTORY = 'history';
const STORE_OUTBOX = 'outbox';

const LS_KEY_PARCELS = 'fs_offline_parcels_v1';
const LS_KEY_DELETED_PARCELS = 'fs_offline_deleted_parcels_v1';
const LS_KEY_HISTORY = 'fs_offline_history_v1';
const LS_KEY_OUTBOX = 'fs_offline_outbox_v1';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]+$/;

export function sanitizeOfflineId(raw: string, prefix = 'item'): string {
  const cleaned = (raw ?? '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  if (cleaned.length >= 1 && SAFE_ID_RE.test(cleaned)) {
    return cleaned;
  }
  return `${prefix}-${Date.now()}`;
}

export function buildLocalHistoryEntry(params: {
  id?: string;
  uid?: string;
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
  createdAtIso?: string;
}): UserHistoryRecord {
  const id = sanitizeOfflineId(
    params.id || `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    'hist'
  );
  const uid = sanitizeOfflineId(params.uid || OFFLINE_LOCAL_UID, 'usr');
  const clamp = (val: string, min: number, max: number, fb: string) => {
    const t = (val ?? '').trim();
    return (t.length >= min ? t : fb).slice(0, max);
  };

  return {
    id,
    uid,
    category: params.category,
    title: clamp(params.title, 2, 140, 'Registo Operacional FaixaSegura'),
    parcelId: sanitizeOfflineId(params.parcelId, 'parcel'),
    parcelLabel: clamp(params.parcelLabel, 1, 120, 'Terreno Registado'),
    municipality: clamp(params.municipality, 2, 80, 'Sintra'),
    referenceCode: clamp(params.referenceCode, 1, 64, id.slice(0, 16).toUpperCase()),
    areaM2: Math.max(0, Math.min(100_000_000, Number(params.areaM2) || 0)),
    pirLevel: Math.max(1, Math.min(5, Math.round(Number(params.pirLevel) || 2))) as PirLevel,
    soilMoisturePct: Math.max(0, Math.min(100, Number(Number(params.soilMoisturePct || 22).toFixed(1)))),
    summary: clamp(params.summary, 2, 500, 'Registo guardado localmente no terreno.'),
    status: 'ACTIVE',
    createdAtIso: params.createdAtIso || new Date().toISOString(),
  };
}

/**
 * Pure outbox coalescer:
 * - Preserves CREATE_HISTORY (ACTIVE) -> ARCHIVE_HISTORY order so Firestore security rules
 *   (which require status == 'ACTIVE' on create and Action: ArchiveEntry on update) pass 100%.
 * - Cancels unsynced CREATE_HISTORY + ARCHIVE_HISTORY + DELETE_HISTORY altogether if deleted
 *   before ever reaching Firestore.
 * - Deduplicates repeated SAVE_PARCEL or ARCHIVE_HISTORY operations for the same targetId.
 */
export function coalesceOutboxOperations(ops: OfflineSyncOperation[]): OfflineSyncOperation[] {
  const sorted = [...ops].sort((a, b) => a.createdAtMs - b.createdAtMs);
  const result: OfflineSyncOperation[] = [];

  for (const op of sorted) {
    if (op.type === 'SAVE_PARCEL') {
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i].type === 'DELETE_PARCEL' && result[i].targetId === op.targetId) {
          result.splice(i, 1);
        }
      }
      const existingIdx = result.findIndex(
        (r) => r.type === 'SAVE_PARCEL' && r.targetId === op.targetId
      );
      if (existingIdx !== -1) {
        result[existingIdx] = {
          ...result[existingIdx],
          ...op,
          backendSynced: Boolean(op.backendSynced),
          createdAtMs: result[existingIdx].createdAtMs,
        };
      } else {
        result.push({ ...op });
      }
      continue;
    }

    if (op.type === 'DELETE_PARCEL') {
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i].type === 'SAVE_PARCEL' && result[i].targetId === op.targetId) {
          result.splice(i, 1);
        }
      }
      const alreadyQueuedDelete = result.some(
        (r) => r.type === 'DELETE_PARCEL' && r.targetId === op.targetId
      );
      if (!alreadyQueuedDelete) {
        result.push({ ...op });
      }
      continue;
    }

    if (op.type === 'CREATE_HISTORY') {
      const existingIdx = result.findIndex(
        (r) => r.type === 'CREATE_HISTORY' && r.targetId === op.targetId
      );
      if (existingIdx !== -1) {
        result[existingIdx] = { ...result[existingIdx], ...op };
      } else {
        result.push({ ...op });
      }
      continue;
    }

    if (op.type === 'ARCHIVE_HISTORY') {
      const alreadyQueuedArchive = result.some(
        (r) => r.type === 'ARCHIVE_HISTORY' && r.targetId === op.targetId
      );
      const alreadyQueuedDelete = result.some(
        (r) => r.type === 'DELETE_HISTORY' && r.targetId === op.targetId
      );
      if (!alreadyQueuedArchive && !alreadyQueuedDelete) {
        result.push({ ...op });
      }
      continue;
    }

    if (op.type === 'DELETE_HISTORY') {
      const unsyncedCreateIdx = result.findIndex(
        (r) => r.type === 'CREATE_HISTORY' && r.targetId === op.targetId
      );
      // Remove any pending archive for this entry regardless
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i].targetId === op.targetId && result[i].type === 'ARCHIVE_HISTORY') {
          result.splice(i, 1);
        }
      }
      if (unsyncedCreateIdx !== -1) {
        // Entry never reached Firestore -> drop CREATE_HISTORY and skip network DELETE
        const currentCreateIdx = result.findIndex(
          (r) => r.type === 'CREATE_HISTORY' && r.targetId === op.targetId
        );
        if (currentCreateIdx !== -1) {
          result.splice(currentCreateIdx, 1);
        }
      } else {
        const alreadyQueuedDelete = result.some(
          (r) => r.type === 'DELETE_HISTORY' && r.targetId === op.targetId
        );
        if (!alreadyQueuedDelete) {
          result.push({ ...op });
        }
      }
    }
  }

  return result;
}

export function detectParcelSyncConflict(
  localParcel: ParcelRecord,
  remoteParcel: ParcelRecord
): import('../types/domain.ts').SyncConflictInfo | null {
  const localRev = Number(localParcel.clientRevision ?? 0);
  const remoteRev = Number(remoteParcel.clientRevision ?? 0);
  const localTs = localParcel.updatedAtIso ?? new Date().toISOString();
  const remoteTs = remoteParcel.updatedAtIso ?? new Date().toISOString();

  const geometryDiffers =
    localParcel.vertices.length !== remoteParcel.vertices.length ||
    Math.abs(localParcel.spatial.totalAreaM2 - remoteParcel.spatial.totalAreaM2) > 0.5 ||
    localParcel.label !== remoteParcel.label;

  if (!geometryDiffers) return null;

  // Conflict occurs when remote has advanced independently (remoteRev >= localRev or newer remote timestamp)
  // while local also carries unmerged edits
  if (remoteRev >= localRev || remoteTs > localTs) {
    return {
      parcelId: localParcel.id,
      parcelLabel: localParcel.label,
      localRevision: localRev,
      remoteRevision: remoteRev,
      localUpdatedAtIso: localTs,
      remoteUpdatedAtIso: remoteTs,
      localParcel,
      remoteParcel,
    };
  }
  return null;
}

export function mergeParcelsWithOffline(
  baseParcels: ParcelRecord[],
  offlineParcels: ParcelRecord[],
  deletedParcelIds: string[] = [],
  options?: { allowEmpty?: boolean }
): ParcelRecord[] {
  const deletedSet = new Set(deletedParcelIds);
  const byId = new Map<string, ParcelRecord>();
  for (const p of offlineParcels) {
    if (!deletedSet.has(p.id)) {
      byId.set(p.id, p);
    }
  }
  const merged: ParcelRecord[] = [];
  const seen = new Set<string>();

  // Offline-created custom parcels first so newly created parcels appear at top of selector
  for (const p of offlineParcels) {
    if (deletedSet.has(p.id)) continue;
    if (!baseParcels.some((b) => b.id === p.id)) {
      merged.push(p);
      seen.add(p.id);
    }
  }

  for (const b of baseParcels) {
    if (deletedSet.has(b.id) || seen.has(b.id)) continue;
    const localCandidate = byId.get(b.id);
    if (localCandidate) {
      const localRev = Number(localCandidate.clientRevision ?? 0);
      const baseRev = Number(b.clientRevision ?? 0);
      // FS2-023: Never silently overwrite unsynced field GPS edits (`dirtyOffline`) or newer revisions
      if (localCandidate.dirtyOffline || localRev >= baseRev) {
        merged.push(localCandidate);
      } else {
        merged.push(b);
      }
    } else {
      merged.push(b);
    }
    seen.add(b.id);
  }

  // Safety invariant unless user explicitly requested a clean empty portfolio (FS2-025)
  if (!options?.allowEmpty && merged.length === 0 && baseParcels.length > 0) {
    return [baseParcels[0]];
  }

  return merged;
}

export function mergeHistoryWithOffline(params: {
  remoteItems: UserHistoryRecord[];
  localItems: UserHistoryRecord[];
  outbox: OfflineSyncOperation[];
  activeUid?: string | null;
}): AnnotatedHistoryRecord[] {
  const { remoteItems, localItems, outbox, activeUid } = params;
  const pendingIds = new Set(
    outbox
      .filter((op) => op.type !== 'SAVE_PARCEL' && op.type !== 'DELETE_PARCEL')
      .map((op) => op.targetId)
  );
  const deletedPendingIds = new Set(
    outbox.filter((op) => op.type === 'DELETE_HISTORY').map((op) => op.targetId)
  );
  const archivedPendingIds = new Set(
    outbox.filter((op) => op.type === 'ARCHIVE_HISTORY').map((op) => op.targetId)
  );

  const mergedMap = new Map<string, AnnotatedHistoryRecord>();

  for (const r of remoteItems) {
    if (deletedPendingIds.has(r.id)) continue;
    mergedMap.set(r.id, {
      ...r,
      status: archivedPendingIds.has(r.id) ? 'ARCHIVED' : r.status,
      syncStatus: pendingIds.has(r.id) ? 'PENDING' : 'SYNCED',
    });
  }

  for (const l of localItems) {
    if (deletedPendingIds.has(l.id)) continue;
    const belongsToActiveSession =
      !activeUid || l.uid === activeUid || l.uid === OFFLINE_LOCAL_UID;
    if (!belongsToActiveSession) continue;

    if (!mergedMap.has(l.id)) {
      const isPending = pendingIds.has(l.id) || !activeUid || l.uid === OFFLINE_LOCAL_UID;
      mergedMap.set(l.id, {
        ...l,
        uid: activeUid || l.uid,
        status: archivedPendingIds.has(l.id) ? 'ARCHIVED' : l.status,
        syncStatus: isPending ? 'PENDING' : 'SYNCED',
      });
    }
  }

  return Array.from(mergedMap.values()).sort((a, b) =>
    b.createdAtIso.localeCompare(a.createdAtIso)
  );
}

export function isTransientConnectivityError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  return (
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('load failed') ||
    msg.includes('aborted') ||
    msg.includes('timeout')
  );
}

function readLocalStorageJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalStorageJson<T>(key: string, value: T): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

/**
 * In-memory adapter used both for deterministic unit tests and as an ultimate fallback
 * if both IndexedDB and localStorage are restricted in a sandboxed iframe.
 */
export function createMemoryOfflineStorageAdapter(): OfflineStorageAdapter {
  const parcelsMap = new Map<string, ParcelRecord>();
  const deletedParcelIdsSet = new Set<string>();
  const historyMap = new Map<string, UserHistoryRecord>();
  let outboxList: OfflineSyncOperation[] = [];

  return {
    getBackendType: () => 'memory',
    async loadParcels() {
      return Array.from(parcelsMap.values());
    },
    async saveParcel(parcel) {
      deletedParcelIdsSet.delete(parcel.id);
      parcelsMap.set(parcel.id, structuredClone(parcel));
    },
    async deleteParcel(parcelId) {
      parcelsMap.delete(parcelId);
      deletedParcelIdsSet.add(parcelId);
    },
    async loadDeletedParcelIds() {
      return Array.from(deletedParcelIdsSet);
    },
    async loadHistory() {
      return Array.from(historyMap.values());
    },
    async saveHistoryItem(item) {
      historyMap.set(item.id, structuredClone(item));
    },
    async deleteHistoryItem(entryId) {
      historyMap.delete(entryId);
    },
    async loadOutbox() {
      return structuredClone(outboxList);
    },
    async saveOutbox(ops) {
      outboxList = structuredClone(ops);
    },
  };
}

let sharedOfflineIdbPromise: Promise<IDBDatabase | null> | null = null;

export function resetSingletonOfflineDb(): void {
  sharedOfflineIdbPromise = null;
}

/**
 * Module-level IndexedDB singleton (`FS3-012`) with automatic reconnect on `onclose` / `onversionchange`.
 */
export function getSingletonOfflineDb(): Promise<IDBDatabase | null> {
  if (isParishKioskVolatileSession() || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (sharedOfflineIdbPromise) {
    return sharedOfflineIdbPromise;
  }

  sharedOfflineIdbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PARCELS)) {
          db.createObjectStore(STORE_PARCELS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_HISTORY)) {
          db.createObjectStore(STORE_HISTORY, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'opId' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          sharedOfflineIdbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors during schema upgrade
          }
          sharedOfflineIdbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        sharedOfflineIdbPromise = null;
        resolve(null);
      };
    } catch {
      sharedOfflineIdbPromise = null;
      resolve(null);
    }
  });

  return sharedOfflineIdbPromise;
}

/**
 * Browser storage adapter using native IndexedDB ('faixasegura_offline_v1') as primary
 * high-capacity database with write-through localStorage fallback for restricted contexts.
 * FS3-019: In Parish Kiosk mode (`?mode=junta`), returns volatile RAM storage (`memory`) with zero disk writes.
 * FS3-012: Shares a single module-level IndexedDB connection with automatic reconnect.
 */
export function createBrowserOfflineStorageAdapter(): OfflineStorageAdapter {
  if (isParishKioskVolatileSession()) {
    return createMemoryOfflineStorageAdapter();
  }
  let activeBackend: 'indexeddb' | 'localstorage' | 'memory' =
    typeof indexedDB !== 'undefined'
      ? 'indexeddb'
      : typeof localStorage !== 'undefined'
        ? 'localstorage'
        : 'memory';

  const memFallback = createMemoryOfflineStorageAdapter();

  async function getDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      activeBackend = typeof localStorage !== 'undefined' ? 'localstorage' : 'memory';
      return null;
    }
    const db = await getSingletonOfflineDb();
    activeBackend = db ? 'indexeddb' : typeof localStorage !== 'undefined' ? 'localstorage' : 'memory';
    return db;
  }

  function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[] | null> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result as T[]) ?? []);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function idbPut<T>(db: IDBDatabase, storeName: string, value: T): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function idbDelete(db: IDBDatabase, storeName: string, key: string): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function idbReplaceAll<T>(db: IDBDatabase, storeName: string, items: T[]): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.clear();
        for (const item of items) {
          store.put(item);
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  return {
    getBackendType: () => activeBackend,

    async loadParcels() {
      const db = await getDb();
      if (db) {
        const rows = await idbGetAll<ParcelRecord>(db, STORE_PARCELS);
        if (rows && rows.length > 0) return rows;
      }
      const lsRows = readLocalStorageJson<ParcelRecord[]>(LS_KEY_PARCELS, []);
      if (lsRows.length > 0) return lsRows;
      return memFallback.loadParcels();
    },

    async saveParcel(parcel) {
      await memFallback.saveParcel(parcel);
      const deletedLs = readLocalStorageJson<string[]>(LS_KEY_DELETED_PARCELS, []);
      if (deletedLs.includes(parcel.id)) {
        writeLocalStorageJson(
          LS_KEY_DELETED_PARCELS,
          deletedLs.filter((id) => id !== parcel.id)
        );
      }
      const existingLs = readLocalStorageJson<ParcelRecord[]>(LS_KEY_PARCELS, []);
      const nextLs = [parcel, ...existingLs.filter((p) => p.id !== parcel.id)];
      writeLocalStorageJson(LS_KEY_PARCELS, nextLs);

      const db = await getDb();
      if (db) {
        await idbPut(db, STORE_PARCELS, parcel);
      }
    },

    async deleteParcel(parcelId) {
      await memFallback.deleteParcel?.(parcelId);
      const existingLs = readLocalStorageJson<ParcelRecord[]>(LS_KEY_PARCELS, []);
      writeLocalStorageJson(
        LS_KEY_PARCELS,
        existingLs.filter((p) => p.id !== parcelId)
      );
      const deletedLs = readLocalStorageJson<string[]>(LS_KEY_DELETED_PARCELS, []);
      if (!deletedLs.includes(parcelId)) {
        writeLocalStorageJson(LS_KEY_DELETED_PARCELS, [...deletedLs, parcelId]);
      }

      const db = await getDb();
      if (db) {
        await idbDelete(db, STORE_PARCELS, parcelId);
      }
    },

    async loadDeletedParcelIds() {
      const lsIds = readLocalStorageJson<string[]>(LS_KEY_DELETED_PARCELS, []);
      if (lsIds.length > 0) return lsIds;
      return (await memFallback.loadDeletedParcelIds?.()) ?? [];
    },

    async loadHistory() {
      const db = await getDb();
      if (db) {
        const rows = await idbGetAll<UserHistoryRecord>(db, STORE_HISTORY);
        if (rows && rows.length > 0) return rows;
      }
      const lsRows = readLocalStorageJson<UserHistoryRecord[]>(LS_KEY_HISTORY, []);
      if (lsRows.length > 0) return lsRows;
      return memFallback.loadHistory();
    },

    async saveHistoryItem(item) {
      await memFallback.saveHistoryItem(item);
      const existingLs = readLocalStorageJson<UserHistoryRecord[]>(LS_KEY_HISTORY, []);
      const nextLs = [item, ...existingLs.filter((h) => h.id !== item.id)];
      writeLocalStorageJson(LS_KEY_HISTORY, nextLs);

      const db = await getDb();
      if (db) {
        await idbPut(db, STORE_HISTORY, item);
      }
    },

    async deleteHistoryItem(entryId) {
      await memFallback.deleteHistoryItem(entryId);
      const existingLs = readLocalStorageJson<UserHistoryRecord[]>(LS_KEY_HISTORY, []);
      writeLocalStorageJson(
        LS_KEY_HISTORY,
        existingLs.filter((h) => h.id !== entryId)
      );

      const db = await getDb();
      if (db) {
        await idbDelete(db, STORE_HISTORY, entryId);
      }
    },

    async loadOutbox() {
      const db = await getDb();
      if (db) {
        const rows = await idbGetAll<OfflineSyncOperation>(db, STORE_OUTBOX);
        if (rows) {
          if (rows.length > 0) {
            return rows.sort((a, b) => a.createdAtMs - b.createdAtMs);
          }
          const lsRows = readLocalStorageJson<OfflineSyncOperation[]>(LS_KEY_OUTBOX, []);
          return lsRows.sort((a, b) => a.createdAtMs - b.createdAtMs);
        }
      }
      const lsRows = readLocalStorageJson<OfflineSyncOperation[]>(LS_KEY_OUTBOX, []);
      if (lsRows.length > 0) return lsRows.sort((a, b) => a.createdAtMs - b.createdAtMs);
      return memFallback.loadOutbox();
    },

    async saveOutbox(ops) {
      const coalesced = coalesceOutboxOperations(ops);
      await memFallback.saveOutbox(coalesced);
      writeLocalStorageJson(LS_KEY_OUTBOX, coalesced);

      const db = await getDb();
      if (db) {
        await idbReplaceAll(db, STORE_OUTBOX, coalesced);
      }
    },
  };
}

/**
 * Stateful Offline Sync Coordinator decoupling storage + outbox queue + automatic
 * reconnection draining to Firestore.
 */
export class OfflineSyncCoordinator {
  private storage: OfflineStorageAdapter;
  private transport: FirestoreSyncTransport;
  private isOnlineCheck: () => boolean;
  private inFlightFlush: Promise<SyncFlushResult> | null = null;
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(params: {
    storage: OfflineStorageAdapter;
    transport: FirestoreSyncTransport;
    isOnline?: () => boolean;
  }) {
    this.storage = params.storage;
    this.transport = params.transport;
    this.isOnlineCheck =
      params.isOnline ??
      (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
  }

  getStorageBackend(): 'indexeddb' | 'localstorage' | 'memory' {
    return this.storage.getBackendType();
  }

  async hydrateState(): Promise<{
    parcels: ParcelRecord[];
    deletedParcelIds: string[];
    history: UserHistoryRecord[];
    outbox: OfflineSyncOperation[];
  }> {
    const [parcels, deletedParcelIds, history, outbox] = await Promise.all([
      this.storage.loadParcels(),
      this.storage.loadDeletedParcelIds ? this.storage.loadDeletedParcelIds() : Promise.resolve([]),
      this.storage.loadHistory(),
      this.storage.loadOutbox(),
    ]);
    return { parcels, deletedParcelIds, history, outbox };
  }

  private enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn);
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async recordParcel(parcel: ParcelRecord, uid?: string | null): Promise<{
    outbox: OfflineSyncOperation[];
    syncResult: SyncFlushResult;
  }> {
    const versionedParcel: ParcelRecord = {
      ...parcel,
      clientRevision: Number(parcel.clientRevision ?? 0) + 1,
      updatedAtIso: parcel.updatedAtIso ?? new Date().toISOString(),
    };
    await this.enqueueMutation(async () => {
      await this.storage.saveParcel(versionedParcel);
      const currentOutbox = await this.storage.loadOutbox();
      const op: OfflineSyncOperation = {
        opId: `op-parcel-${versionedParcel.id}`,
        type: 'SAVE_PARCEL',
        targetId: versionedParcel.id,
        uid: uid || undefined,
        parcel: versionedParcel,
        createdAtMs: Date.now(),
        attempts: 0,
      };
      const nextOutbox = coalesceOutboxOperations([...currentOutbox, op]);
      await this.storage.saveOutbox(nextOutbox);
    });

    const syncResult = await this.flushOutbox(uid);
    const updatedOutbox = await this.storage.loadOutbox();
    return { outbox: updatedOutbox, syncResult };
  }

  async recordParcelDelete(parcelIdRaw: string, uid?: string | null): Promise<{
    outbox: OfflineSyncOperation[];
    syncResult: SyncFlushResult;
  }> {
    const parcelId = sanitizeOfflineId(parcelIdRaw, 'parcel');

    await this.enqueueMutation(async () => {
      await this.storage.deleteParcel?.(parcelId);
      const currentOutbox = await this.storage.loadOutbox();
      const op: OfflineSyncOperation = {
        opId: `op-parcel-delete-${parcelId}`,
        type: 'DELETE_PARCEL',
        targetId: parcelId,
        uid: uid || undefined,
        createdAtMs: Date.now(),
        attempts: 0,
      };
      const nextOutbox = coalesceOutboxOperations([...currentOutbox, op]);
      await this.storage.saveOutbox(nextOutbox);
    });

    const syncResult = await this.flushOutbox(uid);
    const updatedOutbox = await this.storage.loadOutbox();
    return { outbox: updatedOutbox, syncResult };
  }

  async recordHistoryCreation(
    entry: UserHistoryRecord,
    uid?: string | null
  ): Promise<{
    entry: UserHistoryRecord;
    outbox: OfflineSyncOperation[];
    syncResult: SyncFlushResult;
  }> {
    const normalized: UserHistoryRecord = {
      ...entry,
      uid: uid ? sanitizeOfflineId(uid, 'usr') : entry.uid,
    };

    await this.enqueueMutation(async () => {
      await this.storage.saveHistoryItem(normalized);
      const currentOutbox = await this.storage.loadOutbox();
      const op: OfflineSyncOperation = {
        opId: `op-hist-create-${normalized.id}`,
        type: 'CREATE_HISTORY',
        targetId: normalized.id,
        uid: uid || undefined,
        historyEntry: normalized,
        createdAtMs: Date.now(),
        attempts: 0,
      };
      const nextOutbox = coalesceOutboxOperations([...currentOutbox, op]);
      await this.storage.saveOutbox(nextOutbox);
    });

    const syncResult = await this.flushOutbox(uid);
    const updatedOutbox = await this.storage.loadOutbox();
    return { entry: normalized, outbox: updatedOutbox, syncResult };
  }

  async recordHistoryArchive(
    entryIdRaw: string,
    uid?: string | null
  ): Promise<{
    outbox: OfflineSyncOperation[];
    syncResult: SyncFlushResult;
  }> {
    const entryId = sanitizeOfflineId(entryIdRaw, 'hist');

    await this.enqueueMutation(async () => {
      const localHistory = await this.storage.loadHistory();
      const match = localHistory.find((h) => h.id === entryId);
      if (match) {
        await this.storage.saveHistoryItem({ ...match, status: 'ARCHIVED' });
      }

      const currentOutbox = await this.storage.loadOutbox();
      const op: OfflineSyncOperation = {
        opId: `op-hist-archive-${entryId}`,
        type: 'ARCHIVE_HISTORY',
        targetId: entryId,
        uid: uid || undefined,
        createdAtMs: Date.now(),
        attempts: 0,
      };
      const nextOutbox = coalesceOutboxOperations([...currentOutbox, op]);
      await this.storage.saveOutbox(nextOutbox);
    });

    const syncResult = await this.flushOutbox(uid);
    const updatedOutbox = await this.storage.loadOutbox();
    return { outbox: updatedOutbox, syncResult };
  }

  async recordHistoryDelete(
    entryIdRaw: string,
    uid?: string | null
  ): Promise<{
    outbox: OfflineSyncOperation[];
    syncResult: SyncFlushResult;
  }> {
    const entryId = sanitizeOfflineId(entryIdRaw, 'hist');

    await this.enqueueMutation(async () => {
      await this.storage.deleteHistoryItem(entryId);
      const currentOutbox = await this.storage.loadOutbox();
      const op: OfflineSyncOperation = {
        opId: `op-hist-delete-${entryId}`,
        type: 'DELETE_HISTORY',
        targetId: entryId,
        uid: uid || undefined,
        createdAtMs: Date.now(),
        attempts: 0,
      };
      const nextOutbox = coalesceOutboxOperations([...currentOutbox, op]);
      await this.storage.saveOutbox(nextOutbox);
    });

    const syncResult = await this.flushOutbox(uid);
    const updatedOutbox = await this.storage.loadOutbox();
    return { outbox: updatedOutbox, syncResult };
  }

  async cacheRemoteHistorySnapshot(items: UserHistoryRecord[]): Promise<void> {
    const outbox = await this.storage.loadOutbox();
    const pendingTargetIds = new Set(outbox.map((op) => op.targetId));

    for (const item of items) {
      if (pendingTargetIds.has(item.id)) continue;
      await this.storage.saveHistoryItem(item);
    }
  }

  async flushOutbox(activeUid?: string | null): Promise<SyncFlushResult> {
    const run = () => this.executeFlush(activeUid);
    const next = this.inFlightFlush ? this.inFlightFlush.then(run, run) : run();
    this.inFlightFlush = next;
    return next.finally(() => {
      if (this.inFlightFlush === next) {
        this.inFlightFlush = null;
      }
    });
  }

  private async executeFlush(activeUid?: string | null): Promise<SyncFlushResult> {
    let queue = coalesceOutboxOperations(await this.storage.loadOutbox());

    if (!this.isOnlineCheck()) {
      await this.storage.saveOutbox(queue);
      return {
        syncedCount: 0,
        backendSyncedCount: 0,
        remainingCount: queue.length,
        offlineSkipped: true,
        awaitingAuthCount: activeUid ? 0 : queue.length,
      };
    }

    let syncedCount = 0;
    let backendSyncedCount = 0;
    let awaitingAuthCount = 0;
    let errorMessage: string | undefined;
    const remaining: OfflineSyncOperation[] = [];

    for (let i = 0; i < queue.length; i++) {
      const op = { ...queue[i] };
      const effectiveUid = activeUid || (op.uid && op.uid !== OFFLINE_LOCAL_UID ? op.uid : null);

      try {
        if (op.type === 'SAVE_PARCEL' && op.parcel) {
          let confirmedHttp200OrCloud = false;
          if (!op.backendSynced && this.transport.syncParcelToBackend) {
            try {
              await this.transport.syncParcelToBackend(op.parcel);
              op.backendSynced = true;
              confirmedHttp200OrCloud = true;
              backendSyncedCount += 1;
            } catch {
              // Non-fatal if Express in-memory endpoint is unreachable while Firestore is up
            }
          } else if (op.backendSynced) {
            confirmedHttp200OrCloud = true;
          }

          if (!effectiveUid) {
            if (confirmedHttp200OrCloud) {
              await this.storage.saveParcel({ ...op.parcel, dirtyOffline: false });
            }
            awaitingAuthCount += 1;
            remaining.push(op);
            continue;
          }

          await this.transport.saveParcel(effectiveUid, op.parcel);
          await this.storage.saveParcel({ ...op.parcel, dirtyOffline: false });
          syncedCount += 1;
          continue;
        }

        if (op.type === 'DELETE_PARCEL') {
          if (!op.backendSynced && this.transport.deleteParcelFromBackend) {
            try {
              await this.transport.deleteParcelFromBackend(op.targetId);
              op.backendSynced = true;
              backendSyncedCount += 1;
            } catch {
              // Non-fatal if Express in-memory endpoint is unreachable
            }
          }

          if (!effectiveUid) {
            awaitingAuthCount += 1;
            remaining.push(op);
            continue;
          }

          if (this.transport.deleteParcel) {
            await this.transport.deleteParcel(effectiveUid, op.targetId);
          }
          syncedCount += 1;
          continue;
        }

        if (!effectiveUid) {
          awaitingAuthCount += 1;
          remaining.push(op);
          continue;
        }

        if (op.type === 'CREATE_HISTORY' && op.historyEntry) {
          const adoptedEntry: UserHistoryRecord = {
            ...op.historyEntry,
            uid: sanitizeOfflineId(effectiveUid, 'usr'),
          };
          await this.transport.createHistory(effectiveUid, adoptedEntry);
          await this.storage.saveHistoryItem(adoptedEntry);
          syncedCount += 1;
          continue;
        }

        if (op.type === 'ARCHIVE_HISTORY') {
          await this.transport.archiveHistory(effectiveUid, op.targetId);
          syncedCount += 1;
          continue;
        }

        if (op.type === 'DELETE_HISTORY') {
          await this.transport.deleteHistory(effectiveUid, op.targetId);
          syncedCount += 1;
          continue;
        }
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        op.attempts += 1;
        op.lastError = errText.slice(0, 240);
        remaining.push(op);

        if (isTransientConnectivityError(err) || !this.isOnlineCheck()) {
          // Connection dropped mid-sync: preserve remaining FIFO order untouched
          for (let j = i + 1; j < queue.length; j++) {
            remaining.push(queue[j]);
          }
          break;
        }

        errorMessage = 'Alguns registos aguardam nova tentativa de sincronização.';
      }
    }

    await this.storage.saveOutbox(remaining);

    return {
      syncedCount,
      backendSyncedCount,
      remainingCount: remaining.length,
      offlineSkipped: false,
      awaitingAuthCount,
      lastSyncedAtIso:
        syncedCount > 0 || backendSyncedCount > 0 ? new Date().toISOString() : undefined,
      errorMessage,
    };
  }
}

/**
 * Atomically stages a parcel mutation (`dirtyOffline: true`) into both the local parcel store
 * and the `pendingMutations` outbox queue (`FS2-023`), preventing any remote hydration from
 * overwriting offline field vertices until HTTP 200 / Cloud commit confirmation.
 */
export async function stageTransactionalParcelMutation(
  storage: OfflineStorageAdapter,
  parcel: ParcelRecord,
  uid?: string | null,
  nowMs: number = Date.now()
): Promise<{
  stagedParcel: ParcelRecord;
  pendingMutations: OfflineSyncOperation[];
}> {
  const stagedParcel: ParcelRecord = {
    ...parcel,
    dirtyOffline: true,
    clientRevision: Math.max(1, Number(parcel.clientRevision ?? 1)),
    updatedAtIso: parcel.updatedAtIso ?? new Date(nowMs).toISOString(),
  };
  await storage.saveParcel(stagedParcel);
  const currentOutbox = await storage.loadOutbox();
  const op: OfflineSyncOperation = {
    opId: `op-parcel-save-${stagedParcel.id}-${nowMs}`,
    type: 'SAVE_PARCEL',
    targetId: stagedParcel.id,
    uid: uid || stagedParcel.ownerUid || undefined,
    parcel: stagedParcel,
    backendSynced: false,
    createdAtMs: nowMs,
    attempts: 0,
  };
  const pendingMutations = coalesceOutboxOperations([...currentOutbox, op]);
  await storage.saveOutbox(pendingMutations);
  return { stagedParcel, pendingMutations };
}

export async function loadPendingMutations(
  storage: OfflineStorageAdapter
): Promise<OfflineSyncOperation[]> {
  return storage.loadOutbox();
}
