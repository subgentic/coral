/* The Agents page with no provider (task #24070, the Operator's approved mock v4): when this computer has none of Claude Code, Codex or Antigravity, the page's New agent / New team / New goal cards
 * give way to one panel, "Install a Supported Provider": a row per provider that opens its own install steps (the command with Copy, the sign-in line and the provider's own install page), Check again,
 * and More providers (Settings > Providers). It asks the server whether each is installed (provider_detect.js, as the first-team card does), again when the window gets the focus back, and the cards come back
 * once one is installed. A provider that is installed but signed out cannot run either (task #24408, beta walk #24155 M3): when every installed one says it is signed out, the panel is "Sign in to a provider",
 * with the Providers page's own notice for each (Not signed in, Sign in to <name>, Check again), and the cards come back once one says it is signed in.
 * While either panel shows, the sidebar's New team and More (and its rail's +, and the phone's New) open the panel in place of a wizard that cannot launch, and the empty agent list says why (task #24420).
 * Lazy: home_goal.js loads it with the teams read when the welcome page or the phone's Agents page shows its cards; agent_list_empty.js puts the panel back after the phone's list is redrawn. */
import { isCloud, LOCAL_SERVER } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { copyText } from './utils.js';
import { redrawLiveList } from './list_hooks.js';
const { check } = await importOnce('./provider_detect.js'); // through importOnce: a failed load can be tried again
const NAMES = { claude: 'Claude Code', codex: 'Codex' };
const LAUNCHERS = '.sidebar [data-on-click="m-show-launch-modal-then-select-launch-type"], .sidebar [data-on-click="launch-chooser-show"], .sidebar [data-on-click="launch-show"], #phone-fab'; // the sidebar's New team, More and rail +, the phone's New // the Providers page's names for the CLIs that say whether they are signed in

// The approved mock's rows, in its order: type, name, program, install command and page (a server's own answer wins for both: it is right for the server's OS).
const ROWS = [
    ['claude', 'Claude', 'claude', 'npm install -g @anthropic-ai/claude-code', 'https://code.claude.com/docs/en/overview'],
    ['codex', 'Codex', 'codex', 'npm install -g @openai/codex', 'https://github.com/openai/codex'],
    ['agy', 'Antigravity', 'agy', 'curl -fsSL https://antigravity.google/cli/install.sh | bash', 'https://antigravity.google'],
];

let got = null, asking = null, host = null, hostKind = '', wired = false;

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (text, cls, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };

/** Ask (once a page, or again with recheck) and draw: the panel in place of the cards when nothing is installed, the cards when something is. This computer's own Coral only: through a Hub the page is about other computers. */
export function syncInstallPanel(recheck = false) {
    if (isCloud()) return Promise.resolve();
    if (!wired) { wired = true; const again = () => { if (got?.kind === 'none' || got?.kind === 'signin') syncInstallPanel(true); }; window.addEventListener('focus', again); window.addEventListener('coral:cli-path-saved', again); /* installed in a terminal: seen on coming back; a path saved in Settings: at once (task #25804) */ window.addEventListener('click', toPanel, true); }
    if (got && !recheck) { place(); return Promise.resolve(); }
    asking ||= installed(recheck).then(async d => { got = d; if (d.kind !== 'some') await loadStyles('agents_install.css'); place(); }).finally(() => { asking = null; });
    return asking;
}

/** { kind: 'none', commands, urls } when every provider answered and none is installed; { kind: 'signin', types } when every installed one says it is signed out; { kind: 'some' } otherwise
 *  (an answer that could not be had never hides the cards). */
