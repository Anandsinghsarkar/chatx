import { randomId } from '../crypto.js';
import { AppError } from '../errors.js';
import { validateBio, validateDisplayName } from '../validators.js';

/**
 * Manages public/private profiles, privacy filtering, user discovery, blocking, and reporting.
 * Never exposes private emails, passwords, or auth tokens on public profiles.
 */
export class ProfileService {
  constructor({ db, identityService, mediaService, firestoreUsers = null }) {
    this.db = db;
    this.identityService = identityService;
    this.mediaService = mediaService;
    this.firestoreUsers = firestoreUsers;
  }

  async _areContacts(userA, userB) {
    if (userA === userB) return true;
    const row = await this.db.queryOne(
      `SELECT 1 AS ok
       FROM conversation_members cm1
       JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
       WHERE cm1.user_id = ? AND cm2.user_id = ?
       LIMIT 1`,
      [userA, userB],
    );
    return Boolean(row);
  }

  async _getBlockRelation(viewerId, targetId) {
    const rows = await this.db.queryAll(
      `SELECT blocker_user_id, blocked_user_id
       FROM blocked_users
       WHERE (blocker_user_id = ? AND blocked_user_id = ?)
          OR (blocker_user_id = ? AND blocked_user_id = ?)`,
      [viewerId, targetId, targetId, viewerId],
    );
    let blockedByMe = false;
    let blockedMe = false;
    for (const r of rows) {
      if (r.blocker_user_id === viewerId) blockedByMe = true;
      if (r.blocker_user_id === targetId) blockedMe = true;
    }
    return { blockedByMe, blockedMe };
  }

  _canSeeField(visibility, isSelf, isContact, isBlocked) {
    if (isSelf) return true;
    if (isBlocked) return false;
    if (visibility === 'everyone') return true;
    if (visibility === 'contacts') return isContact;
    return false;
  }

