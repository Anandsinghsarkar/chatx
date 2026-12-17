import { DurableObject } from 'cloudflare:workers';
import { D1Adapter } from './d1-adapter';

export interface WorkerEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  CONVERSATION_ROOMS: DurableObjectNamespace<ConversationRoomDO>;
  USER_PRESENCE: DurableObjectNamespace<UserPresenceDO>;
  MEDIA_BUCKET?: R2Bucket;
  AUTH_MODE: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_WEB_API_KEY?: string;
  FIRESTORE_SYNC_ENABLED?: string;
  FIRESTORE_STRICT?: string;
  FIRESTORE_DATABASE_ID?: string;
  FIREBASE_SA_CLIENT_EMAIL?: string;
  FIREBASE_SA_PRIVATE_KEY?: string;
  ADMIN_EMAILS?: string;
  ADMIN_UIDS?: string;
  STORAGE_MODE: string;
  HF_TOKEN?: string;
  HF_REPO_ID?: string;
  HF_REPO_TYPE?: string;
  HF_DATA_REPO_ID?: string;
  HF_DATA_REPO_TYPE?: string;
  HF_DATA_PREFIX?: string;
  HF_DATA_SYNC_ENABLED?: string;
  HF_DATA_STRICT?: string;
  HF_DATA_DEBOUNCE_MS?: string;
  HF_CLOUD_RETENTION_HOURS?: string;
  MEDIA_SIGNING_SECRET?: string;
  STUN_URLS?: string;
  TURN_URLS?: string;
  TURN_SHARED_SECRET?: string;
  TURN_TTL_SECONDS?: string;
  SFU_PROVIDER?: string;
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
  CF_CALLS_APP_ID?: string;
  CF_CALLS_APP_SECRET?: string;
  GROUP_CALL_MAX_PARTICIPANTS?: string;
  VAPID_PUBLIC_KEY?: string;
  RATE_LIMIT_WINDOW_MS?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  CORS_ORIGIN?: string;
}

interface WsAttachment {
  connectionId: string;
  userId: string;
  foreground: boolean;
  lastHeartbeat: number;
}

/**
 * Per-user Durable Object coordinating multi-device WebSockets via Hibernation API,
 * realtime presence updates, and push fan-out.
 */
