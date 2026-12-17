import { store } from '../state/store.js';
import { esc, icon, openModal, resolvePublicAppUrl, shareContent, showToast } from '../utils/dom.js';
import { renderAdminPage } from './admin-view.js';
import { renderCallsView } from './calls-view.js';
import { renderChatScreen } from './chat-screen.js';
import { renderChatsList } from './chats-list.js';
import { openConversation } from './nav-actions.js';
import { openCreateGroupModal, renderGroupsView } from './groups-view.js';
import { openFindUsersModal, openMyQrModal, openPublicProfileModal } from './profile-view.js';
import { renderSettingsPage } from './settings-view.js';
import { renderStatusView } from './status-view.js';
import { renderYouView } from './you-view.js';

/**
 * Responsive ChatX Main Shell:
 *  - Mobile-first bottom navigation (5 exact items: Chats, Status, Groups, Calls, You)
 *  - Desktop sidebar navigation + two-pane split workspace
 *  - Top header with ChatX logo/title, My QR button at top-right, and Three-dot menu
 *    containing the 8 exact items (NO duplicate My QR or QR Scanner)
 */
export function renderAppShell(root, { onLoggedOut, onApplyThemeAndPrefs }) {
  const { tab, activeConversationId, isOnlineNetwork, settingsOpen, adminOpen, me } = store.state;
  const navItems = [
    { id: 'chats', label: 'Chats', ic: 'chats' },
    { id: 'status', label: 'Status', ic: 'status' },
    { id: 'groups', label: 'Groups', ic: 'groups' },
    { id: 'calls', label: 'Calls', ic: 'calls' },
    { id: 'you', label: 'You', ic: 'you' },
  ];

  root.innerHTML = `
    <div class="main-layout">
      ${!isOnlineNetwork ? `<div class="offline-bar">You are offline — showing cached data. Realtime sync will resume automatically.</div>` : ''}
      <div class="workspace-frame ${activeConversationId ? 'has-open-chat' : ''}">
        <aside class="desktop-sidebar" aria-label="Main Navigation">
          <img src="/icons/chatx-logo.svg" alt="ChatX" width="38" height="38" style="margin-bottom:10px" />
          ${navItems
            .map(
              (n) => `
            <button class="nav-rail-btn ${tab === n.id ? 'active' : ''}" data-nav="${n.id}">
              ${icon(n.ic, 21)}
              <span>${n.label}</span>
            </button>
          `,
            )
            .join('')}
        </aside>

        <section class="left-pane">
          <header class="top-header">
            <div class="header-brand">
              <img src="/icons/chatx-logo.svg" alt="ChatX" width="28" height="28" style="border-radius:8px;background:#fff;padding:2px" />
              <span>ChatX</span>
            </div>
            <div class="header-actions">
              <button class="icon-btn" id="hdr-my-qr" title="My QR" aria-label="My QR">${icon('qr', 21)}</button>
              <button class="icon-btn" id="hdr-home-menu" title="Menu" aria-label="Menu">${icon('dots', 21)}</button>
              <div class="dropdown-menu hidden" id="home-dropdown">
                <button class="dropdown-item" data-hmenu="new_group">New Group</button>
                <button class="dropdown-item" data-hmenu="find_users">Find Users</button>
                <button class="dropdown-item" data-hmenu="settings">Settings</button>
                <button class="dropdown-item" data-hmenu="my_profile">My Profile</button>
                <button class="dropdown-item" data-hmenu="invite_friends">Invite Friends</button>
                <button class="dropdown-item" data-hmenu="notifications">Notifications</button>
                <button class="dropdown-item" data-hmenu="help">Help & Support</button>
                <button class="dropdown-item" data-hmenu="about">About ChatX</button>
              </div>
            </div>
          </header>

          <div id="left-tab-body" style="flex:1;min-height:0;display:flex;flex-direction:column;position:relative"></div>

          <nav class="mobile-bottom-nav" aria-label="Bottom Navigation">
            ${navItems
              .map(
                (n) => `
              <button class="bottom-nav-item ${tab === n.id ? 'active' : ''}" data-nav="${n.id}">
                <span class="nav-pill">${icon(n.ic, 20)}</span>
                <span>${n.label}</span>
              </button>
            `,
              )
              .join('')}
          </nav>
        </section>

        <section class="right-pane" id="right-chat-pane"></section>
      </div>
      <div id="overlay-page-root"></div>
    </div>
  `;

  const openChat = async (convOrId) => openConversation(convOrId);

  const openSettings = (focusSection = null) => {
    store.patch({ settingsOpen: true, adminOpen: false, _settingsFocus: focusSection }, 'overlay');
  };

  // Render active tab into left pane
  const leftBody = root.querySelector('#left-tab-body');
  if (tab === 'chats') renderChatsList(leftBody, { onOpenChat: openChat });
  else if (tab === 'status') renderStatusView(leftBody);
  else if (tab === 'groups') renderGroupsView(leftBody, { onOpenChat: openChat });
  else if (tab === 'calls') renderCallsView(leftBody);
  else if (tab === 'you') {
    renderYouView(leftBody, {
      onOpenSettings: openSettings,
      onOpenAdmin: () => {
        if (location.pathname !== '/admin') history.pushState?.(null, '', '/admin');
        store.patch({ adminOpen: true, settingsOpen: false }, 'overlay');
      },
      onLoggedOut,
    });
  }

  // Render right chat pane
  renderChatScreen(root.querySelector('#right-chat-pane'), {
    onBack: () => store.patch({ activeConversationId: null }, 'nav'),
  });

  // Render full-screen Settings or Admin overlay if open
  const overlayRoot = root.querySelector('#overlay-page-root');
  if (settingsOpen) {
    renderSettingsPage(overlayRoot, {
      focusSection: store.state._settingsFocus || null,
      onBack: () => store.patch({ settingsOpen: false }, 'overlay'),
      onLoggedOut,
      onApplyThemeAndPrefs,
    });
  } else if (adminOpen && me?.role === 'admin') {
    renderAdminPage(overlayRoot, {
      onBack: () => {
        if (location.pathname === '/admin') history.replaceState?.(null, '', '/');
        store.patch({ adminOpen: false }, 'overlay');
      },
    });
  }

  // Nav bindings
  root.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.patch({ tab: btn.getAttribute('data-nav') }, 'nav');
    });
  });

  // Top-right My QR
  root.querySelector('#hdr-my-qr').addEventListener('click', () => {
    if (store.state.me) openMyQrModal(store.state.me);
  });

  // Home Three-Dot Menu
  const hDropdown = root.querySelector('#home-dropdown');
  const hMenuBtn = root.querySelector('#hdr-home-menu');
  const closeDropdown = (e) => {
    if (!document.body.contains(hDropdown)) {
      document.removeEventListener('click', closeDropdown);
      return;
    }
    if (e && (hDropdown.contains(e.target) || hMenuBtn.contains(e.target))) return;
    hDropdown.classList.add('hidden');
  };
  hMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    hDropdown.classList.toggle('hidden');
  });
  document.addEventListener('click', closeDropdown);

  root.querySelectorAll('[data-hmenu]').forEach((item) => {
    item.addEventListener('click', async () => {
      const action = item.getAttribute('data-hmenu');
      hDropdown.classList.add('hidden');
      if (action === 'new_group') openCreateGroupModal(openChat);
      else if (action === 'find_users') openFindUsersModal(openChat);
      else if (action === 'settings') openSettings();
      else if (action === 'my_profile' && store.state.me) openPublicProfileModal(store.state.me.id, openChat);
      else if (action === 'invite_friends') {
        const inviteUrl = resolvePublicAppUrl(me?.qrUrl || (me?.qrToken ? `/#/u/${me.qrToken}` : ''));
        await shareContent({
          title: 'Join me on ChatX',
          text: `Add me on ChatX (${me?.chatmail || 'ChatX'}) & download the Android app:`,
          url: inviteUrl,
          copiedMessage: 'Invite message copied to clipboard!',
        });
      } else if (action === 'notifications') openSettings('notifications');
      else if (action === 'help') openSettings('support');
      else if (action === 'about') {
        openModal({
          title: 'About ChatX',
          contentHtml: `
            <div style="text-align:center">
              <img src="/icons/chatx-logo.svg" width="56" height="56" alt="ChatX"/>
              <h3 style="margin:8px 0 4px">ChatX v1.1.0</h3>
              <p style="color:var(--cx-text-muted);margin:0">Cross-platform messaging, 24h ephemeral image sharing, status updates, groups, and WebRTC calls.</p>
            </div>
          `,
        });
      }
    });
  });
}
