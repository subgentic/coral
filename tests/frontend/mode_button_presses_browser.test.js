// The live Mode button steps once even when the agent's report disagrees with the footer.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

const STUB = `(() => { const R = window.fetch; window.__keys = [];
    window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
        if (/\\/api\\/sessions\\/live\\/[^/]+\\/keys$/.test(url.pathname) && (o.method || 'GET').toUpperCase() === 'POST') { window.__keys.push(JSON.parse(o.body).keys); return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })); }
        return R(u, o); };
    window.__m.add('mp-claude', 'C', 3, { sleeping: false, agent_type: 'claude' }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`;

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`localStorage.clear(); true`);
        await ev(STUB);
        await select('mp-claude');
        const situation = (footer, reported) => ev(`(() => { const el = document.getElementById('pane-capture'); el.dataset.captureState = 'ok'; el.textContent = ${JSON.stringify(footer)}; T.state.currentSession.live_permission_mode = ${JSON.stringify(reported)}; window.__keys.length = 0; return true; })()`);
        const press = async () => {
            await ev(`document.getElementById('btn-mode-toggle').click(); true`);
            await waitFor(`window.__keys.length > 0`, 'Mode sends a key');
            assert.deepEqual(await ev(`window.__keys.slice()`), [['BTab']]);
        };
        await situation('❯ \n  ⏸ plan mode on (shift+tab to cycle)', 'default');
        await press();
        await situation('❯ \n  ⏸ manual mode on (shift+tab to cycle)', 'plan');
        await press();
        for (const reported of ['default', 'plan', 'auto', 'acceptEdits']) {
            await situation('> a screen with no mode line at all', reported);
            await press();
        }
        await situation('', 'default');
        await press();
        console.log('PASS Mode sends a single Shift+Tab regardless of the reported mode');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
