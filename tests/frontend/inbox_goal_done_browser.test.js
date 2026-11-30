// "Goal #N looks done" (#11825): an active goal whose tasks are all done is ONE row of Needs you, with its Done-when line, counted in the one Inbox number, and three actions: Close goal (the goal's page with
// its Close dialog set to Done), Not yet (hidden until a task is added) and Dismiss (hidden for good, Undo in the notice). Both are kept on the machine (goal_done_hidden), so /api/needs-you agrees. A goal with
// an open task, and one with no tasks, are not rows. Real board and settings routes on the isolated dev server; 1280 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');
const B = 'goal-done-' + Date.now().toString(36);

(async () => {
    const guard = await guardSettings();
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (method, path, body) => ev(`fetch('/api/board/${B}' + ${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }))`);
    const root = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }))`);
    const T = '#group-table-view';
    const doneRows = () => ev(`[...document.querySelectorAll('${T} .nl-row')].filter(tr => tr.dataset.needsKey.includes('goal_done:')).map(tr => ({ text: tr.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...new Set([...tr.querySelectorAll('button')].map(b => b.textContent.trim()))] }))`);
    const openNeeds = async () => {
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`import((window.__coralStatic||'/static/')+'menu_button.js').then(()=>true)`);
        await ev(`localStorage.removeItem('coral.inbox.tab'); localStorage.setItem('coral-inbox-group-mode','none'); window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
    };
    const task = async (gid, finish) => {
        const t = await api('POST', '/tasks', { subscriber_id: 'Operator', title: 'Task', goal_id: gid, assigned_to: 'Boss', created_by: 'Operator', priority: 'medium' }); assert.ok(t.status < 300, JSON.stringify(t));
        const tid = t.json.id || t.json.task.id;
        if (finish) {
            assert.ok((await api('POST', '/tasks/claim', { subscriber_id: 'Boss', task_id: tid })).status < 300);
            assert.ok((await api('POST', `/tasks/${tid}/complete`, { subscriber_id: 'Boss', message: 'done', outcome: 'success' })).status < 300);
        }
        return tid;
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `localStorage.setItem('coral-inbox-group-mode','none');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        assert.ok((await api('POST', '/subscribe', { subscriber_id: 'Boss', job_title: 'Orchestrator' })).status < 300);
        await root('PUT', '/api/settings', { goal_done_hidden: '[]', goal_done_read: '[]', goal_done_quiet_minutes: '' }); // the default quiet period (15 minutes, #12161) first; read and hidden cleared here, not left to whatever ran before (v2.0.35 gate)
        const mk = async (title, doneWhen) => { const g = await api('POST', '/goals', { subscriber_id: 'Operator', title, done_when: doneWhen }); assert.equal(g.status, 201); return g.json.id || g.json.goal.id; };
        const gid = await mk('Ship the pilot', 'it is shipped');
        await task(gid, true);
        const openGoal = await mk('Still going', 'later'); await task(openGoal, true); await task(openGoal, false);
        await mk('No tasks yet', '');

        // #12161 (the Operator): its tasks are all done, but the last one was finished moments ago: the driver has 15 minutes to add the next tasks, so it is not the Operator's item yet: not in the list, and not in
        // /api/needs-you (the count and the phone push). A suite does not wait 15 minutes: the setting goal_done_quiet_minutes says 0, and the goal is there at once.
        await openNeeds();
        await require('./helpers/wait').settle(ev, 600, 300);
        assert.equal((await doneRows()).length, 0, 'inside its quiet period the goal is not an item of Needs you');
        assert.ok(!(await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid}`), 'nor in /api/needs-you');
        await root('PUT', '/api/settings', { goal_done_quiet_minutes: '0' });
        // #21442: with the default (goal_done_driven_items off) a goal the team's active Orchestrator drives is no item in /api/needs-you (the count and the phone push); the rest of this suite is about the item
        // itself, so it switches the setting on, which brings the item back for a driven goal and for one shown before.
        assert.ok(!(await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid}`), 'a goal its Orchestrator drives is not in /api/needs-you by default (#21442)');
        await openNeeds(); // and the Inbox list follows it (#21461): the page reads the computer's decision, it does not repeat the rule
        await require('./helpers/wait').settle(ev, 600, 300);
        assert.equal((await doneRows()).length, 0, 'a goal its Orchestrator drives is no row in the Inbox list by default (#21461)');
        await root('PUT', '/api/settings', { goal_done_driven_items: 'true' });
        await openNeeds();
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the goal item', 20000);
        let rows = await doneRows();
        assert.equal(rows.length, 1, 'one row: not the goal with an open task, nor the one with no tasks: ' + JSON.stringify(rows));
        assert.match(rows[0].text, /Ship the pilot/);
        assert.doesNotMatch(rows[0].text, /unknown/i, 'a goal without an agent does not invent an unknown sender');
        assert.match(rows[0].text, /Done when: it is shipped/);
        assert.deepEqual(rows[0].buttons.filter(b => /^(Close goal|Not yet|Dismiss)$/.test(b)), ['Close goal', 'Not yet', 'Dismiss']);
        // #13586 (the Operator: "buttons are somewhat offcenter. Dismiss is hard to see"): the actions are centred on the row, Close goal, Not yet, Dismiss and the three dots are on one line, and Dismiss is an outlined button with readable words, on both themes
        for (const theme of ['dark', 'light']) {
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await openNeeds();
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, `${theme}: the goal item`, 20000);
        { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/inbox-goal-done-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } } // the row as the approved list draws it (#19824)
            await ev(`[...document.querySelectorAll('${T} .nl-row')].find(r=>r.dataset.needsKey.includes('goal_done:')).querySelector('.ir-more').click();true`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].find(r=>r.dataset.needsKey.includes('goal_done:')).querySelector('.ir-more').getAttribute('aria-expanded')==='true'`,theme+': goal More opens');
            const g = await ev(`(() => { const tr = [...document.querySelectorAll('${T} .nl-row')].find(r => r.dataset.needsKey.includes('goal_done:')), box = tr.querySelector('.inbox-goaldone-actions'), td = box.closest('.nl-body'), R = e => e.getBoundingClientRect(),
                btns = [...box.querySelectorAll(':scope > button, :scope > .inbox-row-more > button')].filter(b => R(b).width > 0), tr_ = R(tr), c = e => { const r = R(e); return (r.top + r.bottom) / 2; },
                px = col => { const cv = document.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); },
                lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); },
                ratio = (a, b) => { const x = lum(px(a)), y = lum(px(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); },
                bgOf = e => { for (let n = e; n; n = n.parentElement) { const v = getComputedStyle(n).backgroundColor; if (px(v).length && !/rgba\(.*, 0\)|transparent/.test(v)) return v; } return getComputedStyle(document.body).backgroundColor; },
                d = [...document.querySelectorAll('[role=menu]:not([hidden]) [role=menuitem]')].find(b => /^Dismiss$/.test(b.textContent.trim())), cs = d && getComputedStyle(d), bg = d && bgOf(d);
                return { n: btns.length, names: btns.map(b => b.textContent.trim() || b.getAttribute('aria-label')), centres: btns.map(b => Math.round(c(b))), rowCentre: Math.round((tr_.top + tr_.bottom) / 2), tdAlign: getComputedStyle(td).verticalAlign,
                    menuDebug: [...tr.querySelectorAll('.ir-more')].map(b=>b.outerHTML), menus: [...document.querySelectorAll('[role=menu]:not([hidden])')].map(m=>m.outerHTML.slice(0,1200)), border: cs && parseFloat(cs.borderTopWidth), text: cs && ratio(cs.color, bg), edge: cs && ratio(cs.borderTopColor, bg), rowH: Math.round(tr_.height), fits: box.scrollWidth <= box.clientWidth + 1 }; })()`);
            assert.ok(g.n >= 2 && g.names.slice(0, 2).join() === 'Close goal,Not yet', `${theme}: the three buttons (an unread row has no three dots on a desktop: its menu is only Mark unread, for a row already read): ` + JSON.stringify(g));
            assert.ok(Math.max(...g.centres) - Math.min(...g.centres) <= 1, `${theme}: the buttons (and the three dots, when the row has them) are on one line (same centre): ` + JSON.stringify(g));
            assert.ok(g.centres[0] > g.rowCentre && g.centres[0] < g.rowCentre + g.rowH / 2, `${theme}: the actions are on the row's bottom line, under its text (#15162): ` + JSON.stringify(g));
            assert.ok(g.text >= 4.5, `${theme}: More Dismiss has words at 4.5:1: ` + JSON.stringify(g));
            assert.ok(g.fits, `${theme}: nothing is cut off in the actions cell: ` + JSON.stringify(g));
            await ev(`[...document.querySelectorAll('${T} .nl-row')].find(r=>r.dataset.needsKey.includes('goal_done:')).querySelector('.ir-more').click();true`);
        }
        if (process.env.CORAL_SCREENSHOT_DIR) { // the row on a phone, for the review page (#19841)
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await openNeeds();
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the goal item at 390', 20000);
            const d = process.env.CORAL_SCREENSHOT_DIR; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/inbox-goal-done-390.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        }
        // the same row in a list that also has a review row (a review row alone wants 15rem: the goal row's four controls decide, whichever kinds are listed with it)
        const stub = `(() => { const original = window.fetch; window.fetch = (url, opts = {}) => { const pageURL=new URL(String(url),location.href),page=pageURL.pathname==='/api/team-artifacts'?window.__reviewFixturePage(pageURL,location.href,{'${B}':[{ id: 'a'.repeat(64), name: 'plan-mixed.md', media_type: 'text/markdown', size: 30, created_at: new Date().toISOString(), source: 'upload', available: true, tags: ['for review'], produced_by: 'Boss', review_question: 'Ship it?' }]}):null;if(page)return Promise.resolve(Response.json(page)); const u = window.__reviewFixtureURL(String(url), location.origin);
            if ((opts.method || 'GET') === 'GET' && u.pathname === '/api/board/${B}/artifacts' && u.searchParams.get('tag') === 'for review') return Promise.resolve(new Response(JSON.stringify({ project: '${B}', has_more: false, artifacts: [{ id: 'a'.repeat(64), name: 'plan-mixed.md', media_type: 'text/markdown', size: 30, created_at: new Date().toISOString(), source: 'upload', available: true, tags: ['for review'], produced_by: 'Boss', review_question: 'Ship it?' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            return original(url, opts); }; })();`;
        const stubId = (await Page.addScriptToEvaluateOnNewDocument({ source: stub })).identifier; // before the page's first read: a late stub sat behind the list already read
        try {
            await openNeeds();
            try { await waitFor(`/plan-mixed/.test(document.querySelector('${T}')?.textContent || '') && [...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'a review row and the goal row in one list', 20000); }
            catch (e) { assert.fail('the mixed list did not appear; rows: ' + JSON.stringify(await ev(`[...document.querySelectorAll('${T} .nl-row')].map(r => r.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80))`))); }
        // the row library (task #22474): the row's main column is display: contents, so "the cell" is the row's own box; its choices are drawn in the main column, under the title
        const mixed = await ev(`(() => { const tr = [...document.querySelectorAll('${T} .nl-row')].find(r => r.dataset.needsKey.includes('goal_done:')), box = tr.querySelector('.inbox-goaldone-actions'), R = e => e.getBoundingClientRect(), bs = [...box.querySelectorAll(':scope > button, :scope > .inbox-row-more > button')].filter(b => R(b).width > 0), cell = R(tr), title = R(tr.querySelector('.ir-title')), c = e => (R(e).top + R(e).bottom) / 2;
            return { n: bs.length, inside: bs.every(b => R(b).left >= cell.left - 1 && R(b).right <= cell.right + 1 && R(b).top >= cell.top - 1 && R(b).bottom <= cell.bottom + 1), underTitle: bs.every(b => R(b).top >= title.bottom - 1 && R(b).left >= title.left - 1), spread: Math.max(...bs.map(c)) - Math.min(...bs.map(c)), cellW: Math.round(cell.width), fits: box.scrollWidth <= box.clientWidth + 1 }; })()`);
        assert.ok(mixed.n >= 2 && mixed.inside && mixed.underTitle && mixed.spread <= 1 && mixed.fits && mixed.cellW > 0, 'with a review row listed too, the goal row keeps its controls inside its row, under its title, on one line: ' + JSON.stringify(mixed));
        } finally { await Page.removeScriptToEvaluateOnNewDocument({ identifier: stubId }); }
        await Emulation.setEmulatedMedia({ features: [] });
        await openNeeds();
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the goal item again', 20000);
        const badge = async () => Number(await ev(`(document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || 0`));
        await waitFor(`Number((document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || 0) >= 1`, 'the item is in the Inbox number', 20000); // the badge is drawn after the list: read at once it was 0 on a slower machine (Windows, v2.0.35 gate)
        const withItem = await badge(); assert.ok(withItem >= 1, 'the item is in the Inbox number: ' + withItem);
        const asked = await root('GET', '/api/needs-you?limit=50');
        assert.ok(asked.json.items.some(i => i.kind === 'goal_done' && i.id === `goal_done:${B}:${gid}`), 'the phone-push read has it too');

        // Not yet: gone here and on the machine, until a task is added
        await root('PUT', '/api/settings', { goal_done_hidden: JSON.stringify(['other|9|9']) }); // another browser hid something since this page read the list (#13841): the page's copy is stale, and pressing Not yet must not erase it
        await ev(`[...document.querySelectorAll('${T} .nl-row')].find(tr => tr.dataset.needsKey.includes('goal_done:')).querySelector('button[aria-label^="Not yet"]').click(); true`);
        await waitFor(`![...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the item gone after Not yet', 8000);
        await waitFor(`Number((document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || 0) === ${withItem - 1}`, 'and out of the Inbox number', 10000);
        assert.equal(await badge(), withItem - 1, 'and out of the Inbox number');
        const saved = (await root('GET', '/api/settings')).json.settings.goal_done_hidden;
        assert.deepEqual(JSON.parse(saved), ['other|9|9', `${B}|${gid}|1`], 'kept on the machine at the total it was pressed at, and another browser\'s entry survives (one entry is edited there, the list is not overwritten, #13841)');
        assert.ok(!(await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid}`), 'the phone push does not keep announcing it');
        await task(gid, true);
        await openNeeds();
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the item is back after a task was added and finished', 20000);

        // #11983: opening the item reads it: it stays listed and stops counting, in the Inbox number, the badge and /api/needs-you; a task done since has a new total, and it is unread again
        await require('./helpers/wait').settle(ev, 600, 300);
        await waitFor(`Number((document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || 0) >= 1`, 'the badge counts the item before it is read', 15000);
        const unreadBadge = await badge();
        await ev(`[...document.querySelectorAll('${T} .nl-row')].find(tr => tr.dataset.needsKey.includes('goal_done:')).querySelector('.nl-title').click(); true`);
        await waitFor(`!!document.querySelector('.goal-view, [data-goal-view], #goal-view') || /goals|goal/i.test(location.hash + location.pathname)`, 'the goal opened', 10000);
        await openNeeds();
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the opened item is still listed', 20000);
        await waitFor(`Number((document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || 0) === ${unreadBadge - 1}`, 'and out of the Inbox number', 10000);
        assert.equal((await doneRows()).length, 1, 'listed once');
        assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-row')].find(tr => tr.dataset.needsKey.includes('goal_done:')).querySelector('.nl-new') === null`), 'the opened row is drawn read (needsUnread, QA #11983)');
        assert.equal(await ev(`(document.querySelector('${T} .nl-summary-new') || {}).textContent`), '· 0 new', 'the heading counts what the badge counts: nothing unread (needsUnread)');
        assert.ok(await ev(`/^1 items/.test(document.querySelector('.nl-summary').textContent)`), 'the All chip counts the one listed row (#16548)');
        const readSaved = JSON.parse((await root('GET', '/api/settings')).json.settings.goal_done_read);
        assert.equal(readSaved.length, 1);
        assert.match(readSaved[0], new RegExp(`^${B}\\|${gid}\\|2\\|\\d{4}-\\d\\d-\\d\\dT`), 'kept on the machine at the total and the last change it was opened at: ' + readSaved[0]);
        assert.ok(!(await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid}`), 'the phone push and /api/needs-you do not count it either');
        await task(gid, true);
        await openNeeds();
        await waitFor(`Number((document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || 0) === ${unreadBadge}`, 'unread again after another task was finished', 20000);
        assert.ok((await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid}`), 'and in /api/needs-you again');

        // Dismiss with Undo, with a pointer RESTING on the table (#14373): the person's own completed Dismiss is not held (a hold is up to 10 s)
        const rowAt = await ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row')].find(tr => tr.dataset.needsKey.includes('goal_done:')); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: Math.round(b.left + 40), y: Math.round(b.top + b.height / 2) }; })()`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: rowAt.x, y: rowAt.y }); await new Promise(r => setTimeout(r, 400)); // sleep-ok: the pointer events reach the page
        const dismissAt = Date.now();
        await ev(`[...document.querySelectorAll('${T} .nl-row')].find(tr=>tr.dataset.needsKey.includes('goal_done:')).querySelector('.ir-more').click();true`);
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].find(tr=>tr.dataset.needsKey.includes('goal_done:')).querySelector('.ir-more').getAttribute('aria-expanded')==='true'`,'goal More opens for Dismiss');
        await ev(`[...document.getElementById([...document.querySelectorAll('${T} .nl-row')].find(tr=>tr.dataset.needsKey.includes('goal_done:')).querySelector('.ir-more').getAttribute('aria-controls')).querySelectorAll('[role=menuitem]')].forEach(b=>{if(b.textContent.trim()==='Dismiss')b.click()});true`);
        await waitFor(`![...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the item gone after Dismiss', 8000);
        assert.ok(Date.now() - dismissAt < 4000, `the dismissed goal left at once under a resting pointer (took ${Date.now() - dismissAt} ms)`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 });
        assert.ok(JSON.parse((await root('GET', '/api/settings')).json.settings.goal_done_hidden).includes(`${B}|${gid}|*`), 'Dismiss is kept');
        await waitFor(`!![...document.querySelectorAll('.toast button, [role=status] button, #toast-container button')].find(b => /^Undo$/.test(b.textContent.trim()))`, 'the Undo in the notice', 5000);
        await ev(`[...document.querySelectorAll('.toast button, [role=status] button, #toast-container button')].find(b => /^Undo$/.test(b.textContent.trim())).click(); true`);
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'Undo brings it back', 8000);

        // Close goal: the goal's page with the Close dialog set to Done; closing it takes the item away
        await ev(`[...document.querySelectorAll('${T} .nl-row')].find(tr => tr.dataset.needsKey.includes('goal_done:')).querySelector('button[aria-label^="Close goal"]').click(); true`);
        await waitFor(`!!document.querySelector('dialog.goals-close-dialog[open]')`, 'the Close dialog', 10000);
        assert.equal(await ev(`document.querySelector('dialog.goals-close-dialog input[name=goal-close-state]:checked')?.value`), 'done', 'set to Done');
        await ev(`[...document.querySelectorAll('dialog.goals-close-dialog button')].find(b => /^(Close goal|Close|Confirm)/.test(b.textContent.trim()) && b.type !== 'button' || /Close goal/.test(b.textContent)).click(); true`);
        await waitFor(`!document.querySelector('dialog.goals-close-dialog[open]')`, 'the dialog closes', 10000);
        await openNeeds();
        await waitFor(`!!document.querySelector('${T} .nl-row, ${T}')`, 'Needs you', 10000);
        await require('./helpers/wait').settle(ev, 600, 300); // the goals were read again when the list opened
        assert.equal((await doneRows()).length, 0, 'gone when the goal closes');
        assert.ok(!(await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid}`), 'and from the phone-push read');
        // Phone selection uses the approved Select mode and checkbox; existing goal actions retain their owners.
        {
            const gid2 = await mk('Customers sign up without help', 'Ten customers sign up with no support message'); await task(gid2, true);
            await root('PUT', '/api/settings', { goal_done_hidden: '[]', goal_done_read: '[]', goal_done_quiet_minutes: '0' });
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
            await Emulation.setTouchEmulationEnabled({ enabled: true });
            await openNeeds();
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(tr => tr.querySelector('.nl-title') && tr.dataset.needsKey.includes('goal_done:'))`, 'the goal item on a phone', 20000);
            const shown = await ev(`(() => {
                const tr = [...document.querySelectorAll('${T} .nl-row')].find(r => r.dataset.needsKey.includes('goal_done:')); if (!tr) return { error: 'no row' };
                const title = [...tr.querySelectorAll('*')].find(e => [...e.children].every(c => c.classList.contains('inbox-kind-icon')) && (/looks done: Customers sign up without help/.test(e.textContent) || (e.matches('.nl-title, .ir-name') && e.textContent.trim() === 'Customers sign up without help'))); /* the title's own element: its only element child may be the kind icon in front of it (#13144); on the row library the name is .ir-name inside .nl-title (task #22474) */ if (!title) return { error: 'no title element' };
                title.scrollIntoView({ block: 'center' }); const b = title.getBoundingClientRect(), hit = document.elementFromPoint(b.left + Math.min(20, b.width / 2), b.top + b.height / 2);
                return { w: Math.round(b.width), h: Math.round(b.height), inView: b.left >= 0 && b.right <= innerWidth, onTop: !!hit && (hit === title || title.contains(hit)) }; // the title itself (or a part of it) is what a finger or an eye meets there: not the row it is clipped inside
            })()`);
            assert.ok(shown.w > 40 && shown.h >= 10 && shown.inView && shown.onTop, 'the title is drawn on a phone, not clipped away: ' + JSON.stringify(shown));
            const touch = (type, p) => client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: p.x, y: p.y, id: 1 }] });
            const point = () => ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row')].find(r => r.dataset.needsKey.includes('goal_done:')); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: b.left + b.width * 0.35, y: b.top + b.height * 0.5 }; })()`);
            const press = async () => { await ev(`document.querySelector('.nl-phone-select').click(); document.querySelector('.nl-row[data-needs-key*="goal_done:"] .nl-check').click(); true`); };
            await press();
            const bar = await ev(`(() => { const b = document.querySelector('.nl-summary'); return b ? { count: (b.querySelector('.nl-summary strong') || b).textContent.replace(/\\s+/g, ' ').trim(), actions: [...b.querySelectorAll('button')].map(x => ({ label: (x.getAttribute('aria-label') || x.textContent).trim(), off: x.disabled })) } : null; })()`);
            assert.ok(bar && /1 selected/.test(bar.count), 'Select mode and its checkbox select the goal row: ' + JSON.stringify(bar));
            const act = label => (bar.actions || []).find(a => a.label === label);
            assert.ok(act('Dismiss') && !act('Dismiss').off, 'Dismiss is on the bar: ' + JSON.stringify(bar.actions));
            assert.ok(!act('Changes') && !act('Approve') && !act('Save for later'), 'a selected goal is not offered the file actions (Changes, Approve, Save for later) (#12401): ' + JSON.stringify(bar.actions.map(a => a.label)));
            assert.ok(act('Mark done') && !act('Mark done').off, 'Close goal is in the bar menu of a selected goal that looks done, reachable on a phone (#12328): ' + JSON.stringify(bar.actions));
            assert.ok(act('Not yet') && !act('Not yet').off, 'Not yet remains reachable for a selected goal');
            await ev(`[...document.querySelectorAll('.nl-summary button')].find(b=>b.textContent==='Mark as read').click(); true`);
            await waitFor(`JSON.parse((window.state || {}).settings?.goal_done_read || '[]').length === 1 || true`, 'settled', 3000).catch(() => {});
            await require('./helpers/wait').settle(ev, 600, 300);
            const savedRead = JSON.parse((await root('GET', '/api/settings')).json.settings.goal_done_read);
            assert.equal(savedRead.length, 1, 'Mark read from the bar kept the goal as read: ' + JSON.stringify(savedRead));
            assert.ok(!(await root('GET', '/api/needs-you?limit=50')).json.items.some(i => i.id === `goal_done:${B}:${gid2}`), 'and /api/needs-you no longer counts it');
            // #12328, pressed and not only listed: Close goal opens the Close dialog set to Done; Not yet hides several goals at once, with Undo in the notice
            const menuItem = async label => { await ev(`[...document.querySelectorAll('.nl-summary button')].find(b=>b.textContent===${JSON.stringify(label)}).click(); true`); await require('./helpers/wait').settle(ev,600,300); };
            const gid3 = await mk('Billing page loads fast', 'The billing page loads in under a second'); await task(gid3, true);
            await openNeeds();
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length >= 2`, 'two goals that look done on a phone', 20000);
            const rowAt = i => ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:'))[${i}]; r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: b.left + b.width * 0.35, y: b.top + b.height * 0.5 }; })()`);
            const holdRow = async i => { await ev(`if(!document.querySelector('.needs-ledger').classList.contains('nl-selection-active'))document.querySelector('.nl-phone-select').click(); [...document.querySelectorAll('.nl-row[data-needs-key*="goal_done:"]')][${i}].querySelector('.nl-check').click(); true`); };
            await holdRow(0);
            await menuItem('Mark done');
            assert.ok(await ev(`!![...document.querySelectorAll('dialog[open], .modal')].find(d => d.getClientRects().length && /Close goal/i.test(d.textContent) && /Done/.test(d.textContent))`), 'Close goal from the bar opens the Close dialog, set to Done');
            await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await require('./helpers/wait').settle(ev, 400, 200);
            await openNeeds();
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length >= 2`, 'the two goals again', 20000);
            await holdRow(0);
            await holdRow(1); // sleep-ok: a tap adds a row to the selection
            assert.equal(await ev(`(document.querySelector('.nl-summary') || {}).textContent.replace(/\\s+/g, ' ').match(/2 selected/) ? 2 : 0`), 2, 'two goals selected');
            assert.equal(await ev(`[...document.querySelectorAll('.nl-summary button')].some(b => (b.getAttribute('aria-label') || b.textContent).trim() === 'Mark done')`), true, 'Close goal is in the bar');
            await menuItem('Not yet');
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length === 0`, 'both goals hidden until a task is added', 10000);
            assert.equal(JSON.parse((await root('GET', '/api/settings')).json.settings.goal_done_hidden || '[]').length >= 2, true, 'both are hidden on the machine');
            await waitFor(`!![...document.querySelectorAll('.toast button, [role=status] button, #toast-container button')].find(b => /^Undo$/.test(b.textContent.trim()))`, 'the Undo in the notice', 5000);
            await ev(`[...document.querySelectorAll('.toast button, [role=status] button, #toast-container button')].find(b => /^Undo$/.test(b.textContent.trim())).click(); true`); await require('./helpers/wait').settle(ev, 800, 300);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length >= 2`, 'Undo brings both back', 10000);
            // the same for the bar's Dismiss: two goals ignored, Undo, both back (each undo rewrites the one hidden list; run at once, one stayed hidden)
            await openNeeds();
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length >= 2`, 'the two goals for Dismiss', 20000);
            await holdRow(0);
            await holdRow(1); // sleep-ok: a tap adds a row to the selection
            await ev(`[...document.querySelectorAll('.nl-summary button')].find(b=>b.textContent==='Dismiss')?.click(); true`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length === 0`, 'both goals ignored', 10000);
            await waitFor(`!![...document.querySelectorAll('.toast button, [role=status] button, #toast-container button')].find(b => /^Undo$/.test(b.textContent.trim()))`, 'the Undo in the notice', 5000);
            await ev(`[...document.querySelectorAll('.toast button, [role=status] button, #toast-container button')].find(b => /^Undo$/.test(b.textContent.trim())).click(); true`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(r => r.dataset.needsKey.includes('goal_done:')).length >= 2`, 'Undo of Dismiss brings both goals back', 10000);
            await Emulation.setTouchEmulationEnabled({ enabled: false });
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        }
        console.log('\nPASS a goal that looks done is one Needs you item: Done-when line, one Inbox number, Close goal, Not yet and Dismiss with Undo, kept on the machine');
    } finally { await guard.restore().catch(() => {}); await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
