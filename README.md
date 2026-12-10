# ChatX

**ChatX** is a cross-platform, mobile-first realtime messaging, status, groups, and WebRTC audio/video calling platform.

## Highlights

- **Authentication (Firebase Auth ONLY)**: Email & password registration, login, mandatory email verification gate, forgot/reset password, change password, logout, and permanent account deletion. Private login email is never exposed on public profiles.
- **Unique Username & ChatMail System**: Choosing `rahul` automatically assigns `rahul@chatx`, enforces uniqueness at database level (`usernames` + `chatmail_reservations`), preserves permanent internal user IDs across username changes, keeps existing chats intact, and permanently reserves old ChatMail addresses so they can never be reassigned to another user.
- **Realtime Messaging & Presence**: WebSocket-coordinated delivery (`sent`/`delivered`/`read` receipts), live typing indicator, multi-device online/offline/last-seen presence, reply, forward, edit, delete for me / everyone, emoji reactions, star, pin, search, disappearing messages, per-user Clear Chat, block/unblock, and sanitized TXT export.
- **Ephemeral Image Sharing (24h Expiry)**: Strictly permits `JPG`, `JPEG`, `PNG`, and `WEBP` up to **5 MB** with client + server binary magic-byte inspection. Stored in private Hugging Face storage (or configurable Cloudflare R2 / local dev store) proxied through authenticated HMAC-signed backend endpoints, automatically deleted after 24 hours with retryable scheduled cleanup jobs, while locally downloaded copies remain cached on the user's device in IndexedDB.
- **QR Identity**: Stable profile QR URLs (`qr_token`), crisp pure-JS ISO 18004 QR generation (SVG & PNG download/share), plus live camera & gallery QR image scanning.
- **Status & Groups**: 24-hour image status updates with privacy controls (`everyone`, `contacts`, `except`, `only`), viewers list, mute updates; full Group management with granular permissions (`who_can_send`, `who_can_edit_info`, `who_can_add_members`), invitations, and admin roles.
- **Audio, Video & Group Calls**: Real WebRTC 1-to-1 audio/video (`RTCPeerConnection`, stats quality monitor, adaptive bitrate, ICE restart reconnection, camera flip, audio output/Bluetooth routing, Picture-in-Picture & minimized floating bar, time-limited HMAC TURN credentials) plus scalable SFU architecture for group calls (LiveKit / Cloudflare Calls).
- **Admin & Moderation**: Role-gated admin console for user management, suspensions, report review, storage usage, failed expiry job monitoring, and feature configuration.

## Quick Start (Local Node.js 24 Runtime)

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Run locally using built-in Node 24 SQLite + Local Dev Auth Simulator (no external npm installs required):
   ```bash
   npm run dev
   ```
   Open `http://127.0.0.1:8787`.
3. Run the automated test suite:
   ```bash
   npm test
   ```

> **Production Mode**: Set `AUTH_MODE=firebase`, `STORAGE_MODE=huggingface`, configure Cloudflare D1 + Durable Objects in `wrangler.jsonc`, and set secrets via `wrangler secret put`. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Documentation

- [Architecture & Security Model](docs/ARCHITECTURE.md)
- [Database Setup & Migrations](docs/DATABASE_SETUP.md)
- [Deployment Guide (Web, Cloudflare, Android, iOS, Desktop)](docs/DEPLOYMENT.md)
- [Testing Guide](docs/TESTING.md)
