/* Owner-only, render-time text decoration; all glossary text is untrusted. */
const { glossaryMatches } = await importOnce('./glossary_match.js');
const { glossaryWords, glossaryAllowed, glossaryWritable, writeGlossary, glossaryContext } = await importOnce('./glossary_data.js');
import { markHidden } from './visible_marks.js';
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout } from './phone_layout.js';
import { importOnce } from './import_once.js';
import { storeKey, onAccountForgotten } from './local_store.js';
import { browserLocal } from './safe_storage.js';
const bindings = new Map(), wordsOf = new WeakMap();
let card = null, anchor = null, openTimer = null, closeTimer = null, restoringFocus = false;
const text = value => markHidden(String(value || ''), { strict: true });
const el = (tag, cls, value) => { const n = document.createElement(tag); n.className = cls; if (value != null) n.textContent = text(value); return n; };
export const meaningsOn = () => browserLocal.get(storeKey('coral-glossary-show')) !== 'false';
export function setMeanings(on) { browserLocal.set(storeKey('coral-glossary-show'), String(on)); closeCard(); redrawAll(); }
function clearClose() { clearTimeout(closeTimer); closeTimer = null; }
function closeCard(focus = false) { clearTimeout(openTimer); clearClose(); card?.remove(); card = null; const back = anchor && (wordsOf.get(anchor)?.focusNode || anchor); anchor = null; if (focus && back?.isConnected) { restoringFocus = true; back.focus(); restoringFocus = false; } }
window.addEventListener('resize', () => closeCard(card?.contains(document.activeElement)));
function laterClose() { clearTimeout(openTimer); clearClose(); closeTimer = setTimeout(() => closeCard(), 180); }
async function showCard(node) {
    const info = wordsOf.get(node); if (!info || !node.isConnected || !meaningsOn()) return;
    if (!glossaryAllowed(info.ctx.server)) { closeCard(); return; }
    // A board update draws the words again, and the pointer "enters" the new one under the last touch: the open card of that word stays as it is, with the focus where the person put it.
    const was = card && anchor && wordsOf.get(anchor);
    if (was && (anchor === node || !anchor.isConnected) && was.word.id === info.word.id && was.formText === info.formText && was.ctx.board === info.ctx.board && was.ctx.server === info.ctx.server) { clearClose(); anchor = node; return; }
    closeCard(); anchor = node; const { word, ctx } = info;
    card = el('section', 'glossary-card'); card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', `${text(word.term)} meaning`); card.setAttribute('aria-live', 'polite');
    card.append(el('h3', '', info.formText || node.textContent), el('p', 'glossary-kind', word.scope === 'team' ? 'This team’s word' : 'Built into Coral'));
    if ((info.formText || node.textContent).toLocaleLowerCase() !== String(word.term).toLocaleLowerCase()) card.append(el('p', 'glossary-form', `A form of ${word.term}`));
    card.append(el('p', 'glossary-meaning', word.meaning)); if (word.note) card.append(el('p', '', word.note)); if (word.example) card.append(el('p', 'glossary-example', `Example: ${word.example}`));
    card.append(el('p', 'glossary-added', word.scope === 'team' ? `Added by ${word.added_by} · ${String(word.created_at || '').slice(0, 10)}` : 'Part of Coral'));
    const list = el('button', 'btn btn-quiet', 'Glossary'); list.type = 'button'; list.onclick = async e => { e.stopPropagation(); closeCard(); await window.showSettingsModal?.('glossary'); (await importOnce('./glossary_settings.js')).openGlossary(ctx, word.id); }; card.append(list);
    const close = el('button', 'btn btn-quiet glossary-close', 'Close'); close.type = 'button'; close.onclick = () => closeCard(true); card.append(close);
    card.onpointerenter = () => clearClose(); card.onpointerleave = laterClose; card.onfocusin = () => clearClose(); card.onfocusout = e => { if (!card?.contains(e.relatedTarget)) laterClose(); };
    // Forward Tab resumes the document order after the word. Preventing its
    // default after restoring the word would cycle through this card forever.
    card.onkeydown = e => { if (e.key !== 'Tab') return; const buttons = [...card.querySelectorAll('button')]; if (e.shiftKey && e.target === buttons[0]) { e.preventDefault(); closeCard(true); } else if (!e.shiftKey && e.target === buttons.at(-1)) { closeCard(true); } };
    document.body.append(card);
    if (isPhoneLayout()) { card.classList.add('glossary-sheet'); close.focus(); }
    else { const b = node.getBoundingClientRect(), c = card.getBoundingClientRect(); card.style.left = `${Math.max(8, Math.min(b.left, innerWidth - c.width - 8))}px`; card.style.top = `${Math.max(8, Math.min(b.bottom + 8, innerHeight - c.height - 8))}px`; }
    if (word.new && glossaryWritable(ctx.server)) writeGlossary(ctx.server, ctx.board, 'POST', `/${word.id}/seen`).catch(() => {});
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !card) { document.querySelector('.glossary-selection')?.remove(); } if (e.key === 'Escape' && card) { e.preventDefault(); e.stopPropagation(); closeCard(true); } }, true);
function unwrap(root) { root.querySelectorAll('.glossary-focus').forEach(n => n.remove()); for (const n of root.querySelectorAll('.glossary-word')) n.replaceWith(document.createTextNode(n.textContent)); root.normalize(); }
// The folded board preview is plain text with Markdown removed. Match it only
// against the corresponding source text, retaining code/link exclusion ranges.
function previewExclusions(root, preview) {
    const body = root.querySelector('.mb-message-body'); if (!body) return null;
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT), ranges = []; let source = '';
    while (walk.nextNode()) { const n = walk.currentNode, part = n.data.replace(/\s+/g, ' '), start = source.length; source += part; if (n.parentElement.closest('code,pre,a')) ranges.push([start, source.length]); }
    const at = source.indexOf(preview); if (at < 0) return null;
    return ranges.filter(([a,b]) => a < at + preview.length && b > at).map(([a,b]) => [Math.max(0,a-at), Math.min(preview.length,b-at)]);
}
function draw(root, ctx, words, options) {
    unwrap(root); root.classList.toggle('glossary-item', !root.matches('.ir-row')); root.classList.toggle('glossary-opened', !!options.opened);
    if (!meaningsOn() || !glossaryAllowed(ctx.server) || (isPhoneLayout() && !options.opened && !root.classList.contains('mb-open'))) return;
    const seen = new Set(), walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
    // Style visibility does not need a box/layout measurement. Cache ancestors
    // so a hidden preview cannot consume a visible body's first word match.
    const visibility = new Map();
    const visible = p => {
        if (!p) return true;
        if (visibility.has(p)) return visibility.get(p);
        const style = getComputedStyle(p);
        const value = !p.hidden && style.display !== 'none' && style.visibility !== 'hidden' && visible(p.parentElement);
        visibility.set(p, value); return value;
    };
    const closedDetails = p => {
        for (let d = p.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) {
            const summary = [...d.children].find(n => n.tagName === 'SUMMARY');
            if (!summary?.contains(p)) return true;
        }
        return false;
    };
    while (walk.nextNode()) {
        const n = walk.currentNode, p = n.parentElement;
        // Do not force layout after unwrapping another row. Hidden text is excluded
        // structurally; offscreen list rows are scheduled by IntersectionObserver.
        if (!visible(p) || p.closest('[aria-hidden="true"]') || closedDetails(p)) { nodes.push(null); continue; }
        if (p.closest('code,pre,a,input,textarea,select,script,style,[contenteditable],.material-icons,.glossary-card')) { nodes.push(null); continue; }
        if (options.selector && !p.closest(options.selector)) { nodes.push(null); continue; }
        if (p.closest('button') && !p.closest('.ir-name,.goals-detail-title,.board-task-title,.mb-row-snippet')) { nodes.push(null); continue; }
        nodes.push(n);
    }
    const proxies = [], pieces = [], blocked = []; let allText = '', lastBlock = null;
    for (const n of nodes) {
        if (!n) { allText += '\n'; lastBlock = null; continue; }
        const block = n.parentElement.closest('p,li,dd,h1,h2,h3,h4,h5,h6,div,summary,details');
        if (lastBlock && block !== lastBlock) allText += '\n'; lastBlock = block;
        const excluded = n.parentElement.closest('.mb-row-snippet') ? previewExclusions(root, n.data) : [];
        if (!excluded) { allText += '\n'; continue; }
        const start = allText.length; allText += n.data; pieces.push({ n, start, end: allText.length });
        blocked.push(...excluded.map(([a,b]) => [a+start,b+start]));
    }
    const allMatches = glossaryMatches(allText, words, seen, blocked);
    for (const { n, start, end } of pieces) {
        const matches = allMatches.filter(m => m.start < end && m.end > start).map(m => ({ ...m, source:m, formText:allText.slice(m.start,m.end), first:m.start >= start, start:Math.max(0,m.start-start), end:Math.min(end,m.end)-start }));
        if (!matches.length) continue;
        const f = document.createDocumentFragment(); let at = 0;
        for (const m of matches) {
            f.append(document.createTextNode(n.data.slice(at, m.start))); const span = el('span', 'glossary-word', n.data.slice(m.start, m.end)); span.tabIndex = 0; span.setAttribute('role', 'button'); span.setAttribute('aria-label', `${m.formText}, meaning`); span.setAttribute('aria-haspopup', 'dialog');
            const parentButton = n.parentElement.closest('button');
            let focusNode = span;
            if (!m.first) { span.removeAttribute('tabindex'); span.removeAttribute('role'); span.removeAttribute('aria-label'); span.removeAttribute('aria-haspopup'); focusNode = m.source.focusNode; }
            if (parentButton && m.first) {
                // A title remains a single Open control. Its meaning gets an adjacent
                // screen-reader control, rather than nesting a button/tab stop in it.
                span.removeAttribute('tabindex'); span.removeAttribute('role'); span.removeAttribute('aria-label'); span.removeAttribute('aria-haspopup');
                focusNode = el('button', 'sr-only glossary-focus', `${m.formText}, meaning`); focusNode.type = 'button'; focusNode.setAttribute('aria-haspopup', 'dialog');
                focusNode.onfocus = () => { span.classList.add('glossary-keyfocus'); if (!restoringFocus) showCard(span); };
                focusNode.onblur = e => { span.classList.remove('glossary-keyfocus'); if (!card?.contains(e.relatedTarget)) laterClose(); };
                focusNode.onkeydown = e => { if (e.key === 'Tab' && !e.shiftKey && card && anchor === span) { e.preventDefault(); card.querySelector('button')?.focus(); } };
                focusNode.onclick = e => { e.preventDefault(); e.stopPropagation(); showCard(span); }; proxies.push([parentButton, focusNode]);
            }
            if (m.first) m.source.focusNode = focusNode;
            wordsOf.set(span, { word: m.word, ctx, focusNode, formText:m.formText });
            span.onpointerenter = () => { clearClose(); clearTimeout(openTimer); openTimer = setTimeout(() => showCard(span), 300); }; span.onpointerleave = laterClose;
            span.onfocus = () => { if (!restoringFocus) showCard(span); }; span.onblur = e => { if (!card?.contains(e.relatedTarget)) laterClose(); };
            span.onclick = e => { if (isPhoneLayout()) { e.preventDefault(); e.stopPropagation(); showCard(span); } };
            span.onkeydown = e => { if (e.key === 'Tab' && !e.shiftKey && card && anchor === span) { e.preventDefault(); card.querySelector('button')?.focus(); return; } if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); showCard(span); } };
            f.append(span); at = m.end;
        }
        f.append(document.createTextNode(n.data.slice(at))); n.replaceWith(f);
    }
    const tails = new Map(); for (const [parent, proxy] of proxies) { (tails.get(parent) || parent).after(proxy); tails.set(parent, proxy); }
}
const printed = new WeakMap(), printOf = words => { let s = printed.get(words); if (s === undefined) printed.set(words, s = JSON.stringify(words)); return s; }; // a board's words as text, made once: every row asks
/** What the marks of a row depend on beside its own text (which its observer hears): the same answer means there is nothing to draw again. */
function drawnFor(root, binding, words) {
    // Board messages already have a viewport observer. Reading their boxes again
    // on every server update forces layout while the reader is scrolled back.
    const visible = root.matches('.mb-message') ? binding.near : root.getClientRects().length > 0;
    return [meaningsOn() && glossaryAllowed(binding.ctx.server), isPhoneLayout(), root.classList.contains('mb-open'), visible, printOf(words)].join('|');
}
export async function decorateGlossary(root, ctx, options = {}) {
    if (!root || !ctx.board) return;
    const sp = glossaryContext(ctx.board); ctx = { server: sp.server !== 'local' ? sp.server : ctx.server || sp.server, board: sp.name };
    if (!glossaryAllowed(ctx.server)) return;
    await loadStyles('glossary.css');
    const old = bindings.get(root);
    // Owners may bind the same unchanged row after a theme/viewport update.
    // Keep its word controls (and focus) instead of unwrapping them again.
    if (old && old.ctx.server === ctx.server && old.ctx.board === ctx.board && JSON.stringify(old.options) === JSON.stringify(options)) {
        await old.refresh(true);
        return;
    }
    old?.observer.disconnect(); old?.viewport?.disconnect(); clearTimeout(old?.timer);
    root.classList.toggle('glossary-item', !root.matches('.ir-row')); root.classList.toggle('glossary-opened', !!options.opened);
    const binding = { ctx, options, observer: null, timer: null, near: !root.matches('.ir-row,.mb-message'), viewport: null };
    const refresh = async (onlyIfChanged = false) => {
        if (bindings.get(root) !== binding) return;
        if (!root.isConnected) { binding.observer?.disconnect(); binding.viewport?.disconnect(); bindings.delete(root); return; }
        if (meaningsOn() && glossaryAllowed(ctx.server) && !binding.near && !root.contains(document.activeElement)) { binding.dirty = true; binding.redraw ||= !onlyIfChanged; return; }
        binding.dirty = false; binding.redraw = false;
        const words = await glossaryWords(ctx.server, ctx.board);
        if (bindings.get(root) !== binding) return;
        const signature = drawnFor(root, binding, words); if (onlyIfChanged && binding.signature === signature) return; binding.signature = signature;
        const active = document.activeElement;
        const focusedWord = [...root.querySelectorAll('.glossary-word')].find(n => n === active || wordsOf.get(n)?.focusNode === active);
        const focusInfo = wordsOf.get(focusedWord), cardInfo = root.contains(anchor) ? wordsOf.get(anchor) : null;
        const pendingClose = closeTimer; // a real leave before the redraw still owns its close
        binding.observer.disconnect(); draw(root, ctx, words, options);
        const replacement = info => info && [...root.querySelectorAll('.glossary-word')].find(n => wordsOf.get(n)?.word.term === info.word.term && wordsOf.get(n)?.word.id === info.word.id);
        if (focusInfo) {
            const n = replacement(focusInfo), target = n && (wordsOf.get(n)?.focusNode || n);
            if (target) { restoringFocus = true; target.focus({ preventScroll: true }); restoringFocus = false; }
        }
        if (cardInfo) { const next = replacement(cardInfo); if (next) { anchor = next; if (!pendingClose) clearClose(); else if (closeTimer !== pendingClose) laterClose(); } else closeCard(); }
        binding.observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'open'] });
    };
    const opening = r => r.type === 'attributes' && r.target === root; // the row opened or closed (a phone marks an open row's words only): drawn again if that changes what is drawn
    const mine = r => { // only a change in the words it reads or the nodes that bring them (task #26758): a time or a count ticking elsewhere in the row leaves the drawn words alone
        if (r.type === 'attributes' && r.target.matches('.glossary-word')) return false;
        const sel = options.selector; if (!sel) return true;
        const inScope = n => { const e = n.nodeType === 1 ? n : n.parentElement; return !!e && !!e.closest(sel); };
        if (inScope(r.target)) return true;
        return [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 && (n.matches(sel) || n.querySelector(sel)));
    };
    binding.observer = new MutationObserver(records => { const words = records.some(mine); if (!words && !records.some(opening)) return; binding.full ||= words; clearTimeout(binding.timer); binding.timer = setTimeout(() => { const full = binding.full; binding.full = false; refresh(!full); }, 40); }); for (const [r,b] of bindings) if (!r.isConnected) { b.observer.disconnect(); b.viewport?.disconnect(); clearTimeout(b.timer); bindings.delete(r); } bindings.set(root, binding); binding.refresh = refresh;
    if (!binding.near) {
        binding.viewport = new IntersectionObserver(entries => {
            binding.near = entries.some(entry => entry.isIntersecting);
            if (binding.near && binding.dirty) refresh(!binding.redraw);
        }, { rootMargin: '300px' });
        binding.viewport.observe(root);
    }
    if (!old) root.addEventListener('focusin', () => { const b = bindings.get(root); if (b?.dirty) b.refresh(!b.redraw); });
    if (!old) root.addEventListener('pointerenter', () => bindings.get(root)?.refresh(true)); await refresh();
}
function redrawAll() { for (const [root, b] of bindings) { if (!root.isConnected) { b.observer.disconnect(); b.viewport?.disconnect(); bindings.delete(root); } else b.refresh(true); } }
document.addEventListener('coral-glossary-changed', () => { closeCard(); redrawAll(); });
document.addEventListener('coral:servers-updated', () => { if (anchor && !glossaryAllowed(wordsOf.get(anchor)?.ctx.server)) closeCard(); redrawAll(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) redrawAll(); });
export function decorateBoardGlossary(root, ctx) {
    for (const row of [...(root.matches('.mb-message') ? [root] : []), ...root.querySelectorAll('.mb-message')]) {
        decorateGlossary(row, ctx, { opened: !row.closest('.mb-table'), selector: '.mb-message-body,.mb-row-snippet' });
        if (!row.dataset.glossarySelection) { row.dataset.glossarySelection = '1'; row.addEventListener('mouseup', () => selectedWord(row, ctx)); }
    }
}
function selectedWord(row, ctx) {
    document.querySelector('.glossary-selection')?.remove(); const selection = getSelection(), term = selection?.toString().trim();
    if (!term || term.length > 40 || !row.contains(selection.anchorNode) || !row.contains(selection.focusNode) || !glossaryWritable(ctx.server)) return;
    const menu = el('div', 'glossary-selection'), ask = el('button', 'btn', 'What does this mean?'), add = el('button', 'btn', 'Add to glossary'); ask.type = add.type = 'button';
    ask.onclick = async e => { e.stopPropagation(); ask.disabled = true; try { await writeGlossary(ctx.server, ctx.board, 'POST', '/ask', { term, message_id: Number(row.dataset.messageId) }); menu.remove(); } catch (err) { ask.disabled = false; menu.append(el('p', '', err.message)); } };
    add.onclick = async e => { e.stopPropagation(); menu.remove(); await window.showSettingsModal?.('glossary'); (await importOnce('./glossary_settings.js')).openGlossary(ctx, null, term); };
    menu.append(ask, add); const b = selection.getRangeAt(0).getBoundingClientRect(); menu.style.left = `${Math.max(8, Math.min(b.left, innerWidth - 300))}px`; menu.style.top = `${Math.max(8, Math.min(b.bottom + 4, innerHeight - 100))}px`; document.body.append(menu);
}

document.addEventListener('pointerdown', e => { if (!e.target.closest('.glossary-selection')) document.querySelector('.glossary-selection')?.remove(); });

onAccountForgotten(() => { closeCard(); document.querySelector('.glossary-selection')?.remove(); for (const [root,b] of bindings) { b.observer.disconnect(); b.viewport?.disconnect(); clearTimeout(b.timer); unwrap(root); root.classList.remove('glossary-item','glossary-opened'); } bindings.clear(); });
