// A custom check's approval question in Needs you (#20139), loaded only when one is shown. Coral files the question with exactly two buttons, Approve and Deny; the click runs on the server, against the record the
// question was filed with, and the page only shows the answer.
import { buttonsOf, buttonsOffered, claimButton, forgetAsk, refreshOperatorAsks } from './operator_asks.js';
import { importOnce } from './import_once.js';
import { showToast } from './utils.js';
import { markHidden } from './visible_marks.js';

/** The Approve and Deny buttons of a check question, or null when it has any other buttons. */
export function checkButtons(a) {
    const buttons = buttonsOf(a);
    const one = (action, word) => buttons.find(b => b.action === action && b.label === word);
    return buttons.length === 2 && one('approve-check', 'Approve') && one('deny-check', 'Deny') ? { approve: one('approve-check', 'Approve'), deny: one('deny-check', 'Deny') } : null;
}

/** The Approve and Deny buttons of a Deploys stage's address question (task #24843), or null. */
export function addressButtons(a) {
    const buttons = buttonsOf(a);
    const one = (action, word) => buttons.find(b => b.action === action && b.label === word);
    return buttons.length === 2 && one('approve-queue-address', 'Approve') && one('deny-queue-address', 'Deny') ? { approve: one('approve-queue-address', 'Approve'), deny: one('deny-queue-address', 'Deny') } : null;
}

const ADDRESS = { what: 'the address a Deploys stage reads', yes: 'Coral reads it', no: 'Coral never calls it', approved: 'Address approved: Coral reads it from now on.', denied: 'Address denied: Coral never calls it.', changed: 'address_changed' };
const CHECK = { what: 'the custom check', yes: 'it will run as written', no: 'it is removed', approved: 'Check approved: it runs from now on.', denied: 'Check denied and removed.', changed: 'check_changed' };

const opened = new Set(); // board/name/hash of the approvals the Operator opened: a redraw of the row (a poll) keeps each as it was left

/** A closed row is one compact line like every Inbox row (task #28842): the card and Approve and Deny show only once the row is opened, with the Show details button in its meta line. */
export function foldable(row, msg, host, key) {
    const toggle = document.createElement('button'); toggle.className = 'btn btn-quiet btn-small autoc-toggle'; toggle.type = 'button'; toggle.setAttribute('data-automation-toggle', '');
    if (!msg.id) msg.id = 'autoc-' + key.replace(/[^a-z0-9]+/gi, '-');
    toggle.setAttribute('aria-controls', msg.id);
    const sync = () => { const on = opened.has(key); row.classList.toggle('autoc-folded', !on); toggle.textContent = on ? 'Hide details' : 'Show details'; toggle.setAttribute('aria-expanded', String(on)); };
    toggle.addEventListener('click', e => { e.stopPropagation(); if (opened.has(key)) opened.delete(key); else opened.add(key); sync(); });
    sync(); host.append(document.createTextNode(' '), toggle);
}

