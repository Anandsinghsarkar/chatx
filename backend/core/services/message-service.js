import { randomId } from '../crypto.js';
import { AppError } from '../errors.js';

/**
 * Handles realtime messaging, delivery/read receipts, replies, forwarding,
 * editing, delete for me/everyone, reactions, starring, pinning, search, and disappearing timers.
 */
export class MessageService {
  constructor({ db, mediaService, pushService, realtime }) {
    this.db = db;
    this.mediaService = mediaService;
    this.pushService = pushService;
    this.realtime = realtime;
  }

  async _getMemberAndConv(userId, conversationId) {
    const row = await this.db.queryOne(
      `SELECT cm.*, c.type AS conv_type, c.group_id, c.disappearing_seconds
       FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id
       WHERE cm.conversation_id = ? AND cm.user_id = ?`,
      [conversationId, userId],
    );
    if (!row) {
      throw new AppError(403, 'NOT_CONVERSATION_MEMBER', 'You are not a member of this conversation.');
    }
    return row;
  }

  async _assertCanSend(userId, convRow) {
    if (convRow.conv_type === 'direct') {
      const other = await this.db.queryOne(
        'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ? LIMIT 1',
        [convRow.conversation_id, userId],
      );
      if (other) {
        const blocked = await this.db.queryOne(
          `SELECT blocker_user_id FROM blocked_users
           WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
          [userId, other.user_id, other.user_id, userId],
        );
        if (blocked) {
          throw new AppError(
            403,
            'USER_BLOCKED',
            blocked.blocker_user_id === userId
              ? 'You blocked this user. Unblock them in Privacy Settings to send messages.'
              : 'You cannot send messages to this user.',
          );
        }
      }
    } else if (convRow.group_id) {
      const grp = await this.db.queryOne(
        `SELECT g.who_can_send, gm.role
         FROM groups g
         JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
         WHERE g.id = ?`,
        [userId, convRow.group_id],
      );
      if (!grp) {
        throw new AppError(403, 'NOT_GROUP_MEMBER', 'You are no longer a member of this group.');
      }
      if (grp.who_can_send === 'admins' && grp.role === 'member') {
        throw new AppError(403, 'ADMIN_ONLY_MESSAGING', 'Only group admins can send messages in this group.');
      }
    }
  }

  async _hydrateMessages(userId, rows) {
    if (rows.length === 0) return [];
    const now = Date.now();
    const out = [];

    for (const r of rows) {
      const reactionsRows = await this.db.queryAll(
        'SELECT emoji, user_id FROM message_reactions WHERE message_id = ?',
        [r.id],
      );
      const reactionSummary = {};
      for (const rx of reactionsRows) {
        if (!reactionSummary[rx.emoji]) {
          reactionSummary[rx.emoji] = { emoji: rx.emoji, count: 0, reactedByMe: false };
        }
        reactionSummary[rx.emoji].count++;
        if (rx.user_id === userId) reactionSummary[rx.emoji].reactedByMe = true;
      }

      const receipts = await this.db.queryAll(
        'SELECT user_id, status FROM message_receipts WHERE message_id = ?',
        [r.id],
      );
      let aggregateStatus = 'sent';
      if (receipts.length > 0) {
        const allRead = receipts.every((x) => x.status === 'read');
        const anyDelivered = receipts.some((x) => x.status === 'delivered' || x.status === 'read');
        if (allRead) aggregateStatus = 'read';
        else if (anyDelivered) aggregateStatus = 'delivered';
      }

      let media = null;
      if (r.media_id && !r.deleted_for_everyone_at) {
        const m = await this.db.queryOne('SELECT * FROM media_objects WHERE id = ?', [r.media_id]);
        if (m) {
          const isExpired =
            m.upload_status === 'expired' ||
            m.upload_status === 'deleted' ||
            (m.expires_at && now >= Number(m.expires_at));
          media = {
            id: m.id,
            filename: m.original_filename,
            mimeType: m.mime_type,
            sizeBytes: m.size_bytes,
            width: m.width,
            height: m.height,
            expiresAt: m.expires_at,
            expired: Boolean(isExpired),
            downloadUrl: isExpired ? null : await this.mediaService.buildSignedMediaUrl(m.id, userId),
          };
        }
      }

      let replyTo = null;
      if (r.reply_to_message_id) {
        const ref = await this.db.queryOne(
          `SELECT m.id, m.type, m.body, m.deleted_for_everyone_at, p.display_name
           FROM messages m
           JOIN profiles p ON p.user_id = m.sender_id
           WHERE m.id = ?`,
          [r.reply_to_message_id],
        );
        if (ref) {
          replyTo = {
            id: ref.id,
            senderName: ref.display_name,
            type: ref.type,
            body: ref.deleted_for_everyone_at
              ? 'This message was deleted'
              : ref.type === 'image'
                ? ref.body || 'Photo'
                : ref.body,
          };
        }
      }

      out.push({
        id: r.id,
        conversationId: r.conversation_id,
        senderId: r.sender_id,
        senderName: r.sender_name,
        senderChatmail: r.sender_chatmail,
        type: r.type,
        body: r.deleted_for_everyone_at ? 'This message was deleted' : r.body,
        deletedForEveryone: Boolean(r.deleted_for_everyone_at),
        forwarded: Boolean(r.forwarded_from_message_id),
        editedAt: r.edited_at,
        expiresAt: r.expires_at,
        createdAt: r.created_at,
        status: r.sender_id === userId ? aggregateStatus : null,
        reactions: Object.values(reactionSummary),
        isStarred: Boolean(r.is_starred),
        isPinned: Boolean(r.is_pinned),
        media,
        replyTo,
      });
    }

    return out;
  }

  async listMessages(userId, conversationId, { before = null, limit = 50, q = '' } = {}) {
    const member = await this._getMemberAndConv(userId, conversationId);
    const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 100);
    const now = Date.now();

    const params = [userId, userId, conversationId, conversationId, member.cleared_before_ts, now];
    let filterSql = '';
    if (before) {
      filterSql += ' AND m.created_at < ?';
      params.push(Number(before));
    }
    if (q && String(q).trim()) {
      filterSql += ' AND LOWER(m.body) LIKE ? AND m.deleted_for_everyone_at IS NULL';
      params.push(`%${String(q).trim().toLowerCase()}%`);
    }
    params.push(safeLimit);

    const rows = await this.db.queryAll(
      `SELECT m.*,
              p.display_name AS sender_name,
              un.chatmail AS sender_chatmail,
              CASE WHEN sm.message_id IS NOT NULL THEN 1 ELSE 0 END AS is_starred,
              CASE WHEN pm.message_id IS NOT NULL THEN 1 ELSE 0 END AS is_pinned
       FROM messages m
       JOIN profiles p ON p.user_id = m.sender_id
       LEFT JOIN usernames un ON un.user_id = m.sender_id
       LEFT JOIN message_hidden_for mh ON mh.message_id = m.id AND mh.user_id = ?
       LEFT JOIN starred_messages sm ON sm.message_id = m.id AND sm.user_id = ?
       LEFT JOIN pinned_messages pm ON pm.message_id = m.id AND pm.conversation_id = ?
       WHERE m.conversation_id = ?
         AND m.created_at > ?
         AND (m.expires_at IS NULL OR m.expires_at > ?)
         AND mh.message_id IS NULL
         ${filterSql}
       ORDER BY m.created_at DESC
       LIMIT ?`,
      params,
    );

    // Mark fetched messages from others as delivered automatically
    await this.markConversationDelivered(userId, conversationId);

    const hydrated = await this._hydrateMessages(userId, rows.reverse());
    const pinnedRows = await this.db.queryAll(
      `SELECT pm.message_id, m.body, m.type, p.display_name
       FROM pinned_messages pm
       JOIN messages m ON m.id = pm.message_id
       JOIN profiles p ON p.user_id = m.sender_id
       WHERE pm.conversation_id = ? AND m.deleted_for_everyone_at IS NULL
       ORDER BY pm.pinned_at DESC`,
      [conversationId],
    );

    return {
      messages: hydrated,
      lastReadAt: Number(member.last_read_at || 0),
      pinnedMessages: pinnedRows.map((p) => ({
        id: p.message_id,
        type: p.type,
        body: p.type === 'image' ? p.body || 'Photo' : p.body,
        senderName: p.display_name,
      })),
      hasMore: rows.length === safeLimit,
    };
  }

  async sendMessage(userId, conversationId, { type = 'text', body = '', mediaId = null, replyToMessageId = null }) {
    const conv = await this._getMemberAndConv(userId, conversationId);
    await this._assertCanSend(userId, conv);

    if (type !== 'text' && type !== 'image') {
      throw new AppError(400, 'INVALID_MESSAGE_TYPE', 'Only text and image messages are supported.');
    }

    const cleanBody = String(body || '').replace(/\u0000/g, '').trim();
    if (type === 'text' && !cleanBody) {
      throw new AppError(400, 'EMPTY_MESSAGE', 'Message text cannot be empty.');
    }
    if (cleanBody.length > 4000) {
      throw new AppError(400, 'MESSAGE_TOO_LONG', 'Message text cannot exceed 4000 characters.');
    }

    if (type === 'image') {
      if (!mediaId) {
        throw new AppError(400, 'MEDIA_REQUIRED', 'mediaId is required for image messages.');
      }
      const media = await this.db.queryOne(
        'SELECT id, uploader_id, purpose, upload_status, expires_at FROM media_objects WHERE id = ?',
        [mediaId],
      );
      if (!media || media.uploader_id !== userId || media.purpose !== 'chat_image' || media.upload_status !== 'active') {
        throw new AppError(400, 'INVALID_MEDIA', 'Invalid or unavailable image reference.');
      }
    }

    if (replyToMessageId) {
      const ref = await this.db.queryOne(
        'SELECT id FROM messages WHERE id = ? AND conversation_id = ?',
        [replyToMessageId, conversationId],
      );
      if (!ref) {
        throw new AppError(400, 'INVALID_REPLY_TARGET', 'Reply target message not found in this conversation.');
      }
    }

    const now = Date.now();
    const messageId = randomId();
    const expiresAt = Number(conv.disappearing_seconds) > 0 ? now + Number(conv.disappearing_seconds) * 1000 : null;
    const preview = type === 'image' ? (cleanBody ? `Photo: ${cleanBody.slice(0, 80)}` : 'Photo') : cleanBody.slice(0, 120);

    const members = await this.db.queryAll(
      'SELECT user_id FROM conversation_members WHERE conversation_id = ?',
      [conversationId],
    );

    const statements = [
      {
        sql: `INSERT INTO messages (id, conversation_id, sender_id, type, body, media_id, reply_to_message_id, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [messageId, conversationId, userId, type, cleanBody, mediaId, replyToMessageId, expiresAt, now],
      },
      {
        sql: `UPDATE conversations
              SET last_message_id = ?, last_message_preview = ?, last_message_sender_id = ?,
                  last_message_type = ?, last_message_at = ?, updated_at = ?
              WHERE id = ?`,
        params: [messageId, preview, userId, type, now, now, conversationId],
      },
      {
        sql: `UPDATE conversation_members SET last_read_at = ?, last_delivered_at = ? WHERE conversation_id = ? AND user_id = ?`,
        params: [now, now, conversationId, userId],
      },
    ];

    for (const m of members) {
      if (m.user_id !== userId) {
        statements.push({
          sql: `INSERT INTO message_receipts (message_id, user_id, status, updated_at)
                VALUES (?, ?, 'sent', ?)`,
          params: [messageId, m.user_id, now],
        });
      }
    }

    await this.db.atomicBatch(statements);

    const inserted = await this.db.queryAll(
      `SELECT m.*, p.display_name AS sender_name, un.chatmail AS sender_chatmail, 0 AS is_starred, 0 AS is_pinned
       FROM messages m
       JOIN profiles p ON p.user_id = m.sender_id
       LEFT JOIN usernames un ON un.user_id = m.sender_id
       WHERE m.id = ?`,
      [messageId],
    );
    const [message] = await this._hydrateMessages(userId, inserted);

    const recipientIds = members.map((m) => m.user_id).filter((id) => id !== userId);
    if (this.realtime) {
      for (const uid of members.map((m) => m.user_id)) {
        const perUserMsg = uid === userId ? message : (await this._hydrateMessages(uid, inserted))[0];
        this.realtime.emitToUser(uid, {
          type: 'message.created',
          conversationId,
          message: perUserMsg,
        });
      }
    }
    if (this.pushService) {
      await this.pushService.notifyNewMessage({
        conversationId,
        isGroup: conv.conv_type === 'group',
        senderId: userId,
        senderName: message.senderName,
        preview,
        recipientIds,
      });
    }

    return message;
  }

  async markConversationDelivered(userId, conversationId) {
    const now = Date.now();
    const updated = await this.db.queryAll(
      `SELECT mr.message_id, m.sender_id
       FROM message_receipts mr
       JOIN messages m ON m.id = mr.message_id
       WHERE m.conversation_id = ? AND mr.user_id = ? AND mr.status = 'sent'`,
      [conversationId, userId],
    );
    if (updated.length === 0) return { updated: 0 };

    await this.db.atomicBatch([
      {
        sql: `UPDATE message_receipts
              SET status = 'delivered', delivered_at = COALESCE(delivered_at, ?), updated_at = ?
              WHERE user_id = ? AND status = 'sent'
                AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)`,
        params: [now, now, userId, conversationId],
      },
      {
        sql: `UPDATE conversation_members SET last_delivered_at = ? WHERE conversation_id = ? AND user_id = ?`,
        params: [now, conversationId, userId],
      },
    ]);

    if (this.realtime) {
      const senders = new Set(updated.map((u) => u.sender_id));
      for (const senderId of senders) {
        this.realtime.emitToUser(senderId, {
          type: 'receipt.updated',
          conversationId,
          status: 'delivered',
          byUserId: userId,
          messageIds: updated.filter((u) => u.sender_id === senderId).map((u) => u.message_id),
        });
      }
    }

    return { updated: updated.length };
  }

  async markConversationRead(userId, conversationId) {
    const conv = await this._getMemberAndConv(userId, conversationId);
    const now = Date.now();

    // Always update the reader's own unread cursor (ANSI-SQL compatible with SQLite, D1 & Postgres)
    await this.db.execute(
      'UPDATE conversation_members SET last_read_at = ?, last_delivered_at = CASE WHEN last_delivered_at >= ? THEN last_delivered_at ELSE ? END WHERE conversation_id = ? AND user_id = ?',
      [now, now, now, conversationId, userId],
    );

    const myPrivacy = await this.db.queryOne(
      'SELECT read_receipts_enabled FROM user_privacy WHERE user_id = ?',
      [userId],
    );
    const canSendReceipts = !myPrivacy || Number(myPrivacy.read_receipts_enabled) === 1;

    if (!canSendReceipts) {
      // Still mark as delivered so sender sees delivered ticks, but suppress read ticks
      await this.markConversationDelivered(userId, conversationId);
      return { readCursorUpdated: true, readReceiptsSent: false };
    }

    const pending = await this.db.queryAll(
      `SELECT mr.message_id, m.sender_id
       FROM message_receipts mr
       JOIN messages m ON m.id = mr.message_id
       WHERE m.conversation_id = ? AND mr.user_id = ? AND mr.status != 'read'`,
      [conversationId, userId],
    );

    if (pending.length > 0) {
      await this.db.execute(
        `UPDATE message_receipts
         SET status = 'read', delivered_at = COALESCE(delivered_at, ?), read_at = ?, updated_at = ?
         WHERE user_id = ? AND status != 'read'
           AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)`,
        [now, now, now, userId, conversationId],
      );

      if (this.realtime) {
        const senders = new Set(pending.map((p) => p.sender_id));
        for (const senderId of senders) {
          // In direct chats, if sender disabled read receipts, suppress emitting read event to them too
          if (conv.conv_type === 'direct') {
            const senderPrivacy = await this.db.queryOne(
              'SELECT read_receipts_enabled FROM user_privacy WHERE user_id = ?',
              [senderId],
            );
            if (senderPrivacy && Number(senderPrivacy.read_receipts_enabled) === 0) continue;
          }
          this.realtime.emitToUser(senderId, {
            type: 'receipt.updated',
            conversationId,
            status: 'read',
            byUserId: userId,
            messageIds: pending.filter((p) => p.sender_id === senderId).map((p) => p.message_id),
          });
        }
      }
    }

    return { readCursorUpdated: true, readReceiptsSent: true, updated: pending.length };
  }

  async editMessage(userId, messageId, newBody) {
    const msg = await this.db.queryOne('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    if (msg.sender_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only edit your own messages.');
    }
    if (msg.deleted_for_everyone_at) {
      throw new AppError(400, 'MESSAGE_DELETED', 'Cannot edit a deleted message.');
    }
    if (msg.type !== 'text') {
      throw new AppError(400, 'EDIT_NOT_SUPPORTED', 'Only text messages can be edited.');
    }
    const clean = String(newBody || '').trim();
    if (!clean || clean.length > 4000) {
      throw new AppError(400, 'INVALID_MESSAGE', 'Edited message must be 1 to 4000 characters.');
    }
    const now = Date.now();
    await this.db.execute('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?', [clean, now, messageId]);
    await this.db.execute(
      `UPDATE conversations SET last_message_preview = ?, updated_at = ? WHERE id = ? AND last_message_id = ?`,
      [clean.slice(0, 120), now, msg.conversation_id, messageId],
    );

    if (this.realtime) {
      const members = await this.db.queryAll('SELECT user_id FROM conversation_members WHERE conversation_id = ?', [msg.conversation_id]);
      for (const m of members) {
        this.realtime.emitToUser(m.user_id, {
          type: 'message.edited',
          conversationId: msg.conversation_id,
          messageId,
          body: clean,
          editedAt: now,
        });
      }
    }
    return { messageId, body: clean, editedAt: now };
  }

  async deleteMessage(userId, messageId, mode = 'me') {
    const msg = await this.db.queryOne('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    const member = await this._getMemberAndConv(userId, msg.conversation_id);

    const now = Date.now();
    if (mode === 'me') {
      await this.db.execute(
        `INSERT INTO message_hidden_for (message_id, user_id, hidden_at) VALUES (?, ?, ?)
         ON CONFLICT(message_id, user_id) DO NOTHING`,
        [messageId, userId, now],
      );
      return { messageId, mode: 'me', deleted: true };
    }

    if (mode === 'everyone') {
      let allowed = msg.sender_id === userId;
      if (!allowed && member.group_id) {
        const gm = await this.db.queryOne(
          'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
          [member.group_id, userId],
        );
        if (gm && (gm.role === 'owner' || gm.role === 'admin')) allowed = true;
      }
      if (!allowed) {
        throw new AppError(403, 'FORBIDDEN', 'Only the sender or a group admin can delete a message for everyone.');
      }

      await this.db.atomicBatch([
        {
          sql: `UPDATE messages SET deleted_for_everyone_at = ?, body = '' WHERE id = ?`,
          params: [now, messageId],
        },
        {
          sql: `UPDATE conversations SET last_message_preview = 'This message was deleted', updated_at = ?
                WHERE id = ? AND last_message_id = ?`,
          params: [now, msg.conversation_id, messageId],
        },
      ]);

      if (msg.media_id) {
        await this.mediaService.scheduleImmediateDeletion(msg.media_id);
      }

      if (this.realtime) {
        const members = await this.db.queryAll(
          'SELECT user_id FROM conversation_members WHERE conversation_id = ?',
          [msg.conversation_id],
        );
        for (const m of members) {
          this.realtime.emitToUser(m.user_id, {
            type: 'message.deleted',
            conversationId: msg.conversation_id,
            messageId,
            deletedForEveryoneAt: now,
          });
        }
      }
      return { messageId, mode: 'everyone', deletedForEveryoneAt: now };
    }

    throw new AppError(400, 'INVALID_DELETE_MODE', 'Delete mode must be "me" or "everyone".');
  }

  async forwardMessage(userId, messageId, targetConversationIds) {
    const src = await this.db.queryOne('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!src || src.deleted_for_everyone_at) {
      throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Source message not found or deleted.');
    }
    await this._getMemberAndConv(userId, src.conversation_id);
    if (!Array.isArray(targetConversationIds) || targetConversationIds.length === 0 || targetConversationIds.length > 10) {
      throw new AppError(400, 'INVALID_TARGETS', 'Select between 1 and 10 target conversations.');
    }

    let forwardMediaId = null;
    if (src.type === 'image' && src.media_id) {
      const m = await this.db.queryOne('SELECT id, upload_status, expires_at FROM media_objects WHERE id = ?', [src.media_id]);
      if (!m || m.upload_status !== 'active' || (m.expires_at && Date.now() >= Number(m.expires_at))) {
        throw new AppError(410, 'MEDIA_EXPIRED', 'Cannot forward an expired image.');
      }
      forwardMediaId = m.id;
    }

    const created = [];
    for (const targetConvId of targetConversationIds) {
      const conv = await this._getMemberAndConv(userId, targetConvId);
      await this._assertCanSend(userId, conv);

      const now = Date.now();
      const newId = randomId();
      const preview = src.type === 'image' ? (src.body ? `Photo: ${src.body}` : 'Photo') : src.body.slice(0, 120);
      const expiresAt = Number(conv.disappearing_seconds) > 0 ? now + Number(conv.disappearing_seconds) * 1000 : null;
      const members = await this.db.queryAll('SELECT user_id FROM conversation_members WHERE conversation_id = ?', [targetConvId]);

      const stmts = [
        {
          sql: `INSERT INTO messages (id, conversation_id, sender_id, type, body, media_id, forwarded_from_message_id, forwarded_from_user_id, expires_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [newId, targetConvId, userId, src.type, src.body, forwardMediaId, src.id, src.sender_id, expiresAt, now],
        },
        {
          sql: `UPDATE conversations
                SET last_message_id = ?, last_message_preview = ?, last_message_sender_id = ?, last_message_type = ?, last_message_at = ?, updated_at = ?
                WHERE id = ?`,
          params: [newId, preview, userId, src.type, now, now, targetConvId],
        },
      ];
      for (const m of members) {
        if (m.user_id !== userId) {
          stmts.push({
            sql: `INSERT INTO message_receipts (message_id, user_id, status, updated_at) VALUES (?, ?, 'sent', ?)`,
            params: [newId, m.user_id, now],
          });
        }
      }
      await this.db.atomicBatch(stmts);

      const row = await this.db.queryAll(
        `SELECT m.*, p.display_name AS sender_name, un.chatmail AS sender_chatmail, 0 AS is_starred, 0 AS is_pinned
         FROM messages m
         JOIN profiles p ON p.user_id = m.sender_id
         LEFT JOIN usernames un ON un.user_id = m.sender_id
         WHERE m.id = ?`,
        [newId],
      );
      const [hydrated] = await this._hydrateMessages(userId, row);
      created.push(hydrated);
      if (this.realtime) {
        for (const m of members) {
          const msgForUser = m.user_id === userId ? hydrated : (await this._hydrateMessages(m.user_id, row))[0];
          this.realtime.emitToUser(m.user_id, { type: 'message.created', conversationId: targetConvId, message: msgForUser });
        }
      }
    }
    return created;
  }

  async setReaction(userId, messageId, emoji) {
    const msg = await this.db.queryOne('SELECT id, conversation_id, deleted_for_everyone_at FROM messages WHERE id = ?', [messageId]);
    if (!msg || msg.deleted_for_everyone_at) {
      throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    }
    await this._getMemberAndConv(userId, msg.conversation_id);

    const existing = await this.db.queryOne(
      'SELECT emoji FROM message_reactions WHERE message_id = ? AND user_id = ?',
      [messageId, userId],
    );

    if (!emoji || (existing && existing.emoji === emoji)) {
      await this.db.execute('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?', [messageId, userId]);
    } else {
      const cleanEmoji = String(emoji).trim().slice(0, 16);
      await this.db.execute(
        `INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at`,
        [messageId, userId, cleanEmoji, Date.now()],
      );
    }

    const reactionsRows = await this.db.queryAll(
      'SELECT emoji, user_id FROM message_reactions WHERE message_id = ?',
      [messageId],
    );
    if (this.realtime) {
      const members = await this.db.queryAll('SELECT user_id FROM conversation_members WHERE conversation_id = ?', [msg.conversation_id]);
      for (const m of members) {
        const grouped = {};
        for (const rx of reactionsRows) {
          if (!grouped[rx.emoji]) grouped[rx.emoji] = { emoji: rx.emoji, count: 0, reactedByMe: false };
          grouped[rx.emoji].count++;
          if (rx.user_id === m.user_id) grouped[rx.emoji].reactedByMe = true;
        }
        this.realtime.emitToUser(m.user_id, {
          type: 'message.reactions',
          conversationId: msg.conversation_id,
          messageId,
          reactions: Object.values(grouped),
        });
      }
    }
    return { messageId, reactionsCount: reactionsRows.length };
  }

  async toggleStarMessage(userId, messageId, starred) {
    const msg = await this.db.queryOne('SELECT id, conversation_id FROM messages WHERE id = ?', [messageId]);
    if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    await this._getMemberAndConv(userId, msg.conversation_id);

    if (starred) {
      await this.db.execute(
        `INSERT INTO starred_messages (user_id, message_id, conversation_id, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, message_id) DO NOTHING`,
        [userId, messageId, msg.conversation_id, Date.now()],
      );
    } else {
      await this.db.execute('DELETE FROM starred_messages WHERE user_id = ? AND message_id = ?', [userId, messageId]);
    }
    return { messageId, isStarred: Boolean(starred) };
  }

  async listStarredMessages(userId) {
    const rows = await this.db.queryAll(
      `SELECT m.*, p.display_name AS sender_name, un.chatmail AS sender_chatmail, 1 AS is_starred, 0 AS is_pinned
       FROM starred_messages sm
       JOIN messages m ON m.id = sm.message_id
       JOIN profiles p ON p.user_id = m.sender_id
       LEFT JOIN usernames un ON un.user_id = m.sender_id
       WHERE sm.user_id = ? AND m.deleted_for_everyone_at IS NULL
       ORDER BY sm.created_at DESC
       LIMIT 100`,
      [userId],
    );
    return this._hydrateMessages(userId, rows);
  }

  async togglePinMessage(userId, conversationId, messageId, pinned) {
    const conv = await this._getMemberAndConv(userId, conversationId);
    const msg = await this.db.queryOne(
      'SELECT id FROM messages WHERE id = ? AND conversation_id = ? AND deleted_for_everyone_at IS NULL',
      [messageId, conversationId],
    );
    if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found in this conversation.');

    if (conv.group_id) {
      const gm = await this.db.queryOne(
        'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
        [conv.group_id, userId],
      );
      if (!gm || gm.role === 'member') {
        throw new AppError(403, 'ADMIN_REQUIRED', 'Only group admins can pin or unpin messages.');
      }
    }

    if (pinned) {
      await this.db.execute(
        `INSERT INTO pinned_messages (conversation_id, message_id, pinned_by_user_id, pinned_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id, message_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
        [conversationId, messageId, userId, Date.now()],
      );
    } else {
      await this.db.execute(
        'DELETE FROM pinned_messages WHERE conversation_id = ? AND message_id = ?',
        [conversationId, messageId],
      );
    }
    return { conversationId, messageId, isPinned: Boolean(pinned) };
  }

  async setDisappearingTimer(userId, conversationId, seconds) {
    const conv = await this._getMemberAndConv(userId, conversationId);
    if (conv.group_id) {
      const gm = await this.db.queryOne('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?', [conv.group_id, userId]);
      if (!gm || gm.role === 'member') {
        throw new AppError(403, 'ADMIN_REQUIRED', 'Only group admins can change disappearing message settings.');
      }
    }
    const allowed = new Set([0, 3600, 86400, 604800, 2592000]); // Off, 1h, 24h, 7d, 30d
    const sec = Number(seconds) || 0;
    if (!allowed.has(sec)) {
      throw new AppError(400, 'INVALID_TIMER', 'Disappearing message timer must be Off, 1h, 24h, 7d, or 30d.');
    }
    await this.db.execute(
      'UPDATE conversations SET disappearing_seconds = ?, updated_at = ? WHERE id = ?',
      [sec, Date.now(), conversationId],
    );
    return { conversationId, disappearingSeconds: sec };
  }

  async setTyping(userId, conversationId, isTyping) {
    await this._getMemberAndConv(userId, conversationId);
    const now = Date.now();
    const expiresAt = now + 6000;
    await this.db.execute(
      `INSERT INTO typing_presence (conversation_id, user_id, is_typing, updated_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, user_id) DO UPDATE SET is_typing = excluded.is_typing, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
      [conversationId, userId, isTyping ? 1 : 0, now, expiresAt],
    );

    if (this.realtime) {
      const profile = await this.db.queryOne('SELECT display_name FROM profiles WHERE user_id = ?', [userId]);
      const members = await this.db.queryAll('SELECT user_id FROM conversation_members WHERE conversation_id = ?', [conversationId]);
      for (const m of members) {
        if (m.user_id !== userId) {
          this.realtime.emitToUser(m.user_id, {
            type: 'typing.updated',
            conversationId,
            userId,
            displayName: profile?.display_name || 'User',
            isTyping: Boolean(isTyping),
          });
        }
      }
    }
    return { conversationId, isTyping: Boolean(isTyping) };
  }
}
