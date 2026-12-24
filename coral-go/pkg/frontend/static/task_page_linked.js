import { openNativeDialog } from './modal_chrome.js';
const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes([{key:'name',label:'Name',width:'minmax(12rem,1fr)'},{key:'kind',label:'Kind',width:'100px'},'agent','status','refs','updated'], { ownHeader: true, aliases: { time: 'updated' } });
/* A task's page lists everything linked to it in ONE flat list of shared rows (task #23861; the Operator's approved mock task-page-flat-rows-23861.html, after "lots of weird groupings" on
 * task #23711): the tasks it is blocked by, its follow-ups, the work handed to it (workflow inputs), its stored files, the files sent with its review, and the web addresses and text results on
 * its result. Newest first; a Kind column (a context word on a phone) says what each row is; Group by sits in the list's toolbar and starts at None, its one choice Kind. One column row, rows
 * one line tall (no hover bar: a row opens on a click or Enter), with no leading icon: a row starts at its box and its name, as the mock draws it. Every word is text: titles, names and results are written by agents. Lazy: team_tasks_page.js imports it. */
import { importOnce } from './import_once.js';
import { boardFetch, pathId, splitKey, identityKey, boardKeyName } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';
const R = await importOnce('./inbox_row.js');
const [{ selectionBar }, Item, { serverArtifactSort }, TB] = await Promise.all([importOnce('./selection_bar.js'), importOnce('./artifact_item.js'), importOnce('./artifact_table.js'), importOnce('./task_bulk.js')]);

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', onClick); return b; };
const HEX = /^coral:\/\/artifacts\/([a-f0-9]{64})$/i, WEB = /^https?:\/\//i, SHOWN = 50;
const NARROW_PX = 600; // a list narrower than this (the page in the side preview pane) draws the phone's rows, as the Artifacts table does (task #23301): its columns would scroll the pane sideways
const KINDS = ['Blocked by', 'Follow-up', 'Input', 'File', 'Link', 'Result']; // the order of the kind heads when the list is grouped
const STATUS = s => R.taskState(s === 'cancelled' ? 'skipped' : s) || null;
const fileIcon = media => /html/.test(media || '') ? 'html' : /^image/.test(media || '') ? 'image' : /csv|spreadsheet/.test(media || '') ? 'table' : 'doc';
const timeOf = s => { const t = Date.parse(s || ''); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };

/** Opens a stored file the way the Artifacts tab's Open does: inline text in the preview, a stored file in the viewer. */
function openFile(item, project, files, opener) {
    const { server, name: board } = splitKey(project || ''), name = String(item.name || 'Artifact'), m = HEX.exec(String(item.uri || ''));
    if (item.inline && item.content_url) return importOnce('./preview_pane.js').then(p => p.openArtifactTab(item.uri || '', { contentURL: item.content_url, mediaType: item.media_type, filename: name, phoneFull: true, server, board }));
    if (m) return Promise.all([importOnce('./artifact_viewer.js'), importOnce('./artifact_file_context.js')]).then(([v, c]) => v.openArtifactViewer(m[1].toLowerCase(), { server, board, filename: name, mediaType: item.media_type,
        ...c.fileContext(files, item, { key: r => r.uri, opener, options: r => ({ hex: HEX.exec(String(r.uri || ''))?.[1], server, board, filename: r.name, mediaType: r.media_type }) }) }));
    return null;
}

/** A text result (an artifact with content and no address) in a small dialog: its name and its words, as text. */
function showText(name, content) {
    const d = el('dialog', 'modal linked-result-text'); d.setAttribute('aria-label', name);
    const close = el('button', 'btn btn-small', 'Close'); close.type = 'button'; close.dataset.dialogClose = '';
    d.append(el('h3', 'goals-sub', name), Object.assign(el('pre', 'team-task-text'), { textContent: content }), close);
    openNativeDialog({ dialog: d, focus: close, backdrop: false });
}

