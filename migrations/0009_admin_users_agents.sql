-- Step 2: Admin Users Management, Agent Verification Profiles & In-App Notifications

ALTER TABLE users ADD COLUMN status_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_applications ADD COLUMN review_reason TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT 'Jaipur',
  category TEXT NOT NULL DEFAULT 'Guided Tours',
  bio TEXT NOT NULL DEFAULT '',
  languages_json TEXT NOT NULL DEFAULT '["English","Hindi"]',
  starting_price_inr INTEGER NOT NULL DEFAULT 1500,
  licence_no TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications(user_id, created_at);
