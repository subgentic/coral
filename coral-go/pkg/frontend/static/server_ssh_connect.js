/* Add computer's choice, and Connect to a running Coral over SSH (task #25318, the Operator's approved mock).
 *
 * The choice: connect to a Coral that already runs there over SSH (new), set Coral up there over SSH (server_ssh_setup.js), or connect by its address and key (the form of registered_server_view.js).
 * Connect: the person names the SSH host and the port Coral listens on there. The hub reads that Coral's API key itself over SSH (task #25919) and the paste field only appears when it could not, with the reason. The hub reaches it through `ssh -W` to that computer's loopback, the way it reaches a computer it set
 * up, and installs, upgrades and restarts nothing (internal/server/routes/hub_connect_ssh.go). The steps are the setup flow's plan and host-key step, then a check (SSH reached, Coral answers on the
 * port and takes the key, its version) and the press that saves it. A different version is a warning, never a stop. Each failure says what happened in plain words, with a next step.
 * Everything from the hub, and through it from the far Coral (its version), is set as text, never as markup. The key the person pasted is sent to the hub only, and is not kept on the page once
 * the computer is saved or the flow is left. */

import { reasonOf } from './request_json.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';

const { portProblem } = await importOnce('./server_ssh_setup.js', 'the SSH setup'); // the same port rule as a set up (it also loads ssh_setup.css, whose rules this page uses)

await loadStyles('ssh_connect.css');

const DEFAULT_PORT = '8420';

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

/** A Material icon, for the eye only. */
function icon(name, cls) {
    const i = el('span', `material-icons ${cls || ''}`.trim(), name);
    i.setAttribute('aria-hidden', 'true');
    return i;
}

async function api(method, path, body) {
    let resp;
    try {
        resp = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    } catch {
        return { ok: false, status: 0, data: {} };
    }
    let data = {};
    try { data = await resp.json(); } catch { /* an empty body */ }
    return { ok: resp.ok, status: resp.status, data };
}

const sayError = (r, fallback) => reasonOf(r.data, fallback);

function button(label, cls, onClick, disabled = false) {
    const b = el('button', `btn ${cls || ''}`.trim(), label);
    b.type = 'button';
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
}

/** One line with a long form (1280) and a short one (a phone), as the mock words each. */
function twoLengths(tag, cls, long, short) {
    const e = el(tag, cls);
    e.append(el('span', 'ssh-wide', long), el('span', 'ssh-narrow', short));
    return e;
}

/** The three ways of Add computer, in the mock's words and order. way: what onPick is given. */
export const ADD_WAYS = [
    { way: 'connect', title: 'Connect to a running Coral over SSH', when: 'It already runs Coral. This hub connects with your SSH access and changes nothing there.', short: 'It already runs Coral. Nothing changes there.', go: 'Connect' },
    { way: 'setup', title: 'Set up Coral over SSH', when: 'It does not run Coral yet, or you want this hub to install and upgrade it.', short: 'Install or upgrade Coral there.', go: 'Set up' },
    { way: 'address', title: 'Connect by address and key', when: 'It is reachable at a web address (https, or your own network).', short: 'It has a web address.', go: 'Enter address' },
];

/** Draw Add computer's choice into host. onPick(way) is called with the way chosen; focus: the way whose card takes the focus (back from it), else the first. Returns { unmount }. */
export function mountAddChooser(host, { onPick = () => {}, focus = '' } = {}) {
    const root = el('div', 'servers-form ssh-setup ssh-choose');
    root.append(el('h4', '', 'Add a computer'), el('p', 'ssh-intro', 'How do you reach it?'));
    const list = el('div', 'ssh-choices');
    for (const w of ADD_WAYS) {
        const card = el('button', 'ssh-choice');
        card.type = 'button';
        card.dataset.way = w.way;
        const go = el('span', `btn ssh-choice-go${w.way === 'connect' ? ' btn-primary' : ''}`, w.go);
        go.setAttribute('aria-hidden', 'true'); // the card is the button; this is how the mock draws it at 1280
        card.append(el('strong', 'ssh-choice-title', w.title), twoLengths('span', 'ssh-choice-when', w.when, w.short), go);
        card.addEventListener('click', () => onPick(w.way));
        list.append(card);
    }
    root.append(list);
    host.replaceChildren(root);
    (root.querySelector(`.ssh-choice[data-way="${focus}"]`) || root.querySelector('.ssh-choice'))?.focus();
    return { unmount() { host.replaceChildren(); } };
}

