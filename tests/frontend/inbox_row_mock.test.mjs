// The shared Inbox row's mock details (task #22472, Gemini's MUSTs): a row's controls are named by m.name (else the title), the progress strip's N/M is bold with the fill in the goal's tone,
// the Done when strip has a bold label, and every sortable header has an arrow (muted when idle). jsdom, no browser: node inbox_row_mock.test.mjs.
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'CustomEvent', 'localStorage', 'sessionStorage', 'getComputedStyle', 'CSS', 'location', 'history']) if (dom.window[k] !== undefined) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
const R = await import(pathToFileURL(path.join(dir, 'inbox_row.js')).href);
const { rowOf, rowList, inboxRow, swapRows, modelOf, setFold, groupBody, goalBrief, rowHeader, fitActions, rowTime, taskState, parts } = R;

const stamp = new Date().toISOString();
// two rows that start alike: m.name tells their controls apart, the row's own title stays
{
    const mk = (title, name) => rowOf({ kind: 'item', file: 'doc', key: `f:${title}`, title, ...(name ? { name } : {}), open: { run() {} }, star: { on: false, run() {} }, select: { checked: false, onChange() {} }, actions: [{ label: 'Open', run() {} }], time: { at: stamp } }, { phone: false }).row;
    const a = mk('Checkout copy', 'Checkout copy v1'), b = mk('Checkout copy');
    assert.equal(a.querySelector('.ir-name').textContent, 'Checkout copy'); assert.equal(a.querySelector('.ir-star').getAttribute('aria-label'), 'Star Checkout copy v1');
    assert.equal(a.querySelector('.ir-hover .btn').getAttribute('aria-label'), 'Open: Checkout copy v1'); assert.equal(a.querySelector('[data-ir-ctl=select]').getAttribute('aria-label'), 'Select Checkout copy v1');
    assert.equal(b.querySelector('.ir-star').getAttribute('aria-label'), 'Star Checkout copy', 'no m.name: the title names the controls');
}
// progress: N/M in its own bold element, the words after it, the tone as a class (the bar is the strip's ::before)
{
    const p = parts.progress(3, 5, 'blue');
    assert.equal(p.textContent, '3/5 tasks done'); assert.equal(p.querySelector('b').textContent, '3/5'); assert.ok(p.classList.contains('ir-prog-blue')); assert.equal(p.style.getPropertyValue('--ir-p'), '60%');
    assert.ok(!parts.progress(1, 2).className.includes('ir-prog-'), 'no tone: the default fill');
}
// the Done when strip: a bold label, the words after it
{
    const b = goalBrief('the checks are green', 1);
    assert.equal(b.textContent, 'Done when: the checks are green'); assert.equal(b.querySelector('strong').textContent, 'Done when:'); assert.equal(b.style.getPropertyValue('--ir-depth'), '1');
}
// sortable headers: an idle one shows the muted two-way arrow, the sorted one its direction, a plain one no button
{
    const h = rowHeader({ columns: [{ key: 'a', label: 'Name', sort: true }, { key: 'b', label: 'Time', sort: true }, { key: 'c', label: 'Note' }], sort: { key: 'b', dir: 'desc' }, onSort() {} });
    const arrows = [...h.querySelectorAll('.ir-sort-arrow')].map(n => n.textContent);
    assert.deepEqual(arrows, ['↕', '↓']); assert.equal(h.querySelectorAll('.ir-sort').length, 2);
}
// a touch screen wider than a phone has no hover: its actions go to the ⋯ menu and the star is a mark, as on a phone
{
    const m = { kind: 'item', file: 'doc', key: 'f:1', title: 'Checkout copy', open: { run() {} }, star: { on: true, run() {} }, actions: [{ label: 'Open', run() {} }, { label: 'Copy', run() {} }], time: { at: stamp } };
    const had = globalThis.matchMedia; globalThis.matchMedia = q => ({ matches: /pointer: coarse/.test(q) });
    try { const { row } = rowOf(m, { phone: false }); assert.equal(row.querySelectorAll('.ir-hover .btn:not(.ir-more)').length, 0, 'no worded buttons: they are in the menu'); assert.ok(row.querySelector('.ir-more'), 'the ⋯ is there to reach them'); assert.ok(row.querySelector('.ir-star-mark'), 'the star is a mark'); }
    finally { globalThis.matchMedia = had; }
    const { row } = rowOf(m, { phone: false }); assert.equal(row.querySelectorAll('.ir-hover .btn:not(.ir-more)').length, 2, 'a mouse keeps its hover buttons');
}
// generic badges beside the title and a literal R4 label, both in the row's accessible name
{
    const { row } = rowOf({ kind: 'item', file: 'doc', key: 'b:1', title: 'feature/login', badges: [{ text: 'PR #418', tone: 'blue' }, { text: 'original folder' }], open: { run() {} }, time: { label: 'Hub linked' }, status: { text: 'Open', tone: 'green' } }, { phone: false });
    const bs = [...row.querySelectorAll('.ir-title .ir-badge')]; assert.deepEqual(bs.map(b => b.textContent), ['PR #418', 'original folder']); assert.ok(bs[0].classList.contains('ir-tone-blue') && bs[1].classList.contains('ir-tone-neutral'));
    assert.equal(row.querySelector('.ir-time').textContent, 'Hub linked'); assert.ok(!row.querySelector('time'), 'a literal label is not a <time>');
    assert.equal(row.getAttribute('aria-label'), 'Document: feature/login. PR #418. original folder. Open. Hub linked');
}
// the ⋯ menu lists a label once, at a phone and at a mouse (Dismiss is never twice)
{
    const m = { kind: 'question', key: 'q:1', title: 'Keep guest checkout?', open: { run() {} }, actions: [{ label: 'Answer', run() {} }, { label: 'Dismiss', run() {} }], more: [{ label: 'Dismiss', run() {} }, { label: 'Close', run() {} }] };
    for (const phone of [true, false]) { const labels = (await import(pathToFileURL(path.join(dir, 'inbox_row.js')).href)).menuItems(m, { phone }).map(i => i.label); assert.equal(new Set(labels).size, labels.length, `no label twice (phone ${phone}): ${labels}`); assert.ok(labels.includes('Dismiss') && labels.includes('Close')); }
}
// #22873: a row that already opens details can put chat first in its touch menu.
{
    const chat = { label: 'Open chat', ariaLabel: 'Open chat with Mira', run() {} };
    const m = { kind: 'agent', key: 'mira', title: 'Mira', open: { run() {} }, actions: [chat] };
    assert.deepEqual(R.menuItems(m, { phone: true }).map(a => a.label), ['Open', 'Open chat'], 'other rows retain their default Open item');
    m.open.menu = false;
    assert.deepEqual(R.menuItems(m, { phone: true }).map(a => a.label), ['Open chat'], 'agent chat is first without a duplicate detail action');
    assert.equal(rowOf(m, { phone: false }).row.querySelector('.ir-actions button').getAttribute('aria-label'), 'Open chat with Mira');
}
// an unread row says 'New' in the status slot (Unread to a screen reader) once, and a read row says neither
{
    const mk = u => rowOf({ kind: 'item', file: 'doc', key: 'u:1', title: 'plan.md', unread: u, open: { run() {} } }).row;
    const on = mk(true), off = mk(false);
    assert.equal(on.querySelector('.ir-status .chip')?.textContent, 'New');
    assert.match(on.getAttribute('aria-label'), /^Unread\. /, 'Unread comes first in the name');
    assert.ok(on.classList.contains('ir-unread') && !off.classList.contains('ir-unread'), 'an unread row carries the ir-unread hook (task #22510)');
    { const both = rowOf({ kind: 'item', file: 'doc', key: 'u:3', title: 'plan.md', unread: true, status: { text: 'To review', tone: 'blue' }, open: { run() {} } }).row; assert.deepEqual([...both.querySelectorAll('.ir-status > .chip')].map(c => c.textContent), ['New', 'To review'], 'an unread row with a status says New beside it'); assert.match(both.getAttribute('aria-label'), /^Unread\. Document: plan\.md\. To review/); }
    assert.equal(off.querySelector('.ir-status .chip'), null);
    assert.doesNotMatch(off.getAttribute('aria-label'), /Unread/);
    const both = rowOf({ kind: 'item', file: 'doc', key: 'u:2', title: 'plan.md', unread: true, status: { text: 'New', tone: 'amber' }, open: { run() {} } }).row;
    assert.equal(both.querySelectorAll('.ir-status .chip').length, 1);
    assert.doesNotMatch(both.getAttribute('aria-label'), /New/);
}
// a reply context's 'to <agent>' is the bold agent link, as a context line's own agent is
{
    const { row } = rowOf({ kind: 'item', file: 'doc', key: 'r:1', title: 'plan.md', context: [{ reply: { quote: 'ok?', to: { name: 'Orchestrator' } } }], open: { run() {} } });
    assert.equal(row.querySelector('.ir-reply strong')?.textContent, 'Orchestrator');
}
// the progress bar is drawn only on a real progress strip (not the phone's column strip), and a primary hover action has a rule
{
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(path.join(dir, 'css/inbox_row.css'), 'utf8');
    assert.ok(!/\.ir-prog::before/.test(css) && /\.ir-prog:not\(\.ir-cols\)::before/.test(css), 'the bar skips .ir-cols');
    assert.ok(/\.ir-actions \.btn\.btn-primary\s*\{/.test(css), '.btn-primary row actions are styled');
}

// Dismiss follows the row's Open even when its old menu had no Open entry (e.g. Saved files).
{
    const m = { kind: 'item', title: 'Draft', open: { run() {} }, more: [{ label: 'Delete', danger: true, run() {} }, { label: 'Dismiss', run() {} }] };
    for (const phone of [false, true]) assert.deepEqual(R.menuItems(m, { phone }).map(a => a.label), ['Open', 'Dismiss', 'Delete']);
}
console.log('PASS inbox row mock details: m.name for the controls, bold N/M and a toned bar, the Done when label, sort arrows');
