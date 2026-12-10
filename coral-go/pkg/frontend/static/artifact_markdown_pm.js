/* Live editing in the rendered Markdown, on ProseMirror (task #25130; the spike, task #25083). Loaded only when the person picks Live: the editor library (vendor/prosemirror) and this file come with that choice.
 * The file's Markdown is read by the page's own renderer, block by block (marked, as the preview does), and each editable block becomes a ProseMirror node. A block the person did not change is written back
 * with its original bytes; the blocks they changed are written back as Markdown (artifact_markdown_pm_md.js), keeping the bullet, numbering, hard-break and fence style the block had.
 * A table is edited in place (task #25335): its cells take words, bold, italic, code and links; Tab and Shift+Tab move between cells; rows and columns are added and removed from the toolbar; it is written
 * back as a GitHub pipe table. Front matter, raw HTML, images, task lists, reference definitions, dividers, and blocks with hidden characters are drawn as they render and stay read-only (Raw text edits them). */
import { importOnce } from './import_once.js';
import { el } from './dom_el.js';
// The editor library loads here, not from vendor_loader.js: that module is on the start path, and this file loads only when the person picks Live. The URL is fixed, never from page data.
let pmLoad = null;
const loadProseMirror = () => {
    if (window.CoralPM) return Promise.resolve(window.CoralPM);
    if (!pmLoad) pmLoad = new Promise((resolve, reject) => {
        const s = document.createElement('script'); s.src = new URL('./vendor/prosemirror/prosemirror-bundle.js', import.meta.url).href;
        s.onload = () => window.CoralPM ? resolve(window.CoralPM) : reject(new Error('The editor did not initialise'));
        s.onerror = () => reject(new Error('The editor could not load'));
        document.head.append(s);
    }).catch(e => { pmLoad = null; throw e; });
    return pmLoad;
};
const M = await importOnce('./artifact_markdown_model.js');
const MD = await importOnce('./artifact_markdown_pm_md.js');

const SAFE_LINK = /^(?:https?:\/\/|mailto:)[^\s<>]+$/i;
const norm = s => s.replace(/\s+/g, '');

