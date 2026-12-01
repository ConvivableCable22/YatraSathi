import { BOOKING_CONFIG } from '../config.js';
import { readStore, writeStore } from '../shared/storage.js';
import { EXPERTS_CONFIG } from './config.js';
import { MOCK_EXPERTS } from './mockExperts.js';

let serverApprovedExperts = [];
let lastExpertsSyncAt = 0;
let expertsSyncInFlight = null;

export function syncApprovedExpertsFromServer(onLoaded) {
  if (typeof fetch !== 'function') return;
  const now = Date.now();
  if (now - lastExpertsSyncAt < 15000 || expertsSyncInFlight) return;
  expertsSyncInFlight = fetch('/api/experts', { credentials: 'include' })
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (data?.ok && Array.isArray(data.experts)) {
        lastExpertsSyncAt = Date.now();
        const prevIds = serverApprovedExperts.map(e => e.id).join(',');
        serverApprovedExperts = data.experts;
        const nextIds = serverApprovedExperts.map(e => e.id).join(',');
        if (prevIds !== nextIds && typeof onLoaded === 'function') {
          onLoaded();
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      expertsSyncInFlight = null;
    });
}

export function getAllExperts() {
  const custom = readStore(EXPERTS_CONFIG.storageKeys.customExperts, []);
  const extraReviewsMap = readStore(EXPERTS_CONFIG.storageKeys.reviews, {});
  const seenIds = new Set();
  const merged = [];
  for (const exp of [...serverApprovedExperts, ...custom, ...MOCK_EXPERTS]) {
    if (!exp || !exp.id || seenIds.has(exp.id)) continue;
    seenIds.add(exp.id);
    merged.push(exp);
  }

  return merged.map(exp => {
    const addedReviews = extraReviewsMap[exp.id] || [];
    if (!addedReviews.length) return exp;
    const allReviews = [...addedReviews, ...(exp.reviews || [])];
    const baseSum = (exp.rating || 4.5) * (exp.reviewCount || (exp.reviews || []).length || 1);
    const addedSum = addedReviews.reduce((s, r) => s + Number(r.rating || 5), 0);
    const totalCount = (exp.reviewCount || (exp.reviews || []).length || 0) + addedReviews.length;
    const avg = Number(((baseSum + addedSum) / Math.max(1, totalCount)).toFixed(1));
    return {
      ...exp,
      rating: Math.min(5, avg),
      reviewCount: totalCount,
      reviews: allReviews,
    };
  });
}

export function getExpertById(id) {
  return getAllExperts().find(e => e.id === id) || null;
}

export function searchExperts({
  city = '',
  category = 'All',
  language = 'All',
  maxPrice = 15000,
  minRating = 0,
  verifiedOnly = false,
  sortBy = 'recommended',
} = {}) {
  const qCity = String(city || '').trim().toLowerCase();
  let list = getAllExperts().filter(exp => exp.available !== false);

  if (qCity) {
    list = list.filter(exp =>
      exp.city.toLowerCase().includes(qCity) ||
      (Array.isArray(exp.cities) && exp.cities.some(c => String(c).toLowerCase().includes(qCity))) ||
      exp.name.toLowerCase().includes(qCity) ||
      exp.bio.toLowerCase().includes(qCity)
    );
  }
  if (category && category !== 'All') {
    list = list.filter(exp => exp.category === category);
  }
  if (language && language !== 'All') {
    list = list.filter(exp => (exp.languages || []).includes(language));
  }
  if (Number.isFinite(Number(maxPrice)) && Number(maxPrice) > 0) {
    list = list.filter(exp => exp.startingPriceINR <= Number(maxPrice));
  }
  if (Number(minRating) > 0) {
    list = list.filter(exp => exp.rating >= Number(minRating));
  }
  if (verifiedOnly) {
    list = list.filter(exp => exp.verified);
  }

  list.sort((a, b) => {
    if (sortBy === 'rating') return b.rating - a.rating;
    if (sortBy === 'price') return a.startingPriceINR - b.startingPriceINR;
    if (sortBy === 'response') return (a.responseMins || 30) - (b.responseMins || 30);
    // recommended: verified + rating + bounded Pro boost + response
    const scoreA = (a.verified ? 1 : 0) + a.rating + Number(a.rankingBoost || 0) - (a.responseMins || 30) / 100;
    const scoreB = (b.verified ? 1 : 0) + b.rating + Number(b.rankingBoost || 0) - (b.responseMins || 30) / 100;
    return scoreB - scoreA;
  });

  return list;
}

