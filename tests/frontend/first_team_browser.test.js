// Launch your first team (#23922, mock #23885 v6): on a new install Needs you holds one card, which says what Coral found (a provider, two, none with how to install, one not signed in) and launches demo-team with
// no field and no question. The provider answers are the page's stubs; the launch in the last pass is real, against the isolated server and its stand-in CLI: one click, nothing typed, the Orchestrator's chat
// with the three suggestions, and the guide as the one item left. At 1280 and 390 px.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards, removeTeams } = require('./helpers/board_cleanup');

const GREETING = ["Hi, I'm the Orchestrator of your team.", 'How to work with us:\n- Tell me what you want. I split it into tasks for the team.\n- Decisions and finished work wait for you in Needs you.\n- See progress under Goals in the Inbox.', 'I put the Getting started guide in Needs you, under the goal Getting started tutorial.', 'What do you want to work on first?']; // first_team.js FIRST_GREETING (task #24514)
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const settingsGuard = await require('./helpers/settings_guard').guardSettings();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await require('./helpers/wait').nextFrame(ev); await ev(`Promise.allSettled(document.getAnimations().filter(a => a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished))`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const card = `document.querySelector('#group-table-view .nl-row:has(.first-team-content)')`;
    const text = () => ev(`(${card})?.innerText || ''`);
    let started = [], mockPath, introDir;
    try {
        await Page.enable(); const preload = await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            // a new install's page state, with the providers this computer "has" answered here; each state loads the page afresh, as the card's first look does
            const load = async (cli, unseen, slow, delayed = false) => {
                await seedNeedsDefaults(Page); await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, process.env.CORAL_TEST_URL + '/');
                await coralReady(ev); await install();
                // the card is always drawn here: a laid Needs you row gets content-visibility: auto (needs_ledger.css + needs_ledger.js, tasks #27563, #28134), and headless Chrome decides that a row is in view only
                // when it paints, so between paints the card read as its title alone; a screen paints every frame, and a capture of each such read showed the whole card (task #27946)
                await ev(`document.head.append(Object.assign(document.createElement('style'), { textContent: '.needs-ledger .ir-row:has(.first-team-content) { content-visibility: visible !important; }' })); true`);
                await ev(`window.__delayed = ${delayed}; window.__signins = []; window.__releaseNotice = null; window.__cli = ${JSON.stringify(cli)}; window.__slow = ${JSON.stringify(slow || {})}; window.__unseen = ${!!unseen}; window.__posts = []; window.__puts = []; window.__realFetch = window.fetch; window.fetch = (u, o) => { const s = String(u), json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }));
                    const m = s.match(/\\/api\\/system\\/cli-check\\?type=(\\w+)(.*)$/);
                    if (m) { const c = window.__cli[m[1]]; if (window.__delayed && c && m[2].includes('signin=1')) return new Promise(resolve => window.__signins.push(() => resolve(json({ found: true, supported: true, signed_in: c !== 'out' })))); if (c === 'notcli') return json({ found: false, supported: true, status: 'missing', configured: true, setting: 'cli_path_' + m[1], message: 'This is not ' + (m[1] === 'claude' ? 'Claude Code' : 'Codex') + ': asked for its version, the program did not answer with one. Set the CLI path in Settings > Providers to the ' + m[1] + ' program, or clear it to use the one on PATH.' }); if (!c) return json({ found: false, supported: false, install_command: m[1] === 'claude' ? 'curl -fsSL https://claude.ai/install.sh | bash' : m[1] === 'codex' ? 'npm install -g @openai/codex' : '' }); const ans = json({ found: true, supported: true, path: '/fixture/bin/' + m[1], ...(m[2].includes('signin=1') ? { signed_in: c !== 'out' } : {}) }); return m[2].includes('signin=1') && window.__slow[m[1]] ? new Promise(r => setTimeout(() => r(ans), window.__slow[m[1]])) : ans; }
                    if (s.includes('/api/system/cli-signin')) { window.__posts.push(s.slice(s.indexOf('/api/'))); return json({ started: true }); }
                    if (s.includes('/api/sessions/launch-team') && window.__fakeLaunch) { window.__posts.push(s.slice(s.indexOf('/api/'))); window.__launched = JSON.parse(o.body); return json({ ok: false, error: 'Stopped here by the test.' }); }
                    if (window.__unseen && s.includes('/api/launch-disclosure/ack')) { window.__posts.push('ack ' + o.body); window.__unseen = false; return json({ ok: true }); }
                    if (window.__delayed && s.endsWith('/api/launch-disclosure')) return new Promise(resolve => { window.__releaseNotice = () => resolve(json({ id: 'notice-test', text: 'In auto mode, an agent works without stopping to ask you.', seen: false })); });
                    if (window.__unseen && s.endsWith('/api/launch-disclosure')) return json({ id: 'notice-test', text: 'In auto mode, an agent works without stopping to ask you.', seen: false });
                    if (s.includes('/api/board/projects')) return json([]);
                    if (s.includes('/api/settings') && o && o.method === 'PUT') { window.__puts.push(JSON.parse(o.body)); return json({ ok: true }); }
                    return window.__realFetch(u, o); }; window.__fakeLaunch = true;
                    T.state.settings = { ...T.state.settings, inbox_welcome: 'on', inbox_welcome_setup: 'on', inbox_welcome_done: '', inbox_first_team: 'on' }; T.state.liveSessions = []; T.state.servers = []; true`);
                await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
                if (delayed) {
                    await waitFor(`window.__signins.length === 2`, `${tag}: both sign-in probes start without waiting for each other`, 8000);
                    check(await ev(`(${card}).querySelector('.first-team-go').disabled && !(${card}).querySelector('[role=radio]')`), `${tag}: while detection is pending, Launch is disabled and no partial provider choice is offered`);
                    await ev(`window.__signins.forEach(release => release()); true`);
                }
                await waitFor(`!!${card} && !(${card}).querySelector('[data-state="checking"]')`, `${tag}: the card with its answer`, 10000);
                check(await ev(`(${card}).classList.contains('nl-row') && !!(${card}).querySelector('input[type=checkbox]') && !!(${card}).querySelector('[data-ir-ctl=menu]')`), `${tag}: every provider state stays in the ordinary selectable row`);
            };
            const button = label => ev(`(() => { const b = [...(${card}).querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);

            // found: the one item, and nothing around it
            await load({ claude: 'in' });
            check(/Launch your first team/.test(await text()) && /Claude Code found on this computer/.test(await text()), `${tag}: row title and provider status`);
            check(await ev(`!(${card}).querySelector('[role=radiogroup]')`), `${tag}: one provider found is plain text, with no choice (task #24512)`);
            check(await ev(`(${card}).querySelector('.first-team-paths')?.textContent`) === 'Claude Code: /fixture/bin/claude', `${tag}: the card says where the provider it found is (task #24693)`);
            check(await ev(`(() => { const r = ${card}; return r?.classList.contains('nl-row') && !!r.querySelector('input[type=checkbox]') && !!r.querySelector('[data-ir-ctl=menu]') && !document.querySelector('#group-table-view .first-team'); })()`), `${tag}: ordinary Needs you row with checkbox and More, no special card`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${tag}: no sideways page scroll`);
            check(await ev(`!document.querySelector('.nl-getting-started')`), `${tag}: launch is an ordinary row without a false setup progress counter`);
            check(await ev(`location.pathname.includes('/inbox/needs') && document.querySelector('.nl-phone-title')?.innerText === 'Needs you' || ${w} === 1280`), `${tag}: Needs you landing and phone header`);
            await shot(`first-team-found-${w}`);
            await require('./helpers/theme').swapTheme(ev, 'light'); await shot(`first-team-found-${w}-light`); await require('./helpers/theme').swapTheme(ev, 'dark');
            await button('Launch');
            await waitFor(`window.__launched && /Stopped here by the test\./.test((${card}).querySelector('[role=alert]')?.textContent || '')`, `${tag}: a refused launch says why and leaves the button`, 8000);
            const sent = await ev(`window.__launched`);
            check(sent.board_name === 'demo-team' && /Coral[\/\\]demo-team$/.test(sent.working_dir) && sent.create_dir === true && sent.agent_type === 'claude' && sent.agents.length === 1 && sent.agents[0].name === 'Orchestrator' && JSON.stringify(sent.agents[0].flags) === JSON.stringify(['--permission-mode', 'auto']) && !sent.agents[0].permission_mode, `${tag}: the team that is launched, in Auto (task #24470): ` + JSON.stringify(sent));
            check(JSON.stringify(Object.keys(sent).sort()) === JSON.stringify(['agent_type', 'agents', 'board_name', 'create_dir', 'working_dir']) && JSON.stringify(Object.keys(sent.agents[0]).sort()) === JSON.stringify(['agent_type', 'flags', 'name', 'prompt']), `${tag}: no capabilities or model is sent, only Auto's flags`);
            check(await ev(`!window.__posts.some(p => p.includes('ack'))`), `${tag}: an already acknowledged notice is not acknowledged again`);
            const prompt = sent.agents[0].prompt || '';
            check(prompt.includes('Read it, then dismiss it.') && prompt.includes('You read and dismissed the Getting started guide'), tag + 'the tutorial ends with dismissal');
            check(prompt.includes('coral-board goal add "Getting started tutorial"') && prompt.includes('coral-agent artifact upload --coral-guide --goal') && prompt.includes('--tag "for review" --question') && prompt.indexOf('coral-agent artifact upload') < prompt.indexOf(GREETING[0]), `${tag}: the Orchestrator's starting instructions make the Getting started tutorial goal and send the guide for review under it, before its greeting (task #24471)`);
            check(prompt.includes(GREETING.join('\n\n')) && prompt.indexOf('Send your first reply only after both have finished.') < prompt.indexOf(GREETING[0]), `${tag}: the greeting it is told to send tells how to work with the team and where the guide is, after both steps (task #24514)`);

            // a new person: the notice is in the row above Launch, and the one click acknowledges it and then launches in Auto (Security's gate stays)
            await load({ claude: 'in' }, true);
            await waitFor(`/In auto mode, an agent works without stopping to ask you\\./.test((${card}).textContent)`, `${tag}: the notice words sit in the Launch row`, 8000);
            await button('Launch');
            await waitFor(`window.__launched && window.__posts.filter(p => p.startsWith('ack ') || p.includes('launch-team')).length === 2`, `${tag}: the click acknowledged and launched`, 8000);
            const order = await ev(`window.__posts.filter(p => p.startsWith('ack ') || p.includes('launch-team'))`);
            check(order[0] === 'ack {"id":"notice-test"}' && order[1].includes('launch-team') && (await ev(`window.__launched.agents[0].flags.join(' ')`)) === '--permission-mode auto', `${tag}: the ack comes first, then the Auto launch: ` + JSON.stringify(order));

            // task #24509 (beta walk #24473): a slow sign-in check on one provider does not hold the row on "Looking for…": the first ready one shows at once with Launch, the slower one joins the choice when it answers
            await load({ claude: 'in', codex: 'in' }, false, { codex: 4000 });
            const early = await ev(`({ text: (${card}).innerText, go: [...(${card}).querySelectorAll('button')].find(b => b.textContent === 'Launch')?.disabled, radios: (${card}).querySelectorAll('[role=radio]').length })`);
            check(!/Looking for/.test(early.text) && /Claude Code found on this computer/.test(early.text) && early.go === false && early.radios === 0, `${tag}: Claude Code ready shows at once, Codex still answering: ` + JSON.stringify(early));
            await waitFor(`(${card}).querySelectorAll('[role=radio]').length === 2`, `${tag}: Codex joins the choice when its slow check answers`, 8000);
            check(await ev(`(${card}).querySelector('[role=radio][aria-checked=true]').textContent`) === 'Claude Code', `${tag}: the choice on screen stays Claude Code when Codex answers later`);
            // task #27946 (desktop beta walk #27941): Codex answered first and stayed chosen, so Launch started Codex although Claude Code was found too. Until the person picks one, the choice is Coral's order
            // (Claude Code first, as New team picks), not whichever check answered first; a pick of their own stays
            await load({ claude: 'in', codex: 'in' }, false, { claude: 1500 });
            await waitFor(`(${card}).querySelectorAll('[role=radio]').length === 2`, `${tag}: Claude Code joins the choice when its slow check answers`, 8000);
            check(await ev(`(${card}).querySelector('[role=radio][aria-checked=true]').textContent`) === 'Claude Code', `${tag}: Claude Code found too, so it is the default even when Codex answered first: ` + await ev(`(${card}).querySelector('[role=radio][aria-checked=true]').textContent`));
            // the card has no model choice: it names the model and links to New team, where Run settings has one (no second picker here)
            const modelLink = await ev(`(() => { const p = (${card}).querySelector('.first-team-model'), b = p && p.querySelector('button'); return p ? { text: p.textContent, link: b?.textContent || '' } : null; })()`);
            check(modelLink && /default model/.test(modelLink.text) && modelLink.link === 'New team', `${tag}: the card says which model and links to New team: ` + JSON.stringify(modelLink));
            // the row's Open did nothing visible (it only moved focus to Launch): it opens New team, the full launch with its Run settings
            await ev(`(() => { window.hideLaunchModal?.(); return true; })()`);
            const opened = await ev(`(() => { const row = ${card}, b = [...row.querySelectorAll('button')].find(x => x.textContent.trim() === 'Open'); if (b) { b.click(); return 'button'; } const n = row.querySelector('.ir-name'); if (n) { n.click(); return 'name'; } return ''; })()`);
            if (opened) await waitFor(`(() => { const m = document.getElementById('launch-modal'), t = document.getElementById('launch-step-team'); return !!m && getComputedStyle(m).display !== 'none' && !!t && getComputedStyle(t).display !== 'none'; })()`, `${tag}: Open (${opened}) opens New team`, 8000).catch(e => check(false, e.message));
            else check(false, `${tag}: the row has an Open`);
            await ev(`(() => { window.hideLaunchModal?.(); const m = document.getElementById('launch-modal'); if (m) m.style.display = 'none'; return true; })()`);
            // two found
            await load({ claude: 'in', codex: 'in' });
            check(/Claude Code and Codex found\./.test(await text()) && !/The team starts on/.test(await text()), `${tag}: two found: ` + await text());
            const radios = () => ev(`JSON.stringify([...(${card}).querySelectorAll('[role=radiogroup] [role=radio]')].map(b => [b.textContent, b.getAttribute('aria-checked'), Math.round(b.getBoundingClientRect().height), Math.round(b.getBoundingClientRect().width)]))`).then(JSON.parse);
            let rs = await radios();
            check(rs.length === 2 && rs[0][0] === 'Claude Code' && rs[0][1] === 'true' && rs[1][0] === 'Codex' && rs[1][1] === 'false' && rs.every(r => r[2] >= (mobile ? 44 : 30)), `${tag}: "Starts on" offers Claude Code (chosen) and Codex: ` + JSON.stringify(rs));
            // task #24512 (the Operator 12-05: "The buttons here do not look like options"): radio options under "Start the team on", the chosen one a dot, not a filled button; Launch is the filled primary, under the text at the left at both widths
            const look = await ev(`(() => { const c = ${card}, on = c.querySelector('[role=radio][aria-checked=true]'), off = c.querySelector('[role=radio][aria-checked=false]'), go = [...c.querySelectorAll('button')].find(b => b.textContent === 'Launch'), text = c.querySelector('.nl-other-text');
                const bg = e => getComputedStyle(e).backgroundColor, clear = v => v === 'transparent' || /rgba\\(0, 0, 0, 0\\)/.test(v);
                return { label: document.getElementById(c.querySelector('[role=radiogroup]').getAttribute('aria-labelledby'))?.textContent, onClear: clear(bg(on)), offClear: clear(bg(off)), dot: getComputedStyle(on.querySelector('.first-team-radio'), '::after').content !== 'none' && getComputedStyle(off.querySelector('.first-team-radio'), '::after').content === 'none',
                    goFilled: !clear(bg(go)) && bg(go) === getComputedStyle(go).borderTopColor, goLeft: Math.round(go.getBoundingClientRect().left - text.getBoundingClientRect().left), goBelow: go.getBoundingClientRect().top >= on.getBoundingClientRect().bottom }; })()`);
            check(look.label === 'Start the team on' && look.onClear && look.offClear && look.dot, `${tag}: the providers are radio options (a dot for the chosen one, no filled button) under "Start the team on": ` + JSON.stringify(look));
            check(look.goFilled && Math.abs(look.goLeft) <= 2 && look.goBelow, `${tag}: Launch is the filled primary button, under the choice, at the left of the text: ` + JSON.stringify(look));
            await shot(`first-team-choose-${w}`);
            const key = k => ev(`(${card}).querySelector('[role=radiogroup] [role=radio][aria-checked=true]').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); true`);
            await key('ArrowRight');
            check(JSON.stringify((await radios()).map(r => r[1])) === '["false","true"]' && await ev(`document.activeElement.textContent === 'Codex'`), `${tag}: ArrowRight moves the choice to Codex and the focus with it`);
            await key('ArrowRight');
            check(JSON.stringify((await radios()).map(r => r[1])) === '["true","false"]', `${tag}: it wraps round to Claude Code`);
            await key('End'); await key('Home'); await key('ArrowLeft');
            check(JSON.stringify((await radios()).map(r => r[1])) === '["false","true"]', `${tag}: Home, End and ArrowLeft move it too`);
            check(JSON.stringify((await radios()).map(r => r[1])) === '["false","true"]', `${tag}: picking Codex chooses it`);
            check(/use the network/.test(await text()), `${tag}: with Codex chosen, the row says Auto can use the network before Launch (task #24500)`);
            await button('Launch');
            await waitFor(`window.__launched && window.__launched.agent_type === 'codex'`, `${tag}: Launch starts the team on the chosen Codex`, 8000);
            const onCodex = await ev(`window.__launched`);
            check(onCodex.agents.length === 1 && onCodex.agents[0].agent_type === 'codex' && JSON.stringify(onCodex.agents[0].flags) === JSON.stringify(['--sandbox', 'workspace-write', '-a', 'never']), `${tag}: the member is Codex, in Auto, as its flags (task #24470): ` + JSON.stringify(onCodex.agents[0]));
            await load({ claude: 'in', codex: 'in' });
            await button('Codex'); await button('Claude Code');
            check(!/use the network/.test(await text()), `${tag}: with Claude Code chosen, no Codex network line (task #24500)`);
            await button('Launch');
            await waitFor(`window.__launched && window.__launched.agent_type === 'claude'`, `${tag}: choosing Claude Code again starts it on Claude Code`, 8000);
            check((await ev(`window.__launched`)).agents[0].agent_type === 'claude' && (await ev(`window.__launched`)).agents[0].flags.join(' ') === '--permission-mode auto', `${tag}: the member is Claude Code, in Auto`);
            await load({ claude: 'in', codex: 'in' });
            // A disclosure arriving between pointer down and up must not replace the provider radio.
            await load({ claude: 'in', codex: 'in' }, true, {}, true);
            await waitFor(`typeof window.__releaseNotice === 'function'`, `${tag}: disclosure held until the picker is ready`, 8000);
            await ev(`window.__codexRadio = [...(${card}).querySelectorAll('[role=radio]')].find(b => b.textContent === 'Codex'); window.__codexRadio.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); window.__releaseNotice(); true`);
            await waitFor(`!!(${card}).querySelector('.first-team-notice')`, `${tag}: delayed notice appears`, 8000);
            check(await ev(`window.__codexRadio.isConnected`), `${tag}: notice arrival preserves the provider being pressed`);
            await ev(`window.__codexRadio.click(); true`);
            check((await radios())[1][1] === 'true', `${tag}: the pending Codex click is honoured after the notice arrives`);
            await button('Launch');
            await waitFor(`window.__launched?.agent_type === 'codex'`, `${tag}: the delayed picker launches Codex, never the default Claude`, 8000);
            // three ready: the choice still fits the card
            // task #27973 (walk #27970 finding 8): Claude Code installed but signed out while Codex and Antigravity are ready: the card names it and offers its sign-in, not "Codex and Antigravity found" alone
            await load({ claude: 'out', codex: 'in', agy: 'in' });
            const partial = await text();
            check(/Codex and Antigravity found\./.test(partial) && /Claude Code is installed but not signed in\./.test(partial) && await ev(`[...(${card}).querySelectorAll('button')].some(b => b.textContent === 'Sign in to Claude Code')`), `${tag}: a signed-out provider is named beside the ready ones, with its sign-in: ` + partial);
            await load({ claude: 'in', codex: 'in', agy: 'in' });
            check(await ev(`(() => { const c = ${card}, g = c.querySelector('[role=radiogroup]'), r = g.getBoundingClientRect(), cr = c.getBoundingClientRect(); return g.querySelectorAll('[role=radio]').length === 3 && r.left >= cr.left && r.right <= cr.right && g.scrollWidth <= g.clientWidth + 1; })()`), `${tag}: three providers ready: the three radios fit inside the card`);
            await shot(`first-team-choose-three-${w}`);
            // only Codex
            await load({ codex: 'in' });
            check(/Codex found on this computer\./.test(await text()), `${tag}: Codex alone: ` + await text());
            check(/Codex starts in Auto, which for Codex is Full access: no sandbox and no approvals, so it can change files outside its folder and use the network\./.test(await text()) && !/inside its folder/.test(await text()), `${tag}: before Launch, Codex's row says Auto is Full access, as the agent's chip does, and not that it stays inside its folder (task #27973, walk #27970 finding 2): ` + await text());
            await shot(`first-team-codex-${w}`);
            // While the launch is on its way the row says what the team will be; Codex's Mode says Auto is Full access and can use the network (Security on task #24470, task #24480, task #27973). The launch request is held here until that is read.
            await ev(`window.__heldFetch = window.fetch; window.fetch = (u, o) => String(u).includes('/api/sessions/launch-team') ? new Promise(r => { window.__releaseLaunch = () => r(window.__heldFetch(u, o)); }) : window.__heldFetch(u, o); true`);
            await button('Launch');
            const facts = `[...document.querySelectorAll('.first-team-facts')].map(f => f.textContent).join(' ')`;
            try { await waitFor(`!!window.__releaseLaunch && /Mode/.test(${facts})`, `${tag}: the launching facts`, 8000); } catch (e) { /* reported below */ }
            const mode = await ev(facts);
            await shot(`first-team-codex-launching-${w}`);
            check(/ModeAuto, which for Codex is Full access: no sandbox and no approvals, so it can change files outside its folder and use the network\./.test(mode) && !/inside its folder/.test(mode), `${tag}: Codex's Mode line says Auto is Full access (Security on task #24470, task #24480, task #27973): ` + JSON.stringify(mode));
            await ev(`window.fetch = window.__heldFetch; window.__releaseLaunch && window.__releaseLaunch(); window.__releaseLaunch = null; true`);
            await waitFor(`window.__launched && window.__launched.agent_type === 'codex' && JSON.stringify(window.__launched.agents[0].flags) === JSON.stringify(['--sandbox', 'workspace-write', '-a', 'never'])`, `${tag}: it launches on Codex, in Auto`, 8000);

            // none (task #28972, the connect screen approved in task #28966): one provider at a time, Claude Code first; the desktop app named as not enough; how to open a terminal; one command with Copy; Coral notices the install by itself
            await load({});
            const none = await text();
            check((mobile ? /Install Claude Code/ : /Install Claude Code to start/).test(none) && /desktop app/.test(none) && /does not include/.test(none) && /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/.test(none) && !/npm/.test(none) && /Open (Terminal|PowerShell|a terminal)/.test(none) && /Type claude/.test(none) && /Waiting for Claude Code…/.test(none), `${tag}: none found, the Claude Code tab: ` + none);
            check(!/npm install -g @openai\/codex/.test(none) && !/Coral did not find/.test(none), `${tag}: one provider at a time: Codex's command is not on the Claude Code tab: ` + none);
            check(mobile ? /Installing happens on the computer that runs Coral/.test(none) && !/Installed somewhere else/.test(none) : /Coral checks every few seconds and when you come back to this window/.test(none) && /Installed somewhere else\?/.test(none) && /press (Cmd\+Space|the Windows key)/.test(none) === /Open (Terminal|PowerShell)/.test(none), `${tag}: the card's words at this width: ` + none);
            check(JSON.stringify(await ev(`[...(${card}).querySelectorAll('[role=radio]')].map(b => [b.textContent, b.getAttribute('aria-checked')])`)) === JSON.stringify([['Claude Code', 'true'], ['Codex', 'false']]), `${tag}: a choice of two, Claude Code chosen`);
            check(await ev(`!(${card}).querySelector('.first-team-go') && (${card}).querySelectorAll('.first-team-steps > li').length === 3 && (${card}).querySelectorAll('.first-team-command').length === 1`), `${tag}: no Launch until a provider is there; three steps and one command`);
            check(await ev(`document.documentElement.scrollWidth <= window.innerWidth`), `${tag}: the install steps do not scroll sideways`);
            check(await ev(`(() => { const c = (${card}).getBoundingClientRect(), row = (${card}).querySelector('.first-team-command'), code = row.querySelector('code'), copy = row.querySelector('button'), rr = row.getBoundingClientRect(), cr = code.getBoundingClientRect(), br = copy.getBoundingClientRect(); return rr.right <= c.right + 1 && br.left >= cr.right - 1 && br.right <= rr.right + 1 && (!${mobile} || br.height >= 44); })()`), `${tag}: the command sits in its box inside the card, Copy at its right`);
            await ev(`window.__copied = null; navigator.clipboard.writeText = t => { window.__copied = t; return Promise.resolve(); }; (${card}).querySelector('.first-team-command button').click(); true`);
            await waitFor(`window.__copied === 'curl -fsSL https://claude.ai/install.sh | bash'`, `${tag}: Copy copies the command the check gave`, 4000);
            await shot(`first-team-none-${w}`);
            // the Codex tab: its own title, note and command; a Homebrew command offers npm instead
            await ev(`window.__brew = true; window.__realCheck = window.fetch; window.fetch = (u, o) => /cli-check\\?type=codex/.test(String(u)) && !window.__cli.codex ? Promise.resolve(new Response(JSON.stringify({ found: false, supported: false, install_command: 'brew install --cask codex', install_note: 'No Homebrew? With Node.js installed: npm install -g @openai/codex' }), { headers: { 'Content-Type': 'application/json' } })) : window.__realCheck(u, o); true`);
            await button('Check now');
            await ev(`[...(${card}).querySelectorAll('[role=radio]')].find(b => b.textContent === 'Codex').click(); true`);
            await waitFor(`/brew install --cask codex/.test((${card}).innerText)`, `${tag}: the Codex tab shows the command the check gave`, 8000);
            const codexTab = await text();
            check(/Install Codex/.test(codexTab) && /Codex (app|app\?)/.test(codexTab) && /Type codex/.test(codexTab) && /No Homebrew\?/.test(codexTab) && /Waiting for Codex…/.test(codexTab) && !/claude\.ai|anthropic/.test(codexTab), `${tag}: the Codex tab: ` + codexTab);
            await shot(`first-team-none-codex-${w}`);
            await button('Use npm instead');
            check(/npm install -g @openai\/codex/.test(await text()) && !/brew install/.test(await text()), `${tag}: Use npm instead swaps the command: ` + await text());
            // the check every few seconds leaves the screen alone: the Codex tab and the npm choice are still there two polls later, and then it finds the install by itself
            await ev(`window.__polls = 0; window.__pollFetch = window.fetch; window.fetch = (u, o) => { if (/cli-check\\?type=claude$/.test(String(u))) window.__polls++; return window.__pollFetch(u, o); }; true`);
            await waitFor(`window.__polls >= 2`, `${tag}: Coral looks again by itself while the steps are shown`, 12000);
            check(await ev(`(${card}).querySelector('[role=radio][aria-checked=true]').textContent === 'Codex'`) && /npm install -g @openai\/codex/.test(await text()), `${tag}: a check with the same answer does not redraw: the tab and the npm choice stay`);
            await ev(`window.__cli = { codex: 'in' }; true`);
            await waitFor(`/Codex found on this computer/.test((${card}).textContent) && !(${card}).querySelector('.first-team-go').disabled`, `${tag}: the install is noticed without a click`, 12000);
            // one ready, the other not installed: "Add it" opens that one's steps, and Back returns
            check(/Ready to launch/.test(await text()) && /Claude Code: not installed\./.test(await text()), `${tag}: ready, with the one that is missing named: ` + await text());
            await button('Add it');
            await waitFor(`/Install Claude Code/.test((${card}).innerText) && !(${card}).querySelector('[role=radio]')`, `${tag}: Add it shows Claude Code's steps, with no tab for the one that is there`, 5000);
            await button('Back');
            await waitFor(`/Codex found on this computer/.test((${card}).textContent)`, `${tag}: Back returns to the ready card`, 5000);
            await ev(`window.fetch = window.__realCheck; true`);
            // a saved path that runs and is not the CLI (task #24752: /bin/echo as the Claude path): not found, with the plain sentence and the fix; never the green tick
            await load({ claude: 'notcli' });
            const notCli = await text();
            check(/This is not Claude Code/.test(notCli) && /Settings > Providers/.test(notCli) && /Install Claude Code/.test(notCli), `${tag}: a path that is not Claude Code says so, with the fix and the install steps`);
            check(!/found on this computer/.test(notCli) && await ev(`!(${card}).querySelector('.first-team-go')`), `${tag}: no green tick, no Launch`);
            check(await ev(`document.documentElement.scrollWidth <= window.innerWidth`), `${tag}: the sentence does not scroll sideways`);
            await shot(`first-team-notcli-${w}`);
            await require('./helpers/theme').swapTheme(ev, 'light'); await shot(`first-team-notcli-${w}-light`); await require('./helpers/theme').swapTheme(ev, 'dark');
            await load({});
            await ev(`window.__cli = { claude: 'in' }; true`);
            await button('Check now');
            await waitFor(`/Claude Code found on this computer/.test((${card}).textContent) && !(${card}).querySelector('.first-team-go').disabled`, `${tag}: Check now finds it`, 8000);

            // installed, not signed in: one button opens the sign-in, and the team launches when it is done
            await load({ claude: 'out' });
            const out = await text();
            check(out.includes('Claude Code is installed but not signed in.') && out.includes('Signing in to the Claude desktop app does not sign in this tool; it has its own sign-in.') && out.includes('Sign in to Claude Code') && out.includes('When you finish, your team launches.'), `${tag}: not signed in: ` + out);
            await shot(`first-team-signin-${w}`);
            await button('Sign in to Claude Code');
            await waitFor(`window.__posts.includes('/api/system/cli-signin?type=claude&terminal=1')`, `${tag}: the sign-in is asked for in a terminal`, 5000);
            await waitFor(`/Finish signing in in the terminal/.test((${card}).innerText)`, `${tag}: after the click the card says to finish in the terminal (task #24753)`, 5000);
            // coming back from the terminal (a window focus) checks again: the card still says the sign-in is under way, not "A terminal opens here" (task #24753)
            await ev(`window.__checks = 0; window.__countFetch = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/api/system/cli-check')) window.__checks++; return window.__countFetch(u, o); }; window.dispatchEvent(new Event('focus')); true`);
            await waitFor(`window.__checks > 0`, `${tag}: the focus checks again`, 5000); await ev(framesJs(3));
            check(/Finish signing in in the terminal/.test(await text()) && !/A terminal opens here/.test(await text()), `${tag}: the check on focus keeps the sign-in note: ` + await text());
            await ev(`window.fetch = window.__countFetch; true`);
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
        // a fresh folder, as on a new install: --stress keeps each shard's home between runs, so run 2 found run 1's demo-team and the card said the folder was there, not made (task #27946). Only inside the runner's own home.
        const coralRoot = await ev(`document.body.dataset.coralRoot || ''`);
        assert.ok(/[\\/]coral-cdp-[^\\/]+[\\/]shard[^\\/]*[\\/]home$/.test(coralRoot), 'the server root is the runner\'s own shard home: ' + coralRoot);
        fs.rmSync(nodePath.join(coralRoot, 'Coral', 'demo-team'), { recursive: true, force: true });
        const t0 = Date.now();
        await ev(`window.__launchFetch = window.fetch; window.__liveWaiters = []; window.fetch = async (u,o) => { const path = String(u); if(path.includes('/api/sessions/live') && window.__holdLive) await new Promise(resolve => window.__liveWaiters.push(resolve)); if(path.includes('/api/sessions/launch-team')) window.__realLaunch = JSON.parse(o.body); const r = await window.__launchFetch(u,o); if(path.includes('/api/sessions/launch-team') && r.ok) window.__holdLive = true; return r; }; true`);
        await ev(`(${card}).querySelector('.first-team-go').click(); true`);
        await waitFor(`(${card})?.querySelector('[data-state=launching]')?.textContent.includes('Folder made:')`, 'server-confirmed folder status before opening chat', 15000);
        check(await ev(`(() => { const lines = [...(${card}).querySelectorAll('.first-team-status')].map(n=>n.textContent); return lines.length === 3 && lines[0].includes('Claude Code found') && lines[1].includes(', new and empty') && lines[2].includes('Starting the Orchestrator…'); })()`), 'three launching status lines preserve the new empty folder fact');
        for (const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:800,deviceScaleFactor:1,mobile:width===390});
            for(const theme of ['dark','light']) { await require('./helpers/theme').swapTheme(ev,theme); await shot(`first-team-launching-${width}-${theme}`); }
        }
        await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
        await require('./helpers/theme').swapTheme(ev,'dark');
        await ev(`window.__holdLive = false; window.__liveWaiters.splice(0).forEach(resolve=>resolve()); true`);
        await waitFor(`!!document.getElementById('first-team-ideas') && document.getElementById('first-team-ideas').getClientRects().length > 0`, 'the Orchestrator\'s chat with its suggestions', 40000);
        console.log(`one click to the Orchestrator's chat: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        started = await ev(`fetch('/api/sessions/live').then(r => r.json()).then(l => (Array.isArray(l) ? l : l.sessions || []).filter(s => s.board_label === 'demo-team').map(s => ({ name: s.name, id: s.session_id, type: s.agent_type, board: s.board_project, role: s.display_name })))`);
        // only the launched agent's own row: a shard's data dir also holds the sessions other suites started (#23999)
        const rows = require('./helpers/sqlite.js').sqliteText(require('node:path').join(process.env.CORAL_TEST_DATA_DIR, 'sessions.db'), `SELECT working_dir FROM live_sessions WHERE session_id = '${String(started[0]?.id || '').replace(/[^0-9a-f-]/gi, '')}';`).trim().split('\n').filter(Boolean);
        check(started.length === 1 && started[0].role === 'Orchestrator' && rows.length >= 1 && rows.every(d => /Coral[\/\\]demo-team$/.test(d)), 'one agent, the Orchestrator of demo-team, in ~/Coral/demo-team: ' + JSON.stringify(started));
        check(await ev(`T.state.currentSession && T.state.currentSession.session_id === ${JSON.stringify(started[0]?.id)}`), 'its chat is the one open');
        // task #24470: the launched session itself, not the request: its stored mode is Auto, and the Info tab's mode row reads it as working without asking
        const storedMode = require('./helpers/sqlite.js').sqliteText(require('node:path').join(process.env.CORAL_TEST_DATA_DIR, 'sessions.db'), `SELECT permission_mode FROM live_sessions WHERE session_id = '${String(started[0]?.id || '').replace(/[^0-9a-f-]/gi, '')}';`).trim();
        check(storedMode === 'auto', 'the launched Orchestrator is stored in Auto: ' + JSON.stringify(storedMode));
        await ev(`window.toggleAgenticPanel && window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`document.getElementById('info-mode') && document.getElementById('info-mode').textContent === 'Works without asking'`, 'the Info tab mode row reads Auto (works without asking) for the launched Orchestrator', 15000);
        await ev(`window.toggleAgenticPanel && window.toggleAgenticPanel(false); window.switchAgenticTab && window.switchAgenticTab('chat', 'top'); true`); // the geometry checks below are of the chat alone
        await waitFor(`document.querySelectorAll('#first-team-ideas button').length === 3`, 'the three suggestions in the chat', 10000);
        check(await ev(`JSON.stringify([...document.querySelectorAll('#first-team-ideas button')].map(b => b.textContent))`) === JSON.stringify(['Build a small to-do web app', 'Work on a project I already have', 'Show me how a team works']), 'the three suggestions');
        await shot('first-team-chat-1280');
        await waitFor(`/Orchestrator of your team/.test(document.body.innerText) && /What do you want to work on first\\?/.test(document.body.innerText)`, 'the Orchestrator\'s introduction rendered in its chat', 20000);
        console.log(`one click to the rendered introduction: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        const intro = await ev(`(() => { const b = document.querySelector('#live-history-messages .chat-bubble.assistant'); return { tips: [...(b?.querySelectorAll('li') || [])].map(li => li.textContent.trim()), text: b?.innerText || '' }; })()`);
        check(intro.tips.length === 3 && /Needs you/.test(intro.tips[1]) && /Getting started guide in Needs you, under the goal Getting started tutorial\./.test(intro.text), 'the introduction shows three tips and says where the guide is (task #24514): ' + JSON.stringify(intro));
        if (process.env.CORAL_SCREENSHOT_DIR) fs.writeFileSync(require('node:path').join(process.env.CORAL_SCREENSHOT_DIR, 'first-team-intro-transcript.txt'), 'PROMPT SENT TO THE STAND-IN (launch-team agents[0].prompt):\n\n' + (await ev(`window.__realLaunch?.agents?.[0]?.prompt || ''`)) + '\n\n---\nTHE STAND-IN\'S FIRST REPLY, AS THE CHAT SHOWS IT:\n\n' + intro.text + '\n');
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
        check(saved.inbox_first_team === 'launched' && saved.inbox_welcome === 'on' && saved.inbox_welcome_done === '' && saved.inbox_welcome_setup === 'on', 'the launch marks the first team launched and leaves the old checklist settings as they were (task #24471: never read, changed or deleted): ' + JSON.stringify([saved.inbox_first_team, saved.inbox_welcome, saved.inbox_welcome_done, saved.inbox_welcome_setup]));
        const needs = () => ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
        await needs();
        const noCoral = `!document.querySelector('#group-table-view .nl-row[data-needs-key*="welcome:"], #group-table-view .nl-getting-started') && !/of \\d+ done|Open guide/.test(document.getElementById('group-table-view')?.innerText || '')`;
        check(await waitFor(noCoral, 'no Coral-made row', 3000).then(() => true, () => false), 'Needs you has no Coral-made Getting started group, count or guide row (task #24471): ' + await ev(`(document.getElementById('group-table-view')?.innerText || '').slice(0, 300)`));
        await shot('first-team-inbox-after-launch-1280');
        const counts = `import(${S} + 'inbox_tab.js').then(m => ({ needs: m.inboxCountsNow().needs, badge: Number(document.getElementById('nav-tab-hub-inbox-badge')?.textContent || 0) }))`;
        check(await waitFor(`${counts}.then(c => c.needs === 0 && c.badge === 0)`, 'the counts', 5000).then(() => true, () => false), 'the launched row takes its count with it: Needs you and the Inbox badge read 0, as the list does: ' + JSON.stringify(await ev(counts))); // the before/after of task #24471: the Getting started group, its count and guide row, or none
        // the Orchestrator's intro, as its starting instructions say: the stand-in Claude runs the two commands for real (mock-agent MOCK_BASH), as the agent, with this build's coral-board and coral-agent
        const launchSent = await ev(`window.__realLaunch`), steps = (launchSent?.agents?.[0]?.prompt || '').split('\n').filter(l => /^\d\. coral-/.test(l)).map(l => l.slice(3));
        check(steps.length === 2, 'the real launch carried the two intro steps: ' + JSON.stringify(steps));
        const tools = require('node:path').dirname(mockPath), orch = started[0]; // Windows: the agent's PATH already starts with the tools folder (the launch sets it), and a PATH= prefix with ; and backslashes breaks sh -c
        const type = c => ev(`fetch('/api/sessions/live/' + encodeURIComponent(${JSON.stringify(orch.name)}) + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: ${JSON.stringify('MOCK_BASH wait ')} + ${JSON.stringify(process.platform === 'win32' ? '' : 'PATH=' + tools + ':"$PATH" ')} + ${JSON.stringify(c)}, agent_type: 'claude', session_id: ${JSON.stringify(orch.id)} }) }).then(r => r.status)`);
        check(await type(steps[0]) === 200, 'the goal step is typed');
        const tutorial = `fetch('/api/board/demo-team/goals?state=active').then(r => r.json()).then(d => (d.goals || []).find(g => g.title === 'Getting started tutorial')?.id || 0)`;
        await waitFor(tutorial, 'the Orchestrator made the Getting started tutorial goal', 20000);
        const goalId = await ev(tutorial);
        check(await type(steps[1].replace('<the goal number it printed>', String(goalId))) === 200, 'the upload step is typed');
        await needs();
        const guideRow = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => /getting-started/.test(r.innerText) && !r.matches('.nl-group-head'))`;
        await waitFor(`(document.querySelectorAll('#group-table-view .nl-group-toggle[aria-expanded=false]').forEach(b => b.click()), !!${guideRow})`, 'the guide, from the Orchestrator, in Needs you', 30000);
        const view = await ev(`(() => { const r = ${guideRow}, heads = [...document.querySelectorAll('#group-table-view .nl-group-head')].map(h => h.innerText); return { row: r.innerText, by: [r.getAttribute('aria-label') || '', ...[...r.querySelectorAll('[title],[aria-label]')].map(n => (n.getAttribute('title') || '') + ' ' + (n.getAttribute('aria-label') || ''))].join(' | '), key: r.dataset.needsKey || '', heads, all: document.getElementById('group-table-view').innerText }; })()`);
        check(/A 3-minute tour of Coral/.test(view.all) && /Orchestrator/.test(view.by) && !/welcome:/.test(view.key) && view.heads.some(h => /Getting started tutorial/.test(h)) && !/of \d+ done/.test(view.all), 'an ordinary review row from the Orchestrator, with its question, under the Getting started tutorial goal: ' + JSON.stringify(view).slice(0, 600));
        await shot('first-team-guide-1280');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await waitFor(`matchMedia('(max-width: 600px)').matches && !!${guideRow} && (${guideRow}).getClientRects().length > 0`, 'the guide row at 390', 8000);
        check(await ev(`(() => { const r = (${guideRow}).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && ${noCoral}; })()`), 'at 390 the guide row fits the screen, and nothing Coral-made is beside it');
        await shot('first-team-guide-390');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await waitFor(`!matchMedia('(max-width: 600px)').matches`, 'back at 1280');
        // the person dismisses it like any item: it does not come back
        await ev(`(${guideRow}).querySelector('.nl-check').click(); true`);
        await waitFor(`/1 selected/.test(document.querySelector('.nl-summary')?.textContent || '')`, 'the guide row selects');
        await ev(`[...document.querySelectorAll('.nl-summary button')].find(b => b.textContent === 'Dismiss').click(); true`);
        await waitFor(`!${guideRow}`, 'dismissed, the guide leaves Needs you', 8000);
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await coralReady(ev); await needs();
        await waitFor(`!!document.getElementById('group-table-view')`, 'Needs you again', 8000);
        // a row that must stay away is checked once the Inbox has read the server again: the files for review and the questions, forced (task #28064, was a fixed 1500 ms)
        const guideData = await ev(`Promise.all([import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)), import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true))]).then(() => import(${S} + 'inbox_reviews.js')).then(m => m.reviewItems().filter(r => /getting-started/.test(r.name || '')).map(r => ({ name: r.name, tags: r.tags })))`);
        const after = () => ev(`({ guide: !!${guideRow}, coralMade: !(${noCoral}), rows: [...document.querySelectorAll('#group-table-view .nl-row')].map(r => (r.dataset.needsKey || '') + ' | ' + r.innerText.slice(0, 70)) })`);
        check(guideData.length === 0, 'after a reload the server does not send the dismissed guide for review again: ' + JSON.stringify(guideData));
        await needs(); // Needs you drawn again from those reads: openInboxGroup draws the list (openGroupTable, then markReady('inboxListDrawn')) before it resolves, so the check below reads that draw, not a poll that can pass before it (QA Reviewer 2 on task #28064)
        check(await ev(`!${guideRow} && ${noCoral}`), 'after a reload the dismissed guide does not come back, and nothing Coral-made takes its place: ' + JSON.stringify(await after()));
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
