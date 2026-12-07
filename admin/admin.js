function formatDateDDMMYY(value) {
  if (value === null || value === undefined || value === '') return '—';
  const str = String(value).trim();
  const isoDateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateOnly) {
    return `${isoDateOnly[3]}/${isoDateOnly[2]}/${isoDateOnly[1].slice(-2)}`;
  }
  const num = Number(value);
  const d = Number.isFinite(num) && /^\d+$/.test(str) ? new Date(num) : new Date(str);
  if (Number.isNaN(d.getTime())) return str;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
}

const SECTIONS = [
  'overview',
  'users',
  'agents',
  'subscriptions',
  'moderation',
  'bookings',
  'announcements',
  'audit',
  'settings',
];

const adminState = {
  user: null,
  activeSection: 'overview',
  overview: null,
  loading: false,
  error: '',
  banner: null, // { type: 'ok' | 'err', text: string }
  users: {
    loading: false,
    error: '',
    search: '',
    role: 'all',
    status: 'all',
    provider: 'all',
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
    items: [],
  },
  agents: {
    loading: false,
    error: '',
    status: 'all',
    search: '',
    items: [],
  },
  subscriptions: {
    loading: false,
    error: '',
    plans: [],
    subscribers: [],
    invoices: [],
  },
  moderation: {
    loading: false,
    error: '',
    status: 'all',
    reports: [],
  },
  bookings: {
    loading: false,
    error: '',
    type: 'all',
    status: 'all',
    summary: null,
    items: [],
  },
  announcements: {
    loading: false,
    error: '',
    items: [],
  },
  settings: {
    loading: false,
    error: '',
    values: {
      agent_signups_enabled: true,
      review_posting_enabled: true,
      maintenance_banner_enabled: false,
    },
  },
  audit: {
    loading: false,
    error: '',
    action: 'all',
    search: '',
    page: 1,
    total: 0,
    totalPages: 1,
    items: [],
  },
};

async function adminFetch(url, options = {}) {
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

let lastFocusedBeforeModal = null;

function closeModal() {
  const bd = document.getElementById('ya-modal-backdrop');
  if (bd) {
    bd.hidden = true;
    bd.innerHTML = '';
  }
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
    try { lastFocusedBeforeModal.focus(); } catch {}
  }
  lastFocusedBeforeModal = null;
}

function openModal({ title, bodyHtml, onMount }) {
  lastFocusedBeforeModal = document.activeElement;
  let bd = document.getElementById('ya-modal-backdrop');
  if (!bd) {
    bd = document.createElement('div');
    bd.id = 'ya-modal-backdrop';
    bd.className = 'ya-modal-backdrop';
    bd.addEventListener('click', (e) => {
      if (e.target === bd) closeModal();
    });
    document.body.appendChild(bd);
  }
  bd.innerHTML = `
    <div class="ya-modal" role="dialog" aria-modal="true" aria-labelledby="ya-modal-title">
      <div class="ya-modal-header">
        <h2 id="ya-modal-title" style="margin:0; font-family:var(--font-display); font-size:1.2rem;">${esc(title)}</h2>
        <button type="button" class="btn btn-secondary ya-btn-sm" id="ya-modal-close" aria-label="Close dialog">Close</button>
      </div>
      <div id="ya-modal-body">${bodyHtml}</div>
    </div>
  `;
  bd.hidden = false;
  bd.querySelector('#ya-modal-close')?.addEventListener('click', closeModal);
  if (typeof onMount === 'function') onMount(bd);
  const firstInput = bd.querySelector('textarea, input, button:not(#ya-modal-close)');
  (firstInput || bd.querySelector('#ya-modal-close'))?.focus();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const bd = document.getElementById('ya-modal-backdrop');
    if (bd && !bd.hidden) closeModal();
  }
});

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

function showGuardScreen(title, message) {
  document.getElementById('admin-shell').hidden = true;
  const guard = document.getElementById('admin-guard-screen');
  guard.hidden = false;
  document.getElementById('ya-guard-title').textContent = title;
  document.getElementById('ya-guard-msg').textContent = message;
}

function renderSvgChart(series = []) {
  if (!series.length) {
    return `<p style="color:var(--color-text-secondary); margin:0;">No trend data available yet.</p>`;
  }
  const w = 640;
  const h = 210;
  const padL = 36;
  const padB = 28;
  const padT = 18;
  const maxVal = Math.max(10, ...series.map(d => d.bookings));
  const colW = (w - padL - 20) / series.length;

  const bars = series.map((d, idx) => {
    const barH = Math.max(6, Math.round(((h - padB - padT) * d.bookings) / maxVal));
    const x = Math.round(padL + idx * colW + colW * 0.22);
    const y = h - padB - barH;
    const bw = Math.max(18, Math.round(colW * 0.56));
    return `
      <g>
        <rect x="${x}" y="${y}" width="${bw}" height="${barH}" rx="6" fill="var(--color-brand-teal)" stroke="var(--color-brand-ink)" stroke-width="1.5"></rect>
        <text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--color-brand-ink)">${d.bookings}</text>
        <text x="${x + bw / 2}" y="${h - 8}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--color-text-secondary)">${esc(d.month)}</text>
      </g>
    `;
  }).join('');

  return `
    <svg class="ya-svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Monthly bookings trend chart">
      <line x1="${padL}" y1="${h - padB}" x2="${w - 10}" y2="${h - padB}" stroke="var(--color-border-default)" stroke-width="1.5"></line>
      ${bars}
    </svg>
  `;
}

function renderOverviewSection() {
  if (adminState.loading) {
    return `
      <div class="ya-kpi-grid" aria-busy="true">
        <div class="ya-skeleton"></div>
        <div class="ya-skeleton"></div>
        <div class="ya-skeleton"></div>
        <div class="ya-skeleton"></div>
      </div>
    `;
  }
  if (adminState.error) {
    return `
      <div class="error-alert-box" role="alert">
        <strong>Failed to load Admin Overview</strong>
        <p style="margin:6px 0 12px;">${esc(adminState.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-overview-retry">Retry</button>
      </div>
    `;
  }
  const ov = adminState.overview;
  if (!ov) {
    return `
      <div class="widget-card" style="text-align:center;">
        <p style="margin:0 0 12px; color:var(--color-text-secondary);">No overview metrics loaded yet.</p>
        <button type="button" class="btn btn-primary" id="ya-overview-retry">Load Overview</button>
      </div>
    `;
  }

  const k = ov.kpis;
  const byType = k.bookingsByType || {};
  return `
    <div style="display:flex; flex-direction:column; gap:var(--space-lg);">
      <div class="section-header-row">
        <div>
          <span class="section-label">Platform Operations</span>
          <h1 class="section-main-heading">Admin Overview</h1>
          <p class="section-subtitle">Aggregate platform health. Passwords, payment credentials, and private trip notes are never exposed.</p>
        </div>
        <button type="button" class="btn btn-secondary" id="ya-overview-refresh">Refresh</button>
      </div>

      <div class="ya-kpi-grid">
        <div class="ya-kpi-card"><span class="ya-kpi-label">Registered Users</span><div class="ya-kpi-value">${k.totalUsers}</div></div>
        <div class="ya-kpi-card"><span class="ya-kpi-label">Local Agents</span><div class="ya-kpi-value">${k.totalAgents}</div></div>
        <div class="ya-kpi-card"><span class="ya-kpi-label">Pending Verifications</span><div class="ya-kpi-value" style="color:var(--color-state-warning);">${k.pendingVerifications}</div></div>
        <div class="ya-kpi-card"><span class="ya-kpi-label">Active Subscriptions</span><div class="ya-kpi-value">${k.activeSubscriptions}</div></div>
        <div class="ya-kpi-card"><span class="ya-kpi-label">Monthly Revenue</span><div class="ya-kpi-value" style="color:var(--color-brand-teal);">${formatINR(k.monthlyRevenueINR)}</div></div>
        <div class="ya-kpi-card"><span class="ya-kpi-label">Open Reports</span><div class="ya-kpi-value" style="color:var(--color-state-error);">${k.openReports}</div></div>
      </div>

      <div class="ya-kpi-card">
        <span class="ya-kpi-label">Bookings by Type (Aggregate)</span>
        <div class="ya-type-pills">
          <span class="ya-pill">Flights: ${byType.flight || 0}</span>
          <span class="ya-pill">Hotels: ${byType.hotel || 0}</span>
          <span class="ya-pill">Trains: ${byType.train || 0}</span>
          <span class="ya-pill">Buses: ${byType.bus || 0}</span>
          <span class="ya-pill">Cabs: ${byType.cab || 0}</span>
          <span class="ya-pill">Local Experts: ${byType.expert || 0}</span>
        </div>
      </div>

      <div class="ya-chart-card">
        <h2 class="widget-title" style="margin-bottom: 12px;">Monthly Bookings Trend</h2>
        ${renderSvgChart(ov.chartSeries)}
      </div>
    </div>
  `;
}

function renderPlaceholderSection(sec) {
  const titles = {
    users: 'Users Directory',
    agents: 'Agent Verification Queue',
    subscriptions: 'Subscriptions & Plans',
    moderation: 'Reviews & Posts Moderation',
    bookings: 'Aggregate Bookings',
    announcements: 'Platform Announcements',
    audit: 'Admin Audit Log',
    settings: 'Platform Settings',
  };
  return `
    <div class="widget-card" style="padding:var(--space-2xl) var(--space-lg); text-align:center;">
      <span class="ya-pill" style="background:var(--color-brand-saffron);">Next Step</span>
      <h1 class="section-main-heading" style="margin:10px 0 6px;">${esc(titles[sec] || sec)}</h1>
      <p class="section-subtitle" style="margin:0 auto; max-width:480px;">This admin section will be implemented in the next step.</p>
    </div>
  `;
}

function renderBanner() {
  if (!adminState.banner) return '';
  const cls = adminState.banner.type === 'err' ? 'ya-banner--err' : 'ya-banner--ok';
  return `<div class="ya-banner ${cls}" role="status">${esc(adminState.banner.text)}</div>`;
}

