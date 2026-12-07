import { formatCurrency, escapeHtml as esc } from '../shared/currency.js';
import { getTodayISTDateString, validateUpiVpa, validateLuhn } from '../shared/validators.js';
import { EXPERTS_CONFIG } from './config.js';
import {
  getAllExperts,
  syncApprovedExpertsFromServer,
  getExpertById,
  searchExperts,
  getSavedExpertIds,
  toggleSaveExpert,
  createQuoteRequest,
  generateSimulatedQuotesForRequest,
  getRequests,
  getRequestById,
  cancelRequest,
  getQuotes,
  declineQuote,
  acceptQuoteAndCreateBooking,
  getMessages,
  sendMessage,
  submitExpertReview,
  submitExpertReport,
  getPartnerProfile,
  submitExpertApplication,
  approveExpertApplication,
  updatePartnerProfile,
  sendPartnerQuote,
} from './expertService.js';

const expertsState = {
  city: '',
  category: 'All',
  language: 'All',
  maxPrice: 15000,
  minRating: 0,
  travelDate: getTodayISTDateString(3),
  verifiedOnly: false,
  sortBy: 'recommended',
  mobileFiltersOpen: false,
  loading: false,
  selectedRequestId: null,
  upiBookings: [],
  upiBookingsLoading: false,
  dialog: null, // { type: 'profile'|'request'|'deposit'|'direct_upi'|'report'|'review', ... }
  onChanged: null,
  showToast: null,
};

async function refreshServerUpiBookings(force = false) {
  if (expertsState.upiBookingsLoading && !force) return;
  expertsState.upiBookingsLoading = true;
  try {
    const res = await fetch('/api/experts/bookings', { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      if (data.ok && Array.isArray(data.bookings)) {
        expertsState.upiBookings = data.bookings;
      }
    }
  } catch {
    // Offline or unauthenticated; keep existing list
  } finally {
    expertsState.upiBookingsLoading = false;
  }
}

function initials(name) {
  return String(name || 'LE')
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0] || '')
    .join('')
    .toUpperCase();
}

function toast(msg) {
  if (typeof expertsState.showToast === 'function') expertsState.showToast(msg);
}

function notifyChange() {
  if (typeof expertsState.onChanged === 'function') expertsState.onChanged();
}

function renderTrustBanner() {
  return `
    <div class="ye-trust-banner" role="note">
      <div>
        <strong>YatraSathi Trust &amp; Safety:</strong> Never share OTPs, PINs, or card details in chat. All payments stay on-platform — no off-platform payments handled.
      </div>
      <span class="yb-chip" style="background:var(--color-surface-card);">Phone numbers masked until quote accepted</span>
    </div>
  `;
}

