import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FirebaseTokenVerifier } from '../core/firebase-auth.js';
import { FirestoreUsersSync } from '../core/firestore-users.js';
import { RateLimiter } from '../core/rate-limit.js';
import { createApiRouter } from '../core/router.js';
import { AdminService } from '../core/services/admin-service.js';
import { AuthService } from '../core/services/auth-service.js';
import { CallService } from '../core/services/call-service.js';
import { ChatService } from '../core/services/chat-service.js';
import { IdentityService } from '../core/services/identity-service.js';
import { MediaService } from '../core/services/media-service.js';
import { MessageService } from '../core/services/message-service.js';
import { ProfileService } from '../core/services/profile-service.js';
import { PushService } from '../core/services/push-service.js';
import { SettingsService } from '../core/services/settings-service.js';
import { StatusService } from '../core/services/status-service.js';
import { GroupService } from '../core/services/group-service.js';
import { SfuProvider } from '../core/sfu/provider.js';
import { createStorageProvider } from '../core/storage/provider.js';
import { attachDbMutationSync, HuggingFaceChatDataSync } from '../core/storage/huggingface-data.js';
import { LocalAuthEmulator } from './auth-simulator.js';
import { RealtimeHub } from './realtime-hub.js';
import { NodeSqliteAdapter } from './sqlite-adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function loadDotEnv(rootDir) {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function loadServiceAccountFromEnv(env) {
  const gacPath = env.GOOGLE_APPLICATION_CREDENTIALS || '';
  if (gacPath && fs.existsSync(gacPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(gacPath, 'utf8'));
      return {
        projectId: parsed.project_id || '',
        clientEmail: parsed.client_email || '',
        privateKey: parsed.private_key || '',
      };
    } catch {
      return { projectId: '', clientEmail: '', privateKey: '' };
    }
  }
  return {
    projectId: '',
    clientEmail: env.FIREBASE_SA_CLIENT_EMAIL || '',
    privateKey: env.FIREBASE_SA_PRIVATE_KEY || '',
  };
}

