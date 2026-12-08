/**
 * YatraSathi — Authenticated Workspace API Handlers (Cloudflare Workers + D1)
 *
 * Security invariants:
 * - Every route requires a verified Better Auth session user.
 * - All trip-scoped reads/writes verify ownership or trip_members membership in D1.
 * - All money values are stored and returned as integer paise.
 * - Client-supplied user IDs, roles, and aggregate totals are ignored.
 */

import {
  STATE_CATALOG,
  findVerifiedPlaceById,
  generateFlexibleItinerary,
  getJaipurCatalogPlaces,
  validateStateAndDestinations
} from './destinations.mjs';
import { generateGeminiItinerary, generateGeminiJaipurOptions, suggestJaipurPlaces } from './gemini.mjs';
import { createAuth } from './auth.mjs';
import { checkCsrf, writeAuditLog, hashPasswordPBKDF2, generateRandomToken, sha256Hex } from './role-auth.mjs';
import { consumeOtpActionToken } from './otp-verify.mjs';
import { sendTransactionalEmailDirect } from './email/dispatcher.mjs';

const VALID_TRIP_STATUSES = new Set(['planning', 'upcoming', 'active', 'completed', 'archived']);
const VALID_EXPENSE_CATEGORIES = new Set(['transport', 'stay', 'food', 'activities', 'other']);
const VALID_BOOKING_CATEGORIES = new Set(['transport', 'stay', 'activity', 'other']);
const VALID_PACING = new Set(['relaxed', 'active', 'slow']);
const VALID_BUDGET_PREF = new Set(['budget', 'balanced', 'comfort']);
const AI_SUGGEST_CACHE = new Map();
const AI_SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const SERVER_ACHIEVEMENT_RULES = [
  { id: 'first-blueprint', check: c => c.tripsCount >= 1 },
  { id: 'budget-architect', check: c => c.budgetTripsCount >= 1 },
  { id: 'route-scout', check: c => c.itineraryCount >= 3 },
  { id: 'vault-keeper', check: c => c.bookingsCount >= 1 },
  { id: 'expense-tracker', check: c => c.expensesCount >= 1 },
  { id: 'destination-explorer', check: c => c.savedDestCount >= 2 }
];

