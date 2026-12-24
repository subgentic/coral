/* The team page's Workers (mock v3 idea 2, #21467): the setups the Operator approved for the team, from which the Orchestrator starts a worker for a task ('coral-board worker launch "NAME" --task N').
 * "Add a worker" is New agent's own steps (launch_dialog.js showAddAgentFlow with a worker): the last step saves the worker to the team instead of starting it. The row's menu has Edit, Launch one now and
 * Remove from this team. Coral writes the list into the Orchestrator's instructions and keeps it current; nothing here tells it. The server holds the list (GET /api/board/<team>/workers); everything drawn is built
 * with the DOM and textContent. Lazy: the Agents tab and the launch dialog import it. */
import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { boardFetch, keyLabel } from './server_base.js';
import { agentNameForm } from './agent_form.js'; // a startup module: imported, not importOnce'd (that would register it in the start bundle)
await loadStyles('team_workers.css');
const { el } = await importOnce('./team_table.js'); // lazy modules load the others they need through importOnce
const DT = await importOnce('./data_table.js');
const { CAPABILITY_LABELS } = await importOnce('./agent_config_form.js');
const { SHIPPED_CAPABILITIES } = await importOnce('./agent_presets.js');
/** The launch's own defaults (the shipped set, nothing denied): a role that has them names none, and is launched as a role always was (task #25150). */
export const isDefaultCaps = (c) => !c || (!(c.deny || []).length && (c.allow || []).length === SHIPPED_CAPABILITIES.length && SHIPPED_CAPABILITIES.every(k => c.allow.includes(k)));
const { launch } = await importOnce('./launch_state.js');
const tableState = DT.tableState();

const S = { team: '', workers: [], launched: {}, max: 12, loaded: false, failed: false };
let root = null;
let menuSeq = 0;


