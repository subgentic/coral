// The Calendar's layout probes, shared by the calendar_*_browser suites (task #25870, Fable's review of 07f6aae004).
// Each returns a page expression; evaluate it with the suite's ev() and check the fields.

/** The floating month on a desktop: right under the Calendar button (or its date line), beside the button, and all of it in the window. */
const floatProbe = btnSel => `(() => {
    const n = document.querySelector('.cal-panel'), p = n.getBoundingClientRect(), b = document.querySelector(${JSON.stringify(btnSel)}).getBoundingClientRect();
    const next = document.querySelector(${JSON.stringify(btnSel)}).closest('.list-bar-search-row')?.nextElementSibling, line = next && next.matches('.list-bar-calendar-line:not([hidden])') ? next.getBoundingClientRect() : null; // the date line sits right after the bar's row
    const under = Math.max(b.bottom, line ? line.bottom : 0);
    return { top: Math.round(p.top), under: Math.round(under), left: Math.round(p.left), right: Math.round(p.right), btnL: Math.round(b.left), btnR: Math.round(b.right), bottom: Math.round(p.bottom), vh: innerHeight, vw: innerWidth,
        cut: n.scrollHeight - n.clientHeight,
        rightUnder: p.top >= under - 1 && p.top <= under + 14, besideBtn: p.left <= b.right && p.right >= b.left, inView: p.top >= 0 && p.bottom <= innerHeight && p.left >= 0 && p.right <= innerWidth };
})()`;

/** The Calendar button and the search box in the bar's row do not overlap, and a shown search box is more than a stub. */
const searchClearProbe = (btnSel, rootSel) => `(() => {
    const b = document.querySelector(${JSON.stringify(btnSel)}).getBoundingClientRect();
    const s = [...document.querySelectorAll(${JSON.stringify(rootSel + ' .list-bar-search-wrap')})].find(e => e.getClientRects().length && e.getBoundingClientRect().width > 0);
    if (!s) return { search: false, apart: true, wide: true };
    const r = s.getBoundingClientRect(), apart = r.right <= b.left + 0.5 || b.right <= r.left + 0.5 || r.bottom <= b.top + 0.5 || b.bottom <= r.top + 0.5;
    return { search: true, apart, wide: r.width >= 44, s: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], b: [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] };
})()`;
module.exports = { floatProbe, searchClearProbe };
