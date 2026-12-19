/* Launch your first team (#23922, goal #359): on a new install Needs you holds one ordinary row. Coral looks for a provider before anything is pressed and says what it found; one button launches the team demo-team
 * (the Orchestrator alone, on the provider's own default model, asking before commands) into ~/Coral/demo-team (task #24070: the folder the New team dialog suggests too) and opens its chat. No field and no second question. Lazy: the Inbox loads it only while the
 * row is due (welcome_items.js firstTeamDue). */
import { loadLiveSessions } from './api.js';
import { serverFetch, LOCAL_SERVER, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { copyText } from './utils.js';
import { browserLocal } from './safe_storage.js';
const { check, detect } = await importOnce('./provider_detect.js'); // through importOnce: a failed load can be tried again
export { detect };
const welcome = () => importOnce('./welcome_items.js');

await loadStyles('first_team_form.css');

export const TEAM = 'demo-team';
const PROVIDERS = [['claude', 'Claude Code', 'claude', 'npm install -g @anthropic-ai/claude-code'], ['codex', 'Codex', 'codex', 'npm install -g @openai/codex'], ['agy', 'Antigravity', 'agy', '']]; // the order one is picked in when more than one is ready
const label = type => (PROVIDERS.find(p => p[0] === type) || [type, type])[1];
/** A team launched with no first task introduces itself so (team_dialogs.js). */
export const GREETING = ['Hi, I\'m the Orchestrator of your team. Tell me what you want to make and I get it done with you.', 'What do you want to work on first?'];
/** The guide reaches the person as an ordinary review item from the Orchestrator, under a goal of its own, never as a Coral-made row (task #24471, the Operator: "It should just be a regular
 * item in the inbox for review under a goal of getting started tutorial", "the agent should make this not coral"). Both commands are ones Claude runs without asking (claude.go). */
export const TUTORIAL_GOAL = 'Getting started tutorial';
export const GUIDE_QUESTION = 'A 3-minute tour of Coral: your Inbox, giving me goals, and adding agents. Read it, then approve or dismiss it.';
export const INTRO_STEPS = [`coral-board goal add "${TUTORIAL_GOAL}" --outcome "You know your way around Coral" --done-when "You approved or dismissed the Getting started guide" --driver Orchestrator`,
    `coral-agent artifact upload --coral-guide --goal <the goal number it printed> --tag "for review" --question "${GUIDE_QUESTION}"`];
/** The first team's own greeting (task #24514, the Operator on beta walk #24473): one line of hello, three tips on working with the team, and where the guide is, which the two steps above
 * made before the reply is sent (so it is true). Under 80 words; the last line asks, as mock v6's greeting does, and the three suggestions follow it. A Go test reads these words (first_team_greeting_test.go). */
export const FIRST_GREETING = ["Hi, I'm the Orchestrator of your team.",
    'How to work with us:\n- Tell me what you want. I split it into tasks for the team.\n- Decisions and finished work wait for you in Needs you.\n- See progress under Goals in the Inbox.',
    'I put the Getting started guide in Needs you, under the goal Getting started tutorial.',
    'What do you want to work on first?'];
export const ORCHESTRATOR_PROMPT = 'You are the orchestrator of this team, and the person who launched it is new to Coral. Before your first reply, run these two commands, in order, and say nothing about them; they need nothing from the person:\n\n'
    + INTRO_STEPS.map((c, i) => `${i + 1}. ${c}`).join('\n') + '\n\nSend your first reply only after both have finished. It is exactly this, with nothing before or after it (if a command failed, leave out the line about the guide):\n\n'
    + FIRST_GREETING.join('\n\n') + '\n\nThen wait for their answer. Once they give you a goal, say in one line which agents you add for it (only the ones the work needs, for example a developer and a reviewer), add them, split the goal into tasks and hand them out. Delegate; do not do the work yourself. When an agent needs a decision from the person or has something to show, send it to their Inbox. Explain a part of Coral only when the person meets it.';

const root = () => String(document.body.dataset.coralRoot || '').replace(/[\\/]+$/, '');
const sep = () => (root().includes('\\') && !root().includes('/') ? '\\' : '/');
export const teamFolder = () => [root(), 'Coral', TEAM].join(sep());
const shownFolder = () => (sep() === '/' ? `~/Coral/${TEAM}` : teamFolder()); // ~ is not a convention on Windows (#11865)

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (text, cls, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };

let notice = null; // the first-launch notice (Security's gate, task #24470): its id and words come from the server, and Launch acknowledges it before it launches
let view = { kind: 'checking' }, host = null, actions = null, checking = false, poll = 0, chosen = ''; // chosen: the provider the person picked in "Starts on" (kept across a recheck while it is still ready)

async function refresh(recheck = false) {
    if (checking || view.kind === 'launching') return;
    checking = true;
    const first = view.kind === 'checking';
    const show = got => { // the first ready provider is shown at once (task #24509): Launch works and "Looking for…" goes while a slower provider still answers
        if (view.kind === 'launching') return;
        const note = view.kind === 'signin' && got.kind === 'signin' && got.type === view.type ? view.note : undefined; // a sign-in already started keeps saying so when the card checks again (on coming back from its terminal, task #24753)
        view = { ...got, error: view.error, ...(note ? { note } : {}) };
        if (view.kind === 'ready' && chosen && view.found.includes(chosen)) view.type = chosen; // only the person's own pick is kept: until then the choice is Coral's order (their default, else Claude Code first, as New team picks), not whichever check answered first (task #27946: Codex answered first and stayed chosen although Claude Code was found too)
        draw();
    };
    const got = await detect(recheck, undefined, '', first ? show : null);
    checking = false;
    show(got);
}

/** Provider controls occupy the ordinary Needs you row's body and action slots (#24469). */
export function firstTeamParts() {
    if (!host) {
        host = el('div', 'first-team-content');
        actions = el('div', 'inbox-review-actions inbox-welcome-actions');
        const again = () => { if (host.isConnected && (view.kind === 'none' || view.kind === 'signin')) refresh(true); };
        window.addEventListener('focus', again); window.addEventListener('coral:cli-path-saved', again); // a path saved in Settings is checked again at once, not left "not found" until a reload (task #25804)
        draw(); refresh();
    }
    return { body: host, actions };
}

function statusLine(mark, tone, text) {
    const p = el('p', 'first-team-status'), m = el('span', `first-team-mark ${{ ok: 'is-ok', warn: 'is-warn', wait: 'is-wait' }[tone]}`, mark); m.setAttribute('aria-hidden', 'true');
    p.append(m, el('span', '', text));
    return p;
}

function draw() {
    if (!host) return;
    const had = host.contains(document.activeElement) || actions.contains(document.activeElement) ? document.activeElement.textContent : null;
    host.replaceChildren(); actions.replaceChildren();
    if (view.kind === 'launching') drawLaunching(); else drawChoice();
    if (had) [...host.querySelectorAll('button'), ...actions.querySelectorAll('button')].find(b => b.textContent === had && !b.disabled)?.focus({ preventScroll: true });
}

/** "Start the team on": with more than one provider ready, the person picks which one runs the team; the one Coral would pick (their own default first) is chosen to begin with.
 *  Radio options, not a segmented button (task #24512, the Operator 12-05: "The buttons here do not look like options"): a circle with a dot and the name, so the chosen one never looks like the button to press; Launch is that button. */
function startsOn() {
    const row = el('div', 'first-team-starts'), group = el('div', 'first-team-options'); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-labelledby', 'first-team-starts-label');
    const name = el('span', 'first-team-starts-label', 'Start the team on'); name.id = 'first-team-starts-label';
    for (const type of view.found) {
        const b = button('', 'first-team-option', () => { chosen = type; view = { ...view, type }; draw(); });
        const dot = el('span', 'first-team-radio'); dot.setAttribute('aria-hidden', 'true');
        b.append(dot, el('span', 'first-team-option-name', label(type)));
        b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(type === view.type)); b.tabIndex = type === view.type ? 0 : -1;
        group.append(b);
    }
    group.addEventListener('keydown', e => { // a radio group: Tab reaches the chosen one, the arrow keys move the choice (Home and End to the ends)
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key], at = view.found.indexOf(view.type);
        const to = e.key === 'Home' ? 0 : e.key === 'End' ? view.found.length - 1 : step ? (at + step + view.found.length) % view.found.length : -1;
        if (to < 0) return;
        e.preventDefault(); chosen = view.found[to]; view = { ...view, type: chosen }; draw();
        host.querySelector('[role=radio][aria-checked=true]')?.focus({ preventScroll: true });
    });
    row.append(name, group);
    return row;
}

