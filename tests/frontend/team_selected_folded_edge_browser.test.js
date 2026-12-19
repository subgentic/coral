// Task #27870 R2 (Gemini Beta Tester's v2.1.53 re-walk): a folded team that holds the selected agent (.desktop-team-row.is-selected) showed nothing once the focus left its header: the header
// stays flat (#27802) and the selected agent's blue edge is on a row the fold hides. The folded selected team now shows that blue edge on its header; an open one leaves it to the agent's row;
// another team shows none. 1280, dark and light. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { foldTeams, team, isOpenJs, selectedJs, redrawJs } = require('./helpers/teams_fold_setup');
(async () => {
    const h = await connect(), { client, Page, ev, waitFor } = h;
    const shot = require('./helpers/browser_shot')(Page);
    const edge = t => `(() => { const line = ${team(t)}.querySelector(':scope > .desktop-team-line'), s = getComputedStyle(line, '::before'), probe = document.createElement('i'); probe.style.color = 'var(--accent)'; document.body.append(probe); const accent = getComputedStyle(probe).color; probe.remove();
        return { selected: ${team(t)}.classList.contains('is-selected'), open: ${team(t)}.classList.contains('is-open'), shown: s.content !== 'none' && parseFloat(s.width) >= 2 && parseFloat(s.height) > 10, colour: s.backgroundColor, accent, fill: getComputedStyle(line).backgroundColor }; })()`;
    try {
        for (const theme of ['dark', 'light']) {
            await foldTeams(h, theme);
            await ev(`(${team('alpha-team')}.querySelector('[data-on-click="desktop-team-open"]').click(), true)`);
            await waitFor(`${selectedJs} === 'Orchestrator'`, theme + ': the alpha-team click opens its Orchestrator', 4000);
            await ev(`(() => { document.activeElement?.blur(); document.getElementById('command-input')?.focus(); return true; })()`); // the focus leaves the header
            await ev(redrawJs); await ev(framesJs(3));
            const a = await ev(edge('alpha-team'));
            assert.ok(a.selected && !a.open, theme + ': alpha-team is the folded selected team ' + JSON.stringify(a));
            assert.ok(a.shown && a.colour === a.accent, theme + ': the folded selected team shows the blue edge ' + JSON.stringify(a));
            assert.equal(a.fill, 'rgba(0, 0, 0, 0)', theme + ': its header stays flat (#27802) ' + JSON.stringify(a));
            const d = await ev(edge('docs-team'));
            assert.ok(!d.selected && !d.shown, theme + ': another team shows no edge ' + JSON.stringify(d));
            await shot('team-selected-folded-edge-1280-' + theme);
            // open alpha-team: the selected agent's own row carries the edge, the header none
            await ev(`(${team('alpha-team')}.querySelector('[data-on-click="desktop-team-fold"]').click(), true)`);
            await waitFor(isOpenJs('alpha-team'), theme + ': the chevron opens alpha-team', 4000);
            await ev(framesJs(2));
            const o = await ev(edge('alpha-team'));
            assert.ok(o.open && !o.shown, theme + ': an open selected team leaves the edge to the agent row ' + JSON.stringify(o));
            assert.ok(await ev(`(() => { const r = ${team('alpha-team')}.querySelector('li.session-group-item.active'); return !!r && getComputedStyle(r, '::before').content !== 'none'; })()`), theme + ': the selected agent row shows its edge');
        }
    } finally { await client.close(); }
    console.log('PASS Teams view: a folded team holding the selected agent shows the blue edge on its flat header, dark and light; open, the agent row has it');
})().catch(e => { console.error(e); process.exit(1); });
