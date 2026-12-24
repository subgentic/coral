#!/usr/bin/env node
// Start-bytes delta (#17762): app.js and the start stylesheet, gzip -9, for HEAD against its merge-base with origin/main; exit 1 when either grew.
// TestStartPathWeight only checks the ceilings (baseline + 2 percent), so a change that adds 100 bytes passes it again and again until the room is gone. The net-zero rule is this check.
//   [CORAL_START_BASE=<ref>] node tests/frontend/start_bytes_delta.mjs [base-ref]        (run it inside your worktree; default base: the merge-base of HEAD and origin/main)
// `npm run test:cloud` runs it (#18186), so every author sees a growth before submitting. It builds both trees with the Go test TestStartPathWeight (the same numbers the gate uses): the base in a temporary git worktree, removed again. Needs go and git on the PATH; no packages.
import { execFileSync } from './helpers/child_process.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The numbers from `go test -v` output: "start_weight_test.go:66: app.js N (…), css N (…), go go1.26.1". Null when the line is not there (the test skipped: no baseline file beside the module). The Go version is on the line because gzip output differs between toolchains (#17930). */
export function parseWeights(out) {
    const m = /app\.js (\d+) \([^)]*\), css (\d+) \([^)]*\)(?:, go (go\S+))?/.exec(String(out));
    return m ? { app: Number(m[1]), css: Number(m[2]), go: m[3] || null } : null;
}

