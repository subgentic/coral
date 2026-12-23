// The Agents sidebar never shows a horizontal scrollbar (task #28759, the Operator on v2.1.58: "remove this scroll bar at the bottom of the agent tab").
// The sidebar scrolls up and down (overflow-y: auto, which makes overflow-x auto too), so one child wider than the column puts a bar at its foot. With
// agents whose names, teams and branches are long, at the default sidebar width, the narrowest (200 px) and a wide one (400 px), at normal text and 200%,
// on a desktop: the sidebar and every scroller inside its Agents pane have scrollWidth <= clientWidth, and no child ends right of the column. Drives Chrome over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Ship the release plan', model: 'claude-opus-5-5', branch: 'feat/long-branch-name', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_project: '', board_unread: 0 }, o);
    const LONG = 'An agent with a very long display name that cannot fit in a narrow sidebar column at all';
    const ROWS = [
        base({ session_id: 'h1', display_name: 'Worker', working: true }),
        base({ session_id: 'h2', display_name: LONG, board_project: 'team-a', board_unread: 12 }),
        base({ session_id: 'h3', display_name: 'Asker', waiting_for_input: true, waiting_kind: 'permission', board_project: 'team-a', skipped_send: { why: 'a prompt is open', what: 'nudge' } }),
        base({ session_id: 'h4', display_name: 'Jammed', stuck: true, branch: 'feature/' + 'very-long-branch-name-'.repeat(6) }),
        base({ session_id: 'h5', display_name: 'Sleeper', sleeping: true }),
        base({ session_id: 'h6', display_name: 'Idler', board_project: 'a-team-with-a-name-that-is-much-longer-than-the-column-can-hold', board_unread: 3 }),
    ];
    // Every vertical scroller from the sidebar down that is visible, with its overflow, and the visible descendants that end right of the sidebar's scrollport (its client width, the scrollbar's room left out).
    const MEASURE = `(() => { const sb = document.querySelector('.sidebar'), box = { right: sb.getBoundingClientRect().left + sb.clientLeft + sb.clientWidth }, out = { sidebar: [sb.scrollWidth, sb.clientWidth, getComputedStyle(sb).overflowX], scrollers: [], past: [] };
        for (const e of sb.querySelectorAll('*')) { if (!e.getClientRects().length) continue; const c = getComputedStyle(e);
            if (['auto', 'scroll'].includes(c.overflowX) && e.scrollWidth > e.clientWidth) out.scrollers.push((e.id || e.className || e.tagName) + ' ' + e.scrollWidth + '>' + e.clientWidth);
            const r = e.getBoundingClientRect(); if (r.width && r.right > box.right + 1 && !e.closest('svg') && c.position !== 'fixed' && c.position !== 'absolute' && out.past.length < 8) out.past.push((e.id || e.className || e.tagName) + ' right ' + Math.round(r.right) + ' > ' + Math.round(box.right) + ' (box ' + Math.round(r.width) + ' wide, left ' + Math.round(r.left) + ', pointer fine ' + matchMedia('(pointer: fine)').matches + ', parent ' + Math.round(e.parentElement.getBoundingClientRect().right) + ')'); }
        return out; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, scale] of [[0, '100%'], [200, '100%'], [400, '100%'], [0, '200%'], [200, '200%']]) {
            const at = `${width || 'default'} px sidebar, text ${scale}`;
            await Emulation.setDeviceMetricsOverride({ width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });
            await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-model', 'true'); ${width ? `localStorage.setItem('coral-sidebar-width', '${width}');` : `localStorage.removeItem('coral-sidebar-width');`} } catch (e) {}` });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.style.fontSize = ${JSON.stringify(scale)}; (() => { const rows = ${JSON.stringify(ROWS)}, real = window.fetch.bind(window); window.fetch = (url, opts) => { if (/^\\/api\\/sessions\\/live(?:\\?|$)/.test(String(url))) return Promise.resolve(new Response(JSON.stringify(rows), {headers:{'Content-Type':'application/json'}})); return real(url, opts); }; T.state.liveSessions = rows; T.render.renderLiveSessions(rows); return true; })()`);
            await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-row, #live-sessions-list .session-group-item')`, `${at}: the list`, 8000);
            await openDesktopTeams(ev);
            await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item').length >= 4`, `${at}: the rows`, 8000);
            const m = await ev(MEASURE);
            assert.ok(m.sidebar[0] <= m.sidebar[1], `${at}: the sidebar has no horizontal scrollbar (scrollWidth ${m.sidebar[0]} > clientWidth ${m.sidebar[1]}, overflow-x ${m.sidebar[2]}); wider than the column: ${JSON.stringify(m.past)}`);
            assert.deepEqual(m.scrollers, [], `${at}: no scroller in the sidebar scrolls sideways`);
            assert.deepEqual(m.past, [], `${at}: nothing in the sidebar ends right of its column`);
        }
    } finally { await client.close(); }
    console.log('PASS the Agents sidebar has no horizontal scrollbar at any width or text size');
})().catch(e => { console.error(e); process.exit(1); });
