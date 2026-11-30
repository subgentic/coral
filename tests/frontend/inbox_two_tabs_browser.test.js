const { expandGoals } = require('./helpers/needs_ledger');
// #19904 (the approved two-tab mock): Needs you has two tabs. Waiting on you (default) holds what waits on the Operator; Waiting on an agent holds the files the Operator sent back, each with its agent's state (Awake, Asleep, Archived), Wake for an asleep one and Start agent for an archived one, and the quiet actions in place of Approve / Request changes. Only the first tab is counted in the badge. 1280 and 390, light and dark.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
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
                        if (u.pathname === '/api/settings' && opts.method === 'PUT') return json({ ok: true }); // the page's own settings saves (Getting started's done list) never reach the server, so no run leaves a setting changed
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
                const clashes = () => ev(`(() => { const bad = []; for (const it of document.querySelectorAll('#group-table-view tr.inbox-kind-row .inbox-review-item')) { const kids = [...it.children].filter(c => getComputedStyle(c).position !== 'absolute' && c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().height > 0); for (let a = 0; a < kids.length; a++) for (let b = a + 1; b < kids.length; b++) { const x = kids[a].getBoundingClientRect(), y = kids[b].getBoundingClientRect(), w = Math.min(x.right, y.right) - Math.max(x.left, y.left), h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top); if (w > 2 && h > 2) bad.push(kids[a].className + ' x ' + kids[b].className); } } return bad; })()`);
                await shot('you');
                const badgeBefore = await badge();
                await ev(`document.querySelector('[data-needs-tab="agent"]').click(); true`);
                await waitFor(`!!(${row('Awake file.txt')}) && !${row('Quiet file.txt')}`, 'the sent-back files are on Waiting on an agent', 8000);
                assert.equal(await ev(`!document.querySelector('.inbox-needs-results .dt-group')`), true, 'with no divider heading');
                const rowsInfo = name => ev(`(() => { const r = ${row(name)}; const b = [...r.querySelectorAll('.inbox-review-actions button')].map(x => x.textContent.trim()); return { state: (r.querySelector('.inbox-wait-state') || {}).textContent || '', line: (r.querySelector('.inbox-wait-line') || {}).textContent || '', buttons: b, chip: !!r.querySelector('.inbox-sent-back') }; })()`);
                const a1 = await rowsInfo('Awake file.txt'), a2 = await rowsInfo('Asleep file.txt'), a3 = await rowsInfo('Archived file.txt');
                assert.equal(a1.state, 'Awake'); assert.match(a2.state, /^Asleep( \d+[mhd])?$/, 'the asleep chip says how long it has slept, Asleep 2h (mock v3, task #23162)'); assert.equal(a3.state, 'Archived');
                assert.match(a2.line, /Writer B is asleep .* won.t read your changes request until woken/); assert.match(a3.line, /Writer C is archived .* don.t wake automatically/);
                assert.ok(a1.chip && !a1.line, 'an awake agent has the chip and no warning line: ' + JSON.stringify(a1));
                assert.ok(!a1.buttons.includes('Wake') && !a1.buttons.includes('Start agent'), 'an awake agent has no Wake: ' + JSON.stringify(a1));
                assert.ok(a2.buttons.includes('Wake') && !a2.buttons.includes('Start agent'), 'an asleep agent has Wake: ' + JSON.stringify(a2));
                { const tint = await ev(`(() => { const get = (tr, label) => { const b = [...tr.querySelectorAll('.inbox-review-actions button')].find(b => b.textContent === label); if (!b) return null; const c = getComputedStyle(b), i = getComputedStyle(b, '::before'); return { bg: c.backgroundColor, border: c.borderTopColor, color: c.color, icon: i.content !== 'none' && i.maskImage !== 'none' }; }; return { wake: get(${row('Asleep file.txt')}, 'Wake'), start: get(${row('Archived file.txt')}, 'Start agent') }; })()`); // #20938 supersedes coloured resting actions; keep the existing state glyphs
                    // #20938 What changes: list actions rest neutral; the state line and distinct glyphs still say Wake versus Start.
                    assert.ok(tint.wake && tint.wake.icon && tint.start && tint.start.icon, 'Wake and Start agent retain their distinct state icons: ' + JSON.stringify(tint));
                    const neutral = await ev(`getComputedStyle(document.querySelector('#group-table-view tr.inbox-kind-row .inbox-review-actions > .btn:not(.inbox-wake)')).color`);
                    assert.equal(tint.wake.color, neutral, 'Wake rests neutral under the approved one-focus design');
                    assert.equal(tint.start.color, neutral, 'Start agent rests neutral under the approved one-focus design');
                    assert.equal(tint.wake.bg, tint.start.bg, 'Wake and Start share the neutral resting surface');
                    assert.equal(tint.wake.border, tint.start.border, 'Wake and Start share the neutral resting border'); }
                { const one = await ev(`(() => { const out = {}; for (const [n, label] of [['Asleep file.txt', 'Wake'], ['Archived file.txt', 'Start agent']]) { const tr = ${row('Asleep file.txt')} && [...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].find(r => r.textContent.includes(n)); const bs = [...tr.querySelectorAll('.inbox-review-actions button')], b = bs.find(x => x.textContent === label), cs = getComputedStyle(b), lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3, card = (tr.querySelector('.inbox-review-actions').closest('td, tr')).getBoundingClientRect(); out[label] = { lines: (() => { const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].map(q => Math.round(q.top))).size; })(), nowrap: cs.whiteSpace, right: Math.round(b.getBoundingClientRect().right), edge: Math.round(card.right) }; } return out; })()`); // mock v3 390: the button reads on one line, the row does not overflow (#20122)
                    for (const k of Object.keys(one)) assert.ok(one[k].nowrap === 'nowrap' && one[k].lines === 1 && one[k].right <= one[k].edge + 1, k + ' is one line inside the row at ' + width + ': ' + JSON.stringify(one[k])); }
                assert.ok(a3.buttons.includes('Start agent') && !a3.buttons.includes('Wake'), 'an archived agent has Start agent: ' + JSON.stringify(a3));
                for (const x of [a1, a2, a3]) assert.ok(x.buttons.includes('Open file') && !x.buttons.includes('Approve') && !x.buttons.includes('Request changes'), 'quiet actions, no Approve or Request changes: ' + JSON.stringify(x));
                const pills = await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .team-tb-pills .goals-chip')].map(b => b.textContent.trim().replace(/\\s+/g, ' '))`);
                assert.ok(pills.some(t => /^All 3/.test(t)) && pills.some(t => /^Sent back 3/.test(t)) && !pills.some(t => /Permission|Question/.test(t)), 'the kind pills of this tab: All, Sent back: ' + JSON.stringify(pills));
                // the sentence of an inactive agent is whole: nothing cut, on the phone too (the mock's 390 row)
                const whole = await ev(`(() => { const l = (${row('Asleep file.txt')}).querySelector('.inbox-wait-line'), r = l.getBoundingClientRect(), card = l.closest('.dt-row, tr').getBoundingClientRect(); return { fits: l.scrollWidth <= l.clientWidth + 1 && l.scrollHeight <= l.clientHeight + 1, inside: r.left >= card.left - 1 && r.right <= card.right + 1, wraps: getComputedStyle(l).whiteSpace, text: l.textContent }; })()`);
                assert.ok(whole.fits && whole.inside && whole.wraps === 'normal', 'the asleep agent’s whole sentence shows, inside the row: ' + JSON.stringify(whole));
                // More: an awake agent can be nudged or given another note; an asleep or archived one is dealt with on the board
                const menuOf = name => ev(`(async () => { const t = (${row(name)}).querySelector('[aria-label^="More actions for"]'); t.click(); await new Promise(x => setTimeout(x, 250)); const m = [...document.querySelectorAll('.inbox-row-more .menu:not([hidden]) [role=menuitem]')].map(b => b.textContent.trim()); t.click(); await new Promise(x => setTimeout(x, 150)); return m; })()`); // sleep-ok: the menu opening, the repaint after a theme change, before a picture
                const m1 = await menuOf('Awake file.txt'), m2 = await menuOf('Asleep file.txt'), m3 = await menuOf('Archived file.txt');
                assert.deepEqual(m1.filter(t => /Nudge|note|board|anyway|Stop/.test(t)), ['Nudge Writer A', 'Add another note', 'Approve anyway', 'Stop waiting'], 'awake: Nudge and Add another note, then Approve anyway and Stop waiting: ' + JSON.stringify(m1));
                assert.deepEqual(m2.filter(t => /Nudge|note|board|anyway|Stop/.test(t)), ['Reassign on board', 'Approve anyway', 'Stop waiting'], 'asleep: Reassign on board: ' + JSON.stringify(m2));
                assert.deepEqual(m3.filter(t => /Nudge|note|board|anyway|Stop/.test(t)), ['Hand off on board', 'Approve anyway', 'Stop waiting'], 'archived: Hand off on board: ' + JSON.stringify(m3));
                await ev(`document.querySelector('[aria-controls="inbox-needs-menu"]').click(); true`);
                await waitFor(`!!document.querySelector('.inbox-filter-pop') && document.querySelector('.inbox-filter-pop').getClientRects().length > 0`, 'the Filters panel opens', 5000);
                await new Promise(r => setTimeout(r, 300)); // sleep-ok: the panel settles
                const pop = await ev(`(() => { const m = document.querySelector('.inbox-filter-pop'); const fs = [...m.querySelectorAll('.list-bar-field')].filter(f => f.getClientRects().length && f.querySelector('.list-bar-field-label')); const rows = fs.map(f => { const r = f.getBoundingClientRect(), l = f.querySelector('.list-bar-field-label').getBoundingClientRect(), c = f.querySelector('select').getBoundingClientRect(); return { left: Math.round(r.left), top: r.top, bottom: r.bottom, labelGap: Math.round(c.top - l.bottom) }; }); const under = rows.map((a, i) => { const next = rows.filter(b => b.left === a.left && b.top > a.top).sort((x, y) => x.top - y.top)[0]; return next ? Math.round(next.top - a.bottom) : null; }).filter(v => v !== null); return { n: rows.length, labelGaps: [...new Set(rows.map(r => r.labelGap))], under: [...new Set(under)] }; })()`);
                assert.ok(pop.n >= 5 && pop.labelGaps.every(g => g >= 3 && g <= 5) && pop.under.length && pop.under.every(g => g >= 9 && g <= 11), 'the Filters panel spaces as mock v3: a label 4 px over its select, 10 px under the control above it (final walk: tight today): ' + JSON.stringify(pop));
                await shot('agent-filters');
                await ev(`document.querySelector('[aria-controls="inbox-needs-menu"]').click(); true`);
                // the Filters panel of this tab: Agent state and Group by Agent (the other tab has neither)
                assert.deepEqual(await ev(`(() => { const s = [...document.querySelectorAll('#inbox-needs-menu select')].find(x => [...x.options].some(o => o.value === 'blockers')); return s ? { value: s.value, shown: s.selectedOptions[0].textContent.trim(), disabled: s.disabled } : null; })()`), { value: 'oldest', shown: 'Waiting longest', disabled: true }, 'the Sort field says what the line says: longest waiting first, and is not a choice here (final walk S4)');
                assert.equal(await ev(`!!document.querySelector('.inbox-agent-state-field select') && !!document.querySelector('.inbox-agent-group-field select') && (document.querySelector('.inbox-group-review-toggle') || { hidden: true }).hidden`), true, 'the panel has Agent state and its own Group by');
                await ev(`(() => { const s = document.querySelector('.inbox-agent-state-field select'); s.value = 'asleep'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!!(${row('Asleep file.txt')}) && !(${row('Awake file.txt')}) && !(${row('Archived file.txt')})`, 'Agent state: Asleep shows only the asleep agent’s file', 8000);
                assert.match(await ev(`document.querySelector('[data-needs-tab="agent"]').textContent`), /3/, 'the tab still counts all three');
                await ev(`(() => { const s = document.querySelector('.inbox-agent-state-field select'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!!(${row('Awake file.txt')}) && !!(${row('Archived file.txt')})`, 'All shows them again', 8000);
                await ev(`(() => { const s = document.querySelector('.inbox-agent-group-field select'); s.value = 'agent'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`document.querySelectorAll('.inbox-needs-results .dt-group').length === 3`, 'Group by Agent: a heading for each of the three agents', 8000);
                const heads = await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group')].map(g => g.textContent.replace(/\\s+/g, ' ').trim())`);
                assert.ok(heads.some(t => /Writer A Awake/.test(t)) && heads.some(t => /Writer B Asleep/.test(t)) && heads.some(t => /Writer C Archived/.test(t)), 'each heading names the agent and its state: ' + JSON.stringify(heads));
                const gh = await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group')].map(g => ({ t: g.textContent.replace(/\\s+/g, ' ').trim(), meta: g.querySelector('.inbox-group-meta')?.textContent || '', btn: [...g.querySelectorAll('button')].map(b => b.textContent.trim()) }))`);
                const ghOf = n => gh.find(g => g.t.includes(n));
                assert.match(ghOf('Writer B').meta, /^1 waiting · since .+ ago$/, 'the heading says how many wait and since when: ' + JSON.stringify(gh));
                assert.deepEqual(ghOf('Writer B').btn, [width === 390 ? 'Wake' : 'Wake Writer B'], 'an asleep agent’s heading has Wake (a phone says just Wake, mock v3; #20130): ' + JSON.stringify(gh));
                assert.equal(await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group')].find(g => /Writer B/.test(g.textContent)).querySelector('button').getAttribute('aria-label')`), 'Wake Writer B', 'the name stays in the aria-label');
                assert.deepEqual(ghOf('Writer C').btn, ['Start agent'], 'an archived agent’s heading has Start agent: ' + JSON.stringify(gh));
                assert.deepEqual(ghOf('Writer A').btn, [], 'an awake agent’s heading has no button: ' + JSON.stringify(gh));
                assert.match(ghOf('Writer B').t, /Writer B Asleep · 2 h/, 'an asleep agent’s heading says how long: ' + JSON.stringify(gh));
                assert.notEqual(await ev(`getComputedStyle(document.querySelector('.inbox-needs-results th.inbox-group-flex'), '::before').content`), 'none', 'the heading has the person icon');
                { const f = await ev(`(() => { const th = document.querySelector('.inbox-needs-results th.inbox-group-flex'), c = e => e ? getComputedStyle(e) : {}; return { name: c(th).fontSize, weight: Number(c(th).fontWeight), meta: c(th.querySelector('.inbox-group-meta')).fontSize, chip: c(th.querySelector('.inbox-wait-state')).fontSize }; })()`); if (process.env.DUMP_FONTS) throw new Error('DUMP ' + JSON.stringify(f)); assert.equal(f.name, '13.5px', 'the heading name is mock v3\u2019s .ib-group-title size (the list\u2019s 0.84375rem, 13.5 px): ' + JSON.stringify(f)); assert.ok(f.weight >= 600, 'and its weight is semibold (600, the token nearest the 650 of mock v3): ' + JSON.stringify(f)); }
                assert.equal(await ev(`document.querySelectorAll('#group-table-view tr.inbox-kind-row .inbox-wait-state, #group-table-view tr.inbox-kind-row .inbox-wait-line, #group-table-view tr.inbox-kind-row .inbox-wait-target').length`), 0, 'grouped by agent, a row does not say "Waiting on X", its state or the callout again (mock v3)');
                assert.deepEqual(await Promise.all(['Archived file.txt', 'Asleep file.txt', 'Awake file.txt'].map(n => ev(`(() => { const t = ${row(n)}, c = getComputedStyle(t); return c.boxShadow !== 'none' && c.backgroundColor !== 'rgba(0, 0, 0, 0)'; })()`))), [true, true, false], 'grouped by agent the Archived and Asleep rows are tinted with their rail and the Awake row is not (mock v3 is-rail-asleep, is-rail-archived)');
                assert.equal(await ev(`[...document.querySelectorAll('#group-table-view tr.inbox-kind-row .inbox-sent-back')].map(c => c.textContent.trim()).join('|')`), 'Sent back|Sent back|Sent back', 'the row’s chip is just Sent back');
                assert.deepEqual(await clashes(), [], 'grouped by agent the cards do not print over each other');
                if (width === 390) assert.equal(await ev(`(() => { const th = document.querySelector('.inbox-needs-results th.inbox-group-flex'), r = th.querySelector('.inbox-group-right').getBoundingClientRect(), t = th.getBoundingClientRect(); return Math.abs(r.left - t.left) < 40 && r.bottom > th.firstElementChild.getBoundingClientRect().bottom; })()`), true, 'a phone heading’s count and button sit on their own line, from the left edge');
                assert.equal(await ev(`document.querySelectorAll('.inbox-agent-status .inbox-st-dot').length`), 3, 'the count line has a coloured dot for each of the three states');
                assert.deepEqual(await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group th')].map(th => ({ chip: th.querySelector('.inbox-wait-state')?.textContent.trim(), plain: /\\u00b7 (Awake|Asleep|Archived)/.test([...th.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('')) }))`), [{ chip: 'Archived', plain: false }, { chip: 'Asleep \u00b7 2 h', plain: false }, { chip: 'Awake', plain: false }], 'each heading says the state as the row’s own chip beside the name, not as plain text in the title (final gap walk)');
                assert.equal(await ev(`document.querySelectorAll('.inbox-needs-results tr.dt-row .inbox-wake, .inbox-needs-results tr.dt-row .inbox-open-agent').length`), 0, 'grouped by agent, the rows do not repeat the heading’s Wake / Start agent, nor Open agent');
                // a filter that hides everything: the empty result names the filters and Show all carries the count (the mock)
                await ev(`(() => { const s = document.querySelector('.inbox-agent-state-field select'); s.value = 'archived'; s.dispatchEvent(new Event('change', { bubbles: true })); const q = document.getElementById('inbox-search'); q.value = 'zzzz'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await waitFor(`/Nothing waiting on an agent matches/.test(document.getElementById('group-table-view').innerText)`, 'the filtered empty result of the second tab', 8000);
                const fe = await ev(`(() => { const e = document.querySelector('.inbox-needs-results .empty-state, #group-table-view .empty-state'); return e ? { line: e.querySelector('.empty-state-line').textContent, buttons: [...e.querySelectorAll('button')].map(b => b.textContent.trim()) } : null; })()`);
                assert.match(fe.line, /^Nothing waiting on an agent matches Agent state: Archived \+ Filtered by: zzzz\.$/, 'the filtered empty result names the filters: ' + JSON.stringify(fe)); assert.deepEqual(fe.buttons, ['Show all (3)'], 'Show all carries the count: ' + JSON.stringify(fe));
                await ev(`[...document.querySelectorAll('.empty-state button')].find(b => /Show all/.test(b.textContent)).click(); true`);
                await waitFor(`!!(${row('Awake file.txt')})`, 'Show all brings the rows back', 8000);
                await ev(`(() => { const s = document.querySelector('.inbox-agent-group-field select'); s.value = 'agent'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`document.querySelectorAll('.inbox-needs-results .dt-group').length === 3`, 'Group by Agent is back for the next steps', 8000);
                await shot('agent-grouped');
                await ev(`(() => { const s = document.querySelector('.inbox-agent-group-field select'); s.value = 'none'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!document.querySelector('.inbox-needs-results .dt-group')`, 'None takes the headings away', 8000);
                await shot('agent');
                // Wake wakes the agent
                await ev(`window.__woke = []; const o = window.fetch; window.fetch = (u, opts) => { if (/\\/wake$|\\/unarchive$/.test(String(u))) { window.__woke.push(String(u)); return Promise.resolve(new Response(JSON.stringify({ ok: true, sleeping: false, archived: false }), { headers: { 'Content-Type': 'application/json' } })); } return o(u, opts); }; true`);
                await ev(`[...(${row('Asleep file.txt')}).querySelectorAll('.inbox-review-actions button')].find(b => b.textContent === 'Wake').click(); true`);
                await waitFor(`window.__woke.some(u => /sess-asleep\\/wake$/.test(u))`, 'Wake asks the server to wake that agent', 8000);
                // the Operator's answered ask and sent comment, from the server's list (#19916, the shape of coral://artifacts/cee5893a)
                await ev(`(async () => { const S = window.__coralStatic || '/static/', m = await import(S + 'state.js'), ago = min => new Date(Date.now() - min * 60000).toISOString(); m.state.liveSessions = [...m.state.liveSessions, { session_id: 'sess-devops', name: 'DevOps Engineer', display_name: 'DevOps Engineer', agent_type: 'claude', working: false, board_project: '${team}' }, { session_id: 'sess-copy', name: 'Copywriter', display_name: 'Copywriter', agent_type: 'claude', archived: true, sleeping: true, board_project: '${team}' }];
                    window.__waiting = [{ kind: 'answered_ask', id: 11, board: '${team}', agent: { name: 'DevOps Engineer', role: 'DevOps', session_id: 'sess-devops' }, since: ago(18), title: 'Tag v2.1.1 from 64e10a3604 once CDP is green?', operator_words: 'Approved — tag v2.1.1 and post the release notes.', goal: { id: 250, title: 'Release process' }, task: { id: 19790, title: 'Tag' }, artifact: null, thread_id: null },
                        { kind: 'answered_ask', id: 12, board: '${team}', agent: { name: 'Copywriter', role: 'Copy', session_id: 'sess-copy' }, since: ago(1440), title: 'Which hero subhead: v2 or v3?', operator_words: 'Trim the hero subhead to one sentence.', goal: { id: 241, title: 'Inbox' }, task: null, artifact: null, thread_id: null }];
                    const W = await import(S + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                await waitFor(`/Answered ask/.test(document.getElementById('group-table-view').innerText) && /Which hero subhead/.test(document.getElementById('group-table-view').innerText)`, 'the two answered asks are rows of the tab', 8000);
                const text = await ev(`document.getElementById('group-table-view').innerText.replace(/\\s+/g, ' ')`);
                assert.ok(text.includes('Answered ask') && text.includes('Waiting on DevOps Engineer') && text.includes('Your answer: “Approved — tag v2.1.1 and post the release notes.”'), 'the answered ask says who it waits on and the Operator’s words: ' + text.slice(0, 900));
                assert.ok(text.includes('Waiting on Copywriter') && text.includes('Your answer: “Trim the hero subhead to one sentence.”') && /Copywriter is archived/.test(text), 'the second answered ask and its archived agent: ' + text.slice(0, 900));
                assert.ok(!text.includes('Comment sent') && !text.includes('landing-copy-v2.md') && !text.includes('A plain comment is not a wait'), 'no plain comment is listed here (none is in this fixture; a comment with no For review row is covered below): ' + text.slice(0, 900));
                assert.match(await ev(`document.querySelector('[data-needs-tab="agent"]').textContent`), /5/, 'the tab counts the five items');
                const btn = name => ev(`[...(${row(name)}).querySelectorAll('.inbox-review-actions button, .inbox-review-actions a')].map(b => b.textContent.trim())`);
                const askBtns = await btn('Tag v2.1.1'), commentBtns = await btn('Which hero subhead');
                assert.ok(askBtns.includes('Open agent') && !askBtns.includes('Wake') && !askBtns.includes('Start agent'), 'an awake agent’s ask: Open agent, no Wake: ' + JSON.stringify(askBtns));
                assert.ok(!askBtns.includes('Open goal') && !askBtns.includes('Open task'), 'an answered ask has no Open goal button: the goal and the task are chips (#20075): ' + JSON.stringify(askBtns));
                if (width === 1280) {
                    const dot = await ev(`(async () => { const tr = ${row('Tag v2.1.1')}, meta = tr.querySelector('.inbox-meta'), m = await import((window.__coralStatic || '/static/') + 'ask_subject_links.js'), links = m.askSubjectLinks({ board: '${team}', asker: 'DevOps Engineer' }, [{ kind: 'goal', id: 250 }, { kind: 'task', id: 19790 }], undefined, () => {}); meta.append(links); const before = getComputedStyle(links, '::before').content; links.remove(); return before; })()`);
                    assert.ok(['none', 'normal', '""'].includes(dot), 'question Goal/Task chips have no leading generated separator (#20328): ' + dot);
                    const clipped = await ev(`(() => { const n = (${row('Tag v2.1.1')}).querySelector('.inbox-review-name'); n.textContent = 'Which tone should the README use? '.repeat(12); const s = getComputedStyle(n); return { display: s.display, overflow: s.overflow, ellipsis: s.textOverflow, whiteSpace: s.whiteSpace, clipped: n.scrollWidth > n.clientWidth }; })()`);
                    assert.deepEqual(clipped, { display: 'block', overflow: 'visible', ellipsis: 'ellipsis', whiteSpace: 'normal', clipped: false }, '#20938 Titles first: a long waiting title wraps instead of being cut');
                    await ev(`(${row('Which tone')}).querySelector('.inbox-review-name').textContent = 'Tag v2.1.1 from 64e10a3604 once CDP is green?';true`);
                }
                if (width === 1280) assert.ok(/No reply or task update yet/.test(await ev(`(${row('Tag v2.1.1')}).textContent`)), 'an answered ask says No reply or task update yet (#20075)');
                                if (width === 1280) assert.equal(await ev(`getComputedStyle((${row('Tag v2.1.1')}).querySelector('.inbox-nudge')).borderTopColor`), 'rgba(0, 0, 0, 0)', 'Nudge is quiet text, not a bordered button (#20075)');
                assert.ok(askBtns.includes('Nudge'), 'an awake agent’s ask has a Nudge button beside Open agent, as the mock draws it (#20067 row 15): ' + JSON.stringify(askBtns));
                assert.ok(!commentBtns.includes('Nudge'), 'an archived agent is not nudged: ' + JSON.stringify(commentBtns));
                assert.equal(await ev(`!!(${row('Tag v2.1.1')}).querySelector('.dt-check input')`), true, 'an answered ask has a checkbox like every Waiting on an agent row (#20067 row 13)');
                assert.equal(await ev(`!!(${row('Which hero subhead')}).querySelector('.dt-check input')`), true, 'the second answered ask has a checkbox too');
                assert.equal(await ev(`(${row('Tag v2.1.1')}).querySelector('.inbox-kind-icon').getAttribute('aria-label')`), 'Answered ask', 'the row’s icon is named for what the row is, not as a Question (#20067 row 14)');
                assert.equal(await ev(`(() => { const a = (${row('Which hero subhead')}).querySelector('.inbox-review-actions'), edge = a.getBoundingClientRect().right + 1; return [...a.children].filter(c => getComputedStyle(c).position !== 'absolute').every(c => c.getBoundingClientRect().right <= edge && c.scrollWidth <= c.clientWidth + 1); })()`), true, width + ': every action stays inside the card, Open agent is not cut (#20075)');
                await shot('answered');
                assert.ok(commentBtns.includes('Start agent'), 'an archived agent’s answered ask: Start agent: ' + JSON.stringify(commentBtns));
                // an answer or a comment wakes a sleeping agent that is not archived (#19897, #19901): the line says so and there is no Wake
                await ev(`(async () => { const S = window.__coralStatic || '/static/', m = await import(S + 'state.js'); m.state.liveSessions = m.state.liveSessions.map(s => s.session_id === 'sess-devops' ? { ...s, sleeping: true } : s); const W = await import(S + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); document.dispatchEvent(new CustomEvent('coral:needs-updated')); document.querySelector('[data-needs-tab="you"]').click(); await new Promise(r => setTimeout(r, 200)); /* sleep-ok: the other tab draws first, then this one again */ document.querySelector('[data-needs-tab="agent"]').click(); return true; })()`);
                await waitFor(`/DevOps Engineer is asleep/.test(document.getElementById('group-table-view').innerText)`, 'a sleeping agent with an answered ask is said to be waking', 8000);
                assert.match(await ev(`document.getElementById('group-table-view').innerText.replace(/\\s+/g, ' ')`), /DevOps Engineer is asleep . your answer is waking it/, 'the line says the answer is waking it');
                assert.ok((await btn('Tag v2.1.1')).includes('Wake'), 'the amber Wake shows on an asleep agent\u2019s answered ask too, beside the line that says the answer is waking it (mock S4, #20101): ' + JSON.stringify(await btn('Tag v2.1.1')));
                assert.equal(await badge(), badgeBefore, 'the badge does not count them');
                const pills2 = await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .team-tb-pills .goals-chip')].map(b => b.textContent.trim().replace(/\\s+/g, ' '))`);
                assert.deepEqual(pills2, ['All 5', 'Sent back 3', 'Answered ask 2'], 'the pills of this tab: ' + JSON.stringify(pills2));
                await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .team-tb-pills .goals-chip')].find(b => /^Answered ask/.test(b.textContent)).click(); true`);
                await waitFor(`!!(${row('Tag v2.1.1')}) && !!(${row('Which hero subhead')}) && !(${row('Awake file.txt')})`, 'the Answered ask pill shows only that kind', 8000);
                await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .team-tb-pills .goals-chip')].find(b => /^All/.test(b.textContent)).click(); true`);
                await waitFor(`!!(${row('Awake file.txt')}) && !!(${row('Which hero subhead')})`, 'All shows the five again', 8000);
                { // an archived agent whose only row is a sent comment still has Start agent on its heading (the row does not carry it: grouped, the heading does)
                    const grp = v => ev(`(() => { const s = document.querySelector('.inbox-agent-group-field select'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                    await grp('agent'); await waitFor(`document.querySelectorAll('.inbox-needs-results .dt-group').length >= 3`, 'grouped by agent again', 8000);
                    // an asleep agent with a thread row AND a file row: one heading, as the mock has one per agent (#20190, walk item 9)
                    await ev(`(async () => { window.__waiting = [...window.__waiting, { kind: 'answered_ask', id: 'ask-wb', board: '${team}', agent: { name: 'Writer B', role: 'Writer', session_id: 'sess-asleep' }, since: new Date(Date.now() - 90000).toISOString(), title: 'A thread', operator_words: 'Trim it', goal: null, task: null, artifact: null, thread_id: null }]; const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                    await waitFor(`!!(${row('A thread')})`, 'the thread row of Writer B is in the list', 8000);
                    { const wb = await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group')].filter(g => /Writer B/.test(g.textContent)).map(g => g.textContent.replace(/\\s+/g, ' ').trim())`); assert.equal(wb.length, 1, 'an agent with a thread row and a file row has ONE heading: ' + JSON.stringify(wb)); assert.match(wb[0], /2 waiting/, 'counting both rows: ' + JSON.stringify(wb)); }
                    await ev(`(async () => { window.__waiting = window.__waiting.filter(i => i.id !== 'ask-wb'); const W = await import((window.__coralStatic || '/static/') + 'inbox_waiting_agent.js'); W.forget(); await W.load({ force: true }); return true; })()`);
                    const g = await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group')].filter(h => /Copywriter/.test(h.textContent)).map(h => [...h.querySelectorAll('button')].map(b => b.textContent.trim()))`);
                    assert.deepEqual(g, [['Start agent']], 'an archived agent with only a comment row: the heading has Start agent: ' + JSON.stringify(g));
                    assert.equal(await ev(`!!(${row('Which hero subhead')}).querySelector('.inbox-wake')`), false, 'the comment row does not repeat it');
                    // #20123 (mock v3: Group by None / Agent / Goal on Waiting on an agent): a heading per goal, rows with no goal under one No goal heading
                    assert.deepEqual(await ev(`[...document.querySelectorAll('.inbox-agent-group-field select option')].map(o => o.textContent)`), ['None', 'Agent', 'Goal'], 'Group by offers None, Agent and Goal');
                    await grp('goal'); await waitFor(`document.querySelectorAll('.inbox-needs-results .dt-group').length >= 2`, 'grouped by goal', 8000);
                    const gh2 = await ev(`[...document.querySelectorAll('.inbox-needs-results .dt-group')].map(h => h.textContent.replace(/\\s+/g, ' ').trim())`);
                    assert.ok(gh2.some(t => /^Goal #250 · Release process · 1 waiting/.test(t)), 'a heading for the goal the answered ask serves: ' + JSON.stringify(gh2));
                    assert.ok(gh2.some(t => /^No goal · \d+ waiting/.test(t)) && gh2.filter(t => /^No goal/.test(t)).length === 1, 'rows with no goal sit under one No goal heading: ' + JSON.stringify(gh2));
                    assert.equal(await ev(`document.querySelectorAll('.inbox-needs-results .dt-group .inbox-wake').length`), 0, 'a goal heading has no Wake: that is the agent heading’s');
                    assert.ok(await ev(`!!(${row('Awake file.txt')}).querySelector('.inbox-open-agent, .inbox-wake, button')`), 'grouped by goal the rows keep their own buttons');
                    await shot('goal-grouped');
                    await grp('none'); await waitFor(`!document.querySelector('.inbox-needs-results .dt-group')`, 'ungrouped again', 8000);
                }
                if (width === 390) { const clash = await ev(`[...document.querySelectorAll('#group-table-view tr.inbox-kind-row')].map(tr => { const c = tr.querySelector('.inbox-wait-state'), m = tr.querySelector('.inbox-row-more-toggle, .dt-mail-more-toggle'); if (!c || !m || !c.getClientRects().length || !m.getClientRects().length) return null; const a = c.getBoundingClientRect(), b = m.getBoundingClientRect(); return a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1; }).filter(x => x === true).length`); assert.equal(clash, 0, '390 px: no row\'s state chip lies under its more dots (#20066)'); }
                if (width === 390) assert.deepEqual(await clashes(), [], 'the phone cards of Waiting on an agent do not print over each other, the blockers line and the Closes goal chip included (#20145)');
                if (width === 390) assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view tr.inbox-kind-row .inbox-wait-state')].filter(c => { const a = c.getBoundingClientRect(), r = c.closest('tr').getBoundingClientRect(); return a.width && (a.left < r.left - 1 || a.right > r.right + 1); }).map(c => c.className)`), [], 'phone wait-state chips stay inside their card (#20290)');
                { const t = await ev(`(${row('Archived file.txt')}).textContent`); assert.equal((t.match(/closes goal/gi) || []).length, 1, 'the goal a sent-back file closes is named once, by the green Closes goal callout (mock v3 .ib-callout-success), not again in the blockers line (#20190, walk item 10): ' + t.replace(/\\s+/g, ' ')); assert.match(t, /High priority: .Publish the notes. waits on this/, 'the blockers line still says what waits'); }
                assert.ok(await ev(`!!document.querySelector('#group-table-view tr.inbox-kind-row .inbox-age-flag')`) && await ev(`![...document.querySelectorAll('#group-table-view tr.inbox-kind-row')].find(t => /Awake file/.test(t.textContent)).querySelector('.inbox-age-flag')`), 'a wait of an hour or more has the warning mark, one of minutes does not (mock v3: 3 h, 1 d)');
                await shot('agent-five');
                if (width === 390) assert.match(await ev(`document.querySelector('.inbox-agent-status').innerText.trim()`), /^5 waiting · 3 inactive$/, 'a phone shows the mock’s one short count line, with no stray separators');
                if (width === 1280) {
                    const tops = () => ev(`[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr):not(.dt-group)')].map(r => Math.round(r.getBoundingClientRect().top))`);
                    const before = await tops();
                    await ev(`(${row('Awake file.txt')}).querySelector('.dt-check input').click(); true`);
                    await waitFor(`!!document.querySelector('.team-tb-selection')`, 'the bulk bar shows for a ticked row', 8000);
                    await new Promise(r => setTimeout(r, 300)); // sleep-ok: let the bar settle
                    assert.deepEqual(await tops(), before, 'ticking a row on the agent tab moves no row');
                    await shot('agent-ticked');
                    await ev(`(${row('Awake file.txt')}).querySelector('.dt-check input').click(); true`);
                    await waitFor(`!document.querySelector('.team-tb-selection')`, 'the bar goes when nothing is ticked', 8000);
                }
                if (width === 1280) { // walk #20009 item 5: Getting started shows on Waiting on you only, and that tab counts it
                    const count = key => ev(`Number(document.querySelector('[data-needs-tab="${key}"] .inbox-needs-tab-count')?.textContent.replace(/[^0-9]/g, '') || -1)`);
                    const tab = async key => { await ev(`document.querySelector('[data-needs-tab="${key}"]').click(); true`); await new Promise(r => setTimeout(r, 400)); }; // sleep-ok: let the tab redraw
                    const welcome = () => ev(`document.querySelectorAll('#group-table-view .inbox-welcome-actions').length`);
                    await tab('you'); const youBefore = await count('you');
                    await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); state.settings = { ...state.settings, inbox_welcome: 'on' }; document.dispatchEvent(new CustomEvent('coral:welcome-changed')); return true; })()`);
                    await tab('agent'); await tab('you');
                    const shown = await welcome();
                    assert.ok(shown >= 1, 'Getting started rows show on Waiting on you');
                    assert.equal(await count('you'), youBefore + shown, 'Waiting on you counts the Getting started rows it shows');
                    const nums = () => ev(`({ tab: Number(document.querySelector('[data-needs-tab="you"] .inbox-needs-tab-count')?.textContent.replace(/[^0-9]/g, '')), sidebar: Number(document.querySelector('#inbox-nav-list .view-list-item[data-key="needs"] .view-list-count')?.textContent.replace(/[^0-9]/g, '')), badge: Number(document.getElementById('nav-tab-hub-inbox-badge')?.textContent.replace(/[^0-9]/g, '')) })`);
                    for (let i = 0; i < 20; i++) { const n = await nums(); if (n.tab === n.sidebar && n.sidebar === n.badge) break; await new Promise(r => setTimeout(r, 250)); } // sleep-ok: the counts settle after a redraw
                    const n = await nums();
                    assert.ok(n.tab >= shown && n.tab === n.sidebar && n.sidebar === n.badge, 'Waiting on you, the sidebar and the red Inbox badge show one number, Getting started rows included (#20017): ' + JSON.stringify(n));
                    const allChip = await ev(`Number(document.querySelector('.nl-summary>strong')?.textContent.replace(/[^0-9]/g, '') || -1)`);
                    assert.equal(allChip, n.tab, 'the All chip counts what the tab and the list line count, Getting started rows included (#20067 row 4): chip ' + allChip + ', tab ' + n.tab);
                    await tab('agent');
                    assert.equal(await welcome(), 0, 'Getting started rows do not show on Waiting on an agent');
                    await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); state.settings = { ...state.settings, inbox_welcome: 'off' }; return true; })()`);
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
                assert.equal(await ev(`(${row('pick one')}).classList.contains('dt-unread')`), false, 'real: a waiting row is not unread');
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