/** The report line, and whether the change grew the start path. */
// 2.0.69 only (Orchestrator on #18817, 2026-11-16; the Operator sees it in the release summary): 40 approved merges each added a little to the start sheet, +316 gz over main in all, while app.js is 13,563 gz BELOW main.
// The start CSS may be up to this many gz bytes (rc4's measured size) without failing; app.js has no allowance. #17097's +202 block moves to a lazy sheet after the release; remove this line once main carries 2.0.69.
export const ACCEPTED_START_CSS = 106343;
// Task #24810 (Orchestrator, Operator's standing OK of 12-06 for small start-byte raises): +13 gz in app.js, "not-found toast outlives its redirect; live list ready only after rows draw" (the two fixes of the v2.1.30 routes_browser red). The accepted size is gzip -9 under go1.26.11; remove this line once main carries it.
// Task #24822 adds +15 gz on top: the Tab trap counts a control as a stop only when it is visible (a hidden one left the focus on <body>, a11y_pass_149's flake).
// Task #24851 adds +17 gz on top: the page is ready only once the first list from the server is rendered, not on an earlier empty draw (a pin or feed message schedules one).
// v2.1.31 only (task #24794, the Orchestrator's OK of 12-06 under the Operator's standing OK for small app.js raises): Automations > Asks puts the /automations/asks/<id> route (routes.js, +23 gz) and the coral://asks/<id> link kind
// (coral_ref.js, coral_subject_refs.js, +18 gz) on the start path, since a page load or any message can carry them: app.js may be up to this many gz bytes (measured with go1.26.11) without failing. Remove once main carries v2.1.31.
// On release/v2.1.31 rebased onto the v2.1.30 head: the v2.1.30 allowance above (394904) plus this +41.
// Task #24814 adds +3 gz on top: the list by status's failed import still marks the live list ready (the same two-line cause as #24810's readiness fix).
// Task #24827 adds +11 gz on top: the trap's visibility test falls back to the box test where Element.checkVisibility is missing (Safari before 17.4).
// Task #25365: Orchestrator approved 2026-12-09 09:06Z, +417 gz for chat/composer and synchronous terminal attribution/cancellation hooks against dfe79de3ad (394935 -> 395352), startup CSS unchanged. Remove once main carries it.
// Task #25631: Orchestrator approved 2026-12-10 20:41Z, +133 gz for the Hub phone drawer's 'Join our Discord' row (nav_tabs.js) against 64b7069e9c (395340 -> 395473), startup CSS unchanged. Remove once main carries it.
// Task #25710: Orchestrator approved 2026-12-11 02:25Z (the Operator's own ask), +155 gz: a plain terminal never sleeps (its gone row offers Restart and Remove, no Wake or Sleep, on the row,
// its menu and its page); re-measured on the v2.1.39 trial 46e790cd82 on top of #25631 (Orchestrator 2026-12-11 04:08Z): 393554 -> 393735 (+181); start CSS stays net zero. Remove once main carries it.
// Task #25749: Orchestrator approved 2026-12-11 04:20Z (message #327267), +75 gz: the command box is measured on a hidden clone beside it, never collapsed (the collapse let WebKit leave the newest output
// under a tall box), against 87a3581845 (395339 -> 395414); start CSS unchanged. Re-measured on the v2.1.39 trial on top of #25710: 393735 -> 393779 (+44, DevOps Release Prep 04:45Z, go1.26.11). Remove once main carries it.
// Task #25794: Orchestrator approved 2026-12-11 06:58Z, +169 gz for the per-row record that lets the Inbox Tasks and Chats tables keep unchanged rows (data_table.js); the reuse code itself is lazy. Measured on the v2.1.39 trial b28484dd43: 393813 -> 393982; start CSS unchanged. Remove once main carries it.
// Task #25904: Orchestrator approved 2026-12-11 20:02Z, +44 gz so Shift+Enter in a Claude, Codex or Gemini terminal is a new line (xterm_renderer.js key handler), against b3be8f2b9a (393997 -> 394040); start CSS unchanged.
// Task #26131: Orchestrator approved 2026-12-12 18:45Z, +103 gz over the limit (+143 over 9d98504334, 394000 -> 394143) for the hook that loads the usage-limit menu card (needs_input_card.js; the card itself is lazy); start CSS unchanged.
// v2.1.44 batch (task #26126): +27 gz on top of #26131's 394143 for task #26137 (codex_mode.js, Codex launches as Approve for me when Full access is off; +23) and the batch's other start-path JS (+4),
// measured by test:cloud on release/v2144 63f5376069 against 4a8de54dee (394000 -> 394170, go1.26.11); start CSS unchanged.
// Task #26217: Orchestrator approved +151 gzip bytes (2026-12-13 07:39Z),
// base 394107 -> head 394258 (go1.26.11): phone-only Teams loader and header hook. CSS unchanged.
// Task #26220: the approved task explicitly permits a budget raise; +52 gzip bytes on top of #26217
// for phone Fit state and the Teams focus fallback. Integrated head 2636988efb measured 394310
// against 394107 on go1.26.11; startup CSS unchanged. Remove once main carries it.
// Task #26255: Orchestrator approved the +105 gz start-JS raise (2026-12-13 18:33Z, message #334524):
// mobile.js pinVisible keeps the phone bar and + New on the visible screen. On release/v2146 7a4f2d2df6
// it measured +101 on top of #26220 (394310 -> 394411, go1.26.11); start CSS -2. Remove once main carries it.
// Task #26286: Orchestrator approved the +111 gz start-JS raise (2026-12-13 20:57Z): display_panel.js flips the phone's Group and filter sheet state and loads display_sheet.js on first open (394107 -> 394218, go1.26.11); start CSS 0. Remove once main carries it.
// On release/v2147 on top of v2.1.46 (394411): +111 for #26286, re-measured at the batch head. Remove once main carries it.
// Task #26337: Orchestrator approved +43 gz (2026-12-14 02:30Z): display_panel.js toggles a sheet-open class on the phone header the moment the sheet opens, so css/group_by.css can lift the sticky header above the phone nav (a lazy-module class came ~40 ms late: the nav flashed over the sheet). 394522 -> 394565 on release/v2146 (394411 + 111 + 43, go1.26.11); start CSS 0. Remove once main carries it.
// Task #26271/#26313: Orchestrator approved +8 gz (2026-12-14 03:30Z): header_context.js calls desktop_teams.js syncHeader beside the phone_teams call (hand merge on release/v2146). 394565 -> 394573 (go1.26.11); start CSS 0. Remove once main carries it.
// Task #26358: Orchestrator approved up to +103 gz start JS (message of 2026-12-14 04:13Z): shortcuts.js loads the lazy kbd_areas.js at the first area or move key (F6, arrows, Home, End, Ctrl+.). Measured +94 (394411 -> 394505,
// go1.26.11). Remove once main carries it.
// Task #26397: +69 gz start JS (394573 -> 394642, go1.26.11) approved by the Orchestrator (2026-12-14 07:13Z): markdown.js caps a document's artifact pictures at 24, marks them lazy/async and loads the lazy placeholder on the first picture error. Remove once main carries it.
// On release/v2146 combined head (task #26399): 394573 + 94 (#26358) + 69 (#26397) = 394736.
// v2.1.47 batch (task #26126): Orchestrator approved +136 gz start JS (2026-12-14 13:51Z) on top of v2.1.46 5b86ab376e (394715 -> 394851, go1.26.11):
// #26440 other-account card +81 (lazy follow-up for v2.1.48), #26424 PDF preview +39, #26423 Open in Finder +10, #26411 focus back to Inbox rows +6. Start CSS +20 (#26473) stays under ACCEPTED_START_CSS. Remove once main carries it.
// Task #26538 (desktop Teams row menu, the Operator): Orchestrator approved +76 gz start JS (2026-12-14 18:13Z) on the v2.1.47 gate-fix head (394851 -> 394927, go1.26.11).
// #26540: Orchestrator authorized up to ~100 gz bytes for live large-text updates (2026-12-14); measured +73 against 45d1ecdfe2 (394927 + 73 = 395000 on release/v2148). Remove once main carries it.
// Task #26563: Orchestrator approved +20 gz start JS on 2026-12-14 21:12Z (394927 -> 394947, go1.26.11) for retained artifact previews and deletion notices; start CSS unchanged. Remove once main carries it.
// v2148 merged: #26540 and #26563 together re-measured (Orchestrator 2026-12-14 21:25Z: set to the merged value). Remove once main carries it.
// Task #26588 (agent list Up/Down): Orchestrator approved raising to 395100 for the v2148 batch (2026-12-15 00:47Z), covering its +117 gz (394927 -> 395044 on release/v2148, go1.26.11) and the #26554 re-pick; CSS unchanged. Remove once main carries it.
// Task #26554: Orchestrator-approved +10 gz start JS (2026-12-14 21:06Z),
// 394927 -> 394937 on go1.26.11: dedicated Needs you dashboard answer route; CSS unchanged.
// Task #26576 (asleep teams folded, +96 gz): Orchestrator approved raising to 395200 for the v2148 batch (2026-12-15 01:46Z); measured 395151 with #26588, #26554 and #26576 in (go1.26.11); CSS unchanged. Task #26640 takes about 319 back. Remove once main carries it.
// rp-2148-split (v2148 without #26640, #26662 and #26573): Orchestrator approved raising to 395260 (2026-12-15 04:40Z); measured 395249 (go1.26.11), since #26640's -319 is not in. Keep it when #26640 returns with #26692 (no lowering mid-batch). Remove once main carries it.
// v2.1.48 fold (#26855, #26854, #26838): Orchestrator approved raising in its own commit when a pick goes over (2026-12-15 18:33Z, the Operator allows it); measured 395264 with #26855 and #26854 in (go1.26.11), #26838 adds about 85, plus a small margin; CSS unchanged. Remove once main carries it.
// v2.1.49 gather (task #26954): Orchestrator authorized raising in its own commit when the batch goes over (2026-12-16 05:10Z). Measured 395504 (+204 on v2.1.48's 395300, go1.26.11): named sums +3 #26901, +44 #26872, +23 #26921, +39 #26923; the other +95 from the rest of the batch (#26858, #26866, #26875, #26900, #26902/#26926, #26888, #26922); #26878 rebased on the gather (226271a502) adds +20, measured 395524 (Orchestrator 05:22Z); #26937 -39 (395485); #26953 rebased (0a2b76bc3b) +60, measured 395545 (Orchestrator 05:46Z). Start CSS 105596, under its cap.
// v2.1.50 gather (task #27084): Orchestrator authorized raising in its own commit when the batch goes over (2026-12-16 14:38Z). Measured 395554 (+57 on v2.1.49's 395497, go1.26.11): +11 #27011, +2 #27006, -13 #26992, +57 #26982; the other picks add 0. Start CSS 105596, under its cap.
// v2.1.50 gather, task #27056 round 2 (8ccbfc29ee): +19, measured 395573 (go1.26.11); Orchestrator said they would raise it, as it is not the CSS cap (2026-12-16 17:20Z). Start CSS 105594.
// v2.1.50 gather, second round (#27058 rev 2, #27057, #27098, #27079, #26994, #27080, #27089): +37, measured 395610 (go1.26.11): +39 #27079, -2 #27057; the others add 0. Start CSS 105594.
// v2.1.50 gather, #27135 (aaff148aef): +26, measured 395635 (go1.26.11); #27131 was -1 (395609). Start CSS 105594.
// v2.1.50 gather, #27096 (c554487129): +7, measured 395642 (go1.26.11); #27152, #27075, #27060, #27099, #27170 and #26959's test fix add 0. Start CSS 105594.
// v2.1.50 gather, third round: #27150 moved code to a lazy module (395243 after it); then +37 #27207/#27162, +35 #27136, +42 #27102, +138 #27126, +42 #27143, +241 #27226 (54100672e1; Orchestrator OK'd its growth 2026-12-17 02:56Z); #27073, #27122, #27222 and the test-only picks add 0. Measured 395778 (go1.26.11). Start CSS 105616, under its cap.
// v2.1.50 gather, #27237 (a51c54acd2, Find speed, Operator must-pick): +15, measured 395793 (go1.26.11); #27062, #27249 and #27263 add 0. Start CSS 105616.
// v2.1.50 gather, #27254 (f4b25a2697, rewritten transcript keeps place, Operator must-pick): +555, measured 396348 (go1.26.11); #27166, #27284, #27255, #27287, #27288, #27276, #27289 and #27281 add 0. Start CSS 105616.
// v2.1.50 gather, #27229 (6163a31f1d, artifact preview items 1-3 and 5-7, Operator must-pick): +171, measured 396519 (go1.26.11); #27271 adds 0. Start CSS 105616.
// v2.1.50 gather, #27230 (4f0d923ad6, waiting bar and chat place, Operator must-pick): +286, measured 396805 (go1.26.11); #27241, #27279, #27278 and #27171 add 0. Start CSS 105525 (-91).
// v2.1.50 gather, #27105 (8e5fb6769d, Needs you long lists): +256, measured 397061 (go1.26.11); #27274, #27242, #27246, #27268 and #27264 add 0. Start CSS 105526.
// v2.1.50 gather, #27376 (85b60c4518, Send announced before transport acceptance): +47, measured 397085 (go1.26.11); since 397061: #27247 -40, #27240 -63, #27320 -5, #27362 +85, #27376 +47; #27128, #27273, #27101, #27252, #27260, #27173, #27345, #27356, #27296 and #27324 add 0. Start CSS 105526.
// Task #27504: Orchestrator approved +47 gz start JS (2026-12-17 15:42Z) for ordering Browse after the lazy Open folder dialog initializes.
// Against 35ec08be04: 397074 -> 397121 (go1.26.11); start CSS 105523 -> 105523. Remove once main carries it.
// Task #27517: Orchestrator approved +35 gz start JS (2026-12-17 16:11Z) to preserve a computer menu through redraw before native toggle fires.
// Against 3e72406597: 397121 -> 397156 (go1.26.11); start CSS 105523 unchanged. Remove once main carries it.
// Task #27527: Orchestrator approved +40 gz start JS (2026-12-17 17:01Z) for synchronous computer-menu closing before redraw.
// Against ecca51ad73: 397156 -> 397196 (go1.26.11); start CSS 105523 unchanged. Remove once main carries it.
// Task #27505: Orchestrator approved +28 gz start JS (2026-12-17 18:32Z) for data_table.js's long press: a lift after 450 ms runs it when the timer is late.
// Against 31c3e1b8c4: 397121 -> 397149 (go1.26.11); start CSS 105523 -> 105523. Remove once main carries it.
// Task #27554: Orchestrator approved +117 gz start JS and +9 gz start CSS (2026-12-17 20:06Z) for the file preview's Copy text icon: its copy runs in the press (Safari), so it loads at start.
// Against 03d62a94c8: 397121 -> 397238 (go1.26.11); start CSS 105523 -> 105532 (under ACCEPTED_START_CSS). Remove once main carries it.
// Task #27563 (Needs you on a busy board): Orchestrator approved +31 gz start JS (2026-12-17 23:01Z) for caching each question's duplicate key in operator_asks.js (1280 new questions under
// CPU x4: worst 463-764 ms without it, 397-617 ms with it); measured 397152 on v2.1.50 (go1.26.11); start CSS 105523 unchanged.
// Task #27434 (page split v2): Orchestrator approved on 2026-12-17 17:21Z raising for the module-to-file map in app.js and the loader that runs a merged module on first use: 395793 (538d5d7738) -> 397978 (+2185, go1.26.11). Start CSS unchanged at 105616; page totals are 1 to 94% smaller.
// Rebased onto ci/v2150 03d62a94c8 (task #27550): re-measured 397121 -> 399285 (+2164, go1.26.11), inside the approved +2185. Start CSS 105523 -> 105523.
// Rebased onto release/v2151 4e682ebec1 (task #27695): re-measured 397596 -> 399690 (+2094, go1.26.11), inside the approved +2185. Start CSS 105465 unchanged.
// Task #28008 (chat keeps polling and pinned after a screen switch): Orchestrator approved +108 gz start JS (2026-12-19 10:07Z) for the polling and visibility code on the start path (overload.js, agent_view.js); main 400547 -> 400655 (go1.26.11), start CSS unchanged.
// Task #27995 (terminal row menu wording): Orchestrator approved +44 gz start JS (2026-12-19 10:08Z), the row menu is drawn at startup; main 400655 -> 400699 (go1.26.11), start CSS unchanged.
// Task #27975 (needs-input card keeps the keyboard on its answer): Orchestrator approved up to +185 gz start JS (2026-12-19 13:46Z); main 400699 -> 400879 (+180, go1.26.11), start CSS unchanged.
// Task #28003 (agent row re-click keeps the chat): Orchestrator approved +45 gz start JS (2026-12-19 16:23Z), render.js gains an import; main 400879 -> 400924 (go1.26.11), start CSS unchanged.
// Task #28045 (chat-header bell wording and Undo): Orchestrator approved +176 gz start JS (2026-12-19 16:44Z); main 400924 -> 401100 (go1.26.11), start CSS unchanged.
// Task #28052 (agy trust card kicker): Orchestrator approved +10 gz start JS (2026-12-19 16:49Z); main 401100 -> 401110 (go1.26.11), start CSS unchanged.
// Task #27969 (lowest-cost model mark): Orchestrator approved +21 gz start JS (2026-12-19 17:32Z); main 401110 -> 401131 (go1.26.11), start CSS unchanged.
// Task #27836 (Orchestrator approved 2026-12-18 18:55Z): +21 gz in keep_gap.js and command_autosize.js, so a paste that grows the command box moves the chat in the same frame; measured on v2.1.52 (399929 -> 399950, go1.26.11). Folded into main with release/v2153 (v2.1.53).
// release/v2153 into main (v2.1.54 folds into v2.1.53, Orchestrator 2026-12-19 17:50Z: add only what release-only start bytes need): main cf3a69de89 401131 -> merge 401496 (+365: #27836's +21 and the release-only picks' start-path JS; release/v2153 7a08464577 measured 400881 over v2.1.52's 399929), go1.26.11 on go-pool; start CSS 105560 unchanged from main.
// Task #28049 (thinking level tooltip): Orchestrator approved +63 gz start JS (2026-12-19 18:55Z); main 401496 -> 401559 (go1.26.11), start CSS unchanged.
// Task #28175 (go gate red fix): Orchestrator approved +23 gz start JS (2026-12-19); main 401559 -> 401582 (go1.26.11), start CSS unchanged.
// Task #28174 (go gate red fix): Orchestrator approved +131 gz start JS (2026-12-19); main 401582 -> 401713 (go1.26.11), start CSS unchanged.
// Task #28190 (one folder picker): Orchestrator approved +58 gz start JS (2026-12-20); main 401709 -> 401767 (go1.26.11), start CSS unchanged.
// Task #28182 (create a missing folder): Orchestrator approved +3 gz start JS and +16 gz start CSS (2026-12-20); main 401767 -> 401770 (go1.26.11); start CSS 105576 stays under its accepted 106343.
// Task #28192 (a sent picture keeps its thumbnail): Orchestrator approved +59 gz start JS over the accepted figure (2026-12-20); main actual 401746 -> 401829 (go1.26.11), start CSS unchanged.
// Task #28382 (terminal reattaches after a restart onto another model): Orchestrator approved +100 gz start JS (2026-12-21); main 401829 -> 401929 (go1.26.11), start CSS unchanged.
// Task #28448 (Inbox same-tab route races): Orchestrator approved +212 gz start JS (2026-12-22); main 401929 -> 402140 (go1.26.11), start CSS unchanged.
// Tasks #28567, #28568, #28570, #28605, #28607, #28638 (v2.1.57 UI picks): Orchestrator approved +296 gz start JS (2026-12-22); main 402140 -> 402436 (go1.26.11), start CSS 105576 -> 105551.
// Task #29058 (Queues History tab): Orchestrator approved +50 gz start JS (2026-12-24, the new lazy queue_history.js); main 402408 -> 402458 (go1.26.11), start CSS unchanged.
export const ACCEPTED_START_APP = 402458;

