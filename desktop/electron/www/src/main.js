import { apiRequest } from './api/client.js';
import { authClient } from './api/firebase-client.js';
import { realtimeClient } from './api/realtime.js';
import { isPackagedAppShell } from './api/server-url.js';
import { store } from './state/store.js';
import { renderAuthScreen } from './ui/auth-view.js';
import { renderCallOverlay } from './ui/call-overlay.js';
import { refreshCallHistory } from './ui/calls-view.js';
import { loadMessages, openConversation, refreshConversations } from './ui/nav-actions.js';
import { refreshGroups } from './ui/groups-view.js';
import { openPublicProfileModal } from './ui/profile-view.js';
import { renderAppShell } from './ui/shell.js';
import { refreshStatusFeed } from './ui/status-view.js';
import { appendDeviceMessage, deleteMessageLocally, loadDeviceCache, saveDeviceProfile } from './utils/device-vault.js';
import { ensureLocalMediaCached } from './utils/media-cache.js';
import { showToast } from './utils/dom.js';
import { playNotificationChime } from './utils/ringtone.js';
import { callManager } from './webrtc/call-manager.js';

const appRoot = document.getElementById('app');
const callRoot = document.getElementById('call-root');

function applyThemeAndPrefs() {
  const appPrefs = store.state.settings?.app || { theme: 'system', textSize: 'medium' };
  let theme = appPrefs.theme || 'system';
  if (theme === 'system') {
    theme = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-text-size', appPrefs.textSize || 'medium');
  if (typeof window !== 'undefined' && window.ChatXNative?.setDarkMode) {
    try {
      window.ChatXNative.setDarkMode(theme === 'dark');
    } catch {
      // ignore
    }
  }
}

window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', applyThemeAndPrefs);
window.addEventListener('online', () => store.patch({ isOnlineNetwork: true }, 'net'));
window.addEventListener('offline', () => store.patch({ isOnlineNetwork: false }, 'net'));
window.addEventListener('chatx:session-expired', () => {
  realtimeClient.disconnect();
  store.patch({ me: null, session: null, activeConversationId: null }, 'auth');
  showToast('Your session expired. Please sign in again.', 'error');
  renderAuthScreen(appRoot, hydrateAuthenticatedApp);
});

async function hydrateAuthenticatedApp() {
  try {
    const sess = await apiRequest('/api/auth/session');
    store.patch({ session: sess }, 'auth');

    if (!sess.emailVerified || sess.needsOnboarding || !sess.user) {
      window.chatxAppBooted = true;
      renderAuthScreen(appRoot, hydrateAuthenticatedApp);
      return;
    }

    store.patch({ me: sess.user }, 'me');
    window.chatxAppBooted = true;
    saveDeviceProfile(sess.user).catch(() => {});

    // Hydrate phone/device cached chats, messages, and stories immediately before/during network sync
    const cachedVault = await loadDeviceCache(sess.user.id);
    if (cachedVault.conversations.length || cachedVault.statusFeed) {
      for (const [cid, list] of cachedVault.messagesByConv.entries()) {
        store.state.messagesByConv.set(cid, list);
      }
      store.patch(
        {
          conversations: cachedVault.conversations,
          statusFeed: cachedVault.statusFeed || store.state.statusFeed,
        },
        'cache',
      );
    }

    const [settings] = await Promise.all([
      apiRequest('/api/settings').catch(() => null),
      refreshConversations(),
      refreshStatusFeed(),
      refreshGroups(),
      refreshCallHistory(),
    ]);
    if (settings) store.patch({ settings }, 'settings');
    applyThemeAndPrefs();

    await apiRequest('/api/auth/devices', {
      method: 'POST',
      json: {
        deviceLabel: navigator.userAgent.slice(0, 60),
        platform: window.Capacitor ? 'android' : window.chatxDesktop ? 'desktop' : 'web',
      },
    }).catch(() => {});

    await realtimeClient.connect();

    if (location.pathname === '/admin' || location.hash === '#/admin') {
      if (sess.user.role === 'admin') {
        store.patch({ adminOpen: true, settingsOpen: false }, 'overlay');
      } else {
        showToast('Admin access denied. Configure ADMIN_EMAILS for your admin account.', 'error');
        history.replaceState?.(null, '', '/');
      }
    }

    renderMain();

    // Handle QR deep link hash "#/u/<token>"
    const hashMatch = location.hash.match(/^#\/u\/([a-zA-Z0-9_-]+)/);
    if (hashMatch) {
      try {
        const res = await apiRequest(`/api/users/qr-resolve?code=${encodeURIComponent(hashMatch[1])}`);
        openPublicProfileModal(res.user.id, (convOrId) => openConversation(convOrId));
      } catch {
        // ignore invalid deep link
      }
    }
  } catch (err) {
    if (err.status === 401 || err.code === 'NOT_SIGNED_IN') {
      authClient.signOutLocal();
      renderAuthScreen(appRoot, hydrateAuthenticatedApp);
      return;
    }
    showToast(err.message || 'Unable to connect to ChatX.', 'error');
    renderAuthScreen(appRoot, hydrateAuthenticatedApp);
  }
}

function renderMain() {
  if (!store.state.me) {
    renderAuthScreen(appRoot, hydrateAuthenticatedApp);
    return;
  }
  renderAppShell(appRoot, {
    onLoggedOut: () => {
      realtimeClient.disconnect();
      store.patch({ me: null, session: null, activeConversationId: null, settingsOpen: false, adminOpen: false }, 'auth');
      renderAuthScreen(appRoot, hydrateAuthenticatedApp);
    },
    onApplyThemeAndPrefs: applyThemeAndPrefs,
  });
}

// Subscribe UI & Call Overlay to Store
store.subscribe((state, evt) => {
  if (evt === 'call' || evt === 'call-tick' || evt === 'call-stats' || evt === 'call-streams') {
    renderCallOverlay(callRoot);
    return;
  }
  if (evt === 'ws' || evt === 'net') {
    if (evt === 'net') renderMain();
    return;
  }
  // Keep open Settings / Admin Console overlay undisturbed while background tabs sync
  if ((state.adminOpen || state.settingsOpen) && evt !== 'overlay' && evt !== 'me' && evt !== 'auth') {
    return;
  }
  if (state.me) {
    renderMain();
  }
});

// Wire Realtime WebSocket / HTTP Sync Events
realtimeClient.onEvent(async (evt) => {
  if (evt.type === 'sync.tick') {
    await refreshConversations();
    if (store.state.activeConversationId) {
      await loadMessages(store.state.activeConversationId);
    }
    return;
  }
  if (evt.type === 'message.created') {
    const existing = store.state.messagesByConv.get(evt.conversationId) || [];
    if (!existing.some((m) => m.id === evt.message.id)) {
      store.state.messagesByConv.set(evt.conversationId, [...existing, evt.message]);
    }
    if (store.state.me?.id) {
      appendDeviceMessage(store.state.me.id, evt.conversationId, evt.message);
    }
    if (
      evt.message?.type === 'image' &&
      evt.message.media &&
      !evt.message.media.expired &&
      evt.message.media.downloadUrl &&
      store.state.settings?.app?.mediaAutoDownload !== false
    ) {
      ensureLocalMediaCached(evt.message.media.id, evt.message.media.downloadUrl, {
        filename: evt.message.media.filename,
        mimeType: evt.message.media.mimeType,
        saveToGallery: true,
      }).catch(() => {});
    }
    if (store.state.activeConversationId === evt.conversationId) {
      await apiRequest(`/api/conversations/${encodeURIComponent(evt.conversationId)}/read`, { method: 'POST' }).catch(() => {});
      store.emit('messages');
    }
    await refreshConversations();
  } else if (evt.type === 'message.edited' || evt.type === 'message.deleted' || evt.type === 'message.reactions' || evt.type === 'receipt.updated') {
    if (evt.type === 'message.deleted' && evt.messageId && store.state.me?.id) {
      await deleteMessageLocally(store.state.me.id, evt.conversationId, evt.messageId);
    }
    if (store.state.activeConversationId === evt.conversationId) {
      await loadMessages(evt.conversationId);
    }
    await refreshConversations();
  } else if (evt.type === 'typing.updated') {
    const conv = store.state.conversations.find((c) => c.id === evt.conversationId);
    if (conv) {
      const others = (conv.typingUsers || []).filter((u) => u.userId !== evt.userId);
      if (evt.isTyping) others.push({ userId: evt.userId, displayName: evt.displayName });
      conv.typingUsers = others;
      store.emit('typing');
    }
  } else if (evt.type === 'presence.updated') {
    let changed = false;
    for (const c of store.state.conversations) {
      if (c.type === 'direct' && c.peer?.id === evt.userId) {
        c.peer.isOnline = evt.isOnline;
        c.peer.lastSeenAt = evt.lastSeenAt;
        changed = true;
      }
    }
    if (changed) store.emit('presence');
  } else if (evt.type === 'call.incoming') {
    callManager.handleIncomingCallEvent(evt);
  } else if (evt.type === 'call.accepted') {
    callManager.handleCallAccepted(evt);
  } else if (evt.type === 'call.signal') {
    callManager.handleSignal(evt);
  } else if (evt.type === 'call.ended' || evt.type === 'call.declined') {
    callManager.handleRemoteEnded(evt);
    refreshCallHistory();
  } else if (evt.type === 'call.type_changed') {
    callManager.handleRemoteTypeChanged(evt);
  } else if (evt.type === 'group_call.incoming') {
    showToast(`${evt.startedBy?.displayName || 'Someone'} started a group ${evt.callType} call in ${evt.groupName}`, 'info', 6000);
    refreshGroups();
  } else if (evt.type === 'group_call.participants') {
    const ac = store.state.activeCall;
    if (ac && ac.callId === evt.callId) {
      store.patch({ activeCall: { ...ac, participants: evt.participants } }, 'call');
    }
  } else if (evt.type === 'group.invitation' || evt.type === 'group.added') {
    refreshGroups();
    refreshConversations();
  } else if (evt.type === 'notification.push') {
    playNotificationChime(evt.sound || 'chime');
    if (evt.category !== 'message' || store.state.activeConversationId !== evt.conversationId) {
      showToast(`${evt.title}: ${evt.body}`, 'info');
      window.ChatXNative?.showNotification?.(evt.title || 'ChatX', evt.body || '', evt.category || 'message');
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState === 'hidden') {
      new Notification(evt.title, { body: evt.body, icon: '/icons/chatx-logo.svg' });
    }
  } else if (evt.type === 'account.suspended') {
    showToast(`Account suspended: ${evt.reason || 'Policy violation'}`, 'error');
    window.dispatchEvent(new CustomEvent('chatx:session-expired'));
  } else if (evt.type === 'session.revoked' || evt.type === 'account.deleted') {
    showToast(evt.reason || 'Your session was closed by an administrator.', 'error');
    window.dispatchEvent(new CustomEvent('chatx:session-expired'));
  }
});

const PACKAGED_FALLBACK_PUBLIC_CONFIG = {
  appName: 'ChatX',
  chatmailDomain: 'chatx',
  authMode: 'firebase',
  realtimeTransport: 'http-sync',
  firebase: {
    configured: true,
    projectId: 'cchatx',
    apiKey: 'AIzaSyDC-IUbxmjbBoC23K8433jxxlMLf8vvhNM',
  },
  storage: {
    mode: 'huggingface',
    chatDataBackupEnabled: true,
    maxImageBytes: 5 * 1024 * 1024,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    expiryHours: 24,
  },
  appDownload: {
    androidApkUrl: '/downloads/ChatX-Android.apk',
    version: '1.1.0',
  },
};

async function bootstrap() {
  try {
    if ('serviceWorker' in navigator && !isPackagedAppShell()) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    if (isPackagedAppShell()) {
      // Seed packaged Firebase public config immediately so native app opens without waiting on network cold starts
      store.patch({ publicConfig: PACKAGED_FALLBACK_PUBLIC_CONFIG }, 'config');
      authClient.setPublicConfig(PACKAGED_FALLBACK_PUBLIC_CONFIG);
      apiRequest('/api/public-config', { timeoutMs: 12000 }, { auth: false })
        .then((pubCfg) => {
          if (pubCfg) {
            store.patch({ publicConfig: pubCfg }, 'config');
            authClient.setPublicConfig(pubCfg);
          }
        })
        .catch(() => {});
    } else {
      try {
        const pubCfg = await apiRequest('/api/public-config', { timeoutMs: 8000 }, { auth: false });
        store.patch({ publicConfig: pubCfg }, 'config');
        authClient.setPublicConfig(pubCfg);
      } catch {
        showToast('Connecting to ChatX server failed or timed out. Check Server URL.', 'error');
      }
    }

    const session = authClient.getSession();
    if (session?.idToken) {
      await hydrateAuthenticatedApp();
    } else {
      window.chatxAppBooted = true;
      renderAuthScreen(appRoot, hydrateAuthenticatedApp);
    }
  } catch (err) {
    window.chatxAppBooted = true;
    renderAuthScreen(appRoot, hydrateAuthenticatedApp);
    showToast(err?.message || 'Unable to start ChatX.', 'error');
  }
}

// Capture PWA install prompt cleanly so users can install ChatX on Android/Desktop
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.chatxDeferredInstallPrompt = e;
  store.emit('install-ready');
});

