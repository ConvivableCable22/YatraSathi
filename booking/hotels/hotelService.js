import { BOOKING_CONFIG } from '../config.js';
import { readStore, writeStore } from '../shared/storage.js';
import { HOTELS_CONFIG } from './config.js';
import { MOCK_HOTELS } from './mockHotels.js';

export function getNightsCount(checkIn, checkOut) {
  const a = Date.parse(`${checkIn}T00:00:00Z`);
  const b = Date.parse(`${checkOut}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return 1;
  return Math.max(1, Math.round((b - a) / 86400000));
}

export function searchHotels({ city = 'Jaipur', stars = 0, maxPrice = 20000, minRating = 0, amenity = 'All', sortBy = 'recommended' }) {
  const q = String(city || '').trim().toLowerCase();
  let list = MOCK_HOTELS.filter(h => !q || h.city.toLowerCase().includes(q) || h.name.toLowerCase().includes(q));
  if (stars > 0) list = list.filter(h => h.stars >= stars);
  if (minRating > 0) list = list.filter(h => h.rating >= minRating);
  if (amenity && amenity !== 'All') list = list.filter(h => h.amenities.includes(amenity));
  if (maxPrice > 0) list = list.filter(h => h.rooms[0].pricePerNightINR <= maxPrice);

  list.sort((a, b) => {
    if (sortBy === 'cheapest') return a.rooms[0].pricePerNightINR - b.rooms[0].pricePerNightINR;
    if (sortBy === 'rating') return b.rating - a.rating;
    return (b.rating * 10 + b.stars) - (a.rating * 10 + a.stars);
  });
  return list;
}

export function calculateHotelFare({ pricePerNightINR, nights = 1, rooms = 1 }) {
  const n = Math.max(1, Number(nights) || 1);
  const r = Math.max(1, Number(rooms) || 1);
  const baseFare = Math.round(pricePerNightINR * n * r);
  const gstRate = HOTELS_CONFIG.getGstRate(pricePerNightINR);
  const gstAmount = Math.round(baseFare * gstRate);
  return {
    baseFare,
    gstAmount,
    gstRatePct: Math.round(gstRate * 100),
    total: baseFare + gstAmount,
  };
}

export function bookHotelStay({ hotel, room, checkIn, checkOut, guests, rooms, guestName, breakdown, paymentSummary }) {
  const pnr = `HT-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const record = {
    id: `BK-HT-${Date.now()}`,
    pnr,
    type: 'hotel',
    tripType: 'hotel',
    cabin: room.name,
    tierId: 'hotel',
    tierName: `${room.name} · ${rooms} Room(s)`,
    freeCancelUntil: checkIn,
    status: 'Confirmed',
    flights: [
      {
        from: hotel.city,
        to: hotel.name,
        date: checkIn,
        endDate: checkOut,
        depTime: '14:00',
        arrTime: '11:00',
        flightNumber: hotel.name,
        airlineName: `${hotel.stars}★ Hotel · ${room.name}`,
      },
    ],
    passengers: [{ fullName: guestName, guests }],
    breakdown,
    paymentSummary,
    createdAt: new Date().toISOString(),
  };
  const bookings = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  bookings.unshift(record);
  writeStore(BOOKING_CONFIG.storageKeys.bookings, bookings);
  return record;
}
