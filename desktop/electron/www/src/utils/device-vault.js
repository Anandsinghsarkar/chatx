/**
 * IndexedDB persistent local device vault for ChatX.
 * Automatically saves user profiles, conversations, delivered messages, and status metadata
 * on the user's phone/browser storage so chat history remains available locally even after
 * ephemeral cloud objects/messages expire and delete from Hugging Face after 24 hours.
 */

const VAULT_DB_NAME = 'chatx_device_vault_v1';
const VAULT_STORE = 'records';
let persistRequested = false;

function requestPersistentQuotaOnce() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    // ignore
  }
}

function getNativeBridge() {
  return typeof window !== 'undefined' ? window.ChatXNative || null : null;
}

function openVaultDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  requestPersistentQuotaOnce();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(VAULT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VAULT_STORE)) {
        db.createObjectStore(VAULT_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getRecord(key) {
  const db = await openVaultDb();
  let val = null;
  if (db) {
    val = await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, 'readonly');
      const req = tx.objectStore(VAULT_STORE).get(key);
      req.onsuccess = () => resolve(req.result?.value ?? null);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  if (val === null) {
    const raw = getNativeBridge()?.readVaultJson?.(key);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        val = parsed?.value ?? null;
        if (db && val !== null) {
          putRecord(key, parsed.ownerUserId || null, val, { skipNative: true }).catch(() => {});
        }
      } catch {
        // ignore corrupt file
      }
    }
  }
  return val;
}

async function putRecord(key, ownerUserId, value, { skipNative = false } = {}) {
  const payload = {
    key,
    ownerUserId,
    value,
    updatedAt: Date.now(),
  };
  if (!skipNative) {
    const native = getNativeBridge();
    if (native?.saveVaultJson) {
      try {
        native.saveVaultJson(key, JSON.stringify(payload));
      } catch {
        // ignore native mirror errors
      }
    }
  }
  const db = await openVaultDb();
  if (!db) return Boolean(getNativeBridge()?.saveVaultJson);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE, 'readwrite');
    tx.objectStore(VAULT_STORE).put(payload);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function getAllOwnerRecords(ownerUserId) {
  const byKey = new Map();
  const db = await openVaultDb();
  if (db) {
    const idbRows = await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, 'readonly');
      const req = tx.objectStore(VAULT_STORE).getAll();
      req.onsuccess = () => {
        const all = req.result || [];
        resolve(ownerUserId ? all.filter((r) => r.ownerUserId === ownerUserId) : all);
      };
      req.onerror = () => reject(req.error);
    }).catch(() => []);
    for (const r of idbRows) {
      if (r?.key) byKey.set(r.key, r);
    }
  }

  const native = getNativeBridge();
  if (native?.listVaultKeys) {
    try {
      const nativeRows = JSON.parse(native.listVaultKeys('') || '[]');
      for (const r of nativeRows) {
        if (!r?.key) continue;
        if (ownerUserId && r.ownerUserId !== ownerUserId) continue;
        const existing = byKey.get(r.key);
        if (!existing || Number(r.updatedAt || 0) > Number(existing.updatedAt || 0)) {
          byKey.set(r.key, r);
          if (db) {
            putRecord(r.key, r.ownerUserId || ownerUserId, r.value, { skipNative: true }).catch(() => {});
          }
        }
      }
    } catch {
      // ignore native list error
    }
  }

  return Array.from(byKey.values());
}

export async function saveDeviceProfile(user) {
  if (!user?.id) return false;
  try {
    return await putRecord(`profile:${user.id}`, user.id, user);
  } catch {
    return false;
  }
}

