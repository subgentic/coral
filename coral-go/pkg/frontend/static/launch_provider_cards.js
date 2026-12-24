/* The provider cards of New Agent's Agent step (#11235, the Operator's pick, Option B of UI/UX's mockups). Each provider this computer has is a radio card saying "Installed · default <model>"; the open one holds its own Model
 * (with its refresh) and Thinking rows, the levels that provider has or a sentence that it has none; a provider that is not installed sits under "Not installed" with a link to install it and no radio, so it cannot look
 * selectable. The form's own agent select stays the one value (everything that reads it is unchanged: the missing-CLI line, the model list, the permission mode, Launch), and the two Model and Thinking rows are the form's
 * own rows, moved into the open card. Restart keeps launch_agent_pick.js's group. The answers of the CLI checks arrive up to PROBE_MS after the cards are drawn: until then all four are cards, and the missing ones move
 * to "Not installed" and an installed one is selected when nothing was chosen and Claude is missing: none of it while a person is on the group or has chosen (the order and the selection never move under them, #8024). */
import { serverFetch, normServer, LOCAL_SERVER, isLocalServer, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { modelName } from './model_labels.js';
import { copyText } from './utils.js';
import { loadStyles } from './lazy_styles.js';
import { el } from './dom_el.js';

await loadStyles('provider_cards.css'); // the cards' rules are not in the start's stylesheet: they arrive before the first card is drawn (#11403)
const { _getDefaultModels } = await importOnce('./launch_models.js');
const { SIGNIN_TYPES, askSignedIn, signinNotice } = await importOnce('./provider_signin.js'); // ready is installed and signed in, as the first-team card says it (task #24057)

const TYPES = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['pi', 'Pi'], ['opencode', 'OpenCode'], ['hermes', 'Hermes']];
const ALIAS = { gemini: 'agy', antigravity: 'agy' };
const MARKS = { claude: 'C', codex: 'X', agy: 'A', pi: 'P', opencode: 'O', hermes: 'H' }; // the badge letters of the mockup: Codex is X, Antigravity A, so no two badges are the same
const PROBE_MS = 1500;
const LATE_PROBE_MS = 6000; // how long the start waits for a provider that has not answered, when Claude is missing and none is known to be installed (#12169)
// The sign-in command the server gives for OpenCode (agent.OpencodeLoginCommand): the four XDG folders exported, then `opencode auth login`, on one line. A person is asked to paste it into a terminal, so only exactly that
// shape is shown or copied, and only from this computer's own Coral (a remote server or Coral Hub could name any command): anything else gets a sentence instead (#11364, Security).
// No control character in a value, and in PowerShell a quote may appear only DOUBLED, whichever of its four quote characters it is (' and the curly ones U+2018 to U+201B all end a string there): psquote on the server doubles every one.
const POSIX_Q = String.raw`'(?:[^'\x00-\x1f\x7f]|'\\'')*'`, PS_Q = String.raw`'(?:[^'\u2018\u2019\u201a\u201b\x00-\x1f\x7f]|''|\u2018\u2018|\u2019\u2019|\u201a\u201a|\u201b\u201b)*'`;
const SIGNIN_POSIX = new RegExp(String.raw`^(?:export XDG_(?:CONFIG|DATA|CACHE|STATE)_HOME=` + POSIX_Q + String.raw` && ){4}(?:` + POSIX_Q + String.raw`|[A-Za-z0-9_./~+-]+) auth login$`);
const SIGNIN_POWERSHELL = new RegExp(String.raw`^(?:\$env:XDG_(?:CONFIG|DATA|CACHE|STATE)_HOME=` + PS_Q + String.raw`; ){4}(?:& )?(?:` + PS_Q + String.raw`|[A-Za-z0-9_.\\/:~+-]+) auth login$`);
export const signinCommandIsSafe = c => typeof c === 'string' && c.length <= 2000 && (SIGNIN_POSIX.test(c) || SIGNIN_POWERSHELL.test(c));

