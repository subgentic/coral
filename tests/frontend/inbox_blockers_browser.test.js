// Needs you says what waits on a row (#11442): an agent waiting on you whose task holds up others says so ("High priority: 3 tasks wait on this"), blockers sort first when "Blocking first" is picked (the default is newest first, #11552), a row with nothing
// waiting on it looks as it did, and "Waiting longest" gives the old order back. The board's tasks are stubbed. 1280 (the table) and 390 (the phone's rows).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

const iso = ms => new Date(Date.now() - ms).toISOString();
// mock v3 (#20146): a permission row shows only its Task chip, no 'waits on this'; the agents here wait on a decision, which still says what it holds up
const mk = (n, name, team, ageMs) => ({ name: n, session_id: `0000000${n.length}-0000-4000-8000-00000000000${n.length}`, agent_type: 'claude', server: 'local', status: 'idle', display_name: name, working_directory: '/repo/' + n, waiting_for_input: true, waiting_kind: 'other', waiting_summary: 'Needs a decision on the build', waiting_since: iso(ageMs), board_project: team, sleeping: false });
const AGENTS = [mk('a', 'Backend Dev', 'team-a', 600000), mk('bb', 'Frontend Dev', 'team-a', 120000), mk('ccc', 'Docs Writer', 'team-b', 300000)]; // by age: Backend, Docs, Frontend; Frontend holds up three tasks
for (const [i, a] of AGENTS.entries()) a.session_id = `0000000${i + 1}-0000-4000-8000-00000000000${i + 1}`;
// the server's field (#11455), counted across every board: Frontend Dev holds up three tasks, one of them on another team's board; Backend Dev holds up two; Docs Writer has nothing in progress, so no field
AGENTS[1].waits_on_this = { count: 3, top_title: 'Tag v2.0.10', priority: 'high' };
AGENTS[0].waits_on_this = { count: 2, top_title: 'Ship the build', priority: 'low' };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'blk-' + Date.now().toString(36);
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const T = '#team-panel-needs'; // #22206: the Inbox's Needs you is the v19 ledger, which draws no blocker phrase (not in the approved mock); the team-scoped Needs you keeps it, so this suite drives the team page's Needs tab (as ruling #287703 did for task groups)
    const rowsOf = () => ev(`[...document.querySelectorAll('${T} tbody tr.dt-row')].map(tr => ({ text: tr.textContent.replace(/\\s+/g, ' ').trim() }))`);
    const order = rows => AGENTS.map(a => a.display_name).map(n => [n, rows.findIndex(r => r.text.includes(n))]).sort((x, y) => x[1] - y[1]).map(x => x[0]);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(INBOX_WORLD);
            await ev(`(() => { window.__taskCalls = []; const real = window.fetch; window.fetch = (u, o) => { if (/\\/api\\/board\\/tasks\\?.*[?&]board=/.test(String(u))) window.__taskCalls.push(String(u)); return real(u, o); }; return true; })()`); // the rows carry what waits on them: nothing asks the tasks of a team (a query that names a board; the Tasks folder's own, by assignee, is another)
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Blocker Lead', job_title: 'Lead' }) }).then(r => r.status)`); // the team the three agents are on
            // the three agents through the page's live-list stand-in (window.__m), so a later read of the live list keeps them (a hand-set state.liveSessions is replaced by it on the team page)
            await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const fix = ${JSON.stringify(AGENTS)}.map(a => ({ ...a, board_project: '${team}' })), byId = new Map(fix.map(a => [a.session_id, a]));
                for (const a of fix) window.__m.add(a.display_name, a.display_name[0], 1, { sleeping: false, board_project: '${team}', session_id: a.session_id });
                const entry = window.__m.entry; window.__m.entry = function(x) { const e = entry.call(this, x), f = byId.get(e.session_id); return f ? { ...e, ...f } : e; };
                state.liveSessions = state.liveSessions.map(e => byId.has(e.session_id) ? { ...e, ...byId.get(e.session_id) } : e); (await import((window.__coralStatic || '/static/') + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).filter(s => s.waiting_for_input).length === 3`, at + 'the three agents are live', 8000);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.openTeamPage('${team}', {tab:'needs'}); true`);
            await waitFor(`document.querySelectorAll('${T} tbody tr.dt-row').length === 3`, at + 'the three waiting agents', 10000);
            await waitFor(`/wait on this|Blocks \\d/.test(document.querySelector('${T}').textContent)`, at + 'the blockers phrase', 10000);
            let rows = await rowsOf();
            check(order(rows).join() === 'Frontend Dev,Docs Writer,Backend Dev', at + 'the default is newest first (#11552): the one that has waited least is first: ' + JSON.stringify(order(rows)));
            const fe = rows.find(r => r.text.includes('Frontend Dev'));
            if (!mobile) { check(/3 tasks wait on this/.test(fe.text) && /High priority/.test(fe.text), at + 'a computer\'s card says the whole sentence of what waits on it, a high-priority waiter first (#15162): ' + fe.text); }
            else {
                check(/Blocks 3 tasks/.test(fe.text), at + 'a phone\'s one-line row says it short: ' + fe.text);
                check(await ev(`[...document.querySelectorAll('${T} tr')].some(tr => tr.textContent.includes('Frontend Dev') && [...tr.querySelectorAll('[title]')].some(e => /High priority: 3 tasks wait on this/.test(e.title)))`), at + 'and the whole sentence is its tooltip');
            }
            const be = rows.find(r => r.text.includes('Backend Dev'));
            check(mobile ? /Blocks 2 tasks/.test(be.text) : /2 tasks wait on this/.test(be.text), at + 'an agent with its own count says it: ' + JSON.stringify(be.text));
            check(!rows.filter(r => r.text.includes('Docs Writer')).some(r => /wait on this|waits on this|Blocks \d|Blocks “/.test(r.text)), at + 'the agent with nothing in progress (no field) says nothing');
            check(await ev(`window.__taskCalls.length`) === 0, at + 'no task query for a team (the rows carry the field): ' + await ev(`window.__taskCalls.join(' ')`));
            await shot(`inbox-blockers-${w}`);
            if (!mobile) { // the table fits its box and the agent's name keeps its room (the new column once squeezed it to nothing)
                const box = await ev(`(() => { const b = document.querySelector('${T} .dt-box'), h = [...b.querySelectorAll('thead th')].find(x => /^Item/.test(x.textContent.trim())); return { box: b.clientWidth, sw: b.scrollWidth, agent: h ? Math.round(h.getBoundingClientRect().width) : null }; })()`);
                check(box.sw <= box.box + 1, at + 'the table fits its box: ' + JSON.stringify(box));
            }
            // the sort: Blocking first is the default and the first of the choices; Waiting longest gives the old order back
            const sortSel = `[...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.textContent.trim() === 'Waiting longest'))`;
            const sel = await ev(`(() => { const s = ${sortSel}; return s ? { value: s.value, options: [...s.options].map(o => o.textContent.trim()) } : null; })()`);
            check(!!sel && sel.options[0] === 'Waiting least' && sel.options.includes('Blocking first') && sel.value === 'newest', at + 'Waiting least (newest first) is the first choice and the one on, Blocking first is still a choice: ' + JSON.stringify(sel));
            await ev(`(() => { const s = ${sortSel}; s.value = 'oldest'; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`(() => { const t = [...document.querySelectorAll('${T} tbody tr.dt-row')].map(r => r.textContent); return t.length === 3 && t[0].includes('Backend Dev'); })()`, at + 'Waiting longest puts the oldest first', 6000).catch(() => {});
            rows = await rowsOf();
            check(order(rows).join() === 'Backend Dev,Docs Writer,Frontend Dev', at + 'Waiting longest is the old order: ' + JSON.stringify(order(rows)));
            await ev(`(() => { const s = ${sortSel}; s.value = 'blockers'; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`(() => { const t = [...document.querySelectorAll('${T} tbody tr.dt-row')].map(r => r.textContent); return t.length === 3 && t[0].includes('Frontend Dev') && t[1].includes('Backend Dev'); })()`, at + 'Blocking first puts the blocker first, then the longest waiting', 6000).catch(() => {});
            rows = await rowsOf();
            check(order(rows).join() === 'Frontend Dev,Backend Dev,Docs Writer', at + 'a picked Blocking first still orders blockers first: ' + JSON.stringify(order(rows)));
            // the team page keeps its Needs you profile per team for the session (inbox_sidebar showTeamNeeds): the team's page opened again still has the picked sort
            await ev(`window.openTeamPage('${team}', {tab:'needs'}); true`);
            await waitFor(`document.querySelectorAll('${T} tbody tr.dt-row').length === 3`, at + 'the team page again', 8000).catch(() => {});
            const kept = await ev(`(() => { const s = ${sortSel}; return s ? s.value : null; })()`);
            check(kept === 'blockers', at + 'a picked sort is kept when the team page is opened again: ' + JSON.stringify(kept));
            check(!(await ev(`document.documentElement.scrollWidth > innerWidth + 1`)), at + 'no sideways scroll');

            // a "for review" file on a real team: its task holds up two others, and it is the last open task of its goal's second task
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Review Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = (1).toString(16).padStart(64, '0');
                const item = { id: hex, name: 'checkout-mockup.html', media_type: 'text/html', size: 30, created_at: new Date(Date.now() - 4 * 3600000).toISOString(), task_id: 5, goal_id: 7, goal_title: 'Checkout redesign', waits_on_this: { count: 1, top_title: 'Tag\u202e batch-88', priority: 'high', closes_goal: 'Checkout redesign' }, source: 'upload', available: true, session_id: 'writer-a', produced_by: 'Frontend Dev', tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex };
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': [item]}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                    if (u.pathname === '/api/board/${team}/artifacts') return json({ project: '${team}', artifacts: !u.searchParams.has('tag') || u.searchParams.get('tag') === 'for review' ? [item] : [], has_more: false });
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.openTeamPage('${team}', {tab:'needs'}); true`);
            await waitFor(`[...document.querySelectorAll('${T} tbody tr.dt-row')].some(r => r.textContent.includes('checkout-mockup.html'))`, at + 'the for-review row', 15000);
            await waitFor(`[...document.querySelectorAll('${T} tbody tr.dt-row')].some(r => r.textContent.includes('checkout-mockup.html') && /waits? on this/.test(r.textContent))`, at + 'the review row says what waits on it', 10000).catch(() => {});
            const rv = (await rowsOf()).find(r => r.text.includes('checkout-mockup.html'));
            check(!!rv && rv.text.includes('High priority: “Tag<U+202E> batch-88” waits on this') && !rv.text.includes('\u202e'), at + 'a for-review file says the one task it holds up, a high-priority one, with its title\'s hidden character written out, not drawn: ' + (rv && rv.text));
            check(await ev(`[...document.querySelectorAll('${T} tbody tr.dt-row')].filter(tr => tr.textContent.includes('checkout-mockup.html')).some(tr => [...tr.querySelectorAll('.inbox-blocks')].some(e => e.getBoundingClientRect().width > 0 && e.offsetParent !== null && /wait/.test(e.textContent)))`), at + 'the phrase is on screen, not only in a hidden cell');
            if (w === 1280) { // the approved Inbox design (#19812): the blocker is a pill with a bolt (amber), and "Closes goal" is the green one with a flag
                const pill = await ev(`(() => { const e = [...document.querySelectorAll('${T} tbody tr.dt-row')].find(tr => tr.textContent.includes('checkout-mockup.html'))?.querySelector('.inbox-blocks'); if (!e) return null; const cs = getComputedStyle(e), b = getComputedStyle(e, '::before'); return { text: e.textContent, closes: e.classList.contains('inbox-blocks-closes'), icon: b.content, radius: cs.borderTopLeftRadius, h: Math.round(e.getBoundingClientRect().height), border: cs.borderTopWidth }; })()`);
                check(!!pill && /^Closes goal/.test(pill.text) === pill.closes && pill.icon === (pill.closes ? '"flag"' : '"bolt"') && pill.radius !== '0px' && pill.border === '1px' && pill.h <= 26, at + 'the blocker is a pill: bolt (amber) when it waits, flag and green when it closes a goal: ' + JSON.stringify(pill));
            }
            await shot(`inbox-blockers-review-${w}`);
            check(!(await ev(`document.documentElement.scrollWidth > innerWidth + 1`)), at + 'the review row: no sideways scroll');
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS Needs you says what waits on a row, blockers first, nothing invented');
})().catch(e => { console.error(e); process.exit(1); });
