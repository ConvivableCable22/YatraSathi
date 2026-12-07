/**
 * YatraSathi — Secure Server-Side Gemini AI Itinerary Generator (Free Tier Only)
 *
 * Security & privacy invariants:
 * - Uses env.GEMINI_API_KEY exclusively on the server (never logged or returned).
 * - Uses free-tier gemini-3.1-flash-lite only (no paid fallback, no billing enabled).
 * - Sends ONLY non-PII trip inputs (state, destination labels, duration, preferences, allowed place IDs).
 * - Never trusts coordinates from Gemini; maps every stop to YatraSathi's verified place catalog.
 */

import {
  findVerifiedPlaceById,
  getAllowedPlacesForSelection,
  matchJaipurPlaceByName,
  validateStateAndDestinations
} from './destinations.mjs';

const GEMINI_FREE_MODEL = 'gemini-3.1-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_FREE_MODEL}:generateContent`;

function sanitizeGeminiErrorMessage(msg) {
  return String(msg || '')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted-key]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[redacted]')
    .trim()
    .slice(0, 180);
}

const MAX_TRANSIENT_RETRIES = 1;
const GEMINI_TOTAL_BUDGET_MS = 14000;

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const trimmed = String(headerVal).trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(2000, Math.round(secs * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(2000, dateMs - Date.now()));
  }
  return 0;
}

