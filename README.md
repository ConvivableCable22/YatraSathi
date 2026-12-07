# YatraSathi — *Raaste naye, saath apna*

**YatraSathi** is an India-first collaborative trip planning SaaS, verified local expert marketplace, and community travel review platform built natively on the **Cloudflare Edge**.

Live Platform: [`yatrasathi.aceaj.workers.dev`](https://yatrasathi.aceaj.workers.dev)

---

## What YatraSathi Brings

YatraSathi unifies every stage of planning and experiencing travel across India into one cohesive workspace across three dedicated portals:

### 1. Traveler Workspace (`app.html`)
- **AI & Custom Itinerary Builder:** Generate multi-day route options powered by Google Gemini (`gemini-3.1-flash-lite`) tailored to your pacing (`relaxed`, `balanced`, `fast`), budget preference, and interests, or build custom day-by-day plans.
- **Interactive Route Maps:** Visualize day-wise stops and routes directly on interactive **Leaflet** maps.
- **Private Personal Notes & Budgeting:** Track INR expenses against trip budgets and keep private personal notes that stay strictly visible only to you.
- **One-Click Exports & Read-Only Sharing:** Export itineraries as **PDF**, **Calendar (`.ics`)**, or **Text (`.txt`)**—with optional inclusion of your personal notes—or generate revocable read-only share links (`/share/:token`).
- **Find Local Experts:** Request custom quotes from admin-approved local agents and message them directly inside the platform.
- **Traveler Community:** Share destination reviews, travel posts, likes, comments, and saves with verified trip tags.

### 2. Local Agent Portal (`agent.html`)
- **Admin-Vetted Onboarding:** Local guides and travel agents apply and require explicit Admin approval before accessing the portal or appearing publicly.
- **Lead, Quote & Job Pipeline:** Receive traveler requests, send structured quotes, manage active and completed jobs, and collect verified job-linked reviews.
- **Analytics & Subscriptions:** Track profile views and conversion metrics with tiered plans (**Starter** at ₹499/mo and **Pro** at ₹1,499/mo with a 14-day trial and Featured placement).

### 3. Admin Governance Portal (`admin.html`)
- **Platform Moderation & Approvals:** Review and approve/reject Local Agent applications, manage user and agent statuses, and moderate reported community posts.
- **Announcements & Auditability:** Publish platform-wide announcements and inspect immutable server-side audit logs.

---

## How YatraSathi Is Different

- **India-First & INR-Native:** Designed from the ground up around Indian destinations, Indian Rupee (`₹` / integer paise) budgeting, and local Indian travel experts rather than generic global templates.
- **Grounded AI (Zero Hallucinated Coordinates):** AI-generated itineraries never trust raw LLM coordinates—every recommended stop is validated and mapped against YatraSathi's curated, verified destination catalog (`src/destinations.mjs`).
- **Privacy by Default:** Personal trip notes are isolated per user (never leaked on public `/share/:token` links and excluded from exports unless explicitly opted in), uploaded media strips EXIF/GPS metadata, and OTPs are stored only as HMAC-SHA-256 hashes.
- **Zero-Cold-Start Edge Architecture:** Static assets, API routes, SQLite database queries, and async email queues all execute directly on Cloudflare's global edge network without traditional origin servers.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | Vanilla HTML5, CSS3, ES6+ JavaScript, Leaflet.js, Cloudflare Workers Static Assets |
| **Edge Compute** | Cloudflare Workers (modular ESM architecture in `src/worker.mjs`) |
| **Database** | Cloudflare D1 (SQLite with indexed schema migrations) |
| **Async & Scheduling** | Cloudflare Queues (with Dead-Letter Queue) & Cron Triggers |
| **Authentication & Security** | Better Auth (`better-auth`), Google OAuth 2.0 + Email 2FA OTP, PBKDF2 password hashing, `HttpOnly`/`SameSite=Lax` signed cookies, CSRF & Origin verification, D1-backed rate limiting & audit logs |
| **AI Engine** | Google Gemini API (`gemini-3.1-flash-lite`) with structured JSON schema output & curated fallback routing |
| **Transactional Email** | Multi-provider dispatcher supporting Gmail API (OAuth 2.0), Cloudflare Email, and Resend |
