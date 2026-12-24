import { copyWithToast } from './copied_note.js';
/* Automations > Asks (task #24794, goal #382; the approved mock's option A, task #24791): every ask posted to POST /api/intake, the ones no playbook took among them, as one list of shared rows, and each
 * ask's page: four facts, a line of five steps that shows where it stands, its goal's tasks with their evidence, one list of the rule warnings (refusals and overrides come with slice 2, task #24790), and the
 * close-out with the report and the callback. Read from GET /api/intakes and GET /api/intakes/{id}; the one write is "Send again" for a callback that failed (the Operator's, POST .../callback/retry).
 * Every word on these rows came from an ask, a task or an agent: it is drawn with textContent, never as markup. automations.js draws the folder and routes /automations/asks/<id> here. */
import { importOnce } from './import_once.js';
import { go } from './nav.js';
import { loadStyles } from './lazy_styles.js';
import { shortWhen } from './when_text.js';
import { showView } from './utils.js';
await loadStyles('automation_asks.css');
const DT = await importOnce('./data_table.js');
const { parts } = await importOnce('./inbox_row.js');
// The Ask page's picker travels in the Settings bundle. Load it with that page's read,
// not the Asks list: the picker still exists on first draw (#24930), without fetching Settings for Automations.
let RowSize = null;
const rowSizeReady = () => importOnce('./row_size.js').then(m => { RowSize = m; }, () => {});

// ── The list, read from the computer ────────────────────────────────────
let playbookScope = null;
export const setPlaybookScope = (name, file) => { const next = name && file ? { name, file } : null; if (JSON.stringify(next) !== JSON.stringify(playbookScope)) { playbookScope = next; loaded = false; asks = []; } };
export const hasPlaybookScope = () => !!playbookScope;
const openPlaybook = a => importOnce('./automation_playbooks.js').then(m => m.fromAsk(a));
let asks = [], running = 0, loaded = false, failed = false, pending = null, pendingKey = null, readSeq = 0;
const listeners = new Set();
export const onAsksChanged = fn => listeners.add(fn);
export const askList = () => asks;
export const askInfo = () => ({ loaded, failed, running });
/** Read the list again (one read at a time); the folder redraws when it comes. */
export function refreshAsks() {
    const key = playbookScope ? new URLSearchParams({ playbook: playbookScope.name, file: playbookScope.file }).toString() : '';
    if (pending && pendingKey === key) return pending;
    const seq = ++readSeq; pendingKey = key;
    pending = fetch('/api/intakes' + (key ? '?' + key : '')).then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status)))).then(d => {
        if (!key) running = Number(d.running) || 0;
        if (seq !== readSeq) return;
        asks = Array.isArray(d.asks) ? d.asks : []; loaded = true; failed = false;
    }).catch(() => { if (seq === readSeq) { loaded = true; failed = true; } }).finally(() => { if (seq === readSeq) { pending = null; for (const f of listeners) f(); } });
    return pending;
}

