import { plural } from './format.js';
/* The confirmation that comes before a relaunch (#5275, design #5270): it names what restarts. It never relaunches on the first click; the safe answer ("Not now") has the focus when agents would restart;
 * the primary button says what it will do. The list is the server's (the pty agents a relaunch restarts, and an ack of exactly that list): a list that changed since it was read is shown again and has to be
 * answered again (409 stale_ack). A dialog on a desktop, a sheet at the bottom on a phone (css). Escape and the focus trap are modal_chrome's; focus goes back to the control that opened it (dialog_focus.js). */
import { attachDialogFocus } from './dialog_focus.js';
import { browserSession } from './safe_storage.js';
import { importOnce } from './import_once.js';

import { UPDATED_KEY } from './update_flag.js';
import { pollEvery } from './overload.js';
import { el as mk } from './dom_el.js';
const { RESUME_KEY, MISSING_ACK_TEXT, RESTART_UNKNOWN_TEXT, idleInstallWords, RELEASES_REPO, RELEASES_URL, ACT_INSTALL, ACT_RELAUNCH, releaseNotesUrl, installsLocally, hasRelaunchAck, relaunchAckMissing, classifyRelaunchOutcome, reasonText, fetchUpdateStatusChecked, hubUpdateAction, requestInstall, requestRelaunch } = await importOnce('./update_api.js');
const { SHARED_UPDATE_LIMITS_NOTE } = await importOnce('./update_words.js');

// After the confirm the dialog is a spinner and one line (the Operator, #11152): none of the per-install details. Windows alone adds what it will be asked, the one thing that is not Coral's doing.
const INSTALLING = 'Coral is installing the update and will restart.';
// How long it takes and the step it is on (#15772; the Operator's own run took 43 seconds): installing while this Coral still answers, restarting once it does not answer any more.
const stepWords = (step) => `About a minute. Now: ${step === 'restarting' ? 'restarting Coral' : 'installing the update'}.`;
const INSTALLING_WIN = 'Windows will ask for your permission (the usual admin prompt).';
const STATE_WORDS = { working: 'working', idle: 'idle', waiting: 'waiting for you' };


// What happens to each agent after the restart (the server's `after`, by auto_wake's rule), in words: one per agent, and the summary's. "asks" and "stays_asleep" hold for all of them or none.
const settingOff = 'Wake agents after a restart is off in Settings > Terminal';
const overCap = (cap) => (cap ? `more than ${cap} ${cap === 1 ? 'agent was' : 'agents were'} running` : 'more agents were running than it wakes on its own');
function afterNote(after, cap) {
    switch (after) {
        case 'wakes': return 'wakes again afterwards, in the same conversation';
        case 'asks': return `Coral asks you before waking it: ${overCap(cap)}`;
        case 'stays_asleep': return `stays asleep until you wake it (${settingOff})`;
        case 'new_conversation': return 'starts a new conversation';
        case 'new_terminal': return 'starts again as a new terminal';
        default: return 'not known whether it starts again'; // never an agent left unexplained (#7360)
    }
}
/** The summary of what comes back, after "Their work in progress stops.": " All 6 wake again afterwards, each in its own conversation, unless Coral has restarted several times in the last hour." Empty when the server does not say. */
function comeBack(restarts, cap) {
    const n = restarts.length, count = (k) => restarts.filter(a => a.after === k).length;
    const s = (k) => (k === 1 ? 's' : '');
    const all = (k, whole, some) => { const c = count(k); return c === 0 ? '' : c === n ? whole : some(c); };
    const parts = [
        all('wakes', n === 1 ? 'It wakes again afterwards, in its own conversation' : `All ${n} wake again afterwards, each in its own conversation`, c => `${c} wake${s(c)} again afterwards, in ${c === 1 ? 'its' : 'their'} own conversation`),
        all('new_conversation', n === 1 ? 'It starts a new conversation' : `All ${n} start a new conversation`, c => `${c} start${s(c)} a new conversation`),
        all('new_terminal', n === 1 ? 'It starts again as a new terminal' : `All ${n} start again as new terminals`, c => `${c} start${s(c)} again as ${c === 1 ? 'a new terminal' : 'new terminals'}`),
    ].filter(Boolean);
    // the crash-loop guard (several restarts within the hour) can't be known now: the summary doesn't promise past it
    const woken = parts.length ? ` ${parts.join('; ')}, unless Coral has restarted several times in the last hour.` : '';
    const them = n === 1 ? 'it' : 'them';
    const asks = count('asks') ? ` Coral asks you before waking ${them}: ${overCap(cap)}.` : '';
    const asleep = count('stays_asleep') ? ` ${n === 1 ? 'It stays' : 'They stay'} asleep until you wake ${them}: ${settingOff}.` : '';
    return woken + asks + asleep;
}
let dialog = null;
let current = null; // the status the dialog shows

