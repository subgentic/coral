// A folder card is formed from recorded session folders, never terminal text.
import { state } from './state.js';
import { isCloud, sessionServer, serverFetch } from './server_base.js';
import { blockedReason } from './hub_access.js';
import { importOnce } from './import_once.js';
const { readTrustAsk } = await importOnce('./inbox_answer.js');
import { resolveSessionIdentity } from './session_state.js';
import { showToast } from './utils.js';
const reads = new Map(), values = new Map();
// After a trust answer, the agents watched for a second start-up question (#669, #671): each watch maps a click's agents to the question they were answered on,
// with its timer. A card drawn for one of them on another question means a new trust question, so that agent leaves the watch; a watch with no one left stops its timer.
const watches = new Set();
const unwatch = sessions => { for (const w of [...watches]) { for (const s of sessions) if (w.ids.has(s.session_id) && w.ids.get(s.session_id) !== key(s)) w.ids.delete(s.session_id); if (!w.ids.size) { clearTimeout(w.timer); watches.delete(w); } } };
const startupWait = x => x.waiting_for_input && x.waiting_kind === 'startup' && !x.waiting_since; // a start-up screen has no start time
const flight = new Map(); // a group's answer in flight or done, by its members: the list is drawn again while the answers are checked, and the card made anew must show the same (#20865)
const key = s => JSON.stringify([sessionServer(s), s.session_id, s.agent_type, s.waiting_since, s.waiting_summary, s.working_directory]);
const recorded = s => typeof s.working_directory === 'string' ? s.working_directory : '';
const eligible = s => !isCloud() && sessionServer(s) === 'local' && (s.agent_type === 'claude' || s.agent_type === 'agy') && s.session_id && recorded(s) && !blockedReason('local', 'interact') && !s.review && !s.operatorAsk;
// Canonical resolved folder from server trust_folder_resolved when present, else exact recorded-folder match (Security condition 6: group by resolved folder AND agent type).
const trustGroupFolder = (s, r) => (r?.trust ? (r.trust.resolved || (r.trust.folder === recorded(s) ? r.trust.folder : '')) : '');
export function prepareTrustRows(rows, redraw) {
    for (const s of rows) if (eligible(s) && !reads.has(key(s))) {
        const k = key(s);
        reads.set(k, readTrustAsk(s).catch(() => null).then(r => { values.set(k, r); redraw(); }));
    }
 }