// ── Words ───────────────────────────────────────────────────────────────
export const STATUS_WORD = { running: 'Running', waiting_for_you: 'Waiting for you', reported: 'Reported', callback_failed: 'Callback failed', closing: 'Reporting back', no_playbook: 'No playbook', no_goal: 'No goal' };
const STATUS_CLASS = { running: 'goal-state-task-active', waiting_for_you: 'ask-state-waiting', reported: 'goal-state-task-done ask-tone-ok', callback_failed: 'team-state-bad', closing: 'goal-state-task-active' };
/** The pills: Done is every ask whose goal closed (reported, reporting back, or a callback that failed). */
export const PILLS = [{ key: 'all', label: 'All' }, { key: 'running', label: 'Running' }, { key: 'waiting_for_you', label: 'Waiting for you' }, { key: 'done', label: 'Done' }, { key: 'no_playbook', label: 'No playbook' }];
const inPill = (a, pill) => !pill || pill === 'all' || (pill === 'done' ? ['reported', 'callback_failed', 'closing'].includes(a.status) : a.status === pill);
const sourceWords = a => [a.source, a.ext_id].filter(Boolean).join(' ');
const statusChip = a => DT.chip(STATUS_WORD[a.status] || a.status, STATUS_CLASS[a.status] || '');
/** The page's head says the status as the mock's filled pill (a list row's chip is filled by the shared rows). */
const HEAD_TONE = { running: 'ask-chip-pr', waiting_for_you: 'ask-chip-warn', reported: 'ask-chip-ok', callback_failed: 'ask-chip-refused' };
const headChip = a => DT.el('span', `chip ask-chip ask-head-state ${HEAD_TONE[a.status] || 'ask-chip-plain'}`, STATUS_WORD[a.status] || a.status);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const ruleChips = a => {
    const box = DT.el('span', 'ask-rule-chips');
    if (a.warnings) box.append(DT.el('span', 'chip ask-chip ask-chip-warn', plural(a.warnings, 'warning', 'warnings')));
    if (a.refused) box.append(DT.el('span', 'chip ask-chip ask-chip-refused', `${a.refused} refused`));
    if (a.overrides) box.append(DT.el('span', 'chip ask-chip ask-chip-override', plural(a.overrides, 'override', 'overrides')));
    return box;
};
const progress = a => {
    const box = DT.el('span', 'ask-progress'), bar = DT.el('span', 'ask-bar'), fill = DT.el('i');
    fill.style.width = `${a.tasks_total ? Math.round((100 * a.tasks_done) / a.tasks_total) : 0}%`; bar.setAttribute('aria-hidden', 'true'); bar.append(fill);
    box.append(bar, DT.el('b', null, `${a.tasks_done}/${a.tasks_total}`), DT.el('span', 'ask-word', ' tasks')); // a Compact row says 4/6 (the bar and the word are a Normal row's)
    return box;
};
/** What the second line says after the goal's number: where the ask is beyond its status. */
const goalNote = a => (a.status === 'no_playbook' ? 'no playbook took it' : a.status === 'waiting_for_you' ? 'close the goal when it is handled' : a.status === 'callback_failed' ? 'the report is in Needs you'
    : a.status === 'reported' ? (a.slept_at ? 'team asleep' : 'the report is in Needs you') : a.status === 'closing' ? 'the report is on its way' : '');
const goalLine = a => {
    const span = DT.el('span', 'ask-goal-line');
    if (a.goal_id) span.textContent = `goal #${a.goal_id}${goalNote(a) ? ' · ' + goalNote(a) : ''}`;
    else span.textContent = goalNote(a);
    return span;
};

/** The rows on screen: the pill and the search words. */
export function askRows(pill, q) {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    return asks.filter(a => (!playbookScope || q !== playbookScope.name || (a.playbook === playbookScope.name && (!playbookScope.file || a.playbook_file === playbookScope.file))) && inPill(a, pill) && words.every(w => [a.title, a.source, a.ext_id, a.playbook, a.team, STATUS_WORD[a.status]].some(v => String(v || '').toLowerCase().includes(w))));
}
export const pillCounts = q => Object.fromEntries(PILLS.map(p => [p.key, askRows(p.key, q).length]));