/** Why the hub could not read the API key over SSH (the hub's closed list of words), as the paste step says it (task #25919). */
export function keyReadWhy(reason, port) {
    switch (reason) {
    case 'no_coral_found': return 'it found no Coral program there';
    case 'not_running_there': return `Coral is not running on port ${port} there`;
    case 'no_key_yet': return 'Coral there has not made an API key yet';
    case 'bad_output': return 'what it printed there was not an API key';
    case 'unsupported_os': return 'this hub cannot read it on a Windows computer';
    }
    return 'the command did not run over SSH';
}

/** What each failure says, and which next steps it offers (the mock's section 4). who: the computer as the person named it; port; version: what that Coral answered. */
export function failureWords(kind, { who, port, version, existingLabel, existingHow, error } = {}) {
    const how = { address: 'by address', 'ssh-setup': 'set up over SSH', 'ssh-connected': 'connected over SSH' }[existingHow] || '';
    switch (kind) {
    case 'ssh': return { title: 'SSH refused', text: `This hub could not sign in to ${who} over SSH${error ? `: ${error}` : '.'}`, help: `Check that ssh ${who} works in a terminal on this computer, and that your SSH key is unlocked (ssh-add).`, next: ['retry', 'edit-host'] };
    case 'no_coral': return { title: 'No Coral on that port', text: `SSH reached ${who}, but nothing answers on port ${port} there.`, help: 'Coral may be stopped, or use another port. Start Coral there, or check its port (it shows it on start). If it does not run Coral at all, set it up instead.', next: ['retry', 'setup', 'edit-port'] };
    case 'key_rejected': return { title: 'Key rejected', text: `Coral on ${who} answered, but did not accept that key.`, help: 'Paste the key from Settings > Remote access there. If several Corals run on that computer, check you have the port of the one the key belongs to.', next: ['new-key'] };
    case 'too_old': return { title: 'Too old to connect', text: version ? `${who} runs Coral ${version}, too old to connect to a hub this way.` : `${who} runs a Coral too old to connect to a hub this way.`, help: 'Update Coral on that computer and try again. Or let this hub set it up: Set up over SSH installs its own up-to-date Coral beside it.', next: ['retry', 'setup'] };
    case 'already': return { title: 'Already in your list', text: `This Coral is already in your list as ${existingLabel || 'another computer'}${how ? ` (${how})` : ''}.`, help: 'The same computer is not added twice. Remove the old row first if you want to reach it over SSH instead.', next: existingLabel ? ['open'] : [] };
    case 'key_changed': return { title: 'The host key changed', text: `${who} shows a different host key from the one saved here.`, help: 'If you expected it (the computer was rebuilt), forget the saved key and confirm the new one. If not, stop.', next: ['forget', 'stop'] };
    }
    return { title: 'It did not connect', text: error || 'Something went wrong.', help: '', next: ['retry'] };
}

/**
 * Draw Connect to a running Coral over SSH into host. onClose() when the person leaves it or it is done; onChanged() when the list changed; onPick(way) for "Set up over SSH instead";
 * onOpen(label) for "Open <computer>". Returns { unmount }.
 */
