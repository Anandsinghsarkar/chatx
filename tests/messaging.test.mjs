import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { apiJson, connectWs, registerVerifiedUser, startTestApp } from './test-harness.mjs';

describe('Realtime Messaging, Receipts, Typing, Block, Clear & Export', () => {
  let ctx;
  let alice;
  let bob;

  before(async () => {
    ctx = await startTestApp();
    alice = await registerVerifiedUser(ctx.baseUrl, {
      email: 'alice@example.com',
      username: 'alice',
      displayName: 'Alice',
    });
    bob = await registerVerifiedUser(ctx.baseUrl, {
      email: 'bob@example.com',
      username: 'bob',
      displayName: 'Bob',
    });
  });

  after(async () => {
    await ctx.cleanup();
  });

  it('delivers messages in realtime over WebSocket with typing, receipts, reply, edit, react, star, pin, forward, delete', async () => {
    const convRes = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: alice.idToken,
      body: { targetUserId: bob.user.id },
    });
    const convId = convRes.data.conversation.id;

    const wsAlice = await connectWs(ctx.wsUrl, alice.idToken);
    const wsBob = await connectWs(ctx.wsUrl, bob.idToken);

    // Wait for both ready
    await wsAlice.waitFor((m) => m.type === 'connection.ready');
    await wsBob.waitFor((m) => m.type === 'connection.ready');

    // Typing indicator
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/typing`, {
      method: 'POST',
      token: alice.idToken,
      body: { isTyping: true },
    });
    const typingEvt = await wsBob.waitFor((m) => m.type === 'typing.updated');
    assert.equal(typingEvt.isTyping, true);
    assert.equal(typingEvt.userId, alice.user.id);

    // Send message -> realtime delivery to Bob
    const send1 = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: alice.idToken,
      body: { type: 'text', body: 'Hello Bob from ChatX!' },
    });
    assert.equal(send1.status, 201);
    const msgId1 = send1.data.message.id;

    const recvEvt = await wsBob.waitFor((m) => m.type === 'message.created' && m.message.id === msgId1);
    assert.equal(recvEvt.message.body, 'Hello Bob from ChatX!');

    // Bob marks read -> Alice gets read receipt
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/read`, {
      method: 'POST',
      token: bob.idToken,
      body: {},
    });
    const readEvt = await wsAlice.waitFor((m) => m.type === 'receipt.updated' && m.status === 'read');
    assert.ok(readEvt.messageIds.includes(msgId1));

    // Reply, Edit, React, Star, Pin
    const replyRes = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: bob.idToken,
      body: { type: 'text', body: 'Reply back!', replyToMessageId: msgId1 },
    });
    assert.equal(replyRes.data.message.replyTo.id, msgId1);

    const editRes = await apiJson(ctx.baseUrl, `/api/messages/${msgId1}`, {
      method: 'PATCH',
      token: alice.idToken,
      body: { body: 'Hello Bob (edited)' },
    });
    assert.equal(editRes.status, 200);

    await apiJson(ctx.baseUrl, `/api/messages/${msgId1}/react`, {
      method: 'POST',
      token: bob.idToken,
      body: { emoji: '👍' },
    });
    await apiJson(ctx.baseUrl, `/api/messages/${msgId1}/star`, {
      method: 'POST',
      token: alice.idToken,
      body: { starred: true },
    });
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages/${msgId1}/pin`, {
      method: 'POST',
      token: alice.idToken,
      body: { pinned: true },
    });

    const listCheck = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      token: alice.idToken,
    });
    assert.equal(listCheck.data.pinnedMessages.length, 1);
    const hydrated1 = listCheck.data.messages.find((m) => m.id === msgId1);
    assert.equal(hydrated1.body, 'Hello Bob (edited)');
    assert.equal(hydrated1.isStarred, true);
    assert.equal(hydrated1.isPinned, true);
    assert.equal(hydrated1.reactions[0].emoji, '👍');

    // Forward message to a second chat (with Charlie)
    const charlie = await registerVerifiedUser(ctx.baseUrl, {
      email: 'charlie@example.com',
      username: 'charlie',
      displayName: 'Charlie',
    });
    const conv2 = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: alice.idToken,
      body: { targetUserId: charlie.user.id },
    });
    const fwd = await apiJson(ctx.baseUrl, `/api/messages/${msgId1}/forward`, {
      method: 'POST',
      token: alice.idToken,
      body: { targetConversationIds: [conv2.data.conversation.id] },
    });
    assert.equal(fwd.status, 200);
    assert.equal(fwd.data.messages[0].forwarded, true);

    // Delete for me vs Delete for everyone
    const delMe = await apiJson(ctx.baseUrl, `/api/messages/${replyRes.data.message.id}?mode=me`, {
      method: 'DELETE',
      token: alice.idToken,
    });
    assert.equal(delMe.status, 200);

    const aliceMsgs = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: alice.idToken });
    const bobMsgs = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: bob.idToken });
    assert.equal(aliceMsgs.data.messages.length, 1);
    assert.equal(bobMsgs.data.messages.length, 2);

    await apiJson(ctx.baseUrl, `/api/messages/${msgId1}?mode=everyone`, {
      method: 'DELETE',
      token: alice.idToken,
    });
    const bobAfterDelAll = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: bob.idToken });
    assert.equal(bobAfterDelAll.data.messages.find((m) => m.id === msgId1).deletedForEveryone, true);

    wsAlice.close();
    wsBob.close();
  });

  it('enforces Clear Chat (current user only), TXT Export (no credentials), and Block/Unblock', async () => {
    const convRes = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: alice.idToken,
      body: { targetUserId: bob.user.id },
    });
    const convId = convRes.data.conversation.id;

    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: alice.idToken,
      body: { type: 'text', body: 'Persist for Bob only' },
    });

    // Export chat TXT
    const exp = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/export`, { token: alice.idToken });
    assert.equal(exp.status, 200);
    assert.ok(exp.data.includes('Persist for Bob only'));
    assert.ok(exp.data.includes('alice@chatx'));
    assert.ok(!exp.data.includes('alice@example.com'));

    // Alice clears chat -> Bob still sees the message!
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/clear`, { method: 'POST', token: alice.idToken, body: {} });
    const aliceView = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: alice.idToken });
    const bobView = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: bob.idToken });
    assert.equal(aliceView.data.messages.length, 0);
    assert.ok(bobView.data.messages.some((m) => m.body === 'Persist for Bob only'));

    // Bob blocks Alice -> Alice cannot send message or call
    await apiJson(ctx.baseUrl, `/api/users/${alice.user.id}/block`, { method: 'POST', token: bob.idToken, body: {} });
    const blockedSend = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: alice.idToken,
      body: { type: 'text', body: 'Blocked attempt' },
    });
    assert.equal(blockedSend.status, 403);
    assert.equal(blockedSend.data.error.code, 'USER_BLOCKED');

    // Unblock via Privacy Settings endpoint restores messaging
    await apiJson(ctx.baseUrl, `/api/users/${alice.user.id}/block`, { method: 'DELETE', token: bob.idToken });
    const unblockedSend = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: alice.idToken,
      body: { type: 'text', body: 'Allowed again' },
    });
    assert.equal(unblockedSend.status, 201);
  });
});
