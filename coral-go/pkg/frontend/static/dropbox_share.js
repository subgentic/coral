import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
/* Share via Dropbox (#14944, design v3, mock v4 approved by the Operator on #197874): the dialog the file's More actions menu opens (and, for a
 * board chat, the chat's own menu). It asks every time who can open the copy: Specific people (by email, the default), People in your team (only
 * on a Dropbox team account) or Anyone with the link; everything is view only. Nothing is shared before the press; a link needs its own box
 * ticked; a file that looks like it holds a key or token needs a second box. After a link is made the dialog shows it with Copy link, Share…
 * (the system sheet, where the browser has one), Open in Dropbox and Stop sharing. A chat is a Markdown transcript (#14982: Dropbox's preview does not
 * render .html; the Operator chose .md), previewed first as text in the dialog and shared exactly as previewed. Every server text is set as text; a link is shown only when it is https on www.dropbox.com.
 * A native <dialog> opened with showModal(): Escape, its × and Cancel always close it, also while a request runs (that request still finishes;
 * Settings lists what it shared), and so does moving to another screen (the Operator's walk, #198059); Tab stays inside; the focus goes back to the
 * opener. This computer's Operator only: the server refuses everyone else, and the item is not offered through Coral Hub. */
import { el as mk } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';

const CONTACTS = '/api/dropbox/share-contacts?q=', INFO = '/api/dropbox/share/', STOP = '/api/dropbox/share/stop/', CHAT = '/api/dropbox/share-chat/';
const LINK_RE = /^https:\/\/www\.dropbox\.com\/(scl|s)\//;
const PROVIDERS = '/api/share/providers';
const PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const EMAIL_RE = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

let dialog = null;
const close = () => { if (dialog && dialog.open) dialog.close(); };
const safeLink = (u) => typeof u === 'string' && LINK_RE.test(u) && !/[\s"'<>`\\]/.test(u);
// A link a provider other than Dropbox made: https, no user info, nothing that could break out of an attribute. (Its own server code has checked it already.)
function safeProviderLink(u, provider) {
    if (!provider || provider.id === 'dropbox') return safeLink(u);
    if (typeof u !== 'string' || /[\s"'<>`\\]/.test(u)) return false;
    try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password; } catch { return false; }
}

// The share providers the server reports (task #25474, internal/share): each is somewhere a file can be shared from, with what it can do (email, link) and whether
// its own sign-in is connected. A provider that cannot share anything here is not listed, so the dialog never offers it. When the list cannot be read the dialog
// is what it was before providers existed (Dropbox, connected) and the server refuses anything that cannot be done, in words the dialog shows.
const LEGACY_PROVIDERS = [{ id: 'dropbox', label: 'Dropbox', connected: true, reconnect: false, email: true, link: true }];
async function loadProviders() {
    const r = await call('GET', PROVIDERS);
    if (r.status !== 200 || !r.body || !Array.isArray(r.body.providers)) return LEGACY_PROVIDERS.map(p => ({ ...p }));
    return r.body.providers.filter(p => p && PROVIDER_ID_RE.test(String(p.id)) && typeof p.label === 'string' && p.label.trim()).map(p => {
        const caps = p.capabilities || {};
        return { id: p.id, label: p.label.trim().slice(0, 40), connected: p.connected === true, reconnect: p.reconnect === true, pending: p.pending === true, email: caps.email === true, link: caps.link === true };
    }).filter(p => p.email || p.link);
}

async function call(method, url, body) {
    let r, j = {};
    try {
        r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    } catch { return { status: 0, body: { error: "Couldn't reach Coral. Try again." } }; }
    try { j = await r.json(); } catch { /* no body */ }
    return { status: r.status, body: j || {} };
}

/* Address suggestions (#16170): as the person types an address, up to eight come from Coral (the addresses it already shared to and the people in the Dropbox account's shared folders;
 * Dropbox has no call that lists contacts). Plain buttons under the box; a suggestion replaces only the address being typed; every address is set as text; a failed or empty answer shows nothing. */
const SEPARATORS = /[\n,;]/;
const EMAIL_SHAPE = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

/** The address being typed: the text around the caret between separators (newline, comma, semicolon). */
export function tokenAt(value, pos) {
    let start = pos, end = pos;
    while (start > 0 && !SEPARATORS.test(value[start - 1])) start--;
    while (end < value.length && !SEPARATORS.test(value[end])) end++;
    return { start, end, text: value.slice(start, end).trim() };
}

/** The text with the address being typed replaced by email (and a new line after it), and where the caret goes. */
export function applySuggestion(value, pos, email) {
    const { start, end } = tokenAt(value, pos);
    const after = value.slice(end).replace(/^[\n,;]\s*/, '');
    const head = value.slice(0, start);
    const next = `${head}${email}\n${after}`;
    return { value: next, pos: head.length + email.length + 1 };
}

/** The addresses already in the box, lower-cased (a suggestion for one of them is not offered again). */
export function typedAddresses(value) {
    return value.split(SEPARATORS).map(s => s.trim().toLowerCase()).filter(Boolean);
}

/** Attach suggestions to a textarea: host is where the list goes; load(q) answers the addresses for q ({status, body:{emails}}). Returns a function that hides the list. */
export function attachSuggestions(textarea, host, load) {
    const list = mk('div', 'dropbox-share-suggest'); list.hidden = true;
    list.setAttribute('role', 'group'); list.setAttribute('aria-label', 'Suggested addresses');
    host.append(list);
    let seq = 0, timer = 0;
    const hide = () => { list.hidden = true; list.replaceChildren(); };
    const show = (emails) => {
        const typed = new Set(typedAddresses(textarea.value));
        const fresh = emails.filter(e => typeof e === 'string' && EMAIL_SHAPE.test(e) && !typed.has(e.toLowerCase())).slice(0, 8);
        if (!fresh.length) { hide(); return; }
        list.replaceChildren(...fresh.map(e => {
            const b = mk('button', 'dropbox-share-suggestion', e); b.type = 'button';
            b.addEventListener('mousedown', ev => ev.preventDefault()); // keep the caret in the box
            b.addEventListener('click', () => {
                const r = applySuggestion(textarea.value, textarea.selectionStart ?? textarea.value.length, e);
                textarea.value = r.value; textarea.focus(); textarea.setSelectionRange(r.pos, r.pos);
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
            });
            return b;
        }));
        list.hidden = false;
    };
    const ask = () => {
        const q = tokenAt(textarea.value, textarea.selectionStart ?? textarea.value.length).text;
        const mine = ++seq;
        load(q).then(res => { if (mine === seq && res && res.status === 200 && Array.isArray(res.body.emails)) show(res.body.emails); else if (mine === seq) hide(); }, () => { if (mine === seq) hide(); });
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(ask, 150); };
    textarea.addEventListener('input', later);
    textarea.addEventListener('focus', later);
    textarea.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !list.hidden) { ev.stopPropagation(); hide(); } }); // Escape closes the list first, the dialog next
    textarea.addEventListener('blur', () => setTimeout(() => { if (!list.contains(document.activeElement)) hide(); }, 150));
    return hide;
}

