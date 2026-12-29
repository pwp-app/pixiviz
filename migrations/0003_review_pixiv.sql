-- Salted, rotating buckets only. No IP, account, term, image, or model state.
CREATE TABLE IF NOT EXISTS review_counters (
  bucket TEXT PRIMARY KEY,
  points INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS review_counters_expiry ON review_counters(expires);
