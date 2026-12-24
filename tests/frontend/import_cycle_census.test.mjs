// Static import cycles in the dashboard's root modules (FE audit 14, task #28954): the largest strongly connected
// component of the static import graph may only shrink. A cycle makes module evaluation order depend on which file loads first,
// and a top-level use of an import from inside it is a TDZ error waiting for the next edit. Lazy edges (importOnce, import()) are not counted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', 'coral-go', 'pkg', 'frontend', 'static');

// The size of the largest cycle group today. Lower it when a cycle is broken; never raise it.
const files = fs.readdirSync(root).filter(f => f.endsWith('.js'));
const known = new Set(files);
const edges = new Map();
const staticRe = /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]\.\/([\w.-]+\.js)['"]|^\s*import\s*['"]\.\/([\w.-]+\.js)['"]/gm;
for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    const out = new Set();
    for (const m of src.matchAll(staticRe)) { const t = m[1] || m[2]; if (known.has(t) && t !== f) out.add(t); }
    edges.set(f, [...out]);
}

// Tarjan, iterative.
let index = 0; const idx = new Map(), low = new Map(), on = new Set(), stack = [], sccs = [];
for (const start of files) {
    if (idx.has(start)) continue;
    const work = [[start, 0]];
    while (work.length) {
        const [v, i] = work.pop();
        if (i === 0) { idx.set(v, index); low.set(v, index); index++; stack.push(v); on.add(v); }
        const nb = edges.get(v);
        if (i < nb.length) {
            work.push([v, i + 1]);
            const w = nb[i];
            if (!idx.has(w)) work.push([w, 0]);
            else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
        } else {
            if (low.get(v) === idx.get(v)) { const c = []; let w; do { w = stack.pop(); on.delete(w); c.push(w); } while (w !== v); sccs.push(c); }
            const parent = work.length ? work[work.length - 1][0] : null;
            if (parent) low.set(parent, Math.min(low.get(parent), low.get(v)));
        }
    }
}
const biggest = sccs.reduce((a, c) => (c.length > a.length ? c : a), []);
const BASE = JSON.parse(fs.readFileSync(path.join(here, 'import_cycle_baseline.json'), 'utf8')).largest;
if (process.env.PRINT_CYCLE_SIZE) console.log(biggest.length, biggest.sort().join(' '));
assert.ok(biggest.length <= BASE, `the largest static import cycle has ${biggest.length} modules, the baseline is ${BASE}: break the new cycle (move the shared function into a leaf module) or, if you removed one, lower import_cycle_baseline.json`);
if (biggest.length < BASE) console.log(`import_cycle_census: the largest cycle is ${biggest.length}, below the baseline ${BASE}: lower import_cycle_baseline.json`);
console.log('import_cycle_census: ok');
