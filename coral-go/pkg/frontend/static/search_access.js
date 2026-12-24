/* How far an agent's chat search reaches (#11048, #11053): the level is on the agent's team member row (GET /api/teams/detail/{team} members[].search_reach; every member starts at "own") and only the Operator raises it
 * (PUT /api/team-members/{id}/search-access, never through the Hub: there the dialog shows the level and says where to change it). "own" shows nothing, so a chip means the agent reads beyond its own board. The top level
 * asks again in the same dialog (focus on Back) before it is saved. The dialog is a native <dialog> like the Remind dialog: Escape closes it, the focus goes back to the button that opened it. */
import { teamFetch, serverFetch, splitKey, isCloud, isHub } from './server_base.js';
import { importOnce } from './import_once.js';
import { whenText } from './when_text.js';
import { el as mk } from './dom_el.js';
const { stateChip } = await importOnce('./team_table.js');

export const LEVELS = [
    ['own', 'Own board only', "its own board's messages and files (the default)"],
    ['team', 'Its team', "every board of its team: messages and files (on a board that is on no launched team, this board only)"],
    ['all', 'All teams', "every team's boards on this Coral: messages and chats, and files (artifacts)"],
    ['operator', 'All + operator history', 'also your own boards and your own Claude/Codex conversations on this computer'],
];
const WORD = { team: 'team', all: 'all teams', operator: 'all + operator history' };
/** A name written by an agent or a person, as plain visible text: control and bidi characters become spaces, one line, 60 characters at most (the same class as desktop_notify.js's safeName). */
const visibleName = v => { const t = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > 60 ? t.slice(0, 59) + '\u2026' : t; };

/** The chip of a level above "own" (null at "own": no chip); the top level is drawn as a warning. */
export function searchChip(level) {
    return WORD[level] ? stateChip(`Search: ${WORD[level]}`, level === 'operator' ? 'goal-state-blocked' : '') : null;
}

/** The team's members' levels, by agent name: { id, level }; an empty map when the read fails (the control is then not offered). */
export async function readSearchLevels(team) {
    const out = new Map();
    try {
        const r = await teamFetch(team, n => `/api/teams/detail/${encodeURIComponent(n)}`);
        const d = r.ok ? await r.json() : null;
        for (const m of (d && d.members) || []) if (m && m.agent_name && Number.isFinite(m.id)) { const e = { id: m.id, level: m.search_reach || 'own' }; out.set(m.agent_name, e); if (m.session_id) out.set('sid:' + m.session_id, e); }
    } catch { /* no levels: no chip and no control */ }
    return out;
}

/** The levels of the agents on a board that are on no launched team (they joined it), by session id; an empty map when the read fails. */
export async function readBoardLevels(team) {
    const out = new Map();
    try {
        const { server, name } = splitKey(team);
        const r = await serverFetch(server, `/api/board-search-access?board=${encodeURIComponent(name)}`);
        const d = r.ok ? await r.json() : null;
        for (const a of (d && d.agents) || []) if (a && a.session_id) out.set(a.session_id, a.level || 'own');
    } catch { /* no levels: they are shown as own */ }
    return out;
}

/** The level and the way to change it for one agent of a team: its member row when the team is a launched one, else (it joined a board) its running session. null when neither: an agent with no running session. */
export async function agentSearchAccess(team, agent) {
    const members = await readSearchLevels(team);
    const row = members.get(agent.name) || (agent.session_id && members.get('sid:' + agent.session_id));
    if (row) return row;
    if (!agent.session_id || agent.availability === 'archived') return null;
    const levels = await readBoardLevels(team);
    return { sessionId: agent.session_id, level: levels.get(agent.session_id) || 'own' };
}

/** One line of the access log: a raise (who, from and to) or a read above own (the level asked, the outcome, how many results); never any text. */
const logLine = (r, withAgent) => {
    const who = withAgent ? `${visibleName(r.agent)}: ` : '';
    const n = Number(r.results) || 0;
    const what = r.kind === 'raise' ? `${visibleName(r.set_by) || 'Operator'} changed it from ${r.from_level} to ${r.to_level}` : `read at ${r.to_level}, ${r.outcome === 'refused' ? 'refused' : `${n} result${n === 1 ? '' : 's'}`}`;
    return `${whenText(r.at)} \u00b7 ${who}${what}`;
};
/** The "Recent access" part of the dialog: this agent's newest rows, and a "Show all" that widens it to the whole log (every agent). Nothing is drawn when the log cannot be read. */
function mountAccessLog(host, member) {
    const box = mk('div', 'search-access-log'); box.hidden = true;
    const head = mk('p', 'search-access-note search-access-log-head', 'Recent access'), list = mk('ul', 'search-access-log-list');
    const all = mk('button', 'btn btn-small search-access-log-all', 'Show all'); all.type = 'button';
    box.append(head, list, all); host.append(box);
    serverFetch(splitKey(member.team).server, '/api/search-access/log?limit=100').then(r => r.ok ? r.json() : null).then(d => {
        if (!d || !Array.isArray(d.rows) || !box.isConnected) return;
        const mine = d.rows.filter(r => r.agent === member.name && (!member.team || r.team === splitKey(member.team).name)); // this member of this team: another team's agent of the same name is not shown here
        const draw = every => {
            const rows = every ? d.rows.slice(0, 20) : mine.slice(0, 5);
            list.replaceChildren(...rows.map(r => mk('li', null, logLine(r, every))));
            if (!rows.length) list.append(mk('li', null, 'Nothing above "own" yet.'));
            all.hidden = every || d.rows.length <= mine.slice(0, 5).length;
            head.textContent = every ? 'Recent access, every agent' : 'Recent access';
        };
        all.addEventListener('click', () => draw(true));
        draw(false); box.hidden = false;
    }, () => {});
}

