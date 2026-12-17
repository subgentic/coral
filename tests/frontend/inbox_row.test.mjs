// The shared Inbox row's DOM contract (goal #347, task #22404; static/inbox_row.js, spec v5 sections 3 to 6, 10 and 12.1): rowOf for each kind (classes, slot order, empty vs left-out slots, the row's
// name), the hover width budget, rowTime and taskState, text stays text, the list's delegated listeners (a menu action runs that model's callback; no listener on a row), swapRows' focus rule, the
// table roles and rowHeader's aria-sort, and at most 30 elements a plain row. jsdom, no browser: node inbox_row.test.mjs. The layout is checked in Chrome through helpers/inbox_row_measure.js.
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'CustomEvent', 'localStorage', 'sessionStorage', 'getComputedStyle', 'CSS', 'location', 'history']) if (dom.window[k] !== undefined) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
const R = await import(pathToFileURL(path.join(dir, 'inbox_row.js')).href);
const { rowOf, rowList, inboxRow, swapRows, modelOf, setFold, groupBody, rowHeader, fitActions, rowTime, taskState, parts } = R;
const NOW = Date.parse('2026-11-29T12:00:00Z'), at = ms => new Date(Date.now() - ms).toISOString(), atN = ms => new Date(NOW - ms).toISOString(); // row times from the real clock; rowTime's cases from NOW
const sideKids = side => [...side.children].map(c => [...c.classList].find(x => x.startsWith('ir-')));
const click = n => n.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
const key = (n, k) => n.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

