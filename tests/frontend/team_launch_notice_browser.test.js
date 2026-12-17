// Task #27315 (design #27149, step 6): a team an Orchestrator's seat started is one Needs you notice (not a question): who started it, its agents and full folder, Open and Dismiss. The new team's
// settings say "Started by". The two reads are stood in for: a linked launch needs a real Orchestrator agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const FOLDER = '/Users/someone/projects/a-rather-long-folder-name/documentation-site/and-its-generated-pages';
const NOTICE = { kind: 'team_launch', id: 'team_launch:child-1:2026-01-01', team: 'child-1', from: 'Docs', line: 'Lead on Alpha started the team Docs (3 agents) and linked them', detail: `Folder: ${FOLDER} (another team already works here)`, at: new Date().toISOString() };
const STUB = `(() => { const real = window.fetch; window.fetch = function (u, o) { const url = String(u && u.url || u);
    if (url.includes('/api/needs-you?kind=team_launch')) return Promise.resolve(new Response(JSON.stringify({ items: [${JSON.stringify(NOTICE)}], count: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    return real.apply(this, arguments); }; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`localStorage.removeItem('coral-team-launch-dismissed:' + ${JSON.stringify(NOTICE.id)}); window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            const CARD = `document.querySelector('[data-team-launch]')`;
            await waitFor(`!!${CARD} && ${CARD}.getClientRects().length > 0`, `${width}: the new team notice in Needs you`, 15000);
            await ev(framesJs(3));
            const got = await ev(`(() => { const c = ${CARD}, a = c.querySelector('a'), b = c.querySelector('button'), r = c.getBoundingClientRect();
                return { text: c.textContent, href: a.getAttribute('href'), label: a.getAttribute('aria-label'), dismiss: b.textContent, over: c.scrollWidth - c.clientWidth, right: r.right - innerWidth, tap: Math.min(a.getBoundingClientRect().height, b.getBoundingClientRect().height) }; })()`);
            await shot(`team-launch-notice-${width}`);
            for (const words of ['New team started', NOTICE.line, FOLDER, 'another team already works here']) if (!got.text.includes(words)) problems.push(`${width}: the notice does not say "${words}"`);
            if (!/child-1/.test(got.href) || got.label !== 'Open Docs team page') problems.push(`${width}: Open leads to ${got.href} as "${got.label}"`);
            if (got.over > 1 || got.right > 1) problems.push(`${width}: the notice runs off the side (${got.over}, ${got.right})`);
            if (mobile && got.tap < 44) problems.push(`${width}: a ${got.tap}px target`);
            await ev(`${CARD}.querySelector('button').click(); true`);
            await waitFor(`!${CARD}`, `${width}: Dismiss takes the notice away`, 5000);
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS a new linked team is one Needs you notice with Open and Dismiss, at 1280 and 390');
    } finally { try { await client.close(); } catch { /* closing */ } }
})().catch(e => { console.error(e.message || e); process.exit(1); });
