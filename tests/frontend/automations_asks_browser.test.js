// Automations > Asks and an ask's page (task #24794, goal #382, the approved mock's option A): the list of what POST /api/intake took, each ask's page
// (source, playbook, team, goal, the steps, the tasks with their evidence and notes, warnings/refusals/overrides, the close-out), at 1280 and 390, Normal and Compact.
// The ask's words come from outside Coral: they are drawn as text only (a title with markup shows the markup as words, runs nothing), and only an http(s) link is a link.
// Drives Chrome over CDP through agent_view_harness.js with a stubbed /api/intakes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const now = Date.now();
const iso = ms => new Date(now + ms).toISOString();
const HOSTILE = 'Export <img src=x onerror="window.__pwn=1"> invoices';
const ID = 'in-0123456789ab';
const warn = (task, rule, missing) => ({ task_id: task, goal_id: 412, rule, missing, state: 'open', event: 'complete', created_at: iso(-600000), updated_at: iso(-600000) });
const WAIVER = { task_id: 506, goal_id: 402, intake_id: 'in-0123456789ab', rule: 'evidence:pull_request', reason: 'The help pages live in the wiki <img src=x onerror="window.__pwn=1">', waived_by: 'Operator', created_at: iso(-300000) }; // the Operator's override (slice 2, #24790); its reason is their words, drawn as text
const TASKS = [
    { id: 501, title: 'Choose the CSV columns', status: 'completed', assigned_to: 'Backend Dev', at: iso(-3600000), pull_requests: ['https://github.example/acme/app/pull/88'], commits: [], approvals: 2, reviewers: 2, warnings: [] },
    { id: 504, title: 'Large exports run in the background', status: 'review_pending', assigned_to: 'Backend Dev', at: iso(-1800000), pull_requests: [], commits: [], approvals: 0, reviewers: 2, warnings: [warn(504, 'evidence:pull_request', 'no pull request link is recorded on the task')] },
    { id: 506, title: 'An empty month gives a file with only the header', status: 'in_progress', assigned_to: 'Frontend Dev', at: iso(-600000), pull_requests: ['javascript:alert(1)'], commits: [], approvals: 0, reviewers: 2, warnings: [], waivers: [WAIVER] },
];
const RUNNING = { id: ID, source: 'linear', ext_id: 'ENG-812', title: HOSTILE, link: 'https://linear.example/ENG-812', labels: ['agent-ready'], playbook: 'feature', playbook_hash: '3f9c2a1' + 'b'.repeat(57), board_id: 'b-asks', goal_id: 412, goal_title: 'Export invoices as CSV', goal_state: 'active', status: 'running', tasks_done: 1, tasks_total: 3, warnings: 1, refused: 0, overrides: 0, has_callback: true, created_by: 'intake:linear', created_at: iso(-7200000), updated_at: iso(-600000), team: 'export-invoices' };
const LIST = [
    RUNNING,
    { id: 'in-aaaaaaaaaaaa', source: 'slack', ext_id: 'C0-5512', title: 'Rename the billing page', link: 'javascript:alert(2)', labels: [], status: 'no_playbook', tasks_done: 0, tasks_total: 0, warnings: 0, refused: 0, overrides: 0, has_callback: false, created_by: 'intake:slack', created_at: iso(-86400000 * 3), updated_at: iso(-86400000 * 3) },
    { id: 'in-bbbbbbbbbbbb', source: 'pagerduty', ext_id: 'INC-198', title: 'Login fails for SSO users', labels: [], playbook: 'incident', playbook_hash: 'a'.repeat(64), board_id: 'b-sso', goal_id: 404, goal_state: 'done', status: 'callback_failed', tasks_done: 4, tasks_total: 4, warnings: 0, refused: 0, overrides: 0, has_callback: true, callback_state: 'failed', created_by: 'intake:pagerduty', created_at: iso(-86400000 * 2), updated_at: iso(-86400000), team: 'incident-response' },
];
const DETAIL = { ok: true, ask: { ...RUNNING, playbook_file: 'Coral playbooks folder: feature.yaml', rules: { reviewers: 2, evidence: ['pull_request'], level: 'warn' }, tasks: TASKS, rule_warnings: [warn(504, 'evidence:pull_request', 'no pull request link is recorded on the task')], rule_waivers: [WAIVER], callback_to: 'linear.example', callback_attempts: 0, posted_with: 'api_key' }, playbook_now: 'changed', team: 'export-invoices', team_members: 5, team_template: 'coding-team' };
const STUB = `(() => { const real = window.fetch; window.__calls = [];
    const J = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
    window.fetch = (u, o) => { const s = String(u), method = (o && o.method) || 'GET';
        if (/\\/api\\/intakes(\\?|$)/.test(s)) { window.__calls.push([method, s]); return J({ asks: ${JSON.stringify(LIST)} }); }
        if (/\\/api\\/intakes\\/${ID}$/.test(s)) { window.__calls.push([method, s]); return J(${JSON.stringify(DETAIL)}); }
        return real(u, o); }; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await waitFor(`document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).every(a => a.playState === 'finished' || a.playState === 'idle')`, 'screenshot transitions finished'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const themed = async (name, w) => { for (const t of ['dark', 'light']) { await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}); true`); await shot(`${name}-${t}-${w}`); } await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`); };
    const visit = path => ev(`history.pushState(null, '', ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent('popstate')); true`);
    const rowSize = size => ev(`document.documentElement.setAttribute('data-row-size', ${JSON.stringify(size)}); window.dispatchEvent(new CustomEvent('coral:row-size', { detail: { size: ${JSON.stringify(size)} } })); true`);
    const shown = sel => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`window.__errs = []; addEventListener('error', e => window.__errs.push(String(e.message))); addEventListener('unhandledrejection', e => window.__errs.push(String(e.reason && e.reason.stack || e.reason))); localStorage.clear(); true`);
            await rowSize('normal');

            // the list
            await visit('/automations/asks');
            await waitFor(`${shown('.asks-list tr.dt-row')}.length === 3`, at + 'the three asks', 10000);
            const listText = await ev(`document.querySelector('.asks-list').textContent`);
            assert.ok(listText.includes(HOSTILE), at + 'the title with markup shows as words: ' + listText.slice(0, 300));
            assert.match(listText, /Running/, at + 'the running ask says Running');
            assert.match(listText, /No playbook/, at + 'the refused ask says No playbook');
            assert.match(listText, /Callback failed/, at + 'the failed callback says so');
            assert.match(listText, /1\/3/, at + 'the progress of the running ask');
            assert.equal(await ev(`document.querySelectorAll('.asks-list img').length`), 0, at + 'no image element from the title');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.asks-list a, .ask-page a')].filter(a => /^javascript:/i.test(a.getAttribute('href') || '')).map(a => a.outerHTML.slice(0, 200))`), [], at + 'a javascript: link is no link');
            assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, at + 'no sideways scroll on the list');
            await themed('asks-list', w);
            if (!mobile) { await rowSize('compact'); await waitFor(`${shown('.asks-list thead th')}.length >= 4`, at + 'Compact draws the list as a table', 4000); await themed('asks-list-compact', w); await rowSize('normal'); }

            // the ask's page
            await visit(`/automations/asks/${ID}`);
            await waitFor(`!!document.querySelector('.ask-page h2') && ${shown('.ask-tasks-list tr.dt-row')}.length === 3`, at + "the ask's page with its three tasks", 10000);
            assert.equal(await ev(`document.querySelector('.ask-page h2').textContent`), HOSTILE, at + 'the heading is the title, as words');
            assert.equal(await ev(`document.querySelectorAll('.ask-page img').length`), 0, at + 'no image element on the page');
            assert.equal(await ev(`window.__pwn`), undefined, at + 'nothing from the title ran');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.ask-tiles:not(.ask-close) .ask-tile-label')].map(e => e.textContent.trim())`), ['Source', 'Playbook', 'Team', 'Goal'], at + 'the four facts of the mock');
            const page = await ev(`document.querySelector('.ask-page').textContent.replace(/\\s+/g, ' ')`);
            assert.match(page, /posted with your API key/, at + 'how it was posted');
            assert.match(page, /3f9c2a1/, at + "the playbook's version as its short hash");
            assert.match(page, /changed since/i, at + 'the playbook file changed since: said, with no link (decided)');
            assert.match(page, /from Coding Team/, at + "the team's template");
            assert.match(page, /sent to linear\.example\./, at + 'where the report goes: its host only (a webhook secret can sit in the path)');
            assert.match(page, /PR #88/, at + 'the pull request chip');
            assert.match(page, /Reviews 2 of 2/, at + 'the reviews chip');
            assert.match(page, /You waived "pull request" for this task\./, at + "the Operator's override in the list (slice 2)");
            assert.match(page, /Your reason: "The help pages live in the wiki <img/, at + 'the reason as text');
            assert.equal(await ev(`document.querySelectorAll('.ask-page img[src="x"]').length`), 0, at + 'the reason draws no markup');
            assert.equal(await ev(`${shown('.ask-events .ask-chip')}.map(e => e.textContent.trim()).join(',')`), 'Override,Warning', at + 'newest first: the override, then the warning');
            assert.match(page, /No refusal: a refused move is told to the agent at once/, at + 'refusals are not kept: an empty line');
            assert.equal(await ev(`[...document.querySelectorAll('.ask-page a[href]')].every(a => /^(https:|http:|\\/)/.test(a.getAttribute('href')))`), true, at + 'every link on the page is http(s) or in-app');
            assert.equal(await ev(`[...document.querySelectorAll('.ask-page a')].some(a => a.textContent.includes('Open in linear') && a.getAttribute('href') === 'https://linear.example/ENG-812')`), true, at + 'Open in linear goes to the ask');
            assert.equal(await ev(`${shown('.ask-page button')}.some(b => b.textContent.trim() === 'Send again')`), false, at + 'no Send again: the callback has not failed');
            assert.equal(await ev(`${shown('.ask-tasks-list .ask-note')}.map(e => e.textContent.split(':')[0]).join(',')`), 'Warning,Override', at + "Normal: each task's warning or override sits under it");
            assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, at + 'no sideways scroll on the page');
            if (mobile) {
                assert.equal(await ev(`getComputedStyle(document.querySelector('.ask-tiles')).gridTemplateColumns.split(' ').length`), 2, at + 'the facts are two by two (the mock)');
                assert.equal(await ev(`${shown('.ask-size')}.length`), 0, at + 'no row-size switch on a phone (the mock)');
            } else {
                assert.equal(await ev(`${shown('.ask-size [data-row-choice]')}.length`), 2, at + 'Normal and Compact beside the Tasks heading (the mock), drawn with the page');
                assert.equal(await ev(`(() => { const on = document.querySelector('.ask-size [data-row-choice][aria-checked="true"]'), p = document.createElement('span'); p.style.color = 'var(--link-text)'; on.parentElement.append(p); const want = getComputedStyle(p).color; p.remove(); return getComputedStyle(on).color === want; })()`), true, at + 'the chosen size is link-tinted as in Settings, not a solid fill (its rules are in settings.css, which this page does not load: task #24930)');
            }
            await themed('ask-page', w);
            if (!mobile) {
                await rowSize('compact');
                await waitFor(`${shown('.ask-tasks-list thead th')}.map(e => e.textContent.trim().toLowerCase()).join(',') === 'task,evidence,rules,owner,status,updated'`, at + "Compact: the mock's columns", 4000);
                assert.equal(await ev(`${shown('.ask-tasks-list .ask-note')}.length`), 0, at + 'Compact: no note rows; the Rules column says Warning or Override');
                assert.equal(await ev(`${shown('.ask-tasks-list td[data-key="rules"] .chip')}.map(e => e.textContent.trim()).join(',')`), 'Warning,Override', at + 'the task with a warning, the task with an override');
                assert.match(await ev(`${shown('.ask-tasks-list .ask-task-num')}.map(e => e.textContent).join(',')`), /^#501,#504,#506$/, at + 'Compact: the number before the title');
                await themed('ask-page-compact', w);
                await rowSize('normal');
            }
            assert.deepEqual(await ev(`window.__errs`), [], at + 'no page error');
        }
    } finally { await client.close(); }
    console.log('PASS Automations > Asks: list and ask page at 1280 and 390, Normal and Compact, words as text, links http(s) only');
})().catch(e => { console.error(e); process.exit(1); });
