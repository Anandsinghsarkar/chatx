/**
 * Phone/Device persistent local media storage for ChatX.
 * Saves chat and status images in IndexedDB AND mirrors them to Android's native
 * internal storage (`filesDir/chatx_media` + `Pictures/ChatX`) when running in the Android APK
 * so images stay available locally even offline or after 24h cloud object deletion.
 */

const DB_NAME = 'chatx_local_media_v1';
const STORE_NAME = 'images';
let persistRequested = false;
const objectUrlByMediaId = new Map();

function getNativeBridge() {
  return typeof window !== 'undefined' ? window.ChatXNative || null : null;
}

function requestPersistentStorageOnce() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    // ignore
  }
}

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  requestPersistentStorageOnce();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'mediaId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      resolve('');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
    };
    reader.onerror = () => reject(reader.error || new Error('Base64 conversion failed'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, mimeType = 'image/jpeg') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'image/jpeg' });
}

export async function saveLocalMedia(mediaId, blob, meta = {}) {
  if (!mediaId || !blob) return false;
  const filename = meta.filename || 'image.jpg';
  const mimeType = blob.type || meta.mimeType || 'image/jpeg';

  const native = getNativeBridge();
  if (native?.saveInternalMedia && !meta.skipNative) {
    try {
      const b64 = await blobToBase64(blob);
      if (b64) {
        native.saveInternalMedia(mediaId, filename, mimeType, b64, meta.saveToGallery !== false);
      }
    } catch {
      // ignore native mirror failure and still store in IndexedDB
    }
  }

  const db = await openDb();
  if (!db) return Boolean(native?.saveInternalMedia);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      mediaId,
      blob,
      filename,
      mimeType,
      sizeBytes: blob.size || 0,
      savedAt: Date.now(),
    });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalMediaRecord(mediaId) {
  if (!mediaId) return null;
  const db = await openDb();
  let rec = null;
  if (db) {
    rec = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(mediaId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  if (rec?.blob) return rec;

  const native = getNativeBridge();
  if (native?.loadInternalMedia) {
    try {
      const raw = native.loadInternalMedia(mediaId);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.base64) {
          const blob = base64ToBlob(parsed.base64, parsed.mimeType || 'image/jpeg');
          const restored = {
            mediaId,
            blob,
            filename: parsed.filename || 'image.jpg',
            mimeType: parsed.mimeType || 'image/jpeg',
            sizeBytes: Number(parsed.sizeBytes || blob.size || 0),
            savedAt: Number(parsed.savedAt || Date.now()),
          };
          if (db) {
            await saveLocalMedia(mediaId, blob, {
              filename: restored.filename,
              mimeType: restored.mimeType,
              skipNative: true,
            }).catch(() => {});
          }
          return restored;
        }
      }
    } catch {
      // ignore native load errors
    }
  }
  return null;
}

export async function getCachedMediaObjectUrl(mediaId) {
  if (!mediaId || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
  if (objectUrlByMediaId.has(mediaId)) {
    return objectUrlByMediaId.get(mediaId);
  }
  const rec = await getLocalMediaRecord(mediaId).catch(() => null);
  if (!rec?.blob) return '';
  const url = URL.createObjectURL(rec.blob);
  objectUrlByMediaId.set(mediaId, url);
  return url;
}

export async function deleteLocalMedia(mediaId) {
  const existingUrl = objectUrlByMediaId.get(mediaId);
  if (existingUrl && typeof URL !== 'undefined') {
    try {
      URL.revokeObjectURL(existingUrl);
    } catch {
      // ignore
    }
    objectUrlByMediaId.delete(mediaId);
  }
  try {
    getNativeBridge()?.deleteInternalMedia?.(mediaId);
  } catch {
    // ignore
  }
  const db = await openDb();
  if (!db) return true;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(mediaId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalCacheStats() {
  const db = await openDb();
  let stats = { count: 0, totalBytes: 0 };
  if (db) {
    stats = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        const totalBytes = items.reduce((acc, it) => acc + Number(it.sizeBytes || 0), 0);
        resolve({ count: items.length, totalBytes });
      };
      req.onerror = () => reject(req.error);
    }).catch(() => ({ count: 0, totalBytes: 0 }));
  }
  const native = getNativeBridge();
  if (native?.getInternalMediaStats) {
    try {
      const nStats = JSON.parse(native.getInternalMediaStats() || '{}');
      if (Number(nStats.count || 0) > stats.count) {
        return {
          count: Number(nStats.count || 0),
          totalBytes: Number(nStats.totalBytes || 0),
        };
      }
    } catch {
      // ignore
    }
  }
  return stats;
}

export async function clearAllLocalMedia() {
  for (const url of objectUrlByMediaId.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  objectUrlByMediaId.clear();
  try {
    getNativeBridge()?.clearAllInternalMedia?.();
  } catch {
    // ignore
  }
  const db = await openDb();
  if (!db) return true;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

const pendingMediaDownloads = new Map();

/**
 * Automatically downloads and caches an image/status object to local/internal phone storage,
 * deduplicating concurrent downloads for the same mediaId.
 */
export async function ensureLocalMediaCached(mediaId, downloadUrl, meta = {}) {
  if (!mediaId) return null;
  const existing = await getLocalMediaRecord(mediaId).catch(() => null);
  if (existing?.blob) return existing;
  if (!downloadUrl || typeof fetch === 'undefined') return null;

  if (pendingMediaDownloads.has(mediaId)) {
    return pendingMediaDownloads.get(mediaId);
  }

  const promise = (async () => {
    try {
      const res = await fetch(downloadUrl);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob || blob.size === 0) return null;
      await saveLocalMedia(mediaId, blob, {
        filename: meta.filename || 'image.jpg',
        mimeType: meta.mimeType || blob.type,
        saveToGallery: meta.saveToGallery !== false,
      });
      return await getLocalMediaRecord(mediaId);
    } catch {
      return null;
    } finally {
      pendingMediaDownloads.delete(mediaId);
    }
  })();

  pendingMediaDownloads.set(mediaId, promise);
  return promise;
}
