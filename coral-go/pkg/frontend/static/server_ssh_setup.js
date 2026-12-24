/* Set a Coral server up on another computer over SSH, and upgrade, stop or remove one set up that way (#11370).
 *
 * The self-hosted hub does the work (internal/server/routes/hub_provision*.go); this page only walks the person through the three presses and shows each step:
 *   1. plan: the host and the steps, nothing connects;  2. connect: the host key, shown as fingerprints;  3. run: the one press that does it.
 * Everything it shows from the hub is set as text, never as markup. The hub keeps the scanned host keys itself: what is sent back is only "I accept these", never a key, and never terms: the acceptance the
 * far computer records is the person's own (made when they opened Coral), made by the hub from its own marker. Nothing here is a secret: the remote's API key is read and kept by the hub and never reaches this page. */

import { reasonOf } from './request_json.js';
import { loadStyles } from './lazy_styles.js';
import { isSignedOut } from './overload.js';
import { compareVersions } from './server_status.js';

await loadStyles('ssh_setup.css'); // the page's rules are not in the start's stylesheet: they arrive before it is drawn (#11403)

const POLL_MS = 1000;

const STEP_WORDS = { pending: 'Not started yet', running: 'Working', ok: 'Done', failed: 'Failed', skipped: 'Skipped' };

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

async function api(method, path, body) {
    const resp = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    let data = {};
    try { data = await resp.json(); } catch { /* an empty body */ }
    return { ok: resp.ok, status: resp.status, data };
}

const sayError = (r, fallback) => reasonOf(r.data, fallback);

/** The backend to show chosen (#12271, #26586): the person's choice, except tmux where the computer turned out not to have it, which goes back to pty; unchosen (''), tmux where the computer has it, pty otherwise. Exported for the test. */
/** The data folder as the person typed it, ready to send: relative to the home folder there, no leading ~/ or /, no trailing slash. "" is the default. Exported for the test. */
export const cleanDataDir = (v) => String(v || '').trim().replace(/^(~\/|\/)+/, '').replace(/\/+$/, '');
/** Why a folder is not one the hub accepts (the server checks again), in a plain sentence; '' when it is fine or empty (the default). Up to five names of letters, digits, dot, underscore and hyphen; not the folders of keys and settings. */
export const dataDirProblem = (v) => {
    if (v === '') return '';
    if (v.includes('..') || !/^\.?[A-Za-z0-9_](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-]){0,60}(\/\.?[A-Za-z0-9_](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-]){0,60}){0,4}$/.test(v)) return 'Use plain folder names such as .coral or my-coral/data: letters, digits, dot, underscore and hyphen, up to five names, with no .. in them.';
    const first = v.split('/')[0];
    if (['.ssh', '.gnupg', '.config'].includes(first)) return `${first} holds your keys or settings on that computer, so Coral will not keep its data there. Choose another folder.`;
    return '';
};
/** The port as typed: '' is the default (8420). Why it is not one the hub accepts (the server checks again), in a plain sentence, or ''. 1024 to 65535, digits only. Exported for the test. */
export const portProblem = (v) => {
    const t = String(v == null ? '' : v).trim();
    if (t === '') return '';
    if (!/^[1-9][0-9]{3,4}$/.test(t) || Number(t) < 1024 || Number(t) > 65535) return 'Use a number from 1024 to 65535 (the ports below 1024 need more rights than Coral has there).';
    return '';
};
export const portOk = (v) => portProblem(v) === '';
export const dataDirOk = (v) => dataDirProblem(v) === '';

/** What a Mac's setup says before the start (task #23910, Security's MUST 5 of #23896): Coral there runs as a login item of that user. "" for any other computer. */
export const MAC_NOTE = 'Coral on a Mac starts again at each login of that user, and when the Mac starts if you leave the box checked (that needs one administrator command, which Set up shows). Its agents can use that user\'s login keychain (saved sign-ins). Stop and Remove turn this off.';
export const BOOT_START_LABEL = 'Start Coral when this computer starts';
export const macNote = system => (/^Darwin /.test(String(system || '')) ? MAC_NOTE : '');
/** What a Windows PC's setup says before the start (task #24047, Security's MUST 7 of #23907): Coral there runs as a scheduled task of that user. "" for any other computer. */
export const WINDOWS_NOTE = 'Coral on Windows runs as a scheduled task named Coral Server, as that user, and starts at each logon of that user. Its agents can use that user\'s saved sign-ins. No administrator is needed. Stop and Remove turn this off.';
export const isWindows = system => /^Windows_NT /.test(String(system || ''));
export const windowsNote = system => (isWindows(system) ? WINDOWS_NOTE : '');
/** The system as the person reads it: the answer the hub read ("Windows_NT AMD64") is not a name. */
export const systemLabel = system => (isWindows(system) ? (/ ARM64$/.test(system) ? 'Windows (Arm)' : 'Windows (x64)') : String(system || ''));
export const backendChoice = (current, tmux) => (current === 'tmux' ? (tmux === false ? 'pty' : 'tmux') : current === 'pty' ? 'pty' : (tmux === true ? 'tmux' : 'pty'));

/** What each kind of plan is called and does, in the words the person confirms. */
const KINDS = {
    setup: { title: 'Set up a computer over SSH', go: 'Set up', intro: 'This hub will connect to that computer with your SSH access, check the release this hub runs (its signature), have that computer download and verify it under your home folder, and start it as a background process, listening on that computer only. Nothing is opened to the network.' },
    upgrade: { title: 'Upgrade Coral on that computer', go: 'Upgrade', intro: 'This hub will have that computer download and verify the release this hub runs, stop Coral there, start the new one and check it answers. The data, the key and the instance id are kept. A Coral that already runs this release is left alone.' },
    stop: { title: 'Stop Coral on that computer', go: 'Stop Coral', intro: 'This stops Coral on that computer. Its files stay, and the computer stays in this hub\'s list.' },
    remove: { title: 'Remove Coral from that computer', go: 'Remove', intro: 'This stops Coral on that computer, deletes what was installed there, and removes the computer from this hub.' },
    start: { title: 'Start Coral on that computer', go: 'Start Coral', intro: 'This starts the Coral installed on that computer, with the data, the backend and the port it was set up with, and checks it answers. Nothing is downloaded or installed, and nothing outside its install folder is changed.' },
    approvals: { title: 'Set up Approve through this hub', go: 'Set up approvals', intro: 'This hub will make a secret for that computer and have the Coral running there store it, so Approve, Request changes and Send to agent work from this hub for it. Nothing else on the computer is changed, and Coral is not restarted.' },
};

