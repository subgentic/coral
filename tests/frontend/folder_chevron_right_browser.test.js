// Task #26838 (the Operator: "Lets put the chevron to the right for folders similar how we have it for teams"): a folder row's fold chevron sits at the row's right, after the copy and ⋯ icons, as a team row's does (tasks #26605, #26809),
// in the desktop Teams list (the same spot as the team row's ›). The Operator narrowed it to that view: the Agents sidebar and the phone keep the chevron first. The whole header stays the control: Enter folds it, aria-expanded says so; hovering it brightens the glyph without a fill.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const problems = [];
    const mouse = (x, y) => client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
        for (const [width, view] of [[1280, 'teams'], [1280, 'agents'], [390, 'agents']]) {
            const mobile = width === 390, tag = view + '-' + width;
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-desktop-agent-view', '${view}'); true`);
            await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => {
                window.__m.agents = {};
                for (const [i, name] of ['Lead', 'Designer'].entries()) window.__m.add(name, 'A', 2, { board_project: 'Harbor', display_name: name, board_is_orchestrator: i === 0, sleeping: false });
                window.__m.add('sensiml-q4', 'S', 2, { display_name: 'Solo', sleeping: false });
                T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), summary: 'Review the navigation' }));
                T.render.renderLiveSessions(T.state.liveSessions);
                window.syncMobileAgentList?.();
                document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
                return true;
            })()`);
            const folder = `[...document.querySelectorAll('.session-group-header')].find(h => h.querySelector(':scope > .group-chevron-deco') && h.getClientRects().length)`;
            await waitFor(`!!(${folder})`, tag + ': a folder row', 10000);
            const look = () => ev(`(() => {
                const h = ${folder}, d = h.querySelector(':scope > .group-chevron-deco'), g = d.querySelector('svg').getBoundingClientRect(), s = getComputedStyle(d), hr = h.getBoundingClientRect();
                const kebab = h.querySelector('.group-kebab-btn').getBoundingClientRect(), name = h.querySelector('.group-name-text').getBoundingClientRect();
                const fold = [...document.querySelectorAll('.desktop-team-fold')].find(b => b.getClientRects().length), fg = fold && (fold.querySelector('svg') || fold).getBoundingClientRect();
                const icon = h.querySelector('.folder-group-icon')?.getBoundingClientRect(), label = document.querySelector('.desktop-teams-section strong'), lr = label && document.createRange(); lr?.selectNodeContents(label);
                const mid = e => { const r = e?.querySelector('svg')?.getBoundingClientRect(); return r ? Math.round((r.top + r.height / 2) * 10) / 10 : null; };
                return { cy: { chevron: mid(d), copy: mid(h.querySelector('.folder-copy-btn')), more: mid(h.querySelector('.group-kebab-btn')), name: (() => { const n = h.querySelector('.group-name-text')?.getBoundingClientRect(); return n ? Math.round((n.top + n.height / 2) * 10) / 10 : null; })() }, iconL: icon ? Math.round((icon.left + icon.width * 3 / 24) * 10) / 10 : null, labelL: lr ? Math.round(lr.getBoundingClientRect().left * 10) / 10 : null, last: h.lastElementChild === d, first: h.firstElementChild === d, end: d.classList.contains('group-chevron-end'), x: g.left + g.width / 2, y: hr.top + hr.height / 2, gw: Math.round(g.width), rightOfMenu: g.left >= kebab.right - 1, rightOfName: g.left > name.right, edge: Math.round(hr.right - (g.left + g.width / 2)),
                    teamX: fg ? fg.left + fg.width / 2 : null, teamW: fg ? Math.round(fg.width) : null, color: s.color, bg: s.backgroundColor, expanded: h.getAttribute('aria-expanded'), hidden: d.getAttribute('aria-hidden') };
            })()`);
            // the live list can re-render after the mock (a slow CPU lands it later), moving the row: read it once its spot holds for 10 frames, and hover only when the header is under the pointer
            let rest = await look();
            for (let still = 0; still < 10;) { await ev(framesJs(1)); const now = await look(); still = now.y === rest.y && now.x === rest.x ? still + 1 : 0; rest = now; }
            await mouse(rest.x - 120, rest.y);
            if (view === 'teams') await waitFor(`(${folder}).matches(':hover')`, tag + ': the pointer is on the folder row', 5000);
            await ev(framesJs(5));
            const hover = await look();
            for (const theme of mobile ? ['dark'] : ['dark', 'light']) { // the Operator's before/after at 1280 in both themes; the pointer stays on the row
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`); await ev(framesJs(3));
                await shot(`folder-chevron-${tag}-${theme}`);
            }
            await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
            console.log(tag, JSON.stringify({ rest, hover }));
            const teams = view === 'teams';
            if (rest.hidden !== 'true') problems.push(tag + ': the chevron is decorative (the header is the control): aria-hidden');
            // the Agents view is as it was (the Operator narrowed task #26838 to the Teams view): the chevron leads the row
            if (!teams && (!rest.first || rest.end)) problems.push(tag + ': the Agents view changed: its folder chevron should still lead the row ' + JSON.stringify(rest));
            if (teams && (rest.iconL == null || rest.labelL == null || Math.abs(rest.iconL - rest.labelL) > 1)) problems.push(`${tag}: the folder icon's drawn edge is not in line with the "Teams · 1" heading (the Operator on the before/after; the path starts 3/24 in): icon ${rest.iconL} vs heading ${rest.labelL}`);
            if (teams && ['copy', 'more'].some(k => rest.cy[k] == null || Math.abs(rest.cy[k] - rest.cy.chevron) > 1)) problems.push(`${tag}: the copy and ⋯ icons are not on the chevron's centre line, as a team row's are (the Operator): ${JSON.stringify(rest.cy)}`);
            if (teams && !rest.last) problems.push(tag + ': the chevron is not the row\'s last item (it should follow the copy and ⋯ icons)');
            if (teams && (!rest.rightOfMenu || !rest.rightOfName)) problems.push(tag + ': the chevron is not right of the name and the ⋯');
            if (view === 'teams' && (rest.teamX == null || Math.abs(rest.x - rest.teamX) > 1)) problems.push(`${tag}: the folder's chevron is not in the team row's chevron spot (x ${rest.x} vs ${rest.teamX})`);
            if (view === 'teams' && rest.gw !== rest.teamW) problems.push(`${tag}: the folder's chevron is not the team's size (${rest.gw} vs ${rest.teamW})`);
            if (teams && (hover.color === rest.color || hover.bg !== 'rgba(0, 0, 0, 0)')) problems.push(tag + ': hovering the row should brighten the chevron, without a fill');
            // the keyboard: the header is the button; Enter folds and unfolds it, aria-expanded follows
            const before = rest.expanded;
            await ev(`(${folder}).focus(); true`);
            for (const type of ['keyDown', 'keyUp']) await client.Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await waitFor(`(${folder})?.getAttribute('aria-expanded') === '${before === 'true' ? 'false' : 'true'}'`, tag + ': Enter folds the folder', 5000);
            const folded = await look();
            if (teams ? (!folded.last || Math.abs(folded.edge - rest.edge) > 1) : !folded.first) problems.push(tag + ': the chevron moved in its row when the folder folded: ' + JSON.stringify({ rest: rest.edge, folded: folded.edge, last: folded.last })); // from the row's edge: at 390 the list's scrollbar goes when it folds, so the row itself widens
            for (const type of ['keyDown', 'keyUp']) await client.Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await waitFor(`(${folder})?.getAttribute('aria-expanded') === '${before}'`, tag + ': Enter unfolds it again', 5000);
        }
        assert.deepEqual(problems, []);
        console.log('PASS folder_chevron_right: a folder row\'s chevron sits at its right, in the team row\'s spot, in the desktop Teams list; the Agents view\'s sidebar and phone keep it first');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