// a goal head: every slot, in the spec's order; its name says kind, id, title, status, team, agent, time and Expanded
{
    const ran = [];
    const m = { kind: 'goal', key: 'g:104', id: 104, title: 'Checkout flow refresh', open: { run: () => ran.push('open') }, select: { checked: false, label: 'Select Checkout flow refresh', onChange: on => ran.push(`sel:${on}`) },
        context: [{ strong: '1 question · 2 to review' }], progress: { done: 3, total: 5 }, star: { on: false, run: () => ran.push('star') }, team: { text: 'harbor-web', run: () => ran.push('team') }, agent: { name: 'Orchestrator', run: () => ran.push('agent') },
        status: { text: 'Active', tone: 'blue' }, time: { at: at(14 * 60e3) }, actions: [{ label: 'Open goal', run: () => ran.push('act0') }], more: [{ label: 'Close goal', run: () => ran.push('close') }],
        fold: { open: true, controls: 'ir-g-104', onToggle: o => ran.push(`fold:${o}`) }, cls: 'nl-group-head', data: { 'needs-key': 'g104' } };
    const { row, main, side } = rowOf(m, { phone: false });
    assert.deepEqual([...row.children].map(c => c.className.split(' ')[0]), ['ir-sel', 'ir-rail', 'ir-ring', 'ir-main', 'ir-side'].map((c, i) => i === 2 ? row.children[2].className.split(' ')[0] : c));
    assert.ok(row.children[2].classList.contains('ir-kind') && row.children[2].classList.contains('ir-kind-goal'), 'L1 is the goal icon');
    assert.equal(row.children[2].getAttribute('role'), 'img'); assert.equal(row.children[2].getAttribute('aria-label'), 'Goal');
    assert.deepEqual(sideKids(side), ['ir-prog', 'ir-star', 'ir-team', 'ir-agent', 'ir-status', 'ir-time', 'ir-actions', 'ir-fold'], 'Prog, R0, R1, R2, R3, R4, the hover zone, R5');
    assert.deepEqual([...main.children].map(c => c.className), ['ir-title', 'ir-context']);
    assert.equal(main.querySelector('.ir-id').textContent, '#104'); assert.equal(main.querySelector('.ir-context').textContent, '1 question · 2 to review');
    assert.ok(row.classList.contains('ir-row') && row.classList.contains('ir-goal') && row.classList.contains('nl-group-head'), 'the view keeps its own class');
    assert.equal(row.dataset.needsKey, 'g104', 'and its own data-* hooks'); assert.equal(row.dataset.rowKey, 'g:104'); assert.equal(row.dataset.depth, '0'); assert.equal(row.tabIndex, 0); assert.equal(row.getAttribute('role'), 'listitem');
    assert.equal(row.getAttribute('aria-label'), 'Goal 104: Checkout flow refresh. Active. harbor-web. Orchestrator. 14 minutes ago. Expanded');
    const st = side.querySelector('.ir-status'), chip = st.firstChild; assert.ok(st.classList.contains('ir-passive') && chip.classList.contains('chip') && chip.classList.contains('ir-tone-blue') && chip.textContent === 'Active', 'R3: a chip, toned');
    assert.equal(side.querySelector('.ir-time').tagName, 'TIME'); assert.equal(side.querySelector('.ir-time').textContent, rowTime(m.time.at)); assert.ok(side.querySelector('.ir-time').classList.contains('ir-passive'));
    const fold = side.querySelector('.ir-fold'); assert.equal(fold.getAttribute('aria-expanded'), 'true'); assert.equal(fold.getAttribute('aria-controls'), 'ir-g-104'); assert.equal(fold.getAttribute('aria-label'), 'Collapse goal 104: Checkout flow refresh');
    assert.equal(side.querySelector('.ir-star').getAttribute('aria-pressed'), 'false'); assert.equal(side.querySelector('.ir-prog').textContent, '3/5 tasks done');
    assert.deepEqual([...side.querySelectorAll('.ir-hover .btn:not(.ir-more)')].map(b => [b.textContent, b.getAttribute('aria-label'), b.dataset.irCtl]), [['Open goal', 'Open goal: Checkout flow refresh', 'act:0']]);
    assert.ok(side.querySelector('.ir-hover > .ir-more[data-ir-ctl=menu]'), 'the ⋯, last in the zone');
    for (const b of row.querySelectorAll('button')) assert.ok(b.getAttribute('aria-label') || b.textContent.trim(), 'every button has a name');

    // the list's delegated listeners: each control runs its model's function; a click on the row outside a control opens it
    const list = rowList({ label: 'Needs you, 3 items', select: true, star: true, fold: true }), group = groupBody('ir-g-104', true, 'Checkout flow refresh');
    assert.equal(list.getAttribute('role'), 'list'); assert.ok(list.classList.contains('ir-has-select') && list.classList.contains('ir-has-star') && list.classList.contains('ir-has-fold'));
    const child = rowOf({ kind: 'question', key: 'q:1', depth: 1, title: 'Keep guest checkout?', open: { run: () => ran.push('q-open') }, actions: [{ label: 'Answer', run: () => ran.push('answer') }, { label: 'Dismiss', run: () => ran.push('dismiss') }], status: { text: 'New', tone: 'blue' }, time: { at: at(60e3) } }, { phone: false }).row;
    group.append(child); list.append(row, group); document.body.append(list);
    click(side.querySelector('[data-ir-ctl=star]')); click(side.querySelector('[data-ir-ctl=team]')); click(side.querySelector('[data-ir-ctl=agent]')); click(side.querySelector('[data-ir-ctl="act:0"]')); click(main.querySelector('.ir-context')); click(main.querySelector('.ir-context'));
    R.menuItems(modelOf(child), { phone: false }).find(a => a.label === 'Dismiss').run();
    const box = row.querySelector('[data-ir-ctl=select]'); box.checked = true; box.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.deepEqual(ran, ['star', 'team', 'agent', 'act0', 'fold:false', 'fold:true', 'dismiss', 'sel:true'], 'More runs that row\'s Dismiss; a plain click on a goal head folds then unfolds it (task #22509); the checkbox reports');
    ran.length = 0; click(fold); assert.equal(group.hidden, true); assert.equal(fold.getAttribute('aria-expanded'), 'false'); assert.match(row.getAttribute('aria-label'), /Collapsed$/); assert.deepEqual(ran, ['fold:false']);
    assert.equal(fold.getAttribute('aria-label'), 'Expand goal 104: Checkout flow refresh'); setFold(row, true); assert.equal(group.hidden, false); assert.equal(modelOf(row).fold.open, true);
    // keys: Enter opens, Space folds, Down moves to the next visible row with the same control
    ran.length = 0; row.focus(); key(row, 'Enter'); key(row, ' '); assert.deepEqual(ran, ['open', 'fold:false']); key(row, 'ArrowRight'); assert.equal(group.hidden, false);
    key(row, 'ArrowDown'); assert.equal(document.activeElement, child, 'Down: the next row');
    child.querySelector('[data-ir-ctl="act:0"]').focus(); key(document.activeElement, 'ArrowUp'); assert.equal(document.activeElement, row, 'Up from a control the row above lacks: that row');
    assert.equal(modelOf(child).title, 'Keep guest checkout?');
    list.remove();
}

// no listener is added while rows are built: rowOf and inboxRow only make nodes
{
    let added = 0; const orig = window.EventTarget.prototype.addEventListener; window.EventTarget.prototype.addEventListener = function (...a) { added++; return orig.apply(this, a); };
    try { for (const kind of ['goal', 'task', 'item', 'question', 'permission']) rowOf({ kind, key: kind, title: kind, open: { run() {} }, status: { text: 'New', tone: 'blue' }, time: { at: at(0) }, actions: [{ label: 'Go', run() {} }], more: [{ label: 'x', run() {} }], star: { on: true, run() {} }, agent: { name: 'Dev' }, team: { text: 't' } }, { phone: false }); }
    finally { window.EventTarget.prototype.addEventListener = orig; }
    assert.equal(added, 0, 'rowOf adds no listener');
}