export function buildConfig(overrides = {}) {
  const fileEnv = loadDotEnv(PROJECT_ROOT);
  const env = { ...fileEnv, ...process.env };
  const sa = loadServiceAccountFromEnv(env);
  const resolvedProjectId = overrides.firebaseProjectId ?? env.FIREBASE_PROJECT_ID ?? sa.projectId ?? '';
  const resolvedWebApiKey = overrides.firebaseWebApiKey ?? env.FIREBASE_WEB_API_KEY ?? '';
  const envAuthMode = env.AUTH_MODE ? String(env.AUTH_MODE).trim() : '';
  const resolvedHfToken = overrides.hfToken ?? env.HF_TOKEN ?? '';
  const resolvedHfRepoId = overrides.hfRepoId ?? env.HF_REPO_ID ?? '';
  const resolvedHfDataRepoId = overrides.hfDataRepoId ?? env.HF_DATA_REPO_ID ?? resolvedHfRepoId;
  const envStorageMode = env.STORAGE_MODE ? String(env.STORAGE_MODE).trim() : '';
  const isVercel = Boolean(overrides.isVercel ?? env.VERCEL);
  // Vercel instances use an in-memory working cache only; Hugging Face is the durable store.
  const defaultDbPath = isVercel ? ':memory:' : path.join(PROJECT_ROOT, 'data/chatx.db');
  // Vercel is configured for remote HF media only; never create a local /tmp media store.
  const defaultMediaDir = isVercel ? '' : path.join(PROJECT_ROOT, 'data/private_media');
  return {
    isVercel,
    port: Number(overrides.port ?? env.PORT ?? 8787),
    host: overrides.host ?? env.HOST ?? '127.0.0.1',
    appBaseUrl: overrides.appBaseUrl ?? env.APP_BASE_URL ?? (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : ''),
    sqliteDbPath: overrides.sqliteDbPath ?? env.SQLITE_DB_PATH ?? defaultDbPath,
    realtimeTransport: overrides.realtimeTransport ?? env.REALTIME_TRANSPORT ?? (isVercel ? 'http-sync' : 'websocket'),
    cronSecret: overrides.cronSecret ?? env.CRON_SECRET ?? '',
    appApkUrl: overrides.appApkUrl ?? env.APP_APK_URL ?? '/downloads/ChatX-Android.apk',
    authMode: overrides.authMode ?? (envAuthMode || (resolvedProjectId && resolvedWebApiKey ? 'firebase' : 'dev-emulator')),
    firebaseProjectId: resolvedProjectId,
    firebaseWebApiKey: resolvedWebApiKey,
    firestoreSyncEnabled:
      overrides.firestoreSyncEnabled ??
      (env.FIRESTORE_SYNC_ENABLED !== undefined ? env.FIRESTORE_SYNC_ENABLED === 'true' : false),
    firestoreStrict: overrides.firestoreStrict ?? env.FIRESTORE_STRICT === 'true',
    firestoreDatabaseId: overrides.firestoreDatabaseId ?? env.FIRESTORE_DATABASE_ID ?? '(default)',
    firestoreBaseUrl: overrides.firestoreBaseUrl ?? env.FIRESTORE_BASE_URL ?? 'https://firestore.googleapis.com/v1',
    googleOAuthTokenUrl: overrides.googleOAuthTokenUrl ?? env.GOOGLE_OAUTH_TOKEN_URL ?? 'https://oauth2.googleapis.com/token',
    firebaseSaClientEmail: overrides.firebaseSaClientEmail ?? sa.clientEmail,
    firebaseSaPrivateKey: overrides.firebaseSaPrivateKey ?? sa.privateKey,
    adminEmails: overrides.adminEmails ?? env.ADMIN_EMAILS ?? '',
    adminUids: overrides.adminUids ?? env.ADMIN_UIDS ?? '',
    storageMode: overrides.storageMode ?? (envStorageMode || (resolvedHfToken && resolvedHfRepoId ? 'huggingface' : 'local')),
    localMediaDir: overrides.localMediaDir ?? env.LOCAL_MEDIA_DIR ?? defaultMediaDir,
    hfToken: resolvedHfToken,
    hfRepoId: resolvedHfRepoId,
    hfRepoType: overrides.hfRepoType ?? env.HF_REPO_TYPE ?? 'dataset',
    hfDataRepoId: resolvedHfDataRepoId,
    hfDataRepoType: overrides.hfDataRepoType ?? env.HF_DATA_REPO_TYPE ?? env.HF_REPO_TYPE ?? 'dataset',
    hfDataPrefix: overrides.hfDataPrefix ?? env.HF_DATA_PREFIX ?? 'chatx_data',
    hfDataSyncEnabled:
      overrides.hfDataSyncEnabled ??
      (env.HF_DATA_SYNC_ENABLED !== undefined && env.HF_DATA_SYNC_ENABLED !== ''
        ? env.HF_DATA_SYNC_ENABLED === 'true'
        : Boolean(resolvedHfToken && resolvedHfDataRepoId)),
    // Vercel must fail closed: never acknowledge a write that cannot be committed to Hugging Face.
    hfDataStrict: overrides.hfDataStrict ?? (isVercel || env.HF_DATA_STRICT === 'true'),
    hfDataRestoreOnBoot:
      overrides.hfDataRestoreOnBoot ??
      (env.HF_DATA_RESTORE_ON_BOOT !== undefined && env.HF_DATA_RESTORE_ON_BOOT !== ''
        ? env.HF_DATA_RESTORE_ON_BOOT === 'true'
        : true),
    hfDataDebounceMs: Number(overrides.hfDataDebounceMs ?? env.HF_DATA_DEBOUNCE_MS ?? (isVercel ? 200 : 3000)),
    // Chat history is permanent in production; only status records/media have product expiry.
    hfCloudRetentionHours: isVercel ? 0 : Number(overrides.hfCloudRetentionHours ?? env.HF_CLOUD_RETENTION_HOURS ?? 0),
    hfApiBaseUrl: overrides.hfApiBaseUrl ?? env.HF_API_BASE_URL ?? 'https://huggingface.co',
    mediaSigningSecret: overrides.mediaSigningSecret ?? env.MEDIA_SIGNING_SECRET ?? '',
    stunUrls: overrides.stunUrls ?? env.STUN_URLS ?? 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478',
    turnUrls: overrides.turnUrls ?? env.TURN_URLS ?? '',
    turnSharedSecret: overrides.turnSharedSecret ?? env.TURN_SHARED_SECRET ?? '',
    turnTtlSeconds: Number(overrides.turnTtlSeconds ?? env.TURN_TTL_SECONDS ?? 3600),
    sfuProvider: overrides.sfuProvider ?? env.SFU_PROVIDER ?? 'signaling-only',
    livekitUrl: overrides.livekitUrl ?? env.LIVEKIT_URL ?? '',
    livekitApiKey: overrides.livekitApiKey ?? env.LIVEKIT_API_KEY ?? '',
    livekitApiSecret: overrides.livekitApiSecret ?? env.LIVEKIT_API_SECRET ?? '',
    cfCallsAppId: overrides.cfCallsAppId ?? env.CF_CALLS_APP_ID ?? '',
    cfCallsAppSecret: overrides.cfCallsAppSecret ?? env.CF_CALLS_APP_SECRET ?? '',
    groupCallMaxParticipants: Number(overrides.groupCallMaxParticipants ?? env.GROUP_CALL_MAX_PARTICIPANTS ?? 16),
    vapidPublicKey: overrides.vapidPublicKey ?? env.VAPID_PUBLIC_KEY ?? '',
    rateLimitWindowMs: Number(overrides.rateLimitWindowMs ?? env.RATE_LIMIT_WINDOW_MS ?? 60_000),
    rateLimitMaxRequests: Number(overrides.rateLimitMaxRequests ?? env.RATE_LIMIT_MAX_REQUESTS ?? 120),
    corsOrigin: overrides.corsOrigin ?? env.CORS_ORIGIN ?? '*',
  };
}

