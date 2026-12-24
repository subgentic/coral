// Task #24045 (the Operator: "I need an expand all, collapse all icon in our pages in the inbox"): one icon button on the toolbar row of every Inbox view whose list folds, just left of Filters (the Operator's review).
// When any fold is open it folds them all ("Collapse all", unfold_less); when all are shut it opens them all ("Expand all", unfold_more). Hidden when nothing folds (Activity by Day, Goals' Flat tasks).
// Each view at 1280 and 390: Needs you grouped by goal, Waiting on an agent, Activity by Goal, Goals, Files by goal. Every fold head's aria-expanded and its group's hidden are checked after each press,
// and the button keeps a 44 px target on a phone. Invented data (fetch stubs), TZ=UTC; CORAL_SCREENSHOT_DIR saves each view before and after, dark and light.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;
const TEAM = 'fold-' + Date.now().toString(36);
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async (name, w, h) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: { x: 0, y: 0, width: w, height: Math.min(h, 640), scale: 1 } })).data, 'base64')); };
    // The button and every fold of the view's list, as numbers and words.
    const read = () => ev(`(() => { const tv = document.getElementById('group-table-view'), b = [...tv.querySelectorAll('.inbox-fold-all')].find(x => !x.closest('[hidden]') && x.getClientRects().length > 0), vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const heads = [...tv.querySelectorAll('.ir-list .ir-row')].filter(r => !r.closest('.inbox-folder-toolbar') && r.querySelector('.ir-fold[aria-expanded]'));
        const folds = heads.map(r => { const f = r.querySelector('.ir-fold[aria-expanded]'), g = document.getElementById(f.getAttribute('aria-controls')); return { open: f.getAttribute('aria-expanded'), hidden: g ? g.hidden : null, shown: !r.parentElement.closest('[hidden]') }; });
        const r = b && b.getBoundingClientRect(), prev = b && b.parentElement.querySelector(':scope > .list-bar-toggle'), filtersHidden = !!b && !!b.parentElement.querySelector(':scope > .list-bar-toggle') && !b.parentElement.querySelector(':scope > .list-bar-toggle').getClientRects().length, rowEnd = !!b && filtersHidden && b === [...b.parentElement.children].filter(c => c.getClientRects().length).at(-1) /* the last child drawn: page_header.js puts its actions group (hidden on a phone) last at each draw, and lays the row out by CSS, not DOM order (task #25755) */ && Math.max(...[...b.parentElement.children].filter(c => c.getClientRects().length).map(c => Math.round(c.getBoundingClientRect().right))) === Math.round(r.right);
        return { all: b ? undefined : [...document.querySelectorAll('.inbox-fold-all')].map(x => { const p = []; for (let e = x; e && e !== document.body; e = e.parentElement) p.push((e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0] + (e.hidden ? '[h]' : '')); return p.slice(0, 6).join('<') + ' conn=' + x.isConnected; }), button: b ? { shown: vis(b), label: b.getAttribute('aria-label'), title: b.title, icon: b.querySelector('.material-icons')?.textContent, w: Math.round(r.width), h: Math.round(r.height), rowEnd, filesPhoneRow: (() => { const f = prev && prev.getBoundingClientRect(), bar = b.closest('.list-bar-search-row')?.getBoundingClientRect(); return !!f && !!bar && f.width>=44 && f.height>=44 && r.left>=bar.left-1 && r.right<=bar.right+1 && r.top>=bar.top-1 && r.bottom<=bar.bottom+1 && (r.right<=f.left || r.left>=f.right || r.top>=f.bottom || r.bottom<=f.top); })(), afterFilters: !!prev && prev.matches('.list-bar-toggle'), beside: (() => { const f = prev && prev.matches('.list-bar-toggle') && prev.getBoundingClientRect(); return !!f && Math.abs(f.top - r.top) < 8 && (Math.abs(r.left - f.right) <= 12 || Math.abs(f.left - r.right) <= 12); })(), inRow: !!b.closest('.list-bar-search-row, .nl-phone-chips') && !b.closest('.list-bar-menu, [hidden]'), inChips: !!b.parentElement?.matches('.nl-phone-chips') && b.parentElement.lastElementChild === b } : null, folds }; })()`);
    const cycle = async (at, name, w, h, mobile) => {
        await waitFor(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-fold-all')].find(b => !b.closest('[hidden]') && b.getClientRects().length > 0); return !!b && !b.hidden && b.getClientRects().length > 0; })()`, `${at}: ${name}: the button shows once the list has drawn its folds`, 8000).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify(await read())); });
        await ev(framesJs(2)); // read as painted: the button is placed in the frame after a draw (task #25542), and Files' bar adds its controls after it in the same task, so a read between them saw it short of the row's end (task #25759)
        let s = await read();
        assert.ok(s.folds.length >= 2, `${at}: ${name} has folds: ${JSON.stringify(s)}`);
        assert.ok(s.button && s.button.shown && s.button.inRow && ((s.button.afterFilters && s.button.beside) || (mobile && name === 'files' && s.button.filesPhoneRow) || (mobile && name !== 'goals' && name !== 'activity' && s.button.inChips)), `${at}: ${name} shows the one button on its row, just left of Filters (the Operator's review; a phone's Needs you: at the end of its Group and Tasks chips, its control row with no Filters; Files keeps visible Filters and Collapse as separate, non-overlapping targets inside its wrapping toolbar (#26572)): ${JSON.stringify(s.button)}`);
        if (mobile) assert.ok(s.button.w >= 44 && s.button.h >= 44, `${at}: ${name}'s button is a 44 px target on a phone: ${JSON.stringify(s.button)}`);
        const anyOpen = s.folds.filter(f => f.shown).some(f => f.open === 'true');
        assert.equal(s.button.label, anyOpen ? 'Collapse all' : 'Expand all', `${at}: ${name}: the words say what a press does (any fold open: Collapse all): ${JSON.stringify(s)}`);
        await shot(`${name}-${at}-before`, w, h);
        for (const open of anyOpen ? [false, true] : [true, false]) {
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-fold-all')].find(b => !b.closest('[hidden]') && b.getClientRects().length > 0).click(); true`);
            try { await waitFor(`(() => { const tv = document.getElementById('group-table-view'); return [...tv.querySelectorAll('.ir-list .ir-row .ir-fold[aria-expanded]')].filter(f => !f.closest('.inbox-folder-toolbar')).every(f => f.getAttribute('aria-expanded') === '${open}'); })()`, `${at}: ${name}: every fold ${open ? 'opens' : 'shuts'}`, 8000); } catch (e) { throw new Error(e.message + ' ' + JSON.stringify(await read())); }
            await waitFor(`[...document.querySelectorAll('#group-table-view .inbox-fold-all')].find(b => !b.closest('[hidden]') && b.getClientRects().length > 0)?.getAttribute('aria-label') === '${open ? 'Collapse all' : 'Expand all'}'`, `${at}: ${name}: the button's words follow`, 4000).catch(() => { });
            await ev(framesJs(2)); s = await read();
            assert.ok(s.folds.every(f => f.open === String(open) && f.hidden === !open), `${at}: ${name}: after the press every fold is ${open ? 'open' : 'shut'}, its group ${open ? 'shown' : 'hidden'}: ${JSON.stringify(s.folds)}`);
            assert.ok(s.button, `${at}: ${name}: a button after the press: ${JSON.stringify(s)}`); assert.equal(s.button.label, open ? 'Collapse all' : 'Expand all', `${at}: ${name}: the button now says ${open ? 'Collapse all' : 'Expand all'}: ${JSON.stringify(s)}`);
            assert.equal(s.button.title, s.button.label, `${at}: ${name}: its tooltip is its name`);
            assert.equal(s.button.icon, open ? 'unfold_less' : 'unfold_more', `${at}: ${name}: chevrons together for Collapse all, apart for Expand all`);
            if (!open) await shot(`${name}-${at}-collapsed`, w, h);
        }
    };
    const resized = async (at, name) => { // a resize (a window dragged narrow, a phone turned) fires no click and redraws nothing: only the resize listener has the button placed again, so the page is left idle, a resize is sent, and the buttons' syncs are counted (task #28135)
        await ev(framesJs(3));
        await ev(`(() => { window.__foldSyncs = 0; window.__foldSaved = [...document.querySelectorAll('.inbox-fold-all')].filter(b => typeof b.sync === 'function').map(b => { const f = b.sync; b.sync = (...a) => { window.__foldSyncs++; return f.apply(b, a); }; return [b, f]; }); window.dispatchEvent(new Event('resize')); return true; })()`);
        await ev(framesJs(3));
        const reads = await ev(`(() => { for (const [b, f] of window.__foldSaved) b.sync = f; return window.__foldSyncs; })()`);
        assert.ok(reads > 0, `${at}: ${name}: a window resize has the fold button placed and worded again (${reads} syncs)`);
    };
    const select = v => ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab(${JSON.stringify(v)})).then(() => true)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1'); } catch (_) { }` });
        let seeded = false;
        const runs = SHOTS ? [[1280, 900, false, 'dark'], [1280, 900, false, 'light'], [390, 844, true, 'dark'], [390, 844, true, 'light']] : [[1280, 900, false, 'dark'], [390, 844, true, 'dark']];
        for (const [w, h, mobile, theme] of runs) {
            const at = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            if (!seeded) { seeded = true; await ev(`fetch('/api/board/${TEAM}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Orchestrator', job_title: 'Orchestrator' }) }).then(r => r.status)`); }
            await ev(`(() => { Object.keys(localStorage).filter(k => /^coral-inbox|^coral-goals|^coral-team-artifacts|^coral-artifact/.test(k)).forEach(k => localStorage.removeItem(k)); localStorage.setItem('coral-inbox-group-mode', 'goal'); localStorage.setItem('coral-inbox-needs-show-tasks', 'on'); localStorage.setItem('coral-inbox-activity-group-mode', 'none');
                const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.now() - n * 3600000).toISOString();
                const goalOf = n => n % 3 === 0 ? { goal_id: 104, goal_title: 'Checkout flow refresh' } : n % 3 === 1 ? { goal_id: 108, goal_title: 'Offline draft sync' } : { goal_id: 112, goal_title: 'Release notes' };
                const file = (n, tags, extra = {}) => ({ id: hex(n), name: 'design-' + n + '.md', media_type: 'text/markdown', size: 30, created_at: made(n), source: 'upload', available: true, tags, uri: 'coral://artifacts/' + hex(n), produced_by: 'UI Designer', session_id: 'p-' + n, board_id: '${TEAM}', version: 1, task_id: 200 + n, ...goalOf(n), ...extra });
                const arts = [1, 2, 3, 4, 5, 6].map(n => file(n, ['for review'])).concat([7, 8, 9].map(n => file(n, ['for review', 'changes requested'], { produced_by: 'Frontend Dev', review: { state: 'changes requested', at: made(n) } }))); // sent back: Waiting on an agent (#19904)
                const goals = [104, 108, 112].map((id, i) => ({ id, board_id: '${TEAM}', title: ['Checkout flow refresh', 'Offline draft sync', 'Release notes'][i], outcome: 'Done when it ships', state: 'active', driver: 'Orchestrator', updated_at: made(i + 1), rollup: { done: 1, active: 1, blocked: 0, queued: 1 } }));
                const base = { team: '${TEAM}', actor: 'operator', source: 'local', item_kind: 'question', asker: 'Reviewer' };
                const acts = [0, 1, 2, 3, 4, 5].map(i => ({ ...base, ...goalOf(i), task_id: 300 + i, task_title: 'Task ' + i, id: 50 + i, action: 'approve', title: 'Object ' + i, note: 'Words ' + i, item_id: String(i + 1), at: made(i) }));
                window.fetch = (url, opts = {}) => { const p = new URL(String(url), location.href);
                    if (p.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage ? window.__reviewFixturePage(p, location.href, { '${TEAM}': arts }) : { artifacts: arts, has_more: false });
                    if (p.pathname === '/api/board/${TEAM}/artifacts') return json({ project: '${TEAM}', artifacts: arts, has_more: false });
                    if (p.pathname === '/api/operator-asks') return json([]);
                    if (/^\\/api\\/goals$/.test(p.pathname)) return json({ goals });
                    if (p.pathname === '/api/activity') return json({ actions: acts, check: { intact: true, rows: acts.length } });
                    return original(url, opts); };
                window.switchNavTab('hub-inbox'); return true; })()`);

            // Needs you, grouped by goal (its default), and Waiting on an agent (its sent-back files, by agent or goal)
            await select('needs');
            await waitFor(`document.querySelectorAll('#group-table-view .nl-group-head').length >= 2`, `${at}: Needs you draws its goal groups`, 15000);
            await cycle(at, 'needs', w, h, mobile);
            await ev(`document.querySelector('#group-table-view [data-needs-tab=agent]').click(); true`);
            try { await waitFor(`document.querySelector('#group-table-view [data-needs-tab=agent]')?.getAttribute('aria-selected') === 'true' && [...document.querySelectorAll('#group-table-view .ir-list .ir-row .ir-fold[aria-expanded]')].filter(f => !f.closest('.inbox-folder-toolbar')).length >= 2`, `${at}: Waiting on an agent draws its groups`, 15000); } catch (e) { throw new Error(e.message + ' ' + await ev(`JSON.stringify({ tab: document.querySelector('#group-table-view [data-needs-tab=agent]')?.outerHTML.slice(0, 300), group: document.querySelector('#group-table-view .nl-visible-group button')?.textContent, rows: [...document.querySelectorAll('#group-table-view .ir-row')].slice(0, 8).map(r => r.className + ' ' + r.textContent.slice(0, 60)), empty: document.querySelector('#group-table-view .empty-state')?.textContent })`)); }
            await cycle(at, 'waiting-agent', w, h, mobile);
            await ev(`document.querySelector('#group-table-view [data-needs-tab=you]').click(); true`);

            // Activity: by Day nothing folds, so the button is hidden; by Goal it folds every goal
            await select('activity');
            await waitFor(`document.querySelectorAll('.activity-folder .al-row').length >= 6`, `${at}: Activity rows`, 15000);
            assert.equal((await read()).button, null, `${at}: Activity by Day has no folds, so no button shows`);
            assert.equal(await ev(`document.querySelector('#group-table-view .inbox-folder-toolbar:not([hidden]) .inbox-fold-all')?.hidden`), true, `${at}: Activity's button is there, hidden`);
            await ev(`(async () => { const t0 = Date.now(); while (!document.querySelector('.al-visible-group [role=menu]:not([hidden])')) { document.querySelector('.al-visible-group > button')?.click(); if (Date.now() - t0 > 10000) throw new Error('Group by did not open'); await new Promise(r => setTimeout(r, 50)); } [...document.querySelectorAll('.al-visible-group [role=menuitemcheckbox]')].find(b => b.textContent.trim() === 'Goal').click(); return true; })()`);
            await waitFor(`document.querySelectorAll('.activity-folder .al-group-head').length >= 2`, `${at}: Activity by Goal`, 8000);
            await cycle(at, 'activity', w, h, mobile);
            if (!mobile) await resized(at, 'activity');

            // Goals: each goal folds its tasks; Flat tasks has nothing to fold
            await select('goals');
            await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-head').length >= 1 && document.querySelectorAll('#group-table-view .ir-row').length >= 3`, `${at}: Goals rows`, 15000);
            await cycle(at, 'goals', w, h, mobile);
            assert.equal(await ev(`document.querySelectorAll('#group-table-view .inbox-folder-toolbar .list-bar-menu .inbox-fold-all, #group-table-view .goals-fold-all').length`), 0, `${at}: Goals has the one control: no Collapse all left in Filters (task #23923's moved out)`);

            // Files, grouped by goal
            await select('artifacts');
            await waitFor(`!!document.querySelector('.artifact-table-controls button')`, `${at}: Files and its Group control`, 15000);
            if (!(await ev(`!!document.querySelector('.ia-table > .ir-group')`))) await ev(`[...document.querySelectorAll('.artifact-table-controls button')].find(b => /^Group/.test(b.textContent)).click(); true`);
            await waitFor(`document.querySelectorAll('.ia-table > .ir-group').length >= 2`, `${at}: Files by goal`, 8000);
            await cycle(at, 'files', w, h, mobile);
        }
        console.log('PASS Collapse all / Expand all just left of Filters on Needs you, Waiting on an agent, Activity, Goals and Files at 1280 and 390: every fold shuts and opens, the words and icon follow, hidden when nothing folds');
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
