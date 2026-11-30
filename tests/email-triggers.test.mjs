/**
 * YatraSathi — Email Trigger & Deduplication Tests (Mocked Delivery — 0 Real Emails)
 *
 * Run with: node --test tests/email-triggers.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../src/auth.mjs';
import { interceptGoogleOAuthCallback } from '../src/otp.mjs';
import { sendTransactionalEmailDirect } from '../src/email/dispatcher.mjs';

test('Better Auth config disables automatic verification emails on signup and sign-in', async () => {
  const auth = createAuth(
    {
      DB: {
        prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 0 } }) }) }),
        batch: async () => []
      },
      BETTER_AUTH_SECRET: 'test-only-local-dev-secret-32chars-minimum',
      APP_BASE_URL: 'https://yatrasathi.aceaj.workers.dev',
      GMAIL_CLIENT_ID: 'cid',
      GMAIL_CLIENT_SECRET: 'csec',
      GMAIL_REFRESH_TOKEN: 'rtok',
      GMAIL_SENDER_ADDRESS: 'sender@example.com'
    },
    'https://yatrasathi.aceaj.workers.dev'
  );
  await Promise.resolve(auth.$context).catch(() => {});
  assert.equal(auth.options.emailVerification.sendOnSignUp, false);
  assert.equal(auth.options.emailVerification.sendOnSignIn, false);
});

test('Google OAuth OTP sends once to verified user email and dedupes retried callbacks', async () => {
  const sentEmails = [];
  const challenges = [];
  const sessions = new Map([
    ['tok-1', { userId: 'u-1', email: 'traveler@example.com', name: 'Traveler', emailVerified: 1 }],
    ['tok-2', { userId: 'u-1', email: 'traveler@example.com', name: 'Traveler', emailVerified: 1 }]
  ]);

  const mockDb = {
    prepare(sql) {
      const q = sql.replace(/\s+/g, ' ').trim();
      return {
        bind(...params) {
          return {
            async first() {
              if (q.startsWith('SELECT s.userId')) {
                return sessions.get(params[0]) || null;
              }
              if (q.startsWith('SELECT id, expires_at FROM google_otp_challenges')) {
                const [uid, now1, now2] = params;
                return challenges.find(c => c.user_id === uid && c.used_at === null && c.revoked_at === null && c.resend_after > now1 && c.expires_at > now2) || null;
              }
              return null;
            },
            async run() {
              if (q.startsWith('DELETE FROM session')) {
                sessions.delete(params[0]);
              } else if (q.startsWith('UPDATE google_otp_challenges SET revoked_at')) {
                for (const c of challenges) {
                  if (c.user_id === params[1] && c.used_at === null && c.revoked_at === null) c.revoked_at = params[0];
                }
              } else if (q.startsWith('INSERT INTO google_otp_challenges')) {
                challenges.push({
                  id: params[0],
                  user_id: params[1],
                  masked_email: params[2],
                  otp_hash: params[3],
                  attempts: 0,
                  expires_at: params[4],
                  resend_after: params[5],
                  used_at: null,
                  revoked_at: null,
                  created_at: params[6]
                });
              }
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
  };

  const env = {
    DB: mockDb,
    BETTER_AUTH_SECRET: 'test-only-local-dev-secret-32chars-minimum',
    GMAIL_SENDER_ADDRESS: 'owner-sender@example.com'
  };

  const makeAuthResp = tok =>
    new Response(null, {
      status: 302,
      headers: {
        Location: '/app.html',
        'Set-Cookie': `better-auth.session_token=${tok}.sig; HttpOnly; Path=/`
      }
    });

  const r1 = await interceptGoogleOAuthCallback(
    new Request('https://yatrasathi.aceaj.workers.dev/api/auth/callback/google'),
    env,
    makeAuthResp('tok-1'),
    { sendEmail: async msg => { sentEmails.push(msg); } }
  );
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.get('Location'), '/index.html?otp=required');
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'traveler@example.com');
  assert.ok(!sentEmails[0].to.includes('owner-sender@example.com'));

  // Retried OAuth callback within cooldown must NOT send a duplicate OTP email
  const r2 = await interceptGoogleOAuthCallback(
    new Request('https://yatrasathi.aceaj.workers.dev/api/auth/callback/google'),
    env,
    makeAuthResp('tok-2'),
    { sendEmail: async msg => { sentEmails.push(msg); } }
  );
  assert.equal(r2.status, 302);
  assert.equal(r2.headers.get('Location'), '/index.html?otp=required');
  assert.equal(sentEmails.length, 1, 'Retried OAuth callback must not send duplicate OTP email');
});

test('Google OAuth OTP handles email timeout and delivery failure cleanly by revoking challenge', async () => {
  const revokedIds = [];
  const sessions = new Map([
    ['tok-timeout', { userId: 'u-2', email: 't2@example.com', name: 'T2', emailVerified: 1 }],
    ['tok-fail', { userId: 'u-3', email: 't3@example.com', name: 'T3', emailVerified: 1 }]
  ]);

  const mockDb = {
    prepare(sql) {
      const q = sql.replace(/\s+/g, ' ').trim();
      return {
        bind(...params) {
          return {
            async first() {
              if (q.startsWith('SELECT s.userId')) return sessions.get(params[0]) || null;
              return null;
            },
            async run() {
              if (q.startsWith('DELETE FROM session')) sessions.delete(params[0]);
              if (q.startsWith('UPDATE google_otp_challenges SET revoked_at = ? WHERE id = ?')) {
                revokedIds.push(params[1]);
              }
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
  };

  const env = { DB: mockDb, BETTER_AUTH_SECRET: 'test-only-local-dev-secret-32chars-minimum' };
  const makeResp = tok =>
    new Response(null, { status: 302, headers: { Location: '/app.html', 'Set-Cookie': `better-auth.session_token=${tok}.sig; Path=/` } });

  const timeoutResp = await interceptGoogleOAuthCallback(
    new Request('https://yatrasathi.aceaj.workers.dev/api/auth/callback/google'),
    env,
    makeResp('tok-timeout'),
    {
      sendEmail: async () => {
        const err = new Error('Timed out');
        err.code = 'EMAIL_TIMEOUT';
        throw err;
      }
    }
  );
  assert.equal(timeoutResp.status, 302);
  assert.equal(timeoutResp.headers.get('Location'), '/index.html?error=otp_email_timeout');

  const failResp = await interceptGoogleOAuthCallback(
    new Request('https://yatrasathi.aceaj.workers.dev/api/auth/callback/google'),
    env,
    makeResp('tok-fail'),
    { sendEmail: async () => { throw new Error('Provider down'); } }
  );
  assert.equal(failResp.status, 302);
  assert.equal(failResp.headers.get('Location'), '/index.html?error=otp_email_unavailable');
  assert.equal(revokedIds.length, 2, 'Both failed/timed-out challenges must be revoked');
});

test('sendTransactionalEmailDirect aborts stalled Gmail OAuth token request with EMAIL_TIMEOUT', async () => {
  await assert.rejects(
    () =>
      sendTransactionalEmailDirect(
        { to: 'traveler@example.com', subject: 'OTP', text: '123456' },
        {
          GMAIL_CLIENT_ID: 'cid',
          GMAIL_CLIENT_SECRET: 'csec',
          GMAIL_REFRESH_TOKEN: 'rtok',
          GMAIL_SENDER_ADDRESS: 'sender@example.com'
        },
        {
          tokenTimeoutMs: 40,
          fetch: async (_url, init) =>
            new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () => {
                const e = new Error('Aborted');
                e.name = 'AbortError';
                reject(e);
              });
            })
        }
      ),
    err => err.code === 'EMAIL_TIMEOUT' && err.status === 504
  );
});
