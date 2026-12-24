/* The local Playbooks library (#26302, approved mock B). The intake's matching
 * order is kept; filters only hide rows. Every file/ask word is text, never HTML. */
import { importOnce } from './import_once.js';
import { go } from './nav.js';
import { isCloud } from './server_base.js';
import { showView, copyText, showToast } from './utils.js';
import { loadStyles } from './lazy_styles.js';
import { shortWhen } from './when_text.js';
await loadStyles('automation_playbooks.css');
const DT = await importOnce('./data_table.js');
const DL = await importOnce('./docs_link.js');
const t = (tag, cls, words) => DT.el(tag, cls, words);
const route = id => ({ view: 'automations', folder: 'playbooks', ...(id ? { id } : {}) });
const changes = new Set();
let data = [], loaded = false, failed = false, pending = null, ownFolder = '', mode = 'all', bar = null, seq = 0;
export const onChanged = fn => changes.add(fn);
const notify = () => { for (const fn of changes) fn(); };
export const list = () => data;
export const count = () => loaded && !failed ? data.length : null;
export function refresh() {
    if (isCloud()) return Promise.resolve();
    if (pending) return pending;
    pending = fetch('/api/playbooks').then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status)))).then(d => {
        data = Array.isArray(d.playbooks) ? d.playbooks : []; ownFolder = d.own_folder || ''; loaded = true; failed = false;
    }).catch(() => { loaded = true; failed = true; }).finally(() => { pending = null; notify(); });
    return pending;
}
export function rows(q) {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    return data.filter(p => (mode === 'all' || p.state === mode) && words.every(w => [p.name, p.source, p.template, ...Object.values(p.match || {}).flat()].join(' ').toLowerCase().includes(w)));
}
const button = (words, run, cls = 'btn btn-small') => { const b = t('button', cls, words); b.type = 'button'; b.addEventListener('click', e => { e.stopPropagation(); run(); }); return b; };
const link = (words, run) => button(words, run, 'pb-link');
const description = "A playbook is a reusable YAML template that defines your team's workflow steps, agents, and rules.";
const doc = () => go({ view: 'docs', id: 'playbooks' });
const status = p => p.state !== 'invalid' && p.waiting_approval ? t('span', 'chip ask-chip ask-chip-warn', 'Waiting for approval') : t('span', p.state === 'invalid' ? 'chip ir-tone-red' : 'chip ir-tone-green', p.state === 'invalid' ? 'Does not load' : 'Ready');
const notes = p => (p.notes || []).length ? t('span', 'chip ask-chip ask-chip-warn', `${p.notes.length} note${p.notes.length === 1 ? '' : 's'}`) : null;
const asksWord = p => p.ask_count == null ? 'Ask count unavailable' : !p.ask_count ? 'No ask yet' : `${p.ask_count} ask${p.ask_count === 1 ? '' : 's'}${p.last_ask ? ' · last ' + shortWhen(p.last_ask) : ''}`;
const showAsks = p => importOnce('./automations.js').then(m => m.showAsksForPlaybook(p));
export const takes = p => p.any ? 'every ask' : [p.source ? `${p.source} asks` : 'asks', ...Object.entries(p.match || {}).map(([field, values]) => `${field} ${values.join(' or ')}`)].join(' · ');
const steps = p => p.workflow?.Steps || (p.rules?.reviewers ? [{ Name: 'review', On: 'task.complete', Level: p.rules.reviewers_level || p.rules.level, Approvals: { Count: p.rules.reviewers } }] : []).concat((p.rules?.evidence || []).map(kind => ({ Name: kind, On: 'task.submit_review', Level: p.rules.evidence_levels?.[kind] || p.rules.evidence_level || p.rules.level, Needs: { ['task.evidence.' + kind]: kind === 'commit' ? 'sha' : 'link' } })));
const level = (s, p) => s.Level || p.workflow?.Level || p.rules?.level || 'warn';
const ruleSummary = p => { const ss = steps(p); if (!ss.length) return 'No task rules'; const levels = new Set(ss.map(s => level(s, p))); return `Rules: ${ss.map(s => s.Name).join(', ')} (${levels.size > 1 ? 'levels vary' : levels.has('require') ? 'required' : levels.has('off') ? 'off' : 'warns'})`; };
const ordinal = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
const capWords = xs => (xs || []).map(x => ({ file_read: 'Read files', file_write: 'write files', git_write: 'git write', web_access: 'web access', agent_spawn: 'start agents', notebook: 'notebooks', shell: 'shell commands' })[x] || x).join(', ');
const starts = p => `Starts ${p.template} · ${Object.entries(p.models || {}).sort(([a], [b]) => a === 'Orchestrator' ? -1 : b === 'Orchestrator' ? 1 : a.localeCompare(b)).map(([name, model]) => `${name} ${model}`).join(' · ') || "the template's models"}`;

