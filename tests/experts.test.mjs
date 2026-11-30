import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAllExperts,
  searchExperts,
  maskPhoneNumbers,
  createQuoteRequest,
  generateSimulatedQuotesForRequest,
  acceptQuoteAndCreateBooking,
  submitExpertReview,
  submitExpertReport,
  getReports,
  submitExpertApplication,
  approveExpertApplication,
} from '../booking/experts/expertService.js';
import { getTodayISTDateString } from '../booking/flightService.js';

test('seeded experts cover 20+ experts across 8+ Indian cities', () => {
  const all = getAllExperts();
  assert.ok(all.length >= 20);
  const cities = new Set(all.map(e => e.city));
  assert.ok(cities.size >= 8);
});

test('searchExperts filters by city, category, and verifiedOnly', () => {
  const jaipurGuides = searchExperts({ city: 'Jaipur', category: 'Local Guides', verifiedOnly: true });
  assert.ok(jaipurGuides.length >= 1);
  assert.ok(jaipurGuides.every(e => e.city === 'Jaipur' && e.category === 'Local Guides' && e.verified));
});

test('maskPhoneNumbers hides Indian phone numbers until quote is accepted', () => {
  const raw = 'Call me at +91 98290 44112 or 9811055410 anytime.';
  const masked = maskPhoneNumbers(raw, false);
  assert.equal(masked.includes('98290'), false);
  assert.equal(masked.includes('9811055410'), false);
  assert.ok(masked.includes('[Phone hidden until quote accepted]'));

  const unmasked = maskPhoneNumbers(raw, true);
  assert.equal(unmasked, raw);
});

test('quote request -> simulated quote -> deposit acceptance creates Local Expert booking', () => {
  const req = createQuoteRequest({
    origin: 'New Delhi',
    destination: 'Jaipur',
    startDate: getTodayISTDateString(4),
    endDate: getTodayISTDateString(7),
    travellers: 2,
    budgetINR: 15000,
    targetMode: 'broadcast',
  });
  const quotes = generateSimulatedQuotesForRequest(req.id);
  assert.ok(quotes.length >= 1);

  const bk = acceptQuoteAndCreateBooking(quotes[0].id, 'UPI (qa@okicici)');
  assert.ok(bk);
  assert.equal(bk.type, 'Local Expert');
  assert.ok(bk.pnr.startsWith('LE-'));
});

test('submitExpertReview updates expert reviewCount and rating', () => {
  const before = searchExperts({ city: 'Jaipur' })[0];
  const prevCount = before.reviewCount;
  const updated = submitExpertReview({ expertId: before.id, rating: 5, text: 'Awesome guide!' });
  assert.equal(updated.reviewCount, prevCount + 1);
});

test('submitExpertReport records report', () => {
  const rpt = submitExpertReport({ expertId: 'EXP-JAI-01', reason: 'Other', details: 'Test report' });
  assert.ok(rpt.id);
  assert.ok(getReports().some(r => r.id === rpt.id));
});

test('expert onboarding Pending -> Approved adds Verified expert to Find Experts', () => {
  const app = submitExpertApplication({
    name: 'QA Custom Expert',
    city: 'Goa',
    category: 'Local Guides',
    startingPriceINR: 1900,
    idRef: 'GOA-991',
    bio: 'Heritage walks in Panjim.',
  });
  assert.equal(app.status, 'Pending');
  const approved = approveExpertApplication();
  assert.equal(approved.status, 'Approved');
  assert.equal(approved.verified, true);
  const found = searchExperts({ city: 'Goa' }).some(e => e.id === approved.id);
  assert.equal(found, true);
});
