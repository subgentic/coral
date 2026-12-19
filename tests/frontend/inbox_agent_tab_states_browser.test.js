// Task #23162 (QA Engineer 2's SHOULD on task #23121): #23121 put the main Inbox's Waiting on an agent tab on the Needs ledger toolbar too, and its rows lost what the approved two-tab mock
// (#19904) has them say. This walks that tab in five states and checks what a person reads, whatever the row markup (the #19904 cards or the shared ledger rows): one header and one tab
// strip; one Group control in the header; the tab's own kinds offered (Sent back, Answered ask, with counts); a sent-back file says "Sent back", "Waiting on <agent>" and the agent's state,
// never "To review"; an answered ask shows its question, "Answered ask" and "Waiting on <agent>"; an empty tab says so; two teams' rows both show, each with its team; grouped by agent, both
// rows still show. States: empty; one sent-back file; an answered ask; both, from two teams; both, grouped by agent. 1280 and 390. Invented rows through a fetch stub on the isolated server;
// CORAL_SCREENSHOT_DIR saves a shot of each state.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const QUESTION = 'Tag the release once the gate is green?';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const stamp = Date.now().toString(36), A = 'agent-tab-a-' + stamp, B = 'agent-tab-b-' + stamp, failures = [];
    const check = require('./helpers/browser_check')(failures);
    const V = '#group-table-view';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `localStorage.removeItem('coral-inbox-agent-state');localStorage.removeItem('coral-inbox-agent-group');localStorage.removeItem('coral-inbox-needs-filters');localStorage.setItem('coral-inbox-needs-tab','agent');` });
        for (const [width, height] of [[1280, 900], [390, 844]]) {
            const tag = String(width), mobile = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            // a fresh page in one state: the rows it has, the agent tab on, grouped by agent if asked, the folded groups open, a phone's tools open from its chip
            const state = async (name, { sentBack = false, answered = false, agentGroup = '', writerAsleep = false }) => {
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                for (const team of [A, B]) await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Tab Writer',job_title:'Writer'})}).then(r=>r.status)`);
                await ev(`(() => {
                    const style = document.createElement('style'); style.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(style);
                    const ago = m => new Date(Date.now() - m * 60000).toISOString();
                    const sentBack = { id: (2).toString(16).padStart(64, '0'), name: 'Sent back file.txt', media_type: 'text/plain', size: 30, created_at: ago(30), task_id: 0, source: 'upload', available: true, session_id: 'sess-writer', produced_by: 'Writer A', tags: ['for review', 'changes requested'], review: { state: 'changes requested', at: ago(20) } };
                    const answered = { kind: 'answered_ask', id: 11, board: '${B}', agent: { name: 'DevOps Engineer', role: 'DevOps', session_id: 'sess-devops' }, since: ago(18), title: ${JSON.stringify(QUESTION)}, operator_words: 'Approved: tag it and post the notes.', goal: { id: 250, title: 'Release process' }, task: { id: 19790, title: 'Tag' }, artifact: null, thread_id: null };
                    window.__items = { '${A}': ${sentBack} ? [sentBack] : [], '${B}': [] }; window.__waiting = ${answered} ? [answered] : [];
                    import((window.__coralStatic || '/static/') + 'state.js').then(m => { const live = (id, n, team, sleeping = false) => ({ session_id: id, name: n, display_name: n, agent_type: 'claude', working: false, board_project: team, sleeping }); m.state.liveSessions = [live('sess-writer', 'Writer A', '${A}', ${writerAsleep}), live('sess-devops', 'DevOps Engineer', '${B}')]; });
                    const original = window.fetch, json = body => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));
                    window.fetch = (url, opts = {}) => {
                        const pu = new URL(String(url), location.href), page = pu.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(pu, location.href, window.__items) : null; if (page) return json(page);
                        const u = window.__reviewFixtureURL(String(url), location.origin);
                        if (u.pathname === '/api/settings' && opts.method === 'PUT') return json({ ok: true });
                        if (u.pathname === '/api/waiting-on-agent') return json({ items: window.__waiting });
                        for (const team of ['${A}', '${B}']) if (u.pathname === '/api/board/' + team + '/artifacts') { const t = u.searchParams.get('tag'); return json({ project: team, artifacts: window.__items[team].filter(a => !t || a.tags.includes(t)), has_more: false }); }
                        return original(url, opts);
                    }; return true; })()`);
                await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`!!document.querySelector('${V} [data-needs-tab="agent"]')`, `${tag} ${name}: the Needs you tabs`, 15000);
                await ev(`document.querySelector('${V} [data-needs-tab="agent"]').click(); true`);
                const n = (sentBack ? 1 : 0) + (answered ? 1 : 0);
                await waitFor(`document.querySelector('${V} [data-needs-tab="agent"] .inbox-needs-tab-count')?.textContent === '${n}'`, `${tag} ${name}: the tab counts ${n}`, 15000).catch(e => failures.push(e.message));
                if (agentGroup) { // Group by Agent: the header's one Group by offers Agent, Goal and None (mock v3); the Filters panel has no second Group by
                    if (mobile) await ev(`document.querySelector('${V} .nl-phone-chip')?.click(); true`);
                    await ev(`document.querySelector('${V} #inbox-needs-toggle')?.click(); true`); await ev(framesJs(3));
                    const second = await ev(`[...document.querySelectorAll('${V} .list-bar-field-label')].filter(e => e.getClientRects().length && /^Group by/.test(e.textContent.trim())).length`);
                    check(second === 0, `${tag} ${name}: the Filters panel has no Group by of its own (the header's is the one)`);
                    await ev(`(document.querySelector('${V} .list-bar-done') || document.querySelector('${V} #inbox-needs-toggle[aria-expanded=true]'))?.click(); true`); await ev(framesJs(3));
                    await ev(`document.querySelector('${V} .nl-visible-group:not(.nl-show-tasks) button')?.click(); true`); await ev(framesJs(3));
                    const modes = await ev(`[...document.querySelectorAll('[role^=menuitem]')].filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
                    check(['Agent', 'Goal', 'None'].every(m => modes.some(t => t.startsWith(m))), `${tag} ${name}: the header's Group by offers Agent, Goal and None: ${JSON.stringify(modes)}`);
                    await ev(`[...document.querySelectorAll('[role^=menuitem]')].find(e => e.getClientRects().length && e.textContent.trim().startsWith('Agent'))?.click(); true`); await ev(framesJs(4));
                    const label = await ev(`document.querySelector('${V} .nl-visible-group:not(.nl-show-tasks) button')?.getAttribute('aria-label') || ''`);
                    check(/Group by: Agent/.test(label), `${tag} ${name}: the header says Group by: Agent: ${label}`);
                }
                const leafWith = t => `[...document.querySelectorAll('${V} *')].some(e => !e.closest('.inbox-folder-toolbar') && e.textContent.includes(${JSON.stringify(t)}) && ![...e.children].some(c => c.textContent.includes(${JSON.stringify(t)})) && e.getClientRects().length)`; // the lowest element holding the whole text: a glossary word ("gate") splits a title across child elements, so no leaf holds it (task #25001)
                for (let i = 0; i < 4; i++) { // open folded goal (and agent) groups: they fold when there is more than one
                    await ev(`document.querySelectorAll('${V} :is(.nl-group-toggle, .dt-group-toggle, .ir-fold)[aria-expanded=false]').forEach(b => b.click()); true`); await ev(framesJs(3));
                }
                for (const t of [sentBack && 'Sent back file.txt', answered && QUESTION].filter(Boolean)) await waitFor(leafWith(t), `${tag} ${name}: ${t} on screen`, 15000).catch(e => failures.push(e.message)); // a missing row is a finding: the shot and the rest still run
                // a phone at rest, before its tools open: both tabs show, 44 px high, and the header's Needs you count is Waiting on you's, not the agents' rows (#19904; Codex Designer on task #23162)
                const rest = !mobile || agentGroup ? null : await ev(`(() => { const tabs = [...document.querySelectorAll('${V} .inbox-needs-tab')].filter(b => b.getClientRects().length), r = b => b.getBoundingClientRect(); return { tabs: tabs.map(b => b.textContent.replace(/\\s+/g, ' ').trim()), low: tabs.filter(b => (${TOUCH_AREA})(b).h < 43.5 /* a 40 px tab's target is its 44 px ::after (task #26221) */ || r(b).bottom > innerHeight || r(b).top < 0).length, count: (document.querySelector('#top-phone-bar .nl-phone-count')?.textContent || '').trim() }; })()`);
                if (rest) { const shots = process.env.CORAL_SCREENSHOT_DIR; if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/agent-tab-${name}-rest-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } }
                if (mobile) await ev(`(() => { const c = document.querySelector('${V} .nl-phone-chip'); if (c && c.getAttribute('aria-expanded') !== 'true') c.click(); return true; })()`); // a phone's tools open from its chip
                await ev(framesJs(6));
                const shots = process.env.CORAL_SCREENSHOT_DIR; if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/agent-tab-${name}-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                return ev(`(() => {
                    const v = document.querySelector('${V}'), vis = e => e.getClientRects().length > 0, lab = e => (e.getAttribute('aria-label') || e.textContent || '').replace(/\\s+/g, ' ').trim();
                    const bars = [...v.querySelectorAll('.inbox-folder-toolbar')].filter(vis), bar = bars[0];
                    const ctl = bar ? [...bar.querySelectorAll('button, select')].filter(vis) : [];
                    // the list: the view's visible text outside its toolbar
                    const words = [], walk = document.createTreeWalker(v, NodeFilter.SHOW_TEXT); let t; while ((t = walk.nextNode())) { const p = t.parentElement; if (!p || p.closest('.inbox-folder-toolbar') || !vis(p)) continue; const s = t.nodeValue.trim(); if (s) words.push(s); }
                    // the row (a card or a ledger row) that holds a text: the smallest row-like box around it
                    const rowOf = text => { let r = [...v.querySelectorAll('*')].find(e => !e.closest('.inbox-folder-toolbar') && e.textContent.includes(text) && ![...e.children].some(c => c.textContent.includes(text)) && vis(e)); while (r && r !== v && !r.matches('.nl-row, tr, .dt-box, li, .ir-row, [role=row], article')) r = r.parentElement; if (!r || r === v) return ''; const body = r.closest('.nl-group-body'), head = body && body.previousElementSibling; return (r.textContent + (head ? ' | head: ' + head.textContent : '')).replace(/\\s+/g, ' ').trim().slice(0, 400); };
                    return { bars: bars.length, tablists: [...v.querySelectorAll('.inbox-needs-tabs')].filter(vis).length, agentOn: v.querySelector('[data-needs-tab="agent"]')?.getAttribute('aria-selected') === 'true',
                        group: ctl.filter(e => /^Group( by)?\\b/.test(lab(e))).length, controls: ctl.map(lab).join(' | ').slice(0, 300),
                        rest: ${JSON.stringify(rest)},
                        heads: [...v.querySelectorAll('.nl-agent-head')].filter(vis).map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
                        wakes: [...v.querySelectorAll('button')].filter(b => /^Wake\\b/.test((b.getAttribute('aria-label') || b.textContent).trim())).map(b => ({ label: (b.getAttribute('aria-label') || b.textContent).trim(), onHead: !!b.closest('.nl-agent-head'), shown: vis(b) })),
                        list: words.join(' ').slice(0, 600), sentBackRow: rowOf('Sent back file.txt'), askRow: rowOf(${JSON.stringify(QUESTION)}), sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
            };
            // the kinds this tab offers: its pills, or the items of its Kind menu
            const kinds = async () => {
                const pills = await ev(`[...document.querySelectorAll('${V} .inbox-folder-toolbar button')].filter(b => b.getClientRects().length).map(b => b.textContent.replace(/\\s+/g, ' ').trim())`);
                await ev(`document.querySelector('${V} .inbox-kind-control > button')?.click(); true`); await ev(framesJs(3));
                const items = await ev(`[...document.querySelectorAll('[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]')].filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                return [...pills, ...items];
            };
            const header = (name, m) => {
                if (m.rest) check(m.rest.tabs.length === 2 && /^Waiting on you/.test(m.rest.tabs[0]) && /^Waiting on an agent/.test(m.rest.tabs[1]) && !m.rest.low, `${tag} ${name}: at rest, before the tools open, both tabs show on screen, 44 px high: ${JSON.stringify(m.rest)}`);
                if (m.rest) check(m.rest.count.split(' ')[0] === ((/(\d+\+?)(?: total)?$/.exec(m.rest.tabs[0] || '') || [])[1] || (m.rest.tabs[0] === 'Waiting on you' ? '0' : '')), `${tag} ${name}: the header's Needs you count is Waiting on you's (zero has no tab chip), not the agents' rows: ${JSON.stringify(m.rest)}`);
                check(m.bars === 1 && m.tablists === 1 && m.agentOn, `${tag} ${name}: one header, one tab strip, Waiting on an agent on: ${JSON.stringify(m)}`);
                check(m.group <= 1, `${tag} ${name}: one Group control in the header, not two: ${m.controls}`);
                check(!m.sideways, `${tag} ${name}: no sideways scroll`);
                check(!/\bto review\b/i.test(m.list), `${tag} ${name}: nothing on this tab says "To review" (its files wait on an agent): ${m.list}`);
            };
            const sentBackSays = (name, m) => check(/Sent back/.test(m.sentBackRow) && /Waiting on Writer A/.test(m.sentBackRow) && /Awake/.test(m.sentBackRow), `${tag} ${name}: the sent-back file says Sent back, Waiting on Writer A and Awake: ${JSON.stringify(m.sentBackRow)}`);
            const askSays = (name, m) => check(/Answered ask/.test(m.askRow) && /Waiting on DevOps Engineer/.test(m.askRow), `${tag} ${name}: the answered ask shows its question, Answered ask and Waiting on DevOps Engineer: ${JSON.stringify(m.askRow)}`);

            const empty = await state('empty', {}); console.log(`${tag} empty ` + JSON.stringify(empty));
            header('empty', empty);
            check(/Nothing waiting on an agent/.test(empty.list), `${tag} empty: the tab says nothing is waiting on an agent: ${empty.list}`);

            const one = await state('sent-back', { sentBack: true }); console.log(`${tag} sent-back ` + JSON.stringify(one));
            header('sent-back', one); sentBackSays('sent-back', one);

            const ask = await state('answered', { answered: true }); console.log(`${tag} answered ` + JSON.stringify(ask));
            header('answered', ask); askSays('answered', ask);

            const both = await state('two-teams', { sentBack: true, answered: true }); console.log(`${tag} two-teams ` + JSON.stringify(both));
            header('two-teams', both); sentBackSays('two teams', both); askSays('two teams', both);
            check(both.sentBackRow.includes(A) && both.askRow.includes(B), `${tag} two teams: each row, or its group head, names its own team: ${JSON.stringify([both.sentBackRow, both.askRow])}`);
            const k = await kinds(); console.log(`${tag} kinds ` + JSON.stringify(k));
            check(k.some(t => /^Sent back 1\b/.test(t)) && k.some(t => /^Answered ask 1\b/.test(t)), `${tag}: the tab offers its own kinds with their counts (Sent back 1, Answered ask 1): ${JSON.stringify(k)}`);

            const byAgent = await state('by-agent', { sentBack: true, answered: true, agentGroup: 'agent', writerAsleep: true }); console.log(`${tag} by-agent ` + JSON.stringify(byAgent));
            header('by-agent', byAgent);
            check(/Sent back file\.txt/.test(byAgent.list) && byAgent.list.includes(QUESTION), `${tag} grouped by agent: both rows still show: ${byAgent.list}`);
            check(byAgent.heads.length === 2 && byAgent.heads.some(h => /Writer A/.test(h) && /Asleep/.test(h)) && byAgent.heads.some(h => /DevOps Engineer/.test(h) && /Awake/.test(h)), `${tag} grouped by agent: a head per agent with its name and state: ${JSON.stringify(byAgent.heads)}`);
            check(byAgent.wakes.length >= 1 && byAgent.wakes.every(w => w.onHead && /Writer A/.test(w.label)) && byAgent.wakes.some(w => w.shown), `${tag} grouped by agent: Wake Writer A once, on its head at rest (no pointer: Fable, round 1), not on its rows: ${JSON.stringify(byAgent.wakes)}`);
            // Codex Designer, review #23215: grouped by Agent, the ask still names its goal, and the heads are longest waiting first (Writer A's file waits 20m, DevOps Engineer's ask 18m)
            check(/#250\b|Release process/.test(byAgent.askRow.split(' | head:')[0]), `${tag} grouped by agent: the answered ask names its goal (#250 Release process) on its row or head: ${byAgent.askRow}`);
            check(byAgent.heads.some(h => /Writer A/.test(h) && h.includes(A)) && byAgent.heads.some(h => /DevOps Engineer/.test(h) && h.includes(B)), `${tag} grouped by agent: each agent's head says its team (Fable, round 2): ${JSON.stringify(byAgent.heads)}`);
            check(byAgent.heads.length === 2 && /Writer A/.test(byAgent.heads[0]) && /DevOps Engineer/.test(byAgent.heads[1]), `${tag} grouped by agent: the heads are longest waiting first, Writer A (20m) over DevOps Engineer (18m): ${JSON.stringify(byAgent.heads)}`);
            check(!/Waiting on Writer A/.test(byAgent.sentBackRow.split(' | head:')[0]) && !/Waiting on DevOps Engineer/.test(byAgent.askRow.split(' | head:')[0]), `${tag} grouped by agent: the rows do not say Waiting on X again: ${JSON.stringify([byAgent.sentBackRow, byAgent.askRow])}`);
        }
    } finally { await removeBoards(ev, [A, B]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('inbox_agent_tab_states_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
