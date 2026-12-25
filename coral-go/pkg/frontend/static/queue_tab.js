/* The Queue tab (#16030, the Operator's ask of 2026-11-13): the resource queue of this computer or of a linked one, in its own tab. The picker lists this computer and each connected server, as Analytics'
 * does; a linked computer's queue is read through the hub's own link (GET /api/remote/<id>/api/resources), read-only (Move and Kick stay this computer's), and a computer that does not answer keeps
 * the last queue read from it with when it was read and when it was last seen, never an empty queue. The table is the one the Automations folder had (automations_queue.js). Everything is built with
 * the DOM and textContent: agent names and notes are written by agents. */
import { markHidden } from './visible_marks.js';
import { whenText } from './when_text.js';
import { note } from './nav.js';
import { state } from './state.js';
import { importOnce } from './import_once.js';
const { keepPlace } = await importOnce('./keep_place.js');
import { formatLastSeen } from './server_status.js';
import { loadStyles } from './lazy_styles.js';
import { isCloud, apiRead, LOCAL_SERVER } from './server_base.js';
import { pollEvery } from './overload.js';
import { isPhoneLayout } from './phone_layout.js';
const { poolNavItems, queryOfKey, keyOfQuery } = await importOnce('./task_pools_data.js'); // the Task pools' addresses and sidebar rows (task #29055): pure, the view itself loads with the tab
const { docsButton } = await importOnce('./docs_link.js'); // loaded once (it registers its action), like the other lazy parts
import { repaintPhoneBarSearch } from './phone_bar.js';
const VL = await importOnce('./view_list.js'); // the left navbar: the same list Automations, Skills and the Inbox draw (#18719)
const AQ = await importOnce('./automations_queue.js');
const { machineChoices, machineLabel, machineOnline } = await importOnce('./analytics_machine.js');
const V = await importOnce('./analytics_viz.js');
const FM = await importOnce('./filter_menu.js');
await loadStyles('queue_tab.css'); // the page's rules load with the tab, not at start (#18093: it had none)
const { el } = V;
const I = await importOnce('./analytics_info.js'); // a view's caption behind an (i) after its title, as Analytics has it (task #24527)
const AQV = await importOnce('./analytics_queue.js'); // the Spread panel's words are the Analytics view's (task #24213)

let view = 'resource', drawnView = ''; // Queues (task #24835, spec #24830 slice 1): a resource's own view, a Deploys queue's, a Spend queue's or a Task pool's
let resName = '', resTab = 'slots', deployId = ''; // the resource picked ('' is the first), its tab (Slots and line, or Spread across computers), the Deploys queue picked ('' is the first)
let merges = null, mergesLoading = false;
let deploys = null, deploysAsked = false; // the Deploys queues the sidebar lists (GET /api/merges/queues): null until read
let spendView = null, spendLoading = false, spendName = ''; // the Spend queues (task #24844): their view loads with the tab, for the sidebar's Spend section; the queue picked ('' is the first)
let poolsView = null, poolsLoading = false, poolPick = ''; // the Task pools (task #29055): their view loads with the tab, for the sidebar's Task pools section; the pool picked ('' is the first), by its key (queue_task_pools.js)
let chosen = 'local', active = false, wired = false, drawn = '', query = '', sideNav = null;
let hist = null, histAsked = false;
let spread = null, spreadAt = 0, spreadAsked = false; // this computer's spread report (GET /api/resources/spread): the last 4 hours, read at most every 30 s while the tab is open
/** History tab (task #29058): its module loads when the tab is first picked; it reads the runs itself, when shown and on Refresh, and asks for a redraw when they arrive. */
function historyView() {
    if (hist || histAsked) return hist;
    histAsked = true;
    importOnce('./queue_history.js').then(m => { hist = m.createHistory(() => { if (active) drawQueueTab(); }); if (active) drawQueueTab(); }, () => { histAsked = false; });
    return null;
}
async function readSpread() {
    if (!active || view !== 'resource' || resTab !== 'spread' || current() !== 'local' || document.hidden || spreadAsked || Date.now() - spreadAt < 30000) return;
    spreadAsked = true;
    try {
        const next = await apiRead('/api/resource-spread?since=4h', { server: LOCAL_SERVER, cache: 'no-store' });
        spreadAt = Date.now();
        if (JSON.stringify(next) !== JSON.stringify(spread)) { spread = next; if (active) drawQueueTab(); }
    } catch { spreadAt = Date.now(); } finally { spreadAsked = false; }
}
/** The Deploys queues for the sidebar: their names, read once each time the tab opens. On the Hub, or when the read fails, the section has its one Merges row (which says why). */
async function readDeploys() {
    if (isCloud()) { if (!deploys) { deploys = []; if (active) drawQueueTab(); } return; }
    if (deploysAsked) return;
    deploysAsked = true;
    try {
        const raw = await apiRead('/api/merges/queues', { server: LOCAL_SERVER, cache: 'no-store' });
        const next = raw ? (raw.queues || []).map(q => ({ id: String(q.id), name: String(q.name || ''), stages: (q.definition?.stage_list || []).length || 3 })) : []; // a queue with no list of its own has the three of Merges
        if (JSON.stringify(next) !== JSON.stringify(deploys)) { deploys = next; if (active) drawQueueTab(); }
    } catch { if (!deploys) { deploys = []; if (active) drawQueueTab(); } } finally { deploysAsked = false; }
}
const body = () => document.getElementById('queue-tab-body');
const choices = () => (isCloud() ? machineChoices().filter(id => id !== 'local') : ['local', ...machineChoices().filter(id => id !== 'local')]); // in the Hub there is no "This computer": only the linked ones (#19568)
const current = () => (choices().includes(chosen) ? chosen : (choices()[0] || 'local'));
const ageWords = at => { const s = Math.max(0, Math.round((Date.now() - at) / 1000)); return s < 60 ? 'just now' : formatLastSeen(new Date(at).toISOString()); };

/** The line under the picker for a linked computer: read-only, and what is known when it does not answer. */
function statusLines(id) {
    if (id === 'local') return [];
    const out = [];
    const server = (state.servers || []).find(s => s && s.id === id) || {};
    const bad = AQ.queueUnavailable();
    if (bad) {
        out.push(`${machineLabel(id)}: ${bad}`);
        if (server.last_seen) out.push(`Last seen ${formatLastSeen(server.last_seen)}.`);
        if (resTab === 'slots' && AQ.queueLoaded() && AQ.queueReadAt()) out.push(`The queue shown is the last one read, ${ageWords(AQ.queueReadAt())}.`);
    } else if (!machineOnline(id)) {
        out.push(`${machineLabel(id)} is offline${server.last_seen ? `, last seen ${formatLastSeen(server.last_seen)}` : ''}.`);
        if (resTab === 'slots' && AQ.queueLoaded() && AQ.queueReadAt()) out.push(`The queue shown is the last one read, ${ageWords(AQ.queueReadAt())}.`);
    }
    out.push(`This is ${!id || id === 'local' ? 'this computer' : machineLabel(id)}'s queue, read only: move or remove an entry in that computer's own Coral.`);
    return out;
}

