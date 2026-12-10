# ChatX Testing Guide

## Running the Automated Suite

ChatX uses Node.js 24's built-in `node:test` runner and spins up real isolated HTTP + WebSocket + SQLite server instances per test suite.

```bash
npm test
```

## Test Coverage

1. **`tests/auth-identity.test.mjs`**:
   - Registration, Email & Password login, Email verification gate (unverified users blocked with `403 EMAIL_NOT_VERIFIED`).
   - Forgot password & password reset flow, expired JWT rejection (`401 TOKEN_EXPIRED`), refresh token renewal, logout, and account deletion.
   - Unique username & automatic `username@chatx` generation, reserved username rejection, **concurrent simultaneous registration race** (`Promise.all` with 8 competing requests -> exactly 1 succeeds, 7 fail cleanly with `409`).
   - Username change updates ChatMail, preserves permanent `user_id`, preserves existing conversations, and **permanently reserves the old ChatMail** so no other user can claim it.
   - QR URL lookup stability across username changes.
2. **`tests/messaging.test.mjs`**:
   - Realtime WebSocket delivery (`message.created`), typing indicator (`typing.updated`), delivery & read receipts (`sent` -> `delivered` -> `read`, plus respecting `readReceiptsEnabled: false`).
   - Reply, forward, edit, delete for me vs delete for everyone, reactions, star, pin, search messages, disappearing message timer.
   - Block enforcement (blocks messages & calls, unblock in Privacy Settings restores access).
   - Clear chat (clears only requester's view without deleting recipient's messages) & sanitized TXT chat export.
3. **`tests/media-expiry.test.mjs`**:
   - Valid `JPG`, `PNG`, `WEBP` binary signature upload + signed URL download.
   - Rejects files > 5 MB (`413 FILE_TOO_LARGE`).
   - Rejects spoofed extensions/MIME types and disallowed files (PDF, MP4, ZIP, MP3/audio).
   - **24-hour expiry cleanup**: expires cloud object, removes it from storage, returns `410 MEDIA_EXPIRED`, retains message filename metadata.
   - **Failed deletion retry & incomplete upload cleanup**: simulates storage delete failure -> job moves to `retry_scheduled` -> retry succeeds and completes job; sweeps stale `uploading` records > 15m old.
4. **`tests/groups-status-calls.test.mjs`**:
   - Group creation, invitations respecting `group_invite_permission`, accept/decline, admin/member permission enforcement (`who_can_send`, `who_can_edit_info`, `who_can_add_members`), promote/demote/remove/leave/delete.
   - Status upload, privacy (`everyone`, `contacts`, `only`, `except`), viewers list, mute updates, 24h expiry.
   - 1-to-1 audio/video call signaling (`call.incoming`, `call.accepted`, SDP/ICE relay, reconnect state, switch audio->video, decline/missed/completed history filters, clear history) + TURN credential signing + Group SFU room join & participant limits.
5. **`tests/security-admin.test.mjs`**:
   - Unauthorized requests (`401`), cross-user access attempts (`403`), rate limiting (`429`), secret non-exposure in `/api/public-config` and `/api/users/*` (never leaking `email`, `HF_TOKEN`, `TURN_SHARED_SECRET`, `MEDIA_SIGNING_SECRET`).
   - Role-gated Admin console: rejects normal users (`403`), allows configured admins to list users, suspend/unsuspend (blocking suspended user API access), review reports, inspect system health/storage, and trigger manual cleanup jobs.
6. **`tests/ui-qr-client.test.mjs`**:
   - Pure-JS ISO 18004 QR code encoder -> PNG/matrix decoder round-trip across ChatX profile URLs.
