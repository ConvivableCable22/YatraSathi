import { EXPERTS_CONFIG } from '../booking/experts/config.js';
import { validateUpiVpa, validateLuhn } from '../booking/shared/validators.js';

const SECTIONS = ['overview', 'requests', 'jobs', 'profile', 'reviews', 'analytics', 'subscription'];

const agentState = {
  user: null,
  activeSection: 'overview',
  loading: false,
  error: '',
  banner: null,
  overview: null,
  profile: null,
  requests: [],
  quota: { planId: 'starter', used: 0, limit: 15 },
  jobs: [],
  subscription: null,
  billingCycle: 'monthly',
  analytics: null,
  reviews: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatINR(val) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(val || 0));
}

async function agentFetch(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-Yatra-CSRF'] = '1';
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const res = await fetch(url, { ...options, credentials: 'include', headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.message || `Request failed (${res.status})`);
  }
  return data;
}

function showGuardScreen({ badge = 'Partner Portal', title, message, showSignIn = true, showLogout = false, showReapply = false }) {
  document.getElementById('agent-shell').hidden = true;
  const guard = document.getElementById('agent-guard-screen');
  guard.hidden = false;
  document.getElementById('yg-guard-badge').textContent = badge;
  document.getElementById('yg-guard-title').textContent = title;
  document.getElementById('yg-guard-msg').textContent = message;
  document.getElementById('yg-guard-signin-link').hidden = !showSignIn;
  document.getElementById('yg-guard-logout').hidden = !showLogout;

  const reapplyWrap = document.getElementById('yg-reapply-wrap');
  if (showReapply && reapplyWrap) {
    reapplyWrap.hidden = false;
    reapplyWrap.innerHTML = `
      <form id="yg-reapply-form" style="display:flex; flex-direction:column; gap:10px; padding-top:8px; border-top:1px solid var(--color-border-subtle);">
        <label class="yg-field">City
          <select class="yg-select" id="yg-reapply-city">
            ${EXPERTS_CONFIG.cities.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>
        </label>
        <label class="yg-field">Category
          <select class="yg-select" id="yg-reapply-cat">
            ${EXPERTS_CONFIG.categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>
        </label>
        <label class="yg-field">ID / Licence Number
          <input type="text" class="yg-input" id="yg-reapply-licence" placeholder="e.g. RTDC-GUIDE-4821" required>
        </label>
        <div id="yg-reapply-otp-host" style="margin:6px 0;"></div>
        <input type="hidden" id="yg-reapply-otp-token" value="">
        <div id="yg-reapply-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <button type="submit" class="btn btn-primary" id="yg-reapply-submit" disabled>Verify Contact to Resubmit</button>
      </form>
    `;
    const reapplyOtpHost = reapplyWrap.querySelector('#yg-reapply-otp-host');
    const reapplyOtpTokenEl = reapplyWrap.querySelector('#yg-reapply-otp-token');
    const reapplySubmitBtn = reapplyWrap.querySelector('#yg-reapply-submit');
    if (reapplyOtpHost && window.YatraOtpVerify) {
      window.YatraOtpVerify.create(reapplyOtpHost, {
        purpose: 'agent_contact',
        title: 'Verify agent contact',
        contact: agentState.user?.email || '',
        onSuccess: ({ agentContactToken }) => {
          if (reapplyOtpTokenEl) reapplyOtpTokenEl.value = agentContactToken || 'verified';
          if (reapplySubmitBtn) {
            reapplySubmitBtn.disabled = false;
            reapplySubmitBtn.textContent = 'Resubmit Application';
          }
        },
      });
    }
    reapplyWrap.querySelector('#yg-reapply-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = reapplyWrap.querySelector('#yg-reapply-err');
      try {
        await agentFetch('/api/agent/reapply', {
          method: 'POST',
          body: JSON.stringify({
            agentDetails: {
              city: reapplyWrap.querySelector('#yg-reapply-city').value,
              category: reapplyWrap.querySelector('#yg-reapply-cat').value,
              licenceNo: reapplyWrap.querySelector('#yg-reapply-licence').value.trim(),
            },
          }),
        });
        initAgent();
      } catch (err) {
        errEl.textContent = err?.message || 'Could not resubmit application.';
        errEl.hidden = false;
      }
    });
  } else if (reapplyWrap) {
    reapplyWrap.hidden = true;
    reapplyWrap.innerHTML = '';
  }
}

function renderBanner() {
  if (!agentState.banner) return '';
  const cls = agentState.banner.type === 'err' ? 'yg-banner--err' : 'yg-banner--ok';
  return `<div class="yg-banner ${cls}" role="status">${esc(agentState.banner.text)}</div>`;
}

