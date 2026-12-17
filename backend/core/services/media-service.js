import { randomId, sha256Hex, signHmacSha256Hex, verifyHmacSha256Hex } from '../crypto.js';
import { AppError } from '../errors.js';
import { MEDIA_EXPIRY_MS, validateImageBinary } from '../validators.js';

/**
 * Handles secure authenticated image upload, MIME/magic-byte verification,
 * short-lived HMAC-signed private download URLs, 24-hour expiry scheduling,
 * retryable cleanup jobs, and incomplete upload sweeping.
 */
export class MediaService {
  constructor({ db, storage, fallbackStorage = null, config }) {
    this.db = db;
    this.storage = storage;
    this.fallbackStorage = fallbackStorage;
    this.config = config;
  }

  _storageForBackend(backendName) {
    if (backendName && this.fallbackStorage && backendName === this.fallbackStorage.name) {
      return this.fallbackStorage;
    }
    return this.storage;
  }

  _signingSecret() {
    const s = this.config.mediaSigningSecret;
    if (!s) {
      if (this.config.authMode === 'dev-emulator') {
        return 'chatx-local-dev-signing-secret-do-not-use-in-prod';
      }
      throw new AppError(503, 'MEDIA_SIGNING_NOT_CONFIGURED', 'MEDIA_SIGNING_SECRET is not configured.');
    }
    return s;
  }

  async uploadImage(uploaderId, { bytes, declaredMime, filename, purpose = 'chat_image', conversationId = null }) {
    const allowedPurposes = new Set(['chat_image', 'status_image', 'avatar', 'group_avatar']);
    if (!allowedPurposes.has(purpose)) {
      throw new AppError(400, 'INVALID_MEDIA_PURPOSE', 'Invalid media upload purpose.');
    }

    if (purpose === 'chat_image') {
      if (!conversationId) {
        throw new AppError(400, 'CONVERSATION_REQUIRED', 'conversationId is required for chat images.');
      }
      const member = await this.db.queryOne(
        'SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
        [conversationId, uploaderId],
      );
      if (!member) {
        throw new AppError(403, 'NOT_CONVERSATION_MEMBER', 'You are not a member of this conversation.');
      }
    }

    const validated = validateImageBinary(bytes, declaredMime, filename);
    const sha256 = await sha256Hex(bytes);
    const mediaId = randomId();
    const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
    const ext = extMap[validated.mimeType] || 'bin';
    const now = Date.now();
    const objectKey = `media/${purpose}/${mediaId}.${ext}`;
    const isEphemeral = purpose === 'chat_image' || purpose === 'status_image';
    const expiresAt = isEphemeral ? now + MEDIA_EXPIRY_MS : null;

    // Step 1: Insert uploading record BEFORE cloud upload so stale/failed uploads are trackable & sweepable
    await this.db.execute(
      `INSERT INTO media_objects (
         id, uploader_id, purpose, conversation_id, storage_backend, object_key,
         original_filename, mime_type, size_bytes, width, height, sha256,
         upload_status, expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?)`,
      [
        mediaId,
        uploaderId,
        purpose,
        conversationId,
        this.storage.name,
        objectKey,
        validated.filename,
        validated.mimeType,
        validated.sizeBytes,
        validated.width,
        validated.height,
        sha256,
        expiresAt,
        now,
      ],
    );

    let actualBackend = this.storage.name;
    try {
      await this.storage.putObject(objectKey, bytes, validated.mimeType);
    } catch (err) {
      if (this.fallbackStorage && this.fallbackStorage.name !== this.storage.name) {
        try {
          await this.fallbackStorage.putObject(objectKey, bytes, validated.mimeType);
          actualBackend = this.fallbackStorage.name;
        } catch {
          await this.db.execute(
            `UPDATE media_objects SET upload_status = 'failed' WHERE id = ?`,
            [mediaId],
          );
          throw err;
        }
      } else {
        await this.db.execute(
          `UPDATE media_objects SET upload_status = 'failed' WHERE id = ?`,
          [mediaId],
        );
        throw err;
      }
    }

    // Step 2: Mark active and enqueue 24h expiry job when applicable
    const statements = [
      {
        sql: `UPDATE media_objects SET upload_status = 'active', storage_backend = ? WHERE id = ?`,
        params: [actualBackend, mediaId],
      },
    ];
    if (isEphemeral && expiresAt) {
      statements.push({
        sql: `INSERT INTO media_expiry_jobs (id, media_id, status, run_after, attempts, max_attempts, created_at, updated_at)
              VALUES (?, ?, 'pending', ?, 0, 5, ?, ?)`,
        params: [randomId(), mediaId, expiresAt, now, now],
      });
    }
    await this.db.atomicBatch(statements);

    const signedUrl = await this.buildSignedMediaUrl(mediaId, uploaderId);
    return {
      mediaId,
      purpose,
      filename: validated.filename,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      width: validated.width,
      height: validated.height,
      expiresAt,
      downloadUrl: signedUrl,
      createdAt: now,
    };
  }

