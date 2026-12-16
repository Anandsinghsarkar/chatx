/**
 * Resolves the ChatX backend Server URL cleanly across Web PWA, Android WebView/Capacitor,
 * and Desktop Electron environments.
 */

const SERVER_URL_STORAGE_KEY = 'chatx_server_url_v1';

export function isPackagedAppShell() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.Capacitor ||
      window.ChatXNative ||
      window.chatxDesktop?.packaged ||
      location.protocol === 'file:' ||
      location.protocol === 'chatx:' ||
      location.hostname === 'appassets.androidplatform.net' ||
      location.protocol === 'capacitor:',
  );
}

export function normalizeServerUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    return `https://${s}`;
  }
  return s;
}

const LEGACY_LOCAL_URLS = new Set([
  'http://10.0.2.2:8787',
  'http://127.0.0.1:8787',
  'https://chatx-kohl.vercel.app',
]);

export function getServerBaseUrl() {
  try {
    const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY);
    if (saved) {
      const cleaned = saved.replace(/\/+$/, '');
      if (typeof window !== 'undefined' && window.ChatXNative && LEGACY_LOCAL_URLS.has(cleaned)) {
        localStorage.removeItem(SERVER_URL_STORAGE_KEY);
      } else {
        return cleaned;
      }
    }
  } catch {
    // ignore storage errors
  }

  if (typeof window !== 'undefined') {
    const nativeUrl = window.ChatXNative?.getServerUrl?.();
    if (nativeUrl) return String(nativeUrl).trim().replace(/\/+$/, '');
    if (window.chatxDesktop?.defaultServerUrl) {
      return String(window.chatxDesktop.defaultServerUrl).trim().replace(/\/+$/, '');
    }
    if (window.CHATX_DEFAULT_SERVER_URL) {
      return String(window.CHATX_DEFAULT_SERVER_URL).trim().replace(/\/+$/, '');
    }
    if (window.ChatXNative) {
      return 'https://chatx-api.cyberkingapi.workers.dev';
    }
    if (isPackagedAppShell()) {
      return 'https://chatx-api.cyberkingapi.workers.dev';
    }
  }
  return '';
}

export function setServerBaseUrl(rawUrl) {
  const cleaned = normalizeServerUrl(rawUrl);
  try {
    if (cleaned) localStorage.setItem(SERVER_URL_STORAGE_KEY, cleaned);
    else localStorage.removeItem(SERVER_URL_STORAGE_KEY);
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined' && window.ChatXNative?.setServerUrl) {
    window.ChatXNative.setServerUrl(cleaned);
  }
  return cleaned;
}

export function resolveApiUrl(pathOrUrl) {
  if (!pathOrUrl || typeof pathOrUrl !== 'string') return pathOrUrl;
  if (/^https?:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith('blob:') || pathOrUrl.startsWith('data:')) {
    return pathOrUrl;
  }
  const base = getServerBaseUrl();
  if (!base) return pathOrUrl;
  return `${base}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

/**
 * Recursively resolves relative `/api/...` media/avatar URLs inside API & WebSocket payloads
 * so packaged Android / Electron WebViews load images directly from the configured server.
 */
export function absolutizeMediaUrls(value) {
  const base = getServerBaseUrl();
  if (!base || !value || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      absolutizeMediaUrls(value[i]);
    }
    return value;
  }

  for (const key of Object.keys(value)) {
    const v = value[key];
    if (
      typeof v === 'string' &&
      (key === 'downloadUrl' || key === 'imageUrl' || key === 'avatarUrl') &&
      v.startsWith('/api/')
    ) {
      value[key] = `${base}${v}`;
    } else if (v && typeof v === 'object') {
      absolutizeMediaUrls(v);
    }
  }
  return value;
}
