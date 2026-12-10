import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { apiJson, registerVerifiedUser, startTestApp } from './test-harness.mjs';

describe('Authentication & ChatMail Identity', () => {
  let ctx;

  before(async () => {
    ctx = await startTestApp();
  });

  after(async () => {
    await ctx.cleanup();
  });

  it('enforces email verification gate before normal app access and supports login/reset/logout/delete', async () => {
    const signup = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:signUp', {
      method: 'POST',
      body: { email: 'unverified@example.com', password: 'Password123' },
    });
    assert.equal(signup.status, 200);

    // Registration creates identity, yet normal endpoints MUST reject unverified email
    const reg = await apiJson(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      token: signup.data.idToken,
      body: { username: 'unveruser', displayName: 'Unverified User' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.emailVerified, false);

    const blockedChats = await apiJson(ctx.baseUrl, '/api/conversations', {
      token: signup.data.idToken,
    });
    assert.equal(blockedChats.status, 403);
    assert.equal(blockedChats.data.error.code, 'EMAIL_NOT_VERIFIED');

    // Verify email
    const verified = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:confirmEmailVerification', {
      method: 'POST',
      body: { oobCode: signup.data.devVerificationCode },
    });
    assert.equal(verified.status, 200);

    const allowedChats = await apiJson(ctx.baseUrl, '/api/conversations', {
      token: verified.data.idToken,
    });
    assert.equal(allowedChats.status, 200);

    // Password reset flow
    const sendReset = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:sendOobCode', {
      method: 'POST',
      body: { requestType: 'PASSWORD_RESET', email: 'unverified@example.com' },
    });
    assert.ok(sendReset.data.devResetCode);

    const resetDone = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:resetPassword', {
      method: 'POST',
      body: { oobCode: sendReset.data.devResetCode, newPassword: 'NewPassword99' },
    });
    assert.equal(resetDone.status, 200);

    // Old password fails, new password succeeds
    const badLogin = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:signInWithPassword', {
      method: 'POST',
      body: { email: 'unverified@example.com', password: 'Password123' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:signInWithPassword', {
      method: 'POST',
      body: { email: 'unverified@example.com', password: 'NewPassword99' },
    });
    assert.equal(goodLogin.status, 200);

    // Expired token rejected, refresh token renews session
    const expiredLogin = await apiJson(ctx.baseUrl, '/_dev_auth/accounts:signInWithPassword', {
      method: 'POST',
      body: { email: 'unverified@example.com', password: 'NewPassword99', ttlSeconds: -10 },
    });
    const expCheck = await apiJson(ctx.baseUrl, '/api/profile/me', {
      token: expiredLogin.data.idToken,
    });
    assert.equal(expCheck.status, 401);
    assert.equal(expCheck.data.error.code, 'TOKEN_EXPIRED');

    const refreshed = await apiJson(ctx.baseUrl, '/_dev_auth/token', {
      method: 'POST',
      body: { refreshToken: expiredLogin.data.refreshToken },
    });
    assert.equal(refreshed.status, 200);
    const okAfterRefresh = await apiJson(ctx.baseUrl, '/api/profile/me', {
      token: refreshed.data.idToken,
    });
    assert.equal(okAfterRefresh.status, 200);

    // Logout & Delete account (keeps ChatMail permanently reserved!)
    const logoutRes = await apiJson(ctx.baseUrl, '/api/auth/logout', {
      method: 'POST',
      token: refreshed.data.idToken,
      body: {},
    });
    assert.equal(logoutRes.status, 200);

    const delRes = await apiJson(ctx.baseUrl, '/api/auth/account', {
      method: 'DELETE',
      token: refreshed.data.idToken,
    });
    assert.equal(delRes.status, 200);

    // Deleted user's old ChatMail must remain unavailable to anyone else
    const availAfterDel = await apiJson(ctx.baseUrl, '/api/identity/check-username?username=unveruser');
    assert.equal(availAfterDel.data.available, false);
  });

  it('prevents duplicate usernames during simultaneous concurrent registrations', async () => {
    const signups = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        apiJson(ctx.baseUrl, '/_dev_auth/accounts:signUp', {
          method: 'POST',
          body: { email: `race${i}@example.com`, password: 'Password123' },
        }),
      ),
    );

    const results = await Promise.all(
      signups.map((s, i) =>
        apiJson(ctx.baseUrl, '/api/auth/register', {
          method: 'POST',
          token: s.data.idToken,
          body: { username: 'rahul_race', displayName: `Racer ${i}` },
        }),
      ),
    );

    const createdCount = results.filter((r) => r.status === 201).length;
    const conflictCount = results.filter((r) => r.status === 409).length;
    assert.equal(createdCount, 1);
    assert.equal(conflictCount, 7);
  });

  it('validates reserved words, updates ChatMail on username change, reserves old ChatMail, preserves chats and QR', async () => {
    const reservedCheck = await apiJson(ctx.baseUrl, '/api/identity/check-username?username=admin');
    assert.equal(reservedCheck.status, 400);
    assert.equal(reservedCheck.data.error.code, 'RESERVED_USERNAME');

    const rahul = await registerVerifiedUser(ctx.baseUrl, {
      email: 'rahul@example.com',
      username: 'rahul',
      displayName: 'Rahul',
    });
    const priya = await registerVerifiedUser(ctx.baseUrl, {
      email: 'priya@example.com',
      username: 'priya',
      displayName: 'Priya',
    });
    assert.equal(rahul.user.chatmail, 'rahul@chatx');
    const originalId = rahul.user.id;
    const originalQrToken = rahul.user.qrToken;

    // Create a chat between Rahul and Priya BEFORE username change
    const convRes = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: rahul.idToken,
      body: { targetUserId: priya.user.id },
    });
    const convId = convRes.data.conversation.id;
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: rahul.idToken,
      body: { type: 'text', body: 'Before username change' },
    });

    // Rahul changes username -> rahul_dev -> rahul_dev@chatx
    const patchRes = await apiJson(ctx.baseUrl, '/api/profile/me', {
      method: 'PATCH',
      token: rahul.idToken,
      body: { username: 'rahul_dev', bio: 'Building ChatX' },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.profile.id, originalId);
    assert.equal(patchRes.data.profile.chatmail, 'rahul_dev@chatx');
    assert.equal(patchRes.data.profile.qrToken, originalQrToken);

    // Priya tries to steal old username "rahul" -> MUST FAIL!
    const hijackRes = await apiJson(ctx.baseUrl, '/api/profile/me', {
      method: 'PATCH',
      token: priya.idToken,
      body: { username: 'rahul' },
    });
    assert.equal(hijackRes.status, 409);

    // Existing conversation still works with updated ChatMail and preserved ID
    const msgsAfter = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      token: priya.idToken,
    });
    assert.equal(msgsAfter.status, 200);
    assert.equal(msgsAfter.data.messages.length, 1);
    assert.equal(msgsAfter.data.messages[0].senderChatmail, 'rahul_dev@chatx');

    // QR stability: resolving original QR token resolves to Rahul's updated profile
    const qrRes = await apiJson(
      ctx.baseUrl,
      `/api/users/qr-resolve?code=${encodeURIComponent(`https://chatx.app/#/u/${originalQrToken}`)}`,
      { token: priya.idToken },
    );
    assert.equal(qrRes.status, 200);
    assert.equal(qrRes.data.user.id, originalId);
    assert.equal(qrRes.data.user.chatmail, 'rahul_dev@chatx');
  });
});
