import { AppError } from '../errors.js';

const D1_CHUNK_BYTES = 512 * 1024;

function uint8ToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Chunked D1 SQLite binary object store used when Hugging Face / R2 secrets
 * are not configured yet so private media uploads and 24h cleanup keep working.
 */
export class D1MediaStorageProvider {
  constructor(db) {
    this.name = 'd1';
    this.configured = Boolean(db);
    this.db = db;
  }

  async putObject(objectKey, bytes, mimeType) {
    if (!this.db) {
      throw new AppError(503, 'D1_MEDIA_UNAVAILABLE', 'D1 database binding missing.');
    }
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const now = Date.now();
    const statements = [
      { sql: 'DELETE FROM media_blobs WHERE object_key = ?', params: [objectKey] },
    ];

    if (raw.byteLength === 0) {
      statements.push({
        sql: `INSERT INTO media_blobs (object_key, chunk_index, mime_type, size_bytes, data_base64, created_at)
              VALUES (?, 0, ?, 0, '', ?)`,
        params: [objectKey, mimeType, now],
      });
    } else {
      let chunkIndex = 0;
      for (let offset = 0; offset < raw.byteLength; offset += D1_CHUNK_BYTES) {
        const slice = raw.subarray(offset, Math.min(raw.byteLength, offset + D1_CHUNK_BYTES));
        statements.push({
          sql: `INSERT INTO media_blobs (object_key, chunk_index, mime_type, size_bytes, data_base64, created_at)
                VALUES (?, ?, ?, ?, ?, ?)`,
          params: [objectKey, chunkIndex, mimeType, raw.byteLength, uint8ToBase64(slice), now],
        });
        chunkIndex++;
      }
    }

    await this.db.atomicBatch(statements);
    return { objectKey, backend: this.name, mimeType };
  }

  async getObjectStream(objectKey) {
    if (!this.db) return null;
    const rows = await this.db.queryAll(
      `SELECT chunk_index, mime_type, size_bytes, data_base64
       FROM media_blobs
       WHERE object_key = ?
       ORDER BY chunk_index ASC`,
      [objectKey],
    );
    if (!rows || rows.length === 0) return null;

    const totalSize = Number(rows[0].size_bytes || 0);
    const mimeType = rows[0].mime_type || 'application/octet-stream';
    const body = new ReadableStream({
      start(controller) {
        for (const row of rows) {
          if (row.data_base64) {
            controller.enqueue(base64ToUint8(String(row.data_base64)));
          }
        }
        controller.close();
      },
    });

    return {
      body,
      contentLength: String(totalSize),
      contentType: mimeType,
    };
  }

  async deleteObject(objectKey) {
    if (!this.db) return { deleted: true, alreadyGone: true };
    await this.db.execute('DELETE FROM media_blobs WHERE object_key = ?', [objectKey]);
    return { deleted: true };
  }
}
