/* The Queue tab (#16030, the Operator's ask of 2026-11-13): the resource queue of this computer or of a linked one, in its own tab. The picker lists this computer and each connected server, as Analytics'
 * does; a linked computer's queue is read through the hub's own link (GET /api/remote/<id>/api/resources), read-only (Move and Kick stay this computer's), and a computer that does not answer keeps
 * the last queue read from it with when it was read and when it was last seen, never an empty queue. The table is the one the Automations folder had (automations_queue.js). Everything is built with
 * the DOM and textContent: agent names and notes are written by agents. */
import { markHidden } from './visible_marks.js';
import { whenText } from './when_text.js';
import { note } from './nav.js';
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { formatLastSeen } from './server_status.js';
import { loadStyles } from './lazy_styles.js';
import { isCloud } from './server_base.js';
import { pollEvery } from './overload.js';
import { isPhoneLayout } from './phone_layout.js';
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

let view = 'resources', drawnView = '';
let merges = null, mergesLoading = false;
let chosen = 'local', active = false, wired = false, drawn = '', query = '', sideNav = null;
let spread = null, spreadAt = 0, spreadAsked = false; // this computer's spread report (GET /api/resources/spread): the last 4 hours, read at most every 30 s while the tab is open
async function readSpread() {
    if (!active || view !== 'spread' || current() !== 'local' || document.hidden || spreadAsked || Date.now() - spreadAt < 30000) return;
    spreadAsked = true;
    try {
        const r = await fetch('/api/resource-spread?since=4h', { cache: 'no-store' });
        const next = r.ok ? await r.json() : null;
        spreadAt = Date.now();
        if (JSON.stringify(next) !== JSON.stringify(spread)) { spread = next; if (active) drawQueueTab(); }
    } catch { spreadAt = Date.now(); } finally { spreadAsked = false; }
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
        if (view === 'resources' && AQ.queueLoaded() && AQ.queueReadAt()) out.push(`The queue shown is the last one read, ${ageWords(AQ.queueReadAt())}.`);
    } else if (!machineOnline(id)) {
        out.push(`${machineLabel(id)} is offline${server.last_seen ? `, last seen ${formatLastSeen(server.last_seen)}` : ''}.`);
        if (view === 'resources' && AQ.queueLoaded() && AQ.queueReadAt()) out.push(`The queue shown is the last one read, ${ageWords(AQ.queueReadAt())}.`);
    }
    out.push(`This is ${!id || id === 'local' ? 'this computer' : machineLabel(id)}'s queue, read only: move or remove an entry in that computer's own Coral.`);
    return out;
}

/** The resource queue and the distribution of test runs have their own views (#24413). */
const QUEUES = [{ key: 'resources', label: 'Resources', icon: 'queue' }, { key: 'spread', label: 'Spread across computers', icon: 'device_hub' }, { key: 'merges', label: 'Merges · Experimental', icon: 'queue' }];
function pickView(key) {
    view = ['spread', 'merges'].includes(key) ? key : 'resources';
    if (view === 'merges') loadMerges(); else stopMergesClock();
    note({ view: 'queue', ...(view !== 'resources' ? { query: `?view=${view}` } : {}) });
    drawQueueTab();
}
let mergesTimer = 0;
function stopMergesClock() { clearInterval(mergesTimer); mergesTimer = 0; }
function mergesClock() { // Poll only while Merges is shown; hidden browser tabs wait until they are visible again.
    if (mergesTimer) return;
    mergesTimer = pollEvery(() => { if (active && view === 'merges') merges?.refresh(); }, 30000);
}
function loadMerges() {
    mergesClock();
    if (merges) { merges.refresh(); return; } // opened again: read again, quietly (task #24826: the list kept its first read until Refresh)
    if (mergesLoading) return;
    mergesLoading = true;
    createMergesView().then(m => { merges = m; m.start(() => { if (active && view === 'merges') drawQueueTab(); }); }).catch(() => { mergesLoading = false; if (view === 'merges') body()?.replaceChildren(emptyState('Merges could not be loaded.', 'Select another view, then Merges to try again.')); });
}
const matches = r => !query || [r.agent, r.resource, r.note, r.project, r.goal_title, r.member, r.task ? `#${r.task}` : '', r.state === 'free' ? 'free' : r.state].join(' ').toLowerCase().includes(query);
const navSpec = rows => ({ sections: [{ title: 'Queue', items: QUEUES.map(q => ({ ...q, label: q.key === 'merges' ? 'Merges · Experimental' : q.label, ...(q.key === 'resources' ? { count: rows.length } : q.key === 'merges' ? { count: merges?.pendingCount() } : {}) })) }], current: view }); // the rows the list shows, a resource with nobody on it too (its 'All slots free' row): it said 0 beside three free resources (task #24332)
function markMerges(root) {
    for (const name of root.querySelectorAll('[data-key="merges"] .view-list-name')) {
        name.textContent = 'Merges'; // the view's name, from first paint through every read: the queue's own name is the page's title (task #24656: the row flipped to 'coral-go main')
        name.append(el('span', 'queue-experimental', 'Experimental'));
    }
}
function drawNav(rows) {
    const list = document.getElementById('queue-nav-list'); if (!list) return;
    const spec = navSpec(rows);
    if (sideNav && list.contains(sideNav)) VL.update(sideNav, spec);
    else { sideNav = VL.build({ id: 'queue-views', label: 'Queue views', ...spec, onPick: pickView }); list.replaceChildren(sideNav); }
    markMerges(list);
    importOnce('./sidebar_folder_rail.js').then(m => m.drawFolderRail('queue', 'Queue', spec.sections[0].items, spec.current, pickView)).catch(() => {}); // the collapsed rail's icons
}
const scroller = node => { for (let n = node; n; n = n.parentElement) { if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) return n; } return document.scrollingElement || document.documentElement; };
const emptyState = (line, hint) => { const box = el('div', 'empty-state'); box.setAttribute('role', 'status'); box.append(el('p', 'empty-state-line', line)); if (hint) box.append(el('p', 'empty-state-hint', hint)); return box; };
const NOTHING = ['Nothing is waiting for a computer', 'When an agent needs a shared computer, it lines up here: who holds it, who waits, and for how long. An Orchestrator defines a resource with coral-board resource.'];