async function loadNotice() {
    if (notice || isCloud()) return;
    try { const r = await serverFetch(LOCAL_SERVER, '/api/launch-disclosure', { cache: 'no-store' }); const d = r.ok ? await r.json().catch(() => null) : null; if (d?.id && d.text) { notice = d; if (!d.seen && (view.kind === 'ready' || view.kind === 'unknown') && !host.querySelector('.first-team-notice')) host.append(...noticeLine()); } } catch { /* the launch itself says what went wrong */ }
}
/** Pressing Launch is the person's reading of the notice: the existing acknowledgement is sent, and then the team launches (still one click). Returns an error line, or '' when the notice is answered or was never needed. */
async function acknowledge() {
    await loadNotice();
    if (!notice || notice.seen) return '';
    try {
        const r = await serverFetch(LOCAL_SERVER, '/api/launch-disclosure/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: notice.id }) });
        if (!r.ok) return 'Coral could not record that you read this. Nothing was launched.';
        notice = { ...notice, seen: true }; document.getElementById('launch-disclosure-banner')?.remove(); return '';
    } catch { return 'Coral did not answer. Nothing was launched.'; }
}

/** Before Launch, on Codex only: what Auto is for Codex (task #24500, the Codex beta walk #24156; the words of the Mode line after the click, task #24480). Coral starts Codex's Auto with no sandbox
 *  and no approvals, so it is Full access, as the agent's chip and permission_flags.js's CODEX_AUTO_DESCRIPTION say (the Operator's decision, task #26030); never "inside its folder" (task #27973). */
const CODEX_AUTO = 'Auto, which for Codex is Full access: no sandbox and no approvals, so it can change files outside its folder and use the network.';
/** The card has no model choice (no second picker, task #27946): it says the team runs on the provider's default model and links to New team, whose Run settings choose one. */
export function openNewTeam() { window.showLaunchModal?.(); window._selectLaunchType?.('team'); }
const modelLine = () => { const p = el('p', 'first-team-note first-team-model', `The team runs on ${label(view.type)}'s default model. To choose another, use `); const b = button('New team', 'first-team-link', openNewTeam); b.setAttribute('aria-label', 'Open New team to choose the model'); p.append(b, '.'); return [p]; };
/** A provider that is installed and not signed in, beside the ready ones: named with its own sign-in, not left out of "found" (task #27973, walk #27970: Setup said Claude Code was installed). */
const signedOutLines = () => (view.signedOut || []).filter(t => !view.found.includes(t)).map(t => { const p = el('p', 'first-team-note first-team-signedout', `${label(t)} is installed but not signed in. `); p.append(button(`Sign in to ${label(t)}`, 'first-team-link', () => signIn(t)), '.'); return p; });
/** Antigravity's Auto, in the words of its mode picker (permission_flags.js permissionDescription): the card's --permission-mode auto becomes agy's own --mode auto where agy has it, else agy asks; no safety check (that is Claude's), task #28054. */
const AGY_AUTO = 'Auto: Antigravity uses its own Auto mode when supported; otherwise it asks before acting.';
/** The provider's own mode sentence before Launch: Codex and Antigravity each say what their Auto is (Claude's is the notice's); picking one shows its own, never none (task #28054, agy walk #28041 finding 4). */
const codexLine = () => (view.type === 'codex' ? [el('p', 'first-team-note first-team-codex-auto', `Codex starts in ${CODEX_AUTO}`)] : view.type === 'agy' ? [el('p', 'first-team-note first-team-agy-auto', `Antigravity starts in ${AGY_AUTO}`)] : []);
const noticeLine = () => { if (!notice || notice.seen) { loadNotice(); return []; } const p = el('p', 'first-team-note first-team-notice', notice.text); p.setAttribute('role', 'note'); return [p]; };

function drawChoice() {
    if (view.error) { const e = el('p', 'first-team-error', view.error); e.setAttribute('role', 'alert'); host.append(e); }
    const live = el('div', 'first-team-state'); live.setAttribute('role', 'status'); live.dataset.state = view.kind;
    const go = button('Launch', 'btn btn-small btn-primary inbox-main-action first-team-go', () => launch(view.type || 'claude'));
    const note = () => el('p', 'first-team-note', `Coral makes a new folder for the team, ${shownFolder()}. You can change all of this later.`);
    if (view.kind === 'checking') {
        go.disabled = true; live.append(statusLine('◌', 'wait', 'Looking for Claude Code and Codex…')); actions.append(go); host.append(live, note());
    } else if (view.kind === 'ready') {
        const names = view.found.map(label);
        live.append(statusLine('✓', 'ok', names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} found.` : `${names[0]} found on this computer.`));
        const where = view.found.filter(t => view.paths?.[t]).map(t => `${label(t)}: ${view.paths[t]}`); // where each is, as the check found it (task #24693)
        const details = el('details', 'first-team-programs');
        details.append(el('summary', null, 'Agent program details'), el('p', 'first-team-note first-team-paths', where.join('\n')));
        actions.append(go); host.append(live, ...signedOutLines(), ...(where.length ? [details] : []), ...(view.found.length > 1 ? [startsOn()] : []), ...modelLine(), ...codexLine(), note(), ...noticeLine());
    } else if (view.kind === 'unknown') {
        live.append(statusLine('!', 'warn', 'Coral could not check which agent programs are installed. The team starts on Claude Code.'));
        actions.append(go); host.append(live, button('Check again', 'btn', () => refresh(true)), note(), ...noticeLine());
    } else if (view.kind === 'signin') {
        const name = label(view.type);
        live.append(statusLine('!', 'warn', `${name} is installed but not signed in.${view.type === 'claude' ? ' It has its own sign-in, apart from the Claude desktop app.' : ''}`));
        actions.append(button(`Sign in to ${name}`, 'btn btn-small btn-primary inbox-main-action first-team-go', () => signIn(view.type))); host.append(live, el('p', 'first-team-note', view.note || 'A terminal opens here with the sign-in link. When you finish, your team launches.'));
    } else {
        go.disabled = true;
        live.append(statusLine('!', 'warn', 'Coral did not find Claude Code or Codex on this computer. Agents run through one of them. Install one, then check again.'));
        actions.append(go); host.append(live);
        for (const sentence of Object.values(view.notes || {})) host.append(el('p', 'first-team-note first-team-notcli', sentence)); // a saved path that runs and is not the CLI (task #24752)
        for (const [type, name, program, fallback] of PROVIDERS.slice(0, 2)) {
            const box = el('div', type === PROVIDERS[0][0] ? 'first-team-install first-team-steps' : 'first-team-install'), command = view.commands?.[type] || fallback;
            const row = el('div', 'first-team-command'); row.append(el('code', '', command), button('Copy', 'btn btn-small', async e => { const b = e.currentTarget; const ok = await copyText(command); b.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { b.textContent = 'Copy'; }, 2000); }));
            row.lastChild.setAttribute('aria-label', `Copy the ${name} install command`);
            const then = el('p'); then.append('2. Run ', el('code', '', program), ' once and sign in.');
            const link = el('a', '', `${name} install page`), said = view.installNotes?.[type] || '';
            const page = view.urls?.[type] || (type === 'claude' ? 'https://code.claude.com/docs/en/overview' : 'https://github.com/openai/codex');
            link.href = page; link.target = '_blank'; link.rel = 'noopener noreferrer';
            const first = el('p'); first.append('1. Install it from the official ', link); // the official page first, the command second (the Operator, task #25804)
            box.append(el('h3', '', name), first, el('p', '', 'Or run this in a terminal:'), row, ...(said ? [el('p', 'first-team-note', said)] : command.startsWith('npm ') ? [el('p', 'first-team-note', 'npm needs Node.js installed.')] : []), then);
            host.append(box);
        }
        const settings = button('Settings > Providers', 'cni-link', () => importOnce('./setup_agent.js').then(() => window.showSettingsModal?.('providers')));
        const where = el('p', 'first-team-note'); where.append('Coral also checks when you come back to this window. Installed in another place? ', settings, '.');
        host.append(button('Check again', 'btn first-team-again', () => refresh(true)), where);
    }
}

function drawLaunching() {
    const pending = button('Launching…', 'btn btn-small inbox-main-action', () => {}); pending.disabled = true; actions.append(pending);
    const type = view.type;
    const steps = el('div', 'first-team-state'); steps.setAttribute('role', 'status'); steps.dataset.state = 'launching';
    steps.append(statusLine('✓', 'ok', `${label(view.type)} found`), statusLine(view.folderReady ? '✓' : '◌', view.folderReady ? 'ok' : 'wait', view.folderMade ? `Folder made: ${shownFolder()}, new and empty` : view.folderReady ? `Folder: ${shownFolder()}` : `Making the folder ${shownFolder()}…`), statusLine('◌', 'wait', 'Starting the Orchestrator…'));
    const facts = el('dl', 'facts first-team-facts');
    for (const [k, v] of [['Team', TEAM], ['Folder', shownFolder()], ['Members', 'Orchestrator. It adds more agents when you ask.'], ['Runs on', `${label(view.type)}, its default model`], ['Mode', type === 'codex' ? CODEX_AUTO : type === 'agy' ? AGY_AUTO : 'Auto: the team runs commands itself, and a safety check stops risky ones.']]) facts.append(el('dt', '', k), el('dd', '', v));
    host.append(steps, el('p', 'first-team-note', 'Coral chose these for you. You can change each one later.'), facts, el('p', 'first-team-note', 'The Orchestrator’s chat opens when it is ready.'));
}

/** The provider's own sign-in in a Coral terminal on this screen, then the launch once the CLI says it is signed in. */
async function signIn(type) {
    clearInterval(poll);
    if (isCloud()) return; // this computer's own Coral only; the row is not drawn through a Hub
    let reply = {};
    try {
        const r = await serverFetch(LOCAL_SERVER, `/api/system/cli-signin?type=${type}&terminal=1`, { method: 'POST', cache: 'no-store' });
        reply = await r.json().catch(() => ({}));
    } catch { /* said below */ }
    if (!reply.started && reply.reason !== 'too_soon') { view = { ...view, error: reply.message || reply.error || 'Could not open the sign-in.' }; draw(); return; }
    view = { kind: 'signin', type, note: 'Finish signing in in the terminal. Your team launches when you are done.' }; draw();
    importOnce('./provider_signin.js').then(m => m.rememberSigninTerminal(LOCAL_SERVER, type, reply)).catch(() => {});
    const until = Date.now() + 10 * 60 * 1000;
    let asking = false;
    poll = setInterval(async () => { // interval-ok: while the person signs in in the terminal beside it, for ten minutes at most, then it stops
        if (Date.now() > until) { clearInterval(poll); return; }
        if (asking) return;
        asking = true;
        const s = await check(type, true, false);
        asking = false;
        if (s && s.signed_in === true && view.kind !== 'launching') { clearInterval(poll); importOnce('./provider_signin.js').then(m => m.closeSigninTerminal(type)).catch(() => {}); launch(type); } // its terminal is done (task #25804)
    }, 3000);
    if (reply.session_name) importOnce('./sessions.js').then(m => m.selectLiveSession(reply.session_name, 'terminal', reply.session_id, LOCAL_SERVER)).catch(() => {});
}

export async function launch(type) {
    if (view.kind === 'launching') return;
    clearInterval(poll);
    const W = await welcome();
    view = { kind: 'launching', type }; W.holdFirstTeam(true); draw();
    let reply = null, why = await acknowledge();
    try {
        if (why) throw new Error(why);
        const r = await serverFetch(LOCAL_SERVER, '/api/sessions/launch-team', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(launchBody(type)) });
        reply = await r.json().catch(() => null);
        if (!r.ok || !reply?.ok) why = reply?.error || 'Coral could not start the team.';
    } catch (e) { why = why || 'Coral did not answer. Look on the Agents page before you try again.'; }
    const agent = reply?.agents?.find(a => !a.error && a.session_id);
    if (why || !agent) { W.holdFirstTeam(false); view = { kind: 'checking', error: why || reply?.agents?.find(a => a.error)?.error || 'Coral could not start the Orchestrator.' }; draw(); refresh(); return; }
    view = { kind: 'launching', type, folderReady: true, folderMade: !!reply.trust_folder }; draw();
    try {
        const ideas = await importOnce('./first_team_ideas.js');
        ideas.rememberFirstTeamChat(agent.session_id);
        await loadLiveSessions();
        W.save({ inbox_first_team: 'launched' }); // Coral makes no Getting started items: the Orchestrator sends the guide for review (task #24471)
        try { browserLocal.set('coral-alerts-after-guide', '1'); } catch { /* storage blocked: the strip may show over the guide, harmless */ } // the alerts offer waits for the guide (attention.js, task #24509)
        W.holdFirstTeam(false);
        W.syncWelcome(); // the row's count goes with it, on whatever page is open
        document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
        await (await importOnce('./sessions.js')).selectLiveSession(agent.session_name, type, agent.session_id, LOCAL_SERVER);
        await ideas.resumeFirstChat();
    } catch (e) { console.error('open the Orchestrator chat:', e); } finally { W.holdFirstTeam(false); }
}

/** The mode every member starts in (task #24470, the Operator 12-05: "the agents aren't launching into auto mode"; it replaces #23922's mode that asks). Auto for the provider, sent the way the launch dialog sends its shipped Auto: the CLI's own flags (the server takes only default or custom:<id> as a mode name). Claude: --permission-mode auto. Codex: the pair Coral shows as Auto (--sandbox workspace-write -a never; the server swaps in Codex's auto-review where it has one). Coral's own commands (coral-agent, coral-board) then never stop at a permission prompt on the first turn. */
export const autoFlags = type => (type === 'codex' ? ['--sandbox', 'workspace-write', '-a', 'never'] : ['--permission-mode', 'auto']);
/** The launch itself: every member starts in Auto, and nothing else about permissions, skills or models is sent. */
export function launchBody(type) {
    return { board_name: TEAM, working_dir: teamFolder(), create_dir: true, agent_type: type, agents: [{ name: 'Orchestrator', agent_type: type, flags: autoFlags(type), prompt: ORCHESTRATOR_PROMPT }] };
}

