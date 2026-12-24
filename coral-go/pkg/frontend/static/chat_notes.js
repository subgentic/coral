import { debounce } from './debounce.js';
/* Notes on the chat (task #25298), the drawing and the asking. Loaded by chat_notes_store.js when a note is made or one is kept for the agent that is open.
 * The person selects words in one reply (or in their own earlier message), asks a question, and the note is kept for that agent in this browser: the words
 * stay highlighted with a number and a chip sits above the message box. The next Send takes the notes along (controls.js); the person always presses Send.
 * Everything drawn from the quoted words is built with textContent: they are agent output going back to the agent, never markup. */
import { state } from './state.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
import { isPhoneLayout } from './phone_layout.js';
import { showToast } from './utils.js';
import { browserLocal } from './safe_storage.js';
import { sessionKey } from './state.js';
import { NOTES_PREFIX } from './chat_notes_kept.js';
import { scrollBehavior } from './motion.js';

const MAX_NOTES = 20, MAX_QUOTE = 4000, MAX_QUESTION = 1000;

/* ---- what is kept for an agent: oldest first, in this browser, until sent ---- */
const valid = n => n && typeof n === 'object' && typeof n.id === 'string' && typeof n.bid === 'string' && typeof n.text === 'string' && typeof n.raw === 'string'
    && typeof n.q === 'string' && Number.isFinite(n.start) && (n.from === 'you' || n.from === 'agent');
export function getNotes(sess) {
    const key = sessionKey(sess); if (!key) return [];
    try { const a = browserLocal.getJson(NOTES_PREFIX + key, []); return Array.isArray(a) ? a.filter(valid) : []; } catch { return []; } // a damaged entry is dropped, never thrown
}
function saveNotes(sess, list) {
    const key = sessionKey(sess); if (!key) return;
    if (list.length) browserLocal.setJson(NOTES_PREFIX + key, list); else browserLocal.remove(NOTES_PREFIX + key);
    syncNotes(null, sess);
}

/** What the agent is sent for these notes: numbered, each a quote and then the question. A blank line between them so a Markdown chat shows a quote and a paragraph, not one quote. */
export function notesText(notes) {
    if (!notes.length) return '';
    const out = ['Notes about the chat:', ''];
    notes.forEach((n, i) => { out.push(`${i + 1}. ${n.text.split('\n').map(l => '> ' + l.trimEnd()).join('\n   ')}`, '', `   ${n.q.replace(/\n/g, '\n   ')}`, ''); });
    return out.join('\n').trim();
}

/** Send takes the notes along with the message: { text, restore } and the notes are gone from the page; restore puts them back when the message was refused. */
export function takeNotes(sess) {
    const list = getNotes(sess); if (!list.length) return null;
    saveNotes(sess, []);
    return { text: notesText(list), restore: s => { if (!getNotes(s).length) saveNotes(s, list); } };
}

const CHAT_ID = 'live-history-messages';
const SKIP = 'button, .chat-note-n, svg, .material-icons, [hidden], [aria-hidden="true"], .code-scroll-hint';
const BLOCK = 'p, li, pre, h1, h2, h3, h4, h5, h6, blockquote, td, th, div';
const ASK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.2A8 8 0 1 1 21 12z"/><path d="M12 8v5M12 16h.01"/></svg>'; // a fixed literal, no quoted text in it
const phone = isPhoneLayout;
const chatEl = () => document.getElementById(CHAT_ID);
const clip = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
const oneLine = s => s.replace(/\s+/g, ' ').trim();

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

/* ---- reading the words: the text a bubble shows, as a list of text nodes ---- */
const eligible = bubble => bubble && bubble.dataset.msgKey && (bubble.classList.contains('human') || bubble.classList.contains('assistant'));
function visibleNodes(root) {
    const out = []; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const n = w.currentNode; if (n.nodeValue.trim() && !(n.parentElement && n.parentElement.closest(SKIP))) out.push(n); }
    return out;
}
function modelOf(root) { const nodes = visibleNodes(root); let off = 0; const spans = nodes.map(n => { const s = { n, off }; off += n.nodeValue.length; return s; }); return { spans, text: nodes.map(n => n.nodeValue).join('') }; }

