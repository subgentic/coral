/* Launch your first team (#23922, goal #359): on a new install Needs you holds this one card. Coral looks for a provider before anything is pressed and says what it found; one button launches the team demo-team
 * (the Orchestrator alone, on the provider's own default model, asking before commands) into ~/coral-home/demo-team and opens its chat. No field and no second question. Lazy: the Inbox loads it only while the
 * card is due (welcome_items.js firstTeamDue). */
import { loadLiveSessions } from './api.js';
import { serverFetch, LOCAL_SERVER, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { copyText } from './utils.js';
const welcome = () => importOnce('./welcome_items.js');

await loadStyles('first_team.css');

export const TEAM = 'demo-team';
const PROVIDERS = [['claude', 'Claude Code', 'claude', 'npm install -g @anthropic-ai/claude-code'], ['codex', 'Codex', 'codex', 'npm install -g @openai/codex'], ['agy', 'Antigravity', 'agy', '']]; // the order one is picked in when more than one is ready
const label = type => (PROVIDERS.find(p => p[0] === type) || [type, type])[1];
export const GREETING = ['Hi, I\'m the Orchestrator of your team. Tell me what you want to make and I get it done with you.', 'What do you want to work on first?'];
export const ORCHESTRATOR_PROMPT = 'You are the orchestrator of this team, and the person who launched it is new to Coral. Your first reply to them is exactly these two lines, with nothing before or after them:\n\n'
    + GREETING.join('\n\n') + '\n\nThen wait for their answer. Once they give you a goal, say in one line which agents you add for it (only the ones the work needs, for example a developer and a reviewer), add them, split the goal into tasks and hand them out. Delegate; do not do the work yourself. When an agent needs a decision from the person or has something to show, send it to their Inbox. Explain a part of Coral only when the person meets it.';

const root = () => String(document.body.dataset.coralRoot || '').replace(/[\\/]+$/, '');
const sep = () => (root().includes('\\') && !root().includes('/') ? '\\' : '/');
export const teamFolder = () => [root(), 'coral-home', TEAM].join(sep());
const shownFolder = () => (sep() === '/' ? `~/coral-home/${TEAM}` : teamFolder()); // ~ is not a convention on Windows (#11865)

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (text, cls, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };

async function check(type, signin, recheck) {
    try {
        const r = await serverFetch(LOCAL_SERVER, `/api/system/cli-check?type=${type}${signin ? '&signin=1' : ''}${recheck ? '&source=cli_recheck' : ''}`, { cache: 'no-store' });
        if (!r.ok) return null;
        return await r.json();
    } catch { return null; }
}

/** What this computer can run: { kind: 'ready', type, found: [types] } | { kind: 'signin', type } | { kind: 'none', commands } | { kind: 'unknown' }. A check that could not be made never blocks the launch. */
export async function detect(recheck = false, types = PROVIDERS.map(p => p[0]), preferred = '') {
    types = preferred && types.includes(preferred) ? [preferred, ...types.filter(t => t !== preferred)] : types; // the person's own default first (#23897), else the order given
    const answers = await Promise.all(types.map(type => check(type, false, recheck)));
    const found = [], signedOut = [], commands = {};
    let unknown = 0;
    for (let i = 0; i < types.length; i++) {
        const type = types[i], d = answers[i];
        if (!d) { unknown++; continue; }
        if (typeof d.install_command === 'string') commands[type] = d.install_command;
        if (d.found !== true || d.supported === false) continue;
        if (type === 'agy') { found.push(type); continue; } // it has no sign-in status command to ask
        const s = await check(type, true, false); // asked only of a CLI that is there
        (s && s.signed_in === false ? signedOut : found).push(type);
    }
    if (found.length) return { kind: 'ready', type: found[0], found };
    if (signedOut.length) return { kind: 'signin', type: signedOut[0], signedOut };
    return unknown === types.length ? { kind: 'unknown' } : { kind: 'none', commands };
}

let view = { kind: 'checking' }, host = null, checking = false, poll = 0, chosen = ''; // chosen: the provider the person picked in "Starts on" (kept across a recheck while it is still ready)

async function refresh(recheck = false) {
    if (checking || view.kind === 'launching') return;
    checking = true;
    const got = await detect(recheck);
    checking = false;
    if (view.kind === 'launching') return;
    view = { ...got, error: view.error };
    if (view.kind === 'ready' && chosen && view.found.includes(chosen)) view.type = chosen;
    draw();
}

/** The card. One element, kept: a redraw of Needs you puts the same one back. */
export function firstTeamCard() {
    if (!host) {
        host = el('section', 'first-team'); host.setAttribute('aria-labelledby', 'first-team-title');
        window.addEventListener('focus', () => { if (host.isConnected && (view.kind === 'none' || view.kind === 'signin')) refresh(true); }); // installed or signed in elsewhere: seen on coming back
        draw();
        refresh();
    }
    return host;
}

function statusLine(mark, tone, text) {
    const p = el('p', 'first-team-status'), m = el('span', `first-team-mark ${{ ok: 'is-ok', warn: 'is-warn', wait: 'is-wait' }[tone]}`, mark); m.setAttribute('aria-hidden', 'true');
    p.append(m, el('span', '', text));
    return p;
}

function draw() {
    if (!host) return;
    const had = host.contains(document.activeElement) ? document.activeElement.textContent : null;
    const title = el('h2', 'first-team-title', view.kind === 'launching' ? 'Launching your team' : 'Launch your first team'); title.id = 'first-team-title';
    host.replaceChildren(title);
    if (view.kind === 'launching') drawLaunching(); else drawChoice();
    if (had) [...host.querySelectorAll('button')].find(b => b.textContent === had && !b.disabled)?.focus({ preventScroll: true });
}

/** "Starts on": with more than one provider ready, the person picks which one runs the team; the one Coral would pick (their own default first) is chosen to begin with. */
function startsOn() {
    const row = el('div', 'first-team-starts'), group = el('div', 'btn-seg'); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-labelledby', 'first-team-starts-label');
    const name = el('span', 'first-team-starts-label', 'Starts on'); name.id = 'first-team-starts-label';
    for (const type of view.found) {
        const b = button(label(type), 'btn', () => { chosen = type; view = { ...view, type }; draw(); });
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

function drawChoice() {
    host.append(el('p', 'first-team-what', 'A team is a group of AI agents that work together on this computer. You talk to one of them, the Orchestrator, and it brings in the others.'));
    if (view.error) { const e = el('p', 'first-team-error', view.error); e.setAttribute('role', 'alert'); host.append(e); }
    const live = el('div', 'first-team-state'); live.setAttribute('role', 'status'); live.dataset.state = view.kind;
    const go = button('Launch your first team', 'btn btn-primary first-team-go', () => launch(view.type || 'claude'));
    const note = () => el('p', 'first-team-note', `Coral makes a new folder for the team, ${shownFolder()}. You can change all of this later.`);
    if (view.kind === 'checking') {
        go.disabled = true; live.append(statusLine('◌', 'wait', 'Looking for Claude Code and Codex…')); host.append(go, live, note());
    } else if (view.kind === 'ready') {
        const names = view.found.map(label);
        live.append(statusLine('✓', 'ok', names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} found.` : `${names[0]} found on this computer.`));
        host.append(...(view.found.length > 1 ? [startsOn(), go] : [go]), live, note());
    } else if (view.kind === 'unknown') {
        live.append(statusLine('!', 'warn', 'Coral could not check which agent programs are installed. The team starts on Claude Code.'));
        host.append(go, live, button('Check again', 'btn', () => refresh(true)), note());
    } else if (view.kind === 'signin') {
        const name = label(view.type);
        live.append(statusLine('!', 'warn', `${name} is installed but not signed in.${view.type === 'claude' ? ' It has its own sign-in, apart from the Claude desktop app.' : ''}`));
        host.append(live, button(`Sign in to ${name}`, 'btn btn-primary first-team-go', () => signIn(view.type)), el('p', 'first-team-note', view.note || 'A terminal opens here with the sign-in link. When you finish, your team launches.'));
    } else {
        go.disabled = true;
        live.append(statusLine('!', 'warn', 'Coral did not find Claude Code or Codex on this computer. Agents run through one of them. Install one, then check again.'));
        host.append(go, live);
        for (const [type, name, program, fallback] of PROVIDERS.slice(0, 2)) {
            const box = el('div', type === PROVIDERS[0][0] ? 'first-team-install first-team-steps' : 'first-team-install'), command = view.commands?.[type] || fallback;
            const row = el('div', 'first-team-command'); row.append(el('code', '', command), button('Copy', 'btn btn-small', async e => { const b = e.currentTarget; const ok = await copyText(command); b.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { b.textContent = 'Copy'; }, 2000); }));
            row.lastChild.setAttribute('aria-label', `Copy the ${name} install command`);
            const then = el('p'); then.append('2. Run ', el('code', '', program), ' once and sign in.');
            box.append(el('h3', '', name), el('p', '', '1. In a terminal, run'), row, then);
            host.append(box);
        }
        const settings = button('Settings > Providers', 'cni-link', () => importOnce('./setup_agent.js').then(() => window.showSettingsModal?.('providers')));
        const where = el('p', 'first-team-note'); where.append('Coral also checks when you come back to this window. Installed in another place? ', settings, '.');
        host.append(button('Check again', 'btn first-team-again', () => refresh(true)), where);
    }
}

function drawLaunching() {
    const type = view.type;
    const steps = el('div', 'first-team-state'); steps.setAttribute('role', 'status'); steps.dataset.state = 'launching';
    steps.append(statusLine('✓', 'ok', `${label(view.type)} found`), statusLine('◌', 'wait', `Making the folder ${shownFolder()} and starting the Orchestrator…`));
    const facts = el('dl', 'facts first-team-facts');
    for (const [k, v] of [['Team', TEAM], ['Folder', shownFolder()], ['Members', 'Orchestrator. It adds more agents when you ask.'], ['Runs on', `${label(view.type)}, its default model`], ['Asks you', type === 'codex' ? 'The team asks before it goes outside its folder or onto the network.' : 'The team asks before it runs a command.']]) facts.append(el('dt', '', k), el('dd', '', v));
    host.append(steps, el('p', 'first-team-note', 'Coral chose these for you. You can change each one later.'), facts, el('p', 'first-team-note', 'The Orchestrator’s chat opens when it is ready.'));
}

/** The provider's own sign-in in a Coral terminal on this screen, then the launch once the CLI says it is signed in. */
async function signIn(type) {
    clearInterval(poll);
    if (isCloud()) return; // this computer's own Coral only; the card is not drawn through a Hub
    let reply = {};
    try {
        const r = await serverFetch(LOCAL_SERVER, `/api/system/cli-signin?type=${type}&terminal=1`, { method: 'POST', cache: 'no-store' });
        reply = await r.json().catch(() => ({}));
    } catch { /* said below */ }
    if (!reply.started && reply.reason !== 'too_soon') { view = { ...view, error: reply.message || reply.error || 'Could not open the sign-in.' }; draw(); return; }
    view = { kind: 'signin', type, note: 'Finish signing in in the terminal. Your team launches when you are done.' }; draw();
    const until = Date.now() + 10 * 60 * 1000;
    let asking = false;
    poll = setInterval(async () => { // interval-ok: while the person signs in in the terminal beside it, for ten minutes at most, then it stops
        if (Date.now() > until) { clearInterval(poll); return; }
        if (asking) return;
        asking = true;
        const s = await check(type, true, false);
        asking = false;
        if (s && s.signed_in === true && view.kind !== 'launching') { clearInterval(poll); launch(type); }
    }, 3000);
    if (reply.session_name) importOnce('./sessions.js').then(m => m.selectLiveSession(reply.session_name, 'terminal', reply.session_id, LOCAL_SERVER)).catch(() => {});
}

export async function launch(type) {
    if (view.kind === 'launching') return;
    clearInterval(poll);
    const W = await welcome();
    view = { kind: 'launching', type }; W.holdFirstTeam(true); draw();
    let reply = null, why = '';
    try {
        const r = await serverFetch(LOCAL_SERVER, '/api/sessions/launch-team', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(launchBody(type)) });
        reply = await r.json().catch(() => null);
        if (!r.ok || !reply?.ok) why = reply?.error || 'Coral could not start the team.';
    } catch { why = 'Coral did not answer. Look on the Agents page before you try again.'; }
    const agent = reply?.agents?.find(a => !a.error && a.session_id);
    W.holdFirstTeam(false);
    if (why || !agent) { view = { kind: 'checking', error: why || reply?.agents?.find(a => a.error)?.error || 'Coral could not start the Orchestrator.' }; draw(); refresh(); return; }
    W.save({ inbox_first_team: 'launched', inbox_welcome: 'on', inbox_welcome_setup: 'off', inbox_welcome_done: 'welcome,agent,team,asks' }); // the one item left is the guide, from the Orchestrator
    view = { kind: 'checking' };
    document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
    try {
        await loadLiveSessions();
        await (await importOnce('./sessions.js')).selectLiveSession(agent.session_name, type, agent.session_id, LOCAL_SERVER);
        (await importOnce('./first_team_ideas.js')).offerIdeas(agent.session_id);
    } catch (e) { console.error('open the Orchestrator chat:', e); }
}

/** The mode that asks (Security on #23922). Codex reads Coral's "default" as unattended (#21335, -a never): its mode that asks is acceptEdits (workspace-write, -a on-request), sent as a flag. */
export const askingFlags = type => (type === 'codex' ? ['--permission-mode', 'acceptEdits'] : []); // the server takes only default or custom:<id> as a mode; any other goes as the CLI's flags, as the launch dialog sends it
/** The launch itself: every member names the mode that asks, and nothing else about permissions, skills or models. */
export function launchBody(type) {
    return { board_name: TEAM, working_dir: teamFolder(), create_dir: true, agent_type: type, agents: [{ name: 'Orchestrator', agent_type: type, permission_mode: 'default', ...(askingFlags(type).length ? { flags: askingFlags(type) } : {}), prompt: ORCHESTRATOR_PROMPT }] };
}

