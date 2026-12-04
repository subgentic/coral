/* One device-local preference for every list (#24206). theme_init applies it before
 * first paint; only the root stores the current value. Numeric tables keep their renderer. */
import { loadStyles } from './lazy_styles.js';
await loadStyles('row_size.css');
import { el } from './dom_el.js';
import { browserLocal } from './safe_storage.js';
const KEY = 'coral-row-size';
const root = () => document.documentElement;
const choice = () => root().getAttribute('data-row-size') === 'compact' ? 'compact' : 'normal';
function sync() {
    for (const group of document.querySelectorAll('.row-size-control')) for (const button of group.querySelectorAll('[data-row-choice]')) {
        const on = button.dataset.rowChoice === choice(); button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1;
    }
}
function places() {
    const seen = new Set(), out = [];
    for (const row of document.querySelectorAll('.ir-modes .ir-row')) {
        if (!row.getClientRects().length) continue;
        let sc = row.parentElement;
        while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
        if (!sc || sc === document.body) sc = document.scrollingElement;
        if (!sc || seen.has(sc)) continue;
        const box = sc === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : sc.getBoundingClientRect(), rect = row.getBoundingClientRect();
        if (rect.top < box.top || rect.top >= box.bottom) continue;
        seen.add(sc); out.push({ sc, row, top: rect.top });
    }
    return out;
}
function apply(next, save) {
    if (!['normal', 'compact'].includes(next) || next === choice()) return;
    const anchors = places(), active = document.activeElement, focusedRow = active?.closest?.('.ir-row');
    root().setAttribute('data-row-size', next);
    if (save) { if (next === 'normal') browserLocal.remove(KEY); else browserLocal.set(KEY, next); }
    for (const a of anchors) if (a.row.isConnected) a.sc.scrollTop += a.row.getBoundingClientRect().top - a.top;
    if (focusedRow && active.isConnected && !active.getClientRects().length) (focusedRow.querySelector('.ir-name') || focusedRow).focus({ preventScroll: true });
    window.dispatchEvent(new window.CustomEvent('coral:row-size', { detail: { size: next } }));
}
window.addEventListener('coral:row-size', sync);
window.addEventListener('sto' + 'rage', e => { if (e.key === KEY) apply(e.newValue === 'compact' ? 'compact' : 'normal', false); });
const ICONS = {
    normal: [{ tag: 'rect', x: 3, y: 4, width: 18, height: 6, rx: 1 }, { tag: 'rect', x: 3, y: 14, width: 18, height: 6, rx: 1 }],
    compact: [{ tag: 'path', d: 'M3 5h18M3 10h18M3 15h18M3 20h18' }],
};
function control(words) {
    const group = el('div', `btn-seg row-size-control${words ? ' row-size-setting' : ' row-size-toggle'}`); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Row size');
    for (const value of ['normal', 'compact']) {
        const name = value === 'normal' ? 'Normal' : 'Compact', button = el('button', `btn${words ? '' : ' btn-icon'}`); button.type = 'button'; button.dataset.rowChoice = value; button.setAttribute('role', 'radio'); button.setAttribute('aria-label', `${name} rows on every list`); button.title = `${name} rows on every list`;
        const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
        for (const [key, val] of Object.entries({ width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'aria-hidden': true })) svg.setAttribute(key, String(val));
        for (const { tag, ...attrs } of ICONS[value]) { const shape = document.createElementNS(ns, tag); for (const [key, val] of Object.entries(attrs)) shape.setAttribute(key, String(val)); svg.append(shape); }
        button.append(svg);
        if (words) button.append(el('span', '', name));
        const on = value === choice(); button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1;
        button.addEventListener('click', () => apply(value, true)); group.append(button);
    }
    group.addEventListener('keydown', e => {
        const buttons = [...group.querySelectorAll('[data-row-choice]')], i = buttons.indexOf(document.activeElement), to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: 1 }[e.key];
        if (i < 0 || to === undefined) return;
        e.preventDefault(); const next = buttons[(to + buttons.length) % buttons.length]; next.click(); next.focus();
    });
    return group;
}
/** Idempotent: common toolbar builders and pageHeader may both adopt the row. */
export function mountToggle(row) {
    if (!row) return null;
    const group = row.querySelector('.row-size-toggle') || control(false);
    const before = row.querySelector('.list-bar-toggle, .list-bar-filter-btn') || row.querySelector(':scope > .list-bar-more, :scope > .team-tb-action, :scope > .page-header-actions');
    const host = before?.parentElement || row;
    if (group.parentElement !== host || group.nextElementSibling !== before) host.insertBefore(group, before);
    return group;
}
export function drawPicker(slot) {
    slot.replaceChildren(control(true));
}
