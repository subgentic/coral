/** The Board toolbar's lazy parts (task #22445, mock v4): a phone's two menus in place of the strips ("All 5", "View: Table"), and each pill's count. Loaded by board_table.js, so the start path carries none of it. */

/** A phone's menus: each picks through its strip's own button, and follows the strip when the strip is pressed. */
export function addPicks(bar, { pills, sw, pillOpts, pill, view }) {
    const pick = (cls, label, opts, on, strip, attr) => { const s = document.createElement('select'); s.className = `mb-pick ${cls}`; s.setAttribute('aria-label', label);
        for (const [k, l] of opts) { const o = new Option(l, k); o.dataset.label = l; s.append(o); }
        s.value = on; s.addEventListener('change', () => strip.querySelector(`[${attr}="${s.value}"]`)?.click()); strip.addEventListener('click', () => { s.value = strip.querySelector('[aria-pressed="true"]')?.getAttribute(attr) || s.value; }); return s; };
    if (pills) pills.after(pick('mb-pill-pick', 'Show', pillOpts, pill, pills, 'data-pill'));
    sw.after(pick('mb-view-pick', 'Board view', [['table', 'View: Table'], ['chat', 'View: Chat']], view, sw, 'data-view'));
}

/** Each pill's count of the messages loaded (mock v4: All 5, Questions 2, Mentions 3); the table reads a reply inside its message, so it is no row to count. */
export function countPills(box) {
    const bar = document.querySelector('#mb-tools .mb-table-tools'); if (!bar || !box) return;
    const c = k => box.querySelectorAll(`:scope > ${k}${box.classList.contains('mb-table') ? ':not(.mb-thread-reply)' : ''}`).length;
    const n = { all: c('.mb-message'), questions: c('.mb-q'), mentions: c('.mb-mine') };
    for (const b of bar.querySelectorAll('[data-pill]')) b.lastChild.textContent = n[b.dataset.pill];
    for (const o of bar.querySelectorAll('.mb-pill-pick option')) o.textContent = `${o.dataset.label} ${n[o.value]}`;
}
