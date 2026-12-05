// The Analytics By task and By goal tables read one page of the range's tasks (task #24405), not the whole task table: GET /api/analytics/task-costs sorts and filters on the server and answers the page
// with the totals and goals of every task of the range. A first read is one request of a few KB (it was 243 pages of 100 for 24,000 tasks, 1.5 MB and 100,000 DOM nodes).
export const PAGE = 50; // the rows a first read, and each Show more, adds
const BIGGEST = 500; // the largest page the server answers: the export reads the whole range in these

const withParams = (path, params) => {
    const out = new URLSearchParams();
    for (const [k, v] of params) if (v !== '' && v != null) out.append(k, v);
    const more = out.toString();
    return more ? path + (path.includes('?') ? '&' : '?') + more : path;
};

/** The path of one read. query is the page's range as its other reads carry it ('' or '?since=…' or '?from=…&to=…'); the Team select rides on read. filters: { assigned_to: [...], priority: [...] } (the column filters); sort: { key, dir }. */
export function taskCostsPath({ query = '', filters = {}, sort = null, limit = PAGE, offset = 0 } = {}) {
    const params = [];
    for (const a of filters.assigned_to || []) params.push(['assigned_to', a]);
    for (const p of filters.priority || []) params.push(['priority', p]);
    if (sort) params.push(...Object.entries({ sort: sort.key, order: sort.dir === 'asc' ? 'asc' : 'desc' })); // written as keys: a quoted word is read as an icon name by the icon census
    params.push(['limit', String(limit)]);
    if (offset) params.push(['offset', String(offset)]);
    return withParams('/api/analytics/task-costs' + (query || ''), params);
}

/** One page: { tasks, matching, has_more, totals, goals, filters }. read(path) is the page's own fetch (it adds the Team select); a refusal throws, so the page keeps what it shows. */
export async function readTaskCosts(read, opts) {
    const response = await read(taskCostsPath(opts));
    if (!response || !response.ok) throw new Error('Task costs unavailable');
    return response.json();
}

/** Every task of the range, for the CSV export: pages of the largest size, by id so a page boundary never repeats a row. */
export async function readAllTaskCosts(read, { query = '', filters = {} } = {}) {
    const tasks = [];
    let first = null;
    for (let offset = 0; ; offset += BIGGEST) {
        const data = await readTaskCosts(read, { query, filters, sort: { key: 'id', dir: 'asc' }, limit: BIGGEST, offset });
        first ||= data;
        tasks.push(...(data.tasks || []));
        if (!data.has_more || !(data.tasks || []).length) return { ...first, tasks };
    }
}