function renderOverviewSection() {
  if (agentState.loading) {
    return `
      <div class="yg-kpi-grid" aria-busy="true">
        <div class="yg-skeleton"></div><div class="yg-skeleton"></div>
        <div class="yg-skeleton"></div><div class="yg-skeleton"></div>
      </div>
    `;
  }
  if (agentState.error) {
    return `
      <div class="yg-card" style="text-align:center; padding:var(--space-xl);">
        <h2 style="margin:0 0 8px;">Unable to load Overview</h2>
        <p class="section-subtitle" style="margin:0 0 16px;">${esc(agentState.error)}</p>
        <button type="button" class="btn btn-primary" id="yg-overview-retry">Retry</button>
      </div>
    `;
  }
  const ov = agentState.overview || {};
  const k = ov.kpis || {};
  const p = ov.profile || {};
  const planLabel = k.planId === 'pro' ? 'Pro' : 'Starter';

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-lg);">
      <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px;">
        <div>
          <span class="section-badge-pill">PARTNER OVERVIEW</span>
          <h1 class="section-main-heading" style="margin:6px 0 4px;">Welcome, ${esc(p.businessName || agentState.user?.name || 'Partner')}</h1>
          <p class="section-subtitle" style="margin:0;">Manage your Find Experts listing, incoming trip requests, jobs, and plan.</p>
        </div>
        <button type="button" class="btn btn-secondary" id="yg-overview-refresh">Refresh</button>
      </div>

      <div class="yg-kpi-grid">
        <article class="yg-kpi-card">
          <span class="yg-kpi-label">New Requests</span>
          <div class="yg-kpi-value">${Number(k.newRequests || 0)}</div>
        </article>
        <article class="yg-kpi-card">
          <span class="yg-kpi-label">Active Jobs</span>
          <div class="yg-kpi-value">${Number(k.activeJobs || 0)}</div>
        </article>
        <article class="yg-kpi-card">
          <span class="yg-kpi-label">Rating</span>
          <div class="yg-kpi-value" style="color:var(--color-brand-saffron-dark, #b45309);">${Number(k.rating || 5).toFixed(1)} ★</div>
        </article>
        <article class="yg-kpi-card">
          <span class="yg-kpi-label">Plan Status</span>
          <div class="yg-kpi-value" style="color:var(--color-brand-teal); font-size:1.35rem;">${esc(planLabel)} (${esc(k.planStatus || 'active')})</div>
        </article>
      </div>

      <div class="yg-card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px;">
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <h2 style="margin:0; font-family:var(--font-display); font-size:1.15rem;">${esc(p.businessName || 'Complete Your Expert Profile')}</h2>
            <span class="yg-pill" style="background:${p.available ? 'rgba(13,148,136,0.12)' : 'rgba(220,38,38,0.12)'}; color:${p.available ? 'var(--color-brand-teal)' : '#b91c1c'};">
              ${p.available ? 'Available for Requests' : 'Paused / Unavailable'}
            </span>
          </div>
          <p class="section-subtitle" style="margin:6px 0 0;">
            ${esc(p.category || 'Travel Agents')} · ${esc((p.cities || []).join(', ') || 'Jaipur')} · Starting ${formatINR(p.startingPriceINR || 1500)}
          </p>
        </div>
        <button type="button" class="btn btn-primary" id="yg-goto-profile">Edit Expert Profile</button>
      </div>
    </div>
  `;
}

function renderProfileSection() {
  if (agentState.loading) {
    return `<div class="yg-skeleton" style="height:320px;"></div>`;
  }
  if (agentState.error) {
    return `
      <div class="yg-card" style="text-align:center; padding:var(--space-xl);">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(agentState.error)}</p>
        <button type="button" class="btn btn-primary" id="yg-profile-retry">Retry</button>
      </div>
    `;
  }
  const p = agentState.profile || {};
  const selectedCities = new Set(p.cities || ['Jaipur']);
  const selectedLangs = new Set(p.languages || ['Hindi', 'English']);
  const extraCities = (p.cities || []).filter(c => !EXPERTS_CONFIG.cities.includes(c));
  const extraLangs = (p.languages || []).filter(l => !EXPERTS_CONFIG.languages.includes(l));
  const services = Array.isArray(p.services) && p.services.length
    ? p.services
    : [{ name: 'Full-Day Local Consultation', priceINR: p.startingPriceINR || 1500 }];

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div>
        <span class="section-badge-pill">FIND EXPERTS LISTING</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Agent Profile</h1>
        <p class="section-subtitle" style="margin:0;">Your profile is stored in D1 and displayed live in Bookings → Find Experts.</p>
      </div>
      ${renderBanner()}
      <form id="yg-profile-form" class="yg-card" style="display:flex; flex-direction:column; gap:var(--space-md);">
        <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; padding-bottom:12px; border-bottom:1px solid var(--color-border-subtle);">
          <div style="display:flex; align-items:center; gap:12px;">
            <img id="yg-photo-preview" src="${esc(p.photoUrl || 'assets/brand/yatrasathi-mark.svg')}" alt="Profile preview" style="width:52px; height:52px; border-radius:50%; object-fit:cover; border:2px solid var(--color-brand-ink); background:var(--color-surface-muted);">
            <div>
              <div style="font-weight:700;">Listing Availability</div>
              <div style="font-size:0.8rem; color:var(--color-text-muted);">Toggle off to temporarily hide your profile from Find Experts.</div>
            </div>
          </div>
          <label class="yg-check-chip" style="padding:8px 14px;">
            <input type="checkbox" id="yg-prof-available" ${p.available !== false ? 'checked' : ''}>
            <span>Available for New Requests</span>
          </label>
        </div>

        <div class="yg-form-grid">
          <label class="yg-field">Business / Expert Name
            <input type="text" class="yg-input" id="yg-prof-name" value="${esc(p.businessName)}" required minlength="2" placeholder="e.g. Pink City Heritage Walks">
          </label>
          <label class="yg-field">Primary Category
            <select class="yg-select" id="yg-prof-category">
              ${EXPERTS_CONFIG.categories.map(c => `<option value="${esc(c)}"${p.category === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </label>
          <label class="yg-field">Starting Price (INR)
            <input type="number" class="yg-input" id="yg-prof-price" value="${Number(p.startingPriceINR || 1500)}" min="100" step="50" required>
          </label>
          <label class="yg-field">Years of Experience
            <input type="number" class="yg-input" id="yg-prof-exp" value="${Number(p.experienceYears || 1)}" min="0" max="60" required>
          </label>
          <label class="yg-field">Profile Photo URL (optional)
            <input type="url" class="yg-input" id="yg-prof-photo" value="${esc(p.photoUrl)}" placeholder="https://...">
          </label>
          <label class="yg-field">Google Place ID (optional)
            <input type="text" class="yg-input" id="yg-prof-placeid" value="${esc(p.googlePlaceId)}" placeholder="e.g. ChIJ...">
          </label>
        </div>

        <div class="yg-field">
          <span>Service Cities</span>
          <div class="yg-check-grid">
            ${EXPERTS_CONFIG.cities.map(c => `
              <label class="yg-check-chip">
                <input type="checkbox" name="yg-city" value="${esc(c)}" ${selectedCities.has(c) ? 'checked' : ''}>
                <span>${esc(c)}</span>
              </label>
            `).join('')}
          </div>
          <input type="text" class="yg-input" id="yg-prof-extra-cities" value="${esc(extraCities.join(', '))}" placeholder="Other cities (comma-separated, optional)">
        </div>

        <div class="yg-field">
          <span>Languages Spoken</span>
          <div class="yg-check-grid">
            ${EXPERTS_CONFIG.languages.map(l => `
              <label class="yg-check-chip">
                <input type="checkbox" name="yg-lang" value="${esc(l)}" ${selectedLangs.has(l) ? 'checked' : ''}>
                <span>${esc(l)}</span>
              </label>
            `).join('')}
          </div>
          <input type="text" class="yg-input" id="yg-prof-extra-langs" value="${esc(extraLangs.join(', '))}" placeholder="Other languages (comma-separated, optional)">
        </div>

        <div class="yg-field">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span>Services &amp; Prices</span>
            <button type="button" class="btn btn-secondary" id="yg-add-service" style="min-height:32px; padding:4px 10px; font-size:0.78rem;">+ Add Service</button>
          </div>
          <div id="yg-services-list" style="display:flex; flex-direction:column; gap:8px;">
            ${services.map(s => `
              <div class="yg-service-row">
                <input type="text" class="yg-input yg-svc-name" value="${esc(s.name)}" placeholder="Service title" required>
                <input type="number" class="yg-input yg-svc-price" value="${Number(s.priceINR || 0)}" min="0" step="50" placeholder="INR" required>
                <button type="button" class="btn btn-secondary yg-svc-remove" style="min-height:38px; padding:4px 10px;">Remove</button>
              </div>
            `).join('')}
          </div>
        </div>

        <label class="yg-field">Bio &amp; Specialties
          <textarea class="yg-textarea" id="yg-prof-bio" placeholder="Tell travelers about your expertise, routes, and inclusions...">${esc(p.bio)}</textarea>
        </label>

        <div style="display:flex; justify-content:flex-end; gap:10px;">
          <button type="submit" class="btn btn-primary" id="yg-prof-save">Save Profile to D1</button>
        </div>
      </form>
    </div>
  `;
}

function renderPlaceholderSection(sec) {
  const titles = {
    requests: 'Requests & Quotes',
    jobs: 'Active Jobs',
    reviews: 'Customer Reviews',
    analytics: 'Partner Analytics',
    subscription: 'Plan & Subscription',
  };
  return `
    <div class="yg-card" style="padding:var(--space-2xl) var(--space-lg); text-align:center;">
      <span class="yg-pill" style="background:var(--color-brand-saffron); color:var(--color-brand-ink);">Next Step</span>
      <h1 class="section-main-heading" style="margin:10px 0 6px;">${esc(titles[sec] || sec)}</h1>
      <p class="section-subtitle" style="margin:0 auto; max-width:480px;">This Agent Portal section will be implemented in the next step.</p>
    </div>
  `;
}

function bindProfileEvents(container) {
  container.querySelector('#yg-profile-retry')?.addEventListener('click', loadProfile);
  const photoInput = container.querySelector('#yg-prof-photo');
  const photoPreview = container.querySelector('#yg-photo-preview');
  photoInput?.addEventListener('input', () => {
    const val = photoInput.value.trim();
    if (photoPreview) photoPreview.src = val || 'assets/brand/yatrasathi-mark.svg';
  });

  const svcList = container.querySelector('#yg-services-list');
  const wireRemove = (btn) => {
    btn.addEventListener('click', () => {
      if (svcList && svcList.querySelectorAll('.yg-service-row').length > 1) {
        btn.closest('.yg-service-row')?.remove();
      }
    });
  };
  svcList?.querySelectorAll('.yg-svc-remove').forEach(wireRemove);

  container.querySelector('#yg-add-service')?.addEventListener('click', () => {
    if (!svcList) return;
    const row = document.createElement('div');
    row.className = 'yg-service-row';
    row.innerHTML = `
      <input type="text" class="yg-input yg-svc-name" placeholder="Service title" required>
      <input type="number" class="yg-input yg-svc-price" value="1500" min="0" step="50" placeholder="INR" required>
      <button type="button" class="btn btn-secondary yg-svc-remove" style="min-height:38px; padding:4px 10px;">Remove</button>
    `;
    wireRemove(row.querySelector('.yg-svc-remove'));
    svcList.appendChild(row);
  });

  container.querySelector('#yg-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = container.querySelector('#yg-prof-save');
    const cities = [
      ...Array.from(container.querySelectorAll('input[name="yg-city"]:checked')).map(el => el.value),
      ...(container.querySelector('#yg-prof-extra-cities')?.value || '').split(',').map(s => s.trim()).filter(Boolean),
    ];
    const languages = [
      ...Array.from(container.querySelectorAll('input[name="yg-lang"]:checked')).map(el => el.value),
      ...(container.querySelector('#yg-prof-extra-langs')?.value || '').split(',').map(s => s.trim()).filter(Boolean),
    ];
    const services = Array.from(container.querySelectorAll('.yg-service-row')).map(row => ({
      name: row.querySelector('.yg-svc-name')?.value.trim() || '',
      priceINR: Number(row.querySelector('.yg-svc-price')?.value || 0),
    })).filter(s => s.name);

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    try {
      const res = await agentFetch('/api/agent/profile', {
        method: 'PUT',
        body: JSON.stringify({
          businessName: container.querySelector('#yg-prof-name').value.trim(),
          category: container.querySelector('#yg-prof-category').value,
          startingPriceINR: Number(container.querySelector('#yg-prof-price').value),
          experienceYears: Number(container.querySelector('#yg-prof-exp').value),
          photoUrl: container.querySelector('#yg-prof-photo').value.trim(),
          googlePlaceId: container.querySelector('#yg-prof-placeid').value.trim(),
          bio: container.querySelector('#yg-prof-bio').value.trim(),
          available: Boolean(container.querySelector('#yg-prof-available').checked),
          cities: Array.from(new Set(cities)),
          languages: Array.from(new Set(languages)),
          services,
        }),
      });
      agentState.profile = res.profile;
      document.getElementById('yg-context-business').textContent = res.profile.businessName || 'Local Expert';
      agentState.banner = { type: 'ok', text: res.message || 'Profile saved.' };
      renderMain();
    } catch (err) {
      agentState.banner = { type: 'err', text: err?.message || 'Failed to save profile.' };
      renderMain();
    }
  });
}

function renderMain() {
  const container = document.getElementById('yg-main-content');
  if (!container) return;
  document.querySelectorAll('[data-agent-section]').forEach(btn => {
    const active = btn.getAttribute('data-agent-section') === agentState.activeSection;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  if (agentState.activeSection === 'overview') {
    container.innerHTML = renderOverviewSection();
    container.querySelector('#yg-overview-retry')?.addEventListener('click', loadOverview);
    container.querySelector('#yg-overview-refresh')?.addEventListener('click', loadOverview);
    container.querySelector('#yg-goto-profile')?.addEventListener('click', () => {
      agentState.activeSection = 'profile';
      try { history.replaceState(null, '', '#profile'); } catch {}
      loadActiveSection();
    });
  } else if (agentState.activeSection === 'requests') {
    container.innerHTML = renderRequestsSection();
    bindRequestsEvents(container);
  } else if (agentState.activeSection === 'jobs') {
    container.innerHTML = renderJobsSection();
    bindJobsEvents(container);
  } else if (agentState.activeSection === 'profile') {
    container.innerHTML = renderProfileSection();
    bindProfileEvents(container);
  } else if (agentState.activeSection === 'reviews') {
    container.innerHTML = renderReviewsSection();
    bindReviewsEvents(container);
  } else if (agentState.activeSection === 'analytics') {
    container.innerHTML = renderAnalyticsSection();
    bindAnalyticsEvents(container);
  } else if (agentState.activeSection === 'subscription') {
    container.innerHTML = renderSubscriptionSection();
    bindSubscriptionEvents(container);
  } else {
    container.innerHTML = renderPlaceholderSection(agentState.activeSection);
  }
}

async function loadOverview() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    const data = await agentFetch('/api/agent/overview');
    agentState.overview = data;
    agentState.profile = data.profile;
    document.getElementById('yg-context-business').textContent = data.profile?.businessName || agentState.user?.name || 'Local Expert';
    const planLabel = data.kpis?.planId === 'pro' ? 'Pro Plan' : 'Starter Plan';
    document.getElementById('yg-context-plan').textContent = `${planLabel} • D1 Live`;
  } catch (err) {
    agentState.error = err?.message || 'Unable to load agent overview.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

async function loadProfile() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    const data = await agentFetch('/api/agent/profile');
    agentState.profile = data.profile;
  } catch (err) {
    agentState.error = err?.message || 'Unable to load profile.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

function renderRequestsSection() {
  const q = agentState.quota || { planId: 'starter', used: 0, limit: 15 };
  const limitReached = q.limit !== null && q.used >= q.limit;
  const quotaText = q.limit === null ? `${q.used} quotes sent (Pro Unlimited)` : `${q.used} / ${q.limit} quotes used this month`;

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px;">
        <div>
          <span class="section-badge-pill">INCOMING LEADS</span>
          <h1 class="section-main-heading" style="margin:6px 0 4px;">Requests &amp; Quotes</h1>
          <p class="section-subtitle" style="margin:0;">Requests addressed to you or matching your category and cities. Phone numbers are masked until a quote is accepted.</p>
        </div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <span class="yg-pill" style="background:${limitReached ? 'rgba(220,38,38,0.12)' : 'rgba(13,148,136,0.12)'}; color:${limitReached ? '#b91c1c' : 'var(--color-brand-teal)'};">${esc(quotaText)}</span>
          <button type="button" class="btn btn-secondary" id="yg-req-refresh">Refresh</button>
        </div>
      </div>
      ${renderBanner()}
      ${limitReached ? `
        <div class="yg-banner yg-banner--err" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <span>Starter monthly quote limit reached (${q.used}/${q.limit}). Upgrade to Pro for unlimited quotes.</span>
          <button type="button" class="btn btn-primary" id="yg-req-upgrade" style="min-height:32px; padding:4px 12px; font-size:0.8rem;">Upgrade to Pro</button>
        </div>` : ''}
      ${agentState.loading ? `<div class="yg-skeleton" style="height:220px;"></div>` : ''}
      ${!agentState.loading && agentState.error ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-lg);">
          <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(agentState.error)}</p>
          <button type="button" class="btn btn-primary" id="yg-req-retry">Retry</button>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && agentState.requests.length === 0 ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-xl);">
          <p class="section-subtitle" style="margin:0;">No matching requests in your cities &amp; category yet.</p>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && agentState.requests.length > 0 ? `
        <div style="display:flex; flex-direction:column; gap:var(--space-md);">
          ${agentState.requests.map(r => `
            <article class="yg-card" style="display:flex; flex-direction:column; gap:12px;">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:8px;">
                <div>
                  <span class="yg-pill">${esc(r.city)} · ${esc(r.category)}</span>
                  <h2 style="margin:6px 0 2px; font-family:var(--font-display); font-size:1.1rem;">${esc(r.userName)} — ${r.days}d · ${r.travelers} travelers</h2>
                  <div style="font-size:0.8rem; color:var(--color-text-muted);">
                    Travel Date: ${esc(r.travelDate || 'Flexible')} · Budget: ${formatINR(r.budgetINR)} · Contact: ${esc(r.userPhone)}
                  </div>
                </div>
                <span class="yg-pill" style="background:${r.status === 'Accepted' ? 'rgba(13,148,136,0.14)' : 'var(--color-surface-muted)'}; color:${r.status === 'Accepted' ? 'var(--color-brand-teal)' : 'var(--color-text-primary)'};">${esc(r.status)}</span>
              </div>
              <p style="margin:0; font-size:0.88rem; color:var(--color-text-secondary);">${esc(r.notes)}</p>

              ${r.myQuotes && r.myQuotes.length ? `
                <div style="background:var(--color-surface-muted); padding:10px 12px; border-radius:var(--radius-md); font-size:0.84rem;">
                  <strong>Your Quotes:</strong>
                  ${r.myQuotes.map(qt => `<div>${formatINR(qt.amount_inr)} — <strong>${esc(qt.status)}</strong> ${qt.inclusions ? `(${esc(qt.inclusions)})` : ''}</div>`).join('')}
                </div>` : ''}

              ${r.status !== 'Accepted' && r.status !== 'Cancelled' && r.status !== 'Completed' ? `
                <form class="yg-quote-form" data-req-id="${esc(r.id)}" style="display:grid; grid-template-columns:130px 1fr auto; gap:8px; align-items:center;">
                  <input type="number" class="yg-input yg-qt-amt" placeholder="Quote INR" min="100" step="50" required ${limitReached ? 'disabled' : ''}>
                  <input type="text" class="yg-input yg-qt-inc" placeholder="Inclusions (e.g. guide, transport, tickets)" ${limitReached ? 'disabled' : ''}>
                  <button type="submit" class="btn btn-primary" style="min-height:40px;" ${limitReached ? 'disabled' : ''}>Send Quote</button>
                </form>` : ''}

              <div style="border-top:1px solid var(--color-border-subtle); padding-top:10px; display:flex; flex-direction:column; gap:8px;">
                <strong style="font-size:0.82rem;">Thread (${(r.messages || []).length})</strong>
                ${(r.messages || []).map(m => `
                  <div style="font-size:0.83rem; padding:6px 10px; border-radius:var(--radius-md); background:${m.senderRole === 'agent' ? 'rgba(13,148,136,0.08)' : 'var(--color-surface-muted)'};">
                    <strong>${esc(m.senderName)} (${esc(m.senderRole)}):</strong> ${esc(m.body)}
                  </div>
                `).join('')}
                <form class="yg-msg-form" data-msg-req="${esc(r.id)}" style="display:flex; gap:8px;">
                  <input type="text" class="yg-input yg-msg-input" placeholder="Reply to traveler (phone numbers masked before acceptance)..." required style="flex:1;">
                  <button type="submit" class="btn btn-secondary" style="min-height:40px;">Send</button>
                </form>
              </div>
            </article>
          `).join('')}
        </div>` : ''}
    </div>
  `;
}

