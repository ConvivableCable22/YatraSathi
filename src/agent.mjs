/**
 * YatraSathi — Agent Portal API Routes
 * All routes enforce requireRole(request, env, 'agent') (active/approved agents only)
 * and checkCsrf(request, env) on state-changing requests.
 */

import { requireAuth, requireRole, checkCsrf, writeAuditLog } from './role-auth.mjs';
import { createAuth } from './auth.mjs';

async function requireAnyUserAuth(request, env) {
  const roleAuth = await requireAuth(request, env);
  if (roleAuth.ok) return roleAuth;
  try {
    const auth = createAuth(env, new URL(request.url).origin);
    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (sessionRes && sessionRes.user) {
      return { ok: true, user: sessionRes.user, session: sessionRes.session || null };
    }
  } catch {}
  return roleAuth;
}
import { PARTNER_PLANS, computePlanPriceINR, resolveAgentEffectivePlan } from './plan-config.mjs';
import { recalculateAgentProfileRating } from './reviews.mjs';

export async function fetchGooglePlaceRatingServerOnly(env, placeId) {
  const apiKey = String(env.GOOGLE_PLACES_API_KEY || '').trim();
  const pid = String(placeId || '').trim();
  if (!apiKey || !pid) return null;
  try {
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(pid)}&fields=rating,user_ratings_total&key=${encodeURIComponent(apiKey)}`
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.status === 'OK' && data.result?.rating) {
      return {
        rating: Number(data.result.rating),
        total: Number(data.result.user_ratings_total || 0),
      };
    }
  } catch {}
  return null;
}

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

function maskPhoneInText(text, isAccepted) {
  const s = String(text || '');
  if (isAccepted) return s;
  return s.replace(/(?:\+?\d[\d\s\-().]{7,}\d)/g, '[Phone hidden until accepted]');
}

async function createInAppNotification(db, { userId, type, title, message }) {
  try {
    await db
      .prepare(
        `INSERT INTO notifications (id, user_id, type, title, message, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(crypto.randomUUID(), userId, type, title, message, new Date().toISOString())
      .run();
  } catch {}
}

function isRequestVisibleToAgent(reqRow, profile) {
  if (!reqRow || !profile) return false;
  if (reqRow.target_expert_id && reqRow.target_expert_id === profile.id) return true;
  if (!reqRow.target_expert_id) {
    const citiesLower = (profile.cities || []).map(c => String(c).toLowerCase());
    const catMatch = String(reqRow.category || '').toLowerCase() === String(profile.category || '').toLowerCase();
    const cityMatch = citiesLower.includes(String(reqRow.city || '').toLowerCase());
    return catMatch && cityMatch;
  }
  return false;
}

