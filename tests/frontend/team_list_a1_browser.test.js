// Task #27667 (the approved Calm Tree list, mock v5): the build is checked at 1280 (a team with a pinned agent, a folder of solo agents) and in a collapsed team with a pin, and the shots go
// to the review. Folder rows are team-name sized (13.5 px / 600 / secondary, a 14 px icon, a 11.5 px muted count, no pill); a pinned agent row has no resting pin: its time shows at rest, and
// under the mouse the blue pin sits beside the ⋯ without covering the ⋯ or the time; the reserved ⋯ is not a tab stop on a row at rest, but reachable once the row has the focus; the pinned
// row under a folded team is one compact line on the desktop. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs, coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-status-folded');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            const entry = window.__m.entry; window.__m.entry = a => ({ ...entry.call(window.__m, a), model: 'claude-sonnet-5-5', name: a.board_project ? a.name : a.name === 'Notes' ? 'notes' : 'coral', working_directory: a.board_project ? undefined : a.name === 'Notes' ? '/work/notes' : '/work/coral' });
            for (const [name, fields] of [['Orchestrator', { board_project: 'atlas-team', board_is_orchestrator: true }], ['Backend Dev', { board_project: 'atlas-team' }], ['Reviewer', { board_project: 'atlas-team' }], ['Agent 1', { working_directory: '/work/coral' }], ['Notes', { working_directory: '/work/notes' }]]) window.__m.add(name, name[0], 3, { sleeping: false, display_name: name, ...fields });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5', working: a.name === 'Backend Dev', summary: a.name === 'Backend Dev' ? 'Building the team list' : 'Ready', board_task: a.name === 'Backend Dev' ? { id: 17, title: 'Build the team list' } : null }));
            const rev = T.state.liveSessions.find(s => s.name === 'Reviewer'); T.state.settings.pinned_agents = JSON.stringify([{ team: rev.board_project, id: rev.session_id }]);
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section').classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'the team row with counts', 6000);

        // The name says what it does ("Open <team>, <signal>", no expanded state: it opens the Orchestrator); the chevron is a real control that folds the team, named and with its state (QA2 on task #27802).
        const names = await ev(`({ toggle: document.querySelector('.desktop-team-toggle').getAttribute('aria-label'), toggleExpanded: document.querySelector('.desktop-team-toggle').hasAttribute('aria-expanded'), chevron: [document.querySelector('.desktop-team-fold').getAttribute('aria-hidden'), document.querySelector('.desktop-team-fold').tabIndex, document.querySelector('.desktop-team-fold').getAttribute('aria-label'), document.querySelector('.desktop-team-fold').getAttribute('aria-expanded')] })`);
        assert.equal(names.toggle, 'Open atlas-team, 1 on a task', 'the name says what it does and the team\'s signal ' + JSON.stringify(names));
        assert.equal(names.toggleExpanded, false, 'the name carries no expanded state ' + JSON.stringify(names));
        assert.deepEqual(names.chevron, [null, 0, 'Expand atlas-team', 'false'], 'the chevron is a Tab stop with its name and state ' + JSON.stringify(names));
        // The keyboard folds the team: focus the chevron, Enter opens, Enter folds, Enter opens it again.
        await ev(`document.querySelector('.desktop-team-fold').focus(); true`);
        const enter = type => client.Input.dispatchKeyEvent(type === 'down' ? { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } : { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await enter('down'); await enter('up');
        await waitFor(`!!document.querySelector('.desktop-team-agents') && document.querySelector('.desktop-team-fold').getAttribute('aria-label') === 'Collapse atlas-team'`, 'Enter on the chevron opens the team', 4000);
        await ev(`document.querySelector('.desktop-team-fold').focus(); true`);
        await enter('down'); await enter('up');
        await waitFor(`!document.querySelector('.desktop-team-agents') && document.querySelector('.desktop-team-fold').getAttribute('aria-label') === 'Expand atlas-team'`, 'Enter on the chevron folds the team', 4000);
        await ev(`document.querySelector('.desktop-team-fold').focus(); true`);
        await enter('down'); await enter('up');
        await waitFor(`!!document.querySelector('.desktop-team-agents')`, 'Enter on the chevron opens it again', 4000);
        // A folded team: its pinned agent is one compact line under the row, no pin icon.
        if (await ev(`!!document.querySelector('.desktop-team-agents')`)) { await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(); true`); }
        await waitFor(`!!document.querySelector('.desktop-team-row .team-pin-row')`, 'the folded team shows its pinned agent (pins.js loads on demand)', 5000);
        const folded = await ev(`(() => { const p = document.querySelector('.desktop-team-row .team-pin-row'); if (!p) return null; const r = p.getBoundingClientRect(); return { h: Math.round(r.height), svg: p.querySelectorAll('svg').length, text: p.textContent.trim() }; })()`);
        assert.ok(folded && folded.h <= 28 && folded.svg === 0, 'a folded team\'s pinned agent is one compact line, no pin icon ' + JSON.stringify(folded));
        await ev(framesJs(3));
        await shot('team-list-a1-folded-1280');

        // Open the team (the chevron opens it).
        await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(); true`);
        await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item[data-pinned="1"]')`, 'the open team shows the pinned agent', 5000);
        await ev(framesJs(4));

        // The folder row is team-name sized.
        const folder = await ev(`(() => { const h = document.querySelector('#live-sessions-list > .session-group-header'); if (!h) return null; const n = h.querySelector('.group-name-text, .group-name'), c = h.querySelector('.session-group-count'), i = h.querySelector('svg'), cs = getComputedStyle(n), cc = getComputedStyle(c), ci = i && i.getBoundingClientRect();
            return { size: cs.fontSize, weight: cs.fontWeight, color: cs.color, countSize: cc.fontSize, countBg: cc.backgroundColor, countBorder: cc.borderTopWidth, icon: ci && Math.round(ci.width), secondary: getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim() }; })()`);
        assert.ok(folder, 'a folder row is in the Teams list');
        assert.equal(folder.size, '13.5px', 'the folder name is team-name sized ' + JSON.stringify(folder));
        assert.equal(folder.weight, '600', 'the folder name is 600 ' + JSON.stringify(folder));
        assert.equal(folder.countSize, '11.5px', 'the folder count is 11.5 px ' + JSON.stringify(folder));
        assert.ok(folder.countBg === 'rgba(0, 0, 0, 0)' && folder.countBorder === '0px', 'the folder count is plain muted text, not a pill ' + JSON.stringify(folder));
        assert.ok(folder.icon === 14, 'the folder icon is 14 px ' + JSON.stringify(folder));

        // The pinned agent's row: no pin at rest, time shown; under the mouse the pin and the ⋯ do not overlap, the time is replaced.
        const sel = '.desktop-team-agents .session-group-item[data-pinned="1"]';
        const rest = await ev(`(() => { const r = document.querySelector('${sel}'), m = r.querySelector('.row-pin-mark'), t = r.querySelector('.session-time'), k = r.querySelector('.sidebar-kebab-wrapper'); return { pin: Number(getComputedStyle(m).opacity), time: t && getComputedStyle(t).visibility, kebab: getComputedStyle(k).visibility }; })()`);
        assert.equal(rest.pin, 0, 'no resting pin icon ' + JSON.stringify(rest));
        assert.equal(rest.kebab, 'hidden', 'the reserved ⋯ is out of the tab order at rest ' + JSON.stringify(rest));
        const box = await ev(`(() => { const b = document.querySelector('${sel}').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y });
        await waitFor(`getComputedStyle(document.querySelector('${sel} .sidebar-kebab-wrapper')).visibility === 'visible'`, 'the row shows its ⋯ under the mouse', 4000);
        await ev(`Promise.all(document.querySelector('${sel}').getAnimations({subtree:true}).filter(a => a.transitionProperty).map(a => a.finished))`);
        const hov = await ev(`(() => { const r = document.querySelector('${sel}'), m = r.querySelector('.row-pin-mark').getBoundingClientRect(), k = r.querySelector('.sidebar-kebab-btn').getBoundingClientRect(), t = r.querySelector('.session-time'), tr = t.getBoundingClientRect(), row = r.getBoundingClientRect();
            const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            return { pinOpacity: Number(getComputedStyle(r.querySelector('.row-pin-mark')).opacity), pinColor: getComputedStyle(r.querySelector('.row-pin-mark')).color, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), pinOverKebab: hit(m, k), pinOverTime: getComputedStyle(t).visibility !== 'hidden' && hit(m, tr), pinInside: m.right <= row.right && m.left >= row.left, kebabInside: k.right <= row.right + 1 }; })()`);
        assert.equal(hov.pinOpacity, 1, 'under the mouse the pinned row shows its pin ' + JSON.stringify(hov));
        assert.equal(hov.pinOverKebab, false, 'the pin does not cover the ⋯ ' + JSON.stringify(hov));
        assert.equal(hov.pinOverTime, false, 'the pin does not cover the time ' + JSON.stringify(hov));
        assert.ok(hov.pinInside && hov.kebabInside, 'the pin and the ⋯ stay inside the row ' + JSON.stringify(hov));
        await ev(framesJs(3));
        await shot('team-list-a1-pinned-hover-1280');
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 });

        // A row holding the keyboard focus shows its ⋯, so Tab reaches it.
        await ev(`document.querySelector('${sel}').focus(); true`);
        await waitFor(`getComputedStyle(document.querySelector('${sel} .sidebar-kebab-wrapper')).visibility === 'visible'`, 'the focused row shows its ⋯', 4000);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 });
        await ev(`document.activeElement.blur(); true`);
        await ev(framesJs(4));
        await shot('team-list-a1-open-1280');
        console.log('PASS team_list_a1: folded pin one line, folder sizes, no resting pin, pin beside the ⋯ under the mouse, ⋯ out of the tab order at rest (1280)');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
