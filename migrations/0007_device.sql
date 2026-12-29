-- The browser keeps a random device proof in IndexedDB, not a serialized
-- CryptoKey. A key can only be recovered with both the proof and the session.
ALTER TABLE sessions ADD COLUMN device_hash TEXT;