// the other kinds: their icons and names; an empty R3/R4 still has its element, an inherited team takes no room, a left-out slot has no node
{
    const task = rowOf({ kind: 'task', key: 't:7', id: 7, title: 'Address form', state: 'review_pending', depth: 1, inheritTeam: true, team: { text: 'harbor-web' }, agent: { name: 'Frontend Dev' }, status: { text: 'In review', tone: 'purple' }, time: { at: at(3 * 3600e3) }, actions: [{ label: 'Open task', run() {} }, { label: 'Copy', run() {} }] }, { phone: false });
    assert.ok(task.row.querySelector('.ir-kind.ir-ring-inreview svg'), 'a task in review: its ring'); assert.equal(task.row.querySelector('.ir-kind').getAttribute('aria-label'), 'Task in review');
    assert.equal(task.side.querySelector('.ir-team'), null, 'an inherited team: no R1'); assert.equal(task.row.style.getPropertyValue('--ir-depth'), '1');
    assert.equal(task.row.getAttribute('aria-label'), 'Task 7: Address form. In review. Frontend Dev. 3 hours ago');
    const unknown = rowOf({ kind: 'task', key: 't:8', title: 'x' }, { phone: false }); assert.ok(unknown.row.querySelector('.ir-kind.ir-ring-none') && !unknown.row.querySelector('.ir-kind svg'), 'not known yet: an empty ring box');
    assert.deepEqual(sideKids(unknown.side), ['ir-star', 'ir-status', 'ir-time', 'ir-fold'], 'left out: no node; R3, R4 and the fixed columns: an empty element');
    assert.equal(unknown.side.querySelector('.ir-status').childElementCount, 0);
    const item = rowOf({ kind: 'item', file: 'html', key: 'a:1', title: 'Checkout mock', version: 'version 3', context: [{ quote: 'Is the address step right?' }, '', { goal: { id: 104, title: 'Checkout', href: '/goals/104' } }, { task: { id: 7, title: 'Address form', run() {} } }], status: { text: 'To review', tone: 'blue' } }, { phone: false });
    assert.equal(item.row.querySelector('.ir-kind').getAttribute('aria-label'), 'Web page'); assert.equal(item.main.querySelector('.ir-ver').textContent, 'version 3');
    assert.equal(item.main.querySelector('.ir-title .ir-refs').textContent, '#104 · task #7', 'references share the title line, joined without a dangling dot'); assert.equal(item.main.querySelector('.ir-quote-line').textContent, '“Is the address step right?”', 'the quote is its own line above the context (task #22609)');
    { const f = item.main.querySelector('a.ir-link > svg.ir-flag:first-child'); assert.ok(f && f.getAttribute('aria-hidden') === 'true' && f.getAttribute('width') === '12', 'a goal link starts with the flag svg (mock v4), not a ⚑ character'); assert.ok(!item.main.textContent.includes('⚑')); }
    assert.equal(item.main.querySelector('a.ir-link').getAttribute('href'), '/goals/104'); assert.ok(item.main.querySelector('a.ir-link').hasAttribute('data-route'));
    const q = rowOf({ kind: 'question', key: 'q:2', title: 'Keep it?', body: { text: ['Analytics show 40% leave.', 'Keep guest checkout?'] }, choices: { show: 'hover', actions: [{ label: 'Yes', primary: true, run() {} }, { label: 'No', run() {} }] } }, { phone: false });
    assert.deepEqual([...q.main.querySelectorAll('.ir-body p')].map(p => p.textContent), ['Analytics show 40% leave.', 'Keep guest checkout?']);
    const ch = q.main.querySelector('.ir-choices'); assert.ok(ch.classList.contains('ir-choices-hover')); assert.deepEqual([...ch.children].map(b => [b.textContent, b.dataset.irCtl]), [['Yes', 'choice:0'], ['No', 'choice:1']]); assert.ok(ch.firstChild.classList.contains('btn-primary'));
    const perm = rowOf({ kind: 'permission', key: 'p:1', title: 'Dev asked for permission', context: ['rm -rf build/'], status: { text: 'New', tone: 'amber' } }, { phone: false });
    assert.equal(perm.row.querySelector('.ir-kind-permission').getAttribute('aria-label'), 'Permission');
    const owned = document.createElement('div'); owned.className = 'answer-box'; const o = rowOf({ kind: 'question', key: 'q:3', title: 'x', body: owned }, { phone: false }).main.querySelector('[data-ir-own]');
    assert.equal(o.firstChild, owned, 'an owner\'s node is passed through, in a wrapper the list ignores');
    // text stays text, hidden characters written out
    const evil = rowOf({ kind: 'item', key: 'e', title: '<img src=x onerror=alert(1)>\u202egnp.exe', context: ['<b>bold</b>'] }, { phone: false });
    assert.equal(evil.row.querySelector('img, b'), null, 'markup in a title or context stays text'); assert.match(evil.main.querySelector('.ir-name').textContent, /^<img src=x onerror=alert\(1\)><U\+202E>gnp\.exe$/);
    // at most 30 elements a row with no body or choices
    const full = rowOf({ kind: 'goal', key: 'f', id: 1, title: 'x', open: { run() {} }, select: { checked: false, onChange() {} }, context: [{ strong: 'y' }], progress: { done: 1, total: 2 }, star: { on: true, run() {} }, team: { text: 't', run() {} }, agent: { name: 'A' }, status: { text: 'Active', tone: 'blue' }, time: { at: at(0) }, actions: [{ label: 'Open goal', run() {} }], more: [{ label: 'm', run() {} }], fold: { open: true, controls: 'g', onToggle() {} } }, { phone: false });
    const count = full.row.querySelectorAll('*').length + 1; if (process.env.IR_LIST) console.log([...full.row.querySelectorAll('*')].map(e => e.tagName.toLowerCase() + '.' + (e.getAttribute('class') || '').split(' ')[0]).join(' ')); assert.ok(count <= 30, `a full row is ${count} elements (30 at most)`);
    // the low level keeps an owner's nodes and the fixed slots
    const low = inboxRow({ kind: 'question', title: document.createElement('div'), time: document.createElement('time'), hover: [document.createElement('button')] });
    assert.deepEqual(sideKids(low.side), ['ir-star', 'ir-status', 'ir-time', 'ir-actions', 'ir-fold']); assert.ok(low.side.querySelector('.ir-actions.ir-hover > button'));
}