function renderUsersSection() {
  const u = adminState.users;
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">DIRECTORY</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Users</h1>
        <p class="section-subtitle" style="margin:0;">Search accounts, inspect minimal profile stats, suspend/reactivate with reason, or force logout. No impersonation.</p>
      </div>
      <button type="button" class="btn btn-secondary" id="ya-users-refresh">Refresh</button>
    </div>
    ${renderBanner()}
    <form class="ya-toolbar" id="ya-users-filter-form">
      <input type="search" class="ya-input" id="ya-users-search" placeholder="Search name or email..." value="${esc(u.search)}" aria-label="Search users by name or email">
      <select class="ya-select" id="ya-users-role" aria-label="Filter by role">
        <option value="all"${u.role === 'all' ? ' selected' : ''}>All roles</option>
        <option value="user"${u.role === 'user' ? ' selected' : ''}>User</option>
        <option value="agent"${u.role === 'agent' ? ' selected' : ''}>Agent</option>
        <option value="admin"${u.role === 'admin' ? ' selected' : ''}>Admin</option>
      </select>
      <select class="ya-select" id="ya-users-status" aria-label="Filter by status">
        <option value="all"${u.status === 'all' ? ' selected' : ''}>All statuses</option>
        <option value="active"${u.status === 'active' ? ' selected' : ''}>Active</option>
        <option value="pending"${u.status === 'pending' ? ' selected' : ''}>Pending</option>
        <option value="rejected"${u.status === 'rejected' ? ' selected' : ''}>Rejected</option>
        <option value="suspended"${u.status === 'suspended' ? ' selected' : ''}>Suspended</option>
      </select>
      <select class="ya-select" id="ya-users-provider" aria-label="Filter by sign-in method">
        <option value="all"${u.provider === 'all' ? ' selected' : ''}>All sign-in methods</option>
        <option value="google"${u.provider === 'google' ? ' selected' : ''}>Google Sign-In</option>
        <option value="email"${u.provider === 'email' ? ' selected' : ''}>Email &amp; Password</option>
      </select>
      <button type="submit" class="btn btn-primary ya-btn-sm">Filter</button>
    </form>
    ${u.loading ? `<div class="ya-skeleton" style="height:220px;"></div>` : ''}
    ${!u.loading && u.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(u.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-users-retry">Retry</button>
      </div>` : ''}
    ${!u.loading && !u.error && u.items.length === 0 ? `
      <div class="widget-card" style="padding:var(--space-xl); text-align:center;">
        <p class="section-subtitle" style="margin:0;">No users matched the current search or filters.</p>
      </div>` : ''}
    ${!u.loading && !u.error && u.items.length > 0 ? `
      <div class="ya-table-wrap">
        <table class="ya-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Sign-In</th>
              <th>Role</th>
              <th>Status</th>
              <th>Joined</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${u.items.map(item => `
              <tr>
                <td>
                  <div style="font-weight:700;">${esc(item.name || 'Unnamed')}</div>
                  <div style="font-size:0.78rem; color:var(--color-text-muted);">${esc(item.email)}</div>
                </td>
                <td>
                  ${item.auth_provider === 'google'
                    ? `<span class="ya-badge ya-badge--active" title="Signed in with Google">Google</span>`
                    : `<span class="ya-badge" style="background:rgba(16,55,40,0.08); color:#364b43;">Email</span>`}
                </td>
                <td style="text-transform:capitalize;">${esc(item.role)}</td>
                <td><span class="ya-badge ya-badge--${esc(item.status)}">${esc(item.status)}</span></td>
                <td style="font-size:0.8rem; color:var(--color-text-muted); white-space:nowrap;">${esc(formatDateDDMMYY(item.created_at))}</td>
                <td>
                  <div class="ya-actions-row">
                    <button type="button" class="btn btn-secondary ya-btn-sm" data-user-view="${esc(item.id)}">View</button>
                    ${item.status === 'suspended'
                      ? `<button type="button" class="btn btn-primary ya-btn-sm" data-user-reactivate="${esc(item.id)}" data-user-email="${esc(item.email)}">Reactivate</button>`
                      : item.id !== adminState.user?.id
                        ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-user-suspend="${esc(item.id)}" data-user-email="${esc(item.email)}">Suspend</button>`
                        : ''
                    }
                    <button type="button" class="btn btn-secondary ya-btn-sm" data-user-logout="${esc(item.id)}" data-user-email="${esc(item.email)}">Force Logout</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <div class="ya-pagination">
        <span>Showing page ${u.page} of ${u.totalPages} (${u.total} total)</span>
        <div class="ya-actions-row">
          <button type="button" class="btn btn-secondary ya-btn-sm" id="ya-users-prev" ${u.page <= 1 ? 'disabled' : ''}>Previous</button>
          <button type="button" class="btn btn-secondary ya-btn-sm" id="ya-users-next" ${u.page >= u.totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>` : ''}
  `;
}

function renderAgentsSection() {
  const a = adminState.agents;
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">VERIFICATION QUEUE</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Local Agents</h1>
        <p class="section-subtitle" style="margin:0;">Review ID/licence details. Approving creates a live Find Experts profile and notifies the agent in-app.</p>
      </div>
      <button type="button" class="btn btn-secondary" id="ya-agents-refresh">Refresh</button>
    </div>
    ${renderBanner()}
    <form class="ya-toolbar" id="ya-agents-filter-form">
      <input type="search" class="ya-input" id="ya-agents-search" placeholder="Search applicant, city, or licence..." value="${esc(a.search)}" aria-label="Search agent applications">
      <select class="ya-select" id="ya-agents-status" aria-label="Filter applications by status">
        <option value="all"${a.status === 'all' ? ' selected' : ''}>All applications</option>
        <option value="pending"${a.status === 'pending' ? ' selected' : ''}>Pending</option>
        <option value="approved"${a.status === 'approved' ? ' selected' : ''}>Approved</option>
        <option value="rejected"${a.status === 'rejected' ? ' selected' : ''}>Rejected</option>
      </select>
      <button type="submit" class="btn btn-primary ya-btn-sm">Filter</button>
    </form>
    ${a.loading ? `<div class="ya-skeleton" style="height:220px;"></div>` : ''}
    ${!a.loading && a.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(a.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-agents-retry">Retry</button>
      </div>` : ''}
    ${!a.loading && !a.error && a.items.length === 0 ? `
      <div class="widget-card" style="padding:var(--space-xl); text-align:center;">
        <p class="section-subtitle" style="margin:0;">No agent applications found for this filter.</p>
      </div>` : ''}
    ${!a.loading && !a.error && a.items.length > 0 ? `
      <div class="ya-queue-grid">
        ${a.items.map(app => {
          const d = app.details || {};
          const initials = String(app.name || app.email || 'AG')
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map(p => p[0] || '')
            .join('')
            .toUpperCase() || 'AG';
          const licenceVal = d.licenceNo || d.idNumber || '';
          const phoneVal = d.phone || '';
          return `
            <article class="ya-queue-card">
              <div class="ya-agent-card-head">
                <div class="ya-profile-identity">
                  <div class="ya-profile-avatar" aria-hidden="true">${esc(initials)}</div>
                  <div>
                    <h2 style="margin:0; font-size:1.05rem; font-family:var(--font-display); color:var(--color-brand-ink);">${esc(app.name || 'Applicant')}</h2>
                    <div class="ya-profile-email">${esc(app.email)}</div>
                  </div>
                </div>
                <span class="ya-badge ya-badge--${esc(app.status)}">${esc(app.status)}</span>
              </div>
              <div class="ya-agent-meta-grid">
                <div class="ya-agent-meta-item">
                  <div class="ya-agent-meta-lbl">City</div>
                  <div class="ya-agent-meta-val">${esc(d.city || '—')}</div>
                </div>
                <div class="ya-agent-meta-item">
                  <div class="ya-agent-meta-lbl">Category</div>
                  <div class="ya-agent-meta-val">${esc(d.category || '—')}</div>
                </div>
                <div class="ya-agent-meta-item">
                  <div class="ya-agent-meta-lbl">Starting Fee</div>
                  <div class="ya-agent-meta-val">${d.startingPriceINR ? formatINR(d.startingPriceINR) : '₹1,500'}</div>
                </div>
                <div class="ya-agent-meta-item">
                  <div class="ya-agent-meta-lbl">ID Type</div>
                  <div class="ya-agent-meta-val">${esc(d.idType || 'Gov ID / Licence')}</div>
                </div>
                <div class="ya-agent-meta-item">
                  <div class="ya-agent-meta-lbl">ID / Licence</div>
                  <div class="ya-agent-meta-val${licenceVal ? '' : ' is-muted'}">${esc(licenceVal || 'Not provided')}</div>
                </div>
                <div class="ya-agent-meta-item">
                  <div class="ya-agent-meta-lbl">Phone</div>
                  <div class="ya-agent-meta-val${phoneVal ? '' : ' is-muted'}">${esc(phoneVal || '—')}</div>
                </div>
              </div>
              ${d.bio ? `<p style="margin:0; font-size:0.84rem; color:var(--color-text-secondary);">${esc(d.bio)}</p>` : ''}
              ${app.reviewReason ? `<div style="font-size:0.8rem; color:var(--color-text-muted);"><strong>Review note:</strong> ${esc(app.reviewReason)}</div>` : ''}
              <div class="ya-agent-card-footer">
                <span style="font-size:0.78rem; color:var(--color-text-muted);">${app.createdAt ? `Applied ${esc(formatDateDDMMYY(app.createdAt))}` : 'Verification application'}</span>
                <div class="ya-actions-row">
                  ${app.status !== 'approved' ? `<button type="button" class="btn btn-primary ya-btn-sm" data-agent-approve="${esc(app.id)}" data-agent-name="${esc(app.name)}">Approve</button>` : ''}
                  ${app.status !== 'rejected' ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-agent-reject="${esc(app.id)}" data-agent-name="${esc(app.name)}">Reject</button>` : ''}
                </div>
              </div>
            </article>
          `;
        }).join('')}
      </div>` : ''}

      <div class="ya-card" style="margin-top:var(--space-md); display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <strong>Cab Agency Drivers Verification Queue</strong>
          <span class="ya-role-pill">${(a.cabDrivers || []).length} driver(s)</span>
        </div>
        ${(a.cabDrivers || []).length === 0 ? `<p class="section-subtitle" style="margin:0; font-size:0.84rem;">No cab drivers submitted yet.</p>` : `
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${(a.cabDrivers || []).map(d => `
              <div style="border:1px solid var(--color-border-subtle); border-radius:var(--radius-md); padding:10px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div>
                  <strong>${esc(d.driver_name)}</strong> (${esc(d.phone)}) · Agency: ${esc(d.agent_name)}
                  <div style="font-size:0.8rem; color:var(--color-text-muted);">DL: <code>${esc(d.dl_number)}</code> · RC: <code>${esc(d.vehicle_rc)}</code> · Permit: <code>${esc(d.commercial_permit)}</code> · Ins: <code>${esc(d.insurance_number)}</code></div>
                </div>
                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                  <span class="ya-role-pill">${esc(String(d.status || 'pending').toUpperCase())}</span>
                  ${d.status !== 'approved' ? `<button type="button" class="btn btn-primary ya-btn-sm" data-drv-verify="${esc(d.id)}" data-drv-action="approve">Approve</button>` : ''}
                  ${d.status !== 'rejected' ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-drv-verify="${esc(d.id)}" data-drv-action="reject">Reject</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <div class="ya-card" style="margin-top:var(--space-md); display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <strong>Direct Vertical Onboarding (Hotels &amp; Bus Operators)</strong>
          <span class="ya-role-pill">${(a.verticalApps || []).length} application(s)</span>
        </div>
        ${(a.verticalApps || []).length === 0 ? `<p class="section-subtitle" style="margin:0; font-size:0.84rem;">No hotel or bus operator vertical applications yet.</p>` : `
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${(a.verticalApps || []).map(v => `
              <div style="border:1px solid var(--color-border-subtle); border-radius:var(--radius-md); padding:10px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div>
                  <strong>${esc(v.business_name)}</strong> · ${esc(v.vertical === 'hotel' ? 'Hotel' : 'Bus Operator')} · ${esc(v.city)}
                  <div style="font-size:0.8rem; color:var(--color-text-muted);">UPI: <code>${esc(v.payout_upi_id)}</code> · ${v.vertical === 'hotel' ? `Trade: ${esc(v.trade_license)} · Fire NOC: ${esc(v.fire_noc)} · GSTIN: ${esc(v.gstin)} · Owner ID: ${esc(v.owner_id_ref)}` : `Permit: ${esc(v.carriage_permit)} · RC: ${esc(v.vehicle_rc)} · Ins: ${esc(v.insurance_no)} · Driver DL: ${esc(v.driver_dl)}`}</div>
                </div>
                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                  <span class="ya-role-pill">${esc(String(v.status || 'pending').toUpperCase())}</span>
                  ${v.status !== 'approved' ? `<button type="button" class="btn btn-primary ya-btn-sm" data-vert-verify="${esc(v.id)}" data-vert-action="approve">Approve</button>` : ''}
                  ${v.status !== 'rejected' ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-vert-verify="${esc(v.id)}" data-vert-action="reject">Reject</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
  `;
}

function renderMain() {
  const container = document.getElementById('ya-main-content');
  if (!container) return;
  document.querySelectorAll('[data-admin-section]').forEach(btn => {
    const active = btn.getAttribute('data-admin-section') === adminState.activeSection;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  if (adminState.activeSection === 'overview') {
    container.innerHTML = renderOverviewSection();
    container.querySelector('#ya-overview-retry')?.addEventListener('click', loadOverview);
    container.querySelector('#ya-overview-refresh')?.addEventListener('click', loadOverview);
  } else if (adminState.activeSection === 'users') {
    container.innerHTML = renderUsersSection();
    bindUsersEvents(container);
  } else if (adminState.activeSection === 'agents') {
    container.innerHTML = renderAgentsSection();
    bindAgentsEvents(container);
  } else if (adminState.activeSection === 'subscriptions') {
    container.innerHTML = renderSubscriptionsSection();
    bindSubscriptionsEvents(container);
  } else if (adminState.activeSection === 'moderation') {
    container.innerHTML = renderModerationSection();
    bindModerationEvents(container);
  } else if (adminState.activeSection === 'bookings') {
    container.innerHTML = renderBookingsSection();
    bindBookingsEvents(container);
  } else if (adminState.activeSection === 'announcements') {
    container.innerHTML = renderAnnouncementsSection();
    bindAnnouncementsEvents(container);
  } else if (adminState.activeSection === 'audit') {
    container.innerHTML = renderAuditSection();
    bindAuditEvents(container);
  } else if (adminState.activeSection === 'settings') {
    container.innerHTML = renderSettingsSection();
    bindSettingsEvents(container);
  } else {
    container.innerHTML = renderPlaceholderSection(adminState.activeSection);
  }
}

async function loadUsers() {
  const u = adminState.users;
  u.loading = true;
  u.error = '';
  renderMain();
  try {
    const qs = new URLSearchParams({
      search: u.search,
      role: u.role,
      status: u.status,
      provider: u.provider,
      page: String(u.page),
      limit: String(u.limit),
    });
    const data = await adminFetch(`/api/admin/users?${qs.toString()}`);
    u.items = data.users || [];
    u.total = Number(data.total || 0);
    u.totalPages = Number(data.totalPages || 1);
    u.page = Number(data.page || 1);
  } catch (err) {
    u.error = err?.message || 'Unable to load users.';
  } finally {
    u.loading = false;
    renderMain();
  }
}

async function openUserProfileModal(userId) {
  openModal({
    title: 'User Profile',
    bodyHtml: `<div class="ya-skeleton" style="height:120px;"></div>`,
    onMount: async (bd) => {
      const body = bd.querySelector('#ya-modal-body');
      try {
        const data = await adminFetch(`/api/admin/users/${encodeURIComponent(userId)}`);
        const usr = data.user;
        const st = data.stats || {};
        const initials = String(usr.name || usr.email || 'YS')
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map(p => p[0] || '')
          .join('')
          .toUpperCase() || 'YS';
        body.innerHTML = `
          <div class="ya-profile-card">
            <div class="ya-profile-hero">
              <div class="ya-profile-identity">
                <div class="ya-profile-avatar" aria-hidden="true">${esc(initials)}</div>
                <div>
                  <div class="ya-profile-name">${esc(usr.name || 'Unnamed User')}</div>
                  <div class="ya-profile-email">${esc(usr.email)}</div>
                </div>
              </div>
              <div class="ya-profile-badges">
                <span class="ya-role-pill">${esc(usr.role)}</span>
                <span class="ya-badge ya-badge--${esc(usr.status)}">${esc(usr.status)}</span>
              </div>
            </div>

            <div class="ya-profile-stats">
              <div class="ya-profile-stat">
                <div class="ya-profile-stat-val">${Number(st.activeSessions || 0)}</div>
                <div class="ya-profile-stat-lbl">Active Sessions</div>
              </div>
              <div class="ya-profile-stat">
                <div class="ya-profile-stat-val">${Number(st.tripCount || 0)}</div>
                <div class="ya-profile-stat-lbl">Trips</div>
              </div>
              <div class="ya-profile-stat">
                <div class="ya-profile-stat-val">${Number(st.bookingCount || 0)}</div>
                <div class="ya-profile-stat-lbl">Bookings</div>
              </div>
            </div>

            <div class="ya-profile-meta-row">
              <span><strong>Joined:</strong> ${esc(formatDateDDMMYY(usr.created_at))}</span>
              ${usr.status_reason ? `<span><strong>Reason:</strong> ${esc(usr.status_reason)}</span>` : ''}
            </div>

            ${data.agentApplication ? `
              <div class="ya-profile-app-card">
                <div class="ya-profile-app-head">
                  <strong>Agent Application</strong>
                  <span class="ya-badge ya-badge--${esc(data.agentApplication.status)}">${esc(data.agentApplication.status)}</span>
                </div>
                <div class="ya-profile-app-details">
                  <span><strong>City:</strong> ${esc(data.agentApplication.details?.city || '—')}</span>
                  <span><strong>Category:</strong> ${esc(data.agentApplication.details?.category || '—')}</span>
                </div>
              </div>` : ''}

            <div class="ya-profile-privacy">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
              <span>Privacy guard: passwords, payment credentials, and private trip notes are never shown.</span>
            </div>
          </div>
        `;
      } catch (err) {
        body.innerHTML = `<p style="color:#b91c1c; margin:0;">${esc(err?.message || 'Failed to load profile.')}</p>`;
      }
    },
  });
}

function openUserActionModal({ userId, email, action }) {
  const meta = {
    suspend: { title: 'Suspend Account', btn: 'Confirm Suspend', needsReason: true, endpoint: `/api/admin/users/${encodeURIComponent(userId)}/suspend`, desc: `Suspend ${email} and terminate all active sessions?` },
    reactivate: { title: 'Reactivate Account', btn: 'Confirm Reactivate', needsReason: true, endpoint: `/api/admin/users/${encodeURIComponent(userId)}/reactivate`, desc: `Reactivate ${email}?` },
    logout: { title: 'Force Logout', btn: 'Terminate Sessions', needsReason: false, endpoint: `/api/admin/users/${encodeURIComponent(userId)}/force-logout`, desc: `Sign out ${email} from all active devices?` },
  }[action];
  if (!meta) return;

  openModal({
    title: meta.title,
    bodyHtml: `
      <form id="ya-user-action-form" style="display:flex; flex-direction:column; gap:12px;">
        <p style="margin:0; font-size:0.9rem;">${esc(meta.desc)}</p>
        <label style="font-size:0.82rem; font-weight:700;">
          Reason ${meta.needsReason ? '(required)' : '(optional)'}
          <textarea class="ya-textarea" id="ya-action-reason" placeholder="Enter audit reason..." ${meta.needsReason ? 'required minlength="3"' : ''} style="margin-top:6px;"></textarea>
        </label>
        <div id="ya-action-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-action-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="ya-action-submit">${esc(meta.btn)}</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-action-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-user-action-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const reason = bd.querySelector('#ya-action-reason')?.value.trim() || '';
        const errEl = bd.querySelector('#ya-action-err');
        const submitBtn = bd.querySelector('#ya-action-submit');
        if (meta.needsReason && reason.length < 3) {
          errEl.textContent = 'Please enter a reason (min 3 characters).';
          errEl.hidden = false;
          return;
        }
        submitBtn.disabled = true;
        errEl.hidden = true;
        try {
          const res = await adminFetch(meta.endpoint, {
            method: 'POST',
            body: JSON.stringify({ reason: reason || 'Admin action' }),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message || 'Action completed.' };
          await loadUsers();
        } catch (err) {
          errEl.textContent = err?.message || 'Action failed.';
          errEl.hidden = false;
          submitBtn.disabled = false;
        }
      });
    },
  });
}

function bindUsersEvents(container) {
  container.querySelector('#ya-users-refresh')?.addEventListener('click', loadUsers);
  container.querySelector('#ya-users-retry')?.addEventListener('click', loadUsers);
  container.querySelector('#ya-users-filter-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminState.users.search = container.querySelector('#ya-users-search')?.value.trim() || '';
    adminState.users.role = container.querySelector('#ya-users-role')?.value || 'all';
    adminState.users.status = container.querySelector('#ya-users-status')?.value || 'all';
    adminState.users.provider = container.querySelector('#ya-users-provider')?.value || 'all';
    adminState.users.page = 1;
    loadUsers();
  });
  container.querySelector('#ya-users-prev')?.addEventListener('click', () => {
    if (adminState.users.page > 1) {
      adminState.users.page -= 1;
      loadUsers();
    }
  });
  container.querySelector('#ya-users-next')?.addEventListener('click', () => {
    if (adminState.users.page < adminState.users.totalPages) {
      adminState.users.page += 1;
      loadUsers();
    }
  });
  container.querySelectorAll('[data-user-view]').forEach(btn => {
    btn.addEventListener('click', () => openUserProfileModal(btn.getAttribute('data-user-view')));
  });
  container.querySelectorAll('[data-user-suspend]').forEach(btn => {
    btn.addEventListener('click', () => openUserActionModal({
      userId: btn.getAttribute('data-user-suspend'),
      email: btn.getAttribute('data-user-email'),
      action: 'suspend',
    }));
  });
  container.querySelectorAll('[data-user-reactivate]').forEach(btn => {
    btn.addEventListener('click', () => openUserActionModal({
      userId: btn.getAttribute('data-user-reactivate'),
      email: btn.getAttribute('data-user-email'),
      action: 'reactivate',
    }));
  });
  container.querySelectorAll('[data-user-logout]').forEach(btn => {
    btn.addEventListener('click', () => openUserActionModal({
      userId: btn.getAttribute('data-user-logout'),
      email: btn.getAttribute('data-user-email'),
      action: 'logout',
    }));
  });
}

async function loadAgentsQueue() {
  const a = adminState.agents;
  a.loading = true;
  a.error = '';
  renderMain();
  try {
    const qs = new URLSearchParams({ status: a.status, search: a.search });
    const [data, drvData, vertData] = await Promise.all([
      adminFetch(`/api/admin/agents/applications?${qs.toString()}`),
      adminFetch('/api/admin/cab-drivers').catch(() => ({ drivers: [] })),
      adminFetch('/api/admin/vertical-onboarding').catch(() => ({ applications: [] })),
    ]);
    a.items = data.applications || [];
    a.cabDrivers = drvData.drivers || [];
    a.verticalApps = vertData.applications || [];
  } catch (err) {
    a.error = err?.message || 'Unable to load agent verification queue.';
  } finally {
    a.loading = false;
    renderMain();
  }
}

function openAgentDecisionModal({ appId, name, decision }) {
  const isApprove = decision === 'approve';
  openModal({
    title: isApprove ? 'Approve Local Agent' : 'Reject Agent Application',
    bodyHtml: `
      <form id="ya-agent-decision-form" style="display:flex; flex-direction:column; gap:12px;">
        <p style="margin:0; font-size:0.9rem;">
          ${isApprove
            ? `Approve ${esc(name)}? This will publish their profile to Find Experts and notify them in-app.`
            : `Reject ${esc(name)}? They will be notified with your reason and can reapply.`
          }
        </p>
        <label style="font-size:0.82rem; font-weight:700;">
          ${isApprove ? 'Approval note (optional)' : 'Rejection reason (required)'}
          <textarea class="ya-textarea" id="ya-agent-reason" placeholder="${isApprove ? 'Verified ID & licence...' : 'Explain what needs to be corrected...'}" ${isApprove ? '' : 'required minlength="3"'} style="margin-top:6px;"></textarea>
        </label>
        <div id="ya-agent-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-agent-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="ya-agent-submit">${isApprove ? 'Confirm Approve' : 'Confirm Reject'}</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-agent-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-agent-decision-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const reason = bd.querySelector('#ya-agent-reason')?.value.trim() || '';
        const errEl = bd.querySelector('#ya-agent-err');
        const submitBtn = bd.querySelector('#ya-agent-submit');
        if (!isApprove && reason.length < 3) {
          errEl.textContent = 'Please provide a rejection reason (min 3 characters).';
          errEl.hidden = false;
          return;
        }
        submitBtn.disabled = true;
        errEl.hidden = true;
        try {
          const endpoint = `/api/admin/agents/applications/${encodeURIComponent(appId)}/${isApprove ? 'approve' : 'reject'}`;
          const res = await adminFetch(endpoint, {
            method: 'POST',
            body: JSON.stringify({ reason: reason || 'Verified and approved by admin' }),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message || 'Decision saved.' };
          await loadAgentsQueue();
        } catch (err) {
          errEl.textContent = err?.message || 'Failed to save decision.';
          errEl.hidden = false;
          submitBtn.disabled = false;
        }
      });
    },
  });
}

function bindAgentsEvents(container) {
  container.querySelector('#ya-agents-refresh')?.addEventListener('click', loadAgentsQueue);
  container.querySelector('#ya-agents-retry')?.addEventListener('click', loadAgentsQueue);
  container.querySelectorAll('[data-drv-verify]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-drv-verify');
      const action = btn.getAttribute('data-drv-action');
      btn.disabled = true;
      try {
        await adminFetch(`/api/admin/cab-drivers/${encodeURIComponent(id)}/verify`, {
          method: 'POST',
          body: JSON.stringify({ action }),
        });
        adminState.banner = { type: 'ok', text: `Driver ${action}d.` };
        await loadAgentsQueue();
      } catch (err) {
        adminState.banner = { type: 'err', text: err?.message || 'Driver verification failed.' };
        btn.disabled = false;
        renderMain();
      }
    });
  });
  container.querySelectorAll('[data-vert-verify]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-vert-verify');
      const action = btn.getAttribute('data-vert-action');
      btn.disabled = true;
      try {
        await adminFetch(`/api/admin/vertical-onboarding/${encodeURIComponent(id)}/verify`, {
          method: 'POST',
          body: JSON.stringify({ action }),
        });
        adminState.banner = { type: 'ok', text: `Vertical application ${action}d.` };
        await loadAgentsQueue();
      } catch (err) {
        adminState.banner = { type: 'err', text: err?.message || 'Vertical verification failed.' };
        btn.disabled = false;
        renderMain();
      }
    });
  });
  container.querySelector('#ya-agents-filter-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminState.agents.search = container.querySelector('#ya-agents-search')?.value.trim() || '';
    adminState.agents.status = container.querySelector('#ya-agents-status')?.value || 'all';
    loadAgentsQueue();
  });
  container.querySelectorAll('[data-agent-approve]').forEach(btn => {
    btn.addEventListener('click', () => openAgentDecisionModal({
      appId: btn.getAttribute('data-agent-approve'),
      name: btn.getAttribute('data-agent-name'),
      decision: 'approve',
    }));
  });
  container.querySelectorAll('[data-agent-reject]').forEach(btn => {
    btn.addEventListener('click', () => openAgentDecisionModal({
      appId: btn.getAttribute('data-agent-reject'),
      name: btn.getAttribute('data-agent-name'),
      decision: 'reject',
    }));
  });
}

function renderSubscriptionsSection() {
  const s = adminState.subscriptions;
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">REVENUE &amp; PLANS</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Subscriptions</h1>
        <p class="section-subtitle" style="margin:0;">Manage the two partner plans, grant/extend/cancel subscriptions, and inspect mock invoices.</p>
      </div>
      <div class="ya-actions-row">
        <button type="button" class="btn btn-primary" id="ya-sub-grant-btn">+ Grant Subscription</button>
        <button type="button" class="btn btn-secondary" id="ya-subs-refresh">Refresh</button>
      </div>
    </div>
    ${renderBanner()}
    ${s.loading ? `<div class="ya-skeleton" style="height:220px;"></div>` : ''}
    ${!s.loading && s.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(s.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-subs-retry">Retry</button>
      </div>` : ''}
    ${!s.loading && !s.error ? `
      <h2 style="font-family:var(--font-display); font-size:1.1rem; margin:0 0 10px;">Partner Plans</h2>
      <div class="ya-queue-grid" style="margin-bottom:var(--space-lg);">
        ${s.plans.map(p => `
          <article class="ya-queue-card">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <div>
                <h3 style="margin:0; font-family:var(--font-display); font-size:1.05rem;">${esc(p.name)}</h3>
                <div style="font-size:1.35rem; font-weight:800; color:var(--color-brand-teal); margin-top:4px;">${formatINR(p.priceINR)} <span style="font-size:0.78rem; font-weight:600; color:var(--color-text-muted);">/ ${esc(p.billingCycle)}</span></div>
              </div>
              <button type="button" class="btn btn-secondary ya-btn-sm" data-plan-edit="${esc(p.id)}">Edit Plan</button>
            </div>
            <ul style="margin:4px 0 0; padding-left:18px; font-size:0.84rem; color:var(--color-text-secondary);">
              ${(p.entitlements || []).map(e => `<li>${esc(e)}</li>`).join('')}
            </ul>
          </article>
        `).join('')}
      </div>

      <h2 style="font-family:var(--font-display); font-size:1.1rem; margin:0 0 10px;">Subscribers (${s.subscribers.length})</h2>
      ${s.subscribers.length === 0
        ? `<div class="widget-card" style="padding:var(--space-lg); margin-bottom:var(--space-lg);"><p class="section-subtitle" style="margin:0;">No subscribers yet. Use "+ Grant Subscription" to assign a plan.</p></div>`
        : `<div class="ya-table-wrap" style="margin-bottom:var(--space-lg);">
            <table class="ya-table">
              <thead>
                <tr><th>Subscriber</th><th>Plan</th><th>Status</th><th>Period End</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${s.subscribers.map(sub => `
                  <tr>
                    <td>
                      <div style="font-weight:700;">${esc(sub.subscriber_name || sub.agent_id)}</div>
                      <div style="font-size:0.78rem; color:var(--color-text-muted);">${esc(sub.subscriber_email || '—')}</div>
                    </td>
                    <td style="text-transform:capitalize;">${esc(sub.plan_id)}</td>
                    <td><span class="ya-badge ya-badge--${sub.status === 'active' ? 'active' : sub.status === 'cancelled' ? 'rejected' : 'pending'}">${esc(sub.status)}</span></td>
                    <td style="font-size:0.8rem; color:var(--color-text-muted);">${esc(formatDateDDMMYY(sub.current_period_end))}</td>
                    <td>
                      <div class="ya-actions-row">
                        <button type="button" class="btn btn-secondary ya-btn-sm" data-sub-extend="${esc(sub.id)}">Extend</button>
                        ${sub.status !== 'cancelled' ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-sub-cancel="${esc(sub.id)}">Cancel</button>` : ''}
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`}

      <h2 style="font-family:var(--font-display); font-size:1.1rem; margin:0 0 10px;">Mock Invoices (${s.invoices.length})</h2>
      ${s.invoices.length === 0
        ? `<div class="widget-card" style="padding:var(--space-lg);"><p class="section-subtitle" style="margin:0;">No mock invoices recorded yet.</p></div>`
        : `<div class="ya-table-wrap">
            <table class="ya-table">
              <thead>
                <tr><th>Invoice ID</th><th>Subscriber</th><th>Plan</th><th>Amount</th><th>Status</th><th>Issued</th></tr>
              </thead>
              <tbody>
                ${s.invoices.map(inv => `
                  <tr>
                    <td style="font-family:monospace; font-size:0.8rem;">${esc(inv.id)}</td>
                    <td>${esc(inv.subscriber_name || inv.subscriber_email || inv.subscriber_id)}</td>
                    <td style="text-transform:capitalize;">${esc(inv.plan_id)}</td>
                    <td>${formatINR(inv.amount_inr)}</td>
                    <td><span class="ya-badge ya-badge--active">${esc(inv.status)}</span></td>
                    <td style="font-size:0.8rem; color:var(--color-text-muted);">${esc(formatDateDDMMYY(inv.issued_at))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`}
    ` : ''}
  `;
}

async function loadSubscriptions() {
  const s = adminState.subscriptions;
  s.loading = true;
  s.error = '';
  renderMain();
  try {
    const data = await adminFetch('/api/admin/subscriptions');
    s.plans = data.plans || [];
    s.subscribers = data.subscribers || [];
    s.invoices = data.invoices || [];
  } catch (err) {
    s.error = err?.message || 'Unable to load subscriptions.';
  } finally {
    s.loading = false;
    renderMain();
  }
}

function openEditPlanModal(plan) {
  openModal({
    title: `Edit Plan: ${plan.name}`,
    bodyHtml: `
      <form id="ya-plan-form" style="display:flex; flex-direction:column; gap:12px;">
        <label style="font-size:0.82rem; font-weight:700;">Plan Name
          <input type="text" class="ya-input" id="ya-plan-name" value="${esc(plan.name)}" required style="width:100%; margin-top:4px;">
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Monthly Price (INR)
          <input type="number" class="ya-input" id="ya-plan-price" value="${Number(plan.priceINR || 0)}" min="0" required style="width:100%; margin-top:4px;">
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Entitlements (one per line)
          <textarea class="ya-textarea" id="ya-plan-entitlements" style="margin-top:4px;">${esc((plan.entitlements || []).join('\n'))}</textarea>
        </label>
        <div id="ya-plan-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-plan-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Plan</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-plan-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-plan-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = bd.querySelector('#ya-plan-err');
        try {
          const res = await adminFetch(`/api/admin/subscriptions/plans/${encodeURIComponent(plan.id)}`, {
            method: 'PUT',
            body: JSON.stringify({
              name: bd.querySelector('#ya-plan-name').value.trim(),
              priceINR: Number(bd.querySelector('#ya-plan-price').value),
              entitlements: bd.querySelector('#ya-plan-entitlements').value.split('\n').map(x => x.trim()).filter(Boolean),
            }),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message };
          await loadSubscriptions();
        } catch (err) {
          errEl.textContent = err?.message || 'Failed to update plan.';
          errEl.hidden = false;
        }
      });
    },
  });
}

function openGrantSubModal() {
  const plans = adminState.subscriptions.plans;
  openModal({
    title: 'Grant Subscription',
    bodyHtml: `
      <form id="ya-grant-form" style="display:flex; flex-direction:column; gap:12px;">
        <label style="font-size:0.82rem; font-weight:700;">Subscriber Email
          <input type="email" class="ya-input" id="ya-grant-email" placeholder="agent@example.com" required style="width:100%; margin-top:4px;">
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Plan
          <select class="ya-select" id="ya-grant-plan" style="width:100%; margin-top:4px;">
            ${plans.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (${formatINR(p.priceINR)})</option>`).join('')}
          </select>
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Duration (days)
          <input type="number" class="ya-input" id="ya-grant-days" value="30" min="1" max="365" required style="width:100%; margin-top:4px;">
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Reason (required)
          <textarea class="ya-textarea" id="ya-grant-reason" placeholder="Partner onboarding grant..." required minlength="3" style="margin-top:4px;"></textarea>
        </label>
        <div id="ya-grant-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-grant-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Confirm Grant</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-grant-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-grant-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = bd.querySelector('#ya-grant-err');
        try {
          const res = await adminFetch('/api/admin/subscriptions/grant', {
            method: 'POST',
            body: JSON.stringify({
              email: bd.querySelector('#ya-grant-email').value.trim(),
              planId: bd.querySelector('#ya-grant-plan').value,
              days: Number(bd.querySelector('#ya-grant-days').value),
              reason: bd.querySelector('#ya-grant-reason').value.trim(),
            }),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message };
          await loadSubscriptions();
        } catch (err) {
          errEl.textContent = err?.message || 'Grant failed.';
          errEl.hidden = false;
        }
      });
    },
  });
}

function openSubActionModal({ subId, action }) {
  const isExtend = action === 'extend';
  openModal({
    title: isExtend ? 'Extend Subscription' : 'Cancel Subscription',
    bodyHtml: `
      <form id="ya-sub-act-form" style="display:flex; flex-direction:column; gap:12px;">
        ${isExtend ? `<label style="font-size:0.82rem; font-weight:700;">Extend by (days)
          <input type="number" class="ya-input" id="ya-sub-days" value="30" min="1" max="365" required style="width:100%; margin-top:4px;">
        </label>` : `<p style="margin:0; font-size:0.9rem;">Cancel subscription <code>${esc(subId)}</code>?</p>`}
        <label style="font-size:0.82rem; font-weight:700;">Reason (required)
          <textarea class="ya-textarea" id="ya-sub-reason" required minlength="3" placeholder="Enter audit reason..." style="margin-top:4px;"></textarea>
        </label>
        <div id="ya-sub-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-sub-cancel-btn">Cancel</button>
          <button type="submit" class="btn btn-primary">${isExtend ? 'Confirm Extend' : 'Confirm Cancel'}</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-sub-cancel-btn')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-sub-act-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = bd.querySelector('#ya-sub-err');
        try {
          const payload = { reason: bd.querySelector('#ya-sub-reason').value.trim() };
          if (isExtend) payload.days = Number(bd.querySelector('#ya-sub-days').value);
          const res = await adminFetch(`/api/admin/subscriptions/${encodeURIComponent(subId)}/${action}`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message };
          await loadSubscriptions();
        } catch (err) {
          errEl.textContent = err?.message || 'Action failed.';
          errEl.hidden = false;
        }
      });
    },
  });
}

function bindSubscriptionsEvents(container) {
  container.querySelector('#ya-subs-refresh')?.addEventListener('click', loadSubscriptions);
  container.querySelector('#ya-subs-retry')?.addEventListener('click', loadSubscriptions);
  container.querySelector('#ya-sub-grant-btn')?.addEventListener('click', openGrantSubModal);
  container.querySelectorAll('[data-plan-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const plan = adminState.subscriptions.plans.find(p => p.id === btn.getAttribute('data-plan-edit'));
      if (plan) openEditPlanModal(plan);
    });
  });
  container.querySelectorAll('[data-sub-extend]').forEach(btn => {
    btn.addEventListener('click', () => openSubActionModal({ subId: btn.getAttribute('data-sub-extend'), action: 'extend' }));
  });
  container.querySelectorAll('[data-sub-cancel]').forEach(btn => {
    btn.addEventListener('click', () => openSubActionModal({ subId: btn.getAttribute('data-sub-cancel'), action: 'cancel' }));
  });
}

function renderModerationSection() {
  const m = adminState.moderation;
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">TRUST &amp; SAFETY</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Reviews &amp; Posts</h1>
        <p class="section-subtitle" style="margin:0;">Moderation queue from user reports. Hide, restore, or delete with a reason, and warn or suspend authors.</p>
      </div>
      <button type="button" class="btn btn-secondary" id="ya-mod-refresh">Refresh</button>
    </div>
    ${renderBanner()}
    <form class="ya-toolbar" id="ya-mod-filter-form">
      <select class="ya-select" id="ya-mod-status" aria-label="Filter reports by status">
        <option value="all"${m.status === 'all' ? ' selected' : ''}>All reports</option>
        <option value="open"${m.status === 'open' ? ' selected' : ''}>Open</option>
        <option value="hidden"${m.status === 'hidden' ? ' selected' : ''}>Hidden</option>
        <option value="restored"${m.status === 'restored' ? ' selected' : ''}>Restored</option>
        <option value="deleted"${m.status === 'deleted' ? ' selected' : ''}>Deleted</option>
      </select>
      <button type="submit" class="btn btn-primary ya-btn-sm">Filter</button>
    </form>
    ${m.loading ? `<div class="ya-skeleton" style="height:220px;"></div>` : ''}
    ${!m.loading && m.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(m.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-mod-retry">Retry</button>
      </div>` : ''}
    ${!m.loading && !m.error && m.reports.length === 0 ? `
      <div class="widget-card" style="padding:var(--space-xl); text-align:center;">
        <p class="section-subtitle" style="margin:0;">No reported reviews or posts in this queue.</p>
      </div>` : ''}
    ${!m.loading && !m.error && m.reports.length > 0 ? `
      <div class="ya-queue-grid">
        ${m.reports.map(r => `
          <article class="ya-queue-card">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
              <div>
                <span class="ya-pill">${esc(r.target_type)} • ${Number(r.report_count || 1)} report${Number(r.report_count || 1) === 1 ? '' : 's'}</span>
                <h2 style="margin:6px 0 2px; font-size:1rem; font-family:var(--font-display);">${esc(r.content_title || r.target_id)}</h2>
              </div>
              <span class="ya-badge ya-badge--${r.moderation_status === 'restored' ? 'active' : r.moderation_status === 'open' ? 'pending' : 'rejected'}">${esc(r.moderation_status)}</span>
            </div>
            ${r.content_excerpt ? `<p style="margin:0; font-size:0.84rem; color:var(--color-text-secondary);">"${esc(r.content_excerpt)}"</p>` : ''}
            <div class="ya-detail-grid">
              <div><strong>Author:</strong> ${esc(r.author_name || r.author_user_id)}</div>
              <div><strong>Author Status:</strong> ${esc(r.author_status || 'active')}</div>
              <div><strong>Report Reason:</strong> ${esc(r.reason)}</div>
            </div>
            ${r.moderation_reason ? `<div style="font-size:0.8rem; color:var(--color-text-muted);"><strong>Mod note:</strong> ${esc(r.moderation_reason)}</div>` : ''}
            <div class="ya-actions-row" style="margin-top:auto;">
              ${r.moderation_status !== 'hidden' ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-mod-action="hide" data-mod-id="${esc(r.id)}">Hide</button>` : ''}
              ${r.moderation_status === 'hidden' ? `<button type="button" class="btn btn-primary ya-btn-sm" data-mod-action="restore" data-mod-id="${esc(r.id)}">Restore</button>` : ''}
              ${r.moderation_status !== 'deleted' ? `<button type="button" class="btn btn-secondary ya-btn-sm" data-mod-action="delete" data-mod-id="${esc(r.id)}">Delete</button>` : ''}
              <button type="button" class="btn btn-secondary ya-btn-sm" data-mod-action="warn-author" data-mod-id="${esc(r.id)}">Warn Author</button>
              <button type="button" class="btn btn-secondary ya-btn-sm" data-mod-action="suspend-author" data-mod-id="${esc(r.id)}">Suspend Author</button>
            </div>
          </article>
        `).join('')}
      </div>` : ''}
  `;
}

async function loadModeration() {
  const m = adminState.moderation;
  m.loading = true;
  m.error = '';
  renderMain();
  try {
    const qs = new URLSearchParams({ status: m.status });
    const data = await adminFetch(`/api/admin/moderation?${qs.toString()}`);
    m.reports = data.reports || [];
  } catch (err) {
    m.error = err?.message || 'Unable to load moderation queue.';
  } finally {
    m.loading = false;
    renderMain();
  }
}

function openModerationActionModal({ reportId, action }) {
  const labels = {
    hide: 'Hide Content',
    restore: 'Restore Content',
    delete: 'Delete Content',
    'warn-author': 'Warn Author',
    'suspend-author': 'Suspend Author',
  };
  openModal({
    title: labels[action] || 'Moderation Action',
    bodyHtml: `
      <form id="ya-mod-act-form" style="display:flex; flex-direction:column; gap:12px;">
        <p style="margin:0; font-size:0.9rem;">Confirm <strong>${esc(labels[action] || action)}</strong> on report <code>${esc(reportId)}</code>?</p>
        <label style="font-size:0.82rem; font-weight:700;">Reason (required)
          <textarea class="ya-textarea" id="ya-mod-reason" required minlength="3" placeholder="Enter moderation reason..." style="margin-top:4px;"></textarea>
        </label>
        <div id="ya-mod-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-mod-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Confirm</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-mod-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-mod-act-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = bd.querySelector('#ya-mod-err');
        try {
          const res = await adminFetch(`/api/admin/moderation/${encodeURIComponent(reportId)}/${action}`, {
            method: 'POST',
            body: JSON.stringify({ reason: bd.querySelector('#ya-mod-reason').value.trim() }),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message };
          await loadModeration();
        } catch (err) {
          errEl.textContent = err?.message || 'Action failed.';
          errEl.hidden = false;
        }
      });
    },
  });
}

function bindModerationEvents(container) {
  container.querySelector('#ya-mod-refresh')?.addEventListener('click', loadModeration);
  container.querySelector('#ya-mod-retry')?.addEventListener('click', loadModeration);
  container.querySelector('#ya-mod-filter-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminState.moderation.status = container.querySelector('#ya-mod-status')?.value || 'all';
    loadModeration();
  });
  container.querySelectorAll('[data-mod-action]').forEach(btn => {
    btn.addEventListener('click', () => openModerationActionModal({
      reportId: btn.getAttribute('data-mod-id'),
      action: btn.getAttribute('data-mod-action'),
    }));
  });
}

function renderBookingsSection() {
  const b = adminState.bookings;
  const sum = b.summary || { totalBookings: 0, totalRevenueINR: 0, byType: {}, byStatus: {} };
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">READ-ONLY AGGREGATE</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Bookings</h1>
        <p class="section-subtitle" style="margin:0;">Aggregate counts, statuses, types, and revenue. No personal details beyond booking ID.</p>
      </div>
      <button type="button" class="btn btn-secondary" id="ya-bookings-refresh">Refresh</button>
    </div>
    ${b.loading ? `<div class="ya-skeleton" style="height:220px;"></div>` : ''}
    ${!b.loading && b.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(b.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-bookings-retry">Retry</button>
      </div>` : ''}
    ${!b.loading && !b.error ? `
      <div class="ya-kpi-grid" style="margin-bottom:var(--space-md);">
        <article class="ya-kpi-card">
          <span class="ya-kpi-label">Total Bookings</span>
          <span class="ya-kpi-value">${sum.totalBookings}</span>
        </article>
        <article class="ya-kpi-card">
          <span class="ya-kpi-label">Aggregate Revenue</span>
          <span class="ya-kpi-value" style="color:var(--color-brand-teal);">${formatINR(sum.totalRevenueINR)}</span>
        </article>
        <article class="ya-kpi-card" style="grid-column: 1 / -1;">
          <span class="ya-kpi-label">By Type</span>
          <div class="ya-type-pills">
            ${Object.entries(sum.byType || {}).map(([k, v]) => `<span class="ya-pill" style="text-transform:capitalize;">${esc(k)}: ${Number(v || 0)}</span>`).join('')}
          </div>
        </article>
      </div>
      <form class="ya-toolbar" id="ya-bookings-filter-form">
        <select class="ya-select" id="ya-bookings-type" aria-label="Filter bookings by type">
          <option value="all"${b.type === 'all' ? ' selected' : ''}>All types</option>
          <option value="flight"${b.type === 'flight' ? ' selected' : ''}>Flight</option>
          <option value="hotel"${b.type === 'hotel' ? ' selected' : ''}>Hotel</option>
          <option value="train"${b.type === 'train' ? ' selected' : ''}>Train</option>
          <option value="bus"${b.type === 'bus' ? ' selected' : ''}>Bus</option>
          <option value="cab"${b.type === 'cab' ? ' selected' : ''}>Cab</option>
          <option value="expert"${b.type === 'expert' ? ' selected' : ''}>Expert</option>
        </select>
        <button type="submit" class="btn btn-primary ya-btn-sm">Filter</button>
      </form>
      ${b.items.length === 0
        ? `<div class="widget-card" style="padding:var(--space-xl); text-align:center;"><p class="section-subtitle" style="margin:0;">No bookings matched the selected filters.</p></div>`
        : `<div class="ya-table-wrap">
            <table class="ya-table">
              <thead><tr><th>Booking ID</th><th>Type</th><th>Status</th><th>Amount</th><th>Created</th></tr></thead>
              <tbody>
                ${b.items.map(item => `
                  <tr>
                    <td style="font-family:monospace; font-size:0.82rem;">${esc(item.bookingId)}</td>
                    <td style="text-transform:capitalize;">${esc(item.type)}</td>
                    <td><span class="ya-badge ya-badge--active">${esc(item.status)}</span></td>
                    <td>${formatINR(item.amountINR)}</td>
                    <td style="font-size:0.8rem; color:var(--color-text-muted);">${esc(item.createdAt ? formatDateDDMMYY(item.createdAt) : '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`}
    ` : ''}
  `;
}

async function loadBookings() {
  const b = adminState.bookings;
  b.loading = true;
  b.error = '';
  renderMain();
  try {
    const qs = new URLSearchParams({ type: b.type, status: b.status });
    const data = await adminFetch(`/api/admin/bookings?${qs.toString()}`);
    b.summary = data.summary || null;
    b.items = data.bookings || [];
  } catch (err) {
    b.error = err?.message || 'Unable to load bookings.';
  } finally {
    b.loading = false;
    renderMain();
  }
}

function bindBookingsEvents(container) {
  container.querySelector('#ya-bookings-refresh')?.addEventListener('click', loadBookings);
  container.querySelector('#ya-bookings-retry')?.addEventListener('click', loadBookings);
  container.querySelector('#ya-bookings-filter-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminState.bookings.type = container.querySelector('#ya-bookings-type')?.value || 'all';
    loadBookings();
  });
}

function renderAnnouncementsSection() {
  const a = adminState.announcements;
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">IN-APP BROADCAST</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Announcements</h1>
        <p class="section-subtitle" style="margin:0;">Publish targeted in-app banner messages to all users or local agents only.</p>
      </div>
      <div class="ya-actions-row">
        <button type="button" class="btn btn-primary" id="ya-ann-new-btn">+ New Announcement</button>
        <button type="button" class="btn btn-secondary" id="ya-ann-refresh">Refresh</button>
      </div>
    </div>
    ${renderBanner()}
    ${a.loading ? `<div class="ya-skeleton" style="height:200px;"></div>` : ''}
    ${!a.loading && a.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(a.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-ann-retry">Retry</button>
      </div>` : ''}
    ${!a.loading && !a.error && a.items.length === 0 ? `
      <div class="widget-card" style="padding:var(--space-xl); text-align:center;">
        <p class="section-subtitle" style="margin:0;">No announcements published yet.</p>
      </div>` : ''}
    ${!a.loading && !a.error && a.items.length > 0 ? `
      <div class="ya-queue-grid">
        ${a.items.map(item => `
          <article class="ya-queue-card">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
              <div>
                <span class="ya-pill">${item.target_audience === 'agents' ? 'Agents Only' : 'All Users'}</span>
                <h2 style="margin:6px 0 2px; font-size:1.05rem; font-family:var(--font-display);">${esc(item.title)}</h2>
              </div>
              <span class="ya-badge ya-badge--${item.active ? 'active' : 'pending'}">${item.active ? 'Active' : 'Paused'}</span>
            </div>
            <p style="margin:0; font-size:0.88rem; color:var(--color-text-secondary);">${esc(item.message)}</p>
            <div style="font-size:0.78rem; color:var(--color-text-muted);">Published ${esc(formatDateDDMMYY(item.created_at))}</div>
            <div class="ya-actions-row" style="margin-top:auto;">
              <button type="button" class="btn btn-secondary ya-btn-sm" data-ann-toggle="${esc(item.id)}">${item.active ? 'Pause' : 'Activate'}</button>
              <button type="button" class="btn btn-secondary ya-btn-sm" data-ann-delete="${esc(item.id)}" data-ann-title="${esc(item.title)}">Delete</button>
            </div>
          </article>
        `).join('')}
      </div>` : ''}
  `;
}

async function loadAnnouncements() {
  const a = adminState.announcements;
  a.loading = true;
  a.error = '';
  renderMain();
  try {
    const data = await adminFetch('/api/admin/announcements');
    a.items = data.announcements || [];
  } catch (err) {
    a.error = err?.message || 'Unable to load announcements.';
  } finally {
    a.loading = false;
    renderMain();
  }
}

function openNewAnnouncementModal() {
  openModal({
    title: 'Publish Announcement',
    bodyHtml: `
      <form id="ya-ann-form" style="display:flex; flex-direction:column; gap:12px;">
        <label style="font-size:0.82rem; font-weight:700;">Audience
          <select class="ya-select" id="ya-ann-audience" style="width:100%; margin-top:4px;">
            <option value="all">All Users</option>
            <option value="agents">Agents Only</option>
          </select>
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Title
          <input type="text" class="ya-input" id="ya-ann-title" required minlength="2" placeholder="e.g. Holi Peak Travel Advisory" style="width:100%; margin-top:4px;">
        </label>
        <label style="font-size:0.82rem; font-weight:700;">Banner Message
          <textarea class="ya-textarea" id="ya-ann-message" required minlength="3" placeholder="Short announcement shown in-app..." style="margin-top:4px;"></textarea>
        </label>
        <div id="ya-ann-err" style="color:#b91c1c; font-size:0.82rem;" hidden></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-ann-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Publish</button>
        </div>
      </form>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-ann-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-ann-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = bd.querySelector('#ya-ann-err');
        try {
          const res = await adminFetch('/api/admin/announcements', {
            method: 'POST',
            body: JSON.stringify({
              targetAudience: bd.querySelector('#ya-ann-audience').value,
              title: bd.querySelector('#ya-ann-title').value.trim(),
              message: bd.querySelector('#ya-ann-message').value.trim(),
            }),
          });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message };
          await loadAnnouncements();
        } catch (err) {
          errEl.textContent = err?.message || 'Failed to publish.';
          errEl.hidden = false;
        }
      });
    },
  });
}

function openDeleteAnnouncementModal(id, title) {
  openModal({
    title: 'Delete Announcement',
    bodyHtml: `
      <p style="margin:0 0 12px; font-size:0.9rem;">Permanently delete announcement <strong>${esc(title)}</strong>?</p>
      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button type="button" class="btn btn-secondary" id="ya-ann-del-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="ya-ann-del-confirm">Confirm Delete</button>
      </div>
    `,
    onMount: (bd) => {
      bd.querySelector('#ya-ann-del-cancel')?.addEventListener('click', closeModal);
      bd.querySelector('#ya-ann-del-confirm')?.addEventListener('click', async () => {
        try {
          const res = await adminFetch(`/api/admin/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' });
          closeModal();
          adminState.banner = { type: 'ok', text: res.message };
          await loadAnnouncements();
        } catch (err) {
          closeModal();
          adminState.banner = { type: 'err', text: err?.message || 'Delete failed.' };
          renderMain();
        }
      });
    },
  });
}

function bindAnnouncementsEvents(container) {
  container.querySelector('#ya-ann-refresh')?.addEventListener('click', loadAnnouncements);
  container.querySelector('#ya-ann-retry')?.addEventListener('click', loadAnnouncements);
  container.querySelector('#ya-ann-new-btn')?.addEventListener('click', openNewAnnouncementModal);
  container.querySelectorAll('[data-ann-toggle]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await adminFetch(`/api/admin/announcements/${encodeURIComponent(btn.getAttribute('data-ann-toggle'))}/toggle`, { method: 'POST' });
        adminState.banner = { type: 'ok', text: res.message };
        await loadAnnouncements();
      } catch (err) {
        adminState.banner = { type: 'err', text: err?.message || 'Toggle failed.' };
        renderMain();
      }
    });
  });
  container.querySelectorAll('[data-ann-delete]').forEach(btn => {
    btn.addEventListener('click', () => openDeleteAnnouncementModal(btn.getAttribute('data-ann-delete'), btn.getAttribute('data-ann-title')));
  });
}