export async function loadDeviceCache(ownerUserId) {
  if (!ownerUserId) return { conversations: [], messagesByConv: new Map(), statusFeed: null };
  try {
    const rows = await getAllOwnerRecords(ownerUserId);
    const messagesByConv = new Map();
    let conversations = [];
    let statusFeed = null;

    for (const row of rows) {
      if (row.key === `conversations:${ownerUserId}` && Array.isArray(row.value?.list)) {
        conversations = row.value.list;
      } else if (row.key === `statuses:${ownerUserId}` && row.value?.feed) {
        statusFeed = row.value.feed;
      } else if (row.key.startsWith(`messages:${ownerUserId}:`)) {
        const convId = row.key.slice(`messages:${ownerUserId}:`.length);
        if (Array.isArray(row.value?.items)) {
          messagesByConv.set(convId, row.value.items);
        }
      }
    }
    return { conversations, messagesByConv, statusFeed };
  } catch {
    return { conversations: [], messagesByConv: new Map(), statusFeed: null };
  }
}

export async function saveDeviceConversations(ownerUserId, serverConversations = []) {
  if (!ownerUserId) return serverConversations;
  try {
    const existingRec = await getRecord(`conversations:${ownerUserId}`);
    const deletedSet = new Set((await getRecord(`deleted_convs:${ownerUserId}`))?.ids || []);
    const byId = new Map();

    // Preserve cached conversations that are not explicitly deleted by the user
    for (const oldConv of existingRec?.list || []) {
      if (oldConv?.id && !deletedSet.has(oldConv.id)) {
        byId.set(oldConv.id, oldConv);
      }
    }
    for (const sc of serverConversations || []) {
      if (!sc?.id) continue;
      deletedSet.delete(sc.id);
      byId.set(sc.id, sc);
    }

    const merged = Array.from(byId.values()).sort(
      (a, b) => Number(b.isPinned ? 1 : 0) - Number(a.isPinned ? 1 : 0) || Number(b.lastMessageAt || b.createdAt || 0) - Number(a.lastMessageAt || a.createdAt || 0),
    );
    await putRecord(`deleted_convs:${ownerUserId}`, ownerUserId, { ids: Array.from(deletedSet) });
    await putRecord(`conversations:${ownerUserId}`, ownerUserId, { list: merged });
    return merged;
  } catch {
    return serverConversations;
  }
}

export async function mergeAndSaveConversationMessages(ownerUserId, conversationId, serverMessages = []) {
  if (!ownerUserId || !conversationId) return serverMessages;
  try {
    const existing = (await getRecord(`messages:${ownerUserId}:${conversationId}`)) || {
      items: [],
      clearedBeforeTs: 0,
      deletedIds: [],
    };
    const clearedBefore = Number(existing.clearedBeforeTs || 0);
    const deletedIds = new Set(existing.deletedIds || []);
    const byId = new Map();

    for (const cached of existing.items || []) {
      if (!cached?.id || deletedIds.has(cached.id)) continue;
      if (Number(cached.createdAt || 0) <= clearedBefore) continue;
      byId.set(cached.id, cached);
    }
    for (const sm of serverMessages || []) {
      if (!sm?.id || deletedIds.has(sm.id)) continue;
      byId.set(sm.id, sm);
    }

    const merged = Array.from(byId.values()).sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
    await putRecord(`messages:${ownerUserId}:${conversationId}`, ownerUserId, {
      items: merged,
      clearedBeforeTs: clearedBefore,
      deletedIds: Array.from(deletedIds).slice(-500),
    });
    return merged;
  } catch {
    return serverMessages;
  }
}

export async function appendDeviceMessage(ownerUserId, conversationId, msg) {
  if (!ownerUserId || !conversationId || !msg?.id) return;
  try {
    const existing = (await getRecord(`messages:${ownerUserId}:${conversationId}`)) || {
      items: [],
      clearedBeforeTs: 0,
      deletedIds: [],
    };
    if (!existing.items.some((x) => x.id === msg.id)) {
      existing.items.push(msg);
      existing.items.sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
      await putRecord(`messages:${ownerUserId}:${conversationId}`, ownerUserId, existing);
    }
  } catch {
    // ignore storage errors
  }
}