// the hover zone's width budget (spec 6 rule 5)
{
    const A = label => ({ label, run() {} });
    let f = fitActions([A('Answer'), A('Dismiss')], [A('Copy link')]); assert.deepEqual(f.drawn.map(a => a.label), ['Answer'], 'Dismiss always lives in More');
    f = fitActions([A('Terminal'), A('Dismiss')], [A('x')]); assert.deepEqual([f.drawn.length, f.moved.length], [1, 1], 'Terminal stays on hover; Dismiss moves to More');
    f = fitActions([A('View thread'), A('Dismiss')], [A('x')]); assert.deepEqual([f.drawn.map(a => a.label), f.moved.map(a => a.label)], [['View thread'], ['Dismiss']], '18 characters with a ⋯: one worded action, the other in the menu');
    f = fitActions([A('Open goal')], []); assert.deepEqual([f.drawn.length, f.moved.length], [1, 0], 'one action, no ⋯');
    f = fitActions([A('Save for later'), A('Mark unread'), A('Dismiss')], []); assert.deepEqual(f.drawn.map(a => a.label), ['Save for later'], 'a move needs the ⋯, which takes its 32 px');
    f = fitActions([{ label: 'Save for later', icon: 'bookmark', run() {} }, A('Mark unread')], [A('x')]); assert.deepEqual(f.drawn.length, 2, 'an icon action is 32 px');
    f = fitActions([A('A very long action label that cannot fit')], [A('x')]); assert.deepEqual(f.drawn.length, 1, 'the first action is always drawn (clipped by CSS)');
    // the menu holds the moved actions, then the row's more; the table zone is 185
    const m = { kind: 'item', key: 'k', title: 't', actions: [A('View thread'), A('Dismiss')], more: [A('Copy link')] }, { row } = rowOf(m, { phone: false });
    assert.deepEqual([...row.querySelectorAll('.ir-hover .btn:not(.ir-more)')].map(b => b.textContent), ['View thread']);
}