async function loadRequests() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    const data = await agentFetch('/api/agent/requests');
    agentState.requests = data.requests || [];
    agentState.quota = data.quota || { planId: 'starter', used: 0, limit: 15 };
  } catch (err) {
    agentState.error = err?.message || 'Unable to load requests.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

function bindRequestsEvents(container) {
  container.querySelector('#yg-req-refresh')?.addEventListener('click', loadRequests);
  container.querySelector('#yg-req-retry')?.addEventListener('click', loadRequests);
  container.querySelector('#yg-req-upgrade')?.addEventListener('click', () => {
    agentState.activeSection = 'subscription';
    try { history.replaceState(null, '', '#subscription'); } catch {}
    loadActiveSection();
  });

  container.querySelectorAll('.yg-quote-form').forEach(form => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const reqId = form.getAttribute('data-req-id');
      const amountINR = Number(form.querySelector('.yg-qt-amt').value);
      const inclusions = form.querySelector('.yg-qt-inc').value.trim();
      try {
        const res = await agentFetch(`/api/agent/requests/${encodeURIComponent(reqId)}/quotes`, {
          method: 'POST',
          body: JSON.stringify({ amountINR, inclusions }),
        });
        agentState.banner = { type: 'ok', text: res.message || 'Quote sent.' };
        await loadRequests();
      } catch (err) {
        agentState.banner = { type: 'err', text: err?.message || 'Failed to send quote.' };
        renderMain();
      }
    });
  });

  container.querySelectorAll('.yg-msg-form').forEach(form => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const reqId = form.getAttribute('data-msg-req');
      const input = form.querySelector('.yg-msg-input');
      const text = input.value.trim();
      if (!text) return;
      try {
        await agentFetch(`/api/agent/requests/${encodeURIComponent(reqId)}/messages`, {
          method: 'POST',
          body: JSON.stringify({ body: text }),
        });
        input.value = '';
        await loadRequests();
      } catch (err) {
        agentState.banner = { type: 'err', text: err?.message || 'Failed to send message.' };
        renderMain();
      }
    });
  });
}

