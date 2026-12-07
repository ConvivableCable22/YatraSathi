-- Phase B3: Multi-Vertical Partner Onboarding (Hotels, Bus Operators, Cab Drivers)
CREATE TABLE IF NOT EXISTS cab_drivers (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  driver_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  dl_number TEXT NOT NULL,
  vehicle_rc TEXT NOT NULL,
  commercial_permit TEXT NOT NULL,
  insurance_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  rejection_reason TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_cab_drivers_agent_status
  ON cab_drivers (agent_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS partner_vertical_applications (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  vertical TEXT NOT NULL, -- hotel | bus_operator
  business_name TEXT NOT NULL,
  city TEXT NOT NULL,
  trade_license TEXT,
  fire_noc TEXT,
  fssai_no TEXT,
  gstin TEXT,
  owner_id_ref TEXT,
  carriage_permit TEXT,
  vehicle_rc TEXT,
  insurance_no TEXT,
  driver_dl TEXT,
  payout_upi_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  rejection_reason TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_vertical_apps_agent_status
  ON partner_vertical_applications (agent_id, vertical, status, created_at DESC);
