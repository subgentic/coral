// Saved is ONE list (#20508): files and messages together, newest saved first; each is a calm row as the Saved mock draws it (#22108): a kind icon, the name, line 2, a tag, the agent and the time. (Fixture from saved_files_actions.) The Saved folder's "Files for review" rows have the same actions as a Needs you row (#11799, the operator: they had Approve, Changes and Deny but no Dismiss): Approve, a Request changes icon and the three dots in their fixed slots (Dismiss and Deny are in the dots, #12231), the three dots with
// "Move to Needs you"; with a mouse the buttons are always shown (Needs you's rule: #11669 had them at the row's hover, #15120 put them on the bottom line), a phone has Deny and Dismiss in the dots. Dismiss takes the file out of Saved with a toast and Undo, and Undo brings it back
// (decisions 'ignore' and 'unignore', nothing else is posted). The server's tags are modelled in the page. 1440 and 390. Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const { connect } = require('./agent_view_harness');
const { pickSavedShow } = require('./helpers/saved_show');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { assertCountPill } = require('./helpers/count_pill');
const { setTheme } = require('./helpers/contrast');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'savedact-' + Date.now().toString(36);
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    const rowsOf0 = () => ev(`[...document.querySelectorAll('.saved-ledger .sl-row')].map(r => (r.textContent.match(/plan-\\d/) || [''])[0])`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1440, 800, false], [1280, 800, false], [390, 800, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'saved'], uploader: 'Plan Writer', produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?', ...(i === 2 ? { starred: true, version_line: 'version 3 of plan-2.md', goal_id: 47, goal_title: 'Faster order imports', review_question: 'Approve this queue design: named presets only, one heavy job a machine, the light ones beside it, and the old runner kept for a week?' } : {}), ...(i === 1 ? { saved_at: new Date(Date.now() - 60000).toISOString() } : {}) }); // plan-1 was saved later though plan-2 is the newer file
                window.__items = [1, 2].map(item).concat({ ...item(3), name: 'release-notes.md', tags: ['approved', 'saved'], review_question: '', saved_at: new Date(Date.now() - 3 * 86400000).toISOString() }, { ...item(4), name: 'schema-change.md', tags: ['denied', 'saved'], review_question: '', saved_at: new Date(Date.now() - 4 * 86400000).toISOString() }); // decided and still saved (#22133): under Done, with its verdict (Approved green, Denied amber) window.__calls = [];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase(), m = u.pathname.match(/^\\/api\\/board\\/${team}\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/);
                    if (method !== 'GET' && /^\\/api\\/board\\//.test(u.pathname)) window.__calls.push({ method, path: u.pathname.replace('/api/board/${team}', ''), body: opts.body ? JSON.parse(opts.body) : null });
                    if (u.pathname === '/api/saved' && method === 'GET') return json({ open: 2, done: 1, items: [{ id: 13, kind: 'board', ref: 'team-x', key: '7', title: 'Release Bot', snippet: 'v2.1.22 is out. The notes are on the release page.', team: 'team-x', saved_at: new Date(Date.now() - 2 * 86400000).toISOString(), done_at: new Date(Date.now() - 3600000).toISOString() }, { id: 11, kind: 'board', ref: 'team-x', key: '5', title: 'Backend Dev', snippet: 'the retry budget is per request. Each call gets three tries and a jittered back-off, and the limit is read from the team settings so it can be tuned without a release.', team: 'team-x', saved_at: new Date(Date.now() - 30000).toISOString(), goal: { id: 47, title: 'Faster order imports' } }, { id: 12, kind: 'board', ref: 'team-x', key: '6', title: 'Orchestrator', snippet: 'ship it when green', team: 'team-x', saved_at: new Date(Date.now() - 86400000).toISOString() }] });
                    if (u.pathname === '/api/team-artifacts') return new Promise(done => setTimeout(() => done(json((p => (p && p.tag_counts && u.searchParams.get('tag') === 'saved' && 'for review' in p.tag_counts ? { ...p, tag_counts: { ...p.tag_counts, 'for review': p.tag_counts['for review'] + 1 } } : p))(window.__reviewFixturePage(u,location.href,{'${team}':window.__items})))), window.__ntDelay || 0)); // the Inbox also reads the no-team list (#13574): this suite's files are all on its one team
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: '${team}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                    if (m[2] === 'review') {
                        if (body.decision === 'ignore') { it.tags = it.tags.filter(x => x !== 'for review').concat('ignored'); return json({ id: it.id, tags: it.tags }); }
                        if (body.decision === 'unignore') { it.tags = it.tags.filter(x => x !== 'ignored').concat('for review'); return json({ id: it.id, tags: it.tags }); }
                        if (body.decision === 'unsave') { it.tags = it.tags.filter(x => x !== 'saved'); return json({ id: it.id, tags: it.tags }); }
                    }
                    return json({ id: it.id, tags: it.tags }); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('saved')).then(() => true)`);
            await waitFor(`document.querySelectorAll('.saved-ledger .sl-row').length === 4`, at + 'Saved is one list of the two files and the two messages', 15000);
            await ev(framesJs(4));
            const shape = await ev(`(() => { const rows = [...document.querySelectorAll('.saved-ledger .sl-row')]; return { lists: document.querySelectorAll('.saved-ledger').length, order: rows.map(r => r.classList.contains('sl-file') ? 'file' : 'message'), names: rows.map(r => !!r.querySelector('.ir-title .ir-name')), icons: rows.map(r => r.querySelector('.ir-kind')?.getAttribute('aria-label')), tags: rows.map(r => r.querySelector('.ir-status')?.textContent.trim() || ''), approve: rows.filter(r => r.querySelector('.inbox-approve-action, [data-slot="approve"]')).length, count: document.querySelector('.saved-ledger-count')?.textContent || '', heads: document.querySelectorAll('.saved-ledger-wrap .inbox-card-head').length }; })()`);
            check(shape.lists === 1, at + 'one list, not a files list and a messages list: ' + JSON.stringify(shape));
            check(JSON.stringify(shape.order) === JSON.stringify(['message', 'file', 'file', 'message']), at + 'newest saved first, files and messages mixed (the older message last): ' + JSON.stringify(shape.order));
            const plans = (await rowsOf0()).filter(Boolean);
            check(JSON.stringify(plans) === JSON.stringify(['plan-1', 'plan-2']), at + 'a file saved later sorts first, by saved_at not by its version time: ' + JSON.stringify(plans));
            const age = await ev(`(() => { const r = [...document.querySelectorAll('.saved-ledger .sl-row')].find(x => /plan-1/.test(x.textContent)); return r ? (r.querySelector('.ir-time')?.textContent || r.textContent) : ''; })()`);
            if (!mobile) check(/\b1 ?m(in)? ago/.test(age) && !/\b8 ?m(in)? ago/.test(age), at + 'the time a Saved file shows is saved_at (1 min ago), not its version time (8 min ago): ' + age.replace(/\s+/g, ' ').slice(0, 160));
            check(shape.names.every(Boolean) && JSON.stringify(shape.icons) === JSON.stringify(['Saved message', 'Document', 'Document', 'Saved message']), at + 'every row: its kind glyph (named) and the name on line 1 (task #22405): ' + JSON.stringify(shape));
            check(JSON.stringify(shape.tags) === JSON.stringify(['Saved', 'To review', 'To review', 'Saved']) && shape.approve === 0, at + 'a file still to decide says To review, a message with no tag says Saved (spec v5 section 12), and no row has Approve: ' + JSON.stringify([shape.tags, shape.approve]));
            const sideCount = () => ev(`(document.querySelector('.view-list-item[data-key="saved"] .view-list-count') || {}).textContent || ''`);
            if (!mobile) await waitFor(`((document.querySelector('.view-list-item[data-key="saved"] .view-list-count') || {}).textContent || '') === '4'`, at + 'the sidebar Saved number', 6000).catch(() => {});
            if (!mobile) check(await sideCount() === '4', at + "the sidebar's Saved number is the Open list's (task #22181): 2 files to decide and 2 open messages, never the Done items, and the files are the rows, not the page's tag count (here one more than its rows: a file decided since it was read, or held twice): " + JSON.stringify(await sideCount()));
            check(shape.count === '' && shape.heads === 0, at + 'no summary line under the toolbar: the count is the heading pill alone (task #22711): ' + JSON.stringify([shape.count, shape.heads]));
            await assertCountPill(ev, `${w} px saved`, /^4 saved$/);
            for (const theme of ['light', 'dark']) { await setTheme(ev, theme); await ev(framesJs(3)); await shot(`saved-one-list-${w}-${theme}`); }
            // the states the first picture has not (the designer's point 10): the pointer on a row, a starred file with its version, goal and long question; then the open phone menu; then the Done tab
            for (const theme of ['light', 'dark']) {
                await setTheme(ev, theme); await ev(framesJs(3));
                if (!mobile) {
                    const p = await ev(`(() => { const r = [...document.querySelectorAll('.saved-ledger .sl-row')].find(x => /plan-1/.test(x.textContent)).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height, next: r.bottom }; })()`);
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(2));
                    const hov = await ev(`(() => { const r = [...document.querySelectorAll('.saved-ledger .sl-row')].find(x => /plan-1/.test(x.textContent)); const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; const bs = [...r.querySelectorAll('.ir-actions > button')], rb = bs.filter(b=>!b.matches('.ir-more')).map(b => b.getBoundingClientRect()), more=r.querySelector('.ir-more').getBoundingClientRect(), title=r.querySelector('.ir-title').getBoundingClientRect(), when=r.querySelector('.ir-time').getBoundingClientRect(), overlap=(a,b)=>Math.min(a.right,b.right)>Math.max(a.left,b.left)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1; return { acts: vis(r.querySelector('.ir-actions')), right: vis(r.querySelector('.ir-status')) || vis(r.querySelector('.ir-time')), h: r.getBoundingClientRect().height, bottom: r.getBoundingClientRect().bottom, words: bs.map(b => b.textContent.trim()), gaps: rb.slice(1).map((b, i) => Math.round(b.left - rb[i].right)), below: rb.every(b => b.top >= title.bottom - 1), moreLine: more.top >= title.bottom - 1 && rb.every(b => Math.abs(b.top - more.top) <= 1), clear: rb.every(b=>!overlap(b,more)&&!overlap(b,when))&&!overlap(more,when), edge: rb.length&&Math.abs(rb.at(-1).right+6-more.left)<=1, sizes: [...rb,more].every(b=>Math.abs(b.height-32)<=1) }; })()`);
                    check(hov.acts && hov.right && hov.below && hov.moreLine && hov.clear && hov.edge && hov.sizes, at + theme + ': the pointer shows actions below the title, More last on the action line, equal 32px controls, clear of time (task #24184): ' + JSON.stringify(hov));
                    check(Math.abs(hov.h - p.h) < 1 && Math.abs(hov.bottom - p.next) < 1, at + theme + ': the row keeps its height on hover, nothing under it moves: ' + JSON.stringify([p.h, hov.h]));
                    check(JSON.stringify(hov.words) === JSON.stringify(['Remove', '⋯']) && hov.gaps.every(g => g === 6), at + theme + ': Remove and More retain their labels; same-line actions use the shared 6px gap (#23568): ' + JSON.stringify(hov));
                    await shot(`saved-states-${w}-hover-${theme}`);
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 790 });
                } else {
                    await ev(`document.querySelector('.saved-ledger button[aria-label="More actions: plan-2.md"]').click(); true`);
                    await waitFor(`[...document.querySelectorAll('.saved-ledger .menu:not([hidden]) .menu-item')].some(x => x.textContent.trim() === 'Remove')`, at + 'the row\'s menu opens with Remove', 5000);
                    await shot(`saved-states-${w}-menu-${theme}`);
                    await ev(`(() => { const t = document.querySelector('.saved-ledger button[aria-label="More actions: plan-2.md"]'); if (t.getAttribute('aria-expanded') === 'true') t.click(); return true; })()`); await ev(framesJs(2)); // its own ⋯ shuts the shared row's menu
                    check(await ev(`!document.querySelector('.saved-ledger .menu:not([hidden])')`), at + 'the row\'s menu shuts from its ⋯');
                }
            }
            const star = await ev(`(() => { const r = [...document.querySelectorAll('.saved-ledger .sl-row')].find(x => /plan-2/.test(x.textContent)); return { star: !!r.querySelector('.ir-star[aria-pressed="true"], .ir-star-mark'), ver: (r.querySelector('.ir-ver') || {}).textContent || '', goal: (r.querySelector('.ir-refs .ir-link') || {}).textContent || '', name: (r.querySelector('.ir-refs .ir-link') || { getAttribute: () => '' }).getAttribute('aria-label') }; })()`);
            check(star.star && star.ver === 'version 3' && star.goal === 'Faster order imports' && star.name === 'Goal: Faster order imports', at + 'a starred file shows its star, its version and its goal (mock v4: the goal on a phone too): ' + JSON.stringify(star));
            const mgoal = await ev(`(() => { const r = [...document.querySelectorAll('.saved-ledger .sl-row')].find(x => /retry budget/.test(x.textContent)); const g = r.querySelector('.ir-refs .ir-link'); return { text: g ? g.textContent : '', name: g ? g.getAttribute('aria-label') : '', tag: g ? g.tagName : '' }; })()`);
            check(mgoal.text === 'Faster order imports' && mgoal.name === 'Goal: Faster order imports' && mgoal.tag === 'BUTTON', at + "a board message shows its task's goal by its title, with no number (task #23888), as a link (#22133; mock v4 on a phone too): " + JSON.stringify(mgoal));
            await ev(pickSavedShow('done'));
            await waitFor(`!!document.querySelector('.saved-ledger') && /v2\\.1\\.22 is out/.test(document.querySelector('.saved-ledger').textContent)`, at + 'the Done tab lists the message marked done', 8000);
            const done = await ev(`(() => { const rows = [...document.querySelectorAll('.saved-ledger .sl-row')]; return { rows: rows.map(r => (r.querySelector('.ir-name') || {}).textContent + '|' + ((r.querySelector('.ir-status') || {}).textContent || '').trim()), count: (document.querySelector('.saved-ledger-count') || {}).textContent || '', head: (document.querySelector('.inbox-folder-head') || {}).textContent || '' }; })()`);
            check(done.rows.length === 3 && done.rows.includes('release-notes.md|✓ Approved') && done.rows.includes('schema-change.md|× Denied') && done.rows.some(x => /^v2\.1\.22 is out/.test(x)) && done.count === '' && /3 done/.test(done.head), at + 'the Done tab: the message marked done and the approved and denied files with their verdicts as the tag (#22133): ' + JSON.stringify(done));
            if (!mobile) check(await sideCount() === '4', at + 'on Done the sidebar number is still the Open count (task #22181): ' + JSON.stringify(await sideCount()));
            const tones = await ev(`[...document.querySelectorAll('.saved-ledger .ir-status')].map(t => t.textContent.trim() + ':' + [...t.classList, ...[...t.querySelectorAll('*')].flatMap(c => [...c.classList])].filter(c => /^ir-tone-/.test(c)).join(''))`);
            check(tones.includes('✓ Approved:ir-tone-green') && tones.includes('× Denied:ir-tone-red'), at + "Approved is green and Denied is Activity's red (the Orchestrator, round 4): " + JSON.stringify(tones));
            for (const theme of ['light', 'dark']) { await setTheme(ev, theme); await ev(framesJs(3)); await shot(`saved-states-${w}-done-${theme}`); }
            if (mobile) await ev(pickSavedShow('open'));
            if (!mobile) { // a touch screen wider than a phone has no hover: the buttons and the right side show together, on one line (the designer's point 7)
                await Emulation.setDeviceMetricsOverride({ width: 1024, height: 800, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 }); await ev(pickSavedShow('open')); // the list is drawn again with no hover
                await waitFor(`!!document.querySelector('.saved-ledger') && /plan-1/.test(document.querySelector('.saved-ledger').textContent)`, at + 'Open again', 8000); await ev(framesJs(3));
                const touch = await ev(`(() => { const r = [...document.querySelectorAll('.saved-ledger .sl-row')].find(x => /plan-2/.test(x.textContent)); const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; const more = r.querySelector('[data-ir-ctl="menu"]'); return { more: vis(more), label: more?.getAttribute('aria-label') || '', status: vis(r.querySelector('.ir-status')) }; })()`);
                check(touch.more && touch.status && touch.label === 'More actions: plan-2.md', at + 'wide touch (no hover): the row\'s ⋯ is on screen at rest beside its status, so its actions are reachable without a pointer: ' + JSON.stringify(touch));
                await setTheme(ev, 'light'); await ev(framesJs(3)); await shot('saved-states-1024-touch-light');
                await Emulation.setTouchEmulationEnabled({ enabled: false });
            }
            await removeBoards(ev, [team]).catch(() => {});
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('saved_one_list_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
