import { apiRequest } from '../api/client.js';
import { authClient } from '../api/firebase-client.js';
import { getServerBaseUrl, isPackagedAppShell, resolveApiUrl, setServerBaseUrl } from '../api/server-url.js';
import { store } from '../state/store.js';
import { confirmDialog, esc, formatBytes, icon, openModal, showToast } from '../utils/dom.js';
import { clearDeviceVault, getDeviceVaultStats } from '../utils/device-vault.js';
import { clearAllLocalMedia, getLocalCacheStats } from '../utils/media-cache.js';

/**
 * Full-screen Settings Page with Back button (Section 19).
 */
export async function renderSettingsPage(root, { focusSection = null, onBack, onLoggedOut, onApplyThemeAndPrefs }) {
  const me = store.state.me;
  const [settings, blockedRes, localStats, vaultStats] = await Promise.all([
    apiRequest('/api/settings').catch(() => store.state.settings),
    apiRequest('/api/privacy/blocked').catch(() => ({ blockedUsers: [] })),
    getLocalCacheStats().catch(() => ({ count: 0, totalBytes: 0 })),
    getDeviceVaultStats(me?.id).catch(() => ({ conversationCount: 0, messageCount: 0, storyCount: 0, estimatedBytes: 0 })),
  ]);

  if (settings) store.patch({ settings }, 'settings');
  const s = store.state.settings || {
    privacy: {},
    app: {},
    notifications: {},
    storage: {},
  };
  const blockedUsers = blockedRes.blockedUsers || [];

  root.innerHTML = `
    <div class="settings-page">
      <div class="top-header">
        <div class="header-brand">
          <button class="icon-btn" id="settings-back" aria-label="Back">${icon('back')}</button>
          <span>Settings</span>
        </div>
      </div>
      <div class="settings-list" id="settings-scroll">
        <div class="card" id="sec-account">
          <h3 style="margin-top:0">Account</h3>
          <div class="setting-row"><span>Display Name</span><strong>${esc(me?.displayName)}</strong></div>
          <div class="setting-row"><span>ChatMail</span><strong style="color:var(--cx-blue)">${esc(me?.chatmail)}</strong></div>
          <div class="setting-row"><span>Email Address (Private)</span><span>${esc(me?.privateEmail)}</span></div>
          <div class="setting-row">
            <span>Password & Security</span>
            <button class="btn btn-secondary btn-sm" id="set-change-pwd">Change Password</button>
          </div>
          <div class="setting-row">
            <span style="color:var(--cx-red)">Delete Account</span>
            <button class="btn btn-danger btn-sm" id="set-delete-acc">Delete Account</button>
          </div>
        </div>

        <div class="card" id="sec-privacy">
          <h3 style="margin-top:0">Privacy</h3>
          <div class="setting-row">
            <span>Last Seen & Online</span>
            <select class="input" style="width:auto" data-priv="lastSeenVisibility">
              <option value="everyone" ${s.privacy.lastSeenVisibility === 'everyone' ? 'selected' : ''}>Everyone</option>
              <option value="contacts" ${s.privacy.lastSeenVisibility === 'contacts' ? 'selected' : ''}>Contacts</option>
              <option value="nobody" ${s.privacy.lastSeenVisibility === 'nobody' ? 'selected' : ''}>Nobody</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Online Status</span>
            <select class="input" style="width:auto" data-priv="onlineVisibility">
              <option value="everyone" ${s.privacy.onlineVisibility === 'everyone' ? 'selected' : ''}>Everyone</option>
              <option value="nobody" ${s.privacy.onlineVisibility === 'nobody' ? 'selected' : ''}>Nobody</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Profile Photo Privacy</span>
            <select class="input" style="width:auto" data-priv="profilePhotoVisibility">
              <option value="everyone" ${s.privacy.profilePhotoVisibility === 'everyone' ? 'selected' : ''}>Everyone</option>
              <option value="contacts" ${s.privacy.profilePhotoVisibility === 'contacts' ? 'selected' : ''}>Contacts</option>
              <option value="nobody" ${s.privacy.profilePhotoVisibility === 'nobody' ? 'selected' : ''}>Nobody</option>
            </select>
          </div>
          <div class="setting-row">
            <span>About Privacy</span>
            <select class="input" style="width:auto" data-priv="aboutVisibility">
              <option value="everyone" ${s.privacy.aboutVisibility === 'everyone' ? 'selected' : ''}>Everyone</option>
              <option value="contacts" ${s.privacy.aboutVisibility === 'contacts' ? 'selected' : ''}>Contacts</option>
              <option value="nobody" ${s.privacy.aboutVisibility === 'nobody' ? 'selected' : ''}>Nobody</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Read Receipts</span>
            <input type="checkbox" id="priv-read-receipts" ${s.privacy.readReceiptsEnabled ? 'checked' : ''} />
          </div>
          <div class="setting-row">
            <span>Who Can Add Me to Groups</span>
            <select class="input" style="width:auto" data-priv="groupInvitePermission">
              <option value="everyone" ${s.privacy.groupInvitePermission === 'everyone' ? 'selected' : ''}>Everyone</option>
              <option value="contacts" ${s.privacy.groupInvitePermission === 'contacts' ? 'selected' : ''}>Contacts</option>
              <option value="nobody" ${s.privacy.groupInvitePermission === 'nobody' ? 'selected' : ''}>Nobody</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Default Status Privacy</span>
            <select class="input" style="width:auto" data-priv="statusPrivacyMode">
              <option value="everyone" ${s.privacy.statusPrivacyMode === 'everyone' ? 'selected' : ''}>Everyone</option>
              <option value="contacts" ${s.privacy.statusPrivacyMode === 'contacts' ? 'selected' : ''}>Contacts</option>
            </select>
          </div>
          <div style="margin-top:10px">
            <div style="font-weight:600;margin-bottom:6px">Blocked Users (${blockedUsers.length})</div>
            ${
              blockedUsers.length
                ? blockedUsers
                    .map(
                      (b) => `
                  <div class="setting-row">
                    <span>${esc(b.displayName)} (${esc(b.chatmail)})</span>
                    <button class="btn btn-secondary btn-sm" data-unblock="${esc(b.id)}">Unblock</button>
                  </div>
                `,
                    )
                    .join('')
                : `<div style="font-size:0.84rem;color:var(--cx-text-muted)">No blocked users.</div>`
            }
          </div>
        </div>

        <div class="card" id="sec-chats">
          <h3 style="margin-top:0">Chats</h3>
          <div class="setting-row">
            <span>Chat Wallpaper</span>
            <select class="input" style="width:auto" data-app="chatWallpaper">
              <option value="default" ${s.app.chatWallpaper === 'default' ? 'selected' : ''}>Default Blue</option>
              <option value="sky" ${s.app.chatWallpaper === 'sky' ? 'selected' : ''}>Sky Gradient</option>
              <option value="slate" ${s.app.chatWallpaper === 'slate' ? 'selected' : ''}>Clean Slate</option>
              <option value="mint" ${s.app.chatWallpaper === 'mint' ? 'selected' : ''}>Soft Mint</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Enter Key Sends Message</span>
            <input type="checkbox" id="app-enter-send" ${s.app.enterToSend ? 'checked' : ''} />
          </div>
          <div class="setting-row">
            <span>Default Disappearing Messages</span>
            <select class="input" style="width:auto" data-app="defaultDisappearingSeconds">
              <option value="0" ${!s.app.defaultDisappearingSeconds ? 'selected' : ''}>Off</option>
              <option value="86400" ${s.app.defaultDisappearingSeconds === 86400 ? 'selected' : ''}>24 Hours</option>
              <option value="604800" ${s.app.defaultDisappearingSeconds === 604800 ? 'selected' : ''}>7 Days</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Media Auto Download</span>
            <input type="checkbox" id="app-auto-dl" ${s.app.mediaAutoDownload ? 'checked' : ''} />
          </div>
          <div class="setting-row">
            <span>Archived Chats (${s.storage?.archivedChatsCount || 0})</span>
            <button class="btn btn-secondary btn-sm" id="set-open-archived">View Archived</button>
          </div>
          <div class="setting-row">
            <span>Chat Backup</span>
            <button class="btn btn-secondary btn-sm" id="set-backup-json">Download JSON Summary</button>
          </div>
        </div>

        <div class="card" id="sec-notifications">
          <h3 style="margin-top:0">Notifications</h3>
          <div class="setting-row"><span>Message Notifications</span><input type="checkbox" data-notif="messageNotifications" ${s.notifications.messageNotifications ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Group Notifications</span><input type="checkbox" data-notif="groupNotifications" ${s.notifications.groupNotifications ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Call Notifications</span><input type="checkbox" data-notif="callNotifications" ${s.notifications.callNotifications ? 'checked' : ''} /></div>
          <div class="setting-row">
            <span>Notification Sound</span>
            <select class="input" style="width:auto" id="notif-sound">
              <option value="chime" ${s.notifications.notificationSound === 'chime' ? 'selected' : ''}>Chime</option>
              <option value="soft" ${s.notifications.notificationSound === 'soft' ? 'selected' : ''}>Soft</option>
              <option value="pulse" ${s.notifications.notificationSound === 'pulse' ? 'selected' : ''}>Pulse</option>
              <option value="silent" ${s.notifications.notificationSound === 'silent' ? 'selected' : ''}>Silent</option>
            </select>
          </div>
          <div class="setting-row"><span>Vibration</span><input type="checkbox" data-notif="vibrationEnabled" ${s.notifications.vibrationEnabled ? 'checked' : ''} /></div>
        </div>

        <div class="card" id="sec-appearance">
          <h3 style="margin-top:0">Appearance</h3>
          <div class="setting-row">
            <span>Theme</span>
            <select class="input" style="width:auto" data-app="theme">
              <option value="light" ${s.app.theme === 'light' ? 'selected' : ''}>Light Theme</option>
              <option value="dark" ${s.app.theme === 'dark' ? 'selected' : ''}>Dark Theme</option>
              <option value="system" ${s.app.theme === 'system' ? 'selected' : ''}>System Theme</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Language</span>
            <select class="input" style="width:auto" data-app="language">
              <option value="en" ${s.app.language === 'en' ? 'selected' : ''}>English</option>
              <option value="hi" ${s.app.language === 'hi' ? 'selected' : ''}>Hindi (हिन्दी)</option>
              <option value="es" ${s.app.language === 'es' ? 'selected' : ''}>Spanish (Español)</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Text Size</span>
            <select class="input" style="width:auto" data-app="textSize">
              <option value="small" ${s.app.textSize === 'small' ? 'selected' : ''}>Small</option>
              <option value="medium" ${s.app.textSize === 'medium' ? 'selected' : ''}>Medium</option>
              <option value="large" ${s.app.textSize === 'large' ? 'selected' : ''}>Large</option>
            </select>
          </div>
        </div>

        <div class="card" id="sec-app">
          <h3 style="margin-top:0">App Connection & Download</h3>
          <div class="setting-row">
            <span>Backend Server URL</span>
            <strong>${esc(getServerBaseUrl() || location.origin)}</strong>
          </div>
          <div class="setting-row">
            <span>Mode (${isPackagedAppShell() ? 'Native / App Shell' : 'Web / PWA'})</span>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <button class="btn btn-secondary btn-sm" id="set-server-url">Change Server</button>
              <a class="btn btn-primary btn-sm" id="set-download-apk" href="${esc(resolveApiUrl('/downloads/ChatX-Android.apk'))}" download="ChatX-Android-v1.0.0.apk" style="text-decoration:none">Download APK (Android 9–16)</a>
              ${window.chatxDeferredInstallPrompt ? '<button class="btn btn-secondary btn-sm" id="set-install-pwa">Install Web App</button>' : ''}
            </div>
          </div>
        </div>

        <div class="card" id="sec-storage">
          <h3 style="margin-top:0">Storage & Data</h3>
          <div class="setting-row"><span>Cloud Ephemeral Media & Stories (24h HF TTL)</span><strong>${s.storage?.activeCloudMediaCount || 0} files (${formatBytes(s.storage?.activeCloudMediaBytes || 0)})</strong></div>
          <div class="setting-row"><span>Phone / Device Saved Media</span><strong>${localStats.count} files (${formatBytes(localStats.totalBytes)})</strong></div>
          <div class="setting-row"><span>Phone / Device Offline Chats & Stories</span><strong>${vaultStats.conversationCount} chats · ${vaultStats.messageCount} msgs · ${vaultStats.storyCount} stories (${formatBytes(vaultStats.estimatedBytes)})</strong></div>
          <div class="setting-row"><span>Network Usage (Sent Messages)</span><strong>${s.storage?.sentMessagesCount || 0} messages</strong></div>
          <div class="setting-row">
            <span>Clear Local Cache (Media & Offline Vault)</span>
            <button class="btn btn-secondary btn-sm" id="set-clear-cache">Clear Cache</button>
          </div>
        </div>

        <div class="card" id="sec-support">
          <h3 style="margin-top:0">Support & Legal</h3>
          <div class="setting-row"><span>Help Center</span><button class="btn btn-ghost btn-sm" data-doc="help">View</button></div>
          <div class="setting-row"><span>Contact Support</span><button class="btn btn-ghost btn-sm" data-doc="contact">View</button></div>
          <div class="setting-row"><span>Privacy Policy</span><button class="btn btn-ghost btn-sm" data-doc="privacy">View</button></div>
          <div class="setting-row"><span>Terms & Conditions</span><button class="btn btn-ghost btn-sm" data-doc="terms">View</button></div>
          <div class="setting-row"><span>About ChatX</span><button class="btn btn-ghost btn-sm" data-doc="about">View</button></div>
        </div>

        <button class="btn btn-danger btn-block" id="set-logout" style="margin-bottom:28px">Logout</button>
      </div>
    </div>
  `;

  if (focusSection) {
    document.getElementById(`sec-${focusSection}`)?.scrollIntoView({ behavior: 'smooth' });
  }

  root.querySelector('#settings-back').addEventListener('click', onBack);

  // Privacy updates
  root.querySelectorAll('[data-priv]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const updated = await apiRequest('/api/settings/privacy', {
        method: 'PATCH',
        json: { [sel.getAttribute('data-priv')]: sel.value },
      });
      store.state.settings.privacy = updated.privacy;
      showToast('Privacy setting updated', 'success');
    });
  });
  root.querySelector('#priv-read-receipts').addEventListener('change', async (e) => {
    const updated = await apiRequest('/api/settings/privacy', {
      method: 'PATCH',
      json: { readReceiptsEnabled: e.target.checked },
    });
    store.state.settings.privacy = updated.privacy;
    showToast('Read receipts preference saved', 'success');
  });

  // Unblock
  root.querySelectorAll('[data-unblock]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await apiRequest(`/api/users/${encodeURIComponent(btn.getAttribute('data-unblock'))}/block`, { method: 'DELETE' });
      showToast('User unblocked', 'success');
      renderSettingsPage(root, { onBack, onLoggedOut, onApplyThemeAndPrefs });
    });
  });

  // App / Appearance updates
  root.querySelectorAll('[data-app]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const key = sel.getAttribute('data-app');
      const val = key === 'defaultDisappearingSeconds' ? Number(sel.value) : sel.value;
      const updated = await apiRequest('/api/settings/app', {
        method: 'PATCH',
        json: { [key]: val },
      });
      store.state.settings.app = updated.app;
      onApplyThemeAndPrefs();
      showToast('Setting updated', 'success');
    });
  });
  root.querySelector('#app-enter-send').addEventListener('change', async (e) => {
    const updated = await apiRequest('/api/settings/app', { method: 'PATCH', json: { enterToSend: e.target.checked } });
    store.state.settings.app = updated.app;
  });
  root.querySelector('#app-auto-dl').addEventListener('change', async (e) => {
    const updated = await apiRequest('/api/settings/app', { method: 'PATCH', json: { mediaAutoDownload: e.target.checked } });
    store.state.settings.app = updated.app;
  });

  // Notification prefs
  root.querySelectorAll('[data-notif]').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const updated = await apiRequest('/api/settings/notifications', {
        method: 'PATCH',
        json: { [chk.getAttribute('data-notif')]: chk.checked },
      });
      store.state.settings.notifications = updated.notifications;
    });
  });
  root.querySelector('#notif-sound').addEventListener('change', async (e) => {
    const updated = await apiRequest('/api/settings/notifications', {
      method: 'PATCH',
      json: { notificationSound: e.target.value },
    });
    store.state.settings.notifications = updated.notifications;
    showToast('Notification sound updated', 'success');
  });

  // App Server URL & PWA Install
  root.querySelector('#set-server-url')?.addEventListener('click', () => {
    const current = getServerBaseUrl() || '';
    openModal({
      title: 'Backend Server URL',
      contentHtml: `
        <form id="set-server-form">
          <p class="muted" style="margin-top:0">Set the ChatX backend URL (e.g., https://chatx.example.com, http://10.0.2.2:8787 for Android Emulator, or your PC LAN IP). Leave blank for default.</p>
          <div class="field"><label>Server URL</label><input class="input" name="serverUrl" value="${esc(current)}" placeholder="http://10.0.2.2:8787" /></div>
          <div class="row" style="gap:8px">
            <button class="btn btn-primary" type="submit" style="flex:1">Save & Reload</button>
            <button class="btn btn-ghost" type="button" id="set-server-reset">Reset</button>
          </div>
        </form>
      `,
      onMount(card, close) {
        card.querySelector('#set-server-form').addEventListener('submit', (e) => {
          e.preventDefault();
          const val = String(new FormData(e.target).get('serverUrl') || '').trim();
          setServerBaseUrl(val);
          close();
          window.location.reload();
        });
        card.querySelector('#set-server-reset').addEventListener('click', () => {
          setServerBaseUrl('');
          close();
          window.location.reload();
        });
      },
    });
  });

  root.querySelector('#set-install-pwa')?.addEventListener('click', async () => {
    const promptEv = window.chatxDeferredInstallPrompt;
    if (!promptEv) return;
    promptEv.prompt();
    const res = await promptEv.userChoice.catch(() => null);
    if (res?.outcome === 'accepted') {
      window.chatxDeferredInstallPrompt = null;
      showToast('ChatX installed!', 'success');
    }
  });

  // Actions
  root.querySelector('#set-open-archived').addEventListener('click', () => {
    store.patch({ chatFilter: 'archived', tab: 'chats', settingsOpen: false }, 'filter');
    onBack();
  });

  root.querySelector('#set-backup-json').addEventListener('click', async () => {
    const convs = await apiRequest('/api/conversations?filter=all');
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), me, conversations: convs.conversations }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chatx-backup-${me.username}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  root.querySelector('#set-clear-cache').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Clear Device Storage Cache?',
      message: 'This clears locally saved images and offline chat vault from this device.',
      confirmText: 'Clear Cache',
      danger: true,
    });
    if (!ok) return;
    await Promise.all([clearAllLocalMedia(), clearDeviceVault(me?.id)]);
    showToast('Local device cache cleared', 'success');
    renderSettingsPage(root, { focusSection: 'storage', onBack, onLoggedOut, onApplyThemeAndPrefs });
  });

  root.querySelector('#set-change-pwd').addEventListener('click', () => {
    openModal({
      title: 'Change Password',
      contentHtml: `
        <form id="set-pwd-form">
          <div class="field"><label>New Password</label><input class="input" type="password" name="newPassword" required minlength="8"/></div>
          <button class="btn btn-primary btn-block" type="submit">Update Password</button>
        </form>
      `,
      onMount(card, close) {
        card.querySelector('#set-pwd-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await authClient.changePassword(new FormData(e.target).get('newPassword'));
            showToast('Password updated', 'success');
            close();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  });

  root.querySelector('#set-delete-acc').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Delete Account Permanently',
      message: 'Are you sure you want to permanently delete your ChatX account?',
      confirmText: 'Delete Account',
      danger: true,
    });
    if (!ok) return;
    await apiRequest('/api/auth/account', { method: 'DELETE' });
    await authClient.deleteFirebaseUser();
    onLoggedOut();
  });

  root.querySelector('#set-logout').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Logout', message: 'Sign out of ChatX?', confirmText: 'Logout' });
    if (!ok) return;
    await apiRequest('/api/auth/logout', { method: 'POST', json: {} }).catch(() => {});
    authClient.signOutLocal();
    onLoggedOut();
  });

  const docs = {
    help: {
      title: 'ChatX Help Center',
      body: 'Use ChatMail (username@chatx) or QR codes to connect. Ephemeral chat & status images expire from cloud storage after 24 hours; save a local copy to retain images on your device.',
    },
    contact: {
      title: 'Contact Support',
      body: 'Need assistance? Email support@chatx.app or report abusive accounts directly from any user profile.',
    },
    privacy: {
      title: 'Privacy & Transport Security Model',
      body: 'Your login email remains strictly private. ChatX uses HTTPS/WSS transport encryption, Firebase Authentication (RS256 JWT), server-side ownership checks, and WebRTC DTLS-SRTP for calls. Messages are stored encrypted at rest on backend infrastructure (this release does not claim end-to-end zero-knowledge encryption).',
    },
    terms: {
      title: 'Terms & Conditions',
      body: 'Use ChatX respectfully. Spam, harassment, and impersonation may result in account suspension by moderation.',
    },
    about: {
      title: 'About ChatX',
      body: 'ChatX v1.0.0 — Fast cross-platform messaging, 24h image sharing & status, groups, and WebRTC audio/video calling.',
    },
  };
  root.querySelectorAll('[data-doc]').forEach((b) => {
    b.addEventListener('click', () => {
      const d = docs[b.getAttribute('data-doc')];
      if (d) openModal({ title: d.title, contentHtml: `<p style="margin-top:0">${esc(d.body)}</p>` });
    });
  });
}