// Native Android hardware back button bridge (called from MainActivity.kt)
window.chatxHandleBack = () => {
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot && modalRoot.innerHTML.trim() !== '') {
    modalRoot.innerHTML = '';
    return true;
  }
  if (store.state.adminOpen) {
    if (location.pathname === '/admin') history.replaceState?.(null, '', '/');
    store.patch({ adminOpen: false }, 'overlay');
    return true;
  }
  if (store.state.settingsOpen) {
    store.patch({ settingsOpen: false }, 'overlay');
    return true;
  }
  if (store.state.activeConversationId) {
    store.patch({ activeConversationId: null }, 'nav');
    return true;
  }
  return false;
};

// Route <a download> blob/data exports seamlessly on Android WebView (API 26-36)
if (typeof HTMLAnchorElement !== 'undefined' && typeof window !== 'undefined') {
  const nativeAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function chatxDownloadInterceptor() {
    const href = this.getAttribute('href') || this.href || '';
    const filename = this.getAttribute('download') || '';
    if (filename && window.ChatXNative?.saveBase64File && (href.startsWith('data:') || href.startsWith('blob:'))) {
      (async () => {
        try {
          let mimeType = 'application/octet-stream';
          let base64Data = '';
          if (href.startsWith('data:')) {
            const commaIdx = href.indexOf(',');
            const meta = href.slice(5, commaIdx);
            mimeType = meta.split(';')[0] || mimeType;
            base64Data = href.slice(commaIdx + 1);
          } else {
            const res = await fetch(href);
            const blob = await res.blob();
            mimeType = blob.type || mimeType;
            base64Data = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                const s = String(reader.result || '');
                resolve(s.slice(s.indexOf(',') + 1));
              };
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          }
          const savedPath = window.ChatXNative.saveBase64File(filename, mimeType, base64Data);
          showToast(savedPath ? `Saved to ${savedPath}` : `Saved ${filename}`, 'success');
        } catch {
          showToast(`Could not save ${filename}`, 'error');
        }
      })();
      return;
    }
    return nativeAnchorClick.apply(this, arguments);
  };
}

bootstrap();