async function installed(recheck) {
    const answers = await Promise.all(ROWS.map(([type]) => check(type, false, recheck)));
    if (answers.some(d => !d)) return { kind: 'some' };
    const there = ROWS.map(([type]) => type).filter((type, i) => answers[i].found === true && answers[i].supported !== false);
    if (there.length) {
        if (there.some(type => !NAMES[type])) return { kind: 'some' }; // Antigravity has no sign-in status to ask: installed is ready
        const signed = await Promise.all(there.map(type => check(type, true, false))); // asked only of a CLI that is there, as the first-team card asks
        const out = there.filter((type, i) => signed[i] && signed[i].signed_in === false);
        return out.length === there.length ? { kind: 'signin', types: out } : { kind: 'some' };
    }
    const commands = {}, urls = {}, installNotes = {};
    answers.forEach((d, i) => { const type = ROWS[i][0]; if (typeof d.install_command === 'string' && d.install_command) { commands[type] = d.install_command; if (typeof d.install_note === 'string' && d.install_note) installNotes[type] = d.install_note; } if (typeof d.install_url === 'string' && d.install_url) urls[type] = d.install_url; });
    return { kind: 'none', commands, urls, installNotes };
}

/** A launcher clicked while nothing can run (task #24420): the Agents page with the panel, its title focused, in place of the wizard. On the window's capture, so it comes before the page's click handlers. */
function toPanel(e) {
    if (!document.body.classList.contains('no-provider') || !e.target.closest?.(LAUNCHERS)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    window.switchNavTab?.('agents');
    const launcher = e.target.closest(LAUNCHERS);
    importOnce('./app_navigation.js').then(m => { m.showHome(); place(); need(launcher); }).catch(() => {});
}

/** What the launcher wanted and what it needs, as a plain line at the top of the panel, and the keyboard on the first install or sign-in choice (task #25988, Windows walk #25956:
 *  on the Agents page the panel was already showing, so New team seemed to do nothing). */
function need(launcher) {
    if (!host) return;
    const what = /team/i.test(launcher?.textContent || '') ? 'a team' : 'an agent or a team';
    let line = host.querySelector('.agents-install-need');
    if (!line) { line = el('p', 'agents-install-need'); line.setAttribute('role', 'status'); host.querySelector('h2')?.after(line); }
    line.textContent = got?.kind === 'signin' ? `To start ${what}, sign in to ${got.types.map(t => NAMES[t] || t).join(' or ')} first.`
        : `To start ${what}, install a provider first: Claude, Codex or Antigravity. Open its install steps, then Check again.`;
    const t = host.querySelector('.agents-install-toggle, .agents-signin-row button') || host.querySelector('h2');
    if (!t) return;
    if (t.tagName === 'H2') t.tabIndex = -1;
    t.scrollIntoView({ block: 'nearest' }); t.focus();
}

/** The panel where the cards are: the welcome page (wide windows) and the phone's Agents page, which a redraw of its list builds again. */
export function place() {
    const kind = got?.kind === 'none' || got?.kind === 'signin' ? got.kind + (got.types ? ':' + got.types.join() : '') : '', none = !!kind;
    document.body.classList.toggle('no-provider', none);
    const why = none ? got.kind : ''; if ((document.body.dataset.noProvider || '') !== why) { if (why) document.body.dataset.noProvider = why; else delete document.body.dataset.noProvider; redrawLiveList(); } // the empty list's line says why (agent_list_empty.js)
    if (!none) { host?.remove(); host = null; hostKind = ''; return; }
    if (host && hostKind !== kind) { host.remove(); host = null; }
    host ||= got.kind === 'signin' ? signinPanel(got.types) : panel(); hostKind = kind;
    const wide = document.querySelector('#welcome-screen .welcome-launch-list'), phone = [...document.querySelectorAll('.session-list .empty-welcome > h2')].find(h => h.getClientRects().length);
    if (phone) { if (phone.nextElementSibling !== host) phone.after(host); } // the phone's page, when it is the one on screen
    else if (wide && wide.previousElementSibling !== host) wide.before(host);
}

function panel() {
    const box = el('section', 'agents-install'); box.setAttribute('aria-labelledby', 'agents-install-title');
    const icon = el('span', 'agents-install-icon material-icons', 'terminal'); icon.setAttribute('aria-hidden', 'true');
    const copy = el('div', 'agents-install-copy'), title = el('h2', '', 'Install a Supported Provider'); title.id = 'agents-install-title';
    const list = el('div', 'agents-install-list');
    for (const row of ROWS) list.append(providerRow(row));
    const again = button('Check again', 'btn', async () => { again.disabled = true; again.textContent = 'Checking…'; await syncInstallPanel(true); again.disabled = false; again.textContent = 'Check again'; });
    const more = button('More providers', 'cni-link agents-install-more', () => importOnce('./setup_agent.js').then(() => window.showSettingsModal?.('providers')));
    const actions = el('div', 'agents-install-actions'); actions.append(again, more);
    copy.append(title, el('p', 'agents-install-line', 'Choose from Claude, Codex, Antigravity, or more.'), list, actions);
    box.append(icon, copy);
    return box;
}

/** Installed but signed out (task #24408): the Providers page's words and actions for each, so nothing offers New agent / New team / New goal that cannot run. */
async function signinRows(list, types) {
    const { signinNotice } = await importOnce('./provider_signin.js');
    for (const type of types) {
        const row = el('div', 'agents-install-row agents-signin-row'), head = el('div', 'agents-signin-head');
        head.append(el('span', 'agents-install-name', NAMES[type]), el('span', 'agents-signin-state', 'Not signed in'));
        row.append(head, signinNotice({ server: LOCAL_SERVER, type, onAnswer: v => { if (v === true) syncInstallPanel(true); } }));
        list.append(row);
    }
}

function signinPanel(types) {
    const box = el('section', 'agents-install agents-signin'); box.setAttribute('aria-labelledby', 'agents-install-title');
    const icon = el('span', 'agents-install-icon material-icons', 'login'); icon.setAttribute('aria-hidden', 'true');
    const copy = el('div', 'agents-install-copy'), title = el('h2', '', 'Sign in to a provider'); title.id = 'agents-install-title';
    const list = el('div', 'agents-install-list');
    signinRows(list, types).catch(() => {});
    const more = button('Set up another provider', 'cni-link agents-install-more', () => importOnce('./setup_agent.js').then(() => window.showSettingsModal?.('providers')));
    const actions = el('div', 'agents-install-actions'); actions.append(more);
    copy.append(title, el('p', 'agents-install-line', 'Agents start once a provider is signed in.'), list, actions);
    box.append(icon, copy);
    return box;
}

function providerRow([type, name, program, command, url]) {
    const row = el('div', 'agents-install-row'), id = `agents-install-${type}`;
    const toggle = button('', 'agents-install-toggle', () => { const open = toggle.getAttribute('aria-expanded') !== 'true'; toggle.setAttribute('aria-expanded', String(open)); hint.textContent = open ? 'Hide steps' : 'Install steps'; steps.hidden = !open; if (open) fill(); });
    const hint = el('span', 'agents-install-hint', 'Install steps'), chev = el('span', 'material-icons agents-install-chev', 'expand_more'); chev.setAttribute('aria-hidden', 'true');
    toggle.append(el('span', 'agents-install-name', name), hint, chev);
    toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', id);
    const steps = el('div', 'agents-install-steps'); steps.id = id; steps.hidden = true;
    const fill = () => { // drawn on opening, with the server's own command and page when it gave them
        const cmd = got?.commands?.[type] || command, page = got?.urls?.[type] || url, said = got?.installNotes?.[type] || '';
        const line = el('div', 'agents-install-command'), copyBtn = button('Copy', 'btn btn-small', async () => { const ok = await copyText(cmd); copyBtn.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000); });
        copyBtn.setAttribute('aria-label', `Copy the ${name} install command`);
        line.append(el('code', '', cmd), copyBtn);
        const then = el('p'); then.append('2. Run ', el('code', '', program), ' once and sign in.');
        // The official install page first, the command second (the Operator on the Windows CLI walk, task #25804: "all cards should point to the actual cli sites first")
        const src = el('a', 'agents-install-source', `${name} install page`); src.href = page; src.target = '_blank'; src.rel = 'noopener noreferrer';
        const ext = el('span', 'material-icons', 'open_in_new'); ext.setAttribute('aria-hidden', 'true'); src.append(ext);
        const first = el('p'); first.append('1. Install it from the official ', src);
        steps.replaceChildren(first, el('p', '', 'Or run this in a terminal:'), line, ...(said ? [el('p', '', said)] : cmd.startsWith('npm ') ? [el('p', '', 'npm needs Node.js installed.')] : []), then);
    };
    row.append(toggle, steps);
    return row;
}
