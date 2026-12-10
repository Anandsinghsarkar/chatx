import { randomId } from '../crypto.js';
import { AppError } from '../errors.js';
import { validateBio, validateDisplayName } from '../validators.js';

/**
 * Role-gated Administrative, User Management & Moderation Service.
 * Strictly requires user.role === 'admin'.
 */
export class AdminService {
  constructor({ db, mediaService, realtime, config, sfuProvider, firestoreUsers = null, hfDataSync = null, authService = null }) {
    this.db = db;
    this.mediaService = mediaService;
    this.realtime = realtime;
    this.config = config;
    this.sfu = sfuProvider;
    this.firestoreUsers = firestoreUsers;
    this.hfDataSync = hfDataSync;
    this.authService = authService;
  }

  _requireAdmin(user) {
    if (!user || user.role !== 'admin') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Administrator privileges are required.');
    }
  }

  async _requireTargetUser(targetUserId, { allowDeleted = false } = {}) {
    const target = await this.db.queryOne(
      `SELECT u.*, un.username, un.chatmail, p.display_name, p.bio, p.avatar_url, p.qr_token
       FROM users u
       LEFT JOIN usernames un ON un.user_id = u.id
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = ?`,
      [targetUserId],
    );
    if (!target || (!allowDeleted && target.account_status === 'deleted')) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }
    return target;
  }

  _auditStatement(adminUserId, action, targetType, targetId, metadata = {}, now = Date.now()) {
    return {
      sql: `INSERT INTO admin_audit_logs (id, admin_user_id, action, target_type, target_id, metadata_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [randomId(), adminUserId, action, targetType, targetId, JSON.stringify(metadata), now],
    };
  }

  async getSystemHealth(adminUser) {
    this._requireAdmin(adminUser);
    const [
      users,
      activeUsers,
      onlineUsers,
      suspendedUsers,
      deletedUsers,
      adminUsers,
      messages,
      media,
      failedJobs,
      pendingJobs,
      openReports,
      activeCalls,
    ] = await Promise.all([
      this.db.queryOne("SELECT COUNT(*) AS cnt FROM users WHERE account_status != 'deleted'"),
      this.db.queryOne("SELECT COUNT(*) AS cnt FROM users WHERE account_status = 'active'"),
      this.db.queryOne('SELECT COUNT(*) AS cnt FROM user_presence WHERE is_online = 1'),
      this.db.queryOne("SELECT COUNT(*) AS cnt FROM users WHERE account_status = 'suspended'"),
      this.db.queryOne("SELECT COUNT(*) AS cnt FROM users WHERE account_status = 'deleted'"),
      this.db.queryOne("SELECT COUNT(*) AS cnt FROM users WHERE account_status != 'deleted' AND role = 'admin'"),
      this.db.queryOne('SELECT COUNT(*) AS cnt FROM messages'),
      this.db.queryOne(
        `SELECT COUNT(*) AS active_count, COALESCE(SUM(size_bytes), 0) AS active_bytes
         FROM media_objects WHERE upload_status = 'active'`,
      ),
      this.db.queryOne(`SELECT COUNT(*) AS cnt FROM media_expiry_jobs WHERE status IN ('failed', 'retry_scheduled')`),
      this.db.queryOne(`SELECT COUNT(*) AS cnt FROM media_expiry_jobs WHERE status = 'pending'`),
      this.db.queryOne(`SELECT COUNT(*) AS cnt FROM reports WHERE status IN ('open', 'reviewing')`),
      this.db.queryOne(`SELECT COUNT(*) AS cnt FROM call_sessions WHERE state IN ('ringing', 'connecting', 'connected')`),
    ]);

    const configRows = await this.db.queryAll(
      `SELECT key, value, updated_at FROM app_config WHERE key NOT LIKE 'dev_auth_%' ORDER BY key ASC`,
    );

    return {
      status: 'healthy',
      timestamp: Date.now(),
      providers: {
        authMode: this.config.authMode,
        storageMode: this.config.storageMode,
        sfu: this.sfu.getStatus(),
        turnConfigured: Boolean(this.config.turnUrls && this.config.turnSharedSecret),
        firestore: this.firestoreUsers ? this.firestoreUsers.getStatus() : { enabled: false },
        huggingfaceData: this.hfDataSync ? this.hfDataSync.getStatus() : { enabled: false },
      },
      metrics: {
        totalUsers: Number(users?.cnt || 0),
        activeUsers: Number(activeUsers?.cnt || 0),
        onlineUsers: Number(onlineUsers?.cnt || 0),
        suspendedUsers: Number(suspendedUsers?.cnt || 0),
        deletedUsers: Number(deletedUsers?.cnt || 0),
        adminUsers: Number(adminUsers?.cnt || 0),
        totalMessages: Number(messages?.cnt || 0),
        activeCalls: Number(activeCalls?.cnt || 0),
        openReports: Number(openReports?.cnt || 0),
        activeMediaObjects: Number(media?.active_count || 0),
        activeMediaBytes: Number(media?.active_bytes || 0),
        pendingExpiryJobs: Number(pendingJobs?.cnt || 0),
        failedOrRetryingJobs: Number(failedJobs?.cnt || 0),
      },
      featureConfig: configRows,
    };
  }

  async listUsers(adminUser, queryOrOptions = {}, maybeLimit = 50) {
    this._requireAdmin(adminUser);
    const opts =
      typeof queryOrOptions === 'string'
        ? { q: queryOrOptions, limit: maybeLimit }
        : queryOrOptions || {};

    const search = String(opts.q || '').trim().toLowerCase();
    const statusFilter = String(opts.status || 'all').toLowerCase();
    const roleFilter = String(opts.role || 'all').toLowerCase();
    const safeLimit = Math.min(Math.max(1, Number(opts.limit) || 50), 100);
    const safeOffset = Math.max(0, Number(opts.offset) || 0);

    const clauses = [];
    const params = [];

    if (statusFilter === 'active' || statusFilter === 'suspended' || statusFilter === 'deleted') {
      clauses.push('u.account_status = ?');
      params.push(statusFilter);
    } else if (statusFilter === 'non_deleted') {
      clauses.push("u.account_status != 'deleted'");
    }

    if (roleFilter === 'user' || roleFilter === 'admin') {
      clauses.push('u.role = ?');
      params.push(roleFilter);
    }

    if (search) {
      clauses.push(
        `(LOWER(COALESCE(p.display_name, '')) LIKE ? OR LOWER(COALESCE(un.username, '')) LIKE ? OR LOWER(COALESCE(un.chatmail, '')) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(COALESCE(u.phone_number, '')) LIKE ? OR LOWER(u.id) LIKE ?)`,
      );
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat, pat, pat);
    }

    const whereSql = clauses.length > 0 ? clauses.join(' AND ') : '1=1';

    const [countRow, summaryRow, rows] = await Promise.all([
      this.db.queryOne(
        `SELECT COUNT(*) AS total
         FROM users u
         LEFT JOIN usernames un ON un.user_id = u.id
         LEFT JOIN profiles p ON p.user_id = u.id
         WHERE ${whereSql}`,
        params,
      ),
      this.db.queryOne(
        `SELECT COUNT(*) AS total_all,
                SUM(CASE WHEN account_status = 'active' THEN 1 ELSE 0 END) AS active,
                SUM(CASE WHEN account_status = 'suspended' THEN 1 ELSE 0 END) AS suspended,
                SUM(CASE WHEN account_status = 'deleted' THEN 1 ELSE 0 END) AS deleted,
                SUM(CASE WHEN account_status != 'deleted' AND role = 'admin' THEN 1 ELSE 0 END) AS admins
         FROM users`,
      ),
      this.db.queryAll(
        `SELECT u.id, u.firebase_uid, u.email, u.phone_number, u.email_verified,
                u.account_status, u.suspension_reason, u.role, u.created_at, u.updated_at, u.deleted_at,
                un.username, un.chatmail,
                p.display_name, p.bio, p.avatar_url,
                pres.is_online, pres.last_seen_at,
                (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id) AS message_count,
                (SELECT COUNT(*) FROM conversation_members cm WHERE cm.user_id = u.id AND cm.deleted_at IS NULL) AS conversation_count,
                (SELECT COUNT(*) FROM group_members gm WHERE gm.user_id = u.id) AS group_count,
                (SELECT COUNT(*) FROM device_sessions ds WHERE ds.user_id = u.id AND ds.is_active = 1) AS active_device_count,
                (SELECT COUNT(*) FROM media_objects mo WHERE mo.uploader_id = u.id AND mo.upload_status = 'active') AS media_count,
                (SELECT COALESCE(SUM(mo.size_bytes), 0) FROM media_objects mo WHERE mo.uploader_id = u.id AND mo.upload_status = 'active') AS media_bytes
         FROM users u
         LEFT JOIN usernames un ON un.user_id = u.id
         LEFT JOIN profiles p ON p.user_id = u.id
         LEFT JOIN user_presence pres ON pres.user_id = u.id
         WHERE ${whereSql}
         ORDER BY CASE u.account_status WHEN 'active' THEN 0 WHEN 'suspended' THEN 1 ELSE 2 END, u.created_at DESC
         LIMIT ? OFFSET ?`,
        [...params, safeLimit, safeOffset],
      ),
    ]);

    const total = Number(countRow?.total || 0);
    return {
      users: rows.map((r) => ({
        id: r.id,
        firebaseUid: r.firebase_uid,
        username: r.username,
        chatmail: r.chatmail,
        displayName: r.display_name,
        bio: r.bio || '',
        avatarUrl: r.avatar_url || null,
        email: r.email,
        phoneNumber: r.phone_number || null,
        emailVerified: Boolean(r.email_verified),
        accountStatus: r.account_status,
        suspensionReason: r.suspension_reason,
        role: r.role,
        isOnline: Boolean(r.is_online),
        lastSeenAt: r.last_seen_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        deletedAt: r.deleted_at || null,
        messageCount: Number(r.message_count || 0),
        conversationCount: Number(r.conversation_count || 0),
        groupCount: Number(r.group_count || 0),
        activeDeviceCount: Number(r.active_device_count || 0),
        mediaCount: Number(r.media_count || 0),
        mediaBytes: Number(r.media_bytes || 0),
      })),
      total,
      limit: safeLimit,
      offset: safeOffset,
      hasMore: safeOffset + rows.length < total,
      summary: {
        totalAll: Number(summaryRow?.total_all || 0),
        active: Number(summaryRow?.active || 0),
        suspended: Number(summaryRow?.suspended || 0),
        deleted: Number(summaryRow?.deleted || 0),
        admins: Number(summaryRow?.admins || 0),
      },
    };
  }

  async getUserDetail(adminUser, targetUserId) {
    this._requireAdmin(adminUser);
    const target = await this._requireTargetUser(targetUserId, { allowDeleted: true });

    const [presence, privacy, stats, chatmailHistory, devices, groups, recentReports, recentAuditLogs] =
      await Promise.all([
        this.db.queryOne('SELECT * FROM user_presence WHERE user_id = ?', [targetUserId]),
        this.db.queryOne('SELECT * FROM user_privacy WHERE user_id = ?', [targetUserId]),
        this.db.queryOne(
          `SELECT
             (SELECT COUNT(*) FROM messages WHERE sender_id = ?) AS messages_sent,
             (SELECT COUNT(*) FROM conversation_members WHERE user_id = ? AND deleted_at IS NULL) AS conversations,
             (SELECT COUNT(*) FROM group_members WHERE user_id = ?) AS groups,
             (SELECT COUNT(*) FROM media_objects WHERE uploader_id = ? AND upload_status = 'active') AS media_count,
             (SELECT COALESCE(SUM(size_bytes), 0) FROM media_objects WHERE uploader_id = ? AND upload_status = 'active') AS media_bytes`,
          [targetUserId, targetUserId, targetUserId, targetUserId, targetUserId],
        ),
        this.db.queryAll(
          `SELECT chatmail, username, is_current, reserved_at, released_at
           FROM chatmail_reservations WHERE owner_user_id = ? ORDER BY reserved_at DESC`,
          [targetUserId],
        ),
        this.db.queryAll(
          `SELECT id, device_label, platform, is_active, last_active_at, created_at
           FROM device_sessions WHERE user_id = ? ORDER BY last_active_at DESC LIMIT 20`,
          [targetUserId],
        ),
        this.db.queryAll(
          `SELECT g.id, g.name, gm.role, gm.joined_at
           FROM group_members gm
           JOIN groups g ON g.id = gm.group_id
           WHERE gm.user_id = ? ORDER BY gm.joined_at DESC`,
          [targetUserId],
        ),
        this.db.queryAll(
          `SELECT id, category, details, status, created_at, reporter_user_id, reported_user_id
           FROM reports WHERE reported_user_id = ? OR reporter_user_id = ? ORDER BY created_at DESC LIMIT 15`,
          [targetUserId, targetUserId],
        ),
        this.db.queryAll(
          `SELECT a.*, p.display_name AS admin_name, un.chatmail AS admin_chatmail
           FROM admin_audit_logs a
           LEFT JOIN profiles p ON p.user_id = a.admin_user_id
           LEFT JOIN usernames un ON un.user_id = a.admin_user_id
           WHERE a.target_id = ?
           ORDER BY a.created_at DESC LIMIT 20`,
          [targetUserId],
        ),
      ]);

    return {
      user: {
        id: target.id,
        firebaseUid: target.firebase_uid,
        username: target.username,
        chatmail: target.chatmail,
        displayName: target.display_name,
        bio: target.bio || '',
        avatarUrl: target.avatar_url || null,
        qrToken: target.qr_token || null,
        email: target.email,
        phoneNumber: target.phone_number || null,
        emailVerified: Boolean(target.email_verified),
        accountStatus: target.account_status,
        suspensionReason: target.suspension_reason,
        role: target.role,
        isOnline: Boolean(presence?.is_online),
        activeConnections: Number(presence?.active_connections || 0),
        lastSeenAt: presence?.last_seen_at || null,
        createdAt: target.created_at,
        updatedAt: target.updated_at,
        deletedAt: target.deleted_at || null,
      },
      stats: {
        messagesSent: Number(stats?.messages_sent || 0),
        conversations: Number(stats?.conversations || 0),
        groups: Number(stats?.groups || 0),
        mediaCount: Number(stats?.media_count || 0),
        mediaBytes: Number(stats?.media_bytes || 0),
      },
      privacy: privacy || null,
      chatmailHistory,
      devices,
      groups,
      recentReports,
      recentAuditLogs,
    };
  }

  async updateUser(adminUser, targetUserId, body = {}) {
    this._requireAdmin(adminUser);
    const target = await this._requireTargetUser(targetUserId);
    const now = Date.now();
    const statements = [];
    const changes = {};

    // Profile displayName / bio updates
    let nextDisplayName = target.display_name;
    let nextBio = target.bio || '';
    let profileTouched = false;

    if (body.displayName !== undefined) {
      nextDisplayName = validateDisplayName(body.displayName);
      changes.displayName = nextDisplayName;
      profileTouched = true;
    }
    if (body.bio !== undefined) {
      nextBio = validateBio(body.bio);
      changes.bio = nextBio;
      profileTouched = true;
    }
    if (profileTouched) {
      statements.push({
        sql: 'UPDATE profiles SET display_name = ?, bio = ?, updated_at = ? WHERE user_id = ?',
        params: [nextDisplayName, nextBio, now, targetUserId],
      });
    }

    // Role & emailVerified updates
    let nextRole = target.role;
    let nextVerified = target.email_verified;
    let userRowTouched = false;

    if (body.role !== undefined) {
      const requestedRole = String(body.role).trim().toLowerCase();
      if (requestedRole !== 'user' && requestedRole !== 'admin') {
        throw new AppError(400, 'INVALID_ROLE', 'Role must be either "user" or "admin".');
      }
      if (targetUserId === adminUser.id && requestedRole !== 'admin') {
        throw new AppError(400, 'CANNOT_DEMOTE_SELF', 'Administrators cannot remove their own admin role.');
      }
      if (target.role === 'admin' && requestedRole !== 'admin') {
        const otherAdmins = await this.db.queryOne(
          "SELECT COUNT(*) AS cnt FROM users WHERE account_status != 'deleted' AND role = 'admin' AND id != ?",
          [targetUserId],
        );
        if (Number(otherAdmins?.cnt || 0) === 0) {
          throw new AppError(400, 'LAST_ADMIN_PROTECTED', 'Cannot demote the last remaining administrator.');
        }
      }
      nextRole = requestedRole;
      changes.role = nextRole;
      userRowTouched = true;
    }

    if (body.emailVerified !== undefined) {
      nextVerified = body.emailVerified ? 1 : 0;
      changes.emailVerified = Boolean(nextVerified);
      userRowTouched = true;
    }

    if (userRowTouched) {
      statements.push({
        sql: 'UPDATE users SET role = ?, email_verified = ?, updated_at = ? WHERE id = ?',
        params: [nextRole, nextVerified, now, targetUserId],
      });
    }

    if (statements.length > 0) {
      statements.push(this._auditStatement(adminUser.id, 'update_user', 'user', targetUserId, changes, now));
      await this.db.atomicBatch(statements);

      if (profileTouched && this.firestoreUsers && target.firebase_uid) {
        await this.firestoreUsers.syncProfileUpdated({
          firebaseUid: target.firebase_uid,
          user: {
            id: target.id,
            username: target.username,
            chatmail: target.chatmail,
            displayName: nextDisplayName,
            bio: nextBio,
            avatarUrl: target.avatar_url || null,
            qrToken: target.qr_token,
            updatedAt: now,
          },
        });
      }
    }

    if (body.accountStatus !== undefined) {
      if (body.accountStatus !== 'active' && body.accountStatus !== 'suspended') {
        throw new AppError(400, 'INVALID_ACCOUNT_STATUS', 'Account status must be "active" or "suspended".');
      }
      await this.setUserSuspension(adminUser, targetUserId, {
        suspended: body.accountStatus === 'suspended',
        reason: body.suspensionReason || '',
      });
    }

    return this.getUserDetail(adminUser, targetUserId);
  }

  async setUserSuspension(adminUser, targetUserId, { suspended, reason = '' }) {
    this._requireAdmin(adminUser);
    if (targetUserId === adminUser.id) {
      throw new AppError(400, 'CANNOT_SUSPEND_SELF', 'Administrators cannot suspend their own account.');
    }
    const target = await this._requireTargetUser(targetUserId);

    const now = Date.now();
    const nextStatus = suspended ? 'suspended' : 'active';
    const cleanReason = suspended ? String(reason || 'Policy violation').slice(0, 300) : null;

    await this.db.atomicBatch([
      {
        sql: `UPDATE users SET account_status = ?, suspension_reason = ?, updated_at = ? WHERE id = ?`,
        params: [nextStatus, cleanReason, now, targetUserId],
      },
      this._auditStatement(
        adminUser.id,
        suspended ? 'suspend_user' : 'unsuspend_user',
        'user',
        targetUserId,
        { reason: cleanReason },
        now,
      ),
    ]);

    if (this.firestoreUsers && target.firebase_uid) {
      await this.firestoreUsers.syncUserSuspended({
        userId: targetUserId,
        firebaseUid: target.firebase_uid,
        accountStatus: nextStatus,
      });
    }
    if (suspended && this.realtime) {
      this.realtime.emitToUser(targetUserId, { type: 'account.suspended', reason: cleanReason });
      this.realtime.disconnectUser?.(targetUserId, 4003, 'Account suspended');
    }
    return { userId: targetUserId, accountStatus: nextStatus, reason: cleanReason };
  }

  async revokeUserSessions(adminUser, targetUserId) {
    this._requireAdmin(adminUser);
    await this._requireTargetUser(targetUserId);
    const now = Date.now();

    await this.db.atomicBatch([
      {
        sql: `UPDATE device_sessions SET is_active = 0, last_active_at = ? WHERE user_id = ?`,
        params: [now, targetUserId],
      },
      {
        sql: `UPDATE user_presence SET is_online = 0, active_connections = 0, last_seen_at = ?, updated_at = ? WHERE user_id = ?`,
        params: [now, now, targetUserId],
      },
      this._auditStatement(adminUser.id, 'revoke_sessions', 'user', targetUserId, {}, now),
    ]);

    if (this.realtime) {
      this.realtime.emitToUser(targetUserId, { type: 'session.revoked', reason: 'Signed out by administrator.' });
      this.realtime.disconnectUser?.(targetUserId, 4001, 'Session revoked by admin');
    }
    return { userId: targetUserId, revoked: true };
  }

  async deleteUserAccount(adminUser, targetUserId) {
    this._requireAdmin(adminUser);
    if (targetUserId === adminUser.id) {
      throw new AppError(400, 'CANNOT_DELETE_SELF', 'Use Account Settings to delete your own account.');
    }
    const target = await this._requireTargetUser(targetUserId);

    if (this.authService) {
      await this.authService.deleteAccount(targetUserId);
    } else {
      const now = Date.now();
      const tombEmail = `deleted_${targetUserId}@deleted.chatx.invalid`;
      await this.db.atomicBatch([
        {
          sql: `UPDATE users SET email = ?, phone_number = NULL, account_status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?`,
          params: [tombEmail, now, now, targetUserId],
        },
        {
          sql: `UPDATE chatmail_reservations SET is_current = 0, released_at = COALESCE(released_at, ?) WHERE owner_user_id = ?`,
          params: [now, targetUserId],
        },
        { sql: `DELETE FROM usernames WHERE user_id = ?`, params: [targetUserId] },
        {
          sql: `UPDATE profiles SET display_name = 'Deleted User', bio = '', avatar_media_id = NULL, avatar_url = NULL, updated_at = ? WHERE user_id = ?`,
          params: [now, targetUserId],
        },
        {
          sql: `UPDATE device_sessions SET is_active = 0, push_endpoint = NULL, fcm_token = NULL, last_active_at = ? WHERE user_id = ?`,
          params: [now, targetUserId],
        },
        {
          sql: `UPDATE user_presence SET is_online = 0, active_connections = 0, last_seen_at = ?, updated_at = ? WHERE user_id = ?`,
          params: [now, now, targetUserId],
        },
      ]);
      if (this.firestoreUsers && target.firebase_uid) {
        await this.firestoreUsers.syncUserDeleted({
          userId: targetUserId,
          firebaseUid: target.firebase_uid,
          currentChatmail: target.chatmail || null,
        });
      }
    }

    const audit = this._auditStatement(adminUser.id, 'delete_user', 'user', targetUserId, {
      previousChatmail: target.chatmail,
    });
    await this.db.execute(audit.sql, audit.params);

    if (this.realtime) {
      this.realtime.emitToUser(targetUserId, { type: 'account.deleted' });
      this.realtime.disconnectUser?.(targetUserId, 4003, 'Account deleted by admin');
    }
    return { deleted: true, userId: targetUserId };
  }

  async listReports(adminUser, status = '') {
    this._requireAdmin(adminUser);
    const params = [];
    let where = '1=1';
    if (status) {
      where = 'r.status = ?';
      params.push(status);
    }
    return this.db.queryAll(
      `SELECT r.*,
              rep.display_name AS reporter_name, rep_un.chatmail AS reporter_chatmail,
              tgt.display_name AS target_name, tgt_un.chatmail AS target_chatmail
       FROM reports r
       LEFT JOIN profiles rep ON rep.user_id = r.reporter_user_id
       LEFT JOIN usernames rep_un ON rep_un.user_id = r.reporter_user_id
       LEFT JOIN profiles tgt ON tgt.user_id = r.reported_user_id
       LEFT JOIN usernames tgt_un ON tgt_un.user_id = r.reported_user_id
       WHERE ${where}
       ORDER BY r.created_at DESC
       LIMIT 100`,
      params,
    );
  }

  async updateReport(adminUser, reportId, { status, resolutionNotes = '' }) {
    this._requireAdmin(adminUser);
    const allowed = new Set(['open', 'reviewing', 'resolved', 'dismissed']);
    if (!allowed.has(status)) {
      throw new AppError(400, 'INVALID_STATUS', 'Invalid report status.');
    }
    const now = Date.now();
    await this.db.atomicBatch([
      {
        sql: `UPDATE reports SET status = ?, reviewed_by_admin_id = ?, resolution_notes = ?, updated_at = ? WHERE id = ?`,
        params: [status, adminUser.id, String(resolutionNotes || '').slice(0, 500), now, reportId],
      },
      this._auditStatement(adminUser.id, 'update_report', 'report', reportId, { status }, now),
    ]);
    return { reportId, status };
  }

  async listAuditLogs(adminUser, limit = 60) {
    this._requireAdmin(adminUser);
    const safeLimit = Math.min(Math.max(1, Number(limit) || 60), 200);
    return this.db.queryAll(
      `SELECT a.*, p.display_name AS admin_name, un.chatmail AS admin_chatmail
       FROM admin_audit_logs a
       LEFT JOIN profiles p ON p.user_id = a.admin_user_id
       LEFT JOIN usernames un ON un.user_id = a.admin_user_id
       ORDER BY a.created_at DESC
       LIMIT ?`,
      [safeLimit],
    );
  }

  async listExpiryJobs(adminUser) {
    this._requireAdmin(adminUser);
    return this.db.queryAll(
      `SELECT j.*, m.object_key, m.purpose, m.size_bytes, m.upload_status
       FROM media_expiry_jobs j
       JOIN media_objects m ON m.id = j.media_id
       ORDER BY CASE j.status WHEN 'failed' THEN 0 WHEN 'retry_scheduled' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END, j.updated_at DESC
       LIMIT 100`,
    );
  }

  async runCleanupNow(adminUser) {
    this._requireAdmin(adminUser);
    return this.mediaService.runCleanupSweep(Date.now());
  }

  async syncHuggingFaceNow(adminUser) {
    this._requireAdmin(adminUser);
    if (!this.hfDataSync || !this.hfDataSync.isConfigured()) {
      throw new AppError(
        503,
        'HF_DATA_NOT_CONFIGURED',
        'Hugging Face chat data storage requires HF_TOKEN and HF_REPO_ID (or HF_DATA_REPO_ID) in server environment.',
      );
    }
    return this.hfDataSync.syncNow('manual_admin');
  }

  async updateFeatureConfig(adminUser, key, value) {
    this._requireAdmin(adminUser);
    const cleanKey = String(key || '').trim().slice(0, 64);
    if (!cleanKey) throw new AppError(400, 'INVALID_CONFIG_KEY', 'Config key is required.');
    const now = Date.now();
    await this.db.atomicBatch([
      {
        sql: `INSERT INTO app_config (key, value, updated_by_user_id, updated_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by_user_id = excluded.updated_by_user_id, updated_at = excluded.updated_at`,
        params: [cleanKey, String(value ?? '').slice(0, 500), adminUser.id, now],
      },
      this._auditStatement(adminUser.id, 'update_config', 'app_config', cleanKey, { value: String(value ?? '') }, now),
    ]);
    return { key: cleanKey, value: String(value ?? '') };
  }
}
