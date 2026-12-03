/**
 * YatraSathi Reusable <SearchBar> Component (/shared/ui/search-bar.js)
 * Exposes `window.YatraSearchBar.enhance(inputEl, options)`.
 * - data-state: idle | loading | success | error
 * - Keyboard: Enter submits, Escape collapses (keeping active filter + dot),
 *   X clears non-empty text (focuses input) or collapses empty pill (focuses toggle).
 */
(function (global) {
  'use strict';

  const SEARCH_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>';
  const CLOSE_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

  function enhance(inputEl, options = {}) {
    if (!inputEl || inputEl.dataset.ysSearchEnhanced === '1') return null;
    inputEl.dataset.ysSearchEnhanced = '1';

    const alwaysExpanded = Boolean(options.alwaysExpanded);
    const collapsedByDefault = !alwaysExpanded && options.collapsedByDefault !== false;
    const width = options.width || '260px';
    const labelText = options.label || inputEl.getAttribute('aria-label') || 'Search';
    const debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : 180;

    const root = document.createElement('div');
    root.className = 'ys-searchbar';
    root.setAttribute('role', 'search');
    root.setAttribute('aria-label', labelText);
    root.style.setProperty('--ys-search-width', width);
    root.setAttribute('data-state', 'idle');
    root.setAttribute('data-expanded', collapsedByDefault ? 'false' : 'true');
    root.setAttribute('data-always-expanded', alwaysExpanded ? 'true' : 'false');
    root.setAttribute('data-has-query', inputEl.value.trim() ? 'true' : 'false');

    const pill = document.createElement('div');
    pill.className = 'ys-searchbar-pill';

    const bg = document.createElement('div');
    bg.className = 'ys-searchbar-bg';
    bg.setAttribute('aria-hidden', 'true');

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ys-searchbar-toggle';
    toggleBtn.setAttribute('aria-expanded', collapsedByDefault ? 'false' : 'true');
    toggleBtn.setAttribute('aria-label', collapsedByDefault ? `Open ${labelText}` : `Clear ${labelText}`);
    toggleBtn.innerHTML =
      `<span class="ys-searchbar-icon ys-searchbar-icon--search">${SEARCH_SVG}</span>` +
      `<span class="ys-searchbar-icon ys-searchbar-icon--close">${CLOSE_SVG}</span>` +
      `<span class="ys-searchbar-dot" aria-hidden="true"></span>`;

    const liveEl = document.createElement('div');
    liveEl.className = 'ys-searchbar-live';
    liveEl.setAttribute('role', 'status');
    liveEl.setAttribute('aria-live', 'polite');
    liveEl.setAttribute('data-visible', 'false');

    // Move inputEl inside pill without losing existing ID, listeners, or attributes
    const parent = inputEl.parentNode;
    parent.insertBefore(root, inputEl);
    inputEl.classList.add('ys-searchbar-input');
    if (collapsedByDefault) inputEl.tabIndex = -1;

    pill.appendChild(bg);
    pill.appendChild(inputEl);
    pill.appendChild(toggleBtn);
    root.appendChild(pill);
    root.appendChild(liveEl);

    let debounceTimer = null;
    let submitNoticeTimer = null;

    function syncExpandedUI(expanded) {
      root.setAttribute('data-expanded', expanded ? 'true' : 'false');
      toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      inputEl.tabIndex = expanded ? 0 : -1;
      if (expanded) {
        toggleBtn.setAttribute('aria-label', inputEl.value ? `Clear ${labelText}` : `Close ${labelText}`);
      } else {
        toggleBtn.setAttribute('aria-label', `Open ${labelText}`);
      }
    }

    function setState(nextState) {
      const valid = ['idle', 'loading', 'success', 'error'].includes(nextState) ? nextState : 'idle';
      root.setAttribute('data-state', valid);
      root.setAttribute('aria-busy', valid === 'loading' ? 'true' : 'false');
    }

    function setResultCount(count) {
      const n = Number(count);
      if (!Number.isFinite(n)) return;
      liveEl.textContent = `${n} result${n === 1 ? '' : 's'}`;
      liveEl.setAttribute('data-visible', inputEl.value.trim() ? 'true' : 'false');
      setState('success');
    }

    function expand(focusInput = true) {
      if (alwaysExpanded) return;
      syncExpandedUI(true);
      if (focusInput) {
        setTimeout(() => inputEl.focus(), 40);
      }
    }

    function collapse(focusToggle = true) {
      if (alwaysExpanded) return;
      syncExpandedUI(false);
      root.setAttribute('data-has-query', inputEl.value.trim() ? 'true' : 'false');
      if (focusToggle) toggleBtn.focus();
    }

    toggleBtn.addEventListener('click', () => {
      const isExpanded = root.getAttribute('data-expanded') === 'true';
      if (!isExpanded) {
        expand(true);
        return;
      }
      if (inputEl.value.length > 0) {
        inputEl.value = '';
        root.setAttribute('data-has-query', 'false');
        toggleBtn.setAttribute('aria-label', `Close ${labelText}`);
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        inputEl.focus();
      } else if (!alwaysExpanded) {
        collapse(true);
      } else {
        inputEl.focus();
      }
    });

    inputEl.addEventListener('input', () => {
      const hasQ = inputEl.value.trim().length > 0;
      root.setAttribute('data-has-query', hasQ ? 'true' : 'false');
      if (root.getAttribute('data-expanded') === 'true') {
        toggleBtn.setAttribute('aria-label', hasQ ? `Clear ${labelText}` : `Close ${labelText}`);
      }
      setState('loading');
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        try {
          if (typeof options.onFilter === 'function') {
            const count = options.onFilter(inputEl.value);
            if (typeof count === 'number') setResultCount(count);
            else setState('success');
          } else {
            setState('success');
          }
        } catch {
          setState('error');
        }
      }, debounceMs);
    });

    inputEl.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!alwaysExpanded) collapse(true);
      } else if (e.key === 'Enter') {
        const q = inputEl.value.trim();
        if (typeof options.onSubmit === 'function') {
          e.preventDefault();
          options.onSubmit(q);
        }
        if (q) {
          liveEl.textContent = `Submitted: ${q}`;
          liveEl.setAttribute('data-visible', 'true');
          clearTimeout(submitNoticeTimer);
          submitNoticeTimer = setTimeout(() => {
            if (!inputEl.value.trim()) liveEl.setAttribute('data-visible', 'false');
          }, 2200);
        }
      }
    });

    return {
      root,
      input: inputEl,
      toggle: toggleBtn,
      expand,
      collapse,
      setState,
      setResultCount,
    };
  }

  global.YatraSearchBar = { enhance };
})(window);