async function getAgentMonthlyQuoteCount(db, agentUserId, monthKey = currentMonthKey()) {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM expert_quotes WHERE agent_user_id = ? AND created_month = ?`)
    .bind(agentUserId, monthKey)
    .first()
    .catch(() => ({ cnt: 0 }));
  return Number(row?.cnt || 0);
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function mapProfileRow(row, user) {
  if (!row) {
    return {
      id: `exp-${user.id.slice(0, 8)}`,
      userId: user.id,
      businessName: user.name || '',
      category: 'Travel Agents',
      cities: ['Jaipur'],
      languages: ['Hindi', 'English'],
      services: [],
      startingPriceINR: 1500,
      experienceYears: 1,
      photoUrl: '',
      bio: '',
      googlePlaceId: '',
      available: true,
      verified: true,
      rating: 5.0,
      reviewCount: 0,
      exists: false,
    };
  }
  const cities = safeJsonParse(row.cities_json, ['Jaipur']);
  const languages = safeJsonParse(row.languages_json, ['Hindi', 'English']);
  const services = safeJsonParse(row.services_json, []);
  return {
    id: row.id,
    userId: row.user_id,
    businessName: row.business_name || user.name || '',
    category: row.category || 'Travel Agents',
    cities: Array.isArray(cities) ? cities : ['Jaipur'],
    languages: Array.isArray(languages) ? languages : ['Hindi', 'English'],
    services: Array.isArray(services) ? services : [],
    startingPriceINR: Number(row.starting_price_inr) || 1500,
    experienceYears: Number(row.experience_years) || 1,
    photoUrl: row.photo_url || '',
    bio: row.bio || '',
    googlePlaceId: row.google_place_id || '',
    available: Boolean(row.available),
    verified: Boolean(row.verified),
    rating: Number(row.rating) || 5.0,
    reviewCount: Number(row.review_count) || 0,
    updatedAt: row.updated_at,
    exists: true,
  };
}

export async function handleAgentRequest(request, env) {
  try {
    return await handleAgentRequestInner(request, env);
  } catch (err) {
    console.error('[AgentAPI]', err?.message || err);
    return json({ ok: false, code: 'AGENT_ERROR', message: err?.message || 'Agent request failed.' }, 500);
  }
}

async function handleAgentRequestInner(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const auth = await requireRole(request, env, 'agent');
  if (!auth.ok) return auth.response;

  const csrf = checkCsrf(request, env);
  if (!csrf.ok) {
    return json({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
  }

  const agentId = auth.user.id;

  // GET /api/agent/overview
  if (path === '/api/agent/overview' && method === 'GET') {
    const profileRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json, languages_json, services_json,
              starting_price_inr, experience_years, photo_url, bio, google_place_id,
              available, verified, rating, review_count, updated_at
       FROM agent_profiles WHERE user_id = ?`
    )
      .bind(agentId)
      .first();

    const subRow = await env.DB.prepare(
      `SELECT id, plan_id, billing_cycle, status, current_period_end, trial_ends_at
       FROM agent_subscriptions
       WHERE agent_id = ?
       ORDER BY updated_at DESC LIMIT 1`
    )
      .bind(agentId)
      .first()
      .catch(() => null);

    const profile = mapProfileRow(profileRow, auth.user);
    const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
    const monthlyQuotesUsed = await getAgentMonthlyQuoteCount(env.DB, agentId);

    const allOpenReqs = await env.DB.prepare(
      `SELECT id, target_expert_id, city, category, status FROM expert_requests WHERE status IN ('Open', 'Quoted')`
    ).all().catch(() => ({ results: [] }));
    const newRequests = (allOpenReqs?.results || []).filter(r => isRequestVisibleToAgent(r, profile)).length;

    const jobsRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM expert_jobs WHERE agent_user_id = ? AND status IN ('Active', 'In Progress')`
    ).bind(agentId).first().catch(() => ({ cnt: 0 }));

    return json({
      ok: true,
      kpis: {
        newRequests,
        activeJobs: Number(jobsRow?.cnt || 0),
        rating: profile.rating,
        reviewCount: profile.reviewCount,
        planId: planInfo.planId,
        planStatus: planInfo.status,
        currentPeriodEnd: planInfo.subscription?.current_period_end || null,
        monthlyQuotesUsed,
        monthlyQuoteLimit: Number.isFinite(planInfo.entitlements.monthlyQuoteLimit)
          ? planInfo.entitlements.monthlyQuoteLimit
          : null,
      },
      profile,
    });
  }

  // GET /api/agent/profile
  if (path === '/api/agent/profile' && method === 'GET') {
    const profileRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json, languages_json, services_json,
              starting_price_inr, experience_years, photo_url, bio, google_place_id,
              available, verified, rating, review_count, updated_at
       FROM agent_profiles WHERE user_id = ?`
    )
      .bind(agentId)
      .first();

    return json({ ok: true, profile: mapProfileRow(profileRow, auth.user) });
  }

  // PUT /api/agent/profile
  if (path === '/api/agent/profile' && method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    const businessName = String(body.businessName || '').trim().slice(0, 120);
    const category = String(body.category || '').trim().slice(0, 80);
    const bio = String(body.bio || '').trim().slice(0, 1200);
    const photoUrl = String(body.photoUrl || '').trim().slice(0, 500);
    const googlePlaceId = String(body.googlePlaceId || '').trim().slice(0, 120);
    const experienceYears = Math.min(60, Math.max(0, Number.parseInt(body.experienceYears ?? '1', 10) || 0));
    const available = body.available === false ? 0 : 1;

    const cities = Array.isArray(body.cities)
      ? body.cities.map(c => String(c).trim()).filter(Boolean).slice(0, 20)
      : [];
    const languages = Array.isArray(body.languages)
      ? body.languages.map(l => String(l).trim()).filter(Boolean).slice(0, 15)
      : ['Hindi', 'English'];
    const services = Array.isArray(body.services)
      ? body.services
          .map(s => ({
            name: String(s?.name || '').trim().slice(0, 100),
            priceINR: Math.max(0, Math.round(Number(s?.priceINR) || 0)),
          }))
          .filter(s => s.name)
          .slice(0, 20)
      : [];

    if (businessName.length < 2) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'Business name must be at least 2 characters.' }, 400);
    }
    if (!category) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'Please select a category.' }, 400);
    }
    if (!cities.length) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'Select at least one service city.' }, 400);
    }
    if (photoUrl && !/^https?:\/\//i.test(photoUrl) && !photoUrl.startsWith('/')) {
      return json({ ok: false, code: 'INVALID_PHOTO_URL', message: 'Photo URL must start with https://, http://, or /.' }, 400);
    }

    const minServicePrice = services.length
      ? Math.min(...services.map(s => s.priceINR).filter(p => p > 0), Infinity)
      : Infinity;
    const startingPriceINR = Number(body.startingPriceINR) > 0
      ? Math.round(Number(body.startingPriceINR))
      : (Number.isFinite(minServicePrice) ? minServicePrice : 1500);

    const nowIso = new Date().toISOString();
    const existing = await env.DB.prepare(`SELECT id FROM agent_profiles WHERE user_id = ?`).bind(agentId).first();
    const profileId = existing?.id || `exp-${agentId.slice(0, 8)}`;

    if (existing) {
      await env.DB.prepare(
        `UPDATE agent_profiles
         SET business_name = ?, category = ?, cities_json = ?, languages_json = ?, services_json = ?,
             starting_price_inr = ?, experience_years = ?, photo_url = ?, bio = ?, google_place_id = ?,
             available = ?, updated_at = ?
         WHERE user_id = ?`
      )
        .bind(
          businessName,
          category,
          JSON.stringify(cities),
          JSON.stringify(languages),
          JSON.stringify(services),
          startingPriceINR,
          experienceYears,
          photoUrl,
          bio,
          googlePlaceId,
          available,
          nowIso,
          agentId
        )
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO agent_profiles
          (id, user_id, business_name, category, cities_json, languages_json, services_json,
           starting_price_inr, experience_years, photo_url, bio, google_place_id,
           available, verified, rating, review_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 5.0, 0, ?, ?)`
      )
        .bind(
          profileId,
          agentId,
          businessName,
          category,
          JSON.stringify(cities),
          JSON.stringify(languages),
          JSON.stringify(services),
          startingPriceINR,
          experienceYears,
          photoUrl,
          bio,
          googlePlaceId,
          available,
          nowIso,
          nowIso
        )
        .run();
    }

    await writeAuditLog(env, {
      actorId: agentId,
      action: 'agent.profile.update',
      target: profileId,
      details: { businessName, category, citiesCount: cities.length, available: Boolean(available) },
    });

    const updatedRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json, languages_json, services_json,
              starting_price_inr, experience_years, photo_url, bio, google_place_id,
              available, verified, rating, review_count, updated_at
       FROM agent_profiles WHERE user_id = ?`
    )
      .bind(agentId)
      .first();

    return json({ ok: true, message: 'Agent profile saved to D1 and synced with Find Experts.', profile: mapProfileRow(updatedRow, auth.user) });
  }

  // --- STEP 2: Agent Requests, Quotes, Messages & Jobs ---
  if (path === '/api/agent/requests' && method === 'GET') {
    const profileRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json FROM agent_profiles WHERE user_id = ?`
    ).bind(agentId).first();
    const profile = mapProfileRow(profileRow, auth.user);

    const reqRes = await env.DB.prepare(
      `SELECT id, user_id, user_name, user_phone, target_expert_id, city, category, travel_date, budget_inr, notes, status, created_at, updated_at
       FROM expert_requests ORDER BY created_at DESC LIMIT 50`
    ).all();
    const visibleReqs = (reqRes?.results || []).filter(r => isRequestVisibleToAgent(r, profile));
    const reqIds = visibleReqs.map(r => r.id);

    const quotesByReq = new Map();
    const msgsByReq = new Map();
    if (reqIds.length) {
      const qRes = await env.DB.prepare(
        `SELECT * FROM expert_quotes WHERE agent_user_id = ? ORDER BY created_at DESC`
      ).bind(agentId).all();
      for (const q of qRes?.results || []) {
        if (!quotesByReq.has(q.request_id)) quotesByReq.set(q.request_id, []);
        quotesByReq.get(q.request_id).push(q);
      }

      const placeholders = reqIds.map(() => '?').join(',');
      const mRes = await env.DB.prepare(
        `SELECT * FROM expert_messages WHERE request_id IN (${placeholders}) ORDER BY created_at ASC`
      ).bind(...reqIds).all();
      for (const m of mRes?.results || []) {
        if (!msgsByReq.has(m.request_id)) msgsByReq.set(m.request_id, []);
        msgsByReq.get(m.request_id).push(m);
      }
    }

    const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
    const monthlyQuotesUsed = await getAgentMonthlyQuoteCount(env.DB, agentId);

    const requests = visibleReqs.map((r) => {
      const accepted = r.status === 'Accepted' || r.status === 'Completed';
      return {
        id: r.id,
        userName: r.user_name || 'Traveler',
        userPhone: accepted ? (r.user_phone || 'Not provided') : 'Hidden until quote accepted',
        targetExpertId: r.target_expert_id || null,
        city: r.city,
        category: r.category,
        travelDate: r.travel_date,
        days: Number(r.days || 3),
        travelers: Number(r.travelers || 2),
        budgetINR: Number(r.budget_inr || 0),
        notes: maskPhoneInText(r.notes, accepted),
        status: r.status,
        acceptedQuoteId: r.accepted_quote_id || null,
        createdAt: r.created_at,
        myQuotes: quotesByReq.get(r.id) || [],
        messages: (msgsByReq.get(r.id) || []).map(m => ({
          id: m.id,
          senderRole: m.sender_role,
          senderName: m.sender_name,
          body: maskPhoneInText(m.body, accepted),
          createdAt: m.created_at,
        })),
      };
    });

    return json({
      ok: true,
      requests,
      quota: {
        planId: planInfo.planId,
        used: monthlyQuotesUsed,
        limit: Number.isFinite(planInfo.entitlements.monthlyQuoteLimit)
          ? planInfo.entitlements.monthlyQuoteLimit
          : null,
      },
    });
  }

  const sendQuoteMatch = path.match(/^\/api\/agent\/requests\/([^/]+)\/quotes$/);
  if (sendQuoteMatch && method === 'POST') {
    const requestId = decodeURIComponent(sendQuoteMatch[1]);
    const body = await request.json().catch(() => ({}));
    const amountINR = Math.round(Number(body.amountINR));
    const inclusions = String(body.inclusions || '').trim().slice(0, 800);
    const validUntil = String(body.validUntil || '').trim().slice(0, 32);

    if (!Number.isFinite(amountINR) || amountINR < 100) {
      return json({ ok: false, code: 'INVALID_AMOUNT', message: 'Quote amount must be at least ₹100.' }, 400);
    }

    const profileRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json FROM agent_profiles WHERE user_id = ?`
    ).bind(agentId).first();
    const profile = mapProfileRow(profileRow, auth.user);

    const reqRow = await env.DB.prepare(`SELECT * FROM expert_requests WHERE id = ?`).bind(requestId).first();
    if (!reqRow || !isRequestVisibleToAgent(reqRow, profile)) {
      return json({ ok: false, code: 'NOT_FOUND', message: 'Request not found or not available to your profile.' }, 404);
    }
    if (reqRow.status === 'Cancelled' || reqRow.status === 'Accepted' || reqRow.status === 'Completed') {
      return json({ ok: false, code: 'REQUEST_CLOSED', message: `Cannot quote on a ${reqRow.status} request.` }, 400);
    }

    // Enforce monthly quote limit on the server
    const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
    const monthKey = currentMonthKey();
    const used = await getAgentMonthlyQuoteCount(env.DB, agentId, monthKey);
    const limit = planInfo.entitlements.monthlyQuoteLimit;
    if (Number.isFinite(limit) && used >= limit) {
      return json({
        ok: false,
        code: 'QUOTE_LIMIT_REACHED',
        message: `Monthly quote limit reached (${used}/${limit} on ${planInfo.entitlements.name}). Upgrade to Pro for unlimited quotes.`,
      }, 403);
    }

    const quoteId = `qt_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO expert_quotes
        (id, request_id, agent_user_id, expert_id, expert_name, amount_inr, inclusions, valid_until, status, created_month, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Sent', ?, ?, ?)`
    )
      .bind(quoteId, requestId, agentId, profile.id, profile.businessName || auth.user.name, amountINR, inclusions, validUntil, monthKey, nowIso, nowIso)
      .run();

    if (reqRow.status === 'Open') {
      await env.DB.prepare(`UPDATE expert_requests SET status = 'Quoted', updated_at = ? WHERE id = ?`).bind(nowIso, requestId).run();
    }

    await createInAppNotification(env.DB, {
      userId: reqRow.user_id,
      type: 'expert_quote',
      title: 'New Quote Received',
      message: `${profile.businessName || 'A Local Expert'} sent a ₹${amountINR} quote for your ${reqRow.city} request.`,
    });

    await writeAuditLog(env, {
      actorId: agentId,
      action: 'agent.quote.send',
      target: quoteId,
      details: { requestId, amountINR, monthKey },
    });

    return json({ ok: true, quoteId, message: 'Quote sent to traveler.' }, 201);
  }

  const agentMsgMatch = path.match(/^\/api\/agent\/requests\/([^/]+)\/messages$/);
  if (agentMsgMatch && method === 'POST') {
    const requestId = decodeURIComponent(agentMsgMatch[1]);
    const body = await request.json().catch(() => ({}));
    const text = String(body.body || '').trim().slice(0, 1000);
    if (!text) return json({ ok: false, code: 'EMPTY_MESSAGE', message: 'Message cannot be empty.' }, 400);

    const profileRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json FROM agent_profiles WHERE user_id = ?`
    ).bind(agentId).first();
    const profile = mapProfileRow(profileRow, auth.user);
    const reqRow = await env.DB.prepare(`SELECT * FROM expert_requests WHERE id = ?`).bind(requestId).first();
    if (!reqRow || !isRequestVisibleToAgent(reqRow, profile)) {
      return json({ ok: false, code: 'NOT_FOUND', message: 'Request not found or access denied.' }, 404);
    }

    const msgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO expert_messages (id, request_id, sender_user_id, sender_role, sender_name, body, created_at)
       VALUES (?, ?, ?, 'agent', ?, ?, ?)`
    ).bind(msgId, requestId, agentId, profile.businessName || auth.user.name, text, nowIso).run();

    const accepted = reqRow.status === 'Accepted' || reqRow.status === 'Completed';
    return json({
      ok: true,
      messageItem: {
        id: msgId,
        senderRole: 'agent',
        senderName: profile.businessName || auth.user.name,
        body: maskPhoneInText(text, accepted),
        createdAt: nowIso,
      },
    }, 201);
  }

  if (path === '/api/agent/jobs' && method === 'GET') {
    const res = await env.DB.prepare(
      `SELECT j.*, r.user_name, r.user_phone, r.days, r.travelers, r.notes
       FROM expert_jobs j
       LEFT JOIN expert_requests r ON r.id = j.request_id
       WHERE j.agent_user_id = ?
       ORDER BY j.created_at DESC`
    ).bind(agentId).all();

    return json({ ok: true, jobs: res?.results || [] });
  }

  const jobStatusMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/status$/);
  if (jobStatusMatch && method === 'POST') {
    const jobId = decodeURIComponent(jobStatusMatch[1]);
    const body = await request.json().catch(() => ({}));
    const nextStatus = String(body.status || '').trim();
    if (!['Active', 'In Progress', 'Completed'].includes(nextStatus)) {
      return json({ ok: false, code: 'INVALID_STATUS', message: 'Invalid job status.' }, 400);
    }
    const job = await env.DB.prepare(`SELECT id, request_id, user_id, city, travel_date FROM expert_jobs WHERE id = ? AND agent_user_id = ?`).bind(jobId, agentId).first();
    if (!job) return json({ ok: false, code: 'NOT_FOUND', message: 'Job not found.' }, 404);

    const nowIso = new Date().toISOString();
    await env.DB.prepare(`UPDATE expert_jobs SET status = ?, updated_at = ? WHERE id = ?`).bind(nextStatus, nowIso, jobId).run();
    if (nextStatus === 'Completed') {
      await env.DB.prepare(`UPDATE expert_requests SET status = 'Completed', updated_at = ? WHERE id = ?`).bind(nowIso, job.request_id).run();
      const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
      if (planInfo?.entitlements?.autoReviewReminders) {
        const prof = await env.DB.prepare(`SELECT id, business_name FROM agent_profiles WHERE user_id = ?`).bind(agentId).first();
        if (prof) {
          const invToken = Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('');
          const expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
          await env.DB.prepare(
            `INSERT INTO review_invites (id, token, job_id, agent_id, agent_user_id, customer_user_id, expires_at, used_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
          ).bind(crypto.randomUUID(), invToken, job.id, prof.id, agentId, job.user_id, expiresAt, nowIso).run().catch(() => {});
          await createInAppNotification(env.DB, {
            userId: job.user_id,
            type: 'review_reminder',
            title: `Review your trip with ${prof.business_name || 'your expert'}`,
            message: `Your ${job.city || 'trip'} booking is complete! Open /app.html?reviewToken=${invToken}#section-trip-reviews to leave a verified review.`,
          });
          await createInAppNotification(env.DB, {
            userId: agentId,
            type: 'auto_review_reminder_sent',
            title: 'Automatic Pro Review Reminder Sent',
            message: `A single-use verified review link was sent to your customer for ${job.city || 'completed job'}.`,
          });
        }
      }
    }
    await writeAuditLog(env, { actorId: agentId, action: 'agent.job.status', target: jobId, details: { status: nextStatus } });
    return json({ ok: true, status: nextStatus, message: `Job marked ${nextStatus}.` });
  }

  // --- STEP 3: Agent Subscriptions & Mock Invoices ---
  if (path === '/api/agent/subscription' && method === 'GET') {
    const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
    const quotesUsed = await getAgentMonthlyQuoteCount(env.DB, agentId);
    const profRow = await env.DB.prepare(`SELECT cities_json, photos_json FROM agent_profiles WHERE user_id = ?`).bind(agentId).first();
    const cities = safeJsonParse(profRow?.cities_json || '[]', []);
    const photos = safeJsonParse(profRow?.photos_json || '[]', []);

    const hadTrialRow = await env.DB.prepare(
      `SELECT id FROM agent_subscriptions WHERE agent_id = ? LIMIT 1`
    ).bind(agentId).first();

    const invRes = await env.DB.prepare(
      `SELECT id, subscription_id, plan_id, amount_inr, status, issued_at
       FROM mock_invoices WHERE subscriber_id = ?
       ORDER BY issued_at DESC LIMIT 30`
    ).bind(agentId).all().catch(() => ({ results: [] }));

    return json({
      ok: true,
      plans: [
        { ...PARTNER_PLANS.starter, annualPriceINR: computePlanPriceINR('starter', 'annual') },
        { ...PARTNER_PLANS.pro, annualPriceINR: computePlanPriceINR('pro', 'annual') },
      ],
      current: {
        planId: planInfo.planId,
        status: planInfo.status,
        billingCycle: planInfo.subscription?.billing_cycle || 'monthly',
        currentPeriodEnd: planInfo.subscription?.current_period_end || null,
        trialEndsAt: planInfo.subscription?.trial_ends_at || null,
        cancelAtPeriodEnd: Boolean(planInfo.subscription?.cancel_at_period_end),
        entitlements: {
          ...planInfo.entitlements,
          monthlyQuoteLimit: Number.isFinite(planInfo.entitlements.monthlyQuoteLimit) ? planInfo.entitlements.monthlyQuoteLimit : null,
          maxPhotos: Number.isFinite(planInfo.entitlements.maxPhotos) ? planInfo.entitlements.maxPhotos : null,
          maxCities: Number.isFinite(planInfo.entitlements.maxCities) ? planInfo.entitlements.maxCities : null,
        },
      },
      usage: {
        quotesUsed,
        quoteLimit: Number.isFinite(planInfo.entitlements.monthlyQuoteLimit) ? planInfo.entitlements.monthlyQuoteLimit : null,
        citiesUsed: Array.isArray(cities) ? cities.length : 0,
        cityLimit: Number.isFinite(planInfo.entitlements.maxCities) ? planInfo.entitlements.maxCities : null,
        photosUsed: Array.isArray(photos) ? photos.length : 0,
        photoLimit: Number.isFinite(planInfo.entitlements.maxPhotos) ? planInfo.entitlements.maxPhotos : null,
      },
      canStartTrial: !hadTrialRow,
      invoices: invRes?.results || [],
    });
  }

  if (path === '/api/agent/subscription/trial' && method === 'POST') {
    const existing = await env.DB.prepare(`SELECT id FROM agent_subscriptions WHERE agent_id = ? LIMIT 1`).bind(agentId).first();
    if (existing) {
      return json({ ok: false, code: 'TRIAL_ALREADY_USED', message: '14-day Pro trial is only available once on first signup.' }, 400);
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const trialEnd = new Date(now.getTime() + 14 * 86400000).toISOString();
    const subId = `sub_${crypto.randomUUID().slice(0, 12)}`;

    await env.DB.prepare(
      `INSERT INTO agent_subscriptions
        (id, agent_id, plan_id, billing_cycle, status, started_at, current_period_end, trial_ends_at, cancel_at_period_end, created_at, updated_at)
       VALUES (?, ?, 'pro', 'monthly', 'trial', ?, ?, ?, 0, ?, ?)`
    ).bind(subId, agentId, nowIso, trialEnd, trialEnd, nowIso, nowIso).run();

    const invId = `INV-${Date.now().toString(36).toUpperCase()}`;
    await env.DB.prepare(
      `INSERT INTO mock_invoices (id, subscription_id, subscriber_id, plan_id, amount_inr, status, issued_at)
       VALUES (?, ?, ?, 'pro', 0, 'trial', ?)`
    ).bind(invId, subId, agentId, nowIso).run();

    await writeAuditLog(env, { actorId: agentId, action: 'agent.subscription.trial', target: subId, details: { trialEnd } });
    return json({ ok: true, subscriptionId: subId, message: '14-day free Pro trial activated!' }, 201);
  }

  if (path === '/api/agent/subscription/change' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const planId = body.planId === 'pro' ? 'pro' : 'starter';
    const billingCycle = body.billingCycle === 'annual' ? 'annual' : 'monthly';
    const paymentRef = String(body.paymentRef || '').trim();
    if (!paymentRef) {
      return json({ ok: false, code: 'PAYMENT_REQUIRED', message: 'Mock payment confirmation is required.' }, 400);
    }

    // TODO: Integrate Razorpay Subscriptions checkout verification here
    const amountINR = computePlanPriceINR(planId, billingCycle);
    const now = new Date();
    const nowIso = now.toISOString();
    const periodDays = billingCycle === 'annual' ? 365 : 30;
    const periodEnd = new Date(now.getTime() + periodDays * 86400000).toISOString();

    const existing = await env.DB.prepare(`SELECT id FROM agent_subscriptions WHERE agent_id = ? ORDER BY updated_at DESC LIMIT 1`).bind(agentId).first();
    const subId = existing?.id || `sub_${crypto.randomUUID().slice(0, 12)}`;

    if (existing) {
      await env.DB.prepare(
        `UPDATE agent_subscriptions
         SET plan_id = ?, billing_cycle = ?, status = 'active', current_period_end = ?, cancel_at_period_end = 0, updated_at = ?
         WHERE id = ?`
      ).bind(planId, billingCycle, periodEnd, nowIso, subId).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO agent_subscriptions
          (id, agent_id, plan_id, billing_cycle, status, started_at, current_period_end, trial_ends_at, cancel_at_period_end, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, NULL, 0, ?, ?)`
      ).bind(subId, agentId, planId, billingCycle, nowIso, periodEnd, nowIso, nowIso).run();
    }

    const invId = `INV-${Date.now().toString(36).toUpperCase()}`;
    await env.DB.prepare(
      `INSERT INTO mock_invoices (id, subscription_id, subscriber_id, plan_id, amount_inr, status, issued_at)
       VALUES (?, ?, ?, ?, ?, 'paid', ?)`
    ).bind(invId, subId, agentId, planId, amountINR, nowIso).run();

    await writeAuditLog(env, {
      actorId: agentId,
      action: 'agent.subscription.change',
      target: subId,
      details: { planId, billingCycle, amountINR, paymentRef },
    });

    return json({ ok: true, subscriptionId: subId, invoiceId: invId, message: `Switched to ${PARTNER_PLANS[planId].name} (${billingCycle}).` });
  }

  if (path === '/api/agent/subscription/cancel' && method === 'POST') {
    const existing = await env.DB.prepare(
      `SELECT id, current_period_end FROM agent_subscriptions WHERE agent_id = ? AND status IN ('active', 'trial') ORDER BY updated_at DESC LIMIT 1`
    ).bind(agentId).first();
    if (!existing) {
      return json({ ok: false, code: 'NOT_FOUND', message: 'No active subscription to cancel.' }, 404);
    }
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE agent_subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE id = ?`
    ).bind(nowIso, existing.id).run();

    await writeAuditLog(env, {
      actorId: agentId,
      action: 'agent.subscription.cancel',
      target: existing.id,
      details: { effectiveAt: existing.current_period_end },
    });
    return json({ ok: true, message: `Cancellation scheduled for period end (${String(existing.current_period_end || '').slice(0, 10)}).` });
  }

  // --- STEP 4: Agent Analytics & Reviews ---
  if (path === '/api/agent/analytics' && method === 'GET') {
    const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
    const viewsRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM agent_profile_views WHERE agent_user_id = ?`
    ).bind(agentId).first().catch(() => ({ cnt: 0 }));
    const profileViews = Number(viewsRow?.cnt || 0);

    // Starter gets views-only analytics; Pro-only metrics are not returned from the server
    if (planInfo.entitlements.analyticsLevel !== 'full') {
      return json({
        ok: true,
        planId: planInfo.planId,
        analyticsLevel: 'views_only',
        profileViews,
        locked: true,
      });
    }

    const profileRow = await env.DB.prepare(
      `SELECT id, user_id, business_name, category, cities_json FROM agent_profiles WHERE user_id = ?`
    ).bind(agentId).first();
    const profile = mapProfileRow(profileRow, auth.user);

    const allReqs = await env.DB.prepare(
      `SELECT id, target_expert_id, city, category FROM expert_requests`
    ).all().catch(() => ({ results: [] }));
    const visibleReqs = (allReqs?.results || []).filter(r => isRequestVisibleToAgent(r, profile));
    const quoteRequests = visibleReqs.length;

    const quotesRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM expert_quotes WHERE agent_user_id = ?`
    ).bind(agentId).first().catch(() => ({ cnt: 0 }));
    const quotesSent = Number(quotesRow?.cnt || 0);

    const jobsRes = await env.DB.prepare(
      `SELECT city FROM expert_jobs WHERE agent_user_id = ?`
    ).bind(agentId).all().catch(() => ({ results: [] }));
    const acceptedJobs = (jobsRes?.results || []).length;
    const conversionPct = quotesSent > 0 ? Math.round((acceptedJobs / quotesSent) * 100) : 0;

    const cityCounts = new Map();
    for (const r of visibleReqs) {
      if (r.city) cityCounts.set(r.city, (cityCounts.get(r.city) || 0) + 1);
    }
    const topCities = Array.from(cityCounts.entries())
      .map(([city, requests]) => ({ city, requests }))
      .sort((a, b) => b.requests - a.requests)
      .slice(0, 5);

    return json({
      ok: true,
      planId: planInfo.planId,
      analyticsLevel: 'full',
      profileViews,
      quoteRequests,
      quotesSent,
      acceptedJobs,
      conversionPct,
      topCities,
      locked: false,
    });
  }

  if (path === '/api/agent/reviews' && method === 'GET') {
    const planInfo = await resolveAgentEffectivePlan(env.DB, agentId);
    const profRow = await env.DB.prepare(
      `SELECT id, business_name, rating, review_count, google_place_id FROM agent_profiles WHERE user_id = ?`
    ).bind(agentId).first();
    const profileId = profRow?.id || `exp-${agentId.slice(0, 8)}`;

    const revRows = await env.DB.prepare(
      `SELECT p.id, p.user_id, p.rating, p.caption, p.verified_trip, p.job_id,
              p.agent_reply, p.agent_replied_at, p.created_at,
              COALESCE(u.name, bu.name, 'Traveler') AS author_name
       FROM posts p
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN user bu ON bu.id = p.user_id
       WHERE p.agent_id = ? AND p.type = 'review' AND p.status = 'visible'
       ORDER BY p.created_at DESC
       LIMIT 50`
    ).bind(profileId).all().catch(() => ({ results: [] }));

    const reviews = (revRows.results || []).map(r => ({
      id: r.id,
      authorName: r.author_name,
      rating: Number(r.rating || 5),
      caption: r.caption,
      verifiedTrip: Boolean(r.verified_trip),
      jobId: r.job_id || null,
      agentReply: r.agent_reply || '',
      agentRepliedAt: r.agent_replied_at || null,
      createdAt: r.created_at,
    }));

    const breakdown = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    let sum = 0;
    for (const r of reviews) {
      const k = Math.min(5, Math.max(1, Math.round(r.rating)));
      breakdown[k] += 1;
      sum += r.rating;
    }
    const avgRating = reviews.length > 0 ? Math.round((sum / reviews.length) * 10) / 10 : Number(profRow?.rating || 5.0);

    const jobsRows = await env.DB.prepare(
      `SELECT ej.id, ej.city, ej.travel_date, ej.status, COALESCE(u.name, bu.name, 'Customer') AS customer_name,
              EXISTS(SELECT 1 FROM posts p WHERE p.job_id = ej.id AND p.status != 'removed') AS already_reviewed
       FROM expert_jobs ej
       LEFT JOIN users u ON u.id = ej.user_id
       LEFT JOIN user bu ON bu.id = ej.user_id
       WHERE ej.agent_user_id = ? AND ej.status = 'Completed'
       ORDER BY ej.updated_at DESC LIMIT 30`
    ).bind(agentId).all().catch(() => ({ results: [] }));

    const googlePlaceId = profRow?.google_place_id || '';
    const googleWriteReviewUrl = googlePlaceId
      ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(googlePlaceId)}`
      : '';
    const googleRating = await fetchGooglePlaceRatingServerOnly(env, googlePlaceId);

    return json({
      ok: true,
      profileId,
      businessName: profRow?.business_name || auth.user.name || 'Local Expert',
      rating: avgRating,
      reviewCount: reviews.length,
      breakdown,
      reviews,
      completedJobs: (jobsRows.results || []).map(j => ({
        id: j.id,
        city: j.city || '',
        travelDate: j.travel_date || '',
        customerName: j.customer_name,
        alreadyReviewed: Boolean(j.already_reviewed),
      })),
      googlePlaceId,
      googleWriteReviewUrl,
      googleRating,
      reviewLink: `/app.html?expert=${encodeURIComponent(profileId)}#section-trip-reviews`,
      autoRemindersEnabled: Boolean(planInfo.entitlements.autoReviewReminders),
    });
  }

  if (path === '/api/agent/reviews/invite' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const jobId = String(body.jobId || '').trim();
    if (!jobId) return json({ ok: false, code: 'JOB_ID_REQUIRED', message: 'Please select a completed job.' }, 400);

    const job = await env.DB.prepare(
      `SELECT id, user_id, city, travel_date, status FROM expert_jobs WHERE id = ? AND agent_user_id = ?`
    ).bind(jobId, agentId).first();
    if (!job || job.status !== 'Completed') {
      return json({ ok: false, code: 'COMPLETED_JOB_REQUIRED', message: 'Only completed jobs can receive review links.' }, 400);
    }

    const prof = await env.DB.prepare(`SELECT id, business_name FROM agent_profiles WHERE user_id = ?`).bind(agentId).first();
    if (!prof) return json({ ok: false, code: 'PROFILE_REQUIRED', message: 'Please save your agent profile first.' }, 400);

    const token = Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('');
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO review_invites (id, token, job_id, agent_id, agent_user_id, customer_user_id, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    ).bind(crypto.randomUUID(), token, job.id, prof.id, agentId, job.user_id, expiresAt, nowIso).run();

    const reviewUrl = `${url.origin}/app.html?reviewToken=${encodeURIComponent(token)}#section-trip-reviews`;
    const msg = `Hi! Thank you for travelling with ${prof.business_name || 'us'}. Please share a verified review for your ${job.city || ''} trip here: ${reviewUrl}`;
    return json({
      ok: true,
      token,
      expiresAt,
      reviewUrl,
      whatsappUrl: `https://wa.me/?text=${encodeURIComponent(msg)}`,
      emailUrl: `mailto:?subject=${encodeURIComponent(`Review your trip with ${prof.business_name || 'YatraSathi Expert'}`)}&body=${encodeURIComponent(msg)}`,
    }, 201);
  }

  const replyMatch = path.match(/^\/api\/agent\/reviews\/([^/]+)\/reply$/);
  if (replyMatch && method === 'POST') {
    const postId = decodeURIComponent(replyMatch[1]);
    const prof = await env.DB.prepare(`SELECT id FROM agent_profiles WHERE user_id = ?`).bind(agentId).first();
    if (!prof) return json({ ok: false, code: 'FORBIDDEN', message: 'Agent profile not found.' }, 403);
    const post = await env.DB.prepare(`SELECT id, agent_id, status FROM posts WHERE id = ?`).bind(postId).first();
    if (!post || post.agent_id !== prof.id || post.status !== 'visible') {
      return json({ ok: false, code: 'NOT_FOUND', message: 'Review not found.' }, 404);
    }
    const body = await request.json().catch(() => ({}));
    const reply = String(body.reply || '').trim().slice(0, 1000);
    if (!reply) return json({ ok: false, code: 'EMPTY_REPLY', message: 'Reply cannot be empty.' }, 400);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(`UPDATE posts SET agent_reply = ?, agent_replied_at = ? WHERE id = ?`).bind(reply, nowIso, postId).run();
    return json({ ok: true, agentReply: reply, agentRepliedAt: nowIso });
  }

  const agentReportMatch = path.match(/^\/api\/agent\/reviews\/([^/]+)\/report$/);
  if (agentReportMatch && method === 'POST') {
    const postId = decodeURIComponent(agentReportMatch[1]);
    const prof = await env.DB.prepare(`SELECT id FROM agent_profiles WHERE user_id = ?`).bind(agentId).first();
    if (!prof) return json({ ok: false, code: 'FORBIDDEN', message: 'Agent profile not found.' }, 403);
    const post = await env.DB.prepare(`SELECT id, user_id, agent_id, caption, type, status FROM posts WHERE id = ?`).bind(postId).first();
    if (!post || post.agent_id !== prof.id || post.status === 'removed') {
      return json({ ok: false, code: 'NOT_FOUND', message: 'Review not found.' }, 404);
    }
    const body = await request.json().catch(() => ({}));
    const reason = String(body.reason || 'inappropriate').trim().slice(0, 60);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO reports (id, post_id, reporter_user_id, reason, details, created_at)
       VALUES (?, ?, ?, ?, 'Reported by agent', ?)
       ON CONFLICT(post_id, reporter_user_id) DO UPDATE SET reason = excluded.reason`
    ).bind(`rep_${crypto.randomUUID().slice(0, 14)}`, postId, agentId, reason, nowIso).run();
    const cntRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM reports WHERE post_id = ?`).bind(postId).first();
    const reportCount = Number(cntRow?.cnt || 1);
    const autoHidden = reportCount >= 3;
    if (autoHidden && post.status === 'visible') {
      await env.DB.prepare(`UPDATE posts SET status = 'hidden', updated_at = ? WHERE id = ?`).bind(nowIso, postId).run();
      await recalculateAgentProfileRating(env.DB, prof.id);
    }
    return json({ ok: true, reportCount, autoHidden });
  }

  return json({ ok: false, code: 'NOT_FOUND', message: 'Agent endpoint not found.' }, 404);
}