/** What a selection covers: one reply's words (start, raw, text), or why not. */
function readSel() {
    const s = getSelection(); const chat = chatEl();
    if (!s || !s.rangeCount || s.isCollapsed || !chat) return null;
    const r = s.getRangeAt(0);
    if (!chat.contains(r.startContainer) || !chat.contains(r.endContainer)) return null;
    const roots = new Set(), pieces = [];
    const probe = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
    const hosts = probe.closest('.message-text') ? [probe.closest('.message-text')] : [...chat.querySelectorAll('.message-text')].filter(m => r.intersectsNode(m));
    for (const mt of hosts) {
        const b = mt.closest('.chat-bubble'); if (!eligible(b)) continue;
        const m = modelOf(mt);
        for (const { n, off } of m.spans) {
            if (!r.intersectsNode(n)) continue;
            const a = n === r.startContainer ? r.startOffset : 0, e = n === r.endContainer ? r.endOffset : n.nodeValue.length;
            if (e <= a || !n.nodeValue.slice(a, e).trim()) continue;
            pieces.push({ n, a, e, off, mt, b, m }); roots.add(mt);
        }
    }
    if (!pieces.length) return null;
    if (roots.size > 1) return { bad: 'two', r };
    if (chat.querySelector('.chat-note-hl') && [...chat.querySelectorAll('.chat-note-hl')].some(h => r.intersectsNode(h))) return { bad: 'overlap', r };
    const start = pieces[0].off + pieces[0].a, end = pieces[pieces.length - 1].off + pieces[pieces.length - 1].e;
    const raw = pieces[0].m.text.slice(start, end);
    let text = '', prev = null;
    for (const p of pieces) { const blk = p.n.parentElement.closest(BLOCK); if (prev && blk !== prev) text += '\n'; text += p.n.nodeValue.slice(p.a, p.e); prev = blk; }
    text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return null;
    return { r: r.cloneRange(), bid: pieces[0].b.dataset.msgKey, from: pieces[0].b.classList.contains('human') ? 'you' : 'agent', start, raw: raw.slice(0, MAX_QUOTE), text: text.slice(0, MAX_QUOTE) };
}

/* ---- highlights ---- */
function wrapPieces(pieces) {
    const marks = [];
    for (const p of pieces) {
        let t = p.n; const len = p.e - p.a;
        if (p.a > 0) t = p.n.splitText(p.a);
        if (len < t.nodeValue.length) t.splitText(len);
        const m = el('mark', 'chat-note-hl pending'); t.parentNode.insertBefore(m, t); m.appendChild(t); marks.push(m);
    }
    return marks;
}
function unwrap(marks) { for (const m of marks) { const p = m.parentNode; if (!p) continue; while (m.firstChild) p.insertBefore(m.firstChild, m); p.removeChild(m); p.normalize(); } }
/** The pieces of one bubble's words that a note covers, found again by where they were and what they said. */
function piecesFor(note) {
    const chat = chatEl(); const b = chat && chat.querySelector(`.chat-bubble[data-msg-key="${CSS.escape(note.bid)}"]`);
    const mt = b && b.querySelector('.message-text'); if (!mt) return null;
    const m = modelOf(mt); let at = m.text.slice(note.start, note.start + note.raw.length) === note.raw ? note.start : m.text.indexOf(note.raw);
    if (at < 0 || !note.raw) return null;
    const end = at + note.raw.length, out = [];
    for (const { n, off } of m.spans) {
        const a = Math.max(at, off) - off, e = Math.min(end, off + n.nodeValue.length) - off;
        if (e > a && n.nodeValue.slice(a, e).trim()) out.push({ n, a, e });
    }
    return out;
}

