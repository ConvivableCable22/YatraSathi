import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE_DIR = path.join(os.tmpdir(), 'yatrasathi-bookings-cdp-profile');
const ARTIFACT_DIR = process.env.ARTIFACT_DIR || 'C:\\Users\\arnav\\.gemini\\antigravity\\brain\\12f1f3da-40af-4220-bbb9-c811a5806535';
const PORT = 9235;

fs.mkdirSync(PROFILE_DIR, { recursive: true });
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitForDevTools(port) {
  for (let i = 0; i < 40; i += 1) {
    for (const host of ['127.0.0.1', '[::1]', 'localhost']) {
      try {
        const res = await fetch(`http://${host}:${port}/json/list`);
        if (res.ok) {
          const list = await res.json();
          const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
          if (page) return page.webSocketDebuggerUrl;
        }
      } catch {}
    }
    await sleep(200);
  }
  throw new Error('Timed out waiting for headless Chrome DevTools');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', reject);
      this.ws.addEventListener('message', evt => {
        const msg = JSON.parse(evt.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message));
          else res(msg.result);
        } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
          this.consoleErrors.push(msg.params.args.map(a => a.value || a.description).join(' '));
        } else if (msg.method === 'Runtime.exceptionThrown') {
          this.exceptions.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'Uncaught exception');
        } else if (msg.method === 'Fetch.requestPaused') {
          const { requestId, request } = msg.params;
          let bodyObj = { ok: true };
          if (request.url.includes('/api/auth/get-session')) {
            bodyObj = { session: { id: 'qa-sess' }, user: { id: 'qa-user', name: 'Aarav QA', email: 'qa@yatrasathi.test' } };
          } else if (request.url.includes('/api/workspace/bootstrap')) {
            bodyObj = { user: { id: 'qa-user', name: 'Aarav QA', email: 'qa@yatrasathi.test' }, trips: [], itineraryItems: [], bookingNotes: [], savedDestinations: [], unlockedBadges: [], recentActivity: [] };
          }
          this.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
            body: Buffer.from(JSON.stringify(bodyObj)).toString('base64'),
          }).catch(() => {});
        }
      });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }
  async screenshot(filename) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ARTIFACT_DIR, filename), Buffer.from(res.data, 'base64'));
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function run() {
  const chrome = spawn(CHROME_PATH, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp;
  try {
    const wsUrl = await waitForDevTools(PORT);
    cdp = new CDP(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Runtime.enable');
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*localhost:3000/api/*', requestStage: 'Request' }] });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    await cdp.send('Page.navigate', { url: 'http://localhost:3000/app.html' });
    await sleep(1200);
    await cdp.eval(`localStorage.clear()`);

    // 1. Open Bookings & verify one-way + Personal Reference Vault removed + mode switch
    await cdp.eval(`document.querySelector('.sidebar-nav-item[data-section="bookings"]').click()`);
    await sleep(700);
    const oneWay = await cdp.eval(`(() => ({
      cards: document.querySelectorAll('#bookings-flight-root .yb-flight-card').length,
      vaultRemoved: !document.getElementById('bookings-container') && !document.getElementById('booking-catalogue-shell'),
      modeButtons: [...document.querySelectorAll('[data-booking-mode]')].map(b => b.textContent.trim()),
      selfTabs: [...document.querySelectorAll('[data-self-tab]')].map(b => b.getAttribute('data-self-tab')),
      hash: window.location.hash,
    }))()`);
    console.log('1. Step 1 Shell & Cleanup:', JSON.stringify(oneWay));
    if (oneWay.cards === 0 || !oneWay.vaultRemoved || oneWay.modeButtons.length !== 2 || oneWay.selfTabs.length !== 8) {
      throw new Error('Step 1 shell or cleanup check failed');
    }

    // 1b. Verify Trains, Buses, Hotels, Cabs + Local Taxi Experts link + hash reload
    await cdp.eval(`document.querySelector('[data-self-tab="trains"]').click()`);
    await sleep(350);
    await cdp.eval(`document.querySelector('[data-book-train]').click()`);
    await sleep(200);
    await cdp.eval(`(() => {
      const n = document.getElementById('yt-pax-name'); n.value = 'Aarav Sharma'; n.dispatchEvent(new Event('input', { bubbles: true }));
      const id = document.getElementById('yt-pax-idnum'); id.value = '123456789012'; id.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('yt-pay-btn').click();
    })()`);
    await sleep(250);
    const trainBooked = await cdp.eval(`document.getElementById('yt-modal-host')?.textContent.includes('Train Ticket Confirmed')`);
    await cdp.eval(`document.getElementById('yt-modal-done').click()`);
    await sleep(150);

    await cdp.eval(`document.querySelector('[data-self-tab="buses"]').click()`);
    await sleep(350);
    await cdp.eval(`document.querySelector('[data-book-bus]').click()`);
    await sleep(200);
    await cdp.eval(`(() => {
      const seat = document.querySelector('[data-bus-seat]:not(:disabled)');
      if (seat) seat.click();
      const p = document.getElementById('yb-bus-pax'); p.value = 'Aarav Sharma'; p.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('yb-bus-pay').click();
    })()`);
    await sleep(250);
    const busBooked = await cdp.eval(`document.getElementById('yb-bus-modal-host')?.textContent.includes('Bus Ticket Confirmed')`);
    await cdp.eval(`document.getElementById('yb-bus-done').click()`);
    await sleep(150);

    await cdp.eval(`document.querySelector('[data-self-tab="hotels"]').click()`);
    await sleep(350);
    await cdp.eval(`document.querySelector('[data-book-hotel]').click()`);
    await sleep(200);
    await cdp.eval(`(() => {
      const g = document.getElementById('yh-guest-name'); g.value = 'Aarav Sharma'; g.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('yh-pay').click();
    })()`);
    await sleep(250);
    const hotelBooked = await cdp.eval(`document.getElementById('yh-modal-host')?.textContent.includes('Hotel Booking Confirmed')`);
    await cdp.eval(`document.getElementById('yh-done').click()`);
    await sleep(150);

    await cdp.eval(`document.querySelector('[data-self-tab="cabs"]').click()`);
    await sleep(350);
    await cdp.eval(`document.querySelector('[data-book-cab]').click()`);
    await sleep(200);
    await cdp.eval(`(() => {
      const p = document.getElementById('yc-pax-name'); p.value = 'Aarav Sharma'; p.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('yc-pay').click();
    })()`);
    await sleep(250);
    const cabBooked = await cdp.eval(`document.getElementById('yc-modal-host')?.textContent.includes('Cab Confirmed')`);
    await cdp.eval(`document.getElementById('yc-done').click()`);
    await sleep(150);

    await cdp.eval(`document.getElementById('yc-jump-taxi-expert').click()`);
    await sleep(450);
    const taxiJumpOk = await cdp.eval(`window.location.hash === '#bookings/experts/find' && document.querySelector('[data-ye-cat="Local Taxi Operators"]')?.classList.contains('active')`);
    console.log('1b. Verticals (Train/Bus/Hotel/Cab) & Taxi Jump:', JSON.stringify({ trainBooked, busBooked, hotelBooked, cabBooked, taxiJumpOk }));
    if (!trainBooked || !busBooked || !hotelBooked || !cabBooked || !taxiJumpOk) {
      throw new Error('Verticals booking or taxi expert jump check failed');
    }

    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1100);
    const expertsReloadOk = await cdp.eval(`window.location.hash === '#bookings/experts/find' && document.querySelectorAll('.ye-card').length >= 1`);
    console.log('1b2. Local Experts Reload:', JSON.stringify({ expertsReloadOk }));
    if (!expertsReloadOk) throw new Error('Local Experts reload check failed');

    await cdp.screenshot('experts-desktop.png');

    // 1c. Local Experts E2E: Filter Jaipur -> Request Quote -> Masked Chat -> Accept Quote -> My Trips -> Complete & Review -> Become Expert
    await cdp.eval(`(() => { const s = document.getElementById('ye-city-search'); s.value = 'Jaipur'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(200);
    const jaipurCount = await cdp.eval(`document.querySelectorAll('.ye-card').length`);
    await cdp.eval(`document.querySelector('[data-ye-quote]').click()`);
    await sleep(200);
    await cdp.eval(`document.getElementById('ye-req-submit').click()`);
    await sleep(900);
    const maskedOk = await cdp.eval(`document.querySelector('.ye-chat-box')?.textContent.includes('[Phone hidden until quote accepted]')`);
    await cdp.eval(`document.querySelector('[data-experts-tab="quotes"]').click()`);
    await sleep(350);
    await cdp.eval(`document.querySelector('[data-accept-quote]').click()`);
    await sleep(200);
    await cdp.eval(`document.getElementById('ye-dep-pay').click()`);
    await sleep(300);
    await cdp.eval(`document.querySelector('[data-experts-tab="requests"]').click()`);
    await sleep(300);
    await cdp.eval(`document.getElementById('ye-mark-completed').click()`);
    await sleep(200);
    await cdp.eval(`document.getElementById('ye-rev-submit').click()`);
    await sleep(250);
    await cdp.eval(`document.querySelector('[data-experts-tab="become"]').click()`);
    await sleep(300);
    await cdp.eval(`(() => {
      document.getElementById('ye-app-name').value = 'QA Goa Expert';
      document.getElementById('ye-app-id').value = 'GOA-123';
      document.getElementById('ye-app-bio').value = 'Panjim walks';
      document.getElementById('ye-submit-partner').click();
    })()`);
    await sleep(950);
    const partnerApproved = await cdp.eval(`document.querySelector('#bookings-flight-root')?.textContent.includes('Verified (Mocked Demo)')`);
    console.log('1c. Local Experts E2E:', JSON.stringify({ jaipurCount, maskedOk, partnerApproved }));
    if (jaipurCount < 1 || !maskedOk || !partnerApproved) throw new Error('Local Experts E2E failed');

    // Switch back to Book Yourself -> Flights
    await cdp.eval(`document.querySelector('[data-booking-mode="self"]').click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('[data-self-tab="flights"]').click()`);
    await sleep(250);

    await cdp.screenshot('bookings-desktop.png');

    // 2. Round-trip & Multi-city
    await cdp.eval(`document.querySelector('[data-trip-type="round-trip"]').click()`);
    await sleep(250);
    const rtReturnInput = await cdp.eval(`Boolean(document.getElementById('yb-return-date')) && document.querySelectorAll('.yb-leg-tab').length === 2`);
    await cdp.eval(`document.querySelector('[data-trip-type="multi-city"]').click()`);
    await sleep(250);
    const mcLegs = await cdp.eval(`document.querySelectorAll('.yb-leg-tab').length >= 2 && Boolean(document.getElementById('yb-add-leg'))`);
    console.log('2. Round-trip & Multi-city:', JSON.stringify({ rtReturnInput, mcLegs }));
    if (!rtReturnInput || !mcLegs) throw new Error('Round-trip or multi-city check failed');

    // Switch back to one-way
    await cdp.eval(`document.querySelector('[data-trip-type="one-way"]').click()`);
    await sleep(250);

    // 3. Search validation error (same origin/dest) & No-results state
    await cdp.eval(`(() => {
      const el = document.querySelector('.yb-ac-input[data-field="to"]');
      el.dispatchEvent(new Event('focus'));
      const item = document.querySelector('[data-ac-wrap="0-to"] [data-pick-code="DEL"]');
      if (item) item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    })()`);
    await sleep(150);
    await cdp.eval(`document.getElementById('yb-search-submit').click()`);
    await sleep(150);
    const searchErr = await cdp.eval(`document.querySelector('#bookings-flight-root .yb-error-banner')?.textContent || ''`);
    console.log('3a. Search validation error:', searchErr);
    if (!searchErr.includes('cannot be the same')) throw new Error('Search validation failed');

    // Reset To -> LHR (no direct GAU/LHR or narrow filter for empty state)
    await cdp.eval(`(() => {
      const el = document.querySelector('.yb-ac-input[data-field="to"]');
      el.dispatchEvent(new Event('focus'));
      const item = document.querySelector('[data-ac-wrap="0-to"] [data-pick-code="LHR"]');
      if (item) item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    })()`);
    await sleep(150);
    await cdp.eval(`document.getElementById('yb-search-submit').click()`);
    await sleep(350);
    // Apply 1+ stop filter on DEL -> LHR to trigger empty state
    await cdp.eval(`(() => { const r = document.querySelector('input[name="yb-stops"][value="1"]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(150);
    const emptyState = await cdp.eval(`Boolean(document.querySelector('#bookings-flight-root .yb-empty-state'))`);
    console.log('3b. Empty state triggered:', emptyState);
    if (!emptyState) throw new Error('Empty state check failed');
    await cdp.eval(`document.getElementById('yb-empty-reset').click()`);
    await sleep(150);

    // Back to DEL -> BOM
    await cdp.eval(`(() => {
      const el = document.querySelector('.yb-ac-input[data-field="to"]');
      el.dispatchEvent(new Event('focus'));
      const item = document.querySelector('[data-ac-wrap="0-to"] [data-pick-code="BOM"]');
      if (item) item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    })()`);
    await sleep(150);
    await cdp.eval(`document.getElementById('yb-search-submit').click()`);
    await sleep(350);

    // 4. Full booking + Pay validation error + Ticket
    await cdp.eval(`document.querySelector('#bookings-flight-root .yb-select-flight').click()`);
    await sleep(200);
    await cdp.eval(`document.getElementById('yb-modal-next').click()`);
    await sleep(150);
    await cdp.eval(`document.getElementById('yb-skip-seats').click()`);
    await sleep(150);
    await cdp.eval(`(() => {
      const n = document.querySelector('.yb-pax-input[data-key="fullName"]');
      const d = document.querySelector('.yb-pax-input[data-key="dob"]');
      const id = document.querySelector('.yb-pax-input[data-key="idNumber"]');
      n.value = 'Aarav Sharma'; n.dispatchEvent(new Event('input', { bubbles: true }));
      d.value = '1995-05-15'; d.dispatchEvent(new Event('input', { bubbles: true }));
      id.value = '123456789012'; id.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('yb-modal-next').click();
    })()`);
    await sleep(200);
    // Pay validation error (invalid UPI)
    await cdp.eval(`(() => {
      const vpa = document.getElementById('yb-upi-vpa');
      vpa.value = 'bad-upi'; vpa.dispatchEvent(new Event('input', { bubbles: true }));
      const t = document.getElementById('yb-terms-check'); t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true }));
      const p = document.getElementById('yb-privacy-check'); p.checked = true; p.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('yb-modal-pay').click();
    })()`);
    await sleep(150);
    const payErr = await cdp.eval(`document.querySelector('.yb-modal .yb-error-banner')?.textContent || ''`);
    console.log('4a. Pay validation error:', payErr);
    if (!payErr.includes('UPI')) throw new Error('Pay validation check failed');

    // Valid UPI -> Ticket
    await cdp.eval(`(() => {
      const vpa = document.getElementById('yb-upi-vpa');
      vpa.value = 'aarav@okicici'; vpa.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('yb-modal-pay').click();
    })()`);
    await sleep(250);
    const hasTicket = await cdp.eval(`Boolean(document.querySelector('.yb-boarding-pass'))`);
    if (!hasTicket) throw new Error('Boarding pass not rendered');
    await cdp.eval(`document.getElementById('yb-modal-done-close').click()`);
    await sleep(200);

    // 5. My Trips -> Cancel with refund confirmation dialog -> Wallet refund
    await cdp.eval(`document.querySelector('[data-self-tab="my-trips"]').click()`);
    await sleep(200);
    await cdp.eval(`document.querySelector('[data-trip-cancel]').click()`);
    await sleep(200);
    const refundDialogText = await cdp.eval(`document.querySelector('#yb-subdialog-host .yb-modal')?.textContent || ''`);
    if (!refundDialogText.includes('Refundable Amount')) throw new Error('Refund confirmation dialog missing');
    await cdp.eval(`document.getElementById('yb-subdialog-confirm').click()`);
    await sleep(250);
    const cancelledBadge = await cdp.eval(`document.querySelector('#bookings-flight-root')?.textContent.includes('Cancelled')`);
    console.log('5. Cancel & Refund confirmed:', cancelledBadge);
    if (!cancelledBadge) throw new Error('Booking cancellation failed');

    // 6. Price Alerts -> Create & verify Price Drop badge
    await cdp.eval(`document.querySelector('[data-self-tab="alerts"]').click()`);
    await sleep(200);
    await cdp.eval(`(() => {
      document.getElementById('yb-alert-target').value = '25000';
      document.getElementById('yb-create-alert-btn').click();
    })()`);
    await sleep(250);
    const alertFired = await cdp.eval(`document.querySelector('#bookings-flight-root')?.textContent.includes('Price Drop!')`);
    console.log('6. Price Alert fired:', alertFired);
    if (!alertFired) throw new Error('Price Alert did not fire');

    // 7. Wallet -> Top-up ₹1,000
    await cdp.eval(`document.querySelector('[data-self-tab="wallet"]').click()`);
    await sleep(200);
    await cdp.eval(`document.getElementById('yb-open-topup').click()`);
    await sleep(150);
    await cdp.eval(`document.getElementById('yb-subdialog-confirm').click()`);
    await sleep(250);
    const walletText = await cdp.eval(`document.querySelector('#bookings-flight-root')?.textContent || ''`);
    const topupOk = walletText.includes('Wallet Top-up');
    console.log('7. Wallet top-up recorded:', topupOk);
    if (!topupOk) throw new Error('Wallet top-up failed');

    // 8. Refresh on #bookings & check other sections
    await cdp.eval(`document.querySelector('[data-self-tab="flights"]').click()`);
    await sleep(200);
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1200);
    const reloadOk = await cdp.eval(`document.getElementById('section-bookings')?.classList.contains('active') && document.querySelectorAll('#bookings-flight-root .yb-flight-card').length > 0`);
    await cdp.eval(`document.querySelector('.sidebar-nav-item[data-section="explore-india"]').click()`);
    await sleep(200);
    const exploreOk = await cdp.eval(`document.getElementById('section-explore-india')?.classList.contains('active')`);
    console.log('8. Reload & Explore India:', JSON.stringify({ reloadOk, exploreOk }));
    if (!reloadOk || !exploreOk) throw new Error('Reload or other section check failed');

    // 9. Mobile 390px screenshot & overflow check
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.eval(`document.querySelector('.sidebar-nav-item[data-section="bookings"]').click()`);
    await sleep(500);
    const mobile = await cdp.eval(`({
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      filterBtn: getComputedStyle(document.getElementById('yb-open-filters')).display !== 'none',
    })`);
    await cdp.screenshot('bookings-mobile.png');
    console.log('9. Mobile 390px:', JSON.stringify(mobile));
    if (mobile.overflowX || !mobile.filterBtn) throw new Error('Mobile 390px check failed');

    console.log('Console errors:', JSON.stringify(cdp.consoleErrors));
    console.log('Uncaught exceptions:', JSON.stringify(cdp.exceptions));
    if (cdp.consoleErrors.length > 0 || cdp.exceptions.length > 0) throw new Error('Console/uncaught errors detected');

    console.log('FULL_E2E_PASSED');
  } finally {
    if (cdp) cdp.close();
    chrome.kill('SIGKILL');
  }
}

run().catch(err => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});
