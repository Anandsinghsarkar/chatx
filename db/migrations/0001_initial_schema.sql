-- ChatX Initial Relational Schema (Cloudflare D1 & SQLite compatible)
-- All 29 core tables + supporting tables, FKs, unique constraints, and indexes.

PRAGMA foreign_keys = ON;

-- 1. Core permanent user identity (mapped 1:1 to Firebase Auth UID)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  firebase_uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  phone_number TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'deleted')),
  suspension_reason TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(account_status);

-- 2. Current active unique username & ChatMail per user
CREATE TABLE IF NOT EXISTS usernames (
  username TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  chatmail TEXT NOT NULL UNIQUE,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usernames_chatmail ON usernames(chatmail);

-- 3. Permanent ChatMail reservation history (old ChatMail can NEVER be assigned to another user)
CREATE TABLE IF NOT EXISTS chatmail_reservations (
  chatmail TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_current INTEGER NOT NULL DEFAULT 1,
  reserved_at INTEGER NOT NULL,
  released_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_chatmail_owner ON chatmail_reservations(owner_user_id);

-- 4. Public profile metadata (never contains email or private auth secrets)
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  avatar_media_id TEXT,
  avatar_url TEXT,
  qr_token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profiles_display_name ON profiles(display_name);

-- 5. Conversations (direct 1-to-1 and group chats)
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('direct', 'group')),
  direct_key TEXT UNIQUE,
  group_id TEXT,
  disappearing_seconds INTEGER NOT NULL DEFAULT 0,
  last_message_id TEXT,
  last_message_preview TEXT,
  last_message_sender_id TEXT,
  last_message_type TEXT,
  last_message_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_last_msg ON conversations(last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_group_id ON conversations(group_id);

-- 6. Conversation membership & per-user clear/delete/read cursors
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cleared_before_ts INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  last_delivered_at INTEGER NOT NULL DEFAULT 0,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id, deleted_at);

-- 7. Messages
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('text', 'image', 'system')),
  body TEXT NOT NULL DEFAULT '',
  media_id TEXT,
  reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  forwarded_from_message_id TEXT,
  forwarded_from_user_id TEXT,
  edited_at INTEGER,
  deleted_for_everyone_at INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_media_id ON messages(media_id);
CREATE INDEX IF NOT EXISTS idx_messages_expires_at ON messages(expires_at);

-- Per-user "Delete for me" message visibility
CREATE TABLE IF NOT EXISTS message_hidden_for (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hidden_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

-- 8. Message delivery & read receipts
CREATE TABLE IF NOT EXISTS message_receipts (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'read')),
  delivered_at INTEGER,
  read_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_receipts_user_status ON message_receipts(user_id, status);

-- 9. Message reactions
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

-- Supporting: Starred messages & Pinned messages & Muted chats
CREATE TABLE IF NOT EXISTS starred_messages (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS pinned_messages (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pinned_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, message_id)
);

CREATE TABLE IF NOT EXISTS muted_chats (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  muted_until INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id)
);

-- 10. Favorites
CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id)
);

-- 11. Pinned chats
CREATE TABLE IF NOT EXISTS pinned_chats (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  pinned_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id)
);

-- 12. Archived chats
CREATE TABLE IF NOT EXISTS archived_chats (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  archived_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id)
);

-- 13. Blocked users
CREATE TABLE IF NOT EXISTS blocked_users (
  blocker_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_user_id, blocked_user_id)
);
CREATE INDEX IF NOT EXISTS idx_blocked_target ON blocked_users(blocked_user_id);

-- 14. User privacy settings
CREATE TABLE IF NOT EXISTS user_privacy (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_seen_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (last_seen_visibility IN ('everyone', 'contacts', 'nobody')),
  online_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (online_visibility IN ('everyone', 'nobody')),
  profile_photo_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (profile_photo_visibility IN ('everyone', 'contacts', 'nobody')),
  about_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (about_visibility IN ('everyone', 'contacts', 'nobody')),
  read_receipts_enabled INTEGER NOT NULL DEFAULT 1,
  group_invite_permission TEXT NOT NULL DEFAULT 'everyone' CHECK (group_invite_permission IN ('everyone', 'contacts', 'nobody')),
  status_privacy_mode TEXT NOT NULL DEFAULT 'everyone' CHECK (status_privacy_mode IN ('everyone', 'contacts', 'except', 'only')),
  updated_at INTEGER NOT NULL
);

-- 15. User app & chat settings
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system')),
  language TEXT NOT NULL DEFAULT 'en',
  text_size TEXT NOT NULL DEFAULT 'medium' CHECK (text_size IN ('small', 'medium', 'large')),
  chat_wallpaper TEXT NOT NULL DEFAULT 'default',
  enter_to_send INTEGER NOT NULL DEFAULT 1,
  default_disappearing_seconds INTEGER NOT NULL DEFAULT 0,
  media_auto_download INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- 16. Typing presence
CREATE TABLE IF NOT EXISTS typing_presence (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_typing INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);