// a phone: no hover zone; the ⋯ holds Open, every action, every more item and Star; the star is a mark
{
    const m = { kind: 'item', key: 'ph', title: 't', open: { run() {} }, star: { on: true, run() {} }, actions: [{ label: 'Answer', run() {} }], more: [{ label: 'Copy link', run() {} }] }, { row } = rowOf(m, { phone: true });
    assert.equal(row.querySelectorAll('.ir-hover .btn:not(.ir-more)').length, 0); assert.ok(row.querySelector('.ir-more[data-ir-ctl=menu]')); assert.ok(row.querySelector('.ir-star-mark[role=img]') && !row.querySelector('button.ir-star'));
    let built = null; const list = rowList({ label: 'x' }); list.append(row); document.body.append(list);
    const fake = (id, items) => { built = items.map(i => i.label); const w = document.createElement('span'), menu = document.createElement('div'); menu.setAttribute('role', 'menu'); w.append(menu); return w; };
    modelOf(row); list.remove();
    const r2 = rowOf(m, { phone: true, moreMenu: fake }).row; list.replaceChildren(r2); document.body.append(list); click(r2.querySelector('[data-ir-ctl=menu]'));
    assert.deepEqual(built, ['Open', 'Answer', 'Copy link', 'Unstar']); assert.ok(r2.querySelector('[data-ir-ctl=menu]').getAttribute('aria-controls'));
    // Select mode: a tap anywhere on a row toggles it
    const picks = []; const s = rowOf({ kind: 'item', key: 's', title: 's', open: { run: () => picks.push('open') }, select: { checked: false, onChange: on => picks.push(on) } }, { phone: true }).row;
    list.replaceChildren(s); list.classList.add('ir-selecting'); click(s.querySelector('.ir-context') || s.querySelector('.ir-title')); assert.deepEqual(picks, [true]); list.remove();
}

// swapRows: focus stays on the same key and control, else the row now at the old index, else the list; header rows stay
{
    const mk = (k, t) => rowOf({ kind: 'item', key: k, title: t, open: { run() {} }, actions: [{ label: 'Go', run() {} }] }, { phone: false }).row;
    const list = rowList({ label: 'l' }); list.append(mk('a', 'A'), mk('b', 'B'), mk('c', 'C')); document.body.append(list);
    list.querySelector('[data-row-key=b] [data-ir-ctl="act:0"]').focus();
    swapRows(list, [mk('c', 'C2'), mk('b', 'B2'), mk('a', 'A2')]);
    assert.equal(document.activeElement.dataset.irCtl, 'act:0'); assert.equal(document.activeElement.closest('.ir-row').dataset.rowKey, 'b', 'the same key and control');
    list.querySelector('[data-row-key=a]').focus(); swapRows(list, [mk('c', 'C3'), mk('x', 'X'), mk('b', 'B3')]);
    assert.equal(document.activeElement.dataset.rowKey, 'b', 'its key gone: the row now at its old index (2)');
    document.activeElement.blur(); swapRows(list, [mk('z', 'Z')]); assert.notEqual(document.activeElement?.closest?.('.ir-list'), list, 'focus outside the list: nothing is focused in it');
    list.querySelector('.ir-row').focus(); swapRows(list, []); assert.equal(document.activeElement, list, 'no row left: the list');
    list.append(mk('anchored', 'Anchor')); list.querySelector('[data-ir-ctl="act:0"]').focus();
    Object.defineProperties(list, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } }); list.style.overflowY = 'auto';
    let measured = 0; const point = document.elementFromPoint; document.elementFromPoint = () => { measured++; return list.firstElementChild; };
    try {
        swapRows(list, [mk('anchored', 'Updated anchor')], { keepPlace: false });
        assert.equal(measured, 0, 'an outer anchor avoids the inner hit-test/layout measurement');
        assert.equal(document.activeElement.dataset.irCtl, 'act:0');
        assert.equal(document.activeElement.closest('.ir-row').dataset.rowKey, 'anchored', 'focus survives when the outer list owns the anchor');
    } finally { document.elementFromPoint = point; }
    list.remove();
}

