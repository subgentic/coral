// #22192: approved v19 Needs you anatomy replaces old tiles, rails and inline decisions.
// Preserve file/question presence, compact glyphs, linked metadata, New marks, viewer entry and viewport bounds in both themes.
const { expandGoals } = require('./helpers/needs_ledger');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 });
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`fetch('/api/board/qn/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
        await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
            const hex = n => n.toString(16).padStart(64, '0');
            const item = (i, name, q) => ({ id: hex(i), name, media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), uploaded_by: 'Writer', review_question: q, ...(i === 1 ? { goal_id: 3, goal_title: 'Ship the shop', task_id: 9, task_title: 'Write the plan' } : {}) });
            window.__items = [item(1, 'plan-a.md', 'Which port should the test server use?'), item(2, 'plan-b.md', '')];
            window.__asks = [{ board: 'qn', kind: 'ask', id: 7, asker: 'Writer', text: 'May I rename the folder?', at: new Date(Date.now() - 120000).toISOString() }, { board: 'qn', kind: 'ask', id: 8, asker: 'Writer', text: 'Before I rename the folder and move every file in it to the new place, should the old links keep working through a redirect, and who is told about the change when it lands, and may I also delete the empty directories that are left behind afterwards?', at: new Date(Date.now() - 90000).toISOString() }];
            window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'qn': window.__items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                if (u.pathname.endsWith('/chat')) { if (decodeURIComponent(u.pathname).includes('Agent 1')) return json({ messages: [], prompt_options: { ask_id: 'a1', question: 'Which database?', options: ['Postgres', 'MySQL', 'SQLite', 'DuckDB'].map((label, i) => ({ n: i + 1, label, action: 'select' })) } }); }
                if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                if (u.pathname === '/api/operator-asks') return json(window.__asks);
                if (u.pathname !== '/api/board/qn/artifacts') return original(url, opts);
                return json({ project: 'qn', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false }); }; return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 4`, 'the review rows and the questions', 20000);

        await ev(`(() => { for (let i = 0; i < 2; i++) window.__m.add('Agent ' + i, String.fromCharCode(65 + i), 4, { sleeping: false, board_project: 'qn', session_id: 'sid-' + i }); return true; })()`);
        await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length >= 2`, 'agents', 8000);
        await ev(`(async () => { const ago = m => new Date(Date.now() - m * 60000).toISOString(); window.__qaState.liveSessions = window.__qaState.liveSessions.map((s, i) => ({ ...s, waiting_for_input: true, waiting_kind: i ? 'question' : 'permission', waiting_since: ago(5 + i * 90), ...(i ? { goal: { id: 4, title: 'Ship the release notes' }, task: { id: 9, title: 'Draft the notes' } } : {}) })); (await import(${S} + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
        await ev(framesJs(10));
        // v19 replaces tiles, rails and inline decisions with glyphs, linked metadata and New.
        await expandGoals(ev, waitFor);
        const d = await ev(`(() => { const rows=[...document.querySelectorAll('${T} .nl-row')], file=rows.find(r=>r.classList.contains('nl-file')), ask=rows.find(r=>r.classList.contains('nl-question')); return {n:rows.length,icons:rows.map(r=>{const i=r.querySelector(':scope > .nl-icon,.inbox-kind-icon'),b=i.getBoundingClientRect();return {w:b.width,h:b.height,bg:getComputedStyle(i).backgroundColor};}), fileName:file?.querySelector('.nl-file-open')?.textContent, question:ask?.querySelector('.nl-title')?.textContent, newMarks:rows.filter(r=>r.querySelector('.nl-new')).length, goalLink:!!document.querySelector('.nl-group-head.nl-goal .team-label-link'), metadata:!!ask?.querySelector('.nl-meta'), inlineDecisions:!!file?.querySelector('.inbox-main-action:not([hidden])')};})()`);
        check(d.n>=4, 'all file and question rows remain present: '+JSON.stringify(d));
        check(d.icons.every(i=>i.w===18&&i.h<=21&&i.bg==='rgba(0, 0, 0, 0)'), 'v19 uses small unfilled glyphs: '+JSON.stringify(d.icons));
        check(d.fileName&&d.question&&d.metadata&&d.goalLink, 'file names, question titles, metadata and goal team links remain readable: '+JSON.stringify(d));
        check(d.newMarks>=4, 'unread records carry New marks');
        check(!d.inlineDecisions, 'file decisions are in the viewer');
        const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        for (const w of [1280, 390]) for (const theme of ['dark', 'light']) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: w === 390 });
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`); await ev(framesJs(10));
            await ev(`document.querySelector('${T}').scrollIntoView(); true`);
            await expandGoals(ev, waitFor);
            const bounds = await ev(`(()=>{const rows=[...document.querySelectorAll('${T} .nl-row')].filter(r=>r.getClientRects().length);return {overflow:document.documentElement.scrollWidth-innerWidth,inside:rows.every(r=>{const b=r.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+1})}})()`);
            check(bounds.overflow<=1&&bounds.inside, `${w} ${theme}: ledger rows stay within the viewport: `+JSON.stringify(bounds));
            await shot(`inbox-list-${w}-${theme}`);
        }
    } finally { await client.close(); await removeBoards(ev, ['qn']).catch(() => {}); if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; } else console.log('ok'); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
