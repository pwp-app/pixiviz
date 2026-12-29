-- This is a safety decision, not a cache entry. Two ids which map to the
-- same card slot must both remain withdrawn until older responses expire.
CREATE TABLE IF NOT EXISTS art_withdrawals (
  id INTEGER PRIMARY KEY,
  checked INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS withdrawals_by_time ON art_withdrawals(checked);
INSERT OR IGNORE INTO art_withdrawals (id,checked)
  SELECT id,checked FROM art_cards WHERE card IS NULL;
DELETE FROM art_cards WHERE card IS NULL;

CREATE TRIGGER IF NOT EXISTS withdraw_card AFTER INSERT ON art_withdrawals
BEGIN
  DELETE FROM art_cards WHERE slot=NEW.id%16384 AND id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS renew_withdrawal AFTER UPDATE ON art_withdrawals
BEGIN
  DELETE FROM art_cards WHERE slot=NEW.id%16384 AND id=NEW.id;
END;
