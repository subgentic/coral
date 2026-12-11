// The Calendar's layout probes, shared by the calendar_*_browser suites (task #25870, Fable's review of 07f6aae004).
// Each returns a page expression; evaluate it with the suite's ev() and check the fields.

/** The floating month on a desktop: over the left sidebar (its width, level with the Calendar's row; the Operator on side-by-side v4), or with the sidebar
 *  shut, right under the Calendar button and beside it; all of it in the window, nothing cut. `spot` is 'sidebar' or 'button'; `ok` is that spot's rule. */
const floatProbe = btnSel => `(() => {
    const n = document.querySelector('.cal-panel'), p = n.getBoundingClientRect(), b = document.querySelector(${JSON.stringify(btnSel)}).getBoundingClientRect();
    const next = document.querySelector(${JSON.stringify(btnSel)}).closest('.list-bar-search-row')?.nextElementSibling, line = next && next.matches('.list-bar-calendar-line:not([hidden])') ? next.getBoundingClientRect() : null; // the date line sits right after the bar's row
    const side = [...document.querySelectorAll('aside.sidebar')].map(e => e.getBoundingClientRect()).find(r => r.width >= 260 && r.height > 0 && r.left >= 0 && r.right <= b.left);
    const under = Math.max(b.bottom, line ? line.bottom : 0);
    const overSide = !!side && p.left >= side.left - 1 && p.right <= side.right + 1 && Math.abs(p.top - Math.max(side.top + 8, b.top)) <= 2;
    const rightUnder = p.top >= under - 1 && p.top <= under + 14, besideBtn = p.left <= b.right && p.right >= b.left;
    return { spot: side ? 'sidebar' : 'button', ok: side ? overSide : rightUnder && besideBtn, side: side ? [Math.round(side.left), Math.round(side.top), Math.round(side.width)] : null,
        top: Math.round(p.top), left: Math.round(p.left), right: Math.round(p.right), bottom: Math.round(p.bottom), btn: [Math.round(b.left), Math.round(b.top), Math.round(b.right)], under: Math.round(under), vh: innerHeight, vw: innerWidth,
        cut: n.scrollHeight - n.clientHeight, inView: p.top >= 0 && p.bottom <= innerHeight && p.left >= 0 && p.right <= innerWidth };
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
