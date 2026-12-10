import { apiRequest } from '../api/client.js';
import { store } from '../state/store.js';
import { markConversationDeletedLocally } from '../utils/device-vault.js';
import { confirmDialog, esc, formatShortTime, icon, initials, openModal, showToast } from '../utils/dom.js';
import { openFindUsersModal, openQrScannerModal } from './profile-view.js';
import { refreshConversations } from './nav-actions.js';
export { refreshConversations };

/**
 * Chats List View:
 *  - Search by name, username, or ChatMail
 *  - Filter chips: All Chats, Unread, Favorites, Groups (+ Archived)
 *  - Long-press & multi-select options: Pin, Mute, Archive, Delete, Favorites
 */
export function renderChatsList(container, { onOpenChat }) {
  const { chatFilter, chatSearch, conversations, activeConversationId, selectedConversationIds } = store.state;
  const selecting = selectedConversationIds.size > 0;

  const filters = [
    { id: 'all', label: 'All Chats' },
    { id: 'unread', label: 'Unread' },
    { id: 'favorites', label: 'Favorites' },
    { id: 'groups', label: 'Groups' },
    { id: 'archived', label: 'Archived' },
  ];

  const rowsHtml = conversations.length
    ? conversations
        .map((conv) => {
          const isGroup = conv.type === 'group';
          const title = isGroup ? conv.group?.name || 'Group' : conv.peer?.displayName || 'ChatX User';
          const subIdentity = isGroup ? `${conv.group?.memberCount || 0} members` : conv.peer?.chatmail || '';
          const avatarUrl = isGroup ? conv.group?.avatarUrl : conv.peer?.avatarUrl;
          const isOnline = !isGroup && Boolean(conv.peer?.isOnline);
          const typing = conv.typingUsers && conv.typingUsers.length > 0;
          const lastText = typing
            ? `<span class="typing-text">Typing...</span>`
            : esc(conv.lastMessagePreview || 'No messages yet');
          const isSelected = selectedConversationIds.has(conv.id);
          const isActive = activeConversationId === conv.id;

          return `
            <div class="chat-row ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}" data-conv-id="${esc(conv.id)}">
              <div class="avatar-wrap">
                <div class="avatar">${avatarUrl ? `<img src="${esc(avatarUrl)}" alt=""/>` : esc(initials(title))}</div>
                ${isOnline ? '<span class="online-dot" title="Online"></span>' : ''}
              </div>
              <div class="chat-row-body">
                <div class="chat-row-top">
                  <div class="chat-name">${conv.isPinned ? '📌 ' : ''}${conv.isFavorite ? '★ ' : ''}${esc(title)}</div>
                  <div class="chat-time">${conv.lastMessageAt ? esc(formatShortTime(conv.lastMessageAt)) : ''}</div>
                </div>
                <div class="chat-mail-sub">${esc(subIdentity)}</div>
                <div class="chat-row-bottom">
                  <div class="chat-last-msg">${conv.isMuted ? '🔇 ' : ''}${lastText}</div>
                  ${conv.unreadCount > 0 ? `<span class="unread-badge">${conv.unreadCount}</span>` : ''}
                </div>
              </div>
            </div>
          `;
        })
        .join('')
    : `
      <div class="empty-state">
        <h3>No conversations here</h3>
        <p>${chatFilter === 'all' ? 'Tap Find Users or scan a QR code to start messaging on ChatX.' : 'No chats match this filter.'}</p>
        <button class="btn btn-primary btn-sm" id="btn-empty-find">Find Users</button>
      </div>
    `;

  container.innerHTML = `
    <div class="pane-scroll">
      ${
        selecting
          ? `
        <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;background:var(--cx-blue-soft)">
          <strong>${selectedConversationIds.size} selected</strong>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" data-batch="pin">Pin</button>
            <button class="btn btn-secondary btn-sm" data-batch="mute">Mute</button>
            <button class="btn btn-secondary btn-sm" data-batch="favorite">Favorite</button>
            <button class="btn btn-secondary btn-sm" data-batch="archive">Archive</button>
            <button class="btn btn-danger btn-sm" data-batch="delete">Delete</button>
            <button class="btn btn-ghost btn-sm" data-batch="clearSel">Cancel</button>
          </div>
        </div>
      `
          : ''
      }
      <div class="search-box">
        ${icon('search', 18)}
        <input type="text" id="chats-search-input" value="${esc(chatSearch)}" placeholder="Search name, username, or rahul@chatx..." />
      </div>
      <div class="chips-row">
        ${filters
          .map(
            (f) =>
              `<button class="chip ${chatFilter === f.id ? 'active' : ''}" data-filter="${f.id}">${esc(f.label)}</button>`,
          )
          .join('')}
      </div>
      <div id="chats-rows">${rowsHtml}</div>
    </div>
    <button class="fab-scanner" id="fab-qr-scanner" title="Scan QR Code" aria-label="Scan QR Code">
      ${icon('scan', 24)}
    </button>
  `;

  let searchTimer = null;
  container.querySelector('#chats-search-input').addEventListener('input', (e) => {
    const val = e.target.value;
    store.state.chatSearch = val;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => refreshConversations(), 200);
  });

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.patch({ chatFilter: btn.getAttribute('data-filter') }, 'filter');
      refreshConversations();
    });
  });

  container.querySelector('#btn-empty-find')?.addEventListener('click', () => openFindUsersModal(onOpenChat));
  container.querySelector('#fab-qr-scanner')?.addEventListener('click', () => openQrScannerModal(onOpenChat));

  // Long-press & click handlers
  container.querySelectorAll('[data-conv-id]').forEach((row) => {
    const convId = row.getAttribute('data-conv-id');
    let pressTimer = null;
    let longPressed = false;

    row.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        const conv = store.state.conversations.find((c) => c.id === convId);
        if (conv) openConversationContextMenu(conv);
      }, 520);
    });
    const cancelPress = () => clearTimeout(pressTimer);
    row.addEventListener('pointerup', cancelPress);
    row.addEventListener('pointercancel', cancelPress);
    row.addEventListener('pointermove', cancelPress);
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const conv = store.state.conversations.find((c) => c.id === convId);
      if (conv) openConversationContextMenu(conv);
    });

    row.addEventListener('click', () => {
      if (longPressed) return;
      if (store.state.selectedConversationIds.size > 0) {
        const next = new Set(store.state.selectedConversationIds);
        if (next.has(convId)) next.delete(convId);
        else next.add(convId);
        store.patch({ selectedConversationIds: next }, 'chats');
        return;
      }
      onOpenChat(convId);
    });
  });

  // Batch multi-select actions
  container.querySelectorAll('[data-batch]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const op = btn.getAttribute('data-batch');
      if (op === 'clearSel') {
        store.patch({ selectedConversationIds: new Set() }, 'chats');
        return;
      }
      const ids = Array.from(store.state.selectedConversationIds);
      if (op === 'delete') {
        const ok = await confirmDialog({
          title: 'Delete Selected Chats',
          message: `Remove ${ids.length} selected conversation(s) from your chat list?`,
          confirmText: 'Delete',
          danger: true,
        });
        if (!ok) return;
        const meId = store.state.me?.id;
        for (const id of ids) {
          await apiRequest(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (meId) await markConversationDeletedLocally(meId, id);
        }
      } else {
        for (const id of ids) {
          await apiRequest(`/api/conversations/${encodeURIComponent(id)}/${op}`, {
            method: 'POST',
            json: { enabled: true },
          });
        }
      }
      store.patch({ selectedConversationIds: new Set() }, 'chats');
      await refreshConversations();
      showToast('Updated selected chats', 'success');
    });
  });
}

