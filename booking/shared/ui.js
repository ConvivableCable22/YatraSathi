import { BOOKING_CONFIG } from '../config.js';
import { formatCurrency, escapeHtml } from './currency.js';
import {
  validateLuhn,
  detectCardBrand,
  validateCardExpiry,
  validateCvv,
  validateUpiVpa,
} from './validators.js';

export function showToast(message) {
  let stack = document.getElementById('yb-toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'yb-toast-stack';
    stack.className = 'yb-toast-stack';
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }
  const el = document.createElement('div');
  el.className = 'yb-toast';
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

export function renderStepperBar(steps, activeStepNum) {
  return `
    <div class="yb-stepper">
      ${steps.map((label, i) => {
        const num = i + 1;
        const cls = activeStepNum === num ? 'active' : (activeStepNum > num ? 'done' : '');
        return `<span class="yb-step-pill ${cls}">${escapeHtml(label)}</span>`;
      }).join('')}
    </div>
  `;
}

export function openConfirmDialog({ title, bodyHtml, confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm }) {
  let host = document.getElementById('yb-confirm-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'yb-confirm-host';
    document.body.appendChild(host);
  }
  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="yb-modal" style="width:min(460px, 100%); max-height:85vh;">
        <div class="yb-modal-header">
          <strong style="font-family:var(--font-display);">${escapeHtml(title)}</strong>
          <button type="button" class="btn btn-secondary" id="yb-cfm-close" style="min-height:34px; padding:4px 10px;">Close</button>
        </div>
        <div class="yb-modal-body">${bodyHtml}</div>
        <div class="yb-modal-footer">
          <button type="button" class="btn btn-secondary" id="yb-cfm-cancel">${escapeHtml(cancelLabel)}</button>
          <button type="button" class="btn btn-primary" id="yb-cfm-ok">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    </div>
  `;
  const close = () => { host.innerHTML = ''; };
  host.querySelector('#yb-cfm-close')?.addEventListener('click', close);
  host.querySelector('#yb-cfm-cancel')?.addEventListener('click', close);
  host.querySelector('#yb-cfm-ok')?.addEventListener('click', () => {
    close();
    if (typeof onConfirm === 'function') onConfirm();
  });
}

export function renderMockPaymentFields({ payMethod, upiVpa, cardNumber, cardExpiry, cardCvv, netBank, walletBalanceINR, totalPayableINR }) {
  if (payMethod === 'upi') {
    return `
      <div class="yb-field">
        <label for="yb-upi-vpa">UPI ID / VPA</label>
        <input id="yb-upi-vpa" class="yb-input" type="text" value="${escapeHtml(upiVpa)}" placeholder="e.g. aarav@okicici" />
        <span class="yb-airport-sub">Mock UPI collect request (format validated).</span>
      </div>
    `;
  }
  if (payMethod === 'card') {
    return `
      <div class="yb-field">
        <label for="yb-card-num">Card Number (${detectCardBrand(cardNumber)})</label>
        <input id="yb-card-num" class="yb-input" type="text" inputmode="numeric" maxlength="19" value="${escapeHtml(cardNumber)}" placeholder="4111 1111 1111 1111" />
      </div>
      <div class="yb-form-grid">
        <div class="yb-field">
          <label for="yb-card-exp">Expiry (MM/YY)</label>
          <input id="yb-card-exp" class="yb-input" type="text" maxlength="5" value="${escapeHtml(cardExpiry)}" placeholder="08/29" />
        </div>
        <div class="yb-field">
          <label for="yb-card-cvv">CVV</label>
          <input id="yb-card-cvv" class="yb-input" type="password" maxlength="4" value="${escapeHtml(cardCvv)}" placeholder="123" />
        </div>
      </div>
      <span class="yb-airport-sub">Luhn, expiry &amp; CVV validated locally. Raw card data is never stored.</span>
    `;
  }
  if (payMethod === 'netbanking') {
    return `
      <div class="yb-field">
        <label for="yb-netbank">Select Bank</label>
        <select id="yb-netbank" class="yb-select">
          ${BOOKING_CONFIG.netBankingBanks.map(b => `<option value="${escapeHtml(b)}" ${netBank === b ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
        </select>
      </div>
    `;
  }
  return `
    <div>
      <strong>YatraSathi Wallet Balance: ${formatCurrency(walletBalanceINR)}</strong>
      <p class="yb-airport-sub" style="margin:4px 0 0;">
        ${walletBalanceINR >= totalPayableINR ? 'Sufficient balance for instant checkout.' : 'Insufficient balance — choose another method or top up in Wallet.'}
      </p>
    </div>
  `;
}

export function validateAndSummarizePayment({ payMethod, upiVpa, cardNumber, cardExpiry, cardCvv, netBank }) {
  if (payMethod === 'upi') {
    if (!validateUpiVpa(upiVpa)) return { ok: false, message: 'Enter a valid UPI ID (e.g. name@okicici).' };
    return { ok: true, summary: `UPI (${upiVpa.trim()})` };
  }
  if (payMethod === 'card') {
    if (!validateLuhn(cardNumber)) return { ok: false, message: 'Enter a valid card number (Luhn check failed).' };
    if (!validateCardExpiry(cardExpiry)) return { ok: false, message: 'Enter a valid future expiry date (MM/YY).' };
    if (!validateCvv(cardCvv, cardNumber)) return { ok: false, message: 'Enter a valid 3 or 4 digit CVV.' };
    const last4 = String(cardNumber).replace(/\D/g, '').slice(-4);
    return { ok: true, summary: `${detectCardBrand(cardNumber)} •••• ${last4}` };
  }
  if (payMethod === 'netbanking') {
    return { ok: true, summary: `Net Banking (${netBank})` };
  }
  return { ok: true, summary: 'YatraSathi Wallet' };
}
