// The server's GET /api/analytics/task-costs for a browser suite's stubbed fetch (task #24405): the page asks for one page of the range's tasks, sorted and filtered by the server, with the totals and goals of every
// task of the range. TASK_COSTS_STUB, evaluated in the page, defines window.__taskCostsReply(tasks, url) with the server's rules (team, since, from/to, column filters, sort, limit, offset).
const TASK_COSTS_STUB = `window.__taskCostsReply = (all, href) => {
    const sp = new URL(href, location.href).searchParams, stamp = t => t.completed_at || t.claimed_at || '';
    const since = sp.get('since') ? Date.parse(sp.get('since')) : sp.get('from') ? Date.parse(sp.get('from')) : 0, until = sp.get('to') ? Date.parse(sp.get('to')) : 0;
    const inRange = all.filter(t => (!sp.get('team') || t.board_id === sp.get('team')) && (!stamp(t) || ((!since || Date.parse(stamp(t)) >= since) && (!until || Date.parse(stamp(t)) < until))));
    const agents = sp.getAll('assigned_to'), prios = sp.getAll('priority');
    const rows = inRange.filter(t => (!agents.length || agents.includes(t.assigned_to || '')) && (!prios.length || prios.includes(t.priority || 'medium')));
    const key = sp.get('sort') || 'cost_usd', dir = sp.get('order') === 'asc' ? 1 : -1;
    const val = t => key === 'title' ? String(t.title || '').toLowerCase() : key === 'assigned_to' ? t.assigned_to || '' : key === 'status' ? t.status || '' : key === 'claimed_at' ? t.claimed_at || '' : key === 'duration' ? (t.claimed_at ? Date.parse(t.completed_at || new Date()) - Date.parse(t.claimed_at) : -1) : key === 'priority' ? ({ critical: 0, high: 1, low: 3 }[t.priority] ?? 2) : Number(t[key]) || 0;
    const sorted = rows.slice().sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * dir || (a.id - b.id) * dir);
    const limit = Number(sp.get('limit')) || 50, offset = Number(sp.get('offset')) || 0, page = sorted.slice(offset, offset + limit);
    const add = (list) => list.reduce((n, t) => { n.tasks++; for (const f of ['cost_usd', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens']) n[f] += t[f] || 0; return n; }, { tasks: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });
    const byGoal = new Map(); for (const t of inRange) { const id = t.goal_id || 0; byGoal.set(id, [...(byGoal.get(id) || []), t]); }
    const goals = [...byGoal].map(([id, list]) => ({ id, title: id ? list[0].goal_title || null : null, ...add(list) }));
    return { tasks: page, matching: rows.length, offset, limit, has_more: offset + page.length < rows.length, totals: add(inRange), goals,
        filters: { assigned_to: [...new Set(inRange.map(t => t.assigned_to || ''))].sort(), priority: [...new Set(inRange.map(t => t.priority || 'medium'))].sort() } };
};
true`;
// taskCostsReply(tasks): the same answer for a fixed list, built in the test (no query: the first page, every task of the range).
function taskCostsReply(tasks) {
    const add = list => list.reduce((n, t) => { n.tasks++; for (const f of ['cost_usd', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens']) n[f] += t[f] || 0; return n; }, { tasks: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });
    const byGoal = new Map(); for (const t of tasks) byGoal.set(t.goal_id || 0, [...(byGoal.get(t.goal_id || 0) || []), t]);
    return { tasks: tasks.slice(0, 50), matching: tasks.length, offset: 0, limit: 50, has_more: tasks.length > 50, totals: add(tasks), goals: [...byGoal].map(([id, list]) => ({ id, title: id ? list[0].goal_title || null : null, ...add(list) })),
        filters: { assigned_to: [...new Set(tasks.map(t => t.assigned_to || ''))].sort(), priority: [...new Set(tasks.map(t => t.priority || 'medium'))].sort() } };
}
module.exports = { TASK_COSTS_STUB, taskCostsReply };