/** Preserve dialog session metadata (remote server, shared collaborator flag, target version, baseline last_result) across status refreshes. */
const withMeta = (s, extra = {}) => ({
    ...s,
    ...(current?.server ? { server: current.server } : {}),
    shared: current?.shared === true,
    targetVersion: extra.targetVersion ?? current?.targetVersion ?? s?.staged?.version ?? '',
    prevLastAt: extra.prevLastAt ?? current?.prevLastAt ?? s?.last?.at ?? '',
    ...extra,
});

function ensure() {
    if (dialog) return dialog;
    dialog = mk('div', 'modal update-confirm-modal');
    dialog.id = 'update-confirm-modal';
    dialog.setAttribute('role', 'alertdialog'); dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'update-confirm-title'); dialog.setAttribute('aria-describedby', 'update-confirm-body');
    dialog.style.display = 'none'; // display-ok: modal_chrome (Escape, the Tab trap) and dialog_focus read a .modal's display, as for every dialog
    document.body.appendChild(dialog);
    return dialog;
}

function draw(note) {
    const s = current, r = s.relaunch, n = r.restarts.length;
    dialog.replaceChildren();
    const content = mk('div', 'modal-content dlg-confirm update-confirm');
    const win = installsLocally(s); // Windows installs from here with Windows's own permission prompt, not a relaunch (#7338)
    const restartUnknown = !win && s.restartUnknown === true;
    const missingAck = !win && relaunchAckMissing(s);
    const unavailableReason = !win && !r.available ? (r.reason ? reasonText(r.reason) : 'That computer cannot update from here right now.') : '';
    const relaunchBlocked = restartUnknown || missingAck || !!unavailableReason;
    const head = mk('div', 'modal-header'); const h = mk('h3', null, win ? `Install Coral ${s.staged.version}?` : `Update to Coral ${s.staged.version} and relaunch?`); h.id = 'update-confirm-title'; head.append(h);
    const body = mk('div', 'modal-body'); body.id = 'update-confirm-body';
    const days = s.staged.days;
    // Where it comes from: Coral's releases on the one pinned repository. The status says the repository only after verification; the words and the link are this page's (RELEASES_URL), never built from the status's text.
    const from = mk('p'); from.append(document.createTextNode(`Coral ${s.staged.version} comes from Coral's releases on GitHub`));
    // the address and its link only for the one repository this page knows (RELEASES_URL); any other name the status sends is not shown at all
    if (s.source === RELEASES_REPO) {
        from.append(document.createTextNode(' ('));
        const a = mk('a', 'update-source-link', RELEASES_URL.replace('https://', '')); a.href = RELEASES_URL; a.target = '_blank'; a.rel = 'noopener noreferrer'; from.append(a);
        from.append(document.createTextNode(')'));
    }
    from.append(document.createTextNode(`. Coral downloaded it and checked its signature${days >= 1 ? ` (ready for ${plural(days, 'day')})` : ''}. You are on ${s.installed}.`));
    body.append(from);
    const notes = s.source === RELEASES_REPO ? releaseNotesUrl(s.staged.version) : ''; // what is in the update: this release's notes on the one repository the page knows (#7360)
    if (notes) { const np = mk('p'); const na = mk('a', 'update-notes-link', `What is new in ${s.staged.version}`); na.href = notes; na.target = '_blank'; na.rel = 'noopener noreferrer'; np.append(na); body.append(np); }
    const idleNote = idleInstallWords(s).long; // install when idle (#11170): the dialog says what happens if nobody clicks
    if (idleNote) body.append(mk('p', 'update-idle-note', idleNote.replace(/^An update is ready\. Coral installs it by itself when it is idle, or now if you choose Install now\./, 'If you do not choose now, Coral installs it by itself once it is idle (nothing running on this Coral that the update would end, nobody typing).')));
    if (s.shared) body.append(mk('p', 'update-calm update-shared-limits', SHARED_UPDATE_LIMITS_NOTE));
    if (restartUnknown) { const p = mk('p', 'update-note update-restart-unknown', RESTART_UNKNOWN_TEXT); p.setAttribute('role', 'status'); body.append(p); }
    else if (missingAck) { const p = mk('p', 'update-note update-missing-ack', MISSING_ACK_TEXT); p.setAttribute('role', 'status'); body.append(p); }
    else if (unavailableReason) { const p = mk('p', 'update-note', unavailableReason); p.setAttribute('role', 'status'); body.append(p); }
    if (note && note !== RESTART_UNKNOWN_TEXT && note !== MISSING_ACK_TEXT && note !== unavailableReason) { const p = mk('p', 'update-note', note); p.setAttribute('role', 'status'); body.append(p); }
    if (n > 0) {
        const warn = mk('div', 'update-warn');
        const icon = mk('span', 'material-icons', 'warning'); icon.setAttribute('aria-hidden', 'true');
        const inner = mk('div', 'update-warn-body');
        const lead = mk('p'); lead.append(mk('b', null, `${win ? 'Installing' : 'Relaunching'} restarts ${plural(n, 'agent')}`), document.createTextNode(` that Coral runs. Their work in progress stops.${comeBack(r.restarts, r.wakeCap)}`));
        const list = mk('ul', 'update-agents'); list.tabIndex = 0; list.setAttribute('aria-label', 'Agents that restart');
        for (const a of r.restarts) {
            const li = mk('li'); li.append(mk('span', 'update-agent-name', a.name || a.sessionId), ' ', mk('span', 'update-agent-state', STATE_WORDS[a.state] || a.state)); // spaces between the parts: the row's text reads as words wherever it is read from (#6315)
            li.append(' ', mk('span', 'update-agent-note', afterNote(a.after, r.wakeCap)));
            list.append(li);
        }
        inner.append(lead, list, mk('p', 'update-keep', r.tmuxRestart ? 'Agents in tmux restart too: the bundled tmux changed.' : 'Agents in tmux keep running and reattach.'));
        warn.append(icon, inner); body.append(warn);
    }
    if (win) body.append(mk('p', 'update-uac', 'Coral quits to hand over to the installer, and Windows asks for your permission (the usual admin prompt). Coral starts again when the installer is done.'));
    body.append(mk('p', 'update-later-note', `Nothing is installed until you choose ${win ? ACT_INSTALL : ACT_RELAUNCH}. Later changes nothing: the update stays ready and the button stays in the top bar.`));
    const acts = mk('div', 'modal-actions modal-footer');
    const later = mk('button', 'btn update-later', 'Later'); later.type = 'button';
    later.addEventListener('click', close);
    let refreshBtn = null;
    if (relaunchBlocked) {
        refreshBtn = mk('button', 'btn update-refresh', 'Check status'); refreshBtn.type = 'button';
        refreshBtn.addEventListener('click', () => refreshDialogStatus(refreshBtn));
    }
    const go = mk('button', 'btn btn-primary update-go', n > 0 ? `${win ? ACT_INSTALL : ACT_RELAUNCH}, restart ${plural(n, 'agent')}` : win ? ACT_INSTALL : ACT_RELAUNCH); go.type = 'button';
    go.disabled = relaunchBlocked;
    go.addEventListener('click', () => sendRelaunch(go, later));
    // the safe answer starts with focus when something would restart or relaunch is blocked; with nothing to lose the action itself does
    (relaunchBlocked ? refreshBtn : (n > 0 ? later : go)).setAttribute('data-initial-focus', '');
    acts.append(later, ...(refreshBtn ? [refreshBtn] : []), go);
    content.append(head, body, acts); dialog.append(content);
}

