// One-line tips where the words are (#10074 area 2, Desktop #10070 and Mobile #10069): a newcomer hovering a term finds what it means without leaving the screen. Copy only, no renames.
//  - New agent: each Permission mode option says what it lets the agent do (Plan, Accept edits, Auto, Bypass permissions vs Don't ask are told apart), the provider list names the plain terminal "Plain terminal (no AI)", Thinking, Flags
//    and Tool permissions each say what they are.
//  - The top tabs (Inbox, Automations, Docs) and the Inbox's Needs you and Artifacts rows say what is behind them (Artifacts: "Files agents shared").
//  - The agent header's icons say what they do (Chat view, Terminal view, open in its own window, show or hide the side panel).
// 1280 px; isolated dev server over CDP, through agent_view_harness.js.
const { connect } = require('./agent_view_harness');
const { install: installNA, openNewAgent, stubCliChecks } = require('./helpers/new_agent');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await sleep(350); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // sleep-ok: a picture waits for the paint
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await installNA(ev);

        // the top tabs
        const tabs = await ev(`Object.fromEntries(['hub-inbox', 'automations', 'docs'].map(k => [k, (document.getElementById('nav-tab-' + k) || {}).title || '']))`);
        check('the Inbox, Automations and Docs tabs say what is behind them', /waiting|needs you/i.test(tabs['hub-inbox']) && /schedule|run/i.test(tabs.automations) && /how coral works|docs|guide/i.test(tabs.docs), JSON.stringify(tabs));

        // the Inbox's rows
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`[...document.querySelectorAll('.view-list-name')].some(n => n.textContent === 'Needs you')`, 'the Inbox rows', 10000);
        const rows = await ev(`Object.fromEntries(['Needs you', 'Artifacts'].map(n => { const b = [...document.querySelectorAll('.view-list-name')].find(x => x.textContent === n); return [n, b ? (b.closest('button') || {}).title || '' : null]; }))`);
        check('Needs you and Artifacts say what they hold (Artifacts: files agents shared)', /waiting|question|permission|review/i.test(rows['Needs you'] || '') && /^Files agents shared/i.test(rows.Artifacts || ''), JSON.stringify(rows));
        await shot('tips-inbox-1280');

        // the agent header's icons
        await ev(`window.switchNavTab('agents'); window.__m.add('tip-agent', 'T', 2, { sleeping: false }); window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        const head = await ev(`Object.fromEntries(['terminal-open-window-link', 'popout-panel-toggle-btn', 'chat-find-btn'].map(id => { const e = document.getElementById(id); return [id, e ? { title: e.title, name: e.getAttribute('aria-label') } : null]; }))`);
        check('the header icons have a tip that says what they do and a name that agrees', /own window/i.test(head['terminal-open-window-link'].title) && /files, tasks and notes/i.test(head["popout-panel-toggle-btn"].title) && /find/i.test(head['chat-find-btn'].title) && Object.values(head).every(h => h.name && h.name.length > 2), JSON.stringify(head));

        // the New agent dialog
        await openNewAgent(ev, waitFor);
        const dlg = await ev(`(() => { const o = [...(window.__na.dialog() || document).querySelectorAll('.acf-permission-mode option')].map(x => [x.value, x.title]); const t = [...document.querySelectorAll('.acf-agent-type option')].find(x => x.value === 'terminal'); const root = window.__na.dialog() || document, q = s => (root.querySelector(s) || {}).title || '';
            return { modes: Object.fromEntries(o), terminal: t ? t.textContent : null, thinking: q('.acf-thinking'), flags: q('.acf-flags'), tools: q('.acf-tools-details summary') }; })()`);
        const m = dlg.modes;
        check('each Permission mode says what it lets the agent do, and Bypass and Don\'t ask are told apart', ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions', 'dontAsk'].every(k => (m[k] || '').length > 10) && /reads only/i.test(m.plan) && /edit/i.test(m.acceptEdits) && /protected|isolated/i.test(m.bypassPermissions) && /approved|pre-approved/i.test(m.dontAsk) && m.bypassPermissions !== m.dontAsk, JSON.stringify(m));
        // the tips are per CLI (#10000): Auto has safety checks on Claude only, Antigravity uses its own Auto (5079c79eb1, task #28175), and they follow the agent type
        const autoTip = async type => ev(`(() => { const d = window.__na.dialog(), t = d.querySelector('.acf-agent-type'); t.value = ${JSON.stringify(type)}; t.dispatchEvent(new Event('change', { bubbles: true })); const o = [...d.querySelectorAll('.acf-permission-mode option')].find(x => x.value === 'auto'); return o ? o.title : null; })()`);
        const claudeAuto = await autoTip('claude'), agyAuto = await autoTip('agy'), piAuto = await autoTip('pi'), codexAuto = await autoTip('codex'), backAuto = await autoTip('claude');
        check('Auto\'s tip follows the agent type: safety checks for Claude only, Antigravity\'s own Auto (asking where it has none, no safety checks claimed; 5079c79eb1), no prompts at all for Pi, the sandbox for Codex, and back for Claude', /safety checks/.test(claudeAuto) && !/no safety checks/.test(claudeAuto) && agyAuto === 'Antigravity uses its own Auto mode when supported; otherwise it asks before acting.' && /no permission prompts/.test(piAuto) && /sandbox/i.test(codexAuto) && backAuto === claudeAuto, JSON.stringify([claudeAuto, agyAuto, piAuto, codexAuto]));
        check('the plain terminal is named "Plain terminal (no AI)" in the agent list', dlg.terminal === 'Plain terminal (no AI)', String(dlg.terminal));
        check('Thinking, Flags and Tool permissions each say what they are', /how hard/i.test(dlg.thinking) && /options|command/i.test(dlg.flags) && /allow|without asking|tools/i.test(dlg.tools), JSON.stringify([dlg.thinking, dlg.flags, dlg.tools]));
        await shot('tips-new-agent-1280');

        // Settings > Agents (its team rows, Attach files and artifact reminders, moved to the team controls in #16830's 428436bb5): each row says what it does in one visible line, or behind its Learn more (the longer note stays behind it either way)
        await ev(`window.hideLaunchModal && window.hideLaunchModal(); window.showSettingsModal(); true`);
        await waitFor(`getComputedStyle(document.getElementById('settings-modal')).display !== 'none'`, 'Settings', 8000);
        await ev(`document.getElementById('settings-tab-agents').click(); true`);
        await sleep(600); // sleep-ok: the pane is drawn when its tab is picked
        const rowsHelp = await ev(`Object.fromEntries(['settings-working-dir', 'settings-auto-resume', 'settings-auto-goals', 'settings-agent-low-priority'].map(id => { const e = document.getElementById(id), row = e && e.closest('.sv-row'), h = row && [...row.querySelectorAll('.sv-help')].find(x => x.getClientRects().length > 0 && x.textContent.trim()); return [id, h ? h.textContent.trim() : null]; }))`);
        // Hook trust moved to Codex Advanced (#20522): read its help where the
        // person can actually see it, and pin both the pane and the fold.
        await stubCliChecks(ev); // description checks do not depend on host CLI installations
        await ev(`document.getElementById('settings-tab-providers').click(); document.getElementById('settings-provider-advanced-codex').open = true; true`);
        await waitFor(`document.getElementById('settings-codex-trust-hooks').getClientRects().length > 0`, 'Codex hook trust visible in Advanced');
        const hook = await ev(`(() => { const e=document.getElementById('settings-codex-trust-hooks'), row=e.closest('.sv-row'), h=[...row.querySelectorAll('.sv-help')].find(x=>x.getClientRects().length>0&&x.textContent.trim()); return {pane:e.closest('.settings-pane').id, fold:e.closest('details').id, help:h&&h.textContent.trim()}; })()`);
        rowsHelp['settings-codex-trust-hooks'] = hook.pane === 'settings-pane-providers' && hook.fold === 'settings-provider-advanced-codex' ? hook.help : null;
        // a row passes with a visible one-line hint OR a Learn more / More that holds it: the pane's word budget wins (simple to start, #10324; settings_text_budget_browser)
        check('each Agents row and Codex Advanced hook-trust row has a one-line description, visible or behind Learn more', Object.values(rowsHelp).every(t => t && ((t.length > 15 && t.length < 110) || /^(learn )?more$/i.test(t))), JSON.stringify(rowsHelp));
        await shot('tips-settings-agents-1280');
    } finally { await client.close(); }
    if (results.some(x => !x)) { console.error(`${results.filter(x => !x).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} tip checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
