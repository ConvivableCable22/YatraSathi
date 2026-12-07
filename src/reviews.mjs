/**
 * YatraSathi — Reviews, Posts & Reels API (D1 + R2)
 *
 * Step 1:
 * - Signed R2 upload URLs (HMAC-SHA256)
 * - Server-side magic-byte file type verification
 * - EXIF / GPS / location metadata stripping for JPEG, PNG, WebP
 * - D1 persistence for posts (post/reel/review) and media
 */

import { createAuth } from './auth.mjs';
import { resolveRoleAuthSession, checkCsrf } from './role-auth.mjs';

async function requireAuth(request, env) {
  const roleSession = await resolveRoleAuthSession(request, env);
  if (roleSession && roleSession.user) {
    return { ok: true, user: roleSession.user, session: roleSession };
  }
  try {
    const origin = new URL(request.url).origin;
    const auth = createAuth(env, origin);
    const sessionResult = await auth.api.getSession({ headers: request.headers });
    if (sessionResult && sessionResult.user) {
      return { ok: true, user: sessionResult.user, session: sessionResult.session || null };
    }
  } catch {}
  return {
    ok: false,
    response: jsonResp({ ok: false, code: 'UNAUTHENTICATED', message: 'Authentication required.' }, 401),
  };
}

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/webm']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;   // 5 MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;  // 50 MB
const MAX_IMAGES_PER_POST = 10;
const MAX_REEL_DURATION_SEC = 60;
const AUTO_HIDE_REPORT_THRESHOLD = 3;
const POST_RATE_LIMIT_MAX = 10;
const POST_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const COMMENT_RATE_LIMIT_MAX = 8;
const COMMENT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const VALID_REPORT_REASONS = new Set(['spam', 'harassment', 'misleading', 'inappropriate', 'other']);
const PROFANITY_RE = /\b(fuck|shit|bitch|asshole|bastard|cunt|dickhead|motherfucker|slut|whore)\b/i;

function containsProfanity(text) {
  return PROFANITY_RE.test(String(text || ''));
}

export async function recalculateAgentProfileRating(db, agentId) {
  if (!agentId) return;
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt, AVG(rating) AS avg_r
       FROM posts
       WHERE agent_id = ? AND type = 'review' AND status = 'visible' AND rating IS NOT NULL`
    )
    .bind(agentId)
    .first()
    .catch(() => null);
  const cnt = Number(row?.cnt || 0);
  const avg = cnt > 0 && row?.avg_r ? Math.round(Number(row.avg_r) * 10) / 10 : 5.0;
  await db
    .prepare(`UPDATE agent_profiles SET rating = ?, review_count = ? WHERE id = ?`)
    .bind(avg, cnt, agentId)
    .run()
    .catch(() => {});
}

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function getSigningSecret(env) {
  return String(env.EMAIL_HMAC_SECRET || env.BETTER_AUTH_SECRET || 'yatrasathi-dev-upload-secret');
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacSign(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

async function signUploadToken(env, payload) {
  const bodyB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSign(getSigningSecret(env), bodyB64);
  return `${bodyB64}.${sig}`;
}

async function verifyUploadToken(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [bodyB64, sig] = parts;
  const expected = await hmacSign(getSigningSecret(env), bodyB64);
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(bodyB64)));
    if (!payload || !payload.exp || Date.now() > Number(payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function detectRealMimeType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // MP4: .... "ftyp"
  if (
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    return 'video/mp4';
  }
  // WebM: EBML header 1A 45 DF A3
  if (
    bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
  ) {
    return 'video/webm';
  }
  return null;
}

function stripJpegMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const chunks = [bytes.slice(0, 2)]; // SOI
  let pos = 2;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === 0xd9) {
      chunks.push(new Uint8Array([0xff, 0xd9]));
      break;
    }
    if (marker === 0xda) {
      // SOS: copy everything until EOI
      chunks.push(new Uint8Array([0xff, 0xda]));
      chunks.push(bytes.slice(pos));
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(new Uint8Array([0xff, marker]));
      continue;
    }
    if (pos + 1 >= bytes.length) break;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.length) break;
    // Strip APP1..APP15 (0xE1..0xEF: EXIF/GPS/XMP/IPTC) and COM (0xFE)
    const shouldStrip = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!shouldStrip) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(bytes.slice(pos, pos + segLen));
    }
    pos += segLen;
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function stripPngMetadata(bytes) {
  if (bytes.length < 8) return bytes;
  const STRIP_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME', 'pHYs']);
  const chunks = [bytes.slice(0, 8)]; // PNG signature
  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const len = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const totalChunkLen = 12 + len;
    if (pos + totalChunkLen > bytes.length) break;
    if (!STRIP_CHUNKS.has(type)) {
      chunks.push(bytes.slice(pos, pos + totalChunkLen));
    }
    pos += totalChunkLen;
    if (type === 'IEND') break;
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function stripWebpMetadata(bytes) {
  if (bytes.length < 12) return bytes;
  const chunks = [bytes.slice(0, 12)]; // RIFF + size + WEBP
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const fourcc = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const size = (bytes[pos + 4] | (bytes[pos + 5] << 8) | (bytes[pos + 6] << 16) | (bytes[pos + 7] << 24)) >>> 0;
    const padded = size + (size % 2);
    const totalChunkLen = 8 + padded;
    if (pos + totalChunkLen > bytes.length) break;
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const slice = bytes.slice(pos, pos + totalChunkLen);
      if (fourcc === 'VP8X' && slice.length >= 9) {
        // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags
        slice[8] = slice[8] & ~(0x08 | 0x04);
      }
      chunks.push(slice);
    }
    pos += totalChunkLen;
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  const riffSize = total - 8;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >> 8) & 0xff;
  out[6] = (riffSize >> 16) & 0xff;
  out[7] = (riffSize >> 24) & 0xff;
  return out;
}

export function stripImageLocationMetadata(bytes, mimeType) {
  if (mimeType === 'image/jpeg') return stripJpegMetadata(bytes);
  if (mimeType === 'image/png') return stripPngMetadata(bytes);
  if (mimeType === 'image/webp') return stripWebpMetadata(bytes);
  return bytes;
}

function extForMime(mime) {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'video/mp4') return '.mp4';
  if (mime === 'video/webm') return '.webm';
  return '';
}

async function ensureMediaBlobsTable(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS media_blobs (
        r2_key TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        data_base64 TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`
    )
    .run()
    .catch(() => {});
}

