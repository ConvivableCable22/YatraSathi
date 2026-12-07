/**
 * YatraSathi — Reusable Server-Side OTP Verification Service
 *
 * Security invariants:
 * - CSPRNG via crypto.getRandomValues with rejection sampling (no modulo bias).
 * - Stored only as HMAC-SHA-256(OTP_PEPPER, userId + purpose + salt + code).
 * - Constant-time MAC verification.
 * - 5-min TTL, max 5 wrong attempts per code, atomic single-use consumption.
 * - 25s resend gap, max 5 sends/hour per (user, purpose), per-IP limit, 15-min lockout after 3 locked codes/hour.
 * - Mock delivery: dev_code + console log ONLY when ENVIRONMENT === 'development'.
 */

import { maskEmail, sha256Hex, sendTransactionalEmailDirect } from './email/dispatcher.mjs';
import { checkCsrf, generateSaltHex, writeAuditLog } from './role-auth.mjs';

const VALID_PURPOSES = new Set(['signup_verify', 'password_reset', 'agent_contact', 'delete_account']);
const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_GAP_MS = 25 * 1000;
const MAX_SENDS_PER_HOUR = 5;
const MAX_IP_SENDS_PER_HOUR = 20;
const MAX_ATTEMPTS_PER_CODE = 5;
const LOCKED_CODES_THRESHOLD = 3;
const GLOBAL_LOCKOUT_MS = 15 * 60 * 1000;
const ACTION_TOKEN_TTL_MS = 5 * 60 * 1000;

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function isDevelopmentEnv(env) {
  return String(env?.ENVIRONMENT || '').toLowerCase() === 'development';
}

function getOtpLength(env) {
  return Number(env?.OTP_LENGTH) === 4 ? 4 : 6;
}

function getOtpPepper(env) {
  const pepper = String(env?.OTP_PEPPER || '').trim();
  if (pepper) return pepper;
  if (isDevelopmentEnv(env)) return 'dev-only-fallback-otp-pepper-do-not-use-in-prod';
  throw new Error('OTP_PEPPER is required in non-development environments.');
}

export function generateOtpCode(length = 6) {
  const digits = length === 4 ? 4 : 6;
  const maxVal = 10 ** digits;
  const limit = Math.floor(0x100000000 / maxVal) * maxVal;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return String(buf[0] % maxVal).padStart(digits, '0');
    }
  }
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqualHex(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length || sa.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

async function getClientIpHash(request) {
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || '127.0.0.1';
  return await sha256Hex(`otp-ip:${ip}`);
}

function maskContact(value) {
  const s = String(value || '').trim();
  if (!s) return '***';
  if (s.includes('@')) return maskEmail(s);
  if (s.length <= 4) return '***';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

async function ensureOtpTables(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS otp_codes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        purpose TEXT NOT NULL,
        code_mac TEXT NOT NULL,
        salt TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        locked_at INTEGER DEFAULT NULL,
        consumed_at INTEGER DEFAULT NULL,
        created_at INTEGER NOT NULL,
        ip_hash TEXT NOT NULL
      )`
    )
    .run()
    .catch(() => {});
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS otp_action_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        session_id TEXT DEFAULT NULL,
        purpose TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        used_at INTEGER DEFAULT NULL,
        created_at INTEGER NOT NULL
      )`
    )
    .run()
    .catch(() => {});
}

async function resolveUserByEmail(db, email) {
  const norm = String(email || '').trim().toLowerCase();
  if (!norm) return null;
  const bu = await db.prepare(`SELECT id, email, name FROM user WHERE lower(email) = ?`).bind(norm).first().catch(() => null);
  if (bu) return bu;
  const ru = await db.prepare(`SELECT id, email, name FROM users WHERE lower(email) = ?`).bind(norm).first().catch(() => null);
  return ru || null;
}

