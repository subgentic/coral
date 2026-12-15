// Every script window.open in the dashboard opens in the system browser from the app window (task #26568). The app's webview drops a script's window.open, so
// cmd/coral-app/links.go routes one to the token-adding _coralOpenExternal when its address is http(s) on another origin or its target is _blank. This census fails
// when a window.open in pkg/frontend/static (vendor left out) does not pass '_blank' as its second argument, or window.open is reached another way (kept in a
// variable, called through bracket access or .call/.apply), where the app's shim would see a target that is not _blank and a same-origin page would do nothing.
// It also checks that links.go still has the shim, so the rule above stays true.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', 'coral-go');
const staticDir = path.join(root, 'pkg', 'frontend', 'static');
const walk = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'vendor') walk(p, out); } else if (p.endsWith('.js') && !p.endsWith('.min.js')) out.push(p); } return out; };

const problems = [];
let calls = 0;
for (const f of walk(staticDir)) {
    const rel = path.relative(staticDir, f);
    const text = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    for (const m of text.matchAll(/\bwindow\.open\s*\(/g)) {
        calls++;
        const line = text.slice(0, m.index).split('\n').length;
        let depth = 1, i = m.index + m[0].length, commas = 0, second = '';
        for (; i < text.length && depth; i++) { const c = text[i]; if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--; else if (c === ',' && depth === 1) { commas++; continue; } if (commas === 1 && depth >= 1) second += c; }
        if (!/^\s*'_blank'\s*$/.test(second)) problems.push(`${rel}:${line}: window.open must pass '_blank' as its target, so the app window opens it in the system browser (task #26568); got ${JSON.stringify(second.trim()) || 'none'}`);
    }
    for (const m of text.matchAll(/\bwindow\.open\b(?!\s*\()|window\[\s*['"]open['"]\s*\]/g)) {
        const line = text.slice(0, m.index).split('\n').length;
        problems.push(`${rel}:${line}: window.open is reached another way (${text.slice(m.index, m.index + 30).split('\n')[0]}): call window.open(url, '_blank', ...) so the app window's shim routes it`);
    }
}
const links = fs.readFileSync(path.join(root, 'cmd', 'coral-app', 'links.go'), 'utf8');
if (!/window\.open = function\(url, target\)/.test(links) || !/window\._coralOpenExternal\(u\.href\)/.test(links)) problems.push('cmd/coral-app/links.go: linkInterceptScript no longer routes a script window.open to _coralOpenExternal (task #26568)');
if (calls < 10) problems.push(`the scan found only ${calls} window.open calls: it reads the wrong folder`);

if (problems.length) { console.error(problems.join('\n')); console.error(`\n${problems.length} window.open problem(s)`); process.exit(1); }
console.log(`PASS window_open_census: ${calls} window.open calls, each with '_blank', and the app window's shim is in links.go`);
