import { AppError } from '../errors.js';
import { buildChatMail, validateUsername } from '../validators.js';

/**
 * Manages unique usernames, automatic ChatMail generation, availability checks,
 * atomic username changes, permanent old ChatMail reservation, and stable QR URLs.
 */
export class IdentityService {
  constructor({ db, config }) {
    this.db = db;
    this.config = config;
  }

  buildQrProfileUrl(qrToken) {
    const base = (this.config.appBaseUrl || '').replace(/\/+$/, '');
    return base ? `${base}/#/u/${qrToken}` : `chatx://u/${qrToken}`;
  }

  async checkUsernameAvailability(rawUsername, currentUserId = null) {
    const username = validateUsername(rawUsername);
    const chatmail = buildChatMail(username);

    const existing = await this.db.queryOne(
      'SELECT owner_user_id, is_current FROM chatmail_reservations WHERE chatmail = ? OR username = ?',
      [chatmail, username],
    );

    if (!existing) {
      return {
        available: true,
        username,
        chatmail,
        reason: 'available',
      };
    }

    if (currentUserId && existing.owner_user_id === currentUserId) {
      return {
        available: true,
        username,
        chatmail,
        isCurrent: Boolean(existing.is_current),
        reason: existing.is_current ? 'current' : 'previously_owned_by_you',
      };
    }

    return {
      available: false,
      username,
      chatmail,
      reason: 'taken_or_permanently_reserved',
    };
  }

  /**
   * Atomically updates a user's username and ChatMail while keeping permanent user_id,
   * preserving all chats, and keeping old ChatMails permanently reserved against other users.
   */
  async changeUsername(userId, rawUsername) {
    const nextUsername = validateUsername(rawUsername);
    const nextChatmail = buildChatMail(nextUsername);
    const now = Date.now();

    const current = await this.db.queryOne(
      'SELECT username, chatmail FROM usernames WHERE user_id = ?',
      [userId],
    );
    if (!current) {
      throw new AppError(404, 'USER_IDENTITY_MISSING', 'User identity record not found.');
    }

    if (current.username === nextUsername) {
      return {
        userId,
        username: current.username,
        chatmail: current.chatmail,
        unchanged: true,
      };
    }

    const reservation = await this.db.queryOne(
      'SELECT owner_user_id, is_current FROM chatmail_reservations WHERE chatmail = ? OR username = ?',
      [nextChatmail, nextUsername],
    );

    if (reservation && reservation.owner_user_id !== userId) {
      throw new AppError(
        409,
        'CHATMAIL_RESERVED',
        `ChatMail "${nextChatmail}" is unavailable or permanently reserved.`,
      );
    }

    const statements = [
      // Retire current reservation (keep row permanently owned by userId!)
      {
        sql: `UPDATE chatmail_reservations
              SET is_current = 0, released_at = ?
              WHERE owner_user_id = ? AND is_current = 1`,
        params: [now, userId],
      },
    ];

    if (reservation && reservation.owner_user_id === userId) {
      statements.push({
        sql: `UPDATE chatmail_reservations
              SET is_current = 1, released_at = NULL
              WHERE chatmail = ? AND owner_user_id = ?`,
        params: [nextChatmail, userId],
      });
    } else {
      statements.push({
        sql: `INSERT INTO chatmail_reservations (chatmail, username, owner_user_id, is_current, reserved_at)
              VALUES (?, ?, ?, 1, ?)`,
        params: [nextChatmail, nextUsername, userId, now],
      });
    }

    statements.push(
      {
        sql: `UPDATE usernames SET username = ?, chatmail = ?, updated_at = ? WHERE user_id = ?`,
        params: [nextUsername, nextChatmail, now, userId],
      },
      {
        sql: `UPDATE profiles SET updated_at = ? WHERE user_id = ?`,
        params: [now, userId],
      },
    );

    try {
      await this.db.atomicBatch(statements);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err?.code === '23505' || msg.includes('UNIQUE constraint failed') || msg.includes('duplicate key value')) {
        throw new AppError(409, 'CHATMAIL_RESERVED', `ChatMail "${nextChatmail}" is already taken.`);
      }
      throw err;
    }

    return {
      userId,
      username: nextUsername,
      chatmail: nextChatmail,
      previousChatmail: current.chatmail,
    };
  }
}
