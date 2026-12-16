// Task #25098 (Beta Tester Phone walk of v2.1.31, L2, L4 and L5), checked at 390 and 1280.
// L2: the phone's menu said some things twice: Activity, and Teams (as a heading and as a folder).
//   It also had a "Boards" group that repeated the team chats.
//   Now each label is said once, and there is no Boards group.
// L4: the review sheet's header was crowded on a phone:
//   - "Scripts on" ran into the status words;
//   - the title was cut to "index.html · ve…" (the Version select already says the version);
//   - after a send-back, the preview's redraw brought back the six-line scripts banner.
//   Now the chip and the status have a gap, the phone's title is the file's name alone, and a redraw keeps the one-line bar.
// L5: the Inbox said "Group: Goal / Tasks: On", while a team page said "Group by goal / Show tasks".
//   Now a phone says "Group: …" and "Tasks: …" in both places. A computer keeps its words.
// Real Chrome against an isolated Coral. The viewer's routes are stubbed (helpers/artifact_versions_stub). Shots go to CORAL_SCREENSHOT_DIR when it is set.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shots = process.env.CORAL_SCREENSHOT_DIR || '';
    const shoot = async name => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); const { data } = await Page.captureScreenshot({ format: 'png' }); fs.writeFileSync(path.join(shots, name), Buffer.from(data, 'base64')); };
    const setTheme = t => ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}); true`);
    const bothThemes = async name => { for (const t of ['dark', 'light']) { await setTheme(t); await shoot(`${name}-${t}.png`); } await setTheme('dark'); };
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    const load = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await ev(`document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '*,*::before,*::after{transition:none!important;animation:none!important}' })); true`); };
    const B = 'ppw-' + Date.now().toString(36);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await load();
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator' })) < 300);
        const g = await ev(`fetch('/api/board/${B}/goals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Operator', title: 'A todo app', outcome: 'o', done_when: 'd' }) }).then(r => r.json())`);
        await api('PATCH', `/api/board/${B}/goals/${g.id}`, { subscriber_id: 'Operator', state: 'active' });
        await api('POST', `/api/board/${B}/tasks`, { title: 'Build it', body: 'x', created_by: 'orch', priority: 'medium', goal_id: g.id, assigned_to: 'orch' });
        // The Inbox's Group and Tasks chips are drawn only when Needs you has a row. The task above does not make one at once (a background pass does, later: DIAG under load showed /api/needs-you with count 0 and an empty-state Inbox without chips, task #26104), so the test asks the Operator a question itself and waits until the server lists it.
        assert.ok((await ev(`fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'orch', content: '@Operator which colour should the todo app use?', ask: true }) }).then(r => r.status)`)) < 300, 'the question to the Operator is posted');
        await waitFor(`fetch('/api/needs-you').then(r => r.json()).then(d => (d.count || 0) > 0)`, 'Needs you lists the question', 15000);
        // The drawer as a busy Coral draws it: chats of two CLIs, so the Inbox lists "By CLI" with a row each (a lettered badge, not a Material icon).
        // An empty test server has none, and a shard's server has them only after other suites made some: that was the flake (task #25281).
        const cliCounts = await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch; window.fetch = function (input, init) { const p = real.apply(this, arguments); if (!String(input && input.url || input).includes('/api/sessions/history/counts')) return p; return p.then(r => r.clone().json().then(d => new Response(JSON.stringify({ ...d, by_agent_type: { ...(d.by_agent_type || {}), claude: 3, codex: 2 } }), { status: r.status, headers: r.headers })).catch(() => r)); }; })();` });
        await load();

        // L2: the phone's menu, opened from the Inbox, with an agent running (the drawer's own Activity row is drawn only then)
        await ev(`import(${S} + 'state.js').then(m => { m.state.liveSessions = [{ session_id: 'ppw-1', name: 'ppw-1', agent_type: 'claude', board_project: '${B}', display_name: 'Orchestrator', working_directory: '/tmp' }]; window.switchNavTab('hub-inbox'); return true; })`);
        await waitFor(`!!([...document.querySelectorAll('#top-phone-menu, .phone-menu-btn')].find(e => e.getClientRects().length))`, 'the phone menu button', 15000);
        await waitFor(`import(${S} + 'state.js').then(m => typeof m.state.inboxFolderRows === 'function')`, 'the Inbox folders (the drawer lists them)', 15000);
        await waitFor(`import(${S} + 'state.js').then(m => (m.state.inboxFolderRows?.()?.sections || []).some(x => x.title === 'By CLI' && x.items.length === 2))`, 'the Inbox lists By CLI with its two CLIs', 15000);
        const openDrawer = async () => { await ev(`([...document.querySelectorAll('#top-phone-menu, .phone-menu-btn')].find(e => e.getClientRects().length)).click(); true`); await waitFor(`!document.getElementById('nav-more-menu').hidden && !!document.querySelector('#nav-more-menu .nav-drawer-head')`, 'the drawer opens', 10000); };
        await openDrawer();
        await waitFor(`[...document.querySelectorAll('#nav-more-menu .nav-drawer-group')].some(h => h.textContent.trim() === 'Teams')`, 'the drawer lists the teams', 10000).catch(() => {});
        const drawer = await ev(`(() => { const m = document.getElementById('nav-more-menu'); const label = e => (e.querySelector(':scope > .nav-drawer-label') || e.querySelector(':scope > span:not(.material-icons):not(.nav-more-drawn):not(.view-list-icon):not([class*=count])') || e).textContent.replace(/\\s*\\d+\\s*$/, '').trim(); return { heads: [...m.querySelectorAll('.nav-drawer-group')].map(h => h.textContent.trim()), items: [...m.querySelectorAll('.nav-more-item, [role=menuitem]')].filter(e => e.getClientRects().length).map(label) }; })()`);
        console.log('drawer', JSON.stringify(drawer));
        const said = [...drawer.heads, ...drawer.items].map(s => s.toLowerCase()), twice = said.filter((s, i) => said.indexOf(s) !== i);
        // a row's words are its .nav-drawer-label: Saved's drawn bookmark and a By CLI row's letter badge are spans too (view-list-icon), and read as "" they looked said twice once the CLI rows had loaded (task #25281)
        check(drawer.heads.includes('By CLI'), `L2: the drawer read had the By CLI rows it is meant to cover: ${JSON.stringify(drawer.heads)}`);
        check(drawer.items.every(Boolean), `L2: every menu item has words: ${JSON.stringify(drawer.items)}`);
        check(!twice.length, `L2: the menu says each label once; twice: ${JSON.stringify([...new Set(twice)])}`);
        check(!(said.includes('computers') && said.includes('computer status')), `L2: Computers and "Computer status" read as the same place: ${JSON.stringify(drawer.items)}`);
        check(!drawer.heads.includes('Boards'), `L2: no Boards group: ${JSON.stringify(drawer.heads)}`);
        await shoot('menu-390-dark.png');
        await ev(`document.getElementById('nav-drawer-scrim')?.click(); true`);
        await Page.removeScriptToEvaluateOnNewDocument({ identifier: cliCounts.identifier }); // the rest of the walk reads the server's own counts

        // L5: Group and Tasks, said the same way in the Inbox and on a team page (a phone)
        await ev(`localStorage.setItem('coral-inbox-group-mode', 'goal'); true`);
        await load();
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        // Needs you is selected until it is the one showing, and the chip is read in the same in-page step. switchNavTab('hub-inbox') opens the Inbox on the group it last had (Saved, under load) AFTER the one selectInboxTab call above had run, so a single call left the Saved list on screen and no Group chip (task #26104: DIAG showed group-table-view with "Sort: Newest saved").
        const inboxWords = await ev(`import(${S} + 'inbox_tab.js').then(m => new Promise(res => { const t0 = Date.now(); let last = 0; const read = () => [...document.querySelectorAll('.nl-phone-chip')].filter(c => c.getClientRects().length).map(c => c.textContent.replace(/\\s+/g, ' ').trim()); const tick = () => { const w = read(); if (w.some(x => /^Group/.test(x)) || Date.now() - t0 > 15000) return res(w); if (Date.now() - last > 400) { last = Date.now(); m.selectInboxTab('needs'); } setTimeout(tick, 50); }; tick(); }))`);
        await bothThemes('chips-inbox-390');
        await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'needs' }); true`);
        await waitFor(`[...document.querySelectorAll('.team-needs-list .nl-visible-group button, #team-panel-needs .nl-visible-group button')].some(b => b.getClientRects().length)`, 'the team page Group control', 15000);
        const teamWords = await ev(`[...document.querySelectorAll('#team-panel-needs .nl-visible-group button, .team-needs-list .nl-visible-group button')].filter(b => b.getClientRects().length).map(b => b.textContent.replace(/\\s+/g, ' ').trim())`);
        console.log('chips', JSON.stringify({ inboxWords, teamWords }));
        const groupOf = list => list.find(w => /^Group/.test(w)) || '';
        check(groupOf(teamWords).startsWith('Group: ') && groupOf(inboxWords).startsWith('Group: '), `L5: a phone says "Group: …" in both places: Inbox ${JSON.stringify(inboxWords)}, team page ${JSON.stringify(teamWords)}`);
        const tasksOf = list => list.find(w => /tasks/i.test(w)) || '';
        if (tasksOf(teamWords) && tasksOf(inboxWords)) check(tasksOf(teamWords).replace(/: (On|Off)$/, '') === tasksOf(inboxWords).replace(/: (On|Off)$/, ''), `L5: Tasks is said the same way: ${JSON.stringify({ inboxWords, teamWords })}`);
        const names = await ev(`[...document.querySelectorAll('#team-panel-needs .nl-visible-group button, .team-needs-list .nl-visible-group button')].filter(b => b.getClientRects().length).map(b => b.getAttribute('aria-label') || b.textContent.trim())`);
        check(names.some(n => n === 'Group by goal'), `L5: the toggle keeps its spoken name: ${JSON.stringify(names)}`);
        await bothThemes('chips-team-390');

        // L4: the review sheet's header on a phone: Scripts on, the status, the title, after a send-back and after approval
        for (const [w, h, mobile] of [[390, 844, true], [1280, 820, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await load();
            await ev(STUB);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'index.html', board: 'team-a', from: 'Orchestrator · team-a' })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer .av-current')`, `${w}: the viewer and its versions`, 12000);
            // The header is measured once it is built: the ⋯ button has a width, the actions group (Approve, Request changes) has a width when any of its buttons is shown (a viewer opened outside a review hides them all, and since task #26945 the comment icon sits after Share, not in that group), and the header's boxes are the same on two reads in a row. Right after the versions load a loaded machine still had the actions at 0 px and the × on a second row (task #26104: 1280, 'artifact-viewer-actions:0@74').
            await waitFor(`(() => { const h = document.querySelector('#artifact-viewer .artifact-viewer-header'); if (!h) return false; const a = h.querySelector('.artifact-viewer-actions'); if (a && ${w} >= 1000 && [...a.children].some(c => c.getClientRects().length) && !a.getBoundingClientRect().width) return false; const m = h.querySelector('.artifact-viewer-more'); if (!m || !m.getBoundingClientRect().width) return false; const snap = [...h.children].filter(k => k.getClientRects().length).map(k => { const r = k.getBoundingClientRect(); return [k.className, Math.round(r.left), Math.round(r.top), Math.round(r.width)].join(); }).join('|'); const same = window.__hdrSnap === snap; window.__hdrSnap = snap; return same; })()`, `${w}: the review header is built and still`, 12000);
            const head = async (state, tag) => {
                await ev(`(() => { const c = document.querySelector('#artifact-viewer .artifact-viewer-scriptson'); if (c) c.hidden = false; const s = document.querySelector('#artifact-viewer .artifact-review-state'); if (s) { s.textContent = ${JSON.stringify(state)}; s.hidden = false; } return true; })()`);
                // no wait: the getBoundingClientRect reads below lay out the changed words first (task #25189)
                const m = await ev(`(() => { const q = s => document.querySelector('#artifact-viewer ' + s), chip = q('.artifact-viewer-scriptson'), st = q('.artifact-review-state'), t = q('.artifact-viewer-title'), v = q('.artifact-viewer-version'); const c = chip.getBoundingClientRect(), r = st && st.getClientRects().length ? st.getBoundingClientRect() : null; const dot = r && /\u00b7/.test(getComputedStyle(st, '::before').content) ? 8 : 0, x = q('.artifact-viewer-close').getBoundingClientRect(), n = t.getBoundingClientRect(); return { gap: r ? Math.round(Math.abs(r.top - c.top) < 4 ? r.left - c.right + dot : 99) : 99, closeRow: Math.abs((x.top + x.bottom) / 2 - (n.top + n.bottom) / 2) < 12, kids: [...document.querySelector('#artifact-viewer .artifact-viewer-header').children].filter(k => k.getClientRects().length).map(k => k.className.split(' ')[0] + ':' + Math.round(k.getBoundingClientRect().width) + '@' + Math.round(k.getBoundingClientRect().top)).join(' '), title: t.textContent, cut: t.scrollWidth > t.clientWidth + 1, version: !!v && v.getClientRects().length > 0 }; })()`);
                console.log(tag, JSON.stringify(m));
                return m;
            };
            const sent = await head('Changes requested: waiting for a new version from Orchestrator. Approving now approves this version as it is.', `${w}-sent`);
            check(sent.gap >= 6, `L4 ${w}: "Scripts on" and the status are apart (${sent.gap} px)`);
            check(sent.closeRow, `L4 ${w}: × stays on the name's row: ${JSON.stringify(sent)}`);
            if (mobile) check(!sent.version, `L4 ${w}: the phone title is the file name; the Version select says the version: ${JSON.stringify(sent)}`);
            await bothThemes(`review-sent-${w}`);
            const ok = await head('Approved Dec 8, 2026, 6:29 AM', `${w}-approved`);
            check(ok.gap >= 6 && ok.closeRow, `L4 ${w}: after approval too: ${JSON.stringify(ok)}`);
            await bothThemes(`review-approved-${w}`);
        }
        // L4: the scripts bar, drawn again for a version already allowed (a send-back redraws the preview), is the one-line bar; its whole words stay its description
        const bar = await ev(`import(${S} + 'artifact_scripts.js').then(m => { const w = document.createElement('div'); document.body.append(w); m.drawScripted(w, { html: '<p>x</p>', name: 'index.html', hex: '${H3}', turnOff() {} }); const b = w.querySelector('.artifact-scripts-bar'), out = { text: b.firstChild.nodeValue, short: b.classList.contains('artifact-scripts-bar-short'), described: (b.getAttribute('aria-description') || '').length }; w.remove(); return out; })`);
        console.log('bar', JSON.stringify(bar));
        check(bar.short && bar.described > 100, `L4: a redraw keeps the one-line bar with its whole words as its description: ${JSON.stringify(bar)}`);

        assert.deepEqual(problems, [], 'phone polish problems:\n' + problems.join('\n'));
        console.log('PASS phone polish: the menu says each label once, the review sheet header is apart and one line, Group and Tasks read alike');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
