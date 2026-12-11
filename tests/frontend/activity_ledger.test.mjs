// The Activity ledger on the shared Inbox row (goal #347, task #22405; spec v5 sections 8 and 12, mock v4): a file's Versions menu, the verdict with its mark, the clock time, days with their counts,
// the context line (the answer to its asker, ⚑ goal · task as links), your note as a box, a command as text, and Goal and task grouping (a goal head with task #22436's facts, a fold that hides
// and shows without a rebuild, the team said once). jsdom, no browser: node activity_ledger.test.mjs. The layout is checked in Chrome by activity_shared_row_browser.test.js.
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body><script id="coral-boot" type="application/json">{"mode":"local"}</script></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'localStorage', 'location', 'sessionStorage', 'getComputedStyle', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MutationObserver', 'AbortController', 'CSS', 'history']) {
    if (dom.window[k] !== undefined) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
}
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const Ledger = await import(pathToFileURL(path.join(dir, 'activity_ledger.js')).href);
const { modelOf } = await import(pathToFileURL(path.join(dir, 'inbox_row.js')).href);
const click = n => n.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
const hex = n => String(n).repeat(64).slice(0, 64);
const file = (id, n, at, action = 'approve') => ({ id, at, action, item_kind: 'file', item_id: hex(n), version: hex(n), title: 'plan.md', team: 'team' });
const opened = [], goals = [], tasks = [];
const x = { label: 'Activity', parts: r => ({ did: r.action === 'approve' ? 'Approved' : r.action === 'changes' ? 'Asked for changes' : 'Answered', on: r.title, detail: r.note || '', about: '' }), opens: () => true, openRow: r => opened.push(r), openLabel: r => r.title,
    fromWords: r => r.asker ? `from ${r.asker}` : '', keyOf: r => String(r.id), openGoal: r => goals.push(r.goal_id), openTask: r => tasks.push(r.task_id) };
// Midday today, local time: the rows are seconds old and expect "Today", and a real clock inside the first minute after local midnight put the 60 s old row under "Yesterday" (task #25837).
const noon = new Date(); noon.setHours(12, 0, 0, 0);
const now = noon.getTime(), ago = ms => new Date(now - ms).toISOString();
const text = n => n?.textContent.replace(/\s+/g, ' ').trim();
document.body.append(document.createElement('main'));
const mount = n => { document.querySelector('main').replaceChildren(n); return n; };

// a file with two versions in the list: Versions (2) ▾, newest first, a pick opens that version's record; one version: none
{
    const box = mount(Ledger.ledger([file(4, 9, ago(1e3)), file(3, 3, ago(3e3)), file(2, 2, ago(6e4), 'changes')].map(r => r.id === 4 ? { ...r, title: 'other.md' } : r), x, { now }));
    const m3 = modelOf(box.querySelector('.al-row[data-key="3"]'));
    assert.equal(m3.actions[0].label, 'Versions (2) ▾');
    assert.deepEqual(m3.actions[0].menu.map(a => a.label.split(' · ')[0]), ['v2', 'v1'], 'newest first');
    m3.actions[0].menu[1].run(); assert.equal(opened.at(-1).id, 2, 'a pick opens that version\'s record');
    assert.ok(!modelOf(box.querySelector('.al-row[data-key="4"]')).actions.some(a => /^Versions/.test(a.label)), 'one version: no Versions');
    // days: a heading with its count above its own list; the time at the right is the clock, with its stamp
    assert.deepEqual([...box.querySelectorAll('.al-date-head')].map(h => [h.firstChild.textContent, h.querySelector('.al-day-count').textContent]), [['Today', '3']]);
    const t = box.querySelector('.al-row .ir-time');
    assert.match(t.textContent, /\d:\d\d/); assert.ok(t.dateTime);
    // the verdict with its mark, never by its colour alone
    assert.deepEqual([...box.querySelectorAll('.al-row .ir-status')].map(text), ['✓ Approved', '✓ Approved', '↺ Sent back']);
}

// the server's version list wins: "version 1 of 3" once, Versions (3) with every version, one no record names opens by its digest
{
    const sv = n => ({ digest: hex(n), n, at: ago(9e4 - n) });
    const box = mount(Ledger.ledger([{ ...file(30, 1, ago(7e3)), file_n: 1, file_latest_n: 3, file_versions: [sv(1), sv(2), sv(3)] }], x, { now }));
    const row = box.querySelector('.al-row');
    assert.equal(text(row.querySelector('.ir-ver')), 'version 1 of 3');
    const m = modelOf(row); assert.equal(m.actions[0].label, 'Versions (3) ▾');
    assert.deepEqual(m.actions[0].menu.map(a => a.label.split(' · ')[0]), ['v3', 'v2', 'v1']);
    m.actions[0].menu[1].run(); assert.equal(opened.at(-1).version, hex(2));
    const latest = mount(Ledger.ledger([{ ...file(31, 3, ago(0)), file_n: 3, file_latest_n: 3 }], x, { now }));
    assert.equal(text(latest.querySelector('.ir-ver')), 'version 3', 'the newest version has no "of N"');
    assert.ok(latest.querySelector('.al-row .ir-name'), 'the title opens it');
}