export class UserPresenceDO extends DurableObject<WorkerEnv> {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS do_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const userId = request.headers.get('X-ChatX-User-Id') || '';
    if (!userId) {
      return new Response('Missing authenticated user context', { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const attachment: WsAttachment = {
      connectionId: crypto.randomUUID(),
      userId,
      foreground: true,
      lastHeartbeat: Date.now(),
    };

    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment(attachment);
    await this.ctx.storage.put('userId', userId);
    await this.ctx.storage.setAlarm(Date.now() + 45_000);
    await this._syncD1Presence(userId);

    server.send(
      JSON.stringify({
        type: 'connection.ready',
        connectionId: attachment.connectionId,
        userId,
        serverTime: Date.now(),
      }),
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async pushEvent(payload: unknown): Promise<void> {
    const encoded = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(encoded);
      } catch {
        // Closed socket will be cleaned up on close/alarm
      }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    const att = (ws.deserializeAttachment() as WsAttachment | null) || null;
    if (!att) return;

    if (data.type === 'presence.heartbeat' || data.type === 'presence.state') {
      att.lastHeartbeat = Date.now();
      att.foreground = data.foreground !== false;
      ws.serializeAttachment(att);
      await this.ctx.storage.setAlarm(Date.now() + 45_000);
      await this._syncD1Presence(att.userId);
      if (data.type === 'presence.heartbeat') {
        ws.send(JSON.stringify({ type: 'presence.ack', ts: Date.now() }));
      }
      return;
    }

    if (data.type === 'call.signal' && typeof data.targetUserId === 'string' && typeof data.callId === 'string') {
      const targetStub = this.env.USER_PRESENCE.getByName(data.targetUserId);
      await targetStub.pushEvent({
        type: 'call.signal',
        callId: data.callId,
        fromUserId: att.userId,
        signalType: data.signalType,
        payload: data.payload,
      });
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = (ws.deserializeAttachment() as WsAttachment | null) || null;
    if (att) {
      await this._syncD1Presence(att.userId);
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = (ws.deserializeAttachment() as WsAttachment | null) || null;
    try {
      ws.close(1011, 'Socket error');
    } catch {
      // ignore
    }
    if (att) {
      await this._syncD1Presence(att.userId);
    }
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const userId = await this.ctx.storage.get<string>('userId');
    let activeRemaining = 0;

    for (const ws of this.ctx.getWebSockets()) {
      const att = (ws.deserializeAttachment() as WsAttachment | null) || null;
      if (!att || now - att.lastHeartbeat > 45_000) {
        try {
          ws.close(1001, 'Heartbeat timeout');
        } catch {
          // ignore
        }
      } else {
        activeRemaining++;
      }
    }

    if (userId) {
      await this._syncD1Presence(userId);
    }
    if (activeRemaining > 0) {
      await this.ctx.storage.setAlarm(now + 45_000);
    }
  }

  private async _syncD1Presence(userId: string): Promise<void> {
    const sockets = this.ctx.getWebSockets();
    const foregroundCount = sockets.filter((ws) => {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      return Boolean(att && att.foreground);
    }).length;
    const isOnline = foregroundCount > 0 ? 1 : 0;
    const now = Date.now();
    const db = new D1Adapter(this.env.DB);

    const prev = await db.queryOne('SELECT is_online, last_seen_at FROM user_presence WHERE user_id = ?', [userId]);
    const nextLastSeen = isOnline ? now : (prev?.is_online ? now : Number(prev?.last_seen_at || now));

    await db.execute(
      `INSERT INTO user_presence (user_id, is_online, active_connections, last_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         is_online = excluded.is_online,
         active_connections = excluded.active_connections,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`,
      [userId, isOnline, sockets.length, nextLastSeen, now],
    );

    if (!prev || Number(prev.is_online) !== isOnline) {
      const privacy = await db.queryOne(
        'SELECT online_visibility, last_seen_visibility FROM user_privacy WHERE user_id = ?',
        [userId],
      );
      const onlineAllowed = !privacy || privacy.online_visibility === 'everyone';
      const lastSeenVis = String(privacy?.last_seen_visibility || 'everyone');
      const peers = await db.queryAll(
        `SELECT DISTINCT cm2.user_id
         FROM conversation_members cm1
         JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
         WHERE cm1.user_id = ? AND cm2.user_id != ?`,
        [userId, userId],
      );
      await Promise.all(
        peers.map(async (p) => {
          const peerId = String(p.user_id);
          const stub = this.env.USER_PRESENCE.getByName(peerId);
          await stub.pushEvent({
            type: 'presence.updated',
            userId,
            isOnline: onlineAllowed ? Boolean(isOnline) : false,
            lastSeenAt: onlineAllowed && lastSeenVis !== 'nobody' ? nextLastSeen : null,
          });
        }),
      );
    }
  }
}

/**
 * Per-conversation Durable Object coordinating room state, typing TTLs, and fan-out.
 */
export class ConversationRoomDO extends DurableObject<WorkerEnv> {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS typing_state (
          user_id TEXT PRIMARY KEY,
          expires_at INTEGER NOT NULL
        );
      `);
    });
  }

  async recordTyping(userId: string, isTyping: boolean): Promise<void> {
    if (isTyping) {
      const exp = Date.now() + 6000;
      this.ctx.storage.sql.exec(
        `INSERT INTO typing_state (user_id, expires_at) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET expires_at = excluded.expires_at`,
        userId,
        exp,
      );
      await this.ctx.storage.setAlarm(exp);
    } else {
      this.ctx.storage.sql.exec('DELETE FROM typing_state WHERE user_id = ?', userId);
    }
  }

  async alarm(): Promise<void> {
    this.ctx.storage.sql.exec('DELETE FROM typing_state WHERE expires_at <= ?', Date.now());
  }
}