async function callGeminiJson({ promptText, responseSchema, temperature = 0.3, maxOutputTokens = 2048, contextLabel = 'gemini' }, env, deps = {}) {
  const fetchImpl = deps.fetch || fetch;
  const sleepFn = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const randomFn = deps.random || Math.random;
  const budgetMs = Number.isFinite(deps.timeoutMs) ? deps.timeoutMs : GEMINI_TOTAL_BUDGET_MS;
  const deadline = Date.now() + budgetMs;

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      const err = new Error('Gemini took too long to respond. Please retry or use Customize Your Own.');
      err.code = 'GEMINI_TIMEOUT';
      err.status = 504;
      throw err;
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), remainingMs) : null;
    const apiKey = String(env?.GEMINI_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    let resp;
    try {
      resp = await fetchImpl(`${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller ? controller.signal : undefined,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: promptText }] }],
          generationConfig: {
            temperature,
            maxOutputTokens,
            responseMimeType: 'application/json',
            responseSchema,
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      });
    } catch (netErr) {
      if (timer) clearTimeout(timer);
      if (netErr?.name === 'AbortError') {
        console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: 504, code: 'GEMINI_TIMEOUT' }));
        const err = new Error('Gemini took too long to respond. Please retry or use Customize Your Own.');
        err.code = 'GEMINI_TIMEOUT';
        err.status = 504;
        throw err;
      }
      console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: 0, code: 'GEMINI_NETWORK_ERROR', error: sanitizeGeminiErrorMessage(netErr?.message) }));
      const leftAfterErr = deadline - Date.now();
      if (attempt < MAX_TRANSIENT_RETRIES && leftAfterErr > 1200) {
        const delayMs = Math.min(leftAfterErr - 500, 350 * (2 ** attempt) + Math.floor(randomFn() * 150));
        if (delayMs > 0) await sleepFn(delayMs);
        continue;
      }
      const err = new Error('Network error reaching Google Gemini. Check your connection or use Customize Your Own.');
      err.code = 'GEMINI_NETWORK_ERROR';
      err.status = 502;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }

    const rawJson = await resp.json().catch(() => null);
    const apiStatus = String(rawJson?.error?.status || '');
    const apiMessage = sanitizeGeminiErrorMessage(rawJson?.error?.message || '');
    const errorDetails = Array.isArray(rawJson?.error?.details) ? rawJson.error.details : [];
    const hasInvalidKeyReason =
      errorDetails.some(d => d?.reason === 'API_KEY_INVALID') ||
      /api\s*key/i.test(apiMessage);

    if (resp.status === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
      console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: resp.status, apiStatus, code: 'GEMINI_QUOTA_EXCEEDED' }));
      const err = new Error('Gemini free-tier quota or rate limit reached. Please retry shortly or use Customize Your Own.');
      err.code = 'GEMINI_QUOTA_EXCEEDED';
      err.status = 429;
      throw err;
    }

    if (resp.status === 503 || apiStatus === 'UNAVAILABLE') {
      console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: resp.status, apiStatus: apiStatus || 'UNAVAILABLE', code: 'GEMINI_TEMPORARILY_BUSY' }));
      const retryAfterHeader = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('retry-after') : null;
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
      const delayMs = retryAfterMs > 0 ? retryAfterMs : (350 * (2 ** attempt) + Math.floor(randomFn() * 150));
      const leftAfter503 = deadline - Date.now();
      if (attempt < MAX_TRANSIENT_RETRIES && leftAfter503 > delayMs + 1000) {
        await sleepFn(delayMs);
        continue;
      }
      const err = new Error('Gemini is temporarily busy. Please retry in a moment or use Customize Your Own.');
      err.code = 'GEMINI_TEMPORARILY_BUSY';
      err.status = 503;
      throw err;
    }

    if (!resp.ok || !rawJson) {
      let code = 'GEMINI_UPSTREAM_ERROR';
      let message = `Gemini service returned HTTP ${resp.status}. Please retry or use Customize Your Own.`;

      if (resp.status === 401 || resp.status === 403 || apiStatus === 'UNAUTHENTICATED' || apiStatus === 'PERMISSION_DENIED' || hasInvalidKeyReason) {
        code = 'GEMINI_INVALID_KEY';
        message = 'The configured Gemini API key was rejected by Google AI. Verify GEMINI_API_KEY or use Customize Your Own.';
      } else if (resp.status === 404 || apiStatus === 'NOT_FOUND') {
        code = 'GEMINI_MODEL_UNAVAILABLE';
        message = `Gemini model "${GEMINI_FREE_MODEL}" was not found or is unavailable. Please use Customize Your Own.`;
      } else if (resp.status === 400 || apiStatus === 'INVALID_ARGUMENT') {
        code = 'GEMINI_BAD_REQUEST';
        message = 'Gemini rejected the request format. Please retry or use Customize Your Own.';
      }

      console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: resp.status, apiStatus: apiStatus || null, code, apiMessage: apiMessage || null }));
      const err = new Error(message);
      err.code = code;
      err.status = 502;
      throw err;
    }

    const textPart = rawJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!textPart) {
      const finishReason = rawJson?.candidates?.[0]?.finishReason || 'EMPTY';
      console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: resp.status, code: 'GEMINI_INVALID_OUTPUT', finishReason }));
      const err = new Error('Gemini returned an empty or unexpected response. Please retry or use Customize Your Own.');
      err.code = 'GEMINI_INVALID_OUTPUT';
      err.status = 502;
      throw err;
    }

    try {
      return JSON.parse(textPart);
    } catch {
      console.warn('[Gemini]', JSON.stringify({ context: contextLabel, model: GEMINI_FREE_MODEL, attempt: attempt + 1, status: resp.status, code: 'GEMINI_INVALID_OUTPUT', parseError: true }));
      const err = new Error('Gemini returned an invalid JSON format. Please retry or use Customize Your Own.');
      err.code = 'GEMINI_INVALID_OUTPUT';
      err.status = 502;
      throw err;
    }
  }
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    days: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          day: { type: 'INTEGER' },
          stops: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                placeId: { type: 'STRING' },
                timeLabel: { type: 'STRING' },
                durationLabel: { type: 'STRING' },
                notes: { type: 'STRING' }
              },
              required: ['placeId', 'timeLabel', 'durationLabel', 'notes']
            }
          }
        },
        required: ['day', 'stops']
      }
    }
  },
  required: ['days']
};

export async function generateGeminiItinerary({ stateKey, destinationIds, durationDays, preferences = {} }, env, deps = {}) {
  if (!env || !env.GEMINI_API_KEY) {
    const err = new Error('Gemini AI itinerary generation is not configured on the Worker yet.');
    err.code = 'GEMINI_NOT_CONFIGURED';
    err.status = 503;
    throw err;
  }

  const validation = validateStateAndDestinations(stateKey, destinationIds);
  if (!validation.ok) {
    const err = new Error(validation.message);
    err.code = validation.code;
    err.status = 400;
    throw err;
  }

  const daysCount = Math.max(1, Math.min(14, Math.round(Number(durationDays) || 3)));
  const allowedPlaces = getAllowedPlacesForSelection(stateKey, validation.destinationIds);
  if (allowedPlaces.length === 0) {
    const err = new Error('No curated places are available for the selected destinations.');
    err.code = 'NO_PLACES_AVAILABLE';
    err.status = 400;
    throw err;
  }

  const pacing = ['relaxed', 'active', 'slow'].includes(preferences.pacing) ? preferences.pacing : 'relaxed';
  const budgetPref = ['budget', 'balanced', 'comfort'].includes(preferences.budgetPref) ? preferences.budgetPref : 'balanced';
  const interests = Array.isArray(preferences.interests)
    ? preferences.interests.map(i => String(i).trim().slice(0, 24)).filter(Boolean).slice(0, 5)
    : ['heritage', 'food'];

  // Non-PII prompt only
  const promptPayload = {
    state: validation.stateDef.label,
    destinations: validation.destinationIds.map(id => validation.stateDef.destinations[id].label),
    durationDays: daysCount,
    preferences: { pacing, budgetPref, interests },
    allowedPlaces: allowedPlaces.map(p => ({
      placeId: p.placeId,
      destination: p.destinationLabel,
      title: p.title,
      location: p.location
    }))
  };

  const systemPrompt = [
    'You are a travel itinerary organizer for India.',
    `Create a ${daysCount}-day itinerary covering the selected destinations in ${validation.stateDef.label}.`,
    'RULES:',
    '1. Use ONLY placeId values from allowedPlaces. Never invent places, IDs, or coordinates.',
    '2. Return exactly the requested number of days (day 1 through day N).',
    '3. Do not include live prices, real-time transit times, or availability claims.',
    '4. If there are fewer unique places than needed for all days, leave extra days with an empty stops array rather than repeating or inventing places.'
  ].join('\n');

  const parsed = await callGeminiJson(
    {
      promptText: `${systemPrompt}\n\nTrip request:\n${JSON.stringify(promptPayload)}`,
      responseSchema: RESPONSE_SCHEMA,
      temperature: 0.3,
      maxOutputTokens: 2048,
      contextLabel: 'itinerary_single'
    },
    env,
    deps
  );

  if (!parsed || !Array.isArray(parsed.days)) {
    const err = new Error('Gemini itinerary output is missing day entries.');
    err.code = 'GEMINI_INVALID_OUTPUT';
    err.status = 502;
    throw err;
  }

  const dayMap = new Map();
  for (const entry of parsed.days) {
    const d = Math.round(Number(entry?.day));
    if (d >= 1 && d <= daysCount && !dayMap.has(d)) {
      dayMap.set(d, Array.isArray(entry.stops) ? entry.stops : []);
    }
  }

  const items = [];
  let unmatchedCount = 0;

  for (let dayNum = 1; dayNum <= daysCount; dayNum++) {
    const dayKey = `day-${dayNum}`;
    const rawStops = dayMap.get(dayNum) || [];
    let addedForDay = 0;

    for (const rawStop of rawStops.slice(0, 5)) {
      const verified = findVerifiedPlaceById(stateKey, validation.destinationIds, rawStop?.placeId);
      if (!verified || !Number.isFinite(verified.lat) || !Number.isFinite(verified.lng)) {
        unmatchedCount++;
        continue;
      }
      items.push({
        placeId: verified.placeId,
        dayKey,
        timeLabel: String(rawStop.timeLabel || verified.timeLabel).trim().slice(0, 32) || verified.timeLabel,
        durationLabel: String(rawStop.durationLabel || verified.durationLabel).trim().slice(0, 32) || verified.durationLabel,
        title: verified.title,
        location: verified.location,
        notes: `AI suggestion (verify locally): ${String(rawStop.notes || verified.notes).trim().slice(0, 280)}`,
        estimatedCostPaise: verified.estimatedCostPaise,
        lat: verified.lat,
        lng: verified.lng
      });
      addedForDay++;
    }

    if (addedForDay === 0) {
      const destLabel = validation.stateDef.destinations[validation.destinationIds[(dayNum - 1) % validation.destinationIds.length]].label;
      items.push({
        placeId: null,
        dayKey,
        timeLabel: '10:00 AM',
        durationLabel: 'Flexible',
        title: `Open Exploration Day — ${destLabel}`,
        location: `${destLabel}, ${validation.stateDef.label}`,
        notes: 'AI suggestion: open day for rest or adding your own custom stops.',
        estimatedCostPaise: 0,
        lat: null,
        lng: null
      });
    }
  }

  return {
    items,
    unmatchedCount,
    model: GEMINI_FREE_MODEL,
    durationDays: daysCount
  };
}

const COMPACT_OPTION_DAYS_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      day: { type: 'INTEGER' },
      placeIds: {
        type: 'ARRAY',
        items: { type: 'STRING' }
      }
    },
    required: ['day', 'placeIds']
  }
};

const TWO_OPTION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    option1: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' },
        summary: { type: 'STRING' },
        days: COMPACT_OPTION_DAYS_SCHEMA
      },
      required: ['title', 'summary', 'days']
    },
    option2: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' },
        summary: { type: 'STRING' },
        days: COMPACT_OPTION_DAYS_SCHEMA
      },
      required: ['title', 'summary', 'days']
    }
  },
  required: ['option1', 'option2']
};

export async function generateGeminiJaipurOptions({ selectedPlaceIds, durationDays, preferences = {} }, env, deps = {}) {
  if (!env || !env.GEMINI_API_KEY) {
    const err = new Error('Gemini AI itinerary generation is not configured on the Worker yet.');
    err.code = 'GEMINI_NOT_CONFIGURED';
    err.status = 503;
    throw err;
  }

  const allJaipur = getAllowedPlacesForSelection('rajasthan', ['jaipur']);
  const requestedIds = Array.isArray(selectedPlaceIds)
    ? [...new Set(selectedPlaceIds.map(id => String(id || '').trim()).filter(Boolean))]
    : [];
  const selectedPlaces = allJaipur.filter(p => requestedIds.includes(p.placeId));

  if (selectedPlaces.length === 0 || selectedPlaces.length !== requestedIds.length) {
    const err = new Error('Select one or more supported Jaipur places before generating an itinerary.');
    err.code = 'INVALID_PLACES';
    err.status = 400;
    throw err;
  }

  const selectedMap = new Map(selectedPlaces.map(p => [p.placeId, p]));
  const daysCount = Math.max(1, Math.min(14, Math.round(Number(durationDays) || 3)));
  const pacing = ['relaxed', 'active', 'slow'].includes(preferences.pacing) ? preferences.pacing : 'relaxed';
  const budgetPref = ['budget', 'balanced', 'comfort'].includes(preferences.budgetPref) ? preferences.budgetPref : 'balanced';
  const interests = Array.isArray(preferences.interests)
    ? preferences.interests.map(i => String(i).trim().slice(0, 24)).filter(Boolean).slice(0, 5)
    : ['heritage'];

  const promptPayload = {
    city: 'Jaipur',
    days: daysCount,
    pace: pacing,
    budget: budgetPref,
    interests,
    places: selectedPlaces.map(p => ({
      id: p.placeId,
      name: p.title,
      cat: p.category || 'Heritage'
    }))
  };

  const systemPrompt = [
    `Create TWO genuinely different ${daysCount}-day Jaipur itineraries using ONLY place IDs from "places".`,
    'option1: Heritage-first morning pace (start early with forts/palaces, distinct title & 1-line summary).',
    'option2: Relaxed sunset & local-experience pace (MUST reorder stops and/or split across days differently from option1, with its own distinct title & 1-line summary).',
    'Rules: option1 and option2 MUST NOT have the same stop order or day grouping; use ONLY ids from places; return days 1..N; leave extra days empty; no coords or extra text.'
  ].join('\n');

  const parsed = await callGeminiJson(
    {
      promptText: `${systemPrompt}\n${JSON.stringify(promptPayload)}`,
      responseSchema: TWO_OPTION_SCHEMA,
      temperature: 0.65,
      maxOutputTokens: 768,
      contextLabel: 'jaipur_two_options'
    },
    env,
    deps
  );

  if (!parsed || !parsed.option1 || !parsed.option2) {
    const err = new Error('Gemini itinerary output is missing Option 1 or Option 2.');
    err.code = 'GEMINI_INVALID_OUTPUT';
    err.status = 502;
    throw err;
  }

  let unmatchedCount = 0;

  function validateOption(rawOpt, optId, fallbackTitle) {
    const dayMap = new Map();
    const rawDays = Array.isArray(rawOpt.days) ? rawOpt.days : [];
    for (const entry of rawDays) {
      const d = Math.round(Number(entry?.day));
      if (d >= 1 && d <= daysCount && !dayMap.has(d)) {
        const list = Array.isArray(entry.placeIds)
          ? entry.placeIds.map(pid => ({ placeId: pid }))
          : (Array.isArray(entry.stops) ? entry.stops : []);
        dayMap.set(d, list);
      }
    }

    const items = [];
    for (let dayNum = 1; dayNum <= daysCount; dayNum++) {
      const dayKey = `day-${dayNum}`;
      const rawStops = dayMap.get(dayNum) || [];
      let addedForDay = 0;

      for (const rawStop of rawStops.slice(0, 5)) {
        const verified = selectedMap.get(String(rawStop?.placeId || '').trim());
        if (!verified || !Number.isFinite(verified.lat) || !Number.isFinite(verified.lng)) {
          unmatchedCount++;
          continue;
        }
        items.push({
          placeId: verified.placeId,
          dayKey,
          timeLabel: String(rawStop.timeLabel || verified.timeLabel).trim().slice(0, 32) || verified.timeLabel,
          durationLabel: String(rawStop.durationLabel || verified.durationLabel).trim().slice(0, 32) || verified.durationLabel,
          title: verified.title,
          location: verified.location,
          notes: `AI suggestion (verify locally): ${String(rawStop.notes || verified.notes).trim().slice(0, 260)}`,
          estimatedCostPaise: verified.estimatedCostPaise,
          lat: verified.lat,
          lng: verified.lng
        });
        addedForDay++;
      }

      if (addedForDay === 0) {
        items.push({
          placeId: null,
          dayKey,
          timeLabel: '10:00 AM',
          durationLabel: 'Flexible',
          title: 'Open Exploration Day — Jaipur',
          location: 'Jaipur, Rajasthan',
          notes: 'AI suggestion: open day for rest or adding your own custom stops.',
          estimatedCostPaise: 0,
          lat: null,
          lng: null
        });
      }
    }

    return {
      id: optId,
      title: String(rawOpt.title || fallbackTitle).trim().slice(0, 80) || fallbackTitle,
      summary: String(rawOpt.summary || 'AI-generated Jaipur itinerary suggestion.').trim().slice(0, 200),
      items
    };
  }

  const option1 = validateOption(parsed.option1, 'option1', 'Option 1 / Route A — Heritage Morning Pace');
  const option2 = validateOption(parsed.option2, 'option2', 'Option 2 / Route B — Relaxed Sunset & Local Pace');

  const sig = opt => (opt.items || []).map(i => `${i.dayKey}:${i.placeId || i.title}`).join('|');
  if (sig(option1) === sig(option2)) {
    const realStops = (option2.items || []).filter(i => i.placeId !== null);
    if (realStops.length >= 2) {
      const reordered = realStops.slice().reverse();
      const altTimes = ['11:00 AM', '01:30 PM', '04:00 PM', '06:00 PM', '07:30 PM'];
      const rebuilt = [];
      const perDay = Math.max(1, Math.ceil(reordered.length / daysCount));
      let cursor = 0;
      for (let d = 1; d <= daysCount; d++) {
        const dayKey = `day-${d}`;
        const slice = reordered.slice(cursor, cursor + perDay);
        cursor += perDay;
        if (slice.length > 0) {
          slice.forEach((st, idx) => {
            rebuilt.push({
              ...st,
              dayKey,
              timeLabel: altTimes[idx % altTimes.length]
            });
          });
        } else {
          rebuilt.push({
            placeId: null,
            dayKey,
            timeLabel: '10:00 AM',
            durationLabel: 'Flexible',
            title: 'Open Exploration Day — Jaipur',
            location: 'Jaipur, Rajasthan',
            notes: 'AI suggestion: open day for rest or adding your own custom stops.',
            estimatedCostPaise: 0,
            lat: null,
            lng: null
          });
        }
      }
      option2.items = rebuilt;
    } else if (realStops.length === 1 && daysCount >= 2) {
      const targetDay = realStops[0].dayKey === 'day-1' ? 'day-2' : 'day-1';
      const rebuilt = [];
      for (let d = 1; d <= daysCount; d++) {
        const dayKey = `day-${d}`;
        if (dayKey === targetDay) {
          rebuilt.push({ ...realStops[0], dayKey, timeLabel: '04:30 PM' });
        } else {
          rebuilt.push({
            placeId: null,
            dayKey,
            timeLabel: '10:00 AM',
            durationLabel: 'Flexible',
            title: 'Open Exploration Day — Jaipur',
            location: 'Jaipur, Rajasthan',
            notes: 'AI suggestion: open day for rest or adding your own custom stops.',
            estimatedCostPaise: 0,
            lat: null,
            lng: null
          });
        }
      }
      option2.items = rebuilt;
    }
    if (option2.title === option1.title) {
      option2.title = 'Option 2 / Route B — Relaxed Sunset & Local Pace';
    }
    if (option2.summary === option1.summary) {
      option2.summary = 'Alternative relaxed pace with reordered stops and late-afternoon highlights.';
    }
  }

  return {
    options: [option1, option2],
    unmatchedCount,
    model: GEMINI_FREE_MODEL,
    durationDays: daysCount
  };
}

const JAIPUR_PLACES_SCHEMA = {
  type: 'OBJECT',
  properties: {
    places: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          category: { type: 'STRING' },
          description: { type: 'STRING' }
        },
        required: ['name', 'category', 'description']
      }
    }
  },
  required: ['places']
};

export async function suggestJaipurPlaces({ interests = [] } = {}, env, deps = {}) {
  if (!env || !env.GEMINI_API_KEY) {
    const err = new Error('Gemini AI place suggestions are not configured on the Worker yet.');
    err.code = 'GEMINI_NOT_CONFIGURED';
    err.status = 503;
    throw err;
  }

  const cleanInterests = Array.isArray(interests)
    ? interests.map(i => String(i).trim().slice(0, 24)).filter(Boolean).slice(0, 5)
    : ['heritage'];

  const promptPayload = {
    destination: 'Jaipur, Rajasthan, India',
    interests: cleanInterests.length ? cleanInterests : ['heritage']
  };

  const systemPrompt = [
    'You are a travel assistant for Jaipur, India.',
    'Suggest 5 to 7 well-known places to visit in Jaipur matching the requested interests.',
    'For each place, provide its name, category (e.g. Fort, Palace, Observatory, Bazaar, Heritage Stay), and a short 1-sentence description.',
    'STRICT RULES:',
    '1. Do NOT output coordinates, latitude, longitude, prices, or opening hours.',
    '2. Include classic Jaipur landmarks such as Amer Fort, City Palace & Jantar Mantar, Hawa Mahal, and Nahargarh Fort when relevant.'
  ].join('\n');

  const parsed = await callGeminiJson(
    {
      promptText: `${systemPrompt}\n\nPreferences:\n${JSON.stringify(promptPayload)}`,
      responseSchema: JAIPUR_PLACES_SCHEMA,
      temperature: 0.3,
      maxOutputTokens: 1536,
      contextLabel: 'jaipur_place_suggestions'
    },
    env,
    deps
  );

  const rawPlaces = Array.isArray(parsed?.places) ? parsed.places.slice(0, 10) : [];
  const seenPlaceIds = new Set();
  const seenNames = new Set();
  const places = [];
  let verifiedCount = 0;
  let unverifiedCount = 0;

  for (const raw of rawPlaces) {
    const rawName = String(raw?.name || '').trim().slice(0, 100);
    if (!rawName) continue;
    const normKey = rawName.toLowerCase();
    if (seenNames.has(normKey)) continue;
    seenNames.add(normKey);

    const category = String(raw?.category || 'Landmark').trim().slice(0, 48) || 'Landmark';
    const description = String(raw?.description || '').trim().slice(0, 200);
    const matched = matchJaipurPlaceByName(rawName);

    if (matched && !seenPlaceIds.has(matched.placeId)) {
      seenPlaceIds.add(matched.placeId);
      verifiedCount++;
      places.push({
        placeId: matched.placeId,
        name: matched.title,
        suggestedName: rawName,
        category,
        description,
        location: matched.location,
        lat: matched.lat,
        lng: matched.lng,
        verified: true
      });
    } else if (!matched) {
      unverifiedCount++;
      places.push({
        placeId: null,
        name: rawName,
        suggestedName: rawName,
        category,
        description,
        location: 'Jaipur, Rajasthan',
        lat: null,
        lng: null,
        verified: false
      });
    }
  }

  return {
    places,
    verifiedCount,
    unverifiedCount,
    model: GEMINI_FREE_MODEL
  };
}
