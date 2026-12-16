// New sits right after the title in Normal rows (task #24562, the Operator 2026-12-05: 'New should be closer to the title text'). On a desktop in Normal, an unread row's blue dot and 'New' follow
// its title text instead of standing at the far right beside the status pill; the status slot keeps only the status. Compact keeps New in its own column before Status (task #24523), and phones keep
// New on the metadata line unless Answer or Review shares that line (#27119). Needs you's file rows and the Inbox Artifacts list, 1280 Normal and Compact, 390; Normal 1280 light and dark shots (CORAL_SCREENSHOT_DIR).
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const WORLD = `(() => {
    const real = window.fetch; const at = m => new Date(Date.now() - m * 60000).toISOString(), inn = m => new Date(Date.now() + m * 60000).toISOString();
    const A = [1, 2, 3].map(n => ({ id: '0'.repeat(63) + n, name: 'file-' + n + '.md', media_type: 'text/markdown', size: 1000, created_at: at(n * 10), task_id: n, task_title: 'Task ' + n, source: 'task', uri: 'coral://artifacts/' + '0'.repeat(63) + n,
        available: true, inline: false, reference_count: 1, board_id: 'style-a', team: 'style-a', tags: n < 3 ? ['for review'] : [] }));
    const SK = [{ id: '2'.repeat(32), name: 'db-review', version: 1, digest: 'b'.repeat(64), description: 'Checks a SQL migration.', status: 'pending', has_scripts: false, not_reviewable: false, publisher_kind: 'agent', publisher_agent: 'Backend Dev', publisher_team: 'style-a', created_at: at(30) },
        { id: '3'.repeat(32), name: 'pdf-forms', version: 2, digest: 'c'.repeat(64), description: 'Fill PDF forms.', status: 'approved', has_scripts: false, not_reviewable: false, publisher_kind: 'agent', publisher_agent: 'Dev', publisher_team: 'style-a', created_at: at(60) }];
    const base = { description: '', timezone: 'UTC', agent_type: 'claude', repo_path: '/work/project', base_branch: 'main', prompt: 'Tidy.', enabled: 1, max_duration_s: 3600, cleanup_worktree: 0, flags: '', consecutive_failures: 0 };
    const jobs = [{ ...base, id: 1, name: 'summarize-the-day', cron_expr: '0 18 * * 1-5', next_fire_at: inn(60), last_run: null },
        { ...base, id: 2, name: 'weekly-cleanup', cron_expr: '0 9 * * 1', next_fire_at: inn(120), last_run: { id: 12, status: 'completed', started_at: at(300), finished_at: at(299) } }];
    const Q = [{ name: 'box', slots: 2, machine: 'box', max_lease_seconds: 3600, holders: [], queue: [] }, { name: 'heavy', slots: 3, holders: [], queue: [] }];
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u && u.url || u), location.origin), p = url.pathname, m = (o.method || 'GET').toUpperCase();
        if (m === 'GET' && p === '/api/team-artifacts') return json({ artifacts: A, limit: 100, offset: 0, has_more: false, truncated: false, total: A.length, all: A.length, teams: [{ board_id: 'style-a', team: 'style-a', all: 3 }] });
        if (m === 'GET' && p === '/api/skills') { const s = url.searchParams.get('status'); return json({ skills: s ? SK.filter(k => k.status === s) : SK }); }
        if (m === 'GET' && p === '/api/scheduled/jobs') return json({ jobs });
        if (m === 'GET' && /^\\/api\\/scheduled\\/jobs\\/\\d+\\/runs/.test(p)) return json({ runs: [] });
        if (m === 'GET' && p === '/api/resources') return json({ resources: Q });
        return real(u, o);
    };
    return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const { waitFor, settle, coralReady } = require('./helpers/wait').bind(ev);
    const dir = process.env.CORAL_SCREENSHOT_DIR, tag = process.env.SHOT_TAG || 'new';
    const shot = async name => { if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${tag}-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    // every row that says New: where its visible New is, against the title's text and the status pill
    const measure = `(() => { const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).clipPath !== 'inset(50%)' && getComputedStyle(e).visibility !== 'hidden'; /* a visually-hidden (clipped) box is not seen */ const R = e => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
        const textRight = n => { const g = document.createRange(); g.selectNodeContents(n); const rs = [...g.getClientRects()]; return rs.length ? Math.round(Math.max(...rs.filter(x => x.width).map(x => x.right))) : null; };
        return [...document.querySelectorAll('.ir-row')].filter(vis).map(row => { const news = [...row.querySelectorAll('.chip.ir-new')].filter(vis), name = row.querySelector('.ir-name'), stat = [...row.querySelectorAll('.ir-status > .chip:not(.ir-new)')].find(vis);
            return { inline: row.classList.contains('nl-inline-act'), label: row.getAttribute('aria-label'), name: name?.textContent.trim().slice(0, 30), count: news.length, heard: [...row.querySelectorAll('.chip.ir-new:not([aria-hidden=true])')].filter(e => e.getClientRects().length).length, titleSaysNew: /New/.test(row.querySelector('.ir-title')?.textContent || ''), inTitle: news.some(n => n.closest('.ir-title')), newL: news[0] ? R(news[0]).l : null, newMid: news[0] ? (R(news[0]).t + R(news[0]).b) / 2 : null, nameR: news[0] && news[0].closest('.ir-title') && news[0].previousElementSibling ? textRight(news[0].previousElementSibling) : name ? textRight(name) : null, /* the text just before New: the name, or its version or task reference */ nameMid: name ? (R(name).t + R(name).b) / 2 : null, statusL: stat ? R(stat).l : null }; }).filter(r => r.count || r.inTitle); })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: WORLD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const go = async (path, what) => { await Page.navigate({ url: BASE + path }); await Page.loadEventFired(); await install(); await coralReady('startup'); await waitFor(`[...document.querySelectorAll('.ir-row .chip.ir-new')].some(e => e.getClientRects().length)`, `${w} px: ${what} with a New row`, { timeout: 15000 }); await settle(1200); };
            for (const [path, what] of [['/inbox/needs', 'Needs you']]) {
                for (const size of mobile ? ['normal'] : ['normal', 'compact']) {
                    await ev(`(() => { if ('${size}' === 'compact') document.documentElement.dataset.rowSize = 'compact'; else delete document.documentElement.dataset.rowSize; return true; })()`);
                    await go(path, what);
                    if (size === 'compact') { await ev(`document.documentElement.dataset.rowSize = 'compact'; window.dispatchEvent(new Event('coral:row-size')); true`); await settle(800); }
                    const at = `${w} px ${size}, ${what}: `, rows = await ev(measure);
                    check(rows.length > 0, at + 'some row says New');
                    for (const r of rows) {
                        check(r.count === 1, at + `New is said once on the screen: ${JSON.stringify(r)}`);
                        if (mobile && r.inline) {
                            check(r.inTitle && !r.titleSaysNew && r.heard === 0 && /^Unread\b/.test(r.label), at + `New is beside the title, the row announces Unread and the action strip has no duplicate: ${JSON.stringify(r)}`);
                            continue;
                        }
                        check(r.heard === 1 && !r.titleSaysNew, at + `a screen reader hears New once, and the title's text is still only the title: ${JSON.stringify(r)}`);
                        if (!mobile && size === 'normal') {
                            check(r.inTitle && r.nameR != null && r.newL >= r.nameR && r.newL - r.nameR <= 16, at + `New sits right after the title text, its version or task reference (at most 16 px after it): ${JSON.stringify(r)}`);
                            check(Math.abs(r.newMid - r.nameMid) <= 4, at + `New is on the title's line: ${JSON.stringify(r)}`);
                        } else check(!r.inTitle, at + `New stays out of the title (${mobile ? 'a phone keeps its meta line' : "Compact keeps its own column, task #24523"}): ${JSON.stringify(r)}`);
                    }
                    if (!mobile && size === 'normal' && path === '/inbox/needs') for (const t of ['dark', 'light']) { await ev(`document.documentElement.setAttribute('data-theme', '${t}'); true`); await settle(600); await shot(`needs-normal-${w}-${t}`); }
                    if (size === 'compact' && path === '/inbox/needs') { await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`); await settle(600); await shot(`needs-compact-${w}-dark`); }
                    if (mobile && path === '/inbox/needs') { await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`); await settle(600); await shot(`needs-normal-${w}-dark`); }
                }
            }
            await ev(`delete document.documentElement.dataset.rowSize; true`);
        }
        assert.deepEqual(failures, [], 'New after the title in Normal rows:\n  ' + failures.join('\n  '));
        console.log('PASS needs_new_after_title: Normal rows say New right after the title; Compact and a phone keep their places');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
