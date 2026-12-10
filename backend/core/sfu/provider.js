import { signJwtHs256 } from '../crypto.js';

/**
 * Group Call SFU Provider (LiveKit, Cloudflare Calls, or Signaling-Only Metadata Mode).
 * Prevents unscalable peer-to-peer mesh assumptions for multi-party video calls.
 */
export class SfuProvider {
  constructor(config) {
    this.provider = (config.sfuProvider || 'signaling-only').toLowerCase();
    this.livekitUrl = config.livekitUrl || '';
    this.livekitApiKey = config.livekitApiKey || '';
    this.livekitApiSecret = config.livekitApiSecret || '';
    this.cfCallsAppId = config.cfCallsAppId || '';
    this.cfCallsAppSecret = config.cfCallsAppSecret || '';
    this.maxParticipantsDefault = Number(config.groupCallMaxParticipants) || 16;
  }

  getStatus() {
    if (this.provider === 'livekit') {
      const ready = Boolean(this.livekitUrl && this.livekitApiKey && this.livekitApiSecret);
      return {
        provider: 'livekit',
        configured: ready,
        maxParticipantsDefault: this.maxParticipantsDefault,
        missingEnv: ready ? [] : ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'],
      };
    }
    if (this.provider === 'cloudflare-calls') {
      const ready = Boolean(this.cfCallsAppId && this.cfCallsAppSecret);
      return {
        provider: 'cloudflare-calls',
        configured: ready,
        maxParticipantsDefault: this.maxParticipantsDefault,
        missingEnv: ready ? [] : ['CF_CALLS_APP_ID', 'CF_CALLS_APP_SECRET'],
      };
    }
    return {
      provider: 'signaling-only',
      configured: false,
      maxParticipantsDefault: this.maxParticipantsDefault,
      missingEnv: ['SFU_PROVIDER (livekit|cloudflare-calls)', 'LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET'],
    };
  }

  /**
   * Issues a scoped room join token for a verified participant.
   */
  async createParticipantAccess({ roomName, userId, displayName, canPublish = true, ttlSeconds = 3600 }) {
    const now = Math.floor(Date.now() / 1000);
    if (this.provider === 'livekit' && this.livekitUrl && this.livekitApiKey && this.livekitApiSecret) {
      const token = await signJwtHs256(
        {
          iss: this.livekitApiKey,
          sub: userId,
          name: displayName,
          nbf: now - 5,
          exp: now + ttlSeconds,
          video: {
            roomJoin: true,
            room: roomName,
            canPublish,
            canSubscribe: true,
            canPublishData: true,
          },
        },
        this.livekitApiSecret,
      );
      return {
        provider: 'livekit',
        configured: true,
        sfuUrl: this.livekitUrl,
        roomName,
        token,
      };
    }

    if (this.provider === 'cloudflare-calls' && this.cfCallsAppId && this.cfCallsAppSecret) {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/apps/${this.cfCallsAppId}/sessions/new`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.cfCallsAppSecret}`,
          },
        },
      );
      if (res.ok) {
        const data = await res.json();
        return {
          provider: 'cloudflare-calls',
          configured: true,
          appId: this.cfCallsAppId,
          roomName,
          sessionId: data.sessionId,
        };
      }
    }

    return {
      provider: this.provider,
      configured: false,
      roomName,
      message:
        'Group call signaling and participant state are active; configure LIVEKIT_* or CF_CALLS_* credentials to relay SFU media streams.',
    };
  }
}
