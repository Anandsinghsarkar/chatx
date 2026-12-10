import { base64UrlEncode } from './crypto.js';
import { AppError } from './errors.js';

const encoder = new TextEncoder();
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

/**
 * Converts plain JS values into Cloud Firestore REST API Typed Value objects.
 */
export function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    return { mapValue: { fields: toFirestoreFields(val) } };
  }
  return { stringValue: String(val) };
}

export function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return String(v.stringValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in v) return fromFirestoreFields(v.mapValue.fields || {});
  return null;
}

export function fromFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function pemToPkcs8ArrayBuffer(pem) {
  const cleaned = String(pem)
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Runtime-agnostic Cloud Firestore v1 REST synchronization service for user accounts,
 * public profiles, and permanent ChatMail reservations.
 * Works natively in both Node.js 24 and Cloudflare Workers.
 */
export class FirestoreUsersSync {
  /**
   * @param {object} config
   */
  constructor(config = {}) {
    this.enabled = Boolean(config.firestoreSyncEnabled);
    this.strict = Boolean(config.firestoreStrict);
    this.projectId = config.firebaseProjectId || '';
    this.databaseId = config.firestoreDatabaseId || '(default)';
    this.baseUrl = (config.firestoreBaseUrl || 'https://firestore.googleapis.com/v1').replace(/\/+$/, '');
    this.oauthTokenUrl = config.googleOAuthTokenUrl || GOOGLE_OAUTH_TOKEN_URL;
    this.saClientEmail = config.firebaseSaClientEmail || '';
    this.saPrivateKey = config.firebaseSaPrivateKey || '';
    this._cachedAccessToken = null;
    this._tokenExpiresAt = 0;
  }

  isConfigured() {
    return this.enabled && Boolean(this.projectId);
  }

  hasServiceAccount() {
    return Boolean(this.saClientEmail && this.saPrivateKey);
  }

  getStatus() {
    return {
      enabled: this.enabled,
      configured: this.isConfigured(),
      projectId: this.projectId || null,
      databaseId: this.databaseId,
      authMethod: this.hasServiceAccount() ? 'service-account' : this.isConfigured() ? 'user-id-token' : 'none',
    };
  }

  async _getServiceAccountToken() {
    const now = Math.floor(Date.now() / 1000);
    if (this._cachedAccessToken && now < this._tokenExpiresAt - 60) {
      return this._cachedAccessToken;
    }
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: this.saClientEmail,
        scope: FIRESTORE_SCOPE,
        aud: this.oauthTokenUrl,
        iat: now,
        exp: now + 3600,
      }),
    );
    const signingInput = `${header}.${payload}`;
    const cryptoKey = await crypto.subtle.importKey(
      'pkcs8',
      pemToPkcs8ArrayBuffer(this.saPrivateKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, encoder.encode(signingInput));
    const assertion = `${signingInput}.${base64UrlEncode(sig)}`;

    const res = await fetch(this.oauthTokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AppError(502, 'FIRESTORE_AUTH_FAILED', `Google OAuth token exchange failed (${res.status}).`, {
        detail: text.slice(0, 200),
      });
    }
    const data = await res.json();
    this._cachedAccessToken = data.access_token;
    this._tokenExpiresAt = now + Number(data.expires_in || 3600);
    return this._cachedAccessToken;
  }

  async _resolveBearer(idToken = null) {
    if (this.hasServiceAccount()) {
      return this._getServiceAccountToken();
    }
    if (idToken) return idToken;
    throw new AppError(
      503,
      'FIRESTORE_CREDENTIALS_MISSING',
      'Firestore sync requires GOOGLE_APPLICATION_CREDENTIALS (Service Account) or an authenticated Firebase user ID token.',
    );
  }

  _docUrl(collection, docId) {
    return `${this.baseUrl}/projects/${encodeURIComponent(this.projectId)}/databases/${encodeURIComponent(this.databaseId)}/documents/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  }

  async patchDocument(collection, docId, data, { idToken = null, updateMask = null } = {}) {
    const bearer = await this._resolveBearer(idToken);
    let url = this._docUrl(collection, docId);
    if (Array.isArray(updateMask) && updateMask.length > 0) {
      const qs = updateMask.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
      url += `?${qs}`;
    }

    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new AppError(502, 'FIRESTORE_WRITE_FAILED', `Firestore write failed for ${collection}/${docId} (${res.status}).`, {
        detail: detail.slice(0, 250),
      });
    }
    return res.json();
  }

  async getDocument(collection, docId, { idToken = null } = {}) {
    const bearer = await this._resolveBearer(idToken);
    const res = await fetch(this._docUrl(collection, docId), {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearer}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new AppError(502, 'FIRESTORE_READ_FAILED', `Firestore read failed for ${collection}/${docId} (${res.status}).`, {
        detail: detail.slice(0, 250),
      });
    }
    const raw = await res.json();
    return fromFirestoreFields(raw.fields || {});
  }

  async _runSync(opName, fn) {
    if (!this.isConfigured()) return { synced: false, skipped: true };
    try {
      await fn();
      return { synced: true };
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'firestore_sync_error',
          opName,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      if (this.strict) throw err;
      return { synced: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async syncUserRegistered({ user, firebaseUid, idToken = null }) {
    return this._runSync('user_registered', async () => {
      const now = user.createdAt || Date.now();
      await this.patchDocument(
        'users_private',
        firebaseUid,
        {
          userId: user.id,
          firebaseUid,
          email: user.privateEmail,
          phoneNumber: user.phoneNumber || null,
          emailVerified: Boolean(user.emailVerified),
          accountStatus: 'active',
          role: user.role || 'user',
          createdAt: now,
          updatedAt: now,
        },
        { idToken },
      );

      if (user.emailVerified || this.hasServiceAccount()) {
        await this.patchDocument(
          'users_public',
          user.id,
          {
            userId: user.id,
            firebaseUid,
            username: user.username,
            chatmail: user.chatmail,
            displayName: user.displayName,
            bio: user.bio || '',
            avatarUrl: user.avatarUrl || null,
            qrToken: user.qrToken,
            accountStatus: 'active',
            updatedAt: now,
          },
          { idToken },
        );

        await this.patchDocument(
          'chatmail_reservations',
          user.chatmail,
          {
            chatmail: user.chatmail,
            username: user.username,
            ownerFirebaseUid: firebaseUid,
            ownerUserId: user.id,
            isCurrent: true,
            reservedAt: now,
            releasedAt: null,
          },
          { idToken },
        );
      }
    });
  }

  async syncEmailVerified({ firebaseUid, user, emailVerified, idToken = null }) {
    return this._runSync('email_verified', async () => {
      const now = Date.now();
      await this.patchDocument(
        'users_private',
        firebaseUid,
        { emailVerified: Boolean(emailVerified), updatedAt: now },
        { idToken, updateMask: ['emailVerified', 'updatedAt'] },
      );
      if (emailVerified && user && user.username) {
        await this.patchDocument(
          'users_public',
          user.id,
          {
            userId: user.id,
            firebaseUid,
            username: user.username,
            chatmail: user.chatmail,
            displayName: user.displayName,
            bio: user.bio || '',
            avatarUrl: user.avatarUrl || null,
            qrToken: user.qrToken,
            accountStatus: 'active',
            updatedAt: now,
          },
          { idToken },
        );
        await this.patchDocument(
          'chatmail_reservations',
          user.chatmail,
          {
            chatmail: user.chatmail,
            username: user.username,
            ownerFirebaseUid: firebaseUid,
            ownerUserId: user.id,
            isCurrent: true,
            reservedAt: user.createdAt || now,
            releasedAt: null,
          },
          { idToken },
        );
      }
    });
  }

  async syncProfileUpdated({
    userId,
    firebaseUid,
    displayName,
    bio,
    avatarUrl,
    username,
    chatmail,
    previousChatmail = null,
    qrToken,
    idToken = null,
  }) {
    return this._runSync('profile_updated', async () => {
      const now = Date.now();
      await this.patchDocument(
        'users_public',
        userId,
        {
          userId,
          firebaseUid,
          username,
          chatmail,
          displayName,
          bio: bio || '',
          avatarUrl: avatarUrl || null,
          qrToken,
          accountStatus: 'active',
          updatedAt: now,
        },
        { idToken },
      );

      if (previousChatmail && previousChatmail !== chatmail) {
        await this.patchDocument(
          'chatmail_reservations',
          previousChatmail,
          { isCurrent: false, releasedAt: now },
          { idToken, updateMask: ['isCurrent', 'releasedAt'] },
        );
        await this.patchDocument(
          'chatmail_reservations',
          chatmail,
          {
            chatmail,
            username,
            ownerFirebaseUid: firebaseUid,
            ownerUserId: userId,
            isCurrent: true,
            reservedAt: now,
            releasedAt: null,
          },
          { idToken },
        );
      }
    });
  }

  async syncUserSuspended({ userId, firebaseUid, accountStatus, idToken = null }) {
    return this._runSync('user_suspended', async () => {
      if (!this.hasServiceAccount()) return;
      const now = Date.now();
      await this.patchDocument(
        'users_private',
        firebaseUid,
        { accountStatus, updatedAt: now },
        { idToken, updateMask: ['accountStatus', 'updatedAt'] },
      );
      await this.patchDocument(
        'users_public',
        userId,
        { accountStatus, updatedAt: now },
        { idToken, updateMask: ['accountStatus', 'updatedAt'] },
      );
    });
  }

  async syncUserDeleted({ userId, firebaseUid, currentChatmail = null, idToken = null }) {
    return this._runSync('user_deleted', async () => {
      const now = Date.now();
      await this.patchDocument(
        'users_private',
        firebaseUid,
        {
          email: `deleted_${userId}@deleted.chatx.invalid`,
          phoneNumber: null,
          accountStatus: 'deleted',
          updatedAt: now,
        },
        { idToken, updateMask: ['email', 'phoneNumber', 'accountStatus', 'updatedAt'] },
      );
      await this.patchDocument(
        'users_public',
        userId,
        {
          displayName: 'Deleted User',
          bio: '',
          avatarUrl: null,
          accountStatus: 'deleted',
          updatedAt: now,
        },
        { idToken, updateMask: ['displayName', 'bio', 'avatarUrl', 'accountStatus', 'updatedAt'] },
      );
      if (currentChatmail) {
        await this.patchDocument(
          'chatmail_reservations',
          currentChatmail,
          { isCurrent: false, releasedAt: now },
          { idToken, updateMask: ['isCurrent', 'releasedAt'] },
        );
      }
    });
  }
}