/** What the hub is doing to a computer, by the kind of plan it named in its answer (task #26559). */
const BUSY_WORDS = { setup: 'Setting up', upgrade: 'Upgrading Coral on', stop: 'Stopping Coral on', remove: 'Removing Coral from', start: 'Starting Coral on', approvals: 'Setting up approvals on' };

// The kinds, by their KINDS keys in this order (the names the hub's plan uses). They are taken from the keys so no quoted word here is read as an icon's name (the icon census counts any whole string that is one).
const [SETUP, UPGRADE, STOP, REMOVE, START] = Object.keys(KINDS); // approvals is the sixth key and needs no name here: it has no gate of its own; start is named for its one-press run (task #26560)

/**
 * Mount the flow into `host`. mode 'setup' starts from a host; mode 'manage' acts on `server` (a registered server set up over SSH) with `action` (upgrade, stop or remove).
 * onClose() is called when the person leaves it; onChanged() when the server list changed (a server was added or removed, or upgraded). Returns { unmount }.
 */
export function mountSshSetup(host, { mode = 'setup', server = null, action = null, deleteData = false, resume = '', pollMs = POLL_MS, onClose = () => {}, onChanged = () => {} } = {}) {
    const st = { step: 'loading', options: null, plan: null, other: null, full: null, elsewhere: false, error: '', busy: false, keysOk: false, typed: '', backend: '', dataDir: '', port: '', startAtBoot: true, allowDowngrade: false, source: 'far', uploads: {}, uploading: '', timer: null, dead: false, form: { host: '', picked: '', label: '' } };

    const kind = () => (st.plan ? st.plan.kind : mode === 'manage' ? action : 'setup');
    const words = () => KINDS[kind()] || KINDS.setup;
    const needsTerms = () => kind() === SETUP || kind() === UPGRADE;

    function stop() { st.dead = true; if (st.timer) clearTimeout(st.timer); st.timer = null; }

    function close() { stop(); onClose(); }

    async function cancelPlan() {
        const p = st.plan;
        stop();
        if (p && p.phase !== 'running' && p.phase !== 'done') { try { await api('DELETE', `/api/servers/provision/${encodeURIComponent(p.plan)}`); } catch { /* it expires */ } }
        onClose();
    }

    async function apply(r, fallback) {
        if (!r.ok) { st.error = await sayError(r, fallback); st.busy = false; return false; }
        st.plan = r.data; st.error = ''; st.busy = false;
        return true;
    }

    async function begin() {
        const o = await api('GET', '/api/servers/provision/options');
        if (st.dead) return;
        if (!o.ok) { st.error = await sayError(o, 'Could not read the setup options.'); st.step = 'failed'; return draw(); }
        st.options = o.data;
        if (resume) return watch(resume); // a stop, upgrade or uninstall that was left while it ran (#12372): the hub still has the plan, so this shows where it is and goes on watching it
        if (mode === 'manage') return planManage();
        st.step = 'target';
        draw();
    }

    /** Show the plan the hub has, where it is, and keep watching it while it runs. */
    async function watch(id, elsewhere = false) {
        st.other = null; st.elsewhere = elsewhere; st.step = 'loading'; st.busy = true; draw(); // elsewhere: another computer's action (task #26574), so its view names that computer
        const r = await api('GET', `/api/servers/provision/${encodeURIComponent(id)}`);
        if (st.dead) return;
        if (!await apply(r, 'That setup is no longer on the hub.')) { st.step = 'failed'; return draw(); }
        st.step = st.plan.phase === 'done' ? 'done' : st.plan.phase === 'failed' ? 'failed' : 'running';
        draw();
        if (st.step === 'running') poll();
    }

    /** Task #26574: the hub runs a few actions at once across every computer; when that many are under way it answers 429 setup_in_progress and names them. That is shown, each with Watch and Cancel,
     *  and Try again (or a Cancel) goes on with what was refused, from the step it was refused at. */
    function atLimit(r, retry) {
        if (r.status !== 429 || !r.data || r.data.code !== 'setup_in_progress' || !Array.isArray(r.data.plans)) return false;
        st.full = { plans: r.data.plans, retry, back: st.step }; st.step = 'full'; st.busy = false; st.error = '';
        draw();
        return true;
    }

    function tryAgain() {
        const f = st.full;
        if (!f) return;
        st.full = null; st.step = f.back;
        f.retry();
    }

    async function cancelFull(id) {
        st.busy = true; st.error = ''; draw();
        const r = await api('DELETE', `/api/servers/provision/${encodeURIComponent(id)}`);
        if (st.dead) return;
        if (!r.ok && r.status !== 404) { st.busy = false; st.error = await sayError(r, 'Could not cancel it. Try again.'); return draw(); } // 404: it ended meanwhile
        tryAgain();
    }

    /** Ask the hub for this action's plan. When it is already doing something on that computer (task #26559) the hub names it: that is shown, with Watch it and Cancel it, not an error. */
    async function planManage(autoStart = true) {
        const body = { server_id: server.id, action };
        if (action === REMOVE) body.delete_data = !!deleteData;
        const r = await api('POST', '/api/servers/provision/plan', body);
        if (st.dead) return;
        if (r.status === 409 && r.data && r.data.code === 'in_progress' && r.data.plan) { st.other = r.data; st.step = 'busy'; st.busy = false; st.error = ''; return draw(); }
        if (atLimit(r, () => planManage(autoStart))) return;
        if (!await apply(r, 'Could not plan that.')) { st.step = 'failed'; return draw(); }
        st.step = 'plan';
        if (action === START && autoStart === true) { draw(); return connect(true); } // Start Coral is one press (task #26560): it connects and starts at once, and stops on the way only for a host key to confirm
        draw();
    }

    /** Cancel what the hub is doing on that computer, then make this action's plan. */
    async function cancelOther() {
        const o = st.other;
        st.busy = true; st.error = ''; draw();
        const r = await api('DELETE', `/api/servers/provision/${encodeURIComponent(o.plan)}`);
        if (st.dead) return;
        if (!r.ok && r.status !== 404) { st.busy = false; st.error = await sayError(r, 'Could not cancel it. Try again.'); return draw(); } // 404: it ended meanwhile, so there is nothing to cancel
        st.other = null;
        planManage();
    }

    async function makePlan() {
        const f = st.form;
        const typed = f.host.trim();
        if (!f.picked && !typed) { st.error = 'Choose a host from your SSH config, or type user@host.'; return draw(); }
        st.busy = true; st.error = ''; draw();
        const body = f.picked ? { alias: f.picked } : { target: typed };
        if (f.label.trim()) body.label = f.label.trim();
        const r = await api('POST', '/api/servers/provision/plan', body);
        if (st.dead) return;
        if (atLimit(r, makePlan)) return;
        if (await apply(r, 'Could not plan that.')) st.step = 'plan';
        draw();
    }

    // Remove's choice of what happens to the data (#12263): the plan the person confirms says it (delete_data), so changing the choice makes a new plan before anything connects, and the old one is dropped.
    async function replanRemove(deleteData) {
        const old = st.plan && st.plan.plan;
        st.busy = true; st.error = ''; draw();
        if (old) { try { await api('DELETE', `/api/servers/provision/${encodeURIComponent(old)}`); } catch { /* it expires */ } }
        const r = await api('POST', '/api/servers/provision/plan', { server_id: server.id, action: REMOVE, delete_data: !!deleteData });
        if (st.dead) return;
        if (!await apply(r, 'Could not plan that.')) st.step = 'failed';
        draw();
    }

    async function connect(onePress = false) {
        st.busy = true; st.error = ''; draw();
        const r = await api('POST', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}/connect`);
        if (st.dead) return;
        if (atLimit(r, connect)) return;
        if (!await apply(r, 'Could not connect.')) return draw();
        st.step = st.plan.phase === 'failed' ? 'failed' : 'ready';
        if (onePress === true && kind() === START && st.step === 'ready' && !(st.plan.host_keys || []).length && !goClosed()) return run(); // nothing to confirm: the press that opened Start Coral was the start (strictly true: the Connect button passes its click event here)
        draw();
    }

    async function forgetKey() {
        st.busy = true; st.error = ''; draw();
        const r = await api('POST', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}/forget-key`);
        if (st.dead) return;
        if (!await apply(r, 'Could not forget the key.')) { st.step = 'failed'; return draw(); }
        st.step = 'plan'; // back at the start: Connect shows the key the computer has now, and nothing is trusted until it is confirmed
        draw();
    }

    /** Whether the main button (Set up, Upgrade, Remove) must stay closed. EVERY gate is read here, from the state, every time: the host keys not confirmed, a run going, the computer's name not typed, an upgrade that is not wanted,
     *  a data folder or port that is not valid. A field handler or a redraw asks this and never remembers part of the answer, so no one gate can open the button another still holds (#13081, UI Reviewer's MUST). */
    function goClosed() {
        const p = st.plan;
        if (!p) return true;
        if (st.busy) return true;
        if ((p.host_keys || []).length > 0 && !st.keysOk) return true;
        if (kind() === REMOVE && st.typed.trim() !== p.server_id) return true;
        if (kind() === UPGRADE && (same() || (downgrade() && !st.allowDowngrade))) return true;
        if (kind() === SETUP && (!dataDirOk(cleanDataDir(st.dataDir)) || !portOk(st.port))) return true;
        if (needsTerms() && st.source === 'upload' && sourceProblem()) return true; // an upload with no package, or half of the signed sums, never starts
        if (st.uploading) return true;
        return false;
    }
    function refreshGo() { const g = host.querySelector('[data-ssh-go]'); if (g) g.disabled = goClosed(); }

    async function run() {
        if (goClosed()) { // a click that reaches here with a gate closed sends nothing; the page says which
            if (st.plan && (st.plan.host_keys || []).length > 0 && !st.keysOk) st.error = 'Confirm the host fingerprints first.';
            else if (kind() === SETUP && !dataDirOk(cleanDataDir(st.dataDir))) st.error = dataDirProblem(cleanDataDir(st.dataDir));
            else if (kind() === SETUP && !portOk(st.port)) st.error = portProblem(st.port);
            draw();
            return;
        }
        if (kind() === SETUP && !dataDirOk(cleanDataDir(st.dataDir))) { st.error = dataDirProblem(cleanDataDir(st.dataDir)); draw(); return; }
        if (kind() === SETUP && !portOk(st.port)) { st.error = portProblem(st.port); draw(); return; } // never sent without the folder, which would start it in the default one
        st.busy = true; st.error = ''; draw();
        const body = {};
        if (st.plan.host_keys && st.plan.host_keys.length) { body.accept_keys = true; body.key_fingerprints = st.plan.host_keys.map(k => k.fingerprint); } // the fingerprints the person saw and confirmed: the hub trusts the keys only when these are exactly the ones it holds (#13088)
        if (kind() === REMOVE) body.confirm = st.typed.trim();
        if (kind() === SETUP) { body.backend = backendChoice(st.backend, st.plan.tmux); const d = cleanDataDir(st.dataDir); if (d) body.data_dir = d; const pt = String(st.port || '').trim(); if (pt && portOk(pt) && Number(pt) !== 8420) body.port = Number(pt); if (st.startAtBoot === false) body.start_at_boot = false; }
        if (kind() === UPGRADE && downgrade()) body.allow_downgrade = !!st.allowDowngrade;
        if (needsTerms() && (st.source === 'hub' || st.source === 'upload')) body.package_source = st.source; // left out, the computer downloads it, as before
        const r = await api('POST', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}/run`, body);
        if (st.dead) return;
        if (!r.ok && r.status === 400 && /not the ones this computer has now/.test(await sayError(r, ''))) { // the keys changed since they were shown (#13088): show the ones it has now, unticked, so the person confirms THOSE
            const fresh = await api('GET', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}`);
            if (st.dead) return;
            st.error = await sayError(r, '');
            st.busy = false;
            st.keysOk = false;
            if (fresh.ok && fresh.data && (fresh.data.host_keys || []).length) st.plan = fresh.data;
            return draw();
        }
        if (atLimit(r, run)) return;
        if (!await apply(r, 'Could not start.')) return draw();
        st.step = 'running';
        draw();
        poll();
    }

    function poll() {
        if (st.dead) return;
        st.timer = setTimeout(async () => {
            if (isSignedOut()) return; /* a signed-out page makes no /api request (#12444) */
            const r = await api('GET', `/api/servers/provision/${encodeURIComponent(st.plan.plan)}`);
            if (st.dead) return;
            if (r.ok) {
                st.plan = r.data;
                if (r.data.phase === 'done' || r.data.phase === 'failed') {
                    st.step = r.data.phase === 'done' ? 'done' : 'failed';
                    onChanged();
                    return draw();
                }
            } else if (r.status === 404) { st.error = 'This setup is no longer on the hub.'; st.step = 'failed'; return draw(); }
            draw();
            poll();
        }, pollMs);
    }

    // ── drawing ────────────────────────────────────────────────────────────

    function stepList(steps) {
        const group = el('div', 'ssh-plan-progress');
        group.append(el('p', 'ssh-help', 'Coral runs these steps for you'));
        const ol = el('ol', 'ssh-steps');
        ol.setAttribute('role', 'list'); // keep list semantics when list-style is none (Safari)
        const notes = new Set();
        let index = 0;
        for (const s of steps || []) {
            const li = el('li', `ssh-step ssh-step-${s.state}`);
            const g = el('span', 'ssh-step-glyph', String(++index));
            if (s.state === 'running') li.setAttribute('aria-current', 'step');
            g.setAttribute('aria-hidden', 'true');
            const body = el('span', 'ssh-step-body');
            body.append(el('span', 'ssh-step-title', s.title), el('span', 'ssh-step-state', ` ${STEP_WORDS[s.state] || ''}`));
            if (s.detail && !notes.has(s.detail)) {
                notes.add(s.detail);
                const more = el('details', 'ssh-more ssh-details');
                more.open = s.state === 'failed';
                more.append(el('summary', '', 'Details'), el('span', 'ssh-step-detail', s.detail));
                body.append(more);
            }
            if (Array.isArray(s.help) && s.help.length) { // what to run on that computer by hand, from the hub's own constants: text, one line to a line, in one block that can be selected (#12947)
                const pre = el('pre', 'ssh-step-help');
                pre.tabIndex = 0;
                pre.setAttribute('aria-label', `Commands to run on that computer for the ${s.title || 'failed'} step`);
                pre.textContent = s.help.map(String).join('\n');
                body.append(pre);
            }
            li.append(g, body);
            ol.append(li);
        }
        group.append(ol);
        return group;
    }

    function button(label, cls, onClick, disabled = false) {
        const b = el('button', `btn ${cls || ''}`.trim(), label);
        b.type = 'button';
        b.disabled = disabled;
        b.addEventListener('click', onClick);
        return b;
    }

    function errorLine() {
        if (!st.error) return null;
        const e = el('div', 'servers-form-error', st.error);
        e.setAttribute('role', 'alert');
        return e;
    }

    function drawTarget(root) {
        const f = st.form;
        const form = el('form', 'ssh-form');
        form.addEventListener('submit', e => { e.preventDefault(); makePlan(); });
        const hosts = (st.options && st.options.hosts) || [];
        if (hosts.length) {
            const l = el('label', 'ssh-label', 'A host from your SSH config'); l.htmlFor = 'ssh-picked';
            const sel = el('select', 'field ssh-input'); sel.id = 'ssh-picked';
            sel.append(new Option('Type a host instead', ''));
            for (const h of hosts) sel.append(new Option(h, h));
            sel.value = f.picked;
            sel.addEventListener('change', () => { f.picked = sel.value; draw(); });
            form.append(l, sel);
        }
        const l2 = el('label', 'ssh-label', 'Or type user@host[:port]'); l2.htmlFor = 'ssh-host';
        const inp = el('input', 'field ssh-input'); inp.id = 'ssh-host'; inp.type = 'text'; inp.value = f.host; inp.placeholder = 'user@build.example.com'; inp.disabled = !!f.picked;
        inp.autocomplete = 'off'; inp.spellcheck = false; inp.maxLength = 300;
        inp.addEventListener('input', () => { f.host = inp.value; });
        const l3 = el('label', 'ssh-label', 'Display name (optional)'); l3.htmlFor = 'ssh-label';
        const lab = el('input', 'field ssh-input'); lab.id = 'ssh-label'; lab.type = 'text'; lab.value = f.label; lab.maxLength = 64;
        lab.addEventListener('input', () => { f.label = lab.value; });
        const help = el('p', 'ssh-help', 'This hub uses your own SSH access (your agent and your known hosts). A host key it has not seen is shown to you to confirm. No password is asked for here.');
        const bar = el('div', 'servers-form-actions');
        const go = el('button', 'btn btn-primary', st.busy ? 'Checking...' : 'Review the plan'); go.type = 'submit'; go.disabled = st.busy;
        bar.append(button('Cancel', '', close), go);
        form.append(l2, inp, l3, lab, help, bar);
        root.append(form);
        (f.picked ? form.querySelector('#ssh-picked') : inp).focus?.();
    }

    // The versions of an upgrade (#12233): this computer's, as it answered when the plan was made, and this hub's; null when the computer did not answer. downgrade() is whether installing this hub's release
    // would put an older Coral over a newer one; same() whether the computer already runs it.
    const versions = () => (kind() === UPGRADE && st.plan ? { remote: st.plan.remote_version || '', hub: st.plan.hub_version || '' } : null);
    const downgrade = () => { const v = versions(); return !!(v && (st.plan.downgrade === true || compareVersions(v.remote, v.hub) === 1)); };
    const same = () => { const v = versions(); return !!(v && v.remote && compareVersions(v.remote, v.hub) === 0); };

    /** What an upload still lacks (#15691): the package, and the signed sums with their bundle together or not at all. '' when it is complete. */
    function sourceProblem() {
        if (!st.uploads.package) return 'Choose the release package you downloaded.';
        if (!!st.uploads.sums !== !!st.uploads.bundle) return 'Add both SHA256SUMS.txt and its .sigstore.json file, or neither.';
        return '';
    }
    async function sendFile(kindName, file) {
        if (!file) return;
        st.uploading = kindName; st.error = ''; draw();
        let r;
        try {
            const resp = await fetch(`/api/servers/provision/${encodeURIComponent(st.plan.plan)}/upload?kind=${kindName}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
            let data = {}; try { data = await resp.json(); } catch { /* an empty body */ }
            r = { ok: resp.ok, data };
        } catch { r = { ok: false, data: {} }; }
        if (st.dead) return;
        st.uploading = '';
        if (r.ok) { st.uploads[kindName] = { name: file.name, bytes: r.data.bytes, sha256: r.data.sha256 }; } else { delete st.uploads[kindName]; st.error = await sayError(r, 'Could not upload that file.'); }
        draw();
    }

    /** Where the release package comes from (#15691, set up and upgrade): built here, when the person opens the dialog (no start bytes). Three choices; the hub verifies a package it sends or was given exactly as it verifies one the computer downloads, and refuses one that does not match the signed release. */
    function drawSource(root) {
        const box = el('fieldset', 'ssh-source');
        const win = isWindows(st.plan && st.plan.system);
        box.append(el('legend', 'ssh-subhead', win ? 'Get Coral from' : 'Where the package comes from'));
        const choices = [
            { source: 'far', title: 'This computer downloads it', text: 'It fetches the release from GitHub itself.' },
            { source: 'hub', title: 'The hub downloads it and sends it', text: 'For a computer that cannot reach GitHub.' },
            { source: 'upload', title: 'Upload a package', text: 'A release file you already have. The hub checks it first.' },
        ];
        if (isWindows(st.plan && st.plan.system) && st.source === 'far') st.source = 'hub'; // the ZIP is read on this hub before anything is sent (#24046): the PC never downloads it
        for (const { source: value, title, text } of choices.filter(c => !(isWindows(st.plan && st.plan.system) && c.source === 'far'))) {
            const label = el('label', 'ssh-backend-opt');
            const r = el('input', 'check'); r.type = 'radio'; r.name = 'ssh-source'; r.value = value; r.id = `ssh-source-${value}`; r.checked = st.source === value;
            r.addEventListener('change', () => { if (r.checked) { st.source = value; st.error = ''; draw(); } });
            const body = el('span', 'ssh-backend-text');
            if (win) { // short title; the sentence is behind More info (Operator, task #24047)
                const shortTitle = value === 'hub' ? 'The hub downloads it and sends it' : 'Install a file I already downloaded';
                const info = el('details', 'ssh-more ssh-source-info'); info.append(el('summary', '', 'More info'), el('span', 'ssh-help', text));
                body.append(el('strong', '', shortTitle), info);
            } else body.append(el('strong', '', title), el('span', '', text));
            label.append(r, body);
            box.append(label);
        }
        if (st.source === 'upload') {
            const fields = [['package', win ? 'Release package (the .zip for that computer)' : 'Release package (the .tar.gz for that computer)', 'ssh-upload-package'], ['sums', 'SHA256SUMS.txt (only if this hub cannot reach GitHub)', 'ssh-upload-sums'], ['bundle', 'SHA256SUMS.txt.sigstore.json (with the file above)', 'ssh-upload-bundle']];
            for (const [k, label, id] of fields) {
                const l = el('label', 'ssh-label', label); l.htmlFor = id;
                const inp = el('input', 'field ssh-input'); inp.type = 'file'; inp.id = id; inp.disabled = !!st.uploading;
                inp.addEventListener('change', () => sendFile(k, inp.files && inp.files[0]));
                box.append(l, inp);
                const u = st.uploads[k];
                if (u) box.append(el('p', 'ssh-help ssh-upload-got', `${u.name}: ${u.bytes} bytes, SHA-256 ${u.sha256}`));
            }
            if (st.uploading) box.append(el('p', 'ssh-help', 'Uploading...'));
            else if (sourceProblem()) box.append(el('p', 'ssh-help ssh-upload-need', sourceProblem()));
        }
        root.append(box);
    }

    /** How agents run on that computer (#12233): the two choices side by side with what each costs, as Settings > Terminal backend says it. pty is the default. */
    function drawBackend(root) {
        const p = st.plan, noTmux = p.tmux === false;
        const box = el('fieldset', 'ssh-backend');
        box.append(el('legend', 'ssh-subhead', 'How agents run on that computer'));
        const opt = (value, title, text, note, off) => { // off: the choice is closed (with the note saying why); a note alone only says something
            const label = el('label', 'ssh-backend-opt' + (off ? ' ssh-backend-off' : ''));
            const r = el('input', 'check'); r.type = 'radio'; r.name = 'ssh-backend'; r.value = value; r.id = `ssh-backend-${value}`;
            r.checked = backendChoice(st.backend, p.tmux) === value; r.disabled = !!off;
            r.addEventListener('change', () => { if (r.checked) st.backend = value; });
            const body = el('span', 'ssh-backend-text'); body.append(el('strong', '', title), el('span', '', text));
            if (note) body.append(el('em', '', note));
            label.append(r, body);
            return label;
        };
        const grid = el('div', 'ssh-backend-grid');
        grid.append(
            opt('pty', 'Put agents to sleep when Coral restarts (pty)', "Coral's own terminal. Safer: no shared socket."),
            opt('tmux', 'Keep agents running when Coral restarts (tmux)', 'Recommended. Other programs of that user can reach the terminals.',
                noTmux ? (isWindows(p.system) ? 'Windows has no tmux.' : 'tmux is not installed there.') : (p.tmux === undefined ? 'Checked when you press Set up.' : ''), noTmux));
        box.append(grid);
        root.append(box);
    }

    /** Where Coral keeps its data on that computer (set up only): a folder under its home folder. The default is a new one of its own; a Coral that was already there (set up by hand) keeps its data in .coral, which this can point at. */
    function drawDataDir(root) {
        const box = el('fieldset', 'ssh-datadir');
        box.append(el('legend', 'ssh-subhead', 'Data folder on that computer'));
        const lab = el('label', 'form-label', 'Folder in its home folder'); lab.htmlFor = 'ssh-datadir-input';
        const row = el('div', 'ssh-datadir-row');
        const input = el('input', 'field'); input.type = 'text'; input.id = 'ssh-datadir-input'; input.value = st.dataDir;
        input.placeholder = '.coral-server/data'; input.autocomplete = 'off'; input.spellcheck = false; input.disabled = st.busy;
        input.setAttribute('aria-describedby', 'ssh-datadir-note');
        const note = el('p', 'ssh-help', ''); note.id = 'ssh-datadir-note'; note.setAttribute('role', 'status');
        const show = () => {
            const d = cleanDataDir(st.dataDir), ok = dataDirOk(d);
            input.setAttribute('aria-invalid', ok ? 'false' : 'true');
            note.classList.toggle('ssh-datadir-bad', !ok);
            refreshGo(); // Set up is closed while the folder is not one Coral will use (and for any other reason that still holds): it never falls back to the default without the person knowing
            note.textContent = !ok ? dataDirProblem(d) + ' Set up waits until this is fixed.'
                : (d === '' || d === '.coral-server/data' ? 'Default: ~/.coral-server/data. Leave empty for that.'
                    : `Coral will use ~/${d}. No other Coral may run on it.`);
        };
        input.addEventListener('input', () => { st.dataDir = input.value; show(); });
        const mine = button('Use .coral (a Coral set up by hand)', '', () => { st.dataDir = '.coral'; input.value = '.coral'; show(); }, st.busy);
        row.append(input, mine);
        box.append(lab, row, note);
        root.append(box);
        show();
    }

    /** Task #26890: start Coral there when that computer starts. Checked by default; unchecked sends start_at_boot=false and Coral then starts at login only. */
    function drawBootStart(root) {
        const row = el('div', 'ssh-boot-start');
        const lab = el('label', 'ssh-check');
        const cb = el('input', ''); cb.type = 'checkbox'; cb.id = 'ssh-boot-start'; cb.checked = st.startAtBoot !== false; cb.disabled = st.busy;
        cb.addEventListener('change', () => { st.startAtBoot = cb.checked; });
        lab.append(cb, el('span', '', ' ' + BOOT_START_LABEL));
        row.append(lab);
        root.append(row);
    }
    /** The port Coral listens on over there, loopback only (#13081): default 8420. The hub reaches it through SSH, so any free port from 1024 to 65535 will do; the far side refuses a port that is taken. */
    function drawPort(root) {
        const box = el('fieldset', 'ssh-datadir ssh-port');
        box.append(el('legend', 'ssh-subhead', 'Port on that computer'));
        const lab = el('label', 'form-label', 'Port (1024 to 65535)'); lab.htmlFor = 'ssh-port-input';
        const row = el('div', 'ssh-datadir-row');
        const input = el('input', 'field'); input.type = 'text'; input.id = 'ssh-port-input'; input.value = st.port; input.inputMode = 'numeric';
        input.placeholder = '8420'; input.autocomplete = 'off'; input.spellcheck = false; input.disabled = st.busy; input.setAttribute('aria-describedby', 'ssh-port-note');
        const note = el('p', 'ssh-help', ''); note.id = 'ssh-port-note'; note.setAttribute('role', 'status');
        const show = () => {
            const bad = portProblem(st.port), ok = bad === '';
            input.setAttribute('aria-invalid', ok ? 'false' : 'true');
            note.classList.toggle('ssh-datadir-bad', !ok);
            refreshGo();
            const t = String(st.port || '').trim();
            note.textContent = !ok ? bad + ' Set up waits until this is fixed.'
                : (t === '' || t === '8420' ? 'Default: 8420. Change it only if that port is taken.'
                    : `Coral will listen on port ${t}. Set up checks it is free.`);
        };
        input.addEventListener('input', () => { st.port = input.value; show(); });
        row.append(input);
        box.append(lab, row, note);
        root.append(box);
        show();
    }

    function drawPlan(root) {
        const p = st.plan;
        const dl = el('dl', 'facts servers-facts');
        const fact = (k, v) => { const d = el('div', 'servers-fact'); d.append(el('dt', '', k), el('dd', '', v)); dl.append(d); };
        fact('Computer', p.target);
        fact('Name in this hub', `${p.label} (${p.server_id})`);
        if (versions()) { fact('This computer runs', p.remote_version ? `Coral ${p.remote_version}` : 'Not known (it did not answer)'); fact('This hub runs', `Coral ${p.hub_version}`); }
        if (kind() === REMOVE) fact('Data', p.delete_data ? 'Deleted too: the key, the history and the install folder.' : 'Kept: the data, the key and the instance id stay on that computer.');
        root.append(el('p', 'ssh-intro', words().intro), dl, el('h5', 'ssh-subhead', 'What will happen'), stepList(p.steps));
        if (kind() === REMOVE) {
            const row = el('label', 'ssh-check');
            const cb = el('input', 'check'); cb.type = 'checkbox'; cb.id = 'ssh-delete-data'; cb.checked = !!p.delete_data; cb.disabled = st.busy;
            cb.addEventListener('change', () => replanRemove(cb.checked));
            row.append(cb, el('span', '', ' Also delete its data on that computer.'));
            root.append(row);
            if (p.delete_data) root.append(el('p', 'ssh-note ssh-delete-warning', 'This deletes the whole Coral folder on that computer (~/.coral-server): its key, its history and its instance id. It cannot be undone. Only a Coral folder that is not a link is deleted; anything else is left alone and the removal stops.'));
        }
        root.append(el('p', 'ssh-help', 'Nothing has connected yet. The next press connects, and checks the host key.'));
        if ((p.forgotten_keys || []).length) { const old = el('p', 'ssh-help'); old.append('The key Coral had saved for this computer, now forgotten: '); for (const k of p.forgotten_keys) old.append(el('code', 'ssh-key-fp', `${k.type} ${k.fingerprint} `)); old.append('The next step shows the key the computer has now, to set beside it.'); root.append(old); }
        const bar = el('div', 'servers-form-actions');
        bar.append(button('Cancel', '', cancelPlan), button(st.busy ? 'Connecting...' : 'Connect', 'btn-primary', () => connect(), st.busy));
        root.append(bar);
    }

    function drawReady(root) {
        const p = st.plan;
        root.append(el('p', 'ssh-intro', `Connected to ${p.target}. ${p.system ? systemLabel(p.system) + '.' : ''}`.trim()));
        if (macNote(p.system)) root.append(el('p', 'ssh-note ssh-mac-note', macNote(p.system)));
        const keys = p.host_keys || [];
        if (keys.length) {
            root.append(el('h5', 'ssh-subhead', 'Check the host key'));
            if ((p.forgotten_keys || []).length) { const was = el('p', 'ssh-help'); was.append('Before (forgotten): '); for (const k of p.forgotten_keys) was.append(el('code', 'ssh-key-fp', `${k.type} ${k.fingerprint} `)); was.append(' Now, below, is what the computer presents. If they differ you must be sure why.'); root.append(was); }
            root.append(el('p', 'ssh-help', 'First time here. Compare with the fingerprints on that computer (ssh-keygen -lf). Not sure? Stop.'));
            const ul = el('ul', 'ssh-keys');
            for (const k of keys) {
                const li = el('li', 'ssh-key');
                li.append(el('span', 'ssh-key-host', k.host), el('span', 'ssh-key-type', ` ${k.type}`), el('code', 'ssh-key-fp', k.fingerprint));
                ul.append(li);
            }
            root.append(ul);
            const row = el('label', 'ssh-check');
            const cb = el('input', 'check'); cb.type = 'checkbox'; cb.id = 'ssh-keys-ok'; cb.checked = st.keysOk;
            cb.addEventListener('change', () => { st.keysOk = cb.checked; draw(); });
            row.append(cb, el('span', '', ' These fingerprints are the computer I mean to set up.'));
            root.append(row);
        }
        if (kind() === SETUP) { // task #26586: the page takes the defaults and says so in one sentence; every choice is behind Options (a problem with one opens it)
            const win = isWindows(p.system), tmuxOn = !win && backendChoice(st.backend, p.tmux) === 'tmux';
            root.append(el('p', 'ssh-intro ssh-defaults', win ? 'Coral will be set up there with the usual settings.' : `Coral will be set up there${tmuxOn ? ', with tmux so agents keep running when Coral restarts (see Options for the trade-off)' : ' with the usual settings'}.`));
            if (!win && p.tmux === false) root.append(el('p', 'ssh-help ssh-no-tmux', "No tmux on that computer, so Coral uses its own terminal."));
            drawBootStart(root);
            const opts = el('details', 'ssh-more ssh-options');
            opts.open = !!st.optionsOpen || !!st.error;
            opts.addEventListener('toggle', () => { st.optionsOpen = opts.open; });
            opts.append(el('summary', '', 'Options'));
            if (win) { // Windows has no tmux: no choice is shown, the answer is pty. Where Coral comes from first, then Advanced (the port) and More about how it runs.
                st.backend = 'pty';
                drawSource(opts);
                const adv = el('details', 'ssh-more ssh-advanced');
                adv.append(el('summary', '', 'Advanced'));
                drawPort(adv);
                opts.append(adv);
                const more = el('details', 'ssh-more ssh-windows-more');
                more.append(el('summary', '', 'More about how it runs'), el('p', 'ssh-help', windowsNote(p.system)), el('p', 'ssh-help ssh-windows-notmux', 'Windows has no tmux, so agents run as background processes of Coral and end when Coral restarts.'), el('p', 'ssh-help ssh-windows-data', 'Its data is kept in the Coral-server folder under that user\'s AppData\\Local; only that user can open it.'));
                opts.append(more);
            } else { drawBackend(opts); drawDataDir(opts); drawPort(opts); drawSource(opts); }
            root.append(opts);
        }
        if (kind() === UPGRADE) {
            const v = versions();
            const dl = el('dl', 'facts servers-facts');
            for (const [k, val] of [['This computer runs', v.remote ? `Coral ${v.remote}` : 'Not known (it did not answer)'], ['This hub runs', `Coral ${v.hub}`]]) { const d = el('div', 'servers-fact'); d.append(el('dt', '', k), el('dd', '', val)); dl.append(d); }
            root.append(dl);
            if (same()) root.append(el('p', 'ssh-note ssh-uptodate', `Up to date: that computer already runs Coral ${v.hub}. There is nothing to do.`));
            else if (downgrade()) {
                const n = el('div', 'servers-form-error ssh-downgrade', `That computer runs a newer Coral than this hub (${v.remote}, this hub runs ${v.hub}). Nothing is changed unless you allow a downgrade.`); n.setAttribute('role', 'note');
                root.append(n);
                const row = el('label', 'ssh-check');
                const cb = el('input', 'check'); cb.type = 'checkbox'; cb.id = 'ssh-allow-downgrade'; cb.checked = st.allowDowngrade;
                cb.addEventListener('change', () => { st.allowDowngrade = cb.checked; draw(); });
                row.append(cb, el('span', '', ` Allow a downgrade to ${v.hub} (the data stays; a newer Coral's data may not open in an older one).`));
                root.append(row);
            }
            if (!same()) drawSource(root);
            if (p.agents_survive === false && !same()) root.append(el('p', 'ssh-note ssh-agents-end', 'Its agents end when Coral restarts for this upgrade: Coral there runs with the pty backend, not tmux. Coral puts them to sleep first when it stops cleanly.'));
            root.append(el('p', 'ssh-help', 'If it fails after Coral was stopped, Coral on that computer stays stopped.'));
        }
        if (kind() === REMOVE || kind() === STOP) {
            root.append(el('p', 'ssh-note', kind() === REMOVE
                ? 'If it fails after Coral was stopped, Coral on that computer stays stopped, and the computer stays in this hub\'s list.'
                : 'Agents running in that Coral end when it stops.'));
        }
        // No acceptance is asked for here: the person accepted the Terms of Service when they opened Coral, and the hub records THAT on the computer (the hub makes it from its own acceptance, never from this page).
        if (needsTerms() && st.options.records_acceptance) {
            root.append(el('p', 'ssh-consent', `That computer records who accepted (${st.options.acceptance_label}), when, and which version.`));
        }
        if (kind() === REMOVE) {
            const l = el('label', 'ssh-label', `Type the computer name (${p.server_id}) to confirm`); l.htmlFor = 'ssh-typed';
            const t = el('input', 'field ssh-input'); t.id = 'ssh-typed'; t.type = 'text'; t.value = st.typed; t.autocomplete = 'off'; t.spellcheck = false;
            t.addEventListener('input', () => { st.typed = t.value; refreshGo(); });
            root.append(l, t);
        }
        const bar = el('div', 'servers-form-actions');
        const upLabel = kind() === UPGRADE && versions() && versions().hub ? `${downgrade() ? 'Downgrade' : 'Upgrade'} to v${versions().hub}` : words().go;
        const go = button(st.busy ? 'Working...' : upLabel, kind() === REMOVE ? 'btn-danger' : 'btn-primary', run, goClosed());
        go.dataset.sshGo = '1';
        bar.append(button('Cancel', '', cancelPlan), go);
        root.append(bar);
    }

    function drawRunning(root, done) {
        const p = st.plan;
        if (st.elsewhere && p.label) root.append(el('p', 'ssh-on', `On ${p.label}.`));
        const live = el('div', 'ssh-progress');
        live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
        live.append(stepList(p.steps));
        root.append(live);
        if (done) {
            root.append(el('p', 'ssh-done', kind() === 'setup' ? 'Done. The computer is in your list.' : 'Done.'));
            const bar = el('div', 'servers-form-actions');
            bar.append(button('Close', 'btn-primary', close));
            root.append(bar);
        }
    }

    /** A Details expander holding one help sentence: shown on a click, never removed (Operator 2026-12-14: the least text that works, every detail still reachable). */
    function details(text) {
        const d = el('details', 'ssh-more ssh-details');
        d.append(el('summary', '', 'Details'), el('p', 'ssh-help', text));
        return d;
    }

    function drawBusy(root) {
        const o = st.other, doing = BUSY_WORDS[o.kind] || 'Working on';
        const line = el('p', 'ssh-busy', `${doing} this computer${sinceText(o.started)}.`);
        line.setAttribute('role', 'status');
        root.append(line, details('One thing runs on a computer at a time. Watch it to see each step as it goes, or cancel it to do this instead.'));
        const bar = el('div', 'servers-form-actions');
        bar.append(button('Watch it', 'btn-primary', () => watch(o.plan), st.busy), button('Cancel it', '', cancelOther, st.busy), button('Close', '', close));
        root.append(bar);
    }

    /** The time of day an action started, as " since 10:41", or "" when the hub's time cannot be read. */
    function sinceText(started) {
        const t = new Date(started);
        return Number.isNaN(t.getTime()) ? '' : ` since ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }

    /** At the limit (task #26574): one line, each action under way with Watch and Cancel, the help behind Details, Try again and Close. */
    function drawFull(root) {
        const plans = st.full.plans;
        const line = el('p', 'ssh-busy', `Coral is already doing ${plans.length} things on other computers.`);
        line.setAttribute('role', 'status');
        const list = el('ul', 'ssh-full-list');
        for (const o of plans) {
            const what = `${BUSY_WORDS[o.kind] || 'Working on'} ${o.label || o.server_id || 'a computer'}`;
            const row = el('li', 'ssh-full-row');
            const watchIt = button('Watch', '', () => watch(o.plan, true), st.busy), cancelIt = button('Cancel', '', () => cancelFull(o.plan), st.busy);
            watchIt.setAttribute('aria-label', `Watch: ${what}`); cancelIt.setAttribute('aria-label', `Cancel: ${what}`);
            const btns = el('span', 'ssh-full-buttons'); btns.append(watchIt, cancelIt);
            row.append(el('span', 'ssh-full-what', `${what}${sinceText(o.started)}`), btns);
            list.append(row);
        }
        root.append(line, list, details(`Up to ${plans.length} things run at once across your computers. Cancel one, or wait for one to finish, then try again.`));
        const bar = el('div', 'servers-form-actions');
        bar.append(button('Try again', 'btn-primary', tryAgain, st.busy), button('Close', '', close));
        root.append(bar);
    }

    // A failed plan cannot be connected again: make a fresh plan and keep every
    // confirmation gate. Editing a new setup returns to its original target form.
    async function recover(edit = false) {
        const p = st.plan;
        if (!st.form.host && !st.form.picked && p) {
            const target = p.target || '';
            if ((st.options?.hosts || []).includes(target)) st.form.picked = target;
            else st.form.host = target;
            st.form.label = p.label || '';
        }
        st.error = ''; st.keysOk = false; st.typed = ''; st.uploads = {};
        if (!st.options) return begin();
        if (mode === 'manage') {
            st.busy = true; st.step = 'loading'; draw();
            return planManage(!edit);
        }
        st.plan = null; st.step = 'target';
        if (edit || (!st.form.host && !st.form.picked)) return draw();
        return makePlan();
    }

    function drawFailed(root) {
        const p = st.plan;
        if (st.elsewhere && p && p.label) root.append(el('p', 'ssh-on', `On ${p.label}.`));
        if (p && p.steps) root.append(stepList(p.steps));
        const msg = (p && p.error) || st.error || 'It did not finish.';
        const auth = /refused the sign-in|permission denied|authentication failed/i.test(msg);
        const e = el('div', 'servers-form-error ssh-failure-summary', auth ? 'SSH refused the sign-in.' : `${words().go} did not finish.`);
        e.setAttribute('role', 'alert');
        root.append(e);
        if (auth) root.append(el('p', 'ssh-help', `Check the SSH user in ${p?.target || st.form.host || st.form.picked || 'the target'}. If it is correct, check that the hub's SSH key is allowed for that user and its SSH agent has the key loaded. SSH does not say whether the user or the key was rejected.`));
        const full = el('details', 'ssh-more ssh-details ssh-failure-detail');
        full.append(el('summary', '', 'Details'), el('p', 'ssh-help', msg), el('p', 'ssh-help', 'Nothing more was done. You can start again; a setup that already finished its earlier steps skips them.'));
        root.append(full);
        const bar = el('div', 'servers-form-actions');
        if (p && p.key_changed) { // the computer's key is not the one Coral saved: forgetting the saved one is the way on when the change is expected (a rebuilt machine), and the next connect shows the new key to confirm
            root.append(el('p', 'ssh-help', 'If you expected this (the computer was rebuilt or reinstalled), forget the saved key: Coral removes only this computer\'s key from its own list, then shows you the key it finds now to confirm. If you did not expect it, do not: it may be a different computer.'));
            bar.append(button('Forget this host key', '', forgetKey));
        }
        if (!st.elsewhere) bar.append(button('Retry', 'btn-primary', () => recover(), st.busy), button('Edit', '', () => recover(true), st.busy));
        bar.append(button('Close', '', close));
        root.append(bar);
    }

    function draw() {
        if (st.dead) return;
        const keepFocus = document.activeElement && host.contains(document.activeElement) ? document.activeElement.id : '';
        host.replaceChildren();
        const root = el('div', 'servers-form ssh-setup');
        root.append(el('h4', '', words().title));
        const err = st.step === 'failed' ? null : errorLine();
        if (err) root.append(err);
        if (st.step === 'loading') root.append(el('p', 'ssh-help', 'Loading...'));
        else if (st.step === 'target') drawTarget(root);
        else if (st.step === 'plan') drawPlan(root);
        else if (st.step === 'busy') drawBusy(root);
        else if (st.step === 'full') drawFull(root);
        else if (st.step === 'ready') drawReady(root);
        else if (st.step === 'running') drawRunning(root, false);
        else if (st.step === 'done') drawRunning(root, true);
        else if (st.step === 'failed') drawFailed(root);
        host.append(root);
        if (keepFocus) { const f = host.querySelector(`#${CSS.escape(keepFocus)}`); if (f && f.focus) f.focus(); }
    }

    draw();
    begin();
    return { unmount: stop };
}

