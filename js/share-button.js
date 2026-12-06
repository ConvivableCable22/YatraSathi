/* YatraSathi — Splay Arc <ShareButton> Component */
(function () {
  'use strict';

  const ICONS = {
    share: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>',
    close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>',
    whatsapp: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>',
    email: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>',
    x: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
    linkedin: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z"/></svg>',
    copy: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>',
    check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    webshare: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line></svg>',
  };

  async function copyWithFallback(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function createShareButton(hostEl, options = {}) {
    if (!hostEl) return null;

    const compact = Boolean(options.compact);
    const label = options.label || (compact ? 'Share' : 'SHARE');
    const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

    const channels = [
      { id: 'linkedin', label: 'Share on LinkedIn', icon: ICONS.linkedin },
      { id: 'whatsapp', label: 'Share on WhatsApp', icon: ICONS.whatsapp },
      { id: 'email', label: 'Share via Email', icon: ICONS.email },
      { id: 'x', label: 'Share on X', icon: ICONS.x },
      { id: 'copy', label: 'Copy link', icon: ICONS.copy },
    ];
    if (canWebShare) {
      channels.push({ id: 'webshare', label: 'More share options', icon: ICONS.webshare });
    }

    hostEl.classList.add('ys-share-host');
    hostEl.setAttribute('data-open', 'false');
    hostEl.setAttribute('data-fan-dir', 'up');

    const channelsHtml = channels.map((ch, idx) => `
      <button type="button"
              class="ys-share-channel"
              role="menuitem"
              data-channel="${ch.id}"
              aria-label="${ch.label}"
              title="${ch.label}"
              style="--idx:${idx};--count:${channels.length};">
        ${ch.icon}
      </button>
    `).join('');

    hostEl.innerHTML = `
      <button type="button"
              class="ys-share-trigger ${compact ? 'is-compact' : ''}"
              aria-haspopup="menu"
              aria-expanded="false"
              aria-label="Share">
        <span class="ys-share-idle-inner">${ICONS.share}<span>${label}</span></span>
        <span class="ys-share-close-x">${ICONS.close}</span>
      </button>
      <div class="ys-share-fan" role="menu" aria-label="Share channels">
        ${channelsHtml}
      </div>
      <div class="ys-share-hint-bar">
        <span class="ys-share-hint-text">Pick a channel</span>
        ${typeof options.onManageLinks === 'function' ? '<button type="button" class="ys-share-manage-btn">Manage links</button>' : ''}
      </div>
      <span class="sr-only ys-share-live" aria-live="polite" aria-atomic="true"></span>
    `;

    const triggerBtn = hostEl.querySelector('.ys-share-trigger');
    const fanEl = hostEl.querySelector('.ys-share-fan');
    const channelBtns = Array.from(hostEl.querySelectorAll('.ys-share-channel'));
    const hintTextEl = hostEl.querySelector('.ys-share-hint-text');
    const manageBtn = hostEl.querySelector('.ys-share-manage-btn');
    const liveEl = hostEl.querySelector('.ys-share-live');

    let isOpen = false;
    let activeShareData = null;
    let loading = false;

    function announce(msg) {
      if (liveEl) liveEl.textContent = msg;
    }

    function computeFanDirection() {
      const rect = triggerBtn.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth;
      if (rect.top < 155) {
        hostEl.setAttribute('data-fan-dir', 'down');
      } else if (rect.left < 115) {
        hostEl.setAttribute('data-fan-dir', 'right');
      } else if (vw - rect.right < 115) {
        hostEl.setAttribute('data-fan-dir', 'left');
      } else {
        hostEl.setAttribute('data-fan-dir', 'up');
      }
    }

    function openFan(shareData) {
      activeShareData = shareData;
      computeFanDirection();
      isOpen = true;
      hostEl.setAttribute('data-open', 'true');
      triggerBtn.setAttribute('aria-expanded', 'true');
      if (hintTextEl) hintTextEl.textContent = 'Pick a channel';
      const copyBtn = hostEl.querySelector('[data-channel="copy"]');
      if (copyBtn) {
        copyBtn.removeAttribute('data-copied');
        copyBtn.innerHTML = ICONS.copy;
      }
      announce('Share options opened. Pick a channel.');
    }

    function closeFan(restoreFocus = false) {
      if (!isOpen) return;
      isOpen = false;
      hostEl.setAttribute('data-open', 'false');
      triggerBtn.setAttribute('aria-expanded', 'false');
      if (restoreFocus) triggerBtn.focus();
    }

    async function handleOpenClick() {
      if (triggerBtn.disabled || loading) return;
      if (isOpen) {
        closeFan(true);
        return;
      }
      if (typeof options.resolveShareData !== 'function') return;
      loading = true;
      triggerBtn.setAttribute('aria-busy', 'true');
      try {
        const data = await options.resolveShareData();
        if (data && data.url) {
          openFan(data);
        }
      } catch (err) {
        announce(err?.message || 'Could not create share link.');
        if (typeof options.onError === 'function') options.onError(err);
      } finally {
        loading = false;
        triggerBtn.removeAttribute('aria-busy');
      }
    }

    triggerBtn.addEventListener('click', handleOpenClick);

    channelBtns.forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!activeShareData) return;
        const ch = btn.getAttribute('data-channel');
        const url = activeShareData.url;
        const title = activeShareData.title || 'YatraSathi';
        const text = activeShareData.text || 'Check this out on YatraSathi';

        if (ch === 'copy') {
          const ok = await copyWithFallback(url);
          if (ok) {
            btn.setAttribute('data-copied', 'true');
            btn.innerHTML = ICONS.check;
            if (hintTextEl) hintTextEl.textContent = 'Link copied';
            announce('Link copied');
            setTimeout(() => closeFan(false), 1200);
          } else {
            announce('Could not copy link');
          }
          return;
        }

        if (ch === 'whatsapp') {
          window.open(`https://wa.me/?text=${encodeURIComponent(`${text}: ${url}`)}`, '_blank', 'noopener,noreferrer');
        } else if (ch === 'email') {
          window.open(`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(`${text}\n\n${url}`)}`, '_blank', 'noopener,noreferrer');
        } else if (ch === 'x') {
          window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`, '_blank', 'noopener,noreferrer');
        } else if (ch === 'linkedin') {
          window.open(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`, '_blank', 'noopener,noreferrer');
        } else if (ch === 'webshare' && canWebShare) {
          try {
            await navigator.share({ title, text, url });
          } catch {}
        }
        closeFan(false);
      });
    });

    manageBtn?.addEventListener('click', () => {
      closeFan(false);
      if (typeof options.onManageLinks === 'function') {
        options.onManageLinks();
      }
    });

    hostEl.addEventListener('keydown', e => {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFan(true);
        return;
      }
      const focusable = manageBtn ? [...channelBtns, manageBtn] : channelBtns;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const cur = focusable.indexOf(document.activeElement);
        focusable[(cur + 1) % focusable.length]?.focus();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        const cur = focusable.indexOf(document.activeElement);
        focusable[(cur - 1 + focusable.length) % focusable.length]?.focus();
      }
    });

    document.addEventListener('click', e => {
      if (isOpen && !hostEl.contains(e.target)) {
        closeFan(false);
      }
    });

    return {
      host: hostEl,
      triggerBtn,
      fanEl,
      close: closeFan,
      setDisabled: (disabled, title) => {
        triggerBtn.disabled = Boolean(disabled);
        if (title !== undefined) triggerBtn.title = title;
      },
    };
  }

  class YatraShareButtonElement extends HTMLElement {
    connectedCallback() {
      if (!this._api && !this.hasAttribute('defer-mount')) {
        this._api = createShareButton(this, {
          compact: this.hasAttribute('compact'),
          label: this.getAttribute('label') || undefined,
        });
      }
    }
    get api() { return this._api; }
  }
  if (typeof customElements !== 'undefined' && !customElements.get('yatra-share-button')) {
    customElements.define('yatra-share-button', YatraShareButtonElement);
  }

  window.YatraShareButton = { create: createShareButton, copyWithFallback };
})();
