/* Connect to Coral Hub (the cloud connector): Settings > Coral Hub and remote access and the first-launch
 * screen (#3221) share this one implementation. Each renders into a container whose parts
 * carry data-cloud roles (status, code, link, usercode, connect, cancel, disconnect,
 * command-row, command, copy, ask-row (the Connect screen's question), mode-row, max-mode, mode-desc, auto-accept-row,
 * allow-auto-accept, hub-cross-team, hub-operator-row, hub-operator, hub-operator-msg, hub-operator-actions,
 * hub-operator-actions-list); a container may
 * leave any of them out.
 *
 * Talks only to this server's /api/cloud/* routes. Every value from the server is
 * written with textContent / setAttribute, never as HTML, and the verification link
 * is only used if it is an http(s) URL. The server token is never sent to the page. */

import { reasonOf } from './request_json.js';
import { copyText } from './utils.js';
import { isSignedOut } from './overload.js';
import { importOnce } from './import_once.js';
const { morePermsWords, operatorLine, hubAddressLine, linkRowWords, linkedElsewhereText, removeLinkConfirm, capSavedText, LINK_CAPS, spellCode, OFF_TEXT, LEVEL_NOW, HUB_ACCESS_URL, EXPIRED_TEXT, codeExpired, autoAcceptChangedText, severalAccountsText } = await importOnce('./cloud_words.js');
export const { enrolledRetrying, rekeyText, describe } = await importOnce('./cloud_words.js');
const { HUB_RELAUNCH_ON, HUB_RELAUNCH_OFF, HUB_RELAUNCH_WINDOWS, HUB_RELAUNCH_AT_LAUNCH, HUB_RELAUNCH_OFF_AT_LAUNCH, HUB_RELAUNCH_OFF_TOAST_AT_LAUNCH } = await importOnce('./update_words.js'); // a lazy module loads the others through importOnce, so a failed load is retried

const STATUS_URL = '/api/cloud/status';
let settingsQRCloseBound = false;
// 'Let Coral Hub act as the Operator' (#3377): a local-only owner setting. The route answers only
// on this computer (404 through the hub), so the row is shown only when it answers 200.
const HUB_OPERATOR_URL = '/api/system/hub-operator';
 const MODE_HELP = {
    view: 'Read everything: every agent\'s terminal output and chat, all board chat on every team, files, tasks and boards. Nothing can be typed, changed or started from the web.',
    interact: 'Also type into agents that are already running (send text, keys, answer prompts), post on boards, change tasks and notes, and rename or archive agents. Typing can run commands: an agent with shell tools acts on it. It can also change a team\'s working mode.',
    launch: 'Also start, stop, sleep, wake and restart agents (one agent or a whole team), browse folders to choose where, pause boards, delete board messages and boards, and turn on auto-accept. Launching runs code on this computer as you.',
};
// Said when this page is not the dashboard on the computer running Coral (the cloud routes
// answer 403): connecting has to happen there, including over SSH on a headless server (#21557).
 const ELSEWHERE_TEXT = 'Connecting happens on the computer running Coral. Open Coral on that computer and choose Connect.';
 const HEADLESS_TEXT = 'On a server without a screen, run this on it (for example over SSH, as the user Coral runs as):';
 const CONNECT_COMMAND = 'coral cloud connect';
// The command a server with no hub is started with, shown only in the Advanced fold in Settings (#16717).
 const START_COMMAND = 'coral --cloud-url https://app.coralhub.dev';
// In Settings the sentence is short; the commands are in an Advanced fold below it (#16717, #5589).
 const OFF_SHORT = "Only needed to use Coral Hub. Skip it otherwise.";
const ENROLLED = ['connecting', 'connected', 'retrying', 'revoked', 'key_unreadable', 'upgrade_required'];
const LIVE = ['enrolling', 'connecting', 'retrying'];
const PAIRABLE = ['connected', 'retrying'];
const PHONE_LINKED = 'This computer is connected to Coral Hub.';

function post(method, url, body) {
    return fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
    });
}

/** Write a text only when it changed: the poll redraws the panel every few seconds, and rewriting an element's text throws away a selection inside it (the code a person is selecting, #6323). */
function put(el, v) { if (el && el.textContent !== v) el.textContent = v; }

function safeHref(u) {
    try {
        const p = new URL(u);
        return (p.protocol === 'https:' || p.protocol === 'http:') ? p.href : '';
    } catch { return ''; }
}

/** The pairing secret `coral cloud connect` makes (wire format section 3): 16 random bytes, 22 base64url characters. It goes in the link's fragment (a browser never sends that to the Hub) and in the one local Connect call; it is kept in this panel's memory only, never stored or shown (#19970). */
function newPairingSecret() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** One connect panel: `root` holds the data-cloud parts; onState(st) follows every status. */

/* How many Hub links this computer has, as the links list last read them (task #25414). People share a Coral only through a link (a removed link's posts show as "Operator"), so
 * Settings reads the people (GET /api/people, people_settings.js) only when there is one: a Coral nobody shares opens Settings with no new fetch or module. */
let hubLinkCount = null, onHubLinked = null;
function noteHubLinks(count) {
    hubLinkCount = count;
    if (count > 0 && onHubLinked) { const f = onHubLinked; onHubLinked = null; f(); }
    if (count === 0) document.getElementById('settings-people')?.remove(); // the last link removed: nobody shares it now
}
/** Run fn now when this computer has a Hub link, else once the links list shows one. One waiter: the open Settings dialog's. */
export function whenHubLinked(fn) { if (hubLinkCount > 0) fn(); else onHubLinked = fn; }

class CloudPanel {
    constructor(root, onState) {
        this.root = root;
        this.onState = onState || (() => {});
        this.timer = null;
        this.enrolled = undefined; // unknown until the first status: the Operator row is read then
        // The dashboard's confirm dialog (render.js is already loaded in the dashboard; imported
        // here only when needed, so this module stays light). Tests replace it.
        this.confirm = async (title, message, onYes, opts = {}) => (await importOnce('./render.js')).showConfirmModal(title, message, onYes, undefined, { label: opts.label, danger: opts.danger === true });
    }

