// Beta walk 5 (task #23400), the Inbox at 1280 and 390, light and dark:
//  3. a Codex folder-trust row: the question the server cut at 200 characters can be read whole (Show all), and Codex's "Back to Agent Command Center" says plainly what it does ("Don't trust");
//     what is sent is still Codex's own label;
//  4. the remembered tab opens unless it is empty and the other has items: a page that remembered Waiting on an agent opens on Waiting on you, and the remembered choice is kept;
//  8. Activity's times say their zone: the first day head names it, and a time's hover is the whole date with the zone;
//  and a review opened while another page shows opens over the Inbox, with no 'Inbox › Needs you › name' line over its title (task #24314: it crowded the app window's buttons and repeated the title).
// Isolated dev server; the agent is mocked (agent_view_harness), its chat reply, the answer, Activity and the file are stubbed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const QUESTION = 'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust this folder and the people who wrote its settings.';
const CUT = QUESTION.slice(0, 199).trimEnd() + '…'; // the server's one line of at most 200 characters (waiting_line.go)

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    let tag = '';
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 300)); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/walk5-${n}-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setTimezoneOverride({ timezoneId: 'America/Los_Angeles' });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) for (const theme of ['light', 'dark']) {
            tag = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            // 4: this page remembered Waiting on an agent, which is empty; the agent's question is on Waiting on you
            await ev(`localStorage.setItem('coral-inbox-needs-tab', 'agent'); localStorage.setItem('coral-theme', '${theme}'); document.documentElement.setAttribute('data-theme', '${theme}'); window.__answers = [];
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: ${JSON.stringify(QUESTION)}, ask_id: 'ask-1', options: [{ n: 1, label: 'Trust and continue', action: 'select' }, { n: 2, label: 'Back to Agent Command Center', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    if (new URL(url, location.origin).pathname === '/api/activity') return Promise.resolve(new Response(JSON.stringify({ actions: [{ id: 1, action: 'approve', item_kind: 'file', item_id: 'a'.repeat(64), title: 'index.html', asker: 'Lead Dev', note: '', at: new Date(Date.now() - 60000).toISOString(), actor: 'operator', team: 'todo-builders', source: 'local', version: '', hint: '', surface: '' }], check: { intact: true, rows: 1 } }), { headers: { 'Content-Type': 'application/json' } }));
                    if (/\\/api\\/artifacts\\/b{64}/.test(url)) return Promise.resolve(new Response(/versions/.test(url) ? '[]' : /comments/.test(url) ? JSON.stringify({ comments: [], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} }) : '# Plan', { headers: { 'content-type': /versions|comments/.test(url) ? 'application/json' : 'text/markdown' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), board_job_title: 'Orchestrator', waiting_for_input: true, waiting_kind: 'dialog', waiting_summary: ${JSON.stringify(CUT)} });
                window.__m.add('orch', 'A', 2, { sleeping: false, agent_type: 'codex', board_project: 'todo-builders', session_id: 'orch-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${tag}: the agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import(${S} + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.querySelectorAll('#group-table-view .inbox-answer').length === 2`, `${tag}: the row's choices`, 10000);
            const tab = await ev(`({ on: document.querySelector('#group-table-view .inbox-needs-tab[aria-selected="true"]')?.dataset.needsTab || '', kept: localStorage.getItem('coral-inbox-needs-tab') })`);
            assert.deepEqual(tab, { on: 'you', kept: 'agent' }, `${tag}: the empty remembered tab gives way to the one with the item, and the choice is kept: ${JSON.stringify(tab)}`);

            // 3: plain words on the choice, Codex's own label sent; the whole question one press away
            const row = await ev(`(() => { const bs = [...document.querySelectorAll('#group-table-view .inbox-answer')]; return { words: bs.map(b => b.textContent.trim()), hover: bs.map(b => b.title), names: bs.map(b => b.getAttribute('aria-label')), more: !!document.querySelector('#group-table-view .inbox-ask-expand') }; })()`);
            assert.deepEqual(row.words, ['Trust and continue', "Don't trust"], `${tag}: Codex's "Back to Agent Command Center" says what it does: ${JSON.stringify(row)}`);
            assert.equal(row.hover[1], 'Back to Agent Command Center', `${tag}: its hover keeps Codex's own words`);
            assert.ok(/^Answer Don't trust for /.test(row.names[1]), `${tag}: and its name says the plain words: ${row.names[1]}`);
            assert.ok(row.more, `${tag}: the cut question offers Show all`);
            await ev(`document.querySelector('#group-table-view .inbox-ask-expand').click(); true`);
            await waitFor(`/the people who wrote its settings\\./.test(document.querySelector('#group-table-view .inbox-ask-whole')?.textContent || '')`, `${tag}: Show all shows the whole question`, 6000);
            const opened = await ev(`(() => { const t = document.querySelector('#group-table-view .inbox-ask-whole').closest('tr, .nl-row, li, [role=row]') || document.querySelector('#group-table-view'); const all = t.textContent; return { times: all.split('Continue only if you trust').length - 1, asks: /Wants to know/.test(all) }; })()`);
            assert.deepEqual(opened, { times: 1, asks: false }, `${tag}: opened, the dialog's question is said once, in its own words (not the cut line again, and not "Wants to know", which is an agent's question): ${JSON.stringify(opened)}`);
            await shot('trust-row');
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-answer')].find(b => b.textContent.trim() === "Don't trust").click(); true`);
            await waitFor(`window.__answers.length === 1`, `${tag}: the answer is sent`, 6000);
            assert.equal((await ev(`window.__answers[0]`)).label, 'Back to Agent Command Center', `${tag}: what is sent is Codex's own label`);

            // 8: Activity says the zone of its times
            await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('activity')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .al-date-head')`, `${tag}: Activity's day head`, 10000);
            const zone = await ev(`({ head: document.querySelector('#group-table-view .al-date-head .al-zone')?.textContent || '', heads: document.querySelectorAll('#group-table-view .al-zone').length, hover: document.querySelector('#group-table-view .al-days time.ir-time, #group-table-view .al-days .ir-time[title]')?.title || '' })`);
            assert.equal(zone.head, 'Times in PST', `${tag}: the first day head names the zone: ${JSON.stringify(zone)}`);
            assert.equal(zone.heads, 1, `${tag}: once`);
            assert.ok(/PST/.test(zone.hover), `${tag}: a time's hover names the zone too: ${JSON.stringify(zone)}`);
            await shot('activity-zone');

            // the review dialog opens over the Inbox
            await ev(`window.switchNavTab('agents'); true`);
            await waitFor(`document.body.getAttribute('data-nav-tab') === 'agents'`, `${tag}: on the Agents page`, 5000);
            await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openReview({ hex: '${'b'.repeat(64)}', team: 'todo-builders', name: 'plan.md', media_type: 'text/markdown', reviewKey: 'k-plan' })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden])')`, `${tag}: the review dialog`, 8000);
            assert.equal(await ev(`document.body.getAttribute('data-nav-tab')`), 'hub-inbox', `${tag}: the review opened over the Inbox, not over the Agents page`);
            await waitFor(`(document.querySelector('#artifact-viewer .artifact-viewer-title')?.textContent || '').includes('plan.md')`, `${tag}: the review's title`, 8000);
            await shot('review-over-inbox');
            const crumb = await ev(`(() => { const d = document.getElementById('artifact-viewer'); return { el: !!d.querySelector('.artifact-review-breadcrumb'), text: [...d.querySelectorAll('*')].filter(e => !e.children.length && e.getClientRects().length && /Inbox\s*›/.test(e.textContent)).map(e => e.textContent.trim()) }; })()`);
            assert.ok(!crumb.el && !crumb.text.length, `${tag}: no 'Inbox › Needs you › name' line over the review's title (task #24314): ` + JSON.stringify(crumb));
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
        }
        console.log('PASS walk 5 Inbox: trust row read whole with plain words, the tab with items, Activity zone, the review over the Inbox');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