/** The section for `task`, or null when nothing is linked to it. ctx: { project, openTask(t), onChanged() }. */
export async function linkedSection(task, ctx) {
    const project = ctx.project, own = boardKeyName(project), server = splitKey(project || '').server, wf = task.workflow || {}, review = wf.completion_review || null;
    const other = b => !!b && b !== own; // board keys, not labels
    const openOn = (board, id) => other(board) ? window.openTeamPage?.(identityKey(server, board), { tab: 'tasks', item: id }) : ctx.openTask?.({ id });
    const rows = [], seen = new Set();
    for (const d of Array.isArray(task.blocked_by) ? task.blocked_by : []) { const id = Number(d.task_id), away = other(d.board_id);
        rows.push({ key: `b${away ? d.board_id : ''}:${id}`, kind: 'Blocked by', id, title: d.title || `Task ${id}`, status: d.satisfied === false && d.status !== 'completed' ? 'blocked' : d.status, agent: d.assigned_to, at: timeOf(d.updated_at), task: !away, board: d.board_id,
            badges: [away && { text: `On ${d.board_label || d.board_id}` }, d.satisfied === false && { text: d.blocked_reason ? `Unmet: ${d.blocked_reason}` : 'Unmet', tone: 'amber' }, d.condition && d.condition !== 'success' && { text: `Needs ${d.condition}` }, d.required_artifacts?.length && { text: `Requires ${d.required_artifacts.join(', ')}` }].filter(Boolean),
            open: () => openOn(d.board_id, id) }); }
    for (const f of Array.isArray(task.follow_ups) ? task.follow_ups : []) rows.push({ key: `f:${f.id}`, kind: 'Follow-up', id: Number(f.id), title: f.title, status: f.status, agent: f.assigned_to, at: timeOf(f.updated_at), task: true, open: () => ctx.openTask?.({ id: f.id }) });
    const inputs = (wf.inputs || []).map(i => { const id = Number(i.task_id), away = other(i.board_id), row = { key: `i${i.board_id}:${id}`, kind: 'Input', id, title: `Task ${id}`, status: i.outcome === 'success' ? 'completed' : '', word: i.outcome && i.outcome !== 'success' ? i.outcome : '', at: '', board: i.board_id,
        badges: away ? [{ text: `On ${i.board_id}` }] : [], open: () => openOn(i.board_id, id) }; rows.push(row); return row; });
    let stored = [], total = 0;
    try { const r = await boardFetch(project, `/artifacts?task=${pathId(task.id)}&limit=${SHOWN}&sort=${encodeURIComponent(serverArtifactSort())}`); if (r.ok) { const j = await r.json(); stored = (Array.isArray(j?.artifacts) ? j.artifacts : []).filter(a => a && Number(a.task_id) === Number(task.id)); total = Number(j.total) || stored.length; } } catch { /* the task's own links still show */ }
    const files = [...stored];
    const sentForReview = new Set((review?.artifacts || []).map(a => String(a.uri || ''))); // a stored file sent with the review says so on its one row
    for (const a of stored) { seen.add(String(a.uri || '')); rows.push({ key: `a:${Item.itemKey(a)}`, kind: 'File', type: Item.typeText(a), icon: fileIcon(a.media_type), title: Item.readableName(a), agent: Item.uploaderText(a) || a.produced_by, at: timeOf(a.updated_at || a.created_at), file: a,
        status: '', word: /for review/i.test((a.tags || []).join(' ')) || sentForReview.has(String(a.uri || '')) ? 'To review' : '', open: tr => openFile(a, project, files, tr) }); }
    const evidence = [...(wf.artifacts || []).filter(a => !HEX.test(String(a.uri || ''))).map(a => [a, timeOf(task.completed_at || task.updated_at)]), ...(review?.artifacts || []).map(a => [a, timeOf(review.submitted_at)])]; // a stored file on the result is the team's Artifacts list's to show (it lists a file shared by two tasks under the newest, as the row's file count does); one sent with a review is shown here as before
    for (const [a, at] of evidence) { const uri = String(a.uri || ''), name = String(a.name || uri || 'Result'), who = review?.submitted_by || task.assigned_to || '';
        if (uri && seen.has(uri)) continue; if (uri) seen.add(uri);
        if (HEX.test(uri)) { const f = { name, uri, media_type: a.media_type, task_id: task.id }; files.push(f); rows.push({ key: `a:${uri}`, kind: 'File', type: Item.typeText(f), icon: fileIcon(a.media_type), title: name, agent: who, at, file: f, word: review?.artifacts?.includes(a) ? 'To review' : '', open: tr => openFile(f, project, files, tr) }); }
        else if (WEB.test(uri)) rows.push({ key: `l:${uri}`, kind: 'Link', icon: 'code', title: name, agent: who, at, open: () => window.open(uri, '_blank', 'noopener,noreferrer') });
        else if (a.content) rows.push({ key: `r:${name}:${rows.length}`, kind: 'Result', icon: 'message', title: name, agent: who, at, open: () => showText(name, String(a.content)) }); }
    if (!rows.length) return null;
    // the work handed to the task names its task when that task can be read (the workflow carries only its number)
    Promise.all(inputs.map(row => boardFetch(identityKey(server, row.board), `/tasks/${pathId(row.id)}`).then(r => r.ok ? r.json() : null).catch(() => null).then(t => { if (t?.title) { row.title = t.title; row.agent = t.assigned_to || t.worked_by || t.completed_by; row.at = timeOf(t.updated_at); } })))
        .then(() => { if (inputs.length && section.isConnected) draw(); });

    const section = el('div', 'team-task-linked'), head = el('h3', 'goals-sub', `Linked (${rows.length})`); head.id = `team-task-linked-head-${Number(task.id)}`;
    const st = { selected: new Set(), rowCache: new Map(), confirming: -1, choices: null, sort: { key: 'time', dir: 'desc' }, group: '', select: false };
    const canSelect = r => !!r.task || !!r.file?.uri && HEX.test(r.file.uri);
    const actions = [...TB.taskBulkActions(project, () => { st.selected.clear(); ctx.onChanged?.(); }).map(a => ({ ...a, hidden: chosen => chosen.some(r => !r.task), run: (chosen, ...rest) => a.run(chosen.map(r => ({ id: r.id })), ...rest) })),
        { label: 'Download', hidden: chosen => chosen.some(r => !r.file), run: async chosen => { const dl = await importOnce('./artifact_download.js'); for (const r of chosen) { const l = Item.linkOfItem(r.file, { server, project }); if (l?.preview) await dl.downloadArtifact(l.url, Item.readableName(r.file)).catch(() => {}); } st.selected.clear(); draw(); } }];
    const bar = el('div', 'dt-bar'), live = el('span', 'sr-only'); bar.hidden = true; live.setAttribute('role', 'status');
    const drawBar = selectionBar({ bar, live, sel: { actions, ...(isPhoneLayout() ? { iconBar: true, clearLabel: 'Cancel' } : {}) }, st, clear: () => { st.selected.clear(); draw(); } });
    const tools = el('div', 'team-task-linked-bar'); tools.setAttribute('role', 'toolbar'); tools.setAttribute('aria-label', 'Linked order and grouping');
    const body = el('div');
    section.append(head, tools, bar, body, live);

    const SORTS = [['time', 'desc', 'Updated ↓'], ['time', 'asc', 'Updated ↑'], ['name', 'asc', 'Name'], ['kind', 'asc', 'Kind'], ['agent', 'asc', 'Agent'], ['status', 'asc', 'Status']];
    const value = (r, key) => key === 'time' ? r.at : key === 'kind' ? KINDS.indexOf(r.kind) : key === 'status' ? (STATUS(r.status)?.text || r.word || '') : String((key === 'agent' ? r.agent : r.title) || '').toLowerCase();
    const sorted = () => { const { key, dir } = st.sort, k = dir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => { const x = value(a, key), y = value(b, key); if (key === 'time' && !x !== !y) return x ? -1 : 1; return x < y ? -k : x > y ? k : 0; }); }; // a row with no time goes last either way

    function model(r, phone, depth) {
        const s = STATUS(r.status), word = s ? s.text : r.word;
        const m = { kind: r.task || r.kind === 'Input' || r.kind === 'Blocked by' ? 'task' : 'item', kindLabel: r.kind, key: r.key, id: r.id, state: r.status, file: r.icon, title: r.title, badges: r.badges || [], depth,
            status: word ? { text: word, tone: s ? s.tone : /review/i.test(word) ? 'blue' : 'neutral' } : null, time: r.at ? { at: r.at } : null, done: r.status === 'completed',
            data: { 'linked-kind': r.kind, ...(r.at ? { at: r.at } : {}), ...(r.task ? { 'task-id': String(r.id) } : {}) },
            open: { run: tr => { const p = r.open(tr); if (p?.catch) p.catch(() => {}); }, label: `Open ${r.title}` },
            select: { checked: st.selected.has(r.key), disabled: !canSelect(r), label: `Select ${r.title}`, onChange: on => { if (on && canSelect(r)) st.selected.add(r.key); else st.selected.delete(r.key); sync(); } } };
        const kindWords = r.type && r.type !== r.kind ? `${r.kind} · ${r.type}` : r.kind;
        if (phone) { m.context = [kindWords]; m.agent = r.agent ? { node: R.parts.agentNode({ name: r.agent }, true) } : null; }
        else m.cols = [{ key: 'kind', text: kindWords }, { key: 'agent', text: r.agent || '—' }]; // the agent is a column of the grid, its name as plain text as the approved mock shows (no avatar: UI/UX on bc244b7e8d)
        return m;
    }
    let list = null;
    function sync() {
        for (const row of list.querySelectorAll('.ir-row[data-linked-kind]')) { const on = st.selected.has(row.dataset.rowKey), box = row.querySelector('[data-ir-ctl=select]'); row.classList.toggle('ir-selected', on); if (box) box.checked = on; }
        const all = list.querySelector('.ir-head [data-ir-ctl=selectall]'), mine = rows.filter(canSelect); if (all) { all.checked = mine.length > 0 && mine.every(r => st.selected.has(r.key)); all.indeterminate = !all.checked && mine.some(r => st.selected.has(r.key)); }
        list.classList.toggle('ir-selecting', st.select || st.selected.size > 0); drawBar();
    }
    function draw() {
        const phone = isPhoneLayout(), narrow = phone || (section.clientWidth > 0 && section.clientWidth < NARROW_PX), table = !narrow, grouped = st.group === 'kind'; st.narrow = narrow;
        for (const r of rows) st.rowCache.set(r.key, r);
        head.textContent = `Linked (${rows.length})`;
        list = modeRows.rowList({ label: `Linked to task ${task.id}, ${rows.length}`, table, select: true, fold: false, cls: 'linked-rows' });
        if (table) {
            list.style.setProperty('--ir-cols', 'var(--ir-sel-cw) minmax(15rem, 2.6fr) minmax(7rem, 9rem) minmax(5rem, 8.5rem) 114px 62px');
            const mine = rows.filter(canSelect);
            list.append(modeRows.rowHeader({ columns: [{ key: 'name', label: 'Name', sort: true }, { key: 'kind', label: 'Kind', sort: true }, { key: 'agent', label: 'Agent', sort: true }, { key: 'status', label: 'Status', sort: true }, { key: 'time', label: 'Updated', sort: true, align: 'end', firstDir: 'desc' }],
                sort: st.sort, onSort: (key, dir) => { st.sort = { key, dir }; draw(); },
                select: { checked: mine.length > 0 && mine.every(r => st.selected.has(r.key)), indeterminate: mine.some(r => st.selected.has(r.key)) && !mine.every(r => st.selected.has(r.key)), label: 'Select all linked', onChange: on => { for (const r of mine) on ? st.selected.add(r.key) : st.selected.delete(r.key); sync(); } } }));
        }
        const order = sorted();
        if (!grouped) for (const r of order) list.append(modeRows.rowOf(model(r, narrow, 0), { table, phone }).row);
        else for (const kind of KINDS) { const of = order.filter(r => r.kind === kind); if (!of.length) continue;
            const h = modeRows.rowOf({ kind: 'item', kindLabel: 'Kind', key: `k:${kind}`, title: `${kind} (${of.length})`, icon: 'bookmark', data: { 'linked-group': kind } }, { table, phone, span: 1 }).row;
            list.append(h, ...of.map(r => modeRows.rowOf(model(r, narrow, 1), { table, phone }).row)); }
        body.replaceChildren(list);
        if (total > stored.length) body.append(el('p', 'goals-note', `Showing ${stored.length} of ${total} files. The rest are in the team's Artifacts tab.`));
        tools.replaceChildren(...(narrow ? [sortPick()] : []), button('btn btn-small team-task-linked-group', `${phone ? 'Group' : 'Group by'}: ${grouped ? 'Kind' : 'None'}`, () => { st.group = grouped ? '' : 'kind'; draw(); }),
            ...(phone ? [] : [button('btn btn-small dt-select-toggle', st.select ? 'Done' : 'Select', () => { st.select = !st.select; if (!st.select) st.selected.clear(); draw(); })]));
        tools.querySelector('.team-task-linked-group').setAttribute('aria-pressed', String(grouped));
        sync();
    }
    function sortPick() { // a phone (or a narrow list) has no column heads: the team Tasks tab's Sort select
        const pick = el('select', 'field list-bar-select tasks-sort-select'), cur = `${st.sort.key}:${st.sort.dir}`; pick.setAttribute('aria-label', 'Sort linked');
        for (const [k, d, words] of SORTS) { const o = el('option', null, `Sort: ${words}`); o.value = `${k}:${d}`; o.selected = o.value === cur; pick.append(o); }
        pick.addEventListener('change', () => { const [key, dir] = pick.value.split(':'); st.sort = { key, dir }; draw(); });
        return pick;
    }
    draw();
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { const n = isPhoneLayout() || (section.clientWidth > 0 && section.clientWidth < NARROW_PX); if (n !== st.narrow) draw(); }).observe(section); // placed on the page, or the pane resized
    return section;
}
