-- Hot snapshots and the public artwork index share a bounded number of rowids.
-- A collision can evict a record, never return an unrelated one. No secondary
-- index is needed. Each lookup verifies the complete key after the slot match.
CREATE TABLE IF NOT EXISTS api_snapshots (
  slot INTEGER PRIMARY KEY,
  hash INTEGER NOT NULL,
  digest TEXT NOT NULL,
  body BLOB NOT NULL CHECK (length(body) <= 524288)
);

CREATE TRIGGER IF NOT EXISTS snapshot_move BEFORE INSERT ON api_snapshots
BEGIN
  DELETE FROM api_snapshots
    WHERE slot IN (NEW.hash % 8192, 8192 + NEW.hash % 4096, 12288 + NEW.hash % 64)
      AND digest = NEW.digest AND slot != NEW.slot;
END;

CREATE TABLE IF NOT EXISTS art_cards (
  slot INTEGER PRIMARY KEY CHECK (slot >= 0 AND slot < 16384),
  id INTEGER NOT NULL,
  policy TEXT NOT NULL,
  checked INTEGER NOT NULL,
  card TEXT CHECK (card IS NULL OR length(CAST(card AS BLOB)) <= 3072),
  topics TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS art_topics (
  slot INTEGER PRIMARY KEY CHECK (slot >= 0 AND slot < 196608),
  id INTEGER NOT NULL
);

-- Only index new/replaced cards. Old topic pointers are harmless: candidates
-- are joined by full id, checked for expiry and re-scored using actual tags.
CREATE TRIGGER IF NOT EXISTS card_insert AFTER INSERT ON art_cards
WHEN NEW.card IS NOT NULL
BEGIN
  INSERT OR REPLACE INTO art_topics (slot,id)
    SELECT value, NEW.id FROM json_each(NEW.topics);
END;
CREATE TRIGGER IF NOT EXISTS card_topics AFTER UPDATE ON art_cards
WHEN NEW.card IS NOT NULL AND (NEW.id != OLD.id OR NEW.topics != OLD.topics OR OLD.card IS NULL)
BEGIN
  INSERT OR REPLACE INTO art_topics (slot,id)
    SELECT value, NEW.id FROM json_each(NEW.topics);
END;