function openConversationContextMenu(conv) {
  const title = conv.type === 'group' ? conv.group?.name : conv.peer?.displayName;
  openModal({
    title: title || 'Chat Options',
    contentHtml: `
      <div style="display:flex;flex-direction:column;gap:8px">
        <button class="btn btn-secondary" data-op="pin">${conv.isPinned ? 'Unpin Chat' : 'Pin Chat'}</button>
        <button class="btn btn-secondary" data-op="favorite">${conv.isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}</button>
        <button class="btn btn-secondary" data-op="mute">${conv.isMuted ? 'Unmute Chat' : 'Mute Chat'}</button>
        <button class="btn btn-secondary" data-op="archive">${conv.isArchived ? 'Unarchive Chat' : 'Archive Chat'}</button>
        <button class="btn btn-secondary" data-op="select">Select Multiple Chats</button>
        <button class="btn btn-danger" data-op="delete">Delete Chat</button>
      </div>
    `,
    onMount(card, close) {
      card.querySelectorAll('[data-op]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const op = btn.getAttribute('data-op');
          if (op === 'select') {
            const next = new Set(store.state.selectedConversationIds);
            next.add(conv.id);
            close();
            store.patch({ selectedConversationIds: next }, 'chats');
            return;
          }
          if (op === 'delete') {
            close();
            const ok = await confirmDialog({
              title: 'Delete Chat',
              message: 'Delete this chat from your list? The other person keeps their own copy.',
              confirmText: 'Delete',
              danger: true,
            });
            if (!ok) return;
            await apiRequest(`/api/conversations/${encodeURIComponent(conv.id)}`, { method: 'DELETE' });
            if (store.state.me?.id) await markConversationDeletedLocally(store.state.me.id, conv.id);
            if (store.state.activeConversationId === conv.id) {
              store.patch({ activeConversationId: null }, 'chats');
            }
            await refreshConversations();
            return;
          }
          const currentState =
            op === 'pin'
              ? conv.isPinned
              : op === 'favorite'
                ? conv.isFavorite
                : op === 'mute'
                  ? conv.isMuted
                  : conv.isArchived;
          await apiRequest(`/api/conversations/${encodeURIComponent(conv.id)}/${op}`, {
            method: 'POST',
            json: { enabled: !currentState },
          });
          close();
          await refreshConversations();
        });
      });
    },
  });
}