let dialog = null;
const close = () => { if (dialog && dialog.open) dialog.close(); };

/** Open the dialog for one member: { name, id, level }; opts.opener takes the focus back, opts.readOnly forces the Hub's read-only dialog (cloud or self-hosted Hub by default), opts.onChanged(level) runs after a save. */
export function openSearchAccess(member, opts = {}) {
    if (!dialog) {
        dialog = mk('dialog', 'modal-content dlg-confirm reminder-dialog search-access-dialog');
        dialog.id = 'search-access-dialog';
        dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'search-access-title');
        dialog.addEventListener('cancel', e => { if (dialog.dataset.busy) e.preventDefault(); });
        document.body.appendChild(dialog);
    }
    close();
    const readOnly = opts.readOnly ?? (isCloud() || isHub()); // the raise route is the Operator's on this computer alone
    let level = member.level;
    const title = mk('h3', null, `Search access: ${visibleName(member.name)}`); title.id = 'search-access-title';
    const err = mk('div', 'field-error'); err.setAttribute('role', 'alert'); err.hidden = true;
    const acts = mk('div', 'modal-actions modal-footer');
    const cancel = mk('button', 'btn', readOnly ? 'Close' : 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', close);
    const go = mk('button', 'btn btn-primary', 'Save'); go.type = 'button';

    const save = async confirm => {
        err.hidden = true; go.disabled = cancel.disabled = true; dialog.dataset.busy = '1';
        let res = null, msg = '';
        try {
            const r = await serverFetch(splitKey(member.team).server, member.sessionId ? '/api/board-search-access' : `/api/team-members/${encodeURIComponent(member.id)}/search-access`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(member.sessionId ? { session_id: member.sessionId } : {}), level, ...(confirm ? { confirm: 'operator' } : {}) }) });
            res = r.ok ? await r.json().catch(() => ({ ok: true })) : null;
            if (!r.ok) msg = (await r.json().catch(() => ({}))).error || `HTTP ${r.status}`;
        } catch (e) { msg = (e && e.message) || 'Could not save.'; }
        delete dialog.dataset.busy; go.disabled = cancel.disabled = false;
        if (res) { member.level = level; close(); opts.onChanged?.(level); return; }
        err.textContent = msg; err.hidden = false; go.focus();
    };

    const first = () => {
        const body = mk('div', 'modal-body search-access-body');
        if (readOnly) body.append(mk('p', 'search-access-note', `Search reaches: ${(LEVELS.find(l => l[0] === level) || LEVELS[0])[1].toLowerCase()}. Change this on the computer's own dashboard.`));
        else {
            const list = mk('div', 'search-access-levels'); list.setAttribute('role', 'radiogroup'); list.setAttribute('aria-labelledby', 'search-access-title');
            for (const [key, word, reads] of LEVELS) {
                const row = mk('label', 'search-access-level'); const radio = mk('input'); radio.type = 'radio'; radio.name = 'search-level'; radio.value = key; radio.checked = key === level;
                radio.addEventListener('change', () => { level = key; go.textContent = key === 'operator' ? 'Continue' : 'Save'; });
                const text = mk('span', 'search-access-text'); text.append(mk('span', 'search-access-word', word), mk('span', 'search-access-reads', reads));
                row.append(radio, text); list.append(row);
            }
            body.append(list); mountAccessLog(body, member);
            body.append(mk('p', 'search-access-note', 'Changes are logged (who, when, level; never the text). A cloned or imported member starts at "own".'));
        }
        body.append(err);
        acts.replaceChildren(cancel);
        if (!readOnly) acts.append(go);
        go.textContent = level === 'operator' ? 'Continue' : 'Save';
        dialog.replaceChildren(mk('div', 'modal-header', null), body, acts);
        dialog.firstChild.append(title);
    };
    const confirmStep = () => { // the top level asks again, in this dialog
        const h = mk('h3', null, `Let ${visibleName(member.name)} search your chat history?`); h.id = 'search-access-title';
        const body = mk('div', 'modal-body search-access-body'); body.append(mk('p', null, 'It will be able to read your own boards and your own Claude/Codex conversations on this computer, not only its team’s. You can lower this any time.'), err);
        const back = mk('button', 'btn', 'Back'); back.type = 'button'; back.addEventListener('click', () => { first(); dialog.querySelector('input[type="radio"]:checked')?.focus(); });
        const allow = mk('button', 'btn btn-danger', 'Allow all history'); allow.type = 'button'; allow.addEventListener('click', () => save(true));
        const bar = mk('div', 'modal-actions modal-footer'); bar.append(back, allow);
        const head = mk('div', 'modal-header'); head.append(h);
        dialog.setAttribute('aria-labelledby', 'search-access-title');
        dialog.replaceChildren(head, body, bar);
        back.focus();
    };
    go.addEventListener('click', () => { if (level === member.level) { close(); return; } if (level === 'operator') confirmStep(); else save(false); });
    first();
    dialog.addEventListener('close', () => { if (opts.opener && opts.opener.isConnected) opts.opener.focus({ preventScroll: true }); }, { once: true });
    dialog.showModal();
    dialog.querySelector('input[type="radio"]:checked')?.focus();
}