function renderJobsSection() {
  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px;">
        <div>
          <span class="section-badge-pill">CONFIRMED BOOKINGS</span>
          <h1 class="section-main-heading" style="margin:6px 0 4px;">Jobs</h1>
          <p class="section-subtitle" style="margin:0;">Accepted quotes become active jobs with traveler contact unlocked.</p>
        </div>
        <button type="button" class="btn btn-secondary" id="yg-jobs-refresh">Refresh</button>
      </div>
      ${renderBanner()}
      ${agentState.loading ? `<div class="yg-skeleton" style="height:200px;"></div>` : ''}
      ${!agentState.loading && agentState.error ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-lg);">
          <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(agentState.error)}</p>
          <button type="button" class="btn btn-primary" id="yg-jobs-retry">Retry</button>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && agentState.jobs.length === 0 ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-xl);">
          <p class="section-subtitle" style="margin:0;">No active jobs yet. Send quotes in Requests &amp; Quotes to win bookings.</p>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && agentState.jobs.length > 0 ? `
        <div style="display:flex; flex-direction:column; gap:var(--space-md);">
          ${agentState.jobs.map(j => `
            <article class="yg-card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
              <div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <strong style="font-family:var(--font-display); font-size:1.1rem;">${esc(j.city)} · ${esc(j.category)}</strong>
                  <span class="yg-pill" style="background:rgba(13,148,136,0.12); color:var(--color-brand-teal);">${esc(j.status)}</span>
                </div>
                <div style="font-size:0.84rem; color:var(--color-text-secondary); margin-top:4px;">
                  Traveler: <strong>${esc(j.user_name || 'Traveler')}</strong> · Phone: <strong>${esc(j.user_phone || 'Not provided')}</strong> · Date: ${esc(j.travel_date || 'Flexible')}
                </div>
                <div style="font-size:0.84rem; color:var(--color-text-muted); margin-top:2px;">
                  Total: <strong>${formatINR(j.total_inr)}</strong> · 25% Deposit: ${formatINR(j.deposit_inr)}
                </div>
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                ${j.status === 'Active' ? `<button type="button" class="btn btn-secondary" data-job-id="${esc(j.id)}" data-job-status="In Progress">Start Job</button>` : ''}
                ${j.status !== 'Completed' ? `<button type="button" class="btn btn-primary" data-job-id="${esc(j.id)}" data-job-status="Completed">Mark Completed</button>` : ''}
              </div>
            </article>
          `).join('')}
        </div>` : ''}
    </div>
  `;
}

async function loadJobs() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    const data = await agentFetch('/api/agent/jobs');
    agentState.jobs = data.jobs || [];
  } catch (err) {
    agentState.error = err?.message || 'Unable to load jobs.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

function bindJobsEvents(container) {
  container.querySelector('#yg-jobs-refresh')?.addEventListener('click', loadJobs);
  container.querySelector('#yg-jobs-retry')?.addEventListener('click', loadJobs);
  container.querySelectorAll('[data-job-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await agentFetch(`/api/agent/jobs/${encodeURIComponent(btn.getAttribute('data-job-id'))}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: btn.getAttribute('data-job-status') }),
        });
        agentState.banner = { type: 'ok', text: res.message };
        await loadJobs();
      } catch (err) {
        agentState.banner = { type: 'err', text: err?.message || 'Status update failed.' };
        renderMain();
      }
    });
  });
}

