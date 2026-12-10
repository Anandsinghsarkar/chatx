import { AppError } from '../errors.js';

/**
 * Local private filesystem object store for Node.js development and automated tests.
 * Uses dynamic node:fs/promises + node:path imports so Cloudflare Worker bundles never load fs.
 */
export class LocalPrivateStorageProvider {
  constructor(baseDir = './data/private_media') {
    this.name = 'local';
    this.configured = true;
    this.baseDir = baseDir;
  }

  async _resolveSafePath(objectKey) {
    const path = await import('node:path');
    const root = path.resolve(this.baseDir);
    const cleanedKey = objectKey.replace(/^\/+/, '').replace(/\.\./g, '_');
    const full = path.resolve(root, cleanedKey);
    if (!full.startsWith(root + path.sep) && full !== root) {
      throw new AppError(400, 'INVALID_OBJECT_KEY', 'Invalid object key path.');
    }
    return { full, dir: path.dirname(full) };
  }

  async putObject(objectKey, bytes, mimeType) {
    const fs = await import('node:fs/promises');
    const { full, dir } = await this._resolveSafePath(objectKey);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(full, bytes);
    return { objectKey, backend: this.name, mimeType };
  }

  async getObjectStream(objectKey) {
    const fs = await import('node:fs/promises');
    const { full } = await this._resolveSafePath(objectKey);
    try {
      const data = await fs.readFile(full);
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(data));
            controller.close();
          },
        }),
        contentLength: String(data.byteLength),
        contentType: 'application/octet-stream',
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async deleteObject(objectKey) {
    const fs = await import('node:fs/promises');
    const { full } = await this._resolveSafePath(objectKey);
    try {
      await fs.unlink(full);
      return { deleted: true };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { deleted: true, alreadyGone: true };
      }
      throw err;
    }
  }
}