export function toolbar(q, onSearch) {
    if (!bar) {
        bar = t('div', 'pb-toolbar');
        const head = t('div', 'toolbar list-bar-search-row page-header'), title = t('span', 'inbox-folder-head'), h = t('h2', null, 'Playbooks'); h.id = 'group-table-title'; h.tabIndex = -1;
        const n = t('span', 'session-group-count'); n.dataset.pbCount = '';
        const info = t('span', 'pb-info', 'i'); info.title = description; info.setAttribute('aria-label', info.title);
        title.append(h, n, info);
        const docs = DL.docsButton('playbooks'); docs.classList.add('pb-doc'); head.append(title, docs);
        const search = t('input', 'field pb-search'); search.type = 'search'; search.placeholder = 'Search playbooks'; search.setAttribute('aria-label', 'Search playbooks'); search.addEventListener('input', () => onSearch(search.value));
        const label = t('label', 'pb-show'), select = t('select', 'field'); select.setAttribute('aria-label', 'Show playbooks');
        for (const [value, words] of [['all', 'All'], ['ready', 'Ready'], ['invalid', 'Does not load']]) { const o = t('option', null, words); o.value = value; select.append(o); }
        select.addEventListener('change', () => { mode = select.value; notify(); }); label.append('Show: ', select); bar.append(head, search, label);
    }
    const input = bar.querySelector('input'); if (input.value !== q) input.value = q;
    const n = bar.querySelector('[data-pb-count]'); n.hidden = !loaded || failed; n.textContent = String(rows(q).length);
    return { node: bar, signature: JSON.stringify([q, mode, loaded, failed]) };
}