// the table variant (spec 12.1): roles, one-line cells in order, rowHeader's aria-sort and its sort and select-all through the list's listeners
{
    const sorts = [], alls = [];
    const list = rowList({ label: 'Artifacts', select: true, star: true, table: true });
    assert.equal(list.getAttribute('role'), 'table'); assert.ok(list.classList.contains('ir-table'));
    const head = rowHeader({ columns: [{ key: 'name', label: 'Name', sort: true }, { key: 'goal', label: 'Goal' }, { key: 'size', label: 'Size', sort: true, firstDir: 'desc', align: 'end' }, { key: 'star', label: 'Star', hideLabel: true }, { key: 'team', label: 'Team' }, { key: 'agent', label: 'Uploaded by', sort: true }, { key: 'status', label: 'Status' }, { key: 'time', label: 'Updated', sort: true }],
        sort: { key: 'time', dir: 'desc' }, onSort: (k, d) => sorts.push(`${k}:${d}`), select: { checked: false, label: 'Select all', onChange: on => alls.push(on) } });
    assert.equal(head.getAttribute('role'), 'row'); assert.deepEqual([...head.children].map(c => [c.dataset.col, c.getAttribute('role'), c.getAttribute('aria-sort')]),
        [['sel', 'columnheader', null], ['name', 'columnheader', 'none'], ['goal', 'columnheader', null], ['size', 'columnheader', 'none'], ['star', 'columnheader', null], ['team', 'columnheader', null], ['agent', 'columnheader', 'none'], ['status', 'columnheader', null], ['time', 'columnheader', 'descending']]);
    assert.equal(head.querySelector('[data-col=goal] button'), null, 'a header with no server sort is plain text'); assert.ok(head.querySelector('[data-col=goal] .ir-head-text') && head.querySelector('[data-col=name] button .ir-head-text'), 'plain and sortable share .ir-head-text');
    const { row } = rowOf({ kind: 'item', file: 'image', key: 'f:1', title: 'hero.png', version: 'v3', select: { checked: false, onChange() {} }, star: { on: false, run() {} }, cols: [{ key: 'goal', text: '—' }, { key: 'size', text: '2 MB', align: 'end' }], team: { text: 'harbor-web' }, agent: { name: 'Designer' }, status: { text: 'New', tone: 'blue' }, time: { at: at(0) }, actions: [{ label: 'Copy', run() {} }, { label: 'Download', run() {} }], more: [{ label: 'x', run() {} }] }, { phone: false, table: true });
    list.append(head, row); document.body.append(list);
    assert.equal(row.getAttribute('role'), 'row'); assert.equal(row.querySelector('.ir-main').getAttribute('role'), 'none'); assert.equal(row.querySelector('.ir-side').getAttribute('role'), 'none');
    assert.deepEqual([...row.querySelectorAll('[data-col]')].map(c => [c.dataset.col, c.getAttribute('role')]), [['sel', 'cell'], ['name', 'rowheader'], ['goal', 'cell'], ['size', 'cell'], ['star', 'cell'], ['team', 'cell'], ['agent', 'cell'], ['status', 'cell'], ['time', 'cell'], ['fold', 'cell']], 'the cells in the header\'s order (an empty R5 too: a list without fold hides it, out of the tree)');
    const star = row.querySelector('.ir-star'); assert.equal(star.tagName, 'BUTTON'); assert.equal(star.getAttribute('role'), null, 'the star keeps its native button role (task #22460)'); assert.ok(star.parentElement.matches('span.ir-cell[role=cell][data-col=star]'), 'a wrapper is the star\'s cell');
    for (const c of row.querySelectorAll('[role=cell]')) assert.ok(!c.matches('button, a, input, select'), `no control is itself a cell: ${c.dataset.col}`);
    assert.ok(row.querySelector('[data-col=name] > .ir-kind + .ir-title'), 'the name cell: L1 icon, then the name'); assert.equal(row.querySelector('.ir-context'), null, 'one line: no L3');
    assert.equal(row.querySelector('.ir-actions').getAttribute('aria-label'), 'Actions'); assert.equal(row.querySelector('.ir-agent-name').textContent, 'Designer', 'the uploader with its name');
    click(head.querySelector('[data-ir-ctl="sort:time"]')); click(head.querySelector('[data-ir-ctl="sort:size"]')); click(head.querySelector('[data-ir-ctl="sort:name"]'));
    const all = head.querySelector('[data-ir-ctl=selectall]'); all.checked = true; all.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.deepEqual(sorts, ['time:asc', 'size:desc', 'name:asc'], 'the sorted column flips; another starts at its first direction'); assert.deepEqual(alls, [true]);
    swapRows(list, []); assert.equal(list.firstChild, head, 'swapRows keeps the header');
    list.remove();
}

