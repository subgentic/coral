'use strict';
// The context-line census (task #22609): a goal or task in a row's context line is only its number ("#345", "task #22493") and the line is one line. In the Inbox lists a goal is named by its
// title with no number (task #23888, .ir-goal-named): it counts as a goal link and must draw no "#N". Run it in a page that shows rows drawn by the row
// library, at 1280 and 390; the suites for Needs you, Activity, Saved, Goals and the Artifacts list call it once rows with a goal and a task are on screen.
const assert = require('node:assert');
// Violations on the page now: a goal or task link whose text is more than its number, and a context with such a link that takes more than one line (no exemption: a quote, a question or a command is its own line above the context, never inside it).
const EXPR = `(() => {
  const out = [], seen = { links: 0, tasks: 0, lines: 0 };
  for (const c of document.querySelectorAll('.ir-context, .ir-refs')) {
    if (!c.getClientRects().length) continue;
    const links = [...c.querySelectorAll('a, button, .ir-goal-named')].filter(a => a.classList.contains('ir-goal-named') || /^(#\\d+|task #\\d+)(\\s|$)/i.test(a.textContent.trim()));
    if (!links.length) continue;
    seen.lines++;
    for (const a of links) { seen.links++; const t = a.textContent.trim(); if (/^task /i.test(t)) seen.tasks++; const flatGoal = c.closest('.goal-decision-flat') && /^#\\d+ \\S/.test(t); if (a.classList.contains('ir-goal-named')) { if (/#\\d/.test(t)) out.push('named goal says "' + t.slice(0, 60) + '"'); continue; } if (!flatGoal && !/^(#\\d+|task #\\d+)$/i.test(t)) out.push('link says "' + t.slice(0, 60) + '"'); } /* Flat tasks names the goal after its number (walk 2, item 4: number and title) */
    const lh = parseFloat(getComputedStyle(c).lineHeight) || 18;
    if (c.getBoundingClientRect().height > lh * 1.5) out.push('context takes ' + Math.round(c.getBoundingClientRect().height / lh * 10) / 10 + ' lines: ' + c.textContent.trim().slice(0, 80));
  }
  // The table cells that name a goal or a task (a Goal or Task column, the review table, the queue): the same words, drawn by the same helper (goal_task_words.js).
  for (const a of document.querySelectorAll('a[data-goal-link], button[data-goal-link], a[data-task-link], button[data-task-link], a[data-goal-id], a[data-task-id]')) {
    if (!a.getClientRects().length || a.closest('.ir-context, .ir-refs')) continue;
    seen.links++; const t = a.textContent.trim(); if (/^task /i.test(t)) seen.tasks++; if (!/^(#\\d+|task #\\d+)$/i.test(t)) out.push('cell says "' + t.slice(0, 60) + '"');
  }
  return { out, seen };
})()`;
/** assertContextNumbers(ev, label): fails with each violation; needs at least one goal or task link on screen (a census over nothing is no census). */
async function assertContextNumbers(ev, label, { need = 1, tasks = 0 } = {}) {
    const r = await ev(EXPR);
    assert.deepEqual(r.out, [], label + ': a goal or task in a context line is only its number, on one line (task #22609): ' + JSON.stringify(r));
    assert.ok(r.seen.tasks >= tasks, label + ': the census saw ' + r.seen.tasks + ' task links, wanted ' + tasks);
    assert.ok(r.seen.links >= need, label + ': the census saw ' + r.seen.links + ' goal or task links, wanted ' + need);
}
module.exports = { assertContextNumbers, CONTEXT_NUMBERS_EXPR: EXPR };
