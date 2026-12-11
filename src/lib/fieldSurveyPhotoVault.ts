import type { LatLon } from '../types/domain.ts';
import { wgs84ToPtTm06 } from './spatialEngine.ts';

export interface FieldSurveyPhotoRecord {
  id: string;
  parcelId: string;
  stoppingPointCode: string;
  elementLabelPt: string;
  capturedAtIso: string;
  coordinatesWgs84: LatLon;
  coordinatesPtTm06: { x: number; y: number };
  azimuthTrueNorthDeg: number;
  clinometerPitchDeg: number;
  clinometerSlopePct: number;
  elevationM: number | null;
  imageDataUrl: string;
  byteLength: number;
}

const PHOTO_VAULT_DB_NAME = 'faixasegura_field_survey_photos_v1';
const PHOTO_VAULT_DB_VERSION = 1;
const PHOTO_VAULT_STORE = 'field_survey_photos';
export const MAX_FIELD_PHOTOS_PER_PARCEL = 36;

const memoryVaultFallback = new Map<string, FieldSurveyPhotoRecord>();

function openPhotoVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(PHOTO_VAULT_DB_NAME, PHOTO_VAULT_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PHOTO_VAULT_STORE)) {
          const store = db.createObjectStore(PHOTO_VAULT_STORE, { keyPath: 'id' });
          store.createIndex('by_parcel', 'parcelId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveFieldSurveyPhoto(params: {
  geofenceAllowed: boolean;
  parcelId: string;
  stoppingPointCode: string;
  elementLabelPt: string;
  coordinatesWgs84: LatLon;
  azimuthTrueNorthDeg: number;
  clinometerPitchDeg: number;
  clinometerSlopePct: number;
  elevationM: number | null;
  imageDataUrl: string;
  capturedAtIso?: string;
}): Promise<{ ok: boolean; record?: FieldSurveyPhotoRecord; errorPt?: string }> {
  if (!params.geofenceAllowed) {
    return {
      ok: false,
      errorPt:
        'Captura fotográfica recusada: encontra-se fora do perímetro de privacidade do terreno (+35 m).',
    };
  }
  if (!params.imageDataUrl || !params.imageDataUrl.startsWith('data:image/')) {
    return {
      ok: false,
      errorPt: 'Fotograma inválido para registo local.',
    };
  }

  const pt3763 = wgs84ToPtTm06(params.coordinatesWgs84);
  const capturedAtIso = params.capturedAtIso ?? new Date().toISOString();
  const id = `fphoto-${params.parcelId}-${params.stoppingPointCode.toLowerCase()}-${Date.now().toString(36)}`;

  const record: FieldSurveyPhotoRecord = {
    id,
    parcelId: params.parcelId,
    stoppingPointCode: params.stoppingPointCode,
    elementLabelPt: params.elementLabelPt,
    capturedAtIso,
    coordinatesWgs84: {
      lat: Number(params.coordinatesWgs84.lat.toFixed(6)),
      lon: Number(params.coordinatesWgs84.lon.toFixed(6)),
    },
    coordinatesPtTm06: {
      x: Math.round(pt3763.x),
      y: Math.round(pt3763.y),
    },
    azimuthTrueNorthDeg: Math.round(params.azimuthTrueNorthDeg),
    clinometerPitchDeg: Number(params.clinometerPitchDeg.toFixed(1)),
    clinometerSlopePct: Number(params.clinometerSlopePct.toFixed(1)),
    elevationM:
      typeof params.elevationM === 'number' && Number.isFinite(params.elevationM)
        ? Number(params.elevationM.toFixed(1))
        : null,
    imageDataUrl: params.imageDataUrl,
    byteLength: Math.round((params.imageDataUrl.length * 3) / 4),
  };

  const existing = await listFieldSurveyPhotosForParcel(params.parcelId);
  if (existing.length >= MAX_FIELD_PHOTOS_PER_PARCEL) {
    const oldest = existing[existing.length - 1];
    if (oldest) {
      await deleteFieldSurveyPhoto(oldest.id);
    }
  }

  const db = await openPhotoVaultDb();
  if (!db) {
    memoryVaultFallback.set(record.id, record);
    return { ok: true, record };
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PHOTO_VAULT_STORE, 'readwrite');
      tx.objectStore(PHOTO_VAULT_STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve({ ok: true, record });
      };
      tx.onerror = () => {
        db.close();
        memoryVaultFallback.set(record.id, record);
        resolve({ ok: true, record });
      };
    } catch {
      db.close();
      memoryVaultFallback.set(record.id, record);
      resolve({ ok: true, record });
    }
  });
}

