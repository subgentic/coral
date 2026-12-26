// Task #29055 (goal #474's pools, the Operator's ask): the Queues sidebar has a Task pools section under Deploys, a row per pool with its team and how many agents and a badge for the ready tasks that wait;
// a pool's view has its summary, its members with their states, the tasks that wait for a free member, and Add and Remove for a named pool (not for a team's built-in pool). A phone has the pools in its strip.
// No pool, no section; a refused read leaves the page whole; nothing is read once Queues is left. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const ago = m => new Date(Date.now() - m * 60000).toISOString();
const POOLS = () => [
    { board: 'coral-go-team', id: 0, name: 'Team', builtin: true, launch_template: '', auto_launch: false, in_progress_count: 1, parked_count: 0, queued_count: 0, queued_tasks: [],
      members: [{ name: 'Dev A', state: 'working', task_id: 41, task_title: 'Pool routing' }, { name: 'Dev B', state: 'idle' }, { name: 'Dev C', state: 'sleeping' }] },
    { board: 'coral-go-team', id: 3, name: 'Backend', builtin: false, launch_template: 'Backend Dev', auto_launch: true, in_progress_count: 1, parked_count: 2, queued_count: 3,
      picked_up_count: 9, completed_count: 6, failed_count: 1,
      recent_pickups: [
          { id: 64, title: 'Fix <b>routing</b>', agent: 'Dev A', status: 'completed', picked_up_at: ago(15), completed_at: ago(3) },
          { id: 63, title: 'Retries', agent: 'Dev B', status: 'completed', outcome: 'failed', picked_up_at: ago(20) },
          { id: 62, title: 'Build', agent: 'Dev C', status: 'in_progress', picked_up_at: ago(23) },
          { id: 61, title: 'Review', agent: 'Dev D', status: 'review_pending', picked_up_at: ago(24) },
      ],
      queued_tasks: [{ id: 52, title: 'Fix the claim path', priority: 'high', goal_id: 474, goal_title: 'Pools', created_at: ago(95) }, { id: 53, title: 'Add the <b>overview</b> read', priority: 'low', created_at: ago(5) }],
      members: [{ name: 'Dev A', state: 'working', task_id: 41, task_title: 'Pool routing' }, { name: 'Dev B', state: 'idle' }, { name: 'Dev C', state: 'sleeping' }, { name: 'Dev D', state: 'offline' }] },
    { board: 'Web app', id: 9, name: 'Frontend', builtin: false, launch_template: '', auto_launch: false, in_progress_count: 0, parked_count: 0, queued_count: 0, queued_tasks: [], recent_pickups: [], picked_up_count: 0, members: [] },
];