function showConfirmedApplying(to, win) {
    const title = dialog.querySelector('#update-confirm-title');
    if (title) title.textContent = `Installing Coral ${to}`;
    const body = dialog.querySelector('.modal-body'); body.replaceChildren();
    const box = mk('div', 'update-installing'); box.setAttribute('role', 'status');
    const spin = mk('span', 'task-spinner'); spin.setAttribute('aria-hidden', 'true');
    const text = mk('div', 'update-installing-text'); text.append(mk('p', 'update-note update-updating', INSTALLING));
    if (win) text.append(mk('p', 'update-note update-uac', INSTALLING_WIN));
    const step = mk('p', 'update-note update-step', stepWords('installing')); text.append(step);
    box.append(spin, text); body.append(box);
    if (!current.server) watchUpdate(to, () => installStalled(body, to), s => { step.textContent = stepWords(s); });
    const later = dialog.querySelector('.update-later');
    const go = dialog.querySelector('.update-go');
    const ref = dialog.querySelector('.update-refresh');
    if (ref) ref.hidden = true;
    if (go) { go.disabled = true; go.hidden = true; }
    if (later) { later.textContent = 'Close'; later.disabled = false; later.focus(); }
}

function showConfirmedInstalled(to) {
    const title = dialog.querySelector('#update-confirm-title');
    if (title) title.textContent = `Coral ${to} is installed`;
    const body = dialog.querySelector('.modal-body'); body.replaceChildren();
    const p = mk('p', 'update-note', `Coral is now ${to}.`); p.setAttribute('role', 'status');
    body.append(p);
    const later = dialog.querySelector('.update-later');
    const go = dialog.querySelector('.update-go');
    const ref = dialog.querySelector('.update-refresh');
    if (ref) ref.hidden = true;
    if (go) { go.disabled = true; go.hidden = true; }
    if (later) { later.textContent = 'Close'; later.disabled = false; later.focus(); }
}

