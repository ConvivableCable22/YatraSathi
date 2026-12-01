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
import { BUSES_CONFIG } from './config.js';
import { searchBuses, generateBusSeatMap, calculateBusFare, bookBusTicket } from './busService.js';

const busState = {
  from: '',
  to: '',
  date: '',
  busType: 'ALL',
  acFilter: 'all',
  sortBy: 'cheapest',
  gate: createSearchGate(),
  modal: null,
  onChanged: null,
};

function resolveBusCity(raw) {
  const q = String(raw || '').trim().toLowerCase();
  if (!q) return '';
  return BUSES_CONFIG.cities.find(c => c.toLowerCase() === q) || '';
}

function validateBusSearch() {
  const today = getTodayISTDateString(0);
  const fieldErrors = {};
  let firstInvalidId = '';
  const addErr = (id, msg) => {
    if (!fieldErrors[id]) fieldErrors[id] = msg;
    if (!firstInvalidId) firstInvalidId = id;
  };

  const fromCity = resolveBusCity(busState.from);
  const toCity = resolveBusCity(busState.to);

  if (!busState.from.trim()) addErr('yb-bus-from', 'Choose your departure city.');
  else if (!fromCity) addErr('yb-bus-from', 'Select a valid city from the list.');

  if (!busState.to.trim()) addErr('yb-bus-to', 'Choose your destination city.');
  else if (!toCity) addErr('yb-bus-to', 'Select a valid city from the list.');
  else if (fromCity && fromCity === toCity) addErr('yb-bus-to', 'Destination city must differ from origin.');

  if (!busState.date) addErr('yb-bus-date', 'Choose a travel date.');
  else if (busState.date < today) addErr('yb-bus-date', 'Travel date cannot be in the past.');

  if (firstInvalidId) {
    return { ok: false, fieldErrors, firstInvalidId, summaryError: fieldErrors[firstInvalidId] };
  }
  return {
    ok: true,
    snapshot: { from: fromCity, to: toCity, date: busState.date, busType: busState.busType },
  };
}

function runBusSearch() {
  submitSearchGate(busState.gate, {
    validate: validateBusSearch,
    onUpdate: () => busState.onChanged && busState.onChanged(),
    execute: snap => new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          if (typeof window !== 'undefined' && window.sessionStorage?.getItem('yatra_sim_search_error') === '1') {
            window.sessionStorage.removeItem('yatra_sim_search_error');
            throw new Error('Simulated bus service error. Please retry.');
          }
          const items = searchBuses(snap);
          resolve({ items });
        } catch (err) {
          reject(err);
        }
      }, 200);
    }),
  });
}

