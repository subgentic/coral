// Task #28037 (the Operator: "instead of the left sidebar, lets just have the hover show that an agent is selected"): in the desktop Teams list a selected row, agent or team, has no blue
// left edge (no ::before bar, no inset box-shadow) and wears the fill a hovered row of its kind gets, kept on while selected; aria-current is on both. 1280, dark and light.
// Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { foldTeams, team, isOpenJs, selectedJs, redrawJs } = require('./helpers/teams_fold_setup');
(async () => {
    const h = await connect(), { client, Page, ev, waitFor } = h;
    const shot = require('./helpers/browser_shot')(Page);
    const look = sel => `(() => { const e = ${sel}; if (!e) return null; const s = getComputedStyle(e), b = getComputedStyle(e, '::before'); return { fill: s.backgroundColor, bar: b.content !== 'none', shadow: s.boxShadow, current: e.closest('[aria-current]') ? e.closest('[aria-current]').getAttribute('aria-current') : null }; })()`;
    const hover = async sel => { const b = await ev(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: b.x, y: b.y }); await ev(`Promise.all(document.getAnimations().filter(a => a.transitionProperty).map(a => a.finished.catch(() => {})))`); await ev(framesJs(2)); };
    const away = async () => { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1100, y: 800 }); await ev(`Promise.all(document.getAnimations().filter(a => a.transitionProperty).map(a => a.finished.catch(() => {})))`); await ev(framesJs(3)); }; // a fill that fades out is read once it has settled
    const line = t => `${team(t)}.querySelector(':scope > .desktop-team-line')`;
    const agent = (t, n) => `[...${team(t)}.querySelectorAll('li.session-group-item')].find(r => r.textContent.includes('${n}'))`;
    try {
        for (const theme of ['dark', 'light']) {
            await foldTeams(h, theme);
            await ev(`(${team('alpha-team')}.querySelector('[data-on-click="desktop-team-fold"]').click(), true)`);
            await waitFor(isOpenJs('alpha-team'), theme + ': alpha-team opens', 4000);
            await ev(`(${agent('alpha-team', 'Orchestrator')}.click(), true)`);
            await waitFor(`${selectedJs} === 'Orchestrator'`, theme + ': the Orchestrator is selected', 4000);
            await ev(`(() => { document.activeElement?.blur(); document.getElementById('command-input')?.focus(); return true; })()`);
            await ev(redrawJs); await away();
            // the fill a hovered row of each kind gets
            await hover(agent('alpha-team', 'Alpha Dev')); const hAgent = (await ev(look(agent('alpha-team', 'Alpha Dev')))).fill;
            await hover(line('docs-team')); const hTeam = (await ev(look(line('docs-team')))).fill;
            await away();
            const sa = await ev(look(agent('alpha-team', 'Orchestrator'))), st = await ev(look(line('alpha-team')));
            assert.notEqual(hAgent, 'rgba(0, 0, 0, 0)', theme + ': a hovered agent row has a fill');
            assert.equal(sa.fill, hAgent, theme + ': the selected agent row wears the hover fill ' + JSON.stringify(sa));
            assert.ok(!sa.bar && sa.shadow === 'none', theme + ': the selected agent row has no blue edge ' + JSON.stringify(sa));
            assert.equal(sa.current, 'true', theme + ': the selected agent row is aria-current');
            assert.equal(st.fill, 'rgba(0, 0, 0, 0)', theme + ': an open team\'s header stays flat, only the selected agent is lit (task #28074) ' + JSON.stringify(st));
            assert.ok(!st.bar && st.shadow === 'none', theme + ': the selected team header has no blue edge ' + JSON.stringify(st));
            assert.equal(st.current, 'true', theme + ': the selected team is aria-current');
            const other = await ev(look(agent('alpha-team', 'Alpha Dev'))), otherT = await ev(look(line('docs-team')));
            assert.equal(other.fill, 'rgba(0, 0, 0, 0)', theme + ': an unselected agent row is flat at rest');
            assert.equal(otherT.fill, 'rgba(0, 0, 0, 0)', theme + ': an unselected team header is flat at rest');
            assert.equal(otherT.current, null, theme + ': an unselected team is not aria-current');
            await shot('team-selected-fill-open-1280-' + theme);
            // folded: the team holding the selected agent keeps the fill on its header, still no edge
            await ev(`(${team('alpha-team')}.querySelector('[data-on-click="desktop-team-fold"]').click(), true)`);
            await waitFor(`!${isOpenJs('alpha-team')}`, theme + ': alpha-team folds', 4000);
            await ev(redrawJs); await away();
            const f = await ev(look(line('alpha-team')));
            assert.equal(f.fill, hTeam, theme + ': a folded team holding the selected agent keeps the fill ' + JSON.stringify(f));
            assert.ok(!f.bar && f.shadow === 'none', theme + ': and shows no blue edge ' + JSON.stringify(f));
            await shot('team-selected-fill-folded-1280-' + theme);
        }
    } finally { await client.close(); }
    console.log('PASS Teams view: a selected agent or team wears the hover fill with no blue edge and aria-current, open and folded, dark and light');
})().catch(e => { console.error(e); process.exit(1); });