function openSubscriptionPaymentModal({ planId, planName, amountINR, billingCycle }) {
  let bd = document.getElementById('yg-modal-backdrop');
  if (!bd) {
    bd = document.createElement('div');
    bd.id = 'yg-modal-backdrop';
    bd.className = 'yg-modal-backdrop';
    document.body.appendChild(bd);
  }
  bd.innerHTML = `
    <div class="yg-modal" role="dialog" aria-modal="true" aria-labelledby="yg-pay-title">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <h2 id="yg-pay-title" style="margin:0; font-family:var(--font-display); font-size:1.2rem;">Confirm ${esc(planName)} Plan</h2>
        <button type="button" class="btn btn-secondary" id="yg-pay-close" style="min-height:32px; padding:4px 10px;">Close</button>
      </div>
      <div style="background:var(--color-surface-muted); padding:10px 12px; border-radius:var(--radius-md); font-size:0.88rem;">
        <div><strong>Plan:</strong> ${esc(planName)} (${esc(billingCycle)})</div>
        <div><strong>Total Payable:</strong> ${formatINR(amountINR)}</div>
        <div style="font-size:0.76rem; color:var(--color-text-muted); margin-top:4px;">Mock payment step (TODO: Razorpay Subscriptions)</div>
      </div>
      <form id="yg-pay-form" style="display:flex; flex-direction:column; gap:10px;">
        <label class="yg-field">Payment Method
          <select class="yg-select" id="yg-pay-method">
            <option value="upi">UPI (VPA)</option>
            <option value="card">Card (Visa / Mastercard / RuPay)</option>
          </select>
        </label>
        <label class="yg-field" id="yg-pay-upi-wrap">UPI ID
          <input type="text" class="yg-input" id="yg-pay-upi" value="partner@upi" placeholder="name@upi">
        </label>
        <label class="yg-field" id="yg-pay-card-wrap" hidden>Card Number
          <input type="text" class="yg-input" id="yg-pay-card" placeholder="4111 1111 1111 1111" inputmode="numeric">
        </label>
        <div id="yg-pay-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="yg-pay-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="yg-pay-submit">Pay ${formatINR(amountINR)}</button>
        </div>
      </form>
    </div>
  `;
  bd.hidden = false;
  const close = () => { bd.hidden = true; bd.innerHTML = ''; };
  bd.querySelector('#yg-pay-close')?.addEventListener('click', close);
  bd.querySelector('#yg-pay-cancel')?.addEventListener('click', close);

  const methodSel = bd.querySelector('#yg-pay-method');
  const upiWrap = bd.querySelector('#yg-pay-upi-wrap');
  const cardWrap = bd.querySelector('#yg-pay-card-wrap');
  methodSel?.addEventListener('change', () => {
    const isCard = methodSel.value === 'card';
    upiWrap.hidden = isCard;
    cardWrap.hidden = !isCard;
  });

  bd.querySelector('#yg-pay-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = bd.querySelector('#yg-pay-err');
    const isCard = methodSel.value === 'card';
    const upi = bd.querySelector('#yg-pay-upi').value.trim();
    const card = bd.querySelector('#yg-pay-card').value.replace(/\s+/g, '');
    if (!isCard && !validateUpiVpa(upi)) {
      errEl.textContent = 'Please enter a valid UPI VPA (e.g. name@upi).';
      errEl.hidden = false;
      return;
    }
    if (isCard && !validateLuhn(card)) {
      errEl.textContent = 'Please enter a valid card number.';
      errEl.hidden = false;
      return;
    }
    const submitBtn = bd.querySelector('#yg-pay-submit');
    submitBtn.disabled = true;
    try {
      const res = await agentFetch('/api/agent/subscription/change', {
        method: 'POST',
        body: JSON.stringify({
          planId,
          billingCycle,
          paymentRef: `MOCK_${isCard ? 'CARD' : 'UPI'}_${Date.now()}`,
        }),
      });
      close();
      agentState.banner = { type: 'ok', text: res.message };
      await loadSubscription();
    } catch (err) {
      errEl.textContent = err?.message || 'Payment failed.';
      errEl.hidden = false;
      submitBtn.disabled = false;
    }
  });
}

