/**
 * User privacy, appearance, chat preferences, notification settings, and storage usage stats.
 */
export class SettingsService {
  constructor({ db }) {
    this.db = db;
  }

  async getAllSettings(userId) {
    const [privacy, settings, notifications, storageStats] = await Promise.all([
      this.db.queryOne('SELECT * FROM user_privacy WHERE user_id = ?', [userId]),
      this.db.queryOne('SELECT * FROM user_settings WHERE user_id = ?', [userId]),
      this.db.queryOne('SELECT * FROM notification_preferences WHERE user_id = ?', [userId]),
      this.getStorageStats(userId),
    ]);

    return {
      privacy: {
        lastSeenVisibility: privacy?.last_seen_visibility || 'everyone',
        onlineVisibility: privacy?.online_visibility || 'everyone',
        profilePhotoVisibility: privacy?.profile_photo_visibility || 'everyone',
        aboutVisibility: privacy?.about_visibility || 'everyone',
        readReceiptsEnabled: privacy ? Boolean(privacy.read_receipts_enabled) : true,
        groupInvitePermission: privacy?.group_invite_permission || 'everyone',
        statusPrivacyMode: privacy?.status_privacy_mode || 'everyone',
      },
      app: {
        theme: settings?.theme || 'system',
        language: settings?.language || 'en',
        textSize: settings?.text_size || 'medium',
        chatWallpaper: settings?.chat_wallpaper || 'default',
        enterToSend: settings ? Boolean(settings.enter_to_send) : true,
        defaultDisappearingSeconds: Number(settings?.default_disappearing_seconds || 0),
        mediaAutoDownload: settings ? Boolean(settings.media_auto_download) : true,
      },
      notifications: {
        messageNotifications: notifications ? Boolean(notifications.message_notifications) : true,
        groupNotifications: notifications ? Boolean(notifications.group_notifications) : true,
        callNotifications: notifications ? Boolean(notifications.call_notifications) : true,
        statusNotifications: notifications ? Boolean(notifications.status_notifications) : true,
        notificationSound: notifications?.notification_sound || 'chime',
        vibrationEnabled: notifications ? Boolean(notifications.vibration_enabled) : true,
      },
      storage: storageStats,
    };
  }

  async updatePrivacy(userId, body) {
    const current = await this.db.queryOne('SELECT * FROM user_privacy WHERE user_id = ?', [userId]);
    const valid3 = new Set(['everyone', 'contacts', 'nobody']);
    const valid2 = new Set(['everyone', 'nobody']);
    const validStatus = new Set(['everyone', 'contacts', 'except', 'only']);

    const next = {
      lastSeen: valid3.has(body.lastSeenVisibility) ? body.lastSeenVisibility : current.last_seen_visibility,
      online: valid2.has(body.onlineVisibility) ? body.onlineVisibility : current.online_visibility,
      photo: valid3.has(body.profilePhotoVisibility) ? body.profilePhotoVisibility : current.profile_photo_visibility,
      about: valid3.has(body.aboutVisibility) ? body.aboutVisibility : current.about_visibility,
      readReceipts:
        body.readReceiptsEnabled !== undefined ? (body.readReceiptsEnabled ? 1 : 0) : current.read_receipts_enabled,
      groupInvite: valid3.has(body.groupInvitePermission) ? body.groupInvitePermission : current.group_invite_permission,
      statusMode: validStatus.has(body.statusPrivacyMode) ? body.statusPrivacyMode : current.status_privacy_mode,
    };

    await this.db.execute(
      `UPDATE user_privacy
       SET last_seen_visibility = ?, online_visibility = ?, profile_photo_visibility = ?,
           about_visibility = ?, read_receipts_enabled = ?, group_invite_permission = ?,
           status_privacy_mode = ?, updated_at = ?
       WHERE user_id = ?`,
      [
        next.lastSeen,
        next.online,
        next.photo,
        next.about,
        next.readReceipts,
        next.groupInvite,
        next.statusMode,
        Date.now(),
        userId,
      ],
    );
    return (await this.getAllSettings(userId)).privacy;
  }

