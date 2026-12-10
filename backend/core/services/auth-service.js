import { randomHex, randomId } from '../crypto.js';
import { AppError } from '../errors.js';
import { buildChatMail, validateDisplayName, validateOptionalPhone, validateUsername } from '../validators.js';

/**
 * Handles user bootstrap, email verification enforcement, session sync, and account deletion.
 */
export class AuthService {
  constructor({ db, config, firestoreUsers = null }) {
    this.db = db;
    this.config = config;
    this.firestoreUsers = firestoreUsers;
  }

  _isConfiguredAdmin(claims) {
    const adminEmails = (this.config.adminEmails || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const adminUids = (this.config.adminUids || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (claims.email && adminEmails.includes(claims.email.toLowerCase())) return true;
    if (claims.uid && adminUids.includes(claims.uid)) return true;
    return false;
  }

  /**
   * Resolves the authenticated ChatX user from verified Firebase token claims.
   * Rejects suspended, deleted, or unverified accounts when required.
   */
  async resolveAuthenticatedUser(claims, { requireVerifiedEmail = true, allowMissingProfile = false, idToken = null } = {}) {
    const user = await this.db.queryOne(
      `SELECT u.id, u.firebase_uid, u.email, u.phone_number, u.email_verified,
              u.account_status, u.suspension_reason, u.role, u.created_at,
              un.username, un.chatmail,
              p.display_name, p.bio, p.avatar_media_id, p.avatar_url, p.qr_token
       FROM users u
       LEFT JOIN usernames un ON un.user_id = u.id
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.firebase_uid = ?`,
      [claims.uid],
    );

    if (user && user.account_status === 'suspended') {
      throw new AppError(
        403,
        'ACCOUNT_SUSPENDED',
        user.suspension_reason
          ? `Your account has been suspended: ${user.suspension_reason}`
          : 'Your account has been suspended by moderation.',
      );
    }
    if (user && user.account_status === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }

    // Sync email verification state & configured admin elevation
    if (user) {
      const verifiedBit = claims.emailVerified ? 1 : 0;
      const shouldBeAdmin = this._isConfiguredAdmin(claims);
      const nextRole = shouldBeAdmin ? 'admin' : user.role;
      const verifiedChanged = user.email_verified !== verifiedBit;
      if (verifiedChanged || user.role !== nextRole) {
        await this.db.execute(
          'UPDATE users SET email_verified = ?, role = ?, updated_at = ? WHERE id = ?',
          [verifiedBit, nextRole, Date.now(), user.id],
        );
        user.email_verified = verifiedBit;
        user.role = nextRole;
        if (verifiedChanged && this.firestoreUsers) {
          await this.firestoreUsers.syncEmailVerified({
            firebaseUid: claims.uid,
            emailVerified: claims.emailVerified,
            idToken,
            user: {
              id: user.id,
              username: user.username,
              chatmail: user.chatmail,
              displayName: user.display_name,
              bio: user.bio,
              avatarUrl: user.avatar_url,
              qrToken: user.qr_token,
              createdAt: user.created_at,
            },
          });
        }
      }
    }

    if (requireVerifiedEmail && !claims.emailVerified) {
      throw new AppError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Please verify your email address before accessing ChatX.',
      );
    }

    if (!user && !allowMissingProfile) {
      throw new AppError(
        409,
        'ONBOARDING_REQUIRED',
        'Complete your ChatX profile and username registration to continue.',
      );
    }

    return user;
  }

  /**
   * Registers the ChatX user record + atomic initial username/ChatMail + default privacy/settings.
   */
  async registerAccount(claims, input, idToken = null) {
    if (!claims.email) {
      throw new AppError(400, 'EMAIL_REQUIRED', 'Authenticated Firebase account must include an email.');
    }

    const existing = await this.db.queryOne(
      'SELECT id, account_status FROM users WHERE firebase_uid = ?',
      [claims.uid],
    );
    if (existing) {
      if (existing.account_status === 'deleted') {
        throw new AppError(403, 'ACCOUNT_DELETED', 'This account was deleted.');
      }
      if (existing.account_status === 'suspended') {
        throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended.');
      }
      return this.getSessionState(claims);
    }

    const username = validateUsername(input.username);
    const chatmail = buildChatMail(username);
    const displayName = validateDisplayName(input.displayName || username);
    const phoneNumber = validateOptionalPhone(input.phoneNumber);
    const now = Date.now();
    const userId = randomId();
    const qrToken = randomHex(16);
    const role = this._isConfiguredAdmin(claims) ? 'admin' : 'user';

    // Check reservation conflict up-front for clear error message, then enforce atomically in batch
    const conflict = await this.db.queryOne(
      'SELECT owner_user_id FROM chatmail_reservations WHERE chatmail = ? OR username = ?',
      [chatmail, username],
    );
    if (conflict) {
      throw new AppError(409, 'USERNAME_TAKEN', `The username "${username}" is already taken or reserved.`);
    }

    const statements = [
      {
        sql: `INSERT INTO users (id, firebase_uid, email, phone_number, email_verified, account_status, role, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        params: [userId, claims.uid, claims.email, phoneNumber, claims.emailVerified ? 1 : 0, role, now, now],
      },
      {
        sql: `INSERT INTO chatmail_reservations (chatmail, username, owner_user_id, is_current, reserved_at)
              VALUES (?, ?, ?, 1, ?)`,
        params: [chatmail, username, userId, now],
      },
      {
        sql: `INSERT INTO usernames (username, user_id, chatmail, updated_at)
              VALUES (?, ?, ?, ?)`,
        params: [username, userId, chatmail, now],
      },
      {
        sql: `INSERT INTO profiles (user_id, display_name, bio, qr_token, created_at, updated_at)
              VALUES (?, ?, '', ?, ?, ?)`,
        params: [userId, displayName, qrToken, now, now],
      },
      {
        sql: `INSERT INTO user_privacy (user_id, updated_at) VALUES (?, ?)`,
        params: [userId, now],
      },
      {
        sql: `INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)`,
        params: [userId, now],
      },
      {
        sql: `INSERT INTO notification_preferences (user_id, updated_at) VALUES (?, ?)`,
        params: [userId, now],
      },
      {
        sql: `INSERT INTO user_presence (user_id, is_online, active_connections, last_seen_at, updated_at)
              VALUES (?, 0, 0, ?, ?)`,
        params: [userId, now, now],
      },
    ];

    try {
      await this.db.atomicBatch(statements);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('users.email')) {
        throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email is already registered.');
      }
      if (err?.code === '23505' || msg.includes('UNIQUE constraint failed') || msg.includes('duplicate key value')) {
        throw new AppError(409, 'USERNAME_TAKEN', `The username "${username}" is already taken or reserved.`);
      }
      throw err;
    }

    const sessionState = await this.getSessionState(claims, idToken);
    if (this.firestoreUsers && sessionState.user) {
      await this.firestoreUsers.syncUserRegistered({
        user: sessionState.user,
        firebaseUid: claims.uid,
        idToken,
      });
    }
    return sessionState;
  }

  async getSessionState(claims, idToken = null) {
    const user = await this.resolveAuthenticatedUser(claims, {
      requireVerifiedEmail: false,
      allowMissingProfile: true,
      idToken,
    });

    if (!user) {
      return {
        authenticated: true,
        emailVerified: claims.emailVerified,
        needsOnboarding: true,
        firebaseUid: claims.uid,
        privateEmail: claims.email,
        user: null,
      };
    }

    return {
      authenticated: true,
      emailVerified: Boolean(user.email_verified),
      needsOnboarding: !user.username,
      user: {
        id: user.id,
        username: user.username,
        chatmail: user.chatmail,
        displayName: user.display_name,
        bio: user.bio,
        avatarMediaId: user.avatar_media_id,
        avatarUrl: user.avatar_url,
        qrToken: user.qr_token,
        privateEmail: user.email,
        phoneNumber: user.phone_number,
        emailVerified: Boolean(user.email_verified),
        role: user.role,
        createdAt: user.created_at,
      },
    };
  }

  async registerDeviceSession(userId, { deviceLabel = 'Web Browser', platform = 'web', pushEndpoint = null, pushP256dh = null, pushAuth = null, fcmToken = null }) {
    const allowedPlatforms = new Set(['web', 'android', 'ios', 'desktop']);
    const safePlatform = allowedPlatforms.has(platform) ? platform : 'web';
    const sessionId = randomId();
    const now = Date.now();
    await this.db.execute(
      `INSERT INTO device_sessions (id, user_id, device_label, platform, push_endpoint, push_p256dh, push_auth, fcm_token, is_active, last_active_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        sessionId,
        userId,
        String(deviceLabel).slice(0, 80),
        safePlatform,
        pushEndpoint,
        pushP256dh,
        pushAuth,
        fcmToken,
        now,
        now,
      ],
    );
    return { sessionId, platform: safePlatform };
  }

  async touchHttpPresence(userId) {
    const now = Date.now();
    await this.db.execute(
      `INSERT INTO user_presence (user_id, is_online, active_connections, last_seen_at, updated_at)
       VALUES (?, 1, 1, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         is_online = 1,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`,
      [userId, now, now],
    );
  }

  async logoutDevice(userId, sessionId) {
    const now = Date.now();
    if (sessionId) {
      await this.db.execute(
        'UPDATE device_sessions SET is_active = 0, last_active_at = ? WHERE id = ? AND user_id = ?',
        [now, sessionId, userId],
      );
    } else {
      await this.db.execute(
        'UPDATE device_sessions SET is_active = 0, last_active_at = ? WHERE user_id = ?',
        [now, userId],
      );
    }
    return { loggedOut: true };
  }

  /**
   * Soft-deletes user account while permanently retiring their ChatMail reservations
   * so no future user can ever impersonate or inherit their old ChatMail.
   */
  async deleteAccount(userId, idToken = null) {
    const now = Date.now();
    const tombEmail = `deleted_${userId}@deleted.chatx.invalid`;
    const meta = await this.db.queryOne(
      `SELECT u.firebase_uid, un.chatmail
       FROM users u
       LEFT JOIN usernames un ON un.user_id = u.id
       WHERE u.id = ?`,
      [userId],
    );

    await this.db.atomicBatch([
      {
        sql: `UPDATE users
              SET email = ?, phone_number = NULL, account_status = 'deleted', deleted_at = ?, updated_at = ?
              WHERE id = ?`,
        params: [tombEmail, now, now, userId],
      },
      {
        sql: `UPDATE chatmail_reservations
              SET is_current = 0, released_at = COALESCE(released_at, ?)
              WHERE owner_user_id = ?`,
        params: [now, userId],
      },
      {
        sql: `DELETE FROM usernames WHERE user_id = ?`,
        params: [userId],
      },
      {
        sql: `UPDATE profiles
              SET display_name = 'Deleted User', bio = '', avatar_media_id = NULL, avatar_url = NULL, updated_at = ?
              WHERE user_id = ?`,
        params: [now, userId],
      },
      {
        sql: `UPDATE device_sessions SET is_active = 0, push_endpoint = NULL, fcm_token = NULL, last_active_at = ? WHERE user_id = ?`,
        params: [now, userId],
      },
      {
        sql: `UPDATE user_presence SET is_online = 0, active_connections = 0, last_seen_at = ?, updated_at = ? WHERE user_id = ?`,
        params: [now, now, userId],
      },
    ]);

    if (this.firestoreUsers && meta?.firebase_uid) {
      await this.firestoreUsers.syncUserDeleted({
        userId,
        firebaseUid: meta.firebase_uid,
        currentChatmail: meta.chatmail || null,
        idToken,
      });
    }

    return { deleted: true, userId };
  }
}
