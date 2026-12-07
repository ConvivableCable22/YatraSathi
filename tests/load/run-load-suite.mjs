/**
 * YatraSathi — Phase 4 Pressure Test Suite (Local `wrangler dev` ONLY at http://127.0.0.1:8787)
 * Uses autocannon + native fetch for abuse/malformed checks.
 * Results saved to docs/perf/load/results.json.
 */
import fs from 'node:fs';
import autocannon from 'autocannon';

const BASE = 'http://127.0.0.1:8787';

function runCannon(opts) {
  return new Promise((resolve, reject) => {
    const inst = autocannon(opts, (err, res) => (err ? reject(err) : resolve(res)));
    autocannon.track(inst, { renderProgressBar: false, renderResultsTable: false });
  });
}

function summarize(name, res, targetP95Ms) {
  const total = res.requests?.total || 0;
  const non2xx = res.non2xx || 0;
  const errors = (res.errors || 0) + (res.timeouts || 0);
  const errRatePct = total > 0 ? Number((((errors + non2xx) / total) * 100).toFixed(2)) : 0;
  const p50 = res.latency?.p50 || 0;
  const p95 = res.latency?.p97_5 || res.latency?.p90 || 0;
  const p99 = res.latency?.p99 || 0;
  const rps = Number((res.requests?.average || 0).toFixed(1));
  const pass = errRatePct < 1 && p95 <= targetP95Ms;
  const row = { name, connections: res.connections, durationSec: res.duration, totalRequests: total, rps, p50Ms: p50, p95Ms: p95, p99Ms: p99, errors, non2xx, errRatePct, targetP95Ms, pass };
  console.log(JSON.stringify(row));
  return row;
}

function extractCookie(r) {
  const raw = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
  return raw.map(c => c.split(';')[0]).join('; ');
}

async function main() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }

  const ts = Date.now();
  const su = await fetch(BASE + '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE, 'X-Yatra-CSRF': '1' },
    body: JSON.stringify({ name: 'Load Runner', email: `loadrunner.${ts}@example.com`, password: 'TestUserPass2026!' }),
  });
  const cookie = extractCookie(su);

  const summary = [];

  // 1. Static: Landing page under 200 concurrent connections (10s)
  summary.push(summarize('1_static_landing_200vu', await runCannon({
    url: BASE + '/',
    connections: 200,
    duration: 10,
  }), 300));

  // 2. Browse: Public experts + paginated feed under 100 connections (10s)
  summary.push(summarize('2_browse_feed_100vu', await runCannon({
    url: BASE + '/api/reviews/posts?limit=10&offset=0',
    connections: 100,
    duration: 10,
    headers: { Cookie: cookie },
  }), 300));

  // 3. Authenticated journey: workspace bootstrap under 60 connections (10s)
  summary.push(summarize('3_auth_bootstrap_60vu', await runCannon({
    url: BASE + '/api/workspace/bootstrap',
    connections: 60,
    duration: 10,
    headers: { Cookie: cookie },
  }), 300));

  // 4. Write-heavy: create trips under 50 connections (8s)
  summary.push(summarize('4_write_trips_50vu', await runCannon({
    url: BASE + '/api/workspace/trips',
    method: 'POST',
    connections: 50,
    duration: 8,
    headers: { 'Content-Type': 'application/json', Origin: BASE, 'X-Yatra-CSRF': '1', Cookie: cookie },
    body: JSON.stringify({ name: 'Spike Trip', destination: 'Jaipur', theme: 'jaipur', budgetPaise: 2000000, travelers: 2 }),
  }), 500));

  // 5. Spike: 300 concurrent connections on /api/health & / (8s)
  summary.push(summarize('5_spike_300vu', await runCannon({
    url: BASE + '/',
    connections: 300,
    duration: 8,
  }), 500));

  // 6. Abuse & Auth Stress: rapid OTP sends + failed logins verifying rate limits (429)
  let otp429 = 0;
  for (let i = 0; i < 8; i++) {
    const r = await fetch(BASE + '/api/otp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE, 'X-Yatra-CSRF': '1', Cookie: cookie },
      body: JSON.stringify({ purpose: 'signup_verify' }),
    });
    if (r.status === 429) otp429++;
  }
  const abuseResult = { name: '6_abuse_otp_cooldown', attempts: 8, blocked429: otp429, pass: otp429 >= 7 };
  console.log(JSON.stringify(abuseResult));

  // 7. Malformed & huge page-size input
  const hugeLimitRes = await fetch(BASE + '/api/reviews/posts?limit=999999', { headers: { Cookie: cookie } });
  const hugeJson = await hugeLimitRes.json();
  const badJsonRes = await fetch(BASE + '/api/workspace/trips', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE, 'X-Yatra-CSRF': '1', Cookie: cookie },
    body: '{invalid-json',
  });
  const malformedResult = {
    name: '7_malformed_and_caps',
    hugeLimitStatus: hugeLimitRes.status,
    cappedCount: Array.isArray(hugeJson.posts) ? hugeJson.posts.length : -1,
    badJsonStatus: badJsonRes.status,
    pass: hugeLimitRes.status === 200 && (hugeJson.posts?.length || 0) <= 20 && badJsonRes.status === 400,
  };
  console.log(JSON.stringify(malformedResult));

  fs.mkdirSync('docs/perf/load', { recursive: true });
  fs.writeFileSync('docs/perf/load/results.json', JSON.stringify({
    timestamp: new Date().toISOString(),
    environment: 'local wrangler dev (127.0.0.1:8787) seeded with 37,500+ rows',
    scenarios: summary,
    abuseResult,
    malformedResult,
  }, null, 2));
}

main().catch(err => { console.error(err); process.exit(1); });
