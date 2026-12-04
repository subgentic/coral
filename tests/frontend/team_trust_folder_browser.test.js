// New team trusts the folder (#11889, the Operator's decision, Security's conditions): a folder Coral makes says "Coral will start these agents in this folder and try to record trust in their existing settings. Agents may still ask; you can answer together in Needs you."; an existing folder shows
// a "Trust this folder" switch, off, that names the path, and only a ticked one sends trust_folder. Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { fillFirstTask } = require('./helpers/first_task');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { window.__teamLaunches = [];
            const real = window.fetch; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href), m = o.method || 'GET';
                if (p.pathname === '/api/sessions/launch-team' && m === 'POST') { window.__teamLaunches.push(JSON.parse(o.body)); return json({ agents: [{ name: 'A', session_id: 's' }], ...(window.__trustAnswer ? { trust_folder: window.__trustAnswer } : {}) }); }
                if (p.pathname === '/api/filesystem/trust-probe') {
                    window.__probePath = p.searchParams.get('path');
                    const body = window.__probeMode === 'refused' ? { checked: false, refused: 'Coral does not trust a shared or shallow folder, or one that other people on this computer can write into, from here. Each agent will ask about the folder when it starts. To have Coral trust it for them, pick a project folder inside your home folder instead.' } : window.__probeMode === 'clean' ? { checked:true, files:{'.claude/settings.json':false,'.claude/settings.local.json':false,'.mcp.json':false,'.codex/config.toml':false} }
                        : window.__probeMode === 'mcp' ? { checked:true, files:{'.claude/settings.json':false,'.claude/settings.local.json':false,'.mcp.json':true,'.codex/config.toml':false} } : window.__probeMode === 'config' ? { checked:true, files:{'.claude/settings.json':true,'.claude/settings.local.json':false,'.mcp.json':false,'.codex/config.toml':false} } : {checked:false};
                    if(window.__probeMode==='hold') return new Promise(resolve=>{window.__trustProbeRelease=()=>resolve(Response.json({checked:true,files:{'.claude/settings.json':false,'.claude/settings.local.json':false,'.mcp.json':false,'.codex/config.toml':false}}));});
                    return json(body);
                }
                if (p.pathname === '/api/filesystem/list') { window.__listed = (window.__listed || 0) + 1; const q = p.searchParams.get('path') || ''; return ((q === '/home/p/Coral/exists' && !window.__hideExists) || q.startsWith('/home/p/Code/')) ? json({ entries: [] }) : json({ error: 'not found' }, 404); } // the folders the cases call existing (Code/...) are found: Next checks the folder first and goes on only when it is found (#14437, acfb782ec)
                if (p.pathname === '/api/board/projects') return json([]);
                return real(u, o); };
            await window.showLaunchModal(); window.hideLaunchModal(); })(); true`);
        const named = () => ev(`{ const n = document.getElementById('team-board-name'); const want = 'trust-' + (window.__teamLaunches.length + 1); if (n.value !== want) { n.value = want; n.dispatchEvent(new Event('input', { bubbles: true })); } } true`);
        const open = async () => {
            await ev(`window.showLaunchModal(); window._selectLaunchType('team'); true`);
            await waitFor(`!!document.getElementById('launch-step-team') && getComputedStyle(document.getElementById('launch-step-team')).display !== 'none' && document.querySelectorAll('#team-template-select option').length > 1`, 'the team step');
            await named(); // the team's name first: a folder Coral suggested follows the name (acfb782ec), so the name set after the folder would replace it (#14437)
        };
        const setDir = async (value, suggested) => {
            const before = await ev(`window.__listed || 0`);
            await ev(`{ const d = document.getElementById('launch-team-dir'); d.value = ${JSON.stringify(value)}; ${suggested ? `d.dataset.suggested = ${JSON.stringify(value)};` : `delete d.dataset.suggested;`} d.dispatchEvent(new Event('input', { bubbles: true })); } true`);
            if (suggested) await waitFor(`(window.__listed || 0) > ${before}`, 'the folder was looked up');
            await ev(`new Promise(r => setTimeout(r, 120))`); // sleep-ok: the answer is applied in the next task
        };
        const rowHidden = id => ev(`(document.getElementById(${JSON.stringify(id)}) || document.getElementById('launch-team-trust-line'))?.closest('.sv-row')?.hidden`);
        const visible = id => ev(`{ const r = document.getElementById(${JSON.stringify(id)})?.closest('.sv-row'); !!r && !r.hidden }`);
        const go = async () => {
            await named();
            await ev(`document.querySelector('#launch-team-next').click(); true`);
            await ev(`document.querySelector('#launch-team-next').click(); true`);
            await fillFirstTask(ev);
            const before = await ev(`window.__teamLaunches.length`);
            await ev(`document.querySelector('#launch-team-go').click(); true`);
            await waitFor(`window.__teamLaunches.length === ${before + 1}`, 'the launch request');
            return ev(`window.__teamLaunches[window.__teamLaunches.length - 1]`);
        };

        const line = () => ev(`document.getElementById('launch-team-trust-line')?.textContent`);
        // task #24302 (the Operator's mock v6): there is no Trust switch. Choosing the folder is the trust: a folder Coral makes, or a project the person picks (a recent folder, Browse, a typed path), launches trusted; the one plain line says what agents can do there.
        const chosenDir = (value) => ev(`{ const d = document.getElementById('launch-team-dir'); d.dataset.whereMode = 'existing'; delete d.dataset.suggested; d.value = ${JSON.stringify(value)}; d.dataset.trustChosen = ${JSON.stringify(value)}; d.dispatchEvent(new Event('input', { bubbles: true })); d.dispatchEvent(new Event('change', { bubbles: true })); true }`);

        const chosenClean = async dir => { await ev(`window.__probeMode='clean'; window.__probePath=''; true`); await chosenDir(dir); await waitFor(`window.__probePath === ${JSON.stringify(dir)}`, 'the folder was probed'); await ev(`new Promise(r => setTimeout(r, 150))`); }; // sleep-ok: the clean answer is applied in the next task

        console.log('A folder Coral makes says what agents can do there, and has no switch');
        await open(); await setDir('/home/p/Coral/proj', true);
        assert.equal(await visible('launch-team-trust-line'), true, 'the line shows');
        assert.equal(await line(), 'Agents can run commands and change files in this folder.');
        assert.equal(await ev(`!!document.getElementById('launch-team-trust')`), false, 'there is no Trust switch in the dialog');
        let sent = await go();
        assert.equal(sent.create_dir, true); assert.equal(sent.trust_folder, undefined, 'the made folder is trusted by the server, not asked for');
        await ev(`window.hideLaunchModal(); true`);

        console.log('A project the person chooses is trusted: trust_folder is sent, with no tick');
        await open(); await ev(`window.__probeMode='clean'; window.__probePath=''; true`); await chosenDir('/home/p/Code/app');
        assert.equal(await visible('launch-team-trust-line'), true);
        await waitFor(`window.__probePath === '/home/p/Code/app'`, 'the folder was probed'); await ev(`new Promise(r => setTimeout(r, 150))`); // sleep-ok: the clean answer is applied in the next task
        sent = await go();
        assert.equal(sent.trust_folder, true, 'choosing the folder is the trust'); assert.equal(sent.create_dir, undefined);
        await ev(`window.hideLaunchModal(); true`);

        console.log('A suggested folder that is already there is a folder the person did not choose: nothing is trusted');
        await open(); await setDir('/home/p/Coral/exists', true);
        sent = await go();
        assert.equal(sent.trust_folder, undefined, 'not chosen, not trusted');
        await ev(`window.hideLaunchModal(); true`);

        console.log('Choosing another folder replaces the first: only the folder in the field is trusted');
        await open(); await chosenDir('/home/p/Code/app');
        await setDir('/home/p/Coral/proj2', true);
        sent = await go();
        assert.equal(sent.trust_folder, undefined, 'a choice for another folder is not sent'); assert.equal(sent.create_dir, true);
        await ev(`window.hideLaunchModal(); true`);

        // #12338: what Coral did not do is said, in the server's own words, when the launch answers (a folder in /tmp is refused by design; nothing said so)
        console.log('A trust the server refused is said after the launch');
        await open(); await chosenClean('/home/p/Code/app');
        await ev(`window.__trustAnswer = { path: '/home/p/Code/app', trusted: [], refused: 'a folder in a shared place (/private/tmp) is never trusted: anyone on the computer can write into it' }; true`);
        sent = await go();
        assert.equal(sent.trust_folder, true);
        await waitFor(`[...document.querySelectorAll('.toast-message')].some(t => /Trust this folder was not applied: a folder in a shared place/.test(t.textContent))`, 'the refusal said in a toast');
        // #12532: no settings file yet is a first-time user, not an error: plain guidance, and not a red toast
        await ev(`window.__trustAnswer = { path: '/home/p/Code/app', trusted: ['codex'], no_settings: ['claude'], not: { claude: 'the agent\\'s settings file is not there yet' } }; window.hideLaunchModal(); true`);
        await open(); await chosenClean('/home/p/Code/app');
        await go();
        await waitFor(`[...document.querySelectorAll('.toast-message')].some(t => /Claude has no settings file on this computer yet/.test(t.textContent))`, 'the first-time guidance in a toast');
        const guide = await ev(`(() => { const t = [...document.querySelectorAll('.toast')].find(x => /has no settings file/.test(x.textContent)); return t ? { error: t.classList.contains('error'), text: t.textContent } : null; })()`);
        assert.equal(guide.error, false, 'guidance, not an error toast');
        assert.match(guide.text, /normal/, 'it says this is normal');
        assert.match(guide.text, /agent's chat/, 'it says what to do, from the chat');
        assert.doesNotMatch(guide.text, /terminal|was not applied/i, 'no terminal to go to, and not worded as a failure');
        await ev(`window.__trustAnswer = { path: '/home/p/Code/app', trusted: ['codex'], failed: { claude: 'the agent\\'s settings file is a link' }, not: { claude: 'the agent\\'s settings file is a link' } }; window.hideLaunchModal(); true`);
        await open(); await chosenClean('/home/p/Code/app');
        await go();
        await waitFor(`[...document.querySelectorAll('.toast-message')].some(t => /Trust this folder was not applied for claude: the agent's settings file is a link/.test(t.textContent))`, 'a real failure for one agent type is still said in a toast');
        await ev(`window.__trustAnswer = null; window.hideLaunchModal(); true`);

        console.log('A folder with its own settings or tools is not trusted (Security MUST, task #24302): the line says each agent asks, and no trust is sent');
        for (const [mode, dir, what] of [['config', '/home/p/Code/config', 'settings.json'], ['mcp', '/home/p/Code/mcp', '.mcp.json']]) {
            await open(); await ev(`window.__probeMode='${mode}'; window.__probePath=''; true`); await chosenDir(dir);
            await waitFor(`/Each agent will ask before it uses this folder's own settings and tools/.test(document.getElementById('launch-team-trust-line')?.textContent || '')`, 'the line says each agent asks (' + what + ')');
            sent = await go(); assert.equal(sent.trust_folder, undefined, what + ' folder sends no trust opt-in');
            await ev(`window.__probeMode=''; window.hideLaunchModal(); true`);
        }

        console.log('A probe that failed or timed out is not trusted either');
        await open(); await ev(`window.__probeMode=''; window.__probePath=''; true`); await chosenDir('/home/p/Code/failed');
        await waitFor(`/Each agent will ask before it uses this folder's own settings and tools/.test(document.getElementById('launch-team-trust-line')?.textContent || '')`, 'the line says each agent asks (failed probe)');
        sent = await go(); assert.equal(sent.trust_folder, undefined, 'a failed probe sends no trust opt-in');
        await ev(`window.hideLaunchModal(); true`);

        console.log('A quick Launch before the probe has answered sends no trust');
        await open(); await ev(`window.__probeMode='hold'; window.__probePath=''; true`); await chosenDir('/home/p/Code/quick');
        await waitFor(`window.__probePath === '/home/p/Code/quick'`, 'the probe is asked and held');
        sent = await go(); assert.equal(sent.trust_folder, undefined, 'a Launch before the probe answers sends no trust opt-in');
        await ev(`window.__trustProbeRelease && window.__trustProbeRelease(); window.__probeMode=''; window.hideLaunchModal(); true`);

        console.log('A folder the server would refuse (a shared place) sends no trust, and is never asked for (#15091)');
        await open(); await ev(`window.__probeMode='refused'; window.__probePath=''; true`); await chosenDir('/private/tmp/notes-app');
        await waitFor(`window.__probePath === '/private/tmp/notes-app'`, 'the folder was probed');
        await ev(`new Promise(r => setTimeout(r, 150))`); // sleep-ok: the refusal is applied in the next task
        sent = await go(); assert.equal(sent.trust_folder, undefined, 'a refused folder sends no trust opt-in');
        await ev(`window.hideLaunchModal(); window.__probeMode=''; true`);

        console.log('A folder only a script typed, or a remembered Settings folder, is not a choice: nothing is trusted');
        await open(); await ev(`window.__probeMode='clean'; window.__probePath=''; true`);
        await setDir('/home/p/Code/scripted', false);
        await ev(`new Promise(resolve=>setTimeout(resolve,650))`); // sleep-ok: negative authorization assertion must outlast the 400 ms trust debounce
        assert.equal(await ev(`window.__probePath`), '', 'a scripted folder never requests trust advice');
        sent = await go(); assert.equal(sent.trust_folder, undefined, 'scripted input sends no trust opt-in');
        await ev(`window.hideLaunchModal();true`);
        await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{window.__oldTrustDefault=state.settings.default_working_dir;state.settings.default_working_dir='/home/p/Code/remembered';window.__probeMode='clean';window.__probePath='';})`);
        await open();
        await waitFor(`document.getElementById('launch-team-dir').value==='/home/p/Code/remembered'`,'remembered Settings folder is restored');
        await ev(`document.getElementById('launch-team-dir').dispatchEvent(new Event('input',{bubbles:true}));true`);
        await ev(`new Promise(resolve=>setTimeout(resolve,650))`); // sleep-ok: the remembered-folder refusal must survive the deferred check
        assert.equal(await ev(`window.__probePath`),'','a remembered folder is not treated as a new folder choice');
        sent = await go(); assert.equal(sent.trust_folder,undefined,'remembered folder sends no trust opt-in');
        await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{if(window.__oldTrustDefault===undefined)delete state.settings.default_working_dir;else state.settings.default_working_dir=window.__oldTrustDefault;window.hideLaunchModal();})`);

    } finally { await removeBoards(ev, Array.from({ length: 20 }, (_, i) => 'trust-' + (i + 1))); await client.close(); }
    console.log('team_trust_folder_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
