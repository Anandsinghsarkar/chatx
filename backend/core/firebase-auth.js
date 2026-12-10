import { base64UrlDecodeToBytes, base64UrlDecodeToString } from './crypto.js';
import { AppError } from './errors.js';

const GOOGLE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const encoder = new TextEncoder();

/**
 * Verifies Firebase Authentication ID tokens (RS256 JWT) using Web Crypto API.
 * Works identically in Cloudflare Workers and Node.js 24 without firebase-admin.
 */
export class FirebaseTokenVerifier {
  /**
   * @param {object} options
   * @param {'firebase' | 'dev-emulator'} options.mode
   * @param {string} [options.projectId]
   * @param {() => Promise<{ keys: JsonWebKey[] }>} [options.getDevJwks]
   */
  constructor({ mode, projectId, getDevJwks }) {
    this.mode = mode;
    this.projectId = projectId || '';
    this.getDevJwks = getDevJwks;
    this._cachedKeys = null;
    this._cacheExpiresAt = 0;
  }

  async _fetchGoogleJwks() {
    const now = Date.now();
    if (this._cachedKeys && now < this._cacheExpiresAt) {
      return this._cachedKeys;
    }

    const res = await fetch(GOOGLE_JWK_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new AppError(503, 'AUTH_JWKS_UNAVAILABLE', 'Unable to verify Firebase authentication certificates.');
    }

    const cacheControl = res.headers.get('cache-control') || '';
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(Number(maxAgeMatch[1]), 21600)) : 3600;

    const data = await res.json();
    if (!data || !Array.isArray(data.keys)) {
      throw new AppError(503, 'AUTH_JWKS_INVALID', 'Invalid Firebase JWKS payload.');
    }

    this._cachedKeys = data.keys;
    this._cacheExpiresAt = now + maxAgeSec * 1000;
    return this._cachedKeys;
  }

  async _getSigningKeys() {
    if (this.mode === 'dev-emulator') {
      if (!this.getDevJwks) {
        throw new AppError(503, 'AUTH_MISCONFIGURED', 'Local dev auth emulator keys are unavailable.');
      }
      const data = await this.getDevJwks();
      return data.keys || [];
    }

    if (!this.projectId) {
      throw new AppError(
        503,
        'FIREBASE_NOT_CONFIGURED',
        'Firebase authentication is enabled, but FIREBASE_PROJECT_ID is not configured on the server.',
      );
    }
    return this._fetchGoogleJwks();
  }

  /**
   * Verifies signature, expiration, issuer, audience, and subject.
   * @param {string} token
   */
  async verifyIdToken(token) {
    if (!token || typeof token !== 'string') {
      throw new AppError(401, 'MISSING_TOKEN', 'Authentication token is required.');
    }

    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new AppError(401, 'INVALID_TOKEN', 'Malformed authentication token.');
    }

    let header;
    let payload;
    try {
      header = JSON.parse(base64UrlDecodeToString(parts[0]));
      payload = JSON.parse(base64UrlDecodeToString(parts[1]));
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Unable to decode authentication token.');
    }

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new AppError(401, 'INVALID_TOKEN_HEADER', 'Unsupported token algorithm or key identifier.');
    }

    const keys = await this._getSigningKeys();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      // Force refresh once in case Google rotated keys
      if (this.mode === 'firebase') {
        this._cacheExpiresAt = 0;
        const refreshed = await this._fetchGoogleJwks();
        const retriedJwk = refreshed.find((k) => k.kid === header.kid);
        if (!retriedJwk) {
          throw new AppError(401, 'UNKNOWN_SIGNING_KEY', 'Token signing key is no longer valid.');
        }
        return this._verifyWithJwk(retriedJwk, parts, payload);
      }
      throw new AppError(401, 'UNKNOWN_SIGNING_KEY', 'Token signing key is unrecognized.');
    }

    return this._verifyWithJwk(jwk, parts, payload);
  }

  async _verifyWithJwk(jwk, parts, payload) {
    let cryptoKey;
    try {
      cryptoKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
    } catch {
      throw new AppError(401, 'INVALID_SIGNING_KEY', 'Failed to import token verification key.');
    }

    const signingInput = encoder.encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlDecodeToBytes(parts[2]);

    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signingInput);
    if (!valid) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Authentication token signature is invalid.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      throw new AppError(401, 'TOKEN_EXPIRED', 'Session expired. Please refresh or sign in again.');
    }
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
      throw new AppError(401, 'INVALID_TOKEN_CLAIMS', 'Token issued-at timestamp is invalid.');
    }

    const expectedProject = this.mode === 'dev-emulator' ? this.projectId || 'chatx-local-dev' : this.projectId;
    const expectedIssuer = `https://securetoken.google.com/${expectedProject}`;

    if (payload.aud !== expectedProject) {
      throw new AppError(401, 'INVALID_AUDIENCE', 'Token audience does not match this ChatX project.');
    }
    if (payload.iss !== expectedIssuer) {
      throw new AppError(401, 'INVALID_ISSUER', 'Token issuer is invalid.');
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
      throw new AppError(401, 'INVALID_SUBJECT', 'Token subject claim is invalid.');
    }

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : null,
      emailVerified: Boolean(payload.email_verified),
      authTime: typeof payload.auth_time === 'number' ? payload.auth_time : payload.iat,
      exp: payload.exp,
    };
  }
}
