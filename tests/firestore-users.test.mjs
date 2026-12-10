import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fromFirestoreFields, toFirestoreFields } from '../backend/core/firestore-users.js';
import { apiJson, registerVerifiedUser, startTestApp } from './test-harness.mjs';

describe('Cloud Firestore Users & Profile Sync Integration', () => {
  let mockServer;
  let mockUrl;
  let ctx;
  const firestoreDocs = new Map();
  let oauthTokenCalls = 0;

  before(async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

    mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks).toString('utf8');

      if (req.method === 'POST' && url.pathname === '/oauth/token') {
        oauthTokenCalls++;
        const params = new URLSearchParams(rawBody);
        const assertion = params.get('assertion') || '';
        assert.equal(assertion.split('.').length, 3);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-sa-access-token', expires_in: 3600 }));
        return;
      }

      // Firestore v1 REST document PATCH / GET
      const docMatch = url.pathname.match(/^\/v1\/projects\/([^/]+)\/databases\/([^/]+)\/documents\/([^/]+)\/(.+)$/);
      if (docMatch) {
        assert.equal(req.headers.authorization, 'Bearer mock-sa-access-token');
        const key = `${decodeURIComponent(docMatch[3])}/${decodeURIComponent(docMatch[4])}`;

        if (req.method === 'GET') {
          const existing = firestoreDocs.get(key);
          if (!existing) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: key, fields: existing }));
          return;
        }

        if (req.method === 'PATCH') {
          const parsed = JSON.parse(rawBody);
          const updateMask = url.searchParams.getAll('updateMask.fieldPaths');
          const prev = firestoreDocs.get(key) || {};
          let next;
          if (updateMask.length > 0) {
            next = { ...prev };
            for (const f of updateMask) {
              if (f in parsed.fields) next[f] = parsed.fields[f];
            }
          } else {
            next = parsed.fields;
          }
          firestoreDocs.set(key, next);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: key, fields: next }));
          return;
        }
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    mockUrl = `http://127.0.0.1:${addr.port}`;

    ctx = await startTestApp({
      firebaseProjectId: 'chatx-local-dev',
      firestoreSyncEnabled: true,
      firestoreStrict: true,
      firestoreDatabaseId: '(default)',
      firestoreBaseUrl: `${mockUrl}/v1`,
      googleOAuthTokenUrl: `${mockUrl}/oauth/token`,
      firebaseSaClientEmail: 'chatx-sync@chatx-local-dev.iam.gserviceaccount.com',
      firebaseSaPrivateKey: pkcs8Pem,
      adminEmails: 'fs_admin@chatx.test',
    });
  });

  after(async () => {
    await ctx.cleanup();
    await new Promise((resolve) => mockServer.close(resolve));
  });

  it('encodes and decodes Firestore typed REST fields accurately', () => {
    const sample = {
      userId: 'u-1',
      bio: 'Hello ChatX',
      emailVerified: true,
      updatedAt: 1733700000000,
      releasedAt: null,
      tags: ['alpha', 'beta'],
      nested: { count: 2 },
    };
    const fields = toFirestoreFields(sample);
    assert.equal(fields.emailVerified.booleanValue, true);
    assert.equal(fields.updatedAt.integerValue, '1733700000000');
    assert.deepEqual(fromFirestoreFields(fields), sample);
  });

  it('syncs registration, email verification, username/profile updates, suspension, and deletion to Firestore', async () => {
    const rahul = await registerVerifiedUser(ctx.baseUrl, {
      email: 'fs_rahul@example.com',
      username: 'fs_rahul',
      displayName: 'Rahul Firestore',
      phoneNumber: '+919999888877',
    });

    // Public & private user docs + reservation exist in Firestore
    const pubDoc = fromFirestoreFields(firestoreDocs.get(`users_public/${rahul.user.id}`));
    assert.equal(pubDoc.username, 'fs_rahul');
    assert.equal(pubDoc.chatmail, 'fs_rahul@chatx');
    assert.equal(pubDoc.displayName, 'Rahul Firestore');

    const privKey = Array.from(firestoreDocs.keys()).find((k) => k.startsWith('users_private/'));
    assert.ok(privKey);
    const privDoc = fromFirestoreFields(firestoreDocs.get(privKey));
    assert.equal(privDoc.email, 'fs_rahul@example.com');
    assert.equal(privDoc.emailVerified, true);
    assert.equal(privDoc.accountStatus, 'active');

    const resOld = fromFirestoreFields(firestoreDocs.get('chatmail_reservations/fs_rahul@chatx'));
    assert.equal(resOld.isCurrent, true);

    // Update profile & username -> old ChatMail retired, new ChatMail reserved, public profile updated
    const upd = await apiJson(ctx.baseUrl, '/api/profile/me', {
      method: 'PATCH',
      token: rahul.idToken,
      body: { username: 'fs_rahul_v2', displayName: 'Rahul Updated', bio: 'Synced to Firestore' },
    });
    assert.equal(upd.status, 200);

    const pubAfter = fromFirestoreFields(firestoreDocs.get(`users_public/${rahul.user.id}`));
    assert.equal(pubAfter.username, 'fs_rahul_v2');
    assert.equal(pubAfter.chatmail, 'fs_rahul_v2@chatx');
    assert.equal(pubAfter.bio, 'Synced to Firestore');

    const resOldRetired = fromFirestoreFields(firestoreDocs.get('chatmail_reservations/fs_rahul@chatx'));
    assert.equal(resOldRetired.isCurrent, false);
    assert.ok(resOldRetired.releasedAt > 0);
    const resNew = fromFirestoreFields(firestoreDocs.get('chatmail_reservations/fs_rahul_v2@chatx'));
    assert.equal(resNew.isCurrent, true);

    // Admin suspension syncs to Firestore
    const admin = await registerVerifiedUser(ctx.baseUrl, {
      email: 'fs_admin@chatx.test',
      username: 'fs_admin',
      displayName: 'FS Admin',
    });
    await apiJson(ctx.baseUrl, `/api/admin/users/${rahul.user.id}/suspension`, {
      method: 'POST',
      token: admin.idToken,
      body: { suspended: true, reason: 'Testing suspension sync' },
    });
    const pubSusp = fromFirestoreFields(firestoreDocs.get(`users_public/${rahul.user.id}`));
    assert.equal(pubSusp.accountStatus, 'suspended');

    // Account deletion anonymizes Firestore docs & retires reservation
    await apiJson(ctx.baseUrl, `/api/admin/users/${rahul.user.id}/suspension`, {
      method: 'POST',
      token: admin.idToken,
      body: { suspended: false },
    });
    await apiJson(ctx.baseUrl, '/api/auth/account', {
      method: 'DELETE',
      token: rahul.idToken,
    });
    const pubDel = fromFirestoreFields(firestoreDocs.get(`users_public/${rahul.user.id}`));
    assert.equal(pubDel.accountStatus, 'deleted');
    assert.equal(pubDel.displayName, 'Deleted User');
    const resV2Retired = fromFirestoreFields(firestoreDocs.get('chatmail_reservations/fs_rahul_v2@chatx'));
    assert.equal(resV2Retired.isCurrent, false);

    // OAuth token was cached cleanly across all writes
    assert.equal(oauthTokenCalls, 1);
  });

  it('includes firebase.json, firestore.indexes.json, and firestore.rules', () => {
    assert.equal(fs.existsSync(path.resolve('firebase.json')), true);
    assert.equal(fs.existsSync(path.resolve('firestore.indexes.json')), true);
    assert.equal(fs.existsSync(path.resolve('firestore.rules')), true);
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    assert.ok(rules.includes('users_private'));
    assert.ok(rules.includes('users_public'));
    assert.ok(rules.includes('chatmail_reservations'));
  });
});