/* ---- state ---- */
const shown = new Map(); // note id -> { marks, sup }
let pending = null, last = null, shownKey = '', chips = null, bar = null, ask = null, hint = null, pop = null, scrim = null, sig = '', hold = 0;
const session = () => state.currentSession && state.currentSession.type === 'live' ? state.currentSession : null;
const hot = (id, on) => { const s = shown.get(id); if (s) s.marks.forEach(m => m.classList.toggle('hot', on)); };

function paintMarks(notes) {
    for (const [id, s] of [...shown]) if (!notes.some(n => n.id === id)) { unwrap(s.marks); s.sup.remove(); shown.delete(id); }
    notes.forEach((n, i) => {
        let s = shown.get(n.id);
        if (s && !s.marks.every(m => m.isConnected)) { unwrap(s.marks); s.sup.remove(); shown.delete(n.id); s = null; }
        if (!s) {
            const ps = piecesFor(n); if (!ps || !ps.length) return;
            const marks = wrapPieces(ps); marks.forEach(m => m.classList.remove('pending'));
            const sup = el('sup', 'chat-note-n'); sup.title = 'Note ' + (i + 1);
            sup.addEventListener('click', () => { const c = chips && chips.querySelector(`[data-id="${CSS.escape(n.id)}"]`); if (c) { c.scrollIntoView({ block: 'nearest', inline: 'center' }); c.focus(); } });
            marks[marks.length - 1].after(sup); s = { marks, sup }; shown.set(n.id, s);
        }
        if (s.sup.textContent !== String(i + 1)) s.sup.textContent = String(i + 1);
    });
}

function paintChips(notes) {
    ensureChips(); if (!chips) return;
    const next = JSON.stringify(notes.map(n => [n.id, n.q, n.text, n.from]));
    if (next === sig && !chips.hidden === notes.length > 0) return;
    if (chips.querySelector('.chat-note-ref input')) return; // a question is being edited: nothing is redrawn under it
    sig = next;
    const wrap = chips; wrap.hidden = !notes.length; wrap.replaceChildren();
    if (!notes.length) return;
    const head = el('div', 'chat-notes-head'), count = el('span'), b = el('b', '', `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`);
    count.append(b, ' attached · sent with your next message');
    const clear = el('button', 'chat-notes-link', 'Remove all'); clear.type = 'button';
    clear.addEventListener('click', () => { const sess = session(); if (sess) saveNotes(sess, []); });
    head.append(count, el('span', 'grow'), clear);
    const list = el('div', 'chat-notes-list');
    notes.forEach((n, i) => {
        const chip = el('div', 'chat-note-ref'); chip.dataset.id = n.id; chip.tabIndex = 0; chip.setAttribute('role', 'group'); chip.setAttribute('aria-label', 'Note ' + (i + 1));
        const from = el('div', 'chat-note-ref-from'); from.append(el('i', '', n.from === 'you' ? 'You' : 'Agent'), el('span', '', '“' + oneLine(n.text) + '”'));
        const q = el('div', 'chat-note-ref-q', n.q); q.title = 'Click to edit';
        const body = el('div', 'chat-note-ref-body'); body.append(from, q);
        const x = el('button', 'btn btn-quiet btn-icon btn-xs chat-note-ref-x', '×'); x.type = 'button'; x.title = 'Remove'; x.setAttribute('aria-label', 'Remove note ' + (i + 1));
        chip.append(el('span', 'chat-note-ref-n', String(i + 1)), body, x);
        chip.addEventListener('mouseenter', () => hot(n.id, true)); chip.addEventListener('mouseleave', () => hot(n.id, false));
        chip.addEventListener('click', e => {
            const sess = session(); if (!sess) return;
            if (e.target.closest('.chat-note-ref-x')) { saveNotes(sess, getNotes(sess).filter(k => k.id !== n.id)); return; }
            if (e.target.closest('input')) return;
            if (e.target.closest('.chat-note-ref-q')) { edit(chip, n); return; }
            jump(n);
        });
        chip.addEventListener('keydown', e => { if (e.target === chip && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); jump(n); } });
        list.append(chip);
    });
    wrap.append(head, list);
}
function edit(chip, n) {
    const q = chip.querySelector('.chat-note-ref-q'); const inp = el('input'); inp.value = n.q; inp.maxLength = MAX_QUESTION; inp.setAttribute('aria-label', 'Edit question');
    q.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const finish = ok => { if (done) return; done = true; inp.replaceWith(q); const sess = session(); const v = inp.value.trim(); if (ok && v && sess) saveNotes(sess, getNotes(sess).map(k => k.id === n.id ? { ...k, q: v } : k)); else { sig = ''; sync(); } };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.stopPropagation(); finish(false); } });
    inp.addEventListener('blur', () => finish(true));
}
async function jump(n) {
    let s = shown.get(n.id);
    if (!s) { const live = await importOnce('./live_history.js'); await live.jumpToLiveMessage(n.bid); sync(); s = shown.get(n.id); }
    if (!s) { showToast('That message is not on this page. Scroll up to load it.', true); return; }
    s.marks[0].scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    s.marks.forEach(x => { x.classList.remove('pulse'); void x.offsetWidth; x.classList.add('pulse'); });
}