function uint8ToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function putMediaObject(env, r2Key, finalBytes, mimeType) {
  if (env.REVIEWS_BUCKET) {
    await env.REVIEWS_BUCKET.put(r2Key, finalBytes, { httpMetadata: { contentType: mimeType } });
    return;
  }
  await ensureMediaBlobsTable(env.DB);
  const b64 = uint8ToBase64(finalBytes);
  await env.DB.prepare(
    `INSERT INTO media_blobs (r2_key, mime_type, size, data_base64, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(r2_key) DO UPDATE SET mime_type = excluded.mime_type, size = excluded.size, data_base64 = excluded.data_base64`
  ).bind(r2Key, mimeType, finalBytes.byteLength, b64, new Date().toISOString()).run();
}

async function headMediaObject(env, r2Key) {
  if (env.REVIEWS_BUCKET) {
    return await env.REVIEWS_BUCKET.head(r2Key);
  }
  await ensureMediaBlobsTable(env.DB);
  const row = await env.DB.prepare(`SELECT mime_type, size FROM media_blobs WHERE r2_key = ?`).bind(r2Key).first();
  if (!row) return null;
  return { size: Number(row.size || 0), httpMetadata: { contentType: row.mime_type } };
}

async function getMediaObject(env, r2Key) {
  if (env.REVIEWS_BUCKET) {
    const obj = await env.REVIEWS_BUCKET.get(r2Key);
    if (!obj) return null;
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    return { body: obj.body, headers };
  }
  await ensureMediaBlobsTable(env.DB);
  const row = await env.DB.prepare(`SELECT mime_type, data_base64 FROM media_blobs WHERE r2_key = ?`).bind(r2Key).first();
  if (!row) return null;
  const headers = new Headers({ 'Content-Type': row.mime_type || 'application/octet-stream' });
  return { body: base64ToUint8(row.data_base64), headers };
}

