/* YatraSathi — Parachute <DownloadButton> Component (Real ReadableStream Progress + AbortController) */
(function () {
  'use strict';

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function createDownloadButton(hostEl, options = {}) {
    if (!hostEl) return null;

    const label = options.label || '';
    const ariaLabel = options.ariaLabel || 'Download';
    const hasMenu = Boolean(options.hasMenu);
    const resetDelayMs = Number(options.resetDelayMs || 3200);

    hostEl.classList.add('ys-dl-btn-host');
    hostEl.setAttribute('data-state', 'idle');
    hostEl.removeAttribute('data-indeterminate');

    hostEl.innerHTML = `
      <div class="ys-dl-control">
        <button type="button" class="ys-dl-trigger ${label ? 'has-label' : ''}"
                aria-label="${ariaLabel}"
                ${hasMenu ? 'aria-haspopup="menu" aria-expanded="false"' : ''}>
          <span class="ys-dl-ring-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 4v11"></path>
              <polyline points="7 11 12 16 17 11"></polyline>
              <line x1="6" y1="20" x2="18" y2="20"></line>
            </svg>
          </span>
          ${label ? `<span class="ys-dl-trigger-label">${label}</span>` : ''}
        </button>

        <div class="ys-dl-progress-wrap">
          <div class="ys-dl-track-row">
            <div class="ys-dl-rider">
              <svg class="ys-dl-parachute-svg" viewBox="0 0 24 26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 10a9 9 0 0 1 18 0Z" fill="rgba(13, 104, 76, 0.14)"></path>
                <line x1="5" y1="10" x2="12" y2="17"></line>
                <line x1="12" y1="10" x2="12" y2="17"></line>
                <line x1="19" y1="10" x2="12" y2="17"></line>
                <line x1="12" y1="24" x2="12" y2="17"></line>
                <polyline points="9 20 12 17 15 20"></polyline>
              </svg>
              <svg class="ys-dl-check-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" fill="rgba(13, 104, 76, 0.12)"></circle>
                <polyline points="8.5 12.5 11 15 16 9.5"></polyline>
              </svg>
              <span class="ys-dl-rider-pct">0%</span>
            </div>
            <div class="ys-dl-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
              <div class="ys-dl-fill"></div>
            </div>
          </div>
          <div class="ys-dl-meta-actions">
            <button type="button" class="ys-dl-cancel-btn">Cancel</button>
            <span class="ys-dl-complete-label">Complete</span>
            <span class="ys-dl-file-meta"></span>
          </div>
        </div>

        <div class="ys-dl-error-wrap">
          <span class="ys-dl-error-msg">Download failed</span>
          <button type="button" class="ys-dl-retry-btn">Try again</button>
        </div>

        <span class="ys-dl-status-note" hidden></span>
        <span class="sr-only ys-dl-live" aria-live="polite" aria-atomic="true"></span>
      </div>
    `;

    const triggerBtn = hostEl.querySelector('.ys-dl-trigger');
    const riderEl = hostEl.querySelector('.ys-dl-rider');
    const pctEl = hostEl.querySelector('.ys-dl-rider-pct');
    const trackEl = hostEl.querySelector('.ys-dl-track');
    const fillEl = hostEl.querySelector('.ys-dl-fill');
    const cancelBtn = hostEl.querySelector('.ys-dl-cancel-btn');
    const fileMetaEl = hostEl.querySelector('.ys-dl-file-meta');
    const errorMsgEl = hostEl.querySelector('.ys-dl-error-msg');
    const retryBtn = hostEl.querySelector('.ys-dl-retry-btn');
    const noteEl = hostEl.querySelector('.ys-dl-status-note');
    const liveEl = hostEl.querySelector('.ys-dl-live');

    let abortCtrl = null;
    let resetTimer = null;
    let noteTimer = null;
    let lastSpec = null;
    let lastAnnouncedStep = 0;

    function announce(msg) {
      if (liveEl) liveEl.textContent = msg;
    }

    function showNote(text) {
      clearTimeout(noteTimer);
      if (!noteEl) return;
      noteEl.textContent = text;
      noteEl.hidden = false;
      noteTimer = setTimeout(() => {
        noteEl.hidden = true;
        noteEl.textContent = '';
      }, 2800);
    }

    function setProgress(pct, indeterminate, filename, knownBytes) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      if (indeterminate) {
        hostEl.setAttribute('data-indeterminate', 'true');
        if (pctEl) pctEl.textContent = '…';
        trackEl?.removeAttribute('aria-valuenow');
      } else {
        hostEl.removeAttribute('data-indeterminate');
        if (fillEl) fillEl.style.width = `${clamped}%`;
        if (riderEl) riderEl.style.left = `${Math.max(8, Math.min(92, clamped))}%`;
        if (pctEl) pctEl.textContent = `${clamped}%`;
        trackEl?.setAttribute('aria-valuenow', String(clamped));

        // Announce only at 25 / 50 / 75 / 100% milestones
        const step = clamped >= 100 ? 100 : clamped >= 75 ? 75 : clamped >= 50 ? 50 : clamped >= 25 ? 25 : 0;
        if (step > lastAnnouncedStep) {
          lastAnnouncedStep = step;
          announce(step === 100 ? `Download complete, ${filename}` : `Downloading ${step}%`);
        }
      }
      if (fileMetaEl) {
        fileMetaEl.textContent = knownBytes > 0
          ? `${filename} • ${formatBytes(knownBytes)}`
          : `${filename} • Streaming…`;
      }
    }

    function resetToIdle() {
      clearTimeout(resetTimer);
      hostEl.setAttribute('data-state', 'idle');
      hostEl.removeAttribute('data-indeterminate');
      if (fillEl) fillEl.style.width = '0%';
      if (riderEl) riderEl.style.left = '8%';
      if (pctEl) pctEl.textContent = '0%';
      lastAnnouncedStep = 0;
      abortCtrl = null;
    }

    async function startDownload(spec) {
      if (!spec || typeof spec.url !== 'string') return;
      clearTimeout(resetTimer);
      clearTimeout(noteTimer);
      if (noteEl) noteEl.hidden = true;
      lastSpec = spec;
      lastAnnouncedStep = 0;

      if (abortCtrl) abortCtrl.abort();
      abortCtrl = new AbortController();

      const filename = spec.filename || 'download';
      hostEl.setAttribute('data-state', 'downloading');
      setProgress(0, true, filename, 0);
      announce(`Starting download of ${filename}`);

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Offline');
        }

        const resp = await fetch(spec.url, {
          method: spec.method || 'GET',
          credentials: 'include',
          headers: spec.headers || {},
          body: spec.body || undefined,
          signal: abortCtrl.signal,
        });

        if (!resp.ok) {
          let errText = `Download failed (${resp.status})`;
          try {
            const j = await resp.clone().json();
            if (j && j.message) errText = j.message;
          } catch {}
          throw new Error(errText);
        }

        const contentLengthHeader = resp.headers.get('Content-Length') || resp.headers.get('X-Download-Size');
        const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;
        const hasKnownLength = Number.isFinite(totalBytes) && totalBytes > 0;
        const contentType = resp.headers.get('Content-Type') || spec.mimeType || 'application/octet-stream';

        let blob;
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          const chunks = [];
          let received = 0;
          setProgress(0, !hasKnownLength, filename, totalBytes);

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              received += value.byteLength;
              if (hasKnownLength) {
                setProgress((received / totalBytes) * 100, false, filename, totalBytes);
              } else {
                setProgress(0, true, filename, received);
              }
            }
          }
          blob = new Blob(chunks, { type: contentType });
        } else {
          blob = await resp.blob();
        }

        const finalSize = blob.size || totalBytes;
        setProgress(100, false, filename, finalSize);
        hostEl.setAttribute('data-state', 'complete');
        if (fileMetaEl) fileMetaEl.textContent = `${filename} • ${formatBytes(finalSize)}`;

        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objUrl), 2000);

        if (typeof spec.onComplete === 'function') spec.onComplete({ filename, size: finalSize });
        resetTimer = setTimeout(resetToIdle, resetDelayMs);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          resetToIdle();
          showNote('Cancelled');
          announce('Download cancelled');
          return;
        }
        hostEl.setAttribute('data-state', 'error');
        hostEl.removeAttribute('data-indeterminate');
        const msg = err && err.message ? err.message : 'Download failed';
        if (errorMsgEl) errorMsgEl.textContent = msg;
        announce(`Download failed: ${msg}`);
      } finally {
        abortCtrl = null;
      }
    }

    cancelBtn?.addEventListener('click', () => {
      if (abortCtrl) abortCtrl.abort();
    });

    retryBtn?.addEventListener('click', () => {
      if (lastSpec) startDownload(lastSpec);
    });

    if (typeof options.onTrigger === 'function') {
      triggerBtn?.addEventListener('click', () => options.onTrigger(triggerBtn, api));
    }

    const api = {
      host: hostEl,
      triggerBtn,
      startDownload,
      cancel: () => abortCtrl?.abort(),
      setDisabled: (disabled, title) => {
        if (triggerBtn) {
          triggerBtn.disabled = Boolean(disabled);
          if (title !== undefined) triggerBtn.title = title;
        }
      },
      setExpanded: (expanded) => {
        if (triggerBtn && hasMenu) {
          triggerBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        }
      },
    };
    return api;
  }

  class YatraDownloadButtonElement extends HTMLElement {
    connectedCallback() {
      if (!this._api) {
        this._api = createDownloadButton(this, {
          label: this.getAttribute('label') || '',
          ariaLabel: this.getAttribute('aria-label') || 'Download',
          hasMenu: this.hasAttribute('has-menu'),
        });
      }
    }
    get api() { return this._api; }
  }
  if (typeof customElements !== 'undefined' && !customElements.get('yatra-download-button')) {
    customElements.define('yatra-download-button', YatraDownloadButtonElement);
  }

  window.YatraDownloadButton = { create: createDownloadButton, formatBytes };
})();