function ensureChips() {
    if (!chips || !chips.isConnected) chips = document.getElementById('chat-notes');
    if (!bar || !bar.isConnected) { bar = document.getElementById('chat-notes-strip'); if (bar && !bar.firstChild) buildBar(); }
}
function buildBar() {
    bar.append(el('span', 't'), el('button', 'btn btn-primary', 'Ask'));
    const b = bar.querySelector('button'); b.type = 'button'; b.addEventListener('mousedown', e => e.preventDefault()); b.addEventListener('click', startAsk);
}

/** Draw the notes kept for the agent that is open: highlights in the chat and chips above the message box. Cheap when nothing changed. */
const NOTES_WORDS = 'Add a message (optional)';
/** While notes are attached the message box says its words are optional; every other state that owns the box's words (view only, asleep, Codex's hooks question) keeps them (composer_placeholder.js holds the normal ones meanwhile). */
function noteWords(on) {
    const i = document.getElementById('command-input'); if (!i) return; const d = i.dataset, blocked = d.hubDisabled || d.sleepDisabled || d.hooksPlaceholder;
    if (on) { if (!d.notesOn) { d.notesNormal = i.placeholder; d.notesOn = '1'; } if (!blocked && i.placeholder !== NOTES_WORDS) i.placeholder = NOTES_WORDS; }
    else if (d.notesOn) { const normal = d.notesNormal; delete d.notesOn; delete d.notesNormal; if (!blocked && normal !== undefined) i.placeholder = normal; }
}

/** A sent message that carries notes: what the agent received, as plain text, under it (rebuilt from the drawn Markdown: the words, then each quote and its question). */
function plainOfSent(mt) {
    const kids = [...mt.children]; const at = kids.findIndex(k => k.tagName === 'P' && k.textContent.trim() === 'Notes about the chat:' && k.nextElementSibling && k.nextElementSibling.tagName === 'OL');
    if (at < 0) return null;
    const out = [], head = kids.slice(0, at).map(k => k.textContent.trim()).filter(Boolean).join('\n\n'); if (head) out.push(head, '');
    out.push('Notes about the chat:', '');
    [...kids[at + 1].children].forEach((li, n) => {
        const bq = li.querySelector(':scope > blockquote'), ask = [...li.children].filter(c => c.tagName === 'P').map(p => p.textContent.trim()).join('\n   ');
        out.push(`${n + 1}. ${(bq ? bq.textContent : '').trim().split('\n').map(l => '> ' + l.trimEnd()).join('\n   ')}`, '', `   ${ask}`, '');
    });
    return out.join('\n').trim();
}
function paintSent() {
    const chat = chatEl(); if (!chat) return;
    for (const mt of chat.querySelectorAll('.chat-bubble.human .message-text')) {
        const b = mt.closest('.chat-bubble'); if (b.querySelector(':scope > .chat-note-raw') || !mt.textContent.includes('Notes about the chat:')) continue;
        const raw = plainOfSent(mt); if (!raw) continue;
        const d = el('details', 'chat-note-raw'); d.open = true; d.append(el('summary', '', 'What the agent receives'), el('pre', '', raw)); b.append(d);
    }
}

