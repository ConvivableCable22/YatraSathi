/**
 * YatraSathi — Cloudflare Worker Entrypoint
 * Serves plain HTML/CSS/JS via Workers Static Assets and routes:
 * - /api/auth/forgot-password (anti-enumeration D1 outbox + Queue)
 * - /api/auth/reset-password (single-use SHA-256 token completion via Better Auth password hash)
 * - /api/auth/* (Better Auth: sign-up, sign-in, sign-out, get-session, change-password)
 * - /api/bookings/:id/receipt-email (verified Better Auth session + booking ownership check)
 * - EMAIL_QUEUE / EMAIL_DLQ consumers & Cron outbox/lease sweeper
 */

import { createAuth } from './auth.mjs';
import {
  handleForgotPassword,
  handleGetBookingReceiptStatus,
  handleRetryBookingReceipt,
  processEmailDlqBatch,
  processEmailQueueBatch,
  runOutboxAndLeaseSweeper,
  sha256Hex
} from './email/dispatcher.mjs';
import { handlePublicShareRequest, handleWorkspaceRequest, buildSimplePdfBytes, streamBytesResponse } from './workspace.mjs';
import { handleReviewsRequest, handlePublicPostShareRequest } from './reviews.mjs';
import { handleOtpVerifyRoutes, consumeOtpActionToken } from './otp-verify.mjs';
import { handlePaymentsRequest, handlePublicConfig } from './integrations.mjs';
import { handleGoogleOtpRequest, interceptGoogleOAuthCallback } from './otp.mjs';
import {
  checkPasswordNotPwned,
  handleRoleAuthRequest,
  resolveRoleAuthSession,
  requireAuth,
  requireRole,
  checkCsrf,
  writeAuditLog
} from './role-auth.mjs';
import { handleAdminRequest, handlePublicExpertsList } from './admin.mjs';
import { handleAgentRequest, handleUserExpertsRequest } from './agent.mjs';

export async function resolveSessionUser(request, env, deps = {}) {
  const getSessionFn = deps.getSession;
  if (typeof getSessionFn === 'function') {
    const res = await getSessionFn(request, env);
    return res && res.user ? res.user : null;
  }

  const roleSession = await resolveRoleAuthSession(request, env);
  if (roleSession && roleSession.user) {
    return roleSession.user;
  }

  const origin = new URL(request.url).origin;
  const auth = createAuth(env, origin);
  const sessionResult = await auth.api.getSession({ headers: request.headers });
  return sessionResult && sessionResult.user ? sessionResult.user : null;
}

