import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChatXServer } from '../backend/node/server.mjs';

export async function startTestApp(overrides = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatx-test-'));
  const dbPath = path.join(tempDir, 'chatx.db');
  const mediaDir = path.join(tempDir, 'private_media');

  const app = await createChatXServer({
    port: 0,
    host: '127.0.0.1',
    appBaseUrl: '',
    sqliteDbPath: dbPath,
    localMediaDir: mediaDir,
    authMode: 'dev-emulator',
    firebaseProjectId: 'chatx-local-dev',
    firebaseWebApiKey: '',
    firestoreSyncEnabled: false,
    firestoreStrict: false,
    adminEmails: '',
    adminUids: '',
    hfToken: '',
    hfRepoId: '',
    hfDataRepoId: '',
    hfDataSyncEnabled: false,
    hfDataRestoreOnBoot: false,
    storageMode: 'local',
    mediaSigningSecret: 'test-signing-secret-1234567890',
    turnUrls: 'turn:turn.chatx.test:3478',
    turnSharedSecret: 'test-turn-secret',
    sfuProvider: 'livekit',
    livekitUrl: 'wss://livekit.chatx.test',
    livekitApiKey: 'lk_test_key',
    livekitApiSecret: 'lk_test_secret_super_long',
    rateLimitMaxRequests: overrides.rateLimitMaxRequests ?? 500,
    ...overrides,
  });

  const info = await app.start();
  return {
    app,
    baseUrl: info.baseUrl,
    wsUrl: info.baseUrl.replace(/^http/, 'ws') + '/ws',
    tempDir,
    async cleanup() {
      await app.stop();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

export async function apiJson(baseUrl, pathStr, { method = 'GET', token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, data };
}

export async function registerVerifiedUser(baseUrl, { email, password = 'Password123', username, displayName, phoneNumber = '' }) {
  const signup = await apiJson(baseUrl, '/_dev_auth/accounts:signUp', {
    method: 'POST',
    body: { email, password },
  });
  if (signup.status !== 200) throw new Error(`Signup failed: ${JSON.stringify(signup.data)}`);

  const reg = await apiJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    token: signup.data.idToken,
    body: { username, displayName, phoneNumber },
  });
  if (reg.status !== 201) throw new Error(`Register profile failed: ${JSON.stringify(reg.data)}`);

  const verify = await apiJson(baseUrl, '/_dev_auth/accounts:confirmEmailVerification', {
    method: 'POST',
    body: { oobCode: signup.data.devVerificationCode },
  });
  if (verify.status !== 200) throw new Error(`Verify email failed: ${JSON.stringify(verify.data)}`);

  const sess = await apiJson(baseUrl, '/api/auth/session', { token: verify.data.idToken });
  return {
    idToken: verify.data.idToken,
    refreshToken: verify.data.refreshToken,
    user: sess.data.user,
    email,
    password,
  };
}

export function connectWs(wsUrl, idToken) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(idToken)}`);
    const inbox = [];
    const waiters = [];

    ws.addEventListener('message', (evt) => {
      const parsed = JSON.parse(evt.data);
      const idx = waiters.findIndex((w) => w.predicate(parsed));
      if (idx !== -1) {
        const w = waiters.splice(idx, 1)[0];
        clearTimeout(w.timer);
        w.resolve(parsed);
      } else {
        inbox.push(parsed);
      }
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        waitFor(predicate, timeoutMs = 4000) {
          const hit = inbox.findIndex(predicate);
          if (hit !== -1) {
            return Promise.resolve(inbox.splice(hit, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((x) => x.resolve === res);
              if (i !== -1) waiters.splice(i, 1);
              rej(new Error('Timed out waiting for WebSocket event'));
            }, timeoutMs);
            waiters.push({ predicate, resolve: res, timer });
          });
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

// Valid minimal binary signatures for PNG, JPEG, and WEBP
export function makeMinimalPngBytes() {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0xf3, 0xff, 0x61,
  ]);
}

export function makeMinimalJpegBytes() {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x20, 0x00, 0x30, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

export function makeMinimalWebpBytes() {
  return Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    0x0e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x10, 0x00, 0x10, 0x00,
  ]);
}
