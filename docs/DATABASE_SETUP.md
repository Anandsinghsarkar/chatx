# ChatX Database Setup Guide

## Schema Overview

The complete schema in `db/migrations/0001_initial_schema.sql` provisions all 29 core ChatX tables plus supporting tables (`message_hidden_for`, `starred_messages`, `pinned_messages`, `muted_chats`, `status_privacy_targets`, `muted_status_users`, `call_participants`, `rate_limits`, `app_config`, `admin_audit_logs`):

- **Identity & Auth**: `users`, `usernames`, `chatmail_reservations`, `profiles`, `device_sessions`
- **Messaging**: `conversations`, `conversation_members`, `messages`, `message_receipts`, `message_reactions`, `favorites`, `pinned_chats`, `archived_chats`
- **Privacy & Settings**: `blocked_users`, `user_privacy`, `user_settings`, `notification_preferences`
- **Presence**: `user_presence`, `typing_presence`
- **Groups**: `groups`, `group_members`, `group_invitations`
- **Status**: `statuses`, `status_views`
- **Calls**: `call_sessions`, `call_history`, `call_participants`
- **Media & Moderation**: `media_objects`, `media_expiry_jobs`, `reports`

## Local Node.js Setup (Automatic)

When starting `npm run dev` or `npm start`, `NodeSqliteAdapter` automatically creates `./data/chatx.db` with `WAL` mode and `foreign_keys = ON`, and applies all SQL files in `db/migrations/` idempotently via `_schema_migrations`.

## Cloudflare D1 Setup

1. Create the D1 database:
   ```bash
   npx wrangler d1 create chatx-db
   ```
2. Copy the returned `database_id` into `wrangler.jsonc` under `d1_databases[0].database_id`.
3. Apply migrations locally for Wrangler dev:
   ```bash
   npx wrangler d1 migrations apply chatx-db --local
   ```
4. Apply migrations to production remote D1:
   ```bash
   npx wrangler d1 migrations apply chatx-db --remote
   ```
