import { BOOKING_CONFIG } from './config.js';
import { AIRPORTS, AIRLINES, BASE_FLIGHTS } from './mockFlights.js';
import { readStore, writeStore } from './shared/storage.js';
import {
  getTodayISTDateString,
  computeHoldRemaining,
  validateLuhn,
  detectCardBrand,
  validateCardExpiry,
  validateCvv,
  validateUpiVpa,
  validatePassengerId,
} from './shared/validators.js';

export {
  getTodayISTDateString,
  computeHoldRemaining,
  validateLuhn,
  detectCardBrand,
  validateCardExpiry,
  validateCvv,
  validateUpiVpa,
  validatePassengerId,
};

export function getAirports() {
  return AIRPORTS.slice();
}

export function getAirportByCode(code) {
  const norm = String(code || '').trim().toUpperCase();
  return AIRPORTS.find(a => a.code === norm) || null;
}

export function searchAirports(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return AIRPORTS.slice();
  return AIRPORTS.filter(a =>
    a.code.toLowerCase().includes(q) ||
    a.city.toLowerCase().includes(q) ||
    a.country.toLowerCase().includes(q) ||
    a.name.toLowerCase().includes(q)
  );
}

export function isInternationalRoute(fromCode, toCode) {
  const from = getAirportByCode(fromCode);
  const to = getAirportByCode(toCode);
  return Boolean((from && from.isInternational) || (to && to.isInternational));
}

/**
 * Deterministic date-based fare factor so the 7-day lowest-fare strip
 * reflects realistic weekday/weekend price movement.
 */
export function getDateFareMultiplier(dateStr) {
  if (!dateStr) return 1;
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return 1;
  const day = d.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const dayOfMonth = d.getUTCDate();
  const weekendBoost = (day === 5 || day === 0) ? 1.12 : (day === 6 ? 1.07 : 0.96);
  const wave = 1 + (((dayOfMonth * 7) % 11) - 5) * 0.015;
  return Number((weekendBoost * wave).toFixed(3));
}

function getDepHour(depTime) {
  const [h] = String(depTime || '00:00').split(':').map(Number);
  return Number.isFinite(h) ? h : 0;
}

function matchesDepBand(depTime, bands) {
  if (!bands || !bands.length) return true;
  const h = getDepHour(depTime);
  return bands.some(band => {
    if (band === 'morning') return h >= 5 && h < 12;
    if (band === 'afternoon') return h >= 12 && h < 17;
    if (band === 'evening') return h >= 17 && h < 21;
    if (band === 'night') return h >= 21 || h < 5;
    return true;
  });
}

export function formatDuration(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  return `${hrs}h ${String(rem).padStart(2, '0')}m`;
}

