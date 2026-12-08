// Accessibility pass on what 146 to 148 added (#5675), keyboard only, 200% text, 390 px:
//   - the artifact viewer's "Who can read this" is reached with Tab: the page's Tab trap (modal_chrome.js) did not count a <summary>, so from Close (the
//     last control it knew) it went back to Download and the disclosure could not be reached;
//   - Team settings > Messaging at 200% text on a 390 px phone: the "Link a team on another Coral" button wraps, it is not one line cut off by the panel;
//   - Settings > Coral Hub and remote access: the access list has its approved concise label ("Access").
// Drives Chrome over CDP against the isolated dev server through agent_view_harness.js; run_cdp_suites.mjs finds it by name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const TEAM = 'a11y149-' + Date.now().toString(36);
    const key = async (k, code, vk, modifiers = 0) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); };
    const active = () => ev(`(() => { const a = document.activeElement; return a.tagName.toLowerCase() + '.' + String(a.className || '').split(' ')[0]; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const start = async (w, h, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(() => { const real = window.fetch; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
                window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href);
                    if (p.pathname.endsWith('/readers')) return json({ machine_owner: 'op', owners: [{ kind: 'operator', id: 'x', records: 1, teams: [{ label: 't' }] }], note: 'A Coral control, not an operating-system boundary.' });
                    if (p.pathname === '/api/board/${TEAM}/cross-team-state') return json({ status: { state: 'ready', text: 'A team on another Coral can message this team.' }, links: [], hub_may_change: true, can_change: true, owner_path_live: true, last_changed: {} });
                    return real(u, o); }; })(); true`);
        };

        console.log('1. Tab wraps around the artifact viewer\'s controls; Details (in the ⋯ menu, #12223) leaves Who can read this as text, not a stop');
        await start(1280, 900, false);
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer('${'a'.repeat(64)}', {})); localStorage.removeItem('coral-details-open'); true`);
        await waitFor(`!!document.querySelector('.artifact-viewer .artifact-viewer-more') && !!document.querySelector('.artifact-viewer .details-toggle:not([hidden])')`, 'the ⋯ menu with Details (#7775: the readers are behind it)');
        await ev(`document.querySelector('.artifact-viewer .artifact-viewer-more').click(); document.querySelector('.artifact-viewer .details-toggle').click(); true`);
        await waitFor(`!!document.querySelector('.artifact-readers .artifact-readers-head') && document.querySelector('.artifact-readers .artifact-readers-head').getClientRects().length > 0`, 'Who can read this, shown by Details');
        await waitFor(`!!document.querySelector('.artifact-viewer') && !document.querySelector('.artifact-viewer').hasAttribute('aria-busy') && !document.querySelector('.artifact-viewer').classList.contains('av-opening')`, 'the viewer has finished opening (its comments, versions, sharing and readers settled: aria-busy off), after which its header stops gaining controls (task #25001)', 15000);
        // the ⋯ menu is still open here (the Details clicked is the header's own): close it with ⋯, whose handler is async (it loads menu_button.js first) and returns the focus to ⋯ when it closes. Focus Close only after that has happened, or on a slow runner the focus goes back to ⋯ and the Tab walk starts there, so the first Tab lands on Close: one stop (task #25001)
        await ev(`(document.querySelector('.artifact-viewer-menu').hidden ? 0 : document.querySelector('.artifact-viewer-more').click()); true`);
        await waitFor(`document.querySelector('.artifact-viewer-menu').hidden && document.querySelector('.artifact-viewer-more').getAttribute('aria-expanded') === 'false'`, 'the ⋯ menu closed', 10000);
        await ev(`document.querySelector('.artifact-viewer-close').focus(); true`);
        await waitFor(`document.activeElement === document.querySelector('.artifact-viewer-close')`, 'focus on Close, where the walk starts', 5000);
        // the viewer's header controls arrive as the file and its comments load (until then they are laid out but visibility: hidden, which a box count reads as drawn: the v2.1.30 gate red, task #24799): Tab from Close wraps to the FIRST control, and with only Close drawn yet that is Close itself (one stop, the flake on a slow runner, v2.0.36 gate: reproduced 1 in 6 under a 4x CPU throttle)
        await waitFor(`[...document.querySelectorAll('.artifact-viewer button, .artifact-viewer a[href]')].filter(e => !e.disabled && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden]') && !e.closest('.artifact-readers')).length >= 2`, 'the viewer has its controls drawn: Close and the control before it', 10000);
        const stops = [];
        for (let i = 0; i < 12; i++) {
            await key('Tab', 'Tab', 9);
            const here = await ev(`(() => { const a = document.activeElement; return { id: a.tagName.toLowerCase() + '.' + String(a.className || '').split(' ')[0], inReaders: !!a.closest('.artifact-readers'), inViewer: !!a.closest('.artifact-viewer'), isClose: a.classList.contains('artifact-viewer-close') }; })()`);
            stops.push(here);
            if (here.isClose) break;
        }
        assert.ok(stops.length > 1 && stops[stops.length - 1].isClose, 'Tab goes through the viewer\'s controls and comes back to Close, a trap that wraps: ' + JSON.stringify(stops));
        assert.ok(stops.every(x => x.inViewer && !x.inReaders), 'Who can read this is text, not a stop (#7796), and focus never leaves the viewer: ' + JSON.stringify(stops));
        await key('Tab', 'Tab', 9); // wraps to the first control
        await key('Tab', 'Tab', 9, 8); // Shift+Tab from the first control goes to the last, Close
        assert.equal((await ev(`document.activeElement.classList.contains('artifact-viewer-close')`)), true, 'Shift+Tab from the first control wraps to the last, Close');
        await ev(`document.querySelector('.artifact-viewer-close')?.click(); true`);

        console.log('2. Messaging at 200% text on a phone: the primary button wraps');
        await ev(`fetch('/api/board/${TEAM}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-session' }) }).then(r => r.status)`);
        await start(390, 844, true);
        await ev(`document.documentElement.style.fontSize = '32px'; import((window.__coralStatic || '/static/') + 'team_working_mode.js').then(m => m.showTeamWorkingMode('${TEAM}', { page: (document.getElementById('qa-ts-host') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;display:flex;z-index:50;background:var(--bg-primary)' }))) })); true`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .settings-tab[data-section=messaging]')`, 'the tabs', 15000);
        await ev(`document.querySelector('#team-settings-workspace .settings-tab[data-section=messaging]').click(); true`);
        await waitFor(`!!document.querySelector('.xt-primary')`, 'the primary button', 15000);
        const b = await ev(`(() => { const e = document.querySelector('.xt-primary'); const r = e.getBoundingClientRect(); const d = document.getElementById('team-settings-workspace').getBoundingClientRect(); return { text: e.textContent.trim().slice(0, 40), clipped: e.scrollWidth > e.clientWidth + 1, right: Math.round(r.right), dialogRight: Math.round(d.right), lines: Math.round(r.height / parseFloat(getComputedStyle(e).lineHeight || 20)) }; })()`);
        assert.equal(b.clipped, false, 'the label is not cut off: ' + JSON.stringify(b)); assert.ok(b.right <= b.dialogRight + 1, 'and the button stays in the panel: ' + JSON.stringify(b));
        await ev(`document.getElementById('qa-ts-host')?.remove(); document.documentElement.style.fontSize = ''; true`);

        console.log('3. Coral Hub and remote access: the access list has its concise label');
        await start(1280, 900, false);
        await ev(`(async () => { await window.showSettingsModal('network'); return true; })()`);
        assert.equal(await ev(`document.querySelector('label[for="settings-cloud-max-mode"]').textContent.trim()`), 'Access');
        console.log('   ✓');
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
