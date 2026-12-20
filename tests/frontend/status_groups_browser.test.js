// Teams stays selected at desktop and phone widths, even with saved Status/flat grouping preferences.
// Phone keeps full agent cards, marks, timestamps, folding, keyboard/touch access and selected-row navigation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ grouping: 'status' });
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const { Input } = client;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // One that needs you, four working, three idle (one of them a team's), six that finished today; the orchestrator is on a team of its own
        const scene = () => ev(`(async () => {
            window.__rows = {}; T.state.liveSessions = []; window.__m.agents = {};
            const add = (name, seconds, extra, opts) => { window.__m.add(name, name.slice(0, 1).toUpperCase(), 1, { sleeping: false, ...opts }); Object.assign(T.state.liveSessions.find(s => s.name === name), { staleness_seconds: seconds, ...extra }); };
            add('ask-407', 360, { waiting_for_input: true });
            add('Orchestrator', 0, { working: true }, { board_project: 'shop' });
            add('work-409', 1, { working: true });
            add('work-410', 120, { working: true });
            add('work-411', 300, { working: true });
            add('idle-designer', 1080, {});
            add('idle-402', 3600, {});
            add('idle-qa', 3700, {});
            for (let i = 0; i < 6; i++) add('done-' + i, 7200 + i, { archived: true }, { archived: true });
            // The scene is also what the mocked server answers, so a live-list read that lands late (CI is slower than the page's first read) returns these same rows and does not replace the scene with bare ones (#21725).
            window.__rows = Object.fromEntries(T.state.liveSessions.map(s => [s.name, { ...s }]));
            const base = window.__m.entry.__base || window.__m.entry, answer = a => (window.__rows[a.name] ? { ...window.__rows[a.name] } : base.call(window.__m, a)); answer.__base = base; window.__m.entry = answer;
            window.__patch = (name, fields) => { for (const r of [window.__rows[name], T.state.liveSessions.find(s => s.name === name)]) if (r) Object.assign(r, fields); };
            T.render.renderLiveSessions(T.state.liveSessions); return T.state.liveSessions.length; })()`);
        const load = async view => {
            await Emulation.setDeviceMetricsOverride({ width: view.width, height: view.height, deviceScaleFactor: 1, mobile: view.mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            // The page's own first live-list read has to be finished before scene() takes over what the mocked server answers (#21921): a read still in flight answers with the bare rows and lands on the scene after it is drawn (it is the 'every agent' wait that timed out on a starved CI runner)
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded');
            await ev(`try { localStorage.setItem('coral-show-model', 'false'); } catch (e) {} true`);
        };
        const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}-${process.env.LOOK_THEME || 'dark'}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // LOOK_THEME=light|dark picks the theme
        const click = async sel => { // a real press on the element, once its rectangle is the same on two animation frames in a row (a list that is still moving would be pressed where the row was, #21921) and it is what is under that point.
            // The element is looked up again on every frame (task #22378): a tap that selects a row is followed ~40 ms later by a redraw that replaces the row's nodes (its markup gains active / aria-current), and a node held from
            // before it reads 0x0, which aimed the press at the page's corner (the sign-in banner). Steady means the same node at the same place on two frames; the point is checked until it is clear (up to 60 frames, #22361).
            const box = JSON.parse(await ev(`(async () => { const find = () => document.querySelector(${JSON.stringify(sel)}); if (!find()) return 'null'; find().scrollIntoView({ block: 'center' });
                const rect = e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(','); };
                const d = n => n ? n.tagName + (n.id ? '#' + n.id : '') + (n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\\s+/).join('.') : '') : 'nothing';
                let node = find(), last = rect(node), steady = false, ok = false, hit = null, x = 0, y = 0;
                for (let i = 0; i < 60 && !(steady && ok); i++) { await ${framesJs(1)}; const e = find(); if (!e) { steady = ok = false; node = null; continue; }
                    if (e !== node && !e.getClientRects().length) e.scrollIntoView({ block: 'center' });
                    const now = rect(e); steady = e === node && now === last; node = e; last = now;
                    const r = e.getBoundingClientRect(); x = r.x + r.width / 2; y = r.y + r.height / 2; hit = document.elementFromPoint(x, y); ok = r.width > 0 && r.height > 0 && (hit === e || e.contains(hit)); }
                return JSON.stringify({ x, y, steady, ok, hit: d(hit), at: last }); })()`));
            assert.ok(box && box.steady, `${sel} stops moving before the press (a late element is still pushing the page): ` + JSON.stringify(box));
            assert.ok(box && box.ok, `${sel} is under its own point: ` + JSON.stringify(box));
            for (const type of ['mousePressed', 'mouseReleased']) await Input.dispatchMouseEvent({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
        };

        console.log('desktop 1280: saved Status preferences cannot replace Teams');
        await load({ width: 1280, height: 900, mobile: false });
        await ev(`localStorage.setItem('coral-group-team', 'false'); localStorage.setItem('coral-group-task', 'false'); true`);
        assert.equal(await scene(), 14);
        await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev);
        const desktopState = await ev(`(() => ({ teams: [...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent), status: document.querySelectorAll('#live-sessions-list .status-head').length, members: [...document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item')].map(e => e.dataset.name), projects: [...document.querySelectorAll('#live-sessions-list > .session-group-item, #live-sessions-list > li:not(.desktop-team-row) .session-group-item')].map(e => e.dataset.name) }))()`);
        assert.deepEqual(desktopState.teams, ['shop']);
        assert.equal(desktopState.status, 0, 'the removed desktop Status view is never drawn');
        assert.deepEqual(desktopState.members, ['Orchestrator'], 'the team roster has its member once');
        assert.deepEqual([...desktopState.projects].sort(), ['ask-407', 'work-409', 'work-410', 'work-411', 'idle-designer', 'idle-402', 'idle-qa'].sort(), 'all seven non-archived unteamed agents remain in Projects');
        await click('#live-sessions-list .desktop-team-fold');
        assert.equal(await ev(`document.querySelector('#live-sessions-list .desktop-team-fold').getAttribute('aria-expanded')`), 'false');
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item').length`), 0, 'folded Teams hides its roster');
        await ev(`document.querySelector('#live-sessions-list .desktop-team-fold').focus(); true`);
        for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
        await waitFor(`document.querySelector('#live-sessions-list .desktop-team-fold').getAttribute('aria-expanded') === 'true'`, 'Enter opens the desktop roster');
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item').length`), 1, 'the member returns once');
        await shot('teams-desktop-1280');

        console.log('phone 390: saved grouping preferences cannot replace Teams');
        for (const saved of [false, true]) {
            await load({ width: 390, height: 844, mobile: true });
            await ev(`localStorage.setItem('coral-phone-agents-view','agents'); localStorage.setItem('coral-group-team','${saved}'); localStorage.setItem('coral-group-task','${saved}'); localStorage.setItem('coral-group-server','${saved}'); true`);
            assert.equal(await scene(), 14);
            await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            const state = await ev(`(() => {const root=document.querySelector('#mobile-session-list');return {
                teams:[...root.querySelectorAll('.desktop-team-head strong')].map(e=>e.textContent),
                rows:[...root.querySelectorAll('.session-group-item')].map(e=>e.dataset.name),
                grouping:[...document.querySelectorAll('#mobile-agent-list fieldset[data-group-by],#mobile-agent-list .status-head')].filter(e=>e.getClientRects().length).length,
                marks:[...root.querySelectorAll('.session-group-item')].every(e=>!!e.querySelector('.session-dot')?.getClientRects().length),
                time:[...root.querySelectorAll('.session-group-item')].find(e=>e.dataset.name==='work-410')?.querySelector('.session-time')?.textContent,
                overflow:document.documentElement.scrollWidth-innerWidth};})()`);
            assert.deepEqual(state.teams,['shop']);
            assert.equal(state.grouping,0,'removed grouping controls and Status headings stay absent with saved preferences');
            assert.deepEqual([...state.rows].sort(),['ask-407','Orchestrator','work-409','work-410','work-411','idle-designer','idle-402','idle-qa'].sort(),'every awake agent is a full row, archived agents remain out of the Teams list');
            assert.ok(state.marks,'every row retains its state mark');
            assert.equal(state.time,'2m','the phone full card retains its compact two-minute timestamp');
            assert.ok(state.overflow<=0,'no horizontal overflow');
            const fold='#mobile-session-list .desktop-team-fold[data-team="shop"]';
            await click(fold);
            assert.equal(await ev(`document.querySelector('${fold}').getAttribute('aria-expanded')`),'false');
            assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .desktop-team-agents .session-group-item').length`),0,'folding hides the team roster');
            await ev(`document.querySelector('${fold}').focus();true`);
            for(const type of ['keyDown','keyUp']) await Input.dispatchKeyEvent({type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r'}:{})});
            await waitFor(`document.querySelector('${fold}').getAttribute('aria-expanded')==='true'`,'Enter reopens the phone team');
            const target=await ev(`(()=>{const r=document.querySelector('${fold}').getBoundingClientRect();return [r.width,r.height]})()`);
            assert.ok(target.every(n=>n>=44),'the fold retains a 44px touch target');
            const orch='#mobile-session-list .desktop-team-agents .session-group-item';
            await click(orch+' .session-label');
            await waitFor(`T.state.currentSession?.name==='Orchestrator'`,'the roster row opens its agent');
            await ev(`window.mobileBack();true`);
            await waitFor(`!!document.querySelector('${orch}.active')?.getClientRects().length`,'Back retains the selected agent row');
            const selected=await ev(`(()=>{const root=document.querySelector('#mobile-session-list'),a=root.querySelector('.session-group-item.active'),b=[...root.querySelectorAll('.session-group-item')].find(e=>!e.classList.contains('active'));const look=e=>e&&(getComputedStyle(e).backgroundColor+'|'+getComputedStyle(e).boxShadow);return {selected:look(a),other:look(b)}})()`);
            assert.ok(selected.other&&selected.selected!==selected.other,'the selected agent is visually distinct');
            await click(orch+' .session-label');
            await waitFor(`!document.querySelector('#mobile-agent-list')?.getClientRects().length`,'the selected row opens its agent again');
            await ev(`window.mobileBack();true`);
            await waitFor(`!!document.querySelector('${fold}')?.getClientRects().length`,'back to Teams');
            await shot('teams-phone-390-saved-'+saved);
        }
        console.log('ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
