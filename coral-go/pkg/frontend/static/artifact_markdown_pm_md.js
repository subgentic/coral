/* The Markdown Live editor's writer (task #25130; tables, task #25335): a ProseMirror block, drawn as DOM, is turned back into Markdown, one block at a time (artifact_markdown_pm.js decides which blocks).
 * A whitelist converter: an element it does not know keeps its block read-only. The style a block already uses (bullet, numbering, hard break, code fence) is kept. */
import { importOnce } from './import_once.js';
const M = await importOnce('./artifact_markdown_model.js');

const CANON = { B: 'STRONG', I: 'EM', S: 'DEL' };
const canon = tag => CANON[tag] || tag;
const LISTS = new Set(['UL', 'OL']);
const BLOCKS = new Set(['P', 'PRE', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'LI', 'TABLE']);
const KNOWN = new Set([...BLOCKS, 'PRE', 'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'CODE', 'A', 'BR', 'SPAN', 'THEAD', 'TBODY', 'TR', 'TH', 'TD']);
const LIVE_TYPES = /^(?:paragraph|heading|list|blockquote|code|table)$/;

/** Why this block cannot be edited live ('' when it can). A fenced code block is editable when the model mapped its body exactly (block.reason is empty). */
export function liveReason(block, prose) {
    if (!LIVE_TYPES.test(block.type)) return ({ table: 'Table', html: 'Raw HTML', frontmatter: 'Front matter', definition: 'Reference definition', hr: 'Divider', code: 'Code block' })[block.type] || 'Unsupported block';
    if (block.type === 'code' && block.reason) return 'Code block';
    if (M.HIDDEN.test(block.raw)) return 'Hidden or bidirectional characters';
    for (const e of prose.querySelectorAll('*')) {
        if (!KNOWN.has(e.tagName)) return e.tagName === 'IMG' ? 'Image' : e.tagName === 'INPUT' ? 'Task list' : `${e.tagName.toLowerCase()} element`;
        if (e.tagName === 'SPAN' && (e.title || '').startsWith('Link not opened: ')) return 'A link the preview does not open';
        if (e.tagName === 'A' && e.hasAttribute('href') && !block.raw.includes(e.getAttribute('href'))) return 'A link the preview rewrites';
        if (block.type === 'table' && e.tagName === 'BR') return 'A line break in a table cell';
    }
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
        const marker = ordered ? `${st.sameNum ? 1 : n}${st.delim}` : st.bullet, pad = ' '.repeat(marker.length + 1), parts = []; let holder = li.ownerDocument.createElement('div');
        const flush = () => { if (holder.childNodes.length) blocksMd(holder, st).forEach(text => parts.push({ text })); holder = li.ownerDocument.createElement('div'); };
        for (const child of li.childNodes) {
            if (child.nodeType === 1 && LISTS.has(child.tagName)) { flush(); parts.push({ nested: listMd(child, st) }); } else holder.append(child.cloneNode(true));
        }
        flush();
        if (!parts.length) continue;
        n++;
        const lines = [];
        parts.forEach((part, i) => {
            if (part.nested && i === 0) lines.push(marker);
            else if (i > 0 && !part.nested) lines.push('');
            (part.nested || part.text).split('\n').forEach((l, j) => lines.push((i === 0 && j === 0 ? marker + ' ' : l ? pad : '') + l));
        });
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
        else if (n.tagName === 'PRE') out.push(fenced(n.textContent.replace(/\n$/, ''), n.getAttribute('data-lang') || '', st));
        else if (LISTS.has(n.tagName)) { const t = listMd(n, st); if (t) out.push(t); }
        else if (n.tagName === 'TABLE') { const t = tableMd(n, st); if (t) out.push(t); }
        else if (n.tagName === 'BLOCKQUOTE') { const t = blocksMd(n, st).join('\n\n'); if (t) out.push(t.split('\n').map(l => l ? '> ' + l : '>').join('\n')); }
        else if ([...n.children].some(c => BLOCKS.has(c.tagName))) out.push(...blocksMd(n, st));
        else { const t = paragraphText(n.cloneNode(true), st); if (t) out.push(t); }
    }
    flush(); return out;
}
// A GitHub pipe table (task #25335): the first row is the header; each column's alignment is kept; a pipe in a cell is escaped (\|, inside a code span too, as GitHub reads it).
function tableMd(table, st) {
    const rows = [...table.querySelectorAll('tr')].map(tr => [...tr.children].filter(c => c.tagName === 'TH' || c.tagName === 'TD'));
    if (!rows.length || !rows[0].length) return '';
    const cell = c => inline(c, st).replace(/\n/g, ' ').trim().replace(/\|/g, '\\|');
    const line = cells => '| ' + cells.join(' | ') + ' |';
    const rule = rows[0].map(c => ({ left: ':---', center: ':---:', right: '---:' })[c.getAttribute('align')] || '---');
    return [line(rows[0].map(cell)), line(rule), ...rows.slice(1).map(r => line(rows[0].map((_, i) => r[i] ? cell(r[i]) : '')))].join('\n');
}
function fenced(text, lang, st) {
    const runs = text.match(new RegExp(st.fence[0] + '{3,}', 'g')) || [], fence = st.fence[0].repeat(Math.max(3, ...runs.map(r => r.length + 1)));
    return `${fence}${lang}\n${text}\n${fence}`;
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
    return { bullet: (/^\s*([-*+])\s/m.exec(raw) || [])[1] || '-', delim: (/^\s*\d+([.)])\s/m.exec(raw) || [])[1] || '.', sameNum: /^\s*1[.)]\s[\s\S]*^\s*1[.)]\s/m.test(raw), fence: /^ {0,3}(~~~)/m.test(raw) ? '~~~' : '```', br: /\\\n/.test(raw) && !/ {2}\n/.test(raw) ? '\\\n' : '  \n' };
}
/** Markdown for one block element (a clone is converted, the live DOM is never touched). */
export function blockMarkdown(prose, raw) {
    const clone = prose.cloneNode(true); clone.normalize(); mergeInline(clone);
    return blocksMd(clone, styleOf(raw)).join('\n\n');
}