  async updateAppSettings(userId, body) {
    const current = await this.db.queryOne('SELECT * FROM user_settings WHERE user_id = ?', [userId]);
    const themes = new Set(['light', 'dark', 'system']);
    const sizes = new Set(['small', 'medium', 'large']);
    const wallpapers = new Set(['default', 'sky', 'slate', 'mint', 'minimal']);

    const theme = themes.has(body.theme) ? body.theme : current.theme;
    const textSize = sizes.has(body.textSize) ? body.textSize : current.text_size;
    const chatWallpaper = wallpapers.has(body.chatWallpaper) ? body.chatWallpaper : current.chat_wallpaper;
    const language = typeof body.language === 'string' ? body.language.slice(0, 12) : current.language;
    const enterToSend = body.enterToSend !== undefined ? (body.enterToSend ? 1 : 0) : current.enter_to_send;
    const defaultDisappearing =
      body.defaultDisappearingSeconds !== undefined
        ? Number(body.defaultDisappearingSeconds) || 0
        : current.default_disappearing_seconds;
    const mediaAutoDownload =
      body.mediaAutoDownload !== undefined ? (body.mediaAutoDownload ? 1 : 0) : current.media_auto_download;

    await this.db.execute(
      `UPDATE user_settings
       SET theme = ?, language = ?, text_size = ?, chat_wallpaper = ?,
           enter_to_send = ?, default_disappearing_seconds = ?, media_auto_download = ?, updated_at = ?
       WHERE user_id = ?`,
      [theme, language, textSize, chatWallpaper, enterToSend, defaultDisappearing, mediaAutoDownload, Date.now(), userId],
    );
    return (await this.getAllSettings(userId)).app;
  }

  async updateNotificationPreferences(userId, body) {
    const current = await this.db.queryOne('SELECT * FROM notification_preferences WHERE user_id = ?', [userId]);
    const sounds = new Set(['chime', 'soft', 'pulse', 'silent']);
    await this.db.execute(
      `UPDATE notification_preferences
       SET message_notifications = ?, group_notifications = ?, call_notifications = ?,
           status_notifications = ?, notification_sound = ?, vibration_enabled = ?, updated_at = ?
       WHERE user_id = ?`,
      [
        body.messageNotifications !== undefined ? (body.messageNotifications ? 1 : 0) : current.message_notifications,
        body.groupNotifications !== undefined ? (body.groupNotifications ? 1 : 0) : current.group_notifications,
        body.callNotifications !== undefined ? (body.callNotifications ? 1 : 0) : current.call_notifications,
        body.statusNotifications !== undefined ? (body.statusNotifications ? 1 : 0) : current.status_notifications,
        sounds.has(body.notificationSound) ? body.notificationSound : current.notification_sound,
        body.vibrationEnabled !== undefined ? (body.vibrationEnabled ? 1 : 0) : current.vibration_enabled,
        Date.now(),
        userId,
      ],
    );
    return (await this.getAllSettings(userId)).notifications;
  }

  async getStorageStats(userId) {
    const mediaRow = await this.db.queryOne(
      `SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes
       FROM media_objects WHERE uploader_id = ? AND upload_status = 'active'`,
      [userId],
    );
    const msgRow = await this.db.queryOne(
      'SELECT COUNT(*) AS count FROM messages WHERE sender_id = ?',
      [userId],
    );
    const archRow = await this.db.queryOne(
      'SELECT COUNT(*) AS count FROM archived_chats WHERE user_id = ?',
      [userId],
    );
    return {
      activeCloudMediaCount: Number(mediaRow?.count || 0),
      activeCloudMediaBytes: Number(mediaRow?.bytes || 0),
      sentMessagesCount: Number(msgRow?.count || 0),
      archivedChatsCount: Number(archRow?.count || 0),
    };
  }
}