export async function initChatXRuntime(overrides = {}) {
  const config = buildConfig(overrides);
  if (config.isVercel && overrides.allowInsecureVercelTestMode !== true) {
    if (config.authMode !== 'firebase' || !config.firebaseProjectId || !config.firebaseWebApiKey) {
      throw new Error('Production ChatX requires Firebase Authentication configuration. Dev auth is disabled on Vercel.');
    }
    if (!config.hfDataSyncEnabled || !config.hfToken || !config.hfDataRepoId) {
      throw new Error('Production ChatX requires HF_TOKEN and HF_DATA_REPO_ID for durable user data.');
    }
    if (config.storageMode !== 'huggingface' || !config.hfRepoId) {
      throw new Error('Production ChatX requires STORAGE_MODE=huggingface and HF_REPO_ID for media storage.');
    }
    if (!config.mediaSigningSecret) {
      throw new Error('Production ChatX requires MEDIA_SIGNING_SECRET for private media URLs.');
    }
  }
  const db = new NodeSqliteAdapter(config.sqliteDbPath);
  db.runMigrations(path.join(PROJECT_ROOT, 'db/migrations'));

  const hfDataSync = overrides.hfDataSync || new HuggingFaceChatDataSync({ db, config });
  attachDbMutationSync(db, hfDataSync);

  const authEmulator =
    config.authMode === 'dev-emulator'
      ? new LocalAuthEmulator(config.firebaseProjectId || 'chatx-local-dev', db)
      : null;

  const tokenVerifier = new FirebaseTokenVerifier({
    mode: config.authMode,
    projectId: config.firebaseProjectId || 'chatx-local-dev',
    getDevJwks: authEmulator ? async () => authEmulator.getJwks() : undefined,
  });

  const storage = overrides.storage || createStorageProvider(config);
  const sfuProvider = new SfuProvider(config);
  const rateLimiter = new RateLimiter(db, {
    windowMs: config.rateLimitWindowMs,
    maxRequests: config.rateLimitMaxRequests,
  });

  const firestoreUsers = overrides.firestoreUsers || new FirestoreUsersSync(config);
  const authService = new AuthService({ db, config, firestoreUsers });
  const realtime = new RealtimeHub({
    db,
    tokenVerifier,
    authService,
    persistEvents: config.realtimeTransport === 'http-sync',
  });
  const identityService = new IdentityService({ db, config });
  const mediaService = new MediaService({ db, storage, config });
  const profileService = new ProfileService({ db, identityService, mediaService, firestoreUsers });
  const pushService = new PushService({ db, realtime });
  const chatService = new ChatService({ db, profileService, mediaService, realtime });
  const messageService = new MessageService({ db, mediaService, pushService, realtime });
  const statusService = new StatusService({ db, mediaService, profileService });
  const groupService = new GroupService({ db, profileService, mediaService, pushService, realtime });
  const callService = new CallService({ db, config, sfuProvider, profileService, pushService, realtime });
  const settingsService = new SettingsService({ db });
  const adminService = new AdminService({ db, mediaService, realtime, config, sfuProvider, firestoreUsers, hfDataSync, authService });

  const apiHandler = createApiRouter({
    config,
    db,
    tokenVerifier,
    rateLimiter,
    authService,
    identityService,
    profileService,
    chatService,
    messageService,
    mediaService,
    statusService,
    groupService,
    callService,
    settingsService,
    adminService,
    sfuProvider,
    firestoreUsers,
    hfDataSync,
    realtime,
  });

  return {
    config,
    db,
    realtime,
    authEmulator,
    mediaService,
    callService,
    firestoreUsers,
    hfDataSync,
    apiHandler,
  };
}

