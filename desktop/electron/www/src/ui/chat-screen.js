import { apiRequest, uploadImageFile } from '../api/client.js';
import { store } from '../state/store.js';
import {
  confirmDialog,
  copyText,
  esc,
  formatBytes,
  formatFullTimestamp,
  formatLastSeen,
  formatShortTime,
  icon,
  initials,
  openModal,
  saveBlobDownload,
  shareFileBlob,
  showToast,
} from '../utils/dom.js';
import { deleteLocalMedia, ensureLocalMediaCached, getCachedMediaObjectUrl, getLocalMediaRecord, saveLocalMedia } from '../utils/media-cache.js';
import { deleteMessageLocally, markConversationClearedLocally } from '../utils/device-vault.js';
import { callManager } from '../webrtc/call-manager.js';
import { loadMessages, openConversation, refreshConversations } from './nav-actions.js';
import { openGroupProfileModal } from './groups-view.js';
import { openPublicProfileModal } from './profile-view.js';
export { loadMessages };

const REACTION_CHOICES = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/**
 * Individual Chat Screen with realtime messaging, receipts, typing indicator,
 * reply, forward, edit, delete for me/everyone, reactions, star, pin, search,
 * disappearing messages, unread divider, 24h image expiry + local IndexedDB persistence,
 * and Chat Three-Dot Menu (Clear Chat, Block User, Export Chat TXT, Favorites).
 */
