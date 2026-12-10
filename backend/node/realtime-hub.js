import crypto from 'node:crypto';
import { AppError } from '../core/errors.js';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Pure Node.js RFC 6455 WebSocket Hub + Realtime Presence Manager.
 * Tracks multi-device active connections, foreground/background state,
 * disconnects, heartbeats, typing, receipts, and WebRTC signaling.
 */
export class RealtimeHub {
  constructor({ db, tokenVerifier, authService, persistEvents = false }) {
    this.db = db;
    this.tokenVerifier = tokenVerifier;
    this.authService = authService;
    this.persistEvents = Boolean(persistEvents);
    /** @type {Map<string, Set<object>>} */
    this.userClients = new Map();
    this._sweeper = null;
    this._pendingEventWrites = new Set();
  }

  start() {
    if (this._sweeper) return;
    this._sweeper = setInterval(() => {
      this.sweepStaleConnections().catch((err) => {
        console.error(JSON.stringify({ level: 'error', message: 'ws_sweep_error', error: String(err) }));
      });
    }, 15_000);
    if (typeof this._sweeper.unref === 'function') this._sweeper.unref();
  }

  stop() {
    if (this._sweeper) {
      clearInterval(this._sweeper);
      this._sweeper = null;
    }
    for (const set of this.userClients.values()) {
      for (const client of set) {
        try {
          client.socket.destroy();
        } catch {
          // ignore
        }
      }
    }
    this.userClients.clear();
  }

  async handleUpgrade(request, socket, head) {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const token = url.searchParams.get('token') || '';
      const claims = await this.tokenVerifier.verifyIdToken(token);
      const user = await this.authService.resolveAuthenticatedUser(claims, { requireVerifiedEmail: true });

      const wsKey = request.headers['sec-websocket-key'];
      if (!wsKey) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(wsKey + WS_MAGIC_GUID)
        .digest('base64');

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n'),
      );

      const client = {
        id: crypto.randomUUID(),
        userId: user.id,
        socket,
        isForeground: true,
        lastSeenPong: Date.now(),
        buffer: Buffer.alloc(0),
        closed: false,
      };

      if (head && head.length > 0) {
        client.buffer = Buffer.from(head);
      }

      this._attachClient(client);
      await this._syncUserPresence(user.id);

