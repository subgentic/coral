// The shared Inbox row (goal #347, task #22404; static/inbox_row.js): its slots in their fixed order, what a slot left out keeps, nesting, the team's tip, the pills' tones and the task rings.
// jsdom, no browser: node inbox_row.test.mjs. The layout itself (the columns, the hover over R3 + R4, the phone strip) is checked in Chrome by needs_shared_row_browser and helpers/inbox_row_measure.js.
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
const { inboxRow, sideTeam, statusPill, taskRing, TASK_STATE } = await import(pathToFileURL(path.join(dir, 'inbox_row.js')).href);
const n = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const kids = e => [...e.children].map(c => c.className.split(' ')[0]);

// every slot given: the row's children and the right side's, in the mock's order
{
    const { row, main, side } = inboxRow({ kind: 'question', cls: 'my-row', depth: 2, sel: n('input'), icon: n('span', 'icon'), title: n('div', 'my-title', 'Keep guest checkout?'), context: [n('div', 'c1', 'Orchestrator')], body: [n('div', 'box', 'Analytics…')],
        prog: n('span', '', '3/5 tasks done'), star: n('button', 'star'), team: sideTeam('harbor-web'), agent: n('a', 'agent'), status: statusPill('New', 'new'), time: n('time', 'when', '14m ago'), hover: [n('button', 'b', 'Answer'), n('button', 'b', 'Dismiss')], more: n('details', 'more'), fold: n('button', 'fold') });
    assert.deepEqual(kids(row), ['ir-sel', 'ir-rail', 'icon', 'ir-main', 'ir-side'], 'L0, the rail, L1, the lines, the right side');
    assert.ok(row.classList.contains('ir-row') && row.classList.contains('ir-question') && row.classList.contains('my-row'), 'the row is .ir-row, .ir-<kind> and the list\'s own class');
    assert.equal(row.style.getPropertyValue('--ir-depth'), '2'); assert.equal(row.dataset.depth, '2');
    assert.ok(row.querySelector(':scope > .ir-kind'), 'the icon is L1 (.ir-kind)');
    assert.deepEqual([...main.children].map(c => c.className), ['my-title ir-title', 'c1 ir-context', 'box'], 'the title, its context lines, then the body, in the lines');
    assert.ok(main.classList.contains('ir-main') && main.classList.contains('nl-body'), 'the lines keep the ledger\'s class unless told otherwise');
    assert.deepEqual([...side.children].map(c => [...c.classList].find(x => x.startsWith('ir-'))), ['ir-prog', 'ir-star', 'ir-team', 'ir-agent', 'ir-status', 'ir-time', 'ir-hover', 'ir-more', 'ir-fold'], 'Prog, R0 star, R1 team, R2 agent, R3 status, R4 time, the hover, the ⋯, R5 fold');
    assert.deepEqual([...side.querySelector('.ir-hover').children].map(b => b.textContent), ['Answer', 'Dismiss']);
    assert.ok(side.querySelector('.ir-hover').classList.contains('nl-hover-actions'), 'the hover keeps the ledger\'s class unless told otherwise');
}
// slots left out: no room, except R3 (always there, so the columns line up row to row)
{
    const { row, side } = inboxRow({ title: n('div', 't', 'x'), time: n('time', '', 'now') });
    assert.ok(row.classList.contains('ir-item'), 'the kind is item by default');
    assert.equal(row.style.getPropertyValue('--ir-depth'), '0'); assert.equal(row.dataset.depth, undefined);
    assert.deepEqual([...side.children].map(c => c.className.split(' ')[0]), ['ir-status', 'ir-time'], 'an empty R3 and the time');
    assert.ok(row.querySelector(':scope > .ir-kind'), 'an empty L1 holds the column');
    assert.equal(inboxRow({ depth: 9 }).row.style.getPropertyValue('--ir-depth'), '4', 'nesting stops at 4 levels');
    assert.equal(inboxRow({ tag: 'div', mainCls: 'x', sideCls: 'y' }).row.tagName, 'DIV');
}
// R1: the team's words or link, its whole name the tip
{
    const t = sideTeam('a-team-with-a-very-long-name', 'mine'); assert.equal(t.title, 'a-team-with-a-very-long-name'); assert.ok(t.classList.contains('ir-team') && t.classList.contains('inbox-side-team') && t.classList.contains('mine'));
    const a = n('a', 'team-label-link', 'harbor-web'), u = sideTeam(a); assert.equal(u.firstChild, a); assert.equal(u.title, 'harbor-web');
    assert.ok(inboxRow({ team: n('span', '', 'raw') }).side.querySelector('.ir-team'), 'a plain node is put in R1');
}
// R3 pills and the task rings
{
    assert.equal(statusPill('Blocked', 'blocked').className, 'ir-pill ir-pill-blocked'); assert.equal(statusPill('x').className, 'ir-pill ir-pill-waiting'); assert.equal(statusPill('New', 'new', 'nl-new').className, 'ir-pill ir-pill-new nl-new');
    for (const [status, [words, tone]] of Object.entries(TASK_STATE)) {
        const r = taskRing(tone, words); assert.equal(r.getAttribute('role'), 'img'); assert.equal(r.getAttribute('aria-label'), words); assert.ok(r.classList.contains(`ir-ring-${tone}`), status);
        const svg = r.querySelector('svg'); assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg'); assert.ok(svg.children.length >= 1, `${status}: drawn`);
    }
    assert.deepEqual(TASK_STATE.review_pending, ['In review', 'inreview']); assert.deepEqual(TASK_STATE.completed, ['Done', 'done']);
    assert.equal(taskRing('nonsense', 'x').querySelector('svg').children.length, 1, 'an unknown tone is the dashed ring');
}
console.log('PASS inbox_row: slots in order, R3 always there, nesting 0-4, the team\'s tip, pills and rings');
