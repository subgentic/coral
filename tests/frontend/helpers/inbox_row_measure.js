// The shared Inbox row's browser checks (goal #347, task #22404; static/inbox_row.js, spec v5 section 13), one set for every view that draws it (Needs you, Activity, Saved, Artifacts, Goals):
//   readRowsJs(scope)            an expression: each shown .ir-row in scope with its slot boxes
//   assertLinedUp(rows, at, o)   desktop: R4 ends, R3 pill ends and R2 centres are equal on every row (±1 px); R3 is the list's status width; each title stops before the right side; kind at base + 28 px a level
//   assertHover(o)               desktop: a hover on sel shows its worded actions at the shared right inset below the title, the ⋯ last on that line at the right inset (the Operator, task #24184), none clipped; no row and no slot moves; status and time stay, a table row's too; team, agent, star and fold still hit-testable; a star hidden at rest shows in its own slot
//   assertFocusSwap(o)           the same swap by keyboard focus; Tab from the row reaches every action
//   assertSameHeight(rows, at)  desktop: every item row of words alone (no body, at most 2 lines under the title, none wrapped) is one height, borders aside, list and table rows apart; rows with equal content have equal height. Goal group heads (a fold, no bar) are exempt (task #22901); a Needs you goal head (.nl-goal) is held to its own height, o.goalHead (task #23867)
//   assertGoalHeadHeight(rows, at, h)  any width: every goal head (.nl-goal) whose line does not wrap is h px high, borders aside
//   assertBodyCap(rows, at)      L4 and L5 are at most 900 px wide and start at the title's left edge
//   assertPhoneStrip(rows, at)   phone: an item row's strip is agent, star, status, prog, team, time (the avatar first, task #22866); a goal head's is star, status, prog, team, agent, time (mock v4); on one line, the time at its end; the title stops before ⋯ / ▾; ⋯, ▾, team and agent are 44 px targets; no hover action shown
//   assertRowNames(rows)         every row's aria-label has its title, its status and its time, and starts with Unread exactly when the row is unread; every kind icon has a label
//   countRequests(Network, re)   counts the requests whose URL matches re (spec section 11's request test)
const assert = require('node:assert/strict');
const { TOUCH_AREA } = require('./touch_area');