    part(role) { return this.root.querySelector(`[data-cloud="${role}"]`); }
    /** The plain sentence under the Coral Hub relaunch switch, for the position it is in (#6292): what the Hub's owner can then do to this computer. */
    hubRelaunchWords(box) {
        const t = this.part('hub-relaunch-state');
        if (!t || !box) return;
        t.textContent = this.hubRelaunchNeedsHere ? HUB_RELAUNCH_WINDOWS : box.checked ? (this.hubRelaunchAtLaunch ? HUB_RELAUNCH_AT_LAUNCH : HUB_RELAUNCH_ON) : (this.hubRelaunchAtLaunch ? HUB_RELAUNCH_OFF_AT_LAUNCH : HUB_RELAUNCH_OFF); // Windows: Coral Hub cannot install, whatever the switch says (#7338)
        box.setAttribute('aria-describedby', this.hubRelaunchNeedsHere ? 'settings-cloud-hub-relaunch-desc settings-cloud-hub-relaunch-state' : 'settings-cloud-hub-relaunch-desc settings-cloud-hub-relaunch-state settings-cloud-hub-relaunch-collab');
    }

    say(text) {
        const s = this.part('status');
        put(s, text);
    }

    /** After a failed start the server says how many seconds until Connect may ask again (retry_in_s): "Try again in 27 s" counts down beside the sentence (a plain element that is not a live region, so a
     *  screen reader hears the sentence once, not every second), and Connect is off until it reaches 0. */
    syncRetry(st) {
        clearInterval(this.retryTick);
        const status = this.part('status'), btn = this.part('connect');
        let el = this.root.querySelector('[data-cloud="retry"]');
        const secs = st.state === 'idle' ? Math.max(0, Math.floor(Number(st.retry_in_s) || 0)) : 0;
        if (!secs) { if (el) el.remove(); if (btn) btn.disabled = false; return; }
        if (!el && status) { el = document.createElement('div'); el.dataset.cloud = 'retry'; el.className = (status.className || '') + ' cloud-retry'; el.setAttribute('aria-live', 'off'); status.insertAdjacentElement('afterend', el); }
        const until = Date.now() + secs * 1000;
        const paint = () => {
            const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
            if (el) el.textContent = left ? `Try again in ${left} s` : '';
            if (btn) btn.disabled = left > 0;
            if (!left) { clearInterval(this.retryTick); if (el) el.remove(); }
        };
        paint();
        this.retryTick = setInterval(paint, 1000); // interval-ok: a one-second on-screen countdown (it asks nothing), cleared when it ends, on a redraw and on stop
    }

    // The expired text with the access page as a link (Connect, shown when idle, is the retry).
    sayExpired() {
        const s = this.part('status');
        if (!s) return;
        const a = document.createElement('a');
        a.href = HUB_ACCESS_URL;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = HUB_ACCESS_URL;
        a.dataset.cloud = 'access-link';
        s.replaceChildren(EXPIRED_TEXT, a);
    }

