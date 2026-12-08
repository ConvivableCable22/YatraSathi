/**
 * YatraSathi — Admin Portal API Routes
 * All routes enforce requireRole(request, env, 'admin') and CSRF checks.
 * Admins never see passwords, payment credentials, or users' private trip notes.
 */

import { requireRole, checkCsrf, writeAuditLog } from './role-auth.mjs';
import { getPlanEntitlements, resolveAgentEffectivePlan } from './plan-config.mjs';

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function safeCount(db, sql, params = []) {
  try {
    const stmt = db.prepare(sql);
    const row = params.length ? await stmt.bind(...params).first() : await stmt.first();
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

function safeJsonParse(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

async function createNotification(db, { userId, type, title, message }) {
  try {
    await db
      .prepare(
        `INSERT INTO notifications (id, user_id, type, title, message, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(crypto.randomUUID(), userId, type, title, message, new Date().toISOString())
      .run();
  } catch (err) {
    console.error('[AdminNotification] insert failed:', err?.message || err);
  }
}

export async function handlePublicExpertsList(env) {
  try {
    const rows = await env.DB.prepare(
      `SELECT id, user_id, business_name, cities_json, category, bio, languages_json, services_json,
              starting_price_inr, experience_years, photo_url, photos_json, google_place_id, available, verified, rating, review_count
       FROM agent_profiles
       WHERE available = 1
       ORDER BY created_at DESC`
    ).all();
    const experts = [];
    for (const r of rows?.results || []) {
      const rawCities = safeJsonParse(r.cities_json, ['Jaipur']);
      const languages = safeJsonParse(r.languages_json, ['English', 'Hindi']);
      const services = safeJsonParse(r.services_json, []);
      const rawPhotos = safeJsonParse(r.photos_json, []);
      const planInfo = await resolveAgentEffectivePlan(env.DB, r.user_id);
      const ent = planInfo.entitlements || getPlanEntitlements('starter');

      const allCities = Array.isArray(rawCities) && rawCities.length ? rawCities : ['Jaipur'];
      const visibleCities = Number.isFinite(ent.maxCities) ? allCities.slice(0, ent.maxCities) : allCities;
      const allPhotos = Array.isArray(rawPhotos) ? rawPhotos : [];
      const visiblePhotos = Number.isFinite(ent.maxPhotos) ? allPhotos.slice(0, ent.maxPhotos) : allPhotos;
      const isFeatured = planInfo.planId === 'pro';

      const revRows = await env.DB.prepare(
        `SELECT p.id, p.rating, p.caption, p.verified_trip, p.agent_reply, p.created_at,
                COALESCE(u.name, bu.name, 'Traveler') AS author_name
         FROM posts p
         LEFT JOIN users u ON u.id = p.user_id
         LEFT JOIN user bu ON bu.id = p.user_id
         WHERE p.agent_id = ? AND p.type = 'review' AND p.status = 'visible'
         ORDER BY p.created_at DESC
         LIMIT 20`
      ).bind(r.id).all().catch(() => ({ results: [] }));
      const expertReviews = (revRows.results || []).map(rv => ({
        id: rv.id,
        authorName: rv.author_name,
        rating: Number(rv.rating || 5),
        caption: rv.caption,
        verifiedTrip: Boolean(rv.verified_trip),
        agentReply: rv.agent_reply || '',
        createdAt: rv.created_at,
      }));
      const googlePlaceId = r.google_place_id || '';
      const googleWriteReviewUrl = googlePlaceId
        ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(googlePlaceId)}`
        : '';

      experts.push({
        id: r.id,
        userId: r.user_id,
        name: r.business_name,
        city: visibleCities[0] || 'Jaipur',
        cities: visibleCities,
        category: r.category || 'Travel Agents',
        bio: r.bio || 'Verified local travel expert on YatraSathi.',
        languages: Array.isArray(languages) && languages.length ? languages : ['English', 'Hindi'],
        services: Array.isArray(services) ? services : [],
        startingPriceINR: Number(r.starting_price_inr) || 1500,
        experienceYears: Number(r.experience_years) || 1,
        photoUrl: r.photo_url || '',
        photos: visiblePhotos,
        googlePlaceId,
        googleWriteReviewUrl,
        rating: Number(r.rating) || 4.8,
        reviewCount: Number(r.review_count) || 0,
        responseMins: 15,
        verified: Boolean(r.verified),
        featured: isFeatured,
        rankingBoost: ent.rankingBoost || 0,
        badges: isFeatured ? ['Verified', 'Featured'] : ['Verified'],
        available: Boolean(r.available),
        reviews: expertReviews,
        source: 'approved_agent',
      });
    }
    return new Response(JSON.stringify({ ok: true, experts }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60, s-maxage=120',
      },
    });
  } catch {
    return json({ ok: true, experts: [] });
  }
}

export async function handleAdminRequest(request, env) {
  try {
    return await handleAdminRequestInner(request, env);
  } catch (err) {
    console.error('[AdminAPI]', err?.message || err);
    return json({ ok: false, code: 'ADMIN_ERROR', message: err?.message || 'Admin request failed.' }, 500);
  }
}

async function handleAdminRequestInner(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const auth = await requireRole(request, env, 'admin');
  if (!auth.ok) return auth.response;

  const csrf = checkCsrf(request, env);
  if (!csrf.ok) {
    return json({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
  }

  // --- STEP 1: Overview (100% live D1 aggregates) ---
  if (path === '/api/admin/overview' && method === 'GET') {
    const roleUsersCount = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM users WHERE role = ?`, ['user']);
    const baOnlyUsersCount = await safeCount(
      env.DB,
      `SELECT COUNT(*) AS cnt FROM user bu WHERE NOT EXISTS (SELECT 1 FROM users u WHERE LOWER(u.email) = LOWER(bu.email))`
    );
    const totalUsers = roleUsersCount + baOnlyUsersCount;
    const totalAgents = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM users WHERE role = ?`, ['agent']);
    const pendingVerifications = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM agent_applications WHERE status = ?`, ['pending']);
    const activeSubscriptions = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM agent_subscriptions WHERE status IN ('active', 'trial')`);
    const openReports = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM content_reports WHERE moderation_status = ?`, ['open']);

    const bookingRowsRes = await env.DB.prepare(
      `SELECT service_title, amount_paise, created_at FROM bookings`
    ).all().catch(() => ({ results: [] }));
    const bookingRows = bookingRowsRes?.results || [];

    const invoiceRevRow = await env.DB.prepare(
      `SELECT COALESCE(SUM(amount_inr), 0) AS total FROM mock_invoices WHERE status = 'paid'`
    ).first().catch(() => ({ total: 0 }));

    const deriveType = (title) => {
      const t = String(title || '').toLowerCase();
      if (t.includes('hotel') || t.includes('stay') || t.includes('resort')) return 'hotel';
      if (t.includes('train') || t.includes('rail') || t.includes('express')) return 'train';
      if (t.includes('bus') || t.includes('sleeper') || t.includes('volvo')) return 'bus';
      if (t.includes('cab') || t.includes('taxi') || t.includes('transfer')) return 'cab';
      if (t.includes('expert') || t.includes('guide') || t.includes('agent')) return 'expert';
      return 'flight';
    };

    const bookingsByType = { flight: 0, hotel: 0, train: 0, bus: 0, cab: 0, expert: 0 };
    let bookingsRevenueINR = 0;

    // Build last 6 months buckets ending with current month
    const now = new Date();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthBuckets = [];
    const bucketMap = new Map();
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const entry = { month: monthNames[d.getUTCMonth()], bookings: 0, revenueINR: 0 };
      monthBuckets.push(entry);
      bucketMap.set(key, entry);
    }

    for (const b of bookingRows) {
      const bType = deriveType(b.service_title);
      bookingsByType[bType] = (bookingsByType[bType] || 0) + 1;
      const amtINR = Math.round((Number(b.amount_paise) || 0) / 100);
      bookingsRevenueINR += amtINR;

      const createdMs = Number(b.created_at) || Date.parse(b.created_at) || 0;
      if (createdMs > 0) {
        const dt = new Date(createdMs);
        const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
        const bucket = bucketMap.get(key);
        if (bucket) {
          bucket.bookings += 1;
          bucket.revenueINR += amtINR;
        }
      }
    }

    const monthlyRevenueINR = bookingsRevenueINR + Number(invoiceRevRow?.total || 0);

    return json({
      ok: true,
      kpis: {
        totalUsers,
        totalAgents,
        pendingVerifications,
        activeSubscriptions,
        monthlyRevenueINR,
        bookingsByType,
        openReports,
      },
      chartSeries: monthBuckets,
    });
  }

  // --- STEP 2: Users ---
  if (path === '/api/admin/users' && method === 'GET') {
    const search = String(url.searchParams.get('search') || '').trim().toLowerCase();
    const role = String(url.searchParams.get('role') || 'all').trim();
    const status = String(url.searchParams.get('status') || 'all').trim();
    const provider = String(url.searchParams.get('provider') || 'all').trim();
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '10', 10) || 10));
    const offset = (page - 1) * limit;

    const where = [];
    const params = [];
    if (search) {
      where.push(`(LOWER(name) LIKE ? OR LOWER(email) LIKE ?)`);
      params.push(`%${search}%`, `%${search}%`);
    }
    if (role && role !== 'all') {
      where.push(`role = ?`);
      params.push(role);
    }
    if (status && status !== 'all') {
      where.push(`status = ?`);
      params.push(status);
    }
    if (provider && provider !== 'all') {
      where.push(`auth_provider = ?`);
      params.push(provider);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const unifiedUsersCte = `
      WITH all_users AS (
        SELECT
          u.id,
          u.email,
          u.name,
          u.role,
          u.status,
          u.status_reason,
          u.email_verified,
          u.created_at,
          CASE
            WHEN EXISTS (
              SELECT 1 FROM user bu
              JOIN account a ON a.userId = bu.id
              WHERE LOWER(bu.email) = LOWER(u.email) AND a.providerId = 'google'
            ) THEN 'google'
            ELSE 'email'
          END AS auth_provider
        FROM users u
        UNION ALL
        SELECT
          bu.id,
          bu.email,
          bu.name,
          'user' AS role,
          'active' AS status,
          '' AS status_reason,
          bu.emailVerified AS email_verified,
          datetime(bu.createdAt / 1000, 'unixepoch') AS created_at,
          CASE
            WHEN EXISTS (SELECT 1 FROM account a WHERE a.userId = bu.id AND a.providerId = 'google') THEN 'google'
            ELSE 'email'
          END AS auth_provider
        FROM user bu
        WHERE NOT EXISTS (SELECT 1 FROM users u2 WHERE LOWER(u2.email) = LOWER(bu.email))
      )
    `;

    const countRow = await env.DB.prepare(`${unifiedUsersCte} SELECT COUNT(*) AS cnt FROM all_users ${whereSql}`).bind(...params).first();
    const total = Number(countRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const listRes = await env.DB.prepare(
      `${unifiedUsersCte}
       SELECT id, email, name, role, status, status_reason, email_verified, created_at, auth_provider
       FROM all_users ${whereSql}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(...params, limit, offset)
      .all();

    return json({
      ok: true,
      users: listRes?.results || [],
      total,
      page,
      limit,
      totalPages,
    });
  }

  const userDetailMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userDetailMatch && method === 'GET') {
    const userId = decodeURIComponent(userDetailMatch[1]);
    let user = await env.DB.prepare(
      `SELECT id, email, name, role, status, status_reason, email_verified, created_at,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM user bu JOIN account a ON a.userId = bu.id
            WHERE LOWER(bu.email) = LOWER(users.email) AND a.providerId = 'google'
          ) THEN 'google' ELSE 'email'
        END AS auth_provider
       FROM users WHERE id = ?`
    )
      .bind(userId)
      .first();
    if (!user) {
      user = await env.DB.prepare(
        `SELECT id, email, name, 'user' AS role, 'active' AS status, '' AS status_reason,
          emailVerified AS email_verified, datetime(createdAt / 1000, 'unixepoch') AS created_at,
          CASE WHEN EXISTS (SELECT 1 FROM account a WHERE a.userId = user.id AND a.providerId = 'google') THEN 'google' ELSE 'email' END AS auth_provider
         FROM user WHERE id = ?`
      )
        .bind(userId)
        .first()
        .catch(() => null);
    }
    if (!user) return json({ ok: false, code: 'NOT_FOUND', message: 'User not found.' }, 404);

    const roleSessions = await safeCount(
      env.DB,
      `SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ? AND expires_at > ?`,
      [userId, Date.now()]
    );
    const baSessions = await safeCount(
      env.DB,
      `SELECT COUNT(*) AS cnt FROM session WHERE userId = ? AND expiresAt > ?`,
      [userId, Date.now()]
    );
    const activeSessions = roleSessions + baSessions;
    const tripCount = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM trips WHERE owner_id = ?`, [userId]);
    const bookingCount = await safeCount(env.DB, `SELECT COUNT(*) AS cnt FROM bookings WHERE owner_user_id = ?`, [userId]);

    let agentApplication = null;
    if (user.role === 'agent') {
      const appRow = await env.DB.prepare(
        `SELECT id, status, details_json, review_reason, created_at, updated_at
         FROM agent_applications WHERE user_id = ?`
      )
        .bind(userId)
        .first();
      if (appRow) {
        agentApplication = {
          id: appRow.id,
          status: appRow.status,
          reviewReason: appRow.review_reason || '',
          details: safeJsonParse(appRow.details_json, {}),
          createdAt: appRow.created_at,
          updatedAt: appRow.updated_at,
        };
      }
    }

    return json({
      ok: true,
      user,
      stats: { activeSessions, tripCount, bookingCount },
      agentApplication,
    });
  }

  const userSuspendMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/suspend$/);
  if (userSuspendMatch && method === 'POST') {
    const userId = decodeURIComponent(userSuspendMatch[1]);
    if (userId === auth.user.id) {
      return json({ ok: false, code: 'SELF_ACTION', message: 'You cannot suspend your own admin account.' }, 400);
    }
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) {
      return json({ ok: false, code: 'REASON_REQUIRED', message: 'Please provide a suspension reason (min 3 characters).' }, 400);
    }

    const target = await env.DB.prepare(`SELECT id, email, status FROM users WHERE id = ?`).bind(userId).first();
    if (!target) return json({ ok: false, code: 'NOT_FOUND', message: 'User not found.' }, 404);

    await env.DB.prepare(`UPDATE users SET status = 'suspended', status_reason = ? WHERE id = ?`).bind(reason, userId).run();
    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId).run();
    await env.DB.prepare(`DELETE FROM session WHERE userId = ?`).bind(userId).run().catch(() => {});
    await createNotification(env.DB, {
      userId,
      type: 'account_suspended',
      title: 'Account Suspended',
      message: `Your account was suspended: ${reason}`,
    });
    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.user.suspend',
      target: userId,
      details: { email: target.email, reason },
    });

    return json({ ok: true, message: 'User suspended and active sessions terminated.' });
  }

  const userReactivateMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/reactivate$/);
  if (userReactivateMatch && method === 'POST') {
    const userId = decodeURIComponent(userReactivateMatch[1]);
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) {
      return json({ ok: false, code: 'REASON_REQUIRED', message: 'Please provide a reactivation reason (min 3 characters).' }, 400);
    }

    const target = await env.DB.prepare(`SELECT id, email FROM users WHERE id = ?`).bind(userId).first();
    if (!target) return json({ ok: false, code: 'NOT_FOUND', message: 'User not found.' }, 404);

    await env.DB.prepare(`UPDATE users SET status = 'active', status_reason = ? WHERE id = ?`).bind(reason, userId).run();
    await createNotification(env.DB, {
      userId,
      type: 'account_reactivated',
      title: 'Account Reactivated',
      message: `Your account has been reactivated: ${reason}`,
    });
    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.user.reactivate',
      target: userId,
      details: { email: target.email, reason },
    });

    return json({ ok: true, message: 'User account reactivated.' });
  }

  const userForceLogoutMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/force-logout$/);
  if (userForceLogoutMatch && method === 'POST') {
    const userId = decodeURIComponent(userForceLogoutMatch[1]);
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || 'Forced logout by admin').trim();

    let target = await env.DB.prepare(`SELECT id, email FROM users WHERE id = ?`).bind(userId).first();
    if (!target) {
      target = await env.DB.prepare(`SELECT id, email FROM user WHERE id = ?`).bind(userId).first().catch(() => null);
    }
    if (!target) return json({ ok: false, code: 'NOT_FOUND', message: 'User not found.' }, 404);

    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId).run().catch(() => {});
    await env.DB.prepare(`DELETE FROM session WHERE userId = ?`).bind(userId).run().catch(() => {});
    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.user.force_logout',
      target: userId,
      details: { email: target.email, reason },
    });

    return json({ ok: true, message: 'All active sessions terminated for user.' });
  }

  // --- STEP 2: Agent Verification Queue ---
  if (path === '/api/admin/agents/applications' && method === 'GET') {
    const status = String(url.searchParams.get('status') || 'all').trim();
    const search = String(url.searchParams.get('search') || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (status && status !== 'all') {
      where.push(`a.status = ?`);
      params.push(status);
    }
    if (search) {
      where.push(`(LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(a.details_json) LIKE ?)`);
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const res = await env.DB.prepare(
      `SELECT a.id, a.user_id, a.status, a.details_json, a.review_reason, a.created_at, a.updated_at,
              u.name, u.email, u.status AS user_status
       FROM agent_applications a
       JOIN users u ON u.id = a.user_id
       ${whereSql}
       ORDER BY CASE a.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, a.updated_at DESC`
    )
      .bind(...params)
      .all();

    const applications = (res?.results || []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      name: row.name,
      email: row.email,
      userStatus: row.user_status,
      status: row.status,
      reviewReason: row.review_reason || '',
      details: safeJsonParse(row.details_json, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    return json({ ok: true, applications });
  }

  const appApproveMatch = path.match(/^\/api\/admin\/agents\/applications\/([^/]+)\/approve$/);
  if (appApproveMatch && method === 'POST') {
    const appId = decodeURIComponent(appApproveMatch[1]);
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || 'Verified and approved by admin').trim();

    const app = await env.DB.prepare(
      `SELECT a.id, a.user_id, a.details_json, u.name, u.email
       FROM agent_applications a
       JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`
    )
      .bind(appId)
      .first();
    if (!app) return json({ ok: false, code: 'NOT_FOUND', message: 'Application not found.' }, 404);

    const nowIso = new Date().toISOString();
    const details = safeJsonParse(app.details_json, {});
    const city = String(details.city || 'Jaipur').trim() || 'Jaipur';
    const category = String(details.category || 'Guided Tours').trim() || 'Guided Tours';
    const bio = String(details.bio || `Verified ${category} specialist in ${city}.`).trim();
    const phone = String(details.phone || '').trim();
    const upiId = String(details.upiId || '').trim();
    const aadhaarMasked = String(details.aadhaarMasked || '').trim();
    const drivingLicenseNo = String(details.drivingLicenseNo || '').trim();
    const agencyLicenseNo = String(details.agencyLicenseNo || details.licenceNo || details.idNumber || '').trim();
    const startingPriceINR = Number(details.startingPriceINR) || 1500;
    const languagesJson = JSON.stringify(
      Array.isArray(details.languages) && details.languages.length ? details.languages : ['English', 'Hindi']
    );

    await env.DB.prepare(
      `UPDATE agent_applications SET status = 'approved', review_reason = ?, updated_at = ? WHERE id = ?`
    )
      .bind(reason, nowIso, appId)
      .run();

    await env.DB.prepare(`UPDATE users SET status = 'active', status_reason = '' WHERE id = ?`)
      .bind(app.user_id)
      .run();

    const citiesJson = JSON.stringify([city]);
    const existingProf = await env.DB.prepare(`SELECT id FROM agent_profiles WHERE user_id = ?`).bind(app.user_id).first();
    if (existingProf) {
      await env.DB.prepare(
        `UPDATE agent_profiles
         SET name = ?, business_name = ?, city = ?, category = ?, cities_json = ?, languages_json = ?,
             starting_price_inr = ?, bio = ?, licence_no = ?, phone = ?, upi_id = ?, aadhaar_masked = ?,
             driving_license_no = ?, agency_license_no = ?, available = 1, active = 1, verified = 1, updated_at = ?
         WHERE user_id = ?`
      )
        .bind(app.name, app.name, city, category, citiesJson, languagesJson, startingPriceINR, bio, agencyLicenseNo, phone, upiId, aadhaarMasked, drivingLicenseNo, agencyLicenseNo, nowIso, app.user_id)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO agent_profiles
          (id, user_id, name, business_name, city, category, cities_json, languages_json, services_json, starting_price_inr, experience_years, photo_url, bio, google_place_id, licence_no, phone, upi_id, aadhaar_masked, driving_license_no, agency_license_no, available, active, verified, rating, review_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 1, '', ?, '', ?, ?, ?, ?, ?, ?, 1, 1, 1, 5.0, 0, ?, ?)`
      )
        .bind(
          `exp-${app.user_id.slice(0, 8)}`,
          app.user_id,
          app.name,
          app.name,
          city,
          category,
          citiesJson,
          languagesJson,
          startingPriceINR,
          bio,
          agencyLicenseNo,
          phone,
          upiId,
          aadhaarMasked,
          drivingLicenseNo,
          agencyLicenseNo,
          nowIso,
          nowIso
        )
        .run();
    }

    await createNotification(env.DB, {
      userId: app.user_id,
      type: 'agent_approved',
      title: 'Agent Application Approved',
      message: `Congratulations! Your Local Expert profile in ${city} is now live on Find Experts.`,
    });

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.agent.approve',
      target: app.user_id,
      details: { applicationId: appId, email: app.email, city, category, reason },
    });

    return json({ ok: true, message: 'Agent approved, profile published to Find Experts, and agent notified.' });
  }

  const appRejectMatch = path.match(/^\/api\/admin\/agents\/applications\/([^/]+)\/reject$/);
  if (appRejectMatch && method === 'POST') {
    const appId = decodeURIComponent(appRejectMatch[1]);
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) {
      return json({ ok: false, code: 'REASON_REQUIRED', message: 'Please provide a rejection reason (min 3 characters).' }, 400);
    }

    const app = await env.DB.prepare(
      `SELECT a.id, a.user_id, u.email
       FROM agent_applications a
       JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`
    )
      .bind(appId)
      .first();
    if (!app) return json({ ok: false, code: 'NOT_FOUND', message: 'Application not found.' }, 404);

    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE agent_applications SET status = 'rejected', review_reason = ?, updated_at = ? WHERE id = ?`
    )
      .bind(reason, nowIso, appId)
      .run();

    await env.DB.prepare(`UPDATE users SET status = 'rejected', status_reason = ? WHERE id = ?`)
      .bind(reason, app.user_id)
      .run();

    await env.DB.prepare(`UPDATE agent_profiles SET available = 0, updated_at = ? WHERE user_id = ?`)
      .bind(nowIso, app.user_id)
      .run()
      .catch(() => {});

    await createNotification(env.DB, {
      userId: app.user_id,
      type: 'agent_rejected',
      title: 'Agent Application Needs Updates',
      message: `Your application was rejected: ${reason}. You may update your details and reapply.`,
    });

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.agent.reject',
      target: app.user_id,
      details: { applicationId: appId, email: app.email, reason },
    });

    return json({ ok: true, message: 'Agent application rejected and agent notified.' });
  }

  // --- STEP 3: Subscriptions ---
  if (path === '/api/admin/subscriptions' && method === 'GET') {
    const plansRes = await env.DB.prepare(
      `SELECT id, name, price_inr, billing_cycle, entitlements_json, updated_at
       FROM subscription_plans ORDER BY price_inr ASC`
    ).all();
    const plans = (plansRes?.results || []).map((p) => {
      const ent = safeJsonParse(p.entitlements_json, []);
      return {
        id: p.id,
        name: p.name,
        priceINR: Number(p.price_inr) || 0,
        billingCycle: p.billing_cycle || 'monthly',
        entitlements: Array.isArray(ent) ? ent : [],
        updatedAt: p.updated_at,
      };
    });

    const subsRes = await env.DB.prepare(
      `SELECT s.id, s.agent_id, s.plan_id, s.billing_cycle, s.status, s.started_at, s.current_period_end, s.cancel_at_period_end,
              u.name AS subscriber_name, u.email AS subscriber_email
       FROM agent_subscriptions s
       LEFT JOIN users u ON u.id = s.agent_id
       ORDER BY s.updated_at DESC`
    ).all();

    const invRes = await env.DB.prepare(
      `SELECT i.id, i.subscription_id, i.subscriber_id, i.plan_id, i.amount_inr, i.status, i.issued_at,
              u.name AS subscriber_name, u.email AS subscriber_email
       FROM mock_invoices i
       LEFT JOIN users u ON u.id = i.subscriber_id
       ORDER BY i.issued_at DESC LIMIT 50`
    ).all();

    const upiOrdersRes = await env.DB.prepare(
      `SELECT o.id, o.agent_id, o.plan_id, o.billing_cycle, o.amount_inr, o.upi_ref, o.status, o.review_note, o.created_at,
              u.name AS agent_name, u.email AS agent_email
       FROM subscription_upi_orders o
       LEFT JOIN users u ON u.id = o.agent_id
       ORDER BY CASE WHEN o.status = 'pending_verification' THEN 0 ELSE 1 END, o.created_at DESC
       LIMIT 50`
    ).all().catch(() => ({ results: [] }));

    return json({
      ok: true,
      plans,
      subscribers: subsRes?.results || [],
      invoices: invRes?.results || [],
      upiOrders: upiOrdersRes?.results || [],
    });
  }

  const subUpiVerifyMatch = path.match(/^\/api\/admin\/subscriptions\/upi-orders\/([^/]+)\/verify$/);
  if (subUpiVerifyMatch && method === 'POST') {
    const orderId = decodeURIComponent(subUpiVerifyMatch[1]);
    const body = await request.json().catch(() => ({}));
    const action = body.action === 'reject' ? 'reject' : 'approve';
    const note = String(body.note || '').trim().slice(0, 300);

    const order = await env.DB.prepare(`SELECT * FROM subscription_upi_orders WHERE id = ?`).bind(orderId).first();
    if (!order) return json({ ok: false, code: 'NOT_FOUND', message: 'Subscription UPI order not found.' }, 404);
    if (order.status !== 'pending_verification') {
      return json({ ok: false, code: 'ALREADY_PROCESSED', message: `Order is already ${order.status}.` }, 400);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const nextStatus = action === 'approve' ? 'approved' : 'rejected';

    await env.DB.prepare(
      `UPDATE subscription_upi_orders SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`
    ).bind(nextStatus, note, auth.user.id, nowIso, nowIso, orderId).run();

    if (action === 'approve') {
      const days = order.billing_cycle === 'annual' ? 365 : 30;
      const periodEnd = new Date(now.getTime() + days * 86400000).toISOString();
      const existingSub = await env.DB.prepare(`SELECT id FROM agent_subscriptions WHERE agent_id = ? LIMIT 1`).bind(order.agent_id).first();
      if (existingSub) {
        await env.DB.prepare(
          `UPDATE agent_subscriptions
           SET plan_id = ?, billing_cycle = ?, status = 'active', started_at = ?, current_period_end = ?, cancel_at_period_end = 0, updated_at = ?
           WHERE agent_id = ?`
        ).bind(order.plan_id, order.billing_cycle, nowIso, periodEnd, nowIso, order.agent_id).run();
      } else {
        await env.DB.prepare(
          `INSERT INTO agent_subscriptions
            (id, agent_id, plan_id, billing_cycle, status, started_at, current_period_end, trial_ends_at, cancel_at_period_end, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', ?, ?, NULL, 0, ?, ?)`
        ).bind(`sub_${crypto.randomUUID().slice(0, 12)}`, order.agent_id, order.plan_id, order.billing_cycle, nowIso, periodEnd, nowIso, nowIso).run();
      }
      await createNotification(env.DB, {
        userId: order.agent_id,
        type: 'subscription_activated',
        title: 'Subscription Activated',
        message: `Your ${order.plan_id === 'pro' ? 'Pro' : 'Starter'} plan (₹${order.amount_inr}) has been verified and activated.`,
      });
    } else {
      await createNotification(env.DB, {
        userId: order.agent_id,
        type: 'subscription_rejected',
        title: 'Subscription UTR Rejected',
        message: `UTR ${order.upi_ref} could not be verified${note ? `: ${note}` : '.'}`,
      });
    }

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: `admin.subscription.upi_${action}`,
      target: orderId,
      details: { agentId: order.agent_id, upiRef: order.upi_ref, amountINR: order.amount_inr, note },
    });
    return json({ ok: true, status: nextStatus });
  }

  const planMatch = path.match(/^\/api\/admin\/subscriptions\/plans\/([^/]+)$/);
  if (planMatch && method === 'PUT') {
    const planId = decodeURIComponent(planMatch[1]);
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    const priceINR = Number(body.priceINR);
    const entitlements = Array.isArray(body.entitlements)
      ? body.entitlements.map(s => String(s).trim()).filter(Boolean)
      : String(body.entitlements || '').split('\n').map(s => s.trim()).filter(Boolean);

    if (!name || !Number.isFinite(priceINR) || priceINR < 0) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'Valid plan name and non-negative price are required.' }, 400);
    }

    const existing = await env.DB.prepare(`SELECT id FROM subscription_plans WHERE id = ?`).bind(planId).first();
    if (!existing) return json({ ok: false, code: 'NOT_FOUND', message: 'Plan not found.' }, 404);

    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE subscription_plans SET name = ?, price_inr = ?, entitlements_json = ?, updated_at = ? WHERE id = ?`
    )
      .bind(name, Math.round(priceINR), JSON.stringify(entitlements), nowIso, planId)
      .run();

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.plan.update',
      target: planId,
      details: { name, priceINR: Math.round(priceINR), entitlements },
    });

    return json({ ok: true, message: `Updated ${name} plan.` });
  }

  if (path === '/api/admin/subscriptions/grant' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const planId = String(body.planId || 'pro').trim();
    const days = Math.min(365, Math.max(1, Number.parseInt(body.days || '30', 10) || 30));
    const reason = String(body.reason || 'Granted by admin').trim();

    if (!email || reason.length < 3) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'Subscriber email and reason (min 3 chars) are required.' }, 400);
    }

    const targetUser = await env.DB.prepare(`SELECT id, email, name FROM users WHERE LOWER(email) = ?`).bind(email).first();
    if (!targetUser) return json({ ok: false, code: 'USER_NOT_FOUND', message: 'No user found with that email.' }, 404);

    const plan = await env.DB.prepare(`SELECT id, name, price_inr FROM subscription_plans WHERE id = ?`).bind(planId).first();
    if (!plan) return json({ ok: false, code: 'PLAN_NOT_FOUND', message: 'Invalid plan.' }, 404);

    const now = new Date();
    const nowIso = now.toISOString();
    const periodEnd = new Date(now.getTime() + days * 86400000).toISOString();
    const subId = `sub_${crypto.randomUUID().slice(0, 12)}`;

    await env.DB.prepare(
      `INSERT INTO agent_subscriptions
        (id, agent_id, plan_id, billing_cycle, status, started_at, current_period_end, trial_ends_at, cancel_at_period_end, created_at, updated_at)
       VALUES (?, ?, ?, 'monthly', 'active', ?, ?, NULL, 0, ?, ?)`
    )
      .bind(subId, targetUser.id, planId, nowIso, periodEnd, nowIso, nowIso)
      .run();

    const invId = `INV-${Date.now().toString(36).toUpperCase()}`;
    await env.DB.prepare(
      `INSERT INTO mock_invoices (id, subscription_id, subscriber_id, plan_id, amount_inr, status, issued_at)
       VALUES (?, ?, ?, ?, ?, 'granted', ?)`
    )
      .bind(invId, subId, targetUser.id, planId, 0, nowIso)
      .run();

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.subscription.grant',
      target: targetUser.id,
      details: { subscriptionId: subId, email: targetUser.email, planId, days, reason },
    });

    return json({ ok: true, subscriptionId: subId, invoiceId: invId, message: `Granted ${plan.name} for ${days} days.` });
  }

  const subExtendMatch = path.match(/^\/api\/admin\/subscriptions\/([^/]+)\/extend$/);
  if (subExtendMatch && method === 'POST') {
    const subId = decodeURIComponent(subExtendMatch[1]);
    const body = await request.json().catch(() => ({}));
    const days = Math.min(365, Math.max(1, Number.parseInt(body.days || '30', 10) || 30));
    const reason = String(body.reason || 'Extended by admin').trim();
    if (reason.length < 3) {
      return json({ ok: false, code: 'REASON_REQUIRED', message: 'Reason (min 3 chars) is required.' }, 400);
    }

    const sub = await env.DB.prepare(`SELECT id, agent_id, plan_id, current_period_end FROM agent_subscriptions WHERE id = ?`).bind(subId).first();
    if (!sub) return json({ ok: false, code: 'NOT_FOUND', message: 'Subscription not found.' }, 404);

    const baseMs = Math.max(Date.now(), Date.parse(sub.current_period_end) || Date.now());
    const nextEnd = new Date(baseMs + days * 86400000).toISOString();
    const nowIso = new Date().toISOString();

    await env.DB.prepare(
      `UPDATE agent_subscriptions SET status = 'active', cancel_at_period_end = 0, current_period_end = ?, updated_at = ? WHERE id = ?`
    )
      .bind(nextEnd, nowIso, subId)
      .run();

    const plan = await env.DB.prepare(`SELECT price_inr FROM subscription_plans WHERE id = ?`).bind(sub.plan_id).first();
    const invId = `INV-${Date.now().toString(36).toUpperCase()}`;
    await env.DB.prepare(
      `INSERT INTO mock_invoices (id, subscription_id, subscriber_id, plan_id, amount_inr, status, issued_at)
       VALUES (?, ?, ?, ?, ?, 'paid', ?)`
    )
      .bind(invId, subId, sub.agent_id, sub.plan_id, Number(plan?.price_inr || 0), nowIso)
      .run();

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.subscription.extend',
      target: subId,
      details: { subscriberId: sub.agent_id, days, nextEnd, reason },
    });

    return json({ ok: true, message: `Subscription extended by ${days} days.` });
  }

  const subCancelMatch = path.match(/^\/api\/admin\/subscriptions\/([^/]+)\/cancel$/);
  if (subCancelMatch && method === 'POST') {
    const subId = decodeURIComponent(subCancelMatch[1]);
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) {
      return json({ ok: false, code: 'REASON_REQUIRED', message: 'Cancellation reason (min 3 chars) is required.' }, 400);
    }

    const sub = await env.DB.prepare(`SELECT id, agent_id FROM agent_subscriptions WHERE id = ?`).bind(subId).first();
    if (!sub) return json({ ok: false, code: 'NOT_FOUND', message: 'Subscription not found.' }, 404);

    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE agent_subscriptions SET status = 'cancelled', cancel_at_period_end = 1, updated_at = ? WHERE id = ?`
    )
      .bind(nowIso, subId)
      .run();

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.subscription.cancel',
      target: subId,
      details: { subscriberId: sub.agent_id, reason },
    });

    return json({ ok: true, message: 'Subscription cancelled.' });
  }

  // --- STEP 3: Reviews & Posts Moderation ---
  if (path === '/api/admin/moderation' && method === 'GET') {
    const status = String(url.searchParams.get('status') || 'all').trim();
    const whereSql = status && status !== 'all' ? `WHERE r.moderation_status = ?` : '';
    const params = status && status !== 'all' ? [status] : [];

    const res = await env.DB.prepare(
      `SELECT r.id, r.target_type, r.target_id, r.author_user_id, r.content_title, r.content_excerpt,
              r.reason, r.report_count, r.moderation_status, r.moderation_reason, r.created_at, r.updated_at,
              COALESCE(u.name, bu.name, 'Unknown') AS author_name,
              COALESCE(u.email, bu.email, '') AS author_email,
              COALESCE(u.status, 'active') AS author_status
       FROM content_reports r
       LEFT JOIN users u ON u.id = r.author_user_id
       LEFT JOIN user bu ON bu.id = r.author_user_id
       ${whereSql}
       ORDER BY CASE r.moderation_status WHEN 'open' THEN 0 ELSE 1 END, r.report_count DESC, r.updated_at DESC`
    )
      .bind(...params)
      .all();

    return json({ ok: true, reports: res?.results || [] });
  }

  const modMatch = path.match(/^\/api\/admin\/moderation\/([^/]+)\/(hide|restore|delete|warn-author|suspend-author)$/);
  if (modMatch && method === 'POST') {
    const reportId = decodeURIComponent(modMatch[1]);
    const actionType = modMatch[2];
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) {
      return json({ ok: false, code: 'REASON_REQUIRED', message: 'Moderation reason (min 3 chars) is required.' }, 400);
    }

    const rep = await env.DB.prepare(
      `SELECT id, target_type, target_id, author_user_id, content_title FROM content_reports WHERE id = ?`
    )
      .bind(reportId)
      .first();
    if (!rep) return json({ ok: false, code: 'NOT_FOUND', message: 'Report not found.' }, 404);

    const nowIso = new Date().toISOString();

    if (actionType === 'hide' || actionType === 'restore' || actionType === 'delete') {
      const nextStatus = actionType === 'hide' ? 'hidden' : actionType === 'restore' ? 'restored' : 'deleted';
      await env.DB.prepare(
        `UPDATE content_reports SET moderation_status = ?, moderation_reason = ?, updated_at = ? WHERE id = ?`
      )
        .bind(nextStatus, reason, nowIso, reportId)
        .run();

      if (rep.target_type === 'review') {
        if (actionType === 'delete') {
          await env.DB.prepare(`DELETE FROM trip_reviews WHERE id = ?`).bind(rep.target_id).run().catch(() => {});
        } else {
          const vis = actionType === 'hide' ? 'hidden' : 'public';
          await env.DB.prepare(`UPDATE trip_reviews SET visibility = ?, updated_at = ? WHERE id = ?`)
            .bind(vis, Date.now(), rep.target_id)
            .run()
            .catch(() => {});
        }
      }

      await writeAuditLog(env, {
        actorId: auth.user.id,
        action: `admin.moderation.${actionType}`,
        target: rep.target_id,
        details: { reportId, targetType: rep.target_type, reason },
      });

      return json({ ok: true, message: `Content marked as ${nextStatus}.` });
    }

    if (actionType === 'warn-author') {
      await createNotification(env.DB, {
        userId: rep.author_user_id,
        type: 'moderation_warning',
        title: 'Community Guidelines Warning',
        message: `Your ${rep.target_type} ("${rep.content_title || rep.target_id}") received a warning: ${reason}`,
      });
      await writeAuditLog(env, {
        actorId: auth.user.id,
        action: 'admin.moderation.warn_author',
        target: rep.author_user_id,
        details: { reportId, reason },
      });
      return json({ ok: true, message: 'Warning sent to author in-app.' });
    }

    if (actionType === 'suspend-author') {
      if (rep.author_user_id === auth.user.id) {
        return json({ ok: false, code: 'SELF_ACTION', message: 'Cannot suspend your own admin account.' }, 400);
      }
      await env.DB.prepare(`UPDATE users SET status = 'suspended', status_reason = ? WHERE id = ?`)
        .bind(reason, rep.author_user_id)
        .run();
      await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(rep.author_user_id).run();
      await createNotification(env.DB, {
        userId: rep.author_user_id,
        type: 'account_suspended',
        title: 'Account Suspended',
        message: `Your account was suspended due to moderation review: ${reason}`,
      });
      await writeAuditLog(env, {
        actorId: auth.user.id,
        action: 'admin.moderation.suspend_author',
        target: rep.author_user_id,
        details: { reportId, reason },
      });
      return json({ ok: true, message: 'Author suspended and active sessions terminated.' });
    }
  }

  // --- STEP 3: Read-only Aggregate Bookings View (No personal details beyond booking ID) ---
  if (path === '/api/admin/bookings' && method === 'GET') {
    const typeFilter = String(url.searchParams.get('type') || 'all').trim().toLowerCase();
    const statusFilter = String(url.searchParams.get('status') || 'all').trim().toLowerCase();

    const rowsRes = await env.DB.prepare(
      `SELECT id, service_title, amount_paise, status, created_at
       FROM bookings
       ORDER BY created_at DESC LIMIT 200`
    ).all();

    const deriveType = (title) => {
      const t = String(title || '').toLowerCase();
      if (t.includes('hotel') || t.includes('stay') || t.includes('resort')) return 'hotel';
      if (t.includes('train') || t.includes('rail') || t.includes('express')) return 'train';
      if (t.includes('bus') || t.includes('sleeper') || t.includes('volvo')) return 'bus';
      if (t.includes('cab') || t.includes('taxi') || t.includes('transfer')) return 'cab';
      if (t.includes('expert') || t.includes('guide') || t.includes('agent')) return 'expert';
      return 'flight';
    };

    const allItems = (rowsRes?.results || []).map((b) => ({
      bookingId: b.id,
      type: deriveType(b.service_title),
      status: String(b.status || 'confirmed').toLowerCase(),
      amountINR: Math.round((Number(b.amount_paise) || 0) / 100),
      createdAt: b.created_at,
    }));

    const byType = { flight: 0, hotel: 0, train: 0, bus: 0, cab: 0, expert: 0 };
    const byStatus = {};
    let totalRevenueINR = 0;

    for (const item of allItems) {
      byType[item.type] = (byType[item.type] || 0) + 1;
      byStatus[item.status] = (byStatus[item.status] || 0) + 1;
      totalRevenueINR += item.amountINR;
    }

    const filtered = allItems.filter((item) => {
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      return true;
    });

    return json({
      ok: true,
      summary: {
        totalBookings: allItems.length,
        totalRevenueINR,
        byType,
        byStatus,
      },
      bookings: filtered,
    });
  }

  // --- STEP 4: Announcements ---
  if (path === '/api/admin/announcements' && method === 'GET') {
    const res = await env.DB.prepare(
      `SELECT a.id, a.title, a.message, a.target_audience, a.active, a.created_by, a.created_at, a.updated_at,
              u.name AS creator_name
       FROM announcements a
       LEFT JOIN users u ON u.id = a.created_by
       ORDER BY a.created_at DESC LIMIT 100`
    ).all();
    return json({ ok: true, announcements: res?.results || [] });
  }

  if (path === '/api/admin/announcements' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const title = String(body.title || '').trim();
    const message = String(body.message || '').trim();
    const targetAudience = body.targetAudience === 'agents' ? 'agents' : 'all';
    if (title.length < 2 || message.length < 3) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'Title and message are required.' }, 400);
    }
    const id = `ann_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO announcements (id, title, message, target_audience, active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
    )
      .bind(id, title, message, targetAudience, auth.user.id, nowIso, nowIso)
      .run();

    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.announcement.create',
      target: id,
      details: { title, targetAudience },
    });

    return json({ ok: true, id, message: 'Announcement published.' }, 201);
  }

  const annToggleMatch = path.match(/^\/api\/admin\/announcements\/([^/]+)\/toggle$/);
  if (annToggleMatch && method === 'POST') {
    const annId = decodeURIComponent(annToggleMatch[1]);
    const row = await env.DB.prepare(`SELECT id, active, title FROM announcements WHERE id = ?`).bind(annId).first();
    if (!row) return json({ ok: false, code: 'NOT_FOUND', message: 'Announcement not found.' }, 404);
    const nextActive = row.active ? 0 : 1;
    await env.DB.prepare(`UPDATE announcements SET active = ?, updated_at = ? WHERE id = ?`)
      .bind(nextActive, new Date().toISOString(), annId)
      .run();
    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.announcement.toggle',
      target: annId,
      details: { title: row.title, active: Boolean(nextActive) },
    });
    return json({ ok: true, active: Boolean(nextActive), message: nextActive ? 'Announcement activated.' : 'Announcement paused.' });
  }

  const annDelMatch = path.match(/^\/api\/admin\/announcements\/([^/]+)$/);
  if (annDelMatch && method === 'DELETE') {
    const annId = decodeURIComponent(annDelMatch[1]);
    const row = await env.DB.prepare(`SELECT id, title FROM announcements WHERE id = ?`).bind(annId).first();
    if (!row) return json({ ok: false, code: 'NOT_FOUND', message: 'Announcement not found.' }, 404);
    await env.DB.prepare(`DELETE FROM announcements WHERE id = ?`).bind(annId).run();
    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.announcement.delete',
      target: annId,
      details: { title: row.title },
    });
    return json({ ok: true, message: 'Announcement deleted.' });
  }

  // --- STEP 4: Settings ---
  if (path === '/api/admin/settings' && method === 'GET') {
    const res = await env.DB.prepare(`SELECT key, value_json, updated_by, updated_at FROM platform_settings ORDER BY key ASC`).all();
    const settings = {};
    for (const row of res?.results || []) {
      try {
        settings[row.key] = JSON.parse(row.value_json);
      } catch {
        settings[row.key] = row.value_json;
      }
    }
    return json({ ok: true, settings });
  }

  if (path === '/api/admin/settings' && method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    const allowedKeys = ['agent_signups_enabled', 'review_posting_enabled', 'maintenance_banner_enabled'];
    const updated = {};
    const nowIso = new Date().toISOString();
    for (const key of allowedKeys) {
      if (typeof body[key] === 'boolean') {
        await env.DB.prepare(
          `INSERT INTO platform_settings (key, value_json, updated_by, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
        )
          .bind(key, JSON.stringify(body[key]), auth.user.id, nowIso)
          .run();
        updated[key] = body[key];
      }
    }
    await writeAuditLog(env, {
      actorId: auth.user.id,
      action: 'admin.settings.update',
      target: 'platform_settings',
      details: updated,
    });
    return json({ ok: true, updated, message: 'Platform settings saved.' });
  }

  // --- STEP 4: Audit Log ---
  if (path === '/api/admin/audit' && method === 'GET') {
    const actionFilter = String(url.searchParams.get('action') || '').trim().toLowerCase();
    const search = String(url.searchParams.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25));
    const offset = (page - 1) * limit;

    const where = [];
    const params = [];
    if (actionFilter && actionFilter !== 'all') {
      where.push(`LOWER(a.action) LIKE ?`);
      params.push(`${actionFilter}%`);
    }
    if (search) {
      where.push(`(LOWER(a.action) LIKE ? OR LOWER(COALESCE(a.target,'')) LIKE ? OR LOWER(COALESCE(u.email,'')) LIKE ? OR LOWER(COALESCE(a.details_json,'')) LIKE ?)`);
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const cntRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${whereSql}`
    )
      .bind(...params)
      .first();
    const total = Number(cntRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const res = await env.DB.prepare(
      `SELECT a.id, a.actor_id, a.action, a.target, a.details_json, a.created_at,
              COALESCE(u.name, bu.name, 'System') AS actor_name,
              COALESCE(u.email, bu.email, '') AS actor_email
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN user bu ON bu.id = a.actor_id
       ${whereSql}
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(...params, limit, offset)
      .all();

    const entries = (res?.results || []).map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      actorName: row.actor_name || 'System',
      actorEmail: row.actor_email || '',
      action: row.action,
      target: row.target || '',
      details: safeJsonParse(row.details_json, {}),
      createdAt: row.created_at,
    }));

    return json({ ok: true, entries, total, page, limit, totalPages });
  }

  // --- Phase B3: Cab Drivers & Vertical Partner Verification ---
  if (path === '/api/admin/cab-drivers' && method === 'GET') {
    const res = await env.DB.prepare(
      `SELECT d.id, d.agent_id, d.driver_name, d.phone, d.dl_number, d.vehicle_rc, d.commercial_permit,
              d.insurance_number, d.status, d.rejection_reason, d.created_at,
              COALESCE(p.business_name, u.name, 'Agent') AS agent_name,
              COALESCE(u.email, '') AS agent_email
       FROM cab_drivers d
       LEFT JOIN agent_profiles p ON p.user_id = d.agent_id
       LEFT JOIN users u ON u.id = d.agent_id
       ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END, d.created_at DESC`
    ).all();
    return json({ ok: true, drivers: res?.results || [] });
  }

  const drvVerifyMatch = path.match(/^\/api\/admin\/cab-drivers\/([^/]+)\/verify$/);
  if (drvVerifyMatch && method === 'POST') {
    const driverId = decodeURIComponent(drvVerifyMatch[1]);
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '').trim().toLowerCase();
    const reason = String(body.reason || '').trim().slice(0, 240);
    if (!['approve', 'reject'].includes(action)) {
      return json({ ok: false, code: 'INVALID_ACTION', message: 'Action must be approve or reject.' }, 400);
    }
    const nextStatus = action === 'approve' ? 'approved' : 'rejected';
    await env.DB.prepare(
      `UPDATE cab_drivers SET status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = unixepoch() WHERE id = ?`
    ).bind(nextStatus, action === 'reject' ? (reason || 'Document verification failed') : null, auth.user?.id || 'admin', driverId).run();
    return json({ ok: true, status: nextStatus });
  }

  if (path === '/api/admin/vertical-onboarding' && method === 'GET') {
    const res = await env.DB.prepare(
      `SELECT v.id, v.agent_id, v.vertical, v.business_name, v.city, v.trade_license, v.fire_noc, v.fssai_no,
              v.gstin, v.owner_id_ref, v.carriage_permit, v.vehicle_rc, v.insurance_no, v.driver_dl,
              v.payout_upi_id, v.status, v.rejection_reason, v.created_at,
              COALESCE(u.email, '') AS agent_email
       FROM partner_vertical_applications v
       LEFT JOIN users u ON u.id = v.agent_id
       ORDER BY CASE v.status WHEN 'pending' THEN 0 ELSE 1 END, v.created_at DESC`
    ).all();
    return json({ ok: true, applications: res?.results || [] });
  }

  const vertVerifyMatch = path.match(/^\/api\/admin\/vertical-onboarding\/([^/]+)\/verify$/);
  if (vertVerifyMatch && method === 'POST') {
    const appId = decodeURIComponent(vertVerifyMatch[1]);
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '').trim().toLowerCase();
    const reason = String(body.reason || '').trim().slice(0, 240);
    if (!['approve', 'reject'].includes(action)) {
      return json({ ok: false, code: 'INVALID_ACTION', message: 'Action must be approve or reject.' }, 400);
    }
    const nextStatus = action === 'approve' ? 'approved' : 'rejected';
    await env.DB.prepare(
      `UPDATE partner_vertical_applications SET status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = unixepoch() WHERE id = ?`
    ).bind(nextStatus, action === 'reject' ? (reason || 'Compliance documents rejected') : null, auth.user?.id || 'admin', appId).run();
    return json({ ok: true, status: nextStatus });
  }

  return json({ ok: false, code: 'NOT_FOUND', message: 'Admin endpoint not found.' }, 404);
}
