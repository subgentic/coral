/* Read-only setup checks. Installation commands are displayed, never executed. */
import { serverFetch, normServer } from './server_base.js';
import { fetchSystemStatus } from './system_status.js';
import { setHidden } from './dom_write.js';
import { importOnce } from './import_once.js';
const cache = new Map();
const requests = new WeakMap();
const cliPending = new Map(), cliViews = new Map();

function start(element) {
    requests.get(element)?.abort();
    const controller = new AbortController();
    requests.set(element, controller);
    return controller;
}
function current(element, controller) { return element.isConnected && requests.get(element) === controller; }
// Only an https address becomes a link (a server's answer is data, not markup).
const httpsURL = u => typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '';
/** A CLI that is missing, or a configured path that cannot run, blocks the launch that needs it: the form listens (launch_dialog.js) and keeps its Launch button off, with this message as the reason. */
function blocksLaunch(element, on) {
    if (on) element.dataset.blocksLaunch = '1'; else delete element.dataset.blocksLaunch;
    element.dispatchEvent(new CustomEvent('cli-blocks-launch', { bubbles: true }));
}
const PATH_FIELD = { claude: 'claude', codex: 'codex', pi: 'pi', opencode: 'opencode', agy: 'agy', antigravity: 'agy', gemini: 'agy' }; // the Settings field of each CLI (one for Antigravity and Gemini)
/** A 'Set path' button for a launch that a missing CLI blocks (Mobile and Desktop testers, #10013): it opens Settings > Providers with that provider's card open and that CLI's field in it, and when Settings is closed again `onClosed` runs (the check again), so the person is back in the dialog with the blocker gone or still named. */
export function cliPathButton(type, onClosed, stillBlocked = () => false) {
    const field = PATH_FIELD[String(type).toLowerCase()];
    if (!field) return null;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small btn-primary cli-set-path';
    b.textContent = 'Set path'; b.setAttribute('aria-label', `Set the ${type} CLI path in Settings`);
    b.addEventListener('click', async () => {
        await window.showSettingsModal?.('providers');
        const card = document.getElementById(`settings-provider-${field}`); if (card && card.dataset.state === 'missing') card.dataset.state = 'setup';
        const paths = document.getElementById(`settings-provider-advanced-${field}`); if (paths) paths.open = true;
        const input = document.getElementById(`settings-cli-path-${field}`); if (input) { input.scrollIntoView({ block: 'center' }); input.focus(); }
        const modal = document.getElementById('settings-modal'); if (!modal || !onClosed) return;
        const watch = new MutationObserver(() => {
            if (getComputedStyle(modal).display !== 'none') return;
            watch.disconnect();
            onClosed();
            // a save that has only just gone through may not show in the first check: look again while it is still blocked (#10161)
            for (const ms of [700, 1800, 3500]) setTimeout(() => { if (stillBlocked()) onClosed(); }, ms);
        });
        watch.observe(modal, { attributes: true, attributeFilter: ['style', 'class'] });
    });
    return b;
}
function renderCLI(element, text, recheck, {pending = false, command = '', url = '', note = '', pathType = ''} = {}) {
    element._cliDraw = null; element.replaceChildren(); element.style.display = '';
    element.setAttribute('role','status'); element.setAttribute('aria-live','polite');
    const label = document.createElement('span'); label.textContent = text; element.append(label);
    // The vendor's own install page first (it does not assume Node and npm); the one-line command is the shortcut for a person who has them.
    if (httpsURL(url)) {
        const p = document.createElement('p'); p.className = 'cli-install-link'; p.append('Install it from ');
        const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = url.replace(/^https:\/\//, ''); p.append(a, ', then check again.'); element.append(p);
    }
    if (command || (note && typeof note === 'string')) {
        const fold = document.createElement('details'); fold.className = 'disclosure cli-advanced-fold';
        const sum = document.createElement('summary'); sum.textContent = 'Advanced'; fold.append(sum);
        if (command) { const help = document.createElement('p'); help.textContent = 'In your terminal: '; const code = document.createElement('code'); code.textContent = command; help.append(code); fold.append(help); }
        if (note && typeof note === 'string') { const p = document.createElement('p'); p.className = 'cli-install-note'; p.textContent = String(note); fold.append(p); }
        element.append(fold);
    }
    const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-small';
    button.textContent = pending ? 'Checking…' : 'Check again'; button.disabled = pending;
    button.addEventListener('click', recheck);
    const setPath = pathType && !pending ? cliPathButton(pathType, recheck, () => element.dataset.blocksLaunch === '1') : null; // the fix, one tap away, beside the re-check button (#10013)
    if (!setPath) { element.append(button); return; }
    const actions = document.createElement('span'); actions.className = 'cli-actions'; actions.append(button, setPath); element.append(actions); // the two wrap together, right-aligned
}

export async function checkAgentCLI(type, element, {force = false, command = '', url = '', note = '', server = 'local'} = {}) {
    if (!element) return;
    // Multi-server hub: the CLI must exist on the server the agent will run on.
    server = normServer(server);
    const cacheKey = server === 'local' ? type : `${server}|${type}`;
    const controller = start(element); element._cliDraw = null; // a refused banner still loading its line is not drawn over this check
    if (type === 'terminal') { element.style.display = 'none'; blocksLaunch(element, false); return; }
    const recheck = () => checkAgentCLI(type, element, {force:true,command,url,note,server});
    const show = data => { element._cliDraw = null;
        document.dispatchEvent(new CustomEvent('cli-checked', { detail: { type, found: data.found === true, refused: typeof data.refused === 'string' && data.refused ? String(data.install_note || '') : '' } })); // the agent tiles follow it (launch_agent_pick.js, #10161)
        if (data.found && (data.status === 'probe_failed' || data.status === 'timeout')) {
            renderCLI(element, `${type} CLI found, but version check ${data.status === 'timeout' ? 'timed out' : 'failed'}.`, recheck); blocksLaunch(element, false); return;
        }
        if (data.found) { element.style.display = 'none'; blocksLaunch(element, false); return; }
        // Found, and a launch would refuse it (an agent works in its folder, #12053): not plainly installed, and installing it again would not fix it; the note says why and the setting to use.
        // The same short line and Why? as the list of CLIs (#12364); the server's whole sentence if the helper cannot load. Drawn in one go when the line is ready: drawing the
        // status first and the line a tick later showed a banner with no line on every re-check (a late settings or server sync re-checks from the cache, task #25518); the
        // banner on screen stays until then, and any later draw of this element (Checking…, another answer) wins.
        if (data.refused && typeof data.install_note === 'string') { blocksLaunch(element, true);
            const drawn = element._cliDraw = {}, draw = parts => { if (element._cliDraw !== drawn) return; renderCLI(element, `${type} CLI found but not used.`, recheck, {pathType: type});
                const box = document.createElement('div'); box.className = 'cli-refused-why'; box.append(...parts); element.insertBefore(box, element.querySelector('.cli-actions, button')); };
            Promise.all([importOnce('./cli_missing_list.js'), importOnce('./lazy_styles.js')]).then(async ([m, ls]) => { await ls.loadStyles('provider_cards.css'); draw(m.refusedBlock(data.install_note, {})); }).catch(() => draw([String(data.install_note)]));
            return; }
        // A configured path that cannot be run (#4354): say so, not that the CLI is missing (it is never swapped for the one on PATH).
        if (data.configured && data.message) { renderCLI(element, `${type}: ${data.message}`, recheck, {pathType: type}); blocksLaunch(element, true); return; }
        blocksLaunch(element, true);
        renderCLI(element, `${type} CLI was not found.`, recheck, {command:data.install_command || command, url:data.install_url || url, note:data.install_note || note, pathType: type});
    };
    // A check belongs to the server/provider, not to the DOM node a form may replace.
    // Keep current views subscribed; a forced check supersedes older responses for this key.
    const views = cliViews.get(cacheKey) || new Map(); cliViews.set(cacheKey, views);
    const visit = fn => { for (const [el, view] of views) { if (!current(el, view.controller)) views.delete(el); else fn(view); } };
    const pending = () => { renderCLI(element, `Checking ${type} CLI…`, recheck, {pending:true}); if (force || cliPending.get(cacheKey)?.force || element.dataset.blocksLaunch === '1') blocksLaunch(element, true); };
    const failed = error => { renderCLI(element, error instanceof SyntaxError ? `Could not check ${type} CLI: invalid response.` : error.message || `Could not check ${type} CLI.`, recheck); blocksLaunch(element, false); }; // an unavailable check is not evidence of a missing CLI; launch access has its own refusal
    views.set(element, { controller, show, pending, failed }); visit(() => {});
    if (force) cache.delete(cacheKey);
    const cached = cache.get(cacheKey);
    if (!force && !cliPending.has(cacheKey) && cached && Date.now() - cached.at < 30000) { show(cached.data); return; }
    // A forced check (Check again) still out is the one answer for every form (cli_check_order). An ordinary check still out is not joined: it may never answer (a slow or dropped request), and a form opened after it would wait on it for good (restart_slow_cli, task #24797). That form asks again; the newest answer is the one every view shows, an older one that comes back later is dropped.
    if (!force && cliPending.get(cacheKey)?.force) { pending(); return cliPending.get(cacheKey).promise; }
    const run = { force }; cliPending.set(cacheKey, run);
    visit(view => view.pending());
    run.promise = (async () => {
        const transport = new AbortController();
        let deadline;
        try {
            // Bound both the fetch and response body: an unavailable check is unknown,
            // and must release every subscribed launch form even if fetch ignores abort.
            const expired = new Promise((_, reject) => {
                deadline = setTimeout(() => {
                    reject(new Error(`Could not check ${type} CLI: check timed out. Check again.`));
                    transport.abort();
                }, 15000);
            });
            const data = await Promise.race([(async () => {
            const response = await serverFetch(server, `/api/system/cli-check?type=${encodeURIComponent(type)}${force ? '&source=cli_recheck' : ''}`, {cache:force?'no-store':'default', signal:transport.signal});
            if (response.status === 403) throw new Error('Needs Launch access on this computer.');
            if (!response.ok) throw new Error(`Could not check ${type} CLI (HTTP ${response.status}).`);
            return response.json();
            })(), expired]);
            if (!data || typeof data.found !== 'boolean' || (data.agent_type && data.agent_type !== type)) throw new Error(`Could not check ${type} CLI: unexpected response.`);
            if (data.status !== undefined && (!['available','missing','probe_failed','timeout'].includes(data.status) || (data.status === 'missing') === data.found)) throw new Error(`Could not check ${type} CLI: inconsistent response.`);
            if (cliPending.get(cacheKey) !== run) return;
            cache.set(cacheKey,{at:Date.now(),data}); cliPending.delete(cacheKey); visit(view => view.show(data));
        } catch (error) {
            if (cliPending.get(cacheKey) === run) { cliPending.delete(cacheKey); visit(view => view.failed(error)); }
        } finally { clearTimeout(deadline); if (cliPending.get(cacheKey) === run) cliPending.delete(cacheKey); }
    })();
    return run.promise;
}

/** First run: tmux missing is said once in the launch form, with the one command for this OS and a Check again; Launch stays off with it as the reason (#6046).
 *  Only where the backend needs tmux and the launch is on this computer; nothing is installed. */
export async function checkTmuxForLaunch(element, {force = false, isLocal = () => true} = {}) {
    if (!element) return;
    const controller = start(element);
    const recheck = () => checkTmuxForLaunch(element, {force:true, isLocal});
    // A launch on another server is that server's to report: this dashboard's tmux is not the one the agent will run in.
    if (!isLocal()) { element.replaceChildren(); setHidden(element, true); blocksLaunch(element, false); return; }
    try {
        const response = await fetchSystemStatus({fresh:force});
        if (!response.ok) throw new Error(`Could not check tmux (HTTP ${response.status}).`);
        const data = await response.json();
        if (!data || typeof data.tmux_available !== 'boolean') throw new Error('Could not check tmux: unexpected response.');
        if (!current(element,controller)) return;
        if (data.tmux_available || data.tmux_required === false || data.effective_backend === 'pty') { element.replaceChildren(); setHidden(element, true); blocksLaunch(element, false); return; }
        blocksLaunch(element, true); setHidden(element, false);
        renderCLI(element, 'tmux is not installed. Coral needs tmux to run agents.', recheck, {command:data.tmux_install_command || ''});
    } catch (error) {
        if (!current(element,controller) || error.name === 'AbortError') return;
        // A check that failed says nothing about tmux: it does not hold the launch.
        element.replaceChildren(); setHidden(element, true); blocksLaunch(element, false);
    }
}

export { checkTmux, initPrerequisiteChecks } from './tmux_banner.js';
