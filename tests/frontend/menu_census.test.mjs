// One menu (Goal #88, spec item 1): a menu is `.menu` with `.menu-item` rows (layout.css) and its keys are menu_keys.js. A page's own class for a menu (team-more-menu ...) says where it sits and how wide it is.
// This census fails
//   1. a rule on a class named *-menu that declares its own surface (background, border, border-radius, box-shadow or padding), and
//   2. a script that writes the arrow-key index arithmetic again (a line with ArrowDown and a modulo), outside menu_keys.js,
// on any hit. (Its list of the old looks has been empty since 2026-10-27, so it was removed with its rewrite mode by task #27579.)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fe = path.resolve(here, '../../coral-go/pkg/frontend/static');
const blank = s => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
const SURFACE = /(?:^|;)\s*(background(?:-color)?|border(?:-top|-left|-right|-bottom)?|border-radius|box-shadow|padding)\s*:/;

export function scan() {
    const out = {};
    const add = (file, key) => { (out[file] ||= {})[key] = (out[file][key] || 0) + 1; };
    for (const f of fs.readdirSync(path.join(fe, 'css')).filter(n => n.endsWith('.css')).sort()) {
        const text = blank(fs.readFileSync(path.join(fe, 'css', f), 'utf8'));
        for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (!SURFACE.test(m[2])) continue;
            for (const raw of m[1].split(',')) {
                const last = raw.trim().split(/[\s>+~]+/).pop().split(':')[0];
                const cm = /^(?:[#.][\w-]+)*\.([\w-]*-menu)$/.exec(last);
                if (cm && cm[1] !== 'menu') add(`css/${f}`, `.${cm[1]}`);
            }
        }
    }
    for (const f of fs.readdirSync(fe).filter(n => n.endsWith('.js') && n !== 'menu_keys.js').sort()) {
        const lines = fs.readFileSync(path.join(fe, f), 'utf8').split('\n');
        for (const l of lines) if (/ArrowDown/.test(l) && /\)\s*%\s*[\w.]+\.length|%\s*(?:items|list|opts|options|rows|btns)\.length/.test(l)) add(f, 'arrow index arithmetic');
    }
    return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const got = scan();
    const problems = [];
    for (const [f, keys] of Object.entries(got)) for (const [k, n] of Object.entries(keys)) problems.push(`${f}: "${k}" is used ${n} times: a menu looks like the one menu (.menu, .menu-item, menu_keys.js)`);
    assert.deepEqual(problems, [], problems.join('\n  '));
    console.log('menu_census: ok (every menu is the one menu)');
}
