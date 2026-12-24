// The story under a task on the shared Needs you ledger (#14444, goal #233; task #23124): with Group by Goal and Show tasks On, a task's row has a Story control (a hover action, the row's ... menu on a phone);
// pressed, a row under the task reads the task's thread from GET /api/thread: the newest ten oldest first, 'Show earlier' pages back, a failed read says so. Shut by default; the items to act on stay where they are.
// The retired Group by task heading's Story (inbox_task_story) on the one shared row list. 1280 and 390 px. /api/team-artifacts and /api/operator-asks are stubbed in the page.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'task-story-' + Date.now().toString(36);
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await seedNeedsDefaults(Page); await Page.addScriptToEvaluateOnNewDocument({ source: "if (!sessionStorage.getItem('keep-group-keys')) { localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-task-open'); }" }); // a page load starts clean, except the two loads below that keep what they were given
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            const snap = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/task-story-${name}-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Dev', job_title: 'Developer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch.bind(window), json = b => Promise.resolve(Response.json(b)), hex = n => n.toString(16).padStart(64, '0');
                const file = (n, name, goal, task) => ({ id: hex(n), name, uri: 'coral://artifacts/' + hex(n), produced_by: 'Developer', session_id: 'p' + n, created_at: new Date(Date.now() - n * 60000).toISOString(), media_type: 'text/markdown', available: true, tags: ['for review'], goal_id: goal || null, goal_title: goal ? 'Threaded Needs you' : '', task_id: task || null, task_title: task === 11 ? 'Build the story' : task === 12 ? 'Write the docs' : '', series_id: 's' + n, version: 1 });
                window.__rows = [file(1, 'Story one.md', 1, 11), file(2, 'Story two.md', 1, 11), file(3, 'Docs draft.md', 1, 12), file(4, 'Goal level.md', 1, 0), file(5, 'Loose file.md', 0, 0)];
                window.__asks = [{ board: '${team}', kind: 'ask', id: 71, asker: 'Developer', text: 'Which docs format do you want?', cut: false, at: new Date(Date.now() - 30000).toISOString(), buttons: [], goal_id: 1, goal_title: 'Threaded Needs you', task_id: 12, task_title: 'Write the docs' },
                    { board: '${team}', kind: 'ask', id: 72, asker: 'Developer', text: 'Unrelated question with no goal', cut: false, at: new Date(Date.now() - 20000).toISOString(), buttons: [] }];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { '${team}': window.__rows })); if (u.pathname === '/api/operator-asks') return json(window.__asks); return original(url, opts); }; return true; })()`);
            // an agent waiting on a prompt, working on Task #11 (a live row: its goal and task come with it)
            await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(({ state }) => { window.__m.add('Waiting dev', 'W', 1, { sleeping: false, board_project: '${team}', session_id: 'waiting-dev' }); window.__m.add('Input dev', 'I', 1, { sleeping: false, board_project: '${team}', session_id: 'input-dev' }); window.__m.add('Stray dev', 'S', 1, { sleeping: false, board_project: '${team}', session_id: 'stray-dev' });
                const waiting = { waiting_for_input: true, waiting_since: new Date().toISOString() };
                state.liveSessions = state.liveSessions.map(s => s.session_id === 'waiting-dev' ? { ...s, ...waiting, waiting_kind: 'permission', waiting_summary: 'Allow npm test in the repo?', goal: { id: 1, title: 'Threaded Needs you', board: '${team}' }, task: { id: 11, title: 'Build the story' } }
                    : s.session_id === 'input-dev' ? { ...s, ...waiting, waiting_kind: 'other', waiting_summary: 'Which branch name should I use?', goal: { id: 1, title: 'Threaded Needs you', board: '${team}' }, task: { id: 12, title: 'Write the docs' } }
                    : s.session_id === 'stray-dev' ? { ...s, ...waiting, waiting_kind: 'permission', waiting_summary: 'Allow a stray command?' } : s); return true; })`);
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 10`, `${at}the ten items`, 20000);
            const T = '#group-table-view', task = n => `[...document.querySelectorAll('${T} .nl-task')].find(t => /#${n}(?!\\d)/.test(t.textContent))`;
            await waitFor(`document.querySelectorAll('${T} .nl-task').length === 2`, `${at}the two task rows (Show tasks On)`, 15000);
            check(await ev(`document.querySelectorAll('.thread-story').length`) === 0, `${at}no story is drawn until Story is pressed`);
            await ev(`(() => { const prev = window.fetch.bind(window), at = n => new Date(Date.now() - n * 60000).toISOString(); window.__threadCalls = []; window.__threadFail = false;
                const E = [ { kind: 'decision', id: 'd0', action: 'file_reply', actor: 'operator', item_kind: 'file', title: 'Docs draft.md', asker: 'Agent\\u202eX', note: '', at: at(130) }, { kind: 'task_event', id: 'e1', event: 'created', at: at(120) }, { kind: 'ask', id: 'a1', asker: 'Developer\\u200b', line: 'Which docs format do you want?\\u202eevil', state: 'open', at: at(100) },
                    { kind: 'file', id: 'f1', name: 'Docs\\u200bdraft.md', by: 'Dev\\u202eFile', state: 'in review', at: at(90) }, { kind: 'reply', id: 'r1', from: 'Dev\\u200bReply', text: 'I wrote a first draft\\u202e, tell me what is missing\\u200b', at: at(80) },
                    { kind: 'decision', id: 'd1', action: 'changes', actor: 'operator', item_kind: 'file', title: 'Docs draft.md', note: 'Add a section for the phone', at: at(70) },
                    { kind: 'reply', id: 'r2', from: 'Developer', text: 'Added the phone section', at: at(60) }, { kind: 'file', id: 'f2', name: 'Docs draft v2.md', by: 'Developer', state: 'in review', at: at(50) },
                    { kind: 'decision', id: 'd2', action: 'approve', actor: 'operator', item_kind: 'file', title: 'Docs draft v2.md', note: '', at: at(40) }, { kind: 'reply', id: 'r3', from: 'Developer', text: 'Merged', at: at(30) },
                    { kind: 'decision', id: 'd3', action: 'answer', actor: 'operator', item_kind: 'question', title: 'Which docs format do you want?', asker: 'Developer', note: '@Developer Markdown', at: at(20) },
                    { kind: 'reply', id: 'r4', from: 'Developer', text: 'Thanks, shipping it', at: at(10) }, { kind: 'task_event', id: 'e2', event: 'done', at: at(5) } ];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname !== '/api/thread') return prev(url, opts);
                    window.__threadCalls.push(u.search);
                    if (window.__threadFail) return Promise.resolve(new Response('{}', { status: 500 }));
                    const after = u.searchParams.get('after'), desc = [...E].reverse();
                    return Promise.resolve(Response.json(after ? { entries: desc.slice(10), more: false, cursor: '' } : { entries: desc.slice(0, 10), more: true, cursor: 'c1' })); };
                return true; })()`);
            // Story is the task row's own control: a button at a mouse, a ⋯ menu item on a phone
            const press = async n => {
                if (!mobile) { await waitFor(`!![...${task(n)}.querySelectorAll('.ir-hover button')].find(b => b.textContent.trim() === 'Story')`, `${at}a Story control on task #${n}'s row`, 4000); await ev(`(() => { const b = [...${task(n)}.querySelectorAll('.ir-hover button')].find(b => b.textContent.trim() === 'Story'); b.click(); return true; })()`); return; }
                await ev(`${task(n)}.querySelector('.ir-more').click(); true`);
                await waitFor(`!![...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Story')`, `${at}Story in the task's ⋯ menu`, 4000);
                await ev(`[...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Story').click(); true`);
            };
            if (!mobile) check(await ev(`(() => { const b = [...${task(12)}.querySelectorAll('.ir-hover button')].find(b => b.textContent.trim() === 'Story'); return !!b && b.hasAttribute('aria-pressed') === false; })()`), `${at}the task row has a Story control, not pressed`);
            await ev(`${task(12)}.scrollIntoView({ block: 'center' }); true`);
            if (!mobile) { const p = await ev(`(() => { const r = ${task(12)}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await waitFor(`getComputedStyle(${task(12)}.querySelector('.ir-hover')).visibility !== 'hidden'`, `${at}the task row's actions show at a mouse`, 3000).catch(() => {}); }
            await snap('rest');
            await press(12);
            await waitFor(`!!document.querySelector('.thread-story .thread-list li')`, `${at}the story is read and drawn`, 10000);
            await waitFor(`document.querySelectorAll('.thread-list li').length === 3`, `${at}a long story opens on its last three entries`, 8000);
            check(await ev(`!document.querySelector('.thread-earlier').hidden`), `${at}'Show earlier' is there above the last three`);
            await ev(`${task(12)}.scrollIntoView({ block: 'start' }); true`);
            if (!mobile) { const p = await ev(`(() => { const r = ${task(12)}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); } // the pointer on the row: its Story control shows
            await snap('collapsed');
            await ev(`document.querySelector('.thread-earlier').click(); true`);
            await waitFor(`document.querySelectorAll('.thread-list li').length === 10`, `${at}Show earlier first opens up the ten read`, 8000);
            check((await ev(`window.__threadCalls`)).length === 1, `${at}opening up the ten read asks for nothing more: ` + JSON.stringify(await ev(`window.__threadCalls`)));
            const story = await ev(`(() => { const t = ${task(12)}, s = t.nextElementSibling, items = [...document.querySelectorAll('.thread-list li')].map(li => li.textContent.replace(/\\s+/g, ' ').trim()); const after = []; for (let r = s && s.nextElementSibling; r && r.classList.contains('nl-row'); r = r.nextElementSibling) after.push(r.textContent.replace(/\\s+/g, ' ')); return { under: !!s && s.classList.contains('nl-story') && !!s.querySelector('.thread-story'), items, after, scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth, chips: [...document.querySelectorAll('.thread-list .chip, .thread-list [class*=chip]')].map(c => c.textContent.trim()), earlier: !!document.querySelector('.thread-earlier') && !document.querySelector('.thread-earlier').hidden }; })()`);
            check(story.under, `${at}the story is a row right under its task: ` + JSON.stringify({ under: story.under }));
            check(story.after.some(r => /Which docs format/.test(r)) && story.after.some(r => /Docs draft/.test(r)), `${at}the items to act on are still there, under the story: ` + JSON.stringify(story.after));
            check(/Task done/.test(story.items[9]) && /Thanks, shipping it/.test(story.items[8]), `${at}oldest first: the story ends on 'Task done': ` + JSON.stringify(story.items.slice(-3)));
            check(story.items.some(t => /Developer/.test(t) && /Merged/.test(t)), `${at}replies carry who said them`);
            check(story.chips.includes('Asked for changes') && story.chips.includes('Approved') && story.chips.includes('Answered'), `${at}your decisions are chips in the Activity's words: ` + JSON.stringify(story.chips));
            check(story.items.some(t => /Answered/.test(t) && /Your answer: Markdown/.test(t) && !/@Developer/.test(t)), `${at}an answer is shown clean, without the @mention`);
            check(story.earlier, `${at}'Show earlier' is there`);
            const align = await ev(`(() => { const t = ${task(12)}, title = t.querySelector('.ir-mode-namecell') || t.querySelector('.ir-name'), s = t.nextElementSibling, left = n => Math.round(n.getBoundingClientRect().left); return { title: left(title), text: left(s.querySelector('.thread-head')), earlier: left(s.querySelector('.thread-earlier')) }; })()`);
            check(Math.abs(align.title - align.text) <= 1 && Math.abs(align.title - align.earlier) <= 1, `${at}the story's text and 'Show earlier' start on the task number (from the row's own indent): ` + JSON.stringify(align));
            check(story.scroll <= 0, `${at}no sideways scroll with the story on`);
            check(/Docs<U\+200B>draft\.md/.test(story.items.join(' ')) && /first draft<U\+202E>, tell me what is missing<U\+200B>/.test(story.items.join(' ')) && /Dev<U\+202E>File/.test(story.items.join(' ')) && /Dev<U\+200B>Reply/.test(story.items.join(' ')) && !/[\u202e\u200b]/.test(story.items.join(' ')), `${at}hidden characters are written out, not drawn`);
            check((await ev(`window.__threadCalls`)).some(s => /task=12/.test(s) && /order=desc/.test(s) && /limit=10/.test(s) && !/after=/.test(s)), `${at}one read for the newest ten: ` + JSON.stringify(await ev(`window.__threadCalls`)));
            check(await ev(`document.querySelectorAll('.thread-story').length`) === 1, `${at}only the pressed task shows a story`);
            await ev(`${task(12)}.scrollIntoView({ block: 'start' }); true`);
            await snap('open');
            await ev(`document.querySelector('.thread-earlier').click(); true`);
            await waitFor(`document.querySelectorAll('.thread-list li').length === 13`, `${at}Show earlier then reads the page before`, 8000);
            check((await ev(`window.__threadCalls`)).some(s => /after=c1/.test(s)), `${at}it asked after the cursor the read gave`);
            check(await ev(`(() => { const t = document.querySelector('.thread-story').textContent; return /Agent<U\\+202E>X replied on/.test(t) && /Developer<U\\+200B>/.test(t) && !/[\u202e\u200b]/.test(t); })()`), `${at}every name in the story is written out: a decision chip's asker, an ask's asker, a file's and a reply's author`);
            // pressed again, the story shuts and the items stay
            await press(12);
            await waitFor(`!document.querySelector('.thread-story') || document.querySelector('.nl-story').hidden || !document.querySelector('.nl-story').offsetParent`, `${at}Story shuts the story`, 6000);
            check(await ev(`[...document.querySelectorAll('${T} .nl-row')].some(r => /Docs draft/.test(r.textContent))`), `${at}and leaves the items as they were`);
            // a read that fails says so
            await ev(`window.__threadFail = true; true`);
            await press(11);
            await waitFor(`/could not be read/.test((document.querySelector('.thread-status') || {}).textContent || '')`, `${at}a failed read says so`, 8000);
            await ev(`window.__threadFail = false; true`);
            check(await ev(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `${at}no sideways scroll`);
            const press2 = async () => { await ev(`(() => { const t = [...document.querySelectorAll('#team-panel-needs .nl-task')].find(t => /#12(?!\\d)/.test(t.textContent)); ${mobile ? "t.querySelector('.ir-more').click()" : "[...t.querySelectorAll('.ir-hover button')].find(b => b.textContent.trim() === 'Story').click()"}; return true; })()`); if (mobile) { await waitFor(`!![...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Story')`, `${at}Story in the team task's menu`, 4000); await ev(`[...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Story').click(); true`); } await waitFor(`!!document.querySelector('#team-panel-needs .thread-story .thread-list li')`, `${at}the team page's story is drawn`, 10000); };
            // the team page's Needs you is the same list: the same Story control on its task rows
            await ev(`window.openTeamPage(${JSON.stringify(team)}, { tab: 'needs' }); true`);
            await waitFor(`document.querySelectorAll('#team-panel-needs .nl-task').length === 2`, `${at}the team page draws the two task rows`, 15000);
            if (!mobile) await waitFor(`!![...document.querySelectorAll('#team-panel-needs .nl-task')].find(t => /#12(?!\\d)/.test(t.textContent))?.querySelector('.ir-hover button')`, `${at}the team page's task row has its hover actions`, 4000);
            check(await ev(`(() => { const t = [...document.querySelectorAll('#team-panel-needs .nl-task')].find(t => /#12(?!\\d)/.test(t.textContent)); return ${mobile ? "!!t.querySelector('.ir-more')" : "[...t.querySelectorAll('.ir-hover button')].some(b => b.textContent.trim() === 'Story')"}; })()`), `${at}the team page's task row has the Story control too`);
            await press2(); await ev(`[...document.querySelectorAll('#team-panel-needs .nl-task')].find(t => /#12(?!\\d)/.test(t.textContent)).scrollIntoView({ block: 'start' }); true`); await snap('team-open');
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS the story under a task on the shared Needs you ledger: a Story control on the task row, the newest ten oldest first, Show earlier, a failed read says so, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