/**
 * User-facing Expert Requests, Quotes & Messages (requires authenticated user)
 */
export async function handleUserExpertsRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const auth = await requireAnyUserAuth(request, env);
  if (!auth.ok) return auth.response;

  const csrf = checkCsrf(request, env);
  if (!csrf.ok) {
    return json({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
  }

  const userId = auth.user.id;

  if (path === '/api/experts/requests' && method === 'GET') {
    const reqRes = await env.DB.prepare(
      `SELECT * FROM expert_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`
    ).bind(userId).all();
    const reqs = reqRes?.results || [];
    const reqIds = reqs.map(r => r.id);

    const quotesByReq = new Map();
    const msgsByReq = new Map();
    if (reqIds.length) {
      const ph = reqIds.map(() => '?').join(',');
      const qRes = await env.DB.prepare(`SELECT * FROM expert_quotes WHERE request_id IN (${ph}) ORDER BY created_at DESC`).bind(...reqIds).all();
      for (const q of qRes?.results || []) {
        if (!quotesByReq.has(q.request_id)) quotesByReq.set(q.request_id, []);
        quotesByReq.get(q.request_id).push(q);
      }
      const mRes = await env.DB.prepare(`SELECT * FROM expert_messages WHERE request_id IN (${ph}) ORDER BY created_at ASC`).bind(...reqIds).all();
      for (const m of mRes?.results || []) {
        if (!msgsByReq.has(m.request_id)) msgsByReq.set(m.request_id, []);
        msgsByReq.get(m.request_id).push(m);
      }
    }

    const items = reqs.map(r => {
      const accepted = r.status === 'Accepted' || r.status === 'Completed';
      return {
        ...r,
        messages: (msgsByReq.get(r.id) || []).map(m => ({
          id: m.id,
          senderRole: m.sender_role,
          senderName: m.sender_name,
          body: maskPhoneInText(m.body, accepted),
          createdAt: m.created_at,
        })),
        quotes: quotesByReq.get(r.id) || [],
      };
    });

    return json({ ok: true, requests: items });
  }

  if (path === '/api/experts/requests' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const city = String(body.city || '').trim();
    const category = String(body.category || '').trim();
    const travelDate = String(body.travelDate || '').trim();
    const days = Math.min(60, Math.max(1, Number.parseInt(body.days || '3', 10) || 3));
    const travelers = Math.min(50, Math.max(1, Number.parseInt(body.travelers || '2', 10) || 2));
    const budgetINR = Math.max(500, Math.round(Number(body.budgetINR) || 15000));
    const notes = String(body.notes || '').trim().slice(0, 1500);
    const userPhone = String(body.userPhone || '').trim().slice(0, 32);
    const targetExpertId = body.targetExpertId ? String(body.targetExpertId).trim() : null;

    if (!city || !category || !notes) {
      return json({ ok: false, code: 'INVALID_INPUT', message: 'City, category, and trip notes are required.' }, 400);
    }

    const reqId = `req_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO expert_requests
        (id, user_id, user_name, user_phone, target_expert_id, city, category, travel_date, days, travelers, budget_inr, notes, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?)`
    )
      .bind(reqId, userId, auth.user.name || 'Traveler', userPhone, targetExpertId, city, category, travelDate, days, travelers, budgetINR, notes, nowIso, nowIso)
      .run();

    return json({ ok: true, requestId: reqId, message: 'Quote request submitted.' }, 201);
  }

  const cancelMatch = path.match(/^\/api\/experts\/requests\/([^/]+)\/cancel$/);
  if (cancelMatch && method === 'POST') {
    const reqId = decodeURIComponent(cancelMatch[1]);
    const row = await env.DB.prepare(`SELECT id FROM expert_requests WHERE id = ? AND user_id = ?`).bind(reqId, userId).first();
    if (!row) return json({ ok: false, code: 'NOT_FOUND', message: 'Request not found.' }, 404);
    await env.DB.prepare(`UPDATE expert_requests SET status = 'Cancelled', updated_at = ? WHERE id = ?`).bind(new Date().toISOString(), reqId).run();
    return json({ ok: true, message: 'Request cancelled.' });
  }

  const userMsgMatch = path.match(/^\/api\/experts\/requests\/([^/]+)\/messages$/);
  if (userMsgMatch && method === 'POST') {
    const reqId = decodeURIComponent(userMsgMatch[1]);
    const body = await request.json().catch(() => ({}));
    const text = String(body.body || '').trim().slice(0, 1000);
    if (!text) return json({ ok: false, code: 'EMPTY_MESSAGE', message: 'Message cannot be empty.' }, 400);

    const reqRow = await env.DB.prepare(`SELECT * FROM expert_requests WHERE id = ? AND user_id = ?`).bind(reqId, userId).first();
    if (!reqRow) return json({ ok: false, code: 'NOT_FOUND', message: 'Request not found.' }, 404);

    const msgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO expert_messages (id, request_id, sender_user_id, sender_role, sender_name, body, created_at)
       VALUES (?, ?, ?, 'user', ?, ?, ?)`
    ).bind(msgId, reqId, userId, auth.user.name || 'Traveler', text, nowIso).run();

    const accepted = reqRow.status === 'Accepted' || reqRow.status === 'Completed';
    return json({
      ok: true,
      messageItem: {
        id: msgId,
        senderRole: 'user',
        senderName: auth.user.name || 'Traveler',
        body: maskPhoneInText(text, accepted),
        createdAt: nowIso,
      },
    }, 201);
  }

  const acceptMatch = path.match(/^\/api\/experts\/quotes\/([^/]+)\/accept$/);
  if (acceptMatch && method === 'POST') {
    const quoteId = decodeURIComponent(acceptMatch[1]);
    const quote = await env.DB.prepare(`SELECT * FROM expert_quotes WHERE id = ?`).bind(quoteId).first();
    if (!quote) return json({ ok: false, code: 'NOT_FOUND', message: 'Quote not found.' }, 404);

    const reqRow = await env.DB.prepare(`SELECT * FROM expert_requests WHERE id = ? AND user_id = ?`).bind(quote.request_id, userId).first();
    if (!reqRow) return json({ ok: false, code: 'FORBIDDEN', message: 'You do not own this request.' }, 403);
    if (reqRow.status === 'Accepted' || reqRow.status === 'Cancelled') {
      return json({ ok: false, code: 'INVALID_STATE', message: `Request is already ${reqRow.status}.` }, 400);
    }

    const nowIso = new Date().toISOString();
    const depositINR = Math.round(Number(quote.amount_inr || 0) * 0.25);
    const jobId = `job_${crypto.randomUUID().slice(0, 12)}`;

    await env.DB.prepare(`UPDATE expert_quotes SET status = 'Accepted', updated_at = ? WHERE id = ?`).bind(nowIso, quoteId).run();
    await env.DB.prepare(`UPDATE expert_quotes SET status = 'Declined', updated_at = ? WHERE request_id = ? AND id != ?`).bind(nowIso, reqRow.id, quoteId).run();
    await env.DB.prepare(`UPDATE expert_requests SET status = 'Accepted', accepted_quote_id = ?, updated_at = ? WHERE id = ?`).bind(quoteId, nowIso, reqRow.id).run();
    await env.DB.prepare(
      `INSERT INTO expert_jobs (id, request_id, quote_id, user_id, agent_user_id, city, category, travel_date, total_inr, deposit_inr, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`
    ).bind(jobId, reqRow.id, quoteId, userId, quote.agent_user_id, reqRow.city, reqRow.category, reqRow.travel_date, quote.amount_inr, depositINR, nowIso, nowIso).run();

    await createInAppNotification(env.DB, {
      userId: quote.agent_user_id,
      type: 'quote_accepted',
      title: 'Quote Accepted — New Active Job',
      message: `${auth.user.name || 'A traveler'} accepted your ₹${quote.amount_inr} quote for ${reqRow.city}.`,
    });

    return json({ ok: true, jobId, depositINR, message: 'Quote accepted and job created.' });
  }

  const declineMatch = path.match(/^\/api\/experts\/quotes\/([^/]+)\/decline$/);
  if (declineMatch && method === 'POST') {
    const quoteId = decodeURIComponent(declineMatch[1]);
    const quote = await env.DB.prepare(`SELECT * FROM expert_quotes WHERE id = ?`).bind(quoteId).first();
    if (!quote) return json({ ok: false, code: 'NOT_FOUND', message: 'Quote not found.' }, 404);
    const reqRow = await env.DB.prepare(`SELECT id FROM expert_requests WHERE id = ? AND user_id = ?`).bind(quote.request_id, userId).first();
    if (!reqRow) return json({ ok: false, code: 'FORBIDDEN', message: 'You do not own this request.' }, 403);
    await env.DB.prepare(`UPDATE expert_quotes SET status = 'Declined', updated_at = ? WHERE id = ?`).bind(new Date().toISOString(), quoteId).run();
    return json({ ok: true, message: 'Quote declined.' });
  }

  return json({ ok: false, code: 'NOT_FOUND', message: 'Endpoint not found.' }, 404);
}

