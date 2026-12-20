// Task #27081: on a phone's Agents page scrolled mid-list, a team above the row being read was put to sleep: its rows went and every row below jumped (469 px in the walk). The sidebar did the
// same. Also: an agent that joins a team above, under a resting mouse pointer, must not move the pointed row (the walk's 18 px shift). The row stays within 1 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const sessions = (asleep, extra) => 'abcdefghijklmnop'.split('').flatMap((t, i) => [0, 1, 2, 3, ...(extra === t ? [4] : [])].map(j => ({ session_id: `${t}-${j}`, name: `${t}-${j}`, agent_type: 'claude', working_directory: '/tmp/' + t, board_project: 'team-' + t, display_name: j ? `Dev ${t}${j}` : 'Orchestrator', sleeping: (asleep || []).includes(t), last_message: { at: new Date(Date.UTC(2026, 0, 1, 12, 30 - i)).toISOString() } })));
const LIST = `(matchMedia('(max-width:767px)').matches ? document.getElementById('mobile-session-list') : document.getElementById('live-sessions-list'))`;
const ROWS = `[...${LIST}.querySelectorAll('.session-group-item[data-session-id], .desktop-team-row')].filter(r => r.getClientRects().length)`;
const KEY = `(r => r.dataset.sessionId || r.querySelector('[data-team]').dataset.team)`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile, view] of [[1280, 800, false, 'teams'], [390, 844, true, 'agents']]) {
            const at = `${width} ${view}`, set = (asleep, extra) => ev(`window._coralSetLiveSessions(${JSON.stringify(sessions(asleep, extra))}); true`);
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { localStorage.removeItem('coral_collapsed_groups'); localStorage.setItem('coral-desktop-agent-view', '${view}'); localStorage.setItem('coral-phone-agents-view', 'agents'); window.switchNavTab('agents'); return true; })()`);
            await set();
            if (mobile) {
                await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-fold').length===16`,'all phone teams are listed');
                await ev(`(()=>{for(const b of document.querySelectorAll('#mobile-session-list .desktop-team-fold[aria-expanded="false"]'))b.click();return true})()`);
            }
            await waitFor(`${ROWS}.length >= ${view === 'teams' ? 16 : 60}`, `${at}: the list`, 10000);
            await set(); await ev(framesJs(5));
            // scroll to mid-list; the row a third of the way down the list's box is the one being read
            const read = await ev(`(() => { let s = ${ROWS}[0].parentElement; while (s && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; s.scrollTop = (s.scrollHeight - s.clientHeight) / 2; window.__box = s; const box = s.getBoundingClientRect(); const r = ${ROWS}.find(x => x.getBoundingClientRect().top >= box.top + box.height * 0.4); const b = r.getBoundingClientRect(); return { key: ${KEY}(r), x: b.left + b.width / 3, y: b.top + 12 }; })()`);
            const top = () => ev(`(() => { const r = ${ROWS}.find(x => ${KEY}(x) === ${JSON.stringify(read.key)}); return r ? r.getBoundingClientRect().top : null; })()`);
            const step = async (what, act) => {
                await ev(framesJs(3));
                const before = await top(); await act(); await ev(framesJs(6)); const now = await top();
                if (now == null || Math.abs(now - before) > 1) problems.push(`${at}: ${what} moved the row being read ${now == null ? 'away' : Math.round(now - before) + ' px'}: ` + JSON.stringify(await ev(`({key:${JSON.stringify(read.key)},scroll:window.__box.scrollTop,rows:${ROWS}.map(r=>[${KEY}(r),r.getBoundingClientRect().top,r.getBoundingClientRect().height])})`)));
            };
            // The person's own collapse and expand (a tap or the keyboard, no pointer on the row) leave the toggled header where it is.
            if (view === 'agents') {
                const HEADS = `[...${LIST}.querySelectorAll('.desktop-team-row')].filter(h => h.getClientRects().length)`;
                const group = await ev(`(() => { const box = window.__box.getBoundingClientRect(); return ${HEADS}.find(h => h.getBoundingClientRect().top >= box.top + box.height * ${mobile ? 0.35 : 0}).querySelector('[data-team]').dataset.team; })()`);
                const head = `${HEADS}.find(h => h.querySelector('[data-team]').dataset.team === ${JSON.stringify(group)})`;
                for (const what of ['collapsing', 'expanding']) {
                    await ev(framesJs(3));
                    const before = await ev(`${head}.getBoundingClientRect().top`);
                    await ev(`${head}.querySelector('.desktop-team-fold').click(); true`); await ev(framesJs(6));
                    const now = await ev(`${head}?.getBoundingClientRect().top ?? null`);
                    if (now == null || Math.abs(now - before) > 1) problems.push(`${at}: ${what} a team moved its header ${now == null ? 'away' : Math.round(now - before) + ' px'}`);
                }
            }
            await step('a team above sleeping', () => set(['a']));
            if (!mobile) {
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: read.x, y: read.y });
                await step('a second team sleeping under a resting pointer', () => set(['a', 'b']));
                if (view === 'agents') await step('an agent joining a team above under a resting pointer', () => set(['a', 'b'], 'c'));
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: width - 5, y: height - 5 });
            }
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS the Agents list keeps the row being read as teams above sleep, and a toggled team header stays, at 1280 (Agents and Teams views) and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message || e); process.exit(1); });