export function compare(base, head, acceptedCss = 0, acceptedApp = 0) {
    const grew = head.app > Math.max(base.app, acceptedApp) || head.css > Math.max(base.css, acceptedCss);
    const d = n => (n > 0 ? '+' : '') + n;
    const verdict = grew
        ? `GREW: app.js ${d(head.app - base.app)} gz / CSS ${d(head.css - base.css)} gz (MUST) (${head.go || 'go version unknown'})`
        : `start bytes: OK (${head.go || 'go version unknown'})`;
    return { grew, verdict, line: `app.js base ${base.app} head ${head.app} (${d(head.app - base.app)}), start CSS base ${base.css} head ${head.css} (${d(head.css - base.css)}) (gz -9)` };
}

/** The ref to compare against: the argument, else CORAL_START_BASE (a branch on a trial charges itself for growth since its own base, not the trial's), else '' (the merge-base with origin/main) (#18287). */
export function baseRefFrom(arg, env = process.env) {
    return arg || String(env.CORAL_START_BASE || '').trim();
}

/** What a failure says: how to fix growth, and that a stale origin/main blames the author for growth that already landed (#18287). */
export const GROWTH_HINT = 'the start path grew: move the code into a lazy module (importOnce) or remove as much as you add (net zero). If this compares against origin/main, run git fetch origin main first: growth that already landed counts against you otherwise. A branch on a trial sets CORAL_START_BASE=<its own base ref>.';