// any other kind (task #22432: Branches, Linked teams, Knowledge): kindLabel, icon, cols after Prog, the view's own agent stack; the list leaves those nodes to their owner
{
    const ran = [], stack = document.createElement('span'), expand = document.createElement('button'); stack.className = 'my-stack'; expand.textContent = '3 commits'; expand.addEventListener('click', () => ran.push('expand'));
    const glyph = document.createElement('span'); glyph.className = 'my-glyph';
    const b = rowOf({ kind: 'branch', kindLabel: 'Branch', icon: glyph, key: 'b:1', title: 'fd4-22404-lib', open: { run: () => ran.push('open') }, agent: { node: stack }, cols: [{ key: 'delta', text: '+12 −3' }, { key: 'commits', node: expand }], time: { at: at(5) } }, { phone: false });
    assert.ok(b.row.classList.contains('ir-branch') && b.row.querySelector('.ir-kind > .my-glyph'), 'icon: the view\'s Node is L1');
    assert.match(b.row.getAttribute('aria-label'), /^Branch: fd4-22404-lib\./, 'kindLabel names the row');
    const cols = b.side.querySelector(':scope > .ir-prog.ir-cols'); assert.ok(cols, 'cols outside a table sit in the Prog track');
    assert.deepEqual([...cols.children].map(c => c.dataset.col), ['delta', 'commits']); assert.equal(cols.firstChild.textContent, '+12 −3'); assert.equal(cols.lastChild.dataset.irOwn, '', 'a Node cell is its owner\'s');
    assert.ok(b.side.querySelector(':scope > .ir-agent[data-ir-own] > .my-stack'), 'agent.node: the view\'s own R2');
    assert.ok(b.side.querySelector('.ir-cols + .ir-star + .ir-agent'), 'cols before R0, the slots in order');
    const list = rowList({ label: 'Branches' }); swapRows(list, [b.row]); document.body.append(list);
    click(expand); click(stack); assert.deepEqual(ran, ['expand'], 'clicks in owner nodes do not open the row'); click(b.row.querySelector('.ir-name')); assert.deepEqual(ran, ['expand', 'open']); list.remove();
    const k = rowOf({ kind: 'item', file: 'book', key: 'k:1', title: 'Release checklist', progress: { done: 1, total: 2 }, cols: [{ key: 'size', text: '4 KB' }], agent: { name: 'Docs' } }, { phone: false });
    assert.equal(k.row.querySelector('.ir-kind').getAttribute('aria-label'), 'Knowledge'); assert.ok(k.row.querySelector('.ir-kind svg path'), 'the book glyph');
    assert.ok(k.side.querySelector('.ir-cols > .ir-prog + .ir-col'), 'progress first, then the cells');
    const s = rowOf({ kind: 'link', kindLabel: 'Linked team', icon: 'message', key: 'l:1', title: 'windows-link' }, { phone: false }); assert.ok(s.row.querySelector('.ir-kind svg path'), 'icon: an ICON name');
    assert.ok(!s.side.querySelector('.ir-cols') && !s.side.querySelector('.ir-agent'), 'no cols, no agent: nothing drawn');
}

// the amendment for task #22406: a versioned name, a table goal head over its group, an inline node segment, an inline body label
{
    const v = rowOf({ kind: 'item', key: 'v:1', title: 'beta-notes.txt', version: 'v3', open: { run() {} } }, { phone: false });
    assert.equal(v.row.querySelector('.ir-title').textContent, 'beta-notes.txt v3', 'the version is a separate word of the title');
    assert.match(v.row.getAttribute('aria-label'), /^Document: beta-notes\.txt v3(\.|$)/, 'and of the name');
    const g = rowOf({ kind: 'goal', key: 'g:9', id: 9, title: 'Docs', select: { checked: false, onChange() {} }, team: { text: 'harbor-web' }, fold: { open: true, controls: 'ir-g-9', onToggle() {} } }, { phone: false, table: true, span: 3 });
    const nc = g.row.querySelector('[data-col=name]'); assert.equal(g.row.getAttribute('role'), 'row'); assert.equal(nc.getAttribute('role'), 'rowheader');
    assert.equal(nc.getAttribute('aria-colspan'), '4'); assert.ok(nc.classList.contains('ir-span') && !nc.style.gridColumn, 'the title cell runs to the right side by a class, no inline span');
    assert.deepEqual([...g.row.querySelectorAll('[data-col]')].map(c => c.dataset.col), ['sel', 'name', 'star', 'team', 'agent', 'status', 'time', 'fold']);
    assert.equal(groupBody('ir-g-9', true, 'Docs', { table: true }).getAttribute('role'), 'rowgroup'); assert.equal(groupBody('ir-g-8', true).getAttribute('role'), 'group');
    const plain = rowOf({ kind: 'goal', key: 'g:8', title: 'x' }, { phone: false, table: true }); assert.equal(plain.row.querySelector('[data-col=name]').getAttribute('aria-colspan'), null, 'no span: one cell');
    const seg = document.createElement('a'); seg.textContent = 'task #4';
    const n = rowOf({ kind: 'question', key: 'q:9', title: 'Why?', context: ['Ann', { node: seg }] }, { phone: false }), w = seg.parentElement;
    assert.equal(w.tagName, 'SPAN', 'a node segment stays in the line'); assert.equal(w.dataset.irOwn, ''); assert.equal(n.row.querySelector('.ir-context').textContent, 'Ann · task #4');
    const lb = rowOf({ kind: 'item', key: 'n:1', title: 'x', body: { label: 'Your note:', text: ['Ship it.', 'Then tag.'] } }, { phone: false }).main.querySelector('.ir-body');
    assert.deepEqual([...lb.children].map(c => c.tagName), ['P', 'P'], 'the body label runs inline (mock v4)'); assert.equal(lb.firstChild.textContent, 'Your note: Ship it.'); assert.equal(lb.querySelector('p > span.ir-body-label').textContent, 'Your note:');
    assert.equal(rowOf({ kind: 'item', key: 'n:2', title: 'x', body: { label: 'Note:' } }, { phone: false }).main.querySelector('.ir-body').textContent, 'Note: ', 'a label alone');
}

