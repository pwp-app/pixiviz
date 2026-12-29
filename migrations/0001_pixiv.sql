-- Only the API server needs this table. Tokens are sealed before storage.
CREATE TABLE IF NOT EXISTS pixiv_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  value TEXT
);
