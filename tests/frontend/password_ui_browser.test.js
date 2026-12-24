// The browser-password screens on the dashboard (#3948): the one-time "Set a password" prompt and Settings > Browser sign-in,
// against a stubbed #3949 API. Checks: password-manager fields, Show/Hide, an advisory meter that never blocks, the operator's
// rule (any non-empty password, sent exactly as typed), "Not now" final on this computer only (the server's `local`), 409 and
// 429 replies, the sessions list rendered as text (a hostile User-Agent label), change and sign-out-others, hidden through
// the hub or when not signed in. Run against an isolated dev server.
const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime } = client;
    const ev = async x => { const r = await Runtime.evaluate({ expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Page.navigate({ url: BASE }); await Page.loadEventFired();
        await ev(`new Promise(r => { const w = () => typeof window.selectLiveSession === 'function' ? r() : setTimeout(w, 50); w(); })`);
        const out = await ev(`(async () => {
            const S = window.__coralStatic || '/static/';
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const waitFor = async (cond, what, ms = 4000) => { const end = performance.now() + ms; while (!cond()) { if (performance.now() > end) { await sleep(0); if (cond()) return; throw new Error('timed out: ' + (typeof what === 'function' ? what() : what)); } await sleep(10); } }; // a wall-clock fuse, not a speed check: a page whose main thread stalls for seconds on a loaded shard (its fetch reply is a task of its own) used to trip a 4 s one before the handler under test had run (#18504); a real hang still fails, at 30 s, and the condition gets one more look after the deadline
            const RealFetch = window.fetch;
            const calls = [];
            const trace = [];
            let status = { authenticated: true, method: 'session', password_set: false, local: true };
            let reply = {};       // url -> {status, body, headers}
            let sessions = { sessions: [], recent: [] };
            window.fetch = async (u, o = {}) => {
                const url = String(u);
                if (url.startsWith('/api/system/auth-status')) return new Response(JSON.stringify(status), { status: 200 });
                if (url.startsWith('/api/auth/sessions') && !o.method) return window.__needSignIn ? new Response(JSON.stringify({ error: 'Sign in in this browser first', code: 'password_session_required' }), { status: 403 }) : new Response(JSON.stringify(sessions), { status: 200 });
                if (url === '/api/auth/hub-signin' && !o.method) return new Response(JSON.stringify({ enabled: false, linked: false, offer: false, owner_known: true }), { status: 200 });   // the app's own Hub notice check
                if (url.startsWith('/api/auth/')) {
                    calls.push({ url, body: o.body ? JSON.parse(o.body) : null });
                    const r = reply[url] || { status: 200, body: { ok: true } };
                    const resp = new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers || {} });
                    if (url === '/api/auth/password/set' && (r.status === 200 || r.status === 409)) status = { ...status, password_set: true };   // like the server: once a password is set the status says so, or a focus/visibility re-check re-opens the prompt over the one just closed (#18504)
                    const T = trace[trace.length] = { url, stubAt: Math.round(performance.now()) }, json = resp.json.bind(resp); // where a stuck set stops, for the failure text (#18504)
                    resp.json = () => { T.jsonAt = Math.round(performance.now()); return json().then(v => { T.doneAt = Math.round(performance.now()); return v; }); };
                    return resp;
                }
                return RealFetch(u, o);
            };
            localStorage.removeItem('coral-password-not-now');
            const ui = await import(S + 'password_ui.js');
            const $ = id => document.getElementById(id);
            const type = (id, v) => { const i = $(id); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
            const submit = () => $('set-password-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            const out = {};

            // 1. the prompt: password-manager fields, Show/Hide, advisory meter
            await ui.maybePromptSetPassword();
            await waitFor(() => $('set-password-modal'), 'the prompt');
            out.lead1 = document.getElementById('set-password-title').textContent + '|' + !!document.querySelector('#set-password-modal .pw-lead'); // one wording for every visit (#6010)
            out.fields = { newAc: $('set-password-new').autocomplete, confAc: $('set-password-confirm').autocomplete, type: $('set-password-new').type,
                username: (() => { const u = document.querySelector('#set-password-form input[name=username]'); return u ? { ac: u.autocomplete, hidden: u.hidden } : null; })(),
                focused: document.activeElement.id };
            document.querySelector('#set-password-modal .pw-toggle').click();
            out.shown = $('set-password-new').type;
            document.querySelector('#set-password-modal .pw-toggle').click();
            out.hiddenAgain = $('set-password-new').type;
            { const m = document.querySelector('#set-password-modal .pw-strength'); out.meterEmpty = getComputedStyle(m).visibility; out.meterEmptyH = m.getBoundingClientRect().height; out.meterEmptyAttr = m.hidden; } out.skipWords = document.querySelector('#set-password-modal').textContent;
            type('set-password-new', 'a');
            { const m = document.querySelector('#set-password-modal .pw-strength'); out.meterTyped = getComputedStyle(m).display; out.meterTypedH = m.getBoundingClientRect().height; out.meterTypedAttr = m.hidden; }
            out.weak = { level: document.querySelector('#set-password-modal .pw-strength').getAttribute('data-level'), disabled: $('set-password-save').disabled };
            // empty and mismatch send nothing
            type('set-password-new', ''); submit();
            out.emptyErr = $('set-password-error').textContent; out.callsAfterEmpty = calls.length;
            type('set-password-new', 'one'); type('set-password-confirm', 'two'); submit();
            out.mismatchErr = $('set-password-error').textContent; out.callsAfterMismatch = calls.length;
            // the rule: any non-empty password, exactly as typed (spaces kept, nothing trimmed)
            type('set-password-new', '  a b  '); type('set-password-confirm', '  a b  '); submit();
            await waitFor(() => !$('set-password-modal'), () => 'the prompt closes after a set (err=' + $('set-password-error').textContent + ', hidden=' + $('set-password-error').hidden + ', calls=' + JSON.stringify(calls) + ', btn=' + $('set-password-save').textContent + ', now=' + Math.round(performance.now()) + ', visible=' + document.visibilityState + ', focus=' + document.hasFocus() + ', trace=' + JSON.stringify(trace) + ')');
            out.setCall = calls[calls.length - 1];

            // 2. no way past it (#11892, the Operator): no Not now, Escape does nothing, and an old Not now flag from an earlier version is ignored
            status = { authenticated: true, method: 'session', password_set: false, local: true };
            await ui.maybePromptSetPassword(); await waitFor(() => $('set-password-modal'), 'prompt again'); out.lead2 = document.getElementById('set-password-title').textContent + '|' + !!document.querySelector('#set-password-modal .pw-lead');
            out.laterButton = !!$('set-password-later'); out.buttons = [...document.querySelectorAll('#set-password-modal .modal-footer button')].map(b => b.textContent.trim());
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            out.openAfterEscape = !!$('set-password-modal');
            $('set-password-modal').remove();
            localStorage.setItem('coral-password-not-now', '1'); sessionStorage.setItem('coral-password-not-now', '1');
            await ui.maybePromptSetPassword(); await waitFor(() => $('set-password-modal'), 'asked despite an old Not now flag'); out.askedDespiteFlags = true;
            $('set-password-modal').remove();
            status = { authenticated: true, method: 'key', password_set: false, local: false };
            await ui.maybePromptSetPassword(); await waitFor(() => $('set-password-modal'), 'remote prompt'); out.remoteAsked = true; // left open: the 409 step below types into it
            // 409: a password already exists -> closes quietly; 429 shows the server's words and stays open
            reply['/api/auth/password/set'] = { status: 409, body: { code: 'password_set', error: 'A password is already set' } };
            type('set-password-new', 'x'); type('set-password-confirm', 'x'); submit();
            await waitFor(() => !$('set-password-modal'), '409 closes');
            out.closedOn409 = true;
            status = { authenticated: true, method: 'key', password_set: false, local: false };
            reply['/api/auth/password/set'] = { status: 429, body: { code: 'too_many_attempts', error: 'Too many attempts. Try again in 30 s.', retry_after: 30 }, headers: { 'Retry-After': '30' } };
            await ui.maybePromptSetPassword(); await waitFor(() => $('set-password-modal'), 'prompt for 429');
            type('set-password-new', 'x'); type('set-password-confirm', 'x'); submit();
            await waitFor(() => !$('set-password-error').hidden, '429 message');
            out.err429 = $('set-password-error').textContent; out.saveEnabledAfter429 = !$('set-password-save').disabled;
            // a failed save on the required prompt: the server's words, Try again, where to go if it keeps failing, and still no way out (#11892)
            reply['/api/auth/password/set'] = { status: 500, body: { error: 'The password could not be saved: disk full' } };
            type('set-password-new', 'x'); type('set-password-confirm', 'x'); submit();
            await waitFor(() => /disk full/.test($('set-password-error').textContent), '500 message');
            out.fail = { err: $('set-password-error').textContent, btn: $('set-password-save').textContent, enabled: !$('set-password-save').disabled, note: $('set-password-failed').hidden ? '' : $('set-password-failed').textContent, help: [...document.querySelectorAll('#set-password-modal a')].some(x => x.getClientRects().length > 0 && /Forgot password/.test(x.textContent)), buttons: [...document.querySelectorAll('#set-password-modal .modal-footer button')].map(b => b.textContent.trim()) };
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); out.fail.stillOpen = !!$('set-password-modal');
            $('set-password-modal').remove();
            // opened from Settings or the sign-in bar (not the first-run prompt) it has a Cancel and Escape: the person chose to open it
            ui.showSetPasswordModal(); await waitFor(() => $('set-password-modal'), 'the dialog opened on purpose');
            out.optionalButtons = [...document.querySelectorAll('#set-password-modal .modal-footer button')].map(b => b.textContent.trim());
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); out.optionalEscape = !$('set-password-modal');
            ui.showSetPasswordModal(); await waitFor(() => $('set-password-modal'), 'the dialog again'); $('set-password-cancel').click(); out.optionalCancel = !$('set-password-modal');
            // signed out or already set: no prompt
            for (const st of [{ authenticated: false, password_set: false, local: true }, { authenticated: true, password_set: true, local: true }]) {
                status = st; await ui.maybePromptSetPassword(); await sleep(30); if ($('set-password-modal')) out.promptWhen = JSON.stringify(st);
            }

            // 3. Settings > Browser sign-in
            document.body.insertAdjacentHTML('beforeend', '<div id="settings-security" class="tb-row sec-row" role="group" hidden></div>');
            const sec = await import(S + 'security_settings.js');
            const row = $('settings-security');
            status = { authenticated: false, password_set: true, local: true };
            await sec.loadSecurityRow(); out.hiddenSignedOut = row.hidden;
            status = { authenticated: true, method: 'localhost', password_set: false, local: true };
            await sec.loadSecurityRow(); out.noPassword = { hidden: row.hidden, btn: !!$('sec-set') };
            const hostile = '<img src=x onerror=window.__pwned=1>';
            sessions = { sessions: [
                { id: 'aaaaaaaaaaaa', label: 'Chrome on macOS', method: 'password', created_at: '2026-10-16T09:00:00Z', last_seen: new Date().toISOString(), expires_at: new Date(Date.now() + 29.5 * 86400000).toISOString(), persistent: true, current: true },
                { id: 'bbbbbbbbbbbb', label: hostile, method: 'link', created_at: '2026-10-10T09:00:00Z', last_seen: '2026-10-14T09:00:00Z', expires_at: new Date(Date.now() + 5 * 3600000).toISOString(), persistent: false, current: false } ],
                recent: [{ at: '2026-10-16T10:00:00Z', address: '10.0.0.5', label: hostile, ok: false }, { at: '2026-10-16T09:00:00Z', address: '127.0.0.1', label: 'Chrome on macOS', ok: true }] };
            status = { authenticated: true, method: 'session', password_set: true, local: true };
            await sec.loadSecurityRow();
            await waitFor(() => $('sec-sessions'), 'the sessions list');
            out.rows = [...document.querySelectorAll('#sec-sessions .sec-item')].map(li => li.textContent);
            out.noInjected = { img: !!row.querySelector('img'), pwned: window.__pwned === undefined, hostileShownAsText: row.textContent.includes(hostile) };
            out.changeFields = { cur: $('sec-current').autocomplete, nw: $('sec-new').autocomplete, user: !!row.querySelector('input[name=username][autocomplete=username]') };
            // change: wrong current password -> 403 text; right -> posts both and reports the other sessions ended
            reply['/api/auth/password/change'] = { status: 403, body: { code: 'wrong_password', error: 'The current password is wrong' } };
            row.querySelector('#sec-change').open = true;
            const setv = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('input', { bubbles: true })); };
            const sub = () => row.querySelector('.pw-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            setv('sec-current', 'old pw'); setv('sec-new', 'n'); setv('sec-confirm', 'n'); sub();
            await waitFor(() => !$('sec-error').hidden, 'wrong current');
            out.wrongCurrent = $('sec-error').textContent;
            reply['/api/auth/password/change'] = { status: 200, body: { ok: true, signed_out: 2 } };
            const before = calls.length; sub();
            await waitFor(() => calls.length > before, 'the change request');
            out.changeCall = calls[calls.length - 1];
            await waitFor(() => [...document.querySelectorAll('.toast .toast-message')].some(t => /Password changed\\. 2 other browsers signed out/.test(t.textContent)), 'the change toast');
            // sign out others
            reply['/api/auth/sessions/sign-out-others'] = { status: 200, body: { ok: true, signed_out: 1 } };
            const n0 = calls.length; $('sec-signout-others').click();
            await waitFor(() => /Sign out 1 other browser\\? It will have to sign in again/.test((document.getElementById('confirm-modal-message') || {}).textContent || ''), 'the confirm that names who is signed out');
            await sleep(150); /* sleep-ok: a negative check, nothing may be sent before the confirm */ out.askedFirst = calls.length === n0; // nothing is sent until it is confirmed
            document.getElementById('confirm-modal-yes').click();
            await waitFor(() => calls.length > n0, 'sign out others');
            out.signOutCall = calls[calls.length - 1].url;
            // a caller with no browser sign-in: the list says so inline, never "signed out" (a 403, not dashboard_auth_required)
            window.__needSignIn = true;
            await sec.loadSecurityRow(); await waitFor(() => $('settings-security') && !$('settings-security').hidden && row.querySelector('.sec-sessions') && !row.querySelector('.sec-sessions').children.length, 'the empty sessions block');
            out.needSignInNote = !/Sign in here to manage browsers\./.test(row.textContent) && !row.querySelector('.sec-sessions').children.length && !$('sec-sessions');
            out.noSignedOutPanel = !document.getElementById('signed-out-panel') && !document.querySelector('dialog[open]');
            window.__needSignIn = false;
            window.fetch = RealFetch; $('set-password-modal')?.remove(); row.remove();
            return out;
        })()`);
        assert.equal(out.askedFirst, true, 'Sign out other browsers asks first and sends nothing until it is confirmed (#10431)');
        assert.equal(out.fields.newAc, 'new-password'); assert.equal(out.fields.confAc, 'new-password');
        assert.deepEqual(out.fields.username, { ac: 'username', hidden: true }, 'a username field for the password manager');
        assert.equal(out.fields.type, 'password'); assert.equal(out.fields.focused, 'set-password-new', 'focus moves to the password');
        assert.equal(out.shown, 'text'); assert.equal(out.hiddenAgain, 'password', 'Show then Hide');
        assert.equal(out.lead1, 'Create a password for Coral|false', 'the dialog is titled Create a password for Coral and has no lead paragraph (#28917)');
        assert.equal(out.lead2, out.lead1, 'the same words on a later visit, and no "nothing changed" notice');
        assert.doesNotMatch(out.lead1 + out.lead2, /nothing changed|now asks browsers/);
        assert.deepEqual(out.weak, { level: 'weak', disabled: false }, 'the meter advises and never blocks');
        assert.equal(out.meterEmpty, 'hidden', 'no strength bar is drawn before anything is typed (#9971), but its room is kept: it sits under Confirm, so typing moves nothing above it (#10281, #11304) and nothing below it, the Set password button (#16650, reverses #18533)'); assert.ok(out.meterEmptyH > 0, 'and keeps its height'); assert.equal(out.meterEmptyAttr, true, 'it is hidden by the hidden attribute, not a CSS rule (#17895)'); assert.notEqual(out.meterTyped, 'none', 'the meter shows once a character is typed'); assert.ok(out.meterTypedH > 0, 'and takes room: ' + out.meterTypedH); assert.equal(out.meterTypedAttr, false);
        assert.doesNotMatch(out.skipWords, /skip|without a password|Only you use this computer|Not now/i, 'the prompt says nothing that reads as a way around the password (#11892)');
        assert.equal(out.emptyErr, 'Enter a password.'); assert.equal(out.callsAfterEmpty, 0);
        assert.match(out.mismatchErr, /do not match/); assert.equal(out.callsAfterMismatch, 0, 'nothing is sent for a mismatch');
        assert.deepEqual(out.setCall, { url: '/api/auth/password/set', body: { password: '  a b  ' } }, 'sent exactly as typed, spaces kept');
        assert.equal(out.laterButton, false, 'no Not now button'); assert.deepEqual(out.buttons, ['Set password'], 'the one action is the only button');
        assert.equal(out.openAfterEscape, true, 'Escape does not close it: a password is always created'); assert.ok(out.askedDespiteFlags, 'an old Not now flag does not keep the prompt away'); assert.ok(out.remoteAsked, 'another computer is asked too');
        assert.match(out.fail.err, /disk full/, 'the server\'s words'); assert.equal(out.fail.btn, 'Retry', 'a button to try again (the census: a button that retries says Retry)'); assert.ok(out.fail.enabled);
        assert.equal(out.fail.note, 'If this keeps failing, see the password recovery documentation below.', 'and where to go if it keeps failing');
        assert.equal(out.fail.help, true, 'the recovery link below it shows once a save has failed (hidden before: no password to forget yet, #25086)');
        assert.deepEqual(out.fail.buttons, ['Retry'], 'no way out beside it'); assert.ok(out.fail.stillOpen, 'Escape does not close it');
        assert.deepEqual(out.optionalButtons, ['Cancel', 'Set password'], 'opened on purpose it has a Cancel'); assert.ok(out.optionalEscape && out.optionalCancel, 'and Escape and Cancel close it');
        assert.ok(out.closedOn409);
        assert.equal(out.err429, 'Too many attempts. Try again in 30 s.'); assert.ok(out.saveEnabledAfter429);
        assert.equal(out.promptWhen, undefined, 'no prompt when signed out or a password is set: ' + out.promptWhen);
        assert.equal(out.hiddenSignedOut, true); assert.deepEqual(out.noPassword, { hidden: false, btn: true });
        assert.equal(out.rows.length, 2);
        assert.match(out.rows[0], /Chrome on macOS \(this browser\).*now.*29 days left/);
        assert.match(out.rows[1], /until it closes/);
        assert.deepEqual(out.noInjected, { img: false, pwned: true, hostileShownAsText: true }, 'a hostile label is text, never markup');
        assert.deepEqual(out.changeFields, { cur: 'current-password', nw: 'new-password', user: true });
        assert.equal(out.wrongCurrent, 'The current password is wrong');
        assert.deepEqual(out.changeCall, { url: '/api/auth/password/change', body: { current: 'old pw', password: 'n' } });
        assert.equal(out.signOutCall, '/api/auth/sessions/sign-out-others');
        assert.ok(out.needSignInNote, 'a 403 password_session_required shows nothing under the browsers row, not a note (#7040)'); assert.ok(out.noSignedOutPanel, 'and never the signed-out panel');
        console.log('PASS browser password: prompt with no way past it, settings list as text, change, sign out others');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
