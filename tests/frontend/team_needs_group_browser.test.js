// Task #27984 (the Operator, with a shot of the coral-hub team: "Agents are stuck on needs me, but its not showing in the UI"). The team said "2 needs you", and no agent row said so: the one at a
// sign-in prompt sat under On a task with its task line, and the asleep one whose question waits was folded under Sleeping. Every item the count holds is now listed at the top of the team, under one
// Needs you heading whose number is the count, each agent once with what it needs, and those agents leave the groups below. Desktop Teams list at 1440, the phone's team list at 390.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const {client, Page, Emulation, ev, waitFor, PRELOAD, install} = await connect({phoneView: 'teams'});
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD});
        // cold: the Teams list draws before inbox_sidebar.js, which holds the count's rows, is loaded. On a cold open it loads only once the first question read settles
        // (desktop_teams.js afterFirstAsks, then refreshAttention): the read is held here, and once it answers the group must appear with no other action (QA Reviewer 2 on task #27984).
        for (const [width, cold] of [[1440, false], [390, false], [1440, true], [390, true]]) {
            const phone = width < 640, at = `${width}${cold ? ' (cold open)' : ''}`;
            await Emulation.setDeviceMetricsOverride({width, height: 900, deviceScaleFactor: 1, mobile: phone});
            await Page.navigate({url: BASE + '/'});
            await Page.loadEventFired();
            await install();
            // hub-team: the Orchestrator; Lead Dev on task #101 and held at Claude's "another account" menu; QA on task #102, working; Sleeper asleep with a question to the person.
            await ev(`(() => {
                window.__asks = [];
                if (${cold}) window.__asksHeld = new Promise(r => { window.__releaseAsks = r; });
                const f = window.fetch;
                window.fetch = (input, init) => {
                    const u = String(input?.url || input), json = body => Promise.resolve(new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}}));
                    if (u.includes('/api/team-artifacts?')) return json({total: 0, artifacts: []});
                    if (u.includes('/api/operator-asks')) return window.__asksHeld ? window.__asksHeld.then(() => json(window.__asks)) : json(window.__asks);
                    return f(input, init);
                };
                localStorage.setItem('coral-desktop-agent-view', 'teams');
                localStorage.removeItem('coral-phone-agents-view');
                const m = window.__m, entry = m.entry.bind(m);
                m.entry = a => ({...entry(a), ...(a.extra || {})});
                for (const id of Object.keys(m.agents)) delete m.agents[id];
                const add = (id, name, extra, opts = {}) => { const a = m.add(id, name, 2, {board_project: 'hub-team', display_name: name, board_subscriber_id: name, board_is_orchestrator: false, sleeping: false, ...opts}); a.extra = extra; return a; };
                add('ht-orch', 'Orchestrator', {working: false, waiting_for_input: false}, {board_is_orchestrator: true});
                add('ht-lead', 'Lead Dev', {working: false, waiting_for_input: true, waiting_kind: 'login', waiting_summary: 'This session belongs to another account', board_task: {id: 101, title: 'Assemble the release', status: 'in_progress'}});
                add('ht-qa', 'QA', {working: true, waiting_for_input: false, board_task: {id: 102, title: 'Walk the Hub', status: 'in_progress'}});
                add('ht-sleep', 'Sleeper', {working: false, waiting_for_input: false}, {sleeping: true});
                T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
                return true;
            })()`);
            await ev(`(async () => {
                window.__asks = [{board: 'hub-team', board_label: '', kind: 'ask', id: 9, asker: 'Sleeper', text: 'Merge the Hub branch?', at: new Date().toISOString(), buttons: []}];
                const base = window.__coralStatic || '/static/';
                if (${cold}) (await import(base + 'operator_asks.js')).refreshOperatorAsks(true); // the read waits on __asksHeld
                else {
                    await import(base + 'inbox_sidebar.js');
                    await (await import(base + 'operator_asks.js')).refreshOperatorAsks(true);
                }
                T.render.renderLiveSessions(T.state.liveSessions);
                if (innerWidth < 640) await (await import(base + 'mobile.js')).syncMobileAgentList();
                return true;
            })()`);
            const team = phone ? '.phone-team-row' : '.desktop-team-row';
            if (cold) {
                await waitFor(`[...document.querySelectorAll('${team}')].some(r => r.textContent.includes('hub-team'))`, 'the hub-team row, its question read still held, at ' + at, 8000);
                const held = await ev(`import((window.__coralStatic || '/static/') + 'import_once.js').then(m => ({loaded: !!m.loadedModule('./inbox_sidebar.js'), group: !!document.querySelector('.desktop-team-needs-head, .phone-team-needs-section')}))`);
                assert.deepEqual(held, {loaded: false, group: false}, 'the list drew before inbox_sidebar.js loaded, and so without the group, at ' + at);
                await ev(`window.__releaseAsks(), true`);
            }
            await waitFor(`[...document.querySelectorAll('${team}')].some(r => r.textContent.includes('hub-team') && /2 needs you/.test(r.textContent))`, 'hub-team says 2 needs you at ' + at, 8000);
            // open the team's agents
            if (phone) await ev(`(() => { const b = [...document.querySelectorAll('.phone-team-row')].find(r => r.textContent.includes('hub-team')); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
            else await ev(`(() => { const b = [...document.querySelectorAll('.desktop-team-row')].find(r => r.textContent.includes('hub-team')).querySelector('.desktop-team-fold'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
            const agents = phone ? '.phone-team-agents' : '.desktop-team-agents';
            await waitFor(`!!document.querySelector('${agents}') && document.querySelector('${agents}').textContent.includes('QA')`, "the team's agents at " + width, 8000);
            // the agents' list in order: a heading is one entry, an agent row is its name and its line
            const read = await ev(`(() => {
                const box = document.querySelector('${agents}'), out = [];
                const rows = ${phone ? `box.querySelectorAll('.phone-teams-section, .phone-team-sheet-agent')` : `box.querySelectorAll(':scope > li')`};
                for (const r of rows) {
                    const head = ${phone ? `r.classList.contains('phone-teams-section')` : `r.classList.contains('status-sub') || r.classList.contains('sleeping-summary-row')`};
                    if (head) { out.push({head: r.textContent.replace(/\\s+/g, ' ').trim()}); continue; }
                    if (!r.getClientRects().length) continue;
                    const name = ${phone ? `r.querySelector('strong')?.textContent.trim()` : `(r.querySelector('.session-label') || r).textContent.trim()`};
                    const need = r.querySelector(${phone ? `'.phone-team-need-line'` : `'.session-need-line'`});
                    out.push({name, need: need ? need.textContent.trim() : '', task: r.querySelector('.task-id-link')?.dataset.task || ''});
                }
                return out;
            })()`);
            await shot('team-needs-group-' + width);
            const heads = read.map((x, i) => x.head ? [i, x.head] : null).filter(Boolean);
            const needsAt = heads.find(([, h]) => /needs you/i.test(h));
            assert.ok(needsAt, `a Needs you heading in the team at ${width}: ${JSON.stringify(read)}`);
            assert.match(needsAt[1], /2/, `the heading's number is the row's count (2) at ${width}: ${needsAt[1]}`);
            assert.ok(read.slice(0, needsAt[0]).every(x => !x.head), `Needs you is the team's first heading at ${width}: ${JSON.stringify(read)}`);
            const next = heads.find(([i]) => i > needsAt[0]), group = read.slice(needsAt[0] + 1, next ? next[0] : undefined).filter(x => x.name);
            const byName = Object.fromEntries(group.map(x => [x.name.replace(/\s+/g, ' '), x.need]));
            assert.deepEqual(Object.keys(byName).sort(), ['Lead Dev', 'Sleeper'], `the two agents behind the count, and only they, are in the group at ${width}: ${JSON.stringify(read)}`);
            assert.match(byName['Lead Dev'], /Sign in/, `Lead Dev's line says it waits on a sign-in at ${width}`);
            assert.match(byName['Lead Dev'], /another account/, `Lead Dev's line carries the prompt's words at ${width}`);
            assert.match(byName['Sleeper'], /Merge the Hub branch\?/, `Sleeper's line is its question at ${width}`);
            assert.equal(read.filter(x => x.name === 'Lead Dev').length, 1, `Lead Dev is listed once (not again under On a task) at ${width}`);
            assert.ok(read.some(x => x.name === 'QA' && !x.need), `QA stays in the groups below, with no need line, at ${width}`);
            if (!phone) { // a row in Needs you keeps its task line, as it has under On a task (task #27984, Frontend Dev: task #412's link went when it moved to Needs you)
                assert.equal(read.find(x => x.name === 'QA')?.task, '102', `QA's row below shows its task link (Show task is on) at ${width}: ${JSON.stringify(read)}`);
                assert.equal(group.find(x => x.name.replace(/\s+/g, ' ') === 'Lead Dev')?.task, '101', `Lead Dev's row in Needs you keeps its task link, #101 at ${width}: ${JSON.stringify(read)}`);
            }
            if (!phone) { // (b) the same two are in the Inbox's Needs you, and the sign-in's row says to answer it in the agent's terminal (Coral never answers one)
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await waitFor(`document.getElementById('group-table-view')?.dataset.group === 'hub-inbox:needs' && [...document.querySelectorAll('#group-table-view .nl-row')].some(r => r.textContent.includes('Lead Dev')) && [...document.querySelectorAll('#group-table-view .nl-row')].some(r => r.textContent.includes('Merge the Hub branch'))`, 'the two in Needs you', 10000);
                const lead = await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes('Lead Dev')).textContent.replace(/\\s+/g, ' ').trim()`);
                assert.match(lead, /another account/, `the Inbox row carries the prompt's words: ${lead}`);
                assert.match(lead, /in its terminal/, `the Inbox row says to answer in the agent's terminal: ${lead}`);
            }
        }
        console.log('PASS: a team lists every agent behind its "N needs you" at its top, with what each needs (1440 and 390)');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
