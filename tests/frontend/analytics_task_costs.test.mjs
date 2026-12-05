// #24405: the Analytics By task and By goal tables read ONE page of the range's tasks (GET /api/analytics/task-costs), sorted and filtered by the server, not every page of the task table
// (243 reads, 1.5 MB, 100,000 DOM nodes for 24,000 tasks). This pins the reader (the path it builds, the pages the export reads) and that the dashboard no longer follows task cursors.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFileSync(path.join(here, '../../coral-go/pkg/frontend/static', f), 'utf8').replace(/\r\n/g, '\n');
const dashboard = read('cost_dashboard.js'), reader = read('analytics_cost_tasks.js'), team = read('team_page.js');

assert.ok(dashboard.includes('_readTaskCosts(sinceParam)'), 'the refresh reads one page of tasks');
assert.ok(!/api\/board\/tasks\?limit=100|next_cursor|readCostTasks/.test(dashboard + reader), 'no task cursors, no whole-table read');
assert.ok(!/fetch\('\/api\/board\/tasks'\)/.test(dashboard), 'no plain read of every task');
assert.ok(team.includes("boardFetch(team, '/tasks?counts=1')") && !team.includes("'/tasks?limit=1'"), 'the team page counts read the totals alone');

const dom = installDom({ mode: 'local' });
try {
    const { taskCostsPath, readTaskCosts, readAllTaskCosts, PAGE } = await importUi('analytics_cost_tasks');
    assert.equal(PAGE, 50);
    assert.equal(taskCostsPath(), '/api/analytics/task-costs?limit=50', 'a first read is a page of 50');
    const u = new URL(taskCostsPath({ query: '?since=2026-12-01T00%3A00%3A00Z', filters: { assigned_to: ['Dev A', 'B&C'], priority: ['high'] }, sort: { key: 'duration', dir: 'asc' }, limit: 100, offset: 50 }), 'http://x');
    assert.equal(u.pathname, '/api/analytics/task-costs');
    assert.equal(u.searchParams.get('since'), '2026-12-01T00:00:00Z', 'the range rides as the other reads carry it');
    assert.deepEqual(u.searchParams.getAll('assigned_to'), ['Dev A', 'B&C']);
    assert.equal(u.searchParams.get('priority'), 'high');
    assert.equal(u.searchParams.get('sort'), 'duration');
    assert.equal(u.searchParams.get('order'), 'asc');
    assert.equal(u.searchParams.get('limit'), '100');
    assert.equal(u.searchParams.get('offset'), '50');
    assert.ok(taskCostsPath({ query: '?from=2026-12-01&to=2026-12-03' }).startsWith('/api/analytics/task-costs?from=2026-12-01&to=2026-12-03&limit='), 'a custom range too');

    await assert.rejects(readTaskCosts(async () => new Response('', { status: 500 }), {}), /unavailable/, 'a refusal throws, so the page keeps its rows');
    assert.equal((await readTaskCosts(async () => Response.json({ tasks: [{ id: 1 }], matching: 1 }), {})).matching, 1);

    const paths = [];
    const all = await readAllTaskCosts(async p => {
        paths.push(p);
        const offset = Number(new URL(p, 'http://x').searchParams.get('offset') || 0);
        return Response.json({ tasks: Array.from({ length: offset >= 500 ? 3 : 500 }, (_, i) => ({ id: offset + i })), has_more: offset < 500, totals: { cost_usd: 7 } });
    });
    assert.equal(all.tasks.length, 503, 'the export reads every page of the range');
    assert.equal(paths.length, 2);
    assert.ok(paths.every(p => p.includes('sort=id') && p.includes('order=asc') && p.includes('limit=500')), 'by id, the largest page');
    assert.equal(all.totals.cost_usd, 7);
    console.log('analytics_task_costs: ok');
} finally { dom.close?.(); }
