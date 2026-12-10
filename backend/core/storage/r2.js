import { AppError } from '../errors.js';

/**
 * Cloudflare R2 private bucket storage adapter (alternative production backend).
 */
export class R2StorageProvider {
  constructor(bucket) {
    this.name = 'r2';
    this.configured = Boolean(bucket);
    this.bucket = bucket;
  }

  async putObject(objectKey, bytes, mimeType) {
    if (!this.bucket) {
      throw new AppError(503, 'R2_UNAVAILABLE', 'Cloudflare R2 bucket binding missing.');
    }
    await this.bucket.put(objectKey, bytes, {
      httpMetadata: { contentType: mimeType },
    });
    return { objectKey, backend: this.name, mimeType };
  }

  async getObjectStream(objectKey) {
    const obj = await this.bucket.get(objectKey);
    if (!obj) return null;
    return {
      body: obj.body,
      contentLength: String(obj.size),
      contentType: obj.httpMetadata?.contentType || 'application/octet-stream',
    };
  }

  async deleteObject(objectKey) {
    await this.bucket.delete(objectKey);
    return { deleted: true };
  }
}