    render(st) {
        // A control the person was on may leave with the state (Connect when the code appears, Cancel when it is approved): focus is put on the one that took its place, never left on a removed button.
        const had = document.activeElement && this.root.contains(document.activeElement) ? document.activeElement : null;
        this.lastSt = st;
        // The first link gone with another still there (#20704): Settings says where the links are and offers to add a Hub, not 'Connect to Coral Hub' as if none were linked.
        const linksOnly = this.hasLinks && st.state === 'idle' && !st.last_error && !st.last_error_code;
        this.say(linksOnly ? linkedElsewhereText(this.linkCount) : describe(st));
        const connectBtn = this.part('connect');
        if (connectBtn) { connectBtn.dataset.firstWords ??= connectBtn.textContent; connectBtn.textContent = this.hasLinks ? 'Add a Hub' : connectBtn.dataset.firstWords; }
        const statusBtn = this.root.id === 'settings-cloud' ? document.querySelector('#settings-pane-network .settings-editions-btn') : null; // the Status group's own way in to the same screen
        if (statusBtn) { statusBtn.dataset.firstWords ??= statusBtn.textContent; statusBtn.textContent = this.hasLinks ? 'Add a Hub…' : statusBtn.dataset.firstWords; }
        const phoneLine = this.root.id === 'settings-cloud' ? document.getElementById('net-phone-line') : null; // Open Coral on your phone (#25097): connected, the pairing QR below is the way; otherwise what is needed first
        if (phoneLine) { const linked = PAIRABLE.includes(st.state); phoneLine.dataset.firstWords ??= phoneLine.textContent; phoneLine.textContent = linked ? PHONE_LINKED : phoneLine.dataset.firstWords; }
        if (codeExpired(st)) this.sayExpired();
        const enrolling = st.state === 'enrolling';
        if (!enrolling) this.pairingSecret = null; // a secret is for one pairing: gone with it
        const code = this.part('code');
        if (code) code.hidden = !enrolling;
        const qrActive = enrolling && !this.qrPaused && this.root.offsetParent !== null;
        if (this.qr) this.qr.render(qrActive ? st : { state: 'idle' });
        if (!qrActive) this.qrGeneration = (this.qrGeneration || 0) + 1;
        else if (!this.qr && !this.qrImport) {
            const own = this.qrGeneration = (this.qrGeneration || 0) + 1;
            this.qrImport = importOnce('./cloud_enrollment_qr.js').then(({ enrollmentQR }) => {
                this.qrImport = null;
                if (own !== this.qrGeneration || this.qrPaused || !this.root.isConnected || this.root.offsetParent === null) return;
                this.qr = enrollmentQR(this.root);
                this.qr.render(this.lastSt);
            }).catch(() => { this.qrImport = null; }); // optional image: the link and code already work
        }
        put(this.part('computer-key'), enrolling ? st.computer_fingerprint || '' : ''); // this computer's key as the browser shows it, to compare; gone with the pairing (#19969)
        const fr = this.part('computer-key-row'); if (fr) fr.hidden = !(enrolling && st.computer_fingerprint);
        if (enrolling) {
            const href = safeHref(st.verification_url);
            const a = this.part('link');
            if (a) {
                put(a, href || st.hub_url); // the text never carries the secret
                if (href) a.setAttribute('href', this.pairingSecret ? href.split('#')[0] + '#p=' + this.pairingSecret : href); else a.removeAttribute('href'); // the link does, like the one `coral cloud connect` prints
            }
            const uc = this.part('usercode');
            put(uc, st.user_code || '');
            put(this.part('usercode-spoken'), st.user_code ? `The code is below: ${spellCode(st.user_code)}.` : ''); // read letter by letter; the visible code is hidden from a screen reader so it is not read twice
        }
        const show = (role, on) => { const el = this.part(role); if (el) el.hidden = !on; };
        // A server with no hub: Settings wraps the commands in an Advanced fold; the Connect dialog shows no commands (#16717).
        const startRow = this.part('command-row');
        if (startRow && st.state === 'off' && this.commandsInRow) {
            this.say(OFF_SHORT);
            const all = `${START_COMMAND}\n${CONNECT_COMMAND}`;
            put(this.part('command'), all);
            this.command = all;
            if (!startRow.parentElement?.matches?.('.cloud-advanced')) {
                const d = document.createElement('details'); d.className = 'cloud-advanced';
                const s = document.createElement('summary'); s.textContent = 'Advanced: terminal commands';
                startRow.before(d); d.append(s, startRow);
            }
            show('command-row', true);
        }
        else { show('command-row', false); if (this.command && this.command.startsWith(START_COMMAND)) this.command = null; }
        show('connect', st.state === 'idle' || st.state === 'revoked');
        if (statusBtn && phoneLine) statusBtn.hidden = PAIRABLE.includes(st.state) || this.part('connect')?.hidden === false; // one Connect on the pane: the phone group's, unless Coral Hub's own is shown
        this.syncRetry(st);
        // While the code is shown: Cancel stops the enrollment (never undoes a connection).
        // A container without a Cancel keeps offering Disconnect, which also stops it.
        const hasCancel = !!this.part('cancel');
        show('cancel', enrolling);
        show('disconnect', ENROLLED.includes(st.state) || (enrolling && !hasCancel));
        show('mode-row', !!st.configured && st.state !== 'enrolling' && st.state !== 'connecting'); // waiting for the approval: only the link, the code and Cancel are on the screen
        const sk = st.secret_key;
        show('rekey-row', !!sk && sk.state === 'refused');
        const rt = this.part('rekey-text');
        put(rt, sk ? rekeyText(sk) : '');
        this.secretKey = sk || null;
        this.last = st;
        let mode = st.max_mode || 'view';
        // The Connect screen's one question, "What may Coral Hub do on this computer?" (ask-row, radios named by data-cloud-mode): before the connection the answer is held here and goes with Connect
        // in the same call (View preselected for an install that never chose, the lowest mode: nobody hands Coral Hub launch rights by pressing Enter, #6370; an install keeps what it saved); once connecting or connected it is the saved cap and a change saves at once.
        const ask = this.part('ask-row');
        // Settings has no radio row: its select is the question before Connect (View preselected), held here and sent with Connect; linked, a change saves at once.
        this.askBySelect = !ask && !!this.part('max-mode');
        this.asking = false;
        if (ask || this.askBySelect) {
            this.asking = st.state === 'idle' || st.state === 'revoked';
            if (this.asking) { if (!this.pick) this.pick = st.max_mode_saved ? mode : 'view'; mode = this.pick; } else this.pick = null;
        }
        if (ask) {
            ask.hidden = !st.configured || st.state === 'off' || st.state === 'enrolling' || st.state === 'connecting'; // waiting for the approval: the answer was given before Connect and went with it, so only the code, the link and Cancel are on the screen (#6323)
            for (const r of ask.querySelectorAll('input[data-cloud-mode]')) r.checked = r.value === mode;
        }
        const sel = this.part('max-mode');
        const unchosen = st.max_mode_saved === false;
        if (sel) {
            // A computer that never chose (max_mode_saved false) is at View until it connects, but the Connect screen offers Launch: Settings says "Not chosen yet" instead of a plain View that contradicts it.
            // Once a choice is saved both show it. The placeholder is an option of its own, taken away as soon as a choice is saved.
            let ph = sel.querySelector('option[data-unchosen]');
            // A computer connected from the command line never chose either (no answer was sent): it is connected, so the words are not "until you connect".
            const linked = st.state !== 'idle' && st.state !== 'off';
            const phText = linked ? 'Not chosen yet (View)' : 'Not chosen yet (View until you connect)';
            const showUnchosen = unchosen && !(this.asking && this.askBySelect); // before Connect the question has an answer (View); the placeholder is for a link that never chose
            if (showUnchosen && !ph) { ph = document.createElement('option'); ph.value = ''; ph.dataset.unchosen = '1'; sel.insertBefore(ph, sel.firstChild); }
            else if (!showUnchosen && ph) ph.remove();
            if (ph) ph.textContent = phText;
            sel.value = showUnchosen ? '' : mode;
        }
        const desc = this.part('mode-desc');
        const full = this.part('mode-full');
        if (full) put(full, MODE_HELP[mode] + ' Coral Hub\'s owner can limit this further for each computer, never raise it.');
        if (desc && this.asking && this.askBySelect) put(desc, 'You can change this later.'); // the levels are in the sentence above the select: no second line saying the chosen one again
        else if (desc) put(desc, unchosen ? (st.state !== 'idle' && st.state !== 'off' ? 'Coral Hub can only view until you choose here.' : 'Chosen when you connect. Until then Coral Hub can only view.') : '');
        // Auto-accept from the hub (#3182): a local kill switch, shown only with Launch (the owner's opt-in),
        // on unless the owner turned it off here. Only changeable on this computer.
        show('auto-accept-row', mode === 'launch');
        const allow = this.part('allow-auto-accept');
        if (allow) allow.checked = this.asking && this.pickAuto !== undefined ? this.pickAuto : this.asking && !st.max_mode_saved ? false : st.allow_hub_auto_accept !== false; // a first choice starts unticked: auto-accept is the person's opt-in (#6370)
        // Who last changed it (#5847, from status allow_hub_auto_accept_changed {by: hub|local, user, at}): a local Off that Coral Hub turned on again is visible to the person at this computer. Nothing is said until it was changed.
        const changed = this.part('auto-accept-changed');
        if (changed) { const t = autoAcceptChangedText(st); changed.textContent = t; show('auto-accept-changed', mode === 'launch' && !!t); }
        // A computer linked before it recorded its owner (#6108): say so, and offer Confirm owner, which waits a minute for the owner's first owner-only request through the Hub.
        const ownerMissing = st.owner_label_missing === true;
        show('owner-row', ownerMissing);
        // Look for the last owner the Hub showed when the owner went missing and every time Settings is opened (the panel outlives the dialog).
        // ... and on a status load more than half a minute after the last look while the dialog stays open (the person may have used Coral Hub meanwhile).
        if (ownerMissing && (ownerMissing !== this.ownerMissing || this.ownerRefresh || Date.now() - (this.ownerSeenAt || 0) > 30000)) { this.ownerSeenAt = Date.now(); this.loadOwnerCandidate(); }
        if (ownerMissing || !this.ownerMissing) this.ownerRefresh = false;
        this.ownerMissing = ownerMissing;
        const confirmed = this.part('owner-confirmed');
        if (confirmed) {
            const at = typeof st.owner_adopted_at === 'string' ? new Date(st.owner_adopted_at) : null;
            confirmed.textContent = at && Number.isFinite(at.getTime()) ? `Owner confirmed ${at.toLocaleString()}.` : '';
            confirmed.hidden = !confirmed.textContent;
        }
        // Token redaction for hub viewers (#3560): on unless the owner turned it off here.
        const redact = this.part('redact-tokens');
        if (redact) redact.checked = st.redact_tokens !== false;
        // Relaunching for an update from the hub (#5280, #5383): on unless the owner turned it off here.
        const hubRelaunch = this.part('hub-relaunch');
        if (hubRelaunch) hubRelaunch.checked = st.hub_relaunch_updates === true; // an explicit true only: the server's default is off
        this.hubRelaunchNeedsHere = st.hub_relaunch_needs_here === true;
        this.hubRelaunchAtLaunch = st.hub_relaunch_updates_at_launch === true; // this Coral was started with --allow-hub-update / CORAL_ALLOW_HUB_UPDATE (#13258): "On (set at launch)", and an off lasts only until the next start
        // Coral Hub's relaunch exists only in a build that has the feature (#7343): without it the switch does nothing, so neither the switch nor its sentence is drawn
        for (const id of ['settings-cloud-hub-relaunch-row', 'settings-cloud-hub-relaunch-state', 'settings-cloud-hub-relaunch-collab']) { const el = this.root.querySelector('#' + id); if (el) el.hidden = st.hub_relaunch_available !== true || (id === 'settings-cloud-hub-relaunch-collab' && st.hub_relaunch_needs_here === true); }
        this.hubRelaunchWords(hubRelaunch);
        // Require a trusted device for Hub actions (#21883): off until the person here turns it on; set by the environment it cannot be turned off here.
        const reqDev = this.part('hub-require-device');
        if (reqDev) { reqDev.checked = st.require_trusted_device === true; reqDev.disabled = st.require_trusted_device_env === true; }
        const reqDevState = this.part('hub-require-device-state');
        if (reqDevState) reqDevState.textContent = st.require_trusted_device_env === true ? 'On because Coral was started with CORAL_REQUIRE_TRUSTED_DEVICE=1.' : st.require_trusted_device === true ? 'On: Hub actions that are not signed by a trusted device are refused. If the last device paired with a code is removed, every Hub action is refused until you turn this off here.' + (st.require_trusted_device_relay_boards > 0 ? ' ' + st.require_trusted_device_relay_boards + (st.require_trusted_device_relay_boards === 1 ? ' board still accepts' : ' boards still accept') + ' messages another Coral relays through the Hub (they arrive as outside text); that is not covered.' : '') : '';
        // While the switch is off, an action sent through Coral Hub rests on trusting the Hub: this screen says so beside the access level, not only behind More (task #23783). Gone while it is on, or held on by the environment.
        const reqDevOff = this.part('hub-require-device-off');
        if (reqDevOff) { reqDevOff.textContent = OFF_REQUIRE_DEVICE_WORDS; reqDevOff.hidden = st.require_trusted_device === true || st.require_trusted_device_env === true; }
        // Cross-team switches from the hub (#5572): the owner may turn a team's messaging and file sharing on or off unless this lock is off (the server reads an unset or unreadable lock as off).
        const hubCrossTeam = this.part('hub-cross-team');
        if (hubCrossTeam) hubCrossTeam.checked = st.hub_cross_team_settings !== false;
        // The Hub link came or went (connect, disconnect, revoke): the server clears the
        // Operator setting with it, so read it again.
        const enrolled = ENROLLED.includes(st.state);
        if (enrolled !== this.enrolled) { this.enrolled = enrolled; this.loadHubOperator(); this.loadLinks(); }
        else if ((enrolled || this.hasLinks || (!this.linksAt && st.state !== 'off')) && Date.now() - (this.linksAt || 0) > 15000) this.loadLinks();
        this.syncMorePerms(st, enrolled);
        const pairVisible = (PAIRABLE.includes(st.state) || this.hasLinks) && !this.qrPaused && this.root.offsetParent !== null;
        if (!pairVisible) this.browserPair?.stop();
        else if (this.browserPair) this.browserPair.resume();
        else if (!this.browserPairImport) {
            this.browserPairImport = importOnce('./cloud_pair_browser.js').then(({ pairBrowser }) => {
                this.browserPairImport = null;
                if (this.qrPaused || !this.root.isConnected || this.root.offsetParent === null || !(PAIRABLE.includes(this.lastSt?.state) || this.hasLinks)) return;
                this.browserPair = pairBrowser(this.root);
                this.browserPair.resume();
            }).catch(() => { this.browserPairImport = null; });
        }
        document.dispatchEvent(new CustomEvent('coral-cloud-state', { detail: { state: st.state } })); // the setup code is offered while a link is being made (setup_code_setting.js)
        this.restoreFocus(had, st);
        this.onState(st);
    }

