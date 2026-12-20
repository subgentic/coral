// The phone's Agents "Group and filter" is a bottom sheet (task #26286, phone report #10): it used to open as a 520 px accordion that pushed the list 84% of the screen down. Now it is fixed to the
// screen's bottom, at most 60% of its height, over the page, with Group by and the Show options as pills in wrapping rows; the list underneath does not move. A tap outside, Escape and Back close it,
// and it is never open at load. 390 x 844 and 360 x 780, touch. Drives Chrome over CDP against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const problems = [];
    const check = (label, cond, detail) => { if (!cond) problems.push(`${label}${detail !== undefined ? ': ' + detail : ''}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-group-team','true');localStorage.setItem('coral-group-task','true');localStorage.setItem('coral-group-server','true');` });
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // the explicit individual-agent view (v2.1.46, #26217); its sticky header is what the sheet must rise above
        for (const [w, h] of [[390, 844], [360, 780]]) {
            const at = `${w}x${h}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`for (const [n, p] of [['Orchestrator', 'sheet-team'], ['Dev One', 'sheet-team'], ['Dev Two', 'sheet-team'], ['Solo', '']]) window.__m.add(n, 'A', 2, { sleeping: false, session_id: n + '-id', board_project: p || undefined }); true`);
            await waitFor(`(window.__qaState.liveSessions || []).length >= 4`, at + 'the agents', 10000);
            await ev(`(async () => { const s = await import((window.__coralStatic || '/static/') + 'state.js'), r = await import((window.__coralStatic || '/static/') + 'render.js'); r.renderLiveSessions(s.state.liveSessions); return true; })()`);
            await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await waitFor(`getComputedStyle(document.getElementById('phone-nav')).display !== 'none' && document.querySelectorAll('#mobile-session-list .session-group-item').length >= 1`, at + 'the home and its rows', 10000);
            const tap = async (x, y) => { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x, y }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); };
            const centre = sel => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
            const panelOpen = () => ev(`!document.getElementById('mobile-display-panel').hidden`);
            const firstRowTop = () => ev(`Math.round([...document.querySelectorAll('#mobile-session-list .session-group-item')].find(e => e.getClientRects().length).getBoundingClientRect().top)`);
            check(at + 'the sheet is shut at load', !(await panelOpen()));
            const rowBefore = await firstRowTop();
            const btn = '#mobile-agent-list .sidebar-groupby-btn';
            const b = await centre(btn); await tap(b.x, b.y);
            await waitFor(`!document.getElementById('mobile-display-panel').hidden && [...document.querySelectorAll('#mobile-display-panel .list-display-option')].filter(e=>e.getClientRects().length).length >= 3`, at + 'the sheet opens with its controls', 10000);
            await waitFor(`getComputedStyle(document.querySelector('#mobile-display-panel .list-display-option')).borderTopWidth === '1px'`, at + 'the pills are styled', 5000);
            const g = await ev(`(() => { const p = document.getElementById('mobile-display-panel'), r = p.getBoundingClientRect(), cs = getComputedStyle(p), nav = document.getElementById('phone-nav').getBoundingClientRect(), top = e => Math.round(e.getBoundingClientRect().top);
                const checks = [...p.querySelectorAll('.list-bar-check')].filter(e=>e.getClientRects().length), opts = [...p.querySelectorAll('.list-display-option')].filter(e => e.getClientRects().length), at = document.elementFromPoint(innerWidth / 2, r.bottom - 6);
                return { pos: cs.position, bottom: Math.round(r.bottom), top: Math.round(r.top), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), z: cs.zIndex, scrolls: p.scrollHeight > p.clientHeight, overNav: !!at && p.contains(at), navTop: Math.round(nav.top),
                    groupTops: checks.map(top), optTops: opts.map(top), nChecks: checks.length, nOpts: opts.length, over: document.documentElement.scrollWidth - innerWidth }; })()`);
            check(at + 'the sheet is fixed to the screen\'s bottom edge, full width', g.pos === 'fixed' && Math.abs(g.bottom - h) <= 1 && g.left === 0 && g.right === w, JSON.stringify(g));
            check(at + 'it is at most 60% of the screen', g.h <= Math.round(h * 0.6) + 1, JSON.stringify(g));
            check(at + 'it covers the bottom bar (it is above it, not pushed under)', g.overNav, JSON.stringify(g));
            check(at + 'saved grouping preferences cannot restore grouping pills', g.nChecks === 0, JSON.stringify(g));
            check(at + 'the Show options remain in one row', g.nOpts >= 3 && new Set(g.optTops).size === 1, JSON.stringify(g));
            check(at + 'the list under the sheet did not move', (await firstRowTop()) === rowBefore, `${rowBefore} -> ${await firstRowTop()}`);
            check(at + 'nothing scrolls sideways', g.over <= 0, JSON.stringify(g));
            const t = await ev(`[...document.querySelectorAll('#mobile-display-panel .list-bar-check, #mobile-display-panel .list-display-option, #mobile-display-panel select')].filter(e => e.getClientRects().length).map(e => { const r = (${TOUCH_AREA})(e); return { h: Math.round(r.height || r.h || 0), w: Math.round(r.width || r.w || 0) }; })`);
            check(at + 'every control has a 44 px touch area', t.length >= 3 && t.every(r => r.h >= 44), JSON.stringify(t));
            await waitFor(`(history.state && history.state.coralOverlay) === 1`, at + 'the sheet is ready to be dismissed (its code is loaded and it has taken its history entry)', 4000);
            // closes: a tap outside (the dimmed page), Escape, Back
            await ev(`window.__seen = 0; window.__thru = 0; document.addEventListener('click', () => { window.__seen++; }, true); document.addEventListener('click', () => { window.__thru++; }); true`);
            await tap(w / 2, 120); await waitFor(`document.getElementById('mobile-display-panel').hidden`, at + 'a tap outside closes the sheet', 4000).catch(() => check(at + 'a tap outside closes the sheet', false));
            await waitFor(`window.__seen >= 1`, at + 'the dismissing tap\'s click', 4000);
            check(at + 'the dismissing tap is not also a tap on what is under it', (await ev(`window.__thru`)) === 0);
            { const c = await centre(btn); await tap(c.x, c.y); } await waitFor(`!document.getElementById('mobile-display-panel').hidden`, at + 'it reopens', 4000);
            await ev(`document.querySelector('#mobile-display-panel [data-display-input]').focus(); true`);
            await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
            await waitFor(`document.getElementById('mobile-display-panel').hidden`, at + 'Escape closes the sheet', 4000).catch(() => check(at + 'Escape closes the sheet', false));
            { const c = await centre(btn); await tap(c.x, c.y); } await waitFor(`!document.getElementById('mobile-display-panel').hidden`, at + 'it reopens again', 4000);
            check(at + 'opening took a history entry', (await ev(`(history.state && history.state.coralOverlay) || 0`)) === 1);
            await ev(`history.back(); true`); await waitFor(`document.getElementById('mobile-display-panel').hidden`, at + 'Back closes the sheet', 4000).catch(() => check(at + 'Back closes the sheet', false));
            // a sheet left open is not there on the next visit
            { const c = await centre(btn); await tap(c.x, c.y); } await waitFor(`!document.getElementById('mobile-display-panel').hidden`, at + 'open once more', 4000);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await waitFor(`!!document.getElementById('mobile-display-panel')`, at + 'the page again', 10000);
            check(at + 'a reload starts with the sheet shut', await ev(`document.getElementById('mobile-display-panel').hidden`));
        }
    } finally { await client.close(); }
    if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
    console.log('agents_filter_sheet_browser: ok');
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