export function drawQueueTab() {
    const host = body(); if (!host) return;
    // Spread has no search filter; hide the sidebar row and refresh its phone mirror.
    const search = document.getElementById('queue-search')?.closest('.sidebar-search');
    if (search && search.hidden !== (view === 'spread')) { search.hidden = view === 'spread'; repaintPhoneBarSearch(); }
    const id = current(); if (id !== AQ.queueMachine()) AQ.setQueueMachine(id);
    const parts = [];
    if (isPhoneLayout()) parts.push(VL.build({ id: 'queue-views-page', label: 'Queue views', ...navSpec(AQ.queueItems()), onPick: pickView, tabs: true })); // a phone has no sidebar: the views are a strip at the top of the page, which names the view
    const label = QUEUES.find(q => q.key === view).label;
    const title = view === 'spread' ? I.titled('h2', 'queue-tab-title', label, 'Spread across computers') : el('h2', 'queue-tab-title', view === 'merges' ? `${merges?.viewName() || 'Merges'} · Experimental` : label); // Spread's caption is behind its (i), the words Analytics has for the same panel (task #24527)
    if (view === 'merges') { title.textContent = merges?.viewName() || 'Merges'; title.append(el('span', 'queue-experimental', 'Experimental')); }
    for (const part of parts) markMerges(part);
    if (view === 'spread') title.querySelector('span').id = 'queue-spread-h'; // the section is named by the words, not by the icon's name
    parts.push(title);
    if (view === 'merges') {
        // drawn again only when Merges itself changed (a read, a filter, a fold) or the search or layout did: the resource queue's 5 s poll and 30 s clock left the list
        // where the person had scrolled it, and its open details open (task #24656: the list was built anew under them and jumped up)
        const sig = JSON.stringify(['merges', merges ? merges.version() : -1, query, isPhoneLayout()]);
        if (sig !== drawn || drawnView !== 'merges' || !host.firstChild) {
            const panel = el('div', 'queue-merges');
            if (merges) merges.draw(panel, query); else panel.append(emptyState('Loading Merges…'));
            const box = scroller(host), top = box.scrollTop;
            host.replaceChildren(...parts, panel); box.scrollTop = top;
            drawn = sig; drawnView = 'merges';
        }
        drawNav(AQ.queueItems()); return;
    }
    if (choices().length > 1) {
        const bar = el('div', 'queue-tab-bar');
        bar.append(FM.filterMenu('queue-computer', { name: 'Computer', items: choices().map(c => ({ key: c, label: machineLabel(c) + (machineOnline(c) ? '' : ' (offline)') })), current: id, onPick: v => { chosen = v; drawQueueTab(); } })); // the one filter control (task #24554)
        parts.push(bar);
    }
    for (const line of statusLines(id)) { const p = el('p', 'queue-tab-note', line); if (id !== 'local' && AQ.queueUnavailable()) p.setAttribute('role', 'status'); parts.push(p); }
    const all = AQ.queueItems(), rows = all.filter(matches);
    const spec = AQ.queueTable(rows, !!query);
    // drawn again only when what is shown changed (the table's own signature, the lines, the picker): a row menu or a focused button is not taken away by a poll that found nothing new
    if (view === 'spread' && id === 'local') readSpread();
    const sig = JSON.stringify([view, spread, id, choices().map(c => [c, machineLabel(c), machineOnline(c)]), statusLines(id), spec.signature, query, isPhoneLayout(), all.length]);
    if (sig === drawn && host.firstChild) return;
    if (view === drawnView && document.querySelector('#queue-tab-body .dt-mail-menu:not([hidden])')) return; // a phone's row menu is open: the next change draws it
    if (view === 'resources') {
        if (!rows.length && !AQ.queueUnavailable()) parts.push(emptyState(...(!all.length && AQ.queueLoaded() ? NOTHING : [spec.empty.line, spec.empty.hint]))); // no entry: the page says why (a search that matches none, a queue not read yet, nothing defined)
        else { const wrap = el('div', 'queue-tab-table'); wrap.dataset.machine = id; wrap.append(spec.node()); parts.push(wrap); }
    }
    const sm = view === 'spread' && id === 'local' ? AQV.spreadModel(spread) : null; // a linked computer's queue is read through the Hub, read only: its spread is that computer's own Coral
    if (sm && sm.rows.length) { // the same numbers as Analytics' panel, laid out with this tab's own rules (the Analytics card styles do not load here)
        const sec = el('section', 'queue-spread');
        sec.setAttribute('aria-labelledby', 'queue-spread-h');
        const lines = el('ul', 'queue-spread-lines');
        for (const l of sm.lines) lines.append(el('li', l.ok ? 'queue-spread-met' : 'queue-spread-not', (l.ok ? 'Met: ' : 'Not met: ') + l.text));
        sec.append(V.plainTable(['Computer', 'Slots held now', 'Runs, 4 h', 'Test commands'], sm.rows, { right: [1, 2], label: 'Spread across computers' }), lines);
        parts.push(sec);
    }
    if (view === 'spread' && (!sm || !sm.rows.length)) parts.push(emptyState(id === 'local' ? (sm ? 'No computers in this report' : 'No spread report is available') : `Open ${machineLabel(id)}’s Coral to see its spread across computers.`));
    // a table drawn again under a Kick waiting for its second press would take the press away: keep the one on screen
    if (view === drawnView && document.querySelector('#queue-tab-body .queue-sure')) return;
    drawn = sig; drawnView = view;
    host.replaceChildren(...parts);
    drawNav(all);
}