function renderSubscriptionSection() {
  const s = agentState.subscription;
  const cycle = agentState.billingCycle || 'monthly';
  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px;">
        <div>
          <span class="section-badge-pill">PLANS &amp; BILLING</span>
          <h1 class="section-main-heading" style="margin:6px 0 4px;">Subscription</h1>
          <p class="section-subtitle" style="margin:0;">Manage your Starter or Pro plan, usage meters, 14-day Pro trial, and mock invoices.</p>
        </div>
        <button type="button" class="btn btn-secondary" id="yg-sub-refresh">Refresh</button>
      </div>
      ${renderBanner()}
      ${agentState.loading ? `<div class="yg-skeleton" style="height:240px;"></div>` : ''}
      ${!agentState.loading && agentState.error ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-lg);">
          <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(agentState.error)}</p>
          <button type="button" class="btn btn-primary" id="yg-sub-retry">Retry</button>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && s ? (() => {
        const cur = s.current || {};
        const u = s.usage || {};
        return `
          <div class="yg-card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px;">
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <h2 style="margin:0; font-family:var(--font-display); font-size:1.2rem;">Current Plan: ${esc(cur.planId === 'pro' ? 'Pro' : 'Starter')}</h2>
                <span class="yg-pill" style="background:rgba(13,148,136,0.12); color:var(--color-brand-teal);">${esc(cur.status || 'starter_free')}</span>
                ${cur.cancelAtPeriodEnd ? `<span class="yg-pill" style="background:rgba(217,119,6,0.14); color:#b45309;">Cancels at period end</span>` : ''}
              </div>
              <div style="font-size:0.84rem; color:var(--color-text-muted); margin-top:4px;">
                Quotes this month: <strong>${u.quotesUsed}</strong> / ${u.quoteLimit ?? 'Unlimited'} ·
                Cities: <strong>${u.citiesUsed}</strong> / ${u.cityLimit ?? 'Unlimited'} ·
                Photos: <strong>${u.photosUsed}</strong> / ${u.photoLimit ?? 'Unlimited'}
              </div>
              ${cur.currentPeriodEnd ? `<div style="font-size:0.8rem; color:var(--color-text-muted); margin-top:2px;">Period ends: ${esc(String(cur.currentPeriodEnd).slice(0, 10))}</div>` : ''}
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              ${s.canStartTrial ? `<button type="button" class="btn btn-primary" id="yg-start-trial">Start 14-Day Free Pro Trial</button>` : ''}
              ${(cur.status === 'active' || cur.status === 'trial') && !cur.cancelAtPeriodEnd ? `<button type="button" class="btn btn-secondary" id="yg-cancel-sub">Cancel at Period End</button>` : ''}
            </div>
          </div>

          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:0.85rem; font-weight:700;">Billing Cycle:</span>
            <button type="button" class="btn ${cycle === 'monthly' ? 'btn-primary' : 'btn-secondary'}" id="yg-cycle-monthly" style="min-height:34px; padding:4px 12px; font-size:0.82rem;">Monthly</button>
            <button type="button" class="btn ${cycle === 'annual' ? 'btn-primary' : 'btn-secondary'}" id="yg-cycle-annual" style="min-height:34px; padding:4px 12px; font-size:0.82rem;">Annual (Save 15%)</button>
          </div>

          <div class="yg-form-grid">
            ${(s.plans || []).map(pl => {
              const price = cycle === 'annual' ? pl.annualPriceINR : pl.monthlyPriceINR;
              const isCurrent = cur.planId === pl.id && cur.status !== 'expired';
              return `
                <article class="yg-card" style="display:flex; flex-direction:column; gap:10px; ${pl.id === 'pro' ? 'border:2px solid var(--color-brand-ink); box-shadow:var(--shadow-sticker);' : ''}">
                  <div style="display:flex; justify-content:space-between; align-items:center;">
                    <h3 style="margin:0; font-family:var(--font-display); font-size:1.15rem;">${esc(pl.name)}</h3>
                    ${pl.id === 'pro' ? `<span class="yg-pill" style="background:var(--color-brand-saffron); color:var(--color-brand-ink);">Featured Boost</span>` : ''}
                  </div>
                  <div style="font-size:1.45rem; font-weight:800; color:var(--color-brand-teal);">${formatINR(price)} <span style="font-size:0.8rem; font-weight:600; color:var(--color-text-muted);">/ ${cycle === 'annual' ? 'year' : 'month'}</span></div>
                  <ul style="margin:0; padding-left:18px; font-size:0.84rem; color:var(--color-text-secondary); flex:1;">
                    ${(pl.features || []).map(f => `<li>${esc(f)}</li>`).join('')}
                  </ul>
                  <button type="button" class="btn ${pl.id === 'pro' ? 'btn-primary' : 'btn-secondary'}" data-choose-plan="${esc(pl.id)}" data-plan-name="${esc(pl.name)}" data-plan-price="${price}" ${isCurrent && cur.status === 'active' && cur.billingCycle === cycle ? 'disabled' : ''}>
                    ${isCurrent && cur.status === 'active' && cur.billingCycle === cycle ? 'Current Plan' : (pl.id === 'pro' ? 'Upgrade to Pro' : 'Switch to Starter')}
                  </button>
                </article>
              `;
            }).join('')}
          </div>

          <div class="yg-card">
            <h3 style="margin:0 0 10px; font-family:var(--font-display); font-size:1.05rem;">Invoices (${(s.invoices || []).length})</h3>
            ${(s.invoices || []).length === 0
              ? `<p class="section-subtitle" style="margin:0;">No invoices recorded yet.</p>`
              : `<div style="overflow-x:auto;">
                  <table style="width:100%; border-collapse:collapse; font-size:0.84rem; text-align:left;">
                    <thead><tr style="border-bottom:1.5px solid var(--color-border-subtle);"><th style="padding:8px;">Invoice</th><th style="padding:8px;">Plan</th><th style="padding:8px;">Amount</th><th style="padding:8px;">Status</th><th style="padding:8px;">Issued</th></tr></thead>
                    <tbody>
                      ${s.invoices.map(inv => `
                        <tr style="border-bottom:1px solid var(--color-border-subtle);">
                          <td style="padding:8px; font-family:monospace;">${esc(inv.id)}</td>
                          <td style="padding:8px; text-transform:capitalize;">${esc(inv.plan_id)}</td>
                          <td style="padding:8px;">${formatINR(inv.amount_inr)}</td>
                          <td style="padding:8px;">${esc(inv.status)}</td>
                          <td style="padding:8px;">${esc(String(inv.issued_at || '').slice(0, 10))}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>`}
          </div>
        `;
      })() : ''}
    </div>
  `;
}

async function loadSubscription() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    agentState.subscription = await agentFetch('/api/agent/subscription');
    const cur = agentState.subscription?.current;
    document.getElementById('yg-context-plan').textContent = `${cur?.planId === 'pro' ? 'Pro' : 'Starter'} Plan • D1 Live`;
  } catch (err) {
    agentState.error = err?.message || 'Unable to load subscription.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

function bindSubscriptionEvents(container) {
  container.querySelector('#yg-sub-refresh')?.addEventListener('click', loadSubscription);
  container.querySelector('#yg-sub-retry')?.addEventListener('click', loadSubscription);
  container.querySelector('#yg-cycle-monthly')?.addEventListener('click', () => {
    agentState.billingCycle = 'monthly';
    renderMain();
  });
  container.querySelector('#yg-cycle-annual')?.addEventListener('click', () => {
    agentState.billingCycle = 'annual';
    renderMain();
  });
  container.querySelector('#yg-start-trial')?.addEventListener('click', async () => {
    try {
      const res = await agentFetch('/api/agent/subscription/trial', { method: 'POST' });
      agentState.banner = { type: 'ok', text: res.message };
      await loadSubscription();
    } catch (err) {
      agentState.banner = { type: 'err', text: err?.message || 'Could not start trial.' };
      renderMain();
    }
  });
  container.querySelector('#yg-cancel-sub')?.addEventListener('click', async () => {
    try {
      const res = await agentFetch('/api/agent/subscription/cancel', { method: 'POST' });
      agentState.banner = { type: 'ok', text: res.message };
      await loadSubscription();
    } catch (err) {
      agentState.banner = { type: 'err', text: err?.message || 'Could not cancel subscription.' };
      renderMain();
    }
  });
  container.querySelectorAll('[data-choose-plan]').forEach(btn => {
    btn.addEventListener('click', () => openSubscriptionPaymentModal({
      planId: btn.getAttribute('data-choose-plan'),
      planName: btn.getAttribute('data-plan-name'),
      amountINR: Number(btn.getAttribute('data-plan-price')),
      billingCycle: agentState.billingCycle || 'monthly',
    }));
  });
}

function renderAnalyticsSection() {
  const a = agentState.analytics;
  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px;">
        <div>
          <span class="section-badge-pill">PERFORMANCE</span>
          <h1 class="section-main-heading" style="margin:6px 0 4px;">Analytics</h1>
          <p class="section-subtitle" style="margin:0;">Track profile views on Starter, or unlock quote conversion and top cities on Pro.</p>
        </div>
        <button type="button" class="btn btn-secondary" id="yg-an-refresh">Refresh</button>
      </div>
      ${agentState.loading ? `<div class="yg-skeleton" style="height:220px;"></div>` : ''}
      ${!agentState.loading && agentState.error ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-lg);">
          <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(agentState.error)}</p>
          <button type="button" class="btn btn-primary" id="yg-an-retry">Retry</button>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && a ? `
        <div class="yg-kpi-grid">
          <article class="yg-kpi-card">
            <span class="yg-kpi-label">Profile Views</span>
            <div class="yg-kpi-value">${Number(a.profileViews || 0)}</div>
          </article>
          ${!a.locked ? `
            <article class="yg-kpi-card">
              <span class="yg-kpi-label">Quote Requests</span>
              <div class="yg-kpi-value">${Number(a.quoteRequests || 0)}</div>
            </article>
            <article class="yg-kpi-card">
              <span class="yg-kpi-label">Quote-to-Booking</span>
              <div class="yg-kpi-value" style="color:var(--color-brand-teal);">${Number(a.conversionPct || 0)}%</div>
            </article>
            <article class="yg-kpi-card">
              <span class="yg-kpi-label">Accepted Jobs</span>
              <div class="yg-kpi-value">${Number(a.acceptedJobs || 0)}</div>
            </article>
          ` : `
            <article class="yg-kpi-card" style="grid-column: span 3; border:2px dashed var(--color-border-default);">
              <span class="yg-kpi-label">Pro Analytics Locked</span>
              <p class="section-subtitle" style="margin:4px 0 10px;">Quote requests, quote-to-booking conversion, and top cities require a Pro plan.</p>
              <button type="button" class="btn btn-primary" id="yg-an-upgrade" style="align-self:flex-start;">Upgrade to Pro</button>
            </article>
          `}
        </div>
        ${!a.locked ? `
          <div class="yg-card">
            <h2 style="margin:0 0 10px; font-family:var(--font-display); font-size:1.05rem;">Top Cities by Demand</h2>
            ${(a.topCities || []).length === 0
              ? `<p class="section-subtitle" style="margin:0;">No city demand data recorded yet.</p>`
              : `<div style="display:flex; flex-wrap:wrap; gap:8px;">
                  ${a.topCities.map(c => `<span class="yg-pill">${esc(c.city)}: ${Number(c.requests)} request${Number(c.requests) === 1 ? '' : 's'}</span>`).join('')}
                </div>`}
          </div>` : ''}
      ` : ''}
    </div>
  `;
}

async function loadAnalytics() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    agentState.analytics = await agentFetch('/api/agent/analytics');
  } catch (err) {
    agentState.error = err?.message || 'Unable to load analytics.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

function bindAnalyticsEvents(container) {
  container.querySelector('#yg-an-refresh')?.addEventListener('click', loadAnalytics);
  container.querySelector('#yg-an-retry')?.addEventListener('click', loadAnalytics);
  container.querySelector('#yg-an-upgrade')?.addEventListener('click', () => {
    agentState.activeSection = 'subscription';
    try { history.replaceState(null, '', '#subscription'); } catch {}
    loadActiveSection();
  });
}

function renderReviewsSection() {
  const r = agentState.reviews;
  const inv = agentState.generatedReviewInvite || null;
  const bd = r?.breakdown || { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  const totalRevs = Number(r?.reviewCount || 0);
  const completedJobs = Array.isArray(r?.completedJobs) ? r.completedJobs : [];
  const reviewsList = Array.isArray(r?.reviews) ? r.reviews : [];

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px;">
        <div>
          <span class="section-badge-pill">REPUTATION</span>
          <h1 class="section-main-heading" style="margin:6px 0 4px;">Reviews</h1>
          <p class="section-subtitle" style="margin:0;">YatraSathi verified trip reviews. Reply publicly or ask customers after completed jobs.</p>
        </div>
        <button type="button" class="btn btn-secondary" id="yg-rev-refresh">Refresh</button>
      </div>
      ${renderBanner()}
      ${agentState.loading ? `<div class="yg-skeleton" style="height:180px;"></div>` : ''}
      ${!agentState.loading && agentState.error ? `
        <div class="yg-card" style="text-align:center; padding:var(--space-lg);">
          <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(agentState.error)}</p>
          <button type="button" class="btn btn-primary" id="yg-rev-retry">Retry</button>
        </div>` : ''}
      ${!agentState.loading && !agentState.error && r ? `
        <div class="yg-card" style="display:flex; flex-direction:column; gap:14px;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px;">
            <div>
              <h2 style="margin:0; font-family:var(--font-display); font-size:1.35rem;">${Number(r.rating || 5).toFixed(1)} ★ (${totalRevs} review${totalRevs === 1 ? '' : 's'})</h2>
              <div style="font-size:0.84rem; color:var(--color-text-muted); margin-top:4px;">
                Auto review reminders: <strong>${r.autoRemindersEnabled ? 'Enabled (Pro)' : 'Starter (Manual invite)'}</strong>
              </div>
              ${r.googleRating ? `<div class="yg-pill" style="margin-top:6px;display:inline-block;">Google Rating (Read-only): ${Number(r.googleRating.rating).toFixed(1)} ★ (${r.googleRating.total})</div>` : ''}
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              ${r.googleWriteReviewUrl ? `<a href="${esc(r.googleWriteReviewUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">Review us on Google too ↗</a>` : ''}
              ${!r.autoRemindersEnabled ? `<button type="button" class="btn btn-secondary" id="yg-rev-upgrade">Upgrade for Auto Reminders</button>` : ''}
            </div>
          </div>

          <div style="display:flex; flex-direction:column; gap:6px; max-width:340px;">
            ${[5, 4, 3, 2, 1].map(star => {
              const cnt = Number(bd[star] || 0);
              const pct = totalRevs > 0 ? Math.round((cnt / totalRevs) * 100) : 0;
              return `
                <div style="display:flex; align-items:center; gap:8px; font-size:0.8rem;">
                  <span style="width:28px;">${star} ★</span>
                  <div style="flex:1; height:8px; background:var(--color-surface-subtle); border-radius:999px; overflow:hidden; border:1px solid var(--color-border-subtle);">
                    <div style="width:${pct}%; height:100%; background:var(--color-brand-saffron);"></div>
                  </div>
                  <span style="width:24px; text-align:right;">${cnt}</span>
                </div>`;
            }).join('')}
          </div>
        </div>

        <div class="yg-card" style="display:flex; flex-direction:column; gap:12px;">
          <h2 style="margin:0; font-size:1.05rem;">Ask for Reviews (Single-Use Expiring Link &amp; QR)</h2>
          ${completedJobs.length === 0
            ? `<p style="margin:0; font-size:0.86rem; color:var(--color-text-muted);">Complete a job in the Jobs tab to generate a verified single-use review link.</p>`
            : `<div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                <select id="yg-rev-job-select" class="yg-input" style="flex:1; min-width:200px;">
                  ${completedJobs.map(j => `<option value="${esc(j.id)}">${esc(j.customerName)} — ${esc(j.city || 'Trip')} (${esc(j.travelDate || 'Completed')})${j.alreadyReviewed ? ' [Reviewed]' : ''}</option>`).join('')}
                </select>
                <button type="button" class="btn btn-primary" id="yg-rev-gen-invite">Generate Link &amp; QR</button>
              </div>`
          }
          ${inv ? `
            <div style="padding:12px; border:1.5px solid var(--color-border-subtle); border-radius:10px; background:var(--color-surface-subtle); display:flex; gap:14px; flex-wrap:wrap; align-items:center;">
              <img src="https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=${encodeURIComponent(inv.reviewUrl)}" alt="QR code for verified review link" width="120" height="120" style="border-radius:8px; border:1px solid var(--color-border-subtle); background:#fff;">
              <div style="flex:1; min-width:220px; display:flex; flex-direction:column; gap:8px;">
                <div style="font-size:0.82rem; font-weight:700;">Single-use link (expires in 7 days):</div>
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  <input type="text" class="yg-input" id="yg-rev-link" readonly value="${esc(inv.reviewUrl)}" style="flex:1; min-width:160px;">
                  <button type="button" class="btn btn-secondary" id="yg-rev-copy">Copy Link</button>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                  <a href="${esc(inv.whatsappUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">WhatsApp Template ↗</a>
                  <a href="${esc(inv.emailUrl)}" class="btn btn-secondary">Email Template ↗</a>
                </div>
              </div>
            </div>
          ` : ''}
        </div>

        <div class="yg-card" style="display:flex; flex-direction:column; gap:12px;">
          <h2 style="margin:0; font-size:1.05rem;">Customer Reviews (${reviewsList.length})</h2>
          ${reviewsList.length === 0
            ? `<p style="margin:0; font-size:0.86rem; color:var(--color-text-muted);">No verified customer reviews yet.</p>`
            : reviewsList.map(rev => `
              <article style="padding:12px; border:1.5px solid var(--color-border-subtle); border-radius:10px; display:flex; flex-direction:column; gap:8px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                  <div>
                    <strong>${esc(rev.authorName)}</strong>
                    ${rev.verifiedTrip ? `<span class="yg-pill" style="margin-left:6px; font-size:0.72rem;">Verified trip</span>` : ''}
                  </div>
                  <div style="display:flex; gap:8px; align-items:center;">
                    <span style="font-weight:700; color:var(--color-brand-saffron);">${'★'.repeat(rev.rating)} (${rev.rating}/5)</span>
                    <button type="button" class="btn btn-secondary yg-rev-report" data-post-id="${esc(rev.id)}" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Report</button>
                  </div>
                </div>
                <p style="margin:0; line-height:1.5;">${esc(rev.caption)}</p>
                ${rev.agentReply
                  ? `<div style="padding:8px 10px; border-left:3px solid var(--color-brand-saffron); background:var(--color-surface-subtle); font-size:0.85rem;"><strong>Your Public Reply:</strong> ${esc(rev.agentReply)}</div>`
                  : `<form class="yg-rev-reply-form" data-post-id="${esc(rev.id)}" style="display:flex; gap:6px; flex-wrap:wrap;">
                      <input type="text" class="yg-input yg-rev-reply-input" placeholder="Write a public reply..." maxlength="1000" style="flex:1; min-width:180px;" required>
                      <button type="submit" class="btn btn-primary" style="min-height:34px;">Reply</button>
                    </form>`
                }
              </article>
            `).join('')
          }
        </div>
      ` : ''}
    </div>
  `;
}

