// Task #27080 (MUST from Beta Tester 1's desktop jump walk 2, task #27061, and their 390 check): a team's Artifacts tab and Inbox > Artifacts, scrolled to the middle with the pointer
// (1280) or finger-free touch screen (390) still, moved the rows being read down one row for each new file an agent made (Team 74 to 87 px, Inbox 94 px), scrollTop unchanged. On a real
// board on the isolated server: files arrive one by one while the list is scrolled to its middle; the row in the middle of the screen stays where it was, within 1 px.
const assert = require('node:assert/strict');
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const N = 30, ARRIVALS = 2, SLACK = 1, T0 = Date.now(), log = m => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, B = 'arrive-' + Date.now().toString(36), MOD = `(window.__coralStatic || '/static/')`;
    const api = (method, p, body, headers) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    let sid = null, sname = null, seq = 0;
    const upload = async () => { const n = ++seq, r = await api('POST', `/api/agent/artifacts?session_id=${sid}`, `# File ${n} (${B})\n\nWords ${n}.\n`, { 'X-Artifact-Name': `${B}-f-${String(n).padStart(3, '0')}.md`, 'X-Artifact-Media-Type': 'text/markdown' }); if (r.status >= 300) throw new Error('upload: ' + JSON.stringify(r)); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Arrive Writer' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name; if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Arrive Writer', job_title: 'Writer', session_name: sname });
        for (let i = 0; i < N; i++) await upload();
        log('files made');
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            for (const where of ['team', 'inbox']) {
                const at = `${w} ${where}: `, BOX = where === 'team' ? `document.getElementById('team-panel-artifacts')` : `document.querySelector('.inbox-artifacts-list')`;
                const ROWS = `[...(${BOX}?.querySelectorAll('[data-artifact-id], tr.dt-row[data-key], .ir-row[data-row-key]') || [])].filter(r => r.getClientRects().length)`, KEY = r => `(${r}.dataset.artifactId ?? ${r}.dataset.key ?? ${r}.dataset.rowKey)`;
                if (where === 'team') await load(`/team/${B}/artifacts`);
                else {
                    await load('/');
                    await ev(`window.switchNavTab('hub-inbox'); import(${MOD} + 'inbox_tab.js').then(m => m.selectInboxTab('artifacts')).then(() => true)`);
                    await waitFor(`!!document.querySelector('.inbox-artifacts-list')`, at + 'the Inbox file list', 10000);
                    await ev(`import(${MOD} + 'inbox_artifacts.js').then(m => m.setArtifactSearch(${JSON.stringify(B + '-f-')})).then(() => true)`); // other suites' files on the shared server stay out of it
                }
                await waitFor(`${ROWS}.length >= ${seq}`, at + `the ${seq} files`, 15000).catch(async e => { throw new Error(e.message + ` (${await ev(`${ROWS}.length`)} rows)`); });
                await ev(framesJs(5));
                // the box that scrolls the rows, scrolled so the list's middle row is in the middle of the screen
                const middle = await ev(`(() => { const rows = ${ROWS}; let s = rows[0].parentElement; while (s && s !== document.body && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; if (!s || s === document.body) s = document.scrollingElement;
                    const r = rows[Math.floor(rows.length / 2)], box = s === document.scrollingElement ? { top: 0, height: innerHeight } : s.getBoundingClientRect();
                    s.scrollTop += r.getBoundingClientRect().top - (box.top + box.height / 2); window.__arriveScroller = s; return Math.round(s.scrollTop); })()`);
                assert.ok(middle > 100, at + `the list scrolls (${middle})`);
                await ev(framesJs(5));
                const read = await ev(`(() => { const s = window.__arriveScroller, box = s === document.scrollingElement ? { top: 0, height: innerHeight } : s.getBoundingClientRect(), y = box.top + box.height / 2;
                    const r = ${ROWS}.find(x => { const b = x.getBoundingClientRect(); return b.top <= y && b.bottom > y; }) || ${ROWS}.find(x => x.getBoundingClientRect().top > y), b = r.getBoundingClientRect(); return { key: ${KEY('r')}, top: b.top, x: Math.round(b.left + 30), y: Math.round(b.top + b.height / 2) }; })()`);
                if (!mobile) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: read.x, y: read.y }); // the pointer rests on the row being read
                await ev(framesJs(3));
                const topOf = () => ev(`(() => { const r = ${ROWS}.find(x => ${KEY('x')} === ${JSON.stringify(read.key)}); return r ? r.getBoundingClientRect().top : null; })()`);
                const start = await topOf();
                for (let i = 0; i < ARRIVALS; i++) {
                    const n = await ev(`${ROWS}.length`);
                    await upload();
                    await ev(`window.dispatchEvent(new Event('focus')); true`); // the list reads again at once, as the server's update or the window's focus makes it, instead of at its 15 s poll
                    await waitFor(`${ROWS}.length > ${n}`, at + `file ${i + 1} arrives in the list`, 15000);
                    for (let f = 0; f < 4; f++) await ev(framesJs(6));
                    const now = await topOf();
                    log(`${at}file ${i + 1}: row ${read.key.slice(-12)} ${Math.round(start)} -> ${now == null ? 'gone' : Math.round(now)}, scrollTop ${await ev(`Math.round(window.__arriveScroller.scrollTop)`)}`);
                    assert.ok(now != null && Math.abs(now - start) <= SLACK, at + `file ${i + 1}: the row being read stays where it was (moved ${now == null ? 'away' : Math.round(now - start)} px)`);
                }
                if (!mobile) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 2 });
            }
        }
        console.log('PASS artifacts_arrive_keeps_place: Team and Inbox Artifacts keep the row being read as files arrive, at 1280 and 390');
    } finally {
        await killSessions(ev, sid ? [{ id: sid, name: sname, type: 'terminal' }] : []).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
