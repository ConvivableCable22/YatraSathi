/**
 * YatraSathi — Reusable Private Personal Notes Component
 * Used in both My Trips Detail Dialog and Itinerary Builder.
 * Strictly owner-only via /api/workspace/notes (cookie + X-Yatra-CSRF: 1).
 */
(function () {
  'use strict';

  const MAX_BODY_CHARS = 2000;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function notesFetch(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-Yatra-CSRF'] = '1';
      if (options.body && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
    }
    const res = await fetch(url, Object.assign({}, options, { credentials: 'include', headers }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.message || `Request failed (${res.status})`);
    }
    return data;
  }

  const dirtyInstances = new Set();
  window.addEventListener('beforeunload', (e) => {
    if (dirtyInstances.size > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  function mount(container, { tripId, tripType = 'planner', onCountChanged = null } = {}) {
    if (!container || !tripId) return { hasUnsavedChanges: () => false, destroy: () => {} };

    const instanceId = `pn_${Math.random().toString(36).slice(2, 9)}`;
    const st = {
      tripId,
      tripType,
      notes: [],
      selectedId: null,
      filter: '',
      loading: true,
      error: '',
      saveState: 'Saved', // 'Saved' | 'Unsaved changes' | 'Saving...' | 'Save failed'
      dirty: false,
      saveTimer: null,
      confirmDeleteId: null,
    };

    function setDirty(flag) {
      st.dirty = flag;
      if (flag) dirtyInstances.add(instanceId);
      else dirtyInstances.delete(instanceId);
    }

    function currentNote() {
      return st.notes.find(n => n.id === st.selectedId) || null;
    }

    function filteredNotes() {
      const q = st.filter.trim().toLowerCase();
      if (!q) return st.notes;
      return st.notes.filter(n => {
        const hay = `${n.title} ${n.body} ${(n.checklist || []).map(c => c.text).join(' ')}`.toLowerCase();
        return hay.includes(q);
      });
    }

    async function loadNotes() {
      st.loading = true;
      st.error = '';
      render();
      try {
        const qs = new URLSearchParams({ tripId: st.tripId, tripType: st.tripType });
        const data = await notesFetch(`/api/workspace/notes?${qs.toString()}`);
        st.notes = data.notes || [];
        if (st.notes.length && !st.notes.some(n => n.id === st.selectedId)) {
          st.selectedId = st.notes[0].id;
        }
        if (typeof onCountChanged === 'function') onCountChanged(st.tripId, st.notes.length);
      } catch (err) {
        st.error = err?.message || 'Unable to load personal notes.';
      } finally {
        st.loading = false;
        render();
      }
    }

    async function saveActiveNoteNow() {
      const note = currentNote();
      if (!note) return;
      clearTimeout(st.saveTimer);
      st.saveState = 'Saving...';
      updateStatusBadge();
      try {
        const res = await notesFetch(`/api/workspace/notes/${encodeURIComponent(note.id)}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: note.title,
            body: note.body,
            checklist: note.checklist || [],
            pinned: Boolean(note.pinned),
          }),
        });
        const idx = st.notes.findIndex(n => n.id === note.id);
        if (idx >= 0 && res.note) st.notes[idx] = res.note;
        setDirty(false);
        st.saveState = 'Saved';
        updateStatusBadge();
      } catch (err) {
        st.saveState = 'Save failed';
        updateStatusBadge();
      }
    }

    function scheduleAutosave() {
      setDirty(true);
      st.saveState = 'Unsaved changes';
      updateStatusBadge();
      clearTimeout(st.saveTimer);
      st.saveTimer = setTimeout(saveActiveNoteNow, 650);
    }

    function updateStatusBadge() {
      const el = container.querySelector('.pn-save-status');
      if (!el) return;
      el.textContent = st.saveState;
      el.style.color = st.saveState === 'Save failed'
        ? '#b91c1c'
        : st.saveState === 'Saved'
          ? 'var(--color-brand-teal)'
          : '#b45309';
    }

    async function createNewNote() {
      if (st.dirty) await saveActiveNoteNow();
      try {
        const res = await notesFetch('/api/workspace/notes', {
          method: 'POST',
          body: JSON.stringify({
            tripId: st.tripId,
            tripType: st.tripType,
            title: 'Trip Note',
            body: '',
            checklist: [],
            pinned: false,
          }),
        });
        if (res.note) {
          st.notes.unshift(res.note);
          st.selectedId = res.note.id;
          st.saveState = 'Saved';
          setDirty(false);
          if (typeof onCountChanged === 'function') onCountChanged(st.tripId, st.notes.length);
          render();
        }
      } catch (err) {
        st.error = err?.message || 'Could not create note.';
        render();
      }
    }

    async function deleteNote(noteId) {
      try {
        await notesFetch(`/api/workspace/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' });
        st.notes = st.notes.filter(n => n.id !== noteId);
        st.confirmDeleteId = null;
        if (st.selectedId === noteId) st.selectedId = st.notes[0]?.id || null;
        setDirty(false);
        if (typeof onCountChanged === 'function') onCountChanged(st.tripId, st.notes.length);
        render();
      } catch (err) {
        st.error = err?.message || 'Could not delete note.';
        render();
      }
    }

    function render() {
      const list = filteredNotes();
      const active = currentNote();

      container.innerHTML = `
        <div class="pn-root" style="display:flex; flex-direction:column; gap:12px;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div>
              <strong style="font-family:var(--font-display); font-size:0.95rem;">🔒 Private Personal Notes</strong>
              <span style="font-size:0.76rem; color:var(--color-text-muted); margin-left:6px;">Only visible to you (excluded from shares &amp; admin)</span>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="pn-save-status" style="font-size:0.78rem; font-weight:700; color:var(--color-brand-teal);">${esc(st.saveState)}</span>
              <button type="button" class="btn btn-primary pn-new-btn" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">+ New Note</button>
            </div>
          </div>

          <input type="search" class="modal-input pn-filter-input" placeholder="Search notes &amp; checklists..." value="${esc(st.filter)}" aria-label="Filter personal notes" style="min-height:36px; padding:6px 10px; font-size:0.84rem;">

          ${st.loading ? `<p style="font-size:0.85rem; color:var(--color-text-muted); margin:0;">Loading your private notes...</p>` : ''}
          ${!st.loading && st.error ? `
            <div style="padding:10px; border-radius:var(--radius-md); background:rgba(220,38,38,0.1); color:#b91c1c; font-size:0.84rem; display:flex; justify-content:space-between; align-items:center;">
              <span>${esc(st.error)}</span>
              <button type="button" class="btn btn-secondary pn-retry-btn" style="min-height:30px; padding:2px 10px;">Retry</button>
            </div>` : ''}

          ${!st.loading && !st.error && st.notes.length === 0 ? `
            <div style="padding:16px; border:1.5px dashed var(--color-border-default); border-radius:var(--radius-md); text-align:center;">
              <p style="margin:0 0 8px; font-size:0.85rem; color:var(--color-text-secondary);">No personal notes for this trip yet. Save hotel addresses, emergency contacts, or packing checklists.</p>
              <button type="button" class="btn btn-primary pn-empty-create" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">Create First Note</button>
            </div>` : ''}

          ${!st.loading && !st.error && st.notes.length > 0 ? `
            <div style="display:grid; grid-template-columns:minmax(180px, 230px) 1fr; gap:12px;" class="pn-layout">
              <div style="display:flex; flex-direction:column; gap:6px; max-height:320px; overflow-y:auto;">
                ${list.length === 0 ? `<p style="font-size:0.8rem; color:var(--color-text-muted); margin:0;">No notes match "${esc(st.filter)}".</p>` : ''}
                ${list.map(n => `
                  <button type="button" class="pn-list-item" data-note-id="${esc(n.id)}" style="text-align:left; padding:8px 10px; border-radius:var(--radius-md); border:1.5px solid ${n.id === st.selectedId ? 'var(--color-brand-ink)' : 'var(--color-border-subtle)'}; background:${n.id === st.selectedId ? 'var(--color-surface-card)' : 'var(--color-surface-muted)'}; cursor:pointer;">
                    <div style="font-weight:700; font-size:0.84rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                      ${n.pinned ? '📌 ' : ''}${esc(n.title || 'Untitled Note')}
                    </div>
                    <div style="font-size:0.74rem; color:var(--color-text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                      ${esc((n.body || '').slice(0, 48) || `${(n.checklist || []).length} checklist items`)}
                    </div>
                  </button>
                `).join('')}
              </div>

              ${active ? `
                <div style="display:flex; flex-direction:column; gap:10px; padding:12px; border:1.5px solid var(--color-border-default); border-radius:var(--radius-md); background:var(--color-surface-default);">
                  <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                    <input type="text" class="modal-input pn-title-input" value="${esc(active.title)}" placeholder="Note title..." maxlength="120" aria-label="Note title" style="flex:1; min-height:36px; padding:6px 10px; font-weight:700;">
                    <button type="button" class="btn btn-secondary pn-pin-btn" style="min-height:34px; padding:4px 10px; font-size:0.78rem;">${active.pinned ? '📌 Pinned' : 'Pin'}</button>
                    <button type="button" class="btn btn-secondary pn-del-btn" style="min-height:34px; padding:4px 10px; font-size:0.78rem; color:#b91c1c;">Delete</button>
                  </div>

                  ${st.confirmDeleteId === active.id ? `
                    <div style="padding:8px 10px; border-radius:var(--radius-sm); background:rgba(220,38,38,0.08); border:1px solid #b91c1c; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; font-size:0.82rem;">
                      <span>Delete "${esc(active.title)}" permanently?</span>
                      <div style="display:flex; gap:6px;">
                        <button type="button" class="btn btn-secondary pn-del-cancel" style="min-height:28px; padding:2px 8px; font-size:0.76rem;">Cancel</button>
                        <button type="button" class="btn btn-primary pn-del-confirm" style="min-height:28px; padding:2px 8px; font-size:0.76rem; background:#b91c1c; border-color:#b91c1c;">Confirm Delete</button>
                      </div>
                    </div>` : ''}

                  <div>
                    <textarea class="modal-input pn-body-input" rows="4" maxlength="${MAX_BODY_CHARS}" placeholder="Contacts, hotel addresses, booking refs, reminders..." aria-label="Note body" style="width:100%; resize:vertical; font-size:0.85rem;">${esc(active.body)}</textarea>
                    <div class="pn-char-count" style="text-align:right; font-size:0.74rem; color:var(--color-text-muted); margin-top:2px;">${(active.body || '').length} / ${MAX_BODY_CHARS}</div>
                  </div>

                  <div style="border-top:1px solid var(--color-border-subtle); padding-top:8px;">
                    <div style="font-size:0.78rem; font-weight:700; margin-bottom:6px;">Checklist (Packing, Documents, To-Dos)</div>
                    <div style="display:flex; flex-direction:column; gap:5px; margin-bottom:8px;">
                      ${(active.checklist || []).map(item => `
                        <div style="display:flex; align-items:center; gap:6px; font-size:0.82rem;">
                          <input type="checkbox" class="pn-chk-toggle" data-chk-id="${esc(item.id)}" ${item.done ? 'checked' : ''}>
                          <span style="font-size:0.7rem; padding:1px 6px; border-radius:99px; background:var(--color-surface-muted); text-transform:capitalize;">${esc(item.category || 'todo')}</span>
                          <span style="flex:1; ${item.done ? 'text-decoration:line-through; color:var(--color-text-muted);' : ''}">${esc(item.text)}</span>
                          <button type="button" class="btn btn-secondary pn-chk-del" data-chk-id="${esc(item.id)}" style="min-height:24px; padding:0 6px; font-size:0.72rem;" aria-label="Remove checklist item">×</button>
                        </div>
                      `).join('')}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <select class="modal-input pn-chk-cat" aria-label="Checklist category" style="width:auto; min-height:34px; padding:4px 8px; font-size:0.8rem;">
                        <option value="packing">Packing</option>
                        <option value="documents">Documents</option>
                        <option value="todo">To-Do</option>
                      </select>
                      <input type="text" class="modal-input pn-chk-text" placeholder="Add checklist item..." style="flex:1; min-height:34px; padding:4px 8px; font-size:0.8rem;">
                      <button type="button" class="btn btn-secondary pn-chk-add" style="min-height:34px; padding:4px 10px; font-size:0.8rem;">Add</button>
                    </div>
                  </div>
                </div>
              ` : ''}
            </div>` : ''}
        </div>
      `;

      bindEvents();
    }

    function bindEvents() {
      container.querySelector('.pn-new-btn')?.addEventListener('click', createNewNote);
      container.querySelector('.pn-empty-create')?.addEventListener('click', createNewNote);
      container.querySelector('.pn-retry-btn')?.addEventListener('click', loadNotes);

      const filterEl = container.querySelector('.pn-filter-input');
      filterEl?.addEventListener('input', () => {
        const pos = filterEl.selectionStart || 0;
        st.filter = filterEl.value;
        render();
        const nextFilter = container.querySelector('.pn-filter-input');
        if (nextFilter) {
          nextFilter.focus();
          try { nextFilter.setSelectionRange(pos, pos); } catch {}
        }
      });

      container.querySelectorAll('.pn-list-item').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (st.dirty) await saveActiveNoteNow();
          st.selectedId = btn.getAttribute('data-note-id');
          st.confirmDeleteId = null;
          render();
        });
      });

      const active = currentNote();
      if (!active) return;

      container.querySelector('.pn-title-input')?.addEventListener('input', (e) => {
        active.title = e.target.value;
        scheduleAutosave();
      });

      container.querySelector('.pn-body-input')?.addEventListener('input', (e) => {
        active.body = e.target.value.slice(0, MAX_BODY_CHARS);
        const cntEl = container.querySelector('.pn-char-count');
        if (cntEl) cntEl.textContent = `${active.body.length} / ${MAX_BODY_CHARS}`;
        scheduleAutosave();
      });

      container.querySelector('.pn-pin-btn')?.addEventListener('click', () => {
        active.pinned = !active.pinned;
        st.notes.sort((a, b) => Number(b.pinned) - Number(a.pinned));
        saveActiveNoteNow().then(render);
      });

      container.querySelector('.pn-del-btn')?.addEventListener('click', () => {
        st.confirmDeleteId = active.id;
        render();
      });
      container.querySelector('.pn-del-cancel')?.addEventListener('click', () => {
        st.confirmDeleteId = null;
        render();
      });
      container.querySelector('.pn-del-confirm')?.addEventListener('click', () => deleteNote(active.id));

      container.querySelectorAll('.pn-chk-toggle').forEach(chk => {
        chk.addEventListener('change', () => {
          const item = (active.checklist || []).find(i => i.id === chk.getAttribute('data-chk-id'));
          if (item) {
            item.done = chk.checked;
            saveActiveNoteNow().then(render);
          }
        });
      });

      container.querySelectorAll('.pn-chk-del').forEach(btn => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-chk-id');
          active.checklist = (active.checklist || []).filter(i => i.id !== id);
          saveActiveNoteNow().then(render);
        });
      });

      const addChecklistItem = () => {
        const textEl = container.querySelector('.pn-chk-text');
        const catEl = container.querySelector('.pn-chk-cat');
        const txt = textEl?.value.trim() || '';
        if (!txt) return;
        active.checklist = [...(active.checklist || []), {
          id: `chk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          text: txt.slice(0, 200),
          done: false,
          category: catEl?.value || 'todo',
        }];
        saveActiveNoteNow().then(render);
      };
      container.querySelector('.pn-chk-add')?.addEventListener('click', addChecklistItem);
      container.querySelector('.pn-chk-text')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addChecklistItem();
        }
      });
    }

    loadNotes();

    return {
      hasUnsavedChanges: () => st.dirty,
      flushSave: saveActiveNoteNow,
      destroy: () => {
        clearTimeout(st.saveTimer);
        dirtyInstances.delete(instanceId);
      },
    };
  }

  window.YatraPersonalNotes = { mount };
})();
