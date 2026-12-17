/**
 * Safe DOM, formatting, icon, toast, modal dialog, and cross-platform share/save helpers.
 */
import { getServerBaseUrl, isPackagedAppShell } from '../api/server-url.js';

export function resolvePublicAppUrl(pathOrUrl = '') {
  const fallbackOrigin = getServerBaseUrl() || (isPackagedAppShell() ? 'https://chatx-api.cyberkingapi.workers.dev' : location.origin);
  if (!pathOrUrl) return fallbackOrigin;
  if (String(pathOrUrl).startsWith('https://appassets.androidplatform.net')) {
    return `${fallbackOrigin}${String(pathOrUrl).slice('https://appassets.androidplatform.net'.length)}`;
  }
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${fallbackOrigin}${String(pathOrUrl).startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

export async function copyText(text) {
  const val = String(text ?? '');
  if (!val) return false;
  try {
    if (window.ChatXNative?.copyToClipboard) {
      window.ChatXNative.copyToClipboard(val);
      return true;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(val);
      return true;
    }
  } catch {
    // ignore and try textarea fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to encode file data.'));
    reader.readAsDataURL(blob);
  });
}

export async function saveBlobDownload(blob, filename = 'chatx-file', mimeType = '') {
  const safeMime = mimeType || blob?.type || 'application/octet-stream';
  if (window.ChatXNative?.saveBase64File) {
    const b64 = await blobToBase64(blob);
    const saved = window.ChatXNative.saveBase64File(filename, safeMime, b64);
    if (saved) return true;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return true;
}

export async function shareContent({ title = 'ChatX', text = '', url = '', copiedMessage = 'Link copied to clipboard!' } = {}) {
  const safeUrl = url ? resolvePublicAppUrl(url) : '';
  if (window.ChatXNative?.shareText) {
    const opened = window.ChatXNative.shareText(String(title || 'ChatX'), String(text || ''), String(safeUrl || ''));
    if (opened) return { shared: true, method: 'native' };
  }
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      const payload = { title: String(title || 'ChatX') };
      if (text) payload.text = String(text);
      if (safeUrl) payload.url = safeUrl;
      await navigator.share(payload);
      return { shared: true, method: 'web-share' };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { shared: false, cancelled: true };
      }
      // WebView or desktop browser rejected Web Share -> fall back to copy below
    }
  }
  const fallbackCopy = [text, safeUrl].filter(Boolean).join('\n');
  const copied = await copyText(fallbackCopy);
  showToast(copied ? copiedMessage : 'Unable to share automatically.', copied ? 'success' : 'error');
  return { shared: false, copied };
}

export async function shareFileBlob({ title = 'Share from ChatX', filename = 'chatx-image.png', mimeType = 'image/png', blob, text = '' } = {}) {
  if (!blob) return { shared: false };
  const safeMime = mimeType || blob.type || 'image/png';
  if (window.ChatXNative?.shareBase64File) {
    const b64 = await blobToBase64(blob);
    const opened = window.ChatXNative.shareBase64File(String(title), String(filename), String(safeMime), b64, String(text || ''));
    if (opened) return { shared: true, method: 'native' };
  }
  if (typeof navigator !== 'undefined' && navigator.share && typeof File !== 'undefined') {
    try {
      const file = new File([blob], filename, { type: safeMime });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ title, text, files: [file] });
        return { shared: true, method: 'web-share-file' };
      }
    } catch (err) {
      if (err?.name === 'AbortError') return { shared: false, cancelled: true };
    }
  }
  await saveBlobDownload(blob, filename, safeMime);
  showToast('Saved file to device', 'success');
  return { shared: false, saved: true };
}

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initials(name) {
  const parts = String(name || 'CX').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatShortTime(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const diffDays = Math.floor((now - d) / 86400_000);
  if (diffDays < 7) {
    return d.toLocaleDateString([], { weekday: 'short' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatFullTimestamp(ts) {
  if (!ts) return '';
  return new Date(Number(ts)).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatLastSeen(ts) {
  if (!ts) return 'Offline';
  const diff = Math.max(0, Date.now() - Number(ts));
  if (diff < 60_000) return 'Last seen just now';
  if (diff < 3600_000) return `Last seen ${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86400_000) return `Last seen today at ${new Date(Number(ts)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `Last seen ${new Date(Number(ts)).toLocaleDateString()}`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

export function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export function showToast(message, variant = 'info', durationMs = 3400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = document.createElement('div');
  node.className = `toast ${variant}`;
  node.textContent = message;
  root.appendChild(node);
  setTimeout(() => {
    node.remove();
  }, durationMs);
}

export function openModal({ title, contentHtml, onMount }) {
  const root = document.getElementById('modal-root');
  if (!root) return () => {};
  root.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal-card">
        <div class="modal-header">
          <h3>${esc(title)}</h3>
          <button class="icon-btn icon-btn-dark" data-modal-close aria-label="Close">${icon('close')}</button>
        </div>
        <div class="modal-body">${contentHtml}</div>
      </div>
    </div>
  `;
  const close = () => {
    root.innerHTML = '';
  };
  root.querySelector('[data-modal-close]')?.addEventListener('click', close);
  root.querySelector('.modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) close();
  });
  if (onMount) onMount(root.querySelector('.modal-card'), close);
  return close;
}

export function confirmDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    openModal({
      title,
      contentHtml: `
        <p style="margin-top:0;color:var(--cx-text-muted)">${esc(message)}</p>
        <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">
          <button class="btn btn-ghost" data-cancel>Cancel</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${esc(confirmText)}</button>
        </div>
      `,
      onMount(card, close) {
        card.querySelector('[data-cancel]').addEventListener('click', () => {
          close();
          resolve(false);
        });
        card.querySelector('[data-confirm]').addEventListener('click', () => {
          close();
          resolve(true);
        });
      },
    });
  });
}

const SVG_PATHS = {
  chats: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  status: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  groups: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  calls: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z"/>',
  you: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM18 18h3v3h-3z"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/>',
  dots: '<circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/>',
  back: '<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
  mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/>',
  micOff: '<line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/>',
  speaker: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
  bluetooth: '<polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"/>',
  close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  cameraSwitch: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  minimize: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>',
};

export function icon(name, size = 20) {
  const path = SVG_PATHS[name] || '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