async function loadReviews() {
  agentState.loading = true;
  agentState.error = '';
  renderMain();
  try {
    agentState.reviews = await agentFetch('/api/agent/reviews');
  } catch (err) {
    agentState.error = err?.message || 'Unable to load reviews.';
  } finally {
    agentState.loading = false;
    renderMain();
  }
}

function bindReviewsEvents(container) {
  container.querySelector('#yg-rev-refresh')?.addEventListener('click', loadReviews);
  container.querySelector('#yg-rev-retry')?.addEventListener('click', loadReviews);
  container.querySelector('#yg-rev-upgrade')?.addEventListener('click', () => {
    agentState.activeSection = 'subscription';
    try { history.replaceState(null, '', '#subscription'); } catch {}
    loadActiveSection();
  });
  container.querySelector('#yg-rev-copy')?.addEventListener('click', async () => {
    const val = container.querySelector('#yg-rev-link')?.value || '';
    try { await navigator.clipboard.writeText(val); } catch {}
    agentState.banner = { type: 'ok', text: 'Review request link copied to clipboard.' };
    renderMain();
  });
  container.querySelector('#yg-rev-gen-invite')?.addEventListener('click', async () => {
    const jobId = container.querySelector('#yg-rev-job-select')?.value || '';
    if (!jobId) return;
    try {
      agentState.generatedReviewInvite = await agentFetch('/api/agent/reviews/invite', {
        method: 'POST',
        body: JSON.stringify({ jobId }),
      });
      agentState.banner = { type: 'ok', text: 'Single-use verified review link & QR generated.' };
      renderMain();
    } catch (err) {
      agentState.banner = { type: 'err', text: err?.message || 'Could not generate invite.' };
      renderMain();
    }
  });
  container.querySelectorAll('.yg-rev-reply-form').forEach(form => {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const postId = form.getAttribute('data-post-id');
      const reply = form.querySelector('.yg-rev-reply-input')?.value?.trim() || '';
      if (!reply) return;
      try {
        await agentFetch(`/api/agent/reviews/${encodeURIComponent(postId)}/reply`, {
          method: 'POST',
          body: JSON.stringify({ reply }),
        });
        await loadReviews();
      } catch (err) {
        agentState.banner = { type: 'err', text: err?.message || 'Could not post reply.' };
        renderMain();
      }
    });
  });
  container.querySelectorAll('.yg-rev-report').forEach(btn => {
    btn.addEventListener('click', async () => {
      const postId = btn.getAttribute('data-post-id');
      const reason = window.prompt('Report reason (spam, harassment, misleading, inappropriate):', 'inappropriate');
      if (!reason) return;
      try {
        await agentFetch(`/api/agent/reviews/${encodeURIComponent(postId)}/report`, {
          method: 'POST',
          body: JSON.stringify({ reason: reason.trim() }),
        });
        agentState.banner = { type: 'ok', text: 'Review reported to moderation queue.' };
        await loadReviews();
      } catch (err) {
        agentState.banner = { type: 'err', text: err?.message || 'Could not report review.' };
        renderMain();
      }
    });
  });
}

