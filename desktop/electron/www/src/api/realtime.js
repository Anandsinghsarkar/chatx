import { apiRequest } from './client.js';
import { authClient } from './firebase-client.js';
import { absolutizeMediaUrls, getServerBaseUrl } from './server-url.js';
import { store } from '../state/store.js';

/**
 * Auto-reconnecting WebSocket client with foreground/background visibility tracking
 * and automatic adaptive HTTP sync fallback when hosted on stateless serverless platforms.
 */
class RealtimeClient {
  constructor() {
    this.ws = null;
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.httpPollTimer = null;
    this.shouldRun = false;
    this.attempts = 0;
    this.listeners = new Set();
    this._boundVisibility = () => this._sendVisibility();
    this._seenIncomingCalls = new Set();
    this.lastEventId = 0;
    this.httpMode = false;
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(evt) {
    for (const fn of this.listeners) {
      try {
        fn(evt);
      } catch (err) {
        console.error('WS listener error:', err);
      }
    }
  }

  async connect() {
    this.shouldRun = true;
    document.removeEventListener('visibilitychange', this._boundVisibility);
    document.addEventListener('visibilitychange', this._boundVisibility);

    if (store.state.publicConfig?.realtimeTransport === 'http-sync') {
      this._startHttpSyncFallback();
      return;
    }
    await this._openSocket();
  }

  disconnect() {
    this.shouldRun = false;
    document.removeEventListener('visibilitychange', this._boundVisibility);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeatTimer);
    clearInterval(this.httpPollTimer);
    this.httpPollTimer = null;
    if (this.ws) {
      try {
        this.ws.close(1000, 'Logout');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    store.patch({ wsConnected: false }, 'ws');
  }

  _startHttpSyncFallback() {
    this.httpMode = true;
    if (this.httpPollTimer || !this.shouldRun) return;
    store.patch({ wsConnected: true }, 'ws');

    const pollOnce = async () => {
      if (!this.shouldRun || document.visibilityState === 'hidden' || !store.state.me) return;
      this._emit({ type: 'sync.tick' });
      try {
        const res = await apiRequest(`/api/realtime/poll?afterId=${encodeURIComponent(this.lastEventId || 0)}`);
        if (typeof res.nextCursor === 'number' && res.nextCursor > this.lastEventId) {
          this.lastEventId = res.nextCursor;
        }
        for (const rawEvt of res.events || []) {
          const evt = absolutizeMediaUrls(rawEvt);
          if (evt.type === 'call.incoming' && evt.callId) {
            if (this._seenIncomingCalls.has(evt.callId)) continue;
            this._seenIncomingCalls.add(evt.callId);
          }
          this._emit(evt);
        }

        if (this.lastEventId === 0) {
          const inc = await apiRequest('/api/calls/incoming');
          for (const call of inc.calls || []) {
            if (!this._seenIncomingCalls.has(call.callId)) {
              this._seenIncomingCalls.add(call.callId);
              this._emit({ type: 'call.incoming', ...call });
            }
          }
        }
      } catch {
        // ignore transient poll failures
      }
    };

    pollOnce().catch(() => {});
    this.httpPollTimer = setInterval(pollOnce, 1800);
  }

  async _openSocket() {
    if (!this.shouldRun) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    let token;
    try {
      token = await authClient.getValidIdToken(false);
    } catch {
      return;
    }
    if (!token) return;

    const origin = getServerBaseUrl() || location.origin;
    const originUrl = new URL(origin);
    const proto = originUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${originUrl.host}/ws?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.attempts = 0;
      clearInterval(this.httpPollTimer);
      this.httpPollTimer = null;
      store.patch({ wsConnected: true }, 'ws');
      this._sendVisibility();
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        this.send({
          type: 'presence.heartbeat',
          foreground: document.visibilityState !== 'hidden',
        });
      }, 20_000);
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = absolutizeMediaUrls(JSON.parse(event.data));
        this._emit(msg);
      } catch {
        // ignore invalid frames
      }
    });

    ws.addEventListener('close', () => {
      clearInterval(this.heartbeatTimer);
      store.patch({ wsConnected: false }, 'ws');
      this.ws = null;
      if (this.shouldRun) {
        if (this.attempts >= 2) {
          this._startHttpSyncFallback();
        }
        const delay = Math.min(15_000, 1000 * Math.pow(2, this.attempts++));
        this.reconnectTimer = setTimeout(() => this._openSocket(), delay);
      }
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
  }

  _sendVisibility() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({
        type: 'presence.state',
        foreground: document.visibilityState !== 'hidden',
      });
    }
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    if (this.httpMode && store.state.me && payload?.type) {
      apiRequest('/api/realtime/event', { method: 'POST', json: payload }).catch(() => {});
      return true;
    }
    return false;
  }
}

export const realtimeClient = new RealtimeClient();