function ensureDialog(opener) {
    loadStyles('dropbox.css');
    if (!dialog) {
        dialog = mk('dialog', 'modal-content dlg-form dropbox-share-dialog');
        dialog.id = 'dropbox-share-dialog';
        dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'dropbox-share-title');
        document.body.appendChild(dialog);
        document.addEventListener('coral:route-changed', close); // another screen: the dialog does not stay over it (#198059)
        window.addEventListener('popstate', close);
        // Escape closes THIS dialog and stops there: it is a native <dialog>, not a .modal, so the page-wide Escape (modal_chrome) skipped it, closed the review dialog under it
        // and its preventDefault kept the native close from happening (the Operator, v2.0.64: Escape took the file's review dialog away and left the share dialog on the screen).
        dialog.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    }
    if (dialog.open) dialog.close();
    delete dialog.dataset.busy;
    dialog.replaceChildren();
    dialog.addEventListener('close', () => { if (opener && opener.isConnected) opener.focus({ preventScroll: true }); }, { once: true });
    return dialog;
}

function frame(titleText) {
    const head = mk('div', 'modal-header'); const h = mk('h3', null, titleText); h.id = 'dropbox-share-title';
    const x = btn('×', 'btn btn-icon modal-close', close); x.setAttribute('aria-label', 'Close'); head.append(h, x); // always there, always closes (#198059)
    const body = mk('div', 'modal-body dropbox-share-body');
    const say = mk('p', 'field-error dropbox-share-say'); say.setAttribute('role', 'alert'); say.hidden = true;
    const acts = mk('div', 'modal-actions modal-footer');
    dialog.append(head, body, say, acts);
    return { h, body, say, acts };
}

const primary = (text, onClick) => btn(text, 'btn btn-primary', onClick); // a dialog state shows one primary at a time (each state replaces the actions)
const btn = (text, cls, onClick) => { const b = mk('button', cls || 'btn', text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };
// A sign-in starts only from a page on 127.0.0.1 (its callback is there, and so must its cookie be: Security's note 4 on #14638). Where the person is decides the way on (task #26566), never a red error:
// the app window opens the same page in the system browser (its open-external bridge, never the webview); a browser on localhost moves to 127.0.0.1; any other address (another computer, a LAN or tailnet
// address) cannot reach this computer's 127.0.0.1, so the link is copied to open there. The link opens Coral there with Share open on this file (share_file=<hex>, initial_load.js), so Connect is the one press left.
// It is built from the fixed scheme and host, the port (digits) and that one flag: never a path, query, token or code from this page (Security Reviewer, task #26566).
export const place = { host: () => location.hostname }; // where this page is (a test sets another address here)
export function elsewhere(label, port, hex) {
    const link = `http://127.0.0.1:${/^\d{2,5}$/.test(String(port)) ? port : '8420'}/${/^[0-9a-f]{64}$/.test(hex || '') ? `?share_file=${hex}` : ''}`;
    if (typeof window._coralOpenExternal === 'function') return { link, line: `${label} connects in your browser.`, go: primary('Open in your browser', () => { window._coralOpenExternal(link); close(); }) };
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(place.host())) return { link, line: `${label} connects at 127.0.0.1, the address Coral signs in from.`, go: primary('Continue at 127.0.0.1', () => location.assign(link)) };
    const go = primary('Copy link', async () => { const ok = await (await importOnce('./utils.js')).copyText(link).catch(() => false); go.textContent = ok ? 'Copied' : 'Copy link'; });
    return { link, line: `${label} connects on the computer Coral runs on. Open this link there.`, go };
}
// The way on, drawn where the connect was: its line, its one button and, folded under Details, the address it opens.
function elsewhereView(host, acts, way) {
    const more = mk('details', 'dropbox-share-elsewhere-more'); more.append(mk('summary', null, 'Details'), mk('code', null, way.link));
    host.replaceChildren(mk('p', 'dropbox-share-elsewhere', way.line), more);
    acts.replaceChildren(btn('Cancel', 'btn', close), way.go);
    way.go.focus();
}
const portOf = (res) => { const m = /http:\/\/127\.0\.0\.1:(\d{2,5})/.exec(String(res.body.error || '')); return m ? m[1] : (location.port || '8420'); };
const sayIt = (say, text) => { if (!text) { say.hidden = true; say.textContent = ''; return; } say.hidden = false; say.textContent = text; }; // shown first, then its words: a screen reader hears the change (UI Accessibility's SHOULD 5)