export function searchFlightsForLeg({
  from,
  to,
  date,
  cabin = 'Economy',
  passengers = 1,
  filters = {},
  sortBy = 'best',
}) {
  const fromCode = String(from || '').trim().toUpperCase();
  const toCode = String(to || '').trim().toUpperCase();
  const cabinMult = BOOKING_CONFIG.cabinMultipliers[cabin] || 1;
  const dateMult = getDateFareMultiplier(date);
  const paxCount = Math.max(1, Number(passengers) || 1);

  let results = BASE_FLIGHTS
    .filter(f => f.from === fromCode && f.to === toCode && f.seatsLeft >= paxCount)
    .map(f => {
      const airline = AIRLINES[f.airlineCode] || { code: f.airlineCode, name: f.airlineCode, short: f.airlineCode, badge: f.airlineCode };
      const unitFare = Math.round((f.baseFareINR * cabinMult * dateMult) / 10) * 10;
      return {
        ...f,
        date,
        cabin,
        airlineName: airline.name,
        airlineShort: airline.short,
        airlineBadge: airline.badge,
        unitFareINR: unitFare,
        totalBaseINR: unitFare * paxCount,
        durationLabel: formatDuration(f.durationMins),
        isInternational: isInternationalRoute(f.from, f.to),
      };
    });

  // Apply filters
  if (filters.stops && filters.stops !== 'any') {
    const targetStops = Number(filters.stops);
    results = results.filter(f => (targetStops === 0 ? f.stops === 0 : f.stops >= 1));
  }
  if (Array.isArray(filters.airlines) && filters.airlines.length > 0) {
    const allowed = new Set(filters.airlines);
    results = results.filter(f => allowed.has(f.airlineCode));
  }
  if (Number.isFinite(filters.maxPrice) && filters.maxPrice > 0) {
    results = results.filter(f => f.unitFareINR <= filters.maxPrice);
  }
  if (Array.isArray(filters.depBands) && filters.depBands.length > 0) {
    results = results.filter(f => matchesDepBand(f.depTime, filters.depBands));
  }
  if (Number.isFinite(filters.maxDurationMins) && filters.maxDurationMins > 0) {
    results = results.filter(f => f.durationMins <= filters.maxDurationMins);
  }

  // Sort
  results.sort((a, b) => {
    if (sortBy === 'cheapest') return a.unitFareINR - b.unitFareINR;
    if (sortBy === 'fastest') return a.durationMins - b.durationMins;
    if (sortBy === 'earliest') return a.depTime.localeCompare(b.depTime);
    // 'best': weighted score of price, duration, stops, and on-time %
    const scoreA = a.unitFareINR / 100 + a.durationMins * 0.25 + a.stops * 45 - a.onTimePct * 0.5;
    const scoreB = b.unitFareINR / 100 + b.durationMins * 0.25 + b.stops * 45 - b.onTimePct * 0.5;
    return scoreA - scoreB;
  });

  return results;
}

export function get7DayLowestFares(from, to, centerDateStr, cabin = 'Economy') {
  const baseDate = centerDateStr ? new Date(`${centerDateStr}T00:00:00Z`) : new Date(`${getTodayISTDateString(1)}T00:00:00Z`);
  const todayStr = getTodayISTDateString(0);
  const days = [];

  for (let offset = -3; offset <= 3; offset += 1) {
    const d = new Date(baseDate.getTime() + offset * 86400000);
    const dateStr = d.toISOString().slice(0, 10);
    const disabled = dateStr < todayStr;
    const list = disabled
      ? []
      : searchFlightsForLeg({ from, to, date: dateStr, cabin, passengers: 1, sortBy: 'cheapest' });
    const lowestFare = list.length ? list[0].unitFareINR : null;
    days.push({
      date: dateStr,
      label: d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }),
      lowestFare,
      disabled,
      isSelected: dateStr === centerDateStr,
    });
  }
  return days;
}

export function calculateFareBreakdown({
  flights = [],
  tierId = 'standard',
  passengers = 1,
  cabin = 'Economy',
  seatFeesTotal = 0,
  baggageId = 'none',
  mealId = 'none',
  insuranceSelected = false,
  promoCode = '',
}) {
  const pax = Math.max(1, Number(passengers) || 1);
  const tier = BOOKING_CONFIG.fareTiers.find(t => t.id === tierId) || BOOKING_CONFIG.fareTiers[1];
  const basePerPax = flights.reduce((sum, f) => sum + (Number(f.unitFareINR) || 0), 0);
  const baseFare = Math.round(basePerPax * pax);
  const tierTotal = Math.round(baseFare * tier.multiplier);
  const tierUpgrade = Math.max(0, tierTotal - baseFare);

  const bagObj = BOOKING_CONFIG.extras.baggage.find(b => b.id === baggageId) || BOOKING_CONFIG.extras.baggage[0];
  const mealObj = BOOKING_CONFIG.extras.meals.find(m => m.id === mealId) || BOOKING_CONFIG.extras.meals[0];

  const baggageFee = bagObj.price * pax;
  const mealFee = mealObj.price * pax;
  const insuranceFee = insuranceSelected ? BOOKING_CONFIG.extras.insurance.pricePerPax * pax : 0;
  const seatFees = Math.max(0, Math.round(Number(seatFeesTotal) || 0));

  const airportFees = BOOKING_CONFIG.fees.airportFeePerPaxINR * pax * Math.max(1, flights.length);
  const convenienceFee = BOOKING_CONFIG.fees.convenienceFeePerBookingINR;

  const gstRate = BOOKING_CONFIG.gstRates[cabin] ?? 0.05;
  const taxableFare = tierTotal + seatFees + baggageFee + mealFee;
  const gstAmount = Math.round(taxableFare * gstRate);

  const subtotalBeforePromo = taxableFare + insuranceFee + airportFees + convenienceFee + gstAmount;

  let promoDiscount = 0;
  let promoApplied = null;
  const cleanCode = String(promoCode || '').trim().toUpperCase();
  if (cleanCode && BOOKING_CONFIG.promoCodes[cleanCode]) {
    const promo = BOOKING_CONFIG.promoCodes[cleanCode];
    if (!promo.minSubtotal || subtotalBeforePromo >= promo.minSubtotal) {
      if (promo.type === 'percent') {
        promoDiscount = Math.min(Math.round((subtotalBeforePromo * promo.value) / 100), promo.maxDiscount || Infinity);
      } else {
        promoDiscount = Math.min(promo.value, subtotalBeforePromo);
      }
      promoApplied = promo;
    }
  }

  const total = Math.max(0, subtotalBeforePromo - promoDiscount);
  return {
    baseFare,
    tierUpgrade,
    tierName: tier.name,
    seatFees,
    baggageFee,
    mealFee,
    insuranceFee,
    airportFees,
    convenienceFee,
    gstAmount,
    gstRatePct: Math.round(gstRate * 100),
    promoDiscount,
    promoApplied,
    subtotalBeforePromo,
    total,
    perPassengerTotal: Math.round(total / pax),
  };
}

