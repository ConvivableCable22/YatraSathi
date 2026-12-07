# YatraSathi Operations, Backup & Observability Runbook

## 1. Cloudflare Observability & Alerts (Post-Deploy)
1. **Workers Logs**: Enabled via `"observability": { "enabled": true, "logs": { "enabled": true } }` in `wrangler.jsonc`. Inspect live errors in Cloudflare Dashboard → **Workers & Pages → yatrasathi → Logs**.
2. **Client Error Telemetry**: Uncaught frontend errors post to `POST /api/telemetry/client-error` (rate-limited at 10 req/min/IP, logging sanitized `[ClientError]` JSON with zero PII/secrets).
3. **Recommended Alerts**: Configure Cloudflare Notifications for Worker **5xx Error Rate > 1%**, **CPU Time > 80%**, and **D1 Query Failures**.

## 2. D1 Backup & Recovery (Never Run Remotely Without Approval)
- **Export remote D1 snapshot**:
  ```bash
  npx wrangler d1 export yatrasathi-db --remote --output=backups/yatrasathi-$(date +%F).sql
  ```
- **Restore to a target D1 database**:
  ```bash
  npx wrangler d1 execute yatrasathi-db --remote --file=backups/yatrasathi-YYYY-MM-DD.sql
  ```
- **Migration Rollback Rules**:
  - Never edit or delete already-applied migration files (`0001`–`0019`).
  - To roll back a schema change, add a new forward migration (`0020_rollback_*.sql`) with `DROP INDEX IF EXISTS` / `ALTER TABLE` and test it locally with `npx wrangler d1 migrations apply yatrasathi-db --local` first.