export const folderPermission = s => !!values.get(key(s));
export function trustRows(rows, redraw) {
    prepareTrustRows(rows, redraw);
    const out = [], groups = new Map();
    for (const s of rows) {
        const r = eligible(s) && values.get(key(s));
        const folder = trustGroupFolder(s, r);
        if (!folder) { out.push(s); continue; }
        const gk = JSON.stringify([s.agent_type, folder]);
        let group = groups.get(gk);
        if (!group) { group = { ...s, trustGroup: { folder, agentType: s.agent_type, members: [] }, waiting_kind: 'permission' }; groups.set(gk, group); out.push(group); }
        group.trustGroup.members.push({ session: { ...s }, ask: r.ask, screenFolder: r.trust.folder, yes: { ...r.trust.yes } });
        group.display_name = `Trust folder · ${group.trustGroup.members.length} agent${group.trustGroup.members.length === 1 ? '' : 's'}`;
        group.waiting_summary = folder;
    }
    return out;
}
const el = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text) e.textContent = text; return e; };
export function trustGroupCell(row) {
    const { folder, agentType, members } = row.trustGroup;
    const cli = agentType === 'agy' ? 'Antigravity' : 'Claude';
    const cell = el('div', 'inbox-answers inbox-trust-group');
    const note = el('span', 'inbox-trust-note');
    note.append(`${members.length} agent${members.length === 1 ? '' : 's'} asks to trust `, el('code', 'inbox-trust-path', folder), `. This is a lasting answer: ${cli} remembers this folder for future agents.`);
    const go = el('button', 'btn btn-primary inbox-answer inbox-trust-go', 'Yes, I trust this folder'); go.type = 'button';
    const names = el('span', 'inbox-trust-note inbox-trust-members', members.map(m => resolveSessionIdentity(m.session)).join(', '));
    cell.append(note, names, go);
    const gk = JSON.stringify([agentType, folder, members.map(m => key(m.session))]);
    cell.dataset.group = gk;
    const before = flight.get(gk);
    if (!before) unwatch(members.map(m => m.session)); // a new trust question for these agents: an older "another start-up question" toast no longer fits
    if (before?.said) cell.replaceChildren(el('span', 'inbox-trust-note inbox-trust-results', before.said));
    else if (before) go.disabled = true;
    go.addEventListener('click', async event => {
        event.stopPropagation(); go.disabled = true;
        if (flight.has(gk)) return;
        flight.set(gk, {});
        if (flight.size > 50) flight.delete(flight.keys().next().value);
        const skipped = [], sent = [], pending = [];
        for (const m of members) {
            const s = m.session, who = resolveSessionIdentity(s);
            try {
                const live = (state.liveSessions || []).find(x => x.session_id === s.session_id && sessionServer(x) === 'local');
                if (!live || !eligible(live) || live.agent_type !== agentType || recorded(live) !== recorded(s)) { skipped.push(who); continue; }
                const now = await readTrustAsk(live);
                if (!now || !now.trust || now.ask !== m.ask || trustGroupFolder(live, now) !== folder || now.trust.folder !== m.screenFolder || now.trust.yes.label !== m.yes.label || Number(now.trust.yes.n) !== Number(m.yes.n)) { skipped.push(who); continue; }
                const response = await serverFetch('local', `/api/sessions/live/${encodeURIComponent(live.name)}/answer-prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: live.session_id, agent_type: live.agent_type, ask_id: now.ask, n: Number(now.trust.yes.n), label: now.trust.yes.label, text: '', trust_folder: now.trust.folder }) });
                if (response.ok) sent.push(who);
                else { const answer = await response.json().catch(() => ({})); (answer.code === 'answer_sent_prompt_open' ? pending : skipped).push(who); }
            } catch { skipped.push(who); }
        }
        const said = [`Answered ${sent.length} of ${members.length} agents.`, skipped.length ? `Not answered: ${skipped.join(', ')}. Open these agents to review their current question.` : '', pending.length ? `Sent, still waiting: ${pending.join(', ')}.` : ''].filter(Boolean).join(' ');
        flight.set(gk, { said });
        for (const c of document.querySelectorAll('.inbox-trust-group')) if (c.dataset.group === gk) c.replaceChildren(el('span', 'inbox-trust-note inbox-trust-results', said)); // this card, or the one a redraw made in its place
        cell.replaceChildren(el('span', 'inbox-trust-note inbox-trust-results', said));
        showToast(said, !!skipped.length || !!pending.length, 12000);
        // Claude may ask a second start-up question right after the trust answer (its Claude in Chrome menu, #669): "Answered" is true of the trust question, so say plainly that
        // the agents now wait on another one, from the live rows (a new question is new words), not from a guess.
        // Only a start-up wait counts: any other wait is drawn as its own row, and is not "another start-up question".
        const watch = { ids: new Map(members.filter(m => sent.includes(resolveSessionIdentity(m.session))).map(m => [m.session.session_id, key(m.session)])), timer: 0 };
        const watchNext = (tries = 0) => { watch.timer = setTimeout(() => {
            if (!watches.has(watch)) return;
            const asking = members.filter(m => watch.ids.has(m.session.session_id) && (state.liveSessions || []).some(x => x.session_id === m.session.session_id && sessionServer(x) === 'local' && startupWait(x) && String(x.waiting_summary || '') !== String(m.session.waiting_summary || ''))).map(m => resolveSessionIdentity(m.session));
            if (asking.length) { watches.delete(watch); showToast(`${asking.join(', ')} ${asking.length === 1 ? 'now asks' : 'now ask'} another start-up question. See Needs you.`, true, 12000); }
            else if (tries < 3) watchNext(tries + 1);
            else watches.delete(watch);
        }, 2000); };
        if (watch.ids.size) { watches.add(watch); watchNext(); }
    });
    go.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); });
    return cell;
}
// Codex's "Hooks need review" once per team (task #27971): at launch every Codex agent of a team stops on the same question about a plugin in the person's own Codex setup.
// Two or more agents of one team on it are one card that says what it is and offers the one choice that grants nothing, Continue without trusting, for all of them.
// Trust all and Always trust are lasting grants: Coral never picks one for the person, so the card leaves them to the agent's own chat. Each press re-reads that agent's screen first.
// It lives in this file, not its own: a new module adds its name to app.js, the start path (task #27971 kept the start bytes at zero growth). Its names are its own scope.
export const { hooksRows, hooksGroupCell, prepareHooksRows } = (() => {
    const reads = new Map(), values = new Map(), flight = new Map();
    const key = s => JSON.stringify([sessionServer(s), s.session_id, s.waiting_since, s.waiting_kind, s.waiting_summary]);
    const teamOf = s => typeof s.board_project === 'string' ? s.board_project : '';
    const eligible = s => !isCloud() && sessionServer(s) === 'local' && s.agent_type === 'codex' && s.session_id && s.waiting_for_input && teamOf(s) && !blockedReason('local', 'interact') && !s.review && !s.operatorAsk && !s.trustGroup;
    const SKIP = /^continue without trusting\b/i;
    // The server's read of the screen: Codex's hooks review by its own words (as codexHookReview and hooks_review.js read it), with its Continue without trusting choice.
    async function readHooksAsk(s) {
        const params = new URLSearchParams({ after: '0', limit: '1', session_id: s.session_id, agent_type: s.agent_type });
        const resp = await serverFetch('local', `/api/sessions/live/${encodeURIComponent(s.name)}/chat?${params}`);
        if (!resp.ok) return null;
        const po = (await resp.json().catch(() => null) || {}).prompt_options;
        if (!po || po.multi || po.unreadable || !po.ask_id || ![po.title, po.question].some(t => /^hooks need review\b/i.test(String(t || '').trim()))) return null;
        const skip = (po.options || []).find(o => (o.action || 'select') === 'select' && SKIP.test(String(o.label || '').trim()) && Number.isInteger(Number(o.n)));
        return skip ? { ask: String(po.ask_id), skip: { n: Number(skip.n), label: String(skip.label) } } : null;
    }
    function prepareHooksRows(rows, redraw) {
        for (const s of rows) if (eligible(s) && !reads.has(key(s))) {
            const k = key(s);
            if (reads.size > 500) { const old = reads.keys().next().value; reads.delete(old); values.delete(old); }
            reads.set(k, readHooksAsk(s).catch(() => null).then(r => { values.set(k, r); if (r) redraw(); }));
        }
    }
    function hooksRows(rows, redraw) {
        prepareHooksRows(rows, redraw);
        const byTeam = new Map();
        for (const s of rows) if (eligible(s) && values.get(key(s))) { const t = teamOf(s); if (!byTeam.has(t)) byTeam.set(t, []); byTeam.get(t).push(s); }
        const out = [], drawn = new Set();
        for (const s of rows) {
            const team = eligible(s) && values.get(key(s)) ? teamOf(s) : '', same = team ? byTeam.get(team) : null;
            if (!same || same.length < 2) { out.push(s); continue; } // one agent keeps its own row and its own choices
            if (drawn.has(team)) continue;
            drawn.add(team);
            const members = same.map(m => ({ session: { ...m }, ask: values.get(key(m)).ask, skip: { ...values.get(key(m)).skip } }));
            out.push({ ...s, hooksGroup: { team, members }, waiting_summary: String(s.waiting_summary || '') || "A plugin in your Codex setup wants to run its own hooks. The safe choice: Continue without trusting (hooks won't run)", display_name: `Codex hooks · ${members.length} agents` }); // a start-up wait as its members are: its line is the plain summary, not a command
        }
        keepFocus(); // a card the keyboard pressed: its result, or once the card has left, the row beside it
        return out;
    }
    const el = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text) e.textContent = text; return e; };
    // The keyboard stays with the card (UI Accessibility's SHOULD on task #27971, done in task #28021): pressed from the keyboard, the result text takes the focus, and again after a redraw draws it anew;
    // once the card's row has left the list (its agents went on), the row that was beside it does, as Dismiss does (dismiss_wait.js). A pointer's press moves nothing.
    let held = null; // { gk, go: the button pressed, el: the result text focused last, near: the key of the row beside the card }
    const results = said => Object.assign(el('span', 'inbox-trust-note inbox-trust-results', said), { tabIndex: -1 });
    function keepFocus() {
        if (!held) return;
        requestAnimationFrame(() => {
            if (!held) return;
            const a = document.activeElement, mine = held.el || held.go;
            if (a === mine && mine.isConnected && !mine.disabled) return; // still on it
            if (mine.isConnected && !(mine === held.go && mine.disabled)) { held = null; return; } // the person went on (a key, or a click elsewhere): the focus is theirs
            const cards = [...document.querySelectorAll('.inbox-hooks-group')].filter(c => c.dataset.group === held.gk), card = cards.find(c => c.getClientRects().length) || cards[0], said = card?.querySelector('.inbox-trust-results'); // the copy on screen (a narrow page keeps a hidden table copy too)
            if (said) { held.el = said; said.focus({ preventScroll: true }); return; }
            if (card) return; // still answering: the button keeps it
            const near = held.near; held = null;
            const rows = near ? [...(document.getElementById('group-table-view')?.querySelectorAll(`tr[data-key="${CSS.escape(near)}"], .nl-row[data-needs-key="${CSS.escape(near)}"]`) || [])] : [], row = rows.find(r => r.getClientRects().length) || rows[0];
            if (row?.matches('.nl-row')) { row.focus({ preventScroll: true }); return; }
            [...(row?.querySelectorAll('button, .dt-primary') || [])].find(b => b.getBoundingClientRect().width)?.focus({ preventScroll: true });
        });
    }
    function hooksGroupCell(row) {
        const { team, members } = row.hooksGroup;
        const cell = el('div', 'inbox-answers inbox-hooks-group');
        const why = el('span', 'inbox-trust-note inbox-hooks-why', `${members.length} agents of ${team} ask the same. Coral does not need these hooks, and each agent starts without them. Trust all and Always trust are lasting: to choose one of those, open an agent.`);
        const names = el('span', 'inbox-trust-note inbox-trust-members', members.map(m => resolveSessionIdentity(m.session)).join(', '));
        const go = el('button', 'btn btn-small btn-primary inbox-answer inbox-forward inbox-hooks-go', `Continue without trusting (${members.length} agents)`); go.type = 'button';
        go.setAttribute('aria-label', `Continue without trusting the hooks, for ${members.length} agents of ${team}`);
        cell.append(why, names, go); // what it is and the safe choice are the row's own line (the server's summary, task #27971)
        const gk = JSON.stringify([team, members.map(m => key(m.session))]);
        cell.dataset.group = gk;
        const before = flight.get(gk);
        if (before?.said) { cell.replaceChildren(results(before.said)); keepFocus(); }
        else if (before) go.disabled = true;
        go.addEventListener('click', async event => {
            event.stopPropagation();
            if (flight.has(gk)) { go.disabled = true; return; }
            const tr = cell.closest('tr, .nl-row'), near = tr && (tr.nextElementSibling || tr.previousElementSibling);
            held = event.detail === 0 && document.activeElement === go ? { gk, go, el: null, near: near ? near.dataset.key || near.dataset.needsKey || '' : '' } : null; // detail 0: Enter or Space, not a pointer's click
            go.disabled = true;
            flight.set(gk, {});
            if (flight.size > 50) flight.delete(flight.keys().next().value);
            const skipped = [], sent = [];
            for (const m of members) {
                const s = m.session, who = resolveSessionIdentity(s);
                try {
                    const live = (state.liveSessions || []).find(x => x.session_id === s.session_id && sessionServer(x) === 'local');
                    if (!live || !eligible(live) || teamOf(live) !== team) { skipped.push(who); continue; }
                    const now = await readHooksAsk(live); // the screen as it is now: the same question, the same choice, or nothing is pressed
                    if (!now || now.ask !== m.ask || now.skip.n !== m.skip.n || now.skip.label !== m.skip.label) { skipped.push(who); continue; }
                    const response = await serverFetch('local', `/api/sessions/live/${encodeURIComponent(live.name)}/answer-prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: live.session_id, agent_type: live.agent_type, ask_id: now.ask, n: now.skip.n, label: now.skip.label, text: '' }) });
                    (response.ok ? sent : skipped).push(who);
                } catch { skipped.push(who); }
            }
            const said = [`Continued without trusting for ${sent.length} of ${members.length} agents.`, skipped.length ? `Not answered: ${skipped.join(', ')}. Open these agents to see their current question.` : ''].filter(Boolean).join(' ');
            flight.set(gk, { said });
            for (const c of document.querySelectorAll('.inbox-hooks-group')) if (c.dataset.group === gk) c.replaceChildren(results(said));
            cell.replaceChildren(results(said));
            showToast(said, !!skipped.length, 12000);
            keepFocus();
        });
        go.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); });
        return cell;
    }
    return { hooksRows, hooksGroupCell, prepareHooksRows };
})();