// an answered question: the answer to its asker, then ⚑ goal · task as links that open them; under its task in grouping, neither is said again
const q = { id: 7, at: ago(0), action: 'answer', item_kind: 'question', item_id: '5', title: 'Did it arrive?', note: 'from Orchestrator · Yes, it did', asker: 'Orchestrator', team: 'team', goal_id: 41, goal_title: 'Checkout redesign', task_id: 413, task_title: 'One-page layout' };
{
    const box = mount(Ledger.ledger([q], x, { now })), ctx = [...box.querySelectorAll('.al-row .ir-context')].find(c => c.querySelector('.ir-reply'));
    assert.match(text(ctx.querySelector('.ir-reply')), /^to Orchestrator$/); assert.equal(text(ctx.previousElementSibling), '“Yes, it did”', 'the quote is its own line above the context (task #22609)'); assert.ok(!ctx.querySelector('.ir-quote'));
    const links = [...box.querySelectorAll('.al-row .ir-refs .ir-link')];
    assert.deepEqual(links.map(text), ['Checkout redesign', 'task #413']); assert.deepEqual(links.map(a => a.getAttribute('title')), ['Checkout redesign', null]); assert.deepEqual(links.map(a => a.getAttribute('aria-label')), ['Goal: Checkout redesign', 'task #413 One-page layout']); assert.deepEqual([links[1].hasAttribute('data-ref-preview'), links[1].dataset.team, links[1].dataset.id], [true, 'team', '413']); // the goal by its title with no #N (task #23888), the task by its number with its whole name (task #22609); the task's hover is the preview card, with no native title (task #23893)
    links.forEach(click); assert.deepEqual([goals.at(-1), tasks.at(-1)], [41, 413]);
    assert.equal(text(box.querySelector('.al-row .ir-status')), 'Answered');
    assert.equal(modelOf(box.querySelector('.al-row')).actions[0].label, 'View thread');
}

// your note on a file: a box that says whose words they are; a permission's command is text, never markup (Security MUST 4, task #22144)
{
    const box = mount(Ledger.ledger([{ ...file(51, 7, ago(0), 'changes'), note: 'Fix the title' },
        { id: 61, at: ago(1), action: 'prompt_reject', item_kind: 'agent', item_id: 'a', title: 'a', note: 'No', command: '<b>x</b><img src=x onerror=alert(1)>…', team: 'team' }], x, { now }));
    const [ra, rb] = [...box.querySelectorAll('.al-row')];
    assert.equal(text(ra.querySelector('.ir-body p')), 'Your note: Fix the title', 'the label runs inline before your words (mock v4)');
    assert.ok(text(rb.querySelector('.ir-context')).includes('<b>x</b><img src=x onerror=alert(1)>…'));
    assert.equal(rb.querySelectorAll('img, b').length, 0);
    assert.equal(text(rb.querySelector('.ir-status')), '× Denied');
    assert.equal(text(rb.querySelector('.ir-title')), 'a asked for permission');
}

// Goal and task grouping: the goal head (its actions counted, task #22436's state, driver and team), its task (team inherited), the action under it (no goal or task link); the fold hides
// and shows the same rows (nothing rebuilt) and is remembered
{
    const facts = { goal_team: 'Team', goal_state: 'active', goal_driver: 'Orchestrator', goal_tasks_done: 3, goal_tasks_total: 5 };
    const list = mount(Ledger.ledger([{ ...q, ...facts }], x, { now, groupFor: () => ({}) }));
    const head = list.querySelector('.al-row.ir-goal'), task = list.querySelector('.al-row.ir-task'), act = list.querySelector('.al-row.ir-question');
    assert.match(text(head.querySelector('.ir-context')), /^1 action$/);
    assert.equal(text(head.querySelector('.ir-status')), 'Active'); assert.ok(head.querySelector('.ir-agent')); assert.ok(head.querySelector('.ir-team'));
    assert.equal(head.querySelector('.ir-prog'), null, 'no progress on a group head');
    assert.equal(task.dataset.depth, '1'); assert.equal(task.querySelector('.ir-team'), null, 'the task takes its goal\'s team');
    assert.equal(act.dataset.depth, '2'); assert.equal(act.querySelector('.ir-team'), null); assert.equal(act.querySelector('.ir-link'), null, 'under its task, the goal and task are not said again');
    const fold = head.querySelector('[data-ir-ctl="fold"]'), body = document.getElementById(fold.getAttribute('aria-controls'));
    click(fold); assert.equal(body.hidden, true); assert.equal(fold.getAttribute('aria-expanded'), 'false');
    const again = mount(Ledger.ledger([{ ...q, ...facts }], x, { now, groupFor: () => ({}) }));
    assert.equal(again.querySelector('.al-row.ir-goal [data-ir-ctl="fold"]').getAttribute('aria-expanded'), 'false', 'a shut goal stays shut on a redraw');
    const f2 = again.querySelector('.al-row.ir-goal [data-ir-ctl="fold"]'), b2 = document.getElementById(f2.getAttribute('aria-controls')), kid = b2.querySelector('.ir-row');
    click(f2); assert.equal(b2.hidden, false); assert.equal(b2.querySelector('.ir-row'), kid, 'the fold shows the same rows');
    // another team's action under the goal shows its own team
    const mixed = mount(Ledger.ledger([{ ...q, ...facts }, { ...q, id: 8, team: 'other', goal_id: 41 }], x, { now, groupFor: () => ({}), byTask: false }));
    assert.equal(mixed.querySelectorAll('.al-row.ir-goal').length, 2, 'a goal is its team\'s: the same number on another team is another goal');
}
console.log('ok activity_ledger');

// The approved colour meaning follows the action across Done and Activity (#24168).
for (const [action, tone] of [['approve', 'green'], ['changes', 'purple'], ['deny', 'red'], ['answer', 'green'], ['task_complete', 'neutral'], ['file_review', 'blue'], ['file_reply', 'green']]) {
    assert.equal(Ledger.toRow({ action, item_kind: 'file', title: 'plan.md' }, x).status.tone, tone, action);
}
