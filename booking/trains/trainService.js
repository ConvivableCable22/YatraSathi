import { BOOKING_CONFIG } from '../config.js';
import { readStore, writeStore } from '../shared/storage.js';
import { TRAINS_CONFIG } from './config.js';
import { STATIONS, MOCK_TRAINS } from './mockTrains.js';

export function getStations() {
  return STATIONS.slice();
}

export function searchStations(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return STATIONS.slice();
  return STATIONS.filter(s =>
    s.code.toLowerCase().includes(q) ||
    s.city.toLowerCase().includes(q) ||
    s.name.toLowerCase().includes(q)
  );
}

export function searchTrains({ from, to, date, trainClass = 'ALL', quota = 'GN' }) {
  const f = String(from || '').trim().toUpperCase();
  const t = String(to || '').trim().toUpperCase();
  const qObj = TRAINS_CONFIG.quotas.find(q => q.id === quota) || TRAINS_CONFIG.quotas[0];

  return MOCK_TRAINS
    .filter(tr => tr.from === f && tr.to === t)
    .filter(tr => trainClass === 'ALL' || Boolean(tr.classes[trainClass]))
    .map(tr => {
      const classOptions = Object.entries(tr.classes).map(([clsId, avail]) => {
        const clsCfg = TRAINS_CONFIG.classes.find(c => c.id === clsId) || TRAINS_CONFIG.classes[0];
        const baseFare = Math.round((tr.baseSLINR * clsCfg.baseMult * qObj.mult) / 5) * 5;
        return {
          classId: clsId,
          className: clsCfg.name,
          status: avail.status,
          count: avail.count,
          baseFareINR: baseFare,
          gstRate: clsCfg.gstRate,
          cancelFee: clsCfg.cancelFee,
        };
      });
      return { ...tr, date, quota, classOptions };
    });
}

export function calculateTrainFare({ baseFareINR, classId, passengers = 1 }) {
  const pax = Math.max(1, Number(passengers) || 1);
  const clsCfg = TRAINS_CONFIG.classes.find(c => c.id === classId) || TRAINS_CONFIG.classes[0];
  const baseFare = Math.round(baseFareINR * pax);
  const gstAmount = Math.round(baseFare * clsCfg.gstRate);
  const convenienceFee = TRAINS_CONFIG.convenienceFeeINR;
  const total = baseFare + gstAmount + convenienceFee;
  return {
    baseFare,
    gstAmount,
    gstRatePct: Math.round(clsCfg.gstRate * 100),
    convenienceFee,
    total,
    cancelFeePerPax: clsCfg.cancelFee,
  };
}

export function bookTrainTicket({ train, classId, quota, date, passengers, berthPref, breakdown, paymentSummary }) {
  const pnr = `${Math.floor(2000000000 + Math.random() * 7999999999)}`;
  const record = {
    id: `BK-TR-${Date.now()}`,
    pnr,
    type: 'train',
    tripType: 'train',
    cabin: classId,
    tierId: classId,
    tierName: `${classId} · ${quota}`,
    berthPref,
    status: 'Confirmed',
    flights: [
      {
        from: train.from,
        to: train.to,
        date,
        depTime: train.depTime,
        arrTime: train.arrTime,
        flightNumber: `${train.number} ${train.name}`,
        airlineName: 'Indian Railways',
      },
    ],
    passengers,
    breakdown,
    paymentSummary,
    createdAt: new Date().toISOString(),
  };
  const bookings = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  bookings.unshift(record);
  writeStore(BOOKING_CONFIG.storageKeys.bookings, bookings);
  return record;
}

export function calculateTrainRefund(booking) {
  const paid = Number(booking?.breakdown?.total || 0);
  const clsCfg = TRAINS_CONFIG.classes.find(c => c.id === booking?.tierId) || TRAINS_CONFIG.classes[0];
  const paxCount = Math.max(1, (booking?.passengers || []).length);
  const fee = Math.min(paid, clsCfg.cancelFee * paxCount + Number(booking?.breakdown?.convenienceFee || 0));
  return {
    paid,
    refundAmount: Math.max(0, paid - fee),
    cancellationFee: fee,
    ruleLabel: `IRCTC ${clsCfg.id} clerkage (${clsCfg.cancelFee}/pax + conv. fee)`,
  };
}