  async scheduleImmediateDeletion(mediaId) {
    const now = Date.now();
    await this.db.execute(
      `INSERT INTO media_expiry_jobs (id, media_id, status, run_after, attempts, max_attempts, created_at, updated_at)
       VALUES (?, ?, 'pending', ?, 0, 5, ?, ?)
       ON CONFLICT(media_id) DO UPDATE SET status = 'pending', run_after = excluded.run_after, updated_at = excluded.updated_at`,
      [randomId(), mediaId, now, now, now],
    );
  }

  async buildSignedMediaUrl(mediaId, viewerUserId, ttlSec = 600) {
    const exp = Math.floor(Date.now() / 1000) + ttlSec;
    const payload = `${mediaId}:${viewerUserId}:${exp}`;
    const sig = await signHmacSha256Hex(this._signingSecret(), payload);
    return `/api/media/${encodeURIComponent(mediaId)}/download?uid=${encodeURIComponent(viewerUserId)}&exp=${exp}&sig=${sig}`;
  }

  async verifyMediaAuthorization(media, requesterUserId) {
    if (!media) {
      throw new AppError(404, 'MEDIA_NOT_FOUND', 'Media object not found.');
    }
    if (media.upload_status === 'expired' || (media.expires_at && Date.now() >= Number(media.expires_at))) {
      throw new AppError(410, 'MEDIA_EXPIRED', 'Image expired after 24 hours and was removed from cloud storage.');
    }
    if (media.upload_status !== 'active') {
      throw new AppError(410, 'MEDIA_UNAVAILABLE', 'This image is no longer available.');
    }

    if (media.uploader_id === requesterUserId) return true;

    if (media.purpose === 'avatar' || media.purpose === 'group_avatar') {
      return true;
    }

    if (media.purpose === 'chat_image' && media.conversation_id) {
      const member = await this.db.queryOne(
        'SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
        [media.conversation_id, requesterUserId],
      );
      if (member) return true;
      // Also check if image was forwarded into another conversation where requester is a member
      const forwardedMember = await this.db.queryOne(
        `SELECT 1 AS ok
         FROM messages m
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
         WHERE m.media_id = ? AND cm.user_id = ?
         LIMIT 1`,
        [media.id, requesterUserId],
      );
      if (forwardedMember) return true;
    }

    if (media.purpose === 'status_image') {
      const status = await this.db.queryOne(
        'SELECT id, user_id, privacy_mode, expires_at, deleted_at FROM statuses WHERE media_id = ? LIMIT 1',
        [media.id],
      );
      if (!status || status.deleted_at || Date.now() >= Number(status.expires_at)) {
        throw new AppError(410, 'MEDIA_EXPIRED', 'Status image has expired.');
      }
      if (status.user_id === requesterUserId) return true;
      // Check blocked users
      const blocked = await this.db.queryOne(
        `SELECT 1 AS ok FROM blocked_users
         WHERE (blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)`,
        [status.user_id, requesterUserId, requesterUserId, status.user_id],
      );
      if (blocked) throw new AppError(403, 'FORBIDDEN', 'You do not have access to this status image.');

      if (status.privacy_mode === 'everyone') return true;
      if (status.privacy_mode === 'contacts') {
        const contact = await this.db.queryOne(
          `SELECT 1 AS ok
           FROM conversation_members cm1
           JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
           WHERE cm1.user_id = ? AND cm2.user_id = ? LIMIT 1`,
          [status.user_id, requesterUserId],
        );
        if (contact) return true;
      }
      if (status.privacy_mode === 'only') {
        const inc = await this.db.queryOne(
          `SELECT 1 AS ok FROM status_privacy_targets WHERE status_id = ? AND target_user_id = ? AND list_type = 'include'`,
          [status.id, requesterUserId],
        );
        if (inc) return true;
      }
      if (status.privacy_mode === 'except') {
        const exc = await this.db.queryOne(
          `SELECT 1 AS ok FROM status_privacy_targets WHERE status_id = ? AND target_user_id = ? AND list_type = 'exclude'`,
          [status.id, requesterUserId],
        );
        if (!exc) return true;
      }
    }

    throw new AppError(403, 'MEDIA_FORBIDDEN', 'You are not authorized to access this media.');
  }

