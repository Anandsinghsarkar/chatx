import { randomId } from '../crypto.js';
import { AppError } from '../errors.js';
import { MEDIA_EXPIRY_MS } from '../validators.js';

/**
 * 24-hour image status updates with privacy filtering, viewed/unviewed state,
 * mute updates, and viewers list.
 */
export class StatusService {
  constructor({ db, mediaService, profileService }) {
    this.db = db;
    this.mediaService = mediaService;
    this.profileService = profileService;
  }

  async createStatus(userId, { mediaId, caption = '', privacyMode = 'everyone', targetUserIds = [] }) {
    const media = await this.db.queryOne(
      'SELECT id, uploader_id, purpose, upload_status, expires_at FROM media_objects WHERE id = ?',
      [mediaId],
    );
    if (!media || media.uploader_id !== userId || media.purpose !== 'status_image' || media.upload_status !== 'active') {
      throw new AppError(400, 'INVALID_STATUS_MEDIA', 'Status content must be a valid uploaded status image.');
    }

    const allowedModes = new Set(['everyone', 'contacts', 'except', 'only']);
    const mode = allowedModes.has(privacyMode) ? privacyMode : 'everyone';
    const cleanCaption = String(caption || '').trim().slice(0, 200);
    const now = Date.now();
    const expiresAt = media.expires_at ? Number(media.expires_at) : now + MEDIA_EXPIRY_MS;
    const statusId = randomId();

    const stmts = [
      {
        sql: `INSERT INTO statuses (id, user_id, media_id, caption, privacy_mode, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [statusId, userId, mediaId, cleanCaption, mode, expiresAt, now],
      },
    ];

    if (mode === 'except' || mode === 'only') {
      const listType = mode === 'only' ? 'include' : 'exclude';
      const uniqueTargets = Array.from(new Set(Array.isArray(targetUserIds) ? targetUserIds : [])).filter(
        (id) => id && id !== userId,
      );
      for (const tid of uniqueTargets) {
        stmts.push({
          sql: `INSERT INTO status_privacy_targets (status_id, target_user_id, list_type) VALUES (?, ?, ?)`,
          params: [statusId, tid, listType],
        });
      }
    }

    await this.db.atomicBatch(stmts);
    return {
      id: statusId,
      userId,
      mediaId,
      caption: cleanCaption,
      privacyMode: mode,
      expiresAt,
      createdAt: now,
      imageUrl: await this.mediaService.buildSignedMediaUrl(mediaId, userId),
    };
  }

  async _canViewStatus(viewerId, statusRow) {
    if (statusRow.user_id === viewerId) return true;
    const blocked = await this.db.queryOne(
      `SELECT 1 AS ok FROM blocked_users
       WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
      [statusRow.user_id, viewerId, viewerId, statusRow.user_id],
    );
    if (blocked) return false;

    const mode = statusRow.privacy_mode;
    if (mode === 'everyone') return true;
    if (mode === 'contacts') {
      const contact = await this.db.queryOne(
        `SELECT 1 AS ok
         FROM conversation_members cm1
         JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
         WHERE cm1.user_id = ? AND cm2.user_id = ? LIMIT 1`,
        [statusRow.user_id, viewerId],
      );
      return Boolean(contact);
    }
    if (mode === 'only') {
      const inc = await this.db.queryOne(
        `SELECT 1 AS ok FROM status_privacy_targets WHERE status_id = ? AND target_user_id = ? AND list_type = 'include'`,
        [statusRow.id, viewerId],
      );
      return Boolean(inc);
    }
    if (mode === 'except') {
      const exc = await this.db.queryOne(
        `SELECT 1 AS ok FROM status_privacy_targets WHERE status_id = ? AND target_user_id = ? AND list_type = 'exclude'`,
        [statusRow.id, viewerId],
      );
      return !exc;
    }
    return false;
  }

  async getStatusFeed(viewerId) {
    const now = Date.now();
    const activeRows = await this.db.queryAll(
      `SELECT s.*, u.account_status, m.upload_status
       FROM statuses s
       JOIN users u ON u.id = s.user_id
       JOIN media_objects m ON m.id = s.media_id
       WHERE s.deleted_at IS NULL
         AND s.expires_at > ?
         AND u.account_status = 'active'
         AND m.upload_status = 'active'
       ORDER BY s.created_at ASC`,
      [now],
    );

    const mutedRows = await this.db.queryAll(
      'SELECT muted_target_user_id FROM muted_status_users WHERE user_id = ?',
      [viewerId],
    );
    const mutedSet = new Set(mutedRows.map((r) => r.muted_target_user_id));

    const myStatuses = [];
    const byOwner = new Map();

    for (const s of activeRows) {
      const allowed = await this._canViewStatus(viewerId, s);
      if (!allowed) continue;

      const imageUrl = await this.mediaService.buildSignedMediaUrl(s.media_id, viewerId);
      if (s.user_id === viewerId) {
        const viewers = await this.db.queryAll(
          `SELECT sv.viewer_user_id, sv.viewed_at, p.display_name, un.chatmail
           FROM status_views sv
           JOIN profiles p ON p.user_id = sv.viewer_user_id
           LEFT JOIN usernames un ON un.user_id = sv.viewer_user_id
           WHERE sv.status_id = ?
           ORDER BY sv.viewed_at DESC`,
          [s.id],
        );
        myStatuses.push({
          id: s.id,
          mediaId: s.media_id,
          imageUrl,
          caption: s.caption,
          privacyMode: s.privacy_mode,
          expiresAt: s.expires_at,
          createdAt: s.created_at,
          viewersCount: viewers.length,
          viewers: viewers.map((v) => ({
            userId: v.viewer_user_id,
            displayName: v.display_name,
            chatmail: v.chatmail,
            viewedAt: v.viewed_at,
          })),
        });
        continue;
      }

      const viewed = await this.db.queryOne(
        'SELECT viewed_at FROM status_views WHERE status_id = ? AND viewer_user_id = ?',
        [s.id, viewerId],
      );

      if (!byOwner.has(s.user_id)) {
        const owner = await this.profileService.getPublicProfile(viewerId, s.user_id);
        byOwner.set(s.user_id, {
          user: owner,
          isMuted: mutedSet.has(s.user_id),
          hasUnviewed: false,
          latestAt: 0,
          items: [],
        });
      }
      const bucket = byOwner.get(s.user_id);
      const isViewed = Boolean(viewed);
      if (!isViewed) bucket.hasUnviewed = true;
      if (s.created_at > bucket.latestAt) bucket.latestAt = s.created_at;
      bucket.items.push({
        id: s.id,
        mediaId: s.media_id,
        imageUrl,
        caption: s.caption,
        createdAt: s.created_at,
        expiresAt: s.expires_at,
        viewed: isViewed,
      });
    }

    const recentUpdates = [];
    const viewedUpdates = [];
    const mutedUpdates = [];

    for (const bucket of byOwner.values()) {
      if (bucket.isMuted) mutedUpdates.push(bucket);
      else if (bucket.hasUnviewed) recentUpdates.push(bucket);
      else viewedUpdates.push(bucket);
    }

    const sortLatest = (a, b) => b.latestAt - a.latestAt;
    recentUpdates.sort(sortLatest);
    viewedUpdates.sort(sortLatest);
    mutedUpdates.sort(sortLatest);

    return { myStatuses, recentUpdates, viewedUpdates, mutedUpdates };
  }

  async markViewed(viewerId, statusId) {
    const status = await this.db.queryOne(
      'SELECT * FROM statuses WHERE id = ? AND deleted_at IS NULL AND expires_at > ?',
      [statusId, Date.now()],
    );
    if (!status) throw new AppError(404, 'STATUS_NOT_FOUND', 'Status not found or expired.');
    const allowed = await this._canViewStatus(viewerId, status);
    if (!allowed) throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this status.');

    if (status.user_id !== viewerId) {
      await this.db.execute(
        `INSERT INTO status_views (status_id, viewer_user_id, viewed_at) VALUES (?, ?, ?)
         ON CONFLICT(status_id, viewer_user_id) DO NOTHING`,
        [statusId, viewerId, Date.now()],
      );
    }
    return { statusId, viewed: true };
  }

  async deleteStatus(userId, statusId) {
    const status = await this.db.queryOne('SELECT id, user_id, media_id FROM statuses WHERE id = ?', [statusId]);
    if (!status) throw new AppError(404, 'STATUS_NOT_FOUND', 'Status not found.');
    if (status.user_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only delete your own status.');
    }
    await this.db.execute('UPDATE statuses SET deleted_at = ? WHERE id = ?', [Date.now(), statusId]);
    await this.mediaService.scheduleImmediateDeletion(status.media_id);
    return { statusId, deleted: true };
  }

  async setMuteStatusUser(userId, targetUserId, muted) {
    if (muted) {
      await this.db.execute(
        `INSERT INTO muted_status_users (user_id, muted_target_user_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id, muted_target_user_id) DO NOTHING`,
        [userId, targetUserId, Date.now()],
      );
    } else {
      await this.db.execute(
        'DELETE FROM muted_status_users WHERE user_id = ? AND muted_target_user_id = ?',
        [userId, targetUserId],
      );
    }
    return { targetUserId, muted: Boolean(muted) };
  }
}
