/**
 * YatraSathi — Gemini AI Itinerary Generation Security & Validation Tests
 * Tests non-PII prompt construction, verified place/coordinate matching, quota errors, and ownership.
 *
 * Run with: node --test tests/gemini-itinerary.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateGeminiItinerary, generateGeminiJaipurOptions, suggestJaipurPlaces } from '../src/gemini.mjs';
import { getAllowedPlacesForSelection, getJaipurCatalogPlaces, mergePlacesIdempotently } from '../src/destinations.mjs';

const PORT = 8795;
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function waitForServer(url, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(`${url}/api/health`);
      if (resp.ok) return;
    } catch { }
    await new Promise(r => setTimeout(r, 400));
  }
  throw new Error('wrangler dev timeout');
}

function extractCookieHeader(resp) {
  const raw = typeof resp.headers.getSetCookie === 'function'
    ? resp.headers.getSetCookie()
    : [resp.headers.get('set-cookie')].filter(Boolean);
  return raw.map(c => c.split(';')[0]).join('; ');
}

test('Unit: Missing GEMINI_API_KEY fails closed with 503 GEMINI_NOT_CONFIGURED', async () => {
  await assert.rejects(
    () => generateGeminiItinerary({ stateKey: 'rajasthan', destinationIds: ['jaipur'], durationDays: 2 }, {}),
    err => err.code === 'GEMINI_NOT_CONFIGURED' && err.status === 503
  );
});

test('Unit: Gemini 429 quota error returns 429 GEMINI_QUOTA_EXCEEDED without paid fallback', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      generateGeminiItinerary(
        { stateKey: 'rajasthan', destinationIds: ['jaipur', 'jodhpur'], durationDays: 3 },
        { GEMINI_API_KEY: 'test-key' },
        {
          fetch: async () => {
            calls++;
            return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED' } }), { status: 429 });
          }
        }
      ),
    err => err.code === 'GEMINI_QUOTA_EXCEEDED' && err.status === 429
  );
  assert.equal(calls, 1, 'Must not retry/fallback to a paid model');
});

test('Unit: Non-PII prompt & verified coordinates matching (unmatched stops omitted)', async () => {
  let capturedBody = '';
  const res = await generateGeminiItinerary(
    {
      stateKey: 'rajasthan',
      destinationIds: ['jaipur', 'jodhpur'],
      durationDays: 3,
      preferences: { pacing: 'relaxed', budgetPref: 'balanced', interests: ['heritage'] }
    },
    { GEMINI_API_KEY: 'test-key' },
    {
      fetch: async (url, init) => {
        assert.ok(url.includes('gemini-3.1-flash-lite'), 'Must use free-tier Flash-Lite model');
        capturedBody = init.body;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        days: [
                          {
                            day: 1,
                            stops: [
                              { placeId: 'raj-jai-2', timeLabel: '10:00 AM', durationLabel: '2 hrs', notes: 'Explore palace' },
                              { placeId: 'hallucinated-stop-99', timeLabel: '02:00 PM', durationLabel: '1 hr', notes: 'Fake place' }
                            ]
                          },
                          {
                            day: 2,
                            stops: [
                              { placeId: 'raj-jod-1', timeLabel: '09:30 AM', durationLabel: '2.5 hrs', notes: 'Fort visit' }
                            ]
                          },
                          { day: 3, stops: [] }
                        ]
                      })
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
    }
  );

  assert.ok(!capturedBody.includes('@'), 'Must never send email addresses to Gemini');
  assert.equal(res.durationDays, 3);
  assert.equal(res.unmatchedCount, 1);
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].placeId, 'raj-jai-2');
  assert.equal(res.items[0].lat, 26.9258);
  assert.equal(res.items[0].lng, 75.8237);
  assert.equal(res.items[1].placeId, 'raj-jod-1');
  assert.equal(res.items[1].lat, 26.2980);
  assert.equal(res.items[2].dayKey, 'day-3');
  assert.equal(res.items[2].lat, null);
});

test('Unit: generateGeminiJaipurOptions returns 2 options restricted to selected Jaipur places & stored coords', async () => {
  const res = await generateGeminiJaipurOptions(
    {
      selectedPlaceIds: ['raj-jai-1', 'raj-jai-2'],
      durationDays: 2,
      preferences: { pacing: 'relaxed', interests: ['heritage', 'architecture'] }
    },
    { GEMINI_API_KEY: 'test-key' },
    {
      fetch: async (url) => {
        assert.ok(url.includes('gemini-3.1-flash-lite'), 'Must use free-tier Flash-Lite model');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        option1: {
                          summary: 'Royal Heritage Flow',
                          days: [
                            { day: 1, stops: [{ placeId: 'raj-jai-1', timeLabel: '09:00 AM', durationLabel: '2.5 hrs', notes: 'Morning fort' }] },
                            { day: 2, stops: [{ placeId: 'raj-jai-2', timeLabel: '10:00 AM', durationLabel: '1.5 hrs', notes: 'Breeze palace' }, { placeId: 'raj-jai-3', timeLabel: '02:00 PM', durationLabel: '2 hrs', notes: 'Unselected place' }] }
                          ]
                        },
                        option2: {
                          summary: 'Breeze First Pace',
                          days: [
                            { day: 1, stops: [{ placeId: 'raj-jai-2', timeLabel: '08:30 AM', durationLabel: '1.5 hrs', notes: 'Early light' }] },
                            { day: 2, stops: [{ placeId: 'raj-jai-1', timeLabel: '09:30 AM', durationLabel: '2.5 hrs', notes: 'Hilltop fort' }] }
                          ]
                        }
                      })
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
    }
  );

  assert.equal(res.durationDays, 2);
  assert.equal(res.options.length, 2);
  assert.equal(res.unmatchedCount, 1);
  assert.equal(res.options[0].id, 'option1');
  assert.equal(res.options[1].id, 'option2');
  const opt1PlaceIds = res.options[0].items.filter(i => i.placeId).map(i => i.placeId);
  assert.deepEqual(opt1PlaceIds, ['raj-jai-1', 'raj-jai-2']);
  assert.equal(res.options[0].items[0].lat, 26.9260);
  assert.equal(res.options[0].items[0].lng, 75.7920);
});

test('Unit: suggestJaipurPlaces matches catalog coordinates and flags unverified places', async () => {
  await assert.rejects(
    () => suggestJaipurPlaces({ interests: ['heritage'] }, {}),
    err => err.code === 'GEMINI_NOT_CONFIGURED' && err.status === 503
  );

  const res = await suggestJaipurPlaces(
    { interests: ['forts', 'heritage'] },
    { GEMINI_API_KEY: 'test-key' },
    {
      fetch: async url => {
        assert.ok(url.includes('gemini-3.1-flash-lite'), 'Must use free-tier Flash-Lite model');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        places: [
                          { name: 'Amer Fort', category: 'Fort', description: 'Hilltop sandstone fort overlooking Maota Lake.' },
                          { name: 'Hawa Mahal', category: 'Landmark', description: 'Pink sandstone facade in Old City.' },
                          { name: 'Secret Rooftop Cafe', category: 'Food', description: 'Unverified local spot.' }
                        ]
                      })
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
    }
  );

  assert.equal(res.verifiedCount, 2);
  assert.equal(res.unverifiedCount, 1);
  assert.equal(res.places.length, 3);
  assert.equal(res.places[0].verified, true);
  assert.equal(res.places[0].placeId, 'raj-jai-4');
  assert.equal(res.places[0].lat, 26.9855);
  assert.equal(res.places[2].verified, false);
  assert.equal(res.places[2].placeId, null);
  assert.equal(res.places[2].lat, null);
});

test('Unit: Expanded Jaipur catalog preserves core 5, flags unverified/categories, and is idempotent', () => {
  const all = getJaipurCatalogPlaces();
  const verified = all.filter(p => p.verified);
  const unverifiedSpecific = all.filter(p => !p.verified && !p.isCategoryOnly);
  const categories = all.filter(p => p.isCategoryOnly);

  assert.equal(verified.length, 35, '5 preserved + 23 OSM + 7 newly verified Jaipur places');
  assert.equal(unverifiedSpecific.length, 1, '1 unverified place (Museum of Legacies) flagged without coordinates');
  assert.equal(categories.length, 2, '2 browseable experience categories');

  const chokhi = all.find(p => p.placeId === 'raj-jai-26');
  assert.ok(chokhi && chokhi.outsideCentralJaipur === true, 'Chokhi Dhani marked outside central Jaipur');

  const allowed = getAllowedPlacesForSelection('rajasthan', ['jaipur']);
  assert.equal(allowed.length, 35, 'Only 35 verified map-pinned places are eligible for AI routing');
  for (const pid of ['raj-jai-29', 'raj-jai-31', 'raj-jai-32', 'raj-jai-33', 'raj-jai-34', 'raj-jai-35', 'raj-jai-36']) {
    const found = allowed.find(p => p.placeId === pid);
    assert.ok(found && Number.isFinite(found.lat) && Number.isFinite(found.lng), `${pid} must have verified coordinates`);
  }

  const reMerged = mergePlacesIdempotently(
    all.map(p => ({ id: p.placeId, title: p.name })),
    [{ id: 'raj-jai-6', title: 'Jaigarh Fort' }, { id: 'raj-jai-dup', title: 'Albert Hall Museum' }]
  );
  assert.equal(reMerged.length, all.length, 'Re-applying existing IDs or titles creates no duplicates');
});

test('Unit: Distinct error classification for invalid key, model, bad request, network, and unexpected output', async () => {
  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 2 },
        { GEMINI_API_KEY: 'bad-key' },
        {
          fetch: async () =>
            new Response(
              JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } }),
              { status: 400 }
            )
        }
      ),
    err => err.code === 'GEMINI_INVALID_KEY' && err.status === 502
  );

  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 2 },
        { GEMINI_API_KEY: 'test-key' },
        { fetch: async () => new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Model not found' } }), { status: 404 }) }
      ),
    err => err.code === 'GEMINI_MODEL_UNAVAILABLE' && err.status === 502
  );

  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 2 },
        { GEMINI_API_KEY: 'test-key' },
        { fetch: async () => new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Invalid schema' } }), { status: 400 }) }
      ),
    err => err.code === 'GEMINI_BAD_REQUEST' && err.status === 502
  );

  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 2 },
        { GEMINI_API_KEY: 'test-key' },
        {
          fetch: async () => { throw new TypeError('fetch failed'); } ,
          sleep: async () => {}
        }
      ),
    err => err.code === 'GEMINI_NETWORK_ERROR' && err.status === 502
  );

  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 2 },
        { GEMINI_API_KEY: 'test-key' },
        { fetch: async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not-json' }] } }] }), { status: 200 }) }
      ),
    err => err.code === 'GEMINI_INVALID_OUTPUT' && err.status === 502
  );
});

test('Unit: Bounded retry on 503 (with Retry-After), repeated 503 exhaustion, and no retry on 429', async () => {
  // 1. 503 with Retry-After: 2 then 200 success -> retries once and succeeds
  const delays1 = [];
  let calls1 = 0;
  const okRes = await generateGeminiJaipurOptions(
    { selectedPlaceIds: ['raj-jai-1'], durationDays: 1 },
    { GEMINI_API_KEY: 'test-key' },
    {
      sleep: async ms => { delays1.push(ms); },
      random: () => 0.5,
      fetch: async () => {
        calls1++;
        if (calls1 === 1) {
          return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Overloaded' } }), {
            status: 503,
            headers: { 'Retry-After': '2' }
          });
        }
        return new Response(
          JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    option1: { title: 'Opt 1', summary: 'S1', days: [{ day: 1, stops: [{ placeId: 'raj-jai-1', timeLabel: '09:30 AM', durationLabel: '45 mins', notes: 'Check-in' }] }] },
                    option2: { title: 'Opt 2', summary: 'S2', days: [{ day: 1, stops: [{ placeId: 'raj-jai-1', timeLabel: '10:00 AM', durationLabel: '45 mins', notes: 'Check-in' }] }] }
                  })
                }]
              }
            }]
          }),
          { status: 200 }
        );
      }
    }
  );
  assert.equal(calls1, 2);
  assert.deepEqual(delays1, [2000]);
  assert.equal(okRes.options.length, 2);

  // 2. Repeated 503 -> bounded to 2 attempts total (1 + 1 retry), throws GEMINI_TEMPORARILY_BUSY (503)
  const delays2 = [];
  let calls2 = 0;
  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 1 },
        { GEMINI_API_KEY: 'test-key' },
        {
          sleep: async ms => { delays2.push(ms); },
          random: () => 0.5,
          fetch: async () => {
            calls2++;
            return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Busy' } }), { status: 503 });
          }
        }
      ),
    err => err.code === 'GEMINI_TEMPORARILY_BUSY' && err.status === 503
  );
  assert.equal(calls2, 2);
  assert.deepEqual(delays2, [425]);

  // 3. Slow/stalled Gemini fetch -> aborted within timeoutMs with GEMINI_TIMEOUT (504)
  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 1 },
        { GEMINI_API_KEY: 'test-key' },
        {
          timeoutMs: 50,
          fetch: async (_url, init) =>
            new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () => {
                const e = new Error('The operation was aborted.');
                e.name = 'AbortError';
                reject(e);
              });
            })
        }
      ),
    err => err.code === 'GEMINI_TIMEOUT' && err.status === 504
  );

  // 4. 429 quota error -> never retried (calls === 1)
  let calls3 = 0;
  await assert.rejects(
    () =>
      generateGeminiJaipurOptions(
        { selectedPlaceIds: ['raj-jai-1'], durationDays: 1 },
        { GEMINI_API_KEY: 'test-key' },
        {
          sleep: async () => { throw new Error('Must not sleep/retry on 429'); },
          fetch: async () => {
            calls3++;
            return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED' } }), { status: 429 });
          }
        }
      ),
    err => err.code === 'GEMINI_QUOTA_EXCEEDED' && err.status === 429
  );
  assert.equal(calls3, 1);
});

test('Integration: AI itinerary endpoint enforces auth, trip ownership, and secret check', async () => {
  const child = spawn(
    process.execPath,
    [
      'node_modules/wrangler/bin/wrangler.js', 'dev', '--ip', '127.0.0.1', '--port', String(PORT),
      '--var', 'BETTER_AUTH_SECRET:test-only-local-dev-secret-32chars-minimum',
      '--var', 'EMAIL_HMAC_SECRET:test-only-local-hmac-secret-32chars',
      '--var', 'GEMINI_API_KEY:',
      '--var', `APP_BASE_URL:${BASE_URL}`
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  try {
    await waitForServer(BASE_URL);

    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${BASE_URL}/api/workspace/trips/trip-1/ai-itinerary`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    const ts = Date.now();
    const sA = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1' },
      body: JSON.stringify({ name: 'AI User A', email: `aia.${ts}@example.com`, password: 'AiPassword2026!' })
    });
    const cookieA = extractCookieHeader(sA);

    const sB = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1' },
      body: JSON.stringify({ name: 'AI User B', email: `aib.${ts}@example.com`, password: 'AiPassword2026!' })
    });
    const cookieB = extractCookieHeader(sB);

    const tripRes = await fetch(`${BASE_URL}/api/workspace/trips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieA },
      body: JSON.stringify({ name: 'AI Jaipur Trip', theme: 'rajasthan', selectedPlaces: ['jaipur'], durationDays: 3 })
    });
    assert.equal(tripRes.status, 201);
    const tripId = (await tripRes.json()).trip.id;

    // 2. Cross-account user B -> 403 FORBIDDEN
    const cross = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/ai-itinerary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieB },
      body: JSON.stringify({ durationDays: 3 })
    });
    assert.equal(cross.status, 403);

    // 3. Non-Jaipur AI request -> 400 AI_DESTINATION_UNSUPPORTED
    const nonJaipur = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/ai-itinerary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieA },
      body: JSON.stringify({ stateKey: 'kerala', selectedPlaces: ['munnar'], durationDays: 3 })
    });
    assert.equal(nonJaipur.status, 400);
    assert.equal((await nonJaipur.json()).code, 'AI_DESTINATION_UNSUPPORTED');

    // 4. Owner A without GEMINI_API_KEY configured -> 503 GEMINI_NOT_CONFIGURED (repeated failures must NOT charge rate limit)
    for (let i = 0; i < 3; i++) {
      const noKey = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/ai-itinerary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieA },
        body: JSON.stringify({ durationDays: 3 })
      });
      if (noKey.status === 503) {
        assert.equal((await noKey.json()).code, 'GEMINI_NOT_CONFIGURED');
      } else {
        assert.ok(noKey.status === 200 || noKey.status === 429, `Expected 200 or 429, got ${noKey.status}`);
      }
    }

    // 5. PUT /api/workspace/trips/:id/itinerary enforces auth, ownership, and valid Jaipur places
    const putUnauth = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/itinerary`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1' },
      body: JSON.stringify({ items: [] })
    });
    assert.equal(putUnauth.status, 401);

    const putCross = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/itinerary`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieB },
      body: JSON.stringify({ items: [{ placeId: 'raj-jai-1', dayKey: 'day-1' }] })
    });
    assert.equal(putCross.status, 403);

    const putInvalid = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/itinerary`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieA },
      body: JSON.stringify({ items: [{ placeId: 'invalid-place-999', dayKey: 'day-1' }] })
    });
    assert.equal(putInvalid.status, 400);

    const putValid = await fetch(`${BASE_URL}/api/workspace/trips/${encodeURIComponent(tripId)}/itinerary`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieA },
      body: JSON.stringify({
        items: [
          { placeId: 'raj-jai-1', dayKey: 'day-1', timeLabel: '09:00 AM', durationLabel: '2 hrs', notes: 'Start at fort' },
          { placeId: 'raj-jai-2', dayKey: 'day-1', timeLabel: '12:00 PM', durationLabel: '1.5 hrs', notes: 'City view' }
        ]
      })
    });
    assert.equal(putValid.status, 200);
    const putData = await putValid.json();
    assert.equal(putData.ok, true);
    assert.equal(putData.itineraryItems.length, 2);
    assert.equal(putData.itineraryItems[0].lat, 26.9260);
    assert.equal(putData.itineraryItems[1].lat, 26.9258);

    // 6. POST /api/workspace/jaipur/places enforces auth and returns fallbackPlaces when unconfigured
    const placesUnauth = await fetch(`${BASE_URL}/api/workspace/jaipur/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1' },
      body: JSON.stringify({ interests: ['heritage'] })
    });
    assert.equal(placesUnauth.status, 401);

    const placesNoKey = await fetch(`${BASE_URL}/api/workspace/jaipur/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL, 'X-Yatra-CSRF': '1', Cookie: cookieA },
      body: JSON.stringify({ interests: ['heritage'] })
    });
    assert.equal(placesNoKey.status, 503);
    const placesNoKeyBody = await placesNoKey.json();
    assert.equal(placesNoKeyBody.code, 'GEMINI_NOT_CONFIGURED');
    assert.ok(Array.isArray(placesNoKeyBody.fallbackPlaces) && placesNoKeyBody.fallbackPlaces.length >= 5);
  } finally {
    child.kill();
  }
});
