import { formatCurrency, escapeHtml as esc } from '../shared/currency.js';
import { getTodayISTDateString } from '../shared/validators.js';
import { showToast, renderMockPaymentFields, validateAndSummarizePayment } from '../shared/ui.js';
import { getWallet, debitWallet } from '../flightService.js';
import { BOOKING_CONFIG } from '../config.js';
import { CABS_CONFIG } from './config.js';
import { estimateDistanceKm, calculateCabFare, bookCabRide } from './cabService.js';

const cabState = {
  tripMode: 'one-way', // 'one-way' | 'round-trip' | 'hourly'
  pickup: CABS_CONFIG.presets[0].pickup,
  drop: CABS_CONFIG.presets[0].drop,
  date: getTodayISTDateString(1),
  time: '09:00',
  hours: 4,
  error: '',
  modal: null,
  onChanged: null,
  onJumpTaxiExperts: null,
};

export function renderCabsSection(opts = {}) {
  cabState.onChanged = opts.onChanged || null;
  cabState.onJumpTaxiExperts = opts.onJumpTaxiExperts || null;
  const today = getTodayISTDateString(0);
  const distanceKm = estimateDistanceKm(cabState.pickup, cabState.drop);

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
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
          <span class="yb-ist-note">${cabState.tripMode === 'hourly' ? `${cabState.hours} hr package` : `Est. distance: ${distanceKm} km`} · Times in IST</span>
        </div>

        <div class="yb-search-grid one-way">
          <div class="yb-field">
            <label for="yc-pickup">Pickup Location</label>
            <input id="yc-pickup" class="yb-input" type="text" list="yc-pickup-list" value="${esc(cabState.pickup)}" />
            <datalist id="yc-pickup-list">
              ${CABS_CONFIG.presets.map(p => `<option value="${esc(p.pickup)}"></option>`).join('')}
            </datalist>
          </div>
          <div></div>
          <div class="yb-field">
            <label for="yc-drop">${cabState.tripMode === 'hourly' ? 'City / Area' : 'Drop Location'}</label>
            <input id="yc-drop" class="yb-input" type="text" list="yc-drop-list" value="${esc(cabState.drop)}" />
            <datalist id="yc-drop-list">
              ${CABS_CONFIG.presets.map(p => `<option value="${esc(p.drop)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="yb-field">
            <label for="yc-date">Pickup Date</label>
            <input id="yc-date" class="yb-input" type="date" min="${today}" value="${esc(cabState.date)}" />
          </div>
          <div class="yb-field">
            <label for="yc-time">${cabState.tripMode === 'hourly' ? 'Time & Hours' : 'Pickup Time (IST)'}</label>
            <div style="display:flex; gap:6px;">
              <input id="yc-time" class="yb-input" type="time" value="${esc(cabState.time)}" />
              ${cabState.tripMode === 'hourly' ? `<input id="yc-hours" class="yb-input" type="number" min="2" max="12" value="${cabState.hours}" style="max-width:74px;" />` : ''}
            </div>
          </div>
          <button type="button" class="btn btn-primary" id="yc-search-btn" style="min-height:44px;">Update Fares</button>
        </div>
        ${cabState.error ? `<div class="yb-error-banner" role="alert">${esc(cabState.error)}</div>` : ''}
      </div>

      <h2 class="yb-results-count">Available Vehicles (${CABS_CONFIG.vehicles.length})</h2>
      ${CABS_CONFIG.vehicles.map(v => {
        const fare = calculateCabFare({ vehicleId: v.id, tripMode: cabState.tripMode, distanceKm, hours: cabState.hours });
        return `
          <article class="yb-flight-card" data-cab-card="${v.id}">
            <div>
              <strong style="font-family:var(--font-display);">${esc(v.name)}</strong>
              <div class="yb-airport-sub">Up to ${v.seats} seats · AC · Verified driver</div>
            </div>
            <div class="yb-airport-sub">
              Formula: ${formatCurrency(v.baseFareINR)} base + ${cabState.tripMode === 'hourly' ? `${formatCurrency(v.hourlyINR)}/hr` : `${formatCurrency(v.perKmINR)}/km`} + 5% GST
            </div>
            <div class="yb-price-col">
              <div class="yb-price-big">${formatCurrency(fare.total)}</div>
              <div class="yb-airport-sub">incl. 5% GST</div>
              <button type="button" class="btn btn-primary" data-book-cab="${v.id}">Book Cab →</button>
            </div>
          </article>
        `;
      }).join('')}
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

  const distanceKm = estimateDistanceKm(cabState.pickup, cabState.drop);
  const bd = calculateCabFare({ vehicleId: m.vehicleId, tripMode: cabState.tripMode, distanceKm, hours: cabState.hours });
  const wallet = getWallet();

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm Cab Booking">
      <div class="yb-modal" style="width:min(620px, 100%);">
        <div class="yb-modal-header">
          <div>
            <strong style="font-family:var(--font-display);">${esc(bd.vehicle.name)}</strong>
            <div class="yb-airport-sub">${esc(cabState.pickup)} → ${esc(cabState.drop)} · ${esc(cabState.date)} ${esc(cabState.time)} IST</div>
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
      const deb = debitWallet(bd.total, `Cab ${cabState.pickup}→${cabState.drop}`, 'cab');
      if (!deb.ok) { m.err = deb.message; renderCabModal(); return; }
    }
    m.ticket = bookCabRide({
      pickup: cabState.pickup,
      drop: cabState.drop,
      date: cabState.date,
      time: cabState.time,
      tripMode: cabState.tripMode,
      vehicle: bd.vehicle,
      distanceKm,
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
  rootEl.querySelector('#yc-jump-taxi-expert')?.addEventListener('click', () => {
    if (typeof cabState.onJumpTaxiExperts === 'function') cabState.onJumpTaxiExperts();
  });
  rootEl.querySelectorAll('[data-yc-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      cabState.tripMode = btn.getAttribute('data-yc-mode');
      if (cabState.onChanged) cabState.onChanged();
    });
  });
  rootEl.querySelector('#yc-search-btn')?.addEventListener('click', () => {
    cabState.pickup = rootEl.querySelector('#yc-pickup')?.value.trim() || '';
    cabState.drop = rootEl.querySelector('#yc-drop')?.value.trim() || '';
    cabState.date = rootEl.querySelector('#yc-date')?.value || getTodayISTDateString(1);
    cabState.time = rootEl.querySelector('#yc-time')?.value || '09:00';
    cabState.hours = Number(rootEl.querySelector('#yc-hours')?.value || 4);
    cabState.error = (!cabState.pickup || !cabState.drop) ? 'Pickup and drop locations are required.' : '';
    if (cabState.onChanged) cabState.onChanged();
  });
  rootEl.querySelectorAll('[data-book-cab]').forEach(btn => {
    btn.addEventListener('click', () => {
      cabState.modal = {
        vehicleId: btn.getAttribute('data-book-cab'),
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
