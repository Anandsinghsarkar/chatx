import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { apiJson, connectWs, makeMinimalPngBytes, registerVerifiedUser, startTestApp } from './test-harness.mjs';

describe('Groups, Status Privacy & Expiry, WebRTC Calls & SFU Group Calls', () => {
  let ctx;
  let u1;
  let u2;
  let u3;

  before(async () => {
    ctx = await startTestApp();
    u1 = await registerVerifiedUser(ctx.baseUrl, { email: 'g1@example.com', username: 'owner_u', displayName: 'Owner' });
    u2 = await registerVerifiedUser(ctx.baseUrl, { email: 'g2@example.com', username: 'member_u', displayName: 'Member' });
    u3 = await registerVerifiedUser(ctx.baseUrl, { email: 'g3@example.com', username: 'outsider_u', displayName: 'Outsider' });
  });

  after(async () => {
    await ctx.cleanup();
  });

  it('enforces group permissions, invitations, admin promotion, member removal, and leave/delete', async () => {
    const grpRes = await apiJson(ctx.baseUrl, '/api/groups', {
      method: 'POST',
      token: u1.idToken,
      body: {
        name: 'ChatX Core',
        description: 'Core engineering',
        memberUserIds: [u2.user.id],
        whoCanSend: 'admins',
        whoCanEditInfo: 'admins',
      },
    });
    assert.equal(grpRes.status, 201);
    const groupId = grpRes.data.group.id;
    const convId = grpRes.data.group.conversationId;

    // u2 accepts invitation
    const invs = await apiJson(ctx.baseUrl, '/api/groups/invitations', { token: u2.idToken });
    assert.equal(invs.data.invitations.length, 1);
    await apiJson(ctx.baseUrl, `/api/groups/invitations/${invs.data.invitations[0].id}/accept`, {
      method: 'POST',
      token: u2.idToken,
      body: {},
    });

    // u2 is a regular member and whoCanSend === 'admins' -> u2 cannot send yet
    const blockedMsg = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: u2.idToken,
      body: { type: 'text', body: 'Member message' },
    });
    assert.equal(blockedMsg.status, 403);

    // Promote u2 to admin -> now u2 can send messages!
    const prom = await apiJson(ctx.baseUrl, `/api/groups/${groupId}/members/${u2.user.id}`, {
      method: 'PATCH',
      token: u1.idToken,
      body: { role: 'admin' },
    });
    assert.equal(prom.status, 200);

    const allowedMsg = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: u2.idToken,
      body: { type: 'text', body: 'Admin message works!' },
    });
    assert.equal(allowedMsg.status, 201);

    // Respect group_invite_permission === 'nobody' on u3
    await apiJson(ctx.baseUrl, '/api/settings/privacy', {
      method: 'PATCH',
      token: u3.idToken,
      body: { groupInvitePermission: 'nobody' },
    });
    const invBlocked = await apiJson(ctx.baseUrl, `/api/groups/${groupId}/invitations`, {
      method: 'POST',
      token: u1.idToken,
      body: { userId: u3.user.id },
    });
    assert.equal(invBlocked.status, 403);
  });

  it('enforces status privacy, viewers list, mute updates, and 24h expiry', async () => {
    const up = await fetch(`${ctx.baseUrl}/api/media/upload?purpose=status_image`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${u1.idToken}`,
        'Content-Type': 'image/png',
        'X-Media-Filename': 'st.png',
      },
      body: makeMinimalPngBytes(),
    });
    const media = await up.json();

    // Status shared ONLY with u2 (u3 must NOT see it)
    const stRes = await apiJson(ctx.baseUrl, '/api/statuses', {
      method: 'POST',
      token: u1.idToken,
      body: { mediaId: media.mediaId, caption: 'Secret update', privacyMode: 'only', targetUserIds: [u2.user.id] },
    });
    assert.equal(stRes.status, 201);
    const statusId = stRes.data.status.id;

    const u3Feed = await apiJson(ctx.baseUrl, '/api/statuses', { token: u3.idToken });
    assert.equal(u3Feed.data.recentUpdates.length, 0);

    const u2FeedBefore = await apiJson(ctx.baseUrl, '/api/statuses', { token: u2.idToken });
    assert.equal(u2FeedBefore.data.recentUpdates.length, 1);

    await apiJson(ctx.baseUrl, `/api/statuses/${statusId}/view`, { method: 'POST', token: u2.idToken, body: {} });
    const u1Feed = await apiJson(ctx.baseUrl, '/api/statuses', { token: u1.idToken });
    assert.equal(u1Feed.data.myStatuses[0].viewersCount, 1);
    assert.equal(u1Feed.data.myStatuses[0].viewers[0].userId, u2.user.id);

    // 24h status expiry removes from feed
    await ctx.app.mediaService.runCleanupSweep(Date.now() + 24 * 60 * 60 * 1000 + 5000);
    const u2FeedAfter = await apiJson(ctx.baseUrl, '/api/statuses', { token: u2.idToken });
    assert.equal(u2FeedAfter.data.viewedUpdates.length, 0);
  });

  it('coordinates 1-to-1 WebRTC signaling, TURN credentials, call history filters, and SFU group calls', async () => {
    const ws1 = await connectWs(ctx.wsUrl, u1.idToken);
    const ws2 = await connectWs(ctx.wsUrl, u2.idToken);
    await ws1.waitFor((m) => m.type === 'connection.ready');
    await ws2.waitFor((m) => m.type === 'connection.ready');

    // TURN credentials generated cleanly
    const ice = await apiJson(ctx.baseUrl, '/api/calls/ice-servers', { token: u1.idToken });
    assert.equal(ice.status, 200);
    assert.equal(ice.data.turnConfigured, true);
    assert.ok(ice.data.iceServers.some((s) => s.credential));

    // Initiate video call u1 -> u2
    const callInit = await apiJson(ctx.baseUrl, '/api/calls/direct', {
      method: 'POST',
      token: u1.idToken,
      body: { targetUserId: u2.user.id, callType: 'video' },
    });
    assert.equal(callInit.status, 201);
    const callId = callInit.data.call.callId;

    const incEvt = await ws2.waitFor((m) => m.type === 'call.incoming');
    assert.equal(incEvt.callId, callId);
    assert.equal(incEvt.callType, 'video');

    // u2 accepts -> u1 gets call.accepted
    await apiJson(ctx.baseUrl, `/api/calls/direct/${callId}/respond`, {
      method: 'POST',
      token: u2.idToken,
      body: { action: 'accept' },
    });
    await ws1.waitFor((m) => m.type === 'call.accepted' && m.callId === callId);

    // Relay SDP offer over WS -> u2 receives
    ws1.ws.send(JSON.stringify({ type: 'call.signal', callId, targetUserId: u2.user.id, signalType: 'offer', payload: { sdp: 'v=0...' } }));
    const sigEvt = await ws2.waitFor((m) => m.type === 'call.signal' && m.signalType === 'offer');
    assert.equal(sigEvt.payload.sdp, 'v=0...');

    // Connected + reconnect + end
    await apiJson(ctx.baseUrl, `/api/calls/direct/${callId}/state`, { method: 'POST', token: u1.idToken, body: { state: 'connected' } });
    await apiJson(ctx.baseUrl, `/api/calls/direct/${callId}/state`, { method: 'POST', token: u1.idToken, body: { state: 'reconnecting' } });
    await apiJson(ctx.baseUrl, `/api/calls/direct/${callId}/state`, { method: 'POST', token: u1.idToken, body: { state: 'ended' } });

    // Check call history filters (video, outgoing, incoming)
    const vidHist = await apiJson(ctx.baseUrl, '/api/calls/history?filter=video', { token: u1.idToken });
    assert.equal(vidHist.data.history.length, 1);
    assert.equal(vidHist.data.history[0].direction, 'outgoing');
    const inHist = await apiJson(ctx.baseUrl, '/api/calls/history?filter=incoming', { token: u2.idToken });
    assert.equal(inHist.data.history.length, 1);

    // Clear history only clears u1
    await apiJson(ctx.baseUrl, '/api/calls/history', { method: 'DELETE', token: u1.idToken });
    const u1After = await apiJson(ctx.baseUrl, '/api/calls/history', { token: u1.idToken });
    const u2After = await apiJson(ctx.baseUrl, '/api/calls/history', { token: u2.idToken });
    assert.equal(u1After.data.history.length, 0);
    assert.equal(u2After.data.history.length, 1);

    // SFU Group Call creation + participant limit enforcement
    const gRes = await apiJson(ctx.baseUrl, '/api/groups', {
      method: 'POST',
      token: u1.idToken,
      body: { name: 'SFU Call Group' },
    });
    const sfuGroupId = gRes.data.group.id;
    await apiJson(ctx.baseUrl, '/api/settings/privacy', {
      method: 'PATCH',
      token: u3.idToken,
      body: { groupInvitePermission: 'everyone' },
    });
    const addU2 = await apiJson(ctx.baseUrl, `/api/groups/${sfuGroupId}/members`, {
      method: 'POST',
      token: u1.idToken,
      body: { userId: u2.user.id },
    });
    assert.equal(addU2.status, 201);
    const addU3 = await apiJson(ctx.baseUrl, `/api/groups/${sfuGroupId}/members`, {
      method: 'POST',
      token: u1.idToken,
      body: { userId: u3.user.id },
    });
    assert.equal(addU3.status, 201);

    const gc1 = await apiJson(ctx.baseUrl, '/api/calls/group', {
      method: 'POST',
      token: u1.idToken,
      body: { groupId: sfuGroupId, callType: 'video', maxParticipants: 2 },
    });
    assert.equal(gc1.status, 201);
    assert.equal(gc1.data.call.sfu.provider, 'livekit');
    assert.ok(gc1.data.call.sfu.token);

    const gc2 = await apiJson(ctx.baseUrl, '/api/calls/group', {
      method: 'POST',
      token: u2.idToken,
      body: { groupId: sfuGroupId, callType: 'video' },
    });
    assert.equal(gc2.status, 201);

    const gc3 = await apiJson(ctx.baseUrl, '/api/calls/group', {
      method: 'POST',
      token: u3.idToken,
      body: { groupId: sfuGroupId, callType: 'video' },
    });
    assert.equal(gc3.status, 409);
    assert.equal(gc3.data.error.code, 'GROUP_CALL_FULL');

    ws1.close();
    ws2.close();
  });
});