function readRowsJs(scope = 'body') {
    return `(() => { const R = e => e.getBoundingClientRect(), seen = e => !!e && e.getClientRects().length > 0 && R(e).width > 0 && getComputedStyle(e).visibility !== 'hidden', box = e => { const b = R(e); return [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; };
        return [...document.querySelectorAll(${JSON.stringify(scope + ' .ir-row')})].filter(seen).map(r => { const q = s => r.querySelector(':scope > .ir-side > ' + s), kind = r.querySelector(':scope > .ir-kind, :scope .ir-name-cell > .ir-kind'), title = r.querySelector('.ir-title'), status = q('.ir-status'), pill = q('.ir-status > .chip:last-child'), team = q('.ir-team') || r.querySelector('.ir-title-meta > .ir-team'), agent = q('.ir-agent'), time = q('.ir-time'), more = r.querySelector('.ir-more'), fold = q('.ir-fold'), star = q('.ir-star'), link = team?.querySelector('a, button');
            const side = r.querySelector(':scope > .ir-side'), strip = [...side.children].flatMap(c => c.classList.contains('ir-actions') ? [] : [c]).filter(seen).map(c => ({ slot: [...c.classList].find(x => /^ir-(star|status|prog|team|agent|time)$/.test(x)) || '', l: Math.round(R(c).left), mid: Math.round(R(c).top + R(c).height / 2) })).filter(s => s.slot).sort((a, b) => a.l - b.l);
            const hov = [...r.querySelectorAll('.ir-hover > .btn:not(.ir-more)')].filter(seen).map(b => ({ box: box(b), clipped: b.scrollWidth > b.clientWidth + 1, label: b.getAttribute('aria-label') }));
            const choices = r.querySelector(':scope > .ir-main > .ir-choices'), choiceBoxes = choices ? [...choices.querySelectorAll('.btn')].filter(seen).map(box) : [];
            const body = [...r.querySelectorAll(':scope > .ir-main > :is(.ir-body, .ir-own):not(.ir-choices)')].filter(seen).map(box);
            return { key: r.dataset.rowKey || '', cls: r.className, phone: innerWidth < 768, mode: r.classList.contains('ir-mode-row') ? (innerWidth < 768 || document.documentElement.dataset.rowSize !== 'compact' ? 'normal' : 'compact') : null, title: (r.querySelector('.ir-mode-title') || r.querySelector('.ir-name') || title)?.textContent.trim().slice(0, 40) || '', depth: Number(r.dataset.depth || 0), top: Math.round(R(r).top), h: Math.round(R(r).height), rowR: Math.round(R(r).right), aria: r.getAttribute('aria-label') || '', kindLabel: kind?.getAttribute('aria-label') || '',
                kind: seen(kind) ? Math.round(R(kind).left) : null, boxShift: r.matches('.ir-list.ir-has-select .ir-row[data-ir-kind=goal]') && r.querySelector(':scope > .ir-sel') && !r.querySelector(':scope > .ir-sel').childElementCount ? parseFloat(getComputedStyle(r.closest('.ir-list')).getPropertyValue('--ir-sel-cw')) || 0 : 0 /* a goal's head without a box sits in the box column (task #24167) */, titleL: title ? Math.round(R(title).left) : null, titleR: title ? Math.round(R(title).right) : null, titleT: title ? Math.round(R(title).top) : null, titleB: title ? Math.round(R(r.querySelector('.ir-mode-title') || r.querySelector('.ir-name') || title).bottom) : null, words: r.querySelectorAll(':scope > .ir-main > :is(.ir-context, .ir-quote-line), :scope > .ir-main > .ir-mode-details > :is(.ir-context, .ir-quote-line)').length, wraps: [...r.querySelectorAll(':scope > .ir-main > :is(.ir-title, .ir-context, .ir-quote-line), :scope > .ir-main > .ir-mode-details > :is(.ir-context, .ir-quote-line)')].some(n => R(n).height > 1.5 * (parseFloat(getComputedStyle(n).lineHeight) || 99)), trow: r.classList.contains('ir-trow'), statusTexts: [...r.querySelectorAll(':scope > .ir-side > .ir-status > .chip')].map(c => c.textContent.trim()).filter(Boolean), unread: r.classList.contains('ir-unread'), timeText: seen(time) ? time.textContent.trim() : '',
                pill: seen(pill) ? Math.round(R(pill).right) : null, status: status ? [Math.round(R(status).left), Math.round(R(status).right)] : null, inlineTeam: !!r.querySelector('.ir-title-meta > .ir-team'), team: seen(team) ? Math.round(R(team).right) : null, teamL: seen(team) ? Math.round(R(team).left) : null, teamH: seen(link) ? Math.round(R(link).height) : 0,
                agent: seen(agent) ? Math.round(R(agent).left + R(agent).width / 2) : null, agentH: seen(agent) ? Math.round(Math.min(R(agent).width, R(agent).height)) : 0, time: seen(time) ? Math.round(R(time).right) : null, timeTop: seen(time) ? Math.round(R(time).top) : null,
                choices: choiceBoxes, more: seen(more) ? box(more) : null, moreTouch: seen(more) ? (a => [a.l, a.t, a.r, a.b].map(Math.round))((${TOUCH_AREA})(more)) : null, /* a pill row's ⋯ is 28 px with a 44 px ::after (task #26221) */ fold: seen(fold) ? box(fold) : null, star: seen(star) ? box(star) : null, hover: hov, hasBar: !!r.querySelector(':scope > .ir-side > .ir-actions'), wordBar: !!r.querySelector('.ir-actions > .btn:not(.ir-more)'), hx: Math.round(10 * (R(r).height - parseFloat(getComputedStyle(r).borderTopWidth) - parseFloat(getComputedStyle(r).borderBottomWidth))) / 10, LH: [...r.querySelectorAll(':scope > .ir-main > *, :scope > .ir-side > *')].filter(seen).map(n => n.className.split(' ')[0] + ':' + Math.round(R(n).top - R(r).top) + '+' + Math.round(R(n).height)).join(','), body, strip }; }); })()`;
}