/** The resource shown: the one picked while it exists, else (for an old Spread address) the first pool or the first resource; '' is All resources, the one table of every resource (task #24936). */
function shownResource() {
    const list = AQ.queueResources();
    if (resName && list.some(r => r.name === resName)) return resName;
    if (resTab === 'spread') { const pool = list.find(r => (r.members || []).length); return pool?.name || list[0]?.name || ''; }
    return '';
}
/** The Deploys queue shown: the one picked while it is listed, else the one Merges read, else the first. */
function shownDeploy() {
    const ids = (deploys || []).map(q => q.id);
    if (deployId && ids.includes(deployId)) return deployId;
    const read = merges?.queueId();
    return read && ids.includes(read) ? read : ids[0] || ''; // '' is the section's one Merges row (no queue listed)
}
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** What a resource is, in the few words under its name: a pool and how many computers, or its slots. */
const resourceKind = r => ((r.members || []).length ? `Pool · ${r.members.length === 1 ? '1 computer' : `${r.members.length} computers`}` : plural(r.slots || 0, 'slot'));
/** The Spend queue shown: the one picked while it is listed, else the first. */
function shownSpend() {
    const names = (spendView?.list() || []).map(q => q.name);
    return spendName && names.includes(spendName) ? spendName : names[0] || spendName;
}
/** The Task pool shown: the one picked while it is listed, else the first. */
function shownPool() { return poolPick && poolsView?.has(poolPick) ? poolPick : poolsView?.first() || poolPick; }
const OTHER = '/other'; // the group of the resources in no pool: a key no resource name can be (names are letters, digits, dot, dash and underscore)
const POOLS_QUIET = 'pools-quiet'; // the fold of the Task pools nobody is at work in (task #29339)
let resGroup = ''; const folds = new Map(); // the group the open resource was picked from (a computer in two pools is listed under each); a group folded or unfolded by hand: its key and whether it is open
/** The sidebar's groups (task #24956): each pool with the resources that are its computers, then Other for every resource in no pool; null when no resource is a pool (the list stays flat). */
function resourceGroups(list) {
    const pools = list.filter(r => (r.members || []).length);
    if (!pools.length) return null;
    const byName = new Map(list.map(r => [r.name, r])), inPool = new Set(pools.flatMap(p => p.members));
    const kidsOf = p => p.members.map(m => byName.get(m)).filter(r => r && !(r.members || []).length);
    return [...pools.map(p => ({ key: p.name, pool: p, kids: kidsOf(p) })), { key: OTHER, kids: list.filter(r => !(r.members || []).length && !inPool.has(r.name)) }].filter(g => g.pool || g.kids.length);
}
/** The group the shown resource is in: the pool itself, the pool it was picked from, else the first pool that has it, else Other; '' for All resources. */
function shownGroup(groups, name) {
    if (!groups || !name) return '';
    const holds = g => g.key === name || g.kids.some(r => r.name === name);
    return (groups.find(g => g.key === resGroup && holds(g)) || groups.find(holds))?.key || '';
}
const groupOpen = (key, here) => (folds.has(key) ? folds.get(key) : key === here); // the open resource's group is unfolded until folded by hand
/** A resource's row under a pool says which pool (resource:mini/cdp-pool): the same computer under go-pool is another row. */
const childKey = (name, group) => `resource:${name}${group && group !== OTHER && group !== name ? `/${group}` : ''}`;
const currentKey = () => { if (view === 'pools') return `pool:${shownPool()}`; if (view === 'deploy') return `deploy:${shownDeploy()}`; if (view === 'spend') return `spend:${shownSpend()}`; const name = shownResource(); return childKey(name, shownGroup(resourceGroups(AQ.queueResources()), name)); };
const waitingIn = rs => new Set(rs.flatMap(r => (r.queue || []).map(e => e.id))).size; // each entry once: it is on the line of every name that shares its slots (task #29014)
const resItem = (r, key = `resource:${r.name}`, more = {}) => { const waiting = (r.queue || []).length; return { key, label: r.name, sub: resourceKind(r), icon: (r.members || []).length ? 'device_hub' : 'queue', ...(waiting ? { count: `${waiting} waiting`, words: `${resourceKind(r)}, ${waiting} waiting` } : { words: resourceKind(r) }), ...more }; };
/** The Task pools rows (task #29339): the pools in use, then a "Quiet pools" head that folds the ones nobody is at work in (it opens by itself when the shown pool is one of them). */
const quietPoolsOpen = quiet => (folds.has(POOLS_QUIET) ? folds.get(POOLS_QUIET) : quiet.some(r => r.key === currentKey()));
function poolRows(pools) {
    const quiet = pools.filter(r => r.quiet);
    if (!quiet.length) return pools;
    const open = quietPoolsOpen(quiet);
    const sub = `${plural(quiet.length, 'pool')}, no agent at work`;
    return [...pools.filter(r => !r.quiet), { key: `group:${POOLS_QUIET}`, label: 'Quiet pools', sub, icon: 'folder', fold: open ? 'open' : 'shut', foldKey: POOLS_QUIET, words: sub }, ...(open ? quiet.map(r => ({ ...r, level: 1 })) : [])];
}
const otherItem = (g, fold) => { const waiting = waitingIn(g.kids), sub = `${plural(g.kids.length, 'resource')}, in no pool`; return { key: `group:${OTHER}`, label: 'Other', sub, icon: 'folder', fold, foldKey: OTHER, ...(waiting ? { count: `${waiting} waiting`, words: `${sub}, ${waiting} waiting` } : { words: sub }) }; };
/** The sidebar: Resources (All resources, then each pool folded with its computers under it, then Other; task #24956) Deploys (each merge queue) and Spend (each spend queue, task #24844; the section is there once a budget exists). */
function navSpec() {
    const list = AQ.queueResources();
    const waitingAll = waitingIn(list);
    const all = { key: 'resource:', label: 'All resources', icon: 'view_list', ...(list.length ? { sub: plural(list.length, 'resource') } : {}), ...(waitingAll ? { count: `${waitingAll} waiting`, words: `${plural(list.length, 'resource')}, ${waitingAll} waiting` } : list.length ? { words: plural(list.length, 'resource') } : {}) }; // the Operator's global view first (task #24936)
    const groups = resourceGroups(list), here = shownGroup(groups, shownResource());
    const res = [all];
    if (!groups) res.push(...list.map(r => resItem(r)));
    else for (const g of groups) {
        const open = groupOpen(g.key, here), fold = open ? 'open' : 'shut';
        res.push(g.pool ? resItem(g.pool, undefined, { fold, foldKey: g.key }) : otherItem(g, fold));
        if (open) res.push(...g.kids.map(r => resItem(r, childKey(r.name, g.key), { level: 1 })));
    }
    const dep = deploys === null ? [] : deploys.length ? deploys.map(q => { const n = q.id === merges?.queueId() ? merges.pendingCount() : undefined; const st = `${q.stages || 3} stages`; return { key: `deploy:${q.id}`, label: markHidden(q.name, { strict: true }), sub: st, icon: 'commit', ...(n ? { count: `${n} waiting`, words: `${st}, ${n} waiting` } : { words: st }) }; })
        : [{ key: 'deploy:', label: 'Merges', icon: 'commit' }]; // no merge queue yet, or the Hub: its view says why
    const pools = poolsView ? poolsView.navItems(poolsView.list()) : []; // Task pools sit under Deploys (task #29055)
    const spend = spendView ? spendView.navItems(spendView.list()) : [];
    return { sections: [{ title: 'Resources', items: res }, ...(dep.length ? [{ title: 'Deploys', items: dep }] : []), ...(pools.length ? [{ title: 'Task pools', items: poolRows(pools) }] : []), ...(spend.length ? [{ title: 'Spend', items: spend }] : [])], current: currentKey(), rail: [all, ...list.map(r => resItem(r)), ...dep, ...pools, ...spend], groups, here, dep, pools, spend };
}
/** The phone's strips (task #24956): the groups in the first, and the open group's computers in a second under it ("Whole pool" first). */
function phoneStrips(spec) {
    const { groups, dep } = spec, spend = spec.spend || [], pools = spec.pools || [], all = spec.sections[0].items[0], here = view === 'resource' ? spec.here : ''; // a Deploys or Spend view marks its own chip, not the last resource's group
    if (!groups) return [VL.build({ id: 'queue-views-page', label: 'Queues', sections: [{ items: spec.sections.flatMap(s => s.items) }], current: spec.current, onPick: pickView, tabs: true })];
    const heads = groups.map(g => ({ ...(g.pool ? resItem(g.pool, undefined, { fold: 'shut' }) : otherItem(g, 'shut')), count: undefined })); // a group's chip is its name and chevron, as the mock has it: All resources and the open one fit side by side (who waits is still in its spoken name)
    const top = VL.build({ id: 'queue-views-page', label: 'Queues', sections: [{ items: [all, ...heads, ...dep, ...pools, ...spend] }], current: here ? (here === OTHER ? `group:${OTHER}` : `resource:${here}`) : spec.current, onPick: pickView, tabs: true, pinFirst: true }); // All resources stays in view, as the mock has it
    const g = groups.find(x => x.key === here);
    if (!g) return [top];
    const kids = [...(g.pool ? [{ key: `resource:${g.key}`, label: 'Whole pool', words: resourceKind(g.pool) }] : []), ...g.kids.map(r => resItem(r, childKey(r.name, g.key)))];
    const sub = VL.build({ id: 'queue-views-sub', label: g.pool ? `${g.key}: the pool and its computers` : 'Resources in no pool', sections: [{ items: kids }], current: spec.current, onPick: pickView, tabs: true });
    sub.classList.add('queue-views-sub');
    return [top, sub];
}
function foldGroup(key, open) { folds.set(key, open); drawNav(); }
function pickView(key) {
    const [kind, ...rest] = String(key).split(':'), name = rest.join(':');
    if (kind === 'group' && name === POOLS_QUIET) { foldGroup(POOLS_QUIET, !quietPoolsOpen(poolsView ? poolsView.navItems(poolsView.list()).filter(r => r.quiet) : [])); return; }
    if (kind === 'group') { // Other: the column folds it; the phone's chip opens its first resource
        const groups = resourceGroups(AQ.queueResources()), g = groups?.find(x => x.key === name);
        if (!isPhoneLayout()) { foldGroup(name, !groupOpen(name, shownGroup(groups, shownResource()))); return; }
        if (!g?.kids.length) return;
        view = 'resource'; resName = g.kids[0].name; resGroup = name; resTab = 'slots'; stopMergesClock();
    }
    else if (kind === 'deploy') { view = 'deploy'; deployId = name; loadMerges(); }
    else if (kind === 'spend') { view = 'spend'; spendName = name; stopMergesClock(); loadSpend(); }
    else if (kind === 'pool') { view = 'pools'; poolPick = name; stopMergesClock(); loadPools(); } // a Task pool (task #29055)
    else { const [res, group = ''] = name.split('/'); view = 'resource'; resName = res; resGroup = group || res; resTab = 'slots'; stopMergesClock(); } // another resource opens on its slots and line
    if (view === 'resource') folds.delete(shownGroup(resourceGroups(AQ.queueResources()), shownResource())); // the group of what was picked is unfolded, even if it was folded by hand
    note({ view: 'queue', query: queryNow() });
    drawQueueTab();
}
/** The address of what is shown: ?resource=NAME[&tab=spread] or ?deploy=ID (task #24835); the old ?view=spread and ?view=merges still open (showQueueTab). */
function queryNow() {
    if (view === 'pools') return poolsView ? (shownPool() ? queryOfKey(shownPool()) : '') : (poolPick ? queryOfKey(poolPick) : '');
    if (view === 'deploy') { const id = shownDeploy(); return id ? `?deploy=${encodeURIComponent(id)}` : '?view=deploys'; }
    if (view === 'spend') { const n = shownSpend(); return n ? `?spend=${encodeURIComponent(n)}` : ''; }
    const name = shownResource(), p = new URLSearchParams();
    if (name) p.set('resource', name);
    if (resTab !== 'slots') p.set('tab', resTab);
    const q = p.toString(); return q ? `?${q}` : '';
}
function pickTab(tab) {
    if (tab === resTab) return;
    resTab = tab; resName = shownResource(); hist?.stale(); // each time the History tab is picked it reads again
    note({ view: 'queue', query: queryNow() });
    drawQueueTab();
    document.getElementById(`queue-res-tab-${tab}`)?.focus({ preventScroll: true });
}
let mergesTimer = 0;
function stopMergesClock() { clearInterval(mergesTimer); mergesTimer = 0; }
function mergesClock() { // Poll only while a Deploys queue is shown; hidden browser tabs wait until they are visible again.
    if (mergesTimer) return;
    mergesTimer = pollEvery(() => { if (active && view === 'deploy') merges?.refresh(); }, 30000);
}
/** The Task pools view (queue_task_pools.js): loaded with the tab, since the sidebar lists the pools on every view. */
function loadPools() {
    if (poolsView) { poolsView.resume(); return; }
    if (poolsLoading) return;
    poolsLoading = true;
    importOnce('./queue_task_pools.js').then(m => {
        const v = m.createTaskPoolsView(); v.navItems = poolNavItems; poolsView = v;
        v.start(() => { if (!active) return; if (view === 'pools') drawQueueTab(); else { drawQueueTab(); drawNav(); } }, () => active);
        if (!active) v.pause(); // left Queues before the view loaded: no reads behind another tab
    }).catch(() => { poolsLoading = false; if (view === 'pools') body()?.replaceChildren(emptyState('Task pools could not be loaded.', 'Select another view, then a pool to try again.')); });
}
/** The Spend view (queue_spend.js): loaded with the tab, since the sidebar lists the spend queues on every view. */
function loadSpend() {
    if (spendView) { spendView.resume(); if (view === 'spend') spendView.show(shownSpend()); return; }
    if (spendLoading) return;
    spendLoading = true;
    importOnce('./queue_spend.js').then(m => {
        const v = m.createSpendView(); v.navItems = m.spendNavItems; spendView = v;
        v.start(() => { if (!active) return; if (view === 'spend') { if (spendName === '' && v.first()) v.show(shownSpend()); drawQueueTab(); } else { drawQueueTab(); drawNav(); } }, () => active && view === 'spend');
        if (!active) v.pause(); // left Queues before the view loaded: no reads behind another tab
        else if (view === 'spend') v.show(shownSpend());
    }).catch(() => { spendLoading = false; if (view === 'spend') body()?.replaceChildren(emptyState('Spend could not be loaded.', 'Select another view, then the budget to try again.')); });
}
function loadMerges() {
    mergesClock();
    if (merges) { if (!merges.show(deployId)) merges.refresh(); return; } // another queue: read it; the same one opened again: read again, quietly (task #24826)
    if (mergesLoading) return;
    mergesLoading = true;
    createMergesView().then(m => { merges = m; m.start(() => { if (active && view === 'deploy') drawQueueTab(); else if (active) drawNav(); }, deployId); }).catch(() => { mergesLoading = false; if (view === 'deploy') body()?.replaceChildren(emptyState('Merges could not be loaded.', 'Select another view, then Merges to try again.')); });
}
const matches = r => !query || [r.agent, r.resource, r.note, r.project, r.goal_title, r.member, r.task ? `#${r.task}` : '', r.state === 'free' ? 'free' : r.state].join(' ').toLowerCase().includes(query);
function drawNav() {
    const list = document.getElementById('queue-nav-list'); if (!list) return;
    const spec = navSpec();
    if (sideNav && list.contains(sideNav)) VL.update(sideNav, spec);
    else { sideNav = VL.build({ id: 'queue-views', label: 'Queues', ...spec, onPick: pickView, onFold: foldGroup }); list.replaceChildren(sideNav); }
    importOnce('./sidebar_folder_rail.js').then(m => m.drawFolderRail('queue', 'Queues', spec.rail, spec.current.replace(/\/.*$/, ''), pickView)).catch(() => {}); // the collapsed rail's icons
}
const scroller = node => { for (let n = node; n; n = n.parentElement) { if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) return n; } return document.scrollingElement || document.documentElement; };
const emptyState = (line, hint) => { const box = el('div', 'empty-state'); box.setAttribute('role', 'status'); box.append(el('p', 'empty-state-line', line)); if (hint) box.append(el('p', 'empty-state-hint', hint)); return box; };
const NOTHING = ['Nothing is waiting for a computer', 'When an agent needs a shared computer, it lines up here: who holds it, who waits, and for how long. An Orchestrator defines a resource with coral-board resource.'];
/** A view's title row: the title at the left, the Docs button at the right (task #24946; Resources and each resource open the resource queue's page, a Deploys queue the Merges view's). */
const titleRow = (title, topic) => { const row = el('div', 'queue-tab-head'); row.append(title, docsButton(topic)); return row; };
const RES_TABS = [['slots', 'Slots and line'], ['history', 'History'], ['spread', 'Spread across computers']];
/** A resource's tabs (the spec's mock 1): Slots and line, and Spread across computers, which was its own sidebar entry. Left and Right move between them. */
function resourceTabs(name) {
    const tabs = RES_TABS.filter(([key]) => name || key !== 'spread'); // All resources has no Spread: it is one pool's report
    const strip = el('div', 'tabs queue-res-tabs'); strip.setAttribute('role', 'tablist'); strip.setAttribute('aria-label', name ? `${name}: views` : 'Resource views');
    for (const [key, label] of tabs) {
        const b = el('button', 'tab queue-res-tab', label); b.type = 'button'; b.id = `queue-res-tab-${key}`; b.dataset.tab = key;
        b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(resTab === key)); b.setAttribute('aria-controls', 'queue-res-panel'); b.tabIndex = resTab === key ? 0 : -1;
        if (resTab === key) b.classList.add('active');
        b.addEventListener('click', () => pickTab(key));
        b.addEventListener('keydown', e => { if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return; e.preventDefault(); const i = tabs.findIndex(t => t[0] === key), n = tabs.length; pickTab(tabs[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n][0]); });
        strip.append(b);
    }
    return strip;
}

