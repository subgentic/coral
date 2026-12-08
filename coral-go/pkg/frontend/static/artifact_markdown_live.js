/* Live editing in the rendered preview (spike, task #25083). Loaded only when the person picks Live.
 * Each Markdown block the model found is its own contenteditable. Only a block the person changed is
 * turned back into Markdown, and only its source range is replaced: every other byte is untouched.
 * The converter is a whitelist: any element it does not know keeps its block read-only. */
import { importOnce } from './import_once.js';
import { el } from './dom_el.js';
const M = await importOnce('./artifact_markdown_model.js');

const CANON = { B: 'STRONG', I: 'EM', S: 'DEL' };
const canon = tag => CANON[tag] || tag;
const LISTS = new Set(['UL', 'OL']);
const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'LI']);
const KNOWN = new Set([...BLOCKS, 'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'CODE', 'A', 'BR', 'SPAN']);
const LIVE_TYPES = /^(?:paragraph|heading|list|blockquote)$/;
const SAFE_LINK = /^(?:https?:\/\/|mailto:)[^\s<>]+$/i;

/** Why this block cannot be edited live ('' when it can). */
export function liveReason(block, prose) {
    if (!LIVE_TYPES.test(block.type)) return ({ table: 'Table', code: 'Code block', html: 'Raw HTML', frontmatter: 'Front matter', definition: 'Reference definition', hr: 'Divider' })[block.type] || 'Unsupported block';
    if (M.HIDDEN.test(block.raw)) return 'Hidden or bidirectional characters';
    for (const e of prose.querySelectorAll('*')) {
        if (!KNOWN.has(e.tagName)) return e.tagName === 'IMG' ? 'Image' : e.tagName === 'INPUT' ? 'Task list' : e.tagName === 'PRE' ? 'Code block' : `${e.tagName.toLowerCase()} element`;
        if (e.tagName === 'SPAN' && (e.title || '').startsWith('Link not opened: ') && !block.raw.includes(e.title.slice(17))) return 'A link the preview rewrites';
        if (e.tagName === 'A' && e.hasAttribute('href') && !block.raw.includes(e.getAttribute('href'))) return 'A link the preview rewrites';
    }
    if (prose.querySelector('li blockquote, li h1, li h2, li h3, li h4, li h5, li h6')) return 'A quote or heading inside a list item';
    return '';
}

// ---------- HTML to Markdown (one block at a time) ----------
function escText(text) {
    // Escape only what could start Markdown: a backslash before punctuation, backticks, an opening bracket or tag, stars that can open emphasis, word-edge underscores.
    return text.replace(/\u00a0/g, ' ')
        .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\[/g, '\\[')
        .replace(/<(?=[A-Za-z/!?])/g, '\\<')
        .replace(/\*/g, (m, i, t) => (/\s/.test(t[i - 1] || 'x') && /\s/.test(t[i + 1] || 'x')) ? '*' : '\\*')
        .replace(/_/g, (m, i, t) => (/\w/.test(t[i - 1] || ' ') && /\w/.test(t[i + 1] || ' ')) ? '_' : '\\_')
        .replace(/~~/g, '\\~\\~')
        .replace(/&(?=#?\w+;)/g, '\\&');
}
function wrap(inner, mark) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner;
}
function codeSpan(text) {
    const runs = text.match(/`+/g) || [], fence = '`'.repeat(Math.max(0, ...runs.map(r => r.length)) + 1), pad = /^`|`$/.test(text) || /^ .* $/.test(text) ? ' ' : '';
    return fence + pad + text.replace(/\n/g, ' ') + pad + fence;
}
const dest = href => /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
function link(a, st) {
    const href = a.getAttribute('href') || '', inner = inline(a, st);
    if (!href) return inner;
    if (a.textContent === href && /^https?:\/\//i.test(href)) return `<${href}>`;
    const title = a.getAttribute('title');
    return `[${inner}](${dest(href)}${title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : ''})`;
}
// The preview shows a link it will not open as "words (destination)"; the destination is in its title, so the link is written back as it was.
function unopened(span, st) {
    const href = span.title.slice(17), text = span.textContent, words = text.endsWith(` (${href})`) ? text.slice(0, -(href.length + 3)) : text;
    return `[${escText(words)}](${dest(href)})`;
}
function inline(node, st) {
    let out = '';
    for (const n of node.childNodes) {
        if (n.nodeType === 3) out += escText(n.data);
        else if (n.nodeType === 1) {
            switch (canon(n.tagName)) {
                case 'BR': out += st.br; break;
                case 'STRONG': out += wrap(inline(n, st), '**'); break;
                case 'EM': out += wrap(inline(n, st), '*'); break;
                case 'DEL': out += wrap(inline(n, st), '~~'); break;
                case 'CODE': out += codeSpan(n.textContent); break;
                case 'A': out += link(n, st); break;
                default: out += n.tagName === 'SPAN' && (n.title || '').startsWith('Link not opened: ') ? unopened(n, st) : inline(n, st); // other spans are transparent
            }
        }
    }
    return out;
}
// A leading marker typed as words must not become structure.
const lineStarts = text => text.split('\n').map(line => line.replace(/^(\s*)(#{1,6}(?=\s|$)|>|[-+](?=\s)|\d+(?=[.)](?:\s|$))|-{3,}\s*$|={3,}\s*$)/, '$1\\$2')).join('\n');
function trimBreaks(el) { while (el.lastChild && (el.lastChild.nodeName === 'BR' || (el.lastChild.nodeType === 3 && !el.lastChild.data.trim() && el.lastChild.previousSibling))) el.lastChild.remove(); }
function paragraphText(el, st) { trimBreaks(el); return lineStarts(inline(el, st)).trim(); }
function listMd(list, st) {
    const ordered = list.tagName === 'OL'; let n = Number(list.getAttribute('start')) || 1; const out = [];
    for (const li of list.children) {
        if (li.tagName !== 'LI') continue;
        const marker = ordered ? `${st.sameNum ? 1 : n}${st.delim}` : st.bullet, pad = ' '.repeat(marker.length + 1), paras = [], nested = []; let run = [];
        const flush = () => { if (!run.length) return; const holder = li.ownerDocument.createElement('p'); run.forEach(x => holder.append(x.cloneNode(true))); const t = paragraphText(holder, st); if (t) paras.push(t); run = []; };
        for (const child of li.childNodes) {
            if (child.nodeType === 1 && LISTS.has(child.tagName)) { flush(); nested.push(listMd(child, st)); }
            else if (child.nodeType === 1 && (child.tagName === 'P' || child.tagName === 'DIV')) { flush(); const t = paragraphText(child.cloneNode(true), st); if (t) paras.push(t); }
            else run.push(child);
        }
        flush();
        if (!paras.length && !nested.length) continue;
        n++;
        const lines = [];
        paras.forEach((t, i) => { if (i) lines.push(''); t.split('\n').forEach((l, j) => lines.push((i === 0 && j === 0 ? marker + ' ' : l ? pad : '') + l)); });
        if (!paras.length) lines.push(marker);
        for (const sub of nested) sub.split('\n').forEach(l => lines.push(l ? pad + l : l));
        out.push(lines.join('\n'));
    }
    return out.join('\n');
}
function blocksMd(parent, st) {
    const out = []; let run = [];
    const flush = () => { if (!run.length) return; const holder = parent.ownerDocument.createElement('p'); run.forEach(x => holder.append(x.cloneNode(true))); const t = paragraphText(holder, st); if (t) out.push(t); run = []; };
    for (const n of parent.childNodes) {
        if (n.nodeType !== 1 || !BLOCKS.has(n.tagName)) { run.push(n); continue; }
        flush();
        if (/^H[1-6]$/.test(n.tagName)) { const t = paragraphText(n.cloneNode(true), st); if (t) out.push('#'.repeat(Number(n.tagName[1])) + ' ' + t.replace(/\n/g, ' ')); }
        else if (LISTS.has(n.tagName)) { const t = listMd(n, st); if (t) out.push(t); }
        else if (n.tagName === 'BLOCKQUOTE') { const t = blocksMd(n, st).join('\n\n'); if (t) out.push(t.split('\n').map(l => l ? '> ' + l : '>').join('\n')); }
        else if ([...n.children].some(c => BLOCKS.has(c.tagName))) out.push(...blocksMd(n, st));
        else { const t = paragraphText(n.cloneNode(true), st); if (t) out.push(t); }
    }
    flush(); return out;
}
function mergeInline(parent) {
    for (let n = parent.firstChild; n;) {
        const next = n.nextSibling;
        if (n.nodeType === 1) {
            mergeInline(n);
            if (next && next.nodeType === 1 && ['STRONG', 'EM', 'DEL', 'CODE'].includes(canon(n.tagName)) && canon(next.tagName) === canon(n.tagName)) { while (next.firstChild) n.append(next.firstChild); next.remove(); continue; }
        }
        n = next;
    }
}
/** The Markdown style this block already uses, so a re-written block keeps it. */
export function styleOf(raw) {
    return { bullet: (/^\s*([-*+])\s/m.exec(raw) || [])[1] || '-', delim: (/^\s*\d+([.)])\s/m.exec(raw) || [])[1] || '.', sameNum: /^\s*1[.)]\s[\s\S]*^\s*1[.)]\s/m.test(raw), br: /\\\n/.test(raw) && !/ {2}\n/.test(raw) ? '\\\n' : '  \n' };
}
/** Markdown for one block element (a clone is converted, the live DOM is never touched). */
export function blockMarkdown(prose, raw) {
    const clone = prose.cloneNode(true); clone.normalize(); mergeInline(clone);
    return blocksMd(clone, styleOf(raw)).join('\n\n');
}
const norm = s => s.replace(/\s+/g, ''); // the words and marks must match; the whitespace the renderer adds between blocks need not

/** Mount Live editing. Returns { toolbar, destroy }. */
export function mountLive({ model, documentHost, render, getSource, setSource, say, toolbarHost }) {
    const entries = []; let last = null, range = null, composing = false, dead = false;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    const tool = el('div', 'amd-live-tools'); tool.setAttribute('role', 'toolbar'); tool.setAttribute('aria-label', 'Formatting');
    const buttons = {};
    const add = (key, label, text, run) => { const b = el('button', 'btn btn-small amd-live-' + key, text); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.addEventListener('pointerdown', e => e.preventDefault()); b.addEventListener('click', run); tool.append(b); buttons[key] = b; return b; };
    const withSelection = fn => {
        const host = last && last.isConnected ? last : null; if (!host) { say('Click into the text you want to format first.', true); return; }
        const s = getSelection(), kept = s.rangeCount && host.contains(s.anchorNode) && document.activeElement === host; host.focus(); if (range && !kept) { s.removeAllRanges(); s.addRange(range); } // a toolbar button moved focus away; the key shortcuts did not
        fn(host); sync(host); refresh();
    };
    const exec = (cmd, value) => withSelection(() => document.execCommand(cmd, false, value));
    add('bold', 'Bold (Ctrl+B)', 'B', () => exec('bold')).style.fontWeight = '700';
    Object.assign(add('italic', 'Italic (Ctrl+I)', 'I', () => exec('italic')).style, { fontStyle: 'italic', fontFamily: 'Georgia, serif' });
    add('heading', 'Heading', 'H', () => withSelection(() => document.execCommand('formatBlock', false, /^h[1-6]$/.test(document.queryCommandValue('formatBlock')) ? 'p' : 'h2')));
    add('bullets', 'Bulleted list', '• List', () => exec('insertUnorderedList'));
    add('ordered', 'Numbered list', '1. List', () => exec('insertOrderedList'));
    const linkRow = el('div', 'amd-live-linkrow'); linkRow.hidden = true;
    const linkLabel = el('label', null, 'Link address '), linkInput = el('input'); linkInput.type = 'url'; linkInput.placeholder = 'https://'; linkInput.autocomplete = 'off'; linkLabel.append(linkInput);
    const linkApply = el('button', 'btn btn-small btn-primary', 'Apply'), linkRemove = el('button', 'btn btn-small', 'Remove link'), linkCancel = el('button', 'btn btn-small', 'Cancel');
    for (const b of [linkApply, linkRemove, linkCancel]) b.type = 'button';
    linkRow.append(linkLabel, linkApply, linkRemove, linkCancel);
    const hideLink = () => { linkRow.hidden = true; buttons.link.setAttribute('aria-expanded', 'false'); };
    add('link', 'Link (Ctrl+K)', 'Link', () => { if (!range || range.collapsed) { say('Select the words to link first.', true); return; } linkRow.hidden = false; buttons.link.setAttribute('aria-expanded', 'true'); linkInput.value = ''; linkInput.focus(); }).setAttribute('aria-expanded', 'false');
    linkApply.addEventListener('click', () => { const url = linkInput.value.trim(); if (!SAFE_LINK.test(url)) { say('A link needs an https:// or mailto: address.', true); linkInput.focus(); return; } hideLink(); exec('createLink', url); });
    linkRemove.addEventListener('click', () => { hideLink(); exec('unlink'); });
    linkCancel.addEventListener('click', () => { hideLink(); last?.focus(); });
    linkInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); linkApply.click(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); linkCancel.click(); } });
    toolbarHost.replaceChildren(tool, linkRow);
    const refresh = () => {
        const on = k => { try { return document.queryCommandState(k); } catch { return false; } };
        buttons.bold.setAttribute('aria-pressed', String(!!last && on('bold'))); buttons.italic.setAttribute('aria-pressed', String(!!last && on('italic')));
    };
    const onSelection = () => {
        const s = getSelection(); if (!s.rangeCount) return; const r = s.getRangeAt(0), host = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer.closest?.('[data-live]') : r.commonAncestorContainer.parentElement?.closest('[data-live]');
        if (host && documentHost.contains(host)) { last = host; range = r.cloneRange(); refresh(); }
    };
    document.addEventListener('selectionchange', onSelection);

    // ---------- blocks ----------
    const references = model.references; const source0 = getSource();
    const eol = source0.includes('\r\n') ? '\r\n' : '\n';
    for (const block of model.blocks) {
        const section = el('section', 'amd-block'), prose = render(block.raw, references), reason = liveReason(block, prose);
        if (reason) { if (block.type !== 'hr') section.append(el('p', 'amd-readonly', `${reason} — read-only here; use Raw text or Rendered text`)); section.append(prose); documentHost.append(section); continue; }
        const src0 = source0.slice(block.start, block.end), lead = /^\s*/.exec(src0)[0], tail = /\s*$/.exec(src0)[0];
        const entry = { block, prose, section, src0, lead, tail, start: block.start, end: block.end, md0: '', md: '', timer: 0 };
        entry.md0 = entry.md = blockMarkdown(prose, block.raw);
        const label = { paragraph: 'Edit paragraph', heading: 'Edit heading', list: 'Edit list', blockquote: 'Edit quote' }[block.type];
        prose.contentEditable = 'true'; prose.dataset.live = String(entries.length); prose.setAttribute('role', 'textbox'); prose.setAttribute('aria-multiline', 'true'); prose.setAttribute('aria-label', label); prose.tabIndex = 0; prose.spellcheck = true;
        prose.classList.add('amd-live-block');
        prose.addEventListener('input', () => { entry.dirty = true; mark(); if (composing) return; clearTimeout(entry.timer); entry.timer = setTimeout(() => sync(prose), 120); });
        prose.addEventListener('compositionstart', () => { composing = true; });
        prose.addEventListener('compositionend', () => { composing = false; clearTimeout(entry.timer); entry.timer = setTimeout(() => sync(prose), 0); });
        prose.addEventListener('blur', () => sync(prose));
        prose.addEventListener('beforeinput', e => { if (e.inputType === 'insertFromDrop' || M.HIDDEN.test(e.data || '')) { e.preventDefault(); say('Use plain words without hidden characters.', true); } });
        prose.addEventListener('drop', e => e.preventDefault());
        prose.addEventListener('paste', e => {
            e.preventDefault(); const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
            if (M.HIDDEN.test(text)) { say('Paste words without hidden characters.', true); return; }
            document.execCommand('insertText', false, text);
        });
        prose.addEventListener('keydown', e => {
            const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
            if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); buttons.bold.click(); }
            else if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); buttons.italic.click(); }
            else if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); buttons.link.click(); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); prose.blur(); }
            else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !mod && !e.altKey) edge(prose, e);
        });
        section.append(prose); documentHost.append(section); entries.push(entry);
    }
    function mark() { documentHost.dataset.liveSynced = String(!entries.some(e => e.dirty)); } // 'true' once every typed change is in the source
    mark();
    // Arrow keys step into the neighbouring block at the first or last line.
    function edge(host, e) {
        const s = getSelection(); if (!s.rangeCount || !s.isCollapsed) return;
        const up = e.key === 'ArrowUp', probe = document.createRange(); probe.selectNodeContents(host); probe.collapse(up);
        const caret = s.getRangeAt(0).getBoundingClientRect(), edgeRect = probe.getBoundingClientRect(), line = Math.max(caret.height, 16);
        if (caret.height && Math.abs((up ? caret.top - edgeRect.top : edgeRect.bottom - caret.bottom)) > line * 0.8) return;
        const hosts = [...documentHost.querySelectorAll('[data-live]')], at = hosts.indexOf(host), next = hosts[at + (up ? -1 : 1)]; if (!next) return;
        e.preventDefault(); next.focus(); const r = document.createRange(); r.selectNodeContents(next); r.collapse(up); s.removeAllRanges(); s.addRange(r);
    }
    function sync(host) {
        if (dead) return; const entry = entries[Number(host.dataset.live)]; if (!entry) return; clearTimeout(entry.timer); entry.dirty = false; mark();
        for (const h of host.querySelectorAll('h1,h2,h3,h4,h5,h6')) h.setAttribute('aria-level', String(Math.min(6, 2 + Number(h.nodeName[1]))));
        let md; try { md = blockMarkdown(host, entry.block.raw); } catch (error) { say(error.message, true); return; }
        if (md === entry.md) return;
        if (M.HIDDEN.test(md)) { say('Hidden or bidirectional characters cannot be inserted.', true); return; }
        const current = getSource(), joined = md.replace(/\n/g, eol);
        const replacement = md === entry.md0 ? entry.src0 : md ? entry.lead + joined + entry.tail : entry.tail;
        const next = current.slice(0, entry.start) + replacement + current.slice(entry.end);
        if (new TextEncoder().encode(next).length > M.MAX_BYTES) { say('Markdown editing is limited to 2 MiB; this change is not kept.', true); return; }
        const delta = replacement.length - (entry.end - entry.start); entry.end += delta;
        for (let i = Number(host.dataset.live) + 1; i < entries.length; i++) { entries[i].start += delta; entries[i].end += delta; }
        entry.md = md; setSource(next);
        // The same words must read back from the new Markdown; if not, say so rather than hide it.
        const back = render(md, references), lossy = norm(back.textContent) !== norm(host.textContent) || back.querySelectorAll('a').length !== host.querySelectorAll('a').length;
        host.classList.toggle('amd-live-lossy', lossy);
        if (lossy) say('This block may not read back exactly as Markdown. Check it in Raw text before saving.', true);
    }
    return { toolbar: tool, entries, flushPending: () => entries.forEach(e => e.dirty && e.prose.isConnected && sync(e.prose)), destroy() { dead = true; document.removeEventListener('selectionchange', onSelection); entries.forEach(e => clearTimeout(e.timer)); } };
}
