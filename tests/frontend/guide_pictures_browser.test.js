// The Getting started guide's pictures (task #24517; #19019 took the dark set from an uncommitted rig): this suite takes all nine, once in the dark theme and once in the light, from the same
// scenes, so each pair matches. It runs only when CORAL_GUIDE_CAPTURE names a folder (a capture, not a check): the runner's isolated server with mock-agent as every CLI, a five-agent team
// "skyline" on a throwaway git repo with two changed files, and the page's fetch standing in for the reads that need agents' own posts (Needs you, a file under review, Goals).
//   CORAL_GUIDE_CAPTURE=/some/dir CDP_FULL=1 node tests/frontend/run_cdp_suites.mjs --only guide_pictures --retries 0
//   node tests/frontend/guide_pictures_apply.mjs /some/dir     (writes the pairs into static/guide/getting-started.md)
// Each picture is cut from the page at 4/3 device scale (a 1200 px scene is 1600 px: sharp at the guide's ~756 px column on a 2x screen) and encoded to WebP by the page's own canvas.
'use strict';
// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('./helpers/child_process'); // windowsHide on (child_process_hygiene)
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { removeBoards, removeTeams } = require('./helpers/board_cleanup');

const OUT = process.env.CORAL_GUIDE_CAPTURE;
if (!OUT) { console.log('guide_pictures: SKIPPED (a capture: set CORAL_GUIDE_CAPTURE to a folder to take the guide\'s pictures)'); process.exit(0); }
if (process.platform === 'win32') { console.log('guide_pictures: SKIPPED on Windows (the scenes are a Mac/Linux capture)'); process.exit(0); }

const W = 1200, H = 620, SCALE = 4 / 3, QUALITY = 0.82;
const TEAM = "skyline" + __boardRun;
const MEMBERS = ['Orchestrator', 'Backend', 'Frontend', 'Designer', 'Reviewer'];