export async function markConversationClearedLocally(ownerUserId, conversationId) {
  if (!ownerUserId || !conversationId) return;
  try {
    await putRecord(`messages:${ownerUserId}:${conversationId}`, ownerUserId, {
      items: [],
      clearedBeforeTs: Date.now(),
      deletedIds: [],
    });
  } catch {
    // ignore
  }
}

export async function markConversationDeletedLocally(ownerUserId, conversationId) {
  if (!ownerUserId || !conversationId) return;
  try {
    const deleted = new Set((await getRecord(`deleted_convs:${ownerUserId}`))?.ids || []);
    deleted.add(conversationId);
    await putRecord(`deleted_convs:${ownerUserId}`, ownerUserId, { ids: Array.from(deleted) });

    const convRec = await getRecord(`conversations:${ownerUserId}`);
    if (convRec?.list) {
      await putRecord(`conversations:${ownerUserId}`, ownerUserId, {
        list: convRec.list.filter((c) => c.id !== conversationId),
      });
    }
    const db = await openVaultDb();
    if (db) {
      await new Promise((resolve) => {
        const tx = db.transaction(VAULT_STORE, 'readwrite');
        tx.objectStore(VAULT_STORE).delete(`messages:${ownerUserId}:${conversationId}`);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    }
    try {
      getNativeBridge()?.deleteVaultKey?.(`messages:${ownerUserId}:${conversationId}`);
    } catch {
      // ignore
    }
  } catch {
    // ignore
  }
}

export async function deleteMessageLocally(ownerUserId, conversationId, messageId) {
  if (!ownerUserId || !conversationId || !messageId) return;
  try {
    const existing = await getRecord(`messages:${ownerUserId}:${conversationId}`);
    if (!existing) return;
    const deleted = new Set(existing.deletedIds || []);
    deleted.add(messageId);
    await putRecord(`messages:${ownerUserId}:${conversationId}`, ownerUserId, {
      ...existing,
      items: (existing.items || []).filter((m) => m.id !== messageId),
      deletedIds: Array.from(deleted).slice(-500),
    });
  } catch {
    // ignore
  }
}

export async function saveDeviceStatuses(ownerUserId, feed) {
  if (!ownerUserId || !feed) return;
  try {
    await putRecord(`statuses:${ownerUserId}`, ownerUserId, { feed });
  } catch {
    // ignore
  }
}

export async function getDeviceVaultStats(ownerUserId) {
  try {
    const rows = await getAllOwnerRecords(ownerUserId);
    let conversationCount = 0;
    let messageCount = 0;
    let storyCount = 0;
    let estimatedBytes = 0;

    for (const r of rows) {
      estimatedBytes += JSON.stringify(r.value || {}).length;
      if (r.key === `conversations:${ownerUserId}` && Array.isArray(r.value?.list)) {
        conversationCount = r.value.list.length;
      } else if (r.key.startsWith(`messages:${ownerUserId}:`) && Array.isArray(r.value?.items)) {
        messageCount += r.value.items.length;
      } else if (r.key === `statuses:${ownerUserId}` && r.value?.feed) {
        const f = r.value.feed;
        storyCount =
          (f.myStatuses?.length || 0) +
          (f.recentUpdates || []).reduce((s, b) => s + (b.items?.length || 0), 0) +
          (f.viewedUpdates || []).reduce((s, b) => s + (b.items?.length || 0), 0);
      }
    }
    return { conversationCount, messageCount, storyCount, estimatedBytes };
  } catch {
    return { conversationCount: 0, messageCount: 0, storyCount: 0, estimatedBytes: 0 };
  }
}

export async function clearDeviceVault(ownerUserId = null) {
  try {
    getNativeBridge()?.clearVaultByPrefix?.(ownerUserId || '');
  } catch {
    // ignore
  }
  const db = await openVaultDb();
  if (!db) return true;
  if (!ownerUserId) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, 'readwrite');
      tx.objectStore(VAULT_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }
  const rows = await getAllOwnerRecords(ownerUserId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE, 'readwrite');
    const st = tx.objectStore(VAULT_STORE);
    for (const r of rows) st.delete(r.key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}
