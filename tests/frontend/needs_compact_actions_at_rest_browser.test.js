// Task #26216 (the Operator's v2.1.45 photo, desktop, Inbox > Needs you, Compact): a team's ask in Waiting kept Done and Write an answer on its row with the pointer elsewhere, over the Updated
// column ("17m ago" hidden). In Compact the row's buttons sit over the Updated cell, so they may show only while the row is hovered or focused: at rest, after a hover that moved away, and after
// the list is drawn again, every row's Updated text is visible and no button covers it. A hovered question shows its Answer (its choices are in the question it opens, task #27128). 1280 px with a mouse; asks stubbed, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const sceneShots = require('./helpers/scene_shots');
const team = 'compact-rest-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, shot = sceneShots(Page, 'needs-compact-rest');
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-needs-filters'); localStorage.setItem('coral-inbox-needs-show-tasks', 'off'); localStorage.setItem('coral-alerts-offered', '1'); true` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: 'fine' }, { name: 'hover', value: 'hover' }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Orchestrator',job_title:'Orchestrator'})}).then(r=>r.status)`), 200);
        await ev(`(() => {
            const ago = m => new Date(Date.now() - m * 60000).toISOString();
            const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            window.fetch = (url, opts = {}) => {
                const u = new URL(String(url), location.href);
                if (u.pathname === '/api/operator-asks') return json([
                    { board: '${team}', kind: 'ask', id: 801, asker: 'Orchestrator', text: 'Is the Hub relay change OK to ship?', options: ['Done'], at: ago(17) }, // the photo's row: Done and Write an answer
                    { board: '${team}', kind: 'ask', id: 802, asker: 'Orchestrator', text: 'Which build do we test first?', at: ago(240) }, // a question with no choices: its Answer
                ]);
                if (u.pathname === '/api/team-artifacts') return json({ artifacts: [], total: 0, all: 0, has_more: false, teams: [] });
                return R(url, opts);
            };
            document.documentElement.dataset.rowSize = 'compact';
            return true; })()`);
        await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
        await ev(`(async () => { const m = await import(${S} + 'inbox_tab.js'); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 2 && [...document.querySelectorAll('${T} .nl-row .ir-time')].some(t => t.textContent.trim())`, 'two compact ask rows with their Updated time', 20000);
        await ev(framesJs(4));

        // every row: its Updated text is visible and no shown button's box overlaps it
        const check = async (when) => {
            const rows = await ev(`(() => [...document.querySelectorAll('${T} .nl-row')].map(r => {
                const t = r.querySelector('.ir-time'), tb = t.getBoundingClientRect();
                const shown = el => { for (let e = el; e && e !== document; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false; } const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
                const over = [...r.querySelectorAll('button')].filter(b => shown(b)).filter(b => { const x = b.getBoundingClientRect(); return x.left < tb.right && x.right > tb.left && x.top < tb.bottom && x.bottom > tb.top; }).map(b => b.textContent.trim() || b.getAttribute('aria-label'));
                return { title: (r.querySelector('.ir-name, .ir-title')?.textContent || '').trim().slice(0, 40), time: t.textContent.trim(), timeShown: shown(t), over, focusWithin: r.matches(':focus-within'), hover: r.matches(':hover'), active: document.activeElement?.className + '|' + document.activeElement?.tagName + '|' + (document.activeElement?.textContent||'').trim().slice(0,30), btns: [...r.querySelectorAll('button')].map(b => (b.textContent.trim()||b.getAttribute('aria-label')) + ':' + shown(b) + ':' + Math.round(b.getBoundingClientRect().left) + '-' + Math.round(b.getBoundingClientRect().right)).slice(0,8), tb: [Math.round(tb.left), Math.round(tb.right)] };
            }))()`);
            for (const r of rows) {
                assert.ok(r.time && r.timeShown, `${when}: "${r.title}" shows its Updated time: ${JSON.stringify(r)}`);
                assert.deepEqual(r.over, [], `${when}: no button covers "${r.title}"'s Updated time ${r.time}: ${JSON.stringify(r)}`);
            }
        };
        const away = async () => { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 890 }); await ev(framesJs(3)); };
        await away();
        await shot('at-rest');
        await check('at rest');
        const box = await ev(`(() => { const b = document.querySelector('${T} .nl-row').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y }); await ev(framesJs(3));
        assert.ok(await ev(`document.querySelector('${T} .nl-row').matches(':hover')`), 'the first row is hovered');
        const onHover = await ev(`(() => { const r = document.querySelector('${T} .nl-row'); return [...r.querySelectorAll('.nl-actions button, .ir-hover button')].filter(b => { const cs = getComputedStyle(b); let e = b; while (e && e !== r) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden') return false; e = e.parentElement; } return b.getBoundingClientRect().width > 0; }).map(b => b.textContent.trim()); })()`);
        assert.ok(onHover.includes('Answer'), 'a hovered row shows its Answer, which opens the question and its choices (task #27128): ' + JSON.stringify(onHover));
        await shot('hovered');
        await away();
        await check('after a hover that moved away');
        await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`); await ev(framesJs(4));
        await check('after the list is drawn again');
        console.log('PASS Compact Needs you rows keep their buttons off the Updated time at rest');
    } finally {
        try { await ev(`delete document.documentElement.dataset.rowSize; true`); } catch {}
        try { await removeBoards(ev, [team]); } catch {}
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
