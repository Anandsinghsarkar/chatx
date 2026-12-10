/**
 * Notification coordinator respecting user notification preferences & muted conversations.
 * Delivers realtime in-app push payloads over WebSocket and supports Web Push / FCM tokens.
 */
export class PushService {
  constructor({ db, realtime }) {
    this.db = db;
    this.realtime = realtime;
  }

  async _isMuted(userId, conversationId) {
    const row = await this.db.queryOne(
      'SELECT muted_until FROM muted_chats WHERE user_id = ? AND conversation_id = ?',
      [userId, conversationId],
    );
    if (!row) return false;
    return !row.muted_until || Number(row.muted_until) > Date.now();
  }

  async _getPrefs(userId) {
    return this.db.queryOne('SELECT * FROM notification_preferences WHERE user_id = ?', [userId]);
  }

  async notifyNewMessage({ conversationId, isGroup, senderName, preview, recipientIds }) {
    for (const uid of recipientIds) {
      const prefs = await this._getPrefs(uid);
      if (isGroup && prefs && Number(prefs.group_notifications) === 0) continue;
      if (!isGroup && prefs && Number(prefs.message_notifications) === 0) continue;
      if (await this._isMuted(uid, conversationId)) continue;

      if (this.realtime) {
        this.realtime.emitToUser(uid, {
          type: 'notification.push',
          category: isGroup ? 'group_message' : 'message',
          title: senderName,
          body: preview,
          conversationId,
          sound: prefs?.notification_sound || 'chime',
          vibrate: prefs ? Boolean(prefs.vibration_enabled) : true,
        });
      }
    }
  }

  async notifyIncomingCall({ callId, callType, callerName, recipientId }) {
    const prefs = await this._getPrefs(recipientId);
    if (prefs && Number(prefs.call_notifications) === 0) return;

    if (this.realtime) {
      this.realtime.emitToUser(recipientId, {
        type: 'notification.push',
        category: callType === 'video' ? 'incoming_video_call' : 'incoming_audio_call',
        title: `Incoming ${callType} call`,
        body: `${callerName} is calling you on ChatX`,
        callId,
        sound: prefs?.notification_sound || 'chime',
        vibrate: prefs ? Boolean(prefs.vibration_enabled) : true,
      });
    }
  }

  async notifyMissedCall({ callId, callType, callerName, recipientId }) {
    const prefs = await this._getPrefs(recipientId);
    if (prefs && Number(prefs.call_notifications) === 0) return;

    if (this.realtime) {
      this.realtime.emitToUser(recipientId, {
        type: 'notification.push',
        category: 'missed_call',
        title: `Missed ${callType} call`,
        body: `Missed call from ${callerName}`,
        callId,
      });
    }
  }

  async notifyGroupInvitation({ groupName, invitedUserId }) {
    const prefs = await this._getPrefs(invitedUserId);
    if (prefs && Number(prefs.group_notifications) === 0) return;

    if (this.realtime) {
      this.realtime.emitToUser(invitedUserId, {
        type: 'notification.push',
        category: 'group_invitation',
        title: 'New Group Invitation',
        body: `You were invited to join "${groupName}"`,
      });
    }
  }
}
