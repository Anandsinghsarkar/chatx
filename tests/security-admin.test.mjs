import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { apiJson, registerVerifiedUser, startTestApp } from './test-harness.mjs';

describe('Security, Privacy Isolation, Rate Limiting & Role-Gated Admin', () => {
  let ctx;
  let admin;
  let normalUser;
  let otherUser;

  before(async () => {
    ctx = await startTestApp({
      adminEmails: 'admin@chatx.test',
      hfToken: 'super-secret-hf-token',
      rateLimitMaxRequests: 40,
    });
    admin = await registerVerifiedUser(ctx.baseUrl, {
      email: 'admin@chatx.test',
      username: 'chatx_mod',
      displayName: 'Admin Mod',
    });
    normalUser = await registerVerifiedUser(ctx.baseUrl, {
      email: 'private_alice@example.com',
      username: 'normal_u',
      displayName: 'Normal User',
    });
    otherUser = await registerVerifiedUser(ctx.baseUrl, {
      email: 'private_bob@example.com',
      username: 'other_u',
      displayName: 'Other User',
    });
  });

  after(async () => {
    await ctx.cleanup();
  });

  it('rejects unauthenticated requests, prevents cross-user conversation access, and never exposes secrets or private emails', async () => {
    const unauth = await apiJson(ctx.baseUrl, '/api/conversations');
    assert.equal(unauth.status, 401);

    // Public config must NOT leak server secrets
    const pubCfg = await apiJson(ctx.baseUrl, '/api/public-config');
    const serializedCfg = JSON.stringify(pubCfg.data);
    assert.ok(!serializedCfg.includes('super-secret-hf-token'));
    assert.ok(!serializedCfg.includes('test-turn-secret'));
    assert.ok(!serializedCfg.includes('test-signing-secret'));
    assert.ok(!serializedCfg.includes('lk_test_secret'));

    // Public user profile must NOT leak private email
    const pubProf = await apiJson(ctx.baseUrl, `/api/users/${normalUser.user.id}`, {
      token: otherUser.idToken,
    });
    assert.equal(pubProf.status, 200);
    assert.ok(!JSON.stringify(pubProf.data).includes('private_alice@example.com'));

    // Cross-user conversation access denied
    const conv = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: admin.idToken,
      body: { targetUserId: otherUser.user.id },
    });
    const hijackConv = await apiJson(ctx.baseUrl, `/api/conversations/${conv.data.conversation.id}/messages`, {
      token: normalUser.idToken,
    });
    assert.equal(hijackConv.status, 403);
  });

  it('strictly gates Admin & Moderation endpoints and suspends abusive users', async () => {
    // Normal user rejected from admin endpoints
    const nonAdminRes = await apiJson(ctx.baseUrl, '/api/admin/health', { token: normalUser.idToken });
    assert.equal(nonAdminRes.status, 403);
    assert.equal(nonAdminRes.data.error.code, 'ADMIN_REQUIRED');

    // Normal user files abuse report
    const rep = await apiJson(ctx.baseUrl, '/api/reports', {
      method: 'POST',
      token: normalUser.idToken,
      body: { reportedUserId: otherUser.user.id, category: 'spam', details: 'Spam links' },
    });
    assert.equal(rep.status, 201);

    // Admin views health, reports, suspends user -> suspended user immediately blocked
    const health = await apiJson(ctx.baseUrl, '/api/admin/health', { token: admin.idToken });
    assert.equal(health.status, 200);
    assert.equal(health.data.metrics.openReports, 1);

    await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}/suspension`, {
      method: 'POST',
      token: admin.idToken,
      body: { suspended: true, reason: 'Confirmed spam' },
    });

    const suspendedCall = await apiJson(ctx.baseUrl, '/api/conversations', { token: otherUser.idToken });
    assert.equal(suspendedCall.status, 403);
    assert.equal(suspendedCall.data.error.code, 'ACCOUNT_SUSPENDED');

    // Admin resolves report and unsuspends
    await apiJson(ctx.baseUrl, `/api/admin/reports/${rep.data.reportId}`, {
      method: 'PATCH',
      token: admin.idToken,
      body: { status: 'resolved', resolutionNotes: 'Warned and resolved' },
    });
    await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}/suspension`, {
      method: 'POST',
      token: admin.idToken,
      body: { suspended: false },
    });
    const restoredCall = await apiJson(ctx.baseUrl, '/api/conversations', { token: otherUser.idToken });
    assert.equal(restoredCall.status, 200);
  });

  it('supports full all-users management: search, filters, inspect, edit, promote/demote, revoke sessions, delete & audit logs', async () => {
    // Non-admin blocked from every user-management route
    for (const [m, p] of [
      ['GET', '/api/admin/users'],
      ['GET', `/api/admin/users/${otherUser.user.id}`],
      ['PATCH', `/api/admin/users/${otherUser.user.id}`],
      ['POST', `/api/admin/users/${otherUser.user.id}/revoke-sessions`],
      ['DELETE', `/api/admin/users/${otherUser.user.id}`],
      ['GET', '/api/admin/audit-logs'],
    ]) {
      const deny = await apiJson(ctx.baseUrl, p, { method: m, token: normalUser.idToken, body: m === 'PATCH' ? {} : undefined });
      assert.equal(deny.status, 403, `Expected 403 for ${m} ${p}`);
      assert.equal(deny.data.error.code, 'ADMIN_REQUIRED');
    }

    // List, search, status & role filter
    const allList = await apiJson(ctx.baseUrl, '/api/admin/users?status=all&role=all', { token: admin.idToken });
    assert.equal(allList.status, 200);
    assert.equal(allList.data.summary.totalAll, 3);

    const searchNormal = await apiJson(ctx.baseUrl, '/api/admin/users?q=private_alice', { token: admin.idToken });
    assert.equal(searchNormal.status, 200);
    assert.equal(searchNormal.data.users.length, 1);
    assert.equal(searchNormal.data.users[0].username, 'normal_u');

    // Register a device session for otherUser, then inspect & revoke sessions
    await apiJson(ctx.baseUrl, '/api/auth/devices', {
      method: 'POST',
      token: otherUser.idToken,
      body: { deviceLabel: 'Admin Test Device', platform: 'web' },
    });
    const detail = await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}`, { token: admin.idToken });
    assert.equal(detail.status, 200);
    assert.equal(detail.data.devices.length, 1);
    assert.equal(detail.data.chatmailHistory[0].chatmail, 'other_u@chatx');

    const revoke = await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}/revoke-sessions`, {
      method: 'POST',
      token: admin.idToken,
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.data.revoked, true);

    const detailAfterRevoke = await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}`, { token: admin.idToken });
    assert.equal(detailAfterRevoke.data.devices[0].is_active, 0);

    // Edit user profile & promote -> demote -> verify self-demotion guard
    const updated = await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}`, {
      method: 'PATCH',
      token: admin.idToken,
      body: { displayName: 'Updated Bob', bio: 'Moderated bio', role: 'admin' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.user.displayName, 'Updated Bob');
    assert.equal(updated.data.user.bio, 'Moderated bio');
    assert.equal(updated.data.user.role, 'admin');

    const selfDemote = await apiJson(ctx.baseUrl, `/api/admin/users/${admin.user.id}`, {
      method: 'PATCH',
      token: admin.idToken,
      body: { role: 'user' },
    });
    assert.equal(selfDemote.status, 400);
    assert.equal(selfDemote.data.error.code, 'CANNOT_DEMOTE_SELF');

    // Demote back to user and delete account
    await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}`, {
      method: 'PATCH',
      token: admin.idToken,
      body: { role: 'user' },
    });

    const delRes = await apiJson(ctx.baseUrl, `/api/admin/users/${otherUser.user.id}`, {
      method: 'DELETE',
      token: admin.idToken,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);

    const deletedCall = await apiJson(ctx.baseUrl, '/api/conversations', { token: otherUser.idToken });
    assert.equal(deletedCall.status, 403);
    assert.equal(deletedCall.data.error.code, 'ACCOUNT_DELETED');

    const deletedFilter = await apiJson(ctx.baseUrl, '/api/admin/users?status=deleted', { token: admin.idToken });
    assert.equal(deletedFilter.data.users.length, 1);
    assert.equal(deletedFilter.data.users[0].id, otherUser.user.id);

    const auditLogs = await apiJson(ctx.baseUrl, '/api/admin/audit-logs?limit=20', { token: admin.idToken });
    assert.equal(auditLogs.status, 200);
    assert.ok(auditLogs.data.logs.some((l) => l.action === 'delete_user' && l.target_id === otherUser.user.id));
    assert.ok(auditLogs.data.logs.some((l) => l.action === 'revoke_sessions' && l.target_id === otherUser.user.id));
  });

  it('enforces sliding-window API rate limiting', async () => {
    let hit429 = false;
    for (let i = 0; i < 45; i++) {
      const res = await apiJson(ctx.baseUrl, '/api/identity/check-username?username=rahul_check');
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true);
  });
});