// ============================================================================
// Seat Map Generator
// ============================================================================

export function generateSeatMap(flightId, tierId = 'standard') {
  const cols = ['A', 'B', 'C', 'D', 'E', 'F'];
  const rows = 10;
  const seed = String(flightId || 'FL').split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const seats = [];

  for (let r = 1; r <= rows; r += 1) {
    const isExit = r === 5;
    const isFront = r <= 2;
    for (let cIdx = 0; cIdx < cols.length; cIdx += 1) {
      const code = `${r}${cols[cIdx]}`;
      const hash = (seed + r * 17 + cIdx * 31) % 11;
      const occupied = hash === 0 || hash === 4;
      let price = 0;
      let type = (cIdx === 0 || cIdx === 5) ? 'Window' : (cIdx === 2 || cIdx === 3) ? 'Aisle' : 'Middle';
      if (tierId === 'flex') {
        price = 0;
      } else if (isExit) {
        price = 550;
        type = 'Extra Legroom';
      } else if (isFront) {
        price = tierId === 'standard' ? 0 : 350;
      } else if (type !== 'Middle') {
        price = tierId === 'standard' ? 0 : 200;
      }
      seats.push({ code, row: r, col: cols[cIdx], occupied, price, type, isExit });
    }
  }
  return seats;
}

// ============================================================================
// Persistence (localStorage adapter; swap to D1 API endpoints later)
// ============================================================================

export function normalizeBookingType(booking) {
  if (!booking) return 'flight';
  const raw = String(booking.type || booking.tripType || 'flight').toLowerCase();
  if (raw.includes('expert')) return 'expert';
  if (raw === 'hotel' || raw === 'train' || raw === 'bus' || raw === 'cab' || raw === 'flight') return raw;
  return 'flight';
}

export function getBookings(typeFilter = 'all') {
  const list = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  if (!typeFilter || typeFilter === 'all') return list;
  return list.filter(b => normalizeBookingType(b) === typeFilter);
}

export function saveBooking(booking) {
  const list = getBookings();
  const record = {
    type: normalizeBookingType(booking),
    ...booking,
    createdAt: booking.createdAt || new Date().toISOString(),
    status: booking.status || 'Confirmed',
  };
  list.unshift(record);
  writeStore(BOOKING_CONFIG.storageKeys.bookings, list);
  return record;
}

export function checkInBooking(bookingId) {
  const list = getBookings();
  let updated = null;
  const next = list.map(b => {
    if (b.id === bookingId && b.status !== 'Cancelled') {
      updated = { ...b, status: 'Checked-in', checkedInAt: new Date().toISOString() };
      return updated;
    }
    return b;
  });
  writeStore(BOOKING_CONFIG.storageKeys.bookings, next);
  return updated;
}