  /**
   * Builds a strictly privacy-filtered public profile DTO.
   * Private fields (email, phone, firebase_uid) are NEVER selected or returned.
   */
  async getPublicProfile(viewerUserId, targetUserId) {
    const row = await this.db.queryOne(
      `SELECT u.id, u.account_status,
              un.username, un.chatmail,
              p.display_name, p.bio, p.avatar_media_id, p.avatar_url, p.qr_token,
              up.last_seen_visibility, up.online_visibility, up.profile_photo_visibility, up.about_visibility,
              pres.is_online, pres.last_seen_at
       FROM users u
       JOIN usernames un ON un.user_id = u.id
       JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_privacy up ON up.user_id = u.id
       LEFT JOIN user_presence pres ON pres.user_id = u.id
       WHERE u.id = ?`,
      [targetUserId],
    );

    if (!row || row.account_status === 'deleted') {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const isSelf = viewerUserId === targetUserId;
    const { blockedByMe, blockedMe } = isSelf
      ? { blockedByMe: false, blockedMe: false }
      : await this._getBlockRelation(viewerUserId, targetUserId);
    const anyBlock = blockedByMe || blockedMe;
    const isContact = isSelf ? true : await this._areContacts(viewerUserId, targetUserId);

    const canSeeOnline =
      !anyBlock && (isSelf || (row.online_visibility || 'everyone') === 'everyone');
    const canSeeLastSeen =
      !anyBlock &&
      canSeeOnline &&
      this._canSeeField(row.last_seen_visibility || 'everyone', isSelf, isContact, anyBlock);
    const canSeePhoto = this._canSeeField(row.profile_photo_visibility || 'everyone', isSelf, isContact, anyBlock);
    const canSeeAbout = this._canSeeField(row.about_visibility || 'everyone', isSelf, isContact, anyBlock);

    let signedAvatarUrl = null;
    if (canSeePhoto && row.avatar_media_id) {
      signedAvatarUrl = await this.mediaService.buildSignedMediaUrl(row.avatar_media_id, viewerUserId);
    } else if (canSeePhoto && row.avatar_url) {
      signedAvatarUrl = row.avatar_url;
    }

    return {
      id: row.id,
      username: row.username,
      chatmail: row.chatmail,
      displayName: row.display_name,
      bio: canSeeAbout ? row.bio : '',
      avatarUrl: signedAvatarUrl,
      qrToken: row.qr_token,
      qrUrl: this.identityService.buildQrProfileUrl(row.qr_token),
      isOnline: canSeeOnline ? Boolean(row.is_online) : false,
      lastSeenAt: canSeeLastSeen ? row.last_seen_at : null,
      presenceHidden: !canSeeOnline,
      blockedByMe,
      blockedMe,
      accountStatus: row.account_status,
    };
  }

  async resolveQrTarget(viewerUserId, rawCode) {
    let token = String(rawCode || '').trim();
    // Support full URLs like https://host/#/u/<qr_token>, chatx://u/<qr_token>, or JSON payload
    if (token.startsWith('{')) {
      try {
        const parsed = JSON.parse(token);
        token = parsed.qrToken || parsed.uid || parsed.userId || token;
      } catch {
        // fall through
      }
    }
    const urlMatch = token.match(/\/u\/([a-zA-Z0-9_-]+)/);
    if (urlMatch) {
      token = urlMatch[1];
    } else if (token.startsWith('chatx://u/')) {
      token = token.slice('chatx://u/'.length).split(/[?#]/)[0];
    }

    const row = await this.db.queryOne(
      `SELECT u.id
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       WHERE (p.qr_token = ? OR u.id = ?) AND u.account_status = 'active'
       LIMIT 1`,
      [token, token],
    );

    if (!row) {
      throw new AppError(404, 'QR_USER_NOT_FOUND', 'No active ChatX account matched this QR code.');
    }
    return this.getPublicProfile(viewerUserId, row.id);
  }

  async searchUsers(viewerUserId, query, limit = 25) {
    const q = String(query || '').trim().toLowerCase();
    const safeLimit = Math.min(Math.max(1, Number(limit) || 25), 50);

    let rows;
    if (!q) {
      rows = await this.db.queryAll(
        `SELECT u.id
         FROM users u
         JOIN usernames un ON un.user_id = u.id
         JOIN profiles p ON p.user_id = u.id
         WHERE u.id != ? AND u.account_status = 'active'
         ORDER BY p.display_name ASC
         LIMIT ?`,
        [viewerUserId, safeLimit],
      );
    } else {
      const pattern = `%${q}%`;
      rows = await this.db.queryAll(
        `SELECT u.id
         FROM users u
         JOIN usernames un ON un.user_id = u.id
         JOIN profiles p ON p.user_id = u.id
         WHERE u.id != ? AND u.account_status = 'active'
           AND (LOWER(p.display_name) LIKE ? OR LOWER(un.username) LIKE ? OR LOWER(un.chatmail) LIKE ?)
         ORDER BY
           CASE WHEN LOWER(un.username) = ? OR LOWER(un.chatmail) = ? THEN 0 ELSE 1 END,
           p.display_name ASC
         LIMIT ?`,
        [viewerUserId, pattern, pattern, pattern, q, q, safeLimit],
      );
    }

    const profiles = [];
    for (const r of rows) {
      try {
        profiles.push(await this.getPublicProfile(viewerUserId, r.id));
      } catch {
        // skip deleted
      }
    }
    return profiles;
  }

  async updateProfile(userId, body, idToken = null) {
    const current = await this.db.queryOne(
      'SELECT display_name, bio, avatar_media_id FROM profiles WHERE user_id = ?',
      [userId],
    );
    if (!current) {
      throw new AppError(404, 'PROFILE_NOT_FOUND', 'Profile not found.');
    }

    let identityResult = null;
    if (body.username !== undefined) {
      identityResult = await this.identityService.changeUsername(userId, body.username);
    }

    const nextDisplayName =
      body.displayName !== undefined ? validateDisplayName(body.displayName) : current.display_name;
    const nextBio = body.bio !== undefined ? validateBio(body.bio) : current.bio;

    let nextAvatarMediaId = current.avatar_media_id;
    let nextAvatarUrl = null;
    if (body.removeAvatar === true) {
      if (current.avatar_media_id) {
        await this.mediaService.scheduleImmediateDeletion(current.avatar_media_id);
      }
      nextAvatarMediaId = null;
      nextAvatarUrl = null;
    } else if (body.avatarMediaId !== undefined) {
      if (body.avatarMediaId === null) {
        if (current.avatar_media_id) {
          await this.mediaService.scheduleImmediateDeletion(current.avatar_media_id);
        }
        nextAvatarMediaId = null;
      } else {
        const media = await this.db.queryOne(
          'SELECT id, uploader_id, purpose, upload_status FROM media_objects WHERE id = ?',
          [body.avatarMediaId],
        );
        if (!media || media.uploader_id !== userId || media.purpose !== 'avatar' || media.upload_status !== 'active') {
          throw new AppError(400, 'INVALID_AVATAR_MEDIA', 'Invalid avatar media reference.');
        }
        if (current.avatar_media_id && current.avatar_media_id !== body.avatarMediaId) {
          await this.mediaService.scheduleImmediateDeletion(current.avatar_media_id);
        }
        nextAvatarMediaId = body.avatarMediaId;
      }
    }

    const now = Date.now();
    await this.db.execute(
      `UPDATE profiles
       SET display_name = ?, bio = ?, avatar_media_id = ?, avatar_url = COALESCE(?, avatar_url), updated_at = ?
       WHERE user_id = ?`,
      [nextDisplayName, nextBio, nextAvatarMediaId, body.removeAvatar ? null : nextAvatarUrl, now, userId],
    );
    if (body.removeAvatar === true) {
      await this.db.execute('UPDATE profiles SET avatar_url = NULL WHERE user_id = ?', [userId]);
    }

    const updated = await this.getPublicProfile(userId, userId);
    if (this.firestoreUsers) {
      const userRow = await this.db.queryOne('SELECT firebase_uid FROM users WHERE id = ?', [userId]);
      if (userRow?.firebase_uid) {
        await this.firestoreUsers.syncProfileUpdated({
          userId,
          firebaseUid: userRow.firebase_uid,
          displayName: updated.displayName,
          bio: updated.bio,
          avatarUrl: updated.avatarUrl,
          username: updated.username,
          chatmail: updated.chatmail,
          previousChatmail: identityResult?.previousChatmail || null,
          qrToken: updated.qrToken,
          idToken,
        });
      }
    }
    return {
      profile: updated,
      identityChanged: Boolean(identityResult && !identityResult.unchanged),
    };
  }

  async blockUser(blockerId, targetUserId, reason = '') {
    if (blockerId === targetUserId) {
      throw new AppError(400, 'CANNOT_BLOCK_SELF', 'You cannot block your own account.');
    }
    const target = await this.db.queryOne('SELECT id FROM users WHERE id = ?', [targetUserId]);
    if (!target) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');

    await this.db.execute(
      `INSERT INTO blocked_users (blocker_user_id, blocked_user_id, reason, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(blocker_user_id, blocked_user_id) DO NOTHING`,
      [blockerId, targetUserId, String(reason || '').slice(0, 200), Date.now()],
    );
    return { blocked: true, blockedUserId: targetUserId };
  }

  async unblockUser(blockerId, targetUserId) {
    await this.db.execute(
      'DELETE FROM blocked_users WHERE blocker_user_id = ? AND blocked_user_id = ?',
      [blockerId, targetUserId],
    );
    return { unblocked: true, userId: targetUserId };
  }

  async listBlockedUsers(userId) {
    const rows = await this.db.queryAll(
      `SELECT b.blocked_user_id AS id, b.created_at AS blockedAt,
              un.username, un.chatmail, p.display_name AS displayName, p.avatar_media_id
       FROM blocked_users b
       JOIN usernames un ON un.user_id = b.blocked_user_id
       JOIN profiles p ON p.user_id = b.blocked_user_id
       WHERE b.blocker_user_id = ?
       ORDER BY b.created_at DESC`,
      [userId],
    );
    const out = [];
    for (const r of rows) {
      out.push({
        id: r.id,
        username: r.username,
        chatmail: r.chatmail,
        displayName: r.displayName,
        avatarUrl: r.avatar_media_id ? await this.mediaService.buildSignedMediaUrl(r.avatar_media_id, userId) : null,
        blockedAt: r.blockedAt,
      });
    }
    return out;
  }

  async createReport(reporterId, { reportedUserId = null, reportedMessageId = null, reportedGroupId = null, category = 'other', details = '' }) {
    const allowed = new Set(['spam', 'harassment', 'impersonation', 'inappropriate_media', 'other']);
    const safeCat = allowed.has(category) ? category : 'other';
    if (!reportedUserId && !reportedMessageId && !reportedGroupId) {
      throw new AppError(400, 'INVALID_REPORT', 'A target user, message, or group must be specified.');
    }
    const id = randomId();
    const now = Date.now();
    await this.db.execute(
      `INSERT INTO reports (id, reporter_user_id, reported_user_id, reported_message_id, reported_group_id, category, details, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      [id, reporterId, reportedUserId, reportedMessageId, reportedGroupId, safeCat, String(details || '').slice(0, 1000), now, now],
    );
    return { reportId: id, status: 'open', createdAt: now };
  }
}
