/* The Cost page's Export CSV (#21021, feature bets stage 1, the approved mock #21017): the cost of the range by task or by goal, as a file for billing a client. It is built from the very rows the page's By task and By goal tables draw
 * (cost_dashboard.js hands them over), so the Total row is the page's Total cost. A cell that starts like a formula is written as text (a task's title is written by an agent): a spreadsheet does not run it. Built with the DOM and textContent. */
import { closeOnBackdropAndEscape, releaseEscape } from './dialog_close.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export const EXPORT_TASK_HEAD = ['Task', 'Task ID', 'Team', 'Status', 'Agent', 'Started', 'Finished', 'Cost (USD)', 'New input tokens', 'Output tokens', 'Cache read tokens', 'Cache write tokens'];
export const EXPORT_GOAL_HEAD = ['Goal', 'Goal ID', 'Tasks', 'Cost (USD)', 'New input tokens', 'Output tokens', 'Cache read tokens', 'Cache write tokens'];
const RANGE_WORDS = { hour: 'last hour', day: 'last 24 hours', week: 'last 7 days', fortnight: 'last 14 days', month: 'last 30 days', quarter: 'last 90 days' };

/** One text cell: quoted when it has a comma, quote or line break, and a leading = + - @ tab or return made a text with an apostrophe in front. */
export function csvText(v) {
    let s = v == null ? '' : String(v).replace(/\r\n?|\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** One figure: a plain number (a refund's negative cost stays a number, never a text). */
export const csvNumber = v => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : '0');

const sum = (rows, f) => rows.reduce((n, r) => n + (Number(r[f]) || 0), 0);
const FIGURES = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'];

/** The CSV of the tasks of the range (and the cost no task carries, when there is one), with a Total row. */
export function taskCsv(tasks, rest) {
    const rows = rest ? [...tasks, rest] : tasks;
    const line = t => [csvText(t.title || ''), t.untasked ? '' : csvText(t.id), csvText(t.board_id || ''), csvText(t.untasked ? '' : t.status || ''), csvText(t.assigned_to || ''), csvText(t.claimed_at || ''), csvText(t.completed_at || ''), csvNumber(t.cost_usd || 0), ...FIGURES.map(f => csvNumber(t[f] || 0))].join(',');
    return [EXPORT_TASK_HEAD.map(csvText).join(','), ...rows.map(line), ['Total', '', '', '', '', '', '', csvNumber(sum(rows, 'cost_usd')), ...FIGURES.map(f => csvNumber(sum(rows, f)))].join(',')].join('\r\n') + '\r\n';
}
/** The CSV of the goals of the range (the rows the By goal table draws), with a Total row. */
export function goalCsv(goals) {
    const line = g => [csvText(g.title || ''), g.untasked || !g.id || g.id < 0 ? '' : csvText(g.id), csvNumber(g.tasks || 0), csvNumber(g.cost_usd || 0), ...FIGURES.map(f => csvNumber(g[f] || 0))].join(',');
    return [EXPORT_GOAL_HEAD.map(csvText).join(','), ...goals.map(line), ['Total', '', csvNumber(sum(goals, 'tasks')), csvNumber(sum(goals, 'cost_usd')), ...FIGURES.map(f => csvNumber(sum(goals, f)))].join(',')].join('\r\n') + '\r\n';
}

/** The file's name: what it is by, the range and the day. */
export function exportName(by, period, team, now = new Date()) {
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return `coral-cost-by-${by}-${period || 'day'}${team ? '-' + team.replace(/[^A-Za-z0-9._-]/g, '_') : ''}-${day}.csv`;
}

/** Hands the file to the browser as a download. */
export function download(name, text) {
    const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The chooser (by task or by goal, with the range and team said) and the download. model(by) is { csv } for the page's rows now. */
export function openExportDialog({ period, words, team, model }) {
    document.getElementById('cost-export-modal')?.remove();
    const opener = document.activeElement;
    const overlay = el('div', 'modal'); overlay.id = 'cost-export-modal';
    const box = el('div', 'modal-content dlg-confirm'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'cost-export-title');
    const title = el('h3', '', 'Export cost as CSV'); title.id = 'cost-export-title';
    const radios = el('div', 'cost-export-choices');
    const choice = (value, label, checked) => {
        const l = el('label', 'cost-export-choice'), r = el('input'); r.type = 'radio'; r.name = 'cost-export-by'; r.value = value; r.checked = checked;
        l.append(r, document.createTextNode(label)); return l;
    };
    radios.append(choice('task', 'By task', true), choice('goal', 'By goal', false));
    const range = words || RANGE_WORDS[period] || RANGE_WORDS.day; // words: a Custom range ("Nov 3 to Dec 4", task #24395)
    const note = el('p', 'cost-export-note', team ? `The range above (${range}) and team ${team}: that team's tasks.` : `The range above: ${words ? '' : 'the '}${range}. Totals match this page.`);
    const actions = el('div', 'modal-actions');
    const cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
    const go = el('button', 'btn btn-primary', 'Download CSV'); go.type = 'button';
    actions.append(cancel, go);
    const failed = el('p', 'cost-export-note', 'The export could not be read. Try again.'); failed.setAttribute('role', 'alert'); failed.hidden = true; // a failed read says so (QA, #24406)
    box.append(title, radios, note, failed, actions); overlay.append(box);
    const close = () => { releaseEscape(overlay); overlay.remove(); if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus(); };
    cancel.addEventListener('click', close);
    go.addEventListener('click', async () => {
        const by = overlay.querySelector('input[name="cost-export-by"]:checked').value;
        go.disabled = true; go.textContent = 'Preparing…'; failed.hidden = true; // the task file reads every page of the range
        try { const out = await model(by); download(exportName(by, period, team), out.csv); close(); } catch { go.disabled = false; go.textContent = 'Download CSV'; failed.hidden = false; }
    });
    closeOnBackdropAndEscape(overlay, close);
    document.body.appendChild(overlay);
    go.focus();
}

/** One table as CSV lines (task #24395): its header and its rows as the table holds them (every column, the ones a narrow screen hides too), never a Details button's word. */
export function tableLines(t) {
    const cols = t.head.map((h, i) => i).filter(i => t.head[i] && t.head[i] !== 'Details' && t.head[i].trim());
    return [cols.map(i => csvText(t.head[i])).join(','), ...t.rows.map(r => cols.map(i => (typeof r[i] === 'number' ? csvNumber(r[i]) : csvText(r[i]))).join(','))];
}
/** A cell's text as it is read out: an avatar's initial and an icon's name (aria-hidden) are not written. */
function cellText(td) {
    const copy = td.cloneNode(true);
    for (const n of copy.querySelectorAll('[aria-hidden="true"], .sr-only')) n.remove();
    return (copy.textContent || '').replace(/\s+/g, ' ').trim();
}
/** A shared table's rows for Export CSV, read from the table as drawn: every column has its cell in each row (a narrow screen only hides some), named by its label; a column no row uses is left out. */
export function tableOf(box) {
    const table = box.querySelector('table'), rows = [...(table ? table.querySelectorAll('tbody > tr.dt-row') : [])];
    const cells = tr => [...tr.querySelectorAll(':scope > td.dt-td')].filter(td => !td.classList.contains('dt-col-unused'));
    const head = rows.length ? cells(rows[0]).map(td => td.dataset.label || '') : [];
    return { label: table ? table.getAttribute('aria-label') || '' : '', head, rows: rows.map(tr => cells(tr).map(cellText)) };
}
/** The CSV of a view's tables: one table is the file; several are one after another, each under its name, with a blank line between. */
export function viewCsv(tables) {
    if (tables.length === 1) return tableLines(tables[0]).join('\r\n') + '\r\n';
    return tables.map(t => [csvText(t.label || ''), ...tableLines(t)].join('\r\n')).join('\r\n\r\n') + '\r\n';
}
/** Export CSV on a view other than the Overview (task #24395): the tables the view shows now, for the page's range and team, downloaded at once. A view with no table says so on the page's status line. */
export function exportViewCsv({ view, title, period, team }) {
    const page = document.getElementById('cost-dashboard-view');
    const tables = [...(page ? page.querySelectorAll('.dt-box, [data-csv]') : [])].filter(b => b.getClientRects().length && (b.classList.contains('dt-box') || typeof b.csvTable === 'function') && !b.parentElement.closest('[data-csv]')).map(b => (b.classList.contains('dt-box') ? tableOf(b) : b.csvTable())).filter(t => t.rows.length); // a chart marked data-csv is its rows; a table inside it is not written twice
    const status = document.getElementById('cost-status');
    if (!tables.length) { if (status) status.textContent = `${title} has no table to export in this range.`; return false; }
    const day = exportName('x', period, '').slice(-14, -4); // the day, as the Overview's file names it
    const slug = String(view).replace(/[^A-Za-z0-9._-]/g, '_');
    download(`coral-${slug}-${period || 'day'}${team ? '-' + team.replace(/[^A-Za-z0-9._-]/g, '_') : ''}-${day}.csv`, viewCsv(tables));
    if (status) status.textContent = `${title} exported as CSV.`;
    return true;
}