export async function listFieldSurveyPhotosForParcel(
  parcelId: string
): Promise<FieldSurveyPhotoRecord[]> {
  const db = await openPhotoVaultDb();
  if (!db) {
    return Array.from(memoryVaultFallback.values())
      .filter((r) => r.parcelId === parcelId)
      .sort((a, b) => b.capturedAtIso.localeCompare(a.capturedAtIso));
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PHOTO_VAULT_STORE, 'readonly');
      const idx = tx.objectStore(PHOTO_VAULT_STORE).index('by_parcel');
      const req = idx.getAll(parcelId);
      req.onsuccess = () => {
        db.close();
        const rows = (req.result as FieldSurveyPhotoRecord[]) ?? [];
        rows.sort((a, b) => b.capturedAtIso.localeCompare(a.capturedAtIso));
        resolve(rows);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function deleteFieldSurveyPhoto(photoId: string): Promise<void> {
  memoryVaultFallback.delete(photoId);
  const db = await openPhotoVaultDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PHOTO_VAULT_STORE, 'readwrite');
      tx.objectStore(PHOTO_VAULT_STORE).delete(photoId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export function clearMemoryPhotoVaultForTests(): void {
  memoryVaultFallback.clear();
}

/**
 * Renders either a live `<video>` camera frame or a crisp synthetic topographic reticle frame
 * onto an offscreen canvas (stripping raw personal camera EXIF metadata) with burned-in PT-TM06 survey telemetry.
 */
export function captureReticleStampedFieldFrame(params: {
  videoEl: HTMLVideoElement | null;
  stoppingPointCode: string;
  elementLabelPt: string;
  coordinatesWgs84: LatLon;
  azimuthTrueNorthDeg: number;
  clinometerPitchDeg: number;
  clinometerSlopePct: number;
  elevationM: number | null;
}): string {
  const canvas = document.createElement('canvas');
  const hasLiveVideo =
    params.videoEl &&
    params.videoEl.readyState >= 2 &&
    params.videoEl.videoWidth > 0 &&
    params.videoEl.videoHeight > 0;

  const maxDim = 960;
  let width = 800;
  let height = 600;

  if (hasLiveVideo && params.videoEl) {
    const scale = Math.min(
      1,
      maxDim / Math.max(params.videoEl.videoWidth, params.videoEl.videoHeight)
    );
    width = Math.max(320, Math.round(params.videoEl.videoWidth * scale));
    height = Math.max(240, Math.round(params.videoEl.videoHeight * scale));
  }

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  }

  if (hasLiveVideo && params.videoEl) {
    ctx.drawImage(params.videoEl, 0, 0, width, height);
  } else {
    // High-contrast synthetic topographic horizon frame when camera is unavailable / simulator mode
    const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
    skyGrad.addColorStop(0, '#0F172A');
    skyGrad.addColorStop(0.52, '#1E293B');
    skyGrad.addColorStop(0.53, '#143322');
    skyGrad.addColorStop(1, '#0B1D13');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle terrain contour lines
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.22)';
    ctx.lineWidth = 1.5;
    const horizonOffsetPx = Math.round((params.clinometerPitchDeg / 45) * (height * 0.28));
    const horizonY = Math.round(height * 0.5 + horizonOffsetPx);
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(width, horizonY);
    ctx.stroke();
  }

  // Draw crisp optical clinometer reticle in center
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 26, 0, Math.PI * 2);
  ctx.moveTo(cx - 46, cy);
  ctx.lineTo(cx - 12, cy);
  ctx.moveTo(cx + 12, cy);
  ctx.lineTo(cx + 46, cy);
  ctx.moveTo(cx, cy - 46);
  ctx.lineTo(cx, cy - 12);
  ctx.moveTo(cx, cy + 12);
  ctx.lineTo(cx, cy + 46);
  ctx.stroke();

  // Burned-in bottom technical telemetry bar (Zero EXIF leakage)
  const pt3763 = wgs84ToPtTm06(params.coordinatesWgs84);
  const barH = 64;
  ctx.fillStyle = 'rgba(11, 15, 23, 0.86)';
  ctx.fillRect(0, height - barH, width, barH);

  ctx.fillStyle = '#4ADE80';
  ctx.font = 'bold 15px monospace';
  ctx.fillText(
    `FAIXASEGURA CAMPO · ${params.stoppingPointCode} · ${params.elementLabelPt.slice(0, 38)}`,
    16,
    height - 38
  );

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '13px monospace';
  const elevText = params.elevationM !== null ? `Cota ${params.elevationM.toFixed(1)}m` : 'Cota n/d';
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  ctx.fillText(
    `PT-TM06 M:${Math.round(pt3763.x)} P:${Math.round(pt3763.y)} · Az ${Math.round(params.azimuthTrueNorthDeg)}° · Declive ${params.clinometerSlopePct.toFixed(1)}% (${params.clinometerPitchDeg.toFixed(1)}°) · ${elevText} · ${ts}`,
    16,
    height - 16
  );

  const webp = canvas.toDataURL('image/webp', 0.82);
  if (webp.startsWith('data:image/webp')) return webp;
  return canvas.toDataURL('image/jpeg', 0.84);
}
