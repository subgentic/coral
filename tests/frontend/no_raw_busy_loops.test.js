// Task #26883: eight raw `( while :; do :; done ) &` busy loops spun on mac-heavy for 4.7 days after the tool call that started them died. Load for a flake hunt comes from tests/stress/cpu_load.sh, whose loops
// end with their owner and after a time cap. This refuses a raw busy loop in the scripts, workflows, installers and agent docs of the repository (the helper itself, and this test, say it in words).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const DIRS = ['tests', 'tools', 'installers', '.github', path.join('coral-go', 'agent_docs')];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out']);
const ALLOWED = new Set([path.join('tests', 'stress', 'cpu_load.sh'), path.join('tests', 'frontend', 'no_raw_busy_loops.test.js')]);
const TEXT = /\.(sh|bash|md|mjs|js|cjs|yml|yaml|txt|ps1|py)$/;
// `while :; do :; done`, `while true; do :; done`, `while true; do true; done`, in any spacing
const RAW_LOOP = /while\s+(?:[:]|true)\s*;\s*do\s+(?:[:]|true)\s*;\s*done/;

const hits = [];
const walk = dir => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) { if (!SKIP_DIRS.has(ent.name)) walk(full); continue; }
        if (!ent.isFile() || !TEXT.test(ent.name)) continue;
        const rel = path.relative(ROOT, full);
        if (ALLOWED.has(rel)) continue;
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => { if (RAW_LOOP.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`); });
    }
};
for (const d of DIRS) { const full = path.join(ROOT, d); if (fs.existsSync(full)) walk(full); }
assert.deepEqual(hits, [], 'a raw busy loop outlives a killed tool call; use tests/stress/cpu_load.sh N SECONDS $$ instead:\n' + hits.join('\n'));

// the pattern itself catches the spellings it should, and not a sleeping loop
for (const bad of ['( while :; do :; done ) &', 'sh -c "while true;do :;done"', 'while  :  ;  do  true ; done']) assert.ok(RAW_LOOP.test(bad), bad);
for (const ok of ['while :; do sleep 1; done', 'while kill -0 "$p"; do :; done']) assert.ok(!RAW_LOOP.test(ok), ok);
console.log('no_raw_busy_loops: ok');