export function mountSshConnect(host, { onClose = () => {}, onChanged = () => {}, onPick = () => {}, onOpen = () => {} } = {}) {
    const st = { step: 'loading', hosts: [], plan: null, error: '', busy: false, keysOk: false, failure: null, focus: '', dead: false, form: { picked: '', host: '', port: DEFAULT_PORT, key: '', label: '' }, keyWhy: '' };

    const who = () => st.form.picked || st.form.host.trim().replace(/:22$/, '');
    const reached = () => String((st.plan && st.plan.target) || '').replace(/:22$/, '') || who(); // the check names the account SSH signed in as (chris@build-box), as the mock does
    const port = () => (st.plan && st.plan.port) || Number(st.form.port.trim() || DEFAULT_PORT);
    const name = () => st.form.label.trim() || st.form.picked || st.form.host.trim().replace(/^[^@]*@/, '').replace(/:\d+$/, '');

    function stop() { st.dead = true; st.form.key = ''; }
    async function dropPlan() {
        const p = st.plan;
        st.plan = null;
        if (p && p.phase !== 'done') { try { await api('DELETE', `/api/servers/provision/${encodeURIComponent(p.plan)}`); } catch { /* it expires */ } }
    }
    async function leave() { await dropPlan(); stop(); onClose(); }
    /** The fallback: the hub could not read the key (or the key it read was not accepted), so the person pastes it. */
    function toPaste(focus = 'ssh-connect-key') { st.step = 'paste'; st.failure = null; st.error = ''; st.busy = false; st.form.key = ''; st.focus = focus; draw(); }
    function toForm(focus) { st.step = 'form'; st.failure = null; st.error = ''; st.busy = false; st.focus = focus || ''; draw(); }
    function fail(kind, extra = {}) { st.step = 'failed'; st.busy = false; st.failure = { kind, ...extra }; draw(); }

    async function begin() {
        const o = await api('GET', '/api/servers/provision/options');
        if (st.dead) return;
        st.hosts = (o.ok && Array.isArray(o.data.hosts)) ? o.data.hosts : [];
        toForm();
    }

    /** Check and connect: a fresh plan for what the form says, the host-key step, then the check. */
    async function start() {
        const f = st.form;
        const typed = f.host.trim();
        if (!f.picked && !typed) { st.error = 'Choose a host from your SSH config, or type user@host.'; st.focus = 'ssh-connect-host'; return draw(); }
        const bad = portProblem(f.port);
        if (bad) { st.error = bad; st.focus = 'ssh-connect-port'; return draw(); }
        st.busy = true; st.error = ''; draw();
        await dropPlan();
        const body = { kind: 'connect', port: Number(f.port.trim() || DEFAULT_PORT) };
        if (f.picked) body.alias = f.picked; else body.target = typed;
        body.label = name(); // the name the field shows as its placeholder when nothing is typed: the host, as the mock's row names it
        const r = await api('POST', '/api/servers/provision/plan', body);
        if (st.dead) return;
        if (!r.ok) { st.busy = false; st.error = await sayError(r, 'Could not start the connect.'); return draw(); }
        st.plan = r.data;
        await connect();
    }

    async function connect() {
        st.step = 'checking'; st.busy = true; draw();
        const r = await api('POST', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}/connect`);
        if (st.dead) return;
        if (!r.ok) return fail('ssh', { error: await sayError(r, '') });
        st.plan = r.data;
        if (st.plan.phase === 'needs_keys') { st.step = 'keys'; st.keysOk = false; st.busy = false; return draw(); }
        if (st.plan.phase === 'failed') return fail(st.plan.key_changed ? 'key_changed' : 'ssh', { error: st.plan.error || '' });
        await check(false);
    }

    async function check(acceptKeys) {
        st.step = 'checking'; st.busy = true; draw();
        const body = {};
        if (st.form.key.trim()) body.key = st.form.key.trim(); // only a pasted key (the fallback) is sent: otherwise the hub reads it itself
        if (acceptKeys) { body.accept_keys = true; body.key_fingerprints = (st.plan.host_keys || []).map(k => k.fingerprint); }
        const r = await api('POST', `/api/servers/connect-ssh/${encodeURIComponent(st.plan.plan)}/check`, body);
        if (st.dead) return;
        if (!r.ok) return fail('other', { error: await sayError(r, 'The check did not finish.') });
        st.plan = r.data;
        if (st.plan.phase === 'failed') return fail(st.plan.key_changed ? 'key_changed' : 'ssh', { error: st.plan.error || '' });
        if (st.plan.check_failure === 'key_unreadable') { st.keyWhy = st.plan.key_read_reason || ''; return toPaste(); }
        if (st.plan.check_failure) return fail(st.plan.check_failure, { version: st.plan.remote_version || '', existingLabel: st.plan.existing_label || '', existingHow: st.plan.existing_how || '' });
        st.step = 'checked'; st.busy = false; draw();
    }

    async function save() {
        st.busy = true; draw();
        const r = await api('POST', `/api/servers/connect-ssh/${encodeURIComponent(st.plan.plan)}/save`);
        if (st.dead) return;
        if (!r.ok) return fail('other', { error: await sayError(r, 'Could not save the computer.') });
        st.plan = r.data;
        if (st.plan.check_failure) return fail(st.plan.check_failure, { version: st.plan.remote_version || '', existingLabel: st.plan.existing_label || '', existingHow: st.plan.existing_how || '' });
        if (st.plan.phase !== 'done') return fail('other', { error: 'Could not save the computer.' });
        stop();
        onChanged();
        onClose();
    }

    async function forgetKey() {
        st.busy = true; draw();
        const r = await api('POST', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}/forget-key`);
        if (st.dead) return;
        if (!r.ok) return fail('other', { error: await sayError(r, 'Could not forget the key.') });
        st.plan = r.data;
        await connect(); // the computer's key now is shown to confirm
    }

    /** Try again: a check that failed keeps its plan (the host key is done); anything else starts over from the form's values. */
    function retry() {
        if (st.plan && st.plan.phase === 'connected') return check(false);
        return start();
    }

    function errorLine() {
        if (!st.error) return null;
        const e = el('div', 'servers-form-error', st.error);
        e.setAttribute('role', 'alert');
        return e;
    }

    function field(id, label, input) {
        const l = el('label', 'ssh-label', label); l.htmlFor = id;
        input.id = id;
        return [l, input];
    }

    function drawForm(root) {
        const f = st.form;
        root.append(el('h4', '', 'Connect to a running Coral over SSH'));
        root.append(twoLengths('p', 'ssh-intro', 'This hub reaches Coral on that computer through your SSH access. It installs, upgrades and restarts nothing.', 'Reaches Coral there through your SSH access. Changes nothing there.'));
        const err = errorLine(); if (err) root.append(err);
        const form = el('form', 'ssh-form ssh-connect-form');
        form.noValidate = true;
        form.addEventListener('submit', e => { e.preventDefault(); start(); });
        if (st.hosts.length) {
            const sel = el('select', 'field ssh-input ssh-connect-short');
            sel.append(new Option('Type a host instead', ''));
            for (const h of st.hosts) sel.append(new Option(h, h));
            sel.value = f.picked;
            sel.addEventListener('change', () => { f.picked = sel.value; st.focus = 'ssh-connect-picked'; draw(); });
            form.append(...field('ssh-connect-picked', 'A host from your SSH config', sel));
        }
        const inp = el('input', 'field ssh-input ssh-connect-short'); inp.type = 'text'; inp.value = f.host; inp.placeholder = 'user@build.example.com'; inp.disabled = !!f.picked;
        inp.autocomplete = 'off'; inp.spellcheck = false; inp.maxLength = 300;
        inp.addEventListener('input', () => { f.host = inp.value; });
        form.append(...field('ssh-connect-host', 'Or type user@host[:port]', inp));
        const portIn = el('input', 'field ssh-input ssh-connect-port'); portIn.type = 'text'; portIn.inputMode = 'numeric'; portIn.value = f.port; portIn.placeholder = DEFAULT_PORT;
        portIn.autocomplete = 'off'; portIn.spellcheck = false; portIn.maxLength = 5; portIn.setAttribute('aria-describedby', 'ssh-connect-port-help');
        portIn.addEventListener('input', () => { f.port = portIn.value; });
        const portHelp = el('p', 'ssh-help ssh-wide', 'The port Coral listens on there. 8420 unless it was started with another.'); portHelp.id = 'ssh-connect-port-help';
        form.append(...field('ssh-connect-port', 'Coral\'s port on that computer', portIn), portHelp);
        const readNote = el('p', 'ssh-help ssh-connect-readnote'); readNote.id = 'ssh-connect-read-note';
        const wideNote = el('span', 'ssh-wide'); wideNote.append('Coral will read that computer\'s API key over SSH, the way you reach it. The key gives this hub full control of that Coral. It is kept encrypted here and is never shown.');
        const narrowNote = el('span', 'ssh-narrow'); narrowNote.append('Reads its API key over SSH. Full control; kept encrypted here.');
        readNote.append(wideNote, narrowNote);
        form.append(readNote);
        const lab = el('input', 'field ssh-input ssh-connect-short'); lab.type = 'text'; lab.value = f.label; lab.maxLength = 64; lab.placeholder = name() || 'build-box';
        lab.addEventListener('input', () => { f.label = lab.value; });
        form.append(...field('ssh-connect-label', 'Display name (optional)', lab));
        form.append(el('p', 'ssh-help ssh-wide', 'This hub uses your own SSH access (your agent and your known hosts). A host key it has not seen is shown to you to confirm. No password is asked for here.'));
        const bar = el('div', 'ssh-connect-actions');
        const go = el('button', 'btn btn-primary', st.busy ? 'Checking...' : 'Check and connect'); go.type = 'submit'; go.disabled = st.busy;
        bar.append(go, button('Cancel', 'btn-link ssh-connect-cancel', leave));
        form.append(bar);
        root.append(form);
    }

    function drawKeys(root) {
        const p = st.plan;
        root.append(el('h4', '', 'Check the host key'));
        if ((p.forgotten_keys || []).length) { const was = el('p', 'ssh-help'); was.append('Before (forgotten): '); for (const k of p.forgotten_keys) was.append(el('code', 'ssh-key-fp', `${k.type} ${k.fingerprint} `)); was.append(' Now, below, is what the computer presents. If they differ you must be sure why.'); root.append(was); }
        const help = el('p', 'ssh-help'); help.append('This computer has not been connected to from here before. Compare these fingerprints with the ones the computer shows (', el('code', '', 'ssh-keygen -lf'), ' on its host key). If you cannot tell, stop here.');
        root.append(help);
        const ul = el('ul', 'ssh-keys');
        for (const k of p.host_keys || []) {
            const li = el('li', 'ssh-key');
            li.append(el('code', 'ssh-key-fp', `${String(k.type || '').replace(/^ssh-/, '').toUpperCase()} ${k.fingerprint}`));
            ul.append(li);
        }
        root.append(ul);
        const row = el('label', 'ssh-check');
        const cb = el('input', 'check'); cb.type = 'checkbox'; cb.id = 'ssh-connect-keys-ok'; cb.checked = st.keysOk;
        cb.addEventListener('change', () => { st.keysOk = cb.checked; st.focus = 'ssh-connect-keys-ok'; draw(); });
        row.append(cb, document.createTextNode('The fingerprint matches'));
        root.append(row);
        const bar = el('div', 'ssh-connect-actions');
        bar.append(button(st.busy ? 'Checking...' : 'Trust and continue', 'btn-primary', () => check(true), !st.keysOk || st.busy), button('Stop', 'btn-link', async () => { await dropPlan(); toForm(); }));
        root.append(bar);
    }

    /** The three checks (the mock's section 3): done, warned, waiting or not yet, each with its words. */
    function checkList(items) {
        const ul = el('ul', 'ssh-connect-checks');
        ul.setAttribute('role', 'status'); ul.setAttribute('aria-live', 'polite');
        const GLYPH = { ok: 'check_circle', warn: 'warning', wait: 'hourglass_top', todo: 'radio_button_unchecked' };
        for (const [state, content] of items) {
            const li = el('li', `ssh-connect-check ssh-connect-${state}`);
            const words = el('span', 'ssh-connect-words'); words.append(...content);
            li.append(icon(GLYPH[state], 'ssh-connect-glyph'), words);
            ul.append(li);
        }
        return ul;
    }

    function drawPaste(root) {
        root.append(el('h4', '', `Connect to ${name()}`));
        const msg = st.keyWhy
            ? `Coral couldn't read the API key on that computer: ${keyReadWhy(st.keyWhy, port())}. Paste it from Settings > Remote access there.`
            : 'Paste that computer\'s API key from Settings > Remote access there.';
        const note = el('p', 'ssh-connect-fail-text', msg); note.id = 'ssh-connect-paste-why';
        note.setAttribute('role', 'status');
        root.append(note);
        const form = el('form', 'ssh-form ssh-connect-form');
        form.noValidate = true;
        form.addEventListener('submit', e => { e.preventDefault(); pasted(); });
        const keyIn = el('input', 'field ssh-input'); keyIn.type = 'password'; keyIn.value = st.form.key; keyIn.placeholder = 'Paste the key';
        keyIn.autocomplete = 'off'; keyIn.spellcheck = false; keyIn.maxLength = 256; keyIn.setAttribute('aria-describedby', 'ssh-connect-key-help ssh-connect-paste-why');
        keyIn.addEventListener('input', () => { st.form.key = keyIn.value; });
        const keyHelp = el('p', 'ssh-help'); keyHelp.id = 'ssh-connect-key-help';
        const wide = el('span', 'ssh-wide'); wide.append('Or run ', el('code', '', 'coral api-key'), ' there. The key gives this hub full control of that Coral. It is sent only inside SSH and is kept encrypted here.');
        const narrow = el('span', 'ssh-narrow'); narrow.append('Or run ', el('code', '', 'coral api-key'), ' there. Full control; sent only inside SSH.');
        keyHelp.append(wide, narrow);
        const err = errorLine(); if (err) root.append(err);
        form.append(...field('ssh-connect-key', 'That computer\'s API key', keyIn), keyHelp);
        const bar = el('div', 'ssh-connect-actions');
        const go = el('button', 'btn btn-primary', st.busy ? 'Checking...' : 'Check with this key'); go.type = 'submit'; go.disabled = st.busy;
        bar.append(go, button('Try reading it again', '', () => { st.form.key = ''; check(false); }, st.busy), button('Back to the form', 'btn-link', async () => { await dropPlan(); toForm(); }));
        form.append(bar);
        root.append(form);
    }

    function pasted() {
        if (!st.form.key.trim()) { st.error = 'Paste that computer\'s API key.'; st.focus = 'ssh-connect-key'; return draw(); }
        return check(false);
    }

    function drawChecking(root) {
        root.append(el('h4', '', `Connect to ${name()}`));
        const sshDone = st.plan && (st.plan.phase === 'connected' || st.plan.phase === 'running' || st.plan.phase === 'trusting' || (st.plan.steps || []).some(s => s.name === 'connect' && s.state === 'ok'));
        root.append(checkList([
            sshDone ? ['ok', ['SSH reached ', el('strong', '', reached())]] : ['wait', [`Reaching ${who()} over SSH`]],
            sshDone ? ['wait', [`Asking Coral on port ${port()}`]] : ['todo', [`Coral on port ${port()}`]],
            ['todo', ['Version']],
        ]));
        const bar = el('div', 'ssh-connect-actions');
        bar.append(button('Checking...', '', () => {}, true));
        root.append(bar);
    }

    function drawChecked(root) {
        const p = st.plan;
        root.append(el('h4', '', `Connect to ${name()}`));
        const differs = !!p.version_differs;
        root.append(checkList([
            ['ok', ['SSH reached ', el('strong', '', reached())]],
            ['ok', [st.form.key.trim() ? `Coral answers on port ${port()} and accepts the key` : `Read the API key over SSH. Coral answers on port ${port()} and accepts it`]],
            differs ? ['warn', ['It runs ', el('strong', '', `Coral ${p.remote_version}`), `. This hub runs ${p.hub_version}.`]] : ['ok', [`It runs Coral ${p.remote_version}, the same as this hub.`]],
        ]));
        if (differs) {
            const b = el('div', 'notice notice-warn ssh-connect-banner');
            b.setAttribute('role', 'note');
            const words = el('span'); words.append(el('strong', '', 'Different versions.'), ' Most things work. A few screens may say a feature is missing there. Update Coral on that computer when you can. Connecting does not change it.');
            b.append(words);
            root.append(b);
        }
        const bar = el('div', 'ssh-connect-actions');
        bar.append(button(st.busy ? 'Connecting...' : 'Connect', 'btn-primary', save, st.busy), button('Cancel', 'btn-link', leave));
        root.append(bar);
    }

    function drawFailed(root) {
        const f = st.failure || {};
        const w = failureWords(f.kind, { who: who(), port: port(), version: f.version, existingLabel: f.existingLabel, existingHow: f.existingHow, error: f.error });
        root.append(el('h4', '', `Connect to ${name()}`));
        const card = el('div', `ssh-connect-fail ssh-connect-fail-${f.kind || 'other'}`);
        card.setAttribute('role', 'alert');
        const head = el('h5', 'ssh-connect-fail-title'); head.append(icon('error', 'ssh-connect-glyph'), w.title);
        card.append(head, el('p', 'ssh-connect-fail-text', w.text));
        if (w.help) card.append(el('p', 'ssh-help', w.help));
        const bar = el('div', 'ssh-connect-actions');
        const NEXT = {
            retry: () => button('Try again', 'btn-primary', retry, st.busy),
            'edit-host': () => button('Edit the host', 'btn-link', () => toForm(st.form.picked ? 'ssh-connect-picked' : 'ssh-connect-host')),
            setup: () => button('Set up over SSH instead', '', async () => { await dropPlan(); stop(); onPick('setup'); }),
            'edit-port': () => button('Change the port', 'btn-link', () => toForm('ssh-connect-port')),
            'new-key': () => button('Paste the key', 'btn-primary', () => { st.keyWhy = ''; toPaste(); }),
            open: () => button(`Open ${f.existingLabel}`, 'btn-primary', async () => { await dropPlan(); stop(); onOpen(f.existingLabel); }),
            forget: () => button('Forget the saved key', '', forgetKey, st.busy),
            stop: () => button('Stop', 'btn-link', async () => { await dropPlan(); toForm(); }),
        };
        for (const n of w.next) bar.append(NEXT[n]());
        if (!w.next.length) bar.append(button('Back to the form', 'btn-primary', () => toForm()));
        card.append(bar);
        root.append(card);
    }

    function draw() {
        if (st.dead) return;
        const keep = st.focus || (document.activeElement && host.contains(document.activeElement) ? document.activeElement.id : '');
        st.focus = '';
        const root = el('div', 'servers-form ssh-setup ssh-connect');
        if (st.step === 'loading') { root.append(el('h4', '', 'Connect to a running Coral over SSH'), el('p', 'ssh-help', 'Loading...')); }
        else if (st.step === 'form') drawForm(root);
        else if (st.step === 'keys') drawKeys(root);
        else if (st.step === 'paste') drawPaste(root);
        else if (st.step === 'checking') drawChecking(root);
        else if (st.step === 'checked') drawChecked(root);
        else drawFailed(root);
        host.replaceChildren(root);
        const target = keep && host.querySelector(`#${CSS.escape(keep)}`);
        if (target && target.focus && !target.disabled) target.focus();
        else if (st.step === 'form' && !keep) (host.querySelector('#ssh-connect-picked') || host.querySelector('#ssh-connect-host'))?.focus();
        else if (st.step !== 'form' && !(document.activeElement && host.contains(document.activeElement))) root.querySelector('.ssh-connect-actions .btn:not([disabled])')?.focus();
    }

    draw();
    begin();
    return { unmount() { const p = st.plan; stop(); st.plan = null; if (p && p.phase !== 'done') api('DELETE', `/api/servers/provision/${encodeURIComponent(p.plan)}`); } };
}