    /** The closed "More Coral Hub permissions" (shown once the computer is linked: before that the switches do nothing): its summary names the permissive switches that are on and marks a protective one that is off;
     *  the Operator's state is also said on the status area, outside the disclosure (Security's #6559). */
    syncMorePerms(st, linked) {
        const box = this.part('more-perms');
        if (!box) return;
        this.lastStatus = st;
        box.hidden = !linked;
        const sum = this.part('more-perms-summary');
        if (sum) {
            const w = morePermsWords(st, this.operatorOn === undefined ? null : this.operatorOn);
            const warn = sum.querySelector('.settings-cloud-warn');
            if (sum.dataset.text !== w.text + '|' + w.warn) {
                sum.dataset.text = w.text + '|' + w.warn;
                sum.replaceChildren(w.text);
                if (w.warn) { const m = document.createElement('span'); m.className = 'settings-cloud-warn'; const i = document.createElement('span'); i.className = 'material-icons'; i.setAttribute('aria-hidden', 'true'); i.textContent = 'warning'; m.append(i, ' ' + w.warn); sum.append(m); }
            } else if (warn === null && w.warn) { /* unchanged */ }
        }
        const addr = this.part('address-line');
        if (addr) { const t = linked ? hubAddressLine(st) : ''; put(addr, t); addr.hidden = !t; }
        const line = this.part('operator-line');
        // Linked: the Operator's state, as it is. Not linked: only an opt-out that outlives the link is said, so it stays visible (Security's #6629 LOW 4).
        if (line) { const on = this.operatorOn === undefined ? null : this.operatorOn; const t = linked ? operatorLine(on) : (on === false ? operatorLine(false) : ''); put(line, t); line.hidden = !t; }
    }