// Batch confirmation never grants permission to trust a key or downgrade.
// Only release a plan we created and haven't sent to run.
export async function runBatchPlan(action, item, progress) {
    async function request(method, path, body) {
        if (isSignedOut()) throw Error('Signed out');
        const r = await api(method, path, body);
        if (!r.ok) throw Error(await sayError(r, 'The hub refused this action.'));
        return r.data;
    }
    let p = await request('POST', '/api/servers/provision/plan', { server_id: item.id, action });
    if (!p.plan || p.server_id !== item.id || p.kind !== action) throw Error('Unexpected plan.');
    const path = `/api/servers/provision/${encodeURIComponent(p.plan)}`;
    try {
        p = await request('POST', path + '/connect');
        if (p.phase === 'failed') throw Error(p.error || 'Connection failed');
        if (p.phase !== 'connected' || p.host_keys?.length) throw Error('Needs you · Check the SSH host key.');
        if (action === UPGRADE && (p.downgrade || p.hub_version !== item.target || (p.remote_version && p.remote_version !== item.version))) {
            throw Error('Needs you · Check the versions again.');
        }
    } catch (e) {
        if (!isSignedOut()) await api('DELETE', path).catch(() => {}); // otherwise it expires
        throw e;
    }
    const body = action === UPGRADE && isWindows(p.system) ? { package_source: 'hub' } : {};
    p = await request('POST', path + '/run', body);
    while (p.phase === 'running') {
        progress(p.steps?.find(s => s.state === 'running')?.title || PLAN_PROGRESS[action]);
        await new Promise(resolve => setTimeout(resolve, 1000));
        p = await request('GET', path);
    }
    if (p.phase !== 'done') throw Error(p.error || p.steps?.find(s => s.state === 'failed')?.detail || 'Did not finish.');
}
const PLAN_PROGRESS = { upgrade: 'Upgrading…', start: 'Starting Coral…' };