function assertLinedUp(rows, at = '', { statusW = 114 } = {}) {
    const same = (vals, what) => { const v = vals.filter(x => x != null); if (v.length < 2) return; assert.ok(Math.max(...v) - Math.min(...v) <= 1, `${at}${what} line up on every row ` + JSON.stringify(v)); };
    same(rows.map(r => r.time), 'the times (R4) end'); same(rows.map(r => r.pill), 'the status pills (R3) end'); same(rows.map(r => r.agent), 'the agent circles (R2)');
    const kindAt = r => r.kind + (r.boxShift || 0); // a goal's head without a box sits that much further left, in the box column (task #24167): its levels count from where its box would be
    const base = Math.min(...rows.filter(r => r.kind != null).map(r => kindAt(r) - 28 * r.depth)); // a list of one kind hides that kind's icon (task #22765): the levels are counted from the rows that still show one
    for (const r of rows) {
        assert.ok(r.status && Math.abs(r.status[1] - r.status[0] - statusW) <= 1, `${at}${r.title}: R3 is ${statusW} px ` + JSON.stringify(r));
        assert.ok(r.titleR <= (r.team ?? r.agent ?? r.status[0]) + 1, `${at}${r.title}: its title stops before the right side ` + JSON.stringify(r));
        if (Number.isFinite(base) && r.kind != null) assert.ok(Math.abs(kindAt(r) - base - 28 * r.depth) <= 1, `${at}${r.title}: ${r.depth} levels in, 28 px each ` + JSON.stringify(r));
    }
}

const rowAt = (scope, i) => `[...document.querySelectorAll(${JSON.stringify(scope + ' .ir-row')})].filter(e => e.getClientRects().length)[${i}]`;
const hits = (scope, i, cls) => `(() => { const r = ${rowAt(scope, i)}, n = r.querySelector(':scope > .ir-side > .${cls}') || (${JSON.stringify(cls)} === 'ir-team' ? r.querySelector('.ir-title-meta > .ir-team') : null), t = n && (n.querySelector('a, button') || n); if (!t || !t.getClientRects().length || getComputedStyle(t).visibility === 'hidden') return true; const b = t.getBoundingClientRect(); return t.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); })()`;
async function swapChecks({ ev, scope, at, what, row, was, rest, now, i, zone }) {
    const place = (r, k) => [r.top, r.h, r.kind, r.titleL, r.titleR, r.team, r.agent, r.fold?.[0], rest[k].star ? r.star?.[0] : null]; // an off star hidden at rest shows on hover: not a move
    assert.deepEqual(now.map(place), rest.map(place), `${at}${what}: no row and no slot moves`);
    if (!was.star && row.star) { const s = row.star, stop = Math.min(...[row.inlineTeam ? null : row.teamL, row.agent, ...row.hover.map(h => h.box[0])].filter(x => x != null)); assert.ok(s[0] >= row.titleR - 1 && s[2] <= stop + 1 && s[2] - s[0] <= 45, `${at}${what}: a star hidden at rest shows inside its own slot, after the title and before team, agent and actions ` + JSON.stringify([s, row.titleR, stop])); } // QA2's SHOULD on the amendment
    const actions = row.hover.map(b => b.box);
    assert.ok((actions.length || row.more) && row.pill === was.pill && row.time === was.time && actions.every(b => b[1] >= row.titleB - 1), `${at}${what}: worded actions remain below the title; status and time stay visible ` + JSON.stringify(row));
    if (row.more) assert.ok(row.more[1] >= row.titleB - 1 && Math.abs(row.more[2] - (row.rowR - 14)) <= 1 && actions.every(b => Math.abs(b[1] + b[3] - row.more[1] - row.more[3]) <= 2), `${at}${what}: the ⋯ is on the action line under the title, last, at the right inset (the Operator, task #24184) ` + JSON.stringify([row.more, actions, row.rowR]));
    if (actions.length) {
        const right = Math.max(...actions.map(b => b[2])), left = Math.min(...actions.map(b => b[0])), end = row.more ? row.more[0] - 6 : row.rowR - 14;
        assert.ok(left >= row.rowR - 14 - zone - 1 && Math.abs(right - end) <= 1, `${at}${what}: the actions end at the shared right inset, or 6 px before the ⋯ ` + JSON.stringify(actions));
    }
    assert.ok(row.hover.every(b => !b.clipped), `${at}${what}: no drawn action is clipped ` + JSON.stringify(row.hover));
    for (const cls of ['ir-agent', 'ir-team', 'ir-star', 'ir-fold']) { if (!await ev(hits(scope, i, cls))) console.log('DIAG2 ' + cls + ' ' + JSON.stringify(await ev(`(() => { const r = ${rowAt(scope, i)}, n = r.querySelector(':scope > .ir-side > .${cls}'), b = n.getBoundingClientRect(), e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { n: n.outerHTML.slice(0, 200), box: [b.left, b.top, b.width, b.height], cover: e && (e.tagName + '.' + e.className + ' ' + e.outerHTML.slice(0, 200)), side: [...r.querySelector(':scope > .ir-side').children].map(c => c.className + ' ' + JSON.stringify([...Object.values(c.getBoundingClientRect().toJSON())].slice(0, 4).map(Math.round))) }; })()`))); } for (const cls of ['ir-agent', 'ir-team', 'ir-star', 'ir-fold']) assert.ok(await ev(hits(scope, i, cls)), `${at}${what}: its ${cls.slice(3)} is still clickable`);
}