export function isCheckInOpen(booking, nowMs = Date.now()) {
  if (!booking || booking.status === 'Cancelled' || booking.checkedInAt) return false;
  const firstLeg = booking.flights && booking.flights[0];
  if (!firstLeg || !firstLeg.date || !firstLeg.depTime) return false;
  // Parse flight departure in IST (+05:30)
  const depIso = `${firstLeg.date}T${firstLeg.depTime}:00+05:30`;
  const depMs = Date.parse(depIso);
  if (Number.isNaN(depMs)) return false;
  const diffHours = (depMs - nowMs) / (1000 * 60 * 60);
  return diffHours >= 0 && diffHours <= 48;
}

export function getBookingDisplayStatus(booking, nowMs = Date.now()) {
  if (!booking) return 'Confirmed';
  if (booking.status === 'Cancelled') return 'Cancelled';
  const firstLeg = booking.flights && booking.flights[0];
  if (firstLeg && firstLeg.date && firstLeg.depTime) {
    const depMs = Date.parse(`${firstLeg.date}T${firstLeg.depTime}:00+05:30`);
    if (!Number.isNaN(depMs) && depMs < nowMs) return 'Completed';
  }
  if (booking.checkedInAt || booking.status === 'Checked-in') return 'Checked-in';
  if (isCheckInOpen(booking, nowMs)) return 'Check-in open';
  return 'Confirmed';
}

export function calculateRefundSummary(booking) {
  const bd = booking?.breakdown || {};
  const paid = Number(bd.total || 0);
  const bType = normalizeBookingType(booking);

  if (bType === 'train') {
    const feePerPax = booking?.tierId === 'SL' ? 120 : booking?.tierId === '3A' ? 180 : booking?.tierId === '2A' ? 200 : 240;
    const paxCount = Math.max(1, (booking?.passengers || []).length);
    const fee = Math.min(paid, feePerPax * paxCount + Number(bd.convenienceFee || 0));
    return {
      paid,
      refundAmount: Math.max(0, paid - fee),
      cancellationFee: fee,
      ruleLabel: `Train ${booking?.tierId || '3A'}: ₹${feePerPax}/pax clerkage + conv. fee`,
    };
  }
  if (bType === 'hotel') {
    return {
      paid,
      refundAmount: paid,
      cancellationFee: 0,
      ruleLabel: 'Hotel: Free cancellation window applied (100% refund)',
    };
  }
  if (bType === 'bus') {
    const refundAmount = Math.round(paid * 0.8);
    return {
      paid,
      refundAmount,
      cancellationFee: Math.max(0, paid - refundAmount),
      ruleLabel: 'Bus: 80% refund on cancellation',
    };
  }
  if (bType === 'cab') {
    const refundAmount = Math.round(paid * 0.9);
    return {
      paid,
      refundAmount,
      cancellationFee: Math.max(0, paid - refundAmount),
      ruleLabel: 'Cab: 90% refund before pickup',
    };
  }

  const tierId = booking?.tierId || 'standard';
  let refundAmount = 0;
  let ruleLabel = '';

  if (tierId === 'basic') {
    // Saver: non-refundable except taxes & airport fees
    refundAmount = Math.min(paid, Number(bd.airportFees || 0) + Number(bd.gstAmount || 0));
    ruleLabel = 'Saver: Taxes & airport fees refunded only';
  } else if (tierId === 'flex') {
    // Flexi Plus: full minus ₹500 flat fee
    refundAmount = Math.max(0, paid - 500);
    ruleLabel = 'Flexi Plus: Full refund minus ₹500 fee';
  } else {
    // Standard: partial refund (65% of fare excluding convenience fee)
    const refundableBase = Math.max(0, paid - Number(bd.convenienceFee || 0));
    refundAmount = Math.round(refundableBase * 0.65);
    ruleLabel = 'Standard: Partial 65% refund';
  }

  return {
    paid,
    refundAmount,
    cancellationFee: Math.max(0, paid - refundAmount),
    ruleLabel,
  };
}