export function syncNotes(container, sess) {
    sess = sess || session(); const key = sess && sess.type === 'live' ? (sess.session_id || sess.name) : '';
    if (key !== shownKey) { for (const s of shown.values()) { unwrap(s.marks); s.sup.remove(); } shown.clear(); cancelAsk(); shownKey = key; sig = ''; }
    const notes = sess && sess.type === 'live' ? getNotes(sess) : [];
    paintMarks(notes); paintChips(notes); noteWords(notes.length > 0); paintSent();
}
const sync = () => syncNotes(null, null);
let styled = false;

/* ---- asking ---- */
function anchor(r) { const rs = r.getClientRects(); const x = rs.length ? rs[rs.length - 1] : r.getBoundingClientRect(); return { right: x.right, bottom: x.bottom, top: x.top, left: x.left }; }
function floatAt(node, a, dx) {
    node.hidden = false; const w = node.offsetWidth, h = node.offsetHeight;
    let top = a.bottom + 8; if (top + h > innerHeight - 8) top = Math.max(8, a.top - h - 8);
    if (document.documentElement.classList.contains('native-macos')) { const bar = document.querySelector('.top-bar'); if (bar) top = Math.max(top, bar.getBoundingClientRect().bottom + 4); } // the Mac app draws its window buttons over the top bar: a tip clamped to the window's top-left sat under them (task #25711)
    node.style.left = Math.max(8, Math.min(a.right + dx, innerWidth - w - 8)) + 'px'; node.style.top = top + 'px';
}
function hideTips() { if (ask) ask.hidden = true; if (hint) hint.hidden = true; ensureChips(); if (bar) bar.hidden = true; }
function make(cls) { const e = el('div', cls); e.hidden = true; document.body.append(e); return e; }
function showTip(s) {
    if (!styled) return; // measured before its stylesheet is in, the tip is as wide as the window and was put at left -8 (task #25711); it runs the check again once it is in
    ensureChips();
    if (s.bad) {
        last = null;
        if (s.bad === 'two') return;   // a selection across two replies is ordinary selecting and copying: no hint, no Ask, no phone strip (Operator, #25473)
        const why = s.bad === 'max' ? [`Up to ${MAX_NOTES} notes at a time.`, 'Send these first.'] : ['This passage already has a note.', 'Click its number to edit it.'];
        if (phone() && bar) { bar.querySelector('.t').textContent = why.join(' '); bar.querySelector('button').hidden = true; bar.hidden = false; return; }
        if (!hint || !hint.isConnected) hint = make('chat-note-hint');
        hint.replaceChildren(why[0], Object.assign(el('small'), { textContent: why[1] })); floatAt(hint, anchor(s.r), -40); return;
    }
    last = s;
    if (phone() && bar) { bar.querySelector('.t').textContent = '“' + clip(oneLine(s.text), 90) + '”'; bar.querySelector('button').hidden = false; bar.hidden = false; return; }
    if (!ask || !ask.isConnected) {
        ask = make('chat-note-ask'); ask.setAttribute('role', 'button'); ask.tabIndex = -1; ask.innerHTML = ASK_ICON; // the literal icon above; the label and key are text nodes
        ask.append(el('span', '', 'Ask'), el('kbd', '', 'A'));
        ask.addEventListener('mousedown', e => e.preventDefault()); ask.addEventListener('click', startAsk);
    }
    floatAt(ask, anchor(s.r), -20);
}
function check() {
    if (pending || !session()) return;
    hideTips();
    const s = readSel(); if (!s) { last = null; return; }
    if (!s.bad && getNotes(session()).length >= MAX_NOTES) { showTip({ bad: 'max', r: s.r }); return; }
    showTip(s);
}
function startAsk() {
    const sess = session(); if (!last || pending || !sess) return;
    const ps = piecesFor({ bid: last.bid, start: last.start, raw: last.raw }); if (!ps || !ps.length) return;
    const marks = wrapPieces(ps); pending = { ...last, marks }; getSelection().removeAllRanges(); last = null; hideTips();
    if (!pop || !pop.isConnected) buildPop();
    pop.querySelector('.chat-note-quote').textContent = '“' + clip(oneLine(pending.text), 160) + '”';
    const ta = pop.querySelector('textarea'); ta.value = ''; pop.hidden = false; scrim.hidden = !phone(); placePop(); ta.focus({ preventScroll: true });
}
function buildPop() {
    scrim = make('chat-note-scrim'); scrim.addEventListener('click', cancelAsk);
    pop = make('chat-note-pop'); pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Ask about this passage');
    const ta = el('textarea'); ta.rows = phone() ? 4 : 3; ta.placeholder = 'Your question…'; ta.setAttribute('aria-label', 'Your question'); ta.maxLength = MAX_QUESTION;
    const cancel = el('button', 'btn', 'Cancel'), add = el('button', 'btn btn-primary', 'Add'); cancel.type = add.type = 'button';
    const row = el('div', 'chat-note-row'); row.append(el('span', 'grow', 'Enter adds · Esc cancels'), cancel, add);
    pop.append(el('h4', '', 'Ask about this passage'), el('div', 'chat-note-quote'), ta, row);
    cancel.addEventListener('click', cancelAsk); add.addEventListener('click', commit);
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !phone()) { e.preventDefault(); commit(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelAsk(); } });
}
function placePop() {
    if (phone() || !pending) return; const m = pending.marks[pending.marks.length - 1]; if (!m.isConnected) return;
    const rg = document.createRange(); rg.selectNodeContents(m); floatAt(pop, { ...anchor(rg), right: anchor(rg).left }, 0);
}
function cancelAsk() { if (!pending) return; unwrap(pending.marks); pending = null; if (pop) pop.hidden = true; if (scrim) scrim.hidden = true; }
function commit() {
    const sess = session(); const ta = pop.querySelector('textarea'); const q = ta.value.trim();
    if (!q || !sess) { ta.classList.remove('shake'); void ta.offsetWidth; ta.classList.add('shake'); ta.focus(); return; }
    const p = pending; unwrap(p.marks); pending = null; pop.hidden = true; scrim.hidden = true;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    saveNotes(sess, [...getNotes(sess), { id, bid: p.bid, from: p.from, start: p.start, raw: p.raw, text: p.text, q }]);
}

