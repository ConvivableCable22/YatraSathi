/* YatraSathi — Reusable <OtpVerify> Component */
(function () {
  'use strict';

  function maskContactClient(val) {
    const s = String(val || '').trim();
    if (!s) return '***';
    if (s.includes('@')) {
      const [u, d] = s.split('@');
      return `${u[0] || '*'}***@${d || ''}`;
    }
    if (s.length <= 4) return '***';
    return `${s.slice(0, 2)}***${s.slice(-2)}`;
  }

  function createOtpVerify(hostEl, options = {}) {
    if (!hostEl) return null;

    const purpose = options.purpose || 'signup_verify';
    const title = options.title || 'Verify your email';
    const otpLength = Number(options.otpLength) === 4 ? 4 : 6;
    const cols = otpLength === 4 ? 2 : 3;
    const contact = options.contact || '';
    const email = options.email || '';
    const onSuccess = typeof options.onSuccess === 'function' ? options.onSuccess : () => {};
    const apiBase = options.apiBase || '';

    const groupHtml = [];
    for (let i = 0; i < otpLength; i++) {
      if (i > 0 && i % cols === 0) {
        groupHtml.push('<span class="ys-otp-group-sep" aria-hidden="true">–</span>');
      }
      groupHtml.push(
        `<input type="text"
                class="ys-otp-digit"
                inputmode="numeric"
                pattern="[0-9]*"
                maxlength="1"
                ${i === 0 ? 'autocomplete="one-time-code"' : 'autocomplete="off"'}
                aria-label="Digit ${i + 1} of ${otpLength}"
                data-otp-idx="${i}">`
      );
    }

    hostEl.innerHTML = `
      <div class="ys-otp-card" data-state="idle" data-otp-length="${otpLength}">
        <h3 class="ys-otp-title">${title}</h3>
        <p class="ys-otp-subtitle">
          Enter the ${otpLength}-digit code we sent to <strong class="ys-otp-dest">${maskContactClient(contact || email)}</strong>
        </p>

        <div class="ys-otp-dev-banner" hidden>
          <span class="ys-otp-dev-text"></span>
          <button type="button" class="ys-otp-dev-fill-btn">Fill</button>
        </div>

        <div class="ys-otp-stage">
          <svg class="ys-otp-wires-svg" aria-hidden="true"></svg>
          <div class="ys-otp-boxes" role="group" aria-label="${otpLength}-digit verification code">
            ${groupHtml.join('')}
          </div>
        </div>

        <div class="ys-otp-error" role="alert" aria-live="assertive"></div>

        <div class="ys-otp-resend-row">
          <span>Didn't receive the code?</span>
          <button type="button" class="ys-otp-resend-btn" disabled>Resend in 25s</button>
        </div>

        <div class="ys-otp-success-panel">
          <div class="ys-otp-success-badge">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="rgba(13,104,76,0.12)"></circle><polyline points="8.5 12.5 11 15 16 9.5"></polyline></svg>
            <span>Verified successfully</span>
          </div>
          <button type="button" class="ys-otp-continue-btn">Continue</button>
        </div>

        <span class="sr-only ys-otp-live" aria-live="polite" aria-atomic="true"></span>
      </div>
    `;

    const cardEl = hostEl.querySelector('.ys-otp-card');
    const destEl = hostEl.querySelector('.ys-otp-dest');
    const devBannerEl = hostEl.querySelector('.ys-otp-dev-banner');
    const devTextEl = hostEl.querySelector('.ys-otp-dev-text');
    const devFillBtn = hostEl.querySelector('.ys-otp-dev-fill-btn');
    const stageEl = hostEl.querySelector('.ys-otp-stage');
    const wiresSvg = hostEl.querySelector('.ys-otp-wires-svg');
    const inputs = Array.from(hostEl.querySelectorAll('.ys-otp-digit'));
    const errorEl = hostEl.querySelector('.ys-otp-error');
    const resendBtn = hostEl.querySelector('.ys-otp-resend-btn');
    const continueBtn = hostEl.querySelector('.ys-otp-continue-btn');
    const liveEl = hostEl.querySelector('.ys-otp-live');

    let resendTimer = null;
    let countdownSec = 0;
    let hourlyLocked = false;
    let verifying = false;
    let verifiedPayload = null;
    let webOtpAbort = null;
    let currentDevCode = '';

    function announce(msg) {
      if (liveEl) liveEl.textContent = msg;
    }

    function setError(msg, shake = false) {
      if (errorEl) errorEl.textContent = msg || '';
      if (shake) {
        cardEl.setAttribute('data-shake', 'true');
        setTimeout(() => cardEl.removeAttribute('data-shake'), 380);
      }
      if (msg) announce(msg);
    }

    function clearBoxes(focusFirst = true) {
      inputs.forEach(inp => { inp.value = ''; });
      if (focusFirst) inputs[0]?.focus();
    }

    function startCountdown(seconds) {
      clearInterval(resendTimer);
      countdownSec = Math.max(0, Number(seconds || 0));
      if (hourlyLocked) return;
      if (countdownSec <= 0) {
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend code';
        return;
      }
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend in ${countdownSec}s`;
      resendTimer = setInterval(() => {
        countdownSec -= 1;
        if (countdownSec <= 0) {
          clearInterval(resendTimer);
          if (!hourlyLocked) {
            resendBtn.disabled = false;
            resendBtn.textContent = 'Resend code';
          }
        } else {
          resendBtn.textContent = `Resend in ${countdownSec}s`;
        }
      }, 1000);
    }

    function applyCircuitAnimation() {
      const boxW = inputs[0]?.offsetWidth || 46;
      const gapX = 12;
      const gapY = 12;
      const rows = Math.ceil(otpLength / cols);
      const gridW = cols * boxW + (cols - 1) * gapX;
      const gridH = rows * boxW + (rows - 1) * gapY;
      const stageRect = stageEl.getBoundingClientRect();
      const stageCx = stageRect.width / 2;
      const stageCy = Math.max(stageRect.height / 2, gridH / 2 + 6);

      const centers = [];
      inputs.forEach((inp, idx) => {
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        const targetCx = stageCx - gridW / 2 + c * (boxW + gapX) + boxW / 2;
        const targetCy = stageCy - gridH / 2 + r * (boxW + gapY) + boxW / 2;
        const curRect = inp.getBoundingClientRect();
        const curCx = (curRect.left - stageRect.left) + curRect.width / 2;
        const curCy = (curRect.top - stageRect.top) + curRect.height / 2;
        inp.style.setProperty('--tx', `${Math.round(targetCx - curCx)}px`);
        inp.style.setProperty('--ty', `${Math.round(targetCy - curCy)}px`);
        centers.push({ x: targetCx, y: targetCy });
      });

      // Draw thin circuit wires connecting each box in sequence (0->1->...->cols-1->2*cols-1->...)
      const pathParts = [];
      for (let i = 0; i < centers.length - 1; i++) {
        pathParts.push(`M ${centers[i].x} ${centers[i].y} L ${centers[i + 1].x} ${centers[i + 1].y}`);
      }
      const dStr = pathParts.join(' ');
      wiresSvg.setAttribute('viewBox', `0 0 ${Math.max(100, Math.round(stageRect.width))} ${Math.max(146, Math.round(gridH + 16))}`);
      wiresSvg.innerHTML = `<path class="ys-otp-wire-path" d="${dStr}" style="--wire-len:600;"></path>`;
    }

    async function sendCode(isResend = false) {
      setError('');
      try {
        const resp = await fetch(`${apiBase}/api/otp/send`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
          body: JSON.stringify({ purpose, email: email || undefined, contact: contact || undefined }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          if (data.hourlyLimitReached || data.code === 'HOURLY_LIMIT' || data.code === 'ACCOUNT_LOCKED') {
            hourlyLocked = true;
            resendBtn.disabled = true;
            resendBtn.textContent = data.message || 'Limit reached';
          } else if (data.retry_after_seconds) {
            startCountdown(data.retry_after_seconds);
          }
          setError(data.message || 'Could not send verification code.');
          return;
        }
        hourlyLocked = false;
        if (data.maskedDestination && destEl) {
          destEl.textContent = data.maskedDestination;
        }
        startCountdown(data.retry_after_seconds || 25);

        // Dev-only banner: only shown when backend returns dev_code (never in production)
        if (data.dev_code && devBannerEl && devTextEl) {
          currentDevCode = String(data.dev_code);
          devTextEl.textContent = `Your YatraSathi verification code is ${currentDevCode}`;
          devBannerEl.hidden = false;
        } else if (devBannerEl) {
          devBannerEl.hidden = true;
          currentDevCode = '';
        }

        if (isResend) {
          clearBoxes(true);
          announce('A new code was sent.');
        }
      } catch {
        setError('Network error while sending verification code.');
      }
    }

    async function submitCode() {
      const code = inputs.map(i => i.value).join('');
      if (code.length !== otpLength || verifying) return;

      verifying = true;
      setError('');
      cardEl.setAttribute('data-state', 'verifying');
      cardEl.setAttribute('aria-busy', 'true');
      inputs.forEach(i => { i.disabled = true; });
      announce('Verifying code...');

      try {
        const resp = await fetch(`${apiBase}/api/otp/verify`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
          body: JSON.stringify({ purpose, email: email || undefined, code }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          cardEl.setAttribute('data-state', 'idle');
          cardEl.removeAttribute('aria-busy');
          inputs.forEach(i => { i.disabled = false; });
          clearBoxes(true);
          setError(data.message || "That code isn't right.", true);
          return;
        }

        verifiedPayload = data;
        if (webOtpAbort) webOtpAbort.abort();
        applyCircuitAnimation();
        cardEl.setAttribute('data-state', 'verified');
        cardEl.removeAttribute('aria-busy');
        announce('Verified successfully');
        setTimeout(() => continueBtn?.focus(), 60);
      } catch {
        cardEl.setAttribute('data-state', 'idle');
        cardEl.removeAttribute('aria-busy');
        inputs.forEach(i => { i.disabled = false; });
        setError('Verification failed. Please try again.', true);
      } finally {
        verifying = false;
      }
    }

    function fillDigitsFromString(raw) {
      const digits = String(raw || '').replace(/\D/g, '').slice(0, otpLength);
      if (!digits) return;
      inputs.forEach((inp, idx) => {
        inp.value = digits[idx] || '';
      });
      if (digits.length === otpLength) {
        inputs[otpLength - 1]?.focus();
        submitCode();
      } else {
        inputs[digits.length]?.focus();
      }
    }

    inputs.forEach((inp, idx) => {
      inp.addEventListener('input', () => {
        const clean = inp.value.replace(/\D/g, '');
        if (clean.length > 1) {
          fillDigitsFromString(clean);
          return;
        }
        inp.value = clean;
        if (clean && idx < otpLength - 1) {
          inputs[idx + 1].focus();
        }
        if (inputs.every(i => i.value.length === 1)) {
          submitCode();
        }
      });

      inp.addEventListener('keydown', e => {
        if (e.key === 'Backspace') {
          if (!inp.value && idx > 0) {
            e.preventDefault();
            inputs[idx - 1].value = '';
            inputs[idx - 1].focus();
          }
        } else if (e.key === 'ArrowLeft' && idx > 0) {
          e.preventDefault();
          inputs[idx - 1].focus();
        } else if (e.key === 'ArrowRight' && idx < otpLength - 1) {
          e.preventDefault();
          inputs[idx + 1].focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          inputs[0].focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          inputs[otpLength - 1].focus();
        }
      });

      inp.addEventListener('paste', e => {
        e.preventDefault();
        const text = e.clipboardData?.getData('text') || '';
        fillDigitsFromString(text);
      });
    });

    devFillBtn?.addEventListener('click', () => {
      if (currentDevCode) fillDigitsFromString(currentDevCode);
    });

    resendBtn?.addEventListener('click', () => {
      if (!resendBtn.disabled) sendCode(true);
    });

    continueBtn?.addEventListener('click', () => {
      onSuccess(verifiedPayload || { ok: true, purpose });
    });

    // WebOTP API where supported
    if ('OTPCredential' in window && navigator.credentials && typeof navigator.credentials.get === 'function') {
      webOtpAbort = new AbortController();
      navigator.credentials
        .get({ otp: { transport: ['sms'] }, signal: webOtpAbort.signal })
        .then(otp => { if (otp && otp.code) fillDigitsFromString(otp.code); })
        .catch(() => {});
    }

    if (options.autoSend !== false) {
      sendCode(false);
    }

    return {
      sendCode,
      fillDigits: fillDigitsFromString,
      destroy: () => {
        clearInterval(resendTimer);
        if (webOtpAbort) webOtpAbort.abort();
      },
    };
  }

  window.YatraOtpVerify = { create: createOtpVerify };
})();
