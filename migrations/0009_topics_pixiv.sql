-- When a card UPSERT takes the UPDATE branch, SQLite applies the outer
-- conflict policy to INSERT OR REPLACE in a trigger. Give each topic an
-- explicit UPSERT so that an occupied slot cannot abort the entire page.
DROP TRIGGER IF EXISTS card_insert;
DROP TRIGGER IF EXISTS card_topics;

CREATE TRIGGER card_insert AFTER INSERT ON art_cards
WHEN NEW.card IS NOT NULL
BEGIN
  INSERT INTO art_topics (slot,id)
    SELECT value,NEW.id FROM json_each(NEW.topics) WHERE true
    ON CONFLICT(slot) DO UPDATE SET id=excluded.id WHERE art_topics.id!=excluded.id;
END;

CREATE TRIGGER card_topics AFTER UPDATE ON art_cards
WHEN NEW.card IS NOT NULL AND (NEW.id != OLD.id OR NEW.topics != OLD.topics OR OLD.card IS NULL)
BEGIN
  INSERT INTO art_topics (slot,id)
    SELECT value,NEW.id FROM json_each(NEW.topics) WHERE true
    ON CONFLICT(slot) DO UPDATE SET id=excluded.id WHERE art_topics.id!=excluded.id;
END;
