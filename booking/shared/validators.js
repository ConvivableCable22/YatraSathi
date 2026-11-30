/**
 * Shared Date, Hold Timer, Payment & Passenger ID Validators
 */

export function getTodayISTDateString(offsetDays = 0) {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000 + offsetDays * 86400000;
  const d = new Date(istMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeHoldRemaining(expiresAtMs, nowMs = Date.now()) {
  const diffSec = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    secondsLeft: diffSec,
    expired: diffSec <= 0,
    formatted: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
  };
}

export function validateLuhn(cardNumber) {
  const digits = String(cardNumber || '').replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = Number(digits[i]);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function detectCardBrand(cardNumber) {
  const digits = String(cardNumber || '').replace(/\D/g, '');
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^(60|6521|6522)/.test(digits)) return 'RuPay';
  if (/^3[47]/.test(digits)) return 'Amex';
  return 'Card';
}

export function validateCardExpiry(mmYy, nowDate = new Date()) {
  const match = /^(\d{2})\/(\d{2})$/.exec(String(mmYy || '').trim());
  if (!match) return false;
  const month = Number(match[1]);
  const year = 2000 + Number(match[2]);
  if (month < 1 || month > 12) return false;
  const curYear = nowDate.getFullYear();
  const curMonth = nowDate.getMonth() + 1;
  return year > curYear || (year === curYear && month >= curMonth);
}

export function validateCvv(cvv, cardNumber = '') {
  const clean = String(cvv || '').trim();
  const brand = detectCardBrand(cardNumber);
  if (brand === 'Amex') return /^\d{4}$/.test(clean);
  return /^\d{3,4}$/.test(clean);
}

export function validateUpiVpa(vpa) {
  return /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9]{2,32}$/.test(String(vpa || '').trim());
}

export function validatePassengerId(idType, idNumber, isInternational = false, passportExpiry = '', travelDate = '') {
  const val = String(idNumber || '').trim().toUpperCase();
  if (isInternational && idType !== 'Passport') {
    return { valid: false, message: 'Passport is required for international flights.' };
  }
  if (!val) {
    return { valid: false, message: 'ID number is required.' };
  }
  if (idType === 'Aadhaar') {
    const clean = val.replace(/\s+/g, '');
    return /^\d{12}$/.test(clean)
      ? { valid: true }
      : { valid: false, message: 'Enter a valid 12-digit Aadhaar number.' };
  }
  if (idType === 'Passport') {
    if (!/^[A-Z0-9]{6,12}$/.test(val)) {
      return { valid: false, message: 'Enter a valid Passport number (6–12 alphanumeric chars).' };
    }
    if (isInternational) {
      if (!passportExpiry) {
        return { valid: false, message: 'Passport expiry date is required for international travel.' };
      }
      const refDate = travelDate || getTodayISTDateString(0);
      if (passportExpiry <= refDate) {
        return { valid: false, message: 'Passport must be valid beyond your travel date.' };
      }
    }
    return { valid: true };
  }
  if (idType === 'Driving Licence') {
    return /^[A-Z]{2}\d{2}[A-Z0-9]{8,13}$/.test(val.replace(/[\s-]/g, ''))
      ? { valid: true }
      : { valid: false, message: 'Enter a valid Driving Licence (e.g. KA0120200012345).' };
  }
  if (idType === 'Voter ID') {
    return /^[A-Z]{3}\d{7}$/.test(val)
      ? { valid: true }
      : { valid: false, message: 'Enter a valid Voter ID (e.g. ABC1234567).' };
  }
  return { valid: true };
}