// busy disables the dialog's buttons while a request runs, and keeps Escape from closing it; when it ends, the control that had the focus (the
// button pressed, which lost it while disabled) has it again, when it is still there (UI Accessibility's SHOULD 1).
let busyFocus = null;
function busy(on) {
    if (!dialog) return;
    if (on) { dialog.dataset.busy = '1'; busyFocus = dialog.contains(document.activeElement) ? document.activeElement : null; } else delete dialog.dataset.busy;
    for (const b of dialog.querySelectorAll('button, input, textarea')) b.disabled = on && !b.classList.contains('modal-close');
    if (!on && busyFocus && busyFocus.isConnected && dialog.contains(busyFocus)) busyFocus.focus();
    if (!on) busyFocus = null;
}

const audienceWords = { people: 'Specific people', team: 'People in your team', public: 'Anyone with the link' };

// The Hub's own Share page (#16109): the server builds the address from this computer's enrolment; the page checks it again before it opens anything: https (http only for a
// loopback Hub), no user info, the Hub's fixed path. Coral only opens that page: the link, the share and its record are the Hub's.
const HUB_PAGE = /^\/dropbox\/share\/[A-Za-z0-9_-]{1,64}\/[a-f0-9]{64}$/;
function safeHubPage(u) {
    let x;
    try { x = new URL(String(u)); } catch { return false; }
    const loop = ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
    return (x.protocol === 'https:' || (x.protocol === 'http:' && loop)) && !x.username && !x.password && !x.search && !x.hash && HUB_PAGE.test(x.pathname);
}

// hubView is the dialog when no Dropbox is connected here but Coral Hub can share (the "Share through Coral Hub" switch is on): one line saying which way, the Hub's page
// for Share and Stop sharing, and, for a file that looks like it holds a secret, the local "Upload anyway" the Hub waits for. Nothing from the Hub is shown as text.
function hubView(f, hex, hub, filename) {
    f.h.textContent = `Share ${filename || 'this file'} through Coral Hub`;
    f.body.append(
        mk('p', 'settings-hint dropbox-share-via', 'Through Coral Hub'),
        mk('p', null, 'Coral Hub makes the link and keeps the record of this share: its page is the record, and Coral does not show or keep the link. Nothing is sent until you press Share there.'),
    );
    if (hub.flagged === true) {
        f.body.append(mk('p', 'field-error', 'This file looks like it holds a secret. It is not sent until you press Upload anyway here, and Coral Hub says it is held until then.'));
        const any = btn('Upload anyway', 'btn', async () => {
            busy(true);
            const r = await call('POST', '/api/dropbox/upload-anyway/' + hex, {});
            busy(false);
            sayIt(f.say, r.status === 200 ? 'Allowed for 10 minutes, for one send. Press Share on Coral Hub\u2019s page now.' : 'Not changed: Coral could not save it.');
        });
        f.acts.prepend(any);
    }
    const open = () => { window.open(hub.url, '_blank', 'noopener,noreferrer'); };
    const stop = btn('Stop sharing\u2026', 'btn', open);
    f.acts.prepend(stop);
    f.acts.prepend(primary('Share on Coral Hub\u2026', open));
    f.body.append(mk('p', 'settings-hint', 'Stop sharing opens Coral Hub\u2019s page. Coral Hub deletes the file from Dropbox.'));
}

/** Open the dialog for an artifact. opts: { hex, filename, opener }. */
export async function openShareDialog(opts) {
    ensureDialog(opts.opener);
    const f = frame('Share via Dropbox');
    dialog.showModal();
    if (opts.remote) {
        const { remoteStep } = await importOnce('./dropbox_share_remote.js');
        await remoteStep(f, opts, { dialog, call, form, connectView, loadProviders, btn, close, sayIt });
    } else await fileStep(f, opts);
}

