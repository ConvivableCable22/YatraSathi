import { escapeHtml } from './currency.js';

/**
 * Shared search-gate state machine for all Book Yourself tabs:
 *   idle -> (submit) -> loading -> results | empty | error
 *   results -> stale (when criteria change) -> (submit) -> loading ...
 */
export function createSearchGate() {
  return {
    phase: 'idle', // 'idle' | 'loading' | 'results' | 'empty' | 'error' | 'stale'
    requestSeq: 0,
    snapshot: null,
    results: [],
    extra: {},
    errorMessage: '',
    fieldErrors: {},
    summaryError: '',
  };
}

export function clearGateFieldError(gate, fieldId) {
  if (gate.fieldErrors && gate.fieldErrors[fieldId]) {
    delete gate.fieldErrors[fieldId];
  }
  if (Object.keys(gate.fieldErrors || {}).length === 0) {
    gate.summaryError = '';
  }
}

export function markGateStale(gate) {
  gate.requestSeq += 1;
  if (gate.phase === 'results' || gate.phase === 'empty' || gate.phase === 'error' || gate.phase === 'loading') {
    gate.phase = 'stale';
    gate.results = [];
    gate.snapshot = null;
    gate.extra = {};
    gate.errorMessage = '';
  }
}

export function submitSearchGate(gate, { validate, execute, onUpdate, focusRoot }) {
  const check = validate();
  if (!check.ok) {
    gate.fieldErrors = check.fieldErrors || {};
    gate.summaryError = check.summaryError || 'Please fix the highlighted fields.';
    onUpdate();
    if (check.firstInvalidId) {
      requestAnimationFrame(() => {
        const root = typeof focusRoot === 'function' ? focusRoot() : document;
        const el = root?.getElementById ? root.getElementById(check.firstInvalidId) : document.getElementById(check.firstInvalidId);
        if (el && typeof el.focus === 'function') el.focus();
      });
    }
    return;
  }

  gate.fieldErrors = {};
  gate.summaryError = '';
  gate.errorMessage = '';
  const seq = ++gate.requestSeq;
  gate.snapshot = JSON.parse(JSON.stringify(check.snapshot));
  gate.phase = 'loading';
  onUpdate();

  Promise.resolve()
    .then(() => execute(gate.snapshot))
    .then(({ items = [], extra = {} }) => {
      if (seq !== gate.requestSeq) return;
      gate.results = items;
      gate.extra = extra;
      gate.phase = items.length > 0 ? 'results' : 'empty';
      onUpdate();
    })
    .catch(err => {
      if (seq !== gate.requestSeq) return;
      gate.results = [];
      gate.errorMessage = err?.message || 'Unable to load search results. Please try again.';
      gate.phase = 'error';
      onUpdate();
    });
}

export function renderFieldError(gate, fieldId) {
  const msg = gate.fieldErrors?.[fieldId];
  if (!msg) return '';
  return `<span id="${escapeHtml(fieldId)}-err" class="yb-field-error" role="alert">${escapeHtml(msg)}</span>`;
}

export function fieldInvalidAttrs(gate, fieldId) {
  if (!gate.fieldErrors?.[fieldId]) return '';
  return `aria-invalid="true" aria-describedby="${escapeHtml(fieldId)}-err"`;
}

export function renderStaleHint(gate) {
  if (gate.phase !== 'stale') return '';
  return `<div class="yb-stale-hint" role="status" aria-live="polite">Search criteria changed — click Search again to see updated results.</div>`;
}

export function renderSearchLiveStatus(gate, label = 'results') {
  if (gate.phase === 'loading') {
    return `
      <div class="yb-results-col" role="status" aria-live="polite" aria-label="Searching ${escapeHtml(label)}">
        <div style="font-size:0.875rem; font-weight:600; color:var(--color-text-secondary);">Searching ${escapeHtml(label)}...</div>
        <div class="yb-skeleton-card"></div>
        <div class="yb-skeleton-card"></div>
      </div>
    `;
  }
  if (gate.phase === 'error') {
    return `
      <div class="error-alert-box" role="alert" aria-live="polite" style="margin: var(--space-md) 0;">
        <strong>Search failed</strong>
        <p style="margin: 6px 0 12px;">${escapeHtml(gate.errorMessage)}</p>
        <button type="button" class="btn btn-primary" data-gate-retry="true">Retry</button>
      </div>
    `;
  }
  return '';
}