    // Hub links (#20346): the list, a cap per link and Remove with its confirm. Everything a Hub supplied is set as text; the calls go to this computer only.
    async loadLinks() {
        const box = this.part('links');
        const list = this.part('links-list');
        if (!box || !list) return;
        this.linksAt = Date.now();
        let links = [];
        try {
            const r = await fetch('/api/cloud/links');
            if (r.ok) { const d = await r.json(); if (Array.isArray(d.links)) links = d.links; }
        } catch (_) { /* the list stays as it was */ return; }
        this.drawLinks(links);
    }

    drawLinks(links) {
        noteHubLinks(links.filter(l => linkRowWords(l).id).length);
        const box = this.part('links');
        const list = this.part('links-list');
        const say = this.part('links-say');
        box.hidden = links.length === 0;
        const count = links.filter(l => linkRowWords(l).id).length, before = this.linkCount || 0;
        this.hasLinks = count > 0; this.linkCount = count;
        if (before !== count && this.lastSt) this.render(this.lastSt);
        list.replaceChildren();
        for (const l of links) {
            const w = linkRowWords(l);
            if (!w.id) continue;
            const li = document.createElement('li');
            li.className = 'settings-cloud-link';
            li.dataset.link = w.id;
            const name = document.createElement('div');
            name.className = 'settings-cloud-link-name';
            name.textContent = (w.label ? w.label + ' · ' : '') + (w.origin || 'a Hub') + ' · ' + w.state;
            li.append(name);
            const sel = document.createElement('select');
            sel.setAttribute('aria-label', 'What ' + (w.origin || 'this Hub') + ' may do');
            for (const m of LINK_CAPS) { const o = document.createElement('option'); o.value = m; o.textContent = LEVEL_NOW[m]; if (m === w.cap) o.selected = true; sel.append(o); }
            sel.disabled = w.removing;
            sel.addEventListener('change', async () => {
                const mode = sel.value;
                try {
                    const r = await fetch('/api/cloud/links/' + encodeURIComponent(w.id) + '/cap', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
                    if (say) say.textContent = r.ok ? capSavedText(l, mode) : 'Could not change what this Hub may do.';
                } catch (_) { if (say) say.textContent = 'Could not change what this Hub may do.'; }
                this.loadLinks();
            });
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'btn btn-small';
            rm.textContent = 'Remove';
            rm.disabled = w.removing;
            rm.addEventListener('click', () => this.confirmRemoveLink(li, l, w, rm, say));
            li.append(sel, rm);
            list.append(li);
        }
    }

    confirmRemoveLink(li, l, w, rm, say) {
        rm.hidden = true;
        const ask = document.createElement('div');
        ask.className = 'settings-cloud-link-confirm';
        ask.setAttribute('role', 'group');
        const q = document.createElement('span');
        q.textContent = removeLinkConfirm(l) + ' ';
        const yes = document.createElement('button');
        yes.type = 'button'; yes.className = 'btn btn-small'; yes.textContent = 'Remove';
        const no = document.createElement('button');
        no.type = 'button'; no.className = 'btn btn-small'; no.textContent = 'Keep';
        no.addEventListener('click', () => { ask.remove(); rm.hidden = false; rm.focus(); });
        yes.addEventListener('click', async () => {
            yes.disabled = no.disabled = true;
            try {
                const r = await fetch('/api/cloud/links/' + encodeURIComponent(w.id), { method: 'DELETE' });
                const d = r.ok || r.status === 202 ? await r.json().catch(() => ({})) : null;
                if (say) say.textContent = d === null ? 'Could not remove this link.' : (typeof d.message === 'string' ? d.message : 'Removed.');
            } catch (_) { if (say) say.textContent = 'Could not remove this link.'; }
            this.loadLinks();
        });
        ask.append(q, yes, no);
        li.append(ask);
        no.focus();
    }

    /** After a state change: when focus was inside the panel and its control has gone, it goes to the control that took its place. */
    restoreFocus(had, st) {
        if (!had || !this.root.contains(had)) return;
        if (had.isConnected && !had.closest('[hidden]') && had.getClientRects().length) return;
        const order = st.state === 'enrolling' ? ['cancel', 'disconnect'] : ENROLLED.includes(st.state) ? ['disconnect'] : ['connect'];
        for (const role of order) { const el = this.part(role); if (el && !el.hidden) { el.focus(); return; } }
    }

    // Confirm owner (#6108): the one account the Hub named as the owner in the last hour is shown, so the person knows who it will trust; pressing the button arms the adoption for a minute, and
    // the first owner-only page the owner opens through Coral Hub in that minute is recorded as the owner. Status is polled until the owner is confirmed or the minute ends.
    async loadOwnerCandidate() {
        const cand = this.part('owner-candidate');
        const say = this.part('owner-status');
        if (!cand) return;
        if (say) say.textContent = '';
        // Opening Settings can look twice (the pane's announce and the settings fill both load the status): the line keeps what it shows until an answer replaces it, and only the latest look's answer is drawn (a blank line between two looks was a flicker, task #23247).
        const look = this.ownerLook = (this.ownerLook || 0) + 1;
        try {
            const r = await fetch('/api/cloud/owner-label');
            if (!r.ok || look !== this.ownerLook) return;
            const d = await r.json();
            if (look !== this.ownerLook) return;
            cand.hidden = true;
            const host = typeof d.hub === 'string' ? d.hub : '';
            if (typeof d.candidate === 'string' && /^hub-user-[0-9a-f]{8}$/.test(d.candidate)) {
                const seen = Date.parse(d.candidate_seen_at);
                const ago = Number.isFinite(seen) ? `, seen ${Math.max(0, Math.round((Date.now() - seen) / 60000))} min ago` : '';
                cand.textContent = `The last owner Coral Hub showed was ${d.candidate}${host ? ` (${host})` : ''}${ago}. Confirm owner trusts the account that opens an owner-only page next.`;
                cand.hidden = false;
            } else if (d.several === true) { cand.textContent = severalAccountsText(d.retry_after); cand.hidden = false;
            } else if (host) { cand.textContent = `Confirm owner trusts the account that opens an owner-only page next through ${host}.`; cand.hidden = false; }
        } catch { /* the row keeps its text */ }
    }

    async confirmOwner() {
        const say = this.part('owner-status');
        const btn = this.part('owner-record');
        if (btn) btn.disabled = true;
        const fail = text => { if (say) say.textContent = text; if (btn) btn.disabled = false; };
        let reply = null;
        try {
            const r = await fetch('/api/cloud/owner-label/arm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            if (r.status === 429) return fail('Pressed a few times already. Try again later, or link this computer again.');
            if (r.status === 409) {
                const body = await r.json().catch(() => null);
                if (body && body.code === 'several_hub_users') return fail(severalAccountsText(body.retry_after));
            }
            if (!r.ok) return fail(r.status === 409 ? 'Coral Hub is not connected right now, or the owner is already recorded.' : 'Could not start. Link this computer again instead.');
            reply = await r.json();
        } catch { return fail('Could not start. Link this computer again instead.'); }
        const until = Date.parse(reply && reply.armed_until);
        const tick = async () => {
            if (isSignedOut()) return; /* a signed-out page makes no /api request (#12444) */
            const left = Number.isFinite(until) ? Math.round((until - Date.now()) / 1000) : 0;
            await this.load();
            if (!this.ownerMissing) { if (say) say.textContent = ''; if (btn) btn.disabled = false; return; }
            if (left <= 0) return fail('Time is up. Press Confirm owner and open an owner-only page through Coral Hub within a minute.');
            if (say) say.textContent = `Now open Artifacts or Saved through Coral Hub, as the owner (${left} s left).`;
            this.ownerTimer = setTimeout(tick, 2000);
        };
        clearTimeout(this.ownerTimer);
        if (say) say.textContent = 'Now open Artifacts or Saved through Coral Hub, as the owner (60 s left).';
        this.ownerTimer = setTimeout(tick, 2000);
    }

    // 'Don't let Coral Hub act as the Operator' (#3404, an opt-out). Only this computer's own
    // answer carries 'linked' (through the hub the route answers read-only, without it), so
    // the row shows only here, while a Hub link exists or the opt-out is on (it outlives the link).
    async loadHubOperator() {
        const row = this.part('hub-operator-row');
        if (!row) return;
        let s = null;
        try {
            const r = await fetch(HUB_OPERATOR_URL);
            if (r.ok) s = await r.json();
        } catch { /* hidden */ }
        const local = !!s && typeof s.linked === 'boolean';
        const disabled = !!s && !!s.disabled;
        row.hidden = !local || !(s.linked || disabled);
        const box = this.part('hub-operator');
        if (local && box) box.checked = !disabled; // the switch says "Let Coral Hub act as the Operator": on is the default, the opt-out is off (the stored setting is still "disabled")
        this.operatorOn = local && row && !row.hidden ? !disabled : null;
        if (this.lastStatus) this.syncMorePerms(this.lastStatus, ENROLLED.includes(this.lastStatus.state));
        this.showHubOperatorActions(local ? s.recent_actions : null);
        this.sayHubOperator('');
    }

    // The newest board writes made through Coral Hub: as the Operator, as a Coral Hub user's chat post, or from a hub
    // that sent no Hub user (method, path, board, Hub user, status).
    // All text, never HTML: these come from requests made through the hub.
    showHubOperatorActions(actions) {
        const box = this.part('hub-operator-actions');
        if (!box) return;
        box.hidden = !Array.isArray(actions);
        box.onclick = () => importOnce('./computer_status.js').then(m => m.showHubActions());
    }

    sayHubOperator(text) {
        const m = this.part('hub-operator-msg');
        if (m) { m.textContent = text; m.hidden = !text; }
    }

    async setHubOperator(disabled) {
        const box = this.part('hub-operator');
        try {
            const r = await post('PUT', HUB_OPERATOR_URL, { disabled });
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Request failed');
            const s = await r.json();
            const nowDisabled = s.disabled !== undefined ? !!s.disabled : !s.enabled;
            if (box) box.checked = !nowDisabled;
            this.operatorOn = !nowDisabled;
            if (this.lastStatus) this.syncMorePerms(this.lastStatus, ENROLLED.includes(this.lastStatus.state));
            this.sayHubOperator('');
            this.saved(nowDisabled ? 'Saved. Coral Hub may not act as the Operator.' : 'Saved. Coral Hub may act as the Operator.');
        } catch (e) {
            if (box) box.checked = disabled; // put back: the checkbox says "let", so it was on when the opt-out (disabled) was off
            this.sayHubOperator('Not saved: ' + (e.message || 'request failed'));
        }
    }

    async load() {
        try {
            const r = await fetch(STATUS_URL);
            if (r.status === 403) { this.elsewhere(await r.json().catch(() => null)); return; }
            if (!r.ok) throw new Error(String(r.status));
            const st = await r.json();
            this.render(st);
            this.schedule(st);
        } catch {
            this.say('Could not read the connector status.');
            this.onState(null);
        }
    }

    // Owner-only refusal: keep the local browser path and offer the existing SSH flow (#21557).
    elsewhere(body) {
        this.qrGeneration = (this.qrGeneration || 0) + 1; this.qr?.stop(); this.browserPair?.stop();
        this.say(`${ELSEWHERE_TEXT} ${HEADLESS_TEXT}`);
        for (const role of ['code', 'connect', 'cancel', 'disconnect', 'mode-row', 'ask-row', 'auto-accept-row']) { const el = this.part(role); if (el) el.hidden = true; }
        const row = this.part('command-row');
        // Settings may previously have tucked this row into a closed Advanced fold.
        const fold = row?.parentElement;
        if (fold?.matches('.cloud-advanced')) { fold.before(row); fold.remove(); }
        if (row) row.hidden = false;
        put(this.part('command'), CONNECT_COMMAND);
        this.command = CONNECT_COMMAND;
        this.onState({ state: 'elsewhere' });
    }

    // Poll while something is changing and the panel is on screen.
    schedule(st) {
        clearTimeout(this.timer);
        // loading (#3285): the connector is still reading its stored enrollment, so an
        // enrolled server can look idle for a moment.
        if ((LIVE.includes(st.state) || st.loading) && this.root.offsetParent !== null && !isSignedOut()) {
            this.timer = setTimeout(() => this.load(), 3000);
        }
    }

    /** What a switch or the level said it did, once, politely: "Saved. ..." for a minute of screen time, then gone. A refusal is an alert and the control goes back to what the computer has. */
    saved(text) {
        const el = this.part('saved');
        if (!el) return;
        this.part('error')?.setAttribute('hidden', '');
        put(el, text); // the region stays in the page and only its words change: a live region that is shown with its text in one turn is usually not read
        clearTimeout(this.savedTimer);
        if (text) this.savedTimer = setTimeout(() => put(el, ''), 6000); // timeout-ok: the note leaves the screen by itself
    }

    refused(text) {
        const el = this.part('error');
        if (!el) { this.say(text); return; }
        put(this.part('saved'), '');
        put(el, text); el.hidden = !text;
    }

    async act(method, url, body, savedText) {
        const r = await post(method, url, body);
        if (r.ok) { this.render(await r.json()); this.schedule(await (await fetch(STATUS_URL)).json()); if (savedText) this.saved(savedText); return; }
        if (r.status === 403) { this.elsewhere(await r.json().catch(() => null)); return; }
        let msg = 'Request failed';
        try { msg = (await r.json()).error || msg; } catch { /* keep default */ }
        if (savedText !== undefined) { this.refused(`Not saved: ${msg}`); await this.load(); return; } // a setting: say it as an alert and show what the computer really has
        this.say(msg);
    }

    // Replace a refused secret key (#3698), after a confirmation that lists what is discarded.
    async rekey() {
        if (!this.secretKey) return;
        const go = async (leaveShared) => {
            const r = await post('POST', '/api/cloud/rekey', leaveShared ? { confirm: true, leave_shared: true } : { confirm: true });
            let out = null;
            try { out = await r.json(); } catch { /* below */ }
            if (r.status === 409 && out && out.code === 'still_shared' && !leaveShared) { // files shared through Dropbox (#14944): a confirm, never a refusal
                await this.confirm('Files are still shared through Dropbox', String(await reasonOf(out, '')) + ' Replace the key anyway and leave them shared?', () => go(true), { label: 'Replace key and leave them shared', danger: true });
                return;
            }
            if (r.ok && out && out.status) {
                this.render(out.status);
                this.say('The secret key was replaced. ' + (out.discarded_hub_enrollment ? 'Connect to Coral Hub again. ' : '') +
                    (out.discarded_remote_server_keys ? "Enter the remote computers' API keys again." : ''));
                return;
            }
            if (r.status === 403) { this.elsewhere(out); return; }
            this.say((out && out.error) || 'The secret key could not be replaced');
        };
        await this.confirm('Replace the secret key', rekeyText(this.secretKey) + ' This cannot be undone.', () => go(false), { label: 'Replace key', danger: true });
    }

    bind() {
        if (this.root.dataset.cloudBound) return;
        this.root.dataset.cloudBound = '1';
        // With the question on screen the answer goes in the Connect call itself (the server saves it before the enrollment starts).
        this.part('connect')?.addEventListener('click', () => {
            const ask = this.part('ask-row'), allow = this.part('allow-auto-accept');
            const answer = ((ask && !ask.hidden) || this.askBySelect) && this.pick ? { mode: this.pick, ...(this.pick === 'launch' && allow ? { allow_auto_accept: allow.checked } : {}) } : undefined;
            this.pickAuto = undefined;
            this.pairingSecret = newPairingSecret(); // the same secret `coral cloud connect` makes, in the link and in this one call
            this.act('POST', '/api/cloud/connect', { ...(answer || {}), pairing_secret: this.pairingSecret });
        });
        this.part('ask-row')?.addEventListener('change', e => {
            const r = e.target && e.target.closest && e.target.closest('input[data-cloud-mode]');
            if (!r) return;
            if (this.asking) { this.pick = r.value; if (this.last) this.render(this.last); } else this.act('PUT', '/api/cloud/max-mode', { mode: r.value });
        });
        this.part('disconnect')?.addEventListener('click', () => this.act('POST', '/api/cloud/disconnect'));
        this.part('cancel')?.addEventListener('click', () => this.cancel());
        this.part('rekey')?.addEventListener('click', () => this.rekey());
        this.part('copy')?.addEventListener('click', async () => {
            const btn = this.part('copy');
            const ok = await copyText(this.command || CONNECT_COMMAND);
            btn.textContent = ok ? 'Copied' : 'Copy failed';
            setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
        });
        this.part('copy-code')?.addEventListener('click', async () => {
            const btn = this.part('copy-code'), code = this.part('usercode'), said = this.part('copy-code-said');
            const ok = await copyText((code && code.textContent) || ''); // the code exactly as shown
            const icon = btn.querySelector('.material-icons');
            if (icon) icon.textContent = ok ? 'check' : 'error_outline';
            btn.setAttribute('aria-label', ok ? 'Copied' : 'Copy failed');
            put(said, ok ? 'Code copied' : 'Could not copy the code');
            clearTimeout(this.copyCodeTimer);
            this.copyCodeTimer = setTimeout(() => { if (icon) icon.textContent = 'content_copy'; btn.setAttribute('aria-label', 'Copy code'); put(said, ''); }, 1500);
        });
        this.part('max-mode')?.addEventListener('change', (e) => {
            if (!e.target.value) return;
            if (this.asking && this.askBySelect) { this.pick = e.target.value; if (this.last) this.render(this.last); return; } // before Connect: held, and sent with it
            this.act('PUT', '/api/cloud/max-mode', { mode: e.target.value }, `Saved. Coral Hub may now: ${LEVEL_NOW[e.target.value] || e.target.value}.`);
        }); // the "Not chosen yet" placeholder saves nothing
        this.part('allow-auto-accept')?.addEventListener('change', (e) => {
            if (this.asking) { this.pickAuto = e.target.checked; return; } // held until Connect, which sends it
            this.act('PUT', '/api/cloud/allow-auto-accept', { allow: e.target.checked }, e.target.checked ? 'Saved. Allow Hub auto-accept is on.' : 'Saved. Coral Hub cannot turn on auto-accept. Agents already running keep the mode they have until their next restart; a keep-Full-access choice the hub made has ended.');
        });
        this.part('owner-record')?.addEventListener('click', () => this.confirmOwner());
        this.part('redact-tokens')?.addEventListener('change', (e) => this.act('PUT', '/api/cloud/redact-tokens', { redact: e.target.checked }, e.target.checked ? 'Saved. Tokens are hidden from view-only hub users.' : 'Saved. Tokens are visible to view-only hub users.'));
        this.part('hub-relaunch')?.addEventListener('change', (e) => { this.hubRelaunchWords(e.target); this.act('PUT', '/api/cloud/hub-relaunch', { allow: e.target.checked }, e.target.checked ? 'Saved. Coral Hub may relaunch Coral to install updates.' : (this.hubRelaunchAtLaunch ? HUB_RELAUNCH_OFF_TOAST_AT_LAUNCH : 'Saved. Coral Hub may not relaunch Coral.')); });
        this.part('hub-require-device')?.addEventListener('change', (e) => this.act('PUT', '/api/cloud/hub-require-trusted-device', { require: e.target.checked }, e.target.checked ? 'Saved. Hub actions now need a trusted device.' : 'Saved. Hub actions no longer need a trusted device.'));
        this.part('hub-cross-team')?.addEventListener('change', (e) => this.act('PUT', '/api/cloud/hub-cross-team', { allow: e.target.checked }, e.target.checked ? 'Saved. Coral Hub may change cross-team settings.' : 'Saved. Coral Hub may not change cross-team settings.'));
        this.part('hub-operator')?.addEventListener('change', (e) => this.setHubOperator(!e.target.checked)); // the checkbox is "let", the stored setting is "disabled": the opposite
    }

    // Cancel an enrollment in progress (#3285).
    async cancel() {
        const r = await post('POST', '/api/cloud/connect/cancel');
        if (r.ok) { await this.load(); return; }
        if (r.status === 403) { this.elsewhere(await r.json().catch(() => null)); return; }
        let msg = 'Request failed';
        try { msg = (await r.json()).error || msg; } catch { /* keep default */ }
        this.say(msg);
    }

    stop() { this.qrPaused = true; this.qrGeneration = (this.qrGeneration || 0) + 1; this.qr?.stop(); this.browserPair?.stop(); clearTimeout(this.timer); clearTimeout(this.ownerTimer); clearInterval(this.retryTick); }
}

/** Mount the connect flow in `root` and load its status. Returns the panel (load(), stop()). */
export function mountCloudConnect(root, { onState } = {}) {
    if (!root) return null;
    if (root._cloudPanel) { root._cloudPanel.qrPaused = false; root._cloudPanel.onState = onState || root._cloudPanel.onState; root._cloudPanel.load(); return root._cloudPanel; }
    const p = new CloudPanel(root, onState);
    root._cloudPanel = p;
    p.bind();
    p.load();
    return p;
}

const OFF_REQUIRE_DEVICE_WORDS = 'Hub actions are trusted without a device signature.';
// Settings > Coral Hub and remote access.
export function initCloudConnect() {
    const root = document.getElementById('settings-cloud');
    if (root && !settingsQRCloseBound) {
        document.addEventListener('coral:settings-closed', () => document.getElementById('settings-cloud')?._cloudPanel?.stop());
        document.addEventListener('coral-settings-group', e => {
            const panel = document.getElementById('settings-cloud')?._cloudPanel;
            if (e.detail?.id !== document.getElementById('settings-pane-network')?.dataset.group) { panel?.stop(); return; }
            // Settings announces its pane before showing the dialog. Read a
            // waiting enrollment once that synchronous open has finished.
            queueMicrotask(() => { if ((panel?.lastSt?.state === 'enrolling' || ENROLLED.includes(panel?.lastSt?.state)) && panel.root.offsetParent !== null) loadCloudStatus().catch(() => {}); });
        });
        settingsQRCloseBound = true;
    }
    if (root && !root._cloudPanel) { const p = new CloudPanel(root); p.commandsInRow = true; root._cloudPanel = p; p.bind(); }
}

export async function loadCloudStatus() {
    const root = document.getElementById('settings-cloud');
    if (!root) return;
    if (!root._cloudPanel) initCloudConnect();
    root._cloudPanel.qrPaused = false;
    root._cloudPanel.ownerRefresh = true; // Settings was opened: look for the last owner the Hub showed again (the panel outlives the dialog, #6108)
    await root._cloudPanel.load();
}