/** The folder's table (the group table of Automations): one shared row an ask, Normal and Compact as the person chose, the phone's card on a phone. */
export function asksTable({ rows, narrowed, state, open }) {
    const info = askInfo();
    return { title: 'Asks', noun: ['ask', 'asks'], rows,
        empty: { line: !info.loaded ? 'Reading the asks.' : info.failed ? 'The asks could not be read.' : narrowed ? 'No ask matches the search.' : 'No ask yet.',
            hint: narrowed || !info.loaded || info.failed ? '' : 'An ask posted to POST /api/intake shows here: the playbook that took it, the team it started and how its work goes.' },
        signature: JSON.stringify([info, rows.map(a => [a.id, a.status, a.title, a.tasks_done, a.tasks_total, a.warnings, a.refused, a.overrides, a.team, a.updated_at, a.slept_at])]),
        node: () => { const node = DT.dataTable({ rowModes: { kind: 'item', file: 'intake', kindLabel: 'Ask', normalReviewed: true },
            label: `Asks, ${rows.length}`, rows, oneLine: true, resize: true, rowKey: a => a.id, rowName: a => `${a.title}, ${STATUS_WORD[a.status] || a.status}`, state, open,
            columns: [ // the Compact row's columns are the mock's; a Normal row puts the source and playbook after the title, the team, its Orchestrator, the status and the time on the right, and the tasks, the rule counts and the goal on its second line (automation_asks.css)
                { key: 'ask', label: 'Ask', primary: true, width: 'grow', cell: a => DT.primaryButton(a.title, `Open ${a.title}`),
                    subtitle: a => `${sourceWords(a)}${a.playbook ? ' \u00b7 playbook ' + a.playbook : ''}` },
                { key: 'source', label: 'Source', width: '8rem', dropAt: 62, tone: 'secondary', cell: sourceWords },
                { key: 'playbook', label: 'Playbook', width: '6rem', dropAt: 62, tone: 'secondary', cell: a => a.playbook ? askLink(a.playbook, () => openPlaybook(a)) : '\u2014' },
                { key: 'status', label: 'Status', width: 'content', cell: statusChip },
                { key: 'tasks', label: 'Tasks', width: '7rem', dropAt: 36, cell: a => (a.goal_id ? progress(a) : '\u2014') },
                { key: 'rules', label: 'Rules', width: '11rem', dropAt: 36, cell: a => { const box = DT.el('span', 'ask-rules-cell'); if (a.warnings || a.refused || a.overrides) box.append(ruleChips(a)); else box.append(DT.el('span', 'ask-none-word', '\u2014')); box.append(goalLine(a)); return box; } },
                { key: 'team', label: 'Team', width: '9rem', dropAt: 28, cell: a => { if (!a.team) return DT.el('span', 'ask-none-word', '\u2014'); const box = DT.el('span', 'ask-team-cell'); box.append(teamLink(a), DT.avatars([{ name: 'Orchestrator' }], `${a.team}'s Orchestrator`)); return box; } }, // a Normal row shows the team's Orchestrator beside it
                { key: 'created', label: 'Received', width: '5rem', tone: 'tertiary', cell: a => DT.el('span', 'dt-time', shortWhen(a.created_at)) },
            ],
            decorate: (a, tr) => { const sub = tr.querySelector('.dt-subtitle'); if (sub && a.playbook) sub.replaceChildren(sourceWords(a) + ' · playbook ', askLink(a.playbook, () => openPlaybook(a))); },
            mail: a => ({ lead: { text: a.title, name: a.source }, kindIcon: parts.kindIcon({ kind: 'item', file: 'intake', state: 'pending', title: a.title }), title: a.title, snippet: `${sourceWords(a)}${a.team ? ' · ' + a.team : ''}`, state: STATUS_WORD[a.status] || a.status,
                time: shortWhen(a.created_at), extra: phoneExtra(a) }),
        }).el;
            node.classList.add('asks-list'); // the Normal and Compact arrangement of this list's cells (automation_asks.css)
            return node;
        } };
}
/** A phone row under its line, as the mock: the progress, then the status and the rule counts (the status word is said in the row's name; its chip is drawn here, beside the counts). */
const phoneExtra = a => { const box = DT.el('span', 'ask-phone-line'); if (a.playbook) box.append(askLink('Playbook ' + a.playbook, () => openPlaybook(a))); if (a.goal_id) box.append(progress(a)); const chips = DT.el('span', 'ask-phone-chips'); chips.append(headChip(a), ruleChips(a)); box.append(chips); return box; };
const askLink = (text, run) => { const b = DT.link(text, run); b.classList.add('ask-link'); return b; }; // the page's own links (a crumb, goal #N, task #N): their colour is the page's, not the table's
const teamLink = a => { const b = DT.link(a.team, () => go({ view: 'team', id: a.board_id, sub: null })); b.classList.add('ask-team-link'); return b; };

// ── One ask's page ──────────────────────────────────────────────────────
let openId = null, pageSeq = 0;
const host = () => document.getElementById('ask-detail');

/** Leave the ask's page: the job page's own box comes back. */
export function leaveAsk() {
    openId = null; pageSeq++;
    const h = host(); if (h) { h.hidden = true; h.replaceChildren(); }
    const sched = document.getElementById('scheduler-detail'), head = document.getElementById('sched-view-header');
    if (sched) sched.hidden = false; if (head) head.hidden = false;
}

