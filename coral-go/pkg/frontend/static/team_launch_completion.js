import { importOnce } from './import_once.js';
import { isPhoneLayout } from './phone_layout.js';
import { showToast, OPERATOR_ID } from './utils.js';
import { loadLiveSessions } from './api.js';
import { boardFetch, identityKey } from './server_base.js';
const { goalWrite } = await importOnce('./goal_write.js');
const { applyTeamBoardSettings } = await importOnce('./team_launch_settings.js');

// Launch completion shares the dialog's role predicate without importing the dialog.
export function createTeamLaunchCompletion({ isOrchestrator }) {
/** A first task's title: its first sentence (up to 80 characters), else its first 60 characters cut at a word with an ellipsis; the whole text is the body (#10279, Beta #10325). */
function firstTaskTitle(text) {
    const flat = String(text || '').trim().replace(/\s+/g, ' ');
    const sentence = /^.*?[.!?](?=\s|$)/.exec(flat);
    if (sentence && sentence[0].length <= 80) return sentence[0];
    if (flat.length <= 80) return flat;
    const cut = flat.slice(0, 60), at = cut.lastIndexOf(' ');
    return (at > 30 ? cut.slice(0, at) : cut).replace(/[\s.,;:!?-]+$/, '') + '\u2026';
}

/** The first task as a task of the team, assigned to its lead (titled by its first sentence, the whole text the body), and, when asked, the team's goal with the task under it. A refusal is said in a toast and the board line still goes (#10007, #10279). */
async function addFirstTask(key, lead, goal, saveGoal = false) {
    const title = firstTaskTitle(goal);
    const makeGoal = async (required = false) => { // the first task is also the team's goal, and the task is listed under it (#10279)
        try {
            const g = await goalWrite(key, 'goal_create', 0, '/goals', 'POST', { title, ...(goal !== title ? { outcome: goal } : {}), subscriber_id: OPERATOR_ID }); // previewed first when the Hub asks for it (#13503)
            if (!g.ok) throw new Error(String(g.status));
            const id = Number((await g.json()).id) || null;
            if (id) showToast(required ? "This team requires a goal for every task, so your first task was saved as its goal: it is on the Goals tab." : "Your first task is saved as the team's goal: it is on the Goals tab."); // the Goals 1 that appears says where it came from (#10532); made though the switch was off, it says why (task #23419)
            return id;
        } catch { showToast('The team started, but its goal was not saved. Add it on the Goals tab.', true); return null; }
    };
    let goalId = saveGoal ? await makeGoal() : null;
    const send = async () => boardFetch(key, '/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body: goal, assigned_to: lead, created_by: 'Operator', ...(goalId ? { goal_id: goalId } : {}) }),
    });
    try {
        let r = await send();
        if (r.status === 400 && !goalId && await r.clone().json().then(j => j && j.code === 'goal_required', () => false)) {
            // The team requires a goal for every task (a planning-approval choice sets that) and the person did not ask to save this one as the goal: the goal is made after all, so the task is accepted (#20019)
            goalId = await makeGoal(true);
            if (goalId) r = await send();
        }
        if (!r.ok) throw new Error(String(r.status));
    } catch { showToast('The team started, but the first task was not added to its Tasks tab.', true); }
}
/** Open the launched team, and post the goal to its lead: the agent named Orchestrator, else the first member. The goal that could not be sent is left in the message box of the team page's Messages tab with a toast, to send again without launching the team twice. */
async function _openLaunchedTeam(server, boardName, goal, agents, seen, boardSettings = null, saveGoal = false, { fromInbox = false, label = '', launched = [], defaultType = '' } = {}) {
    const key = identityKey(server, boardName);
    const lead = (agents.find(a => isOrchestrator(a.name)) || agents[0]).name;
    const content = goal ? `@${lead} ${goal}` : '';
    let sent = !goal;
    try {
        await seen; // on a remote, until the hub lists the team (or the wait runs out: the post and the open are still tried)
        const unsaved = await applyTeamBoardSettings(key, boardSettings); // Require a goal, the health check's rules and the messaging switches, held until the board existed (#7407)
        if (unsaved) showToast(unsaved, true, undefined, { action: { label: 'Open Team settings', onClick: () => window.showTeamWorkingModeWorkspace?.(key) } });
        if (goal) {
            await addFirstTask(key, lead, goal, saveGoal); // the request is work on the Tasks tab as well as a line on the board (#10007)
            const r = await boardFetch(key, '/messages', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subscriber_id: OPERATOR_ID, as: 'Operator', content }),
            });
            sent = r.ok;
        }
    } catch { sent = false; }
    // Launched from the Inbox with its first task sent: the person stays where they started, and the team's questions and reviews arrive there; the team itself is one press away (task #23419, walk 7 L7).
    if (fromInbox && sent) {
        showToast(`${label || boardName} started. Its questions and reviews come here, to Needs you.`, false, undefined, { action: { label: 'Open team', onClick: () => importOnce('./team_page.js').then(m => m.openTeamPage(key, { tab: 'needs' })) } });
        return;
    }
    // The goal went to the lead (task #26026, the Operator): the person lands in the Orchestrator's own page, as after launching one agent, with the message box focused on a desktop; its starting state shows if its session is not up yet.
    // The first member when there is no Orchestrator. A goal that could not be sent keeps the team page's Messages tab, where the unsent text waits.
    const entry = sent ? (launched.find(a => a && !a.error && a.session_name && isOrchestrator(a.name)) || launched.find(a => a && !a.error && a.session_name)) : null;
    if (entry) {
        try {
            await loadLiveSessions();
            const type = (agents.find(a => a.name === entry.name) || {}).agent_type || defaultType;
            const { selectLiveSession } = await importOnce('./sessions.js');
            await selectLiveSession(entry.session_name, type, entry.session_id, server);
            const box = document.getElementById('command-input'), phone = window.matchMedia?.('(pointer: coarse)').matches || isPhoneLayout();
            if (!phone && box && box.getClientRects().length > 0) box.focus();
            return;
        } catch { /* the team page opens below, as before */ }
    }
    try {
        await loadLiveSessions();
        const { openTeamPage } = await importOnce('./team_page.js');
        await openTeamPage(key, { tab: sent ? 'needs' : 'messages' }); // sent: the Inbox, where the first approval arrives; failed: the Board, where the message box has the unsent text
    } catch { /* the toast and the row are still there */ }
    const input = document.getElementById('mb-post-input');
    if (!sent) {
        if (input && !input.value) { input.value = content; input.dispatchEvent(new Event('input', { bubbles: true })); }
        showToast('The team started, but the first task was not sent. It is in the message box: press Send to try again.', true);
    }
    // Sent: the page opens on Needs you, where the Board's input is hidden — focus the heading (#16732). Failed: the Board tab is showing and the message box has the unsent text — focus the input so the person can re-send. A touch screen always gets the heading, whose focus does not raise the on-screen keyboard over a page nobody has looked at yet (#10281, #10067).
    const isPhone = window.matchMedia?.('(pointer: coarse)').matches || isPhoneLayout(); // the phone layout counts as a phone whether or not the browser says coarse (#10589)
    const heading = document.getElementById('team-page-title');
    (sent || isPhone ? heading : input || heading)?.focus({ preventScroll: sent || isPhone });
}
return { _openLaunchedTeam };
}
