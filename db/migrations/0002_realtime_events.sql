-- Ephemeral realtime event outbox for serverless HTTP-sync transport (Vercel / multi-instance sync)
CREATE TABLE IF NOT EXISTS realtime_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_realtime_events_target ON realtime_events(target_user_id, id);
CREATE INDEX IF NOT EXISTS idx_realtime_events_exp ON realtime_events(expires_at);