function empty(q) {
    const box = t('div', 'empty-state empty-state-tight empty-state-file pane pane-frame');
    if (!loaded || failed) { box.append(t('p', 'empty-state-line', failed ? 'The playbooks could not be read.' : 'Reading the playbooks.')); if (failed) box.append(button('Try again', refresh)); return box; }
    if (q || mode !== 'all') { box.append(t('p', 'empty-state-line', 'No playbook matches the search and filter.')); return box; }
    box.classList.add('pb-guide');
    const start = t('p', 'pb-start');
    start.append('Save your template as ', t('code', null, 'bug-report.yaml'), ' in one of these folders. Use ', t('code', null, 'name: bug-report'), ' inside the file.');
    const folders = t('dl', 'pb-locations');
    const repo = t('dd'), personal = t('dd');
    repo.append(t('code', null, '.coral/playbooks/'), t('p', null, 'Share it with your team from the repository root.'));
    const hint = t('p');
    hint.append('Set ', t('code', null, 'team.dir'), ' to the folder where the team should work.');
    personal.append(pathLine(ownFolder), hint);
    folders.append(t('dt', null, 'Repository'), repo, t('dt', null, 'Personal'), personal);
    box.append(t('h3', 'empty-state-line', 'No playbook yet.'), t('p', null, description),
        t('p', null, 'For example, route each bug report to a developer and require a review before closing it.'),
        link('How to write a playbook', doc), start, folders);
    return box;
}
function askLink(p) { if (p.state === 'invalid') return t('span'); return p.ask_count ? link(asksWord(p), () => showAsks(p)) : t('span', 'pb-muted', asksWord(p)); }
function summary(p) {
    const box = t('div', 'pb-summary'), first = t('div', 'pb-summary-top');
    first.append(DT.primaryButton(p.name, `Open ${p.name}`), t('span', 'pb-muted', p.state === 'invalid' ? 'takes no asks until the file loads' : `Takes ${takes(p)}`));
    box.append(first, p.state === 'invalid' ? t('div', 'pb-problem', p.reason) : t('div', 'pb-muted', `${starts(p)} · ${ruleSummary(p)}`));
    return box;
}
function phoneExtra(p) {
    const box = t('div', 'pb-phone-extra');
    if (p.state === 'invalid') box.append(t('p', 'pb-problem', p.reason));
    else box.append(t('p', 'pb-muted', `Takes ${takes(p)}`), t('p', 'pb-muted', starts(p)), t('p', 'pb-muted', ruleSummary(p)));
    const last = t('div', 'pb-last'); last.append(status(p)); const note = notes(p); if (note) last.append(note); last.append(askLink(p)); box.append(last); return box;
}
export function table({ rows: shown, q, state, open }) {
    return { title: 'Playbooks', headless: true, rows: shown, signature: JSON.stringify([loaded, failed, shown]), node: () => {
        const root = t('div', 'playbooks-list');
        if (!shown.length) { root.append(empty(q)); return root; }
        if (failed) root.append(t('p', 'notice notice-error', 'These are the last playbooks read. The refresh failed.'), button('Try again', refresh));
        root.append(t('p', 'pb-intro', "An ask goes to the first playbook that takes it, in this order: this Coral's folder, then each repository. Read only: to change a playbook, edit its file."));
        const frame = t('div', 'pane pane-frame pb-groups'); root.append(frame);
        const groups = new Map(); for (const p of shown) { if (!groups.has(p.folder)) groups.set(p.folder, []); groups.get(p.folder).push(p); }
        for (const [folder, items] of groups) {
            const group = t('section', 'pb-group'), h = t('div', 'group-head'); h.append(t('b', null, items[0].group), t('code', 'pb-folder', folder)); if (items[0].group === 'This Coral') h.append(t('span', 'pb-muted pb-first', 'checked first')); group.append(h);
            const table = DT.dataTable({ label: `Playbooks in ${items[0].group}`, rows: items, rowKey: p => p.id, rowName: p => `${p.name}, ${p.state === 'invalid' ? 'Does not load' : 'Ready'}`, state, keepOrder: true, oneLine: true, resize: true, bare: true,
                decorate: (p, tr) => tr.classList.toggle('pb-invalid', p.state === 'invalid'),
                rowModes: { kind: 'item', file: 'code', kindLabel: 'Playbook', normalReviewed: true }, open,
                columns: [{ key: 'order', label: 'Order', width: '2.5rem', cell: p => p.order ? String(p.order) : '–' }, { key: 'playbook', label: 'Playbook', width: 'grow', primary: true, cell: summary }, { key: 'asks', label: 'Asks', width: '12rem', cell: askLink }, { key: 'load', label: 'State', width: '8rem', cell: p => { const c = t('span', 'pb-last'); const note = notes(p); if (note) c.append(note); c.append(status(p)); return c; } }],
                mail: p => ({ lead: { text: p.name }, kindIcon: t('b', 'pb-order', p.order ? String(p.order) : '–'), title: p.name, snippet: '', time: p.ask_count && p.last_ask ? shortWhen(p.last_ask) : '', extra: phoneExtra(p) }),
            }).el; table.classList.add('pb-table'); group.append(table); frame.append(group);
        }
        return root;
    } };
}

