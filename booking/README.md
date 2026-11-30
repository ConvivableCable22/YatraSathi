# YatraSathi Flight Booking Module (`/booking`)

Modular, India-first flight booking system integrated directly into the **Bookings** section (`#section-bookings`) of `app.html`.

## How to Run Locally

1. Start the staging preview server from the repository root:
   ```bash
   npm run preview
   ```
2. Open `http://localhost:3000/app.html` and click **Bookings** in the sidebar.
3. Run unit tests:
   ```bash
   node --test tests/booking.test.mjs
   ```
4. Run headless Chrome desktop + mobile verification (with `npm run preview` running):
   ```bash
   node tools/verify-bookings-cdp.mjs
   ```

## Module Structure

- `shared/` — `storage.js` (safe `localStorage` adapter), `currency.js` (`Intl.NumberFormat` INR/`en-IN` + `escapeHtml`), `validators.js` (Luhn, UPI, expiry, CVV, Aadhaar/Passport/DL/Voter ID, IST dates, hold timer), `ui.js` (toasts, stepper, confirm dialog, mock payment fields).
- `flights/` (root `booking/`) — `config.js`, `mockFlights.js`, `flightService.js`, `booking.css`, `booking.js`.
- `trains/` — `config.js`, `mockTrains.js`, `trainService.js`, `trains.js` (SL/3A/2A/1A/CC, quotas, berth preference, PNR & IRCTC clerkage refund).
- `buses/` — `config.js`, `mockBuses.js`, `busService.js`, `buses.js` (AC/Non-AC Sleeper/Seater, boarding/dropping points, interactive seat layout).
- `hotels/` — `config.js`, `mockHotels.js`, `hotelService.js`, `hotels.js` (Indian GST slabs 0%/12%/18%, room types, free cancellation window).
- `cabs/` — `config.js`, `mockCabs.js`, `cabService.js`, `cabs.js` (distance/hourly formula, driver & mock OTP, link to Local Taxi Operators).
- `experts/` — `config.js`, `mockExperts.js`, `expertService.js`, `experts.css`, `experts.js` (22 seeded experts, requests, quotes, masked chat, reviews, reports, onboarding).

## Data Structures

```ts
Booking {
  id: string;              // "BK-..."
  pnr: string;             // "YSXXXX"
  tripType: 'one-way' | 'round-trip' | 'multi-city';
  bookingType: 'personal' | 'work';
  cabin: 'Economy' | 'Premium Economy' | 'Business' | 'First';
  tierId: 'basic' | 'standard' | 'flex';
  flights: FlightLeg[];
  seatsByLeg: (string | null)[][];
  passengers: Passenger[];
  breakdown: FareBreakdown;
  paymentSummary: string;  // Masked card/UPI/NetBanking/Wallet label (raw card never stored)
  status: 'Confirmed' | 'Checked-in' | 'Cancelled';
  refundSummary?: { paid: number; refundAmount: number; cancellationFee: number; destination: 'wallet' | 'original' };
}

PriceAlert {
  id: string;
  from: string;
  to: string;
  startDate: string;
  endDate: string;
  targetPriceINR: number;
  currentLowestINR: number | null;
  priceDropped: boolean;
  paused: boolean;
}
```

## Swapping `flightService.js` to Cloudflare Workers + D1

Currently, `flightService.js` uses `readStore` / `writeStore` backed by `localStorage`. To persist across devices in D1:

### Suggested Worker Endpoints (`src/worker.mjs`)
- `GET /api/flights/bookings` → list user's bookings
- `POST /api/flights/bookings` → create confirmed booking (inside D1 transaction)
- `PATCH /api/flights/bookings/:id` → web check-in, seat/baggage/date updates
- `POST /api/flights/bookings/:id/cancel` → cancel + compute/credit refund
- `GET /api/flights/travellers`, `POST /api/flights/travellers` → saved passenger profiles
- `GET /api/flights/alerts`, `POST /api/flights/alerts`, `PATCH /api/flights/alerts/:id`, `DELETE /api/flights/alerts/:id`
- `GET /api/flights/wallet`, `POST /api/flights/wallet/topup`

### Suggested D1 Schema