async function issueActionToken(db, userId, sessionId, purpose, nowMs) {
  const rawToken = `${generateSaltHex(24)}`;
  const tokenHash = await sha256Hex(rawToken);
  await db
    .prepare(
      `INSERT INTO otp_action_tokens (id, user_id, session_id, purpose, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
    )
    .bind(crypto.randomUUID(), userId, sessionId || null, purpose, tokenHash, nowMs + ACTION_TOKEN_TTL_MS, nowMs)
    .run();
  return rawToken;
}

export async function consumeOtpActionToken(db, { userId = null, sessionId = null, purpose, rawToken, nowMs = Date.now() }) {
  if (!rawToken) return null;
  await ensureOtpTables(db);
  const tokenHash = await sha256Hex(String(rawToken).trim());
  const row = await db
    .prepare(`SELECT * FROM otp_action_tokens WHERE token_hash = ? AND purpose = ?`)
    .bind(tokenHash, purpose)
    .first();
  if (!row || row.used_at !== null || row.expires_at <= nowMs) return null;
  if (userId && row.user_id !== userId) return null;
  if (purpose === 'delete_account' && sessionId && row.session_id && row.session_id !== sessionId) return null;

  const upd = await db
    .prepare(`UPDATE otp_action_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?`)
    .bind(nowMs, row.id, nowMs)
    .run();
  if (!upd.meta?.changes) return null;
  return row;
}

export async function handleOtpVerifyRoutes(request, env, sessionUser) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const db = env.DB;

  if (method !== 'POST') {
    return jsonResp({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
  }

  const csrf = checkCsrf(request, env);
  if (!csrf.ok) {
    return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
  }

  await ensureOtpTables(db);
  const body = await request.json().catch(() => ({}));
  const purpose = String(body.purpose || '').trim();
  if (!VALID_PURPOSES.has(purpose)) {
    return jsonResp({ ok: false, code: 'INVALID_PURPOSE', message: 'Invalid verification purpose.' }, 400);
  }

  const otpLength = getOtpLength(env);
  const isDev = isDevelopmentEnv(env);
  const nowMs = Date.now();
  const ipHash = await getClientIpHash(request);

  // Resolve target user & destination
  let targetUser = null;
  let maskedDestination = '***';
  if (purpose === 'password_reset') {
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return jsonResp({ ok: false, code: 'INVALID_EMAIL', message: 'Please enter a valid email address.' }, 400);
    }
    maskedDestination = maskContact(email);
    targetUser = await resolveUserByEmail(db, email);
  } else {
    if (!sessionUser || !sessionUser.id) {
      return jsonResp({ ok: false, code: 'UNAUTHENTICATED', message: 'Authentication required.' }, 401);
    }
    targetUser = sessionUser;
    maskedDestination = maskContact(body.contact || sessionUser.email || '');
  }

  // --- POST /api/otp/send ---
  if (path === '/api/otp/send') {
    // Per-IP hourly limit
    const hourAgo = nowMs - 60 * 60 * 1000;
    const ipRow = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM otp_codes WHERE ip_hash = ? AND created_at > ?`)
      .bind(ipHash, hourAgo)
      .first();
    if (Number(ipRow?.cnt || 0) >= MAX_IP_SENDS_PER_HOUR) {
      await writeAuditLog(env, { actorId: targetUser?.id || 'anonymous', action: 'otp.rate_limited', target: purpose, details: { scope: 'ip', outcome: 'rate_limited' } });
      return jsonResp({ ok: false, code: 'RATE_LIMITED', retry_after_seconds: 60, message: 'Too many verification requests. Please wait before trying again.' }, 429);
    }

    // For password_reset when account doesn't exist: anti-enumeration generic success
    if (purpose === 'password_reset' && !targetUser) {
      return jsonResp({
        ok: true,
        message: "If that account exists, we've sent a code.",
        maskedDestination,
        otpLength,
        retry_after_seconds: 25,
      });
    }

    const userId = targetUser.id;

    // Global per-account 15-min lockout after 3 locked codes in an hour
    const lockedRow = await db
      .prepare(`SELECT COUNT(*) AS cnt, MAX(locked_at) AS last_locked FROM otp_codes WHERE user_id = ? AND locked_at IS NOT NULL AND locked_at > ?`)
      .bind(userId, hourAgo)
      .first();
    if (Number(lockedRow?.cnt || 0) >= LOCKED_CODES_THRESHOLD) {
      const unlockAt = Number(lockedRow.last_locked || nowMs) + GLOBAL_LOCKOUT_MS;
      if (nowMs < unlockAt) {
        const retrySec = Math.max(1, Math.ceil((unlockAt - nowMs) / 1000));
        await writeAuditLog(env, { actorId: userId, action: 'otp.rate_limited', target: purpose, details: { scope: 'global_lockout', outcome: 'locked' } });
        return jsonResp({
          ok: false,
          code: 'ACCOUNT_LOCKED',
          retry_after_seconds: retrySec,
          message: `Too many failed attempts. Try again in ${Math.ceil(retrySec / 60)} minute(s).`,
        }, 429);
      }
    }

    // 25s minimum gap between sends per (user, purpose)
    const latestSend = await db
      .prepare(`SELECT created_at FROM otp_codes WHERE user_id = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`)
      .bind(userId, purpose)
      .first();
    if (latestSend && nowMs - Number(latestSend.created_at) < RESEND_GAP_MS) {
      const retrySec = Math.max(1, Math.ceil((RESEND_GAP_MS - (nowMs - Number(latestSend.created_at))) / 1000));
      await writeAuditLog(env, { actorId: userId, action: 'otp.rate_limited', target: purpose, details: { scope: 'cooldown', outcome: 'rate_limited' } });
      return jsonResp({
        ok: false,
        code: 'COOLDOWN',
        retry_after_seconds: retrySec,
        message: `Please wait ${retrySec}s before requesting a new code.`,
      }, 429);
    }

    // Max 5 sends per hour per (user, purpose)
    const hourSends = await db
      .prepare(`SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest FROM otp_codes WHERE user_id = ? AND purpose = ? AND created_at > ?`)
      .bind(userId, purpose, hourAgo)
      .first();
    if (Number(hourSends?.cnt || 0) >= MAX_SENDS_PER_HOUR) {
      const retrySec = Math.max(60, Math.ceil((Number(hourSends.oldest || nowMs) + 60 * 60 * 1000 - nowMs) / 1000));
      await writeAuditLog(env, { actorId: userId, action: 'otp.rate_limited', target: purpose, details: { scope: 'hourly_cap', outcome: 'rate_limited' } });
      return jsonResp({
        ok: false,
        code: 'HOURLY_LIMIT',
        hourlyLimitReached: true,
        retry_after_seconds: retrySec,
        message: `Hourly limit reached (5 codes/hour). Try again in ${Math.ceil(retrySec / 60)} minute(s).`,
      }, 429);
    }

    // Invalidate any prior active code for (user, purpose)
    await db
      .prepare(`UPDATE otp_codes SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL`)
      .bind(nowMs, userId, purpose)
      .run();

    const code = generateOtpCode(otpLength);
    const salt = generateSaltHex(16);
    const pepper = getOtpPepper(env);
    const codeMac = await hmacSha256Hex(pepper, `${userId}|${purpose}|${salt}|${code}`);
    const otpId = crypto.randomUUID();

    await db
      .prepare(
        `INSERT INTO otp_codes (id, user_id, purpose, code_mac, salt, expires_at, attempts, max_attempts, locked_at, consumed_at, created_at, ip_hash)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?)`
      )
      .bind(otpId, userId, purpose, codeMac, salt, nowMs + OTP_TTL_MS, MAX_ATTEMPTS_PER_CODE, nowMs, ipHash)
      .run();

    // Send OTP via configured transactional email provider (Cloudflare Email / Gmail OAuth)
    const recipientEmail = String(targetUser.email || '').trim();
    const isSyntheticTestEmail = /@example\.(com|test|org)$/i.test(recipientEmail);
    let emailDelivered = false;
    if (recipientEmail && recipientEmail.includes('@') && !isSyntheticTestEmail) {
      const purposeLabels = {
        signup_verify: 'Email Verification',
        password_reset: 'Password Reset',
        agent_contact: 'Agent Contact Verification',
        delete_account: 'Account Deletion Confirmation',
      };
      const label = purposeLabels[purpose] || 'Verification';
      const subject = `Your YatraSathi ${label} Code`;
      const text = `Your YatraSathi ${label} code is ${code}. It expires in 5 minutes. Do not share this code with anyone.`;
      const html = `
        <div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#f7f4ec;border-radius:16px;color:#102a20;">
          <h2 style="margin:0 0 8px;color:#0d684c;">YatraSathi ${label}</h2>
          <p style="margin:0 0 16px;font-size:15px;">Enter this ${otpLength}-digit code to continue:</p>
          <div style="font-size:28px;font-weight:800;letter-spacing:6px;background:#ffffff;border:1.5px solid #0d684c;border-radius:12px;padding:14px 18px;text-align:center;color:#102a20;">${code}</div>
          <p style="margin:14px 0 0;font-size:13px;color:#52675d;">This code expires in 5 minutes and can only be used once.</p>
        </div>`;
      try {
        await sendTransactionalEmailDirect({ to: recipientEmail, subject, text, html }, env);
        emailDelivered = true;
      } catch (mailErr) {
        console.warn('[OTP-EMAIL-WARN]', mailErr?.code || mailErr?.message || 'EMAIL_SEND_FAILED');
        if (!isDev) {
          await db.prepare(`UPDATE otp_codes SET consumed_at = ? WHERE id = ?`).bind(nowMs, otpId).run();
          return jsonResp({ ok: false, code: 'EMAIL_DELIVERY_FAILED', message: 'Could not send verification email. Please try again.' }, 503);
        }
      }
    }

    if (isDev) {
      console.log(`[DEV-OTP] purpose=${purpose} user=${userId} code=${code} emailDelivered=${emailDelivered}`);
    }

    await writeAuditLog(env, {
      actorId: userId,
      action: 'otp.sent',
      target: purpose,
      details: { outcome: 'sent', otpLength },
    });

    const respBody = {
      ok: true,
      message: purpose === 'password_reset' ? "If that account exists, we've sent a code." : 'Verification code sent.',
      maskedDestination,
      otpLength,
      retry_after_seconds: 25,
    };
    if (isDev) {
      respBody.dev_code = code;
    }
    return jsonResp(respBody, 200);
  }

  // --- POST /api/otp/verify ---
  if (path === '/api/otp/verify') {
    const rawCode = String(body.code || '').replace(/\D/g, '');
    if (rawCode.length !== otpLength) {
      return jsonResp({ ok: false, code: 'INVALID_FORMAT', message: `Enter the ${otpLength}-digit verification code.` }, 400);
    }

    if (!targetUser) {
      return jsonResp({ ok: false, code: 'INVALID_CODE', message: "That code isn't right." }, 400);
    }

    const userId = targetUser.id;
    const active = await db
      .prepare(
        `SELECT * FROM otp_codes
         WHERE user_id = ? AND purpose = ?
         ORDER BY created_at DESC
         LIMIT 1`
      )
      .bind(userId, purpose)
      .first();

    if (!active) {
      return jsonResp({ ok: false, code: 'EXPIRED_CODE', message: 'That code has expired. Request a new one.' }, 400);
    }

    if (active.locked_at !== null || Number(active.attempts || 0) >= Number(active.max_attempts || MAX_ATTEMPTS_PER_CODE)) {
      return jsonResp({ ok: false, code: 'CODE_LOCKED', locked: true, attemptsLeft: 0, message: 'Too many attempts. Request a new code.' }, 429);
    }

    if (active.consumed_at !== null) {
      return jsonResp({ ok: false, code: 'EXPIRED_CODE', message: 'That code has expired. Request a new one.' }, 400);
    }

    if (nowMs > Number(active.expires_at)) {
      return jsonResp({ ok: false, code: 'EXPIRED_CODE', message: 'That code has expired. Request a new one.' }, 400);
    }

    const pepper = getOtpPepper(env);
    const expectedMac = await hmacSha256Hex(pepper, `${userId}|${purpose}|${active.salt}|${rawCode}`);
    const matches = constantTimeEqualHex(active.code_mac, expectedMac);

    if (!matches) {
      const nextAttempts = Number(active.attempts || 0) + 1;
      const maxAtt = Number(active.max_attempts || MAX_ATTEMPTS_PER_CODE);
      const lockedNow = nextAttempts >= maxAtt ? nowMs : null;
      await db
        .prepare(`UPDATE otp_codes SET attempts = ?, locked_at = COALESCE(locked_at, ?) WHERE id = ? AND consumed_at IS NULL`)
        .bind(nextAttempts, lockedNow, active.id)
        .run();

      const attemptsLeft = Math.max(0, maxAtt - nextAttempts);
      await writeAuditLog(env, {
        actorId: userId,
        action: lockedNow ? 'otp.locked' : 'otp.failed',
        target: purpose,
        details: { outcome: lockedNow ? 'locked' : 'failed', attemptsLeft },
      });

      if (lockedNow) {
        return jsonResp({ ok: false, code: 'CODE_LOCKED', locked: true, attemptsLeft: 0, message: 'Too many attempts. Request a new code.' }, 429);
      }
      return jsonResp({
        ok: false,
        code: 'WRONG_CODE',
        attemptsLeft,
        message: `That code isn't right. ${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} left.`,
      }, 400);
    }

    // Atomic single-use consumption so concurrent verify requests cannot both succeed
    const consumeRes = await db
      .prepare(`UPDATE otp_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND locked_at IS NULL AND expires_at > ?`)
      .bind(nowMs, active.id, nowMs)
      .run();

    if (!consumeRes.meta?.changes) {
      return jsonResp({ ok: false, code: 'ALREADY_USED', message: 'That code has already been used or expired. Request a new one.' }, 409);
    }

    await writeAuditLog(env, {
      actorId: userId,
      action: 'otp.verified',
      target: purpose,
      details: { outcome: 'verified' },
    });

    const result = { ok: true, verified: true, purpose };

    if (purpose === 'signup_verify') {
      await db.prepare(`UPDATE user SET emailVerified = 1, updatedAt = ? WHERE id = ?`).bind(nowMs, userId).run().catch(() => {});
      await db.prepare(`UPDATE users SET email_verified = 1 WHERE id = ?`).bind(userId).run().catch(() => {});
    } else if (purpose === 'password_reset') {
      result.resetToken = await issueActionToken(db, userId, null, 'password_reset', nowMs);
    } else if (purpose === 'agent_contact') {
      result.agentContactToken = await issueActionToken(db, userId, null, 'agent_contact', nowMs);
    } else if (purpose === 'delete_account') {
      const sessKey = sessionUser?.sessionId || sessionUser?.id || null;
      result.reauthToken = await issueActionToken(db, userId, sessKey, 'delete_account', nowMs);
    }

    return jsonResp(result, 200);
  }

  return jsonResp({ ok: false, code: 'NOT_FOUND', message: 'OTP endpoint not found.' }, 404);
}
