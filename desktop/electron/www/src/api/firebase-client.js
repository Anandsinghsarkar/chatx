/**
 * Firebase Authentication client (Email & Password ONLY — no Google login, no phone OTP).
 * Uses Firebase Auth Identity Toolkit REST API in production (`AUTH_MODE=firebase`),
 * or ChatX's local RS256 emulator endpoints (`AUTH_MODE=dev-emulator`) for local testing.
 */

import { resolveApiUrl } from './server-url.js';

const STORAGE_KEY = 'chatx_auth_session_v1';

export class FirebaseAuthClient {
  constructor() {
    this.config = null;
    this.session = this._loadStored();
    this._refreshPromise = null;
  }

  setPublicConfig(cfg) {
    this.config = cfg;
  }

  _loadStored() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  _saveSession(data) {
    this.session = data;
    try {
      if (data) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // ignore storage quota
    }
    return data;
  }

  getSession() {
    return this.session;
  }

  _isDevEmulator() {
    return this.config?.authMode === 'dev-emulator';
  }

  _requireFirebaseConfig() {
    if (this._isDevEmulator()) return;
    if (!this.config?.firebase?.configured || !this.config?.firebase?.apiKey) {
      throw new Error(
        'Firebase Authentication is not configured. Add FIREBASE_PROJECT_ID and FIREBASE_WEB_API_KEY in environment settings.',
      );
    }
  }

  async _callAuthEndpoint(action, payload) {
    this._requireFirebaseConfig();
    const isDev = this._isDevEmulator();
    const url = isDev
      ? resolveApiUrl(`/_dev_auth/${action}`)
      : `https://identitytoolkit.googleapis.com/v1/${action}?key=${encodeURIComponent(this.config.firebase.apiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const fbMsg = data?.error?.message || data?.error?.code || 'Authentication request failed';
      throw new Error(this._friendlyError(fbMsg));
    }
    return data;
  }

  _friendlyError(code) {
    const map = {
      EMAIL_EXISTS: 'An account with this email already exists.',
      EMAIL_NOT_FOUND: 'No account found for this email.',
      INVALID_PASSWORD: 'Incorrect email or password.',
      INVALID_LOGIN_CREDENTIALS: 'Incorrect email or password.',
      USER_DISABLED: 'This authentication account has been disabled.',
      TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Please try again later.',
      WEAK_PASSWORD: 'Password is too weak (minimum 8 characters with letters and numbers).',
      INVALID_OOB_CODE: 'Verification or reset code is invalid or expired.',
      EXPIRED_OOB_CODE: 'This verification or reset code has expired.',
    };
    return map[code] || code;
  }

  _persistFromAuthResponse(data) {
    const expiresInSec = Number(data.expiresIn || 3600);
    return this._saveSession({
      idToken: data.idToken,
      refreshToken: data.refreshToken || this.session?.refreshToken,
      localId: data.localId || this.session?.localId,
      email: data.email || this.session?.email,
      emailVerified: Boolean(data.emailVerified),
      expiresAt: Date.now() + expiresInSec * 1000,
      devVerificationCode: data.devVerificationCode || null,
    });
  }

  async signUp(email, password) {
    const data = await this._callAuthEndpoint('accounts:signUp', {
      email,
      password,
      returnSecureToken: true,
    });
    const saved = this._persistFromAuthResponse(data);
    // In production Firebase mode, immediately trigger verification email
    if (!this._isDevEmulator() && saved.idToken) {
      await this.sendEmailVerification(saved.idToken).catch(() => {});
    }
    return { session: saved, devVerificationCode: data.devVerificationCode || null };
  }

  async signIn(email, password) {
    const data = await this._callAuthEndpoint('accounts:signInWithPassword', {
      email,
      password,
      returnSecureToken: true,
    });
    return this._persistFromAuthResponse(data);
  }

  async sendEmailVerification(idToken = this.session?.idToken) {
    if (!idToken) throw new Error('Not signed in.');
    return this._callAuthEndpoint('accounts:sendOobCode', {
      requestType: 'VERIFY_EMAIL',
      idToken,
    });
  }

  async confirmDevEmailVerification(oobCode) {
    if (!this._isDevEmulator()) {
      throw new Error('Click the verification link sent to your email, then click "I have verified my email".');
    }
    const data = await this._callAuthEndpoint('accounts:confirmEmailVerification', { oobCode });
    return this._persistFromAuthResponse(data);
  }

  async sendPasswordReset(email) {
    return this._callAuthEndpoint('accounts:sendOobCode', {
      requestType: 'PASSWORD_RESET',
      email,
    });
  }

  async confirmPasswordReset(oobCode, newPassword) {
    return this._callAuthEndpoint('accounts:resetPassword', {
      oobCode,
      newPassword,
    });
  }

  async changePassword(newPassword) {
    const token = await this.getValidIdToken(true);
    const data = await this._callAuthEndpoint('accounts:update', {
      idToken: token,
      password: newPassword,
      returnSecureToken: true,
    });
    return this._persistFromAuthResponse(data);
  }

  async reloadAccountStatus() {
    const token = await this.getValidIdToken(true);
    const data = await this._callAuthEndpoint('accounts:lookup', { idToken: token });
    const u = data?.users?.[0];
    if (u && this.session) {
      this._saveSession({ ...this.session, emailVerified: Boolean(u.emailVerified) });
    }
    return this.session;
  }

  async refreshIdToken() {
    if (this._refreshPromise) return this._refreshPromise;
    this._refreshPromise = (async () => {
      try {
        if (!this.session?.refreshToken) {
          throw new Error('Session expired. Please sign in again.');
        }
        this._requireFirebaseConfig();
        const isDev = this._isDevEmulator();
        let data;
        if (isDev) {
          data = await this._callAuthEndpoint('token', {
            grant_type: 'refresh_token',
            refreshToken: this.session.refreshToken,
          });
        } else {
          const res = await fetch(
            `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(this.config.firebase.apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(this.session.refreshToken)}`,
            },
          );
          const raw = await res.json();
          if (!res.ok) throw new Error(raw?.error?.message || 'Session expired.');
          data = {
            idToken: raw.id_token,
            refreshToken: raw.refresh_token,
            expiresIn: raw.expires_in,
          };
        }
        this._persistFromAuthResponse(data);
        return this.session.idToken;
      } catch (err) {
        this.signOutLocal();
        throw err;
      } finally {
        this._refreshPromise = null;
      }
    })();
    return this._refreshPromise;
  }

  async getValidIdToken(forceRefresh = false) {
    if (!this.session?.idToken) return null;
    if (forceRefresh || Date.now() >= Number(this.session.expiresAt || 0) - 60_000) {
      return this.refreshIdToken();
    }
    return this.session.idToken;
  }

  async deleteFirebaseUser() {
    const token = await this.getValidIdToken(false);
    if (token) {
      await this._callAuthEndpoint('accounts:delete', { idToken: token }).catch(() => {});
    }
    this.signOutLocal();
  }

  signOutLocal() {
    this._saveSession(null);
  }
}

export const authClient = new FirebaseAuthClient();
