const { TOUCH_AREA } = require('./helpers/touch_area');
// The same thing looks the same on every screen (task #24555, the Operator on the style walk #24537): 1. a state the person acts on is Needs you's pill, one word for one state ('To approve' for a
// waiting skill, 'To review' for a file, both blue; a skill never says 'Pending approval'); 2. a list with nothing in it at all is Needs you's empty card (Saved, Automations > Running now); 3. the
// Jobs list's Sort by and Ascending are the size of the list's other controls on a desktop (a 44 px touch box on a phone); 4. the Queue's resources are headed like Needs you's groups, not in the
// uppercase column-head style; 5. a list opened from the Inbox's sidebar on a desktop does not put the keyboard in its search box (no blue ring on arrival), as Needs you does not.
// 1280 and 390 px, light and dark shots (CORAL_SCREENSHOT_DIR); stubbed skills, files, jobs and resources over the isolated dev server.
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
    const dir = process.env.CORAL_SCREENSHOT_DIR, tag = process.env.SHOT_TAG || 'style';
    const shot = async name => { if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${tag}-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const themed = async (name, w) => { for (const t of ['dark', 'light']) { await ev(`document.documentElement.setAttribute('data-theme', '${t}'); true`); await settle(600); await shot(`${name}-${w}-${t}`); } };
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const visible = sel => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length)`;
    const pill = text => ev(`(() => { const c = ${visible('.chip')}.find(e => e.textContent.trim() === ${JSON.stringify(text)}); return c ? { blue: c.classList.contains('ir-tone-blue'), ir: [...c.classList].some(k => k.startsWith('ir-tone-')) } : null; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: WORLD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const go = async (path, ready, what) => { await Page.navigate({ url: BASE + path }); await Page.loadEventFired(); await install(); await coralReady('startup'); await waitFor(ready, at + what, { timeout: 15000 }); await settle(1500); };

            await go('/inbox/needs', `${visible('.ir-row')}.length > 0 || ${visible('.empty-state')}.length > 0`, 'Needs you');
            await themed('needs-you', w); // the reference

            // 1. one pill, one word for one state
            await go('/skills', `${visible('.chip')}.some(e => /^To approve|^Pending approval/.test(e.textContent.trim()))`, 'the skills list');
            const sk = await pill('To approve');
            check(sk && sk.blue, at + `Skills: a waiting skill is Needs you's blue 'To approve' pill: ${JSON.stringify(sk)}`);
            check(!(await ev(`${visible('.chip')}.some(e => /Pending approval/.test(e.textContent))`)), at + "Skills: no 'Pending approval' pill");
            await themed('skills', w);
            await go('/inbox/artifacts', `${visible('.chip')}.some(e => e.textContent.trim() === 'To review')`, 'the files');
            const fr = await pill('To review');
            check(fr && fr.blue, at + `Artifacts: a file for review is the blue 'To review' pill: ${JSON.stringify(fr)}`);
            check(!(await ev(`${visible('.chip')}.some(e => e.textContent.trim() === 'For review')`)), at + "Artifacts: no 'For review' pill");
            await themed('artifacts', w);

            // 2. the empty card
            for (const [path, name, ready] of [['/inbox/saved', 'saved', /saved for later/], ['/automations/running', 'running-now', /Nothing is running/]]) {
                await go(path, `${visible('.empty-state')}.some(e => ${ready}.test(e.textContent))`, name);
                const card = await ev(`(() => { const e = ${visible('.empty-state')}.find(e => ${ready}.test(e.textContent)); const cs = getComputedStyle(e), icon = getComputedStyle(e, '::before'); return { card: e.classList.contains('empty-state-card'), border: cs.borderTopWidth, align: cs.textAlign, icon: icon.content !== 'none' && parseFloat(icon.width) >= 40 }; })()`);
                check(card.card && card.border === '1px' && card.align === 'center' && card.icon, at + `${name}: the empty list is Needs you's card (border, icon tile, centred): ${JSON.stringify(card)}`);
                await themed(name, w);
            }

            // 3. the sort controls' size
            // a desktop's Jobs list is Compact for now (task #24558, the Operator: Skills, Queue and Automations stay Compact): its sort is the column heads; a phone keeps Sort by and Ascending
            await go('/automations/jobs', mobile ? `${visible('#phone-library-sort')}.length > 0` : `${visible('#group-table-view th')}.length > 0`, 'the jobs list');
            if (!mobile) {
                const compact = await ev(`(() => ({ bar: ${visible('.dt-sortbar .btn')}.length, heads: ${visible('#group-table-view th[aria-sort], #group-table-view th button')}.length }))()`);
                check(compact.bar === 0 && compact.heads > 0, at + `Jobs: Compact on a desktop (task #24558) sorts by its column heads, no Sort by bar: ${JSON.stringify(compact)}`);
            }
            const sortButton = mobile ? '#phone-library-sort' : '.dt-sortbar .btn', sortSelect = mobile ? '#phone-library-filter' : '.dt-sortbar select';
            const sizes = await ev(`(() => { const h = e => e ? Math.round((${TOUCH_AREA})(e).h) : null; return { dir: h(${visible(sortButton)}[0]), select: h(${visible(sortSelect)}[0]), search: h(${visible('#group-table-view .list-bar-search')}[0]) }; })()`);
            if (mobile) check(sizes.dir >= 44 && sizes.select >= 44, at + `Jobs: on a phone Sort by and Ascending stay 44 px touch targets: ${JSON.stringify(sizes)}`);

            await themed('jobs', w);

            // 4. the Queue's section heads
            await go('/queue', `${visible('.dt-group th')}.length > 0`, 'the queue');
            const head = await ev(`(() => { const cs = getComputedStyle(${visible('.dt-group th')}[0]); return { transform: cs.textTransform, size: cs.fontSize, weight: cs.fontWeight }; })()`);
            const needsHead = await ev(`(() => { const t = document.createElement('div'); t.className = 'inbox-needs-results'; t.innerHTML = '<table><tbody><tr class="dt-group"><th>x</th></tr></tbody></table>'; document.body.append(t); const cs = getComputedStyle(t.querySelector('th')), r = { transform: cs.textTransform, size: cs.fontSize, weight: cs.fontWeight }; t.remove(); return r; })()`);
            check(head.transform === 'none' && JSON.stringify(head) === JSON.stringify(needsHead), at + `Queue: a resource's heading is Needs you's group heading, not uppercase: ${JSON.stringify({ head, needsHead })}`);
            await themed('queue', w);
        }

        // 5. no search box takes the keyboard on arrival (a desktop, a real click in the Inbox's sidebar)
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 844, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/inbox/activity' }); await Page.loadEventFired(); await install(); await coralReady('startup'); await settle(1500);
        for (const word of ['Needs you', 'Saved', 'Artifacts', 'All chats']) {
            const c = await ev(`(() => { const e = ${visible('.sidebar-pane button.view-list-item')}.find(e => e.textContent.trim().replace(/^[a-z_0-9]+(?=[A-Z])/, '').replace(/\\s*\\d+$/, '') === ${JSON.stringify(word)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + 24), y: Math.round(b.top + b.height / 2) }; })()`);
            check(!!c, `sidebar: ${word} is listed`); if (!c) continue;
            for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: c.x, y: c.y, button: 'left', clickCount: 1 });
            await waitFor(`!!document.getElementById('group-table-title') && document.getElementById('group-table-title').textContent.trim().length > 0`, `${word} opened`);
            await settle(1200);
            const a = await ev(`(() => { const a = document.activeElement; return { tag: a.tagName, id: a.id, ring: a.matches(':focus-visible') }; })()`);
            await shot(`arrive-${word.replace(/ /g, '-').toLowerCase()}-1280-light`);
            check(a.tag !== 'INPUT' && a.tag !== 'TEXTAREA' && !a.ring, `${word}: opening it from the sidebar leaves the search box alone and draws no ring, as Needs you does: ${JSON.stringify(a)}`);
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    assert.ok(true);
    console.log('PASS the same thing looks the same: one pill and word per state, the empty card, the sort controls, the Queue heads, no search focus on arrival');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