export function showQueueTab() {
    const picked = new URLSearchParams(window.location.search).getAll('view');
    view = picked.length === 1 && ['spread', 'merges'].includes(picked[0]) ? picked[0] : 'resources';
    active = true;
    if (view === 'merges') loadMerges(); else stopMergesClock();
    const host = document.getElementById('queue-view'); if (!host) return;
    if (!body()) { const b = el('div', 'queue-tab-body'); b.id = 'queue-tab-body'; host.append(b); }
    if (!wired) { wired = true; state.stopQueue = leaveQueueTab; AQ.onQueueChanged(() => { if (active) drawQueueTab(); }); document.addEventListener('coral:servers-updated', () => { if (active) drawQueueTab(); });
        document.addEventListener('visibilitychange', () => { if (active && view === 'merges' && !document.hidden) merges?.refresh(); }); } // Merges: read again when the tab is seen again (task #24826)
    const box = document.getElementById('queue-search');
    if (box && !box.dataset.wired) { box.dataset.wired = '1'; box.addEventListener('input', () => { query = box.value.trim().toLowerCase(); drawQueueTab(); }); } // the sidebar's search box: the page loads with the tab
    AQ.watchQueue(true);
    drawQueueTab();
}
/** Navigation supplies its destination; switching Queue views keeps the watcher alive. */
export function leaveQueueTab(destination) { if (destination === 'queue') return; active = false; stopMergesClock(); AQ.watchQueue(false); }

