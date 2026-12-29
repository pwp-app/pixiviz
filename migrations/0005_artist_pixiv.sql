-- Use a bounded prefix range instead of scanning all public cards on every
-- artist query. No separate raw search expressions are persisted.
CREATE INDEX IF NOT EXISTS card_byline
ON art_cards(coalesce(json_extract(card,'$.byline'),lower(json_extract(card,'$.user.name'))))
WHERE card IS NOT NULL;
