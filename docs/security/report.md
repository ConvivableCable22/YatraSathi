# YatraSathi Security Audit & Hardening Report (Phase 3)

**Date:** 2026-12-06  
**Scope:** Cloudflare Worker (`src/*.mjs`), D1 SQL queries, Auth & OTP, IDOR/Role Boundaries, Response Headers, Dependencies, and Client Bundles.

## 1. Summary of Findings & Fixes

| Severity | Finding | Resolution | Status |
| :---: | :--- | :--- | :---: |
| **High** | Security headers (`CSP`, `COOP`, `CORP`, `HSTS`) were only in static `_headers`, not enforced on Worker-served API/HTML responses | Added `withSecurityHeaders()` in `src/worker.mjs` applied to every Worker response (production-only `HSTS`, strict `CSP`, `X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy`) | Fixed |
| **High** | `/api/reviews/*` and `/api/experts/requests` previously used `role-auth`-only `requireAuth`, blocking or mis-attributing Better Auth users | Unified auth resolution in `src/reviews.mjs` and `src/agent.mjs` (`requireAnyUserAuth`) and updated D1 joins (`COALESCE(u.name, bu.name)`) | Fixed |
| **Medium** | Admin moderation/audit/suspend queries did not cover Better Auth `user` / `session` tables | Updated `src/admin.mjs` `suspend` to revoke both `sessions` and `session`, and `moderation`/`audit_log` to `LEFT JOIN` both `users` and `user` | Fixed |
| **Low** | Legacy dead code (`_unusedLegacyInitTripReviews`) and `.profile-verification-warning[hidden]` CSS override | Removed 272 lines of dead code in `js/planner.js` and added `[hidden] { display: none !important; }` in `css/app.css` | Fixed |

## 2. Automated Verification Results (`http://127.0.0.1:8787`)
- **Dependencies (`npm audit --omit=dev`)**: **0 vulnerabilities**.
- **Client Secret Scan**: **0** secret keys (`OTP_PEPPER`, `GEMINI_API_KEY`, `GMAIL_REFRESH_TOKEN`, `BETTER_AUTH_SECRET`, `EMAIL_HMAC_SECRET`) found in `js/`, `admin/`, `agent/`, or `booking/`.
- **Security Headers**: Verified `x-content-type-options`, `x-frame-options`, `referrer-policy`, `permissions-policy`, `cross-origin-opener-policy`, `cross-origin-resource-policy`, and `content-security-policy` on `/` and `/api/*`.
- **IDOR Attacks (`User B` vs `User A` trip)**: `PATCH` → `403`, `DELETE` → `403`, `POST /download` → `403`.
- **Role Boundaries (`User B`)**: `/api/admin/users` → `401`, `/api/agent/requests` → `401`.
- **CSRF Protection**: `POST /api/workspace/trips` without `X-Yatra-CSRF: 1` → `403`.
- **XSS Escaping**: `<script>alert(1)</script>` on public post share `/share/post/:id` rendered escaped as `&lt;script&gt;alert(1)&lt;/script&gt;`.
- **OTP Security (Phase 0/Feature Verification)**: CSPRNG rejection sampling, `HMAC-SHA-256` with `OTP_PEPPER`, 5-attempt lockout, concurrent single-use `[200, 400]`, 25s cooldown (`429`), anti-enumeration on password reset, and zero `dev_code` in `ENVIRONMENT=production`.

## 3. Notes & Recommendations for Production Deploy
- Set `OTP_PEPPER`, `BETTER_AUTH_SECRET`, `EMAIL_HMAC_SECRET`, and provider keys exclusively via `wrangler secret put`.
- Enable Cloudflare Turnstile on signup/login/forgot-password behind a config flag (`TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`) before public launch.
- Replace inline `style="..."` / `script-src 'unsafe-inline'` with strict nonces if tightening CSP further in the future.
