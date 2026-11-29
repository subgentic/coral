// Every Needs you row names its team in one spot (task #22382, the Operator from a shot: "keep the location of the team common across different asks", then "Same with the goal groupings"): a question's,
// a permission prompt's and a goal head's team leave their left line ('Orchestrator · coral-hub', '4 to review · 1 of 1 tasks done · coralhub-site') for the right, before the time, where a file's sits (#22352).
// At 1280 the hover controls stand over the team and the time (Write an answer and Dismiss, Open terminal, Open goal): nothing overlaps and no row changes height. At 390 the team is in the right column, a 44 px
// tap target, clear of the title and the time. A question, a prompt and two files of one goal on a stubbed team, grouped by goal. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const team = 'spot-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const AGENT = { name: 'pr', session_id: '00000001-0000-4000-8000-0000000000aa', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Prompt Dev', working_directory: '/repo/pr', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: npm test', waiting_since: new Date(Date.now() - 240000).toISOString(), board_project: team, sleeping: false };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-group-review-goal'); localStorage.removeItem('coral-inbox-needs-filters');` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (w === 1280) for (const who of ['Asker', 'Writer']) assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'${who}',job_title:'${who}'})}).then(r=>r.status)`), 200);
            await ev(`(() => { const hex = n => n.toString(16).padStart(64, '0'), ago = m => new Date(Date.now() - m * 60000).toISOString();
                const file = (n, name) => ({ id: hex(n), name, media_type: 'text/markdown', size: 30, created_at: ago(30 + n), task_id: 0, source: 'upload', available: true, produced_by: 'Writer', tags: ['for review'], uri: 'coral://artifacts/' + hex(n), goal_id: 334, goal_title: 'First social drafts' });
                const items = [file(1, 'model-roles.md'), file(2, 'hacker-news.md')], R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => { const pageURL = new URL(String(url), location.href); if (pageURL.pathname === '/api/team-artifacts') { const page = window.__reviewFixturePage(pageURL, location.href, { '${team}': items }); if (page) return json(page); }
                    if (pageURL.pathname === '/api/operator-asks') return json([{ board: '${team}', kind: 'ask', id: 41, asker: 'Asker', text: 'Which computers are connected to your live Hub account right now?', at: ago(20) }]);
                    const u = window.__reviewFixtureURL(String(url), location.origin); if (u.pathname === '/api/board/${team}/artifacts' && (opts.method || 'GET') === 'GET') return json({ project: '${team}', artifacts: items, has_more: false });
                    return R(url, opts); }; return true; })()`);
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); const m = await import(${S} + 'inbox_tab.js'); state.liveSessions = [${JSON.stringify(AGENT)}]; m.updateInboxTab(); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
            await waitFor(`!!document.querySelector('${T} .nl-row.nl-question') && !!document.querySelector('${T} .nl-row.nl-permission') && [...document.querySelectorAll('${T} .nl-group-head.nl-goal')].some(g => g.getClientRects().length)`, `${at}a question, a prompt and the goal's head`, 15000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-file').length === 2`, `${at}the goal's two files`, 10000); await ev(framesJs(6));
            // each kind: where its team is, against its time, its title and its left line
            const read = `(() => { const R = e => e.getBoundingClientRect(), seen = e => !!e && e.getClientRects().length > 0 && R(e).width > 0 && getComputedStyle(e).visibility !== 'hidden', cut = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
                const kinds = { question: '.nl-row.nl-question', permission: '.nl-row.nl-permission', file: '.nl-row.nl-file', goal: '.nl-group-head.nl-goal' }, out = {};
                for (const [k, sel] of Object.entries(kinds)) { const r = document.querySelector('${T} ' + sel), side = r.querySelector(':scope > .nl-side'), team = side?.querySelector(':scope > .nl-side-team'), link = team?.querySelector('.team-label-link'), when = side?.querySelector(':scope > .nl-when'), title = r.querySelector('.nl-title'), rr = R(r), words = link && (() => { const g = document.createRange(); g.selectNodeContents(link); return g.getBoundingClientRect(); })();
                    const controls = [...r.querySelectorAll(':scope > .nl-side .nl-hover-actions .btn, :scope > .nl-side > .btn.nl-hover-actions')].filter(seen);
                    out[k] = { leftLine: [...r.querySelectorAll(':scope > .nl-body .team-label-link')].map(a => a.textContent), team: link?.textContent || '', shown: seen(team), when: seen(when), inRow: !!team && R(team).left >= rr.left && R(team).right <= rr.right + 0.5,
                        beforeTime: !!team && !!when && R(team).right <= R(when).left + 1, sameLine: !!team && !!when && Math.abs((R(team).top + R(team).bottom) / 2 - (R(when).top + R(when).bottom) / 2) <= 4, gap: team && when ? Math.round(R(when).left - R(team).right) : null,
                        clear: !!words && !!title && !cut(words, R(title)) && !(seen(when) && cut(words, R(when))), controls: controls.length, clash: controls.some(b => (seen(team) && cut(R(b), R(team))) || (seen(when) && cut(R(b), R(when)))), tap: link ? Math.round(R(link).height) : 0, h: Math.round(rr.height) }; }
                return out; })()`;
            const rest = await ev(read);
            await shot(`needs-team-spot-${w}-rest`);
            for (const [k, s] of Object.entries(rest)) {
                assert.deepEqual(s.leftLine, [], `${at}${k}: the team is not on the left line ` + JSON.stringify(s));
                assert.ok(s.team === team && s.shown && s.inRow && s.clear, `${at}${k}: its team at the right, clear of its title and time ` + JSON.stringify(s));
            }
            if (!mobile) {
                for (const k of ['question', 'permission', 'goal']) assert.ok(rest[k].beforeTime && rest[k].sameLine && rest[k].gap >= 4 && rest[k].gap <= 12, `${at}${k}: right before its time on its line, as a file's ` + JSON.stringify(rest[k]));
                assert.ok(rest.file.beforeTime && rest.file.sameLine, `${at}file: before its agent and time ` + JSON.stringify(rest.file));
                for (const k of ['question', 'permission', 'goal']) {
                    const sel = { question: '.nl-row.nl-question', permission: '.nl-row.nl-permission', goal: '.nl-group-head.nl-goal' }[k];
                    const p = await ev(`(() => { const b = document.querySelector('${T} ${sel}').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 3), y: Math.round(b.top + 12) }; })()`);
                    await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(4));
                    const hov = (await ev(read))[k];
                    assert.ok(hov.controls >= 1 && !hov.clash && !hov.shown && !hov.when, `${at}${k} hovered: its controls stand over the team and the time, nothing overlaps ` + JSON.stringify(hov));
                    assert.equal(hov.h, rest[k].h, `${at}${k}: a hover does not change the row's height`);
                }
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: h - 1 });
            } else {
                for (const [k, s] of Object.entries(rest)) assert.ok(s.tap >= 44, `${at}${k}: the team is a 44 px tap target ` + JSON.stringify(s));
                assert.ok(await ev(`(() => { const ms = document.getElementById('main-stage'); return ms.scrollWidth <= ms.clientWidth; })()`), `${at}no sideways scroll`);
            }
            for (const theme of ['light', 'dark']) { await swapTheme(ev, theme); await waitFor(`document.getAnimations().every(a => a.playState !== 'running')`, 'drawn', 5000); await shot(`needs-team-spot-${w}-${theme}`); } await swapTheme(ev, 'light');
            console.log(`ok ${w}`);
        }
        console.log('PASS every Needs you row and goal head names its team at the right before the time; hover controls stand over it at 1280; a tap target clear of the lines at 390');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