const STUB = `(() => { const real = window.fetch.bind(window);
    window.__queuePoolPollMs = 400;
    window.__pools = ${JSON.stringify(POOLS())}; window.__poolReads = 0; window.__memberCalls = [];
    const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.origin), path = decodeURIComponent(url.pathname), method = (o.method || 'GET').toUpperCase();
        if (path === '/api/task-pools') { window.__poolReads++; if (window.__forbidden) return json({ error: 'operator_only' }, 403); return json({ pools: window.__noPools ? [] : window.__pools }); }
        const m = /^\\/api\\/board\\/([^/]+)\\/pools\\/(\\d+)\\/members(?:\\/(.+))?$/.exec(path);
        if (m && (method === 'POST' || method === 'DELETE')) {
            const pool = window.__pools.find(p => p.board === m[1] && p.id === Number(m[2])), who = method === 'POST' ? JSON.parse(o.body).member : m[3];
            window.__memberCalls.push([method, path, o.body || '']);
            if (who === 'Dev F') return json({ error: 'not_a_member', message: 'Dev F is not on this team.' }, 409);
            if (method === 'POST') pool.members.push({ name: who, state: 'idle' }); else pool.members = pool.members.filter(x => x.name !== who);
            return json({ id: pool.id });
        }
        if (/^\\/api\\/board\\/coral-go-team\\/subscribers$/.test(path)) return json(['Dev A', 'Dev B', 'Dev C', 'Dev D', 'Dev E', 'Dev F', 'Gone'].map((n, i) => ({ subscriber_id: n, is_active: n === 'Gone' ? 0 : 1, id: i })));
        if (path === '/api/resources') return json({ resources: [{ name: 'heavy', slots: 3, members: ['mac-heavy', 'mini'], description: 'Heavy runs.', holders: [], queue: [] }] });
        if (path === '/api/merges/queues') return json({ queues: [{ id: 1, name: 'Shop web' }] });
        if (path === '/api/spend-queues') return json({ queues: [] });
        return real(u, o);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-task-pools');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body h2')`, 'the Queues page', 10000); };
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    const texts = sel => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(n => n.textContent.replace(/\\s+/g, ' ').trim())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            const nav = mobile ? '#queue-tab-body > .view-list' : '#queue-nav-list';
            await open('/queue');
            // task #29339: the pool nobody is at work in (Web app, no agent) is folded under "Quiet pools" in the column; the phone's strip lists it last
            await waitFor(`document.querySelectorAll('${nav} button[data-key^="pool:"]').length === ${mobile ? 3 : 2}`, w + ': the pools listed', 10000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('${nav} button[data-key]')].map(b => b.dataset.key)`),
                ['resource:', 'resource:heavy', 'deploy:1', 'pool:coral-go-team@0', 'pool:coral-go-team@3', ...(mobile ? ['pool:Web%20app@9'] : ['group:pools-quiet'])], w + ': Task pools follow Deploys');
            const quietOpen = async () => { if (mobile) return; if ((await ev(`document.querySelector('#queue-nav-list button[data-key="group:pools-quiet"]')?.getAttribute('aria-expanded')`)) !== 'true') { await ev(`document.querySelector('#queue-nav-list .view-list-fold-row:has(button[data-key="group:pools-quiet"]) .view-list-fold').click(); true`); await waitFor(`!!document.querySelector('#queue-nav-list button[data-key="pool:Web%20app@9"]')`, 'the quiet pools unfold', 10000); } };
            if (!mobile) {
                assert.deepEqual(await texts('#queue-nav-list .view-list-title'), ['Resources', 'Deploys', 'Task pools'], 'a Task pools section under Deploys');
                assert.deepEqual(await texts('#queue-nav-list button[data-key^="pool:"] .view-list-name'), ['coral-go-team', 'Backend'], 'the team pool is named for its team, not "Team" on every row');
                assert.deepEqual(await texts('#queue-nav-list button[data-key^="pool:"] .view-list-sub'), ['Everyone on the team · 3 agents', 'coral-go-team · 3 agents · 1 offline'], 'what it is and how many agents are there (an offline seat is not one)');
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list button[data-key^="pool:"] .view-list-icon')].map(i => i.dataset.icon)`), ['groups', 'groups']);
                assert.equal(await ev(`document.querySelector('#queue-nav-list button[data-key="group:pools-quiet"]').getAttribute('aria-expanded')`), 'false', 'the quiet pools are folded');
                assert.match(await text('#queue-nav-list button[data-key="group:pools-quiet"]'), /Quiet pools.*1 with no agent at work/);
                await quietOpen();
                assert.deepEqual(await texts('#queue-nav-list button[data-key="pool:Web%20app@9"] .view-list-name, #queue-nav-list button[data-key="pool:Web%20app@9"] .view-list-sub'), ['Frontend', 'Web app · 0 agents'], 'a pool of the folded teams, with its team');
                assert.match(await text('#queue-nav-list button[data-key="pool:coral-go-team@3"]'), /3 waiting/, 'the badge: ready tasks waiting');
                assert.doesNotMatch(await text('#queue-nav-list button[data-key="pool:coral-go-team@0"]'), /waiting/, 'no badge when nothing waits');
            }
            await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(({ state }) => {
                state.liveSessions = [{ board_project: 'coral-go-team', board_subscriber_id: 'Dev A', session_id: 'pool-dev-a' }];
                return true;
            })`);
            await ev(`document.querySelector('${nav} button[data-key="pool:coral-go-team@3"]').click(); true`);
            await waitFor(`location.search === '?task_pool=coral-go-team/3' && document.querySelector('#queue-tab-body h2')?.textContent === 'Backend' && document.querySelectorAll('#queue-tab-body .queue-pool-member').length === 4`, w + ': the Backend pool', 10000);
            assert.equal(await text('#queue-tab-body > .queue-tab-desc'), 'Task pools · coral-go-team Launches agents from Backend Dev', 'the team and the auto-launch template');
            assert.deepEqual(await texts('#queue-tab-body .queue-pool-tile'), ['3Agents', '1Idle', '3Waiting', '2Parked'], 'the counts');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-pool-member')].map(li => [li.dataset.member, li.querySelector('.queue-pool-state').textContent, li.querySelector('.queue-pool-doing')?.textContent.replace(/\\s+/g, ' ').trim() || ''])`),
                [['Dev A', 'Working', '#41 Pool routing'], ['Dev B', 'Idle', ''], ['Dev C', 'Sleeping', ''], ['Dev D', 'Offline', '']], 'each member, its state, and the task a busy one is on');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-pool-waiting')].map(tr => [...tr.children].slice(0, 3).map(c => c.textContent.replace(/\\s+/g, ' ').trim()))`),
                [['#52 Fix the claim path', 'High', '#474 Pools'], ['#53 Add the <b>overview</b> read', 'Low', 'No goal']], 'the waiting tasks: id, title (as text), priority, goal');
            const history = '#queue-tab-body section[aria-labelledby="queue-pool-pickups-h"]';
            assert.equal(await text(history + ' h3'), 'Recent pickups');
            assert.equal(await text(history + ' .queue-pool-summary'), '9 picked up · 6 done · 1 failed');
            assert.deepEqual(await texts(history + ' .queue-pool-state'), ['Done', 'Failed', 'In progress', 'In review']);
            assert.equal(await text(history + ' button.queue-pool-link'), '#64');
            assert.equal(await text(history + ' .queue-pool-task'), '#64 Fix <b>routing</b>');
            assert.equal(await text(history + ' button.agent-link'), 'Dev A');
            assert.equal(await text(history + ' time'), '15 min ago');
            assert.ok(await ev(`(() => { const t = document.querySelector('#queue-pool-pickups-h ~ ul time'); return t.title === t.dateTime && !!Date.parse(t.title); })()`));
            assert.match(await text(history + ' .queue-pool-age'), /12m/);
            assert.match(await text(history), /Showing the 4 most recent of 9 picked-up tasks\./);
            const ages = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-pool-waiting .queue-pool-age time')].map(t => t.textContent)`);
            assert.ok(ages.length === 2 && ages[0] && ages[1] === '5 min ago', 'the age of each: ' + ages);
            assert.equal(await text('#queue-tab-body .queue-pool-section:nth-of-type(2) .queue-tab-note'), 'Showing the first 2 of 3 waiting tasks.');
            assert.match(await text('#queue-tab-body .queue-pool-parked'), /^2 tasks in this pool are parked or in a backlog goal: nobody is given those\. Open the team’s tasks$/);
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, w + ': no sideways page scroll');
            if (mobile) assert.equal(await ev(`getComputedStyle(document.querySelector('#queue-tab-body .queue-pool-waiting')).gridTemplateColumns.split(' ').length`), 1, '390: a waiting task is a stacked card');
            else assert.equal(new Set(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-pool-tile')].map(x => Math.round(x.getBoundingClientRect().top))`)).size, 1, '1280: four tiles in one row');
            await ev(framesJs(2));
            await shot(`pool-${w}`);

            // add: the pool's members are left out of the list, an agent who left is not offered; Add posts, the view reads again
            assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-pool-add-select option')].map(o => o.textContent)`), ['Add an agent…', 'Dev E', 'Dev F'], 'only agents of the team who are not in the pool');
            await ev(`{ const s = document.getElementById('queue-pool-add-select'); s.value = 'Dev E'; s.dispatchEvent(new Event('change', { bubbles: true })); [...document.querySelectorAll('#queue-tab-body button')].find(b => b.textContent === 'Add').click(); } true`);
            await waitFor(`document.querySelectorAll('#queue-tab-body .queue-pool-member').length === 5`, 'Dev E joins', 10000);
            assert.deepEqual(await ev(`window.__memberCalls.at(-1)`), ['POST', '/api/board/coral-go-team/pools/3/members', '{"member":"Dev E"}']);
            // a refused add says why, inline, and the view stays
            await ev(`{ const s = document.getElementById('queue-pool-add-select'); s.value = 'Dev F'; s.dispatchEvent(new Event('change', { bubbles: true })); [...document.querySelectorAll('#queue-tab-body button')].find(b => b.textContent === 'Add').click(); } true`);
            await waitFor(`document.querySelector('#queue-tab-body .queue-pool-section [role="alert"]')?.textContent === 'Dev F is not on this team.'`, 'the refusal is told', 10000);
            assert.equal(await ev(`document.querySelectorAll('#queue-tab-body .queue-pool-member').length`), 5);
            // remove
            await ev(`document.querySelector('#queue-tab-body .queue-pool-member[data-member="Dev B"] .queue-pool-remove').click(); true`);
            await waitFor(`document.querySelectorAll('#queue-tab-body .queue-pool-member').length === 4 && !document.querySelector('#queue-tab-body .queue-pool-member[data-member="Dev B"]')`, 'Dev B leaves', 10000);
            assert.deepEqual(await ev(`window.__memberCalls.at(-1)`), ['DELETE', '/api/board/coral-go-team/pools/3/members/Dev B', '']);
            assert.deepEqual(await texts('#queue-tab-body .queue-pool-tile'), ['3Agents', '1Idle', '3Waiting', '2Parked'], 'Dev E is idle, Dev B left: one idle');

            // a task's number opens the task on its team's page
            await ev(`document.querySelector('#queue-tab-body .queue-pool-waiting .queue-pool-link').click(); true`);
            await waitFor(`location.pathname.includes('/team/coral-go-team/tasks/52')`, 'the task opens', 10000);
            await ev(`window.history.back(); true`);
            await waitFor(`location.search === '?task_pool=coral-go-team/3' && !!document.querySelector('#queue-tab-body .queue-pool-tasks')`, 'Back returns to the pool', 10000);

            // the built-in Team pool: everyone, nothing to add or remove
            await ev(`document.querySelector('${nav} button[data-key="pool:coral-go-team@0"]').click(); true`);
            await waitFor(`location.search === '?task_pool=coral-go-team/0' && document.querySelector('#queue-tab-body h2')?.textContent === 'coral-go-team'`, 'the team\'s pool, named for the team', 10000);
            assert.equal(await ev(`document.querySelectorAll('#queue-tab-body .queue-pool-remove, #queue-pool-add-select').length`), 0, 'no Add or Remove for the built-in pool');
            assert.match(await text('#queue-tab-body > .queue-tab-desc'), /everyone on the team/);
            assert.match(await text('#queue-tab-body .queue-pool-section'), /This pool is everyone on the team/);

            assert.equal(await text(history + ' .queue-tab-note'), 'No tasks have been picked up from this pool yet.');
            // a pool with nobody and nothing waiting says so
            await quietOpen();
            await ev(`document.querySelector('${nav} button[data-key="pool:Web%20app@9"]').click(); true`);
            await waitFor(`location.search === '?task_pool=Web%20app/9' && document.querySelector('#queue-tab-body h2')?.textContent === 'Frontend'`, 'the empty pool', 10000);
            assert.equal(await text(history + ' .queue-tab-note'), 'No tasks have been picked up from this pool yet.');
            assert.deepEqual(await texts('#queue-tab-body .queue-pool-tile'), ['0Agents', '0Idle', '0Waiting', '0Parked']);
            assert.match(await text('#queue-tab-body'), /No agent is in this pool yet\..*No ready task is waiting in this pool\./);
            await waitFor(`document.querySelector('#queue-pool-add-select option')?.textContent === 'No other agent on the team to add'`, 'a team with no agents to add says so', 10000);

            // reload keeps the pool
            await ev(`document.querySelector('${nav} button[data-key="pool:coral-go-team@3"]').click(); true`);
            await waitFor(`location.search === '?task_pool=coral-go-team/3'`, 'Backend again', 10000);
            await Page.reload(); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`document.querySelector('#queue-tab-body h2')?.textContent === 'Backend' && document.querySelectorAll('#queue-tab-body .queue-pool-member').length === 4`, w + ': reload keeps the pool', 10000);
        }

        // polling: reads go on while Queues is on screen and stop when it is left
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await open('/queue?task_pool=coral-go-team/3');
        await waitFor(`document.querySelector('#queue-tab-body h2')?.textContent === 'Backend'`, 'the pool', 10000);
        const before = await ev(`window.__poolReads`);
        await waitFor(`window.__poolReads >= ${before + 2}`, 'the view reads on its own beat while it is on screen', 10000);
        await ev(`window.switchNavTab('agents'); true`);
        await waitFor(`document.body.dataset.navTab === 'agents'`, 'left Queues', 10000);
        await ev(`window.__beats = 0; window.__beatTimer = setInterval(() => window.__beats++, 100); true`);
        await waitFor(`window.__beats >= 3`, 'the last read has settled', 10000);
        const left = await ev(`window.__poolReads`);
        await waitFor(`window.__beats >= 19`, 'four poll beats pass', 10000);
        assert.equal(await ev(`window.__poolReads`), left, 'no read once Queues is left (four beats passed)');

        // no pool: no section, the resources read as before; a refused read leaves the page whole
        for (const flag of ['__noPools', '__forbidden']) {
            await Page.addScriptToEvaluateOnNewDocument({ source: `window.${flag} = true;` });
            await open('/queue');
            await waitFor(`document.querySelectorAll('#queue-nav-list button[data-key="deploy:1"]').length === 1 && window.__poolReads >= 1`, flag + ': the list read', 10000);
            await ev(framesJs(2));
            assert.deepEqual(await texts('#queue-nav-list .view-list-title'), ['Resources', 'Deploys'], flag + ': no Task pools section');
        }
        await open('/queue?task_pool=coral-go-team/3');
        await waitFor(`/could not be read|for the person at this computer/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'a refused read is told on the pool address', 10000);
        console.log('PASS queue_task_pools: the sidebar section, counts and badge, members and states, waiting tasks, add and remove, the built-in pool, empty, reload, polling stops off screen, none without pools, 1280 and 390');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await client.close(); }
})();
