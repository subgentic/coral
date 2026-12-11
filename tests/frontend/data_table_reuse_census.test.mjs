// Task #25794: a table that keeps its rows between draws (dataTable's cfg.reuse) keeps their cells too, and a cell's click handler made in an earlier draw must not run on that draw's row or callbacks. In every module that passes
// `reuse:` to a table, a column cell that adds an event listener must take the cell's third argument (the row handle) and the listener must read its row through it (row.r, row.cfg.reuse.env, row.open()), never through the cell's own
// first parameter, which is the row of the draw that built it. This reads the source of each such module.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const bad = [];
let cells = 0, listeners = 0, modules = 0;
/** The text from `open` (an opening bracket's index) to its closing bracket: strings, template text and comments are read as they are, brackets in them are rare in the handlers this reads. */
const balanced = (src, open) => { const pair = { '(': ')', '{': '}', '[': ']' }[src[open]]; let d = 0; for (let i = open; i < src.length; i++) { if (src[i] === src[open]) d++; else if (src[i] === pair && --d === 0) return src.slice(open, i + 1); } return src.slice(open); };
for (const f of fs.readdirSync(STATIC).filter(n => n.endsWith('.js'))) {
    const whole = fs.readFileSync(path.join(STATIC, f), 'utf8');
    for (const r of whole.matchAll(/\breuse:\s*\{/g)) {
        const start = Math.max(whole.lastIndexOf('dataTable(', r.index), whole.lastIndexOf('tasksTable(', r.index));
        if (start < 0) continue;
        const src = balanced(whole, whole.indexOf('(', start)); // this table's own call: the other tables of the module are not read
        modules++;
        for (const m of src.matchAll(/\bcell:\s*(?:\((\w+)(?:\s*,\s*(\w+))?(?:\s*,\s*(\w+))?\)|(\w+))\s*=>\s*/g)) {
            const first = m[1] || m[4], handle = m[3];
            const body = src[m.index + m[0].length] === '{' ? balanced(src, m.index + m[0].length) : src.slice(m.index + m[0].length, m.index + m[0].length + 4000).split(/\n\s*\{ key:|\n\s*\.\.\.\(/)[0];
            cells++;
            for (const l of body.matchAll(/addEventListener\(\s*'[a-z]+'\s*,/g)) {
                listeners++;
                const handler = balanced(body, body.indexOf('(', l.index));
                if (!handle) { bad.push(`${f}: a cell with a listener takes no row handle (third parameter): ${m[0].trim()}`); continue; }
                const uses = handler.replace(new RegExp(`\\b${handle}\\.(r|cfg|open)\\b`, 'g'), '');
                if (new RegExp(`\\b${first}\\b`).test(uses.replace(/^\(/, ''))) bad.push(`${f}: a listener reads the cell's own row "${first}" instead of ${handle}.r: ${handler.slice(0, 140).replace(/\s+/g, ' ')}`);
            }
        }
    }
}
assert.ok(modules >= 2, 'the census sees the callers of reuse (the Inbox Tasks and Chats tables)');
assert.ok(listeners >= 2, 'the census reads the chat cells\' listeners');
assert.deepEqual(bad, []);
console.log(`data_table_reuse_census: ok (${modules} modules, ${cells} cells, ${listeners} listeners)`);
