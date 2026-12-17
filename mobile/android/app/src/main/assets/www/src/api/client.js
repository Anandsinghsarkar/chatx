import { authClient } from './firebase-client.js';
import { absolutizeMediaUrls, resolveApiUrl } from './server-url.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest(path, options = {}, { auth = true, retryOnExpire = true } = {}) {
  const headers = new Headers(options.headers || {});
  if (auth) {
    const token = await authClient.getValidIdToken(false);
    if (!token) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in to continue.');
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.json !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  const timeoutMs = Number(options.timeoutMs ?? 15000);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = null;
  if (controller && timeoutMs > 0 && !options.signal) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  let res;
  try {
    res = await fetch(resolveApiUrl(path), {
      ...options,
      signal: options.signal || controller?.signal,
      headers,
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError(408, 'REQUEST_TIMEOUT', 'Server took too long to respond.');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (res.status === 401 && auth && retryOnExpire) {
    try {
      const fresh = await authClient.refreshIdToken();
      if (fresh) {
        return apiRequest(path, options, { auth, retryOnExpire: false });
      }
    } catch {
      window.dispatchEvent(new CustomEvent('chatx:session-expired'));
    }
  }

  const ct = res.headers.get('content-type') || '';
  if (!res.ok) {
    let errData = {};
    if (ct.includes('application/json')) {
      errData = await res.json().catch(() => ({}));
    }
    const errObj = errData?.error || {};
    throw new ApiError(res.status, errObj.code || 'HTTP_ERROR', errObj.message || `Request failed (${res.status})`, errObj.details);
  }

  if (ct.includes('application/json')) {
    return absolutizeMediaUrls(await res.json());
  }
  return res;
}

const EXT_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};
const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function sanitizeImageFilename(name, mimeType) {
  const expectedExt = MIME_TO_EXT[(mimeType || '').toLowerCase()] || 'jpg';
  const base = String(name || 'photo').trim().replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '_');
  const safeBase = base || 'photo';
  return `${safeBase.slice(0, 64)}.${expectedExt}`;
}

async function compressImageWithCanvas(file, targetMaxBytes = 3.5 * 1024 * 1024, maxDim = 1920) {
  if (typeof document === 'undefined') return null;
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unsupported or corrupted image format.'));
      el.src = imgUrl;
    });
    const natW = img.naturalWidth || img.width || 1;
    const natH = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);

    const outMime = (file.type || '').toLowerCase() === 'image/png' && file.size <= targetMaxBytes ? 'image/png' : 'image/jpeg';
    for (const quality of [0.88, 0.74, 0.6]) {
      const blob = await new Promise((res) => canvas.toBlob(res, outMime, quality));
      if (blob && blob.size > 0 && (blob.size <= targetMaxBytes || quality === 0.6)) {
        const outName = sanitizeImageFilename(file.name, outMime);
        return typeof File !== 'undefined' ? new File([blob], outName, { type: outMime }) : blob;
      }
    }
    return null;
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

export async function prepareImageForUpload(file) {
  if (!file) throw new Error('Please select an image file.');
  if (file.size <= 0) throw new Error('Selected image file is empty.');

  let mime = (file.type || '').toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  const rawName = String(file.name || '');
  const ext = rawName.includes('.') ? rawName.split('.').pop()?.toLowerCase() || '' : '';

  const blockedExts = new Set(['pdf', 'mp4', 'mov', 'zip', 'rar', 'mp3', 'wav', 'apk', 'exe', 'txt', 'json']);
  if ((mime && !mime.startsWith('image/')) || (!mime && blockedExts.has(ext))) {
    throw new Error('Only JPG, JPEG, PNG, and WEBP image files are allowed.');
  }

  const effectiveMime = ALLOWED_MIMES.has(mime) ? mime : EXT_TO_MIME[ext] || '';
  const needsTranscode = !effectiveMime || file.size > 3.5 * 1024 * 1024;
  if (needsTranscode) {
    const converted = await compressImageWithCanvas(file).catch(() => null);
    if (converted && converted.size <= MAX_IMAGE_BYTES) {
      return converted;
    }
  }

  // Android content:// URIs often omit file extensions even for valid JPEG/PNG/WEBP files
  if (effectiveMime && !['jpg', 'jpeg', 'png', 'webp'].includes(ext) && typeof File !== 'undefined') {
    return new File([file], sanitizeImageFilename(rawName, effectiveMime), { type: effectiveMime });
  }
  return file;
}

export function validateClientImageFile(file) {
  if (!file) throw new Error('Please select an image file.');
  const mime = (file.type || '').toLowerCase();
  const ext = (file.name || '').split('.').pop()?.toLowerCase() || '';
  const validExt = ['jpg', 'jpeg', 'png', 'webp'].includes(ext);

  if ((mime && !ALLOWED_MIMES.has(mime)) || (!mime && !validExt)) {
    throw new Error('Only JPG, JPEG, PNG, and WEBP image files are allowed.');
  }
  if (!validExt) {
    throw new Error('Unsupported file extension. Allowed: .jpg, .jpeg, .png, .webp');
  }
  if (file.size <= 0) {
    throw new Error('Selected image file is empty.');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image exceeds the 5 MB maximum upload limit.');
  }
}

export async function uploadImageFile(file, { purpose = 'chat_image', conversationId = null }) {
  const prepared = await prepareImageForUpload(file);
  validateClientImageFile(prepared);
  const form = new FormData();
  form.append('file', prepared, prepared.name || 'image.jpg');
  form.append('purpose', purpose);
  if (conversationId) form.append('conversationId', conversationId);

  const uploaded = await apiRequest('/api/media/upload', {
    method: 'POST',
    body: form,
    timeoutMs: 60000,
  });
  return { ...uploaded, preparedFile: prepared };
}