// Read-only approved commits. The Queue chunk and these dependencies load only on demand (#24501).
async function createMergesView() {
    await loadStyles('data_table_goals.css');
    const DT = await importOnce('./data_table.js');
    const { requestJson } = await importOnce('./request_json.js');
    const { el } = DT;
    let queues = [], queue = '', result = null, error = '', loading = false, quiet = false, generation = 0, changed = () => {};
    const { toolbarToggle } = await importOnce('./toolbar_toggle.js');
    let team = '', yours = false;
    const table = DT.tableState();
    const folded = new Set(), opened = new Set(); // the release groups folded, and the changes whose details are open: both kept across reads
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
        try { const data = await requestJson('GET', `/api/merges${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`); if (n === generation && !loading && (error || JSON.stringify(data) !== JSON.stringify(result))) { error = ''; result = data; queues = data.queues || []; queue = data.queue?.id || queue; changed(); } }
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
    const group = r => byStage() ? `stage:${stageKey(r)}` : r.release.state === 'released' ? `released:${r.release.version}` : r.release.state === 'planned' ? `planned:${r.release.version}` : r.release.state === 'next' ? `next:${r.release.version}` : 'none:';
    const groupWords = r => byStage() ? `${wordOf(stageKey(r))} · ${(result.rows || []).filter(x => stageKey(x) === stageKey(r)).length}` : r.release.state === 'released' ? r.release.version : r.release.state === 'planned' ? `${r.release.version} · planned` : r.release.state === 'next' ? `${r.release.version || 'Next release'} · next version` : 'Not in a release';
    async function read() {
        const n = ++generation; loading = true; error = ''; changed();
        try { const data = await requestJson('GET', `/api/merges${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`); if (n === generation) { result = data; queues = data.queues || []; queue = data.queue?.id || ''; } }
        catch (e) { if (n === generation) error = e.message || 'Merges could not be read.'; }
        finally { if (n === generation) { loading = false; changed(); } }
    }
    async function start(onChange) {
        changed = () => { version++; onChange(); };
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
        if (queues.length > 1) {
            const label = el('label', null, 'Queue'), select = el('select'); select.setAttribute('aria-label', 'Merge queue');
            for (const q of queues) { const o = el('option', null, words(q.name)); o.value = q.id; select.append(o); }
            select.value = queue; select.addEventListener('change', () => { queue = select.value; read(); }); label.append(select); bar.append(label);
        }
        const teams = [...new Set((result?.rows || []).map(r => r.board))].sort();
        if (team && !teams.includes(team)) team = '';
        bar.append(FM.filterMenu('merges-team', { name: 'Team', items: [{ key: '', label: 'All' }, ...teams.map(key => ({ key, label: words(key) }))], current: team, onPick: key => { team = key; changed(); } }));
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
        const checkLine = (st, i) => !st.reached ? 'a review approved it' : st.reached.in_tag ? `a tag matching ${st.reached.in_tag} holds it` : `commit is on ${st.reached.on_branch || result.queue.repository.branch || 'main'}`;
        const tiles = (stageList() || [{ key: 'waiting' }, { key: 'landed', reached: { on_branch: '' } }, { key: 'released', reached: { in_tag: 'v*' } }]).map((st, i) => ({ key: st.key, line: checkLine(st, i) }));
        if (all.some(r => stageKey(r) === 'unknown')) tiles.push({ key: 'unknown', line: 'git could not place it' });
        tiles.forEach((t, i) => {
            if (i) { const arrow = el('span', 'queue-merge-arrow', '→'); arrow.setAttribute('aria-hidden', 'true'); pipe.append(arrow); }
            const tile = el('div', 'queue-merge-tile'); tile.setAttribute('role', 'listitem');
            tile.append(el('b', null, String(all.filter(r => stageKey(r) === t.key).length)), el('span', null, words(wordOf(t.key))), el('i', null, t.line)); pipe.append(tile);
        });
        host.insertBefore(pipe, bar);
        const ranks = new Map((result.releases || []).map((g, i) => [`${g.state}:${g.version}`, i]));
        const stageRank = r => stageKeys().length - stageKeys().indexOf(stageKey(r)); // the furthest stage first, unknown last
        rows.sort((a, b) => byStage() ? (stageKey(a) === 'unknown') - (stageKey(b) === 'unknown') || stageRank(a) - stageRank(b) : (ranks.get(group(a)) ?? 999) - (ranks.get(group(b)) ?? 999));
        const cell = (main, sub, kind = '') => { const n = el('div', 'queue-merge-cell'), value = kind === 'queue-merge-task' ? DT.primaryButton(words(main)) : el('div', null, words(main)); value.classList.add('queue-merge-value'); if (kind) value.classList.add(...kind.split(' '));
            if (kind === 'queue-merge-task') { const match = /^Task #\d+/.exec(main); if (match) value.replaceChildren(el('span', 'queue-merge-id', match[0]), main.slice(match[0].length)); }
            n.append(value); if (sub) n.append(el('div', 'queue-merge-meta', words(sub))); return n; };
        const branchOf = st => st?.reached?.on_branch || result.queue.repository.branch || 'main';
        const proof = r => {
            const list = stageList(), at = list?.findIndex(s => s.key === stageKey(r));
            if (!list || !r.stage || at < 0) return r.landed.state === 'unknown' ? r.landed.error : r.release.state === 'released' ? r.release.version : r.landed.state === 'yes' ? `On ${result.queue.repository.branch || 'main'}` : `Approved, not on ${result.queue.repository.branch || 'main'}`;
            const st = list[at];
            if (st.reached?.in_tag) return r.stage_value || `In tag ${st.reached.in_tag}`;
            if (st.reached) return `On ${branchOf(st)}`;
            return `Approved, not on ${branchOf(list.find(s => s.reached && !s.reached.in_tag))}`;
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
        const taskCell = r => { const n = cell(`Task #${r.task_id}  ${r.title}`, '', 'queue-merge-task'); n.append(context(r)); return n; };
        const stageCell = r => {
            const first = stageList() ? stageKey(r) === stageList()[0].key : stageKey(r) === 'waiting';
            const n = cell(stage(r), first && r.approved_at ? '' : proof(r), `queue-merge-stage queue-merge-stage-${stageKey(r) === 'unknown' ? 'unknown' : first ? 'no' : 'yes'}`);
            if (r.approved_at) { const age = el('time', 'queue-merge-meta', `Approved ${whenText(r.approved_at)}`); age.dateTime = r.approved_at; age.title = whenText(r.approved_at); n.append(age); }
            return n;
        };
        host.append(DT.dataTable({ label: 'Approved changes', rows, rowKey: r => `${r.board}:${r.task_id}:${r.approved_head}`, keepOrder: true, state: table, wrapMail: true,
            groupBy: r => ({ key: group(r), heading: () => { const h = el('div', 'queue-merge-group'); h.append(el('strong', null, words(groupWords(r))), byStage() ? '' : el('span', 'queue-merge-meta', counts(rows.filter(item => group(item) === group(r))))); return h; }, label: byStage() ? groupWords(r) : `${groupWords(r)}\n${counts(rows.filter(item => group(item) === group(r)))}`, open: !folded.has(group(r)), onToggle: () => { const key = group(r); folded.has(key) ? folded.delete(key) : folded.add(key); changed(); } }), groupSorted: true,
            empty: { line: all.length ? 'No change matches these filters.' : 'No approved changes yet.', hint: 'A change appears after its task review is approved.' },
            columns: [
                { key: 'task', label: column('task'), width: 'grow', primary: true, nowrap: false, cell: r => taskCell(r) },
                { key: 'change', label: column('change'), width: '9rem', fixed: true, cell: r => cell(r.approved_head ? r.approved_head.slice(0, 10) : 'No commit named', '', 'queue-merge-sha') },
                { key: 'stage', label: column('stage'), width: '16.5rem', fixed: true, nowrap: false, cell: r => stageCell(r) },
                { key: 'batch', label: 'Batch', width: '8rem', fixed: true, nowrap: false, cell: r => cell(r.batch ? `${r.batch.number} · ${r.batch.result || r.batch.state}` : 'none') },
            ], open: (r, tr) => { const row = tr.nextElementSibling; if (!row?.classList.contains('dt-detail')) return; row.hidden = !row.hidden; if (row.hidden) opened.delete(openKey(r)); else opened.add(openKey(r)); tr.querySelector('.dt-primary')?.setAttribute('aria-expanded', String(!row.hidden)); },
            detail: { id: r => `merge-detail-${encodeURIComponent(r.board)}-${r.task_id}`, open: r => opened.has(openKey(r)), render: detail },
            decorate: (r, tr) => { const b = tr.querySelector('.dt-primary'); b?.setAttribute('aria-expanded', String(opened.has(openKey(r)))); b?.setAttribute('aria-controls', `merge-detail-${encodeURIComponent(r.board)}-${r.task_id}`); },
            mail: r => { const extra = el('span'); extra.append(stageCell(r), context(r, true)); return { title: `Task #${r.task_id} · ${words(r.title)}`, state: stage(r), extra }; },
        }).el);
        if (result.hidden > 0) host.append(el('p', 'queue-merge-meta queue-merges-hidden', `${result.hidden} approved before ${result.hidden_before || 'the newest release'} ${result.hidden === 1 ? 'is' : 'are'} hidden.`)); // the list hides what was approved before the newest release tag (task #24759): say so, or the Operator cannot tell rows are missing (task #24774)
    }
    return { pendingCount, viewName, start, draw, refresh, version: () => version };
}
