/* The browser password, dashboard side (#3948): the building blocks both screens share (a password field with Show/Hide that
 * password managers understand, the advisory strength meter, one JSON POST helper) and the one-time "Set a password for Coral"
 * prompt, shown to a signed-in browser while no password is set. The API is #3949's: GET /api/system/auth-status, POST
 * /api/auth/password/set. A password is any non-empty text (password_rules.js); nothing here ever trims, rejects or logs one. */

import { showToast } from './utils.js';
import { postJson } from './api.js';
import { importOnce } from './import_once.js';
import { pollEvery } from './overload.js';
import { el } from './dom_el.js';

// The pure rules are a lazy module of their own (a lazily loaded module may only statically import startup modules).
const { passwordProblem, strengthOf } = await importOnce('./password_rules.js');


// sendJson and postJson live in api.js now (a startup module); they are re-exported here for the modules that destructure them from this one.
export { sendJson, postJson } from './api.js';


/** A labelled password input with a Show/Hide button. `autocomplete` is what tells a password manager to save or fill. */
export function passwordField({ id, label, autocomplete, name }) {
    const wrap = el('div', 'pw-field'); // a div: the Show button sits beside the label, not inside it, so the field's name is its label's words (#7282)
    const lab = el('label', 'pw-label', label); lab.htmlFor = id;
    wrap.append(lab);
    const row = el('span', 'pw-input-row');
    const input = el('input', 'field pw-input');
    input.type = 'password'; input.id = id; input.name = name || id; input.autocomplete = autocomplete;
    input.spellcheck = false; input.autocapitalize = 'off'; input.setAttribute('autocorrect', 'off');
    const toggle = el('button', 'pw-toggle', 'Show');
    toggle.type = 'button'; toggle.setAttribute('aria-pressed', 'false'); toggle.setAttribute('aria-label', `Show ${label.toLowerCase()}`);
    toggle.addEventListener('click', () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggle.textContent = show ? 'Hide' : 'Show';
        toggle.setAttribute('aria-pressed', String(show));
        toggle.setAttribute('aria-label', `${show ? 'Hide' : 'Show'} ${label.toLowerCase()}`);
    });
    row.append(input, toggle);
    wrap.append(row);
    return { root: wrap, input };
}

/** The username a password manager files the password under. Hidden: Coral has no user names. */
export function usernameStub() {
    const i = el('input'); i.type = 'text'; i.name = 'username'; i.autocomplete = 'username'; i.value = 'coral'; i.hidden = true;
    i.setAttribute('aria-hidden', 'true'); i.tabIndex = -1; i.readOnly = true;
    return i;
}

/** The strength meter and its words: advice only, it never disables a button. Returns {root, update(password)}. */
export function strengthMeter(id) {
    const root = el('div', 'pw-strength');
    const bar = el('div', 'pw-meter'); bar.setAttribute('role', 'img'); const fill = el('i'); bar.append(fill);
    const text = el('p', 'pw-hint'); text.id = id; text.setAttribute('aria-live', 'polite');
    root.append(bar, text);
    root.hidden = true; root.setAttribute('aria-hidden', 'true');
    return {
        root,
        update(password) {
            const s = strengthOf(password);
            root.hidden = !password; root.toggleAttribute('aria-hidden', !password);
            root.setAttribute('data-level', s.level);
            fill.style.width = `${s.pct}%`;
            bar.setAttribute('aria-label', s.label ? `Strength: ${s.label.replace('.', '')}` : 'Strength');
            text.textContent = '';
            if (s.label) { text.append(el('b', '', s.label)); if (s.hint) text.append(` ${s.hint}`); }
        },
    };
}

/** What a failed password request says: the server's own text, with the wait for a 429. */
export function errorText(res, fallback) {
    if (res.status === 429) return res.data.error || 'Too many attempts. Try again later.';
    return (res.data && res.data.error) || fallback;
}

// ── The one-time prompt ──────────────────────────────────────────────────────────────────────────────


/** GET /api/system/auth-status, or null when it cannot be read. */
async function authStatus(fresh = false) {
    const { readAuthStatus } = await importOnce('./auth_status_read.js');
    return readAuthStatus({ fresh });
}

/** Ask a signed-in browser to set a password when none is set. There is no way past it: a password is always created (the Operator, #11892). */
export async function maybePromptSetPassword({ reuse = false } = {}) {
    if (document.getElementById('set-password-modal')) return;
    const st = await authStatus(!reuse);
    if (!st || st.authenticated === false || st.password_set !== false) return;
    showSetPasswordModal({ required: true });
}

const coarse = () => window.matchMedia?.('(pointer: coarse)').matches; // a touch screen: no search box takes the focus (its keyboard covers the page)

/** Home's first control by keyboard: its New agent card, else the agent search box (a phone's too), else the menu button or the current top tab. */
function pageControl() {
    if (coarse()) { // a touch screen: the page's heading, not a box whose focus raises the on-screen keyboard (#10281)
        const h = ['#welcome-screen h1', '#mobile-session-list h2', '#mobile-agent-list h2', '.main-content h1'].map(sel => [...document.querySelectorAll(sel)].find(x => x.getClientRects().length > 0)).find(Boolean);
        if (h) { h.tabIndex = -1; return h; }
    }
    for (const sel of ['#welcome-screen .welcome-launch[data-arg="agent"]', ...(coarse() ? [] : ['#agent-search-input', '#mobile-agent-list .mobile-search-input']), '#top-menu-btn', '.top-nav-tab.active']) {
        const e = [...document.querySelectorAll(sel)].find(x => x.getClientRects().length > 0);
        if (e) return e;
    }
    return null;
}