/** Open the ask's page in the Automations view; false when there is no such ask. */
export async function openAsk(id) {
    const seq = ++pageSeq;
    const [r] = await Promise.all([fetch(`/api/intakes/${encodeURIComponent(id)}`).catch(() => null), rowSizeReady()]);
    if (seq !== pageSeq) return true;
    if (!r || r.status === 404) return false;
    const d = r.ok ? await r.json().catch(() => null) : null;
    if (seq !== pageSeq) return true;
    showView('scheduler-view');
    const sched = document.getElementById('scheduler-detail'), head = document.getElementById('sched-view-header');
    if (sched) sched.hidden = true; if (head) head.hidden = true;
    let h = host();
    if (!h) { h = DT.el('div', 'ask-page-host'); h.id = 'ask-detail'; document.getElementById('scheduler-view')?.append(h); }
    h.hidden = false; openId = id;
    h.replaceChildren(d && d.ask ? askPage(d) : unreadable());
    h.querySelector('h2')?.focus({ preventScroll: true });
    return true;
}
const unreadable = () => { const p = DT.el('div', 'empty-state'); p.append(DT.el('p', 'empty-state-line', 'This ask could not be read.'), DT.el('p', 'empty-state-hint', 'Try again in a moment.')); return p; };

const t = (tag, cls, text) => DT.el(tag, cls, text);
const atWords = stamp => { const d = new Date(stamp); if (!stamp || isNaN(d)) return ''; const today = new Date().toDateString() === d.toDateString(); const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return today ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`; };
const extLink = (text, href) => { if (!/^https?:\/\//i.test(href || '')) return t('span', null, text); const a = t('a', 'ask-ext', `${text} ↗`); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
const fact = (label, ...lines) => { const c = t('div', 'ask-tile'); c.append(t('div', 'ask-tile-label', label)); for (const l of lines) if (l) c.append(l); return c; };
const line = (cls, ...parts) => { const p = t('div', cls); for (const x of parts) if (x != null && x !== '') p.append(x); return p; };

function askPage(d) {
    const a = d.ask, page = t('article', 'ask-page'); page.setAttribute('aria-labelledby', 'ask-page-title');
    // Where it is: Automations › Asks › its id
    const crumb = t('nav', 'ask-crumb'); crumb.setAttribute('aria-label', 'Where this is');
    crumb.append(askLink('Automations', () => go({ view: 'automations', folder: 'jobs' })), ' › ', askLink('Asks', () => go({ view: 'automations', folder: 'asks' })), ` › ${a.ext_id || a.title}`);
    // The head: title and status, where it came from, and the ways out
    const head = t('header', 'ask-head'), ttl = t('div', 'ask-head-title'), h2 = t('h2', null, a.title);
    h2.id = 'ask-page-title'; h2.tabIndex = -1;
    const ki = t('span', 'material-icons ask-kind', 'download'); ki.setAttribute('aria-hidden', 'true');
    ttl.append(ki, h2, headChip(a));
    const sub = t('p', 'ask-sub', [a.source, a.ext_id, `received ${atWords(a.created_at)}`, a.posted_with === 'api_key' ? 'posted with your API key' : a.posted_with === 'dashboard' ? 'posted from the dashboard' : ''].filter(Boolean).join(' \u00b7 '));
    const acts = t('div', 'ask-head-actions');
    if (a.goal_id) acts.append(btn(`Open goal #${a.goal_id}`, () => go({ view: 'team', id: a.board_id, sub: 'goals', item: a.goal_id })));
    if (/^https?:\/\//i.test(a.link || '')) { const o = t('a', 'btn ask-open-src', `Open in ${a.source} ↗`); o.href = a.link; o.target = '_blank'; o.rel = 'noopener noreferrer'; acts.append(o); }
    acts.append(moreMenu(a));
    head.append(t('div', 'ask-head-main'), acts); head.firstChild.append(ttl, sub);
    page.append(crumb, head, facts(d), steps(d));
    if (a.status !== 'no_playbook') page.append(tasksSection(d), rulesSection(d), closeoutSection(d));
    else page.append(line('ask-none', 'No playbook took this ask, so no team started. Add a playbook that matches it and post the ask again: the same ask then starts its team. ', askLink('See the playbooks', () => go({ view: 'automations', folder: 'playbooks' }))));
    return page;
}
/** The head's ⋯: copy the ask's link, and how a playbook takes an ask (the shared menu button: ArrowDown, Escape, a choice closes it). */
function moreMenu(a) {
    const box = t('span', 'gt-menu ask-more'), toggle = btn('⋯', () => importOnce('./menu_button.js').then(m => m.toggleMenu(toggle)).catch(() => {}), 'btn ask-more-btn');
    toggle.id = 'ask-more-btn'; toggle.setAttribute('aria-label', 'More actions'); toggle.setAttribute('aria-haspopup', 'menu'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', 'ask-more-menu');
    const menu = t('div', 'menu team-more-menu list-bar-more-menu'); menu.id = 'ask-more-menu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'More actions'); menu.hidden = true;
    const item = (label, run) => { const b = btn(label, () => { importOnce('./menu_button.js').then(m => m.closeMenus({ restoreFocus: true })).catch(() => {}); run(); }, 'menu-item'); b.setAttribute('role', 'menuitem'); menu.append(b); };
    item('Copy link to this ask', () => copyWithToast(`${location.origin}/automations/asks/${encodeURIComponent(a.id)}`, 'Link copied', 'Could not copy the link'));
    item('How playbooks take asks', () => go({ view: 'docs', id: 'playbooks' }));
    box.append(toggle, menu);
    return box;
}
const templateName = s => String(s).split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const btn = (label, run, cls = 'btn') => { const b = t('button', cls, label); b.type = 'button'; b.addEventListener('click', run); return b; };

function facts(d) {
    const a = d.ask, box = t('section', 'ask-tiles'); box.setAttribute('aria-label', 'About this ask');
    const src = line('ask-tile-main', `${a.source}${a.ext_id ? ' · ' : ''}`, a.ext_id ? extLink(a.ext_id, a.link) : null);
    box.append(fact('Source', src, a.labels && a.labels.length ? line('ask-tile-sub', `Label${a.labels.length === 1 ? '' : 's'}: ${a.labels.join(', ')}`) : null));
    if (a.playbook) {
        const hash = t('code', 'ask-hash', String(a.playbook_hash || '').slice(0, 7));
        const note = d.playbook_now === 'changed' ? 'The file has changed since. This ask keeps its version.' : d.playbook_now === 'gone' ? 'The file is gone. This ask keeps its version.' : '';
        box.append(fact('Playbook', line('ask-tile-main', askLink(a.playbook, () => openPlaybook(a)), ' · ', hash), note ? line('ask-tile-sub', note) : null));
    } else box.append(fact('Playbook', line('ask-tile-main', 'None'), line('ask-tile-sub', 'No playbook took it.')));
    if (a.board_id) box.append(fact('Team', line('ask-tile-main', teamLink({ team: d.team || a.board_id, board_id: a.board_id })), line('ask-tile-sub', `${plural(d.team_members || 0, 'agent', 'agents')}, started ${atWords(a.created_at)}${d.team_template ? ' from ' + templateName(d.team_template) : ''}${a.slept_at ? ' · asleep' : ''}`)));
    else box.append(fact('Team', line('ask-tile-main', 'None')));
    if (a.goal_id) box.append(fact('Goal', line('ask-tile-main', askLink(`goal #${a.goal_id}`, () => go({ view: 'team', id: a.board_id, sub: 'goals', item: a.goal_id }))), line('ask-tile-sub', `${a.tasks_done} of ${a.tasks_total} tasks done`)));
    else box.append(fact('Goal', line('ask-tile-main', 'None')));
    return box;
}

/** The five steps: Received, Team started, Work, Close-out, Reported back. Each is done, the one it is at, still to come, or failed. */
function steps(d) {
    const a = d.ask, closed = !!a.closed_at || ['reported', 'callback_failed', 'closing'].includes(a.status), np = a.status === 'no_playbook';
    const reported = a.status === 'reported', failedCb = a.status === 'callback_failed';
    const list = [
        ['Received', atWords(a.created_at), 'done'],
        ['Team started', np ? 'no playbook took it' : atWords(a.created_at), np ? 'failed' : a.board_id ? 'done' : 'todo'],
        ['Work', a.goal_id ? `${a.tasks_done} of ${a.tasks_total} tasks done` : '—', np ? 'todo' : closed || a.status === 'waiting_for_you' ? 'done' : 'now'],
        ['Close-out', closed ? (a.goal_closed_by === 'Operator' ? `you closed goal #${a.goal_id}` : `goal #${a.goal_id} closed`) : a.status === 'waiting_for_you' ? 'close the goal when it is handled' : 'when the goal closes', closed ? 'done' : a.status === 'waiting_for_you' ? 'now' : 'todo'],
        ['Reported back', reported || failedCb ? `Needs you: sent${a.has_callback ? ` · callback: ${failedCb ? 'failed' : 'sent'}` : ''}` : a.has_callback ? 'Needs you and the callback' : 'Needs you', reported ? 'done' : failedCb ? 'failed' : closed ? 'now' : 'todo'],
    ];
    const ol = t('ol', 'ask-steps'); ol.setAttribute('aria-label', 'Where this ask stands');
    for (const [name, words, st] of list) { const li = t('li', `ask-step ask-step-${st}`); li.append(t('b', null, name), t('span', null, words)); li.append(t('span', 'sr-only', st === 'done' ? ', done' : st === 'now' ? ', in progress' : st === 'failed' ? ', failed' : ', to come')); ol.append(li); }
    return ol;
}

// A rule's level (slice 2, #24790): its own, else its kind's, else the playbook's, else warn (board.PlaybookRules.LevelOf).
const levelOf = (r, rule) => (rule === 'reviewers' ? r.reviewers_level : (r.evidence_levels || {})[rule.replace('evidence:', '')] || r.evidence_level) || r.level || 'warn';
const ruleWords = r => { const parts = []; if (r.reviewers) parts.push(`${r.reviewers} reviewer${r.reviewers === 1 ? '' : 's'}, not the author (${levelOf(r, 'reviewers')})`); for (const e of r.evidence || []) parts.push(`${e === 'pull_request' ? 'a pull request' : e === 'commit' ? 'a commit' : e} (${levelOf(r, 'evidence:' + e)})`); return parts.join(' · '); };
const prNumber = u => { const m = /\/(?:pull|pulls|merge_requests|pull-requests)\/(\d+)/.exec(u || ''); return m ? m[1] : ''; };
const STATUS_TASK = { completed: 'Completed', in_progress: 'In progress', review_pending: 'In review', pending: 'Queued', blocked: 'Blocked', skipped: 'Skipped', cancelled: 'Cancelled', backlog: 'Backlog' };
const TASK_TONE = { completed: 'ask-tone-ok', review_pending: 'ask-tone-blue' }; // the mock: Completed green, In review blue, the rest grey
const RULE_NAME = { reviewers: 'reviewers', 'evidence:pull_request': 'evidence is a pull request', 'evidence:commit': 'evidence is a commit' };
const RULE_SHORT = { reviewers: 'reviewers', 'evidence:pull_request': 'pull request', 'evidence:commit': 'commit' }; // the mock's You waived "pull request"
const waivedBy = w => (w.waived_by === 'Operator' ? 'You' : w.waived_by || 'The Operator');
function evidence(task) {
    const box = t('span', 'ask-evidence');
    for (const u of task.pull_requests) { const n = prNumber(u); const c = extLink(n ? `PR #${n}` : 'Pull request', u); c.classList.add('chip', 'ask-chip', 'ask-chip-pr'); box.append(c); }
    if (!task.pull_requests.length) box.append(t('span', `chip ask-chip ${task.warnings.some(w => w.rule === 'evidence:pull_request') ? 'ask-chip-warn' : 'ask-chip-plain'}`, 'No pull request'));
    if (task.reviewers) box.append(t('span', `chip ask-chip ${task.approvals >= task.reviewers ? 'ask-chip-ok' : 'ask-chip-plain'}`, `Reviews ${task.approvals} of ${task.reviewers}`));
    return box;
}
const taskPhoneChips = x => { const box = evidence(x); box.classList.add('ask-phone-chips'); box.prepend(DT.el('span', `chip ask-chip ${({ completed: 'ask-chip-ok', review_pending: 'ask-chip-pr' })[x.status] || 'ask-chip-plain'}`, STATUS_TASK[x.status] || x.status)); return box; };
function tasksSection(d) {
    const a = d.ask, sec = t('section', 'ask-section'); sec.setAttribute('aria-labelledby', 'ask-tasks-h');
    const h = t('h3', null, 'Tasks'); h.id = 'ask-tasks-h'; h.append(t('span', 'chip chip-count ask-count', String(a.tasks.length)));
    const size = t('div', 'ask-size'); // the mock's Normal / Compact switch beside the heading: the one Row size every list shares (row_size.js)
    if (RowSize) { RowSize.drawPicker(size); for (const w of size.querySelectorAll('[data-row-choice] > span')) w.classList.add('sr-only'); } // icons only, as the mock: the words stay for a screen reader
    const top = t('div', 'ask-section-top'); top.append(h, size); sec.append(top);
    if (ruleWords(a.rules)) { const r = t('p', 'ask-rules-line'); r.append(t('b', null, 'Rules of this playbook: '), ruleWords(a.rules)); sec.append(r); }
    if (!a.tasks.length) { sec.append(line('empty-state empty-state-tight', 'No task yet. The team makes its tasks for the goal.')); return sec; }
    const state = DT.tableState();
    sec.append(DT.dataTable({ rowModes: { kind: 'task', kindLabel: 'Task', normalReviewed: true, icon: 'done', kindTone: 'blue' }, label: `Tasks of this ask, ${a.tasks.length}`, rows: a.tasks, oneLine: true, resize: true, rowKey: x => String(x.id), rowName: x => `${x.title}, ${STATUS_TASK[x.status] || x.status}`, state,
        open: x => go({ view: 'team', id: a.board_id, sub: 'tasks', item: x.id }),
        columns: [
            { key: 'task', label: 'Task', primary: true, width: 'grow', cell: x => { const b = DT.primaryButton(x.title, `Open ${x.title}`); b.prepend(t('span', 'ask-task-num', `#${x.id}`)); return b; }, subtitle: x => `task #${x.id}` }, // Compact puts the number before the title, Normal after it (the mock)
            { key: 'evidence', label: 'Evidence', width: '14rem', dropAt: 52, cell: evidence },
            { key: 'rules', label: 'Rules', width: '6rem', dropAt: 36, cell: x => x.warnings.length ? t('span', 'chip ask-chip ask-chip-warn', 'Warning') : (x.waivers || []).length ? t('span', 'chip ask-chip ask-chip-override', 'Override') : t('span', 'ask-none-word', '\u2014') }, // Compact's Rules column; a Normal row shows its notes instead
            { key: 'who', label: 'Owner', width: '7.5rem', dropAt: 36, cell: x => { const w = t('span', 'ask-owner'); w.append(DT.avatars(x.assigned_to ? [{ name: x.assigned_to }] : [], x.assigned_to || 'Nobody yet'), t('span', 'ask-owner-name', x.assigned_to || 'Nobody yet')); return w; } },
            { key: 'status', label: 'Status', width: '7.5rem', cell: x => DT.chip(STATUS_TASK[x.status] || x.status, TASK_TONE[x.status] || '') },
            { key: 'time', label: 'Updated', width: '5rem', tone: 'tertiary', cell: x => DT.el('span', 'dt-time', atWords(x.at)) },
        ],
        detail: { id: x => String(x.id), open: x => x.warnings.length + (x.waivers || []).length > 0, render: x => { const box = t('div', 'ask-task-notes'); for (const w of x.warnings) box.append(note(w, levelOf(a.rules, w.rule))); for (const w of (x.waivers || [])) box.append(overrideNote(w)); return box; } },
        mail: x => ({ lead: { text: x.title, name: x.assigned_to || '' }, kindIcon: parts.kindIcon({ kind: 'task', icon: 'done', kindTone: 'blue', title: x.title }), title: x.title, snippet: `task #${x.id}${x.assigned_to ? ' · ' + x.assigned_to : ''}`, state: STATUS_TASK[x.status] || x.status, time: atWords(x.at), extra: taskPhoneChips(x) }), // a phone row is the mock's: the task's ring, then its status and evidence on one line
    }).el);
    sec.lastChild.classList.add('ask-tasks-list'); // a Normal row is the mock's: title and number, the evidence below (automation_asks.css)
    return sec;
}
const note = (w, level) => { const p = t('p', 'ask-note ask-note-warn'); p.append(t('b', null, 'Warning: '), `${w.missing}. The rule is on "${level}", so the move was allowed.`); return p; };
const overrideNote = w => { const p = t('p', 'ask-note ask-note-override'); p.append(t('b', null, 'Override: '), `${waivedBy(w)} waived "${RULE_SHORT[w.rule] || w.rule}": "${w.reason}"`); return p; }; // the Operator's waiver (slice 2, #24790): the reason is their words, drawn as text

function rulesSection(d) {
    const a = d.ask, sec = t('section', 'ask-section'); sec.setAttribute('aria-labelledby', 'ask-rules-h');
    const waivers = a.rule_waivers || [];
    const h = t('h3', null, 'Warnings, refusals and overrides'); h.id = 'ask-rules-h'; h.append(t('span', 'chip chip-count ask-count', String(a.rule_warnings.length + waivers.length)));
    sec.append(h);
    const list = t('ul', 'ask-events');
    const byId = new Map(a.tasks.map(x => [x.id, x]));
    const taskLink = id => askLink(`task #${id}`, () => go({ view: 'team', id: a.board_id, sub: 'tasks', item: id }));
    const events = [...a.rule_warnings.map(w => ({ at: w.updated_at || w.created_at, w })), ...waivers.map(o => ({ at: o.created_at, o }))].sort((x, y) => (Date.parse(y.at) || 0) - (Date.parse(x.at) || 0)); // newest first, as the mock (by time: the two tables write their stamps in different forms)
    for (const { at, w, o } of events) {
        const li = t('li', 'ask-event'), what = t('div', 'ask-event-what');
        if (w) {
            const task = byId.get(w.task_id);
            what.append(taskLink(w.task_id), ` ${task ? task.title + ': ' : ''}${w.missing}.`, t('div', 'ask-event-rule', `Rule: ${RULE_NAME[w.rule] || w.rule} (${levelOf(a.rules, w.rule)}).`));
            li.append(t('span', 'ask-event-at', atWords(at)), t('span', 'chip ask-chip ask-chip-warn', 'Warning'), what);
        } else {
            what.append(taskLink(o.task_id), ` ${waivedBy(o)} waived "${RULE_SHORT[o.rule] || o.rule}" for this task.`, t('div', 'ask-event-rule', `${o.waived_by === 'Operator' ? 'Your' : 'The'} reason: "${o.reason}"`));
            li.append(t('span', 'ask-event-at', atWords(at)), t('span', 'chip ask-chip ask-chip-override', 'Override'), what);
        }
        list.append(li);
    }
    if (events.length) sec.append(list);
    sec.append(line('empty-state empty-state-tight', !events.length ? 'No warning, refusal or override.' : waivers.length ? 'No refusal: a refused move is told to the agent at once.' : 'No refusal and no override.')); // a refusal is not kept (slice 2 answers the move with it), so this list has none
    return sec;
}

function closeoutSection(d) {
    const a = d.ask, sec = t('section', 'ask-section'); sec.setAttribute('aria-labelledby', 'ask-close-h');
    const h = t('h3', null, 'Close-out'); h.id = 'ask-close-h'; sec.append(h);
    const grid = t('div', 'ask-tiles ask-close');
    const goal = a.goal_id ? `goal #${a.goal_id}` : 'the goal';
    grid.append(fact('Report', line('ask-tile-main', a.needs_you_at ? `Sent ${shortWhen(a.needs_you_at)} ago` : 'Not yet'),
        line('ask-tile-sub', a.needs_you_at ? 'The summary, the tasks and their pull requests are in your Needs you.' : `When ${goal} closes, a summary and the pull requests go to your Needs you.`)));
    if (a.has_callback) {
        const st = a.callback_state, word = st === 'sent' ? 'Sent' : st === 'failed' ? 'Failed' : st === 'retry' ? 'Trying again' : 'Not yet';
        const cell = fact('Callback', line(`ask-tile-main${st === 'failed' ? ' ask-bad' : ''}`, word),
            line('ask-tile-sub', st === 'failed' ? `${a.callback_error || 'It did not answer.'} Tried ${plural(a.callback_attempts, 'time', 'times')}.` : st === 'sent' ? `The report went to ${a.callback_to}.` : `The same report is sent to ${a.callback_to}.`));
        if (st === 'failed') {
            const again = btn('Send again', async () => { again.disabled = true; const r = await fetch(`/api/intakes/${encodeURIComponent(a.id)}/callback/retry`, { method: 'POST' }).catch(() => null); if (r && r.ok) { openAsk(a.id); refreshAsks(); } else { again.disabled = false; again.textContent = 'Could not send: try again'; } }, 'btn btn-small ask-send-again');
            cell.append(again);
        }
        grid.append(cell);
    } else grid.append(fact('Callback', line('ask-tile-main', 'None'), line('ask-tile-sub', 'The ask named no callback address.')));
    grid.append(fact('Team', line('ask-tile-main', a.slept_at ? 'Asleep' : 'Awake'), line('ask-tile-sub', a.slept_at ? `${d.team || 'The team'} sleeps after its report.` : 'It sleeps after the report.')));
    sec.append(grid);
    return sec;
}
