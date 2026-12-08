/**
 * YatraSathi — 3-Role Auth Backend (user, agent, admin)
 * - WebCrypto PBKDF2 (100k iterations, SHA-256, per-user salt)
 * - HttpOnly, SameSite=Lax session cookies (Secure when HTTPS)
 * - CSRF Origin + X-Yatra-CSRF header check on state-changing requests
 * - D1-backed login rate limiting, audit_log, and mock email verification/reset
 */

export const SESSION_COOKIE_NAME = 'ys_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILS = 5;
const TOKEN_TTL_MS = 60 * 60 * 1000;

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateSaltHex(len = 16) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function generateRandomToken(len = 32) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(value) {
  const data = new TextEncoder().encode(String(value || ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function checkPasswordNotPwned(password, deps = {}) {
  const pw = String(password || '');
  if (!pw) return { pwned: false, count: 0 };
  const fetchImpl = deps.fetch || fetch;
  try {
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(pw));
    const fullHex = bytesToHex(new Uint8Array(digest)).toUpperCase();
    const prefix = fullHex.slice(0, 5);
    const suffix = fullHex.slice(5);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
    try {
      const resp = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
        headers: { 'Add-Padding': 'true' },
        signal: controller ? controller.signal : undefined,
      });
      if (!resp.ok) return { pwned: false, count: 0, skipped: true };
      const text = await resp.text();
      for (const line of text.split(/\r?\n/)) {
        const [hashSuffix, rawCount] = line.split(':');
        if (hashSuffix && hashSuffix.trim().toUpperCase() === suffix) {
          const count = parseInt(String(rawCount || '0').trim(), 10) || 0;
          if (count > 0) return { pwned: true, count };
        }
      }
      return { pwned: false, count: 0 };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return { pwned: false, count: 0, skipped: true };
  }
}

export async function hashPasswordPBKDF2(password, saltHex) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function validatePasswordStrength(password) {
  const p = String(password || '');
  if (p.length < 8) return 'Password must be at least 8 characters.';
  if (!/[A-Z]/.test(p)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(p)) return 'Password must include at least one lowercase letter.';
  if (!/\d/.test(p)) return 'Password must include at least one number.';
  return '';
}

function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

function parseCookies(cookieHeader) {
  const map = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    map[k] = decodeURIComponent(v);
  }
  return map;
}

function buildSessionCookie(request, token, maxAgeSeconds) {
  const url = new URL(request.url);
  const isHttps = url.protocol === 'https:';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function checkCsrf(request, env) {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }
  const reqUrl = new URL(request.url);
  const isDevHost = reqUrl.hostname === '127.0.0.1' || reqUrl.hostname === 'localhost';
  const prodOrigin = env?.APP_BASE_URL ? new URL(env.APP_BASE_URL).origin : '';
  const allowedOrigin = isDevHost ? reqUrl.origin : prodOrigin;

  const origin = request.headers.get('Origin') || '';
  if (!origin || origin !== allowedOrigin) {
    return { ok: false, reason: 'CSRF Origin mismatch.' };
  }
  const csrfHeader = request.headers.get('X-Yatra-CSRF') || '';
  if (csrfHeader !== '1') {
    return { ok: false, reason: 'Missing X-Yatra-CSRF header.' };
  }
  return { ok: true };
}

export async function writeAuditLog(env, { actorId = null, action, target = null, details = {} }) {
  try {
    await env.DB.prepare(
      `INSERT INTO audit_log (id, actor_id, action, target, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(
        crypto.randomUUID(),
        actorId,
        action,
        target,
        JSON.stringify(details || {}),
        new Date().toISOString()
      )
      .run();
  } catch (err) {
    console.error('[AuditLog] write failed:', err?.message || err);
  }
}

export async function resolveRoleAuthSession(request, env) {
  if (!env?.DB) return null;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = await sha256Hex(rawToken);
  const nowMs = Date.now();
  const row = await env.DB.prepare(
    `SELECT s.id AS session_id, s.expires_at,
            u.id, u.email, u.name, u.role, u.status, u.email_verified, u.force_password_change
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  )
    .bind(tokenHash, nowMs)
    .first();

  if (!row) return null;
  return {
    sessionId: row.session_id,
    tokenHash,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      status: row.status,
      emailVerified: Boolean(row.email_verified),
      forcePasswordChange: Boolean(row.force_password_change),
    },
  };
}