const pathLine = path => { const line = t('div', 'pb-path'); line.append(t('code', null, path), button('Copy path', () => copyText(path).then(ok => showToast(ok ? 'Path copied' : 'Could not copy the path', !ok)))); return line; };
const section = (title, content) => { const sec = t('section', 'pb-section'); sec.append(t('h3', null, title), content); return sec; };
const eventWords = on => ({ 'task.create': 'When a shared task is created', 'task.submit_review': 'When a task is sent for review', 'task.complete': 'When a task is completed', 'goal.all_tasks_done': "When all the goal's tasks are done" })[on] || on;
const join = xs => xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs.at(-1);
function needsWords(s) {
    const words = Object.entries(s.Needs || {}).map(([field, check]) => ({ 'task.goal': 'a goal', 'task.body': check.startsWith('min_chars:') ? `a body of ${check.split(':')[1].trim()} characters or more` : 'a non-empty body', 'task.acceptance': 'acceptance', 'task.worktree': 'a worktree', 'task.evidence.pull_request': 'a pull request link', 'task.evidence.commit': 'a commit' })[field] || `${field}: ${check}`);
    if (s.Approvals) words.push(`${s.Approvals.Count} approval${s.Approvals.Count === 1 ? '' : 's'}${s.Approvals.From?.length ? ' from ' + join(s.Approvals.From) : ''}`);
    if (s.Ask) words.push('the Operator approves'); if (s.Do) words.push('close the goal'); if (s.By?.length) words.push('a move by ' + join(s.By));
    return join(words);
}
function memberRow(m) { const row = t('div', 'pb-member'); row.append(t('b', null, m.name), t('span', null, m.model || "The template's"), t('span', 'pb-muted', m.inherited ? "The template's" : `${m.allow?.length ? 'Can use ' + capWords(m.allow) : 'No tools'}${m.deny?.length ? ' · never ' + capWords(m.deny) : ''}`)); return row; }
/* A team template an agent made starts no team until the Operator approves these exact agents (task #26535). Every word is text; the approval carries the hash of what is shown. */
function approvalNotice(p) {
    const w = p.waiting_approval, box = t('div', 'notice notice-info'), body = t('div', 'notice-body');
    body.append(t('b', null, `${w.created_by || 'An agent'} made the team template ${w.name}. It starts no team until you approve it.`), t('p', 'pb-muted', 'Each member starts with the limits of whoever launches it: the template cannot give more. Read the members and their prompts, then approve.'));
    for (const m of w.agents || []) { const row = t('div', 'pb-member'); row.append(t('b', null, m.name), t('span', null, `${m.agent_type}${m.model ? ' · ' + m.model : ''}`)); body.append(row); if (m.prompt) body.append(t('pre', 'pb-yaml', m.prompt)); if (m.knowledge) body.append(t('p', 'pb-muted', `${m.name} also reads this as knowledge:`), t('pre', 'pb-yaml', m.knowledge)); for (const r of m.reminders || []) body.append(t('p', 'pb-muted', `${m.name} is woken with this reminder${r.kind || r.at ? ' (' + [r.kind, r.at].filter(Boolean).join(', ') + ')' : ''}:`), t('pre', 'pb-yaml', r.text)); }
    const approve = button('Approve this template', () => {
        approve.disabled = true;
        fetch(`/api/team-templates/${encodeURIComponent(w.slug)}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hash: w.hash }) })
            .then(r => { showToast(r.ok ? 'Template approved' : r.status === 409 ? 'The template changed. Read it again before approving.' : 'Could not approve the template', !r.ok); })
            .catch(() => showToast('Could not approve the template', true))
            .finally(() => { refresh(); open(p.id); });
    }, 'btn btn-small btn-primary');
    box.append(body, approve); return box;
}
function detail(d) {
    const p = d.playbook, page = t('article', 'pb-page');
    page.append(link('‹ Playbooks', () => go(route())));
    const head = t('header', 'pb-detail-head'), h = t('h2', null, p.name); h.tabIndex = -1; head.append(h, status(p)); if (p.ask_count) head.append(link(`See its ${p.ask_count} asks`, () => showAsks(p))); page.append(head);
    if (p.state === 'invalid') { const reason = t('div', 'notice notice-error'), body = t('div', 'notice-body'); body.append(t('b', null, 'This file does not load, so it takes no asks.'), t('p', null, p.reason), t('p', null, 'Fix the file and open this page again: Coral reads it at the next ask. The other playbooks still work.')); reason.append(body); page.append(reason); }
    else {
        const facts = t('div', 'facts pb-facts');
        for (const [label, words] of [['Lives in', p.group], ['Order', `${ordinal(p.order)} of ${d.matching_total} · first match wins`], ['Takes', takes(p)], ['Asks', asksWord(p)]]) { const fact = t('div', 'pane pane-frame'); fact.append(t('span', 'pb-muted', label), label === 'Asks' ? askLink(p) : t('b', null, words)); facts.append(fact); } page.append(facts);
    }
    page.append(section('File', pathLine(p.path))); if (p.state !== 'invalid') page.append(t('p', 'pb-muted', 'Read only. To change this playbook, edit the file: Coral reads it again at the next ask.'));
    if (p.state !== 'invalid') {
        const team = t('div', 'pane pane-frame pb-panel'); const template = t('p'); template.append('Template ', t('b', null, p.template), ' · works in ', t('code', null, d.working_dir), ' · Task queue mode'); team.append(template);
        const labels = t('div', 'pb-member pb-muted'); labels.append(t('span', null, 'Member'), t('span', null, 'Model'), t('span', null, 'Can use')); team.append(labels);
        const changed = m => Object.hasOwn(p.models || {}, m.name) || !m.inherited;
        const members = [...(d.members || [])].sort((a, b) => Number(changed(b)) - Number(changed(a))); for (const m of members.slice(0, 3)) team.append(memberRow(m));
        if (members.length > 3) { const more = t('details', 'pb-members-more'), summary = t('summary', null, `${members.length - 3} other members`); more.append(summary); for (const m of members.slice(3)) more.append(memberRow(m)); team.append(more); }
        if (p.waiting_approval) page.append(approvalNotice(p));
        page.append(section('Team it starts', team));
        const rules = t('div', 'pane pane-frame pb-panel'), ruleHead = t('div', 'pb-rule pb-muted'); for (const word of ['Rule', 'Checked', 'Needs', '']) ruleHead.append(t('span', null, word)); rules.append(ruleHead);
        for (const s of steps(p)) { const row = t('div', 'pb-rule'); row.append(t('b', null, s.Name), t('span', null, eventWords(s.On)), t('span', null, needsWords(s)), t('span', 'chip', level(s, p) === 'require' ? 'Required' : level(s, p) === 'off' ? 'Off' : 'Warns')); rules.append(row); }
        if (!steps(p).length) rules.append(t('p', 'pb-muted', 'No task rules.')); else rules.append(t('p', 'pb-muted', `Any other check ${p.workflow?.Level === 'require' ? 'is required' : p.workflow?.Level === 'off' ? 'is off' : 'only warns'}.`));
        const ruleSection = section('Task rules', rules); ruleSection.querySelector('h3').append(t('span', 'session-group-count', String(steps(p).length)));
        page.append(ruleSection, section('Brief for the Orchestrator', t('p', 'pane pane-frame pb-panel', d.brief || 'No brief.')));
        if (p.notes?.length) { const ul = t('ul', 'pane pane-frame pb-panel'); for (const note of p.notes) ul.append(t('li', null, note)); page.append(section('Notes', ul)); }
    }
    const text = t('div', 'pb-file-text'), copy = button('Copy text', () => copyText(d.text).then(ok => showToast(ok ? 'Text copied' : 'Could not copy the text', !ok))), pre = t('pre', 'pb-yaml'); copy.disabled = !d.text_available;
    const line = /\bline (\d+)\b/i.exec(p.reason || '');
    if (d.text_available && line) String(d.text).split('\n').forEach((words, i) => pre.append(i + 1 === Number(line[1]) ? t('mark', null, words + '\n') : words + '\n'));
    else pre.textContent = d.text_available ? d.text : 'This file could not be read as a regular file of 64 KB or less.';
    text.append(copy, pre); page.append(section("The file's text", text)); return page;
}
export function leave() { seq++; const host = document.getElementById('playbook-detail'); if (host) { host.hidden = true; host.replaceChildren(); } for (const id of ['scheduler-detail', 'sched-view-header']) { const el = document.getElementById(id); if (el) el.hidden = false; } }
export async function open(id) {
    if (isCloud()) return false;
    const at = ++seq; let response, d;
    try { response = await fetch(`/api/playbooks/${encodeURIComponent(id)}`); if (response.ok) d = await response.json(); } catch { /* The page below names the failed read. */ }
    if (at !== seq) return true; if (response?.status === 404) return false;
    showView('scheduler-view'); for (const key of ['scheduler-detail', 'sched-view-header']) { const el = document.getElementById(key); if (el) el.hidden = true; }
    let host = document.getElementById('playbook-detail'); if (!host) { host = t('div', 'pb-detail-host'); host.id = 'playbook-detail'; document.getElementById('scheduler-view')?.append(host); }
    host.hidden = false; host.replaceChildren(d?.playbook ? detail(d) : t('p', 'empty-state', 'This playbook could not be read. Try again in a moment.')); host.querySelector('h2')?.focus({ preventScroll: true }); return true;
}
export async function fromAsk(a) {
    await refresh(); if (failed) { go(route()); showToast('The playbooks could not be read. Try again.'); return; } const candidates = data.filter(p => p.name === a.playbook && (!a.playbook_file || p.file_label === a.playbook_file));
    const exact = candidates.filter(p => p.hash === a.playbook_hash);
    if (candidates.length === 1 || exact.length === 1) go(route((exact[0] || candidates[0]).id));
    else { go(route()); showToast(candidates.length ? 'More than one file has that name. Choose its repository in Playbooks.' : 'That playbook file is no longer in the library.'); }
}