```sql
CREATE TABLE flight_bookings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  pnr TEXT NOT NULL,
  trip_type TEXT NOT NULL,
  cabin TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  status TEXT NOT NULL,
  flights_json TEXT NOT NULL,
  seats_json TEXT NOT NULL,
  passengers_json TEXT NOT NULL,
  breakdown_json TEXT NOT NULL,
  payment_summary TEXT NOT NULL,
  refund_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE flight_saved_travellers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  dob TEXT NOT NULL,
  gender TEXT NOT NULL,
  nationality TEXT NOT NULL,
  id_type TEXT NOT NULL,
  id_number TEXT NOT NULL,
  passport_expiry TEXT
);

CREATE TABLE flight_price_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  from_code TEXT NOT NULL,
  to_code TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  target_price_inr INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE flight_wallet_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL, -- 'credit' | 'debit'
  amount_inr INTEGER NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

## Plugging in Razorpay (Payments)

In `booking.js` (`#yb-modal-pay` click handler, Step 4):
1. Call `POST /api/payments/razorpay-order` with `{ amountINR: bd.total, bookingDraft }` to create a Razorpay Order server-side (`amount: bd.total * 100`, `currency: 'INR'`).
2. Open `new Razorpay({ key, order_id, amount, currency: 'INR', handler: async (resp) => ... }).open()`.
3. In the `handler`, POST `{ razorpay_order_id, razorpay_payment_id, razorpay_signature }` to `POST /api/payments/razorpay-verify` (HMAC-SHA256 verification on the Worker) before calling `saveBooking(...)`.
4. Never store raw card numbers or CVV client-side or in D1.

## Local Experts Module (`/booking/experts`) — D1 Schema & Endpoints

### Suggested Worker Endpoints (`src/worker.mjs`)
- `GET /api/experts` → search/filter verified local experts (`city`, `category`, `language`, `maxPrice`, `minRating`, `verifiedOnly`)
- `POST /api/experts/apply` → submit partner onboarding application (`Pending` → admin/mock approval)
- `PATCH /api/experts/me` → update availability, bio, starting price
- `GET /api/experts/requests`, `POST /api/experts/requests`, `POST /api/experts/requests/:id/cancel`
- `GET /api/experts/quotes`, `POST /api/experts/quotes`, `POST /api/experts/quotes/:id/accept`, `POST /api/experts/quotes/:id/decline`
- `GET /api/experts/requests/:id/messages`, `POST /api/experts/requests/:id/messages` (server masks phone numbers until `Accepted`)
- `POST /api/experts/:id/reviews`, `POST /api/experts/:id/report`

### Suggested D1 Tables for Local Experts

```sql
CREATE TABLE experts (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  category TEXT NOT NULL,
  languages_json TEXT NOT NULL,
  starting_price_inr INTEGER NOT NULL,
  response_time TEXT NOT NULL,
  bio TEXT NOT NULL,
  phone TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  available INTEGER NOT NULL DEFAULT 1,
  rating REAL NOT NULL DEFAULT 5.0,
  review_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE expert_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  destination TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  travellers INTEGER NOT NULL,
  budget_inr INTEGER NOT NULL,
  notes TEXT,
  target_mode TEXT NOT NULL, -- 'single' | 'multi' | 'broadcast'
  status TEXT NOT NULL,      -- 'Open' | 'Quoted' | 'Accepted' | 'Declined' | 'Cancelled' | 'Completed'
  created_at TEXT NOT NULL
);

CREATE TABLE expert_quotes (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  expert_id TEXT NOT NULL,
  total_inr INTEGER NOT NULL,
  deposit_inr INTEGER NOT NULL,
  inclusions TEXT NOT NULL,
  status TEXT NOT NULL,      -- 'Pending' | 'Accepted' | 'Declined'
  created_at TEXT NOT NULL
);

CREATE TABLE expert_messages (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  sender_role TEXT NOT NULL, -- 'traveler' | 'expert' | 'system'
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE expert_reviews (
  id TEXT PRIMARY KEY,
  expert_id TEXT NOT NULL,
  request_id TEXT,
  author TEXT NOT NULL,
  rating INTEGER NOT NULL,
  comment TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE expert_reports (
  id TEXT PRIMARY KEY,
  expert_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL
);
```
