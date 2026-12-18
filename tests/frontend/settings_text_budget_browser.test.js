// How much text each Settings group shows before anything is opened (the usability pass, #5985: "help people get to the setting, then expand it with more info if necessary"). The words a person
// can see in a group are counted (text nodes whose whole path is shown; a select's options are not text); a group that has been cut has a budget, so a paragraph that creeps back fails here. The
// long explanations are behind each row's (i): a button with aria-expanded that controls its text, and the text still describes its control. Read as a computer connected to Coral Hub at Launch, with
// every Hub row shown (the largest the Coral Hub and remote access group gets). What the server holds is stood in for too: no terminal logs and no kept worktrees (a suite that ran before on the same server leaves a log of an ended agent, which adds its row's words). Drives Chrome over CDP against the isolated dev server; the cloud routes are stood in for the page's fetch.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

// LA2 adds 96 words for the six readable permission modes and warning lines.
// ST6 adds a visible short help line where there used to be only a closed More.
// #15950: Agents 262 to 269 (+7: the Custom permission modes block, its title (3), Learn more (2) and Add a custom mode (4)).
// #16109 adds 18 visible words: Share through Coral Hub (4), its short rule (12), Sharing details (2).
// Keep the old section budgets plus the words in those authored lines (HELP_LINES /
// HINTS); long explanations remain in Docs and never inflate the dialog.
// Notifications includes the existing Inbox block; retain an allowance of 220 words for its labels/help and team notice (180 until #17022 and #17169 added the "Needs Desktop alerts on." lines and the test-alert row; #18814).
// #17210: Files and Git +17 for the preview-size label and help.
const BEFORE = { 'Coral Hub and remote access':186, 'Storage and backup':151, Updates:20, 'Teams and Chief':80, Appearance:80, Notifications:72+220, 'Files and Git':40, 'Security and privacy':61 };
// #18814: Files and Git +1 (the Reset word beside a setting that is not at its default)
// #18814: Storage and backup +4 (the Hub share row's rule and its Sharing details link, shown since #16599's Dropbox rows)
// #17538: Storage and backup +22 (Local backup heading, the data-folder path, Copy path button, and the one-line backup note)
const HELP_WORDS = { 'Coral Hub and remote access':80, 'Storage and backup':21+18+22+4, Updates:6, 'Teams and Chief':12, Appearance:22, 'Files and Git':8+1+17, 'Security and privacy':17 };
// #16725: measured 112 visible Defaults words on current main, with Advanced closed; no inherited Agents allowance.
// #22081: Coral Hub and remote access +26 for the pairing box (#21908: its heading, one intro line and the Pair a browser or phone button; 31 words) less the 5 the join-keys note lost: 266 to 292.
// Task #26370: Defaults 112 to 115 (+3): the auto_goals short help line went from "Haiku names goals." (3) to "Off by default. Uses your Claude." (6), as approved.
const BUDGET = { ...Object.fromEntries(Object.entries(BEFORE).map(([k,v])=>[k,v+(HELP_WORDS[k]||0)])), Defaults:115 };
BUDGET['Coral Hub and remote access'] += 26;
// Task #26045: Teams and Chief +159, the Chief setup (its intro, preview, Manage checks and sources and its eight fields' labels and help), in this pane since 428436bb58 (Nov 13). It mounts after the pane is shown, and the count was taken before it on most runs (251 on a fast one).
BUDGET['Teams and Chief'] += 159;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await client.Emulation.setFocusEmulationEnabled({ enabled: true });
        // the normal state: a browser that has not been asked for alerts (a headless one reports denied, which shows the blocked line)
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { Object.defineProperty(Notification, 'permission', { get: () => 'default', configurable: true }); } catch (e) {}` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`(async () => { await window.__coral.buildAllLazy(); const real = window.fetch; const json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
            window.fetch = async (u, o = {}) => { const p = String(u); if (p.split('?')[0].endsWith('/api/board/projects')) return json([]); if (p.split('?')[0].endsWith('/api/cloud/link-keys')) return json({ keys: [] }); if (p.endsWith('/api/cloud/status')) return json({ configured: true, state: 'connected', hub_url: 'https://app.coralhub.dev', label: 'my-mac', server_id: 'srv_x', max_mode: 'launch', max_mode_saved: true, allow_hub_auto_accept: true, redact_tokens: true, hub_relaunch_updates: true, hub_cross_team_settings: true, allow_hub_auto_accept_changed: { by: 'hub', user: 'hub-user-3f2a', at: '2026-10-21T20:15:00Z' } }); if (/hub-operator/.test(p)) return json({ linked: true, disabled: false, recent_actions: [] }); if (p.split('?')[0].endsWith('/api/system/terminal-logs')) return json({ files: 0, bytes: 0, ended: { count: 0, bytes: 0 } }); if (p.split('?')[0].endsWith('/api/worktrees')) return json({ worktrees: [] }); return real(u, o); };
            const cc = await import((window.__coralStatic || '/static/') + 'cloud_connect.js'); cc.initCloudConnect(); await cc.loadCloudStatus(); return true; })()`);
        await ev(`window.showSettingsModal().then(() => true)`);
        await waitFor(`getComputedStyle(document.getElementById('settings-modal')).display !== 'none'`, 'the dialog open', 8000);
        await waitFor(`!!document.getElementById('settings-tab-network')`, 'the Settings dialog', 8000);
        await waitFor(`document.querySelectorAll('#settings-modal .settings-hint-line').length > 5`, 'the hint lines', 8000);
        // General opens on what people change first: Theme, then the default agent. The render engine is engine jargon (#6383 rank 12): it is behind a disclosure of its own.
        await ev(`document.getElementById('settings-tab-general').click(); true`);
        await waitFor(`!!document.querySelector('#settings-pane-general:not([hidden])')`, 'General open', 6000);
        const seen = id => ev(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && e.checkVisibility({ checkVisibilityCSS: true }); })()`);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#settings-pane-general select')].filter(e => e.checkVisibility({ checkVisibilityCSS: true })).slice(0, 2).map(e => e.id)`), ['settings-theme', 'settings-terminal-font-size'], 'Theme, then terminal display');
        // ST2b: drawing engine is in Appearance Advanced.
        await ev(`document.getElementById('settings-tab-general').click(); true`);
        await waitFor(`!!document.querySelector('#settings-pane-general:not([hidden])')`, 'Terminal open', 6000);
        assert.equal(await seen('settings-renderer-select'), false, 'the render engine is not shown until its disclosure opens');
        await ev(`document.querySelector('#settings-pane-general .settings-engine-more > summary').click(); true`);
        assert.equal(await seen('settings-renderer-select'), true, 'and is there when it does');
        await ev(`document.querySelector('#settings-pane-general .settings-engine-more').open = false; true`);
        await ev(`document.getElementById('settings-tab-general').click(); true`);
        await waitFor(`!!document.querySelector('#settings-pane-general:not([hidden])')`, 'General open again', 6000);
        // The shared lazy permission list must be drawn before measuring Defaults.
        await ev(`import((window.__coralStatic || '/static/') + 'permission_mode_list.js').then(m => m.modeList(document.getElementById('settings-permission-mode'))).then(() => true)`);
        await waitFor(`getComputedStyle(document.querySelector('#settings-permission-mode + .seg-list .seg-btn')).display === 'grid'`, 'permission list stylesheet ready');
        const groups = await ev(`[...document.querySelectorAll('#settings-tabs [role=tab]')].map(b => ({ id: b.id, name: b.querySelector('.settings-tab-name').textContent.trim() }))`);
        for (const g of groups) {
            await ev(`document.getElementById(${JSON.stringify(g.id)}).click(); true`);
            await waitFor(`(() => { const p = document.querySelector('#settings-modal .settings-pane:not([hidden])'); return !!p && p.dataset.group === ${JSON.stringify(g.id.replace('settings-tab-', ''))}; })()`, `${g.name} shown`, 4000);
            await waitFor(`!/Loading…|Couldn't read/.test(document.querySelector('#settings-modal .settings-pane:not([hidden])').textContent)`, `${g.name} loaded`, 6000).catch(() => {}); // the count is of the settled pane (a pane that never settles is counted as it is)
            if (g.id === 'settings-tab-notifications') await waitFor(`document.getElementById('settings-inbox-teams')?.children.length > 0`, 'included teams have loaded before counting Notifications', 8000);
            if (g.id === 'settings-tab-chief') await waitFor(`(() => { const h = document.getElementById('settings-chief-host'); return !!h && !!h.querySelector('.chief-preview .chief-preview-name') && /Serve the Chief page/.test(h.textContent); })()`, 'the Chief setup has mounted before counting Teams and Chief', 8000); // it mounts on its own when the pane is shown (an import and three reads): counted before it, the pane was the team rows alone, and a fast machine counted it with them (task #26045)
            if (g.id === 'settings-tab-network') await waitFor(`!!document.querySelector('#hub-join-keys .hub-key-toolbar')`, 'join keys have loaded before counting Network', 8000);
            await ev(`(() => { const r = document.getElementById('settings-tools-folder-row'); if (r) r.hidden = true; return true; })()`); // the normal state has no warning row: a Windows runner shows it for real (its tools folder is a temp folder), and the 64-word state with it is checked on its own
            const measureWords = () => ev(`(() => { const pane = document.querySelector('#settings-modal .settings-pane:not([hidden])'); let n = 0;
                const shown = e => { for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.display === 'none' || s.visibility === 'hidden' || p.hidden) return false; const d = p.parentElement; if (d && d.tagName === 'DETAILS' && !d.open && p.tagName !== 'SUMMARY') return false; /* a closed disclosure hides what is in it */ } return true; };
                const w = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
                for (let t = w.nextNode(); t; t = w.nextNode()) { const e = t.parentElement; if (!e || e.closest('select, option, script, style, .material-icons, .sv-fold-note') || !shown(e)) continue; n += t.nodeValue.trim().split(/\\s+/).filter(Boolean).length; }
                return n; })()`);
            const words = await measureWords();
            if (g.name === 'Defaults') {
                const initial = await ev(`document.getElementById('settings-permission-mode').value`);
                for (const mode of ['default','plan','acceptEdits','auto','bypassPermissions','dontAsk']) {
                    await ev(`document.getElementById('settings-permission-mode').value=${JSON.stringify(mode)};true`);
                    const modeWords = await measureWords();
                    console.log(`Defaults ${mode}: ${modeWords} words (budget ${BUDGET.Defaults})`);
                    assert.ok(modeWords <= BUDGET.Defaults, `Defaults ${mode} exceeds the unchanged budget: ${modeWords}`);
                }
                await ev(`document.getElementById('settings-permission-mode').value=${JSON.stringify(initial)};true`);
            }
            console.log(`${g.name}: ${words} words (budget ${BUDGET[g.name] ?? "none"})`);
            const seenText = words > (BUDGET[g.name] ?? Infinity) ? await ev(`(() => { const pane = document.querySelector('#settings-modal .settings-pane:not([hidden])'); const out = []; const shown = e => { for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.display === 'none' || s.visibility === 'hidden' || p.hidden) return false; const d = p.parentElement; if (d && d.tagName === 'DETAILS' && !d.open && p.tagName !== 'SUMMARY') return false; } return true; }; const w = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT); for (let t = w.nextNode(); t; t = w.nextNode()) { const e = t.parentElement; if (!e || e.closest('select, option, script, style, .material-icons, .sv-fold-note') || !shown(e)) continue; const v = t.nodeValue.trim(); if (v) out.push(v.slice(0, 80)); } return out; })()`) : null;
            if (!process.env.TB_DUMP && BUDGET[g.name] !== undefined) assert.ok(words <= BUDGET[g.name], `${g.name} shows ${words} words, budget ${BUDGET[g.name]}: ${JSON.stringify(seenText)}`);
        }

        if (process.env.TB_DUMP) assert.fail('TABLE ' + global.__tb.join(' | '));
        await ev(`(() => { const d = document.getElementById('net-advanced'); if (d) d.open = true; return true; })()`); // the self-hosted Hub keys are under Settings' Advanced fold (#25097); their guide inside starts open
        assert.equal(await ev(`document.querySelector('#hub-join-keys details').open`), true, 'the approved connection guide starts open');
        assert.match(await ev(`document.querySelector('#hub-join-keys details').innerText`), /SSH connection[\s\S]*HTTP connection/, 'both connection methods stay available');
        // every Hub row has its explanation as a visible hint line under its label (#7405: the (i) buttons are gone), the control still described by it; a long one shows a first line and a Learn more that opens the rest, by keyboard too
        await ev(`document.getElementById('settings-tab-network').click(); true`);
        const rows = await ev(`[...document.querySelectorAll('#settings-cloud .settings-cloud-switch-row:not([hidden]), #settings-cloud .settings-cloud-mode:not([hidden])')].map(r => { const h = r.matches('.settings-cloud-mode') ? r.querySelector('#settings-cloud-mode-levels') : r.querySelector('.settings-hint-line'); const input = r.querySelector('input[type=checkbox], select'); const d = ((input && input.getAttribute('aria-describedby')) || '').split(' '); return { id: r.id, hint: !!h, info: !!r.querySelector('.settings-info-btn'), words: h ? h.textContent.trim().split(/\\s+/).length : 0, describes: !!h && d.some(x => x && (h.id === x || !!h.querySelector('#' + CSS.escape(x)))) }; })`);
        assert.ok(rows.length >= 5, 'the Hub rows are shown: ' + JSON.stringify(rows.map(r => r.id)));
        for (const r of rows) {
            assert.equal(r.hint, true, `${r.id}: has its hint line`); assert.equal(r.info, false, `${r.id}: no (i)`); assert.ok(r.words > 3);
            assert.ok(r.describes, `${r.id}: the control is still described by the text`);
        }
        await ev(`document.querySelectorAll('#settings-cloud details.settings-cloud-more').forEach(d => { d.hidden = false; d.open = true; }); true`); // the permissions are behind the closed "More Coral Hub permissions" (#6579)
        const learn = '#settings-cloud-redact-row a.sv-learn';
        assert.deepEqual(await ev(`(() => { const a=document.querySelector('${learn}'); return {href:a.getAttribute('href'), help:!!a.closest('.sv-help'), keyboard:a.tabIndex>=0, text:a.textContent}; })()`), {href:'/docs/hub?audience=agent', help:true, keyboard:true, text:'Learn more'});
        await ev(`document.querySelector('${learn}').focus(); true`);
        assert.equal(await ev(`document.activeElement.matches('${learn}')`), true, 'the Docs link takes keyboard focus');
        console.log('PASS Settings shows its hints, the long ones in Docs');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
