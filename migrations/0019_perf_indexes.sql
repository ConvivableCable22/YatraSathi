-- Migration 0019: Performance indexes for hot queries (expert_requests, audit_log, trips, notifications)
CREATE INDEX IF NOT EXISTS idx_expert_requests_status_created ON expert_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expert_requests_user_created ON expert_requests(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trips_owner_updated ON trips(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expert_quotes_req_created ON expert_quotes(request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expert_messages_req_created ON expert_messages(request_id, created_at ASC);
