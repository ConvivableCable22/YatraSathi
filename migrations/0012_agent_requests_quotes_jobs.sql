-- Step 2: D1-backed Expert Requests, Quotes, Messages & Jobs

CREATE TABLE IF NOT EXISTS expert_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  user_phone TEXT NOT NULL DEFAULT '',
  target_expert_id TEXT,
  city TEXT NOT NULL,
  category TEXT NOT NULL,
  travel_date TEXT NOT NULL DEFAULT '',
  days INTEGER NOT NULL DEFAULT 3,
  travelers INTEGER NOT NULL DEFAULT 2,
  budget_inr INTEGER NOT NULL DEFAULT 15000,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Open',
  accepted_quote_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expert_requests_user ON expert_requests(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_expert_requests_match ON expert_requests(city, category, status);

CREATE TABLE IF NOT EXISTS expert_quotes (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  expert_id TEXT NOT NULL,
  expert_name TEXT NOT NULL,
  amount_inr INTEGER NOT NULL,
  inclusions TEXT NOT NULL DEFAULT '',
  valid_until TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Sent',
  created_month TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expert_quotes_agent_month ON expert_quotes(agent_user_id, created_month);
CREATE INDEX IF NOT EXISTS idx_expert_quotes_req ON expert_quotes(request_id);

CREATE TABLE IF NOT EXISTS expert_messages (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  sender_user_id TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expert_messages_req ON expert_messages(request_id, created_at);

CREATE TABLE IF NOT EXISTS expert_jobs (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  quote_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  city TEXT NOT NULL,
  category TEXT NOT NULL,
  travel_date TEXT NOT NULL DEFAULT '',
  total_inr INTEGER NOT NULL,
  deposit_inr INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expert_jobs_agent ON expert_jobs(agent_user_id, status);