/** Apply the status re-read after an ambiguous 502 relaunch POST (#29506): never repeats POST, never auto-relaunches, keeps Check status enabled while outcome is unknown. */
function handleAmbiguousRelaunch(fresh, statusCode, to) {
    const outcome = classifyRelaunchOutcome(fresh, to, { prevLastAt: current.prevLastAt });
    if (outcome === 'installed') { showConfirmedInstalled(to); return; }
    if (outcome === 'applying') { showConfirmedApplying(to, false); return; }
    if (outcome === 'rolled_back') {
        const next = fresh && fresh.staged && fresh.staged.verified ? withMeta(fresh, { restartUnknown: false }) : withMeta({ ...current, relaunch: { ...current.relaunch, available: false, ack: '' } }, { restartUnknown: false });
        current = next;
        draw(`The update to ${to} was undone. Coral went back to ${fresh.installed || current.installed}.`);
        dialog.querySelector('[data-initial-focus]')?.focus();
        return;
    }
    const base = fresh && fresh.staged && fresh.staged.verified ? fresh : current;
    current = withMeta(base, { restartUnknown: true });
    const authNote = ['access_revoked', 'revoked', 'collab_revoked', 'reauth_required'].includes(statusCode) ? reasonText(statusCode) : '';
    draw(authNote);
    dialog.querySelector('[data-initial-focus]')?.focus();
}

