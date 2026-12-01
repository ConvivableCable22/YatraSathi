-- Step 4: Agent Profile Views & Analytics

CREATE TABLE IF NOT EXISTS agent_profile_views (
  id TEXT PRIMARY KEY,
  agent_user_id TEXT NOT NULL,
  expert_id TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  viewed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_views_agent ON agent_profile_views(agent_user_id, viewed_at);
