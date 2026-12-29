CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  wrapped_key TEXT NOT NULL,
  created INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  library TEXT,
  updated INTEGER
);

CREATE TABLE IF NOT EXISTS login_challenges (
  address TEXT PRIMARY KEY NOT NULL,
  nonce TEXT NOT NULL UNIQUE,
  proof TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_challenges_expiry ON login_challenges(expires);

CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY NOT NULL,
  account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(account);

CREATE TABLE IF NOT EXISTS auth_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_expiry ON auth_limits(expires);

-- Publish a new integer revision atomically. The public endpoint filters fields.
CREATE TABLE IF NOT EXISTS site_config (
  revision INTEGER PRIMARY KEY CHECK (revision > 0),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND length(payload) <= 40000),
  starts_at INTEGER NOT NULL DEFAULT (unixepoch()),
  ends_at INTEGER
);
