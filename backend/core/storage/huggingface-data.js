import { AppError } from '../errors.js';

const encoder = new TextEncoder();

/**
 * Parent-before-child table order matching db/migrations/0001_initial_schema.sql
 * so snapshots restore cleanly with PRAGMA foreign_keys = ON.
 */
export const HF_SYNC_TABLE_ORDER = [
  'users',
  'usernames',
  'chatmail_reservations',
  'profiles',
  'user_privacy',
  'user_settings',
  'notification_preferences',
  'conversations',
  'conversation_members',
  'groups',
  'group_members',
  'group_invitations',
  'messages',
  'message_hidden_for',
  'message_receipts',
  'message_reactions',
  'starred_messages',
  'pinned_messages',
  'muted_chats',
  'favorites',
  'pinned_chats',
  'archived_chats',
  'blocked_users',
  'statuses',
  'status_privacy_targets',
  'muted_status_users',
  'status_views',
  'call_sessions',
  'call_participants',
  'call_history',
  'media_objects',
  'media_expiry_jobs',
  'device_sessions',
  'reports',
  'admin_audit_logs',
  'realtime_events',
];

const IGNORED_TABLES = new Set([
  'rate_limits',
  'typing_presence',
  'user_presence',
  '_schema_migrations',
]);

const TRACKED_PATHS_CONFIG_KEY = 'hf_sync_tracked_paths';
const LAST_PURGE_CONFIG_KEY = 'hf_sync_last_cloud_purge';

