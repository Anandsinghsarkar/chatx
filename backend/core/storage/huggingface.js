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
    const repoPath = this.repoType === 'model' ? this.repoId : `${plural}/${this.repoId}`;
    return {
      commitUrl: `${this.apiBaseUrl}/api/${plural}/${this.repoId}/commit/main`,
      preuploadUrl: `${this.apiBaseUrl}/api/${plural}/${this.repoId}/preupload/main`,
      lfsBatchUrl: `${this.apiBaseUrl}/${repoPath}.git/info/lfs/objects/batch`,
      resolveBase: `${this.apiBaseUrl}/${repoPath}/resolve/main`,
    };
  }

  async _sha256Hex(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async _uploadLfsObject(objectKey, bytes) {
    const { lfsBatchUrl } = this._apiPrefix();
    const oid = await this._sha256Hex(bytes);
    const batchRes = await fetch(lfsBatchUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.git-lfs+json',
        'Content-Type': 'application/vnd.git-lfs+json',
      },
      body: JSON.stringify({
        operation: 'upload',
        transfers: ['basic'],
        objects: [{ oid, size: bytes.length }],
        hash_algo: 'sha256',
      }),
    });
    if (!batchRes.ok) {
      const txt = await batchRes.text().catch(() => '');
      throw new AppError(502, 'HF_LFS_BATCH_FAILED', 'Private media LFS negotiation failed.', {
        status: batchRes.status,
        detail: txt.slice(0, 200),
      });
    }

    const batchJson = await batchRes.json();
    const obj = batchJson?.objects?.[0];
    if (obj?.error) {
      throw new AppError(502, 'HF_LFS_OBJECT_ERROR', obj.error.message || 'LFS object rejected.');
    }

    const uploadAction = obj?.actions?.upload;
    if (uploadAction?.href) {
      const upHeaders = { ...(uploadAction.header || {}) };
      if (!upHeaders['Content-Type'] && !upHeaders['content-type']) {
        upHeaders['Content-Type'] = 'application/octet-stream';
      }
      const putRes = await fetch(uploadAction.href, {
        method: 'PUT',
        headers: upHeaders,
        body: bytes,
      });
      if (!putRes.ok) {
        throw new AppError(502, 'HF_LFS_PUT_FAILED', `Private media binary transfer failed (${putRes.status}).`);
      }

      const verifyAction = obj?.actions?.verify;
      if (verifyAction?.href) {
        const verifyRes = await fetch(verifyAction.href, {
          method: 'POST',
          headers: {
            Accept: 'application/vnd.git-lfs+json',
            'Content-Type': 'application/vnd.git-lfs+json',
            ...(verifyAction.header || {}),
          },
          body: JSON.stringify({ oid, size: bytes.length }),
        });
        if (!verifyRes.ok) {
          throw new AppError(502, 'HF_LFS_VERIFY_FAILED', `Private media LFS verify failed (${verifyRes.status}).`);
        }
      }
    }

    return { key: 'lfsFile', value: { path: objectKey, algo: 'sha256', oid, size: bytes.length } };
  }

  /**
   * @param {string} objectKey
   * @param {Uint8Array} bytes
   * @param {string} mimeType
   */
  async putObject(objectKey, bytes, mimeType) {
    const { commitUrl, preuploadUrl } = this._apiPrefix();
    let commitEntry = null;

    try {
      const preRes = await fetch(preuploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          files: [{ path: objectKey, size: bytes.length, sample: bytesToBase64(bytes.subarray(0, 512)) }],
        }),
      });
      if (preRes.ok) {
        const preJson = await preRes.json();
        const mode = preJson?.files?.[0]?.uploadMode;
        if (mode === 'lfs') {
          commitEntry = await this._uploadLfsObject(objectKey, bytes);
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Fall back to regular inline base64 file commit when preupload endpoint isn't present
    }

    if (!commitEntry) {
      commitEntry = {
        key: 'file',
        value: {
          content: bytesToBase64(bytes),
          path: objectKey,
          encoding: 'base64',
        },
      };
    }

    const ndjson = [
      JSON.stringify({
        key: 'header',
        value: { summary: `ChatX media upload: ${objectKey}` },
      }),
      JSON.stringify(commitEntry),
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
