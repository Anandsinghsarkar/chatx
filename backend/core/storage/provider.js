/**
 * Storage provider interface and factory.
 * Backends:
 *  - huggingface (private Hugging Face repository via backend proxy — default production)
 *  - r2          (Cloudflare R2 private bucket binding)
 *  - local       (isolated local disk directory — dev/testing only)
 */

import { AppError } from '../errors.js';
import { HuggingFaceStorageProvider } from './huggingface.js';
import { LocalPrivateStorageProvider } from './local.js';
import { R2StorageProvider } from './r2.js';

export function createStorageProvider(config) {
  const mode = (config.storageMode || 'local').toLowerCase();
  if (mode === 'huggingface') {
    if (!config.hfToken || !config.hfRepoId) {
      return new UnconfiguredStorageProvider(
        'huggingface',
        'STORAGE_MODE=huggingface requires HF_TOKEN and HF_REPO_ID environment secrets.',
      );
    }
    return new HuggingFaceStorageProvider({
      token: config.hfToken,
      repoId: config.hfRepoId,
      repoType: config.hfRepoType || 'dataset',
      apiBaseUrl: config.hfApiBaseUrl || 'https://huggingface.co',
    });
  }
  if (mode === 'r2') {
    if (!config.r2Bucket) {
      return new UnconfiguredStorageProvider(
        'r2',
        'STORAGE_MODE=r2 requires Cloudflare R2 binding MEDIA_BUCKET in wrangler.jsonc.',
      );
    }
    return new R2StorageProvider(config.r2Bucket);
  }
  if (mode === 'local') {
    return new LocalPrivateStorageProvider(config.localMediaDir || './data/private_media');
  }
  throw new AppError(500, 'INVALID_STORAGE_MODE', `Unsupported STORAGE_MODE: ${mode}`);
}

class UnconfiguredStorageProvider {
  constructor(name, message) {
    this.name = name;
    this.configured = false;
    this.message = message;
  }

  async putObject() {
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', this.message);
  }

  async getObjectStream() {
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', this.message);
  }

  async deleteObject() {
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', this.message);
  }
}
