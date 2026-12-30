-- A pack is allocated before its immutable object is written. Only a
-- successful upload may publish locators. Empty packs can be collected
-- after the upload lease, including uploads whose final D1 write failed.
CREATE TABLE IF NOT EXISTS artwork_packs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL,
  created INTEGER NOT NULL,
  manifest TEXT,
  refs INTEGER NOT NULL DEFAULT 0 CHECK(refs>=0)
);
CREATE INDEX IF NOT EXISTS artwork_unused ON artwork_packs(created) WHERE refs=0;

CREATE TABLE IF NOT EXISTS artwork_index (
  id INTEGER PRIMARY KEY,
  policy TEXT NOT NULL,
  detail INTEGER NOT NULL,
  checked INTEGER NOT NULL,
  digest TEXT NOT NULL,
  pack INTEGER NOT NULL
);
-- Keep large short-lived bodies out of the permanent index's SQLite pages.
CREATE TABLE IF NOT EXISTS artwork_pending (
  id INTEGER PRIMARY KEY,
  policy TEXT NOT NULL,
  detail INTEGER NOT NULL,
  checked INTEGER NOT NULL,
  digest TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artwork_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  day INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  puts INTEGER NOT NULL DEFAULT 0,
  lease INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER NOT NULL DEFAULT 0,
  queued INTEGER NOT NULL DEFAULT 0,
  owner TEXT
);
INSERT OR IGNORE INTO artwork_state(id) VALUES(1);

-- Ordered IDs only. Slot collisions may discard a feed but cannot alias it.
CREATE TABLE IF NOT EXISTS artwork_feeds (
  slot INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  policy TEXT NOT NULL,
  checked INTEGER NOT NULL,
  items TEXT NOT NULL,
  date TEXT
);

-- The manifest is supplied only after PUT. Count all successful pointer
-- changes once per pack, including upserts but excluding trigger side effects.
-- A direct item (flag 0) must still be new. An inbox item (flag 1) must
-- still be the exact approved version. Drops and promotions during PUT win.
CREATE TRIGGER IF NOT EXISTS artwork_publish AFTER UPDATE OF manifest ON artwork_packs
WHEN NEW.manifest IS NOT NULL
BEGIN
  INSERT INTO artwork_index(id,policy,detail,checked,digest,pack)
    SELECT j.value->>0,j.value->>1,j.value->>2,j.value->>3,j.value->>4,NEW.id
    FROM json_each(NEW.manifest) j
    LEFT JOIN artwork_pending a ON a.id=(j.value->>0)
    WHERE NOT EXISTS(SELECT 1 FROM art_withdrawals WHERE id=(j.value->>0) AND checked>=unixepoch()-86700)
      AND (((j.value->>5)=0 AND a.id IS NULL AND NOT EXISTS(SELECT 1 FROM artwork_index WHERE id=(j.value->>0)))
        OR ((j.value->>5)=1 AND a.policy=(j.value->>1) AND a.detail=(j.value->>2)
          AND a.checked=(j.value->>3) AND a.digest=(j.value->>4)))
    ON CONFLICT(id) DO UPDATE SET policy=excluded.policy,detail=excluded.detail,
      checked=excluded.checked,digest=excluded.digest,pack=excluded.pack;
  UPDATE artwork_packs SET refs=changes(),manifest=NULL WHERE id=NEW.id;
  DELETE FROM artwork_pending WHERE id IN
    (SELECT value->>0 FROM json_each(NEW.manifest) WHERE (value->>5)=1)
    AND EXISTS(SELECT 1 FROM artwork_index WHERE id=artwork_pending.id AND pack=NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS artwork_replace AFTER UPDATE OF pack ON artwork_index
WHEN NEW.pack!=OLD.pack
BEGIN
  UPDATE artwork_packs SET refs=refs-1 WHERE id=OLD.pack;
END;
CREATE TRIGGER IF NOT EXISTS artwork_release AFTER DELETE ON artwork_index
BEGIN
  UPDATE artwork_packs SET refs=refs-1 WHERE id=OLD.pack;
END;

-- A short-lived denial must permanently sever both paths to an older copy.
CREATE TRIGGER IF NOT EXISTS artwork_withdraw AFTER INSERT ON art_withdrawals
BEGIN
  DELETE FROM artwork_pending WHERE id=NEW.id;
  DELETE FROM artwork_index WHERE id=NEW.id;
  DELETE FROM artwork_feeds WHERE slot=1000+NEW.id%16384 AND name='related/'||NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS artwork_renew_withdrawal AFTER UPDATE ON art_withdrawals
BEGIN
  DELETE FROM artwork_pending WHERE id=NEW.id;
  DELETE FROM artwork_index WHERE id=NEW.id;
  DELETE FROM artwork_feeds WHERE slot=1000+NEW.id%16384 AND name='related/'||NEW.id;
END;
