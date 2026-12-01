-- Step 3: Admin Subscriptions Plans, Mock Invoices & Content Moderation Queue

CREATE TABLE IF NOT EXISTS subscription_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_inr INTEGER NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly',
  entitlements_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO subscription_plans (id, name, price_inr, billing_cycle, entitlements_json, updated_at)
VALUES
  ('starter', 'Starter Partner', 999, 'monthly', '["Verified Local Badge","Up to 15 Quote Responses/mo","Standard Search Placement"]', '2026-12-01T00:00:00.000Z'),
  ('pro', 'Pro Partner', 2499, 'monthly', '["Verified Local Badge","Unlimited Quote Responses","Priority Find Experts Placement","Analytics & Lead Alerts"]', '2026-12-01T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS mock_invoices (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  subscriber_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  amount_inr INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'paid',
  issued_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mock_invoices_sub ON mock_invoices(subscription_id, issued_at);

CREATE TABLE IF NOT EXISTS content_reports (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  content_title TEXT NOT NULL DEFAULT '',
  content_excerpt TEXT NOT NULL DEFAULT '',
  reporter_user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  report_count INTEGER NOT NULL DEFAULT 1,
  moderation_status TEXT NOT NULL DEFAULT 'open',
  moderation_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_content_reports_status ON content_reports(moderation_status, report_count);
