import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isDurableMutationSql } from '../backend/core/storage/huggingface-data.js';
import { buildConfig, createChatXServer } from '../backend/node/server.mjs';
import { apiJson, makeMinimalPngBytes, registerVerifiedUser, startTestApp } from './test-harness.mjs';

function decodeNdjsonCommit(rawBody) {
  return rawBody
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe('Hugging Face Private Chat Data Sync & Cold-Start Restore', () => {
  let mockHfServer;
  let mockHfUrl;
  const repoFiles = new Map();
  const commitLogs = [];

  before(async () => {
    mockHfServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks).toString('utf8');

      // Assert server sends private bearer token only to HF API
      assert.equal(req.headers.authorization, 'Bearer hf_secret_test_token_123');

      if (req.method === 'POST' && url.pathname === '/api/datasets/owner/chatx-private/commit/main') {
        const ops = decodeNdjsonCommit(rawBody);
        const committedPaths = [];
        for (const op of ops) {
          if (op.key === 'file') {
            const buf = Buffer.from(op.value.content, op.value.encoding === 'base64' ? 'base64' : 'utf8');
            repoFiles.set(op.value.path, buf);
            committedPaths.push(op.value.path);
          } else if (op.key === 'deletedFile') {
            repoFiles.delete(op.value.path);
          }
        }
        commitLogs.push({ paths: committedPaths, summary: ops[0]?.value?.summary || '' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, commitOid: `commit-${commitLogs.length}` }));
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/datasets/owner/chatx-private/resolve/main/')) {
        const relEncoded = url.pathname.replace('/datasets/owner/chatx-private/resolve/main/', '');
        const relPath = relEncoded.split('/').map(decodeURIComponent).join('/');
        const data = repoFiles.get(relPath);
        if (!data) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(data);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((resolve) => mockHfServer.listen(0, '127.0.0.1', resolve));
    mockHfUrl = `http://127.0.0.1:${mockHfServer.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => mockHfServer.close(resolve));
  });

  it('uses only an in-memory SQL working cache on Vercel', () => {
    const config = buildConfig({ isVercel: true, hfToken: 'test-token', hfRepoId: 'owner/chatx-private' });
    assert.equal(config.sqliteDbPath, ':memory:');
    assert.equal(config.localMediaDir, '');
    assert.equal(config.storageMode, 'huggingface');
    assert.equal(config.firestoreSyncEnabled, false);
    assert.equal(config.hfDataStrict, true);
    assert.equal(config.hfCloudRetentionHours, 0);
  });

  it('ignores ephemeral presence and rate-limit tables in SQL durability filter', () => {
    assert.equal(isDurableMutationSql('INSERT INTO messages (id) VALUES (?)'), true);
    assert.equal(isDurableMutationSql('UPDATE conversations SET updated_at = ?'), true);
    assert.equal(isDurableMutationSql('INSERT OR REPLACE INTO user_presence (user_id) VALUES (?)'), false);
    assert.equal(isDurableMutationSql('INSERT OR REPLACE INTO typing_presence (conversation_id) VALUES (?)'), false);
    assert.equal(isDurableMutationSql('INSERT INTO rate_limits (bucket_key) VALUES (?)'), false);
    assert.equal(isDurableMutationSql('SELECT * FROM messages'), false);
  });

  it('batches chat messages, reactions, replies, and snapshots to HF and restores a wiped DB', async () => {
    const ctx = await startTestApp({
      hfToken: 'hf_secret_test_token_123',
      hfRepoId: 'owner/chatx-private',
      hfDataRepoId: 'owner/chatx-private',
      hfDataSyncEnabled: true,
      hfDataRestoreOnBoot: true,
      hfDataDebounceMs: 80,
      hfCloudRetentionHours: 0, // Chat history and message attachments are durable; only statuses expire.
      hfApiBaseUrl: mockHfUrl,
      storageMode: 'huggingface',
      adminEmails: 'hfadmin@example.com',
    });

    try {
      const admin = await registerVerifiedUser(ctx.baseUrl, {
        email: 'hfadmin@example.com',
        username: 'hfadmin',
        displayName: 'HF Admin',
      });
      const bob = await registerVerifiedUser(ctx.baseUrl, {
        email: 'hfbob@example.com',
        username: 'hfbob',
        displayName: 'HF Bob',
      });

      const convRes = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
        method: 'POST',
        token: admin.idToken,
        body: { targetUserId: bob.user.id },
      });
      assert.ok(convRes.status === 200 || convRes.status === 201);
      const convId = convRes.data.conversation.id;

      const m1 = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
        method: 'POST',
        token: admin.idToken,
        body: { type: 'text', body: 'Namaste Hugging Face chat backup!' },
      });
      assert.equal(m1.status, 201);

      const m2 = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
        method: 'POST',
        token: bob.idToken,
        body: { type: 'text', body: 'Reply persisted cleanly', replyToMessageId: m1.data.message.id },
      });
      assert.equal(m2.status, 201);

      const rx = await apiJson(ctx.baseUrl, `/api/messages/${m1.data.message.id}/react`, {
        method: 'POST',
        token: bob.idToken,
        body: { emoji: '🚀' },
      });
      assert.equal(rx.status, 200);

      // Post a story/status image & view it -> verify story & image land on Hugging Face
      const stUp = await fetch(`${ctx.baseUrl}/api/media/upload?purpose=status_image`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.idToken}`,
          'Content-Type': 'image/png',
          'X-Media-Filename': 'hf-story.png',
        },
        body: makeMinimalPngBytes(),
      });
      assert.equal(stUp.status, 201);
      const stMedia = await stUp.json();

      const stPost = await apiJson(ctx.baseUrl, '/api/statuses', {
        method: 'POST',
        token: admin.idToken,
        body: { mediaId: stMedia.mediaId, caption: 'My Hugging Face Story', privacyMode: 'everyone' },
      });
      assert.equal(stPost.status, 201);

      await apiJson(ctx.baseUrl, `/api/statuses/${stPost.data.status.id}/view`, {
        method: 'POST',
        token: bob.idToken,
        body: {},
      });

      // Non-admin cannot trigger manual sync; admin can
      const deniedSync = await apiJson(ctx.baseUrl, '/api/admin/hf-sync', { method: 'POST', token: bob.idToken });
      assert.equal(deniedSync.status, 403);

      const manualSync = await apiJson(ctx.baseUrl, '/api/admin/hf-sync', { method: 'POST', token: admin.idToken });
      assert.equal(manualSync.status, 200);
      assert.equal(manualSync.data.sync.synced, true);
      assert.ok(commitLogs.length >= 1);

      // Secret isolation check
      const pubCfg = await apiJson(ctx.baseUrl, '/api/public-config');
      assert.equal(pubCfg.data.storage.chatDataBackupEnabled, true);
      assert.equal(pubCfg.data.storage.chatDataBackend, 'huggingface-dataset');
      assert.equal(JSON.stringify(pubCfg.data).includes('hf_secret_test_token_123'), false);

      const health = await apiJson(ctx.baseUrl, '/api/health');
      assert.equal(health.data.huggingfaceData.configured, true);
      assert.equal(JSON.stringify(health.data).includes('hf_secret_test_token_123'), false);

      // Zero-row cleanup DELETEs must NOT mark HF sync pending
      await ctx.app.mediaService.runCleanupSweep(Date.now());
      assert.equal(ctx.app.hfDataSync.getStatus().pending, false);

      // Verify NDJSON conversation export in private HF repo
      const jsonlBuf = repoFiles.get(`chatx_data/conversations/${convId}/messages.jsonl`);
      assert.ok(jsonlBuf, 'Conversation messages.jsonl should exist in HF repo');
      const exportedMsgs = jsonlBuf
        .toString('utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      assert.equal(exportedMsgs.length, 2);
      assert.equal(exportedMsgs[0].body, 'Namaste Hugging Face chat backup!');
      assert.equal(exportedMsgs[1].reply_to_message_id, m1.data.message.id);

      // Verify per-user details + chats + stories packaged together in Hugging Face
      const adminProfile = JSON.parse(repoFiles.get(`chatx_data/users/${admin.user.id}/profile.json`).toString('utf8'));
      assert.equal(adminProfile.user.chatmail, 'hfadmin@chatx');

      const adminChats = JSON.parse(repoFiles.get(`chatx_data/users/${admin.user.id}/chats.json`).toString('utf8'));
      assert.equal(adminChats.user.displayName, 'HF Admin');
      assert.equal(adminChats.chats.length, 1);
      assert.equal(adminChats.chats[0].peer.chatmail, 'hfbob@chatx');
      assert.equal(adminChats.chats[0].messages.length, 2);

      const adminStories = JSON.parse(repoFiles.get(`chatx_data/users/${admin.user.id}/stories.json`).toString('utf8'));
      assert.equal(adminStories.user.chatmail, 'hfadmin@chatx');
      assert.equal(adminStories.stories.length, 1);
      assert.equal(adminStories.stories[0].caption, 'My Hugging Face Story');
      assert.equal(adminStories.stories[0].viewers.length, 1);
      const storyObjectKey = adminStories.stories[0].objectKey;
      assert.ok(storyObjectKey && repoFiles.has(storyObjectKey), 'Story media object must be stored on HF');
    } finally {
      await ctx.cleanup();
    }

    // Boot a brand-new empty SQLite server pointing to the same HF repo and verify full cold-start restore
    const coldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatx-hf-restore-'));
    const restoredSrv = await createChatXServer({
      port: 0,
      host: '127.0.0.1',
      appBaseUrl: '',
      sqliteDbPath: path.join(coldDir, 'restored.db'),
      localMediaDir: path.join(coldDir, 'media'),
      authMode: 'dev-emulator',
      firebaseProjectId: 'chatx-local-dev',
      firebaseWebApiKey: '',
      firestoreSyncEnabled: false,
      hfToken: 'hf_secret_test_token_123',
      hfRepoId: 'owner/chatx-private',
      hfDataRepoId: 'owner/chatx-private',
      hfDataSyncEnabled: true,
      hfDataRestoreOnBoot: true,
      hfApiBaseUrl: mockHfUrl,
      storageMode: 'huggingface',
    });

    try {
      const info = await restoredSrv.start();
      const users = await restoredSrv.db.queryAll('SELECT id FROM users');
      const msgs = await restoredSrv.db.queryAll('SELECT id, body, reply_to_message_id FROM messages ORDER BY created_at ASC');
      const stories = await restoredSrv.db.queryAll('SELECT id, caption FROM statuses');
      const onlineRows = await restoredSrv.db.queryAll('SELECT is_online FROM user_presence');

      assert.equal(users.length, 2);
      assert.equal(msgs.length, 2);
      assert.equal(stories.length, 1);
      assert.equal(stories[0].caption, 'My Hugging Face Story');
      assert.equal(msgs[0].body, 'Namaste Hugging Face chat backup!');
      assert.equal(msgs[1].reply_to_message_id, msgs[0].id);
      assert.ok(onlineRows.every((r) => Number(r.is_online) === 0), 'Restored users must start offline');

      const healthRes = await apiJson(info.baseUrl, '/api/health');
      assert.ok(healthRes.data.huggingfaceData.lastRestoreAt > 0);

      // Advance clock 24h + 10s -> ephemeral status media expires, but conversations and chat history remain durable.
      const after24h = Date.now() + 24 * 60 * 60 * 1000 + 10_000;
      const sweep = await restoredSrv.mediaService.runCleanupSweep(after24h);
      assert.equal(sweep.deletedExpired, 1);
      assert.equal(sweep.deletedStatuses, 1);

      const purge = await restoredSrv.hfDataSync.syncNow('cloud_expiry_purge', after24h);
      assert.equal(purge.synced, true);
      assert.ok(purge.filesDeleted >= 1, `Expected expired status files deleted from HF, got ${purge.filesDeleted}`);

      // Verify expired status files are removed while durable conversation exports remain in HF.
      assert.equal(
        Array.from(repoFiles.keys()).some((k) => k.includes('status_image')),
        false,
        'Expired story media should be removed from HF',
      );
      assert.equal(
        Array.from(repoFiles.keys()).some((k) => k.endsWith('/stories.json')),
        false,
        'Expired stories.json should be removed from HF via deletedFile',
      );
      assert.equal(
        Array.from(repoFiles.keys()).some((k) => k.includes(`/conversations/`)),
        true,
        'Conversation exports must remain in HF after 24 hours',
      );

      // User profile, account identity, conversations, and messages remain preserved; only expired statuses are pruned.
      const userDirs = Array.from(repoFiles.keys()).filter((k) => k.endsWith('/profile.json'));
      assert.equal(userDirs.length, 2);
      const snapAfter = JSON.parse(repoFiles.get('chatx_data/snapshots/latest.json').toString('utf8'));
      assert.equal(snapAfter.tables.users.length, 2);
      assert.equal(snapAfter.tables.messages.length, 2);
      assert.equal(snapAfter.tables.statuses.length, 0);
    } finally {
      await restoredSrv.stop();
      fs.rmSync(coldDir, { recursive: true, force: true });
    }
  });
});
