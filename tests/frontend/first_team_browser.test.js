// Launch your first team (#23922, mock #23885 v6): on a new install Needs you holds one card, which says what Coral found (a provider, two, none with how to install, one not signed in) and launches demo-team with
// no field and no question. The provider answers are the page's stubs; the launch in the last pass is real, against the isolated server and its stand-in CLI: one click, nothing typed, the Orchestrator's chat
// with the three suggestions, and the guide as the one item left. At 1280 and 390 px.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { coralReady } = require('./helpers/wait');
const { removeBoards, removeTeams } = require('./helpers/board_cleanup');

const GREETING = ['Hi, I\'m the Orchestrator of your team. Tell me what you want to make and I get it done with you.', 'What do you want to work on first?']; // first_team.js GREETING
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const settingsGuard = await require('./helpers/settings_guard').guardSettings();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const card = `document.querySelector('#group-table-view .first-team')`;
    const text = () => ev(`(${card})?.innerText || ''`);
    let started = [], mockPath, introDir;
    try {
        await Page.enable(); const preload = await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            // a new install's page state, with the providers this computer "has" answered here; each state loads the page afresh, as the card's first look does
            const load = async cli => {
                await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, process.env.CORAL_TEST_URL + '/');
                await coralReady(ev); await install();
                await ev(`window.__cli = ${JSON.stringify(cli)}; window.__posts = []; window.__puts = []; window.__realFetch = window.fetch; window.fetch = (u, o) => { const s = String(u), json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }));
                    const m = s.match(/\\/api\\/system\\/cli-check\\?type=(\\w+)(.*)$/);
                    if (m) { const c = window.__cli[m[1]]; if (!c) return json({ found: false, supported: false, install_command: m[1] === 'claude' ? 'npm install -g @anthropic-ai/claude-code' : m[1] === 'codex' ? 'npm install -g @openai/codex' : '' }); return json({ found: true, supported: true, ...(m[2].includes('signin=1') ? { signed_in: c !== 'out' } : {}) }); }
                    if (s.includes('/api/system/cli-signin')) { window.__posts.push(s.slice(s.indexOf('/api/'))); return json({ started: true }); }
                    if (s.includes('/api/sessions/launch-team') && window.__fakeLaunch) { window.__posts.push(s.slice(s.indexOf('/api/'))); window.__launched = JSON.parse(o.body); return json({ ok: false, error: 'Stopped here by the test.' }); }
                    if (s.includes('/api/board/projects')) return json([]);
                    if (s.includes('/api/settings') && o && o.method === 'PUT') { window.__puts.push(JSON.parse(o.body)); return json({ ok: true }); }
                    return window.__realFetch(u, o); }; window.__fakeLaunch = true;
                    T.state.settings = { ...T.state.settings, inbox_welcome: 'on', inbox_welcome_setup: 'on', inbox_welcome_done: '', inbox_first_team: 'on' }; T.state.liveSessions = []; T.state.servers = []; true`);
                await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
                await waitFor(`!!${card} && !(${card}).querySelector('[data-state="checking"]')`, `${tag}: the card with its answer`, 10000);
            };
            const button = label => ev(`(() => { const b = [...(${card}).querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);

            // found: the one item, and nothing around it
            await load({ claude: 'in' });
            check(/Launch your first team\s+A team is a group of AI agents that work together on this computer\. You talk to one of them, the Orchestrator, and it brings in the others\.\s+Launch your first team\s+✓\s*Claude Code found on this computer\.\s+Coral makes a new folder for the team, .*Coral[\/\\]demo-team\. You can change all of this later\./.test(await text()), `${tag}: the card's words: ` + await text());
            check(await ev(`!document.querySelector('#group-table-view .nl-row') && ![...document.querySelectorAll('#group-table-view .gt-toolbar, #group-table-view .list-bar, #group-table-view .view-tabs')].some(e => e.getClientRects().length)`), `${tag}: no toolbar, tabs or list over the one item`);
            check(await ev(`!document.querySelector('#group-table-view .group-table-head')`), `${tag}: no page heading above the card (the mock has none)`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent.trim() === '1'`, `${tag}: the Inbox counts one`, 8000);
            check(await ev(`(() => { const a = document.getElementById('alerts-offer-banner') || document.querySelector('.alerts-offer-banner'); return !a || !a.getClientRects().length; })()`), `${tag}: no alerts offer yet`);
            check(await ev(`document.documentElement.scrollWidth <= window.innerWidth`), `${tag}: nothing scrolls sideways`);
            if (mobile) check(await ev(`(() => { const c = ${card}, b = c.querySelector('.first-team-go').getBoundingClientRect(); return b.height >= 44 && b.width >= c.clientWidth - 48; })()`), `${tag}: a full-width button`);
            { // the approved v6 card (Codex Designer F1/F2): its width, padding, type sizes, button height and colours
                const g = await ev(`(() => { const c = ${card}, cs = x => getComputedStyle(x), r = c.getBoundingClientRect(), b = c.querySelector('.first-team-go'), br = b.getBoundingClientRect(); return { w: Math.round(r.width), pad: cs(c).paddingLeft, title: cs(c.querySelector('.first-team-title')).fontSize, body: cs(c.querySelector('.first-team-what')).fontSize, bh: Math.round(br.height), bbg: cs(b).backgroundColor, bfg: cs(b).color, card: cs(c).backgroundColor, left: Math.round(r.left) }; })()`);
                check(g.title === '18px' && g.body === '14px', `${tag}: 18px title and 14px text as the mock: ` + JSON.stringify(g));
                check(mobile ? g.pad === '14px' && g.bh >= 44 && g.w >= 350 : g.pad === '20px' && g.bh === 40 && g.w === 560, `${tag}: the mock's padding, button height and width: ` + JSON.stringify(g));
                const light = await ev(`document.documentElement.getAttribute('data-theme') === 'light'`);
                check(light ? g.bbg === 'rgb(11, 87, 208)' && g.bfg === 'rgb(255, 255, 255)' && g.card === 'rgb(255, 255, 255)' : g.bbg === 'rgb(138, 180, 248)' && g.bfg === 'rgb(11, 22, 38)' && g.card === 'rgb(27, 28, 33)', `${tag}: the ${light ? 'light' : 'dark'} theme's own card and button colours: ` + JSON.stringify(g));
                if (mobile) check(g.w === 362 && g.left === 14, `${tag}: 362 px wide with the 14 px inset as the mock: ` + JSON.stringify(g));
            }
            await shot(`first-team-found-${w}`);
            await button('Launch your first team');
            await waitFor(`window.__launched && /Stopped here by the test\./.test((${card}).querySelector('[role=alert]')?.textContent || '')`, `${tag}: a refused launch says why and leaves the button`, 8000);
            const sent = await ev(`window.__launched`);
            check(sent.board_name === 'demo-team' && /Coral[\/\\]demo-team$/.test(sent.working_dir) && sent.create_dir === true && sent.agent_type === 'claude' && sent.agents.length === 1 && sent.agents[0].name === 'Orchestrator' && sent.agents[0].permission_mode === 'default', `${tag}: the team that is launched: ` + JSON.stringify(sent));
            check(JSON.stringify(Object.keys(sent).sort()) === JSON.stringify(['agent_type', 'agents', 'board_name', 'create_dir', 'working_dir']) && JSON.stringify(Object.keys(sent.agents[0]).sort()) === JSON.stringify(['agent_type', 'name', 'permission_mode', 'prompt']), `${tag}: no capabilities, model or flag is sent`);
            check(await ev(`!window.__posts.some(p => p.includes('launch-disclosure'))`), `${tag}: nothing acknowledges the notice`);

            // two found
            await load({ claude: 'in', codex: 'in' });
            check(/Claude Code and Codex found\./.test(await text()) && !/The team starts on/.test(await text()), `${tag}: two found: ` + await text());
            const radios = () => ev(`JSON.stringify([...(${card}).querySelectorAll('[role=radiogroup] [role=radio]')].map(b => [b.textContent, b.getAttribute('aria-checked'), Math.round(b.getBoundingClientRect().height), Math.round(b.getBoundingClientRect().width)]))`).then(JSON.parse);
            let rs = await radios();
            check(rs.length === 2 && rs[0][0] === 'Claude Code' && rs[0][1] === 'true' && rs[1][0] === 'Codex' && rs[1][1] === 'false' && rs.every(r => r[2] >= (mobile ? 44 : 30)), `${tag}: "Starts on" offers Claude Code (chosen) and Codex: ` + JSON.stringify(rs));
            check(await ev(`(() => { const c = ${card}, g = c.querySelector('.first-team-starts').getBoundingClientRect(), b = c.querySelector('.first-team-go').getBoundingClientRect(); return g.bottom <= b.top && g.right <= c.getBoundingClientRect().right && getComputedStyle(c.querySelector('.first-team-go')).fontSize === '14px'; })()`), `${tag}: the choice sits above Launch inside the card, the button keeps its size`);
            await shot(`first-team-choose-${w}`);
            const key = k => ev(`(${card}).querySelector('[role=radiogroup] [role=radio][aria-checked=true]').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); true`);
            await key('ArrowRight');
            check(JSON.stringify((await radios()).map(r => r[1])) === '["false","true"]' && await ev(`document.activeElement.textContent === 'Codex'`), `${tag}: ArrowRight moves the choice to Codex and the focus with it`);
            await key('ArrowRight');
            check(JSON.stringify((await radios()).map(r => r[1])) === '["true","false"]', `${tag}: it wraps round to Claude Code`);
            await key('End'); await key('Home'); await key('ArrowLeft');
            check(JSON.stringify((await radios()).map(r => r[1])) === '["false","true"]', `${tag}: Home, End and ArrowLeft move it too`);
            check(JSON.stringify((await radios()).map(r => r[1])) === '["false","true"]', `${tag}: picking Codex chooses it`);
            await button('Launch your first team');
            await waitFor(`window.__launched && window.__launched.agent_type === 'codex'`, `${tag}: Launch starts the team on the chosen Codex`, 8000);
            const onCodex = await ev(`window.__launched`);
            check(onCodex.agents.length === 1 && onCodex.agents[0].agent_type === 'codex' && JSON.stringify(onCodex.agents[0].flags) === JSON.stringify(['--permission-mode', 'acceptEdits']) && onCodex.agents[0].permission_mode === 'default', `${tag}: the member is Codex, with its mode that asks: ` + JSON.stringify(onCodex.agents[0]));
            await load({ claude: 'in', codex: 'in' });
            await button('Codex'); await button('Claude Code');
            await button('Launch your first team');
            await waitFor(`window.__launched && window.__launched.agent_type === 'claude'`, `${tag}: choosing Claude Code again starts it on Claude Code`, 8000);
            check((await ev(`window.__launched`)).agents[0].agent_type === 'claude' && !(await ev(`window.__launched`)).agents[0].flags, `${tag}: the member is Claude Code, with no flags`);
            await load({ claude: 'in', codex: 'in' });
            // three ready: the choice still fits the card
            await load({ claude: 'in', codex: 'in', agy: 'in' });
            check(await ev(`(() => { const c = ${card}, g = c.querySelector('[role=radiogroup]'), r = g.getBoundingClientRect(), cr = c.getBoundingClientRect(); return g.querySelectorAll('[role=radio]').length === 3 && r.left >= cr.left && r.right <= cr.right && g.scrollWidth <= g.clientWidth + 1; })()`), `${tag}: three providers ready: the three radios fit inside the card`);
            await shot(`first-team-choose-three-${w}`);
            // only Codex
            await load({ codex: 'in' });
            check(/Codex found on this computer\./.test(await text()), `${tag}: Codex alone: ` + await text());
            await button('Launch your first team');
            await waitFor(`window.__launched && window.__launched.agent_type === 'codex' && JSON.stringify(window.__launched.agents[0].flags) === JSON.stringify(['--permission-mode', 'acceptEdits'])`, `${tag}: it launches on Codex, in the mode that asks ("default" is unattended there)`, 8000);

            // none: how to install, and Check again finds it
            await load({});
            const none = await text();
            check(/Coral did not find Claude Code or Codex on this computer/.test(none) && /npm install -g @anthropic-ai\/claude-code/.test(none) && /npm install -g @openai\/codex/.test(none) && /Run claude once and sign in/.test(none) && /Settings > Providers/.test(none), `${tag}: none found: ` + none);
            check(await ev(`(${card}).querySelector('.first-team-go').disabled`), `${tag}: the launch button waits for a provider`);
            check(await ev(`document.documentElement.scrollWidth <= window.innerWidth`), `${tag}: the install steps do not scroll sideways`);
            check(await ev(`(() => { const row = (${card}).querySelector('.first-team-command'), code = row.querySelector('code'), copy = row.querySelector('button'), cr = code.getBoundingClientRect(), br = copy.getBoundingClientRect(); const oneLine = cr.height < 36; return oneLine && (${mobile} ? br.top >= cr.bottom && br.height >= 44 : br.left >= cr.right - 1) && getComputedStyle((${card}).querySelector('.first-team-steps')).borderTopWidth === '1px'; })()`), `${tag}: the install command on one line, Copy below it on a phone, a rule before the steps`);
            await shot(`first-team-none-${w}`);
            await ev(`window.__cli = { claude: 'in' }; true`);
            await button('Check again');
            await waitFor(`/Claude Code found on this computer/.test((${card}).textContent) && !(${card}).querySelector('.first-team-go').disabled`, `${tag}: Check again finds it`, 8000);

            // installed, not signed in: one button opens the sign-in, and the team launches when it is done
            await load({ claude: 'out' });
            const out = await text();
            check(/Claude Code is installed but not signed in\. It has its own sign-in, apart from the Claude desktop app\.\s+Sign in to Claude Code\s+A terminal opens here with the sign-in link\. When you finish, your team launches\./.test(out), `${tag}: not signed in: ` + out);
            await shot(`first-team-signin-${w}`);
            await button('Sign in to Claude Code');
            await waitFor(`window.__posts.includes('/api/system/cli-signin?type=claude&terminal=1')`, `${tag}: the sign-in is asked for in a terminal`, 5000);
            check(await ev(`!window.__launched`), `${tag}: nothing launches before the sign-in is done`);
            await ev(`window.__cli = { claude: 'in' }; true`);
            await waitFor(`!!window.__launched`, `${tag}: signed in, the team launches by itself`, 12000);
            await ev(`window.fetch = window.__realFetch; true`);

            // an install that has run before: no setting, no card
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await coralReady(ev);
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelector('#group-table-view')?.textContent.length > 0`, `${tag}: Needs you drawn`, 8000);
            check(await ev(`!${card}`), `${tag}: an existing install never sees the card`);
        }

        // the real thing: one click, nothing typed, and the Orchestrator's chat. The harness's mocked agent list goes: this one is the server's own
        await Page.removeScriptToEvaluateOnNewDocument(preload);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, process.env.CORAL_TEST_URL + '/'); await coralReady(ev);
        await ev(`import(${S} + 'state.js').then(m => { window.T = { state: m.state }; return true; })`);
        await ev(`window.__realFetch = window.fetch; window.fetch = (u, o) => String(u).includes('/api/system/cli-check') ? Promise.resolve(new Response(JSON.stringify(String(u).includes('type=claude') ? { found: true, supported: true, signed_in: true } : { found: false }))) : window.__realFetch(u, o); true`);
        await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inbox_welcome: 'on', inbox_welcome_done: '', inbox_welcome_setup: 'on', inbox_first_team: 'on' }) }).then(r => r.ok)`);
        await ev(`T.state.settings = { ...T.state.settings, inbox_welcome: 'on', inbox_welcome_done: '', inbox_welcome_setup: 'on', inbox_first_team: 'on' }; window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
        await waitFor(`!!${card} && !!(${card}).querySelector('[data-state="ready"]')`, 'the card, ready', 10000);
        // the stand-in Claude answers its first message as a real one does: the positional prompt is a turn, and the scripted reply is the introduction (mock-agent MOCK_AGENT_FIRST_TURN, #23976)
        const settingsNow = await ev(`fetch('/api/settings').then(r => r.json()).then(d => d.settings || d)`);
        mockPath = settingsNow.cli_path_claude; const nodeOs = require('node:os'), nodePath = require('node:path');
        assert.match(nodePath.basename(mockPath || ''), /^mock-agent(?:\.exe)?$/, 'the runner configures its own mock-agent, never a real CLI');
        introDir = fs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'first-team-intro-'));
        fs.writeFileSync(nodePath.join(introDir, 'replies.json'), JSON.stringify([{ text: GREETING.join('\n\n') }]));
        const q = x => "'" + x.replace(/'/g, "'\\''") + "'";
        const introCLI = nodePath.join(introDir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
        if (process.platform === 'win32') {
            // Coral unwraps npm-style batch shims to their executable and script before passing the
            // first message. Put the mock's environment in that script, not in batch SET lines it skips.
            const script = nodePath.join(introDir, 'intro.cjs');
            fs.writeFileSync(script, `const { spawnSync } = require(${JSON.stringify(require.resolve('./helpers/child_process.js'))});
const r = spawnSync(${JSON.stringify(mockPath)}, process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, MOCK_AGENT_FIRST_TURN: '1', MOCK_AGENT_READY: '1', MOCK_AGENT_TRANSCRIPT: '1', MOCK_AGENT_QUIET: '1', MOCK_AGENT_REPLIES: ${JSON.stringify(nodePath.join(introDir, 'replies.json'))} } });
if (r.error) { console.error(r.error); process.exit(1); } process.exit(r.status ?? 1);
`);
            fs.writeFileSync(introCLI, '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n');
        } else {
            fs.writeFileSync(introCLI, '#!/bin/sh\nMOCK_AGENT_FIRST_TURN=1 MOCK_AGENT_READY=1 MOCK_AGENT_TRANSCRIPT=1 MOCK_AGENT_QUIET=1 MOCK_AGENT_REPLIES=' + q(nodePath.join(introDir, 'replies.json')) + ' exec ' + q(mockPath) + ' "$@"\n', { mode: 0o755 });
        }
        await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cli_path_claude: ${JSON.stringify(introCLI)} }) }).then(r => r.ok)`);
        const t0 = Date.now();
        await ev(`(${card}).querySelector('.first-team-go').click(); true`);
        await waitFor(`!!document.getElementById('first-team-ideas') && document.getElementById('first-team-ideas').getClientRects().length > 0`, 'the Orchestrator\'s chat with its suggestions', 40000);
        console.log(`one click to the Orchestrator's chat: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        started = await ev(`fetch('/api/sessions/live').then(r => r.json()).then(l => (Array.isArray(l) ? l : l.sessions || []).filter(s => s.board_label === 'demo-team').map(s => ({ name: s.name, id: s.session_id, type: s.agent_type, board: s.board_project, role: s.display_name })))`);
        // only the launched agent's own row: a shard's data dir also holds the sessions other suites started (#23999)
        const rows = require('./helpers/sqlite.js').sqliteText(require('node:path').join(process.env.CORAL_TEST_DATA_DIR, 'sessions.db'), `SELECT working_dir FROM live_sessions WHERE session_id = '${String(started[0]?.id || '').replace(/[^0-9a-f-]/gi, '')}';`).trim().split('\n').filter(Boolean);
        check(started.length === 1 && started[0].role === 'Orchestrator' && rows.length >= 1 && rows.every(d => /Coral[\/\\]demo-team$/.test(d)), 'one agent, the Orchestrator of demo-team, in ~/Coral/demo-team: ' + JSON.stringify(started));
        check(await ev(`T.state.currentSession && T.state.currentSession.session_id === ${JSON.stringify(started[0]?.id)}`), 'its chat is the one open');
        await waitFor(`document.querySelectorAll('#first-team-ideas button').length === 3`, 'the three suggestions in the chat', 10000);
        check(await ev(`JSON.stringify([...document.querySelectorAll('#first-team-ideas button')].map(b => b.textContent))`) === JSON.stringify(['Build a small to-do web app', 'Work on a project I already have', 'Show me how a team works']), 'the three suggestions');
        await shot('first-team-chat-1280');
        await waitFor(`/Orchestrator of your team/.test(document.body.innerText) && /What do you want to work on first\\?/.test(document.body.innerText)`, 'the Orchestrator\'s introduction rendered in its chat', 20000);
        console.log(`one click to the rendered introduction: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        check(await ev(`!!document.getElementById('first-team-ideas') && [...document.querySelectorAll('#first-team-ideas button')].every(b => getComputedStyle(b).borderRadius !== '0px' && getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)')`), 'the three suggestions are outlined pills as the mock draws them');
        const measure = () => ev(`(() => { const row = document.getElementById('first-team-ideas'), prev = row.previousElementSibling, b = row.querySelector('button').getBoundingClientRect(); return JSON.stringify({ gap: Math.round(row.querySelector('button').getBoundingClientRect().top - prev.getBoundingClientRect().bottom), h: Math.round(b.height * 10) / 10, inChat: !!row.closest('#live-history-messages') }); })()`).then(JSON.parse);
        const geo = await measure();
        check(geo.inChat && geo.gap >= 11 && geo.gap <= 13 && geo.h >= 30 && geo.h <= 36, 'the suggestions sit in the chat 12px under the introduction and are about 33px high at 1280: ' + JSON.stringify(geo));
        await shot('first-team-intro-1280');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await waitFor(`matchMedia('(max-width: 600px)').matches && document.querySelector('#first-team-ideas button').getBoundingClientRect().height >= 44`, 'the phone layout', 10000);
        const geoPhone = await measure();
        check(geoPhone.gap >= 11 && geoPhone.gap <= 13 && geoPhone.h >= 44, 'the suggestions sit 12px under the introduction and are 44px high at 390: ' + JSON.stringify(geoPhone));
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await ev(`document.querySelector('#first-team-ideas button').click(); true`);
        // a tap sends it, as Send does (task #24408, beta walk #24155: it only filled the box): the box is empty and the message is in the chat
        const sent = await waitFor(`document.getElementById('command-input').value === '' && !document.getElementById('first-team-ideas') && [...document.querySelectorAll('#live-history-messages .pending-messages, #live-history-messages .chat-bubble.human')].some(m => m.textContent.includes('Build a small to-do web app'))`, 'a suggestion is sent', 8000).then(() => true, () => false);
        check(sent, 'a suggestion is sent to the Orchestrator, not left in the box: ' + JSON.stringify(await ev(`({ box: document.getElementById('command-input').value, ideas: !!document.getElementById('first-team-ideas'), tail: [...document.querySelectorAll('#live-history-messages > *')].slice(-3).map(m => m.className + ': ' + m.textContent.slice(0, 60)) })`)));
        await ev(`const i = document.getElementById('command-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); true`);
        const saved = await ev(`fetch('/api/settings').then(r => r.json()).then(d => d.settings || d)`);
        check(saved.inbox_first_team === 'launched' && saved.inbox_welcome_done === 'welcome,agent,team,asks' && saved.inbox_welcome_setup === 'off', 'only the guide is left: ' + JSON.stringify([saved.inbox_first_team, saved.inbox_welcome_done, saved.inbox_welcome_setup]));
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
        await waitFor(`(document.querySelectorAll('#group-table-view .nl-group-toggle[aria-expanded=false]').forEach(b => b.click()), [...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title')].length === 1)`, 'the guide row', 10000);
        const guide = await ev(`document.querySelector('#group-table-view .nl-row[data-needs-key*="welcome:"]').innerText`);
        check(/Getting started guide/.test(guide) && /A 3-minute tour: your Inbox, giving me goals, and adding agents\./.test(guide) && /Open guide/.test(guide), 'the guide item from the Orchestrator: ' + guide);
        await shot('first-team-guide-1280');
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS first open: one item, one click, the Orchestrator\'s chat');
    } finally {
        try { await ev(`window.fetch = window.__realFetch || window.fetch; true`); } catch (e) {}
        try { if (typeof mockPath === 'string') await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cli_path_claude: ${JSON.stringify(mockPath)} }) }).then(r => r.ok)`); } catch (e) {}
        for (const a of started) { try { await ev(`fetch('/api/sessions/live/' + encodeURIComponent(${JSON.stringify(a.name)}) + '/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: ${JSON.stringify(a.type)}, session_id: ${JSON.stringify(a.id)} }) }).then(r => r.status)`); } catch (e) {} }
        await removeBoards(ev, [started[0]?.board]); await removeTeams(ev, [started[0]?.board]);
        try { await restoreLaunchNotice(ev); } catch (e) {} await settingsGuard.restore(); if (introDir) fs.rmSync(introDir, { recursive: true, force: true }); await client.close();
    }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
