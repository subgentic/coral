// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// An archived team has one state and one way back (task #23298, beta walk 3 M3, S4, S5). The server pauses a team when it archives it and clears the pause on Restore, and the page drew that pause as a second
// banner ("Paused since ...: Resume team") beside "<team> is archived ... Restore team", More had Resume team and Restore team, and Resume said "Team resumed" while the team stayed archived with "Asleep" in its
// header. The Board said "Wake team (in More)" where More has no Wake team. Now an archived team shows one notice with Restore team, no Pause or Resume in More, no Asleep beside Archived, and the Board names
// Restore team; Restore brings the header back at once. At 1280 and 390, light and dark. The team's server answers (projects list, pause, sleep, archive) are stubbed in the page; its agents are live rows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'team-archived-one-state');
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: a state that must not come back has no event to wait for
    const stub = () => ev(`(() => { const R = window.fetch; window.__calls = []; window.__restored = false;
        const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
        const since = new Date(Date.now() - 600000).toISOString();
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin), m = String((o && o.method) || 'GET').toUpperCase(), p = url.pathname;
            if (p === '/api/board/projects') return json([{ project: 'tide-tables${__boardRun}', board_id: 'tide-tables${__boardRun}', board_label: 'tide-tables${__boardRun}', subscriber_count: 2, message_count: 3, goals_brief: { open: 1, seq: 1 }, archived: !window.__restored, archived_at: window.__restored ? '' : since, goals_kept: 1 }]);
            if (p === '/api/board/tide-tables${__boardRun}/paused') return json({ paused: !window.__restored, since: window.__restored ? '' : since, by_sleep: false }); // the archive's own pause: cleared by Restore (team_archive.go)
            if (p === '/api/board/tide-tables${__boardRun}/artifacts') return json([]); // the team exists (team_page.js teamIsMissing): the test server has no such board, and its 404 drew "No team named" with the header's actions hidden
            if (p === '/api/sessions/live/team/tide-tables${__boardRun}/sleep-status') return json({ sleeping: true });
            if (p === '/api/board/tide-tables${__boardRun}/archive') { window.__calls.push(m); if (m === 'DELETE') window.__restored = true; return json({ ok: true, archived: m === 'POST' }); }
            if (/^\\/api\\/board\\/tide-tables${__boardRun}\\/(resume|pause)$/.test(p)) { window.__calls.push(m + ' ' + p); return json({ ok: true }); }
            return R(u, o); }; return true; })()`);
    // The team's two agents, as the live feed carries an archived team's (team_archived, asleep); set again before each look, so a feed tick from the test server (which has no such team) does not take them away.
    const members = () => ev(`import(${S} + 'state.js').then(({ state }) => { const keep = (state.liveSessions || []).filter(s => s.board_project !== 'tide-tables${__boardRun}'); const r = !!window.__restored;
        state.liveSessions = keep.concat(['Orchestrator', 'Mapper'].map((n, i) => ({ name: n, display_name: n, session_id: 'tt-' + i, agent_type: 'claude', type: 'live', board_project: 'tide-tables${__boardRun}', sleeping: true, archived: !r, team_archived: !r }))); return true; })`);
    const visible = sel => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')`;
    const look = () => ev(`(() => { const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const banners = ${visible('#team-page-archived, #team-pause-bar')}.map(b => ({ id: b.id, left: Math.round(b.getBoundingClientRect().left), text: b.textContent.replace(/\\s+/g, ' ').trim() }));
        const status = (document.getElementById('team-page-status')?.textContent || '').trim(), chip = vis(document.getElementById('team-page-status-chip')) ? document.getElementById('team-page-status-chip').textContent.trim() : '';
        return { banners, status, chip, archivedChip: vis(document.querySelector('.team-page-archived-chip')) }; })()`);
    const moreItems = async () => {
        await ev(`(() => { const m = document.getElementById('team-page-more-menu'); if (m && m.hidden) document.getElementById('team-page-more').click(); return true; })()`);
        await waitFor(`!document.getElementById('team-page-more-menu').hidden && ${visible('#team-page-more-menu button')}.length > 0`, 'the More menu and its items', 5000).catch(async e => { // say what the menu was, so a miss is read, not guessed
            const d = await ev(`(() => { const m = document.getElementById('team-page-more-menu'), r = m && m.getBoundingClientRect(); return { menus: document.querySelectorAll('#team-page-more-menu').length, buttons: document.querySelectorAll('#team-page-more').length, hidden: m && m.hidden, display: m && getComputedStyle(m).display, rect: r && [r.x, r.y, r.width, r.height].map(Math.round), items: m ? [...m.children].map(c => c.tagName + '#' + c.id + '.' + c.className + ':' + getComputedStyle(c).display + (c.hidden ? ':hidden' : '')) : null, expanded: document.getElementById('team-page-more')?.getAttribute('aria-expanded'), up: (() => { const out = []; for (let x = m; x && x !== document.documentElement; x = x.parentElement) { const r = x.getBoundingClientRect(); out.push((x.id || x.className || x.tagName) + ':' + getComputedStyle(x).display + ':' + Math.round(r.width) + 'x' + Math.round(r.height) + (x.hidden ? ':hidden' : '')); } return out; })(), nav: document.body.getAttribute('data-nav-tab'), url: location.pathname }; })()`);
            throw new Error(e.message + ' ' + JSON.stringify(d)); });
        const items = await ev(`${visible('#team-page-more-menu button')}.map(b => { const t = b.querySelector('.menu-item-text'); return ((t && t.firstChild) || b).textContent.trim(); })`); // an item's label, not its hint
        await ev(`document.getElementById('team-page-more').click(); true`);
        return items;
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const theme of ['light', 'dark']) {
            const at = `${w} px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            await stub(); await members();
            await ev(`import(${S} + 'board_fetch.js').then(m => m.fetchProjects()).then(() => true)`); // the projects list says the team is archived, as the Teams page has read it
            await ev(`window.openTeamPage('tide-tables${__boardRun}', { tab: 'messages' }).then(() => true)`);
            await waitFor(`!!document.querySelector('#team-page-archived button')`, `${at}the archived notice`, 10000);
            await waitFor(`window.__calls !== undefined && !!document.getElementById('mb-sleep-banner') && getComputedStyle(document.getElementById('mb-sleep-banner')).display !== 'none'`, `${at}the Board's notice`, 10000);
            await members(); await sleep(1500); // sleep-ok: the page's pause read and its status poll have run (a second banner is drawn by them)

            // One notice, with Restore team; no Paused line with Resume team beside it.
            const a = await look();
            check(a.banners.length === 1 && a.banners[0].id === 'team-page-archived' && /Restore team/.test(a.banners[0].text), `${at}one notice, the archived one with Restore team: ${JSON.stringify(a.banners)}`);
            check(!a.banners.some(b => /Paused|Resume/.test(b.text)), `${at}no Paused line with Resume team: ${JSON.stringify(a.banners)}`);
            // One state in the header: Archived, not Asleep beside it.
            check(a.archivedChip, `${at}the header says Archived`);
            check(!/Asleep/.test(a.status) && !/Asleep/.test(a.chip), `${at}no Asleep beside Archived: ${JSON.stringify({ status: a.status, chip: a.chip })}`);
            // One action in More: Restore team, no Resume or Pause team.
            const items = await moreItems();
            check(items.includes('Restore team') && !items.some(t => /^(Resume|Pause) team$/.test(t)), `${at}More has Restore team and no Resume or Pause team: ${JSON.stringify(items)}`);
            // The Board's words name the item More has.
            const board = await ev(`({ text: document.getElementById('mb-sleep-banner').textContent.replace(/\\s+/g, ' ').trim(), box: document.getElementById('mb-post-input')?.placeholder || '' })`);
            check(/Restore team/.test(board.text) && !/Wake team/.test(board.text) && /Restore team/.test(board.box) && !/Wake team/.test(board.box), `${at}the Board says Restore team, as More does: ${JSON.stringify(board)}`);
            await shot(`archived-${w}-${theme}`);

            // Restore team: the header follows at once (no Archived, no notice, no Paused line), not on the next poll.
            await ev(`document.querySelector('#team-page-archived button').click(); true`);
            await waitFor(`window.__calls.includes('DELETE')`, `${at}the restore call`, 5000);
            await members();
            await waitFor(`!document.querySelector('.team-page-archived-chip') && !document.getElementById('team-page-archived')`, `${at}the header drops Archived after Restore`, 1500).catch(() => check(false, `${at}the header drops Archived and its notice right after Restore`));
            await sleep(800); // sleep-ok: the pause read after Restore has answered
            const b = await look();
            check(b.banners.length === 0, `${at}after Restore no notice and no Paused line: ${JSON.stringify(b.banners)}`);
            const after = await moreItems();
            check(after.includes('Wake team') && !after.includes('Restore team'), `${at}after Restore More has Wake team (the agents come back asleep), as the Board says: ${JSON.stringify(after)}`);
            const board2 = await ev(`document.getElementById('mb-sleep-banner').textContent.replace(/\\s+/g, ' ').trim()`);
            check(/Wake team/.test(board2), `${at}after Restore the Board says Wake team: ${board2}`);
            await shot(`restored-${w}-${theme}`);
        }
        assert.deepEqual(problems, [], 'an archived team, one state and one action:\n  ' + problems.join('\n  '));
        console.log('PASS an archived team shows one notice and Restore team (no Paused line, no Resume in More, no Asleep beside Archived), the Board says Restore team, and Restore updates the header at once, 1280 and 390, light and dark');
    } finally { try { await Emulation.setEmulatedMedia({ features: [] }); } catch (e) {} await removeBoards(ev, ["tide-tables" + __boardRun]).catch(() => {}); await client.close(); } // the Board tab's reads made the board's row on the test server
})().catch(e => { console.error(e); process.exit(1); });