// A throwaway project with one commit and two changes after it (a new test file, an edited source file): the Files dock's "2 files changed".
function demoRepo() {
    // under the test server's own home (the runner's shard: data/ and home/ side by side), so Coral writes it ~/projects/demo-app as on a person's computer
    const home = process.env.CORAL_TEST_DATA_DIR ? path.join(path.dirname(process.env.CORAL_TEST_DATA_DIR), 'home') : fs.mkdtempSync(path.join(os.tmpdir(), 'guide-'));
    const dir = path.join(home, 'projects', 'demo-app'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com' } });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'forecast.go'), 'package skyline\n\n// Forecast is five days of weather for one city.\ntype Forecast struct {\n\tCity string\n\tDays []Day\n}\n\ntype Day struct {\n\tHigh, Low int\n}\n\nfunc (f Forecast) Len() int { return len(f.Days) }\n');
    git('add', '.'); git('commit', '-q', '-m', 'Forecast type');
    fs.writeFileSync(path.join(dir, 'forecast.go'), 'package skyline\n\n// Forecast is five days of weather for one city.\ntype Forecast struct {\n\tCity string\n\tDays []Day\n}\n\n// Day is one day\'s highs, lows and rain.\ntype Day struct {\n\tHigh, Low int\n\tFeelsLike int\n\tRainMM    float64\n}\n\n// Len is the number of days, at most five.\nfunc (f Forecast) Len() int {\n\tif len(f.Days) > 5 {\n\t\treturn 5\n\t}\n\treturn len(f.Days)\n}\n');
    fs.writeFileSync(path.join(dir, 'forecast_test.go'), 'package skyline\n\nimport "testing"\n\nfunc TestLenCapsAtFive(t *testing.T) {\n\tf := Forecast{City: "Lisbon", Days: make([]Day, 7)}\n\tif got := f.Len(); got != 5 {\n\t\tt.Fatalf("Len() = %d, want 5", got)\n\t}\n}\n\nfunc TestLenEmpty(t *testing.T) {\n\tif got := (Forecast{}).Len(); got != 0 {\n\t\tt.Fatalf("Len() = %d, want 0", got)\n\t}\n}\n');
    return dir;
}

// What the mock agents answer (MOCK_AGENT_REPLIES): a turn with one tool step, so a chat shows work, not a canned hello.
const REPLIES = [
    { when: 'feels-like', text: 'Done: each day now has its feels-like figure and its rain, and the forecast stops at five days. The new tests cover both.', tool: { name: 'Bash', command: 'go test ./...', output: 'ok  \tskyline\t0.4s' } },
    { when: 'narrow', text: 'The five days now wrap to two rows under 480 px, so nothing scrolls sideways. I posted a screenshot for review.', tool: { name: 'Bash', command: 'npm test -- forecast', output: 'Tests: 6 passed, 6 total' } },
    { text: 'On it. I will post an update on the board when it is done.' },
];

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation, Input } = client;
    await Promise.all([Page.enable(), Runtime.enable()]);
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady, settle } = require('./helpers/wait').bind(ev);
    const MOD = `(window.__coralStatic||'/static/')`;
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }${body === undefined ? '' : `, body: ${JSON.stringify(JSON.stringify(body))}`} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const repo = demoRepo();
    let board = '';
    const pictures = {};
    // A rectangle of the page, in CSS px, as a PNG at the capture scale.
    const cut = async (x, y, w, h) => (await Page.captureScreenshot({ format: 'png', clip: { x, y, width: w, height: h, scale: 1 }, captureBeyondViewport: false })).data;
    // A small rectangle drawn larger (zoom 2 at the capture scale), for a picture of a few controls.
    const cutZoom = async (x, y, w, h, zoom) => (await Page.captureScreenshot({ format: 'png', clip: { x, y, width: w, height: h, scale: zoom } })).data;
    // Pieces laid out on one canvas (CSS px; gap between them filled with the page background) and encoded as WebP by the page.
    const encode = (pieces, { gap = 0, bg = null } = {}) => ev(`(async () => {
        const pieces = ${JSON.stringify(pieces)}, gap = ${gap}, s = ${SCALE};
        const imgs = await Promise.all(pieces.map(p => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + p.png; })));
        const w = imgs.reduce((a, i) => a + i.naturalWidth, 0) + Math.round(gap * s) * (imgs.length - 1), h = Math.max(...imgs.map(i => i.naturalHeight));
        const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
        g.fillStyle = ${JSON.stringify(bg)} || getComputedStyle(document.documentElement).getPropertyValue('--bg-primary') || '#000'; g.fillRect(0, 0, w, h);
        let x = 0; for (const i of imgs) { g.drawImage(i, x, 0); x += i.naturalWidth + Math.round(gap * s); }
        return { w, h, url: c.toDataURL('image/webp', ${QUALITY}) };
    })()`);
    const keep = async (n, theme, pieces, opts) => {
        const r = await encode(pieces, opts);
        if (!r.url.startsWith('data:image/webp')) throw new Error('the canvas did not encode WebP');
        const file = path.join(OUT, `${n}-${theme}.webp`);
        fs.writeFileSync(file, Buffer.from(r.url.split(',')[1], 'base64'));
        pictures[`${n}-${theme}`] = { file, w: r.w, h: r.h, bytes: fs.statSync(file).size };
        console.log(`picture ${n} ${theme}: ${r.w}x${r.h}, ${fs.statSync(file).size} bytes`);
    };
    const box = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const LIVE = `import(${MOD} + 'state.js').then(({ state }) => state.liveSessions || [])`;
    const open = async (agentName) => {
        const a = await ev(`${LIVE}.then(l => l.find(s => s.board_project === ${JSON.stringify(board)} && (s.display_name || s.name) === ${JSON.stringify(agentName)}) || null)`);
        if (!a) throw new Error('no live agent ' + agentName);
        await ev(`window.selectLiveSession(${JSON.stringify(a.name)}, ${JSON.stringify(a.agent_type)}, ${JSON.stringify(a.session_id)}); true`);
        await waitFor(`!!document.querySelector('#live-session-view') && document.querySelector('#live-session-view').getClientRects().length > 0`, `${agentName}'s pane`);
        return a;
    };
    // The models Claude lists for an account (the dialog's Model list), with its own default first, as a signed-in CLI answers.
    const MODELS = `(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('coral-models:v1:')) localStorage.removeItem(k); const R = window.fetch;
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); if (!url.pathname.startsWith('/api/agents/models')) return R(u, o);
            const t = url.searchParams.get('type') || 'claude', L = ['low', 'medium', 'high'];
            const models = t === 'claude' ? [{ value: 'default', display_name: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday tasks' }, { value: 'claude-opus-5-5', display_name: 'Opus 5.5', efforts: L }, { value: 'claude-sonnet-5-5', display_name: 'Sonnet 5.5', efforts: L }, { value: 'claude-haiku-5-5', display_name: 'Haiku 5.5', efforts: L }] : [];
            return Promise.resolve(new Response(JSON.stringify({ agent_type: t, fetched_at: new Date().toISOString(), refreshing: false, source: 'account', models, thinking: L }), { status: 200, headers: { 'content-type': 'application/json' } })); };
        return true; })()`;
    // The pictures show the screens a person works in: the two first-run notices (sign-in off on a test server, the Auto mode note) are closed in a real install, so they are left out here.
    const CLEAN = `(() => { if (!document.getElementById('guide-shot-style')) { const st = document.createElement('style'); st.id = 'guide-shot-style'; st.textContent = '.local-auth-banner, #launch-disclosure-banner, #launch-notice-room { display: none !important; }'; document.head.append(st); } return true; })()`;
    const load = async (theme) => {
        await ev(`localStorage.setItem('coral-theme', ${JSON.stringify(theme)}); true`); // this browser's choice (theme_init.js), so the server's settings are not changed
        const l = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await l; await coralReady();
        await waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, `the ${theme} theme`);
        await ev(CLEAN); await ev(`document.fonts.ready.then(() => true)`);
    };
    const send = (a, text) => api('POST', `/api/sessions/live/${encodeURIComponent(a.name)}/send`, { command: text, agent_type: a.agent_type, session_id: a.session_id });
    const chatHas = text => `[...document.querySelectorAll('#live-session-view .chat-message, #live-session-view [class*=chat]')].some(e => e.textContent.includes(${JSON.stringify(text)}))`;
    const DESIGN_HEX = 'd'.repeat(64), DESIGN_MD = '# Skyline: theme note\n\nSkyline shows five days of weather for one city. This note proposes how it looks in the dark and in the light, and what it costs to build.\n\n## Open question\n\nShould Skyline open in a dark theme or a light one?\n\n## Why it matters\n\nPeople check the weather in three places: on the way out the door in the morning, at a desk during the day, and in bed at night. The night case is the one where a bright screen hurts.\n\n## Proposal\n\nDark by default, because people check the weather at night, with a light switch in the corner.\n\n| Surface | Dark | Light |\n|---|---|---|\n| Page background | #0e1116 | #ffffff |\n| Forecast card | #12161d | #f4f6fa |\n| Text | #e7ebf2 | #141820 |\n';
    // Needs you's three kinds: a question with answers, a permission, a file for review (its comments: a thread with the agent's reply)
    const NEEDS = (team, label) => `(() => { const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })), ago = m => new Date(Date.now() - m * 60000).toISOString();
        const file = { id: ${JSON.stringify(DESIGN_HEX)}, name: 'design-note.md', media_type: 'text/markdown', size: 900, created_at: ago(3), source: 'upload', available: true, tags: ['for review'], uri: 'coral://artifacts/${DESIGN_HEX}', session_id: 'g-designer', produced_by: 'Designer', review_question: 'Dark or light by default?', board_id: '${team}', board_label: '${label}' };
        const items = { '${team}': [file] };
        window.fetch = (url, opts = {}) => { const u0 = new URL(String(url), location.href);
            if (u0.pathname === '/api/team-artifacts') return json({ ...window.__reviewFixturePage(u0, location.href, items), teams: [{ board_id: '${team}', team: '${label}', all: 1 }] });
            const u = window.__reviewFixtureURL(String(url), location.origin), m = u.pathname.match(/^\\/api\\/board\\/([^/]+)\\/artifacts$/);
            if (m && items[m[1]]) return json({ project: m[1], artifacts: items[m[1]], has_more: false });
            if (u.pathname === '/api/operator-asks') return json([{ board: '${team}', board_label: '${label}', kind: 'agent', id: 41, asker: 'Orchestrator', text: 'Which should the team build first?', at: ago(1), options: ['The five-day chart', 'The rain alert'] }]);
            if ((opts.method || 'GET') !== 'GET' && String(url).includes(${JSON.stringify(DESIGN_HEX)}) && !String(url).includes('/comments')) return json({ ok: true }); // opening the file marks it read: not a file the server has
            return R(url, opts); };
        return true; })()`;
    const phaseB = async () => {
        const { connect } = require('./agent_view_harness');
        const h = await connect();
        const S = `(window.__coralStatic || '/static/')`;
        const hcut = async (x, y, w, hh) => (await h.Page.captureScreenshot({ format: 'png', clip: { x, y, width: w, height: hh, scale: 1 } })).data;
        const hkeep = async (n, theme, png) => { const r = await h.ev(`(async () => { const i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = 'data:image/png;base64,${png}'; }); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext('2d').drawImage(i, 0, 0); return { w: c.width, h: c.height, url: c.toDataURL('image/webp', ${QUALITY}) }; })()`);
            const file = path.join(OUT, `${n}-${theme}.webp`); fs.writeFileSync(file, Buffer.from(r.url.split(',')[1], 'base64')); pictures[`${n}-${theme}`] = { file, w: r.w, h: r.h, bytes: fs.statSync(file).size }; console.log(`picture ${n} ${theme}: ${r.w}x${r.h}, ${fs.statSync(file).size} bytes`); };
        const QA = { name: 'qa', session_id: '00000001-0000-4000-8000-0000000000aa', agent_type: 'codex', server: 'local', status: 'idle', display_name: 'QA', board_project: board, board_label: TEAM, working_directory: repo, waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: npm test', waiting_since: new Date(Date.now() - 120000).toISOString() };
        try {
            await h.Page.enable(); await h.Page.addScriptToEvaluateOnNewDocument({ source: h.PRELOAD });
            for (const theme of ['dark', 'light']) {
                await h.Emulation.setDeviceMetricsOverride({ width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
                await h.ev(`localStorage.setItem('coral-theme', ${JSON.stringify(theme)}); localStorage.removeItem('coral-inbox-needs-filters'); true`).catch(() => {});
                await h.Page.navigate({ url: BASE + '/' }); await h.Page.loadEventFired(); await h.install(); await require('./helpers/wait').coralReady(h.ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await h.ev(`localStorage.setItem('coral-theme', ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
                await h.ev(CLEAN); await h.ev(NEEDS(board, TEAM)); await h.ev(require('./helpers/comments_stub').stubFetch(DESIGN_HEX, DESIGN_MD));
                await h.ev(`window.__cs = [{ id: 1, parent_id: null, anchor: null, body: 'The rain chart blue is hard to read on the dark card. Can you lighten it and tick the chart off the checklist?', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: new Date(Date.now() - 240000).toISOString() },
                    { id: 2, parent_id: 1, anchor: null, body: 'Done: the rain bar is lighter on dark (5.1 to 1 contrast) and the chart is ticked off. Decision recorded: dark by default.', author: { kind: 'agent', issuer: 'local', subject: 'Designer' }, created_at: new Date(Date.now() - 200000).toISOString() }]; window.__next = 3; true`);
                // 1: Needs you
                await h.ev(`(async () => { const { state } = await import(${S} + 'state.js'); const m = await import(${S} + 'inbox_tab.js'); state.liveSessions = [${JSON.stringify(QA)}]; m.updateInboxTab(); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
                await h.waitFor(`document.querySelectorAll('#group-table-view .needs-ledger .nl-row').length >= 3`, 'the three Needs you rows', 15000);
                await h.ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`); await h.ev(`document.fonts.ready.then(() => true)`); await require('./helpers/wait').settle(h.ev, 1200);
                await hkeep(1, theme, await hcut(0, 0, W, H));
                // 2: the file under review, its comment thread open
                await h.ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .needs-ledger .nl-row')].find(r => r.textContent.includes('design-note.md')); (r.querySelector('.nl-file-open, .ir-name, .nl-title') || r).click(); return true; })()`);
                await h.waitFor(`!!document.querySelector('.artifact-viewer-markdown') && document.querySelector('.artifact-viewer-markdown').textContent.includes('Skyline')`, 'the file in the viewer', 15000);
                await h.waitFor(`/Comments \\(1\\)/.test(document.querySelector('.ac-toggle')?.textContent || '')`, 'the comment count', 10000).catch(() => {}); await require('./helpers/wait').settle(h.ev, 500);
                await h.ev(`(() => { const b = document.querySelector('.ac-toggle'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
                await h.waitFor(`!!document.querySelector('.ac-sheet-open')`, 'the comments open', 8000).catch(() => {});
                await h.waitFor(`[...document.querySelectorAll('*')].some(e => e.children.length === 0 && /Decision recorded/.test(e.textContent))`, 'the comment thread', 10000).catch(() => {});
                await require('./helpers/wait').settle(h.ev, 1000);
                await hkeep(2, theme, await hcut(0, 0, W, H));
                // 9: Goals in the Inbox, every state (All picked)
                await h.Page.navigate({ url: BASE + '/' }); await h.Page.loadEventFired(); await h.install(); await require('./helpers/wait').coralReady(h.ev, 'startup', 'liveList', 'settings');
                await h.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; localStorage.removeItem('coral-inbox-goals-filters'); localStorage.setItem('coral-row-size', 'compact'); document.documentElement.dataset.rowSize = 'compact'; true`); await h.ev(CLEAN);
                await h.ev(`(() => { const DW = { 1: 'Type any city and see five days, each with a high, a low and rain', 2: 'Every screen reads at 4.5 to 1 contrast in the dark theme', 3: 'With the network off, the last city still shows its forecast', 4: 'A rain alert arrives an hour before rain' }; const T = (id, goal, title, status, who, at) => ({ id, board_id: ${JSON.stringify(board)}, board_label: ${JSON.stringify(TEAM)}, goal_id: goal, title, status, priority: 'medium', assigned_to: who, created_by: 'Orchestrator', created_at: new Date(Date.now() - (at + 30) * 60000).toISOString(), updated_at: new Date(Date.now() - at * 60000).toISOString() });
                    const TK = { 1: [T(101, 1, 'Forecast API client', 'completed', 'Backend', 40), T(102, 1, 'Five-day card layout', 'completed', 'Frontend', 22), T(103, 1, 'Add the feels-like temperature', 'in_progress', 'Backend', 4), T(104, 1, 'City search box', 'pending', 'Frontend', 12)], 2: [T(105, 2, 'Pick the dark palette', 'completed', 'Designer', 30), T(106, 2, 'Theme switch in the corner', 'in_progress', 'Frontend', 9)], 3: [T(107, 3, 'Cache the last forecast', 'pending', 'Backend', 26), T(108, 3, 'Offline banner', 'pending', 'Frontend', 26)] };
                    const R = window.fetch, ago = m => new Date(Date.now() - m * 60000).toISOString(), g = (id, title, state, at, rollup) => ({ id, board_id: ${JSON.stringify(board)}, board_label: ${JSON.stringify(TEAM)}, title, outcome: title, state, driver: 'Orchestrator', updated_at: ago(at), rollup, done_when: DW[id] });
                    const G = [g(1, 'Skyline shows a five-day forecast for any city', 'active', 4, { done: 2, active: 1, blocked: 0, queued: 1, total: 4 }), g(2, 'Skyline has a dark theme', 'active', 9, { done: 1, active: 1, blocked: 0, queued: 0, total: 2 }), g(3, 'Skyline works offline for the last city', 'blocked', 26, { done: 0, active: 0, blocked: 1, queued: 1, total: 2 }), g(4, 'Skyline sends a rain alert', 'proposed', 51, { done: 0, active: 0, blocked: 0, queued: 0, total: 0 })];
                    window.fetch = (u, o) => { if (/\\/tasks\\?goal=/.test(String(u))) return Promise.resolve(new Response(JSON.stringify({ tasks: TK[new URL(String(u), location.href).searchParams.get('goal')] || [], next_cursor: '' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); if (!/\\/api\\/goals(\\?|$)/.test(String(u))) return R(u, o); const st = new URL(String(u), location.href).searchParams.get('state'); const rows = st ? G.filter(x => st.split(',').includes(x.state)) : G;
                        return Promise.resolve(new Response(JSON.stringify({ goals: rows, next_cursor: '', state_counts: { active: 2, blocked: 1, proposed: 1, done: 0, dropped: 0 } }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; return true; })()`);
                await h.ev(`window.switchNavTab('hub-inbox'); true`);
                await h.waitFor(`!!document.querySelector('.view-list-item[data-key="goals"]')`, 'the Inbox folders', 10000); await h.ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
                await h.waitFor(`document.querySelectorAll('.goal-decision-head').length >= 1 && !!document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu')`, 'the goals', 10000);
                await h.ev(`(() => { document.querySelector('.gc-states.filter-menu>button').click(); const b = [...document.querySelectorAll('.gc-states.filter-menu [role=menuitemcheckbox]')].find(b => b.textContent.trim().startsWith('All')); if (b) b.click(); document.body.click(); return true; })()`);
                await h.waitFor(`document.querySelectorAll('.goal-decision-head').length >= 4`, 'all four goals', 8000).catch(() => {});
                await require('./helpers/wait').settle(h.ev, 1000);
                await hkeep(9, theme, await hcut(0, 0, W, H)); await h.ev(`localStorage.removeItem('coral-row-size'); delete document.documentElement.dataset.rowSize; true`);
                // 8: New goal, written: the Guide rail answers as it is filled in
                await h.Emulation.setDeviceMetricsOverride({ width: 1240, height: 850, deviceScaleFactor: SCALE, mobile: false });
                await h.Page.navigate({ url: `${BASE}/team/${board}/goals` }); await h.Page.loadEventFired(); await h.install(); await require('./helpers/wait').coralReady(h.ev, 'startup', 'settings');
                await h.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`); await h.ev(CLEAN);
                await h.waitFor(`!!document.querySelector('#team-panel-goals .goals-new')`, 'the New goal button', 15000);
                await h.ev(`document.querySelector('#team-panel-goals .goals-new').click(); true`);
                await h.waitFor(`!!document.querySelector('.goals-dialog #goal-new-title')`, 'the New goal form', 8000);
                await h.ev(`(() => { const d = document.querySelector('.goals-dialog'), put = (sel, v) => { const e = d.querySelector(sel); if (!e) return; e.focus(); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
                    put('#goal-new-title', 'Skyline works on a phone-sized window');
                    put('#goal-new-description', "People can read Skyline's five-day forecast in a narrow window, without asking for help.\\n- All five days fit without sideways scrolling\\n- Highs, lows and the feels-like figure stay readable");
                    put('#goal-new-done', 'Open Skyline in a 390 px window and read all five days without scrolling sideways'); document.activeElement.blur(); return true; })()`);
                await require('./helpers/wait').settle(h.ev, 1500);
                await hkeep(8, theme, await hcut(0, 0, 1240, 850));
                await h.ev(`(() => { const b = [...document.querySelectorAll('.goals-dialog button')].find(b => /^Cancel$/.test(b.textContent.trim())); if (b) b.click(); return true; })()`);
            }
        } finally { await h.client.close(); }
    };
    let original = null, wrapDir = '';
    try {
        await Emulation.setDeviceMetricsOverride({ width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
        { const l = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await l; await coralReady(); }
        // the agents are the runner's mock-agent, ready at once and answering from REPLIES (put back at the end)
        const settings = (await api('GET', '/api/settings')).body; const set = settings.settings || settings;
        original = { cli_path_claude: set.cli_path_claude };
        if (!/mock-agent(\.exe)?$/.test(original.cli_path_claude || '')) throw new Error('the runner must point cli_path_claude at its mock-agent: ' + original.cli_path_claude);
        wrapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-mock-'));
        fs.writeFileSync(path.join(wrapDir, 'replies.json'), JSON.stringify(REPLIES));
        const q = x => "'" + x.replace(/'/g, "'\\''") + "'";
        fs.writeFileSync(path.join(wrapDir, 'claude'), `#!/bin/sh\nMOCK_AGENT_READY=1 MOCK_AGENT_QUIET=1 MOCK_AGENT_REPLIES=${q(path.join(wrapDir, 'replies.json'))} exec ${q(original.cli_path_claude)} "$@"\n`, { mode: 0o755 });
        await api('PUT', '/api/settings', { cli_path_claude: path.join(wrapDir, 'claude') });
        // the team: five mock agents on the demo repo
        const launched = await api('POST', '/api/sessions/launch-team', { board_name: TEAM, working_dir: repo, agent_type: 'claude', agents: MEMBERS.map(name => ({ name, prompt: `You are the ${name} of the skyline${__boardRun} team.` })) });
        if (!launched.body || !launched.body.agents) throw new Error('launch-team ' + launched.status + ' ' + JSON.stringify(launched.body).slice(0, 300));
        board = launched.body.board;
        await waitFor(`${LIVE}.then(l => l.filter(s => s.board_project === ${JSON.stringify(board)}).length === ${MEMBERS.length})`, 'the five agents in the live list', { timeout: 60000 });
        await ev(`window.switchNavTab && window.switchNavTab('agents'); true`);
        // a turn each for Backend and Frontend, so their chats show work
        for (const [who, ask, reply] of [['Orchestrator', 'Plan the week for the team.', 'post an update'], ['Designer', 'Draft the light theme.', 'post an update'], ['Reviewer', 'Review the forecast change.', 'post an update'], ['Backend', 'Add the feels-like figure and the rain to each day, and cap the forecast at five days.', 'feels-like figure and its rain'], ['Frontend', 'Make the forecast readable in a narrow window.', 'wrap to two rows']]) {
            const a = await open(who);
            await waitFor(`!document.querySelector('#live-session-view .chat-starting') || !document.querySelector('#live-session-view .chat-starting').getClientRects().length`, `${who} is ready`, { timeout: 60000 }).catch(() => {});
            await settle(1500);
            // A starting agent holds the message with 202 (#25116); the answer below proves delivery.
            const r = await send(a, ask);
            const held = r.status === 202 && r.body?.ok === true && r.body?.held === true && typeof r.body.held_id === 'string' && r.body.held_id.length > 0;
            if (r.status !== 200 && !held) throw new Error(`send to ${who}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
            await waitFor(chatHas(reply), `${who}'s answer in the chat`, { timeout: 60000 });
        }
        for (const theme of ['dark', 'light']) {
            await load(theme);
            await ev(`window.switchNavTab && window.switchNavTab('agents'); true`);
            // 7: the workspace (Backend, its chat, its two changed files)
            await open('Backend');
            await waitFor(chatHas('feels-like figure and its rain'), 'Backend\'s chat', { timeout: 20000 }); await settle(1200);
            await keep(7, theme, [{ png: await cut(0, 0, W, H) }]);
            // 4: the top bar and the agent's header bar
            const head = await box('#live-session-view .terminal-header');
            await keep(4, theme, [{ png: await cut(0, 0, W, Math.round(head ? head.y + head.h : 92)) }]);
            // 5: the header's controls, the bell on and then paused
            const ctl = async () => { const a = await box('#chat-find-btn'), b = await box('#chat-status-bar .chat-status-terminal'), h = await box('#live-session-view .terminal-header'); return cutZoom(a.x - 12, h.y, b.x + b.w - a.x + 24, h.h, 3); };
            const on = await ctl();
            await ev(`document.getElementById('notice-pause-btn').click(); true`); await settle(800);
            const paused = await ctl();
            await ev(`document.getElementById('notice-pause-btn').click(); true`); await settle(500);
            await keep(5, theme, [{ png: on }, { png: paused }], { gap: 12 });
            // 6: the same agent (Frontend) in Chat and in Terminal, side by side
            await open('Frontend');
            await waitFor(chatHas('wrap to two rows'), 'Frontend\'s chat', { timeout: 20000 }); await settle(1200);
            const pane = await box('#live-session-view');
            const chat = await cutZoom(pane.x, pane.y, pane.w, pane.h, 1.25);
            await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
            await waitFor(`!!document.getElementById('xterm-container') && getComputedStyle(document.getElementById('xterm-container')).display !== 'none' && !!document.querySelector('#xterm-container .xterm')`, 'the terminal', { timeout: 20000 }); await settle(2500); // xterm draws on a canvas: its text is not in the DOM
            const term = await cutZoom(pane.x, pane.y, pane.w, pane.h, 1.25);
            await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`); await settle(500);
            await keep(6, theme, [{ png: chat }, { png: term }], { gap: 10 });
            // 3: New agent, step 3 (the agent: provider, model, thinking, Launch)
            await ev(require('./helpers/new_agent').SOURCE); await ev(MODELS); await require('./helpers/new_agent').stubCliChecks(ev);
            await require('./helpers/new_agent').openNewAgent(ev, waitFor);
            await ev(`(() => { const f = window.__na.find('input', /^Folder/i); if (f) { f.value = ${JSON.stringify(repo)}; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); } return !!f; })()`);
            for (let i = 0; i < 4; i++) {
                const step = await require('./helpers/new_agent').stepLine(ev);
                if (/^Step 3/.test(step)) break;
                await ev(`(() => { const b = window.__na.find('button', /^(Next|Choose model)$/i); if (b) b.click(); return !!b; })()`); await settle(700);
            }
            await settle(1000);
            await keep(3, theme, [{ png: await cut(0, 0, W, H) }]);
            await ev(`(() => { const b = window.__na.find('button', /^Cancel$/i); if (b) b.click(); return true; })()`); await settle(500);
        }
        // ── Phase B: the Inbox scenes (1, 2, 9) and New goal (8). Their reads are agents' own posts, so the harness page stands in for them (agent_view_harness: its live list is the page's own) ──
        await phaseB();
        fs.writeFileSync(path.join(OUT, 'pictures.json'), JSON.stringify(pictures, null, 1));
        console.log(`guide_pictures: ${Object.keys(pictures).length} pictures in ${OUT}`);
    } finally {
        if (board) { await removeTeams(ev, [board]).catch(() => {}); await removeBoards(ev, [board]).catch(() => {}); }
        if (original) await api('PUT', '/api/settings', original).catch(() => {});
        await ev(`localStorage.removeItem('coral-theme'); true`).catch(() => {});
        fs.rmSync(repo, { recursive: true, force: true }); if (wrapDir) fs.rmSync(wrapDir, { recursive: true, force: true });
        await client.close();
    }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
