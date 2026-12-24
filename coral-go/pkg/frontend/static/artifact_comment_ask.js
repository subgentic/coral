// Send to agent: the picker inside a comment card, and what came of the ask (split out of attachComments, #8376).
import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
import { isSignedOut } from './overload.js';
import { scrollBehavior } from './motion.js';
import { decisionNeedsPerson, normServer, boardTeamKey } from './server_base.js';
import { state } from './state.js';
const api = await importOnce('./artifact_comments_api.js');
const askUi = await importOnce('./artifact_comment_send.js');
const { agentLink } = await importOnce('./agent_link.js');
const { liveAgentOf } = await importOnce('./agent_live.js');

/** The ask state and actions of one comments panel: `st` is the panel's state (`st.ask` is the open picker), the rest are its draw and announce hooks. */
export function createAsk({ st, panel, render, announce, refresh, ownHex, uploaderHint, ago = () => '' }) {
    const askedBy = new Map(); // comment id -> Map(agent role, lowercase -> words): who was asked into a thread from this panel (the server refuses a second ask of an open one, and says so)
    const canAsk = (c) => !decisionNeedsPerson(st.server) && !!st.board && !!st.data?.canLock && !c.deleted && !c.resolved && c.parentId == null;
    /** Why Send to agent is not offered on this computer's file, when the reason is the missing Approve secret (#13230): `{ id, ssh }` for the computer, null when nothing is wrong. A person who comments on a file from a computer set up
     *  over SSH saw no Send to agent and no word why; the note says it and points at the Computers page, where an SSH computer has a button that sets it up. */
    const askSetup = () => {
        if (!st.board || !st.data?.canLock || !decisionNeedsPerson(st.server)) return null;
        const live = (state.servers || []).find(s => s && normServer(s.id) === normServer(st.server));
        return live ? { id: live.id, ssh: live.transport === 'ssh' } : null;
    };
    // A viewer lifetime owns its picker and transient status, even when the
    // next open uses the same computer, team and file.
    const resetAsk = () => { st.ask = null; delete st.bulkSent; askedBy.clear(); names.clear(); };
    const current = k => st.ask === k && st.lifetime === k.lifetime && st.hex === k.context.hex && st.server === k.context.server && st.board === k.context.board;
    const names = new Map(); // lower-cased role -> the role as written ("UX/UX Engineer"): the line under a comment shows it as written (#12168)
    const askedOf = (id) => askedBy.get(id) || (askedBy.set(id, new Map()), askedBy.get(id));
    // Who is asked into this thread: what the server's list says (an ask that is still open, with how many times the agent has replied: it survives a reload) and what this page sent since (the newest words).
    function askedNow(id) {
        const m = new Map();
        const c = st.data && st.data.comments.find(x => x.id === id);
        for (const k of (c && c.asks) || []) if (k.open && k.agent) { m.set(k.agent.toLowerCase(), askUi.askedWords(k)); names.set(k.agent.toLowerCase(), k.agent); }
        for (const [role, words] of askedOf(id)) m.set(role, words);
        return m;
    }
    // Bulk Send offers only comments never sent, including asks now closed or answered.
    const unsent = c => !(c.asks || []).some(k => k.agent) && !askedOf(c.id).size;
    // The line's rows: each agent asked into the thread with where its ask stands. The server's list wins once it shows more than Sent (a read, a reply); this page's own newest words ('Asked just now') cover only the moment after a send, before the list has caught up.
    function statusNow(id) {
        const m = new Map();
        const c = st.data && st.data.comments.find(x => x.id === id);
        for (const k of (c && c.asks) || []) if (k.open && k.agent) { m.set(k.agent.toLowerCase(), { k, words: askUi.askedWords(k) }); names.set(k.agent.toLowerCase(), k.agent); }
        for (const [role, words] of askedOf(id)) { const cur = m.get(role); if (!cur || askUi.askState(cur.k) === 'sent') m.set(role, { k: cur ? cur.k : null, words }); }
        if (!m.size) for (const k of (c && c.asks) || []) if (k.agent) { m.set(k.agent.toLowerCase(), { k, words: askUi.askedWords(k) }); names.set(k.agent.toLowerCase(), k.agent); } // nobody has it open: asks that ran out (the thread was resolved and reopened, or the window passed) still say it was sent, never "Not sent to an agent yet" for a comment that was (#15239, walk 10 M9)
        return m;
    }
    /** The line under a comment that says where an agent has it (#14129): Sent to A, then Read by A (with the time the server saw its own read call return the comment), then A replied; at rest, and again as soon as a send answers (#12112: it kept saying "Not sent to an agent yet" beside "Asked just now"). Each name as written, a button to the agent's chat (#12168). */
    const fillStatus = (p, id) => {
        const comment = st.data?.comments.find(c => c.id === id);
        if (comment?.deliveries?.length) {
            p.replaceChildren();
            comment.deliveries.forEach((d, i) => {
                if (i) p.append('; ');
                if (!d.agent) { p.append(d.reason === 'Not sent to an agent' ? d.reason : `Not delivered: ${d.reason}`); return; }
                const who = d.agent === 'the agent that uploaded this file' ? document.createTextNode(d.agent) : agentLink(d.agent, { board: boardTeamKey(st.server, st.board) });
                p.append(d.readAt ? 'Read by ' : d.queued ? 'Queued for ' : 'Sent to ', who);
                if (d.readAt) { const time = document.createElement('span'); time.textContent = `, ${ago(d.readAt)}`; time.title = d.readAt; p.append(time); }
                else if (d.queued) p.append(", delivers when it's free");
            });
            return;
        }
        const rows = [...statusNow(id)]; p.replaceChildren();
        if (!rows.length && (st.noTeamSent?.has(id) || (c => !!c && c.mine && c.parentId == null && c.body.startsWith('Changes requested: '))(st.data?.comments.find(x => x.id === id)))) { p.textContent = 'Sent to the agent that uploaded this file'; return; } // typed into its session when the comment was written (#18105): the thread agrees with the toast; so does a Request changes comment (#18701), which the decision itself delivered: it has no ask of its own to read
        if (rows.length === 1 && rows[0][0] === askUi.NO_TEAM_AGENT) { p.textContent = 'Sent to the agent that uploaded this file'; return; } // asked from the sheet: no board, so no ask to read or reply to
        if (!rows.length) { p.textContent = st.undelivered && st.undelivered.get(id) ? `Not delivered: ${st.undelivered.get(id)}` : 'Not sent to an agent yet. Send to agent invites one to reply here; it is optional.'; return; } // one grey line: the help is said only while nothing was sent, never under who has it (task #23300, beta walk 1) // why it went nowhere (#15034)
        const all = (st.data && st.data.comments) || [], top = all.find(x => x.id === id);
        const newest = [top, ...all.filter(x => x.parentId === id && !x.deleted)].filter(Boolean).reduce((a, x) => (!a || Date.parse(x.createdAt) >= Date.parse(a.createdAt) ? x : a), null); // the newest message of the thread (#15119): a read mark says whether THIS was read, not an older one
        rows.forEach(([role, s], i) => {
            if (i) p.append('; ');
            const link = agentLink(names.get(role) || role, { board: boardTeamKey(st.server, st.board) });
            let state = s.k ? askUi.askState(s.k) : 'sent';
            if (link.tagName === 'BUTTON' && s.k && s.k.replies > 0) link.tabIndex = -1; // its reply in this thread has the one Tab stop for the agent; this one stays a click (#15174: Open Orchestrator twice in a row)
            const newestMine = !!newest && newest.mine, readNewest = !!s.k && !!s.k.readAt && (!newest || !(Date.parse(newest.createdAt) > Date.parse(s.k.readAt)));
            if (s.k && newestMine && newest !== top && state !== 'sent' && state !== 'queued') state = readNewest ? 'read' : 'unread'; // the newest message is yours: replied or read earlier says nothing of it until the agent has read it
            if (state === 'replied') p.append(link, ` replied${s.k.replies > 1 ? ` (${s.k.replies} times)` : ''}`);
            else if (state === 'read') {
                p.append('Read by ', link);
                if (s.k.readAt) { const t = document.createElement('span'); t.textContent = `, ${ago(s.k.readAt)}`; t.title = s.k.readAt; p.append(t); }
            } else if (state === 'queued') p.append('Queued for ', link, ", delivers when it's free"); // held while the agent is busy (#14860)
            else if (state === 'unread') p.append('Sent to ', link, `, not read yet${s.k.replies > 0 ? ` (it replied ${s.k.replies === 1 ? 'once' : `${s.k.replies} times`} before)` : ''}`);
            else {
                const who = names.get(role) || role, asleep = !!(liveAgentOf(who, { board: boardTeamKey(st.server, st.board) }) || {}).sleeping; // an agent asleep has it, unread, until it wakes (#15155)
                p.append('Sent to ', link, asleep ? ' (asleep: delivered when it wakes)' : sentWords(s.words));
                if (asleep) {
                    const wake = document.createElement('button'); wake.type = 'button'; wake.className = 'dt-link ac-wake'; wake.textContent = 'Wake'; wake.setAttribute('aria-label', `Wake ${who}`);
                    wake.addEventListener('click', async () => { wake.disabled = true; try { await (await importOnce('./operator_asks.js')).wakeMember({ server: st.server, board: st.board }, who); announce(`Waking ${who}`); } catch (e) { announce(String((e && e.message) || e)); } wake.disabled = false; redrawStatus(id); });
                    p.append(' ', wake);
                }
            }
            if (s.k && s.k.nudged && state !== 'sent') p.append(', reminded');
            if (s.k && s.k.limitReached) p.append('. The agent has reached its reply limit here'); // until the Operator writes again (#15034)
        });
    };
    /** The words after "Sent to A": a first ask says nothing more; one that was asked before says so plainly, not "(already asked)" (#15119). */
    const sentWords = words => { const w = String(words || '').replace(/^./, c => c.toLowerCase()); return !w ? '' : w.startsWith('already asked') ? `, who was already asked about this thread${w.slice('already asked'.length)}` : ` (${w})`; };
    const statusWords = id => { const p = document.createElement('p'); fillStatus(p, id); return p.textContent; };
    const redrawStatus = id => { const p = panel.querySelector(`.ac-card[data-id="${id}"] .ac-ask-status`); if (p) fillStatus(p, id); };
    function askBlock() {
        const k = st.ask;
        return askUi.buildSendBlock({ id: k.id, board: st.board, title: st.board === '~no-team' ? (k.queue.length > 1 ? `Send ${k.queue.length} open comments to ${askUi.NO_TEAM_AGENT}, in time order` : `Send this comment to ${askUi.NO_TEAM_AGENT}`) : undefined, note: st.board === '~no-team' ? 'It is typed into that agent\'s session. There is no board to answer on: it applies the comment.' : undefined, agents: k.agents, empty: k.empty, picked: k.picked, asked: k.queue.length > 1 ? new Map() : askedNow(k.id), count: k.queue.length, long: k.queue.some(q => String(q.body || '').length > askUi.SEND_COMMENT_CAP), results: k.results, busy: k.busy, now: k.now, onNow: st.board === '~no-team' ? undefined : v => { k.now = v; }, error: k.error,
            onToggle: (role) => { if (k.picked.has(role)) k.picked.delete(role); else if (k.picked.size < askUi.MAX_AGENTS) k.picked.add(role); redrawAsk(role); },
            onCancel: () => { st.ask = null; render(); panel.querySelector(`.ac-card[data-id="${k.id}"] .ac-ask-open`)?.focus(); },
            front: k.maker, restOpen: k.restOpen, onRest: v => { k.restOpen = v; }, onSend: () => sendAsk() });
    }
    // The block is drawn again in place (not the whole panel), so a checkbox keeps its focus while it is ticked.
    function redrawAsk(focusRole) {
        const old = panel.querySelector('.ac-ask'); if (!old || !st.ask) return;
        old.replaceWith(askBlock());
        if (focusRole) [...panel.querySelectorAll('.ac-ask input[type="checkbox"]')].find(i => i.value === focusRole)?.focus();
    }
    /** The picker starts with the uploader of the version being viewed ticked: only when that agent is in the list, can be asked now (awake, running) and is not already asked into this thread; otherwise nothing is ticked, as before. The others stay listed and can still be added, and this one unticked. */
    async function tickUploader(k) {
        try {
            if (!Array.isArray(k.agents)) return;
            const { uploaderOf } = await importOnce('./artifact_uploader.js');
            const who = String(await uploaderOf({ hex: k.context.hex, server: k.context.server, board: k.context.board }, uploaderHint?.()) /* the version DISPLAYED (captured at open), never the version the thread's comment was written on (#13995) */ || '').trim().toLowerCase();
            if (!who || !current(k)) return;
            k.maker = who;
            const agent = k.agents.find(a => a.role.toLowerCase() === who);
            if (!agent || !agent.can || (k.queue.length === 1 && askedNow(k.id).has(who)) || k.picked.size >= askUi.MAX_AGENTS) return;
            k.picked.add(agent.role);
        } catch { /* no uploader known: nothing is ticked */ }
    }
    async function openAsk(c, queue = [c]) {
        const k = st.ask = { queue: queue.map(c => ({ ...c, artifactId: ownHex(c) })), context: { hex: st.hex, server: st.server, board: st.board }, lifetime: st.lifetime, id: c.id, hex: ownHex(c), agents: null, picked: new Set(), now: false, results: null, busy: false, error: '' };
        render();
        panel.querySelector('.ac-ask')?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
        if (k.context.board === '~no-team') { // an agent on no team (#18105): no board to list, one agent to ask, the one that uploaded the file; the server finds it and types the comment into its session
            k.agents = [{ role: askUi.NO_TEAM_AGENT, name: askUi.NO_TEAM_AGENT, type: '', can: true, why: '' }]; k.picked.add(askUi.NO_TEAM_AGENT);
            redrawAsk(); panel.querySelector('.ac-ask input[type="checkbox"]:not(:disabled)')?.focus(); return;
        }
        try {
            const { refreshTeamAvailability } = await importOnce('./team_availability.js');
            const data = await refreshTeamAvailability(boardTeamKey(k.context.server, k.context.board), true); // the team of the computer the FILE is on (#13687): a bare board id is asked of this computer, which has no such board for a remote computer's team
            if (!current(k)) return;
            k.agents = askUi.pickableAgents(data && data.agents);
            const named = normServer(k.context.server) === 'local' ? '' : String((state.servers || []).find(s => s.id === k.context.server)?.name || k.context.server);
            k.empty = askUi.emptyWords ? askUi.emptyWords(named, ((data && data.agents) || []).length, k.agents.length) : ''; // why it is empty, said on the picker (#13687)
            await tickUploader(k); // the agent that uploaded this version starts ticked when it can be asked (#13995)
        } catch { if (!current(k)) return; k.agents = 'error'; }
        redrawAsk();
        panel.querySelector('.ac-ask input[type="checkbox"]:not(:disabled)')?.focus();
    }
    async function sendAsk() {
        const k = st.ask; if (!k || !current(k) || k.busy || !k.picked.size) return;
        k.busy = true; k.error = ''; redrawAsk();
        const agents = [...k.picked];
        let res, sentThreads = 0;
        try {
            const { sendCommentQueue } = await importOnce('./artifact_comment_send_queue.js');
            const tally = { total: 0, sent: 0, queued: 0, agents: new Set() };
            const batch = await sendCommentQueue(k.queue, {
                isCurrent: () => current(k),
                send: (c, bundle) => api.sendComment(c.artifactId, k.context.server, c.id, agents, k.now, bundle),
                record: (c, results) => { const saved = st.data?.comments.find(x => x.id === c.id); if (saved?.deliveries?.length) for (const r of results) if (r.state === 'sent' || r.state === 'queued') { saved.deliveries = saved.deliveries.filter(d => d.agent); if (!saved.deliveries.some(d => d.agent === r.agent)) saved.deliveries.push({ agent: r.agent, queued: r.state === 'queued', readAt: '', reason: '' }); } if (k.queue.length > 1) { const live = results.filter(r => r.state === 'sent' || r.state === 'queued' || r.state === 'already_asked'); if (live.length) { tally.total++; for (const r of live) tally.agents.add(r.agent); } } for (const r of results) if (r.state === 'sent' || r.state === 'queued' || r.state === 'already_asked') { names.set(r.agent.toLowerCase(), r.agent); askedOf(c.id).set(r.agent.toLowerCase(), (r.state === 'sent' || r.state === 'queued') ? 'Asked just now' : 'Already asked'); } },
            });
            if (batch.cancelled) return;
            res = batch.response; sentThreads = batch.sentThreads;
            if (k.queue.length > 1 && tally.total) st.bulkSent = { total: tally.total, of: k.queue.length, queued: res.results.some(r => r.state === 'queued'), messages: res.messages || 1, agents: [...tally.agents] }; // what the panel says in place of the button (#20240)
        } catch { res = { ok: false, status: 0, results: [], error: 'Coral could not be reached. Some earlier comments may already have been sent; their status stays in each thread.' }; }
        if (!current(k)) return;
        k.busy = false;
        if (!res.ok) k.error = await reasonOf(res, 'Some comments could not be sent. Check each thread before trying again.');
        if (res.results.length) {
            k.results = res.results;
            const asked = askedOf(k.id);
            for (const r of res.results) if (k.queue.length === 1 && (r.state === 'sent' || r.state === 'queued' || r.state === 'already_asked')) names.set(r.agent.toLowerCase(), r.agent), asked.set(r.agent.toLowerCase(), (r.state === 'sent' || r.state === 'queued') ? 'Asked just now' : 'Already asked');
            const n = res.results.filter(r => r.state === 'sent' || r.state === 'queued').length;
            announce(k.queue.length > 1 ? `Sent ${sentThreads} of ${k.queue.length} comments. Replies come into each comment’s own thread.` : n ? `Asked ${n} agent${n === 1 ? '' : 's'}. Their replies come into this thread.` : 'Nobody was asked.');
            if (res.results.some(r => r.state === 'queued') && !isSignedOut()) refresh(); // the thread says "Queued for <agent>" at once (#14860)
            if (n) for (const ms of [10000, 30000, 90000]) setTimeout(() => { if (current(k) && !isSignedOut()) refresh(); }, ms); // the agents' replies are replies in the thread: fetched a few times while they work
        } else { k.error = await reasonOf(res, 'The comment was not sent.'); }
        if (st.bulkSent) render(); else redrawAsk(); // the panel says 'Sent N open comments' now, not at the next poll (which waits out a busy machine: task #23526)
        for (const c of k.queue) redrawStatus(c.id);
        panel.querySelector('.ac-ask .ac-cancel')?.focus();
    }
    return { resetAsk, canAsk, askSetup, openAsk, openMany: list => { const queue = list.filter(c => canAsk(c) && unsent(c)); if (queue.length) return openAsk(queue[0], queue); }, askBlock, askedNow, unsent, statusWords, fillStatus };
}