// what the Spend rows show (name, budgets, waiting): a phone's chip strip is part of every view's page, so a spend list read after the page was drawn draws it again
const spendSig = () => [(spendView?.list() || []).map(q => [q.name, (q.budgets || []).length, (q.held || []).length]), (poolsView?.list() || []).map(p => [p.board, p.id, p.name, (p.members || []).length, p.queued_count || 0])]; // and the pools the sidebar lists (task #29055)
export function drawQueueTab() {
    const host = body(); if (!host) return;
    // Spread has no search filter; hide the sidebar row and refresh its phone mirror.
    const noSearch = view === 'resource' && (resTab === 'spread' || resTab === 'history');
    const search = document.getElementById('queue-search')?.closest('.sidebar-search');
    if (search && search.hidden !== noSearch) { search.hidden = noSearch; repaintPhoneBarSearch(); }
    const id = current(); if (id !== AQ.queueMachine()) AQ.setQueueMachine(id);
    const parts = [];
    if (isPhoneLayout()) parts.push(...phoneStrips(navSpec())); // a phone has no sidebar: the queues are a strip of chips at the top of the page, which names the one open
    if (view === 'pools') {
        const key = shownPool();
        const sig = JSON.stringify(['pools', poolsView ? poolsView.version() : -1, key, isPhoneLayout(), currentKey()]);
        if (sig !== drawn || drawnView !== 'pools' || !host.firstChild) {
            const page = document.createDocumentFragment();
            if (poolsView) poolsView.draw(page, key); else page.append(el('h2', 'queue-tab-title', 'Task pools'), emptyState('Loading task pools…'));
            const keepSel = document.activeElement?.id === 'queue-pool-add-select' ? document.activeElement.id : '';
            const box = scroller(host), top = box.scrollTop;
            host.replaceChildren(...parts, page); box.scrollTop = top;
            if (keepSel) document.getElementById(keepSel)?.focus({ preventScroll: true });
            drawn = sig; drawnView = 'pools';
        }
        drawNav(); return;
    }
    if (view === 'spend') {
        const n = shownSpend();
        const sig = JSON.stringify(['spend', spendView ? spendView.version() : -1, n, isPhoneLayout(), currentKey()]);
        if (sig !== drawn || drawnView !== 'spend' || !host.firstChild) {
            const page = document.createDocumentFragment(); // the title and its words are the body's own children, as a resource's are
            if (spendView) spendView.draw(page, n); else page.append(el('h2', 'queue-tab-title', 'Spend'), emptyState('Loading Spend…'));
            const keep = document.activeElement?.closest?.('.queue-spend-tabs') ? document.activeElement.id : '';
            const box = scroller(host), top = box.scrollTop;
            host.replaceChildren(...parts, page); box.scrollTop = top;
            if (keep) document.getElementById(keep)?.focus({ preventScroll: true });
            drawn = sig; drawnView = 'spend';
        }
        drawNav(); return;
    }
    if (view === 'deploy') {
        const title = el('h2', 'queue-tab-title', merges?.viewName() || 'Merges');
        title.append(el('span', 'queue-experimental', 'Experimental'));
        parts.push(titleRow(title, 'merges-view'));
        // drawn again only when Merges itself changed (a read, a filter, a fold) or the search or layout did: the resource queue's 5 s poll and 30 s clock left the list
        // where the person had scrolled it, and its open details open (task #24656: the list was built anew under them and jumped up)
        const sig = JSON.stringify(['merges', merges ? merges.version() : -1, query, isPhoneLayout(), deploys, spendSig(), currentKey()]);
        if (sig !== drawn || drawnView !== 'deploy' || !host.firstChild) {
            const panel = el('div', 'queue-merges');
            if (merges) merges.draw(panel, query); else panel.append(emptyState('Loading Merges…'));
            const box = scroller(host), top = box.scrollTop;
            host.replaceChildren(...parts, panel); box.scrollTop = top;
            drawn = sig; drawnView = 'deploy';
        }
        drawNav(); return;
    }
    const name = shownResource(), res = AQ.queueResources().find(r => r.name === name);
    // A resource's own how-to is behind an (i) after its name, the Analytics caption (the Operator, task #24936: "Put this info behind an info icon"); the line under the name says what it is, in one line.
    const infoKey = res?.description ? `queue-resource:${name}` : null;
    if (infoKey) I.addInfo(infoKey, [res.description]);
    parts.push(titleRow(infoKey ? I.titled('h2', 'queue-tab-title', name, infoKey) : el('h2', 'queue-tab-title', name || 'All resources'), 'resource-queue')); // the Docs button at the right (task #24946)
    if (res) parts.push(el('p', 'queue-tab-desc', `Resources · ${resourceKind(res)}${res.machine ? ` on ${res.machine}` : ''}`));
    parts.push(resourceTabs(name));
    if (choices().length > 1) {
        const bar = el('div', 'queue-tab-bar');
        bar.append(FM.filterMenu('queue-computer', { name: 'Computer', items: choices().map(c => ({ key: c, label: machineLabel(c) + (machineOnline(c) ? '' : ' (offline)') })), current: id, onPick: v => { chosen = v; drawQueueTab(); } })); // the one filter control (task #24554)
        parts.push(bar);
    }
    for (const line of statusLines(id)) { const p = el('p', 'queue-tab-note', line); if (id !== 'local' && AQ.queueUnavailable()) p.setAttribute('role', 'status'); parts.push(p); }
    const all = AQ.queueItems(name), mine = all.filter(r => !name || r.resource === name), rows = mine.filter(matches);
    const spec = AQ.queueTable(rows, !!query, name ? {} : { openHref: n => `?resource=${encodeURIComponent(n)}` }); // All resources: a resource's heading opens its own view
    // drawn again only when what is shown changed (the table's own signature, the lines, the picker): a row menu or a focused button is not taken away by a poll that found nothing new
    if (resTab === 'spread' && id === 'local') readSpread();
    const histNow = resTab === 'history' ? historyView() : null; histNow?.read(name, id);
    const sig = JSON.stringify([view, resTab, name, res?.description, spread, id, choices().map(c => [c, machineLabel(c), machineOnline(c)]), statusLines(id), spec.contentSignature, histNow?.sig() ?? 0, query, isPhoneLayout(), all.length, deploys, spendSig()]);
    if (sig === drawn && host.firstChild) { AQ.updateQueueClocks(host, rows); return; }
    const drawnAs = `${view}:${resTab}:${name}`;
    if (drawnAs === drawnView && document.querySelector('#queue-tab-body .dt-mail-menu:not([hidden])')) return; // a phone's row menu is open: the next change draws it
    const panel = el('div', 'queue-res-panel'); panel.id = 'queue-res-panel';
    panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', `queue-res-tab-${resTab}`);
    if (resTab === 'history') {
        panel.append(histNow ? histNow.panel(name, id === 'local' ? '' : machineLabel(id)) : emptyState('Loading history…'));
    } else if (resTab === 'slots' || !name) {
        if (!rows.length && !AQ.queueUnavailable()) panel.append(emptyState(...(!all.length && AQ.queueLoaded() ? NOTHING : [spec.empty.line, spec.empty.hint]))); // no entry: the page says why (a search that matches none, a queue not read yet, nothing defined)
        else { const wrap = el('div', 'queue-tab-table'); wrap.dataset.machine = id; wrap.append(spec.node()); panel.append(wrap); }
    } else {
        const sm = id === 'local' ? AQV.spreadModel(spread) : null; // a linked computer's queue is read through the Hub, read only: its spread is that computer's own Coral
        const head = I.titled('h3', 'queue-spread-title', 'Spread across computers'); // its caption is behind the (i), the words Analytics has for the same panel (task #24527)
        head.querySelector('span').id = 'queue-spread-h';
        panel.append(head);
        if (sm && sm.rows.length) { // the same numbers as Analytics' panel, laid out with this tab's own rules (the Analytics card styles do not load here)
            const sec = el('section', 'queue-spread');
            sec.setAttribute('aria-labelledby', 'queue-spread-h');
            const lines = el('ul', 'queue-spread-lines');
            for (const l of sm.lines) lines.append(el('li', l.ok ? 'queue-spread-met' : 'queue-spread-not', (l.ok ? 'Met: ' : 'Not met: ') + l.text));
            sec.append(V.plainTable(['Computer', 'Slots held now', 'Runs, 4 h', 'Test commands'], sm.rows, { right: [1, 2], label: 'Spread across computers' }), lines);
            panel.append(sec);
        } else panel.append(emptyState(id === 'local' ? (sm ? 'No computers in this report' : 'No spread report is available') : `Open ${machineLabel(id)}’s Coral to see its spread across computers.`));
    }
    parts.push(panel);
    // a table drawn again under a Kick waiting for its second press would take the press away: keep the one on screen
    if (drawnAs === drawnView && document.querySelector('#queue-tab-body .queue-sure')) return;
    const keep = document.activeElement?.closest?.('.queue-res-tabs') ? document.activeElement.id : '';
    const replace = () => {
        drawn = sig; drawnView = drawnAs;
        host.replaceChildren(...parts);
        if (keep) document.getElementById(keep)?.focus({ preventScroll: true });
        drawNav();
    };
    // Polls retain the row being read; choosing another resource starts its own view.
    if (drawnAs === drawnView) keepPlace(host, replace);
    else replace();
}

