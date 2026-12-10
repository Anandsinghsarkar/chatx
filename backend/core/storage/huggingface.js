import { bytesToBase64 } from '../crypto.js';
import { AppError } from '../errors.js';

/**
 * Private Hugging Face Hub repository storage via authenticated server-side requests.
 * HF_TOKEN is strictly kept server-side and never exposed to the client.
 *
 * Uses Hugging Face Hub Commit API (NDJSON) for atomic object upload/deletion
 * and authenticated resolve streaming for downloads.
 */
export class HuggingFaceStorageProvider {
  constructor({ token, repoId, repoType = 'dataset', apiBaseUrl = 'https://huggingface.co' }) {
    this.name = 'huggingface';
    this.configured = true;
    this.token = token;
    this.repoId = repoId;
    this.repoType = repoType; // 'dataset' | 'model' | 'space'
    this.apiBaseUrl = String(apiBaseUrl || 'https://huggingface.co').replace(/\/+$/, '');
  }

  _apiPrefix() {
    const plural = this.repoType === 'model' ? 'models' : `${this.repoType}s`;
    return {
      commitUrl: `${this.apiBaseUrl}/api/${plural}/${this.repoId}/commit/main`,
      resolveBase:
        this.repoType === 'model'
          ? `${this.apiBaseUrl}/${this.repoId}/resolve/main`
          : `${this.apiBaseUrl}/${plural}/${this.repoId}/resolve/main`,
    };
  }

  /**
   * @param {string} objectKey
   * @param {Uint8Array} bytes
   * @param {string} mimeType
   */
  async putObject(objectKey, bytes, mimeType) {
    const { commitUrl } = this._apiPrefix();
    const ndjson = [
      JSON.stringify({
        key: 'header',
        value: { summary: `ChatX media upload: ${objectKey}` },
      }),
      JSON.stringify({
        key: 'file',
        value: {
          content: bytesToBase64(bytes),
          path: objectKey,
          encoding: 'base64',
        },
      }),
    ].join('\n');

    const res = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/x-ndjson',
      },
      body: ndjson,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new AppError(502, 'HF_UPLOAD_FAILED', 'Private media storage upload failed.', {
        status: res.status,
        detail: detail.slice(0, 200),
      });
    }

    return { objectKey, backend: this.name, mimeType };
  }

  /**
   * Streams private Hugging Face object through our backend without exposing HF_TOKEN.
   * @param {string} objectKey
   */
  async getObjectStream(objectKey) {
    const { resolveBase } = this._apiPrefix();
    const encodedPath = objectKey.split('/').map(encodeURIComponent).join('/');
    const res = await fetch(`${resolveBase}/${encodedPath}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
    });

    if (res.status === 404) {
      return null;
    }
    if (!res.ok || !res.body) {
      throw new AppError(502, 'HF_DOWNLOAD_FAILED', 'Unable to retrieve media from private storage.');
    }

    return {
      body: res.body,
      contentLength: res.headers.get('content-length'),
      contentType: res.headers.get('content-type'),
    };
  }

  /**
   * Deletes the object from the private Hugging Face repo (called on 24h expiry or cleanup).
   * @param {string} objectKey
   */
  async deleteObject(objectKey) {
    const { commitUrl } = this._apiPrefix();
    const ndjson = [
      JSON.stringify({
        key: 'header',
        value: { summary: `ChatX media expiry cleanup: ${objectKey}` },
      }),
      JSON.stringify({
        key: 'deletedFile',
        value: { path: objectKey },
      }),
    ].join('\n');

    const res = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/x-ndjson',
      },
      body: ndjson,
    });

    // If file is already absent in repo, HF may return 404/400; treat missing file as idempotent success only on 404
    if (res.status === 404) {
      return { deleted: true, alreadyGone: true };
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`HF delete failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return { deleted: true };
  }
}
