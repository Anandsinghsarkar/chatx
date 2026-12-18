import { FirebaseTokenVerifier } from '../../core/firebase-auth.js';
import { FirestoreUsersSync } from '../../core/firestore-users.js';
import { errorResponse } from '../../core/errors.js';
import { RateLimiter } from '../../core/rate-limit.js';
import { createApiRouter } from '../../core/router.js';
import { AdminService } from '../../core/services/admin-service.js';
import { AuthService } from '../../core/services/auth-service.js';
import { CallService } from '../../core/services/call-service.js';
import { ChatService } from '../../core/services/chat-service.js';
import { GroupService } from '../../core/services/group-service.js';
import { IdentityService } from '../../core/services/identity-service.js';
import { MediaService } from '../../core/services/media-service.js';
import { MessageService } from '../../core/services/message-service.js';
import { ProfileService } from '../../core/services/profile-service.js';
import { PushService } from '../../core/services/push-service.js';
import { SettingsService } from '../../core/services/settings-service.js';
import { StatusService } from '../../core/services/status-service.js';
import { SfuProvider } from '../../core/sfu/provider.js';
import { D1MediaStorageProvider } from '../../core/storage/d1.js';
import { attachDbMutationSync, HuggingFaceChatDataSync } from '../../core/storage/huggingface-data.js';
import { createStorageProvider } from '../../core/storage/provider.js';
import { D1Adapter } from './d1-adapter';
import { ConversationRoomDO, UserPresenceDO, type WorkerEnv } from './realtime-do';

export { ConversationRoomDO, UserPresenceDO };

