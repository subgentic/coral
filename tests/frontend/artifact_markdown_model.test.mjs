import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { installDom, STATIC } from './helpers/jsdom_env.mjs';
const dom = installDom({ mode: 'local' });
dom.window.eval(fs.readFileSync(STATIC + 'vendor/marked.min.js', 'utf8')); globalThis.marked = dom.window.marked;
dom.window.eval(fs.readFileSync(STATIC + 'vendor/purify.min.js', 'utf8')); globalThis.DOMPurify = dom.window.DOMPurify;
import { analyze, editRaw, HIDDEN, visibleSpecials } from '../../coral-go/pkg/frontend/static/artifact_markdown_model.js';
import { noTilde } from '../../coral-go/pkg/frontend/static/markdown.js';
// The model behind the Live editor and Raw text (#25475 removed the block-by-block Rendered text mode and its word-run mapping, mapRenderedBlock and editRun).

test('blocks keep their exact source ranges through a BOM, CRLF and mixed endings', () => {
    const source = '\ufeff# Heading\r\n\r\nA **careful word** and [stable link](https://example.com/x?q=1).\r\n\r\n- Keep this item\r\n\n```md\nUntouched **raw**\n```\r\n';
    const model = analyze(source, marked);
    assert.deepEqual(model.blocks.map(b => b.type), ['heading', 'paragraph', 'list', 'code']);
    for (const block of model.blocks) assert.equal(source.slice(block.start, block.end).replace(/\r\n/g, '\n').replace(/\n+$/, ''), block.raw.replace(/\n+$/, ''), block.type + ' maps to its own bytes');
    assert.equal(model.bom, true); assert.equal(model.source, source);
});

test('a reference definition is its own block and never swallows the next paragraph', () => {
    for (const source of ['[x]: Words.\nWords.\n', '[x]:\nWords.\n\nWords.\n', '\ufeff[x]: Words.\r\nWords.\r\n']) {
        const model = analyze(source, marked), paragraph = model.blocks.find(b => b.type === 'paragraph');
        assert.ok(model.blocks.some(b => b.type === 'definition'), source);
        assert.ok(paragraph, source); assert.equal(paragraph.start, source.lastIndexOf('Words.'), 'the paragraph starts at the visible words, not in the URL');
    }
});

test('fenced code: an exact body is editable; an indented or unterminated fence is read-only', () => {
    for (const fence of ['```', '~~~~']) {
        const model = analyze('\ufeffBefore.\r\n\r\n' + fence + 'bash\r\nprintf "old"\r\n' + fence + '\r\n', marked);
        assert.equal(model.blocks.find(b => b.type === 'code').reason, '', fence + ' body maps exactly');
    }
    assert.ok(analyze('    indented code\n', marked).blocks[0].reason, 'indented code stays read-only');
    assert.ok(analyze('```bash\nno closing fence\n', marked).blocks[0].reason, 'an unterminated fence stays read-only');
});

test('raw text edits retain BOM, untouched mixed line endings and Unicode boundaries', () => {
    const source = '\ufeff# Heading\r\n\r\nOld 😀 words.\nTail.\r\n';
    assert.equal(editRaw(source, '# Heading\n\nNew 😀 words.\nTail.\n'), source.replace('Old', 'New'));
    assert.equal(editRaw(source, '# Heading\n\nOld 😀 words.\nTail.\n'), source);
    assert.equal(editRaw(source, '# Heading\n\nOld 😀 words.\nAdded\nTail.\n'), source.replace('Tail.', 'Added\r\nTail.'));
    assert.ok(editRaw(source, '<script>x</script>\n\u202e').includes('\u202e'), 'raw is not a hidden-character filter');
});

test('all tag characters and Unicode line separators are hidden, shown by code point, and make their block read-only', () => {
    const points = [...Array.from({ length: 128 }, (_, i) => 0xe0000 + i), 0x2028, 0x2029];
    for (const cp of points) {
        const char = String.fromCodePoint(cp), label = 'U+' + cp.toString(16).toUpperCase(), source = '\ufeffSafe words.\r\n\r\nHidden' + char + 'words.\r\n';
        assert.equal(HIDDEN.test(char), true, label + ' is detected');
        const model = analyze(source, marked), block = model.blocks.find(b => b.raw.includes(char)); assert.ok(block.reason, label + ' block is read-only'); assert.equal(model.source, source);
        assert.equal(visibleSpecials(char), '⟦' + label + '⟧', label + ' is one code-point marker, never two surrogate markers');
    }
    assert.equal(visibleSpecials('Plain 🍊\r\n\twords.'), 'Plain 🍊\r\n\twords.');
});

test('other invisible controls are hidden too, but variation selectors are text', () => {
    for (const cp of [0xad, 0x34f, 0x85, 0x180e, 0x115f, 0x1160, 0x3164, 0xfff9, 0xfffa, 0xfffb]) {
        const c = String.fromCodePoint(cp), label = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
        assert.equal(HIDDEN.test(c), true, label); assert.equal(visibleSpecials(c), '⟦' + label + '⟧'); assert.ok(analyze('Before' + c + 'after.\n', marked).blocks[0].reason);
    }
    const selectors = [0x180b, 0x180c, 0x180d, 0x180f, ...Array.from({ length: 16 }, (_, i) => 0xfe00 + i), ...Array.from({ length: 240 }, (_, i) => 0xe0100 + i)];
    for (const cp of selectors) { const c = String.fromCodePoint(cp); assert.equal(HIDDEN.test(c), false); assert.equal(visibleSpecials(c), c); assert.ok(!analyze('Words' + c + '.\n', marked).blocks[0].reason); }
    for (const source of ['Heart ❤️.\n', 'Mongolian ᠠ᠋.\n', 'Ideograph 禰\u{e0100}.\n']) assert.ok(!analyze(source, marked).blocks[0].reason);
});

// #18467 (QA4 on #18435): the model lexes with the same single-tilde rule as the renderer, so a block with a lone ~ keeps its exact source range.
test('a single ~ is text in the model too: such blocks keep their source', () => {
    marked.use(noTilde); // markdown.js does this when the page loads (marked is a script there; here it is set after the static imports ran)
    for (const source of ['export P=~/bin:~/go/bin\n', 'A ~one~ and ~/x\n', 'mount -o ro ~/a:~/b\n']) {
        const model = analyze(source, marked);
        assert.equal(model.blocks.length, 1, source); assert.equal(model.blocks[0].type, 'paragraph', source); assert.ok(!model.blocks[0].reason, source + ': ' + model.blocks[0].reason);
        assert.equal(model.blocks[0].raw.trimEnd(), source.trimEnd(), source + ': the whole line is one block');
    }
});
