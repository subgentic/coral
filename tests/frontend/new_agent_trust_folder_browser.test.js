// #26413: trust starts checked, follows folder edits, and respects an explicit untick.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { install: installNA, openNewAgent, stubModels, scenarios } = require('./helpers/new_agent');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    const S = scenarios();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-19216-'));
    const one = path.join(root, 'one'), two = path.join(root, 'two'); fs.mkdirSync(one); fs.mkdirSync(two);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNA(ev); await stubModels(ev);
        await ev(`(() => { window.__posts = []; const R = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname;
            if (o.method === 'POST' && p === '/api/sessions/launch') { window.__posts.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ error: 'stopped by the test' }), { status: 500, headers: { 'Content-Type': 'application/json' } })); }
            return R(u, o); }; return true; })()`);
        const fill = v => ev(`(() => { const i = document.getElementById('launch-dir'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        const open = async dir => {
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); for (const k of Object.keys(localStorage)) if (/recent/i.test(k)) localStorage.removeItem(k); window.__posts.length = 0; true`);
            await openNewAgent(ev, waitFor); await fill(dir);
        };
        const tick = () => ev(`(() => { const t = document.getElementById('launch-agent-trust'), r = document.getElementById('launch-agent-trust-row'); return { there: !!t, shown: !!r && !r.hidden, on: !!t && t.checked, help: r ? r.textContent : '' }; })()`);
        const click = () => ev(`(() => { const t = document.getElementById('launch-agent-trust'); t.click(); return t.checked; })()`);
        const next = () => ev(`(() => { const b = window.__na.find('button', /^(Next|Choose model)$/i); if (b) b.click(); return !!b; })()`);
        const stage = () => ev(`document.getElementById('launch-step-agent').dataset.stage`);
        const launch = async () => {
            for (let i = 0; i < 3 && (await stage()) !== 'agent'; i++) { await next(); await new Promise(r => setTimeout(r, 300)); } // sleep-ok: a step change has no event to wait on in the harness
            await ev(`(() => { const b = window.__na.find('button', /^Launch$/i); if (b) b.click(); return !!b; })()`);
            await waitFor(`window.__posts.length > 0`, 'the launch request', 8000);
            return ev(`window.__posts[0]`);
        };

        await S.run('an existing folder is trusted by default', async () => {
            await open(one);
            await waitFor(`!!document.getElementById('launch-agent-trust-row') && !document.getElementById('launch-agent-trust-row').hidden`, 'the tick', 6000);
            const t = await tick();
            assert.equal(t.on, true, 'on by default: ' + JSON.stringify(t));
            assert.match(t.help, /will be trusted/);
            const b = await launch();
            assert.equal(b.trust_folder, true);
            assert.equal(b.working_dir, one);
        });
        await S.run('another folder keeps trust checked and names the new path', async () => {
            await open(one); await fill(two);
            const t = await tick();
            assert.equal(t.on, true, 'folder changes keep trust on');
            assert.ok(t.help.includes(two));
            const b = await launch();
            assert.equal(b.working_dir, two);
            assert.equal(b.trust_folder, true);
        });
        await S.run('unticking leaves trust to the agent, including after a folder change', async () => {
            await open(one);
            if ((await tick()).on) assert.equal(await click(), false);
            assert.match((await tick()).help, /Unticked/);
            await fill(two);
            assert.equal((await tick()).on, false);
            const b = await launch();
            assert.ok(!('trust_folder' in b), JSON.stringify(b));
            assert.equal(b.working_dir, two);
        });
        S.finish();
    } finally { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} await client.close(); }
})().catch(e => { console.error(e.stack || e.message); process.exit(1); });
