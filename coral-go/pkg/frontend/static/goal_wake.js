/* A goal for a sleeping team (task #22812, the Inbox-only walk): nobody reads a goal until the team's Orchestrator wakes, and Wake lived under Inbox > Teams > team > More. Lazy: loaded when New goal is submitted
 * and when an open goal's page is drawn. The Orchestrator is the team's subscriber the goal editor already picks as the driver; it is asleep when its live row says so (the same row Wake team reads). */
import { boardFetch, splitKey, normServer, sessionServer, boardLabel } from './server_base.js';
import { state } from './state.js';
import { toDrivers } from './goals_adapter.js';
import { importOnce } from './import_once.js';
import { showConfirmModal } from './confirm_dialog.js';
import { showToast } from './utils.js';
import { markHidden } from './visible_marks.js';

const seen = new Map(); // team key -> { at, who }: a goal page redraws often, the answer is good for a few seconds
const FRESH_MS = 8000;

/** The team's Orchestrator when it is asleep: its subscriber id, else null (awake, no Orchestrator, or not known: then nothing is asked). */
export async function sleepingOrchestrator(project, { fresh = false } = {}) {
    const hit = seen.get(project); if (!fresh && hit && Date.now() - hit.at < FRESH_MS) return hit.who;
    let who = null;
    try {
        const r = await boardFetch(project, '/subscribers'); if (!r.ok) return null;
        const rows = await r.json(), list = Array.isArray(rows) ? rows : [], orch = toDrivers(list).find(p => p.orchestrator);
        const sub = orch && list.find(x => x && x.subscriber_id === orch.id), server = normServer(splitKey(project).server);
        const live = sub && sub.session_name && (state.liveSessions || []).find(s => sessionServer(s) === server && `${s.agent_type}-${s.session_id}` === sub.session_name);
        who = live && live.sleeping ? orch.id : null;
    } catch { return null; }
    seen.set(project, { at: Date.now(), who });
    return who;
}

/** Wakes the Orchestrator through the path Wake uses everywhere (operator_ask_wake.js); says so, or why not. Resolves true when it was started. */
export async function wakeOrchestrator(project, who) {
    const { server, name } = splitKey(project);
    try {
        await (await importOnce('./operator_ask_wake.js')).wakeMember({ server, board: name }, who);
        seen.delete(project); showToast(`Woke ${markHidden(who, { strict: true })}.`); return true;
    } catch (e) { showToast(e && e.message ? e.message : 'The Orchestrator could not be woken.'); return false; }
}

/** The question before a goal is created for a sleeping team: "Wake <team>'s Orchestrator?" with Wake / Not now, in the shared confirm dialog. `host` is the open New goal dialog: a modal <dialog> sits in the
 *  top layer over the page, so the question is drawn inside it while it is asked. Resolves 'woke', 'later' (Not now, or Escape) or 'failed' (the wake did not work): the goal is created in every case. */
export function askWake(host, project, who) {
    return new Promise(resolve => {
        const modal = document.getElementById('confirm-modal'), home = modal && modal.parentNode, after = modal && modal.nextSibling;
        let done = false;
        const finish = answer => { if (done) return; done = true; if (home && modal.parentNode !== home) home.insertBefore(modal, after && after.parentNode === home ? after : null); resolve(answer); };
        if (host && modal) host.append(modal);
        const team = markHidden(boardLabel(project), { strict: true });
        showConfirmModal(`Wake ${team}’s Orchestrator?`, 'The team is asleep, so no one reads this goal until the Orchestrator wakes. Wake it now, or create the goal and wake the team later.',
            async () => { finish(await wakeOrchestrator(project, who) ? 'woke' : 'failed'); }, () => finish('later'), { label: 'Wake', cancelLabel: 'Not now', danger: false });
    });
}

/** The goal page's line while the team's Orchestrator sleeps: "Team asleep" and a Wake button (the page's own note, as "Mark done" sits in its note). Hidden otherwise. */
export async function paintAsleep(project, note) {
    const who = await sleepingOrchestrator(project); if (!note.isConnected) return;
    if (!who) { note.hidden = true; note.replaceChildren(); return; }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small goal-asleep-wake'; b.textContent = 'Wake'; b.setAttribute('aria-label', `Wake ${markHidden(who, { strict: true })}: the team is asleep`);
    b.addEventListener('click', async () => { b.disabled = true; if (await wakeOrchestrator(project, who)) { note.hidden = true; note.replaceChildren(); } else b.disabled = false; });
    note.replaceChildren('Team asleep. ', b); note.hidden = false;
}
