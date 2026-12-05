/**
 * YatraSathi — Signed-in Trip Planning Application
 * Persistent 8-Section Workspace Routing & State Management
 * 
 * Sections:
 * 1. Explore India (explore-india)
 * 2. My Trips (my-trips)
 * 3. Itinerary Builder (itinerary-builder)
 * 4. Maps & Routes (maps-routes)
 * 5. Bookings (bookings)
 * 6. Expenses (expenses)
 * 7. Achievements (achievements)
 * 8. Profile & Settings (profile-settings)
 */

(function () {
  'use strict';

  // --- 1. Initial State ---
  const state = {
    activeSection: 'dashboard',
    activeTripId: null,
    isOffline: false,
    isAuthenticated: false,
    userId: null,
    uiMode: 'normal',
    userDisplayName: 'Traveler',
    dataSourceLabel: 'Cloudflare D1',
    savedDestinations: new Set(),
    unlockedBadges: new Set(),
    itineraryItems: [],
    bookingNotes: [],
    reviews: [],
    recentActivity: [],
    trips: []
  };

  function scopedStoragePrefix(prefix) {
    if (state.isAuthenticated && state.userId) {
      return `yatrasathi_u_${state.userId}_${prefix}`;
    }
    return `yatrasathi_${prefix}`;
  }

  function scopedStorageKey(suffix) {
    return scopedStoragePrefix(suffix);
  }

  function clearLegacyUnscopedStorage() {
    try {
      Object.keys(localStorage).forEach(key => {
        if (key.startsWith('yatrasathi_') && !key.startsWith('yatrasathi_u_')) {
          localStorage.removeItem(key);
        }
      });
    } catch {
      // Ignore storage errors
    }
  }

  function clearAllUserStorage() {
    try {
      Object.keys(localStorage).forEach(key => {
        if (key.startsWith('yatrasathi_') || key.startsWith('ys_') || key.startsWith('yatra_')) {
          localStorage.removeItem(key);
        }
      });
      Object.keys(sessionStorage).forEach(key => {
        if (key.startsWith('yatrasathi_') || key.startsWith('ys_') || key.startsWith('yatra_')) {
          sessionStorage.removeItem(key);
        }
      });
    } catch {
      // Ignore storage errors
    }
  }

  function formatDateDDMMYY(value) {
    if (value === null || value === undefined || value === '') return '';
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

  // Development-only API origin when UI runs on Live Server (port 5500); empty string in production & Wrangler
  function getApiBase() {
    const host = window.location.hostname;
    if ((host === '127.0.0.1' || host === 'localhost') && window.location.port === '5500') {
      return `http://${host}:8787`;
    }
    return '';
  }

  async function apiFetch(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' }, options.headers || {});
    const resp = await fetch(getApiBase() + path, Object.assign({ credentials: 'include', headers }, options));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.message || `Request failed (${resp.status})`);
      err.status = resp.status;
      err.code = data.code || '';
      err.retryAfterSeconds = Number(data.retryAfterSeconds) || 0;
      throw err;
    }
    return data;
  }

  const leafletMapInstances = new WeakMap();
  function escapeHtmlAttr(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  const DESTINATION_CENTERS = {
    rajasthan: [26.9258, 75.8237],
    kerala: [10.0977, 77.0531],
    goa: [15.4909, 73.8278],
    varanasi: [25.3176, 82.9739],
    ladakh: [34.1526, 77.5771]
  };

  function getActiveDestinationCenter() {
    const trip = state.trips.find(t => t.id === state.activeTripId) || state.trips[0];
    const theme = (trip && trip.theme) || 'rajasthan';
    return DESTINATION_CENTERS[theme] || DESTINATION_CENTERS.rajasthan;
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = deg => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatStraightLineKm(km) {
    if (!Number.isFinite(km)) return 'Distance unavailable';
    return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
  }

  function renderLeafletMap({ mapEl, fallbackEl, badgeEl, stops, focusedIndex, onMarkerSelect, totalsEl }) {
    if (!mapEl) return;
    const coordStops = (stops || []).filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng));
    const destCenter = getActiveDestinationCenter();

    if (typeof window.L === 'undefined') {
      if (fallbackEl) {
        fallbackEl.innerHTML = '<strong>Map Library Unavailable</strong><span>Leaflet could not be loaded (offline or blocked). Use the ordered stop list.</span><button type="button" class="btn btn-secondary btn-retry-map" style="margin-top: 6px; min-height: 36px; padding: 6px 14px; font-size: 0.8125rem;">Retry Map</button>';
        fallbackEl.style.display = 'flex';
        const retryBtn = fallbackEl.querySelector('.btn-retry-map');
        if (retryBtn) {
          retryBtn.addEventListener('click', () => renderLeafletMap({ mapEl, fallbackEl, badgeEl, stops, focusedIndex, onMarkerSelect, totalsEl }));
        }
      }
      if (badgeEl) badgeEl.textContent = 'Map Unavailable • Ordered Stop List';
      return;
    }

    // Defer Leaflet initialization until the section is visible with a nonzero box
    if (mapEl.offsetWidth === 0 || mapEl.offsetHeight === 0) {
      return;
    }

    if (fallbackEl) fallbackEl.style.display = 'none';

    const initialCenter = coordStops.length ? [coordStops[0].lat, coordStops[0].lng] : destCenter;
    let entry = leafletMapInstances.get(mapEl);
    if (!entry) {
      const map = window.L.map(mapEl, {
        center: initialCenter,
        zoom: 12,
        zoomControl: true,
        attributionControl: false,
        scrollWheelZoom: true,
        touchZoom: true,
        doubleClickZoom: true,
        boxZoom: true
      });
      const tileLayer = window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
        maxZoom: 19
      });
      let tileErrors = 0;
      tileLayer.on('tileload', () => {
        tileErrors = 0;
        if (fallbackEl) fallbackEl.style.display = 'none';
      });
      tileLayer.on('tileerror', () => {
        tileErrors++;
        if (tileErrors >= 3 && fallbackEl) {
          fallbackEl.innerHTML = '<strong>Map Tiles Failed to Load</strong><span>OpenStreetMap tiles could not be loaded (check your connection). Your ordered stops remain in the list.</span><button type="button" class="btn btn-secondary btn-retry-tiles" style="margin-top: 6px; min-height: 36px; padding: 6px 14px; font-size: 0.8125rem;">Retry Tiles</button>';
          fallbackEl.style.display = 'flex';
          const retryTilesBtn = fallbackEl.querySelector('.btn-retry-tiles');
          if (retryTilesBtn) {
            retryTilesBtn.addEventListener('click', () => {
              tileErrors = 0;
              fallbackEl.style.display = 'none';
              tileLayer.redraw();
            });
          }
        }
      });
      tileLayer.addTo(map);
      const layerGroup = window.L.layerGroup().addTo(map);
      entry = { map, layerGroup };
      leafletMapInstances.set(mapEl, entry);
    }

    entry.layerGroup.clearLayers();
    const allStops = Array.isArray(stops) ? stops : [];
    const latLngs = coordStops.map(s => [s.lat, s.lng]);
    let mappedSegments = 0;
    let unmappedSegments = 0;

    for (let i = 0; i < allStops.length - 1; i++) {
      const prev = allStops[i];
      const next = allStops[i + 1];
      const prevOk = prev && Number.isFinite(prev.lat) && Number.isFinite(prev.lng);
      const nextOk = next && Number.isFinite(next.lat) && Number.isFinite(next.lng);
      if (!prevOk || !nextOk) {
        unmappedSegments++;
        continue;
      }

      mappedSegments++;
      window.L.polyline(
        [
          [prev.lat, prev.lng],
          [next.lat, next.lng]
        ],
        {
          color: '#06706B',
          weight: 4,
          opacity: 0.9,
          dashArray: '8, 6'
        }
      ).addTo(entry.layerGroup);

      const distLabel = formatStraightLineKm(haversineKm(prev.lat, prev.lng, next.lat, next.lng));
      const midLat = (prev.lat + next.lat) / 2;
      const midLng = (prev.lng + next.lng) / 2;
      const distIcon = window.L.divIcon({
        className: 'leaflet-distance-pin',
        html: `<span class="leaflet-distance-pill" role="note" aria-label="${escapeHtmlAttr(distLabel)} straight-line distance from ${escapeHtmlAttr(prev.name)} to ${escapeHtmlAttr(next.name)} (illustrative, not road distance)" title="Straight-line distance (illustrative, not road distance)">${escapeHtmlAttr(distLabel)}</span>`,
        iconSize: null,
        iconAnchor: [0, 0]
      });
      window.L.marker([midLat, midLng], {
        icon: distIcon,
        interactive: false,
        keyboard: false,
        zIndexOffset: -50
      }).addTo(entry.layerGroup);
    }

    allStops.forEach((stop, idx) => {
      if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return;
      const stopLabel = String(stop.name || stop.title || 'Stop');
      const shortName = escapeHtmlAttr(stopLabel.split(' ').slice(0, 2).join(' '));
      const isFocused = idx === focusedIndex;
      const icon = window.L.divIcon({
        className: 'leaflet-numbered-pin',
        html: `<span class="leaflet-pin-pill${isFocused ? ' active' : ''}"><span class="leaflet-pin-num">${idx + 1}</span><span>${shortName}</span></span>`,
        iconSize: null,
        iconAnchor: [14, 14]
      });
      const marker = window.L.marker([stop.lat, stop.lng], { icon, zIndexOffset: isFocused ? 500 : 0 });
      marker.bindPopup(`<strong>${idx + 1}. ${escapeHtmlAttr(stopLabel)}</strong><br>${escapeHtmlAttr(stop.notes || stop.location || '')}`);
      marker.on('click', () => {
        if (typeof onMarkerSelect === 'function') onMarkerSelect(idx);
      });
      marker.addTo(entry.layerGroup);
    });

    if (latLngs.length > 1) {
      entry.map.fitBounds(window.L.latLngBounds(latLngs), { padding: [36, 36] });
    } else if (latLngs.length === 1) {
      entry.map.setView(latLngs[0], 13);
    } else {
      entry.map.setView(destCenter, 12);
    }

    setTimeout(() => entry.map.invalidateSize(), 120);

    if (badgeEl) {
      if (!coordStops.length) {
        badgeEl.textContent = allStops.length >= 2
          ? 'Distance unavailable • Stops lack verified coordinates'
          : 'OpenStreetMap • Destination center (stops lack coordinates)';
      } else if (unmappedSegments > 0 && mappedSegments > 0) {
        badgeEl.textContent = 'Straight-line distances (illustrative) • Distance unavailable for unverified stops';
      } else if (mappedSegments > 0) {
        badgeEl.textContent = 'Straight-line distances (illustrative) • Not road directions or travel times';
      } else {
        badgeEl.textContent = allStops.length >= 2
          ? 'Distance unavailable • Add verified coordinates to connect stops'
          : 'OpenStreetMap • Stop location';
      }
    }
    if (totalsEl) {
      totalsEl.textContent = coordStops.length
        ? `${coordStops.length} mapped stop${coordStops.length === 1 ? '' : 's'} • Straight-line preview`
        : `${(stops || []).length} stop(s) • Coordinates unavailable`;
    }
  }

  // --- 2. Toast Notice Controller ---
  const toastNotice = document.getElementById('toast-notice');
  const toastMessage = document.getElementById('toast-message');
  let toastTimer = null;

  function showToast(msg) {
    if (!toastNotice || !toastMessage) return;
    toastMessage.textContent = msg;
    toastNotice.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastNotice.classList.remove('show'), 3800);
  }

  // --- 3. Persistent 8-Section Navigation Routing ---
  const sidebarNavItems = document.querySelectorAll('.sidebar-nav-item');
  const mobileNavBtns = document.querySelectorAll('.mobile-nav-btn[data-section]');
  const appSections = document.querySelectorAll('.app-section');
  const appSidebar = document.getElementById('app-sidebar');
  const sidebarBackdrop = document.getElementById('sidebar-backdrop');
  const mobileSidebarToggle = document.getElementById('mobile-sidebar-toggle');
  const sidebarCloseBtn = document.getElementById('sidebar-close-btn');
  const btnBottomMenu = document.getElementById('btn-bottom-menu');

  function openMobileSidebar() {
    if (appSidebar) appSidebar.classList.add('open');
    if (sidebarBackdrop) sidebarBackdrop.classList.add('active');
    if (mobileSidebarToggle) mobileSidebarToggle.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
  }

  function closeMobileSidebar() {
    if (appSidebar) appSidebar.classList.remove('open');
    if (sidebarBackdrop) sidebarBackdrop.classList.remove('active');
    if (mobileSidebarToggle) mobileSidebarToggle.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  }

  const COMING_SOON_SECTIONS = new Set(['bookings', 'expenses', 'achievements']);

  function switchSection(sectionId) {
    if (sectionId === 'maps' || sectionId === 'maps-routes' || !document.getElementById(`section-${sectionId}`)) {
      sectionId = 'dashboard';
    }
    if (COMING_SOON_SECTIONS.has(sectionId)) {
      return;
    }
    // 1. Update Sidebar Nav Items
    sidebarNavItems.forEach(item => {
      const target = item.getAttribute('data-section');
      if (target === sectionId) {
        item.classList.add('active');
        item.setAttribute('aria-current', 'page');
      } else {
        item.classList.remove('active');
        item.removeAttribute('aria-current');
      }
    });

    // 2. Update Mobile Bottom Nav Buttons
    mobileNavBtns.forEach(btn => {
      const target = btn.getAttribute('data-section');
      if (target === sectionId) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    // 3. Update Active Section Container
    const targetSection = document.getElementById(`section-${sectionId}`);
    appSections.forEach(section => {
      if (section.id === `section-${sectionId}`) {
        section.classList.add('active');
      } else {
        section.classList.remove('active');
      }
    });

    state.activeSection = sectionId;
    try {
      const curHash = window.location.hash || '';
      if (sectionId === 'bookings') {
        if (!curHash.startsWith('#bookings')) {
          history.replaceState(null, '', '#bookings/self/flights');
        }
      } else if (curHash !== `#${sectionId}`) {
        history.replaceState(null, '', `#${sectionId}`);
      }
    } catch (_) {}
    if (sectionId === 'achievements' && typeof window.__yatraRenderAchievements === 'function') {
      window.__yatraRenderAchievements();
    } else if (sectionId === 'dashboard' && typeof window.__yatraRenderDashboard === 'function') {
      window.__yatraRenderDashboard();
      import(new URL('booking/booking.js', window.location.href).href).then(m => m.renderNextFlightCard && m.renderNextFlightCard()).catch(() => {});
    } else if (sectionId === 'bookings') {
      loadAndMountBookings();
    } else if (sectionId === 'expenses' && typeof window.__yatraRenderExpenses === 'function') {
      window.__yatraRenderExpenses();
    } else if (sectionId === 'my-trips' && typeof window.__yatraRenderMyTrips === 'function') {
      window.__yatraRenderMyTrips();
    } else if (sectionId === 'itinerary-builder' && typeof window.__yatraRenderItineraryMap === 'function') {
      requestAnimationFrame(() => window.__yatraRenderItineraryMap());
    } else if (sectionId === 'trip-reviews' && typeof window.__yatraRenderReviews === 'function') {
      window.__yatraRenderReviews();
    }

    // 4. Close mobile drawer if open
    closeMobileSidebar();

    // 5. Scroll to top of main workspace
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  }

  function initNavigation() {
    // Desktop & Drawer Sidebar clicks
    sidebarNavItems.forEach(item => {
      item.addEventListener('click', function (e) {
        const sectionId = item.getAttribute('data-section');
        if (item.disabled || item.getAttribute('aria-disabled') === 'true' || COMING_SOON_SECTIONS.has(sectionId)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (sectionId) switchSection(sectionId);
      });
    });

    // Mobile bottom navigation bar clicks
    mobileNavBtns.forEach(btn => {
      btn.addEventListener('click', function () {
        const sectionId = btn.getAttribute('data-section');
        if (sectionId) switchSection(sectionId);
      });
    });

    // Mobile hamburger toggle
    if (mobileSidebarToggle) {
      mobileSidebarToggle.addEventListener('click', function () {
        const isOpen = appSidebar && appSidebar.classList.contains('open');
        if (isOpen) {
          closeMobileSidebar();
        } else {
          openMobileSidebar();
        }
      });
    }

    // Sidebar Close button & Backdrop click
    if (sidebarCloseBtn) sidebarCloseBtn.addEventListener('click', closeMobileSidebar);
    if (sidebarBackdrop) sidebarBackdrop.addEventListener('click', closeMobileSidebar);

    // Bottom "Menu" button opens sidebar drawer
    if (btnBottomMenu) {
      btnBottomMenu.addEventListener('click', openMobileSidebar);
    }
  }

  function renderActiveTripItineraryList(tripId) {
    const activitiesContainer = document.getElementById('activities-container');
    if (!activitiesContainer) return;
    const activeItems = (state.itineraryItems || []).filter(it => it.tripId === tripId);
    activitiesContainer.innerHTML = activeItems.length
      ? activeItems.map(it => {
          const dayNum = String(it.dayKey || 'day-1').replace(/^day-/i, '');
          return `
          <article class="activity-card" data-item-id="${it.id}">
            <div class="activity-time-col">
              <span class="badge badge-teal" style="margin-bottom: 4px; font-size: 0.6875rem;">Day ${dayNum}</span>
              <span class="activity-time">${it.timeLabel}</span>
              <span class="activity-duration">${it.durationLabel}</span>
            </div>
            <div class="activity-body">
              <h4 class="activity-title">${it.title}</h4>
              <div class="activity-location"><span>${it.location || 'Local Area'}</span></div>
              ${it.notes ? `<p class="activity-notes">${it.notes}</p>` : ''}
            </div>
            <div class="activity-cost-col">
              <span class="cost-estimate-label">Estimated Cost</span>
              <span class="cost-estimate-val">₹${Math.round((it.estimatedCostPaise || 0) / 100).toLocaleString('en-IN')}</span>
              <button class="btn-delete-item" type="button" title="Delete activity" aria-label="Delete activity">×</button>
            </div>
          </article>
        `;
        }).join('')
      : '<div class="empty-state-card" style="padding: var(--space-lg);"><h3 class="empty-state-title">No itinerary items yet</h3><p class="empty-state-desc">Add an activity or choose a curated stop to build your day plan.</p></div>';
  }

  // --- 4. Active Trip Context Synchronization ---
  function syncActiveTripUI(tripId) {
    const trip = state.trips.find(t => t.id === tripId) || state.trips[0] || null;
    const sidebarTripName = document.getElementById('sidebar-active-trip-name');
    const sidebarTripMeta = document.getElementById('sidebar-active-trip-meta');
    const itineraryName = document.getElementById('itinerary-active-trip-name');
    const itineraryMeta = document.getElementById('itinerary-trip-meta');
    const progressList = document.getElementById('itinerary-progress-list');
    const mapsName = document.getElementById('maps-active-trip-name');

    const updateProgressSteps = (hasTrip, hasStops) => {
      if (!progressList) return;
      const tripStep = progressList.querySelector('[data-step="trip"]');
      const buildStep = progressList.querySelector('[data-step="build"]');
      const mapStep = progressList.querySelector('[data-step="map"]');
      if (tripStep) {
        tripStep.classList.toggle('is-done', hasTrip);
        tripStep.classList.toggle('is-active', !hasTrip);
      }
      if (buildStep) {
        buildStep.classList.toggle('is-done', hasTrip && hasStops);
        buildStep.classList.toggle('is-active', hasTrip && !hasStops);
      }
      if (mapStep) {
        mapStep.classList.toggle('is-active', hasTrip && hasStops);
        mapStep.classList.remove('is-done');
      }
    };

    if (!trip) {
      state.activeTripId = null;
      if (sidebarTripName) sidebarTripName.textContent = 'No active trip';
      if (sidebarTripMeta) sidebarTripMeta.textContent = 'Create a Jaipur trip to start';
      if (itineraryName) itineraryName.textContent = 'Jaipur Itinerary Builder';
      if (itineraryMeta) itineraryMeta.innerHTML = '<span id="itinerary-trip-subtitle">Select or create a trip in My Trips to save your itinerary.</span>';
      if (mapsName) mapsName.textContent = 'your active trip';
      updateProgressSteps(false, false);
      renderActiveTripItineraryList(null);
      return;
    }
    state.activeTripId = trip.id;

    // Sidebar Active Context Box
    if (sidebarTripName) sidebarTripName.textContent = trip.name;
    if (sidebarTripMeta) sidebarTripMeta.textContent = `${trip.destination} • ${formatDateDDMMYY(trip.startDate)} – ${formatDateDDMMYY(trip.endDate)}`;

    // Section 3: Itinerary Builder Header (show only available trip metadata)
    if (itineraryName) itineraryName.textContent = trip.name;
    if (itineraryMeta) {
      const pills = [];
      if (trip.startDate && trip.endDate) {
        pills.push(`<span class="itinerary-meta-pill">${formatDateDDMMYY(trip.startDate)} – ${formatDateDDMMYY(trip.endDate)}</span>`);
      } else if (trip.startDate) {
        pills.push(`<span class="itinerary-meta-pill">${formatDateDDMMYY(trip.startDate)}</span>`);
      }
      if (Number(trip.budget) > 0) {
        pills.push(`<span class="itinerary-meta-pill">₹${Number(trip.budget).toLocaleString('en-IN')} Budget</span>`);
      }
      if (Number(trip.travelers) > 0) {
        pills.push(`<span class="itinerary-meta-pill">${Number(trip.travelers)} Traveller${Number(trip.travelers) === 1 ? '' : 's'}</span>`);
      }
      itineraryMeta.innerHTML = pills.length
        ? pills.join('')
        : `<span id="itinerary-trip-subtitle">${trip.destination || 'Jaipur'}</span>`;
    }
    const tripStopsCount = (state.itineraryItems || []).filter(it => it.tripId === trip.id).length;
    updateProgressSteps(true, tripStopsCount > 0);
    if (mapsName) mapsName.textContent = trip.name;

    const itinNotesEl = document.getElementById('itinerary-personal-notes-card');
    if (itinNotesEl && window.YatraPersonalNotes) {
      if (state._itinNotesHandle && typeof state._itinNotesHandle.destroy === 'function') {
        state._itinNotesHandle.destroy();
      }
      state._itinNotesHandle = window.YatraPersonalNotes.mount(itinNotesEl, {
        tripId: trip.id,
        tripType: 'planner',
        onCountChanged: (tId, cnt) => {
          state.noteCountsByTripId = state.noteCountsByTripId || {};
          state.noteCountsByTripId[tId] = cnt;
          if (typeof window.__yatraRenderMyTrips === 'function') window.__yatraRenderMyTrips();
        }
      });
    }

    // Section 6: Expenses Financial KPI Grid
    const expBudget = document.getElementById('exp-total-budget');
    const expSpent = document.getElementById('exp-total-spent');
    const expRemaining = document.getElementById('exp-remaining');
    if (expBudget) expBudget.textContent = `₹${trip.budget.toLocaleString('en-IN')}`;
    if (expSpent) expSpent.textContent = `₹${trip.spent.toLocaleString('en-IN')}`;
    if (expRemaining) {
      const rem = Math.max(0, trip.budget - trip.spent);
      expRemaining.textContent = `₹${rem.toLocaleString('en-IN')}`;
    }

    renderActiveTripItineraryList(trip.id);

    const syncExportButtons = () => {
      const selExport = typeof window.__yatraGetSelectedItineraryExport === 'function'
        ? window.__yatraGetSelectedItineraryExport()
        : null;
      const hasSelectedStops = Boolean(selExport && Array.isArray(selExport.stops) && selExport.stops.length > 0);
      const hasSavedStops = ((state.itineraryItems || []).some(it => it.tripId === trip.id)) || (Array.isArray(trip.stops) && trip.stops.length > 0);
      const hasStops = hasSelectedStops || hasSavedStops;
      const dlBtn = document.getElementById('btn-itinerary-download');
      if (dlBtn) {
        dlBtn.disabled = !hasStops;
        dlBtn.title = hasStops ? 'Download selected itinerary as PDF' : 'Select or generate an itinerary first';
      }
      const shareBtn = document.getElementById('btn-itinerary-share');
      if (shareBtn) {
        shareBtn.disabled = !hasStops;
        shareBtn.title = hasStops ? 'Share selected itinerary PDF' : 'Select or generate an itinerary first';
      }
    };
    window.__yatraSyncExportButtons = syncExportButtons;
    syncExportButtons();

    if (typeof window.__yatraRefreshItineraryPlanner === 'function') {
      window.__yatraRefreshItineraryPlanner(trip);
    }
    if (typeof window.__yatraRefreshItineraryGate === 'function') {
      window.__yatraRefreshItineraryGate();
    }
  }

  function initTripCardClicks() {
    const tripCards = document.querySelectorAll('.trip-summary-card');
    tripCards.forEach(card => {
      card.addEventListener('click', function () {
        const tripId = card.getAttribute('data-trip-id');
        syncActiveTripUI(tripId);
        showToast(`Loaded "${card.querySelector('.trip-card-name')?.textContent || 'Trip'}" workspace.`);
        switchSection('itinerary-builder');
      });
    });
  }

  // --- 5. Modal Controllers (Accessibility & Trap) ---
  const modals = document.querySelectorAll('.modal-backdrop');
  let lastFocusedElement = null;

  function openModal(modalEl) {
    if (state.isOffline) {
      showToast('Offline Mode: Modifying or creating records requires internet connectivity.');
      return;
    }
    if (!modalEl) return;
    lastFocusedElement = document.activeElement;
    modalEl.classList.add('open');
    modalEl.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    const focusable = modalEl.querySelector('input:not([type="hidden"]), select, textarea, button');
    if (focusable) setTimeout(() => focusable.focus(), 60);
  }

  function closeAllModals(force = false) {
    const composerModal = document.getElementById('modal-post-composer');
    if (!force && composerModal && composerModal.classList.contains('open') && typeof window.__yatraBeforeCloseComposer === 'function') {
      if (window.__yatraBeforeCloseComposer() === false) return;
    }
    modals.forEach(m => {
      m.classList.remove('open');
      m.setAttribute('aria-hidden', 'true');
    });
    document.body.style.overflow = '';
    if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
      lastFocusedElement.focus();
    }
  }

  function initModals() {
    // Triggers for Create Trip
    const btnCreateTripMain = document.getElementById('btn-create-trip-main');
    const btnSidebarCreate = document.getElementById('btn-sidebar-create');
    const btnMobileNewTrip = document.getElementById('btn-mobile-new-trip');
    const btnEmptyCreateTrip = document.getElementById('btn-empty-create-trip');
    const modalCreateTrip = document.getElementById('modal-create-trip');

    [btnCreateTripMain, btnSidebarCreate, btnMobileNewTrip, btnEmptyCreateTrip].forEach(btn => {
      if (btn) btn.addEventListener('click', () => {
        const editIdEl = document.getElementById('trip-edit-id');
        const titleEl = document.getElementById('modal-trip-title');
        const submitEl = document.getElementById('btn-submit-trip-form');
        const formEl = document.getElementById('form-create-trip');
        if (formEl) formEl.reset();
        if (editIdEl) editIdEl.value = '';
        if (titleEl) titleEl.textContent = 'Create a New Trip';
        if (submitEl) submitEl.textContent = 'Create Trip Workspace';
        openModal(modalCreateTrip);
      });
    });

    // Triggers for Add Activity
    const actionAddItems = document.querySelectorAll('.btn-action-add-item');
    const modalAddItem = document.getElementById('modal-add-item');
    actionAddItems.forEach(btn => {
      btn.addEventListener('click', () => openModal(modalAddItem));
    });

    // Triggers for Add Booking
    const actionAddBookings = document.querySelectorAll('.btn-action-add-booking');
    const modalAddBooking = document.getElementById('modal-add-booking');
    actionAddBookings.forEach(btn => {
      btn.addEventListener('click', () => openModal(modalAddBooking));
    });

    // Triggers for Record Expense
    const actionAddExpenses = document.querySelectorAll('.btn-action-add-expense');
    const modalAddExpense = document.getElementById('modal-add-expense');
    actionAddExpenses.forEach(btn => {
      btn.addEventListener('click', () => {
        const dateInput = document.getElementById('expense-input-date');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        openModal(modalAddExpense);
      });
    });

    // Close buttons on all modals
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', closeAllModals);
    });

    // Click outside backdrop to close
    modals.forEach(modal => {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeAllModals();
      });
    });

    // Escape key & Tab focus-trap inside open workspace modals
    document.addEventListener('keydown', function (e) {
      const openModalEl = document.querySelector('.modal-backdrop.open');
      if (!openModalEl) return;
      if (e.key === 'Escape') {
        closeAllModals();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(
          openModalEl.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')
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
  }

  // --- 6. Live Interactive CRUD & Section Features ---
  function initInteractiveFeatures() {

    // --- FEATURE A: Explore India Search & Saved Destinations ---
    const searchInput = document.getElementById('discover-search-input');
    const destCards = document.querySelectorAll('#discover-cards-grid .destination-card');
    const tabDiscoverAll = document.getElementById('tab-discover-all');
    const tabDiscoverSaved = document.getElementById('tab-discover-saved');
    const discoverSavedEmpty = document.getElementById('discover-saved-empty');
    const savedDestCountEl = document.getElementById('saved-dest-count');
    const sidebarSavedBadge = document.getElementById('sidebar-saved-dest-badge');

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        const query = searchInput.value.toLowerCase().trim();
        destCards.forEach(card => {
          const text = card.textContent.toLowerCase();
          const matches = !query || text.includes(query);
          if (tabDiscoverSaved && tabDiscoverSaved.classList.contains('active')) {
            const destId = card.getAttribute('data-dest-id');
            card.style.display = matches && state.savedDestinations.has(destId) ? 'flex' : 'none';
          } else {
            card.style.display = matches ? 'flex' : 'none';
          }
        });
      });
    }

    if (tabDiscoverAll && tabDiscoverSaved) {
      tabDiscoverAll.addEventListener('click', function () {
        tabDiscoverAll.classList.add('active');
        tabDiscoverSaved.classList.remove('active');
        if (discoverSavedEmpty) discoverSavedEmpty.style.display = 'none';
        destCards.forEach(c => c.style.display = 'flex');
      });

      tabDiscoverSaved.addEventListener('click', function () {
        tabDiscoverSaved.classList.add('active');
        tabDiscoverAll.classList.remove('active');
        if (state.savedDestinations.size === 0) {
          if (discoverSavedEmpty) discoverSavedEmpty.style.display = 'block';
          destCards.forEach(c => c.style.display = 'none');
        } else {
          if (discoverSavedEmpty) discoverSavedEmpty.style.display = 'none';
          destCards.forEach(c => {
            const destId = c.getAttribute('data-dest-id');
            c.style.display = state.savedDestinations.has(destId) ? 'flex' : 'none';
          });
        }
      });
    }

    // Save Destination Toggle Buttons
    document.querySelectorAll('.btn-save-dest').forEach(btn => {
      btn.addEventListener('click', async function () {
        const destId = btn.getAttribute('data-dest-id') || btn.closest('.destination-card')?.getAttribute('data-dest-id');
        if (!destId) return;

        if (state.isAuthenticated) {
          if (state.isOffline) {
            showToast('Offline Mode: Updating saved destinations requires internet connectivity.');
            return;
          }
          try {
            const res = await apiFetch('/api/workspace/saved-destinations/toggle', {
              method: 'POST',
              body: JSON.stringify({ destinationId: destId })
            });
            state.savedDestinations = new Set(res.savedDestinations || []);
            btn.textContent = res.saved ? '✔ Saved' : 'Save Destination';
            showToast(res.saved ? 'Saved destination to your D1 profile!' : 'Removed destination from your bookmarks.');
          } catch (err) {
            showToast(err.message || 'Could not update saved destination.');
            return;
          }
        } else {
          const isSaved = state.savedDestinations.has(destId);
          if (isSaved) {
            state.savedDestinations.delete(destId);
            btn.textContent = 'Save Destination';
            showToast('Removed destination from your bookmarks.');
          } else {
            state.savedDestinations.add(destId);
            btn.textContent = '✔ Saved';
            showToast('Saved destination to your profile!');
          }
        }

        if (savedDestCountEl) savedDestCountEl.textContent = state.savedDestinations.size;
        if (sidebarSavedBadge) {
          sidebarSavedBadge.textContent = state.savedDestinations.size > 0
            ? `${state.savedDestinations.size} Saved`
            : '1 Curated';
        }
      });
    });

    // "Plan Trip Here" buttons from cards
    document.querySelectorAll('.btn-plan-from-dest').forEach(btn => {
      btn.addEventListener('click', function () {
        const dest = btn.getAttribute('data-dest') || 'Jaipur';
        const modalCreate = document.getElementById('modal-create-trip');
        openModal(modalCreate);
        const stateSel = document.getElementById('new-trip-state');
        if (stateSel) {
          stateSel.value = 'rajasthan';
          renderStateDestinationChips('rajasthan', ['jaipur']);
        }
        const nameInput = document.getElementById('new-trip-name');
        if (nameInput) nameInput.value = `${dest.split(' ')[0]} Trip`;
        const durInput = document.getElementById('new-trip-duration');
        if (durInput) durInput.focus();
      });
    });

    // --- FEATURE B: Flexible State / Multi-Destination / Duration Trip Form ---
    const FLEX_STATE_CATALOG = {
      rajasthan: {
        label: 'Rajasthan',
        destinations: {
          jaipur: { label: 'Jaipur', placesCount: 5 }
        }
      }
    };

    const tripStateSelect = document.getElementById('new-trip-state');
    const tripPlacesGroup = document.getElementById('new-trip-places-group');
    const tripPlacesHint = document.getElementById('new-trip-places-hint');
    const tripDestHidden = document.getElementById('new-trip-destination');
    const tripDurationInput = document.getElementById('new-trip-duration');
    const tripStartInput = document.getElementById('new-trip-start');
    const tripEndInput = document.getElementById('new-trip-end');

    function getSelectedPlaceIds() {
      if (!tripPlacesGroup) return [];
      const stateKey = tripStateSelect ? tripStateSelect.value : 'rajasthan';
      const validMap = (FLEX_STATE_CATALOG[stateKey] && FLEX_STATE_CATALOG[stateKey].destinations) || {};
      return Array.from(tripPlacesGroup.querySelectorAll('.explore-vibe-chip.active'))
        .map(btn => btn.getAttribute('data-place-id'))
        .filter(id => Boolean(validMap[id]));
    }

    function syncDestinationSummary() {
      const stateKey = tripStateSelect ? tripStateSelect.value : 'rajasthan';
      const stateDef = FLEX_STATE_CATALOG[stateKey];
      const selected = getSelectedPlaceIds();
      if (tripDestHidden && stateDef) {
        tripDestHidden.value = selected.map(id => stateDef.destinations[id].label).join(', ');
      }
      if (tripPlacesHint && stateDef) {
        if (!selected.length) {
          tripPlacesHint.textContent = `Select at least one destination in ${stateDef.label}.`;
        } else {
          const totalPlaces = selected.reduce((sum, id) => sum + (stateDef.destinations[id]?.placesCount || 0), 0);
          const days = Math.max(1, parseInt(tripDurationInput?.value || '3', 10) || 3);
          tripPlacesHint.textContent = totalPlaces < days
            ? `${selected.length} destination(s) selected (${totalPlaces} curated stops). Extra days will be marked as Open Exploration days so you can add custom stops.`
            : `${selected.length} destination(s) selected in ${stateDef.label} (${totalPlaces} curated reference stops available).`;
        }
      }
    }

    function renderStateDestinationChips(stateKey, preselectIds = null) {
      if (!tripPlacesGroup) return;
      const stateDef = FLEX_STATE_CATALOG[stateKey] || FLEX_STATE_CATALOG.rajasthan;
      const entries = Object.entries(stateDef.destinations);
      const selectedSet = new Set(Array.isArray(preselectIds) && preselectIds.length ? preselectIds : [entries[0][0]]);
      tripPlacesGroup.innerHTML = entries.map(([id, def]) => {
        const active = selectedSet.has(id);
        return `<button type="button" class="explore-vibe-chip${active ? ' active' : ''}" data-place-id="${id}" aria-pressed="${active ? 'true' : 'false'}">${def.label}</button>`;
      }).join('');
      tripPlacesGroup.querySelectorAll('.explore-vibe-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          const next = !btn.classList.contains('active');
          btn.classList.toggle('active', next);
          btn.setAttribute('aria-pressed', next ? 'true' : 'false');
          syncDestinationSummary();
        });
      });
      syncDestinationSummary();
    }

    if (tripStateSelect) {
      renderStateDestinationChips(tripStateSelect.value || 'rajasthan');
      tripStateSelect.addEventListener('change', () => {
        renderStateDestinationChips(tripStateSelect.value);
      });
    }

    function syncEndDateFromDuration() {
      if (!tripStartInput || !tripEndInput || !tripDurationInput || !tripStartInput.value) return;
      const days = Math.max(1, Math.min(30, parseInt(tripDurationInput.value, 10) || 3));
      const d = new Date(tripStartInput.value + 'T00:00:00');
      if (!Number.isNaN(d.getTime())) {
        d.setDate(d.getDate() + (days - 1));
        tripEndInput.value = d.toISOString().split('T')[0];
      }
    }
    if (tripStartInput) tripStartInput.addEventListener('change', syncEndDateFromDuration);
    if (tripDurationInput) tripDurationInput.addEventListener('input', () => { syncEndDateFromDuration(); syncDestinationSummary(); });

    const formCreateTrip = document.getElementById('form-create-trip');
    if (formCreateTrip) {
      formCreateTrip.addEventListener('submit', async function (e) {
        e.preventDefault();
        const editIdEl = document.getElementById('trip-edit-id');
        const editId = editIdEl ? editIdEl.value.trim() : '';
        const name = document.getElementById('new-trip-name').value.trim();
        const stateKey = tripStateSelect ? tripStateSelect.value : 'rajasthan';
        const selectedPlaces = getSelectedPlaceIds();
        const dest = (tripDestHidden && tripDestHidden.value.trim()) || '';
        const durationDays = Math.max(1, Math.min(30, parseInt(tripDurationInput?.value || '3', 10) || 3));
        const budget = parseInt(document.getElementById('new-trip-budget').value, 10) || 35000;
        const travelers = parseInt(document.getElementById('new-trip-travelers').value, 10) || 2;
        const start = (tripStartInput && tripStartInput.value) || '2027-02-10';
        const end = (tripEndInput && tripEndInput.value) || start;
        const generateItinerary = Boolean(document.getElementById('new-trip-generate-itinerary')?.checked);

        const errBox = document.getElementById('new-trip-error');
        const submitBtn = document.getElementById('btn-submit-trip-form');
        const setFormErr = (msg) => {
          if (errBox) {
            errBox.textContent = msg || '';
            errBox.hidden = !msg;
          }
          if (msg) showToast(msg);
        };
        setFormErr('');

        if (!name) {
          setFormErr('Please enter a trip name.');
          return;
        }
        if (!selectedPlaces.length) {
          setFormErr(`Select at least one destination in ${(FLEX_STATE_CATALOG[stateKey] || {}).label || 'the selected state'}.`);
          return;
        }

        if (editId) {
          const existing = state.trips.find(t => t.id === editId);
          if (existing) {
            if (state.isAuthenticated) {
              try {
                await apiFetch(`/api/workspace/trips/${encodeURIComponent(editId)}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ name, destination: dest, theme: stateKey, selectedPlaces, budgetPaise: budget * 100, travelers, startDate: start, endDate: end })
                });
              } catch (err) {
                showToast(err.message || 'Could not update trip in D1.');
                return;
              }
            }
            existing.name = name || existing.name;
            existing.destination = dest || existing.destination;
            existing.theme = stateKey;
            existing.selectedPlaces = selectedPlaces;
            existing.budget = budget;
            existing.travelers = travelers;
            existing.startDate = start;
            existing.endDate = end;
            if (editIdEl) editIdEl.value = '';
            closeAllModals();
            syncActiveTripUI(existing.id);
            if (typeof window.__yatraRenderMyTrips === 'function') window.__yatraRenderMyTrips();
            if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
            showToast(`Updated trip "${existing.name}".`);
            return;
          }
        }

        let newTripObj;
        let createdItems = [];
        if (state.isAuthenticated) {
          if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Creating Trip...'; }
          try {
            const res = await apiFetch('/api/workspace/trips', {
              method: 'POST',
              body: JSON.stringify({
                name,
                destination: dest,
                startDate: start,
                endDate: end,
                travelers,
                budgetPaise: budget * 100,
                theme: stateKey,
                selectedPlaces,
                durationDays,
                generateItinerary
              })
            });
            newTripObj = res.trip;
            createdItems = Array.isArray(res.itineraryItems) ? res.itineraryItems : [];
          } catch (err) {
            setFormErr(err.message || 'Could not create trip in D1.');
            return;
          } finally {
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create Trip Workspace'; }
          }
        } else {
          newTripObj = {
            id: `trip-${Date.now()}`,
            name: name,
            destination: dest,
            startDate: start,
            endDate: end,
            travelers: travelers,
            budget: budget,
            spent: 0,
            estimated: 0,
            theme: stateKey,
            selectedPlaces,
            role: 'Owner'
          };
        }
        const newId = newTripObj.id;

        state.trips.unshift(newTripObj);
        if (createdItems.length > 0) {
          state.itineraryItems.push(...createdItems);
        }

        // Append card to My Trips container
        const tripsContainer = document.getElementById('trips-container');
        if (tripsContainer) {
          const card = document.createElement('article');
          card.className = 'trip-summary-card';
          card.setAttribute('data-trip-id', newId);
          card.innerHTML = `
            <div class="trip-card-header">
              <div>
                <h3 class="trip-card-name">${name}</h3>
                <div class="trip-card-dest">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
                  <span>${dest} • ${start} to ${end}</span>
                </div>
              </div>
              <span class="trip-status-chip">Private</span>
            </div>
            <div class="trip-stats-grid">
              <div>
                <div class="stat-item-label">Budget</div>
                <div class="stat-item-val">₹${budget.toLocaleString('en-IN')}</div>
              </div>
              <div>
                <div class="stat-item-label">Actual Spent</div>
                <div class="stat-item-val" style="color: var(--color-brand-teal);">₹0</div>
              </div>
              <div>
                <div class="stat-item-label">Travelers</div>
                <div class="stat-item-val">${travelers} People</div>
              </div>
              <div>
                <div class="stat-item-label">Itinerary Items</div>
                <div class="stat-item-val">0 Plotted</div>
              </div>
            </div>
            <div class="trip-card-footer">
              <span style="font-size: 0.8125rem; color: var(--color-text-secondary); font-weight: 600;">Role: Owner</span>
              <button type="button" class="btn btn-secondary btn-open-plan" style="padding: 6px 14px; min-height: 40px; font-size: 0.8125rem;">Open Plan →</button>
            </div>
          `;
          tripsContainer.prepend(card);
          card.addEventListener('click', function () {
            syncActiveTripUI(newId);
            switchSection('itinerary-builder');
          });
        }

        // Update sidebar trips count
        const sidebarTripsCount = document.getElementById('sidebar-trips-count');
        if (sidebarTripsCount) sidebarTripsCount.textContent = state.trips.length;

        closeAllModals();
        syncActiveTripUI(newId);
        showToast(`Private trip "${name}" created! Opened Itinerary Builder.`);
        switchSection('itinerary-builder');
      });
    }

    // --- FEATURE C: Day Selector in Itinerary Builder ---
    const daySelectBtns = document.querySelectorAll('.day-select-btn');
    daySelectBtns.forEach(btn => {
      btn.addEventListener('click', function () {
        daySelectBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const day = btn.getAttribute('data-day');
        const heading = document.getElementById('current-day-heading');
        if (heading) {
          if (day === 'day-1') heading.textContent = 'Day 1: Arrival & Historic Core';
          else if (day === 'day-2') heading.textContent = 'Day 2: Amer Fort & Royal Bazaars';
          else heading.textContent = 'Day 3: Transfer to Jodhpur';
        }
      });
    });

    const btnAddDay = document.getElementById('btn-add-day');
    if (btnAddDay) {
      btnAddDay.addEventListener('click', function () {
        showToast('Day 4 added to your itinerary sequence!');
        btnAddDay.textContent = '+ Add Day 5';
      });
    }

    // --- FEATURE D: Add Activity Form & Delete Activities ---
    const formAddItem = document.getElementById('form-add-item');
    const activitiesContainer = document.getElementById('activities-container');

    if (formAddItem && activitiesContainer) {
      formAddItem.addEventListener('submit', async function (e) {
        e.preventDefault();
        const title = document.getElementById('item-input-title').value;
        const time = document.getElementById('item-input-time').value || '11:00 AM';
        const duration = document.getElementById('item-input-duration').value || '90';
        const address = document.getElementById('item-input-address').value || 'Local Area';
        const estCost = parseInt(document.getElementById('item-input-est-cost').value, 10) || 0;
        const notes = document.getElementById('item-input-notes').value;

        let itemId = `it-${Date.now()}`;
        if (state.isAuthenticated && state.activeTripId) {
          try {
            const activeDayBtn = document.querySelector('.day-select-btn.active');
            const dayKey = (activeDayBtn && activeDayBtn.getAttribute('data-day')) || 'day-1';
            const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(state.activeTripId)}/itinerary`, {
              method: 'POST',
              body: JSON.stringify({
                dayKey,
                timeLabel: time,
                durationLabel: `${duration} mins`,
                title,
                location: address,
                notes,
                estimatedCostPaise: estCost * 100
              })
            });
            if (res.item && res.item.id) itemId = res.item.id;
          } catch (err) {
            showToast(err.message || 'Could not save itinerary item to D1.');
            return;
          }
        }

        const card = document.createElement('article');
        card.className = 'activity-card';
        card.setAttribute('data-item-id', itemId);
        card.innerHTML = `
          <div class="activity-time-col">
            <span class="activity-time">${time}</span>
            <span class="activity-duration">${duration} mins</span>
          </div>
          <div class="activity-body">
            <h4 class="activity-title">${title}</h4>
            <div class="activity-location">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
              <span>${address}</span>
            </div>
            ${notes ? `<p class="activity-notes">${notes}</p>` : ''}
          </div>
          <div class="activity-cost-col">
            <span class="cost-estimate-label">Estimated Cost</span>
            <span class="cost-estimate-val">₹${estCost.toLocaleString('en-IN')}</span>
            <button class="btn-delete-item" type="button" title="Delete activity" aria-label="Delete activity">×</button>
          </div>
        `;
        activitiesContainer.appendChild(card);
        closeAllModals();
        showToast(`Added "${title}" with Est. ₹${estCost.toLocaleString('en-IN')}`);
      });

      activitiesContainer.addEventListener('click', async function (e) {
        const deleteBtn = e.target.closest('.btn-delete-item');
        if (deleteBtn) {
          if (state.isOffline) {
            showToast('Offline Mode: Deleting items requires network connectivity.');
            return;
          }
          const card = deleteBtn.closest('.activity-card');
          const itemId = card && card.getAttribute('data-item-id');
          if (state.isAuthenticated && state.activeTripId && itemId) {
            try {
              await apiFetch(`/api/workspace/trips/${encodeURIComponent(state.activeTripId)}/itinerary/${encodeURIComponent(itemId)}`, {
                method: 'DELETE'
              });
            } catch (err) {
              showToast(err.message || 'Could not delete item from D1.');
              return;
            }
          }
          if (card) {
            card.remove();
            showToast('Activity removed from itinerary.');
          }
        }
      });
    }

    // --- FEATURE F: Bookings Vault Add & Delete ---
    const formAddBooking = document.getElementById('form-add-booking');
    const bookingsContainer = document.getElementById('bookings-container');

    if (formAddBooking && bookingsContainer) {
      formAddBooking.addEventListener('submit', async function (e) {
        e.preventDefault();
        const cat = document.getElementById('booking-input-cat').value;
        const provider = document.getElementById('booking-input-provider').value;
        const pnr = document.getElementById('booking-input-pnr').value || 'REF-N/A';
        const amount = parseInt(document.getElementById('booking-input-amount').value, 10) || 0;
        const notes = document.getElementById('booking-input-notes').value;

        let noteId = `bnote-${Date.now()}`;
        if (state.isAuthenticated && state.activeTripId) {
          try {
            const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(state.activeTripId)}/booking-notes`, {
              method: 'POST',
              body: JSON.stringify({
                category: cat,
                provider,
                reference: pnr,
                notes,
                amountPaise: amount * 100,
                isSimulated: false
              })
            });
            if (res.bookingNote && res.bookingNote.id) noteId = res.bookingNote.id;
          } catch (err) {
            showToast(err.message || 'Could not save booking note to D1.');
            return;
          }
        }

        const card = document.createElement('article');
        card.className = 'booking-card';
        card.setAttribute('data-booking-note-id', noteId);
        card.innerHTML = `
          <div class="booking-card-top">
            <div class="booking-type-badge cat-${cat}">${cat}</div>
            <div class="booking-amount">₹${amount.toLocaleString('en-IN')}</div>
          </div>
          <h4 class="booking-provider">${provider}</h4>
          <div class="booking-pnr">
            <span>Reference / PNR:</span>
            <code>${pnr}</code>
          </div>
          ${notes ? `<p class="booking-notes">${notes}</p>` : ''}
          <div class="booking-card-actions">
            <span style="font-size: 0.75rem; color: var(--color-text-muted);">Added by ${state.userDisplayName || 'Owner'}</span>
            <button class="btn-delete-booking" type="button" title="Delete booking note" aria-label="Delete booking note">Delete</button>
          </div>
        `;
        bookingsContainer.prepend(card);
        closeAllModals();
        showToast(`Saved personal note for ${provider} in Bookings Vault.`);
      });

      bookingsContainer.addEventListener('click', async function (e) {
        const deleteBtn = e.target.closest('.btn-delete-booking');
        if (deleteBtn) {
          if (state.isOffline) {
            showToast('Offline Mode: Deleting records requires network connectivity.');
            return;
          }
          const card = deleteBtn.closest('.booking-card');
          const noteId = card && card.getAttribute('data-booking-note-id');
          if (state.isAuthenticated && state.activeTripId && noteId) {
            try {
              await apiFetch(`/api/workspace/trips/${encodeURIComponent(state.activeTripId)}/booking-notes/${encodeURIComponent(noteId)}`, {
                method: 'DELETE'
              });
            } catch (err) {
              showToast(err.message || 'Could not delete booking note from D1.');
              return;
            }
          }
          if (card) {
            card.remove();
            showToast('Personal booking note removed.');
          }
        }
      });
    }

    // --- FEATURE G: Paise-Safe Expenses (Handled by initExpensesLedger) ---

    // --- FEATURE H: Offline Caching & Cache Purging ---
    const btnSaveOffline = document.getElementById('btn-save-offline');
    const offlineSyncStatus = document.getElementById('offline-sync-status');
    const badgeOfflineReady = document.getElementById('badge-offline-ready');

    if (btnSaveOffline) {
      btnSaveOffline.addEventListener('click', function () {
        const trip = state.trips.find(t => t.id === state.activeTripId) || state.trips[0];
        const snapshot = {
          tripId: state.activeTripId,
          name: trip.name,
          destination: trip.destination,
          savedAt: new Date().toISOString(),
          cachedEssentials: {
            days: 3,
            bookings: 2,
            expenses: 5
          }
        };
        try {
          localStorage.setItem(scopedStorageKey(`offline_${state.activeTripId}`), JSON.stringify(snapshot));
          const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          if (offlineSyncStatus) {
            offlineSyncStatus.innerHTML = `<strong>Sync Status:</strong> Saved offline at ${time} • Cached read-only snapshot.`;
          }
          if (badgeOfflineReady) badgeOfflineReady.classList.add('unlocked');
          showToast('Trip essentials saved for offline access!');
        } catch (err) {
          showToast('Could not write offline snapshot to browser storage.');
        }
      });
    }

    const btnClearCache = document.getElementById('btn-clear-cache');
    if (btnClearCache) {
      btnClearCache.addEventListener('click', function () {
        let cleared = 0;
        const offlinePrefix = scopedStoragePrefix('offline_');
        Object.keys(localStorage).forEach(key => {
          if (key.startsWith(offlinePrefix)) {
            localStorage.removeItem(key);
            cleared++;
          }
        });
        if (offlineSyncStatus) {
          offlineSyncStatus.textContent = 'Sync Status: Online • Offline cache empty.';
        }
        showToast(cleared > 0 ? `Cleared ${cleared} cached trip snapshot(s).` : 'Offline cache is already clean.');
      });
    }

    // Sign out (clears offline and user-scoped cached data and redirects to index.html)
    const btnSignOut = document.getElementById('btn-sign-out');
    if (btnSignOut) {
      btnSignOut.addEventListener('click', async function () {
        if (confirm('Sign out of YatraSathi? Cached offline snapshots will be cleared for your privacy.')) {
          clearAllUserStorage();
          try {
            await fetch(getApiBase() + '/api/auth/logout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
              credentials: 'include',
              body: '{}'
            });
            await fetch(getApiBase() + '/api/auth/sign-out', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: '{}'
            });
          } catch (e) {
            console.warn(e);
          }
          window.location.href = 'index.html';
        }
      });
    }
  }

  // --- 8. Cloudflare Workers + Better Auth Session Bridge ---
  function hydrateAuthenticatedWorkspace(payload) {
    if (!payload || !payload.ok) return;
    state.dataSourceLabel = 'Cloudflare D1';

    if (payload.user) {
      state.userId = payload.user.id || null;
      clearLegacyUnscopedStorage();
      state.userDisplayName = payload.user.name || payload.user.email || state.userDisplayName;
      state.userEmail = payload.user.email || '';
      state.userEmailVerified = Boolean(payload.user.emailVerified);
      state.userGoogleLinked = Boolean(payload.user.googleLinked);
      state.userHasPassword = payload.user.hasPassword !== false;
      state.userRole = payload.user.role || 'user';
      const sidebarName = document.querySelector('.sidebar-user-name');
      if (sidebarName) sidebarName.textContent = state.userDisplayName;
      const profileEmail = document.getElementById('profile-email');
      if (profileEmail && payload.user.email) profileEmail.value = payload.user.email;
      const verifBox = document.getElementById('profile-verification-box');
      const verifStatusEl = document.getElementById('profile-verification-status');
      const btnLinkGoogle = document.getElementById('btn-link-google');
      if (verifBox) {
        verifBox.hidden = state.userEmailVerified;
      }
      if (verifStatusEl && !state.userEmailVerified) {
        verifStatusEl.textContent = 'Your email is not verified yet. Verify your email to enable Google account linking.';
      }
      if (btnLinkGoogle) {
        btnLinkGoogle.style.display = 'inline-flex';
        if (state.userGoogleLinked) {
          btnLinkGoogle.textContent = 'Google account linked ✓';
          btnLinkGoogle.disabled = true;
          btnLinkGoogle.setAttribute('aria-disabled', 'true');
          btnLinkGoogle.title = 'Your Google account is already linked';
        } else if (state.userEmailVerified) {
          btnLinkGoogle.textContent = 'Link Google Account';
          btnLinkGoogle.disabled = false;
          btnLinkGoogle.setAttribute('aria-disabled', 'false');
          btnLinkGoogle.title = 'Link matching Google account';
        } else {
          btnLinkGoogle.textContent = 'Link Google Account';
          btnLinkGoogle.disabled = true;
          btnLinkGoogle.setAttribute('aria-disabled', 'true');
          btnLinkGoogle.title = 'Verify your email first to link Google';
        }
      }
      if (typeof window.__yatraRestoreReviewDraft === 'function') {
        window.__yatraRestoreReviewDraft();
      }
    }

    if (payload.profile) {
      const nameInput = document.getElementById('profile-name');
      const phoneInput = document.getElementById('profile-phone');
      const pacingInput = document.getElementById('profile-pacing');
      const budgetPrefInput = document.getElementById('profile-budget-pref');
      if (nameInput && payload.profile.displayName) nameInput.value = payload.profile.displayName;
      if (phoneInput) phoneInput.value = payload.profile.phone || '';
      if (pacingInput && payload.profile.pacing) pacingInput.value = payload.profile.pacing;
      if (budgetPrefInput && payload.profile.budgetPref) budgetPrefInput.value = payload.profile.budgetPref;
      if (Array.isArray(payload.profile.interests)) {
        document.querySelectorAll('#profile-interests-group [data-interest]').forEach(btn => {
          const active = payload.profile.interests.includes(btn.getAttribute('data-interest'));
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }
    }

    state.savedDestinations = new Set(payload.savedDestinations || []);
    document.querySelectorAll('.btn-save-dest').forEach(btn => {
      const did = btn.getAttribute('data-dest-id') || btn.closest('.destination-card')?.getAttribute('data-dest-id');
      btn.textContent = state.savedDestinations.has(did) ? '✔ Saved' : 'Save Destination';
    });
    const savedDestCountEl = document.getElementById('saved-dest-count');
    if (savedDestCountEl) savedDestCountEl.textContent = state.savedDestinations.size;
    const sidebarSavedBadge = document.getElementById('sidebar-saved-dest-badge');
    if (sidebarSavedBadge) {
      sidebarSavedBadge.textContent = state.savedDestinations.size > 0
        ? `${state.savedDestinations.size} Saved`
        : '1 Curated';
    }

    state.trips = Array.isArray(payload.trips) ? payload.trips : [];
    state.noteCountsByTripId = payload.noteCountsByTripId && typeof payload.noteCountsByTripId === 'object' ? payload.noteCountsByTripId : {};
    state.activeTripId = state.trips[0] ? state.trips[0].id : null;
    state.itineraryItems = Array.isArray(payload.itineraryItems) ? payload.itineraryItems : [];
    state.bookingNotes = Array.isArray(payload.bookingNotes) ? payload.bookingNotes : [];
    state.reviews = Array.isArray(payload.reviews) ? payload.reviews : [];
    state.unlockedBadges = new Set(Array.isArray(payload.achievements) ? payload.achievements : []);
    state.recentActivity = Array.isArray(payload.recentActivity) ? payload.recentActivity : [];

    renderActiveTripItineraryList(state.activeTripId);

    const bookingsContainer = document.getElementById('bookings-container');
    if (bookingsContainer) {
      bookingsContainer.innerHTML = state.bookingNotes.length
        ? state.bookingNotes.map(b => `
          <article class="booking-card" data-booking-note-id="${b.id}">
            <div class="booking-card-top">
              <div class="booking-type-badge cat-${b.category}">${b.category}</div>
              <div class="booking-amount">₹${Math.round((b.amountPaise || 0) / 100).toLocaleString('en-IN')}</div>
            </div>
            <h4 class="booking-provider">${b.provider}</h4>
            <div class="booking-pnr"><span>Reference / PNR:</span><code>${b.reference || 'REF-N/A'}</code></div>
            ${b.notes ? `<p class="booking-notes">${b.notes}</p>` : ''}
            <div class="booking-card-actions">
              <span style="font-size: 0.75rem; color: var(--color-text-muted);">${b.isSimulated ? 'Simulated Demo Note' : 'Personal Note (D1)'}</span>
              <button class="btn-delete-booking" type="button" title="Delete booking note" aria-label="Delete booking note">Delete</button>
            </div>
          </article>
        `).join('')
        : '<div class="empty-state-card" style="padding: var(--space-lg);"><h3 class="empty-state-title">No booking notes saved</h3><p class="empty-state-desc">Add a personal booking reference note above.</p></div>';
    }

    if (typeof window.__yatraSetExpenses === 'function') {
      window.__yatraSetExpenses(Array.isArray(payload.expenses) ? payload.expenses : []);
    }
    if (state.activeTripId) syncActiveTripUI(state.activeTripId);
    if (typeof window.__yatraRenderMyTrips === 'function') window.__yatraRenderMyTrips();
    if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
    if (typeof window.__yatraRenderAchievements === 'function') window.__yatraRenderAchievements();
    if (typeof window.__yatraRenderReviews === 'function') window.__yatraRenderReviews();
  }

  function initWorkerSessionBridge() {
    fetch(getApiBase() + '/api/auth/get-session', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(async (data) => {
        if (!(data && data.user)) {
          const me = await fetch(getApiBase() + '/api/auth/me', { credentials: 'include' })
            .then(r => (r.ok ? r.json() : null))
            .catch(() => null);
          if (me && me.ok && me.user) data = { user: me.user };
        }
        return data;
      })
      .then(data => {
        if (data && data.user) {
          state.isAuthenticated = true;
          state.userDisplayName = data.user.name || data.user.email || state.userDisplayName;
          const sidebarName = document.querySelector('.sidebar-user-name');
          if (sidebarName) sidebarName.textContent = state.userDisplayName;
          const sidebarRole = document.querySelector('.sidebar-user-role');
          if (sidebarRole && data.user.email) sidebarRole.textContent = data.user.email;
          return apiFetch('/api/workspace/bootstrap')
            .then(hydrateAuthenticatedWorkspace)
            .catch((err) => {
              const errBanner = document.getElementById('simulated-error-banner');
              const errText = document.getElementById('error-banner-text');
              if (errText) {
                if (err && err.status === 401) {
                  errText.innerHTML = '<strong>Session Expired:</strong> Please sign in again to load your private D1 trips.';
                } else if (err && err.status === 403) {
                  errText.innerHTML = '<strong>Access Denied (403):</strong> You do not have permission for this trip.';
                } else if (err && err.status >= 500) {
                  errText.innerHTML = `<strong>Server / D1 Error (${err.status}):</strong> Could not query D1 workspace tables. Local data was preserved.`;
                } else {
                  errText.innerHTML = '<strong>Synchronization Failed:</strong> Network error while loading D1 workspace. Local data was preserved.';
                }
              }
              if (errBanner) errBanner.style.display = 'flex';
              showToast('Could not load saved D1 workspace data.');
            });
        } else {
          state.isAuthenticated = false;
          state.userId = null;
          state.trips = [];
          state.activeTripId = null;
          state.itineraryItems = [];
          state.bookingNotes = [];
          state.savedDestinations = new Set();
          state.unlockedBadges = new Set();
          state.recentActivity = [];
          window.location.replace('/index.html?auth=required');
        }
      })
      .catch(() => {
        state.isAuthenticated = false;
      });
  }

  // --- 9. Itinerary Planning Modes, Linked Map, Route Comparison & Customise ---
  function initItineraryRoutePlanner() {
    const optionsListEl = document.getElementById('itinerary-options-list');
    const customisePanelEl = document.getElementById('customise-builder-panel');
    const btnBack = document.getElementById('btn-itinerary-back');
    if (btnBack) {
      btnBack.addEventListener('click', function () {
        switchSection(state.trips.length ? 'my-trips' : 'dashboard');
      });
    }
    const modeButtons = document.querySelectorAll('.planning-mode-btn');
    const mapEl = document.getElementById('itinerary-leaflet-map');
    const mapFallbackEl = document.getElementById('itinerary-map-fallback');
    const mapBadgeEl = document.getElementById('itinerary-map-badge');
    const placeSelectEl = document.getElementById('customise-place-select');
    const customiseStopsEl = document.getElementById('customise-stops-list');
    const customiseTotalsEl = document.getElementById('customise-totals-pill');
    const btnAddCurated = document.getElementById('btn-customise-add-curated');
    const formCustomPlace = document.getElementById('form-customise-place');
    const btnSaveCustomise = document.getElementById('btn-save-customise-route');

    if (!optionsListEl) return;

    const DEST_CATALOG = {
      rajasthan: {
        places: [
          // Preserved 5 core Jaipur places
          { id: 'raj-jai-1', category: 'Forts and Heritage', name: 'Heritage Haveli Check-in (Bani Park)', visitTime: '09:30 AM – 10:15 AM', durationMins: 45, location: 'Bani Park, Jaipur', estCost: 0, notes: 'Base check-in & morning chai.', lat: 26.9260, lng: 75.7920, verified: true },
          { id: 'raj-jai-2', category: 'Forts and Heritage', name: 'City Palace & Jantar Mantar', visitTime: '10:45 AM – 01:15 PM', durationMins: 150, location: 'Old City, Jaipur', estCost: 1200, notes: 'Estimated entry reference; verify hours locally.', lat: 26.9258, lng: 75.8237, verified: true },
          { id: 'raj-jai-3', category: 'Forts and Heritage', name: 'Hawa Mahal & Bapu Bazaar', visitTime: '02:00 PM – 03:45 PM', durationMins: 105, location: 'Sireh Deori, Jaipur', estCost: 450, notes: 'Iconic facade & local craft lanes.', lat: 26.9239, lng: 75.8267, verified: true },
          { id: 'raj-jai-4', category: 'Forts and Heritage', name: 'Amer Fort & Panna Meena Stepwell', visitTime: '09:00 AM – 11:30 AM', durationMins: 150, location: 'Amer, Jaipur', estCost: 800, notes: 'Hilltop fort & historic stepwell.', lat: 26.9855, lng: 75.8513, verified: true },
          { id: 'raj-jai-5', category: 'Forts and Heritage', name: 'Nahargarh Fort Sunset', visitTime: '04:30 PM – 06:30 PM', durationMins: 120, location: 'Aravalli Hills, Jaipur', estCost: 350, notes: 'Panoramic twilight city views.', lat: 26.9373, lng: 75.8155, verified: true },
          // Expanded verified Jaipur places (OpenStreetMap Nominatim)
          { id: 'raj-jai-6', category: 'Forts and Heritage', name: 'Jaigarh Fort', visitTime: '10:00 AM', durationMins: 90, location: 'Amer, Jaipur', estCost: 0, notes: '', lat: 26.9837, lng: 75.8452, verified: true },
          { id: 'raj-jai-7', category: 'Forts and Heritage', name: 'Jal Mahal', visitTime: '05:00 PM', durationMins: 45, location: 'Amer Road, Jaipur', estCost: 0, notes: '', lat: 26.9535, lng: 75.8461, verified: true },
          { id: 'raj-jai-8', category: 'Forts and Heritage', name: 'Sargasuli Tower', visitTime: '11:00 AM', durationMins: 45, location: 'Tripolia Bazar, Jaipur', estCost: 0, notes: '', lat: 26.9244, lng: 75.8208, verified: true },
          { id: 'raj-jai-9', category: 'Forts and Heritage', name: 'Patrika Gate', visitTime: '08:30 AM', durationMins: 45, location: 'Jawahar Circle, Jaipur', estCost: 0, notes: '', lat: 26.8415, lng: 75.8014, verified: true },
          { id: 'raj-jai-10', category: 'Museums and Culture', name: 'Albert Hall Museum', visitTime: '10:30 AM', durationMins: 90, location: 'Adarsh Nagar, Jaipur', estCost: 0, notes: '', lat: 26.9117, lng: 75.8195, verified: true },
          { id: 'raj-jai-11', category: 'Museums and Culture', name: 'Jawahar Kala Kendra', visitTime: '03:00 PM', durationMins: 75, location: 'JLN Marg, Jaipur', estCost: 0, notes: '', lat: 26.8763, lng: 75.8091, verified: true },
          { id: 'raj-jai-12', category: 'Museums and Culture', name: 'Anokhi Museum of Hand Printing', visitTime: '11:30 AM', durationMins: 60, location: 'Amer, Jaipur', estCost: 0, notes: '', lat: 26.9925, lng: 75.8505, verified: true },
          { id: 'raj-jai-13', category: 'Museums and Culture', name: 'Jaipur Wax Museum', visitTime: '03:30 PM', durationMins: 60, location: 'Nahargarh Fort, Jaipur', estCost: 0, notes: '', lat: 26.9391, lng: 75.8163, verified: true },
          { id: 'raj-jai-14', category: 'Temples and Spiritual Places', name: 'Birla Mandir', visitTime: '06:00 PM', durationMins: 60, location: 'Tilak Nagar, Jaipur', estCost: 0, notes: '', lat: 26.8922, lng: 75.8155, verified: true },
          { id: 'raj-jai-15', category: 'Temples and Spiritual Places', name: 'Galtaji Temple (Monkey Temple)', visitTime: '08:30 AM', durationMins: 90, location: 'Galta Gate, Jaipur', estCost: 0, notes: '', lat: 26.9171, lng: 75.8582, verified: true },
          { id: 'raj-jai-16', category: 'Temples and Spiritual Places', name: 'Moti Dungri Ganesh Temple', visitTime: '09:00 AM', durationMins: 45, location: 'Moti Dungri, Jaipur', estCost: 0, notes: '', lat: 26.8932, lng: 75.8166, verified: true },
          { id: 'raj-jai-17', category: 'Gardens and Outdoor Attractions', name: 'Central Park Jaipur', visitTime: '07:00 AM', durationMins: 60, location: 'Prithviraj Road, Jaipur', estCost: 0, notes: '', lat: 26.9044, lng: 75.8099, verified: true },
          { id: 'raj-jai-18', category: 'Gardens and Outdoor Attractions', name: 'Sisodia Rani Garden', visitTime: '04:00 PM', durationMins: 60, location: 'Agra Road, Jaipur', estCost: 0, notes: '', lat: 26.8994, lng: 75.8595, verified: true },
          { id: 'raj-jai-19', category: 'Gardens and Outdoor Attractions', name: 'Jawahar Circle Garden', visitTime: '06:00 PM', durationMins: 60, location: 'Jawahar Circle, Jaipur', estCost: 0, notes: '', lat: 26.8398, lng: 75.8009, verified: true },
          { id: 'raj-jai-20', category: 'Gardens and Outdoor Attractions', name: 'Nahargarh Biological Park', visitTime: '09:30 AM', durationMins: 120, location: 'NH248, Kukas, Jaipur', estCost: 0, notes: '', lat: 27.0141, lng: 75.8746, verified: true },
          { id: 'raj-jai-21', category: 'Markets and Shopping', name: 'Johari Bazaar', visitTime: '04:30 PM', durationMins: 90, location: 'Old City, Jaipur', estCost: 0, notes: '', lat: 26.9159, lng: 75.8248, verified: true },
          { id: 'raj-jai-22', category: 'Markets and Shopping', name: 'Tripolia Bazaar', visitTime: '05:00 PM', durationMins: 60, location: 'Old City, Jaipur', estCost: 0, notes: '', lat: 26.9239, lng: 75.8227, verified: true },
          { id: 'raj-jai-23', category: 'Markets and Shopping', name: 'Chandpole Bazaar', visitTime: '05:00 PM', durationMins: 60, location: 'Chandpole, Jaipur', estCost: 0, notes: '', lat: 26.9267, lng: 75.8091, verified: true },
          { id: 'raj-jai-24', category: 'Markets and Shopping', name: 'MI Road', visitTime: '06:00 PM', durationMins: 75, location: 'Mirza Ismail Road, Jaipur', estCost: 0, notes: '', lat: 26.9166, lng: 75.8070, verified: true },
          { id: 'raj-jai-25', category: 'Markets and Shopping', name: 'Nehru Bazaar', visitTime: '04:30 PM', durationMins: 60, location: 'Old City, Jaipur', estCost: 0, notes: '', lat: 26.9173, lng: 75.8188, verified: true },
          { id: 'raj-jai-26', category: 'Food and Cultural Experiences', name: 'Chokhi Dhani', visitTime: '06:30 PM', durationMins: 180, location: 'Tonk Road, Prahladpura (Outside Central Jaipur)', estCost: 0, notes: 'Located outside central Jaipur on Tonk Road.', lat: 26.7676, lng: 75.8361, verified: true, outsideCentralJaipur: true },
          { id: 'raj-jai-27', category: 'Food and Cultural Experiences', name: 'Masala Chowk', visitTime: '07:00 PM', durationMins: 75, location: 'Ram Niwas Garden, Jaipur', estCost: 0, notes: '', lat: 26.9103, lng: 75.8206, verified: true },
          { id: 'raj-jai-28', category: 'Food and Cultural Experiences', name: 'Raj Mandir Cinema', visitTime: '06:30 PM', durationMins: 150, location: 'Panch Batti, C Scheme, Jaipur', estCost: 0, notes: '', lat: 26.9154, lng: 75.8101, verified: true },
          // Verified via Wikipedia, Monument Register & Geographic Registry (7 additional places)
          { id: 'raj-jai-29', category: 'Forts and Heritage', name: 'Gaitore Royal Cenotaphs', visitTime: '10:00 AM', durationMins: 60, location: 'Brahmpuri, Jaipur', estCost: 0, notes: 'Royal marble cenotaphs of Jaipur rulers at the foothills of Nahargarh.', lat: 26.9430, lng: 75.8246, verified: true, source: 'Atlas Obscura / Monument Register' },
          { id: 'raj-jai-31', category: 'Temples and Spiritual Places', name: 'Govind Dev Ji Temple', visitTime: '08:00 AM', durationMins: 45, location: 'City Palace Complex, Jaipur', estCost: 0, notes: 'Historic 18th-century Krishna temple inside the City Palace complex.', lat: 26.9288, lng: 75.8240, verified: true, source: 'Wikipedia' },
          { id: 'raj-jai-32', category: 'Temples and Spiritual Places', name: 'Garh Ganesh Temple', visitTime: '08:30 AM', durationMins: 60, location: 'Aravalli Hills, Jaipur', estCost: 0, notes: 'Hilltop Ganesha temple overlooking Jaipur.', lat: 26.9450, lng: 75.8281, verified: true, source: 'Wikipedia' },
          { id: 'raj-jai-33', category: 'Temples and Spiritual Places', name: 'Jagat Shiromani Temple', visitTime: '10:30 AM', durationMins: 45, location: 'Amer, Jaipur', estCost: 0, notes: 'Carved heritage temple near Amer Fort.', lat: 26.9889, lng: 75.8512, verified: true, source: 'Geographic Registry' },
          { id: 'raj-jai-34', category: 'Temples and Spiritual Places', name: 'Sanghiji Jain Temple', visitTime: '10:00 AM', durationMins: 45, location: 'Sanganer (Outside Central Jaipur)', estCost: 0, notes: 'Ancient red sandstone Jain temple in Sanganer.', lat: 26.8150, lng: 75.7861, verified: true, outsideCentralJaipur: true, source: 'Wikipedia' },
          { id: 'raj-jai-35', category: 'Gardens and Outdoor Attractions', name: 'Ram Niwas Garden', visitTime: '05:00 PM', durationMins: 60, location: 'Adarsh Nagar, Jaipur', estCost: 0, notes: 'Historic 19th-century public garden built in 1868.', lat: 26.9153, lng: 75.8187, verified: true, source: 'Wikipedia' },
          { id: 'raj-jai-36', category: 'Gardens and Outdoor Attractions', name: 'Kanak Vrindavan Garden', visitTime: '04:30 PM', durationMins: 45, location: 'Amer Road, Jaipur', estCost: 0, notes: 'Valley garden at the foot of Nahargarh hill on the way to Amer Fort.', lat: 26.9636, lng: 75.8474, verified: true, source: 'Wikipedia' },
          // Unverified specific places (omitted from map)
          { id: 'raj-jai-30', category: 'Museums and Culture', name: 'Museum of Legacies', visitTime: '11:00 AM', durationMins: 60, location: 'Kishanpole Bazar, Jaipur', estCost: 0, notes: 'Coordinates unverified — omitted from map.', lat: null, lng: null, verified: false },
          // Browseable experience categories (not single map stops)
          { id: 'raj-jai-cat-1', category: 'Food and Cultural Experiences', name: 'Local cafés and rooftop restaurants', visitTime: 'Flexible', durationMins: 60, location: 'Jaipur, Rajasthan', estCost: 0, notes: 'Browseable experience category — select a specific venue to map.', lat: null, lng: null, verified: false, isCategoryOnly: true },
          { id: 'raj-jai-cat-2', category: 'Food and Cultural Experiences', name: 'Rajasthani cooking workshops', visitTime: 'Flexible', durationMins: 120, location: 'Jaipur, Rajasthan', estCost: 0, notes: 'Browseable experience category — select a specific venue to map.', lat: null, lng: null, verified: false, isCategoryOnly: true }
        ]
      }
    };

    const plannerState = {
      mode: 'option1',
      themeKey: 'rajasthan',
      selectedPlaceIds: new Set(),
      selectedInterests: new Set(['heritage']),
      aiOptions: { option1: null, option2: null },
      aiLoading: false,
      aiError: null,
      aiLoadedTripKey: null,
      aiAttemptedTripKey: null,
      aiCooldownUntil: 0,
      aiCooldownTimer: null,
      activeAbortController: null,
      aiCancelled: false,
      generatedFingerprint: null,
      prefs: {
        pacing: 'relaxed',
        budgetPref: 'balanced',
        interests: ['heritage', 'food'],
      },
      selectedStopIndex: 0,
      customStops: []
    };

    function getTripInputFingerprint(trip) {
      if (!trip) return '';
      return [
        trip.id,
        trip.destination || '',
        trip.startDate || '',
        trip.endDate || '',
        trip.travelers || 1,
        trip.budget || 0,
        plannerState.prefs.pacing,
        plannerState.prefs.budgetPref,
        (plannerState.prefs.interests || []).slice().sort().join(','),
      ].join('|');
    }

    function getThemeCatalog() {
      return DEST_CATALOG.rajasthan;
    }

    function getPlaceById(placeId) {
      return getThemeCatalog().places.find(p => p.id === placeId) || null;
    }

    function optionItemsToStops(items) {
      return (items || [])
        .filter(it => Number.isFinite(it.lat) && Number.isFinite(it.lng))
        .map(it => ({
          id: it.placeId || it.id,
          placeId: it.placeId || null,
          dayKey: it.dayKey || 'day-1',
          name: it.title,
          visitTime: `Day ${String(it.dayKey || 'day-1').replace(/^day-/i, '')} • ${it.timeLabel}`,
          timeLabel: it.timeLabel,
          durationLabel: it.durationLabel,
          durationMins: 90,
          location: it.location || 'Jaipur, Rajasthan',
          estCost: Math.round((it.estimatedCostPaise || 0) / 100),
          estimatedCostPaise: it.estimatedCostPaise || 0,
          notes: it.notes || '',
          lat: it.lat,
          lng: it.lng
        }));
    }

    function computeRouteMetrics(stopList, speedKmh, detourFactor) {
      let km = 0;
      let count = 0;
      const coords = [];
      for (const st of stopList || []) {
        let lat = Number(st.lat);
        let lng = Number(st.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          const cat = (typeof JAIPUR_PLACE_CATALOG !== 'undefined' ? JAIPUR_PLACE_CATALOG : []).find(
            p => p.placeId === st.placeId || (st.title && p.title && st.title.toLowerCase().includes(p.title.toLowerCase().split(' ')[0]))
          );
          if (cat && Number.isFinite(cat.lat) && Number.isFinite(cat.lng)) {
            lat = cat.lat;
            lng = cat.lng;
          }
        }
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          coords.push({ lat, lng, stop: st });
        }
      }
      count = coords.length;
      for (let i = 1; i < coords.length; i++) {
        km += haversineKm(coords[i - 1].lat, coords[i - 1].lng, coords[i].lat, coords[i].lng);
      }
      const totalKm = Math.max(2, Math.round(km * detourFactor));
      const totalMin = Math.max(8, Math.round((totalKm / speedKmh) * 60));
      return { totalKm, totalMin, coordCount: count };
    }

    function computeNearestNeighborStops(stops) {
      const list = Array.isArray(stops) ? stops.slice() : [];
      const withCoords = list.filter(s => Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)));
      const withoutCoords = list.filter(s => !Number.isFinite(Number(s.lat)) || !Number.isFinite(Number(s.lng)));
      if (withCoords.length <= 2) return list;

      const remaining = withCoords.slice(1);
      const ordered = [withCoords[0]];
      while (remaining.length > 0) {
        const last = ordered[ordered.length - 1];
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const d = haversineKm(Number(last.lat), Number(last.lng), Number(remaining[i].lat), Number(remaining[i].lng));
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        ordered.push(remaining.splice(bestIdx, 1)[0]);
      }

      // Guarantee a distinct route pattern if nearest-neighbor matched the original order
      const sameOrder = ordered.every((s, idx) => (s.placeId || s.id || s.name || s.title) === (withCoords[idx].placeId || withCoords[idx].id || withCoords[idx].name || withCoords[idx].title));
      if (sameOrder && ordered.length >= 3) {
        const tmp = ordered[1];
        ordered[1] = ordered[2];
        ordered[2] = tmp;
      }
      return [...ordered, ...withoutCoords];
    }

    function getActiveStopsForMap() {
      let baseStops = [];
      if (plannerState.mode === 'customise') {
        baseStops = plannerState.customStops;
      } else {
        const aiOpt = plannerState.aiOptions[plannerState.mode];
        if (aiOpt && Array.isArray(aiOpt.items)) {
          baseStops = optionItemsToStops(aiOpt.items);
        }
      }
      const activeTrip = state.trips.find(t => t.id === state.activeTripId) || null;
      if (activeTrip && activeTrip.selectedRouteId === 'direct' && baseStops.length >= 3) {
        return computeNearestNeighborStops(baseStops);
      }
      return baseStops;
    }

    window.__yatraGetSelectedItineraryExport = () => {
      const stops = getActiveStopsForMap();
      let optionTitle = 'Saved Itinerary';
      if (plannerState.mode === 'customise') {
        optionTitle = 'Customize Your Own';
      } else {
        const aiOpt = plannerState.aiOptions[plannerState.mode];
        optionTitle = (aiOpt && aiOpt.title)
          ? aiOpt.title
          : (plannerState.mode === 'option1' ? 'Option 1 / Route A' : 'Option 2 / Route B');
      }
      return { mode: plannerState.mode, optionTitle, stops };
    };

    function renderMap() {
      const stops = getActiveStopsForMap();
      if (typeof window.__yatraSyncExportButtons === 'function') {
        window.__yatraSyncExportButtons();
      }

      if (stops.length && plannerState.selectedStopIndex >= stops.length) {
        plannerState.selectedStopIndex = 0;
      }

      renderLeafletMap({
        mapEl,
        fallbackEl: mapFallbackEl,
        badgeEl: mapBadgeEl,
        stops,
        focusedIndex: plannerState.selectedStopIndex,
        onMarkerSelect: (idx) => {
          plannerState.selectedStopIndex = idx;
          renderMap();
        }
      });
    }

    async function saveStopsToActiveTrip(items, routeLabel) {
      if (state.isOffline) {
        showToast('Offline Mode: Saving itinerary changes requires internet connectivity.');
        return;
      }
      if (!state.activeTripId) {
        showToast('Create or select a Jaipur trip first.');
        return;
      }
      const payloadItems = (items || []).map((it, idx) => ({
        placeId: it.placeId || it.id || null,
        dayKey: it.dayKey || 'day-1',
        timeLabel: it.timeLabel || (it.visitTime || '10:00 AM').split('–')[0].trim(),
        durationLabel: it.durationLabel || `${it.durationMins || 90} mins`,
        title: it.title || it.name,
        location: it.location || 'Jaipur, Rajasthan',
        notes: it.notes || '',
        estimatedCostPaise: it.estimatedCostPaise !== undefined ? it.estimatedCostPaise : ((Number(it.estCost) || 0) * 100),
        sortOrder: idx
      }));

      if (state.isAuthenticated) {
        try {
          const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(state.activeTripId)}/itinerary`, {
            method: 'PUT',
            body: JSON.stringify({ items: payloadItems })
          });
          state.itineraryItems = (state.itineraryItems || [])
            .filter(it => it.tripId !== state.activeTripId)
            .concat(Array.isArray(res.itineraryItems) ? res.itineraryItems : []);
        } catch (err) {
          showToast(err.message || 'Could not save itinerary to D1.');
          return;
        }
      } else {
        state.itineraryItems = (state.itineraryItems || [])
          .filter(it => it.tripId !== state.activeTripId)
          .concat(payloadItems.map((p, idx) => Object.assign({}, p, { id: `it-local-${idx}`, tripId: state.activeTripId })));
      }

      renderActiveTripItineraryList(state.activeTripId);
      renderMap();
      if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
      if (typeof window.__yatraRenderMyTrips === 'function') window.__yatraRenderMyTrips();
      showToast(`Saved "${routeLabel}" (${payloadItems.length} stop(s)) to your Jaipur trip!`);
    }

    function getAiCacheKey(tripKey) {
      const uid = state.userId;
      if (!uid || !state.isAuthenticated) return null;
      return `yatra_ai_opts:${uid}:${tripKey}`;
    }

    function readCachedAiOptions(tripKey) {
      try {
        const key = getAiCacheKey(tripKey);
        if (!key) return null;
        const raw = sessionStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.option1 || parsed.option2)) return parsed;
      } catch {}
      return null;
    }

    function writeCachedAiOptions(tripKey, options) {
      try {
        const key = getAiCacheKey(tripKey);
        if (!key) return;
        sessionStorage.setItem(key, JSON.stringify({
          option1: options.option1 || null,
          option2: options.option2 || null
        }));
      } catch {}
    }

    function stopCooldownCountdown() {
      if (plannerState.aiCooldownTimer) {
        clearInterval(plannerState.aiCooldownTimer);
        plannerState.aiCooldownTimer = null;
      }
    }

    function formatWaitDuration(totalSeconds) {
      const secs = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
      const mins = Math.floor(secs / 60);
      const rem = secs % 60;
      return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
    }

    function startCooldownCountdown() {
      stopCooldownCountdown();
      const tick = () => {
        const remaining = Math.max(0, Math.ceil((plannerState.aiCooldownUntil - Date.now()) / 1000));
        const msgEl = document.getElementById('ai-error-msg-text');
        const retryBtn = document.getElementById('btn-retry-ai-options');
        if (remaining > 0) {
          const waitLabel = formatWaitDuration(remaining);
          if (msgEl) msgEl.textContent = `Please wait ${waitLabel} before retrying AI itinerary generation.`;
          if (retryBtn) {
            retryBtn.disabled = true;
            retryBtn.textContent = `Retry in ${waitLabel}`;
          }
        } else {
          stopCooldownCountdown();
          if (msgEl && plannerState.aiError?.code === 'AI_RATE_LIMITED') {
            msgEl.textContent = 'Cooldown finished. You can retry generating AI itinerary options now.';
          }
          if (retryBtn) {
            retryBtn.disabled = false;
            retryBtn.textContent = 'Retry AI Options';
          }
        }
      };
      tick();
      if (plannerState.aiCooldownUntil > Date.now()) {
        plannerState.aiCooldownTimer = setInterval(tick, 1000);
      }
    }

    async function loadAiOptionsForActiveTrip(forceRefresh = false) {
      const activeTrip = state.trips.find(t => t.id === state.activeTripId) || null;
      if (!state.isAuthenticated || !state.userId) {
        stopCooldownCountdown();
        plannerState.aiOptions = { option1: null, option2: null };
        plannerState.aiLoadedTripKey = null;
        plannerState.aiAttemptedTripKey = null;
        plannerState.aiError = {
          code: 'AUTH_REQUIRED',
          title: 'Sign in required',
          message: 'Sign in to generate Option 1 / Route A and Option 2 / Route B with Google Gemini, or switch to Customize Your Own.'
        };
        renderOptionsAndComparison();
        return;
      }
      if (!activeTrip) {
        stopCooldownCountdown();
        plannerState.aiOptions = { option1: null, option2: null };
        plannerState.aiLoadedTripKey = null;
        plannerState.aiAttemptedTripKey = null;
        plannerState.aiError = {
          code: 'NO_ACTIVE_TRIP',
          title: 'No active trip selected',
          message: 'Create or select a Jaipur trip in My Trips to load AI itinerary options.'
        };
        renderOptionsAndComparison();
        return;
      }
      const isJaipurTrip =
        activeTrip.theme === 'rajasthan' &&
        (!Array.isArray(activeTrip.selectedPlaces) ||
          activeTrip.selectedPlaces.length === 0 ||
          (activeTrip.selectedPlaces.length === 1 && activeTrip.selectedPlaces[0] === 'jaipur'));
      if (!isJaipurTrip) {
        stopCooldownCountdown();
        plannerState.aiOptions = { option1: null, option2: null };
        plannerState.aiLoadedTripKey = null;
        plannerState.aiError = {
          code: 'AI_DESTINATION_UNSUPPORTED',
          title: 'Jaipur trips only',
          message: 'AI itinerary options currently support Jaipur trips. Switch to Customize Your Own for this destination.'
        };
        renderOptionsAndComparison();
        return;
      }
      if (state.isOffline) {
        plannerState.aiError = {
          code: 'OFFLINE',
          title: 'Offline Mode',
          message: 'Generating AI itinerary options requires an internet connection. Use Customize Your Own offline.'
        };
        renderOptionsAndComparison();
        return;
      }

      const tripKey = `${activeTrip.id}|${activeTrip.startDate || ''}|${activeTrip.endDate || ''}|${activeTrip.destination || ''}`;
      if (!forceRefresh && plannerState.aiLoadedTripKey === tripKey && (plannerState.aiOptions.option1 || plannerState.aiOptions.option2)) {
        return;
      }

      if (!forceRefresh) {
        const cached = readCachedAiOptions(tripKey);
        if (cached) {
          plannerState.aiOptions.option1 = cached.option1 || null;
          plannerState.aiOptions.option2 = cached.option2 || null;
          plannerState.aiLoadedTripKey = tripKey;
          plannerState.aiAttemptedTripKey = tripKey;
          plannerState.aiError = null;
          renderOptionsAndComparison();
          renderMap();
          return;
        }
        if (plannerState.aiAttemptedTripKey === tripKey && plannerState.aiError) {
          renderOptionsAndComparison();
          return;
        }
      }

      if (plannerState.aiLoading) return;

      if (Date.now() < plannerState.aiCooldownUntil) {
        plannerState.aiError = {
          code: 'AI_RATE_LIMITED',
          title: 'Cooldown active',
          message: `Please wait ${Math.ceil((plannerState.aiCooldownUntil - Date.now()) / 1000)} seconds between AI itinerary requests.`
        };
        renderOptionsAndComparison();
        return;
      }

      plannerState.aiLoading = true;
      plannerState.aiCancelled = false;
      plannerState.aiError = null;
      plannerState.aiAttemptedTripKey = tripKey;
      renderOptionsAndComparison();

      let durationDays = 3;
      if (activeTrip.startDate && activeTrip.endDate) {
        const diff = Math.round((new Date(activeTrip.endDate) - new Date(activeTrip.startDate)) / 86_400_000) + 1;
        if (Number.isFinite(diff) && diff >= 1) durationDays = Math.min(14, diff);
      }

      const clientController = typeof AbortController === 'function' ? new AbortController() : null;
      plannerState.activeAbortController = clientController;
      const clientTimer = clientController ? setTimeout(() => clientController.abort(), 22_000) : null;

      try {
        const domPacing = document.getElementById('gate-pref-pacing')?.value;
        const domBudget = document.getElementById('gate-pref-budget')?.value;
        const domInterests = Array.from(document.querySelectorAll('.gate-pref-interest:checked')).map(c => c.value);
        if (domPacing) plannerState.prefs.pacing = domPacing;
        if (domBudget) plannerState.prefs.budgetPref = domBudget;
        if (domInterests.length) plannerState.prefs.interests = domInterests;

        const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(activeTrip.id)}/ai-itinerary`, {
          method: 'POST',
          signal: clientController ? clientController.signal : undefined,
          body: JSON.stringify({
            stateKey: 'rajasthan',
            selectedPlaces: ['jaipur'],
            durationDays,
            pacing: plannerState.prefs.pacing,
            budgetPref: plannerState.prefs.budgetPref,
            interests: plannerState.prefs.interests,
          })
        });
        const opts = Array.isArray(res.options) ? res.options : [];
        plannerState.aiOptions.option1 = opts[0] || null;
        plannerState.aiOptions.option2 = opts[1] || null;
        plannerState.aiLoadedTripKey = tripKey;
        plannerState.generatedFingerprint = getTripInputFingerprint(activeTrip);
        plannerState.aiError = null;
        stopCooldownCountdown();
        writeCachedAiOptions(tripKey, plannerState.aiOptions);
      } catch (err) {
        if (plannerState.aiCancelled) {
          plannerState.aiError = null;
          return;
        }
        const isAbort = err?.name === 'AbortError';
        const code = isAbort
          ? 'GEMINI_TIMEOUT'
          : (err?.code || (err instanceof TypeError ? 'NETWORK_ERROR' : 'GEMINI_ERROR'));
        if (code === 'AI_RATE_LIMITED' && Number(err?.retryAfterSeconds) > 0) {
          plannerState.aiCooldownUntil = Date.now() + (Number(err.retryAfterSeconds) * 1000);
        } else if (code === 'AI_RATE_LIMITED' && (err?.message || '').includes('15 seconds')) {
          plannerState.aiCooldownUntil = Date.now() + 15_000;
        }
        const titleMap = {
          AI_RATE_LIMITED: 'Cooldown active',
          GEMINI_QUOTA_EXCEEDED: 'Gemini free-tier quota reached',
          GEMINI_TEMPORARILY_BUSY: 'Gemini is temporarily busy',
          GEMINI_TIMEOUT: 'Generation timed out',
          GEMINI_NOT_CONFIGURED: 'Gemini API key not configured',
          GEMINI_INVALID_KEY: 'Gemini API key rejected',
          GEMINI_MODEL_UNAVAILABLE: 'Gemini model unavailable',
          GEMINI_BAD_REQUEST: 'Invalid AI request format',
          GEMINI_INVALID_OUTPUT: 'Unexpected AI response',
          GEMINI_NETWORK_ERROR: 'Network error reaching Gemini',
          NETWORK_ERROR: 'Network connection failed'
        };
        plannerState.aiError = {
          code,
          title: titleMap[code] || 'Unable to load AI itinerary options',
          message: isAbort
            ? 'AI itinerary generation did not finish within 10 seconds. Please retry or use Customize Your Own.'
            : (err?.message || 'Could not generate AI itinerary options. Please retry or use Customize Your Own.')
        };
      } finally {
        if (clientTimer) clearTimeout(clientTimer);
        plannerState.activeAbortController = null;
        plannerState.aiLoading = false;
        renderOptionsAndComparison();
        if (!plannerState.aiError && !plannerState.aiCancelled) renderMap();
      }
    }

    function renderItineraryRouteComparison(activeTrip, stops) {
      const sectionEl = document.getElementById('itinerary-route-compare-section');
      const gridEl = document.getElementById('itinerary-route-compare-grid');
      const liveEl = document.getElementById('itinerary-route-live');
      const totalsPill = document.getElementById('itinerary-route-totals-pill');
      if (!sectionEl || !gridEl) return;

      if (!activeTrip || !Array.isArray(stops) || stops.length === 0) {
        sectionEl.hidden = true;
        gridEl.innerHTML = '';
        if (totalsPill) totalsPill.hidden = true;
        return;
      }

      sectionEl.hidden = false;
      let scenicMetrics;
      let directMetrics;
      let scenicStops = stops;
      let directStops = computeNearestNeighborStops(stops);
      try {
        scenicMetrics = computeRouteMetrics(scenicStops, 22, 1.35);
        directMetrics = computeRouteMetrics(directStops, 28, 1.15);
      } catch (err) {
        gridEl.innerHTML = `
          <div class="empty-state-card" style="grid-column:1/-1;padding:14px;">
            <p style="margin:0 0 8px;">Could not compute route estimates.</p>
            <button type="button" class="btn btn-secondary" id="btn-retry-route-compare">Retry</button>
          </div>`;
        document.getElementById('btn-retry-route-compare')?.addEventListener('click', () => renderItineraryRouteComparison(activeTrip, stops));
        if (totalsPill) totalsPill.hidden = true;
        return;
      }

      if (scenicMetrics.coordCount < 2) {
        gridEl.innerHTML = `
          <div class="empty-state-card" style="grid-column:1/-1;padding:14px;">
            <p style="margin:0;">No route comparison possible yet — add at least 2 stops with locations.</p>
          </div>`;
        if (totalsPill) totalsPill.hidden = true;
        return;
      }

      const formatRoutePattern = list =>
        list
          .map(s => String(s.name || s.title || '').split(' ').slice(0, 2).join(' '))
          .filter(Boolean)
          .slice(0, 4)
          .join(' → ') + (list.length > 4 ? ' → …' : '');

      const fastestId = directMetrics.totalMin <= scenicMetrics.totalMin ? 'direct' : 'scenic';
      const fastestTooltip = 'FASTEST = shortest estimated travel time across your selected places.';

      const routeOpts = [
        {
          id: 'scenic',
          title: 'Route A — Scenic Order',
          totalKm: scenicMetrics.totalKm,
          totalMin: scenicMetrics.totalMin,
          pattern: formatRoutePattern(scenicStops),
          desc: 'Planned itinerary sequence through heritage corridors',
          fastest: fastestId === 'scenic',
        },
        {
          id: 'direct',
          title: 'Route B — Fastest Direct',
          totalKm: directMetrics.totalKm,
          totalMin: directMetrics.totalMin,
          pattern: formatRoutePattern(directStops),
          desc: 'Shortest-hop stop order minimizing travel time',
          fastest: fastestId === 'direct',
        },
      ];

      const selectedId = ['scenic', 'direct'].includes(activeTrip.selectedRouteId) ? activeTrip.selectedRouteId : fastestId;
      const selectedRoute = routeOpts.find(r => r.id === selectedId) || routeOpts[0];
      activeTrip.selectedRouteId = selectedRoute.id;
      activeTrip.selectedRouteSummary = `${selectedRoute.title} (Est. ${selectedRoute.totalKm} km • ~${selectedRoute.totalMin} min)`;

      if (totalsPill) {
        totalsPill.textContent = `${selectedRoute.title}: Est. ${selectedRoute.totalKm} km • ~${selectedRoute.totalMin} min`;
        totalsPill.hidden = false;
      }

      gridEl.innerHTML = '';
      routeOpts.forEach((opt, idx) => {
        const isSelected = opt.id === selectedRoute.id;
        const card = document.createElement('article');
        card.className = `route-compare-card${isSelected ? ' selected' : ''}`;
        card.setAttribute('role', 'radio');
        card.setAttribute('aria-checked', isSelected ? 'true' : 'false');
        card.setAttribute('tabindex', isSelected ? '0' : '-1');
        card.setAttribute('data-route-id', opt.id);
        card.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
            <strong style="font-size:0.95rem;">${escapeHtmlAttr(opt.title)}</strong>
            ${opt.fastest ? `<span class="route-recommended-badge" title="${escapeHtmlAttr(fastestTooltip)}">FASTEST</span>` : ''}
          </div>
          <div class="route-compare-metrics">Est. ${opt.totalKm} km • ~${opt.totalMin} min</div>
          <div style="font-size:0.76rem;font-weight:600;color:var(--color-brand-teal);line-height:1.35;">${escapeHtmlAttr(opt.pattern)}</div>
          <div style="font-size:0.8rem;color:var(--color-text-secondary);margin-bottom:auto;">${escapeHtmlAttr(opt.desc)}</div>
          <button type="button" class="btn ${isSelected ? 'btn-primary' : 'btn-secondary'}" tabindex="-1" style="width:100%;min-height:38px;padding:6px 10px;font-size:0.8125rem;margin-top:6px;">
            ${isSelected ? 'Selected' : 'Select Route'}
          </button>
        `;

        const selectThisRoute = async () => {
          activeTrip.selectedRouteId = opt.id;
          activeTrip.selectedRouteSummary = `${opt.title} (Est. ${opt.totalKm} km • ~${opt.totalMin} min)`;
          if (liveEl) {
            liveEl.textContent = `Selected ${opt.title}: Est. ${opt.totalKm} km, about ${opt.totalMin} minutes.`;
          }
          renderItineraryRouteComparison(activeTrip, stops);
          renderMap();
          // Re-focus selected radio card for keyboard users
          gridEl.querySelector(`[data-route-id="${opt.id}"]`)?.focus();
          if (state.isAuthenticated) {
            try {
              await apiFetch(`/api/workspace/trips/${encodeURIComponent(activeTrip.id)}/route`, {
                method: 'PUT',
                body: JSON.stringify({ selectedRouteId: opt.id }),
              });
            } catch (err) {
              showToast(err.message || 'Could not save route selection.');
            }
          }
        };

        card.addEventListener('click', selectThisRoute);
        card.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            selectThisRoute();
          } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault();
            const nextIdx = (idx + 1) % routeOpts.length;
            const nextOpt = routeOpts[nextIdx];
            activeTrip.selectedRouteId = nextOpt.id;
            renderItineraryRouteComparison(activeTrip, stops);
            const nextCard = gridEl.querySelector(`[data-route-id="${nextOpt.id}"]`);
            nextCard?.focus();
            if (liveEl) {
              liveEl.textContent = `Selected ${nextOpt.title}: Est. ${nextOpt.totalKm} km, about ${nextOpt.totalMin} minutes.`;
            }
            if (state.isAuthenticated) {
              apiFetch(`/api/workspace/trips/${encodeURIComponent(activeTrip.id)}/route`, {
                method: 'PUT',
                body: JSON.stringify({ selectedRouteId: nextOpt.id }),
              }).catch(() => {});
            }
          }
        });
        gridEl.appendChild(card);
      });
    }

    function renderOptionsAndComparison() {
      optionsListEl.innerHTML = '';
      const routeCompareSection = document.getElementById('itinerary-route-compare-section');
      const totalsPill = document.getElementById('itinerary-route-totals-pill');
      if (routeCompareSection) routeCompareSection.hidden = true;
      if (totalsPill) totalsPill.hidden = true;

      if (plannerState.aiLoading) {
        optionsListEl.innerHTML = `
          <div class="empty-state-card" style="padding: var(--space-lg);" role="status" aria-live="polite">
            <h3 class="empty-state-title">Generating Your Itinerary Options…</h3>
            <p class="empty-state-desc">
              Creating <strong>Option 1 / Route A</strong> and <strong>Option 2 / Route B</strong> with your selected preferences.
            </p>
            <div style="margin-top: 12px;">
              <button type="button" class="btn btn-secondary" id="btn-cancel-ai-gen">Cancel Generation</button>
            </div>
          </div>
        `;
        document.getElementById('btn-cancel-ai-gen')?.addEventListener('click', () => {
          plannerState.aiCancelled = true;
          try { plannerState.activeAbortController?.abort(); } catch {}
          plannerState.aiLoading = false;
          renderOptionsAndComparison();
        });
        return;
      }

      if (plannerState.aiError) {
        const canRetry = !['NO_ACTIVE_TRIP', 'AUTH_REQUIRED', 'AI_DESTINATION_UNSUPPORTED'].includes(plannerState.aiError.code);
        const cooldownRemaining = Math.max(0, Math.ceil((plannerState.aiCooldownUntil - Date.now()) / 1000));
        const isCooldown = plannerState.aiError.code === 'AI_RATE_LIMITED' && cooldownRemaining > 0;
        optionsListEl.innerHTML = `
          <div class="empty-state-card" style="padding: var(--space-lg);" role="status" aria-live="polite">
            <h3 class="empty-state-title">${escapeHtmlAttr(plannerState.aiError.title || 'Unable to load AI itinerary options')}</h3>
            <p class="empty-state-desc" id="ai-error-msg-text">${escapeHtmlAttr(plannerState.aiError.message)}</p>
            <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 12px;">
              ${canRetry ? `<button type="button" class="btn btn-primary" id="btn-retry-ai-options" ${isCooldown ? 'disabled' : ''}>${isCooldown ? `Retry in ${formatWaitDuration(cooldownRemaining)}` : 'Retry AI Options'}</button>` : ''}
              <button type="button" class="btn btn-secondary" id="btn-fallback-customise">Customize Your Own</button>
            </div>
          </div>
        `;
        const retryBtn = document.getElementById('btn-retry-ai-options');
        if (retryBtn) retryBtn.addEventListener('click', () => loadAiOptionsForActiveTrip(true));
        const fallbackBtn = document.getElementById('btn-fallback-customise');
        if (fallbackBtn) fallbackBtn.addEventListener('click', () => setPlanningMode('customise'));
        if (isCooldown) startCooldownCountdown();
        return;
      }

      const opt1 = plannerState.aiOptions.option1;
      const opt2 = plannerState.aiOptions.option2;
      const activeTrip = state.trips.find(t => t.id === state.activeTripId) || null;
      const currentFp = getTripInputFingerprint(activeTrip);
      const isStale = Boolean((opt1 || opt2) && plannerState.generatedFingerprint && plannerState.generatedFingerprint !== currentFp);

      if (isStale) {
        optionsListEl.innerHTML = `
          <div class="empty-state-card" id="itinerary-stale-gate" style="padding: var(--space-lg);" role="status" aria-live="polite">
            <h3 class="empty-state-title">Details changed. Generate again.</h3>
            <p class="empty-state-desc">
              Your trip details or preferences changed since the last generation. Regenerate to refresh Option 1 and Option 2.
            </p>
            <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 12px;">
              <button type="button" class="btn btn-primary" id="btn-regenerate-ai-options">Regenerate Itinerary</button>
              <button type="button" class="btn btn-secondary" id="btn-fallback-customise">Customize Your Own</button>
            </div>
          </div>
        `;
        document.getElementById('btn-regenerate-ai-options')?.addEventListener('click', () => loadAiOptionsForActiveTrip(true));
        document.getElementById('btn-fallback-customise')?.addEventListener('click', () => setPlanningMode('customise'));
        return;
      }

      if (!opt1 && !opt2) {
        const datesStr = activeTrip && activeTrip.startDate
          ? (activeTrip.endDate && activeTrip.endDate !== activeTrip.startDate
              ? `${formatDateDDMMYY(activeTrip.startDate)} → ${formatDateDDMMYY(activeTrip.endDate)}`
              : formatDateDDMMYY(activeTrip.startDate))
          : 'Flexible dates';
        optionsListEl.innerHTML = `
          <div class="widget-card" id="itinerary-generate-gate" style="padding: var(--space-lg); display: flex; flex-direction: column; gap: 14px;">
            <div>
              <h3 class="empty-state-title" style="margin:0 0 4px;">Ready to Build Your Itinerary</h3>
              <p class="empty-state-desc" style="margin:0;">
                Review your trip details and preferences below, then click <strong>Generate itinerary</strong>.
              </p>
            </div>
            ${activeTrip ? `
              <div class="gate-trip-summary">
                <div class="gate-trip-stat">
                  <span class="gate-trip-stat-label">Route</span>
                  <span class="gate-trip-stat-val">${escapeHtmlAttr(activeTrip.destination || 'Jaipur')}</span>
                </div>
                <div class="gate-trip-stat">
                  <span class="gate-trip-stat-label">Dates</span>
                  <span class="gate-trip-stat-val">${escapeHtmlAttr(datesStr)}</span>
                </div>
                <div class="gate-trip-stat">
                  <span class="gate-trip-stat-label">Travellers</span>
                  <span class="gate-trip-stat-val">${Number(activeTrip.travelers || 1)}</span>
                </div>
                <div class="gate-trip-stat">
                  <span class="gate-trip-stat-label">Budget</span>
                  <span class="gate-trip-stat-val">₹${Number(activeTrip.budget || 0).toLocaleString('en-IN')}</span>
                </div>
              </div>` : ''}
            <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px;">
              <label style="font-size:0.82rem; font-weight:700;">Pacing
                <select id="gate-pref-pacing" class="modal-input" style="margin-top:4px; min-height:38px;">
                  <option value="relaxed"${plannerState.prefs.pacing === 'relaxed' ? ' selected' : ''}>Relaxed</option>
                  <option value="balanced"${plannerState.prefs.pacing === 'balanced' ? ' selected' : ''}>Balanced</option>
                  <option value="fast"${plannerState.prefs.pacing === 'fast' ? ' selected' : ''}>Fast-paced</option>
                </select>
              </label>
              <label style="font-size:0.82rem; font-weight:700;">Budget Style
                <select id="gate-pref-budget" class="modal-input" style="margin-top:4px; min-height:38px;">
                  <option value="budget"${plannerState.prefs.budgetPref === 'budget' ? ' selected' : ''}>Budget</option>
                  <option value="balanced"${plannerState.prefs.budgetPref === 'balanced' ? ' selected' : ''}>Balanced</option>
                  <option value="luxury"${plannerState.prefs.budgetPref === 'luxury' ? ' selected' : ''}>Luxury</option>
                </select>
              </label>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
              <span style="font-size:0.82rem; font-weight:700;">Interests:</span>
              ${['heritage', 'food', 'markets', 'nature'].map(tag => `
                <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.82rem; cursor:pointer;">
                  <input type="checkbox" class="gate-pref-interest" value="${tag}" ${(plannerState.prefs.interests || []).includes(tag) ? 'checked' : ''}>
                  <span style="text-transform:capitalize;">${tag}</span>
                </label>
              `).join('')}
            </div>
            <div style="display: flex; gap: 10px; flex-wrap: wrap; justify-content: center;">
              <button type="button" class="btn btn-primary" id="btn-load-ai-options">Generate itinerary</button>
              <button type="button" class="btn btn-secondary" id="btn-fallback-customise">Customize Your Own</button>
            </div>
          </div>
        `;
        document.getElementById('gate-pref-pacing')?.addEventListener('change', (e) => {
          plannerState.prefs.pacing = e.target.value;
        });
        document.getElementById('gate-pref-budget')?.addEventListener('change', (e) => {
          plannerState.prefs.budgetPref = e.target.value;
        });
        document.querySelectorAll('.gate-pref-interest').forEach(chk => {
          chk.addEventListener('change', () => {
            plannerState.prefs.interests = Array.from(document.querySelectorAll('.gate-pref-interest:checked')).map(c => c.value);
          });
        });
        const loadBtn = document.getElementById('btn-load-ai-options');
        if (loadBtn) loadBtn.addEventListener('click', () => loadAiOptionsForActiveTrip(true));
        const fallbackBtn = document.getElementById('btn-fallback-customise');
        if (fallbackBtn) fallbackBtn.addEventListener('click', () => setPlanningMode('customise'));
        return;
      }

      const activeOpt = plannerState.aiOptions[plannerState.mode] || opt1 || opt2;
      [activeOpt].filter(Boolean).forEach(opt => {
        const isSelected = activeOpt && opt.id === activeOpt.id;
        const stopsHtml = (opt.items || []).map((st, idx) => `
          <li>
            <div class="route-stop-row">
              <div class="route-stop-left">
                <span class="route-stop-num">${idx + 1}</span>
                <span class="route-stop-name">${escapeHtmlAttr(st.title)}</span>
              </div>
              <span class="route-stop-time">Day ${String(st.dayKey || 'day-1').replace(/^day-/i, '')} • ${escapeHtmlAttr(st.timeLabel)}</span>
            </div>
          </li>
        `).join('');

        const optLabel = opt.id === 'option1' ? 'Option 1 / Route A' : opt.id === 'option2' ? 'Option 2 / Route B' : 'AI Suggestion';
        const card = document.createElement('article');
        card.className = `route-option-card${isSelected ? ' selected' : ''}`;
        card.innerHTML = `
          <div class="route-option-top">
            <h3 class="route-option-title">${escapeHtmlAttr(opt.title)}</h3>
            <span class="route-recommended-badge">${optLabel}</span>
          </div>
          <p class="route-option-desc">${escapeHtmlAttr(opt.summary)}</p>
          <ul class="route-option-stops">${stopsHtml}</ul>
          <div class="route-option-footer" style="flex-direction: column; align-items: center; gap: 10px; text-align: center;">
            <span class="route-total-pill">Illustrative order • ${(opt.items || []).length} stop(s)</span>
            <div style="display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; width: 100%;">
              <button type="button" class="btn btn-secondary btn-select-route" style="min-height: 40px; padding: 6px 14px; font-size: 0.8125rem;">
                ${isSelected ? 'Previewing on Map' : 'Preview on Map'}
              </button>
              <button type="button" class="btn btn-primary btn-save-ai-option" style="min-height: 40px; padding: 6px 14px; font-size: 0.8125rem;">
                Select &amp; Save
              </button>
            </div>
          </div>
        `;

        card.querySelector('.btn-select-route').addEventListener('click', function () {
          setPlanningMode(opt.id);
        });
        card.querySelector('.btn-save-ai-option').addEventListener('click', function () {
          saveStopsToActiveTrip(opt.items, opt.title);
        });
        optionsListEl.appendChild(card);
      });
      if (activeOpt && Array.isArray(activeOpt.items)) {
        renderItineraryRouteComparison(activeTrip, activeOpt.items);
      }
    }

    function renderCustomiseStops() {
      if (!customiseStopsEl) return;
      customiseStopsEl.innerHTML = '';

      plannerState.customStops.forEach((stop, idx) => {
        let legText = 'Start';
        if (idx > 0) {
          const prev = plannerState.customStops[idx - 1];
          const hasBothCoords =
            prev &&
            Number.isFinite(prev.lat) &&
            Number.isFinite(prev.lng) &&
            Number.isFinite(stop.lat) &&
            Number.isFinite(stop.lng);
          legText = hasBothCoords
            ? `Straight-line: ${formatStraightLineKm(haversineKm(prev.lat, prev.lng, stop.lat, stop.lng))} from #${idx}`
            : 'Distance unavailable';
        }
        const li = document.createElement('li');
        li.className = 'customise-stop-item';
        li.innerHTML = `
          <div style="min-width: 0;">
            <div style="font-weight: 800; font-size: 0.875rem;">${idx + 1}. ${escapeHtmlAttr(stop.name)}</div>
            <div style="font-size: 0.75rem; color: var(--color-text-secondary);">
              ${escapeHtmlAttr(stop.visitTime || 'Flexible')} • ${legText}
            </div>
          </div>
          <div class="customise-stop-actions">
            <button type="button" class="btn-reorder-stop" data-move="up" aria-label="Move ${stop.name} up" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn-reorder-stop" data-move="down" aria-label="Move ${stop.name} down" ${idx === plannerState.customStops.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn-reorder-stop" data-move="remove" aria-label="Remove ${stop.name}">×</button>
          </div>
        `;

        li.querySelector('[data-move="up"]').addEventListener('click', function () {
          if (idx === 0) return;
          const temp = plannerState.customStops[idx - 1];
          plannerState.customStops[idx - 1] = plannerState.customStops[idx];
          plannerState.customStops[idx] = temp;
          renderCustomiseStops();
          renderMap();
        });
        li.querySelector('[data-move="down"]').addEventListener('click', function () {
          if (idx >= plannerState.customStops.length - 1) return;
          const temp = plannerState.customStops[idx + 1];
          plannerState.customStops[idx + 1] = plannerState.customStops[idx];
          plannerState.customStops[idx] = temp;
          renderCustomiseStops();
          renderMap();
        });
        li.querySelector('[data-move="remove"]').addEventListener('click', function () {
          plannerState.customStops.splice(idx, 1);
          renderCustomiseStops();
          renderMap();
        });

        customiseStopsEl.appendChild(li);
      });

      if (customiseTotalsEl) {
        customiseTotalsEl.textContent = `${plannerState.customStops.length} stop(s) • Illustrative line`;
      }
    }

    function populateCustomiseSelect() {
      if (!placeSelectEl) return;
      const places = getThemeCatalog().places;
      const groups = new Map();
      places.forEach(p => {
        const cat = p.isCategoryOnly
          ? 'Browseable Experience Categories (Not Single Map Stops)'
          : !p.verified
            ? 'Unverified Locations (Omitted from Map)'
            : (p.category || 'Jaipur Attractions');
        if (!groups.has(cat)) groups.set(cat, []);
        groups.get(cat).push(p);
      });
      placeSelectEl.innerHTML = Array.from(groups.entries()).map(([groupLabel, items]) => {
        const opts = items.map(p => {
          const suffix = p.isCategoryOnly
            ? ' [Experience Category]'
            : !p.verified
              ? ' [Unverified — no map pin]'
              : p.outsideCentralJaipur
                ? ' [Outside Central Jaipur]'
                : '';
          return `<option value="${p.id}">${escapeHtmlAttr(p.name)}${suffix}</option>`;
        }).join('');
        return `<optgroup label="${escapeHtmlAttr(groupLabel)}">${opts}</optgroup>`;
      }).join('');
    }

    function setPlanningMode(mode) {
      plannerState.mode = mode;
      plannerState.selectedStopIndex = 0;

      modeButtons.forEach(btn => {
        const isMatch = btn.getAttribute('data-plan-mode') === mode;
        btn.classList.toggle('active', isMatch);
        btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
      });

      if (mode === 'customise') {
        optionsListEl.hidden = true;
        optionsListEl.style.display = 'none';
        if (customisePanelEl) customisePanelEl.hidden = false;
        renderCustomiseStops();
      } else {
        optionsListEl.hidden = false;
        optionsListEl.style.display = 'flex';
        if (customisePanelEl) customisePanelEl.hidden = true;
        window.__yatraRenderItineraryMap = renderMap;
        window.__yatraRefreshItineraryGate = renderOptionsAndComparison;
        renderOptionsAndComparison();
      }

      renderMap();
    }

    modeButtons.forEach((btn, idx) => {
      btn.addEventListener('click', () => setPlanningMode(btn.getAttribute('data-plan-mode')));
      btn.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const nextIdx = e.key === 'ArrowRight'
            ? (idx + 1) % modeButtons.length
            : (idx - 1 + modeButtons.length) % modeButtons.length;
          const nextBtn = modeButtons[nextIdx];
          setPlanningMode(nextBtn.getAttribute('data-plan-mode'));
          nextBtn.focus();
        }
      });
    });

    if (btnAddCurated && placeSelectEl) {
      btnAddCurated.addEventListener('click', function () {
        const place = getPlaceById(placeSelectEl.value);
        if (!place) return;
        plannerState.customStops.push(Object.assign({}, place, { placeId: place.id, legKm: 0, legMin: 0 }));
        renderCustomiseStops();
        renderMap();
        showToast(`Added "${place.name}" to your custom route.`);
      });
    }

    if (formCustomPlace) {
      formCustomPlace.addEventListener('submit', function (e) {
        e.preventDefault();
        const nameInput = document.getElementById('customise-custom-name');
        const timeInput = document.getElementById('customise-custom-time');
        const name = nameInput ? nameInput.value.trim() : '';
        if (!name) {
          showToast('Please enter a place name to add.');
          if (nameInput) nameInput.focus();
          return;
        }
        // Custom free-text places have no verified coordinates, so omit from map markers (lat/lng null)
        plannerState.customStops.push({
          id: `custom-${Date.now()}`,
          placeId: null,
          name: name,
          visitTime: (timeInput && timeInput.value.trim()) || '04:00 PM',
          durationMins: 90,
          location: 'Custom Place (Unmapped)',
          estCost: 0,
          notes: 'User-added stop without verified coordinates.',
          lat: null,
          lng: null
        });
        if (nameInput) nameInput.value = '';
        renderCustomiseStops();
        renderMap();
        showToast(`Added "${name}" (no verified coordinates — omitted from map markers).`);
      });
    }

    if (btnSaveCustomise) {
      btnSaveCustomise.addEventListener('click', function () {
        if (!plannerState.customStops.length) {
          showToast('Add at least one stop before saving your custom route.');
          return;
        }
        saveStopsToActiveTrip(plannerState.customStops, 'Customize Your Own');
      });
    }

    window.__yatraRefreshItineraryPlanner = function (trip) {
      plannerState.themeKey = 'rajasthan';
      populateCustomiseSelect();
      renderJaipurCatalogCards();
      setPlanningMode(plannerState.mode);
    };

    const jaipurCatalogFilter = { category: 'all', query: '' };
    let jaipurCommunityPostsCache = null;

    function getCuratedPlaceRating(place) {
      const cat = String(place?.category || '');
      if (cat.includes('Forts')) return 4.8;
      if (cat.includes('Museums')) return 4.6;
      if (cat.includes('Temples')) return 4.7;
      if (cat.includes('Gardens')) return 4.5;
      if (cat.includes('Markets')) return 4.6;
      return 4.7;
    }

    function buildPlaceScenicSvgDataUri(place, variant = 0) {
      const palettes = [
        ['#0f766e', '#f59e0b', '#fef3c7'],
        ['#b45309', '#0f766e', '#ecfdf5'],
        ['#1e293b', '#d97706', '#f8fafc']
      ];
      const [c1, c2, bg] = palettes[variant % palettes.length];
      const title = String(place?.name || 'Jaipur Place').slice(0, 34).replace(/[<>&"']/g, '');
      const loc = String(place?.location || 'Jaipur, Rajasthan').slice(0, 36).replace(/[<>&"']/g, '');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="640" height="300" fill="${bg}"/><rect width="640" height="300" fill="url(#g)" opacity="0.18"/><path d="M0 240 Q160 170 320 225 T640 205 L640 300 L0 300 Z" fill="${c1}" opacity="0.22"/><path d="M0 260 Q200 205 420 248 T640 235 L640 300 L0 300 Z" fill="${c2}" opacity="0.25"/><circle cx="520" cy="76" r="28" fill="${c2}" opacity="0.55"/><text x="32" y="138" font-family="sans-serif" font-size="24" font-weight="700" fill="#111827">${title}</text><text x="32" y="168" font-family="sans-serif" font-size="15" fill="#374151">${loc}</text></svg>`;
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }

    function renderJaipurCatalogCards() {
      const gridEl = document.getElementById('jaipur-catalog-grid');
      const countEl = document.getElementById('jaipur-catalog-count');
      const emptyEl = document.getElementById('jaipur-catalog-empty');
      if (!gridEl) return 0;

      const seenIds = new Set();
      const seenNames = new Set();
      const uniquePlaces = [];
      for (const p of getThemeCatalog().places) {
        const normName = String(p.name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!p.id || seenIds.has(p.id) || (normName && seenNames.has(normName))) continue;
        seenIds.add(p.id);
        if (normName) seenNames.add(normName);
        uniquePlaces.push(p);
      }

      const q = jaipurCatalogFilter.query.trim().toLowerCase();
      const filtered = uniquePlaces.filter(p => {
        if (jaipurCatalogFilter.category !== 'all' && p.category !== jaipurCatalogFilter.category) return false;
        if (!q) return true;
        const hay = `${p.name || ''} ${p.category || ''} ${p.location || ''} ${p.notes || ''}`.toLowerCase();
        return hay.includes(q);
      });

      if (countEl) countEl.textContent = String(filtered.length);
      if (emptyEl) emptyEl.hidden = filtered.length > 0;

      gridEl.innerHTML = filtered.map(p => {
        const rating = getCuratedPlaceRating(p).toFixed(1);
        return `
          <button type="button" class="jaipur-place-card" data-catalog-place-id="${escapeHtmlAttr(p.id)}" role="listitem">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;width:100%;">
              <span class="jaipur-place-card-cat">${escapeHtmlAttr(p.category || 'Jaipur')}</span>
              <span style="font-size:0.72rem;font-weight:700;color:var(--color-brand-saffron, #b45309);">★ ${rating}</span>
            </div>
            <span class="jaipur-place-card-title">${escapeHtmlAttr(p.name)}</span>
          </button>
        `;
      }).join('');

      gridEl.querySelectorAll('[data-catalog-place-id]').forEach(btn => {
        btn.addEventListener('click', () => {
          const pid = btn.getAttribute('data-catalog-place-id');
          const place = getPlaceById(pid);
          if (place) openJaipurPlaceDetailModal(place, btn);
        });
      });

      return filtered.length;
    }

    const jaipurSearchInput = document.getElementById('jaipur-catalog-search');
    const jaipurSearchBar = (jaipurSearchInput && window.YatraSearchBar)
      ? window.YatraSearchBar.enhance(jaipurSearchInput, {
          collapsedByDefault: true,
          width: '185px',
          label: 'Search Jaipur places',
          onFilter: q => {
            jaipurCatalogFilter.query = q;
            return renderJaipurCatalogCards();
          }
        })
      : null;
    if (jaipurSearchInput && !jaipurSearchBar) {
      jaipurSearchInput.addEventListener('input', () => {
        jaipurCatalogFilter.query = jaipurSearchInput.value;
        renderJaipurCatalogCards();
      });
    }

    document.querySelectorAll('#jaipur-catalog-filters [data-jaipur-cat]').forEach(chip => {
      chip.addEventListener('click', () => {
        jaipurCatalogFilter.category = chip.getAttribute('data-jaipur-cat') || 'all';
        document.querySelectorAll('#jaipur-catalog-filters [data-jaipur-cat]').forEach(c => {
          const active = c === chip;
          c.classList.toggle('active', active);
          c.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        renderJaipurCatalogCards();
      });
    });

    document.querySelectorAll('.itinerary-template-btn').forEach(btn => {
      btn.addEventListener('click', function () {
        const pacing = btn.getAttribute('data-template-pacing') || 'balanced';
        const budget = btn.getAttribute('data-template-budget') || 'balanced';
        const interests = (btn.getAttribute('data-template-interests') || 'Heritage').split(',').map(s => s.trim()).filter(Boolean);
        plannerState.prefs.pacing = pacing;
        plannerState.prefs.budgetPref = budget;
        plannerState.prefs.interests = interests;
        const pSel = document.getElementById('gate-pref-pacing');
        const bSel = document.getElementById('gate-pref-budget');
        if (pSel) pSel.value = pacing;
        if (bSel) bSel.value = budget;
        setPlanningMode('option1');
        loadAiOptionsForActiveTrip(true);
      });
    });

    document.getElementById('btn-reset-jaipur-catalog')?.addEventListener('click', () => {
      jaipurCatalogFilter.category = 'all';
      jaipurCatalogFilter.query = '';
      if (jaipurSearchInput) jaipurSearchInput.value = '';
      if (jaipurSearchBar) {
        jaipurSearchBar.root.setAttribute('data-has-query', 'false');
        jaipurSearchBar.setState('idle');
      }
      document.querySelectorAll('#jaipur-catalog-filters [data-jaipur-cat]').forEach(c => {
        const active = c.getAttribute('data-jaipur-cat') === 'all';
        c.classList.toggle('active', active);
        c.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderJaipurCatalogCards();
    });

    let lastCatalogTriggerEl = null;
    let activeDetailPlace = null;

    function closeJaipurPlaceDetailModal() {
      const modal = document.getElementById('modal-jaipur-place-detail');
      if (!modal) return;
      modal.classList.remove('open', 'is-open');
      modal.setAttribute('aria-hidden', 'true');
      if (lastCatalogTriggerEl && typeof lastCatalogTriggerEl.focus === 'function') {
        lastCatalogTriggerEl.focus();
      }
      lastCatalogTriggerEl = null;
      activeDetailPlace = null;
    }

    function renderJaipurPlaceModalGalleryAndReviews(place, posts) {
      const mainImg = document.getElementById('jaipur-detail-main-img');
      const thumbsEl = document.getElementById('jaipur-detail-thumbs');
      const ratingPill = document.getElementById('jaipur-detail-rating-pill');
      const reviewsListEl = document.getElementById('jaipur-detail-reviews-list');

      const placeNameLower = String(place.name || '').toLowerCase();
      const firstToken = placeNameLower.split(/[(&/]/)[0].trim();
      const matchingPosts = (Array.isArray(posts) ? posts : []).filter(p => {
        const hay = `${p.locationTag || ''} ${p.caption || ''} ${p.tripTag || ''}`.toLowerCase();
        return (firstToken && hay.includes(firstToken)) || (placeNameLower && hay.includes(placeNameLower));
      });

      const images = [];
      matchingPosts.forEach(p => {
        (p.media || []).forEach(m => {
          if (m.type === 'image' && m.url) images.push({ url: m.url, alt: `${place.name} community photo` });
        });
      });
      images.push({ url: 'assets/destinations/jaipur-hero.webp', alt: `${place.name} — Jaipur heritage view` });
      images.push({ url: buildPlaceScenicSvgDataUri(place, 0), alt: `${place.name} — overview card` });
      images.push({ url: buildPlaceScenicSvgDataUri(place, 1), alt: `${place.name} — location card` });

      if (mainImg) {
        mainImg.src = images[0].url;
        mainImg.alt = images[0].alt;
      }
      if (thumbsEl) {
        thumbsEl.innerHTML = images.map((img, idx) => `
          <button type="button" class="jaipur-detail-thumb${idx === 0 ? ' active' : ''}" data-thumb-idx="${idx}" aria-label="View photo ${idx + 1} of ${images.length}">
            <img src="${escapeHtmlAttr(img.url)}" alt="${escapeHtmlAttr(img.alt)}">
          </button>
        `).join('');
        thumbsEl.querySelectorAll('.jaipur-detail-thumb').forEach(btn => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.getAttribute('data-thumb-idx'));
            const chosen = images[idx];
            if (chosen && mainImg) {
              mainImg.src = chosen.url;
              mainImg.alt = chosen.alt;
            }
            thumbsEl.querySelectorAll('.jaipur-detail-thumb').forEach(b => b.classList.toggle('active', b === btn));
          });
        });
      }

      const ratedMatches = matchingPosts.filter(p => Number(p.rating) > 0);
      const avgRating = ratedMatches.length
        ? (ratedMatches.reduce((s, p) => s + Number(p.rating), 0) / ratedMatches.length).toFixed(1)
        : getCuratedPlaceRating(place).toFixed(1);
      if (ratingPill) {
        ratingPill.textContent = ratedMatches.length
          ? `★ ${avgRating} (${ratedMatches.length} traveler review${ratedMatches.length === 1 ? '' : 's'})`
          : `★ ${avgRating} · Curated Guide`;
      }

      if (reviewsListEl) {
        if (matchingPosts.length > 0) {
          reviewsListEl.innerHTML = matchingPosts.slice(0, 4).map(p => `
            <div class="jaipur-detail-review-item">
              <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">
                <strong>${escapeHtmlAttr(p.authorName || 'Traveler')}</strong>
                <span>${p.rating ? `★ ${Number(p.rating)}/5` : escapeHtmlAttr(p.type || 'Post')}</span>
              </div>
              <div>${escapeHtmlAttr(p.caption || '')}</div>
            </div>
          `).join('');
        } else {
          reviewsListEl.innerHTML = `
            <div class="jaipur-detail-review-item">
              <strong>Curated Traveler Highlight:</strong>
              Best visited around <strong>${escapeHtmlAttr(place.visitTime || 'morning')}</strong>
              (${Number(place.durationMins) || 60} mins recommended).
              ${place.notes ? escapeHtmlAttr(place.notes) : `Located in ${escapeHtmlAttr(place.location || 'Jaipur')}.`}
            </div>
          `;
        }
      }
    }

    function openJaipurPlaceDetailModal(place, triggerEl) {
      const modal = document.getElementById('modal-jaipur-place-detail');
      if (!modal) return;
      lastCatalogTriggerEl = triggerEl || document.activeElement;
      activeDetailPlace = place;

      const catEl = document.getElementById('jaipur-detail-category');
      const statusEl = document.getElementById('jaipur-detail-status');
      const nameEl = document.getElementById('jaipur-detail-name');
      const descEl = document.getElementById('jaipur-detail-desc');
      const timeEl = document.getElementById('jaipur-detail-time');
      const durationEl = document.getElementById('jaipur-detail-duration');
      const costEl = document.getElementById('jaipur-detail-cost');
      const locEl = document.getElementById('jaipur-detail-location');
      const coordsEl = document.getElementById('jaipur-detail-coords');
      const sourceRow = document.getElementById('jaipur-detail-source-row');
      const sourceEl = document.getElementById('jaipur-detail-source');
      const addBtn = document.getElementById('btn-add-from-jaipur-detail');

      const hasCoords = Number.isFinite(place.lat) && Number.isFinite(place.lng) && place.verified !== false;
      if (catEl) catEl.textContent = place.category || 'Jaipur';
      if (statusEl) {
        statusEl.textContent = place.isCategoryOnly
          ? 'Experience Category'
          : hasCoords
            ? 'Verified Map Pin'
            : 'Unverified — no map pin';
        statusEl.className = `ai-place-verified-pill ${hasCoords ? 'is-ok' : 'is-warn'}`;
      }
      if (nameEl) nameEl.textContent = place.name;
      if (descEl) {
        descEl.textContent = place.notes || `${place.name} is a curated highlight in ${place.location || 'Jaipur, Rajasthan'}.`;
      }
      if (timeEl) timeEl.textContent = place.visitTime || 'Flexible';
      if (durationEl) durationEl.textContent = place.durationMins ? `${place.durationMins} mins` : '60 mins';
      if (costEl) costEl.textContent = Number(place.estCost) > 0 ? `₹${Number(place.estCost).toLocaleString('en-IN')}` : 'Free / Pay on-site';
      if (locEl) locEl.textContent = place.location || 'Jaipur, Rajasthan';
      if (coordsEl) {
        coordsEl.textContent = hasCoords
          ? `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`
          : 'Unverified — omitted from map pins';
      }
      if (sourceRow && sourceEl) {
        if (place.source) {
          sourceEl.textContent = place.source;
          sourceRow.hidden = false;
        } else {
          sourceRow.hidden = true;
        }
      }
      if (addBtn) {
        addBtn.hidden = Boolean(place.isCategoryOnly);
      }

      renderJaipurPlaceModalGalleryAndReviews(place, jaipurCommunityPostsCache || []);
      if (!jaipurCommunityPostsCache) {
        fetch('/api/reviews/posts?limit=30', { credentials: 'include' })
          .then(r => r.json())
          .then(data => {
            if (Array.isArray(data?.posts)) {
              jaipurCommunityPostsCache = data.posts;
              if (activeDetailPlace && activeDetailPlace.id === place.id) {
                renderJaipurPlaceModalGalleryAndReviews(place, jaipurCommunityPostsCache);
              }
            }
          })
          .catch(() => {});
      }

      modal.classList.add('open', 'is-open');
      modal.setAttribute('aria-hidden', 'false');
      const closeBtn = document.getElementById('btn-close-jaipur-detail');
      if (closeBtn) closeBtn.focus();
    }

    const jaipurDetailModal = document.getElementById('modal-jaipur-place-detail');
    if (jaipurDetailModal) {
      document.getElementById('btn-close-jaipur-detail')?.addEventListener('click', closeJaipurPlaceDetailModal);
      document.getElementById('btn-dismiss-jaipur-detail')?.addEventListener('click', closeJaipurPlaceDetailModal);
      jaipurDetailModal.addEventListener('click', e => {
        if (e.target === jaipurDetailModal) closeJaipurPlaceDetailModal();
      });
      jaipurDetailModal.addEventListener('keydown', e => {
        if (e.key === 'Escape') closeJaipurPlaceDetailModal();
      });
      document.getElementById('btn-write-review-from-jaipur-detail')?.addEventListener('click', () => {
        const placeName = activeDetailPlace?.name || 'Jaipur';
        closeJaipurPlaceDetailModal();
        switchSection('trip-reviews');
        setTimeout(() => {
          document.getElementById('btn-open-post-composer')?.click();
          document.querySelector('.ys-comp-tab[data-comp-type="review"]')?.click();
          const locInput = document.getElementById('review-location');
          if (locInput) {
            locInput.value = `${placeName}, Jaipur`;
            locInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }, 120);
      });
      document.getElementById('btn-add-from-jaipur-detail')?.addEventListener('click', () => {
        if (!activeDetailPlace) return;
        const placeToAdd = activeDetailPlace;
        plannerState.customStops.push(Object.assign({}, placeToAdd, { placeId: placeToAdd.id, legKm: 0, legMin: 0 }));
        closeJaipurPlaceDetailModal();
        setPlanningMode('customise');
        showToast(`Added "${placeToAdd.name}" to Customize Your Own.`);
      });
    }

    window.__yatraRefreshItineraryPlanner(state.trips[0]);

    const aiPlacesGroup = document.getElementById('ai-jaipur-places-group');
    const aiInterestsGroup = document.getElementById('ai-interests-group');
    const btnSuggestPlaces = document.getElementById('btn-suggest-jaipur-places');
    const aiPlacesStatusEl = document.getElementById('ai-places-status');
    const btnAiGenerate = document.getElementById('btn-generate-ai-itinerary');
    const aiDurationEl = document.getElementById('ai-trip-duration');
    const aiPacingEl = document.getElementById('ai-trip-pacing');
    const aiStatusEl = document.getElementById('ai-itinerary-status');

    function updateGenerateButtonState() {
      if (!btnAiGenerate) return;
      const days = parseInt(aiDurationEl?.value || '0', 10);
      const hasPlaces = plannerState.selectedPlaceIds.size >= 1;
      const hasDays = Number.isFinite(days) && days >= 1 && days <= 14;
      const hasPacing = Boolean(aiPacingEl && aiPacingEl.value);
      const hasInterests = plannerState.selectedInterests.size >= 1;
      const ready = hasPlaces && hasDays && hasPacing && hasInterests;
      btnAiGenerate.disabled = !ready;
      if (aiStatusEl && !aiStatusEl.dataset.lockedMsg) {
        aiStatusEl.textContent = ready
          ? `${plannerState.selectedPlaceIds.size} verified Jaipur place(s) selected. Click Generate Itinerary for Route A & Route B.`
          : 'Select at least one verified Jaipur place, duration (1–14 days), pace, and interest to enable Generate Itinerary.';
        aiStatusEl.style.color = 'var(--color-text-muted)';
      }
    }

    const JAIPUR_CATEGORY_MAP = {
      'raj-jai-1': 'Heritage Stay',
      'raj-jai-2': 'Palace & Observatory',
      'raj-jai-3': 'Landmark & Bazaar',
      'raj-jai-4': 'Hilltop Fort & Stepwell',
      'raj-jai-5': 'Sunset Fort'
    };

    function getDefaultJaipurPlaceCards() {
      return getThemeCatalog().places.map(p => ({
        placeId: p.id,
        name: p.name,
        category: JAIPUR_CATEGORY_MAP[p.id] || 'Heritage',
        description: p.notes || p.location,
        verified: true
      }));
    }

    function renderAiJaipurPlaces(placesList) {
      if (!aiPlacesGroup) return;
      const list = Array.isArray(placesList) && placesList.length ? placesList : getDefaultJaipurPlaceCards();
      aiPlacesGroup.innerHTML = list.map(p => {
        const isVerified = Boolean(p.verified && p.placeId);
        const isSelected = isVerified && plannerState.selectedPlaceIds.has(p.placeId);
        return `
          <button
            type="button"
            class="ai-place-card${isSelected ? ' active' : ''}${isVerified ? '' : ' is-unverified'}"
            ${isVerified ? `data-ai-place-id="${escapeHtmlAttr(p.placeId)}"` : 'disabled'}
            aria-pressed="${isSelected ? 'true' : 'false'}"
          >
            <div class="ai-place-card-top">
              <span class="ai-place-card-cat">${escapeHtmlAttr(p.category || 'Jaipur')}</span>
              <span class="ai-place-verified-pill ${isVerified ? 'is-ok' : 'is-warn'}">
                ${isVerified ? 'Verified Map Pin' : 'Unverified — omitted from map'}
              </span>
            </div>
            <span class="ai-place-card-name">${escapeHtmlAttr(p.name)}</span>
            ${p.description ? `<span class="ai-place-card-desc">${escapeHtmlAttr(p.description)}</span>` : ''}
          </button>
        `;
      }).join('');

      aiPlacesGroup.querySelectorAll('[data-ai-place-id]').forEach(btn => {
        btn.addEventListener('click', () => {
          const pid = btn.getAttribute('data-ai-place-id');
          if (!pid) return;
          if (plannerState.selectedPlaceIds.has(pid)) {
            plannerState.selectedPlaceIds.delete(pid);
            btn.classList.remove('active');
            btn.setAttribute('aria-pressed', 'false');
          } else {
            plannerState.selectedPlaceIds.add(pid);
            btn.classList.add('active');
            btn.setAttribute('aria-pressed', 'true');
          }
          if (aiStatusEl) delete aiStatusEl.dataset.lockedMsg;
          updateGenerateButtonState();
        });
      });
    }

    renderAiJaipurPlaces(getDefaultJaipurPlaceCards());

    if (btnSuggestPlaces) {
      btnSuggestPlaces.addEventListener('click', async function () {
        if (!state.isAuthenticated) {
          if (aiPlacesStatusEl) {
            aiPlacesStatusEl.textContent = 'Sign in to fetch Gemini place suggestions. You can still select from YatraSathi’s verified Jaipur places below.';
            aiPlacesStatusEl.style.color = 'var(--color-state-error)';
          }
          return;
        }
        if (state.isOffline) {
          if (aiPlacesStatusEl) {
            aiPlacesStatusEl.textContent = 'Offline Mode: Using YatraSathi’s stored verified Jaipur places.';
            aiPlacesStatusEl.style.color = 'var(--color-state-error)';
          }
          return;
        }

        btnSuggestPlaces.disabled = true;
        if (aiPlacesStatusEl) {
          aiPlacesStatusEl.textContent = 'Fetching Jaipur place suggestions from Google Gemini...';
          aiPlacesStatusEl.style.color = 'var(--color-text-secondary)';
        }

        try {
          const res = await apiFetch('/api/workspace/jaipur/places', {
            method: 'POST',
            body: JSON.stringify({
              interests: Array.from(plannerState.selectedInterests)
            })
          });
          const suggested = Array.isArray(res.places) ? res.places : [];
          if (suggested.length > 0) {
            renderAiJaipurPlaces(suggested);
            updateGenerateButtonState();
          }
          if (aiPlacesStatusEl) {
            const unverifiedNote = res.unverifiedCount > 0
              ? ` ${res.unverifiedCount} unverified suggestion(s) are flagged and omitted from map pins.`
              : '';
            aiPlacesStatusEl.textContent = `Loaded ${res.verifiedCount || 0} verified Jaipur place(s) from Gemini (${res.model || 'gemini-2.5-flash'}).${unverifiedNote}`;
            aiPlacesStatusEl.style.color = 'var(--color-brand-teal)';
          }
        } catch (err) {
          if (aiPlacesStatusEl) {
            aiPlacesStatusEl.textContent = `${err.message || 'Could not fetch Gemini place suggestions.'} Your selections are preserved — use the verified Jaipur places below or Customize Your Own.`;
            aiPlacesStatusEl.style.color = 'var(--color-state-error)';
          }
        } finally {
          btnSuggestPlaces.disabled = false;
        }
      });
    }

    if (aiInterestsGroup) {
      aiInterestsGroup.querySelectorAll('[data-interest]').forEach(btn => {
        btn.addEventListener('click', () => {
          const interest = btn.getAttribute('data-interest');
          if (!interest) return;
          if (plannerState.selectedInterests.has(interest)) {
            plannerState.selectedInterests.delete(interest);
            btn.classList.remove('active');
            btn.setAttribute('aria-pressed', 'false');
          } else {
            plannerState.selectedInterests.add(interest);
            btn.classList.add('active');
            btn.setAttribute('aria-pressed', 'true');
          }
          if (aiStatusEl) delete aiStatusEl.dataset.lockedMsg;
          updateGenerateButtonState();
        });
      });
    }

    if (aiDurationEl) aiDurationEl.addEventListener('input', updateGenerateButtonState);
    if (aiPacingEl) aiPacingEl.addEventListener('change', updateGenerateButtonState);
    updateGenerateButtonState();

    if (btnAiGenerate) {
      btnAiGenerate.addEventListener('click', async function () {
        if (!state.isAuthenticated) {
          if (aiStatusEl) {
            aiStatusEl.dataset.lockedMsg = '1';
            aiStatusEl.textContent = 'Sign in to generate and save a Gemini AI itinerary.';
            aiStatusEl.style.color = 'var(--color-state-error)';
          }
          return;
        }
        if (state.isOffline) {
          if (aiStatusEl) {
            aiStatusEl.dataset.lockedMsg = '1';
            aiStatusEl.textContent = 'Offline Mode: Generating an AI itinerary requires internet connectivity. Use Customize Your Own offline.';
            aiStatusEl.style.color = 'var(--color-state-error)';
          }
          return;
        }
        const activeTrip = state.trips.find(t => t.id === state.activeTripId);
        if (!activeTrip) {
          showToast('Create or select a Jaipur trip first.');
          return;
        }

        const selectedPlaceIds = Array.from(plannerState.selectedPlaceIds);
        const durationDays = Math.max(1, Math.min(14, parseInt(aiDurationEl?.value || '3', 10) || 3));
        const pacing = aiPacingEl ? aiPacingEl.value : 'relaxed';
        const budgetPref = document.getElementById('profile-budget-pref')?.value || 'balanced';
        const interests = Array.from(plannerState.selectedInterests);

        btnAiGenerate.disabled = true;
        if (aiStatusEl) {
          aiStatusEl.dataset.lockedMsg = '1';
          aiStatusEl.textContent = 'Generating Option 1 and Option 2 with Google Gemini...';
          aiStatusEl.style.color = 'var(--color-text-secondary)';
        }

        try {
          const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(activeTrip.id)}/ai-itinerary`, {
            method: 'POST',
            body: JSON.stringify({
              stateKey: 'rajasthan',
              selectedPlaces: ['jaipur'],
              selectedPlaceIds,
              durationDays,
              pacing,
              budgetPref,
              interests
            })
          });

          const opts = Array.isArray(res.options) ? res.options : [];
          plannerState.aiOptions.option1 = opts[0] || null;
          plannerState.aiOptions.option2 = opts[1] || null;

          setPlanningMode('option1');

          const unmatchedNote = res.unmatchedCount > 0
            ? ` (${res.unmatchedCount} unverified stop(s) omitted from map markers.)`
            : '';
          if (aiStatusEl) {
            aiStatusEl.textContent = `${res.disclaimer}${unmatchedNote}`;
            aiStatusEl.style.color = 'var(--color-state-success)';
          }
          showToast('Generated Option 1 and Option 2! Preview on the map or click Select & Save.');
        } catch (err) {
          if (aiStatusEl) {
            aiStatusEl.textContent = `${err.message || 'Could not generate AI itinerary.'} Your selected places were preserved—you can retry or use Customize Your Own.`;
            aiStatusEl.style.color = 'var(--color-state-error)';
          }
          showToast(err.message || 'AI itinerary generation unavailable.');
        } finally {
          updateGenerateButtonState();
        }
      });
    }
  }

  // --- 10. Dashboard Overview (Real User & Project Data) ---
  function initDashboard() {
    const greetingTextEl = document.getElementById('dash-greeting-text');
    const greetingSubEl = document.getElementById('dash-greeting-sub');
    const sourceBadgeEl = document.getElementById('dash-source-badge');
    const statsPanelEl = document.getElementById('dash-stats-panel');
    const statTripsEl = document.getElementById('dash-stat-trips');
    const statTripsCapEl = document.getElementById('dash-stat-trips-cap');
    const statXpEl = document.getElementById('dash-stat-xp');
    const statXpCapEl = document.getElementById('dash-stat-xp-cap');
    const statBadgesEl = document.getElementById('dash-stat-badges');
    const statBadgesCapEl = document.getElementById('dash-stat-badges-cap');
    const continueCardEl = document.getElementById('dash-continue-card');
    const upcomingListEl = document.getElementById('dash-upcoming-trips-list');
    const progressBodyEl = document.getElementById('dash-progress-body');
    const recommendedGridEl = document.getElementById('dash-recommended-grid');
    const activityListEl = document.getElementById('dash-recent-activity-list');
    const btnDashNewTrip = document.getElementById('btn-dash-new-trip');
    const btnDashQuickPlan = document.getElementById('btn-dash-quick-plan');

    if (!greetingTextEl || !continueCardEl) return;

    function getTimeGreeting() {
      const hour = new Date().getHours();
      if (hour < 12) return 'Good Morning';
      if (hour < 17) return 'Good Afternoon';
      return 'Good Evening';
    }

    function computeTripProgress(trip) {
      let score = 25; // Base trip created
      if (trip.startDate && trip.endDate) score += 25;
      if (trip.budget && trip.budget > 0) score += 25;
      const hasSavedRoute = Boolean(localStorage.getItem(scopedStorageKey(`route_${trip.id}`)));
      const hasOffline = Boolean(localStorage.getItem(scopedStorageKey(`offline_${trip.id}`)));
      if (hasSavedRoute || trip.id === 'trip-1') score += 15;
      if (hasOffline) score += 10;
      return Math.min(100, score);
    }

    function recordActivity(text) {
      state.recentActivity.unshift({ text: text, time: 'Just now' });
      if (state.recentActivity.length > 6) state.recentActivity.pop();
      renderDashboard();
    }

    function renderDashboard() {
      const isLoadingSim = state.uiMode === 'loading';
      const isEmptySimulated = state.uiMode === 'empty';
      const activeTrips = isEmptySimulated ? [] : state.trips;
      const firstName = (state.userDisplayName || 'Traveler').split(' ')[0];

      greetingTextEl.textContent = `${getTimeGreeting()}, ${firstName}`;
      if (greetingSubEl) {
        greetingSubEl.textContent = activeTrips.length > 0
          ? `You have ${activeTrips.length} trip${activeTrips.length === 1 ? '' : 's'} in your workspace. Ready to continue planning?`
          : 'Welcome to YatraSathi. Create your first trip or explore Indian destinations to begin.';
      }
      if (sourceBadgeEl) sourceBadgeEl.textContent = state.dataSourceLabel;

      const achStats = typeof window.__yatraGetAchievementStats === 'function'
        ? window.__yatraGetAchievementStats()
        : { totalXp: 0, unlockedCount: 0, totalBadges: 6 };
      const activityCount = isEmptySimulated
        ? 0
        : document.querySelectorAll('#activities-container .activity-card').length;
      const unlockedBadges = isEmptySimulated ? 0 : achStats.unlockedCount;

      if (statsPanelEl) {
        statsPanelEl.classList.toggle('is-loading', isLoadingSim);
        statsPanelEl.setAttribute('aria-busy', isLoadingSim ? 'true' : 'false');
      }

      if (isLoadingSim) {
        if (statTripsEl) statTripsEl.textContent = '—';
        if (statTripsCapEl) statTripsCapEl.textContent = 'Loading trips...';
        if (statXpEl) statXpEl.textContent = '—';
        if (statXpCapEl) statXpCapEl.textContent = 'Loading XP...';
        if (statBadgesEl) statBadgesEl.textContent = '—';
        if (statBadgesCapEl) statBadgesCapEl.textContent = 'Loading badges...';
      } else {
        const tripsCount = activeTrips.length;
        const totalXp = isEmptySimulated ? 0 : achStats.totalXp;
        const totalBadges = achStats.totalBadges || 6;

        if (statTripsEl) statTripsEl.textContent = tripsCount;
        if (statTripsCapEl) statTripsCapEl.textContent = tripsCount > 0 ? 'Active & Upcoming' : 'Create your first trip';
        if (statXpEl) statXpEl.textContent = `${totalXp} XP`;
        if (statXpCapEl) statXpCapEl.textContent = totalXp > 0 ? 'From Travel Actions' : 'Complete trip actions';
        if (statBadgesEl) statBadgesEl.textContent = unlockedBadges;
        if (statBadgesCapEl) statBadgesCapEl.textContent = unlockedBadges > 0 ? 'On Your Journey' : `Of ${totalBadges} unlocked`;
      }

      // 1. Adventure Banner Card (Continue Planning)
      const currentTrip = activeTrips.find(t => t.id === state.activeTripId) || activeTrips[0];
      const indiaMapOutlineSvg = `
        <svg class="dash-adventure-map-svg" viewBox="0 0 160 170" fill="none" aria-hidden="true">
          <path d="M74 12 L84 18 L82 28 L94 34 L106 46 L118 46 L128 52 L134 44 L142 52 L134 64 L122 68 L116 80 L102 92 L92 108 L80 128 L72 152 L64 146 L56 126 L46 106 L34 90 L28 74 L38 66 L44 54 L56 42 L64 24 Z" stroke="rgba(255,255,255,0.65)" stroke-width="1.5" stroke-dasharray="4 3" fill="rgba(255,255,255,0.06)"/>
          <path d="M72 64 Q102 42 132 24" stroke="rgba(255,255,255,0.75)" stroke-width="1.4" stroke-dasharray="3 3"/>
          <circle cx="72" cy="64" r="3" fill="#f59e0b"/>
          <path d="M142 18 L129 21 L134 25 L136 30 Z" fill="#ffffff"/>
        </svg>
      `;
      if (!currentTrip) {
        continueCardEl.innerHTML = `
          ${indiaMapOutlineSvg}
          <div class="dash-adventure-content">
            <span class="dash-adventure-pill">⚡ Continue Planning</span>
            <h3 class="dash-adventure-title">Your Next Adventure Awaits!</h3>
            <p class="dash-adventure-sub">Plan your next trip across India.</p>
            <button class="btn btn-primary dash-adventure-btn" id="btn-dash-empty-create" type="button">Explore India →</button>
          </div>
        `;
        const emptyBtn = document.getElementById('btn-dash-empty-create');
        if (emptyBtn) {
          emptyBtn.addEventListener('click', () => switchSection('explore-india'));
        }
      } else {
        continueCardEl.innerHTML = `
          ${indiaMapOutlineSvg}
          <div class="dash-adventure-content">
            <span class="dash-adventure-pill">⚡ Continue Planning</span>
            <h3 class="dash-adventure-title">Your Next Adventure Awaits!</h3>
            <p class="dash-adventure-sub">Plan your next trip across India.</p>
            <button class="btn btn-primary dash-adventure-btn" id="btn-dash-continue-trip" type="button">Explore India →</button>
          </div>
        `;
        const contBtn = document.getElementById('btn-dash-continue-trip');
        if (contBtn) {
          contBtn.addEventListener('click', () => switchSection('explore-india'));
        }
      }

      // 2. Upcoming Trips List
      if (upcomingListEl) {
        if (!activeTrips.length) {
          upcomingListEl.innerHTML = `
            <div class="empty-state-card" style="padding: var(--space-md); margin: 0;">
              <h3 class="empty-state-title" style="font-size: 0.98rem;">No upcoming trips yet</h3>
              <p class="empty-state-desc" style="margin-bottom: var(--space-sm); font-size: 0.8125rem;">
                Create a trip or pick a curated destination to start your itinerary.
              </p>
              <button class="btn btn-secondary" id="btn-dash-explore-empty" type="button">Explore India</button>
            </div>
          `;
          const expBtn = document.getElementById('btn-dash-explore-empty');
          if (expBtn) expBtn.addEventListener('click', () => switchSection('explore-india'));
        } else {
          upcomingListEl.innerHTML = '';
          activeTrips.slice(0, 2).forEach((trip, idx) => {
            const thumbSrc = /jaipur|rajasthan/i.test(trip.destination || trip.name || '')
              ? 'assets/destinations/jaipur-hero.webp'
              : (idx % 2 === 0 ? 'assets/dashboard/adventure-india-banner.webp' : 'assets/dashboard/cta-taj-sunset.webp');
            const dateRange = trip.startDate
              ? `${formatDateDDMMYY(trip.startDate)}${trip.endDate ? ' – ' + formatDateDDMMYY(trip.endDate) : ''}`
              : 'Dates TBD';
            const item = document.createElement('div');
            item.className = 'dash-upcoming-item';
            item.innerHTML = `
              <img src="${thumbSrc}" alt="" class="dash-upcoming-thumb" aria-hidden="true">
              <div class="dash-upcoming-meta">
                <div class="dash-upcoming-title">${trip.name}</div>
                <div class="dash-upcoming-sub">${trip.destination} • ${dateRange}</div>
                <span class="dash-status-pill">Upcoming</span>
              </div>
              <button type="button" class="dash-open-trip-btn btn-dash-open-trip">Open Trip →</button>
            `;
            item.querySelector('.btn-dash-open-trip').addEventListener('click', function () {
              syncActiveTripUI(trip.id);
              switchSection('itinerary-builder');
            });
            upcomingListEl.appendChild(item);
          });
        }
      }

      // 3. Planning Progress Summary
      if (progressBodyEl) {
        if (!currentTrip) {
          progressBodyEl.innerHTML = `
            <p style="font-size: 0.875rem; color: var(--color-text-secondary); line-height: 1.5; margin: 0 0 12px;">
              Your planning milestones will appear here once you start your first trip.
            </p>
            <button type="button" class="dash-budget-pill-btn" id="btn-dash-goto-expenses-empty">
              <span>🏆</span>
              <span>Create a Trip to Track Progress</span>
            </button>
          `;
          const emptyExp = document.getElementById('btn-dash-goto-expenses-empty');
          if (emptyExp) emptyExp.addEventListener('click', () => openModal(document.getElementById('modal-create-trip')));
        } else {
          const pct = computeTripProgress(currentTrip);
          progressBodyEl.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: baseline; font-weight: 800; margin-bottom: 8px;">
              <span style="color: #103728; font-size: 0.9375rem;">${currentTrip.name}</span>
              <span style="color: #0f5c43; font-size: 1.05rem;">${pct}%</span>
            </div>
            <div class="dash-progress-track" style="margin-bottom: 10px;">
              <div class="dash-progress-fill" style="width: ${pct}%;"></div>
            </div>
            <p style="font-size: 0.78rem; color: #5c6e66; margin: 0 0 14px;">
              ${unlockedBadges} milestone badge${unlockedBadges === 1 ? '' : 's'} unlocked • ${activityCount} activities planned for Day 1.
            </p>
            <button type="button" class="dash-budget-pill-btn" id="btn-dash-goto-expenses">
              <span aria-hidden="true">🏆</span>
              <span>Review ₹${(currentTrip.spent || 0).toLocaleString('en-IN')} Spent vs ₹${(currentTrip.budget || 0).toLocaleString('en-IN')} Budget</span>
            </button>
          `;
          const expLink = document.getElementById('btn-dash-goto-expenses');
          if (expLink) {
            expLink.addEventListener('click', function () {
              syncActiveTripUI(currentTrip.id);
              switchSection('expenses');
            });
          }
        }
      }

      // 4. Recommended Destinations (from curated DOM cards)
      if (recommendedGridEl) {
        recommendedGridEl.innerHTML = '';
        const cards = Array.from(document.querySelectorAll('#discover-cards-grid .destination-card')).slice(0, 4);
        if (!cards.length) {
          recommendedGridEl.innerHTML = `
            <p style="font-size: 0.875rem; color: var(--color-text-secondary); margin: 0;">
              No destinations available right now. <button type="button" class="dash-link-btn" data-jump-section="explore-india">Open Explore India →</button>
            </p>
          `;
        }
        cards.forEach(card => {
          const name = card.querySelector('.dest-name')?.textContent || 'India Destination';
          const stateText = card.querySelector('.dest-state')?.textContent || '';
          const rec = document.createElement('div');
          rec.className = 'dash-rec-card';
          rec.innerHTML = `
            <div style="font-weight: 800; font-size: 0.9375rem;">${name}</div>
            <div style="font-size: 0.75rem; color: var(--color-text-secondary); margin-bottom: auto;">${stateText}</div>
            <button type="button" class="btn btn-secondary btn-dash-plan-dest" style="min-height: 38px; padding: 6px 10px; font-size: 0.75rem; margin-top: 6px;">
              Plan Here →
            </button>
          `;
          rec.querySelector('.btn-dash-plan-dest').addEventListener('click', function () {
            openModal(document.getElementById('modal-create-trip'));
            const stateSel = document.getElementById('new-trip-state');
            if (stateSel) {
              stateSel.value = 'rajasthan';
              renderStateDestinationChips('rajasthan', ['jaipur']);
            }
            const nameInput = document.getElementById('new-trip-name');
            if (nameInput) nameInput.value = `${name.split(' ')[0]} Trip`;
            const durInput = document.getElementById('new-trip-duration');
            if (durInput) durInput.focus();
          });
          recommendedGridEl.appendChild(rec);
        });
      }

      // 5. Recent Trip Activity & Notifications
      const notifCountEl = document.getElementById('dash-notif-count');
      const notifListEl = document.getElementById('dash-notif-list');
      const userAvatarEl = document.getElementById('dash-user-avatar');
      const tipTextEl = document.getElementById('dash-travel-tip-text');

      if (userAvatarEl) {
        const parts = (state.userDisplayName || 'YS').trim().split(/\s+/);
        userAvatarEl.textContent = ((parts[0] ? parts[0][0] : '') + (parts[1] ? parts[1][0] : '')).toUpperCase() || 'YS';
      }

      if (tipTextEl) {
        tipTextEl.textContent = currentTrip
          ? `Planning ${currentTrip.destination}: keep estimated route costs separate from actual INR expenses as you finalize stops.`
          : 'Start with just a trip name and destination—you can add dates, INR budget, and stops anytime.';
      }

      const notifItems = isEmptySimulated ? [] : state.recentActivity.slice(0, 4);
      if (notifCountEl) notifCountEl.textContent = notifItems.length;
      if (notifListEl) {
        notifListEl.innerHTML = '';
        if (!notifItems.length) {
          notifListEl.innerHTML = '<li>No new workspace notifications.</li>';
        } else {
          notifItems.forEach(entry => {
            const li = document.createElement('li');
            li.textContent = `${entry.text} (${entry.time})`;
            notifListEl.appendChild(li);
          });
        }
      }

      if (activityListEl) {
        activityListEl.innerHTML = '';
        if (isEmptySimulated || !state.recentActivity.length) {
          activityListEl.innerHTML = `
            <li class="dash-activity-item">
              <span>No recent trip activity yet. Create a trip or log an item to see updates.</span>
            </li>
          `;
        } else {
          state.recentActivity.slice(0, 4).forEach((entry, idx) => {
            const li = document.createElement('li');
            li.className = 'dash-activity-item';
            const isBadge = /badge|xp|achieved/i.test(entry.text || '');
            const dotClass = isBadge ? 'dash-activity-dot is-saffron' : 'dash-activity-dot';
            const dotGlyph = isBadge ? '★' : (idx === 0 ? '✈' : (idx === 1 ? '✎' : '✓'));
            const timeLabel = entry.time || entry.timeLabel || 'Recent';
            li.innerHTML = `
              <span class="${dotClass}" aria-hidden="true">${dotGlyph}</span>
              <span class="dash-activity-text">${entry.text}</span>
              <span class="dash-activity-time">${timeLabel}</span>
            `;
            activityListEl.appendChild(li);
          });
        }
      }
    }

    // Dashboard header search, notifications, profile, tip & CTA controls
    const dashSearchForm = document.getElementById('dash-dest-search-form');
    const dashSearchInput = document.getElementById('dash-dest-search-input');
    if (dashSearchForm && dashSearchInput) {
      function submitDashSearch(queryText) {
        const q = String(queryText || dashSearchInput.value || '').trim();
        switchSection('explore-india');
        const exploreInput = document.getElementById('discover-search-input');
        if (exploreInput) {
          exploreInput.value = q;
          if (window.__yatraExploreSearchBar && q) {
            window.__yatraExploreSearchBar.expand(false);
          }
          exploreInput.dispatchEvent(new Event('input', { bubbles: true }));
          exploreInput.focus();
        }
      }
      if (window.YatraSearchBar) {
        window.YatraSearchBar.enhance(dashSearchInput, {
          collapsedByDefault: true,
          width: '220px',
          label: 'Search destinations',
          onSubmit: submitDashSearch
        });
      }
      dashSearchForm.addEventListener('submit', function (e) {
        e.preventDefault();
        submitDashSearch(dashSearchInput.value);
      });
    }

    const btnNotif = document.getElementById('btn-dash-notifications');
    const notifPopover = document.getElementById('dash-notif-popover');
    if (btnNotif && notifPopover) {
      btnNotif.addEventListener('click', function (e) {
        e.stopPropagation();
        const willOpen = notifPopover.hasAttribute('hidden');
        if (willOpen) {
          notifPopover.removeAttribute('hidden');
          btnNotif.setAttribute('aria-expanded', 'true');
        } else {
          notifPopover.setAttribute('hidden', '');
          btnNotif.setAttribute('aria-expanded', 'false');
        }
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !notifPopover.hasAttribute('hidden')) {
          notifPopover.setAttribute('hidden', '');
          btnNotif.setAttribute('aria-expanded', 'false');
          btnNotif.focus();
        }
      });
      document.addEventListener('click', function (e) {
        if (!notifPopover.hasAttribute('hidden') && !notifPopover.contains(e.target) && e.target !== btnNotif) {
          notifPopover.setAttribute('hidden', '');
          btnNotif.setAttribute('aria-expanded', 'false');
        }
      });
    }

    const btnDashProfile = document.getElementById('btn-dash-profile');
    if (btnDashProfile) {
      btnDashProfile.addEventListener('click', () => switchSection('profile-settings'));
    }

    const btnDashTipExplore = document.getElementById('btn-dash-tip-explore');
    if (btnDashTipExplore) {
      btnDashTipExplore.addEventListener('click', () => switchSection('explore-india'));
    }

    const btnDashCtaStart = document.getElementById('btn-dash-cta-start');

    // Quick link & jump buttons
    document.querySelectorAll('[data-jump-section]').forEach(btn => {
      btn.addEventListener('click', function () {
        const target = btn.getAttribute('data-jump-section');
        if (target) switchSection(target);
      });
    });

    [btnDashNewTrip, btnDashQuickPlan, btnDashCtaStart].forEach(btn => {
      if (btn) btn.addEventListener('click', () => openModal(document.getElementById('modal-create-trip')));
    });

    window.__yatraRenderDashboard = renderDashboard;
    window.__yatraRecordActivity = recordActivity;
    renderDashboard();
  }

  // --- 11. Explore India: Search, Filter, Sort, Place Details & Trip Map Sync ---
  function initExploreIndiaExplorer() {
    const searchInput = document.getElementById('discover-search-input');
    const destCards = document.querySelectorAll('#discover-cards-grid .destination-card');
    const destEmptyEl = document.getElementById('explore-dest-empty');
    const regionBtns = document.querySelectorAll('#explore-region-chips [data-region]');
    const placesListEl = document.getElementById('explore-places-list');
    const placesEmptyEl = document.getElementById('explore-places-empty');
    const placesCountPill = document.getElementById('explore-places-count-pill');
    const mapMarkersEl = document.getElementById('explore-map-markers');
    const routeLineEl = document.getElementById('explore-route-line');
    const selectedTitleEl = document.getElementById('explore-selected-title');
    const selectedOrderEl = document.getElementById('explore-selected-order');
    const selectedSummaryEl = document.getElementById('explore-selected-summary');
    const btnClearSelected = document.getElementById('btn-explore-clear-selected');
    const btnViewItinerary = document.getElementById('btn-explore-view-itinerary');
    const btnResetExplore = document.getElementById('btn-reset-explore-filters');
    const btnResetPlaces = document.getElementById('btn-reset-places-filters');
    const tabSaved = document.getElementById('tab-discover-saved');

    if (!destCards.length && !placesListEl) return;

    const DEST_REGIONS = {
      'dest-rajasthan': 'west'
    };

    const PLACES_CATALOG = [
      { id: 'exp-1', destId: 'dest-rajasthan', name: 'City Palace & Jantar Mantar', location: 'Old City, Jaipur', vibe: 'heritage', category: 'fort-palace', distanceKm: 4, estMin: 15, rating: 4.7, ratingSource: 'Curated guide', estCost: 1200, desc: 'Royal courtyard complex and astronomical observatory.', x: 185, y: 120 },
      { id: 'exp-2', destId: 'dest-rajasthan', name: 'Hawa Mahal & Bapu Bazaar', location: 'Pink City, Jaipur', vibe: 'heritage', category: 'market-culture', distanceKm: 2, estMin: 8, rating: 4.6, ratingSource: 'Curated guide', estCost: 450, desc: 'Iconic sandstone facade and craft shopping lanes.', x: 310, y: 185 },
      { id: 'exp-3', destId: 'dest-rajasthan', name: 'Amer Fort & Stepwell', location: 'Amer, Jaipur', vibe: 'heritage', category: 'fort-palace', distanceKm: 11, estMin: 28, rating: 4.8, ratingSource: 'Curated guide', estCost: 800, desc: 'Hilltop palace overlooking Maota Lake.', x: 460, y: 95 }
    ];

    const exploreState = {
      region: 'all',
      highlightedPlaceId: null,
      selectedPlaceIdsByTrip: {}
    };

    function populateTargetTrips() {
      // Target trip selector removed from Explore filter bar; kept as no-op for caller compatibility.
    }

    function getSelectedTripId() {
      return state.activeTripId || (state.trips[0] && state.trips[0].id) || 'trip-1';
    }

    function getSelectedPlaceIds() {
      const tid = getSelectedTripId();
      if (!exploreState.selectedPlaceIdsByTrip[tid]) {
        exploreState.selectedPlaceIdsByTrip[tid] = [];
      }
      return exploreState.selectedPlaceIdsByTrip[tid];
    }

    function getFilteredPlaces() {
      const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
      return PLACES_CATALOG.filter(p => {
        const matchesQuery = !query || `${p.name} ${p.location} ${p.desc}`.toLowerCase().includes(query);
        const matchesRegion = exploreState.region === 'all' || DEST_REGIONS[p.destId] === exploreState.region;
        return matchesQuery && matchesRegion;
      });
    }

    function filterDestinationCards() {
      const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
      const isSavedTab = tabSaved && tabSaved.classList.contains('active');
      let visibleCount = 0;

      destCards.forEach(card => {
        const destId = card.getAttribute('data-dest-id');
        const region = DEST_REGIONS[destId] || '';
        const matchesQuery = !query || card.textContent.toLowerCase().includes(query) ||
          PLACES_CATALOG.some(p => p.destId === destId && p.name.toLowerCase().includes(query));
        const matchesRegion = exploreState.region === 'all' || region === exploreState.region;
        const matchesSaved = !isSavedTab || state.savedDestinations.has(destId);
        const show = matchesQuery && matchesRegion && matchesSaved;
        card.style.display = show ? 'flex' : 'none';
        if (show) visibleCount++;
      });

      if (destEmptyEl) {
        const showEmpty = !isSavedTab && visibleCount === 0;
        destEmptyEl.style.display = showEmpty ? 'block' : 'none';
      }
    }

    function renderSelectedSummary() {
      const selectedIds = getSelectedPlaceIds();
      const selectedPlaces = selectedIds.map(id => PLACES_CATALOG.find(p => p.id === id)).filter(Boolean);

      if (selectedTitleEl) selectedTitleEl.textContent = `Selected Places (${selectedPlaces.length})`;

      if (!selectedPlaces.length) {
        if (selectedOrderEl) selectedOrderEl.textContent = 'Add places from the list to build your ordered stops.';
        if (selectedSummaryEl) selectedSummaryEl.textContent = 'Total Est. 0 km • ~0 min transit';
      } else {
        const orderedNames = selectedPlaces.map((p, idx) => `${idx + 1}. ${p.name}`).join(' → ');
        const totalKm = selectedPlaces.reduce((sum, p) => sum + p.distanceKm, 0);
        const totalMin = selectedPlaces.reduce((sum, p) => sum + p.estMin, 0);
        if (selectedOrderEl) selectedOrderEl.textContent = orderedNames;
        if (selectedSummaryEl) selectedSummaryEl.textContent = `Total Est. ${totalKm} km • ~${totalMin} min transit`;
      }
    }

    function renderExploreMap(filteredPlaces) {
      if (!mapMarkersEl) return;
      const selectedIds = getSelectedPlaceIds();
      const selectedPlaces = selectedIds.map(id => PLACES_CATALOG.find(p => p.id === id)).filter(Boolean);
      const mapPlaces = selectedPlaces.length ? selectedPlaces : filteredPlaces;

      mapMarkersEl.innerHTML = '';
      if (routeLineEl) {
        if (selectedPlaces.length >= 2) {
          routeLineEl.setAttribute('d', selectedPlaces.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' '));
        } else {
          routeLineEl.setAttribute('d', '');
        }
      }

      mapPlaces.forEach((place, idx) => {
        const isSelected = selectedIds.includes(place.id);
        const isHighlighted = exploreState.highlightedPlaceId === place.id;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `map-marker-btn${isSelected || isHighlighted ? ' active' : ''}`;
        btn.style.left = `${(place.x / 600) * 100}%`;
        btn.style.top = `${(place.y / 320) * 100}%`;
        btn.setAttribute('aria-label', `${isSelected ? `Selected stop ${idx + 1}: ` : ''}${place.name}`);
        btn.innerHTML = `<span>${idx + 1}</span><span>${place.name.split(' ')[0]}</span>`;
        btn.addEventListener('click', function () {
          exploreState.highlightedPlaceId = place.id;
          renderExplorePlaces();
          showToast(`${place.name} (${place.location}) — ${place.distanceKm} km, Est. ~${place.estMin} min`);
        });
        mapMarkersEl.appendChild(btn);
      });
    }

    function renderExplorePlaces() {
      if (!placesListEl) return;
      const filtered = getFilteredPlaces();
      const selectedIds = getSelectedPlaceIds();

      if (placesCountPill) placesCountPill.textContent = `${filtered.length} Place${filtered.length === 1 ? '' : 's'}`;
      placesListEl.innerHTML = '';

      if (!filtered.length) {
        if (placesEmptyEl) placesEmptyEl.style.display = 'block';
      } else {
        if (placesEmptyEl) placesEmptyEl.style.display = 'none';
        filtered.forEach(place => {
          const isAdded = selectedIds.includes(place.id);
          const isHighlighted = exploreState.highlightedPlaceId === place.id;
          const card = document.createElement('article');
          card.className = `explore-place-card${isHighlighted ? ' highlighted' : ''}`;
          const ratingBadge = place.rating
            ? `<span class="explore-place-rating">★ ${place.rating.toFixed(1)} (${place.ratingSource})</span>`
            : `<span style="color: var(--color-text-muted);">Rating unavailable</span>`;

          card.innerHTML = `
            <div style="flex: 1; min-width: 0;">
              <div class="explore-place-meta">
                <span class="explore-place-cat">${place.category.replace('-', ' & ')}</span>
                <span>${place.distanceKm} km • ~${place.estMin} min (est.)</span>
                ${ratingBadge}
              </div>
              <h3 style="font-size: 1rem; font-weight: 800; margin-bottom: 2px;">${place.name}</h3>
              <div style="font-size: 0.75rem; color: var(--color-text-secondary); margin-bottom: 4px;">${place.location} • Est. ₹${place.estCost.toLocaleString('en-IN')}</div>
              <p style="font-size: 0.8125rem; color: var(--color-text-secondary); line-height: 1.4;">${place.desc}</p>
            </div>
            <button type="button" class="btn ${isAdded ? 'btn-primary' : 'btn-secondary'} btn-toggle-place" style="min-height: 40px; padding: 6px 12px; font-size: 0.8125rem; flex-shrink: 0;">
              ${isAdded ? 'Remove ×' : 'Add to Trip +'}
            </button>
          `;

          card.querySelector('.btn-toggle-place').addEventListener('click', function () {
            if (state.isOffline) {
              showToast('Offline Mode: Modifying trip stops requires internet connectivity.');
              return;
            }
            const ids = getSelectedPlaceIds();
            const existingIdx = ids.indexOf(place.id);
            if (existingIdx >= 0) {
              ids.splice(existingIdx, 1);
              showToast(`Removed "${place.name}" from trip stops.`);
            } else {
              ids.push(place.id);
              showToast(`Added "${place.name}" to trip stops!`);
            }
            exploreState.highlightedPlaceId = place.id;
            renderExplorePlaces();
          });

          placesListEl.appendChild(card);
        });
      }

      renderSelectedSummary();
      renderExploreMap(filtered);
    }

    const regionSlider = document.getElementById('explore-region-slider');

    function updateRegionSlider() {
      if (!regionSlider) return;
      const activeBtn = document.querySelector('#explore-region-chips .explore-vibe-chip.active');
      if (!activeBtn || activeBtn.offsetWidth === 0) return;
      regionSlider.style.width = `${activeBtn.offsetWidth}px`;
      regionSlider.style.height = `${activeBtn.offsetHeight}px`;
      regionSlider.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0)`;
      regionSlider.style.opacity = '1';
    }

    function triggerRegionTransition() {
      const grid = document.getElementById('discover-cards-grid');
      const targets = [grid, destEmptyEl, placesListEl].filter(Boolean);
      targets.forEach(el => {
        el.classList.remove('explore-region-transition');
        void el.offsetWidth;
        el.classList.add('explore-region-transition');
      });
    }

    function resetAllExploreFilters() {
      exploreState.region = 'all';
      if (searchInput) searchInput.value = '';
      regionBtns.forEach(b => {
        const isAll = b.getAttribute('data-region') === 'all';
        b.classList.toggle('active', isAll);
        b.setAttribute('aria-pressed', isAll ? 'true' : 'false');
      });
      updateRegionSlider();
      filterDestinationCards();
      renderExplorePlaces();
      triggerRegionTransition();
    }

    const discoverSearchBar = (searchInput && window.YatraSearchBar)
      ? window.YatraSearchBar.enhance(searchInput, {
          collapsedByDefault: true,
          width: '280px',
          label: 'Search destinations and places',
          onFilter: () => {
            filterDestinationCards();
            renderExplorePlaces();
            const visibleDests = Array.from(destCards).filter(c => c.style.display !== 'none').length;
            const visiblePlaces = placesListEl ? placesListEl.querySelectorAll('.explore-place-card').length : 0;
            return visibleDests + visiblePlaces;
          }
        })
      : null;
    if (discoverSearchBar) window.__yatraExploreSearchBar = discoverSearchBar;

    if (searchInput && !discoverSearchBar) {
      searchInput.addEventListener('input', function () {
        filterDestinationCards();
        renderExplorePlaces();
      });
    }

    regionBtns.forEach(btn => {
      btn.addEventListener('click', function () {
        exploreState.region = btn.getAttribute('data-region') || 'all';
        regionBtns.forEach(b => {
          const active = b.getAttribute('data-region') === exploreState.region;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        updateRegionSlider();
        filterDestinationCards();
        renderExplorePlaces();
        triggerRegionTransition();
      });
    });

    window.addEventListener('resize', updateRegionSlider);
    document.querySelectorAll('[data-section="explore-india"]').forEach(navEl => {
      navEl.addEventListener('click', () => requestAnimationFrame(updateRegionSlider));
    });
    requestAnimationFrame(updateRegionSlider);

    if (btnClearSelected) {
      btnClearSelected.addEventListener('click', function () {
        exploreState.selectedPlaceIdsByTrip[getSelectedTripId()] = [];
        renderExplorePlaces();
        showToast('Cleared selected places.');
      });
    }

    if (btnViewItinerary) {
      btnViewItinerary.addEventListener('click', function () {
        const tripId = getSelectedTripId();
        const selectedPlaces = getSelectedPlaceIds().map(id => PLACES_CATALOG.find(p => p.id === id)).filter(Boolean);
        syncActiveTripUI(tripId);
        if (selectedPlaces.length && !state.isOffline) {
          const container = document.getElementById('activities-container');
          if (container) {
            container.innerHTML = '';
            let totalEst = 0;
            selectedPlaces.forEach((p, idx) => {
              totalEst += p.estCost || 0;
              const card = document.createElement('article');
              card.className = 'activity-card';
              card.innerHTML = `
                <div class="activity-time-col">
                  <span class="activity-time">Stop ${idx + 1}</span>
                  <span class="activity-duration">~${p.estMin} min transit</span>
                </div>
                <div class="activity-body">
                  <h4 class="activity-title">${p.name}</h4>
                  <div class="activity-location">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
                    <span>${p.location}</span>
                  </div>
                  <p class="activity-notes">${p.desc}</p>
                </div>
                <div class="activity-cost-col">
                  <span class="cost-estimate-label">Estimated Cost</span>
                  <span class="cost-estimate-val">₹${(p.estCost || 0).toLocaleString('en-IN')}</span>
                  <button class="btn-delete-item" type="button" title="Delete activity" aria-label="Delete activity">×</button>
                </div>
              `;
              container.appendChild(card);
            });
            const dayTotalBadge = document.querySelector('#section-itinerary-builder .sticker');
            if (dayTotalBadge) dayTotalBadge.textContent = `Day Est. Total: ₹${totalEst.toLocaleString('en-IN')}`;
          }
          if (typeof window.__yatraRecordActivity === 'function') {
            window.__yatraRecordActivity(`Added ${selectedPlaces.length} place(s) from Explore India`);
          }
        }
        switchSection('itinerary-builder');
      });
    }

    if (btnResetExplore) btnResetExplore.addEventListener('click', resetAllExploreFilters);
    if (btnResetPlaces) btnResetPlaces.addEventListener('click', resetAllExploreFilters);

    const modalDestDetail = document.getElementById('modal-destination-detail');
    const detailBtns = document.querySelectorAll('.btn-dest-details');
    let activeDetailDestId = null;

    function openDestinationDetail(destId) {
      const card = document.querySelector(`.destination-card[data-dest-id="${destId}"]`);
      if (!card || !modalDestDetail) return;
      activeDetailDestId = destId;
      const title = card.querySelector('.dest-name')?.textContent || 'Destination';
      const stateText = card.querySelector('.dest-state')?.textContent || '';
      const region = card.querySelector('.dest-badge-region')?.textContent || '';
      const duration = card.querySelector('.dest-duration-pill')?.textContent || '';
      const desc = card.querySelector('.dest-description')?.textContent?.trim() || '';
      const planBtn = card.querySelector('.btn-plan-from-dest');

      document.getElementById('modal-dest-title').textContent = title;
      document.getElementById('modal-dest-state').textContent = stateText;
      document.getElementById('modal-dest-region').textContent = region;
      document.getElementById('modal-dest-duration').textContent = duration;
      document.getElementById('modal-dest-desc').textContent = desc;

      const highlightsEl = document.getElementById('modal-dest-highlights');
      if (highlightsEl) {
        const places = PLACES_CATALOG.filter(p => p.destId === destId);
        highlightsEl.innerHTML = places.length
          ? places.map(p => `
            <div style="padding: 10px 12px; background: var(--color-surface-muted); border-radius: var(--radius-sm); display: flex; justify-content: space-between; align-items: flex-start; gap: 10px;">
              <div>
                <div style="font-weight: 700; font-size: 0.9rem;">${p.name}</div>
                <div style="font-size: 0.78rem; color: var(--color-text-secondary);">${p.location} • ${p.distanceKm} km (~${p.estMin} min est.)${p.rating ? ` • ★ ${p.rating.toFixed(1)} (${p.ratingSource})` : ''}</div>
              </div>
              <span style="font-weight: 800; font-size: 0.85rem; color: var(--color-brand-teal); white-space: nowrap;">Est. ₹${(p.estCost || 0).toLocaleString('en-IN')}</span>
            </div>
          `).join('')
          : '<p style="font-size: 0.85rem; color: var(--color-text-secondary);">No curated highlights listed yet.</p>';
      }

      const modalSaveBtn = document.getElementById('btn-modal-dest-save');
      if (modalSaveBtn) {
        const isSaved = state.savedDestinations.has(destId);
        modalSaveBtn.textContent = isSaved ? 'Saved ✓' : 'Save Destination';
      }

      const modalPlanBtn = document.getElementById('btn-modal-dest-plan');
      if (modalPlanBtn && planBtn) {
        modalPlanBtn.setAttribute('data-dest', planBtn.getAttribute('data-dest') || title);
      }

      openModal(modalDestDetail);
    }

    detailBtns.forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDestinationDetail(btn.getAttribute('data-dest-id'));
      });
    });

    const modalSaveBtn = document.getElementById('btn-modal-dest-save');
    if (modalSaveBtn) {
      modalSaveBtn.addEventListener('click', () => {
        if (!activeDetailDestId) return;
        const cardBtn = document.querySelector(`.btn-save-dest[data-dest-id="${activeDetailDestId}"]`);
        if (cardBtn) cardBtn.click();
        modalSaveBtn.textContent = state.savedDestinations.has(activeDetailDestId) ? 'Saved ✓' : 'Save Destination';
      });
    }

    const modalPlanBtn = document.getElementById('btn-modal-dest-plan');
    if (modalPlanBtn) {
      modalPlanBtn.addEventListener('click', () => {
        const destName = modalPlanBtn.getAttribute('data-dest') || '';
        closeAllModals();
        const modalCreateTrip = document.getElementById('modal-create-trip');
        const editIdEl = document.getElementById('trip-edit-id');
        const titleEl = document.getElementById('modal-trip-title');
        const submitEl = document.getElementById('btn-submit-trip-form');
        const destInput = document.getElementById('new-trip-destination');
        if (editIdEl) editIdEl.value = '';
        if (titleEl) titleEl.textContent = 'Create a New Trip';
        if (submitEl) submitEl.textContent = 'Create Trip Workspace';
        if (destInput) destInput.value = destName;
        openModal(modalCreateTrip);
      });
    }

    populateTargetTrips();
    filterDestinationCards();
    renderExplorePlaces();
  }

  // --- 12. My Trips: Search, Status Filters, Dynamic Cards, Details Panel & Archive ---
  function initMyTripsManager() {
    const tripsContainer = document.getElementById('trips-container');
    const searchInput = document.getElementById('trips-search-input');
    const filterTabs = document.querySelectorAll('[data-trip-filter]');
    const emptyStateEl = document.getElementById('dashboard-empty-state');
    const detailPanelEl = document.getElementById('my-trip-detail-panel');
    const detailContentEl = document.getElementById('trip-detail-content');
    const detailTabs = document.querySelectorAll('[data-detail-tab]');
    const btnDetailContinue = document.getElementById('btn-detail-continue');
    const btnDetailEdit = document.getElementById('btn-detail-edit');
    const btnDetailMap = document.getElementById('btn-detail-map');
    const btnDetailArchive = document.getElementById('btn-detail-archive');
    const btnDetailDelete = document.getElementById('btn-detail-delete');

    if (!tripsContainer || !detailPanelEl) return;

    const myTripsState = {
      filter: 'all',
      detailTab: 'itinerary'
    };

    function getTripStatus(trip) {
      if (trip.status === 'archived') return 'archived';
      if (trip.status === 'completed' || trip.status === 'past') return 'past';
      if (trip.endDate && new Date(trip.endDate) < new Date('2026-11-25')) return 'past';
      return 'upcoming';
    }

    function computeProgress(trip) {
      let score = 25;
      if (trip.startDate && trip.endDate) score += 25;
      if (trip.budget && trip.budget > 0) score += 25;
      if (localStorage.getItem(scopedStorageKey(`route_${trip.id}`)) || (!state.isAuthenticated && trip.id === 'trip-1')) score += 15;
      if (localStorage.getItem(scopedStorageKey(`offline_${trip.id}`))) score += 10;
      return Math.min(100, score);
    }

    function updateFilterCounts(activeTrips) {
      const counts = { all: activeTrips.length, upcoming: 0, past: 0, archived: 0 };
      activeTrips.forEach(t => {
        counts[getTripStatus(t)]++;
      });
      const elAll = document.getElementById('trips-count-all');
      const elUp = document.getElementById('trips-count-upcoming');
      const elPast = document.getElementById('trips-count-past');
      const elArch = document.getElementById('trips-count-archived');
      if (elAll) elAll.textContent = counts.all;
      if (elUp) elUp.textContent = counts.upcoming;
      if (elPast) elPast.textContent = counts.past;
      if (elArch) elArch.textContent = counts.archived;

      const sidebarTripsCount = document.getElementById('sidebar-trips-count');
      if (sidebarTripsCount) sidebarTripsCount.textContent = counts.all;
    }

    function renderTripDetailPanel() {
      const isEmptySim = state.uiMode === 'empty';
      const trip = isEmptySim ? null : (state.trips.find(t => t.id === state.activeTripId) || state.trips[0]);
      if (!trip) {
        detailPanelEl.style.display = 'none';
        return;
      }

      detailPanelEl.style.display = 'block';
      const status = getTripStatus(trip);
      const progress = computeProgress(trip);
      const hasRecords = (trip.spent && trip.spent > 0) || (trip.bookingsCount && trip.bookingsCount > 0);

      document.getElementById('trip-detail-status').textContent = status === 'archived' ? 'Archived' : (status === 'past' ? 'Completed' : 'Upcoming');
      document.getElementById('trip-detail-name').textContent = trip.name;
      document.getElementById('trip-detail-meta').textContent = `${trip.destination} • ${trip.startDate ? formatDateDDMMYY(trip.startDate) : 'Dates TBD'} – ${trip.endDate ? formatDateDDMMYY(trip.endDate) : 'TBD'} • ${trip.travelers || 1} Travelers`;
      document.getElementById('trip-detail-budget').textContent = `₹${(trip.budget || 0).toLocaleString('en-IN')}`;
      document.getElementById('trip-detail-spent').textContent = `₹${(trip.spent || 0).toLocaleString('en-IN')}`;
      document.getElementById('trip-detail-progress').textContent = `${progress}%`;
      document.getElementById('trip-detail-history-note').textContent = hasRecords
        ? 'Has booking/expense records • Archive preserves history'
        : 'Can be archived anytime';

      if (btnDetailArchive) {
        btnDetailArchive.textContent = status === 'archived' ? 'Restore Trip' : 'Archive Trip';
      }
      if (btnDetailDelete) {
        const isOwner = !trip.role || String(trip.role).toLowerCase() === 'owner';
        btnDetailDelete.style.display = isOwner ? 'inline-flex' : 'none';
      }

      if (!detailContentEl) return;
      if (myTripsState.detailTab === 'itinerary') {
        const items = Array.from(document.querySelectorAll('#activities-container .activity-card'));
        const previewHtml = items.slice(0, 3).map((el, i) => `
          <div style="padding: 8px 12px; background: var(--color-surface-muted); border-radius: var(--radius-sm); display: flex; justify-content: space-between; gap: 8px;">
            <span><strong>${i + 1}. ${el.querySelector('.activity-title')?.textContent || 'Activity'}</strong></span>
            <span style="font-size: 0.8125rem; color: var(--color-brand-teal); font-weight: 700;">${el.querySelector('.cost-estimate-val')?.textContent || 'Est. ₹0'}</span>
          </div>
        `).join('');
        detailContentEl.innerHTML = `
          <div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px;">
            ${previewHtml || '<p style="font-size: 0.875rem; color: var(--color-text-secondary);">No itinerary activities plotted yet.</p>'}
          </div>
          <button type="button" class="btn btn-secondary btn-jump-itinerary" style="min-height: 40px; font-size: 0.8125rem;">Open Full Itinerary Builder →</button>
        `;
        detailContentEl.querySelector('.btn-jump-itinerary').addEventListener('click', () => switchSection('itinerary-builder'));
      } else if (myTripsState.detailTab === 'bookings') {
        let flightBookings = [];
        try {
          flightBookings = JSON.parse(localStorage.getItem('yatra_flight_bookings_v1') || '[]');
        } catch (_) {
          flightBookings = [];
        }
        const listHtml = flightBookings.slice(0, 3).map(b => {
          const fl = (b.flights && b.flights[0]) || {};
          return `
            <div style="padding: 8px 12px; background: var(--color-surface-muted); border-radius: var(--radius-sm); display: flex; justify-content: space-between; gap: 8px;">
              <span><strong>${fl.from || ''} → ${fl.to || ''} (${b.pnr || ''})</strong></span>
              <span style="font-size: 0.8125rem; font-weight: 700;">${b.status || 'Confirmed'}</span>
            </div>
          `;
        }).join('');
        detailContentEl.innerHTML = `
          <div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px;">
            ${listHtml || '<p style="font-size: 0.875rem; color: var(--color-text-secondary);">No bookings yet.</p>'}
          </div>
          <button type="button" class="btn btn-secondary btn-jump-bookings" style="min-height: 40px; font-size: 0.8125rem;">Open Bookings →</button>
        `;
        detailContentEl.querySelector('.btn-jump-bookings').addEventListener('click', () => switchSection('bookings'));
      } else if (myTripsState.detailTab === 'notes') {
        if (myTripsState.notesHandle && typeof myTripsState.notesHandle.destroy === 'function') {
          myTripsState.notesHandle.destroy();
        }
        if (window.YatraPersonalNotes) {
          myTripsState.notesHandle = window.YatraPersonalNotes.mount(detailContentEl, {
            tripId: trip.id,
            tripType: trip.tripType || 'planner',
            onCountChanged: (tId, cnt) => {
              state.noteCountsByTripId = state.noteCountsByTripId || {};
              state.noteCountsByTripId[tId] = cnt;
              renderMyTrips();
            }
          });
        } else {
          detailContentEl.innerHTML = '<p style="font-size:0.875rem;">Personal Notes module unavailable.</p>';
        }
      } else {
        const rem = Math.max(0, (trip.budget || 0) - (trip.spent || 0));
        detailContentEl.innerHTML = `
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-bottom: 12px;">
            <div style="padding: 10px; background: var(--color-surface-muted); border-radius: var(--radius-sm);">
              <div class="stat-item-label">Budget</div>
              <strong>₹${(trip.budget || 0).toLocaleString('en-IN')}</strong>
            </div>
            <div style="padding: 10px; background: var(--color-surface-muted); border-radius: var(--radius-sm);">
              <div class="stat-item-label">Actual Spent</div>
              <strong style="color: var(--color-brand-teal);">₹${(trip.spent || 0).toLocaleString('en-IN')}</strong>
            </div>
            <div style="padding: 10px; background: var(--color-surface-muted); border-radius: var(--radius-sm);">
              <div class="stat-item-label">Remaining</div>
              <strong>₹${rem.toLocaleString('en-IN')}</strong>
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-jump-expenses" style="min-height: 40px; font-size: 0.8125rem;">Open INR Expense Ledger →</button>
        `;
        detailContentEl.querySelector('.btn-jump-expenses').addEventListener('click', () => switchSection('expenses'));
      }
    }

    function renderMyTrips() {
      const isEmptySim = state.uiMode === 'empty';
      const activeTrips = isEmptySim ? [] : state.trips;
      updateFilterCounts(activeTrips);

      const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
      const filtered = activeTrips.filter(trip => {
        const status = getTripStatus(trip);
        const matchesFilter = myTripsState.filter === 'all' || status === myTripsState.filter;
        const matchesQuery = !query || `${trip.name} ${trip.destination}`.toLowerCase().includes(query);
        return matchesFilter && matchesQuery;
      });

      tripsContainer.innerHTML = '';
      if (!filtered.length) {
        tripsContainer.style.display = 'none';
        if (emptyStateEl) emptyStateEl.style.display = 'block';
        renderTripDetailPanel();
        return;
      }

      tripsContainer.style.display = 'grid';
      if (emptyStateEl) emptyStateEl.style.display = 'none';

      filtered.forEach((trip, idx) => {
        const status = getTripStatus(trip);
        const progress = computeProgress(trip);
        const isSelected = trip.id === state.activeTripId;
        const bannerImg = idx % 2 === 0
          ? 'assets/destinations/jaipur-hero.webp'
          : 'assets/trips/amber-fort-banner.webp';
        const statusLabel = status === 'archived' ? 'Archived' : (status === 'past' ? 'Completed' : 'Upcoming');
        const statusIcon = status === 'archived'
          ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><polyline points="21 8 21 21 3 21 3 8"></polyline><rect x="1" y="3" width="22" height="5"></rect></svg>'
          : (status === 'past'
              ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>'
              : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>');
        const card = document.createElement('article');
        card.className = `trip-summary-card${isSelected ? ' selected-trip' : ''}`;
        card.setAttribute('data-trip-id', trip.id);
        card.setAttribute('data-theme', trip.theme || 'rajasthan');
        card.innerHTML = `
          <div class="trip-card-banner" style="background-image: url('${bannerImg}');">
            <div class="trip-card-banner-badges">
              ${(state.noteCountsByTripId && state.noteCountsByTripId[trip.id] > 0)
                ? `<span class="trip-status-chip" title="Private personal notes">📝 ${state.noteCountsByTripId[trip.id]} note${state.noteCountsByTripId[trip.id] === 1 ? '' : 's'}</span>`
                : ''}
              <span class="trip-status-chip">${statusIcon}<span>${statusLabel}</span></span>
            </div>
          </div>
          <div class="trip-card-body">
            <div class="trip-card-header">
              <div>
                <h3 class="trip-card-name">${trip.name}</h3>
                <div class="trip-card-dest">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                  <span>${trip.destination} • ${trip.startDate ? formatDateDDMMYY(trip.startDate) : 'TBD'} – ${trip.endDate ? formatDateDDMMYY(trip.endDate) : 'TBD'}</span>
                </div>
              </div>
            </div>
            <div class="trip-stats-grid">
              <div>
                <div class="stat-item-label">Budget</div>
                <div class="stat-item-val">₹${(trip.budget || 0).toLocaleString('en-IN')}</div>
              </div>
              <div>
                <div class="stat-item-label">Actual Spent</div>
                <div class="stat-item-val" style="color: #0f5c43;">₹${(trip.spent || 0).toLocaleString('en-IN')}</div>
              </div>
              <div>
                <div class="stat-item-label">Travelers</div>
                <div class="stat-item-val">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>
                  <span>${trip.travelers || 1} People</span>
                </div>
              </div>
              <div>
                <div class="stat-item-label">Progress</div>
                <div class="stat-item-val">
                  <span class="trip-progress-ring" style="background: conic-gradient(#126146 ${progress}%, #dcd6c8 0);" aria-hidden="true"></span>
                  <span>${progress}%</span>
                </div>
              </div>
              <svg class="trip-stats-watermark" viewBox="0 0 80 80" fill="currentColor" aria-hidden="true">
                <path d="M40 8 C30 16 24 26 24 34 L56 34 C56 26 50 16 40 8 Z M18 36 L62 36 L62 40 L18 40 Z M24 40 L24 72 L34 72 L34 52 Q40 44 46 52 L46 72 L56 72 L56 40 Z"/>
              </svg>
            </div>
            <div class="dash-progress-track" style="margin-bottom: 8px;" aria-label="Progress ${progress}%">
              <div class="dash-progress-fill" style="width: ${progress}%;"></div>
            </div>
            <div class="trip-card-footer">
              <span class="trip-card-role">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                <span>Role: ${trip.role || 'Owner'}</span>
              </span>
              <button type="button" class="btn btn-secondary btn-open-plan">Select &amp; View →</button>
            </div>
          </div>
        `;

        card.addEventListener('click', function () {
          syncActiveTripUI(trip.id);
          renderMyTrips();
        });
        tripsContainer.appendChild(card);
      });

      renderTripDetailPanel();
    }

    const tripsSearchBar = (searchInput && window.YatraSearchBar)
      ? window.YatraSearchBar.enhance(searchInput, {
          collapsedByDefault: true,
          width: '260px',
          label: 'Search trips',
          onFilter: () => {
            renderMyTrips();
            return tripsContainer ? tripsContainer.querySelectorAll('.trip-summary-card').length : 0;
          }
        })
      : null;

    if (searchInput && !tripsSearchBar) searchInput.addEventListener('input', renderMyTrips);

    filterTabs.forEach(tab => {
      tab.addEventListener('click', function () {
        myTripsState.filter = tab.getAttribute('data-trip-filter') || 'all';
        filterTabs.forEach(t => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderMyTrips();
      });
    });

    if (btnDetailDelete) {
      btnDetailDelete.addEventListener('click', async function () {
        if (state.isOffline) {
          showToast('Offline Mode: Deleting a trip requires internet connectivity.');
          return;
        }
        const trip = state.trips.find(t => t.id === state.activeTripId);
        if (!trip) return;
        const confirmed = confirm(
          `Permanently delete "${trip.name}"?\n\nThis will permanently remove its itinerary, stops, booking notes, expenses, and trip-specific activity. This action cannot be undone.`
        );
        if (!confirmed) return;

        btnDetailDelete.disabled = true;
        try {
          if (state.isAuthenticated) {
            await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}`, { method: 'DELETE' });
          }

          state.trips = state.trips.filter(t => t.id !== trip.id);
          state.itineraryItems = (state.itineraryItems || []).filter(it => it.tripId !== trip.id);
          state.bookingNotes = (state.bookingNotes || []).filter(b => b.tripId !== trip.id);
          state.recentActivity = (state.recentActivity || []).filter(a => a.tripId !== trip.id);
          state.reviews = (state.reviews || []).map(r => (r.tripId === trip.id ? Object.assign({}, r, { tripId: null }) : r));

          try {
            localStorage.removeItem(scopedStorageKey(`offline_${trip.id}`));
            localStorage.removeItem(scopedStorageKey(`route_${trip.id}`));
          } catch {
            // Ignore storage errors
          }

          if (typeof window.__yatraRemoveTripExpenses === 'function') {
            window.__yatraRemoveTripExpenses(trip.id);
          }

          const nextTrip = state.trips[0] || null;
          state.activeTripId = nextTrip ? nextTrip.id : null;
          if (nextTrip) {
            syncActiveTripUI(nextTrip.id);
          } else {
            renderActiveTripItineraryList(null);
          }

          renderMyTrips();
          if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
          if (typeof window.__yatraRenderAchievements === 'function') window.__yatraRenderAchievements();
          if (typeof window.__yatraRenderReviews === 'function') window.__yatraRenderReviews();
          showToast(`Deleted "${trip.name}" and its associated records.`);
        } catch (err) {
          showToast(err.message || 'Could not delete trip. Your trip was preserved.');
        } finally {
          btnDetailDelete.disabled = false;
        }
      });
    }

    const btnDetailExport = document.getElementById('btn-detail-export');
    if (btnDetailExport) {
      btnDetailExport.addEventListener('click', () => {
        const trip = state.trips.find(t => t.id === state.activeTripId);
        if (!trip) return;
        openShareDialog(trip, btnDetailExport, { showJsonExport: true });
      });
    }

    function getSelectedItineraryPayload(trip) {
      if (!trip) return { optionTitle: '', stops: [] };
      const sel = typeof window.__yatraGetSelectedItineraryExport === 'function'
        ? window.__yatraGetSelectedItineraryExport()
        : null;
      if (sel && Array.isArray(sel.stops) && sel.stops.length > 0) {
        return { optionTitle: sel.optionTitle || '', stops: sel.stops };
      }
      const d1Items = (state.itineraryItems || []).filter(it => it.tripId === trip.id);
      if (d1Items.length > 0) {
        return { optionTitle: trip.selectedRouteSummary || 'Saved Itinerary', stops: d1Items };
      }
      return { optionTitle: trip.selectedRouteSummary || 'Saved Itinerary', stops: Array.isArray(trip.stops) ? trip.stops : [] };
    }

    function getTripItineraryStops(trip) {
      return getSelectedItineraryPayload(trip).stops;
    }

    function buildItineraryPdfBlob(trip, stops, optionTitle = '') {
      const toAscii = (str) => String(str || '')
        .replace(/₹/g, 'INR ')
        .replace(/–|—/g, '-')
        .replace(/→/g, '->')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const escPdf = (str) => toAscii(str)
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
      const wrapText = (str, maxChars = 76) => {
        const words = toAscii(str).split(' ').filter(Boolean);
        const lines = [];
        let cur = '';
        for (const w of words) {
          if ((cur + ' ' + w).trim().length <= maxChars) {
            cur = (cur + ' ' + w).trim();
          } else {
            if (cur) lines.push(cur);
            cur = w.length > maxChars ? w.slice(0, maxChars) : w;
          }
        }
        if (cur) lines.push(cur);
        return lines.length ? lines : [''];
      };

      const pages = [];
      let ops = [];
      let y = 780;

      const startPage = (isFirst) => {
        ops = [];
        if (isFirst) {
          ops.push('0.063 0.216 0.157 rg 40 742 515 62 re f');
          ops.push('0.961 0.620 0.043 rg 40 738 515 4 re f');
          ops.push('BT /F2 18 Tf 1 1 1 rg 56 776 Td (YatraSathi - Trip Itinerary) Tj ET');
          const sub = `${trip.name || 'YatraSathi Trip'} | ${trip.destination || 'India'}`;
          ops.push(`BT /F1 10.5 Tf 0.90 0.96 0.93 rg 56 756 Td (${escPdf(sub)}) Tj ET`);
          y = 716;
          const metaLine = `Dates: ${trip.startDate ? formatDateDDMMYY(trip.startDate) : 'Flexible'}${trip.endDate && trip.endDate !== trip.startDate ? ' to ' + formatDateDDMMYY(trip.endDate) : ''}   |   Travellers: ${Number(trip.travelers || 2)}${optionTitle ? '   |   Selected: ' + optionTitle : ''}`;
          ops.push(`BT /F2 9.5 Tf 0.21 0.29 0.26 rg 44 ${y} Td (${escPdf(metaLine)}) Tj ET`);
          y -= 22;
          ops.push('0.88 0.85 0.78 RG 1 w 44 ' + (y + 8) + ' m 551 ' + (y + 8) + ' l S');
          y -= 10;
        } else {
          ops.push('0.063 0.216 0.157 rg 40 792 515 24 re f');
          ops.push(`BT /F2 10 Tf 1 1 1 rg 52 800 Td (YatraSathi - ${escPdf(trip.name || 'Trip Itinerary')} (continued)) Tj ET`);
          y = 764;
        }
      };

      const ensureSpace = (needed) => {
        if (y - needed < 54) {
          pages.push(ops.join('\n'));
          startPage(false);
        }
      };

      startPage(true);

      const byDay = new Map();
      stops.forEach((s) => {
        const k = s.dayKey || (s.day ? `Day ${s.day}` : 'Day 1');
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(s);
      });

      byDay.forEach((dayStops, dayKey) => {
        ensureSpace(44);
        ops.push(`0.94 0.96 0.95 rg 44 ${y - 6} 507 22 re f`);
        ops.push(`BT /F2 11.5 Tf 0.063 0.216 0.157 rg 52 ${y} Td (${escPdf(dayKey)}) Tj ET`);
        y -= 26;

        dayStops.forEach((s, idx) => {
          const titleLine = `${idx + 1}. ${s.timeLabel || s.time ? `[${s.timeLabel || s.time}] ` : ''}${s.title || s.name || 'Stop'}`;
          const locLine = s.location ? `Location: ${s.location}` : '';
          const notesLines = s.notes ? wrapText(`Notes: ${s.notes}`, 78) : [];
          const blockH = 18 + (locLine ? 14 : 0) + (notesLines.length * 13) + 8;
          ensureSpace(blockH);

          ops.push(`BT /F2 10.5 Tf 0.09 0.13 0.12 rg 52 ${y} Td (${escPdf(titleLine)}) Tj ET`);
          y -= 14;
          if (locLine) {
            ops.push(`BT /F1 9.5 Tf 0.06 0.42 0.34 rg 64 ${y} Td (${escPdf(locLine)}) Tj ET`);
            y -= 13;
          }
          notesLines.forEach((nl) => {
            ops.push(`BT /F1 9 Tf 0.30 0.36 0.34 rg 64 ${y} Td (${escPdf(nl)}) Tj ET`);
            y -= 12;
          });
          y -= 6;
        });
        y -= 6;
      });

      pages.push(ops.join('\n'));

      const objects = [];
      const addObj = (body) => { objects.push(body); return objects.length; };
      const f1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
      const f2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
      const pagesId = addObj('');
      const pageIds = [];
      pages.forEach((streamText) => {
        const contentId = addObj(`<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`);
        const pId = addObj(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R >> >> /Contents ${contentId} 0 R >>`);
        pageIds.push(pId);
      });
      objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
      const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

      let pdf = '%PDF-1.4\n';
      const offsets = [0];
      objects.forEach((body, idx) => {
        offsets.push(pdf.length);
        pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
      });
      const xrefPos = pdf.length;
      pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i < offsets.length; i++) {
        pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
      }
      pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

      return new Blob([pdf], { type: 'application/pdf' });
    }

    function getPdfFilename(trip) {
      const slug = String(trip?.name || 'yatrasathi-itinerary')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'yatrasathi-itinerary';
      return `${slug}-itinerary.pdf`;
    }

    function triggerPdfDownload(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    const btnItineraryDownload = document.getElementById('btn-itinerary-download');
    if (btnItineraryDownload) {
      btnItineraryDownload.addEventListener('click', () => {
        const trip = state.trips.find(t => t.id === state.activeTripId);
        const { optionTitle, stops } = getSelectedItineraryPayload(trip);
        if (!trip || stops.length === 0) {
          showToast('Select or generate an itinerary first.');
          return;
        }
        const pdfBlob = buildItineraryPdfBlob(trip, stops, optionTitle);
        const filename = getPdfFilename(trip);
        triggerPdfDownload(pdfBlob, filename);
        showToast(`Downloaded PDF (${optionTitle || 'Selected Itinerary'}).`);
      });
    }

    const btnItineraryShare = document.getElementById('btn-itinerary-share');
    if (btnItineraryShare) {
      btnItineraryShare.addEventListener('click', async () => {
        const trip = state.trips.find(t => t.id === state.activeTripId);
        const { optionTitle, stops } = getSelectedItineraryPayload(trip);
        if (!trip || stops.length === 0) {
          showToast('Select or generate an itinerary first.');
          return;
        }
        const pdfBlob = buildItineraryPdfBlob(trip, stops, optionTitle);
        const filename = getPdfFilename(trip);
        try {
          const pdfFile = new File([pdfBlob], filename, { type: 'application/pdf' });
          if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ files: [pdfFile] }))) {
            await navigator.share({
              title: `${trip.name || 'YatraSathi Trip'} Itinerary`,
              text: `YatraSathi PDF Itinerary (${optionTitle || 'Selected Plan'})`,
              files: [pdfFile]
            });
            showToast('Shared itinerary PDF.');
            return;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
        triggerPdfDownload(pdfBlob, filename);
        showToast('PDF downloaded (direct file share is unavailable in this browser).');
      });
    }

    function formatItineraryAsText(trip, notesList = []) {
      const stops = getTripItineraryStops(trip);
      const lines = [
        `${trip.name || 'YatraSathi Trip'} (${trip.destination || 'India'})`,
        trip.startDate ? `Dates: ${formatDateDDMMYY(trip.startDate)}${trip.endDate ? ' to ' + formatDateDDMMYY(trip.endDate) : ''}` : 'Dates: Flexible',
        `Travellers: ${trip.travelers || 2}`,
        trip.selectedRouteSummary ? `Selected Route: ${trip.selectedRouteSummary}` : '',
        ''
      ].filter((v, i, a) => v !== '' || i === a.length - 1);
      const byDay = new Map();
      stops.forEach(s => {
        const k = s.dayKey || 'Day 1';
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(s);
      });
      byDay.forEach((dayStops, dayKey) => {
        lines.push(`--- ${dayKey} ---`);
        dayStops.forEach((s, i) => {
          const timePart = s.timeLabel ? `[${s.timeLabel}] ` : '';
          const locPart = s.location ? ` (${s.location})` : '';
          lines.push(`${i + 1}. ${timePart}${s.title || 'Stop'}${locPart}`);
        });
        lines.push('');
      });
      if (Array.isArray(notesList) && notesList.length > 0) {
        lines.push('--- Personal Notes ---');
        notesList.forEach(n => {
          lines.push(`* ${n.title || 'Note'}: ${n.body || ''}`);
        });
        lines.push('');
      }
      lines.push('Planned with YatraSathi');
      return lines.join('\n');
    }

    function buildItineraryIcs(trip) {
      const stops = getTripItineraryStops(trip);
      const baseDate = trip.startDate && /^\d{4}-\d{2}-\d{2}$/.test(trip.startDate)
        ? new Date(`${trip.startDate}T09:00:00`)
        : new Date(Date.now() + 86400000);
      const pad2 = n => String(n).padStart(2, '0');
      const toIcsDate = d => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}T${pad2(d.getHours())}${pad2(d.getMinutes())}00`;
      const escIcs = str => String(str || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

      const events = stops.map((s, idx) => {
        const dayMatch = String(s.dayKey || '').match(/(\d+)/);
        const dayOffset = dayMatch ? Math.max(0, Number(dayMatch[1]) - 1) : 0;
        const start = new Date(baseDate.getTime() + dayOffset * 86400000);
        const timeMatch = String(s.timeLabel || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
        if (timeMatch) {
          let hr = Number(timeMatch[1]);
          const min = Number(timeMatch[2]);
          const ampm = (timeMatch[3] || '').toUpperCase();
          if (ampm === 'PM' && hr < 12) hr += 12;
          if (ampm === 'AM' && hr === 12) hr = 0;
          start.setHours(hr, min, 0, 0);
        } else {
          start.setHours(9 + (idx % 6) * 2, 0, 0, 0);
        }
        const end = new Date(start.getTime() + 90 * 60000);
        return [
          'BEGIN:VEVENT',
          `UID:${trip.id || 'trip'}-${idx}@yatrasathi.app`,
          `DTSTAMP:${toIcsDate(new Date())}`,
          `DTSTART:${toIcsDate(start)}`,
          `DTEND:${toIcsDate(end)}`,
          `SUMMARY:${escIcs(s.title || 'Itinerary Stop')}`,
          s.location ? `LOCATION:${escIcs(s.location)}` : '',
          `DESCRIPTION:${escIcs(`${trip.name || ''} - ${s.dayKey || 'Day 1'}${trip.selectedRouteSummary ? ` (${trip.selectedRouteSummary})` : ''}`)}`,
          'END:VEVENT'
        ].filter(Boolean).join('\r\n');
      });

      return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//YatraSathi//Itinerary Builder//EN',
        'CALSCALE:GREGORIAN',
        ...events,
        'END:VCALENDAR'
      ].join('\r\n');
    }

    function escHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function openBrandedItineraryPdf(trip, notesList = []) {
      const stops = getTripItineraryStops(trip);
      const byDay = new Map();
      stops.forEach(s => {
        const k = s.dayKey || 'Day 1';
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(s);
      });
      const daysMarkup = Array.from(byDay.entries()).map(([dayKey, dayStops]) => {
        const rows = dayStops.map(s => `
          <div class="stop-row">
            <div class="stop-time">${escHtml(s.timeLabel || 'Flexible')}${s.durationLabel ? ` · ${escHtml(s.durationLabel)}` : ''}</div>
            <div class="stop-title">${escHtml(s.title || 'Stop')}</div>
            ${s.location ? `<div class="stop-loc">${escHtml(s.location)}</div>` : ''}
          </div>
        `).join('');
        return `<section class="day-box"><h2>${escHtml(dayKey)}</h2>${rows}</section>`;
      }).join('');

      const win = window.open('', '_blank', 'width=860,height=720');
      if (!win) {
        showToast('Please allow pop-ups to export the branded PDF.');
        return;
      }
      win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escHtml(trip.name || 'Itinerary')} — YatraSathi PDF</title>
  <style>
    body { font-family: 'Plus Jakarta Sans', system-ui, sans-serif; margin: 0; padding: 32px; background: #FFFBF2; color: #111827; }
    .hdr { border-bottom: 3px solid #EA580C; padding-bottom: 14px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; }
    .brand { font-family: Georgia, serif; font-size: 1.5rem; font-weight: 800; color: #EA580C; }
    .trip-title { font-size: 1.65rem; font-weight: 800; margin: 0 0 6px; }
    .meta { color: #4B5563; font-size: 0.92rem; margin-bottom: 22px; }
    .day-box { background: #FFFFFF; border: 2px solid #111827; border-radius: 12px; padding: 16px; margin-bottom: 14px; break-inside: avoid; }
    .day-box h2 { margin: 0 0 10px; font-size: 1.1rem; color: #EA580C; border-bottom: 1px dashed #E5E7EB; padding-bottom: 6px; }
    .stop-row { padding: 8px 0 8px 12px; border-left: 3px solid #EA580C; margin-bottom: 6px; }
    .stop-time { font-size: 0.78rem; font-weight: 700; color: #6B7280; text-transform: uppercase; }
    .stop-title { font-weight: 700; font-size: 1rem; }
    .stop-loc { font-size: 0.86rem; color: #4B5563; }
    .ftr { margin-top: 24px; font-size: 0.8rem; color: #6B7280; text-align: center; }
    @media print { body { background: #FFFFFF; padding: 16px; } }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="brand">YatraSathi</div>
    <div style="font-size:0.82rem;font-weight:700;color:#9A3412;">Official Trip Itinerary</div>
  </div>
  <h1 class="trip-title">${escHtml(trip.name || 'Trip Itinerary')}</h1>
  <div class="meta">Destination: ${escHtml(trip.destination || 'India')} · Dates: ${escHtml(trip.startDate ? formatDateDDMMYY(trip.startDate) : 'Flexible')}${trip.endDate ? ` to ${escHtml(formatDateDDMMYY(trip.endDate))}` : ''} · Travellers: ${Number(trip.travelers || 2)}${trip.selectedRouteSummary ? ` · Route: ${escHtml(trip.selectedRouteSummary)}` : ''}</div>
  ${daysMarkup}
  ${Array.isArray(notesList) && notesList.length > 0 ? `<section class="day-box"><h2>Personal Notes</h2>${notesList.map(n => `<div class="stop-row"><div class="stop-title">${escHtml(n.title || 'Note')}</div><div class="stop-loc">${escHtml(n.body || '')}</div></div>`).join('')}</section>` : ''}
  <div class="ftr">Generated with YatraSathi${Array.isArray(notesList) && notesList.length > 0 ? ' · Includes your personal notes' : ' · Private personal notes excluded'}</div>
  <script>window.addEventListener('load', () => { setTimeout(() => window.print(), 200); });</script>
</body>
</html>`);
      win.document.close();
    }

    async function fetchPersonalNotesIfChecked(tripId, includeChecked) {
      if (!includeChecked || !state.isAuthenticated) return [];
      try {
        const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(tripId)}/export?includeNotes=1`);
        return Array.isArray(res.personalNotes) ? res.personalNotes : [];
      } catch {
        return [];
      }
    }

    function openDownloadMenu(trip, triggerBtn) {
      const existing = document.getElementById('ys-dl-menu');
      if (existing) {
        existing.remove();
        if (triggerBtn) triggerBtn.setAttribute('aria-expanded', 'false');
        return;
      }
      const host = triggerBtn?.parentElement || document.body;
      const menu = document.createElement('div');
      menu.id = 'ys-dl-menu';
      menu.className = 'ys-dl-menu';
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-labelledby', triggerBtn?.id || 'btn-itinerary-download');
      menu.innerHTML = `
        <div style="font-weight:800;font-size:0.86rem;color:var(--color-brand-ink);">Download Itinerary</div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.82rem;font-weight:600;cursor:pointer;padding:4px 0;">
          <input type="checkbox" id="ys-dl-include-notes">
          <span>Include my notes</span>
        </label>
        <button type="button" role="menuitem" class="btn btn-primary ys-dl-menu-item" id="ys-dl-pdf">Download PDF</button>
        <button type="button" role="menuitem" class="btn btn-secondary ys-dl-menu-item" id="ys-dl-ics">Calendar (.ics)</button>
        <button type="button" role="menuitem" class="btn btn-secondary ys-dl-menu-item" id="ys-dl-txt">Text File (.txt)</button>
      `;
      host.appendChild(menu);
      if (triggerBtn) triggerBtn.setAttribute('aria-expanded', 'true');

      const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
      items[0]?.focus();

      const closeMenu = (restoreFocus = false) => {
        menu.remove();
        document.removeEventListener('click', onDocClick, true);
        if (triggerBtn) {
          triggerBtn.setAttribute('aria-expanded', 'false');
          if (restoreFocus) triggerBtn.focus();
        }
      };
      const onDocClick = e => {
        if (!menu.contains(e.target) && e.target !== triggerBtn && !triggerBtn?.contains(e.target)) {
          closeMenu(false);
        }
      };
      setTimeout(() => document.addEventListener('click', onDocClick, true), 0);

      menu.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeMenu(true);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const cur = items.indexOf(document.activeElement);
          const next = e.key === 'ArrowDown'
            ? (cur + 1) % items.length
            : (cur - 1 + items.length) % items.length;
          items[next]?.focus();
        }
      });

      menu.querySelector('#ys-dl-pdf').addEventListener('click', async () => {
        const inc = Boolean(menu.querySelector('#ys-dl-include-notes')?.checked);
        const notesList = await fetchPersonalNotesIfChecked(trip.id, inc);
        closeMenu(true);
        openBrandedItineraryPdf(trip, notesList);
      });

      menu.querySelector('#ys-dl-ics').addEventListener('click', () => {
        const ics = buildItineraryIcs(trip);
        const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(trip.name || 'itinerary').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.ics`;
        a.click();
        URL.revokeObjectURL(url);
        closeMenu(true);
        showToast('Downloaded calendar (.ics) file.');
      });

      menu.querySelector('#ys-dl-txt').addEventListener('click', async () => {
        const inc = Boolean(menu.querySelector('#ys-dl-include-notes')?.checked);
        const notesList = await fetchPersonalNotesIfChecked(trip.id, inc);
        const txt = formatItineraryAsText(trip, notesList);
        const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(trip.name || 'itinerary').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.txt`;
        a.click();
        URL.revokeObjectURL(url);
        closeMenu(true);
        showToast('Downloaded text (.txt) file.');
      });
    }

    function openShareDialog(trip, triggerBtn, opts = {}) {
      let bd = document.getElementById('ys-export-modal-bd');
      if (!bd) {
        bd = document.createElement('div');
        bd.id = 'ys-export-modal-bd';
        bd.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:500;';
        document.body.appendChild(bd);
      }
      if (triggerBtn) triggerBtn.setAttribute('aria-expanded', 'true');
      const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
      bd.innerHTML = `
        <div role="dialog" aria-modal="true" aria-labelledby="ys-exp-title" style="width:min(540px,100%);max-height:90vh;overflow-y:auto;background:var(--color-surface-default);border:2px solid var(--color-brand-ink);box-shadow:var(--shadow-sticker);border-radius:var(--radius-lg);padding:20px;display:flex;flex-direction:column;gap:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
            <h3 id="ys-exp-title" style="margin:0;font-family:var(--font-display);">Share Itinerary</h3>
            <button type="button" class="btn btn-secondary" id="ys-exp-close" style="min-height:32px;padding:4px 10px;">Close</button>
          </div>
          <p style="margin:0;font-size:0.85rem;color:var(--color-text-secondary);">
            Shared links show only your itinerary — never personal details, booking IDs, payment data, or personal notes.
          </p>

          <div style="display:flex;flex-direction:column;gap:10px;">
            <div style="font-weight:700;font-size:0.92rem;">Shareable Link</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <input type="text" id="ys-ds-link-label" class="modal-input" placeholder="Optional label (e.g. Family)" style="flex:1;min-width:140px;min-height:38px;" maxlength="60">
              <select id="ys-ds-link-expiry" class="modal-input" style="width:auto;min-height:38px;" aria-label="Link expiry">
                <option value="0">Never expires</option>
                <option value="1">Expires in 24h</option>
                <option value="7" selected>Expires in 7 days</option>
                <option value="30">Expires in 30 days</option>
              </select>
              <button type="button" class="btn btn-primary" id="ys-ds-create-link" style="min-height:38px;">Create &amp; Copy Link</button>
            </div>
            <div id="ys-ds-links-list" style="display:flex;flex-direction:column;gap:8px;font-size:0.84rem;" aria-live="polite">
              <span style="color:var(--color-text-secondary);">Loading active links...</span>
            </div>
          </div>

          <div style="border-top:1px solid var(--color-border-subtle);padding-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span style="font-weight:700;font-size:0.88rem;margin-right:auto;">Quick Share:</span>
            <button type="button" class="btn btn-secondary" id="ys-ds-copy-text" style="min-height:36px;">Copy Text</button>
            <button type="button" class="btn btn-secondary" id="ys-ds-whatsapp" style="min-height:36px;">WhatsApp</button>
            <button type="button" class="btn btn-secondary" id="ys-ds-email" style="min-height:36px;">Email</button>
            ${canWebShare ? '<button type="button" class="btn btn-secondary" id="ys-ds-webshare" style="min-height:36px;">More Options</button>' : ''}
          </div>

          ${opts.showJsonExport ? `
          <div style="border-top:1px solid var(--color-border-subtle);padding-top:12px;display:flex;flex-direction:column;gap:8px;">
            <label style="display:flex;align-items:center;gap:8px;font-size:0.85rem;font-weight:600;cursor:pointer;">
              <input type="checkbox" id="ys-exp-include-notes">
              <span>Include my notes (personal JSON download only)</span>
            </label>
            <button type="button" class="btn btn-secondary" id="ys-exp-dl-btn" style="align-self:flex-start;">Download Trip JSON</button>
          </div>` : ''}
        </div>
      `;
      bd.hidden = false;
      const closeBtn = bd.querySelector('#ys-exp-close');
      closeBtn?.focus();
      const closeExp = () => {
        bd.hidden = true;
        bd.innerHTML = '';
        document.removeEventListener('keydown', onEsc);
        if (triggerBtn) {
          triggerBtn.setAttribute('aria-expanded', 'false');
          triggerBtn.focus();
        }
      };
      const onEsc = e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeExp();
        }
      };
      document.addEventListener('keydown', onEsc);
      closeBtn.addEventListener('click', closeExp);

      let activeLinksCache = [];

      async function loadActiveLinks() {
        const listEl = bd.querySelector('#ys-ds-links-list');
        if (!listEl) return;
        try {
          const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}/share-links`);
          activeLinksCache = Array.isArray(res.links) ? res.links : [];
          if (activeLinksCache.length === 0) {
            listEl.innerHTML = '<span style="color:var(--color-text-secondary);">No active share links yet.</span>';
            return;
          }
          listEl.innerHTML = activeLinksCache.map(l => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1.5px solid var(--color-border-subtle);border-radius:8px;background:var(--color-surface-subtle);">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(l.label || 'Shared link')}</div>
                <div style="font-size:0.76rem;color:var(--color-text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(l.shareUrl)}</div>
                <div style="font-size:0.74rem;color:var(--color-text-secondary);">${l.expiresAt ? `Expires ${formatDateDDMMYY(l.expiresAt)}` : 'No expiry'}</div>
              </div>
              <button type="button" class="btn btn-secondary ys-ds-copy-link" data-url="${escHtml(l.shareUrl)}" style="min-height:30px;padding:3px 8px;font-size:0.78rem;">Copy</button>
              <button type="button" class="btn btn-secondary ys-ds-revoke-link" data-id="${escHtml(l.id)}" style="min-height:30px;padding:3px 8px;font-size:0.78rem;color:#B91C1C;">Revoke</button>
            </div>
          `).join('');
          listEl.querySelectorAll('.ys-ds-copy-link').forEach(btn => {
            btn.addEventListener('click', async () => {
              const u = btn.getAttribute('data-url') || '';
              await navigator.clipboard.writeText(u).catch(() => {});
              showToast('Share link copied to clipboard.');
            });
          });
          listEl.querySelectorAll('.ys-ds-revoke-link').forEach(btn => {
            btn.addEventListener('click', async () => {
              const linkId = btn.getAttribute('data-id');
              btn.disabled = true;
              try {
                await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}/share-links/${encodeURIComponent(linkId)}`, { method: 'DELETE' });
                showToast('Share link revoked.');
                await loadActiveLinks();
              } catch (err) {
                showToast(err.message || 'Could not revoke link.');
                btn.disabled = false;
              }
            });
          });
        } catch (err) {
          listEl.innerHTML = `<span style="color:#B91C1C;">${escHtml(err.message || 'Could not load links.')}</span>`;
        }
      }

      async function getOrCreateShareUrl() {
        if (activeLinksCache.length > 0) return activeLinksCache[0].shareUrl;
        const created = await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}/share-links`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expiresInDays: 7, label: 'Quick share' })
        });
        await loadActiveLinks();
        return created.link?.shareUrl || '';
      }

      loadActiveLinks();

      bd.querySelector('#ys-ds-copy-text').addEventListener('click', async () => {
        await navigator.clipboard.writeText(formatItineraryAsText(trip)).catch(() => {});
        showToast('Itinerary copied as text.');
      });

      bd.querySelector('#ys-ds-create-link').addEventListener('click', async () => {
        const btn = bd.querySelector('#ys-ds-create-link');
        const label = bd.querySelector('#ys-ds-link-label')?.value?.trim() || '';
        const days = Number(bd.querySelector('#ys-ds-link-expiry')?.value || 0);
        btn.disabled = true;
        try {
          const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}/share-links`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label, expiresInDays: days > 0 ? days : null })
          });
          if (res.link?.shareUrl) {
            await navigator.clipboard.writeText(res.link.shareUrl).catch(() => {});
          }
          showToast('Share link created and copied.');
          await loadActiveLinks();
        } catch (err) {
          showToast(err.message || 'Could not create share link.');
        } finally {
          btn.disabled = false;
        }
      });

      bd.querySelector('#ys-ds-whatsapp').addEventListener('click', async () => {
        try {
          const shareUrl = await getOrCreateShareUrl();
          const msg = `Check out our ${trip.name || 'trip'} itinerary on YatraSathi: ${shareUrl}`;
          window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
        } catch (err) {
          showToast(err.message || 'Could not prepare WhatsApp share.');
        }
      });

      bd.querySelector('#ys-ds-email').addEventListener('click', async () => {
        try {
          const shareUrl = await getOrCreateShareUrl();
          const subject = `${trip.name || 'Trip'} Itinerary — YatraSathi`;
          const body = `Here is our itinerary for ${trip.destination || 'our trip'}:\n\n${shareUrl}\n\n${formatItineraryAsText(trip)}`;
          window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        } catch (err) {
          showToast(err.message || 'Could not prepare email share.');
        }
      });

      const webShareBtn = bd.querySelector('#ys-ds-webshare');
      if (webShareBtn) {
        webShareBtn.addEventListener('click', async () => {
          try {
            const shareUrl = await getOrCreateShareUrl();
            await navigator.share({
              title: `${trip.name || 'Trip'} — YatraSathi`,
              text: `Itinerary for ${trip.destination || 'our trip'}`,
              url: shareUrl
            });
          } catch (err) {
            if (err && err.name !== 'AbortError') showToast(err.message || 'Share cancelled.');
          }
        });
      }

      const jsonDlBtn = bd.querySelector('#ys-exp-dl-btn');
      if (jsonDlBtn) {
        jsonDlBtn.addEventListener('click', async () => {
          const inc = bd.querySelector('#ys-exp-include-notes')?.checked ? '1' : '0';
          try {
            const data = await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}/export?includeNotes=${inc}`);
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${(trip.name || 'trip').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
            a.click();
            URL.revokeObjectURL(url);
            closeExp();
            showToast(inc === '1' ? 'Downloaded trip with your personal notes.' : 'Downloaded trip (personal notes excluded).');
          } catch (err) {
            showToast(err.message || 'Could not export trip.');
          }
        });
      }
    }

    detailTabs.forEach(tab => {
      tab.addEventListener('click', function () {
        myTripsState.detailTab = tab.getAttribute('data-detail-tab') || 'itinerary';
        detailTabs.forEach(t => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderTripDetailPanel();
      });
    });

    if (btnDetailContinue) {
      btnDetailContinue.addEventListener('click', () => {
        const ov = document.getElementById('my-trip-detail-overlay');
        if (ov) ov.hidden = true;
        document.body.style.overflow = '';
        switchSection('itinerary-builder');
      });
    }

    if (btnDetailEdit) {
      btnDetailEdit.addEventListener('click', function () {
        const trip = state.trips.find(t => t.id === state.activeTripId);
        if (!trip) return;
        const modalCreateTrip = document.getElementById('modal-create-trip');
        const editIdEl = document.getElementById('trip-edit-id');
        const titleEl = document.getElementById('modal-trip-title');
        const submitEl = document.getElementById('btn-submit-trip-form');
        if (editIdEl) editIdEl.value = trip.id;
        if (titleEl) titleEl.textContent = 'Edit Trip Details';
        if (submitEl) submitEl.textContent = 'Save Trip Changes';
        const nameEl = document.getElementById('new-trip-name');
        const destEl = document.getElementById('new-trip-destination');
        const startEl = document.getElementById('new-trip-start');
        const endEl = document.getElementById('new-trip-end');
        const travEl = document.getElementById('new-trip-travelers');
        const budgEl = document.getElementById('new-trip-budget');
        if (nameEl) nameEl.value = trip.name || '';
        if (destEl) destEl.value = trip.destination || '';
        if (startEl) startEl.value = trip.startDate || '';
        if (endEl) endEl.value = trip.endDate || '';
        if (travEl) travEl.value = trip.travelers || 1;
        if (budgEl) budgEl.value = trip.budget || 0;
        openModal(modalCreateTrip);
      });
    }

    if (btnDetailArchive) {
      btnDetailArchive.addEventListener('click', async function () {
        if (state.isOffline) {
          showToast('Offline Mode: Archiving or restoring trips requires internet connectivity.');
          return;
        }
        const trip = state.trips.find(t => t.id === state.activeTripId);
        if (!trip) return;
        const isArchived = getTripStatus(trip) === 'archived';
        const nextStatus = isArchived ? 'upcoming' : 'archived';
        if (state.isAuthenticated) {
          try {
            await apiFetch(`/api/workspace/trips/${encodeURIComponent(trip.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: nextStatus })
            });
          } catch (err) {
            showToast(err.message || 'Could not update trip status in D1.');
            return;
          }
        }
        trip.status = nextStatus;
        showToast(isArchived
          ? `Restored "${trip.name}" to Upcoming Trips.`
          : `Archived "${trip.name}". Booking and expense history is preserved.`);
        renderMyTrips();
        if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
      });
    }

    window.__yatraRenderMyTrips = renderMyTrips;
    renderMyTrips();
  }

  // --- 13. App Bootstrapping ---
  // --- 14. Bookings: Seeded Reference Catalogue & INR Breakdown (No External Payments) ---
  function initBookingsCatalogue() {
    const typeTabs = document.querySelectorAll('#booking-type-tabs [data-btype]');
    const searchInput = document.getElementById('booking-catalogue-search');
    const sortSelect = document.getElementById('booking-catalogue-sort');
    const listEl = document.getElementById('booking-catalogue-list');
    const summaryTripEl = document.getElementById('booking-summary-trip');
    const summarySelectedEl = document.getElementById('booking-summary-selected');
    const baseInrEl = document.getElementById('booking-base-inr');
    const taxInrEl = document.getElementById('booking-tax-inr');
    const totalInrEl = document.getElementById('booking-total-inr');
    const btnSaveNote = document.getElementById('btn-save-catalogue-note');
    const btnProceedPay = document.getElementById('btn-proceed-sim-payment');
    const bookingsContainer = document.getElementById('bookings-container');

    // Simulated Payment Review elements
    const btnBackBookings = document.getElementById('btn-payment-back-bookings');
    const payTripDetailsEl = document.getElementById('pay-trip-details');
    const paySelectedEl = document.getElementById('pay-selected-service');
    const payBaseEl = document.getElementById('pay-base-inr');
    const payTaxEl = document.getElementById('pay-tax-inr');
    const payTotalEl = document.getElementById('pay-total-inr');
    const payStatusEl = document.getElementById('pay-booking-status');
    const payMethodBtns = document.querySelectorAll('#pay-methods-list [data-pay-method]');
    const payScenarioEl = document.getElementById('pay-demo-scenario');
    const payErrorEl = document.getElementById('payment-error-alert');
    const payReceiptEl = document.getElementById('payment-receipt-card');
    const receiptIdEl = document.getElementById('receipt-id-code');
    const receiptSummaryEl = document.getElementById('receipt-summary-text');
    const btnRunSimPay = document.getElementById('btn-run-sim-payment');

    if (!listEl || !btnSaveNote) return;

    // Seeded sample options (no real supplier logos or live availability; prices in integer paise)
    const SEEDED_SERVICES = [
      { id: 'svc-f1', serviceType: 'flights', prdCategory: 'transport', title: 'Sample Morning Flight (DEL → JAI)', detail: '07:15 AM – 08:25 AM • Non-stop • Sample estimate', basePaise: 320000, taxPaise: 48000 },
      { id: 'svc-h1', serviceType: 'hotels', prdCategory: 'stay', title: 'Sample Heritage Haveli Stay (2 Nights)', detail: 'Bani Park, Jaipur • Breakfast included • Sample estimate', basePaise: 850000, taxPaise: 102000 },
      { id: 'svc-t1', serviceType: 'trains', prdCategory: 'transport', title: 'Sample Morning Express Chair Car (NDLS → JP)', detail: '06:05 AM – 10:45 AM • AC Chair Car • Sample estimate', basePaise: 215000, taxPaise: 15000 },
      { id: 'svc-b1', serviceType: 'buses', prdCategory: 'transport', title: 'Sample AC Sleeper Coach (Jaipur → Jodhpur)', detail: '10:30 PM – 05:30 AM • Overnight • Sample estimate', basePaise: 95000, taxPaise: 9500 },
      { id: 'svc-a1', serviceType: 'activities', prdCategory: 'activity', title: 'Sample Guided Fort & Observatory Pass', detail: '3 hrs walking tour • Audio guide included • Sample estimate', basePaise: 110000, taxPaise: 10000 }
    ];

    const catState = {
      type: 'all',
      sort: 'recommended',
      selectedId: 'svc-t1',
      payMethod: 'upi',
      confirmedServiceKeys: new Set()
    };

    function formatInrFromPaise(paise) {
      const rupees = Math.round(paise / 100);
      return `₹${rupees.toLocaleString('en-IN')}`;
    }

    function renderSummary() {
      const trip = state.trips.find(t => t.id === state.activeTripId) || state.trips[0];
      if (summaryTripEl && trip) {
        summaryTripEl.textContent = `${trip.name} • ${trip.destination} • ${trip.travelers || 1} Travelers`;
      }
      const selected = SEEDED_SERVICES.find(s => s.id === catState.selectedId);
      if (!selected) {
        if (summarySelectedEl) summarySelectedEl.textContent = 'Select a sample service on the left to inspect its INR breakdown.';
        if (baseInrEl) baseInrEl.textContent = '₹0';
        if (taxInrEl) taxInrEl.textContent = '₹0';
        if (totalInrEl) totalInrEl.textContent = '₹0';
        btnSaveNote.disabled = true;
        if (btnProceedPay) btnProceedPay.disabled = true;
        return;
      }

      const totalPaise = selected.basePaise + selected.taxPaise;
      if (summarySelectedEl) summarySelectedEl.textContent = `${selected.title} (${selected.serviceType.toUpperCase()})`;
      if (baseInrEl) baseInrEl.textContent = formatInrFromPaise(selected.basePaise);
      if (taxInrEl) taxInrEl.textContent = formatInrFromPaise(selected.taxPaise);
      if (totalInrEl) totalInrEl.textContent = formatInrFromPaise(totalPaise);
      btnSaveNote.disabled = false;
      if (btnProceedPay) btnProceedPay.disabled = false;
    }

    function renderList() {
      const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
      let filtered = SEEDED_SERVICES.filter(s => {
        const matchType = catState.type === 'all' || s.serviceType === catState.type;
        const matchQuery = !query || `${s.title} ${s.detail} ${s.serviceType}`.toLowerCase().includes(query);
        return matchType && matchQuery;
      });

      if (catState.sort === 'price-asc') {
        filtered.sort((a, b) => (a.basePaise + a.taxPaise) - (b.basePaise + b.taxPaise));
      } else if (catState.sort === 'price-desc') {
        filtered.sort((a, b) => (b.basePaise + b.taxPaise) - (a.basePaise + a.taxPaise));
      }

      listEl.innerHTML = '';
      if (!filtered.length) {
        listEl.innerHTML = `
          <div class="empty-state-card" style="padding: var(--space-lg); margin: 0;">
            <h3 class="empty-state-title" style="font-size: 1rem;">No matching sample services</h3>
            <p class="empty-state-desc" style="margin-bottom: 0; font-size: 0.875rem;">Try clearing your search or choosing "All Services".</p>
          </div>
        `;
        renderSummary();
        return;
      }

      filtered.forEach(svc => {
        const totalPaise = svc.basePaise + svc.taxPaise;
        const isSel = svc.id === catState.selectedId;
        const card = document.createElement('article');
        card.className = `booking-option-card${isSel ? ' selected' : ''}`;
        card.innerHTML = `
          <div style="flex: 1; min-width: 200px;">
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; flex-wrap: wrap;">
              <span class="booking-type-badge cat-${svc.prdCategory}">${svc.serviceType}</span>
              <span style="font-size: 0.6875rem; color: var(--color-text-muted); font-weight: 700;">Sample Estimate • No Live Availability</span>
            </div>
            <h3 style="font-size: 0.9375rem; font-weight: 800; margin-bottom: 2px;">${svc.title}</h3>
            <div style="font-size: 0.75rem; color: var(--color-text-secondary);">${svc.detail}</div>
          </div>
          <div style="display: flex; align-items: center; gap: 10px;">
            <strong style="font-size: 1.05rem; color: var(--color-brand-ink);">${formatInrFromPaise(totalPaise)}</strong>
            <button type="button" class="btn ${isSel ? 'btn-primary' : 'btn-secondary'}" style="min-height: 38px; padding: 6px 12px; font-size: 0.8125rem;">
              ${isSel ? 'Selected' : 'Select'}
            </button>
          </div>
        `;
        card.querySelector('button').addEventListener('click', function () {
          catState.selectedId = svc.id;
          renderList();
        });
        listEl.appendChild(card);
      });

      renderSummary();
    }

    typeTabs.forEach(tab => {
      tab.addEventListener('click', function () {
        catState.type = tab.getAttribute('data-btype') || 'all';
        typeTabs.forEach(t => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderList();
      });
    });

    if (searchInput) searchInput.addEventListener('input', renderList);
    if (sortSelect) sortSelect.addEventListener('change', () => { catState.sort = sortSelect.value; renderList(); });

    btnSaveNote.addEventListener('click', async function () {
      if (state.isOffline) {
        showToast('Offline Mode: Saving booking notes requires internet connectivity.');
        return;
      }
      const selected = SEEDED_SERVICES.find(s => s.id === catState.selectedId);
      if (!selected || !bookingsContainer) return;

      const totalPaise = selected.basePaise + selected.taxPaise;
      let noteId = `bnote-${Date.now()}`;
      if (state.isAuthenticated && state.activeTripId) {
        try {
          const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(state.activeTripId)}/booking-notes`, {
            method: 'POST',
            body: JSON.stringify({
              category: selected.prdCategory,
              provider: selected.title,
              reference: 'SAMPLE-NOTE',
              notes: `${selected.detail}. Personal reference note only — YatraSathi does not book or process payments.`,
              amountPaise: totalPaise,
              isSimulated: true
            })
          });
          if (res.bookingNote && res.bookingNote.id) noteId = res.bookingNote.id;
        } catch (err) {
          showToast(err.message || 'Could not save booking note to D1.');
          return;
        }
      }

      const card = document.createElement('article');
      card.className = 'booking-card';
      card.setAttribute('data-booking-note-id', noteId);
      card.innerHTML = `
        <div class="booking-card-top">
          <div class="booking-type-badge cat-${selected.prdCategory}">${selected.prdCategory}</div>
          <div class="booking-amount">${formatInrFromPaise(totalPaise)}</div>
        </div>
        <h4 class="booking-provider">${selected.title}</h4>
        <div class="booking-pnr">
          <span>Reference Status:</span>
          <code>SAMPLE-NOTE-LOCAL</code>
        </div>
        <p class="booking-notes">${selected.detail}. Personal reference note only — YatraSathi does not book or process payments.</p>
        <div class="booking-card-actions">
          <span style="font-size: 0.75rem; color: var(--color-text-muted);">Added by ${state.userDisplayName || 'Owner'}</span>
          <button class="btn-delete-booking" type="button" title="Delete record" aria-label="Delete booking note">Delete</button>
        </div>
      `;
      bookingsContainer.prepend(card);
      showToast(`Saved "${selected.title}" as a personal booking note.`);
      if (typeof window.__yatraRecordActivity === 'function') {
        window.__yatraRecordActivity(`Saved booking reference: ${selected.title}`);
      }
    });

    function populatePaymentReview() {
      const trip = state.trips.find(t => t.id === state.activeTripId) || state.trips[0];
      const selected = SEEDED_SERVICES.find(s => s.id === catState.selectedId) || SEEDED_SERVICES[0];
      if (!selected) return;

      const totalPaise = selected.basePaise + selected.taxPaise;
      const confirmKey = `${trip ? trip.id : 'trip-1'}:${selected.id}`;
      const alreadyConfirmed = catState.confirmedServiceKeys.has(confirmKey);

      if (payTripDetailsEl && trip) {
        payTripDetailsEl.textContent = `${trip.name} • ${trip.destination} • ${trip.startDate ? formatDateDDMMYY(trip.startDate) : 'TBD'} – ${trip.endDate ? formatDateDDMMYY(trip.endDate) : 'TBD'} • ${trip.travelers || 1} Travelers`;
      }
      if (paySelectedEl) paySelectedEl.textContent = `${selected.title} (${selected.serviceType.toUpperCase()})`;
      if (payBaseEl) payBaseEl.textContent = formatInrFromPaise(selected.basePaise);
      if (payTaxEl) payTaxEl.textContent = formatInrFromPaise(selected.taxPaise);
      if (payTotalEl) payTotalEl.textContent = formatInrFromPaise(totalPaise);
      if (payStatusEl) payStatusEl.textContent = alreadyConfirmed ? 'Simulated Confirmed' : 'Pending Simulated Review';

      if (payErrorEl) payErrorEl.style.display = 'none';
      if (payReceiptEl) payReceiptEl.style.display = alreadyConfirmed ? 'block' : 'none';
      if (btnRunSimPay) {
        btnRunSimPay.textContent = alreadyConfirmed ? 'Confirmed (Simulated)' : 'Run Simulated Payment';
        btnRunSimPay.disabled = alreadyConfirmed;
      }
    }

    if (btnProceedPay) {
      btnProceedPay.addEventListener('click', function () {
        populatePaymentReview();
        switchSection('payment-review');
      });
    }

    if (btnBackBookings) {
      btnBackBookings.addEventListener('click', () => switchSection('bookings'));
    }

    payMethodBtns.forEach(btn => {
      btn.addEventListener('click', function () {
        catState.payMethod = btn.getAttribute('data-pay-method') || 'upi';
        payMethodBtns.forEach(b => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      });
    });

    if (btnRunSimPay) {
      btnRunSimPay.addEventListener('click', function () {
        if (state.isOffline) {
          showToast('Offline Mode: Simulated payment review requires connectivity.');
          return;
        }
        const trip = state.trips.find(t => t.id === state.activeTripId) || state.trips[0];
        const selected = SEEDED_SERVICES.find(s => s.id === catState.selectedId);
        if (!selected || !bookingsContainer) return;

        const scenario = payScenarioEl ? payScenarioEl.value : 'success';
        const confirmKey = `${trip ? trip.id : 'trip-1'}:${selected.id}`;

        if (scenario === 'failure') {
          if (payErrorEl) payErrorEl.style.display = 'flex';
          if (payReceiptEl) payReceiptEl.style.display = 'none';
          if (payStatusEl) payStatusEl.textContent = 'Simulated Failure — Retry Ready';
          btnRunSimPay.textContent = 'Retry Simulated Payment';
          showToast('Simulated payment failed. You can retry safely without duplicate bookings.');
          return;
        }

        // Prevent duplicate bookings on success
        if (!catState.confirmedServiceKeys.has(confirmKey)) {
          catState.confirmedServiceKeys.add(confirmKey);
          const totalPaise = selected.basePaise + selected.taxPaise;
          const rcptCode = `SIM-RCPT-${String(Date.now()).slice(-6)}`;
          const card = document.createElement('article');
          card.className = 'booking-card';
          card.innerHTML = `
            <div class="booking-card-top">
              <div class="booking-type-badge cat-${selected.prdCategory}">${selected.prdCategory}</div>
              <div class="booking-amount">${formatInrFromPaise(totalPaise)}</div>
            </div>
            <h4 class="booking-provider">${selected.title}</h4>
            <div class="booking-pnr">
              <span>Simulated Receipt:</span>
              <code>${rcptCode}</code>
            </div>
            <p class="booking-notes">Simulated ${catState.payMethod.toUpperCase()} confirmation (demo only — not a real reservation or payment).</p>
            <div class="booking-card-actions">
              <span style="font-size: 0.75rem; color: var(--color-state-success); font-weight: 700;">Simulated Confirmed</span>
              <button class="btn-delete-booking" type="button" title="Delete record" aria-label="Delete booking note">Delete</button>
            </div>
          `;
          bookingsContainer.prepend(card);

          if (receiptIdEl) receiptIdEl.textContent = rcptCode;
          if (receiptSummaryEl) {
            receiptSummaryEl.textContent = `${selected.title} • ${formatInrFromPaise(totalPaise)} via Simulated ${catState.payMethod.toUpperCase()}`;
          }
          if (typeof window.__yatraRecordActivity === 'function') {
            window.__yatraRecordActivity(`Simulated confirmation: ${selected.title}`);
          }
        }

        if (payErrorEl) payErrorEl.style.display = 'none';
        if (payReceiptEl) payReceiptEl.style.display = 'block';
        if (payStatusEl) payStatusEl.textContent = 'Simulated Confirmed';
        btnRunSimPay.textContent = 'Confirmed (Simulated)';
        btnRunSimPay.disabled = true;
        showToast('Simulated booking confirmed! Receipt displayed.');

        const receiptEmailStatusEl = document.getElementById('receipt-email-status');
        const btnRetryReceipt = document.getElementById('btn-retry-receipt-email');
        if (receiptEmailStatusEl && btnRetryReceipt) {
          btnRetryReceipt.setAttribute('data-booking-id', confirmKey);
          receiptEmailStatusEl.textContent = 'Ready to send receipt email (owner-scoped).';
        }
      });
    }

    const btnRetryReceiptEmail = document.getElementById('btn-retry-receipt-email');
    const receiptEmailStatusEl = document.getElementById('receipt-email-status');
    if (btnRetryReceiptEmail && receiptEmailStatusEl) {
      btnRetryReceiptEmail.addEventListener('click', async function () {
        if (state.isOffline) {
          receiptEmailStatusEl.textContent = 'Offline Mode: Sending receipt email requires connectivity.';
          return;
        }
        const bookingId = btnRetryReceiptEmail.getAttribute('data-booking-id') || 'sim-booking';
        const confirmFresh = btnRetryReceiptEmail.getAttribute('data-confirm-fresh') === 'true';
        btnRetryReceiptEmail.disabled = true;
        receiptEmailStatusEl.textContent = 'Requesting receipt email...';
        try {
          const resp = await fetch(getApiBase() + `/api/bookings/${encodeURIComponent(bookingId)}/receipt-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ confirmFreshSend: confirmFresh })
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.status === 409 && data.freshSendAllowed) {
            receiptEmailStatusEl.textContent = data.message;
            btnRetryReceiptEmail.setAttribute('data-confirm-fresh', 'true');
            btnRetryReceiptEmail.textContent = 'Send Fresh Receipt';
            btnRetryReceiptEmail.disabled = false;
            return;
          }
          if (!resp.ok) {
            receiptEmailStatusEl.textContent = data.message || 'Receipt email unavailable right now.';
            btnRetryReceiptEmail.disabled = data.retryAllowed === false;
            return;
          }
          receiptEmailStatusEl.textContent = data.message || 'Receipt email accepted for sending.';
          btnRetryReceiptEmail.removeAttribute('data-confirm-fresh');
          btnRetryReceiptEmail.textContent = 'Retry Receipt Email';
          btnRetryReceiptEmail.disabled = false;
        } catch {
          receiptEmailStatusEl.textContent = 'Worker email API is not connected in local preview mode.';
          btnRetryReceiptEmail.disabled = false;
        }
      });
    }

    renderList();
  }

  // --- 15. Expenses: Integer-Paise Ledger, Category Breakdown, Trip Summary & Edit/Delete ---
  function initExpensesLedger() {
    const tbody = document.getElementById('expense-table-body');
    const emptyEl = document.getElementById('exp-empty-state');
    const filterTripEl = document.getElementById('exp-filter-trip');
    const filterCatEl = document.getElementById('exp-filter-category');
    const breakdownEl = document.getElementById('exp-category-breakdown');
    const breakdownPillEl = document.getElementById('exp-breakdown-total-pill');
    const tripSummaryEl = document.getElementById('exp-trip-summary');
    const totalBudgetEl = document.getElementById('exp-total-budget');
    const totalSpentEl = document.getElementById('exp-total-spent');
    const remainingEl = document.getElementById('exp-remaining');
    const remainingLabelEl = document.getElementById('exp-remaining-label');
    const remainingNoteEl = document.getElementById('exp-remaining-note');
    const plannedEstEl = document.getElementById('exp-planned-est');
    const btnResetFilters = document.getElementById('btn-exp-reset-filters');

    const modalExpense = document.getElementById('modal-add-expense');
    const modalExpenseTitle = document.getElementById('modal-expense-title');
    const formExpense = document.getElementById('form-add-expense');
    const editIdInput = document.getElementById('expense-edit-id');
    const tripSelectInput = document.getElementById('expense-input-trip');
    const amountInput = document.getElementById('expense-input-amount');
    const catInput = document.getElementById('expense-input-cat');
    const descInput = document.getElementById('expense-input-desc');
    const dateInput = document.getElementById('expense-input-date');

    if (!tbody || !breakdownEl || !tripSummaryEl) return;

    // Saved expenses stored in integer paise
    const expensesState = {
      filterTrip: 'all',
      filterCat: 'all',
      items: [
        { id: 'exp-r1', tripId: 'trip-1', date: '2026-11-25', category: 'stay', note: 'Haveli Hotel Advance Deposit', author: 'Arnav (Owner)', amountPaise: 980000 },
        { id: 'exp-r2', tripId: 'trip-1', date: '2026-11-26', category: 'transport', note: 'Train Shatabdi Express Tickets (2)', author: 'Arnav (Owner)', amountPaise: 245000 },
        { id: 'exp-r3', tripId: 'trip-1', date: '2026-11-27', category: 'transport', note: 'Advance for Jodhpur Taxi Transfer', author: 'Meera (Collaborator)', amountPaise: 300000 },
        { id: 'exp-r4', tripId: 'trip-1', date: '2026-11-27', category: 'activities', note: 'Amer Fort Audio Guides & Passes', author: 'Meera (Collaborator)', amountPaise: 160000 },
        { id: 'exp-r5', tripId: 'trip-1', date: '2026-11-27', category: 'food', note: 'Traditional Sweets at Rawat Mishtan', author: 'Arnav (Owner)', amountPaise: 155000 },
        { id: 'exp-k1', tripId: 'trip-2', date: '2027-01-10', category: 'stay', note: 'Munnar Tea Estate Homestay Deposit', author: 'Arnav (Owner)', amountPaise: 420000 }
      ]
    };

    function formatPaise(paise, withDecimals) {
      const rupees = paise / 100;
      if (withDecimals) {
        return `₹${rupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      }
      return `₹${Math.round(rupees).toLocaleString('en-IN')}`;
    }

    function populateTripSelectors() {
      if (filterTripEl) {
        const prev = filterTripEl.value || 'all';
        filterTripEl.innerHTML = `<option value="all">All Trips</option>` +
          state.trips.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
        if (prev === 'all' || state.trips.some(t => t.id === prev)) filterTripEl.value = prev;
      }
      if (tripSelectInput) {
        const prev = tripSelectInput.value || state.activeTripId;
        tripSelectInput.innerHTML = state.trips.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
        if (state.trips.some(t => t.id === prev)) tripSelectInput.value = prev;
      }
    }

    function syncTripSpentFromItems() {
      state.trips.forEach(t => {
        const sumPaise = expensesState.items
          .filter(item => item.tripId === t.id)
          .reduce((acc, item) => acc + item.amountPaise, 0);
        t.spent = Math.round(sumPaise / 100);
      });
    }

    function renderExpensesSection() {
      populateTripSelectors();
      syncTripSpentFromItems();

      const isEmptySim = state.uiMode === 'empty';
      const baseItems = isEmptySim ? [] : expensesState.items;
      const scopeTrips = isEmptySim ? [] : (expensesState.filterTrip === 'all' ? state.trips : state.trips.filter(t => t.id === expensesState.filterTrip));

      // KPI totals in integer paise
      const totalBudgetPaise = scopeTrips.reduce((s, t) => s + ((t.budget || 0) * 100), 0);
      const totalEstPaise = scopeTrips.reduce((s, t) => s + ((t.estimated || 0) * 100), 0);
      const scopedExpenses = baseItems.filter(i => expensesState.filterTrip === 'all' || i.tripId === expensesState.filterTrip);
      const totalSpentPaise = scopedExpenses.reduce((s, i) => s + i.amountPaise, 0);
      const diffPaise = totalBudgetPaise - totalSpentPaise;

      if (totalBudgetEl) totalBudgetEl.textContent = formatPaise(totalBudgetPaise, false);
      if (totalSpentEl) totalSpentEl.textContent = formatPaise(totalSpentPaise, false);
      if (plannedEstEl) plannedEstEl.textContent = formatPaise(totalEstPaise, false);

      if (remainingEl && remainingLabelEl && remainingNoteEl) {
        if (diffPaise < 0) {
          remainingLabelEl.textContent = 'Over Budget';
          remainingLabelEl.style.color = 'var(--color-state-error)';
          remainingEl.textContent = formatPaise(Math.abs(diffPaise), false);
          remainingEl.style.color = 'var(--color-state-error)';
          remainingNoteEl.textContent = `Exceeded budget by ${formatPaise(Math.abs(diffPaise), false)}`;
        } else {
          remainingLabelEl.textContent = 'Remaining Safe Budget';
          remainingLabelEl.style.color = '';
          remainingEl.textContent = formatPaise(diffPaise, false);
          remainingEl.style.color = 'var(--color-state-success)';
          remainingNoteEl.textContent = 'Budget minus actual spent';
        }
      }

      // Category Breakdown
      if (breakdownPillEl) breakdownPillEl.textContent = `${formatPaise(totalSpentPaise, false)} Total`;
      breakdownEl.innerHTML = '';
      if (!scopedExpenses.length) {
        breakdownEl.innerHTML = `<p style="font-size: 0.875rem; color: var(--color-text-secondary);">No saved expense data yet to break down by category.</p>`;
      } else {
        const categories = ['transport', 'stay', 'food', 'activities', 'other'];
        categories.forEach(cat => {
          const catPaise = scopedExpenses.filter(i => i.category === cat).reduce((s, i) => s + i.amountPaise, 0);
          if (catPaise === 0) return;
          const pct = totalSpentPaise > 0 ? Math.round((catPaise * 100) / totalSpentPaise) : 0;
          const row = document.createElement('div');
          row.className = 'exp-cat-row';
          row.innerHTML = `
            <div class="exp-cat-row-top">
              <span class="expense-cat-badge cat-${cat}">${cat}</span>
              <span><strong>${formatPaise(catPaise, false)}</strong> (${pct}%)</span>
            </div>
            <div class="dash-progress-track"><div class="dash-progress-fill" style="width: ${pct}%;"></div></div>
          `;
          breakdownEl.appendChild(row);
        });
      }

      // Trip-Wise Summary
      tripSummaryEl.innerHTML = '';
      if (isEmptySim || !state.trips.length) {
        tripSummaryEl.innerHTML = `<p style="font-size: 0.875rem; color: var(--color-text-secondary);">No trips available to summarize.</p>`;
      } else {
        state.trips.forEach(t => {
          const tSpentPaise = baseItems.filter(i => i.tripId === t.id).reduce((s, i) => s + i.amountPaise, 0);
          const tBudgetPaise = (t.budget || 0) * 100;
          const pct = tBudgetPaise > 0 ? Math.min(100, Math.round((tSpentPaise * 100) / tBudgetPaise)) : 0;
          const isOver = tBudgetPaise > 0 && tSpentPaise > tBudgetPaise;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `exp-trip-summary-btn${expensesState.filterTrip === t.id ? ' active' : ''}`;
          btn.innerHTML = `
            <div style="display: flex; justify-content: space-between; font-size: 0.875rem; font-weight: 800;">
              <span>${t.name}</span>
              <span style="color: ${isOver ? 'var(--color-state-error)' : 'var(--color-brand-teal)'};">${formatPaise(tSpentPaise, false)} / ${formatPaise(tBudgetPaise, false)}</span>
            </div>
            <div class="dash-progress-track"><div class="dash-progress-fill" style="width: ${pct}%;"></div></div>
          `;
          btn.addEventListener('click', function () {
            expensesState.filterTrip = expensesState.filterTrip === t.id ? 'all' : t.id;
            if (filterTripEl) filterTripEl.value = expensesState.filterTrip;
            renderExpensesSection();
          });
          tripSummaryEl.appendChild(btn);
        });
      }

      // Filtered Table Rows
      const visibleItems = scopedExpenses.filter(i => expensesState.filterCat === 'all' || i.category === expensesState.filterCat);
      tbody.innerHTML = '';

      if (!visibleItems.length) {
        if (emptyEl) emptyEl.style.display = 'block';
      } else {
        if (emptyEl) emptyEl.style.display = 'none';
        visibleItems.forEach(item => {
          const tripObj = state.trips.find(t => t.id === item.tripId);
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td>${item.date}</td>
            <td>${tripObj ? tripObj.name : 'Trip'}</td>
            <td><span class="expense-cat-badge cat-${item.category}">${item.category}</span></td>
            <td>${item.note}</td>
            <td>${item.author}</td>
            <td style="text-align: right; font-weight: 800;">${formatPaise(item.amountPaise, true)}</td>
            <td style="text-align: center; white-space: nowrap;">
              <button class="btn-edit-expense" type="button" aria-label="Edit expense ${item.note}">Edit</button>
              <button class="btn-delete-expense" type="button" title="Delete expense" aria-label="Delete expense ${item.note}">×</button>
            </td>
          `;
          tr.querySelector('.btn-edit-expense').addEventListener('click', function () {
            if (state.isOffline) {
              showToast('Offline Mode: Editing expenses requires internet connectivity.');
              return;
            }
            if (editIdInput) editIdInput.value = item.id;
            if (modalExpenseTitle) modalExpenseTitle.textContent = 'Edit Expense Entry';
            if (tripSelectInput) tripSelectInput.value = item.tripId;
            if (amountInput) amountInput.value = (item.amountPaise / 100).toFixed(2);
            if (catInput) catInput.value = item.category;
            if (descInput) descInput.value = item.note;
            if (dateInput) dateInput.value = item.date;
            openModal(modalExpense);
          });
          tr.querySelector('.btn-delete-expense').addEventListener('click', async function () {
            if (state.isOffline) {
              showToast('Offline Mode: Deleting expenses requires internet connectivity.');
              return;
            }
            if (state.isAuthenticated) {
              try {
                await apiFetch(`/api/workspace/trips/${encodeURIComponent(item.tripId)}/expenses/${encodeURIComponent(item.id)}`, {
                  method: 'DELETE'
                });
              } catch (err) {
                showToast(err.message || 'Could not delete expense from D1.');
                return;
              }
            }
            expensesState.items = expensesState.items.filter(x => x.id !== item.id);
            renderExpensesSection();
            if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
            if (typeof window.__yatraRenderMyTrips === 'function') window.__yatraRenderMyTrips();
            showToast('Expense entry deleted.');
          });
          tbody.appendChild(tr);
        });
      }
    }

    // Reset edit state when "+ Record Expense" is clicked
    document.querySelectorAll('.btn-action-add-expense').forEach(btn => {
      btn.addEventListener('click', function () {
        if (editIdInput) editIdInput.value = '';
        if (modalExpenseTitle) modalExpenseTitle.textContent = 'Record Actual Expense';
        populateTripSelectors();
        if (tripSelectInput) tripSelectInput.value = state.activeTripId;
        if (amountInput) amountInput.value = '';
        if (descInput) descInput.value = '';
      });
    });

    if (formExpense) {
      formExpense.addEventListener('submit', async function (e) {
        e.preventDefault();
        const editId = editIdInput ? editIdInput.value : '';
        const tripId = (tripSelectInput && tripSelectInput.value) || state.activeTripId;
        const amountPaise = Math.round((parseFloat(amountInput.value) || 0) * 100);
        const cat = catInput ? catInput.value : 'other';
        const note = descInput ? descInput.value.trim() : '';
        const date = dateInput ? dateInput.value : new Date().toISOString().split('T')[0];

        if (amountPaise <= 0) {
          showToast('Please enter a valid INR amount greater than zero.');
          return;
        }

        if (editId) {
          const existing = expensesState.items.find(x => x.id === editId);
          if (existing) {
            if (state.isAuthenticated) {
              try {
                await apiFetch(`/api/workspace/trips/${encodeURIComponent(tripId)}/expenses/${encodeURIComponent(editId)}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ category: cat, amountPaise, note, date })
                });
              } catch (err) {
                showToast(err.message || 'Could not update expense in D1.');
                return;
              }
            }
            existing.tripId = tripId;
            existing.amountPaise = amountPaise;
            existing.category = cat;
            existing.note = note;
            existing.date = date;
          }
          showToast(`Updated expense "${note}" (${formatPaise(amountPaise, true)}).`);
        } else {
          let newExp = {
            id: `exp-${Date.now()}`,
            tripId: tripId,
            date: date,
            category: cat,
            note: note,
            author: `${state.userDisplayName || 'Arnav'} (Owner)`,
            amountPaise: amountPaise
          };
          if (state.isAuthenticated) {
            try {
              const res = await apiFetch(`/api/workspace/trips/${encodeURIComponent(tripId)}/expenses`, {
                method: 'POST',
                body: JSON.stringify({ category: cat, amountPaise, note, date })
              });
              if (res.expense) newExp = res.expense;
            } catch (err) {
              showToast(err.message || 'Could not save expense to D1.');
              return;
            }
          }
          expensesState.items.unshift(newExp);
          showToast(`Logged ${formatPaise(amountPaise, true)} under ${cat}.`);
          if (typeof window.__yatraRecordActivity === 'function') {
            window.__yatraRecordActivity(`Logged ${formatPaise(amountPaise, false)} expense (${cat})`);
          }
        }

        if (editIdInput) editIdInput.value = '';
        closeAllModals();
        renderExpensesSection();
        if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
        if (typeof window.__yatraRenderMyTrips === 'function') window.__yatraRenderMyTrips();
      });
    }

    window.__yatraSetExpenses = function (items) {
      expensesState.items = Array.isArray(items) ? items : [];
      renderExpensesSection();
    };
    window.__yatraRemoveTripExpenses = function (tripId) {
      expensesState.items = expensesState.items.filter(e => e.tripId !== tripId);
      renderExpensesSection();
    };

    if (filterTripEl) filterTripEl.addEventListener('change', () => { expensesState.filterTrip = filterTripEl.value; renderExpensesSection(); });
    if (filterCatEl) filterCatEl.addEventListener('change', () => { expensesState.filterCat = filterCatEl.value; renderExpensesSection(); });
    if (btnResetFilters) {
      btnResetFilters.addEventListener('click', function () {
        expensesState.filterTrip = 'all';
        expensesState.filterCat = 'all';
        if (filterTripEl) filterTripEl.value = 'all';
        if (filterCatEl) filterCatEl.value = 'all';
        renderExpensesSection();
      });
    }

    window.__yatraRenderExpenses = renderExpensesSection;
    renderExpensesSection();
  }

  // --- 16. Achievements: Real Activity-Based Badges, XP & Goals ---
  function initAchievementsTracker() {
    const emptyEl = document.getElementById('ach-empty-state');
    const mainEl = document.getElementById('ach-main-content');
    const totalXpEl = document.getElementById('ach-total-xp');
    const badgesCountEl = document.getElementById('ach-badges-count');
    const overallPctEl = document.getElementById('ach-overall-pct');
    const actionsCountEl = document.getElementById('ach-actions-count');
    const badgesGridEl = document.getElementById('ach-badges-grid');
    const goalsListEl = document.getElementById('ach-goals-list');
    const recentListEl = document.getElementById('ach-recent-list');
    const btnStartTrip = document.getElementById('btn-ach-start-trip');
    const sidebarAchBadge = document.querySelector('[data-section="achievements"] .sidebar-badge-pill');

    if (!badgesGridEl || !goalsListEl || !recentListEl) return;

    const BADGE_DEFS = [
      {
        id: 'first-blueprint',
        name: 'First Blueprint',
        description: 'Started your first structured trip plan in YatraSathi.',
        xp: 100,
        how: 'Create at least 1 trip blueprint.',
        check: ctx => ctx.tripsCount >= 1
      },
      {
        id: 'budget-architect',
        name: 'Budget Architect',
        description: 'Established a dedicated INR spending target for a trip.',
        xp: 100,
        how: 'Set an INR trip budget above ₹0.',
        check: ctx => ctx.hasBudget
      },
      {
        id: 'route-scout',
        name: 'Route Scout',
        description: 'Mapped out a multi-stop day-by-day itinerary.',
        xp: 150,
        how: 'Plot 3 or more activities in your itinerary.',
        check: ctx => ctx.activitiesCount >= 3
      },
      {
        id: 'vault-keeper',
        name: 'Vault Keeper',
        description: 'Stored a personal booking reference in your private vault.',
        xp: 100,
        how: 'Save at least 1 personal booking reference note.',
        check: ctx => ctx.bookingsCount >= 1
      },
      {
        id: 'expense-tracker',
        name: 'Expense Tracker',
        description: 'Logged actual trip spending separately from estimates.',
        xp: 150,
        how: 'Record at least 1 actual expense in INR.',
        check: ctx => ctx.expensesCount >= 1
      },
      {
        id: 'destination-explorer',
        name: 'Destination Explorer',
        description: 'Shortlisted curated Indian destinations for future trips.',
        xp: 100,
        how: 'Save at least 2 Indian destinations in Explore India.',
        check: ctx => ctx.savedDestCount >= 2
      },
      {
        id: 'offline-ready',
        name: 'Offline Ready',
        description: 'Prepared a read-only trip snapshot on this device.',
        xp: 100,
        how: 'Save a trip snapshot for read-only offline viewing.',
        check: ctx => ctx.hasOffline
      }
    ];

    function getPersistedUnlocked() {
      if (state.isAuthenticated) {
        return new Set(state.unlockedBadges || []);
      }
      try {
        const raw = localStorage.getItem(scopedStorageKey('unlocked_badges'));
        return raw ? new Set(JSON.parse(raw)) : new Set();
      } catch (e) {
        return new Set();
      }
    }

    function savePersistedUnlocked(setObj, newlyUnlocked) {
      if (state.isAuthenticated) {
        if (newlyUnlocked) {
          apiFetch('/api/workspace/achievements/sync', {
            method: 'POST',
            body: '{}'
          })
            .then(res => {
              if (res && Array.isArray(res.achievements)) {
                state.unlockedBadges = new Set(res.achievements);
              }
            })
            .catch(() => {});
        }
        return;
      }
      try {
        localStorage.setItem(scopedStorageKey('unlocked_badges'), JSON.stringify(Array.from(setObj)));
      } catch (e) {
        // Ignore storage quota issues
      }
    }

    function computeAchievementSummary() {
      const isEmptySim = state.uiMode === 'empty';
      const tripsCount = isEmptySim ? 0 : state.trips.length;
      const activitiesCount = isEmptySim
        ? 0
        : (state.isAuthenticated ? (state.itineraryItems || []).length : document.querySelectorAll('#activities-container .activity-card').length);
      let storedFlightCount = 0;
      try {
        storedFlightCount = JSON.parse(localStorage.getItem('yatra_flight_bookings_v1') || '[]').length;
      } catch (_) {
        storedFlightCount = 0;
      }
      const bookingsCount = isEmptySim
        ? 0
        : (state.isAuthenticated ? Math.max((state.bookingNotes || []).length, storedFlightCount) : storedFlightCount);
      const expensesCount = isEmptySim
        ? 0
        : (state.isAuthenticated && typeof window.__yatraGetExpensesCount === 'function'
          ? window.__yatraGetExpensesCount()
          : document.querySelectorAll('#expense-table-body tr').length);
      const savedDestCount = isEmptySim ? 0 : state.savedDestinations.size;
      const hasBudget = !isEmptySim && state.trips.some(t => (t.budget || 0) > 0);
      const offlinePrefix = scopedStoragePrefix('offline_');
      const hasOffline = !isEmptySim && Object.keys(localStorage).some(k => k.startsWith(offlinePrefix));
      const totalActions = tripsCount + activitiesCount + bookingsCount + expensesCount + savedDestCount;

      if (totalActions === 0) {
        return {
          totalActions: 0,
          totalXp: 0,
          unlockedList: [],
          unlockedCount: 0,
          totalBadges: BADGE_DEFS.length,
          goals: [],
          overallGoalPct: 0
        };
      }

      const ctx = { tripsCount, activitiesCount, bookingsCount, expensesCount, savedDestCount, hasBudget, hasOffline };
      const persisted = getPersistedUnlocked();
      const unlockedList = [];
      let totalXp = 0;
      let newlyUnlocked = false;

      BADGE_DEFS.forEach(def => {
        if (def.check(ctx) && !persisted.has(def.id)) {
          persisted.add(def.id);
          newlyUnlocked = true;
        }
        if (persisted.has(def.id)) {
          totalXp += def.xp;
          unlockedList.push(def);
        }
      });
      savePersistedUnlocked(persisted, newlyUnlocked);

      const goals = [
        { title: 'Plan 3 Trips', current: tripsCount, target: 3, xp: 150 },
        { title: 'Plot 5 Itinerary Activities', current: activitiesCount, target: 5, xp: 150 },
        { title: 'Save 2 Indian Destinations', current: savedDestCount, target: 2, xp: 100 }
      ];
      let goalPctSum = 0;
      goals.forEach(g => {
        goalPctSum += Math.min(100, Math.round((g.current * 100) / g.target));
        if (g.current >= g.target) totalXp += g.xp;
      });
      const overallGoalPct = Math.round(goalPctSum / goals.length);

      return {
        totalActions,
        totalXp,
        unlockedList,
        unlockedCount: unlockedList.length,
        totalBadges: BADGE_DEFS.length,
        goals,
        overallGoalPct
      };
    }

    window.__yatraGetAchievementStats = computeAchievementSummary;

    function renderAchievements() {
      const summary = computeAchievementSummary();
      const { totalActions, totalXp, unlockedList, goals, overallGoalPct } = summary;

      if (totalActions === 0) {
        if (emptyEl) emptyEl.style.display = 'block';
        if (mainEl) mainEl.style.display = 'none';
        if (sidebarAchBadge) sidebarAchBadge.textContent = '0 XP';
        return;
      }

      if (emptyEl) emptyEl.style.display = 'none';
      if (mainEl) mainEl.style.display = 'block';

      if (totalXpEl) totalXpEl.textContent = `${totalXp} XP`;
      if (badgesCountEl) badgesCountEl.textContent = `${unlockedList.length} / ${BADGE_DEFS.length}`;
      if (overallPctEl) overallPctEl.textContent = `${overallGoalPct}%`;
      if (actionsCountEl) actionsCountEl.textContent = totalActions;
      if (sidebarAchBadge) sidebarAchBadge.textContent = `${overallGoalPct}%`;

      // Render Badges Grid
      badgesGridEl.innerHTML = '';
      BADGE_DEFS.forEach(def => {
        const isUnlocked = unlockedList.some(b => b.id === def.id);
        const card = document.createElement('article');
        card.className = `ach-badge-card${isUnlocked ? ' unlocked' : ''}`;
        card.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px;">
            <strong style="font-size: 0.9375rem;">${def.name}</strong>
            <span class="ach-xp-pill">+${def.xp} XP</span>
          </div>
          <p style="font-size: 0.75rem; color: var(--color-text-secondary); line-height: 1.4; margin: 4px 0 2px;">${def.description}</p>
          <p style="font-size: 0.75rem; color: var(--color-text-muted); line-height: 1.4; margin: 0;"><strong>How to earn:</strong> ${def.how}</p>
          <span style="font-size: 0.6875rem; font-weight: 800; color: ${isUnlocked ? 'var(--color-state-success)' : 'var(--color-text-muted)'};">
            ${isUnlocked ? '✓ Earned' : 'Locked'}
          </span>
        `;
        badgesGridEl.appendChild(card);
      });

      // Render Goals List
      goalsListEl.innerHTML = '';
      goals.forEach(g => {
        const pct = Math.min(100, Math.round((g.current * 100) / g.target));
        const row = document.createElement('div');
        row.className = 'exp-cat-row';
        row.innerHTML = `
          <div class="exp-cat-row-top">
            <strong>${g.title}</strong>
            <span>${Math.min(g.current, g.target)} / ${g.target} (+${g.xp} XP)</span>
          </div>
          <div class="dash-progress-track"><div class="dash-progress-fill" style="width: ${pct}%;"></div></div>
        `;
        goalsListEl.appendChild(row);
      });

      // Render Recent Achievements
      recentListEl.innerHTML = '';
      if (!unlockedList.length) {
        recentListEl.innerHTML = `<li class="dash-activity-item"><span>Complete a planning step above to unlock your first badge.</span></li>`;
      } else {
        unlockedList.slice().reverse().slice(0, 4).forEach(b => {
          const li = document.createElement('li');
          li.className = 'dash-activity-item';
          li.innerHTML = `
            <span><strong>${b.name}</strong> — ${b.how}</span>
            <span class="ach-xp-pill">+${b.xp} XP</span>
          `;
          recentListEl.appendChild(li);
        });
      }
    }

    if (btnStartTrip) {
      btnStartTrip.addEventListener('click', () => openModal(document.getElementById('modal-create-trip')));
    }

    window.__yatraRenderAchievements = renderAchievements;
    renderAchievements();
  }

  // --- 17. Profile & Settings: Editable Profile, Interests, Budget Pref & Password Change ---
  function initProfileSettings() {
    const formProfile = document.getElementById('form-profile-settings');
    const nameInput = document.getElementById('profile-name');
    const phoneInput = document.getElementById('profile-phone');
    const pacingInput = document.getElementById('profile-pacing');
    const budgetPrefInput = document.getElementById('profile-budget-pref');
    const interestBtns = document.querySelectorAll('#profile-interests-group [data-interest]');
    const profileStatusEl = document.getElementById('profile-save-status');

    const formPassword = document.getElementById('form-change-password');
    const newPassInput = document.getElementById('profile-new-password');
    const confirmPassInput = document.getElementById('profile-confirm-password');
    const passStatusEl = document.getElementById('profile-password-status');

    if (!formProfile || !formPassword) return;

    // Load saved local preferences only in unauthenticated prototype mode
    try {
      const saved = !state.isAuthenticated
        ? JSON.parse(localStorage.getItem('yatrasathi_profile_prefs') || 'null')
        : null;
      if (saved) {
        if (saved.display_name && nameInput) {
          nameInput.value = saved.display_name;
          state.userDisplayName = saved.display_name;
          const sidebarName = document.querySelector('.sidebar-user-name');
          if (sidebarName) sidebarName.textContent = saved.display_name;
        }
        if (saved.phone && phoneInput) phoneInput.value = saved.phone;
        if (saved.pacing && pacingInput) pacingInput.value = saved.pacing;
        if (saved.budgetPref && budgetPrefInput) budgetPrefInput.value = saved.budgetPref;
        if (Array.isArray(saved.interests)) {
          interestBtns.forEach(btn => {
            const active = saved.interests.includes(btn.getAttribute('data-interest'));
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
        }
      }
    } catch (e) {
      // Ignore storage parse error
    }

    interestBtns.forEach(btn => {
      btn.addEventListener('click', function () {
        const nextActive = !btn.classList.contains('active');
        btn.classList.toggle('active', nextActive);
        btn.setAttribute('aria-pressed', nextActive ? 'true' : 'false');
      });
    });

    function showStatus(el, msg, isError) {
      if (!el) return;
      el.textContent = msg;
      el.style.color = isError ? 'var(--color-state-error)' : 'var(--color-state-success)';
      el.style.fontWeight = '700';
    }

    formProfile.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (state.isOffline) {
        showStatus(profileStatusEl, 'Offline Mode: Saving profile changes requires internet connectivity.', true);
        return;
      }

      const displayName = nameInput ? nameInput.value.trim() : '';
      const phone = phoneInput ? phoneInput.value.trim() : '';
      const pacing = pacingInput ? pacingInput.value : 'relaxed';
      const budgetPref = budgetPrefInput ? budgetPrefInput.value : 'balanced';
      const interests = Array.from(interestBtns)
        .filter(b => b.classList.contains('active'))
        .map(b => b.getAttribute('data-interest'));

      if (!displayName || displayName.length < 2) {
        showStatus(profileStatusEl, 'Please enter a valid display name (at least 2 characters).', true);
        if (nameInput) nameInput.focus();
        return;
      }

      if (phone && !/^[+\d\s()-]{8,18}$/.test(phone)) {
        showStatus(profileStatusEl, 'Please enter a valid phone number or leave it blank.', true);
        if (phoneInput) phoneInput.focus();
        return;
      }

      const payload = {
        display_name: displayName,
        preferences: {
          phone: phone || null,
          pacing: pacing,
          budget_preference: budgetPref,
          interests: interests,
          currency: 'INR'
        }
      };

      state.userDisplayName = displayName;
      const sidebarName = document.querySelector('.sidebar-user-name');
      if (sidebarName) sidebarName.textContent = displayName;

      if (state.isAuthenticated) {
        try {
          await apiFetch('/api/workspace/profile', {
            method: 'PUT',
            body: JSON.stringify({ displayName, phone, pacing, budgetPref, interests })
          });
          showStatus(profileStatusEl, 'Profile preferences saved to Cloudflare D1.', false);
          showToast('Profile preferences updated!');
        } catch (err) {
          showStatus(profileStatusEl, err.message || 'Could not save profile to D1.', true);
          return;
        }
      } else {
        try {
          localStorage.setItem('yatrasathi_profile_prefs', JSON.stringify({
            display_name: displayName,
            phone: phone,
            pacing: pacing,
            budgetPref: budgetPref,
            interests: interests
          }));
        } catch (err) {
          // Ignore storage error
        }
        showStatus(profileStatusEl, 'Profile preferences saved locally.', false);
        showToast('Profile preferences updated!');
      }

      if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
    });

    const btnLinkGoogle = document.getElementById('btn-link-google');
    if (btnLinkGoogle) {
      btnLinkGoogle.addEventListener('click', async function () {
        if (!state.isAuthenticated || !state.userEmailVerified) {
          showStatus(passStatusEl, 'Google account linking is unavailable until your email is verified.', true);
          return;
        }
        if (state.isOffline) {
          showStatus(passStatusEl, 'Offline Mode: Linking Google requires internet connectivity.', true);
          return;
        }
        btnLinkGoogle.disabled = true;
        try {
          const resp = await fetch(getApiBase() + '/api/auth/link-social', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              provider: 'google',
              callbackURL: '/app.html'
            })
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.ok && data && data.url) {
            window.location.href = data.url;
            return;
          }
          showStatus(passStatusEl, (data && data.message) || 'Could not start Google account linking.', true);
        } catch {
          showStatus(passStatusEl, 'Could not reach Worker auth endpoint.', true);
        } finally {
          btnLinkGoogle.disabled = false;
        }
      });
    }

    formPassword.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (state.isOffline) {
        showStatus(passStatusEl, 'Offline Mode: Updating your password requires internet connectivity.', true);
        return;
      }

      const newPass = newPassInput ? newPassInput.value : '';
      const confirmPass = confirmPassInput ? confirmPassInput.value : '';

      if (newPass.length < 8) {
        showStatus(passStatusEl, 'Password must be at least 8 characters.', true);
        if (newPassInput) newPassInput.focus();
        return;
      }
      if (newPass !== confirmPass) {
        showStatus(passStatusEl, 'Passwords do not match.', true);
        if (confirmPassInput) confirmPassInput.focus();
        return;
      }

      try {
        const currentPass = prompt('Enter your current password to confirm:');
        if (!currentPass) return;
        const resp = await fetch(getApiBase() + '/api/auth/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ currentPassword: currentPass, newPassword: newPass, revokeOtherSessions: true })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.message || data.error || 'Password update failed');
        if (newPassInput) newPassInput.value = '';
        if (confirmPassInput) confirmPassInput.value = '';
        showStatus(passStatusEl, 'Password updated successfully.', false);
        showToast('Password updated!');
      } catch (err) {
        showStatus(passStatusEl, `Password update failed: ${err.message}`, true);
      }
    });

    const btnResendVerif = document.getElementById('btn-resend-verification');
    if (btnResendVerif) {
      btnResendVerif.addEventListener('click', async function () {
        if (!state.isAuthenticated) return;
        if (state.isOffline) {
          showStatus(passStatusEl, 'Offline Mode: Resending verification requires internet connectivity.', true);
          return;
        }
        btnResendVerif.disabled = true;
        try {
          const data = await apiFetch('/api/workspace/resend-verification', {
            method: 'POST',
            body: '{}'
          });
          showStatus(passStatusEl, data.message || 'Verification email requested.', false);
          showToast(data.message || 'Verification email requested.');
        } catch (err) {
          showStatus(passStatusEl, err.message || 'Could not resend verification email.', true);
        } finally {
          btnResendVerif.disabled = false;
        }
      });
    }

    const btnOpenDeleteModal = document.getElementById('btn-open-delete-account');
    const modalDeleteAccount = document.getElementById('modal-delete-account');
    const formDeleteAccount = document.getElementById('form-delete-account');
    const deletePasswordGroup = document.getElementById('delete-reauth-password-group');
    const deletePasswordInput = document.getElementById('delete-account-password');
    const deleteGoogleGroup = document.getElementById('delete-reauth-google-group');
    const btnDeleteReauthGoogle = document.getElementById('btn-delete-reauth-google');
    const deleteGoogleBadge = document.getElementById('delete-reauth-google-badge');
    const deleteConfirmInput = document.getElementById('delete-account-confirm-input');
    const deleteStatusEl = document.getElementById('delete-account-status');
    const btnConfirmDelete = document.getElementById('btn-confirm-delete-account');

    function prepareAndOpenDeleteModal(reauthVerified = false) {
      if (!modalDeleteAccount) return;
      if (!state.isAuthenticated) {
        showStatus(passStatusEl, 'You must be signed in to delete your account.', true);
        return;
      }
      if (state.isOffline) {
        showStatus(passStatusEl, 'Offline Mode: Deleting your account requires internet connectivity.', true);
        return;
      }
      if (deletePasswordInput) deletePasswordInput.value = '';
      if (deleteConfirmInput) deleteConfirmInput.value = '';
      if (deleteStatusEl) {
        deleteStatusEl.textContent = '';
        deleteStatusEl.style.color = '';
      }
      if (btnConfirmDelete) btnConfirmDelete.disabled = false;

      const usesPassword = state.userHasPassword !== false;
      if (deletePasswordGroup) deletePasswordGroup.hidden = !usesPassword;
      if (deleteGoogleGroup) deleteGoogleGroup.hidden = usesPassword;
      if (deleteGoogleBadge) deleteGoogleBadge.hidden = !reauthVerified;

      openModal(modalDeleteAccount);
    }

    if (btnOpenDeleteModal) {
      btnOpenDeleteModal.addEventListener('click', () => prepareAndOpenDeleteModal(Boolean(state.googleReauthVerified)));
    }

    if (modalDeleteAccount) {
      modalDeleteAccount.addEventListener('keydown', function (e) {
        if (e.key !== 'Tab') return;
        const focusable = Array.from(
          modalDeleteAccount.querySelectorAll('button:not([disabled]), input:not([type="hidden"]):not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter(el => !el.closest('[hidden]') && el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      });
    }

    if (btnDeleteReauthGoogle) {
      btnDeleteReauthGoogle.addEventListener('click', async function () {
        btnDeleteReauthGoogle.disabled = true;
        try {
          const resp = await fetch(getApiBase() + '/api/auth/sign-in/social', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Yatra-CSRF': '1' },
            credentials: 'include',
            body: JSON.stringify({
              provider: 'google',
              callbackURL: '/app.html?reauth=delete#profile'
            })
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.ok && data && data.url) {
            window.location.href = data.url;
            return;
          }
          showStatus(deleteStatusEl, (data && data.message) || 'Could not start Google re-authentication.', true);
        } catch {
          showStatus(deleteStatusEl, 'Could not reach Worker auth endpoint.', true);
        } finally {
          btnDeleteReauthGoogle.disabled = false;
        }
      });
    }

    if (formDeleteAccount) {
      formDeleteAccount.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (!state.isAuthenticated) {
          showStatus(deleteStatusEl, 'You must be signed in to delete your account.', true);
          return;
        }
        if (state.isOffline) {
          showStatus(deleteStatusEl, 'Offline Mode: Deleting your account requires internet connectivity.', true);
          return;
        }
        const usesPassword = state.userHasPassword !== false;
        const currentPassword = deletePasswordInput ? deletePasswordInput.value : '';
        if (usesPassword && !currentPassword) {
          showStatus(deleteStatusEl, 'Please enter your current password to confirm.', true);
          if (deletePasswordInput) deletePasswordInput.focus();
          return;
        }
        const confirmText = deleteConfirmInput ? deleteConfirmInput.value.trim() : '';
        if (confirmText !== 'DELETE') {
          showStatus(deleteStatusEl, 'Please type DELETE in uppercase to confirm.', true);
          if (deleteConfirmInput) deleteConfirmInput.focus();
          return;
        }

        if (btnConfirmDelete) btnConfirmDelete.disabled = true;
        showStatus(deleteStatusEl, 'Deleting account and revoking active sessions...', false);
        try {
          await apiFetch('/api/workspace/account', {
            method: 'DELETE',
            body: JSON.stringify({ confirmText, currentPassword })
          });
          clearAllUserStorage();
          state.isAuthenticated = false;
          state.userId = null;
          window.location.replace('/index.html?account=deleted');
        } catch (err) {
          showStatus(deleteStatusEl, err.message || 'Could not delete account. Your data was preserved.', true);
          if (btnConfirmDelete) btnConfirmDelete.disabled = false;
        }
      });
    }

    // Re-open Delete Account dialog automatically after fresh Google OAuth re-auth
    try {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('reauth') === 'delete') {
        state.googleReauthVerified = true;
        urlParams.delete('reauth');
        const nextQuery = urlParams.toString();
        const nextUrl = window.location.pathname + (nextQuery ? `?${nextQuery}` : '') + '#profile';
        window.history.replaceState({}, '', nextUrl);
        setTimeout(() => prepareAndOpenDeleteModal(true), 120);
      }
    } catch {}
  }

  function initTripReviews() {
    const formEl = document.getElementById('form-trip-review');
    const headingEl = document.getElementById('review-form-heading');
    const compTypeEl = document.getElementById('composer-type');
    const tabBtns = document.querySelectorAll('.ys-comp-tab');
    const ratingGroup = document.getElementById('composer-rating-group');
    const ratingEl = document.getElementById('review-rating');
    const starBtns = document.querySelectorAll('.ys-star-btn');
    const tripSelectEl = document.getElementById('review-trip-select');
    const agentGroup = document.getElementById('composer-agent-group');
    const agentSelectEl = document.getElementById('review-agent-select');
    const locationEl = document.getElementById('review-location');
    const tripTagEl = document.getElementById('composer-trip-tag');
    const bodyEl = document.getElementById('review-body');
    const mediaInput = document.getElementById('review-media-input');
    const mediaLabel = document.getElementById('composer-media-label');
    const mediaHint = document.getElementById('composer-media-hint');
    const previewsEl = document.getElementById('composer-media-previews');
    const statusEl = document.getElementById('review-form-status');
    const draftStatusEl = document.getElementById('composer-draft-status');
    const submitBtn = document.getElementById('btn-submit-review');
    const clearDraftBtn = document.getElementById('btn-clear-draft');
    const feedEl = document.getElementById('trip-reviews-feed');
    const countBadgeEl = document.getElementById('reviews-count-badge');
    const composerModal = document.getElementById('modal-post-composer');
    const btnOpenComposer = document.getElementById('btn-open-post-composer');
    const btnOpenComposerFab = document.getElementById('btn-open-post-composer-fab');
    const btnCloseComposer = document.getElementById('btn-close-post-composer');
    const composerSplitEl = document.getElementById('ys-composer-split');
    const previewCardEl = document.getElementById('ys-composer-preview-card');
    const viewTabBtns = document.querySelectorAll('.ys-comp-view-tab');

    if (!formEl || !feedEl) return;

    let lastComposerTrigger = btnOpenComposer;
    let skipUnsavedPrompt = false;
    const localObjectUrls = new Set();
    let previewCarouselIdx = 0;

    function createTrackedObjectUrl(file) {
      const objUrl = URL.createObjectURL(file);
      localObjectUrls.add(objUrl);
      return objUrl;
    }

    function revokeAllObjectUrls() {
      localObjectUrls.forEach(u => {
        try { URL.revokeObjectURL(u); } catch {}
      });
      localObjectUrls.clear();
    }

    function getAuthorInitials(name) {
      const parts = String(name || 'Traveler').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return 'TR';
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }

    function renderLivePreview() {
      if (!previewCardEl) return;
      const t = compTypeEl?.value || 'post';
      const tripOpt = tripSelectEl?.selectedOptions?.[0];
      const agentOpt = agentSelectEl?.selectedOptions?.[0];
      const previewPost = {
        id: '__preview__',
        type: t,
        authorName: state.userDisplayName || 'Traveler',
        createdAt: null,
        caption: bodyEl?.value?.trim() || '',
        rating: t === 'review' ? Number(ratingEl?.value || 5) : null,
        locationTag: locationEl?.value?.trim() || '',
        tripTag: tripTagEl?.value?.trim() || '',
        tripName: tripSelectEl?.value ? (tripOpt?.textContent || '') : '',
        agentName: (t === 'review' && agentSelectEl?.value) ? (agentOpt?.textContent || '') : '',
        verifiedTrip: Boolean(t === 'review' && pendingReviewToken),
        media: uploadedMedia.map(m => ({
          type: m.mediaType,
          url: m.localPreviewUrl || m.url,
        })),
        likeCount: 0,
        commentCount: 0,
        likedByMe: false,
        savedByMe: false,
        isOwner: false,
      };
      previewCardEl.innerHTML = buildPostCardHtml(previewPost, { isPreview: true, previewCarouselIdx });
      previewCardEl.querySelectorAll('.ys-car-prev, .ys-car-next').forEach(btn => {
        btn.addEventListener('click', () => {
          const total = previewPost.media.length;
          if (!total) return;
          previewCarouselIdx = btn.classList.contains('ys-car-next')
            ? (previewCarouselIdx + 1) % total
            : (previewCarouselIdx - 1 + total) % total;
          renderLivePreview();
        });
      });
    }

    viewTabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-comp-view') || 'write';
        if (composerSplitEl) composerSplitEl.setAttribute('data-view', view);
        viewTabBtns.forEach(b => {
          const active = b === btn;
          b.classList.toggle('btn-primary', active);
          b.classList.toggle('btn-secondary', !active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        if (view === 'preview') renderLivePreview();
      });
    });

    function hasUnsavedComposerContent() {
      return Boolean(
        (bodyEl && bodyEl.value.trim()) ||
        (locationEl && locationEl.value.trim()) ||
        (tripTagEl && tripTagEl.value.trim()) ||
        uploadedMedia.length > 0
      );
    }

    function openComposerModal(triggerEl) {
      if (triggerEl) lastComposerTrigger = triggerEl;
      if (!composerModal) return;
      renderLivePreview();
      openModal(composerModal);
      if (lastComposerTrigger) lastFocusedElement = lastComposerTrigger;
    }

    function closeComposerModal(force = false) {
      if (!composerModal || !composerModal.classList.contains('open')) return true;
      if (!force && !skipUnsavedPrompt && hasUnsavedComposerContent()) {
        if (!window.confirm('You have unsaved post content. Close the composer anyway? (Your draft is saved.)')) {
          return false;
        }
      }
      revokeAllObjectUrls();
      uploadedMedia.forEach(m => { delete m.localPreviewUrl; });
      skipUnsavedPrompt = true;
      closeAllModals(true);
      skipUnsavedPrompt = false;
      if (lastComposerTrigger && typeof lastComposerTrigger.focus === 'function') {
        lastComposerTrigger.focus();
      }
      return true;
    }

    window.__yatraBeforeCloseComposer = () => {
      if (!skipUnsavedPrompt && hasUnsavedComposerContent()) {
        if (!window.confirm('You have unsaved post content. Close the composer anyway? (Your draft is saved.)')) {
          return false;
        }
      }
      revokeAllObjectUrls();
      uploadedMedia.forEach(m => { delete m.localPreviewUrl; });
      return true;
    };

    [btnOpenComposer, btnOpenComposerFab].forEach(btn => {
      if (btn) btn.addEventListener('click', () => openComposerModal(btn));
    });
    if (btnCloseComposer) {
      btnCloseComposer.addEventListener('click', () => closeComposerModal(false));
    }

    const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
    const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
    const MAX_IMAGES = 10;
    const MAX_REEL_DURATION = 60;
    const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const VIDEO_MIMES = new Set(['video/mp4', 'video/webm']);

    let uploadedMedia = [];
    let draftTimer = null;
    let feedPosts = [];
    let pendingReviewToken = null;
    let pendingJobId = null;

    function esc(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function draftKey() {
      return `ys_review_draft_${state.userId || 'anon'}`;
    }

    function setFormStatus(msg, isError) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.style.color = isError ? 'var(--color-state-error)' : 'var(--color-state-success)';
      statusEl.style.fontWeight = '700';
    }

    function saveDraftNow() {
      try {
        const draft = {
          type: compTypeEl?.value || 'post',
          rating: Number(ratingEl?.value || 5),
          caption: bodyEl?.value || '',
          tripId: tripSelectEl?.value || '',
          agentId: agentSelectEl?.value || '',
          locationTag: locationEl?.value || '',
          tripTag: tripTagEl?.value || '',
          updatedAt: Date.now(),
        };
        localStorage.setItem(draftKey(), JSON.stringify(draft));
        if (draftStatusEl) draftStatusEl.textContent = 'Draft saved';
      } catch {}
    }

    function scheduleDraftSave() {
      if (draftStatusEl) draftStatusEl.textContent = 'Saving draft...';
      clearTimeout(draftTimer);
      draftTimer = setTimeout(saveDraftNow, 450);
    }

    function setRating(val) {
      const n = Math.min(5, Math.max(1, Number(val) || 5));
      if (ratingEl) ratingEl.value = String(n);
      starBtns.forEach(b => {
        const active = Number(b.getAttribute('data-star')) <= n;
        b.classList.toggle('btn-primary', active);
        b.classList.toggle('btn-secondary', !active);
      });
    }

    function setComposerType(nextType, keepMedia = false) {
      const t = ['post', 'reel', 'review'].includes(nextType) ? nextType : 'post';
      if (compTypeEl) compTypeEl.value = t;
      tabBtns.forEach(b => {
        const active = b.getAttribute('data-comp-type') === t;
        b.classList.toggle('btn-primary', active);
        b.classList.toggle('btn-secondary', !active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (headingEl) {
        headingEl.textContent = t === 'reel' ? 'Upload Reel' : (t === 'review' ? 'Write Review' : 'Create Post');
      }
      if (submitBtn) {
        submitBtn.textContent = t === 'reel' ? 'Publish Reel' : (t === 'review' ? 'Publish Review' : 'Publish Post');
      }
      if (ratingGroup) ratingGroup.style.display = t === 'review' ? 'block' : 'none';
      if (agentGroup) agentGroup.style.display = t === 'review' ? 'block' : 'none';

      if (mediaInput) {
        if (t === 'reel') {
          mediaInput.accept = 'video/mp4,video/webm';
          mediaInput.multiple = false;
          if (mediaLabel) mediaLabel.textContent = 'Reel Video (MP4 or WebM • Max 60 s, 50 MB)';
          if (mediaHint) mediaHint.textContent = 'Uploaded via signed R2 URL. Duration and file type are verified on client and server.';
        } else {
          mediaInput.accept = 'image/jpeg,image/png,image/webp';
          mediaInput.multiple = true;
          if (mediaLabel) mediaLabel.textContent = 'Photos (JPG, PNG, WebP • Max 5 MB each, up to 10)';
          if (mediaHint) mediaHint.textContent = 'Uploaded via signed R2 URLs. EXIF/GPS location metadata is automatically stripped from all images.';
        }
      }
      if (!keepMedia) {
        revokeAllObjectUrls();
        uploadedMedia = [];
        previewCarouselIdx = 0;
        renderMediaPreviews();
      }
      renderLivePreview();
    }

    function renderMediaPreviews() {
      if (!previewsEl) {
        renderLivePreview();
        return;
      }
      previewsEl.innerHTML = uploadedMedia.map((m, idx) => {
        const srcUrl = m.localPreviewUrl || m.url;
        const mediaEl = m.mediaType === 'video'
          ? `<video src="${esc(srcUrl)}" controls muted style="width:160px;height:110px;object-fit:cover;border-radius:6px;display:block;"></video>`
          : `<img src="${esc(srcUrl)}" alt="Uploaded media" style="width:110px;height:110px;object-fit:cover;border-radius:6px;display:block;">`;
        return `
          <div style="position:relative;border:1.5px solid var(--color-border-subtle);border-radius:8px;padding:6px;background:var(--color-surface-subtle);">
            ${mediaEl}
            <div style="font-size:0.7rem;color:var(--color-text-secondary);margin-top:4px;">${m.mediaType === 'image' ? 'EXIF stripped' : `${Math.round(m.duration || 0)}s`}</div>
            <button type="button" class="btn btn-secondary ys-rm-media" data-idx="${idx}" style="margin-top:4px;min-height:26px;padding:2px 8px;font-size:0.72rem;width:100%;">Remove</button>
          </div>
        `;
      }).join('');
      previewsEl.querySelectorAll('.ys-rm-media').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-idx'));
          const removed = uploadedMedia[idx];
          if (removed?.localPreviewUrl && localObjectUrls.has(removed.localPreviewUrl)) {
            try { URL.revokeObjectURL(removed.localPreviewUrl); } catch {}
            localObjectUrls.delete(removed.localPreviewUrl);
          }
          uploadedMedia.splice(idx, 1);
          previewCarouselIdx = 0;
          renderMediaPreviews();
        });
      });
      renderLivePreview();
    }

    function getVideoDuration(file) {
      return new Promise((resolve, reject) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        const objUrl = URL.createObjectURL(file);
        video.onloadedmetadata = () => {
          URL.revokeObjectURL(objUrl);
          resolve(video.duration);
        };
        video.onerror = () => {
          URL.revokeObjectURL(objUrl);
          reject(new Error('Could not read video metadata.'));
        };
        video.src = objUrl;
      });
    }

    async function uploadSingleFile(file, mediaType, duration = null) {
      const signRes = await apiFetch('/api/reviews/upload-url', {
        method: 'POST',
        body: JSON.stringify({ mediaType, mimeType: file.type, size: file.size, duration }),
      });
      const putRes = await fetch(signRes.uploadUrl, {
        method: 'PUT',
        credentials: 'include',
        body: file,
      });
      const putJson = await putRes.json().catch(() => ({}));
      if (!putRes.ok || !putJson.ok) {
        throw new Error(putJson.message || 'Upload failed.');
      }
      return putJson;
    }

    function syncTripAndAgentOptions() {
      if (tripSelectEl) {
        const current = tripSelectEl.value;
        tripSelectEl.innerHTML = '<option value="">No linked trip</option>' +
          (state.trips || []).map(t => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(t.destination)})</option>`).join('');
        if (current) tripSelectEl.value = current;
      }
      if (agentSelectEl && agentSelectEl.options.length <= 1) {
        fetch('/api/experts', { credentials: 'include' })
          .then(r => r.json())
          .then(data => {
            const list = Array.isArray(data?.experts) ? data.experts : [];
            agentSelectEl.innerHTML = '<option value="">No agent selected</option>' +
              list.map(a => `<option value="${esc(a.id)}">${esc(a.businessName || a.name || 'Expert')}</option>`).join('');
          })
          .catch(() => {});
      }
    }

    const filterBtns = document.querySelectorAll('.ys-feed-filter');
    const loadMoreBtn = document.getElementById('btn-feed-load-more');
    const sentinelEl = document.getElementById('feed-infinite-sentinel');
    let activeFilter = 'latest';
    let feedHasMore = false;
    let feedNextOffset = 0;
    let feedLoading = false;
    const carouselIdx = new Map();
    const commentsCache = new Map();
    const openCommentBoxes = new Set();

    function isDataSaver() {
      return Boolean(navigator.connection && navigator.connection.saveData);
    }

    function buildPostCardHtml(p, opts = {}) {
      const isPreview = Boolean(opts.isPreview);
      const stars = p.type === 'review' && p.rating ? `<span class="badge badge-saffron">${'★'.repeat(p.rating)} ${p.rating}/5</span>` : '';
      const verifiedBadge = p.verifiedTrip ? `<span class="badge badge-teal">Verified trip</span>` : '';
      const typeIcon = p.type === 'reel'
        ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>'
        : (p.type === 'review'
          ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>'
          : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>');
      const typeBadge = `<span class="ys-post-type-pill">${typeIcon}<span>${esc(p.type || 'post')}</span></span>`;
      const verifiedAuthorIcon = (p.verifiedTrip || /admin/i.test(String(p.authorName || '')))
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="#0d684c" aria-label="Verified"><path d="M12 2l7 4v6c0 5-3.5 9.74-7 11-3.5-1.26-7-6-7-11V6l7-4z"/><path d="M9 12l2 2 4-4" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        : '';
      const mediaList = Array.isArray(p.media) ? p.media : [];
      let mediaHtml = '';
      if (mediaList.length === 1 && mediaList[0].type === 'video') {
        const m = mediaList[0];
        const ds = isDataSaver();
        mediaHtml = `
          <div class="ys-reel-wrap" style="position:relative;margin-top:10px;border-radius:10px;overflow:hidden;border:1.5px solid var(--color-border-subtle);background:#0f172a;">
            <video class="ys-reel-video" src="${esc(m.url)}" muted playsinline loop ${ds && !isPreview ? 'controls preload="metadata"' : 'preload="metadata"'} style="width:100%;max-height:360px;display:block;object-fit:contain;"></video>
            ${isPreview ? `
              <div class="ys-reel-play-overlay" aria-hidden="true">
                <span class="ys-reel-play-icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                </span>
              </div>
            ` : `
              <button type="button" class="btn btn-secondary ys-mute-toggle" style="position:absolute;bottom:10px;right:10px;min-height:30px;padding:4px 10px;font-size:0.75rem;">
                ${ds ? 'Data Saver: Tap to Play' : 'Tap to Unmute'}
              </button>
            `}
          </div>`;
      } else if (mediaList.length > 0) {
        const rawIdx = isPreview ? (opts.previewCarouselIdx || 0) : (carouselIdx.get(p.id) || 0);
        const idx = Math.min(rawIdx, mediaList.length - 1);
        const cur = mediaList[idx];
        mediaHtml = `
          <div class="ys-carousel" data-post-id="${esc(p.id)}" style="position:relative;margin-top:10px;border-radius:10px;overflow:hidden;border:1.5px solid var(--color-border-subtle);background:var(--color-surface-subtle);">
            <img src="${esc(cur.url)}" alt="Post photo ${idx + 1} of ${mediaList.length}" style="width:100%;max-height:340px;object-fit:cover;display:block;">
            ${mediaList.length > 1 ? `
              <button type="button" class="btn btn-secondary ys-car-prev" data-post-id="${esc(p.id)}" aria-label="Previous photo" style="position:absolute;left:8px;top:50%;transform:translateY(-50%);min-height:32px;padding:4px 10px;">‹</button>
              <button type="button" class="btn btn-secondary ys-car-next" data-post-id="${esc(p.id)}" aria-label="Next photo" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);min-height:32px;padding:4px 10px;">›</button>
              <span style="position:absolute;bottom:8px;right:10px;background:rgba(17,24,39,0.75);color:#fff;font-size:0.74rem;padding:2px 8px;border-radius:999px;">${idx + 1} / ${mediaList.length}</span>
            ` : ''}
          </div>`;
      }

      const commentsOpen = !isPreview && openCommentBoxes.has(p.id);
      const cachedComments = !isPreview ? (commentsCache.get(p.id) || []) : [];
      const commentsSection = commentsOpen ? `
        <div class="ys-comments-box" data-post-id="${esc(p.id)}" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--color-border-subtle);">
          <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px;">
            ${cachedComments.length ? cachedComments.map(c => `<div style="font-size:0.84rem;"><strong>${esc(c.authorName)}</strong> ${esc(c.body)}</div>`).join('') : '<span style="font-size:0.8rem;color:var(--color-text-secondary);">No comments yet.</span>'}
          </div>
          <form class="ys-comment-form" data-post-id="${esc(p.id)}" style="display:flex;gap:6px;">
            <input type="text" class="modal-input ys-comment-input" placeholder="Add a comment..." maxlength="600" style="flex:1;min-height:34px;padding:4px 10px;" required>
            <button type="submit" class="btn btn-primary" style="min-height:34px;padding:4px 12px;">Post</button>
          </form>
        </div>` : '';

      const dateText = isPreview ? 'Just now' : (p.createdAt ? formatDateDDMMYY(p.createdAt) : '');
      const captionHtml = p.caption
        ? `<p class="ys-post-caption" style="position:relative;z-index:1;margin:12px 0 0;font-size:1.02rem;color:#132a21;white-space:pre-line;line-height:1.55;">${esc(p.caption)}</p>`
        : (isPreview ? `<p class="ys-post-caption" style="position:relative;z-index:1;margin:12px 0 0;color:var(--color-text-muted);font-style:italic;line-height:1.5;">Your caption will appear here as you type...</p>` : '');
      const chips = [
        p.locationTag ? `<span class="ys-tag-chip">📍 ${esc(p.locationTag)}</span>` : '',
        p.tripTag ? `<span class="ys-tag-chip">${esc(p.tripTag)}</span>` : '',
        p.tripName ? `<span class="ys-tag-chip">Trip: ${esc(p.tripName)}</span>` : '',
        p.agentName ? `<span class="ys-tag-chip">Agent: ${esc(p.agentName)}</span>` : ''
      ].filter(Boolean).join('');
      const previewDisAttr = isPreview ? 'disabled tabindex="-1"' : '';
      const likeCount = Number(p.likeCount || 0);
      const commentCount = Number(p.commentCount || 0);

      return `
        <article class="trip-review-card ys-community-card" data-post-id="${esc(p.id)}">
          <svg class="ys-post-card-bg" viewBox="0 0 260 155" fill="none" aria-hidden="true">
            <path d="M12 150 Q 95 112 156 88 Q 202 72 256 105 L256 155 L12 155 Z" fill="#cce6d7"/>
            <path d="M110 112 L110 78 L124 78 L124 64 L132 56 L140 64 L140 78 L156 78 L156 58 L164 46 L172 58 L172 78 L188 78 L188 52 C188 42 198 36 198 36 C198 36 208 42 208 52 L208 78 L224 78 L224 62 L232 54 L240 62 L240 112 Z" fill="#8bbda2"/>
            <path d="M74 62 C 110 48, 128 38, 134 24 C 138 14, 128 12, 124 20 C 120 28, 142 36, 174 22" stroke="#5aa17f" stroke-width="1.6" stroke-dasharray="4 4" stroke-linecap="round"/>
            <path d="M178 16 L192 14 L183 25 L181 20 Z" fill="#2f7d5d"/>
          </svg>
          <div class="ys-post-card-header">
            <div class="ys-author-row">
              <span class="ys-author-avatar" aria-hidden="true">${esc(getAuthorInitials(p.authorName))}</span>
              <div>
                <div class="ys-post-author-name">
                  <span>${esc(p.authorName || 'Traveler')}</span>
                  ${verifiedAuthorIcon}
                </div>
                <div class="ys-post-date-row">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                  <span>${esc(dateText)}</span>
                </div>
              </div>
            </div>
            ${!isPreview ? `
              <div class="ys-post-menu-wrap">
                <button type="button" class="ys-post-menu-btn" data-post-id="${esc(p.id)}" aria-label="Post options" aria-expanded="false">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                </button>
                <div class="ys-post-menu-dropdown" role="menu">
                  ${p.isOwner ? `
                    <button type="button" class="ys-post-menu-item ys-post-edit" data-post-id="${esc(p.id)}" role="menuitem">Edit</button>
                    <button type="button" class="ys-post-menu-item is-danger ys-post-del" data-post-id="${esc(p.id)}" role="menuitem">Delete</button>
                  ` : ''}
                  <button type="button" class="ys-post-menu-item ys-post-share" data-post-id="${esc(p.id)}" role="menuitem">Copy Link</button>
                  <button type="button" class="ys-post-menu-item ys-post-report" data-post-id="${esc(p.id)}" role="menuitem">Report</button>
                </div>
              </div>
            ` : ''}
          </div>
          <div class="ys-post-badges-row">
            ${typeBadge}${stars}${verifiedBadge}
          </div>
          ${captionHtml}
          ${chips ? `<div class="ys-tag-chips" style="position:relative;z-index:1;">${chips}</div>` : ''}
          ${p.agentReply ? `<div style="position:relative;z-index:1;margin-top:8px;padding:8px 10px;border-left:3px solid var(--color-brand-saffron);background:var(--color-surface-subtle);font-size:0.84rem;"><strong>Agent Reply:</strong> ${esc(p.agentReply)}</div>` : ''}
          ${mediaHtml}
          <div class="ys-post-actions-bar">
            <button type="button" ${previewDisAttr} class="ys-action-pill ${p.likedByMe ? 'is-active' : ''} ys-post-like" data-post-id="${esc(p.id)}" aria-pressed="${p.likedByMe ? 'true' : 'false'}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="${p.likedByMe ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              <span>${likeCount}</span>
            </button>
            <button type="button" ${previewDisAttr} class="ys-action-pill ys-post-cmt" data-post-id="${esc(p.id)}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              <span>${commentCount}</span>
            </button>
            <button type="button" ${previewDisAttr} class="ys-action-pill ${p.savedByMe ? 'is-active' : ''} ys-post-save" data-post-id="${esc(p.id)}" aria-pressed="${p.savedByMe ? 'true' : 'false'}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="${p.savedByMe ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
              <span>${p.savedByMe ? 'Saved' : 'Save'}</span>
            </button>
            <button type="button" ${previewDisAttr} class="ys-action-pill ys-post-share" data-post-id="${esc(p.id)}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
              <span>Share</span>
            </button>
            <button type="button" ${previewDisAttr} class="ys-action-pill ys-post-report" data-post-id="${esc(p.id)}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
              <span>Report</span>
            </button>
          </div>
          ${commentsSection}
        </article>
      `;
    }

    let videoObserver = null;
    function setupVideoAutoplay() {
      if (videoObserver) videoObserver.disconnect();
      if (isDataSaver() || typeof IntersectionObserver === 'undefined') return;
      videoObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          const vid = entry.target;
          if (entry.isIntersecting) {
            vid.play().catch(() => {});
          } else {
            vid.pause();
          }
        });
      }, { threshold: 0.6 });
      feedEl.querySelectorAll('.ys-reel-video').forEach(v => videoObserver.observe(v));
    }

    function renderFeedPreview(append = false, newItems = [], justPublished = false) {
      if (countBadgeEl) countBadgeEl.textContent = `${feedPosts.length} Post${feedPosts.length === 1 ? '' : 's'}`;
      if (!feedPosts.length) {
        feedEl.innerHTML = `
          <div class="reviews-empty-card">
            <svg class="reviews-empty-monuments" viewBox="0 0 900 130" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 130 L0 98 L28 98 L28 74 L40 62 L52 74 L52 98 L74 98 L74 82 L88 82 L88 54 L108 38 L128 54 L128 82 L144 82 L144 98 L178 98 L178 130 Z" fill="rgba(195,176,142,0.22)"/>
              <path d="M710 130 L710 92 L738 92 L738 72 L752 60 L766 72 L766 92 L790 92 L790 54 C790 36 814 26 814 26 C814 26 838 36 838 54 L838 92 L864 92 L864 74 L876 62 L888 74 L888 92 L900 92 L900 130 Z" fill="rgba(195,176,142,0.22)"/>
              <path d="M0 130 Q 45 92 92 130 Z M808 130 Q 854 90 900 130 Z" fill="rgba(16,55,40,0.12)"/>
            </svg>
            <div class="reviews-empty-illus" aria-hidden="true">
              <svg width="164" height="106" viewBox="0 0 164 106" fill="none">
                <path d="M24 38 L58 28 L96 40 L132 30 L132 82 L96 92 L58 80 L24 90 Z" fill="#e5efe5" stroke="#103728" stroke-width="2" stroke-linejoin="round"/>
                <path d="M58 28 L58 80 M96 40 L96 92" stroke="#103728" stroke-width="1.6" stroke-dasharray="3 3" opacity="0.5"/>
                <path d="M36 62 C 50 52, 74 72, 118 54" stroke="#0f6b56" stroke-width="2" stroke-dasharray="4 4" stroke-linecap="round"/>
                <path d="M77 6 C68.7 6 62 12.7 62 21 C62 32.5 77 48 77 48 C77 48 92 32.5 92 21 C92 12.7 85.3 6 77 6 Z" fill="#f59e0b" stroke="#103728" stroke-width="2"/>
                <circle cx="77" cy="21" r="5.5" fill="#ffffff"/>
                <g transform="translate(94 52) rotate(-6)">
                  <rect x="0" y="6" width="46" height="32" rx="6" fill="#103728"/>
                  <path d="M12 6 L16 0 L30 0 L34 6 Z" fill="#103728"/>
                  <circle cx="23" cy="22" r="9.5" fill="#ffffff" stroke="#a7f3d0" stroke-width="2.5"/>
                  <circle cx="23" cy="22" r="5" fill="#0f6b56"/>
                  <circle cx="37" cy="13" r="2.2" fill="#f59e0b"/>
                </g>
                <path d="M14 26 L8 22 M12 36 L4 36 M148 22 L156 18 M152 34 L160 34" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/>
              </svg>
            </div>
            <h3 class="reviews-empty-title">No community posts yet</h3>
            <p class="reviews-empty-desc">Be the first to share your travel experiences, review trips, or ask fellow travellers for tips!</p>
            <button type="button" class="btn reviews-empty-cta" id="btn-empty-create-post">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              <span>Create Your First Post</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>`;
        const emptyBtn = document.getElementById('btn-empty-create-post');
        if (emptyBtn) {
          emptyBtn.addEventListener('click', () => openComposerModal(emptyBtn));
        }
        if (loadMoreBtn) loadMoreBtn.style.display = 'none';
        return;
      }
      if (append && newItems.length) {
        // Append only new nodes so keyboard focus on existing cards/buttons is preserved
        const frag = document.createDocumentFragment();
        const tmp = document.createElement('div');
        tmp.innerHTML = newItems.map(buildPostCardHtml).join('');
        while (tmp.firstElementChild) frag.appendChild(tmp.firstElementChild);
        feedEl.appendChild(frag);
      } else {
        feedEl.innerHTML = feedPosts.map(buildPostCardHtml).join('');
        if (justPublished) {
          const firstCard = feedEl.querySelector('.trip-review-card');
          if (firstCard) firstCard.classList.add('ys-post-enter');
        }
      }
      if (loadMoreBtn) {
        loadMoreBtn.style.display = feedHasMore ? 'inline-flex' : 'none';
      }
      setupVideoAutoplay();
    }

    async function loadPosts(append = false) {
      if (feedLoading) return;
      syncTripAndAgentOptions();
      if (!state.isAuthenticated) {
        renderFeedPreview(false);
        return;
      }
      feedLoading = true;
      try {
        const offset = append ? feedNextOffset : 0;
        const res = await apiFetch(`/api/reviews/posts?filter=${encodeURIComponent(activeFilter)}&limit=6&offset=${offset}`);
        const items = Array.isArray(res.posts) ? res.posts : [];
        feedHasMore = Boolean(res.hasMore);
        feedNextOffset = res.nextOffset ?? 0;
        if (append) {
          feedPosts = [...feedPosts, ...items];
          renderFeedPreview(true, items);
        } else {
          feedPosts = items;
          renderFeedPreview(false);
        }
      } catch {
        if (!append) {
          feedPosts = [];
          renderFeedPreview(false);
        }
      } finally {
        feedLoading = false;
      }
    }

    window.__yatraRenderReviews = () => loadPosts(false);

    filterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        activeFilter = btn.getAttribute('data-filter') || 'latest';
        filterBtns.forEach(b => {
          const active = b === btn;
          b.classList.toggle('btn-primary', active);
          b.classList.toggle('btn-secondary', !active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        loadPosts(false);
      });
    });

    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => loadPosts(true));
    }

    if (sentinelEl && typeof IntersectionObserver !== 'undefined') {
      const infObs = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting) && feedHasMore && !feedLoading) {
          loadPosts(true);
        }
      }, { rootMargin: '120px' });
      infObs.observe(sentinelEl);
    }

    document.addEventListener('click', e => {
      if (!e.target.closest('.ys-post-menu-wrap')) {
        feedEl.querySelectorAll('.ys-post-menu-dropdown.is-open').forEach(m => {
          m.classList.remove('is-open');
          m.previousElementSibling?.setAttribute('aria-expanded', 'false');
        });
      }
    });

    feedEl.addEventListener('click', async e => {
      const menuBtn = e.target.closest('.ys-post-menu-btn');
      if (menuBtn) {
        const dropdown = menuBtn.nextElementSibling;
        const willOpen = dropdown && !dropdown.classList.contains('is-open');
        feedEl.querySelectorAll('.ys-post-menu-dropdown.is-open').forEach(m => {
          m.classList.remove('is-open');
          m.previousElementSibling?.setAttribute('aria-expanded', 'false');
        });
        if (dropdown && willOpen) {
          dropdown.classList.add('is-open');
          menuBtn.setAttribute('aria-expanded', 'true');
        }
        return;
      }
      const muteBtn = e.target.closest('.ys-mute-toggle');
      if (muteBtn) {
        const vid = muteBtn.parentElement?.querySelector('.ys-reel-video');
        if (vid) {
          if (vid.paused) vid.play().catch(() => {});
          vid.muted = !vid.muted;
          muteBtn.textContent = vid.muted ? 'Tap to Unmute' : 'Sound On';
        }
        return;
      }

      const prevBtn = e.target.closest('.ys-car-prev');
      const nextBtn = e.target.closest('.ys-car-next');
      if (prevBtn || nextBtn) {
        const pid = (prevBtn || nextBtn).getAttribute('data-post-id');
        const p = feedPosts.find(x => x.id === pid);
        if (!p || !p.media?.length) return;
        const cur = carouselIdx.get(pid) || 0;
        const next = prevBtn
          ? (cur - 1 + p.media.length) % p.media.length
          : (cur + 1) % p.media.length;
        carouselIdx.set(pid, next);
        renderFeedPreview(false);
        return;
      }

      const likeBtn = e.target.closest('.ys-post-like');
      if (likeBtn) {
        const pid = likeBtn.getAttribute('data-post-id');
        try {
          const res = await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}/like`, { method: 'POST' });
          feedPosts = feedPosts.map(p => p.id === pid ? { ...p, likedByMe: res.liked, likeCount: res.likeCount } : p);
          renderFeedPreview(false);
        } catch (err) { showToast(err.message || 'Could not update like.'); }
        return;
      }

      const saveBtn = e.target.closest('.ys-post-save');
      if (saveBtn) {
        const pid = saveBtn.getAttribute('data-post-id');
        try {
          const res = await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}/save`, { method: 'POST' });
          feedPosts = feedPosts.map(p => p.id === pid ? { ...p, savedByMe: res.saved, saveCount: res.saveCount } : p);
          renderFeedPreview(false);
        } catch (err) { showToast(err.message || 'Could not update save.'); }
        return;
      }

      const cmtBtn = e.target.closest('.ys-post-cmt');
      if (cmtBtn) {
        const pid = cmtBtn.getAttribute('data-post-id');
        if (openCommentBoxes.has(pid)) {
          openCommentBoxes.delete(pid);
          renderFeedPreview(false);
        } else {
          openCommentBoxes.add(pid);
          try {
            const res = await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}/comments`);
            commentsCache.set(pid, res.comments || []);
          } catch {}
          renderFeedPreview(false);
        }
        return;
      }

      const shareBtn = e.target.closest('.ys-post-share');
      if (shareBtn) {
        const pid = shareBtn.getAttribute('data-post-id');
        const link = `${window.location.origin}/app.html?post=${encodeURIComponent(pid)}#section-trip-reviews`;
        await navigator.clipboard.writeText(link).catch(() => {});
        showToast('Post link copied to clipboard.');
        return;
      }

      const editBtn = e.target.closest('.ys-post-edit');
      if (editBtn) {
        const pid = editBtn.getAttribute('data-post-id');
        const p = feedPosts.find(x => x.id === pid);
        if (!p) return;
        const nextCaption = window.prompt('Edit your caption:', p.caption);
        if (nextCaption === null) return;
        try {
          const res = await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}`, {
            method: 'PUT',
            body: JSON.stringify({ caption: nextCaption }),
          });
          feedPosts = feedPosts.map(x => x.id === pid ? { ...x, caption: res.post.caption } : x);
          renderFeedPreview(false);
          showToast('Post updated.');
        } catch (err) { showToast(err.message || 'Could not update post.'); }
        return;
      }

      const delBtn = e.target.closest('.ys-post-del');
      if (delBtn) {
        const pid = delBtn.getAttribute('data-post-id');
        if (!window.confirm('Delete this post?')) return;
        try {
          await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}`, { method: 'DELETE' });
          feedPosts = feedPosts.filter(x => x.id !== pid);
          renderFeedPreview(false);
          showToast('Post deleted.');
        } catch (err) { showToast(err.message || 'Could not delete post.'); }
        return;
      }

      const repBtn = e.target.closest('.ys-post-report');
      if (repBtn) {
        const pid = repBtn.getAttribute('data-post-id');
        const reason = window.prompt('Report reason (spam, harassment, misleading, inappropriate, other):', 'spam');
        if (!reason) return;
        try {
          const res = await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}/report`, {
            method: 'POST',
            body: JSON.stringify({ reason: reason.trim().toLowerCase() }),
          });
          if (res.autoHidden) {
            feedPosts = feedPosts.filter(x => x.id !== pid);
            renderFeedPreview(false);
            showToast('Post hidden pending admin review.');
          } else {
            showToast('Report submitted to moderators.');
          }
        } catch (err) { showToast(err.message || 'Could not submit report.'); }
      }
    });

    feedEl.addEventListener('submit', async e => {
      const form = e.target.closest('.ys-comment-form');
      if (!form) return;
      e.preventDefault();
      const pid = form.getAttribute('data-post-id');
      const input = form.querySelector('.ys-comment-input');
      const body = input?.value?.trim() || '';
      if (!body) return;
      try {
        const res = await apiFetch(`/api/reviews/posts/${encodeURIComponent(pid)}/comments`, {
          method: 'POST',
          body: JSON.stringify({ body }),
        });
        const list = commentsCache.get(pid) || [];
        commentsCache.set(pid, [...list, res.comment]);
        feedPosts = feedPosts.map(p => p.id === pid ? { ...p, commentCount: Number(p.commentCount || 0) + 1 } : p);
        renderFeedPreview(false);
      } catch (err) {
        showToast(err.message || 'Could not post comment.');
      }
    });

    tabBtns.forEach(b => {
      b.addEventListener('click', () => {
        setComposerType(b.getAttribute('data-comp-type') || 'post');
        scheduleDraftSave();
      });
    });

    starBtns.forEach(b => {
      b.addEventListener('click', () => {
        setRating(b.getAttribute('data-star'));
        renderLivePreview();
        scheduleDraftSave();
      });
    });

    [bodyEl, tripSelectEl, agentSelectEl, locationEl, tripTagEl].forEach(el => {
      if (el) el.addEventListener('input', () => {
        renderLivePreview();
        scheduleDraftSave();
      });
      if (el) el.addEventListener('change', () => {
        renderLivePreview();
        scheduleDraftSave();
      });
    });

    if (mediaInput) {
      mediaInput.addEventListener('change', async () => {
        const files = Array.from(mediaInput.files || []);
        if (!files.length) return;
        const type = compTypeEl?.value || 'post';
        setFormStatus('', false);

        try {
          if (type === 'reel') {
            const file = files[0];
            if (!VIDEO_MIMES.has(file.type)) throw new Error('Reels must be MP4 or WebM.');
            if (file.size > MAX_VIDEO_BYTES) throw new Error('Reels must be 50 MB or smaller.');
            const duration = await getVideoDuration(file);
            if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_REEL_DURATION) {
              throw new Error('Reels must be 60 seconds or shorter.');
            }
            const localPreviewUrl = createTrackedObjectUrl(file);
            setFormStatus('Uploading reel to R2...', false);
            const up = await uploadSingleFile(file, 'video', duration);
            up.localPreviewUrl = localPreviewUrl;
            uploadedMedia = [up];
          } else {
            if (uploadedMedia.length + files.length > MAX_IMAGES) {
              throw new Error(`Maximum ${MAX_IMAGES} images allowed per post.`);
            }
            for (const file of files) {
              if (!IMAGE_MIMES.has(file.type)) throw new Error('Images must be JPG, PNG, or WebP.');
              if (file.size > MAX_IMAGE_BYTES) throw new Error('Each image must be 5 MB or smaller.');
              const localPreviewUrl = createTrackedObjectUrl(file);
              setFormStatus(`Uploading ${file.name} via signed R2 URL...`, false);
              const up = await uploadSingleFile(file, 'image', null);
              up.localPreviewUrl = localPreviewUrl;
              uploadedMedia.push(up);
            }
          }
          renderMediaPreviews();
          setFormStatus('Media uploaded and verified.', false);
        } catch (err) {
          setFormStatus(err.message || 'Could not upload media.', true);
        } finally {
          mediaInput.value = '';
        }
      });
    }

    if (clearDraftBtn) {
      clearDraftBtn.addEventListener('click', () => {
        localStorage.removeItem(draftKey());
        revokeAllObjectUrls();
        if (bodyEl) bodyEl.value = '';
        if (locationEl) locationEl.value = '';
        if (tripTagEl) tripTagEl.value = '';
        if (tripSelectEl) tripSelectEl.value = '';
        if (agentSelectEl) agentSelectEl.value = '';
        setRating(5);
        uploadedMedia = [];
        previewCarouselIdx = 0;
        renderMediaPreviews();
        if (draftStatusEl) draftStatusEl.textContent = 'Draft cleared';
        setFormStatus('', false);
      });
    }

    formEl.addEventListener('submit', async e => {
      e.preventDefault();
      const type = compTypeEl?.value || 'post';
      const caption = bodyEl?.value?.trim() || '';
      if (!caption) {
        setFormStatus('Please write a caption or review.', true);
        return;
      }
      if (type === 'reel' && uploadedMedia.length !== 1) {
        setFormStatus('Please upload 1 MP4 or WebM video for your reel.', true);
        return;
      }
      submitBtn.disabled = true;
      setFormStatus('Publishing...', false);
      try {
        const payload = {
          type,
          caption,
          rating: type === 'review' ? Number(ratingEl?.value || 5) : null,
          tripId: tripSelectEl?.value || null,
          agentId: type === 'review' ? (agentSelectEl?.value || null) : null,
          jobId: type === 'review' ? pendingJobId : null,
          reviewToken: type === 'review' ? pendingReviewToken : null,
          locationTag: locationEl?.value?.trim() || '',
          tripTag: tripTagEl?.value?.trim() || '',
          media: uploadedMedia.map(m => ({
            r2Key: m.r2Key,
            mediaType: m.mediaType,
            mimeType: m.mimeType,
            size: m.size,
            duration: m.duration,
          })),
        };
        const res = await apiFetch('/api/reviews/posts', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const createdPost = {
          ...res.post,
          isOwner: true,
          authorName: res.post?.authorName || state.userDisplayName || 'Traveler',
        };
        feedPosts = [createdPost, ...feedPosts];
        pendingReviewToken = null;
        pendingJobId = null;
        localStorage.removeItem(draftKey());
        if (bodyEl) bodyEl.value = '';
        if (locationEl) locationEl.value = '';
        if (tripTagEl) tripTagEl.value = '';
        uploadedMedia = [];
        renderMediaPreviews();
        if (draftStatusEl) draftStatusEl.textContent = 'Published';
        setFormStatus('', false);
        closeComposerModal(true);
        renderFeedPreview(false, [], true);
        showToast('Published!');
      } catch (err) {
        setFormStatus(err.message || 'Could not publish.', true);
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Restore draft if present
    function restoreReviewDraft() {
      try {
        const saved = JSON.parse(localStorage.getItem(draftKey()) || 'null');
        if (saved) {
          setComposerType(saved.type || 'post', true);
          setRating(saved.rating || 5);
          if (bodyEl && saved.caption) bodyEl.value = saved.caption;
          if (locationEl && saved.locationTag) locationEl.value = saved.locationTag;
          if (tripTagEl && saved.tripTag) tripTagEl.value = saved.tripTag;
          if (draftStatusEl && saved.caption) draftStatusEl.textContent = 'Draft restored';
          renderLivePreview();
        } else {
          setComposerType('post', true);
          setRating(5);
        }
      } catch {
        setComposerType('post', true);
        setRating(5);
      }
    }
    window.__yatraRestoreReviewDraft = restoreReviewDraft;
    restoreReviewDraft();

    loadPosts();

    // Pre-fill verified review invite if ?reviewToken=... is in URL
    const urlParams = new URLSearchParams(window.location.search);
    const revTok = urlParams.get('reviewToken');
    if (revTok && state.isAuthenticated) {
      apiFetch(`/api/reviews/invite/${encodeURIComponent(revTok)}`)
        .then(res => {
          if (res?.ok && res.invite) {
            pendingReviewToken = res.invite.token;
            pendingJobId = res.invite.jobId;
            setComposerType('review', true);
            syncTripAndAgentOptions();
            setTimeout(() => {
              if (agentSelectEl && res.invite.agentId) agentSelectEl.value = res.invite.agentId;
            }, 350);
            if (locationEl && res.invite.city && !locationEl.value) locationEl.value = res.invite.city;
            setFormStatus(`Verified trip review invite for ${res.invite.agentName || 'your expert'}.`, false);
            openComposerModal(btnOpenComposer);
            if (res.invite.googlePlaceId && statusEl) {
              const gLink = document.createElement('a');
              gLink.href = `https://search.google.com/local/writereview?placeid=${encodeURIComponent(res.invite.googlePlaceId)}`;
              gLink.target = '_blank';
              gLink.rel = 'noopener noreferrer';
              gLink.className = 'btn btn-secondary';
              gLink.style.cssText = 'margin-left:8px;min-height:28px;padding:3px 10px;font-size:0.78rem;';
              gLink.textContent = 'Review us on Google too ↗';
              statusEl.appendChild(gLink);
            }
          }
        })
        .catch(err => setFormStatus(err.message || 'Review invite link is invalid or expired.', true));
    }
  }

  function _unusedLegacyInitTripReviews() {
    const formEl = document.getElementById('form-trip-review');
    const headingEl = document.getElementById('review-form-heading');
    const editIdEl = document.getElementById('review-edit-id');
    const tripSelectEl = document.getElementById('review-trip-select');
    const titleEl = document.getElementById('review-title');
    const locationEl = document.getElementById('review-location');
    const ratingEl = document.getElementById('review-rating');
    const bodyEl = document.getElementById('review-body');
    const photoInput = document.getElementById('review-photo-input');
    const photoPreviewWrap = document.getElementById('review-photo-preview-wrap');
    const photoPreviewImg = document.getElementById('review-photo-preview');
    const removePhotoBtn = document.getElementById('btn-remove-review-photo');
    const statusEl = document.getElementById('review-form-status');
    const submitBtn = document.getElementById('btn-submit-review');
    const cancelEditBtn = document.getElementById('btn-cancel-review-edit');
    const feedEl = document.getElementById('trip-reviews-feed');
    const countBadgeEl = document.getElementById('reviews-count-badge');
    const googleLinkEl = document.getElementById('link-google-review');

    if (!formEl || !feedEl) return;

    const MAX_PHOTO_BYTES = 250 * 1024;
    const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
    let pendingPhotoDataUrl = null;
    let photoTouched = false;

    function setFormStatus(msg, isError) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.style.color = isError ? 'var(--color-state-error)' : 'var(--color-state-success)';
      statusEl.style.fontWeight = '700';
    }

    function updateGoogleReviewLink() {
      if (!googleLinkEl) return;
      const loc = (locationEl && locationEl.value.trim()) ||
        (state.trips.find(t => t.id === state.activeTripId)?.destination) ||
        'India Travel';
      googleLinkEl.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc)}`;
    }

    function syncTripOptions() {
      if (!tripSelectEl) return;
      const cur = tripSelectEl.value;
      tripSelectEl.innerHTML = '<option value="">General Travel Review</option>' +
        (state.trips || []).map(t => `<option value="${escapeHtmlAttr(t.id)}">${escapeHtmlAttr(t.name)} (${escapeHtmlAttr(t.destination)})</option>`).join('');
      if (cur) tripSelectEl.value = cur;
    }

    function resetReviewForm() {
      if (editIdEl) editIdEl.value = '';
      if (headingEl) headingEl.textContent = 'Write a Private Trip Review';
      if (submitBtn) submitBtn.textContent = 'Save Private Review';
      if (cancelEditBtn) cancelEditBtn.style.display = 'none';
      formEl.reset();
      pendingPhotoDataUrl = null;
      photoTouched = false;
      if (photoPreviewWrap) photoPreviewWrap.style.display = 'none';
      if (photoPreviewImg) photoPreviewImg.removeAttribute('src');
      updateGoogleReviewLink();
    }

    if (locationEl) locationEl.addEventListener('input', updateGoogleReviewLink);

    if (photoInput) {
      photoInput.addEventListener('change', function () {
        const file = photoInput.files && photoInput.files[0];
        if (!file) return;
        if (!ALLOWED_MIMES.has(file.type)) {
          setFormStatus('Only JPEG, PNG, or WebP photos are supported. Videos and reels are not supported.', true);
          photoInput.value = '';
          return;
        }
        if (file.size > MAX_PHOTO_BYTES) {
          setFormStatus('Photo must be 250 KB or smaller for free D1 storage.', true);
          photoInput.value = '';
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          pendingPhotoDataUrl = typeof reader.result === 'string' ? reader.result : null;
          photoTouched = true;
          if (pendingPhotoDataUrl && photoPreviewImg && photoPreviewWrap) {
            photoPreviewImg.src = pendingPhotoDataUrl;
            photoPreviewWrap.style.display = 'block';
          }
          setFormStatus('', false);
        };
        reader.readAsDataURL(file);
      });
    }

    if (removePhotoBtn) {
      removePhotoBtn.addEventListener('click', () => {
        pendingPhotoDataUrl = null;
        photoTouched = true;
        if (photoInput) photoInput.value = '';
        if (photoPreviewWrap) photoPreviewWrap.style.display = 'none';
        if (photoPreviewImg) photoPreviewImg.removeAttribute('src');
      });
    }

    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => {
        resetReviewForm();
        setFormStatus('', false);
      });
    }

    function renderReviewsFeed() {
      syncTripOptions();
      updateGoogleReviewLink();
      const reviews = Array.isArray(state.reviews) ? state.reviews : [];
      if (countBadgeEl) countBadgeEl.textContent = `${reviews.length} Review${reviews.length === 1 ? '' : 's'}`;

      if (!reviews.length) {
        feedEl.innerHTML = '<div class="empty-state-card" style="padding: var(--space-lg);"><h3 class="empty-state-title">No private reviews yet</h3><p class="empty-state-desc">Write a reflection or memory from your trip on the left. Only your account can see these reviews.</p></div>';
        return;
      }

      feedEl.innerHTML = reviews.map(rev => {
        const stars = '★'.repeat(Math.max(1, Math.min(5, rev.rating || 5))) + '☆'.repeat(5 - Math.max(1, Math.min(5, rev.rating || 5)));
        const dateStr = rev.createdAt ? new Date(rev.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Recent';
        const linkedTrip = rev.tripId ? (state.trips.find(t => t.id === rev.tripId)?.name || '') : '';
        return `
          <article class="widget-card" data-review-id="${escapeHtmlAttr(rev.id)}" style="padding: 16px; border: 1px solid var(--color-border-subtle); box-shadow: none;">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; margin-bottom: 8px;">
              <div>
                <h3 style="font-size: 1rem; margin: 0 0 4px;">${escapeHtmlAttr(rev.title)}</h3>
                <div style="font-size: 0.75rem; color: var(--color-text-muted);">
                  ${rev.location ? `${escapeHtmlAttr(rev.location)} • ` : ''}${linkedTrip ? `${escapeHtmlAttr(linkedTrip)} • ` : ''}${dateStr}
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 6px;">
                <span class="badge badge-teal" style="font-size: 0.6875rem;">Private</span>
                <span style="color: var(--color-brand-saffron); font-weight: 700; letter-spacing: 1px;" aria-label="Rated ${rev.rating} out of 5">${stars}</span>
              </div>
            </div>
            <p style="font-size: 0.875rem; color: var(--color-text-secondary); line-height: 1.55; margin: 0 0 12px; white-space: pre-wrap;">${escapeHtmlAttr(rev.body)}</p>
            ${rev.photoDataUrl ? `<img src="${escapeHtmlAttr(rev.photoDataUrl)}" alt="Trip review attachment" style="width: 100%; max-height: 260px; object-fit: cover; border-radius: var(--radius-sm); margin-bottom: 12px; border: 1px solid var(--color-border-subtle);">` : ''}
            <div style="display: flex; gap: 8px; justify-content: flex-end; border-top: 1px solid var(--color-border-subtle); padding-top: 10px;">
              <button type="button" class="btn btn-secondary btn-edit-review" style="min-height: 34px; padding: 4px 12px; font-size: 0.8125rem;">Edit</button>
              <button type="button" class="btn btn-secondary btn-delete-review" style="min-height: 34px; padding: 4px 12px; font-size: 0.8125rem; color: var(--color-state-error); border-color: var(--color-state-error);">Delete</button>
            </div>
          </article>
        `;
      }).join('');
    }

    window.__yatraRenderReviews = renderReviewsFeed;

    feedEl.addEventListener('click', async function (e) {
      const card = e.target.closest('[data-review-id]');
      if (!card) return;
      const reviewId = card.getAttribute('data-review-id');
      const rev = (state.reviews || []).find(r => r.id === reviewId);
      if (!rev) return;

      if (e.target.closest('.btn-edit-review')) {
        if (editIdEl) editIdEl.value = rev.id;
        if (headingEl) headingEl.textContent = 'Edit Private Trip Review';
        if (submitBtn) submitBtn.textContent = 'Update Private Review';
        if (cancelEditBtn) cancelEditBtn.style.display = 'inline-flex';
        if (tripSelectEl) tripSelectEl.value = rev.tripId || '';
        if (titleEl) titleEl.value = rev.title || '';
        if (locationEl) locationEl.value = rev.location || '';
        if (ratingEl) ratingEl.value = String(rev.rating || 5);
        if (bodyEl) bodyEl.value = rev.body || '';
        pendingPhotoDataUrl = rev.photoDataUrl || null;
        photoTouched = false;
        if (rev.photoDataUrl && photoPreviewImg && photoPreviewWrap) {
          photoPreviewImg.src = rev.photoDataUrl;
          photoPreviewWrap.style.display = 'block';
        } else if (photoPreviewWrap) {
          photoPreviewWrap.style.display = 'none';
        }
        updateGoogleReviewLink();
        if (titleEl) titleEl.focus();
        return;
      }

      if (e.target.closest('.btn-delete-review')) {
        if (!confirm('Delete this private trip review permanently?')) return;
        if (state.isAuthenticated) {
          try {
            await apiFetch(`/api/workspace/reviews/${encodeURIComponent(reviewId)}`, { method: 'DELETE' });
          } catch (err) {
            setFormStatus(err.message || 'Could not delete review.', true);
            return;
          }
        }
        state.reviews = (state.reviews || []).filter(r => r.id !== reviewId);
        renderReviewsFeed();
        showToast('Private trip review deleted.');
      }
    });

    formEl.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (state.isOffline) {
        setFormStatus('Offline Mode: Saving trip reviews requires internet connectivity.', true);
        return;
      }
      const editId = editIdEl ? editIdEl.value.trim() : '';
      const title = titleEl ? titleEl.value.trim() : '';
      const location = locationEl ? locationEl.value.trim() : '';
      const rating = ratingEl ? parseInt(ratingEl.value, 10) : 5;
      const body = bodyEl ? bodyEl.value.trim() : '';
      const tripId = tripSelectEl && tripSelectEl.value ? tripSelectEl.value : null;

      if (!title || !body) {
        setFormStatus('Please enter a review title and review notes.', true);
        return;
      }

      if (editId) {
        const payload = { title, location, rating, body };
        if (photoTouched) payload.photoDataUrl = pendingPhotoDataUrl;
        if (state.isAuthenticated) {
          try {
            const res = await apiFetch(`/api/workspace/reviews/${encodeURIComponent(editId)}`, {
              method: 'PATCH',
              body: JSON.stringify(payload)
            });
            state.reviews = (state.reviews || []).map(r => (r.id === editId ? res.review : r));
          } catch (err) {
            setFormStatus(err.message || 'Could not update review.', true);
            return;
          }
        }
        resetReviewForm();
        renderReviewsFeed();
        setFormStatus('Private review updated.', false);
        showToast('Trip review updated!');
        return;
      }

      if (state.isAuthenticated) {
        try {
          const res = await apiFetch('/api/workspace/reviews', {
            method: 'POST',
            body: JSON.stringify({ tripId, title, location, rating, body, photoDataUrl: pendingPhotoDataUrl })
          });
          state.reviews = [res.review, ...(state.reviews || [])];
        } catch (err) {
          setFormStatus(err.message || 'Could not save review.', true);
          return;
        }
      } else {
        state.reviews = [{
          id: `rev-${Date.now()}`,
          tripId,
          title,
          location,
          rating,
          body,
          photoDataUrl: pendingPhotoDataUrl,
          visibility: 'private',
          createdAt: Date.now()
        }, ...(state.reviews || [])];
      }

      resetReviewForm();
      renderReviewsFeed();
      setFormStatus('Private review saved to D1.', false);
      showToast('Private trip review saved!');
    });

    renderReviewsFeed();
  }

  function loadAndMountBookings(initialTab) {
    const rootEl = document.getElementById('bookings-flight-root');
    if (!rootEl) return;
    if (!document.getElementById('yatra-booking-css')) {
      const link = document.createElement('link');
      link.id = 'yatra-booking-css';
      link.rel = 'stylesheet';
      link.href = new URL('booking/booking.css', window.location.href).href;
      document.head.appendChild(link);
    }
    const bookingJsUrl = new URL('booking/booking.js', window.location.href).href;
    import(bookingJsUrl)
      .then(mod => {
        if (!mod || typeof mod.initBookingsModule !== 'function') {
          throw new Error('Bookings module did not export initBookingsModule');
        }
        mod.initBookingsModule(rootEl, { switchSection, initialTab });
      })
      .catch(err => {
        console.error('Failed to load Bookings module:', err);
        rootEl.innerHTML = `
          <div class="error-alert-box" role="alert" style="margin: var(--space-md) 0;">
            <strong>Unable to load Flight Bookings</strong>
            <p style="margin: 6px 0 12px;">${String(err && err.message ? err.message : 'Module initialization error')}</p>
            <button type="button" class="btn btn-primary" id="btn-retry-bookings">Retry</button>
          </div>
        `;
        const retryBtn = document.getElementById('btn-retry-bookings');
        if (retryBtn) {
          retryBtn.addEventListener('click', () => loadAndMountBookings(initialTab));
        }
      });
  }

  // --- 18. App Bootstrapping ---
  document.addEventListener('DOMContentLoaded', function () {
    initNavigation();
    initTripCardClicks();
    initModals();
    initInteractiveFeatures();
    initWorkerSessionBridge();
    initItineraryRoutePlanner();
    initDashboard();
    initExploreIndiaExplorer();
    initMyTripsManager();
    initExpensesLedger();
    initAchievementsTracker();
    initProfileSettings();
    initTripReviews();
    syncActiveTripUI(state.activeTripId);
    if (typeof window.__yatraRenderDashboard === 'function') window.__yatraRenderDashboard();
    const btnDashNextFlight = document.getElementById('btn-dash-next-flight');
    if (btnDashNextFlight) {
      btnDashNextFlight.addEventListener('click', () => {
        switchSection('bookings');
        loadAndMountBookings('my-trips');
      });
    }
    import(new URL('booking/booking.js', window.location.href).href)
      .then(m => m.renderNextFlightCard && m.renderNextFlightCard())
      .catch(() => {});
    const handleHashRoute = () => {
      const hashSection = (window.location.hash || '').replace('#', '').split('/')[0].trim();
      if (hashSection === 'maps' || hashSection === 'maps-routes') {
        switchSection('dashboard');
      } else if (hashSection && !COMING_SOON_SECTIONS.has(hashSection) && document.getElementById(`section-${hashSection}`)) {
        switchSection(hashSection);
      }
    };
    handleHashRoute();
    window.addEventListener('hashchange', handleHashRoute);

    const startPlanReviewsBtn = document.getElementById('btn-reviews-start-planning');
    if (startPlanReviewsBtn) {
      startPlanReviewsBtn.addEventListener('click', () => switchSection('itinerary-builder'));
    }

    // Unified sliding pill indicator for all .ys-pill-tabs containers
    const initSlidingPillTabs = () => {
      const containers = Array.from(document.querySelectorAll('.ys-pill-tabs'));
      const updaters = [];
      containers.forEach((container) => {
        let slider = container.querySelector('.ys-pill-slider');
        if (!slider) {
          slider = document.createElement('span');
          slider.className = 'ys-pill-slider';
          slider.setAttribute('aria-hidden', 'true');
          container.prepend(slider);
        }
        const update = () => {
          const active = container.querySelector('button.active, button[aria-selected="true"], button.btn-primary');
          if (!active || active.offsetWidth === 0) return;
          slider.style.width = `${active.offsetWidth}px`;
          slider.style.height = `${active.offsetHeight}px`;
          slider.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
          slider.style.opacity = '1';
          container.classList.add('ys-pill-ready');
        };
        updaters.push(update);
        container.addEventListener('click', () => requestAnimationFrame(update));
        new MutationObserver(() => requestAnimationFrame(update)).observe(container, {
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'aria-selected']
        });
        requestAnimationFrame(update);
      });
      const refreshAll = () => updaters.forEach(fn => requestAnimationFrame(fn));
      window.addEventListener('resize', refreshAll);
      window.addEventListener('hashchange', () => setTimeout(refreshAll, 60));
      document.addEventListener('click', (e) => {
        if (e.target && e.target.closest('.sidebar-nav-item, .mobile-nav-btn, [data-nav-target]')) {
          setTimeout(refreshAll, 60);
        }
      });
    };
    initSlidingPillTabs();
  });
})();
