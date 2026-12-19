// #28056: Inbox Needs you and Starred must not shift rows or jump scroll on polls at 1280 or 390.
// 1. Needs you at 390: scrolling to the middle after rows are marked laid must not shift ir-side/ir-title from 0 -> 428-731 px.
// 2. Needs you at 1280 and 390: age ticks ("now" -> "1m ago") must not shift ir-time horizontally.
// 3. Starred at 390 and 1280: stale background refreshes with unchanged data must keep all rows connected with 0 scroll delta and 0 layout shift.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = 'inbox-poll-stab-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const FIXTURE = `(() => {
    window.__timeOffsetMs = 0;
    const RealDate = Date;
    const origNow = RealDate.now.bind(RealDate);
    RealDate.now = () => origNow() + window.__timeOffsetMs;
    const at = origNow(), iso = n => new RealDate(at + n).toISOString();
    const many = f => Array.from({ length: 40 }, (_, i) => f(i));
    const artifacts = many(i => ({
        id: String(i + 1).padStart(64, '0'),
        name: 'Report ' + i + '.md',
        media_type: 'text/markdown',
        size: 1000,
        created_at: iso(-3600000 - i * 1000),
        task_id: i + 1,
        task_title: 'Check the change',
        source: 'task',
        uri: 'coral://artifacts/' + String(i + 1).padStart(64, '0'),
        available: true,
        inline: false,
        reference_count: 1,
        board_id: '${TEAM}',
        team: '${TEAM}',
        starred: true,
    }));
    window.__pollReads = {};
    const real = window.fetch.bind(window);
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.href), p = decodeURIComponent(url.pathname);
        window.__pollReads[p] = (window.__pollReads[p] || 0) + 1;
        window.__lastReadAt = performance.now();
        const J = x => Promise.resolve(new Response(JSON.stringify(x), { headers: { 'Content-Type': 'application/json' } }));
        if (p === '/api/sessions/history/counts') return J({ all: 40, group: 40, notes: 40, active: 40, starred: 40, archived: 40, by_agent_type: { claude: 40 }, tags: [] });
        if (p === '/api/sessions/history') return J({
            sessions: many(i => ({
                session_id: 'history-' + i, type: 'agent', title: 'Chat about change ' + i, summary: 'Check the change',
                agent_name: 'Builder ' + i, display_name: 'Builder ' + i, agent_type: 'claude', source_type: 'claude',
                updated_at: iso(-3600000 - i * 1000), created_at: iso(-7200000),
                last_message_at: iso(-3600000 - i * 1000), last_timestamp: iso(-3600000 - i * 1000),
                duration_sec: 600, message_count: 12, board_project: '${TEAM}', starred: true, archived: false,
            })), total: 40, page: 1, page_size: 50,
        });
        if (p === '/api/team-artifacts') {
            return new Promise(resolve => setTimeout(() => resolve(new Response(JSON.stringify({
                artifacts: artifacts.slice(0, Number(url.searchParams.get('limit') || 100)),
                limit: 100, offset: 0, has_more: false, total: 40, all: 40,
                teams: [{ board_id: '${TEAM}', team: '${TEAM}', all: 40 }],
            }), { headers: { 'Content-Type': 'application/json' } })), 15));
        }
        return real(u, o);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (cond, msg) => { if (!cond) failures.push(msg); };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1');` });
        await Page.addScriptToEvaluateOnNewDocument({ source: FIXTURE });

        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);

        await ev(`(async () => {
            const post = async (p, b) => {
                const r = await fetch('/api/board/${TEAM}/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
                if (!r.ok) throw Error(p + ': ' + r.status);
                return r.json();
            };
            await post('subscribe', { subscriber_id: 'Orchestrator', job_title: 'Orchestrator' });
            await post('subscribe', { subscriber_id: 'Operator', job_title: 'Operator' });
            for (let i = 0; i < 40; i++) {
                await post('messages', { subscriber_id: 'Orchestrator', content: '@Operator please check change ' + i + ' before release.', ask: true });
            }
            return true;
        })()`);

        const openAt = async (width, url) => {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + url });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await waitFor(`!!document.querySelector('#group-table-view') && !document.querySelector('#group-table-view').hidden`, `${width} ${url} view`, 15000);
        };

        // Part 1: Inbox needs at 390 and 1280 — jump scroll after data-laid + age tick ("now" -> "1m ago")
        for (const width of [390, 1280]) {
            await openAt(width, '/inbox/needs');
            await waitFor(`document.querySelectorAll('.needs-ledger .ir-row[data-laid]').length >= 40`, `${width} needs laid`, 15000);
            await ev(framesJs(6));
            await ev(`(() => {
                const box = document.getElementById('group-table-view');
                const rows = [...box.querySelectorAll('.needs-ledger .ir-row')];
                box.scrollTop = Math.round((box.scrollHeight - box.clientHeight) / 2);
                window.__obs = { top0: box.scrollTop, maxDelta: 0, rows, shifts: [] };
                window.__po = new PerformanceObserver(list => {
                    for (const e of list.getEntries()) if (!e.hadRecentInput) {
                        window.__obs.shifts.push({ value: e.value, sources: e.sources.map(s => ({ cls: s.node?.className, from: [Math.round(s.previousRect.x), Math.round(s.previousRect.y)], to: [Math.round(s.currentRect.x), Math.round(s.currentRect.y)] })) });
                    }
                });
                window.__po.observe({ type: 'layout-shift' });
                box.addEventListener('scroll', () => { window.__obs.maxDelta = Math.max(window.__obs.maxDelta, Math.abs(box.scrollTop - window.__obs.top0)); });
                return true;
            })()`);
            await ev(framesJs(6));
            // Advance clock past 60s and run the real age-refresh path ("now" -> "1m ago") + nav refresh
            await ev(`(async () => {
                window.__timeOffsetMs += 65000;
                const { refreshRowTimes } = await import((window.__coralStatic || '/static/') + 'inbox_row.js');
                const { refreshGroupTable } = await import((window.__coralStatic || '/static/') + 'sidebar_groups.js');
                refreshGroupTable('hub-inbox');
                refreshRowTimes(document.getElementById('group-table-view'));
                return true;
            })()`);
            await ev(framesJs(8));
            const res = await ev(`(() => {
                window.__po.disconnect();
                const box = document.getElementById('group-table-view');
                const o = window.__obs;
                o.maxDelta = Math.max(o.maxDelta, Math.abs(box.scrollTop - o.top0));
                return {
                    rows: o.rows.length,
                    kept: o.rows.filter(r => r.isConnected).length,
                    maxDelta: o.maxDelta,
                    times: [...box.querySelectorAll('.needs-ledger .ir-time')].slice(0, 3).map(t => t.textContent),
                    shifts: o.shifts,
                };
            })()`);
            check(res.kept === res.rows, `${width} Inbox needs kept all rows: ${JSON.stringify(res)}`);
            check(res.maxDelta === 0, `${width} Inbox needs scroll delta 0: ${JSON.stringify(res)}`);
            check(res.times.some(t => /1m ago/.test(t)), `${width} Inbox needs age ticked to 1m ago: ${JSON.stringify(res.times)}`);
            check(res.shifts.length === 0, `${width} Inbox needs zero layout shifts: ${JSON.stringify(res.shifts)}`);
        }

        // Part 2: Inbox chats-starred at 390 and 1280 — stale background refresh with identical data
        for (const width of [390, 1280]) {
            await openAt(width, '/inbox/chats/starred');
            await waitFor(`document.querySelectorAll('#group-table-view tr.dt-row').length === 80`, `${width} starred 80 rows`, 15000);
            await ev(framesJs(10));
            await waitFor(`performance.now() - (window.__lastReadAt || 0) > 300`, `${width} starred settled`, 10000);
            await ev(`(() => {
                const box = document.getElementById('group-table-view');
                const rows = [...box.querySelectorAll('tr.dt-row')];
                box.scrollTop = Math.round((box.scrollHeight - box.clientHeight) / 2);
                window.__obs = { top0: box.scrollTop, maxDelta: 0, rows, shifts: [], artReads0: window.__pollReads['/api/team-artifacts'] || 0, chatReads0: window.__pollReads['/api/sessions/history'] || 0 };
                window.__po = new PerformanceObserver(list => {
                    for (const e of list.getEntries()) if (!e.hadRecentInput) {
                        window.__obs.shifts.push({ value: e.value, sources: e.sources.map(s => ({ cls: s.node?.className, from: [Math.round(s.previousRect.x), Math.round(s.previousRect.y)], to: [Math.round(s.currentRect.x), Math.round(s.currentRect.y)] })) });
                    }
                });
                window.__po.observe({ type: 'layout-shift' });
                box.addEventListener('scroll', () => { window.__obs.maxDelta = Math.max(window.__obs.maxDelta, Math.abs(box.scrollTop - window.__obs.top0)); });
                return true;
            })()`);
            await ev(framesJs(4));
            // Advance clock past STALE_MS (30s for starred artifacts, 20s for chats) and trigger real refresh
            await ev(`(async () => {
                window.__timeOffsetMs += 35000;
                const { refreshGroupTable } = await import((window.__coralStatic || '/static/') + 'sidebar_groups.js');
                refreshGroupTable('hub-inbox');
                return true;
            })()`);
            await waitFor(`(window.__pollReads['/api/team-artifacts'] || 0) > window.__obs.artReads0 && (window.__pollReads['/api/sessions/history'] || 0) > window.__obs.chatReads0`, `${width} stale polls fired`, 10000);
            await waitFor(`performance.now() - (window.__lastReadAt || 0) > 300`, `${width} stale polls finished`, 10000);
            await ev(framesJs(10));
            const res = await ev(`(() => {
                window.__po.disconnect();
                const box = document.getElementById('group-table-view');
                const o = window.__obs;
                o.maxDelta = Math.max(o.maxDelta, Math.abs(box.scrollTop - o.top0));
                return {
                    rows: o.rows.length,
                    kept: o.rows.filter(r => r.isConnected).length,
                    top0: o.top0,
                    end: box.scrollTop,
                    maxDelta: o.maxDelta,
                    artReads: (window.__pollReads['/api/team-artifacts'] || 0) - o.artReads0,
                    chatReads: (window.__pollReads['/api/sessions/history'] || 0) - o.chatReads0,
                    shifts: o.shifts,
                };
            })()`);
            check(res.artReads >= 1 && res.chatReads >= 1, `${width} chats-starred stale polls actually ran: ${JSON.stringify(res)}`);
            check(res.kept === 80, `${width} chats-starred kept all 80 rows on unchanged poll: ${JSON.stringify(res)}`);
            check(res.maxDelta === 0, `${width} chats-starred scroll delta 0: ${JSON.stringify(res)}`);
            check(res.shifts.length === 0, `${width} chats-starred zero layout shifts: ${JSON.stringify(res.shifts)}`);
        }
    } finally {
        await removeBoards(ev, [TEAM]).catch(() => {});
        await client.close();
    }
    assert.deepEqual(failures, [], 'Inbox poll stability failures:\n  ' + failures.join('\n  '));
    console.log('PASS Inbox needs and chats-starred stay completely still on polls at 390 and 1280');
})().catch(e => { console.error(e); process.exit(1); });
