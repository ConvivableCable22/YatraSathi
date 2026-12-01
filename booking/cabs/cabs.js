import { formatCurrency, escapeHtml as esc } from '../shared/currency.js';
import { getTodayISTDateString } from '../shared/validators.js';
import { showToast, renderMockPaymentFields, validateAndSummarizePayment } from '../shared/ui.js';
import {
  createSearchGate,
  clearGateFieldError,
  markGateStale,
  submitSearchGate,
  renderFieldError,
  fieldInvalidAttrs,
  renderStaleHint,
  renderSearchLiveStatus,
} from '../shared/searchGate.js';
import { getWallet, debitWallet } from '../flightService.js';
import { BOOKING_CONFIG } from '../config.js';
import { CABS_CONFIG } from './config.js';
import { estimateDistanceKm, calculateCabFare, bookCabRide } from './cabService.js';

const cabState = {
  tripMode: 'one-way', // 'one-way' | 'round-trip' | 'hourly'
  pickup: '',
  drop: '',
  date: '',
  time: '',
  returnTime: '',
  hours: '',
  vehicleFilter: 'all',
  gate: createSearchGate(),
  modal: null,
  onChanged: null,
  onJumpTaxiExperts: null,
};

function validateCabSearch() {
  const today = getTodayISTDateString(0);
  const fieldErrors = {};
  let firstInvalidId = '';
  const addErr = (id, msg) => {
    if (!fieldErrors[id]) fieldErrors[id] = msg;
    if (!firstInvalidId) firstInvalidId = id;
  };

  const p = cabState.pickup.trim();
  const d = cabState.drop.trim();

  if (!p) addErr('yc-pickup', 'Enter pickup location.');
  if (!d) addErr('yc-drop', cabState.tripMode === 'hourly' ? 'Enter city or area.' : 'Enter drop location.');
  else if (p && p.toLowerCase() === d.toLowerCase() && cabState.tripMode !== 'hourly') {
    addErr('yc-drop', 'Drop location must differ from pickup.');
  }

  if (!cabState.date) {
    addErr('yc-date', 'Choose a pickup date.');
  } else if (cabState.date < today) {
    addErr('yc-date', 'Pickup date cannot be in the past.');
  }

  if (!cabState.time) {
    addErr('yc-time', 'Choose a pickup time.');
  } else if (cabState.date === today) {
    const now = new Date();
    const minLeadMs = now.getTime() + CABS_CONFIG.minLeadTimeMins * 60000;
    const [hh, mm] = cabState.time.split(':').map(Number);
    const chosen = new Date();
    chosen.setHours(hh || 0, mm || 0, 0, 0);
    if (chosen.getTime() < minLeadMs) {
      addErr('yc-time', `Pickup time must be at least ${CABS_CONFIG.minLeadTimeMins} mins from now.`);
    }
  }

  if (cabState.tripMode === 'round-trip') {
    if (!cabState.returnTime) addErr('yc-return-time', 'Choose a return time.');
    else if (cabState.time && cabState.returnTime <= cabState.time) {
      addErr('yc-return-time', 'Return time must be after pickup time.');
    }
  }

  if (cabState.tripMode === 'hourly') {
    const hrs = Number(cabState.hours);
    if (!cabState.hours || !Number.isFinite(hrs) || hrs < 2 || hrs > 12) {
      addErr('yc-hours', 'Enter rental hours between 2 and 12.');
    }
  }

  if (firstInvalidId) {
    return { ok: false, fieldErrors, firstInvalidId, summaryError: fieldErrors[firstInvalidId] };
  }

  const distanceKm = estimateDistanceKm(p, d);
  return {
    ok: true,
    snapshot: {
      tripMode: cabState.tripMode,
      pickup: p,
      drop: d,
      date: cabState.date,
      time: cabState.time,
      returnTime: cabState.returnTime,
      hours: Number(cabState.hours) || 4,
      distanceKm,
      vehicleFilter: cabState.vehicleFilter,
    },
  };
}