/** What the server says of that agent's CLI: { found: true|false|null (could not say), url }. */
async function probe(server, type) {
    try {
        const r = await serverFetch(server, `/api/system/cli-check?type=${encodeURIComponent(type)}${SIGNIN_TYPES.includes(type) ? '&signin=1' : ''}`);
        if (!r.ok) return { found: null };
        const d = await r.json();
        if (d.supported === false) return { found: false, url: '', why: typeof d.message === 'string' ? d.message.slice(0, 200) : 'Not offered on this computer.' }; // the server's OS does not offer it (Hermes on Windows, #12038)
        return { found: typeof d.found === 'boolean' ? d.found : null, signedIn: d.found === true && typeof d.signed_in === 'boolean' ? d.signed_in : undefined, url: d.install_url || '', refused: d.found === false && d.refused && typeof d.install_note === 'string' ? d.install_note : '' }; // refused: found but a launch would not use it (#12053)
    } catch { return { found: null }; }
}


export async function buildProviderCards({ group, form, server, implicitDefault }) {
    const select = form && form.querySelector('.acf-agent-type');
    if (!group || !select) return;
    const gen = (group._pickToken = (group._pickToken || 0) + 1);
    delete group.dataset.probed;
    group.classList.add('provider-cards'); group.classList.remove('launch-agent-pick');
    const rowOf = k => { const q = `.sv-row[data-key="${k}"]`, a = [...form.querySelectorAll(q)]; if (a.length > 1) { a.filter(r => group.contains(r)).forEach(r => r.remove()); importOnce('./agent_config_form.js').then(m => m._syncACFModelField(form)); } return form.querySelector(q); }; // stale rows of a reopened dialog (#11821): the form wires its own Model and Thinking again (#11826)
    const modelRow = rowOf('model'), thinkingRow = rowOf('thinking');
    const hold = el('div', 'provider-hold'); hold.hidden = true; // the rows wait here when no card is open
    const thinkingWrap = () => form.querySelector('.acf-thinking-wrap');
    const note = group.id === 'launch-agent-pick' ? document.getElementById('launch-codex-note') : null; // New Agent's own group: Codex stops on Coral's hooks question the first time (hooks_review.js, #6409): said once
    const describeBy = n => { // the group and each radio are described by the note while it shows (a hidden note would still be read); a radio is also described by its own status line
        const on = !n.hidden;
        if (on) group.setAttribute('aria-describedby', n.id); else group.removeAttribute('aria-describedby');
        for (const r of group.querySelectorAll('input[type="radio"]')) r.setAttribute('aria-describedby', [`${group.id}-st-${r.value}`, on ? n.id : ''].filter(Boolean).join(' '));
    };
    const typeNow = () => ALIAS[select.value] || select.value;
    const modelOwned = () => form?.dataset.acfModelDirty === 'true'; // a model the person typed or picked is theirs: a probe's answer must not move the provider under it and drop it (#16210)
    let chosen = false; // a person picked a provider here, or the select moved some other way: the answers of the checks leave the selection alone
    const start = select.value;
    const state = new Map(TYPES.map(([t]) => [t, { found: null, url: '' }])); // found: null until the check answers
    let defaults = {};
    const cards = new Map(), bodies = new Map(); // cards: the tab of each provider (a radio in a label) and the row of each missing one; bodies: the panel of each installed provider (#11709: folder tabs)
    // A provider that must be signed in to a provider of its own (OpenCode, #11364): when the CLI says it is signed in to none, its open card shows the command to run in a terminal (the server's `signin_command`,
    // shown as text, never as markup) with Copy, and Check again asks the CLI itself. Nothing here blocks Launch: the status can be old, and a person may sign in from the agent's own terminal.
    const signin = { type: 'opencode', label: 'OpenCode', signedIn: undefined, command: '' };
    async function askSignin() {
        try {
            const r = await serverFetch(server, `/api/system/cli-check?type=${signin.type}&signin=1`, { cache: 'no-store' });
            const d = r.ok ? await r.json() : null;
            signin.signedIn = d && d.found !== false && typeof d.signed_in === 'boolean' ? d.signed_in : undefined;
            signin.command = signin.signedIn === false && isLocalServer(server) && !isCloud() && signinCommandIsSafe(d.signin_command) ? d.signin_command : ''; // only this computer's own Coral, and only the exact shape
        } catch { signin.signedIn = undefined; signin.command = ''; }
        if (group._pickToken === gen) renderSignin();
    }
    function renderSignin() {
        const box = group.querySelector(`.provider-card-body[data-type="${signin.type}"] .provider-signin`); if (!box) return;
        const on = signin.signedIn === false, withCmd = !!signin.command;
        if (withCmd) box.querySelector('.provider-signin-cmd').textContent = signin.command;
        for (const e of box.querySelectorAll('.provider-signin-go, .provider-signin-adv')) if (e.hidden === withCmd) e.hidden = !withCmd;
        const elsewhere = box.querySelector('.provider-signin-elsewhere'); if (elsewhere.hidden !== withCmd) elsewhere.hidden = withCmd;
        box.querySelector('.provider-signin-lead').textContent = `${signin.label} isn't signed in to any provider${withCmd ? ' on this computer' : ''}.`;
        if (box.hidden === on) box.hidden = !on;
    }
    function signinBox() {
        const box = el('div', 'notice notice-warn notice-compact provider-signin'); box.hidden = true; box.setAttribute('role', 'status');
        const icon = el('span', 'material-icons', 'info'); icon.setAttribute('aria-hidden', 'true');
        const body = el('div', 'provider-signin-body');
        const lead = el('p', 'provider-signin-lead', `${signin.label} isn't signed in to any provider.`);
        const elsewhere = el('p', 'provider-signin-elsewhere', 'Sign in on the computer that runs this Coral.');
        const status = el('p', 'provider-signin-status'); status.setAttribute('role', 'status');
        const go = el('button', 'btn btn-primary provider-signin-go', 'Sign in'); go.type = 'button'; go.hidden = true; // opens a terminal on this computer that runs the login (the server builds the command, #16716)
        go.addEventListener('click', async () => {
            go.disabled = true; status.textContent = 'Opening a terminal\u2026';
            try {
                const r = await serverFetch(server, `/api/system/cli-signin?type=${signin.type}`, { method: 'POST', cache: 'no-store' });
                const j = r.ok ? await r.json() : {};
                status.textContent = j.started ? 'Finish signing in in the terminal that opened, then press Check again.' : j.message || 'Could not open a terminal.';
                if (j.started && j.session_name) (await importOnce('./sessions.js')).selectLiveSession(j.session_name, 'terminal', j.session_id, server).catch(() => {}); // the terminal is open either way; the line above says so
            } catch { status.textContent = 'Could not open a terminal.'; }
            go.disabled = false;
        });
        const again = el('button', 'btn', 'Check again'); again.type = 'button';
        again.addEventListener('click', async () => { again.disabled = true; again.textContent = 'Checking\u2026'; await askSignin(); again.disabled = false; again.textContent = 'Check again'; });
        const adv = el('details', 'provider-signin-adv'); adv.hidden = true;
        adv.append(el('summary', '', 'Advanced: sign in from your own terminal'), el('p', 'provider-signin-how', 'Run this in a terminal, then press Check again.'), el('code', 'provider-signin-cmd'));
        const copy = el('button', 'btn provider-signin-copy', 'Copy command'); copy.type = 'button';
        copy.addEventListener('click', async () => { const ok = await copyText(signin.command); copy.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { copy.textContent = 'Copy command'; }, 2000); });
        adv.append(copy);
        const row = el('div', 'provider-signin-actions'); row.append(go, again);
        body.append(lead, elsewhere, row, status, adv); box.append(icon, body);
        return box;
    }

    const statusOf = type => { const s = state.get(type); if (s.found === null) return 'Checking\u2026'; if (s.found === true && s.signedIn === false) return 'Not signed in'; /* the CLI said so (task #24057) */ /* not known yet, or the check did not answer: never 'Installed' (#12053) */ const d = defaults[type]; return d ? `Installed · default ${modelName(type, d, server)}` : 'Installed'; };
    const noThinking = (card, label) => { const body = bodies.get(card.dataset.type), p = body && body.querySelector('.provider-no-thinking'); if (!p) return; const wrap = thinkingWrap(), known = Array.isArray(form._thinkingLevels); p.hidden = !(card.classList.contains('is-open') && known && wrap && wrap.hidden); p.textContent = `${label} has no thinking levels, so there is nothing to set.`; };

    /** Moving a row blurs what has the focus inside it (the Model field's add form, its select): the provider checks answer late, redraw the cards and move the rows, and Escape then went to the page and not to the form. The focus goes back to what had it. */
    const keepFocus = move => {
        const had = document.activeElement, inside = had && had !== document.body && [modelRow, thinkingRow].some(r => r && r.contains(had));
        move();
        if (inside && had.isConnected && document.activeElement !== had) had.focus({ preventScroll: true });
    };
    function place() { // the open card holds the Model and Thinking rows; with none open they wait in the hold
        const open = cards.get(typeNow());
        const into = open && !open.classList.contains('is-missing') ? bodies.get(open.dataset.type) : hold;
        keepFocus(() => { for (const row of [modelRow, thinkingRow]) if (row && row.parentNode !== into) { const tail = into.querySelector(':scope > .provider-no-thinking'); if (tail) into.insertBefore(row, tail); else into.append(row); } }); // before the "no thinking levels" sentence: it says so under the rows
        // Thinking is the panel's one select (the segmented strip is hidden here): the segmented control made its select aria-hidden and tabindex -1, which is right while the strip is the control and wrong now, so the select is reachable by Tab and read by a screen reader (#11709)
        const think = thinkingRow && thinkingRow.querySelector('select.acf-thinking'); if (think && into !== hold) { think.removeAttribute('aria-hidden'); think.tabIndex = 0; }
        if (into !== hold) { // what a level costs, in one line, and the refresh named on sight on a desktop (#10837)
            const ctl = thinkingRow && thinkingRow.querySelector('.sv-control'); if (ctl && !ctl.querySelector('.provider-think-hint')) ctl.append(el('p', 'sv-help provider-think-hint', 'More thinking is slower and costs more. Default lets the agent choose.'));
            const rf = modelRow && modelRow.querySelector('.acf-model-refresh'); if (rf && !rf.querySelector('.acf-model-refresh-text')) rf.append(el('span', 'acf-model-refresh-text', 'Refresh models'));
        }
        // the thinking sentence sits after the rows: the row hides itself when the provider has no levels
        if (open && into !== hold) noThinking(open, TYPES.find(([t]) => t === typeNow())?.[1] || '');
    }
    function sync() {
        const v = typeNow();
        for (const [type, card] of cards) {
            const on = type === v && !card.classList.contains('is-missing');
            card.classList.toggle('is-open', on);
            if (on && card.isConnected) card.scrollIntoView({ inline: 'nearest', block: 'nearest' }); // five tabs scroll on a phone: the chosen one is always in view
            const body = bodies.get(type); if (body) body.hidden = !on;
            const r = card.querySelector('input'); if (r) r.checked = on;
        }
        place();
        if (note) { note.hidden = !(v === 'codex' && normServer(server) === LOCAL_SERVER); describeBy(note); }
    }

    const makeSigninNotice = type => signinNotice({ server, type, onAnswer: v => { if (group._pickToken !== gen || v === undefined) return; state.get(type).signedIn = v; draw(); if (group.id === 'launch-agent-pick') importOnce('./launch_where.js').then(m => m.mountLaunchWhere('agent')).then(p => p?.refresh()).catch(() => {}); } });
    const paintStatus = () => {
        for (const [type, card] of cards) {
            const st = card.querySelector('.provider-status'), t = statusOf(type), body = bodies.get(type), out = state.get(type).signedIn === false;
            if (st) st.textContent = t;
            const line = body?.querySelector('.provider-body-status'); if (line) line.textContent = t || '';
            const notice = body?.querySelector('.provider-signout');
            if (out && body && !notice) body.prepend(makeSigninNotice(type)); else if (!out) notice?.remove();
            if (card.classList.contains('is-sole-ready')) {
                card.classList.toggle('is-signed-out', out);
                card.querySelector('.provider-ready-tick').textContent = out ? '!' : '\u2713';
                card.querySelector('.provider-ready').textContent = out ? ': not signed in' : ': ready (detected)';
            }
        }
        sync();
    };

    function draw() {
        if (group._pickToken !== gen) return; // a newer build owns the group
        keepFocus(() => drawCards());
    }
    function drawCards() {
        for (const row of [modelRow, thinkingRow]) if (row) hold.append(row); // out of the cards before they are replaced
        group.replaceChildren(hold);
        cards.clear(); bodies.clear();
        const offered = TYPES.filter(([t]) => !state.get(t).why), installed = offered.filter(([t]) => state.get(t).found !== false), missing = offered.filter(([t]) => state.get(t).found === false);
        const sole = installed.length === 1; // one segment: nothing to choose between
        const strip = el('div', 'provider-strip'), panel = el('div', 'provider-panel'); // folder tabs across the top, one per agent; the open tab joins its panel, which holds that agent's Model and Thinking
        for (const [type, label] of installed) {
            const head = el('label', 'provider-card provider-card-head'); head.dataset.type = type;
            const input = el('input'); input.type = 'radio'; input.name = `${group.id}-radios`; input.value = type;
            input.addEventListener('change', () => { if (!input.checked) return; chosen = true; select.value = type; select.dispatchEvent(new Event('change', { bubbles: true })); });
            input.setAttribute('aria-label', label); // the name is the provider's; its status is the description
            const mark = el('span', 'provider-mark', MARKS[type] || label[0]); mark.setAttribute('aria-hidden', 'true');
            const st = el('span', 'provider-status', statusOf(type)); st.id = `${group.id}-st-${type}`;
            head.append(input, mark, el('span', 'provider-name', label), st);
            const out = state.get(type).signedIn === false; // installed, and the CLI says it is signed out: not ready (task #24057)
            if (sole && state.get(type).found === true) { // the one provider this computer has, found: nothing to pick, so it reads as a status and not as a button (#23842)
                head.classList.add('is-sole-ready'); head.classList.toggle('is-signed-out', out); head.setAttribute('role', 'status'); input.hidden = true; // the radio stays checked for the form, out of the tab order and the reading order
                const tick = el('span', 'provider-ready-tick', out ? '!' : '\u2713'); tick.setAttribute('aria-hidden', 'true');
                head.prepend(tick); head.append(el('span', 'provider-ready', out ? ': not signed in' : ': ready (detected)'));
                strip.classList.add('is-sole-ready');
            }
            const body = el('div', 'provider-card-body'); body.dataset.type = type; body.hidden = true;
            const line = el('p', 'provider-body-status sv-hint', statusOf(type)); // the open tab's status, at the top of its panel
            if (head.classList.contains('is-sole-ready')) line.hidden = true; // the status above already says it is ready: no 'Installed' under it (#23854)
            const none = el('p', 'provider-no-thinking sv-hint'); none.hidden = true; none.setAttribute('role', 'status');
            body.append(line, none);
            if (type === signin.type) body.prepend(signinBox());
            if (out) body.prepend(makeSigninNotice(type)); // the first-team card's words and Sign in action
            strip.append(head); panel.append(body); cards.set(type, head); bodies.set(type, body);
        }
        group.append(strip, panel);
        // What this computer lacks is not told here (#15887): the reasons, the paths and the install links live in Settings. One link opens them, and shows only when some provider is not usable.
        if (missing.length || TYPES.some(([t]) => state.get(t).why)) {
            for (const [type] of TYPES) if (state.get(type).why) select.querySelector(`option[value="${type}"]`)?.remove(); // an agent this computer's OS does not offer is no option
            const more = el('button', 'provider-setup', 'Set up another provider'); more.type = 'button';
            more.addEventListener('click', async () => { await window.showSettingsModal?.('providers'); const pane = document.getElementById('settings-pane-providers'); if (pane && !pane.hidden) { pane.focus({ preventScroll: true }); } }); // Settings > Providers, scrolled to and focused (#23841: it opened Defaults)
            group.append(more);
        }
        sync();
        renderSignin();
    }

    select.addEventListener('change', () => { if (select.value !== start) chosen = true; sync(); });
    form.addEventListener('acf-synced', () => { const open = cards.get(typeNow()); if (open && !open.classList.contains('is-missing')) noThinking(open, TYPES.find(([t]) => t === typeNow())?.[1] || ''); });
    group.hidden = false; // shown BEFORE the cards are drawn: keepFocus puts the keyboard back in the Model field (an open add form) after the redraw, and a hidden group takes no focus (#11763)
    draw();
    form.classList.add('has-agent-pick'); // the group is the one place that names the provider: the form's own select stays (hidden by css) and follows it (#6407)
    _getDefaultModels(server).then(d => { if (group._pickToken !== gen) return; defaults = d || {}; paintStatus(); }).catch(() => {});
    const probes = TYPES.map(([t]) => probe(server, t));
    const found = await Promise.all(probes.map(p => Promise.race([p, new Promise(r => setTimeout(() => r({ found: null }), PROBE_MS))])));
    if (group._pickToken !== gen || !group.isConnected) return; // another New Agent opened meanwhile
    TYPES.forEach(([t], i) => state.set(t, found[i]));
    // nothing was ever chosen and the built-in default is not here: start on the first provider that is
    if (!chosen && !modelOwned() && implicitDefault && typeNow() === 'claude' && found[0].found === false) {
        const first = TYPES.findIndex((_, i) => found[i].found === true);
        if (first >= 0) { select.value = TYPES[first][0]; select.dispatchEvent(new Event('change', { bubbles: true })); chosen = false; }
    }
    // Claude is missing and nothing was chosen, but a provider has not answered yet (the check runs "<cli> --version", which Hermes, a Python program, takes seconds to do): wait for it a while longer before
    // giving up on finding one to start on (#12169). The cards are already drawn and usable; this only moves the start, and not once a person has chosen.
    if (!chosen && !modelOwned() && implicitDefault && typeNow() === 'claude' && found[0].found === false && !found.some(f => f.found === true) && found.some(f => f.found === null)) {
        const late = await Promise.race([Promise.all(probes), new Promise(r => setTimeout(() => r(null), LATE_PROBE_MS))]);
        if (late && group._pickToken === gen && group.isConnected && !chosen && !modelOwned()) {
            TYPES.forEach(([t], i) => state.set(t, late[i]));
            const first = TYPES.findIndex((_, i) => late[i].found === true);
            if (first >= 0) { select.value = TYPES[first][0]; select.dispatchEvent(new Event('change', { bubbles: true })); chosen = false; }
        }
    }
    if (!group.contains(document.activeElement) || !chosen) draw(); // moving a card would drop the keyboard from it: only when nobody is on the group
    else paintStatus();
    group.dataset.probed = '1';
    if (state.get(signin.type).found === true) askSignin();
    // a later check of a CLI (Check again, or after Set path and Save) draws its card again from the fresh answer (#10161)
    const onChecked = async e => {
        if (!group.isConnected || group._pickToken !== gen) { document.removeEventListener('cli-checked', onChecked); return; } // an older build of this group (the dialog opened again since) draws nothing: its rows are the form's OLD ones, and drawing them put a second Model field into the dialog, which the form's own reads then missed (#16404)
        const type = ALIAS[e.detail.type] || e.detail.type; if (!state.has(type)) return;
        state.set(type, { found: !!e.detail.found, url: state.get(type).url, why: state.get(type).why, refused: e.detail.refused || '', signedIn: await askSignedIn(server, type) });
        if (group.isConnected && group._pickToken === gen) { if (!group.contains(document.activeElement)) draw(); else paintStatus(); }
    };
    document.addEventListener('cli-checked', onChecked);
}