function weighTree(root) {
    let out;
    try {
        out = execFileSync('go', ['test', './pkg/frontend', '-run', '^TestStartPathWeightIsWithinThePageWeightBaseline$', '-count=1', '-v'], { cwd: path.join(root, 'coral-go'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { out = String(e.stdout || ''); } // a tree over the ceiling fails the Go test but still prints its weights: the delta below is the clearer report
    const w = parseWeights(out);
    if (!w) throw new Error(`no start weights in ${root} (the test skipped or did not build?):\n${out}`);
    return w;
}

function main() {
    const git = (...a) => execFileSync('git', a, { cwd: process.cwd(), encoding: 'utf8' }).trim(); // the repository you are in, whichever worktree runs the script
    let top;
    try { top = git('rev-parse', '--show-toplevel'); } catch {
        console.log('start bytes: skipped, this copy has no git history (a remote run ships files only, #22974); run it in your worktree'); // the author's own test:cloud and the gate still check it
        return;
    }
    const ref = baseRefFrom(process.argv[2]);
    if (ref && ref.startsWith('-')) { console.error('usage: start_bytes_delta.mjs [base-ref]'); process.exit(2); }
    let base;
    try { base = git('rev-parse', '--verify', ref ? `${ref}^{commit}` : git('merge-base', 'HEAD', 'origin/main')); } catch (e) {
        if (ref) throw e;
        console.log('start bytes: skipped, no merge-base with origin/main here (a shallow clone or no origin); `git fetch origin main` to check'); // npm run test:cloud runs this too (#18186)
        return;
    }
    const tmp = mkdtempSync(path.join(tmpdir(), 'start-delta-'));
    const wt = path.join(tmp, 'base');
    try {
        git('worktree', 'add', '--detach', '-q', wt, base);
        // One `go` on the PATH measures both trees, and the line carries the toolchain that ran (runtime.Version): a go.mod `toolchain` that differs between base and head would flip the sign (#17930), so that is refused below, not compared.
        const [b, h] = [weighTree(wt), weighTree(top)];
        const result = compare(b, h, ACCEPTED_START_CSS, ACCEPTED_START_APP);
        console.log(result.line);
        if (b.go && h.go && b.go !== h.go) { console.log(`start bytes: UNKNOWN (base measured with ${b.go}, head with ${h.go}: run again with one toolchain)`); process.exitCode = 1; return; }
        if (result.grew) console.error(GROWTH_HINT);
        console.log(result.verdict); // the last line: "start bytes: OK (go1.x)" or "GREW: app.js +N gz / CSS +N gz (MUST) (go1.x)"
        if (result.grew) process.exitCode = 1;
    } finally {
        try { git('worktree', 'remove', '--force', wt); } catch { /* already gone */ }
        rmSync(tmp, { recursive: true, force: true });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
