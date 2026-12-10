import crypto from 'node:crypto';
import { base64UrlEncode, randomHex, randomId } from '../core/crypto.js';
import { AppError, errorResponse, jsonResponse } from '../core/errors.js';
import { validateEmail, validatePassword } from '../core/validators.js';

/**
 * Local RS256 Firebase Authentication Identity Toolkit Simulator.
 * ONLY active when AUTH_MODE=dev-emulator for local development & automated tests
 * without external Firebase project credentials.
 * Persists keys, accounts, refresh tokens, and OOB codes into DbAdapter (`app_config`)
 * when provided so stateless serverless instances share auth state seamlessly.
 */
export class LocalAuthEmulator {
  constructor(projectId = 'chatx-local-dev', db = null) {
    this.projectId = projectId;
    this.db = db;
    this.kid = 'chatx-dev-rsa-1';
    this.usersByEmail = new Map();
    this.usersByUid = new Map();
    this.refreshTokens = new Map();
    this.verifyCodes = new Map();
    this.resetCodes = new Map();
    this._keysReady = false;
    this.privateKey = null;
    this.publicJwk = null;
  }

  async _ensureKeys() {
    if (this._keysReady) return;
    if (this.db) {
      const row = await this.db.queryOne('SELECT value FROM app_config WHERE key = ?', ['dev_auth_rsa_jwk']);
      if (row?.value) {
        try {
          const parsed = JSON.parse(row.value);
          this.privateKey = crypto.createPrivateKey({ key: parsed.privateJwk, format: 'jwk' });
          this.publicJwk = parsed.publicJwk;
          this._keysReady = true;
          return;
        } catch {
          // regenerate below
        }
      }
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const privateJwk = privateKey.export({ format: 'jwk' });
    const pubJwk = publicKey.export({ format: 'jwk' });
    this.privateKey = privateKey;
    this.publicJwk = { ...pubJwk, kid: this.kid, alg: 'RS256', use: 'sig' };
    this._keysReady = true;

    if (this.db) {
      await this.db.execute(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        ['dev_auth_rsa_jwk', JSON.stringify({ privateJwk, publicJwk: this.publicJwk }), Date.now()],
      ).catch(() => {});
    }
  }

  async getJwks() {
    await this._ensureKeys();
    return { keys: [this.publicJwk] };
  }

  async _kvGet(key) {
    if (!this.db) return null;
    const row = await this.db.queryOne('SELECT value FROM app_config WHERE key = ?', [key]);
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  async _kvSet(key, obj) {
    if (!this.db) return;
    await this.db.execute(
      `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, JSON.stringify(obj), Date.now()],
    );
  }

  async _kvDelete(key) {
    if (!this.db) return;
    await this.db.execute('DELETE FROM app_config WHERE key = ?', [key]);
  }

  async _getUserByEmail(email) {
    if (this.usersByEmail.has(email)) return this.usersByEmail.get(email);
    const rec = await this._kvGet(`dev_auth_email:${email}`);
    if (rec) {
      this.usersByEmail.set(email, rec);
      this.usersByUid.set(rec.uid, rec);
    }
    return rec;
  }

  async _getUserByUid(uid) {
    if (this.usersByUid.has(uid)) return this.usersByUid.get(uid);
    const rec = await this._kvGet(`dev_auth_uid:${uid}`);
    if (rec) {
      this.usersByEmail.set(rec.email, rec);
      this.usersByUid.set(uid, rec);
    }
    return rec;
  }

  async _saveUser(rec) {
    this.usersByEmail.set(rec.email, rec);
    this.usersByUid.set(rec.uid, rec);
    await Promise.all([
      this._kvSet(`dev_auth_email:${rec.email}`, rec),
      this._kvSet(`dev_auth_uid:${rec.uid}`, rec),
    ]);
  }

  _hashPassword(password, salt = randomHex(16)) {
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  _verifyPassword(password, stored) {
    const [salt, expected] = String(stored).split(':');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(derived, 'hex'), Buffer.from(expected, 'hex'));
  }

  async _mintTokens(rec, ttlSeconds = 3600) {
    await this._ensureKeys();
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: this.kid }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: `https://securetoken.google.com/${this.projectId}`,
        aud: this.projectId,
        auth_time: now,
        user_id: rec.uid,
        sub: rec.uid,
        iat: now,
        exp: now + ttlSeconds,
        email: rec.email,
        email_verified: rec.emailVerified,
        firebase: { sign_in_provider: 'password' },
      }),
    );
    const signingInput = `${header}.${payload}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), this.privateKey);
    const idToken = `${signingInput}.${base64UrlEncode(sig)}`;
    const refreshToken = randomHex(24);
    this.refreshTokens.set(refreshToken, rec.uid);
    await this._kvSet(`dev_auth_rt:${refreshToken}`, { uid: rec.uid });
    return { idToken, refreshToken, expiresIn: String(ttlSeconds) };
  }

  async handleRequest(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method !== 'POST') return null;

    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    try {
      if (path === '/_dev_auth/accounts:signUp') {
        const email = validateEmail(body.email);
        const password = validatePassword(body.password);
        if (await this._getUserByEmail(email)) {
          throw new AppError(400, 'EMAIL_EXISTS', 'An account with this email already exists.');
        }
        const uid = `fb_${randomId().replace(/-/g, '').slice(0, 20)}`;
        const rec = {
          uid,
          email,
          passwordHash: this._hashPassword(password),
          emailVerified: false,
          createdAt: Date.now(),
        };
        await this._saveUser(rec);

        const oobCode = `verify_${randomHex(12)}`;
        this.verifyCodes.set(oobCode, uid);
        await this._kvSet(`dev_auth_verify:${oobCode}`, { uid });
        const tokens = await this._mintTokens(rec);
        return jsonResponse({
          localId: uid,
          email,
          emailVerified: false,
          ...tokens,
          devVerificationCode: oobCode,
        });
      }

      if (path === '/_dev_auth/accounts:signInWithPassword') {
        const email = validateEmail(body.email);
        const password = String(body.password || '');
        const rec = await this._getUserByEmail(email);
        if (!rec || !this._verifyPassword(password, rec.passwordHash)) {
          throw new AppError(401, 'INVALID_LOGIN_CREDENTIALS', 'Invalid email or password.');
        }
        const tokens = await this._mintTokens(rec, body.ttlSeconds ? Number(body.ttlSeconds) : 3600);
        return jsonResponse({
          localId: rec.uid,
          email: rec.email,
          emailVerified: rec.emailVerified,
          ...tokens,
        });
      }

      if (path === '/_dev_auth/accounts:sendOobCode') {
        if (body.requestType === 'VERIFY_EMAIL') {
          const rec = await this._requireRecordFromIdToken(body.idToken);
          const oobCode = `verify_${randomHex(12)}`;
          this.verifyCodes.set(oobCode, rec.uid);
          await this._kvSet(`dev_auth_verify:${oobCode}`, { uid: rec.uid });
          return jsonResponse({ email: rec.email, devOobCode: oobCode });
        }
        if (body.requestType === 'PASSWORD_RESET') {
          const email = validateEmail(body.email);
          const rec = await this._getUserByEmail(email);
          const oobCode = rec ? `reset_${randomHex(12)}` : null;
          if (rec && oobCode) {
            this.resetCodes.set(oobCode, rec.uid);
            await this._kvSet(`dev_auth_reset:${oobCode}`, { uid: rec.uid });
          }
          return jsonResponse({ email, sent: true, ...(oobCode ? { devResetCode: oobCode } : {}) });
        }
        throw new AppError(400, 'INVALID_OOB_TYPE', 'Unsupported OOB request type.');
      }

      if (path === '/_dev_auth/accounts:confirmEmailVerification') {
        let uid = this.verifyCodes.get(body.oobCode);
        if (!uid) {
          const saved = await this._kvGet(`dev_auth_verify:${body.oobCode}`);
          uid = saved?.uid;
        }
        if (!uid) throw new AppError(400, 'INVALID_OOB_CODE', 'Invalid or expired email verification code.');
        const rec = await this._getUserByUid(uid);
        if (!rec) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
        rec.emailVerified = true;
        await this._saveUser(rec);
        this.verifyCodes.delete(body.oobCode);
        await this._kvDelete(`dev_auth_verify:${body.oobCode}`);
        const tokens = await this._mintTokens(rec);
        return jsonResponse({ email: rec.email, emailVerified: true, ...tokens });
      }

      if (path === '/_dev_auth/accounts:resetPassword') {
        let uid = this.resetCodes.get(body.oobCode);
        if (!uid) {
          const saved = await this._kvGet(`dev_auth_reset:${body.oobCode}`);
          uid = saved?.uid;
        }
        if (!uid) throw new AppError(400, 'INVALID_OOB_CODE', 'Invalid or expired password reset code.');
        const newPassword = validatePassword(body.newPassword);
        const rec = await this._getUserByUid(uid);
        if (!rec) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
        rec.passwordHash = this._hashPassword(newPassword);
        await this._saveUser(rec);
        this.resetCodes.delete(body.oobCode);
        await this._kvDelete(`dev_auth_reset:${body.oobCode}`);
        return jsonResponse({ email: rec.email, passwordReset: true });
      }

      if (path === '/_dev_auth/accounts:update') {
        const rec = await this._requireRecordFromIdToken(body.idToken);
        if (body.password) {
          rec.passwordHash = this._hashPassword(validatePassword(body.password));
          await this._saveUser(rec);
        }
        const tokens = await this._mintTokens(rec);
        return jsonResponse({ localId: rec.uid, email: rec.email, emailVerified: rec.emailVerified, ...tokens });
      }

      if (path === '/_dev_auth/accounts:lookup') {
        const rec = await this._requireRecordFromIdToken(body.idToken);
        return jsonResponse({
          users: [{ localId: rec.uid, email: rec.email, emailVerified: rec.emailVerified }],
        });
      }

      if (path === '/_dev_auth/token') {
        let uid = this.refreshTokens.get(body.refreshToken);
        if (!uid) {
          const saved = await this._kvGet(`dev_auth_rt:${body.refreshToken}`);
          uid = saved?.uid;
        }
        const rec = uid ? await this._getUserByUid(uid) : null;
        if (!rec) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token expired or revoked.');
        const tokens = await this._mintTokens(rec);
        return jsonResponse(tokens);
      }

      if (path === '/_dev_auth/accounts:delete') {
        const rec = await this._requireRecordFromIdToken(body.idToken);
        this.usersByEmail.delete(rec.email);
        this.usersByUid.delete(rec.uid);
        await this._kvDelete(`dev_auth_email:${rec.email}`);
        await this._kvDelete(`dev_auth_uid:${rec.uid}`);
        for (const [rt, ruid] of this.refreshTokens.entries()) {
          if (ruid === rec.uid) this.refreshTokens.delete(rt);
        }
        return jsonResponse({ deleted: true });
      }

      return null;
    } catch (err) {
      return errorResponse(err);
    }
  }

  async _requireRecordFromIdToken(idToken) {
    if (!idToken) throw new AppError(401, 'MISSING_TOKEN', 'idToken required.');
    const parts = String(idToken).split('.');
    if (parts.length !== 3) throw new AppError(401, 'INVALID_TOKEN', 'Invalid token.');
    let payload;
    try {
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Malformed token.');
    }
    const rec = await this._getUserByUid(payload.sub);
    if (!rec) throw new AppError(401, 'USER_NOT_FOUND', 'Auth user not found.');
    return rec;
  }
}