/* ---- events ---- */
document.addEventListener('mouseup', e => { if (e.target.closest && e.target.closest('.chat-note-ask, .chat-note-pop, #chat-notes-strip')) return; setTimeout(check, 0); });
document.addEventListener('keyup', e => { if (e.shiftKey && /^Arrow/.test(e.key)) check(); });
const checkSelection = debounce(() => { if (Date.now() >= hold) check(); }, 250);
document.addEventListener('selectionchange', () => { if (phone()) checkSelection(); });
document.addEventListener('keydown', e => {
    if (phone() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape' && !pending && (last || (hint && !hint.hidden))) { getSelection().removeAllRanges(); hideTips(); last = null; return; }
    if (e.key.toLowerCase() !== 'a' || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    check(); if (last) { e.preventDefault(); startAsk(); }
});
const chatNow = chatEl();
if (chatNow) {
    chatNow.addEventListener('scroll', () => { if (pending) placePop(); else if ((ask && !ask.hidden) || (hint && !hint.hidden)) check(); }, { passive: true });
    let raf = 0; new MutationObserver(() => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; sync(); }); }).observe(chatNow, { childList: true, subtree: true });
}
addEventListener('resize', () => { if (pending) placePop(); else hideTips(); });
loadStyles('chat_notes.css').then(() => { styled = true; sync(); check(); });
sync();
setTimeout(check, 0); // the selection that loaded this module is read now
