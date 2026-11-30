'use strict';
// The context-line census (task #22609): a goal or task in a row's context line is only its number ("#345", "task #22493") and the line is one line. Run it in a page that shows rows drawn by the row
// library, at 1280 and 390; the suites for Needs you, Activity, Saved, Goals and the Artifacts list call it once rows with a goal and a task are on screen.
const assert = require('node:assert');
// Violations on the page now: a goal or task link whose text is more than its number, and a context with such a link that takes more than one line (a context that also holds a question or a command may wrap: that text is long by nature).
const EXPR = `(() => {
  const out = [], seen = { links: 0, lines: 0 };
  for (const c of document.querySelectorAll('.ir-context')) {
    if (!c.getClientRects().length) continue;
    const links = [...c.querySelectorAll('a, button')].filter(a => /^(#\\d+|task #\\d+)(\\s|$)/i.test(a.textContent.trim()));
    if (!links.length) continue;
    seen.lines++;
    for (const a of links) { seen.links++; const t = a.textContent.trim(); if (!/^(#\\d+|task #\\d+)$/i.test(t)) out.push('link says "' + t.slice(0, 60) + '"'); }
    const lh = parseFloat(getComputedStyle(c).lineHeight) || 18;
    if (!c.querySelector('.ir-quote, .ir-reply, .nl-command, .nl-file-question') && c.getBoundingClientRect().height > lh * 1.5) out.push('context takes ' + Math.round(c.getBoundingClientRect().height / lh * 10) / 10 + ' lines: ' + c.textContent.trim().slice(0, 80));
  }
  return { out, seen };
})()`;
/** assertContextNumbers(ev, label): fails with each violation; needs at least one goal or task link on screen (a census over nothing is no census). */
async function assertContextNumbers(ev, label, { need = 1 } = {}) {
    const r = await ev(EXPR);
    assert.deepEqual(r.out, [], label + ': a goal or task in a context line is only its number, on one line (task #22609): ' + JSON.stringify(r));
    assert.ok(r.seen.links >= need, label + ': the census saw ' + r.seen.links + ' goal or task links, wanted ' + need);
}
module.exports = { assertContextNumbers, CONTEXT_NUMBERS_EXPR: EXPR };
