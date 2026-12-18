// The order the CDP runner queues suites in (#3916). Shards take the next suite from one shared queue, so a long suite that comes late in
// an alphabetical queue starts last and the other shards sit idle while it finishes. Queuing the longest first (from the durations of a
// previous run, suite_durations.json) keeps every shard busy to the end. Suites without a recorded duration count as the median, so a
// new suite neither jumps the queue nor falls to the back; ties and a missing file keep alphabetical order.
import fs from 'node:fs';
import path from 'node:path';

/** The recorded durations ({ 'name.test.js': seconds }), or {} when the file is missing or unreadable. */
export function loadDurations(file) {
    try {
        const d = JSON.parse(fs.readFileSync(file, 'utf8'));
        return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
    } catch { return {}; }
}

/**
 * The durations file for this platform (#14722): Windows runs suites at different speeds than Linux and the Mac (a part's suites ran 26.6 to 30.3
 * min on Windows with the Linux-recorded split), so a Windows run reads suite_durations.windows.json (written from Windows runs' own times) when
 * it is there, and every other platform, or a Windows checkout without that file, reads suite_durations.json.
 */
export function durationsFile(dir, platform = process.platform) {
    const win = path.join(dir, 'suite_durations.windows.json');
    return platform === 'win32' && fs.existsSync(win) ? win : path.join(dir, 'suite_durations.json');
}

/**
 * The durations a run splits and orders by (task #27620): on Windows its own file over the shared one, so a suite the Windows file does not have yet
 * takes its Linux time, not the median (the Windows file lagged by about 1000 suites and part 7 of windows-tests got a 154 s suite counted as 2.7 s);
 * on every other platform the shared file alone.
 */
export function runDurations(dir, platform = process.platform) {
    const shared = loadDurations(path.join(dir, 'suite_durations.json'));
    const file = durationsFile(dir, platform);
    return file.endsWith('suite_durations.windows.json') ? { ...shared, ...loadDurations(file) } : shared;
}

/** `tests` longest first by `durations`; the order of `tests` itself (alphabetical) for ties. */
export function orderLongestFirst(tests, durations) {
    const known = tests.map(t => durations[t]).filter(v => typeof v === 'number' && v >= 0).sort((a, b) => a - b);
    if (!known.length) return tests.slice();
    const median = known[Math.floor(known.length / 2)];
    const secs = t => (typeof durations[t] === 'number' && durations[t] >= 0 ? durations[t] : median);
    return tests.map((t, i) => ({ t, i })).sort((a, b) => secs(b.t) - secs(a.t) || a.i - b.i).map(x => x.t);
}

/**
 * `tests` split into `n` parts of about equal recorded time (CI's --part K/N, #4605): longest first, each suite goes to the part with the
 * least time so far (the lowest-numbered part on a tie), with an unrecorded suite counted as the median. Every suite is in exactly one
 * part, and the split depends only on `tests` and `durations`, so the N jobs of one run agree on it. With no durations at all it falls
 * back to the K-th of every N in name order, as before.
 */
export function partsByDuration(tests, durations, n) {
    const parts = Array.from({ length: n }, () => []);
    const known = tests.some(t => typeof durations[t] === 'number' && durations[t] >= 0);
    if (!known) { tests.forEach((t, i) => parts[i % n].push(t)); return parts; }
    const ordered = orderLongestFirst(tests, durations);
    const vals = tests.map(t => durations[t]).filter(v => typeof v === 'number' && v >= 0).sort((a, b) => a - b);
    const median = vals[Math.floor(vals.length / 2)];
    const secs = t => (typeof durations[t] === 'number' && durations[t] >= 0 ? durations[t] : median);
    const load = new Array(n).fill(0);
    for (const t of ordered) {
        let k = 0;
        for (let j = 1; j < n; j++) if (load[j] < load[k]) k = j;
        parts[k].push(t); load[k] += secs(t);
    }
    return parts;
}

/** Durations from a runner results.json: each main-queue suite's first attempt, only when it passed, in seconds with one decimal. */
export function durationsFromResults(results) {
    const out = {};
    for (const r of Array.isArray(results) ? results : (results && results.results) || []) {
        const name = r && (r.test || r.name);
        const a = r && Array.isArray(r.attempts) && r.attempts.length ? r.attempts[0] : null;
        const secs = a ? Number(a.secs) : Number(r && r.secs);
        // The strict phase's runs ('strict: x') and the sequence group are not the main queue's entries.
        if (!name || /^(strict|sequence): /.test(String(name)) || (a ? a.status : r.status) !== 'pass' || !Number.isFinite(secs)) continue;
        out[String(name)] = Math.round(secs * 10) / 10;
    }
    return out;
}

// Fixed gate parts (task #27573, goal #460). partsByDuration recomputes the whole split from the set of suites, so turning one suite off or
// adding one moved about a hundred others into a different part, and order-dependent suites broke the v2.1.50 gate twice (teams_colors and
// desktop_teams_row_menu, #27568). gate_parts.json stores the part of every gated suite; a suite that is not in it (a new one) goes to the
// part its name hashes to, so it never moves another suite. Taking a suite out removes it from its own part and nothing else. Rebalance
// only on purpose: node update_gate_parts.mjs --rebalance (the gate's UNBALANCED line says when).

/** The fixed-parts manifest ({ parts: N, suites: { 'name.test.js': K } }), or null when the file is missing, unreadable or malformed. */
export function loadGateParts(file) {
    try {
        const m = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!m || !Number.isInteger(m.parts) || m.parts < 1 || !m.suites || typeof m.suites !== 'object' || Array.isArray(m.suites)) return null;
        for (const k of Object.values(m.suites)) if (!Number.isInteger(k) || k < 1 || k > m.parts) return null;
        return m;
    } catch { return null; }
}

/** The part (1..n) a suite's name hashes to: FNV-1a over the name's UTF-16 units, so it depends on the name alone. */
export function hashPart(name, n) {
    let h = 0x811c9dc5;
    for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return (h % n) + 1;
}

/**
 * `tests` split into `n` parts. With a manifest made for `n` parts, each suite goes to its stored part, and a suite the manifest does not
 * list to hashPart(name, n): a suite's part never depends on which other suites exist. Without a usable manifest for `n` (missing, or made
 * for another number of parts, as Windows' 8) it is partsByDuration, as before. Each part keeps the order of `tests`.
 */
export function fixedParts(tests, durations, n, manifest) {
    if (!manifest || manifest.parts !== n) return partsByDuration(tests, durations, n);
    const parts = Array.from({ length: n }, () => []);
    for (const t of tests) parts[(Object.hasOwn(manifest.suites, t) ? manifest.suites[t] : hashPart(t, n)) - 1].push(t);
    return parts;
}

/** A manifest for `n` parts from `byPart` (an array of n arrays of suite names, part 1 first), names sorted. */
export function manifestOf(byPart, n) {
    const suites = {};
    byPart.forEach((names, i) => { for (const t of names) suites[t] = i + 1; });
    return { parts: n, suites: Object.fromEntries(Object.entries(suites).sort((a, b) => a[0].localeCompare(b[0]))) };
}