export function renderBusesSection(opts = {}) {
  busState.onChanged = opts.onChanged || null;
  const today = getTodayISTDateString(0);
  const gate = busState.gate;
  const isBusy = gate.phase === 'loading';

  const formHtml = `
    <div class="yb-search-sticky" role="search" aria-label="Bus search">
      <div class="yb-search-grid one-way">
        <div class="yb-field">
          <label for="yb-bus-from">From City</label>
          <input id="yb-bus-from" class="yb-input ${gate.fieldErrors['yb-bus-from'] ? 'is-invalid' : ''}" type="text" list="yb-bus-cities" value="${esc(busState.from)}" placeholder="Enter city (e.g. New Delhi)" ${fieldInvalidAttrs(gate, 'yb-bus-from')} />
          ${renderFieldError(gate, 'yb-bus-from')}
        </div>
        <button type="button" class="yb-swap-btn" id="yb-bus-swap" aria-label="Swap cities">⇄</button>
        <div class="yb-field">
          <label for="yb-bus-to">To City</label>
          <input id="yb-bus-to" class="yb-input ${gate.fieldErrors['yb-bus-to'] ? 'is-invalid' : ''}" type="text" list="yb-bus-cities" value="${esc(busState.to)}" placeholder="Enter city (e.g. Jaipur)" ${fieldInvalidAttrs(gate, 'yb-bus-to')} />
          ${renderFieldError(gate, 'yb-bus-to')}
        </div>
        <datalist id="yb-bus-cities">
          ${BUSES_CONFIG.cities.map(c => `<option value="${esc(c)}"></option>`).join('')}
        </datalist>
        <div class="yb-field">
          <label for="yb-bus-date">Travel Date</label>
          <input id="yb-bus-date" class="yb-input ${gate.fieldErrors['yb-bus-date'] ? 'is-invalid' : ''}" type="date" min="${today}" value="${esc(busState.date)}" ${fieldInvalidAttrs(gate, 'yb-bus-date')} />
          ${renderFieldError(gate, 'yb-bus-date')}
        </div>
        <div class="yb-field">
          <label for="yb-bus-type">Bus Type</label>
          <select id="yb-bus-type" class="yb-select">
            <option value="ALL" ${busState.busType === 'ALL' ? 'selected' : ''}>All Types</option>
            ${BUSES_CONFIG.busTypes.map(t => `<option value="${esc(t)}" ${busState.busType === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
          </select>
        </div>
        <button type="button" class="btn btn-primary" id="yb-bus-search" style="min-height:44px;" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Searching...' : 'Search Buses'}</button>
      </div>
      ${gate.summaryError ? `<div class="yb-error-banner" role="alert" aria-live="polite">${esc(gate.summaryError)}</div>` : ''}
      ${renderStaleHint(gate)}
    </div>
  `;

  if (gate.phase === 'idle' || gate.phase === 'stale') {
    return `<div style="display:flex; flex-direction:column; gap:var(--space-md);">${formHtml}</div>`;
  }
  if (gate.phase === 'loading' || gate.phase === 'error') {
    return `<div style="display:flex; flex-direction:column; gap:var(--space-md);">${formHtml}${renderSearchLiveStatus(gate, 'buses')}</div>`;
  }

  const snap = gate.snapshot;
  const results = searchBuses({ ...snap, acFilter: busState.acFilter, sortBy: busState.sortBy });

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      ${formHtml}
      <div class="yb-results-toolbar" aria-live="polite">
        <h2 class="yb-results-count">Buses (${results.length}) · ${esc(snap.from)} → ${esc(snap.to)}</h2>
        <div class="yb-toolbar-actions">
          <select id="yb-bus-ac" class="yb-select" style="width:auto; min-height:38px;">
            <option value="all" ${busState.acFilter === 'all' ? 'selected' : ''}>AC &amp; Non-AC</option>
            <option value="ac" ${busState.acFilter === 'ac' ? 'selected' : ''}>AC Only</option>
            <option value="non-ac" ${busState.acFilter === 'non-ac' ? 'selected' : ''}>Non-AC Only</option>
          </select>
          <select id="yb-bus-sort" class="yb-select" style="width:auto; min-height:38px;">
            <option value="cheapest" ${busState.sortBy === 'cheapest' ? 'selected' : ''}>Cheapest</option>
            <option value="rating" ${busState.sortBy === 'rating' ? 'selected' : ''}>Top Rated</option>
            <option value="earliest" ${busState.sortBy === 'earliest' ? 'selected' : ''}>Earliest</option>
          </select>
        </div>
      </div>

      ${results.length ? results.map(b => `
        <article class="yb-flight-card" data-bus-card="${esc(b.id)}">
          <div>
            <strong style="font-family:var(--font-display);">${esc(b.operator)}</strong>
            <div class="yb-airport-sub">${esc(b.busType)} · ★ ${b.rating}</div>
          </div>
          <div class="yb-route-col">
            <div><div class="yb-time-big">${esc(b.depTime)}</div><div class="yb-code-sub">${esc(b.from)}</div></div>
            <div class="yb-duration-mid"><span>${esc(b.duration)}</span><div class="yb-route-line"></div><span>IST</span></div>
            <div style="text-align:right;"><div class="yb-time-big">${esc(b.arrTime)}</div><div class="yb-code-sub">${esc(b.to)}</div></div>
          </div>
          <div class="yb-price-col">
            <div class="yb-price-big">${formatCurrency(b.fareINR)}</div>
            <button type="button" class="btn btn-primary" data-book-bus="${esc(b.id)}">Select Seats →</button>
          </div>
        </article>
      `).join('') : `
        <div class="yb-empty-state" role="status" aria-live="polite">
          <h3 style="margin:0; font-family:var(--font-display);">No buses found</h3>
          <p style="margin:0; color:var(--color-text-secondary);">Try clearing AC/type filters or searching New Delhi → Jaipur, Mumbai → Pune, Mumbai → Goa, or Bengaluru → Mysuru.</p>
          <button type="button" class="btn btn-secondary" id="yb-bus-reset">Reset filters</button>
        </div>
      `}
    </div>
  `;
}

function renderBusModal() {
  let host = document.getElementById('yb-bus-modal-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yb-bus-modal-host';
    document.body.appendChild(host);
  }
  const m = busState.modal;
  if (!m) { host.innerHTML = ''; return; }

  const seats = generateBusSeatMap(m.bus.id);
  const bd = calculateBusFare(m.bus.fareINR, Math.max(1, m.selectedSeats.length));
  const wallet = getWallet();

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Book Bus Seats">
      <div class="yb-modal" style="width:min(700px, 100%);">
        <div class="yb-modal-header">
          <div>
            <strong style="font-family:var(--font-display);">${esc(m.bus.operator)} · ${esc(m.bus.busType)}</strong>
            <div class="yb-airport-sub">${esc(m.bus.from)} → ${esc(m.bus.to)} · ${esc(m.snap.date)}</div>
          </div>
          <button type="button" class="btn btn-secondary" id="yb-bus-close" style="min-height:34px;">Close</button>
        </div>
        <div class="yb-modal-body">
          ${m.ticket ? `
            <div style="text-align:center;">
              <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">Bus Ticket Confirmed</span>
              <h3 style="font-family:var(--font-display); margin:8px 0;">Ticket Ref: ${esc(m.ticket.pnr)}</h3>
              <p class="yb-airport-sub">Seats: ${esc(m.selectedSeats.join(', '))} · Boarding: ${esc(m.boardingPoint)} · Saved to My Trips</p>
            </div>
          ` : `
            <div>
              <strong>Select Seats (${m.selectedSeats.length} selected)</strong>
              <div style="display:grid; grid-template-columns:repeat(5, 1fr); gap:6px; margin-top:8px;">
                ${seats.map(s => `
                  <button type="button" class="yb-seat-btn ${m.selectedSeats.includes(s.code) ? 'selected' : ''}" data-bus-seat="${s.code}" ${s.occupied ? 'disabled' : ''}>${s.code}</button>
                `).join('')}
              </div>
            </div>
            <div class="yb-form-grid">
              <div class="yb-field">
                <label for="yb-bus-board">Boarding Point</label>
                <select id="yb-bus-board" class="yb-select">
                  ${m.bus.boardingPoints.map(p => `<option value="${esc(p)}" ${m.boardingPoint === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
                </select>
              </div>
              <div class="yb-field">
                <label for="yb-bus-drop">Dropping Point</label>
                <select id="yb-bus-drop" class="yb-select">
                  ${m.bus.droppingPoints.map(p => `<option value="${esc(p)}" ${m.droppingPoint === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
                </select>
              </div>
              <div class="yb-field">
                <label for="yb-bus-pax">Passenger Name</label>
                <input id="yb-bus-pax" class="yb-input" type="text" value="${esc(m.paxName)}" placeholder="Full name" />
              </div>
              <div class="yb-field">
                <label for="yb-bus-phone">Mobile (for bus alerts)</label>
                <input id="yb-bus-phone" class="yb-input" type="text" value="${esc(m.phone)}" placeholder="10-digit mobile" />
              </div>
            </div>
            <div class="yb-breakdown-box">
              <div class="yb-breakdown-row"><span>Base Fare (${m.selectedSeats.length || 1} seat)</span><span>${formatCurrency(bd.baseFare)}</span></div>
              <div class="yb-breakdown-row"><span>Convenience Fee</span><span>${formatCurrency(bd.convenienceFee)}</span></div>
              <div class="yb-breakdown-row"><span>GST (5%)</span><span>${formatCurrency(bd.gstAmount)}</span></div>
              <div class="yb-breakdown-row total"><span>Total Payable</span><span>${formatCurrency(bd.total)}</span></div>
            </div>
            <div class="yb-pill-group">
              ${['upi', 'card', 'netbanking', 'wallet'].map(pm => `<button type="button" class="yb-pill-btn ${m.payMethod === pm ? 'active' : ''}" data-yb-bus-pm="${pm}">${pm.toUpperCase()}</button>`).join('')}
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
            ? `<button type="button" class="btn btn-primary" id="yb-bus-done">Done</button>`
            : `<button type="button" class="btn btn-primary" id="yb-bus-pay">Pay ${formatCurrency(bd.total)} &amp; Book →</button>`}
        </div>
      </div>
    </div>
  `;

  const close = () => { busState.modal = null; renderBusModal(); };
  host.querySelector('#yb-bus-close')?.addEventListener('click', close);
  host.querySelector('#yb-bus-done')?.addEventListener('click', close);
  host.querySelectorAll('[data-bus-seat]').forEach(b => b.addEventListener('click', () => {
    const code = b.getAttribute('data-bus-seat');
    m.selectedSeats = m.selectedSeats.includes(code) ? m.selectedSeats.filter(x => x !== code) : [...m.selectedSeats, code];
    renderBusModal();
  }));
  host.querySelector('#yb-bus-board')?.addEventListener('change', e => { m.boardingPoint = e.target.value; });
  host.querySelector('#yb-bus-drop')?.addEventListener('change', e => { m.droppingPoint = e.target.value; });
  host.querySelector('#yb-bus-pax')?.addEventListener('input', e => { m.paxName = e.target.value; });
  host.querySelector('#yb-bus-phone')?.addEventListener('input', e => { m.phone = e.target.value; });
  host.querySelectorAll('[data-yb-bus-pm]').forEach(b => b.addEventListener('click', () => { m.payMethod = b.getAttribute('data-yb-bus-pm'); m.err = ''; renderBusModal(); }));
  host.querySelector('#yb-upi-vpa')?.addEventListener('input', e => { m.upiVpa = e.target.value; });
  host.querySelector('#yb-card-num')?.addEventListener('input', e => { m.cardNumber = e.target.value; });
  host.querySelector('#yb-card-exp')?.addEventListener('input', e => { m.cardExpiry = e.target.value; });
  host.querySelector('#yb-card-cvv')?.addEventListener('input', e => { m.cardCvv = e.target.value; });
  host.querySelector('#yb-netbank')?.addEventListener('change', e => { m.netBank = e.target.value; });

  host.querySelector('#yb-bus-pay')?.addEventListener('click', () => {
    if (!m.selectedSeats.length) { m.err = 'Please select at least 1 seat.'; renderBusModal(); return; }
    if (!m.paxName.trim()) { m.err = 'Enter passenger name.'; renderBusModal(); return; }
    const payRes = validateAndSummarizePayment(m);
    if (!payRes.ok) { m.err = payRes.message; renderBusModal(); return; }
    if (m.payMethod === 'wallet') {
      const deb = debitWallet(bd.total, `Bus ${m.bus.from}→${m.bus.to}`, 'bus');
      if (!deb.ok) { m.err = deb.message; renderBusModal(); return; }
    }
    m.ticket = bookBusTicket({
      bus: m.bus,
      date: m.snap.date,
      seats: m.selectedSeats,
      boardingPoint: m.boardingPoint,
      droppingPoint: m.droppingPoint,
      passenger: { fullName: m.paxName.trim(), phone: m.phone.trim() },
      breakdown: bd,
      paymentSummary: payRes.summary,
    });
    showToast(`Bus ticket confirmed! Ref ${m.ticket.pnr}`);
    if (busState.onChanged) busState.onChanged();
    renderBusModal();
  });
}

export function bindBusesEvents(rootEl) {
  if (!rootEl) return;
  const markStaleIfActive = () => {
    if (busState.gate.phase !== 'idle' && busState.gate.phase !== 'stale') {
      markGateStale(busState.gate);
      if (busState.onChanged) busState.onChanged();
    }
  };
  rootEl.querySelector('#yb-bus-from')?.addEventListener('input', e => {
    busState.from = e.target.value;
    clearGateFieldError(busState.gate, 'yb-bus-from');
    markStaleIfActive();
  });
  rootEl.querySelector('#yb-bus-to')?.addEventListener('input', e => {
    busState.to = e.target.value;
    clearGateFieldError(busState.gate, 'yb-bus-to');
    markStaleIfActive();
  });
  rootEl.querySelector('#yb-bus-date')?.addEventListener('change', e => {
    busState.date = e.target.value;
    clearGateFieldError(busState.gate, 'yb-bus-date');
    markStaleIfActive();
  });
  rootEl.querySelector('#yb-bus-type')?.addEventListener('change', e => {
    busState.busType = e.target.value;
    markStaleIfActive();
  });
  rootEl.querySelector('#yb-bus-swap')?.addEventListener('click', () => {
    [busState.from, busState.to] = [busState.to, busState.from];
    markStaleIfActive();
    if (busState.onChanged) busState.onChanged();
  });
  rootEl.querySelector('#yb-bus-search')?.addEventListener('click', runBusSearch);
  rootEl.querySelector('[data-gate-retry]')?.addEventListener('click', runBusSearch);

  rootEl.querySelector('#yb-bus-ac')?.addEventListener('change', e => { busState.acFilter = e.target.value; if (busState.onChanged) busState.onChanged(); });
  rootEl.querySelector('#yb-bus-sort')?.addEventListener('change', e => { busState.sortBy = e.target.value; if (busState.onChanged) busState.onChanged(); });
  rootEl.querySelector('#yb-bus-reset')?.addEventListener('click', () => {
    busState.acFilter = 'all';
    if (busState.onChanged) busState.onChanged();
  });
  rootEl.querySelectorAll('[data-book-bus]').forEach(btn => {
    btn.addEventListener('click', () => {
      const snap = busState.gate.snapshot;
      if (!snap) return;
      const bus = busState.gate.results.find(x => x.id === btn.getAttribute('data-book-bus'));
      if (!bus) return;
      busState.modal = {
        bus,
        snap,
        selectedSeats: [],
        boardingPoint: bus.boardingPoints[0],
        droppingPoint: bus.droppingPoints[0],
        paxName: '',
        phone: '',
        payMethod: 'upi',
        upiVpa: 'aarav@okicici',
        cardNumber: '',
        cardExpiry: '',
        cardCvv: '',
        netBank: BOOKING_CONFIG.netBankingBanks[0],
        err: '',
        ticket: null,
      };
      renderBusModal();
    });
  });
}
