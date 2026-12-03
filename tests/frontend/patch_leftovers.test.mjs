// #17743: fail on tracked patch leftovers (*.orig, *.rej, *.bak) anywhere in the tree.
// A stray rn.orig at the repo root held up #17610; this catches it before review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from './helpers/child_process.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const leftover = n => /\.(orig|rej|bak)$/.test(n);
// A remote run (cdp-pool, go-pool: coral-go/internal/heavy) ships the files git lists and no .git (#22974): walk the shipped copy, which holds exactly those files.
function walk(dir, rel = '') {
    const found = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) found.push(...walk(path.join(dir, e.name), r)); else if (leftover(e.name)) found.push(r);
    }
    return found;
}
const files = fs.existsSync(path.join(root, '.git')) ? execFileSync('git', ['ls-files', '--', '*.orig', '*.rej', '*.bak'], { cwd: root, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean) : walk(root);
assert.deepEqual(files, [], 'tracked patch leftovers (remove them with git rm): ' + files.join(', '));
console.log('patch_leftovers: ok');