function renderSettingsSection() {
  const st = adminState.settings;
  const v = st.values || {};
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">PLATFORM CONTROLS</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Settings</h1>
        <p class="section-subtitle" style="margin:0;">Runtime toggles enforced on signup and review posting routes. Changes are recorded in the Audit Log.</p>
      </div>
      <button type="button" class="btn btn-secondary" id="ya-set-refresh">Refresh</button>
    </div>
    ${renderBanner()}
    ${st.loading ? `<div class="ya-skeleton" style="height:200px;"></div>` : ''}
    ${!st.loading && st.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(st.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-set-retry">Retry</button>
      </div>` : ''}
    ${!st.loading && !st.error ? `
      <form id="ya-settings-form" class="widget-card" style="padding:var(--space-lg); display:flex; flex-direction:column; gap:16px; max-width:640px;">
        <label style="display:flex; align-items:flex-start; gap:12px; cursor:pointer;">
          <input type="checkbox" id="ya-set-agent-signups" ${v.agent_signups_enabled !== false ? 'checked' : ''} style="margin-top:3px; width:18px; height:18px;">
          <div>
            <div style="font-weight:700;">Allow New Agent Signups</div>
            <div style="font-size:0.84rem; color:var(--color-text-muted);">When turned off, new Local Agent registrations are blocked with a 403 notice.</div>
          </div>
        </label>
        <label style="display:flex; align-items:flex-start; gap:12px; cursor:pointer;">
          <input type="checkbox" id="ya-set-review-posting" ${v.review_posting_enabled !== false ? 'checked' : ''} style="margin-top:3px; width:18px; height:18px;">
          <div>
            <div style="font-weight:700;">Allow Review Posting</div>
            <div style="font-size:0.84rem; color:var(--color-text-muted);">When turned off, users cannot submit new trip reviews until re-enabled.</div>
          </div>
        </label>
        <label style="display:flex; align-items:flex-start; gap:12px; cursor:pointer;">
          <input type="checkbox" id="ya-set-maint-banner" ${v.maintenance_banner_enabled === true ? 'checked' : ''} style="margin-top:3px; width:18px; height:18px;">
          <div>
            <div style="font-weight:700;">Maintenance Mode Notice</div>
            <div style="font-size:0.84rem; color:var(--color-text-muted);">Flag platform maintenance state in settings metadata.</div>
          </div>
        </label>
        <div style="display:flex; justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">Save Settings</button>
        </div>
      </form>` : ''}
  `;
}

async function loadSettings() {
  const st = adminState.settings;
  st.loading = true;
  st.error = '';
  renderMain();
  try {
    const data = await adminFetch('/api/admin/settings');
    st.values = { ...st.values, ...(data.settings || {}) };
  } catch (err) {
    st.error = err?.message || 'Unable to load settings.';
  } finally {
    st.loading = false;
    renderMain();
  }
}

function bindSettingsEvents(container) {
  container.querySelector('#ya-set-refresh')?.addEventListener('click', loadSettings);
  container.querySelector('#ya-set-retry')?.addEventListener('click', loadSettings);
  container.querySelector('#ya-settings-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const payload = {
      agent_signups_enabled: Boolean(container.querySelector('#ya-set-agent-signups')?.checked),
      review_posting_enabled: Boolean(container.querySelector('#ya-set-review-posting')?.checked),
      maintenance_banner_enabled: Boolean(container.querySelector('#ya-set-maint-banner')?.checked),
    };
    openModal({
      title: 'Confirm Platform Settings',
      bodyHtml: `
        <p style="margin:0 0 12px; font-size:0.9rem;">Apply these runtime platform settings?</p>
        <ul style="margin:0 0 14px; padding-left:18px; font-size:0.85rem;">
          <li>Agent Signups: <strong>${payload.agent_signups_enabled ? 'Enabled' : 'Disabled'}</strong></li>
          <li>Review Posting: <strong>${payload.review_posting_enabled ? 'Enabled' : 'Disabled'}</strong></li>
          <li>Maintenance Notice: <strong>${payload.maintenance_banner_enabled ? 'Enabled' : 'Disabled'}</strong></li>
        </ul>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-secondary" id="ya-set-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" id="ya-set-confirm">Confirm Save</button>
        </div>
      `,
      onMount: (bd) => {
        bd.querySelector('#ya-set-cancel')?.addEventListener('click', closeModal);
        bd.querySelector('#ya-set-confirm')?.addEventListener('click', async () => {
          try {
            const res = await adminFetch('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
            closeModal();
            adminState.banner = { type: 'ok', text: res.message };
            await loadSettings();
          } catch (err) {
            closeModal();
            adminState.banner = { type: 'err', text: err?.message || 'Save failed.' };
            renderMain();
          }
        });
      },
    });
  });
}

function renderAuditSection() {
  const au = adminState.audit;
  return `
    <div class="section-header-row" style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom: var(--space-md);">
      <div>
        <span class="section-badge-pill">IMMUTABLE TRAIL</span>
        <h1 class="section-main-heading" style="margin:6px 0 4px;">Audit Log</h1>
        <p class="section-subtitle" style="margin:0;">Every admin write action (who, what, target, when), filterable and paginated.</p>
      </div>
      <button type="button" class="btn btn-secondary" id="ya-audit-refresh">Refresh</button>
    </div>
    <form class="ya-toolbar" id="ya-audit-filter-form">
      <input type="search" class="ya-input" id="ya-audit-search" placeholder="Search actor, action, target, or details..." value="${esc(au.search)}" aria-label="Search audit log">
      <select class="ya-select" id="ya-audit-action" aria-label="Filter by action category">
        <option value="all"${au.action === 'all' ? ' selected' : ''}>All actions</option>
        <option value="admin.user"${au.action === 'admin.user' ? ' selected' : ''}>User actions</option>
        <option value="admin.agent"${au.action === 'admin.agent' ? ' selected' : ''}>Agent verification</option>
        <option value="admin.subscription"${au.action === 'admin.subscription' ? ' selected' : ''}>Subscriptions</option>
        <option value="admin.plan"${au.action === 'admin.plan' ? ' selected' : ''}>Plan edits</option>
        <option value="admin.moderation"${au.action === 'admin.moderation' ? ' selected' : ''}>Moderation</option>
        <option value="admin.announcement"${au.action === 'admin.announcement' ? ' selected' : ''}>Announcements</option>
        <option value="admin.settings"${au.action === 'admin.settings' ? ' selected' : ''}>Settings</option>
      </select>
      <button type="submit" class="btn btn-primary ya-btn-sm">Filter</button>
    </form>
    ${au.loading ? `<div class="ya-skeleton" style="height:220px;"></div>` : ''}
    ${!au.loading && au.error ? `
      <div class="widget-card" style="padding:var(--space-lg); text-align:center;">
        <p style="color:#b91c1c; font-weight:600; margin:0 0 12px;">${esc(au.error)}</p>
        <button type="button" class="btn btn-primary" id="ya-audit-retry">Retry</button>
      </div>` : ''}
    ${!au.loading && !au.error && au.items.length === 0 ? `
      <div class="widget-card" style="padding:var(--space-xl); text-align:center;">
        <p class="section-subtitle" style="margin:0;">No audit entries matched the current filter.</p>
      </div>` : ''}
    ${!au.loading && !au.error && au.items.length > 0 ? `
      <div class="ya-table-wrap">
        <table class="ya-table">
          <thead>
            <tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr>
          </thead>
          <tbody>
            ${au.items.map(e => `
              <tr>
                <td style="font-size:0.78rem; color:var(--color-text-muted); white-space:nowrap;">${esc(String(e.createdAt || '').replace('T', ' ').slice(0, 19))}</td>
                <td>
                  <div style="font-weight:700; font-size:0.84rem;">${esc(e.actorName)}</div>
                  <div style="font-size:0.75rem; color:var(--color-text-muted);">${esc(e.actorEmail || e.actorId || '')}</div>
                </td>
                <td><span class="ya-pill">${esc(e.action)}</span></td>
                <td style="font-family:monospace; font-size:0.78rem;">${esc(e.target || '—')}</td>
                <td style="font-size:0.78rem; color:var(--color-text-secondary); max-width:260px; word-break:break-word;">${esc(JSON.stringify(e.details || {}))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <div class="ya-pagination">
        <span>Page ${au.page} of ${au.totalPages} (${au.total} entries)</span>
        <div class="ya-actions-row">
          <button type="button" class="btn btn-secondary ya-btn-sm" id="ya-audit-prev" ${au.page <= 1 ? 'disabled' : ''}>Previous</button>
          <button type="button" class="btn btn-secondary ya-btn-sm" id="ya-audit-next" ${au.page >= au.totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>` : ''}
  `;
}

async function loadAuditLog() {
  const au = adminState.audit;
  au.loading = true;
  au.error = '';
  renderMain();
  try {
    const qs = new URLSearchParams({
      action: au.action,
      search: au.search,
      page: String(au.page),
      limit: '25',
    });
    const data = await adminFetch(`/api/admin/audit?${qs.toString()}`);
    au.items = data.entries || [];
    au.total = Number(data.total || 0);
    au.totalPages = Number(data.totalPages || 1);
    au.page = Number(data.page || 1);
  } catch (err) {
    au.error = err?.message || 'Unable to load audit log.';
  } finally {
    au.loading = false;
    renderMain();
  }
}

function bindAuditEvents(container) {
  container.querySelector('#ya-audit-refresh')?.addEventListener('click', loadAuditLog);
  container.querySelector('#ya-audit-retry')?.addEventListener('click', loadAuditLog);
  container.querySelector('#ya-audit-filter-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminState.audit.search = container.querySelector('#ya-audit-search')?.value.trim() || '';
    adminState.audit.action = container.querySelector('#ya-audit-action')?.value || 'all';
    adminState.audit.page = 1;
    loadAuditLog();
  });
  container.querySelector('#ya-audit-prev')?.addEventListener('click', () => {
    if (adminState.audit.page > 1) {
      adminState.audit.page -= 1;
      loadAuditLog();
    }
  });
  container.querySelector('#ya-audit-next')?.addEventListener('click', () => {
    if (adminState.audit.page < adminState.audit.totalPages) {
      adminState.audit.page += 1;
      loadAuditLog();
    }
  });
}

function loadActiveSection() {
  adminState.banner = null;
  if (adminState.activeSection === 'overview') return loadOverview();
  if (adminState.activeSection === 'users') return loadUsers();
  if (adminState.activeSection === 'agents') return loadAgentsQueue();
  if (adminState.activeSection === 'subscriptions') return loadSubscriptions();
  if (adminState.activeSection === 'moderation') return loadModeration();
  if (adminState.activeSection === 'bookings') return loadBookings();
  if (adminState.activeSection === 'announcements') return loadAnnouncements();
  if (adminState.activeSection === 'settings') return loadSettings();
  if (adminState.activeSection === 'audit') return loadAuditLog();
  renderMain();
}

async function loadOverview() {
  adminState.loading = true;
  adminState.error = '';
  renderMain();
  try {
    const res = await fetch('/api/admin/overview', { credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.message || `Server returned ${res.status}`);
    }
    adminState.overview = data;
  } catch (err) {
    adminState.error = err?.message || 'Unable to load overview.';
  } finally {
    adminState.loading = false;
    renderMain();
  }
}

function closeMobileSidebar() {
  document.getElementById('ya-sidebar')?.classList.remove('open');
  document.getElementById('ya-sidebar-backdrop')?.classList.remove('active');
  document.getElementById('ya-mobile-menu-btn')?.setAttribute('aria-expanded', 'false');
}

async function initAdmin() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.user) {
      showGuardScreen('Sign In Required', 'Please sign in as an administrator to access the Admin Portal.');
      return;
    }
    if (data.user.role !== 'admin') {
      showGuardScreen('403 — Admin Role Required', `Signed in as ${data.user.role}. Only admin accounts may access this portal.`);
      return;
    }
    adminState.user = data.user;
    document.getElementById('admin-guard-screen').hidden = true;
    document.getElementById('admin-shell').hidden = false;
    document.getElementById('ya-admin-name').textContent = data.user.name || 'Admin';
    document.getElementById('ya-admin-email').textContent = `${data.user.email} • ${data.user.role}`;

    const hashSec = (window.location.hash || '').replace('#', '').trim();
    if (SECTIONS.includes(hashSec)) adminState.activeSection = hashSec;

    await loadActiveSection();
  } catch (err) {
    showGuardScreen('Connection Error', err?.message || 'Could not verify admin session.');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('ya-guard-retry')?.addEventListener('click', initAdmin);

  document.querySelectorAll('[data-admin-section]').forEach(btn => {
    btn.addEventListener('click', () => {
      adminState.activeSection = btn.getAttribute('data-admin-section') || 'overview';
      try { history.replaceState(null, '', `#${adminState.activeSection}`); } catch {}
      closeMobileSidebar();
      loadActiveSection();
    });
  });

  document.getElementById('ya-mobile-menu-btn')?.addEventListener('click', () => {
    const sb = document.getElementById('ya-sidebar');
    const bd = document.getElementById('ya-sidebar-backdrop');
    const open = sb?.classList.toggle('open');
    bd?.classList.toggle('active', Boolean(open));
    document.getElementById('ya-mobile-menu-btn')?.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  document.getElementById('ya-sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);
  document.getElementById('ya-sidebar-close-btn')?.addEventListener('click', closeMobileSidebar);

  document.getElementById('ya-logout-btn')?.addEventListener('click', async () => {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
    }).catch(() => {});
    window.location.replace('/index.html');
  });

  initAdmin();
});
