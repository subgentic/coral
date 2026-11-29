// The shared Inbox row's checks (goal #347, task #22404; static/inbox_row.js), one set for every view that draws it (Needs you, Activity, Saved, Artifacts, Goals):
//   readRowsJs(scope)          an expression: each shown .ir-row in scope with its slots' places (R3 status box, R4 time end, R2 agent centre, R1 team end, kind, title, ⋯, hover buttons)
//   assertLinedUp(rows, at)    at a mouse: every row's time, status pill and agent line up, R3 is 114 px, each title stops before the right side, nesting is 30 px a level
//   assertHover(o)             at a mouse: a hover on the row that matches sel puts its actions over R3 + R4 only, no row or slot moves, its team and agent stay clickable
//   assertPhoneStrip(rows, at) on a phone: the time ends the strip under the lines, the title stops before ⋯ / ▾, the team and agent are 44 px tap targets
const assert = require('node:assert/strict');

function readRowsJs(scope = 'body') {
    return `(() => { const R = e => e.getBoundingClientRect(), seen = e => !!e && e.getClientRects().length > 0 && R(e).width > 0 && getComputedStyle(e).visibility !== 'hidden';
        return [...document.querySelectorAll(${JSON.stringify(scope + ' .ir-row')})].filter(seen).map(r => { const q = s => r.querySelector(':scope > .ir-side > ' + s), kind = r.querySelector(':scope > .ir-kind'), pill = q('.ir-status > *'), team = q('.ir-team'), agent = q('.ir-agent'), time = q('.ir-time'), title = r.querySelector('.ir-title'), more = q('.ir-more'), fold = q('.ir-fold'), status = q('.ir-status');
            const hov = [...r.querySelectorAll(':scope > .ir-side > .ir-hover .btn, :scope > .ir-side > .ir-hover button')].filter(seen).map(R), link = team?.querySelector('a, button');
            return { cls: r.className, title: title?.textContent.trim().slice(0, 30) || '', depth: Number(r.dataset.depth || 0), top: Math.round(R(r).top), h: Math.round(R(r).height), kind: Math.round(R(kind).left), titleL: title ? Math.round(R(title).left) : null, titleR: title ? Math.round(R(title).right) : null,
                pill: seen(pill) ? Math.round(R(pill).right) : null, status: status ? [Math.round(R(status).left), Math.round(R(status).right)] : null, team: seen(team) ? Math.round(R(team).right) : null, teamWords: team?.textContent.trim() || '', agent: seen(agent) ? Math.round(R(agent).left + R(agent).width / 2) : null, agentH: agent ? Math.round(R(agent).height) : 0, teamH: link ? Math.round(R(link).height) : 0,
                time: seen(time) ? Math.round(R(time).right) : null, timeTop: seen(time) ? Math.round(R(time).top) : null, rowR: Math.round(R(r).right), more: seen(more) ? [Math.round(R(more).left), Math.round(R(more).top), Math.round(R(more).right)] : null, fold: seen(fold) ? Math.round(R(fold).left) : null, hover: hov.map(b => [Math.round(b.left), Math.round(b.right)]) }; }); })()`;
}

function assertLinedUp(rows, at = '') {
    const same = (vals, what) => { const v = vals.filter(x => x != null); if (v.length < 2) return; assert.ok(Math.max(...v) - Math.min(...v) <= 1, `${at}${what} line up on every row ` + JSON.stringify(v)); };
    same(rows.map(r => r.time), 'the times (R4) end'); same(rows.map(r => r.pill), 'the status pills (R3) end'); same(rows.map(r => r.agent), 'the agent circles (R2)');
    const base = Math.min(...rows.filter(r => !r.depth).map(r => r.kind));
    for (const r of rows) {
        assert.ok(r.status && r.status[1] - r.status[0] === 114, `${at}${r.title}: R3 is 114 px ` + JSON.stringify(r));
        assert.ok(r.titleR <= (r.team ?? r.agent ?? r.status[0]) + 1, `${at}${r.title}: its title stops before the right side ` + JSON.stringify(r));
        if (Number.isFinite(base)) assert.equal(r.kind - base, 30 * r.depth, `${at}${r.title}: ${r.depth} levels in, 30 px each ` + JSON.stringify(r));
    }
}

async function assertHover({ ev, Input, framesJs, scope, sel, at = '', rest }) {
    const p = await ev(`(() => { const b = document.querySelector(${JSON.stringify(scope + ' ' + sel)}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 3), y: Math.round(b.top + 10) }; })()`);
    await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(4));
    const hov = await ev(readRowsJs(scope)), i = hov.findIndex(r => r.top <= p.y && r.top + r.h > p.y), row = hov[i], was = rest[i];
    const place = r => [r.top, r.h, r.kind, r.titleL, r.titleR, r.team, r.agent];
    assert.deepEqual(hov.map(place), rest.map(place), `${at}${sel} hovered: no row and no slot moves`);
    assert.ok(row.hover.length >= 1 && row.pill == null && row.time == null, `${at}${sel} hovered: its actions, not its status and time ` + JSON.stringify(row));
    assert.ok(Math.min(...row.hover.map(b => b[0])) >= was.status[0] - 1 && Math.max(...row.hover.map(b => b[1]), ...(row.more ? [row.more[2]] : [])) <= was.time + 1, `${at}${sel} hovered: the actions stay over R3 + R4 ` + JSON.stringify([was.status, was.time, row.hover, row.more]));
    for (const slot of ['agent', 'team']) if (was[slot] != null) assert.ok(await ev(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(scope + ' .ir-row')})].filter(e => e.getClientRects().length)[${i}], n = r.querySelector(':scope > .ir-side > .ir-${slot}'), t = '${slot}' === 'team' ? n.querySelector('a, button') || n : n, b = t.getBoundingClientRect(); return t.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); })()`), `${at}${sel} hovered: its ${slot} is still clickable`);
    return row;
}

function assertPhoneStrip(rows, at = '') {
    for (const r of rows) {
        assert.ok(r.time != null && r.rowR - r.time <= 14 && r.timeTop > r.top + 16, `${at}${r.title}: the time ends the strip under the lines ` + JSON.stringify(r));
        const right = Math.min(...[r.more?.[0], r.fold].filter(x => x != null)); if (Number.isFinite(right)) assert.ok(r.titleR <= right + 4, `${at}${r.title}: the title stops before its ⋯ / ▾ ` + JSON.stringify(r));
        if (r.agent != null) assert.ok(r.agentH >= 44, `${at}${r.title}: the agent is a 44 px tap target ` + JSON.stringify(r));
        if (r.team != null) assert.ok(r.teamH >= 44, `${at}${r.title}: the team is a 44 px tap target ` + JSON.stringify(r));
    }
}

module.exports = { readRowsJs, assertLinedUp, assertHover, assertPhoneStrip };