export async function requireAuth(request, env) {
  const resolved = await resolveRoleAuthSession(request, env);
  if (!resolved) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, code: 'UNAUTHENTICATED', message: 'Authentication required.' }, 401),
    };
  }
  return { ok: true, user: resolved.user, session: resolved };
}

export async function requireRole(request, env, allowedRoles) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) return auth;
  const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  if (!roles.includes(auth.user.role)) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, code: 'FORBIDDEN', message: 'Insufficient role permissions.' }, 403),
    };
  }
  if (auth.user.role === 'agent' && auth.user.status !== 'active') {
    return {
      ok: false,
      response: jsonResponse({ ok: false, code: 'AGENT_PENDING', message: 'Agent verification pending.' }, 403),
    };
  }
  return auth;
}

export async function createSessionForUser(request, env, userId) {
  const rawToken = generateRandomToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const nowMs = Date.now();
  const expiresAt = nowMs + SESSION_TTL_MS;
  await env.DB.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(crypto.randomUUID(), tokenHash, userId, expiresAt, new Date(nowMs).toISOString())
    .run();
  return buildSessionCookie(request, rawToken, Math.floor(SESSION_TTL_MS / 1000));
}

async function createAuthToken(env, userId, purpose) {
  const raw = generateRandomToken(24);
  const hash = await sha256Hex(raw);
  const nowMs = Date.now();
  await env.DB.prepare(
    `INSERT INTO auth_tokens (id, user_id, token_hash, purpose, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(crypto.randomUUID(), userId, hash, purpose, nowMs + TOKEN_TTL_MS, new Date(nowMs).toISOString())
    .run();
  return raw;
}

function getClientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '127.0.0.1';
}

export async function handleRoleAuthRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const csrf = checkCsrf(request, env);
  if (!csrf.ok) {
    return jsonResponse({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
  }

  // POST /api/auth/google-intent
  if (path === '/api/auth/google-intent' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const role = String(body.role || 'user').trim().toLowerCase();
    if (role === 'agent') {
      return jsonResponse({ ok: false, code: 'AGENT_PORTAL_LOCKED', message: 'Agent sign-in and portal are currently locked.' }, 403);
    }
    const isHttps = new URL(request.url).protocol === 'https:';
    const intentVal = (role === 'agent' || role === 'admin') ? role : '';
    const maxAge = intentVal ? 300 : 0;
    const parts = [
      `ys_google_intent=${intentVal}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${maxAge}`,
    ];
    if (isHttps) parts.push('Secure');
    return jsonResponse({ ok: true, role: role === 'agent' ? 'agent' : 'user' }, 200, { 'Set-Cookie': parts.join('; ') });
  }

  // POST /api/auth/signup
  if (path === '/api/auth/signup' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    const requestedRole = String(body.role || 'user').trim().toLowerCase();

    if (requestedRole === 'admin') {
      return jsonResponse({ ok: false, code: 'FORBIDDEN_ROLE', message: 'Admin signup is disabled.' }, 403);
    }
    if (requestedRole !== 'user' && requestedRole !== 'agent') {
      return jsonResponse({ ok: false, code: 'INVALID_ROLE', message: 'Role must be user or agent.' }, 400);
    }
    let sanitizedAgentDetails = null;
    if (requestedRole === 'agent') {
      return jsonResponse({ ok: false, code: 'AGENT_PORTAL_LOCKED', message: 'Agent sign-up and portal are currently locked.' }, 403);
    }
    if (requestedRole === 'agent') {
      const settingRow = await env.DB.prepare(`SELECT value_json FROM platform_settings WHERE key = 'agent_signups_enabled'`).first().catch(() => null);
      if (settingRow && settingRow.value_json === 'false') {
        return jsonResponse({ ok: false, code: 'AGENT_SIGNUPS_DISABLED', message: 'New agent signups are currently paused by the administrator.' }, 403);
      }
      const ad = (body.agentDetails && typeof body.agentDetails === 'object') ? body.agentDetails : {};
      const phone = String(ad.phone || '').trim();
      const city = String(ad.city || '').trim();
      const category = String(ad.category || 'Guided Tours').trim();
      const aadhaarDigits = String(ad.aadhaarNumber || ad.aadhaar || '').replace(/\D/g, '');
      const drivingLicenseNo = String(ad.drivingLicenseNo || '').trim();
      const agencyLicenseNo = String(ad.agencyLicenseNo || ad.licenceNo || '').trim();
      const upiId = String(ad.upiId || '').trim();
      if (!phone || !city || !/^\d{12}$/.test(aadhaarDigits) || drivingLicenseNo.length < 5 || agencyLicenseNo.length < 4 || !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9]{2,}$/.test(upiId)) {
        return jsonResponse({
          ok: false,
          code: 'AGENT_DOCS_REQUIRED',
          message: 'Compulsory Agent fields required: Phone, City, 12-digit Aadhaar, Driving License, Agency License, and Payout UPI ID.'
        }, 400);
      }
      sanitizedAgentDetails = {
        phone,
        city,
        category,
        aadhaarMasked: `XXXX-XXXX-${aadhaarDigits.slice(-4)}`,
        drivingLicenseNo,
        agencyLicenseNo,
        licenceNo: agencyLicenseNo,
        upiId,
        idType: 'Aadhaar + DL + Agency License'
      };
    }
    if (!validateEmail(email) || !name) {
      return jsonResponse({ ok: false, code: 'INVALID_INPUT', message: 'Valid name and email are required.' }, 400);
    }
    const pwErr = validatePasswordStrength(password);
    if (pwErr) {
      return jsonResponse({ ok: false, code: 'WEAK_PASSWORD', message: pwErr }, 400);
    }
    const pwnedCheck = await checkPasswordNotPwned(password);
    if (pwnedCheck.pwned) {
      return jsonResponse({
        ok: false,
        code: 'PWNED_PASSWORD',
        message: 'This password has appeared in a known data breach. Please choose a stronger, unique password.'
      }, 400);
    }

    const existing = await env.DB.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first();
    if (existing) {
      return jsonResponse({ ok: false, code: 'EMAIL_EXISTS', message: 'Unable to create account with these details.' }, 409);
    }

    const userId = crypto.randomUUID();
    const salt = generateSaltHex(16);
    const passwordHash = await hashPasswordPBKDF2(password, salt);
    const status = requestedRole === 'agent' ? 'pending' : 'active';
    const nowIso = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO users (id, email, name, password_hash, salt, role, status, email_verified, force_password_change, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
    )
      .bind(userId, email, name, passwordHash, salt, requestedRole, status, nowIso)
      .run();

    if (requestedRole === 'agent') {
      return jsonResponse({ ok: false, code: 'AGENT_PORTAL_LOCKED', message: 'Agent sign-up and portal are currently locked.' }, 403);
    }
    if (requestedRole === 'agent') {
      await env.DB.prepare(
        `INSERT INTO agent_applications (id, user_id, status, details_json, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, ?, ?)`
      )
        .bind(crypto.randomUUID(), userId, JSON.stringify(sanitizedAgentDetails || {}), nowIso, nowIso)
        .run();
    }

    const verifyToken = await createAuthToken(env, userId, 'verify_email');
    const verifyUrl = `${url.origin}/api/auth/verify-email?token=${encodeURIComponent(verifyToken)}`;
    // TODO: Plug in real transactional email provider (Cloudflare Email / Gmail)
    console.log('[MockEmail] Verification link for', email, '->', verifyUrl);

    await writeAuditLog(env, { actorId: userId, action: 'auth.signup', target: userId, details: { role: requestedRole, status } });

    const setCookie = await createSessionForUser(request, env, userId);
    return jsonResponse(
      {
        ok: true,
        user: { id: userId, email, name, role: requestedRole, status, emailVerified: false, forcePasswordChange: false },
        mockVerifyUrl: url.hostname === '127.0.0.1' ? verifyUrl : undefined,
      },
      201,
      { 'Set-Cookie': setCookie }
    );
  }

  // POST /api/auth/login
  if (path === '/api/auth/login' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const loginAs = String(body.loginAs || '').trim().toLowerCase();
    const ip = getClientIp(request);
    const nowMs = Date.now();

    if (!email || !password) {
      return jsonResponse({ ok: false, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' }, 401);
    }

    const failRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM login_attempts
       WHERE email = ? AND ip = ? AND success = 0 AND created_at > ?`
    )
      .bind(email, ip, nowMs - RATE_LIMIT_WINDOW_MS)
      .first();

    if ((failRow?.cnt || 0) >= RATE_LIMIT_MAX_FAILS) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', message: 'Too many login attempts. Please try again later.' }, 429);
    }

    const user = await env.DB.prepare(
      `SELECT id, email, name, password_hash, salt, role, status, email_verified, force_password_change
       FROM users WHERE email = ?`
    )
      .bind(email)
      .first();

    const computed = user ? await hashPasswordPBKDF2(password, user.salt) : '';
    const valid = Boolean(user && timingSafeEqualHex(computed, user.password_hash));

    await env.DB.prepare(
      `INSERT INTO login_attempts (id, email, ip, success, created_at) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(crypto.randomUUID(), email, ip, valid ? 1 : 0, nowMs)
      .run();

    if (!valid) {
      await writeAuditLog(env, { actorId: user?.id || null, action: 'auth.login_failed', target: email });
      return jsonResponse({ ok: false, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' }, 401);
    }

    if (loginAs === 'agent' || user.role === 'agent') {
      return jsonResponse({ ok: false, code: 'AGENT_PORTAL_LOCKED', message: 'Agent sign-in and portal are currently locked.' }, 403);
    }
    if (loginAs && loginAs !== user.role) {
      const label = loginAs === 'agent' ? 'an Agent' : loginAs === 'admin' ? 'an Admin' : 'a User';
      return jsonResponse({ ok: false, code: 'ROLE_MISMATCH', message: `This account isn't registered as ${label}.` }, 403);
    }

    await writeAuditLog(env, { actorId: user.id, action: 'auth.login', target: user.id, details: { role: user.role } });
    const setCookie = await createSessionForUser(request, env, user.id);

    return jsonResponse(
      {
        ok: true,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          status: user.status,
          emailVerified: Boolean(user.email_verified),
          forcePasswordChange: Boolean(user.force_password_change),
        },
      },
      200,
      { 'Set-Cookie': setCookie }
    );
  }

  // POST /api/auth/logout
  if (path === '/api/auth/logout' && method === 'POST') {
    const resolved = await resolveRoleAuthSession(request, env);
    if (resolved) {
      await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(resolved.tokenHash).run();
      await writeAuditLog(env, { actorId: resolved.user.id, action: 'auth.logout', target: resolved.user.id });
    }
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildSessionCookie(request, '', 0) });
  }

  // POST /api/auth/logout-all
  if (path === '/api/auth/logout-all' && method === 'POST') {
    const auth = await requireAuth(request, env);
    if (!auth.ok) return auth.response;
    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(auth.user.id).run();
    if (auth.user.email) {
      await env.DB.prepare(`DELETE FROM session WHERE userId IN (SELECT id FROM user WHERE lower(email) = lower(?))`).bind(auth.user.email).run().catch(() => {});
    }
    await writeAuditLog(env, { actorId: auth.user.id, action: 'auth.logout_all', target: auth.user.id });
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildSessionCookie(request, '', 0) });
  }

  // GET /api/auth/me
  if (path === '/api/auth/me' && method === 'GET') {
    const auth = await requireAuth(request, env);
    if (!auth.ok) return auth.response;
    return jsonResponse({ ok: true, user: auth.user });
  }

  // POST /api/auth/change-password
  if (path === '/api/auth/change-password' && method === 'POST') {
    const auth = await requireAuth(request, env);
    if (!auth.ok) return auth.response;
    const body = await request.json().catch(() => ({}));
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    const row = await env.DB.prepare(`SELECT password_hash, salt FROM users WHERE id = ?`).bind(auth.user.id).first();
    const curHash = row ? await hashPasswordPBKDF2(currentPassword, row.salt) : '';
    if (!row || !timingSafeEqualHex(curHash, row.password_hash)) {
      return jsonResponse({ ok: false, code: 'INVALID_PASSWORD', message: 'Current password is incorrect.' }, 400);
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) return jsonResponse({ ok: false, code: 'WEAK_PASSWORD', message: pwErr }, 400);
    const pwnedCheck = await checkPasswordNotPwned(newPassword);
    if (pwnedCheck.pwned) {
      return jsonResponse({
        ok: false,
        code: 'PWNED_PASSWORD',
        message: 'This password has appeared in a known data breach. Please choose a stronger, unique password.'
      }, 400);
    }

    const newSalt = generateSaltHex(16);
    const newHash = await hashPasswordPBKDF2(newPassword, newSalt);
    await env.DB.prepare(
      `UPDATE users SET password_hash = ?, salt = ?, force_password_change = 0 WHERE id = ?`
    )
      .bind(newHash, newSalt, auth.user.id)
      .run();
    await writeAuditLog(env, { actorId: auth.user.id, action: 'auth.change_password', target: auth.user.id });
    return jsonResponse({ ok: true });
  }

  // GET/POST /api/auth/verify-email
  if (path === '/api/auth/verify-email' && (method === 'GET' || method === 'POST')) {
    let rawToken = url.searchParams.get('token') || '';
    if (!rawToken && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      rawToken = String(body.token || '');
    }
    if (!rawToken) return jsonResponse({ ok: false, code: 'INVALID_TOKEN', message: 'Verification token required.' }, 400);

    const tokenHash = await sha256Hex(rawToken);
    const nowMs = Date.now();
    const tok = await env.DB.prepare(
      `SELECT id, user_id FROM auth_tokens
       WHERE token_hash = ? AND purpose = 'verify_email' AND used_at IS NULL AND expires_at > ?`
    )
      .bind(tokenHash, nowMs)
      .first();

    if (!tok) return jsonResponse({ ok: false, code: 'INVALID_TOKEN', message: 'Verification link is invalid or expired.' }, 400);

    await env.DB.prepare(`UPDATE auth_tokens SET used_at = ? WHERE id = ?`).bind(nowMs, tok.id).run();
    await env.DB.prepare(`UPDATE users SET email_verified = 1 WHERE id = ?`).bind(tok.user_id).run();
    await writeAuditLog(env, { actorId: tok.user_id, action: 'auth.verify_email', target: tok.user_id });
    return jsonResponse({ ok: true, message: 'Email verified.' });
  }

  // POST /api/auth/request-reset
  if (path === '/api/auth/request-reset' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const user = email ? await env.DB.prepare(`SELECT id, email FROM users WHERE email = ?`).bind(email).first() : null;
    if (user) {
      const tok = await createAuthToken(env, user.id, 'reset_password');
      const resetUrl = `${url.origin}/index.html?resetToken=${encodeURIComponent(tok)}`;
      // TODO: Plug in real transactional email provider
      console.log('[MockEmail] Password reset link for', user.email, '->', resetUrl);
      await writeAuditLog(env, { actorId: user.id, action: 'auth.request_reset', target: user.id });
    }
    return jsonResponse({ ok: true, message: 'If an account exists for that email, a reset link has been logged.' });
  }

  // POST /api/auth/reset
  if (path === '/api/auth/reset' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const rawToken = String(body.token || '');
    const newPassword = String(body.newPassword || '');
    const pwErr = validatePasswordStrength(newPassword);
    if (!rawToken || pwErr) {
      return jsonResponse({ ok: false, code: 'INVALID_RESET', message: pwErr || 'Valid reset token required.' }, 400);
    }

    const tokenHash = await sha256Hex(rawToken);
    const nowMs = Date.now();
    const tok = await env.DB.prepare(
      `SELECT id, user_id FROM auth_tokens
       WHERE token_hash = ? AND purpose = 'reset_password' AND used_at IS NULL AND expires_at > ?`
    )
      .bind(tokenHash, nowMs)
      .first();

    if (!tok) return jsonResponse({ ok: false, code: 'INVALID_TOKEN', message: 'Reset link is invalid or expired.' }, 400);

    const newSalt = generateSaltHex(16);
    const newHash = await hashPasswordPBKDF2(newPassword, newSalt);
    await env.DB.prepare(`UPDATE auth_tokens SET used_at = ? WHERE id = ?`).bind(nowMs, tok.id).run();
    await env.DB.prepare(`UPDATE users SET password_hash = ?, salt = ?, force_password_change = 0 WHERE id = ?`)
      .bind(newHash, newSalt, tok.user_id)
      .run();
    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(tok.user_id).run();
    await writeAuditLog(env, { actorId: tok.user_id, action: 'auth.reset_password', target: tok.user_id });
    return jsonResponse({ ok: true });
  }

  return null;
}
