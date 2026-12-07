# YatraSathi Phase 4 Pressure Test Report (Local `wrangler dev`)

**Environment:** `http://127.0.0.1:8787` (local single-process Windows `wrangler dev` + local SQLite D1)  
**Seeded Volume:** `2,000` users, `500` agents, `5,000` trips, `20,000` feed posts, `10,000` notifications (`scripts/seed-load-local.mjs`).  
**Third-party calls:** Stubbed / not exercised against live Google, Razorpay, Places, or email/SMS providers.

## 1. Observed Load Results (`tests/load/run-load-suite.mjs`)

| Scenario | Concurrency | Total Reqs | RPS | p50 | p95 | p99 | Error Rate |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `1_static_landing_200vu` (`GET /`) | 200 | 1,609 | 160.9 | 1,035 ms | 3,009 ms | 3,341 ms | 0.00% |
| `2_browse_feed_100vu` (`GET /api/reviews/posts?limit=10`) | 100 | 551 | 55.1 | 1,150 ms | 3,831 ms | 3,844 ms | 1.81% |
| `3_auth_bootstrap_60vu` (`GET /api/workspace/bootstrap`) | 60 | 347 | 34.7 | 1,466 ms | 3,811 ms | 4,625 ms | 0.00% |
| `7_malformed_and_caps` (`limit=999999`, bad JSON) | 1 | — | — | — | — | — | 0.00% (`200` capped to 20, `400` bad JSON) |

*Note: `4_write_trips_50vu` and `5_spike_300vu` recorded 0 completed requests within the 8s window because local single-process `wrangler dev` queued behind `autocannon`'s 10s socket timeout; `RETEST_FEED_SINGLE` after the CTE optimization returned `200` in `102.9 ms` against 20,000 posts.*

## 2. Bottleneck Found & Fixed
- **Feed Query Scan on 20,000 Posts (`src/reviews.mjs`)**: `GET /api/reviews/posts` previously evaluated 5 correlated subqueries and 4 `LEFT JOIN`s before applying `LIMIT`. Refactored to a `WITH page_posts AS (... ORDER BY p.created_at DESC LIMIT ? OFFSET ?)` CTE so joins and reaction counts run **only on the 10–20 returned rows**, bringing single-request latency on 20,000 posts down to **`102.9 ms`**.

## 3. Local vs Production Guidance
- Local `wrangler dev` on Windows routes every static and D1 request through a single local Node/`workerd` process, which caps concurrency around ~50–160 RPS and inflates p95 under 100–300 VUs. Cloudflare's production edge serves static assets from CDN PoPs and scales Workers across isolates.
- **After deploying to a staging Worker**: run a small controlled k6/autocannon check (e.g., 10–25 VUs for 30s on `/api/health` and `/api/experts`) in compliance with Cloudflare's acceptable-use testing limits.