async function assertHover({ ev, Input, framesJs, scope, sel, rest, at = '', zone = 186 }) {
    const p = await ev(`(() => { const b = document.querySelector(${JSON.stringify(scope + ' ' + sel)}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 3), y: Math.round(b.top + 10) }; })()`);
    await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(4));
    const now = await ev(readRowsJs(scope)), i = now.findIndex(r => r.top <= p.y && r.top + r.h > p.y);
    await swapChecks({ ev, scope, at, what: `${sel} hovered`, row: now[i], was: rest[i], rest, now, i, zone });
    await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 }); await ev(framesJs(2));
    return now[i];
}

async function assertFocusSwap({ ev, Input, framesJs, scope, sel, rest, at = '', zone = 186 }) {
    const i = await ev(`(() => { const rows = [...document.querySelectorAll(${JSON.stringify(scope + ' .ir-row')})].filter(e => e.getClientRects().length), r = document.querySelector(${JSON.stringify(scope + ' ' + sel)}).closest('.ir-row'); r.focus({ preventScroll: true }); return rows.indexOf(r); })()`);
    await ev(framesJs(2));
    const now = await ev(readRowsJs(scope));
    await swapChecks({ ev, scope, at, what: `${sel} focused`, row: now[i], was: rest[i], rest, now, i, zone });
    const want = now[i].hover.map(b => b.label), got = [];
    for (let n = 0; n < 16; n++) {
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        const f = await ev(`(() => { const a = document.activeElement, r = ${rowAt(scope, i)}; return r.contains(a) ? a.getAttribute('aria-label') || a.textContent.trim() : null; })()`);
        if (f == null) break; got.push(f);
    }
    assert.ok(want.every(w => got.includes(w)), `${at}${sel}: Tab from the row reaches every action ` + JSON.stringify({ want, got }));
    await ev(`document.activeElement?.blur(); true`);
}

// #23568 replaces the reserved third line: compare rows with the same actual context line count.
function assertSameHeight(rows, at = '', { goalHead } = {}) {
    assertGoalHeadHeight(rows, at, goalHead); // a goal group head is not an item row, but its own height is still measured (task #23867)
    const items = rows.filter(r => !/nl-goal/.test(r.cls || '') && (r.hasBar || !r.fold)); // a goal group head keeps its own height (a fold; its Open goal is on the action line under the top line, task #24184): the Orchestrator's round-2 scope
    for (const trow of [false, true]) for (const words of [0, 1, 2]) for (const wordBar of [false, true]) {
        const plain = items.filter(r => r.trow === trow && !r.body.length && !r.choices.length && r.words === words && r.wordBar === wordBar && !r.wraps); // a line that wraps is a longer row, not a jump
        if (plain.length > 1) assert.ok(Math.max(...plain.map(r => r.hx)) - Math.min(...plain.map(r => r.hx)) <= 1, `${at}every item row ${trow ? 'in a table ' : ''}has the same height (goal group heads exempt), equal content lines keep equal height (#23568) ` + JSON.stringify(plain.map(r => [r.title, r.hx, r.words, r.LH])));
    }
}

// A goal group head (.nl-goal) has its own height, borders aside: `want` px, ±1, unless its line wraps. A caller with goal heads must say it (task #23867: #23857's blanket exemption let a head grow unseen).
function assertGoalHeadHeight(rows, at = '', want) {
    const heads = rows.filter(r => /nl-goal/.test(r.cls || '') && !r.wraps);
    if (!heads.length) return;
    assert.ok(Number.isFinite(want), `${at}goal heads are on screen: give their expected height ` + JSON.stringify(heads.map(r => [r.title, r.hx])));
    for (const r of heads) assert.ok(Math.abs(r.hx - (r.mode === 'normal' && !r.phone ? 72 : want)) <= 1, `${at}${r.title}: a goal head is ${r.mode === 'normal' && !r.phone ? 72 : want} px high, borders aside (task #23867) ` + JSON.stringify([r.hx, r.words, r.LH]));
}