function encodeUtf8Base64(text) {
  const bytes = encoder.encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Orders messages so any referenced reply parent precedes its child reply row.
 */
function orderMessagesParentFirst(rows) {
  const sorted = [...rows].sort((a, b) => Number(a.created_at || 0) - Number(b.created_at || 0));
  const byId = new Map(sorted.map((r) => [r.id, r]));
  const visited = new Set();
  const ordered = [];

  function visit(row) {
    if (visited.has(row.id)) return;
    visited.add(row.id);
    if (row.reply_to_message_id && byId.has(row.reply_to_message_id)) {
      visit(byId.get(row.reply_to_message_id));
    }
    ordered.push(row);
  }

  for (const row of sorted) visit(row);
  return ordered;
}

/**
 * Checks whether a SQL statement modifies durable application state rather than
 * ephemeral presence, rate-limit buckets, or internal sync/emulator metadata.
 */
export function isDurableMutationSql(sql) {
  const normalized = String(sql || '').trim();
  if (!normalized) return false;
  const upper = normalized.toUpperCase();
  if (!/^(INSERT|UPDATE|DELETE|REPLACE)\b/.test(upper)) return false;

  const targetMatch = normalized.match(
    /^(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["`]?([a-zA-Z0-9_]+)["`]?/i,
  );
  if (targetMatch) {
    const table = targetMatch[1].toLowerCase();
    if (IGNORED_TABLES.has(table)) return false;
    if (table === 'realtime_events' && upper.startsWith('DELETE')) return false;
  }
  if (/dev_auth_|hf_sync_/i.test(normalized)) return false;
  return true;
}

/**
 * Persists all users' details alongside their chats, messages, and active stories
 * to a private Hugging Face Dataset repository via Commit API (NDJSON), and
 * automatically deletes cloud data/files older than 24 hours (`cloudRetentionHours`).
 */
export class HuggingFaceChatDataSync {
  constructor({ db, config = {} }) {
    this.db = db;
    this.token = config.hfToken || '';
    this.repoId = config.hfDataRepoId || config.hfRepoId || '';
    this.repoType = config.hfDataRepoType || config.hfRepoType || 'dataset';
    this.prefix = String(config.hfDataPrefix || 'chatx_data').replace(/^\/+|\/+$/g, '');
    this.apiBaseUrl = String(config.hfApiBaseUrl || 'https://huggingface.co').replace(/\/+$/, '');
    this.enabled = Boolean(config.hfDataSyncEnabled);
    this.strict = Boolean(config.hfDataStrict);
    this.restoreOnBoot = config.hfDataRestoreOnBoot !== false;
    this.debounceMs = Math.max(50, Number(config.hfDataDebounceMs ?? 3000));
    this.maxRetries = Math.max(0, Number(config.hfDataMaxRetries ?? 2));
    this.cloudRetentionHours = Number(config.hfCloudRetentionHours ?? 24);
    this.cloudRetentionMs =
      this.cloudRetentionHours > 0 ? this.cloudRetentionHours * 60 * 60 * 1000 : 0;

    this._dirtySince = null;
    this._timer = null;
    this._inFlight = null;
    this._restoring = false;
    this._internalWrite = false;
    this._lastSyncAt = null;
    this._lastRestoreAt = null;
    this._lastPurgeAt = null;
    this._lastError = null;
    this._commitCount = 0;
    this._remoteEtag = null;
    this._lastRemoteCheckAt = 0;
    this._syncCheckPromise = null;
  }

  hasPendingChanges() {
    return this._dirtySince !== null;
  }

  isConfigured() {
    return this.enabled && Boolean(this.token && this.repoId);
  }

  getStatus() {
    return {
      enabled: this.enabled,
      configured: this.isConfigured(),
      repoId: this.isConfigured() ? this.repoId : null,
      repoType: this.repoType,
      prefix: this.prefix,
      cloudRetentionHours: this.cloudRetentionHours,
      pending: this._dirtySince !== null,
      inFlight: Boolean(this._inFlight),
      lastSyncAt: this._lastSyncAt,
      lastRestoreAt: this._lastRestoreAt,
      lastPurgeAt: this._lastPurgeAt,
      commitCount: this._commitCount,
      lastError: this._lastError,
    };
  }

  _apiPrefix() {
    const plural = this.repoType === 'model' ? 'models' : `${this.repoType}s`;
    return {
      commitUrl: `${this.apiBaseUrl}/api/${plural}/${this.repoId}/commit/main`,
      resolveBase:
        this.repoType === 'model'
          ? `${this.apiBaseUrl}/${this.repoId}/resolve/main`
          : `${this.apiBaseUrl}/${plural}/${this.repoId}/resolve/main`,
    };
  }

  notifyWrite(statements = []) {
    if (!this.isConfigured() || this._restoring || this._internalWrite) return;
    const arr = Array.isArray(statements) ? statements : [{ sql: statements }];
    if (!arr.some((s) => isDurableMutationSql(s?.sql ?? s))) return;

    const now = Date.now();
    if (this._dirtySince === null) {
      this._dirtySince = now;
    }
    this._scheduleTimer();
  }

  _scheduleTimer() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flushPending().catch(() => {});
    }, this.debounceMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  async flushPending() {
    if (!this.isConfigured()) return { synced: false, skipped: true };
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._inFlight) {
      await this._inFlight;
      if (this._dirtySince === null) return { synced: true, coalesced: true };
    }
    if (this._dirtySince === null) return { synced: false, clean: true };
    return this.syncNow('auto_batch');
  }

  async _getTrackedPaths() {
    const row = await this.db.queryOne(
      'SELECT value FROM app_config WHERE key = ?',
      [TRACKED_PATHS_CONFIG_KEY],
    );
    if (!row?.value) return [];
    try {
      const parsed = JSON.parse(row.value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async _saveTrackedPaths(paths, now = Date.now()) {
    this._internalWrite = true;
    try {
      await this.db.execute(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [TRACKED_PATHS_CONFIG_KEY, JSON.stringify(Array.from(new Set(paths)).sort()), now],
      );
    } finally {
      this._internalWrite = false;
    }
  }

  async _saveLastPurgeTs(ts) {
    this._internalWrite = true;
    try {
      await this.db.execute(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [LAST_PURGE_CONFIG_KEY, String(ts), ts],
      );
    } finally {
      this._internalWrite = false;
    }
  }

  async _commitOps(files, deletePaths, summary) {
    if (files.length === 0 && deletePaths.length === 0) return;
    const { commitUrl } = this._apiPrefix();
    const lines = [
      JSON.stringify({ key: 'header', value: { summary } }),
      ...files.map((f) =>
        JSON.stringify({
          key: 'file',
          value: {
            path: f.path,
            encoding: 'base64',
            content: encodeUtf8Base64(f.content),
          },
        }),
      ),
      ...deletePaths.map((p) =>
        JSON.stringify({
          key: 'deletedFile',
          value: { path: p },
        }),
      ),
    ];
    const body = lines.join('\n');

    let lastErr = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await fetch(commitUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/x-ndjson',
          },
          body,
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => '');
          const error = new Error(`HF dataset commit failed (${res.status}): ${detail.slice(0, 200)}`);
          error.status = res.status;
          throw error;
        }
        return;
      } catch (err) {
        lastErr = err;
        // A branch conflict means another instance committed first. Never retry a stale full snapshot.
        if (err?.status === 409) throw err;
        if (attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
        }
      }
    }
    throw lastErr;
  }

  /**
   * Builds per-user packaged exports (user details + chats + active stories),
   * per-conversation exports, and full 24h-filtered snapshot, then commits atomically.
   * Deletes stale/expired story and conversation files from Hugging Face via deletedFile.
   */
  async syncNow(reason = 'manual', now = Date.now()) {
    if (!this.isConfigured()) {
      return { synced: false, skipped: true, reason: 'not_configured' };
    }
    if (this._inFlight) {
      return this._inFlight;
    }

    const run = (async () => {
      const syncStartedAt = now;
      this._dirtySince = null;
      const cloudCutoff = this.cloudRetentionMs > 0 ? syncStartedAt - this.cloudRetentionMs : 0;

      try {
        const files = [];
        const previousPaths = new Set(await this._getTrackedPaths());
        const desiredPaths = new Set();

        // Load all active/suspended users + profiles
        const users = await this.db.queryAll(
          `SELECT u.id, u.account_status, u.role, u.created_at, u.updated_at,
                  un.username, un.chatmail, p.display_name, p.bio, p.avatar_url
           FROM users u
           LEFT JOIN usernames un ON un.user_id = u.id
           LEFT JOIN profiles p ON p.user_id = u.id
           WHERE u.account_status != 'deleted'
           ORDER BY u.created_at ASC`,
        );

        const userSummaryById = new Map();
        for (const u of users) {
          userSummaryById.set(u.id, {
            userId: u.id,
            username: u.username || null,
            chatmail: u.chatmail || null,
            displayName: u.display_name || u.username || 'ChatX User',
            bio: u.bio || '',
            avatarUrl: u.avatar_url || null,
            accountStatus: u.account_status,
            role: u.role,
            createdAt: u.created_at,
            updatedAt: u.updated_at,
          });
        }

        // Load active (non-expired) cloud messages within 24h TTL
        const activeCloudMessages = await this.db.queryAll(
          `SELECT m.*,
                  mo.object_key AS media_object_key, mo.original_filename AS media_filename,
                  mo.mime_type AS media_mime, mo.size_bytes AS media_bytes, mo.upload_status AS media_status, mo.expires_at AS media_expires_at,
                  (SELECT GROUP_CONCAT(emoji || ':' || user_id) FROM message_reactions r WHERE r.message_id = m.id) AS reactions_compact
           FROM messages m
           LEFT JOIN media_objects mo ON mo.id = m.media_id
           WHERE m.deleted_for_everyone_at IS NULL
             AND (m.expires_at IS NULL OR m.expires_at > ?)
             AND (? <= 0 OR m.created_at > ?)
           ORDER BY m.created_at ASC`,
          [syncStartedAt, cloudCutoff, cloudCutoff],
        );

        const msgsByConv = new Map();
        for (const m of activeCloudMessages) {
          if (!msgsByConv.has(m.conversation_id)) msgsByConv.set(m.conversation_id, []);
          msgsByConv.get(m.conversation_id).push({
            id: m.id,
            conversationId: m.conversation_id,
            senderId: m.sender_id,
            sender: userSummaryById.get(m.sender_id) || { userId: m.sender_id },
            type: m.type,
            body: m.body,
            replyToMessageId: m.reply_to_message_id || null,
            forwardedFromMessageId: m.forwarded_from_message_id || null,
            editedAt: m.edited_at || null,
            createdAt: m.created_at,
            expiresAt: m.expires_at || null,
            reactionsCompact: m.reactions_compact || null,
            media: m.media_id
              ? {
                  mediaId: m.media_id,
                  objectKey: m.media_object_key,
                  filename: m.media_filename,
                  mimeType: m.media_mime,
                  sizeBytes: m.media_bytes,
                  uploadStatus: m.media_status,
                  expiresAt: m.media_expires_at,
                }
              : null,
          });
        }

        const conversations = await this.db.queryAll('SELECT * FROM conversations ORDER BY created_at ASC');
        const allMembers = await this.db.queryAll(
          `SELECT cm.* FROM conversation_members cm WHERE cm.deleted_at IS NULL`,
        );
        const membersByConv = new Map();
        const convIdsByUser = new Map();
        for (const cm of allMembers) {
          if (!membersByConv.has(cm.conversation_id)) membersByConv.set(cm.conversation_id, []);
          membersByConv.get(cm.conversation_id).push(cm);
          if (!convIdsByUser.has(cm.user_id)) convIdsByUser.set(cm.user_id, []);
          convIdsByUser.get(cm.user_id).push(cm);
        }

        const groups = await this.db.queryAll('SELECT * FROM groups');
        const groupById = new Map(groups.map((g) => [g.id, g]));
        const convById = new Map(conversations.map((c) => [c.id, c]));

        // 1. Per-conversation exports (pruned at 24h cloud TTL)
        let convsSynced = 0;
        for (const conv of conversations) {
          const convMsgs = msgsByConv.get(conv.id) || [];
          const convMembers = (membersByConv.get(conv.id) || []).map((cm) => ({
            ...(userSummaryById.get(cm.user_id) || { userId: cm.user_id }),
            joinedAt: cm.joined_at,
            clearedBeforeTs: cm.cleared_before_ts,
            lastReadAt: cm.last_read_at,
          }));

          // If conversation has messages OR was created within 24h, keep in HF; otherwise omit so >24h empty chats delete from HF
          const keepConvInCloud = convMsgs.length > 0 || (cloudCutoff <= 0 || Number(conv.updated_at || conv.created_at) > cloudCutoff);
          if (!keepConvInCloud) continue;

          convsSynced++;
          const metaPath = `${this.prefix}/conversations/${conv.id}/meta.json`;
          const jsonlPath = `${this.prefix}/conversations/${conv.id}/messages.jsonl`;
          desiredPaths.add(metaPath);
          desiredPaths.add(jsonlPath);

          files.push({
            path: metaPath,
            content: JSON.stringify(
              {
                conversation: conv,
                members: convMembers,
                cloudRetentionHours: this.cloudRetentionHours,
                exportedAt: syncStartedAt,
              },
              null,
              2,
            ),
          });
          const rawRows = activeCloudMessages.filter((m) => m.conversation_id === conv.id);
          files.push({
            path: jsonlPath,
            content: rawRows.map((r) => JSON.stringify(r)).join('\n') + (rawRows.length ? '\n' : ''),
          });
        }

        // 2. Active stories (<24h non-deleted statuses + media)
        const activeStories = await this.db.queryAll(
          `SELECT s.*, m.object_key, m.original_filename, m.mime_type, m.size_bytes, m.upload_status
           FROM statuses s
           JOIN media_objects m ON m.id = s.media_id
           WHERE s.deleted_at IS NULL
             AND s.expires_at > ?
             AND m.upload_status = 'active'
           ORDER BY s.created_at ASC`,
          [syncStartedAt],
        );
        const allViews = await this.db.queryAll('SELECT * FROM status_views ORDER BY viewed_at ASC');
        const viewsByStatus = new Map();
        for (const v of allViews) {
          if (!viewsByStatus.has(v.status_id)) viewsByStatus.set(v.status_id, []);
          viewsByStatus.get(v.status_id).push({
            viewerUserId: v.viewer_user_id,
            viewer: userSummaryById.get(v.viewer_user_id) || { userId: v.viewer_user_id },
            viewedAt: v.viewed_at,
          });
        }
        const storiesByUser = new Map();
        for (const st of activeStories) {
          if (!storiesByUser.has(st.user_id)) storiesByUser.set(st.user_id, []);
          storiesByUser.get(st.user_id).push({
            id: st.id,
            mediaId: st.media_id,
            objectKey: st.object_key,
            filename: st.original_filename,
            mimeType: st.mime_type,
            sizeBytes: st.size_bytes,
            caption: st.caption,
            privacyMode: st.privacy_mode,
            createdAt: st.created_at,
            expiresAt: st.expires_at,
            viewers: viewsByStatus.get(st.id) || [],
          });
        }

        // 3. Per-user combined folder: profile.json + chats.json (user details + chats) + stories.json
        for (const u of users) {
          const userInfo = userSummaryById.get(u.id);
          const profilePath = `${this.prefix}/users/${u.id}/profile.json`;
          const chatsPath = `${this.prefix}/users/${u.id}/chats.json`;
          desiredPaths.add(profilePath);
          desiredPaths.add(chatsPath);

          files.push({
            path: profilePath,
            content: JSON.stringify({ user: userInfo, exportedAt: syncStartedAt }, null, 2),
          });

          const userMemberships = convIdsByUser.get(u.id) || [];
          const userChats = [];
          for (const cm of userMemberships) {
            const c = convById.get(cm.conversation_id);
            if (!c) continue;
            const visibleMsgs = (msgsByConv.get(c.id) || []).filter(
              (m) => m.createdAt > Number(cm.cleared_before_ts || 0),
            );
            const isRecent = cloudCutoff <= 0 || Number(c.updated_at || c.created_at) > cloudCutoff;
            if (visibleMsgs.length === 0 && !isRecent) continue;

            const convMembers = (membersByConv.get(c.id) || [])
              .map((m) => userSummaryById.get(m.user_id) || { userId: m.user_id });
            const peer =
              c.type === 'direct'
                ? convMembers.find((m) => m.userId !== u.id) || null
                : null;
            const groupInfo = c.group_id && groupById.has(c.group_id) ? groupById.get(c.group_id) : null;

            userChats.push({
              conversationId: c.id,
              type: c.type,
              peer,
              group: groupInfo
                ? { id: groupInfo.id, name: groupInfo.name, description: groupInfo.description }
                : null,
              members: convMembers,
              disappearingSeconds: c.disappearing_seconds,
              lastMessageAt: c.last_message_at,
              messages: visibleMsgs,
            });
          }

          files.push({
            path: chatsPath,
            content: JSON.stringify(
              {
                user: userInfo,
                cloudRetentionHours: this.cloudRetentionHours,
                exportedAt: syncStartedAt,
                chats: userChats,
              },
              null,
              2,
            ),
          });

          const userStories = storiesByUser.get(u.id) || [];
          if (userStories.length > 0) {
            const storiesPath = `${this.prefix}/users/${u.id}/stories.json`;
            desiredPaths.add(storiesPath);
            files.push({
              path: storiesPath,
              content: JSON.stringify(
                {
                  user: userInfo,
                  cloudRetentionHours: this.cloudRetentionHours,
                  exportedAt: syncStartedAt,
                  stories: userStories,
                },
                null,
                2,
              ),
            });
          }
        }

        // 4. Full relational snapshot (transient cloud chat messages & stories pruned at 24h)
        const snapshotPath = `${this.prefix}/snapshots/latest.json`;
        desiredPaths.add(snapshotPath);
        const snapshot = await this.exportSnapshot(syncStartedAt);
        snapshot.trackedRemotePaths = Array.from(desiredPaths).sort();
        files.push({
          path: snapshotPath,
          content: JSON.stringify(snapshot),
        });

        // Any previously committed path (stories.json, expired conversations, deleted user folder) no longer in desiredPaths -> deletedFile in HF!
        const deletePaths = Array.from(previousPaths).filter((p) => !desiredPaths.has(p));

        await this._commitOps(
          files,
          deletePaths,
          `ChatX sync (${reason}): ${users.length} user(s), ${convsSynced} chat(s), ${activeStories.length} active story/stories, ${deletePaths.length} expired deleted`,
        );

        await this._saveTrackedPaths(Array.from(desiredPaths), syncStartedAt);
        if (deletePaths.length > 0 || reason === 'cloud_expiry_purge') {
          this._lastPurgeAt = syncStartedAt;
          await this._saveLastPurgeTs(syncStartedAt);
        }

        this._lastSyncAt = Date.now();
        this._lastError = null;
        this._commitCount++;
        return {
          synced: true,
          filesCommitted: files.length,
          filesDeleted: deletePaths.length,
          deletedPaths: deletePaths,
          usersSynced: users.length,
          conversationsSynced: convsSynced,
          storiesSynced: activeStories.length,
          lastSyncAt: this._lastSyncAt,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this._lastError = msg;
        if (this._dirtySince === null) this._dirtySince = syncStartedAt;
        console.error(JSON.stringify({ level: 'error', message: 'hf_chat_sync_error', error: msg }));
        if (this.strict) {
          throw new AppError(502, 'HF_DATA_SYNC_FAILED', msg);
        }
        return { synced: false, error: msg };
      } finally {
        this._inFlight = null;
      }
    })();

    this._inFlight = run;
    return run;
  }

  /**
   * Checks whether expired (>24h) messages/stories exist that still remain tracked in HF
   * and triggers a single cloud purge commit when needed (no-op when clean).
   */
  async purgeExpiredIfNeeded(now = Date.now()) {
    if (!this.isConfigured() || this.cloudRetentionMs <= 0) {
      return { purged: false, skipped: true };
    }
    const cutoff = now - this.cloudRetentionMs;
    const prevPaths = await this._getTrackedPaths();
    const hasTrackedStories = prevPaths.some((p) => p.endsWith('/stories.json'));
    const hasTrackedConvs = prevPaths.some((p) => p.includes('/conversations/'));

    const expiredMsgs = await this.db.queryOne(
      'SELECT COUNT(*) AS cnt FROM messages WHERE created_at <= ?',
      [cutoff],
    );
    const activeStories = await this.db.queryOne(
      `SELECT COUNT(*) AS cnt FROM statuses WHERE deleted_at IS NULL AND expires_at > ?`,
      [now],
    );
    const lastPurgeRow = await this.db.queryOne(
      'SELECT value FROM app_config WHERE key = ?',
      [LAST_PURGE_CONFIG_KEY],
    );
    const lastPurge = Number(lastPurgeRow?.value || 0);

    const needsStoryPurge = hasTrackedStories && Number(activeStories?.cnt || 0) === 0;
    const needsMsgPurge = hasTrackedConvs && Number(expiredMsgs?.cnt || 0) > 0 && now - lastPurge >= 60 * 60 * 1000;

    if (!needsStoryPurge && !needsMsgPurge) {
      return { purged: false, reason: 'nothing_expired_on_cloud' };
    }
    return this.syncNow('cloud_expiry_purge', now);
  }

  /**
   * Exports all durable tables in parent-before-child order, filtering out >24h transient cloud data.
   */
  async exportSnapshot(now = Date.now()) {
    const cloudCutoff = this.cloudRetentionMs > 0 ? now - this.cloudRetentionMs : 0;
    const tables = {};

    for (const table of HF_SYNC_TABLE_ORDER) {
      let rows;
      if (table === 'messages' && cloudCutoff > 0) {
        rows = await this.db.queryAll(
          `SELECT * FROM messages WHERE created_at > ? AND (expires_at IS NULL OR expires_at > ?)`,
          [cloudCutoff, now],
        );
        rows = orderMessagesParentFirst(rows);
      } else if (table === 'statuses') {
        rows = await this.db.queryAll(
          `SELECT * FROM statuses WHERE deleted_at IS NULL AND expires_at > ?`,
          [now],
        );
      } else if (table === 'realtime_events') {
        rows = await this.db.queryAll(
          `SELECT * FROM realtime_events WHERE expires_at > ? ORDER BY id ASC LIMIT 200`,
          [now],
        );
      } else {
        rows = await this.db.queryAll(`SELECT * FROM ${table}`);
        if (table === 'messages') rows = orderMessagesParentFirst(rows);
      }
      tables[table] = rows;
    }

    // Keep child tables strictly consistent with pruned messages & statuses so FK restore stays valid
    const keptMsgIds = new Set((tables.messages || []).map((m) => m.id));
    for (const msgChild of ['message_hidden_for', 'message_receipts', 'message_reactions', 'starred_messages', 'pinned_messages']) {
      tables[msgChild] = (tables[msgChild] || []).filter((r) => keptMsgIds.has(r.message_id));
    }
    const keptStatusIds = new Set((tables.statuses || []).map((s) => s.id));
    for (const stChild of ['status_privacy_targets', 'status_views']) {
      tables[stChild] = (tables[stChild] || []).filter((r) => keptStatusIds.has(r.status_id));
    }

    const featureConfig = await this.db.queryAll(
      `SELECT * FROM app_config WHERE key NOT LIKE 'dev_auth_%' AND key NOT LIKE 'hf_sync_%'`,
    );
    return {
      version: 2,
      exportedAt: now,
      cloudRetentionHours: this.cloudRetentionHours,
      tables,
      app_config: featureConfig,
    };
  }

  async restoreIfEmpty() {
    if (!this.isConfigured() || !this.restoreOnBoot) {
      return { restored: false, skipped: true };
    }
    const existing = await this.db.queryOne('SELECT COUNT(*) AS cnt FROM users');
    if (Number(existing?.cnt || 0) > 0) {
      return { restored: false, reason: 'local_db_non_empty', users: Number(existing.cnt) };
    }

    const { resolveBase } = this._apiPrefix();
    const snapshotPath = `${this.prefix}/snapshots/latest.json`
      .split('/')
      .map(encodeURIComponent)
      .join('/');

    let res;
    try {
      res = await fetch(`${resolveBase}/${snapshotPath}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}` },
      });
    } catch (err) {
      this._lastError = err instanceof Error ? err.message : String(err);
      if (this.strict) throw err;
      return { restored: false, error: this._lastError };
    }

    if (res.status === 404) {
      return { restored: false, reason: 'no_remote_snapshot_yet' };
    }
    if (!res.ok) {
      this._lastError = `HF restore fetch failed (${res.status})`;
      if (this.strict) throw new Error(this._lastError);
      return { restored: false, error: this._lastError };
    }

    const snapshot = await res.json();
    const etag = res.headers.get('etag');
    if (etag) this._remoteEtag = etag;
    const counts = await this.applySnapshot(snapshot);
    this._lastRestoreAt = Date.now();
    this._lastRemoteCheckAt = this._lastRestoreAt;
    return { restored: true, counts, restoredAt: this._lastRestoreAt };
  }

  /**
   * Conditional ETag check so warm multi-container serverless instances (Vercel) stay synced
   * with latest Hugging Face snapshot without unnecessary downloads when unchanged (HTTP 304).
   */
  async syncIfRemoteUpdated({ minIntervalMs = 1200 } = {}) {
    if (!this.isConfigured() || !this.restoreOnBoot || this._restoring || this._dirtySince !== null) {
      return { synced: false, skipped: true };
    }
    const now = Date.now();
    if (now - this._lastRemoteCheckAt < minIntervalMs) {
      return { synced: false, cached: true };
    }
    if (this._syncCheckPromise) return this._syncCheckPromise;

    this._syncCheckPromise = (async () => {
      try {
        this._lastRemoteCheckAt = Date.now();
        const { resolveBase } = this._apiPrefix();
        const snapshotPath = `${this.prefix}/snapshots/latest.json`
          .split('/')
          .map(encodeURIComponent)
          .join('/');

        const headers = { Authorization: `Bearer ${this.token}` };
        if (this._remoteEtag) headers['If-None-Match'] = this._remoteEtag;

        const res = await fetch(`${resolveBase}/${snapshotPath}`, { method: 'GET', headers });
        if (res.status === 304) {
          return { synced: false, status: res.status };
        }
        if (res.status === 404) {
          const localUsers = await this.db.queryOne('SELECT COUNT(*) AS cnt FROM users');
          if (this.strict && Number(localUsers?.cnt || 0) > 0) {
            throw new Error('Hugging Face snapshot is missing while this instance has users; refusing to continue with stale data.');
          }
          return { synced: false, status: res.status };
        }
        if (!res.ok) {
          const message = `HF remote snapshot refresh failed (${res.status})`;
          if (this.strict) throw new Error(message);
          return { synced: false, status: res.status };
        }
        const newEtag = res.headers.get('etag');
        if (newEtag && this._remoteEtag && newEtag === this._remoteEtag) {
          return { synced: false, unchanged: true };
        }
        const snapshot = await res.json();
        if (newEtag) this._remoteEtag = newEtag;
        const counts = await this.applyLatestSnapshot(snapshot);
        this._lastRestoreAt = Date.now();
        return { synced: true, refreshed: true, ...counts };
      } catch (err) {
        this._lastError = err instanceof Error ? err.message : String(err);
        if (this.strict) throw err;
        return { synced: false, error: this._lastError };
      } finally {
        this._syncCheckPromise = null;
      }
    })();

    return this._syncCheckPromise;
  }

  async applyLatestSnapshot(snapshot) {
    if (!snapshot || !snapshot.tables || typeof snapshot.tables !== 'object') {
      throw new AppError(400, 'INVALID_SNAPSHOT', 'Invalid Hugging Face snapshot payload.');
    }

    const statements = [];
    // Clear self-referential message reply pointers cleanly before reverse-order deletes
    statements.push({ sql: 'UPDATE messages SET reply_to_message_id = NULL WHERE reply_to_message_id IS NOT NULL', params: [] });
    for (let i = HF_SYNC_TABLE_ORDER.length - 1; i >= 0; i -= 1) {
      statements.push({ sql: `DELETE FROM ${HF_SYNC_TABLE_ORDER[i]}`, params: [] });
    }
    statements.push({
      sql: `DELETE FROM app_config WHERE key NOT LIKE 'dev_auth_%' AND key NOT LIKE 'hf_sync_%'`,
      params: [],
    });

    for (const table of HF_SYNC_TABLE_ORDER) {
      let rows = Array.isArray(snapshot.tables[table]) ? snapshot.tables[table] : [];
      if (table === 'messages') {
        rows = orderMessagesParentFirst(rows);
      }
      for (const row of rows) {
        const cols = Object.keys(row);
        if (cols.length === 0) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const colSql = cols.map((c) => `"${c.replace(/"/g, '')}"`).join(', ');
        statements.push({
          sql: `INSERT OR REPLACE INTO ${table} (${colSql}) VALUES (${placeholders})`,
          params: cols.map((c) => row[c]),
        });
      }
    }

    const users = Array.isArray(snapshot.tables.users) ? snapshot.tables.users : [];
    for (const u of users) {
      statements.push({
        sql: `INSERT OR IGNORE INTO user_presence (user_id, is_online, active_connections, last_seen_at, updated_at)
              VALUES (?, 0, 0, ?, ?)`,
        params: [u.id, u.updated_at || u.created_at || Date.now(), u.updated_at || Date.now()],
      });
    }

    if (Array.isArray(snapshot.app_config)) {
      for (const cfg of snapshot.app_config) {
        if (!cfg?.key || String(cfg.key).startsWith('dev_auth_') || String(cfg.key).startsWith('hf_sync_')) continue;
        statements.push({
          sql: `INSERT OR REPLACE INTO app_config (key, value, updated_by_user_id, updated_at) VALUES (?, ?, ?, ?)`,
          params: [cfg.key, cfg.value, cfg.updated_by_user_id || null, cfg.updated_at || Date.now()],
        });
      }
    }

    this._restoring = true;
    try {
      await this.db.atomicBatch(statements);
      if (Array.isArray(snapshot.trackedRemotePaths)) {
        await this._saveTrackedPaths(snapshot.trackedRemotePaths);
      }
      return { statements: statements.length, usersRestored: users.length };
    } finally {
      this._restoring = false;
    }
  }

  async applySnapshot(snapshot) {
    if (!snapshot || !snapshot.tables || typeof snapshot.tables !== 'object') {
      throw new AppError(400, 'INVALID_SNAPSHOT', 'Invalid Hugging Face snapshot payload.');
    }

    const statements = [];
    for (const table of HF_SYNC_TABLE_ORDER) {
      let rows = Array.isArray(snapshot.tables[table]) ? snapshot.tables[table] : [];
      if (table === 'messages') {
        rows = orderMessagesParentFirst(rows);
      }
      for (const row of rows) {
        const cols = Object.keys(row);
        if (cols.length === 0) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const colSql = cols.map((c) => `"${c.replace(/"/g, '')}"`).join(', ');
        statements.push({
          sql: `INSERT OR IGNORE INTO ${table} (${colSql}) VALUES (${placeholders})`,
          params: cols.map((c) => row[c]),
        });
      }
    }

    const users = Array.isArray(snapshot.tables.users) ? snapshot.tables.users : [];
    for (const u of users) {
      statements.push({
        sql: `INSERT OR IGNORE INTO user_presence (user_id, is_online, active_connections, last_seen_at, updated_at)
              VALUES (?, 0, 0, ?, ?)`,
        params: [u.id, u.updated_at || u.created_at || Date.now(), u.updated_at || Date.now()],
      });
    }

    if (Array.isArray(snapshot.app_config)) {
      for (const cfg of snapshot.app_config) {
        if (!cfg?.key || String(cfg.key).startsWith('dev_auth_') || String(cfg.key).startsWith('hf_sync_')) continue;
        statements.push({
          sql: `INSERT OR IGNORE INTO app_config (key, value, updated_by_user_id, updated_at) VALUES (?, ?, ?, ?)`,
          params: [cfg.key, cfg.value, cfg.updated_by_user_id || null, cfg.updated_at || Date.now()],
        });
      }
    }

    if (statements.length === 0) return { statements: 0 };

    this._restoring = true;
    try {
      await this.db.atomicBatch(statements);
      if (Array.isArray(snapshot.trackedRemotePaths) && snapshot.trackedRemotePaths.length > 0) {
        await this._saveTrackedPaths(snapshot.trackedRemotePaths);
      }
      return { statements: statements.length, usersRestored: users.length };
    } finally {
      this._restoring = false;
    }
  }
}

/**
 * Wraps any DbAdapter so every durable SQL write with changes > 0 notifies HuggingFaceChatDataSync.
 */
export function attachDbMutationSync(db, hfDataSync) {
  if (!hfDataSync) return db;
  const origExecute = db.execute.bind(db);
  const origBatch = db.atomicBatch.bind(db);

  db.execute = async (sql, params = []) => {
    const res = await origExecute(sql, params);
    if (res && Number(res.changes || 0) > 0) {
      hfDataSync.notifyWrite([{ sql }]);
    }
    return res;
  };

  db.atomicBatch = async (statements) => {
    const res = await origBatch(statements);
    const changedStatements = Array.isArray(res)
      ? statements.filter((_, idx) => Number(res[idx]?.changes || 0) > 0)
      : statements;
    if (changedStatements.length > 0) {
      hfDataSync.notifyWrite(changedStatements);
    }
    return res;
  };

  return db;
}
