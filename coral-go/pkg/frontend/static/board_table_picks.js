import { importOnce } from './import_once.js';
const { filterMenu } = await importOnce('./filter_menu.js');
/** The Board toolbar's lazy parts (task #22445, mock v4): a phone's two menus in place of the strips ("All 5", "View: Table"), and each pill's count. Loaded by board_table.js, so the start path carries none of it. */

/** A phone's menus: each picks through its strip's own button, and follows the strip when the strip is pressed. */
export function addPicks(bar, { pills, sw, pillOpts, pill, view }) {
    const pick = (cls, label, opts, on, strip, attr) => { const s = document.createElement('select'); s.className = `mb-pick ${cls}`; s.setAttribute('aria-label', label);
        for (const [k, l] of opts) { const o = new Option(l, k); o.dataset.label = l; s.append(o); }
        s.value = on; s.addEventListener('change', () => strip.querySelector(`[${attr}="${s.value}"]`)?.click()); strip.addEventListener('click', () => { s.value = strip.querySelector('[aria-pressed="true"]')?.getAttribute(attr) || s.value; }); return s; };
    compactTeamPicks(bar, { pills, sw, pillOpts });
    if (pills) pills.after(pick('mb-pill-pick', 'Show', pillOpts, pill, pills, 'data-pill'));
    addPhoneSearch(bar.closest('.mb-tools'));
    sw.after(pick('mb-view-pick', 'Board view', [['table', 'View: Table'], ['chat', 'View: Chat']], view, sw, 'data-view'));
}

/** Each pill's count of the messages loaded (mock v4: All 5, Questions 2, Mentions 3); the table reads a reply inside its message, so it is no row to count. */
export function countPills(box) {
    const bar = document.querySelector('#mb-tools .mb-table-tools'); if (!bar || !box) return;
    const c = k => box.querySelectorAll(`:scope > ${k}${box.classList.contains('mb-table') ? ':not(.mb-thread-reply)' : ''}`).length;
    const n = { all: c('.mb-message'), questions: c('.mb-q'), mentions: c('.mb-mine') };
    for (const b of bar.querySelectorAll('[data-pill]')) b.lastChild.textContent = n[b.dataset.pill];
    for (const o of bar.querySelectorAll('.mb-pill-pick option')) o.textContent = `${o.dataset.label} ${n[o.value]}`;
    bar.dispatchEvent(new bar.ownerDocument.defaultView.Event('board-counts'));
}

/** Table keeps its phone toolbar compact, with the same search available inside Filters. */
function addPhoneSearch(host) {
    const input = host?.querySelector('.list-bar-search'), menu = host?.querySelector('.list-bar-menu');
    if (!input || !menu || menu.querySelector('.mb-phone-search')) return;
    const label = document.createElement('label'); label.className = 'mb-phone-search'; label.append('Search');
    const proxy = input.cloneNode(); proxy.id = input.id + '-phone'; proxy.value = input.value; label.append(proxy); menu.prepend(label);
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(input, 'value', { configurable: true, get() { return value.get.call(this); }, set(v) { value.set.call(this, v); proxy.value = value.get.call(this); } });
    input.addEventListener('input', () => { proxy.value = input.value; });
    proxy.addEventListener('input', () => { input.value = proxy.value; input.dispatchEvent(new Event('input', { bubbles: true })); });
    host.querySelector('.list-bar-toggle')?.addEventListener('click', () => { proxy.value = input.value; if (!menu.hidden && proxy.getClientRects().length) proxy.focus(); });
}


// The approved team phone toolbar (#26219): real menu buttons can retain a 44px
// invisible hit area around their 28px chip, unlike a shrunken native select.
function compactTeamPicks(bar, { pills, sw, pillOpts }) {
    if (!bar.closest('#mb-tools')) return;
    const host = document.createElement('span'); host.className = 'board-phone-picks'; bar.append(host);
    let signature = '';
    const draw = () => {
        const next = [pills?.textContent, pills?.querySelector('[aria-pressed="true"]')?.dataset.pill, sw.querySelector('[aria-pressed="true"]')?.dataset.view].join('|');
        if (next === signature) return; signature = next;
        const make = (strip, attr, name, options) => filterMenu('', { name: '', label: name,
            items: options, current: strip.querySelector('[aria-pressed="true"]')?.getAttribute(attr),
            onPick: key => { strip.querySelector(`[${attr}="${key}"]`)?.click(); draw(); } });
        const menus = [];
        if (pills) menus.push(make(pills, 'data-pill', 'Show board messages', pillOpts.map(([key, label]) => {
            const count = pills.querySelector(`[data-pill="${key}"] .mb-pill-n`)?.textContent || '';
            return {key, label: `${label}${count ? ' ' + count : ''}`};
        })));
        menus.push(make(sw, 'data-view', 'Board view', [{key:'table',label:'Table'}, {key:'chat',label:'Chat'}]));
        host.replaceChildren(...menus);
    };
    bar.addEventListener('board-counts', draw); sw.addEventListener('click', draw); pills?.addEventListener('click', draw); draw();
}
