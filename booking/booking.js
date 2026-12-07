import { BOOKING_CONFIG } from './config.js';
import { formatCurrency, escapeHtml } from './shared/currency.js';
import {
  getTodayISTDateString,
  validateLuhn,
  detectCardBrand,
  validateCardExpiry,
  validateCvv,
  validateUpiVpa,
  validatePassengerId,
  computeHoldRemaining,
} from './shared/validators.js';
import {
  showToast,
  renderStepperBar,
  renderMockPaymentFields,
  validateAndSummarizePayment,
} from './shared/ui.js';
import {
  createSearchGate,
  clearGateFieldError,
  markGateStale,
  submitSearchGate,
  renderFieldError,
  fieldInvalidAttrs,
  renderStaleHint,
  renderSearchLiveStatus,
} from './shared/searchGate.js';
import { AIRLINES } from './mockFlights.js';
import {
  getAirports,
  getAirportByCode,
  searchAirports,
  isInternationalRoute,
  searchFlightsForLeg,
  get7DayLowestFares,
  calculateFareBreakdown,
  generateSeatMap,
  normalizeBookingType,
  getBookings,
  saveBooking,
  isCheckInOpen,
  getBookingDisplayStatus,
  calculateRefundSummary,
  getTierChangeFee,
  checkInBooking,
  updateBookingSeats,
  addBookingBaggage,
  changeBookingDate,
  cancelBooking,
  getSavedTravellers,
  saveTraveller,
  getPriceAlerts,
  createPriceAlert,
  evaluatePriceAlerts,
  togglePriceAlert,
  deletePriceAlert,
  getWallet,
  topUpWallet,
  debitWallet,
} from './flightService.js';

const bookingState = {
  initialized: false,
  rootEl: null,
  switchSection: null,
  bookingMode: 'self', // 'self' | 'experts'
  activeTab: 'flights', // self: 'flights' | 'hotels' | 'trains' | 'buses' | 'cabs' | 'my-trips' | 'alerts' | 'wallet'
  expertsTab: 'find', // experts: 'find' | 'requests' | 'quotes' | 'become'
  tripType: 'one-way', // 'one-way' | 'round-trip' | 'multi-city'
  legs: [
    { from: '', fromText: '', to: '', toText: '', date: '' },
  ],
  returnDate: '',
  passengers: { adults: 1, children: 0, infants: 0 },
  cabin: 'Economy',
  travellersPopoverOpen: false,
  flightGate: createSearchGate(),
  activeLegIndex: 0,
  selectedFlights: {}, // legIndex -> flight
  sortBy: 'best',
  filters: {
    stops: 'any',
    airlines: [],
    maxPrice: 60000,
    depBands: [],
    maxDurationMins: 720,
  },
  mobileFiltersOpen: false,
  modal: null,
  expandedTripId: null,
  subDialog: null,
  alertFormError: '',
  myTripsTypeFilter: 'all',
  alertsTypeFilter: 'all',
  walletTypeFilter: 'all',
};

const TYPE_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'flight', label: 'Flights' },
  { id: 'hotel', label: 'Hotels' },
  { id: 'train', label: 'Trains' },
  { id: 'bus', label: 'Buses' },
  { id: 'cab', label: 'Cabs' },
  { id: 'expert', label: 'Local Experts' },
];

function renderTypeFilterBar(scope, activeValue) {
  return `
    <div class="yb-pill-group" role="tablist" aria-label="Filter by booking type">
      ${TYPE_FILTERS.map(tf => `
        <button type="button" class="yb-pill-btn ${activeValue === tf.id ? 'active' : ''}" data-type-filter-scope="${scope}" data-type-filter-val="${tf.id}">
          ${tf.label}
        </button>
      `).join('')}
    </div>
  `;
}

// Helpers escapeHtml & showToast imported from ./shared/

function getTotalPax() {
  return bookingState.passengers.adults + bookingState.passengers.children;
}

function getEffectiveLegs(legsSource = bookingState.legs, tripType = bookingState.tripType, returnDate = bookingState.returnDate) {
  if (tripType === 'one-way') {
    return [legsSource[0]];
  }
  if (tripType === 'round-trip') {
    const out = legsSource[0];
    return [
      out,
      { from: out.to, to: out.from, date: returnDate },
    ];
  }
  return legsSource;
}

// showToast imported from ./shared/ui.js

