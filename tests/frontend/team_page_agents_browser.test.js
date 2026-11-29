// The team page's Agents tab (#7453, stage 2; UI/UX's doc 7aa984fe item 4, #7416's design as a tab): a group of status chips named "Show agents that are" with counts, a table of everyone on the board (Agent, Status,
// Doing, Provider, Chat) with a button "Open chat with <name>" on every live row; the Remind dialog opens from the agent's own page (Message prefilled, Repeat, Remind focused; UI/UX and the Orchestrator, board 09:16Z: it posts the @mention message now and, with a repeat, also sets the repeating reminder), a row opens the agent's own page (back link Agents, h2 with the name, Remind and Open chat in the bar);
// the health icon opens the team's Health check settings (#13569), while the Agents tab remains the roster. Written failing-first by QA (#7499): by role and accessible name (helpers/team_page.js). Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, agentsUp, openTeam, goTab, scenarios, liveWaiting } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const VIEWS = [['1280x800', 1280, 800, false], ['390x844', 390, 844, true]];
const TEAM = `qa-agents-${Date.now() % 100000}`;
// an agent is a row of the shared library (task #22432, mock v4): found by its name, its controls are in the hover bar (a phone's are behind More actions)
const ROW = n => `[...window.__tp.page().querySelectorAll('.ir-row')].find(r => r.querySelector('.ir-name') && r.querySelector('.ir-name').textContent === ${JSON.stringify(n)})`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of VIEWS) {
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); await agentsUp(ev); await liveWaiting(ev); // agentsUp's status says the second agent needs input: its live row agrees (#14437)
            if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
            await openTeam(ev, waitFor, TEAM).catch(() => {});
            await S.run(`${label}: the Agents tab's name carries the count (2) and the tab opens a table with Agent, Status, Doing, Open tasks, Provider (no Chat column: the row opens the chat, #15857)`, async () => {
                await goTab(ev, settle, 'Agents');
                const full = await ev(`(() => { const t = window.__tp.tabs().find(x => window.__tp.tabLabel(x) === 'Agents'); return t ? window.__na.name(t) : ''; })()`);
                assert.ok(/Agents\s*[2-3]/.test(full), `the tab says Agents with its count (got ${JSON.stringify(full)})`);
                const hd = mobile ? [] : await ev(`window.__tp.headers()`); assert.ok(mobile || hd, 'the Agents tab has a table at 1280 (a phone has two-band rows, no header)');
                if (!mobile) assert.deepEqual(hd.map(x => x.replace(/[↕↑↓]/g, '').trim()).slice(0, 5), ['Agent', 'Doing', 'Tasks', 'Model', 'Status'], 'the columns of mock v4: Agent, Doing, Tasks, Model, then Status and On task on the shared rail: ' + JSON.stringify(hd));
                const rows = await ev(`[...window.__tp.page().querySelectorAll('.ir-row')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`); assert.ok(rows.some(r => /Orchestrator/.test(r)) && rows.some(r => /Backend Dev/.test(r)), `both agents are rows (${JSON.stringify(rows.map(r => r.slice(0, 30)))})`);
            });
            await S.run(`${label}: no folder line and no Refresh button (the tab refreshes itself); the Orchestrator is the first row; Knowledge has no "0" badge`, async () => {
                const page = await ev(`window.__na.text(window.__tp.page())`);
                assert.equal(/ in \//.test(page) || /\b\d+ agents? (in|on) /.test(page), false, 'no "2 agents in /folder" line');
                assert.equal(await ev(`!!window.__tp.find('button', /^Refresh$/i)`), false, 'no Refresh button');
                const rows = await ev(`[...window.__tp.page().querySelectorAll('.ir-row')].map(r => r.textContent)`); assert.ok(await ev(`/^Orchestrator(, |$)/.test(window.__tp.page().querySelector('.ir-row .ir-name').textContent)`), `the Orchestrator is first (${JSON.stringify(rows.map(r => r.slice(0, 20)))})`);
                await goTab(ev, settle, 'Knowledge'); await settle(500);
                assert.equal(await ev(`(() => { const t = window.__tp.allTabs().find(x => window.__tp.tabLabel(x) === 'Knowledge'); return t ? window.__na.name(t) : null; })()`), 'Knowledge', 'the tab carries no 0');
                await goTab(ev, settle, 'Agents'); await settle(300);
            });
            await S.run(`${label}: a group named "Show agents that are" holds the status chips with counts, All pressed`, async () => {
                const c = await ev(`window.__tp.chips(/^Show agents that are$/i)`); assert.ok(c, 'a group named Show agents that are');
                assert.match(c[0].name, /^All\s*\d+$/, 'All with its count'); assert.equal(c[0].pressed, 'true', 'All is pressed');
                assert.ok(c.length >= 3, `at least All and two statuses (${JSON.stringify(c.map(x => x.name))})`); assert.ok(c.every(x => /\d+$/.test(x.name)), 'every chip has its count');
            });
            await S.run(`${label}: each row has Open chat, Remind and Details in its hover bar (mock v4); a phone has them behind More actions`, async () => {
                for (const n of ['Orchestrator', 'Backend Dev']) {
                    const b = await ev(`(() => { const r = ${ROW(n)}; if (!r) return null; const labels = [...r.querySelectorAll('.ir-actions button')].map(x => x.getAttribute('aria-label')); return { labels, more: !!r.querySelector('.ir-more') }; })()`);
                    assert.ok(b, `a row for ${n}`);
                    if (mobile) assert.ok(b.more, `${n}: a phone's actions are behind More actions: ` + JSON.stringify(b));
                    else for (const w of ['Open chat', 'Remind', 'Details']) assert.ok(b.labels.some(l => l.startsWith(w + ':')) || b.more, `${n} has ${w} in the bar or its menu: ` + JSON.stringify(b));
                }
            });
            { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/team-agents-details-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } } // opt-in picture of the rows
            await S.run(`${label}: a click on the row selects that agent's live session: its name, type, session id and server (the session's own, so a Hub computer's agent carries its computer)`, async () => {
                await ev(`(() => { window.__chat = []; window.switchNavTab = () => {}; window.selectLiveSession = (...a) => { window.__chat.push(a.slice(0, 4)); window.__chatOpts = a[4]; }; return true; })()`);
                const click = () => ev(`(() => { const e = [...window.__tp.page().querySelectorAll('.ir-row .ir-name')].find(x => x.textContent === 'Backend Dev'); if (e) e.click(); return true; })()`);
                await click();
                const want = await ev(`(() => { const s = window.__LIVE[1]; return [s.name, s.agent_type, s.session_id, s.server]; })()`);
                assert.equal(want[0], 'Backend Dev'); assert.deepEqual(await ev(`window.__chat`), [want], 'a local agent: its own session'); assert.deepEqual(await ev(`window.__chatOpts`), { focusChat: true }, 'and asks for the keyboard to land in the chat (Open chat\'s fifth argument, #9783: it left focus on the page)');
            });
            // Remind is on the agent's own page: these helpers open it and come back to the table.
            const openPage = async n => {
                await ev(`(() => { const r = ${ROW(n)}; const b = r && [...r.querySelectorAll('.ir-actions button')].find(x => /^Details:/.test(x.getAttribute('aria-label'))); if (b) b.click(); else if (r) r.querySelector('.ir-more').click(); return true; })()`); await settle(300);
                await ev(`(() => { const m = [...document.querySelectorAll('[role=menuitem]')].find(x => /^Details/.test(x.textContent)); if (m) m.click(); return true; })()`); await settle(400);
            };
            const backToTable = async () => { await ev(`(() => { const b = window.__tp.find('button, a', /^(\u2190\s*)?Agents$/); if (b) b.click(); return true; })()`); await settle(300); };
            const clickRemind = n => ev(`(() => { const e = [...window.__tp.page().querySelectorAll('button')].find(x => window.__na.name(x) === ${JSON.stringify('Remind ' + n)}); if (e) e.click(); return true; })()`);
            const dlg = n => `(() => { const d = [...document.querySelectorAll('[role=dialog]')].filter(window.__na.vis).find(x => window.__na.name(x).startsWith(${JSON.stringify('Remind ' + n)})); return d; })()`;
            await S.run(`${label}: from the keyboard, Enter on a row opens its chat, and Tab reaches Details whose Enter opens the agent page (#15857)`, async () => {
                const row = () => ROW('Backend Dev');
                const key = async (k, code, vk, text) => { const o = { key: k, code, windowsVirtualKeyCode: vk }; await client.Input.dispatchKeyEvent({ type: 'keyDown', text, ...o }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
                await ev(`window.__chat = []; ${row()}.focus(); true`);
                await key('Enter', 'Enter', 13, '\r'); await settle(300);
                assert.equal(await ev(`window.__chat.length`), 1, 'Enter on the row opened the chat: ' + await ev(`document.activeElement.tagName + '.' + document.activeElement.className + ' ' + (window.__chat||[]).length`));
                for (let i = 0; i < 3 && !(await ev(`!!document.activeElement.closest('.ir-actions')`)); i++) { await key('Tab', 'Tab', 9); await settle(100); }
                assert.ok(await ev(`!!document.activeElement.closest('.ir-actions')`), 'Tab reaches the row\'s own controls');
                await openPage('Backend Dev');
                assert.equal(await ev(`window.__chat.length`), 1, 'Details did not also open the chat');
                assert.ok(await ev(`(() => { const e = [...window.__tp.page().querySelectorAll('h2')].find(window.__na.vis); return !!e && /Backend Dev/.test(window.__na.text(e)); })()`), 'Enter on Details opened the agent page');
                await ev(`(() => { const b = window.__tp.find('button, a', /^(\u2190\s*)?Agents$/); if (b) b.click(); return true; })()`); await settle(300);
            });
            const inDlg = (n, sel, rx) => `(() => { const d = ${dlg(n)}; return d ? [...d.querySelectorAll(${JSON.stringify(sel)})].filter(window.__na.vis).find(e => ${rx}.test(window.__na.name(e))) : null; })()`;
            const status = () => ev(`(() => { const e = [...document.querySelectorAll('[role=status]')].filter(window.__na.vis).map(x => window.__na.text(x).trim()).find(t => /^Reminded /.test(t)); return e || ''; })()`);
            await S.run(`${label}: Remind <name> opens a dialog named "Remind <name>" with the Message prefilled, Repeat on "Don't repeat" (30 minutes, hour, 4 hours, day), and "Remind" focused`, async () => {
                await openPage('Backend Dev'); await clickRemind('Backend Dev'); await settle(500);
                assert.ok(await ev(`!!${dlg('Backend Dev')}`), 'a dialog named Remind Backend Dev opens (from the agent\'s page)');
                const m = await ev(`(() => { const t = ${inDlg('Backend Dev', 'textarea', '/^Message$/i')}; return t ? t.value : null; })()`);
                assert.equal(m, 'Check your tasks and the board, then carry on.', 'the Message is prefilled');
                const rep = await ev(`(() => { const s = ${inDlg('Backend Dev', 'select', '/^Repeat$/i')}; return s ? { selected: s.options[s.selectedIndex].textContent.trim(), all: [...s.options].map(o => o.textContent.trim()) } : null; })()`);
                assert.ok(rep, 'a select named Repeat'); assert.match(rep.selected, /^Don.t repeat/i, `Repeat starts on Don't repeat (got ${rep.selected})`);
                for (const rx of [/30 min/i, /^(every )?(1 )?hour|every hour/i, /4 h/i, /day/i]) assert.ok(rep.all.some(x => rx.test(x)), `an option ${rx} in ${JSON.stringify(rep.all)}`);
                assert.ok(await ev(`(() => { const b = ${inDlg('Backend Dev', 'button', '/^Remind$/i')}; return !!b && document.activeElement === b; })()`), 'the Remind button has the focus, so Enter sends');
                assert.ok(await ev(`!!${inDlg('Backend Dev', 'button', '/^Cancel$/i')}`), 'a Cancel button');
            });
            await S.run(`${label}: Remind sends the message now as an @mention board message, the dialog closes and the status says "Reminded <name>." (no reminder is set)`, async () => {
                await ev(`window.__tp.record(); ${inDlg('Backend Dev', 'button', '/^Remind$/i')}.click(); true`); await settle(900);
                const sent = await ev(`window.__writes`);
                assert.ok(sent.some(x => x.m === 'POST' && /^\/api\/board\/[^/]+\/messages$/.test(x.p) && /@Backend Dev/.test(x.b) && /Check your tasks and the board/.test(x.b)), `a board message that @mentions Backend Dev (${JSON.stringify(sent.map(x => x.m + ' ' + x.p))})`);
                assert.ok(!sent.some(x => /\/reminder$/.test(x.p)), 'no repeating reminder is set when Repeat is Don\'t repeat');
                assert.equal(await ev(`!!${dlg('Backend Dev')}`), false, 'the dialog closed');
                assert.equal(await status(), 'Reminded Backend Dev.', 'a polite status says Reminded Backend Dev.');
            });
            await S.run(`${label}: with Repeat on every hour it also sets the repeating reminder (POST /api/board/<project>/reminder) and the status adds "and every hour"`, async () => {
                await backToTable(); await openPage('Orchestrator'); await clickRemind('Orchestrator'); await settle(500);
                await ev(`(() => { const s = ${inDlg('Orchestrator', 'select', '/^Repeat$/i')}; const o = [...s.options].find(o => /^(every )?(1 )?hour|every hour/i.test(o.textContent.trim())); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                // the isolated server's agents have no running session, so it would refuse a repeating reminder: this scenario answers the reminder write itself
                await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => (String((o && o.method) || 'GET').toUpperCase() === 'POST' && /\\/reminder$/.test(new URL(String(u), location.origin).pathname)) ? (window.__writes.push({ m: 'POST', p: new URL(String(u), location.origin).pathname, b: String(o.body || '') }), Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))) : R(u, o); return true; })()`);
                await ev(`window.__writes.length = 0; ${inDlg('Orchestrator', 'button', '/^Remind$/i')}.click(); true`); await settle(900);
                const sent = await ev(`window.__writes`);
                assert.ok(sent.some(x => x.m === 'POST' && /^\/api\/board\/[^/]+\/messages$/.test(x.p) && /@Orchestrator/.test(x.b)), `the board message (${JSON.stringify(sent.map(x => x.m + ' ' + x.p))})`);
                const rem = sent.find(x => /^\/api\/board\/[^/]+\/reminder$/.test(x.p)); assert.ok(rem, 'the repeating reminder is set'); assert.ok(/3600/.test(rem.b), `with an hour's interval (${rem.b})`);
                assert.equal(await status(), 'Reminded Orchestrator and every hour.', 'the status says and every hour');
            });
            await S.run(`${label}: Repeat > Custom (cron) shows a cron line with its words and next run, says in one line why a line will not do and turns Remind off, and a good line sets the reminder (POST /api/reminders) before the message goes (#21330)`, async () => {
                await backToTable(); await openPage('Backend Dev'); await clickRemind('Backend Dev'); await settle(500);
                const cron = `${inDlg('Backend Dev', 'input', '/^Cron line$/i')}`;
                assert.equal(await ev(`(() => { const e = ${cron}; return !!e; })()`), false, 'the cron line is not shown until Custom is chosen');
                await ev(`(() => { const s = ${inDlg('Backend Dev', 'select', '/^Repeat$/i')}; const o = [...s.options].find(o => /^Custom \\(cron\\)$/.test(o.textContent.trim())); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await settle(200);
                const type = v => ev(`(() => { const e = ${cron}; e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                const seen = () => ev(`(() => { const d = ${dlg('Backend Dev')}; const t = sel => { const e = d.querySelector(sel); return e && !e.hidden ? window.__na.text(e).trim() : ''; }; const go = [...d.querySelectorAll('button')].find(b => /^Remind$/.test(window.__na.name(b))); return { words: t('.remind-cron-words'), error: t('.remind-cron-error'), off: go.disabled, invalid: d.querySelector('#remind-cron').getAttribute('aria-invalid') }; })()`);
                assert.ok(await ev(`!!${cron}`), 'choosing Custom (cron) shows the Cron line field'); assert.equal((await seen()).off, true, 'Remind is off while the line is empty');
                await type('0 9 * * 1-5'); let v = await seen();
                assert.match(v.words, /^Weekdays at .+ · next /, `the words and the next run (${v.words})`); assert.equal(v.error, ''); assert.equal(v.off, false, 'Remind is on for a good line');
                for (const [line, why] of [['* * * * *', /at most every 5 minutes/], ['@reboot', /@words/], ['0 0 9 * * 1', /exactly 5 fields/], ['0 9 * * MON', /no names/]]) {
                    await type(line); v = await seen();
                    assert.match(v.error, why, `${line}: ${v.error}`); assert.equal(v.off, true, `${line}: Remind is off`); assert.equal(v.invalid, 'true', `${line}: the field is marked invalid`); assert.equal(v.words, '', `${line}: no words for a refused line`);
                }
                await type('0 9 * * 1-5');
                await ev(`(() => { window.__writes.length = 0; const R = window.fetch.bind(window); window.fetch = (u, o = {}) => (String((o && o.method) || 'GET').toUpperCase() === 'POST' && new URL(String(u), location.origin).pathname === '/api/reminders') ? (window.__writes.push({ m: 'POST', p: '/api/reminders', b: String(o.body || '') }), Promise.resolve(new Response(JSON.stringify({ id: 1, schedule_kind: 'cron', at: '0 9 * * 1-5' }), { status: 201, headers: { 'Content-Type': 'application/json' } }))) : R(u, o); return true; })()`);
                await ev(`${inDlg('Backend Dev', 'button', '/^Remind$/i')}.click(); true`); await settle(900);
                const sent = await ev(`window.__writes`);
                const rem = sent.find(x => x.p === '/api/reminders'); assert.ok(rem, `the reminder is set (${JSON.stringify(sent.map(x => x.m + ' ' + x.p))})`);
                const body = JSON.parse(rem.b); assert.equal(body.kind, 'cron'); assert.equal(body.at, '0 9 * * 1-5'); assert.ok(body.timezone && body.timezone !== 'Local', `this computer's zone (${body.timezone})`); assert.equal(body.to, 'Backend Dev'); assert.match(body.text, /Check your tasks and the board/);
                assert.ok(sent.findIndex(x => x.p === '/api/reminders') < sent.findIndex(x => /\/messages$/.test(x.p)), 'the reminder is set before the message is sent');
                assert.equal(await status(), 'Reminded Backend Dev and on the cron line 0 9 * * 1-5.');
                assert.equal(await ev(`!!${dlg('Backend Dev')}`), false, 'the dialog closed');
            });
            await S.run(`${label}: a Custom (cron) line the server refuses is said in the dialog, which stays open, and the message is not sent (#21330)`, async () => {
                await backToTable(); await openPage('Backend Dev'); await clickRemind('Backend Dev'); await settle(500);
                await ev(`(() => { const s = ${inDlg('Backend Dev', 'select', '/^Repeat$/i')}; const o = [...s.options].find(o => /^Custom \\(cron\\)$/.test(o.textContent.trim())); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); const e = ${inDlg('Backend Dev', 'input', '/^Cron line$/i')}; e.value = '*/5 * * * *'; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await ev(`(() => { window.__writes.length = 0; const R = window.fetch.bind(window); window.fetch = (u, o = {}) => (String((o && o.method) || 'GET').toUpperCase() === 'POST' && new URL(String(u), location.origin).pathname === '/api/reminders') ? Promise.resolve(new Response(JSON.stringify({ error: 'an agent reminder can repeat at most every 15 minutes' }), { status: 400, headers: { 'Content-Type': 'application/json' } })) : R(u, o); return true; })()`);
                await ev(`${inDlg('Backend Dev', 'button', '/^Remind$/i')}.click(); true`); await settle(700);
                assert.ok(await ev(`!!${dlg('Backend Dev')}`), 'the dialog stays open');
                assert.match(await ev(`window.__na.text(${dlg('Backend Dev')}.querySelector('.reminder-server-error')).trim()`), /The reminder was not set: an agent reminder can repeat at most every 15 minutes/);
                assert.ok(!(await ev(`window.__writes`)).some(x => /\/messages$/.test(x.p)), 'no message was sent for a reminder that was refused');
                await ev(`${inDlg('Backend Dev', 'button', '/^Cancel$/i')}.click(); true`); await settle(300); await backToTable();
            });
            await S.run(`${label}: Cancel in the Remind dialog sends nothing`, async () => {
                await backToTable(); await openPage('Backend Dev'); await ev(`window.__writes.length = 0; true`); await clickRemind('Backend Dev'); await settle(500);
                await ev(`${inDlg('Backend Dev', 'button', '/^Cancel$/i')}.click(); true`); await settle(400);
                assert.equal((await ev(`window.__writes`)).length, 0, 'nothing was sent'); assert.equal(await ev(`!!${dlg('Backend Dev')}`), false, 'the dialog closed');
                await backToTable();
            });
            await S.run(`${label}: an agent's Details button opens its page: back link Agents, h2 with the name, buttons Remind and Open chat; Back puts the focus on the row`, async () => {
                await openPage('Backend Dev');
                assert.ok(await ev(`(() => { const e = [...window.__tp.page().querySelectorAll('h2')].find(window.__na.vis); return !!e && /Backend Dev/.test(window.__na.text(e)); })()`), 'the agent page h2 names the agent');
                for (const rx of ['/^(\\u2190\\s*)?Agents$/', '/^Remind/', '/^Open chat$/']) assert.ok(await ev(`!!window.__tp.find('button, a', ${rx})`), `a control named ${rx}`);
                assert.equal(await ev(`window.__tp.pane() === null`), true, 'no Details pane for an agent');
                await ev(`(() => { const b = window.__tp.find('button, a', /^(\\u2190\\s*)?Agents$/); if (b) b.click(); return true; })()`); await settle(300);
                assert.ok(await ev(`document.activeElement && /Backend Dev/.test(window.__na.name(document.activeElement))`), 'the focus is back on the agent row (its Details button, which opened the page)');
            });
            await S.run(`${label}: the health settings button opens the team's Health check section`, async () => {
                await goTab(ev, settle, 'Goals');
                if (mobile) {
                    // The team-page status summary is a different control; it opens Needs you (#14143).
                    assert.ok(await ev(`(() => { const b = window.__tp.find('button', /^Team health:/); if (!b) return false; b.click(); return true; })()`), 'team status summary remains available');
                    await settle(400);
                    assert.equal(await ev(`window.__tp.tabLabel(window.__tp.tabs().find(x => x.getAttribute('aria-selected') === 'true'))`), 'Needs you');
                    await ev(`window.mobileBack(); true`);
                    await waitFor(`!!window.__tp.sidebar()`, 'the phone Agents list');
                }
                assert.ok(await ev(`(() => { const s = window.__tp.sidebar() || document; const k = s.querySelector('.session-team-group > .board-card-header .group-kebab .sidebar-kebab-btn'); if (!k) return false; k.click(); const m = document.getElementById(k.getAttribute('aria-controls')) || k.closest('.group-kebab'); const b = m && m.querySelector('.team-health-item'); if (!b || !/Health check/.test(b.textContent)) return false; b.click(); return true; })()`), 'the team menu has Health check (the pulse moved into the team\'s menu, the approved sidebar mock v2, #22105)');
                await waitFor(`!!document.querySelector('.team-settings-modal #team-settings-workspace .sv[data-ready]') && document.querySelector('.team-settings-modal #team-settings-health')?.hidden === false`, 'the pulse opens Health check settings', 15000);
                assert.ok(await ev(`document.querySelector('.team-settings-modal h3')?.textContent.includes(${JSON.stringify(TEAM)})`), 'settings belong to the chosen team');
                await ev(`document.querySelector('.team-settings-modal .sv-cancel').click(); true`);
                await waitFor(`!document.querySelector('.team-settings-modal')`, 'settings closed');
            });
        }
        await removeBoards(ev, [TEAM]); S.finish(); // finish() exits the process, so the board goes first
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