export function getTierChangeFee(tierId) {
  if (tierId === 'flex') return 0;
  if (tierId === 'standard') return 1500;
  return 3000;
}

export function updateBookingSeats(bookingId, legIdx, seats) {
  const list = getBookings();
  let updated = null;
  const next = list.map(b => {
    if (b.id === bookingId && b.status !== 'Cancelled') {
      const nextSeats = (b.seatsByLeg || []).slice();
      nextSeats[legIdx] = seats;
      updated = { ...b, seatsByLeg: nextSeats };
      return updated;
    }
    return b;
  });
  writeStore(BOOKING_CONFIG.storageKeys.bookings, next);
  return updated;
}

export function addBookingBaggage(bookingId, baggageId) {
  const bagObj = BOOKING_CONFIG.extras.baggage.find(x => x.id === baggageId) || BOOKING_CONFIG.extras.baggage[0];
  const list = getBookings();
  let updated = null;
  const next = list.map(b => {
    if (b.id === bookingId && b.status !== 'Cancelled') {
      const paxCount = Math.max(1, (b.passengers || []).length);
      const addFee = bagObj.price * paxCount;
      const bd = { ...(b.breakdown || {}) };
      bd.baggageFee = (bd.baggageFee || 0) + addFee;
      bd.total = (bd.total || 0) + addFee;
      updated = { ...b, extraBaggageLabel: bagObj.label, breakdown: bd };
      return updated;
    }
    return b;
  });
  writeStore(BOOKING_CONFIG.storageKeys.bookings, next);
  return updated;
}

export function changeBookingDate(bookingId, newDate) {
  const list = getBookings();
  let updated = null;
  const next = list.map(b => {
    if (b.id === bookingId && b.status !== 'Cancelled') {
      const fee = getTierChangeFee(b.tierId);
      const flights = (b.flights || []).map((f, idx) => (idx === 0 ? { ...f, date: newDate } : f));
      const bd = { ...(b.breakdown || {}) };
      bd.total = (bd.total || 0) + fee;
      updated = { ...b, flights, breakdown: bd, dateChangeFeePaid: (b.dateChangeFeePaid || 0) + fee };
      return updated;
    }
    return b;
  });
  writeStore(BOOKING_CONFIG.storageKeys.bookings, next);
  return updated;
}

export function cancelBooking(bookingId, refundDestination = 'wallet') {
  const list = getBookings();
  let result = null;
  const next = list.map(b => {
    if (b.id === bookingId && b.status !== 'Cancelled') {
      const summary = calculateRefundSummary(b);
      const cancelled = {
        ...b,
        status: 'Cancelled',
        cancelledAt: new Date().toISOString(),
        refundSummary: {
          ...summary,
          destination: refundDestination,
        },
      };
      result = cancelled;
      return cancelled;
    }
    return b;
  });
  writeStore(BOOKING_CONFIG.storageKeys.bookings, next);
  if (result && result.refundSummary?.refundAmount > 0 && refundDestination === 'wallet') {
    topUpWallet(result.refundSummary.refundAmount, `Refund for ${result.pnr}`);
  }
  return result;
}

export function getSavedTravellers() {
  return readStore(BOOKING_CONFIG.storageKeys.travellers, []);
}

export function saveTraveller(traveller) {
  const list = getSavedTravellers();
  const existingIdx = list.findIndex(t => t.fullName.toLowerCase() === traveller.fullName.toLowerCase() && t.idNumber === traveller.idNumber);
  const entry = { ...traveller, id: traveller.id || `TRV-${Date.now()}` };
  if (existingIdx >= 0) list[existingIdx] = entry;
  else list.unshift(entry);
  writeStore(BOOKING_CONFIG.storageKeys.travellers, list.slice(0, 12));
  return entry;
}

export function getPriceAlerts(typeFilter = 'all') {
  const list = readStore(BOOKING_CONFIG.storageKeys.alerts, []).map(a => ({
    ...a,
    type: a.type || 'flight',
  }));
  if (!typeFilter || typeFilter === 'all') return list;
  return list.filter(a => a.type === typeFilter);
}