const say = (t) => { const s = root && root.querySelector('.workers-status'); if (s) { s.textContent = ''; s.textContent = t; } };
const toast = async (text, bad = false) => (await importOnce('./utils.js')).showToast(text, bad);
const post = (path, method, body) => boardFetch(S.team, path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const errorOf = async (r, fallback) => { const d = await r.json().catch(() => ({})); return reasonOf(d, fallback); };

async function load() {
    try {
        const r = await boardFetch(S.team, '/workers');
        if (!r.ok) { S.failed = true; return; }
        const d = await r.json();
        S.workers = Array.isArray(d.workers) ? d.workers : []; S.launched = d.launched && typeof d.launched === 'object' ? d.launched : {}; S.max = Number(d.max) || 12; S.failed = false;
    } catch { S.failed = true; }
    S.loaded = true;
}

const iconMore = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>';

function rowMenu(w) {
    const id = `worker-menu-${++menuSeq}`, wrap = el('span', 'workers-more');
    const toggle = el('button', 'btn btn-quiet btn-icon workers-more-toggle'); toggle.type = 'button';
    toggle.setAttribute('aria-haspopup', 'menu'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', id); toggle.setAttribute('aria-label', `More actions for ${w.name}`);
    toggle.innerHTML = iconMore;
    const menu = el('div', 'menu workers-menu'); menu.id = id; menu.hidden = true; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', `Actions for ${w.name}`);
    const item = (label, run, cls) => { const b = el('button', `menu-item${cls ? ' ' + cls : ''}`, label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', e => { e.stopPropagation(); importOnce('./menu_button.js').then(m => m.closeMenus({ restoreFocus: true })); run(); }); menu.append(b); };
    item('Edit', () => openEditor(w));
    item('Launch one now', () => launchNow(w));
    item('Remove from this team', () => removeWorker(w), 'menu-item-danger');
    toggle.addEventListener('click', async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).toggleMenu(toggle); });
    wrap.append(toggle, menu);
    return wrap;
}

const startCost = (w) => { const c = el('span', w.cached ? 'workers-cost workers-cost-cached' : 'workers-cost workers-cost-none'); if (w.cached) { c.append(el('span', 'workers-tick', '✓'), ' Cached start'); } else c.textContent = 'Not cached'; return c; };

/** What a role may use, in the Tool permissions' words: "Can use Read Files, Shell" or "No tools"; nothing for a role with the defaults (task #25150, design #25133 slice 6). */
export function canLine(w) {
    const c = w.capabilities; if (isDefaultCaps(c)) return '';
    const allow = (c.allow || []).map(k => CAPABILITY_LABELS[k] || (k.startsWith('shell:') ? `Shell: ${k.slice(6)}` : k)), deny = (c.deny || []).map(k => CAPABILITY_LABELS[k] || k);
    return [allow.length ? `Can use ${allow.join(', ')}` : 'No tools', deny.length ? `never ${deny.join(', ')}` : ''].filter(Boolean).join('; ');
}
const subLine = (w) => [w.role || 'No persona', w.purpose || 'no purpose said', canLine(w)].filter(Boolean).join(' \u00b7 ');
const costWord = (w) => (w.cached ? 'Cached start' : 'Not cached');

function table() {
    const menuItems = (w) => [{ label: 'Edit', run: () => openEditor(w) }, { label: 'Launch one now', run: () => launchNow(w) }, { label: 'Remove from this team', run: () => removeWorker(w) }];
    return DT.dataTable({ rowModes: { kind: 'item', file: 'code' },
        label: `Workers, ${S.workers.length}`, rows: S.workers, rowKey: w => w.name, state: tableState,
        open: (w) => openEditor(w),
        columns: [
            { key: 'name', label: 'Worker', primary: true, width: 'grow', line: 1, cell: w => { const b = DT.primaryButton('', ''); b.append(el('b', 'workers-name', w.name)); b.setAttribute('aria-label', `Edit ${w.name}`); return b; }, subtitle: w => subLine(w) }, // the role and purpose are the row's subtitle: its second line in Normal, left out of Compact's one line (the Rows mock, task #24185)
            { key: 'runs', label: 'Runs as', width: '8rem', line: 2, dropAt: 36, cell: w => w.runs_as || w.agent_type },
            { key: 'cost', label: 'Start-up cost', width: '10rem', line: 2, dropAt: 36, cell: w => startCost(w) },
            { key: 'actions', label: 'Actions', hideLabel: true, width: '3rem', line: 2, cell: w => rowMenu(w) },
        ], oneLine: false, resize: false, sortBar: false,
        mail: w => ({ lead: { text: w.name, name: w.name }, title: w.name, snippet: `${subLine(w)} \u00b7 ${w.runs_as || w.agent_type}`, state: costWord(w), time: '', actions: menuItems(w).map(a => ({ label: a.label, run: a.run })) }),
    }).el;
}

function draw() {
    if (!root) return;
    root.replaceChildren();
    if (S.failed || !S.loaded) { root.hidden = true; return; } // a team this computer cannot read (a Hub's, an older Coral): no section
    root.hidden = false;
    const panel = el('section', 'workers-card'); panel.setAttribute('aria-labelledby', 'workers-title');
    const head = el('div', 'workers-head');
    const title = el('h3', 'workers-title', 'Workers the orchestrator can launch'); title.id = 'workers-title';
    const count = el('span', 'workers-count', String(S.workers.length)); count.setAttribute('aria-label', `${S.workers.length} workers`);
    const add = el('button', 'btn workers-add', 'Add a worker'); add.type = 'button'; add.disabled = S.workers.length >= S.max;
    if (add.disabled) add.title = `A team has at most ${S.max} approved workers`;
    add.addEventListener('click', () => openEditor(null));
    head.append(title, count, el('span', 'workers-spacer'), add);
    const status = el('div', 'workers-status sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    panel.append(head, status);
    if (S.workers.length) panel.append(table());
    else panel.append(el('p', 'empty-state empty-state-tight', 'No workers saved yet. Add one for the Orchestrator to launch.'));
    panel.append(el('p', 'workers-cap', 'Add a worker to save an agent to this team. Its row menu lets you edit, start or remove it.'));
    root.append(panel);
}

/** Show the team's workers in `host` (the Agents tab calls it on every draw). */
export async function mountWorkers(host, team) {
    if (team !== S.team) Object.assign(S, { team, workers: [], launched: {}, loaded: false, failed: false });
    root = host; root.classList.add('workers-host');
    draw();
    await load();
    draw();
    if (page) chipUp(page);
}

let page = null, watcher = null;
const chipOf = (w) => { const c = el('span', 'team-agent-from', `From "${w}"`); c.dataset.from = w; return c; };
/** Put the From chip on each agent a worker started: on its row of the Agents table, and on its own page under the heading. */
function chipUp(pg) {
    for (const tr of pg.querySelectorAll('.ir-row[data-row-key]')) {
        const w = S.launched[tr.dataset.rowKey], cell = tr.querySelector('.ir-title');
        if (w && cell && !cell.querySelector('.team-agent-from')) { cell.append(chipOf(w)); const nm = cell.querySelector('.ir-name'); if (nm) nm.title = `${nm.textContent.trim()} · From "${w}"`; }
    }
    const line = pg.querySelector('.goals-detail-line'), heading = pg.querySelector('.goals-detail-line')?.previousElementSibling;
    const w = line && heading && S.launched[(heading.textContent || '').trim()];
    if (w && !line.querySelector('.team-agent-from')) line.append(chipOf(w));
}

/** The Agents tab calls it on every showing: the workers go in their own section under the table, and the chips follow every redraw of the rows and the agent's page. */
export function attachWorkers(pg, team) {
    page = pg;
    let host = pg.querySelector('.team-workers');
    if (!host) { host = el('div', 'team-workers'); pg.append(host); }
    if (watcher) watcher.disconnect();
    watcher = new MutationObserver(() => chipUp(pg));
    watcher.observe(pg, { childList: true, subtree: true });
    return mountWorkers(host, team);
}

async function reload() { await load(); draw(); }

async function openEditor(worker) {
    // The page's own Add agent (window.showAddAgentToBoard builds the dialog's markup on first use); its Add agent flow is then dressed as a worker's.
    if (typeof window.showAddAgentToBoard !== 'function') return;
    await window.showAddAgentToBoard(S.team, '');
    for (let i = 0; i < 50 && !(launch.addTo && launch.addTo.board); i++) await new Promise(r => setTimeout(r, 100)); // the team's folder is read first
    if (!launch.addTo) return; // the dialog did not open (a computer that is away, a CLI that is missing): nothing to dress
    launch.addTo.worker = { team: S.team, existing: worker, onSaved: reload };
    await dressWorkerDialog(launch.addTo.worker);
}

async function launchNow(w) {
    say(`Starting ${w.name}…`);
    try {
        const r = await post(`/workers/${encodeURIComponent(w.name)}/launch`, 'POST', {});
        if (!r.ok) { await toast(await errorOf(r, `Could not start ${w.name}`), true); return; }
        const d = await r.json().catch(() => ({}));
        await toast(`Launched ${d.display_name || w.name}`);
        await reload();
    } catch { await toast(`Could not start ${w.name}`, true); }
}

async function removeWorker(w) {
    const { showConfirmModal } = await importOnce('./confirm_dialog.js');
    showConfirmModal('Remove from this team', `Take ${w.name} off ${keyLabel(S.team)}’s approved workers? The orchestrator is told the list changed. Agents already started from it keep running.`, async () => {
        try {
            const r = await post(`/workers/${encodeURIComponent(w.name)}`, 'DELETE');
            if (!r.ok) { await toast(await errorOf(r, `Could not remove ${w.name}`), true); return; }
            await toast(`${w.name} was removed from the team's workers`);
            await reload();
        } catch { await toast(`Could not remove ${w.name}`, true); }
    }, null, { label: 'Remove worker', danger: true });
}

// ── the dialog: New agent's steps, saved to the team ─────────────────────

/** The values New agent's form starts from when a worker is edited. */
export function formValue(w) { return { name: '', prompt: w.instructions || '', agentType: w.agent_type, model: w.model || '', thinking: w.thinking || undefined, ...(w.capabilities ? { capabilities: w.capabilities } : {}) }; } // a role's capabilities fill Tool permissions (task #25150); none: the form's defaults

/** The worker dialog's "What it is for" line, under the name, with `value` in it (the Agents tab's dialog and New team's, task #25214). */
export async function mountWorkerPurpose(value) {
    if (!document.getElementById('launch-worker-purpose')) {
        const host = el('div', 'launch-worker-purpose-host'); document.getElementById('agent-name-host')?.after(host);
        const { mountSettingsView } = await importOnce('./settings_view.js');
        mountSettingsView(host, { mode: 'form', fields: [{ key: 'purpose', type: 'text', id: 'launch-worker-purpose', label: 'What it is for', placeholder: 'e.g. code tasks, reviews, small fixes', help: 'One line the orchestrator reads beside the name.', optional: true, messageAsIs: true }] });
    }
    const purpose = document.getElementById('launch-worker-purpose'); if (purpose) purpose.value = value || '';
}

/** The worker the dialog describes now, without its folder: what Save worker sends, and what New team keeps (task #25214). */
export async function readWorkerDialog() {
    const { getAgentConfig } = await importOnce('./agent_config_form.js');
    const cfg = getAgentConfig('launch-agent-acf');
    const name = (document.getElementById('launch-agent-name-input')?.value || '').trim();
    const persona = document.getElementById('launch-persona-select')?.value || '';
    const perm = cfg.permissionMode === 'default' ? 'default' : String(cfg.permissionMode || '').startsWith('custom:') ? cfg.permissionMode : '';
    const skills = (await importOnce('./launch_skills.js').catch(() => null))?.launchSkillIds('launch-skills') || [];
    return {
        name, role: persona && persona !== '__custom__' && persona !== '__blank__' ? persona : '', purpose: (document.getElementById('launch-worker-purpose')?.value || '').trim(),
        agent_type: cfg.agentType || 'claude', model: cfg.model || '', thinking: cfg.thinking || '', instructions: cfg.prompt || '', skills, permission_mode: perm,
        ...(isDefaultCaps(cfg.capabilities) ? {} : { capabilities: cfg.capabilities }), // Tool permissions are the role's capabilities: a launch of it gets no more, and never more than the Orchestrator that starts it (task #25150, design #25133)
    };
}

/** Word the dialog for a worker: its title, the name field, the purpose line and the button that saves. `ctx`: { team, existing, onSaved }. */
export async function dressWorkerDialog(ctx) {
    const modal = document.getElementById('launch-modal'); if (!modal) return;
    document.addEventListener('launch-modal-hidden', undressWorkerDialog, { once: true });
    modal.setAttribute('data-worker', ctx.existing ? 'edit' : 'add');
    const title = document.getElementById('launch-agent-title-text'); if (title) title.textContent = ctx.existing ? 'Edit worker' : `Add a worker to ${keyLabel(ctx.team)}`;
    const lab = document.querySelector('label[for="launch-agent-name-input"]'); if (lab) lab.textContent = 'Worker name'; // the name the orchestrator launches it by; Save worker asks for it
    const name = document.getElementById('launch-agent-name-input'); if (name && ctx.existing) name.value = ctx.existing.name;
    await mountWorkerPurpose(ctx.existing ? ctx.existing.purpose : '');
    if (ctx.existing) { const { setAgentConfig } = await importOnce('./agent_config_form.js'); setAgentConfig('launch-agent-acf', formValue(ctx.existing)); }
    const pick = document.getElementById('launch-persona-select'); if (pick && ctx.existing) pick.value = [...pick.options].some(o => o.value === ctx.existing.role) ? ctx.existing.role : '__blank__'; // an edit keeps the worker's role: Save worker reads it back from this select
    const go = document.getElementById('launch-agent-go');
    if (go) {
        go.textContent = 'Save worker';
        if (!go.dataset.workerGuard) { // the dialog's Launch starts an agent; while a worker is open the same button saves it (the guard runs first and says nothing otherwise)
            go.dataset.workerGuard = '1';
            go.addEventListener('click', e => { if (launch.addTo && launch.addTo.worker) { e.stopImmediatePropagation(); e.preventDefault(); saveWorkerFromDialog(); } }, true);
        }
    }
}

/** Undo what dressWorkerDialog changed: a New agent dialog opened next is a plain one. */
export function undressWorkerDialog() {
    document.getElementById('launch-modal')?.removeAttribute('data-worker');
    document.querySelector('.launch-worker-purpose-host')?.remove();
    const go = document.getElementById('launch-agent-go'); if (go) go.textContent = 'Launch';
}

/** The dialog's last step: save the worker to the team (POST, or PUT for an edit) and close the dialog. */
export async function saveWorkerFromDialog() {
    const ctx = launch.addTo && launch.addTo.worker; if (!ctx) return;
    const nameEl = document.getElementById('launch-agent-name-input');
    const w = await readWorkerDialog(), name = w.name;
    if (!name) { nameEl?.focus(); await toast('A worker needs a name', true); return; }
    const body = { ...w, working_dir: launch.addTo.workDir || '' };
    const go = document.getElementById('launch-agent-go'); if (go) { go.disabled = true; go.textContent = 'Saving…'; }
    try {
        S.team = ctx.team;
        const r = ctx.existing ? await post(`/workers/${encodeURIComponent(ctx.existing.name)}`, 'PUT', body) : await post('/workers', 'POST', body);
        if (!r.ok) { await toast(await errorOf(r, 'Could not save the worker'), true); return; }
        const { hideLaunchModal } = await importOnce('./launch_core.js');
        hideLaunchModal();
        await toast(`${ctx.existing ? 'Saved' : 'Added'} worker ${name}`);
        if (ctx.onSaved) await ctx.onSaved();
    } catch { await toast('Could not save the worker', true); }
    finally { if (go) { go.disabled = false; go.textContent = launch.addTo && launch.addTo.worker ? 'Save worker' : 'Launch'; } } // a dialog that closed is a plain one again
}

// ── New team > Launch options > Workers (task #25214, mock v2 the Operator approved, design #25133 slice 6) ──
// The agents the new team's Orchestrator may launch for a task, each with what it may use. The list is held here until Launch team sends it (launch-team's workers); nothing starts at launch. It starts empty every
// time the dialog opens (the Operator: "for now empty"), and Add a worker and Edit open the worker dialog of the Agents tab as the agent step of this dialog (the Add member flow, with launch.member.worker),
// which comes back here. Beside the Agents tab's workers, whose dialog, lines and styles it shares.
const TYPE_NAMES = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', pi: 'Pi', opencode: 'OpenCode', hermes: 'Hermes' }; // as the launch dialog names them (launch_where.js)
let _workers = [];
let _slot = null;

/** The workers the launch sends. */
export const teamWorkers = () => _workers.map(w => ({ ...w }));

/** A new team has none (the dialog opened again). */
export function resetTeamWorkers() { _workers = []; drawLaunchWorkers(); }

/** Draw the list in the Workers tab's slot. */
export function renderWorkersPane(slot) { _slot = slot; drawLaunchWorkers(); }

const launchMetaLine = w => [TYPE_NAMES[w.agent_type || 'claude'] || w.agent_type, w.model || 'Default'].join(' · ');
const launchWorkersChanged = () => document.dispatchEvent(new CustomEvent('team-workers-changed', { detail: { count: _workers.length } }));

function drawLaunchWorkers() {
    if (!_slot) return;
    const list = el('div', 'tlw-list'); list.setAttribute('role', 'list'); list.setAttribute('aria-label', 'Workers');
    _workers.forEach((w, i) => {
        const row = el('div', 'tlw-row'); row.setAttribute('role', 'listitem'); row.dataset.name = w.name;
        const who = el('div', 'tlw-who'); who.append(el('span', 'tlw-name', w.name), el('span', 'tlw-sub', subLine(w)));
        const edit = el('button', 'btn btn-small tlw-edit', 'Edit'); edit.type = 'button'; edit.setAttribute('aria-label', `Edit ${w.name}`); edit.addEventListener('click', () => openLaunchWorker(i));
        const rm = el('button', 'btn btn-small tlw-remove', 'Remove'); rm.type = 'button'; rm.setAttribute('aria-label', `Remove ${w.name}`); rm.addEventListener('click', () => removeLaunchWorker(i));
        const more = el('button', 'btn btn-small tlw-more', '⋯'); more.type = 'button'; more.setAttribute('aria-label', `Actions for ${w.name}`); more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false'); // a phone: one button, as the Agents tab's workers
        const menu = el('div', 'menu tlw-menu'); menu.id = `tlw-menu-${i}`; menu.hidden = true; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', `Actions for ${w.name}`); more.setAttribute('aria-controls', menu.id);
        for (const [label, run] of [['Edit', () => openLaunchWorker(i)], ['Remove', () => removeLaunchWorker(i)]]) { const b = el('button', 'menu-item', label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', e => { e.stopPropagation(); importOnce('./menu_button.js').then(m => m.closeMenus({ restoreFocus: false })); run(); }); menu.append(b); }
        more.addEventListener('click', async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).toggleMenu(more); });
        row.append(who, el('span', 'tlw-meta', launchMetaLine(w)), edit, rm, more, menu);
        list.append(row);
    });
    const add = el('button', 'btn tlw-add', 'Add a worker'); add.type = 'button'; add.addEventListener('click', () => openLaunchWorker(null));
    const foot = el('div', 'tlw-foot'); foot.append(add);
    _slot.replaceChildren(...(_workers.length ? [list] : []), foot);
    launchWorkersChanged();
}

function removeLaunchWorker(i) {
    const gone = _workers[i]; if (!gone) return;
    _workers.splice(i, 1); drawLaunchWorkers();
    (_slot?.querySelector('.tlw-row .tlw-edit') || _slot?.querySelector('.tlw-add'))?.focus();
    importOnce('./utils.js').then(u => u.showToast(`Removed worker ${gone.name}`)).catch(() => {});
}

/** Add a worker (i null) or edit one: the agent step of this dialog, worded for a worker; Save worker, Cancel and Escape come back to this tab. */
function openLaunchWorker(i) {
    const existing = i === null ? null : _workers[i];
    const agentType = document.getElementById('team-agent-type')?.value || 'claude';
    launch.member = {
        row: null, returnTo: 'start', skills: existing?.skills || [],
        value: existing ? { ...formValue(existing), permissionMode: existing.permission_mode || undefined } : { name: '', prompt: '', agentType, model: '', capabilities: null },
        worker: { existing, dress: () => dressLaunchWorker(existing), undress: undressLaunchWorker, save: () => saveLaunchWorker(i) },
    };
    window._selectLaunchType('agent');
}

async function dressLaunchWorker(existing) {
    agentNameForm()?.retext('name', { label: 'Worker name', help: 'The name the Orchestrator launches it by.', required: true, optional: false, requiredMessage: 'A worker needs a name' }); // not a member's Role: the name its Orchestrator launches it by
    document.getElementById('launch-modal')?.setAttribute('data-worker', existing ? 'edit' : 'add');
    const save = document.getElementById('launch-agent-save'); if (save) save.textContent = 'Save worker';
    await mountWorkerPurpose(existing ? existing.purpose : '');
}

function undressLaunchWorker() {
    document.getElementById('launch-modal')?.removeAttribute('data-worker');
    document.querySelector('.launch-worker-purpose-host')?.remove();
    const save = document.getElementById('launch-agent-save'); if (save) save.textContent = 'Save member';
}

/** Save worker: the dialog's worker into the list (a name is needed, and one name once), back to the tab. */
async function saveLaunchWorker(i) {
    const w = await readWorkerDialog();
    const say = async text => { window._launchStage?.('persona'); const f = document.getElementById('launch-agent-name-input'); f?.focus(); (await importOnce('./utils.js')).showToast(text, true); };
    if (!w.name) return say('A worker needs a name');
    if (/orchestrator/i.test(w.name)) return say('A worker\'s name does not say Orchestrator: that seat is the team\'s own');
    if (_workers.some((o, j) => j !== i && o.name.toLowerCase() === w.name.toLowerCase())) return say(`There is already a worker called ${w.name}`);
    if (i === null) _workers.push(w); else _workers[i] = w;
    window.cancelTeamMember?.(); // back to the team form's step (the member flow's way out), which undresses the dialog
    drawLaunchWorkers();
    const at = i === null ? _workers.length - 1 : i;
    _slot?.querySelectorAll('.tlw-row .tlw-edit')[at]?.focus();
}