      this._sendFrame(client, JSON.stringify({
        type: 'connection.ready',
        connectionId: client.id,
        userId: user.id,
        serverTime: Date.now(),
      }));
    } catch (err) {
      const code = err instanceof AppError ? err.status : 401;
      const reason = err instanceof Error ? err.message : 'Unauthorized';
      try {
        socket.write(`HTTP/1.1 ${code} Unauthorized\r\nContent-Type: text/plain\r\n\r\n${reason}`);
      } catch {
        // ignore
      }
      socket.destroy();
    }
  }

  _attachClient(client) {
    if (!this.userClients.has(client.userId)) {
      this.userClients.set(client.userId, new Set());
    }
    this.userClients.get(client.userId).add(client);

    client.socket.on('data', (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      this._drainFrames(client);
    });

    const cleanup = () => {
      if (client.closed) return;
      client.closed = true;
      const set = this.userClients.get(client.userId);
      if (set) {
        set.delete(client);
        if (set.size === 0) this.userClients.delete(client.userId);
      }
      this._syncUserPresence(client.userId).catch(() => {});
    };

    client.socket.on('close', cleanup);
    client.socket.on('error', cleanup);
    client.socket.on('end', cleanup);
  }

  _drainFrames(client) {
    while (client.buffer.length >= 2) {
      const b0 = client.buffer[0];
      const b1 = client.buffer[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < 4) return;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) return;
        const bigLen = client.buffer.readBigUInt64BE(2);
        if (bigLen > 1024n * 1024n) {
          this._closeClient(client, 1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (client.buffer.length < totalLen) return;

      let payload = client.buffer.subarray(offset + maskLen, totalLen);
      if (masked) {
        const maskKey = client.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      }

      client.buffer = client.buffer.subarray(totalLen);

      if (opcode === 0x8) {
        this._closeClient(client, 1000, 'Normal closure');
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        client.lastSeenPong = Date.now();
        this._sendControlFrame(client, 0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        client.lastSeenPong = Date.now();
        continue;
      }
      if (opcode === 0x1) {
        client.lastSeenPong = Date.now();
        this._handleClientMessage(client, payload.toString('utf8')).catch(() => {});
      }
    }
  }

  async _handleClientMessage(client, rawText) {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'presence.heartbeat') {
      client.lastSeenPong = Date.now();
      client.isForeground = msg.foreground !== false;
      await this._syncUserPresence(client.userId);
      this._sendFrame(client, JSON.stringify({ type: 'presence.ack', ts: Date.now() }));
      return;
    }

    if (msg.type === 'presence.state') {
      client.isForeground = Boolean(msg.foreground);
      client.lastSeenPong = Date.now();
      await this._syncUserPresence(client.userId);
      return;
    }

    if (msg.type === 'call.signal' && msg.targetUserId && msg.callId) {
      this.emitToUser(msg.targetUserId, {
        type: 'call.signal',
        callId: msg.callId,
        fromUserId: client.userId,
        signalType: msg.signalType,
        payload: msg.payload,
      });
    }
  }

  async _syncUserPresence(userId) {
    const set = this.userClients.get(userId);
    const activeForegroundCount = set
      ? Array.from(set).filter((c) => !c.closed && c.isForeground).length
      : 0;
    const isOnline = activeForegroundCount > 0 ? 1 : 0;
    const now = Date.now();

    const prev = await this.db.queryOne(
      'SELECT is_online, active_connections, last_seen_at FROM user_presence WHERE user_id = ?',
      [userId],
    );
    const nextLastSeen = isOnline ? now : (prev?.is_online ? now : prev?.last_seen_at || now);

    await this.db.execute(
      `INSERT INTO user_presence (user_id, is_online, active_connections, last_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         is_online = excluded.is_online,
         active_connections = excluded.active_connections,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`,
      [userId, isOnline, set ? set.size : 0, nextLastSeen, now],
    );

    if (!prev || Number(prev.is_online) !== isOnline) {
      await this._broadcastPresenceChange(userId, Boolean(isOnline), nextLastSeen);
    }
  }

  async _broadcastPresenceChange(userId, isOnline, lastSeenAt) {
    const privacy = await this.db.queryOne(
      'SELECT online_visibility, last_seen_visibility FROM user_privacy WHERE user_id = ?',
      [userId],
    );
    const onlineAllowed = !privacy || privacy.online_visibility === 'everyone';
    const lastSeenVis = privacy?.last_seen_visibility || 'everyone';

    const peers = await this.db.queryAll(
      `SELECT DISTINCT cm2.user_id
       FROM conversation_members cm1
       JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
       WHERE cm1.user_id = ? AND cm2.user_id != ?`,
      [userId, userId],
    );

    for (const p of peers) {
      const blocked = await this.db.queryOne(
        `SELECT 1 AS ok FROM blocked_users
         WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
        [userId, p.user_id, p.user_id, userId],
      );
      if (blocked) continue;

      this.emitToUser(p.user_id, {
        type: 'presence.updated',
        userId,
        isOnline: onlineAllowed ? isOnline : false,
        lastSeenAt: onlineAllowed && lastSeenVis !== 'nobody' ? lastSeenAt : null,
      });
    }
  }

  async sweepStaleConnections(timeoutMs = 45_000) {
    const now = Date.now();
    for (const [userId, set] of this.userClients.entries()) {
      for (const client of Array.from(set)) {
        if (now - client.lastSeenPong > timeoutMs) {
          this._closeClient(client, 1001, 'Heartbeat timeout');
        } else {
          this._sendControlFrame(client, 0x9, Buffer.from('hb'));
        }
      }
      if (!this.userClients.has(userId)) {
        await this._syncUserPresence(userId);
      }
    }
  }

  emitToUser(userId, payload) {
    const set = this.userClients.get(userId);
    if (set && set.size > 0) {
      const text = JSON.stringify(payload);
      for (const client of set) {
        if (!client.closed) {
          this._sendFrame(client, text);
        }
      }
    }
    if (this.persistEvents && userId && payload?.type) {
      const now = Date.now();
      const write = this.db
        .execute(
          `INSERT INTO realtime_events (target_user_id, event_type, payload_json, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
          [userId, String(payload.type), JSON.stringify(payload), now, now + 90_000],
        )
        .catch(() => {});
      this._pendingEventWrites.add(write);
      write.finally(() => this._pendingEventWrites.delete(write));
    }
  }

  async flushPendingEvents() {
    while (this._pendingEventWrites.size > 0) {
      const batch = Array.from(this._pendingEventWrites);
      await Promise.allSettled(batch);
    }
  }

  disconnectUser(userId, code = 4001, reason = 'Session revoked') {
    const set = this.userClients.get(userId);
    if (!set || set.size === 0) return 0;
    let count = 0;
    for (const client of Array.from(set)) {
      this._closeClient(client, code, reason);
      count++;
    }
    return count;
  }

  _sendFrame(client, text) {
    if (client.closed || !client.socket.writable) return;
    const payload = Buffer.from(text, 'utf8');
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    try {
      client.socket.write(Buffer.concat([header, payload]));
    } catch {
      // ignore closed socket
    }
  }

  _sendControlFrame(client, opcode, payload = Buffer.alloc(0)) {
    if (client.closed || !client.socket.writable) return;
    const header = Buffer.from([0x80 | opcode, payload.length & 0x7f]);
    try {
      client.socket.write(Buffer.concat([header, payload]));
    } catch {
      // ignore
    }
  }

  _closeClient(client, code = 1000, reason = '') {
    if (client.closed) return;
    try {
      const rBuf = Buffer.from(reason.slice(0, 100), 'utf8');
      const body = Buffer.alloc(2 + rBuf.length);
      body.writeUInt16BE(code, 0);
      rBuf.copy(body, 2);
      this._sendControlFrame(client, 0x8, body);
      client.socket.end();
    } catch {
      // ignore
    }
    client.closed = true;
    const set = this.userClients.get(client.userId);
    if (set) {
      set.delete(client);
      if (set.size === 0) this.userClients.delete(client.userId);
    }
    this._syncUserPresence(client.userId).catch(() => {});
  }
}
