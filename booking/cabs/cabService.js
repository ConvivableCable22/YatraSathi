import { BOOKING_CONFIG } from '../config.js';
import { readStore, writeStore } from '../shared/storage.js';
import { CABS_CONFIG } from './config.js';
import { MOCK_DRIVERS } from './mockCabs.js';

export function estimateDistanceKm(pickup, drop) {
  const p = String(pickup || '').toLowerCase();
  const d = String(drop || '').toLowerCase();
  const match = CABS_CONFIG.presets.find(x =>
    x.pickup.toLowerCase() === p && x.drop.toLowerCase() === d
  );
  if (match) return match.distanceKm;
  // Deterministic fallback estimate between 18 km and 180 km
  const hash = (p + d).split('').reduce((s, c) => s + c.charCodeAt(0), 0);
  return 18 + (hash % 162);
}

export function calculateCabFare({ vehicleId, tripMode = 'one-way', distanceKm = 30, hours = 4 }) {
  const v = CABS_CONFIG.vehicles.find(x => x.id === vehicleId) || CABS_CONFIG.vehicles[1];
  let baseFare = 0;
  if (tripMode === 'hourly') {
    baseFare = v.baseFareINR + v.hourlyINR * Math.max(2, Number(hours) || 4);
  } else {
    const billableKm = tripMode === 'round-trip' ? distanceKm * 1.85 : distanceKm;
    baseFare = Math.round(v.baseFareINR + v.perKmINR * billableKm);
  }
  const gstAmount = Math.round(baseFare * CABS_CONFIG.gstRate);
  return {
    vehicle: v,
    baseFare,
    gstAmount,
    gstRatePct: 5,
    total: baseFare + gstAmount,
  };
}

export function bookCabRide({ pickup, drop, date, time, tripMode, vehicle, distanceKm, passengerName, breakdown, paymentSummary }) {
  const driver = MOCK_DRIVERS[Math.floor(Math.random() * MOCK_DRIVERS.length)];
  const otp = String(Math.floor(1000 + Math.random() * 8999));
  const pnr = `CB-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const record = {
    id: `BK-CB-${Date.now()}`,
    pnr,
    type: 'cab',
    tripType: 'cab',
    cabin: vehicle.name,
    tierId: 'cab',
    tierName: `${tripMode} · ${vehicle.name}`,
    cabOtp: otp,
    driver,
    distanceKm,
    status: 'Confirmed',
    flights: [
      {
        from: pickup,
        to: drop,
        date,
        depTime: time,
        arrTime: tripMode === 'hourly' ? 'Hourly' : `${distanceKm} km`,
        flightNumber: `${driver.plate} · OTP ${otp}`,
        airlineName: `${driver.name} (★ ${driver.rating})`,
      },
    ],
    passengers: [{ fullName: passengerName }],
    breakdown,
    paymentSummary,
    createdAt: new Date().toISOString(),
  };
  const bookings = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  bookings.unshift(record);
  writeStore(BOOKING_CONFIG.storageKeys.bookings, bookings);
  return record;
}