function renderFindExperts() {
  const results = searchExperts({
    city: expertsState.city,
    category: expertsState.category,
    language: expertsState.language,
    maxPrice: expertsState.maxPrice,
    minRating: expertsState.minRating,
    verifiedOnly: expertsState.verifiedOnly,
    sortBy: expertsState.sortBy,
  });
  const savedIds = new Set(getSavedExpertIds());
  const activeFilters = (expertsState.language !== 'All' ? 1 : 0) + (expertsState.maxPrice < 15000 ? 1 : 0) + (expertsState.minRating > 0 ? 1 : 0) + (expertsState.verifiedOnly ? 1 : 0);

  return `
    <div class="ye-search-bar">
      <div class="ye-search-row">
        <div class="yb-field">
          <label for="ye-city-search">Search City or Expert</label>
          <input id="ye-city-search" class="yb-input" type="text" value="${esc(expertsState.city)}" placeholder="e.g. Jaipur, Kochi, Leh, Goa, New Delhi..." />
        </div>
        <div class="yb-field">
          <label for="ye-travel-date">Preferred Travel Date</label>
          <input id="ye-travel-date" class="yb-input" type="date" min="${getTodayISTDateString(0)}" value="${esc(expertsState.travelDate)}" />
        </div>
        <button type="button" class="btn btn-primary" id="ye-open-broadcast" style="min-height:44px;">+ Request Broadcast Quote</button>
      </div>
      <div class="ye-cat-chips" role="tablist" aria-label="Expert categories">
        ${['All', ...EXPERTS_CONFIG.categories].map(cat => `
          <button type="button" class="yb-pill-btn ${expertsState.category === cat ? 'active' : ''}" data-ye-cat="${esc(cat)}">${esc(cat)}</button>
        `).join('')}
      </div>
    </div>

    <div class="yb-results-toolbar">
      <h2 class="yb-results-count">Local Experts (${results.length})</h2>
      <div class="yb-toolbar-actions">
        <button type="button" class="btn btn-secondary yb-mobile-filter-btn" id="ye-open-filters">Filters ${activeFilters ? `(${activeFilters})` : ''}</button>
        <label for="ye-sort" class="yb-airport-sub" style="font-weight:700;">Sort:</label>
        <select id="ye-sort" class="yb-select" style="width:auto; min-height:38px;">
          <option value="recommended" ${expertsState.sortBy === 'recommended' ? 'selected' : ''}>Recommended</option>
          <option value="rating" ${expertsState.sortBy === 'rating' ? 'selected' : ''}>Highest Rated</option>
          <option value="price" ${expertsState.sortBy === 'price' ? 'selected' : ''}>Lowest Price</option>
          <option value="response" ${expertsState.sortBy === 'response' ? 'selected' : ''}>Fastest Response</option>
        </select>
      </div>
    </div>

    <div class="yb-main-grid">
      <aside class="yb-filters-panel ${expertsState.mobileFiltersOpen ? 'mobile-open' : ''}" aria-label="Expert filters">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong>Filters ${activeFilters ? `(${activeFilters})` : ''}</strong>
          <div style="display:flex; gap:8px;">
            ${activeFilters ? `<button type="button" class="dash-link-btn" id="ye-clear-filters">Clear all</button>` : ''}
            ${expertsState.mobileFiltersOpen ? `<button type="button" class="btn btn-secondary" id="ye-close-filters" style="min-height:32px; padding:4px 10px;">Done</button>` : ''}
          </div>
        </div>

        <div class="yb-filter-group">
          <label class="yb-check-row">
            <span><input type="checkbox" id="ye-verified-only" ${expertsState.verifiedOnly ? 'checked' : ''} /> Verified experts only</span>
          </label>
        </div>

        <div class="yb-filter-group">
          <label class="yb-filter-title" for="ye-lang-filter">Language</label>
          <select id="ye-lang-filter" class="yb-select">
            <option value="All">All Languages</option>
            ${EXPERTS_CONFIG.languages.map(l => `<option value="${esc(l)}" ${expertsState.language === l ? 'selected' : ''}>${esc(l)}</option>`).join('')}
          </select>
        </div>

        <div class="yb-filter-group">
          <label class="yb-filter-title" for="ye-rating-filter">Minimum Rating</label>
          <select id="ye-rating-filter" class="yb-select">
            <option value="0" ${expertsState.minRating === 0 ? 'selected' : ''}>Any rating</option>
            <option value="4.5" ${expertsState.minRating === 4.5 ? 'selected' : ''}>4.5★ &amp; above</option>
            <option value="4.8" ${expertsState.minRating === 4.8 ? 'selected' : ''}>4.8★ &amp; above</option>
          </select>
        </div>

        <div class="yb-filter-group">
          <h3 class="yb-filter-title">Max Starting Price: ${formatCurrency(expertsState.maxPrice)}</h3>
          <input type="range" id="ye-price-filter" min="1000" max="15000" step="500" value="${expertsState.maxPrice}" />
        </div>
      </aside>

      <div>
        ${expertsState.loading ? `
          <div class="yb-skeleton-card"></div>
          <div class="yb-skeleton-card" style="margin-top:12px;"></div>
        ` : results.length ? `
          <div class="ye-grid">
            ${results.map(exp => `
              <article class="ye-card" data-expert-card="${esc(exp.id)}">
                <div class="ye-card-head">
                  <div style="display:flex; gap:10px; align-items:center;">
                    <div class="ye-avatar" aria-hidden="true">${esc(initials(exp.name))}</div>
                    <div>
                      <strong style="font-family:var(--font-display); font-size:0.95rem;">${esc(exp.name)}</strong>
                      <div class="yb-airport-sub">${esc(exp.city)} · ${esc(exp.category)}</div>
                    </div>
                  </div>
                  <button type="button" class="ye-heart-btn ${savedIds.has(exp.id) ? 'saved' : ''}" data-ye-save="${esc(exp.id)}" aria-label="${savedIds.has(exp.id) ? 'Remove from saved' : 'Save expert'}">
                    ${savedIds.has(exp.id) ? '♥' : '♡'}
                  </button>
                </div>

                <div class="ye-badges-row">
                  <span class="yb-chip">★ ${exp.rating} (${exp.reviewCount})</span>
                  <span class="yb-chip">${esc(exp.responseTime)}</span>
                  ${(exp.badges || []).map(b => `
                    <span class="yb-chip ${b === 'Verified' ? 'ye-badge-verified' : b === 'Top Rated' ? 'ye-badge-top' : ''}" ${b === 'Featured' ? 'style="background:var(--color-brand-saffron); color:var(--color-brand-ink); font-weight:800;"' : ''}>${esc(b)}</span>
                  `).join('')}
                </div>

                <p style="margin:0; font-size:0.875rem; color:var(--color-text-secondary);">${esc(exp.bio)}</p>
                <div class="yb-airport-sub">Languages: ${(exp.languages || []).join(', ')}</div>

                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:auto; padding-top:8px; border-top:1px dashed var(--color-border-default);">
                  <div>
                    <div class="yb-airport-sub">From</div>
                    <strong style="font-family:var(--font-display);">${formatCurrency(exp.startingPriceINR)}</strong>
                  </div>
                  <div style="display:flex; gap:6px;">
                    <button type="button" class="btn btn-secondary" data-ye-profile="${esc(exp.id)}" style="min-height:36px; padding:6px 12px;">Profile</button>
                    <button type="button" class="btn btn-primary" data-ye-quote="${esc(exp.id)}" style="min-height:36px; padding:6px 12px;">Request a Quote</button>
                  </div>
                </div>
              </article>
            `).join('')}
          </div>
        ` : `
          <div class="yb-empty-state">
            <h3 style="margin:0; font-family:var(--font-display);">No local experts match your filters</h3>
            <p style="margin:0; color:var(--color-text-secondary);">Try clearing filters or searching another Indian city.</p>
            <button type="button" class="btn btn-secondary" id="ye-empty-reset">Reset filters</button>
          </div>
        `}
      </div>
    </div>
  `;
}

function renderMyRequests() {
  const reqs = getRequests();
  if (!reqs.length) {
    return `
      <div class="yb-empty-state">
        <h3 style="margin:0; font-family:var(--font-display);">No quote requests yet</h3>
        <p style="margin:0; color:var(--color-text-secondary);">Request a quote from any Local Expert or broadcast your trip plan.</p>
        <button type="button" class="btn btn-primary" data-experts-tab="find">Find Experts →</button>
      </div>
    `;
  }

  const activeReq = reqs.find(r => r.id === expertsState.selectedRequestId) || reqs[0];
  const msgs = getMessages(activeReq.id);
  const quotes = getQuotes(activeReq.id);
  const firstExpertId = quotes[0]?.expertId || activeReq.expertIds?.[0];

  return `
    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap:16px; align-items:start;">
      <div style="display:flex; flex-direction:column; gap:10px;">
        <h2 class="yb-results-count">My Requests (${reqs.length})</h2>
        ${reqs.map(r => `
          <article class="yb-breakdown-box" style="cursor:pointer; ${r.id === activeReq.id ? 'border-color:var(--color-brand-teal); box-shadow:2px 2px 0 var(--color-brand-ink);' : ''}" data-select-req="${esc(r.id)}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <strong style="font-family:var(--font-display);">${esc(r.origin)} → ${esc(r.destination)}</strong>
              <span class="yb-chip">${esc(r.status)}</span>
            </div>
            <div class="yb-airport-sub">${esc(r.startDate)} to ${esc(r.endDate)} · ${r.travellers} pax · Budget ${formatCurrency(r.budgetINR)}</div>
          </article>
        `).join('')}
      </div>

      <div class="yb-breakdown-box" data-req-detail="${esc(activeReq.id)}">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <strong style="font-family:var(--font-display); font-size:1.125rem;">${esc(activeReq.origin)} → ${esc(activeReq.destination)}</strong>
          <span class="yb-chip">${esc(activeReq.status)}</span>
        </div>
        <div class="yb-airport-sub">Dates: ${esc(activeReq.startDate)} – ${esc(activeReq.endDate)} · ${activeReq.travellers} traveller(s) · Target Budget: ${formatCurrency(activeReq.budgetINR)}</div>
        ${activeReq.notes ? `<p style="margin:4px 0 0; font-size:0.875rem;">"${esc(activeReq.notes)}"</p>` : ''}

        <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:6px;">
          ${quotes.length ? `<button type="button" class="btn btn-primary" data-experts-tab="quotes">View ${quotes.length} Quote(s)</button>` : ''}
          ${activeReq.status === 'Accepted' ? `<button type="button" class="btn btn-primary" id="ye-mark-completed" data-req-id="${esc(activeReq.id)}" data-exp-id="${esc(firstExpertId || '')}">Mark as Completed (Demo)</button>` : ''}
          ${(activeReq.status === 'Open' || activeReq.status === 'Quoted') ? `<button type="button" class="btn btn-secondary" id="ye-cancel-req" data-req-id="${esc(activeReq.id)}">Cancel Request</button>` : ''}
          ${firstExpertId ? `<button type="button" class="btn btn-secondary" data-ye-report="${esc(firstExpertId)}">Report Expert</button>` : ''}
        </div>

        <hr style="border:0; border-top:1px solid var(--color-border-subtle); width:100%;" />
        <strong>Messages (Phone numbers masked until quote accepted)</strong>
        <div class="ye-chat-box">
          ${msgs.map(m => `
            <div class="ye-msg ${esc(m.senderRole)}">
              <div class="yb-airport-sub"><strong>${esc(m.senderName)}</strong></div>
              <div>${esc(m.displayText)}</div>
            </div>
          `).join('')}
        </div>
        <div style="display:flex; gap:8px;">
          <input id="ye-msg-input" class="yb-input" type="text" placeholder="Message expert (phone numbers auto-masked)..." />
          <button type="button" class="btn btn-secondary" id="ye-msg-send" data-req-id="${esc(activeReq.id)}">Send</button>
        </div>
      </div>
    </div>
  `;
}