function runCabSearch() {
  submitSearchGate(cabState.gate, {
    validate: validateCabSearch,
    onUpdate: () => cabState.onChanged && cabState.onChanged(),
    execute: snap => new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          if (typeof window !== 'undefined' && window.sessionStorage?.getItem('yatra_sim_search_error') === '1') {
            window.sessionStorage.removeItem('yatra_sim_search_error');
            throw new Error('Simulated cab dispatch error. Please retry.');
          }
          const vehicles = snap.vehicleFilter === 'all'
            ? CABS_CONFIG.vehicles
            : CABS_CONFIG.vehicles.filter(v => v.id === snap.vehicleFilter);
          const items = vehicles.map(v => calculateCabFare({
            vehicleId: v.id,
            tripMode: snap.tripMode,
            distanceKm: snap.distanceKm,
            hours: snap.hours,
          }));
          resolve({ items });
        } catch (err) {
          reject(err);
        }
      }, 200);
    }),
  });
}

export function renderCabsSection(opts = {}) {
  cabState.onChanged = opts.onChanged || null;
  cabState.onJumpTaxiExperts = opts.onJumpTaxiExperts || null;
  const today = getTodayISTDateString(0);
  const gate = cabState.gate;
  const isBusy = gate.phase === 'loading';

  const formHtml = `
    <div class="ye-trust-banner">
      <div>
        <strong>Need a multi-day driver or local sightseeing cab?</strong>
        Compare quotes directly from verified operators.
      </div>
      <button type="button" class="btn btn-secondary" id="yc-jump-taxi-expert" style="min-height:36px;">Book a local taxi expert instead →</button>
    </div>

    <div class="yb-search-sticky" role="search" aria-label="Cab search">
      <div class="yb-trip-type-row">
        <div class="yb-pill-group">
          ${['one-way', 'round-trip', 'hourly'].map(m => `
            <button type="button" class="yb-pill-btn ${cabState.tripMode === m ? 'active' : ''}" data-yc-mode="${m}">
              ${m === 'one-way' ? 'One-way' : m === 'round-trip' ? 'Round-trip' : 'Hourly Rental'}
            </button>
          `).join('')}
        </div>
        <span class="yb-ist-note">Times in IST · Min ${CABS_CONFIG.minLeadTimeMins}m lead time</span>
      </div>

      <div class="yb-search-grid one-way">
        <div class="yb-field">
          <label for="yc-pickup">Pickup Location</label>
          <input id="yc-pickup" class="yb-input ${gate.fieldErrors['yc-pickup'] ? 'is-invalid' : ''}" type="text" list="yc-pickup-list" value="${esc(cabState.pickup)}" placeholder="Airport or city pickup" ${fieldInvalidAttrs(gate, 'yc-pickup')} />
          <datalist id="yc-pickup-list">
            ${CABS_CONFIG.presets.map(p => `<option value="${esc(p.pickup)}"></option>`).join('')}
          </datalist>
          ${renderFieldError(gate, 'yc-pickup')}
        </div>
        <div class="yb-field">
          <label for="yc-vehicle-filter">Vehicle Type</label>
          <select id="yc-vehicle-filter" class="yb-select">
            <option value="all" ${cabState.vehicleFilter === 'all' ? 'selected' : ''}>All Vehicles</option>
            ${CABS_CONFIG.vehicles.map(v => `<option value="${v.id}" ${cabState.vehicleFilter === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
          </select>
        </div>
        <div class="yb-field">
          <label for="yc-drop">${cabState.tripMode === 'hourly' ? 'City / Area' : 'Drop Location'}</label>
          <input id="yc-drop" class="yb-input ${gate.fieldErrors['yc-drop'] ? 'is-invalid' : ''}" type="text" list="yc-drop-list" value="${esc(cabState.drop)}" placeholder="${cabState.tripMode === 'hourly' ? 'City or area' : 'Drop destination'}" ${fieldInvalidAttrs(gate, 'yc-drop')} />
          <datalist id="yc-drop-list">
            ${CABS_CONFIG.presets.map(p => `<option value="${esc(p.drop)}"></option>`).join('')}
          </datalist>
          ${renderFieldError(gate, 'yc-drop')}
        </div>
        <div class="yb-field">
          <label for="yc-date">Pickup Date</label>
          <input id="yc-date" class="yb-input ${gate.fieldErrors['yc-date'] ? 'is-invalid' : ''}" type="date" min="${today}" value="${esc(cabState.date)}" ${fieldInvalidAttrs(gate, 'yc-date')} />
          ${renderFieldError(gate, 'yc-date')}
        </div>
        <div class="yb-field">
          <label for="yc-time">${cabState.tripMode === 'hourly' ? 'Time &amp; Hours' : cabState.tripMode === 'round-trip' ? 'Pickup &amp; Return' : 'Pickup Time (IST)'}</label>
          <div style="display:flex; gap:6px;">
            <input id="yc-time" class="yb-input ${gate.fieldErrors['yc-time'] ? 'is-invalid' : ''}" type="time" value="${esc(cabState.time)}" ${fieldInvalidAttrs(gate, 'yc-time')} />
            ${cabState.tripMode === 'round-trip' ? `<input id="yc-return-time" class="yb-input ${gate.fieldErrors['yc-return-time'] ? 'is-invalid' : ''}" type="time" value="${esc(cabState.returnTime)}" title="Return time" ${fieldInvalidAttrs(gate, 'yc-return-time')} />` : ''}
            ${cabState.tripMode === 'hourly' ? `<input id="yc-hours" class="yb-input ${gate.fieldErrors['yc-hours'] ? 'is-invalid' : ''}" type="number" min="2" max="12" value="${esc(cabState.hours)}" placeholder="Hrs" style="max-width:74px;" ${fieldInvalidAttrs(gate, 'yc-hours')} />` : ''}
          </div>
          ${renderFieldError(gate, 'yc-time') || renderFieldError(gate, 'yc-return-time') || renderFieldError(gate, 'yc-hours')}
        </div>
        <button type="button" class="btn btn-primary" id="yc-search-btn" style="min-height:44px;" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Searching...' : 'Search Cabs'}</button>
      </div>
      ${gate.summaryError ? `<div class="yb-error-banner" role="alert" aria-live="polite">${esc(gate.summaryError)}</div>` : ''}
      ${renderStaleHint(gate)}
    </div>
  `;

  if (gate.phase === 'idle' || gate.phase === 'stale') {
    return `<div style="display:flex; flex-direction:column; gap:var(--space-md);">${formHtml}</div>`;
  }
  if (gate.phase === 'loading' || gate.phase === 'error') {
    return `<div style="display:flex; flex-direction:column; gap:var(--space-md);">${formHtml}${renderSearchLiveStatus(gate, 'cabs')}</div>`;
  }

  const snap = gate.snapshot;
  const items = gate.results;

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      ${formHtml}
      <h2 class="yb-results-count" aria-live="polite">Available Vehicles (${items.length}) · ${snap.tripMode === 'hourly' ? `${snap.hours} hr package` : `${snap.distanceKm} km`}</h2>
      ${items.length ? items.map(fare => `
        <article class="yb-flight-card" data-cab-card="${fare.vehicle.id}">
          <div>
            <strong style="font-family:var(--font-display);">${esc(fare.vehicle.name)}</strong>
            <div class="yb-airport-sub">Up to ${fare.vehicle.seats} seats · AC · Verified driver</div>
          </div>
          <div class="yb-airport-sub">
            Formula: ${formatCurrency(fare.vehicle.baseFareINR)} base + ${snap.tripMode === 'hourly' ? `${formatCurrency(fare.vehicle.hourlyINR)}/hr` : `${formatCurrency(fare.vehicle.perKmINR)}/km`} + 5% GST
          </div>
          <div class="yb-price-col">
            <div class="yb-price-big">${formatCurrency(fare.total)}</div>
            <div class="yb-airport-sub">incl. 5% GST</div>
            <button type="button" class="btn btn-primary" data-book-cab="${fare.vehicle.id}">Book Cab →</button>
          </div>
        </article>
      `).join('') : `
        <div class="yb-empty-state" role="status" aria-live="polite">
          <h3 style="margin:0; font-family:var(--font-display);">No vehicles match</h3>
          <p style="margin:0; color:var(--color-text-secondary);">Try selecting All Vehicles.</p>
        </div>
      `}
    </div>
  `;
}

function renderCabModal() {
  let host = document.getElementById('yc-modal-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yc-modal-host';
    document.body.appendChild(host);
  }
  const m = cabState.modal;
  if (!m) { host.innerHTML = ''; return; }

  const bd = calculateCabFare({ vehicleId: m.vehicleId, tripMode: m.snap.tripMode, distanceKm: m.snap.distanceKm, hours: m.snap.hours });
  const wallet = getWallet();

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm Cab Booking">
      <div class="yb-modal" style="width:min(620px, 100%);">
        <div class="yb-modal-header">
          <div>
            <strong style="font-family:var(--font-display);">${esc(bd.vehicle.name)}</strong>
            <div class="yb-airport-sub">${esc(m.snap.pickup)} → ${esc(m.snap.drop)} · ${esc(m.snap.date)} ${esc(m.snap.time)} IST</div>
          </div>
          <button type="button" class="btn btn-secondary" id="yc-close" style="min-height:34px;">Close</button>
        </div>
        <div class="yb-modal-body">
          ${m.ticket ? `
            <div style="text-align:center;">
              <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">Cab Confirmed</span>
              <h3 style="font-family:var(--font-display); margin:8px 0;">Ref: ${esc(m.ticket.pnr)} · Start OTP: ${esc(m.ticket.cabOtp)}</h3>
              <p class="yb-airport-sub">Driver: <strong>${esc(m.ticket.driver.name)}</strong> (${esc(m.ticket.driver.plate)}) · ${esc(m.ticket.driver.phone)} · Saved to My Trips</p>
            </div>
          ` : `
            <div class="yb-field">
              <label for="yc-pax-name">Rider Name</label>
              <input id="yc-pax-name" class="yb-input" type="text" value="${esc(m.paxName)}" placeholder="Full name" />
            </div>
            <div class="yb-breakdown-box">
              <div class="yb-breakdown-row"><span>Base + Distance/Hours Fare</span><span>${formatCurrency(bd.baseFare)}</span></div>
              <div class="yb-breakdown-row"><span>GST (5%)</span><span>${formatCurrency(bd.gstAmount)}</span></div>
              <div class="yb-breakdown-row total"><span>Total Payable</span><span>${formatCurrency(bd.total)}</span></div>
            </div>
            <div class="yb-pill-group">
              ${['upi', 'card', 'netbanking', 'wallet'].map(pm => `<button type="button" class="yb-pill-btn ${m.payMethod === pm ? 'active' : ''}" data-yc-pm="${pm}">${pm.toUpperCase()}</button>`).join('')}
            </div>
            <div class="yb-breakdown-box">
              ${renderMockPaymentFields({
                payMethod: m.payMethod,
                upiVpa: m.upiVpa,
                cardNumber: m.cardNumber,
                cardExpiry: m.cardExpiry,
                cardCvv: m.cardCvv,
                netBank: m.netBank,
                walletBalanceINR: wallet.balanceINR,
                totalPayableINR: bd.total,
              })}
            </div>
            ${m.err ? `<div class="yb-error-banner" role="alert">${esc(m.err)}</div>` : ''}
          `}
        </div>
        <div class="yb-modal-footer">
          <span></span>
          ${m.ticket
            ? `<button type="button" class="btn btn-primary" id="yc-done">Done</button>`
            : `<button type="button" class="btn btn-primary" id="yc-pay">Pay ${formatCurrency(bd.total)} &amp; Confirm →</button>`}
        </div>
      </div>
    </div>
  `;

  const close = () => { cabState.modal = null; renderCabModal(); };
  host.querySelector('#yc-close')?.addEventListener('click', close);
  host.querySelector('#yc-done')?.addEventListener('click', close);
  host.querySelector('#yc-pax-name')?.addEventListener('input', e => { m.paxName = e.target.value; });
  host.querySelectorAll('[data-yc-pm]').forEach(b => b.addEventListener('click', () => { m.payMethod = b.getAttribute('data-yc-pm'); m.err = ''; renderCabModal(); }));
  host.querySelector('#yb-upi-vpa')?.addEventListener('input', e => { m.upiVpa = e.target.value; });
  host.querySelector('#yb-card-num')?.addEventListener('input', e => { m.cardNumber = e.target.value; });
  host.querySelector('#yb-card-exp')?.addEventListener('input', e => { m.cardExpiry = e.target.value; });
  host.querySelector('#yb-card-cvv')?.addEventListener('input', e => { m.cardCvv = e.target.value; });
  host.querySelector('#yb-netbank')?.addEventListener('change', e => { m.netBank = e.target.value; });

  host.querySelector('#yc-pay')?.addEventListener('click', () => {
    if (!m.paxName.trim()) { m.err = 'Enter rider name.'; renderCabModal(); return; }
    const payRes = validateAndSummarizePayment(m);
    if (!payRes.ok) { m.err = payRes.message; renderCabModal(); return; }
    if (m.payMethod === 'wallet') {
      const deb = debitWallet(bd.total, `Cab ${m.snap.pickup}→${m.snap.drop}`, 'cab');
      if (!deb.ok) { m.err = deb.message; renderCabModal(); return; }
    }
    m.ticket = bookCabRide({
      pickup: m.snap.pickup,
      drop: m.snap.drop,
      date: m.snap.date,
      time: m.snap.time,
      tripMode: m.snap.tripMode,
      vehicle: bd.vehicle,
      distanceKm: m.snap.distanceKm,
      passengerName: m.paxName.trim(),
      breakdown: bd,
      paymentSummary: payRes.summary,
    });
    showToast(`Cab booked! OTP ${m.ticket.cabOtp}`);
    if (cabState.onChanged) cabState.onChanged();
    renderCabModal();
  });
}

export function bindCabsEvents(rootEl) {
  if (!rootEl) return;
  const markStaleIfActive = () => {
    if (cabState.gate.phase !== 'idle' && cabState.gate.phase !== 'stale') {
      markGateStale(cabState.gate);
      if (cabState.onChanged) cabState.onChanged();
    }
  };
  rootEl.querySelector('#yc-jump-taxi-expert')?.addEventListener('click', () => {
    if (typeof cabState.onJumpTaxiExperts === 'function') cabState.onJumpTaxiExperts();
  });
  rootEl.querySelectorAll('[data-yc-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      cabState.tripMode = btn.getAttribute('data-yc-mode');
      markStaleIfActive();
      if (cabState.onChanged) cabState.onChanged();
    });
  });
  rootEl.querySelector('#yc-pickup')?.addEventListener('input', e => {
    cabState.pickup = e.target.value;
    clearGateFieldError(cabState.gate, 'yc-pickup');
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-drop')?.addEventListener('input', e => {
    cabState.drop = e.target.value;
    clearGateFieldError(cabState.gate, 'yc-drop');
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-date')?.addEventListener('change', e => {
    cabState.date = e.target.value;
    clearGateFieldError(cabState.gate, 'yc-date');
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-time')?.addEventListener('change', e => {
    cabState.time = e.target.value;
    clearGateFieldError(cabState.gate, 'yc-time');
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-return-time')?.addEventListener('change', e => {
    cabState.returnTime = e.target.value;
    clearGateFieldError(cabState.gate, 'yc-return-time');
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-hours')?.addEventListener('input', e => {
    cabState.hours = e.target.value;
    clearGateFieldError(cabState.gate, 'yc-hours');
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-vehicle-filter')?.addEventListener('change', e => {
    cabState.vehicleFilter = e.target.value;
    markStaleIfActive();
  });
  rootEl.querySelector('#yc-search-btn')?.addEventListener('click', runCabSearch);
  rootEl.querySelector('[data-gate-retry]')?.addEventListener('click', runCabSearch);

  rootEl.querySelectorAll('[data-book-cab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const snap = cabState.gate.snapshot;
      if (!snap) return;
      cabState.modal = {
        vehicleId: btn.getAttribute('data-book-cab'),
        snap,
        paxName: '',
        payMethod: 'upi',
        upiVpa: 'aarav@okicici',
        cardNumber: '',
        cardExpiry: '',
        cardCvv: '',
        netBank: BOOKING_CONFIG.netBankingBanks[0],
        err: '',
        ticket: null,
      };
      renderCabModal();
    });
  });
}