export function renderChatScreen(container, { onBack }) {
  const convId = store.state.activeConversationId;
  const conv = store.state.conversations.find((c) => c.id === convId);
  if (!conv) {
    container.innerHTML = `
      <div class="empty-state" style="margin:auto">
        <img src="/icons/chatx-logo.svg" width="56" height="56" alt="ChatX"/>
        <h3>Select a conversation</h3>
        <p>Choose a chat from the left or find a user by their ChatMail (e.g. rahul@chatx).</p>
      </div>
    `;
    return;
  }

  const me = store.state.me;
  const isGroup = conv.type === 'group';
  const title = isGroup ? conv.group?.name || 'Group' : conv.peer?.displayName || 'User';
  const subtitleMail = isGroup ? `${conv.group?.memberCount || 0} members` : conv.peer?.chatmail || '';
  const avatarUrl = isGroup ? conv.group?.avatarUrl : conv.peer?.avatarUrl;
  const wallpaper = store.state.settings?.app?.chatWallpaper || 'default';

  const typingActive = conv.typingUsers && conv.typingUsers.length > 0;
  let activityHtml;
  if (typingActive) {
    const names = conv.typingUsers.map((t) => esc(t.displayName)).join(', ');
    activityHtml = `<span class="typing-text">${isGroup ? `${names} typing...` : 'Typing...'}</span>`;
  } else if (isGroup) {
    activityHtml = `<span>${conv.group?.whoCanSend === 'admins' ? 'Admins only can send' : 'Group chat'}</span>`;
  } else if (conv.peer?.presenceHidden) {
    activityHtml = `<span>${esc(subtitleMail)}</span>`;
  } else if (conv.peer?.isOnline) {
    activityHtml = `<span class="online-pill-dot"></span><span class="status-online">Online</span>`;
  } else {
    activityHtml = `<span>${esc(formatLastSeen(conv.peer?.lastSeenAt))}</span>`;
  }

  const messages = store.state.messagesByConv.get(convId) || [];
  const pinnedList = store.state.pinnedByConv.get(convId) || [];
  const lastReadAt = conv._lastReadAtSnapshot || 0;

  let replyTarget = conv._replyTarget || null;
  let editingMsg = conv._editingMsg || null;
  let selectedMsgIds = conv._selectedMsgIds || new Set();
  let searchOpen = Boolean(conv._searchOpen);
  let searchQuery = conv._searchQuery || '';
  let menuOpen = false;
  let typingTimeout = null;
  let isCurrentlyTyping = false;

  // Build messages HTML with Unread Divider
  let dividerInserted = false;
  const msgsHtml = messages.length
    ? messages
        .map((m) => {
          const isMe = m.senderId === me?.id;
          let dividerHtml = '';
          if (
            !dividerInserted &&
            !isMe &&
            lastReadAt > 0 &&
            m.createdAt > lastReadAt &&
            messages.some((prev) => prev.createdAt <= lastReadAt)
          ) {
            dividerInserted = true;
            dividerHtml = `<div class="unread-divider">Unread Messages</div>`;
          }

          const ticks = isMe
            ? m.status === 'read'
              ? `<span class="tick-read">✓✓</span>`
              : m.status === 'delivered'
                ? `<span>✓✓</span>`
                : `<span>✓</span>`
            : '';

          let mediaHtml = '';
          if (m.type === 'image' && m.media && !m.deletedForEveryone) {
            if (m.media.expired) {
              mediaHtml = `
                <div class="msg-expired-box" data-local-media="${esc(m.media.id)}" data-filename="${esc(m.media.filename)}">
                  <div><strong>Image Expired</strong></div>
                  <div style="font-size:0.78rem">${esc(m.media.filename)} · Deleted from cloud after 24h</div>
                  <div class="local-copy-slot"></div>
                </div>
              `;
            } else {
              mediaHtml = `
                <div style="margin-bottom:4px">
                  <img class="msg-image" src="${esc(m.media.downloadUrl)}" alt="${esc(m.media.filename)}" data-preview-url="${esc(m.media.downloadUrl)}" data-media-id="${esc(m.media.id)}" data-auto-cache-id="${esc(m.media.id)}" data-auto-cache-url="${esc(m.media.downloadUrl)}" data-auto-cache-fname="${esc(m.media.filename)}" data-auto-cache-mime="${esc(m.media.mimeType || 'image/jpeg')}" />
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:0.74rem;opacity:0.85">
                    <span>${esc(m.media.filename)} (${formatBytes(m.media.sizeBytes)})</span>
                    <button class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:0.74rem" data-save-local="${esc(m.media.id)}" data-url="${esc(m.media.downloadUrl)}" data-fname="${esc(m.media.filename)}">Save Local Copy</button>
                    <button class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:0.74rem" data-share-local="${esc(m.media.id)}" data-url="${esc(m.media.downloadUrl)}" data-fname="${esc(m.media.filename)}" data-mime="${esc(m.media.mimeType || 'image/jpeg')}">Share</button>
                  </div>
                </div>
              `;
            }
          }

          const reactionsHtml = m.reactions?.length
            ? `<div class="msg-reactions-row">${m.reactions
                .map(
                  (rx) =>
                    `<button class="reaction-pill ${rx.reactedByMe ? 'mine' : ''}" data-react-msg="${esc(m.id)}" data-emoji="${esc(rx.emoji)}">${esc(rx.emoji)} ${rx.count}</button>`,
                )
                .join('')}</div>`
            : '';

          return `
            ${dividerHtml}
            <div class="msg-row ${isMe ? 'me' : 'other'} ${selectedMsgIds.has(m.id) ? 'selected' : ''}" data-msg-id="${esc(m.id)}">
              <div class="msg-bubble">
                ${isGroup && !isMe ? `<div class="msg-sender-label">${esc(m.senderName)}</div>` : ''}
                ${m.forwarded ? `<div style="font-size:0.72rem;opacity:0.75;margin-bottom:3px">↪ Forwarded</div>` : ''}
                ${
                  m.replyTo
                    ? `<div class="msg-reply-box"><strong>${esc(m.replyTo.senderName)}</strong>: ${esc(m.replyTo.body)}</div>`
                    : ''
                }
                ${mediaHtml}
                ${m.body ? `<div>${esc(m.body)}</div>` : ''}
                <div class="msg-meta">
                  ${m.isStarred ? '<span>★</span>' : ''}
                  ${m.isPinned ? '<span>📌</span>' : ''}
                  ${m.editedAt ? '<span>edited</span>' : ''}
                  <span>${esc(formatShortTime(m.createdAt))}</span>
                  ${ticks}
                </div>
              </div>
              ${reactionsHtml}
            </div>
          `;
        })
        .join('')
    : `<div class="empty-state" style="margin:auto"><p>No messages yet. Say hello!</p></div>`;

  container.innerHTML = `
    <div class="chat-screen" data-wallpaper="${esc(wallpaper)}">
      <div class="chat-header">
        <button class="icon-btn icon-btn-dark" id="chat-back-btn" aria-label="Back">${icon('back')}</button>
        <div class="avatar-wrap" style="width:40px;height:40px;cursor:pointer" id="chat-header-avatar">
          <div class="avatar">${avatarUrl ? `<img src="${esc(avatarUrl)}" alt=""/>` : esc(initials(title))}</div>
          ${!isGroup && conv.peer?.isOnline ? '<span class="online-dot"></span>' : ''}
        </div>
        <div class="chat-header-info" id="chat-header-info">
          <div class="chat-header-title">${esc(title)}</div>
          <div class="chat-header-sub">
            <span>${esc(subtitleMail)}</span>
            <span>·</span>
            ${activityHtml}
          </div>
        </div>
        <button class="icon-btn icon-btn-dark" id="chat-audio-call" title="Audio Call" aria-label="Audio Call">${icon('calls')}</button>
        <button class="icon-btn icon-btn-dark" id="chat-video-call" title="Video Call" aria-label="Video Call">${icon('video')}</button>
        <div style="position:relative">
          <button class="icon-btn icon-btn-dark" id="chat-menu-btn" aria-label="Chat Menu">${icon('dots')}</button>
          <div class="dropdown-menu hidden" id="chat-dropdown">
            <button class="dropdown-item" data-cmenu="clear">Clear Chat</button>
            ${!isGroup ? `<button class="dropdown-item danger" data-cmenu="block">${conv.peer?.blockedByMe ? 'Unblock User' : 'Block User'}</button>` : ''}
            <button class="dropdown-item" data-cmenu="export">Export Chat (TXT)</button>
            <button class="dropdown-item" data-cmenu="favorite">${conv.isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}</button>
            <hr style="border:none;border-top:1px solid var(--cx-border);margin:4px 0"/>
            <button class="dropdown-item" data-cmenu="search">Search Messages</button>
            <button class="dropdown-item" data-cmenu="disappearing">Disappearing Messages (${conv.disappearingSeconds ? `${Math.round(conv.disappearingSeconds / 3600)}h` : 'Off'})</button>
            <button class="dropdown-item" data-cmenu="starred">Starred Messages</button>
          </div>
        </div>
      </div>

      ${
        selectedMsgIds.size > 0
          ? `
        <div class="pinned-banner" style="background:var(--cx-blue-soft)">
          <strong>${selectedMsgIds.size} selected</strong>
          <div style="display:flex;gap:6px">
            <button class="btn btn-secondary btn-sm" id="ms-copy">Copy</button>
            <button class="btn btn-secondary btn-sm" id="ms-forward">Forward</button>
            <button class="btn btn-danger btn-sm" id="ms-delete">Delete</button>
            <button class="btn btn-ghost btn-sm" id="ms-cancel">Cancel</button>
          </div>
        </div>
      `
          : ''
      }

      ${
        pinnedList.length > 0
          ? `
        <div class="pinned-banner">
          <span>📌 <strong>${esc(pinnedList[0].senderName)}:</strong> ${esc(pinnedList[0].body)}</span>
          <button class="btn btn-ghost btn-sm" id="unpin-top-btn">Unpin</button>
        </div>
      `
          : ''
      }

      ${
        searchOpen
          ? `
        <div class="pinned-banner">
          <input class="input" id="msg-search-box" value="${esc(searchQuery)}" placeholder="Search messages in this chat..." style="padding:6px 10px" />
          <button class="btn btn-ghost btn-sm" id="msg-search-close">Close</button>
        </div>
      `
          : ''
      }

      <div class="messages-list" id="messages-scroll">${msgsHtml}</div>

      <div class="chat-composer-bar">
        ${
          replyTarget
            ? `
          <div class="composer-context">
            <span>Replying to <strong>${esc(replyTarget.senderName)}</strong>: ${esc(replyTarget.body || 'Photo')}</span>
            <button class="btn btn-ghost btn-sm" id="cancel-reply">✕</button>
          </div>
        `
            : editingMsg
              ? `
          <div class="composer-context">
            <span>Editing message</span>
            <button class="btn btn-ghost btn-sm" id="cancel-edit">✕</button>
          </div>
        `
              : ''
        }
        <form class="composer-row" id="chat-send-form">
          <label class="icon-btn icon-btn-dark" title="Send Image (JPG, PNG, WEBP · auto-optimized)" style="cursor:pointer">
            ${icon('image')}
            <input type="file" id="chat-image-input" accept="image/*" class="hidden" />
          </label>
          <input class="input" id="chat-text-input" type="text" autocomplete="off"
                 value="${editingMsg ? esc(editingMsg.body) : ''}"
                 placeholder="${editingMsg ? 'Edit message...' : 'Message on ChatX...'}" />
          <button class="btn btn-primary" type="submit" aria-label="Send">${icon('send', 18)}</button>
        </form>
      </div>
    </div>
  `;

  // Scroll to bottom
  const listEl = container.querySelector('#messages-scroll');
  listEl.scrollTop = listEl.scrollHeight;

  // Hydrate & auto-save active chat images to phone internal storage so they work offline & after 24h cloud expiry
  const autoSaveMedia = store.state.settings?.app?.mediaAutoDownload !== false;
  container.querySelectorAll('[data-auto-cache-id]').forEach(async (img) => {
    const mediaId = img.getAttribute('data-auto-cache-id');
    const url = img.getAttribute('data-auto-cache-url');
    const fname = img.getAttribute('data-auto-cache-fname');
    const mime = img.getAttribute('data-auto-cache-mime');
    let localUrl = await getCachedMediaObjectUrl(mediaId).catch(() => '');
    if (!localUrl && autoSaveMedia) {
      const rec = await ensureLocalMediaCached(mediaId, url, { filename: fname, mimeType: mime, saveToGallery: true }).catch(() => null);
      if (rec?.blob) {
        localUrl = await getCachedMediaObjectUrl(mediaId).catch(() => '');
      }
    }
    if (localUrl) {
      img.src = localUrl;
      img.setAttribute('data-preview-url', localUrl);
      const btn = img.parentElement?.querySelector(`[data-save-local="${CSS.escape(mediaId)}"]`);
      if (btn) btn.textContent = window.ChatXNative ? 'Saved in Phone Storage ✓' : 'Saved on Device ✓';
    }
  });

  // Hydrate locally cached downloaded copies for expired images
  container.querySelectorAll('[data-local-media]').forEach(async (box) => {
    const mediaId = box.getAttribute('data-local-media');
    const rec = await getLocalMediaRecord(mediaId).catch(() => null);
    if (rec?.blob) {
      const url = URL.createObjectURL(rec.blob);
      const slot = box.querySelector('.local-copy-slot');
      slot.innerHTML = `
        <div style="margin-top:8px">
          <div style="font-size:0.75rem;color:var(--cx-green);margin-bottom:4px">Saved locally on this device</div>
          <img class="msg-image" src="${url}" alt="${esc(rec.filename)}" />
          <button class="btn btn-ghost btn-sm" style="color:var(--cx-red);padding:2px 6px" data-del-local="${esc(mediaId)}">Delete Local Copy</button>
        </div>
      `;
      slot.querySelector('[data-del-local]')?.addEventListener('click', async () => {
        await deleteLocalMedia(mediaId);
        renderChatScreen(container, { onBack });
      });
    }
  });

  // Back & Header info
  container.querySelector('#chat-back-btn').addEventListener('click', onBack);
  const openInfo = () => {
    if (isGroup && conv.group) {
      openGroupProfileModal(conv.group.id, () => loadMessages(convId));
    } else if (conv.peer) {
      openPublicProfileModal(conv.peer.id, openConversation);
    }
  };
  container.querySelector('#chat-header-avatar').addEventListener('click', openInfo);
  container.querySelector('#chat-header-info').addEventListener('click', openInfo);

  // Calls
  container.querySelector('#chat-audio-call').addEventListener('click', () => {
    if (isGroup && conv.group) callManager.startOrJoinGroupCall(conv.group, 'audio');
    else if (conv.peer) callManager.startDirectCall(conv.peer, 'audio', convId);
  });
  container.querySelector('#chat-video-call').addEventListener('click', () => {
    if (isGroup && conv.group) callManager.startOrJoinGroupCall(conv.group, 'video');
    else if (conv.peer) callManager.startDirectCall(conv.peer, 'video', convId);
  });

  // Chat Three-Dot Menu
  const dropdown = container.querySelector('#chat-dropdown');
  container.querySelector('#chat-menu-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    dropdown.classList.toggle('hidden', !menuOpen);
  });
  document.addEventListener(
    'click',
    () => {
      if (menuOpen) {
        menuOpen = false;
        dropdown.classList.add('hidden');
      }
    },
    { once: true },
  );

  container.querySelectorAll('[data-cmenu]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const op = btn.getAttribute('data-cmenu');
      if (op === 'clear') {
        const ok = await confirmDialog({
          title: 'Clear Chat',
          message: 'Clear all messages from your view of this conversation? The other user keeps their chat.',
          confirmText: 'Clear Chat',
          danger: true,
        });
        if (!ok) return;
        await apiRequest(`/api/conversations/${encodeURIComponent(convId)}/clear`, { method: 'POST' });
        if (me?.id) await markConversationClearedLocally(me.id, convId);
        await loadMessages(convId);
        await refreshConversations();
        showToast('Chat cleared for you', 'success');
      } else if (op === 'block' && conv.peer) {
        const blocked = conv.peer.blockedByMe;
        const ok = await confirmDialog({
          title: blocked ? 'Unblock User' : 'Block User',
          message: blocked
            ? `Unblock ${conv.peer.displayName}?`
            : `Block ${conv.peer.displayName}? They will not be able to message or call you.`,
          confirmText: blocked ? 'Unblock' : 'Block',
          danger: !blocked,
        });
        if (!ok) return;
        await apiRequest(`/api/users/${encodeURIComponent(conv.peer.id)}/block`, {
          method: blocked ? 'DELETE' : 'POST',
        });
        await refreshConversations();
        showToast(blocked ? 'User unblocked' : 'User blocked', 'success');
      } else if (op === 'export') {
        const res = await apiRequest(`/api/conversations/${encodeURIComponent(convId)}/export`);
        const blob = await res.blob();
        await saveBlobDownload(blob, `chatx-export-${convId.slice(0, 8)}.txt`, 'text/plain');
        showToast('Chat exported as TXT', 'success');
      } else if (op === 'favorite') {
        await apiRequest(`/api/conversations/${encodeURIComponent(convId)}/favorite`, {
          method: 'POST',
          json: { enabled: !conv.isFavorite },
        });
        await refreshConversations();
      } else if (op === 'search') {
        conv._searchOpen = true;
        renderChatScreen(container, { onBack });
      } else if (op === 'disappearing') {
        openDisappearingModal(conv, () => refreshConversations());
      } else if (op === 'starred') {
        openStarredModal();
      }
    });
  });

  // Search messages in chat
  container.querySelector('#msg-search-close')?.addEventListener('click', () => {
    conv._searchOpen = false;
    conv._searchQuery = '';
    loadMessages(convId);
  });
  let searchDebounce = null;
  container.querySelector('#msg-search-box')?.addEventListener('input', (e) => {
    conv._searchQuery = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => loadMessages(convId, conv._searchQuery), 220);
  });

  // Unpin top pinned message
  container.querySelector('#unpin-top-btn')?.addEventListener('click', async () => {
    if (!pinnedList[0]) return;
    await apiRequest(`/api/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(pinnedList[0].id)}/pin`, {
      method: 'POST',
      json: { pinned: false },
    });
    await loadMessages(convId);
  });

  // Save local copy button
  container.querySelectorAll('[data-save-local]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mediaId = btn.getAttribute('data-save-local');
      const url = btn.getAttribute('data-url');
      const fname = btn.getAttribute('data-fname');
      try {
        const resp = await fetch(url);
        const blob = await resp.blob();
        await saveLocalMedia(mediaId, blob, { filename: fname });
        showToast('Saved locally (persists after 24h cloud expiry)', 'success');
      } catch {
        showToast('Could not save local copy.', 'error');
      }
    });
  });

  // Share local or remote image
  container.querySelectorAll('[data-share-local]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mediaId = btn.getAttribute('data-share-local');
      const url = btn.getAttribute('data-url');
      const filename = btn.getAttribute('data-fname') || 'chatx-photo.jpg';
      const mimeType = btn.getAttribute('data-mime') || 'image/jpeg';
      try {
        const resolved = await resolveMediaBlob({ id: mediaId, downloadUrl: url, filename, mimeType });
        if (!resolved?.blob) throw new Error('Photo unavailable');
        await shareFileBlob({
          title: 'Share ChatX Photo',
          filename: resolved.filename,
          mimeType: resolved.mimeType,
          blob: resolved.blob,
          text: 'Shared from ChatX',
        });
      } catch {
        showToast('Could not share photo.', 'error');
      }
    });
  });

  // Message click -> reaction / action menu or multi-select
  container.querySelectorAll('[data-msg-id]').forEach((row) => {
    const msgId = row.getAttribute('data-msg-id');
    const msg = messages.find((x) => x.id === msgId);
    if (!msg) return;

    row.addEventListener('click', (e) => {
      if (
        e.target.closest('[data-react-msg]') ||
        e.target.closest('[data-save-local]') ||
        e.target.closest('[data-share-local]') ||
        e.target.closest('[data-del-local]')
      ) {
        return;
      }
      if (selectedMsgIds.size > 0) {
        if (selectedMsgIds.has(msgId)) selectedMsgIds.delete(msgId);
        else selectedMsgIds.add(msgId);
        conv._selectedMsgIds = selectedMsgIds;
        renderChatScreen(container, { onBack });
        return;
      }
      openMessageActionsModal(conv, msg, {
        onReply: () => {
          conv._replyTarget = msg;
          conv._editingMsg = null;
          renderChatScreen(container, { onBack });
        },
        onEdit: () => {
          conv._editingMsg = msg;
          conv._replyTarget = null;
          renderChatScreen(container, { onBack });
        },
        onSelectMulti: () => {
          selectedMsgIds.add(msgId);
          conv._selectedMsgIds = selectedMsgIds;
          renderChatScreen(container, { onBack });
        },
        onRefresh: () => loadMessages(convId),
      });
    });
  });

  // Reaction pills quick toggle
  container.querySelectorAll('[data-react-msg]').forEach((pill) => {
    pill.addEventListener('click', async () => {
      const msgId = pill.getAttribute('data-react-msg');
      const emoji = pill.getAttribute('data-emoji');
      await apiRequest(`/api/messages/${encodeURIComponent(msgId)}/react`, {
        method: 'POST',
        json: { emoji },
      });
      await loadMessages(convId);
    });
  });

  // Multi-select message bar
  container.querySelector('#ms-cancel')?.addEventListener('click', () => {
    conv._selectedMsgIds = new Set();
    renderChatScreen(container, { onBack });
  });
  container.querySelector('#ms-copy')?.addEventListener('click', async () => {
    const text = messages
      .filter((m) => selectedMsgIds.has(m.id))
      .map((m) => `${m.senderName}: ${m.body}`)
      .join('\n');
    await copyText(text);
    conv._selectedMsgIds = new Set();
    renderChatScreen(container, { onBack });
    showToast('Copied selected messages', 'success');
  });
  container.querySelector('#ms-forward')?.addEventListener('click', () => {
    const firstId = Array.from(selectedMsgIds)[0];
    if (firstId) openForwardModal(firstId, () => {
      conv._selectedMsgIds = new Set();
      renderChatScreen(container, { onBack });
    });
  });
  container.querySelector('#ms-delete')?.addEventListener('click', async () => {
    for (const mid of selectedMsgIds) {
      await apiRequest(`/api/messages/${encodeURIComponent(mid)}?mode=me`, { method: 'DELETE' });
      if (me?.id) await deleteMessageLocally(me.id, convId, mid);
    }
    conv._selectedMsgIds = new Set();
    await loadMessages(convId);
  });

  // Composer cancel buttons
  container.querySelector('#cancel-reply')?.addEventListener('click', () => {
    conv._replyTarget = null;
    renderChatScreen(container, { onBack });
  });
  container.querySelector('#cancel-edit')?.addEventListener('click', () => {
    conv._editingMsg = null;
    renderChatScreen(container, { onBack });
  });

  // Typing indicator broadcast
  const inputEl = container.querySelector('#chat-text-input');
  inputEl.addEventListener('input', () => {
    if (!isCurrentlyTyping) {
      isCurrentlyTyping = true;
      apiRequest(`/api/conversations/${encodeURIComponent(convId)}/typing`, {
        method: 'POST',
        json: { isTyping: true },
      }).catch(() => {});
    }
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      isCurrentlyTyping = false;
      apiRequest(`/api/conversations/${encodeURIComponent(convId)}/typing`, {
        method: 'POST',
        json: { isTyping: false },
      }).catch(() => {});
    }, 2500);
  });

  // Image upload & send
  container.querySelector('#chat-image-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      showToast('Sending photo...', 'info', 2500);
      const uploaded = await uploadImageFile(file, { purpose: 'chat_image', conversationId: convId });
      const savedFile = uploaded.preparedFile || file;
      await saveLocalMedia(uploaded.mediaId, savedFile, {
        filename: savedFile.name || 'chat-image.jpg',
        mimeType: savedFile.type || 'image/jpeg',
        saveToGallery: true,
      }).catch(() => {});
      await apiRequest(`/api/conversations/${encodeURIComponent(convId)}/messages`, {
        method: 'POST',
        json: {
          type: 'image',
          body: '',
          mediaId: uploaded.mediaId,
          replyToMessageId: conv._replyTarget?.id || null,
        },
      });
      conv._replyTarget = null;
      await loadMessages(convId);
      await refreshConversations();
    } catch (err) {
      showToast(err.message || 'Failed to send photo.', 'error');
    } finally {
      e.target.value = '';
    }
  });

  // Send / Edit text message
  container.querySelector('#chat-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = inputEl.value.trim();
    if (!text) return;

    if (isCurrentlyTyping) {
      isCurrentlyTyping = false;
      clearTimeout(typingTimeout);
      apiRequest(`/api/conversations/${encodeURIComponent(convId)}/typing`, {
        method: 'POST',
        json: { isTyping: false },
      }).catch(() => {});
    }

    try {
      if (conv._editingMsg) {
        await apiRequest(`/api/messages/${encodeURIComponent(conv._editingMsg.id)}`, {
          method: 'PATCH',
          json: { body: text },
        });
        conv._editingMsg = null;
      } else {
        await apiRequest(`/api/conversations/${encodeURIComponent(convId)}/messages`, {
          method: 'POST',
          json: {
            type: 'text',
            body: text,
            replyToMessageId: conv._replyTarget?.id || null,
          },
        });
        conv._replyTarget = null;
      }
      inputEl.value = '';
      await loadMessages(convId);
      await refreshConversations();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function resolveMediaBlob(media) {
  if (!media?.id) return null;
  const rec = await getLocalMediaRecord(media.id).catch(() => null);
  if (rec?.blob) {
    return {
      blob: rec.blob,
      filename: rec.filename || media.filename || 'chatx-photo.jpg',
      mimeType: rec.mimeType || media.mimeType || 'image/jpeg',
    };
  }
  if (media.downloadUrl && !media.expired) {
    const resp = await fetch(media.downloadUrl);
    if (resp.ok) {
      const blob = await resp.blob();
      return {
        blob,
        filename: media.filename || 'chatx-photo.jpg',
        mimeType: media.mimeType || blob.type || 'image/jpeg',
      };
    }
  }
  return null;
}

function openMessageActionsModal(conv, msg, { onReply, onEdit, onSelectMulti, onRefresh }) {
  const me = store.state.me;
  const isMe = msg.senderId === me?.id;
  const isAdmin = conv.type === 'group' && (conv.group?.myRole === 'owner' || conv.group?.myRole === 'admin');

  openModal({
    title: 'Message Actions',
    contentHtml: `
      <div style="display:flex;justify-content:space-around;margin-bottom:14px">
        ${REACTION_CHOICES.map((em) => `<button class="btn btn-secondary btn-sm" style="font-size:1.2rem" data-pick-react="${em}">${em}</button>`).join('')}
      </div>
      <div style="font-size:0.82rem;color:var(--cx-text-muted);margin-bottom:12px">
        Sent: ${esc(formatFullTimestamp(msg.createdAt))}
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${!msg.deletedForEveryone ? `<button class="btn btn-secondary" data-act="reply">Reply</button>` : ''}
        ${!msg.deletedForEveryone ? `<button class="btn btn-secondary" data-act="forward">Forward</button>` : ''}
        ${msg.type === 'image' && msg.media && !msg.deletedForEveryone ? `<button class="btn btn-secondary" data-act="share-media">Share Photo</button>` : ''}
        ${msg.type === 'image' && msg.media && !msg.deletedForEveryone ? `<button class="btn btn-secondary" data-act="save-media">Save Photo to Device</button>` : ''}
        ${isMe && msg.type === 'text' && !msg.deletedForEveryone ? `<button class="btn btn-secondary" data-act="edit">Edit Message</button>` : ''}
        ${msg.body ? `<button class="btn btn-secondary" data-act="copy">Copy Text</button>` : ''}
        <button class="btn btn-secondary" data-act="star">${msg.isStarred ? 'Unstar Message' : 'Star Message'}</button>
        ${!msg.deletedForEveryone ? `<button class="btn btn-secondary" data-act="pin">${msg.isPinned ? 'Unpin Message' : 'Pin Message'}</button>` : ''}
        <button class="btn btn-secondary" data-act="select">Select Multiple</button>
        <button class="btn btn-danger" data-act="del-me">Delete for Me</button>
        ${(isMe || isAdmin) && !msg.deletedForEveryone ? `<button class="btn btn-danger" data-act="del-all">Delete for Everyone</button>` : ''}
      </div>
    `,
    onMount(card, close) {
      card.querySelectorAll('[data-pick-react]').forEach((b) => {
        b.addEventListener('click', async () => {
          await apiRequest(`/api/messages/${encodeURIComponent(msg.id)}/react`, {
            method: 'POST',
            json: { emoji: b.getAttribute('data-pick-react') },
          });
          close();
          await onRefresh();
        });
      });

      card.querySelectorAll('[data-act]').forEach((b) => {
        b.addEventListener('click', async () => {
          const act = b.getAttribute('data-act');
          if (act === 'reply') { close(); onReply(); return; }
          if (act === 'edit') { close(); onEdit(); return; }
          if (act === 'select') { close(); onSelectMulti(); return; }
          if (act === 'forward') { close(); openForwardModal(msg.id, onRefresh); return; }
          if (act === 'copy') {
            await copyText(msg.body || '');
            close();
            showToast('Copied to clipboard', 'success');
            return;
          }
          if (act === 'share-media') {
            const resolved = await resolveMediaBlob(msg.media);
            close();
            if (!resolved?.blob) {
              showToast('Photo unavailable to share', 'error');
              return;
            }
            await shareFileBlob({
              title: 'Share ChatX Photo',
              filename: resolved.filename,
              mimeType: resolved.mimeType,
              blob: resolved.blob,
              text: 'Shared from ChatX',
            });
            return;
          }
          if (act === 'save-media') {
            const resolved = await resolveMediaBlob(msg.media);
            close();
            if (!resolved?.blob) {
              showToast('Photo unavailable to save', 'error');
              return;
            }
            await saveBlobDownload(resolved.blob, resolved.filename, resolved.mimeType);
            showToast('Saved photo to device', 'success');
            return;
          }
          if (act === 'star') {
            await apiRequest(`/api/messages/${encodeURIComponent(msg.id)}/star`, {
              method: 'POST',
              json: { starred: !msg.isStarred },
            });
          } else if (act === 'pin') {
            await apiRequest(`/api/conversations/${encodeURIComponent(conv.id)}/messages/${encodeURIComponent(msg.id)}/pin`, {
              method: 'POST',
              json: { pinned: !msg.isPinned },
            });
          } else if (act === 'del-me') {
            await apiRequest(`/api/messages/${encodeURIComponent(msg.id)}?mode=me`, { method: 'DELETE' });
            if (me?.id) await deleteMessageLocally(me.id, conv.id, msg.id);
          } else if (act === 'del-all') {
            await apiRequest(`/api/messages/${encodeURIComponent(msg.id)}?mode=everyone`, { method: 'DELETE' });
            if (me?.id) await deleteMessageLocally(me.id, conv.id, msg.id);
          }
          close();
          await onRefresh();
          await refreshConversations();
        });
      });
    },
  });
}

function openForwardModal(messageId, onDone) {
  const convs = store.state.conversations;
  openModal({
    title: 'Forward Message',
    contentHtml: `
      <form id="forward-form">
        <div style="max-height:280px;overflow-y:auto;margin-bottom:12px">
          ${convs
            .map((c) => {
              const label = c.type === 'group' ? c.group?.name : `${c.peer?.displayName} (${c.peer?.chatmail})`;
              return `<label class="setting-row"><input type="checkbox" name="targets" value="${esc(c.id)}" /> <span>${esc(label)}</span></label>`;
            })
            .join('')}
        </div>
        <button class="btn btn-primary btn-block" type="submit">Forward</button>
      </form>
    `,
    onMount(card, close) {
      card.querySelector('#forward-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const selected = Array.from(card.querySelectorAll('input[name="targets"]:checked')).map((el) => el.value);
        if (!selected.length) return;
        try {
          await apiRequest(`/api/messages/${encodeURIComponent(messageId)}/forward`, {
            method: 'POST',
            json: { targetConversationIds: selected },
          });
          showToast('Message forwarded', 'success');
          close();
          await refreshConversations();
          if (onDone) onDone();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

function openDisappearingModal(conv, onDone) {
  const opts = [
    { label: 'Off', val: 0 },
    { label: '1 Hour', val: 3600 },
    { label: '24 Hours', val: 86400 },
    { label: '7 Days', val: 604800 },
    { label: '30 Days', val: 2592000 },
  ];
  openModal({
    title: 'Disappearing Messages',
    contentHtml: `
      <p style="color:var(--cx-text-muted);margin-top:0">New messages in this chat will automatically disappear after the selected time.</p>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${opts
          .map(
            (o) =>
              `<button class="btn ${conv.disappearingSeconds === o.val ? 'btn-primary' : 'btn-secondary'}" data-sec="${o.val}">${o.label}</button>`,
          )
          .join('')}
      </div>
    `,
    onMount(card, close) {
      card.querySelectorAll('[data-sec]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await apiRequest(`/api/conversations/${encodeURIComponent(conv.id)}/disappearing`, {
              method: 'POST',
              json: { seconds: Number(b.getAttribute('data-sec')) },
            });
            showToast('Disappearing timer updated', 'success');
            close();
            if (onDone) onDone();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    },
  });
}

async function openStarredModal() {
  try {
    const res = await apiRequest('/api/messages/starred');
    openModal({
      title: 'Starred Messages',
      contentHtml: res.messages.length
        ? res.messages
            .map(
              (m) => `
            <div class="card">
              <div style="font-size:0.8rem;color:var(--cx-blue);font-weight:700">${esc(m.senderName)} · ${esc(formatFullTimestamp(m.createdAt))}</div>
              <div style="margin-top:4px">${esc(m.body || '[Photo]')}</div>
            </div>
          `,
            )
            .join('')
        : '<div class="empty-state">No starred messages yet.</div>',
    });
  } catch (err) {
    showToast(err.message, 'error');
  }
}