export function getSavedExpertIds() {
  return readStore(EXPERTS_CONFIG.storageKeys.savedExperts, []);
}

export function toggleSaveExpert(expertId) {
  const list = getSavedExpertIds();
  const next = list.includes(expertId) ? list.filter(id => id !== expertId) : [expertId, ...list];
  writeStore(EXPERTS_CONFIG.storageKeys.savedExperts, next);
  return next;
}

// ============================================================================
// Quote Requests, Simulated Quotes, Messages & Deposit Acceptance
// ============================================================================

export function getRequests() {
  return readStore(EXPERTS_CONFIG.storageKeys.requests, []);
}

export function getRequestById(id) {
  return getRequests().find(r => r.id === id) || null;
}

export function createQuoteRequest({
  origin,
  destination,
  startDate,
  endDate,
  travellers = 2,
  budgetINR = 15000,
  notes = '',
  targetMode = 'single', // 'single' | 'multi' | 'broadcast'
  expertIds = [],
}) {
  const all = getRequests();
  const entry = {
    id: `REQ-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    origin: String(origin || '').trim(),
    destination: String(destination || '').trim(),
    startDate,
    endDate,
    travellers: Math.max(1, Number(travellers) || 1),
    budgetINR: Math.max(1000, Number(budgetINR) || 15000),
    notes: String(notes || '').trim(),
    targetMode,
    expertIds: Array.isArray(expertIds) ? expertIds : [],
    status: 'Open', // Open | Quoted | Accepted | Declined | Cancelled | Completed
    createdAt: new Date().toISOString(),
  };
  all.unshift(entry);
  writeStore(EXPERTS_CONFIG.storageKeys.requests, all);

  // Seed initial welcome system message
  appendSystemMessage(entry.id, `Request created for ${entry.origin} → ${entry.destination} (${entry.startDate} to ${entry.endDate}). Phone numbers are masked until you accept a quote.`);
  return entry;
}

export function generateSimulatedQuotesForRequest(requestId) {
  const req = getRequestById(requestId);
  if (!req || req.status === 'Cancelled') return [];

  const existingQuotes = getQuotes(requestId);
  if (existingQuotes.length > 0) return existingQuotes;

  const allExperts = getAllExperts();
  let targets = [];
  if (req.targetMode === 'broadcast' || !req.expertIds.length) {
    const destLower = req.destination.toLowerCase();
    targets = allExperts.filter(e => e.city.toLowerCase().includes(destLower));
    if (targets.length < 2) targets = allExperts.slice(0, 3);
    targets = targets.slice(0, 3);
  } else {
    targets = req.expertIds.map(id => getExpertById(id)).filter(Boolean);
  }

  const allQuotes = getQuotes();
  const generated = targets.map((exp, idx) => {
    const factor = idx === 0 ? 0.92 : idx === 1 ? 1.04 : 0.98;
    const totalINR = Math.max(1500, Math.round((req.budgetINR * factor) / 100) * 100);
    const depositINR = Math.round(totalINR * EXPERTS_CONFIG.depositRatio);
    return {
      id: `QTE-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`,
      requestId,
      expertId: exp.id,
      expertName: exp.name,
      expertCity: exp.city,
      expertCategory: exp.category,
      expertBadges: exp.badges || [],
      totalINR,
      depositINR,
      inclusions: `${exp.category} plan for ${req.travellers} pax · Local transfers & curated stops`,
      validUntil: req.startDate,
      status: 'Pending', // Pending | Accepted | Declined
      createdAt: new Date().toISOString(),
    };
  });

  writeStore(EXPERTS_CONFIG.storageKeys.quotes, [...generated, ...allQuotes]);

  // Update request status to Quoted
  const nextReqs = getRequests().map(r => (r.id === requestId && r.status === 'Open' ? { ...r, status: 'Quoted' } : r));
  writeStore(EXPERTS_CONFIG.storageKeys.requests, nextReqs);

  if (generated[0]) {
    sendMessage(requestId, 'expert', `Namaste! I reviewed your ${req.destination} plan and shared a quote of ₹${generated[0].totalINR.toLocaleString('en-IN')}. You can reach me at ${generated[0].expertId === 'EXP-JAI-01' ? '+91 98290 44112' : '+91 98110 55410'} once confirmed.`, generated[0].expertName);
  }
  return generated;
}

export function getQuotes(requestId = null) {
  const list = readStore(EXPERTS_CONFIG.storageKeys.quotes, []);
  return requestId ? list.filter(q => q.requestId === requestId) : list;
}

export function declineQuote(quoteId) {
  const all = getQuotes();
  let targetReqId = null;
  const next = all.map(q => {
    if (q.id === quoteId) {
      targetReqId = q.requestId;
      return { ...q, status: 'Declined' };
    }
    return q;
  });
  writeStore(EXPERTS_CONFIG.storageKeys.quotes, next);

  if (targetReqId) {
    const remaining = next.filter(q => q.requestId === targetReqId && q.status === 'Pending');
    if (!remaining.length) {
      const reqs = getRequests().map(r => (r.id === targetReqId && r.status === 'Quoted' ? { ...r, status: 'Declined' } : r));
      writeStore(EXPERTS_CONFIG.storageKeys.requests, reqs);
    }
  }
  return next;
}

export function acceptQuoteAndCreateBooking(quoteId, paymentSummary = 'Mock UPI Deposit') {
  const quotes = getQuotes();
  const quote = quotes.find(q => q.id === quoteId);
  if (!quote) return null;
  const req = getRequestById(quote.requestId);
  if (!req) return null;
  const expert = getExpertById(quote.expertId);

  // Mark selected quote Accepted, others for same request Declined
  const nextQuotes = quotes.map(q => {
    if (q.id === quoteId) return { ...q, status: 'Accepted' };
    if (q.requestId === quote.requestId && q.status === 'Pending') return { ...q, status: 'Declined' };
    return q;
  });
  writeStore(EXPERTS_CONFIG.storageKeys.quotes, nextQuotes);

  // Mark request Accepted
  const nextReqs = getRequests().map(r => (r.id === quote.requestId ? { ...r, status: 'Accepted', acceptedQuoteId: quoteId } : r));
  writeStore(EXPERTS_CONFIG.storageKeys.requests, nextReqs);

  // Create confirmed Local Expert booking in shared My Trips store
  const pnr = `LE-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const bookingRecord = {
    id: `BK-LE-${Date.now()}`,
    pnr,
    type: 'Local Expert',
    tripType: 'local-expert',
    cabin: expert?.category || 'Local Expert',
    tierId: 'standard',
    tierName: 'Local Expert Quote',
    status: 'Confirmed',
    expertId: quote.expertId,
    expertName: quote.expertName,
    expertContact: expert?.phone || '+91 98200 11223',
    requestId: req.id,
    flights: [
      {
        from: req.origin,
        to: req.destination,
        date: req.startDate,
        endDate: req.endDate,
        depTime: '09:00',
        arrTime: '18:00',
        flightNumber: quote.expertName,
        airlineName: 'Local Expert',
      },
    ],
    passengers: [{ fullName: `${req.travellers} Traveller(s)` }],
    breakdown: {
      total: quote.totalINR,
      depositPaid: quote.depositINR,
      balanceDue: Math.max(0, quote.totalINR - quote.depositINR),
      airportFees: 0,
      gstAmount: 0,
      convenienceFee: 0,
    },
    paymentSummary: `${paymentSummary} (Deposit ₹${quote.depositINR.toLocaleString('en-IN')})`,
    inclusions: quote.inclusions,
    createdAt: new Date().toISOString(),
  };

  const bookings = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  bookings.unshift(bookingRecord);
  writeStore(BOOKING_CONFIG.storageKeys.bookings, bookings);

  appendSystemMessage(req.id, `Quote accepted! Booking ref ${pnr} confirmed. Expert contact unlocked: ${bookingRecord.expertContact}.`);
  return bookingRecord;
}

export function cancelRequest(requestId) {
  const next = getRequests().map(r => (r.id === requestId ? { ...r, status: 'Cancelled' } : r));
  writeStore(EXPERTS_CONFIG.storageKeys.requests, next);
  return next;
}

export function markRequestCompleted(requestId) {
  const nextReqs = getRequests().map(r => (r.id === requestId ? { ...r, status: 'Completed' } : r));
  writeStore(EXPERTS_CONFIG.storageKeys.requests, nextReqs);

  const bookings = readStore(BOOKING_CONFIG.storageKeys.bookings, []);
  const nextBookings = bookings.map(b => (b.requestId === requestId ? { ...b, status: 'Completed' } : b));
  writeStore(BOOKING_CONFIG.storageKeys.bookings, nextBookings);
}

// ============================================================================
// Messaging with Phone Masking Before Acceptance
// ============================================================================

export function maskPhoneNumbers(text, isAccepted = false) {
  const str = String(text || '');
  if (isAccepted) return str;
  return str.replace(/(\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/g, '[Phone hidden until quote accepted]');
}

function appendSystemMessage(requestId, text) {
  const all = readStore(EXPERTS_CONFIG.storageKeys.messages, {});
  const thread = all[requestId] || [];
  thread.push({
    id: `MSG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    senderRole: 'system',
    senderName: 'YatraSathi Trust',
    text,
    createdAt: new Date().toISOString(),
  });
  all[requestId] = thread;
  writeStore(EXPERTS_CONFIG.storageKeys.messages, all);
}

export function getMessages(requestId) {
  const req = getRequestById(requestId);
  const isAccepted = req && (req.status === 'Accepted' || req.status === 'Completed');
  const all = readStore(EXPERTS_CONFIG.storageKeys.messages, {});
  const thread = all[requestId] || [];
  return thread.map(m => ({
    ...m,
    displayText: m.senderRole === 'system' ? m.text : maskPhoneNumbers(m.text, isAccepted),
  }));
}

export function sendMessage(requestId, senderRole, text, senderName = 'You') {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const all = readStore(EXPERTS_CONFIG.storageKeys.messages, {});
  const thread = all[requestId] || [];
  thread.push({
    id: `MSG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    senderRole,
    senderName,
    text: clean,
    createdAt: new Date().toISOString(),
  });
  all[requestId] = thread;
  writeStore(EXPERTS_CONFIG.storageKeys.messages, all);
  return getMessages(requestId);
}

// ============================================================================
// Reviews, Reports & Become an Expert Onboarding
// ============================================================================

export function submitExpertReview({ expertId, requestId = null, rating = 5, text = '', author = 'Traveler' }) {
  const map = readStore(EXPERTS_CONFIG.storageKeys.reviews, {});
  const list = map[expertId] || [];
  const entry = {
    id: `REV-${Date.now()}`,
    author: author || 'Traveler',
    rating: Math.min(5, Math.max(1, Number(rating) || 5)),
    text: String(text || '').trim() || 'Great local travel support!',
    date: new Date().toISOString().slice(0, 10),
  };
  list.unshift(entry);
  map[expertId] = list;
  writeStore(EXPERTS_CONFIG.storageKeys.reviews, map);

  if (requestId) {
    markRequestCompleted(requestId);
  }
  return getExpertById(expertId);
}

export function submitExpertReport({ expertId, reason, details = '' }) {
  const list = readStore(EXPERTS_CONFIG.storageKeys.reports, []);
  const entry = {
    id: `RPT-${Date.now()}`,
    expertId,
    reason,
    details: String(details || '').trim(),
    createdAt: new Date().toISOString(),
  };
  list.unshift(entry);
  writeStore(EXPERTS_CONFIG.storageKeys.reports, list);
  return entry;
}

export function getReports() {
  return readStore(EXPERTS_CONFIG.storageKeys.reports, []);
}

export function getPartnerProfile() {
  return readStore(EXPERTS_CONFIG.storageKeys.partnerProfile, null);
}

export function submitExpertApplication(data) {
  const partner = {
    id: `EXP-USR-${Date.now()}`,
    name: String(data.name || '').trim(),
    city: data.city,
    category: data.category,
    languages: data.languages && data.languages.length ? data.languages : ['Hindi', 'English'],
    startingPriceINR: Math.max(500, Number(data.startingPriceINR) || 1500),
    responseTime: '~15 mins',
    responseMins: 15,
    bio: String(data.bio || '').trim(),
    idRef: String(data.idRef || '').trim(),
    phone: String(data.phone || '+91 98100 00000').trim(),
    status: 'Pending', // Pending -> Approved
    verified: false,
    badges: [],
    available: true,
    rating: 5.0,
    reviewCount: 0,
    reviews: [],
    createdAt: new Date().toISOString(),
  };
  writeStore(EXPERTS_CONFIG.storageKeys.partnerProfile, partner);
  return partner;
}

export function approveExpertApplication() {
  const partner = getPartnerProfile();
  if (!partner) return null;
  const approved = {
    ...partner,
    status: 'Approved',
    verified: true,
    badges: ['Verified'],
  };
  writeStore(EXPERTS_CONFIG.storageKeys.partnerProfile, approved);

  const custom = readStore(EXPERTS_CONFIG.storageKeys.customExperts, []).filter(e => e.id !== approved.id);
  custom.unshift(approved);
  writeStore(EXPERTS_CONFIG.storageKeys.customExperts, custom);
  return approved;
}

export function updatePartnerProfile(patch) {
  const partner = getPartnerProfile();
  if (!partner) return null;
  const updated = { ...partner, ...patch };
  writeStore(EXPERTS_CONFIG.storageKeys.partnerProfile, updated);
  if (updated.status === 'Approved') {
    const custom = readStore(EXPERTS_CONFIG.storageKeys.customExperts, []).filter(e => e.id !== updated.id);
    custom.unshift(updated);
    writeStore(EXPERTS_CONFIG.storageKeys.customExperts, custom);
  }
  return updated;
}

export function sendPartnerQuote(requestId, totalINR, inclusions) {
  const partner = getPartnerProfile();
  if (!partner || partner.status !== 'Approved') return null;
  const total = Math.max(500, Number(totalINR) || 2000);
  const quote = {
    id: `QTE-P-${Date.now()}`,
    requestId,
    expertId: partner.id,
    expertName: partner.name,
    expertCity: partner.city,
    expertCategory: partner.category,
    expertBadges: partner.badges || ['Verified'],
    totalINR: total,
    depositINR: Math.round(total * EXPERTS_CONFIG.depositRatio),
    inclusions: String(inclusions || 'Custom local itinerary & assistance').trim(),
    validUntil: getRequestById(requestId)?.startDate || '',
    status: 'Pending',
    createdAt: new Date().toISOString(),
  };
  const all = getQuotes();
  all.unshift(quote);
  writeStore(EXPERTS_CONFIG.storageKeys.quotes, all);
  const nextReqs = getRequests().map(r => (r.id === requestId && r.status === 'Open' ? { ...r, status: 'Quoted' } : r));
  writeStore(EXPERTS_CONFIG.storageKeys.requests, nextReqs);
  return quote;
}
