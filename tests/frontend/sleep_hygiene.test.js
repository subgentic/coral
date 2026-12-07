// Suites must not add fixed sleeps (#3118). A sleep long enough on a quiet machine fails at --shards 3 or
// under a CPU throttle; wait for the condition instead (helpers/wait.js: waitFor, waitStable, coralReady).
//
// Counts every fixed wait over 100 ms in tests/frontend: sleep(N)/pause(N)/wait(N)/delay(N) in Node, and
// `new Promise(r => setTimeout(r, N))` in Node or in page-evaluated strings. Each file may have at most
// its count in sleep_baseline.json. The baseline only goes down: a file below it fails too, until the
// baseline is lowered with `node sleep_hygiene.test.js --update`, so a migrated sleep can't quietly
// come back. --update only lowers: it refuses to raise any file's baseline (or add a new file) unless
// --allow-raise is given as well. A sleep that really is the thing under test (e.g. "nothing happens within 2 s") is allowed
// with a `// sleep-ok: <reason>` comment on its line, and a sleep-ok wait is counted too (task #24958): each file may have at most its
// count in sleep_ok_baseline.json, so a NEW sleep-ok comment fails until the wait is listed there (the same --update, --allow-raise
// rules). Before, a comment alone let any wait through (1,738 of 2,017 did).
const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const BASELINE = path.join(DIR, 'sleep_baseline.json');
const OK_BASELINE = path.join(DIR, 'sleep_ok_baseline.json');
const MIN_MS = 100;
const PATTERNS = [
    /\b(?:sleep|pause|wait|delay)\(\s*(\d[\d_]*)\s*\)/g,
    /new Promise\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*setTimeout\(\s*\1\s*,\s*(\d[\d_]*)\s*\)/g,
];

function count(src, ok = false) {
    let n = 0;
    for (const line of src.split('\n')) {
        if (/sleep-ok:/.test(line) !== ok) continue;
        for (const re of PATTERNS) {
            for (const m of line.matchAll(re)) {
                const ms = Number(m[m.length - 1].replace(/_/g, ''));
                if (ms > MIN_MS) n++;
            }
        }
    }
    return n;
}

const files = fs.readdirSync(DIR).filter(f => /\.test\.m?js$/.test(f) || f === 'agent_view_harness.js').sort();
const tally = ok => Object.fromEntries(files.map(f => [f, count(fs.readFileSync(path.join(DIR, f), 'utf8'), ok)]).filter(([, n]) => n > 0));
const sum = c => Object.values(c).reduce((a, b) => a + b, 0);
const KINDS = [
    { name: 'fixed sleeps', file: BASELINE, counts: tally(false), fix: 'Wait for the condition instead (helpers/wait.js), or mark a deliberate one with // sleep-ok: <reason>.' },
    { name: 'sleep-ok waits', file: OK_BASELINE, counts: tally(true), fix: 'A sleep-ok comment alone no longer lets a new wait through: wait for the condition instead (helpers/wait.js), or, if the wait really is the thing under test, list it with node sleep_hygiene.test.js --update --allow-raise and say why in the commit.' },
];

if (process.argv.includes('--update')) {
    const olds = KINDS.map(k => JSON.parse(fs.readFileSync(k.file, 'utf8')));
    const raised = KINDS.flatMap((k, i) => Object.entries(k.counts).filter(([f, n]) => n > (olds[i][f] || 0)).map(([f, n]) => `${f}: ${n} ${k.name} over ${MIN_MS}ms, baseline ${olds[i][f] || 0}`));
    if (raised.length && !process.argv.includes('--allow-raise')) {
        console.error(raised.join('\n') +
            '\nNot raising the baseline. Wait for the condition instead (helpers/wait.js), or mark a deliberate one with // sleep-ok: <reason>.' +
            '\nIf a raise is really intended, run with --update --allow-raise.');
        process.exit(1);
    }
    for (const k of KINDS) { fs.writeFileSync(k.file, JSON.stringify(k.counts, null, 2) + '\n'); console.log(`${path.basename(k.file)}: ${Object.keys(k.counts).length} files, ${sum(k.counts)} ${k.name}`); }
    process.exit(0);
}

const problems = [];
for (const k of KINDS) {
    const baseline = JSON.parse(fs.readFileSync(k.file, 'utf8'));
    for (const f of new Set([...Object.keys(k.counts), ...Object.keys(baseline)])) {
        const now = k.counts[f] || 0, allowed = baseline[f] || 0;
        if (now > allowed) problems.push(`${f}: ${now} ${k.name} over ${MIN_MS}ms, baseline ${allowed}. ${k.fix}`);
        else if (now < allowed) problems.push(`${f}: ${now} ${k.name}, baseline ${allowed}. Good. Lower the baseline: node sleep_hygiene.test.js --update`);
    }
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`sleep_hygiene.test.js: ok (${sum(KINDS[0].counts)} fixed sleeps left in ${Object.keys(KINDS[0].counts).length} files; ${sum(KINDS[1].counts)} sleep-ok waits listed in ${Object.keys(KINDS[1].counts).length})`);
