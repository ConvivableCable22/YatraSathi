import { BOOKING_CONFIG } from '../config.js';
import { readStore, writeStore } from '../shared/storage.js';
import { BUSES_CONFIG } from './config.js';
import { MOCK_BUSES } from './mockBuses.js';

export function searchBuses({ from, to, date, busType = 'ALL', acFilter = 'all', sortBy = 'cheapest' }) {
  let list = MOCK_BUSES.filter(b => b.from === from && b.to === to);
  if (busType && busType !== 'ALL') {
    list = list.filter(b => b.busType === busType);
  }
  if (acFilter === 'ac') list = list.filter(b => b.isAC);
  if (acFilter === 'non-ac') list = list.filter(b => !b.isAC);

  const mapped = list.map(b => ({ ...b, date }));
  mapped.sort((a, b) => {
    if (sortBy === 'rating') return b.rating - a.rating;
    if (sortBy === 'earliest') return a.depTime.localeCompare(b.depTime);
    return a.fareINR - b.fareINR;
  });
  return mapped;
}

export function generateBusSeatMap(busId) {
  const seats = [];
  const seed = String(busId || 'B').split('').reduce((s, c) => s + c.charCodeAt(0), 0);
  for (let i = 1; i <= 20; i += 1) {
    const code = `S${i}`;
    const occupied = (seed + i * 7) % 6 === 0;
    seats.push({ code, occupied });
  }
  return seats;
}

export function calculateBusFare(fareINR, seatCount = 1) {
  const count = Math.max(1, Number(seatCount) || 1);
  const baseFare = Math.round(fareINR * count);
  const gstAmount = Math.round(baseFare * BUSES_CONFIG.gstRate);
  const convenienceFee = BUSES_CONFIG.convenienceFeeINR;
  return {
    baseFare,
    gstAmount,
    gstRatePct: 5,
    convenienceFee,
    total: baseFare + gstAmount + convenienceFee,
  };
}

export function bookBusTicket({ bus, date, seats, boardingPoint, droppingPoint, passenger, breakdown, paymentSummary }) {
  const pnr = `BS${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const record = {
    id: `BK-BS-${Date.now()}`,
    pnr,
    type: 'bus',
    tripType: 'bus',
    cabin: bus.busType,
    tierId: 'bus',
    tierName: `${bus.busType} · ${seats.join(', ')}`,
    boardingPoint,
    droppingPoint,
    status: 'Confirmed',
    flights: [
      {
        from: bus.from,
        to: bus.to,
        date,
        depTime: bus.depTime,
        arrTime: bus.arrTime,
        flightNumber: bus.operator,
        airlineName: bus.busType,
      },
    ],
    passengers: [passenger],
    breakdown,
    paymentSummary,
    createdAt: new Date().toISOString(),
  };
  const bookings = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  bookings.unshift(record);
  writeStore(BOOKING_CONFIG.storageKeys.bookings, bookings);
  return record;
}
