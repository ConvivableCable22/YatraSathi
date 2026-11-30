import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTrainFare, calculateTrainRefund } from '../booking/trains/trainService.js';
import { calculateBusFare, generateBusSeatMap } from '../booking/buses/busService.js';
import { calculateHotelFare, getNightsCount } from '../booking/hotels/hotelService.js';
import { calculateCabFare } from '../booking/cabs/cabService.js';

test('train fare and IRCTC clerkage refund calculation', () => {
  const sl = calculateTrainFare({ baseFareINR: 400, classId: 'SL', passengers: 1 });
  assert.equal(sl.gstRatePct, 0);
  assert.equal(sl.total, 435);

  const ac3 = calculateTrainFare({ baseFareINR: 1000, classId: '3A', passengers: 1 });
  assert.equal(ac3.gstRatePct, 5);
  assert.equal(ac3.gstAmount, 50);

  const refund = calculateTrainRefund({ tierId: '3A', passengers: [{}], breakdown: ac3 });
  assert.equal(refund.cancellationFee, 180 + 35);
});

test('bus seat map and fare breakdown', () => {
  const seats = generateBusSeatMap('BUS-DEL-JAI-1');
  assert.equal(seats.length, 20);
  const fare = calculateBusFare(800, 2);
  assert.equal(fare.baseFare, 1600);
  assert.equal(fare.gstAmount, 80);
});

test('hotel GST slabs (0%, 12%, 18%) and nights count', () => {
  assert.equal(getNightsCount('2026-12-01', '2026-12-04'), 3);
  assert.equal(calculateHotelFare({ pricePerNightINR: 900, nights: 1, rooms: 1 }).gstRatePct, 0);
  assert.equal(calculateHotelFare({ pricePerNightINR: 5000, nights: 2, rooms: 1 }).gstRatePct, 12);
  assert.equal(calculateHotelFare({ pricePerNightINR: 9000, nights: 1, rooms: 1 }).gstRatePct, 18);
});

test('cab distance and hourly fare formula with 5% GST', () => {
  const oneWay = calculateCabFare({ vehicleId: 'sedan', tripMode: 'one-way', distanceKm: 100 });
  assert.equal(oneWay.baseFare, 299 + 16 * 100);
  assert.equal(oneWay.gstRatePct, 5);

  const hourly = calculateCabFare({ vehicleId: 'hatchback', tripMode: 'hourly', hours: 4 });
  assert.equal(hourly.baseFare, 199 + 280 * 4);
});
