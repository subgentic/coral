'use strict';
// The count pill beside a folder heading (task #22711, mock v4): Activity says "6 actions", Saved "4 saved" / "3 done", in a pill on the heading's own row in the toolbar, at 1280 and 390, not as a line under the toolbar.
const assert = require('node:assert');
async function assertCountPill(ev, label, words) {
    const r = await ev(`(() => { const h = document.querySelector('#group-table-view .inbox-folder-toolbar .inbox-folder-head'), c = h && h.querySelector('.session-group-count'), t = h && h.querySelector('h2'); if (!c || !t) return null;
        const cb = c.getBoundingClientRect(), tb = t.getBoundingClientRect(); return { text: c.textContent.trim(), shown: c.getClientRects().length > 0 && cb.width >= 24 && cb.height >= 12 && getComputedStyle(c).visibility !== 'hidden' && c.getBoundingClientRect().left >= 0, size: Math.round(cb.width) + 'x' + Math.round(cb.height), pos: Math.round(cb.left) + ',' + Math.round(cb.top), phone: innerWidth < 768, sameRow: Math.abs(cb.top + cb.height / 2 - (tb.top + tb.height / 2)) <= 10, after: cb.left >= tb.right - 1, filled: getComputedStyle(c).backgroundColor !== 'rgba(0, 0, 0, 0)', border: parseFloat(getComputedStyle(c).borderTopWidth) > 0, oldLine: !!document.querySelector('.al-sum'), width: Math.round(cb.right), vw: innerWidth }; })()`);
    if (r && r.phone) { // a phone: the count is a pill right after the title in the top bar (mock .phone-count-pill: 12 px words, 3 px above and below), and the toolbar does not say it again
        const p = await ev(`(() => { const bar = document.querySelector('#top-phone-bar'), t = bar && bar.querySelector('.phone-bar-title-text'), c = bar && bar.querySelector('.phone-count-pill'); if (!t || !c) return null; const tb = t.getBoundingClientRect(), cb = c.getBoundingClientRect(), cs = getComputedStyle(c), head = document.querySelector('#group-table-view .inbox-folder-head .session-group-count');
            return { text: c.textContent.trim(), gap: Math.round(cb.left - tb.right), dy: Math.round((cb.top + cb.height / 2) - (tb.top + tb.height / 2)), h: Math.round(cb.height), radius: parseFloat(cs.borderTopLeftRadius), fs: cs.fontSize, pad: cs.paddingTop + ' ' + cs.paddingLeft, bg: cs.backgroundColor, within: cb.right <= innerWidth && cb.left >= 0, headShown: !!head && head.getClientRects().length > 0 }; })()`);
        assert.ok(p, label + ': the top bar has the count pill beside its title');
        assert.ok(words.test(p.text) && p.gap >= 0 && p.gap <= 16 && Math.abs(p.dy) <= 4 && p.h === 23 && p.radius >= 11.5 && p.fs === '12px' && p.pad === '3px 9px' && p.within && !p.headShown && p.bg !== 'rgba(0, 0, 0, 0)', label + ': the count is a pill right after the title in the top bar, a 23 px capsule, 12 px words with 3px 9px padding, and not drawn again in the toolbar (task #22711): ' + JSON.stringify(p));
        return;
    }
    assert.ok(r, label + ': the heading has its count pill');
    assert.ok(words.test(r.text) && r.shown && (r.sameRow && r.after) && (r.filled || r.border) && !r.oldLine && r.width <= r.vw, label + ': the count is a pill beside the heading on its row, saying ' + words + ' (task #22711): ' + JSON.stringify(r));
}
module.exports = { assertCountPill };
