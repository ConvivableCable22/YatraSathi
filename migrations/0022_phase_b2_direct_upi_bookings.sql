CREATE TABLE IF NOT EXISTS quote_upi_bookings (
  id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  expert_name TEXT NOT NULL,
  agent_upi_id TEXT NOT NULL,
  amount_inr INTEGER NOT NULL,
  upi_ref TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending_payment',
  finalized_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  confirmed_at TEXT DEFAULT NULL,
  refund_deadline_at TEXT DEFAULT NULL,
  refund_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_qub_user ON quote_upi_bookings(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_qub_agent ON quote_upi_bookings(agent_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_qub_status_exp ON quote_upi_bookings(status, expires_at);
