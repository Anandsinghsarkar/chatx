import { randomId } from '../crypto.js';
import { AppError } from '../errors.js';

/**
 * Group management, granular admin/member permissions, invitations, and realtime group metadata.
 */
export class GroupService {
  constructor({ db, profileService, mediaService, pushService, realtime }) {
    this.db = db;
    this.profileService = profileService;
    this.mediaService = mediaService;
    this.pushService = pushService;
    this.realtime = realtime;
  }

  async _requireRole(groupId, userId, allowedRoles = ['owner', 'admin', 'member']) {
    const member = await this.db.queryOne(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, userId],
    );
    if (!member) {
      throw new AppError(403, 'NOT_GROUP_MEMBER', 'You are not a member of this group.');
    }
    if (!allowedRoles.includes(member.role)) {
      throw new AppError(403, 'INSUFFICIENT_GROUP_PERMISSIONS', 'You do not have permission for this group action.');
    }
    return member.role;
  }

  async _canInviteUser(inviterId, targetUserId) {
    const blocked = await this.db.queryOne(
      `SELECT 1 AS ok FROM blocked_users
       WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
      [inviterId, targetUserId, targetUserId, inviterId],
    );
    if (blocked) return { allowed: false, reason: 'blocked' };

    const priv = await this.db.queryOne(
      'SELECT group_invite_permission FROM user_privacy WHERE user_id = ?',
      [targetUserId],
    );
    const perm = priv?.group_invite_permission || 'everyone';
    if (perm === 'nobody') return { allowed: false, reason: 'privacy_nobody' };
    if (perm === 'contacts') {
      const contact = await this.db.queryOne(
        `SELECT 1 AS ok
         FROM conversation_members cm1
         JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
         WHERE cm1.user_id = ? AND cm2.user_id = ? LIMIT 1`,
        [inviterId, targetUserId],
      );
      if (!contact) return { allowed: false, reason: 'privacy_contacts' };
    }
    return { allowed: true };
  }

  async createGroup(creatorId, { name, description = '', avatarMediaId = null, memberUserIds = [], whoCanSend = 'all', whoCanEditInfo = 'admins', whoCanAddMembers = 'admins' }) {
    const cleanName = String(name || '').trim();
    if (cleanName.length < 1 || cleanName.length > 60) {
      throw new AppError(400, 'INVALID_GROUP_NAME', 'Group name must be between 1 and 60 characters.');
    }
    const cleanDesc = String(description || '').trim().slice(0, 300);

    if (avatarMediaId) {
      const m = await this.db.queryOne(
        'SELECT id, uploader_id, purpose, upload_status FROM media_objects WHERE id = ?',
        [avatarMediaId],
      );
      if (!m || m.uploader_id !== creatorId || m.purpose !== 'group_avatar' || m.upload_status !== 'active') {
        throw new AppError(400, 'INVALID_GROUP_AVATAR', 'Invalid group avatar media.');
      }
    }

    const now = Date.now();
    const groupId = randomId();
    const conversationId = randomId();

    const stmts = [
      {
        sql: `INSERT INTO conversations (id, type, group_id, last_message_preview, last_message_at, created_at, updated_at)
              VALUES (?, 'group', ?, ?, ?, ?, ?)`,
        params: [conversationId, groupId, `Group created`, now, now, now],
      },
      {
        sql: `INSERT INTO groups (id, conversation_id, name, description, avatar_media_id, created_by_user_id, who_can_send, who_can_edit_info, who_can_add_members, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          groupId,
          conversationId,
          cleanName,
          cleanDesc,
          avatarMediaId,
          creatorId,
          whoCanSend === 'admins' ? 'admins' : 'all',
          whoCanEditInfo === 'all' ? 'all' : 'admins',
          whoCanAddMembers === 'all' ? 'all' : 'admins',
          now,
          now,
        ],
      },
      {
        sql: `INSERT INTO group_members (group_id, user_id, role, added_by_user_id, joined_at) VALUES (?, ?, 'owner', ?, ?)`,
        params: [groupId, creatorId, creatorId, now],
      },
      {
        sql: `INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)`,
        params: [conversationId, creatorId, now],
      },
    ];

    await this.db.atomicBatch(stmts);

    const uniqueTargets = Array.from(new Set(Array.isArray(memberUserIds) ? memberUserIds : []))
      .filter((id) => id && id !== creatorId);

    const invited = [];
    const skipped = [];
    for (const targetId of uniqueTargets) {
      const check = await this._canInviteUser(creatorId, targetId);
      if (!check.allowed) {
        skipped.push({ userId: targetId, reason: check.reason });
        continue;
      }
      const invId = randomId();
      await this.db.execute(
        `INSERT INTO group_invitations (id, group_id, invited_user_id, invited_by_user_id, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
        [invId, groupId, targetId, creatorId, now, now + 7 * 86400_000],
      );
      invited.push({ invitationId: invId, userId: targetId });
      if (this.realtime) {
        this.realtime.emitToUser(targetId, { type: 'group.invitation', groupId, groupName: cleanName, invitationId: invId });
      }
      if (this.pushService) {
        await this.pushService.notifyGroupInvitation({ groupName: cleanName, invitedUserId: targetId });
      }
    }

    const group = await this.getGroupProfile(creatorId, groupId);
    return { group, invited, skipped };
  }

  async listMyGroups(userId, q = '') {
    const search = String(q || '').trim().toLowerCase();
    const rows = await this.db.queryAll(
      `SELECT g.id, g.conversation_id, g.name, g.description, g.avatar_media_id, g.avatar_url,
              g.who_can_send, g.who_can_edit_info, g.who_can_add_members, g.created_at,
              gm.role AS my_role,
              (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id) AS member_count
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = ?
       ORDER BY g.updated_at DESC`,
      [userId],
    );

    const out = [];
    for (const r of rows) {
      if (search && !`${r.name} ${r.description}`.toLowerCase().includes(search)) continue;
      out.push({
        id: r.id,
        conversationId: r.conversation_id,
        name: r.name,
        description: r.description,
        avatarUrl: r.avatar_media_id ? await this.mediaService.buildSignedMediaUrl(r.avatar_media_id, userId) : r.avatar_url,
        whoCanSend: r.who_can_send,
        whoCanEditInfo: r.who_can_edit_info,
        whoCanAddMembers: r.who_can_add_members,
        myRole: r.my_role,
        memberCount: Number(r.member_count),
        createdAt: r.created_at,
      });
    }
    return out;
  }

  async getGroupProfile(userId, groupId) {
    const myRole = await this._requireRole(groupId, userId);
    const grp = await this.db.queryOne('SELECT * FROM groups WHERE id = ?', [groupId]);
    if (!grp) throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found.');

    const memberRows = await this.db.queryAll(
      `SELECT gm.user_id, gm.role, gm.joined_at
       FROM group_members gm
       WHERE gm.group_id = ?
       ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, gm.joined_at ASC`,
      [groupId],
    );

    const members = [];
    for (const mr of memberRows) {
      try {
        const prof = await this.profileService.getPublicProfile(userId, mr.user_id);
        members.push({ ...prof, role: mr.role, joinedAt: mr.joined_at });
      } catch {
        // skip deleted
      }
    }

    const pendingInvites = await this.db.queryAll(
      `SELECT gi.id, gi.invited_user_id, gi.created_at, p.display_name, un.chatmail
       FROM group_invitations gi
       JOIN profiles p ON p.user_id = gi.invited_user_id
       LEFT JOIN usernames un ON un.user_id = gi.invited_user_id
       WHERE gi.group_id = ? AND gi.status = 'pending'`,
      [groupId],
    );

    return {
      id: grp.id,
      conversationId: grp.conversation_id,
      name: grp.name,
      description: grp.description,
      avatarUrl: grp.avatar_media_id ? await this.mediaService.buildSignedMediaUrl(grp.avatar_media_id, userId) : grp.avatar_url,
      createdByUserId: grp.created_by_user_id,
      whoCanSend: grp.who_can_send,
      whoCanEditInfo: grp.who_can_edit_info,
      whoCanAddMembers: grp.who_can_add_members,
      maxMembers: grp.max_members,
      myRole,
      members,
      pendingInvitations: pendingInvites.map((p) => ({
        id: p.id,
        userId: p.invited_user_id,
        displayName: p.display_name,
        chatmail: p.chatmail,
        createdAt: p.created_at,
      })),
      createdAt: grp.created_at,
    };
  }

  async updateGroup(userId, groupId, body) {
    const role = await this._requireRole(groupId, userId);
    const grp = await this.db.queryOne('SELECT * FROM groups WHERE id = ?', [groupId]);
    if (!grp) throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found.');

    if (grp.who_can_edit_info === 'admins' && role === 'member') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Only group admins can edit group info.');
    }

    const updatesPermissions =
      body.whoCanSend !== undefined || body.whoCanEditInfo !== undefined || body.whoCanAddMembers !== undefined;
    if (updatesPermissions && role === 'member') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Only group admins can modify group permissions.');
    }

    const nextName = body.name !== undefined ? String(body.name).trim() : grp.name;
    if (nextName.length < 1 || nextName.length > 60) {
      throw new AppError(400, 'INVALID_GROUP_NAME', 'Group name must be between 1 and 60 characters.');
    }
    const nextDesc = body.description !== undefined ? String(body.description).trim().slice(0, 300) : grp.description;
    let nextAvatarMediaId = grp.avatar_media_id;
    if (body.removeAvatar === true) {
      if (grp.avatar_media_id) await this.mediaService.scheduleImmediateDeletion(grp.avatar_media_id);
      nextAvatarMediaId = null;
    } else if (body.avatarMediaId !== undefined) {
      const m = await this.db.queryOne(
        'SELECT id, uploader_id, purpose, upload_status FROM media_objects WHERE id = ?',
        [body.avatarMediaId],
      );
      if (!m || m.uploader_id !== userId || m.purpose !== 'group_avatar' || m.upload_status !== 'active') {
        throw new AppError(400, 'INVALID_GROUP_AVATAR', 'Invalid group avatar media.');
      }
      if (grp.avatar_media_id && grp.avatar_media_id !== body.avatarMediaId) {
        await this.mediaService.scheduleImmediateDeletion(grp.avatar_media_id);
      }
      nextAvatarMediaId = body.avatarMediaId;
    }

    const nextSend = body.whoCanSend ? (body.whoCanSend === 'admins' ? 'admins' : 'all') : grp.who_can_send;
    const nextEdit = body.whoCanEditInfo ? (body.whoCanEditInfo === 'all' ? 'all' : 'admins') : grp.who_can_edit_info;
    const nextAdd = body.whoCanAddMembers ? (body.whoCanAddMembers === 'all' ? 'all' : 'admins') : grp.who_can_add_members;

    await this.db.execute(
      `UPDATE groups
       SET name = ?, description = ?, avatar_media_id = ?,
           who_can_send = ?, who_can_edit_info = ?, who_can_add_members = ?, updated_at = ?
       WHERE id = ?`,
      [nextName, nextDesc, nextAvatarMediaId, nextSend, nextEdit, nextAdd, Date.now(), groupId],
    );

    return this.getGroupProfile(userId, groupId);
  }

  async addOrInviteMember(actorId, groupId, targetUserId, { mode = 'direct' } = {}) {
    const actorRole = await this._requireRole(groupId, actorId);
    const grp = await this.db.queryOne('SELECT * FROM groups WHERE id = ?', [groupId]);
    if (grp.who_can_add_members === 'admins' && actorRole === 'member') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Only group admins can add or invite members.');
    }

    const target = await this.db.queryOne('SELECT id, account_status FROM users WHERE id = ?', [targetUserId]);
    if (!target || target.account_status !== 'active') {
      throw new AppError(404, 'USER_NOT_FOUND', 'Target user not found.');
    }

    const already = await this.db.queryOne(
      'SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, targetUserId],
    );
    if (already) {
      throw new AppError(409, 'ALREADY_MEMBER', 'User is already a member of this group.');
    }

    const countRow = await this.db.queryOne('SELECT COUNT(*) AS cnt FROM group_members WHERE group_id = ?', [groupId]);
    if (Number(countRow?.cnt || 0) >= Number(grp.max_members || 256)) {
      throw new AppError(400, 'GROUP_FULL', 'Group member limit reached.');
    }

    const perm = await this._canInviteUser(actorId, targetUserId);
    if (!perm.allowed) {
      throw new AppError(403, 'INVITE_RESTRICTED', 'This user’s privacy settings prevent adding or inviting them to groups.');
    }

    const now = Date.now();
    if (mode === 'invite') {
      const invId = randomId();
      await this.db.execute(
        `INSERT INTO group_invitations (id, group_id, invited_user_id, invited_by_user_id, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
        [invId, groupId, targetUserId, actorId, now, now + 7 * 86400_000],
      );
      if (this.realtime) {
        this.realtime.emitToUser(targetUserId, { type: 'group.invitation', groupId, groupName: grp.name, invitationId: invId });
      }
      if (this.pushService) {
        await this.pushService.notifyGroupInvitation({ groupName: grp.name, invitedUserId: targetUserId });
      }
      return { invitationId: invId, status: 'pending' };
    }

    await this.db.atomicBatch([
      {
        sql: `INSERT INTO group_members (group_id, user_id, role, added_by_user_id, joined_at)
              VALUES (?, ?, 'member', ?, ?)`,
        params: [groupId, targetUserId, actorId, now],
      },
      {
        sql: `INSERT INTO conversation_members (conversation_id, user_id, joined_at)
              VALUES (?, ?, ?) ON CONFLICT(conversation_id, user_id) DO UPDATE SET deleted_at = NULL`,
        params: [grp.conversation_id, targetUserId, now],
      },
    ]);
    if (this.realtime) {
      this.realtime.emitToUser(targetUserId, { type: 'group.added', groupId, groupName: grp.name });
    }
    return { added: true, userId: targetUserId };
  }

  async listMyInvitations(userId) {
    const rows = await this.db.queryAll(
      `SELECT gi.*, g.name AS group_name, g.description AS group_description,
              p.display_name AS invited_by_name, un.chatmail AS invited_by_chatmail
       FROM group_invitations gi
       JOIN groups g ON g.id = gi.group_id
       JOIN profiles p ON p.user_id = gi.invited_by_user_id
       LEFT JOIN usernames un ON un.user_id = gi.invited_by_user_id
       WHERE gi.invited_user_id = ? AND gi.status = 'pending' AND gi.expires_at > ?
       ORDER BY gi.created_at DESC`,
      [userId, Date.now()],
    );
    return rows.map((r) => ({
      id: r.id,
      groupId: r.group_id,
      groupName: r.group_name,
      groupDescription: r.group_description,
      invitedByName: r.invited_by_name,
      invitedByChatmail: r.invited_by_chatmail,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    }));
  }

  async respondToInvitation(userId, invitationId, accept) {
    const inv = await this.db.queryOne(
      `SELECT gi.*, g.conversation_id FROM group_invitations gi
       JOIN groups g ON g.id = gi.group_id
       WHERE gi.id = ? AND gi.invited_user_id = ?`,
      [invitationId, userId],
    );
    if (!inv || inv.status !== 'pending') {
      throw new AppError(404, 'INVITATION_NOT_FOUND', 'Pending invitation not found.');
    }
    const now = Date.now();
    if (now > Number(inv.expires_at)) {
      await this.db.execute(`UPDATE group_invitations SET status = 'expired' WHERE id = ?`, [invitationId]);
      throw new AppError(410, 'INVITATION_EXPIRED', 'This group invitation has expired.');
    }

    if (!accept) {
      await this.db.execute(
        `UPDATE group_invitations SET status = 'declined', responded_at = ? WHERE id = ?`,
        [now, invitationId],
      );
      return { invitationId, status: 'declined' };
    }

    await this.db.atomicBatch([
      {
        sql: `UPDATE group_invitations SET status = 'accepted', responded_at = ? WHERE id = ?`,
        params: [now, invitationId],
      },
      {
        sql: `INSERT INTO group_members (group_id, user_id, role, added_by_user_id, joined_at)
              VALUES (?, ?, 'member', ?, ?) ON CONFLICT(group_id, user_id) DO NOTHING`,
        params: [inv.group_id, userId, inv.invited_by_user_id, now],
      },
      {
        sql: `INSERT INTO conversation_members (conversation_id, user_id, joined_at)
              VALUES (?, ?, ?) ON CONFLICT(conversation_id, user_id) DO UPDATE SET deleted_at = NULL`,
        params: [inv.conversation_id, userId, now],
      },
    ]);
    return { invitationId, status: 'accepted', groupId: inv.group_id };
  }

  async setMemberRole(actorId, groupId, targetUserId, newRole) {
    const actorRole = await this._requireRole(groupId, actorId, ['owner', 'admin']);
    if (newRole !== 'admin' && newRole !== 'member') {
      throw new AppError(400, 'INVALID_ROLE', 'Role must be admin or member.');
    }
    const target = await this.db.queryOne(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, targetUserId],
    );
    if (!target) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Target user is not in this group.');
    if (target.role === 'owner') {
      throw new AppError(403, 'CANNOT_DEMOTE_OWNER', 'Group owner role cannot be demoted directly.');
    }
    if (actorRole !== 'owner' && target.role === 'admin' && newRole === 'member') {
      throw new AppError(403, 'OWNER_REQUIRED', 'Only the group owner can demote another admin.');
    }
    await this.db.execute(
      'UPDATE group_members SET role = ? WHERE group_id = ? AND user_id = ?',
      [newRole, groupId, targetUserId],
    );
    return { groupId, userId: targetUserId, role: newRole };
  }

  async removeMember(actorId, groupId, targetUserId) {
    const actorRole = await this._requireRole(groupId, actorId, ['owner', 'admin']);
    const target = await this.db.queryOne(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, targetUserId],
    );
    if (!target) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Target user is not a member of this group.');
    if (target.role === 'owner') {
      throw new AppError(403, 'CANNOT_REMOVE_OWNER', 'The group owner cannot be removed.');
    }
    if (target.role === 'admin' && actorRole !== 'owner') {
      throw new AppError(403, 'OWNER_REQUIRED', 'Only the group owner can remove an admin.');
    }
    const grp = await this.db.queryOne('SELECT conversation_id FROM groups WHERE id = ?', [groupId]);
    await this.db.atomicBatch([
      { sql: 'DELETE FROM group_members WHERE group_id = ? AND user_id = ?', params: [groupId, targetUserId] },
      { sql: 'DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', params: [grp.conversation_id, targetUserId] },
    ]);
    return { groupId, removedUserId: targetUserId };
  }

  async leaveGroup(userId, groupId) {
    const role = await this._requireRole(groupId, userId);
    const grp = await this.db.queryOne('SELECT conversation_id FROM groups WHERE id = ?', [groupId]);

    if (role === 'owner') {
      const successor = await this.db.queryOne(
        `SELECT user_id FROM group_members
         WHERE group_id = ? AND user_id != ?
         ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at ASC
         LIMIT 1`,
        [groupId, userId],
      );
      if (successor) {
        await this.db.execute(
          `UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?`,
          [groupId, successor.user_id],
        );
      } else {
        // Last member leaving -> delete group
        return this.deleteGroup(userId, groupId);
      }
    }

    await this.db.atomicBatch([
      { sql: 'DELETE FROM group_members WHERE group_id = ? AND user_id = ?', params: [groupId, userId] },
      { sql: 'DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', params: [grp.conversation_id, userId] },
    ]);
    return { groupId, left: true };
  }

  async deleteGroup(actorId, groupId) {
    await this._requireRole(groupId, actorId, ['owner', 'admin']);
    const grp = await this.db.queryOne('SELECT conversation_id, avatar_media_id FROM groups WHERE id = ?', [groupId]);
    if (!grp) throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found.');

    if (grp.avatar_media_id) {
      await this.mediaService.scheduleImmediateDeletion(grp.avatar_media_id);
    }

    await this.db.atomicBatch([
      { sql: 'DELETE FROM groups WHERE id = ?', params: [groupId] },
      { sql: 'DELETE FROM conversations WHERE id = ?', params: [grp.conversation_id] },
    ]);
    return { groupId, deleted: true };
  }
}
