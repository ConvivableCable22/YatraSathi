-- Step 4: Platform Announcements & Settings

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  target_audience TEXT NOT NULL DEFAULT 'all', -- 'all' | 'agents'
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active, target_audience, created_at);

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO platform_settings (key, value_json, updated_by, updated_at)
VALUES
  ('agent_signups_enabled', 'true', 'system', '2026-12-01T00:00:00.000Z'),
  ('review_posting_enabled', 'true', 'system', '2026-12-01T00:00:00.000Z'),
  ('maintenance_banner_enabled', 'false', 'system', '2026-12-01T00:00:00.000Z');