const STATIC_MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function normalizeStaticAssetResponse(pathname: string, res: Response): Response {
  const dotIdx = pathname.lastIndexOf('.');
  const ext = dotIdx >= 0 ? pathname.slice(dotIdx).toLowerCase() : '.html';
  const expectedMime = STATIC_MIME_BY_EXT[ext];
  if (!expectedMime) return res;
  const current = (res.headers.get('content-type') || '').trim().toLowerCase();
  if (current && current !== 'application/octet-stream') {
    return res;
  }
  const headers = new Headers(res.headers);
  headers.set('Content-Type', expectedMime);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function buildWorkerRuntime(env: WorkerEnv, ctx?: ExecutionContext, requestUrl?: string) {
  const origin = requestUrl ? new URL(requestUrl).origin : '';
  const config = {
    appBaseUrl: origin,
    authMode: env.AUTH_MODE || 'firebase',
    firebaseProjectId: env.FIREBASE_PROJECT_ID || '',
    firebaseWebApiKey: env.FIREBASE_WEB_API_KEY || '',
    firestoreSyncEnabled:
      env.FIRESTORE_SYNC_ENABLED !== undefined
        ? env.FIRESTORE_SYNC_ENABLED === 'true'
        : Boolean(env.FIREBASE_PROJECT_ID),
    firestoreStrict: env.FIRESTORE_STRICT === 'true',
    firestoreDatabaseId: env.FIRESTORE_DATABASE_ID || '(default)',
    firebaseSaClientEmail: env.FIREBASE_SA_CLIENT_EMAIL || '',
    firebaseSaPrivateKey: env.FIREBASE_SA_PRIVATE_KEY || '',
    adminEmails: env.ADMIN_EMAILS || '',
    adminUids: env.ADMIN_UIDS || '',
    storageMode: env.STORAGE_MODE || 'huggingface',
    dbMode: 'cloudflare-d1',
    realtimeTransport: 'durable-objects',
    hfToken: env.HF_TOKEN || '',
    hfRepoId: env.HF_REPO_ID || '',
    hfRepoType: env.HF_REPO_TYPE || 'dataset',
    hfDataRepoId: env.HF_DATA_REPO_ID || env.HF_REPO_ID || '',
    hfDataRepoType: env.HF_DATA_REPO_TYPE || env.HF_REPO_TYPE || 'dataset',
    hfDataPrefix: env.HF_DATA_PREFIX || 'chatx_data',
    hfDataSyncEnabled:
      env.HF_DATA_SYNC_ENABLED !== undefined && env.HF_DATA_SYNC_ENABLED !== ''
        ? env.HF_DATA_SYNC_ENABLED === 'true'
        : Boolean(env.HF_TOKEN && (env.HF_DATA_REPO_ID || env.HF_REPO_ID)),
    hfDataStrict: env.HF_DATA_STRICT === 'true',
    hfDataRestoreOnBoot: false,
    hfDataDebounceMs: Number(env.HF_DATA_DEBOUNCE_MS || 3000),
    hfCloudRetentionHours: Number(env.HF_CLOUD_RETENTION_HOURS || 24),
    r2Bucket: env.MEDIA_BUCKET || null,
    mediaSigningSecret: env.MEDIA_SIGNING_SECRET || '',
    stunUrls: env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478',
    turnUrls: env.TURN_URLS || '',
    turnSharedSecret: env.TURN_SHARED_SECRET || '',
    turnTtlSeconds: Number(env.TURN_TTL_SECONDS || 3600),
    sfuProvider: env.SFU_PROVIDER || 'signaling-only',
    livekitUrl: env.LIVEKIT_URL || '',
    livekitApiKey: env.LIVEKIT_API_KEY || '',
    livekitApiSecret: env.LIVEKIT_API_SECRET || '',
    cfCallsAppId: env.CF_CALLS_APP_ID || '',
    cfCallsAppSecret: env.CF_CALLS_APP_SECRET || '',
    groupCallMaxParticipants: Number(env.GROUP_CALL_MAX_PARTICIPANTS || 16),
    vapidPublicKey: env.VAPID_PUBLIC_KEY || '',
    rateLimitWindowMs: Number(env.RATE_LIMIT_WINDOW_MS || 60_000),
    rateLimitMaxRequests: Number(env.RATE_LIMIT_MAX_REQUESTS || 120),
    corsOrigin: env.CORS_ORIGIN || '*',
  };

  const db = new D1Adapter(env.DB);
  const hfDataSync = new HuggingFaceChatDataSync({ db, config });
  if (hfDataSync.isConfigured()) {
    attachDbMutationSync(db, hfDataSync);
  }
  const tokenVerifier = new FirebaseTokenVerifier({
    mode: config.authMode as 'firebase' | 'dev-emulator',
    projectId: config.firebaseProjectId,
  });
  const d1FallbackStorage = new D1MediaStorageProvider(db);
  const storage = createStorageProvider(config, { d1Db: db });
  const sfuProvider = new SfuProvider(config);
  const rateLimiter = new RateLimiter(db, {
    windowMs: config.rateLimitWindowMs,
    maxRequests: config.rateLimitMaxRequests,
  });

  const realtime = {
    emitToUser(userId: string, payload: unknown) {
      const stub = env.USER_PRESENCE.getByName(userId);
      const promise = stub.pushEvent(payload);
      if (ctx) {
        ctx.waitUntil(promise);
      }
    },
  };

  const firestoreUsers = new FirestoreUsersSync(config);
  const authService = new AuthService({ db, config, firestoreUsers });
  const identityService = new IdentityService({ db, config });
  const mediaService = new MediaService({ db, storage, fallbackStorage: d1FallbackStorage, config });
  const profileService = new ProfileService({ db, identityService, mediaService, firestoreUsers });
  const pushService = new PushService({ db, realtime });
  const chatService = new ChatService({ db, profileService, mediaService, realtime });
  const messageService = new MessageService({ db, mediaService, pushService, realtime });
  const statusService = new StatusService({ db, mediaService, profileService });
  const groupService = new GroupService({ db, profileService, mediaService, pushService, realtime });
  const callService = new CallService({ db, config, sfuProvider, profileService, pushService, realtime });
  const settingsService = new SettingsService({ db });
  const adminService = new AdminService({ db, mediaService, realtime, config, sfuProvider, firestoreUsers });

  return {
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
  };
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    console.log(
      JSON.stringify({
        message: 'worker_request',
        method: request.method,
        path: url.pathname,
      }),
    );

    try {
      const runtime = buildWorkerRuntime(env, ctx, request.url);

      if (url.pathname === '/ws') {
        const token = url.searchParams.get('token') || '';
        const claims = await runtime.tokenVerifier.verifyIdToken(token);
        const user = await runtime.authService.resolveAuthenticatedUser(claims, {
          requireVerifiedEmail: true,
        });
        const stub = env.USER_PRESENCE.getByName(user.id);
        const forwardHeaders = new Headers(request.headers);
        forwardHeaders.set('X-ChatX-User-Id', String(user.id));
        return stub.fetch(new Request(request.url, { headers: forwardHeaders }));
      }

      if (url.pathname.startsWith('/api/') || url.pathname === '/downloads/ChatX-Android.apk') {
        const router = createApiRouter(runtime);
        return await router(request);
      }

      if (env.ASSETS) {
        let assetReq = request;
        let assetPath = url.pathname;
        if (assetPath === '/portal' || assetPath === '/portal/' || assetPath === '/download' || assetPath === '/download/') {
          const portalUrl = new URL('/portal.html', url.origin);
          assetReq = new Request(portalUrl.toString(), request);
          assetPath = '/portal.html';
        }
        const assetRes = await env.ASSETS.fetch(assetReq);
        return normalizeStaticAssetResponse(assetPath, assetRes);
      }
      return new Response('Not found', { status: 404 });
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'worker_error',
          path: url.pathname,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return errorResponse(err);
    }
  },

  async scheduled(controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    const runtime = buildWorkerRuntime(env, ctx);
    ctx.waitUntil(
      (async () => {
        const stats = await runtime.mediaService.runCleanupSweep(Date.now());
        if (runtime.hfDataSync?.isConfigured()) {
          await runtime.hfDataSync.syncNow('cron_cleanup_sync', Date.now()).catch(() => {});
        }
        const cutoff = Date.now() - 60_000;
        const staleCalls = await runtime.db.queryAll(
          `SELECT id, callee_user_id FROM call_sessions WHERE call_mode = 'direct' AND state = 'ringing' AND started_at <= ?`,
          [cutoff],
        );
        for (const sc of staleCalls) {
          await runtime.callService.updateDirectCall(String(sc.callee_user_id), String(sc.id), {
            state: 'missed',
            endReason: 'ring_timeout',
          });
        }
        console.log(
          JSON.stringify({
            message: 'cron_cleanup_complete',
            scheduledTime: controller.scheduledTime,
            stats,
          }),
        );
      })(),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