export async function handleReviewsRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const db = env.DB;

  // 1. Public/Authenticated media serving (R2 or D1 fallback)
  const mediaMatch = path.match(/^\/api\/reviews\/media\/(.+)$/);
  if (mediaMatch && (method === 'GET' || method === 'HEAD')) {
    const r2Key = decodeURIComponent(mediaMatch[1]);
    const mediaObj = await getMediaObject(env, r2Key);
    if (!mediaObj) {
      return jsonResp({ ok: false, code: 'NOT_FOUND', message: 'Media not found.' }, 404);
    }
    mediaObj.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new Response(method === 'HEAD' ? null : mediaObj.body, { status: 200, headers: mediaObj.headers });
  }

  // 2. Signed Upload URL Issuance (POST /api/reviews/upload-url)
  if (path === '/api/reviews/upload-url' && method === 'POST') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const body = await request.json().catch(() => ({}));
    const mediaType = body.mediaType === 'video' ? 'video' : 'image';
    const mimeType = String(body.mimeType || '').toLowerCase().trim();
    const size = Number(body.size || 0);
    const duration = body.duration !== undefined && body.duration !== null ? Number(body.duration) : null;

    if (mediaType === 'image') {
      if (!IMAGE_MIMES.has(mimeType)) {
        return jsonResp({ ok: false, code: 'INVALID_MIME', message: 'Images must be JPG, PNG, or WebP.' }, 400);
      }
      if (!Number.isFinite(size) || size <= 0 || size > MAX_IMAGE_BYTES) {
        return jsonResp({ ok: false, code: 'FILE_TOO_LARGE', message: 'Images must be 5 MB or smaller.' }, 400);
      }
    } else {
      if (!VIDEO_MIMES.has(mimeType)) {
        return jsonResp({ ok: false, code: 'INVALID_MIME', message: 'Reels must be MP4 or WebM.' }, 400);
      }
      if (!Number.isFinite(size) || size <= 0 || size > MAX_VIDEO_BYTES) {
        return jsonResp({ ok: false, code: 'FILE_TOO_LARGE', message: 'Reels must be 50 MB or smaller.' }, 400);
      }
      if (duration !== null && (!Number.isFinite(duration) || duration <= 0 || duration > MAX_REEL_DURATION_SEC)) {
        return jsonResp({ ok: false, code: 'DURATION_TOO_LONG', message: 'Reels must be 60 seconds or shorter.' }, 400);
      }
    }

    const mediaId = `med_${crypto.randomUUID().slice(0, 14)}`;
    const r2Key = `reviews/${authCheck.user.id}/${mediaId}${extForMime(mimeType)}`;
    const maxSize = mediaType === 'image' ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
    const token = await signUploadToken(env, {
      mediaId,
      userId: authCheck.user.id,
      r2Key,
      mediaType,
      mimeType,
      maxSize,
      duration,
      exp: Date.now() + 10 * 60 * 1000,
    });

    return jsonResp({
      ok: true,
      mediaId,
      r2Key,
      uploadUrl: `${url.origin}/api/reviews/upload?token=${encodeURIComponent(token)}`,
      expiresInSec: 600,
    });
  }

  // 3. Signed Upload Target (PUT /api/reviews/upload?token=...)
  if (path === '/api/reviews/upload' && method === 'PUT') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const token = url.searchParams.get('token');
    const payload = await verifyUploadToken(env, token);
    if (!payload || payload.userId !== authCheck.user.id) {
      return jsonResp({ ok: false, code: 'INVALID_UPLOAD_TOKEN', message: 'Upload URL is invalid or expired.' }, 403);
    }

    const rawBuf = await request.arrayBuffer();
    if (!rawBuf || rawBuf.byteLength === 0) {
      return jsonResp({ ok: false, code: 'EMPTY_FILE', message: 'Uploaded file is empty.' }, 400);
    }
    if (!env.REVIEWS_BUCKET && rawBuf.byteLength > 1500000) {
      return jsonResp({ ok: false, code: 'FILE_TOO_LARGE', message: 'Media exceeds 1.5 MB D1 fallback limit (enable R2 for larger files).' }, 400);
    }
    if (rawBuf.byteLength > payload.maxSize) {
      return jsonResp({
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: payload.mediaType === 'image' ? 'Images must be 5 MB or smaller.' : 'Reels must be 50 MB or smaller.',
      }, 400);
    }

    const rawBytes = new Uint8Array(rawBuf);
    const detectedMime = detectRealMimeType(rawBytes);
    if (!detectedMime) {
      return jsonResp({ ok: false, code: 'INVALID_FILE_TYPE', message: 'Unsupported or spoofed file type.' }, 400);
    }
    if (payload.mediaType === 'image' && !IMAGE_MIMES.has(detectedMime)) {
      return jsonResp({ ok: false, code: 'INVALID_FILE_TYPE', message: 'Expected JPG, PNG, or WebP image.' }, 400);
    }
    if (payload.mediaType === 'video' && !VIDEO_MIMES.has(detectedMime)) {
      return jsonResp({ ok: false, code: 'INVALID_FILE_TYPE', message: 'Expected MP4 or WebM video.' }, 400);
    }

    const finalBytes = payload.mediaType === 'image'
      ? stripImageLocationMetadata(rawBytes, detectedMime)
      : rawBytes;

    await putMediaObject(env, payload.r2Key, finalBytes, detectedMime);

    return jsonResp({
      ok: true,
      mediaId: payload.mediaId,
      r2Key: payload.r2Key,
      mediaType: payload.mediaType,
      mimeType: detectedMime,
      size: finalBytes.byteLength,
      duration: payload.duration ?? null,
      metadataStripped: payload.mediaType === 'image',
      url: `/api/reviews/media/${encodeURIComponent(payload.r2Key)}`,
    });
  }

  // 3b. Resolve single-use review invite token (GET /api/reviews/invite/:token)
  const inviteMatch = path.match(/^\/api\/reviews\/invite\/([^/]+)$/);
  if (inviteMatch && method === 'GET') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const token = decodeURIComponent(inviteMatch[1]);
    const inv = await db
      .prepare(
        `SELECT ri.*, ap.business_name AS agent_name, ap.google_place_id, ej.city, ej.travel_date
         FROM review_invites ri
         LEFT JOIN agent_profiles ap ON ap.id = ri.agent_id
         LEFT JOIN expert_jobs ej ON ej.id = ri.job_id
         WHERE ri.token = ?`
      )
      .bind(token)
      .first();
    const expired = inv?.expires_at ? new Date(inv.expires_at).getTime() <= Date.now() : true;
    if (!inv || inv.used_at || expired) {
      return jsonResp({ ok: false, code: 'INVALID_REVIEW_TOKEN', message: 'This review link is invalid, expired, or has already been used.' }, 400);
    }
    if (inv.customer_user_id !== authCheck.user.id) {
      return jsonResp({ ok: false, code: 'FORBIDDEN', message: 'This review link belongs to another customer account.' }, 403);
    }
    return jsonResp({
      ok: true,
      invite: {
        token: inv.token,
        jobId: inv.job_id,
        agentId: inv.agent_id,
        agentName: inv.agent_name || 'Local Expert',
        city: inv.city || '',
        travelDate: inv.travel_date || '',
        googlePlaceId: inv.google_place_id || '',
      },
    });
  }

  // 4. Create Post / Reel / Review (POST /api/reviews/posts)
  if (path === '/api/reviews/posts' && method === 'POST') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const body = await request.json().catch(() => ({}));
    const type = ['post', 'reel', 'review'].includes(body.type) ? body.type : null;
    if (!type) {
      return jsonResp({ ok: false, code: 'INVALID_TYPE', message: 'Type must be post, reel, or review.' }, 400);
    }
    const caption = String(body.caption || '').trim().slice(0, 2000);
    if (!caption) {
      return jsonResp({ ok: false, code: 'CAPTION_REQUIRED', message: 'Please write a caption or review.' }, 400);
    }
    if (containsProfanity(caption) || containsProfanity(body.locationTag) || containsProfanity(body.tripTag)) {
      return jsonResp({ ok: false, code: 'PROFANITY_BLOCKED', message: 'Please remove offensive language before publishing.' }, 400);
    }

    const postWindowIso = new Date(Date.now() - POST_RATE_LIMIT_WINDOW_MS).toISOString();
    const recentPosts = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM posts WHERE user_id = ? AND created_at > ?`)
      .bind(authCheck.user.id, postWindowIso)
      .first();
    if (Number(recentPosts?.cnt || 0) >= POST_RATE_LIMIT_MAX) {
      return jsonResp({ ok: false, code: 'RATE_LIMITED', message: 'You are posting too quickly. Please wait a few minutes before posting again.' }, 429);
    }

    let rating = null;
    if (type === 'review') {
      const r = Number(body.rating);
      if (!Number.isInteger(r) || r < 1 || r > 5) {
        return jsonResp({ ok: false, code: 'INVALID_RATING', message: 'Review rating must be between 1 and 5 stars.' }, 400);
      }
      rating = r;
    }

    const tripId = body.tripId ? String(body.tripId).trim().slice(0, 80) : null;
    let agentId = body.agentId ? String(body.agentId).trim().slice(0, 80) : null;
    let jobId = body.jobId ? String(body.jobId).trim().slice(0, 80) : null;
    const reviewToken = body.reviewToken ? String(body.reviewToken).trim() : null;
    let verifiedTrip = 0;

    if (reviewToken) {
      const inv = await db.prepare(`SELECT * FROM review_invites WHERE token = ?`).bind(reviewToken).first();
      const expired = inv?.expires_at ? new Date(inv.expires_at).getTime() <= Date.now() : true;
      if (!inv || inv.used_at || expired) {
        return jsonResp({ ok: false, code: 'INVALID_REVIEW_TOKEN', message: 'This review link is invalid, expired, or has already been used.' }, 400);
      }
      if (inv.customer_user_id !== authCheck.user.id) {
        return jsonResp({ ok: false, code: 'FORBIDDEN', message: 'This review link belongs to another customer.' }, 403);
      }
      agentId = inv.agent_id;
      jobId = inv.job_id;
    }

    if (type === 'review' && agentId) {
      const agentProf = await db.prepare(`SELECT id, user_id FROM agent_profiles WHERE id = ?`).bind(agentId).first();
      if (!agentProf) {
        return jsonResp({ ok: false, code: 'AGENT_NOT_FOUND', message: 'Selected agent was not found.' }, 404);
      }
      if (jobId) {
        const jobRow = await db
          .prepare(`SELECT id, status FROM expert_jobs WHERE id = ? AND user_id = ? AND agent_user_id = ?`)
          .bind(jobId, authCheck.user.id, agentProf.user_id)
          .first();
        if (!jobRow || jobRow.status !== 'Completed') {
          return jsonResp({ ok: false, code: 'COMPLETED_JOB_REQUIRED', message: 'You can only review an agent after a completed booking with them.' }, 403);
        }
        const dup = await db
          .prepare(`SELECT id FROM posts WHERE job_id = ? AND status != 'removed'`)
          .bind(jobId)
          .first();
        if (dup) {
          return jsonResp({ ok: false, code: 'ALREADY_REVIEWED', message: 'You have already submitted a review for this completed job.' }, 409);
        }
      } else {
        const completedJobs = await db
          .prepare(`SELECT id FROM expert_jobs WHERE user_id = ? AND agent_user_id = ? AND status = 'Completed' ORDER BY updated_at DESC`)
          .bind(authCheck.user.id, agentProf.user_id)
          .all();
        const jobs = completedJobs.results || [];
        if (jobs.length === 0) {
          return jsonResp({ ok: false, code: 'COMPLETED_JOB_REQUIRED', message: 'You can only review an agent after a completed booking with them.' }, 403);
        }
        let availableJobId = null;
        for (const j of jobs) {
          const dup = await db.prepare(`SELECT id FROM posts WHERE job_id = ? AND status != 'removed'`).bind(j.id).first();
          if (!dup) {
            availableJobId = j.id;
            break;
          }
        }
        if (!availableJobId) {
          return jsonResp({ ok: false, code: 'ALREADY_REVIEWED', message: 'You have already reviewed all completed bookings with this agent.' }, 409);
        }
        jobId = availableJobId;
      }
      verifiedTrip = 1;
    }
    const locationTag = String(body.locationTag || '').trim().slice(0, 120);
    const tripTag = String(body.tripTag || '').trim().slice(0, 120);
    const mediaItems = Array.isArray(body.media) ? body.media : [];

    if (type === 'reel') {
      if (mediaItems.length !== 1 || mediaItems[0]?.mediaType !== 'video') {
        return jsonResp({ ok: false, code: 'INVALID_REEL_MEDIA', message: 'A reel requires exactly 1 MP4 or WebM video.' }, 400);
      }
      const dur = mediaItems[0]?.duration;
      if (dur !== undefined && dur !== null && (Number(dur) <= 0 || Number(dur) > MAX_REEL_DURATION_SEC)) {
        return jsonResp({ ok: false, code: 'DURATION_TOO_LONG', message: 'Reels must be 60 seconds or shorter.' }, 400);
      }
    } else {
      if (mediaItems.length > MAX_IMAGES_PER_POST) {
        return jsonResp({ ok: false, code: 'TOO_MANY_IMAGES', message: 'Maximum 10 images per post.' }, 400);
      }
      if (mediaItems.some(m => m?.mediaType !== 'image')) {
        return jsonResp({ ok: false, code: 'INVALID_POST_MEDIA', message: 'Posts and reviews only accept images.' }, 400);
      }
    }

    // Verify all media keys belong to user and exist in R2
    const verifiedMedia = [];
    for (let i = 0; i < mediaItems.length; i++) {
      const item = mediaItems[i];
      const r2Key = String(item.r2Key || '');
      if (!r2Key.startsWith(`reviews/${authCheck.user.id}/`)) {
        return jsonResp({ ok: false, code: 'FORBIDDEN_MEDIA', message: 'Invalid media ownership.' }, 403);
      }
      const head = await headMediaObject(env, r2Key);
      if (!head) {
        return jsonResp({ ok: false, code: 'MEDIA_NOT_FOUND', message: 'Uploaded media could not be verified.' }, 400);
      }
      verifiedMedia.push({
        id: `med_${crypto.randomUUID().slice(0, 14)}`,
        r2Key,
        type: item.mediaType,
        mimeType: head.httpMetadata?.contentType || String(item.mimeType || ''),
        size: Number(head.size || item.size || 0),
        duration: item.duration !== undefined && item.duration !== null ? Number(item.duration) : null,
        sortOrder: i,
      });
    }

    const postId = `post_${crypto.randomUUID().slice(0, 14)}`;
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO posts (id, user_id, type, trip_id, agent_id, job_id, verified_trip, caption, rating, location_tag, trip_tag, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?)`
      )
      .bind(postId, authCheck.user.id, type, tripId, agentId, jobId, verifiedTrip, caption, rating, locationTag, tripTag, nowIso, nowIso)
      .run();

    if (reviewToken) {
      await db.prepare(`UPDATE review_invites SET used_at = ? WHERE token = ?`).bind(nowIso, reviewToken).run();
    }
    if (type === 'review' && agentId) {
      await recalculateAgentProfileRating(db, agentId);
    }

    if (verifiedMedia.length > 0) {
      await db.batch(
        verifiedMedia.map(m =>
          db
            .prepare(
              `INSERT INTO media (id, post_id, r2_key, type, mime_type, size, duration, sort_order, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(m.id, postId, m.r2Key, m.type, m.mimeType, m.size, m.duration, m.sortOrder, nowIso)
        )
      );
    }

    return jsonResp({
      ok: true,
      post: {
        id: postId,
        userId: authCheck.user.id,
        isOwner: true,
        authorName: authCheck.user.name || 'Traveler',
        type,
        tripId,
        agentId,
        jobId,
        verifiedTrip: Boolean(verifiedTrip),
        caption,
        rating,
        locationTag,
        tripTag,
        status: 'visible',
        createdAt: nowIso,
        likeCount: 0,
        commentCount: 0,
        saveCount: 0,
        likedByMe: false,
        savedByMe: false,
        media: verifiedMedia.map(m => ({ ...m, url: `/api/reviews/media/${encodeURIComponent(m.r2Key)}` })),
      },
    }, 201);
  }

  // 5. List Posts (GET /api/reviews/posts?filter=latest|photos|reels|reviews|agents&limit=10&offset=0)
  if (path === '/api/reviews/posts' && method === 'GET') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;

    const filter = String(url.searchParams.get('filter') || 'latest').toLowerCase();
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit') || 10)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));

    let whereExtra = '';
    if (filter === 'photos') {
      whereExtra = `AND p.type = 'post' AND EXISTS (SELECT 1 FROM media m WHERE m.post_id = p.id AND m.type = 'image')`;
    } else if (filter === 'reels') {
      whereExtra = `AND p.type = 'reel'`;
    } else if (filter === 'reviews') {
      whereExtra = `AND p.type = 'review'`;
    } else if (filter === 'agents') {
      whereExtra = `AND p.agent_id IS NOT NULL AND p.agent_id != ''`;
    }

    const rows = await db
      .prepare(
        `WITH page_posts AS (
           SELECT p.id, p.user_id, p.type, p.trip_id, p.agent_id, p.job_id, p.verified_trip,
                  p.agent_reply, p.agent_replied_at, p.caption, p.rating,
                  p.location_tag, p.trip_tag, p.status, p.created_at, p.updated_at
           FROM posts p
           WHERE p.status = 'visible' ${whereExtra}
           ORDER BY p.created_at DESC
           LIMIT ? OFFSET ?
         )
         SELECT p.*,
                COALESCE(u.name, bu.name, 'Traveler') AS author_name,
                t.name AS trip_name,
                ap.business_name AS agent_name,
                (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count,
                (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id AND c.status = 'visible') AS comment_count,
                (SELECT COUNT(*) FROM saves s WHERE s.post_id = p.id) AS save_count,
                EXISTS(SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked_by_me,
                EXISTS(SELECT 1 FROM saves s WHERE s.post_id = p.id AND s.user_id = ?) AS saved_by_me
         FROM page_posts p
         LEFT JOIN users u ON u.id = p.user_id
         LEFT JOIN user bu ON bu.id = p.user_id
         LEFT JOIN trips t ON t.id = p.trip_id
         LEFT JOIN agent_profiles ap ON ap.id = p.agent_id
         ORDER BY p.created_at DESC`
      )
      .bind(limit + 1, offset, authCheck.user.id, authCheck.user.id)
      .all();

    const allRows = rows.results || [];
    const hasMore = allRows.length > limit;
    const posts = hasMore ? allRows.slice(0, limit) : allRows;
    const postIds = posts.map(p => p.id);
    const mediaByPost = new Map();
    if (postIds.length > 0) {
      const placeholders = postIds.map(() => '?').join(',');
      const mediaRows = await db
        .prepare(`SELECT id, post_id, r2_key, type, mime_type, size, duration, sort_order FROM media WHERE post_id IN (${placeholders}) ORDER BY sort_order ASC`)
        .bind(...postIds)
        .all();
      for (const m of mediaRows.results || []) {
        if (!mediaByPost.has(m.post_id)) mediaByPost.set(m.post_id, []);
        mediaByPost.get(m.post_id).push({
          id: m.id,
          r2Key: m.r2_key,
          type: m.type,
          mimeType: m.mime_type,
          size: Number(m.size || 0),
          duration: m.duration,
          url: `/api/reviews/media/${encodeURIComponent(m.r2_key)}`,
        });
      }
    }

    return jsonResp({
      ok: true,
      hasMore,
      nextOffset: hasMore ? offset + limit : null,
      posts: posts.map(p => ({
        id: p.id,
        userId: p.user_id,
        isOwner: p.user_id === authCheck.user.id,
        authorName: p.author_name,
        type: p.type,
        tripId: p.trip_id,
        tripName: p.trip_name || '',
        agentId: p.agent_id,
        agentName: p.agent_name || '',
        jobId: p.job_id || null,
        verifiedTrip: Boolean(p.verified_trip),
        agentReply: p.agent_reply || '',
        agentRepliedAt: p.agent_replied_at || null,
        caption: p.caption,
        rating: p.rating,
        locationTag: p.location_tag || '',
        tripTag: p.trip_tag || '',
        status: p.status,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        likeCount: Number(p.like_count || 0),
        commentCount: Number(p.comment_count || 0),
        saveCount: Number(p.save_count || 0),
        likedByMe: Boolean(p.liked_by_me),
        savedByMe: Boolean(p.saved_by_me),
        media: mediaByPost.get(p.id) || [],
      })),
    });
  }

  // 6. Edit / Delete own post (PUT / DELETE /api/reviews/posts/:id)
  const postItemMatch = path.match(/^\/api\/reviews\/posts\/([^/]+)$/);
  if (postItemMatch && (method === 'PUT' || method === 'DELETE')) {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const postId = decodeURIComponent(postItemMatch[1]);
    const existing = await db.prepare(`SELECT * FROM posts WHERE id = ? AND status != 'removed'`).bind(postId).first();
    if (!existing) {
      return jsonResp({ ok: false, code: 'NOT_FOUND', message: 'Post not found.' }, 404);
    }
    if (existing.user_id !== authCheck.user.id) {
      return jsonResp({ ok: false, code: 'FORBIDDEN', message: 'You can only edit or delete your own posts.' }, 403);
    }

    if (method === 'DELETE') {
      await db.prepare(`UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND user_id = ?`)
        .bind(new Date().toISOString(), postId, authCheck.user.id)
        .run();
      if (existing.agent_id) await recalculateAgentProfileRating(db, existing.agent_id);
      return jsonResp({ ok: true, deletedId: postId });
    }

    const body = await request.json().catch(() => ({}));
    const caption = String(body.caption || '').trim().slice(0, 2000);
    if (!caption) {
      return jsonResp({ ok: false, code: 'CAPTION_REQUIRED', message: 'Caption cannot be empty.' }, 400);
    }
    if (containsProfanity(caption) || containsProfanity(body.locationTag) || containsProfanity(body.tripTag)) {
      return jsonResp({ ok: false, code: 'PROFANITY_BLOCKED', message: 'Please remove offensive language.' }, 400);
    }
    let rating = existing.rating;
    if (existing.type === 'review' && body.rating !== undefined) {
      const r = Number(body.rating);
      if (!Number.isInteger(r) || r < 1 || r > 5) {
        return jsonResp({ ok: false, code: 'INVALID_RATING', message: 'Rating must be 1 to 5.' }, 400);
      }
      rating = r;
    }
    const locationTag = body.locationTag !== undefined ? String(body.locationTag).trim().slice(0, 120) : existing.location_tag;
    const tripTag = body.tripTag !== undefined ? String(body.tripTag).trim().slice(0, 120) : existing.trip_tag;
    const nowIso = new Date().toISOString();

    await db
      .prepare(`UPDATE posts SET caption = ?, rating = ?, location_tag = ?, trip_tag = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
      .bind(caption, rating, locationTag, tripTag, nowIso, postId, authCheck.user.id)
      .run();
    if (existing.agent_id) await recalculateAgentProfileRating(db, existing.agent_id);

    return jsonResp({ ok: true, post: { id: postId, caption, rating, locationTag, tripTag, updatedAt: nowIso } });
  }

  // 7. Like Toggle (POST /api/reviews/posts/:id/like)
  const likeMatch = path.match(/^\/api\/reviews\/posts\/([^/]+)\/like$/);
  if (likeMatch && method === 'POST') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const postId = decodeURIComponent(likeMatch[1]);
    const existingLike = await db.prepare(`SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?`).bind(postId, authCheck.user.id).first();
    let liked = false;
    if (existingLike) {
      await db.prepare(`DELETE FROM likes WHERE post_id = ? AND user_id = ?`).bind(postId, authCheck.user.id).run();
    } else {
      await db.prepare(`INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)`).bind(postId, authCheck.user.id, new Date().toISOString()).run();
      liked = true;
    }
    const cnt = await db.prepare(`SELECT COUNT(*) AS c FROM likes WHERE post_id = ?`).bind(postId).first();
    return jsonResp({ ok: true, liked, likeCount: Number(cnt?.c || 0) });
  }

  // 8. Save Toggle (POST /api/reviews/posts/:id/save)
  const saveMatch = path.match(/^\/api\/reviews\/posts\/([^/]+)\/save$/);
  if (saveMatch && method === 'POST') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const postId = decodeURIComponent(saveMatch[1]);
    const existingSave = await db.prepare(`SELECT 1 FROM saves WHERE post_id = ? AND user_id = ?`).bind(postId, authCheck.user.id).first();
    let saved = false;
    if (existingSave) {
      await db.prepare(`DELETE FROM saves WHERE post_id = ? AND user_id = ?`).bind(postId, authCheck.user.id).run();
    } else {
      await db.prepare(`INSERT OR IGNORE INTO saves (post_id, user_id, created_at) VALUES (?, ?, ?)`).bind(postId, authCheck.user.id, new Date().toISOString()).run();
      saved = true;
    }
    const cnt = await db.prepare(`SELECT COUNT(*) AS c FROM saves WHERE post_id = ?`).bind(postId).first();
    return jsonResp({ ok: true, saved, saveCount: Number(cnt?.c || 0) });
  }

  // 9. Comments (GET / POST /api/reviews/posts/:id/comments)
  const commentsMatch = path.match(/^\/api\/reviews\/posts\/([^/]+)\/comments$/);
  if (commentsMatch && (method === 'GET' || method === 'POST')) {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const postId = decodeURIComponent(commentsMatch[1]);

    if (method === 'GET') {
      const rows = await db
        .prepare(
          `SELECT c.id, c.post_id, c.user_id, c.body, c.created_at, COALESCE(u.name, bu.name, 'Traveler') AS author_name
           FROM comments c
           LEFT JOIN users u ON u.id = c.user_id
           LEFT JOIN user bu ON bu.id = c.user_id
           WHERE c.post_id = ? AND c.status = 'visible'
           ORDER BY c.created_at ASC
           LIMIT 100`
        )
        .bind(postId)
        .all();
      return jsonResp({
        ok: true,
        comments: (rows.results || []).map(c => ({
          id: c.id,
          userId: c.user_id,
          authorName: c.author_name,
          body: c.body,
          createdAt: c.created_at,
        })),
      });
    }

    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);
    const body = await request.json().catch(() => ({}));
    const text = String(body.body || '').trim().slice(0, 600);
    if (!text) {
      return jsonResp({ ok: false, code: 'EMPTY_COMMENT', message: 'Comment cannot be empty.' }, 400);
    }
    if (containsProfanity(text)) {
      return jsonResp({ ok: false, code: 'PROFANITY_BLOCKED', message: 'Please remove offensive language from your comment.' }, 400);
    }

    const commentWindowIso = new Date(Date.now() - COMMENT_RATE_LIMIT_WINDOW_MS).toISOString();
    const recentComments = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM comments WHERE user_id = ? AND created_at > ?`)
      .bind(authCheck.user.id, commentWindowIso)
      .first();
    if (Number(recentComments?.cnt || 0) >= COMMENT_RATE_LIMIT_MAX) {
      return jsonResp({ ok: false, code: 'RATE_LIMITED', message: 'You are commenting too quickly. Please wait a moment.' }, 429);
    }

    const commentId = `cmt_${crypto.randomUUID().slice(0, 14)}`;
    const nowIso = new Date().toISOString();
    await db
      .prepare(`INSERT INTO comments (id, post_id, user_id, body, status, created_at) VALUES (?, ?, ?, ?, 'visible', ?)`)
      .bind(commentId, postId, authCheck.user.id, text, nowIso)
      .run();

    return jsonResp({
      ok: true,
      comment: {
        id: commentId,
        userId: authCheck.user.id,
        authorName: authCheck.user.name || 'Traveler',
        body: text,
        createdAt: nowIso,
      },
    }, 201);
  }

  // 10. Report Post & Auto-Hide Threshold (POST /api/reviews/posts/:id/report)
  const reportMatch = path.match(/^\/api\/reviews\/posts\/([^/]+)\/report$/);
  if (reportMatch && method === 'POST') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const postId = decodeURIComponent(reportMatch[1]);
    const post = await db.prepare(`SELECT id, user_id, agent_id, caption, type, status FROM posts WHERE id = ?`).bind(postId).first();
    if (!post || post.status === 'removed') {
      return jsonResp({ ok: false, code: 'NOT_FOUND', message: 'Post not found.' }, 404);
    }

    const body = await request.json().catch(() => ({}));
    const reason = VALID_REPORT_REASONS.has(body.reason) ? body.reason : '';
    if (!reason) {
      return jsonResp({ ok: false, code: 'INVALID_REASON', message: 'Please select a valid report reason.' }, 400);
    }
    const details = String(body.details || '').trim().slice(0, 300);
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO reports (id, post_id, reporter_user_id, reason, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(post_id, reporter_user_id) DO UPDATE SET reason = excluded.reason, details = excluded.details`
      )
      .bind(`rep_${crypto.randomUUID().slice(0, 14)}`, postId, authCheck.user.id, reason, details, nowIso)
      .run();

    const cntRow = await db.prepare(`SELECT COUNT(*) AS cnt FROM reports WHERE post_id = ?`).bind(postId).first();
    const reportCount = Number(cntRow?.cnt || 1);
    const autoHidden = reportCount >= AUTO_HIDE_REPORT_THRESHOLD;
    if (autoHidden && post.status === 'visible') {
      await db.prepare(`UPDATE posts SET status = 'hidden', updated_at = ? WHERE id = ?`).bind(nowIso, postId).run();
      if (post.agent_id) await recalculateAgentProfileRating(db, post.agent_id);
    }

    // Feed into admin moderation queue (content_reports)
    const existingCr = await db
      .prepare(`SELECT id FROM content_reports WHERE target_type = 'post' AND target_id = ?`)
      .bind(postId)
      .first()
      .catch(() => null);
    if (existingCr) {
      await db
        .prepare(`UPDATE content_reports SET report_count = ?, reason = ?, updated_at = ? WHERE id = ?`)
        .bind(reportCount, reason, nowIso, existingCr.id)
        .run()
        .catch(() => {});
    } else {
      await db
        .prepare(
          `INSERT INTO content_reports
            (id, target_type, target_id, author_user_id, content_title, content_excerpt, reporter_user_id, reason, report_count, moderation_status, moderation_reason, created_at, updated_at)
           VALUES (?, 'post', ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          postId,
          post.user_id,
          `${post.type || 'post'} report`,
          String(post.caption || '').slice(0, 200),
          authCheck.user.id,
          reason,
          reportCount,
          nowIso,
          nowIso
        )
        .run()
        .catch(() => {});
    }

    return jsonResp({ ok: true, reportCount, autoHidden });
  }

  // 11. Share link resolution for community post (POST /api/reviews/posts/:id/share-link)
  const postShareLinkMatch = path.match(/^\/api\/reviews\/posts\/([^/]+)\/share-link$/);
  if (postShareLinkMatch && method === 'POST') {
    const authCheck = await requireAuth(request, env);
    if (!authCheck.ok) return authCheck.response;
    const csrf = checkCsrf(request, env);
    if (!csrf.ok) return jsonResp({ ok: false, code: 'CSRF_FAILED', message: csrf.reason }, 403);

    const postId = decodeURIComponent(postShareLinkMatch[1]);
    const post = await db.prepare(`SELECT id, caption, type, status FROM posts WHERE id = ?`).bind(postId).first();
    if (!post || post.status !== 'visible') {
      return jsonResp({ ok: false, code: 'NOT_FOUND', message: 'Post is not available for sharing.' }, 404);
    }
    return jsonResp({
      ok: true,
      shareUrl: `${url.origin}/share/post/${encodeURIComponent(post.id)}`,
      title: `YatraSathi Community ${post.type || 'Post'}`,
      text: String(post.caption || '').slice(0, 120) || 'Check out this travel story on YatraSathi',
    });
  }

  return jsonResp({ ok: false, code: 'NOT_FOUND', message: 'Reviews endpoint not found.' }, 404);
}

export async function handlePublicPostShareRequest(request, env, postId) {
  const db = env.DB;
  const row = await db
    .prepare(
      `SELECT p.id, p.type, p.caption, p.rating, p.location_tag, p.trip_tag, p.created_at,
              COALESCE(u.name, bu.name, 'Traveler') AS author_name
       FROM posts p
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN user bu ON bu.id = p.user_id
       WHERE p.id = ? AND p.status = 'visible'`
    )
    .bind(postId)
    .first()
    .catch(() => null);

  if (!row) {
    return new Response(
      `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not available — YatraSathi</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8f3;color:#102a20;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}.card{max-width:440px;width:100%;background:#fff;border:1px solid rgba(16,55,40,.14);border-radius:18px;padding:28px 24px;text-align:center;box-shadow:0 12px 28px rgba(16,55,40,.08)}a{display:inline-block;margin-top:14px;background:#0d684c;color:#fff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:999px}</style></head><body><main class="card"><h1>Link not available</h1><p>This shared post has been removed or is no longer available.</p><a href="/">Explore YatraSathi</a></main></body></html>`,
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
    );
  }

  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const d = row.created_at ? new Date(row.created_at) : null;
  const dateStr = d && !Number.isNaN(d.getTime())
    ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(-2)}`
    : '';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(row.author_name)} on YatraSathi</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8f3;color:#102a20;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}.card{max-width:540px;width:100%;background:#fff;border:1px solid rgba(16,55,40,.12);border-radius:20px;padding:24px;box-shadow:0 12px 28px rgba(16,55,40,.08)}.pill{display:inline-block;background:#e6f4ee;color:#0d684c;padding:4px 10px;border-radius:999px;font-size:.8rem;font-weight:700;text-transform:capitalize}.meta{color:#52675d;font-size:.85rem;margin-top:4px}.cap{margin:14px 0;font-size:1.05rem;line-height:1.55;white-space:pre-line}a.cta{display:inline-block;margin-top:12px;background:#0d684c;color:#fff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:999px}</style></head><body><main class="card"><span class="pill">${esc(row.type || 'post')}</span><h1 style="margin:10px 0 0;font-size:1.25rem;">${esc(row.author_name)}</h1><div class="meta">${esc(dateStr)}${row.location_tag ? ` • ${esc(row.location_tag)}` : ''}</div><p class="cap">${esc(row.caption)}</p><a class="cta" href="/">Open YatraSathi</a></main></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
