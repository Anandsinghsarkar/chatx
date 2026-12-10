import { apiRequest } from '../api/client.js';
import { store } from '../state/store.js';
import { mergeAndSaveConversationMessages, saveDeviceConversations } from '../utils/device-vault.js';
import { showToast } from '../utils/dom.js';
import { ensureLocalMediaCached } from '../utils/media-cache.js';

let lastBackgroundVaultSyncAt = 0;

/**
 * Gently pre-caches messages and non-expired chat images for recent conversations into
 * local/internal phone storage so no data is lost after 24h cloud deletion.
 */
async function syncRecentChatsAndMediaToDevice(conversations) {
  const meId = store.state.me?.id;
  if (!meId || !Array.isArray(conversations) || conversations.length === 0) return;
  if (store.state.settings?.app?.mediaAutoDownload === false) return;
  const now = Date.now();
  if (now - lastBackgroundVaultSyncAt < 45_000) return;
  lastBackgroundVaultSyncAt = now;

  for (const conv of conversations.slice(0, 10)) {
    if (!conv?.id) continue;
    try {
      const res = await apiRequest(`/api/conversations/${encodeURIComponent(conv.id)}/messages?limit=40`);
      const merged = await mergeAndSaveConversationMessages(meId, conv.id, res.messages || []);
      store.state.messagesByConv.set(conv.id, merged);
      for (const m of merged.slice(-20)) {
        if (m?.type === 'image' && m.media && !m.media.expired && m.media.downloadUrl) {
          await ensureLocalMediaCached(m.media.id, m.media.downloadUrl, {
            filename: m.media.filename,
            mimeType: m.media.mimeType,
            saveToGallery: true,
          }).catch(() => {});
        }
      }
    } catch {
      // ignore transient background sync error
    }
  }
}

/**
 * Refreshes the user's conversation list matching the active filter/search,
 * merging with the persistent phone/device vault when viewing all chats.
 */
export async function refreshConversations() {
  try {
    const { chatFilter, chatSearch, me } = store.state;
    const res = await apiRequest(
      `/api/conversations?filter=${encodeURIComponent(chatFilter)}&q=${encodeURIComponent(chatSearch)}`,
    );
    let list = res.conversations || [];
    if (chatFilter === 'all' && !chatSearch && me?.id) {
      list = await saveDeviceConversations(me.id, list);
      syncRecentChatsAndMediaToDevice(list).catch(() => {});
    }
    store.patch({ conversations: list }, 'chats');
  } catch {
    // offline or transient failure — retain device-cached conversations already in store
  }
}

/**
 * Loads messages and pinned items for a conversation, merging with locally saved
 * device messages so history remains available after 24h cloud expiry.
 */
export async function loadMessages(conversationId, q = '') {
  try {
    const res = await apiRequest(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages?limit=60&q=${encodeURIComponent(q)}`,
    );
    const conv = store.state.conversations.find((c) => c.id === conversationId);
    if (conv && conv._lastReadAtSnapshot === undefined) {
      conv._lastReadAtSnapshot = res.lastReadAt || 0;
    }
    let msgs = res.messages || [];
    const meId = store.state.me?.id;
    if (!q && meId) {
      msgs = await mergeAndSaveConversationMessages(meId, conversationId, msgs);
    }
    store.state.messagesByConv.set(conversationId, msgs);
    store.state.pinnedByConv.set(conversationId, res.pinnedMessages || []);
    if (store.state.settings?.app?.mediaAutoDownload !== false) {
      for (const m of msgs.slice(-30)) {
        if (m?.type === 'image' && m.media && !m.media.expired && m.media.downloadUrl) {
          ensureLocalMediaCached(m.media.id, m.media.downloadUrl, {
            filename: m.media.filename,
            mimeType: m.media.mimeType,
            saveToGallery: true,
          }).catch(() => {});
        }
      }
    }
    await apiRequest(`/api/conversations/${encodeURIComponent(conversationId)}/read`, { method: 'POST' }).catch(() => {});
    store.emit('messages');
  } catch (err) {
    if (!store.state.messagesByConv.has(conversationId)) {
      showToast(err.message || 'Failed to load messages.', 'error');
    } else {
      store.emit('messages');
    }
  }
}

/**
 * Opens a direct or group conversation cleanly by object or ID,
 * ensuring the conversation exists in store.state.conversations before rendering ChatScreen.
 */
export async function openConversation(convOrId) {
  let conv = typeof convOrId === 'object' && convOrId ? convOrId : null;
  const convId = conv ? conv.id : convOrId;
  if (!convId) return;

  if (!conv && !store.state.conversations.some((c) => c.id === convId)) {
    const res = await apiRequest(`/api/conversations/${encodeURIComponent(convId)}`).catch(() => null);
    if (res?.conversation) conv = res.conversation;
  }

  let nextConvs = store.state.conversations;
  let resetFilters = false;
  if (conv) {
    const idx = nextConvs.findIndex((c) => c.id === conv.id);
    if (idx >= 0) {
      nextConvs = nextConvs.map((c, i) => (i === idx ? { ...c, ...conv } : c));
    } else {
      nextConvs = [conv, ...nextConvs];
      resetFilters = true;
    }
  }

  const patchData = {
    conversations: nextConvs,
    activeConversationId: convId,
    tab: 'chats',
    settingsOpen: false,
    adminOpen: false,
  };
  if (resetFilters) {
    patchData.chatFilter = 'all';
    patchData.chatSearch = '';
  }

  store.patch(patchData, 'nav');
  await loadMessages(convId);
  refreshConversations();
}