async function evaluateUserAchievements(db, userId, now = Date.now()) {
  const countsRow = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM trips WHERE owner_id = ?) AS tripsCount,
         (SELECT COUNT(*) FROM trips WHERE owner_id = ? AND budget_paise > 0) AS budgetTripsCount,
         (SELECT COUNT(*) FROM itinerary_items i JOIN trips t ON t.id = i.trip_id WHERE t.owner_id = ?) AS itineraryCount,
         (SELECT COUNT(*) FROM booking_notes WHERE user_id = ?) AS bookingsCount,
         (SELECT COUNT(*) FROM expenses WHERE created_by = ?) AS expensesCount,
         (SELECT COUNT(*) FROM saved_destinations WHERE user_id = ?) AS savedDestCount`
    )
    .bind(userId, userId, userId, userId, userId, userId)
    .first();

  const counts = {
    tripsCount: Number(countsRow?.tripsCount) || 0,
    budgetTripsCount: Number(countsRow?.budgetTripsCount) || 0,
    itineraryCount: Number(countsRow?.itineraryCount) || 0,
    bookingsCount: Number(countsRow?.bookingsCount) || 0,
    expensesCount: Number(countsRow?.expensesCount) || 0,
    savedDestCount: Number(countsRow?.savedDestCount) || 0
  };

  const earnedIds = SERVER_ACHIEVEMENT_RULES.filter(r => r.check(counts)).map(r => r.id);
  if (earnedIds.length > 0) {
    await db.batch(
      earnedIds.map(badgeId =>
        db
          .prepare(`INSERT OR IGNORE INTO user_achievements (user_id, badge_id, unlocked_at) VALUES (?, ?, ?)`)
          .bind(userId, badgeId, now)
      )
    );
  }

  const achRes = await db
    .prepare(`SELECT badge_id FROM user_achievements WHERE user_id = ? ORDER BY unlocked_at ASC, badge_id ASC`)
    .bind(userId)
    .all();

  return (achRes.results || []).map(r => r.badge_id);
}
const ALLOWED_REVIEW_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_REVIEW_PHOTO_BYTES = 250 * 1024;

function validateReviewPhotoDataUrl(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, dataUrl: null, mime: null, bytes: 0 };
  }
  const str = String(raw).trim();
  const match = str.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return {
      ok: false,
      code: 'INVALID_MEDIA_TYPE',
      message: 'Only JPEG, PNG, or WebP photos are supported. Videos and reels are not supported.'
    };
  }
  const mime = match[1];
  const b64 = match[2];
  if (!ALLOWED_REVIEW_PHOTO_MIMES.has(mime)) {
    return { ok: false, code: 'INVALID_MEDIA_TYPE', message: 'Unsupported image format.' };
  }
  const padding = b64.endsWith('==') ? 2 : (b64.endsWith('=') ? 1 : 0);
  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes <= 0 || bytes > MAX_REVIEW_PHOTO_BYTES) {
    return {
      ok: false,
      code: 'MEDIA_TOO_LARGE',
      message: 'Photo attachment must be 250 KB or smaller.'
    };
  }
  return { ok: true, dataUrl: str, mime, bytes };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function unauthenticatedResponse() {
  return jsonResponse({ ok: false, code: 'UNAUTHORIZED', message: 'Authentication required.' }, 401);
}

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function getTripMembership(db, tripId, userId) {
  return db
    .prepare(
      `SELECT t.id, t.owner_id,
              CASE WHEN t.owner_id = ? THEN 'owner' ELSE tm.role END AS role
       FROM trips t
       LEFT JOIN trip_members tm ON tm.trip_id = t.id AND tm.user_id = ?
       WHERE t.id = ? AND (t.owner_id = ? OR tm.user_id = ?)`
    )
    .bind(userId, userId, tripId, userId, userId)
    .first();
}

async function recordActivity(db, userId, tripId, actionType, summary, now = Date.now()) {
  const id = `act-${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO activity_events (id, user_id, trip_id, action_type, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(id, userId, tripId || null, actionType, String(summary).slice(0, 200), now)
    .run();
}

async function handleBootstrap(sessionUser, env) {
  const userId = sessionUser.id;
  const db = env.DB;

  const [profileBatch, savedRows, tripRows, activityRes, reviewRes] = await db.batch([
    db.prepare(
      `SELECT display_name, phone, pacing, budget_pref, interests_json, updated_at
       FROM user_profiles WHERE user_id = ?`
    ).bind(userId),
    db.prepare(`SELECT destination_id FROM saved_destinations WHERE user_id = ? ORDER BY created_at DESC`).bind(userId),
    db.prepare(
      `SELECT t.id, t.owner_id, t.name, t.destination, t.theme, t.budget_paise, t.travelers,
              t.start_date, t.end_date, t.status, t.selected_route_id, t.selected_places_json, t.updated_at,
              CASE WHEN t.owner_id = ? THEN 'Owner' ELSE 'Collaborator' END AS role,
              COALESCE((SELECT SUM(e.amount_paise) FROM expenses e WHERE e.trip_id = t.id), 0) AS spent_paise,
              COALESCE((SELECT SUM(i.estimated_cost_paise) FROM itinerary_items i WHERE i.trip_id = t.id), 0) AS estimated_paise,
              COALESCE((SELECT COUNT(*) FROM booking_notes b WHERE b.trip_id = t.id), 0) AS bookings_count
       FROM trips t
       LEFT JOIN trip_members tm ON tm.trip_id = t.id AND tm.user_id = ?
       WHERE t.owner_id = ? OR tm.user_id = ?
       ORDER BY t.updated_at DESC
       LIMIT 100`
    ).bind(userId, userId, userId, userId),
    db.prepare(
      `SELECT id, trip_id, action_type, summary, created_at
       FROM activity_events
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 12`
    ).bind(userId),
    db.prepare(
      `SELECT id, trip_id, title, location, rating, body, photo_data_url, photo_mime, photo_bytes, visibility, created_at, updated_at
       FROM trip_reviews
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 50`
    ).bind(userId),
  ]);
  const profileRow = (profileBatch.results && profileBatch.results[0]) || null;

  const tripIds = (tripRows.results || []).map(r => r.id);
  let itineraryItems = [];
  let expenses = [];
  let bookingNotes = [];

  if (tripIds.length > 0) {
    const placeholders = tripIds.map(() => '?').join(', ');
    const [itRes, expRes, bookRes] = await db.batch([
      db.prepare(
        `SELECT id, trip_id, place_id, day_key, time_label, duration_label, title, location, notes, estimated_cost_paise, lat, lng, sort_order, created_at
         FROM itinerary_items
         WHERE trip_id IN (${placeholders})
         ORDER BY sort_order ASC, created_at ASC`
      ).bind(...tripIds),
      db.prepare(
        `SELECT id, trip_id, category, amount_paise, spent_on, note, author_name, created_by, created_at
         FROM expenses
         WHERE trip_id IN (${placeholders})
         ORDER BY spent_on DESC, created_at DESC`
      ).bind(...tripIds),
      db.prepare(
        `SELECT id, trip_id, category, provider, reference_code, notes, amount_paise, is_simulated, created_at
         FROM booking_notes
         WHERE trip_id IN (${placeholders})
         ORDER BY created_at DESC`
      ).bind(...tripIds),
    ]);

    itineraryItems = (itRes.results || []).map(r => ({
      id: r.id,
      tripId: r.trip_id,
      placeId: r.place_id || null,
      dayKey: r.day_key,
      timeLabel: r.time_label,
      durationLabel: r.duration_label,
      title: r.title,
      location: r.location,
      notes: r.notes,
      estimatedCostPaise: Number(r.estimated_cost_paise) || 0,
      lat: r.lat !== null && r.lat !== undefined ? Number(r.lat) : null,
      lng: r.lng !== null && r.lng !== undefined ? Number(r.lng) : null,
      sortOrder: Number(r.sort_order) || 0
    }));

    expenses = (expRes.results || []).map(r => ({
      id: r.id,
      tripId: r.trip_id,
      category: r.category,
      amountPaise: Number(r.amount_paise) || 0,
      date: r.spent_on,
      note: r.note,
      author: r.author_name || 'Traveler'
    }));

    bookingNotes = (bookRes.results || []).map(r => ({
      id: r.id,
      tripId: r.trip_id,
      category: r.category,
      provider: r.provider,
      reference: r.reference_code,
      notes: r.notes,
      amountPaise: Number(r.amount_paise) || 0,
      isSimulated: Boolean(r.is_simulated),
      createdAt: Number(r.created_at) || 0
    }));
  }

  const achievements = await evaluateUserAchievements(db, userId, Date.now());

  const trips = (tripRows.results || []).map(r => ({
    id: r.id,
    name: r.name,
    destination: r.destination,
    startDate: r.start_date || '',
    endDate: r.end_date || '',
    travelers: Number(r.travelers) || 1,
    budget: Math.round((Number(r.budget_paise) || 0) / 100),
    budgetPaise: Number(r.budget_paise) || 0,
    spent: Math.round((Number(r.spent_paise) || 0) / 100),
    spentPaise: Number(r.spent_paise) || 0,
    estimated: Math.round((Number(r.estimated_paise) || 0) / 100),
    estimatedPaise: Number(r.estimated_paise) || 0,
    theme: r.theme || 'rajasthan',
    status: r.status || 'upcoming',
    selectedRouteId: r.selected_route_id || null,
    selectedPlaces: safeJsonParse(r.selected_places_json, []),
    bookingsCount: Number(r.bookings_count) || 0,
    role: r.role || 'Owner'
  }));

  const noteCountRes = await db
    .prepare(`SELECT trip_id, COUNT(*) AS cnt FROM trip_notes WHERE user_id = ? GROUP BY trip_id`)
    .bind(userId)
    .all()
    .catch(() => ({ results: [] }));
  const noteCountsByTripId = {};
  for (const r of noteCountRes.results || []) {
    noteCountsByTripId[r.trip_id] = Number(r.cnt || 0);
  }

  const authAccountsRes = await db
    .prepare(`SELECT providerId, password FROM account WHERE userId = ?`)
    .bind(userId)
    .all()
    .catch(() => ({ results: [] }));
  const authAccounts = authAccountsRes.results || [];
  const googleLinked = authAccounts.some(a => a.providerId === 'google');
  const hasBetterAuthPass = authAccounts.some(a => a.providerId === 'credential' && Boolean(a.password));
  const roleUserRow = await db
    .prepare(`SELECT role, password_hash FROM users WHERE id = ?`)
    .bind(userId)
    .first()
    .catch(() => null);
  const hasPassword = hasBetterAuthPass || Boolean(roleUserRow?.password_hash);
  const effectiveRole = roleUserRow?.role || sessionUser.role || 'user';

  return jsonResponse({
    ok: true,
    noteCountsByTripId,
    user: {
      id: userId,
      name: (profileRow && profileRow.display_name) || sessionUser.name || '',
      email: sessionUser.email || '',
      emailVerified: Boolean(sessionUser.emailVerified),
      googleLinked,
      hasPassword,
      role: effectiveRole
    },
    profile: {
      displayName: (profileRow && profileRow.display_name) || sessionUser.name || '',
      phone: (profileRow && profileRow.phone) || '',
      pacing: (profileRow && profileRow.pacing) || 'relaxed',
      budgetPref: (profileRow && profileRow.budget_pref) || 'balanced',
      interests: safeJsonParse(profileRow && profileRow.interests_json, ['heritage', 'food'])
    },
    savedDestinations: (savedRows.results || []).map(r => r.destination_id),
    trips,
    itineraryItems,
    expenses,
    bookingNotes,
    achievements,
    reviews: (reviewRes.results || []).map(r => ({
      id: r.id,
      tripId: r.trip_id || null,
      title: r.title,
      location: r.location || '',
      rating: Number(r.rating) || 5,
      body: r.body,
      photoDataUrl: r.photo_data_url || null,
      photoMime: r.photo_mime || null,
      photoBytes: Number(r.photo_bytes) || 0,
      visibility: 'private',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0
    })),
    recentActivity: (activityRes.results || []).map(r => ({
      id: r.id,
      tripId: r.trip_id,
      actionType: r.action_type,
      text: r.summary,
      createdAt: Number(r.created_at)
    }))
  });
}

export async function handleWorkspaceRequest(request, env, sessionUser) {
  if (!sessionUser || !sessionUser.id) {
    return unauthenticatedResponse();
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) {
      return jsonResponse({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
    }
  }
  const db = env.DB;
  let userId = sessionUser.id;
  const now = Date.now();

  // Resolve or create matching parent row in `user` for workspace foreign keys (handles role-auth users whose email already exists in Better Auth `user` with a different id)
  if (sessionUser.email) {
    const existingByEmail = await db
      .prepare(`SELECT id FROM user WHERE LOWER(email) = LOWER(?) LIMIT 1`)
      .bind(sessionUser.email)
      .first()
      .catch(() => null);
    if (existingByEmail?.id) {
      userId = existingByEmail.id;
    } else {
      await db
        .prepare(
          `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(userId, sessionUser.name || sessionUser.email, sessionUser.email, sessionUser.emailVerified ? 1 : 0, now, now)
        .run()
        .catch(() => {});
    }
  } else {
    await db
      .prepare(
        `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt)
         VALUES (?, ?, ?, 0, ?, ?)`
      )
      .bind(userId, sessionUser.name || 'Traveler', `${userId}@local.yatrasathi`, now, now)
      .run()
      .catch(() => {});
  }

  if (path === '/api/workspace/bootstrap' && method === 'GET') {
    return handleBootstrap({ ...sessionUser, id: userId }, env);
  }

  if (path === '/api/workspace/profile' && method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    const displayName = String(body.displayName || '').trim().slice(0, 80);
    if (!displayName) {
      return jsonResponse({ ok: false, code: 'INVALID_PROFILE', message: 'Display name is required.' }, 400);
    }
    const phone = String(body.phone || '').trim().slice(0, 32);
    const pacing = VALID_PACING.has(body.pacing) ? body.pacing : 'relaxed';
    const budgetPref = VALID_BUDGET_PREF.has(body.budgetPref) ? body.budgetPref : 'balanced';
    const interests = Array.isArray(body.interests)
      ? body.interests.map(i => String(i).trim()).filter(Boolean).slice(0, 10)
      : ['heritage', 'food'];

    await db.batch([
      db.prepare(`UPDATE user SET name = ?, updatedAt = ? WHERE id = ?`).bind(displayName, now, userId),
      db
        .prepare(
          `INSERT INTO user_profiles (user_id, display_name, phone, pacing, budget_pref, interests_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             display_name = excluded.display_name,
             phone = excluded.phone,
             pacing = excluded.pacing,
             budget_pref = excluded.budget_pref,
             interests_json = excluded.interests_json,
             updated_at = excluded.updated_at`
        )
        .bind(userId, displayName, phone, pacing, budgetPref, JSON.stringify(interests), now)
    ]);

    return jsonResponse({ ok: true, profile: { displayName, phone, pacing, budgetPref, interests } });
  }

  if (path === '/api/workspace/resend-verification' && method === 'POST') {
    if (sessionUser.emailVerified) {
      return jsonResponse({ ok: true, alreadyVerified: true, message: 'Your email is already verified.' });
    }
    const userEmail = String(sessionUser.email || '').trim().toLowerCase();
    if (!userEmail) {
      return jsonResponse({ ok: false, code: 'NO_EMAIL', message: 'No email address found on this account.' }, 400);
    }

    const cooldownKey = await sha256Hex(`verify_resend:${userId}`);
    const cooldownRow = await db
      .prepare(`SELECT last_sent_at FROM email_cooldowns WHERE key_hash = ?`)
      .bind(cooldownKey)
      .first()
      .catch(() => null);
    if (cooldownRow && Number(cooldownRow.last_sent_at) > now - 60 * 1000) {
      return jsonResponse({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Please wait 60 seconds before requesting another verification email.'
      }, 429);
    }

    await db
      .prepare(
        `INSERT INTO email_cooldowns (key_hash, purpose, last_sent_at, window_count)
         VALUES (?, 'verify_email', ?, 1)
         ON CONFLICT(key_hash) DO UPDATE SET last_sent_at = excluded.last_sent_at, window_count = email_cooldowns.window_count + 1`
      )
      .bind(cooldownKey, now)
      .run()
      .catch(() => {});

    const rawToken = generateRandomToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const tokId = `tok_${crypto.randomUUID().slice(0, 12)}`;
    const expiresAt = now + 60 * 60 * 1000;
    await db
      .prepare(
        `INSERT INTO auth_tokens (id, user_id, token_hash, purpose, expires_at, created_at)
         VALUES (?, ?, ?, 'verify_email', ?, ?)`
      )
      .bind(tokId, userId, tokenHash, expiresAt, now)
      .run()
      .catch(() => {});

    const verifyUrl = `${url.origin}/api/auth/verify-email?token=${encodeURIComponent(rawToken)}`;
    const hasEmailSender = Boolean(
      (env.EMAIL && env.CF_EMAIL_FROM) ||
        (env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN && env.GMAIL_SENDER_ADDRESS)
    );
    if (hasEmailSender) {
      await sendTransactionalEmailDirect({
        to: userEmail,
        subject: 'YatraSathi — Verify Your Email Address',
        text: [
          `Hello ${sessionUser.name || 'Traveler'},`,
          '',
          'Verify your YatraSathi email address to secure your account and enable Google account linking:',
          verifyUrl,
          '',
          'If you did not request this, you can safely ignore this email.'
        ].join('\n')
      }, env).catch(() => {});
      return jsonResponse({ ok: true, sent: true, message: 'Verification email sent. Check your inbox.' });
    }

    return jsonResponse({
      ok: true,
      sent: false,
      message: 'Verification link generated (outbound email is not configured in this environment).'
    });
  }

  if (path === '/api/workspace/account' && method === 'DELETE') {
    const clientIp = request.headers.get('CF-Connecting-IP') || '127.0.0.1';
    const rateKey = `delete_account:${userId}`;
    const rateWindowStart = now - 15 * 60 * 1000;
    const failCountRow = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM login_attempts WHERE email = ? AND success = 0 AND created_at > ?`)
      .bind(rateKey, rateWindowStart)
      .first()
      .catch(() => null);
    if (Number(failCountRow?.cnt || 0) >= 5) {
      return jsonResponse({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many failed deletion attempts. Please wait 15 minutes before trying again.'
      }, 429);
    }

    const recordDeleteFailure = async () => {
      await db
        .prepare(`INSERT INTO login_attempts (id, email, ip, success, created_at) VALUES (?, ?, ?, 0, ?)`)
        .bind(`la_${crypto.randomUUID().slice(0, 12)}`, rateKey, clientIp, now)
        .run()
        .catch(() => {});
    };

    const roleUserRow = await db
      .prepare(`SELECT role, password_hash, salt FROM users WHERE id = ?`)
      .bind(userId)
      .first()
      .catch(() => null);
    const effectiveRole = String(roleUserRow?.role || sessionUser.role || 'user').toLowerCase();

    if (effectiveRole === 'admin') {
      return jsonResponse({
        ok: false,
        code: 'ADMIN_SELF_DELETE_FORBIDDEN',
        message: 'Admin accounts cannot be self-deleted from Profile & Settings.'
      }, 403);
    }

    if (effectiveRole === 'agent') {
      const activeJob = await db
        .prepare(
          `SELECT id FROM expert_jobs
           WHERE agent_user_id = ? AND LOWER(status) NOT IN ('completed', 'cancelled')
           LIMIT 1`
        )
        .bind(userId)
        .first()
        .catch(() => null);
      if (activeJob) {
        return jsonResponse({
          ok: false,
          code: 'AGENT_ACTIVE_JOBS',
          message: 'You have active client jobs. Complete or cancel all active jobs before deleting your account.'
        }, 409);
      }

      const activeSub = await db
        .prepare(
          `SELECT id, status, current_period_end FROM agent_subscriptions
           WHERE agent_id = ? AND LOWER(status) IN ('active', 'trial')
           LIMIT 1`
        )
        .bind(userId)
        .first()
        .catch(() => null);
      if (activeSub && (!activeSub.current_period_end || Date.parse(activeSub.current_period_end) > now)) {
        return jsonResponse({
          ok: false,
          code: 'AGENT_ACTIVE_SUBSCRIPTION',
          message: 'You have an active Partner subscription. Cancel or resolve your subscription before deleting your account.'
        }, 409);
      }
    }

    const body = await request.json().catch(() => ({}));
    if (String(body.confirmText || '').trim() !== 'DELETE') {
      return jsonResponse({
        ok: false,
        code: 'CONFIRMATION_REQUIRED',
        message: 'Type DELETE to permanently delete your account.'
      }, 400);
    }

    // Re-authentication: password verification if password exists, else fresh Google session (<= 10 min)
    const credAccount = await db
      .prepare(`SELECT password FROM account WHERE userId = ? AND providerId = 'credential' LIMIT 1`)
      .bind(userId)
      .first()
      .catch(() => null);
    const hasPassword = Boolean(credAccount?.password || roleUserRow?.password_hash);
    let otpReauthOk = false;
    if (body.reauthToken) {
      const consumed = await consumeOtpActionToken(db, {
        userId,
        sessionId: sessionUser.sessionId || sessionUser.id,
        purpose: 'delete_account',
        rawToken: body.reauthToken,
        nowMs: now,
      });
      if (!consumed) {
        await recordDeleteFailure();
        return jsonResponse({
          ok: false,
          code: 'INVALID_REAUTH_TOKEN',
          message: 'Verification code expired or invalid. Please verify again.'
        }, 401);
      }
      otpReauthOk = true;
    }

    if (!otpReauthOk && hasPassword) {
      const currentPassword = String(body.currentPassword || '');
      if (!currentPassword) {
        return jsonResponse({
          ok: false,
          code: 'REAUTH_REQUIRED',
          message: 'Please enter your current password to confirm account deletion.'
        }, 401);
      }

      let passwordVerified = false;
      if (credAccount?.password) {
        const auth = createAuth(env, url.origin);
        const ctx = await auth.$context;
        passwordVerified = await ctx.password.verify({ hash: credAccount.password, password: currentPassword }).catch(() => false);
      }
      if (!passwordVerified && roleUserRow?.password_hash && roleUserRow?.salt) {
        const computed = await hashPasswordPBKDF2(currentPassword, roleUserRow.salt);
        passwordVerified = computed === roleUserRow.password_hash;
      }

      if (!passwordVerified) {
        await recordDeleteFailure();
        return jsonResponse({
          ok: false,
          code: 'INVALID_PASSWORD',
          message: 'Incorrect password. Account deletion cancelled.'
        }, 401);
      }
    } else if (!otpReauthOk) {
      const recentCutoff = now - 10 * 60 * 1000;
      const baSess = await db
        .prepare(`SELECT createdAt, updatedAt FROM session WHERE userId = ? ORDER BY updatedAt DESC LIMIT 1`)
        .bind(userId)
        .first()
        .catch(() => null);
      const baTs = baSess ? Number(new Date(baSess.updatedAt || baSess.createdAt || 0).getTime()) : 0;
      const roleSess = await db
        .prepare(`SELECT created_at FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`)
        .bind(userId)
        .first()
        .catch(() => null);
      const roleTs = roleSess ? Number(roleSess.created_at || 0) : 0;
      const latestAuthTs = Math.max(Number.isFinite(baTs) ? baTs : 0, Number.isFinite(roleTs) ? roleTs : 0);

      if (!latestAuthTs || latestAuthTs < recentCutoff) {
        return jsonResponse({
          ok: false,
          code: 'GOOGLE_REAUTH_REQUIRED',
          message: 'Please complete a fresh Google sign-in to confirm account deletion.'
        }, 403);
      }
    }

    // Collect and delete R2 media objects belonging to this user's posts
    const mediaRowsRes = await db
      .prepare(
        `SELECT m.r2_key FROM media m
         JOIN posts p ON p.id = m.post_id
         WHERE p.user_id = ?`
      )
      .bind(userId)
      .all()
      .catch(() => ({ results: [] }));
    const mediaKeys = (mediaRowsRes.results || []).map(r => r.r2_key).filter(Boolean);
    for (const key of mediaKeys) {
      if (env.REVIEWS_BUCKET) {
        await env.REVIEWS_BUCKET.delete(key).catch(() => {});
      }
      await db.prepare(`DELETE FROM media_blobs WHERE r2_key = ?`).bind(key).run().catch(() => {});
    }

    const userEmail = String(sessionUser.email || '').trim();
    const deleteStatements = [
      db.prepare(`DELETE FROM session WHERE userId = ?`).bind(userId),
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM account WHERE userId = ?`).bind(userId),
      ...(userEmail ? [db.prepare(`DELETE FROM verification WHERE identifier = ?`).bind(userEmail)] : []),
      db.prepare(`DELETE FROM auth_tokens WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM google_otp_challenges WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM password_resets WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM email_logs WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM notifications WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM user_achievements WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM likes WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM comments WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM reports WHERE reporter_user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM saves WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM media WHERE post_id IN (SELECT id FROM posts WHERE user_id = ?)`).bind(userId),
      db.prepare(`DELETE FROM posts WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM review_invites WHERE customer_user_id = ? OR agent_user_id = ?`).bind(userId, userId),
      db.prepare(`DELETE FROM content_reports WHERE author_user_id = ? OR reporter_user_id = ?`).bind(userId, userId),
      db.prepare(`DELETE FROM trip_reviews WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM activity_events WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM saved_destinations WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM user_profiles WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM bookings WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM payment_orders WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM trip_share_links WHERE user_id = ? OR trip_id IN (SELECT id FROM trips WHERE owner_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM itinerary_items WHERE created_by = ? OR trip_id IN (SELECT id FROM trips WHERE owner_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM expenses WHERE created_by = ? OR trip_id IN (SELECT id FROM trips WHERE owner_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM booking_notes WHERE user_id = ? OR trip_id IN (SELECT id FROM trips WHERE owner_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM trip_notes WHERE user_id = ? OR trip_id IN (SELECT id FROM trips WHERE owner_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM trip_members WHERE user_id = ? OR trip_id IN (SELECT id FROM trips WHERE owner_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM trips WHERE owner_id = ?`).bind(userId),
      db.prepare(`DELETE FROM expert_messages WHERE sender_user_id = ? OR request_id IN (SELECT id FROM expert_requests WHERE user_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM expert_quotes WHERE agent_user_id = ? OR request_id IN (SELECT id FROM expert_requests WHERE user_id = ?)`).bind(userId, userId),
      db.prepare(`DELETE FROM expert_jobs WHERE user_id = ? OR agent_user_id = ?`).bind(userId, userId),
      db.prepare(`DELETE FROM expert_requests WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM agent_applications WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM agent_profile_views WHERE agent_user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM agent_profiles WHERE user_id = ?`).bind(userId),
      db.prepare(`DELETE FROM agent_subscriptions WHERE agent_id = ?`).bind(userId),
      db.prepare(`UPDATE mock_invoices SET subscriber_id = 'deleted_account' WHERE subscriber_id = ?`).bind(userId),
      db.prepare(`DELETE FROM login_attempts WHERE email = ?`).bind(rateKey),
      db.prepare(`DELETE FROM users WHERE id = ?`).bind(userId),
      db.prepare(`DELETE FROM user WHERE id = ?`).bind(userId)
    ];

    try {
      const batchResults = await db.batch(deleteStatements);
      const usersRes = batchResults[batchResults.length - 2];
      const userRes = batchResults[batchResults.length - 1];
      if (!usersRes?.meta?.changes && !userRes?.meta?.changes) {
        return jsonResponse({ ok: false, code: 'ACCOUNT_NOT_FOUND', message: 'Account could not be deleted.' }, 404);
      }
    } catch (err) {
      console.error('[AccountDelete] batch failed:', err?.message || err);
      return jsonResponse({
        ok: false,
        code: 'ACCOUNT_DELETE_FAILED',
        message: 'Could not delete your account due to a database error. No changes were applied.'
      }, 500);
    }

    await writeAuditLog(env, {
      actorId: null,
      action: 'account.deleted',
      target: 'redacted',
      details: { role: effectiveRole, mediaCleaned: mediaKeys.length }
    });

    const isHttps = url.protocol === 'https:';
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    const secureFlag = isHttps ? '; Secure' : '';
    headers.append('Set-Cookie', `__Secure-better-auth.session_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`);
    headers.append('Set-Cookie', `better-auth.session_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`);
    headers.append('Set-Cookie', `ys_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`);
    headers.append('Set-Cookie', `ys_google_otp=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`);

    return new Response(JSON.stringify({ ok: true, deleted: true }), { status: 200, headers });
  }

  if (path === '/api/workspace/saved-destinations/toggle' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const destinationId = String(body.destinationId || '').trim().slice(0, 64);
    if (!destinationId) {
      return jsonResponse({ ok: false, code: 'INVALID_DESTINATION', message: 'Destination ID is required.' }, 400);
    }

    const existing = await db
      .prepare(`SELECT 1 FROM saved_destinations WHERE user_id = ? AND destination_id = ?`)
      .bind(userId, destinationId)
      .first();

    let saved = false;
    if (existing) {
      await db
        .prepare(`DELETE FROM saved_destinations WHERE user_id = ? AND destination_id = ?`)
        .bind(userId, destinationId)
        .run();
    } else {
      await db
        .prepare(`INSERT INTO saved_destinations (user_id, destination_id, created_at) VALUES (?, ?, ?)`)
        .bind(userId, destinationId, now)
        .run();
      saved = true;
    }

    const rows = await db
      .prepare(`SELECT destination_id FROM saved_destinations WHERE user_id = ? ORDER BY created_at DESC`)
      .bind(userId)
      .all();

    return jsonResponse({
      ok: true,
      saved,
      savedDestinations: (rows.results || []).map(r => r.destination_id)
    });
  }

  if (path === '/api/workspace/achievements/sync' && method === 'POST') {
    // Recompute strictly from D1 activity; ignore any client-supplied badgeIds
    const achievements = await evaluateUserAchievements(db, userId, now);
    return jsonResponse({ ok: true, achievements });
  }

  if (path === '/api/workspace/trips' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim().slice(0, 120);
    const rawTheme = String(body.theme || 'rajasthan').trim().slice(0, 32);
    const hasSelectedPlaces = Array.isArray(body.selectedPlaces);
    let selectedPlaces = [];
    let derivedDestination = String(body.destination || '').trim().slice(0, 120);

    if (hasSelectedPlaces || body.generateItinerary) {
      const validation = validateStateAndDestinations(rawTheme, body.selectedPlaces);
      if (!validation.ok) {
        return jsonResponse({ ok: false, code: validation.code, message: validation.message }, 400);
      }
      selectedPlaces = validation.destinationIds;
      if (!derivedDestination) {
        derivedDestination = selectedPlaces
          .map(id => validation.stateDef.destinations[id].label)
          .join(', ')
          .slice(0, 120);
      }
    }

    if (!name || !derivedDestination) {
      return jsonResponse({ ok: false, code: 'INVALID_TRIP', message: 'Trip name and destination are required.' }, 400);
    }

    const startDate = body.startDate ? String(body.startDate).slice(0, 10) : null;
    const endDate = body.endDate ? String(body.endDate).slice(0, 10) : null;
    if (startDate && endDate && endDate < startDate) {
      return jsonResponse({ ok: false, code: 'INVALID_DATES', message: 'End date cannot precede start date.' }, 400);
    }

    const travelers = Math.max(1, Math.min(50, Math.round(Number(body.travelers) || 2)));
    const budgetPaise = Math.max(0, Math.round(Number(body.budgetPaise ?? (Number(body.budget || 0) * 100)) || 0));
    const theme = STATE_CATALOG[rawTheme] ? rawTheme : 'rajasthan';
    const tripId = `trip-${crypto.randomUUID()}`;
    const durationDays = Math.max(1, Math.min(30, Math.round(Number(body.durationDays) || 3)));

    const generatedPlan = body.generateItinerary
      ? generateFlexibleItinerary(theme, selectedPlaces, durationDays)
      : [];
    const generatedItems = generatedPlan.map((item, idx) => ({
      id: `it-${crypto.randomUUID()}`,
      tripId,
      placeId: item.placeId || null,
      dayKey: item.dayKey,
      timeLabel: item.timeLabel,
      durationLabel: item.durationLabel,
      title: item.title,
      location: item.location,
      notes: item.notes,
      estimatedCostPaise: item.estimatedCostPaise,
      lat: item.lat ?? null,
      lng: item.lng ?? null,
      sortOrder: idx
    }));

    const estimatedPaise = generatedItems.reduce((sum, it) => sum + (it.estimatedCostPaise || 0), 0);

    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO trips (id, owner_id, name, destination, start_date, end_date, travelers, budget_paise, currency, theme, status, selected_places_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, 'upcoming', ?, ?, ?)`
          )
          .bind(tripId, userId, name, derivedDestination, startDate, endDate, travelers, budgetPaise, theme, JSON.stringify(selectedPlaces), now, now),
        db
          .prepare(`INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`)
          .bind(tripId, userId, now),
        ...generatedItems.map(it =>
          db
            .prepare(
              `INSERT INTO itinerary_items (id, trip_id, place_id, day_key, time_label, duration_label, title, location, notes, estimated_cost_paise, lat, lng, sort_order, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(it.id, tripId, it.placeId, it.dayKey, it.timeLabel, it.durationLabel, it.title, it.location, it.notes, it.estimatedCostPaise, it.lat, it.lng, it.sortOrder, userId, now)
        )
      ]);
    } catch (err) {
      console.error('[TripCreate]', err?.message || err);
      return jsonResponse({ ok: false, code: 'TRIP_CREATE_FAILED', message: err?.message || 'Could not create trip workspace.' }, 500);
    }

    await recordActivity(db, userId, tripId, 'trip_created', `Created trip "${name}"`, now);

    return jsonResponse({
      ok: true,
      trip: {
        id: tripId,
        name,
        destination: derivedDestination,
        startDate: startDate || '',
        endDate: endDate || '',
        travelers,
        budget: Math.round(budgetPaise / 100),
        budgetPaise,
        spent: 0,
        spentPaise: 0,
        estimated: Math.round(estimatedPaise / 100),
        estimatedPaise,
        theme,
        status: 'upcoming',
        selectedRouteId: null,
        selectedPlaces,
        bookingsCount: 0,
        role: 'Owner'
      },
      itineraryItems: generatedItems
    }, 201);
  }

  const tripMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)$/);
  if (tripMatch && method === 'DELETE') {
    const tripId = decodeURIComponent(tripMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership || membership.role !== 'owner') {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Only the trip owner can delete this trip.' }, 403);
    }

    try {
      const cleanupOps = [
        `DELETE FROM itinerary_items WHERE trip_id = ?`,
        `DELETE FROM expenses WHERE trip_id = ?`,
        `DELETE FROM booking_notes WHERE trip_id = ?`,
        `DELETE FROM trip_notes WHERE trip_id = ?`,
        `DELETE FROM activity_events WHERE trip_id = ?`,
        `DELETE FROM trip_share_links WHERE trip_id = ?`,
        `UPDATE trip_reviews SET trip_id = NULL WHERE trip_id = ?`,
        `UPDATE posts SET trip_id = NULL WHERE trip_id = ?`,
        `DELETE FROM bookings WHERE trip_id = ? AND user_id = ?`,
        `DELETE FROM trip_members WHERE trip_id = ?`,
      ];
      for (const sql of cleanupOps) {
        const stmt = sql.includes('AND user_id = ?')
          ? db.prepare(sql).bind(tripId, userId)
          : db.prepare(sql).bind(tripId);
        await stmt.run().catch(() => {});
      }
      const tripDel = await db.prepare(`DELETE FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).run();
      if (!tripDel?.meta?.changes) {
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Trip not found.' }, 404);
      }
    } catch (err) {
      console.error('[TripDelete]', err?.message || err);
      return jsonResponse({ ok: false, code: 'TRIP_DELETE_FAILED', message: err?.message || 'Could not delete trip due to a database error.' }, 500);
    }

    return jsonResponse({ ok: true, deletedTripId: tripId });
  }

  if (tripMatch && method === 'PATCH') {
    const tripId = decodeURIComponent(tripMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership || membership.role !== 'owner') {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const existing = await db.prepare(`SELECT * FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (!existing) {
      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Trip not found.' }, 404);
    }

    const name = body.name !== undefined ? String(body.name).trim().slice(0, 120) : existing.name;
    const destination = body.destination !== undefined ? String(body.destination).trim().slice(0, 120) : existing.destination;
    const startDate = body.startDate !== undefined ? (String(body.startDate).slice(0, 10) || null) : existing.start_date;
    const endDate = body.endDate !== undefined ? (String(body.endDate).slice(0, 10) || null) : existing.end_date;
    if (!name || !destination) {
      return jsonResponse({ ok: false, code: 'INVALID_TRIP', message: 'Trip name and destination cannot be empty.' }, 400);
    }
    if (startDate && endDate && endDate < startDate) {
      return jsonResponse({ ok: false, code: 'INVALID_DATES', message: 'End date cannot precede start date.' }, 400);
    }

    const travelers = body.travelers !== undefined
      ? Math.max(1, Math.min(50, Math.round(Number(body.travelers) || 1)))
      : existing.travelers;
    const budgetPaise = body.budgetPaise !== undefined
      ? Math.max(0, Math.round(Number(body.budgetPaise) || 0))
      : (body.budget !== undefined ? Math.max(0, Math.round(Number(body.budget) * 100)) : existing.budget_paise);
    const theme = body.theme !== undefined ? String(body.theme).slice(0, 32) : existing.theme;
    const status = body.status !== undefined && VALID_TRIP_STATUSES.has(body.status) ? body.status : existing.status;
    const selectedRouteId = body.selectedRouteId !== undefined
      ? (body.selectedRouteId ? String(body.selectedRouteId).slice(0, 64) : null)
      : existing.selected_route_id;
    const selectedPlacesJson = Array.isArray(body.selectedPlaces)
      ? JSON.stringify(body.selectedPlaces.map(p => String(p).slice(0, 64)).slice(0, 50))
      : existing.selected_places_json;

    const updRes = await db
      .prepare(
        `UPDATE trips
         SET name = ?, destination = ?, start_date = ?, end_date = ?, travelers = ?, budget_paise = ?,
             theme = ?, status = ?, selected_route_id = ?, selected_places_json = ?, updated_at = ?
         WHERE id = ? AND owner_id = ?`
      )
      .bind(name, destination, startDate, endDate, travelers, budgetPaise, theme, status, selectedRouteId, selectedPlacesJson, now, tripId, userId)
      .run();

    if (!updRes?.meta?.changes) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    await recordActivity(db, userId, tripId, 'trip_updated', `Updated trip "${name}"`, now);

    return jsonResponse({ ok: true });
  }

  if (path === '/api/workspace/jaipur/places' && method === 'POST') {
    const cooldownKey = `gemini_places:${userId}`;
    const cooldownRow = await db
      .prepare(`SELECT last_sent_at, window_count, window_started_at FROM email_cooldowns WHERE scope_key = ?`)
      .bind(cooldownKey)
      .first();
    if (cooldownRow) {
      if (now - Number(cooldownRow.last_sent_at) < 15_000) {
        return jsonResponse({ ok: false, code: 'AI_RATE_LIMITED', message: 'Please wait 15 seconds between AI place suggestion requests.', fallbackPlaces: getJaipurCatalogPlaces() }, 429);
      }
      const withinHour = now - Number(cooldownRow.window_started_at) < 3_600_000;
      if (withinHour && Number(cooldownRow.window_count) >= 10) {
        return jsonResponse({ ok: false, code: 'AI_RATE_LIMITED', message: 'Hourly AI place suggestion limit reached. You can still select from YatraSathi’s verified Jaipur places.', fallbackPlaces: getJaipurCatalogPlaces() }, 429);
      }
    }

    const body = await request.json().catch(() => ({}));
    const interests = Array.isArray(body.interests) ? body.interests : ['heritage'];

    const nextWindowStart = cooldownRow && (now - Number(cooldownRow.window_started_at) < 3_600_000)
      ? Number(cooldownRow.window_started_at)
      : now;
    const nextWindowCount = cooldownRow && (now - Number(cooldownRow.window_started_at) < 3_600_000)
      ? Number(cooldownRow.window_count) + 1
      : 1;
    await db
      .prepare(
        `INSERT INTO email_cooldowns (scope_key, last_sent_at, window_count, window_started_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scope_key) DO UPDATE SET
           last_sent_at = excluded.last_sent_at,
           window_count = excluded.window_count,
           window_started_at = excluded.window_started_at`
      )
      .bind(cooldownKey, now, nextWindowCount, nextWindowStart)
      .run();

    const cacheKey = interests.slice().sort().join('|').toLowerCase();
    const cachedAi = AI_SUGGEST_CACHE.get(cacheKey);
    if (cachedAi && now - cachedAi.ts < AI_SUGGEST_CACHE_TTL_MS) {
      return jsonResponse({ ...cachedAi.payload, cached: true });
    }
    try {
      const suggestionResult = await suggestJaipurPlaces({ interests }, env);
      const payload = {
        ok: true,
        model: suggestionResult.model,
        places: suggestionResult.places,
        verifiedCount: suggestionResult.verifiedCount,
        unverifiedCount: suggestionResult.unverifiedCount
      };
      AI_SUGGEST_CACHE.set(cacheKey, { ts: now, payload });
      if (AI_SUGGEST_CACHE.size > 50) {
        const firstKey = AI_SUGGEST_CACHE.keys().next().value;
        AI_SUGGEST_CACHE.delete(firstKey);
      }
      return jsonResponse(payload);
    } catch (err) {
      return jsonResponse(
        {
          ok: false,
          code: err?.code || 'GEMINI_ERROR',
          message: err?.message || 'Could not fetch Gemini place suggestions.',
          fallbackPlaces: getJaipurCatalogPlaces()
        },
        err?.status || 502
      );
    }
  }

  const aiItMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/ai-itinerary$/);
  if (aiItMatch && method === 'POST') {
    const tripId = decodeURIComponent(aiItMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership || membership.role !== 'owner') {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Only the trip owner can generate an AI itinerary for this trip.' }, 403);
    }

    const tripRow = await db.prepare(`SELECT id, theme, selected_places_json, start_date, end_date FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (!tripRow) {
      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Trip not found.' }, 404);
    }

    const body = await request.json().catch(() => ({}));
    const stateKey = String(body.stateKey || tripRow.theme || 'rajasthan').trim();
    const rawPlaces = Array.isArray(body.selectedPlaces)
      ? body.selectedPlaces
      : safeJsonParse(tripRow.selected_places_json, []);
    const fallbackPlaces = (!Array.isArray(rawPlaces) || rawPlaces.length === 0) && STATE_CATALOG[stateKey]
      ? [Object.keys(STATE_CATALOG[stateKey].destinations)[0]]
      : rawPlaces;

    const validation = validateStateAndDestinations(stateKey, fallbackPlaces);
    if (!validation.ok) {
      return jsonResponse({ ok: false, code: validation.code, message: validation.message }, 400);
    }

    // First version of Gemini AI itinerary generation supports Jaipur only
    if (stateKey !== 'rajasthan' || validation.destinationIds.length !== 1 || validation.destinationIds[0] !== 'jaipur') {
      return jsonResponse({
        ok: false,
        code: 'AI_DESTINATION_UNSUPPORTED',
        message: 'Gemini AI itinerary generation currently supports Jaipur only. You can plan other destinations manually.'
      }, 400);
    }

    // Per-user AI rate limit (15s cooldown, max 10 successful generations/hour)
    const cooldownKey = `gemini_ai:${userId}`;
    const cooldownRow = await db
      .prepare(`SELECT last_sent_at, window_count, window_started_at FROM email_cooldowns WHERE scope_key = ?`)
      .bind(cooldownKey)
      .first();
    if (cooldownRow) {
      if (now - Number(cooldownRow.last_sent_at) < 15_000) {
        const retryAfterSeconds = Math.max(1, Math.ceil((15_000 - (now - Number(cooldownRow.last_sent_at))) / 1000));
        return jsonResponse({ ok: false, code: 'AI_RATE_LIMITED', limitType: 'cooldown', retryAfterSeconds, message: `Please wait ${retryAfterSeconds} seconds between AI itinerary requests.` }, 429);
      }
      const withinHour = now - Number(cooldownRow.window_started_at) < 3_600_000;
      if (withinHour && Number(cooldownRow.window_count) >= 10) {
        const retryAfterSeconds = Math.max(1, Math.ceil((3_600_000 - (now - Number(cooldownRow.window_started_at))) / 1000));
        const mins = Math.floor(retryAfterSeconds / 60);
        const secs = retryAfterSeconds % 60;
        const waitLabel = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
        return jsonResponse({
          ok: false,
          code: 'AI_RATE_LIMITED',
          limitType: 'hourly',
          retryAfterSeconds,
          resetAt: Number(cooldownRow.window_started_at) + 3_600_000,
          message: `Hourly AI itinerary limit reached. Retry in ${waitLabel} or use Customize Your Own.`
        }, 429);
      }
    }

    let durationDays = Math.round(Number(body.durationDays) || 0);
    if (!durationDays && tripRow.start_date && tripRow.end_date) {
      const diff = Math.round((new Date(tripRow.end_date) - new Date(tripRow.start_date)) / 86_400_000) + 1;
      if (Number.isFinite(diff) && diff >= 1) durationDays = diff;
    }
    durationDays = Math.max(1, Math.min(14, durationDays || 3));

    const profilePrefRow = await db
      .prepare(`SELECT pacing, budget_pref, interests_json FROM user_profiles WHERE user_id = ?`)
      .bind(userId)
      .first();
    const profileInterests = safeJsonParse(profilePrefRow?.interests_json, []);
    const preferences = {
      pacing: body.pacing || profilePrefRow?.pacing || 'relaxed',
      budgetPref: body.budgetPref || profilePrefRow?.budget_pref || 'balanced',
      interests: Array.isArray(body.interests) && body.interests.length
        ? body.interests
        : (Array.isArray(profileInterests) && profileInterests.length ? profileInterests : ['heritage', 'food'])
    };

    const rankPlacesByPreferences = (catalog, prefs) => {
      const interestCats = new Map([
        ['heritage', ['Forts and Heritage', 'Museums and Culture', 'Temples and Spiritual Places']],
        ['food', ['Food and Cultural Experiences']],
        ['markets', ['Markets and Shopping']],
        ['nature', ['Gardens and Outdoor Attractions']]
      ]);
      const wantedCats = new Set();
      (Array.isArray(prefs?.interests) ? prefs.interests : []).forEach(tag => {
        (interestCats.get(String(tag).toLowerCase()) || []).forEach(c => wantedCats.add(c));
      });
      const budgetPref = String(prefs?.budgetPref || 'balanced').toLowerCase();

      return catalog
        .map((p, origIdx) => {
          let score = 0;
          if (wantedCats.size > 0 && wantedCats.has(p.category)) score += 100;
          const cost = Number(p.estimatedCostPaise || 0);
          if (budgetPref === 'budget') {
            score += cost === 0 ? 30 : (cost <= 50000 ? 15 : -10);
          } else if (budgetPref === 'luxury') {
            score += cost >= 45000 ? 30 : (cost > 0 ? 15 : 0);
          } else {
            score += cost <= 120000 ? 10 : 0;
          }
          return { p, score, origIdx };
        })
        .sort((a, b) => (b.score - a.score) || (a.origIdx - b.origIdx))
        .map(x => x.p);
    };

    const buildFallbackTwoOptions = (placeIds, days, prefs) => {
      const catalog = getJaipurCatalogPlaces().filter(p => p.verified && Number.isFinite(p.lat) && Number.isFinite(p.lng));
      const allowedSet = new Set(placeIds);
      const pool = catalog.filter(p => allowedSet.has(p.placeId));
      const ranked = rankPlacesByPreferences(pool.length >= 2 ? pool : catalog, prefs);
      const pacing = String(prefs?.pacing || 'relaxed').toLowerCase();
      const perDay = pacing === 'fast' ? 4 : (pacing === 'balanced' ? 3 : 2);
      const paceTimesA = pacing === 'fast'
        ? ['08:30 AM', '11:00 AM', '02:30 PM', '05:30 PM']
        : (pacing === 'balanced' ? ['09:30 AM', '01:30 PM', '05:00 PM'] : ['10:30 AM', '04:00 PM']);
      const paceTimesB = pacing === 'fast'
        ? ['09:30 AM', '12:30 PM', '03:30 PM', '06:30 PM']
        : (pacing === 'balanced' ? ['11:00 AM', '03:00 PM', '06:00 PM'] : ['12:00 PM', '05:30 PM']);

      const makeOption = (id, title, summary, list, times) => {
        const items = [];
        let idx = 0;
        for (let d = 1; d <= days; d++) {
          const dayKey = `day-${d}`;
          let count = 0;
          while (count < perDay && idx < list.length) {
            const p = list[idx++];
            items.push({
              placeId: p.placeId,
              dayKey,
              timeLabel: times[count % times.length] || p.timeLabel || '10:00 AM',
              durationLabel: p.durationLabel || '90 mins',
              title: p.title || p.name || 'Jaipur Highlight',
              location: p.location || 'Jaipur, Rajasthan',
              notes: `Curated suggestion (verify locally): ${p.notes || p.title || p.name || 'Jaipur Highlight'}`,
              estimatedCostPaise: p.estimatedCostPaise || 0,
              lat: p.lat,
              lng: p.lng
            });
            count++;
          }
          if (count === 0) {
            items.push({
              placeId: null,
              dayKey,
              timeLabel: '10:00 AM',
              durationLabel: 'Flexible',
              title: 'Open Exploration Day — Jaipur',
              location: 'Jaipur, Rajasthan',
              notes: 'Open day for local cafés, shopping, or rest.',
              estimatedCostPaise: 0,
              lat: null,
              lng: null
            });
          }
        }
        return { id, title, summary, items };
      };

      const totalNeeded = Math.max(2, days * perDay);
      const primary = ranked.slice(0, totalNeeded);
      const altSlice = ranked.length > primary.length
        ? ranked.slice(1, 1 + totalNeeded).reverse()
        : primary.slice().reverse();
      const interestText = (Array.isArray(prefs?.interests) && prefs.interests.length)
        ? prefs.interests.join(', ')
        : 'heritage, food';
      return {
        options: [
          makeOption('option1', `Option 1 / Route A — ${pacing.charAt(0).toUpperCase() + pacing.slice(1)} (${prefs?.budgetPref || 'balanced'})`, `Tailored for ${pacing} pace, ${prefs?.budgetPref || 'balanced'} budget, and ${interestText}.`, primary, paceTimesA),
          makeOption('option2', 'Option 2 / Route B — Alternative Order & Sunset Pace', `Reordered ${pacing}-pace route focusing on ${interestText} with later starts.`, altSlice, paceTimesB)
        ],
        unmatchedCount: 0,
        model: 'curated-fallback',
        durationDays: days,
        fallbackUsed: true
      };
    };

    let aiResult;
    try {
      const verifiedCatalog = getJaipurCatalogPlaces().filter(p => p.verified && Number.isFinite(p.lat) && Number.isFinite(p.lng));
      const selectedPlaceIds = Array.isArray(body.selectedPlaceIds) && body.selectedPlaceIds.length > 0
        ? body.selectedPlaceIds
        : rankPlacesByPreferences(verifiedCatalog, preferences).slice(0, 14).map(p => p.placeId);
      try {
        aiResult = await generateGeminiJaipurOptions(
          { selectedPlaceIds, durationDays, preferences },
          env
        );
      } catch (gemErr) {
        const fallbackCodes = new Set(['GEMINI_TIMEOUT', 'GEMINI_TEMPORARILY_BUSY', 'GEMINI_QUOTA_EXCEEDED', 'GEMINI_NETWORK_ERROR', 'GEMINI_NOT_CONFIGURED']);
        if (!fallbackCodes.has(gemErr?.code)) throw gemErr;
        aiResult = buildFallbackTwoOptions(selectedPlaceIds, durationDays, preferences);
      }

      // Charge per-user rate-limit allowance only after a successful generation
      const nextWindowStart = cooldownRow && (now - Number(cooldownRow.window_started_at) < 3_600_000)
        ? Number(cooldownRow.window_started_at)
        : now;
      const nextWindowCount = cooldownRow && (now - Number(cooldownRow.window_started_at) < 3_600_000)
        ? Number(cooldownRow.window_count) + 1
        : 1;
      await db
        .prepare(
          `INSERT INTO email_cooldowns (scope_key, last_sent_at, window_count, window_started_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(scope_key) DO UPDATE SET
             last_sent_at = excluded.last_sent_at,
             window_count = excluded.window_count,
             window_started_at = excluded.window_started_at`
        )
        .bind(cooldownKey, now, nextWindowCount, nextWindowStart)
        .run();

      return jsonResponse({
        ok: true,
        tripId,
        model: aiResult.model,
        durationDays: aiResult.durationDays,
        options: aiResult.options,
        unmatchedCount: aiResult.unmatchedCount,
        fallbackUsed: Boolean(aiResult.fallbackUsed),
        disclaimer: 'AI-generated suggestions only — illustrative routes, not verified live directions, travel times, opening hours, availability, or prices.'
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, code: err?.code || 'GEMINI_ERROR', message: err?.message || 'Could not generate AI itinerary.' },
        err?.status || 502
      );
    }

    const savedItems = aiResult.items.map((item, idx) => ({
      id: `it-${crypto.randomUUID()}`,
      tripId,
      placeId: item.placeId,
      dayKey: item.dayKey,
      timeLabel: item.timeLabel,
      durationLabel: item.durationLabel,
      title: item.title,
      location: item.location,
      notes: item.notes,
      estimatedCostPaise: item.estimatedCostPaise,
      lat: item.lat,
      lng: item.lng,
      sortOrder: idx
    }));

    await db.batch([
      db.prepare(`DELETE FROM itinerary_items WHERE trip_id = ?`).bind(tripId),
      ...savedItems.map(it =>
        db
          .prepare(
            `INSERT INTO itinerary_items (id, trip_id, place_id, day_key, time_label, duration_label, title, location, notes, estimated_cost_paise, lat, lng, sort_order, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(it.id, tripId, it.placeId, it.dayKey, it.timeLabel, it.durationLabel, it.title, it.location, it.notes, it.estimatedCostPaise, it.lat, it.lng, it.sortOrder, userId, now)
      )
    ]);

    await recordActivity(db, userId, tripId, 'ai_itinerary_generated', `Generated ${durationDays}-day Gemini itinerary suggestion`, now);

    return jsonResponse({
      ok: true,
      tripId,
      model: aiResult.model,
      unmatchedCount: aiResult.unmatchedCount,
      disclaimer: 'AI-generated suggestions only — not verified live directions, travel times, opening hours, availability, or prices.',
      itineraryItems: savedItems
    });
  }

  const itReplaceMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/itinerary$/);
  if (itReplaceMatch && method === 'PUT') {
    const tripId = decodeURIComponent(itReplaceMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership || membership.role !== 'owner') {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Only the trip owner can save this itinerary.' }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
    const savedItems = [];

    for (let idx = 0; idx < rawItems.length; idx++) {
      const raw = rawItems[idx];
      const placeId = raw?.placeId ? String(raw.placeId).trim() : null;
      const verified = placeId ? findVerifiedPlaceById('rajasthan', ['jaipur'], placeId) : null;

      if (placeId && !verified) {
        return jsonResponse({ ok: false, code: 'INVALID_PLACE', message: `Unsupported place "${placeId}".` }, 400);
      }

      const title = verified ? verified.title : String(raw?.title || '').trim().slice(0, 140);
      if (!title) continue;

      savedItems.push({
        id: `it-${crypto.randomUUID()}`,
        tripId,
        placeId: verified ? verified.placeId : null,
        dayKey: String(raw?.dayKey || 'day-1').slice(0, 32),
        timeLabel: String(raw?.timeLabel || verified?.timeLabel || '10:00 AM').slice(0, 32),
        durationLabel: String(raw?.durationLabel || verified?.durationLabel || '60 mins').slice(0, 32),
        title,
        location: verified ? verified.location : String(raw?.location || 'Jaipur, Rajasthan').slice(0, 140),
        notes: String(raw?.notes || verified?.notes || '').slice(0, 300),
        estimatedCostPaise: verified ? verified.estimatedCostPaise : Math.max(0, Math.round(Number(raw?.estimatedCostPaise) || 0)),
        lat: verified ? verified.lat : null,
        lng: verified ? verified.lng : null,
        sortOrder: idx
      });
    }

    await db.batch([
      db.prepare(`DELETE FROM itinerary_items WHERE trip_id = ?`).bind(tripId),
      ...savedItems.map(it =>
        db
          .prepare(
            `INSERT INTO itinerary_items (id, trip_id, place_id, day_key, time_label, duration_label, title, location, notes, estimated_cost_paise, lat, lng, sort_order, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(it.id, tripId, it.placeId, it.dayKey, it.timeLabel, it.durationLabel, it.title, it.location, it.notes, it.estimatedCostPaise, it.lat, it.lng, it.sortOrder, userId, now)
      )
    ]);

    await recordActivity(db, userId, tripId, 'itinerary_saved', `Saved ${savedItems.length}-stop Jaipur itinerary`, now);
    return jsonResponse({ ok: true, tripId, itineraryItems: savedItems });
  }

  const itCreateMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/itinerary$/);
  if (itCreateMatch && method === 'POST') {
    const tripId = decodeURIComponent(itCreateMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const title = String(body.title || '').trim().slice(0, 140);
    if (!title) {
      return jsonResponse({ ok: false, code: 'INVALID_ITEM', message: 'Activity title is required.' }, 400);
    }
    const dayKey = String(body.dayKey || 'day-1').slice(0, 32);
    const timeLabel = String(body.timeLabel || '10:00 AM').slice(0, 32);
    const durationLabel = String(body.durationLabel || '60 mins').slice(0, 32);
    const location = String(body.location || '').trim().slice(0, 140);
    const notes = String(body.notes || '').trim().slice(0, 400);
    const estimatedCostPaise = Math.max(0, Math.round(Number(body.estimatedCostPaise ?? (Number(body.estimatedCost || 0) * 100)) || 0));
    const itemId = `it-${crypto.randomUUID()}`;

    await db
      .prepare(
        `INSERT INTO itinerary_items (id, trip_id, day_key, time_label, duration_label, title, location, notes, estimated_cost_paise, sort_order, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(itemId, tripId, dayKey, timeLabel, durationLabel, title, location, notes, estimatedCostPaise, userId, now)
      .run();

    await recordActivity(db, userId, tripId, 'itinerary_added', `Added "${title}" to itinerary`, now);

    return jsonResponse({
      ok: true,
      item: { id: itemId, tripId, dayKey, timeLabel, durationLabel, title, location, notes, estimatedCostPaise }
    }, 201);
  }

  const itDeleteMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/itinerary\/([^/]+)$/);
  if (itDeleteMatch && method === 'DELETE') {
    const tripId = decodeURIComponent(itDeleteMatch[1]);
    const itemId = decodeURIComponent(itDeleteMatch[2]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const delRes = await db
      .prepare(
        `DELETE FROM itinerary_items
         WHERE id = ? AND trip_id = ?
           AND (created_by = ? OR EXISTS (SELECT 1 FROM trips t WHERE t.id = itinerary_items.trip_id AND t.owner_id = ?))`
      )
      .bind(itemId, tripId, userId, userId)
      .run();
    if (!delRes?.meta?.changes) {
      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Itinerary item not found.' }, 404);
    }
    return jsonResponse({ ok: true });
  }

  const expCreateMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/expenses$/);
  if (expCreateMatch && method === 'POST') {
    const tripId = decodeURIComponent(expCreateMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const category = VALID_EXPENSE_CATEGORIES.has(body.category) ? body.category : 'other';
    const amountPaise = Math.round(Number(body.amountPaise) || 0);
    const note = String(body.note || '').trim().slice(0, 200);
    const spentOn = String(body.date || new Date(now).toISOString().split('T')[0]).slice(0, 10);
    if (amountPaise <= 0 || !note) {
      return jsonResponse({ ok: false, code: 'INVALID_EXPENSE', message: 'Positive amount and description are required.' }, 400);
    }

    const expId = `exp-${crypto.randomUUID()}`;
    const authorName = String(sessionUser.name || sessionUser.email || 'Traveler').slice(0, 80);

    await db
      .prepare(
        `INSERT INTO expenses (id, trip_id, created_by, author_name, category, amount_paise, currency, spent_on, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?)`
      )
      .bind(expId, tripId, userId, authorName, category, amountPaise, spentOn, note, now, now)
      .run();

    await recordActivity(db, userId, tripId, 'expense_logged', `Logged ₹${Math.round(amountPaise / 100).toLocaleString('en-IN')} (${note})`, now);

    return jsonResponse({
      ok: true,
      expense: { id: expId, tripId, category, amountPaise, date: spentOn, note, author: authorName }
    }, 201);
  }

  const expItemMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/expenses\/([^/]+)$/);
  if (expItemMatch) {
    const tripId = decodeURIComponent(expItemMatch[1]);
    const expId = decodeURIComponent(expItemMatch[2]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    if (method === 'PATCH') {
      const body = await request.json().catch(() => ({}));
      const category = VALID_EXPENSE_CATEGORIES.has(body.category) ? body.category : 'other';
      const amountPaise = Math.round(Number(body.amountPaise) || 0);
      const note = String(body.note || '').trim().slice(0, 200);
      const spentOn = String(body.date || new Date(now).toISOString().split('T')[0]).slice(0, 10);
      if (amountPaise <= 0 || !note) {
        return jsonResponse({ ok: false, code: 'INVALID_EXPENSE', message: 'Positive amount and description are required.' }, 400);
      }

      const updExp = await db
        .prepare(
          `UPDATE expenses SET category = ?, amount_paise = ?, spent_on = ?, note = ?, updated_at = ?
           WHERE id = ? AND trip_id = ?
             AND (created_by = ? OR EXISTS (SELECT 1 FROM trips t WHERE t.id = expenses.trip_id AND t.owner_id = ?))`
        )
        .bind(category, amountPaise, spentOn, note, now, expId, tripId, userId, userId)
        .run();
      if (!updExp?.meta?.changes) {
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Expense not found.' }, 404);
      }

      return jsonResponse({ ok: true });
    }

    if (method === 'DELETE') {
      const delExp = await db
        .prepare(
          `DELETE FROM expenses
           WHERE id = ? AND trip_id = ?
             AND (created_by = ? OR EXISTS (SELECT 1 FROM trips t WHERE t.id = expenses.trip_id AND t.owner_id = ?))`
        )
        .bind(expId, tripId, userId, userId)
        .run();
      if (!delExp?.meta?.changes) {
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Expense not found.' }, 404);
      }
      return jsonResponse({ ok: true });
    }
  }

  const bookCreateMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/booking-notes$/);
  if (bookCreateMatch && method === 'POST') {
    const tripId = decodeURIComponent(bookCreateMatch[1]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const category = VALID_BOOKING_CATEGORIES.has(body.category) ? body.category : 'other';
    const provider = String(body.provider || '').trim().slice(0, 140);
    if (!provider) {
      return jsonResponse({ ok: false, code: 'INVALID_BOOKING_NOTE', message: 'Provider or title is required.' }, 400);
    }
    const reference = String(body.reference || '').trim().slice(0, 64);
    const notes = String(body.notes || '').trim().slice(0, 300);
    const amountPaise = Math.max(0, Math.round(Number(body.amountPaise ?? (Number(body.amount || 0) * 100)) || 0));
    const isSimulated = body.isSimulated ? 1 : 0;
    const noteId = `bnote-${crypto.randomUUID()}`;

    await db
      .prepare(
        `INSERT INTO booking_notes (id, trip_id, user_id, category, provider, reference_code, notes, amount_paise, is_simulated, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(noteId, tripId, userId, category, provider, reference, notes, amountPaise, isSimulated, now)
      .run();

    await recordActivity(db, userId, tripId, 'booking_note_saved', `Saved booking note "${provider}"`, now);

    return jsonResponse({
      ok: true,
      bookingNote: {
        id: noteId,
        tripId,
        category,
        provider,
        reference,
        notes,
        amountPaise,
        isSimulated: Boolean(isSimulated),
        createdAt: now
      }
    }, 201);
  }

  const bookDelMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/booking-notes\/([^/]+)$/);
  if (bookDelMatch && method === 'DELETE') {
    const tripId = decodeURIComponent(bookDelMatch[1]);
    const noteId = decodeURIComponent(bookDelMatch[2]);
    const membership = await getTripMembership(db, tripId, userId);
    if (!membership) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const delNote = await db
      .prepare(
        `DELETE FROM booking_notes
         WHERE id = ? AND trip_id = ?
           AND (user_id = ? OR EXISTS (SELECT 1 FROM trips t WHERE t.id = booking_notes.trip_id AND t.owner_id = ?))`
      )
      .bind(noteId, tripId, userId, userId)
      .run();
    if (!delNote?.meta?.changes) {
      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Booking note not found.' }, 404);
    }
    return jsonResponse({ ok: true });
  }

  if (path === '/api/workspace/reviews' && method === 'GET') {
    const res = await db
      .prepare(
        `SELECT id, trip_id, title, location, rating, body, photo_data_url, photo_mime, photo_bytes, visibility, created_at, updated_at
         FROM trip_reviews
         WHERE user_id = ?
         ORDER BY created_at DESC`
      )
      .bind(userId)
      .all();
    return jsonResponse({
      ok: true,
      reviews: (res.results || []).map(r => ({
        id: r.id,
        tripId: r.trip_id || null,
        title: r.title,
        location: r.location || '',
        rating: Number(r.rating) || 5,
        body: r.body,
        photoDataUrl: r.photo_data_url || null,
        photoMime: r.photo_mime || null,
        photoBytes: Number(r.photo_bytes) || 0,
        visibility: 'private',
        createdAt: Number(r.created_at) || 0,
        updatedAt: Number(r.updated_at) || 0
      }))
    });
  }

  if (path === '/api/workspace/reviews' && method === 'POST') {
    const revSetting = await db.prepare(`SELECT value_json FROM platform_settings WHERE key = 'review_posting_enabled'`).first().catch(() => null);
    if (revSetting && revSetting.value_json === 'false') {
      return jsonResponse({ ok: false, code: 'REVIEW_POSTING_DISABLED', message: 'Review posting is currently paused by the administrator.' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const title = String(body.title || '').trim().slice(0, 120);
    const reviewBody = String(body.body || '').trim().slice(0, 2000);
    const location = String(body.location || '').trim().slice(0, 120);
    const rating = Math.round(Number(body.rating));
    const tripId = body.tripId ? String(body.tripId).trim().slice(0, 64) : null;

    if (!title || !reviewBody) {
      return jsonResponse({ ok: false, code: 'INVALID_REVIEW', message: 'Review title and notes are required.' }, 400);
    }
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      return jsonResponse({ ok: false, code: 'INVALID_RATING', message: 'Rating must be between 1 and 5.' }, 400);
    }
    if (tripId) {
      const membership = await getTripMembership(db, tripId, userId);
      if (!membership) {
        return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
      }
    }

    const photoCheck = validateReviewPhotoDataUrl(body.photoDataUrl);
    if (!photoCheck.ok) {
      return jsonResponse({ ok: false, code: photoCheck.code, message: photoCheck.message }, 400);
    }

    const reviewId = `rev-${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO trip_reviews (id, user_id, trip_id, title, location, rating, body, photo_data_url, photo_mime, photo_bytes, visibility, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private', ?, ?)`
      )
      .bind(
        reviewId,
        userId,
        tripId,
        title,
        location,
        rating,
        reviewBody,
        photoCheck.dataUrl,
        photoCheck.mime,
        photoCheck.bytes,
        now,
        now
      )
      .run();

    await recordActivity(db, userId, tripId, 'review_created', `Saved private trip review "${title}"`, now);

    return jsonResponse({
      ok: true,
      review: {
        id: reviewId,
        tripId,
        title,
        location,
        rating,
        body: reviewBody,
        photoDataUrl: photoCheck.dataUrl,
        photoMime: photoCheck.mime,
        photoBytes: photoCheck.bytes,
        visibility: 'private',
        createdAt: now,
        updatedAt: now
      }
    }, 201);
  }

  const reviewMatch = path.match(/^\/api\/workspace\/reviews\/([^/]+)$/);
  if (reviewMatch) {
    const reviewId = decodeURIComponent(reviewMatch[1]);
    if (method === 'PATCH') {
      const existing = await db
        .prepare(`SELECT * FROM trip_reviews WHERE id = ? AND user_id = ?`)
        .bind(reviewId, userId)
        .first();
      if (!existing) {
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Review not found or access denied.' }, 404);
      }

      const body = await request.json().catch(() => ({}));
      const title = body.title !== undefined ? String(body.title).trim().slice(0, 120) : existing.title;
      const reviewBody = body.body !== undefined ? String(body.body).trim().slice(0, 2000) : existing.body;
      const location = body.location !== undefined ? String(body.location).trim().slice(0, 120) : existing.location;
      const rating = body.rating !== undefined ? Math.round(Number(body.rating)) : Number(existing.rating);

      if (!title || !reviewBody || !Number.isFinite(rating) || rating < 1 || rating > 5) {
        return jsonResponse({ ok: false, code: 'INVALID_REVIEW', message: 'Valid title, rating (1-5), and notes are required.' }, 400);
      }

      let photoDataUrl = existing.photo_data_url;
      let photoMime = existing.photo_mime;
      let photoBytes = Number(existing.photo_bytes) || 0;
      if (body.photoDataUrl !== undefined) {
        const photoCheck = validateReviewPhotoDataUrl(body.photoDataUrl);
        if (!photoCheck.ok) {
          return jsonResponse({ ok: false, code: photoCheck.code, message: photoCheck.message }, 400);
        }
        photoDataUrl = photoCheck.dataUrl;
        photoMime = photoCheck.mime;
        photoBytes = photoCheck.bytes;
      }

      const upd = await db
        .prepare(
          `UPDATE trip_reviews
           SET title = ?, location = ?, rating = ?, body = ?, photo_data_url = ?, photo_mime = ?, photo_bytes = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(title, location, rating, reviewBody, photoDataUrl, photoMime, photoBytes, now, reviewId, userId)
        .run();

      if (!upd?.meta?.changes) {
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Review not found.' }, 404);
      }

      return jsonResponse({
        ok: true,
        review: {
          id: reviewId,
          tripId: existing.trip_id || null,
          title,
          location,
          rating,
          body: reviewBody,
          photoDataUrl,
          photoMime,
          photoBytes,
          visibility: 'private',
          createdAt: Number(existing.created_at) || 0,
          updatedAt: now
        }
      });
    }

    if (method === 'DELETE') {
      const del = await db
        .prepare(`DELETE FROM trip_reviews WHERE id = ? AND user_id = ?`)
        .bind(reviewId, userId)
        .run();
      if (!del?.meta?.changes) {
        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Review not found or access denied.' }, 404);
      }
      return jsonResponse({ ok: true });
    }
  }

  // --- Private Personal Notes (Owner-Only, Trip-Verified) ---
  async function verifyUserOwnsTrip(tripId, tripType = 'planner') {
    const ownedTrip = await db.prepare(`SELECT id FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (ownedTrip) return true;
    if (tripType && tripType !== 'planner') {
      const ownedBooking = await db.prepare(`SELECT id FROM bookings WHERE id = ? AND user_id = ?`).bind(tripId, userId).first();
      if (ownedBooking) return true;
    }
    return false;
  }

  function mapTripNoteRow(r) {
    let checklist = [];
    try {
      const parsed = JSON.parse(r.checklist_json || '[]');
      if (Array.isArray(parsed)) checklist = parsed;
    } catch {}
    return {
      id: r.id,
      tripId: r.trip_id,
      tripType: r.trip_type || 'planner',
      title: r.title || '',
      body: r.body || '',
      checklist,
      pinned: Boolean(r.pinned),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  if (path === '/api/workspace/notes' && method === 'GET') {
    const tripId = String(url.searchParams.get('tripId') || '').trim();
    const tripType = String(url.searchParams.get('tripType') || 'planner').trim();
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    if (!tripId) {
      return jsonResponse({ ok: false, code: 'TRIP_ID_REQUIRED', message: 'tripId is required.' }, 400);
    }
    const owns = await verifyUserOwnsTrip(tripId, tripType);
    if (!owns) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }
    const where = [`user_id = ?`, `trip_id = ?`];
    const params = [userId, tripId];
    if (q) {
      where.push(`(LOWER(title) LIKE ? OR LOWER(body) LIKE ? OR LOWER(checklist_json) LIKE ?)`);
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const res = await db
      .prepare(
        `SELECT id, user_id, trip_id, trip_type, title, body, checklist_json, pinned, created_at, updated_at
         FROM trip_notes
         WHERE ${where.join(' AND ')}
         ORDER BY pinned DESC, updated_at DESC`
      )
      .bind(...params)
      .all();
    return jsonResponse({ ok: true, notes: (res.results || []).map(mapTripNoteRow) });
  }

  if (path === '/api/workspace/notes' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const tripId = String(body.tripId || '').trim();
    const tripType = String(body.tripType || 'planner').trim().slice(0, 32) || 'planner';
    const title = String(body.title || '').trim().slice(0, 120);
    const text = String(body.body || '').slice(0, 2000);
    const pinned = body.pinned ? 1 : 0;
    const checklist = Array.isArray(body.checklist)
      ? body.checklist
          .map(item => ({
            id: String(item?.id || crypto.randomUUID()).slice(0, 48),
            text: String(item?.text || '').trim().slice(0, 200),
            done: Boolean(item?.done),
            category: String(item?.category || 'todo').trim().slice(0, 24),
          }))
          .filter(item => item.text)
          .slice(0, 50)
      : [];

    if (!tripId) {
      return jsonResponse({ ok: false, code: 'TRIP_ID_REQUIRED', message: 'tripId is required.' }, 400);
    }
    const owns = await verifyUserOwnsTrip(tripId, tripType);
    if (!owns) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }

    const noteId = `note_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO trip_notes (id, user_id, trip_id, trip_type, title, body, checklist_json, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(noteId, userId, tripId, tripType, title || 'Untitled Note', text, JSON.stringify(checklist), pinned, nowIso, nowIso)
      .run();

    const row = await db.prepare(`SELECT * FROM trip_notes WHERE id = ? AND user_id = ?`).bind(noteId, userId).first();
    return jsonResponse({ ok: true, note: mapTripNoteRow(row) }, 201);
  }

  const noteMatch = path.match(/^\/api\/workspace\/notes\/([^/]+)$/);
  if (noteMatch) {
    const noteId = decodeURIComponent(noteMatch[1]);
    const existing = await db.prepare(`SELECT * FROM trip_notes WHERE id = ? AND user_id = ?`).bind(noteId, userId).first();
    if (!existing) {
      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Note not found or access denied.' }, 404);
    }

    if (method === 'PUT') {
      const body = await request.json().catch(() => ({}));
      const title = body.title !== undefined ? String(body.title || '').trim().slice(0, 120) : existing.title;
      const text = body.body !== undefined ? String(body.body || '').slice(0, 2000) : existing.body;
      const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : existing.pinned;
      const checklist = body.checklist !== undefined
        ? (Array.isArray(body.checklist)
            ? body.checklist
                .map(item => ({
                  id: String(item?.id || crypto.randomUUID()).slice(0, 48),
                  text: String(item?.text || '').trim().slice(0, 200),
                  done: Boolean(item?.done),
                  category: String(item?.category || 'todo').trim().slice(0, 24),
                }))
                .filter(item => item.text)
                .slice(0, 50)
            : [])
        : JSON.parse(existing.checklist_json || '[]');
      const nowIso = new Date().toISOString();

      await db
        .prepare(
          `UPDATE trip_notes
           SET title = ?, body = ?, checklist_json = ?, pinned = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(title || 'Untitled Note', text, JSON.stringify(checklist), pinned, nowIso, noteId, userId)
        .run();

      const updated = await db.prepare(`SELECT * FROM trip_notes WHERE id = ? AND user_id = ?`).bind(noteId, userId).first();
      return jsonResponse({ ok: true, note: mapTripNoteRow(updated) });
    }

    if (method === 'DELETE') {
      await db.prepare(`DELETE FROM trip_notes WHERE id = ? AND user_id = ?`).bind(noteId, userId).run();
      return jsonResponse({ ok: true, deletedNoteId: noteId });
    }
  }

  // Export & Share (Personal notes NEVER included in share; export includes only if includeNotes=1 & owner)
  const tripExportMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/(export|share)$/);
  if (tripExportMatch && method === 'GET') {
    const tripId = decodeURIComponent(tripExportMatch[1]);
    const mode = tripExportMatch[2];
    const trip = await db.prepare(`SELECT * FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (!trip) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }
    const itemsRes = await db
      .prepare(`SELECT day_key, time_label, duration_label, title, location, estimated_cost_paise FROM itinerary_items WHERE trip_id = ? ORDER BY sort_order ASC`)
      .bind(tripId)
      .all();

    const payload = {
      ok: true,
      trip: {
        id: trip.id,
        name: trip.name,
        destination: trip.destination,
        startDate: trip.start_date,
        endDate: trip.end_date,
        travelers: Number(trip.travelers || 1),
        budgetINR: Number(trip.budget_inr || 0),
      },
      itinerary: itemsRes.results || [],
    };

    if (mode === 'export' && url.searchParams.get('includeNotes') === '1') {
      const notesRes = await db
        .prepare(`SELECT title, body, checklist_json, pinned, updated_at FROM trip_notes WHERE trip_id = ? AND user_id = ? ORDER BY pinned DESC, updated_at DESC`)
        .bind(tripId, userId)
        .all();
      payload.personalNotes = (notesRes.results || []).map(r => ({
        title: r.title,
        body: r.body,
        checklist: JSON.parse(r.checklist_json || '[]'),
        pinned: Boolean(r.pinned),
        updatedAt: r.updated_at,
      }));
    }

    return jsonResponse(payload);
  }

  const tripRouteMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/route$/);
  if (tripRouteMatch && (method === 'PUT' || method === 'PATCH')) {
    const tripId = decodeURIComponent(tripRouteMatch[1]);
    const body = await request.json().catch(() => ({}));
    const selectedRouteId = ['scenic', 'direct'].includes(body.selectedRouteId) ? body.selectedRouteId : null;
    if (!selectedRouteId) {
      return jsonResponse({ ok: false, code: 'INVALID_ROUTE', message: 'selectedRouteId must be scenic or direct.' }, 400);
    }
    const updRes = await db
      .prepare(`UPDATE trips SET selected_route_id = ?, updated_at = ? WHERE id = ? AND owner_id = ?`)
      .bind(selectedRouteId, now, tripId, userId)
      .run();
    if (!updRes?.meta?.changes) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }
    return jsonResponse({ ok: true, selectedRouteId });
  }

  // Share Links Management (authenticated owner only)
  const shareLinksCollectionMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/share-links$/);
  if (shareLinksCollectionMatch) {
    const tripId = decodeURIComponent(shareLinksCollectionMatch[1]);
    const trip = await db.prepare(`SELECT id, owner_id FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (!trip) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }
    await ensureShareLinksTable(db);
    const nowIso = new Date().toISOString();

    if (method === 'GET') {
      const rows = await db
        .prepare(
          `SELECT id, token, label, expires_at, revoked_at, created_at
           FROM trip_share_links
           WHERE trip_id = ? AND user_id = ? AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY created_at DESC`
        )
        .bind(tripId, userId, nowIso)
        .all();
      const origin = url.origin;
      const links = (rows.results || []).map(r => ({
        id: r.id,
        token: r.token,
        shareUrl: `${origin}/share/${encodeURIComponent(r.token)}`,
        label: r.label || '',
        expiresAt: r.expires_at || null,
        createdAt: r.created_at,
      }));
      return jsonResponse({ ok: true, links });
    }

    if (method === 'POST') {
      const countRow = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM itinerary_items WHERE trip_id = ?`)
        .bind(tripId)
        .first();
      if (!countRow || Number(countRow.cnt || 0) === 0) {
        return jsonResponse({
          ok: false,
          code: 'NO_ITINERARY',
          message: 'Generate and save an itinerary before creating a share link.',
        }, 400);
      }
      const body = await request.json().catch(() => ({}));
      const label = String(body.label || '').trim().slice(0, 80);
      let expiresAt = null;
      if (body.expiresInHours !== undefined && body.expiresInHours !== null && Number(body.expiresInHours) > 0) {
        const hrs = Math.min(24 * 365, Math.max(1, Number(body.expiresInHours)));
        expiresAt = new Date(Date.now() + hrs * 3600 * 1000).toISOString();
      } else if (body.expiresInDays !== undefined && body.expiresInDays !== null && Number(body.expiresInDays) > 0) {
        const days = Math.min(365, Math.max(1, Number(body.expiresInDays)));
        expiresAt = new Date(Date.now() + days * 86400 * 1000).toISOString();
      }
      const token = generateShareToken();
      const id = crypto.randomUUID();
      await db
        .prepare(
          `INSERT INTO trip_share_links (id, token, trip_id, user_id, label, expires_at, revoked_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
        )
        .bind(id, token, tripId, userId, label, expiresAt, nowIso)
        .run();

      return jsonResponse({
        ok: true,
        link: {
          id,
          token,
          shareUrl: `${url.origin}/share/${encodeURIComponent(token)}`,
          label,
          expiresAt,
          createdAt: nowIso,
        },
      }, 201);
    }
  }

  const shareLinkItemMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/share-links\/([^/]+?)(?:\/(revoke))?$/);
  if (shareLinkItemMatch && (method === 'DELETE' || (method === 'POST' && shareLinkItemMatch[3] === 'revoke'))) {
    const tripId = decodeURIComponent(shareLinkItemMatch[1]);
    const linkId = decodeURIComponent(shareLinkItemMatch[2]);
    const trip = await db.prepare(`SELECT id FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (!trip) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }
    await ensureShareLinksTable(db);
    const nowIso = new Date().toISOString();
    const res = await db
      .prepare(`UPDATE trip_share_links SET revoked_at = ? WHERE id = ? AND trip_id = ? AND user_id = ? AND revoked_at IS NULL`)
      .bind(nowIso, linkId, tripId, userId)
      .run();
    if (!res.meta?.changes) {
      return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Share link not found or already revoked.' }, 404);
    }
    return jsonResponse({ ok: true, revokedId: linkId });
  }

  // Streamed Itinerary Download (POST /api/workspace/trips/:id/download)
  const downloadTripMatch = path.match(/^\/api\/workspace\/trips\/([^/]+)\/download$/);
  if (downloadTripMatch && method === 'POST') {
    const tripId = decodeURIComponent(downloadTripMatch[1]);
    const trip = await db.prepare(`SELECT * FROM trips WHERE id = ? AND owner_id = ?`).bind(tripId, userId).first();
    if (!trip) {
      return jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Trip not found or access denied.' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const format = ['pdf', 'ics', 'txt'].includes(body.format) ? body.format : 'pdf';
    const includeNotes = Boolean(body.includeNotes);
    const optionTitle = String(body.optionTitle || '').trim();
    const routeSummary = String(body.selectedRouteSummary || trip.selected_route_summary || '').trim();

    let stops = Array.isArray(body.stops) ? body.stops : [];
    if (stops.length === 0) {
      const dbStops = await db
        .prepare(`SELECT day_key, title, time_label, location, notes, estimated_cost_paise FROM itinerary_items WHERE trip_id = ? ORDER BY sort_order ASC`)
        .bind(tripId)
        .all();
      stops = (dbStops.results || []).map(r => ({
        dayKey: r.day_key || 'Day 1',
        title: r.title || 'Stop',
        timeLabel: r.time_label || '09:00 AM',
        location: r.location || '',
        notes: r.notes || '',
        estimatedCostPaise: Number(r.estimated_cost_paise || 0),
      }));
    }

    let notesList = [];
    if (includeNotes) {
      const notesRes = await db
        .prepare(`SELECT title, body FROM personal_notes WHERE trip_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50`)
        .bind(tripId, userId)
        .all()
        .catch(() => ({ results: [] }));
      notesList = notesRes.results || [];
    }

    const baseSlug = String(trip.name || 'itinerary').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'itinerary';
    const fmtDate = (v) => {
      const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      return m ? `${m[3]}/${m[2]}/${m[1].slice(-2)}` : (v || 'Flexible');
    };

    if (format === 'ics') {
      const pad2 = n => String(n).padStart(2, '0');
      const toIcsDate = d => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}T${pad2(d.getHours())}${pad2(d.getMinutes())}00`;
      const escIcs = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
      const baseDate = trip.start_date && /^\d{4}-\d{2}-\d{2}/.test(trip.start_date)
        ? new Date(`${trip.start_date.slice(0, 10)}T09:00:00`)
        : new Date(Date.now() + 86400000);
      const events = stops.map((s, idx) => {
        const dayNumMatch = String(s.dayKey || 'Day 1').match(/\d+/);
        const dayOffset = Math.max(0, (dayNumMatch ? Number(dayNumMatch[0]) : 1) - 1);
        const start = new Date(baseDate.getTime() + dayOffset * 86400000 + idx * 90 * 60000);
        const end = new Date(start.getTime() + 90 * 60000);
        const descParts = [s.notes || 'Planned YatraSathi stop'];
        if (routeSummary) descParts.push(`Selected Route: ${routeSummary}`);
        else if (optionTitle) descParts.push(`Selected Plan: ${optionTitle}`);
        return [
          'BEGIN:VEVENT',
          `UID:${tripId}-${idx}@yatrasathi`,
          `DTSTAMP:${toIcsDate(new Date())}`,
          `DTSTART:${toIcsDate(start)}`,
          `DTEND:${toIcsDate(end)}`,
          `SUMMARY:${escIcs(s.title || s.name || 'Itinerary Stop')}`,
          s.location ? `LOCATION:${escIcs(s.location)}` : '',
          `DESCRIPTION:${escIcs(descParts.join(' | '))}`,
          'END:VEVENT',
        ].filter(Boolean).join('\r\n');
      });
      const icsText = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//YatraSathi//Trip Planner//EN', ...events, 'END:VCALENDAR'].join('\r\n');
      const bytes = new TextEncoder().encode(icsText);
      return streamBytesResponse(bytes, 'text/calendar; charset=utf-8', `${baseSlug}.ics`);
    }

    if (format === 'txt') {
      const lines = [
        `${trip.name || 'YatraSathi Trip'} (${trip.destination || 'India'})`,
        `Dates: ${fmtDate(trip.start_date)}${trip.end_date ? ` to ${fmtDate(trip.end_date)}` : ''}`,
        `Travelers: ${trip.travelers || 2}`,
        routeSummary ? `Selected Route: ${routeSummary}` : (optionTitle ? `Selected Plan: ${optionTitle}` : ''),
        '',
      ].filter((v, i, a) => v !== '' || i === a.length - 1);
      const byDay = new Map();
      for (const s of stops) {
        const dk = s.dayKey || 'Day 1';
        if (!byDay.has(dk)) byDay.set(dk, []);
        byDay.get(dk).push(s);
      }
      for (const [dk, list] of byDay.entries()) {
        lines.push(`=== ${dk} ===`);
        list.forEach((s, i) => {
          const costInr = Math.round((Number(s.estimatedCostPaise || 0) / 100) || Number(s.estCost || 0));
          lines.push(`  ${i + 1}. ${s.timeLabel || s.time || ''} — ${s.title || s.name || 'Stop'}${s.location ? ` (${s.location})` : ''}${costInr > 0 ? ` [Est. INR ${costInr}]` : ''}`);
          if (s.notes) lines.push(`     Notes: ${s.notes}`);
        });
        lines.push('');
      }
      if (includeNotes && notesList.length > 0) {
        lines.push('=== Personal Notes ===');
        notesList.forEach(n => lines.push(`- ${n.title ? `${n.title}: ` : ''}${n.body || ''}`));
      }
      const bytes = new TextEncoder().encode(lines.join('\n'));
      return streamBytesResponse(bytes, 'text/plain; charset=utf-8', `${baseSlug}.txt`);
    }

    // PDF format (designed YatraSathi itinerary document)
    const pdfBytes = buildDesignedItineraryPdfBytes({
      trip,
      stops,
      notesList,
      includeNotes,
      routeSummary,
      optionTitle,
      fmtDate,
    });
    return streamBytesResponse(pdfBytes, 'application/pdf', `${baseSlug}.pdf`);
  }

  return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Workspace endpoint not found.' }, 404);
}

export function buildDesignedItineraryPdfBytes({
  trip = {},
  stops = [],
  notesList = [],
  includeNotes = false,
  routeSummary = '',
  optionTitle = '',
  fmtDate = (v) => String(v || ''),
} = {}) {
  const toAscii = (str) => String(str || '')
    .replace(/₹/g, 'INR ')
    .replace(/[–—]/g, '-')
    .replace(/→/g, '->')
    .replace(/•/g, '|')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const escPdf = (str) => toAscii(str).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const wrap = (str, maxChars = 74) => {
    const words = toAscii(str).split(' ').filter(Boolean);
    if (!words.length) return [];
    const out = [];
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > maxChars) {
        if (cur) out.push(cur);
        cur = w;
      } else {
        cur = (cur + ' ' + w).trim();
      }
    }
    if (cur) out.push(cur);
    return out;
  };
  const formatDayLabel = (dk) => {
    const m = String(dk || '').match(/^day[-_\s]*(\d+)$/i);
    if (m) return `DAY ${m[1]}`;
    return toAscii(dk || 'DAY 1').toUpperCase();
  };

  // Group stops by day
  const byDay = new Map();
  let totalEstInr = 0;
  for (const s of stops) {
    const dk = s.dayKey || 'day-1';
    if (!byDay.has(dk)) byDay.set(dk, []);
    byDay.get(dk).push(s);
    const costInr = Math.round((Number(s.estimatedCostPaise || 0) / 100) || Number(s.estCost || 0));
    if (costInr > 0) totalEstInr += costInr;
  }

  const W = 612;
  const H = 792;
  const ML = 40;
  const MR = 40;
  const CW = W - ML - MR; // 532
  const BOTTOM_SAFE = 56;

  // Color palette (RGB 0..1)
  const C = {
    forest: '0.063 0.216 0.157',     // #103728
    emerald: '0.078 0.325 0.235',    // #14533C
    gold: '0.957 0.635 0.149',       // #F4A226
    cream: '0.980 0.969 0.941',      // #FAF7F0
    mintBg: '0.933 0.961 0.941',     // #EEF5F0
    amberBg: '1.000 0.984 0.949',    // #FFFBF2
    white: '1 1 1',
    ink: '0.086 0.129 0.110',        // #16211C
    muted: '0.357 0.427 0.396',      // #5B6D65
    border: '0.847 0.886 0.863',     // #D8E2DC
    softCreamText: '0.88 0.93 0.90',
  };

  const pages = [];
  let cmds = [];
  let y = H;

  const rectFill = (x, bottomY, w, h, rgb) => {
    cmds.push(`q ${rgb} rg ${x.toFixed(1)} ${bottomY.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f Q`);
  };
  const rectBox = (x, bottomY, w, h, fillRgb, strokeRgb, lw = 0.8) => {
    cmds.push(`q ${fillRgb} rg ${strokeRgb} RG ${lw} w ${x.toFixed(1)} ${bottomY.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re B Q`);
  };
  const hLine = (x1, x2, lineY, strokeRgb, lw = 0.7) => {
    cmds.push(`q ${strokeRgb} RG ${lw} w ${x1.toFixed(1)} ${lineY.toFixed(1)} m ${x2.toFixed(1)} ${lineY.toFixed(1)} l S Q`);
  };
  const drawText = (text, x, textY, { bold = false, size = 10, rgb = C.ink } = {}) => {
    const f = bold ? '/F2' : '/F1';
    cmds.push(`BT ${rgb} rg ${f} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${textY.toFixed(1)} Tm (${escPdf(text)}) Tj ET`);
  };

  const tripTitle = `${trip.name || 'YatraSathi Trip'} - ${trip.destination || 'India'}`;
  const datesLine = `Dates: ${fmtDate(trip.start_date)}${trip.end_date ? ` to ${fmtDate(trip.end_date)}` : ''}   |   Travelers: ${trip.travelers || 2}`;

  const startNewPage = (isFirst = false) => {
    if (cmds.length) pages.push(cmds);
    cmds = [];
    if (isFirst) {
      const titleLines = wrap(tripTitle, 44).slice(0, 2);
      const headerH = titleLines.length > 1 ? 116 : 98;
      // Full-bleed forest header + gold bottom accent bar
      rectFill(0, H - headerH, W, headerH, C.forest);
      rectFill(0, H - headerH - 4, W, 4, C.gold);
      drawText('YATRASATHI  |  TRAVELER ITINERARY', ML, H - 28, { bold: true, size: 8.5, rgb: C.gold });
      let ty = H - 52;
      for (const tl of titleLines) {
        drawText(tl, ML, ty, { bold: true, size: 18, rgb: C.white });
        ty -= 21;
      }
      drawText(datesLine, ML, H - headerH + 14, { size: 9.5, rgb: C.softCreamText });
      y = H - headerH - 20;
    } else {
      // Compact continuation header on pages 2+
      rectFill(0, H - 44, W, 44, C.forest);
      rectFill(0, H - 47, W, 3, C.gold);
      drawText('YATRASATHI', ML, H - 27, { bold: true, size: 10, rgb: C.gold });
      drawText(toAscii(tripTitle).slice(0, 62), ML + 78, H - 27, { bold: true, size: 10, rgb: C.white });
      y = H - 64;
    }
  };

  const ensureSpace = (neededH) => {
    if (y - neededH < BOTTOM_SAFE) {
      startNewPage(false);
    }
  };

  // Page 1
  startNewPage(true);

  // Summary card
  const routeText = routeSummary || optionTitle || 'Custom Planned Itinerary';
  const routeLines = wrap(`Route / Plan: ${routeText}`, 76).slice(0, 2);
  const statsText = `Days: ${Math.max(1, byDay.size)}   |   Stops: ${stops.length}   |   Est. Total: INR ${totalEstInr.toLocaleString('en-IN')}`;
  const summaryH = 28 + routeLines.length * 14 + 14;
  ensureSpace(summaryH + 12);
  rectBox(ML, y - summaryH, CW, summaryH, C.cream, C.border, 0.9);
  rectFill(ML, y - summaryH, 4, summaryH, C.emerald);
  let sy = y - 18;
  for (const rl of routeLines) {
    drawText(rl, ML + 14, sy, { bold: true, size: 10, rgb: C.forest });
    sy -= 14;
  }
  drawText(statsText, ML + 14, sy - 2, { size: 9, rgb: C.muted });
  y -= summaryH + 16;

  // Day-by-day sections
  if (byDay.size === 0) {
    ensureSpace(56);
    rectBox(ML, y - 48, CW, 48, C.cream, C.border, 0.8);
    drawText('No itinerary stops added yet. Add stops in YatraSathi Workspace to populate this PDF.', ML + 14, y - 28, { size: 10, rgb: C.muted });
    y -= 60;
  } else {
    for (const [dk, list] of byDay.entries()) {
      const dayLabel = formatDayLabel(dk);
      const dayEstInr = list.reduce((acc, s) => acc + Math.max(0, Math.round((Number(s.estimatedCostPaise || 0) / 100) || Number(s.estCost || 0))), 0);
      const dayHeaderH = 26;
      ensureSpace(dayHeaderH + 54);

      // Day header bar
      rectFill(ML, y - dayHeaderH, CW, dayHeaderH, C.mintBg);
      rectFill(ML, y - dayHeaderH, 68, dayHeaderH, C.emerald);
      drawText(dayLabel, ML + 12, y - 17, { bold: true, size: 10, rgb: C.white });
      const dayMeta = `${list.length} stop${list.length === 1 ? '' : 's'}${dayEstInr > 0 ? `   |   Day Est. INR ${dayEstInr.toLocaleString('en-IN')}` : ''}`;
      drawText(dayMeta, ML + 80, y - 17, { bold: true, size: 9.5, rgb: C.forest });
      y -= dayHeaderH + 8;

      list.forEach((s, idx) => {
        const title = toAscii(s.title || s.name || 'Stop');
        const timeStr = toAscii(s.timeLabel || s.time || '');
        const durStr = toAscii(s.durationLabel || '');
        const locStr = toAscii(s.location || '');
        const notesStr = toAscii(s.notes || '');
        const costInr = Math.round((Number(s.estimatedCostPaise || 0) / 100) || Number(s.estCost || 0));

        const titleWrapped = wrap(title, 54).slice(0, 2);
        const metaParts = [timeStr, durStr, locStr].filter(Boolean).join('  |  ');
        const metaWrapped = metaParts ? wrap(metaParts, 72).slice(0, 2) : [];
        const notesWrapped = notesStr ? wrap(`Note: ${notesStr}`, 74).slice(0, 2) : [];

        const cardH = 16 + titleWrapped.length * 14 + metaWrapped.length * 12 + notesWrapped.length * 12 + 8;
        ensureSpace(cardH + 6);

        // Stop card
        rectBox(ML, y - cardH, CW, cardH, C.white, C.border, 0.7);
        // Gold number badge
        rectBox(ML + 10, y - 24, 20, 16, C.gold, C.gold, 0.5);
        drawText(String(idx + 1), ML + (idx + 1 >= 10 ? 14 : 17), y - 20, { bold: true, size: 9, rgb: C.forest });

        let cy = y - 19;
        for (const tl of titleWrapped) {
          drawText(tl, ML + 38, cy, { bold: true, size: 10.5, rgb: C.ink });
          cy -= 14;
        }
        if (costInr > 0) {
          const costLabel = `Est. INR ${costInr.toLocaleString('en-IN')}`;
          const approxW = costLabel.length * 5.2;
          drawText(costLabel, ML + CW - approxW - 12, y - 19, { bold: true, size: 9.5, rgb: C.emerald });
        }
        for (const ml of metaWrapped) {
          drawText(ml, ML + 38, cy, { size: 8.8, rgb: C.muted });
          cy -= 12;
        }
        for (const nl of notesWrapped) {
          drawText(nl, ML + 38, cy, { size: 8.5, rgb: C.ink });
          cy -= 12;
        }
        y -= cardH + 6;
      });
      y -= 8;
    }
  }

  // Personal Notes section
  if (includeNotes && notesList.length > 0) {
    ensureSpace(56);
    rectFill(ML, y - 24, CW, 24, C.gold);
    drawText('PERSONAL NOTES', ML + 12, y - 16, { bold: true, size: 10, rgb: C.forest });
    y -= 30;

    for (const n of notesList) {
      const noteText = `${n.title ? `${n.title}: ` : ''}${n.body || ''}`;
      const wrapped = wrap(`- ${noteText}`, 78).slice(0, 4);
      if (!wrapped.length) continue;
      const nh = 12 + wrapped.length * 13;
      ensureSpace(nh + 6);
      rectBox(ML, y - nh, CW, nh, C.amberBg, C.border, 0.7);
      let ny = y - 15;
      for (const wl of wrapped) {
        drawText(wl, ML + 12, ny, { size: 9.2, rgb: C.ink });
        ny -= 13;
      }
      y -= nh + 5;
    }
  }

  if (cmds.length) pages.push(cmds);
  if (pages.length === 0) {
    startNewPage(true);
    pages.push(cmds);
  }

  // Add footers to all pages
  const totalPages = pages.length;
  pages.forEach((pCmds, idx) => {
    cmds = pCmds;
    hLine(ML, W - MR, 40, C.border, 0.7);
    drawText('YatraSathi  |  Illustrative itinerary & estimates only - verify timings & prices locally.', ML, 26, { size: 8, rgb: C.muted });
    const pageLabel = `Page ${idx + 1} of ${totalPages}`;
    drawText(pageLabel, W - MR - pageLabel.length * 4.5, 26, { bold: true, size: 8, rgb: C.forest });
  });

  // Serialize PDF 1.4
  const objs = [];
  const addObj = (body) => { objs.push(body); return objs.length; };
  const fontReg = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBold = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const pageIds = [];

  for (const pCmds of pages) {
    const stream = pCmds.join('\n');
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(`<< /Type /Page /Parent 0 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${fontReg} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }

  const pagesId = addObj(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  for (const pid of pageIds) {
    objs[pid - 1] = objs[pid - 1].replace('/Parent 0 0 R', `/Parent ${pagesId} 0 R`);
  }
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objs.forEach((body, idx) => {
    offsets.push(pdf.length);
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

export function buildSimplePdfBytes(lines) {
  const toAscii = (str) => String(str || '')
    .replace(/₹/g, 'INR ')
    .replace(/–|—/g, '-')
    .replace(/→/g, '->')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const escPdf = (str) => toAscii(str).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const wrap = (str, maxChars = 82) => {
    const words = toAscii(str).split(' ').filter(Boolean);
    if (!words.length) return [' '];
    const out = [];
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > maxChars) {
        if (cur) out.push(cur);
        cur = w;
      } else {
        cur = (cur + ' ' + w).trim();
      }
    }
    if (cur) out.push(cur);
    return out;
  };

  const expanded = [];
  for (const item of lines) {
    for (const w of wrap(item.text)) {
      expanded.push({ text: w, bold: Boolean(item.bold), size: item.size || 10 });
    }
  }

  const pageLines = [];
  for (let i = 0; i < expanded.length; i += 44) {
    pageLines.push(expanded.slice(i, i + 44));
  }
  if (pageLines.length === 0) pageLines.push([{ text: 'YatraSathi Document', bold: true, size: 14 }]);

  const objs = [];
  const addObj = (body) => { objs.push(body); return objs.length; };
  const fontReg = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBold = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const pageIds = [];

  for (const pLines of pageLines) {
    let y = 760;
    const cmds = ['BT'];
    for (const ln of pLines) {
      const f = ln.bold ? '/F2' : '/F1';
      cmds.push(`${f} ${ln.size} Tf 1 0 0 1 48 ${y} Tm (${escPdf(ln.text)}) Tj`);
      y -= ln.size + 5;
    }
    cmds.push('ET');
    const stream = cmds.join('\n');
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(`<< /Type /Page /Parent 0 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontReg} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }

  const pagesId = addObj(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  for (const pid of pageIds) {
    objs[pid - 1] = objs[pid - 1].replace('/Parent 0 0 R', `/Parent ${pagesId} 0 R`);
  }
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objs.forEach((body, idx) => {
    offsets.push(pdf.length);
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

export function streamBytesResponse(bytes, contentType, filename) {
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength),
      'X-Download-Size': String(bytes.byteLength),
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}

async function ensureShareLinksTable(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS trip_share_links (
        id TEXT PRIMARY KEY,
        token TEXT NOT NULL UNIQUE,
        trip_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        expires_at TEXT DEFAULT NULL,
        revoked_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      )`
    )
    .run()
    .catch(() => {});
}

function generateShareToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function escapeHtmlShare(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderShareUnavailableHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Link not available — YatraSathi</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:wght@700;800&family=Plus+Jakarta+Sans:wght@400;600;700&display=swap" rel="stylesheet">
  <style>
    body { margin: 0; font-family: 'Plus Jakarta Sans', system-ui, sans-serif; background: #FFFBF2; color: #111827; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 460px; width: 100%; background: #FFFFFF; border: 2px solid #111827; border-radius: 16px; box-shadow: 4px 4px 0 #111827; padding: 32px 24px; text-align: center; }
    .brand { display: inline-flex; align-items: center; gap: 8px; font-family: 'Fraunces', serif; font-weight: 800; font-size: 1.2rem; color: #EA580C; margin-bottom: 16px; }
    h1 { font-family: 'Fraunces', serif; font-size: 1.6rem; margin: 0 0 10px; }
    p { color: #4B5563; line-height: 1.55; margin: 0 0 22px; font-size: 0.95rem; }
    .btn { display: inline-block; background: #EA580C; color: #FFFFFF; text-decoration: none; font-weight: 700; padding: 11px 20px; border-radius: 10px; border: 2px solid #111827; box-shadow: 2px 2px 0 #111827; }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">YatraSathi</div>
    <h1>Link not available</h1>
    <p>This shared itinerary link has expired, been revoked by its owner, or does not exist.</p>
    <a class="btn" href="/">Explore YatraSathi</a>
  </main>
</body>
</html>`;
}

export async function handlePublicShareRequest(request, env, token, isApi = false) {
  const db = env.DB;
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length < 16 || cleanToken.length > 128) {
    if (isApi) {
      return jsonResponse({ ok: false, code: 'LINK_UNAVAILABLE', message: 'Link not available.' }, 404);
    }
    return new Response(renderShareUnavailableHtml(), {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  await ensureShareLinksTable(db);
  const row = await db
    .prepare(
      `SELECT l.trip_id, l.expires_at, l.revoked_at, t.name, t.destination, t.start_date, t.end_date, t.travelers, t.selected_route_id
       FROM trip_share_links l
       JOIN trips t ON t.id = l.trip_id
       WHERE l.token = ?`
    )
    .bind(cleanToken)
    .first();

  const isExpired = row?.expires_at ? new Date(row.expires_at).getTime() <= Date.now() : false;
  if (!row || row.revoked_at || isExpired) {
    if (isApi) {
      return jsonResponse({ ok: false, code: 'LINK_UNAVAILABLE', message: 'Link not available.' }, 404);
    }
    return new Response(renderShareUnavailableHtml(), {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const itemsRes = await db
    .prepare(
      `SELECT day_key, time_label, duration_label, title, location
       FROM itinerary_items
       WHERE trip_id = ?
       ORDER BY sort_order ASC`
    )
    .bind(row.trip_id)
    .all();

  const routeLabel = row.selected_route_id === 'direct'
    ? 'Route B — Faster Direct'
    : (row.selected_route_id === 'scenic' ? 'Route A — Scenic Heritage' : '');

  const safeTrip = {
    name: row.name,
    destination: row.destination,
    startDate: row.start_date || '',
    endDate: row.end_date || '',
    travelers: Number(row.travelers || 1),
    selectedRoute: routeLabel,
  };
  const safeItinerary = (itemsRes.results || []).map(it => ({
    dayKey: it.day_key || 'Day 1',
    timeLabel: it.time_label || '',
    durationLabel: it.duration_label || '',
    title: it.title || '',
    location: it.location || '',
  }));

  if (isApi) {
    return jsonResponse({ ok: true, trip: safeTrip, itinerary: safeItinerary });
  }

  const byDay = new Map();
  for (const item of safeItinerary) {
    const key = item.dayKey || 'Day 1';
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(item);
  }

  const daysHtml = Array.from(byDay.entries()).map(([dayKey, items]) => {
    const rowsHtml = items.map(it => `
      <li class="stop">
        <div class="stop-time">${escapeHtmlShare(it.timeLabel || 'Flexible')}${it.durationLabel ? ` · ${escapeHtmlShare(it.durationLabel)}` : ''}</div>
        <div class="stop-title">${escapeHtmlShare(it.title)}</div>
        ${it.location ? `<div class="stop-loc">${escapeHtmlShare(it.location)}</div>` : ''}
      </li>
    `).join('');
    return `
      <section class="day-card">
        <h2>${escapeHtmlShare(dayKey)}</h2>
        <ul class="stop-list">${rowsHtml}</ul>
      </section>
    `;
  }).join('') || '<p class="empty">No itinerary stops have been added yet.</p>';

  const dateRange = safeTrip.startDate && safeTrip.endDate
    ? `${escapeHtmlShare(safeTrip.startDate)} to ${escapeHtmlShare(safeTrip.endDate)}`
    : (safeTrip.startDate ? `From ${escapeHtmlShare(safeTrip.startDate)}` : 'Flexible dates');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtmlShare(safeTrip.name)} — Shared Itinerary | YatraSathi</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:wght@700;800&family=Plus+Jakarta+Sans:wght@400;600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: 'Plus Jakarta Sans', system-ui, sans-serif; background: #FFFBF2; color: #111827; padding: 24px 16px 48px; }
    .container { max-width: 760px; margin: 0 auto; }
    .topbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; }
    .brand { font-family: 'Fraunces', serif; font-weight: 800; font-size: 1.25rem; color: #EA580C; text-decoration: none; }
    .badge { font-size: 0.78rem; font-weight: 700; background: #FFEDD5; color: #9A3412; border: 1.5px solid #111827; padding: 4px 10px; border-radius: 999px; }
    .hero { background: #FFFFFF; border: 2px solid #111827; border-radius: 16px; box-shadow: 4px 4px 0 #111827; padding: 22px; margin-bottom: 20px; }
    .hero h1 { font-family: 'Fraunces', serif; margin: 0 0 8px; font-size: clamp(1.5rem, 3vw, 2rem); }
    .meta { display: flex; flex-wrap: wrap; gap: 10px 18px; color: #4B5563; font-size: 0.92rem; font-weight: 600; }
    .day-card { background: #FFFFFF; border: 2px solid #111827; border-radius: 14px; box-shadow: 3px 3px 0 #111827; padding: 18px 20px; margin-bottom: 16px; }
    .day-card h2 { font-family: 'Fraunces', serif; font-size: 1.15rem; margin: 0 0 12px; color: #EA580C; border-bottom: 1.5px dashed #E5E7EB; padding-bottom: 8px; }
    .stop-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 12px; }
    .stop { padding-left: 12px; border-left: 3px solid #EA580C; }
    .stop-time { font-size: 0.8rem; font-weight: 700; color: #6B7280; text-transform: uppercase; letter-spacing: 0.03em; }
    .stop-title { font-weight: 700; font-size: 1rem; margin-top: 2px; }
    .stop-loc { font-size: 0.86rem; color: #4B5563; margin-top: 2px; }
    .footer { text-align: center; margin-top: 28px; color: #6B7280; font-size: 0.84rem; }
    .footer a { color: #EA580C; font-weight: 700; text-decoration: none; }
  </style>
</head>
<body>
  <div class="container">
    <div class="topbar">
      <a class="brand" href="/">YatraSathi</a>
      <span class="badge">Shared Itinerary</span>
    </div>
    <header class="hero">
      <h1>${escapeHtmlShare(safeTrip.name)}</h1>
      <div class="meta">
        <span>Destination: ${escapeHtmlShare(safeTrip.destination)}</span>
        <span>Dates: ${dateRange}</span>
        <span>Travellers: ${safeTrip.travelers}</span>
        ${safeTrip.selectedRoute ? `<span>Route: ${escapeHtmlShare(safeTrip.selectedRoute)}</span>` : ''}
      </div>
    </header>
    <main>${daysHtml}</main>
    <footer class="footer">
      Planned with <a href="/">YatraSathi</a> · Read-only shared itinerary
    </footer>
  </div>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
