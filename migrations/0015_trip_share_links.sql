CREATE TABLE IF NOT EXISTS trip_share_links (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  trip_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  expires_at TEXT DEFAULT NULL,
  revoked_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_trip_share_links_token ON trip_share_links(token);
CREATE INDEX IF NOT EXISTS idx_trip_share_links_trip ON trip_share_links(trip_id, user_id);
