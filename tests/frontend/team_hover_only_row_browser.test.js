// Task #27802 (the Operator): in the Teams list only the row under the pointer lights. An open team's block, its header and the section bars stay flat (the generic .list-row:hover had filled the
// whole open team); the selected agent and team carry the hover fill (task #28037, no blue edge). Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs, coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-status-folded');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            ['Orchestrator', 'Backend Dev', 'Reviewer', 'Sleepy'].forEach((n, i) => window.__m.add('a' + i, n[0], 3, { sleeping: n === 'Sleepy', display_name: n, board_project: 'atlas-team', board_is_orchestrator: i === 0 }));
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5', working: a.display_name === 'Backend Dev', summary: 'x', board_task: a.display_name === 'Backend Dev' ? { id: 17, title: 'Build it' } : null }));
            T.state.currentSession = T.state.liveSessions.find(s => s.display_name === 'Reviewer') || T.state.liveSessions[2];
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'the team row', 6000);
        if (!(await ev(`!!document.querySelector('.desktop-team-agents')`))) await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(); true`);
        await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item')`, 'the open team', 5000);
        await ev(`[...document.querySelectorAll('.desktop-team-agents .session-group-item')].find(li => /Reviewer/.test(li.textContent)).click(); true`); // select an agent with a real click (expanding no longer selects one)
        await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item.active')`, 'a selected agent', 5000);
        await ev(framesJs(4));
        // Every painted box taller than a text line inside the list.
        const paintedExcept = skip => `[...document.querySelectorAll('#live-sessions-list *')].filter(e => { const r = e.getBoundingClientRect(); return getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)' && r.height > 12 && r.width > 100 && !e.matches('${skip}'); }).map(e => e.tagName + '.' + String(e.className).split(' ').slice(0, 3).join('.'))`;
        const painted = paintedExcept('.session-group-item.active, .desktop-team-row.is-selected > .desktop-team-line'), paintedBesidesAgent = paintedExcept('.session-group-item.active');
        const at = async sel => { const b = await ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: b.x, y: b.y }); await ev(`Promise.all(document.getAnimations().filter(a => a.transitionProperty).map(a => a.finished.catch(() => {})))`); await ev(framesJs(3)); };
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await ev(framesJs(3));
        assert.deepEqual(await ev(painted), [], 'at rest nothing else in the open team is filled');
        assert.equal(await ev(`document.querySelectorAll('.session-group-item.active, .desktop-team-row.is-selected > .desktop-team-line').length`), 2, 'only the selected agent and its team are filled at rest (task #28037: the hover fill marks the selection, no blue edge)');
        await at('.desktop-team-agents .session-group-item:not(.active)');
        const hovered = await ev(painted);
        assert.equal(hovered.length, 1, 'hovering an agent row lights that row only ' + JSON.stringify(hovered));
        assert.match(hovered[0], /session-group-item/);
        await at('.desktop-team-line');
        const head = await ev(paintedBesidesAgent);
        assert.equal(head.length, 1, 'hovering the team header lights the header only ' + JSON.stringify(head));
        assert.match(head[0], /desktop-team-line/);
        // The team name carries the Teams glyph: 16 px, muted, hidden from a screen reader; the status line stays under the name.
        const g = await ev(`(() => { const l = document.querySelector('.desktop-team-line'), i = l.querySelector('.desktop-team-glyph'), n = l.querySelector('.desktop-team-toggle strong'), p = l.querySelector('.desktop-team-pulse'), ir = i.getBoundingClientRect(), nr = n.getBoundingClientRect(), pr = p.getBoundingClientRect();
            return { w: Math.round(ir.width), h: Math.round(ir.height), hidden: i.getAttribute('aria-hidden'), color: getComputedStyle(i).color, muted: getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim(), nameLeft: Math.round(nr.left), pulseLeft: Math.round(pr.left), before: ir.right <= nr.left, midGap: Math.abs((ir.top + ir.height / 2) - (nr.top + nr.height / 2)) }; })()`);
        assert.ok(g.w === 16 && g.h === 16 && g.hidden === 'true' && g.before, 'a 16 px aria-hidden glyph left of the name ' + JSON.stringify(g));
        assert.equal(g.pulseLeft, g.nameLeft, 'the status line is indented to the name ' + JSON.stringify(g));
        assert.ok(g.midGap <= 4, 'the glyph sits on the name\'s line ' + JSON.stringify(g));
        const edge = await ev(`(() => { const a = document.querySelector('.desktop-team-agents .session-group-item.active'); return a && getComputedStyle(a, '::before').content; })()`);
        assert.equal(edge, 'none', 'the selected agent has no blue edge ' + edge);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
