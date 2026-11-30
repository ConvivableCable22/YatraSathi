import { formatCurrency, escapeHtml } from '../shared/currency.js';
import { getTodayISTDateString, validatePassengerId } from '../shared/validators.js';
import { showToast, renderMockPaymentFields, validateAndSummarizePayment } from '../shared/ui.js';
import { getWallet, debitWallet } from '../flightService.js';
import { BOOKING_CONFIG } from '../config.js';
import { TRAINS_CONFIG } from './config.js';
import { getStations, searchStations, searchTrains, calculateTrainFare, bookTrainTicket } from './trainService.js';

const trainState = {
  from: 'NDLS',
  to: 'JP',
  date: getTodayISTDateString(2),
  trainClass: 'ALL',
  quota: 'GN',
  passengers: 1,
  error: '',
  modal: null,
  onChanged: null,
};

export function renderTrainsSection(opts = {}) {
  trainState.onChanged = opts.onChanged || null;
  const stations = getStations();
  const today = getTodayISTDateString(0);
  const results = searchTrains({
    from: trainState.from,
    to: trainState.to,
    date: trainState.date,
    trainClass: trainState.trainClass,
    quota: trainState.quota,
  });

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="yb-search-sticky" role="search" aria-label="Train search">
        <div class="yb-trip-type-row">
          <strong>Indian Railways Search (IRCTC-style Demo)</strong>
          <span class="yb-ist-note">Times in IST · Fares in INR</span>
        </div>
        <div class="yb-search-grid one-way">
          <div class="yb-field">
            <label for="yt-from">From Station</label>
            <select id="yt-from" class="yb-select">
              ${stations.map(s => `<option value="${s.code}" ${trainState.from === s.code ? 'selected' : ''}>${escapeHtml(s.city)} (${s.code})</option>`).join('')}
            </select>
          </div>
          <button type="button" class="yb-swap-btn" id="yt-swap" aria-label="Swap stations">⇄</button>
          <div class="yb-field">
            <label for="yt-to">To Station</label>
            <select id="yt-to" class="yb-select">
              ${stations.map(s => `<option value="${s.code}" ${trainState.to === s.code ? 'selected' : ''}>${escapeHtml(s.city)} (${s.code})</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label for="yt-date">Journey Date</label>
            <input id="yt-date" class="yb-input" type="date" min="${today}" value="${escapeHtml(trainState.date)}" />
          </div>
          <div class="yb-field">
            <label for="yt-quota">Quota &amp; Class</label>
            <div style="display:flex; gap:6px;">
              <select id="yt-quota" class="yb-select">
                ${TRAINS_CONFIG.quotas.map(q => `<option value="${q.id}" ${trainState.quota === q.id ? 'selected' : ''}>${escapeHtml(q.label)}</option>`).join('')}
              </select>
              <select id="yt-class" class="yb-select">
                <option value="ALL">All Classes</option>
                ${TRAINS_CONFIG.classes.map(c => `<option value="${c.id}" ${trainState.trainClass === c.id ? 'selected' : ''}>${c.id}</option>`).join('')}
              </select>
            </div>
          </div>
          <button type="button" class="btn btn-primary" id="yt-search-btn" style="min-height:44px;">Search Trains</button>
        </div>
        ${trainState.error ? `<div class="yb-error-banner" role="alert">${escapeHtml(trainState.error)}</div>` : ''}
      </div>

      <h2 class="yb-results-count">Trains (${results.length}) · ${escapeHtml(trainState.from)} → ${escapeHtml(trainState.to)}</h2>
      ${results.length ? results.map(tr => `
        <article class="yb-breakdown-box" data-train-card="${escapeHtml(tr.id)}">
          <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:10px; align-items:center;">
            <div>
              <strong style="font-family:var(--font-display); font-size:1.1rem;">${escapeHtml(tr.number)} · ${escapeHtml(tr.name)}</strong>
              <div class="yb-airport-sub">${escapeHtml(tr.from)} ${escapeHtml(tr.depTime)} IST → ${escapeHtml(tr.to)} ${escapeHtml(tr.arrTime)} IST · ${escapeHtml(tr.duration)}</div>
            </div>
            <span class="yb-chip">${escapeHtml(trainState.quota)} Quota</span>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:10px; margin-top:6px;">
            ${tr.classOptions.map(opt => {
              const badgeStyle = opt.status === 'Available'
                ? 'color:var(--color-state-success);'
                : opt.status === 'RAC'
                  ? 'color:var(--color-state-warning);'
                  : 'color:var(--color-state-error);';
              return `
                <button type="button" class="yb-tier-card" style="min-width:140px; padding:10px;" data-book-train="${escapeHtml(tr.id)}" data-train-cls="${escapeHtml(opt.classId)}">
                  <div style="display:flex; justify-content:space-between; width:100%;">
                    <strong>${escapeHtml(opt.classId)}</strong>
                    <strong>${formatCurrency(opt.baseFareINR)}</strong>
                  </div>
                  <div class="yb-airport-sub" style="${badgeStyle} font-weight:700;">${escapeHtml(opt.status)} (${opt.count})</div>
                </button>
              `;
            }).join('')}
          </div>
        </article>
      `).join('') : `
        <div class="yb-empty-state">
          <h3 style="margin:0; font-family:var(--font-display);">No direct trains found</h3>
          <p style="margin:0; color:var(--color-text-secondary);">Try popular corridors like NDLS → JP, NDLS → MMCT, MAS → SBC, or NDLS → BSB.</p>
        </div>
      `}
    </div>
  `;
}

function renderTrainModal() {
  let host = document.getElementById('yt-modal-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yt-modal-host';
    document.body.appendChild(host);
  }
  const m = trainState.modal;
  if (!m) { host.innerHTML = ''; return; }

  const bd = calculateTrainFare({ baseFareINR: m.opt.baseFareINR, classId: m.opt.classId, passengers: 1 });
  const wallet = getWallet();

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Book Train Ticket">
      <div class="yb-modal" style="width:min(680px, 100%);">
        <div class="yb-modal-header">
          <div>
            <strong style="font-family:var(--font-display);">${escapeHtml(m.train.number)} ${escapeHtml(m.train.name)} (${escapeHtml(m.opt.classId)})</strong>
            <div class="yb-airport-sub">${escapeHtml(m.train.from)} → ${escapeHtml(m.train.to)} · ${escapeHtml(trainState.date)} · ${escapeHtml(m.opt.status)}</div>
          </div>
          <button type="button" class="btn btn-secondary" id="yt-modal-close" style="min-height:34px;">Close</button>
        </div>
        <div class="yb-modal-body">
          ${m.ticket ? `
            <div style="text-align:center;">
              <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">Train Ticket Confirmed</span>
              <h3 style="font-family:var(--font-display); margin:8px 0;">PNR: ${escapeHtml(m.ticket.pnr)}</h3>
              <p class="yb-airport-sub">${escapeHtml(m.ticket.passengers[0].fullName)} · Berth: ${escapeHtml(m.berthPref)} · Saved to My Trips</p>
            </div>
          ` : `
            <div class="yb-form-grid">
              <div class="yb-field">
                <label for="yt-pax-name">Passenger Name</label>
                <input id="yt-pax-name" class="yb-input" type="text" value="${escapeHtml(m.paxName)}" placeholder="Full name as on ID" />
              </div>
              <div class="yb-field">
                <label for="yt-pax-berth">Berth Preference</label>
                <select id="yt-pax-berth" class="yb-select">
                  ${TRAINS_CONFIG.berthPreferences.map(b => `<option value="${b}" ${m.berthPref === b ? 'selected' : ''}>${b}</option>`).join('')}
                </select>
              </div>
              <div class="yb-field">
                <label for="yt-pax-idtype">ID Type</label>
                <select id="yt-pax-idtype" class="yb-select">
                  ${['Aadhaar', 'Passport', 'Driving Licence', 'Voter ID'].map(id => `<option value="${id}" ${m.idType === id ? 'selected' : ''}>${id}</option>`).join('')}
                </select>
              </div>
              <div class="yb-field">
                <label for="yt-pax-idnum">ID Number</label>
                <input id="yt-pax-idnum" class="yb-input" type="text" value="${escapeHtml(m.idNumber)}" placeholder="12-digit Aadhaar or ID" />
              </div>
            </div>

            <div class="yb-breakdown-box">
              <div class="yb-breakdown-row"><span>Base Fare (${escapeHtml(m.opt.classId)})</span><span>${formatCurrency(bd.baseFare)}</span></div>
              <div class="yb-breakdown-row"><span>IRCTC Convenience Fee</span><span>${formatCurrency(bd.convenienceFee)}</span></div>
              <div class="yb-breakdown-row"><span>GST (${bd.gstRatePct}%)</span><span>${formatCurrency(bd.gstAmount)}</span></div>
              <div class="yb-breakdown-row total"><span>Total Payable</span><span>${formatCurrency(bd.total)}</span></div>
            </div>

            <div class="yb-pill-group">
              ${['upi', 'card', 'netbanking', 'wallet'].map(pm => `<button type="button" class="yb-pill-btn ${m.payMethod === pm ? 'active' : ''}" data-yt-pm="${pm}">${pm.toUpperCase()}</button>`).join('')}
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
            ${m.err ? `<div class="yb-error-banner" role="alert">${escapeHtml(m.err)}</div>` : ''}
          `}
        </div>
        <div class="yb-modal-footer">
          <span></span>
          ${m.ticket
            ? `<button type="button" class="btn btn-primary" id="yt-modal-done">Done</button>`
            : `<button type="button" class="btn btn-primary" id="yt-pay-btn">Pay ${formatCurrency(bd.total)} &amp; Book →</button>`}
        </div>
      </div>
    </div>
  `;

  const close = () => { trainState.modal = null; renderTrainModal(); };
  host.querySelector('#yt-modal-close')?.addEventListener('click', close);
  host.querySelector('#yt-modal-done')?.addEventListener('click', close);
  host.querySelector('#yt-pax-name')?.addEventListener('input', e => { m.paxName = e.target.value; });
  host.querySelector('#yt-pax-berth')?.addEventListener('change', e => { m.berthPref = e.target.value; });
  host.querySelector('#yt-pax-idtype')?.addEventListener('change', e => { m.idType = e.target.value; });
  host.querySelector('#yt-pax-idnum')?.addEventListener('input', e => { m.idNumber = e.target.value; });
  host.querySelectorAll('[data-yt-pm]').forEach(b => b.addEventListener('click', () => { m.payMethod = b.getAttribute('data-yt-pm'); m.err = ''; renderTrainModal(); }));
  host.querySelector('#yb-upi-vpa')?.addEventListener('input', e => { m.upiVpa = e.target.value; });
  host.querySelector('#yb-card-num')?.addEventListener('input', e => { m.cardNumber = e.target.value; });
  host.querySelector('#yb-card-exp')?.addEventListener('input', e => { m.cardExpiry = e.target.value; });
  host.querySelector('#yb-card-cvv')?.addEventListener('input', e => { m.cardCvv = e.target.value; });
  host.querySelector('#yb-netbank')?.addEventListener('change', e => { m.netBank = e.target.value; });

  host.querySelector('#yt-pay-btn')?.addEventListener('click', () => {
    if (!m.paxName.trim()) { m.err = 'Enter passenger name.'; renderTrainModal(); return; }
    const idCheck = validatePassengerId(m.idType, m.idNumber, false);
    if (!idCheck.valid) { m.err = idCheck.message; renderTrainModal(); return; }
    const payRes = validateAndSummarizePayment(m);
    if (!payRes.ok) { m.err = payRes.message; renderTrainModal(); return; }
    if (m.payMethod === 'wallet') {
      const deb = debitWallet(bd.total, `Train ${m.train.number}`, 'train');
      if (!deb.ok) { m.err = deb.message; renderTrainModal(); return; }
    }
    m.ticket = bookTrainTicket({
      train: m.train,
      classId: m.opt.classId,
      quota: trainState.quota,
      date: trainState.date,
      passengers: [{ fullName: m.paxName.trim(), idType: m.idType, idNumber: m.idNumber.trim() }],
      berthPref: m.berthPref,
      breakdown: bd,
      paymentSummary: payRes.summary,
    });
    showToast(`Train ticket confirmed! PNR ${m.ticket.pnr}`);
    if (typeof trainState.onChanged === 'function') trainState.onChanged();
    renderTrainModal();
  });
}

export function bindTrainsEvents(rootEl) {
  if (!rootEl) return;
  rootEl.querySelector('#yt-swap')?.addEventListener('click', () => {
    [trainState.from, trainState.to] = [trainState.to, trainState.from];
    if (trainState.onChanged) trainState.onChanged();
  });
  rootEl.querySelector('#yt-search-btn')?.addEventListener('click', () => {
    trainState.from = rootEl.querySelector('#yt-from')?.value || 'NDLS';
    trainState.to = rootEl.querySelector('#yt-to')?.value || 'JP';
    trainState.date = rootEl.querySelector('#yt-date')?.value || getTodayISTDateString(2);
    trainState.quota = rootEl.querySelector('#yt-quota')?.value || 'GN';
    trainState.trainClass = rootEl.querySelector('#yt-class')?.value || 'ALL';
    trainState.error = trainState.from === trainState.to ? 'Origin and destination stations cannot be the same.' : '';
    if (trainState.onChanged) trainState.onChanged();
  });
  rootEl.querySelectorAll('[data-book-train]').forEach(btn => {
    btn.addEventListener('click', () => {
      const trId = btn.getAttribute('data-book-train');
      const clsId = btn.getAttribute('data-train-cls');
      const tr = searchTrains({ from: trainState.from, to: trainState.to, date: trainState.date, quota: trainState.quota }).find(x => x.id === trId);
      const opt = tr?.classOptions.find(c => c.classId === clsId);
      if (!tr || !opt) return;
      trainState.modal = {
        train: tr,
        opt,
        paxName: '',
        berthPref: 'Lower',
        idType: 'Aadhaar',
        idNumber: '',
        payMethod: 'upi',
        upiVpa: 'aarav@okicici',
        cardNumber: '',
        cardExpiry: '',
        cardCvv: '',
        netBank: BOOKING_CONFIG.netBankingBanks[0],
        err: '',
        ticket: null,
      };
      renderTrainModal();
    });
  });
}