/**
 * Serverless Web Standard Request->Response handler (for Vercel Functions / Fluid Compute).
 * Hydrates an in-memory SQLite working cache from private Hugging Face storage on cold start,
 * refreshes it via ETag checks, and flushes mutations to Hugging Face before returning responses.
 */
export async function createChatXHandler(overrides = {}) {
  const runtime = await initChatXRuntime({ isVercel: true, ...overrides });
  const { config, db, realtime, authEmulator, mediaService, callService, hfDataSync, apiHandler } = runtime;
  const initialRestore = await hfDataSync.restoreIfEmpty();
  if (config.hfDataStrict && initialRestore.error) {
    throw new Error(`Hugging Face restore failed; refusing to start without durable data: ${initialRestore.error}`);
  }

  let lastSweepAt = 0;

  return async function handleServerlessRequest(request) {
    const url = new URL(request.url);
    const method = (request.method || 'GET').toUpperCase();

    if (!['/api/public-config', '/api/health', '/api/app/download-info'].includes(url.pathname)) {
      await hfDataSync.syncIfRemoteUpdated({ minIntervalMs: 1200 });
    }

    let response;
    if (authEmulator && url.pathname.startsWith('/_dev_auth/')) {
      if (method === 'OPTIONS') {
        response = new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': config.corsOrigin || '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          },
        });
      } else {
        const devRes = await authEmulator.handleRequest(request);
        if (!devRes) {
          response = new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Auth emulator route not found.' } }), {
            status: 404,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': config.corsOrigin || '*',
            },
          });
        } else {
          const h = new Headers(devRes.headers);
          if (!h.has('Access-Control-Allow-Origin')) h.set('Access-Control-Allow-Origin', config.corsOrigin || '*');
          response = new Response(devRes.body, { status: devRes.status, headers: h });
        }
      }
    } else {
      response = await apiHandler(request);
    }

    const now = Date.now();
    if (now - lastSweepAt > 10 * 60_000) {
      lastSweepAt = now;
      await mediaService.runCleanupSweep(now).catch(() => {});
      await hfDataSync.purgeExpiredIfNeeded(now).catch(() => {});
      const ringingCutoff = now - 60_000;
      const staleCalls = await db
        .queryAll(`SELECT id, callee_user_id FROM call_sessions WHERE call_mode = 'direct' AND state = 'ringing' AND started_at <= ?`, [
          ringingCutoff,
        ])
        .catch(() => []);
      for (const sc of staleCalls) {
        if (sc.callee_user_id) {
          await callService.updateDirectCall(sc.callee_user_id, sc.id, { state: 'missed', endReason: 'ring_timeout' }).catch(() => {});
        }
      }
    }

    await realtime.flushPendingEvents();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && hfDataSync.isConfigured() && hfDataSync.hasPendingChanges()) {
      await hfDataSync.flushPending().catch((err) => {
        if (config.hfDataStrict) throw err;
      });
    }

    return response;
  };
}