function renderQuotesTab() {
  const quotes = getQuotes();
  const upiBookings = expertsState.upiBookings || [];
  const upiSection = upiBookings.length ? `
    <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:12px;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <h2 class="yb-results-count" style="margin:0;">Direct-to-Agent UPI Bookings (${upiBookings.length})</h2>
        <span class="yb-chip" style="background:var(--color-state-success-bg); color:var(--color-state-success);">100% to Agent UPI · 0% Platform Fee</span>
      </div>
      <div class="ye-quotes-compare">
        ${upiBookings.map(b => {
          const stLabel = String(b.status || '').replace(/_/g, ' ').toUpperCase();
          return `
            <article class="ye-card">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                <div>
                  <strong style="font-family:var(--font-display);">${esc(b.agentName || 'Verified Agent')}</strong>
                  <div class="yb-airport-sub">${esc(b.city || '')} · ${esc(b.category || 'Expert')}</div>
                </div>
                <span class="yb-chip">${esc(stLabel)}</span>
              </div>
              <div style="font-family:var(--font-display); font-size:1.25rem; font-weight:700; color:var(--color-brand-teal);">
                ${formatCurrency(b.amountInr)}
              </div>
              <div class="yb-airport-sub">
                ${b.upiRef ? `UTR: <code>${esc(b.upiRef)}</code>` : 'Awaiting 12-digit UTR submission'}
                ${b.agentUpiId ? ` · Agent UPI: <code>${esc(b.agentUpiId)}</code>` : ''}
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:auto;">
                ${(b.status === 'pending_payment' || b.status === 'rejected') ? `<button type="button" class="btn btn-primary" data-open-upi-booking="${esc(b.id)}">Pay &amp; Submit UTR</button>` : ''}
                ${b.canCancelRefund ? `<button type="button" class="btn btn-secondary" data-cancel-upi-booking="${esc(b.id)}">Cancel / Refund (12h)</button>` : ''}
              </div>
            </article>
          `;
        }).join('')}
      </div>
    </div>
  ` : '';

  if (!quotes.length && !upiBookings.length) {
    return `
      <div class="yb-empty-state">
        <h3 style="margin:0; font-family:var(--font-display);">No quotes received yet</h3>
        <p style="margin:0; color:var(--color-text-secondary);">Submit a quote request in Find Experts to compare itemized quotes side by side.</p>
        <button type="button" class="btn btn-primary" data-experts-tab="find">Find Experts →</button>
      </div>
    `;
  }

  return `
    <div style="display:flex; flex-direction:column; gap:14px;">
      ${upiSection}
      ${quotes.length ? `<h2 class="yb-results-count">Compare Quotes (${quotes.length})</h2>` : ''}
      <div class="ye-quotes-compare">
        ${quotes.map(q => {
          const req = getRequestById(q.requestId);
          return `
            <article class="ye-card" data-quote-card="${esc(q.id)}">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                <div>
                  <strong style="font-family:var(--font-display);">${esc(q.expertName)}</strong>
                  <div class="yb-airport-sub">${req ? `${esc(req.origin)} → ${esc(req.destination)}` : esc(q.expertCity)}</div>
                </div>
                <span class="yb-chip">${esc(q.status)}</span>
              </div>
              <div style="font-family:var(--font-display); font-size:1.35rem; font-weight:700; color:var(--color-brand-teal);">
                ${formatCurrency(q.totalINR)}
              </div>
              <div class="yb-airport-sub">25% Deposit on acceptance: <strong>${formatCurrency(q.depositINR)}</strong> · 100% direct to agent UPI</div>
              <p style="margin:0; font-size:0.875rem; color:var(--color-text-secondary);">${esc(q.inclusions)}</p>
              ${q.status === 'Pending' ? `
                <div style="display:flex; gap:8px; margin-top:auto;">
                  <button type="button" class="btn btn-primary" data-accept-quote="${esc(q.id)}" style="flex:1;">Pay Agent Directly via UPI</button>
                  <button type="button" class="btn btn-secondary" data-decline-quote="${esc(q.id)}">Decline</button>
                </div>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderBecomeExpertTab() {
  return `
    <div class="yb-breakdown-box" style="gap:12px;">
      <span class="yb-chip" style="background:var(--color-brand-saffron); color:var(--color-brand-ink); align-self:flex-start;">Partner Portal</span>
      <h2 class="yb-results-count" style="margin:0;">Local Expert Onboarding &amp; Profile</h2>
      <p class="yb-airport-sub" style="margin:0;">
        Partner profiles, services, and quote management now live in the dedicated <strong>YatraSathi Agent Portal</strong>.
        Sign up or sign in as an <strong>Agent</strong> to manage your D1 listing in Find Experts.
      </p>
      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:4px;">
        <a href="/agent.html" class="btn btn-primary">Open Agent Portal →</a>
        <a href="/index.html" class="btn btn-secondary">Apply as Local Agent</a>
      </div>
    </div>
  `;
}

function renderBecomeExpertTabLegacyUnused() {
  const partner = getPartnerProfile();
  if (!partner) {
    return `
      <div class="yb-breakdown-box">
        <h2 class="yb-results-count">Become a Local Expert on YatraSathi</h2>
        <p class="yb-airport-sub" style="margin:0;">Apply to receive custom trip requests from Indian travelers. Applications are auto-approved with a Verified badge in demo mode.</p>
        <div class="yb-form-grid" style="margin-top:10px;">
          <div class="yb-field">
            <label for="ye-app-name">Full Name or Agency Name</label>
            <input id="ye-app-name" class="yb-input" type="text" placeholder="e.g. Himalayan Trails (Tashi)" />
          </div>
          <div class="yb-field">
            <label for="ye-app-city">Base City</label>
            <select id="ye-app-city" class="yb-select">
              ${EXPERTS_CONFIG.cities.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label for="ye-app-cat">Category</label>
            <select id="ye-app-cat" class="yb-select">
              ${EXPERTS_CONFIG.categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="yb-field">
            <label for="ye-app-price">Starting Price (INR)</label>
            <input id="ye-app-price" class="yb-input" type="number" min="500" step="100" value="2000" />
          </div>
          <div class="yb-field">
            <label for="ye-app-id">Govt / Tourism License Ref</label>
            <input id="ye-app-id" class="yb-input" type="text" placeholder="e.g. RTDC-GUIDE-4821" />
          </div>
          <div class="yb-field">
            <label for="ye-app-phone">Contact Phone</label>
            <input id="ye-app-phone" class="yb-input" type="text" placeholder="+91 98100 12345" />
          </div>
        </div>
        <div class="yb-field">
          <label for="ye-app-bio">Short Bio &amp; Specialties</label>
          <textarea id="ye-app-bio" class="yb-input" rows="2" placeholder="Describe your routes, languages, and experience..."></textarea>
        </div>
        <div id="ye-app-error" class="yb-error-banner" style="display:none;" role="alert"></div>
        <button type="button" class="btn btn-primary" id="ye-submit-partner" style="align-self:flex-start;">Submit Application →</button>
      </div>
    `;
  }

  if (partner.status === 'Pending') {
    return `
      <div class="yb-coming-soon-card">
        <span class="yb-chip" style="background:var(--color-state-warning-bg); color:var(--color-state-warning);">Pending Verification (Mocked)</span>
        <h2 style="margin:0; font-family:var(--font-display);">Reviewing ${esc(partner.name)}...</h2>
        <p style="margin:0; color:var(--color-text-secondary);">Auto-approving your demo Local Expert profile with a Verified badge shortly.</p>
      </div>
    `;
  }

  const incoming = getRequests().filter(r => r.status === 'Open' || r.status === 'Quoted');
  const myQuotes = getQuotes().filter(q => q.expertId === partner.id);
  const acceptedJobs = myQuotes.filter(q => q.status === 'Accepted');
  const earnings = acceptedJobs.reduce((s, q) => s + q.totalINR, 0);

  return `
    <div style="display:flex; flex-direction:column; gap:16px;">
      <div class="yb-breakdown-box" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap;">
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-family:var(--font-display); font-size:1.25rem;">${esc(partner.name)}</strong>
            <span class="yb-chip ye-badge-verified">Verified (Mocked Demo)</span>
          </div>
          <div class="yb-airport-sub">${esc(partner.city)} · ${esc(partner.category)} · Starting ${formatCurrency(partner.startingPriceINR)}</div>
        </div>
        <div style="display:flex; gap:10px; align-items:center;">
          <strong>Earnings: ${formatCurrency(earnings)} (${acceptedJobs.length} job)</strong>
          <button type="button" class="btn ${partner.available ? 'btn-primary' : 'btn-secondary'}" id="ye-toggle-avail">
            ${partner.available ? 'Available ✓' : 'Paused'}
          </button>
        </div>
      </div>

      <div class="yb-breakdown-box">
        <strong>Edit Expert Profile</strong>
        <div class="yb-form-grid">
          <div class="yb-field">
            <label for="ye-edit-price">Starting Price (INR)</label>
            <input id="ye-edit-price" class="yb-input" type="number" min="500" value="${partner.startingPriceINR}" />
          </div>
          <div class="yb-field">
            <label for="ye-edit-bio">Bio</label>
            <input id="ye-edit-bio" class="yb-input" type="text" value="${esc(partner.bio)}" />
          </div>
        </div>
        <button type="button" class="btn btn-secondary" id="ye-save-profile" style="align-self:flex-start;">Save Profile</button>
      </div>

      <h2 class="yb-results-count">Incoming Requests (${incoming.length})</h2>
      ${incoming.length ? incoming.map(r => `
        <div class="yb-breakdown-box">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <strong>${esc(r.origin)} → ${esc(r.destination)} (${esc(r.startDate)})</strong>
            <span class="yb-chip">Budget ${formatCurrency(r.budgetINR)}</span>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:6px;">
            <input type="number" class="yb-input" style="max-width:160px;" id="ye-pquote-${esc(r.id)}" value="${r.budgetINR}" />
            <button type="button" class="btn btn-primary" data-send-pquote="${esc(r.id)}">Send Quote</button>
          </div>
        </div>
      `).join('') : `<p class="yb-airport-sub">No open requests right now. Create a Quote Request to see it here!</p>`}
    </div>
  `;
}

function renderExpertsDialog() {
  let host = document.getElementById('ye-dialog-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'ye-dialog-host';
    document.body.appendChild(host);
  }
  const d = expertsState.dialog;
  if (!d) {
    host.innerHTML = '';
    return;
  }

  let title = '';
  let body = '';
  let footer = '';

  if (d.type === 'profile') {
    const exp = getExpertById(d.expertId);
    if (!exp) { expertsState.dialog = null; host.innerHTML = ''; return; }
    title = exp.name;
    body = `
      <div class="ye-badges-row">
        <span class="yb-chip">${esc(exp.city)}</span>
        <span class="yb-chip">${esc(exp.category)}</span>
        <span class="yb-chip">★ ${exp.rating} (${exp.reviewCount} reviews)</span>
        ${(exp.badges || []).map(b => `<span class="yb-chip ye-badge-verified">${esc(b)}</span>`).join('')}
      </div>
      <p style="margin:0;">${esc(exp.bio)}</p>
      <div class="yb-airport-sub">Languages: ${(exp.languages || []).join(', ')} · Response: ${esc(exp.responseTime)} · Starting ${formatCurrency(exp.startingPriceINR)}</div>
      <strong>Recent Traveler Reviews</strong>
      <div style="display:flex; flex-direction:column; gap:8px;">
        ${(exp.reviews || []).map(r => `
          <div class="yb-breakdown-box">
            <div style="display:flex; justify-content:space-between;"><strong>${esc(r.author)}</strong><span>★ ${r.rating}</span></div>
            <div style="font-size:0.875rem;">${esc(r.text)}</div>
          </div>
        `).join('')}
      </div>
    `;
    footer = `
      <button type="button" class="btn btn-secondary" id="ye-dlg-report" data-exp-id="${esc(exp.id)}">Report Expert</button>
      <button type="button" class="btn btn-primary" id="ye-dlg-req" data-exp-id="${esc(exp.id)}">Request a Quote →</button>
    `;
  } else if (d.type === 'request') {
    const allExp = getAllExperts();
    const today = getTodayISTDateString(0);
    title = 'Request a Quote from Local Experts';
    body = `
      <div class="yb-form-grid">
        <div class="yb-field">
          <label for="ye-req-origin">Origin City</label>
          <input id="ye-req-origin" class="yb-input" type="text" value="${esc(d.origin || 'New Delhi')}" />
        </div>
        <div class="yb-field">
          <label for="ye-req-dest">Destination City</label>
          <input id="ye-req-dest" class="yb-input" type="text" value="${esc(d.destination || 'Jaipur')}" />
        </div>
        <div class="yb-field">
          <label for="ye-req-start">Start Date</label>
          <input id="ye-req-start" class="yb-input" type="date" min="${today}" value="${esc(d.startDate || getTodayISTDateString(3))}" />
        </div>
        <div class="yb-field">
          <label for="ye-req-end">End Date</label>
          <input id="ye-req-end" class="yb-input" type="date" min="${today}" value="${esc(d.endDate || getTodayISTDateString(6))}" />
        </div>
        <div class="yb-field">
          <label for="ye-req-pax">Travellers</label>
          <input id="ye-req-pax" class="yb-input" type="number" min="1" max="15" value="2" />
        </div>
        <div class="yb-field">
          <label for="ye-req-budget">Estimated Budget (INR)</label>
          <input id="ye-req-budget" class="yb-input" type="number" min="1000" step="500" value="18000" />
        </div>
      </div>
      <div class="yb-field">
        <label for="ye-req-mode">Send To</label>
        <select id="ye-req-mode" class="yb-select">
          <option value="single" ${d.targetMode === 'single' ? 'selected' : ''}>Selected Expert</option>
          <option value="multi" ${d.targetMode === 'multi' ? 'selected' : ''}>Multiple Experts</option>
          <option value="broadcast" ${d.targetMode === 'broadcast' ? 'selected' : ''}>Broadcast to Matching City Experts</option>
        </select>
      </div>
      ${d.targetMode !== 'broadcast' ? `
        <div class="yb-field">
          <label>Experts</label>
          <div style="max-height:110px; overflow-y:auto; display:flex; flex-direction:column; gap:4px; border:1px solid var(--color-border-default); padding:8px; border-radius:var(--radius-sm);">
            ${allExp.slice(0, 10).map(e => `
              <label class="yb-check-row">
                <span><input type="checkbox" class="ye-req-exp-chk" value="${esc(e.id)}" ${(d.expertIds || []).includes(e.id) ? 'checked' : ''} /> ${esc(e.name)} (${esc(e.city)})</span>
              </label>
            `).join('')}
          </div>
        </div>
      ` : ''}
      <div class="yb-field">
        <label for="ye-req-notes">Trip Notes</label>
        <textarea id="ye-req-notes" class="yb-input" rows="2" placeholder="Interests, pickup preferences, hotel style..."></textarea>
      </div>
      <div id="ye-req-err" class="yb-error-banner" style="display:none;" role="alert"></div>
    `;
    footer = `<button type="button" class="btn btn-primary" id="ye-req-submit">Send Quote Request →</button>`;
  } else if (d.type === 'direct_upi') {
    const b = d.booking;
    if (!b) { expertsState.dialog = null; host.innerHTML = ''; return; }
    title = `Pay Agent Directly via UPI (${formatCurrency(b.amountInr)})`;
    body = `
      <div class="yb-breakdown-box">
        <div class="yb-breakdown-row"><span>Verified Agent</span><strong>${esc(b.agentName || 'Local Expert')}</strong></div>
        <div class="yb-breakdown-row"><span>Agent Payout UPI</span><code>${esc(b.agentUpiId || '')}</code></div>
        <div class="yb-breakdown-row total"><span>Amount Due (100% to Agent)</span><span>${formatCurrency(b.amountInr)}</span></div>
      </div>
      <div style="display:flex; flex-direction:column; align-items:center; gap:8px; margin:12px 0;">
        ${d.qrUrl ? `<img src="${esc(d.qrUrl)}" alt="Agent UPI QR Code" width="190" height="190" style="border-radius:8px; border:1px solid var(--color-border-default); background:#fff; padding:6px;">` : ''}
        ${d.upiUri ? `<a class="btn btn-secondary" href="${esc(d.upiUri)}" target="_blank" rel="noopener">Open in UPI App →</a>` : ''}
      </div>
      <div class="yb-field">
        <label for="ye-upi-utr">12-Digit UTR / UPI Transaction Reference</label>
        <input id="ye-upi-utr" class="yb-input" type="text" inputmode="numeric" maxlength="12" placeholder="Enter 12-digit UTR (e.g. 412345678901)" />
      </div>
      <p class="yb-airport-sub" style="margin:4px 0 0;">12-hour cancellation &amp; refund window applies after confirmation. See <a href="/terms.html" target="_blank">Terms &amp; Refund Policy</a>.</p>
      <div id="ye-upi-err" class="yb-error-banner" style="display:none;" role="alert"></div>
    `;
    footer = `<button type="button" class="btn btn-primary" id="ye-upi-submit-utr">Submit 12-Digit UTR →</button>`;
  } else if (d.type === 'deposit') {
    const q = getQuotes().find(x => x.id === d.quoteId);
    if (!q) { expertsState.dialog = null; host.innerHTML = ''; return; }
    title = `Prototype Deposit (${formatCurrency(q.depositINR)})`;
    body = `
      <div class="yb-breakdown-box">
        <div class="yb-breakdown-row"><span>Expert</span><strong>${esc(q.expertName)}</strong></div>
        <div class="yb-breakdown-row"><span>Total Quote</span><span>${formatCurrency(q.totalINR)}</span></div>
        <div class="yb-breakdown-row total"><span>Deposit Due Now (25%)</span><span>${formatCurrency(q.depositINR)}</span></div>
      </div>
      <div class="yb-field">
        <label for="ye-dep-upi">Mock UPI ID (e.g. aarav@okicici) or 16-digit Card</label>
        <input id="ye-dep-upi" class="yb-input" type="text" value="aarav@okicici" />
      </div>
      <p class="yb-airport-sub" style="margin:4px 0 0; color:var(--color-state-success); font-weight:600;">Prototype Transition — ₹0 deducted from your account</p>
      <div id="ye-dep-err" class="yb-error-banner" style="display:none;" role="alert"></div>
    `;
    footer = `<button type="button" class="btn btn-primary" id="ye-dep-pay">Confirm &amp; Pay ${formatCurrency(q.depositINR)} →</button>`;
  } else if (d.type === 'report') {
    title = 'Report Local Expert';
    body = `
      <div class="yb-field">
        <label for="ye-rep-reason">Reason</label>
        <select id="ye-rep-reason" class="yb-select">
          ${EXPERTS_CONFIG.reportReasons.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
        </select>
      </div>
      <div class="yb-field">
        <label for="ye-rep-details">Details</label>
        <textarea id="ye-rep-details" class="yb-input" rows="3" placeholder="Describe what happened..."></textarea>
      </div>
    `;
    footer = `<button type="button" class="btn btn-primary" id="ye-rep-submit">Submit Report</button>`;
  } else if (d.type === 'review') {
    title = 'Rate & Review Your Experience';
    body = `
      <div class="yb-field">
        <label for="ye-rev-rating">Rating (1–5 Stars)</label>
        <select id="ye-rev-rating" class="yb-select">
          <option value="5">5 ★ — Excellent</option>
          <option value="4">4 ★ — Good</option>
          <option value="3">3 ★ — Average</option>
          <option value="2">2 ★ — Poor</option>
          <option value="1">1 ★ — Very Poor</option>
        </select>
      </div>
      <div class="yb-field">
        <label for="ye-rev-text">Your Review</label>
        <textarea id="ye-rev-text" class="yb-input" rows="3" placeholder="Share how the local expert helped your trip..."></textarea>
      </div>
    `;
    footer = `<button type="button" class="btn btn-primary" id="ye-rev-submit">Submit Review</button>`;
  }

  host.innerHTML = `
    <div class="yb-modal-backdrop" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="yb-modal" style="width:min(600px, 100%); max-height:90vh;">
        <div class="yb-modal-header">
          <strong style="font-family:var(--font-display);">${esc(title)}</strong>
          <button type="button" class="btn btn-secondary" id="ye-dlg-close" style="min-height:34px; padding:4px 10px;">Close</button>
        </div>
        <div class="yb-modal-body">${body}</div>
        <div class="yb-modal-footer">
          <button type="button" class="btn btn-secondary" id="ye-dlg-cancel">Cancel</button>
          <div style="display:flex; gap:8px;">${footer}</div>
        </div>
      </div>
    </div>
  `;

  const close = () => { expertsState.dialog = null; renderExpertsDialog(); };
  host.querySelector('#ye-dlg-close')?.addEventListener('click', close);
  host.querySelector('#ye-dlg-cancel')?.addEventListener('click', close);

  host.querySelector('#ye-dlg-report')?.addEventListener('click', e => {
    expertsState.dialog = { type: 'report', expertId: e.target.getAttribute('data-exp-id') };
    renderExpertsDialog();
  });
  host.querySelector('#ye-dlg-req')?.addEventListener('click', e => {
    const exp = getExpertById(e.target.getAttribute('data-exp-id'));
    expertsState.dialog = { type: 'request', targetMode: 'single', expertIds: exp ? [exp.id] : [], destination: exp?.city || 'Jaipur' };
    renderExpertsDialog();
  });
  host.querySelector('#ye-req-mode')?.addEventListener('change', e => {
    expertsState.dialog.targetMode = e.target.value;
    renderExpertsDialog();
  });

  host.querySelector('#ye-req-submit')?.addEventListener('click', () => {
    const origin = host.querySelector('#ye-req-origin')?.value.trim();
    const destination = host.querySelector('#ye-req-dest')?.value.trim();
    const startDate = host.querySelector('#ye-req-start')?.value;
    const endDate = host.querySelector('#ye-req-end')?.value;
    const travellers = Number(host.querySelector('#ye-req-pax')?.value || 1);
    const budgetINR = Number(host.querySelector('#ye-req-budget')?.value || 0);
    const targetMode = host.querySelector('#ye-req-mode')?.value || 'single';
    const notes = host.querySelector('#ye-req-notes')?.value || '';
    const expertIds = [...host.querySelectorAll('.ye-req-exp-chk:checked')].map(c => c.value);
    const errEl = host.querySelector('#ye-req-err');
    const today = getTodayISTDateString(0);

    if (!origin || !destination) {
      errEl.textContent = 'Origin and destination cities are required.';
      errEl.style.display = 'block';
      return;
    }
    if (!startDate || !endDate || startDate < today || endDate < startDate) {
      errEl.textContent = 'Select valid future travel dates (end date on or after start date).';
      errEl.style.display = 'block';
      return;
    }
    if (budgetINR < 1000) {
      errEl.textContent = 'Budget must be at least ₹1,000.';
      errEl.style.display = 'block';
      return;
    }

    const req = createQuoteRequest({ origin, destination, startDate, endDate, travellers, budgetINR, notes, targetMode, expertIds });
    expertsState.selectedRequestId = req.id;
    close();
    toast('Quote request sent! Simulated expert quotes arriving...');
    setTimeout(() => {
      generateSimulatedQuotesForRequest(req.id);
      toast('New expert quotes received!');
      notifyChange();
    }, 650);
    if (typeof expertsState.onNavigateExpertsTab === 'function') {
      expertsState.onNavigateExpertsTab('requests');
    } else {
      notifyChange();
    }
  });

  host.querySelector('#ye-upi-submit-utr')?.addEventListener('click', async () => {
    const utr = (host.querySelector('#ye-upi-utr')?.value || '').trim();
    const errEl = host.querySelector('#ye-upi-err');
    if (!/^\d{12}$/.test(utr)) {
      errEl.textContent = 'Enter a valid 12-digit numeric UTR reference number.';
      errEl.style.display = 'block';
      return;
    }
    const btn = host.querySelector('#ye-upi-submit-utr');
    btn.disabled = true;
    try {
      const res = await fetch(`/api/experts/bookings/${encodeURIComponent(d.booking.id)}/submit-utr`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ utr }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not submit UTR.');
      await refreshServerUpiBookings(true);
      close();
      toast('UTR submitted! Waiting for agent verification.');
      notifyChange();
    } catch (err) {
      errEl.textContent = err?.message || 'Unable to submit UTR.';
      errEl.style.display = 'block';
      btn.disabled = false;
    }
  });

  host.querySelector('#ye-dep-pay')?.addEventListener('click', () => {
    const val = host.querySelector('#ye-dep-upi')?.value.trim() || '';
    const errEl = host.querySelector('#ye-dep-err');
    if (!validateUpiVpa(val) && !validateLuhn(val)) {
      errEl.textContent = 'Enter a valid UPI ID (e.g. aarav@okicici) or card number.';
      errEl.style.display = 'block';
      return;
    }
    const bk = acceptQuoteAndCreateBooking(d.quoteId, validateUpiVpa(val) ? `UPI (${val})` : 'Mock Card Deposit');
    close();
    if (bk) {
      toast(`Quote accepted! Ref ${bk.pnr} added to My Trips.`);
    }
    notifyChange();
  });

  host.querySelector('#ye-rep-submit')?.addEventListener('click', () => {
    const reason = host.querySelector('#ye-rep-reason')?.value;
    const details = host.querySelector('#ye-rep-details')?.value;
    submitExpertReport({ expertId: d.expertId, reason, details });
    close();
    toast('Report submitted to YatraSathi Trust & Safety.');
  });

  host.querySelector('#ye-rev-submit')?.addEventListener('click', () => {
    const rating = Number(host.querySelector('#ye-rev-rating')?.value || 5);
    const text = host.querySelector('#ye-rev-text')?.value;
    submitExpertReview({ expertId: d.expertId, requestId: d.requestId, rating, text });
    close();
    toast('Thank you! Your rating updated the expert profile.');
    notifyChange();
  });
}

export function setExpertsCategory(category) {
  expertsState.category = category || 'All';
}

export function renderExpertsSection(subTab, opts = {}) {
  expertsState.onChanged = opts.onChanged || null;
  expertsState.showToast = opts.showToast || null;
  expertsState.onNavigateExpertsTab = opts.onNavigateExpertsTab || null;

  syncApprovedExpertsFromServer(() => notifyChange());
  if (subTab === 'quotes' && !expertsState.upiBookingsSynced) {
    expertsState.upiBookingsSynced = true;
    refreshServerUpiBookings(true).then(() => notifyChange());
  }

  let body = '';
  if (subTab === 'find') body = renderFindExperts();
  else if (subTab === 'requests') body = renderMyRequests();
  else if (subTab === 'quotes') body = renderQuotesTab();
  else body = renderBecomeExpertTab();

  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-md);">
      ${renderTrustBanner()}
      ${body}
    </div>
  `;
}

export function bindExpertsEvents(rootEl) {
  if (!rootEl) return;

  rootEl.querySelector('#ye-city-search')?.addEventListener('input', e => {
    expertsState.city = e.target.value;
    notifyChange();
  });
  rootEl.querySelector('#ye-travel-date')?.addEventListener('change', e => {
    expertsState.travelDate = e.target.value;
  });
  rootEl.querySelectorAll('[data-ye-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      expertsState.category = btn.getAttribute('data-ye-cat');
      notifyChange();
    });
  });
  rootEl.querySelector('#ye-sort')?.addEventListener('change', e => {
    expertsState.sortBy = e.target.value;
    notifyChange();
  });
  rootEl.querySelector('#ye-open-filters')?.addEventListener('click', () => {
    expertsState.mobileFiltersOpen = true;
    notifyChange();
  });
  rootEl.querySelector('#ye-close-filters')?.addEventListener('click', () => {
    expertsState.mobileFiltersOpen = false;
    notifyChange();
  });
  const reset = () => {
    expertsState.city = '';
    expertsState.category = 'All';
    expertsState.language = 'All';
    expertsState.maxPrice = 15000;
    expertsState.minRating = 0;
    expertsState.verifiedOnly = false;
    notifyChange();
  };
  rootEl.querySelector('#ye-clear-filters')?.addEventListener('click', reset);
  rootEl.querySelector('#ye-empty-reset')?.addEventListener('click', reset);

  rootEl.querySelector('#ye-verified-only')?.addEventListener('change', e => {
    expertsState.verifiedOnly = e.target.checked;
    notifyChange();
  });
  rootEl.querySelector('#ye-lang-filter')?.addEventListener('change', e => {
    expertsState.language = e.target.value;
    notifyChange();
  });
  rootEl.querySelector('#ye-rating-filter')?.addEventListener('change', e => {
    expertsState.minRating = Number(e.target.value);
    notifyChange();
  });
  rootEl.querySelector('#ye-price-filter')?.addEventListener('change', e => {
    expertsState.maxPrice = Number(e.target.value);
    notifyChange();
  });

  rootEl.querySelectorAll('[data-ye-save]').forEach(btn => {
    btn.addEventListener('click', () => {
      toggleSaveExpert(btn.getAttribute('data-ye-save'));
      notifyChange();
    });
  });
  rootEl.querySelectorAll('[data-ye-profile]').forEach(btn => {
    btn.addEventListener('click', () => {
      expertsState.dialog = { type: 'profile', expertId: btn.getAttribute('data-ye-profile') };
      renderExpertsDialog();
    });
  });
  rootEl.querySelectorAll('[data-ye-quote]').forEach(btn => {
    btn.addEventListener('click', () => {
      const exp = getExpertById(btn.getAttribute('data-ye-quote'));
      expertsState.dialog = {
        type: 'request',
        targetMode: 'single',
        expertIds: exp ? [exp.id] : [],
        destination: exp?.city || 'Jaipur',
        startDate: expertsState.travelDate,
      };
      renderExpertsDialog();
    });
  });
  rootEl.querySelector('#ye-open-broadcast')?.addEventListener('click', () => {
    expertsState.dialog = {
      type: 'request',
      targetMode: 'broadcast',
      expertIds: [],
      destination: expertsState.city || 'Jaipur',
      startDate: expertsState.travelDate,
    };
    renderExpertsDialog();
  });

  // Requests & Messages
  rootEl.querySelectorAll('[data-select-req]').forEach(card => {
    card.addEventListener('click', () => {
      expertsState.selectedRequestId = card.getAttribute('data-select-req');
      notifyChange();
    });
  });
  rootEl.querySelector('#ye-cancel-req')?.addEventListener('click', e => {
    cancelRequest(e.target.getAttribute('data-req-id'));
    toast('Request cancelled');
    notifyChange();
  });
  rootEl.querySelector('#ye-mark-completed')?.addEventListener('click', e => {
    const reqId = e.target.getAttribute('data-req-id');
    const expId = e.target.getAttribute('data-exp-id');
    expertsState.dialog = { type: 'review', requestId: reqId, expertId: expId };
    renderExpertsDialog();
  });
  rootEl.querySelectorAll('[data-ye-report]').forEach(btn => {
    btn.addEventListener('click', () => {
      expertsState.dialog = { type: 'report', expertId: btn.getAttribute('data-ye-report') };
      renderExpertsDialog();
    });
  });
  rootEl.querySelector('#ye-msg-send')?.addEventListener('click', e => {
    const reqId = e.target.getAttribute('data-req-id');
    const inp = rootEl.querySelector('#ye-msg-input');
    if (inp && inp.value.trim()) {
      sendMessage(reqId, 'traveler', inp.value.trim(), 'You');
      notifyChange();
    }
  });

  // Quotes
  rootEl.querySelectorAll('[data-accept-quote]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const quoteId = btn.getAttribute('data-accept-quote');
      try {
        const res = await fetch(`/api/experts/quotes/${encodeURIComponent(quoteId)}/book-upi`, {
          method: 'POST',
          credentials: 'include',
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.booking) {
          await refreshServerUpiBookings(true);
          expertsState.dialog = { type: 'direct_upi', booking: data.booking, upiUri: data.upiUri, qrUrl: data.qrUrl };
          renderExpertsDialog();
          return;
        }
      } catch {
        // Fallback to prototype local deposit modal if quote is a local demo quote or unauthenticated
      }
      expertsState.dialog = { type: 'deposit', quoteId };
      renderExpertsDialog();
    });
  });
  rootEl.querySelectorAll('[data-open-upi-booking]').forEach(btn => {
    btn.addEventListener('click', () => {
      const b = (expertsState.upiBookings || []).find(x => x.id === btn.getAttribute('data-open-upi-booking'));
      if (!b) return;
      expertsState.dialog = { type: 'direct_upi', booking: b, upiUri: b.upiUri, qrUrl: b.qrUrl };
      renderExpertsDialog();
    });
  });
  rootEl.querySelectorAll('[data-cancel-upi-booking]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const bookingId = btn.getAttribute('data-cancel-upi-booking');
      try {
        const res = await fetch(`/api/experts/bookings/${encodeURIComponent(bookingId)}/cancel-refund`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Traveler requested cancellation within 12h window' }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Cancellation failed');
        await refreshServerUpiBookings(true);
        toast(data.status === 'refund_requested' ? '12h refund requested! Agent will process your refund.' : 'Booking cancelled.');
        notifyChange();
      } catch (err) {
        toast(err?.message || 'Unable to cancel booking.');
      }
    });
  });
  rootEl.querySelectorAll('[data-decline-quote]').forEach(btn => {
    btn.addEventListener('click', () => {
      declineQuote(btn.getAttribute('data-decline-quote'));
      toast('Quote declined');
      notifyChange();
    });
  });

  // Become an Expert & Partner Dashboard
  rootEl.querySelector('#ye-submit-partner')?.addEventListener('click', () => {
    const name = rootEl.querySelector('#ye-app-name')?.value.trim();
    const city = rootEl.querySelector('#ye-app-city')?.value;
    const category = rootEl.querySelector('#ye-app-cat')?.value;
    const startingPriceINR = Number(rootEl.querySelector('#ye-app-price')?.value || 0);
    const idRef = rootEl.querySelector('#ye-app-id')?.value.trim();
    const phone = rootEl.querySelector('#ye-app-phone')?.value.trim();
    const bio = rootEl.querySelector('#ye-app-bio')?.value.trim();
    const errEl = rootEl.querySelector('#ye-app-error');

    if (!name || !idRef || !bio || startingPriceINR < 500) {
      errEl.textContent = 'Please complete Name, Govt/License Ref, Bio, and Starting Price (min ₹500).';
      errEl.style.display = 'block';
      return;
    }
    submitExpertApplication({ name, city, category, startingPriceINR, idRef, phone, bio });
    notifyChange();
    setTimeout(() => {
      approveExpertApplication();
      toast('Application approved (Mocked)! Verified badge added & Expert Dashboard unlocked.');
      notifyChange();
    }, 700);
  });

  rootEl.querySelector('#ye-toggle-avail')?.addEventListener('click', () => {
    const p = getPartnerProfile();
    if (p) {
      updatePartnerProfile({ available: !p.available });
      notifyChange();
    }
  });
  rootEl.querySelector('#ye-save-profile')?.addEventListener('click', () => {
    const startingPriceINR = Number(rootEl.querySelector('#ye-edit-price')?.value || 1500);
    const bio = rootEl.querySelector('#ye-edit-bio')?.value.trim();
    updatePartnerProfile({ startingPriceINR, bio });
    toast('Expert profile updated');
    notifyChange();
  });
  rootEl.querySelectorAll('[data-send-pquote]').forEach(btn => {
    btn.addEventListener('click', () => {
      const reqId = btn.getAttribute('data-send-pquote');
      const amt = Number(rootEl.querySelector(`#ye-pquote-${reqId}`)?.value || 2000);
      sendPartnerQuote(reqId, amt, 'Partner Expert custom itinerary');
      toast('Quote sent to traveler!');
      notifyChange();
    });
  });
}