// fileStep reads the file's sharing and draws the step it is at; it runs again in the same dialog after Connect Dropbox (#24296), so the person goes on with the same file.
async function fileStep(f, opts) {
    const hex = String(opts.hex || '');
    f.hex = hex; // the file a sign-in elsewhere comes back to (task #26566)
    f.body.replaceChildren(mk('p', 'settings-hint', 'Reading your Dropbox…'));
    f.acts.replaceChildren(btn('Cancel', 'btn', close));
    const res = await call('GET', INFO + hex);
    if (!dialog.open || !f.body.isConnected) return;
    f.body.replaceChildren();
    if (res.status === 403 && res.body.code === 'private') { f.body.append(mk('p', null, 'A private file is not shared.')); return; }
    if (res.status !== 200) { f.body.append(mk('p', null, String(await reasonOf(res.body, "Couldn't read this file's sharing. Try again.")))); return; }
    if (!res.body.connected) {
        const hub = res.body.hub;
        if (hub && hub.offered === true && safeHubPage(hub.url)) { hubView(f, hex, hub, opts.filename); return; } // no Dropbox here: through Coral Hub (#16109)
        if (hub && hub.blocked === 'internal') { f.body.append(mk('p', null, 'A file tagged internal is never sent through Coral Hub.')); return; }
        connectView(f, 'this file', () => fileStep(f, opts));
        return;
    }
    const info = res.body;
    const provs = await loadProviders();
    if (!dialog.open || !f.body.isConnected) return;
    info.providers = provs;
    f.h.textContent = provs.length === 1 ? `Share ${info.name || 'this file'} via ${provs[0].label}` : `Share ${info.name || 'this file'}`;
    f.body.append(mk('p', 'settings-hint dropbox-share-via', provs.length === 1 ? `Through your ${provs[0].label} on this computer` : 'Through a service you have connected on this computer'));
    const live = Array.isArray(info.shares) ? info.shares.filter(s => s.state === 'live') : [];
    if (live.length) {
        f.body.append(sharesList(live, f));
        const again = btn('Share it again…', 'btn', () => { f.body.replaceChildren(); again.remove(); form(f, info, (body) => call('POST', INFO + hex, body), `version ${info.version || 1} as it is now`); document.getElementById('dropbox-share-name')?.focus(); }); // the Name box has the focus (UI Accessibility's SHOULD 2)
        f.acts.prepend(again);
        return;
    }
    form(f, info, (body) => call('POST', INFO + hex, body), `version ${info.version || 1} as it is now`);
}

/** Open the dialog for a board chat. opts: { project, ids, opener }. */
export async function openChatShareDialog(opts) {
    ensureDialog(opts.opener);
    const f = frame('Share this chat via Dropbox');
    dialog.showModal();
    await chatStep(f, opts);
}

