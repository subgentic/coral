// Team tabs keep the reader's place (task #26990, MUST M1 of the v2.1.48 phone scroll walk #26629): a team's Tasks, Goals, Needs you and Artifacts tabs, scrolled to the middle while agents
// add rows above, moved the rows under the reader (Tasks 101 px a task, Goals 116 to 349 px, Needs you 105 to 129 px and 83 px under a held finger, Artifacts 87 px a file). On a real board on
// the isolated server, at 390 with touch and at 1280: the row in the middle of the screen stays where it was when a new row arrives, and, with a finger held on a row, it does not move until
// the finger lifts, then stays where it was too. Run by team_tabs_keep_place_390_browser.test.js and team_tabs_keep_place_1280_browser.test.js, one width each (a suite has 180 s).
const os = require('node:os');
const { connect } = require('../agent_view_harness');
const { removeBoards, killSessions } = require('../helpers/board_cleanup');
const BASE = require('../test_base').BASE;
const { coralReady, framesJs } = require('../helpers/wait');

const N = 12, SLACK = 2, T0 = Date.now(), log = m => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`);

module.exports = async ([w, h, mobile]) => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, B = 'place-' + Date.now().toString(36), failures = [], check = require('../helpers/browser_check')(failures), shot = require('../helpers/browser_shot')(Page);
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    let sid = null, sname = null, sid2 = null, sname2 = null, seq = 0;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Place Writer' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name; if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
        // two writers: Needs you lists ten files of one agent and folds the rest under it, so the files alternate between them
        const launch2 = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Place Reader' });
        sid2 = launch2.body.session_id; sname2 = launch2.body.session_name || launch2.body.name; if (!sid2) throw new Error('no session: ' + JSON.stringify(launch2));
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Place Writer', job_title: 'Writer', session_name: sname });
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Place Reader', job_title: 'Reader', session_name: sname2 });
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: 'o-' + B });
        // one item of each kind, as an agent at work makes it; an artifact for review is a row in Artifacts and in Needs you
        const add = {
            tasks: () => api('POST', `/api/board/${B}/tasks`, { title: `Task ${++seq} of the work`, body: 'x', created_by: 'orch', priority: 'medium' }),
            goals: () => api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: `Goal ${++seq} of the team`, outcome: 'o', done_when: 'd' }),
            artifacts: () => (++seq, api('POST', `/api/agent/artifacts?session_id=${seq % 2 ? sid : sid2}&tag=for+review&question=Approve+this%3F`, `# File ${seq}\n\nWords.\n`, { 'X-Artifact-Name': `file-${seq}.md`, 'X-Artifact-Media-Type': 'text/markdown' })),
        };
        add.needs = add.artifacts;
        // each tab reads the server again on its own clock (15 s, Goals 30 s) or when the window comes back to the front: the test asks at once, as the window's focus does, instead of waiting
        // (Needs you hears of a new file from the server's next update over the socket: the test reads the files again at once, as that update does)
        const poke = tab => ev(tab === 'goals' ? `document.dispatchEvent(new Event('coral:goals-changed'))` : tab === 'needs' ? `(async () => { const M = await import((window.__coralStatic || '/static/') + 'inbox_reviews.js'); M.reviewsChangedOnServer(); await M.refreshReviews(true); document.dispatchEvent(new Event('coral:needs-updated')); })()` : `window.dispatchEvent(new Event('focus'))`);
        for (const kind of ['tasks', 'goals', 'artifacts']) for (let i = 0; i < N; i++) { const r = await add[kind](); if (r.status >= 300) throw new Error(`${kind}: ${JSON.stringify(r)}`); }
        log('items made');
        {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            for (const tab of ['tasks', 'goals', 'needs', 'artifacts']) {
                const at = `${w} ${tab}`, P = `document.getElementById('team-panel-${tab}')`;
                const ROWS = `[...(${P}?.querySelectorAll('tr.dt-row[data-key], .ir-row[data-row-key]') || [])].filter(r => r.getClientRects().length)`;
                await load(`/team/${B}/${tab}`); log(`${at}: loaded`);
                if (!(await waitFor(`${ROWS}.length >= ${N}`, `${at}: the rows`, 10000).then(() => true, () => false))) { check(false, `${at}: ${N} rows show (${await ev(`${ROWS}.length`)})`); continue; }
                await ev(framesJs(5));
                // the box that scrolls the rows, scrolled so the list's middle is in the middle of the screen
                const middle = await ev(`(() => { const rows = ${ROWS}, first = rows[0]; let s = first.parentElement; while (s && s !== document.body && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; if (!s || s === document.body) s = document.scrollingElement;
                    const r = rows[Math.floor(rows.length / 2)], box = s === document.scrollingElement ? { top: 0, height: innerHeight } : s.getBoundingClientRect();
                    s.scrollTop += r.getBoundingClientRect().top - (box.top + box.height / 2); window.__placeScroller = s; return Math.round(s.scrollTop); })()`);
                check(middle > 50, `${at}: the list scrolls (${middle})`);
                await ev(framesJs(5));
                const read = () => ev(`(() => { const s = window.__placeScroller, box = s === document.scrollingElement ? { top: 0, height: innerHeight } : s.getBoundingClientRect(), y = box.top + box.height / 2;
                    const r = ${ROWS}.find(x => { const b = x.getBoundingClientRect(); return b.top <= y && b.bottom > y; }) || ${ROWS}.find(x => x.getBoundingClientRect().top > y); const k = r.dataset.key ?? r.dataset.rowKey; return { key: k, top: r.getBoundingClientRect().top, x: Math.round(r.getBoundingClientRect().left + 20), y: Math.round(r.getBoundingClientRect().top + r.getBoundingClientRect().height / 2) }; })()`);
                const topOf = key => ev(`(() => { const r = ${ROWS}.find(x => (x.dataset.key ?? x.dataset.rowKey) === ${JSON.stringify(key)}); return r ? r.getBoundingClientRect().top : null; })()`);
                const count = () => ev(`${ROWS}.length`);
                // 1. no finger: a new row arrives above
                let before = await read(), n = await count();
                await add[tab](); await poke(tab);
                log(`${at}: scrolled to ${middle}, adding`);
                const came = await waitFor(`${ROWS}.length > ${n}`, `${at}: the new row`, 10000).then(() => true, () => false);
                check(came, `${at}: the new row shows`);
                await ev(framesJs(6));
                let now = await topOf(before.key);
                check(now != null && Math.abs(now - before.top) <= SLACK, `${at}: the row being read stays where it was (moved ${now == null ? 'away' : Math.round(now - before.top)} px)`);
                if (mobile && tab === 'tasks') await shot(`team-place-${tab}-${w}`);
                // 2. a finger held on the row being read (a phone), or the pointer pressed on it: nothing moves under it, and lifting it leaves the place kept
                before = await read(); n = await count();
                if (mobile) await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: before.x, y: before.y }] });
                else await Input.dispatchMouseEvent({ type: 'mousePressed', x: before.x, y: before.y, button: 'left', clickCount: 1 });
                await add[tab]();
                const arrived = await waitFor(`fetch(${JSON.stringify(tab === 'goals' ? `/api/board/${B}/goals` : tab === 'tasks' ? `/api/board/${B}/tasks` : `/api/board/${B}/artifacts`)}).then(r => r.json()).then(b => true)`, `${at}: the server has it`, 5000).then(() => true, () => false);
                await poke(tab); log(`${at}: held, added`); for (let i = 0; i < 10; i++) await ev(framesJs(6)); // long enough for the refresh the board sends to land, if nothing holds it
                now = await topOf(before.key);
                check(arrived && now != null && Math.abs(now - before.top) <= SLACK, `${at}: under a held finger the row does not move (moved ${now == null ? 'away' : Math.round(now - before.top)} px)`);
                if (mobile) await Input.dispatchTouchEvent({ type: 'touchCancel', touchPoints: [] });
                else { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 2 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: 2, y: 2, button: 'left', clickCount: 1 }); }
                await poke(tab);
                check(await waitFor(`${ROWS}.length > ${n}`, `${at}: the held row's update`, 10000).then(() => true, () => false), `${at}: the row added under the finger shows after it lifts`);
                await ev(framesJs(6));
                now = await topOf(before.key);
                check(now != null && Math.abs(now - before.top) <= SLACK, `${at}: after the finger lifts the row is still where it was (moved ${now == null ? 'away' : Math.round(now - before.top)} px)`);
            }
        }
    } finally {
        await killSessions(ev, [[sid, sname], [sid2, sname2]].filter(([id]) => id).map(([id, name]) => ({ id, name, type: 'terminal' }))).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log(`team_tabs_keep_place ${w}: ok`);
};
