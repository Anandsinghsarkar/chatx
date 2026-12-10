import { generateTurnRestCredentials, randomId } from '../crypto.js';
import { AppError } from '../errors.js';

/**
 * Coordinates 1-to-1 WebRTC calls, SFU-backed group calls, short-lived TURN credentials,
 * call history filtering, and reconnection/state transitions.
 */
export class CallService {
  constructor({ db, config, sfuProvider, profileService, pushService, realtime }) {
    this.db = db;
    this.config = config;
    this.sfu = sfuProvider;
    this.profileService = profileService;
    this.pushService = pushService;
    this.realtime = realtime;
  }

  async getIceConfiguration(userId) {
    const stunList = (this.config.stunUrls || 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const iceServers = stunList.map((urls) => ({ urls }));
    let turnConfigured = false;
    let turnExpiresAt = null;

    if (this.config.turnUrls && this.config.turnSharedSecret) {
      const turnUrls = this.config.turnUrls
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (turnUrls.length > 0) {
        const ttl = Number(this.config.turnTtlSeconds) || 3600;
        const creds = await generateTurnRestCredentials(this.config.turnSharedSecret, userId, ttl);
        iceServers.push({
          urls: turnUrls,
          username: creds.username,
          credential: creds.credential,
        });
        turnConfigured = true;
        turnExpiresAt = creds.expiresAt;
      }
    }

    return {
      iceServers,
      turnConfigured,
      turnExpiresAt,
      sfu: this.sfu.getStatus(),
    };
  }

  async initiateDirectCall(callerId, { targetUserId, callType = 'audio', conversationId = null }) {
    if (callerId === targetUserId) {
      throw new AppError(400, 'SELF_CALL_INVALID', 'You cannot call yourself.');
    }
    if (callType !== 'audio' && callType !== 'video') {
      throw new AppError(400, 'INVALID_CALL_TYPE', 'Call type must be audio or video.');
    }

    const target = await this.db.queryOne('SELECT id, account_status FROM users WHERE id = ?', [targetUserId]);
    if (!target || target.account_status !== 'active') {
      throw new AppError(404, 'USER_NOT_FOUND', 'Recipient is not available.');
    }

    const blocked = await this.db.queryOne(
      `SELECT 1 AS ok FROM blocked_users
       WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
      [callerId, targetUserId, targetUserId, callerId],
    );
    if (blocked) {
      throw new AppError(403, 'USER_BLOCKED', 'Calls cannot be placed because one user has blocked the other.');
    }

    const callId = randomId();
    const now = Date.now();
    await this.db.execute(
      `INSERT INTO call_sessions (id, call_mode, call_type, initiator_user_id, callee_user_id, conversation_id, state, started_at)
       VALUES (?, 'direct', ?, ?, ?, ?, 'ringing', ?)`,
      [callId, callType, callerId, targetUserId, conversationId, now],
    );

    const callerProfile = await this.profileService.getPublicProfile(targetUserId, callerId);
    const calleeProfile = await this.profileService.getPublicProfile(callerId, targetUserId);
    const ice = await this.getIceConfiguration(callerId);

    if (this.realtime) {
      this.realtime.emitToUser(targetUserId, {
        type: 'call.incoming',
        callId,
        callMode: 'direct',
        callType,
        caller: callerProfile,
        startedAt: now,
      });
    }
    if (this.pushService) {
      await this.pushService.notifyIncomingCall({
        callId,
        callType,
        callerName: callerProfile.displayName,
        recipientId: targetUserId,
      });
    }

    return {
      callId,
      callMode: 'direct',
      callType,
      state: 'ringing',
      peer: calleeProfile,
      ice,
      startedAt: now,
    };
  }

  async respondDirectCall(userId, callId, { action }) {
    const session = await this.db.queryOne('SELECT * FROM call_sessions WHERE id = ?', [callId]);
    if (!session) throw new AppError(404, 'CALL_NOT_FOUND', 'Call session not found.');
    if (session.callee_user_id !== userId && session.initiator_user_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'You are not a participant in this call.');
    }

    const now = Date.now();
    if (action === 'accept') {
      if (session.callee_user_id !== userId) {
        throw new AppError(403, 'FORBIDDEN', 'Only the callee can accept an incoming call.');
      }
      await this.db.execute(
        `UPDATE call_sessions SET state = 'connecting', answered_at = COALESCE(answered_at, ?) WHERE id = ?`,
        [now, callId],
      );
      if (this.realtime) {
        this.realtime.emitToUser(session.initiator_user_id, {
          type: 'call.accepted',
          callId,
          byUserId: userId,
          answeredAt: now,
        });
      }
      return { callId, state: 'connecting', ice: await this.getIceConfiguration(userId) };
    }

    if (action === 'decline' || action === 'busy') {
      await this._finalizeDirectCall(session, 'declined', now);
      if (this.realtime) {
        const other = session.initiator_user_id === userId ? session.callee_user_id : session.initiator_user_id;
        this.realtime.emitToUser(other, { type: 'call.declined', callId, byUserId: userId, reason: action });
      }
      return { callId, state: 'declined' };
    }

    throw new AppError(400, 'INVALID_ACTION', 'Action must be accept, decline, or busy.');
  }

  async updateDirectCall(userId, callId, { state, callType, endReason = '' }) {
    const session = await this.db.queryOne('SELECT * FROM call_sessions WHERE id = ?', [callId]);
    if (!session) throw new AppError(404, 'CALL_NOT_FOUND', 'Call session not found.');
    if (session.initiator_user_id !== userId && session.callee_user_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Unauthorized call update.');
    }

    const now = Date.now();
    const otherId = session.initiator_user_id === userId ? session.callee_user_id : session.initiator_user_id;

    if (callType && (callType === 'audio' || callType === 'video') && callType !== session.call_type) {
      await this.db.execute('UPDATE call_sessions SET call_type = ? WHERE id = ?', [callType, callId]);
      if (this.realtime && otherId) {
        this.realtime.emitToUser(otherId, { type: 'call.type_changed', callId, callType, byUserId: userId });
      }
    }

    if (state === 'connected' || state === 'reconnecting') {
      await this.db.execute(
        `UPDATE call_sessions
         SET state = ?, answered_at = CASE WHEN ? = 'connected' THEN COALESCE(answered_at, ?) ELSE answered_at END
         WHERE id = ?`,
        [state, state, now, callId],
      );
      if (this.realtime && otherId) {
        this.realtime.emitToUser(otherId, { type: 'call.state', callId, state, byUserId: userId });
      }
      return { callId, state };
    }

    if (state === 'ended' || state === 'missed' || state === 'cancelled') {
      const terminalState =
        session.state === 'ringing' && !session.answered_at
          ? userId === session.initiator_user_id
            ? 'cancelled'
            : 'missed'
          : state;
      await this._finalizeDirectCall(session, terminalState, now, endReason);
      if (this.realtime && otherId) {
        this.realtime.emitToUser(otherId, {
          type: 'call.ended',
          callId,
          state: terminalState,
          endedBy: userId,
          endedAt: now,
        });
      }
      return { callId, state: terminalState, endedAt: now };
    }

    throw new AppError(400, 'INVALID_CALL_STATE', 'Unsupported call state.');
  }

  async _finalizeDirectCall(session, terminalState, now, endReason = '') {
    if (['ended', 'declined', 'missed', 'cancelled'].includes(session.state)) {
      return;
    }

    const durationSeconds = session.answered_at
      ? Math.max(1, Math.round((now - Number(session.answered_at)) / 1000))
      : 0;

    const initiatorStatus =
      terminalState === 'ended'
        ? 'completed'
        : terminalState === 'declined'
          ? 'declined'
          : terminalState === 'missed'
            ? 'missed'
            : 'cancelled';
    const calleeStatus =
      terminalState === 'ended'
        ? 'completed'
        : terminalState === 'declined'
          ? 'declined'
          : 'missed';

    await this.db.atomicBatch([
      {
        sql: `UPDATE call_sessions SET state = ?, ended_at = ?, end_reason = ? WHERE id = ?`,
        params: [terminalState, now, String(endReason || '').slice(0, 120), session.id],
      },
      {
        sql: `INSERT INTO call_history (id, call_session_id, owner_user_id, peer_user_id, call_type, direction, status, started_at, ended_at, duration_seconds)
              VALUES (?, ?, ?, ?, ?, 'outgoing', ?, ?, ?, ?)`,
        params: [randomId(), session.id, session.initiator_user_id, session.callee_user_id, session.call_type, initiatorStatus, session.started_at, now, durationSeconds],
      },
      {
        sql: `INSERT INTO call_history (id, call_session_id, owner_user_id, peer_user_id, call_type, direction, status, started_at, ended_at, duration_seconds)
              VALUES (?, ?, ?, ?, ?, 'incoming', ?, ?, ?, ?)`,
        params: [randomId(), session.id, session.callee_user_id, session.initiator_user_id, session.call_type, calleeStatus, session.started_at, now, durationSeconds],
      },
    ]);

    if ((calleeStatus === 'missed') && this.pushService) {
      const caller = await this.db.queryOne('SELECT display_name FROM profiles WHERE user_id = ?', [session.initiator_user_id]);
      await this.pushService.notifyMissedCall({
        callId: session.id,
        callType: session.call_type,
        callerName: caller?.display_name || 'ChatX User',
        recipientId: session.callee_user_id,
      });
    }
  }

  /**
   * Relays WebRTC SDP offer/answer & ICE candidates over WebSocket between call peers.
   */
  async relaySignal(senderId, callId, { targetUserId, signalType, payload }) {
    const session = await this.db.queryOne('SELECT * FROM call_sessions WHERE id = ?', [callId]);
    if (!session) throw new AppError(404, 'CALL_NOT_FOUND', 'Call session not found.');
    const allowed =
      session.initiator_user_id === senderId ||
      session.callee_user_id === senderId ||
      Boolean(
        await this.db.queryOne(
          'SELECT 1 AS ok FROM call_participants WHERE call_session_id = ? AND user_id = ? AND left_at IS NULL',
          [callId, senderId],
        ),
      );
    if (!allowed) throw new AppError(403, 'FORBIDDEN', 'Unauthorized signaling attempt.');

    const recipientId =
      targetUserId ||
      (session.initiator_user_id === senderId ? session.callee_user_id : session.initiator_user_id);
    if (!recipientId) throw new AppError(400, 'TARGET_REQUIRED', 'Signal targetUserId required.');

    if (this.realtime) {
      this.realtime.emitToUser(recipientId, {
        type: 'call.signal',
        callId,
        fromUserId: senderId,
        signalType,
        payload,
      });
    }
    return { relayed: true };
  }

  /**
   * Creates or joins an SFU-architected group audio/video call.
   */
  async createOrJoinGroupCall(userId, { groupId, callType = 'video', maxParticipants = null }) {
    const member = await this.db.queryOne(
      'SELECT role FROM group_members WHERE group_id = ? AND user_id = ?',
      [groupId, userId],
    );
    if (!member) throw new AppError(403, 'NOT_GROUP_MEMBER', 'You are not a member of this group.');

    const grp = await this.db.queryOne('SELECT id, name, conversation_id FROM groups WHERE id = ?', [groupId]);
    const now = Date.now();

    let session = await this.db.queryOne(
      `SELECT * FROM call_sessions
       WHERE call_mode = 'group' AND group_id = ? AND state IN ('ringing', 'connecting', 'connected')
       ORDER BY started_at DESC LIMIT 1`,
      [groupId],
    );

    const configuredMax = Math.min(
      50,
      Math.max(2, Number(maxParticipants) || Number(this.config.groupCallMaxParticipants) || 16),
    );

    let isNew = false;
    if (!session) {
      isNew = true;
      const callId = randomId();
      const sfuRoomName = `chatx-grp-${groupId}-${callId.slice(0, 8)}`;
      await this.db.execute(
        `INSERT INTO call_sessions (id, call_mode, call_type, initiator_user_id, conversation_id, group_id, sfu_room_name, sfu_provider, max_participants, state, started_at, answered_at)
         VALUES (?, 'group', ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?)`,
        [callId, callType === 'audio' ? 'audio' : 'video', userId, grp.conversation_id, groupId, sfuRoomName, this.sfu.provider, configuredMax, now, now],
      );
      session = await this.db.queryOne('SELECT * FROM call_sessions WHERE id = ?', [callId]);
    }

    const activeParticipants = await this.db.queryAll(
      'SELECT user_id FROM call_participants WHERE call_session_id = ? AND left_at IS NULL',
      [session.id],
    );
    const alreadyIn = activeParticipants.some((p) => p.user_id === userId);
    if (!alreadyIn && activeParticipants.length >= Number(session.max_participants)) {
      throw new AppError(409, 'GROUP_CALL_FULL', `This group call has reached its limit of ${session.max_participants} participants.`);
    }

    await this.db.execute(
      `INSERT INTO call_participants (call_session_id, user_id, role, audio_muted, video_enabled, connection_state, joined_at, left_at)
       VALUES (?, ?, ?, 0, ?, 'connected', ?, NULL)
       ON CONFLICT(call_session_id, user_id) DO UPDATE SET left_at = NULL, connection_state = 'connected', joined_at = excluded.joined_at`,
      [session.id, userId, session.initiator_user_id === userId ? 'host' : 'participant', session.call_type === 'video' ? 1 : 0, now],
    );

    const userProf = await this.profileService.getPublicProfile(userId, userId);
    const sfuAccess = await this.sfu.createParticipantAccess({
      roomName: session.sfu_room_name,
      userId,
      displayName: userProf.displayName,
    });
    const ice = await this.getIceConfiguration(userId);
    const participants = await this._listGroupParticipants(userId, session.id);

    // Notify group members if newly started, or broadcast participant joined
    const groupMembers = await this.db.queryAll('SELECT user_id FROM group_members WHERE group_id = ?', [groupId]);
    if (this.realtime) {
      for (const gm of groupMembers) {
        if (gm.user_id === userId) continue;
        if (isNew) {
          this.realtime.emitToUser(gm.user_id, {
            type: 'group_call.incoming',
            callId: session.id,
            groupId,
            groupName: grp.name,
            callType: session.call_type,
            startedBy: userProf,
          });
        } else {
          this.realtime.emitToUser(gm.user_id, {
            type: 'group_call.participants',
            callId: session.id,
            groupId,
            participants,
          });
        }
      }
    }

    return {
      callId: session.id,
      callMode: 'group',
      callType: session.call_type,
      groupId,
      groupName: grp.name,
      maxParticipants: Number(session.max_participants),
      sfu: sfuAccess,
      ice,
      participants,
    };
  }

  async _listGroupParticipants(viewerId, callId) {
    const rows = await this.db.queryAll(
      `SELECT cp.*, p.display_name, un.chatmail
       FROM call_participants cp
       JOIN profiles p ON p.user_id = cp.user_id
       LEFT JOIN usernames un ON un.user_id = cp.user_id
       WHERE cp.call_session_id = ? AND cp.left_at IS NULL
       ORDER BY cp.joined_at ASC`,
      [callId],
    );
    return rows.map((r) => ({
      userId: r.user_id,
      displayName: r.display_name,
      chatmail: r.chatmail,
      role: r.role,
      audioMuted: Boolean(r.audio_muted),
      videoEnabled: Boolean(r.video_enabled),
      connectionState: r.connection_state,
      joinedAt: r.joined_at,
    }));
  }

  async updateGroupParticipant(userId, callId, { audioMuted, videoEnabled, leave = false }) {
    const session = await this.db.queryOne('SELECT * FROM call_sessions WHERE id = ? AND call_mode = \'group\'', [callId]);
    if (!session) throw new AppError(404, 'CALL_NOT_FOUND', 'Group call session not found.');

    const now = Date.now();
    if (leave) {
      await this.db.execute(
        `UPDATE call_participants SET left_at = ?, connection_state = 'left' WHERE call_session_id = ? AND user_id = ?`,
        [now, callId, userId],
      );
      const remaining = await this.db.queryAll(
        'SELECT user_id FROM call_participants WHERE call_session_id = ? AND left_at IS NULL',
        [callId],
      );
      if (remaining.length === 0) {
        const dur = Math.max(1, Math.round((now - Number(session.started_at)) / 1000));
        await this.db.atomicBatch([
          { sql: `UPDATE call_sessions SET state = 'ended', ended_at = ? WHERE id = ?`, params: [now, callId] },
          {
            sql: `INSERT INTO call_history (id, call_session_id, owner_user_id, group_id, call_type, direction, status, started_at, ended_at, duration_seconds)
                  VALUES (?, ?, ?, ?, ?, 'outgoing', 'completed', ?, ?, ?)`,
            params: [randomId(), callId, session.initiator_user_id, session.group_id, session.call_type, session.started_at, now, dur],
          },
        ]);
      }
    } else {
      await this.db.execute(
        `UPDATE call_participants
         SET audio_muted = COALESCE(?, audio_muted),
             video_enabled = COALESCE(?, video_enabled)
         WHERE call_session_id = ? AND user_id = ? AND left_at IS NULL`,
        [
          audioMuted === undefined ? null : audioMuted ? 1 : 0,
          videoEnabled === undefined ? null : videoEnabled ? 1 : 0,
          callId,
          userId,
        ],
      );
    }

    const participants = await this._listGroupParticipants(userId, callId);
    if (this.realtime && session.group_id) {
      const members = await this.db.queryAll('SELECT user_id FROM group_members WHERE group_id = ?', [session.group_id]);
      for (const m of members) {
        this.realtime.emitToUser(m.user_id, {
          type: 'group_call.participants',
          callId,
          groupId: session.group_id,
          participants,
        });
      }
    }
    return { callId, left: Boolean(leave), participants };
  }

  async listCallHistory(userId, filter = 'all') {
    let extra = '';
    if (filter === 'audio') extra = " AND ch.call_type = 'audio'";
    else if (filter === 'video') extra = " AND ch.call_type = 'video'";
    else if (filter === 'incoming') extra = " AND ch.direction = 'incoming'";
    else if (filter === 'outgoing') extra = " AND ch.direction = 'outgoing'";
    else if (filter === 'missed') extra = " AND ch.status = 'missed'";

    const rows = await this.db.queryAll(
      `SELECT ch.*, p.display_name AS peer_name, un.chatmail AS peer_chatmail, p.avatar_media_id,
              g.name AS group_name
       FROM call_history ch
       LEFT JOIN profiles p ON p.user_id = ch.peer_user_id
       LEFT JOIN usernames un ON un.user_id = ch.peer_user_id
       LEFT JOIN groups g ON g.id = ch.group_id
       WHERE ch.owner_user_id = ? AND ch.cleared_at IS NULL ${extra}
       ORDER BY ch.started_at DESC
       LIMIT 100`,
      [userId],
    );

    return rows.map((r) => ({
      id: r.id,
      callSessionId: r.call_session_id,
      peerUserId: r.peer_user_id,
      groupId: r.group_id,
      displayName: r.group_id ? r.group_name || 'Group Call' : r.peer_name || 'Deleted User',
      chatmail: r.group_id ? 'Group Call' : r.peer_chatmail || '',
      callType: r.call_type,
      direction: r.direction,
      status: r.status,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      durationSeconds: Number(r.duration_seconds || 0),
    }));
  }

  async listIncomingCalls(userId) {
    const cutoff = Date.now() - 60_000;
    const rows = await this.db.queryAll(
      `SELECT * FROM call_sessions
       WHERE callee_user_id = ? AND call_mode = 'direct' AND state = 'ringing' AND started_at > ?
       ORDER BY started_at DESC
       LIMIT 3`,
      [userId, cutoff],
    );
    const out = [];
    for (const r of rows) {
      try {
        const caller = await this.profileService.getPublicProfile(userId, r.initiator_user_id);
        out.push({
          callId: r.id,
          callMode: r.call_mode,
          callType: r.call_type,
          caller,
          startedAt: Number(r.started_at),
        });
      } catch {
        // skip
      }
    }
    return out;
  }

  async clearCallHistory(userId) {
    await this.db.execute(
      'UPDATE call_history SET cleared_at = ? WHERE owner_user_id = ? AND cleared_at IS NULL',
      [Date.now(), userId],
    );
    return { cleared: true };
  }
}
