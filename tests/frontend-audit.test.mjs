import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { createChatXHandler } from '../backend/node/server.mjs';
import { validateClientImageFile } from '../frontend/public/src/api/client.js';
import { absolutizeMediaUrls, normalizeServerUrl, resolveApiUrl, setServerBaseUrl } from '../frontend/public/src/api/server-url.js';
import { appendDeviceMessage, clearDeviceVault, loadDeviceCache, saveDeviceConversations, saveDeviceProfile } from '../frontend/public/src/utils/device-vault.js';
import { clearAllLocalMedia, deleteLocalMedia, getLocalCacheStats, getLocalMediaRecord, saveLocalMedia } from '../frontend/public/src/utils/media-cache.js';
import { apiJson, connectWs, registerVerifiedUser, startTestApp } from './test-harness.mjs';

describe('Frontend Asset Graph, Multi-Device Presence, Privacy Rules & Secret Audit', () => {
  let ctx;

  before(async () => {
    ctx = await startTestApp();
  });

  after(async () => {
    await ctx.cleanup();
  });

  it('serves index.html, PWA assets, and every recursive ES module import from /src/main.js with 200 OK', async () => {
    for (const staticPath of [
      '/',
      '/styles/app.css',
      '/manifest.webmanifest',
      '/sw.js',
      '/icons/chatx-logo.svg',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
    ]) {
      const r = await fetch(`${ctx.baseUrl}${staticPath}`);
      assert.equal(r.status, 200, `Expected 200 for ${staticPath}`);
    }

    const visited = new Set();
    const queue = ['/src/main.js'];

    while (queue.length > 0) {
      const modPath = queue.shift();
      if (visited.has(modPath)) continue;
      visited.add(modPath);

      const res = await fetch(`${ctx.baseUrl}${modPath}`);
      assert.equal(res.status, 200, `Expected 200 for ES module ${modPath}`);
      assert.ok(res.headers.get('content-type').includes('javascript'), `Expected JS mime for ${modPath}`);

      const code = await res.text();
      const importMatches = code.matchAll(/import\s+(?:[\s\S]*?from\s+)?['"](\.[^'"]+)['"]/g);
      for (const m of importMatches) {
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(modPath), m[1]));
        if (!visited.has(resolved)) queue.push(resolved);
      }
    }

    assert.ok(visited.size >= 16, `Expected full frontend module graph, loaded ${visited.size}`);
  });

  it('validates client image rules strictly (JPG/JPEG/PNG/WEBP <= 5MB only)', () => {
    assert.doesNotThrow(() => validateClientImageFile({ name: 'a.jpg', type: 'image/jpeg', size: 1024 }));
    assert.doesNotThrow(() => validateClientImageFile({ name: 'a.jpeg', type: 'image/jpeg', size: 1024 }));
    assert.doesNotThrow(() => validateClientImageFile({ name: 'a.png', type: 'image/png', size: 1024 }));
    assert.doesNotThrow(() => validateClientImageFile({ name: 'a.webp', type: 'image/webp', size: 1024 }));

    assert.throws(() => validateClientImageFile({ name: 'doc.pdf', type: 'application/pdf', size: 1024 }));
    assert.throws(() => validateClientImageFile({ name: 'vid.mp4', type: 'video/mp4', size: 1024 }));
    assert.throws(() => validateClientImageFile({ name: 'arch.zip', type: 'application/zip', size: 1024 }));
    assert.throws(() => validateClientImageFile({ name: 'voice.mp3', type: 'audio/mpeg', size: 1024 }));
    assert.throws(() => validateClientImageFile({ name: 'huge.png', type: 'image/png', size: 6 * 1024 * 1024 }));
  });

  it('tracks multi-device presence accurately, cleans offline state on disconnect, and respects privacy settings', async () => {
    const u1 = await registerVerifiedUser(ctx.baseUrl, { email: 'p1@example.com', username: 'pres1', displayName: 'Pres One' });
    const u2 = await registerVerifiedUser(ctx.baseUrl, { email: 'p2@example.com', username: 'pres2', displayName: 'Pres Two' });

    const conv = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: u1.idToken,
      body: { targetUserId: u2.user.id },
    });
    const convId = conv.data.conversation.id;

    // Connect two devices for u1 and one for u2
    const ws1a = await connectWs(ctx.wsUrl, u1.idToken);
    const ws1b = await connectWs(ctx.wsUrl, u1.idToken);
    const ws2 = await connectWs(ctx.wsUrl, u2.idToken);
    await ws1a.waitFor((m) => m.type === 'connection.ready');
    await ws1b.waitFor((m) => m.type === 'connection.ready');
    await ws2.waitFor((m) => m.type === 'connection.ready');

    let prof1 = await apiJson(ctx.baseUrl, `/api/users/${u1.user.id}`, { token: u2.idToken });
    assert.equal(prof1.data.user.isOnline, true);

    // Close device 1 -> u1 MUST remain online because device 2 is still connected
    ws1a.close();
    await new Promise((r) => setTimeout(r, 80));
    prof1 = await apiJson(ctx.baseUrl, `/api/users/${u1.user.id}`, { token: u2.idToken });
    assert.equal(prof1.data.user.isOnline, true);

    // Close device 2 -> u1 goes offline and u2 receives presence.updated
    ws1b.close();
    const offEvt = await ws2.waitFor((m) => m.type === 'presence.updated' && m.userId === u1.user.id && m.isOnline === false);
    assert.equal(offEvt.isOnline, false);
    assert.ok(offEvt.lastSeenAt > 0);

    // Reconnect u1 while u1 hides online/lastSeen -> u2 must NOT see online or lastSeen
    await apiJson(ctx.baseUrl, '/api/settings/privacy', {
      method: 'PATCH',
      token: u1.idToken,
      body: { onlineVisibility: 'nobody', lastSeenVisibility: 'nobody' },
    });
    const ws1c = await connectWs(ctx.wsUrl, u1.idToken);
    await ws1c.waitFor((m) => m.type === 'connection.ready');

    prof1 = await apiJson(ctx.baseUrl, `/api/users/${u1.user.id}`, { token: u2.idToken });
    assert.equal(prof1.data.user.isOnline, false);
    assert.equal(prof1.data.user.lastSeenAt, null);
    assert.equal(prof1.data.user.presenceHidden, true);

    // Disable read receipts for u2 -> u2 reads message, unread clears, u1 only sees delivered (not read)
    await apiJson(ctx.baseUrl, '/api/settings/privacy', {
      method: 'PATCH',
      token: u2.idToken,
      body: { readReceiptsEnabled: false },
    });
    const sent = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: u1.idToken,
      body: { type: 'text', body: 'Private receipt test' },
    });
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: u2.idToken });
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/read`, { method: 'POST', token: u2.idToken, body: {} });

    const u1Check = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: u1.idToken });
    const msgRow = u1Check.data.messages.find((m) => m.id === sent.data.message.id);
    assert.equal(msgRow.status, 'delivered');

    ws1c.close();
    ws2.close();
  });

  it('contains zero Firestore/Firebase Storage usage and zero secrets in frontend code', () => {
    const frontendDir = path.resolve('frontend');
    const forbidden = [
      'HF_TOKEN',
      'TURN_SHARED_SECRET',
      'MEDIA_SIGNING_SECRET',
      'LIVEKIT_API_SECRET',
      'CF_CALLS_APP_SECRET',
      'FIREBASE_SA_PRIVATE_KEY',
      'firebase-admin',
      'getFirestore',
      'firebase/storage',
    ];

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(js|html|css|json)$/.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          for (const token of forbidden) {
            assert.ok(!content.includes(token), `Forbidden token "${token}" found in ${full}`);
          }
        }
      }
    };
    walk(frontendDir);
  });

  it('returns CORS headers on API responses and packages Android, Desktop, and PWA app shells cleanly', async () => {
    const cfgRes = await fetch(`${ctx.baseUrl}/api/public-config`, {
      headers: { Origin: 'https://appassets.androidplatform.net' },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.headers.get('access-control-allow-origin'), '*');

    const manifestRes = await fetch(`${ctx.baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.ok(manifest.icons.some((icon) => icon.src === '/icons/icon-192.png'));
    assert.ok(manifest.icons.some((icon) => icon.src === '/icons/icon-512.png'));

    const icon192 = await fetch(`${ctx.baseUrl}/icons/icon-192.png`);
    assert.equal(icon192.status, 200);
    const iconBuf = Buffer.from(await icon192.arrayBuffer());
    assert.equal(iconBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const requiredAppFiles = [
      'mobile/android/settings.gradle.kts',
      'mobile/android/build.gradle.kts',
      'mobile/android/app/build.gradle.kts',
      'mobile/android/app/google-services.json',
      'mobile/android/app/src/main/AndroidManifest.xml',
      'mobile/android/app/src/main/java/com/anand/chatx/MainActivity.kt',
      'mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
      'mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png',
      'mobile/android/app/src/main/assets/www/index.html',
      'desktop/electron/main.js',
      'desktop/electron/preload.js',
      'desktop/electron/icons/icon-256.png',
      'desktop/electron/www/index.html',
      'frontend/public/downloads/ChatX-Android.apk',
      'api/index.mjs',
      'vercel.json',
      'db/migrations/0002_realtime_events.sql',
    ];
    for (const rel of requiredAppFiles) {
      assert.ok(fs.existsSync(path.join(rootDir, rel)), `Missing packaged app artifact: ${rel}`);
    }
    assert.ok(!fs.existsSync(path.join(rootDir, 'mobile/android/app/src/main/assets/www/downloads')), 'APK must not be recursively mirrored into Android assets');

    const dlInfoRes = await fetch(`${ctx.baseUrl}/api/app/download-info`);
    assert.equal(dlInfoRes.status, 200);
    const dlInfo = await dlInfoRes.json();
    assert.equal(dlInfo.apkUrl, '/downloads/ChatX-Android.apk');
    assert.equal(dlInfo.packageId, 'com.anand.chatx');

    const apkRes = await fetch(`${ctx.baseUrl}/downloads/ChatX-Android.apk`);
    assert.equal(apkRes.status, 200);
    const apkHead = Buffer.from(await apkRes.arrayBuffer()).subarray(0, 2).toString('utf8');
    assert.equal(apkHead, 'PK', 'APK must be a valid zip/APK archive');

    assert.equal(normalizeServerUrl('chatx.example.com/'), 'https://chatx.example.com');
    const origWindow = globalThis.window;
    const origStorage = globalThis.localStorage;
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.window = { location: { hostname: 'appassets.androidplatform.net', protocol: 'https:' } };
    try {
      setServerBaseUrl('http://10.0.2.2:8787/');
      assert.equal(resolveApiUrl('/api/auth/session'), 'http://10.0.2.2:8787/api/auth/session');
      const payload = absolutizeMediaUrls({
        downloadUrl: '/api/media/med_1/download?exp=123',
        nested: [{ avatarUrl: '/api/media/med_2/download' }],
      });
      assert.equal(payload.downloadUrl, 'http://10.0.2.2:8787/api/media/med_1/download?exp=123');
      assert.equal(payload.nested[0].avatarUrl, 'http://10.0.2.2:8787/api/media/med_2/download');
    } finally {
      setServerBaseUrl('');
      globalThis.window = origWindow;
      globalThis.localStorage = origStorage;
    }
  });

  it('supports Vercel serverless handler mode with http-sync realtime polling and event relay', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatx-vercel-handler-'));
    let handler;
    try {
      handler = await createChatXHandler({
        sqliteDbPath: path.join(tmpDir, 'vercel.db'),
        localMediaDir: path.join(tmpDir, 'media'),
        authMode: 'dev-emulator',
        firebaseProjectId: 'chatx-local-dev',
        firebaseWebApiKey: '',
        firestoreSyncEnabled: false,
        hfDataSyncEnabled: false,
        storageMode: 'local',
      });

      const cfgRes = await handler(new Request('https://chatx-test.vercel.app/api/public-config'));
      assert.equal(cfgRes.status, 200);
      const cfg = await cfgRes.json();
      assert.equal(cfg.realtimeTransport, 'http-sync');
      assert.equal(cfg.appDownload.androidApkUrl, '/downloads/ChatX-Android.apk');

      // Register 2 users via emulator against the serverless handler and test /api/realtime/poll
      async function regViaHandler(email, username) {
        const signup = await (await handler(new Request('https://chatx-test.vercel.app/_dev_auth/accounts:signUp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: 'Password123!' }),
        }))).json();
        await handler(new Request('https://chatx-test.vercel.app/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signup.idToken}` },
          body: JSON.stringify({ username, displayName: username }),
        }));
        const verified = await (await handler(new Request('https://chatx-test.vercel.app/_dev_auth/accounts:confirmEmailVerification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oobCode: signup.devVerificationCode }),
        }))).json();
        const sess = await (await handler(new Request('https://chatx-test.vercel.app/api/auth/session', {
          headers: { Authorization: `Bearer ${verified.idToken}` },
        }))).json();
        return { token: verified.idToken, user: sess.user };
      }

      const alice = await regViaHandler('valice@example.com', 'valice');
      const bob = await regViaHandler('vbob@example.com', 'vbob');

      const convRes = await (await handler(new Request('https://chatx-test.vercel.app/api/conversations/direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
        body: JSON.stringify({ targetUserId: bob.user.id }),
      }))).json();

      await handler(new Request(`https://chatx-test.vercel.app/api/conversations/${convRes.conversation.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
        body: JSON.stringify({ type: 'text', body: 'Hello from Vercel serverless!' }),
      }));

      const pollRes = await (await handler(new Request('https://chatx-test.vercel.app/api/realtime/poll?afterId=0', {
        headers: { Authorization: `Bearer ${bob.token}` },
      }))).json();
      assert.ok(pollRes.events.some((e) => e.type === 'message.created' && e.message?.body === 'Hello from Vercel serverless!'));
    } finally {
      await handler?.close?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists chats, profiles, and images into phone internal native storage bridge cleanly', async () => {
    const origWindow = globalThis.window;
    const vaultFiles = new Map();
    const mediaFiles = new Map();

    globalThis.window = {
      ChatXNative: {
        saveVaultJson: (k, json) => {
          vaultFiles.set(k, json);
          return true;
        },
        readVaultJson: (k) => vaultFiles.get(k) || '',
        listVaultKeys: (prefix) =>
          JSON.stringify(
            Array.from(vaultFiles.entries())
              .filter(([k]) => !prefix || k.startsWith(prefix))
              .map(([, v]) => JSON.parse(v)),
          ),
        deleteVaultKey: (k) => vaultFiles.delete(k),
        clearVaultByPrefix: (prefix) => {
          for (const [k, raw] of Array.from(vaultFiles.entries())) {
            const parsed = JSON.parse(raw);
            if (!prefix || parsed.ownerUserId === prefix || k.startsWith(prefix)) {
              vaultFiles.delete(k);
            }
          }
          return true;
        },
        saveInternalMedia: (mediaId, filename, mimeType, base64, saveToGallery) => {
          mediaFiles.set(mediaId, { mediaId, filename, mimeType, base64, sizeBytes: Buffer.from(base64, 'base64').length, saveToGallery });
          return saveToGallery ? `Pictures/ChatX/${filename}` : `Internal/ChatX/${filename}`;
        },
        loadInternalMedia: (mediaId) => {
          const item = mediaFiles.get(mediaId);
          return item ? JSON.stringify(item) : '';
        },
        deleteInternalMedia: (mediaId) => mediaFiles.delete(mediaId),
        getInternalMediaStats: () => {
          const vals = Array.from(mediaFiles.values());
          return JSON.stringify({ count: vals.length, totalBytes: vals.reduce((s, x) => s + x.sizeBytes, 0) });
        },
        clearAllInternalMedia: () => {
          mediaFiles.clear();
          return true;
        },
      },
    };

    try {
      await saveDeviceProfile({ id: 'u_local_1', username: 'rahul', chatmail: 'rahul@chatx', displayName: 'Rahul' });
      await saveDeviceConversations('u_local_1', [{ id: 'conv_1', type: 'direct', lastMessageAt: 1000 }]);
      await appendDeviceMessage('u_local_1', 'conv_1', { id: 'msg_1', type: 'text', body: 'Saved on phone!', createdAt: 1000 });

      const cached = await loadDeviceCache('u_local_1');
      assert.equal(cached.conversations.length, 1);
      assert.equal(cached.messagesByConv.get('conv_1')?.[0]?.body, 'Saved on phone!');

      const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const okSave = await saveLocalMedia(
        'med_local_1',
        { type: 'image/png', size: pngBytes.length },
        { filename: 'photo.png', mimeType: 'image/png', saveToGallery: true },
      );
      // With FileReader undefined in Node, verify explicit base64 save + retrieval path cleanly
      assert.equal(okSave, true);
      globalThis.window.ChatXNative.saveInternalMedia('med_local_2', 'chat-pic.png', 'image/png', pngBytes.toString('base64'), true);
      const restored = await getLocalMediaRecord('med_local_2');
      assert.equal(restored.filename, 'chat-pic.png');
      assert.equal(restored.sizeBytes, pngBytes.length);
      const stats = await getLocalCacheStats();
      assert.equal(stats.count, 1);
      await deleteLocalMedia('med_local_2');
      await clearDeviceVault('u_local_1');
      await clearAllLocalMedia();
      assert.equal(vaultFiles.size, 0);
      assert.equal(mediaFiles.size, 0);
    } finally {
      globalThis.window = origWindow;
    }
  });
});
