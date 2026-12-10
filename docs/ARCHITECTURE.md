# ChatX Architecture & Security Model

## System Architecture

```
+-------------------------------------------------------------------+
| Clients: Web PWA | Android (Capacitor) | iOS (Capacitor) | Desktop|
+-------------------------------------------------------------------+
         | HTTPS REST           | WSS Realtime         | WebRTC DTLS-SRTP
         v                      v                      v
+------------------------+  +---------------------+  +--------------+
| Cloudflare Workers API |  | Durable Objects     |  | TURN + SFU   |
| (backend/core/router)  |  | UserPresenceDO      |  | (coturn /    |
|  - Firebase RS256 JWT  |  | ConversationRoomDO  |  |  LiveKit /   |
|  - Validation & RBAC   |  | (Hibernation WS)    |  |  CF Calls)   |
+------------------------+  +---------------------+  +--------------+
         |                               |
         v                               v
+------------------------+  +---------------------------------------+
| Cloudflare D1 (SQLite) |  | Private Hugging Face Repo (24h TTL)   |
| 29+ tables w/ FKs      |  | Proxied & signed by backend           |
+------------------------+  +---------------------------------------+
```

### Dual-Runtime Core (`backend/core/`) & Firebase Auth + Cloud Firestore User Sync
The entire backend domain, SQL queries, validation, Firebase RS256 verification, Cloud Firestore user sync (`backend/core/firestore-users.js`), rate limiter, storage providers, SFU token signer, and API router live in `backend/core/`.
- **Firebase Auth + Cloud Firestore Users Sync**: Firebase Authentication handles Email/Password identity, and [firestore-users.js](file:///home/cobra/.gemini/antigravity/scratch/chatx/backend/core/firestore-users.js) syncs private user metadata (`users_private/{firebaseUid}`), public profiles (`users_public/{userId}`), and permanent ChatMail reservations (`chatmail_reservations/{chatmail}`) to Cloud Firestore via authenticated v1 REST calls protected by [firestore.rules](file:///home/cobra/.gemini/antigravity/scratch/chatx/firestore.rules).
- **Production Edge Runtime (`backend/worker/src/index.ts`)**: Runs on Cloudflare Workers + Cloudflare D1 (`D1Adapter`) + Durable Objects (`UserPresenceDO`, `ConversationRoomDO`) + Cron Trigger (`*/5 * * * *`).
- **Self-Contained Local Runtime (`backend/node/server.mjs`)**: Runs on Node.js 24+ using `node:sqlite` (`NodeSqliteAdapter`), an RFC 6455 WebSocket Hub (`RealtimeHub`), and a background cleanup scheduler — ensuring identical behavior locally and in automated integration tests without external network dependencies.

## Encryption & Transport Security Model

ChatX implements **transport and server-side security**, NOT zero-knowledge end-to-end encryption (E2EE):
1. **In Transit**: All REST API requests use HTTPS (TLS 1.2/1.3); realtime WebSockets use WSS; 1-to-1 and SFU call media uses mandatory WebRTC **DTLS-SRTP** encryption.
2. **Authentication**: Firebase Authentication issues RS256 JWT ID tokens verified on every backend HTTP & WebSocket request using Google's public JWKS via Web Crypto `crypto.subtle.verify`. Email verification is strictly enforced before granting access to application data.
3. **Media Privacy**: Uploaded images (`JPG`/`JPEG`/`PNG`/`WEBP` <= 5 MB) are validated by binary magic bytes, stored inside a **private** Hugging Face repository (or private Cloudflare R2 bucket), never exposed via direct public bucket URLs, and served only via short-lived HMAC-SHA256 signed download URLs (`timingSafeEqual`) after membership authorization.
4. **At Rest**: Relational data in Cloudflare D1 / SQLite and media objects in private Hugging Face / R2 storage are protected by provider encryption at rest and backend authorization checks. Server-side features (message search, TXT export, moderation reports, and 24-hour expiry sweeping) operate on server-accessible metadata/text.

## External Provider Quotas, Costs & Limits

| Component | Free-Tier Constraints | Mitigation in ChatX |
|-----------|----------------------|---------------------|
| **Cloudflare Workers** | 100k requests/day (Free); CPU 10ms/req (Free) / 30s (Paid) | Streaming media download via `response.body` (`TransformStream` zero-buffering); pagination (`limit <= 100`). |
| **Cloudflare D1** | 5 GB storage, 5M rows read/day (Free) | Indexed queries; `media_objects` expire after 24h; disappearing message pruning. |
| **Cloudflare Durable Objects** | Paid plan required for SQLite DOs in production | WebSocket Hibernation API (`acceptWebSocket`) minimizes active duration billing. |
| **Hugging Face Hub Storage** | Rate limits on frequent Git/Hub commits; private repo storage quotas | Ephemeral 24h auto-deletion + retryable exponential backoff cleanup keeps stored objects minimal. Switchable to Cloudflare R2 (`STORAGE_MODE=r2`). |
| **TURN Relay** | Not included free; bandwidth-billed per GB | Short-lived HMAC-SHA1 credentials (`TURN_TTL_SECONDS=3600`); configurable coturn / Cloudflare Calls TURN. |
| **Group Video SFU** | Requires external SFU service (LiveKit Cloud / self-hosted LiveKit / Cloudflare Calls) | `SfuProvider` abstracts LiveKit, Cloudflare Calls, and signaling-only fallback with configurable `GROUP_CALL_MAX_PARTICIPANTS`. |
