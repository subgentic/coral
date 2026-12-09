// The Markdown Live editor's parse, edit and serialize round trips (task #25130), without a browser: the real vendored ProseMirror and marked, the real artifact_markdown_pm.js, in jsdom.
// On three real documents (the README, a document with tables, a document with code blocks) and a CRLF/BOM fixture:
//  1. a document nobody changed is saved as the original bytes, and so is one whose edit was undone;
//  2. each editable block, written back as Markdown, says what the file said (only soft line wraps and the blank lines of a loose list differ);
//  3. an edit (typing, a bold word, a heading, a new list item, a new or removed paragraph, a code block change) changes only that block's bytes, however far apart two edits are;
//  4. the saved Markdown reads back as the same words; a link that is not https/http/mailto is not kept; hidden characters make a block read-only.
//   node artifact_markdown_pm.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '../..'), STATIC = path.join(ROOT, 'coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, runScripts: 'outside-only' });
globalThis.window = dom.window; globalThis.document = dom.window.document;
dom.window.eval(fs.readFileSync(path.join(STATIC, 'vendor/prosemirror/prosemirror-bundle.js'), 'utf8'));
const PM = dom.window.CoralPM; assert.ok(PM && PM.EditorState && PM.DOMSerializer, 'the vendored bundle defines CoralPM');
const marked = require(path.join(STATIC, 'vendor/marked.min.js'));
const norm = s => s.replace(/\s+/g, '');
// marked's HTML, with the preview's one rewrite that matters here: a link that is not http, https or mailto is not opened (the page shows its words and keeps the address in a title)
const render = (raw, refs) => {
    const d = document.createElement('div'); d.className = 'prose'; d.innerHTML = marked.parse(raw + (refs ? '\n\n' + refs : ''), { gfm: true });
    for (const a of [...d.querySelectorAll('a[href]')]) if (!/^(?:https?:\/\/|mailto:)/i.test(a.getAttribute('href'))) { const span = document.createElement('span'); span.title = 'Link not opened: ' + a.getAttribute('href'); span.append(...a.childNodes); a.replaceWith(span); }
    return d;
};