/** Re-read update status when relaunch was blocked (missing ack or ambiguous 502): preserves readable status, keeps Check status usable, and never auto-relaunches (#29495, #29506). */
async function refreshDialogStatus(refreshBtn) {
    refreshBtn.disabled = true;
    try {
        const srv = current.server || '';
        const res = await fetchUpdateStatusChecked(srv);
        if (current.restartUnknown) {
            handleAmbiguousRelaunch(res.status, res.code, current.targetVersion || current.staged?.version || '');
            return;
        }
        if (!res.status) {
            draw(res.code ? reasonText(res.code) : 'Could not read that computer\'s update status.');
            dialog.querySelector('[data-initial-focus]')?.focus();
            return;
        }
        const fresh = withMeta(res.status, { restartUnknown: false });
        if (fresh.staged && fresh.staged.verified) {
            current = fresh;
            draw('');
        } else {
            const act = hubUpdateAction(fresh);
            current = withMeta({ ...current, relaunch: { ...current.relaunch, available: false, ack: '', reason: fresh.relaunch.reason } }, { restartUnknown: false });
            draw(act.text || 'That computer cannot update from here right now.');
        }
        dialog.querySelector('[data-initial-focus]')?.focus();
    } finally {
        if (refreshBtn.isConnected) refreshBtn.disabled = false;
    }
}

async function sendRelaunch(go, later) {
    const win = installsLocally(current);
    if (!win && (current.restartUnknown || !current.relaunch.available || !hasRelaunchAck(current))) return;
    go.disabled = true; later.disabled = true;
    // Windows: the version this dialog showed is sent with the click, so the server installs that one or none (409 stale_version); a relaunch sends the acknowledgement of what it showed
    const res = win ? await requestInstall(current.staged.version) : await requestRelaunch(current.relaunch.ack, { server: current.server || '' });
    if (!win && res.status === 502) {
        handleAmbiguousRelaunch(res.statusAfter, res.statusCode, current.targetVersion || current.staged?.version || '');
        return;
    }
    if (res.ok) {
        const to = current.staged.version;
        dialog.querySelector('#update-confirm-title').textContent = `Installing Coral ${to}`;
        const body = dialog.querySelector('.modal-body'); body.replaceChildren(); // the confirmation's provenance, notes and warnings are for before the choice only
        const box = mk('div', 'update-installing'); box.setAttribute('role', 'status');
        const spin = mk('span', 'task-spinner'); spin.setAttribute('aria-hidden', 'true');
        const text = mk('div', 'update-installing-text'); text.append(mk('p', 'update-note update-updating', INSTALLING));
        if (win) text.append(mk('p', 'update-note update-uac', INSTALLING_WIN));
        const step = mk('p', 'update-note update-step', stepWords('installing')); text.append(step);
        box.append(spin, text); body.append(box);
        watchUpdate(to, () => installStalled(body, to), s => { step.textContent = stepWords(s); }); later.textContent = 'Close'; later.disabled = false; go.hidden = true;
        later.focus(); // the two buttons were off while the request ran (with no agent, before the dialog ever took the keyboard): it stays in the dialog, on Close (task #27163)
        return;
    }
    if (res.status === 409 && res.code === 'stale_ack' && res.relaunch) {
        current = withMeta({ ...current, relaunch: res.relaunch }, { restartUnknown: false });
        draw('The list of agents changed while this was open. Check it again before you relaunch.');
        dialog.querySelector('[data-initial-focus]')?.focus();
        return;
    }
    go.disabled = false; later.disabled = false;
    if (!dialog.contains(document.activeElement)) later.focus();
    // 409 stale_version: the staged update is not the one this dialog showed; the status is read again and the dialog is drawn for what is ready now, nothing was installed (#7338)
    // 409 not_newer (#395): what is staged is not newer than this Coral; the same re-read leaves nothing to offer, so the dialog closes and the banner is gone
    if (res.status === 409 && (res.code === 'stale_version' || res.code === 'not_newer')) {
        const fresh = await (await importOnce('./update_ui.js')).refreshUpdateStatus();
        if (fresh && installsLocally(fresh)) { current = fresh; draw(reasonText(res.code)); dialog.querySelector('[data-initial-focus]')?.focus(); return; }
        close(); return;
    }
    // 404: Coral Hub has relaunching switched off for this machine: nothing to offer, so nothing is shown
    if (res.status === 404) { close(); (await importOnce('./update_ui.js')).refreshUpdateStatus(); return; }
    const body = dialog.querySelector('.modal-body');
    const say = (text) => { const p = mk('p', 'update-note update-error', text); p.setAttribute('role', 'alert'); body.append(p); return p; };
    if (res.status === 401 && res.code === 'reauth_required') {
        // The hub wants a recent sign-in. Never retry the request by itself: the person signs in, comes back to this dialog, and the status is read again for a fresh ack.
        say(reasonText('reauth_required'));
        const a = mk('a', 'btn btn-primary update-signin', 'Sign in again'); a.href = res.signInUrl || (location.pathname + location.search);
        a.addEventListener('click', () => browserSession.set(RESUME_KEY, '1')); // (no storage: the person returns to the dashboard and opens the dialog again)
        dialog.querySelector('.modal-actions').insertBefore(a, go); go.hidden = true; a.focus();
        return;
    }
    say(reasonText(res.code)); // a sentence that Coral did not say why for a reason this build does not know; never the server's own words
    if (!['busy', 'too_soon', 'relaunch_fleet_busy', 'fleet_busy', 'mode_too_low', 'network', 'applying'].includes(res.code)) { // a failure that trying again will not clear ends with something to do: the button is back, and the release page
        const a = mk('a', 'update-download-fallback', `Download Coral ${current.staged.version} yourself`); a.href = releaseNotesUrl(current.staged.version) || `${RELEASES_URL}/releases/latest`; a.target = '_blank'; a.rel = 'noopener';
        const row = mk('p', 'update-note'); row.append(a); body.append(row);
    }
}

