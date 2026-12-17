-- ChatX D1 Fallback Binary Media Store
-- Stores chunked media blobs cleanly when external HF/R2 object storage credentials are not yet configured.

CREATE TABLE IF NOT EXISTS media_blobs (
  object_key TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (object_key, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_media_blobs_created_at ON media_blobs(created_at);
