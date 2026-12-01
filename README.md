# YatraSathi

YatraSathi is a full-stack travel planning, local expert marketplace, and community review platform built on **Cloudflare Workers**, **Static Assets**, **D1 (SQLite)**, **R2**, **Queues**, and **Cron Triggers**.

## Architecture
- **Frontend:** Vanilla HTML/CSS/JS served via Workers Static Assets (`index.html`, `app.html`, `agent.html`, `admin.html`, `js/planner.js`, `agent/agent.js`, `admin/admin.js`, `booking/booking.js`).
- **Backend Worker (`src/worker.mjs`):**
  - `src/role-auth.mjs` & `src/auth.mjs`: 3-role session auth (`ys_session` HttpOnly/SameSite=Lax cookies + Better Auth + Google OAuth + OTP).
  - `src/workspace.mjs`: Authenticated user workspace (trips, AI & custom itineraries, personal notes, booking notes, share links & `/share/:token`).
  - `src/agent.mjs` & `src/plan-config.mjs`: Agent portal, quotes/jobs/messages, subscriptions & mock invoices, analytics, and verified review invites.
  - `src/reviews.mjs`: R2 signed media uploads (magic-byte check + EXIF/GPS stripping), Instagram-style feed (posts/reels/reviews), likes/comments/saves/reports, and verified completed-job reviews.
  - `src/admin.mjs`: Admin portal (user/agent management, agent approvals, content moderation queue, announcements, audit logs, public `/api/experts`).
  - `src/gemini.mjs`, `src/integrations.mjs`, `src/email/dispatcher.mjs`: Gemini AI itinerary generation, mock payment intents, and queued email delivery.

## Roles & Access Control
- **`user` (`app.html`):** Trip planner, AI itinerary gate, download/share links, private personal notes, booking flows, Find Experts requests, and community posts/reels/reviews.
- **`agent` (`agent.html`):** Requires admin approval (`status = 'active'`). Manages profile, quote replies, active/completed jobs, verified review invites/replies, analytics, and subscription plan.
- **`admin` (`admin.html`):** Platform governance: user/agent status & approvals, content moderation queue, announcements, and audit logs. Cannot be self-registered via signup.

## Agent Subscription Plans
Entitlements are defined in `src/plan-config.mjs` and enforced server-side:
- **Starter (₹499/mo, 15% annual discount):** 15 quote replies/month, 5 profile photos, 2 service cities, standard badge, in-app alerts, profile-view analytics only, manual review links.
- **Pro (₹1,499/mo, 15% annual discount, 14-day free trial on first signup):** Unlimited quotes, photos/reels, and cities, bounded ranking boost with **Featured** badge, full analytics (views, conversion, top cities), email alerts, automatic review reminders on job completion, and priority support.

## Local Development Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Apply D1 migrations locally:**
   ```bash
   npx wrangler d1 migrations apply yatrasathi-db --local
   ```

3. **Seed local demo data & admin account:**
   ```bash
   npm run seed:local-demo
   ```
   *(If seeding a custom admin in local D1, insert into `users` with `role = 'admin'`, `status = 'active'`, and a PBKDF2 hash from `src/role-auth.mjs`.)*

4. **Configure local secrets (`.dev.vars`):**
   Set `BETTER_AUTH_SECRET`, `EMAIL_HMAC_SECRET`, `GEMINI_API_KEY`, and optionally `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_PLACES_API_KEY` (server-only, never exposed to client code).

5. **Run local dev server (Worker + D1 + R2 simulation):**
   ```bash
   npm run dev
   ```
   App runs at `http://127.0.0.1:8787/`.

6. **Run tests:**
   ```bash
   npm test
   ```
