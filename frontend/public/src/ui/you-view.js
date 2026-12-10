import { apiRequest } from '../api/client.js';
import { authClient } from '../api/firebase-client.js';
import { resolveApiUrl } from '../api/server-url.js';
import { store } from '../state/store.js';
import { confirmDialog, esc, icon, initials, openModal, showToast } from '../utils/dom.js';
import { openEditProfileModal, openMyQrModal } from './profile-view.js';

/**
 * You Tab (Section 18):
 *  - My Profile (Photo, Name, Username, ChatMail, Bio, Edit Profile, My QR, Share Profile)
 *  - Account (Private Email, Email Verification, Change Password, Delete Account, Logout)
 *  - Privacy (Last Seen, Online Status, Photo, About, Read Receipts, Blocked Users, Group Invites, Status Privacy)
 *  - Settings links (Notifications, Appearance, Storage & Data, Chat Settings, Help & Support)
 */
export function renderYouView(container, { onOpenSettings, onOpenAdmin, onLoggedOut }) {
  const me = store.state.me;
  if (!me) return;

  container.innerHTML = `
    <div class="pane-scroll">
      <div class="card" style="display:flex;align-items:center;gap:14px">
        <div class="avatar" style="width:68px;height:68px;font-size:1.3rem">
          ${me.avatarUrl ? `<img src="${esc(me.avatarUrl)}" alt=""/>` : esc(initials(me.displayName))}
        </div>
        <div style="flex:1;min-width:0">
          <div style="font-size:1.15rem;font-weight:700">${esc(me.displayName)}</div>
          <div style="color:var(--cx-text-muted);font-size:0.86rem">@${esc(me.username)}</div>
          <div style="color:var(--cx-blue);font-weight:600;font-size:0.9rem">${esc(me.chatmail)}</div>
          ${me.bio ? `<div style="font-size:0.84rem;color:var(--cx-text-muted);margin-top:4px">${esc(me.bio)}</div>` : ''}
        </div>
      </div>

      <div style="display:flex;gap:8px;margin-bottom:14px">
        <button class="btn btn-primary btn-sm" style="flex:1" id="you-edit-profile">Edit Profile</button>
        <button class="btn btn-secondary btn-sm" id="you-my-qr">${icon('qr', 16)} My QR</button>
        <button class="btn btn-secondary btn-sm" id="you-share-profile">Share Profile</button>
      </div>

      <div class="card">
        <div style="font-weight:700;margin-bottom:6px">Account (Private)</div>
        <div class="setting-row">
          <div>
            <div>Email Address</div>
            <div style="font-size:0.82rem;color:var(--cx-text-muted)">${esc(me.privateEmail)} (Private)</div>
          </div>
          <span style="font-size:0.8rem;font-weight:700;color:${me.emailVerified ? 'var(--cx-green)' : 'var(--cx-amber)'}">
            ${me.emailVerified ? 'Verified' : 'Unverified'}
          </span>
        </div>
        <div class="setting-row">
          <span>Password</span>
          <button class="btn btn-secondary btn-sm" id="you-change-pwd">Change Password</button>
        </div>
        <div class="setting-row">
          <span>Cloud User Sync (Firestore)</span>
          <span style="font-size:0.82rem;color:${store.state.publicConfig?.firebase?.firestore?.configured ? 'var(--cx-green)' : 'var(--cx-text-muted)'}">
            ${store.state.publicConfig?.firebase?.firestore?.configured ? 'Connected' : 'Pending Firebase Credentials'}
          </span>
        </div>
        <div class="setting-row">
          <span>Session</span>
          <button class="btn btn-secondary btn-sm" id="you-logout">Logout</button>
        </div>
        <div class="setting-row">
          <span style="color:var(--cx-red)">Danger Zone</span>
          <button class="btn btn-danger btn-sm" id="you-delete-acc">Delete Account</button>
        </div>
      </div>

      <div class="card">
        <div style="font-weight:700;margin-bottom:6px">Privacy & Settings</div>
        <div class="setting-row" style="cursor:pointer" data-settings-jump="privacy">
          <div>
            <div>Privacy Controls</div>
            <div style="font-size:0.82rem;color:var(--cx-text-muted)">Last Seen, Online, Photo, About, Read Receipts, Blocked, Groups, Status</div>
          </div>
          <span>›</span>
        </div>
        <div class="setting-row" style="cursor:pointer" data-settings-jump="notifications">
          <span>Notifications</span><span>›</span>
        </div>
        <div class="setting-row" style="cursor:pointer" data-settings-jump="appearance">
          <span>Appearance & Theme</span><span>›</span>
        </div>
        <div class="setting-row" style="cursor:pointer" data-settings-jump="storage">
          <span>Storage & Data</span><span>›</span>
        </div>
        <div class="setting-row" style="cursor:pointer" data-settings-jump="chats">
          <span>Chat Settings</span><span>›</span>
        </div>
        <div class="setting-row" style="cursor:pointer" data-settings-jump="support">
          <span>Help & Support</span><span>›</span>
        </div>
        ${
          !window.ChatXNative
            ? `
          <div class="setting-row">
            <div>
              <div>ChatX Android App</div>
              <div style="font-size:0.82rem;color:var(--cx-text-muted)">Universal APK for Android 9 to Android 16</div>
            </div>
            <a class="btn btn-primary btn-sm" href="${esc(resolveApiUrl('/downloads/ChatX-Android.apk'))}" download="ChatX-Android-v1.0.0.apk" style="text-decoration:none">Download APK</a>
          </div>
        `
            : ''
        }
      </div>

      ${
        me.role === 'admin'
          ? `
        <div class="card" style="border-color:var(--cx-blue)">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <div>
              <div style="font-weight:700;color:var(--cx-blue)">${icon('shield', 16)} Admin & Moderation</div>
              <div style="font-size:0.82rem;color:var(--cx-text-muted)">Users, reports, system health & cleanup jobs</div>
            </div>
            <button class="btn btn-primary btn-sm" id="you-open-admin">Open Console</button>
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;

  container.querySelector('#you-edit-profile').addEventListener('click', () => openEditProfileModal());
  container.querySelector('#you-my-qr').addEventListener('click', () => openMyQrModal(me));
  container.querySelector('#you-share-profile').addEventListener('click', async () => {
    const url = me.qrUrl || `${location.origin}/#/u/${me.qrToken}`;
    if (navigator.share) {
      await navigator.share({ title: `${me.displayName} on ChatX`, text: me.chatmail, url }).catch(() => {});
    } else {
      await navigator.clipboard?.writeText(url).catch(() => {});
      showToast('Profile link copied!', 'success');
    }
  });

  container.querySelector('#you-change-pwd').addEventListener('click', () => {
    openModal({
      title: 'Change Password',
      contentHtml: `
        <form id="chg-pwd-form">
          <div class="field">
            <label>New Password (min 8 chars, letters + numbers)</label>
            <input class="input" type="password" name="newPassword" required minlength="8" />
          </div>
          <button class="btn btn-primary btn-block" type="submit">Update Password</button>
        </form>
      `,
      onMount(card, close) {
        card.querySelector('#chg-pwd-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await authClient.changePassword(new FormData(e.target).get('newPassword'));
            showToast('Password updated!', 'success');
            close();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  });

  container.querySelector('#you-logout').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Logout', message: 'Sign out of ChatX on this device?', confirmText: 'Logout' });
    if (!ok) return;
    await apiRequest('/api/auth/logout', { method: 'POST', json: {} }).catch(() => {});
    authClient.signOutLocal();
    onLoggedOut();
  });

  container.querySelector('#you-delete-acc').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Delete Account Permanently',
      message: 'This permanently deletes your profile and retires your ChatMail so no one else can use it. Continue?',
      confirmText: 'Delete Account',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiRequest('/api/auth/account', { method: 'DELETE' });
      await authClient.deleteFirebaseUser();
      showToast('Account deleted', 'info');
      onLoggedOut();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-settings-jump]').forEach((row) => {
    row.addEventListener('click', () => onOpenSettings(row.getAttribute('data-settings-jump')));
  });

  container.querySelector('#you-open-admin')?.addEventListener('click', onOpenAdmin);
}