// rowTime, taskState
{
    assert.equal(rowTime(atN(10e3), 'ago', NOW), 'now'); assert.equal(rowTime(atN(14 * 60e3), 'ago', NOW), '14m ago'); assert.equal(rowTime(atN(3 * 3600e3), 'ago', NOW), '3h ago'); assert.equal(rowTime(atN(2 * 86400e3), 'ago', NOW), '2d ago');
    assert.equal(rowTime('2026-11-20T12:00:00Z', 'ago', NOW), 'Nov 20'); assert.equal(rowTime('2025-11-20T12:00:00Z', 'ago', NOW), 'Nov 20, 2025'); assert.equal(rowTime('', 'ago', NOW), '');
    assert.match(rowTime(atN(0), 'clock', NOW), /\d{1,2}:\d{2}/);
    const t = parts.timeNode('2026-11-29T11:46:00Z'); assert.equal(t.dateTime, '2026-11-29T11:46:00Z'); assert.ok(t.title);
    assert.deepEqual(taskState('in_progress'), { text: 'In progress', tone: 'blue', ring: 'active' }); assert.deepEqual(taskState('review_pending'), { text: 'In review', tone: 'purple', ring: 'inreview' });
    assert.deepEqual(taskState('completed'), { text: 'Done', tone: 'green', ring: 'done' }); assert.deepEqual(taskState('pending'), { text: 'Queued', tone: 'slate', ring: 'waiting' }); assert.equal(taskState('skipped').tone, 'neutral'); // task #25222: Done green, Queued blue-grey, Cancelled grey assert.equal(taskState('nonsense'), null); assert.ok(parts.taskRing('completed').classList.contains('ir-tone-green'), 'Done chip is neutral but its task state ring remains green');
    for (const s of ['in_progress', 'review_pending', 'blocked', 'parked', 'completed', 'pending', 'skipped', 'draft']) { const r = parts.taskRing(s); assert.equal(r.querySelector('svg').namespaceURI, 'http://www.w3.org/2000/svg', s); assert.equal(r.getAttribute('role'), 'img'); }
}
{ // linkOr: an href only for an in-app route or https (Security's MUST, task #22459); every other scheme draws plain text, no link, no button
    const { safeHref } = R;
    for (const ok of ['/goals/104', '#team/a', 'https://example.com/x', 'HTTPS://example.com']) assert.ok(safeHref(ok), ok);
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'data:text/html,<b>x</b>', 'http://example.com', '//evil.example/x', '/\\evil.example/x', 'vbscript:x', 'file:///etc/passwd', 'mailto:a@b.c', '', undefined, null, 7]) assert.ok(!safeHref(bad), String(bad));
    // a tab, CR or LF anywhere: the browser strips them from a URL, so '/\t/evil' and 'java\nscript:' would get past the prefix checks
    assert.ok(!safeHref('/\t/evil.example/x'), 'a tab'); assert.ok(!safeHref('/\r/evil.example/x'), 'a CR'); assert.ok(!safeHref('/\n/evil.example/x'), 'an LF'); assert.ok(!safeHref('https://exa\nmple.com'), 'an LF in an https link'); assert.ok(!safeHref('#team\ta'), 'a tab in a hash route');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://example.com', '//evil.example/x', '/\\evil.example/x']) {
        const run = () => { throw new Error('ran'); }, r = rowOf({ kind: 'item', key: `bad:${bad}`, title: 'A file', open: { href: bad, run }, context: [{ goal: { id: 1, title: 'G', href: bad } }, { task: { id: 2, title: 'T', href: bad, run } }], team: { text: 'team', href: bad } });
        assert.equal(r.row.querySelectorAll('a[href]').length, 0, `${bad}: no link`); assert.equal(r.row.querySelector('.ir-name').tagName, 'SPAN', `${bad}: the name is plain text`);
        assert.equal(r.main.querySelector('.ir-link')?.tagName, 'SPAN', `${bad}: a context link is plain text`); assert.ok(!r.row.querySelector('.ir-name[data-ir-ctl], .ir-link[data-ir-ctl]'), `${bad}: nothing to press`);
    }
    const good = rowOf({ kind: 'item', key: 'good', title: 'A file', open: { href: '/files/1' } }); assert.equal(good.row.querySelector('a.ir-name').getAttribute('href'), '/files/1');
}
console.log('PASS inbox_row: slots in order for 5 kinds, row names, delegated listeners and keys, the hover budget, phone menu, swapRows focus, table roles and sort, any other kind with cols, versioned names, a table goal head, an inline body label, rowTime, taskState, safe hrefs in linkOr, a cell wraps its control');
