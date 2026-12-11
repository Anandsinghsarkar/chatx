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
  validateClientImageFile(file);
  const form = new FormData();
  form.append('file', file, file.name || 'image.jpg');
  form.append('purpose', purpose);
  if (conversationId) form.append('conversationId', conversationId);

  return apiRequest('/api/media/upload', {
    method: 'POST',
    body: form,
  });
}