export function renderNextFlightCard() {
  const body = document.getElementById('dash-next-flight-body');
  const btn = document.getElementById('btn-dash-next-flight');
  if (!body) return;
  const upcoming = getBookings().filter(b => b.status !== 'Cancelled');
  if (!upcoming.length) {
    if (btn) btn.textContent = 'Book Flights →';
    body.innerHTML = `<p style="font-size: 0.875rem; color: var(--color-text-secondary); margin: 0;">No upcoming flight booked yet. Search India-first fares in Bookings.</p>`;
    return;
  }
  if (btn) btn.textContent = 'View trip →';
  const next = upcoming[0];
  const leg = next.flights[0];
  body.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
      <div>
        <div style="font-family:var(--font-display); font-weight:700; font-size:1rem;">${escapeHtml(leg.from)} → ${escapeHtml(leg.to)} · ${escapeHtml(leg.flightNumber)}</div>
        <div style="font-size:0.8125rem; color:var(--color-text-secondary);">${escapeHtml(leg.date)} · ${escapeHtml(leg.depTime)} ${BOOKING_CONFIG.timezoneLabel} · PNR <strong>${escapeHtml(next.pnr)}</strong></div>
      </div>
      <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">${escapeHtml(next.status)}</span>
    </div>
  `;
}

function resolveAirportCode(rawText, storedCode = '') {
  if (storedCode && getAirportByCode(storedCode)) return storedCode;
  const raw = String(rawText || '').trim();
  if (!raw) return '';
  const paren = /\(([A-Za-z]{3})\)/.exec(raw);
  if (paren && getAirportByCode(paren[1])) return paren[1].toUpperCase();
  const exactCode = getAirportByCode(raw);
  if (exactCode) return exactCode.code;
  const byCity = getAirports().find(a => a.city.toLowerCase() === raw.toLowerCase());
  return byCity ? byCity.code : '';
}

function validateFlightSearch() {
  const today = getTodayISTDateString(0);
  const fieldErrors = {};
  let firstInvalidId = '';
  const addErr = (id, msg) => {
    if (!fieldErrors[id]) fieldErrors[id] = msg;
    if (!firstInvalidId) firstInvalidId = id;
  };

  const { adults, children, infants } = bookingState.passengers;
  const totalPax = adults + children;
  if (totalPax < 1 || totalPax > 9) {
    addErr('yb-travellers-toggle', 'Select between 1 and 9 travellers.');
  } else if (infants > adults) {
    addErr('yb-travellers-toggle', 'Infants cannot exceed adults.');
  }

  const rawLegs = bookingState.tripType === 'multi-city' ? bookingState.legs : [bookingState.legs[0]];
  const resolvedLegs = [];

  for (let i = 0; i < rawLegs.length; i += 1) {
    const leg = rawLegs[i];
    const fromId = `yb-ac-${i}-from`;
    const toId = `yb-ac-${i}-to`;
    const dateId = `yb-date-${i}`;

    const fromCode = resolveAirportCode(leg.fromText, leg.from);
    const toCode = resolveAirportCode(leg.toText, leg.to);

    if (!String(leg.fromText || leg.from || '').trim()) {
      addErr(fromId, "Choose where you're flying from.");
    } else if (!fromCode) {
      addErr(fromId, 'Select a valid departure airport from the list.');
    }

    if (!String(leg.toText || leg.to || '').trim()) {
      addErr(toId, "Choose where you're flying to.");
    } else if (!toCode) {
      addErr(toId, 'Select a valid arrival airport from the list.');
    } else if (fromCode && fromCode === toCode) {
      addErr(toId, 'Arrival airport must be different from departure.');
    }

    if (!leg.date) {
      addErr(dateId, 'Choose a departure date.');
    } else if (leg.date < today) {
      addErr(dateId, 'Departure date cannot be in the past.');
    } else if (i > 0 && rawLegs[i - 1].date && leg.date < rawLegs[i - 1].date) {
      addErr(dateId, 'Must be on or after the previous leg date.');
    }

    resolvedLegs.push({ from: fromCode, to: toCode, date: leg.date });
  }

  if (bookingState.tripType === 'round-trip') {
    const depDate = rawLegs[0].date;
    if (!bookingState.returnDate) {
      addErr('yb-return-date', 'Choose a return date.');
    } else if (bookingState.returnDate < today) {
      addErr('yb-return-date', 'Return date cannot be in the past.');
    } else if (depDate && bookingState.returnDate < depDate) {
      addErr('yb-return-date', 'Return date must be on or after departure.');
    }
  }

  if (firstInvalidId) {
    return { ok: false, fieldErrors, firstInvalidId, summaryError: fieldErrors[firstInvalidId] };
  }

  return {
    ok: true,
    snapshot: {
      tripType: bookingState.tripType,
      legs: getEffectiveLegs(resolvedLegs, bookingState.tripType, bookingState.returnDate),
      cabin: bookingState.cabin,
      passengers: { ...bookingState.passengers },
      paxCount: totalPax,
    },
  };
}

function runSearch(resetSelections = true) {
  if (resetSelections) {
    bookingState.selectedFlights = {};
    bookingState.activeLegIndex = 0;
  }
  submitSearchGate(bookingState.flightGate, {
    validate: validateFlightSearch,
    focusRoot: () => bookingState.rootEl,
    onUpdate: () => render(),
    execute: snap => new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          if (typeof window !== 'undefined' && window.sessionStorage?.getItem('yatra_sim_search_error') === '1') {
            window.sessionStorage.removeItem('yatra_sim_search_error');
            throw new Error('Simulated flight search error. Please retry.');
          }
          const legResults = snap.legs.map(leg => searchFlightsForLeg({
            from: leg.from,
            to: leg.to,
            date: leg.date,
            cabin: snap.cabin,
            passengers: snap.paxCount,
          }));
          const dateStrips = snap.legs.map(leg => get7DayLowestFares(leg.from, leg.to, leg.date, snap.cabin));
          resolve({ items: legResults.flat(), extra: { legResults, dateStrips } });
        } catch (err) {
          reject(err);
        }
      }, 220);
    }),
  });
}

function renderAirportField(legIdx, fieldKey, label, leg) {
  const codeValue = leg[fieldKey];
  const textValue = leg[`${fieldKey}Text`];
  const airport = codeValue ? getAirportByCode(codeValue) : null;
  const display = textValue !== undefined && textValue !== '' ? textValue : (airport ? `${airport.city} (${airport.code})` : '');
  const fieldId = `yb-ac-${legIdx}-${fieldKey}`;
  return `
    <div class="yb-field" data-ac-wrap="${legIdx}-${fieldKey}">
      <label for="${fieldId}">${label}</label>
      <input
        id="${fieldId}"
        class="yb-input yb-ac-input ${bookingState.flightGate.fieldErrors[fieldId] ? 'is-invalid' : ''}"
        type="text"
        value="${escapeHtml(display)}"
        data-leg="${legIdx}"
        data-field="${fieldKey}"
        autocomplete="off"
        role="combobox"
        aria-expanded="false"
        aria-autocomplete="list"
        ${fieldInvalidAttrs(bookingState.flightGate, fieldId)}
        placeholder="City or airport code"
      />
      ${renderFieldError(bookingState.flightGate, fieldId)}
    </div>
  `;
}

function renderSearchBar() {
  const today = getTodayISTDateString(0);
  const totalPax = getTotalPax() + bookingState.passengers.infants;
  const paxSummary = `${totalPax} Traveller${totalPax > 1 ? 's' : ''} · ${bookingState.cabin}`;
  const gate = bookingState.flightGate;
  const isBusy = gate.phase === 'loading';

  let legsHtml = '';
  if (bookingState.tripType === 'multi-city') {
    legsHtml = bookingState.legs.map((leg, idx) => `
      <div class="yb-search-grid multi-leg">
        ${renderAirportField(idx, 'from', `From (Leg ${idx + 1})`, leg)}
        <button type="button" class="yb-swap-btn" data-swap-leg="${idx}" aria-label="Swap origin and destination for leg ${idx + 1}">⇄</button>
        ${renderAirportField(idx, 'to', `To (Leg ${idx + 1})`, leg)}
        <div class="yb-field">
          <label for="yb-date-${idx}">Departure</label>
          <input id="yb-date-${idx}" class="yb-input yb-leg-date ${gate.fieldErrors[`yb-date-${idx}`] ? 'is-invalid' : ''}" type="date" min="${today}" value="${escapeHtml(leg.date)}" data-leg="${idx}" ${fieldInvalidAttrs(gate, `yb-date-${idx}`)} />
          ${renderFieldError(gate, `yb-date-${idx}`)}
        </div>
        <div style="display:flex; gap:6px; align-items:center;">
          ${bookingState.legs.length > 2 ? `<button type="button" class="btn btn-secondary" data-remove-leg="${idx}" style="min-height:44px;">✕</button>` : ''}
        </div>
      </div>
    `).join('');
  } else {
    const leg = bookingState.legs[0];
    const isRound = bookingState.tripType === 'round-trip';
    legsHtml = `
      <div class="yb-search-grid ${isRound ? '' : 'one-way'}">
        ${renderAirportField(0, 'from', 'From', leg)}
        <button type="button" class="yb-swap-btn" data-swap-leg="0" aria-label="Swap origin and destination">⇄</button>
        ${renderAirportField(0, 'to', 'To', leg)}
        <div class="yb-field">
          <label for="yb-date-0">Departure</label>
          <input id="yb-date-0" class="yb-input yb-leg-date ${gate.fieldErrors['yb-date-0'] ? 'is-invalid' : ''}" type="date" min="${today}" value="${escapeHtml(leg.date)}" data-leg="0" ${fieldInvalidAttrs(gate, 'yb-date-0')} />
          ${renderFieldError(gate, 'yb-date-0')}
        </div>
        ${isRound ? `
          <div class="yb-field">
            <label for="yb-return-date">Return</label>
            <input id="yb-return-date" class="yb-input ${gate.fieldErrors['yb-return-date'] ? 'is-invalid' : ''}" type="date" min="${escapeHtml(leg.date || today)}" value="${escapeHtml(bookingState.returnDate)}" ${fieldInvalidAttrs(gate, 'yb-return-date')} />
            ${renderFieldError(gate, 'yb-return-date')}
          </div>
        ` : ''}
        <div class="yb-field">
          <label>Travellers &amp; Cabin</label>
          <button type="button" class="yb-travellers-btn ${gate.fieldErrors['yb-travellers-toggle'] ? 'is-invalid' : ''}" id="yb-travellers-toggle" aria-expanded="${bookingState.travellersPopoverOpen}" ${fieldInvalidAttrs(gate, 'yb-travellers-toggle')}>
            <span>${escapeHtml(paxSummary)}</span>
            <span aria-hidden="true">▾</span>
          </button>
          ${renderFieldError(gate, 'yb-travellers-toggle')}
          ${bookingState.travellersPopoverOpen ? renderTravellersPopover() : ''}
        </div>
        <button type="button" class="btn btn-primary" id="yb-search-submit" style="min-height:44px; padding:0 20px;" ${isBusy ? 'disabled' : ''}>
          ${isBusy ? 'Searching...' : 'Search Flights'}
        </button>
      </div>
    `;
  }

  return `
    <div class="yb-search-sticky" role="search" aria-label="Flight search">
      <div class="yb-trip-type-row">
        <div class="yb-pill-group" role="tablist" aria-label="Trip type">
          ${['one-way', 'round-trip', 'multi-city'].map(type => `
            <button type="button" class="yb-pill-btn ${bookingState.tripType === type ? 'active' : ''}" data-trip-type="${type}">
              ${type === 'one-way' ? 'One way' : type === 'round-trip' ? 'Round trip' : 'Multi city'}
            </button>
          `).join('')}
        </div>
        <span class="yb-ist-note">All flight times shown in ${BOOKING_CONFIG.timezoneLabel} · Fares in ${BOOKING_CONFIG.currency}</span>
      </div>
      <div class="yb-legs-stack">
        ${legsHtml}
      </div>
      ${bookingState.tripType === 'multi-city' ? `
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-top:12px;">
          <div style="display:flex; gap:8px; align-items:center; position:relative;">
            ${bookingState.legs.length < 4 ? `<button type="button" class="btn btn-secondary" id="yb-add-leg">+ Add another flight</button>` : ''}
            <button type="button" class="yb-travellers-btn" id="yb-travellers-toggle" style="width:auto; min-width:210px;">
              <span>${escapeHtml(paxSummary)}</span><span>▾</span>
            </button>
            ${bookingState.travellersPopoverOpen ? renderTravellersPopover() : ''}
          </div>
          <button type="button" class="btn btn-primary" id="yb-search-submit" style="min-height:44px; padding:0 24px;" ${isBusy ? 'disabled' : ''}>
            ${isBusy ? 'Searching...' : 'Search Multi-city'}
          </button>
        </div>
      ` : ''}
      ${gate.summaryError ? `<div class="yb-error-banner" role="alert" aria-live="polite">${escapeHtml(gate.summaryError)}</div>` : ''}
      ${renderStaleHint(gate)}
    </div>
  `;
}

function renderTravellersPopover() {
  const { adults, children, infants } = bookingState.passengers;
  return `
    <div class="yb-popover" id="yb-travellers-popover" role="dialog" aria-label="Select travellers and cabin">
      <div class="yb-stepper-row">
        <div><strong>Adults</strong><div class="yb-airport-sub">12+ years</div></div>
        <div class="yb-stepper-controls">
          <button type="button" class="yb-stepper-btn" data-pax-dec="adults" ${adults <= 1 ? 'disabled' : ''}>−</button>
          <span>${adults}</span>
          <button type="button" class="yb-stepper-btn" data-pax-inc="adults" ${adults >= 6 ? 'disabled' : ''}>+</button>
        </div>
      </div>
      <div class="yb-stepper-row">
        <div><strong>Children</strong><div class="yb-airport-sub">2–11 years</div></div>
        <div class="yb-stepper-controls">
          <button type="button" class="yb-stepper-btn" data-pax-dec="children" ${children <= 0 ? 'disabled' : ''}>−</button>
          <span>${children}</span>
          <button type="button" class="yb-stepper-btn" data-pax-inc="children" ${children >= 4 ? 'disabled' : ''}>+</button>
        </div>
      </div>
      <div class="yb-stepper-row">
        <div><strong>Infants</strong><div class="yb-airport-sub">Under 2 yrs</div></div>
        <div class="yb-stepper-controls">
          <button type="button" class="yb-stepper-btn" data-pax-dec="infants" ${infants <= 0 ? 'disabled' : ''}>−</button>
          <span>${infants}</span>
          <button type="button" class="yb-stepper-btn" data-pax-inc="infants" ${infants >= adults ? 'disabled' : ''}>+</button>
        </div>
      </div>
      <div class="yb-field">
        <label for="yb-cabin-select">Cabin Class</label>
        <select id="yb-cabin-select" class="yb-select">
          ${Object.keys(BOOKING_CONFIG.cabinMultipliers).map(c => `<option value="${c}" ${bookingState.cabin === c ? 'selected' : ''}>${c}</option>`).join('')}
        </select>
      </div>
      <button type="button" class="btn btn-primary" id="yb-travellers-done">Done</button>
    </div>
  `;
}

function renderFiltersPanel(allAirlinesInRoute) {
  const f = bookingState.filters;
  const activeCount = (f.stops !== 'any' ? 1 : 0) + f.airlines.length + f.depBands.length + (f.maxPrice < 60000 ? 1 : 0) + (f.maxDurationMins < 720 ? 1 : 0);
  return `
    <aside class="yb-filters-panel ${bookingState.mobileFiltersOpen ? 'mobile-open' : ''}" aria-label="Flight filters">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <strong>Filters ${activeCount ? `(${activeCount})` : ''}</strong>
        <div style="display:flex; gap:8px;">
          ${activeCount ? `<button type="button" class="dash-link-btn" id="yb-clear-filters">Clear all</button>` : ''}
          ${bookingState.mobileFiltersOpen ? `<button type="button" class="btn btn-secondary" id="yb-close-filters" style="min-height:32px; padding:4px 10px;">Done</button>` : ''}
        </div>
      </div>

      <div class="yb-filter-group">
        <h3 class="yb-filter-title">Stops</h3>
        ${[
          { val: 'any', label: 'Any stops' },
          { val: '0', label: 'Non-stop only' },
          { val: '1', label: '1+ stop' },
        ].map(opt => `
          <label class="yb-check-row">
            <span><input type="radio" name="yb-stops" value="${opt.val}" ${f.stops === opt.val ? 'checked' : ''} /> ${opt.label}</span>
          </label>
        `).join('')}
      </div>

      <div class="yb-filter-group">
        <h3 class="yb-filter-title">Departure (IST)</h3>
        ${[
          { id: 'morning', label: 'Morning (05:00–12:00)' },
          { id: 'afternoon', label: 'Afternoon (12:00–17:00)' },
          { id: 'evening', label: 'Evening (17:00–21:00)' },
          { id: 'night', label: 'Night (21:00–05:00)' },
        ].map(b => `
          <label class="yb-check-row">
            <span><input type="checkbox" class="yb-dep-band" value="${b.id}" ${f.depBands.includes(b.id) ? 'checked' : ''} /> ${b.label}</span>
          </label>
        `).join('')}
      </div>

      <div class="yb-filter-group">
        <h3 class="yb-filter-title">Airlines</h3>
        ${allAirlinesInRoute.length ? allAirlinesInRoute.map(code => {
          const al = AIRLINES[code] || { name: code };
          return `
            <label class="yb-check-row">
              <span><input type="checkbox" class="yb-airline-check" value="${code}" ${f.airlines.includes(code) ? 'checked' : ''} /> ${escapeHtml(al.name)}</span>
              <span class="yb-airport-sub">${code}</span>
            </label>
          `;
        }).join('') : `<span class="yb-airport-sub">No airlines for this route</span>`}
      </div>

      <div class="yb-filter-group">
        <h3 class="yb-filter-title">Max Price: ${formatCurrency(f.maxPrice)}</h3>
        <input type="range" id="yb-max-price" min="2500" max="60000" step="500" value="${f.maxPrice}" />
      </div>

      <div class="yb-filter-group">
        <h3 class="yb-filter-title">Max Duration: ${Math.floor(f.maxDurationMins / 60)}h ${f.maxDurationMins % 60}m</h3>
        <input type="range" id="yb-max-dur" min="60" max="720" step="15" value="${f.maxDurationMins}" />
      </div>
    </aside>
  `;
}

function renderFlightCard(flight, isSelected) {
  const stopText = flight.stops === 0 ? 'Non-stop' : `1 stop via ${flight.stopAirport} (${flight.layoverMins}m)`;
  return `
    <article class="yb-flight-card ${isSelected ? 'selected' : ''}">
      <div class="yb-airline-col">
        <div class="yb-airline-badge" aria-hidden="true">${escapeHtml(flight.airlineBadge)}</div>
        <div>
          <div class="yb-airline-name">${escapeHtml(flight.airlineName)}</div>
          <div class="yb-flight-num">${escapeHtml(flight.flightNumber)} · ${escapeHtml(flight.aircraft)}</div>
        </div>
      </div>

      <div class="yb-route-col">
        <div>
          <div class="yb-time-big">${escapeHtml(flight.depTime)}</div>
          <div class="yb-code-sub">${escapeHtml(flight.from)} · IST</div>
        </div>
        <div class="yb-duration-mid">
          <span>${escapeHtml(flight.durationLabel)}</span>
          <div class="yb-route-line"></div>
          <span>${escapeHtml(stopText)}</span>
        </div>
        <div style="text-align:right;">
          <div class="yb-time-big">${escapeHtml(flight.arrTime)}${flight.nextDay ? ' <sup style="font-size:0.65rem;">+1d</sup>' : ''}</div>
          <div class="yb-code-sub">${escapeHtml(flight.to)} · IST</div>
        </div>
      </div>

      <div class="yb-price-col">
        <div class="yb-price-big">${formatCurrency(flight.unitFareINR)}</div>
        <div class="yb-airport-sub">per traveller · ${escapeHtml(flight.cabin)}</div>
        ${flight.seatsLeft <= 7 ? `<span class="yb-seats-tag">${flight.seatsLeft} seats left</span>` : ''}
        <button type="button" class="btn ${isSelected ? 'btn-secondary' : 'btn-primary'} yb-select-flight" data-flight-id="${escapeHtml(flight.id)}">
          ${isSelected ? '✓ Selected' : 'Select →'}
        </button>
      </div>

      <div class="yb-amenities-row">
        <div style="display:flex; flex-wrap:wrap; gap:6px;">
          <span class="yb-chip">${flight.onTimePct}% on-time</span>
          ${(flight.amenities || []).map(a => `<span class="yb-chip">${escapeHtml(a)}</span>`).join('')}
        </div>
        <span>15 kg check-in · 7 kg cabin</span>
      </div>
    </article>
  `;
}

function renderSearchTab() {
  const gate = bookingState.flightGate;
  if (gate.phase === 'idle' || gate.phase === 'stale') {
    return renderSearchBar();
  }
  if (gate.phase === 'loading' || gate.phase === 'error') {
    return `
      ${renderSearchBar()}
      ${renderSearchLiveStatus(gate, 'flights')}
    `;
  }

  const snap = gate.snapshot;
  const legs = snap.legs;
  const activeLeg = legs[bookingState.activeLegIndex] || legs[0];
  const paxCount = snap.paxCount;
  const unfiltered = (gate.extra.legResults && gate.extra.legResults[bookingState.activeLegIndex]) || [];
  const airlinesInRoute = [...new Set(unfiltered.map(f => f.airlineCode))];

  const results = searchFlightsForLeg({
    from: activeLeg.from,
    to: activeLeg.to,
    date: activeLeg.date,
    cabin: snap.cabin,
    passengers: paxCount,
    filters: bookingState.filters,
    sortBy: bookingState.sortBy,
  });

  const dateStrip = (gate.extra.dateStrips && gate.extra.dateStrips[bookingState.activeLegIndex]) || [];
  const activeFilterCount = (bookingState.filters.stops !== 'any' ? 1 : 0) + bookingState.filters.airlines.length + bookingState.filters.depBands.length + (bookingState.filters.maxPrice < 60000 ? 1 : 0);

  const selectedLegsCount = legs.filter((_, i) => Boolean(bookingState.selectedFlights[i])).length;
  const allLegsSelected = selectedLegsCount === legs.length && legs.length > 0;
  const trayTotal = legs.reduce((sum, _, i) => sum + ((bookingState.selectedFlights[i]?.unitFareINR || 0) * paxCount), 0);

  return `
    ${renderSearchBar()}

    ${legs.length > 1 ? `
      <div class="yb-leg-tabs" role="tablist" aria-label="Flight legs">
        ${legs.map((leg, i) => {
          const picked = bookingState.selectedFlights[i];
          return `
            <button type="button" class="yb-leg-tab ${bookingState.activeLegIndex === i ? 'active' : ''}" data-leg-tab="${i}">
              <span>Leg ${i + 1}: ${escapeHtml(leg.from)} → ${escapeHtml(leg.to)}</span>
              ${picked ? `<span class="yb-chip">${escapeHtml(picked.flightNumber)}</span>` : '<span class="yb-airport-sub">Pick flight</span>'}
            </button>
          `;
        }).join('')}
      </div>
    ` : ''}

    <div class="yb-date-strip" aria-label="7-day lowest fares">
      ${dateStrip.map(d => `
        <button type="button" class="yb-date-chip ${d.isSelected ? 'active' : ''}" data-strip-date="${d.date}" ${d.disabled ? 'disabled' : ''}>
          <span class="yb-date-chip-day">${escapeHtml(d.label)}</span>
          <span class="yb-date-chip-price">${d.lowestFare ? formatCurrency(d.lowestFare) : '—'}</span>
        </button>
      `).join('')}
    </div>

    <div class="yb-results-toolbar" aria-live="polite">
      <h2 class="yb-results-count">Results (${results.length}) · ${escapeHtml(activeLeg.from)} → ${escapeHtml(activeLeg.to)}</h2>
      <div class="yb-toolbar-actions">
        <button type="button" class="btn btn-secondary yb-mobile-filter-btn" id="yb-open-filters">
          Filters ${activeFilterCount ? `(${activeFilterCount})` : ''}
        </button>
        <label for="yb-sort-select" class="yb-airport-sub" style="font-weight:700;">Sort:</label>
        <select id="yb-sort-select" class="yb-select" style="width:auto; min-height:38px;">
          <option value="best" ${bookingState.sortBy === 'best' ? 'selected' : ''}>Best</option>
          <option value="cheapest" ${bookingState.sortBy === 'cheapest' ? 'selected' : ''}>Cheapest</option>
          <option value="fastest" ${bookingState.sortBy === 'fastest' ? 'selected' : ''}>Fastest</option>
          <option value="earliest" ${bookingState.sortBy === 'earliest' ? 'selected' : ''}>Earliest</option>
        </select>
      </div>
    </div>

    <div class="yb-main-grid">
      ${renderFiltersPanel(airlinesInRoute)}
      <div class="yb-results-col">
        ${results.length ? results.map(fl => renderFlightCard(fl, bookingState.selectedFlights[bookingState.activeLegIndex]?.id === fl.id)).join('') : `
          <div class="yb-empty-state" role="status" aria-live="polite">
            <h3 style="margin:0; font-family:var(--font-display);">No flights found</h3>
            <p style="margin:0; color:var(--color-text-secondary);">Try nearby dates on the 7-day strip above or reset your filters.</p>
            <button type="button" class="btn btn-secondary" id="yb-empty-reset">Reset filters</button>
          </div>
        `}
      </div>
    </div>

    ${legs.length > 1 && selectedLegsCount > 0 ? `
      <div class="yb-selection-tray">
        <div>
          <strong>${selectedLegsCount} of ${legs.length} flights selected</strong>
          <div style="font-size:0.8125rem; opacity:0.85;">Estimated base for ${paxCount} traveller${paxCount > 1 ? 's' : ''}: ${formatCurrency(trayTotal)}</div>
        </div>
        <button type="button" class="btn btn-primary" id="yb-continue-booking" ${allLegsSelected ? '' : 'disabled'}>
          ${allLegsSelected ? 'Continue to Booking →' : `Select ${legs.length - selectedLegsCount} more leg(s)`}
        </button>
      </div>
    ` : ''}
  `;
}

// ============================================================================
// 4-Step Booking Modal (Fare -> Seats -> Passenger -> Pay -> Ticket/Done)
// ============================================================================

function openBookingModal() {
  const snap = bookingState.flightGate.snapshot;
  const legs = snap ? snap.legs : getEffectiveLegs();
  const flights = legs.map((_, i) => bookingState.selectedFlights[i]).filter(Boolean);
  if (!flights.length) return;

  const paxCount = snap ? snap.paxCount : getTotalPax();
  const modalCabin = snap ? snap.cabin : bookingState.cabin;
  const modalTripType = snap ? snap.tripType : bookingState.tripType;
  const isIntl = flights.some(f => f.isInternational);
  const passengers = Array.from({ length: paxCount }, (_, i) => ({
    fullName: '',
    dob: '',
    gender: 'Female',
    nationality: 'India',
    idType: isIntl ? 'Passport' : 'Aadhaar',
    idNumber: '',
    passportExpiry: '',
    saveTraveller: i === 0,
  }));

  bookingState.modal = {
    step: 1, // 1: Fare, 2: Seats, 3: Passenger, 4: Pay, 5: Done
    flights,
    cabin: modalCabin,
    tripType: modalTripType,
    isIntl,
    tierId: 'standard',
    baggageId: 'none',
    mealId: 'none',
    insuranceSelected: false,
    seatsByLeg: flights.map(() => Array(paxCount).fill(null)),
    activeSeatLeg: 0,
    activeSeatPax: 0,
    passengers,
    passengerError: '',
    payMethod: 'upi', // 'upi' | 'card' | 'netbanking' | 'wallet'
    bookingType: 'personal', // 'personal' | 'work'
    upiVpa: '',
    cardNumber: '',
    cardExpiry: '',
    cardCvv: '',
    cardName: '',
    netBank: BOOKING_CONFIG.netBankingBanks[0],
    promoInput: '',
    promoAppliedCode: '',
    promoMessage: '',
    termsAccepted: false,
    privacyAccepted: false,
    payError: '',
    holdExpiresAt: Date.now() + BOOKING_CONFIG.holdDurationSeconds * 1000,
    confirmedBooking: null,
  };

  startHoldInterval();
  renderModal();
}

let holdIntervalId = null;
function startHoldInterval() {
  clearInterval(holdIntervalId);
  holdIntervalId = setInterval(() => {
    if (!bookingState.modal || bookingState.modal.step === 5) {
      clearInterval(holdIntervalId);
      return;
    }
    const timerEl = document.getElementById('yb-hold-timer');
    if (timerEl) {
      const rem = computeHoldRemaining(bookingState.modal.holdExpiresAt);
      timerEl.textContent = rem.expired ? 'Fare hold expired' : `Fare held: ${rem.formatted}`;
    }
  }, 1000);
}

function getModalSeatFees() {
  const m = bookingState.modal;
  if (!m) return 0;
  let total = 0;
  m.flights.forEach((fl, legIdx) => {
    const map = generateSeatMap(fl.id, m.tierId);
    const chosen = m.seatsByLeg[legIdx] || [];
    chosen.forEach(code => {
      if (!code) return;
      const seat = map.find(s => s.code === code);
      if (seat) total += seat.price;
    });
  });
  return total;
}

function getModalBreakdown() {
  const m = bookingState.modal;
  return calculateFareBreakdown({
    flights: m.flights,
    tierId: m.tierId,
    passengers: m.passengers.length,
    cabin: m.cabin,
    seatFeesTotal: getModalSeatFees(),
    baggageId: m.baggageId,
    mealId: m.mealId,
    insuranceSelected: m.insuranceSelected,
    promoCode: m.promoAppliedCode,
  });
}

function renderModalStep1(m) {
  return `
    <div>
      <h3 style="margin:0 0 8px; font-family:var(--font-display);">Choose Fare Tier</h3>
      <div class="yb-tier-grid">
        ${BOOKING_CONFIG.fareTiers.map(t => {
          const est = calculateFareBreakdown({
            flights: m.flights,
            tierId: t.id,
            passengers: m.passengers.length,
            cabin: m.cabin,
          });
          return `
            <button type="button" class="yb-tier-card ${m.tierId === t.id ? 'selected' : ''}" data-select-tier="${t.id}">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong>${escapeHtml(t.name)}</strong>
                ${t.recommended ? `<span class="yb-chip" style="background:var(--color-brand-saffron);">Popular</span>` : ''}
              </div>
              <div style="font-family:var(--font-display); font-size:1.25rem; font-weight:700;">${formatCurrency(est.total)}</div>
              <div class="yb-airport-sub">${escapeHtml(t.tagline)}</div>
              <ul style="margin:4px 0 0; padding-left:16px; font-size:0.8125rem; color:var(--color-text-secondary);">
                <li>Cabin: ${t.cabinBag} · Check-in: ${t.checkInBag}</li>
                <li>Seats: ${t.seatRule}</li>
                <li>Changes: ${t.changeFee}</li>
                <li>Meal: ${t.mealRule}</li>
              </ul>
            </button>
          `;
        }).join('')}
      </div>
    </div>

    <div class="yb-form-grid">
      <div class="yb-field">
        <label for="yb-extra-bag">Extra Check-in Baggage (per traveller)</label>
        <select id="yb-extra-bag" class="yb-select">
          ${BOOKING_CONFIG.extras.baggage.map(b => `<option value="${b.id}" ${m.baggageId === b.id ? 'selected' : ''}>${escapeHtml(b.label)} (${formatCurrency(b.price)})</option>`).join('')}
        </select>
      </div>
      <div class="yb-field">
        <label for="yb-extra-meal">In-Flight Meal Add-on (per traveller)</label>
        <select id="yb-extra-meal" class="yb-select">
          ${BOOKING_CONFIG.extras.meals.map(ml => `<option value="${ml.id}" ${m.mealId === ml.id ? 'selected' : ''}>${escapeHtml(ml.label)} (${formatCurrency(ml.price)})</option>`).join('')}
        </select>
      </div>
    </div>

    <label class="yb-check-row" style="background:var(--color-surface-card); padding:12px; border-radius:var(--radius-md); border:1.5px solid var(--color-border-default);">
      <span>
        <input type="checkbox" id="yb-insurance-check" ${m.insuranceSelected ? 'checked' : ''} />
        <strong> ${escapeHtml(BOOKING_CONFIG.extras.insurance.label)}</strong>
      </span>
      <strong>+${formatCurrency(BOOKING_CONFIG.extras.insurance.pricePerPax)} / pax</strong>
    </label>
  `;
}

function renderModalStep2(m) {
  const fl = m.flights[m.activeSeatLeg] || m.flights[0];
  const seats = generateSeatMap(fl.id, m.tierId);
  const chosenForLeg = m.seatsByLeg[m.activeSeatLeg] || [];
  const rows = Array.from({ length: 10 }, (_, i) => i + 1);

  return `
    <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px;">
      <div class="yb-leg-tabs">
        ${m.flights.map((f, idx) => `
          <button type="button" class="yb-leg-tab ${m.activeSeatLeg === idx ? 'active' : ''}" data-seat-leg="${idx}">
            ${escapeHtml(f.from)} → ${escapeHtml(f.to)} (${escapeHtml(f.flightNumber)})
          </button>
        `).join('')}
      </div>
      <button type="button" class="btn btn-secondary" id="yb-skip-seats">Skip seat selection</button>
    </div>

    <div style="display:flex; flex-wrap:wrap; gap:8px;">
      ${m.passengers.map((_, pIdx) => `
        <button type="button" class="yb-pill-btn ${m.activeSeatPax === pIdx ? 'active' : ''}" data-seat-pax="${pIdx}">
          Traveller ${pIdx + 1}: ${chosenForLeg[pIdx] || 'Unassigned'}
        </button>
      `).join('')}
    </div>

    <div class="yb-seat-map-wrap">
      <div class="yb-seat-legend">
        <span>□ Available</span>
        <span style="color:var(--color-brand-teal); font-weight:700;">■ Selected</span>
        <span style="color:var(--color-state-warning); font-weight:700;">■ Exit Legroom (Row 5)</span>
        <span style="opacity:0.5;">■ Occupied</span>
      </div>
      <div class="yb-seat-grid">
        ${rows.map(r => {
          const rowSeats = seats.filter(s => s.row === r);
          const left = rowSeats.slice(0, 3);
          const right = rowSeats.slice(3, 6);
          const renderSeat = s => {
            const isChosen = chosenForLeg.includes(s.code);
            return `
              <button
                type="button"
                class="yb-seat-btn ${s.isExit ? 'exit' : ''} ${isChosen ? 'selected' : ''}"
                data-pick-seat="${s.code}"
                ${s.occupied ? 'disabled' : ''}
                title="Seat ${s.code} · ${s.type} (${s.price ? formatCurrency(s.price) : 'Free'})"
              >${s.code}</button>
            `;
          };
          return `
            <div class="yb-seat-row">
              <span class="yb-airport-sub">${r}</span>
              ${left.map(renderSeat).join('')}
              <span></span>
              ${right.map(renderSeat).join('')}
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderModalStep3(m) {
  const saved = getSavedTravellers();
  const maxDob = getTodayISTDateString(0);
  return `
    ${saved.length ? `
      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
        <span class="yb-airport-sub" style="font-weight:700;">Saved travellers:</span>
        ${saved.map(t => `
          <button type="button" class="yb-pill-btn" data-fill-traveller="${escapeHtml(t.id)}">${escapeHtml(t.fullName)} (${escapeHtml(t.idType)})</button>
        `).join('')}
      </div>
    ` : ''}

    ${m.passengers.map((p, idx) => `
      <div class="yb-breakdown-box">
        <strong>Traveller ${idx + 1} ${m.isIntl ? '(International — Passport required)' : ''}</strong>
        <div class="yb-form-grid">
          <div class="yb-field">
            <label>Full Name (as on Govt ID)</label>
            <input type="text" class="yb-input yb-pax-input" data-pax="${idx}" data-key="fullName" value="${escapeHtml(p.fullName)}" placeholder="e.g. Aarav Sharma" />
          </div>
          <div class="yb-field">
            <label>Date of Birth</label>
            <input type="date" class="yb-input yb-pax-input" max="${maxDob}" data-pax="${idx}" data-key="dob" value="${escapeHtml(p.dob)}" />
          </div>
          <div class="yb-field">
            <label>Gender</label>
            <select class="yb-select yb-pax-input" data-pax="${idx}" data-key="gender">
              ${['Female', 'Male', 'Non-binary / Other'].map(g => `<option value="${g}" ${p.gender === g ? 'selected' : ''}>${g}</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label>Nationality</label>
            <input type="text" class="yb-input yb-pax-input" data-pax="${idx}" data-key="nationality" value="${escapeHtml(p.nationality)}" />
          </div>
          <div class="yb-field">
            <label>ID Type</label>
            <select class="yb-select yb-pax-input" data-pax="${idx}" data-key="idType">
              ${(m.isIntl ? ['Passport'] : ['Aadhaar', 'Passport', 'Driving Licence', 'Voter ID']).map(id => `<option value="${id}" ${p.idType === id ? 'selected' : ''}>${id}</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label>${escapeHtml(p.idType)} Number</label>
            <input type="text" class="yb-input yb-pax-input" data-pax="${idx}" data-key="idNumber" value="${escapeHtml(p.idNumber)}" placeholder="${p.idType === 'Aadhaar' ? '12 digits' : 'ID number'}" />
          </div>
          ${p.idType === 'Passport' || m.isIntl ? `
            <div class="yb-field">
              <label>Passport Expiry Date</label>
              <input type="date" class="yb-input yb-pax-input" min="${maxDob}" data-pax="${idx}" data-key="passportExpiry" value="${escapeHtml(p.passportExpiry)}" />
            </div>
          ` : ''}
        </div>
        <label class="yb-check-row" style="margin-top:4px;">
          <span><input type="checkbox" class="yb-pax-save" data-pax="${idx}" ${p.saveTraveller ? 'checked' : ''} /> Save traveller to this browser</span>
        </label>
      </div>
    `).join('')}

    ${m.passengerError ? `<div class="yb-error-banner" role="alert">${escapeHtml(m.passengerError)}</div>` : ''}
  `;
}

function renderModalStep4(m) {
  const bd = getModalBreakdown();
  const wallet = getWallet();

  return `
    <div class="yb-pay-layout">
      <div style="display:flex; flex-direction:column; gap:12px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div class="yb-pill-group">
            <button type="button" class="yb-pill-btn ${m.bookingType === 'personal' ? 'active' : ''}" data-booking-type="personal">Personal Trip</button>
            <button type="button" class="yb-pill-btn ${m.bookingType === 'work' ? 'active' : ''}" data-booking-type="work">Work / GST Invoice</button>
          </div>
          <span class="yb-airport-sub">Mock Gateway · TODO: Razorpay</span>
        </div>

        <div class="yb-pill-group" role="tablist" aria-label="Payment method">
          ${[
            { id: 'upi', label: 'UPI' },
            { id: 'card', label: 'Card' },
            { id: 'netbanking', label: 'Net Banking' },
            { id: 'wallet', label: 'Wallet' },
          ].map(pm => `
            <button type="button" class="yb-pill-btn ${m.payMethod === pm.id ? 'active' : ''}" data-pay-method="${pm.id}">${pm.label}</button>
          `).join('')}
        </div>

        <div class="yb-breakdown-box">
          ${m.payMethod === 'upi' ? `
            <div class="yb-field">
              <label for="yb-upi-vpa">UPI ID / VPA</label>
              <input id="yb-upi-vpa" class="yb-input" type="text" value="${escapeHtml(m.upiVpa)}" placeholder="e.g. aarav@okicici" />
              <span class="yb-airport-sub">Mock UPI collect request (format validated).</span>
            </div>
          ` : m.payMethod === 'card' ? `
            <div class="yb-field">
              <label for="yb-card-num">Card Number (${detectCardBrand(m.cardNumber)})</label>
              <input id="yb-card-num" class="yb-input" type="text" inputmode="numeric" maxlength="19" value="${escapeHtml(m.cardNumber)}" placeholder="4111 1111 1111 1111" />
            </div>
            <div class="yb-form-grid">
              <div class="yb-field">
                <label for="yb-card-exp">Expiry (MM/YY)</label>
                <input id="yb-card-exp" class="yb-input" type="text" maxlength="5" value="${escapeHtml(m.cardExpiry)}" placeholder="08/29" />
              </div>
              <div class="yb-field">
                <label for="yb-card-cvv">CVV</label>
                <input id="yb-card-cvv" class="yb-input" type="password" maxlength="4" value="${escapeHtml(m.cardCvv)}" placeholder="123" />
              </div>
            </div>
            <span class="yb-airport-sub">Luhn, expiry & CVV validated locally. Raw card data is never stored.</span>
          ` : m.payMethod === 'netbanking' ? `
            <div class="yb-field">
              <label for="yb-netbank">Select Bank</label>
              <select id="yb-netbank" class="yb-select">
                ${BOOKING_CONFIG.netBankingBanks.map(b => `<option value="${escapeHtml(b)}" ${m.netBank === b ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
              </select>
            </div>
          ` : `
            <div>
              <strong>YatraSathi Wallet Balance: ${formatCurrency(wallet.balanceINR)}</strong>
              <p class="yb-airport-sub" style="margin:4px 0 0;">
                ${wallet.balanceINR >= bd.total ? 'Sufficient balance for instant checkout.' : 'Insufficient balance — choose another method or top up in Wallet.'}
              </p>
            </div>
          `}
        </div>

        <div style="display:flex; gap:8px;">
          <input id="yb-promo-input" class="yb-input" type="text" value="${escapeHtml(m.promoInput)}" placeholder="Promo code (YATRA10, FLYINDIA)" />
          <button type="button" class="btn btn-secondary" id="yb-apply-promo">Apply</button>
        </div>
        ${m.promoMessage ? `<span class="yb-airport-sub" style="font-weight:700;">${escapeHtml(m.promoMessage)}</span>` : ''}

        <label class="yb-check-row"><span><input type="checkbox" id="yb-terms-check" ${m.termsAccepted ? 'checked' : ''} /> I accept airline fare rules & Terms of Service</span></label>
        <label class="yb-check-row"><span><input type="checkbox" id="yb-privacy-check" ${m.privacyAccepted ? 'checked' : ''} /> I agree to YatraSathi's Privacy Policy</span></label>
        ${m.payError ? `<div class="yb-error-banner" role="alert">${escapeHtml(m.payError)}</div>` : ''}
      </div>

      <div class="yb-breakdown-box">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong>Price Breakdown</strong>
          <span class="yb-tooltip-trigger" title="Includes base fare, tier benefits, GST (${bd.gstRatePct}%), airport UDF/PSF & convenience fee.">?</span>
        </div>
        <div class="yb-breakdown-row"><span>Base Fare (${m.passengers.length} pax)</span><span>${formatCurrency(bd.baseFare)}</span></div>
        ${bd.tierUpgrade > 0 ? `<div class="yb-breakdown-row"><span>${escapeHtml(bd.tierName)} Tier</span><span>${formatCurrency(bd.tierUpgrade)}</span></div>` : ''}
        ${bd.seatFees > 0 ? `<div class="yb-breakdown-row"><span>Seat Selection</span><span>${formatCurrency(bd.seatFees)}</span></div>` : ''}
        ${bd.baggageFee > 0 ? `<div class="yb-breakdown-row"><span>Extra Baggage</span><span>${formatCurrency(bd.baggageFee)}</span></div>` : ''}
        ${bd.mealFee > 0 ? `<div class="yb-breakdown-row"><span>In-flight Meals</span><span>${formatCurrency(bd.mealFee)}</span></div>` : ''}
        ${bd.insuranceFee > 0 ? `<div class="yb-breakdown-row"><span>YatraShield Insurance</span><span>${formatCurrency(bd.insuranceFee)}</span></div>` : ''}
        <div class="yb-breakdown-row"><span>Airport & UDF Fees</span><span>${formatCurrency(bd.airportFees)}</span></div>
        <div class="yb-breakdown-row"><span>Convenience Fee</span><span>${formatCurrency(bd.convenienceFee)}</span></div>
        <div class="yb-breakdown-row"><span>GST (${bd.gstRatePct}%)</span><span>${formatCurrency(bd.gstAmount)}</span></div>
        ${bd.promoDiscount > 0 ? `<div class="yb-breakdown-row" style="color:var(--color-state-success);"><span>Promo (${escapeHtml(bd.promoApplied.code)})</span><span>−${formatCurrency(bd.promoDiscount)}</span></div>` : ''}
        <div class="yb-breakdown-row total"><span>Total Payable</span><span>${formatCurrency(bd.total)}</span></div>
      </div>
    </div>
  `;
}

function renderModalStep5(m) {
  const bk = m.confirmedBooking;
  const firstLeg = bk.flights[0];
  return `
    <div style="text-align:center;">
      <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">Booking Confirmed</span>
      <h3 style="margin:8px 0 4px; font-family:var(--font-display);">PNR: ${escapeHtml(bk.pnr)}</h3>
      <p class="yb-airport-sub" style="margin:0;">Paid ${formatCurrency(bk.breakdown.total)} via ${escapeHtml(bk.paymentSummary)} · Saved to My Trips</p>
      <p style="margin:6px 0 0; font-size:0.82rem; font-weight:700; color:var(--color-state-success);">Prototype Transition — ₹0 deducted from your account</p>
    </div>

    ${bk.passengers.map((p, pIdx) => `
      <div class="yb-boarding-pass">
        <div class="yb-bp-top">
          <strong>${escapeHtml(firstLeg.airlineName)} · ${escapeHtml(firstLeg.flightNumber)}</strong>
          <span>PNR ${escapeHtml(bk.pnr)}</span>
        </div>
        <div class="yb-bp-body">
          <div>
            <div style="font-family:var(--font-display); font-size:1.25rem; font-weight:700;">
              ${escapeHtml(firstLeg.from)} → ${escapeHtml(firstLeg.to)}
            </div>
            <div class="yb-airport-sub">${escapeHtml(p.fullName)} · ${escapeHtml(bk.cabin)} (${escapeHtml(bk.tierName)})</div>
            <div class="yb-bp-meta">
              <div><div class="yb-airport-sub">DATE</div><strong>${escapeHtml(firstLeg.date)}</strong></div>
              <div><div class="yb-airport-sub">DEP (IST)</div><strong>${escapeHtml(firstLeg.depTime)}</strong></div>
              <div><div class="yb-airport-sub">SEAT</div><strong>${escapeHtml(bk.seatsByLeg[0]?.[pIdx] || 'Auto')}</strong></div>
              <div><div class="yb-airport-sub">TERMINAL</div><strong>${escapeHtml(getAirportByCode(firstLeg.from)?.terminal || 'T1')}</strong></div>
            </div>
          </div>
          <svg width="74" height="74" viewBox="0 0 36 36" aria-label="Boarding pass QR">
            <rect width="36" height="36" fill="#FFF9F0" stroke="#17221F" stroke-width="1.5"/>
            <rect x="4" y="4" width="10" height="10" fill="#17221F"/>
            <rect x="22" y="4" width="10" height="10" fill="#17221F"/>
            <rect x="4" y="22" width="10" height="10" fill="#17221F"/>
            <rect x="17" y="17" width="6" height="6" fill="#06706B"/>
            <rect x="25" y="22" width="7" height="10" fill="#17221F"/>
          </svg>
        </div>
      </div>
    `).join('')}

    <div style="display:flex; flex-wrap:wrap; gap:8px; justify-content:center;">
      <div id="yb-dl-pdf-host" style="display:inline-flex;"></div>
      <div id="yb-dl-invoice-host" style="display:inline-flex;"></div>
      <div id="yb-dl-ics-host" style="display:inline-flex;"></div>
      <button type="button" class="btn btn-secondary" id="yb-share-ticket">Share</button>
      <button type="button" class="btn btn-primary" id="yb-view-mytrips">View in My Trips</button>
    </div>
  `;
}

function renderModal() {
  let host = document.getElementById('yb-modal-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yb-modal-host';
    document.body.appendChild(host);
  }
  const m = bookingState.modal;
  if (!m) {
    host.innerHTML = '';
    return;
  }

  const steps = ['1. Fare', '2. Seats', '3. Passenger', '4. Pay', '5. Ticket'];
  const rem = computeHoldRemaining(m.holdExpiresAt);
  const bd = getModalBreakdown();

  let bodyHtml = '';
  if (m.step === 1) bodyHtml = renderModalStep1(m);
  else if (m.step === 2) bodyHtml = renderModalStep2(m);
  else if (m.step === 3) bodyHtml = renderModalStep3(m);
  else if (m.step === 4) bodyHtml = renderModalStep4(m);
  else bodyHtml = renderModalStep5(m);

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Flight booking">
      <div class="yb-modal">
        <div class="yb-modal-header">
          <div>
            <strong style="font-family:var(--font-display); font-size:1.125rem;">
              ${m.flights.map(f => `${escapeHtml(f.from)}→${escapeHtml(f.to)}`).join(' · ')}
            </strong>
            <div class="yb-airport-sub">${m.passengers.length} Traveller${m.passengers.length > 1 ? 's' : ''} · ${escapeHtml(m.cabin)}</div>
          </div>
          <div style="display:flex; align-items:center; gap:10px;">
            ${m.step < 5 ? `<span class="yb-hold-timer" id="yb-hold-timer">${rem.expired ? 'Fare hold expired' : `Fare held: ${rem.formatted}`}</span>` : ''}
            <button type="button" class="btn btn-secondary" id="yb-modal-close" style="min-height:36px; padding:4px 12px;">Close</button>
          </div>
        </div>

        <div class="yb-stepper">
          ${steps.map((label, i) => {
            const num = i + 1;
            const cls = m.step === num ? 'active' : (m.step > num ? 'done' : '');
            return `<span class="yb-step-pill ${cls}">${label}</span>`;
          }).join('')}
        </div>

        <div class="yb-modal-body">${bodyHtml}</div>

        <div class="yb-modal-footer">
          <div>
            ${m.step < 5 ? `<strong>Total: ${formatCurrency(bd.total)}</strong> <span class="yb-airport-sub">(incl. GST & fees)</span>` : ''}
          </div>
          <div style="display:flex; gap:8px;">
            ${m.step > 1 && m.step < 5 ? `<button type="button" class="btn btn-secondary" id="yb-modal-back">← Back</button>` : ''}
            ${m.step < 4 ? `<button type="button" class="btn btn-primary" id="yb-modal-next">Continue →</button>` : ''}
            ${m.step === 4 ? `<button type="button" class="btn btn-primary" id="yb-modal-pay">Pay ${formatCurrency(bd.total)} →</button>` : ''}
            ${m.step === 5 ? `<button type="button" class="btn btn-primary" id="yb-modal-done-close">Done</button>` : ''}
          </div>
        </div>
      </div>
    </div>
  `;

  bindModalEvents();
}

function bindModalEvents() {
  const host = document.getElementById('yb-modal-host');
  const m = bookingState.modal;
  if (!host || !m) return;

  const closeModal = () => {
    clearInterval(holdIntervalId);
    bookingState.modal = null;
    renderModal();
  };

  host.querySelector('#yb-modal-close')?.addEventListener('click', closeModal);
  host.querySelector('#yb-modal-done-close')?.addEventListener('click', closeModal);

  host.querySelector('#yb-modal-back')?.addEventListener('click', () => {
    m.step = Math.max(1, m.step - 1);
    renderModal();
  });

  // Step 1
  host.querySelectorAll('[data-select-tier]').forEach(btn => {
    btn.addEventListener('click', () => {
      m.tierId = btn.getAttribute('data-select-tier');
      renderModal();
    });
  });
  host.querySelector('#yb-extra-bag')?.addEventListener('change', e => { m.baggageId = e.target.value; renderModal(); });
  host.querySelector('#yb-extra-meal')?.addEventListener('change', e => { m.mealId = e.target.value; renderModal(); });
  host.querySelector('#yb-insurance-check')?.addEventListener('change', e => { m.insuranceSelected = e.target.checked; renderModal(); });

  // Step 2
  host.querySelectorAll('[data-seat-leg]').forEach(btn => {
    btn.addEventListener('click', () => { m.activeSeatLeg = Number(btn.getAttribute('data-seat-leg')); renderModal(); });
  });
  host.querySelectorAll('[data-seat-pax]').forEach(btn => {
    btn.addEventListener('click', () => { m.activeSeatPax = Number(btn.getAttribute('data-seat-pax')); renderModal(); });
  });
  host.querySelectorAll('[data-pick-seat]').forEach(btn => {
    btn.addEventListener('click', () => {
      const code = btn.getAttribute('data-pick-seat');
      const arr = m.seatsByLeg[m.activeSeatLeg];
      const existingOwner = arr.indexOf(code);
      if (existingOwner === m.activeSeatPax) arr[m.activeSeatPax] = null;
      else if (existingOwner === -1) arr[m.activeSeatPax] = code;
      renderModal();
    });
  });
  host.querySelector('#yb-skip-seats')?.addEventListener('click', () => {
    m.seatsByLeg[m.activeSeatLeg] = m.seatsByLeg[m.activeSeatLeg].map(() => null);
    m.step = 3;
    renderModal();
  });

  // Step 3
  host.querySelectorAll('[data-fill-traveller]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = getSavedTravellers().find(x => x.id === btn.getAttribute('data-fill-traveller'));
      if (t) {
        m.passengers[0] = { ...m.passengers[0], ...t, saveTraveller: false };
        if (m.isIntl) m.passengers[0].idType = 'Passport';
        renderModal();
      }
    });
  });
  host.querySelectorAll('.yb-pax-input').forEach(el => {
    el.addEventListener('input', () => {
      const idx = Number(el.getAttribute('data-pax'));
      const key = el.getAttribute('data-key');
      m.passengers[idx][key] = el.value;
      if (key === 'idType') renderModal();
    });
  });
  host.querySelectorAll('.yb-pax-save').forEach(el => {
    el.addEventListener('change', () => {
      m.passengers[Number(el.getAttribute('data-pax'))].saveTraveller = el.checked;
    });
  });

  // Step 4
  host.querySelectorAll('[data-booking-type]').forEach(btn => {
    btn.addEventListener('click', () => { m.bookingType = btn.getAttribute('data-booking-type'); renderModal(); });
  });
  host.querySelectorAll('[data-pay-method]').forEach(btn => {
    btn.addEventListener('click', () => { m.payMethod = btn.getAttribute('data-pay-method'); m.payError = ''; renderModal(); });
  });
  host.querySelector('#yb-upi-vpa')?.addEventListener('input', e => { m.upiVpa = e.target.value; });
  host.querySelector('#yb-card-num')?.addEventListener('input', e => { m.cardNumber = e.target.value; });
  host.querySelector('#yb-card-exp')?.addEventListener('input', e => { m.cardExpiry = e.target.value; });
  host.querySelector('#yb-card-cvv')?.addEventListener('input', e => { m.cardCvv = e.target.value; });
  host.querySelector('#yb-netbank')?.addEventListener('change', e => { m.netBank = e.target.value; });
  host.querySelector('#yb-promo-input')?.addEventListener('input', e => { m.promoInput = e.target.value; });
  host.querySelector('#yb-apply-promo')?.addEventListener('click', () => {
    const code = m.promoInput.trim().toUpperCase();
    if (BOOKING_CONFIG.promoCodes[code]) {
      m.promoAppliedCode = code;
      const bd = getModalBreakdown();
      m.promoMessage = bd.promoDiscount > 0 ? `Applied ${code}: saved ${formatCurrency(bd.promoDiscount)}!` : `Minimum order not met for ${code}.`;
    } else {
      m.promoAppliedCode = '';
      m.promoMessage = 'Invalid promo code. Try YATRA10, FLYINDIA, or SATHIFIRST.';
    }
    renderModal();
  });
  host.querySelector('#yb-terms-check')?.addEventListener('change', e => { m.termsAccepted = e.target.checked; });
  host.querySelector('#yb-privacy-check')?.addEventListener('change', e => { m.privacyAccepted = e.target.checked; });

  // Next / Pay
  host.querySelector('#yb-modal-next')?.addEventListener('click', () => {
    if (m.step === 3) {
      for (let i = 0; i < m.passengers.length; i += 1) {
        const p = m.passengers[i];
        if (!p.fullName.trim() || !p.dob) {
          m.passengerError = `Please enter full name and date of birth for Traveller ${i + 1}.`;
          renderModal();
          return;
        }
        const check = validatePassengerId(p.idType, p.idNumber, m.isIntl, p.passportExpiry, m.flights[0].date);
        if (!check.valid) {
          m.passengerError = `Traveller ${i + 1}: ${check.message}`;
          renderModal();
          return;
        }
      }
      m.passengerError = '';
      m.passengers.forEach(p => {
        if (p.saveTraveller) saveTraveller(p);
      });
    }
    m.step += 1;
    renderModal();
  });

  host.querySelector('#yb-modal-pay')?.addEventListener('click', () => {
    if (computeHoldRemaining(m.holdExpiresAt).expired) {
      m.payError = 'Your 15-minute fare hold has expired. Please close and re-select the flight.';
      renderModal();
      return;
    }
    if (!m.termsAccepted || !m.privacyAccepted) {
      m.payError = 'Please accept the Terms & Conditions and Privacy Policy to continue.';
      renderModal();
      return;
    }
    const bd = getModalBreakdown();
    let paymentSummary = '';

    if (m.payMethod === 'upi') {
      if (!validateUpiVpa(m.upiVpa)) {
        m.payError = 'Enter a valid UPI ID (e.g. name@okicici).';
        renderModal();
        return;
      }
      paymentSummary = `UPI (${m.upiVpa.trim()})`;
    } else if (m.payMethod === 'card') {
      if (!validateLuhn(m.cardNumber)) {
        m.payError = 'Enter a valid card number (Luhn check failed).';
        renderModal();
        return;
      }
      if (!validateCardExpiry(m.cardExpiry)) {
        m.payError = 'Enter a valid future expiry date (MM/YY).';
        renderModal();
        return;
      }
      if (!validateCvv(m.cardCvv, m.cardNumber)) {
        m.payError = 'Enter a valid 3 or 4 digit CVV.';
        renderModal();
        return;
      }
      const last4 = m.cardNumber.replace(/\D/g, '').slice(-4);
      paymentSummary = `${detectCardBrand(m.cardNumber)} •••• ${last4}`;
      // Clear raw card data immediately
      m.cardNumber = '';
      m.cardCvv = '';
    } else if (m.payMethod === 'netbanking') {
      paymentSummary = `Net Banking (${m.netBank})`;
    } else if (m.payMethod === 'wallet') {
      const deb = debitWallet(bd.total, `Flight ${m.flights[0].from}→${m.flights[0].to}`);
      if (!deb.ok) {
        m.payError = deb.message;
        renderModal();
        return;
      }
      paymentSummary = 'YatraSathi Wallet';
    }

    const pnr = `YS${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const tierObj = BOOKING_CONFIG.fareTiers.find(t => t.id === m.tierId);
    const saved = saveBooking({
      id: `BK-${Date.now()}`,
      pnr,
      tripType: m.tripType,
      bookingType: m.bookingType,
      cabin: m.cabin,
      tierId: m.tierId,
      tierName: tierObj?.name || 'Standard',
      flights: m.flights,
      seatsByLeg: m.seatsByLeg,
      passengers: m.passengers.map(({ saveTraveller: _s, ...rest }) => rest),
      breakdown: bd,
      paymentSummary,
    });

    m.confirmedBooking = saved;
    m.step = 5;
    clearInterval(holdIntervalId);
    renderNextFlightCard();
    showToast(`Booking confirmed! PNR ${pnr}`);
    renderModal();
  });

  // Step 5 actions (using Parachute DownloadButton with real ReadableStream progress)
  const fl0 = (m.confirmedBooking.flights && m.confirmedBooking.flights[0]) || {};
  const bookingBasePayload = {
    pnr: m.confirmedBooking.pnr,
    status: m.confirmedBooking.status || 'Confirmed',
    totalInr: m.confirmedBooking.totalInr || m.totalInr || 0,
    flights: m.confirmedBooking.flights || [],
  };
  if (window.YatraDownloadButton) {
    const pdfHost = host.querySelector('#yb-dl-pdf-host');
    const invHost = host.querySelector('#yb-dl-invoice-host');
    const icsHost = host.querySelector('#yb-dl-ics-host');
    window.YatraDownloadButton.create(pdfHost, {
      label: 'Ticket PDF',
      ariaLabel: 'Download Ticket PDF',
      onTrigger: (_btn, api) => api.startDownload({
        url: '/api/bookings/download',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
        body: JSON.stringify({ format: 'pdf', docType: 'ticket', booking: bookingBasePayload }),
        filename: `${m.confirmedBooking.pnr}-ticket.pdf`,
      }),
    });
    window.YatraDownloadButton.create(invHost, {
      label: 'Invoice PDF',
      ariaLabel: 'Download Booking Invoice PDF',
      onTrigger: (_btn, api) => api.startDownload({
        url: '/api/bookings/download',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
        body: JSON.stringify({ format: 'pdf', docType: 'invoice', booking: bookingBasePayload }),
        filename: `${m.confirmedBooking.pnr}-invoice.pdf`,
      }),
    });
    window.YatraDownloadButton.create(icsHost, {
      label: 'Calendar (.ics)',
      ariaLabel: 'Download Flight Calendar (.ics)',
      onTrigger: (_btn, api) => api.startDownload({
        url: '/api/bookings/download',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
        body: JSON.stringify({ format: 'ics', docType: 'ticket', booking: bookingBasePayload }),
        filename: `${m.confirmedBooking.pnr}-${fl0.from || 'DEP'}-${fl0.to || 'ARR'}.ics`,
      }),
    });
  }
  host.querySelector('#yb-share-ticket')?.addEventListener('click', async () => {
    const fl = m.confirmedBooking.flights[0];
    const text = `YatraSathi Flight ${fl.flightNumber}: ${fl.from} → ${fl.to} on ${fl.date} at ${fl.depTime} IST (PNR: ${m.confirmedBooking.pnr})`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text).catch(() => {});
    }
    showToast('Itinerary copied to clipboard');
  });
  host.querySelector('#yb-view-mytrips')?.addEventListener('click', () => {
    closeModal();
    bookingState.activeTab = 'my-trips';
    render();
  });
}

function renderTripCard(bk) {
  const fl = bk.flights[0];
  const bType = normalizeBookingType(bk);
  const isFlight = bType === 'flight';
  const status = getBookingDisplayStatus(bk);
  const checkInAllowed = isFlight && isCheckInOpen(bk);
  const isExpanded = bookingState.expandedTripId === bk.id;
  const changeFee = getTierChangeFee(bk.tierId);
  const typeLabels = { flight: 'Flight', train: 'Train', bus: 'Bus', hotel: 'Hotel', cab: 'Cab', expert: 'Local Expert' };
  const statusColors = {
    Confirmed: 'background:var(--color-brand-teal-light); color:var(--color-brand-teal);',
    'Check-in open': 'background:var(--color-brand-saffron); color:var(--color-brand-ink);',
    'Checked-in': 'background:var(--color-state-success-bg); color:var(--color-state-success);',
    Completed: 'background:var(--color-surface-muted); color:var(--color-text-secondary);',
    Cancelled: 'background:var(--color-state-error-bg); color:var(--color-state-error);',
  };

  return `
    <article class="yb-breakdown-box" data-trip-card="${escapeHtml(bk.id)}">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px;">
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-family:var(--font-display); font-size:1.125rem;">${escapeHtml(fl.from)} → ${escapeHtml(fl.to)}</strong>
            <span class="yb-chip" style="background:var(--color-brand-saffron); color:var(--color-brand-ink);">${escapeHtml(typeLabels[bType] || 'Booking')}</span>
            <span class="yb-chip" style="${statusColors[status] || ''}">${escapeHtml(status)}</span>
            <span class="yb-chip">${isFlight || bType === 'train' ? 'PNR' : 'Ref'}: ${escapeHtml(bk.pnr)}</span>
          </div>
          <div class="yb-airport-sub" style="margin-top:4px;">
            ${bType === 'expert'
              ? `${escapeHtml(bk.expertName)} · ${escapeHtml(fl.date)} to ${escapeHtml(fl.endDate || fl.date)} · Contact: <strong>${escapeHtml(bk.expertContact || '')}</strong>`
              : `${escapeHtml(fl.airlineName)} · ${escapeHtml(fl.flightNumber)} · ${escapeHtml(fl.date)} · ${escapeHtml(fl.depTime)} ${BOOKING_CONFIG.timezoneLabel} · ${escapeHtml(bk.tierName)}`}
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-family:var(--font-display); font-weight:700; font-size:1.125rem;">${formatCurrency(bk.breakdown?.total || 0)}</div>
          <div class="yb-airport-sub">${escapeHtml(bk.paymentSummary || '')}</div>
        </div>
      </div>

      ${bk.status === 'Cancelled' && bk.refundSummary ? `
        <div class="yb-error-banner" style="background:var(--color-surface-muted); color:var(--color-text-primary); margin-top:4px;">
          Refunded ${formatCurrency(bk.refundSummary.refundAmount)} (${escapeHtml(bk.refundSummary.ruleLabel)}) to ${bk.refundSummary.destination === 'wallet' ? 'YatraSathi Wallet' : 'Original Method'}.
        </div>
      ` : ''}

      <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:6px;">
        ${bType === 'expert' ? `
          <button type="button" class="btn btn-secondary" data-jump-booking-mode="experts" data-jump-booking-tab="requests">Manage in My Requests →</button>
          ${bk.status !== 'Cancelled' && status !== 'Completed' ? `<button type="button" class="btn btn-secondary" style="color:var(--color-state-error); border-color:var(--color-state-error);" data-trip-cancel="${escapeHtml(bk.id)}">Cancel Trip</button>` : ''}
        ` : isFlight ? `
          <button type="button" class="btn btn-secondary" data-trip-toggle="${escapeHtml(bk.id)}">${isExpanded ? 'Hide Boarding Pass' : 'View Boarding Pass'}</button>
          ${bk.status !== 'Cancelled' && status !== 'Completed' ? `
            <button type="button" class="btn btn-primary" data-trip-checkin="${escapeHtml(bk.id)}" ${checkInAllowed ? '' : 'disabled'} title="${checkInAllowed ? 'Complete web check-in' : 'Web check-in opens 48h before departure'}">
              ${status === 'Checked-in' ? 'Checked-in ✓' : 'Web Check-in'}
            </button>
            <button type="button" class="btn btn-secondary" data-trip-seats="${escapeHtml(bk.id)}">Change Seats</button>
            <button type="button" class="btn btn-secondary" data-trip-bag="${escapeHtml(bk.id)}">Add Baggage</button>
            <button type="button" class="btn btn-secondary" data-trip-date="${escapeHtml(bk.id)}">Change Date (${changeFee === 0 ? 'Free' : formatCurrency(changeFee)})</button>
            <button type="button" class="btn btn-secondary" style="color:var(--color-state-error); border-color:var(--color-state-error);" data-trip-cancel="${escapeHtml(bk.id)}">Cancel Trip</button>
          ` : ''}
        ` : `
          ${bk.status !== 'Cancelled' && status !== 'Completed' ? `<button type="button" class="btn btn-secondary" style="color:var(--color-state-error); border-color:var(--color-state-error);" data-trip-cancel="${escapeHtml(bk.id)}">Cancel Booking</button>` : ''}
        `}
      </div>

      ${isExpanded ? `
        <div style="display:flex; flex-direction:column; gap:10px; margin-top:10px;">
          ${(bk.passengers || []).map((p, pIdx) => `
            <div class="yb-boarding-pass">
              <div class="yb-bp-top">
                <strong>${escapeHtml(fl.airlineName)} · ${escapeHtml(fl.flightNumber)}</strong>
                <span>PNR ${escapeHtml(bk.pnr)} · ${escapeHtml(status)}</span>
              </div>
              <div class="yb-bp-body">
                <div>
                  <div style="font-family:var(--font-display); font-size:1.125rem; font-weight:700;">${escapeHtml(fl.from)} → ${escapeHtml(fl.to)}</div>
                  <div class="yb-airport-sub">${escapeHtml(p.fullName)} · ${escapeHtml(bk.cabin)}</div>
                  <div class="yb-bp-meta">
                    <div><div class="yb-airport-sub">DATE</div><strong>${escapeHtml(fl.date)}</strong></div>
                    <div><div class="yb-airport-sub">DEP (IST)</div><strong>${escapeHtml(fl.depTime)}</strong></div>
                    <div><div class="yb-airport-sub">SEAT</div><strong>${escapeHtml(bk.seatsByLeg?.[0]?.[pIdx] || 'Auto')}</strong></div>
                    <div><div class="yb-airport-sub">BAGGAGE</div><strong>${escapeHtml(bk.extraBaggageLabel || 'Included')}</strong></div>
                  </div>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </article>
  `;
}

function renderMyTripsTab() {
  const all = getBookings(bookingState.myTripsTypeFilter);
  const upcoming = all.filter(b => {
    const st = getBookingDisplayStatus(b);
    return st === 'Confirmed' || st === 'Check-in open' || st === 'Checked-in';
  });
  const past = all.filter(b => {
    const st = getBookingDisplayStatus(b);
    return st === 'Completed' || st === 'Cancelled';
  });

  return `
    <div style="display:flex; flex-direction:column; gap:16px;">
      ${renderTypeFilterBar('mytrips', bookingState.myTripsTypeFilter)}
      ${!all.length ? `
        <div class="yb-empty-state">
          <h3 style="margin:0; font-family:var(--font-display);">No bookings match this filter</h3>
          <p style="margin:0; color:var(--color-text-secondary);">Book a flight or partner with a Local Expert to see your trips here.</p>
          <button type="button" class="btn btn-primary" data-top-tab="search">Search Flights →</button>
        </div>
      ` : `
        <h2 class="yb-results-count">Upcoming (${upcoming.length})</h2>
        ${upcoming.length ? upcoming.map(renderTripCard).join('') : `<p class="yb-airport-sub">No upcoming trips.</p>`}
        ${past.length ? `
          <h2 class="yb-results-count" style="margin-top:8px;">Past &amp; Cancelled (${past.length})</h2>
          ${past.map(renderTripCard).join('')}
        ` : ''}
      `}
    </div>
  `;
}

function renderAlertsTab() {
  const airports = getAirports();
  const alerts = getPriceAlerts(bookingState.alertsTypeFilter);
  const today = getTodayISTDateString(0);
  const defStart = getTodayISTDateString(2);
  const defEnd = getTodayISTDateString(9);

  return `
    <div style="display:flex; flex-direction:column; gap:16px;">
      <div class="yb-breakdown-box">
        <h2 class="yb-results-count">Create Price Alert</h2>
        <div class="yb-form-grid" style="margin-top:8px;">
          <div class="yb-field">
            <label for="yb-alert-from">From</label>
            <select id="yb-alert-from" class="yb-select">
              ${airports.map(a => `<option value="${a.code}" ${a.code === 'DEL' ? 'selected' : ''}>${escapeHtml(a.city)} (${a.code})</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label for="yb-alert-to">To</label>
            <select id="yb-alert-to" class="yb-select">
              ${airports.map(a => `<option value="${a.code}" ${a.code === 'BOM' ? 'selected' : ''}>${escapeHtml(a.city)} (${a.code})</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label for="yb-alert-start">Start Date</label>
            <input id="yb-alert-start" class="yb-input" type="date" min="${today}" value="${defStart}" />
          </div>
          <div class="yb-field">
            <label for="yb-alert-end">End Date</label>
            <input id="yb-alert-end" class="yb-input" type="date" min="${today}" value="${defEnd}" />
          </div>
          <div class="yb-field">
            <label for="yb-alert-target">Target Price (INR)</label>
            <input id="yb-alert-target" class="yb-input" type="number" min="1000" step="100" value="5500" />
          </div>
          <div style="display:flex; align-items:flex-end;">
            <button type="button" class="btn btn-primary" id="yb-create-alert-btn" style="min-height:44px; width:100%;">+ Create Alert</button>
          </div>
        </div>
        ${bookingState.alertFormError ? `<div class="yb-error-banner" role="alert">${escapeHtml(bookingState.alertFormError)}</div>` : ''}
      </div>

      ${renderTypeFilterBar('alerts', bookingState.alertsTypeFilter)}
      <h2 class="yb-results-count">Your Price Alerts (${alerts.length})</h2>
      ${alerts.length ? alerts.map(a => `
        <article class="yb-breakdown-box">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <span class="yb-chip">${escapeHtml((a.type || 'flight').toUpperCase())}</span>
                <strong style="font-family:var(--font-display); font-size:1.05rem;">${escapeHtml(a.from)} → ${escapeHtml(a.to)}</strong>
                ${a.priceDropped && !a.paused ? `<span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">Price Drop!</span>` : ''}
                ${a.paused ? `<span class="yb-chip">Paused</span>` : ''}
              </div>
              <div class="yb-airport-sub">
                ${escapeHtml(a.startDate)} to ${escapeHtml(a.endDate)} · Target: <strong>${formatCurrency(a.targetPriceINR)}</strong> · Current lowest: <strong>${a.currentLowestINR ? formatCurrency(a.currentLowestINR) : 'N/A'}</strong>
              </div>
            </div>
            <div style="display:flex; gap:8px;">
              <button type="button" class="btn btn-secondary" data-alert-toggle="${escapeHtml(a.id)}">${a.paused ? 'Resume' : 'Pause'}</button>
              <button type="button" class="btn btn-secondary" style="color:var(--color-state-error);" data-alert-delete="${escapeHtml(a.id)}">Delete</button>
            </div>
          </div>
        </article>
      `).join('') : `
        <div class="yb-empty-state">
          <p style="margin:0; color:var(--color-text-secondary);">No price alerts match this filter.</p>
        </div>
      `}
    </div>
  `;
}

function renderWalletTab() {
  const wallet = getWallet(bookingState.walletTypeFilter);
  return `
    <div style="display:flex; flex-direction:column; gap:16px;">
      <div class="yb-breakdown-box" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap;">
        <div>
          <span class="yb-airport-sub" style="font-weight:700; text-transform:uppercase;">Available Wallet Balance</span>
          <div style="font-family:var(--font-display); font-size:2rem; font-weight:700; color:var(--color-brand-teal);">${formatCurrency(wallet.balanceINR)}</div>
        </div>
        <button type="button" class="btn btn-primary" id="yb-open-topup">+ Top Up Wallet</button>
      </div>

      ${renderTypeFilterBar('wallet', bookingState.walletTypeFilter)}
      <h2 class="yb-results-count">Transactions (${wallet.transactions.length})</h2>
      <div style="display:flex; flex-direction:column; gap:8px;">
        ${wallet.transactions.length ? wallet.transactions.map(tx => `
          <div class="yb-breakdown-box" style="flex-direction:row; justify-content:space-between; align-items:center;">
            <div>
              <div style="display:flex; align-items:center; gap:8px;">
                <span class="yb-chip">${escapeHtml((tx.category || 'wallet').toUpperCase())}</span>
                <strong>${escapeHtml(tx.label)}</strong>
              </div>
              <div class="yb-airport-sub">${escapeHtml(tx.date)} · ${escapeHtml(tx.id)}</div>
            </div>
            <strong style="font-family:var(--font-display); color:${tx.type === 'credit' ? 'var(--color-state-success)' : 'var(--color-state-error)'};">
              ${tx.type === 'credit' ? '+' : '−'}${formatCurrency(tx.amount)}
            </strong>
          </div>
        `).join('') : `<p class="yb-airport-sub">No wallet transactions for this category yet.</p>`}
      </div>
    </div>
  `;
}

function renderSubDialog() {
  let host = document.getElementById('yb-subdialog-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yb-subdialog-host';
    document.body.appendChild(host);
  }
  const d = bookingState.subDialog;
  if (!d) {
    host.innerHTML = '';
    return;
  }

  let title = '';
  let content = '';
  let confirmLabel = 'Confirm';

  if (d.type === 'cancel') {
    const bk = getBookings().find(b => b.id === d.bookingId);
    if (!bk) { bookingState.subDialog = null; host.innerHTML = ''; return; }
    const summary = calculateRefundSummary(bk);
    title = `Cancel Booking ${bk.pnr}`;
    confirmLabel = `Confirm Cancellation`;
    content = `
      <div class="yb-breakdown-box">
        <div class="yb-breakdown-row"><span>Fare Tier</span><strong>${escapeHtml(bk.tierName)}</strong></div>
        <div class="yb-breakdown-row"><span>Amount Paid</span><span>${formatCurrency(summary.paid)}</span></div>
        <div class="yb-breakdown-row"><span>Cancellation Fee</span><span style="color:var(--color-state-error);">−${formatCurrency(summary.cancellationFee)}</span></div>
        <div class="yb-breakdown-row total"><span>Refundable Amount</span><span style="color:var(--color-state-success);">${formatCurrency(summary.refundAmount)}</span></div>
        <div class="yb-airport-sub">${escapeHtml(summary.ruleLabel)}</div>
      </div>
      <div style="display:flex; flex-direction:column; gap:6px;">
        <strong>Refund Destination</strong>
        <label class="yb-check-row"><span><input type="radio" name="yb-refund-dest" value="wallet" checked /> Instant credit to YatraSathi Wallet</span></label>
        <label class="yb-check-row"><span><input type="radio" name="yb-refund-dest" value="original" /> Original payment method (3–5 working days)</span></label>
      </div>
    `;
  } else if (d.type === 'topup') {
    title = 'Top Up YatraSathi Wallet';
    confirmLabel = 'Add Money';
    content = `
      <div class="yb-pill-group">
        ${[500, 1000, 2500, 5000].map(amt => `<button type="button" class="yb-pill-btn" data-topup-preset="${amt}">${formatCurrency(amt)}</button>`).join('')}
      </div>
      <div class="yb-field">
        <label for="yb-topup-amount">Custom Amount (INR)</label>
        <input id="yb-topup-amount" class="yb-input" type="number" min="100" step="100" value="${d.amount || 1000}" />
      </div>
    `;
  } else if (d.type === 'baggage') {
    title = 'Add Extra Baggage';
    confirmLabel = 'Save Baggage';
    content = `
      <div class="yb-field">
        <label for="yb-manage-bag">Select Extra Check-in Allowance</label>
        <select id="yb-manage-bag" class="yb-select">
          ${BOOKING_CONFIG.extras.baggage.filter(b => b.price > 0).map(b => `<option value="${b.id}">${escapeHtml(b.label)} (+${formatCurrency(b.price)} / pax)</option>`).join('')}
        </select>
      </div>
    `;
  } else if (d.type === 'date') {
    const bk = getBookings().find(b => b.id === d.bookingId);
    const fee = getTierChangeFee(bk?.tierId);
    title = `Change Travel Date`;
    confirmLabel = `Update Date (${fee === 0 ? 'Free' : formatCurrency(fee)})`;
    content = `
      <p class="yb-airport-sub" style="margin:0;">Fare rule change fee for <strong>${escapeHtml(bk?.tierName || 'Standard')}</strong>: ${fee === 0 ? 'Zero change fee' : formatCurrency(fee)}.</p>
      <div class="yb-field">
        <label for="yb-manage-date">New Departure Date</label>
        <input id="yb-manage-date" class="yb-input" type="date" min="${getTodayISTDateString(0)}" value="${escapeHtml(bk?.flights?.[0]?.date || getTodayISTDateString(3))}" />
      </div>
    `;
  } else if (d.type === 'seats') {
    const bk = getBookings().find(b => b.id === d.bookingId);
    const fl = bk?.flights?.[0];
    const seats = generateSeatMap(fl?.id, bk?.tierId);
    title = `Change Seat (${fl?.flightNumber || ''})`;
    confirmLabel = 'Save Seat';
    content = `
      <div class="yb-field">
        <label for="yb-manage-seat">Select Seat for Traveller 1</label>
        <select id="yb-manage-seat" class="yb-select">
          ${seats.filter(s => !s.occupied).slice(0, 24).map(s => `<option value="${s.code}">${s.code} (${s.type})</option>`).join('')}
        </select>
      </div>
    `;
  }

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="yb-modal" style="width:min(480px, 100%); max-height:85vh;">
        <div class="yb-modal-header">
          <strong style="font-family:var(--font-display);">${escapeHtml(title)}</strong>
          <button type="button" class="btn btn-secondary" id="yb-subdialog-close" style="min-height:34px; padding:4px 10px;">Close</button>
        </div>
        <div class="yb-modal-body">${content}</div>
        <div class="yb-modal-footer">
          <button type="button" class="btn btn-secondary" id="yb-subdialog-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" id="yb-subdialog-confirm">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    </div>
  `;

  host.querySelector('#yb-subdialog-close')?.addEventListener('click', () => { bookingState.subDialog = null; renderSubDialog(); });
  host.querySelector('#yb-subdialog-cancel')?.addEventListener('click', () => { bookingState.subDialog = null; renderSubDialog(); });
  host.querySelectorAll('[data-topup-preset]').forEach(b => {
    b.addEventListener('click', () => {
      const inp = host.querySelector('#yb-topup-amount');
      if (inp) inp.value = b.getAttribute('data-topup-preset');
    });
  });
  host.querySelector('#yb-subdialog-confirm')?.addEventListener('click', () => {
    if (d.type === 'cancel') {
      const dest = host.querySelector('input[name="yb-refund-dest"]:checked')?.value || 'wallet';
      const res = cancelBooking(d.bookingId, dest);
      if (res) showToast(`Cancelled ${res.pnr}. Refund: ${formatCurrency(res.refundSummary.refundAmount)}`);
      renderNextFlightCard();
    } else if (d.type === 'topup') {
      const amt = Number(host.querySelector('#yb-topup-amount')?.value || 0);
      if (amt >= 100) {
        topUpWallet(amt, 'Wallet Top-up');
        showToast(`Added ${formatCurrency(amt)} to Wallet`);
      }
    } else if (d.type === 'baggage') {
      const bagId = host.querySelector('#yb-manage-bag')?.value;
      addBookingBaggage(d.bookingId, bagId);
      showToast('Extra baggage added');
    } else if (d.type === 'date') {
      const newDate = host.querySelector('#yb-manage-date')?.value;
      if (newDate) {
        changeBookingDate(d.bookingId, newDate);
        showToast(`Travel date updated to ${newDate}`);
        renderNextFlightCard();
      }
    } else if (d.type === 'seats') {
      const seat = host.querySelector('#yb-manage-seat')?.value;
      if (seat) {
        updateBookingSeats(d.bookingId, 0, [seat]);
        showToast(`Seat updated to ${seat}`);
      }
    }
    bookingState.subDialog = null;
    renderSubDialog();
    render();
  });
}

const SELF_TABS = new Set(['flights', 'hotels', 'trains', 'buses', 'cabs', 'my-trips', 'alerts', 'wallet']);
const EXPERTS_TABS = new Set(['find', 'requests', 'quotes', 'become']);

function syncBookingHash() {
  try {
    const sub = bookingState.bookingMode === 'experts' ? bookingState.expertsTab : bookingState.activeTab;
    const nextHash = `#bookings/${bookingState.bookingMode}/${sub}`;
    if (window.location.hash !== nextHash) {
      history.replaceState(null, '', nextHash);
    }
  } catch (_) {}
}

function restoreBookingHash() {
  try {
    const h = (window.location.hash || '').replace('#', '').trim();
    if (!h.startsWith('bookings/')) return;
    const [, mode, sub] = h.split('/');
    if (mode === 'self') {
      bookingState.bookingMode = 'self';
      if (sub === 'search') bookingState.activeTab = 'flights';
      else if (SELF_TABS.has(sub)) bookingState.activeTab = sub;
    } else if (mode === 'experts') {
      bookingState.bookingMode = 'experts';
      if (EXPERTS_TABS.has(sub)) bookingState.expertsTab = sub;
    }
  } catch (_) {}
}

function renderComingSoonCard(title, description, ctaLabel = 'Explore Flights', ctaMode = 'self', ctaTab = 'flights') {
  return `
    <div class="yb-coming-soon-card">
      <span class="yb-chip" style="background:var(--color-brand-saffron); color:var(--color-brand-ink);">Coming Soon</span>
      <h2 style="margin:0; font-family:var(--font-display); font-size:1.5rem;">${escapeHtml(title)}</h2>
      <p style="margin:0; max-width:520px; color:var(--color-text-secondary);">${escapeHtml(description)}</p>
      <button type="button" class="btn btn-primary" data-jump-booking-mode="${ctaMode}" data-jump-booking-tab="${ctaTab}">${escapeHtml(ctaLabel)}</button>
    </div>
  `;
}

function positionSlidingIndicator(container, indicator, activeBtn, prevRectKey) {
  if (!container || !indicator || !activeBtn) return;
  const targetLeft = activeBtn.offsetLeft;
  const targetTop = activeBtn.offsetTop;
  const targetWidth = activeBtn.offsetWidth;
  const targetHeight = activeBtn.offsetHeight;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prev = bookingState[prevRectKey];

  if (prev && !reduced) {
    indicator.style.transition = 'none';
    indicator.style.width = `${prev.w}px`;
    indicator.style.height = `${prev.h}px`;
    indicator.style.transform = `translate3d(${prev.l}px, ${prev.t}px, 0)`;
    // Force reflow before transitioning to new position
    void indicator.offsetWidth;
    indicator.style.transition = '';
  }
  indicator.style.width = `${targetWidth}px`;
  indicator.style.height = `${targetHeight}px`;
  indicator.style.transform = `translate3d(${targetLeft}px, ${targetTop}px, 0)`;
  bookingState[prevRectKey] = { l: targetLeft, t: targetTop, w: targetWidth, h: targetHeight };
}

function render() {
  if (!bookingState.rootEl) return;
  syncBookingHash();
  const bookingsCount = getBookings().length;
  const alerts = getPriceAlerts();
  const droppedCount = alerts.filter(a => a.priceDropped && !a.paused).length;
  const wallet = getWallet();

  const curPanelKey = `${bookingState.bookingMode}:${bookingState.bookingMode === 'experts' ? bookingState.expertsTab : bookingState.activeTab}`;
  const panelChanged = bookingState._lastPanelKey && bookingState._lastPanelKey !== curPanelKey;
  bookingState._lastPanelKey = curPanelKey;

  let subTabsHtml = '';
  let tabBody = '';

  if (bookingState.bookingMode === 'self') {
    const selfItems = [
      { id: 'flights', label: 'Flights' },
      { id: 'hotels', label: 'Hotels' },
      { id: 'trains', label: 'Trains' },
      { id: 'buses', label: 'Buses' },
      { id: 'cabs', label: 'Cabs' },
      { id: 'my-trips', label: `My Trips <span class="yb-top-tab-badge">${bookingsCount}</span>` },
      { id: 'alerts', label: `Price Alerts <span class="yb-top-tab-badge">${droppedCount || alerts.length}</span>` },
      { id: 'wallet', label: `Wallet · ${formatCurrency(wallet.balanceINR)}` },
    ];
    subTabsHtml = `
      <div class="yb-top-tabs" role="tablist" aria-label="Book Yourself sub-tabs">
        <span class="yb-top-tabs-indicator" aria-hidden="true"></span>
        ${selfItems.map(it => {
          const isAct = bookingState.activeTab === it.id;
          return `<button type="button" role="tab" aria-selected="${isAct ? 'true' : 'false'}" aria-controls="yb-panel-body" tabindex="${isAct ? '0' : '-1'}" class="yb-top-tab ${isAct ? 'active' : ''}" data-self-tab="${it.id}">${it.label}</button>`;
        }).join('')}
      </div>
    `;

    const verticalBanners = {
      flights: `<strong>Official Airline / IATA-NDC Readiness:</strong> Prototype Transition (₹0 deducted). Live ticketing activates upon official airline / aggregator agreement (e.g. IndiGo, TBO, Amadeus).`,
      trains: `<strong>IRCTC Compliance (Stage 1):</strong> Route &amp; fare estimates with PNR/ticket sync into My Trips. <a href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener" style="font-weight:700; text-decoration:underline;">Open Official IRCTC Booking →</a>`,
      hotels: `<strong>Direct Hotel Onboarding:</strong> Partner hotels are verified via Trade/Tourism License, Fire NOC, GSTIN, Owner ID &amp; Property Payout UPI ID.`,
      buses: `<strong>Bus &amp; Tempo Operators:</strong> Verified via Stage/Contract Carriage Permit, Vehicle RC, Insurance &amp; Driver Commercial DL.`,
      cabs: `<strong>Verified Cab Agencies &amp; Per-Driver KYC:</strong> Agencies onboard via Agency License + UPI ID, and every driver is verified for Commercial DL, Vehicle RC, Permit &amp; Insurance.`,
    };
    const vBanner = verticalBanners[bookingState.activeTab]
      ? `<div class="yb-airport-sub" style="background:var(--color-surface-card); border:1px solid var(--color-border-subtle); border-radius:var(--radius-md); padding:10px 14px; margin-bottom:12px;">${verticalBanners[bookingState.activeTab]}</div>`
      : '';

    if (bookingState.activeTab === 'flights') tabBody = vBanner + renderSearchTab();
    else if (bookingState.activeTab === 'my-trips') tabBody = renderMyTripsTab();
    else if (bookingState.activeTab === 'alerts') tabBody = renderAlertsTab();
    else if (bookingState.activeTab === 'wallet') tabBody = renderWalletTab();
    else tabBody = vBanner + `<div id="yb-vertical-mount"><div class="yb-skeleton-card"></div></div>`;
  } else {
    const expItems = [
      { id: 'find', label: 'Find Experts' },
      { id: 'requests', label: 'My Requests' },
      { id: 'quotes', label: 'Quotes' },
      { id: 'become', label: 'Become an Expert' },
    ];
    subTabsHtml = `
      <div class="yb-top-tabs" role="tablist" aria-label="Local Experts sub-tabs">
        <span class="yb-top-tabs-indicator" aria-hidden="true"></span>
        ${expItems.map(it => {
          const isAct = bookingState.expertsTab === it.id;
          return `<button type="button" role="tab" aria-selected="${isAct ? 'true' : 'false'}" aria-controls="yb-panel-body" tabindex="${isAct ? '0' : '-1'}" class="yb-top-tab ${isAct ? 'active' : ''}" data-experts-tab="${it.id}">${it.label}</button>`;
        }).join('')}
      </div>
    `;

    if (bookingState.expertsTab === 'find') tabBody = `<div id="yb-experts-mount"><div class="yb-skeleton-card"></div></div>`;
    else if (bookingState.expertsTab === 'requests') tabBody = `<div id="yb-experts-mount"><div class="yb-skeleton-card"></div></div>`;
    else if (bookingState.expertsTab === 'quotes') tabBody = `<div id="yb-experts-mount"><div class="yb-skeleton-card"></div></div>`;
    else tabBody = `<div id="yb-experts-mount"><div class="yb-skeleton-card"></div></div>`;
  }

  const prevHeight = bookingState.rootEl.querySelector('#yb-panel-body')?.offsetHeight || 0;

  bookingState.rootEl.innerHTML = `
    <div class="yb-wrap">
      <div class="yb-header-row">
        <div>
          <span class="section-label">India-First Travel Bookings</span>
          <h1 id="heading-bookings" class="yb-title">Bookings</h1>
          <p class="yb-subtitle">Book flights yourself with transparent INR fares, or partner with verified local experts.</p>
        </div>
        <div class="yb-mode-switch" role="tablist" aria-label="Booking mode">
          <span class="yb-mode-indicator" aria-hidden="true"></span>
          <button type="button" role="tab" aria-selected="${bookingState.bookingMode === 'self' ? 'true' : 'false'}" aria-controls="yb-panel-body" tabindex="${bookingState.bookingMode === 'self' ? '0' : '-1'}" class="yb-mode-btn ${bookingState.bookingMode === 'self' ? 'active' : ''}" data-booking-mode="self">Book Yourself</button>
          <button type="button" role="tab" aria-selected="${bookingState.bookingMode === 'experts' ? 'true' : 'false'}" aria-controls="yb-panel-body" tabindex="${bookingState.bookingMode === 'experts' ? '0' : '-1'}" class="yb-mode-btn ${bookingState.bookingMode === 'experts' ? 'active' : ''}" data-booking-mode="experts">Book via Local Experts</button>
        </div>
      </div>

      ${subTabsHtml}
      <div id="yb-panel-body" class="yb-panel-body${panelChanged ? ' yb-panel-enter' : ''}" role="tabpanel" style="${panelChanged && prevHeight ? `min-height:${prevHeight}px;` : ''}">
        ${tabBody}
      </div>
    </div>
  `;

  if (panelChanged && prevHeight) {
    requestAnimationFrame(() => {
      const pb = bookingState.rootEl?.querySelector('#yb-panel-body');
      if (pb) pb.style.minHeight = '';
    });
  }

  positionSlidingIndicator(
    bookingState.rootEl.querySelector('.yb-mode-switch'),
    bookingState.rootEl.querySelector('.yb-mode-indicator'),
    bookingState.rootEl.querySelector('.yb-mode-btn.active'),
    '_prevModeRect'
  );
  positionSlidingIndicator(
    bookingState.rootEl.querySelector('.yb-top-tabs'),
    bookingState.rootEl.querySelector('.yb-top-tabs-indicator'),
    bookingState.rootEl.querySelector('.yb-top-tab.active'),
    '_prevSubRect'
  );

  const repositionIndicators = () => {
    if (!bookingState.rootEl) return;
    bookingState._prevModeRect = null;
    bookingState._prevSubRect = null;
    positionSlidingIndicator(
      bookingState.rootEl.querySelector('.yb-mode-switch'),
      bookingState.rootEl.querySelector('.yb-mode-indicator'),
      bookingState.rootEl.querySelector('.yb-mode-btn.active'),
      '_prevModeRect'
    );
    positionSlidingIndicator(
      bookingState.rootEl.querySelector('.yb-top-tabs'),
      bookingState.rootEl.querySelector('.yb-top-tabs-indicator'),
      bookingState.rootEl.querySelector('.yb-top-tab.active'),
      '_prevSubRect'
    );
  };

  if (typeof ResizeObserver !== 'undefined') {
    if (bookingState._ro) bookingState._ro.disconnect();
    bookingState._ro = new ResizeObserver(() => repositionIndicators());
    const ms = bookingState.rootEl.querySelector('.yb-mode-switch');
    const st = bookingState.rootEl.querySelector('.yb-top-tabs');
    if (ms) bookingState._ro.observe(ms);
    if (st) bookingState._ro.observe(st);
  }

  if (!bookingState._resizeBound) {
    bookingState._resizeBound = true;
    window.addEventListener('resize', repositionIndicators);
  }

  if (bookingState._restoreFocusSelector) {
    const sel = bookingState._restoreFocusSelector;
    bookingState._restoreFocusSelector = null;
    bookingState.rootEl.querySelector(sel)?.focus();
  }

  bindPageEvents();
  if (bookingState.bookingMode === 'experts') {
    mountLocalExpertsSubTab();
  } else if (['trains', 'buses', 'hotels', 'cabs'].includes(bookingState.activeTab)) {
    mountVerticalSubTab(bookingState.activeTab);
  }
}

function mountVerticalSubTab(tabName) {
  const mount = document.getElementById('yb-vertical-mount');
  if (!mount) return;
  const map = {
    trains: { path: 'booking/trains/trains.js', render: 'renderTrainsSection', bind: 'bindTrainsEvents' },
    buses: { path: 'booking/buses/buses.js', render: 'renderBusesSection', bind: 'bindBusesEvents' },
    hotels: { path: 'booking/hotels/hotels.js', render: 'renderHotelsSection', bind: 'bindHotelsEvents' },
    cabs: { path: 'booking/cabs/cabs.js', render: 'renderCabsSection', bind: 'bindCabsEvents' },
  };
  const cfg = map[tabName];
  if (!cfg) return;
  import(new URL(cfg.path, window.location.href).href)
    .then(mod => {
      mount.innerHTML = mod[cfg.render]({
        onChanged: () => render(),
        onJumpTaxiExperts: () => {
          bookingState.bookingMode = 'experts';
          bookingState.expertsTab = 'find';
          bookingState._presetExpertCategory = 'Local Taxi Operators';
          render();
        },
      });
      mod[cfg.bind](mount);
      renderNextFlightCard();
    })
    .catch(err => {
      console.error(`Failed to load ${tabName}:`, err);
      mount.innerHTML = `
        <div class="error-alert-box" role="alert">
          <strong>Unable to load ${escapeHtml(tabName)}</strong>
          <p style="margin:6px 0 12px;">${escapeHtml(err?.message || 'Module load error')}</p>
          <button type="button" class="btn btn-primary" id="yb-vert-retry">Retry</button>
        </div>
      `;
      document.getElementById('yb-vert-retry')?.addEventListener('click', () => mountVerticalSubTab(tabName));
    });
}

function mountLocalExpertsSubTab() {
  const mount = document.getElementById('yb-experts-mount');
  if (!mount) return;
  if (!document.getElementById('yatra-experts-css')) {
    const link = document.createElement('link');
    link.id = 'yatra-experts-css';
    link.rel = 'stylesheet';
    link.href = new URL('booking/experts/experts.css', window.location.href).href;
    document.head.appendChild(link);
  }
  const expertsJsUrl = new URL('booking/experts/experts.js', window.location.href).href;
  import(expertsJsUrl)
    .then(mod => {
      if (bookingState._presetExpertCategory && typeof mod.setExpertsCategory === 'function') {
        mod.setExpertsCategory(bookingState._presetExpertCategory);
        bookingState._presetExpertCategory = null;
      }
      const html = mod.renderExpertsSection(bookingState.expertsTab, {
        onChanged: () => render(),
        showToast,
        onNavigateExpertsTab: tab => {
          bookingState.expertsTab = tab;
          render();
        },
      });
      mount.innerHTML = html;
      mod.bindExpertsEvents(mount);
      renderNextFlightCard();
    })
    .catch(err => {
      console.error('Failed to load Local Experts module:', err);
      mount.innerHTML = `
        <div class="error-alert-box" role="alert">
          <strong>Unable to load Local Experts</strong>
          <p style="margin:6px 0 12px;">${escapeHtml(err?.message || 'Module load error')}</p>
          <button type="button" class="btn btn-primary" id="ye-retry-load">Retry</button>
        </div>
      `;
      document.getElementById('ye-retry-load')?.addEventListener('click', mountLocalExpertsSubTab);
    });
}

function bindPageEvents() {
  const root = bookingState.rootEl;
  if (!root) return;

  root.querySelectorAll('[data-type-filter-scope]').forEach(btn => {
    btn.addEventListener('click', () => {
      const scope = btn.getAttribute('data-type-filter-scope');
      const val = btn.getAttribute('data-type-filter-val');
      if (scope === 'mytrips') bookingState.myTripsTypeFilter = val;
      else if (scope === 'alerts') bookingState.alertsTypeFilter = val;
      else if (scope === 'wallet') bookingState.walletTypeFilter = val;
      render();
    });
  });

  const bindTablistKeyboard = (tablistEl, tabSelector, getFocusSel) => {
    if (!tablistEl) return;
    tablistEl.addEventListener('keydown', e => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
      const tabs = Array.from(tablistEl.querySelectorAll(tabSelector));
      if (!tabs.length) return;
      e.preventDefault();
      const cur = tabs.indexOf(document.activeElement);
      let nextIdx = cur >= 0 ? cur : 0;
      if (e.key === 'ArrowRight') nextIdx = (cur + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (cur - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      const target = tabs[nextIdx];
      if (target) {
        bookingState._restoreFocusSelector = getFocusSel(target);
        target.click();
      }
    });
  };

  bindTablistKeyboard(root.querySelector('.yb-mode-switch'), '[data-booking-mode]', el => `[data-booking-mode="${el.getAttribute('data-booking-mode')}"]`);
  bindTablistKeyboard(root.querySelector('.yb-top-tabs'), '[role="tab"]', el => {
    const s = el.getAttribute('data-self-tab');
    const ex = el.getAttribute('data-experts-tab');
    return s ? `[data-self-tab="${s}"]` : `[data-experts-tab="${ex}"]`;
  });

  root.querySelectorAll('[data-booking-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.bookingMode = btn.getAttribute('data-booking-mode');
      render();
    });
  });

  root.querySelectorAll('[data-self-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.bookingMode = 'self';
      bookingState.activeTab = btn.getAttribute('data-self-tab');
      render();
    });
  });

  root.querySelectorAll('[data-experts-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.bookingMode = 'experts';
      bookingState.expertsTab = btn.getAttribute('data-experts-tab');
      render();
    });
  });

  root.querySelectorAll('[data-jump-booking-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = btn.getAttribute('data-jump-booking-mode');
      const t = btn.getAttribute('data-jump-booking-tab');
      bookingState.bookingMode = m || 'self';
      if (bookingState.bookingMode === 'experts') bookingState.expertsTab = t || 'find';
      else bookingState.activeTab = t || 'flights';
      render();
    });
  });

  root.querySelectorAll('[data-top-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-top-tab');
      bookingState.bookingMode = 'self';
      bookingState.activeTab = target === 'search' ? 'flights' : target;
      render();
    });
  });

  root.querySelectorAll('[data-trip-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.tripType = btn.getAttribute('data-trip-type');
      if (bookingState.tripType === 'multi-city' && bookingState.legs.length < 2) {
        bookingState.legs.push({ from: bookingState.legs[0].to || '', fromText: bookingState.legs[0].toText || '', to: '', toText: '', date: '' });
      }
      bookingState.selectedFlights = {};
      bookingState.activeLegIndex = 0;
      markGateStale(bookingState.flightGate);
      render();
    });
  });

  // Autocomplete inputs
  root.querySelectorAll('.yb-ac-input').forEach(input => {
    const legIdx = Number(input.getAttribute('data-leg'));
    const field = input.getAttribute('data-field');
    const wrap = input.closest('[data-ac-wrap]');

    const openList = q => {
      wrap.querySelector('.yb-autocomplete-list')?.remove();
      const matches = searchAirports(q).slice(0, 8);
      const ul = document.createElement('ul');
      ul.className = 'yb-autocomplete-list';
      ul.setAttribute('role', 'listbox');
      ul.innerHTML = matches.map(a => `
        <li class="yb-autocomplete-item" role="option" data-pick-code="${a.code}">
          <div class="yb-airport-meta">
            <strong>${escapeHtml(a.city)}, ${escapeHtml(a.country)}</strong>
            <span class="yb-airport-sub">${escapeHtml(a.name)}</span>
          </div>
          <span class="yb-airport-code">${a.code}</span>
        </li>
      `).join('') || `<li class="yb-autocomplete-item"><span class="yb-airport-sub">No matching airports</span></li>`;
      wrap.appendChild(ul);
      ul.querySelectorAll('[data-pick-code]').forEach(li => {
        li.addEventListener('mousedown', e => {
          e.preventDefault();
          const code = li.getAttribute('data-pick-code');
          const ap = getAirportByCode(code);
          bookingState.legs[legIdx][field] = code;
          bookingState.legs[legIdx][`${field}Text`] = ap ? `${ap.city} (${ap.code})` : code;
          clearGateFieldError(bookingState.flightGate, input.id);
          markGateStale(bookingState.flightGate);
          ul.remove();
          render();
        });
      });
    };

    input.addEventListener('focus', () => openList(input.value));
    input.addEventListener('input', () => {
      bookingState.legs[legIdx][`${field}Text`] = input.value;
      bookingState.legs[legIdx][field] = resolveAirportCode(input.value, '');
      clearGateFieldError(bookingState.flightGate, input.id);
      if (bookingState.flightGate.phase === 'results' || bookingState.flightGate.phase === 'empty' || bookingState.flightGate.phase === 'loading') {
        markGateStale(bookingState.flightGate);
        render();
        return;
      }
      openList(input.value);
    });
    input.addEventListener('blur', () => {
      setTimeout(() => wrap.querySelector('.yb-autocomplete-list')?.remove(), 120);
    });
  });

  root.querySelectorAll('[data-swap-leg]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-swap-leg'));
      const leg = bookingState.legs[idx];
      [leg.from, leg.to] = [leg.to, leg.from];
      [leg.fromText, leg.toText] = [leg.toText, leg.fromText];
      markGateStale(bookingState.flightGate);
      render();
    });
  });

  root.querySelectorAll('.yb-leg-date').forEach(inp => {
    inp.addEventListener('change', () => {
      const idx = Number(inp.getAttribute('data-leg'));
      bookingState.legs[idx].date = inp.value;
      clearGateFieldError(bookingState.flightGate, inp.id);
      markGateStale(bookingState.flightGate);
      render();
    });
  });
  root.querySelector('#yb-return-date')?.addEventListener('change', e => {
    bookingState.returnDate = e.target.value;
    clearGateFieldError(bookingState.flightGate, 'yb-return-date');
    markGateStale(bookingState.flightGate);
    render();
  });
  root.querySelector('#yb-add-leg')?.addEventListener('click', () => {
    if (bookingState.legs.length < 4) {
      const prev = bookingState.legs[bookingState.legs.length - 1];
      bookingState.legs.push({ from: prev.to || '', fromText: prev.toText || '', to: '', toText: '', date: '' });
      markGateStale(bookingState.flightGate);
      render();
    }
  });
  root.querySelectorAll('[data-remove-leg]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.legs.splice(Number(btn.getAttribute('data-remove-leg')), 1);
      markGateStale(bookingState.flightGate);
      render();
    });
  });

  // Travellers popover
  root.querySelector('#yb-travellers-toggle')?.addEventListener('click', () => {
    bookingState.travellersPopoverOpen = !bookingState.travellersPopoverOpen;
    render();
  });
  root.querySelector('#yb-travellers-done')?.addEventListener('click', () => {
    bookingState.travellersPopoverOpen = false;
    render();
  });
  root.querySelectorAll('[data-pax-inc]').forEach(b => b.addEventListener('click', () => {
    bookingState.passengers[b.getAttribute('data-pax-inc')] += 1;
    clearGateFieldError(bookingState.flightGate, 'yb-travellers-toggle');
    markGateStale(bookingState.flightGate);
    render();
  }));
  root.querySelectorAll('[data-pax-dec]').forEach(b => b.addEventListener('click', () => {
    bookingState.passengers[b.getAttribute('data-pax-dec')] -= 1;
    clearGateFieldError(bookingState.flightGate, 'yb-travellers-toggle');
    markGateStale(bookingState.flightGate);
    render();
  }));
  root.querySelector('#yb-cabin-select')?.addEventListener('change', e => {
    bookingState.cabin = e.target.value;
    markGateStale(bookingState.flightGate);
    render();
  });

  root.querySelector('#yb-search-submit')?.addEventListener('click', () => {
    bookingState.travellersPopoverOpen = false;
    runSearch(true);
  });
  root.querySelector('[data-gate-retry]')?.addEventListener('click', () => runSearch(false));

  // Leg tabs & 7-day strip
  root.querySelectorAll('[data-leg-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.activeLegIndex = Number(btn.getAttribute('data-leg-tab'));
      render();
    });
  });
  root.querySelectorAll('[data-strip-date]').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = btn.getAttribute('data-strip-date');
      if (bookingState.tripType === 'round-trip' && bookingState.activeLegIndex === 1) {
        bookingState.returnDate = d;
      } else {
        bookingState.legs[bookingState.activeLegIndex].date = d;
      }
      runSearch(false);
    });
  });

  // Sort & Filters
  root.querySelector('#yb-sort-select')?.addEventListener('change', e => {
    bookingState.sortBy = e.target.value;
    render();
  });
  root.querySelector('#yb-open-filters')?.addEventListener('click', () => {
    bookingState.mobileFiltersOpen = true;
    render();
  });
  root.querySelector('#yb-close-filters')?.addEventListener('click', () => {
    bookingState.mobileFiltersOpen = false;
    render();
  });
  const resetFilters = () => {
    bookingState.filters = { stops: 'any', airlines: [], maxPrice: 60000, depBands: [], maxDurationMins: 720 };
    render();
  };
  root.querySelector('#yb-clear-filters')?.addEventListener('click', resetFilters);
  root.querySelector('#yb-empty-reset')?.addEventListener('click', resetFilters);

  root.querySelectorAll('input[name="yb-stops"]').forEach(r => {
    r.addEventListener('change', () => { bookingState.filters.stops = r.value; render(); });
  });
  root.querySelectorAll('.yb-dep-band').forEach(c => {
    c.addEventListener('change', () => {
      const val = c.value;
      const arr = bookingState.filters.depBands;
      bookingState.filters.depBands = c.checked ? [...arr, val] : arr.filter(x => x !== val);
      render();
    });
  });
  root.querySelectorAll('.yb-airline-check').forEach(c => {
    c.addEventListener('change', () => {
      const val = c.value;
      const arr = bookingState.filters.airlines;
      bookingState.filters.airlines = c.checked ? [...arr, val] : arr.filter(x => x !== val);
      render();
    });
  });
  root.querySelector('#yb-max-price')?.addEventListener('change', e => {
    bookingState.filters.maxPrice = Number(e.target.value);
    render();
  });
  root.querySelector('#yb-max-dur')?.addEventListener('change', e => {
    bookingState.filters.maxDurationMins = Number(e.target.value);
    render();
  });

  // Flight selection
  root.querySelectorAll('.yb-select-flight').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-flight-id');
      const snap = bookingState.flightGate.snapshot;
      if (!snap) return;
      const legs = snap.legs;
      const leg = legs[bookingState.activeLegIndex];
      const match = searchFlightsForLeg({
        from: leg.from,
        to: leg.to,
        date: leg.date,
        cabin: snap.cabin,
        passengers: snap.paxCount,
      }).find(f => f.id === id);

      if (!match) return;
      bookingState.selectedFlights[bookingState.activeLegIndex] = match;

      if (legs.length === 1) {
        openBookingModal();
      } else if (bookingState.activeLegIndex < legs.length - 1) {
        bookingState.activeLegIndex += 1;
        render();
      } else {
        render();
      }
    });
  });

  root.querySelector('#yb-continue-booking')?.addEventListener('click', openBookingModal);

  // My Trips actions
  root.querySelectorAll('[data-trip-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-trip-toggle');
      bookingState.expandedTripId = bookingState.expandedTripId === id ? null : id;
      render();
    });
  });
  root.querySelectorAll('[data-trip-checkin]').forEach(btn => {
    btn.addEventListener('click', () => {
      const res = checkInBooking(btn.getAttribute('data-trip-checkin'));
      if (res) showToast(`Web check-in complete for ${res.pnr}`);
      renderNextFlightCard();
      render();
    });
  });
  root.querySelectorAll('[data-trip-seats]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.subDialog = { type: 'seats', bookingId: btn.getAttribute('data-trip-seats') };
      renderSubDialog();
    });
  });
  root.querySelectorAll('[data-trip-bag]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.subDialog = { type: 'baggage', bookingId: btn.getAttribute('data-trip-bag') };
      renderSubDialog();
    });
  });
  root.querySelectorAll('[data-trip-date]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.subDialog = { type: 'date', bookingId: btn.getAttribute('data-trip-date') };
      renderSubDialog();
    });
  });
  root.querySelectorAll('[data-trip-cancel]').forEach(btn => {
    btn.addEventListener('click', () => {
      bookingState.subDialog = { type: 'cancel', bookingId: btn.getAttribute('data-trip-cancel') };
      renderSubDialog();
    });
  });

  // Price Alerts actions
  root.querySelector('#yb-create-alert-btn')?.addEventListener('click', () => {
    const from = root.querySelector('#yb-alert-from')?.value;
    const to = root.querySelector('#yb-alert-to')?.value;
    const startDate = root.querySelector('#yb-alert-start')?.value;
    const endDate = root.querySelector('#yb-alert-end')?.value;
    const targetPriceINR = Number(root.querySelector('#yb-alert-target')?.value || 0);
    if (!from || !to || from === to) {
      bookingState.alertFormError = 'Please select different From and To airports.';
      render();
      return;
    }
    if (!startDate || !endDate || endDate < startDate) {
      bookingState.alertFormError = 'End date must be on or after start date.';
      render();
      return;
    }
    if (targetPriceINR < 1000) {
      bookingState.alertFormError = 'Target price must be at least ₹1,000.';
      render();
      return;
    }
    bookingState.alertFormError = '';
    const created = createPriceAlert({ from, to, startDate, endDate, targetPriceINR, cabin: bookingState.cabin });
    if (created.priceDropped) {
      showToast(`Price drop! ${from} → ${to} is already at ${formatCurrency(created.currentLowestINR)}`);
    } else {
      showToast(`Price alert created for ${from} → ${to}`);
    }
    render();
  });
  root.querySelectorAll('[data-alert-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      togglePriceAlert(btn.getAttribute('data-alert-toggle'));
      render();
    });
  });
  root.querySelectorAll('[data-alert-delete]').forEach(btn => {
    btn.addEventListener('click', () => {
      deletePriceAlert(btn.getAttribute('data-alert-delete'));
      showToast('Price alert deleted');
      render();
    });
  });

  // Wallet actions
  root.querySelector('#yb-open-topup')?.addEventListener('click', () => {
    bookingState.subDialog = { type: 'topup', amount: 1000 };
    renderSubDialog();
  });
}

export function initBookingsModule(rootEl, opts = {}) {
  if (!rootEl) {
    throw new Error('Bookings mount container #bookings-flight-root not found');
  }
  bookingState.rootEl = rootEl;
  bookingState.switchSection = opts.switchSection || null;
  restoreBookingHash();
  if (opts.initialTab) {
    bookingState.bookingMode = 'self';
    bookingState.activeTab = opts.initialTab === 'search' ? 'flights' : opts.initialTab;
  }
  const { newlyDropped } = evaluatePriceAlerts();
  if (!bookingState.initialized) {
    bookingState.initialized = true;
    if (newlyDropped.length > 0) {
      const first = newlyDropped[0];
      showToast(`Price drop alert: ${first.from} → ${first.to} at ${formatCurrency(first.currentLowestINR)}!`);
    }
  }
  render();
  renderNextFlightCard();
}
