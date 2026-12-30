-- One counter per storage backend, shared by all Worker instances using this DB.
CREATE TABLE IF NOT EXISTS api_cache_budget (
  kind INTEGER PRIMARY KEY CHECK (kind IN (1,2)),
  day INTEGER NOT NULL,
  used INTEGER NOT NULL
);
