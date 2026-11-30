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
        const d = await ev(`(() => { const rows=[...document.querySelectorAll('${T} .nl-row')], file=rows.find(r=>r.classList.contains('nl-file')), ask=rows.find(r=>r.classList.contains('nl-question')); return {n:rows.length,icons:rows.map(r=>{const i=r.querySelector(':scope > .ir-kind'),g=i.querySelector('svg')||i,b=g.getBoundingClientRect();return {w:b.width,h:b.height,bg:getComputedStyle(i).backgroundColor};}), fileName:file?.querySelector('.nl-file-open')?.textContent, question:ask?.querySelector('.nl-title')?.textContent, newMarks:rows.filter(r=>r.querySelector('.nl-new')).length, goalLink:!!document.querySelector('.nl-group-head.nl-goal .team-label-link'), metadata:!!ask?.querySelector('.nl-meta'), inlineDecisions:!!file?.querySelector('.inbox-main-action:not([hidden])')};})()`);
        check(d.n>=4, 'all file and question rows remain present: '+JSON.stringify(d));
        check(d.icons.every(i=>i.w===16&&i.h<=21&&i.bg==='rgba(0, 0, 0, 0)'), 'v19 uses small unfilled glyphs: '+JSON.stringify(d.icons));
        check(d.fileName&&d.question&&d.metadata&&d.goalLink, 'file names, question titles, metadata and goal team links remain readable: '+JSON.stringify(d));
        check(d.newMarks>=4, 'unread records carry New marks');
        check(!d.inlineDecisions, 'file decisions are in the viewer');
        const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        // the shared row shows a team only on a flat row, or under a goal of another team (spec 3); these rows sit under their own team's goal, so the right column is checked with Group by None
        await waitFor(`(() => { if (document.querySelector('.nl-visible-group [role=menu]:not([hidden])')) return true; document.querySelector('.nl-visible-group > button')?.click(); return false; })()`, 'the Group by menu opens', 10000);
        await ev(`[...document.querySelectorAll('.nl-visible-group [role=menuitemcheckbox]')].find(b => b.textContent.trim().toLowerCase() === 'none').click(); true`);
        await waitFor(`!document.querySelector('${T} .nl-group-head')`, 'a flat list');
        for (const w of [1280, 390]) for (const theme of ['dark', 'light']) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: w === 390 });
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`); await ev(framesJs(10));
            await ev(`document.querySelector('${T}').scrollIntoView(); true`);
            await expandGoals(ev, waitFor);
            const bounds = await ev(`(()=>{const rows=[...document.querySelectorAll('${T} .nl-row')].filter(r=>r.getClientRects().length);return {overflow:document.documentElement.scrollWidth-innerWidth,inside:rows.every(r=>{const b=r.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+1})}})()`);
            check(bounds.overflow<=1&&bounds.inside, `${w} ${theme}: ledger rows stay within the viewport: `+JSON.stringify(bounds));
            await shot(`inbox-list-${w}-${theme}`);
            // task #22352 (the Operator: "The team should be to the right side"): a file row's team is in its right column, not a line of its own under the name; nothing there overlaps it
            const team = await ev(`(() => { const rows = [...document.querySelectorAll('${T} .nl-file')].filter(r => r.getClientRects().length); rows[rows.length - 1].scrollIntoView({ block: 'center' }); return rows.map(r => { const R = e => e.getBoundingClientRect(), t = r.querySelector('.ir-team'), name = R(r.querySelector('.nl-file-open')), b = t && (() => { const g = document.createRange(); g.selectNodeContents(document.createTreeWalker(t, NodeFilter.SHOW_TEXT).nextNode()); return g.getBoundingClientRect(); })() /* the words, not the phone's 44 px tap area */, others = [...r.querySelectorAll('.nl-side > :not(.ir-team)')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').map(R);
                return { text: t ? t.textContent : '', inSide: !!t && (t.parentElement.classList.contains('nl-side') || !!t.closest('.ir-title-meta')) /* a row with reference numbers keeps its team inline after them (task #22609) */, bodyTeam: [...r.querySelectorAll('.nl-body .team-label-link')].some(a => !a.closest('.ir-title-meta')), right: !!b && b.left >= name.left + 40, firstLine: !!b && (${w} > 767 ? b.top < name.top + 24 : true), inRow: !!b && b.right <= R(r).right + 1, clash: !!b && others.some(o => o.left < b.right - 1 && o.right > b.left + 1 && o.top < b.bottom - 1 && o.bottom > b.top + 1) }; }); })()`);
            check(team.length && team.every(t => t.text === 'qn' && t.inSide && !t.bodyTeam && t.right && t.firstLine && t.inRow && !t.clash), `${w} ${theme}: a file row's team is at its right, clear of the agent, New and the time: ` + JSON.stringify(team));
            await ev(framesJs(4)); await shot(`inbox-files-${w}-${theme}`);
            if (w === 1280) { const p = await ev(`(() => { const rows = [...document.querySelectorAll('${T} .nl-file')]; const b = rows[rows.length - 1].getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + 12) }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(12));
                const hov = await ev(`(() => { const rows = [...document.querySelectorAll('${T} .nl-file')], r = rows[rows.length - 1], R = e => e.getBoundingClientRect(), b = R(r.querySelector('.ir-team')); return [...r.querySelectorAll('.nl-hover-actions .btn')].filter(e => getComputedStyle(e).visibility === 'visible').map(R).filter(o => o.left < b.right - 1 && o.right > b.left + 1 && o.top < b.bottom - 1 && o.bottom > b.top + 1).length; })()`);
                check(hov === 0, `${theme}: hovered, Save for later does not cover the team`); await shot(`inbox-files-hover-${w}-${theme}`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 }); }
        }
    } finally { await client.close(); await removeBoards(ev, ['qn']).catch(() => {}); if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; } else console.log('ok'); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