/** Puts Approve and Deny in the row's action box, before its other buttons. */
export function addCheckButtons(a, box) {
    if (buttonsOf(a).some(b => b.action === 'approve-automation')) return importOnce('./automation_approval.js').then(m => m.addAutomationButtons(a, box)); // an automation an Orchestrator proposed (#21505)
    const address = buttonsOf(a).some(b => b.action === 'approve-queue-address'), w = address ? ADDRESS : CHECK; // the address of a Deploys stage's url check: the question's own text names it whole (task #24843)
    const check = buttonsOffered(a).length ? (address ? addressButtons(a) : checkButtons(a)) : null;
    if (!check) return;
    const who = markHidden(a.asker, { strict: true });
    const all = () => box.querySelectorAll('[data-check-action]');
    const made = [[check.approve, true], [check.deny, false]].map(([b, yes]) => {
        const btn = document.createElement('button'); btn.type = 'button';
        btn.className = `btn btn-small ${yes ? 'inbox-main-action inbox-approve-action' : 'inbox-deny-action'}`; btn.textContent = yes ? 'Approve' : 'Deny';
        btn.setAttribute('data-check-action', yes ? 'approve' : 'deny');
        btn.setAttribute('aria-label', `${yes ? 'Approve' : 'Deny'} ${w.what} of ${who}: ${yes ? w.yes : w.no}`);
        btn.addEventListener('click', async e => {
            e.stopPropagation(); for (const x of all()) x.disabled = true;
            try {
                const { answerAsk } = await importOnce('./leave_at_once.js'), got = await answerAsk(a, () => claimButton(a, b), { accepted: g => g.ran });
                if (!got.ran) { for (const x of all()) x.disabled = false; return; }
                refreshOperatorAsks(true); showToast(got.result === 'approved' ? w.approved : w.denied);
            } catch (err) {
                for (const x of all()) x.disabled = false;
                if (err && err.code === w.changed) { forgetAsk(a); refreshOperatorAsks(true); }
                showToast((err && err.message) || 'Not done.', true);
            }
        });
        return btn;
    });
    box.prepend(...made);
    if (!address) box.append(...scriptToggle(a, check.approve.arg));
    foldRow(a, box); // a closed row is one compact line like every Inbox row: its words, script and buttons show once it is opened (task #28842)
}

/** A "Script" button and the script text beside the hash (#20220): fetched when opened, shown escaped by the server, in a box that scrolls. It shows nothing if the check is no longer the one asked about. */
function scriptToggle(a, arg) {
    const at = String(arg || '').lastIndexOf(':'), name = at > 0 ? arg.slice(0, at) : '', hash = at > 0 ? arg.slice(at + 1) : '';
    if (!name || !hash) return [];
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn btn-quiet btn-small'; btn.textContent = 'Script'; btn.setAttribute('data-check-script', '');
    btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-label', 'Show the text of the script this check runs');
    const pre = document.createElement('pre'); pre.hidden = true; pre.tabIndex = 0; pre.setAttribute('data-check-script-text', ''); pre.setAttribute('aria-label', 'The script text, special characters written as escapes');
    Object.assign(pre.style, { flexBasis: '100%', width: '100%', maxHeight: '12em', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '4px 0 0', fontSize: '0.85em', textAlign: 'left' });
    let loaded = false;
    btn.addEventListener('click', async e => {
        e.stopPropagation();
        pre.hidden = !pre.hidden; btn.setAttribute('aria-expanded', String(!pre.hidden));
        if (pre.hidden || loaded) return;
        loaded = true; pre.textContent = 'Loading the script…';
        try {
            const r = await fetch(`/api/board/${encodeURIComponent(a.board)}/health/checks`, { cache: 'no-store' });
            const c = r.ok ? ((await r.json()).checks || []).find(x => x.name === name) : null;
            pre.textContent = c && c.record_hash === hash ? (c.script_text || 'The script text is not available.') : 'This check changed after the question was filed; look at the new question.';
        } catch { loaded = false; pre.textContent = 'The script could not be loaded. Try again.'; }
    });
    return [btn, pre];
}

/** Waits for the row the check's buttons were drawn in, and gives it the Show details button in its meta line (the v19 Needs you row; the older table row keeps what it had). */
async function foldRow(a, box) {
    for (let i = 0; i < 20 && !box.closest('tr, .nl-row'); i++) await new Promise(r => setTimeout(r, 25));
    const row = box.closest('.nl-row'), meta = row && row.querySelector('.nl-meta'); if (!meta) return;
    const body = row.querySelector('.nl-body-extra') || box; if (!body.id) body.id = 'chk-' + String(a.id ?? a.key ?? '').replace(/[^a-z0-9]+/gi, '-');
    foldable(row, body, meta, `${a.board}/ask/${a.id ?? a.key}`);
}