export function evaluatePriceAlerts() {
  const list = getPriceAlerts();
  const newlyDropped = [];
  const updated = list.map(alert => {
    const checkDate = alert.startDate || getTodayISTDateString(2);
    const flights = searchFlightsForLeg({
      from: alert.from,
      to: alert.to,
      date: checkDate,
      cabin: alert.cabin || 'Economy',
      passengers: 1,
      sortBy: 'cheapest',
    });
    const currentLowestINR = flights.length ? flights[0].unitFareINR : null;
    const priceDropped = !alert.paused && currentLowestINR !== null && currentLowestINR <= Number(alert.targetPriceINR || 0);
    if (priceDropped) {
      newlyDropped.push({ ...alert, currentLowestINR, priceDropped });
    }
    return { ...alert, currentLowestINR, priceDropped };
  });
  writeStore(BOOKING_CONFIG.storageKeys.alerts, updated);
  return { alerts: updated, newlyDropped };
}

export function createPriceAlert(alert) {
  const list = getPriceAlerts();
  const entry = {
    id: `ALT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    createdAt: new Date().toISOString(),
    paused: false,
    priceDropped: false,
    currentLowestINR: null,
    ...alert,
  };
  list.unshift(entry);
  writeStore(BOOKING_CONFIG.storageKeys.alerts, list);
  return evaluatePriceAlerts().alerts.find(a => a.id === entry.id) || entry;
}

export function togglePriceAlert(alertId) {
  const list = getPriceAlerts();
  const next = list.map(a => (a.id === alertId ? { ...a, paused: !a.paused } : a));
  writeStore(BOOKING_CONFIG.storageKeys.alerts, next);
  return next;
}

export function deletePriceAlert(alertId) {
  const list = getPriceAlerts().filter(a => a.id !== alertId);
  writeStore(BOOKING_CONFIG.storageKeys.alerts, list);
  return list;
}

export function getWallet(categoryFilter = 'all') {
  const wallet = readStore(BOOKING_CONFIG.storageKeys.wallet, {
    balanceINR: BOOKING_CONFIG.defaultWalletBalanceINR,
    transactions: [
      {
        id: 'TXN-INIT',
        type: 'credit',
        category: 'wallet',
        amount: BOOKING_CONFIG.defaultWalletBalanceINR,
        label: 'Welcome YatraSathi Wallet Credit',
        date: getTodayISTDateString(0),
      },
    ],
  });
  const normalizedTx = (wallet.transactions || []).map(tx => ({
    ...tx,
    category: tx.category || (String(tx.label || '').toLowerCase().includes('expert') ? 'expert' : String(tx.label || '').toLowerCase().includes('top-up') || tx.id === 'TXN-INIT' ? 'wallet' : 'flight'),
  }));
  if (!categoryFilter || categoryFilter === 'all') {
    return { ...wallet, transactions: normalizedTx };
  }
  return {
    ...wallet,
    transactions: normalizedTx.filter(tx => tx.category === categoryFilter),
  };
}

export function topUpWallet(amount, label = 'Wallet Top-up', category = 'wallet') {
  const val = Math.max(0, Math.round(Number(amount) || 0));
  const wallet = getWallet();
  wallet.balanceINR += val;
  wallet.transactions.unshift({
    id: `TXN-${Date.now()}`,
    type: 'credit',
    category,
    amount: val,
    label,
    date: getTodayISTDateString(0),
  });
  writeStore(BOOKING_CONFIG.storageKeys.wallet, wallet);
  return wallet;
}

export function debitWallet(amount, label = 'Flight Booking', category = 'flight') {
  const val = Math.max(0, Math.round(Number(amount) || 0));
  const wallet = getWallet();
  if (wallet.balanceINR < val) {
    return { ok: false, message: 'Insufficient YatraSathi Wallet balance.' };
  }
  wallet.balanceINR -= val;
  wallet.transactions.unshift({
    id: `TXN-${Date.now()}`,
    type: 'debit',
    category,
    amount: val,
    label,
    date: getTodayISTDateString(0),
  });
  writeStore(BOOKING_CONFIG.storageKeys.wallet, wallet);
  return { ok: true, wallet };
}
