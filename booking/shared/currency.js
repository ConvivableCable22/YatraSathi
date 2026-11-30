import { BOOKING_CONFIG } from '../config.js';

export function formatCurrency(amount, options = {}) {
  const value = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  const currency = options.currency || BOOKING_CONFIG.currency || 'INR';
  const locale = options.locale || BOOKING_CONFIG.locale || 'en-IN';
  const showDecimals = Boolean(options.showDecimals);

  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(showDecimals ? value : Math.round(value));
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