-- 17. Realtime user online/offline presence
CREATE TABLE IF NOT EXISTS user_presence (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  is_online INTEGER NOT NULL DEFAULT 0,
  active_connections INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 18. Groups
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  avatar_media_id TEXT,
  avatar_url TEXT,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  who_can_send TEXT NOT NULL DEFAULT 'all' CHECK (who_can_send IN ('all', 'admins')),
  who_can_edit_info TEXT NOT NULL DEFAULT 'admins' CHECK (who_can_edit_info IN ('all', 'admins')),
  who_can_add_members TEXT NOT NULL DEFAULT 'admins' CHECK (who_can_add_members IN ('all', 'admins')),
  max_members INTEGER NOT NULL DEFAULT 256,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 19. Group members
CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  added_by_user_id TEXT,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);

-- 20. Group invitations
CREATE TABLE IF NOT EXISTS group_invitations (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  invited_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
  created_at INTEGER NOT NULL,
  responded_at INTEGER,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_invites_user ON group_invitations(invited_user_id, status);

-- 21. Statuses (24-hour image status updates)
CREATE TABLE IF NOT EXISTS statuses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  privacy_mode TEXT NOT NULL DEFAULT 'everyone' CHECK (privacy_mode IN ('everyone', 'contacts', 'except', 'only')),
  expires_at INTEGER NOT NULL,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_statuses_user_expires ON statuses(user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS status_privacy_targets (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  list_type TEXT NOT NULL CHECK (list_type IN ('include', 'exclude')),
  PRIMARY KEY (status_id, target_user_id)
);

CREATE TABLE IF NOT EXISTS muted_status_users (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, muted_target_user_id)
);

-- 22. Status views
CREATE TABLE IF NOT EXISTS status_views (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  viewer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (status_id, viewer_user_id)
);
CREATE INDEX IF NOT EXISTS idx_status_views_viewer ON status_views(viewer_user_id);

-- 23. Call history (per user row so clearing call history only clears for that user)
CREATE TABLE IF NOT EXISTS call_history (
  id TEXT PRIMARY KEY,
  call_session_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
  direction TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
  status TEXT NOT NULL CHECK (status IN ('completed', 'missed', 'declined', 'failed', 'cancelled')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  cleared_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_call_history_owner ON call_history(owner_user_id, cleared_at, started_at DESC);

-- 24. Active & past call sessions (1-to-1 and SFU group calls)
CREATE TABLE IF NOT EXISTS call_sessions (
  id TEXT PRIMARY KEY,
  call_mode TEXT NOT NULL CHECK (call_mode IN ('direct', 'group')),
  call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
  initiator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  sfu_room_name TEXT,
  sfu_provider TEXT,
  max_participants INTEGER NOT NULL DEFAULT 16,
  state TEXT NOT NULL CHECK (state IN ('ringing', 'connecting', 'connected', 'reconnecting', 'ended', 'declined', 'missed', 'cancelled')),
  started_at INTEGER NOT NULL,
  answered_at INTEGER,
  ended_at INTEGER,
  end_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_call_sessions_state ON call_sessions(state, started_at DESC);

CREATE TABLE IF NOT EXISTS call_participants (
  call_session_id TEXT NOT NULL REFERENCES call_sessions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'participant' CHECK (role IN ('host', 'participant')),
  audio_muted INTEGER NOT NULL DEFAULT 0,
  video_enabled INTEGER NOT NULL DEFAULT 1,
  connection_state TEXT NOT NULL DEFAULT 'joining',
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  PRIMARY KEY (call_session_id, user_id)
);

-- 25. Media objects (private Hugging Face / R2 / Local store metadata)
CREATE TABLE IF NOT EXISTS media_objects (
  id TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('chat_image', 'status_image', 'avatar', 'group_avatar')),
  conversation_id TEXT,
  storage_backend TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  sha256 TEXT NOT NULL,
  upload_status TEXT NOT NULL CHECK (upload_status IN ('uploading', 'active', 'expired', 'deleted', 'failed')),
  expires_at INTEGER,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_status_expires ON media_objects(upload_status, expires_at);

-- 26. Scheduled media expiry & retry cleanup queue
CREATE TABLE IF NOT EXISTS media_expiry_jobs (
  id TEXT PRIMARY KEY,
  media_id TEXT NOT NULL UNIQUE REFERENCES media_objects(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'retry_scheduled', 'failed')),
  run_after INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error TEXT,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_jobs_due ON media_expiry_jobs(status, run_after);

-- 27. Multi-device active sessions & push tokens
CREATE TABLE IF NOT EXISTS device_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_label TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('web', 'android', 'ios', 'desktop')),
  push_endpoint TEXT,
  push_p256dh TEXT,
  push_auth TEXT,
  fcm_token TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_active_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_sessions_user ON device_sessions(user_id, is_active);

-- 28. Notification preferences
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  message_notifications INTEGER NOT NULL DEFAULT 1,
  group_notifications INTEGER NOT NULL DEFAULT 1,
  call_notifications INTEGER NOT NULL DEFAULT 1,
  status_notifications INTEGER NOT NULL DEFAULT 1,
  notification_sound TEXT NOT NULL DEFAULT 'chime',
  vibration_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- 29. Abuse & moderation reports
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reported_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  reported_group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN ('spam', 'harassment', 'impersonation', 'inappropriate_media', 'other')),
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  reviewed_by_admin_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolution_notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);

-- Supporting: Rate limit buckets
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- Supporting: Feature configuration & admin audit log
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by_user_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC);
