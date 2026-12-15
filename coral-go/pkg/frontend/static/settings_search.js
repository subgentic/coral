// The search box over a settings view's rows (#15058): loaded only by a page that asks for it (spec.search), so it is not in the start bundle.

/** The search box over every row of the sections (#15058): the rows that match by label or help stay, each under its section's name; Enter (or a click on a match's name) opens the first one's section; Esc clears.
 *  opts: label and placeholder; for a dialog whose markup is not the team's (the app Settings, task #26433): rows (a selector), sectionOf(pane), openSection(id), onSearch(searching),
 *  slashKey (the '/' key in that element focuses the box), onlyMatches (a pane's other content, its buttons and blocks, is hidden while searching, and a closed fold with a match opens)
 *  and box (a .tsg-search already in the page, with its .tsg-search-input and .tsg-search-status: it is wired, not drawn, and what was typed before is searched at once). */
export function searchBox(root, opts = {}) {
    const shellEl = root.querySelector('.settings-shell');
    const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
    const box = opts.box || node('div', 'tsg-search');
    let input = box.querySelector('.tsg-search-input'), status = box.querySelector('.tsg-search-status');
    if (!opts.box) {
        box.setAttribute('role', 'search');
        input = node('input', 'field field-dense tsg-search-input'); input.type = 'search'; input.autocomplete = 'off'; input.placeholder = opts.placeholder || 'Search settings'; input.setAttribute('aria-label', opts.label || 'Search settings');
        status = node('p', 'tsg-search-status'); status.setAttribute('role', 'status'); status.hidden = true;
        box.append(input, status);
    }
    const ROWS = opts.rows || '.sv-row[data-key]:not(.sv-row-heading):not(.sv-row-notice)';
    const sectionOf = opts.sectionOf || (pane => pane?.dataset.section);
    const openSection = opts.openSection || (id => shellEl.querySelector(`.settings-tab[data-section="${id}"]`)?.click());
    const nameOf = row => row.querySelector('.sv-label, dt label, dt > span:first-child, dt')?.textContent.trim() || '';
    const textOf = row => `${(row.querySelector('.sv-text, dt') || row).textContent} ${(row.dataset.key || '').replace(/[_-]+/g, ' ')}`; // its name, its help and its key's words: 'telemetry' finds Usage analytics (task #26433)
    let first = null, off = [], opened = [], unhid = [];
    const hiddenIn = (row, pane) => { for (let n = row; n && n !== pane; n = n.parentElement) if (n.hidden) return true; return false; };
    function onlyMatches(pane, matches) { // everything on the way to a match stays; its other children are hidden; the section's name stays
        const keep = new Set([pane]);
        for (const row of matches) for (let n = row.parentElement; n && n !== pane; n = n.parentElement) { keep.add(n); if (n.tagName === 'DETAILS' && !n.open) { n.open = true; opened.push(n); } }
        for (const holder of keep) for (const c of holder.children) if (!keep.has(c) && !matches.includes(c) && !c.matches('.settings-pane-title') && !c.querySelector('.settings-pane-title') && !c.hasAttribute('data-nomatch')) { c.setAttribute('data-nomatch', '1'); off.push(c); }
    }
    function apply() {
        const q = input.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean);
        root.classList.toggle('tsg-searching', !!q);
        first = null; let hits = 0;
        for (const c of off) c.removeAttribute('data-nomatch'); off = [];
        for (const d of opened) d.open = false; opened = [];
        for (const p of unhid) p.hidden = true; unhid = [];
        for (const pane of shellEl.querySelectorAll('.settings-pane')) {
            const matches = [];
            for (const row of pane.querySelectorAll(ROWS)) {
                const text = textOf(row).toLowerCase();
                const on = !!q && !pane.dataset.empty && !hiddenIn(row, pane) && words.every(w => text.includes(w));
                if (on) { row.setAttribute('data-match', '1'); row.removeAttribute('data-nomatch'); matches.push(row); hits++; first = first || row; }
                else { row.removeAttribute('data-match'); if (q) row.setAttribute('data-nomatch', '1'); else row.removeAttribute('data-nomatch'); }
            }
            if (opts.onlyMatches && matches.length) { onlyMatches(pane, matches); if (pane.hidden) { pane.hidden = false; unhid.push(pane); } } // a section not open shows its matches too (a [hidden] rule may win over the stylesheet's)
            pane.toggleAttribute('data-hit', matches.length > 0);
        }
        status.hidden = !q;
        status.textContent = !q ? '' : hits ? `${hits} ${hits === 1 ? 'setting matches' : 'settings match'}` : `No settings match \u201c${input.value.trim()}\u201d`;
        opts.onSearch?.(!!q);
    }
    function clear() { input.value = ''; apply(); }
    // the match's section opens, its control has the focus and the status says where it is (#15058)
    function go(row) {
        const pane = row.closest('.settings-pane'), id = sectionOf(pane), label = nameOf(row);
        clear(); if (id) openSection(id);
        for (let n = row.parentElement; n && n !== pane; n = n.parentElement) if (n.tagName === 'DETAILS') n.open = true; // a setting under Advanced: its fold stays open
        row.scrollIntoView({ block: 'center' }); row.setAttribute('data-match', '1'); setTimeout(() => row.removeAttribute('data-match'), 3000);
        const seen = e => e.getClientRects().length > 0, fields = [...row.querySelectorAll('input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled])')].filter(seen);
        (fields[0] || [...row.querySelectorAll('button:not([disabled]):not(.sv-info)')].find(seen))?.focus({ preventScroll: true }); // the setting's own field first: not a reset or (i) button, and not one that is not drawn
        status.hidden = false; status.textContent = `Opened ${pane?.dataset.title || 'the section'}: ${label}`;
    }
    input.addEventListener('input', apply);
    input.addEventListener('keydown', e => {
        if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); clear(); }
        else if (e.key === 'Enter' && first) { e.preventDefault(); go(first); }
    });
    // a click on a match's name (not on its control) opens its section, as Enter does (task #26433)
    shellEl.addEventListener('click', e => {
        if (!input.value.trim() || e.target.closest('input, select, textarea, button, a')) return; // a name that is a <label for>: the default (a switch flipped) is cancelled below
        const row = e.target.closest('[data-match]'), name = row && e.target.closest('.sv-label, .sv-text, dt');
        if (row && name) { e.preventDefault(); go(row); }
    });
    shellEl.querySelector('.settings-tabs')?.addEventListener('click', () => { if (input.value) clear(); });
    if (opts.slashKey) opts.slashKey.addEventListener('keydown', e => { // '/' from anywhere in the dialog but a field puts the focus in the box (task #26433)
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, select, textarea, [contenteditable=""], [contenteditable="true"]') || !input.getClientRects().length || (box.closest('.modal-header') || box).getBoundingClientRect().width <= 1) return; // not when the box is off screen (a phone's section hides the header)
        e.preventDefault(); input.focus(); input.select();
    });
    if (input.value) apply(); // typed while this module loaded
    return box;
}

/** Puts the page's grouping on its rows (#15058): a field with level: 1 is a large heading (an h4 beside the pane's own), a field with under: 'toggle' hangs on that toggle. Called once the view is drawn. */
export function groupRows(root, groups) {
    for (const g of groups) for (const f of g.fields || []) {
        const row = root.querySelector(`.sv-row[data-key="${f.key}"]`); if (!row) continue;
        if (f.under) row.classList.add('tsg-dep');
        if (f.type === 'heading' && f.level !== 1) row.classList.add('tsg-sub');
        if (f.level === 1) { row.classList.add('tsg-big'); const h = row.querySelector('.sv-heading'); if (h) { const big = document.createElement('h4'); big.className = 'sv-heading tsg-big-h'; big.id = h.id; big.textContent = h.textContent; h.replaceWith(big); } }
    }
}
