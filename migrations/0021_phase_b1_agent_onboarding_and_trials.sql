ALTER TABLE agent_profiles ADD COLUMN upi_id TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_profiles ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_profiles ADD COLUMN aadhaar_masked TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_profiles ADD COLUMN driving_license_no TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_profiles ADD COLUMN agency_license_no TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_profiles ADD COLUMN partner_type TEXT NOT NULL DEFAULT 'guide';
ALTER TABLE agent_profiles ADD COLUMN onboarding_preview_seen INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS subscription_upi_orders (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly',
  amount_inr INTEGER NOT NULL,
  upi_ref TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending_verification',
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT DEFAULT NULL,
  reviewed_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_upi_orders_agent ON subscription_upi_orders(agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_upi_orders_status ON subscription_upi_orders(status, created_at DESC);
