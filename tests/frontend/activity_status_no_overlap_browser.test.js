// Activity: the status pill ("UI/UX asked you to review", "UI/UX saved a new version of") never draws over the row's avatar, team link or time (task #22766, the Operator's
// "Activity inline hover is covering content"): at 1280, 1024 (a narrow desktop), 390 and 200% text, on every row at once. Drives Chrome over CDP; the record is stubbed (/api/activity).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const hex = c => c.repeat(64), min = n => new Date(Date.now() - n * 60000).toISOString();
const actions = [
    { id: 4, team: 'coral-go-team', at: min(10), action: 'file_review', item_kind: 'file', item_id: hex('a'), version: hex('a'), title: 'inbox-mock-v4.html', asker: 'UI/UX', note: '' },
    { id: 3, team: 'coral-go-team', at: min(20), action: 'file_version', item_kind: 'file', item_id: hex('b'), version: hex('b'), title: 'tasks-tab-shots.html', asker: 'UI/UX', note: '' },
    { id: 2, team: 'coral-go-team', at: min(30), action: 'file_review', item_kind: 'file', item_id: hex('c'), version: hex('c'), title: 'saved-mock.html', asker: 'Frontend Developer Three', note: '' },
    { id: 1, team: 'coral-go-team', at: min(40), action: 'approve', item_kind: 'file', item_id: hex('d'), version: hex('d'), title: 'plan.md', asker: 'API Builder', note: '' },
];
const T = '#group-table-view';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const failures = [];
        for (const [w, h, mobile, text] of [[1280, 800, false, ''], [1024, 800, false, ''], [1280, 800, false, '32px'], [390, 844, true, '']]) for (const theme of ['dark', 'light']) {
            const at = `${w}${text ? ' @200%' : ''} ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { window.T.state.settings = { ...window.T.state.settings, inbox_welcome: 'off' }; document.documentElement.setAttribute('data-theme', '${theme}'); document.documentElement.style.fontSize = '${text}'; const real = window.fetch;
                window.fetch = (u, o) => { const path = new URL(String(u), location.href).pathname; if (path === '/api/activity') return Promise.resolve(new Response(JSON.stringify({ actions: ${JSON.stringify(actions)}, check: { intact: true, rows: ${actions.length} } }), { status: 200, headers: { 'content-type': 'application/json' } })); return real(u, o); };
                window.switchNavTab('hub-inbox'); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('activity')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .al-row.ir-row').length >= ${actions.length}`, `${at}the rows`, 10000);
            await ev(framesJs(3));
            const hits = await ev(`(() => { const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; const out = [];
                for (const r of document.querySelectorAll('${T} .al-row.ir-row')) { const s = r.querySelector('.ir-status'); if (!vis(s) || !s.textContent.trim()) continue; const sr = s.getBoundingClientRect(), tr = [...s.querySelectorAll('.chip')].map(c => c.getBoundingClientRect()).filter(x => x.width > 1); // the pill's own (clipped) box: a cut text is not over anything
                    for (const sel of ['.ir-agent', '.ir-team', '.ir-time']) { const o = r.querySelector(sel); if (!vis(o)) continue; const b = o.getBoundingClientRect(); for (const q of [sr, ...tr]) if (q.left < b.right - 1 && q.right > b.left + 1 && q.top < b.bottom - 1 && q.bottom > b.top + 1) { out.push(s.textContent.trim() + ' covers ' + sel + ' (' + Math.round(q.left) + '-' + Math.round(q.right) + ' vs ' + Math.round(b.left) + '-' + Math.round(b.right) + ')'); break; } } }
                return out; })()`);
            if (hits.length) failures.push(at + hits.join('; ')); else console.log(`PASS ${at}no status pill over the avatar, team or time`);
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), true, `${at}no sideways scroll`);
            if (process.env.CORAL_SCREENSHOT_DIR) require('node:fs').writeFileSync(require('node:path').join(process.env.CORAL_SCREENSHOT_DIR, `activity-status-${w}${text ? '-200' : ''}-${theme}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
        }
        assert.deepEqual(failures, []);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
