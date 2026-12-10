import { createChatXHandler } from '../backend/node/server.mjs';

// Vercel Node.js Function entrypoint. The API runtime uses node:sqlite in-memory
// as a request cache and Hugging Face as the only durable application/media store.
const handlerPromise = createChatXHandler();

export default async function handler(req, res) {
  try {
    const host = req.headers.host || 'localhost';
    const protocol = req.headers['x-forwarded-proto'] || 'https';
    const url = new URL(req.url || '/', `${protocol}://${host}`);
    const headers = new Headers();

    const hopByHopHeaders = new Set([
      'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
      'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
    ]);
    for (const [name, value] of Object.entries(req.headers || {})) {
      if (value === undefined || hopByHopHeaders.has(name.toLowerCase())) continue;
      headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
    }

    const method = String(req.method || 'GET').toUpperCase();
    const hasBody = !['GET', 'HEAD'].includes(method);
    const chunks = [];
    if (hasBody) {
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
    }

    const webRequest = new Request(url, {
      method,
      headers,
      body: hasBody ? Buffer.concat(chunks) : undefined,
    });

    const appHandler = await handlerPromise;
    const response = await appHandler(webRequest);
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));

    if (method === 'HEAD' || !response.body) {
      res.end();
      return;
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    res.end(bytes);
  } catch (error) {
    console.error('ChatX Vercel function error:', error);
    if (res.headersSent) {
      res.end();
      return;
    }
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'ChatX server could not complete this request. Check production configuration and logs.',
      },
    }));
  }
}