(async () => {
    const L = await import(pathToFileURL(path.join(STATIC, 'artifact_markdown_pm.js')).href);
    const M = await import(pathToFileURL(path.join(STATIC, 'artifact_markdown_model.js')).href);
    const MD = await import(pathToFileURL(path.join(STATIC, 'artifact_markdown_pm_md.js')).href);
    const schema = L.makeSchema(PM), ser = PM.DOMSerializer.fromSchema(schema);
    const open = source => { const model = M.analyze(source, marked), built = L.buildDoc(PM, schema, model, render, source); return { model, built, source, state: PM.EditorState.create({ doc: built.doc }) }; };
    const save = (o, tr) => L.serializeDoc(PM, schema, o.built, o.source, tr ? tr.doc : o.built.doc).source;
    const kids = doc => { const out = []; doc.forEach((n, offset) => out.push({ n, offset })); return out; };
    const textBlocks = (o, type) => kids(o.built.doc).map((k, i) => ({ ...k, i })).filter(k => k.n.type.name === type);
    // where block i's original bytes are, and a check that a save changed nothing outside it
    const span = (o, i) => { let from = 0; for (let k = 0; k < i; k++) from += o.built.orig[k].seg.length; return [from, from + o.built.orig[i].seg.length]; };
    const onlyIn = (o, saved, i, j = i) => { const [a] = span(o, i), [, b] = span(o, j); const tail = o.source.length - b; assert.equal(saved.slice(0, a), o.source.slice(0, a), `bytes before block ${i} unchanged`); assert.equal(saved.slice(saved.length - tail), o.source.slice(b), `bytes after block ${j} unchanged`); };

    const DOCS = { 'README.md': 'README.md', 'a document with tables (redaction.md)': 'coral-go/agent_docs/redaction.md', 'a document with code blocks (jobs.md)': 'coral-go/agent_docs/jobs.md' };
    for (const [label, rel] of Object.entries(DOCS)) {
        const source = fs.readFileSync(path.join(ROOT, rel), 'utf8'), o = open(source);
        // 1. nobody edited: the original bytes; an edit and its undo: the original bytes
        assert.equal(save(o), source, `${label}: unchanged document is the original bytes`);
        const para = textBlocks(o, 'paragraph').find(k => k.n.textContent.length > 40);
        let tr = o.state.tr.insertText('zz', para.offset + 1); tr = tr.delete(para.offset + 1, para.offset + 3);
        assert.equal(save(o, tr), source, `${label}: an edit that was taken back is the original bytes`);
        // 2. every editable block says what the file said
        let editable = 0, raw = 0; const reasons = new Set();
        o.model.blocks.forEach((block, i) => {
            const orig = o.built.orig[i];
            if (orig.rawBlock) { raw++; reasons.add(o.built.raws.get(i).reason); return; }
            editable++;
            const holder = document.createElement('div'); holder.append(ser.serializeNode(orig.node));
            const md = MD.blockMarkdown(holder, block.raw), want = block.raw.replace(/\r\n/g, '\n').trim();
            const plainOf = t => t.replace(/^[ \t]*(?:>[ \t]?)+/gm, '').replace(/^(\s*)([-*+]|\d+[.)])\s/gm, '$1'); // the quote marks of wrapped lines and the list markers are structure; the words are what must match
            assert.equal(norm(plainOf(md)), norm(plainOf(want)), `${label}: block ${i} (${block.type}) reads back as the same words`);
            if (block.type === 'heading' || block.type === 'code') assert.equal(md, want, `${label}: ${block.type} block ${i} is rewritten exactly`);
        });
        assert.ok(editable >= 10, `${label}: ${editable} editable blocks`);
        console.log(`PASS ${label}: ${editable} editable blocks read back, ${raw} read-only (${[...reasons].join(', ')}), unchanged and undone saves are the original bytes`);
        // 3. one edit in each of several blocks: only that block's bytes change
        const picks = [textBlocks(o, 'paragraph')[1], textBlocks(o, 'heading')[1], textBlocks(o, 'paragraph').at(-2)].filter(Boolean);
        for (const k of picks) {
            const end = k.offset + 1 + k.n.content.size, t = o.state.tr.insertText(' (edited)', end), saved = save(o, t);
            assert.notEqual(saved, source); onlyIn(o, saved, k.i);
            assert.ok(saved.includes(' (edited)'), `${label}: the typed words are in the saved Markdown`);
        }
        // two edits far apart: everything between them is untouched
        const [a, b] = [textBlocks(o, 'paragraph')[0], textBlocks(o, 'paragraph').at(-1)];
        let t2 = o.state.tr.insertText('First: ', a.offset + 1); t2 = t2.insertText(' Last.', t2.mapping.map(b.offset + 1 + b.n.content.size));
        const saved2 = save(o, t2), [, aEnd] = span(o, a.i), [bStart] = span(o, b.i);
        const middle = source.slice(aEnd, bStart); assert.ok(saved2.includes(middle), `${label}: the blocks between two far-apart edits are byte for byte`);
        // bold a word and make a paragraph a heading
        const w = /\b[A-Za-z]{6,}\b/.exec(para.n.textContent), from = para.offset + 1 + w.index;
        const boldSaved = save(o, o.state.tr.addMark(from, from + w[0].length, schema.marks.strong.create())); onlyIn(o, boldSaved, para.i); assert.ok(boldSaved.includes('**' + w[0] + '**'), `${label}: a bold word is ** in the file`);
        const headSaved = save(o, o.state.tr.setNodeMarkup(para.offset, schema.nodes.heading, { level: 2 })); onlyIn(o, headSaved, para.i); assert.ok(headSaved.includes('## ' + para.n.textContent.slice(0, 30)), `${label}: a heading is ## in the file`);
        // remove a paragraph, add one
        const gone = save(o, o.state.tr.delete(para.offset, para.offset + para.n.nodeSize)); assert.ok(!gone.includes(para.n.textContent.slice(0, 40)) || para.n.textContent.length < 41); onlyIn(o, gone, para.i);
        const added = save(o, o.state.tr.insert(para.offset, schema.nodes.paragraph.create(null, schema.text('A brand new paragraph.')))); assert.ok(added.includes('A brand new paragraph.\n\n')); assert.equal(added.replace('A brand new paragraph.\n\n', ''), source, `${label}: a new paragraph adds only its own lines`);
        // 4. the saved Markdown reads back as the same words in the edited block
        const re = render(boldSaved, ''); assert.ok(norm(re.textContent).includes(norm(para.n.textContent)), `${label}: the saved Markdown reads back as the same words`);
        console.log(`PASS ${label}: edits (type, bold, heading, new and removed paragraph, two far apart) change only their own blocks`);
    }

    // A CRLF file with a BOM, a table, a fenced code block with its language, nested lists and a quote
    {
        const src = '\ufeff# Title\r\n\r\nIntro with a [link](https://example.com/a) and `code`.\r\n\r\n- one\r\n- two\r\n  - nested\r\n- three\r\n\r\n> quoted words\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n~~~python\r\nprint(1)\r\n~~~\r\n\r\n1) first\r\n2) second\r\n\r\nEnd.\r\n';
        const o = open(src); assert.equal(save(o), src);
        const k = kids(o.built.doc), types = k.map(x => x.n.type.name); assert.deepEqual(types, ['heading', 'paragraph', 'bullet_list', 'blockquote', 'table', 'code_block', 'ordered_list', 'paragraph']);
        // code block: keeps its ~~~ fence and language
        const code = k[5]; const savedCode = save(o, o.state.tr.insertText('2', code.offset + 1 + code.n.content.size)); assert.equal(savedCode, src.replace('print(1)', 'print(1)2'), 'code block edit keeps the ~~~python fence and CRLF');
        // list: a new nested-free item keeps the bullet and CRLF; the nested item stays
        const list = k[2], item = schema.nodes.list_item.create(null, schema.nodes.paragraph.create(null, schema.text('four')));
        const savedList = save(o, o.state.tr.insert(list.offset + 1 + list.n.content.size, item)); assert.equal(savedList, src.replace('- three\r\n', '- three\r\n- four\r\n'), 'a new list item');
        // ordered list keeps its ")" delimiter
        const ol = k[6], savedOl = save(o, o.state.tr.insert(ol.offset + 1 + ol.n.content.size, schema.nodes.list_item.create(null, schema.nodes.paragraph.create(null, schema.text('third'))))); assert.equal(savedOl, src.replace('2) second\r\n', '2) second\r\n3) third\r\n'), 'a new numbered item keeps the ) delimiter');
        // paragraph with a link and code: an edit keeps both
        const p = k[1], savedP = save(o, o.state.tr.insertText(' More.', p.offset + 1 + p.n.content.size)); assert.equal(savedP, src.replace('`code`.', '`code`. More.'), 'a link and a code span come back as written');
        // the quote: an edit keeps the > and CRLF
        const q = k[3], savedQ = save(o, o.state.tr.insertText('!', q.offset + 2 + q.n.child(0).content.size)); assert.equal(savedQ, src.replace('quoted words', 'quoted words!'), 'a quote keeps its >');
        // special characters typed as words are escaped, not read as structure
        const savedStar = save(o, o.state.tr.insertText(' 2 * 3 and _x_ and <b>', p.offset + 1 + p.n.content.size)); assert.ok(savedStar.includes('\\_x\\_') || savedStar.includes('\\_x_') || savedStar.includes('_x\\_'), 'underscores typed as words are escaped'); assert.ok(savedStar.includes('\\<b>'), 'an angle bracket typed as a word is escaped');
        console.log('PASS CRLF + BOM fixture: code fence, list bullets and delimiters, link, code span, quote and typed punctuation keep their form and line endings');
    }

    // Tables are edited in place (task #25335): an unchanged table is its bytes; an edited cell, a new row, a new column and a removed one are written as a pipe table; a typed | is escaped; Tab moves between cells
    {
        const src = '# Chapters\n\nIntro.\n\n|Chapter|Start|  Notes  |\n|:--|:-:|--:|\n|One|0:00|**bold** and `a\\|b`|\n|Two|1:30||\n\nAfter.\n';
        const o = open(src), k = kids(o.built.doc), t = k.find(x => x.n.type.name === 'table'), T = L.tableCommands(PM, schema);
        assert.ok(t, 'the table is an editable table, not a read-only block'); assert.equal(save(o), src, 'an unchanged table is saved byte for byte');
        assert.equal(t.n.childCount, 3); assert.equal(t.n.child(0).child(0).attrs.header, true); assert.deepEqual([0, 1, 2].map(c => t.n.child(0).child(c).attrs.align), ['left', 'center', 'right']);
        const tableOut = saved => saved.slice(saved.indexOf('| Chapter'), saved.indexOf('\n\nAfter.'));
        const outside = saved => { assert.ok(saved.startsWith('# Chapters\n\nIntro.\n\n'), 'bytes before the table unchanged'); assert.ok(saved.endsWith('\n\nAfter.\n'), 'bytes after the table unchanged'); };
        // a cell's position: table, row r, cell c, then 1 into the cell
        const cellPos = (doc, r, c) => { const tn = doc.nodeAt(t.offset); let p = t.offset + 1; for (let i = 0; i < r; i++) p += tn.child(i).nodeSize; p += 1; for (let i = 0; i < c; i++) p += tn.child(r).child(i).nodeSize; return p + 1; };
        const at = (state, r, c) => state.apply(state.tr.setSelection(PM.TextSelection.create(state.doc, cellPos(state.doc, r, c))));
        const run = (state, cmd) => { let next = state; assert.equal(cmd(state, tr => { next = state.apply(tr); }), true); return next; };
        // an edited cell, with a | typed into it
        let tr = o.state.tr.insertText(' (a|b)', cellPos(o.state.doc, 2, 0) + 3), saved = save(o, tr); outside(saved);
        assert.equal(tableOut(saved), '| Chapter | Start | Notes |\n| :--- | :---: | ---: |\n| One | 0:00 | **bold** and `a\\|b` |\n| Two (a\\|b) | 1:30 |  |', 'an edited cell: a pipe table, the alignment kept, a typed | escaped');
        const back = render(saved, ''); assert.deepEqual([...back.querySelectorAll('tr')].map(r => [...r.children].map(c => c.textContent)), [['Chapter', 'Start', 'Notes'], ['One', '0:00', 'bold and a|b'], ['Two (a|b)', '1:30', '']], 'it reads back as the same cells');
        assert.equal(back.querySelector('td code').textContent, 'a|b', 'a pipe in a code span stays in its cell');
        // bold in a cell
        tr = o.state.tr.addMark(cellPos(o.state.doc, 2, 0), cellPos(o.state.doc, 2, 0) + 3, schema.marks.strong.create()); assert.ok(save(o, tr).includes('| **Two** | 1:30 |  |'), 'bold in a cell');
        // Tab moves to the next cell and on to the next row; Shift+Tab back; Tab in the last cell adds a row
        let st = at(o.state, 1, 0); st = run(st, T.nextCell); assert.deepEqual([L.cellAt(st).row, L.cellAt(st).col], [1, 1]);
        st = run(st, T.nextCell); st = run(st, T.nextCell); assert.deepEqual([L.cellAt(st).row, L.cellAt(st).col], [2, 0], 'Tab at a row end goes to the next row');
        st = run(st, T.prevCell); assert.deepEqual([L.cellAt(st).row, L.cellAt(st).col], [1, 2], 'Shift+Tab goes back');
        st = at(o.state, 2, 2); st = run(st, T.nextCell); assert.deepEqual([L.cellAt(st).row, L.cellAt(st).col], [3, 0], 'Tab in the last cell adds a row and goes to it');
        st = st.apply(st.tr.insertText('Three')); saved = save(o, st); outside(saved);
        assert.ok(tableOut(saved).endsWith('| Two | 1:30 |  |\n| Three |  |  |'), 'the new row: ' + tableOut(saved));
        // add a column after Start, remove it again; remove a row; the header row cannot be removed; nor the last column
        st = run(at(o.state, 0, 1), T.addColumn); st = st.apply(st.tr.insertText('End'));
        assert.equal(tableOut(save(o, st)).split('\n')[0], '| Chapter | Start | End | Notes |', 'a new column with its header'); assert.equal(tableOut(save(o, st)).split('\n')[1], '| :--- | :---: | --- | ---: |');
        assert.ok(L.tablesSound(st.doc));
        st = run(st, T.removeColumn); assert.equal(save(o, st), src, 'the column removed again: the table is as it was, so its bytes are too');
        st = run(at(o.state, 2, 1), T.removeRow); assert.ok(!save(o, st).includes('Two'), 'a row removed');
        assert.equal(T.removeRow(at(o.state, 0, 0)), false, 'the header row is not removed');
        const one = open('| A |\n|---|\n| 1 |\n'), oneT = L.tableCommands(PM, schema); const ost = one.state.apply(one.state.tr.setSelection(PM.TextSelection.create(one.state.doc, 3)));
        assert.equal(oneT.removeColumn(ost), false, 'the last column is not removed');
        // a table with a line break in a cell stays read-only
        assert.equal(open('| A |\n|---|\n| x<br>y |\n').built.orig[0].rawBlock, true, 'a line break in a cell keeps the table read-only');
        console.log('PASS tables: unchanged = same bytes; an edited cell, bold, a new row and column and a removed one are a pipe table with the alignment kept; a typed | is escaped; Tab and Shift+Tab move between cells');
    }

    // Safety of what is read and written
    {
        const hidden = '# T\n\nSneaky \u202eevil text here.\n\nPlain words.\n', o = open(hidden);
        assert.equal(o.built.orig[1].rawBlock, true, 'a block with a bidirectional character is read-only');
        assert.equal(o.built.raws.get(1).reason, 'Hidden or bidirectional characters');
        const withLink = document.createElement('div'); withLink.innerHTML = '<p>see <a href="javascript:alert(1)">this</a> and <a href="https://example.com">that</a></p>';
        const p = PM.DOMParser.fromSchema(schema).parse(withLink).firstChild, marks = []; p.descendants(n => { if (n.isText) marks.push([n.text, n.marks.map(m => m.type.name + ':' + m.attrs.href).join()]); });
        assert.deepEqual(marks.filter(m => m[1]), [['that', 'link:https://example.com']], 'a javascript: link is not kept; an https link is');
        const big = 'x'.repeat(M.MAX_BYTES + 1); assert.throws(() => M.analyze(big, marked), /2 MiB/);
        console.log('PASS hidden characters make a block read-only; only http, https and mailto links are kept; the 2 MiB limit applies');
    }
})().catch(e => { console.error(e); process.exit(1); });
