/**
 * IndexedDB persistence for locally downloaded chat and status images.
 * Ensures downloaded copies remain viewable on the user's device even after
 * cloud storage automatically deletes objects 24 hours after upload.
 */

const DB_NAME = 'chatx_local_media_v1';
const STORE_NAME = 'images';

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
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

export async function saveLocalMedia(mediaId, blob, meta = {}) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      mediaId,
      blob,
      filename: meta.filename || 'image.jpg',
      mimeType: blob.type || meta.mimeType || 'image/jpeg',
      sizeBytes: blob.size || 0,
      savedAt: Date.now(),
    });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalMediaRecord(mediaId) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(mediaId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteLocalMedia(mediaId) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(mediaId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalCacheStats() {
  const db = await openDb();
  if (!db) return { count: 0, totalBytes: 0 };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const items = req.result || [];
      const totalBytes = items.reduce((acc, it) => acc + Number(it.sizeBytes || 0), 0);
      resolve({ count: items.length, totalBytes });
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearAllLocalMedia() {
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
 * Automatically downloads and caches an image/status object in IndexedDB if missing,
 * deduplicating concurrent downloads for the same mediaId.
 */
export async function ensureLocalMediaCached(mediaId, downloadUrl, meta = {}) {
  if (!mediaId || !downloadUrl || typeof fetch === 'undefined') return null;
  const existing = await getLocalMediaRecord(mediaId).catch(() => null);
  if (existing?.blob) return existing;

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