/** `required`: the first-run prompt, which has no way past it (a password is always created, #11892). Opened from Settings or the sign-in bar it has a Cancel and Escape, because the person chose to open it. */
export function showSetPasswordModal({ required = false } = {}) {
    const existing = document.getElementById('set-password-modal'); // two callers can race (startup, Settings): one prompt
    if (existing) return existing;
    const opener = document.activeElement;
    const modal = el('div', 'modal'); modal.id = 'set-password-modal';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'set-password-title');
    const content = el('div', 'modal-content dlg-confirm');
    const head = el('div', 'modal-header'); const title = el('h3', '', 'Protect Coral with a password'); title.id = 'set-password-title'; head.append(title);
    const body = el('div', 'modal-body');
    // One wording for everyone (a new install and an upgrade alike): what the password is for and where to change it (#17695; the web sign-in page, auth_page.go, keeps its own words: a browser there cannot reach Settings). The server has no first-run marker, and nobody needs "nothing changed here" (#6010).
    body.append(el('p', 'pw-lead', 'Agents run commands on this computer, so a browser needs a password to open Coral. Change it in Settings, Security.')); // why it asks, not only what it does (the v2.1.31 walk: 'no reason given', #25086)
    if (required) body.append(el('p', 'pw-lead pw-required', 'Set one to start.')); // no Cancel here, so the dialog says what to do (#16594, #25086)
    const form = el('form', 'pw-form'); form.autocomplete = 'on'; form.id = 'set-password-form';
    const pw = passwordField({ id: 'set-password-new', label: 'Password', autocomplete: 'new-password', name: 'new-password' });
    pw.input.setAttribute('aria-describedby', 'set-password-strength');
    const meter = strengthMeter('set-password-strength');
    const confirm = passwordField({ id: 'set-password-confirm', label: 'Confirm password', autocomplete: 'new-password', name: 'confirm-password' });
    const err = el('p', 'pw-error'); err.id = 'set-password-error'; err.setAttribute('role', 'alert'); err.hidden = true;
    form.append(usernameStub(), pw.root, confirm.root, meter.root, err); // the advice sits under both fields: its reserved room is no gap between them (#11304)
    const failed = el('p', 'pw-note', 'If this keeps failing, see the password recovery documentation below.'); failed.id = 'set-password-failed'; failed.hidden = true;
    const help = el('a', 'pw-note tb-learn', 'Forgot password');
    help.href = '/static/password-reset.html'; help.target = '_blank'; help.rel = 'noopener';
    help.hidden = required; // the first run has no password to forget: the link comes with the note below when a save fails, as the sign-in page hides it before one exists (#17169, #25086)
    body.append(form, failed, help);
    const foot = el('div', 'modal-actions modal-footer');
    const save = el('button', 'btn btn-primary', 'Set password'); save.type = 'submit'; save.setAttribute('form', 'set-password-form'); save.id = 'set-password-save';
    let cancel = null; if (!required) { cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button'; cancel.id = 'set-password-cancel'; }
    foot.append(...(cancel ? [cancel] : []), save);
    content.append(head, body, foot); modal.append(content);
    document.body.append(modal);

    // The prompt can outlive the question: a password set in another browser while this page stays open (the Coral app keeps its page
    // between uses) must not leave the prompt up. Ask the server again when the page is looked at again, and every few seconds meanwhile.
    let recheckTimer = null;
    const recheck = async () => {
        if (!modal.isConnected) return;
        const st = await authStatus(true);
        if (!modal.isConnected || !st || st.password_set !== true) return;
        close();
        showToast('A password is already set. Change it in Settings, Security.');
        document.dispatchEvent(new CustomEvent('coral:password-changed'));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') recheck(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', recheck);
    recheckTimer = pollEvery(recheck, 5000);
    const close = () => {
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', recheck);
        clearInterval(recheckTimer);
        modal.remove();
        const back = opener && opener !== document.body && opener.focus && opener.isConnected && !(coarse() && opener.matches?.('input:not([type=button],[type=checkbox],[type=submit]),textarea')) ? opener : pageControl(); // a phone's Search agents (the box that had the focus) would raise the keyboard over the result (#10720) // opened at startup there is no opener (the body): the keyboard goes to the page's first control, not nowhere (#10067)
        if (back) back.focus();
        document.dispatchEvent(new CustomEvent('coral:password-prompt-closed'));
    };
    const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!required) close(); return; } // the first-run prompt has no way out but a password (#11892)
        if (e.key !== 'Tab') return;
        const items = [...modal.querySelectorAll('input:not([hidden]), button')].filter(x => !x.disabled);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    pw.input.addEventListener('input', () => meter.update(pw.input.value));
    cancel?.addEventListener('click', close);
    form.addEventListener('submit', async e => {
        e.preventDefault();
        const problem = passwordProblem(pw.input.value, confirm.input.value);
        err.hidden = !problem; err.textContent = problem;
        if (problem) return;
        save.disabled = true; save.textContent = 'Setting…';
        let res;
        try { res = await postJson('/api/auth/password/set', { password: pw.input.value }); }
        catch { res = { ok: false, status: 0, data: { error: 'Could not reach Coral. Try again.' } }; }
        if (res.ok || res.status === 409) {
            close();
            document.dispatchEvent(new CustomEvent('coral:password-changed'));
            showToast((await importOnce('./password_set_text.js')).passwordSetText(res.ok)); // one line on a phone, where a toast is cut at the first (#10720)
            return;
        }
        err.hidden = false; err.textContent = errorText(res, 'Could not set the password.');
        save.disabled = false; save.textContent = 'Retry'; failed.hidden = false; help.hidden = false; // the server's words, a way to try again, and where to go if it keeps failing: no way out (#11892)
    });
    pw.input.focus();
    return modal;
}