function assertBodyCap(rows, at = '') {
    for (const r of rows) for (const b of r.body) {
        assert.ok(b[2] - b[0] <= 900, `${at}${r.title}: L4/L5 is at most 900 px ` + JSON.stringify(b));
        assert.ok(Math.abs(b[0] - r.titleL) <= 1, `${at}${r.title}: L4/L5 starts at the title's left edge ` + JSON.stringify([b, r.titleL]));
    }
}

const ORDER = ['ir-agent', 'ir-star', 'ir-status', 'ir-prog', 'ir-team', 'ir-time'], GOAL_ORDER = ['ir-star', 'ir-status', 'ir-prog', 'ir-team', 'ir-agent', 'ir-time']; // an item row: the avatar first (task #22866); a goal head: mock v4's order
function assertPhoneStrip(rows, at = '') {
    for (const r of rows) {
        const strip = r.mode === 'normal' ? r.strip.filter(s => s.slot !== 'ir-time') : r.strip;
        const order = strip.map(s => s.slot), goal = /\bir-goal\b/.test(r.cls), want = goal ? GOAL_ORDER : ORDER;
        assert.deepEqual(order, want.filter(s => order.includes(s)), `${at}${r.title}: the strip is ${goal ? 'star, status, prog, team, agent, time (a goal head, mock v4)' : 'agent, star, status, prog, team, time (the avatar first, task #22866)'} ` + JSON.stringify(order));
        assert.ok(strip.every(s => Math.abs(s.mid - strip[0].mid) <= 3), `${at}${r.title}: the strip is one line ` + JSON.stringify(r.strip));
        assert.ok(r.time != null && r.rowR - r.time <= 14 && (r.mode === 'normal' ? Math.abs(r.timeTop - r.top - 10) <= 3 : r.timeTop > r.top + 16), `${at}${r.title}: the time ends the first line in Normal or the legacy strip ` + JSON.stringify(r));
        const right = Math.min(...[r.more?.[0], r.fold?.[0]].filter(x => x != null)); if (Number.isFinite(right)) assert.ok(r.titleR <= right + 8, `${at}${r.title}: the title stops before its ⋯ / ▾ ` + JSON.stringify(r));
        for (const [w, b] of [['⋯', r.moreTouch || r.more], ['▾', r.fold]]) if (b) assert.ok(b[2] - b[0] >= 44 && b[3] - b[1] >= 44, `${at}${r.title}: its ${w} is a 44 px target ` + JSON.stringify(b));
        if (r.agent != null) assert.ok(r.agentH >= 44, `${at}${r.title}: the agent is a 44 px tap target ` + JSON.stringify(r));
        if (r.team != null) assert.ok(r.teamH >= 44, `${at}${r.title}: the team is a 44 px tap target ` + JSON.stringify(r));
        assert.equal(r.hover.length, 0, `${at}${r.title}: no hover action on a phone`);
    }
}

function assertRowNames(rows, at = '') {
    for (const r of rows) {
        assert.ok(r.aria.includes(r.title.replace(/^#\d+/, '').trim().slice(0, 20)), `${at}${r.title}: its aria-label has its title ` + r.aria);
        assert.equal(r.aria.startsWith('Unread. '), r.unread, `${at}${r.title}: its aria-label starts with Unread exactly when the row is unread (task #22510) ` + r.aria);
        const own = r.unread && r.statusTexts[0] === 'New' ? r.statusTexts.slice(1) : r.statusTexts; // an unread row's New (first in its status slot) is said as its name's first word, Unread
        for (const t of own) assert.ok(r.aria.includes(t), `${at}${r.title}: its aria-label has its status ${t} ` + r.aria);
        if (r.timeText) assert.ok(/ago|now|\d/.test(r.aria), `${at}${r.title}: its aria-label has its time ` + r.aria);
        assert.ok(r.kindLabel, `${at}${r.title}: its kind icon has a label`);
    }
}

function countRequests(Network, re) {
    const urls = [], off = Network.requestWillBeSent(p => { if (re.test(p.request.url)) urls.push(p.request.url); });
    return { urls, get count() { return urls.length; }, reset() { urls.length = 0; }, stop() { if (typeof off === 'function') off(); } };
}

module.exports = { readRowsJs, assertLinedUp, assertSameHeight, assertGoalHeadHeight, assertHover, assertFocusSwap, assertBodyCap, assertPhoneStrip, assertRowNames, countRequests };
