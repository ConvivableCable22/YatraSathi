import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateLuhn,
  validateUpiVpa,
  calculateFareBreakdown,
  computeHoldRemaining,
  calculateRefundSummary,
  createPriceAlert,
  evaluatePriceAlerts,
  togglePriceAlert,
  deletePriceAlert,
  getTodayISTDateString,
} from '../booking/flightService.js';

test('validateLuhn accepts valid test card numbers and rejects invalid ones', () => {
  assert.equal(validateLuhn('4111 1111 1111 1111'), true);
  assert.equal(validateLuhn('4111 1111 1111 1112'), false);
  assert.equal(validateLuhn('1234'), false);
});

test('validateUpiVpa validates standard Indian UPI handles', () => {
  assert.equal(validateUpiVpa('aarav.sharma@okicici'), true);
  assert.equal(validateUpiVpa('travel99@ybl'), true);
  assert.equal(validateUpiVpa('invalid-vpa'), false);
  assert.equal(validateUpiVpa('missing@'), false);
});

test('calculateFareBreakdown computes Economy 5% GST vs Business 12% GST and fees', () => {
  const sampleFlight = [{ unitFareINR: 5000 }];
  const econ = calculateFareBreakdown({
    flights: sampleFlight,
    tierId: 'basic',
    passengers: 1,
    cabin: 'Economy',
  });
  assert.equal(econ.baseFare, 5000);
  assert.equal(econ.gstRatePct, 5);
  assert.equal(econ.gstAmount, 250);
  assert.equal(econ.airportFees, 349);
  assert.equal(econ.convenienceFee, 249);
  assert.equal(econ.total, 5000 + 250 + 349 + 249);

  const biz = calculateFareBreakdown({
    flights: sampleFlight,
    tierId: 'basic',
    passengers: 1,
    cabin: 'Business',
  });
  assert.equal(biz.gstRatePct, 12);
  assert.equal(biz.gstAmount, 600);
});

test('calculateFareBreakdown applies promo codes and respects minimum subtotal', () => {
  const sampleFlight = [{ unitFareINR: 5000 }];
  const withYatra10 = calculateFareBreakdown({
    flights: sampleFlight,
    tierId: 'basic',
    passengers: 1,
    cabin: 'Economy',
    promoCode: 'YATRA10',
  });
  assert.equal(withYatra10.promoDiscount, Math.round((withYatra10.subtotalBeforePromo * 10) / 100));
  assert.equal(withYatra10.total, withYatra10.subtotalBeforePromo - withYatra10.promoDiscount);

  const withFlyIndia = calculateFareBreakdown({
    flights: sampleFlight,
    tierId: 'basic',
    passengers: 1,
    cabin: 'Economy',
    promoCode: 'FLYINDIA',
  });
  assert.equal(withFlyIndia.promoDiscount, 500);

  const invalidPromo = calculateFareBreakdown({
    flights: sampleFlight,
    tierId: 'basic',
    passengers: 1,
    cabin: 'Economy',
    promoCode: 'NOTACODE',
  });
  assert.equal(invalidPromo.promoDiscount, 0);
});

test('computeHoldRemaining formats countdown and detects expiry', () => {
  const now = 1_700_000_000_000;
  const active = computeHoldRemaining(now + 125_000, now);
  assert.equal(active.expired, false);
  assert.equal(active.formatted, '02:05');

  const expired = computeHoldRemaining(now - 1000, now);
  assert.equal(expired.expired, true);
  assert.equal(expired.formatted, '00:00');
});

test('calculateRefundSummary applies Saver, Standard, and Flexi Plus rules', () => {
  const breakdown = { total: 6000, airportFees: 349, gstAmount: 250, convenienceFee: 249 };

  const saver = calculateRefundSummary({ tierId: 'basic', breakdown });
  assert.equal(saver.refundAmount, 599); // taxes & airport fees only
  assert.equal(saver.cancellationFee, 5401);

  const standard = calculateRefundSummary({ tierId: 'standard', breakdown });
  assert.equal(standard.refundAmount, Math.round((6000 - 249) * 0.65));

  const flex = calculateRefundSummary({ tierId: 'flex', breakdown });
  assert.equal(flex.refundAmount, 5500); // full minus ₹500
  assert.equal(flex.cancellationFee, 500);
});

test('evaluatePriceAlerts triggers when fare <= target and ignores paused alerts', () => {
  const startDate = getTodayISTDateString(2);
  const endDate = getTodayISTDateString(5);

  const highTarget = createPriceAlert({
    from: 'DEL',
    to: 'BOM',
    startDate,
    endDate,
    targetPriceINR: 25000,
    cabin: 'Economy',
  });
  assert.equal(highTarget.priceDropped, true);

  togglePriceAlert(highTarget.id);
  const afterPause = evaluatePriceAlerts();
  assert.equal(afterPause.newlyDropped.some(a => a.id === highTarget.id), false);

  deletePriceAlert(highTarget.id);
});
