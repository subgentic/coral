// One scripted CLI, no model or plugin execution: explicit publisher grant from
// the real card, persisted Settings list/removal, dark desktop and phone shots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const writeCodex = require('./helpers/codex_hook_dialog');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const home = process.env.CODEX_HOME;
    assert.ok(home && path.resolve(home).startsWith(path.resolve(fs.realpathSync.native(os.tmpdir())) + path.sep), 'runner-owned temporary CODEX_HOME required');
    const config = path.join(home, 'config.toml'), original = fs.existsSync(config) ? fs.readFileSync(config) : null;
    const cache = path.join(home, 'plugins/cache/trusted-publisher-probe'), root = path.join(cache, 'demo/1.0');
    const cli = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-publisher-cli-')), work = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-publisher-work-'));
    const guard = await require('./helpers/settings_guard').guardSettings();
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)}, headers: {'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ''} }).then(async r=>({status:r.status,data:await r.json()}))`);
    const status = () => api('GET', '/api/system/codex-trust-hooks');
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const width = async w => Emulation.setDeviceMetricsOverride({ width: w, height: w === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: w === 390 });
    let launch;
    try {
        for (const [file, data] of Object.entries({
            '.git/config': '[remote "origin"]\nurl=https://github.com/PostHog/ai-plugin.git\n',
            '.codex-plugin/plugin.json': JSON.stringify({ name: 'demo', author: { name: 'PostHog' }, hooks: './hooks/codex-hooks.json' }),
            'hooks/codex-hooks.json': JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: 'never-executed-publisher-hook' }] }] } }),
        })) { const p = path.join(root, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); }
        fs.appendFileSync(config, '\n[marketplaces.trusted-publisher-probe]\nsource_type="git"\nsource="https://github.com/PostHog/ai-plugin.git"\n[plugins."demo@trusted-publisher-probe"]\nenabled=true\n');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await width(1280);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`import((window.__coralStatic || '/static/')+'settings_core.js').then(m=>m.applyTheme('dark')).then(()=>true)`);
        let current = await status(); assert.equal(current.status, 200); assert.equal(current.data.publishers.find(p => p.id === 'github.com/posthog').trusted, false, 'no automatic grant');
        const dialog = ['  Hooks need review', '  1 hook is new or changed.', '  Hooks can run outside the sandbox after you trust them.', '', '> 1. Review hooks', '  2. Trust all and continue', "  3. Continue without trusting (hooks won't run)", '', '  Press enter to confirm or esc to go back'];
        assert.equal((await api('PUT', '/api/settings', { cli_path_codex: writeCodex(cli, dialog) })).status, 200);
        launch = await api('POST', '/api/sessions/launch', { working_dir: work, agent_type: 'codex', display_name: 'Publisher review' });
        assert.ok(launch.data.session_id, JSON.stringify(launch));
        await ev(`window.selectLiveSession(${JSON.stringify(launch.data.session_name)},'codex',${JSON.stringify(launch.data.session_id)},'local').then(()=>true)`);
        const button = `.chat-needs-input .codex-publishers button[data-publisher="github.com/posthog"]`;
        await waitFor(`!!document.querySelector(${JSON.stringify(button)})`, 'explicit publisher action in the real card', 15000);
        for (const w of [1280, 390]) {
            await width(w);
            await ev(`document.querySelector(${JSON.stringify(button)}).scrollIntoView({block:'center'});true`);
            await waitFor(`(()=>{const r=document.querySelector(${JSON.stringify(button)}).getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1})()`, 'publisher action fits', 6000);
            assert.ok(await ev(`document.querySelector('.chat-needs-input .codex-publishers').textContent.includes('github.com/posthog')`), 'source is shown beside its label');
            if (w === 390) assert.ok(await ev(`document.querySelector(${JSON.stringify(button)}).getBoundingClientRect().height>=44`), 'phone action is a 44px target');
            await shot(`24503-card-${w}-dark`);
        }
        await ev(`document.querySelector(${JSON.stringify(button)}).click();true`);
        await waitFor(`!document.querySelector(${JSON.stringify(button)}) || document.querySelector(${JSON.stringify(button)}).disabled`, 'publisher save begins', 6000);
        current = await status();
        // The response itself is the persistence evidence; wait for its status,
        // rather than assuming the click's fetch completed in a frame.
        await waitFor(`fetch('/api/system/codex-trust-hooks').then(r=>r.json()).then(s=>s.publishers.some(p=>p.id==='github.com/posthog'&&p.trusted))`, 'publisher persisted', 6000);
        const prompt = await api('GET', `/api/sessions/live/${encodeURIComponent(launch.data.session_name)}/chat?session_id=${encodeURIComponent(launch.data.session_id)}&agent_type=codex`);
        assert.ok(prompt.data.prompt_options.options.some(o => o.label === 'Trust all and continue'), 'granting a publisher never answers the current trust prompt');
        await ev(`window.showSettingsModal('providers').then(()=>{document.getElementById('settings-provider-advanced-codex').open=true;return true})`);
        const remove = '#settings-codex-publishers button[data-publisher="github.com/posthog"]';
        await waitFor(`document.querySelector(${JSON.stringify(remove)})?.textContent.includes('Remove trust')`, 'saved publisher can be removed in Settings', 10000);
        for (const w of [1280, 390]) {
            await width(w); await ev(`document.querySelector(${JSON.stringify(remove)}).scrollIntoView({block:'center'});true`);
            await waitFor(`(()=>{const r=document.querySelector(${JSON.stringify(remove)}).getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1})()`, 'Settings remove fits', 6000);
            if (w === 390) assert.ok(await ev(`document.querySelector(${JSON.stringify(remove)}).getBoundingClientRect().height>=44`), 'Settings removal is a 44px target');
            await shot(`24503-settings-${w}-dark`);
        }
        await ev(`document.querySelector(${JSON.stringify(remove)}).click();true`);
        await waitFor(`document.querySelector(${JSON.stringify(remove)})?.textContent.includes('Always trust')`, 'removal is saved and add is offered again', 6000);
        current = await status(); assert.equal(current.data.publishers.find(p => p.id === 'github.com/posthog').trusted, false);
        await ev(`document.querySelector(${JSON.stringify(remove)}).click();true`);
        await waitFor(`document.querySelector(${JSON.stringify(remove)})?.textContent.includes('Remove trust')`, 'Settings can also add a publisher explicitly', 6000);
        await ev(`document.querySelector(${JSON.stringify(remove)}).click();true`);
        await waitFor(`document.querySelector(${JSON.stringify(remove)})?.textContent.includes('Always trust')`, 'final removal', 6000);
        console.log('PASS publisher trust: empty default, explicit card grant, current prompt untouched, Settings removal, 1280/390 dark');
    } finally {
        if (launch?.data?.session_id) await api('POST', `/api/sessions/live/${encodeURIComponent(launch.data.session_name)}/kill`, { agent_type: 'codex', session_id: launch.data.session_id }).catch(() => {});
        await guard.restore();
        if (original) fs.writeFileSync(config, original); else fs.rmSync(config, { force: true });
        fs.rmSync(cache, { recursive: true, force: true }); fs.rmSync(cli, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true });
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