// chatStep makes the chat's page and draws the form; like fileStep it runs again after Connect Dropbox.
async function chatStep(f, opts) {
    const project = String(opts.project || ''), ids = (opts.ids || []).map(Number).filter(n => n > 0);
    f.body.replaceChildren(mk('p', 'settings-hint', 'Making the page…'));
    f.acts.replaceChildren(btn('Cancel', 'btn', close));
    const res = await call('POST', CHAT + encodeURIComponent(project) + '/preview', { ids });
    if (!dialog.open || !f.body.isConnected) return;
    f.body.replaceChildren();
    if (res.status !== 200) { f.body.append(mk('p', null, String(await reasonOf(res.body, "Couldn't make the page. Try again.")))); return; }
    if (!res.body.connected) { connectView(f, 'this chat', () => chatStep(f, opts)); return; }
    const p = res.body;
    p.providers = await loadProviders();
    if (!dialog.open || !f.body.isConnected) return;
    const n = Number(p.included || 0), left = Number(p.left_out || 0);
    f.body.append(mk('p', 'settings-hint', `One Markdown file of ${n} ${n === 1 ? 'message' : 'messages'}${left ? ` (${left} left out: Coral's own posts and messages to a group)` : ''}, which Dropbox shows; what the messages say is shown as written, never as links or formatting. ` +
        'Secrets that look like keys or tokens are removed. Check the preview for private names and paths. Images and attachments are not included.'));
    const pv = mk('pre', 'dropbox-share-preview'); // the transcript, set as text (#14982)
    pv.tabIndex = 0; pv.setAttribute('aria-label', 'Preview of the file to share');
    pv.textContent = String(p.text || '');
    const show = btn('Open the preview', 'btn btn-small', () => { pv.hidden = !pv.hidden; show.textContent = pv.hidden ? 'Open the preview' : 'Hide the preview'; show.setAttribute('aria-expanded', String(!pv.hidden)); });
    pv.hidden = true; show.setAttribute('aria-expanded', 'false');
    f.body.append(show, pv);
    const formBox = mk('div');
    f.body.append(formBox);
    form({ ...f, body: formBox }, { ...p, secret: false }, (body) => call('POST', CHAT + encodeURIComponent(project), { ...body, ids, hash: p.hash }), 'the page as previewed');
}

// connectView is the dialog when no Dropbox is connected here and Coral Hub does not share for this computer (#24296, the Operator: "Put the oauth for dropbox
// directly here"). Connect Dropbox starts the same sign-in as Settings > Storage and cleanup (POST /api/dropbox/connect: the server holds the flow and the
// token; this page only opens Dropbox's https page) and reads the status until the sign-in ends: connected, it draws the share step for the same item (next);
// cancelled, denied or timed out, it says so and offers Connect again. Closing the dialog stops the reading.
const STATUS = '/api/dropbox/status', CONNECT_POLL_MS = 1000, CONNECT_FOR_MS = 5 * 60 * 1000;
const connectErrors = {
    no_app_key: 'Coral needs a Dropbox app key first. Add it in Settings, Storage and cleanup, then connect.',
    signin_busy: 'Another Dropbox sign-in is already waiting. Finish it, or wait five minutes and try again.',
    not_available: "Dropbox isn't available in this build.",
};
function connectView(f, what, next) {
    f.h.textContent = 'Share via Dropbox';
    f.body.replaceChildren(
        mk('p', null, `Dropbox isn't connected on this computer. Connect it to share ${what}.`),
        mk('p', 'settings-hint', 'Dropbox opens in a new tab and asks you to allow Coral. Coral backs up and shares only what you choose; you can disconnect in Settings, Storage and cleanup.'),
    );
    const go = primary('Connect Dropbox…', () => startConnect(f, what, next));
    f.acts.replaceChildren(btn('Cancel', 'btn', close), go);
    go.focus();
}

async function startConnect(f, what, next) {
    sayIt(f.say, '');
    busy(true);
    const res = await call('POST', '/api/dropbox/connect', {});
    if (!f.body.isConnected || !dialog.open) return; // closed (or opened again) meanwhile
    busy(false);
    if (res.status !== 200) {
        const code = String(res.body.code || '');
        if (code === 'open_on_127') { elsewhereView(f.body, f.acts, elsewhere('Dropbox', portOf(res), f.hex)); return; } // not a red error: the way to where it can connect (task #26566)
        sayIt(f.say, connectErrors[code] || "Dropbox sign-in didn't start. Try again.");
        return;
    }
    const url = String(res.body.authorize_url || '');
    if (!url.startsWith('https://www.dropbox.com/')) { sayIt(f.say, "Dropbox sign-in didn't start. Try again."); return; }
    window.open(url, '_blank', 'noopener');
    // With noopener, window.open answers null even when the tab opened, so the same page is always offered as a link (as Settings does, #14736).
    const link = mk('a', null, 'Open Dropbox to sign in'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = 'Opens a new tab';
    const again = mk('p', 'settings-hint'); again.append("If the Dropbox tab didn't open: ", link, '.');
    const wait = mk('p', 'dropbox-share-waiting', 'Waiting for you to click Allow in Dropbox…'); wait.setAttribute('role', 'status');
    f.body.replaceChildren(wait, again);
    f.acts.replaceChildren(btn('Cancel', 'btn', close));
    const until = Date.now() + CONNECT_FOR_MS;
    const tick = async () => {
        if (!f.body.isConnected || !dialog.open) return; // closed: stop reading
        const st = await call('GET', STATUS);
        if (!f.body.isConnected || !dialog.open) return;
        const b = st.status === 200 ? st.body : {};
        if (b.connected) { next(); return; }
        if (b.switch_pending) { ended(f, what, next, 'This is a different Dropbox account from before. Confirm the switch in Settings, Storage and cleanup, then share again.'); return; }
        if ((st.status === 200 && !b.signin_pending) || Date.now() >= until) { ended(f, what, next, "The Dropbox sign-in was cancelled or didn't finish. Nothing was connected. Connect again to try once more."); return; }
        setTimeout(tick, CONNECT_POLL_MS);
    };
    setTimeout(tick, CONNECT_POLL_MS);
}

// ended is a sign-in that did not connect: the dialog stays open, says why, and offers Connect again.
function ended(f, what, next, why) {
    connectView(f, what, next);
    sayIt(f.say, why);
}

// form is the choice and the press: which service (when there is more than one), the name recipients see, who can open it, and the button that says what happens.
function form(f, info, send, whatText) {
    const idb = 'dropbox-share';
    const provs = Array.isArray(info.providers) ? info.providers : LEGACY_PROVIDERS.map(p => ({ ...p }));
    if (!provs.length) {
        f.body.append(mk('p', null, 'Nothing is set up to share through on this computer. Connect a service in Settings, then share again.'));
        f.acts.replaceChildren(btn('Close', 'btn', close));
        return;
    }
    let cur = provs[0];
    const nameL = mk('label', 'form-label', 'Name recipients will see'); nameL.htmlFor = `${idb}-name`;
    const name = mk('input', 'settings-input'); name.id = `${idb}-name`; name.type = 'text'; name.maxLength = 120; name.value = String(info.name || '');
    const size = Number(info.size || 0);
    const meta = mk('p', 'settings-hint');
    const via = mk('div', 'dropbox-share-provider'); // the services the server lists, only when there is a choice
    const viaSel = mk('select', 'settings-input'); viaSel.id = `${idb}-provider`;
    if (provs.length > 1) {
        const viaL = mk('label', 'form-label', 'Share through'); viaL.htmlFor = viaSel.id;
        for (const p of provs) { const o = mk('option', null, p.label); o.value = p.id; viaSel.append(o); }
        via.append(viaL, viaSel);
        viaSel.addEventListener('change', () => {
            cur = provs.find(p => p.id === viaSel.value) || provs[0];
            const first = Object.entries(radios).find(([, r]) => !r.closest('label').hidden);
            if (first && radios[aud()].closest('label').hidden) first[1].checked = true;
            linkTick.checked = false; secretTick.checked = false; clearNotice(linkTick, linkError); clearNotice(secretTick, secretError);
            sync();
        });
    } else via.hidden = true;
    const group = mk('div', 'dropbox-share-choices'); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Who can open it');
    const choices = [['people', 'Specific people', '']];
    if (info.team) choices.push(['team', `People in ${info.team} (your Dropbox team)`, `Anyone in your team who has the link. View only.${info.can_expire ? ' Expires in 30 days.' : ''}`]);
    choices.push(['public', 'Anyone with the link', `Anyone with this link can open and download this file. ${info.can_expire ? 'It expires in 30 days.' : 'Your Dropbox plan cannot set an expiry: it does not expire unless you stop sharing.'}`]);
    const radios = {}, hints = {};
    for (const [value, label, hint] of choices) {
        const row = mk('label', 'dropbox-share-choice');
        const r = mk('input'); r.type = 'radio'; r.name = `${idb}-aud`; r.value = value; r.checked = false;
        const words = mk('span'); hints[value] = mk('span', 'settings-hint', hint); words.append(mk('b', null, label), hints[value]);
        row.append(r, words); group.append(row); radios[value] = r;
    }
    const emailsL = mk('label', 'form-label', 'Email addresses (one per line, or separated by commas)'); emailsL.htmlFor = `${idb}-emails`;
    const emails = mk('textarea', 'settings-input'); emails.id = `${idb}-emails`; emails.rows = 2;
    // Sharing by email needs the provider's own sign-in (a second app for Dropbox, task #25474): until it is connected the box says so and offers Connect.
    const connectBox = mk('div', 'dropbox-share-connect'); connectBox.hidden = true;
    const connectWords = mk('p', 'settings-hint'); const connectGo = btn('', 'btn', () => connectSharing());
    connectBox.append(connectWords, connectGo);
    const peopleBox = mk('div', 'dropbox-share-people'); peopleBox.append(connectBox, emailsL, emails);
    attachSuggestions(emails, peopleBox, (q) => call('GET', CONTACTS + encodeURIComponent(q.slice(0, 100)))); // #16170
    const linkOK = mk('label', 'dropbox-share-tick'); const linkTick = mk('input'); linkTick.type = 'checkbox'; linkTick.id = `${idb}-link-ok`;
    const linkWords = mk('span'); linkOK.append(linkTick, linkWords);
    const secretOK = mk('label', 'dropbox-share-tick'); const secretTick = mk('input'); secretTick.type = 'checkbox'; secretTick.id = `${idb}-secret-ok`;
    secretOK.append(secretTick, mk('span', null, 'This file looks like it contains a key or token. Share it by link anyway.'));
    const notice = (tick) => {
        const error = mk('p', 'field-error'); error.id = `${tick.id}-error`; error.setAttribute('role', 'alert'); error.hidden = true;
        return error;
    };
    const linkError = notice(linkTick), secretError = notice(secretTick);
    const clearNotice = (tick, error) => { sayIt(error, ''); tick.removeAttribute('aria-describedby'); };
    const requireTick = (tick, error, words) => {
        sayIt(error, words); tick.setAttribute('aria-describedby', error.id); tick.focus();
    };
    f.body.append(nameL, name, via, meta, group, peopleBox, linkOK, linkError, secretOK, secretError);
    const go = primary('Share', null);
    f.acts.replaceChildren(btn('Cancel', 'btn', close), go);

    const parseEmails = () => emails.value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    const aud = () => Object.keys(radios).find(k => radios[k].checked && !radios[k].closest('label').hidden) || 'people';
    const needsConnect = () => aud() === 'people' && cur.email && !cur.connected;
    const sync = () => {
        // What the chosen service can do: a service that cannot share by email has no Specific people; one that makes no links has no link choices.
        radios.people.closest('label').hidden = !cur.email;
        for (const v of ['team', 'public']) if (radios[v]) radios[v].closest('label').hidden = !cur.link;
        if (!Object.values(radios).some(r => r.checked && !r.closest('label').hidden)) {
            const first = Object.values(radios).find(r => !r.closest('label').hidden);
            if (first) first.checked = true;
        }
        hints.people.textContent = `Only the people you add, by email. ${cur.label} emails each one an invitation; they sign in to ${cur.label} to open it. View only.`;
        meta.textContent = `${size >= 1024 ? Math.round(size / 1024) + ' KB' : size + ' bytes'} · ${whatText}. Shared as a copy in ${cur.label} › Shared from Coral; later changes here are not shared.`;
        const a = aud(), link = a !== 'people';
        peopleBox.hidden = link;
        connectBox.hidden = !needsConnect();
        emailsL.hidden = emails.hidden = needsConnect();
        connectWords.textContent = cur.reconnect
            ? `Your ${cur.label} sign-in for sharing with people ended. Connect it again to share with people by email.`
            : `Sharing with people by email needs one more step: ${cur.label} asks you to allow Coral to share the files you choose. Coral cannot read your other files that way.`;
        connectGo.textContent = `Connect ${cur.label} sharing…`;
        linkOK.hidden = !link; secretOK.hidden = !(link && info.secret);
        linkWords.textContent = a === 'team' ? `I understand anyone in ${info.team || 'my team'} who has the link can open it.` : 'I understand anyone with the link can open and download this file.';
        const n = parseEmails().length;
        go.textContent = a === 'people' ? (n ? `Share with ${n} ${n === 1 ? 'person' : 'people'}` : 'Share with people') : a === 'team' ? 'Create team link' : 'Create public link';
        go.disabled = !link && (n === 0 || needsConnect());
        go.setAttribute('aria-disabled', String(link && (!linkTick.checked || (info.secret && !secretTick.checked))));
        if (!link || linkTick.checked) clearNotice(linkTick, linkError);
        if (!link || secretTick.checked) clearNotice(secretTick, secretError);
    };
    // Connect the chosen service's sharing sign-in from here and read the list until it says connected (or the sign-in ends); the same dialog goes on.
    const connectSharing = async () => {
        const mine = cur;
        sayIt(f.say, '');
        busy(true);
        const res = await call('POST', `${PROVIDERS}/${encodeURIComponent(mine.id)}/connect`, {});
        if (!f.body.isConnected || !dialog.open) return;
        busy(false);
        if (res.status !== 200) {
            const code = String(res.body.code || '');
            if (code === 'open_on_127') { const way = elsewhere(mine.label, portOf(res), f.hex); connectWords.replaceChildren(way.line, ' '); const more = mk('details', 'dropbox-share-elsewhere-more'); more.append(mk('summary', null, 'Details'), mk('code', null, way.link)); connectWords.append(more); connectGo.replaceWith(way.go); way.go.focus(); return; } // task #26566
            sayIt(f.say, connectErrors[code] || `${mine.label} sign-in didn't start. Try again.`);
            return;
        }
        const url = String(res.body.authorize_url || '');
        if (!url.startsWith('https://')) { sayIt(f.say, `${mine.label} sign-in didn't start. Try again.`); return; }
        window.open(url, '_blank', 'noopener');
        const link = mk('a', null, `Open ${mine.label} to sign in`); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = 'Opens a new tab';
        connectWords.replaceChildren(`Waiting for you to click Allow in ${mine.label}… If its tab didn't open: `, link, '.');
        connectWords.setAttribute('role', 'status'); connectGo.hidden = true;
        const until = Date.now() + CONNECT_FOR_MS;
        const tick = async () => {
            if (!f.body.isConnected || !dialog.open) return; // closed: stop reading
            const list = await loadProviders();
            if (!f.body.isConnected || !dialog.open) return;
            const now = list.find(p => p.id === mine.id);
            if (now && now.connected) { mine.connected = true; mine.reconnect = false; connectGo.hidden = false; connectWords.removeAttribute('role'); sync(); sayIt(f.say, `${mine.label} sharing is connected.`); return; }
            if (!now || !now.pending || Date.now() >= until) {
                connectGo.hidden = false; connectWords.removeAttribute('role'); sync();
                sayIt(f.say, `The ${mine.label} sign-in was cancelled or didn't finish. Nothing was connected. Connect again to try once more.`);
                return;
            }
            setTimeout(tick, CONNECT_POLL_MS);
        };
        setTimeout(tick, CONNECT_POLL_MS);
    };
    for (const r of Object.values(radios)) r.addEventListener('change', () => { linkTick.checked = false; secretTick.checked = false; clearNotice(linkTick, linkError); clearNotice(secretTick, secretError); sync(); });
    emails.addEventListener('input', sync); linkTick.addEventListener('change', sync); secretTick.addEventListener('change', sync);
    // The default is Specific people when the service can do it, else its first link choice.
    (cur.email ? radios.people : (cur.link ? (radios.team || radios.public) : radios.people)).checked = true;
    sync();
    go.addEventListener('click', async () => {
        sayIt(f.say, '');
        const a = aud(), list = parseEmails();
        if (a !== 'people') {
            if (!linkTick.checked) {
                requireTick(linkTick, linkError, a === 'team' ? `Tick the box to confirm anyone in ${info.team || 'your team'} with the link can open this file.` : 'Tick the box to confirm anyone with the link can open this file.');
                return;
            }
            if (info.secret && !secretTick.checked) {
                requireTick(secretTick, secretError, 'Tick the key or token box to confirm you want to share this file by link anyway.');
                return;
            }
        }
        if (a === 'people') {
            if (needsConnect()) { sayIt(f.say, `Connect ${cur.label} sharing first.`); return; }
            const bad = list.find(e => !EMAIL_RE.test(e));
            if (bad) { sayIt(f.say, `“${bad.slice(0, 80)}” is not an email address.`); emails.focus(); return; }
            if (list.length > 20) { sayIt(f.say, 'Share with 20 people at most.'); emails.focus(); return; }
        }
        if (!name.value.trim()) { sayIt(f.say, 'Give the file a name recipients will see.'); name.focus(); return; }
        busy(true);
        const mine = cur;
        const res = await send({ name: name.value.trim(), ...(mine.id !== 'dropbox' || provs.length > 1 ? { provider: mine.id } : {}), audience: a, emails: a === 'people' ? list : [], expire: true, confirm: true, ...(a !== 'people' && info.secret ? { secret_ok: secretTick.checked } : {}) });
        if (!f.body.isConnected) return; // closed (or opened again) meanwhile: this answer is not the dialog's any more
        busy(false);
        if (res.status === 200) { shared(f, res.body, a, mine); return; }
        if (res.body.code === 'sign_in_again') { signInAgain(f); return; }
        if (res.body.code === 'provider_not_connected') { mine.connected = false; mine.reconnect = res.body.reconnect === true; } // its sign-in is gone: the box offers Connect, and the refusal stays said below
        sayIt(f.say, String(await reasonOf(res.body, `${mine.label} did not share it. Try again.`)));
        sync();
    });
    name.focus();
}

// shared is the dialog after the press: the link (when there is one) with its actions, or who it went to.
function shared(f, res, a, prov) {
    const label = (prov && prov.label) || 'Dropbox';
    f.body.replaceChildren(); sayIt(f.say, '');
    f.h.textContent = `Shared ${res.name || ''} via ${label}`.replace('  ', ' ');
    f.body.append(mk('p', 'settings-hint', `A copy in ${label} › Shared from Coral${res.folder ? ' › ' + String(res.folder).split('/').pop() : ''}.`));
    const acts = [];
    if (a === 'people') {
        const n = Number(res.people || 0);
        f.body.append(mk('p', 'dropbox-share-who', `Shared with ${n} ${n === 1 ? 'person' : 'people'}, view only. ${label} emailed ${n === 1 ? 'them' : 'each of them'} an invitation.`));
    } else if (safeProviderLink(res.link, prov)) {
        const link = mk('input', 'settings-input dropbox-share-link'); link.type = 'text'; link.readOnly = true; link.value = res.link; link.setAttribute('aria-label', 'The shared link');
        f.body.append(link);
        const exp = res.expires_at ? new Date(res.expires_at) : null;
        f.body.append(mk('p', 'dropbox-share-who', `${a === 'team' ? `Anyone in your ${label} team who has this link` : 'Anyone with this link'} can view and download this file. ${exp && !Number.isNaN(exp.getTime()) ? 'It expires on ' + exp.toLocaleDateString() + '.' : 'It does not expire.'}`));
        acts.push(primary('Copy link', async () => { try { if (!(await (await importOnce('./utils.js')).copyText(res.link))) throw new Error('Copy failed'); sayIt(f.say, ''); let ok = f.body.querySelector('.dropbox-share-copied'); if (!ok) { ok = mk('p', 'settings-hint dropbox-share-copied'); ok.setAttribute('role', 'status'); f.body.append(ok); } ok.textContent = ''; ok.textContent = 'Copied.'; } catch { link.select(); sayIt(f.say, 'Copy it from the box above.'); } }));
        if (typeof navigator.share === 'function') acts.push(btn('Share…', 'btn', () => { navigator.share({ url: res.link }).catch(() => {}); }));
        const open = mk('a', 'btn', `Open in ${label}`); open.href = res.link; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.setAttribute('aria-label', `Open in ${label} (opens a new tab)`); open.title = 'Opens a new tab'; acts.push(open); // it says it opens a new tab (SHOULD 4)
    } else {
        f.body.append(mk('p', null, 'Shared. Open Settings to see it.'));
    }
    acts.push(btn('Stop sharing', 'btn', () => stopOne(f, res.id)));
    acts.push(btn('Done', 'btn', close));
    f.acts.replaceChildren(...acts);
    f.acts.querySelector('button')?.focus();
}

// sharesList is a file's live shares, each with its link (read again from Dropbox) and Stop sharing.
function sharesList(live, f) {
    const ul = mk('ul', 'dropbox-share-list');
    for (const s of live) {
        const li = mk('li');
        const exp = s.expires_at ? new Date(s.expires_at) : null;
        li.append(mk('b', null, String(s.name || 'A copy')), mk('span', 'settings-hint', ` · ${audienceWords[s.audience] || ''}${s.audience === 'people' ? ` (${Number(s.people || 0)})` : ''}${exp && !Number.isNaN(exp.getTime()) ? ' · expires ' + exp.toLocaleDateString() : ''}`));
        if (safeLink(s.link)) { const a = mk('a', null, 'Open in Dropbox'); a.href = s.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.setAttribute('aria-label', `Open ${String(s.name || 'this copy')} in Dropbox (opens a new tab)`); a.title = 'Opens a new tab'; li.append(' ', a); }
        if (s.sign_in_again) li.append(mk('span', 'settings-hint', ' · sign in to Dropbox again to see its link'));
        li.append(' ', btn('Stop sharing', 'btn btn-small', () => stopOne(f, s.id)));
        ul.append(li);
    }
    const wrap = mk('div'); wrap.append(mk('p', null, 'This file is shared through Dropbox:'), ul);
    return wrap;
}

async function stopOne(f, id) {
    sayIt(f.say, '');
    busy(true);
    const res = await call('POST', STOP + encodeURIComponent(String(id)), {});
    if (!f.body.isConnected) return;
    busy(false);
    if (res.status === 200) {
        f.body.replaceChildren(mk('p', null, 'Sharing stopped: the link no longer works and the copy was deleted from Dropbox.'));
        f.acts.replaceChildren(primary('Done', close));
        f.acts.querySelector('button')?.focus();
        return;
    }
    sayIt(f.say, String(await reasonOf(res.body, 'Dropbox did not stop sharing it yet; its link may still work. Try again.')));
}

// signInAgain is an older Dropbox sign-in (it predates sharing): one way on, the existing Reconnect.
function signInAgain(f) {
    f.body.replaceChildren(mk('p', null, 'Dropbox does not allow this sign-in to share. In the Dropbox App Console, the Coral app needs the sharing.write and sharing.read permissions; then sign in to Dropbox again. Your backup keeps running meanwhile.'));
    const go = primary('Sign in again', async () => {
        busy(true);
        const res = await call('POST', '/api/dropbox/connect', {});
        if (!f.body.isConnected) return; // closed (or opened again) meanwhile: this answer is not the dialog's any more
        if (!f.body.isConnected) return;
    busy(false);
        const url = String(res.body.authorize_url || '');
        if (res.status !== 200 || !url.startsWith('https://www.dropbox.com/')) { sayIt(f.say, String(await reasonOf(res.body, "Dropbox sign-in didn't start. Try again from Settings."))); return; }
        window.open(url, '_blank', 'noopener');
        f.body.replaceChildren(mk('p', null, 'Click Allow in the Dropbox tab, then share again.'));
        f.acts.replaceChildren(primary('Done', close));
    });
    f.acts.replaceChildren(btn('Cancel', 'btn', close), go);
    go.focus();
}
