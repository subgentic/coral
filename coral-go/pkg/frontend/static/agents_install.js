/* The Agents page with no provider (task #24070, the Operator's approved mock v4): when this computer has none of Claude Code, Codex or Antigravity, the page's New agent / New team / New goal cards
 * give way to one panel, "Install a Supported Provider": a row per provider that opens its own install steps (the command with Copy, the sign-in line and the provider's own install page), Check again,
 * and More providers (Settings > Providers). It asks the server whether each is installed (provider_detect.js, as the first-team card does, without the sign-in question: a provider that is there but signed out
 * keeps the cards, whose dialogs offer the sign-in), again when the window gets the focus back, and the cards come back once one is installed.
 * Lazy: home_goal.js loads it with the teams read when the welcome page or the phone's Agents page shows its cards; agent_list_empty.js puts the panel back after the phone's list is redrawn. */
import { isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { copyText } from './utils.js';
const { check } = await importOnce('./provider_detect.js'); // through importOnce: a failed load can be tried again

// The approved mock's rows, in its order: type, name, program, install command and page (a server's own answer wins for both: it is right for the server's OS).
const ROWS = [
    ['claude', 'Claude', 'claude', 'npm install -g @anthropic-ai/claude-code', 'https://code.claude.com/docs/en/overview'],
    ['codex', 'Codex', 'codex', 'npm install -g @openai/codex', 'https://github.com/openai/codex'],
    ['agy', 'Antigravity', 'agy', 'curl -fsSL https://antigravity.google/cli/install.sh | bash', 'https://antigravity.google'],
];

let got = null, asking = null, host = null, wired = false;

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (text, cls, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };

/** Ask (once a page, or again with recheck) and draw: the panel in place of the cards when nothing is installed, the cards when something is. This computer's own Coral only: through a Hub the page is about other computers. */
export function syncInstallPanel(recheck = false) {
    if (isCloud()) return Promise.resolve();
    if (!wired) { wired = true; window.addEventListener('focus', () => { if (got?.kind === 'none') syncInstallPanel(true); }); } // installed in a terminal: seen on coming back
    if (got && !recheck) { place(); return Promise.resolve(); }
    asking ||= installed(recheck).then(async d => { got = d; if (d.kind === 'none') await loadStyles('agents_install.css'); place(); }).finally(() => { asking = null; });
    return asking;
}

/** { kind: 'none', commands, urls } when every provider answered and none is installed; { kind: 'some' } otherwise (an answer that could not be had never hides the cards). */
async function installed(recheck) {
    const answers = await Promise.all(ROWS.map(([type]) => check(type, false, recheck)));
    if (answers.some(d => !d) || answers.some(d => d.found === true && d.supported !== false)) return { kind: 'some' };
    const commands = {}, urls = {};
    answers.forEach((d, i) => { const type = ROWS[i][0]; if (typeof d.install_command === 'string' && d.install_command) commands[type] = d.install_command; if (typeof d.install_url === 'string' && d.install_url) urls[type] = d.install_url; });
    return { kind: 'none', commands, urls };
}

/** The panel where the cards are: the welcome page (wide windows) and the phone's Agents page, which a redraw of its list builds again. */
export function place() {
    const none = got?.kind === 'none';
    document.body.classList.toggle('no-provider', none);
    if (!none) { host?.remove(); return; }
    host ||= panel();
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

function providerRow([type, name, program, command, url]) {
    const row = el('div', 'agents-install-row'), id = `agents-install-${type}`;
    const toggle = button('', 'agents-install-toggle', () => { const open = toggle.getAttribute('aria-expanded') !== 'true'; toggle.setAttribute('aria-expanded', String(open)); hint.textContent = open ? 'Hide steps' : 'Install steps'; steps.hidden = !open; if (open) fill(); });
    const hint = el('span', 'agents-install-hint', 'Install steps'), chev = el('span', 'material-icons agents-install-chev', 'expand_more'); chev.setAttribute('aria-hidden', 'true');
    toggle.append(el('span', 'agents-install-name', name), hint, chev);
    toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', id);
    const steps = el('div', 'agents-install-steps'); steps.id = id; steps.hidden = true;
    const fill = () => { // drawn on opening, with the server's own command and page when it gave them
        const cmd = got?.commands?.[type] || command, page = got?.urls?.[type] || url;
        const line = el('div', 'agents-install-command'), copyBtn = button('Copy', 'btn btn-small', async () => { const ok = await copyText(cmd); copyBtn.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000); });
        copyBtn.setAttribute('aria-label', `Copy the ${name} install command`);
        line.append(el('code', '', cmd), copyBtn);
        const then = el('p'); then.append('2. Run ', el('code', '', program), ' once and sign in.');
        const src = el('a', 'agents-install-source', `${name}'s install page`); src.href = page; src.target = '_blank'; src.rel = 'noopener noreferrer';
        const ext = el('span', 'material-icons', 'open_in_new'); ext.setAttribute('aria-hidden', 'true'); src.append(ext);
        steps.replaceChildren(el('p', '', '1. In a terminal, run'), line, then, src);
    };
    row.append(toggle, steps);
    return row;
}
