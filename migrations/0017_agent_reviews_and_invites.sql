ALTER TABLE posts ADD COLUMN job_id TEXT DEFAULT NULL;
ALTER TABLE posts ADD COLUMN verified_trip INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN agent_reply TEXT DEFAULT NULL;
ALTER TABLE posts ADD COLUMN agent_replied_at TEXT DEFAULT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_unique_job ON posts(job_id) WHERE job_id IS NOT NULL AND status != 'removed';

CREATE TABLE IF NOT EXISTS review_invites (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  job_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  customer_user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_review_invites_token ON review_invites(token);
CREATE INDEX IF NOT EXISTS idx_review_invites_job ON review_invites(job_id);
