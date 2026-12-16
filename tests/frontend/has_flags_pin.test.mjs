// The css reads `[data-kids~="x"]` and `[data-deep~="x"]` where it once used :has() (task #25461); has_flags.js sets those attributes (a name and the selector it stands for).
// A name a rule reads that has_flags.js does not set would style nothing and fail without a sound: every name in css/ is listed there, and every listed name is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const src = fs.readFileSync(path.join(STATIC, 'has_flags.js'), 'utf8');
const FAMILIES = JSON.parse(/export const FAMILIES = (\[[\s\S]*?\]);\nconst put/.exec(src)[1]);
const KIDS = new Set(FAMILIES.flatMap(f => Object.keys(f.kids))), DEEP = new Set(FAMILIES.flatMap(f => Object.keys(f.deep)));
const used = { kids: new Set(), deep: new Set() };
for (const f of fs.readdirSync(path.join(STATIC, 'css')).filter(f => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(STATIC, 'css', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/\[data-(kids|deep)~="([^"]+)"\]/g)) used[m[1]].add(m[2]);
}
test_('every name a rule reads is set by has_flags.js', () => {
    for (const k of used.kids) assert.ok(KIDS.has(k), `css reads data-kids~="${k}" but has_flags.js KIDS does not list it`);
    for (const d of used.deep) assert.ok(DEEP.has(d), `css reads data-deep~="${d}" but has_flags.js DEEP does not list it`);
});
test_('every name has_flags.js sets is read by a rule (the list only goes down)', () => {
    for (const k of KIDS) assert.ok(used.kids.has(k), `KIDS lists "${k}" and no css rule reads it`);
    for (const d of DEEP) assert.ok(used.deep.has(d), `DEEP lists "${d}" and no css rule reads it`);
});
test_('has_flags.js leaves an editor that owns its DOM alone and ignores its own attributes (v2.1.38 loop, task #25593)', () => {
    assert.match(src, /const FOREIGN = '[^']*\.amd-pm[^']*\[contenteditable\]/, 'the Markdown viewer\'s ProseMirror and any contenteditable must be skipped');
    assert.match(src, /const OWN = new Set\(\['data-kids', 'data-deep'\]\)/, 'a write of its own two attributes must not flag again');
    for (const where of ['flagElement', 'attach', 'scan']) assert.ok(new RegExp(where + '[^\\n]*\\n?[^\\n]*foreign\\(').test(src), where + ' must check foreign()');
});
function test_(name, fn) { fn(); console.log('ok -', name); }

// A goal clock/class update cannot affect body's menu/dialog flags. Relevant
// class additions AND removals still must update those flags (oldValue matters).
{
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM('<!doctype html><body><div class="model-chip-menu"></div></body>', { runScripts: 'outside-only' });
    const w = dom.window, body = w.document.body, row = body.firstElementChild;
    const drain = () => new Promise(resolve => w.queueMicrotask(() => w.queueMicrotask(resolve)));
    try {
        w.eval(src.replace(/\bexport /g, ''));
        await drain();
        assert.ok(body.dataset.deep.includes('d-model-menu'));
        let queries = 0; const query = body.querySelector.bind(body);
        body.querySelector = selector => { queries++; return query(selector); };
        row.classList.add('goal-clock-ticked'); await drain();
        assert.equal(queries, 0, 'an unrelated class must not scan the whole page');
        row.classList.remove('model-chip-menu'); await drain();
        assert.ok(!body.dataset.deep?.includes('d-model-menu'), 'removing a watched class clears its flag');
        row.classList.add('model-chip-menu'); await drain();
        assert.ok(body.dataset.deep.includes('d-model-menu'), 'adding it restores its flag');
        row.hidden = true; await drain();
        assert.ok(!body.dataset.deep?.includes('d-model-menu'), 'non-class dependencies remain watched');
        const host = w.document.createElement('div'); host.id = 'group-table-view'; host.dataset.group = 'hub-inbox:goals'; body.append(host); await drain();
        queries = 0; host.dataset.group = 'hub-inbox:goals'; await drain();
        assert.equal(queries, 0, 'writing the same attribute value must not rescan the page');
        host.dataset.group = 'automations:queue'; await drain();
        assert.ok(body.dataset.deep.includes('d-queue-folder'), 'a changed attribute still updates its flag');
        host.removeAttribute('data-group'); await drain();
        assert.ok(!body.dataset.deep?.includes('d-queue-folder'), 'attribute removal clears its flag');
        console.log('PASS flags ignore unrelated/no-op attributes and retain class/hidden/group behavior');
    } finally { w.close(); }
}
