import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  apiJson,
  makeMinimalJpegBytes,
  makeMinimalPngBytes,
  makeMinimalWebpBytes,
  registerVerifiedUser,
  startTestApp,
} from './test-harness.mjs';
import { D1MediaStorageProvider } from '../backend/core/storage/d1.js';
import { createStorageProvider } from '../backend/core/storage/provider.js';

describe('Media Validation, Signed Private Access, 24h Expiry & Retry Cleanup', () => {
  let ctx;
  let u1;
  let u2;
  let convId;

  before(async () => {
    ctx = await startTestApp();
    u1 = await registerVerifiedUser(ctx.baseUrl, { email: 'm1@example.com', username: 'mediaone', displayName: 'Media One' });
    u2 = await registerVerifiedUser(ctx.baseUrl, { email: 'm2@example.com', username: 'mediatwo', displayName: 'Media Two' });
    const conv = await apiJson(ctx.baseUrl, '/api/conversations/direct', {
      method: 'POST',
      token: u1.idToken,
      body: { targetUserId: u2.user.id },
    });
    convId = conv.data.conversation.id;
  });

  after(async () => {
    await ctx.cleanup();
  });

  async function uploadRaw(token, bytes, mime, filename, purpose = 'chat_image') {
    const res = await fetch(
      `${ctx.baseUrl}/api/media/upload?purpose=${encodeURIComponent(purpose)}&conversationId=${encodeURIComponent(convId)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mime,
          'X-Media-Filename': filename,
        },
        body: bytes,
      },
    );
    return { status: res.status, data: await res.json() };
  }

  it('accepts valid JPEG, PNG, WEBP and serves via short-lived signed URL', async () => {
    for (const [bytes, mime, name] of [
      [makeMinimalJpegBytes(), 'image/jpeg', 'pic.jpg'],
      [makeMinimalPngBytes(), 'image/png', 'pic.png'],
      [makeMinimalWebpBytes(), 'image/webp', 'pic.webp'],
    ]) {
      const up = await uploadRaw(u1.idToken, bytes, mime, name);
      assert.equal(up.status, 201);
      assert.equal(up.data.mimeType, mime);
      assert.ok(up.data.downloadUrl.includes('sig='));

      // Download works with signed URL
      const dl = await fetch(`${ctx.baseUrl}${up.data.downloadUrl}`);
      assert.equal(dl.status, 200);
      const recvBytes = new Uint8Array(await dl.arrayBuffer());
      assert.deepEqual(recvBytes, bytes);
    }
  });

  it('rejects oversized (>5MB), PDF, ZIP, MP4, audio, and spoofed files', async () => {
    // > 5 MB
    const big = new Uint8Array(5 * 1024 * 1024 + 10);
    big.set(makeMinimalPngBytes(), 0);
    const bigRes = await uploadRaw(u1.idToken, big, 'image/png', 'huge.png');
    assert.equal(bigRes.status, 413);

    // PDF disguised as .png
    const pdfBytes = new TextEncoder().encode('%PDF-1.7 fake image');
    const pdfRes = await uploadRaw(u1.idToken, pdfBytes, 'image/png', 'doc.png');
    assert.equal(pdfRes.status, 415);

    // ZIP
    const zipBytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const zipRes = await uploadRaw(u1.idToken, zipBytes, 'application/zip', 'archive.zip');
    assert.equal(zipRes.status, 415);

    // Audio MP3
    const mp3Bytes = Uint8Array.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
    const mp3Res = await uploadRaw(u1.idToken, mp3Bytes, 'audio/mpeg', 'voice.mp3');
    assert.equal(mp3Res.status, 415);

    // MP4 video
    const mp4Bytes = Uint8Array.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    const mp4Res = await uploadRaw(u1.idToken, mp4Bytes, 'video/mp4', 'clip.mp4');
    assert.equal(mp4Res.status, 415);
  });

  it('deletes cloud objects after 24h expiry, retains message metadata, retries failed deletions, and cleans incomplete uploads', async () => {
    const up = await uploadRaw(u1.idToken, makeMinimalPngBytes(), 'image/png', 'ephemeral.png');
    assert.equal(up.status, 201);
    const mediaId = up.data.mediaId;

    // Attach to a chat message
    await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: u1.idToken,
      body: { type: 'image', body: 'Check this out', mediaId },
    });

    // Simulate failed storage delete specifically for ephemeral.png on first attempt -> job enters retry_scheduled
    const origDelete = ctx.app.mediaService.storage.deleteObject.bind(ctx.app.mediaService.storage);
    let failedOnceForTarget = false;
    ctx.app.mediaService.storage.deleteObject = async (key) => {
      if (key.includes(mediaId) && !failedOnceForTarget) {
        failedOnceForTarget = true;
        throw new Error('Simulated Hugging Face transient 503');
      }
      return origDelete(key);
    };

    const future24h = Date.now() + 24 * 60 * 60 * 1000 + 5000;
    const sweep1 = await ctx.app.mediaService.runCleanupSweep(future24h);
    assert.ok(sweep1.retried >= 1);

    const jobAfterFail = await ctx.app.db.queryOne('SELECT status, attempts, last_error FROM media_expiry_jobs WHERE media_id = ?', [mediaId]);
    assert.equal(jobAfterFail.status, 'retry_scheduled');
    assert.equal(jobAfterFail.attempts, 1);
    assert.ok(jobAfterFail.last_error.includes('Simulated'));

    // Run retry sweep past exponential backoff -> succeeds!
    const sweep2 = await ctx.app.mediaService.runCleanupSweep(future24h + 10 * 60 * 1000);
    assert.equal(sweep2.deletedExpired, 1);

    // Download now returns 410 MEDIA_EXPIRED
    const expiredDl = await fetch(`${ctx.baseUrl}${up.data.downloadUrl}`);
    assert.equal(expiredDl.status, 410);

    // Message metadata still preserved with expired: true
    const msgs = await apiJson(ctx.baseUrl, `/api/conversations/${convId}/messages`, { token: u2.idToken });
    const imgMsg = msgs.data.messages.find((m) => m.type === 'image');
    assert.equal(imgMsg.media.filename, 'ephemeral.png');
    assert.equal(imgMsg.media.expired, true);
    assert.equal(imgMsg.media.downloadUrl, null);

    // Incomplete upload older than 15 minutes gets swept
    await ctx.app.db.execute(
      `INSERT INTO media_objects (id, uploader_id, purpose, storage_backend, object_key, original_filename, mime_type, size_bytes, sha256, upload_status, created_at)
       VALUES ('stale-1', ?, 'chat_image', 'local', 'media/chat_image/stale-1.png', 'stale.png', 'image/png', 100, 'abc', 'uploading', ?)`,
      [u1.user.id, Date.now() - 20 * 60 * 1000],
    );
    const sweep3 = await ctx.app.mediaService.runCleanupSweep(Date.now());
    assert.equal(sweep3.cleanedIncomplete, 1);
    const staleRow = await ctx.app.db.queryOne('SELECT upload_status FROM media_objects WHERE id = ?', ['stale-1']);
    assert.equal(staleRow.upload_status, 'deleted');
  });

  it('stores, streams, and deletes chunked media via D1 fallback when HF_TOKEN is absent', async () => {
    const d1Provider = createStorageProvider(
      { storageMode: 'huggingface', hfToken: '', hfRepoId: 'hack3rbaba/Chatx' },
      { d1Db: ctx.app.db },
    );
    assert.equal(d1Provider instanceof D1MediaStorageProvider, true);
    assert.equal(d1Provider.configured, true);

    const bigPayload = new Uint8Array(600 * 1024); // spans > 1 chunk (512KB chunk size)
    bigPayload[0] = 0x89;
    bigPayload[1] = 0x50;
    bigPayload[bigPayload.length - 1] = 0x42;

    const put = await d1Provider.putObject('media/chat_image/test-chunked.png', bigPayload, 'image/png');
    assert.equal(put.backend, 'd1');

    const streamRes = await d1Provider.getObjectStream('media/chat_image/test-chunked.png');
    assert.ok(streamRes);
    assert.equal(streamRes.contentLength, String(bigPayload.byteLength));
    const readBytes = new Uint8Array(await new Response(streamRes.body).arrayBuffer());
    assert.deepEqual(readBytes, bigPayload);

    await d1Provider.deleteObject('media/chat_image/test-chunked.png');
    const afterDelete = await d1Provider.getObjectStream('media/chat_image/test-chunked.png');
    assert.equal(afterDelete, null);
  });
});