export function makeSchema(PM) {
    return new PM.Schema({
        nodes: {
            doc: { content: 'block+' },
            paragraph: { content: 'inline*', group: 'block', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
            heading: { attrs: { level: { default: 2 } }, content: 'inline*', group: 'block', defining: true,
                parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: 'h' + level, attrs: { level } })), toDOM: node => ['h' + node.attrs.level, 0] },
            blockquote: { content: 'block+', group: 'block', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
            code_block: { content: 'text*', marks: '', group: 'block', code: true, defining: true, attrs: { lang: { default: '' } },
                parseDOM: [{ tag: 'pre', preserveWhitespace: 'full', getAttrs: dom => ({ lang: (/language-(\S+)/.exec((dom.querySelector('code') || {}).className || '') || [])[1] || '' }) }],
                toDOM: node => ['pre', { 'data-lang': node.attrs.lang }, ['code', 0]] },
            bullet_list: { content: 'list_item+', group: 'block', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
            ordered_list: { content: 'list_item+', group: 'block', attrs: { order: { default: 1 } },
                parseDOM: [{ tag: 'ol', getAttrs: dom => ({ order: Number(dom.getAttribute('start')) || 1 }) }], toDOM: node => node.attrs.order === 1 ? ['ol', 0] : ['ol', { start: node.attrs.order }, 0] },
            list_item: { content: 'paragraph block*', defining: true, parseDOM: [{ tag: 'li' }], toDOM: () => ['li', 0] },
            // A GitHub table: one cell type, the first row its header. A cell holds words with marks, never a line break (a pipe table cannot hold one). The wrapper scrolls a wide table sideways.
            table: { content: 'table_row+', group: 'block', isolating: true, parseDOM: [{ tag: 'table' }], toDOM: () => ['div', { class: 'md amd-table' }, ['table', ['tbody', 0]]] },
            table_row: { content: 'table_cell+', parseDOM: [{ tag: 'tr' }], toDOM: () => ['tr', 0] },
            table_cell: { content: 'text*', isolating: true, attrs: { header: { default: false }, align: { default: null } },
                parseDOM: ['th', 'td'].map(tag => ({ tag, getAttrs: dom => ({ header: tag === 'th', align: /^(left|center|right)$/.test(dom.getAttribute('align') || '') ? dom.getAttribute('align') : null }) })),
                toDOM: node => [node.attrs.header ? 'th' : 'td', node.attrs.align ? { align: node.attrs.align } : {}, 0] },
            raw_block: { group: 'block', atom: true, selectable: true, draggable: false, attrs: { index: { default: 0 } }, toDOM: node => ['div', { 'data-raw': String(node.attrs.index) }] },
            text: { group: 'inline' },
            hard_break: { inline: true, group: 'inline', selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
        },
        marks: {
            link: { attrs: { href: {}, title: { default: null } }, inclusive: false,
                parseDOM: [{ tag: 'a[href]', getAttrs: dom => { const href = dom.getAttribute('href') || ''; return SAFE_LINK.test(href) ? { href, title: dom.getAttribute('title') } : false; } }],
                toDOM: mark => ['a', { href: mark.attrs.href, title: mark.attrs.title }, 0] },
            em: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
            strong: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
            del: { parseDOM: [{ tag: 'del' }, { tag: 's' }], toDOM: () => ['del', 0] },
            code: { parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
        },
    });
}

/** Where the selection is in a table: the table's position and node, and the row and column of the cell; null outside a table. */
export function cellAt(state) {
    const $p = state.selection.$from;
    for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === 'table_cell') return { pos: $p.before(d - 2), table: $p.node(d - 2), row: $p.index(d - 2), col: $p.index(d - 1) };
    return null;
}
/** The table commands (task #25335), as ProseMirror commands: Tab and Shift+Tab between cells (Tab in the last cell adds a row), and a row or column added after, or removed at, the selection.
 * Each rebuilds the table rectangular, its first row the header, and puts the cursor at the end of the cell it means. */
export function tableCommands(PM, schema) {
    const { table, table_row, table_cell } = schema.nodes;
    const grid = t => { const rows = []; t.forEach(r => { const cells = []; r.forEach(c => cells.push(c)); rows.push(cells); }); return rows; };
    const cellEnd = (t, tablePos, row, col) => { let pos = tablePos + 1; for (let r = 0; r < row; r++) pos += t.child(r).nodeSize; pos += 1; const tr = t.child(row); for (let c = 0; c < col; c++) pos += tr.child(c).nodeSize; return pos + 1 + tr.child(col).content.size; };
    const place = (tr, at, row, col) => { const t = tr.doc.nodeAt(at); return tr.setSelection(PM.TextSelection.create(tr.doc, cellEnd(t, at, row, col))).scrollIntoView(); };
    const rebuild = (state, dispatch, cur, rows, row, col) => {
        if (dispatch) {
            const made = table.create(null, rows.map((cells, r) => table_row.create(null, cells.map(c => c.attrs.header === (r === 0) ? c : table_cell.create({ ...c.attrs, header: r === 0 }, c.content)))));
            dispatch(place(state.tr.replaceWith(cur.pos, cur.pos + cur.table.nodeSize, made), cur.pos, row, col));
        }
        return true;
    };
    const blank = (header, align) => table_cell.create({ header, align });
    const addRow = (state, dispatch) => { const cur = cellAt(state); if (!cur) return false; const rows = grid(cur.table), at = cur.row + 1; rows.splice(at, 0, rows[0].map(c => blank(false, c.attrs.align))); return rebuild(state, dispatch, cur, rows, at, Math.min(cur.col, rows[at].length - 1)); };
    const removeRow = (state, dispatch) => { const cur = cellAt(state); if (!cur || cur.row === 0) return false; const rows = grid(cur.table); rows.splice(cur.row, 1); return rebuild(state, dispatch, cur, rows, cur.row - 1, cur.col); };
    const addColumn = (state, dispatch) => { const cur = cellAt(state); if (!cur) return false; const rows = grid(cur.table).map((cells, r) => { cells.splice(cur.col + 1, 0, blank(r === 0, null)); return cells; }); return rebuild(state, dispatch, cur, rows, cur.row, cur.col + 1); };
    const removeColumn = (state, dispatch) => { const cur = cellAt(state); if (!cur || cur.table.child(0).childCount < 2) return false; const rows = grid(cur.table).map(cells => { cells.splice(cur.col, 1); return cells; }); return rebuild(state, dispatch, cur, rows, cur.row, Math.max(0, cur.col - 1)); };
    const move = step => (state, dispatch) => {
        const cur = cellAt(state); if (!cur) return false;
        const width = cur.table.child(0).childCount, index = cur.row * width + cur.col + step;
        if (index < 0) return true; // Shift+Tab in the first cell stays there
        if (index >= cur.table.childCount * width) { // Tab in the last cell adds a row and goes to its first cell
            const rows = grid(cur.table); rows.push(rows[0].map(c => blank(false, c.attrs.align)));
            return rebuild(state, dispatch, cur, rows, rows.length - 1, 0);
        }
        if (dispatch) dispatch(place(state.tr, cur.pos, Math.floor(index / width), index % width));
        return true;
    };
    return { nextCell: move(1), prevCell: move(-1), addRow, removeRow, addColumn, removeColumn, inTable: state => !!cellAt(state) };
}
/** True when every table of the document is rectangular with at least one cell: an edit that would break one (a delete across cells) is not taken. */
export function tablesSound(doc) {
    let ok = true;
    doc.descendants(n => { if (!ok || n.type.name !== 'table') return n.type.name !== 'table'; const w = n.child(0).childCount; n.forEach(r => { if (r.childCount !== w) ok = false; }); return false; });
    return ok;
}

/** The document the model's blocks make: one node per source block, plus what is needed to write it back. Pure of the view, so a test can run it. */
export function buildDoc(PM, schema, model, render, source) {
    const parser = PM.DOMParser.fromSchema(schema), blocks = model.blocks, nodes = [], orig = [], raws = new Map();
    blocks.forEach((block, i) => {
        const prose = render(block.raw, model.references), from = i === 0 ? 0 : block.start, to = i + 1 < blocks.length ? blocks[i + 1].start : source.length;
        let reason = MD.liveReason(block, prose), node = null;
        if (!reason) {
            const doc = parser.parse(prose);
            if (doc.childCount === 1 && doc.firstChild.type.name !== 'raw_block') node = doc.firstChild; else reason = 'Not one editable block';
            // the renderer ends a code block's text with a newline; the file's block does not, and the editor should not show an empty last line
            if (node && node.type.name === 'code_block' && node.textContent.endsWith('\n')) { const text = node.textContent.slice(0, -1); node = node.type.create(node.attrs, text ? schema.text(text) : null); }
        }
        if (!node) { node = schema.nodes.raw_block.create({ index: i }); raws.set(i, { prose, reason }); }
        nodes.push(node); orig.push({ node, seg: source.slice(from, to), raw: block.raw, rawBlock: node.type.name === 'raw_block' });
    });
    return { doc: schema.nodes.doc.create(null, nodes), orig, raws };
}

/** Which blocks of the document are the original blocks, in order, and where the rest are new, changed or gone: [{oFrom, oTo, kFrom, kTo}] (original blocks oFrom..oTo replaced by the document's blocks kFrom..kTo).
 * A block the person did not touch is the same node (or an equal one, after an undo); a short look-ahead finds the next one after each change, so two edits far apart leave everything between them alone. */
export function changedRegions(kids, orig) {
    const regions = [], WINDOW = 200; let i = 0, j = 0;
    while (i < kids.length && j < orig.length) {
        if (kids[i].eq(orig[j].node)) { i++; j++; continue; }
        let found = null;
        for (let skip = 1; skip <= WINDOW && !found; skip++) {
            for (let a = 0; a <= skip && !found; a++) {
                const b = skip - a; if (i + a >= kids.length || j + b >= orig.length) continue;
                if (kids[i + a].eq(orig[j + b].node)) found = { a, b };
            }
        }
        if (!found) { regions.push({ oFrom: j, oTo: orig.length, kFrom: i, kTo: kids.length }); return regions; }
        regions.push({ oFrom: j, oTo: j + found.b, kFrom: i, kTo: i + found.a }); i += found.a; j += found.b;
    }
    if (i < kids.length || j < orig.length) regions.push({ oFrom: j, oTo: orig.length, kFrom: i, kTo: kids.length });
    return regions;
}

/** The file's text for a document: the original bytes for every block the person left alone, Markdown for the ones they changed, added or removed. */
export function serializeDoc(PM, schema, built, source, doc) {
    if (doc.eq(built.doc)) return { source, changed: [] };
    const { orig } = built, eol = source.includes('\r\n') ? '\r\n' : '\n', kids = [];
    doc.forEach(n => kids.push(n));
    const trail = text => (/(?:\r?\n)*$/.exec(text)[0].match(/\n/g) || []).length;
    const serializer = PM.DOMSerializer.fromSchema(schema), changed = [];
    let out = '', at = 0;
    for (const r of changedRegions(kids, orig)) {
        out += orig.slice(at, r.oFrom).map(o => o.seg).join(''); at = r.oTo;
        const replaced = orig.slice(r.oFrom, r.oTo), styleRaw = (replaced[0] || orig[r.oFrom - 1] || orig[0] || { raw: '' }).raw, parts = [];
        for (const node of kids.slice(r.kFrom, r.kTo)) {
            if (node.type.name === 'raw_block') { parts.push(orig[node.attrs.index].seg.replace(/\s+$/, '')); continue; }
            const holder = document.createElement('div'); holder.append(serializer.serializeNode(node));
            const md = MD.blockMarkdown(holder, styleRaw); if (md) { parts.push(md.replace(/\n/g, eol)); changed.push({ md, text: node.textContent, links: holder.querySelectorAll('a').length }); }
        }
        if (!parts.length) continue;
        const more = r.oTo < orig.length;
        if (out && trail(out) < 2) out += eol.repeat(2 - trail(out));
        const lead = replaced.length ? /^\s*/.exec(replaced[0].seg)[0] : '';
        let tail = replaced.length ? /\s*$/.exec(replaced[replaced.length - 1].seg)[0] : (more ? eol + eol : eol);
        if (more && trail(tail) < 2) tail = eol + eol;
        out += lead + parts.join(eol + eol) + tail;
    }
    out += orig.slice(at).map(o => o.seg).join('');
    return { source: out, changed };
}

// The toolbar's line icons (24 px grid, drawn with the stroke the viewer's header icons use).
const ICON = {
    bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
    italic: 'M11 5h7M6 19h7M14.5 5l-5 14',
    link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
    heading: 'M6 5v14M18 5v14M6 12h12',
    bullets: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
    ordered: 'M10 6h10M10 12h10M10 18h10M4 4.5h1.5V9M4 9h3M4 14.5a1.5 1.5 0 0 1 3 .5L4 19h3',
    quote: 'M5 5v14M10 8h9M10 12h9M10 16h6',
    rowAdd: 'M4 5h16v8H4zM4 9h16M12 15.5v5M9.5 18h5',
    rowRemove: 'M4 5h16v8H4zM4 9h16M9.5 18h5',
    colAdd: 'M4 4h8v16H4zM8 4v16M16 12h5M18.5 9.5v5',
    colRemove: 'M4 4h8v16H4zM8 4v16M16 12h5',
    undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
    redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
};

const svgIcon = d => { const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', d); svg.append(path); return svg; };

export async function mountLive({ model, documentHost, render, getSource, setSource, say, toolbarHost }) {
    const PM = await loadProseMirror(), schema = makeSchema(PM), source0 = getSource(), references = model.references;
    const built = buildDoc(PM, schema, model, render, source0);
    let dirty = false, dead = false, timer = 0, view = null, linkOpen = false;
    const mark = () => { documentHost.dataset.liveSynced = String(!dirty); };
    mark();

    // ---------- toolbar ----------
    const tool = el('div', 'amd-live-tools'); tool.setAttribute('role', 'toolbar'); tool.setAttribute('aria-label', 'Formatting');
    const buttons = {};
    // One set of line icons (task #25549, the Operator's notes): quiet icon buttons, named for a screen reader and on hover, in three groups
    // (words: bold, italic, link; blocks: heading, lists, quote, or the table's row and column buttons; history: undo, redo).
    const group = () => { const g = el('span', 'amd-live-group'); tool.append(g); return g; }, marks = group(), blocks = group(), history = group();
    const add = (key, label, icon, run, into) => { const b = el('button', 'btn btn-icon btn-small btn-quiet amd-live-' + key); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.append(svgIcon(icon)); b.addEventListener('pointerdown', e => e.preventDefault()); b.addEventListener('click', () => { run(); view.focus(); }); into.append(b); buttons[key] = b; return b; };
    const command = cmd => () => cmd(view.state, view.dispatch, view);
    const { strong, em, link } = schema.marks, { bullet_list, ordered_list, list_item, heading, paragraph, blockquote } = schema.nodes;
    const ancestor = (state, test) => { for (let d = state.selection.$from.depth; d > 0; d--) { const n = state.selection.$from.node(d); if (test(n)) return { node: n, depth: d }; } return null; };
    const markOn = (state, type) => { const { from, $from, to, empty } = state.selection; return empty ? !!type.isInSet(state.storedMarks || $from.marks()) : state.doc.rangeHasMark(from, to, type); };
    const toggleList = type => (state, dispatch) => {
        const inList = ancestor(state, n => n.type === bullet_list || n.type === ordered_list);
        if (inList && inList.node.type === type) return PM.liftListItem(list_item)(state, dispatch);
        if (inList) { if (dispatch) dispatch(state.tr.setNodeMarkup(state.selection.$from.before(inList.depth), type, type === ordered_list ? { order: 1 } : null)); return true; }
        return PM.wrapInList(type)(state, dispatch);
    };
    const toggleHeading = (state, dispatch) => (ancestor(state, n => n.type === heading) ? PM.setBlockType(paragraph) : PM.setBlockType(heading, { level: 2 }))(state, dispatch);
    const toggleQuote = (state, dispatch) => (ancestor(state, n => n.type === blockquote) ? PM.lift : PM.wrapIn(blockquote))(state, dispatch);
    add('bold', 'Bold (Ctrl+B)', ICON.bold, command(PM.toggleMark(strong)), marks);
    add('italic', 'Italic (Ctrl+I)', ICON.italic, command(PM.toggleMark(em)), marks);
    add('heading', 'Heading', ICON.heading, command(toggleHeading), blocks);
    add('bullets', 'Bulleted list', ICON.bullets, command(toggleList(bullet_list)), blocks);
    add('ordered', 'Numbered list', ICON.ordered, command(toggleList(ordered_list)), blocks);
    add('quote', 'Quote', ICON.quote, command(toggleQuote), blocks);
    // The table controls (task #25335) take the place of Heading, the lists and Quote while the cursor is in a table, where those do nothing (a cell holds only words): the toolbar keeps its size.
    const T = tableCommands(PM, schema), tableKeys = ['row-add', 'row-remove', 'col-add', 'col-remove'], blockKeys = ['heading', 'bullets', 'ordered', 'quote'];
    add('row-add', 'Add a row below', ICON.rowAdd, command(T.addRow), blocks); add('row-remove', 'Remove this row', ICON.rowRemove, command(T.removeRow), blocks);
    add('col-add', 'Add a column after', ICON.colAdd, command(T.addColumn), blocks); add('col-remove', 'Remove this column', ICON.colRemove, command(T.removeColumn), blocks);
    const linkRow = el('div', 'amd-live-linkrow'); linkRow.hidden = true;
    const linkLabel = el('label', null, 'Link address '), linkInput = el('input'); linkInput.type = 'url'; linkInput.placeholder = 'https://'; linkInput.autocomplete = 'off'; linkLabel.append(linkInput);
    const linkApply = el('button', 'btn btn-small btn-primary', 'Apply'), linkRemove = el('button', 'btn btn-small', 'Remove link'), linkCancel = el('button', 'btn btn-small', 'Cancel');
    for (const b of [linkApply, linkRemove, linkCancel]) b.type = 'button';
    linkRow.append(linkLabel, linkApply, linkRemove, linkCancel);
    const hideLink = () => { linkOpen = false; linkRow.hidden = true; buttons.link.setAttribute('aria-expanded', 'false'); };
    const openLink = () => {
        const { empty, from, to } = view.state.selection;
        if (empty && !markOn(view.state, link)) { say('Select the words to link first.', true); return; }
        linkOpen = true; linkRow.hidden = false; buttons.link.setAttribute('aria-expanded', 'true'); linkInput.value = ''; linkInput.focus();
        void from; void to;
    };
    add('link', 'Link (Ctrl+K)', ICON.link, () => { if (linkOpen) hideLink(); else openLink(); }, marks).setAttribute('aria-expanded', 'false');
    const setLink = href => {
        const { from, to } = view.state.selection, tr = view.state.tr.removeMark(from, to, link);
        view.dispatch(href ? tr.addMark(from, to, link.create({ href })) : tr);
    };
    linkApply.addEventListener('click', () => { const url = linkInput.value.trim(); if (!SAFE_LINK.test(url)) { say('A link needs an https:// or mailto: address.', true); linkInput.focus(); return; } hideLink(); setLink(url); view.focus(); });
    linkRemove.addEventListener('click', () => { hideLink(); setLink(null); view.focus(); });
    linkCancel.addEventListener('click', () => { hideLink(); view.focus(); });
    linkInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); linkApply.click(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); linkCancel.click(); } });
    add('hist-undo', 'Undo (Ctrl+Z)', ICON.undo, command(PM.undo), history); add('hist-redo', 'Redo (Ctrl+Shift+Z)', ICON.redo, command(PM.redo), history);

    toolbarHost.replaceChildren(tool, linkRow);
    const refresh = state => {
        buttons.bold.setAttribute('aria-pressed', String(markOn(state, strong))); buttons.italic.setAttribute('aria-pressed', String(markOn(state, em)));
        buttons.heading.setAttribute('aria-pressed', String(!!ancestor(state, n => n.type === heading)));
        buttons.bullets.setAttribute('aria-pressed', String(!!ancestor(state, n => n.type === bullet_list))); buttons.ordered.setAttribute('aria-pressed', String(!!ancestor(state, n => n.type === ordered_list)));
        buttons.quote.setAttribute('aria-pressed', String(!!ancestor(state, n => n.type === blockquote)));
        buttons['hist-undo'].disabled = !PM.undo(state); buttons['hist-redo'].disabled = !PM.redo(state);
        const inTable = T.inTable(state);
        for (const k of tableKeys) buttons[k].hidden = !inTable;
        for (const k of blockKeys) buttons[k].hidden = inTable;
        if (inTable) { buttons['row-remove'].disabled = !T.removeRow(state); buttons['col-remove'].disabled = !T.removeColumn(state); }
    };

    // ---------- write back ----------
    function sync() {
        if (dead || !view) return; clearTimeout(timer); timer = 0;
        let result; try { result = serializeDoc(PM, schema, built, source0, view.state.doc); } catch (error) { say(error.message, true); return; }
        dirty = false; mark();
        const next = result.source;
        if (next === getSource()) return;
        if (M.HIDDEN.test(result.changed.map(c => c.md).join('')) ) { say('Hidden or bidirectional characters cannot be inserted.', true); return; }
        if (new TextEncoder().encode(next).length > M.MAX_BYTES) { say('Markdown editing is limited to 2 MiB; this change is not kept.', true); return; }
        setSource(next);
        // The same words must read back from the new Markdown; if not, say so rather than hide it.
        for (const c of result.changed.slice(0, 20)) {
            const back = render(c.md, references);
            if (norm(back.textContent) !== norm(c.text) || back.querySelectorAll('a').length !== c.links) { say('A changed block may not read back exactly as Markdown. Check it in Raw text before saving.', true); break; }
        }
    }
    const rawCount = doc => { let n = 0; doc.descendants(node => { if (node.type.name === 'raw_block') n++; }); return n; };
    const specials = host => {
        const walker = document.createTreeWalker(host, 4), found = [];
        while (walker.nextNode()) if (M.HIDDEN.test(walker.currentNode.data)) found.push(walker.currentNode);
        for (const node of found) { const shown = el('span', 'amd-specials', M.visibleSpecials(node.data)); shown.title = 'Hidden or bidirectional characters are shown by code point; this block stays read-only.'; node.replaceWith(shown); }
    };
    const rawView = node => {
        const info = built.raws.get(node.attrs.index), section = el('section', 'amd-pm-raw'), prose = info.prose.cloneNode(true);
        if (info.reason !== 'Divider') section.append(el('p', 'amd-readonly', `${info.reason} — read-only here; use Raw text`));
        specials(prose); section.append(prose); section.dataset.raw = String(node.attrs.index);
        return { dom: section, ignoreMutation: () => true };
    };
    const keys = {
        'Mod-b': PM.toggleMark(strong), 'Mod-i': PM.toggleMark(em), 'Mod-z': PM.undo, 'Mod-y': PM.redo, 'Shift-Mod-z': PM.redo,
        'Mod-k': () => { openLink(); return true; },
        // in a table cell Enter does nothing (a pipe table holds no line break), Tab and Shift+Tab move between cells
        Enter: PM.chainCommands(state => T.inTable(state), PM.splitListItem(list_item)), Tab: PM.chainCommands(T.nextCell, PM.sinkListItem(list_item)), 'Shift-Tab': PM.chainCommands(T.prevCell, PM.liftListItem(list_item)),
        Escape: () => { view.dom.blur(); return true; },
    };
    const plain = text => text.replace(/\r\n?/g, '\n');
    const state = PM.EditorState.create({
        doc: built.doc,
        plugins: [PM.history(), PM.keymap(keys), PM.keymap(PM.baseKeymap), new PM.Plugin({
            filterTransaction: (tr, st) => !tr.docChanged || ((rawCount(tr.doc) >= rawCount(st.doc) || (say('Read-only blocks cannot be removed here; use Raw text.', true), false))
                && (tablesSound(tr.doc) || (say('Use the row and column buttons to change a table\u2019s shape.', true), false))),
        })],
    });
    view = new PM.EditorView(documentHost, {
        state,
        nodeViews: { raw_block: rawView },
        attributes: { class: 'prose prose-doc amd-prose amd-pm', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Document text', spellcheck: 'true' },
        dispatchTransaction(tr) {
            const next = view.state.apply(tr); view.updateState(next); refresh(next);
            if (tr.docChanged) { dirty = true; mark(); clearTimeout(timer); if (!view.composing) timer = setTimeout(sync, 150); }
        },
        handleDrop: () => true,
        handleTextInput: (v, from, to, text) => { if (M.HIDDEN.test(text)) { say('Use plain words without hidden characters.', true); return true; } return false; },
        handlePaste: (v, event) => {
            const text = plain((event.clipboardData && event.clipboardData.getData('text/plain')) || ''); event.preventDefault();
            if (M.HIDDEN.test(text)) { say('Paste words without hidden characters.', true); return true; }
            if (!text) return true;
            const paras = text.split(/\n{2,}/).map(t => t.replace(/\n/g, ' ').trim()).filter(Boolean);
            if (paras.length < 2) { v.dispatch(v.state.tr.insertText(paras[0] || text.trim())); return true; }
            const nodes = paras.map(t => paragraph.create(null, schema.text(t)));
            v.dispatch(v.state.tr.replaceSelection(new PM.Slice(PM.Fragment.from(nodes), 1, 1)).scrollIntoView()); return true;
        },
        handleDOMEvents: { blur: () => { sync(); return false; }, compositionend: () => { setTimeout(sync, 0); return false; } },
    });
    refresh(view.state);
    return {
        toolbar: tool, view,
        focus: () => view.focus(),
        flushPending: () => { if (dirty) sync(); },
        destroy() { dead = true; clearTimeout(timer); view.destroy(); },
    };
}