/** The update did not finish in the time given (or the server said it failed): the spinner goes, one plain line says what to do, and the release page is a click away. */
function installStalled(body, to) {
    const box = mk('div', 'update-installing'); box.setAttribute('role', 'alert');
    const line = mk('p', 'update-note update-error', 'The update did not finish. Start Coral again, or download the update and install it yourself.');
    const a = mk('a', 'update-download-fallback', `Download Coral ${to}`); a.href = releaseNotesUrl(to) || `${RELEASES_URL}/releases/latest`; a.target = '_blank'; a.rel = 'noopener noreferrer';
    const text = mk('div', 'update-installing-text'); const row = mk('p', 'update-note'); row.append(a); text.append(line, row);
    box.append(text); body.replaceChildren(box);
}

/** Waits for the new Coral (#10834): the server is down while it installs; when it answers as the new version the page reloads and update_ui.js says "Coral is now X" there. Gives up after four minutes (the note above says what to do). */
const bare = v => String(v).replace(/^v/, '');
function watchUpdate(to, onGiveUp, onStep) {
    browserSession.set(UPDATED_KEY, to);
    const until = Date.now() + 240000;
    const t = pollEvery(async () => {
        if (Date.now() > until) { clearInterval(t); onGiveUp?.(); return; }
        try { const r = await fetch('/api/system/update', { cache: 'no-store' }); if (r.ok && bare((await r.json()).installed) === bare(to)) { clearInterval(t); location.reload(); } else onStep?.('installing'); } catch { onStep?.('restarting'); /* down while it installs */ }
    }, 3000, { whenHidden: true });
}

function close() { if (dialog) dialog.style.display = 'none'; } // display-ok: modal_chrome (Escape, the Tab trap) and dialog_focus read a .modal's display, as for every dialog

/** Show the confirmation for the status s (a relaunch is offered in it). */
export function openUpdateDialog(s, { server = '', shared = false } = {}) {
    ensure();
    current = { ...s, ...(server ? { server } : {}), shared: shared === true, restartUnknown: false, targetVersion: s?.staged?.version || '', prevLastAt: s?.last?.at || '' }; // a computer behind the hub: the relaunch goes to it (#13258)
    attachDialogFocus(dialog); // records the opener (the control that has focus now) before the dialog is shown
    draw('');
    dialog.style.display = 'flex'; // display-ok: modal_chrome (Escape, the Tab trap) and dialog_focus read a .modal's display, as for every dialog
}
