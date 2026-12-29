-- A wipe advances the revision and records its boundary. Clients which were
-- offline must discard changes made against the previous library.
ALTER TABLE accounts ADD COLUMN reset_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin'));

-- Authorship is not needed for a public site bulletin. In particular a site
-- administrator deleting their account leaves no personal data in this table.
CREATE TABLE announcements (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 1200),
  footer TEXT NOT NULL DEFAULT '' CHECK (length(footer) <= 120),
  published INTEGER NOT NULL CHECK (published IN (0,1)),
  expires INTEGER NOT NULL DEFAULT 0 CHECK (expires >= 0),
  updated INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
);
CREATE INDEX announcements_live ON announcements(published,updated DESC);
