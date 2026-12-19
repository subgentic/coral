/* #22807: the approved hover card. Loaded only with chat/board task references, the sidebar's task lines and the Inbox's task links (task #23893: any element marked data-ref-preview);
 * reads use the link's team and computer, never the currently selected chat. */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { boardFetch, boardTeamKey, pathId, splitKey } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';
import { whenText } from './when_text.js';
import { copyText, showToast } from './utils.js';
import { onAccountForgotten } from './local_store.js';
const { statusWord } = await importOnce('./backlog_word.js');
await loadStyles('chat_ref_preview.css');
const { build } = await importOnce('./routes.js');
const SELECTOR = 'a.chat-task-ref, [data-ref-preview]';
const linkTo = a => new URL(build({ view: a.dataset.kind === 'goal' ? 'inbox-goals' : 'inbox-tasks', sub: a.dataset.kind === 'goal' ? 'goals' : 'tasks', id: boardTeamKey(a.dataset.server, a.dataset.team), item: Number(a.dataset.id) }), location.href).href; // a trigger that is a button has no href of its own
let triggerLink = null, card = null, scrim = null, openTimer = 0, closeTimer = 0, generation = 0, controller = null, sheet = false, historyOwned = false, touchY = null, popClosing = false, afterBack = null, restoringFocus = false, held = false;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; };
const button = (cls, text, run) => { const b = el('button', `btn ${cls}`, text); b.type = 'button'; b.addEventListener('click', run); return b; };
const cancelClose = () => { clearTimeout(closeTimer); closeTimer = 0; };
function clearPreview() {
    clearTimeout(openTimer); cancelClose(); controller?.abort(); controller = null; generation++;
    card?.remove(); scrim?.remove(); triggerLink?.classList.remove('ref-preview-active');
    if (triggerLink) { triggerLink.removeAttribute('aria-expanded'); triggerLink.removeAttribute('aria-controls'); }
    card = scrim = triggerLink = null;
}
function close({ back = true, focus = false } = {}) {
    const restore = triggerLink, wasSheet = sheet, hadCardFocus = card?.contains(document.activeElement); clearPreview(); sheet = false; held = false;
    if (historyOwned && back) { historyOwned = false; popClosing = true; history.back(); } else historyOwned = false;
    if (focus && (wasSheet || hadCardFocus) && restore?.isConnected) { restoringFocus = true; restore.focus({ preventScroll: true }); restoringFocus = false; }
}
// Task #24014: a chat line or a sidebar redraw replaces the link the card belongs to. The card moves to the new link for the same task (same kind, number, team and computer)
// instead of closing, and closes only when no such link is left.
const sameRef = (x, y) => ['kind', 'id', 'team', 'server'].every(k => (x.dataset[k] || '') === (y.dataset[k] || ''));
function reanchor(next) {
    if (!card || !triggerLink) return false;
    if (!next) { if (triggerLink.isConnected) return true; next = [...document.querySelectorAll(SELECTOR)].find(n => n !== card && !card.contains(n) && sameRef(n, triggerLink) && n.getClientRects().length); }
    if (!next || !sameRef(next, triggerLink)) return false;
    if (next !== triggerLink) { triggerLink.classList.remove('ref-preview-active'); triggerLink.removeAttribute('aria-expanded'); triggerLink.removeAttribute('aria-controls'); next.classList.add('ref-preview-active'); next.setAttribute('aria-expanded', 'true'); next.setAttribute('aria-controls', card.id); triggerLink = next; held ||= card.matches(':hover'); }
    if (!held) place(); return true; // held: the card keeps its place while the pointer is on it, and moves to its link when the pointer leaves (task #27984)
}
const engaged = () => !!card && (card.matches(':hover') || card.contains(document.activeElement) || (reanchor() && (triggerLink.matches(':hover') || triggerLink === document.activeElement)));
const leave = () => { clearTimeout(openTimer); if (card && !sheet) { cancelClose(); closeTimer = setTimeout(() => { closeTimer = 0; if (!engaged()) close(); }, 250); } }; // hover grace: the pointer can cross from link to card
async function navigate(a) {
    if (historyOwned) { const rest = { ...history.state }; delete rest.coralRefPreview; history.replaceState(rest, ''); }
    close({back:false}); const goal = a.dataset.kind === 'goal', { go } = await importOnce('./nav.js');
    go({ view: goal ? 'inbox-goals' : 'inbox-tasks', sub: goal ? 'goals' : 'tasks', id: boardTeamKey(a.dataset.server, a.dataset.team), item: Number(a.dataset.id) });
}
function place() {
    if (!card || sheet || !triggerLink?.isConnected) return;
    const r = triggerLink.getBoundingClientRect(), c = card.getBoundingClientRect(), gap = 10;
    const left = Math.max(8, Math.min(r.left - 40, innerWidth - c.width - 8)), above = r.bottom + gap + c.height > innerHeight - 8 && r.top > c.height + gap;
    card.style.left = `${left}px`; card.style.top = `${Math.max(8, above ? r.top - gap - c.height : Math.min(r.bottom + gap, innerHeight - c.height - 8))}px`;
    card.classList.toggle('ref-preview-above', above); const bounds = card.getBoundingClientRect(); card.style.setProperty('--ref-arrow-x', `${Math.max(left + 16, Math.min(r.left + r.width / 2, bounds.right - 24))}px`); card.style.setProperty('--ref-arrow-y', `${above ? bounds.bottom - 5 : bounds.top - 5}px`);
}
function unavailable(goal) {
    const h = el('div', 'ref-preview-heading'); h.append(el('div', 'ref-preview-title', `This ${goal ? 'goal' : 'task'} is unavailable.`), el('span', 'ref-preview-number', `${goal ? 'goal' : 'task'} #${triggerLink.dataset.id}`)); card.replaceChildren(...(sheet ? [el('div', 'ref-preview-grab')] : []), h, el('div', 'ref-preview-muted ref-preview-unavailable-note', 'Deleted, or on another team.'));
}
function render(data, notes, a) {
    const goal = a.dataset.kind === 'goal', number = `${goal ? 'goal' : 'task'} #${a.dataset.id}`;
    card.replaceChildren(); card.classList.toggle('ref-preview-goal-card', goal);
    if (sheet) card.append(el('div', 'ref-preview-grab'));
    const heading = el('div', 'ref-preview-heading'), title = el('div', 'ref-preview-title', data.title), num = el('span', 'ref-preview-number', number); heading.append(title, num); card.append(heading);
    const meta = el('div', 'ref-preview-meta'), word = goal ? ({ active: 'Open', proposed: 'Proposed', done: 'Completed', blocked: 'Blocked', dropped: 'Dropped' }[data.state] || data.state) : data.status === 'completed' ? 'Completed' : statusWord(data, data.status === 'review_pending');
    const state = el('span', 'chip ref-preview-pill', word || 'Queued'); state.classList.toggle('ref-preview-ok', goal ? data.state === 'active' || data.state === 'done' : data.status === 'completed'); state.classList.toggle('ref-preview-warn', data.status === 'review_pending' || data.state === 'blocked'); meta.append(state);
    if (goal) { const r = data.rollup || {}, total = ['done','active','blocked','queued'].reduce((n,k) => n + (Number(r[k]) || 0), 0); meta.append(el('span', '', `${r.done || 0} of ${total} tasks done`)); }
    else {
        if (data.priority) meta.append(el('span', 'chip ref-preview-pill', data.priority[0].toUpperCase() + data.priority.slice(1)));
        if (data.assigned_to) { const who = el('span', 'ref-preview-assignee'), av = el('span', 'ref-preview-avatar', data.assigned_to[0]); av.setAttribute('aria-hidden', 'true'); who.append(av, document.createTextNode(data.assigned_to)); meta.append(who); }
    }
    card.append(meta);
    if (!goal && data.goal_id) { const g = el('a', 'ref-preview-goal', `⚑ goal #${data.goal_id}${data.goal_title ? ' ' + data.goal_title : ''}`); g.href = '#'; g.addEventListener('click', e => { e.preventDefault(); const target = document.createElement('a'); Object.assign(target.dataset, a.dataset, { kind: 'goal', id: String(data.goal_id) }); navigate(target); }); card.append(g); }
    const latest = notes.filter(n => typeof n?.content === 'string').sort((x,y) => String(y.created_at || '').localeCompare(String(x.created_at || '')) || Number(y.id) - Number(x.id))[0];
    const body = goal ? data.done_when || data.doneWhen || data.outcome : latest?.content || data.body;
    if (body) { const note = el('div', 'ref-preview-note'); note.append(el('b', '', goal ? 'Done when' : latest ? `Latest note${whenText(latest.created_at) ? ' · ' + whenText(latest.created_at) : ''}` : 'Body'), el('div', 'ref-preview-note-text', body)); card.append(note); }
    const footer = el('div', 'ref-preview-footer'), stamp = whenText(data.updated_at || data.updatedAt || data.completed_at), rounds = data.workflow?.review_rounds || [], reviewers = rounds.at(-1)?.reviewers || [], approved = reviewers.filter(r => r.state === 'approved').length;
    footer.append(el('span', 'ref-preview-muted', goal && !sheet ? 'Esc closes, focus stays on the link' : [stamp && `${data.status === 'completed' ? 'Done ' : sheet ? 'Changed ' : ''}${stamp}`, reviewers.length ? `${sheet ? 'review ' : ''}${approved} of ${reviewers.length} approved` : data.verification?.state?.toUpperCase() === 'VERIFIED' ? 'approved' : ''].filter(Boolean).join(' · ')));
    const actions = el('div', 'ref-preview-buttons');
    if (!goal && data.status !== 'completed') actions.append(button('ref-preview-copy', 'Copy link', async () => { const ok = await copyText(linkTo(a)); showToast(ok ? 'Link copied' : 'Could not copy the link', !ok); }));
    const open = button('btn-primary ref-preview-open', goal ? 'Open goal' : 'Open task', () => navigate(a)); if (sheet) actions.prepend(open); else actions.append(open); footer.append(actions); card.append(footer); place();
}
async function show(a) {
    if (popClosing) { afterBack = a; return; }
    if (!a.isConnected) return; cancelClose(); clearTimeout(openTimer);
    if (card && (triggerLink === a || (!sheet && reanchor(a)))) return; // the same task's redrawn link keeps the open card (task #24014)
    const wasSheet = sheet; clearPreview(); triggerLink = a; sheet = isPhoneLayout();
    const seq = generation, goal = a.dataset.kind === 'goal', project = boardTeamKey(a.dataset.server, a.dataset.team);
    controller = new AbortController(); const signal = controller.signal;
    card = el('section', `ref-preview${sheet ? ' ref-preview-sheet' : ''}`); card.id = 'chat-ref-preview'; card.tabIndex = -1; card.setAttribute('role', sheet ? 'dialog' : 'region'); card.setAttribute('aria-label', `${goal ? 'Goal' : 'Task'} #${a.dataset.id} preview`); if (sheet) card.setAttribute('aria-modal', 'true');
    const loading = el('div', 'ref-preview-heading'); loading.append(el('div', 'ref-preview-title ref-preview-loading', 'Loading…'), el('span', 'ref-preview-number', `${goal ? 'goal' : 'task'} #${a.dataset.id}`)); if (sheet) card.append(el('div', 'ref-preview-grab')); card.append(loading); card.setAttribute('aria-busy', 'true');
    a.classList.add('ref-preview-active'); a.setAttribute('aria-expanded', 'true'); a.setAttribute('aria-controls', card.id);
    if (sheet) { scrim = el('div', 'ref-preview-scrim'); scrim.addEventListener('click', () => close({focus:true})); document.body.append(scrim); if (!wasSheet) { history.pushState({ ...history.state, coralRefPreview: true }, ''); historyOwned = true; } }
    document.body.append(card); if (sheet) card.focus({preventScroll:true}); card.addEventListener('pointerenter', cancelClose); card.addEventListener('pointerleave', () => { if (held) { held = false; place(); } leave(); }); card.addEventListener('focusin', cancelClose); card.addEventListener('focusout', e => { if (!card?.contains(e.relatedTarget) && e.relatedTarget !== triggerLink) leave(); }); place();
    try {
        const response = await boardFetch(project, `/${goal ? 'goals' : 'tasks'}/${pathId(a.dataset.id)}`, {signal});
        if (seq !== generation) return;
        if (!response.ok) { unavailable(goal); place(); return; }
        const data = await response.json(); if (seq !== generation) return;
        if (!data || Number(data.id) !== Number(a.dataset.id) || (data.board_id && data.board_id !== splitKey(project).name)) { unavailable(goal); return; }
        if (!goal && data.goal_id && !data.goal_title) try {
            const r = await boardFetch(project, `/goals/${pathId(data.goal_id)}`, {signal});
            if (r.ok) { const g = await r.json(); if (Number(g.id) === Number(data.goal_id) && (!g.board_id || g.board_id === splitKey(project).name)) data.goal_title = g.title; }
        } catch { /* the goal number remains useful when its title is unavailable */ }
        if (seq !== generation) return;
        let notes = [];
        if (!goal) try { const { coralInboxAdapter } = await importOnce('./inbox_coral.js'); notes = await coralInboxAdapter.listTaskMessages(project, Number(a.dataset.id)); } catch { /* the shared task conversation reader failed: the body remains useful */ }
        if (seq !== generation) return; render(data, notes, a);
    } catch (error) { if (seq === generation && error.name !== 'AbortError') { unavailable(goal); place(); } }
    finally { if (seq === generation) card?.removeAttribute('aria-busy'); }
}
const enter = a => { if (restoringFocus || isPhoneLayout()) return; cancelClose(); clearTimeout(openTimer); if (card) show(a); else openTimer = setTimeout(() => show(a), 400); }; // approved hover/focus dwell
// Capture before the existing delegated link navigation. Desktop clicks retain it.
document.addEventListener('click', e => { const a = e.target.closest?.(SELECTOR); if (a && !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { if (isPhoneLayout() && a.matches('a.chat-task-ref')) { e.preventDefault(); e.stopImmediatePropagation(); show(a); } else close(); /* a sidebar or Inbox task link keeps its tap: it opens the task (task #23893) */ } else if (card && !card.contains(e.target)) close(); }, true);
document.addEventListener('pointerover', e => { if (triggerLink && !reanchor()) close(); const a = e.target.closest?.(SELECTOR); if (a && !a.contains(e.relatedTarget)) enter(a); });
// A link replaced under the pointer sends no pointerout to the document: a move away from the card and its link starts the hover grace here, and a move closes the card once
// no link to its task is left (task #24014). A card the keyboard opened stays while focus is on it or its link.
document.addEventListener('pointermove', e => { if (!card || sheet || closeTimer || !triggerLink) return; if (!reanchor()) return close(); const t = e.target; if (card.contains(t) || triggerLink.contains(t) || card.contains(document.activeElement) || triggerLink === document.activeElement) return; leave(); }, {passive:true});
document.addEventListener('pointerout', e => { const a = e.target.closest?.(SELECTOR); if (a && !a.contains(e.relatedTarget)) leave(); });
document.addEventListener('focusin', e => { const a = e.target.closest?.(SELECTOR); if (a) enter(a); });
document.addEventListener('focusout', e => { if (e.target.closest?.(SELECTOR) && !card?.contains(e.relatedTarget)) leave(); });
document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && card) { e.preventDefault(); e.stopImmediatePropagation(); close({focus:true}); }
    else if (!sheet && card && e.key === 'Tab') {
        const controls = [...card.querySelectorAll('button,a[href]')], first = controls[0], last = controls.at(-1);
        if (!e.shiftKey && e.target === triggerLink && first) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); triggerLink?.focus({preventScroll:true}); }
        else if (!e.shiftKey && document.activeElement === last) {
            const order = [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter(n => n.tabIndex >= 0 && !n.disabled && n.getClientRects().length && !card.contains(n));
            const next = order[order.indexOf(triggerLink) + 1]; if (next) { e.preventDefault(); next.focus(); }
        }
    }
    else if (sheet && card && e.key === 'Tab') { const bs = [...card.querySelectorAll('button,a[href]')], first = bs[0], last = bs.at(-1); if (e.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && (document.activeElement === last || !card.contains(document.activeElement))) { e.preventDefault(); first?.focus(); } }
}, true);
// A scroll elsewhere (chat output arriving under a sidebar link) leaves the card open. A scroll that moves its link: the card follows the link while the pointer or focus is on
// the card or the link, and closes when the person is elsewhere or the link leaves the view (task #24014).
document.addEventListener('scroll', e => { if (!card || card.contains(e.target)) return; if (!reanchor()) return close(); const t = e.target === document ? document.documentElement : e.target; if (!t.contains?.(triggerLink)) return; const r = triggerLink.getBoundingClientRect(), v = t === document.documentElement ? { top: 0, bottom: innerHeight } : t.getBoundingClientRect(); if (sheet || r.bottom <= v.top || r.top >= v.bottom || !engaged()) close(); else place(); }, true);
window.addEventListener('resize', () => close());
window.addEventListener('popstate', e => {
    if (popClosing) { popClosing = false; e.stopImmediatePropagation(); const next = afterBack; afterBack = null; if (next?.isConnected) show(next); return; }
    if (historyOwned && sheet) { historyOwned = false; e.stopImmediatePropagation(); close({back:false,focus:true}); } else if (card) close({back:false});
}, true);
document.addEventListener('coral:route-changed', () => close({back:false}));
onAccountForgotten(() => close({back:false}));
document.addEventListener('touchstart', e => { if (sheet && card?.contains(e.target)) touchY = e.touches[0]?.clientY; }, {passive:true});
document.addEventListener('touchend', e => { if (sheet && touchY != null && (e.changedTouches[0]?.clientY || 0) - touchY > 70 && card?.scrollTop === 0) close({focus:true}); touchY = null; }, {passive:true});