export function showQueueTab() {
    const p = new URLSearchParams(window.location.search), picked = p.getAll('view'), one = picked.length === 1 ? picked[0] : '';
    if (p.has('task_pool')) { view = 'pools'; poolPick = keyOfQuery(p.get('task_pool')); } // ?task_pool=TEAM/ID: a Task pool (task #29055)
    else if (p.has('spend')) { view = 'spend'; spendName = p.get('spend') || ''; } // ?spend=NAME: a Spend queue (task #24844)
    else if (p.has('deploy') || one === 'merges' || one === 'deploys') { view = 'deploy'; deployId = p.get('deploy') || ''; } // ?view=merges: the old address of the Merges view
    else { view = 'resource'; resName = p.get('resource') || ''; resGroup = ''; resTab = one === 'spread' || p.get('tab') === 'spread' ? 'spread' : p.get('tab') === 'history' ? 'history' : 'slots'; } // ?view=spread: the old address of Spread across computers, now the first pool's Spread tab
    active = true;
    if (view === 'deploy') loadMerges(); else stopMergesClock();
    readDeploys();
    loadSpend();
    loadPools();
    const host = document.getElementById('queue-view'); if (!host) return;
    if (!body()) { const b = el('div', 'queue-tab-body'); b.id = 'queue-tab-body'; host.append(b);
        b.addEventListener('click', e => { const a = e.target.closest?.('a.queue-res-open'); if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return; const n = new URLSearchParams(a.search).get('resource'); if (!n) return; e.preventDefault(); pickView(`resource:${n}`); }); } // All resources: a resource's heading opens its view in place (a new tab opens its address)
    if (!wired) { wired = true; state.stopQueue = leaveQueueTab; AQ.onQueueChanged(() => { if (active) drawQueueTab(); }); document.addEventListener('coral:servers-updated', () => { if (active) drawQueueTab(); });
        document.addEventListener('visibilitychange', () => { if (active && view === 'deploy' && !document.hidden) merges?.refresh(); }); } // a Deploys queue: read again when the tab is seen again (task #24826)
    const box = document.getElementById('queue-search');
    if (box && !box.dataset.wired) { box.dataset.wired = '1'; box.addEventListener('input', () => { query = box.value.trim().toLowerCase(); drawQueueTab(); }); } // the sidebar's search box: the page loads with the tab
    AQ.watchQueue(true);
    drawQueueTab();
}
/** Navigation supplies its destination; switching Queues views keeps the watcher alive. */
export function leaveQueueTab(destination) { if (destination === 'queue') return; active = false; stopMergesClock(); AQ.watchQueue(false); spendView?.pause(); poolsView?.pause(); }

