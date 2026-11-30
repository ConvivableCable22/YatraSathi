import { formatCurrency, escapeHtml as esc } from '../shared/currency.js';
import { getTodayISTDateString } from '../shared/validators.js';
import { showToast, renderMockPaymentFields, validateAndSummarizePayment } from '../shared/ui.js';
import { getWallet, debitWallet } from '../flightService.js';
import { BOOKING_CONFIG } from '../config.js';
import { HOTELS_CONFIG } from './config.js';
import { getNightsCount, searchHotels, calculateHotelFare, bookHotelStay } from './hotelService.js';

const hotelState = {
  city: 'Jaipur',
  checkIn: getTodayISTDateString(2),
  checkOut: getTodayISTDateString(4),
  guests: 2,
  rooms: 1,
  stars: 0,
  maxPrice: 15000,
  minRating: 0,
  amenity: 'All',
  sortBy: 'recommended',
  error: '',
  modal: null,
  onChanged: null,
};

export function renderHotelsSection(opts = {}) {
  hotelState.onChanged = opts.onChanged || null;
  const today = getTodayISTDateString(0);
  const nights = getNightsCount(hotelState.checkIn, hotelState.checkOut);
  const results = searchHotels(hotelState);

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="yb-search-sticky" role="search" aria-label="Hotel search">
        <div class="yb-search-grid one-way">
          <div class="yb-field">
            <label for="yh-city">City</label>
            <select id="yh-city" class="yb-select">
              ${HOTELS_CONFIG.cities.map(c => `<option value="${esc(c)}" ${hotelState.city === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div></div>
          <div class="yb-field">
            <label for="yh-checkin">Check-in</label>
            <input id="yh-checkin" class="yb-input" type="date" min="${today}" value="${esc(hotelState.checkIn)}" />
          </div>
          <div class="yb-field">
            <label for="yh-checkout">Check-out</label>
            <input id="yh-checkout" class="yb-input" type="date" min="${esc(hotelState.checkIn)}" value="${esc(hotelState.checkOut)}" />
          </div>
          <div class="yb-field">
            <label for="yh-guests">Guests &amp; Rooms</label>
            <div style="display:flex; gap:6px;">
              <input id="yh-guests" class="yb-input" type="number" min="1" max="8" value="${hotelState.guests}" title="Guests" />
              <input id="yh-rooms" class="yb-input" type="number" min="1" max="4" value="${hotelState.rooms}" title="Rooms" />
            </div>
          </div>
          <button type="button" class="btn btn-primary" id="yh-search-btn" style="min-height:44px;">Search Hotels</button>
        </div>
        ${hotelState.error ? `<div class="yb-error-banner" role="alert">${esc(hotelState.error)}</div>` : ''}
      </div>

      <div class="yb-results-toolbar">
        <h2 class="yb-results-count">Hotels (${results.length}) · ${esc(hotelState.city)} (${nights} night${nights > 1 ? 's' : ''})</h2>
        <div class="yb-toolbar-actions">
          <select id="yh-stars" class="yb-select" style="width:auto; min-height:38px;">
            <option value="0" ${hotelState.stars === 0 ? 'selected' : ''}>All Stars</option>
            <option value="4" ${hotelState.stars === 4 ? 'selected' : ''}>4★ &amp; 5★</option>
            <option value="5" ${hotelState.stars === 5 ? 'selected' : ''}>5★ Only</option>
          </select>
          <select id="yh-amenity" class="yb-select" style="width:auto; min-height:38px;">
            <option value="All">All Amenities</option>
            ${HOTELS_CONFIG.amenities.map(a => `<option value="${esc(a)}" ${hotelState.amenity === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
          </select>
          <select id="yh-sort" class="yb-select" style="width:auto; min-height:38px;">
            <option value="recommended" ${hotelState.sortBy === 'recommended' ? 'selected' : ''}>Recommended</option>
            <option value="cheapest" ${hotelState.sortBy === 'cheapest' ? 'selected' : ''}>Lowest Price</option>
            <option value="rating" ${hotelState.sortBy === 'rating' ? 'selected' : ''}>Top Rated</option>
          </select>
        </div>
      </div>

      ${results.length ? results.map(h => `
        <article class="yb-flight-card" data-hotel-card="${esc(h.id)}">
          <div>
            <strong style="font-family:var(--font-display); font-size:1.05rem;">${esc(h.name)}</strong>
            <div class="yb-airport-sub">${esc(h.area)}, ${esc(h.city)} · ${h.stars}★ · ★ ${h.rating} (${h.reviewCount})</div>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:6px;">
            ${h.amenities.map(a => `<span class="yb-chip">${esc(a)}</span>`).join('')}
          </div>
          <div class="yb-price-col">
            <div class="yb-price-big">${formatCurrency(h.rooms[0].pricePerNightINR)}</div>
            <div class="yb-airport-sub">per night + GST · Free cancel</div>
            <button type="button" class="btn btn-primary" data-book-hotel="${esc(h.id)}">Choose Room →</button>
          </div>
        </article>
      `).join('') : `
        <div class="yb-empty-state">
          <h3 style="margin:0; font-family:var(--font-display);">No hotels match your filters</h3>
          <p style="margin:0; color:var(--color-text-secondary);">Try clearing star/amenity filters or switching to Jaipur, New Delhi, or Goa.</p>
        </div>
      `}
    </div>
  `;
}

function renderHotelModal() {
  let host = document.getElementById('yh-modal-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yh-modal-host';
    document.body.appendChild(host);
  }
  const m = hotelState.modal;
  if (!m) { host.innerHTML = ''; return; }

  const nights = getNightsCount(hotelState.checkIn, hotelState.checkOut);
  const room = m.hotel.rooms.find(r => r.id === m.roomId) || m.hotel.rooms[0];
  const bd = calculateHotelFare({ pricePerNightINR: room.pricePerNightINR, nights, rooms: hotelState.rooms });
  const wallet = getWallet();

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Book Hotel Room">
      <div class="yb-modal" style="width:min(680px, 100%);">
        <div class="yb-modal-header">
          <div>
            <strong style="font-family:var(--font-display);">${esc(m.hotel.name)} (${m.hotel.stars}★)</strong>
            <div class="yb-airport-sub">${esc(hotelState.checkIn)} to ${esc(hotelState.checkOut)} · ${nights} night(s), ${hotelState.rooms} room(s)</div>
          </div>
          <button type="button" class="btn btn-secondary" id="yh-close" style="min-height:34px;">Close</button>
        </div>
        <div class="yb-modal-body">
          ${m.ticket ? `
            <div style="text-align:center;">
              <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">Hotel Booking Confirmed</span>
              <h3 style="font-family:var(--font-display); margin:8px 0;">Booking ID: ${esc(m.ticket.pnr)}</h3>
              <p class="yb-airport-sub">${esc(room.name)} · Free cancellation before ${esc(hotelState.checkIn)} · Saved to My Trips</p>
            </div>
          ` : `
            <div class="yb-field">
              <label for="yh-room-sel">Select Room Type</label>
              <select id="yh-room-sel" class="yb-select">
                ${m.hotel.rooms.map(r => `<option value="${r.id}" ${m.roomId === r.id ? 'selected' : ''}>${esc(r.name)} — ${formatCurrency(r.pricePerNightINR)}/night (${esc(r.mealPlan)})</option>`).join('')}
              </select>
            </div>
            <div class="yb-field">
              <label for="yh-guest-name">Primary Guest Name</label>
              <input id="yh-guest-name" class="yb-input" type="text" value="${esc(m.guestName)}" placeholder="Full name as on ID" />
            </div>
            <div class="yb-breakdown-box">
              <div class="yb-breakdown-row"><span>Room Tariff (${nights}n × ${hotelState.rooms}r)</span><span>${formatCurrency(bd.baseFare)}</span></div>
              <div class="yb-breakdown-row"><span>Hotel GST (${bd.gstRatePct}%)</span><span>${formatCurrency(bd.gstAmount)}</span></div>
              <div class="yb-breakdown-row total"><span>Total Payable</span><span>${formatCurrency(bd.total)}</span></div>
              <div class="yb-airport-sub">Free cancellation up to ${HOTELS_CONFIG.freeCancelHoursBeforeCheckIn}h before check-in.</div>
            </div>
            <div class="yb-pill-group">
              ${['upi', 'card', 'netbanking', 'wallet'].map(pm => `<button type="button" class="yb-pill-btn ${m.payMethod === pm ? 'active' : ''}" data-yh-pm="${pm}">${pm.toUpperCase()}</button>`).join('')}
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
            ? `<button type="button" class="btn btn-primary" id="yh-done">Done</button>`
            : `<button type="button" class="btn btn-primary" id="yh-pay">Pay ${formatCurrency(bd.total)} &amp; Book →</button>`}
        </div>
      </div>
    </div>
  `;

  const close = () => { hotelState.modal = null; renderHotelModal(); };
  host.querySelector('#yh-close')?.addEventListener('click', close);
  host.querySelector('#yh-done')?.addEventListener('click', close);
  host.querySelector('#yh-room-sel')?.addEventListener('change', e => { m.roomId = e.target.value; renderHotelModal(); });
  host.querySelector('#yh-guest-name')?.addEventListener('input', e => { m.guestName = e.target.value; });
  host.querySelectorAll('[data-yh-pm]').forEach(b => b.addEventListener('click', () => { m.payMethod = b.getAttribute('data-yh-pm'); m.err = ''; renderHotelModal(); }));
  host.querySelector('#yb-upi-vpa')?.addEventListener('input', e => { m.upiVpa = e.target.value; });
  host.querySelector('#yb-card-num')?.addEventListener('input', e => { m.cardNumber = e.target.value; });
  host.querySelector('#yb-card-exp')?.addEventListener('input', e => { m.cardExpiry = e.target.value; });
  host.querySelector('#yb-card-cvv')?.addEventListener('input', e => { m.cardCvv = e.target.value; });
  host.querySelector('#yb-netbank')?.addEventListener('change', e => { m.netBank = e.target.value; });

  host.querySelector('#yh-pay')?.addEventListener('click', () => {
    if (!m.guestName.trim()) { m.err = 'Enter primary guest name.'; renderHotelModal(); return; }
    const payRes = validateAndSummarizePayment(m);
    if (!payRes.ok) { m.err = payRes.message; renderHotelModal(); return; }
    if (m.payMethod === 'wallet') {
      const deb = debitWallet(bd.total, `Hotel ${m.hotel.name}`, 'hotel');
      if (!deb.ok) { m.err = deb.message; renderHotelModal(); return; }
    }
    m.ticket = bookHotelStay({
      hotel: m.hotel,
      room,
      checkIn: hotelState.checkIn,
      checkOut: hotelState.checkOut,
      guests: hotelState.guests,
      rooms: hotelState.rooms,
      guestName: m.guestName.trim(),
      breakdown: bd,
      paymentSummary: payRes.summary,
    });
    showToast(`Hotel booked! ID ${m.ticket.pnr}`);
    if (hotelState.onChanged) hotelState.onChanged();
    renderHotelModal();
  });
}

export function bindHotelsEvents(rootEl) {
  if (!rootEl) return;
  rootEl.querySelector('#yh-search-btn')?.addEventListener('click', () => {
    hotelState.city = rootEl.querySelector('#yh-city')?.value || 'Jaipur';
    hotelState.checkIn = rootEl.querySelector('#yh-checkin')?.value || getTodayISTDateString(2);
    hotelState.checkOut = rootEl.querySelector('#yh-checkout')?.value || getTodayISTDateString(4);
    hotelState.guests = Number(rootEl.querySelector('#yh-guests')?.value || 2);
    hotelState.rooms = Number(rootEl.querySelector('#yh-rooms')?.value || 1);
    hotelState.error = hotelState.checkOut <= hotelState.checkIn ? 'Check-out date must be after check-in date.' : '';
    if (hotelState.onChanged) hotelState.onChanged();
  });
  rootEl.querySelector('#yh-stars')?.addEventListener('change', e => { hotelState.stars = Number(e.target.value); if (hotelState.onChanged) hotelState.onChanged(); });
  rootEl.querySelector('#yh-amenity')?.addEventListener('change', e => { hotelState.amenity = e.target.value; if (hotelState.onChanged) hotelState.onChanged(); });
  rootEl.querySelector('#yh-sort')?.addEventListener('change', e => { hotelState.sortBy = e.target.value; if (hotelState.onChanged) hotelState.onChanged(); });
  rootEl.querySelectorAll('[data-book-hotel]').forEach(btn => {
    btn.addEventListener('click', () => {
      const hotel = searchHotels(hotelState).find(h => h.id === btn.getAttribute('data-book-hotel'));
      if (!hotel) return;
      hotelState.modal = {
        hotel,
        roomId: hotel.rooms[0].id,
        guestName: '',
        payMethod: 'upi',
        upiVpa: 'aarav@okicici',
        cardNumber: '',
        cardExpiry: '',
        cardCvv: '',
        netBank: BOOKING_CONFIG.netBankingBanks[0],
        err: '',
        ticket: null,
      };
      renderHotelModal();
    });
  });
}
