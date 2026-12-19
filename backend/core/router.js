import { AppError, errorResponse, jsonResponse } from './errors.js';

/**
 * Runtime-agnostic ChatX REST API router.
 * Handles authentication, rate limiting, validation, and all domain endpoints.
 * Works identically on Cloudflare Workers and Node.js 24.
 */
export function createApiRouter(ctx) {
  const {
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
    firestoreUsers = null,
    hfDataSync = null,
    realtime = null,
  } = ctx;

  async function parseJson(request, maxBytes = 256 * 1024) {
    const cl = Number(request.headers.get('content-length') || 0);
    if (cl > maxBytes) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request payload too large.');
    }
    try {
      return await request.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Invalid JSON request body.');
    }
  }

  function extractBearer(request) {
    const authHeader = request.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    return authHeader.slice(7).trim();
  }

  async function requireAuth(request, { requireVerifiedEmail = true, allowMissingProfile = false } = {}) {
    const token = extractBearer(request);
    const claims = await tokenVerifier.verifyIdToken(token);
    const user = await authService.resolveAuthenticatedUser(claims, {
      requireVerifiedEmail,
      allowMissingProfile,
      idToken: token,
    });
    return { claims, user, token };
  }

  function actorKey(request, user = null) {
    if (user?.id) return user.id;
    return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';
  }

  const corsHeaders = {
    'Access-Control-Allow-Origin': config.corsOrigin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Media-Filename',
  };

  function withCors(response) {
    if (!response) return response;
    const h = new Headers(response.headers);
    for (const [k, v] of Object.entries(corsHeaders)) {
      if (!h.has(k)) h.set(k, v);
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: h,
    });
  }

  async function routeRequest(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    try {
      // ------------------------------------------------------------------
      // Public Configuration & Health (NEVER exposes secrets!)
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/health') {
        await db.queryOne('SELECT 1 AS ok');
        return jsonResponse({
          ok: true,
          app: 'ChatX',
          authMode: config.authMode,
          storageMode: config.storageMode,
          mediaBackend: mediaService?.storage?.name || config.storageMode,
          mediaConfigured: Boolean(mediaService?.storage?.configured !== false),
          dbMode: config.dbMode || 'sqlite',
          realtimeTransport: config.realtimeTransport || 'websocket',
          sfu: sfuProvider.getStatus(),
          firestore: firestoreUsers ? firestoreUsers.getStatus() : { enabled: false },
          huggingfaceData: hfDataSync ? hfDataSync.getStatus() : { enabled: false },
          timestamp: Date.now(),
        });
      }

      if (method === 'GET' && path === '/api/public-config') {
        return jsonResponse({
          appName: 'ChatX',
          chatmailDomain: 'chatx',
          authMode: config.authMode,
          dbMode: config.dbMode || 'sqlite',
          realtimeTransport: config.realtimeTransport || 'websocket',
          firebase: {
            configured: Boolean(config.firebaseProjectId && config.firebaseWebApiKey),
            projectId: config.firebaseProjectId || null,
            apiKey: config.firebaseWebApiKey || null,
            firestore: firestoreUsers ? firestoreUsers.getStatus() : { enabled: false },
          },
          storage: {
            mode: config.storageMode,
            mediaBackend: mediaService?.storage?.name || config.storageMode,
            mediaUploadConfigured: Boolean(mediaService?.storage?.configured !== false),
            chatDataBackupEnabled: Boolean(hfDataSync?.isConfigured()),
            chatDataBackend: hfDataSync?.isConfigured() ? 'huggingface-dataset' : 'sqlite',
            maxImageBytes: 5 * 1024 * 1024,
            allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
            expiryHours: 24,
          },
          calls: {
            turnConfigured: Boolean(config.turnUrls && config.turnSharedSecret),
            sfu: sfuProvider.getStatus(),
          },
          vapidPublicKey: config.vapidPublicKey || null,
          appDownload: {
            androidApkUrl: config.appApkUrl || '/downloads/ChatX-Android.apk',
            version: '2.0.0',
            sizeBytes: 72440677,
            minAndroid: 'Android 8.0 (API 26)',
            maxAndroid: 'Android 16 (API 36)',
          },
        });
      }

      if (method === 'GET' && path === '/api/app/download-info') {
        return jsonResponse({
          appName: 'ChatX',
          version: '2.0.0',
          platform: 'android',
          packageId: 'com.anand.chatx',
          minAndroid: 'Android 8.0 (API 26)',
          maxAndroid: 'Android 16 (API 36)',
          apkUrl: config.appApkUrl || '/downloads/ChatX-Android.apk',
          directApkUrl: 'https://github.com/Anandsinghsarkar/chatx/raw/main/frontend/public/downloads/ChatX-Android.apk',
          fileName: 'ChatX-Android-v2.0.0.apk',
          sizeBytes: 72440677,
          ready: true,
        });
      }

      if ((method === 'GET' || method === 'HEAD') && (path === '/downloads/ChatX-Android.apk' || path === '/api/download')) {
        const githubApkUrl = 'https://github.com/Anandsinghsarkar/chatx/raw/main/frontend/public/downloads/ChatX-Android.apk';
        const apkMeta = {
          appName: 'ChatX',
          version: '2.0.0',
          packageId: 'com.anand.chatx',
          minAndroid: 'Android 8.0 (API 26)',
          maxAndroid: 'Android 16 (API 36)',
          fileName: 'ChatX-Android-v2.0.0.apk',
          sizeBytes: 72440677,
          downloadUrl: '/downloads/ChatX-Android.apk',
          directApkUrl: githubApkUrl,
          ready: true,
        };
        const buildApkHeaders = (contentLength = null) => {
          const h = new Headers({
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Disposition': 'attachment; filename="ChatX-Android-v2.0.0.apk"',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'public, max-age=300',
          });
          if (contentLength) h.set('Content-Length', String(contentLength));
          return h;
        };
        if (url.searchParams.get('info') === '1') {
          return jsonResponse(apkMeta);
        }
        if (method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: buildApkHeaders(apkMeta.sizeBytes),
          });
        }
        if (config.hfToken) {
          const repoId = config.hfRepoId || 'CyberNothing/Chatx';
          const repoType = config.hfRepoType || 'dataset';
          const plural = repoType === 'model' ? 'models' : `${repoType}s`;
          const base =
            repoType === 'model'
              ? `${config.hfApiBaseUrl || 'https://huggingface.co'}/${repoId}/resolve/main`
              : `${config.hfApiBaseUrl || 'https://huggingface.co'}/${plural}/${repoId}/resolve/main`;
          const targetUrl = `${base}/chatx_releases/ChatX-Android-v2.0.0.apk`;

          try {
            const probe = await fetch(targetUrl, {
              method: 'GET',
              headers: { Authorization: `Bearer ${config.hfToken}` },
              redirect: 'manual',
            });
            if (probe.status >= 300 && probe.status < 400) {
              const location = probe.headers.get('location');
              if (location) {
                const signedUrl = new URL(location, targetUrl).toString();
                const signedRes = await fetch(signedUrl, { redirect: 'follow' }).catch(() => null);
                if (signedRes?.ok && signedRes.body) {
                  return new Response(signedRes.body, {
                    status: 200,
                    headers: buildApkHeaders(signedRes.headers.get('content-length')),
                  });
                }
                return new Response(null, {
                  status: 302,
                  headers: {
                    Location: signedUrl,
                    'Cache-Control': 'no-store',
                    'Referrer-Policy': 'no-referrer',
                  },
                });
              }
            }
            if (probe.ok && probe.body) {
              return new Response(probe.body, {
                status: 200,
                headers: buildApkHeaders(probe.headers.get('content-length')),
              });
            }
          } catch {
            // Fall through to public GitHub release mirror
          }
        }
        try {
          const ghRes = await fetch(githubApkUrl, { redirect: 'follow' });
          if (ghRes.ok && ghRes.body) {
            return new Response(ghRes.body, {
              status: 200,
              headers: buildApkHeaders(ghRes.headers.get('content-length') || apkMeta.sizeBytes),
            });
          }
        } catch {
          // Fall back to direct redirect
        }
        return new Response(null, {
          status: 302,
          headers: {
            Location: githubApkUrl,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          },
        });
      }

      if (method === 'GET' && path === '/api/internal/cleanup') {
        if (config.cronSecret) {
          const bearer = extractBearer(request);
          if (bearer !== config.cronSecret) {
            throw new AppError(401, 'UNAUTHORIZED', 'Invalid cleanup authorization.');
          }
        }
        const now = Date.now();
        const sweep = await mediaService.runCleanupSweep(now);
        await db.execute('DELETE FROM realtime_events WHERE expires_at <= ?', [now]).catch(() => {});
        const hfPurge = hfDataSync
          ? sweep.deletedExpired > 0 || sweep.deletedStatuses > 0
            ? await hfDataSync.syncNow('cloud_expiry_purge', now)
            : await hfDataSync.purgeExpiredIfNeeded(now)
          : { skipped: true };
        return jsonResponse({ ok: true, sweep, hfPurge, timestamp: now });
      }

      // Username availability check (publicly rate-limited or authenticated)
      if (method === 'GET' && path === '/api/identity/check-username') {
        await rateLimiter.consume('username-check', actorKey(request), 40, 60_000);
        const token = extractBearer(request);
        let currentUserId = null;
        if (token) {
          try {
            const claims = await tokenVerifier.verifyIdToken(token);
            const u = await authService.resolveAuthenticatedUser(claims, {
              requireVerifiedEmail: false,
              allowMissingProfile: true,
            });
            currentUserId = u?.id || null;
          } catch {
            // ignore optional token
          }
        }
        const username = url.searchParams.get('username') || '';
        return jsonResponse(await identityService.checkUsernameAvailability(username, currentUserId));
      }

      // ------------------------------------------------------------------
      // Media Download (supports short-lived HMAC signed URL or Bearer auth)
      // ------------------------------------------------------------------
      const mediaDownloadMatch = path.match(/^\/api\/media\/([^/]+)\/download$/);
      if (method === 'GET' && mediaDownloadMatch) {
        const mediaId = decodeURIComponent(mediaDownloadMatch[1]);
        let authUserId = null;
        const token = extractBearer(request);
        if (token) {
          const claims = await tokenVerifier.verifyIdToken(token);
          const u = await authService.resolveAuthenticatedUser(claims, { requireVerifiedEmail: true });
          authUserId = u.id;
        }
        return await mediaService.downloadMediaStream(mediaId, {
          authUserId,
          queryUid: url.searchParams.get('uid'),
          queryExp: url.searchParams.get('exp'),
          querySig: url.searchParams.get('sig'),
        });
      }

      // ------------------------------------------------------------------
      // Auth Bootstrap, Registration & Session Endpoints
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/auth/session') {
        const { claims, token } = await requireAuth(request, {
          requireVerifiedEmail: false,
          allowMissingProfile: true,
        });
        return jsonResponse(await authService.getSessionState(claims, token));
      }

      if (method === 'POST' && path === '/api/auth/register') {
        await rateLimiter.consume('auth-register', actorKey(request), 20, 60_000);
        const { claims, token } = await requireAuth(request, {
          requireVerifiedEmail: false,
          allowMissingProfile: true,
        });
        const body = await parseJson(request);
        return jsonResponse(await authService.registerAccount(claims, body, token), 201);
      }

      if (method === 'POST' && path === '/api/auth/devices') {
        const { user } = await requireAuth(request, { requireVerifiedEmail: true });
        const body = await parseJson(request);
        return jsonResponse(await authService.registerDeviceSession(user.id, body), 201);
      }

      if (method === 'POST' && path === '/api/auth/logout') {
        const { user } = await requireAuth(request, { requireVerifiedEmail: false, allowMissingProfile: true });
        const body = await parseJson(request).catch(() => ({}));
        if (!user) return jsonResponse({ loggedOut: true });
        return jsonResponse(await authService.logoutDevice(user.id, body.sessionId || null));
      }

      if (method === 'DELETE' && path === '/api/auth/account') {
        const { user, token } = await requireAuth(request, { requireVerifiedEmail: false });
        return jsonResponse(await authService.deleteAccount(user.id, token));
      }

      // ------------------------------------------------------------------
      // Protected Routes (Verified Email Required)
      // ------------------------------------------------------------------
      const { user, token: authToken } = await requireAuth(request, { requireVerifiedEmail: true });
      await rateLimiter.consume('api', user.id);
      if (config.realtimeTransport === 'http-sync') {
        await authService.touchHttpPresence(user.id).catch(() => {});
      }

      // Profile & Identity
      if (method === 'GET' && path === '/api/profile/me') {
        const pub = await profileService.getPublicProfile(user.id, user.id);
        return jsonResponse({
          ...pub,
          privateEmail: user.email,
          phoneNumber: user.phone_number,
          emailVerified: Boolean(user.email_verified),
          role: user.role,
          firestore: firestoreUsers ? firestoreUsers.getStatus() : { enabled: false },
        });
      }

      if (method === 'PATCH' && path === '/api/profile/me') {
        const body = await parseJson(request);
        return jsonResponse(await profileService.updateProfile(user.id, body, authToken));
      }

      if (method === 'GET' && path === '/api/users/search') {
        const q = url.searchParams.get('q') || '';
        const limit = url.searchParams.get('limit') || 25;
        return jsonResponse({ users: await profileService.searchUsers(user.id, q, limit) });
      }

      if (method === 'GET' && path === '/api/users/qr-resolve') {
        const code = url.searchParams.get('code') || '';
        return jsonResponse({ user: await profileService.resolveQrTarget(user.id, code) });
      }

      const userMatch = path.match(/^\/api\/users\/([^/]+)$/);
      if (method === 'GET' && userMatch) {
        return jsonResponse({ user: await profileService.getPublicProfile(user.id, decodeURIComponent(userMatch[1])) });
      }

      const blockMatch = path.match(/^\/api\/users\/([^/]+)\/block$/);
      if (blockMatch && method === 'POST') {
        const body = await parseJson(request).catch(() => ({}));
        return jsonResponse(await profileService.blockUser(user.id, decodeURIComponent(blockMatch[1]), body.reason));
      }
      if (blockMatch && method === 'DELETE') {
        return jsonResponse(await profileService.unblockUser(user.id, decodeURIComponent(blockMatch[1])));
      }

      if (method === 'GET' && path === '/api/privacy/blocked') {
        return jsonResponse({ blockedUsers: await profileService.listBlockedUsers(user.id) });
      }

      if (method === 'POST' && path === '/api/reports') {
        const body = await parseJson(request);
        return jsonResponse(await profileService.createReport(user.id, body), 201);
      }

      // ------------------------------------------------------------------
      // Media Upload (multipart/form-data OR raw binary with headers)
      // ------------------------------------------------------------------
      if (method === 'POST' && path === '/api/media/upload') {
        await rateLimiter.consume('media-upload', user.id, 30, 60_000);
        const contentType = request.headers.get('content-type') || '';
        let bytes;
        let declaredMime;
        let filename;
        let purpose = url.searchParams.get('purpose') || 'chat_image';
        let conversationId = url.searchParams.get('conversationId') || null;

        if (contentType.includes('multipart/form-data')) {
          const form = await request.formData();
          const file = form.get('file');
          if (!file || typeof file === 'string') {
            throw new AppError(400, 'FILE_REQUIRED', 'Image file field "file" is required.');
          }
          purpose = String(form.get('purpose') || purpose);
          conversationId = form.get('conversationId') ? String(form.get('conversationId')) : conversationId;
          filename = file.name || 'image.jpg';
          declaredMime = file.type;
          if (file.size > 5 * 1024 * 1024) {
            throw new AppError(413, 'FILE_TOO_LARGE', 'Image exceeds the maximum allowed size of 5 MB.');
          }
          bytes = new Uint8Array(await file.arrayBuffer());
        } else {
          const len = Number(request.headers.get('content-length') || 0);
          if (len > 5 * 1024 * 1024) {
            throw new AppError(413, 'FILE_TOO_LARGE', 'Image exceeds the maximum allowed size of 5 MB.');
          }
          declaredMime = contentType;
          filename = request.headers.get('x-media-filename') || 'image.jpg';
          const buf = await request.arrayBuffer();
          bytes = new Uint8Array(buf);
        }

        const uploaded = await mediaService.uploadImage(user.id, {
          bytes,
          declaredMime,
          filename,
          purpose,
          conversationId,
        });
        return jsonResponse(uploaded, 201);
      }

      // ------------------------------------------------------------------
      // Conversations & Chat Operations
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/conversations') {
        const filter = url.searchParams.get('filter') || 'all';
        const q = url.searchParams.get('q') || '';
        return jsonResponse({ conversations: await chatService.listConversations(user.id, { filter, q }) });
      }

      if (method === 'POST' && path === '/api/conversations/direct') {
        const body = await parseJson(request);
        return jsonResponse(
          { conversation: await chatService.getOrCreateDirectConversation(user.id, body.targetUserId) },
          201,
        );
      }

      const convDetailMatch = path.match(/^\/api\/conversations\/([^/]+)$/);
      if (convDetailMatch && method === 'GET') {
        return jsonResponse({
          conversation: await chatService.getConversationDetail(user.id, decodeURIComponent(convDetailMatch[1])),
        });
      }
      if (convDetailMatch && method === 'DELETE') {
        return jsonResponse(await chatService.deleteChatForMe(user.id, decodeURIComponent(convDetailMatch[1])));
      }

      const convActionMatch = path.match(/^\/api\/conversations\/([^/]+)\/(pin|favorite|archive|mute|clear|read|typing|disappearing|export)$/);
      if (convActionMatch) {
        const convId = decodeURIComponent(convActionMatch[1]);
        const action = convActionMatch[2];
        if (action === 'export' && method === 'GET') {
          const exp = await chatService.exportChatTxt(user.id, convId);
          return new Response(exp.content, {
            status: 200,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Disposition': `attachment; filename="${exp.filename}"`,
              'Cache-Control': 'no-store',
            },
          });
        }
        if (method === 'POST' || method === 'PUT') {
          const body = await parseJson(request).catch(() => ({}));
          if (action === 'pin') return jsonResponse(await chatService.setPinned(user.id, convId, body.enabled !== false));
          if (action === 'favorite') return jsonResponse(await chatService.setFavorite(user.id, convId, body.enabled !== false));
          if (action === 'archive') return jsonResponse(await chatService.setArchived(user.id, convId, body.enabled !== false));
          if (action === 'mute') return jsonResponse(await chatService.setMuted(user.id, convId, body.enabled !== false, body.durationMs));
          if (action === 'clear') return jsonResponse(await chatService.clearChat(user.id, convId));
          if (action === 'read') return jsonResponse(await messageService.markConversationRead(user.id, convId));
          if (action === 'typing') return jsonResponse(await messageService.setTyping(user.id, convId, Boolean(body.isTyping)));
          if (action === 'disappearing') return jsonResponse(await messageService.setDisappearingTimer(user.id, convId, body.seconds));
        }
      }

      // Messages in a conversation
      const convMsgsMatch = path.match(/^\/api\/conversations\/([^/]+)\/messages$/);
      if (convMsgsMatch) {
        const convId = decodeURIComponent(convMsgsMatch[1]);
        if (method === 'GET') {
          return jsonResponse(
            await messageService.listMessages(user.id, convId, {
              before: url.searchParams.get('before'),
              limit: url.searchParams.get('limit'),
              q: url.searchParams.get('q'),
            }),
          );
        }
        if (method === 'POST') {
          const body = await parseJson(request);
          return jsonResponse({ message: await messageService.sendMessage(user.id, convId, body) }, 201);
        }
      }

      const convPinMsgMatch = path.match(/^\/api\/conversations\/([^/]+)\/messages\/([^/]+)\/pin$/);
      if (convPinMsgMatch && method === 'POST') {
        const body = await parseJson(request).catch(() => ({}));
        return jsonResponse(
          await messageService.togglePinMessage(
            user.id,
            decodeURIComponent(convPinMsgMatch[1]),
            decodeURIComponent(convPinMsgMatch[2]),
            body.pinned !== false,
          ),
        );
      }

      // Message-level operations
      if (method === 'GET' && path === '/api/messages/starred') {
        return jsonResponse({ messages: await messageService.listStarredMessages(user.id) });
      }

      const msgMatch = path.match(/^\/api\/messages\/([^/]+)$/);
      if (msgMatch && method === 'PATCH') {
        const body = await parseJson(request);
        return jsonResponse(await messageService.editMessage(user.id, decodeURIComponent(msgMatch[1]), body.body));
      }
      if (msgMatch && method === 'DELETE') {
        const mode = url.searchParams.get('mode') || 'me';
        return jsonResponse(await messageService.deleteMessage(user.id, decodeURIComponent(msgMatch[1]), mode));
      }

      const msgSubMatch = path.match(/^\/api\/messages\/([^/]+)\/(react|forward|star)$/);
      if (msgSubMatch && method === 'POST') {
        const messageId = decodeURIComponent(msgSubMatch[1]);
        const op = msgSubMatch[2];
        const body = await parseJson(request);
        if (op === 'react') return jsonResponse(await messageService.setReaction(user.id, messageId, body.emoji));
        if (op === 'forward') return jsonResponse({ messages: await messageService.forwardMessage(user.id, messageId, body.targetConversationIds) });
        if (op === 'star') return jsonResponse(await messageService.toggleStarMessage(user.id, messageId, body.starred !== false));
      }

      // ------------------------------------------------------------------
      // Groups & Invitations
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/groups') {
        return jsonResponse({ groups: await groupService.listMyGroups(user.id, url.searchParams.get('q') || '') });
      }
      if (method === 'POST' && path === '/api/groups') {
        const body = await parseJson(request);
        return jsonResponse(await groupService.createGroup(user.id, body), 201);
      }

      if (method === 'GET' && path === '/api/groups/invitations') {
        return jsonResponse({ invitations: await groupService.listMyInvitations(user.id) });
      }

      const invRespondMatch = path.match(/^\/api\/groups\/invitations\/([^/]+)\/(accept|decline)$/);
      if (invRespondMatch && method === 'POST') {
        return jsonResponse(
          await groupService.respondToInvitation(user.id, decodeURIComponent(invRespondMatch[1]), invRespondMatch[2] === 'accept'),
        );
      }

      const groupMatch = path.match(/^\/api\/groups\/([^/]+)$/);
      if (groupMatch) {
        const gid = decodeURIComponent(groupMatch[1]);
        if (method === 'GET') return jsonResponse({ group: await groupService.getGroupProfile(user.id, gid) });
        if (method === 'PATCH') {
          const body = await parseJson(request);
          return jsonResponse({ group: await groupService.updateGroup(user.id, gid, body) });
        }
        if (method === 'DELETE') return jsonResponse(await groupService.deleteGroup(user.id, gid));
      }

      const groupMembersMatch = path.match(/^\/api\/groups\/([^/]+)\/(members|invitations|leave)$/);
      if (groupMembersMatch) {
        const gid = decodeURIComponent(groupMembersMatch[1]);
        const sub = groupMembersMatch[2];
        if (sub === 'leave' && method === 'POST') {
          return jsonResponse(await groupService.leaveGroup(user.id, gid));
        }
        if (sub === 'members' && method === 'POST') {
          const body = await parseJson(request);
          return jsonResponse(await groupService.addOrInviteMember(user.id, gid, body.userId, { mode: 'direct' }), 201);
        }
        if (sub === 'invitations' && method === 'POST') {
          const body = await parseJson(request);
          return jsonResponse(await groupService.addOrInviteMember(user.id, gid, body.userId, { mode: 'invite' }), 201);
        }
      }

      const groupMemberTargetMatch = path.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)$/);
      if (groupMemberTargetMatch) {
        const gid = decodeURIComponent(groupMemberTargetMatch[1]);
        const tid = decodeURIComponent(groupMemberTargetMatch[2]);
        if (method === 'PATCH') {
          const body = await parseJson(request);
          return jsonResponse(await groupService.setMemberRole(user.id, gid, tid, body.role));
        }
        if (method === 'DELETE') {
          return jsonResponse(await groupService.removeMember(user.id, gid, tid));
        }
      }

      // ------------------------------------------------------------------
      // Status Updates
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/statuses') {
        return jsonResponse(await statusService.getStatusFeed(user.id));
      }
      if (method === 'POST' && path === '/api/statuses') {
        const body = await parseJson(request);
        return jsonResponse({ status: await statusService.createStatus(user.id, body) }, 201);
      }

      const statusMatch = path.match(/^\/api\/statuses\/([^/]+)$/);
      if (statusMatch && method === 'DELETE') {
        return jsonResponse(await statusService.deleteStatus(user.id, decodeURIComponent(statusMatch[1])));
      }

      const statusViewMatch = path.match(/^\/api\/statuses\/([^/]+)\/view$/);
      if (statusViewMatch && method === 'POST') {
        return jsonResponse(await statusService.markViewed(user.id, decodeURIComponent(statusViewMatch[1])));
      }

      const statusMuteMatch = path.match(/^\/api\/statuses\/users\/([^/]+)\/mute$/);
      if (statusMuteMatch && method === 'POST') {
        const body = await parseJson(request).catch(() => ({}));
        return jsonResponse(await statusService.setMuteStatusUser(user.id, decodeURIComponent(statusMuteMatch[1]), body.muted !== false));
      }

      // ------------------------------------------------------------------
      // Calls (1-to-1 WebRTC + Group SFU + Call History)
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/calls/ice-servers') {
        return jsonResponse(await callService.getIceConfiguration(user.id));
      }

      if (method === 'GET' && path === '/api/realtime/poll') {
        const now = Date.now();
        const afterId = Math.max(0, Number(url.searchParams.get('afterId') || 0));
        await db.execute('DELETE FROM realtime_events WHERE expires_at <= ?', [now]).catch(() => {});
        const rows =
          afterId > 0
            ? await db.queryAll(
                `SELECT id, event_type, payload_json, created_at
                 FROM realtime_events
                 WHERE target_user_id = ? AND id > ? AND expires_at > ?
                 ORDER BY id ASC LIMIT 60`,
                [user.id, afterId, now],
              )
            : await db.queryAll(
                `SELECT id, event_type, payload_json, created_at
                 FROM realtime_events
                 WHERE target_user_id = ? AND created_at >= ? AND expires_at > ?
                 ORDER BY id ASC LIMIT 60`,
                [user.id, now - 25_000, now],
              );

        const events = [];
        let nextCursor = afterId;
        for (const row of rows) {
          if (Number(row.id) > nextCursor) nextCursor = Number(row.id);
          try {
            const parsed = JSON.parse(row.payload_json);
            if (parsed && typeof parsed === 'object') {
              events.push(parsed);
            }
          } catch {
            // ignore corrupt event
          }
        }
        return jsonResponse({ events, nextCursor, serverTime: now });
      }

      if (method === 'POST' && path === '/api/realtime/event') {
        const body = await parseJson(request);
        const type = String(body.type || '');
        if (type === 'call.signal' && body.targetUserId && body.callId && realtime) {
          realtime.emitToUser(String(body.targetUserId), {
            type: 'call.signal',
            callId: String(body.callId),
            fromUserId: user.id,
            signalType: body.signalType,
            payload: body.payload,
          });
          return jsonResponse({ ok: true });
        }
        if (type === 'presence.heartbeat' || type === 'presence.state') {
          await authService.touchHttpPresence(user.id).catch(() => {});
          return jsonResponse({ ok: true, serverTime: Date.now() });
        }
        return jsonResponse({ ok: false }, 400);
      }

      if (method === 'GET' && path === '/api/calls/incoming') {
        return jsonResponse({ calls: await callService.listIncomingCalls(user.id) });
      }

      if (method === 'GET' && path === '/api/calls/history') {
        const filter = url.searchParams.get('filter') || 'all';
        return jsonResponse({ history: await callService.listCallHistory(user.id, filter) });
      }
      if (method === 'DELETE' && path === '/api/calls/history') {
        return jsonResponse(await callService.clearCallHistory(user.id));
      }

      if (method === 'POST' && path === '/api/calls/direct') {
        const body = await parseJson(request);
        return jsonResponse({ call: await callService.initiateDirectCall(user.id, body) }, 201);
      }

      const directCallMatch = path.match(/^\/api\/calls\/direct\/([^/]+)\/(respond|state|signal)$/);
      if (directCallMatch && method === 'POST') {
        const callId = decodeURIComponent(directCallMatch[1]);
        const op = directCallMatch[2];
        const body = await parseJson(request);
        if (op === 'respond') return jsonResponse(await callService.respondDirectCall(user.id, callId, body));
        if (op === 'state') return jsonResponse(await callService.updateDirectCall(user.id, callId, body));
        if (op === 'signal') return jsonResponse(await callService.relaySignal(user.id, callId, body));
      }

      if (method === 'POST' && path === '/api/calls/group') {
        const body = await parseJson(request);
        return jsonResponse({ call: await callService.createOrJoinGroupCall(user.id, body) }, 201);
      }

      const groupCallPartMatch = path.match(/^\/api\/calls\/group\/([^/]+)\/participant$/);
      if (groupCallPartMatch && method === 'POST') {
        const body = await parseJson(request);
        return jsonResponse(await callService.updateGroupParticipant(user.id, decodeURIComponent(groupCallPartMatch[1]), body));
      }

      // ------------------------------------------------------------------
      // Settings & Privacy
      // ------------------------------------------------------------------
      if (method === 'GET' && path === '/api/settings') {
        return jsonResponse(await settingsService.getAllSettings(user.id));
      }
      if (method === 'PATCH' && path === '/api/settings/privacy') {
        return jsonResponse({ privacy: await settingsService.updatePrivacy(user.id, await parseJson(request)) });
      }
      if (method === 'PATCH' && path === '/api/settings/app') {
        return jsonResponse({ app: await settingsService.updateAppSettings(user.id, await parseJson(request)) });
      }
      if (method === 'PATCH' && path === '/api/settings/notifications') {
        return jsonResponse({ notifications: await settingsService.updateNotificationPreferences(user.id, await parseJson(request)) });
      }

      // ------------------------------------------------------------------
      // Admin & Moderation (Strictly Role-Gated)
      // ------------------------------------------------------------------
      if (path.startsWith('/api/admin/')) {
        if (method === 'GET' && path === '/api/admin/health') {
          return jsonResponse(await adminService.getSystemHealth(user));
        }
        if (method === 'GET' && path === '/api/admin/users') {
          return jsonResponse(
            await adminService.listUsers(user, {
              q: url.searchParams.get('q') || '',
              status: url.searchParams.get('status') || 'all',
              role: url.searchParams.get('role') || 'all',
              limit: url.searchParams.get('limit') || 50,
              offset: url.searchParams.get('offset') || 0,
            }),
          );
        }
        const adminUserMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
        if (adminUserMatch && method === 'GET') {
          return jsonResponse(await adminService.getUserDetail(user, decodeURIComponent(adminUserMatch[1])));
        }
        if (adminUserMatch && method === 'PATCH') {
          return jsonResponse(await adminService.updateUser(user, decodeURIComponent(adminUserMatch[1]), await parseJson(request)));
        }
        if (adminUserMatch && method === 'DELETE') {
          return jsonResponse(await adminService.deleteUserAccount(user, decodeURIComponent(adminUserMatch[1])));
        }
        const revokeMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/revoke-sessions$/);
        if (revokeMatch && method === 'POST') {
          return jsonResponse(await adminService.revokeUserSessions(user, decodeURIComponent(revokeMatch[1])));
        }
        const suspMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/suspension$/);
        if (suspMatch && method === 'POST') {
          return jsonResponse(await adminService.setUserSuspension(user, decodeURIComponent(suspMatch[1]), await parseJson(request)));
        }
        if (method === 'GET' && path === '/api/admin/audit-logs') {
          return jsonResponse({ logs: await adminService.listAuditLogs(user, url.searchParams.get('limit') || 60) });
        }
        if (method === 'GET' && path === '/api/admin/reports') {
          return jsonResponse({ reports: await adminService.listReports(user, url.searchParams.get('status') || '') });
        }
        const repMatch = path.match(/^\/api\/admin\/reports\/([^/]+)$/);
        if (repMatch && method === 'PATCH') {
          return jsonResponse(await adminService.updateReport(user, decodeURIComponent(repMatch[1]), await parseJson(request)));
        }
        if (method === 'GET' && path === '/api/admin/jobs') {
          return jsonResponse({ jobs: await adminService.listExpiryJobs(user) });
        }
        if (method === 'POST' && path === '/api/admin/jobs/run-cleanup') {
          return jsonResponse({ stats: await adminService.runCleanupNow(user) });
        }
        if (method === 'POST' && path === '/api/admin/hf-sync') {
          return jsonResponse({ sync: await adminService.syncHuggingFaceNow(user) });
        }
        if (method === 'PUT' && path === '/api/admin/config') {
          const body = await parseJson(request);
          return jsonResponse(await adminService.updateFeatureConfig(user, body.key, body.value));
        }
      }

      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'API route not found.' } }, 404);
    } catch (err) {
      return errorResponse(err);
    }
  }

  return async function handleApiRequest(request) {
    if (request.method.toUpperCase() === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    return withCors(await routeRequest(request));
  };
}