export async function handleCompletePasswordReset(request, env, deps = {}) {
  const now = deps.now ? deps.now() : Date.now();
  const body = await request.json().catch(() => ({}));
  const rawToken = String(body.token || '').trim();
  const newPassword = String(body.newPassword || '');

  if (!rawToken || newPassword.length < 8) {
    return new Response(
      JSON.stringify({ ok: false, code: 'INVALID_RESET_PAYLOAD', message: 'Valid reset token and 8+ character password required.' }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }
  const pwnedCheck = await checkPasswordNotPwned(newPassword, deps);
  if (pwnedCheck.pwned) {
    return new Response(
      JSON.stringify({ ok: false, code: 'PWNED_PASSWORD', message: 'This password has appeared in a known data breach. Please choose a stronger, unique password.' }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  const tokenHash = await sha256Hex(rawToken);
  const resetRow = await env.DB.prepare(
    `SELECT id, user_id, expires_at, used_at, revoked_at
     FROM password_resets
     WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first();

  if (!resetRow || resetRow.used_at !== null || resetRow.revoked_at !== null || resetRow.expires_at <= now) {
    return new Response(
      JSON.stringify({ ok: false, code: 'INVALID_OR_EXPIRED_TOKEN', message: 'This password reset link is invalid or has expired.' }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  let hashedPassword;
  if (typeof deps.hashPassword === 'function') {
    hashedPassword = await deps.hashPassword(newPassword);
  } else {
    const auth = createAuth(env, new URL(request.url).origin);
    const ctx = await auth.$context;
    hashedPassword = await ctx.password.hash(newPassword);
  }

  // Atomically mark token used, update Better Auth credential password, and revoke active sessions
  const batchRes = await env.DB.batch([
    env.DB.prepare(
      `UPDATE password_resets
       SET used_at = ?
       WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`
    ).bind(now, resetRow.id, now),

    env.DB.prepare(
      `UPDATE account
       SET password = ?, updatedAt = ?
       WHERE userId = ? AND providerId = 'credential'
         AND EXISTS (SELECT 1 FROM password_resets WHERE id = ? AND used_at = ?)`
    ).bind(hashedPassword, now, resetRow.user_id, resetRow.id, now),

    env.DB.prepare(
      `DELETE FROM session
       WHERE userId = ?
         AND EXISTS (SELECT 1 FROM password_resets WHERE id = ? AND used_at = ?)`
    ).bind(resetRow.user_id, resetRow.id, now)
  ]);

  if (!batchRes[0] || !batchRes[0].meta || batchRes[0].meta.changes === 0) {
    return new Response(
      JSON.stringify({ ok: false, code: 'INVALID_OR_EXPIRED_TOKEN', message: 'This password reset link is invalid or has expired.' }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  return new Response(
    JSON.stringify({ ok: true, message: 'Password updated. Please sign in with your new password.' }),
    { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
  );
}

const LOCAL_DEV_CORS_ORIGINS = new Set([
  'http://127.0.0.1:5500',
  'http://localhost:5500'
]);

function getLocalDevCorsOrigin(request, env) {
  const baseUrl = String(env.APP_BASE_URL || '');
  const isLocalEnv = baseUrl.startsWith('http://127.0.0.1:') || baseUrl.startsWith('http://localhost:');
  if (!isLocalEnv) return null;
  const origin = request.headers.get('Origin') || '';
  return LOCAL_DEV_CORS_ORIGINS.has(origin) ? origin : null;
}

function withCors(response, corsOrigin) {
  if (!corsOrigin) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', corsOrigin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Yatra-CSRF');
  headers.set('Vary', 'Origin');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function withSecurityHeaders(response, request, env) {
  const url = new URL(request.url);
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (!headers.has('Content-Security-Policy')) {
    headers.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https://accounts.google.com https://nominatim.openstreetmap.org https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; object-src 'none';"
    );
  }
  const isHttps = url.protocol === 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost';
  if (isHttps) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (url.pathname.startsWith('/api/') && !headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'private, no-store');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function enforceIpRateLimit(request, env, bindingName, keyPrefix) {
  const limiter = env?.[bindingName];
  if (!limiter || typeof limiter.limit !== 'function') return null;
  const ip = request.headers.get('CF-Connecting-IP') || '127.0.0.1';
  try {
    const res = await limiter.limit({ key: `${keyPrefix}:${ip}` });
    if (res && res.success === false) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many requests from this IP. Please wait a minute and try again.'
      }), {
        status: 429,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '60' }
      });
    }
  } catch {}
  return null;
}

async function verifyTurnstileRequest(request, env, token) {
  const secret = String(env?.TURNSTILE_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  if (!secret) return null;
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    return new Response(JSON.stringify({
      ok: false,
      code: 'TURNSTILE_REQUIRED',
      message: 'Please complete the security verification check and try again.'
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const body = new URLSearchParams({ secret, response: cleanToken });
  if (ip) body.set('remoteip', ip);
  try {
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    const data = await resp.json().catch(() => ({}));
    if (data && data.success) return null;
  } catch {}
  return new Response(JSON.stringify({
    ok: false,
    code: 'TURNSTILE_FAILED',
    message: 'Security verification failed. Please refresh the check and try again.'
  }), {
    status: 403,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

async function handleWorkerFetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsOrigin = url.pathname.startsWith('/api/') ? getLocalDevCorsOrigin(request, env) : null;

    if (corsOrigin && request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204 }), corsOrigin);
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return withCors(new Response(JSON.stringify({ ok: true, service: 'yatrasathi-worker' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/api/telemetry/client-error' && request.method === 'POST') {
      const ip = request.headers.get('CF-Connecting-IP') || '127.0.0.1';
      const now = Date.now();
      const bucket = Math.floor(now / 60000);
      const key = `${ip}:${bucket}`;
      globalThis.__ysErrRl = globalThis.__ysErrRl || new Map();
      const count = globalThis.__ysErrRl.get(key) || 0;
      if (count >= 10) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'RATE_LIMITED' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      globalThis.__ysErrRl.set(key, count + 1);
      if (globalThis.__ysErrRl.size > 200) globalThis.__ysErrRl.clear();
      const body = await request.json().catch(() => ({}));
      console.error('[ClientError]', JSON.stringify({
        type: String(body.type || 'error').slice(0, 32),
        message: String(body.message || '').slice(0, 200),
        page: String(body.page || '').slice(0, 80),
        line: Number(body.line || 0),
        ts: new Date(now).toISOString(),
      }));
      return withCors(new Response(JSON.stringify({ ok: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/api/config/public' && request.method === 'GET') {
      return withCors(handlePublicConfig(env), corsOrigin);
    }

    if (url.pathname.startsWith('/api/payments/')) {
      const sessionUser = await resolveSessionUser(request, env);
      return withCors(await handlePaymentsRequest(request, env, sessionUser), corsOrigin);
    }

    if (url.pathname === '/api/auth/forgot-password' && request.method === 'POST') {
      const rl = await enforceIpRateLimit(request, env, 'RESET_IP_LIMITER', 'reset');
      if (rl) return withCors(rl, corsOrigin);
      const fpBody = await request.clone().json().catch(() => ({}));
      const tsErr = await verifyTurnstileRequest(request, env, fpBody?.cfTurnstileToken);
      if (tsErr) return withCors(tsErr, corsOrigin);
      return withCors(await handleForgotPassword(request, env, ctx), corsOrigin);
    }

    if (url.pathname === '/api/auth/reset-password' && request.method === 'POST') {
      const rl = await enforceIpRateLimit(request, env, 'RESET_IP_LIMITER', 'reset');
      if (rl) return withCors(rl, corsOrigin);
      return withCors(await handleCompletePasswordReset(request, env), corsOrigin);
    }

    if (url.pathname.startsWith('/api/auth/google-otp/')) {
      if (request.method === 'POST') {
        const rl = await enforceIpRateLimit(request, env, 'AUTH_IP_LIMITER', 'gotp');
        if (rl) return withCors(rl, corsOrigin);
      }
      return withCors(await handleGoogleOtpRequest(request, env), corsOrigin);
    }

    if (url.pathname === '/api/auth/callback/google' && request.method === 'GET') {
      const t0 = Date.now();
      const auth = createAuth(env, url.origin);
      const authResp = await auth.handler(request);
      const oauthHandlerMs = Date.now() - t0;
      const t1 = Date.now();
      const finalResp = await interceptGoogleOAuthCallback(request, env, authResp);
      const otpInterceptMs = Date.now() - t1;
      console.log('[AuthTiming]', JSON.stringify({ event: 'worker_google_callback', oauthHandlerMs, otpInterceptMs, status: finalResp.status, totalMs: Date.now() - t0 }));
      return withCors(finalResp, corsOrigin);
    }

    if (url.pathname === '/api/auth/logout-all' && request.method === 'POST') {
      const rl = await enforceIpRateLimit(request, env, 'AUTH_IP_LIMITER', 'auth');
      if (rl) return withCors(rl, corsOrigin);
      const csrf = checkCsrf(request, env);
      if (!csrf.ok) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const sessionUser = await resolveSessionUser(request, env).catch(() => null);
      if (!sessionUser) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'UNAUTHENTICATED', message: 'Authentication required.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(sessionUser.id).run().catch(() => {});
      await env.DB.prepare(`DELETE FROM session WHERE userId = ?`).bind(sessionUser.id).run().catch(() => {});
      if (sessionUser.email) {
        await env.DB.prepare(`DELETE FROM session WHERE userId IN (SELECT id FROM user WHERE lower(email) = lower(?))`).bind(sessionUser.email).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email) = lower(?))`).bind(sessionUser.email).run().catch(() => {});
      }
      await env.DB.prepare(
        `INSERT INTO audit_log (id, actor_id, action, target, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(crypto.randomUUID(), sessionUser.id, 'auth.logout_all', sessionUser.id, '{}', new Date().toISOString()).run().catch(() => {});

      const isHttps = url.protocol === 'https:';
      const sec = isHttps ? '; Secure' : '';
      const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      headers.append('Set-Cookie', `ys_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${sec}`);
      headers.append('Set-Cookie', `better-auth.session_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${sec}`);
      headers.append('Set-Cookie', `__Secure-better-auth.session_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure`);
      return withCors(new Response(JSON.stringify({ ok: true }), { status: 200, headers }), corsOrigin);
    }

    if (url.pathname.startsWith('/api/auth/')) {
      if (request.method === 'POST') {
        const rl = await enforceIpRateLimit(request, env, 'AUTH_IP_LIMITER', 'auth');
        if (rl) return withCors(rl, corsOrigin);
      }
      if (request.method === 'POST' && (
        url.pathname === '/api/auth/login' ||
        url.pathname === '/api/auth/signup' ||
        url.pathname === '/api/auth/sign-in/email' ||
        url.pathname === '/api/auth/sign-up/email'
      )) {
        const authBody = await request.clone().json().catch(() => ({}));
        const tsErr = await verifyTurnstileRequest(request, env, authBody?.cfTurnstileToken);
        if (tsErr) return withCors(tsErr, corsOrigin);
      }
      if (url.pathname === '/api/auth/sign-up/email' && request.method === 'POST') {
        const cloned = request.clone();
        const suBody = await cloned.json().catch(() => ({}));
        if (suBody && typeof suBody.password === 'string' && suBody.password.length >= 8) {
          const pwnedCheck = await checkPasswordNotPwned(suBody.password);
          if (pwnedCheck.pwned) {
            return withCors(new Response(JSON.stringify({
              ok: false,
              code: 'PWNED_PASSWORD',
              message: 'This password has appeared in a known data breach. Please choose a stronger, unique password.'
            }), {
              status: 400,
              headers: { 'Content-Type': 'application/json; charset=utf-8' }
            }), corsOrigin);
          }
        }
      }
      const roleAuthResp = await handleRoleAuthRequest(request, env);
      if (roleAuthResp) {
        return withCors(roleAuthResp, corsOrigin);
      }
      const t0 = Date.now();
      const auth = createAuth(env, url.origin);
      const resp = await auth.handler(request);
      console.log('[AuthTiming]', JSON.stringify({ event: 'worker_auth_route', route: url.pathname, method: request.method, status: resp.status, durationMs: Date.now() - t0 }));
      return withCors(resp, corsOrigin);
    }

    if (url.pathname === '/api/announcements/active' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env).catch(() => null);
      const isAgent = sessionUser?.role === 'agent';
      const audiences = isAgent ? ['all', 'agents'] : ['all'];
      const placeholders = audiences.map(() => '?').join(',');
      const res = await env.DB.prepare(
        `SELECT id, title, message, target_audience, created_at
         FROM announcements
         WHERE active = 1 AND target_audience IN (${placeholders})
         ORDER BY created_at DESC LIMIT 5`
      ).bind(...audiences).all().catch(() => ({ results: [] }));
      return withCors(new Response(JSON.stringify({ ok: true, announcements: res?.results || [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/api/experts' && request.method === 'GET') {
      return withCors(await handlePublicExpertsList(env), corsOrigin);
    }

    const expViewMatch = url.pathname.match(/^\/api\/experts\/([^/]+)\/view$/);
    if (expViewMatch && request.method === 'POST') {
      const expertId = decodeURIComponent(expViewMatch[1]);
      const prof = await env.DB.prepare(`SELECT user_id, cities_json FROM agent_profiles WHERE id = ?`).bind(expertId).first().catch(() => null);
      if (prof) {
        let firstCity = '';
        try { const arr = JSON.parse(prof.cities_json || '[]'); firstCity = arr[0] || ''; } catch {}
        await env.DB.prepare(
          `INSERT INTO agent_profile_views (id, agent_user_id, expert_id, city, viewed_at) VALUES (?, ?, ?, ?, ?)`
        ).bind(crypto.randomUUID(), prof.user_id, expertId, firstCity, new Date().toISOString()).run().catch(() => {});
      }
      return withCors(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (
      url.pathname.startsWith('/api/experts/requests') ||
      url.pathname.startsWith('/api/experts/quotes') ||
      url.pathname.startsWith('/api/experts/bookings')
    ) {
      return withCors(await handleUserExpertsRequest(request, env), corsOrigin);
    }

    if (url.pathname === '/api/reports' && request.method === 'POST') {
      const check = await requireAuth(request, env);
      if (!check.ok) return withCors(check.response, corsOrigin);
      const csrf = checkCsrf(request, env);
      if (!csrf.ok) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const body = await request.json().catch(() => ({}));
      const targetType = body.targetType === 'post' ? 'post' : 'review';
      const targetId = String(body.targetId || '').trim();
      const authorUserId = String(body.authorUserId || '').trim();
      const reason = String(body.reason || '').trim();
      if (!targetId || !authorUserId || reason.length < 3) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'INVALID_INPUT', message: 'targetId, authorUserId, and reason are required.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const nowIso = new Date().toISOString();
      const existing = await env.DB.prepare(
        `SELECT id, report_count FROM content_reports WHERE target_type = ? AND target_id = ?`
      ).bind(targetType, targetId).first();
      if (existing) {
        await env.DB.prepare(
          `UPDATE content_reports SET report_count = report_count + 1, reason = ?, updated_at = ? WHERE id = ?`
        ).bind(reason, nowIso, existing.id).run();
        return withCors(new Response(JSON.stringify({ ok: true, id: existing.id, reportCount: Number(existing.report_count) + 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const repId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO content_reports
          (id, target_type, target_id, author_user_id, content_title, content_excerpt, reporter_user_id, reason, report_count, moderation_status, moderation_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'open', '', ?, ?)`
      ).bind(
        repId,
        targetType,
        targetId,
        authorUserId,
        String(body.contentTitle || '').slice(0, 120),
        String(body.contentExcerpt || '').slice(0, 300),
        check.user.id,
        reason,
        nowIso,
        nowIso
      ).run();
      return withCors(new Response(JSON.stringify({ ok: true, id: repId, reportCount: 1 }), {
        status: 201,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/api/notifications' && request.method === 'GET') {
      const check = await requireAuth(request, env);
      if (!check.ok) return withCors(check.response, corsOrigin);
      const res = await env.DB.prepare(
        `SELECT id, type, title, message, is_read, created_at
         FROM notifications WHERE user_id = ?
         ORDER BY created_at DESC LIMIT 20`
      ).bind(check.user.id).all().catch(() => ({ results: [] }));
      return withCors(new Response(JSON.stringify({ ok: true, notifications: res?.results || [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    const notifReadMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
    if (notifReadMatch && request.method === 'POST') {
      const check = await requireAuth(request, env);
      if (!check.ok) return withCors(check.response, corsOrigin);
      const csrf = checkCsrf(request, env);
      if (!csrf.ok) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const notifId = decodeURIComponent(notifReadMatch[1]);
      await env.DB.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`)
        .bind(notifId, check.user.id).run();
      return withCors(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/api/agent/reapply' && request.method === 'POST') {
      const check = await requireAuth(request, env);
      if (!check.ok) return withCors(check.response, corsOrigin);
      const csrf = checkCsrf(request, env);
      if (!csrf.ok) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      if (check.user.role !== 'agent') {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'FORBIDDEN', message: 'Only agent accounts can reapply.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      if (check.user.status !== 'rejected' && check.user.status !== 'pending') {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'INVALID_STATE', message: 'Only pending or rejected agent applications can submit KYC updates.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const body = await request.json().catch(() => ({}));
      const raw = body.agentDetails && typeof body.agentDetails === 'object' ? body.agentDetails : {};
      const phone = String(raw.phone || '').trim().slice(0, 20);
      const city = String(raw.city || '').trim().slice(0, 60);
      const category = String(raw.category || 'Guided Tours').trim().slice(0, 60);
      const aadhaarNumber = String(raw.aadhaarNumber || '').replace(/\s+/g, '');
      const drivingLicenseNo = String(raw.drivingLicenseNo || '').trim().slice(0, 40);
      const agencyLicenseNo = String(raw.agencyLicenseNo || '').trim().slice(0, 50);
      const upiId = String(raw.upiId || '').trim().slice(0, 80);

      if (!phone || !city || !/^\d{12}$/.test(aadhaarNumber) || drivingLicenseNo.length < 5 || agencyLicenseNo.length < 4 || !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9]{2,}$/.test(upiId)) {
        return withCors(new Response(JSON.stringify({
          ok: false,
          code: 'AGENT_KYC_REQUIRED',
          message: 'Phone, City, 12-digit Aadhaar, Driving License, Agency License, and Payout UPI ID are all required.',
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const details = { phone, city, category, aadhaarNumber, drivingLicenseNo, agencyLicenseNo, upiId, needsKycCompletion: false };
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE agent_applications
         SET status = 'pending', details_json = ?, review_reason = '', updated_at = ?
         WHERE user_id = ?`
      ).bind(JSON.stringify(details), nowIso, check.user.id).run();
      await env.DB.prepare(`UPDATE users SET status = 'pending', status_reason = '' WHERE id = ?`)
        .bind(check.user.id).run();
      await writeAuditLog(env, {
        actorId: check.user.id,
        action: 'agent.reapply',
        target: check.user.id,
        details: { city: details.city || '', category: details.category || '' }
      });
      return withCors(new Response(JSON.stringify({ ok: true, status: 'pending', message: 'Application resubmitted for admin review.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/api/agent/status' && request.method === 'GET') {
      const check = await requireRole(request, env, ['agent', 'admin']);
      if (!check.ok) return withCors(check.response, corsOrigin);
      return withCors(new Response(JSON.stringify({ ok: true, role: check.user.role }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname.startsWith('/api/agent/')) {
      return withCors(await handleAgentRequest(request, env), corsOrigin);
    }

    if (url.pathname === '/api/admin/status' && request.method === 'GET') {
      const check = await requireRole(request, env, 'admin');
      if (!check.ok) return withCors(check.response, corsOrigin);
      return withCors(new Response(JSON.stringify({ ok: true, role: check.user.role }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname.startsWith('/api/admin/')) {
      return withCors(await handleAdminRequest(request, env), corsOrigin);
    }

    const publicShareApiMatch = url.pathname.match(/^\/api\/public\/share\/([^/]+)$/);
    if (publicShareApiMatch && request.method === 'GET') {
      return withCors(await handlePublicShareRequest(request, env, decodeURIComponent(publicShareApiMatch[1]), true), corsOrigin);
    }

    const publicPostShareMatch = url.pathname.match(/^\/share\/post\/([^/]+)$/);
    if (publicPostShareMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      return await handlePublicPostShareRequest(request, env, decodeURIComponent(publicPostShareMatch[1]));
    }

    const publicSharePageMatch = url.pathname.match(/^\/share\/([^/]+)$/);
    if (publicSharePageMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      return await handlePublicShareRequest(request, env, decodeURIComponent(publicSharePageMatch[1]), false);
    }

    if (url.pathname === '/api/otp/send' || url.pathname === '/api/otp/verify') {
      if (request.method === 'POST') {
        const rl = await enforceIpRateLimit(request, env, 'AUTH_IP_LIMITER', 'otp');
        if (rl) return withCors(rl, corsOrigin);
      }
      const sessionUser = await resolveSessionUser(request, env).catch(() => null);
      return withCors(await handleOtpVerifyRoutes(request, env, sessionUser), corsOrigin);
    }

    if (url.pathname === '/api/auth/complete-otp-reset' && request.method === 'POST') {
      const csrf = checkCsrf(request, env);
      if (!csrf.ok) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const body = await request.json().catch(() => ({}));
      const rawToken = String(body.resetToken || '').trim();
      const newPassword = String(body.newPassword || '');
      if (!rawToken || newPassword.length < 8) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'INVALID_RESET_PAYLOAD', message: 'Valid verification token and 8+ character password required.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const tokenRow = await consumeOtpActionToken(env.DB, { purpose: 'password_reset', rawToken });
      if (!tokenRow) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'INVALID_OR_EXPIRED_TOKEN', message: 'Verification expired. Please request a new code.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const auth = createAuth(env, url.origin);
      const ctx = await auth.$context;
      const hashedPassword = await ctx.password.hash(newPassword);
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare(`UPDATE account SET password = ?, updatedAt = ? WHERE userId = ? AND providerId = 'credential'`).bind(hashedPassword, now, tokenRow.user_id),
        env.DB.prepare(`DELETE FROM session WHERE userId = ?`).bind(tokenRow.user_id),
        env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(tokenRow.user_id),
      ]);
      return withCors(new Response(JSON.stringify({ ok: true, message: 'Password updated. Please sign in with your new password.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname.startsWith('/api/reviews/')) {
      return withCors(await handleReviewsRequest(request, env), corsOrigin);
    }

    if (url.pathname.startsWith('/api/workspace/')) {
      if (request.method === 'POST' && url.pathname.endsWith('/ai-itinerary')) {
        const rl = await enforceIpRateLimit(request, env, 'AI_IP_LIMITER', 'ai');
        if (rl) return withCors(rl, corsOrigin);
      }
      const sessionUser = await resolveSessionUser(request, env);
      return withCors(await handleWorkspaceRequest(request, env, sessionUser), corsOrigin);
    }

    if (url.pathname === '/api/bookings/download' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'UNAUTHENTICATED', message: 'Sign in required.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const csrf = checkCsrf(request, env);
      if (!csrf.ok) {
        return withCors(new Response(JSON.stringify({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }), corsOrigin);
      }
      const body = await request.json().catch(() => ({}));
      const format = body.format === 'ics' ? 'ics' : 'pdf';
      const docType = body.docType === 'invoice' ? 'invoice' : 'ticket';
      const bk = body.booking && typeof body.booking === 'object' ? body.booking : {};
      const pnr = String(bk.pnr || 'YS-BOOKING').replace(/[^A-Za-z0-9_-]/g, '');
      const fl = (Array.isArray(bk.flights) && bk.flights[0]) || {};

      if (format === 'ics') {
        const dt = String(fl.date || '2026-12-10').replace(/-/g, '');
        const dep = `${String(fl.depTime || '09:00').replace(':', '')}00`;
        const ics = [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          `SUMMARY:Flight ${fl.flightNumber || ''} (${fl.from || ''} to ${fl.to || ''})`,
          `DTSTART:${dt}T${dep}`,
          `DESCRIPTION:YatraSathi PNR ${pnr}`,
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n');
        return withCors(streamBytesResponse(new TextEncoder().encode(ics), 'text/calendar; charset=utf-8', `${pnr}-${fl.from || 'DEP'}-${fl.to || 'ARR'}.ics`), corsOrigin);
      }

      const lines = docType === 'invoice'
        ? [
            { text: 'YatraSathi — Booking Tax Invoice', bold: true, size: 15 },
            { text: `Invoice / PNR: ${pnr}`, bold: true, size: 11 },
            { text: `Passenger / Account: ${sessionUser.name || sessionUser.email || 'Traveler'}`, size: 10 },
            { text: `Route: ${fl.from || 'Origin'} -> ${fl.to || 'Destination'} (${fl.flightNumber || 'Flight'})`, size: 10 },
            { text: `Departure: ${fl.date || 'Scheduled'} ${fl.depTime || ''}`, size: 10 },
            { text: `Total Paid: INR ${Number(bk.totalInr || bk.amount || 0).toLocaleString('en-IN')}`, bold: true, size: 11 },
            { text: `Status: ${bk.status || 'Confirmed'}`, size: 10 },
          ]
        : [
            { text: 'YatraSathi — E-Ticket & Boarding Summary', bold: true, size: 15 },
            { text: `PNR: ${pnr} | Status: ${bk.status || 'Confirmed'}`, bold: true, size: 11 },
            { text: `Flight: ${fl.flightNumber || 'YS'} | ${fl.from || ''} -> ${fl.to || ''}`, size: 11 },
            { text: `Date: ${fl.date || ''} | Departure: ${fl.depTime || ''} IST`, size: 10 },
            { text: `Passenger: ${sessionUser.name || sessionUser.email || 'Traveler'}`, size: 10 },
          ];
      const pdfBytes = buildSimplePdfBytes(lines);
      const fname = docType === 'invoice' ? `${pnr}-invoice.pdf` : `${pnr}-ticket.pdf`;
      return withCors(streamBytesResponse(pdfBytes, 'application/pdf', fname), corsOrigin);
    }

    const receiptMatch = url.pathname.match(/^\/api\/bookings\/([^/]+)\/receipt-email$/);
    if (receiptMatch) {
      const bookingId = decodeURIComponent(receiptMatch[1]);
      const sessionUser = await resolveSessionUser(request, env);

      if (request.method === 'GET') {
        return withCors(await handleGetBookingReceiptStatus(bookingId, sessionUser, env), corsOrigin);
      }
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        return withCors(await handleRetryBookingReceipt(bookingId, sessionUser, body, env, ctx), corsOrigin);
      }
    }

    if (url.pathname.startsWith('/api/')) {
      return withCors(new Response(JSON.stringify({ ok: false, code: 'NOT_FOUND' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }), corsOrigin);
    }

    if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
      const indexUrl = new URL('/index.html', url);
      return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    const resp = await handleWorkerFetch(request, env, ctx);
    return withSecurityHeaders(resp, request, env);
  },

  async queue(batch, env) {
    if (batch.queue === 'yatrasathi-email-dlq') {
      await processEmailDlqBatch(batch, env);
      return;
    }
    await processEmailQueueBatch(batch, env);
  },

  async scheduled(_event, env) {
    await runOutboxAndLeaseSweeper(env);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE quote_upi_bookings
       SET status = 'expired', updated_at = ?
       WHERE status = 'pending_payment' AND expires_at <= ?`
    ).bind(nowIso, nowIso).run().catch(() => {});
  }
};