function loadActiveSection() {
  agentState.banner = null;
  if (agentState.activeSection === 'overview') return loadOverview();
  if (agentState.activeSection === 'requests') return loadRequests();
  if (agentState.activeSection === 'jobs') return loadJobs();
  if (agentState.activeSection === 'profile') return loadProfile();
  if (agentState.activeSection === 'reviews') return loadReviews();
  if (agentState.activeSection === 'analytics') return loadAnalytics();
  if (agentState.activeSection === 'subscription') return loadSubscription();
  renderMain();
}

function closeMobileSidebar() {
  document.getElementById('yg-sidebar')?.classList.remove('open');
  document.getElementById('yg-sidebar-backdrop')?.classList.remove('active');
  document.getElementById('yg-mobile-menu-btn')?.setAttribute('aria-expanded', 'false');
}

async function initAgent() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.user) {
      showGuardScreen({
        title: 'Sign In Required',
        message: 'Please sign in as an approved Local Agent to access the Agent Portal.',
      });
      return;
    }
    if (data.user.role !== 'agent') {
      showGuardScreen({
        title: '403 — Agent Role Required',
        message: `Signed in as ${data.user.role}. Only Local Agent accounts may access this portal.`,
        showLogout: true,
      });
      return;
    }
    if (data.user.status === 'pending') {
      showGuardScreen({
        badge: 'Verification Pending',
        title: 'Verification Pending',
        message: 'Your Local Agent application is under admin review. Agent features unlock as soon as you are approved.',
        showSignIn: false,
        showLogout: true,
      });
      return;
    }
    if (data.user.status === 'rejected') {
      showGuardScreen({
        badge: 'Application Rejected',
        title: 'Application Needs Updates',
        message: 'Your previous agent application was rejected. Update your details below to reapply for verification.',
        showSignIn: false,
        showLogout: true,
        showReapply: true,
      });
      return;
    }
    if (data.user.status !== 'active') {
      showGuardScreen({
        badge: 'Account Restricted',
        title: 'Account Suspended',
        message: 'Your agent account is currently suspended. Contact support for assistance.',
        showSignIn: false,
        showLogout: true,
      });
      return;
    }

    agentState.user = data.user;
    document.getElementById('agent-guard-screen').hidden = true;
    document.getElementById('agent-shell').hidden = false;
    const displayName = data.user.name || 'Partner';
    document.getElementById('yg-agent-name').textContent = displayName;
    document.getElementById('yg-agent-email').textContent = `${data.user.email} • agent`;
    document.getElementById('yg-avatar-letter').textContent = (displayName[0] || 'E').toUpperCase();

    const hashSec = (window.location.hash || '').replace('#', '').trim();
    if (SECTIONS.includes(hashSec)) agentState.activeSection = hashSec;

    await loadActiveSection();
  } catch (err) {
    showGuardScreen({
      title: 'Connection Error',
      message: err?.message || 'Could not verify agent session.',
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('yg-guard-retry')?.addEventListener('click', initAgent);
  const doLogout = async () => {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
    }).catch(() => {});
    window.location.replace('/index.html');
  };
  document.getElementById('yg-logout-btn')?.addEventListener('click', doLogout);
  document.getElementById('yg-guard-logout')?.addEventListener('click', doLogout);

  document.querySelectorAll('[data-agent-section]').forEach(btn => {
    btn.addEventListener('click', () => {
      agentState.activeSection = btn.getAttribute('data-agent-section') || 'overview';
      try { history.replaceState(null, '', `#${agentState.activeSection}`); } catch {}
      closeMobileSidebar();
      loadActiveSection();
    });
  });

  document.getElementById('yg-mobile-menu-btn')?.addEventListener('click', () => {
    const sb = document.getElementById('yg-sidebar');
    const bd = document.getElementById('yg-sidebar-backdrop');
    const open = sb?.classList.toggle('open');
    bd?.classList.toggle('active', Boolean(open));
    document.getElementById('yg-mobile-menu-btn')?.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  document.getElementById('yg-sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);
  document.getElementById('yg-sidebar-close-btn')?.addEventListener('click', closeMobileSidebar);

  initAgent();
});
