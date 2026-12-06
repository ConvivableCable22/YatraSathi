-- Migration 0018: Server-side HMAC-SHA-256 OTP verification & single-use action tokens
CREATE TABLE IF NOT EXISTS otp_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('signup_verify', 'password_reset', 'agent_contact', 'delete_account')),
  code_mac TEXT NOT NULL,
  salt TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  locked_at INTEGER DEFAULT NULL,
  consumed_at INTEGER DEFAULT NULL,
  created_at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_codes_user_purpose ON otp_codes(user_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_otp_codes_ip_created ON otp_codes(ip_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS otp_action_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT DEFAULT NULL,
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER DEFAULT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_action_tokens_user ON otp_action_tokens(user_id, purpose, expires_at DESC);
