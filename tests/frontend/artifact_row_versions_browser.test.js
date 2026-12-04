// Two files named style.css (walk 14 H4, #15273): the Artifacts list says which is which and keeps each name whole. The newest of a file with versions wears "v2" (and how many came before it),
// a file with one version wears none; the file name is never cut with an ellipsis at a laptop's 125% zoom (1093 px); and the Task and Goal in Details wrap, whole, instead of reading "...".
// Through the team page's Artifacts tab; the list is stubbed in the page. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = `qa-rowv-${Date.now() % 100000}`;
const HEX1 = 'a'.repeat(64), HEX2 = 'b'.repeat(64);
const LONG_TASK = 'Make the reading list buttons bigger and give the page a cream background, then check it on a phone';
const LONG_GOAL = 'Build a small reading list web app that works offline and can be opened from the Artifacts tab';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    const stub = () => ev(`(() => { const R = window.fetch.bind(window); const j = (b) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const base = { media_type: 'text/css', size: 900, task_id: 4, task_title: ${JSON.stringify(LONG_TASK)}, goal_id: 1, goal_title: ${JSON.stringify(LONG_GOAL)}, available: true, source: 'completion', provenance: 'uploaded', produced_by: 'Lead Developer' };
        const items = [
            { ...base, tags: ['for review'], id: ${JSON.stringify(HEX1)}, name: 'style.css', created_at: new Date(Date.now() - 60000).toISOString(), uri: 'coral://artifacts/${HEX1}', file_id: 'f1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', version: 2, versions: 2, earlier_versions: 1, version_line: 'version 2 of style.css (file f1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)' },
            { ...base, id: ${JSON.stringify(HEX2)}, name: 'style.css', created_at: new Date(Date.now() - 180000).toISOString(), uri: 'coral://artifacts/${HEX2}', file_id: 'f2bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', version_line: 'version 1 of style.css (file f2bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)' }];
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); const m = String((o && o.method) || 'GET').toUpperCase();
            const drafts = window.__reviewFixtureDrafts(u, location.href); if (drafts) return j(drafts);
            if (m === 'GET' && /^\\/api\\/board\\/[^/]+\\/artifacts$/.test(url.pathname)) return j({ project: ${JSON.stringify(TEAM)}, artifacts: items, has_more: false, total: 2 });
            if (m === 'GET' && url.pathname === '/api/artifacts/${HEX1}/versions') return j([{ version: 1, digest: ${JSON.stringify(HEX2)}, at: new Date(Date.now() - 180000).toISOString(), uploader: 'Lead Developer', name: 'style.css', media_type: 'text/css' }, { version: 2, digest: ${JSON.stringify(HEX1)}, at: new Date(Date.now() - 60000).toISOString(), uploader: 'Lead Developer', name: 'style.css', media_type: 'text/css', is_latest: true }]);
            if (m === 'POST' && /^\\/api\\/board\\/[^/]+\\/artifacts\\/[0-9a-f]{64}\\/review$/.test(url.pathname)) { (window.__reviews = window.__reviews || []).push({ path: url.pathname, body: JSON.parse(o.body || '{}') }); return j({ state: 'approved', changed: true, tags: ['approved'], delivered: true, to: 'Lead Developer', review: { state: 'approved', at: new Date().toISOString() } }); }
            return R(u, o); };
        return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1093, height: 614, deviceScaleFactor: 1366 / 1093, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM); await stub();
        await openTeam(ev, waitFor, TEAM).catch(() => {});
        await goTab(ev, require('./helpers/wait').bind(ev).settle, 'Artifacts'); await waitFor(`!!window.__tp.rows() && window.__tp.rows().length >= 2`, 'both rows', 10000);
        const rows = await ev(`[...window.__tp.table().querySelectorAll('tbody tr, .ir-row')].filter(r => !r.querySelector('th')).map(r => { return { text: r.innerText.replace(/\\s+/g, ' ').trim().slice(0, 200), versions: [...r.querySelectorAll('.ir-artifact-version')].map(b => ({number:b.textContent,label:b.getAttribute('aria-label'),prefix:getComputedStyle(b,'::before').content})), cut: [...r.querySelectorAll('.dt-primary, .dt-primary *, .ir-name, .ir-name *')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow === 'ellipsis').map(e => e.className) }; })`);
        assert.deepEqual(rows.map(r=>r.versions.map(v=>[v.number,v.label,v.prefix])),[[['2','version 2','\"version \"']],[['1','version 1','\"version \"']]], 'Normal has exactly one spelled-out version value on every file');
        await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
        await ev(`document.documentElement.dataset.rowSize='compact';window.dispatchEvent(new CustomEvent('coral:row-size'));true`);
        await waitFor(`document.querySelector('.ir-artifact-version')?.closest('.ir-list')?.rowSize==='compact'`,'wide table uses Compact');
        const compact = await ev(`[...window.__tp.table().querySelectorAll('.ir-artifact-version')].map(n=>({number:n.textContent,prefix:getComputedStyle(n,'::before').content,duplicates:n.childElementCount}))`);
        assert.deepEqual(compact,[{number:'2',prefix:'\"v\"',duplicates:0},{number:'1',prefix:'\"v\"',duplicates:0}], 'Compact has exactly one v2/v1 value, without hidden duplicate labels');
        assert.ok(rows.every(r=>!/(?:version 2v2|version 1v1)/.test(r.text)), 'a row never repeats its version');
        assert.deepEqual(rows.map(r => r.cut), [[], []], 'the name "style.css" is whole on both rows (no ellipsis): ' + JSON.stringify(rows));
        await Emulation.setDeviceMetricsOverride({width:1093,height:614,deviceScaleFactor:1366/1093,mobile:false});
        await waitFor(`document.querySelector('.ir-artifact-version')?.closest('.ir-list')?.rowSize==='normal'`,'narrow pane retains Normal');
        // Details of the first row: the Task and the Goal are whole
        await ev(`[...window.__tp.table().querySelectorAll('button')].find(x => /^(?!Select).*style\\.css/.test(window.__na.name(x))).click(); true`);
        await waitFor(`!!document.querySelector('#detail-pane .details-toggle:not([hidden])')`, 'the Details button', 10000);
        await ev(`document.querySelector('#detail-pane .details-toggle').click(); true`);
        await waitFor(`document.querySelectorAll('#detail-pane .detail-facts .detail-chip').length >= 3`, 'the facts', 8000);
        const chips = await ev(`[...document.querySelectorAll('#detail-pane .detail-facts .detail-chip')].map(c => ({ text: c.textContent.trim(), cut: [c, ...c.querySelectorAll('*')].some(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible' && getComputedStyle(e).textOverflow === 'ellipsis') }))`);
        const task = chips.find(c => /^Task:/.test(c.text)), goal = chips.find(c => /^Goal:/.test(c.text)), ver = chips.find(c => /^Version:/.test(c.text));
        assert.ok(task && goal && ver, 'Task, Goal and Version are facts: ' + JSON.stringify(chips));
        for (const c of [task, goal, ver]) assert.equal(c.cut, false, 'no fact is cut with an ellipsis: ' + JSON.stringify(c));
        assert.ok(/task #4$/.test(task.text) && /#1$/.test(goal.text), 'Task and Goal say their number whole, as the shared words do (task #22609): ' + JSON.stringify([task.text, goal.text]));
        // the "2 versions" action lists v1 and v2 (#15285)
        const found = await ev(`(() => { const b = [...document.querySelectorAll('#detail-pane button, #detail-pane [role=menuitem]')].find(x => /^2 versions$/.test(x.textContent.trim())); if (!b) return false; b.click(); return true; })()`);
        assert.ok(found, 'Details has a "2 versions" action');
        await waitFor(`document.querySelectorAll('.version-list-dialog[open] .version-list-entry').length === 2`, 'the version list has v1 and v2', 8000);
        const names = await ev(`[...document.querySelectorAll('.version-list-dialog[open] .version-list-name')].map(n => n.textContent)`);
        assert.deepEqual(names, ['v1', 'v2 (newest)'], 'oldest first, the newest marked: ' + JSON.stringify(names));
        await ev(`document.querySelector('.version-list-dialog[open] .inbox-ask-buttons button').click(); true`);
        // the file view has its own Approve for a file waiting for review, on the version shown (walk 22 M7, #15329)
        const approve = await ev(`(() => { const b = [...document.querySelectorAll('#detail-pane button, #detail-pane [role=menuitem]')].find(x => /^Approve$/.test(x.textContent.trim())); if (!b) return false; b.click(); return true; })()`);
        assert.ok(approve, 'Details has Approve for a file that waits for review');
        await waitFor(`!!window.__reviews && window.__reviews.length >= 1`, 'Approve sends the decision', 8000);
        const sent = await ev(`window.__reviews[0]`);
        assert.ok(sent.path.endsWith('/artifacts/' + HEX1 + '/review') && sent.body.decision === 'approve', 'it approves the version shown: ' + JSON.stringify(sent));
        console.log('PASS two style.css rows: v2 on the newest, names whole, Task, Goal and Version whole in Details at 125%');
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
