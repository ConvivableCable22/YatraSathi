/**
 * YatraSathi — Public Marketing Website Client Script
 * Stack: Native Vanilla JavaScript (ES6+)
 * Provides mobile menu toggle, accessible modal management, destination filtering,
 * smooth scrolling, and user feedback notices.
 */

(function () {
  'use strict';

  // --- 1. DOM Elements ---
  const siteHeader = document.getElementById('site-header');
  const mobileToggle = document.getElementById('mobile-toggle');
  const navMenu = document.getElementById('nav-menu');
  const navLinks = document.querySelectorAll('.nav-link');
  
  // Modal Elements
  const authModal = document.getElementById('auth-modal');
  const modalCloseBtn = document.getElementById('modal-close-btn');
  const tabSignupBtn = document.getElementById('tab-signup-btn');
  const tabSigninBtn = document.getElementById('tab-signin-btn');
  const modalTitle = document.getElementById('modal-title');
  const modalDesc = document.getElementById('modal-desc');
  const nameGroup = document.getElementById('name-group');
  const userNameInput = document.getElementById('user-name');
  const authForm = document.getElementById('auth-form');
  const authSubmitBtn = document.getElementById('auth-submit-btn');
  const openAuthBtns = document.querySelectorAll('.btn-open-auth');

  // Destination Filtering Elements
  const filterTabs = document.querySelectorAll('.filter-tab');
  const destinationCards = document.querySelectorAll('.destination-card');

  // Toast Notification Elements
  const toastNotice = document.getElementById('toast-notice');
  const toastMessage = document.getElementById('toast-message');
  let toastTimeout = null;

  // Track focused element before modal opened for accessibility
  let lastFocusedElement = null;

  // --- 2. Mobile Navigation Toggle ---
  function initMobileNav() {
    if (!mobileToggle || !navMenu) return;

    mobileToggle.addEventListener('click', function () {
      const isExpanded = mobileToggle.getAttribute('aria-expanded') === 'true';
      mobileToggle.setAttribute('aria-expanded', !isExpanded);
      navMenu.classList.toggle('open');
      document.body.style.overflow = !isExpanded ? 'hidden' : '';
    });

    // Close menu when a navigation link is clicked
    navLinks.forEach(function (link) {
      link.addEventListener('click', function () {
        if (navMenu.classList.contains('open')) {
          mobileToggle.setAttribute('aria-expanded', 'false');
          navMenu.classList.remove('open');
          document.body.style.overflow = '';
        }
      });
    });

    // Close on Escape key
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && navMenu.classList.contains('open')) {
        mobileToggle.setAttribute('aria-expanded', 'false');
        navMenu.classList.remove('open');
        document.body.style.overflow = '';
        mobileToggle.focus();
      }
    });
  }

  // --- 3. Header Scroll Effect ---
  function initHeaderScroll() {
    if (!siteHeader) return;

    window.addEventListener('scroll', function () {
      if (window.scrollY > 20) {
        siteHeader.classList.add('scrolled');
      } else {
        siteHeader.classList.remove('scrolled');
      }
    }, { passive: true });
  }

  // Development-only API origin when UI runs on Live Server (port 5500); empty string (same-origin) in production & Wrangler
  function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    return fetch(url, Object.assign({}, options, controller ? { signal: controller.signal } : {}))
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  function getApiBase() {
    const host = window.location.hostname;
    if ((host === '127.0.0.1' || host === 'localhost') && window.location.port === '5500') {
      return `http://${host}:8787`;
    }
    return '';
  }

  function authFetch(path, options = {}, timeoutMs = 12000) {
    const base = getApiBase();
    const method = String(options.method || 'GET').toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-Yatra-CSRF'] = '1';
      if (options.body && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
    }
    return fetchWithTimeout(
      base + path,
      Object.assign({}, options, {
        headers,
        credentials: base ? 'include' : 'same-origin',
      }),
      timeoutMs
    );
  }

  // --- 4. Accessible Auth Modal Management ---
  function clearAuthErrors() {
    const formErr = document.getElementById('auth-form-error');
    if (formErr) {
      formErr.textContent = '';
      formErr.hidden = true;
    }
    ['user-name', 'user-email', 'user-password'].forEach(function (id) {
      const input = document.getElementById(id);
      const errEl = document.getElementById(id + '-error');
      if (input) {
        input.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
      }
      if (errEl) errEl.textContent = '';
    });
  }

  function setFieldError(inputId, message) {
    const input = document.getElementById(inputId);
    const errEl = document.getElementById(inputId + '-error');
    if (input) {
      input.classList.add('is-invalid');
      input.setAttribute('aria-invalid', 'true');
    }
    if (errEl) errEl.textContent = message;
  }

  let selectedAuthRole = 'user';
  const roleLabel = document.getElementById('auth-role-label');
  const roleButtons = Array.from(document.querySelectorAll('[data-auth-role]'));

  function syncAgentSignupFields() {
    const box = document.getElementById('agent-signup-fields');
    if (!box) return;
    const isSignUp = tabSignupBtn && tabSignupBtn.classList.contains('active');
    box.style.display = (isSignUp && selectedAuthRole === 'agent') ? 'block' : 'none';
  }

  function setSelectedRole(role) {
    if (role === 'agent') {
      showToast('Agent sign-in and portal are currently locked.');
      return;
    }
    selectedAuthRole = role || 'user';
    roleButtons.forEach((btn) => {
      const active = btn.getAttribute('data-auth-role') === selectedAuthRole;
      btn.classList.toggle('btn-primary', active);
      btn.classList.toggle('btn-secondary', !active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    syncAgentSignupFields();
  }

  roleButtons.forEach((btn) => {
    btn.addEventListener('click', () => setSelectedRole(btn.getAttribute('data-auth-role')));
  });

  function setAuthMode(mode) {
    clearAuthErrors();
    const passwordInput = document.getElementById('user-password');
    const forgotBtn = document.getElementById('btn-open-forgot-password');
    const forgotForm = document.getElementById('forgot-password-form');
    const adminRoleBtn = document.querySelector('[data-auth-role="admin"]');
    const otpHost = document.getElementById('auth-otp-verify-host');
    const resetFormEl = document.getElementById('reset-password-form');
    if (otpHost) {
      otpHost.style.display = 'none';
      otpHost.innerHTML = '';
    }
    if (resetFormEl) {
      resetFormEl.style.display = 'none';
      delete resetFormEl.dataset.otpResetToken;
    }
    if (forgotForm) forgotForm.style.display = 'none';
    if (authForm) authForm.style.display = 'block';
    if (roleLabel) roleLabel.textContent = mode === 'signin' ? 'Login as' : 'Sign up as';
    if (adminRoleBtn) adminRoleBtn.style.display = mode === 'signin' ? '' : 'none';
    if (mode !== 'signin' && selectedAuthRole === 'admin') setSelectedRole('user');

    if (mode === 'signin') {
      tabSigninBtn.classList.add('active');
      tabSigninBtn.setAttribute('aria-selected', 'true');
      tabSignupBtn.classList.remove('active');
      tabSignupBtn.setAttribute('aria-selected', 'false');

      modalTitle.textContent = 'Welcome Back to YatraSathi';
      modalDesc.textContent = 'Sign in to access your private trips, itineraries, and booking notes.';
      nameGroup.style.display = 'none';
      userNameInput.removeAttribute('required');
      if (forgotBtn) forgotBtn.style.display = 'inline-block';
      if (passwordInput) passwordInput.setAttribute('autocomplete', 'current-password');
      authSubmitBtn.textContent = 'Sign In to Workspace';
    } else {
      tabSignupBtn.classList.add('active');
      tabSignupBtn.setAttribute('aria-selected', 'true');
      tabSigninBtn.classList.remove('active');
      tabSigninBtn.setAttribute('aria-selected', 'false');

      modalTitle.textContent = 'Start Your Travel Workspace';
      modalDesc.textContent = 'Join YatraSathi to start planning private itineraries across India.';
      nameGroup.style.display = 'block';
      userNameInput.setAttribute('required', 'required');
      if (forgotBtn) forgotBtn.style.display = 'none';
      if (passwordInput) passwordInput.setAttribute('autocomplete', 'new-password');
      authSubmitBtn.textContent = 'Create Free Account';
    }
    syncAgentSignupFields();
  }

  function openModal(mode = 'signup') {
    if (!authModal) return;

    lastFocusedElement = document.activeElement;
    setAuthMode(mode);

    authModal.classList.add('open');
    authModal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    // Focus first input
    const firstInput = mode === 'signin' ? document.getElementById('user-email') : userNameInput;
    if (firstInput) {
      setTimeout(() => firstInput.focus(), 100);
    }
  }

  function closeModal() {
    if (!authModal) return;

    authModal.classList.remove('open');
    authModal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';

    if (lastFocusedElement) {
      lastFocusedElement.focus();
    }
  }

  function initAuthModal() {
    if (!authModal) return;

    // Trigger buttons
    openAuthBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const mode = btn.getAttribute('data-mode') || 'signup';
        // If mobile nav is open, close it first
        if (navMenu && navMenu.classList.contains('open')) {
          mobileToggle.setAttribute('aria-expanded', 'false');
          navMenu.classList.remove('open');
          document.body.style.overflow = '';
        }
        openModal(mode);
      });
    });

    // Close button
    if (modalCloseBtn) {
      modalCloseBtn.addEventListener('click', closeModal);
    }

    // Backdrop click close
    authModal.addEventListener('click', function (e) {
      if (e.target === authModal) {
        closeModal();
      }
    });

    // Tab switching + ArrowLeft/ArrowRight keyboard support
    if (tabSignupBtn && tabSigninBtn) {
      tabSignupBtn.addEventListener('click', function () {
        setAuthMode('signup');
      });
      tabSigninBtn.addEventListener('click', function () {
        setAuthMode('signin');
      });
      [tabSignupBtn, tabSigninBtn].forEach(function (tabBtn) {
        tabBtn.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const nextTab = tabBtn === tabSignupBtn ? tabSigninBtn : tabSignupBtn;
            setAuthMode(nextTab === tabSignupBtn ? 'signup' : 'signin');
            nextTab.focus();
          }
        });
      });
    }

    // Escape key & Tab focus-trap inside open modal
    document.addEventListener('keydown', function (e) {
      if (!authModal || !authModal.classList.contains('open')) return;
      if (e.key === 'Escape') {
        closeModal();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(
          authModal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')
        ).filter(function (el) {
          return el.offsetParent !== null;
        });
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    // Clear individual field error on input
    ['user-name', 'user-email', 'user-password'].forEach(function (id) {
      const input = document.getElementById(id);
      if (input) {
        input.addEventListener('input', function () {
          input.classList.remove('is-invalid');
          input.removeAttribute('aria-invalid');
          const errEl = document.getElementById(id + '-error');
          if (errEl) errEl.textContent = '';
          const formErr = document.getElementById('auth-form-error');
          if (formErr) formErr.hidden = true;
        });
      }
    });

    // Form submit feedback & Better Auth (Cloudflare Workers + D1) integration
    // --- Cloudflare Turnstile (lazy-loaded when site key is configured) ---
    let turnstileSiteKey = '';
    let authTurnstileWidgetId = null;
    let forgotTurnstileWidgetId = null;
    let authTurnstileToken = '';
    let forgotTurnstileToken = '';

    function renderTurnstileWidgets() {
      if (!turnstileSiteKey || !window.turnstile) return;
      const authHost = document.getElementById('auth-turnstile-widget');
      if (authHost && authTurnstileWidgetId === null) {
        authTurnstileWidgetId = window.turnstile.render(authHost, {
          sitekey: turnstileSiteKey,
          theme: 'light',
          callback: (tok) => { authTurnstileToken = tok || ''; },
          'expired-callback': () => { authTurnstileToken = ''; },
          'error-callback': () => { authTurnstileToken = ''; }
        });
      }
      const forgotHost = document.getElementById('forgot-turnstile-widget');
      if (forgotHost && forgotTurnstileWidgetId === null) {
        forgotTurnstileWidgetId = window.turnstile.render(forgotHost, {
          sitekey: turnstileSiteKey,
          theme: 'light',
          callback: (tok) => { forgotTurnstileToken = tok || ''; },
          'expired-callback': () => { forgotTurnstileToken = ''; },
          'error-callback': () => { forgotTurnstileToken = ''; }
        });
      }
    }

    function resetTurnstileWidget(which) {
      if (!window.turnstile) return;
      try {
        if (which === 'auth' && authTurnstileWidgetId !== null) {
          authTurnstileToken = '';
          window.turnstile.reset(authTurnstileWidgetId);
        } else if (which === 'forgot' && forgotTurnstileWidgetId !== null) {
          forgotTurnstileToken = '';
          window.turnstile.reset(forgotTurnstileWidgetId);
        }
      } catch {}
    }

    fetchWithTimeout(getApiBase() + '/api/config/public', {}, 5000)
      .then(r => (r.ok ? r.json() : null))
      .then(cfg => {
        const key = String(cfg?.turnstileSiteKey || '').trim();
        if (!key) return;
        turnstileSiteKey = key;
        if (window.turnstile) {
          renderTurnstileWidgets();
          return;
        }
        if (!document.querySelector('script[data-ys-turnstile]')) {
          const s = document.createElement('script');
          s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
          s.async = true;
          s.defer = true;
          s.setAttribute('data-ys-turnstile', '1');
          s.onload = renderTurnstileWidgets;
          document.head.appendChild(s);
        }
      })
      .catch(() => {});

    if (authForm) {
      authForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        clearAuthErrors();

        const emailInput = document.getElementById('user-email');
        const passwordInput = document.getElementById('user-password');
        const nameInput = document.getElementById('user-name');
        const email = emailInput ? emailInput.value.trim() : '';
        const password = passwordInput ? passwordInput.value : '';
        const displayName = nameInput ? nameInput.value.trim() : '';
        const isSignUp = tabSignupBtn.classList.contains('active');

        let firstInvalid = null;
        if (isSignUp && !displayName) {
          setFieldError('user-name', 'Please enter your full name.');
          firstInvalid = firstInvalid || nameInput;
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          setFieldError('user-email', 'Please enter a valid email address.');
          firstInvalid = firstInvalid || emailInput;
        }
        if (isSignUp && password.length < 8) {
          setFieldError('user-password', 'Password must be at least 8 characters.');
          firstInvalid = firstInvalid || passwordInput;
        } else if (!isSignUp && !password) {
          setFieldError('user-password', 'Please enter your password.');
          firstInvalid = firstInvalid || passwordInput;
        }

        if (firstInvalid) {
          firstInvalid.focus();
          return;
        }

        // Role-aware Auth (Admin/Agent via /api/auth/login|signup; User via Better Auth with role-auth fallback)
        if (authForm.dataset.submitting === '1') return;
        authForm.dataset.submitting = '1';
        try {
          authSubmitBtn.disabled = true;
          authSubmitBtn.textContent = isSignUp ? 'Creating Account...' : 'Signing In...';

          if (selectedAuthRole === 'admin' || selectedAuthRole === 'agent') {
            const endpoint = isSignUp ? '/api/auth/signup' : '/api/auth/login';
            let agentDetails = null;
            if (isSignUp) {
              const phone = String(document.getElementById('agent-phone')?.value || '').trim();
              const city = String(document.getElementById('agent-city')?.value || '').trim();
              const category = String(document.getElementById('agent-category')?.value || 'Guided Tours').trim();
              const aadhaarNumber = String(document.getElementById('agent-aadhaar')?.value || '').replace(/\s+/g, '');
              const drivingLicenseNo = String(document.getElementById('agent-dl')?.value || '').trim();
              const agencyLicenseNo = String(document.getElementById('agent-agency-license')?.value || '').trim();
              const upiId = String(document.getElementById('agent-upi')?.value || '').trim();
              if (!phone || !city || !/^\d{12}$/.test(aadhaarNumber) || drivingLicenseNo.length < 5 || agencyLicenseNo.length < 4 || !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9]{2,}$/.test(upiId)) {
                throw new Error('Complete all compulsory Agent fields: Phone, City, 12-digit Aadhaar, Driving License, Agency License, and Payout UPI ID.');
              }
              agentDetails = { phone, city, category, aadhaarNumber, drivingLicenseNo, agencyLicenseNo, upiId };
            }
            const payload = isSignUp
              ? { name: displayName, email: email, password: password, role: 'agent', agentDetails, cfTurnstileToken: authTurnstileToken }
              : { email: email, password: password, loginAs: selectedAuthRole, cfTurnstileToken: authTurnstileToken };
            const resp = await authFetch(endpoint, {
              method: 'POST',
              body: JSON.stringify(payload)
            }, 12000);
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.ok) {
              throw new Error(data.message || data.error || 'Authentication failed. Please verify your details.');
            }
            if (data.user?.role === 'admin') {
              authSubmitBtn.textContent = 'Entering Admin Portal...';
              window.location.href = 'admin.html';
              return;
            }
            if (data.user?.role === 'agent') {
              const otpHost = document.getElementById('auth-otp-verify-host');
              if (isSignUp && otpHost) {
                await ensureOtpVerifyLoaded().catch(() => null);
              }
              if (isSignUp && otpHost && window.YatraOtpVerify) {
                authForm.style.display = 'none';
                otpHost.style.display = 'block';
                window.YatraOtpVerify.create(otpHost, {
                  purpose: 'agent_contact',
                  title: 'Verify agent contact',
                  contact: email,
                  onSuccess: () => { window.location.href = 'agent.html'; },
                });
                return;
              }
              authSubmitBtn.textContent = 'Entering Agent Portal...';
              window.location.href = 'agent.html';
              return;
            }
            authSubmitBtn.textContent = 'Entering Workspace...';
            window.location.href = 'app.html';
            return;
          }

          const endpoint = isSignUp ? '/api/auth/sign-up/email' : '/api/auth/sign-in/email';
          const payload = isSignUp
            ? { name: displayName, email: email, password: password, cfTurnstileToken: authTurnstileToken }
            : { email: email, password: password, cfTurnstileToken: authTurnstileToken };

          let resp = await authFetch(endpoint, {
            method: 'POST',
            body: JSON.stringify(payload)
          }, 12000);
          let contentType = resp.headers.get('content-type') || '';
          let data = contentType.includes('application/json') ? await resp.json().catch(() => ({})) : {};

          if (!isSignUp && !resp.ok) {
            const fallbackResp = await authFetch('/api/auth/login', {
              method: 'POST',
              body: JSON.stringify({ email: email, password: password, loginAs: 'user', cfTurnstileToken: authTurnstileToken })
            }, 12000);
            const fbData = await fallbackResp.json().catch(() => ({}));
            if (fallbackResp.ok && fbData.ok) {
              authSubmitBtn.textContent = 'Entering Workspace...';
              window.location.href = 'app.html';
              return;
            }
            if (fbData.code === 'ROLE_MISMATCH') {
              throw new Error(fbData.message);
            }
          }

          if (!resp.ok) {
            if (!contentType.includes('application/json') && (resp.status === 404 || resp.status === 405)) {
              throw new Error('Auth API unavailable on this port. Open the local Wrangler server (http://127.0.0.1:8787/index.html).');
            }
            throw new Error(data.message || data.error || 'Authentication failed. Please verify your details.');
          }

          const otpHost = document.getElementById('auth-otp-verify-host');
          if (isSignUp && otpHost) {
            await ensureOtpVerifyLoaded().catch(() => null);
          }
          if (isSignUp && otpHost && window.YatraOtpVerify) {
            authForm.style.display = 'none';
            otpHost.style.display = 'block';
            modalTitle.textContent = 'Verify Your Email';
            modalDesc.textContent = 'Complete email verification to unlock your workspace.';
            window.YatraOtpVerify.create(otpHost, {
              purpose: 'signup_verify',
              title: 'Verify your email',
              email,
              onSuccess: () => {
                window.location.href = 'app.html';
              },
            });
            return;
          }
          authSubmitBtn.textContent = 'Entering Workspace...';
          window.location.href = 'app.html';
        } catch (err) {
          delete authForm.dataset.submitting;
          authSubmitBtn.disabled = false;
          authSubmitBtn.textContent = isSignUp ? 'Create Free Account' : 'Sign In to Workspace';
          resetTurnstileWidget('auth');
          const errMsg = err?.name === 'AbortError'
            ? 'Authentication request timed out. Please try again.'
            : (err.message || 'Unable to authenticate. Ensure the Cloudflare Worker backend is running.');
          const formErr = document.getElementById('auth-form-error');
          if (formErr) {
            formErr.textContent = errMsg;
            formErr.hidden = false;
          }
          showToast(`Authentication Error: ${errMsg}`);
        }
      });
    }

    // Forgot Password Inline Flow (Anti-Enumeration HTTP 202)
    const btnOpenForgot = document.getElementById('btn-open-forgot-password');
    const btnBackSignin = document.getElementById('btn-back-signin');
    const forgotForm = document.getElementById('forgot-password-form');
    const forgotEmailInput = document.getElementById('forgot-email');
    const forgotStatusMsg = document.getElementById('forgot-status-msg');
    const btnSendReset = document.getElementById('btn-send-reset');

    if (btnOpenForgot && forgotForm && authForm) {
      btnOpenForgot.addEventListener('click', function () {
        clearAuthErrors();
        authForm.style.display = 'none';
        forgotForm.style.display = 'block';
        modalTitle.textContent = 'Reset Your Password';
        modalDesc.textContent = 'Enter your email address and we will process a password reset if an account exists.';
        if (forgotStatusMsg) forgotStatusMsg.style.display = 'none';
        if (forgotEmailInput) {
          const signinEmail = document.getElementById('user-email');
          if (signinEmail && signinEmail.value) forgotEmailInput.value = signinEmail.value;
          setTimeout(() => forgotEmailInput.focus(), 60);
        }
      });
    }

    if (btnBackSignin && forgotForm && authForm) {
      btnBackSignin.addEventListener('click', function () {
        setAuthMode('signin');
      });
    }

    if (forgotForm) {
      forgotForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        const email = forgotEmailInput ? forgotEmailInput.value.trim() : '';
        const errEl = document.getElementById('forgot-email-error');
        if (errEl) errEl.textContent = '';
        if (forgotEmailInput) forgotEmailInput.classList.remove('is-invalid');

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          if (forgotEmailInput) forgotEmailInput.classList.add('is-invalid');
          if (errEl) errEl.textContent = 'Please enter a valid email address.';
          if (forgotEmailInput) forgotEmailInput.focus();
          return;
        }

        if (btnSendReset) {
          btnSendReset.disabled = true;
          btnSendReset.textContent = 'Sending code...';
        }
        const otpHost = document.getElementById('auth-otp-verify-host');
        if (otpHost) {
          await ensureOtpVerifyLoaded().catch(() => null);
        }
        if (otpHost && window.YatraOtpVerify) {
          forgotForm.style.display = 'none';
          otpHost.style.display = 'block';
          modalTitle.textContent = 'Verify Reset Code';
          modalDesc.textContent = 'Enter the verification code sent to your email.';
          window.YatraOtpVerify.create(otpHost, {
            purpose: 'password_reset',
            title: 'Verify your email',
            email,
            onSuccess: ({ resetToken }) => {
              otpHost.style.display = 'none';
              if (resetForm) {
                resetForm.dataset.otpResetToken = resetToken || '';
                resetForm.style.display = 'block';
                modalTitle.textContent = 'Set a New Password';
                modalDesc.textContent = 'Choose a strong password of at least 8 characters.';
                document.getElementById('reset-new-password')?.focus();
              }
            },
          });
          if (btnSendReset) {
            btnSendReset.disabled = false;
            btnSendReset.textContent = 'Send Reset Email';
          }
          return;
        }
        try {
          const resp = await authFetch('/api/auth/forgot-password', {
            method: 'POST',
            body: JSON.stringify({ email, cfTurnstileToken: forgotTurnstileToken })
          });
          resetTurnstileWidget('forgot');
          const data = await resp.json().catch(() => ({}));
          if (resp.status === 400 && errEl) {
            errEl.textContent = 'Please enter a valid email address.';
          } else if (forgotStatusMsg) {
            forgotStatusMsg.textContent = data.message || 'If an account exists for that email, a password reset email has been processed.';
            forgotStatusMsg.style.display = 'block';
          }
        } catch {
          if (forgotStatusMsg) {
            forgotStatusMsg.textContent = 'If an account exists for that email, a password reset email has been processed.';
            forgotStatusMsg.style.display = 'block';
          }
        } finally {
          if (btnSendReset) {
            btnSendReset.disabled = false;
            btnSendReset.textContent = 'Send Reset Email';
          }
        }
      });
    }

    // Complete Password Reset (?resetToken=...)
    const resetForm = document.getElementById('reset-password-form');
    const resetNewPassInput = document.getElementById('reset-new-password');
    const resetStatusMsg = document.getElementById('reset-status-msg');
    const btnCompleteReset = document.getElementById('btn-complete-reset');
    const urlParams = new URLSearchParams(window.location.search);
    const resetTokenFromUrl = urlParams.get('resetToken');
    if (urlParams.get('account') === 'deleted') {
      showToast('Your account has been permanently deleted.');
      urlParams.delete('account');
      const nextQ = urlParams.toString();
      window.history.replaceState({}, '', window.location.pathname + (nextQ ? `?${nextQ}` : '') + window.location.hash);
    }

    const authErrorFromUrl = urlParams.get('error');
    if (authErrorFromUrl && authForm) {
      openModal('signin');
      let errMsg = `Sign-in could not be completed (${authErrorFromUrl.replace(/_/g, ' ')}). Please try again.`;
      if (authErrorFromUrl === 'account_not_linked') {
        errMsg = 'An account with this email already exists and is unverified. Google cannot be linked until that email is verified (email verification is currently unavailable because no email sender is configured). Please sign in with your email and password, or use a different Google account.';
      } else if (authErrorFromUrl === 'otp_email_unavailable') {
        errMsg = 'Google sign-in requires an email verification code, but no email sender is configured on the server (missing CF_EMAIL_FROM + EMAIL binding or Gmail OAuth sender). No session was created.';
      } else if (authErrorFromUrl === 'otp_email_timeout') {
        errMsg = 'Google sign-in verification email delivery timed out. Please try clicking Continue with Google again.';
      } else if (authErrorFromUrl === 'email_not_verified') {
        errMsg = 'Your Google account email must be verified before signing in to YatraSathi.';
      } else if (authErrorFromUrl === 'role_requires_password_login') {
        errMsg = 'This email is registered as an Agent or Admin. Please select your role above and sign in with your email and password.';
      } else if (authErrorFromUrl === 'agent_locked') {
        errMsg = 'Agent sign-in and the Partner Portal are currently locked.';
      } else if (authErrorFromUrl === 'agent_pending') {
        errMsg = 'Verification pending — your Local Agent application is awaiting admin approval.';
      } else if (authErrorFromUrl === 'agent_rejected') {
        errMsg = 'Your Local Agent application was rejected. Please sign in with email and password to review or reapply.';
      } else if (authErrorFromUrl === 'account_suspended') {
        errMsg = 'This account has been suspended by an administrator.';
      } else if (authErrorFromUrl === 'google_not_agent') {
        errMsg = 'This email is registered as a standard User, not an Agent. Select User to sign in.';
      } else if (authErrorFromUrl === 'agent_signups_disabled') {
        errMsg = 'New Local Agent signups are currently paused by the administrator.';
      }
      showFormError(errMsg);
    }

    const otpRequiredFromUrl = urlParams.get('otp') === 'required';
    const googleOtpForm = document.getElementById('google-otp-form');
    const googleOtpCodeInput = document.getElementById('google-otp-code');
    const googleOtpStatusEl = document.getElementById('google-otp-status');
    const btnVerifyGoogleOtp = document.getElementById('btn-verify-google-otp');
    const btnResendGoogleOtp = document.getElementById('btn-resend-google-otp');

    if (otpRequiredFromUrl && googleOtpForm && authForm) {
      openModal('signin');
      authForm.style.display = 'none';
      if (forgotForm) forgotForm.style.display = 'none';
      if (resetForm) resetForm.style.display = 'none';
      googleOtpForm.style.display = 'block';
      modalTitle.textContent = 'Enter Verification Code';
      modalDesc.textContent = 'We sent a 6-digit one-time code to your Google email. It expires in 5 minutes.';

      fetchWithTimeout(getApiBase() + '/api/auth/google-otp/status', { credentials: 'include' }, 8000)
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data && data.pending) {
            modalDesc.textContent = `Enter the 6-digit code sent to ${data.maskedEmail}. Expires in 5 minutes.`;
          } else if (googleOtpStatusEl) {
            googleOtpStatusEl.textContent = 'OTP challenge expired or missing. Please click Continue with Google again.';
            googleOtpStatusEl.style.display = 'block';
          }
        })
        .catch(() => {});

      googleOtpForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (googleOtpForm.dataset.verifying === '1') return;
        const code = googleOtpCodeInput ? googleOtpCodeInput.value.replace(/\s+/g, '') : '';
        if (!/^\d{6}$/.test(code)) {
          if (googleOtpStatusEl) {
            googleOtpStatusEl.textContent = 'Please enter the 6-digit code.';
            googleOtpStatusEl.style.display = 'block';
          }
          return;
        }
        googleOtpForm.dataset.verifying = '1';
        if (btnVerifyGoogleOtp) {
          btnVerifyGoogleOtp.disabled = true;
          btnVerifyGoogleOtp.textContent = 'Verifying...';
        }
        try {
          const resp = await authFetch('/api/auth/google-otp/verify', {
            method: 'POST',
            body: JSON.stringify({ code })
          }, 10000);
          const data = await resp.json().catch(() => ({}));
          if (resp.ok && data && data.ok) {
            if (btnVerifyGoogleOtp) btnVerifyGoogleOtp.textContent = 'Entering Workspace...';
            window.location.href = data.redirectTo || 'app.html';
            return;
          }
          if (googleOtpStatusEl) {
            googleOtpStatusEl.textContent = (data && data.message) || 'Verification failed.';
            googleOtpStatusEl.style.display = 'block';
          }
        } catch (err) {
          if (googleOtpStatusEl) {
            googleOtpStatusEl.textContent = err?.name === 'AbortError'
              ? 'Verification timed out. Please try again.'
              : 'Could not reach verification endpoint.';
            googleOtpStatusEl.style.display = 'block';
          }
        } finally {
          delete googleOtpForm.dataset.verifying;
          if (btnVerifyGoogleOtp) {
            btnVerifyGoogleOtp.disabled = false;
            btnVerifyGoogleOtp.textContent = 'Verify & Continue to Workspace';
          }
        }
      });

      if (btnResendGoogleOtp) {
        btnResendGoogleOtp.addEventListener('click', async function () {
          if (btnResendGoogleOtp.dataset.resending === '1') return;
          btnResendGoogleOtp.dataset.resending = '1';
          const origResendText = btnResendGoogleOtp.textContent;
          btnResendGoogleOtp.disabled = true;
          btnResendGoogleOtp.textContent = 'Sending...';
          try {
            const resp = await authFetch('/api/auth/google-otp/resend', {
              method: 'POST',
            }, 10000);
            const data = await resp.json().catch(() => ({}));
            if (googleOtpStatusEl) {
              googleOtpStatusEl.textContent = resp.ok
                ? (data && data.devCode
                    ? `Dev mode (email delivery failed): use code ${data.devCode} for ${data.maskedEmail || 'your email'}.`
                    : `A new 6-digit code was sent to ${data.maskedEmail || 'your email'}. Previous codes are now invalid.`)
                : ((data && data.message) || 'Could not resend code.');
              googleOtpStatusEl.style.display = 'block';
            }
          } catch (err) {
            if (googleOtpStatusEl) {
              googleOtpStatusEl.textContent = err?.name === 'AbortError'
                ? 'Resend timed out. Please try again.'
                : 'Could not reach resend endpoint.';
              googleOtpStatusEl.style.display = 'block';
            }
          } finally {
            delete btnResendGoogleOtp.dataset.resending;
            btnResendGoogleOtp.disabled = false;
            btnResendGoogleOtp.textContent = origResendText;
          }
        });
      }
    }

    if (resetTokenFromUrl && resetForm && authForm) {
      openModal('signin');
      authForm.style.display = 'none';
      if (forgotForm) forgotForm.style.display = 'none';
      resetForm.style.display = 'block';
      modalTitle.textContent = 'Set a New Password';
      modalDesc.textContent = 'Enter a new password (at least 8 characters) for your YatraSathi account.';

      resetForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        const newPassword = resetNewPassInput ? resetNewPassInput.value : '';
        if (newPassword.length < 8) {
          if (resetStatusMsg) {
            resetStatusMsg.textContent = 'Password must be at least 8 characters.';
            resetStatusMsg.style.display = 'block';
          }
          return;
        }
        if (btnCompleteReset) {
          btnCompleteReset.disabled = true;
          btnCompleteReset.textContent = 'Updating...';
        }
        try {
          const otpToken = resetForm.dataset.otpResetToken || '';
          const endpoint = otpToken ? '/api/auth/complete-otp-reset' : '/api/auth/reset-password';
          const bodyPayload = otpToken
            ? { resetToken: otpToken, newPassword }
            : { token: resetTokenFromUrl, newPassword };
          const resp = await authFetch(endpoint, {
            method: 'POST',
            body: JSON.stringify(bodyPayload)
          });
          const data = await resp.json().catch(() => ({}));
          if (resetStatusMsg) {
            resetStatusMsg.textContent = data.message || (resp.ok ? 'Password updated.' : 'Reset link invalid or expired.');
            resetStatusMsg.style.display = 'block';
          }
          if (resp.ok) {
            window.history.replaceState({}, '', window.location.pathname);
            setTimeout(() => setAuthMode('signin'), 1400);
          }
        } catch {
          if (resetStatusMsg) {
            resetStatusMsg.textContent = 'Unable to reach server to complete password reset.';
            resetStatusMsg.style.display = 'block';
          }
        } finally {
          if (btnCompleteReset) {
            btnCompleteReset.disabled = false;
            btnCompleteReset.textContent = 'Update Password';
          }
        }
      });
    }
  }

  // --- 5. Destination Filtering ---
  function initDestinationFilters() {
    if (!filterTabs.length || !destinationCards.length) return;

    filterTabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        const filter = tab.getAttribute('data-filter');

        // Update active tab state
        filterTabs.forEach(function (t) {
          t.classList.remove('active');
          t.setAttribute('aria-selected', 'false');
        });
        tab.classList.add('active');
        tab.setAttribute('aria-selected', 'true');

        // Filter cards
        destinationCards.forEach(function (card) {
          const region = card.getAttribute('data-region');
          if (filter === 'all' || region === filter) {
            card.style.display = 'flex';
            card.style.opacity = '1';
          } else {
            card.style.display = 'none';
            card.style.opacity = '0';
          }
        });
      });
    });
  }

  // --- 6. Toast Notification Helper ---
  let otpModulePromise = null;
  function ensureOtpVerifyLoaded() {
    if (window.YatraOtpVerify) return Promise.resolve(window.YatraOtpVerify);
    if (otpModulePromise) return otpModulePromise;
    otpModulePromise = new Promise((resolve, reject) => {
      if (!document.querySelector('link[href*="otp-verify.css"]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'css/otp-verify.css';
        document.head.appendChild(link);
      }
      const s = document.createElement('script');
      s.src = 'js/otp-verify.js';
      s.async = true;
      s.onload = () => resolve(window.YatraOtpVerify);
      s.onerror = reject;
      document.head.appendChild(s);
    });
    return otpModulePromise;
  }

  function showToast(message) {
    if (!toastNotice || !toastMessage) return;

    toastMessage.textContent = message;
    toastNotice.classList.add('show');

    if (toastTimeout) {
      clearTimeout(toastTimeout);
    }

    toastTimeout = setTimeout(function () {
      toastNotice.classList.remove('show');
    }, 4500);
  }

  // --- 7. Initialize All Modules ---
  document.addEventListener('DOMContentLoaded', function () {
    initMobileNav();
    initHeaderScroll();
    initAuthModal();
    initDestinationFilters();

    const btnGoogle = document.getElementById('btn-google-signin');
    if (btnGoogle) {
      btnGoogle.addEventListener('click', async function () {
        if (btnGoogle.dataset.connecting === '1') return;
        btnGoogle.dataset.connecting = '1';
        btnGoogle.disabled = true;
        const originalText = btnGoogle.textContent;
        btnGoogle.textContent = 'Connecting to Google...';
        let navigating = false;
        try {
          const activeRoleBtn = document.querySelector('[data-auth-role][aria-checked="true"]');
          const chosenRole = activeRoleBtn ? activeRoleBtn.getAttribute('data-auth-role') : 'user';

          const intentResp = await authFetch('/api/auth/google-intent', {
            method: 'POST',
            body: JSON.stringify({ role: chosenRole })
          }, 8000);
          if (!intentResp.ok) {
            const intentData = await intentResp.json().catch(() => ({}));
            showToast((intentData && intentData.message) || 'Could not initialize Google sign-in.');
            return;
          }

          const resp = await authFetch('/api/auth/sign-in/social', {
            method: 'POST',
            body: JSON.stringify({
              provider: 'google',
              callbackURL: chosenRole === 'agent' ? '/agent.html' : (chosenRole === 'admin' ? '/admin.html' : '/app.html'),
              errorCallbackURL: '/index.html'
            })
          }, 10000);
          const data = await resp.json().catch(() => ({}));
          if (resp.ok && data && data.url) {
            navigating = true;
            btnGoogle.textContent = 'Redirecting to Google...';
            window.location.href = data.url;
            return;
          }
          showToast((data && data.message) || 'Google Sign-In is not configured on this environment yet.');
        } catch (err) {
          showToast(err?.name === 'AbortError'
            ? 'Google Sign-In timed out. Please try again.'
            : 'Google Sign-In requires the Cloudflare Worker backend.');
        } finally {
          if (!navigating) {
            delete btnGoogle.dataset.connecting;
            btnGoogle.disabled = false;
            btnGoogle.textContent = originalText;
          }
        }
      });
    }
  });
})();