// Read-only approved commits. The Queue chunk and these dependencies load only on demand (#24501).
async function createMergesView() {
    await loadStyles('data_table_goals.css');
    const DT = await importOnce('./data_table.js');
    const { requestJson } = await importOnce('./request_json.js');
    const { el } = DT;
    let queue = '', result = null, error = '', loading = false, quiet = false, generation = 0, changed = () => {};
    const { toolbarToggle } = await importOnce('./toolbar_toggle.js');
    let team = '', yours = false;
    const table = DT.tableState();
    const folded = new Set(), toggledGroups = new Set(), opened = new Set();
    let shippedOpen = false; // the release groups folded, and the changes whose details are open: both kept across reads
    let version = 0;
    const openKey = r => `${r.board}:${r.task_id}`;
    const words = value => markHidden(String(value || ''), { strict: true });
    const pendingCount = () => result ? result.rows.filter(r => r.landed.state === 'no').length : undefined;
    const defaults = { waiting: 'Waiting', landed: 'Landed', released: 'Released', unknown: 'Unknown' };
    // A read nobody asked for (the view opened again, the tab visible again, the 30 s clock): no 'Reading…', no redraw unless Merges itself changed, and a failure leaves the list as it was.
    async function refresh() {
        if (isCloud() || quiet) return;
        if (!result) { if (!loading) read(); return; }
        if (loading) return;
        const n = generation; quiet = true;
        try { const data = await requestJson('GET', `/api/merges${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`); if (n === generation && !loading && (error || JSON.stringify(data) !== JSON.stringify(result))) { error = ''; result = data; queue = data.queue?.id || queue; changed(); } }
        catch { /* the list on screen stays */ }
        finally { quiet = false; }
    }
    const viewName = () => words(result?.queue?.name || 'Merges');
    const stageList = () => result?.queue?.stages?.length ? result.queue.stages : null; // the queue's stages in order (its own, or Waiting, Landed, Released): any number
    const legacyKey = r => r.landed.state === 'unknown' || r.release.state === 'unknown' ? 'unknown' : r.release.state === 'released' ? 'released' : r.landed.state === 'yes' ? 'landed' : 'waiting';
    const stageKey = r => { const list = stageList(); if (!list || !r.stage) return legacyKey(r); return r.stage === 'sent_back' ? list[0].key : r.stage; };
    const stageKeys = () => [...(stageList() || ['waiting', 'landed', 'released'].map(key => ({ key }))).map(s => s.key), 'unknown'];
    const wordOf = key => stageList()?.find(s => s.key === key)?.word || result?.queue?.definition?.stages?.[key] || defaults[key] || key;
    const stage = r => words(wordOf(stageKey(r)));
    const column = key => words(result?.queue?.definition?.columns?.[key] || { task: 'Task', change: 'Change', stage: 'Stage' }[key]);
    const byStage = () => { const l = stageList(); return !!l && !l.some(s => s.group); }; // a list with no stage that groups under its value (a tag) groups the rows by the stage they stand in, the furthest first
    const group = r => r.shipped ? `shipped:${r.release.version}` : byStage() ? `stage:${stageKey(r)}` : r.release.state === 'released' ? `released:${r.release.version}` : r.release.state === 'planned' ? `planned:${r.release.version}` : r.release.state === 'next' ? `next:${r.release.version}` : 'none:';
    const branchTail = r => { const b = (result?.rows || []).find(x => x.release?.version === r.release.version && x.batch?.branch)?.batch; return b ? ` · branch ${b.branch}${b.branch_by ? ` (named by ${b.branch_by})` : ''}` : ''; };
    const groupWords = r => r.shipped ? r.release.version : byStage() ? `${wordOf(stageKey(r))} · ${(result.rows || []).filter(x => stageKey(x) === stageKey(r)).length}` : r.release.state === 'released' ? r.release.version : r.release.state === 'planned' ? `${r.release.version} · planned${branchTail(r)}` : r.release.state === 'next' ? `${r.release.version || 'Next release'} · next version` : 'Not in a release';
    async function read() {
        const n = ++generation; loading = true; error = ''; changed();
        try { const data = await requestJson('GET', `/api/merges${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`); if (n === generation) { result = data; queue = data.queue?.id || ''; } }
        catch (e) { if (n === generation) error = e.message || 'Merges could not be read.'; }
        finally { if (n === generation) { loading = false; changed(); } }
    }
    async function start(onChange, id = '') {
        changed = () => { version++; onChange(); };
        queue = id || '';
        if (isCloud()) { error = 'Open Merges on the computer that holds the repository.'; changed(); return; }
        if (!result && !loading) await read();
    }
    function detail(r) {
        const dlg = el('section', 'queue-merge-detail');
        const title = el('h2', null, words(r.title)); title.id = `queue-merge-title-${encodeURIComponent(r.board)}-${r.task_id}`; dlg.setAttribute('aria-labelledby', title.id);
        const close = el('button', 'btn btn-quiet', 'Close'); close.type = 'button'; close.addEventListener('click', () => { const row = dlg.closest('.dt-detail'); row.hidden = true; opened.delete(openKey(r)); const opener = row.previousElementSibling?.querySelector('.dt-primary'); opener?.setAttribute('aria-expanded', 'false'); opener?.focus(); });
        dlg.append(title, el('p', 'queue-tab-note', `Task #${r.task_id} · ${words(r.board)} · ${stage(r)}`));
        const facts = el('dl', 'facts queue-merge-facts');
        const add = (label, value) => { facts.append(el('dt', null, label), el('dd', null, words(value))); };
        add('Commit', r.approved_head || 'No commit named'); add('Author', r.author || 'Unknown');
        add('Approved', r.approved_at ? whenText(r.approved_at) : 'Time unavailable');
        add('Review', (r.reviewers || []).map(v => `${v.name}: ${v.verdict}`).join(' · ') || 'No reviewer details');
        if (r.goal) add('Goal', `#${r.goal.id} ${r.goal.title}`);
        add(`Branch (${result.queue.repository.branch || 'main'})`, r.landed.state === 'yes' ? 'Commit is on the branch' : r.landed.state === 'no' ? 'Commit is not on the branch' : r.landed.error || 'Could not determine whether this commit is on the branch');
        add('Release', r.release.state === 'released' ? r.release.version : r.release.state === 'planned' ? `${r.release.version} (planned, not released)` : r.release.state === 'next' ? `${r.release.version || 'Next release'} (not released)` : r.release.state === 'unknown' ? 'Unknown' : 'Not in a release');
        dlg.append(facts, close); return dlg;
    }
    function draw(host, query = '') {
        const bar = el('div', 'queue-tab-bar');
        const teams = [...new Set((result?.rows || []).map(r => r.board))].sort();
        if (team && !teams.includes(team)) team = '';
        const teamSel = el('select', 'field'); teamSel.id = 'merges-team'; teamSel.setAttribute('aria-label', 'Team');
        for (const [key, label] of [['', 'All teams'], ...teams.map(key => [key, words(key)])]) teamSel.append(new Option(label, key));
        teamSel.value = team; teamSel.addEventListener('change', () => { team = teamSel.value; changed(); });
        bar.append(teamSel); importOnce('./team_picker.js').then(m => m.enhanceTeamSelect(teamSel), () => {}); // the one team picker (task #26578)
        bar.append(toolbarToggle('Your requests', yours, on => { yours = on; changed(); }));
        const refresh = el('button', 'btn btn-small', loading ? 'Reading…' : 'Refresh'); refresh.type = 'button'; refresh.disabled = loading || isCloud(); refresh.addEventListener('click', read); bar.append(refresh); host.append(bar);
        const note = text => { const p = el('p', 'queue-tab-note', text); p.setAttribute('role', 'status'); host.append(p); return p; };
        if (loading) { note('Reading approved changes…'); return; }
        if (error) { note(error); return; }
        if (result && !result.queue) { note('No merge queue yet'); note('Ask the Orchestrator to set up a merge queue when you want to track approved changes.'); return; }
        if (!result) return;
        if (!result.queue.repository.available) note(result.queue.repository.reason || 'The repository could not be read. Commit states are unknown.');
        if (result.capped) note('Showing the newest 200 approved changes. Older changes are not included.');
        const all = result.rows || [], rows = all.filter(r => (!team || r.board === team) && (!yours || r.requested_by?.operator === true) && (!query || [r.title, r.task_id, r.author, r.approved_head, r.goal?.title, stage(r)].join(' ').toLowerCase().includes(query)));
        const summary = note(words(result.queue.definition?.description || `Approved changes on their way to ${result.queue.repository.branch || 'main'}.`)); host.insertBefore(summary, bar);
        const pipe = el('div', 'queue-merge-pipe'); pipe.setAttribute('role', 'list'); pipe.setAttribute('aria-label', 'Stages');
        const urlOf = key => (result.queue.url_checks || []).find(c => c.stage === key); // a url stage's address: approved or not, and what the service said it runs (task #24843)
        const urlLine = st => ({ pending: 'health URL waits for your OK', denied: 'health URL not approved' })[urlOf(st.key)?.state] || `health URL names the ${st.reached.holds === 'version' ? 'version' : 'commit'}`;
        const checkLine = (st, i) => !st.reached ? 'a review approved it' : st.reached.marker ? `marker from the deploy script: ${st.reached.marker}` : st.reached.in_tag ? `a ${st.reached.in_tag} tag holds it` : st.reached.url ? urlLine(st) : (st.reached.on_branch && typeof st.reached.on_branch === 'object') ? "on its release's branch" : `commit or its patch is on ${typeof st.reached.on_branch === 'string' && st.reached.on_branch ? st.reached.on_branch : result.queue.repository.branch || 'main'}`;
        const list0 = stageList() || [{ key: 'waiting' }, { key: 'landed', reached: { on_branch: '' } }, { key: 'released', reached: { in_tag: 'v*' } }];
        const stepsOf = st => (st?.needs || []).map(n => n.gate ? 'Gate run' : n.ok ? 'Your OK' : '').filter(Boolean).join(', ') || 'none';
        const anyNeeds = list0.some(st => st.needs?.length); // a queue with no step shows none of this: its tiles are as they were
        const tiles = list0.map((st, i) => ({ key: st.key, line: checkLine(st, i), steps: anyNeeds && i < list0.length ? stepsOf(st) : '' })); // the step a move into a stage needs sits on the arrow before it
        const byAddress = r => (result.queue.url_checks || []).some(c => c.error && r.stage_error === c.error); // an address that cannot answer, not git (task #24843)
        if (all.some(r => stageKey(r) === 'unknown')) tiles.push({ key: 'unknown', line: all.some(r => stageKey(r) === 'unknown' && byAddress(r)) ? 'a check could not place it' : 'git could not place it' });
        tiles.forEach((t, i) => {
            if (i) { const arrow = el('span', 'queue-merge-arrow'); if (t.steps) arrow.append(el('small', `queue-merge-steps queue-merge-steps-${t.steps === 'none' ? 'none' : 'needs'}`, t.steps)); const glyph = el('span', 'queue-merge-glyph', '→'); glyph.setAttribute('aria-hidden', 'true'); arrow.append(glyph); pipe.append(arrow); }
            const tile = el('div', 'queue-merge-tile'); tile.setAttribute('role', 'listitem');
            tile.append(el('b', null, String(all.filter(r => stageKey(r) === t.key).length)), el('span', null, words(wordOf(t.key))), el('i', null, t.line)); pipe.append(tile);
        });
        host.insertBefore(pipe, bar);
        (result.stage_oks || []).forEach(ok => {
            const box = el('div', 'queue-merge-ok'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', words(`Needs your OK: ${ok.from_word} to ${ok.word}`));
            const text = el('div', 'queue-merge-ok-text');
            const gate = ok.gate === 'pass' ? ` · batch ${ok.batch} passed its gate run` : ` · batch ${ok.batch}`;
            text.append(el('strong', null, words(`Needs your OK: ${ok.from_word} to ${ok.word}`)), el('div', 'queue-merge-meta', words(`${ok.changes} change${ok.changes === 1 ? '' : 's'}${gate}${ok.since ? ` · on ${ok.from_word.toLowerCase()} since ${whenText(ok.since)}` : ''} · asked by ${ok.asked_by}`)));
            const answer = (button, label, primary) => { const b = el('button', primary ? 'btn btn-primary btn-small' : 'btn btn-small', label); b.type = 'button'; b.disabled = !button || isCloud();
                b.addEventListener('click', async () => { b.disabled = true; try { const r = await fetch(`/api/board/${encodeURIComponent(ok.ask_board)}/asks/${ok.ask_id}/buttons/${button}/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); if (!r.ok) throw new Error(); } catch { b.disabled = false; text.append(el('div', 'queue-merge-meta', 'The answer was not saved. Try again.')); return; } read(); }); return b; };
            box.append(text, answer(ok.approve_button, 'Approve', true), answer(ok.deny_button, 'Hold', false));
            host.insertBefore(box, bar);
        });
        for (const c of result.queue.url_checks || []) if (c.error) host.insertBefore(note(`${words(wordOf(c.stage))}: ${c.state === 'pending' ? 'the address waits for your approval in Needs you; Coral calls it only after that' : c.error}.`), bar); // why a url stage cannot answer, in the page's words
        const ranks = new Map((result.releases || []).map((g, i) => [`${g.state}:${g.version}`, i]));
        const stageRank = r => stageKeys().length - stageKeys().indexOf(stageKey(r)); // the furthest stage first, unknown last
        rows.sort((a, b) => byStage() ? (stageKey(a) === 'unknown') - (stageKey(b) === 'unknown') || stageRank(a) - stageRank(b) : (ranks.get(group(a)) ?? 999) - (ranks.get(group(b)) ?? 999));
        const cell = (main, sub, kind = '') => { const n = el('div', 'queue-merge-cell'), value = kind === 'queue-merge-task' ? DT.primaryButton(words(main)) : el('div', null, words(main)); value.classList.add('queue-merge-value'); if (kind) value.classList.add(...kind.split(' '));
            if (kind === 'queue-merge-task') { const match = /^Task #\d+/.exec(main); if (match) value.replaceChildren(el('span', 'queue-merge-id', match[0]), main.slice(match[0].length)); }
            n.append(value); if (sub) n.append(el('div', 'queue-merge-meta', words(sub))); return n; };
        const branchOf = st => typeof st?.reached?.on_branch === 'string' && st.reached.on_branch ? st.reached.on_branch : result.queue.repository.branch || 'main';
        const proof = r => {
            const list = stageList(), at = list?.findIndex(s => s.key === stageKey(r));
            if (stageKey(r) === 'unknown') return r.stage_error || r.landed.error || 'The repository could not place this change; refresh to check again.'; // why the row's check could not answer
            if (!list || !r.stage || at < 0) return r.landed.state === 'unknown' ? r.landed.error : r.release.state === 'released' ? r.release.version : r.landed.state === 'yes' ? `On ${result.queue.repository.branch || 'main'}` : `Approved, not on ${result.queue.repository.branch || 'main'}`;
            const st = list[at];
            if (st.reached?.marker) return r.stage_marker ? `Recorded by ${r.stage_marker.who}${r.stage_marker.ref ? ` · ${r.stage_marker.ref}` : ''}` : 'No marker recorded';
            if (st.reached?.url) return r.stage_value ? `Service runs ${r.stage_value}` : 'Read from the service';
            if (st.reached?.in_tag) return r.stage_value || `In tag ${st.reached.in_tag}`;
            if (st.reached) return `On ${typeof st.reached.on_branch === 'object' ? r.stage_match?.branch || "its release's branch" : branchOf(st)}`;
            return r.stage_note || `Approved, not on ${branchOf(list.find(s => s.reached && !s.reached.in_tag))}`;
        };
        const context = (r, withSHA = false) => {
            const n = el('div', 'queue-merge-meta queue-merge-context', words(r.author || 'Unknown author'));
            if (r.goal) {
                n.append(' · ');
                const g = el('button', 'queue-merge-goal', `Goal #${r.goal.id}`); g.type = 'button';
                g.title = words(r.goal.title); g.setAttribute('aria-label', words(`Goal #${r.goal.id}: ${r.goal.title}`));
                g.addEventListener('click', e => { e.stopPropagation(); importOnce('./task_goals.js').then(m => m.openGoalOnTeamPage(r.board, r.goal.id)); });
                n.append(g);
            }
            if (withSHA) n.append(' · ', el('span', 'queue-merge-sha', r.approved_head?.slice(0, 10) || 'No commit named'));
            return n;
        };
        const counts = list => stageKeys().map(key => {
            const count = list.filter(r => stageKey(r) === key).length;
            return count ? `${count} ${words(wordOf(key))}` : '';
        }).filter(Boolean).join(' · ');
        const matchLine = r => { const m = r.stage_match; if (!m || (m.how === 'ancestor' && m.sha === r.approved_head)) return ''; return `on ${m.branch} as ${(m.sha || '').slice(0, 10)} · ${{ same_patch: 'same patch', task_commit: 'named by its task', trailer: 'named by a trailer', task_reference: 'task number names this commit', ancestor: 'on the branch' }[m.how] || m.how}`; };
        const waitingCell = r => { const w = r.waiting_on; return !w || w.kind === 'done' ? cell('') : cell(w.text, w.detail, `queue-merge-waiting queue-merge-waiting-${w.kind}`); };
        const taskCell = r => { const n = cell(`Task #${r.task_id}  ${r.title}`, '', 'queue-merge-task'); n.append(context(r)); return n; };
        const stageCell = r => {
            const first = stageList() ? stageKey(r) === stageList()[0].key : stageKey(r) === 'waiting';
            const n = cell(stage(r), first && r.approved_at ? r.stage_note || '' : proof(r), `queue-merge-stage queue-merge-stage-${stageKey(r) === 'unknown' ? 'unknown' : first ? 'no' : 'yes'}`);
            if (r.stage_note && !first) n.append(el('div', 'queue-merge-meta', words(r.stage_note)));
            if (r.release_note) n.append(el('div', 'queue-merge-meta queue-merge-not-found', words(r.not_found_in ? `${r.release_note} (${r.not_found_in})` : r.release_note))); // no tag holds it (#25193/#25225)
            if (r.approved_at) { const age = el('time', 'queue-merge-meta', `Approved ${whenText(r.approved_at)}`); age.dateTime = r.approved_at; age.title = whenText(r.approved_at); n.append(age); }
            return n;
        };
        const firstGroup = rows.find(r => !r.shipped) ? group(rows.find(r => !r.shipped)) : '';
        const drawTable = (target, rows) => {
            target.append(DT.dataTable({ label: 'Approved changes', rows, rowKey: r => `${r.board}:${r.task_id}:${r.approved_head}`, keepOrder: true, state: table, wrapMail: true,
                groupBy: r => ({ key: group(r), heading: () => { const h = el('div', 'queue-merge-group'); h.append(el('strong', null, words(groupWords(r))), byStage() ? '' : el('span', 'queue-merge-meta', counts(rows.filter(item => group(item) === group(r))))); return h; }, label: byStage() ? groupWords(r) : `${groupWords(r)}\n${counts(rows.filter(item => group(item) === group(r)))}`, open: toggledGroups.has(group(r)) ? !folded.has(group(r)) : !r.shipped && (byStage() || group(r) === firstGroup), onToggle: () => { const key = group(r); if (!toggledGroups.has(key)) { toggledGroups.add(key); if (r.shipped || (!byStage() && key !== firstGroup)) folded.add(key); } folded.has(key) ? folded.delete(key) : folded.add(key); changed(); } }), groupSorted: true,
                empty: { line: all.length ? 'No change matches these filters.' : 'No approved changes yet.', hint: 'A change appears after its task review is approved.' },
                columns: [
                    { key: 'task', label: column('task'), width: 'grow', primary: true, nowrap: false, cell: r => taskCell(r) },
                    { key: 'change', label: column('change'), width: '9rem', fixed: true, cell: r => cell(r.approved_head ? r.approved_head.slice(0, 10) : 'No commit named', matchLine(r), 'queue-merge-sha') },
                    { key: 'stage', label: column('stage'), width: '16.5rem', fixed: true, nowrap: false, cell: r => stageCell(r) },
                    { key: 'waiting', label: 'Waiting on', width: '13rem', fixed: true, nowrap: false, cell: r => waitingCell(r) },
                    { key: 'batch', label: 'Batch', width: '8rem', fixed: true, nowrap: false, cell: r => cell(r.batch ? `${r.batch.number} · ${r.batch.state}` : 'none') },
                ], open: (r, tr) => { const row = tr.nextElementSibling; if (!row?.classList.contains('dt-detail')) return; row.hidden = !row.hidden; if (row.hidden) opened.delete(openKey(r)); else opened.add(openKey(r)); tr.querySelector('.dt-primary')?.setAttribute('aria-expanded', String(!row.hidden)); },
                detail: { id: r => `merge-detail-${encodeURIComponent(r.board)}-${r.task_id}`, open: r => opened.has(openKey(r)), render: detail },
                decorate: (r, tr) => { const b = tr.querySelector('.dt-primary'); b?.setAttribute('aria-expanded', String(opened.has(openKey(r)))); b?.setAttribute('aria-controls', `merge-detail-${encodeURIComponent(r.board)}-${r.task_id}`); },
                mail: r => { const extra = el('span'); extra.append(stageCell(r), waitingCell(r), context(r, true)); if (matchLine(r)) extra.append(el('div', 'queue-merge-meta', matchLine(r))); return { title: `Task #${r.task_id} · ${words(r.title)}`, state: stage(r), extra }; },
            }).el);
        };
        const current = rows.filter(r => !r.shipped);
        if (current.length || !rows.length) drawTable(host, current);
        const shipped = rows.filter(r => r.shipped).sort((a, b) => b.release.version.localeCompare(a.release.version, undefined, { numeric: true }));
        if (shipped.length) {
            const archive = el('details', 'queue-merges-shipped'); archive.open = shippedOpen;
            const count = new Set(shipped.map(r => r.release.version)).size;
            archive.append(el('summary', 'queue-merge-group', `Shipped · ${count} ${count === 1 ? 'release' : 'releases'}`));
            archive.addEventListener('toggle', () => { shippedOpen = archive.open; });
            drawTable(archive, shipped); host.append(archive);
        }
        if (result.hidden > 0) host.append(el('p', 'queue-merge-meta queue-merges-hidden', `${result.hidden} approved before ${result.hidden_before || 'the newest release'} ${result.hidden === 1 ? 'is' : 'are'} hidden.`)); // the list hides what was approved before the newest release tag (task #24759): say so, or the Operator cannot tell rows are missing (task #24774)
    }
    /** Another Deploys queue picked in the sidebar: read it ('' is the first). False when it is the queue already shown. */
    function show(id = '') { if (String(id || '') === String(queue || '') || (!id && result)) return false; queue = id; read(); return true; }
    return { pendingCount, viewName, start, draw, refresh, show, queueId: () => (result?.queue?.id != null ? String(result.queue.id) : ''), version: () => version };
}