export async function createChatXServer(overrides = {}) {
  const { config, db, realtime, authEmulator, mediaService, callService, firestoreUsers, hfDataSync, apiHandler } =
    await initChatXRuntime(overrides);

  const publicRoot = path.join(PROJECT_ROOT, 'frontend/public');

  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://${req.headers.host || `${config.host}:${config.port}`}`;
      const fullUrl = new URL(req.url || '/', origin);

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }

      const hasBody = !['GET', 'HEAD'].includes((req.method || 'GET').toUpperCase());
      const bodyChunks = [];
      if (hasBody) {
        for await (const chunk of req) {
          bodyChunks.push(chunk);
        }
      }
      const webReq = new Request(fullUrl.toString(), {
        method: req.method,
        headers,
        body: hasBody ? Buffer.concat(bodyChunks) : undefined,
      });

      let response = null;
      if (authEmulator && fullUrl.pathname.startsWith('/_dev_auth/')) {
        if ((req.method || '').toUpperCase() === 'OPTIONS') {
          response = new Response(null, {
            status: 204,
            headers: {
              'Access-Control-Allow-Origin': config.corsOrigin || '*',
              'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
              'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            },
          });
        } else {
          const devRes = await authEmulator.handleRequest(webReq);
          const h = new Headers(devRes.headers);
          if (!h.has('Access-Control-Allow-Origin')) {
            h.set('Access-Control-Allow-Origin', config.corsOrigin || '*');
          }
          response = new Response(devRes.body, { status: devRes.status, headers: h });
        }
      } else if (fullUrl.pathname.startsWith('/api/')) {
        response = await apiHandler(webReq);
      } else {
        response = serveStaticAsset(publicRoot, fullUrl.pathname);
      }

      if (!response) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }

      const outHeaders = {};
      response.headers.forEach((v, k) => {
        outHeaders[k] = v;
      });
      res.writeHead(response.status, outHeaders);
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
      }
      res.end();
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', message: 'http_handler_error', error: String(err) }));
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Server error' } }));
    }
  });

  server.on('upgrade', (request, socket, head) => {
    realtime.handleUpgrade(request, socket, head);
  });

  // Periodic background scheduler for 24h image/status/HF cleanup & call ringing timeouts
  const cleanupTimer = setInterval(async () => {
    try {
      const now = Date.now();
      const sweep = await mediaService.runCleanupSweep(now);
      if (sweep.deletedExpired > 0 || sweep.deletedStatuses > 0) {
        await hfDataSync.syncNow('cloud_expiry_purge', now).catch(() => {});
      } else {
        await hfDataSync.purgeExpiredIfNeeded(now).catch(() => {});
      }
      const ringingTimeoutCutoff = now - 60_000;
      const staleCalls = await db.queryAll(
        `SELECT * FROM call_sessions WHERE call_mode = 'direct' AND state = 'ringing' AND started_at <= ?`,
        [ringingTimeoutCutoff],
      );
      for (const sc of staleCalls) {
        await callService.updateDirectCall(sc.callee_user_id, sc.id, { state: 'missed', endReason: 'ring_timeout' });
      }
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', message: 'scheduler_error', error: String(err) }));
    }
  }, overrides.cleanupIntervalMs || 60_000);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  return {
    config,
    db,
    server,
    realtime,
    authEmulator,
    mediaService,
    callService,
    firestoreUsers,
    hfDataSync,
    async start() {
      await hfDataSync.restoreIfEmpty();
      realtime.start();
      await new Promise((resolve) => server.listen(config.port, config.host, resolve));
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      if (!config.appBaseUrl) {
        config.appBaseUrl = `http://${config.host}:${port}`;
      }
      return { host: config.host, port, baseUrl: config.appBaseUrl };
    },
    async stop() {
      clearInterval(cleanupTimer);
      realtime.stop();
      await hfDataSync.flushPending().catch(() => {});
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}

function serveStaticAsset(publicRoot, reqPath) {
  let cleanPath = decodeURIComponent(reqPath.split('?')[0]);
  if (cleanPath === '/') cleanPath = '/index.html';
  const resolved = path.resolve(publicRoot, '.' + cleanPath);
  if (!resolved.startsWith(publicRoot)) {
    return new Response('Forbidden', { status: 403 });
  }

  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback for client routes (except missing asset files with extensions)
    if (path.extname(cleanPath)) {
      return new Response('Not Found', { status: 404 });
    }
    target = path.join(publicRoot, 'index.html');
  }

  const ext = path.extname(target).toLowerCase();
  const mime = STATIC_MIME[ext] || 'application/octet-stream';
  const data = fs.readFileSync(target);
  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=3600',
    },
  });
}

// Run directly when launched as CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createChatXServer();
  const info = await app.start();
  console.log(JSON.stringify({ level: 'info', message: 'chatx_server_started', ...info, authMode: app.config.authMode, storageMode: app.config.storageMode }));

  const shutdown = async () => {
    await app.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
