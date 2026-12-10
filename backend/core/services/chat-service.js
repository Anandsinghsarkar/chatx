import { randomId } from '../crypto.js';
import { AppError } from '../errors.js';

/**
 * Manages direct & group conversations list, filtering, search, pin/mute/archive/favorite,
 * per-user Clear Chat / Delete Chat, and sanitized TXT chat export.
 */
export class ChatService {
  constructor({ db, profileService, mediaService, realtime }) {
    this.db = db;
    this.profileService = profileService;
    this.mediaService = mediaService;
    this.realtime = realtime;
  }

  async getOrCreateDirectConversation(userId, targetUserId) {
    if (userId === targetUserId) {
      throw new AppError(400, 'SELF_CHAT_INVALID', 'You cannot start a direct conversation with yourself.');
    }
    const target = await this.db.queryOne(
      'SELECT id, account_status FROM users WHERE id = ?',
      [targetUserId],
    );
    if (!target || target.account_status === 'deleted') {
      throw new AppError(404, 'USER_NOT_FOUND', 'Recipient user not found.');
    }

    const sorted = [userId, targetUserId].sort();
    const directKey = `${sorted[0]}:${sorted[1]}`;

    let conv = await this.db.queryOne(
      'SELECT * FROM conversations WHERE direct_key = ?',
      [directKey],
    );

    if (!conv) {
      const blocked = await this.db.queryOne(
        `SELECT 1 AS ok FROM blocked_users
         WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
        [userId, targetUserId, targetUserId, userId],
      );
      if (blocked) {
        throw new AppError(403, 'USER_BLOCKED', 'Cannot start conversation because one account has blocked the other.');
      }

      const convId = randomId();
      const now = Date.now();
      try {
        await this.db.atomicBatch([
          {
            sql: `INSERT INTO conversations (id, type, direct_key, created_at, updated_at)
                  VALUES (?, 'direct', ?, ?, ?)`,
            params: [convId, directKey, now, now],
          },
          {
            sql: `INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)`,
            params: [convId, userId, now],
          },
          {
            sql: `INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)`,
            params: [convId, targetUserId, now],
          },
        ]);
      } catch (err) {
        // Concurrent creation fallback: fetch existing
        conv = await this.db.queryOne('SELECT * FROM conversations WHERE direct_key = ?', [directKey]);
        if (!conv) throw err;
      }
      if (!conv) {
        conv = await this.db.queryOne('SELECT * FROM conversations WHERE direct_key = ?', [directKey]);
      }
    } else {
      // Restore visibility for current user if they previously deleted the chat row
      await this.db.execute(
        'UPDATE conversation_members SET deleted_at = NULL WHERE conversation_id = ? AND user_id = ?',
        [conv.id, userId],
      );
    }

    return this.getConversationDetail(userId, conv.id);
  }

  async getConversationDetail(userId, conversationId) {
    const member = await this.db.queryOne(
      `SELECT cm.*, c.type, c.group_id, c.disappearing_seconds, c.created_at,
              c.last_message_id, c.last_message_preview, c.last_message_at, c.last_message_sender_id, c.last_message_type
       FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id
       WHERE cm.conversation_id = ? AND cm.user_id = ?`,
      [conversationId, userId],
    );
    if (!member) {
      throw new AppError(403, 'NOT_CONVERSATION_MEMBER', 'You do not have access to this conversation.');
    }

    const [fav, pin, arch, mute] = await Promise.all([
      this.db.queryOne('SELECT 1 AS ok FROM favorites WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]),
      this.db.queryOne('SELECT pinned_at FROM pinned_chats WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]),
      this.db.queryOne('SELECT archived_at FROM archived_chats WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]),
      this.db.queryOne('SELECT muted_until FROM muted_chats WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]),
    ]);

    const unreadRow = await this.db.queryOne(
      `SELECT COUNT(*) AS cnt
       FROM messages m
       LEFT JOIN message_hidden_for mh ON mh.message_id = m.id AND mh.user_id = ?
       WHERE m.conversation_id = ?
         AND m.sender_id != ?
         AND m.created_at > ?
         AND m.created_at > ?
         AND m.deleted_for_everyone_at IS NULL
         AND (m.expires_at IS NULL OR m.expires_at > ?)
         AND mh.message_id IS NULL`,
      [userId, conversationId, userId, member.cleared_before_ts, member.last_read_at, Date.now()],
    );

    // Fetch latest visible message for this user (respecting cleared_before_ts & Delete for me)
    const lastVisible = await this.db.queryOne(
      `SELECT m.id, m.sender_id, m.type, m.body, m.deleted_for_everyone_at, m.created_at
       FROM messages m
       LEFT JOIN message_hidden_for mh ON mh.message_id = m.id AND mh.user_id = ?
       WHERE m.conversation_id = ?
         AND m.created_at > ?
         AND (m.expires_at IS NULL OR m.expires_at > ?)
         AND mh.message_id IS NULL
       ORDER BY m.created_at DESC
       LIMIT 1`,
      [userId, conversationId, member.cleared_before_ts, Date.now()],
    );

    let lastPreview = null;
    let lastAt = member.created_at;
    if (lastVisible) {
      lastAt = lastVisible.created_at;
      if (lastVisible.deleted_for_everyone_at) {
        lastPreview = 'This message was deleted';
      } else if (lastVisible.type === 'image') {
        lastPreview = lastVisible.body ? `Photo: ${lastVisible.body}` : 'Photo';
      } else {
        lastPreview = lastVisible.body;
      }
    }

    // Typing users currently active in this conversation (excluding self)
    const now = Date.now();
    const typingRows = await this.db.queryAll(
      `SELECT tp.user_id, p.display_name
       FROM typing_presence tp
       JOIN profiles p ON p.user_id = tp.user_id
       WHERE tp.conversation_id = ? AND tp.user_id != ? AND tp.is_typing = 1 AND tp.expires_at > ?`,
      [conversationId, userId, now],
    );

    let peer = null;
    let group = null;
    if (member.type === 'direct') {
      const otherMember = await this.db.queryOne(
        'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ? LIMIT 1',
        [conversationId, userId],
      );
      if (otherMember) {
        peer = await this.profileService.getPublicProfile(userId, otherMember.user_id);
      }
    } else if (member.group_id) {
      const grp = await this.db.queryOne('SELECT * FROM groups WHERE id = ?', [member.group_id]);
      const countRow = await this.db.queryOne(
        'SELECT COUNT(*) AS cnt FROM group_members WHERE group_id = ?',
        [member.group_id],
      );
      const myRole = await this.db.queryOne(
        'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
        [member.group_id, userId],
      );
      if (grp) {
        group = {
          id: grp.id,
          name: grp.name,
          description: grp.description,
          avatarUrl: grp.avatar_media_id
            ? await this.mediaService.buildSignedMediaUrl(grp.avatar_media_id, userId)
            : grp.avatar_url,
          whoCanSend: grp.who_can_send,
          whoCanEditInfo: grp.who_can_edit_info,
          whoCanAddMembers: grp.who_can_add_members,
          memberCount: Number(countRow?.cnt || 0),
          myRole: myRole?.role || 'member',
        };
      }
    }

    return {
      id: conversationId,
      type: member.type,
      disappearingSeconds: Number(member.disappearing_seconds || 0),
      lastMessageId: lastVisible?.id || null,
      lastMessagePreview: lastPreview,
      lastMessageAt: lastAt,
      lastMessageSenderId: lastVisible?.sender_id || null,
      lastMessageType: lastVisible?.type || null,
      unreadCount: Number(unreadRow?.cnt || 0),
      isFavorite: Boolean(fav),
      isPinned: Boolean(pin),
      pinnedAt: pin?.pinned_at || null,
      isArchived: Boolean(arch),
      isMuted: Boolean(mute && (!mute.muted_until || Number(mute.muted_until) > now)),
      typingUsers: typingRows.map((t) => ({ userId: t.user_id, displayName: t.display_name })),
      peer,
      group,
    };
  }

  async listConversations(userId, { filter = 'all', q = '' } = {}) {
    const rows = await this.db.queryAll(
      `SELECT cm.conversation_id
       FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id
       WHERE cm.user_id = ?
         AND (cm.deleted_at IS NULL OR (c.last_message_at IS NOT NULL AND c.last_message_at > cm.deleted_at))`,
      [userId],
    );

    const items = [];
    for (const r of rows) {
      try {
        const detail = await this.getConversationDetail(userId, r.conversation_id);
        items.push(detail);
      } catch {
        // skip
      }
    }

    const search = String(q || '').trim().toLowerCase();
    const filtered = items.filter((conv) => {
      if (filter === 'archived') {
        if (!conv.isArchived) return false;
      } else {
        if (conv.isArchived) return false;
        if (filter === 'unread' && conv.unreadCount <= 0) return false;
        if (filter === 'favorites' && !conv.isFavorite) return false;
        if (filter === 'groups' && conv.type !== 'group') return false;
      }

      if (search) {
        if (conv.type === 'direct' && conv.peer) {
          const hay = `${conv.peer.displayName} ${conv.peer.username} ${conv.peer.chatmail}`.toLowerCase();
          return hay.includes(search);
        }
        if (conv.type === 'group' && conv.group) {
          return `${conv.group.name} ${conv.group.description}`.toLowerCase().includes(search);
        }
        return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.isPinned && b.isPinned && a.pinnedAt !== b.pinnedAt) {
        return (b.pinnedAt || 0) - (a.pinnedAt || 0);
      }
      return (b.lastMessageAt || 0) - (a.lastMessageAt || 0);
    });

    return filtered;
  }

  async _assertMember(userId, conversationId) {
    const m = await this.db.queryOne(
      'SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
      [conversationId, userId],
    );
    if (!m) throw new AppError(403, 'NOT_CONVERSATION_MEMBER', 'Conversation not found or unauthorized.');
  }

  async setFavorite(userId, conversationId, enabled) {
    await this._assertMember(userId, conversationId);
    if (enabled) {
      await this.db.execute(
        `INSERT INTO favorites (user_id, conversation_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO NOTHING`,
        [userId, conversationId, Date.now()],
      );
    } else {
      await this.db.execute('DELETE FROM favorites WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]);
    }
    return { conversationId, isFavorite: Boolean(enabled) };
  }

  async setPinned(userId, conversationId, enabled) {
    await this._assertMember(userId, conversationId);
    if (enabled) {
      await this.db.execute(
        `INSERT INTO pinned_chats (user_id, conversation_id, pinned_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
        [userId, conversationId, Date.now()],
      );
    } else {
      await this.db.execute('DELETE FROM pinned_chats WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]);
    }
    return { conversationId, isPinned: Boolean(enabled) };
  }

  async setArchived(userId, conversationId, enabled) {
    await this._assertMember(userId, conversationId);
    if (enabled) {
      await this.db.execute(
        `INSERT INTO archived_chats (user_id, conversation_id, archived_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET archived_at = excluded.archived_at`,
        [userId, conversationId, Date.now()],
      );
    } else {
      await this.db.execute('DELETE FROM archived_chats WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]);
    }
    return { conversationId, isArchived: Boolean(enabled) };
  }

  async setMuted(userId, conversationId, enabled, durationMs = null) {
    await this._assertMember(userId, conversationId);
    if (enabled) {
      const mutedUntil = durationMs ? Date.now() + Number(durationMs) : null;
      await this.db.execute(
        `INSERT INTO muted_chats (user_id, conversation_id, muted_until, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET muted_until = excluded.muted_until`,
        [userId, conversationId, mutedUntil, Date.now()],
      );
    } else {
      await this.db.execute('DELETE FROM muted_chats WHERE user_id = ? AND conversation_id = ?', [userId, conversationId]);
    }
    return { conversationId, isMuted: Boolean(enabled) };
  }

  /**
   * Clears ONLY the current user's conversation view. Never deletes the other user's messages.
   */
  async clearChat(userId, conversationId) {
    await this._assertMember(userId, conversationId);
    const now = Date.now();
    await this.db.execute(
      `UPDATE conversation_members
       SET cleared_before_ts = ?, last_read_at = ?
       WHERE conversation_id = ? AND user_id = ?`,
      [now, now, conversationId, userId],
    );
    return { conversationId, clearedBeforeTs: now };
  }

  /**
   * Removes the conversation from ONLY the current user's chat list and clears prior view.
   */
  async deleteChatForMe(userId, conversationId) {
    await this._assertMember(userId, conversationId);
    const now = Date.now();
    await this.db.atomicBatch([
      {
        sql: `UPDATE conversation_members
              SET deleted_at = ?, cleared_before_ts = ?, last_read_at = ?
              WHERE conversation_id = ? AND user_id = ?`,
        params: [now, now, now, conversationId, userId],
      },
      {
        sql: 'DELETE FROM pinned_chats WHERE user_id = ? AND conversation_id = ?',
        params: [userId, conversationId],
      },
      {
        sql: 'DELETE FROM archived_chats WHERE user_id = ? AND conversation_id = ?',
        params: [userId, conversationId],
      },
    ]);
    return { conversationId, deletedForMe: true };
  }

  /**
   * Exports visible messages in conversation as sanitized TXT with timestamps & sender labels.
   * Never exposes private emails, passwords, or auth/media tokens.
   */
  async exportChatTxt(userId, conversationId) {
    const detail = await this.getConversationDetail(userId, conversationId);
    const member = await this.db.queryOne(
      'SELECT cleared_before_ts FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
      [conversationId, userId],
    );
    const rows = await this.db.queryAll(
      `SELECT m.id, m.type, m.body, m.media_id, m.deleted_for_everyone_at, m.created_at, m.edited_at,
              p.display_name, un.chatmail, mo.original_filename
       FROM messages m
       JOIN profiles p ON p.user_id = m.sender_id
       LEFT JOIN usernames un ON un.user_id = m.sender_id
       LEFT JOIN media_objects mo ON mo.id = m.media_id
       LEFT JOIN message_hidden_for mh ON mh.message_id = m.id AND mh.user_id = ?
       WHERE m.conversation_id = ?
         AND m.created_at > ?
         AND (m.expires_at IS NULL OR m.expires_at > ?)
         AND mh.message_id IS NULL
       ORDER BY m.created_at ASC
       LIMIT 5000`,
      [userId, conversationId, member.cleared_before_ts, Date.now()],
    );

    const title = detail.type === 'direct'
      ? `${detail.peer?.displayName || 'User'} (${detail.peer?.chatmail || 'unknown'})`
      : detail.group?.name || 'Group Chat';

    const lines = [
      `ChatX Conversation Export`,
      `Conversation: ${title}`,
      `Exported At (UTC): ${new Date().toISOString()}`,
      `------------------------------------------------------------`,
    ];

    for (const r of rows) {
      const ts = new Date(Number(r.created_at)).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      const senderLabel = r.chatmail ? `${r.display_name} <${r.chatmail}>` : r.display_name;
      let content;
      if (r.deleted_for_everyone_at) {
        content = '[Message deleted]';
      } else if (r.type === 'image') {
        const fname = r.original_filename || 'image';
        content = r.body ? `[Image: ${fname}] ${r.body}` : `[Image: ${fname}]`;
      } else {
        content = r.body;
      }
      const editedTag = r.edited_at ? ' (edited)' : '';
      lines.push(`[${ts}] ${senderLabel}: ${content}${editedTag}`);
    }

    return {
      filename: `chatx-export-${conversationId.slice(0, 8)}.txt`,
      content: lines.join('\n') + '\n',
    };
  }
}
