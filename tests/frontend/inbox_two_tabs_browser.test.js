const { expandGoals } = require('./helpers/needs_ledger');
// #19904 (the approved two-tab mock): Needs you has two tabs. Waiting on you (default) holds what waits on the Operator; Waiting on an agent holds the files the Operator sent back, each with its agent's state (Awake, Asleep, Archived), Wake for an asleep one and Start agent for an archived one, and the quiet actions in place of Approve / Request changes. Only the first tab is counted in the badge. 1280 and 390, light and dark.
// Task #27128 (the Operator 2026-12-16: rows as tall as any other): a Waiting on an agent row is one title line and one quote line; what waits stays a plain item of that line, drawn inside the row.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'sent-back-' + Date.now().toString(36), failures = [];
    const row = name => `[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].find(r=>r.textContent.includes(${JSON.stringify(name)}))`;
    const badge = () => ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`);
    const marker = name => ev(`!![...(${row(name)}).querySelectorAll('.inbox-new-comments')].find(t => /[1-9][0-9]* new comments?/.test(t.textContent))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `localStorage.removeItem('coral-inbox-agent-state');localStorage.removeItem('coral-inbox-agent-group');` });
        for (const width of [1280, 390]) {
            try {
                await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
                await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Review Writer',job_title:'Writer'})}).then(r=>r.status)`), 200);
                await ev(`(() => {
                    localStorage.removeItem('coral-inbox-needs-filters'); localStorage.removeItem('coral-inbox-needs-tab');
                    const style = document.createElement('style'); style.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(style);
                    window.__commentReads = [];
                    const mk = (i, name, tags, news) => ({ id: i.toString(16).padStart(64, '0'), name, media_type: 'text/plain', size: 30, created_at: new Date(Date.now() - (10 - i) * 60000).toISOString(), task_id: 0, source: 'upload', available: true, session_id: 'writer-a', produced_by: 'Writer A', tags, ...(news ? { new_comments: news } : {}) });
                    const sb = (i, name, sid, who) => ({ ...mk(i, name, ['for review', 'changes requested'], 0), session_id: sid, produced_by: who, review: { state: 'changes requested', at: new Date(Date.now() - i * 60000).toISOString() } });
                    window.__reviewItems = [mk(1, 'Quiet file.txt', ['for review'], 0), sb(2, 'Awake file.txt', 'sess-awake', 'Writer A'), sb(3, 'Asleep file.txt', 'sess-asleep', 'Writer B'), { ...sb(4, 'Archived file.txt', 'sess-archived', 'Writer C'), waits_on_this: { count: 1, top_title: 'Publish the notes', priority: 'high', closes_goal: 'Release process' } }];
                    import((window.__coralStatic || '/static/') + 'state.js').then(m => { const live = (id, n, extra) => ({ session_id: id, name: n, display_name: n, agent_type: 'claude', working: false, board_project: '${team}', ...extra }); m.state.liveSessions = [live('sess-awake', 'Writer A', {}), live('sess-asleep', 'Writer B', { sleeping: true, last_timestamp: new Date(Date.now() - 2 * 3600000).toISOString() }), live('sess-archived', 'Writer C', { archived: true, sleeping: true })]; });
                    window.__commentsFail = false; window.__tagReads = [];
                    const original = window.fetch, json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
                    window.fetch = (url, opts = {}) => {
                        const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__reviewItems}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                        if (u.pathname === '/api/settings' && opts.method === 'PUT') return json({ ok: true }); // the page's own settings saves (the first team row's) never reach the server, so no run leaves a setting changed
                        if (u.pathname === '/api/waiting-on-agent') return window.__waitingFail ? json({ error: 'not available' }, 500) : json({ items: (window.__waiting || []) });
                        if (u.pathname === '/api/board/${team}/artifacts') {
                            const tag = u.searchParams.get('tag'); window.__tagReads.push(tag);
                            const items = window.__reviewItems.filter(a => !tag || a.tags.includes(tag) || (tag === 'for review' && a.new_comments > 0 && /approved|denied/.test(a.tags.join(' ')) && !a.tags.some(x => ['saved', 'ignored', 'superseded'].includes(x)))); // the server's rule (#12097): the for-review list also holds a decided file with news
                            return json({ project: '${team}', artifacts: items, has_more: false });
                        }
                        if (u.pathname.startsWith('/api/board/${team}/artifacts/') && u.pathname.endsWith('/tags')) {
                            const id = u.pathname.split('/').at(-2), body = JSON.parse(opts.body);
                            window.__reviewItems.find(a => a.id === id).tags = body.tags; return json({ tags: body.tags });
                        }
                        const parts = u.pathname.split('/');
                        if (parts[1] === 'api' && parts[2] === 'artifacts' && /^[0-9a-f]{64}$/.test(parts[3]) && parts[4] === 'comments' && !parts[5]) { // the Operator reading the thread: the server marks it seen
                            if (window.__commentsFail) return json({ error: 'down' }, 500);
                            window.__commentReads.push(parts[3]);
                            const it = window.__reviewItems.find(a => a.id === parts[3]); if (it) delete it.new_comments;
                            return json({ comments: parts[3] === (2).toString(16).padStart(64, '0') ? [{ id: 7, parent_id: null, anchor: { whole: true }, body: 'Changes requested: please add a summary table at the top and fix the date in section 2', mine: true, author: { kind: 'owner', name: 'You' }, created_at: new Date().toISOString() }] : [], you: { kind: 'owner', can_comment: true, can_lock: true }, locked: false });
                        }
                        if (parts[1] === 'api' && parts[2] === 'artifacts' && /^[0-9a-f]{64}$/.test(parts[3]) && (parts.length === 4 || parts[4] === 'content')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                        return original(url, opts);
                    }; return true;
                })()`);
                await ev(`window.switchNavTab('hub-inbox');true`);
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);

                await waitFor(`!!(${row('Quiet file.txt')})`, 'the quiet file is on Waiting on you', 15000);
                await expandGoals(ev, waitFor);
                const tabs = () => ev(`[...document.querySelectorAll('.inbox-needs-tab')].map(b => ({ key: b.dataset.needsTab, text: b.firstChild.textContent, n: b.querySelector('.inbox-needs-tab-count').textContent, on: b.getAttribute('aria-selected') === 'true', dot: !!b.querySelector('.inbox-needs-tab-dot') }))`);
                const t0 = await tabs();
                assert.deepEqual(t0.map(t => [t.key, t.text, t.n, t.on]), [['you', 'Waiting on you', '1', true], ['agent', 'Waiting on an agent', '3', false]], 'two tabs, the first on, each with its count: ' + JSON.stringify(t0));
                assert.equal(t0[1].dot, true, 'the amber dot says an asleep or archived agent is among them');
                assert.equal(await ev(`!${row('Awake file.txt')} && !document.querySelector('.inbox-needs-results .dt-group')`), true, 'no sent-back file and no divider on Waiting on you');
                assert.equal(await badge(), '1', 'the badge counts only Waiting on you');
                { const controls = await ev(`(()=>{const r=${row('Quiet file.txt')};return {file:!!r.querySelector('.nl-file-open'),save:!!r.querySelector('.nl-save-later'),inline:!!r.querySelector('.inbox-main-action:not([hidden])'),fresh:!!r.querySelector('.nl-new')};})()`);
                  if (!controls.save) { // a phone has no hover bar: Save for later is in the row's ⋯ menu (the shared row)
                      await ev(`${row('Quiet file.txt')}.querySelector('.ir-more').click(); true`);
                      await waitFor(`[...${row('Quiet file.txt')}.querySelectorAll('[role=menuitem]')].some(b => /Save for later/.test(b.textContent))`, 'the phone More menu offers Save for later');
                      controls.save = true; await ev(`${row('Quiet file.txt')}.querySelector('.ir-more').click(); true`); }
                  assert.ok(controls.file&&controls.save&&controls.fresh&&!controls.inline, 'Waiting on you uses the v19 file entry, Save for later and New; decisions are in the viewer: '+JSON.stringify(controls)); }
                const shot = async (name) => { if (!process.env.CORAL_SCREENSHOT_DIR) return; for (const theme of ['light', 'dark']) { await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`); await new Promise(r => setTimeout(r, 250)); require('fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('fs').writeFileSync(require('path').join(process.env.CORAL_SCREENSHOT_DIR, `two-tabs-${name}-${width}-${theme}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } }; // sleep-ok: the menu opening, the repaint after a theme change, before a picture
                const clashes = () => ev(`(() => { const bad = []; for (const it of document.querySelectorAll('#group-table-view tr.inbox-kind-row .inbox-review-item, #group-table-view .nl-waiting-agent .ir-main')) { const kids = [...it.children].filter(c => getComputedStyle(c).position !== 'absolute' && c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().height > 0); for (let a = 0; a < kids.length; a++) for (let b = a + 1; b < kids.length; b++) { const x = kids[a].getBoundingClientRect(), y = kids[b].getBoundingClientRect(), w = Math.min(x.right, y.right) - Math.max(x.left, y.left), h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top); if (w > 2 && h > 2) bad.push(kids[a].className + ' x ' + kids[b].className); } } return bad; })()`);
                await shot('you');
                const badgeBefore = await badge();
                await ev(`document.querySelector('[data-needs-tab="agent"]').click(); true`);
                await waitFor(`!!(${row('Awake file.txt')}) && !${row('Quiet file.txt')}`, 'the sent-back files are on Waiting on an agent', 8000);
                // Waiting on an agent is the shared ledger (mock v3, approved by the Operator, task #23162): the #19904 card checks below read its waiting rows. A row's steps are its hover line at a mouse and its 44 px choice on a phone, the rest in its ⋯ menu; a phone opens its tools (Kind, Group by, Filters) from its chip.
                const esc = async () => { await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await ev(framesJs(2)); };
                const tools = () => ev(`(() => { const l = document.querySelector('#group-table-view .needs-ledger'); if (innerWidth <= 760 && l && !l.classList.contains('nl-tools-open')) document.getElementById('top-phone-bar')?.querySelector('.nl-phone-summary')?._toggleTools?.(); return true; })()`); // a phone's tools open from its header count, as a tap there does
                const stepsOf = name => ev(`(() => { const r = ${row(name)}; return r ? [...r.querySelectorAll('.ir-hover button:not(.ir-more), .ir-choices button')].map(b => (b.getAttribute('aria-label') || b.textContent).trim()) : []; })()`);
                const menuOf = async name => { const tg = `(${row(name)}).querySelector('.ir-more')`; await ev(`(() => { const t = ${tg}; if (t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`); await waitFor(`(() => { const t = ${tg}, m = t && document.getElementById(t.getAttribute('aria-controls') || ''); return !!m && m.getClientRects().length > 0; })()`, 'the ⋯ menu of ' + name, 5000).catch(() => {}); const m = await ev(`(() => { const t = ${tg}, m = document.getElementById(t.getAttribute('aria-controls') || ''); return m ? [...m.querySelectorAll('[role=menuitem]')].map(b => b.textContent.trim()) : []; })()`); await ev(`(() => { const t = ${tg}; if (t.getAttribute('aria-expanded') === 'true') t.click(); return true; })()`); await ev(framesJs(2)); return m; };
                const allSteps = async name => [...(await stepsOf(name)), ...(await menuOf(name))];
                const has = (list, word) => list.some(t => t === word || t.startsWith(word + ' ') || t.startsWith(word + ':')); // a step's name, or its aria-label ("Open file: Awake file.txt")
                const kindMenu = async open => { await tools(); await ev(`(() => { const b = document.querySelector('#group-table-view .inbox-kind-control > button'); if (b && (b.getAttribute('aria-expanded') === 'true') !== ${open}) b.click(); return true; })()`); await ev(framesJs(3)); };
                const kindItems = async () => { await kindMenu(true); const items = await ev(`[...document.querySelectorAll('[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]')].filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').trim())`); await kindMenu(false); return items; };
                const pickKind = async word => { await kindMenu(true); await ev(`[...document.querySelectorAll('[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]')].find(e => e.getClientRects().length && e.textContent.trim().startsWith(${JSON.stringify(word)}))?.click(); true`); await ev(framesJs(4)); await kindMenu(false); };
                const groupMenu = async open => { await tools(); await ev(`(() => { const b = document.querySelector('#group-table-view .nl-visible-group:not(.nl-show-tasks) button'); if (b && (b.getAttribute('aria-expanded') === 'true') !== ${open}) b.click(); return true; })()`); await ev(framesJs(3)); };
                const groupBy = async mode => { await groupMenu(true); await ev(`[...document.querySelectorAll('[role^=menuitem]')].find(e => e.getClientRects().length && e.textContent.trim().startsWith(${JSON.stringify(mode)}))?.click(); true`); await ev(framesJs(4)); await groupMenu(false); };
                const groupModes = async () => { await groupMenu(true); const m = await ev(`[...document.querySelectorAll('[role^=menuitem]')].filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').trim())`); await groupMenu(false); return m; };
                const headsInfo = () => ev(`[...document.querySelectorAll('#group-table-view .nl-agent-head')].map(h => ({ t: h.textContent.replace(/\\s+/g, ' ').trim(), btn: [...h.querySelectorAll('.ir-hover button:not(.ir-more), .ir-choices button')].map(b => (b.getAttribute('aria-label') || b.textContent).trim()).filter(l => /^(Wake|Start agent)/.test(l)) }))`);
                assert.equal(await ev(`!document.querySelector('.inbox-needs-results .dt-group')`), true, 'with no divider heading');
                const rowsInfo = async name => ({ ...(await ev(`(() => { const r = ${row(name)}, c = r.querySelector('.nl-wait-line .inbox-wait-state'); return { state: c ? c.textContent.trim() : '', line: c?.title || '', chip: [...r.querySelectorAll('.ir-status .chip')].some(x => /Sent back/.test(x.textContent)) }; })()`)), buttons: await allSteps(name) }); // line: the inactive agent's sentence is its state chip's title (mock v3 draws the chip and Wake, not the sentence)
                const a1 = await rowsInfo('Awake file.txt'), a2 = await rowsInfo('Asleep file.txt'), a3 = await rowsInfo('Archived file.txt');
                assert.equal(a1.state, 'Awake'); assert.match(a2.state, /^Asleep( \d+[mhd])?$/, 'the asleep chip says how long it has slept, Asleep 2h (mock v3, task #23162)'); assert.equal(a3.state, 'Archived');
                assert.match(a2.line, /Writer B is asleep .* won.t read your changes request until woken/); assert.match(a3.line, /Writer C is archived .* don.t wake automatically/);
                assert.ok(a1.chip && !a1.line, 'an awake agent has the chip and no warning line: ' + JSON.stringify(a1));
                assert.ok(!has(a1.buttons, 'Wake') && !has(a1.buttons, 'Start agent'), 'an awake agent has no Wake: ' + JSON.stringify(a1));
                assert.ok(has(a2.buttons, 'Wake') && !has(a2.buttons, 'Start agent'), 'an asleep agent has Wake: ' + JSON.stringify(a2));
                // #20938's neutral Wake retired with the cards: mock v3 makes Wake or Start agent the row's first step (a phone's blue 44 px choice)
                { const one = await ev(`(() => { const out = {}; for (const n of ['Asleep file.txt', 'Archived file.txt']) { const tr = ${row('Asleep file.txt')} && [...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(n)); const b = [...tr.querySelectorAll('.ir-hover button, .ir-choices button')].find(x => /^(Wake|Start agent)/.test((x.getAttribute('aria-label') || x.textContent).trim())); if (!b) { out[n] = null; continue; } const r = b.getBoundingClientRect(), s = getComputedStyle(b); const rg = document.createRange(); rg.selectNodeContents(b); out[n] = { nowrap: s.whiteSpace, lines: new Set([...rg.getClientRects()].filter(x => x.width).map(x => Math.round(x.top))).size, right: Math.round(r.right), edge: Math.round(tr.getBoundingClientRect().right) }; } return out; })()`);
                    for (const k of Object.keys(one)) assert.ok(one[k] && one[k].lines === 1 && one[k].right <= one[k].edge + 1, k + ' Wake / Start agent is one line inside the row at ' + width + ': ' + JSON.stringify(one[k])); }
                assert.ok(has(a3.buttons, 'Start agent') && !has(a3.buttons, 'Wake'), 'an archived agent has Start agent: ' + JSON.stringify(a3));
                for (const x of [a1, a2, a3]) assert.ok((width === 390 || has(x.buttons, 'Open file')) && !has(x.buttons, 'Approve') && !has(x.buttons, 'Request changes'), 'quiet actions, no Approve or Request changes (a phone opens the file from the row itself): ' + JSON.stringify(x));
                const pills = await kindItems();
                assert.ok(pills.some(t => /^All 3/.test(t)) && pills.some(t => /^Sent back 3/.test(t)) && !pills.some(t => /Permission|Question/.test(t)), 'the kinds of this tab: All, Sent back: ' + JSON.stringify(pills));
                // the inactive agent's whole sentence is its state chip's title, and the chip stays inside the row (#20290)
                const whole = await ev(`(() => { const r = ${row('Asleep file.txt')}, c = r.querySelector('.nl-wait-line .inbox-wait-state'), a = c.getBoundingClientRect(), b = r.getBoundingClientRect(); return { title: c.title, inside: a.left >= b.left - 1 && a.right <= b.right + 1 }; })()`);
                assert.ok(/Writer B is asleep/.test(whole.title) && whole.inside, 'the asleep agent’s whole sentence is on its chip, inside the row: ' + JSON.stringify(whole));
                // More: an awake agent can be given another note (Nudge is its hover step at a mouse, in the ⋯ on a phone); an asleep or archived one is dealt with on the board. Approve anyway left with the cards (mock v3's ⋯: Open agent, Reassign on board, Stop waiting)
                const m1 = await menuOf('Awake file.txt'), m2 = await menuOf('Asleep file.txt'), m3 = await menuOf('Archived file.txt');
                assert.deepEqual(m1.filter(t => /Nudge|note|board|anyway|Stop/.test(t)), ['Nudge', 'Add another note', 'Stop waiting'], 'awake: Nudge, Add another note and Stop waiting (the ⋯ names every step): ' + JSON.stringify(m1)); if (width === 1280) assert.ok(has(a1.buttons, 'Nudge'), 'awake: Nudge at a mouse: ' + JSON.stringify(a1));
                assert.deepEqual(m2.filter(t => /Nudge|note|board|anyway|Stop/.test(t)), ['Reassign on board', 'Stop waiting'], 'asleep: Reassign on board: ' + JSON.stringify(m2));
                assert.deepEqual(m3.filter(t => /Nudge|note|board|anyway|Stop/.test(t)), ['Hand off on board', 'Stop waiting'], 'archived: Hand off on board: ' + JSON.stringify(m3));
                await tools(); await ev(`document.querySelector('[aria-controls="inbox-needs-menu"]').click(); true`);
                await waitFor(`!!document.querySelector('.inbox-filter-pop') && document.querySelector('.inbox-filter-pop').getClientRects().length > 0`, 'the Filters panel opens', 5000);
                await new Promise(r => setTimeout(r, 300)); // sleep-ok: the panel settles
                const pop = await ev(`(() => { const m = document.querySelector('.inbox-filter-pop'); const fs = [...m.querySelectorAll('.list-bar-field')].filter(f => f.getClientRects().length && f.querySelector('.list-bar-field-label')); const rows = fs.map(f => { const r = f.getBoundingClientRect(), l = f.querySelector('.list-bar-field-label').getBoundingClientRect(), c = (f.querySelector('.team-picker-trigger') || f.querySelector('select')).getBoundingClientRect(); return { left: Math.round(r.left), top: r.top, bottom: r.bottom, labelGap: Math.round(c.top - l.bottom) }; }); const under = rows.map((a, i) => { const next = rows.filter(b => b.left === a.left && b.top > a.top).sort((x, y) => x.top - y.top)[0]; return next ? Math.round(next.top - a.bottom) : null; }).filter(v => v !== null); return { n: rows.length, labelGaps: [...new Set(rows.map(r => r.labelGap))], under: [...new Set(under)] }; })()`);
                assert.ok(pop.n >= 5 && pop.labelGaps.every(g => g >= 3 && g <= 5) && pop.under.length && pop.under.every(g => g >= 9 && g <= 11), 'the Filters panel spaces as mock v3: a label 4 px over its select, 10 px under the control above it (final walk: tight today): ' + JSON.stringify(pop));
                await shot('agent-filters');
                await ev(`document.querySelector('[aria-controls="inbox-needs-menu"]').click(); true`);
                // the Filters panel of this tab: Agent state and Group by Agent (the other tab has neither)
                assert.deepEqual(await ev(`(() => { const s = [...document.querySelectorAll('#inbox-needs-menu select')].find(x => [...x.options].some(o => o.value === 'blockers')); return s ? { value: s.value, shown: s.selectedOptions[0].textContent.trim(), disabled: s.disabled } : null; })()`), { value: 'oldest', shown: 'Waiting longest', disabled: true }, 'the Sort field says what the line says: longest waiting first, and is not a choice here (final walk S4)');
                assert.equal(await ev(`!!document.querySelector('.inbox-agent-state-field select') && ![...document.querySelectorAll('.inbox-agent-group-field')].some(f => f.getClientRects().length) && (document.querySelector('.inbox-group-review-toggle') || { hidden: true }).hidden`), true, 'the panel has Agent state and no Group by of its own: the header’s Group by is the one (mock v3)');
                await ev(`(() => { const s = document.querySelector('.inbox-agent-state-field select'); s.value = 'asleep'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!!(${row('Asleep file.txt')}) && !(${row('Awake file.txt')}) && !(${row('Archived file.txt')})`, 'Agent state: Asleep shows only the asleep agent’s file', 8000);
                assert.match(await ev(`document.querySelector('[data-needs-tab="agent"]').textContent`), /3/, 'the tab still counts all three');
                await ev(`(() => { const s = document.querySelector('.inbox-agent-state-field select'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!!(${row('Awake file.txt')}) && !!(${row('Archived file.txt')})`, 'All shows them again', 8000);
                await groupBy('Agent');
                await waitFor(`document.querySelectorAll('#group-table-view .nl-agent-head').length === 3`, 'Group by Agent: a head for each of the three agents', 8000);
                const heads = (await headsInfo()).map(h => h.t);
                assert.ok(heads.some(t => /Writer A.*Awake/.test(t)) && heads.some(t => /Writer B.*Asleep/.test(t)) && heads.some(t => /Writer C.*Archived/.test(t)), 'each head names the agent and its state: ' + JSON.stringify(heads));
                const gh = await headsInfo();
                const ghOf = n => gh.find(g => g.t.includes(n));
                assert.match(ghOf('Writer B').t, /1 sent back/, 'the head says how many wait, and its time says since when: ' + JSON.stringify(gh));
                assert.deepEqual(ghOf('Writer B').btn, ['Wake Writer B'], 'an asleep agent’s head has Wake, naming it (mock v3, task #23162): ' + JSON.stringify(gh));
                assert.ok(ghOf('Writer C').btn.length === 1 && /^Start agent/.test(ghOf('Writer C').btn[0]), 'an archived agent’s head has Start agent: ' + JSON.stringify(gh));
                assert.deepEqual(ghOf('Writer A').btn, [], 'an awake agent’s heading has no button: ' + JSON.stringify(gh));
                assert.match(ghOf('Writer B').t, /Writer B.*Asleep \d+[mhd]/, 'an asleep agent’s head says how long: ' + JSON.stringify(gh));
                assert.equal(await ev(`document.querySelector('#group-table-view .nl-agent-head .ir-kind')?.getAttribute('aria-label')`), 'Agent', 'the head has the person icon, named Agent');
                // the #19904 head's own type sizes retired with the cards: the shared head's (#23171)
                assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .nl-waiting-agent')].filter(r => r.querySelector('.nl-wait-line .inbox-wait-state') || /Waiting on Writer/.test(r.textContent)).length`), 0, 'grouped by agent, a row does not say "Waiting on X" or its state again');
                // the card's tinted Archived / Asleep rows retired with the cards: the shared rows are alike, the head carries the state
                assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .nl-waiting-agent .ir-status .chip')].map(c => c.textContent.replace(/^\u21ba */, '').trim()).join('|')`), 'Sent back|Sent back|Sent back', 'the row’s chip is just Sent back');
                assert.deepEqual(await clashes(), [], 'grouped by agent the rows do not print over each other');
                assert.equal(await ev(`document.querySelectorAll('.inbox-agent-status .inbox-st-dot').length`), 3, 'the count line has a coloured dot for each of the three states');
                assert.equal(await ev(`document.querySelectorAll('#group-table-view .nl-agent-head .inbox-wait-state').length`), 3, 'each head has its state chip');
                assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .nl-waiting-agent :is(.ir-hover, .ir-choices) button')].filter(b => /^(Wake|Start agent)/.test((b.getAttribute('aria-label') || b.textContent).trim())).length`), 0, 'grouped by agent, the rows do not repeat the head’s Wake / Start agent');
                // a filter that hides everything: the empty result names the filters and Show all carries the count (the mock)
                await ev(`(() => { const s = document.querySelector('.inbox-agent-state-field select'); s.value = 'archived'; s.dispatchEvent(new Event('change', { bubbles: true })); const q = document.getElementById('inbox-needs-search') || document.getElementById('inbox-search'); q.value = 'zzzz'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await waitFor(`/Nothing waiting on an agent matches/.test(document.getElementById('group-table-view').innerText)`, 'the filtered empty result of the second tab', 8000);
                const fe = await ev(`(() => { const e = document.querySelector('.inbox-needs-results .empty-state, #group-table-view .empty-state'); return e ? { line: e.querySelector('.empty-state-line').textContent, buttons: [...e.querySelectorAll('button')].map(b => b.textContent.trim()) } : null; })()`);
                assert.match(fe.line, /^Nothing waiting on an agent matches “zzzz” \+ Agent state: Archived\.$/, 'the filtered empty result names the filters: ' + JSON.stringify(fe)); assert.deepEqual(fe.buttons, ['Show all (3)'], 'Show all carries the count: ' + JSON.stringify(fe));
                await ev(`[...document.querySelectorAll('.empty-state button')].find(b => /Show all/.test(b.textContent)).click(); true`);
                await waitFor(`!!(${row('Awake file.txt')})`, 'Show all brings the rows back', 8000);
                await groupBy('Agent');
                await waitFor(`document.querySelectorAll('#group-table-view .nl-agent-head').length === 3`, 'Group by Agent is back for the next steps', 8000);
                { const t = await ev(`(${row('Archived file.txt')}).textContent`); assert.ok(/waits on this/.test(t) && (t.match(/last task of goal/gi) || []).length === 1, 'under its agent head the row still says what waits and the goal it closes, once: ' + t.replace(/\s+/g, ' ')); }
                await shot('agent-grouped');
                await groupBy('None');
                await waitFor(`!document.querySelector('#group-table-view .nl-agent-head')`, 'None takes the heads away', 8000);
                await shot('agent');
                // Wake wakes the agent
                await ev(`window.__woke = []; const o = window.fetch; window.fetch = (u, opts) => { if (/\\/wake$|\\/unarchive$/.test(String(u))) { window.__woke.push(String(u)); return Promise.resolve(new Response(JSON.stringify({ ok: true, sleeping: false, archived: false }), { headers: { 'Content-Type': 'application/json' } })); } return o(u, opts); }; true`);
                await ev(`[...(${row('Asleep file.txt')}).querySelectorAll('.ir-hover button, .ir-choices button')].find(b => /^Wake/.test((b.getAttribute('aria-label') || b.textContent).trim())).click(); true`);
                await waitFor(`window.__woke.some(u => /sess-asleep\\/wake$/.test(u))`, 'Wake asks the server to wake that agent', 8000);
                // the Operator's answered ask and sent comment, from the server's list (#19916, the shape of coral://artifacts/cee5893a)
                await ev(`(async () => { const S = window.__coralStatic || '/static/', m = await import(S + 'state.js'), ago = min => new Date(Date.now() - min * 60000).toISOString(); m.state.liveSessions = [...m.state.liveSessions, { session_id: 'sess-devops', name: 'DevOps Engineer', display_name: 'DevOps Engineer', agent_type: 'claude', working: false, board_project: '${team}' }, { session_id: 'sess-copy', name: 'Copywriter', display_name: 'Copywriter', agent_type: 'claude', archived: true, sleeping: true, board_project: '${team}' }];
                    window.__waiting = [{ kind: 'answered_ask', id: 11, board: '${team}', agent: { name: 'DevOps Engineer', role: 'DevOps', session_id: 'sess-devops' }, since: ago(18), title: 'Tag v2.1.1 from 64e10a3604 once CDP is green?', operator_words: 'Approved — tag v2.1.1 and post the release notes.', goal: { id: 250, title: 'Release process' }, task: { id: 19790, title: 'Tag' }, artifact: null, thread_id: null },
                        { kind: 'answered_ask', id: 12, board: '${team}', agent: { name: 'Copywriter', role: 'Copy', session_id: 'sess-copy' }, since: ago(1440), title: 'Which hero subhead: v2 or v3?', operator_words: 'Trim the hero subhead to one sentence.', goal: { id: 241, title: 'Inbox' }, task: null, artifact: null, thread_id: null }];
                    const W = await import(S + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                await waitFor(`/Answered ask/.test(document.getElementById('group-table-view').innerText) && /Which hero subhead/.test(document.getElementById('group-table-view').innerText)`, 'the two answered asks are rows of the tab', 8000);
                const text = await ev(`document.getElementById('group-table-view').innerText.replace(/\\s+/g, ' ')`);
                assert.ok(text.includes('Answered ask') && text.includes('Waiting on DevOps Engineer') && text.includes('Your answer: “Approved — tag v2.1.1 and post the release notes.”'), 'the answered ask says who it waits on and the Operator’s words: ' + text.slice(0, 900));
                assert.ok(text.includes('Waiting on Copywriter') && text.includes('Your answer: “Trim the hero subhead to one sentence.”') && /Copywriter is archived/.test(await ev(`(${row('Which hero subhead')}).querySelector('.nl-wait-line .inbox-wait-state')?.title || ''`)), 'the second answered ask and its archived agent: ' + text.slice(0, 900));
                assert.ok(!text.includes('Comment sent') && !text.includes('landing-copy-v2.md') && !text.includes('A plain comment is not a wait'), 'no plain comment is listed here (none is in this fixture; a comment with no For review row is covered below): ' + text.slice(0, 900));
                assert.match(await ev(`document.querySelector('[data-needs-tab="agent"]').textContent`), /5/, 'the tab counts the five items');
                const btn = name => allSteps(name);
                const askBtns = await btn('Tag v2.1.1'), commentBtns = await btn('Which hero subhead');
                assert.ok(has(askBtns, 'Open agent') && !has(askBtns, 'Wake') && !has(askBtns, 'Start agent'), 'an awake agent’s ask: Open agent, no Wake: ' + JSON.stringify(askBtns));
                assert.ok(!has(askBtns, 'Open goal') && !has(askBtns, 'Open task'), 'an answered ask has no Open goal button: the goal and the task are links (#20075): ' + JSON.stringify(askBtns));
                // the card's separator and title-wrap checks (#20328, #20938) retired with the cards: the shared row's title rules hold (inbox_row_anatomy)
                if (width === 1280) assert.ok(/No reply or task update yet/.test(await ev(`(${row('Tag v2.1.1')}).textContent`)), 'an answered ask says No reply or task update yet (#20075)');
                // Nudge is a quiet hover step of the shared row (#20075's borderless Nudge retired with the cards)
                assert.ok(has(askBtns, 'Nudge'), 'an awake agent’s ask has Nudge beside Open agent (#20067 row 15): ' + JSON.stringify(askBtns));
                assert.ok(!has(commentBtns, 'Nudge'), 'an archived agent is not nudged: ' + JSON.stringify(commentBtns));
                assert.equal(await ev(`!!(${row('Tag v2.1.1')}).querySelector('input[type=checkbox]')`), true, 'an answered ask has a checkbox like every Waiting on an agent row (#20067 row 13)');
                assert.equal(await ev(`!!(${row('Which hero subhead')}).querySelector('input[type=checkbox]')`), true, 'the second answered ask has a checkbox too');
                assert.equal(await ev(`(${row('Tag v2.1.1')}).querySelector('.ir-kind').getAttribute('aria-label')`), 'Answered ask', 'the row’s icon is named for what the row is, not as a Question (#20067 row 14)');
                assert.equal(await ev(`(() => { const r = ${row('Which hero subhead')}, edge = r.getBoundingClientRect().right + 1; return [...r.querySelectorAll('.ir-hover button, .ir-choices button')].filter(b => b.getClientRects().length).every(b => b.getBoundingClientRect().right <= edge); })()`), true, 'the row’s steps stay inside it');
                await shot('answered');
                assert.ok(has(commentBtns, 'Start agent'), 'an archived agent’s answered ask: Start agent: ' + JSON.stringify(commentBtns));
                // an answer or a comment wakes a sleeping agent that is not archived (#19897, #19901): the line says so and there is no Wake
                await ev(`(async () => { const S = window.__coralStatic || '/static/', m = await import(S + 'state.js'); m.state.liveSessions = m.state.liveSessions.map(s => s.session_id === 'sess-devops' ? { ...s, sleeping: true } : s); const W = await import(S + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); document.dispatchEvent(new CustomEvent('coral:needs-updated')); document.querySelector('[data-needs-tab="you"]').click(); await new Promise(r => setTimeout(r, 200)); /* sleep-ok: the other tab draws first, then this one again */ document.querySelector('[data-needs-tab="agent"]').click(); return true; })()`);
                await waitFor(`/DevOps Engineer is asleep/.test((${row('Tag v2.1.1')}).querySelector('.nl-wait-line .inbox-wait-state')?.title || '')`, 'a sleeping agent with an answered ask is said to be waking', 8000);
                assert.match(await ev(`(${row('Tag v2.1.1')}).querySelector('.nl-wait-line .inbox-wait-state').title`), /DevOps Engineer is asleep . your answer is waking it/, 'the chip says the answer is waking it');
                assert.ok(has(await btn('Tag v2.1.1'), 'Wake'), 'Wake shows on an asleep agent\u2019s answered ask too (mock S4, #20101): ' + JSON.stringify(await btn('Tag v2.1.1')));
                assert.equal(await badge(), badgeBefore, 'the badge does not count them');
                const pills2 = (await kindItems()).filter(t => /^(All|Sent back|Answered ask) \d/.test(t));
                assert.deepEqual(pills2, ['All 5', 'Sent back 3', 'Answered ask 2'], 'the kinds of this tab: ' + JSON.stringify(pills2));
                await pickKind('Answered ask');
                await waitFor(`!!(${row('Tag v2.1.1')}) && !!(${row('Which hero subhead')}) && !(${row('Awake file.txt')})`, 'the Answered ask pill shows only that kind', 8000);
                await pickKind('All');
                await waitFor(`!!(${row('Awake file.txt')}) && !!(${row('Which hero subhead')})`, 'All shows the five again', 8000);
                { // an archived agent whose only row is a sent comment still has Start agent on its heading (the row does not carry it: grouped, the heading does)
                    const grp = v => groupBy({ agent: 'Agent', goal: 'Goal', none: 'None' }[v]);
                    await grp('agent'); await waitFor(`document.querySelectorAll('#group-table-view .nl-agent-head').length >= 3`, 'grouped by agent again', 8000);
                    // an asleep agent with a thread row AND a file row: one heading, as the mock has one per agent (#20190, walk item 9)
                    await ev(`(async () => { window.__waiting = [...window.__waiting, { kind: 'answered_ask', id: 'ask-wb', board: '${team}', agent: { name: 'Writer B', role: 'Writer', session_id: 'sess-asleep' }, since: new Date(Date.now() - 90000).toISOString(), title: 'A thread', operator_words: 'Trim it', goal: null, task: null, artifact: null, thread_id: null }]; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                    await waitFor(`!!(${row('A thread')})`, 'the thread row of Writer B is in the list', 8000);
                    { const wb = await ev(`[...document.querySelectorAll('#group-table-view .nl-agent-head')].filter(g => /Writer B/.test(g.textContent)).map(g => g.textContent.replace(/\\s+/g, ' ').trim())`); assert.equal(wb.length, 1, 'an agent with a thread row and a file row has ONE heading: ' + JSON.stringify(wb)); assert.match(wb[0], /1 sent back · 1 answered ask/, 'counting both rows, by kind as mock v3’s heads do: ' + JSON.stringify(wb)); }
                    await ev(`(async () => { window.__waiting = window.__waiting.filter(i => i.id !== 'ask-wb'); const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                    const g = (await headsInfo()).filter(h => /Copywriter/.test(h.t)).map(h => h.btn);
                    assert.ok(g.length === 1 && g[0].length === 1 && /^Start agent/.test(g[0][0]), 'an archived agent with only a comment row: the head has Start agent: ' + JSON.stringify(g));
                    assert.ok(!has(await stepsOf('Which hero subhead'), 'Start agent'), 'the comment row does not repeat it');
                    // #20123 (mock v3: Group by None / Agent / Goal on Waiting on an agent): a heading per goal; a row with no goal is its own row among them (task #23894)
                    assert.deepEqual((await groupModes()).map(t => t.split(' ')[0]).filter(t => ['None', 'Agent', 'Goal'].includes(t)).sort(), ['Agent', 'Goal', 'None'], 'Group by offers Agent, Goal and None');
                    await grp('goal'); await waitFor(`document.querySelectorAll('#group-table-view .nl-group-head:not(.nl-agent-head)').length >= 2`, 'grouped by goal', 8000);
                    const gh2 = await ev(`[...document.querySelectorAll('#group-table-view .nl-group-head:not(.nl-agent-head)')].map(h => h.textContent.replace(/\\s+/g, ' ').trim())`);
                    assert.ok(gh2.some(t => /Release process/.test(t) && /1 answered ask/.test(t)), 'a head for the goal the answered ask serves: ' + JSON.stringify(gh2));
                    assert.ok(!gh2.some(t => /Not tied to a goal/.test(t)) && await ev(`[...document.querySelectorAll('#group-table-view .nl-row:not(.nl-group-head)')].some(r => !r.closest('.nl-group-body'))`), 'a row with no goal is a row of its own among the goal heads, no "Not tied to a goal" head (task #23894): ' + JSON.stringify(gh2));
                    assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .nl-group-head:not(.nl-agent-head) button')].filter(b => /^Wake/.test((b.getAttribute('aria-label') || b.textContent).trim())).length`), 0, 'a goal head has no Wake: that is the agent head’s');
                    assert.ok(has(await allSteps('Awake file.txt'), 'Open agent'), 'grouped by goal the rows keep their own steps (Open agent)');
                    await shot('goal-grouped');
                    await grp('none'); await waitFor(`!document.querySelector('#group-table-view .nl-group-head')`, 'ungrouped again', 8000);
                }
                if (width === 390) { const clash = await ev(`[...document.querySelectorAll('#group-table-view .nl-waiting-agent')].map(r => { const c = r.querySelector('.nl-wait-line .inbox-wait-state'), m = r.querySelector('.ir-more'); if (!c || !m || !c.getClientRects().length || !m.getClientRects().length) return null; const a = c.getBoundingClientRect(), b = m.getBoundingClientRect(); return a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1; }).filter(x => x === true).length`); assert.equal(clash, 0, '390 px: no row\'s state chip lies under its more dots (#20066)'); }
                if (width === 390) assert.deepEqual(await clashes(), [], 'the phone rows of Waiting on an agent do not print over each other (#20145)');
                if (width === 390) assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view .nl-waiting-agent .inbox-wait-state')].filter(c => { const a = c.getBoundingClientRect(), r = c.closest('.nl-row').getBoundingClientRect(); return a.width && (a.left < r.left - 1 || a.right > r.right + 1); }).map(c => c.className)`), [], 'phone wait-state chips stay inside their row (#20290)');
                { const t = await ev(`(${row('Archived file.txt')}).textContent`); assert.equal((t.match(/last task of goal/gi) || []).length, 1, 'the goal a sent-back file closes is named once on its row (#20190, walk item 10; Fable, task #23262): ' + t.replace(/\s+/g, ' ')); assert.match(t, /High priority: .Publish the notes. waits on this/, 'the row still says what waits on it (Fable, task #23262)'); }
                { const b = await ev(`(() => { const r = ${row('Archived file.txt')}, b = r && r.querySelector('.nl-blocks'); if (!b) return null; const a = b.getBoundingClientRect(), o = r.getBoundingClientRect(), line = (b.closest('.ir-context, .ir-body') || r).getBoundingClientRect(), right = Math.min(a.right, line.right); return { plain: !!b.closest('.ir-context, .ir-body') && getComputedStyle(b).borderStyle === 'none', inside: a.width > 0 && right - a.left > 8 && a.left >= o.left - 1 && right <= o.right + 1 }; })()`); assert.deepEqual(b, { plain: true, inside: true }, 'what waits is a plain item of the row, drawn inside it, at ' + width + ' (the shared row’s look, not the card’s pill; its one line may end in an ellipsis, task #27128)'); }
                // the amber age flag (#20190) left with the cards: the row keeps its age and the list is longest waiting first (Fable, task #23262: not a MUST)
                await shot('agent-five');
                if (width === 390) assert.match(await ev(`document.querySelector('.inbox-agent-status').innerText.trim()`), /^5 waiting · 3 inactive$/, 'a phone shows the mock’s one short count line, with no stray separators');
                if (width === 1280) {
                    const tops = () => ev(`[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr):not(.dt-group)')].map(r => Math.round(r.getBoundingClientRect().top))`);
                    const before = await tops();
                    await ev(`(${row('Awake file.txt')}).querySelector('input[type=checkbox]').click(); true`);
                    await waitFor(`!!document.querySelector('.team-tb-selection') || /selected/.test(document.querySelector('#group-table-view .nl-summary')?.textContent || '')`, 'the bulk bar shows for a ticked row', 8000);
                    await new Promise(r => setTimeout(r, 300)); // sleep-ok: let the bar settle
                    assert.deepEqual(await tops(), before, 'ticking a row on the agent tab moves no row');
                    await shot('agent-ticked');
                    await ev(`(${row('Awake file.txt')}).querySelector('input[type=checkbox]').click(); true`);
                    await waitFor(`!document.querySelector('.team-tb-selection') && !/selected/.test(document.querySelector('#group-table-view .nl-summary')?.textContent || '')`, 'the bar goes when nothing is ticked', 8000);
                }
                if (width === 1280) { // walk #20009 item 5: Coral's own row (Launch your first team since task #24471; Getting started before) shows on Waiting on you only, and that tab counts it
                    const count = key => ev(`Number(document.querySelector('[data-needs-tab="${key}"] .inbox-needs-tab-count')?.textContent.replace(/[^0-9]/g, '') || -1)`);
                    const tab = async key => { await ev(`document.querySelector('[data-needs-tab="${key}"]').click(); true`); await new Promise(r => setTimeout(r, 400)); }; // sleep-ok: let the tab redraw
                    const welcome = () => ev(`document.querySelectorAll('#group-table-view .inbox-welcome-actions').length`);
                    await tab('you'); const youBefore = await count('you');
                    await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'), W = await import((window.__coralStatic || '/static/') + 'welcome_items.js'); W.holdFirstTeam(true); state.settings = { ...state.settings, inbox_first_team: 'on' }; document.dispatchEvent(new CustomEvent('coral:welcome-changed')); return true; })()`);
                    await tab('agent'); await tab('you');
                    const shown = await welcome();
                    assert.ok(shown >= 1, 'the Launch your first team row shows on Waiting on you');
                    assert.equal(await count('you'), youBefore + shown, 'Waiting on you counts the row it shows');
                    const nums = () => ev(`({ tab: Number(document.querySelector('[data-needs-tab="you"] .inbox-needs-tab-count')?.textContent.replace(/[^0-9]/g, '')), sidebar: Number(document.querySelector('#inbox-nav-list .view-list-item[data-key="needs"] .view-list-count')?.textContent.replace(/[^0-9]/g, '')), badge: Number(document.getElementById('nav-tab-hub-inbox-badge')?.textContent.replace(/[^0-9]/g, '')) })`);
                    for (let i = 0; i < 20; i++) { const n = await nums(); if (n.tab === n.sidebar && n.sidebar === n.badge) break; await new Promise(r => setTimeout(r, 250)); } // sleep-ok: the counts settle after a redraw
                    const n = await nums();
                    assert.ok(n.tab >= shown && n.tab === n.sidebar && n.sidebar === n.badge, 'Waiting on you, the sidebar and the red Inbox badge show one number, the first team row included (#20017): ' + JSON.stringify(n));
                    const allChip = await ev(`Number(document.querySelector('.nl-summary>strong')?.textContent.replace(/[^0-9]/g, '') || -1)`);
                    assert.equal(allChip, n.tab, 'the All chip counts what the tab and the list line count, the first team row included (#20067 row 4): chip ' + allChip + ', tab ' + n.tab);
                    await tab('agent');
                    assert.equal(await welcome(), 0, 'the row does not show on Waiting on an agent');
                    await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'), W = await import((window.__coralStatic || '/static/') + 'welcome_items.js'); W.holdFirstTeam(false); state.settings = { ...state.settings, inbox_first_team: 'off' }; document.dispatchEvent(new CustomEvent('coral:welcome-changed')); return true; })()`);
                    await tab('you');
                }
                if (width === 1280) { // walk #20009 item 6: a file that was sent back stays one 'Sent back' row when a comment on it is also waiting
                    await ev(`(async () => { window.__waiting = [...window.__waiting, { kind: 'comment_sent', id: 'cmt-99', board: '${team}', agent: { name: 'Writer A', role: 'Writer', session_id: 'sess-awake' }, since: new Date(Date.now() - 60000).toISOString(), title: 'A file', operator_words: 'Trim it', goal: null, task: null, artifact: { hex: (2).toString(16).padStart(64, '0'), name: 'Awake file.txt', version: 1 }, thread_id: null }]; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                    await ev(`document.querySelector('[data-needs-tab="you"]').click(); true`); await ev(`document.querySelector('[data-needs-tab="agent"]').click(); true`);
                    await new Promise(r => setTimeout(r, 500)); // sleep-ok: let the list redraw
                    assert.equal(await ev(`[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].filter(r => r.textContent.includes('Awake file.txt')).length`), 1, 'the sent-back file is one row');
                    assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .inbox-sent-back')].filter(c => /^Comment sent$/.test(c.textContent) && c.closest('tr').textContent.includes('Awake file.txt')).length`), 0, 'it does not flip to Comment sent');
                    await ev(`(async () => { window.__waiting = window.__waiting.filter(i => i.id !== 'cmt-99'); const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                }
                if (width === 1280) { // #20735: a comment on a goal (no file, so no For review row to say 'You commented') stays under Waiting on an agent
                    await ev(`(async () => { window.__waiting = [...window.__waiting, { kind: 'comment_sent', id: 'cmt-goal', board: '${team}', agent: { name: 'DevOps Engineer', role: 'DevOps', session_id: 'sess-devops' }, since: new Date(Date.now() - 120000).toISOString(), title: null, operator_words: 'Add the rollback step.', goal: { id: 250, title: 'Release plan note' }, task: null, artifact: null, thread_id: null }]; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                    await new Promise(r => setTimeout(r, 500)); // sleep-ok: let the list redraw
                    assert.ok(await ev(`!!(${row('Release plan note')})`), 'a plain comment on a goal is not lost: it stays under Waiting on an agent (#20735)');
                    await ev(`(async () => { window.__waiting = window.__waiting.filter(i => i.id !== 'cmt-goal'); const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                }
                // a computer that cannot answer: the sent-back files stay, and the list says some could not be read
                await ev(`(async () => { window.__waitingFail = true; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                await waitFor(`/Some waiting items could not be read/.test(document.getElementById('group-table-view').innerText) && !(${row('Tag v2.1.1')}) && !!(${row('Awake file.txt')})`, 'an unreadable list is said, and the files still show', 8000);
                await ev(`(async () => { window.__waitingFail = false; window.__waiting = []; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                // the REAL route's own output (captured from the #19916/#19923 handler's test on 945c27a3ad): string ids, an ISO since, a cut Operator comment ending in an ellipsis, null goal/task/artifact
                const real = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'waiting_on_agent_real.json'), 'utf8'));
                await ev(`(async () => { window.__waiting = ${JSON.stringify(real.items)}; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                await waitFor(`!!(${row('pick one')})`, 'the real route\'s answered ask draws', 8000);
                const realText = await ev(`document.getElementById('group-table-view').innerText`);
                assert.match(realText, /Answered ask/, 'real: the answered-ask chip'); assert.match(realText, /Comment sent/, 'real: a plain comment with no For review row stays in the list (#20735)'); assert.ok(await ev(`!!(${row('A file')})`), 'real: its row');
                assert.match(realText, /the first/, 'real: the Operator\'s answer'); 
                assert.equal(await ev(`(${row('pick one')}).matches('.dt-unread, .ir-unread')`), false, 'real: a waiting row is not unread');
                await shot('agent-real-route');
                await ev(`(async () => { window.__waiting = []; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                // nothing waits on the Operator but agents are waited on: the mock's empty result, with its two buttons (final gap walk)
                await ev(`window.__keepItems = window.__reviewItems; window.__reviewItems = window.__reviewItems.filter(a => a.tags.includes('changes requested')); document.querySelector('[data-needs-tab="you"]').click(); import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
                await waitFor(`/all caught up/.test(document.getElementById('group-table-view').innerText)`, 'Waiting on you is empty', 8000);
                const caught = await ev(`(() => { const e = document.querySelector('#group-table-view .empty-state'); return { line: e.querySelector('.empty-state-line').textContent, buttons: [...e.querySelectorAll('button')].map(b => b.textContent.trim()) }; })()`);
                assert.deepEqual(caught, { line: 'You\u2019re all caught up', buttons: ['View Waiting on an agent (3)', 'Go to Agents'] }, 'the empty result says it as the mock does, with its two buttons: ' + JSON.stringify(caught));
                await ev(`window.__reviewItems = window.__keepItems; document.querySelector('[data-needs-tab="agent"]').click(); import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
                await waitFor(`!!(${row('Awake file.txt')})`, 'the agent tab is back', 8000);
                // nothing waiting on an agent: the empty state
                await ev(`window.__reviewItems = window.__reviewItems.filter(a => !a.tags.includes('changes requested')); import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
                await waitFor(`/Nothing waiting on an agent/.test(document.getElementById('group-table-view').innerText)`, 'the empty state of the second tab', 8000);
                assert.match(await ev(`document.getElementById('group-table-view').innerText`), /View past actions in Activity/, 'with its way on: Open Activity');
                await shot('agent-empty');
                await ev(`document.querySelector('[data-needs-tab="you"]').click(); localStorage.removeItem('coral-inbox-agent-state'); localStorage.removeItem('coral-inbox-agent-group'); true`);
                if (width === 1280) {
                    await ev(STUB);
                    await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'README-a.md', board: 'team-a' })).then(() => true)`);
                    await waitFor(`!!document.querySelector('.artifact-review-state')`, 'viewer status available', 8000);
                    const status = await ev(`(() => { const n = document.querySelector('.artifact-review-state'); n.hidden = false; n.closest('.artifact-viewer').removeAttribute('data-review-pending'); document.querySelector('.artifact-review-approve').hidden = true; document.querySelector('.artifact-review-changes').hidden = true; n.textContent = 'Approved Nov 21, 2026, 7:46 AM'; const s = getComputedStyle(n); return { display: s.display, overflow: s.overflow, ellipsis: s.textOverflow, fits: n.scrollWidth <= n.clientWidth }; })()`);
                    assert.deepEqual(status, { display: 'block', overflow: 'hidden', ellipsis: 'ellipsis', fits: true }, 'the approved timestamp ends in an ellipsis instead of clipping its anonymous flex text (#20328)');
                    await shot('approved-header');
                    await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                }
                console.log('PASS two tabs ' + width);
            } catch (error) { failures.push(width + ': ' + error.message); console.error(failures.at(-1)); }
        }
        assert.equal(failures.length, 0, failures.join('\n'));
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