  /**
   * Streams media via either authenticated header user OR verified short-lived HMAC signed URL.
   */
  async downloadMediaStream(mediaId, { authUserId = null, queryUid = null, queryExp = null, querySig = null }) {
    let effectiveUserId = authUserId;
    if (querySig) {
      if (!queryUid || !queryExp) {
        throw new AppError(401, 'INVALID_MEDIA_TOKEN', 'Incomplete signed download parameters.');
      }
      const expNum = Number(queryExp);
      if (!Number.isFinite(expNum) || Math.floor(Date.now() / 1000) > expNum) {
        throw new AppError(401, 'MEDIA_URL_EXPIRED', 'Signed media URL has expired.');
      }
      const valid = await verifyHmacSha256Hex(this._signingSecret(), `${mediaId}:${queryUid}:${expNum}`, querySig);
      if (!valid) {
        throw new AppError(401, 'INVALID_MEDIA_SIGNATURE', 'Signed media URL signature is invalid.');
      }
      effectiveUserId = queryUid;
    }

    if (!effectiveUserId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required to access private media.');
    }

    const media = await this.db.queryOne('SELECT * FROM media_objects WHERE id = ?', [mediaId]);
    await this.verifyMediaAuthorization(media, effectiveUserId);

    const streamObj = await this._storageForBackend(media.storage_backend).getObjectStream(media.object_key);
    if (!streamObj) {
      throw new AppError(410, 'MEDIA_EXPIRED', 'Image object is no longer present in private storage.');
    }

    const headers = new Headers({
      'Content-Type': media.mime_type,
      'Content-Disposition': `inline; filename="${media.original_filename}"`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    if (streamObj.contentLength) {
      headers.set('Content-Length', String(streamObj.contentLength));
    }

    return new Response(streamObj.body, { status: 200, headers });
  }

  /**
   * Scheduled cleanup job:
   *  1. Enqueues expiry jobs for any expired media missing a job row.
   *  2. Sweeps stale incomplete uploads (> 15 min old).
   *  3. Processes pending / retry_scheduled deletion jobs with exponential backoff.
   */
  async runCleanupSweep(now = Date.now(), limit = 50) {
    const staleCutoff = now - 15 * 60 * 1000;
    const stats = {
      enqueued: 0,
      deletedExpired: 0,
      cleanedIncomplete: 0,
      deletedStatuses: 0,
      retried: 0,
      failed: 0,
    };

    // Ensure any active ephemeral media past expires_at has a due expiry job
    const missingJobs = await this.db.queryAll(
      `SELECT m.id, m.expires_at
       FROM media_objects m
       LEFT JOIN media_expiry_jobs j ON j.media_id = m.id
       WHERE m.upload_status = 'active'
         AND m.expires_at IS NOT NULL
         AND m.expires_at <= ?
         AND j.id IS NULL
       LIMIT ?`,
      [now, limit],
    );
    for (const m of missingJobs) {
      await this.db.execute(
        `INSERT INTO media_expiry_jobs (id, media_id, status, run_after, attempts, max_attempts, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, 0, 5, ?, ?)
         ON CONFLICT(media_id) DO NOTHING`,
        [randomId(), m.id, m.expires_at, now, now],
      );
      stats.enqueued++;
    }

    // Sweep incomplete/abandoned uploads older than 15 minutes
    const staleUploads = await this.db.queryAll(
      `SELECT id, object_key, storage_backend FROM media_objects WHERE upload_status = 'uploading' AND created_at <= ? LIMIT ?`,
      [staleCutoff, limit],
    );
    for (const stale of staleUploads) {
      try {
        await this._storageForBackend(stale.storage_backend).deleteObject(stale.object_key);
        await this.db.execute(
          `UPDATE media_objects SET upload_status = 'deleted', deleted_at = ? WHERE id = ?`,
          [now, stale.id],
        );
        stats.cleanedIncomplete++;
      } catch (err) {
        await this.db.execute(
          `UPDATE media_objects SET upload_status = 'failed' WHERE id = ?`,
          [stale.id],
        );
        stats.failed++;
      }
    }

    // Execute due expiry deletion jobs
    const dueJobs = await this.db.queryAll(
      `SELECT j.id AS job_id, j.media_id, j.attempts, j.max_attempts,
              m.object_key, m.storage_backend, m.purpose, m.expires_at
       FROM media_expiry_jobs j
       JOIN media_objects m ON m.id = j.media_id
       WHERE j.status IN ('pending', 'retry_scheduled')
         AND j.run_after <= ?
       ORDER BY j.run_after ASC
       LIMIT ?`,
      [now, limit],
    );

    for (const job of dueJobs) {
      await this.db.execute(
        `UPDATE media_expiry_jobs SET status = 'processing', updated_at = ? WHERE id = ?`,
        [now, job.job_id],
      );
      try {
        await this._storageForBackend(job.storage_backend).deleteObject(job.object_key);
        const nextUploadStatus = job.expires_at ? 'expired' : 'deleted';
        await this.db.atomicBatch([
          {
            sql: `UPDATE media_objects SET upload_status = ?, deleted_at = ? WHERE id = ?`,
            params: [nextUploadStatus, now, job.media_id],
          },
          {
            sql: `UPDATE media_expiry_jobs
                  SET status = 'completed', completed_at = ?, updated_at = ?, last_error = NULL
                  WHERE id = ?`,
            params: [now, now, job.job_id],
          },
        ]);
        stats.deletedExpired++;
      } catch (err) {
        const nextAttempts = Number(job.attempts) + 1;
        const maxAttempts = Number(job.max_attempts) || 5;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (nextAttempts >= maxAttempts) {
          await this.db.execute(
            `UPDATE media_expiry_jobs
             SET status = 'failed', attempts = ?, last_error = ?, updated_at = ?
             WHERE id = ?`,
            [nextAttempts, errMsg.slice(0, 500), now, job.job_id],
          );
          stats.failed++;
        } else {
          const backoffMs = Math.min(3600_000, 60_000 * Math.pow(2, nextAttempts));
          await this.db.execute(
            `UPDATE media_expiry_jobs
             SET status = 'retry_scheduled', attempts = ?, run_after = ?, last_error = ?, updated_at = ?
             WHERE id = ?`,
            [nextAttempts, now + backoffMs, errMsg.slice(0, 500), now, job.job_id],
          );
          stats.retried++;
        }
      }
    }

    // Also delete expired disappearing messages whose expires_at <= now
    await this.db.execute(
      `DELETE FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?`,
      [now],
    );

    // Purge expired or deleted 24h status stories from relational store
    const stDel = await this.db.execute(
      `DELETE FROM statuses WHERE expires_at <= ? OR (deleted_at IS NOT NULL AND deleted_at <= ?)`,
      [now, now - 60_000],
    );
    stats.deletedStatuses = Number(stDel?.changes || 0);

    return stats;
  }
}
